//! One ordered queue per review. Only the private owner and hosted CLI routes
//! mount these handlers. Shared listeners never expose a consumer endpoint.
use super::{App, authorized, hosted::HostedApp, hosted_auth::HostedAuth, wait_for_reference};
use crate::store::{
    Store, StoreError,
    hosted_access::{self as access, AccessResult, Action, Tx},
    hosted_auth::{CredentialKind, Principal},
};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
};
use serde::Deserialize;
use std::sync::Arc;
use tokio::sync::{broadcast, watch};

#[derive(Clone)]
pub(super) enum Queue {
    Local(App),
    Trusted(HostedApp),
    Authenticated(Arc<HostedAuth>),
}

impl Queue {
    pub(super) fn routes<S: Clone + Send + Sync + 'static>(self) -> Router<S> {
        let prefix = if matches!(self, Self::Local(_)) {
            "/owner"
        } else {
            "/api"
        };
        Router::new().nest(
            prefix,
            Router::new()
                .route("/reviews/{id}/threads/watch", post(watch_requests))
                .route("/threads/{id}/{thread}/pending", post(pending))
                .route("/threads/{id}/{thread}/ack", post(acknowledge))
                .with_state(self),
        )
    }

    fn channels(&self) -> (&watch::Sender<bool>, &broadcast::Sender<String>) {
        match self {
            Self::Local(app) => (&app.shutdown, &app.updates),
            Self::Trusted(app) => (&app.shutdown, &app.updates),
            Self::Authenticated(app) => (&app.shutdown, &app.delivery_updates),
        }
    }

    async fn consumer(&self, headers: &HeaderMap) -> AccessResult<Consumer<'_>> {
        let (store, principal) = match self {
            Self::Local(app) if authorized(headers, app) => (&app.store, None),
            Self::Local(_) => return Err(StoreError::Unauthorized),
            Self::Trusted(app) => (&app.store, None),
            Self::Authenticated(app) => {
                let principal = app
                    .authenticate(headers)
                    .await?
                    .ok_or(StoreError::Unauthorized)?;
                require_cli(&principal)?;
                (&app.store, Some(principal))
            }
        };
        Ok(Consumer { store, principal })
    }
}

pub(super) fn require_cli(principal: &Principal) -> AccessResult<()> {
    if principal.kind != CredentialKind::Cli {
        return Err(StoreError::Forbidden);
    }
    Ok(())
}

struct Consumer<'a> {
    store: &'a Store,
    principal: Option<Principal>,
}

impl Consumer<'_> {
    // Recheck permission on every poll. Release the connection before sleeping.
    async fn transaction(&self, review: &str, write: bool) -> AccessResult<Tx> {
        let mut tx = if write {
            self.store.access_tx().await?
        } else {
            self.store.pool().begin().await?
        };
        if let Some(p) = &self.principal {
            access::authorize(&mut tx, p, review, Action::Edit).await?;
        }
        Ok(tx)
    }
}

#[derive(Deserialize)]
struct WatchQuery {
    waiting_for_ack: Option<String>,
    #[serde(default)]
    check: bool,
}

async fn watch_requests(
    State(queue): State<Queue>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Query(query): Query<WatchQuery>,
) -> AccessResult<Response> {
    let consumer = queue.consumer(&headers).await?;
    let (shutdown, updates) = queue.channels();
    if query.check {
        let mut tx = consumer.transaction(&id, false).await?;
        Store::next_agent_request(&mut tx, &id).await?;
        return Ok(StatusCode::NO_CONTENT.into_response());
    }
    Ok(
        wait_for_reference(shutdown, &id, updates.subscribe(), || async {
            let mut tx = consumer.transaction(&id, false).await?;
            // Keep the head pending until acknowledgement without printing it again.
            Ok(Store::next_agent_request(&mut tx, &id)
                .await?
                .filter(|thread| query.waiting_for_ack.as_ref() != Some(thread))
                .map(|thread| {
                    serde_json::json!({
                        "schema_version": 1, "thread": format!("{id}/{thread}"),
                    })
                }))
        })
        .await,
    )
}

async fn pending(
    State(queue): State<Queue>,
    Path((id, thread)): Path<(String, String)>,
    headers: HeaderMap,
) -> AccessResult<Json<bool>> {
    let consumer = queue.consumer(&headers).await?;
    let mut tx = consumer.transaction(&id, false).await?;
    Ok(Json(
        Store::agent_request_pending(&mut tx, &id, &thread).await?,
    ))
}

async fn acknowledge(
    State(queue): State<Queue>,
    Path((id, thread)): Path<(String, String)>,
    headers: HeaderMap,
) -> AccessResult<StatusCode> {
    let consumer = queue.consumer(&headers).await?;
    let mut tx = consumer.transaction(&id, true).await?;
    Store::acknowledge_agent_request(&mut tx, &id, &thread).await?;
    tx.commit().await?;
    let _ = queue.channels().1.send(id);
    Ok(StatusCode::NO_CONTENT)
}
