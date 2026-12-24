pub(crate) mod mcp;

use super::{
    AgentComment, AgentReply, DeleteThreadContent, LifecycleInput, LifecycleResult, Observation,
    ThreadDeletion, hosted_auth::HostedAuth, insert_bridge,
};
use crate::{
    portable,
    store::{
        self, Attachment, Attempt, ReplyAttempt, Store, StoreError,
        hosted_access::{self as db, AccessResult, Action, ArtifactRole, Capabilities, Tx},
        hosted_auth::Principal,
    },
};
use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, FromRequestParts, Path, Query, State},
    http::{HeaderMap, StatusCode, header, request::Parts},
    response::{
        Html, IntoResponse, Response, Sse,
        sse::{Event, KeepAlive},
    },
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    convert::Infallible,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use uuid::Uuid;

type App = Arc<HostedAuth>;
struct Signed(Principal);
impl FromRequestParts<App> for Signed {
    type Rejection = StoreError;
    async fn from_request_parts(parts: &mut Parts, app: &App) -> AccessResult<Self> {
        let p = app
            .authenticate(&parts.headers)
            .await?
            .ok_or(StoreError::Unauthorized)?;
        Ok(Self(p))
    }
}
async fn guarded(
    app: &App,
    p: &Principal,
    id: &str,
    action: Action,
) -> AccessResult<(Tx, Capabilities)> {
    let mut tx = app.store.access_tx().await?;
    let caps = db::authorize(&mut tx, p, id, action).await?;
    Ok((tx, caps))
}
async fn guarded_read(
    app: &App,
    p: &Principal,
    id: &str,
    action: Action,
) -> AccessResult<(Tx, Capabilities)> {
    let mut tx = app.store.pool().begin().await?;
    let caps = db::authorize(&mut tx, p, id, action).await?;
    Ok((tx, caps))
}
async fn human(app: &App, p: &Principal) -> AccessResult<Tx> {
    let mut tx = app.store.access_tx().await?;
    db::human(&mut tx, p).await?;
    Ok(tx)
}
async fn done(tx: Tx) -> AccessResult<StatusCode> {
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) fn router(app: App) -> Router {
    let review = Router::new()
        .route("/api/reviews", get(list))
        .route("/api/notifications", post(notifications))
        .route("/api/reviews/{id}", get(snapshot))
        .route("/api/reviews/{id}/thumbnail", get(thumbnail))
        .route("/api/reviews/{id}/export", get(export))
        .route("/api/reviews/{id}/events", get(events))
        .route("/api/reviews/{id}/preview-ticket", post(ticket))
        .route("/preview/{artifact}/{revision}", get(preview))
        .route("/api/reviews/{id}/threads", post(create_thread))
        .route("/api/reviews/{id}/threads/{thread}/attach", post(attach))
        .route("/api/reviews/{id}/threads/{thread}/replies", post(reply))
        .route(
            "/api/reviews/{id}/threads/{thread}/delete",
            post(delete_thread_content),
        )
        .route(
            "/api/reviews/{id}/threads/{thread}/{action}",
            post(lifecycle),
        )
        .route("/api/reviews/{id}/agent/threads", post(agent_comment))
        .route(
            "/api/threads/{id}/{thread}/agent/replies",
            post(agent_reply),
        )
        .route("/api/threads/{id}/{thread}", get(lookup).post(lookup))
        .route("/api/reviews/{id}/observations/{request}", post(observed))
        .route("/api/reviews/{id}/access", get(management))
        .route("/api/reviews/{id}/access/people", get(directory))
        .route(
            "/api/reviews/{id}/access/request",
            get(request_status).post(request_access),
        )
        .route("/api/reviews/{id}/access/grants", post(grants))
        .route(
            "/api/reviews/{id}/access/grants/{person}",
            post(update_grant),
        )
        .route(
            "/api/reviews/{id}/access/requests/{request}",
            post(decision),
        )
        .route("/api/reviews/{id}/access/invitations", post(invite))
        .route(
            "/api/reviews/{id}/access/invitations/{invitation}",
            post(revoke_invite),
        )
        .route("/api/reviews/{id}/access/redeem", post(redeem))
        .route("/api/reviews/{id}/access/audience", post(audience))
        .route("/api/reviews/{id}/automation", post(issue_automation))
        .route(
            "/api/reviews/{id}/automation/{credential}/revoke",
            post(revoke_automation),
        )
        .route("/api/transfer-destination", get(transfer_destination))
        .route("/api/organizations", get(organizations).post(create_org))
        .route(
            "/api/organizations/{org}/members",
            get(roster).post(add_members),
        )
        .route("/api/organizations/{org}/lookup", post(lookup_account))
        .route("/api/organizations/{org}/workspace", post(set_workspace))
        .route(
            "/api/organizations/{org}/workspace/removals",
            post(remove_automatic_members),
        )
        .route(
            "/api/organizations/{org}/members/{person}",
            post(change_member),
        )
        .route("/api/organizations/{org}/recover/{review}", post(recover))
        .layer(DefaultBodyLimit::max(128 * 1024));
    let upload = Router::new()
        .route("/api/publish", post(publish))
        .layer(DefaultBodyLimit::max(6 * 1024 * 1024))
        .merge(
            Router::new()
                .route("/api/transfers/{id}", post(transfer_receive))
                .layer(DefaultBodyLimit::max(64 * 1024 * 1024)),
        );
    review
        .merge(upload)
        .merge(super::delivery::Queue::Authenticated(app.clone()).routes())
        .with_state(app)
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Publish {
    html: String,
    title: Option<String>,
    review: Option<Uuid>,
    organization_id: Option<String>,
    #[serde(default)]
    allow_connect: Vec<String>,
}
async fn publish(
    State(app): State<App>,
    Signed(p): Signed,
    Json(input): Json<Publish>,
) -> AccessResult<Json<Value>> {
    publish_revision(&app, &p, input).await.map(Json)
}

async fn publish_revision(app: &App, p: &Principal, input: Publish) -> AccessResult<Value> {
    let doc = portable::validate_html(input.html.into_bytes(), PathBuf::from("published.html"))
        .map_err(|_| StoreError::Invalid)?;
    let allowed = crate::connect::approved(&doc.connect_origins, &input.allow_connect)
        .map_err(|_| StoreError::Invalid)?;
    let id = input.review.map(|u| u.to_string());
    // Avoid holding the sole database connection across an object upload.
    // publish() repeats authorization under the final write lock.
    if app.store.artifacts().is_external() {
        let mut tx = app.store.pool().begin().await?;
        db::authorize_publish(&mut tx, p, id.as_deref(), input.organization_id.as_deref()).await?;
        tx.commit().await?;
    }
    let doc = app
        .store
        .prepare_revision(doc, id.as_deref(), input.title.as_deref())
        .await?;
    let mut tx = app.store.access_tx().await?;
    let (review, revision, mut version, title, _) = db::publish(
        &app.store,
        &mut tx,
        p,
        doc,
        id.as_deref(),
        input.title.as_deref(),
        input.organization_id.as_deref(),
    )
    .await?;
    if store::connect::set(&mut tx, &review, &revision, &allowed).await? {
        db::audit(
            &mut tx,
            p,
            &review,
            "connect_approval",
            &json!({
                "revision":revision, "origins":allowed
            })
            .to_string(),
        )
        .await?;
        version += 1;
    }
    tx.commit().await?;
    let mut result = json!({"schema_version":1,"review_id":review,"revision":revision,"version":version,"title":title,"review_url":format!("{}/reviews/{review}",app.app_origin)});
    if !allowed.is_empty() {
        result["connect_allowed"] = json!(allowed);
    }
    Ok(result)
}
async fn list(
    State(app): State<App>,
    Signed(p): Signed,
) -> AccessResult<Json<Vec<store::ReviewSummary>>> {
    list_reviews(&app, &p).await.map(Json)
}

async fn list_reviews(app: &App, p: &Principal) -> AccessResult<Vec<store::ReviewSummary>> {
    let mut tx = app.store.pool().begin().await?;
    db::list(&mut tx, p).await
}
async fn notifications(
    State(app): State<App>,
    Signed(p): Signed,
    headers: HeaderMap,
    Json(input): Json<super::notifications::FeedRequest>,
) -> AccessResult<Json<super::notifications::Feed>> {
    if !app.verify_browser_write(&headers, &p) {
        return Err(StoreError::Forbidden);
    }
    super::notifications::hosted_feed(&app, &p, input).await
}
#[derive(Deserialize)]
struct SnapshotQuery {
    #[serde(default)]
    defer_preview: bool,
}

async fn snapshot(
    State(app): State<App>,
    Signed(p): Signed,
    Path(id): Path<String>,
    Query(query): Query<SnapshotQuery>,
) -> AccessResult<Response> {
    let (mut tx, result) = review_state(&app, &p, &id, query.defer_preview).await?;
    let mut response = Json(result).into_response();
    if !query.defer_preview {
        use crate::store::submissions::Caller;
        match Store::submission_scope(&mut tx, &id, Caller::Account(&p)).await {
            Ok(scope) => {
                response
                    .headers_mut()
                    .insert(super::submissions::SCOPE, scope.parse().unwrap());
            }
            Err(StoreError::Unauthorized | StoreError::NotFound | StoreError::Forbidden) => (),
            Err(error) => return Err(error),
        }
    }
    tx.commit().await?;
    Ok(response)
}

async fn review_state(
    app: &App,
    p: &Principal,
    id: &str,
    defer_preview: bool,
) -> AccessResult<(Tx, Value)> {
    let (mut tx, c) = if defer_preview {
        guarded_read(app, p, id, Action::View).await?
    } else {
        guarded(app, p, id, Action::View).await?
    };
    let result = db::snapshot(&mut tx, p, id, &c, &app.preview_origin, defer_preview).await?;
    Ok((tx, result))
}

async fn thumbnail(
    State(app): State<App>,
    Signed(p): Signed,
    Path(id): Path<String>,
) -> AccessResult<Json<Value>> {
    let (mut tx, _) = guarded(&app, &p, &id, Action::View).await?;
    let url = db::ticket(&mut tx, &p, &id, None, &app.preview_origin).await?;
    tx.commit().await?;
    Ok(Json(json!({"url":url})))
}
#[derive(Deserialize)]
struct Revision {
    revision: String,
    connect: Option<String>,
}
async fn ticket(
    State(app): State<App>,
    Signed(p): Signed,
    Path(id): Path<String>,
    Json(input): Json<Revision>,
) -> AccessResult<Json<Value>> {
    let (mut tx, _) = guarded(&app, &p, &id, Action::View).await?;
    let url = db::ticket_with_connect(
        &mut tx,
        &p,
        &id,
        Some(&input.revision),
        &app.preview_origin,
        input.connect.as_deref(),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"url":url})))
}
#[derive(Deserialize)]
struct Ticket {
    ticket: String,
    connect: Option<String>,
}
async fn preview(
    State(app): State<App>,
    Path((artifact, rev)): Path<(String, String)>,
    Query(input): Query<Ticket>,
    headers: HeaderMap,
) -> AccessResult<Response> {
    if headers.get("sec-fetch-dest").is_some_and(|d| d != "iframe") {
        return Err(StoreError::Forbidden);
    }
    let mut tx = app.store.access_tx().await?;
    let (html, offset, size, grant) = db::consume_ticket_with_connect(
        &mut tx,
        &artifact,
        &rev,
        &input.ticket,
        input.connect.as_deref(),
    )
    .await?;
    tx.commit().await?;
    let mut html = store::decode_html(app.store.artifacts().resolve(&rev, html, size).await?)?;
    insert_bridge(&mut html, offset as usize);
    if let Some(grant) = grant {
        Ok((
            [(
                "content-security-policy",
                grant.policy(app.preview_csp.to_str().unwrap()),
            )],
            Html(html),
        )
            .into_response())
    } else {
        Ok(Html(html).into_response())
    }
}
#[derive(Deserialize)]
struct Export {
    revision: Option<String>,
}
async fn export(
    State(app): State<App>,
    Signed(p): Signed,
    Path(id): Path<String>,
    Query(input): Query<Export>,
) -> AccessResult<Response> {
    let (title, html, _) = export_revision(&app, &p, &id, input.revision.as_deref()).await?;
    let filename = super::hosted::sanitize_filename(&title);
    Ok((
        [
            (header::CONTENT_TYPE, "text/html; charset=utf-8".into()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{filename}.html\""),
            ),
        ],
        html,
    )
        .into_response())
}

async fn export_revision(
    app: &App,
    p: &Principal,
    id: &str,
    revision: Option<&str>,
) -> AccessResult<(String, String, String)> {
    let (mut tx, _) = guarded_read(app, p, id, Action::View).await?;
    let (title, html, digest, size) = db::export(&mut tx, id, revision).await?;
    tx.commit().await?;
    let html = store::decode_html(app.store.artifacts().resolve(&digest, html, size).await?)?;
    Ok((title, html, digest))
}

async fn create_thread(
    State(app): State<App>,
    Signed(p): Signed,
    Path(id): Path<String>,
    Json(input): Json<Attempt>,
) -> AccessResult<Json<store::Thread>> {
    let (mut tx, _) = guarded(&app, &p, &id, Action::Comment).await?;
    let queued = input.send_to_agent;
    let t = db::create_thread(&mut tx, &p, &id, input).await?;
    tx.commit().await?;
    if queued {
        let _ = app.delivery_updates.send(id);
    }
    Ok(Json(t))
}
async fn agent_comment(
    State(app): State<App>,
    Signed(p): Signed,
    Path(id): Path<String>,
    Json(input): Json<AgentComment>,
) -> AccessResult<Json<store::Thread>> {
    post_comment(&app, &p, &id, input, None).await.map(Json)
}

async fn post_comment(
    app: &App,
    p: &Principal,
    id: &str,
    input: AgentComment,
    expected_revision: Option<&str>,
) -> AccessResult<store::Thread> {
    let (mut tx, _) = guarded(app, p, id, Action::Comment).await?;
    let t = db::agent_comment(
        &mut tx,
        p,
        id,
        &input.attempt,
        input.anchor,
        &input.body,
        expected_revision,
    )
    .await?;
    tx.commit().await?;
    Ok(t)
}
async fn attach(
    State(app): State<App>,
    Signed(p): Signed,
    Path((id, thread)): Path<(String, String)>,
    Json(input): Json<Attachment>,
) -> AccessResult<Json<store::Thread>> {
    let (mut tx, _) = guarded(&app, &p, &id, Action::Edit).await?;
    let t = Store::attach_in(&mut tx, &id, &thread, input).await?;
    tx.commit().await?;
    Ok(Json(t))
}
async fn reply(
    State(app): State<App>,
    Signed(p): Signed,
    Path((id, thread)): Path<(String, String)>,
    Json(input): Json<ReplyAttempt>,
) -> AccessResult<Json<store::Reply>> {
    save_reply(&app, &p, &id, &thread, &input.attempt, &input.body, false)
        .await
        .map(Json)
}
async fn agent_reply(
    State(app): State<App>,
    Signed(p): Signed,
    Path((id, thread)): Path<(String, String)>,
    Json(input): Json<AgentReply>,
) -> AccessResult<Json<store::Reply>> {
    if input.acknowledge {
        super::delivery::require_cli(&p)?;
        let (mut tx, _) = guarded(&app, &p, &id, Action::Edit).await?;
        let actor = db::actor(&mut tx, &p, true).await?;
        let (reply, _) = Store::reply_in(
            &mut tx,
            &id,
            &thread,
            &input.attempt,
            &input.body,
            actor,
            true,
        )
        .await?;
        tx.commit().await?;
        let _ = app.delivery_updates.send(id);
        return Ok(Json(reply));
    }
    save_reply(&app, &p, &id, &thread, &input.attempt, &input.body, true)
        .await
        .map(Json)
}
async fn save_reply(
    app: &App,
    p: &Principal,
    id: &str,
    thread: &str,
    attempt: &str,
    body: &str,
    agent_write: bool,
) -> AccessResult<store::Reply> {
    let (mut tx, _) = guarded(app, p, id, Action::Comment).await?;
    let actor = db::actor(&mut tx, p, agent_write).await?;
    let (r, _) = Store::reply_in(&mut tx, id, thread, attempt, body, actor, false).await?;
    tx.commit().await?;
    Ok(r)
}
async fn delete_thread_content(
    State(app): State<App>,
    Signed(p): Signed,
    Path((id, thread)): Path<(String, String)>,
    Json(input): Json<DeleteThreadContent>,
) -> AccessResult<StatusCode> {
    let (mut tx, caps) = guarded(&app, &p, &id, Action::View).await?;
    db::human(&mut tx, &p).await?;
    if !caps.comment && !caps.manage_access {
        return Err(StoreError::Forbidden);
    }
    let access = ThreadDeletion::account(&p.user_id, caps.comment, caps.manage_access);
    Store::delete_thread_content_in(&mut tx, &id, &thread, input, access).await?;
    done(tx).await
}

async fn lifecycle(
    State(app): State<App>,
    Signed(p): Signed,
    Path((id, thread, action)): Path<(String, String, String)>,
    body: Bytes,
) -> AccessResult<Json<LifecycleResult>> {
    let state = match action.as_str() {
        "resolve" => "resolved",
        "reopen" => "open",
        _ => return Err(StoreError::NotFound),
    };
    let input: LifecycleInput = if body.is_empty() {
        LifecycleInput::default()
    } else {
        serde_json::from_slice(&body).map_err(|_| StoreError::Invalid)?
    };
    let (mut tx, _) = guarded(&app, &p, &id, Action::Edit).await?;
    let actor = db::actor(&mut tx, &p, false).await?;
    let (thread, changed) =
        Store::lifecycle_in(&mut tx, &id, &thread, state, actor, input.if_status_version).await?;
    tx.commit().await?;
    Ok(Json(LifecycleResult { thread, changed }))
}

async fn lookup(
    State(app): State<App>,
    Signed(p): Signed,
    Path((id, thread)): Path<(String, String)>,
) -> AccessResult<Json<Value>> {
    let (mut tx, _) = guarded(&app, &p, &id, Action::View).await?;
    let (request, _) = db::observe_start(&mut tx, &p, &id, &thread).await?;
    tx.commit().await?;
    tokio::time::sleep(Duration::from_millis(800)).await;
    let (mut tx, _) = guarded(&app, &p, &id, Action::View).await?;
    let v = db::observe_finish(&mut tx, &p, &id, &thread, &request).await?;
    tx.commit().await?;
    Ok(Json(v))
}

async fn observed(
    State(app): State<App>,
    Signed(p): Signed,
    Path((id, request)): Path<(String, String)>,
    Json(input): Json<Observation>,
) -> AccessResult<StatusCode> {
    let (mut tx, _) = guarded(&app, &p, &id, Action::View).await?;
    let status = serde_json::to_value(input.status)?;
    db::observe_submit(
        &mut tx,
        &p,
        &id,
        &request,
        &input.revision,
        status.as_str().ok_or(StoreError::Invalid)?,
    )
    .await?;
    done(tx).await
}

pub(crate) const MAX_STREAMS_PER_CREDENTIAL: usize = 8;
const MAX_STREAMS_PER_INSTANCE: usize = 64;

#[derive(Clone, Default)]
pub(super) struct StreamSlots(Arc<Mutex<StreamCounts>>);

#[derive(Default)]
struct StreamCounts {
    total: usize,
    per_credential: HashMap<String, usize>,
}

impl StreamSlots {
    pub(super) fn acquire(&self, credential: &str) -> AccessResult<StreamSlot> {
        let mut counts = self.0.lock().expect("stream slots lock");
        if counts.total >= MAX_STREAMS_PER_INSTANCE {
            return Err(StoreError::RateLimited);
        }
        let active = counts
            .per_credential
            .entry(credential.to_owned())
            .or_default();
        if *active >= MAX_STREAMS_PER_CREDENTIAL {
            return Err(StoreError::RateLimited);
        }
        *active += 1;
        counts.total += 1;
        Ok(StreamSlot {
            slots: self.clone(),
            credential: credential.to_owned(),
        })
    }
}

pub(super) struct StreamSlot {
    slots: StreamSlots,
    credential: String,
}

impl Drop for StreamSlot {
    fn drop(&mut self) {
        let mut counts = self.slots.0.lock().expect("stream slots lock");
        let active = counts
            .per_credential
            .get_mut(&self.credential)
            .expect("active stream credential");
        *active -= 1;
        if *active == 0 {
            counts.per_credential.remove(&self.credential);
        }
        counts.total -= 1;
    }
}

#[cfg(test)]
mod stream_tests {
    use super::*;

    #[test]
    fn stream_slots_limit_the_instance_across_credentials() {
        let slots = StreamSlots::default();
        let active: Vec<_> = (0..MAX_STREAMS_PER_INSTANCE)
            .map(|i| slots.acquire(&format!("credential-{i}")).unwrap())
            .collect();
        assert!(matches!(
            slots.acquire("other"),
            Err(StoreError::RateLimited)
        ));
        drop(active);
        assert!(slots.acquire("other").is_ok());
    }
}

struct Subscription {
    app: App,
    p: Principal,
    id: String,
    version: i64,
    caps: Capabilities,
    ended: bool,
    _slot: StreamSlot,
}
async fn events(
    State(app): State<App>,
    Signed(p): Signed,
    Path(id): Path<String>,
) -> AccessResult<Response> {
    let (tx, caps) = guarded_read(&app, &p, &id, Action::View).await?;
    tx.commit().await?;
    let slot = app.streams.acquire(&p.credential_id)?;
    let state = Subscription {
        app,
        p,
        id,
        version: -1,
        caps,
        ended: false,
        _slot: slot,
    };
    let stream = futures_util::stream::unfold(state, |mut s| async move {
        if s.ended {
            return None;
        }
        loop {
            if *s.app.shutdown.borrow() {
                return None;
            }
            if s.version >= 0 {
                tokio::time::sleep(Duration::from_millis(300)).await;
            }
            let check = stream_event(&mut s).await;
            match check {
                Ok(Some(event)) => return Some((Ok::<_, Infallible>(event), s)),
                Ok(None) => continue,
                Err(StoreError::Unauthorized | StoreError::NotFound | StoreError::Forbidden) => {
                    s.ended = true;
                    return Some((Ok(Event::default().event("revoked").data("refresh")), s));
                }
                Err(_) => return None,
            }
        }
    });
    Ok(Sse::new(stream)
        .keep_alive(KeepAlive::default())
        .into_response())
}
async fn stream_event(s: &mut Subscription) -> AccessResult<Option<Event>> {
    let (mut tx, caps) = guarded_read(&s.app, &s.p, &s.id, Action::View).await?;
    let version: i64 = sqlx::query_scalar("SELECT version FROM registrations WHERE review=$1")
        .bind(&s.id)
        .fetch_one(&mut *tx)
        .await
        .map_err(StoreError::Storage)?;
    let access_changed = caps != s.caps;
    if access_changed || version != s.version {
        tx.commit().await?;
        s.caps = caps;
        s.version = version;
        let event = Event::default().data("refresh");
        return Ok(Some(if access_changed {
            event.event("access")
        } else {
            event
        }));
    }
    let has_observation = db::pending_observation(&mut tx, &s.p, &s.id)
        .await?
        .is_some();
    tx.commit().await?;
    if !has_observation {
        return Ok(None);
    }

    // The write transaction checks both participants again before recording delivery.
    let (mut tx, _) = guarded(&s.app, &s.p, &s.id, Action::View).await?;
    let observation = db::next_observation(&mut tx, &s.p, &s.id).await?;
    tx.commit().await?;
    Ok(observation.map(|q| Event::default().event("observe").data(q.to_string())))
}

async fn management(
    State(app): State<App>,
    Signed(p): Signed,
    Path(id): Path<String>,
) -> AccessResult<Json<Value>> {
    let (mut tx, _) = guarded_read(&app, &p, &id, Action::Manage).await?;
    let mut result = db::management_for(&mut tx, &id, Some(&p.user_id)).await?;
    let publication = store::hosted_publication::current(&mut tx, &id)
        .await?
        .map(|publication| publication.link(&app.app_origin));
    result["publication"] = serde_json::to_value(publication)?;
    result["can_publish_publicly"] = json!(true);
    tx.commit().await?;
    Ok(Json(result))
}
#[derive(Deserialize)]
struct Search {
    #[serde(default)]
    q: String,
}
async fn directory(
    State(app): State<App>,
    Signed(p): Signed,
    Path(id): Path<String>,
    Query(input): Query<Search>,
) -> AccessResult<Json<Value>> {
    let (mut tx, _) = guarded_read(&app, &p, &id, Action::Manage).await?;
    Ok(Json(db::directory(&mut tx, &id, &input.q).await?))
}
async fn audience(
    State(app): State<App>,
    Signed(p): Signed,
    Path(id): Path<String>,
    Json(input): Json<db::Audience>,
) -> AccessResult<StatusCode> {
    let (mut tx, _) = guarded(&app, &p, &id, Action::Manage).await?;
    db::set_audience(&mut tx, &p, &id, input).await?;
    let status = done(tx).await?;
    app.board_presence.notify_access();
    Ok(status)
}
async fn grants(
    State(app): State<App>,
    Signed(p): Signed,
    Path(id): Path<String>,
    Json(input): Json<db::GrantInput>,
) -> AccessResult<StatusCode> {
    let (mut tx, _) = guarded(&app, &p, &id, Action::Manage).await?;
    db::add_people(&mut tx, &p, &id, input).await?;
    let status = done(tx).await?;
    app.board_presence.notify_access();
    Ok(status)
}
async fn update_grant(
    State(app): State<App>,
    Signed(p): Signed,
    Path((id, person)): Path<(String, String)>,
    Json(input): Json<db::GrantUpdate>,
) -> AccessResult<StatusCode> {
    let (mut tx, _) = guarded(&app, &p, &id, Action::Manage).await?;
    db::update_grant(&mut tx, &p, &id, &person, input).await?;
    let status = done(tx).await?;
    app.board_presence.notify_access();
    Ok(status)
}
async fn decision(
    State(app): State<App>,
    Signed(p): Signed,
    Path((id, request)): Path<(String, String)>,
    Json(input): Json<db::Decision>,
) -> AccessResult<StatusCode> {
    let (mut tx, _) = guarded(&app, &p, &id, Action::Manage).await?;
    db::decide(&mut tx, &p, &id, &request, input).await?;
    let status = done(tx).await?;
    app.board_presence.notify_access();
    Ok(status)
}
async fn invite(
    State(app): State<App>,
    Signed(p): Signed,
    Path(id): Path<String>,
    Json(input): Json<db::InviteInput>,
) -> AccessResult<Json<Value>> {
    let (mut tx, _) = guarded(&app, &p, &id, Action::Manage).await?;
    let token = db::invite(&mut tx, &p, &id, input).await?;
    tx.commit().await?;
    Ok(Json(
        json!({"url":format!("{}/reviews/{id}?invite={token}",app.app_origin)}),
    ))
}
#[derive(Deserialize)]
struct InviteAction {
    action: String,
}
async fn revoke_invite(
    State(app): State<App>,
    Signed(p): Signed,
    Path((id, invite)): Path<(String, String)>,
    Json(input): Json<InviteAction>,
) -> AccessResult<StatusCode> {
    let (mut tx, _) = guarded(&app, &p, &id, Action::Manage).await?;
    if input.action != "revoke" {
        return Err(StoreError::Invalid);
    }
    db::revoke_invite(&mut tx, &p, &id, &invite).await?;
    done(tx).await
}
#[derive(Deserialize)]
struct Token {
    token: String,
}
async fn redeem(
    State(app): State<App>,
    Signed(p): Signed,
    Path(id): Path<String>,
    Json(input): Json<Token>,
) -> AccessResult<Json<Value>> {
    let mut tx = human(&app, &p).await?;
    let value = db::redeem(&mut tx, &p, &id, &input.token).await?;
    tx.commit().await?;
    app.board_presence.notify_access();
    Ok(Json(value))
}
async fn request_status(
    State(app): State<App>,
    Signed(p): Signed,
    Path(id): Path<String>,
) -> AccessResult<Json<Value>> {
    let mut tx = app.store.pool().begin().await?;
    db::human(&mut tx, &p).await?;
    Ok(Json(db::request_status(&mut tx, &p, &id).await?))
}
#[derive(Deserialize)]
struct RequestMessage {
    #[serde(default)]
    message: String,
}
async fn request_access(
    State(app): State<App>,
    Signed(p): Signed,
    Path(id): Path<String>,
    Json(input): Json<RequestMessage>,
) -> AccessResult<Json<Value>> {
    let mut tx = human(&app, &p).await?;
    let value = db::request_access(&mut tx, &p, &id, &input.message).await?;
    tx.commit().await?;
    Ok(Json(value))
}
#[derive(Deserialize)]
struct Automation {
    role: ArtifactRole,
    expires_in: i64,
}
async fn issue_automation(
    State(app): State<App>,
    Signed(p): Signed,
    Path(id): Path<String>,
    Json(input): Json<Automation>,
) -> AccessResult<Json<Value>> {
    let mut tx = human(&app, &p).await?;
    let value = db::issue_automation(&mut tx, &p, &id, input.role, input.expires_in).await?;
    tx.commit().await?;
    Ok(Json(value))
}
async fn revoke_automation(
    State(app): State<App>,
    Signed(p): Signed,
    Path((id, credential)): Path<(String, String)>,
) -> AccessResult<StatusCode> {
    let mut tx = human(&app, &p).await?;
    db::revoke_automation(&mut tx, &p, &id, &credential).await?;
    done(tx).await
}
async fn organizations(State(app): State<App>, Signed(p): Signed) -> AccessResult<Json<Value>> {
    list_organizations(&app, &p).await.map(Json)
}

async fn list_organizations(app: &App, p: &Principal) -> AccessResult<Value> {
    let mut tx = human(app, p).await?;
    db::organizations(&mut tx, p).await
}
#[derive(Deserialize)]
struct Organization {
    #[serde(default)]
    require_new_name: bool,
    name: String,
    owner_id: String,
}
async fn create_org(
    State(app): State<App>,
    Signed(p): Signed,
    Json(input): Json<Organization>,
) -> AccessResult<Json<Value>> {
    let mut tx = human(&app, &p).await?;
    let value = db::create_org(
        &mut tx,
        &p,
        &input.name,
        &input.owner_id,
        input.require_new_name,
    )
    .await?;
    tx.commit().await?;
    Ok(Json(value))
}
async fn roster(
    State(app): State<App>,
    Signed(p): Signed,
    Path(org): Path<String>,
) -> AccessResult<Json<Value>> {
    let mut tx = human(&app, &p).await?;
    let mut roster = db::roster(&mut tx, &p, &org).await?;
    roster["google_workspace"] = json!(app.google_workspace());
    Ok(Json(roster))
}

#[derive(Deserialize)]
struct Lookup {
    email: String,
}

async fn lookup_account(
    State(app): State<App>,
    Signed(p): Signed,
    Path(org): Path<String>,
    Json(input): Json<Lookup>,
) -> AccessResult<Json<Value>> {
    let mut tx = human(&app, &p).await?;
    Ok(Json(
        db::memberships::lookup_account(&mut tx, &p, &org, &input.email).await?,
    ))
}

#[derive(Deserialize)]
struct Members {
    user_ids: Vec<String>,
}

async fn add_members(
    State(app): State<App>,
    Signed(p): Signed,
    Path(org): Path<String>,
    Json(input): Json<Members>,
) -> AccessResult<StatusCode> {
    let mut tx = human(&app, &p).await?;
    db::memberships::add_members(&mut tx, &p, &org, &input.user_ids).await?;
    let status = done(tx).await?;
    app.board_presence.notify_access();
    Ok(status)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Workspace {
    #[serde(deserialize_with = "Option::deserialize")]
    domain: Option<String>,
}

async fn set_workspace(
    State(app): State<App>,
    Signed(p): Signed,
    Path(org): Path<String>,
    Json(input): Json<Workspace>,
) -> AccessResult<StatusCode> {
    let mut tx = human(&app, &p).await?;
    if input.domain.is_some() && !app.google_workspace() {
        return Err(StoreError::Invalid);
    }
    db::memberships::set_workspace(&mut tx, &p, &org, input.domain.as_deref()).await?;
    done(tx).await
}

#[derive(Deserialize)]
struct Removals {
    members: Vec<db::memberships::AutomaticMember>,
}

async fn remove_automatic_members(
    State(app): State<App>,
    Signed(p): Signed,
    Path(org): Path<String>,
    Json(input): Json<Removals>,
) -> AccessResult<StatusCode> {
    let mut tx = human(&app, &p).await?;
    db::memberships::remove_automatic_members(&mut tx, &p, &org, &input.members).await?;
    let status = done(tx).await?;
    app.board_presence.notify_access();
    Ok(status)
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Membership {
    #[serde(deserialize_with = "Option::deserialize")]
    role: Option<String>,
    expected: Option<db::MembershipSnapshot>,
}
async fn change_member(
    State(app): State<App>,
    Signed(p): Signed,
    Path((org, user)): Path<(String, String)>,
    Json(input): Json<Membership>,
) -> AccessResult<StatusCode> {
    let mut tx = human(&app, &p).await?;
    db::change_member(
        &mut tx,
        &p,
        &org,
        &user,
        input.role.as_deref(),
        input.expected.as_ref(),
    )
    .await?;
    let status = done(tx).await?;
    app.board_presence.notify_access();
    Ok(status)
}
#[derive(Deserialize)]
struct Person {
    user_id: String,
}
async fn recover(
    State(app): State<App>,
    Signed(p): Signed,
    Path((org, review)): Path<(String, String)>,
    Json(input): Json<Person>,
) -> AccessResult<StatusCode> {
    let mut tx = human(&app, &p).await?;
    db::recover(&mut tx, &p, &org, &review, &input.user_id).await?;
    let status = done(tx).await?;
    app.board_presence.notify_access();
    Ok(status)
}

async fn transfer_destination(
    State(app): State<App>,
    Signed(p): Signed,
) -> AccessResult<Json<Value>> {
    super::transfer::signed_destination(&app, &p).await
}

async fn transfer_receive(
    State(app): State<App>,
    Signed(p): Signed,
    Path(id): Path<Uuid>,
    Json(input): Json<store::transfer::Incoming>,
) -> AccessResult<Json<store::transfer::Receipt>> {
    Ok(Json(app.store.receive_transfer(id, Some(&p), input).await?))
}
