use super::{
    AgentComment, AgentReply, DeleteThreadContent, LifecycleInput, LifecycleResult, Observation,
    ObservationRequest, PreviewQuery, ThreadDeletion, asset, browser_author_key, insert_bridge,
    json_error,
};
use crate::{
    portable,
    store::{Actor, Attachment, Attempt, ReplyAttempt, Store, StoreError},
};
use anyhow::{Context, Result, ensure};
use axum::{
    Json, Router,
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
use sha2::{Digest, Sha256};
use std::{convert::Infallible, path::PathBuf, sync::Arc, time::Duration};
use tokio::{
    net::TcpListener,
    sync::{broadcast, watch},
};
use url::Url;
use uuid::Uuid;

const PREVIEW_BASE_POLICY: &str = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'";

pub(super) struct HostedService {
    pub(super) store: Store,
    pub(super) updates: broadcast::Sender<String>,
    pub(super) submission_updates: broadcast::Sender<String>,
    pub(super) submissions_enabled: bool,
    observe: broadcast::Sender<ObservationRequest>,
    observations: broadcast::Sender<(String, String, Observation)>,
    pub(super) shutdown: watch::Sender<bool>,
    preview_secret: String,
    pub(super) app_origin: String,
    app_authority: String,
    preview_origin: String,
    preview_authority: String,
    theme: Arc<super::theme::Theme>,
    shell_csp: String,
    preview_csp: String,
}

pub(super) type HostedApp = Arc<HostedService>;

impl HostedService {
    pub(super) fn notify_review(&self, id: &str) {
        let _ = self.updates.send(id.to_owned());
    }

    pub(super) fn notify_deleted_review(&self, id: &str) {
        self.notify_review(id);
        let _ = self.submission_updates.send(id.to_owned());
    }

    fn preview_proof(&self, artifact: &str, revision: &str) -> String {
        format!(
            "{:x}",
            Sha256::digest(format!(
                "scena-preview/{artifact}/{revision}/{}",
                self.preview_secret
            ))
        )
    }

    fn preview_url(&self, artifact: &str, revision: &str) -> String {
        let origin = &self.preview_origin;
        let proof = self.preview_proof(artifact, revision);
        format!("{origin}/preview/{artifact}/{revision}?reload={proof}")
    }
}

fn parse_origin(raw: &str) -> Result<(String, String)> {
    let url = Url::parse(raw.trim()).context("invalid origin URL")?;
    ensure!(
        matches!(url.scheme(), "http" | "https") && url.host_str().is_some(),
        "origin must use http:// or https://"
    );
    ensure!(
        url.username().is_empty()
            && url.password().is_none()
            && (url.path().is_empty() || url.path() == "/")
            && url.query().is_none()
            && url.fragment().is_none(),
        "origin must not include a path, query, or fragment"
    );
    let origin = url.origin().ascii_serialization();
    let authority = url[url::Position::BeforeHost..url::Position::AfterPort].to_owned();
    Ok((origin, authority))
}

pub(super) fn shell_html(
    access: &str,
    preview_origin: &str,
    theme: &super::theme::Theme,
) -> Html<String> {
    let meta = format!(
        "<head><meta name=\"scena-access\" content=\"{access}\"><meta name=\"scena-preview-origin\" content=\"{preview_origin}\"><link rel=\"manifest\" href=\"/assets/scena.webmanifest\">"
    );
    Html(
        theme
            .shell(include_str!("../../web/dist/index.html"))
            .replacen("<head>", &meta, 1),
    )
}

fn protect_hosted(mut response: Response, csp: &str) -> Response {
    let headers = response.headers_mut();
    headers.insert("x-content-type-options", "nosniff".parse().unwrap());
    headers.insert("referrer-policy", "no-referrer".parse().unwrap());
    headers.insert("cache-control", "no-store".parse().unwrap());
    headers
        .entry("content-security-policy")
        .or_insert_with(|| csp.parse().unwrap());
    response
}

async fn hosted_admission(State(app): State<HostedApp>, req: Request, next: Next) -> Response {
    if req.method() == Method::GET && req.uri().path() == "/healthz" {
        return protect_hosted(next.run(req).await, &app.shell_csp);
    }
    let headers = req.headers();
    if headers.get_all(header::HOST).iter().count() != 1 {
        return StatusCode::FORBIDDEN.into_response();
    }
    let host = headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .map(str::trim);
    let Some(host) = host else {
        return StatusCode::FORBIDDEN.into_response();
    };
    let path = req.uri().path();
    if req.method() == Method::GET && path == "/readyz" {
        use super::hosted_auth::{READY_HOST_ROLE, READY_MODE, READY_VERSION};
        let role = if host.eq_ignore_ascii_case(&app.app_authority) {
            "app"
        } else if host.eq_ignore_ascii_case(&app.preview_authority) {
            "preview"
        } else {
            return StatusCode::FORBIDDEN.into_response();
        };
        let mode = sqlx::query_scalar::<_, String>("SELECT mode FROM storage_mode WHERE id = 1")
            .fetch_one(app.store.pool())
            .await;
        if mode.as_deref().ok() != Some("hosted") {
            return StatusCode::SERVICE_UNAVAILABLE.into_response();
        }
        return protect_hosted(
            (
                [
                    (READY_MODE, "private"),
                    (READY_HOST_ROLE, role),
                    (READY_VERSION, env!("CARGO_PKG_VERSION")),
                ],
                "ready",
            )
                .into_response(),
            &app.shell_csp,
        );
    }
    if host.eq_ignore_ascii_case(&app.preview_authority) {
        if req.method() != Method::GET || !path.starts_with("/preview/") {
            return StatusCode::NOT_FOUND.into_response();
        }
        return protect_hosted(next.run(req).await, &app.preview_csp);
    }
    if !host.eq_ignore_ascii_case(&app.app_authority)
        || req
            .uri()
            .authority()
            .is_some_and(|authority| !authority.as_str().eq_ignore_ascii_case(host))
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    if path.starts_with("/preview/") {
        return StatusCode::NOT_FOUND.into_response();
    }
    if req.method() == Method::POST {
        let mut origins = headers.get_all(header::ORIGIN).iter();
        if let Some(origin) = origins.next() {
            if origins.next().is_some() {
                return StatusCode::FORBIDDEN.into_response();
            }
            let Ok(origin) = origin.to_str() else {
                return StatusCode::FORBIDDEN.into_response();
            };
            if origin != app.app_origin {
                return StatusCode::FORBIDDEN.into_response();
            }
        }
    }
    protect_hosted(next.run(req).await, &app.shell_csp)
}

pub async fn serve_hosted(
    listen: &str,
    store: Store,
    public_url: &str,
    preview_origin: &str,
) -> Result<()> {
    let app = build_hosted_app(store, public_url, preview_origin)?;
    let listener = TcpListener::bind(listen)
        .await
        .with_context(|| format!("binding hosted listener on {listen}"))?;
    let mut stopped = app.shutdown.subscribe();
    let mut terminate = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    let terminal = crate::terminal::Terminal::stderr();
    if terminal.interactive() {
        eprintln!(
            "{}",
            terminal.card(
                "Hosted review service",
                &[
                    ("Listening", &listener.local_addr()?),
                    ("App URL", &app.app_origin),
                    ("Preview URL", &app.preview_origin),
                ]
            )
        );
    }
    let shutdown = app.shutdown.clone();
    let router = hosted_router(app);
    axum::serve(listener, router)
        .with_graceful_shutdown(async move {
            tokio::select! {
                _ = stopped.changed() => (),
                _ = tokio::signal::ctrl_c() => (),
                _ = terminate.recv() => (),
            }
            shutdown.send_replace(true);
        })
        .await?;
    Ok(())
}

fn build_hosted_app(store: Store, public_url: &str, preview_origin: &str) -> Result<HostedApp> {
    let (app_origin, app_authority) = parse_origin(public_url)?;
    let (preview_origin, preview_authority) = parse_origin(preview_origin)?;
    ensure!(
        app_origin != preview_origin && !app_authority.eq_ignore_ascii_case(&preview_authority),
        "--preview-origin must be a different host/origin from --public-url"
    );
    let theme = super::theme::Theme::load()?;
    let fonts = theme.font_sources();
    let shell_csp = format!(
        "default-src 'none'; script-src 'self'; manifest-src 'self'; style-src 'self'; font-src {fonts}; img-src 'self' blob: data:; connect-src 'self'; frame-src {preview_origin}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
    );
    let preview_csp = format!("{PREVIEW_BASE_POLICY}; frame-ancestors {app_origin}");
    let (shutdown, _) = watch::channel(false);
    Ok(Arc::new(HostedService {
        store,
        updates: broadcast::channel(64).0,
        submission_updates: broadcast::channel(64).0,
        submissions_enabled: super::submissions::private_enabled(&app_origin),
        observe: broadcast::channel(32).0,
        observations: broadcast::channel(32).0,
        shutdown,
        preview_secret: Uuid::new_v4().to_string(),
        app_origin,
        app_authority,
        preview_origin,
        preview_authority,
        theme,
        shell_csp,
        preview_csp,
    }))
}

fn hosted_router(app: HostedApp) -> Router {
    let publish_route = Router::new()
        .route("/api/publish", post(publish))
        .layer(DefaultBodyLimit::max(6 * 1024 * 1024))
        .merge(
            Router::new()
                .route(
                    "/api/transfers/{id}",
                    post(super::transfer::trusted_receive),
                )
                .layer(DefaultBodyLimit::max(64 * 1024 * 1024)),
        )
        .with_state(app.clone());

    Router::new()
        .route("/healthz", get(async || "ok"))
        .route(
            "/",
            get(async |State(app): State<HostedApp>| {
                shell_html("hosted", &app.preview_origin, &app.theme)
            }),
        )
        .route(
            "/reviews/{id}",
            get(async |State(app): State<HostedApp>| {
                shell_html("hosted", &app.preview_origin, &app.theme)
            }),
        )
        .route(
            "/boards/{id}",
            get(async |State(app): State<HostedApp>| {
                shell_html("hosted", &app.preview_origin, &app.theme)
            }),
        )
        .route("/assets/{name}", get(asset))
        .route("/preview/embed-provider", get(super::canvas_embed::page))
        .route("/preview/{artifact}/{revision}", get(preview))
        .route(
            "/api/transfer-destination",
            get(super::transfer::trusted_destination),
        )
        .route("/api/reviews", get(list_reviews))
        .route("/api/reviews/{id}", get(review))
        .route("/api/reviews/{id}/thumbnail", get(thumbnail))
        .route("/api/reviews/{id}/export", get(export_review))
        .route("/api/reviews/{id}/events", get(events))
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
        // Remote CLI agent routes (on-demand show/comment/reply)
        .route("/api/reviews/{id}/agent/threads", post(comment_as_agent))
        .route("/api/threads/{id}/{thread}", post(lookup).get(lookup))
        .route(
            "/api/threads/{id}/{thread}/agent/replies",
            post(reply_as_agent),
        )
        .layer(DefaultBodyLimit::max(128 * 1024))
        .with_state(app.clone())
        .merge(publish_route)
        .merge(super::delivery::Queue::Trusted(app.clone()).routes())
        .merge(super::submissions::private(app.clone()))
        .merge(super::boards::trusted(app.clone()))
        .layer(axum::Extension(app.theme.clone()))
        .layer(middleware::from_fn_with_state(app, hosted_admission))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PublishInput {
    attempt: Option<Uuid>,
    html: String,
    title: Option<String>,
    review: Option<Uuid>,
    #[serde(default)]
    allow_connect: Vec<String>,
}

#[derive(Serialize)]
pub(super) struct PublishResponse {
    schema_version: u8,
    review_url: String,
    #[serde(flatten)]
    result: crate::store::catalog::Published,
}

impl PublishResponse {
    pub(super) fn new(origin: &str, result: crate::store::catalog::Published) -> Self {
        Self {
            schema_version: 1,
            review_url: format!("{origin}/reviews/{}", result.review_id),
            result,
        }
    }
}

async fn publish(
    State(app): State<HostedApp>,
    input: Result<Json<PublishInput>, JsonRejection>,
) -> Response {
    let input = match input {
        Ok(Json(input)) => input,
        Err(e) => return json_error(e),
    };
    let doc =
        match portable::validate_html(input.html.into_bytes(), PathBuf::from("published.html")) {
            Ok(doc) => doc,
            Err(e) => return (StatusCode::BAD_REQUEST, format!("{e:#}")).into_response(),
        };
    let allowed = match crate::connect::approved(&doc.connect_origins, &input.allow_connect) {
        Ok(value) => value,
        Err(error) => return (StatusCode::BAD_REQUEST, format!("{error:#}")).into_response(),
    };
    let review_arg = input.review.map(|id| id.to_string());
    let result = match app
        .store
        .publish_with_connect(
            doc,
            review_arg.as_deref(),
            input.title.as_deref(),
            allowed,
            input.attempt,
            None,
        )
        .await
    {
        Ok(res) => res,
        Err(e) => return e.into_response(),
    };
    if result.changed {
        let _ = app.updates.send(result.review_id.clone());
    }
    Json(PublishResponse::new(&app.app_origin, result)).into_response()
}

async fn list_reviews(State(app): State<HostedApp>) -> Response {
    match app.store.list_reviews().await {
        Ok(list) => Json(list).into_response(),
        Err(e) => e.into_response(),
    }
}

pub(super) fn sanitize_filename(title: &str) -> String {
    let mut out = String::new();
    for ch in title.chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
            out.push(ch);
        } else if (ch.is_whitespace() || ch == '.') && !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
        if out.len() >= 64 {
            break;
        }
    }
    let trimmed = out.trim_matches('-');
    if trimmed.is_empty() {
        "artifact".to_owned()
    } else {
        trimmed.to_owned()
    }
}

async fn export_review(State(app): State<HostedApp>, Path(id): Path<String>) -> Response {
    match app.store.export_html(&id).await {
        Ok((title, html)) => artifact_download(&title, html),
        Err(e) => e.into_response(),
    }
}

pub(super) fn artifact_download(title: &str, html: String) -> Response {
    let filename = sanitize_filename(title);
    (
        [
            (header::CONTENT_TYPE, "text/html; charset=utf-8".to_owned()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{filename}.html\""),
            ),
        ],
        html,
    )
        .into_response()
}

async fn preview(
    State(app): State<HostedApp>,
    Path((artifact, revision)): Path<(String, String)>,
    Query(query): Query<PreviewQuery>,
    headers: HeaderMap,
) -> Response {
    let destination = headers.get("sec-fetch-dest").and_then(|h| h.to_str().ok());
    let valid_proof = query
        .reload
        .as_deref()
        .is_some_and(|value| value == app.preview_proof(&artifact, &revision));
    let allowed = valid_proof && (destination.is_none() || destination == Some("iframe"));
    if !allowed {
        return (
            StatusCode::FORBIDDEN,
            "Open the review URL to browse this preview.",
        )
            .into_response();
    }
    let policy = if let Some(proof) = query.connect {
        match app.store.connection_grant(&artifact, &revision).await {
            Ok(Some(grant)) if grant.proof(&app.preview_secret, &artifact, &revision) == proof => {
                grant.policy(&app.preview_csp)
            }
            Ok(_) => return StatusCode::FORBIDDEN.into_response(),
            Err(error) => return error.into_response(),
        }
    } else {
        app.preview_csp.clone()
    };
    match app.store.preview(&artifact, &revision).await {
        Ok((mut html, offset)) => {
            insert_bridge(&mut html, offset);
            ([("content-security-policy", policy)], Html(html)).into_response()
        }
        Err(e) => e.into_response(),
    }
}

async fn review(
    State(app): State<HostedApp>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Response {
    match app.store.snapshot(&id).await {
        Ok(mut review) => {
            review.preview = app.preview_url(&review.artifact, &review.revision);
            let mut tx = match app.store.pool().begin().await {
                Ok(tx) => tx,
                Err(error) => return StoreError::from(error).into_response(),
            };
            let ids = match crate::store::transfer::hosted_revision_ids(&mut tx, &id).await {
                Ok(ids) => ids,
                Err(error) => return error.into_response(),
            };
            if let Err(error) = tx.commit().await {
                return StoreError::from(error).into_response();
            }
            review.history = ids
                .into_iter()
                .map(|revision| crate::store::HistoricalRevision {
                    preview: app.preview_url(&review.artifact, &revision),
                    revision,
                })
                .collect();
            match app
                .store
                .connection_grant(&review.artifact, &review.revision)
                .await
            {
                Ok(Some(mut grant)) => {
                    let proof =
                        grant.proof(&app.preview_secret, &review.artifact, &review.revision);
                    grant.preview = Some(format!("{}&connect={proof}", review.preview));
                    review.connect = Some(grant);
                }
                Ok(None) => (),
                Err(error) => return error.into_response(),
            }
            ThreadDeletion::browser(browser_author_key(&headers), &id, true).annotate(&mut review);
            let mut response = Json(review).into_response();
            if app.submissions_enabled
                && let Some(token) = super::submissions::token(&headers)
            {
                use crate::store::submissions::{Caller, GrantKind};
                if let Err(error) = super::submissions::advertise(
                    &mut response,
                    &app.store,
                    &id,
                    Caller::Token(GrantKind::Private, token),
                )
                .await
                {
                    return error.into_response();
                }
            }
            response
        }
        Err(e) => e.into_response(),
    }
}

async fn thumbnail(State(app): State<HostedApp>, Path(id): Path<String>) -> Response {
    match app.store.preview_revision(&id).await {
        Ok((artifact, revision)) => {
            Json(serde_json::json!({"url": app.preview_url(&artifact, &revision)})).into_response()
        }
        Err(e) => e.into_response(),
    }
}

async fn events(State(app): State<HostedApp>, Path(id): Path<String>) -> Response {
    let rx = app.updates.subscribe();
    let queries = app.observe.subscribe();
    let stopped = app.shutdown.subscribe();
    if let Err(e) = app.store.snapshot(&id).await {
        return e.into_response();
    }
    let stream = futures_util::stream::unfold(
        (rx, queries, stopped, id, true),
        |(mut rx, mut queries, mut stopped, id, first)| async move {
            if *stopped.borrow() {
                return None;
            }
            let mut message = Event::default().data("refresh");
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
                            _ => break,
                        }
                    }
                }
            }
            Some((
                Ok::<_, Infallible>(message),
                (rx, queries, stopped, id, false),
            ))
        },
    );
    Sse::new(stream)
        .keep_alive(KeepAlive::default())
        .into_response()
}

async fn create(
    State(app): State<HostedApp>,
    Path(id): Path<String>,
    headers: HeaderMap,
    input: Result<Json<Attempt>, JsonRejection>,
) -> Response {
    let mut input = match input {
        Ok(Json(input)) => input,
        Err(e) => return e.into_response(),
    };
    let actor = match Actor::author(input.name.take()) {
        Ok(actor) => actor.with_browser_key(browser_author_key(&headers), &id),
        Err(e) => return e.into_response(),
    };
    match app.store.create(&id, input, Some(actor)).await {
        Ok(thread) => {
            let _ = app.updates.send(id);
            Json(thread).into_response()
        }
        Err(e) => e.into_response(),
    }
}

async fn attach(
    State(app): State<HostedApp>,
    Path((id, thread)): Path<(String, String)>,
    Json(input): Json<Attachment>,
) -> Response {
    match app.store.attach(&id, &thread, input).await {
        Ok(thread) => {
            let _ = app.updates.send(id);
            Json(thread).into_response()
        }
        Err(e) => e.into_response(),
    }
}

async fn reply(
    State(app): State<HostedApp>,
    Path((id, thread)): Path<(String, String)>,
    headers: HeaderMap,
    input: Result<Json<ReplyAttempt>, JsonRejection>,
) -> Response {
    let input = match input {
        Ok(Json(input)) => input,
        Err(e) => return json_error(e),
    };
    let actor = match Actor::author(input.name) {
        Ok(actor) => actor.with_browser_key(browser_author_key(&headers), &id),
        Err(e) => return e.into_response(),
    };
    match app
        .store
        .reply(&id, &thread, &input.attempt, &input.body, actor, false)
        .await
    {
        Ok((reply, added)) => {
            if added {
                let _ = app.updates.send(id);
            }
            Json(reply).into_response()
        }
        Err(e) => e.into_response(),
    }
}

async fn delete_thread_content(
    State(app): State<HostedApp>,
    Path((id, thread)): Path<(String, String)>,
    headers: HeaderMap,
    Json(input): Json<DeleteThreadContent>,
) -> Result<StatusCode, StoreError> {
    if headers
        .get(header::ORIGIN)
        .is_none_or(|origin| origin != app.app_origin.as_str())
    {
        return Err(StoreError::Forbidden);
    }
    let access = ThreadDeletion::browser(browser_author_key(&headers), &id, true);
    if app
        .store
        .delete_thread_content(&id, &thread, input, access)
        .await?
    {
        let _ = app.updates.send(id);
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn lifecycle(
    State(app): State<HostedApp>,
    Path((id, thread, action)): Path<(String, String, String)>,
    body: Bytes,
) -> Response {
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
    let actor = match Actor::author(input.name) {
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

async fn observed(
    State(app): State<HostedApp>,
    Path((id, request)): Path<(String, String)>,
    Json(observation): Json<Observation>,
) -> StatusCode {
    if Uuid::parse_str(&request).is_err() || observation.revision.len() != 64 {
        return StatusCode::BAD_REQUEST;
    }
    let _ = app.observations.send((id, request, observation));
    StatusCode::NO_CONTENT
}

async fn comment_as_agent(
    State(app): State<HostedApp>,
    Path(id): Path<String>,
    input: Result<Json<AgentComment>, JsonRejection>,
) -> Response {
    let input = match input {
        Ok(Json(input)) => input,
        Err(e) => return json_error(e),
    };
    match app
        .store
        .comment(&id, &input.attempt, input.anchor, &input.body)
        .await
    {
        Ok(thread) => {
            let _ = app.updates.send(id);
            Json(thread).into_response()
        }
        Err(e) => e.into_response(),
    }
}

async fn reply_as_agent(
    State(app): State<HostedApp>,
    Path((id, thread)): Path<(String, String)>,
    input: Result<Json<AgentReply>, JsonRejection>,
) -> Response {
    let input = match input {
        Ok(Json(input)) => input,
        Err(e) => return json_error(e),
    };
    match app
        .store
        .reply(
            &id,
            &thread,
            &input.attempt,
            &input.body,
            Actor::agent(),
            input.acknowledge,
        )
        .await
    {
        Ok((reply, added)) => {
            if added {
                let _ = app.updates.send(id);
            }
            Json(reply).into_response()
        }
        Err(e) => e.into_response(),
    }
}

async fn lookup(
    State(app): State<HostedApp>,
    Path((id, thread)): Path<(String, String)>,
) -> Response {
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::remote::Remote;
    use sha2::{Digest, Sha256};

    #[tokio::test]
    async fn private_writes_match_the_exact_app_origin_even_on_default_ports() {
        let dir = tempfile::tempdir().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}/api/publish", listener.local_addr().unwrap());
        let store = Store::open_hosted(dir.path()).await.unwrap();
        let app = build_hosted_app(store, "http://10.0.0.2:80", "http://10.0.0.2:8788").unwrap();
        let server =
            tokio::spawn(async move { axum::serve(listener, hosted_router(app)).await.unwrap() });
        let client = reqwest::Client::new();
        for (host, origin, expected) in [
            ("10.0.0.2", "http://10.0.0.2", 415),
            ("10.0.0.2", "https://10.0.0.2", 403),
            ("10.0.0.2", "http://10.0.0.2:8788", 403),
            ("10.0.0.2:8788", "http://10.0.0.2", 404),
            ("10.0.0.2:9999", "http://10.0.0.2", 403),
        ] {
            // A valid origin reaches the JSON extractor, which rejects the empty body.
            let res = client
                .post(&endpoint)
                .header("host", host)
                .header("origin", origin)
                .header("x-forwarded-host", "10.0.0.2")
                .send()
                .await
                .unwrap();
            assert_eq!(res.status().as_u16(), expected, "{host} {origin}");
        }
        server.abort();
    }

    #[tokio::test]
    async fn hosted_rejects_local_profiles_and_same_preview_origin() {
        let local_dir = tempfile::tempdir().unwrap();
        std::fs::write(local_dir.path().join("owner.json"), "{}").unwrap();
        let err = Store::open_hosted(local_dir.path())
            .await
            .err()
            .expect("should reject local owner.json");
        assert!(err.to_string().contains("local Scena profile"));

        let html_dir = tempfile::tempdir().unwrap();
        std::fs::write(html_dir.path().join("1234.html"), "<!doctype html>").unwrap();
        let err = Store::open_hosted(html_dir.path())
            .await
            .err()
            .expect("should reject local launcher html");
        assert!(err.to_string().contains("local Scena profile"));

        let db_dir = tempfile::tempdir().unwrap();
        let local_sub = db_dir.path().join("private");
        {
            let local_store = Store::open_directory(&local_sub).await.unwrap();
            let html = std::fs::canonicalize(db_dir.path())
                .unwrap()
                .join("doc.html");
            std::fs::write(&html, "<!doctype html><html><body>hi</body></html>").unwrap();
            let doc = portable::load(&html).unwrap();
            local_store.register(doc).await.unwrap();
            std::fs::remove_file(&html).unwrap();
        }
        let db = sqlx::SqlitePool::connect_with(
            sqlx::sqlite::SqliteConnectOptions::new().filename(local_sub.join("reviews.sqlite3")),
        )
        .await
        .unwrap();
        sqlx::query("DROP TABLE storage_mode")
            .execute(&db)
            .await
            .unwrap();
        db.close().await;
        let err = Store::open_hosted(&local_sub)
            .await
            .err()
            .expect("should reject local workspace registrations");
        assert!(
            err.to_string()
                .contains("registrations from a different Scena mode")
        );

        let hosted_dir = tempfile::tempdir().unwrap();
        let store = Store::open_hosted(hosted_dir.path()).await.unwrap();
        let err = build_hosted_app(store, "http://127.0.0.1:8787", "http://127.0.0.1:8787")
            .err()
            .expect("should reject identical preview origin");
        assert!(err.to_string().contains("different host/origin"));
    }

    #[tokio::test]
    async fn trusted_host_deletes_messages_by_browser_key_and_checks_origin() {
        use serde_json::{Value, json};
        let dir = tempfile::tempdir().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let origin = format!("http://127.0.0.1:{port}");
        let store = Store::open_hosted(dir.path()).await.unwrap();
        let app = build_hosted_app(store, &origin, &format!("http://localhost:{port}")).unwrap();
        let server = tokio::spawn(async move {
            axum::serve(listener, hosted_router(app)).await.unwrap();
        });
        let remote = Remote::new(&origin).unwrap();
        let html = "<!doctype html><html><body><p id=hero data-scena-anchor>Hi</p></body></html>";
        let published = remote.publish(html, None, None, None).await.unwrap();
        let id = published["review_id"].as_str().unwrap();
        let endpoint = format!("{origin}/api/reviews/{id}/threads");
        let client = reqwest::Client::new();
        let key = Uuid::new_v4().to_string();
        let root: Value = client.post(&endpoint).header("x-scena-author", &key).json(&json!({
            "attempt":Uuid::new_v4(), "revision":published["revision"],"name":"Shared name","body":"First comment",
            "target":{"anchor":"hero","label":"Hero","quote":"","before":"","after":"","truncated":false}
        })).send().await.unwrap().error_for_status().unwrap().json().await.unwrap();
        let thread = root["thread"].as_str().unwrap();
        let delete = format!("{endpoint}/{thread}/delete");
        let comment = json!({"kind":"comment"});
        let post = |key: &str| client.post(&delete).header("x-scena-author", key);
        assert_eq!(
            post(&key).json(&comment).send().await.unwrap().status(),
            403
        );
        assert_eq!(
            post(&Uuid::new_v4().to_string())
                .header("origin", &origin)
                .json(&comment)
                .send()
                .await
                .unwrap()
                .status(),
            403
        );
        assert_eq!(
            post(&key)
                .header("origin", &origin)
                .json(&comment)
                .send()
                .await
                .unwrap()
                .status(),
            204
        );
        assert_eq!(
            post(&Uuid::new_v4().to_string())
                .header("origin", &origin)
                .json(&json!({"kind":"thread","message_count":1}))
                .send()
                .await
                .unwrap()
                .status(),
            204
        );
        server.abort();
    }

    #[tokio::test]
    async fn theme_is_scoped_to_hosted_documents() {
        let dir = tempfile::tempdir().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let origin = format!("http://127.0.0.1:{port}");
        let preview = format!("http://localhost:{port}");
        let store = Store::open_hosted(dir.path()).await.unwrap();
        let mut app = build_hosted_app(store, &origin, &preview).unwrap();
        let css = ":root { --margin-paper: #fff; }";
        Arc::get_mut(&mut app).unwrap().theme = Arc::new(
            crate::service::theme::Theme::parse(&format!("/* name: Northstar */\n{css}")).unwrap(),
        );
        let server =
            tokio::spawn(async move { axum::serve(listener, hosted_router(app)).await.unwrap() });
        let http = reqwest::Client::new();
        for path in [
            "/",
            "/reviews/test",
            "/boards/test",
            &format!("/slides/{}", Uuid::new_v4()),
        ] {
            let response = http.get(format!("{origin}{path}")).send().await.unwrap();
            assert!(
                response.headers()["content-security-policy"]
                    .to_str()
                    .unwrap()
                    .contains("style-src 'self';")
            );
            let page = response.text().await.unwrap();
            assert!(page.contains("Northstar</title>"));
            assert!(page.contains(r#"<meta name="scena-name" content="Northstar">"#));
            assert!(
                page.rfind("rel=\"stylesheet\" href=\"/assets/instance.css\"")
                    .unwrap()
                    > page.rfind("rel=\"stylesheet\" crossorigin").unwrap()
            );
        }
        assert_eq!(
            http.get(format!("{origin}/assets/instance.css"))
                .send()
                .await
                .unwrap()
                .text()
                .await
                .unwrap(),
            css
        );
        assert_eq!(
            http.get(format!("{preview}/assets/instance.css"))
                .send()
                .await
                .unwrap()
                .status(),
            404
        );
        let broker = http
            .get(format!(
                "{preview}/preview/embed-provider?url=https://www.youtube-nocookie.com/embed/abc"
            ))
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert!(broker.contains(css));
        let remote = Remote::new(&origin).unwrap();
        let html = "<h1>Scena</h1>";
        let published = remote.publish(html, None, None, None).await.unwrap();
        let id = Uuid::parse_str(published["review_id"].as_str().unwrap()).unwrap();
        assert_eq!(remote.export(id).await.unwrap(), html);
        let snapshot: serde_json::Value =
            serde_json::from_str(&remote.review_snapshot(id).await.unwrap()).unwrap();
        let preview_html = http
            .get(snapshot["preview"].as_str().unwrap())
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert!(preview_html.contains(html));
        assert!(!preview_html.contains("Northstar"));
        assert!(!preview_html.contains(css));
        server.abort();
    }

    #[tokio::test]
    async fn private_hosted_connect_permissions_are_explicit_and_revocable() {
        let dir = tempfile::tempdir().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let app_origin = format!("http://127.0.0.1:{port}");
        let preview_origin = format!("http://localhost:{port}");
        let store = Store::open_hosted(dir.path()).await.unwrap();
        let app = build_hosted_app(store, &app_origin, &preview_origin).unwrap();
        let router = hosted_router(app);
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let remote = Remote::new(&app_origin).unwrap();
        let http = reqwest::Client::new();
        let html = r#"<meta name="scena:connect" content="https://api.example.org"><h1>Test</h1>"#;
        let origins = vec!["https://api.example.org".to_owned()];
        assert!(
            remote
                .publish_with_connect(html, None, None, None, &["https://wrong.example".into()])
                .await
                .is_err()
        );
        let published = remote
            .publish_with_connect(html, None, None, None, &origins)
            .await
            .unwrap();
        assert_eq!(published["connect_allowed"], serde_json::json!(origins));
        let id = Uuid::parse_str(published["review_id"].as_str().unwrap()).unwrap();
        let snapshot: serde_json::Value =
            serde_json::from_str(&remote.review_snapshot(id).await.unwrap()).unwrap();
        let offline = snapshot["preview"].as_str().unwrap();
        let online = snapshot["connect"]["preview"].as_str().unwrap();
        for (url, policy) in [
            (offline, "connect-src 'none';"),
            (online, "connect-src https://api.example.org;"),
        ] {
            let response = http.get(url).send().await.unwrap();
            assert_eq!(response.status(), 200);
            assert!(
                response.headers()["content-security-policy"]
                    .to_str()
                    .unwrap()
                    .contains(policy)
            );
        }
        let forged = http
            .get(format!("{offline}&connect=true"))
            .send()
            .await
            .unwrap();
        assert_eq!(forged.status(), 403);
        let thumbnail: serde_json::Value = http
            .get(format!("{app_origin}/api/reviews/{id}/thumbnail"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(thumbnail["url"], offline);
        remote.publish(html, None, Some(id), None).await.unwrap();
        assert_eq!(http.get(online).send().await.unwrap().status(), 403);
        let snapshot: serde_json::Value =
            serde_json::from_str(&remote.review_snapshot(id).await.unwrap()).unwrap();
        assert!(snapshot["connect"].is_null());
        server.abort();
    }

    #[tokio::test]
    async fn hosted_separate_origin_full_run_and_restart() {
        let dir = tempfile::tempdir().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let app_origin = format!("http://127.0.0.1:{port}");
        let preview_origin = format!("http://localhost:{port}");

        let store = Store::open_hosted(dir.path()).await.unwrap();
        let app = build_hosted_app(store, &app_origin, &preview_origin).unwrap();
        let shutdown = app.shutdown.clone();
        let mut stopped = app.shutdown.subscribe();
        let router = hosted_router(app);
        let server = tokio::spawn(async move {
            axum::serve(listener, router)
                .with_graceful_shutdown(async move {
                    let _ = stopped.changed().await;
                })
                .await
                .unwrap();
        });

        let remote = Remote::new(&app_origin).unwrap();
        let http = reqwest::Client::new();
        assert_eq!(
            http.get(format!("{app_origin}/healthz"))
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::OK
        );

        for (origin, role) in [(&app_origin, "app"), (&preview_origin, "preview")] {
            let response = http.get(format!("{origin}/readyz")).send().await.unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            assert_eq!(response.headers()["x-scena-mode"], "private");
            assert_eq!(response.headers()["x-scena-host-role"], role);
            assert_eq!(response.text().await.unwrap(), "ready");
        }

        let html = "<!doctype html><html><head><title>Test Doc</title></head><body><h1 data-scena-anchor=\"hero\">Hi</h1></body></html>";
        let published = remote.publish(html, None, None, None).await.unwrap();
        let review_id = published["review_id"].as_str().unwrap().to_owned();
        let review_uuid = Uuid::parse_str(&review_id).unwrap();
        let revision = published["revision"].as_str().unwrap().to_owned();
        assert_eq!(published["title"], "Test Doc");
        assert_eq!(published["version"], 1);
        assert_eq!(
            published["review_url"],
            format!("{app_origin}/reviews/{review_id}")
        );

        let list = remote.list().await.unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].review, review_id);
        assert_eq!(remote.export(review_uuid).await.unwrap(), html);

        let page_res = http
            .get(format!("{app_origin}/reviews/{review_id}"))
            .send()
            .await
            .unwrap();
        let shell_csp = page_res
            .headers()
            .get("content-security-policy")
            .unwrap()
            .to_str()
            .unwrap()
            .to_owned();
        assert!(shell_csp.contains(&format!("frame-src {preview_origin}")));
        let page = page_res.text().await.unwrap();
        assert!(page.contains("<meta name=\"scena-access\" content=\"hosted\">"));
        assert!(page.contains(&format!(
            "<meta name=\"scena-preview-origin\" content=\"{preview_origin}\">"
        )));
        assert!(shell_csp.contains("manifest-src 'self'"));
        assert!(page.contains(r#"<link rel="manifest" href="/assets/scena.webmanifest">"#));

        let snapshot: serde_json::Value = http
            .get(format!("{app_origin}/api/reviews/{review_id}"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let preview_url = snapshot["preview"].as_str().unwrap();
        assert!(preview_url.starts_with(&format!("{preview_origin}/preview/")));
        let thumbnail: serde_json::Value = http
            .get(format!("{app_origin}/api/reviews/{review_id}/thumbnail"))
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(thumbnail, serde_json::json!({"url": preview_url}));

        // Preview path is rejected on app origin; API path is rejected on preview origin.
        let preview_path = preview_url.strip_prefix(&preview_origin).unwrap();
        assert_eq!(
            http.get(format!("{app_origin}{preview_path}"))
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            http.get(format!("{preview_origin}/api/reviews"))
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::NOT_FOUND
        );

        let preview_res = http.get(preview_url).send().await.unwrap();
        assert_eq!(preview_res.status(), StatusCode::OK);
        let preview_csp = preview_res
            .headers()
            .get("content-security-policy")
            .unwrap()
            .to_str()
            .unwrap()
            .to_owned();
        assert!(preview_csp.contains(&format!("frame-ancestors {app_origin}")));
        assert!(preview_csp.contains("sandbox allow-scripts"));

        // Browser-like thread creation
        let attempt_id = Uuid::new_v4().to_string();
        let thread_res = http
            .post(format!("{app_origin}/api/reviews/{review_id}/threads"))
            .header("origin", &app_origin)
            .json(&serde_json::json!({
                "attempt": attempt_id,
                "revision": revision,
                "body": "Please refine the hero",
                "target": {
                    "anchor": "hero",
                    "label": "Hero",
                    "quote": "Hi",
                    "before": "",
                    "after": "",
                    "truncated": false
                }
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(thread_res.status(), StatusCode::OK);
        let created_thread: serde_json::Value = thread_res.json().await.unwrap();
        let thread_id = Uuid::parse_str(created_thread["thread"].as_str().unwrap()).unwrap();

        // Remote CLI show + reply
        let shown = remote.thread_show(review_uuid, thread_id).await.unwrap();
        let shown_json: serde_json::Value = serde_json::from_str(&shown).unwrap();
        assert_eq!(
            shown_json["quoted_content"]["body"],
            "Please refine the hero"
        );
        let reply_attempt = Uuid::new_v4().to_string();
        remote
            .thread_reply(review_uuid, thread_id, &reply_attempt, "Updated!")
            .await
            .unwrap();

        // Republish new revision on the same review
        let html_v2 = "<!doctype html><html><head><title>Test Doc</title></head><body><h1 data-scena-anchor=\"hero\">Updated</h1></body></html>";
        let expected_rev2 = format!("{:x}", Sha256::digest(html_v2.as_bytes()));
        let republished = remote
            .publish(html_v2, None, Some(review_uuid), None)
            .await
            .unwrap();
        assert_eq!(republished["review_id"], review_id);
        assert_eq!(republished["revision"], expected_rev2);

        // Exercise online backup while the server still owns the source volume.
        use crate::store::hosted_auth::{HostedMode, backup, inspect, inspect_backup, restore};
        let recovery = tempfile::tempdir().unwrap();
        let snapshot = recovery.path().join("backup.sqlite3");
        let restored = recovery.path().join("restored");
        backup(dir.path(), &snapshot).await.unwrap();
        assert!(backup(dir.path(), &snapshot).await.is_err());
        assert_eq!(
            inspect_backup(&snapshot).await.unwrap(),
            HostedMode::Private
        );
        restore(&restored, &snapshot).await.unwrap();
        assert!(restore(dir.path(), &snapshot).await.is_err());
        assert!(restore(&restored, &snapshot).await.is_err());
        assert_eq!(inspect(&restored).await.unwrap().mode, HostedMode::Private);
        assert!(Store::open_protected(&restored).await.is_err());
        let recovered = Store::open_hosted(&restored).await.unwrap();
        let thread = recovered
            .lookup(&review_id, &thread_id.to_string())
            .await
            .unwrap();
        assert_eq!(thread["quoted_content"]["body"], "Please refine the hero");
        assert_eq!(thread["quoted_content"]["replies"][0]["body"], "Updated!");
        let bytes: Vec<u8> = sqlx::query_scalar("SELECT html FROM revisions WHERE digest = ?")
            .bind(&expected_rev2)
            .fetch_one(recovered.pool())
            .await
            .unwrap();
        assert_eq!(bytes, html_v2.as_bytes());
        recovered.pool().close().await;

        // Restart server on the same data directory and verify persistence
        shutdown.send_replace(true);
        server.await.unwrap();

        let listener2 = TcpListener::bind(("127.0.0.1", port)).await.unwrap();
        let store2 = Store::open_hosted(dir.path()).await.unwrap();
        let app2 = build_hosted_app(store2, &app_origin, &preview_origin).unwrap();
        let shutdown2 = app2.shutdown.clone();
        let mut stopped2 = app2.shutdown.subscribe();
        let router2 = hosted_router(app2);
        let server2 = tokio::spawn(async move {
            axum::serve(listener2, router2)
                .with_graceful_shutdown(async move {
                    let _ = stopped2.changed().await;
                })
                .await
                .unwrap();
        });

        let snap_after_restart: serde_json::Value =
            serde_json::from_str(&remote.review_snapshot(review_uuid).await.unwrap()).unwrap();
        assert_eq!(snap_after_restart["revision"], expected_rev2);
        assert_eq!(snap_after_restart["threads"].as_array().unwrap().len(), 1);
        assert_eq!(
            snap_after_restart["threads"][0]["replies"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(remote.export(review_uuid).await.unwrap(), html_v2);

        shutdown2.send_replace(true);
        server2.await.unwrap();
    }
}
