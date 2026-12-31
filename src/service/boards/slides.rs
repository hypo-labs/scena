use super::*;
use crate::store::hosted_access::{digest, secret};
use axum::{Extension, http::header, response::Html};
use base64::{Engine, engine::general_purpose::STANDARD};
use uuid::Uuid;

const MAX_DECK: usize = 32 * 1024 * 1024;
const MAX_STEPS: usize = 128;

#[derive(Clone)]
pub(in crate::service) struct ScopedPublicationBoard(pub String);

pub(super) fn routes() -> Router<Arc<BoardServer>> {
    Router::new()
        .route(
            "/api/boards/{id}/slides",
            get(management)
                .post(publish)
                .delete(revoke)
                .layer(DefaultBodyLimit::max(MAX_DECK)),
        )
        .merge(public_routes())
}

pub(super) fn public_routes() -> Router<Arc<BoardServer>> {
    Router::new()
        .route("/slides/{id}", get(shell))
        .route("/api/slides/{id}", get(read))
        .route("/api/slides/{id}/status", get(status))
}

// Only the presentation shell can be embedded. Its CSP excludes all nested
// preview documents, and the player reads the anonymous snapshot endpoint only.
async fn shell(Path(_): Path<Uuid>, theme: crate::service::InstanceTheme) -> Response {
    let template = include_str!("../../../web/dist/slides.html");
    let fonts = theme
        .as_ref()
        .map_or("'self'", |Extension(theme)| theme.font_sources());
    let images = theme
        .as_ref()
        .map_or("data:", |Extension(theme)| theme.image_sources());
    let html = match theme {
        Some(Extension(theme)) => Html(theme.slides(template)).into_response(),
        None => Html(template).into_response(),
    };
    (
        [(header::CONTENT_SECURITY_POLICY,
            format!("default-src 'none'; script-src 'self'; style-src 'self'; font-src {fonts}; img-src {images} blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors http: https:"))],
        html,
    ).into_response()
}

async fn manager(
    app: &BoardServer,
    client: &BoardClient,
    headers: &HeaderMap,
    id: &str,
    tx: &mut Tx,
    write: bool,
) -> Result<()> {
    if client.1.is_some() {
        return Err(StoreError::Forbidden.into());
    }
    let origin = match &app.mode {
        Mode::Local(owner) => {
            if !discussion_identity(app, client, id, headers).1 {
                return Err(StoreError::Forbidden.into());
            }
            owner.owner.origin()
        }
        Mode::Trusted(host) => host.app_origin.clone(),
        Mode::Authenticated(host) => {
            if !db::authorize(tx, client.0.as_ref(), id).await?.manage {
                return Err(StoreError::Forbidden.into());
            }
            host.app_origin.clone()
        }
    };
    if write {
        let mut origins = headers.get_all(header::ORIGIN).iter();
        if !origins
            .next()
            .is_some_and(|value| value.as_bytes() == origin.as_bytes())
            || origins.next().is_some()
        {
            return Err(StoreError::Forbidden.into());
        }
    }
    db::authorize(tx, client.0.as_ref(), id).await?;
    Ok(())
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Deck {
    slides: Vec<Vec<String>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Publish {
    version: i64,
    context_key: String,
    deck: Deck,
}

async fn management(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>> {
    let mut tx = client.read(&app).await?;
    manager(&app, &client, &headers, &id, &mut tx, false).await?;
    let publication: Option<(String, i64, i64)> = sqlx::query_as("SELECT id, expires_at, allow_download FROM slide_publications WHERE board_id=$1 AND expires_at > unixepoch()")
        .bind(id).fetch_optional(&mut *tx).await.map_err(StoreError::from)?;
    Ok(Json(publication.map_or(serde_json::Value::Null, |(id, expires, allow)| serde_json::json!({"id":id,"expires_at":expires,"allow_download":allow != 0}))))
}

async fn publish(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(input): Json<Publish>,
) -> Result<Json<serde_json::Value>> {
    let mut tx = client.write(&app).await?;
    manager(&app, &client, &headers, &id, &mut tx, true).await?;
    let snapshot = db::snapshot(&mut tx, client.0.as_ref(), &id).await?;
    if snapshot.summary.version != input.version || snapshot.context_key != input.context_key {
        return Err(StoreError::Stale.into());
    }
    let reviews = snapshot.published_reviews();
    if let Some(principal) = client.0.as_ref() {
        // Publishing pixels grants anonymous access outside the review's
        // normal permissions. Each included review needs its own management
        // grant, even when the caller manages the containing board.
        for review in &reviews {
            crate::store::hosted_access::authorize(
                &mut tx,
                principal,
                review,
                crate::store::hosted_access::Action::Manage,
            )
            .await?;
        }
    }
    let frames = snapshot
        .objects
        .iter()
        .filter(|object| object.kind == db::Kind::Frame && object.slide_template != Some(true));
    let allow = !frames
        .clone()
        .any(|frame| frame.slide_no_download == Some(true));
    let count = frames
        .filter(|frame| frame.slide_skip != Some(true))
        .count();
    if count == 0
        || input.deck.slides.len() != count
        || input.deck.slides.iter().map(Vec::len).sum::<usize>() > MAX_STEPS
    {
        return Err(StoreError::Invalid.into());
    }
    for slide in &input.deck.slides {
        if slide.is_empty() {
            return Err(StoreError::Invalid.into());
        }
        for page in slide {
            let png = page
                .strip_prefix("data:image/png;base64,")
                .and_then(|value| STANDARD.decode(value).ok())
                .filter(|bytes| bytes.len() <= context::LIMIT && context::png(bytes));
            if png.is_none() {
                return Err(StoreError::Invalid.into());
            }
        }
    }
    let deck = serde_json::to_string(&input.deck).map_err(StoreError::from)?;
    if deck.len() > MAX_DECK {
        return Err(StoreError::Invalid.into());
    }
    let publication = Uuid::new_v4().to_string();
    let token = secret();
    sqlx::query("DELETE FROM slide_publications WHERE expires_at <= unixepoch() OR board_id=$1")
        .bind(&id)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::from)?;
    let expires: i64 = sqlx::query_scalar("INSERT INTO slide_publications(board_id,id,digest,expires_at,allow_download,deck) VALUES($1,$2,$3,unixepoch()+2592000,$4,$5) RETURNING expires_at")
        .bind(&id).bind(&publication).bind(digest(&token)).bind(i64::from(allow)).bind(deck).fetch_one(&mut *tx).await.map_err(StoreError::from)?;
    for review in reviews {
        sqlx::query(
            "INSERT INTO slide_publication_reviews(publication_id,review_id) VALUES($1,$2)",
        )
        .bind(&publication)
        .bind(review)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::from)?;
    }
    tx.commit().await.map_err(StoreError::from)?;
    // Reuse an explicitly exposed local board listener for remote playback.
    // Read the listener registry after committing to preserve lock order.
    let origin = match &app.mode {
        Mode::Local(local) => local
            .tailnet_links
            .lock()
            .await
            .get(&format!("board:{id}"))
            .map(|link| format!("http://{}:{}", link.node.ip, link.port))
            .unwrap_or_else(|| local.owner.origin()),
        Mode::Trusted(host) => host.app_origin.clone(),
        Mode::Authenticated(host) => host.app_origin.clone(),
    };
    Ok(Json(
        serde_json::json!({"id": publication, "token": token, "allow_download":allow, "expires_at":expires, "origin":origin}),
    ))
}

async fn revoke(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<StatusCode> {
    let mut tx = client.write(&app).await?;
    manager(&app, &client, &headers, &id, &mut tx, true).await?;
    sqlx::query("DELETE FROM slide_publications WHERE board_id=$1")
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(StoreError::from)?;
    tx.commit().await.map_err(StoreError::from)?;
    Ok(StatusCode::NO_CONTENT)
}

fn token(headers: &HeaderMap) -> Result<String> {
    let mut values = headers.get_all("x-scena-slides").iter();
    let value = values
        .next()
        .and_then(|value| value.to_str().ok())
        .filter(|token| token.len() == 64 && token.bytes().all(|byte| byte.is_ascii_hexdigit()));
    if values.next().is_some() || value.is_none() {
        return Err(StoreError::NotFound.into());
    }
    Ok(digest(value.unwrap()))
}

async fn read(
    State(app): State<Arc<BoardServer>>,
    Path(id): Path<Uuid>,
    scope: Option<Extension<ScopedPublicationBoard>>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>> {
    let (deck, allow): (String, i64) = sqlx::query_as("SELECT deck, allow_download FROM slide_publications WHERE id=$1 AND digest=$2 AND expires_at > unixepoch() AND board_id=coalesce($3,board_id)")
        .bind(id.to_string()).bind(token(&headers)?).bind(scope.map(|value| value.0.0)).fetch_optional(app.store().pool()).await.map_err(StoreError::from)?.ok_or(StoreError::NotFound)?;
    let deck: Deck = serde_json::from_str(&deck).map_err(StoreError::from)?;
    Ok(Json(
        serde_json::json!({"deck": deck, "allow_download": allow != 0}),
    ))
}

async fn status(
    State(app): State<Arc<BoardServer>>,
    Path(id): Path<Uuid>,
    scope: Option<Extension<ScopedPublicationBoard>>,
    headers: HeaderMap,
) -> Result<StatusCode> {
    sqlx::query_scalar::<_, String>(
        "SELECT id FROM slide_publications WHERE id=$1 AND digest=$2 AND expires_at > unixepoch() AND board_id=coalesce($3,board_id)",
    )
    .bind(id.to_string())
    .bind(token(&headers)?)
    .bind(scope.map(|value| value.0.0))
    .fetch_optional(app.store().pool())
    .await
    .map_err(StoreError::from)?
    .ok_or(StoreError::NotFound)?;
    Ok(StatusCode::NO_CONTENT)
}
