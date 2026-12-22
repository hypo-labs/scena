use super::{hosted_auth::HostedAuth, rate_limit::RateLimit};
use crate::store::{
    StoreError,
    hosted_access::{Action, audit, authorize},
    hosted_auth::CredentialKind,
    hosted_publication::{PublicLink, issue_ticket, pin, redeem_ticket, withdraw},
};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, Request, State},
    http::{HeaderMap, StatusCode, header},
    middleware::{self, Next},
    response::{Html, IntoResponse, Response},
    routing::{get, post},
};
use serde::Deserialize;
use std::{sync::Arc, time::Duration};
use uuid::Uuid;

pub(crate) fn router(app: Arc<HostedAuth>) -> Router {
    Router::new()
        .route(
            "/public/{id}",
            get(public_page)
                .head(head_public_page)
                .layer(middleware::from_fn_with_state(
                    Arc::new(RateLimit::new(120, Duration::from_secs(1))),
                    gate,
                )),
        )
        .route(
            "/preview/public/{id}/{ticket}",
            get(public_preview)
                .head(reject_head)
                .layer(middleware::from_fn_with_state(
                    Arc::new(RateLimit::new(240, Duration::from_secs(1))),
                    gate,
                )),
        )
        .route(
            "/api/reviews/{id}/access/publication",
            post(publish).delete(unpublish),
        )
        .layer(DefaultBodyLimit::max(4096))
        .with_state(app)
}

async fn gate(State(limit): State<Arc<RateLimit>>, request: Request, next: Next) -> Response {
    if limit.allow() {
        return next.run(request).await;
    }
    (StatusCode::TOO_MANY_REQUESTS, [(header::RETRY_AFTER, "1")]).into_response()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PublishInput {
    revision: String,
    title: String,
}

async fn publish(
    State(app): State<Arc<HostedAuth>>,
    Path(review): Path<Uuid>,
    headers: HeaderMap,
    Json(input): Json<PublishInput>,
) -> Result<Json<PublicLink>, StoreError> {
    let principal = app
        .authenticate(&headers)
        .await?
        .ok_or(StoreError::NotFound)?;
    if principal.kind == CredentialKind::Browser && !app.verify_browser_write(&headers, &principal)
    {
        return Err(StoreError::Forbidden);
    }
    let review = review.to_string();
    let mut tx = app.store.access_tx().await?;
    authorize(&mut tx, &principal, &review, Action::Manage).await?;
    let pinned = pin(&mut tx, &review, &input.revision, &input.title)
        .await?
        .ok_or(StoreError::Stale)?;
    if let Some(id) = pinned.withdrawn {
        audit(&mut tx, &principal, &review, "public.withdraw", &id).await?;
    }
    if pinned.created {
        audit(
            &mut tx,
            &principal,
            &review,
            "public.publish",
            &pinned.publication.id,
        )
        .await?;
    }
    tx.commit().await?;
    Ok(Json(pinned.publication.link(&app.app_origin)))
}

async fn unpublish(
    State(app): State<Arc<HostedAuth>>,
    Path(review): Path<Uuid>,
    headers: HeaderMap,
) -> Result<StatusCode, StoreError> {
    let principal = app
        .authenticate(&headers)
        .await?
        .ok_or(StoreError::NotFound)?;
    if principal.kind == CredentialKind::Browser && !app.verify_browser_write(&headers, &principal)
    {
        return Err(StoreError::Forbidden);
    }
    let review = review.to_string();
    let mut tx = app.store.access_tx().await?;
    authorize(&mut tx, &principal, &review, Action::Manage).await?;
    if let Some(id) = withdraw(&mut tx, &review).await? {
        audit(&mut tx, &principal, &review, "public.withdraw", &id).await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

fn escape_title(title: &str) -> String {
    title
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

async fn public_page(
    State(app): State<Arc<HostedAuth>>,
    Path(id): Path<Uuid>,
) -> Result<Response, StoreError> {
    let (title, ticket) = issue_ticket(app.store.pool(), id)
        .await?
        .ok_or(StoreError::NotFound)?;
    let title = escape_title(&title);
    let brand = app.brands.as_ref().map(|brands| &brands.default);
    let icon = brand
        .map(|b| format!(r#"<link rel="icon" href="{}">"#, b.favicon()))
        .unwrap_or_default();
    // Only the outer publication page needs the embedded image. Never allow a network source.
    let images = if brand.is_some() {
        " img-src data:;"
    } else {
        ""
    };
    let page_title = brand.map_or_else(
        || title.clone(),
        |brand| format!("{title} · {}", escape_title(brand.name())),
    );
    let preview = &app.preview_origin;
    let page = format!(
        r#"<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>{page_title}</title>{icon}
<style>
body {{ margin: 0; height: 100dvh; }}
iframe {{ display: block; width: 100%; height: 100%; min-height: 0; border: 0; }}
</style>
</head><body>
<iframe title="{title}" src="{preview}/preview/public/{id}/{ticket}" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe>
</body></html>"#
    );
    let policy = format!(
        "default-src 'none';{images} style-src 'unsafe-inline'; frame-src {preview}; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
    );
    Ok(([(header::CONTENT_SECURITY_POLICY, policy)], Html(page)).into_response())
}

async fn head_public_page(
    State(app): State<Arc<HostedAuth>>,
    Path(id): Path<Uuid>,
) -> Result<StatusCode, StoreError> {
    let exists: bool = sqlx::query_scalar::<_, crate::store::backend::Flag>(
        "SELECT EXISTS (SELECT 1 FROM hosted_publications WHERE id = $1 AND withdrawn_at IS NULL)",
    )
    .bind(id.to_string())
    .fetch_one(app.store.pool())
    .await?
    .0;
    Ok(if exists {
        StatusCode::OK
    } else {
        StatusCode::NOT_FOUND
    })
}

async fn reject_head() -> StatusCode {
    StatusCode::NOT_FOUND
}

async fn public_preview(
    State(app): State<Arc<HostedAuth>>,
    Path((publication, ticket)): Path<(Uuid, Uuid)>,
    headers: HeaderMap,
) -> Result<Response, StoreError> {
    if headers
        .get("sec-fetch-dest")
        .is_some_and(|value| value != "iframe")
    {
        return Err(StoreError::NotFound);
    }
    let (inline, digest, size) = redeem_ticket(app.store.pool(), publication, ticket)
        .await?
        .ok_or(StoreError::NotFound)?;
    let bytes = app.store.artifacts().resolve(&digest, inline, size).await?;
    Ok(([(header::CONTENT_TYPE, "text/html; charset=utf-8")], bytes).into_response())
}
