use super::{
    App, authorized, can_write, hosted::HostedApp, hosted_auth::HostedAuth, json_error,
    wait_for_reference,
};
use crate::store::{
    Store, StoreError,
    hosted_auth::Principal,
    submissions::{Access, Action, Caller, Grant, GrantKind, Input},
};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Extension, Path, Query, Request, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::post,
};
use serde::{Deserialize, Deserializer, de};
use serde_json::{Value, json};

// Never merge these routes into review_routes(), which also serves peer links.
pub(super) const SCOPE: &str = "scena-submissions";
const TOKEN: &str = "x-scena-submission-token";

#[derive(Clone)]
pub(super) struct Peer;

pub(super) fn private_enabled(origin: &str) -> bool {
    url::Url::parse(origin).is_ok_and(|url| {
        url.scheme() == "https"
            || (url.scheme() == "http"
                && matches!(url.host(), Some(url::Host::Ipv4(ip)) if crate::tailnet::private_address(ip))
                && std::env::var("SCENA_ALLOW_INSECURE_SUBMISSIONS").as_deref() == Ok("1"))
    })
}

pub(super) fn local(app: App) -> Router<App> {
    Router::new()
        .route("/owner/reviews/{review}/submissions", post(list))
        .route("/owner/reviews/{review}/submissions/watch", post(watch))
        .route("/owner/submissions/{review}/{id}", post(show))
        .route("/owner/submissions/{review}/{id}/{action}", post(advance))
        .route(
            "/owner/reviews/{review}/submission-grants/{grant}/revoke",
            post(revoke_peer),
        )
        .route_layer(middleware::from_fn_with_state(app, owner_only))
        .merge(producer())
}

pub(super) fn producer() -> Router<App> {
    Router::new().route(
        "/api/reviews/{review}/submissions",
        post(enqueue).layer(DefaultBodyLimit::max(32 * 1024)),
    )
}

fn header<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    let mut values = headers.get_all(name).iter();
    let value = values.next()?.to_str().ok()?;
    values.next().is_none().then_some(value)
}

pub(super) fn token(headers: &HeaderMap) -> Option<&str> {
    header(headers, TOKEN)
}

fn bearer(headers: &HeaderMap) -> Result<&str, StoreError> {
    header(headers, "authorization")
        .and_then(|value| value.strip_prefix("Bearer "))
        .ok_or(StoreError::Unauthorized)
}

pub(super) async fn advertise(
    response: &mut Response,
    store: &Store,
    review: &str,
    caller: Caller<'_>,
) -> Result<(), StoreError> {
    let mut conn = store.pool().acquire().await?;
    match Store::submission_scope(&mut conn, review, caller).await {
        Ok(scope) => {
            response.headers_mut().insert(SCOPE, scope.parse().unwrap());
        }
        Err(StoreError::Unauthorized | StoreError::NotFound | StoreError::Forbidden) => (),
        Err(error) => return Err(error),
    }
    Ok(())
}

async fn owner_only(State(app): State<App>, request: Request, next: Next) -> Response {
    let headers = request.headers();
    if headers.get_all(header::AUTHORIZATION).iter().count() != 1 || !authorized(headers, &app) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    next.run(request).await
}

fn reference(review: &str, id: &str) -> Value {
    json!({"schema_version": 1, "submission": format!("{review}/{id}")})
}

// Serde also accepts positional arrays for a derived struct. The HTTP
// contract requires an object. Forward the map so duplicate keys survive
// until Input's field checks run.
struct Submission(Input);

impl<'de> Deserialize<'de> for Submission {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Object;
        impl<'de> de::Visitor<'de> for Object {
            type Value = Submission;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("a submission object")
            }
            fn visit_map<A: de::MapAccess<'de>>(self, map: A) -> Result<Submission, A::Error> {
                Input::deserialize(de::value::MapAccessDeserializer::new(map)).map(Submission)
            }
        }
        deserializer.deserialize_map(Object)
    }
}

async fn enqueue(
    State(app): State<App>,
    Path(review): Path<String>,
    peer: Option<Extension<Peer>>,
    headers: HeaderMap,
    input: Result<Json<Submission>, JsonRejection>,
) -> Response {
    if header(&headers, "host").is_none() || header(&headers, "origin").is_none() {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let caller = if peer.is_some() {
        let Some(token) = token(&headers) else {
            return StatusCode::FORBIDDEN.into_response();
        };
        Caller::Token(GrantKind::Peer, token)
    } else {
        if bearer(&headers).is_err() || !can_write(&app, &review, &headers) {
            return StatusCode::UNAUTHORIZED.into_response();
        }
        Caller::Owner
    };
    if app
        .sources
        .reconcile(&app.store, &review, true)
        .await
        .is_err()
    {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }
    enqueue_in(
        &app.store,
        &app.submission_updates,
        &review,
        caller,
        &headers,
        input,
    )
    .await
}

async fn enqueue_in(
    store: &Store,
    updates: &tokio::sync::broadcast::Sender<String>,
    review: &str,
    caller: Caller<'_>,
    headers: &HeaderMap,
    input: Result<Json<Submission>, JsonRejection>,
) -> Response {
    let input = match input {
        Ok(Json(Submission(input))) => input,
        Err(error) => return json_error(error),
    };
    let scope = header(headers, SCOPE);
    if scope.is_none() && headers.contains_key(SCOPE) {
        return StatusCode::FORBIDDEN.into_response();
    }
    match store.enqueue_submission(review, input, caller, scope).await {
        Ok(id) => {
            let event = reference(review, &id);
            let _ = updates.send(review.to_owned());
            Json(event).into_response()
        }
        Err(StoreError::Invalid) => (StatusCode::BAD_REQUEST, "invalid submission").into_response(),
        Err(StoreError::Stale) => {
            (StatusCode::CONFLICT, "review changed or unavailable").into_response()
        }
        Err(StoreError::Conflict) => {
            (StatusCode::CONFLICT, "submission attempt already used").into_response()
        }
        Err(error) => error.into_response(),
    }
}

async fn revoke_peer(
    State(app): State<App>,
    Path((review, grant)): Path<(String, String)>,
) -> Result<StatusCode, StoreError> {
    app.store
        .revoke_submission_token(&review, &grant, GrantKind::Peer)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct Page {
    #[serde(default)]
    after: i64,
}

async fn list(
    State(app): State<App>,
    Path(review): Path<String>,
    Query(page): Query<Page>,
) -> Result<Json<Value>, StoreError> {
    let submissions = app
        .store
        .submissions(&review, page.after, Caller::Owner)
        .await?;
    Ok(Json(
        json!({"schema_version":1,"review":review,"submissions":submissions}),
    ))
}

async fn show(
    State(app): State<App>,
    Path((review, id)): Path<(String, String)>,
) -> Result<Json<Value>, StoreError> {
    let detail = app.store.submission(&review, &id, Caller::Owner).await?;
    Ok(Json(json!({"schema_version":1,"detail":detail})))
}

async fn watch(State(app): State<App>, Path(review): Path<String>) -> Response {
    wait_for_reference(
        &app.shutdown,
        &review,
        app.submission_updates.subscribe(),
        || async {
            Ok(app
                .store
                .next_submission(&review, Caller::Owner)
                .await?
                .map(|id| reference(&review, &id)))
        },
    )
    .await
}

async fn advance(
    State(app): State<App>,
    Path((review, id, action)): Path<(String, String, Action)>,
) -> Response {
    advance_in(
        &app.store,
        &app.submission_updates,
        &review,
        &id,
        action,
        Caller::Owner,
    )
    .await
}

pub(super) async fn advance_and_notify(
    store: &Store,
    updates: &tokio::sync::broadcast::Sender<String>,
    review: &str,
    id: &str,
    action: Action,
    caller: Caller<'_>,
) -> Result<crate::store::submissions::Summary, StoreError> {
    let summary = store.advance_submission(review, id, action, caller).await?;
    let _ = updates.send(review.to_owned());
    Ok(summary)
}

async fn advance_in(
    store: &Store,
    updates: &tokio::sync::broadcast::Sender<String>,
    review: &str,
    id: &str,
    action: Action,
    caller: Caller<'_>,
) -> Response {
    match advance_and_notify(store, updates, review, id, action, caller).await {
        Ok(summary) => Json(json!({"schema_version":1,"detail":summary})).into_response(),
        Err(StoreError::Conflict) => (
            StatusCode::CONFLICT,
            "submission status changed; use submissions show",
        )
            .into_response(),
        Err(error) => error.into_response(),
    }
}

#[derive(Clone)]
enum HostedQueue {
    Private(HostedApp),
    Authenticated(std::sync::Arc<HostedAuth>),
}

impl HostedQueue {
    fn store(&self) -> &Store {
        match self {
            Self::Private(app) => &app.store,
            Self::Authenticated(app) => &app.store,
        }
    }

    fn updates(&self) -> &tokio::sync::broadcast::Sender<String> {
        match self {
            Self::Private(app) => &app.submission_updates,
            Self::Authenticated(app) => &app.submission_updates,
        }
    }

    fn shutdown(&self) -> &tokio::sync::watch::Sender<bool> {
        match self {
            Self::Private(app) => &app.shutdown,
            Self::Authenticated(app) => &app.shutdown,
        }
    }

    async fn principal(app: &HostedAuth, headers: &HeaderMap) -> Result<Principal, StoreError> {
        app.authenticate(headers)
            .await?
            .ok_or(StoreError::Unauthorized)
    }

    async fn process<'a>(&self, headers: &'a HeaderMap) -> Result<HostedCaller<'a>, StoreError> {
        match self {
            Self::Private(app) if app.submissions_enabled => {
                Ok(HostedCaller::Token(bearer(headers)?))
            }
            Self::Authenticated(app) => {
                Ok(HostedCaller::Account(Self::principal(app, headers).await?))
            }
            _ => Err(StoreError::Forbidden),
        }
    }
}

enum HostedCaller<'a> {
    Token(&'a str),
    Account(Principal),
}

impl HostedCaller<'_> {
    fn caller(&self) -> Caller<'_> {
        match self {
            Self::Token(token) => Caller::Token(GrantKind::Private, token),
            Self::Account(principal) => Caller::Account(principal),
        }
    }
}

pub(super) fn private(app: HostedApp) -> Router {
    hosted(HostedQueue::Private(app))
}

pub(super) fn authenticated(app: std::sync::Arc<HostedAuth>) -> Router {
    hosted(HostedQueue::Authenticated(app.clone())).merge(
        Router::new()
            .route(
                "/api/reviews/{review}/submission-grants",
                post(grant_account),
            )
            .route(
                "/api/reviews/{review}/submission-grants/{grant}/revoke",
                post(revoke_account),
            )
            .with_state(app),
    )
}

fn hosted(queue: HostedQueue) -> Router {
    Router::new()
        .route(
            "/api/reviews/{review}/submissions",
            post(enqueue_hosted).layer(DefaultBodyLimit::max(32 * 1024)),
        )
        .route(
            "/api/submission-queue/reviews/{review}/submissions",
            post(list_hosted),
        )
        .route(
            "/api/submission-queue/reviews/{review}/submissions/watch",
            post(watch_hosted),
        )
        .route(
            "/api/submission-queue/submissions/{review}/{id}",
            post(show_hosted),
        )
        .route(
            "/api/submission-queue/submissions/{review}/{id}/{action}",
            post(advance_hosted),
        )
        .with_state(queue)
}

async fn enqueue_hosted(
    State(queue): State<HostedQueue>,
    Path(review): Path<String>,
    headers: HeaderMap,
    input: Result<Json<Submission>, JsonRejection>,
) -> Result<Response, StoreError> {
    let caller = match &queue {
        HostedQueue::Private(app) if app.submissions_enabled => {
            if header(&headers, "origin") != Some(&app.app_origin) {
                return Err(StoreError::Forbidden);
            }
            HostedCaller::Token(token(&headers).ok_or(StoreError::Unauthorized)?)
        }
        HostedQueue::Authenticated(app) => {
            let principal = HostedQueue::principal(app, &headers).await?;
            if !app.verify_browser_write(&headers, &principal) {
                return Err(StoreError::Forbidden);
            }
            HostedCaller::Account(principal)
        }
        _ => return Err(StoreError::Forbidden),
    };
    Ok(enqueue_in(
        queue.store(),
        queue.updates(),
        &review,
        caller.caller(),
        &headers,
        input,
    )
    .await)
}

async fn list_hosted(
    State(queue): State<HostedQueue>,
    Path(review): Path<String>,
    Query(page): Query<Page>,
    headers: HeaderMap,
) -> Result<Json<Value>, StoreError> {
    let caller = queue.process(&headers).await?;
    let submissions = queue
        .store()
        .submissions(&review, page.after, caller.caller())
        .await?;
    Ok(Json(
        json!({"schema_version":1,"review":review,"submissions":submissions}),
    ))
}

async fn show_hosted(
    State(queue): State<HostedQueue>,
    Path((review, id)): Path<(String, String)>,
    headers: HeaderMap,
) -> Result<Json<Value>, StoreError> {
    let caller = queue.process(&headers).await?;
    let detail = queue
        .store()
        .submission(&review, &id, caller.caller())
        .await?;
    Ok(Json(json!({"schema_version":1,"detail":detail})))
}

async fn watch_hosted(
    State(queue): State<HostedQueue>,
    Path(review): Path<String>,
    headers: HeaderMap,
) -> Result<Response, StoreError> {
    let caller = queue.process(&headers).await?;
    Ok(wait_for_reference(
        queue.shutdown(),
        &review,
        queue.updates().subscribe(),
        || async {
            Ok(queue
                .store()
                .next_submission(&review, caller.caller())
                .await?
                .map(|id| reference(&review, &id)))
        },
    )
    .await)
}

async fn advance_hosted(
    State(queue): State<HostedQueue>,
    Path((review, id, action)): Path<(String, String, Action)>,
    headers: HeaderMap,
) -> Result<Response, StoreError> {
    let caller = queue.process(&headers).await?;
    Ok(advance_in(
        queue.store(),
        queue.updates(),
        &review,
        &id,
        action,
        caller.caller(),
    )
    .await)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GrantInput {
    user: uuid::Uuid,
    access: Access,
    ttl_days: i64,
}

async fn grant_account(
    State(app): State<std::sync::Arc<HostedAuth>>,
    Path(review): Path<String>,
    headers: HeaderMap,
    Json(grant): Json<GrantInput>,
) -> Result<Json<Grant>, StoreError> {
    let principal = HostedQueue::principal(&app, &headers).await?;
    Ok(Json(
        app.store
            .grant_account_submission(
                &principal,
                &review,
                &grant.user.to_string(),
                grant.access,
                grant.ttl_days,
            )
            .await?,
    ))
}

async fn revoke_account(
    State(app): State<std::sync::Arc<HostedAuth>>,
    Path((review, grant)): Path<(String, String)>,
    headers: HeaderMap,
) -> Result<StatusCode, StoreError> {
    let principal = HostedQueue::principal(&app, &headers).await?;
    app.store
        .revoke_account_submission(&principal, &review, &grant)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}
