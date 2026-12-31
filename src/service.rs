mod board_reviews;
mod board_share;
mod boards;
mod canvas_embed;
mod delivery;
mod guest;
mod home;
mod hosted;
pub(crate) mod hosted_access;
pub(crate) mod hosted_auth;
mod hosted_publication;
mod notifications;
mod preferences;
mod rate_limit;
mod submissions;
mod theme;
mod transfer;

pub use hosted::serve_hosted;
#[cfg(test)]
pub(crate) use hosted_publication::router as publication_router;

use crate::{
    owner::{Owner, lock_file},
    sources::Sources,
    store::{
        Actor, Attachment, Attempt, ReplyAttempt, Store, StoreError, Thread,
        thread_deletion::{DeleteThreadContent, ThreadDeletion},
    },
    tailnet::{self, Node},
};
use anyhow::{Context, Result};
use axum::{
    Extension, Json, Router,
    body::Bytes,
    extract::rejection::JsonRejection,
    extract::{DefaultBodyLimit, Path, Query, Request, State},
    http::{HeaderMap, Method, StatusCode, header},
    middleware::{self, Next},
    response::{
        Html, IntoResponse, Response, Sse,
        sse::{Event, KeepAlive},
    },
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap, convert::Infallible, ffi::OsStr, os::unix::ffi::OsStrExt, path::PathBuf,
    sync::Arc, time::Duration,
};
use tokio::{
    net::TcpListener,
    sync::{Mutex, broadcast, oneshot, watch},
};
use uuid::Uuid;

#[derive(Clone, Serialize)]
struct ObservationRequest {
    version: i64,
    review: String,
    thread: String,
    revision: String,
    request: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum TargetStatus {
    Attached,
    Hidden,
    Ambiguous,
    Removed,
    Unavailable,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct Observation {
    revision: String,
    status: TargetStatus,
}

struct Service {
    directory: PathBuf,
    preferences: std::sync::Mutex<()>,
    transfer_lock: Mutex<()>,
    owner: Owner,
    store: Store,
    sources: Sources,
    updates: broadcast::Sender<String>,
    submission_updates: broadcast::Sender<String>,
    observe: broadcast::Sender<ObservationRequest>,
    observations: broadcast::Sender<(String, String, Observation)>,
    shutdown: watch::Sender<bool>,
    tailnet_links: Mutex<HashMap<String, TailnetLink>>,
    shares: guest::Shares,
    board_presence: boards::PresenceRooms,
    notifications: notifications::Notifications,
}

struct TailnetLink {
    node: Node,
    port: u16,
    retire: oneshot::Sender<()>,
}

impl TailnetLink {
    fn serve(
        node: Node,
        port: u16,
        listener: TcpListener,
        routes: Router,
        mut shutdown: watch::Receiver<bool>,
    ) -> Self {
        let (retire, retired) = oneshot::channel();
        tokio::spawn(async move {
            let _ = axum::serve(listener, routes)
                .with_graceful_shutdown(async move {
                    tokio::select! {
                        _ = shutdown.changed() => (),
                        _ = retired => (),
                    }
                })
                .await;
        });
        Self { node, port, retire }
    }

    fn retire(self) {
        let _ = self.retire.send(());
    }

    fn urls(&self, review: &str, fragment: &str) -> serde_json::Value {
        let port = self.port;
        let ip = self.node.ip;
        serde_json::json!({
            "ip_url": format!("http://{ip}:{port}/reviews/{review}{fragment}"),
            "dns_url": self.node.name.as_ref().map(|name| format!("http://{name}:{port}/reviews/{review}{fragment}")),
        })
    }
}

type App = Arc<Service>;
const SHELL_POLICY: &str = "default-src 'none'; script-src 'self'; manifest-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' blob: data:; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const PREVIEW_POLICY: &str = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'";
const BRIDGE: &str = include_str!("preview-bridge.html");

fn insert_bridge(html: &mut String, offset: usize) {
    // The bridge needs the validated declarations even if the page puts its
    // metadata after the first script. It leaves optional fetch failures to
    // the artifact's fallback UI.
    let origins = crate::connect::declarations(html).unwrap_or_default();
    let mut attributes = String::new();
    if crate::portable::has_declarative_shadow(html) {
        attributes.push_str(" data-opaque-composition");
    }
    if !origins.is_empty() {
        attributes.push_str(&format!(" data-connect-origins=\"{}\"", origins.join(" ")));
    }
    if attributes.is_empty() {
        html.insert_str(offset, BRIDGE);
    } else {
        html.insert_str(
            offset,
            &BRIDGE.replacen("<script>", &format!("<script{attributes}>"), 1),
        );
    }
}

async fn admission(State(app): State<App>, req: Request, next: Next) -> Response {
    let host = app.owner.host();
    let origin = app.owner.origin();
    let headers = req.headers();
    let local_handoff =
        req.method() == axum::http::Method::GET && req.uri().path().starts_with("/owner/identity/");
    if headers.get(header::HOST).and_then(|v| v.to_str().ok()) != Some(&host)
        || headers
            .get_all(header::ORIGIN)
            .iter()
            .any(|v| v.as_bytes() != origin.as_bytes() && !(local_handoff && v == "null"))
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let mut response = protect(next.run(req).await);
    let headers = response.headers_mut();
    if local_handoff {
        headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, "null".parse().unwrap());
    }
    response
}

fn protect(mut response: Response) -> Response {
    let headers = response.headers_mut();
    headers.insert("x-content-type-options", "nosniff".parse().unwrap());
    headers.insert("referrer-policy", "no-referrer".parse().unwrap());
    headers.insert("cache-control", "no-store".parse().unwrap());
    headers
        .entry("content-security-policy")
        .or_insert(SHELL_POLICY.parse().unwrap());
    response
}

#[derive(Deserialize)]
struct TailnetQuery {
    #[serde(default)]
    write: bool,
    #[serde(default)]
    submit: bool,
    #[serde(default)]
    allow_insecure_submissions: bool,
}

async fn expose_tailnet(
    State(app): State<App>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Query(query): Query<TailnetQuery>,
    Json(node): Json<Node>,
) -> Response {
    if !authorized(&headers, &app) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    if query.write && query.submit {
        return StatusCode::BAD_REQUEST.into_response();
    }
    if query.submit
        && !query.allow_insecure_submissions
        && !tailnet::local_node()
            .await
            .is_ok_and(|local| local.ip == node.ip && local.name == node.name)
    {
        return (
            StatusCode::FORBIDDEN,
            "LAN submission links require --allow-insecure-submissions",
        )
            .into_response();
    }
    if !tailnet::private_address(node.ip)
        || (node.name.is_some() && !tailnet::is_tailnet_ipv4(node.ip))
        || node
            .name
            .as_deref()
            .is_some_and(|name| !tailnet::is_machine_name(name))
    {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let Ok(id) = Uuid::parse_str(&id) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let id = id.to_string();
    // Hold the share registry lock while checking existence and creating the
    // listener so deletion cannot leave a newly inserted obsolete link.
    let mut links = app.tailnet_links.lock().await;
    let transfer_read_only = match app.store.snapshot(&id).await {
        Ok(review) => review.transfer_read_only,
        Err(error) => return error.into_response(),
    };
    let fragment = if query.write {
        format!("#{}", app.owner.review_authority(&id))
    } else {
        String::new()
    };
    if let Some(link) = links.get(&id) {
        if link.node.ip != node.ip || link.node.name != node.name {
            return (
                StatusCode::CONFLICT,
                "Run scena stop and reopen the review to change the sharing address.",
            )
                .into_response();
        }
        return tailnet_links(&app, link, &id, &fragment, query.submit, transfer_read_only).await;
    }
    let listener = match TcpListener::bind((node.ip, 0)).await {
        Ok(listener) => listener,
        Err(error) => {
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                format!("Could not listen on the private IP: {error}"),
            )
                .into_response();
        }
    };
    let port = listener
        .local_addr()
        .expect("bound Tailscale listener")
        .port();
    let mut authorities = vec![format!("{}:{port}", node.ip)];
    if let Some(name) = &node.name {
        authorities.push(format!("{name}:{port}"));
    }
    let scope = Arc::new(TailnetScope {
        authorities,
        page: format!("/reviews/{id}"),
        snapshot: format!("/api/reviews/{id}"),
        events: format!("/api/reviews/{id}/events"),
        id: id.clone(),
    });
    let routes = review_routes()
        .route(
            "/api/preferences/peer/reviews/{id}",
            post(preferences::peer),
        )
        .layer(DefaultBodyLimit::max(128 * 1024))
        .merge(submissions::producer())
        .layer(middleware::from_fn_with_state(
            (app.clone(), scope),
            tailnet_admission,
        ))
        .with_state(app.clone());
    let link = TailnetLink::serve(node, port, listener, routes, app.shutdown.subscribe());
    let response = tailnet_links(
        &app,
        &link,
        &id,
        &fragment,
        query.submit,
        transfer_read_only,
    )
    .await;
    links.insert(id, link);
    response
}

async fn tailnet_links(
    app: &App,
    link: &TailnetLink,
    review: &str,
    fragment: &str,
    submit: bool,
    transfer_read_only: bool,
) -> Response {
    use crate::store::submissions::{Access, DEFAULT_TTL_DAYS, GrantKind};
    if !submit {
        let mut urls = link.urls(review, fragment);
        urls["transfer_read_only"] = serde_json::json!(transfer_read_only);
        return Json(urls).into_response();
    }
    match app
        .store
        .issue_submission_token(review, GrantKind::Peer, Access::Submit, DEFAULT_TTL_DAYS)
        .await
    {
        Ok(grant) => {
            let mut urls = link.urls(review, &format!("#submit={}", grant.token.unwrap()));
            urls["grant_id"] = serde_json::json!(grant.grant_id);
            urls["expires_at"] = serde_json::json!(grant.expires_at);
            urls["transfer_read_only"] = serde_json::json!(transfer_read_only);
            Json(urls).into_response()
        }
        Err(error) => error.into_response(),
    }
}

struct TailnetScope {
    authorities: Vec<String>,
    id: String,
    page: String,
    snapshot: String,
    events: String,
}

#[derive(Clone)]
struct TailnetPreview;

async fn tailnet_admission(
    State((app, scope)): State<(App, Arc<TailnetScope>)>,
    mut req: Request,
    next: Next,
) -> Response {
    let headers = req.headers();
    if headers.get_all(header::HOST).iter().count() != 1 {
        return StatusCode::FORBIDDEN.into_response();
    }
    let authorized_host = headers
        .get(header::HOST)
        .and_then(|host| host.to_str().ok())
        .filter(|host| {
            scope
                .authorities
                .iter()
                .any(|authority| host.eq_ignore_ascii_case(authority))
        });
    let Some(host) = authorized_host else {
        return StatusCode::FORBIDDEN.into_response();
    };
    let origin = format!("http://{host}");
    let mut origins = headers.get_all(header::ORIGIN).iter();
    let request_origin = origins.next();
    if request_origin.is_some_and(|value| value != origin.as_str()) || origins.next().is_some() {
        return StatusCode::FORBIDDEN.into_response();
    }
    let path = req.uri().path();
    if req.method() == Method::POST {
        if path.strip_prefix(&scope.snapshot) == Some("/submissions") {
            if submissions::token(headers).is_none() {
                return StatusCode::NOT_FOUND.into_response();
            }
            if request_origin.is_none() {
                return StatusCode::FORBIDDEN.into_response();
            }
            req.extensions_mut().insert(submissions::Peer);
            return protect(next.run(req).await);
        }
        if path != format!("/api/preferences/peer/reviews/{}", scope.id)
            && !path
                .strip_prefix(&scope.snapshot)
                .is_some_and(|suffix| suffix.starts_with('/'))
        {
            return StatusCode::NOT_FOUND.into_response();
        }
        if request_origin.is_none() || !can_write(&app, &scope.id, headers) {
            return StatusCode::FORBIDDEN.into_response();
        }
        return protect(next.run(req).await);
    }
    if req.method() != Method::GET {
        return StatusCode::FORBIDDEN.into_response();
    }
    if path == scope.page {
        let html = include_str!("../web/dist/index.html").replacen(
            "<head>",
            "<head><meta name=\"scena-access\" content=\"tailnet\">",
            1,
        );
        return protect(Html(html).into_response());
    }
    let allowed = if path.starts_with("/preview/") {
        app.store
            .snapshot(&scope.id)
            .await
            .is_ok_and(|review| path == review.preview)
    } else {
        path == scope.snapshot || path == scope.events || path.starts_with("/assets/")
    };
    if !allowed {
        return StatusCode::NOT_FOUND.into_response();
    }
    if path.starts_with("/preview/") {
        req.extensions_mut().insert(TailnetPreview);
    }
    req.extensions_mut().insert(submissions::Peer);
    protect(next.run(req).await)
}
fn authorized(headers: &HeaderMap, app: &Service) -> bool {
    headers
        .get(header::AUTHORIZATION)
        .is_some_and(|v| v.as_bytes() == format!("Bearer {}", app.owner.token).as_bytes())
}
async fn register(State(app): State<App>, headers: HeaderMap, body: Bytes) -> Response {
    if !authorized(&headers, &app) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let path = PathBuf::from(OsStr::from_bytes(&body));
    if !path.is_absolute() {
        return StatusCode::BAD_REQUEST.into_response();
    }
    match app.sources.register(&app.store, path).await {
        Ok((id, path)) => handoff(&app, &id, &path).await,
        Err(e) => (StatusCode::BAD_REQUEST, format!("{e:#}")).into_response(),
    }
}

async fn recover(State(app): State<App>, Path(id): Path<String>, headers: HeaderMap) -> Response {
    if !authorized(&headers, &app) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    match app.sources.reconcile(&app.store, &id, true).await {
        Ok(Some(path)) => handoff(&app, &id, &path).await,
        // A browser import has a stored revision but no watched file.
        Ok(None) => handoff(&app, &id, std::path::Path::new("")).await,
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn handoff(app: &Service, id: &str, path: &std::path::Path) -> Response {
    let result = async {
        let (artifact, revision) = app.store.preview_revision(id).await?;
        let (html, _) = app.store.preview(&artifact, &revision).await?;
        let requested = crate::connect::declarations(&html).unwrap_or_default();
        let allowed = app
            .store
            .connection_grant(&artifact, &revision)
            .await?
            .map(|g| g.origins)
            .unwrap_or_default();
        let transfer_read_only = app.store.transfer_state(id).await?.is_some();
        Ok::<_, StoreError>((revision, requested, allowed, transfer_read_only))
    }
    .await;
    let (revision, requested, allowed, transfer_read_only) = match result {
        Ok(value) => value,
        Err(error) => return error.into_response(),
    };
    match app.owner.publish_handoff(&app.directory, id) {
        Ok(launcher) => Json(serde_json::json!({
            "review": id, "launcher": launcher.as_os_str().as_bytes(), "source": path.display().to_string(),
            "revision": revision, "connect_requested":requested, "connect_allowed":allowed,
            "transfer_read_only":transfer_read_only,
        })).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

#[derive(Deserialize)]
struct ConnectInput {
    revision: String,
    origins: Vec<String>,
}

async fn set_connect(
    State(app): State<App>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(input): Json<ConnectInput>,
) -> Response {
    if !authorized(&headers, &app) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let (artifact, current) = match app.store.preview_revision(&id).await {
        Ok(value) => value,
        Err(error) => return error.into_response(),
    };
    if current != input.revision {
        return StoreError::Stale.into_response();
    }
    let (html, _) = match app.store.preview(&artifact, &current).await {
        Ok(value) => value,
        Err(error) => return error.into_response(),
    };
    let allowed = match crate::connect::declarations(&html)
        .and_then(|requested| crate::connect::approved(&requested, &input.origins))
    {
        Ok(value) => value,
        Err(error) => return (StatusCode::BAD_REQUEST, format!("{error:#}")).into_response(),
    };
    match app
        .store
        .set_connection_grant(&id, &current, &allowed)
        .await
    {
        Ok(changed) => {
            if changed {
                let _ = app.updates.send(id);
            }
            Json(serde_json::json!({"connect_allowed":allowed})).into_response()
        }
        Err(error) => error.into_response(),
    }
}

async fn online_preview(
    app: &Service,
    review: &mut crate::store::Review,
) -> Result<(), StoreError> {
    if let Some(mut grant) = app
        .store
        .connection_grant(&review.artifact, &review.revision)
        .await?
    {
        let proof = grant.proof(&app.owner.token, &review.artifact, &review.revision);
        let path = format!("/preview/{}/{}", review.artifact, review.revision);
        let reload = app.owner.preview_proof(&review.artifact, &review.revision);
        grant.preview = Some(format!("{path}?reload={reload}&connect={proof}"));
        review.connect = Some(grant);
    }
    Ok(())
}

#[derive(Deserialize)]
struct PreviewQuery {
    reload: Option<String>,
    connect: Option<String>,
}

async fn preview(
    State(app): State<App>,
    Path((artifact, revision)): Path<(String, String)>,
    Query(query): Query<PreviewQuery>,
    tailnet: Option<Extension<TailnetPreview>>,
    guest: Option<Extension<guest::PreviewGranted>>,
    headers: HeaderMap,
) -> Response {
    // The parent shell's frame-src policy constrains the frame's own navigations.
    // A top-level document has no such parent policy.
    // Reloads initiated inside the opaque frame arrive as cross-site navigations.
    // The shell supplies a read-only proof bound to this owner and preview.
    let site = headers
        .get("sec-fetch-site")
        .and_then(|value| value.to_str().ok());
    let destination = headers.get("sec-fetch-dest").and_then(|h| h.to_str().ok());
    let valid_proof = || {
        query
            .reload
            .as_deref()
            .is_some_and(|value| value == app.owner.preview_proof(&artifact, &revision))
    };
    let allowed = if guest.is_some() {
        true
    } else if tailnet.is_some() {
        // Browsers may omit Fetch Metadata on HTTP outside localhost.
        // The scoped listener requires the preview proof even for an iframe.
        (destination.is_none() || destination == Some("iframe")) && valid_proof()
    } else {
        destination == Some("iframe")
            && (site == Some("same-origin") || (site == Some("cross-site") && valid_proof()))
    };
    if !allowed {
        return (
            StatusCode::FORBIDDEN,
            "Open the review URL to browse this preview.",
        )
            .into_response();
    }
    let policy = if let Some(proof) = query.connect {
        match app.store.connection_grant(&artifact, &revision).await {
            Ok(Some(grant)) if grant.proof(&app.owner.token, &artifact, &revision) == proof => {
                grant.policy(PREVIEW_POLICY)
            }
            Ok(_) => return StatusCode::FORBIDDEN.into_response(),
            Err(error) => return error.into_response(),
        }
    } else {
        PREVIEW_POLICY.to_owned()
    };
    match app.store.preview(&artifact, &revision).await {
        Ok((mut html, offset)) => {
            insert_bridge(&mut html, offset);
            ([("content-security-policy", policy)], Html(html)).into_response()
        }
        Err(e) => e.into_response(),
    }
}

fn can_write(app: &Service, id: &str, headers: &HeaderMap) -> bool {
    headers.get(header::AUTHORIZATION).is_some_and(|h| {
        h.as_bytes() == format!("Bearer {}", app.owner.review_authority(id)).as_bytes()
    })
}

async fn list_reviews(
    State(app): State<App>,
) -> Result<Json<Vec<crate::store::ReviewSummary>>, StoreError> {
    Ok(Json(app.store.list_reviews().await?))
}

async fn thumbnail(
    State(app): State<App>,
    Path(id): Path<String>,
) -> Result<Json<serde_json::Value>, Response> {
    app.sources
        .reconcile(&app.store, &id, false)
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())?;
    let review = app
        .store
        .snapshot(&id)
        .await
        .map_err(IntoResponse::into_response)?;
    let proof = app.owner.preview_proof(&review.artifact, &review.revision);
    Ok(Json(
        serde_json::json!({"url":format!("{}?reload={proof}", review.preview)}),
    ))
}

async fn export_review(
    State(app): State<App>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Response {
    if !authorized(&headers, &app) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    match app.store.export_html(&id).await {
        Ok((title, html)) => hosted::artifact_download(&title, html),
        Err(error) => error.into_response(),
    }
}

#[derive(Deserialize)]
struct ReviewQuery {
    board: Option<Uuid>,
}

async fn review(
    State(app): State<App>,
    Path(id): Path<String>,
    Query(query): Query<ReviewQuery>,
    shared: Option<Extension<boards::SharedRole>>,
    peer: Option<Extension<submissions::Peer>>,
    headers: HeaderMap,
) -> Response {
    if app.sources.reconcile(&app.store, &id, false).await.is_err() {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }
    match app.store.snapshot(&id).await {
        Ok(mut review) => {
            let proof = app.owner.preview_proof(&review.artifact, &review.revision);
            review.preview.push_str(&format!("?reload={proof}"));
            if shared.is_none()
                && query.board.is_none()
                && let Err(error) = online_preview(&app, &mut review).await
            {
                return error.into_response();
            }
            if shared.is_none() && query.board.is_none() && peer.is_none() {
                review.transfer_available =
                    can_write(&app, &id, &headers) && app.store.transfer_source(&id).await.is_ok();
                let transfer = match app.store.transfer_state(&id).await {
                    Ok(transfer) => transfer,
                    Err(error) => return error.into_response(),
                };
                let mut ids = match app.store.local_revision_ids(&id).await {
                    Ok(ids) => ids,
                    Err(error) => return error.into_response(),
                };
                if let Some(transfer) = transfer {
                    if review.transfer_available {
                        review.latest_published_revision = transfer.published_revision;
                    } else {
                        ids.truncate(transfer.revision_count as usize);
                    }
                }
                review.history = ids
                    .into_iter()
                    .map(|revision| {
                        let proof = app.owner.preview_proof(&review.artifact, &revision);
                        crate::store::HistoricalRevision {
                            preview: format!(
                                "/preview/{}/{revision}?reload={proof}",
                                review.artifact
                            ),
                            revision,
                        }
                    })
                    .collect();
            }
            let access = if let Some(Extension(role)) = shared {
                board_reviews::shared_deletion(role, &headers, &id)
            } else {
                let mut local_write = can_write(&app, &id, &headers)
                    || query.board.is_some_and(|board| {
                        can_write(&app, &format!("board-author/{board}"), &headers)
                    });
                if local_write && let Some(board) = query.board {
                    let mut conn = match app.store.pool().acquire().await {
                        Ok(conn) => conn,
                        Err(error) => return StoreError::from(error).into_response(),
                    };
                    local_write =
                        match board_reviews::placed_artifact(&mut conn, &board.to_string(), &id)
                            .await
                        {
                            Ok(placed) => placed,
                            Err(error) => return error.into_response(),
                        };
                }
                review.local_write = Some(local_write);
                if local_write {
                    ThreadDeletion::local_author()
                } else {
                    ThreadDeletion::default()
                }
            };
            if !review.transfer_read_only {
                access.annotate(&mut review);
            }
            let transfer_read_only = review.transfer_read_only;
            let mut response = Json(review).into_response();
            if shared.is_none() && query.board.is_none() && !transfer_read_only {
                use crate::store::submissions::{Caller, GrantKind};
                let caller = if peer.is_some() {
                    submissions::token(&headers).map(|token| Caller::Token(GrantKind::Peer, token))
                } else if headers
                    .get(header::HOST)
                    .is_some_and(|host| host == app.owner.host().as_str())
                    && can_write(&app, &id, &headers)
                {
                    Some(Caller::Owner)
                } else {
                    None
                };
                if let Some(caller) = caller
                    && let Err(error) =
                        submissions::advertise(&mut response, &app.store, &id, caller).await
                {
                    return error.into_response();
                }
            }
            response
        }
        Err(e) => e.into_response(),
    }
}

async fn events(State(app): State<App>, Path(id): Path<String>) -> Response {
    let rx = app.updates.subscribe();
    let queries = app.observe.subscribe();
    let stopped = app.shutdown.subscribe();
    if let Err(e) = app.store.snapshot(&id).await {
        return e.into_response();
    }
    let stream = futures_util::stream::unfold(
        (app, rx, queries, stopped, id, true, false),
        |(app, mut rx, mut queries, mut stopped, id, first, ended)| async move {
            if ended || *stopped.borrow() {
                return None;
            }
            let mut message = Event::default().data("refresh");
            let mut ended = false;
            if !first {
                loop {
                    tokio::select! {
                        _ = stopped.changed() => return None,
                        query = queries.recv() => match query {
                            Ok(query) if query.review == id => {
                                message = Event::default().event("observe").json_data(query).ok()?;
                                break;
                            }
                            Err(broadcast::error::RecvError::Closed) => return None,
                            _ => continue,
                        },
                        event = rx.recv() => match event {
                            Ok(updated) if updated != id => continue,
                            Err(broadcast::error::RecvError::Closed) => return None,
                            _ => {
                                if matches!(app.store.preview_revision(&id).await, Err(StoreError::NotFound)) {
                                    message = Event::default().event("revoked").data("refresh");
                                    ended = true;
                                }
                                break;
                            }
                        }
                    }
                }
            }
            Some((
                Ok::<_, Infallible>(message),
                (app, rx, queries, stopped, id, false, ended),
            ))
        },
    );
    Sse::new(stream)
        .keep_alive(KeepAlive::default())
        .into_response()
}

async fn create(
    State(app): State<App>,
    Path(id): Path<String>,
    headers: HeaderMap,
    guest: Option<Extension<guest::GuestActor>>,
    input: Result<Json<Attempt>, JsonRejection>,
) -> Response {
    if guest.is_none() && !can_write(&app, &id, &headers) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let input = match input {
        Ok(Json(input)) => input,
        Err(e) => return e.into_response(),
    };
    match app
        .store
        .create_with_receipt(&id, input, guest.map(|Extension(grant)| grant.0))
        .await
    {
        Ok((thread, added)) => {
            if added {
                app.notifications.comment(&app.store, &id, &thread).await;
            }
            let _ = app.updates.send(id);
            Json(thread).into_response()
        }
        Err(e) => e.into_response(),
    }
}

// Subscribe before reading storage so a commit cannot race with subscription.
async fn wait_for_reference<
    F: Future<Output = Result<Option<serde_json::Value>, StoreError>> + Send,
>(
    shutdown: &watch::Sender<bool>,
    id: &str,
    mut updates: broadcast::Receiver<String>,
    next: impl Fn() -> F,
) -> Response {
    let mut stopped = shutdown.subscribe();
    if *stopped.borrow_and_update() {
        return (StatusCode::SERVICE_UNAVAILABLE, "owner is stopping").into_response();
    }
    // Leave time for identity verification and the response within the CLI HTTP timeout.
    let wait = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Some(event) = next().await? {
                return Ok::<_, StoreError>(Some(event));
            }
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(1)) => (),
                result = async {
                    loop {
                        match updates.recv().await {
                            Ok(review) if review != id => continue,
                            Err(broadcast::error::RecvError::Closed) => return false,
                            _ => return true,
                        }
                    }
                } => if !result { return Ok(None); },
            }
        }
    });
    tokio::select! {
        _ = stopped.changed() => (StatusCode::SERVICE_UNAVAILABLE, "owner is stopping").into_response(),
        result = wait => match result {
            Ok(Ok(Some(event))) => Json(event).into_response(),
            Ok(Err(error)) => error.into_response(),
            _ => StatusCode::NO_CONTENT.into_response(),
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AgentComment {
    attempt: String,
    anchor: String,
    body: String,
}

async fn comment_as_agent(
    State(app): State<App>,
    Path(id): Path<String>,
    headers: HeaderMap,
    input: Result<Json<AgentComment>, JsonRejection>,
) -> Response {
    if !authorized(&headers, &app) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let input = match input {
        Ok(Json(input)) => input,
        Err(e) => return json_error(e),
    };
    if app.sources.reconcile(&app.store, &id, true).await.is_err() {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }
    match app
        .store
        .comment_with_receipt(&id, &input.attempt, input.anchor, &input.body)
        .await
    {
        Ok((thread, added)) => {
            if added {
                app.notifications.comment(&app.store, &id, &thread).await;
            }
            let _ = app.updates.send(id);
            Json(thread).into_response()
        }
        Err(e) => e.into_response(),
    }
}

async fn attach(
    State(app): State<App>,
    Path((id, thread)): Path<(String, String)>,
    headers: HeaderMap,
    Json(input): Json<Attachment>,
) -> Response {
    if !can_write(&app, &id, &headers) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    match app.store.attach(&id, &thread, input).await {
        Ok(thread) => {
            let _ = app.updates.send(id);
            Json(thread).into_response()
        }
        Err(e) => e.into_response(),
    }
}

fn browser_author_key(headers: &HeaderMap) -> Option<Uuid> {
    let mut values = headers.get_all("x-scena-author").iter();
    let key = Uuid::parse_str(values.next()?.to_str().ok()?).ok()?;
    (values.next().is_none()
        && key.get_version_num() == 4
        && key.get_variant() == uuid::Variant::RFC4122)
        .then_some(key)
}

async fn delete_thread_content(
    State(app): State<App>,
    Path((id, thread)): Path<(String, String)>,
    guest: Option<Extension<guest::GuestActor>>,
    headers: HeaderMap,
    Json(input): Json<DeleteThreadContent>,
) -> Result<StatusCode, StoreError> {
    let access = if let Some(Extension(grant)) = guest {
        ThreadDeletion::for_actor(&grant.0)
    } else if can_write(&app, &id, &headers) {
        ThreadDeletion::local_author()
    } else {
        return Err(StoreError::Unauthorized);
    };
    if app
        .store
        .delete_thread_content(&id, &thread, input, access)
        .await?
    {
        let _ = app.updates.send(id);
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn reply(
    State(app): State<App>,
    Path((id, thread)): Path<(String, String)>,
    headers: HeaderMap,
    guest: Option<Extension<guest::GuestActor>>,
    input: Result<Json<ReplyAttempt>, JsonRejection>,
) -> Response {
    if guest.is_none() && !can_write(&app, &id, &headers) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let input = match input {
        Ok(Json(input)) => input,
        Err(e) => return json_error(e),
    };
    let actor = match guest
        .map(|Extension(grant)| Ok(grant.0))
        .unwrap_or_else(|| Actor::author(input.name))
    {
        Ok(actor) => actor,
        Err(e) => return e.into_response(),
    };
    save_reply(&app, id, &thread, &input.attempt, &input.body, actor, false).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AgentReply {
    attempt: String,
    body: String,
    #[serde(default)]
    acknowledge: bool,
}

async fn reply_as_agent(
    State(app): State<App>,
    Path((id, thread)): Path<(String, String)>,
    headers: HeaderMap,
    input: Result<Json<AgentReply>, JsonRejection>,
) -> Response {
    if !authorized(&headers, &app) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let input = match input {
        Ok(Json(input)) => input,
        Err(e) => return json_error(e),
    };
    save_reply(
        &app,
        id,
        &thread,
        &input.attempt,
        &input.body,
        Actor::agent(),
        input.acknowledge,
    )
    .await
}

fn json_error(error: JsonRejection) -> Response {
    match error {
        JsonRejection::JsonDataError(e) => (StatusCode::BAD_REQUEST, e.body_text()).into_response(),
        e => e.into_response(),
    }
}

async fn save_reply(
    app: &Service,
    id: String,
    thread: &str,
    attempt: &str,
    body: &str,
    actor: Actor,
    acknowledge: bool,
) -> Response {
    match app
        .store
        .reply(&id, thread, attempt, body, actor, acknowledge)
        .await
    {
        Ok((reply, added)) => {
            if added {
                app.notifications
                    .reply(&app.store, &id, thread, &reply)
                    .await;
            }
            if added || acknowledge {
                let _ = app.updates.send(id);
            }
            Json(reply).into_response()
        }
        Err(e) => e.into_response(),
    }
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct LifecycleInput {
    name: Option<String>,
    if_status_version: Option<i64>,
}

#[derive(Serialize)]
struct LifecycleResult {
    #[serde(flatten)]
    thread: Thread,
    changed: bool,
}

async fn lifecycle(
    State(app): State<App>,
    Path((id, thread, action)): Path<(String, String, String)>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let bearer_count = headers.get_all(header::AUTHORIZATION).iter().count();
    let author = bearer_count == 1 && can_write(&app, &id, &headers);
    let mut origins = headers.get_all(header::ORIGIN).iter();
    let same_origin = origins
        .next()
        .is_some_and(|origin| origin == app.owner.origin().as_str())
        && origins.next().is_none();
    if !author && (bearer_count != 0 || !same_origin) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let state = match action.as_str() {
        "resolve" => "resolved",
        "reopen" => "open",
        _ => return StatusCode::NOT_FOUND.into_response(),
    };
    let input = if body.is_empty() {
        LifecycleInput::default()
    } else {
        match serde_json::from_slice::<LifecycleInput>(&body) {
            Ok(input) => input,
            Err(_) => return StatusCode::BAD_REQUEST.into_response(),
        }
    };
    let actor = if author {
        Actor::author(input.name)
    } else {
        Actor::reviewer(input.name)
    };
    let actor = match actor {
        Ok(actor) => actor,
        Err(e) => return e.into_response(),
    };
    match app
        .store
        .lifecycle(&id, &thread, state, actor, input.if_status_version)
        .await
    {
        Ok((thread, changed)) => {
            if changed {
                let _ = app.updates.send(id);
            }
            Json(LifecycleResult { thread, changed }).into_response()
        }
        Err(e) => e.into_response(),
    }
}

async fn lookup(
    State(app): State<App>,
    Path((id, thread)): Path<(String, String)>,
    headers: HeaderMap,
) -> Response {
    if !authorized(&headers, &app) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    if app.sources.reconcile(&app.store, &id, true).await.is_err() {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }
    let mut value = match app.store.lookup(&id, &thread).await {
        Ok(value) => value,
        Err(e) => return e.into_response(),
    };
    let revision = value["current_revision"].as_str().unwrap().to_owned();
    let version = value["review_version"].as_i64().unwrap();
    let request = Uuid::new_v4().to_string();
    let mut replies = app.observations.subscribe();
    if app
        .observe
        .send(ObservationRequest {
            version,
            review: id.clone(),
            thread: thread.clone(),
            revision: revision.clone(),
            request: request.clone(),
        })
        .is_ok()
    {
        // Only a connected document can describe its current rendered state.
        // A missing or suspended tab must never block owner lookup.
        let answer = tokio::time::timeout(Duration::from_millis(800), async {
            while let Ok((review, nonce, observed)) = replies.recv().await {
                if review == id && nonce == request && observed.revision == revision {
                    return Some(observed.status);
                }
            }
            None
        })
        .await;
        if let Ok(Some(status)) = answer {
            value = match app.store.lookup(&id, &thread).await {
                Ok(v) => v,
                Err(e) => return e.into_response(),
            };
            if value["current_revision"] == revision && value["review_version"] == version {
                value["current_target_status"] = serde_json::json!(status);
            }
        }
    }
    Json(value).into_response()
}

async fn observed(
    State(app): State<App>,
    Path((id, request)): Path<(String, String)>,
    headers: HeaderMap,
    Json(observation): Json<Observation>,
) -> StatusCode {
    if !can_write(&app, &id, &headers) {
        return StatusCode::UNAUTHORIZED;
    }
    if Uuid::parse_str(&request).is_err() || observation.revision.len() != 64 {
        return StatusCode::BAD_REQUEST;
    }
    let _ = app.observations.send((id, request, observation));
    StatusCode::NO_CONTENT
}

type InstanceTheme = Option<Extension<Arc<theme::Theme>>>;

async fn asset(Path(path): Path<String>, theme: InstanceTheme) -> Response {
    if let Some(response) = theme.and_then(|Extension(theme)| theme.asset(&path)) {
        return response;
    }
    let file: Option<(&str, &'static [u8])> = include!(concat!(env!("OUT_DIR"), "/assets.rs"));
    match file {
        Some((mime, data)) => ([(header::CONTENT_TYPE, mime)], data).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

fn review_routes() -> Router<App> {
    Router::new()
        .route(
            "/reviews/{id}",
            get(async || hosted::shell_html("local", "", &theme::Theme::default())),
        )
        .route("/assets/{name}", get(asset))
        .route("/api/reviews/{id}", get(review))
        .route("/api/reviews/{id}/events", get(events))
        .route("/preview/embed-provider", get(canvas_embed::page))
        .route("/preview/{artifact}/{revision}", get(preview))
        .route("/api/reviews/{id}/observations/{request}", post(observed))
        .route("/api/reviews/{id}/threads", post(create))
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
}

pub async fn serve(profile: &std::path::Path, detached: bool) -> Result<()> {
    // A detached owner starts while its caller holds the startup lock.
    let startup = if detached {
        None
    } else {
        let startup = lock_file(profile, "start.lock")?;
        startup.lock()?;
        Some(startup)
    };
    let lock = lock_file(profile, "owner.lock")?;
    lock.try_lock().context("owner already running")?;
    let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
    let owner = Owner {
        port: listener.local_addr()?.port(),
        token: Uuid::new_v4().to_string(),
    };
    let (shutdown, mut stopped) = watch::channel(false);
    let directory = profile.to_owned();
    let store = Store::open_directory(&directory).await?;
    store.revoke_peer_submission_links().await?;
    let updates = broadcast::channel(64).0;
    let (sources, source_events) = Sources::new(updates.clone());
    let registrations = store.paths().await?;
    for (review, _) in &registrations {
        owner.publish_handoff(&directory, review)?;
    }
    // Only absolute paths are watched. Imported copies use the store's
    // synthetic published/<id> keys and live entirely in the database.
    sources
        .restore(
            registrations
                .into_iter()
                .filter(|(_, path)| path.is_absolute())
                .collect(),
        )
        .await;
    let (notifications, notices) = notifications::Notifications::new();
    let app = Arc::new(Service {
        preferences: Default::default(),
        transfer_lock: Mutex::new(()),
        owner,
        store,
        sources,
        directory,
        updates,
        submission_updates: broadcast::channel(64).0,
        observe: broadcast::channel(32).0,
        observations: broadcast::channel(32).0,
        shutdown,
        tailnet_links: Mutex::new(HashMap::new()),
        shares: guest::Shares::default(),
        board_presence: boards::PresenceRooms::default(),
        notifications,
    });
    tokio::spawn(notifications::run(app.clone(), notices));
    let watcher = app.clone();
    tokio::spawn(async move { watcher.sources.run(&watcher.store, source_events).await });
    let routes = review_routes()
        .merge(submissions::local(app.clone()))
        .merge(delivery::Queue::Local(app.clone()).routes())
        .merge(board_reviews::routes())
        .merge(guest::owner_routes())
        .merge(boards::local(app.clone()))
        .route(
            "/",
            get(async || hosted::shell_html("local", "", &theme::Theme::default())),
        )
        .route(
            "/boards/{id}",
            get(async || hosted::shell_html("local", "", &theme::Theme::default())),
        )
        .route("/api/reviews/{id}/transfer", post(transfer::local))
        .route(
            "/api/preferences/local/{kind}/{id}",
            post(preferences::local),
        )
        .route("/api/home", post(home::validate))
        .route("/api/home/{kind}/{id}", post(home::access))
        .route(
            "/api/publish",
            post(home::import).layer(DefaultBodyLimit::max(6 * 1024 * 1024)),
        )
        .route("/api/reviews", get(list_reviews))
        .route("/api/notifications", post(notifications::local_feed))
        .route("/api/reviews/{id}/thumbnail", get(thumbnail))
        .route("/api/reviews/{id}/export", get(export_review))
        .route(
            "/owner/identity/{nonce}",
            get(async |State(app): State<App>, Path(nonce): Path<String>| app.owner.proof(&nonce)),
        )
        .route("/owner/register", post(register))
        .route("/owner/reviews/{id}/connect", post(set_connect))
        .route("/owner/boards/{id}/tailnet", post(board_share::expose))
        .route("/owner/reviews/{id}", post(recover))
        .route("/owner/tailnet/{id}", post(expose_tailnet))
        .route("/owner/reviews/{id}/threads", post(comment_as_agent))
        .route("/owner/threads/{id}/{thread}", post(lookup))
        .route("/owner/threads/{id}/{thread}/replies", post(reply_as_agent))
        .route(
            "/owner/stop",
            post(async |State(app): State<App>, headers: HeaderMap| {
                if !authorized(&headers, &app) {
                    return StatusCode::UNAUTHORIZED;
                }
                app.shutdown.send_replace(true);
                StatusCode::NO_CONTENT
            }),
        )
        .layer(DefaultBodyLimit::max(128 * 1024))
        .layer(middleware::from_fn_with_state(app.clone(), admission))
        .with_state(app.clone());
    let mut terminate = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    app.owner.publish(profile)?;
    drop(startup);
    let terminal = crate::terminal::Terminal::stderr();
    if !detached && terminal.interactive() {
        eprintln!(
            "{}",
            terminal.card(
                "Local review service",
                &[
                    ("Listening", &app.owner.origin()),
                    ("Profile", &profile.display()),
                ]
            )
        );
    }
    let shutdown = app.shutdown.clone();
    let result = axum::serve(listener, routes)
        .with_graceful_shutdown(async move {
            tokio::select! {
                _ = stopped.changed() => (),
                _ = tokio::signal::ctrl_c() => (),
                _ = terminate.recv() => (),
            }
            shutdown.send_replace(true);
        })
        .await;
    app.shares.stop_all().await;
    // Holding owner.lock excludes any successor until this record is gone.
    std::fs::remove_file(profile.join("owner.json"))?;
    Ok(result?)
}

#[cfg(test)]
mod delivery_tests {
    use super::{StatusCode, broadcast, wait_for_reference, watch};
    use futures_util::poll;
    use serde_json::json;
    use std::{future::ready, pin::pin};

    #[tokio::test]
    async fn a_lagged_watcher_rechecks_storage_even_if_the_latest_update_is_unrelated() {
        let (shutdown, _) = watch::channel(false);
        let (updates, receiver) = broadcast::channel(1);
        let pending = std::cell::Cell::new(false);
        let event = json!({"thread": "review/comment"});
        let mut request = pin!(wait_for_reference(&shutdown, "review", receiver, || {
            ready(Ok(pending.get().then(|| event.clone())))
        }));
        assert!(poll!(&mut request).is_pending());

        pending.set(true);
        updates.send("review".into()).unwrap();
        updates.send("other".into()).unwrap();
        // The queue lost the matching notification. Recovery must not need the periodic poll.
        let std::task::Poll::Ready(response) = poll!(&mut request) else {
            panic!("watcher missed the pending reference after lagging");
        };
        assert_eq!(response.status(), StatusCode::OK);
        let body = axum::body::to_bytes(response.into_body(), 1024)
            .await
            .unwrap();
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&body).unwrap(),
            event
        );
    }

    #[tokio::test]
    async fn shutdown_interrupts_active_watches_and_rejects_new_ones_before_lookup() {
        let (shutdown, _) = watch::channel(false);
        let (updates, receiver) = broadcast::channel(1);
        let mut request = pin!(wait_for_reference(&shutdown, "review", receiver, || ready(
            Ok(None)
        )));
        assert!(poll!(&mut request).is_pending());
        shutdown.send_replace(true);
        assert_eq!(request.await.status(), StatusCode::SERVICE_UNAVAILABLE);

        let response = wait_for_reference(&shutdown, "review", updates.subscribe(), || async {
            panic!("looked up a reference during shutdown")
        })
        .await;
        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    }
}
