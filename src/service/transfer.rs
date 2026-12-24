use super::*;
use crate::{
    remote::Remote,
    store::transfer::{Incoming, LocalTransfer, Operation, Receipt},
};
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub(super) enum LocalAction {
    Status,
    Destination {
        origin: String,
    },
    Begin {
        origin: String,
        organization: Option<String>,
        publisher: String,
        trusted: bool,
    },
    Step,
    Cancel,
    Publish,
}

#[derive(Serialize, Deserialize)]
struct Destination {
    origin: String,
    trusted: bool,
    publisher: String,
    name: String,
    organizations: Vec<Organization>,
}

#[derive(Serialize, Deserialize)]
struct Organization {
    id: String,
    name: String,
}

pub(super) async fn trusted_destination(State(app): State<hosted::HostedApp>) -> Json<Value> {
    Json(json!({
        "origin": app.app_origin, "trusted": true, "publisher": "trusted",
        "name": app.app_origin, "organizations": []
    }))
}

pub(super) async fn signed_destination(
    app: &hosted_auth::HostedAuth,
    principal: &crate::store::hosted_auth::Principal,
) -> Result<Json<Value>, StoreError> {
    use crate::store::hosted_access as db;
    let mut tx = app.store.access_tx().await?;
    db::human(&mut tx, principal).await?;
    let organizations: Vec<(String,String)> = sqlx::query_as(
        "SELECT o.id,o.name FROM hosted_organizations o JOIN hosted_memberships m ON m.org_id=o.id WHERE m.user_id=$1 ORDER BY o.name,o.id"
    ).bind(&principal.user_id).fetch_all(&mut *tx).await?;
    let name: String = sqlx::query_scalar("SELECT display_name FROM hosted_users WHERE id=$1")
        .bind(&principal.user_id)
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(json!({
        "origin": app.app_origin, "trusted": false, "publisher": principal.user_id,
        "name": name, "organizations": organizations.into_iter().map(|(id,name)| json!({"id":id,"name":name})).collect::<Vec<_>>()
    })))
}

pub(super) async fn trusted_receive(
    State(app): State<hosted::HostedApp>,
    Path(id): Path<Uuid>,
    Json(input): Json<Incoming>,
) -> Result<Json<Receipt>, StoreError> {
    Ok(Json(app.store.receive_transfer(id, None, input).await?))
}

async fn discover(
    origin: &str,
    profile: &std::path::Path,
) -> anyhow::Result<(Remote, Destination)> {
    let anonymous = Remote::for_transfer(origin, profile, true)?;
    let response = anonymous
        .request(reqwest::Method::GET, "/api/transfer-destination")
        .send()
        .await?;
    let (remote, destination, trusted) = if response.status() == reqwest::StatusCode::UNAUTHORIZED {
        let remote = Remote::for_transfer(origin, profile, false)?;
        anyhow::ensure!(
            remote.credential().is_some(),
            "sign in to the destination before transferring"
        );
        let text = remote
            .operation(reqwest::Method::GET, "/api/transfer-destination", None)
            .await?;
        (remote, serde_json::from_str::<Destination>(&text)?, false)
    } else {
        anyhow::ensure!(response.status().is_success(), "destination unavailable");
        let destination = serde_json::from_str::<Destination>(&response.text().await?)?;
        (anonymous, destination, true)
    };
    anyhow::ensure!(
        destination.origin == remote.base_url() && destination.trusted == trusted,
        "destination origin or access mode changed"
    );
    Ok((remote, destination))
}

async fn confirmed_remote(
    transfer: &LocalTransfer,
    profile: &std::path::Path,
) -> anyhow::Result<Remote> {
    let (remote, destination) = discover(&transfer.origin, profile).await?;
    anyhow::ensure!(
        destination.publisher == transfer.publisher && destination.trusted == transfer.trusted,
        "destination account or access mode changed"
    );
    Ok(remote)
}

pub(super) async fn local(
    State(app): State<App>,
    Path(id): Path<Uuid>,
    headers: HeaderMap,
    Json(action): Json<LocalAction>,
) -> Response {
    let id = id.to_string();
    if !home::can_manage(&app, &headers, Some(&id)) {
        return StatusCode::FORBIDDEN.into_response();
    }
    // Only a local author can operate a transfer. Serialize steps, cancellation
    // and publishing even if two browser tabs or a retry send concurrent requests.
    let _guard = app.transfer_lock.lock().await;
    match run_local(&app, &id, action).await {
        Ok(result) => Json(result).into_response(),
        Err(error) => {
            // Do not expose remote response bodies (which may include credentials
            // or arbitrary text) or the local source path in browser errors.
            if let Some(store) = error.downcast_ref::<StoreError>() {
                return match store {
                    StoreError::PendingAgentRequest(reference) => (
                        StatusCode::CONFLICT,
                        Json(json!({"error":"pending_agent_request", "thread":reference})),
                    )
                        .into_response(),
                    StoreError::NotFound => StatusCode::NOT_FOUND.into_response(),
                    StoreError::Forbidden => StatusCode::FORBIDDEN.into_response(),
                    _ => StatusCode::CONFLICT.into_response(),
                };
            }
            (StatusCode::BAD_GATEWAY, "Destination or source unavailable. Check the destination, sign in with the Scena CLI if required, and retry.").into_response()
        }
    }
}

async fn run_local(app: &Service, id: &str, action: LocalAction) -> anyhow::Result<Value> {
    let path = app.store.transfer_source(id).await?;
    let profile = &app.directory;
    let existing = app.store.transfer_state(id).await?;
    match action {
        LocalAction::Status => (),
        LocalAction::Destination { origin } => {
            anyhow::ensure!(existing.is_none(), "transfer already exists");
            let (_, target) = discover(&origin, profile).await?;
            return Ok(serde_json::to_value(target)?);
        }
        LocalAction::Begin {
            origin,
            organization,
            publisher,
            trusted,
        } => {
            anyhow::ensure!(existing.is_none(), "transfer already exists");
            let (remote, target) = discover(&origin, profile).await?;
            anyhow::ensure!(
                target.trusted == trusted && target.publisher == publisher,
                "destination changed"
            );
            anyhow::ensure!(
                if trusted {
                    organization.is_none()
                } else {
                    organization
                        .as_ref()
                        .is_some_and(|id| target.organizations.iter().any(|org| &org.id == id))
                },
                "select an authorized organization"
            );
            app.sources.reconcile(&app.store, id, true).await?;
            app.store
                .begin_transfer(
                    id,
                    remote.base_url(),
                    organization.as_deref(),
                    &publisher,
                    trusted,
                )
                .await?;
            let _ = app.updates.send(id.to_owned());
        }
        LocalAction::Step => {
            let transfer = pending(existing)?;
            let remote = confirmed_remote(&transfer, profile).await?;
            let operation = if transfer.uploaded < transfer.revision_count {
                let (artifact, digest) = app.store.local_revision_at(id, transfer.uploaded).await?;
                let (html, _) = app.store.preview(&artifact, &digest).await?;
                Operation::Stage { html, digest }
            } else {
                app.store
                    .manifest_operation(&transfer.id, transfer.uploaded - transfer.revision_count)
                    .await?
            };
            let staging = !matches!(operation, Operation::Commit { .. });
            match receive(&remote, &transfer, operation).await? {
                Receipt::Pending if staging => app.store.advance_transfer(id, &transfer.id).await?,
                receipt => app.store.finish_transfer(id, &transfer.id, receipt).await?,
            }
            let _ = app.updates.send(id.to_owned());
        }
        LocalAction::Cancel => {
            let transfer = pending(existing)?;
            let remote = confirmed_remote(&transfer, profile).await?;
            let receipt = receive(&remote, &transfer, Operation::Cancel).await?;
            app.store.finish_transfer(id, &transfer.id, receipt).await?;
            // Resume source monitoring and accept saves made during the pause.
            if app.store.transfer_state(id).await?.is_none() {
                app.sources.reconcile(&app.store, id, true).await?;
            }
            let _ = app.updates.send(id.to_owned());
        }
        LocalAction::Publish => {
            let transfer = existing.context("transfer has not completed")?;
            let review = Uuid::parse_str(
                transfer
                    .hosted_review
                    .as_deref()
                    .context("transfer has not completed")?,
            )?;
            let remote = confirmed_remote(&transfer, profile).await?;
            let organization = transfer
                .organization
                .as_deref()
                .map(Uuid::parse_str)
                .transpose()?;
            let doc = crate::portable::load(&path)?;
            let digest = format!("{:x}", sha2::Sha256::digest(doc.html.as_bytes()));
            let published = remote
                .publish(&doc.html, None, Some(review), organization)
                .await?;
            anyhow::ensure!(
                published.get("review_id").and_then(Value::as_str)
                    == transfer.hosted_review.as_deref()
                    && published.get("revision").and_then(Value::as_str) == Some(digest.as_str()),
                "destination did not confirm publication"
            );
            app.store.record_published(id, doc).await?;
            let _ = app.updates.send(id.to_owned());
        }
    }
    let transfer = app.store.transfer_state(id).await?;
    let revisions = if let Some(transfer) = &transfer {
        transfer.revision_count
    } else {
        app.store.local_revision_ids(id).await?.len() as i64
    };
    // Return only the filename and state needed for the UI. Never expose the
    // owner's path, saved CLI credential or the transfer ID.
    let source = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let source_revision = crate::portable::load(&path)
        .ok()
        .map(|doc| format!("{:x}", sha2::Sha256::digest(doc.html.as_bytes())));
    let (threads,replies): (i64,i64) = sqlx::query_as("SELECT (SELECT COUNT(*) FROM threads WHERE review=$1), (SELECT COUNT(*) FROM replies WHERE review=$1)")
        .bind(id).fetch_one(app.store.pool()).await?;
    let summary = match transfer {
        Some(transfer) => json!({
            "state": if transfer.hosted_review.is_some() { "hosted" } else { "pending" },
            "origin": transfer.origin,
            "trusted": transfer.trusted,
            "uploaded": transfer.uploaded,
            "url": transfer.hosted_review.as_ref().map(|review| format!("{}/reviews/{review}", transfer.origin)),
            "dirty": source_revision.as_ref() != transfer.published_revision.as_ref(),
            "source_available": source_revision.is_some()
        }),
        None => json!({"state":"local"}),
    };
    Ok(
        json!({"transfer":summary,"source":source,"revisions":revisions,"threads":threads,"messages":threads+replies}),
    )
}

fn pending(existing: Option<LocalTransfer>) -> anyhow::Result<LocalTransfer> {
    let transfer = existing.context("no transfer to resume")?;
    anyhow::ensure!(
        transfer.hosted_review.is_none(),
        "transfer already committed"
    );
    Ok(transfer)
}

async fn receive(
    remote: &Remote,
    transfer: &LocalTransfer,
    operation: Operation,
) -> anyhow::Result<Receipt> {
    let input = Incoming {
        organization: transfer.organization.clone(),
        publisher: transfer.publisher.clone(),
        operation,
    };
    let text = remote
        .operation(
            reqwest::Method::POST,
            &format!("/api/transfers/{}", transfer.id),
            Some(serde_json::to_value(input)?),
        )
        .await?;
    Ok(serde_json::from_str(&text)?)
}

use sha2::Digest;
