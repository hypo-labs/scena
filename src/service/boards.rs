mod access;
mod context;
mod images;
mod requests;
mod slides;
use super::{App, hosted::HostedApp, hosted_auth::HostedAuth};
use crate::store::{
    Store, StoreError, boards as db,
    hosted_access::{AccessResult, ArtifactRole, Tx},
    hosted_auth::{CredentialKind, Principal},
};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, FromRequestParts, Path, State},
    http::{HeaderMap, Method, StatusCode, request::Parts},
    response::{
        IntoResponse, Response, Sse,
        sse::{Event, KeepAlive},
    },
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
pub(super) use slides::ScopedPublicationBoard;
use std::{
    collections::{HashMap, HashSet},
    convert::Infallible,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use tokio::sync::{broadcast, watch};

const PRESENCE_TTL: Duration = Duration::from_secs(15);
const MAX_ACTIVE_SESSIONS: usize = 2048;
const MAX_SESSIONS_PER_BOARD: usize = 64;

#[derive(Clone)]
enum Mode {
    Local(App),
    Trusted(HostedApp),
    Authenticated(Arc<HostedAuth>),
}

pub(super) fn local<S: Clone + Send + Sync + 'static>(app: App) -> Router<S> {
    router(Mode::Local(app))
}

pub(super) fn trusted<S: Clone + Send + Sync + 'static>(app: HostedApp) -> Router<S> {
    router(Mode::Trusted(app))
}

pub(super) fn authenticated(app: Arc<HostedAuth>) -> Router {
    router(Mode::Authenticated(app))
}

pub(super) fn scoped_local<S: Clone + Send + Sync + 'static>(app: App) -> Router<S> {
    shared_routes()
        .merge(slides::public_routes())
        .route("/api/boards/{id}/requests/mine", get(requests::mine))
        .layer(DefaultBodyLimit::max(3 * 1024 * 1024))
        .with_state(board_server(Mode::Local(app)))
}

fn shared_routes() -> Router<Arc<BoardServer>> {
    Router::new()
        .route(
            "/api/boards/{id}/images",
            axum::routing::post(images::upload).layer(DefaultBodyLimit::max(context::LIMIT)),
        )
        .route("/api/boards/{id}/images/{digest}", get(images::load))
        .route(
            "/api/boards/{id}",
            get(snapshot)
                .post(mutate)
                .layer(DefaultBodyLimit::max(db::MAX_MUTATION_BYTES)),
        )
        .route(
            "/api/boards/{id}/presence",
            get(read_presence).post(presence),
        )
        .route(
            "/api/boards/{id}/requests",
            axum::routing::post(requests::send).layer(DefaultBodyLimit::max(24 * 1024)),
        )
        .route(
            "/api/boards/{id}/requests/context",
            axum::routing::post(requests::context).layer(DefaultBodyLimit::max(24 * 1024)),
        )
        .route(
            "/api/boards/{id}/context/{object}",
            get(context::load)
                .post(context::save)
                .layer(DefaultBodyLimit::max(context::LIMIT)),
        )
}

fn router<S: Clone + Send + Sync + 'static>(mode: Mode) -> Router<S> {
    shared_routes()
        .route(
            "/api/boards",
            get(list)
                .post(create)
                .layer(DefaultBodyLimit::max(db::MAX_MUTATION_BYTES)),
        )
        .route("/api/boards/{id}/cover", get(cover))
        .route("/api/boards/{id}/rename", post(rename_board))
        .route("/api/reviews/{id}/rename", post(rename_review))
        .route("/api/boards/{id}/delete", post(delete_board))
        .route("/api/reviews/{id}/delete", post(delete_review))
        .route("/api/boards/{id}/events", get(events))
        .route(
            "/api/boards/{id}/access",
            get(access::management).post(grant),
        )
        .merge(access::routes())
        .merge(slides::routes())
        .merge(requests::receiver_routes())
        .layer(DefaultBodyLimit::max(3 * 1024 * 1024))
        .with_state(board_server(mode))
}

fn board_server(mode: Mode) -> Arc<BoardServer> {
    let presence = match &mode {
        Mode::Local(app) => app.board_presence.clone(),
        Mode::Authenticated(app) => app.board_presence.clone(),
        Mode::Trusted(_) => PresenceRooms::default(),
    };
    Arc::new(BoardServer { mode, presence })
}

#[derive(Clone)]
pub(super) struct PresenceRooms {
    rooms: Arc<Mutex<HashMap<String, HashMap<String, Connection>>>>,
    events: broadcast::Sender<Signal>,
    updates: broadcast::Sender<String>,
    slots: super::hosted_access::StreamSlots,
}

#[derive(Clone)]
enum Signal {
    Changed(String),
    Access,
}

impl Default for PresenceRooms {
    fn default() -> Self {
        Self {
            rooms: Arc::default(),
            events: broadcast::channel(128).0,
            updates: broadcast::channel(128).0,
            slots: super::hosted_access::StreamSlots::default(),
        }
    }
}

impl PresenceRooms {
    pub(super) fn notify_access(&self) {
        let _ = self.events.send(Signal::Access);
    }

    fn expire(&self) {
        let mut rooms = self.rooms.lock().expect("board presence lock");
        let now = Instant::now();
        rooms.retain(|id, entries| {
            let previous = entries.len();
            entries.retain(|_, entry| now.duration_since(entry.updated) < PRESENCE_TTL);
            let mut listener_expired = false;
            for entry in entries.values_mut() {
                if entry
                    .listener_updated
                    .is_some_and(|updated| now.duration_since(updated) >= PRESENCE_TTL)
                {
                    entry.listener_updated = None;
                    listener_expired = true;
                }
            }
            if previous != entries.len() || listener_expired {
                let _ = self.updates.send(id.to_owned());
            }
            !entries.is_empty()
        });
    }
}

#[derive(Clone, Copy)]
pub(super) struct SharedRole(pub(super) ArtifactRole);

pub(super) struct BoardServer {
    mode: Mode,
    presence: PresenceRooms,
}

impl BoardServer {
    fn store(&self) -> &Store {
        match &self.mode {
            Mode::Local(app) => &app.store,
            Mode::Trusted(app) => &app.store,
            Mode::Authenticated(app) => &app.store,
        }
    }

    fn shutdown(&self) -> watch::Receiver<bool> {
        match &self.mode {
            Mode::Local(app) => app.shutdown.subscribe(),
            Mode::Trusted(app) => app.shutdown.subscribe(),
            Mode::Authenticated(app) => app.shutdown.subscribe(),
        }
    }

    pub(super) fn notify(&self, id: &str) {
        let _ = self.presence.events.send(Signal::Changed(id.to_owned()));
    }
}

pub(super) struct BoardClient(
    pub(super) Option<Principal>,
    pub(super) Option<ArtifactRole>,
);

impl BoardClient {
    pub(super) async fn read(&self, app: &BoardServer) -> AccessResult<Tx> {
        Ok(app.store().pool().begin().await?)
    }

    pub(super) async fn write(&self, app: &BoardServer) -> AccessResult<Tx> {
        app.store().access_tx().await
    }
}

impl FromRequestParts<Arc<BoardServer>> for BoardClient {
    type Rejection = BoardError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &Arc<BoardServer>,
    ) -> Result<Self, Self::Rejection> {
        let Mode::Authenticated(app) = &state.mode else {
            let role = parts.extensions.get::<SharedRole>().map(|role| role.0);
            return Ok(Self(None, role));
        };
        let principal = app
            .authenticate(&parts.headers)
            .await
            .map_err(StoreError::from)?
            .ok_or(StoreError::Unauthorized)?;
        match principal.kind {
            CredentialKind::Automation => return Err(StoreError::Forbidden.into()),
            CredentialKind::Browser
                if !matches!(parts.method, Method::GET | Method::HEAD)
                    && !app.verify_browser_write(&parts.headers, &principal) =>
            {
                return Err(StoreError::Forbidden.into());
            }
            _ => {}
        }
        Ok(Self(Some(principal), None))
    }
}

pub(super) struct BoardError(StoreError);

type Result<T, E = BoardError> = std::result::Result<T, E>;

impl From<StoreError> for BoardError {
    fn from(error: StoreError) -> Self {
        Self(error)
    }
}

impl IntoResponse for BoardError {
    fn into_response(self) -> Response {
        match self.0 {
            StoreError::NotFound => {
                (StatusCode::NOT_FOUND, "Board or resource not found.").into_response()
            }
            StoreError::Invalid => (StatusCode::BAD_REQUEST, "Invalid board data.").into_response(),
            StoreError::Stale => (StatusCode::CONFLICT, "Board version changed.").into_response(),
            error => error.into_response(),
        }
    }
}

#[derive(Serialize)]
struct Board {
    #[serde(flatten)]
    snapshot: db::Snapshot,
    discussion_access: HashMap<String, db::discussions::Permissions>,
    #[serde(skip_serializing_if = "Option::is_none")]
    local_author: Option<bool>,
    presence: Vec<Presence>,
}

async fn list(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
) -> Result<Json<Vec<db::Summary>>> {
    let mut tx = client.read(&app).await?;
    Ok(Json(db::list(&mut tx, client.0.as_ref()).await?))
}

async fn create(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    headers: HeaderMap,
    Json(input): Json<db::Create>,
) -> Result<(StatusCode, Json<db::Summary>)> {
    if let Mode::Local(owner) = &app.mode
        && !super::home::can_manage(owner, &headers, None)
    {
        return Err(StoreError::Forbidden.into());
    }
    let mut tx = client.write(&app).await?;
    let board = db::create(&mut tx, client.0.as_ref(), input).await?;
    tx.commit().await.map_err(StoreError::from)?;
    Ok((StatusCode::CREATED, Json(board)))
}

async fn cover(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path(id): Path<String>,
) -> Result<Json<db::Cover>> {
    let mut tx = client.read(&app).await?;
    Ok(Json(db::cover(&mut tx, client.0.as_ref(), &id).await?))
}

async fn snapshot(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Board>> {
    let mut tx = client.read(&app).await?;
    let mut snapshot = db::snapshot(&mut tx, client.0.as_ref(), &id).await?;
    if let Some(role) = client.1 {
        snapshot.role = role;
    }
    board_response(&app, &client, &mut tx, &headers, snapshot).await
}

fn discussion_identity(
    app: &BoardServer,
    client: &BoardClient,
    id: &str,
    headers: &HeaderMap,
) -> (Option<String>, bool) {
    if let Mode::Local(owner) = &app.mode
        && client.1.is_none()
        && (super::authorized(headers, owner)
            || super::can_write(owner, &format!("board-author/{id}"), headers))
    {
        return (Some("local-owner".to_string()), true);
    }
    let key = headers.get("x-scena-author").and_then(|h| h.to_str().ok());
    (
        db::discussions::identity(id, client.0.as_ref(), key),
        matches!(app.mode, Mode::Trusted(_)),
    )
}

async fn board_response(
    app: &BoardServer,
    client: &BoardClient,
    tx: &mut Tx,
    headers: &HeaderMap,
    mut snapshot: db::Snapshot,
) -> Result<Json<Board>> {
    if client.1.is_some() {
        snapshot.summary.can_delete = false;
    }
    let id = &snapshot.summary.id;
    let (author, manager) = discussion_identity(app, client, id, headers);
    let discussion_access = if snapshot.role == ArtifactRole::Viewer {
        HashMap::new()
    } else {
        db::discussions::permissions(
            tx,
            id,
            &snapshot.objects,
            author.as_deref(),
            manager || snapshot.manage_access,
        )
        .await?
    };
    let presence = app
        .visible_presence(tx, id, client.0.as_ref(), Some(&snapshot.objects))
        .await?;
    Ok(Json(Board {
        snapshot,
        discussion_access,
        local_author: (matches!(app.mode, Mode::Local(_)) && client.1.is_none()).then_some(manager),
        presence,
    }))
}

async fn mutate(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(mut input): Json<db::Mutation>,
) -> Result<Json<Board>> {
    let mut tx = client.write(&app).await?;
    input.agent_allowed = match &app.mode {
        Mode::Authenticated(_) => client
            .0
            .as_ref()
            .is_some_and(|p| matches!(p.kind, CredentialKind::Cli)),
        Mode::Local(owner) => client.1.is_none() && super::authorized(&headers, owner),
        Mode::Trusted(_) => true,
    };
    (input.browser_author, input.local_management) =
        discussion_identity(&app, &client, &id, &headers);
    let version = input.version;
    let snapshot = db::mutate(&mut tx, client.0.as_ref(), &id, input, client.1).await?;
    let changed = snapshot.summary.version != version;
    let sharing_changed = snapshot.sharing_changed;
    let response = board_response(&app, &client, &mut tx, &headers, snapshot).await?;
    tx.commit().await.map_err(StoreError::from)?;
    if changed {
        app.notify(&id);
    }
    if sharing_changed {
        app.presence.notify_access();
    }
    Ok(response)
}

fn require_management_authority(
    app: &BoardServer,
    client: &BoardClient,
    headers: &HeaderMap,
    resource: db::deletion::Resource,
    id: &str,
) -> Result<()> {
    if client.1.is_some() {
        return Err(StoreError::Forbidden.into());
    }
    let origin = match &app.mode {
        Mode::Local(owner) => {
            let scope = match resource {
                db::deletion::Resource::Review => None,
                db::deletion::Resource::Board => Some(format!("board-author/{id}")),
            };
            return if super::home::can_manage(owner, headers, scope.as_deref()) {
                Ok(())
            } else {
                Err(StoreError::Forbidden.into())
            };
        }
        Mode::Trusted(host) => Some(host.app_origin.clone()),
        Mode::Authenticated(_) => None,
    };
    if let Some(origin) = origin {
        let mut origins = headers.get_all(axum::http::header::ORIGIN).iter();
        if !origins
            .next()
            .is_some_and(|value| value.as_bytes() == origin.as_bytes())
            || origins.next().is_some()
        {
            return Err(StoreError::Forbidden.into());
        }
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Rename {
    title: String,
}

async fn rename_board(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(input): Json<Rename>,
) -> Result<StatusCode> {
    rename(
        &app,
        client,
        &headers,
        db::deletion::Resource::Board,
        &id,
        input,
    )
    .await
}

async fn rename_review(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(input): Json<Rename>,
) -> Result<StatusCode> {
    rename(
        &app,
        client,
        &headers,
        db::deletion::Resource::Review,
        &id,
        input,
    )
    .await
}

async fn rename(
    app: &BoardServer,
    client: BoardClient,
    headers: &HeaderMap,
    resource: db::deletion::Resource,
    id: &str,
    input: Rename,
) -> Result<StatusCode> {
    use db::deletion::Resource;
    require_management_authority(app, &client, headers, resource, id)?;
    let mut tx = client.write(app).await?;
    db::rename(
        &mut tx,
        client.0.as_ref(),
        resource,
        id,
        &input.title,
        matches!(app.mode, Mode::Local(_)),
    )
    .await?;
    tx.commit().await.map_err(StoreError::from)?;
    match resource {
        Resource::Board => app.notify(id),
        Resource::Review => match &app.mode {
            Mode::Local(owner) => {
                let _ = owner.updates.send(id.to_owned());
            }
            Mode::Trusted(host) => host.notify_review(id),
            Mode::Authenticated(_) => {}
        },
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn delete_board(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Response {
    delete_resource(app, client, &headers, db::deletion::Resource::Board, id).await
}

async fn delete_review(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Response {
    delete_resource(app, client, &headers, db::deletion::Resource::Review, id).await
}

async fn delete_resource(
    app: Arc<BoardServer>,
    client: BoardClient,
    headers: &HeaderMap,
    resource: db::deletion::Resource,
    id: String,
) -> Response {
    if let Err(error) = require_management_authority(&app, &client, headers, resource, &id) {
        return error.into_response();
    }
    // Once authorized, complete the transaction and local cleanup even if the
    // HTTP request is cancelled while waiting for the database commit.
    match tokio::spawn(async move { delete_owned_resource(&app, client, resource, &id).await })
        .await
    {
        Ok(Ok(status)) => status.into_response(),
        Ok(Err(error)) => error.into_response(),
        Err(error) => {
            eprintln!("Resource deletion task: {error}");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}

async fn delete_owned_resource(
    app: &BoardServer,
    client: BoardClient,
    resource: db::deletion::Resource,
    id: &str,
) -> Result<StatusCode> {
    use db::deletion::Resource;
    let affected = if let (Mode::Local(owner), Resource::Review) = (&app.mode, resource) {
        owner.sources.delete_review(&owner.store, id).await?
    } else {
        let mut tx = client.write(app).await?;
        let affected = db::deletion::delete(&mut tx, client.0.as_ref(), resource, id).await?;
        tx.commit().await.map_err(StoreError::from)?;
        affected
    };
    for board in affected {
        app.notify(&board);
    }
    if client.0.is_some() {
        app.presence.notify_access();
    }
    match resource {
        Resource::Board => app.notify(id),
        Resource::Review => match &app.mode {
            Mode::Local(owner) => {
                let _ = owner.updates.send(id.to_owned());
                let _ = owner.submission_updates.send(id.to_owned());
            }
            Mode::Trusted(host) => host.notify_deleted_review(id),
            Mode::Authenticated(host) => {
                let _ = host.submission_updates.send(id.to_owned());
            }
        },
    }
    if let Mode::Local(owner) = &app.mode {
        let key = match resource {
            Resource::Board => format!("board:{id}"),
            Resource::Review => id.to_owned(),
        };
        if let Some(link) = owner.tailnet_links.lock().await.remove(&key) {
            link.retire();
        }
        if matches!(resource, Resource::Review) {
            owner.shares.stop_review(id).await;
        }
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn grant(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path(id): Path<String>,
    Json(input): Json<db::Grant>,
) -> Result<StatusCode> {
    let principal = client.0.as_ref().ok_or(StoreError::NotFound)?;
    let mut tx = client.write(&app).await?;
    db::update_grant(&mut tx, principal, &id, input).await?;
    tx.commit().await.map_err(StoreError::from)?;
    app.presence.notify_access();
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Clone, Default, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Presence {
    session: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    agent: Option<bool>,
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    can_receive: Option<bool>,
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    listening: Option<bool>,
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    agent_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    x: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    y: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    selection: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    camera: Option<Camera>,
    #[serde(skip_serializing_if = "Option::is_none")]
    activity: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    laser: Option<Laser>,
    #[serde(skip_serializing_if = "Option::is_none")]
    presentation: Option<SlidePlayback>,
    #[serde(skip_serializing_if = "Option::is_none")]
    controller: Option<Controller>,
    #[serde(skip_serializing_if = "Option::is_none")]
    presentation_request: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    hand_raised: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reaction: Option<Reaction>,
    #[serde(skip_serializing_if = "Option::is_none")]
    busy: Option<bool>,
    // Short operations (inspect, edit) can end while a larger request is still active.
    #[serde(skip_serializing)]
    request_active: Option<bool>,
    #[serde(skip_serializing)]
    request_id: Option<uuid::Uuid>,
    #[serde(default, skip_serializing)]
    leave: bool,
}

#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Camera {
    x: f64,
    y: f64,
    zoom: f64,
}

#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Laser {
    id: String,
    points: Vec<[f64; 3]>,
}

#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct SlidePlayback {
    frame: String,
    step: u16,
    #[serde(skip_serializing)]
    pair_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pair_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    admission: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    admitted: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    spotlight: Option<bool>,
}

#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Controller {
    id: String,
    target: String,
    #[serde(skip_serializing)]
    pair_key: String,
    action: ControllerAction,
}

#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum ControllerAction {
    Next,
    Back,
    Restart,
}

#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Reaction {
    id: String,
    kind: ReactionKind,
}

#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum ReactionKind {
    Applause,
    Hand,
    Like,
}

impl Presence {
    fn valid(&self) -> bool {
        db::identifier(&self.session)
            && self
                .name
                .as_ref()
                .is_none_or(|name| name.len() <= 160 && !name.chars().any(char::is_control))
            && self.x.is_none_or(db::coordinate)
            && self.y.is_none_or(db::coordinate)
            && self.selection.as_ref().is_none_or(|selection| {
                selection.len() <= db::MAX_OBJECTS && selection.iter().all(|id| db::identifier(id))
            })
            && self.camera.as_ref().is_none_or(|camera| {
                camera.x.is_finite()
                    && camera.x.abs() <= 100_000_000.0
                    && camera.y.is_finite()
                    && camera.y.abs() <= 100_000_000.0
                    && (0.00001..=100.0).contains(&camera.zoom)
            })
            && self.laser.as_ref().is_none_or(|laser| {
                db::identifier(&laser.id)
                    && !laser.points.is_empty()
                    && laser.points.len() <= 128
                    && laser
                        .points
                        .windows(2)
                        .all(|points| points[0][2] <= points[1][2])
                    && laser.points.last().unwrap()[2] - laser.points[0][2] <= 3000.0
                    && laser.points.iter().all(|point| {
                        db::coordinate(point[0])
                            && db::coordinate(point[1])
                            && (0.0..=9_000_000_000_000.0).contains(&point[2])
                    })
            })
            && self.presentation.as_ref().is_none_or(|slide| {
                db::identifier(&slide.frame)
                    && slide.step <= 512
                    && slide.admitted.as_ref().is_none_or(|ids| {
                        ids.len() <= MAX_SESSIONS_PER_BOARD
                            && ids.iter().all(|id| db::identifier(id))
                    })
                    && slide.pair_key.is_some() == slide.pair_id.is_some()
                    && slide.pair_id.as_ref().is_none_or(|id| db::identifier(id))
                    && slide
                        .pair_key
                        .as_ref()
                        .is_none_or(|key| uuid::Uuid::parse_str(key).is_ok())
            })
            && self
                .presentation_request
                .as_ref()
                .is_none_or(|id| db::identifier(id))
            && self.controller.as_ref().is_none_or(|controller| {
                db::identifier(&controller.id)
                    && db::identifier(&controller.target)
                    && uuid::Uuid::parse_str(&controller.pair_key).is_ok()
            })
            && self
                .reaction
                .as_ref()
                .is_none_or(|reaction| db::identifier(&reaction.id))
            && self.activity.as_ref().is_none_or(|activity| {
                activity.len() <= 120 && !activity.chars().any(char::is_control)
            })
    }

    fn update(&mut self, value: Self) {
        // Browsers announce complete state, including a missing cursor
        // after pointerleave. CLI operations update one field at a time.
        if value.agent != Some(true) && value.camera.is_some() {
            *self = value;
            return;
        }
        self.name = value.name.or(self.name.take());
        self.agent_label = value.agent_label.or(self.agent_label.take());
        self.agent = value.agent.or(self.agent);
        self.x = value.x.or(self.x);
        self.y = value.y.or(self.y);
        self.selection = value.selection.or(self.selection.take());
        self.camera = value.camera.or(self.camera.take());
        self.activity = value.activity.or(self.activity.take());
        if value.request_active.is_some() {
            self.request_id = value.request_id;
            self.request_active = value.request_active;
        }
        self.busy = if self.request_active == Some(true) {
            Some(true)
        } else {
            value.busy.or(self.busy)
        };
    }
}

#[derive(Clone)]
struct Connection {
    principal: Option<Principal>,
    local_owner: bool,
    participant: Presence,
    activity_at: Instant,
    updated: Instant,
    listener_updated: Option<Instant>,
}

impl Connection {
    fn listening(&self) -> bool {
        self.can_receive()
            && self
                .listener_updated
                .is_some_and(|updated| updated.elapsed() < PRESENCE_TTL)
    }

    fn can_receive(&self) -> bool {
        self.updated.elapsed() < PRESENCE_TTL
            && self.participant.agent == Some(true)
            && uuid::Uuid::parse_str(&self.participant.session)
                .is_ok_and(|id| id.to_string() == self.participant.session)
            && (self.local_owner
                || self
                    .principal
                    .as_ref()
                    .is_some_and(|p| p.kind == CredentialKind::Cli))
    }
}

impl BoardServer {
    fn update_presence(
        &self,
        board: String,
        principal: Option<Principal>,
        local_owner: bool,
        listening: bool,
        update: Presence,
    ) -> Result<bool> {
        self.presence.expire();
        let mut rooms = self.presence.rooms.lock().expect("board presence lock");
        let timestamp = Instant::now();
        let at_capacity = rooms.values().map(HashMap::len).sum::<usize>() >= MAX_ACTIVE_SESSIONS;
        if update.leave && !rooms.contains_key(&board) {
            return Ok(false);
        }
        if at_capacity
            && !rooms
                .get(&board)
                .is_some_and(|room| room.contains_key(&update.session))
        {
            return Err(StoreError::RateLimited.into());
        }
        let room = rooms.entry(board).or_default();
        if let Some(controller) = &update.controller {
            let paired = room.get(&controller.target).is_some_and(|host| {
                host.updated.elapsed() < PRESENCE_TTL
                    && host
                        .participant
                        .presentation
                        .as_ref()
                        .and_then(|slide| slide.pair_key.as_ref())
                        == Some(&controller.pair_key)
            });
            if !paired || controller.target == update.session {
                return Err(StoreError::Forbidden.into());
            }
        }
        if let Some(connection) = room.get_mut(&update.session) {
            let credential =
                |principal: &Option<Principal>| principal.as_ref().map(|p| p.credential_id.clone());
            if credential(&connection.principal) != credential(&principal)
                || connection.local_owner != local_owner
            {
                return Err(StoreError::Forbidden.into());
            }
            if update.leave {
                room.remove(&update.session);
                return Ok(true);
            } else {
                let previous = connection.participant.clone();
                let started_listening = listening && connection.listener_updated.is_none();
                if listening {
                    connection.listener_updated = Some(timestamp);
                }
                if connection.activity_at.elapsed() > Duration::from_secs(45) {
                    connection.participant.request_active = None;
                    connection.participant.busy = None;
                    connection.participant.activity = None;
                }
                // A retried completion for a previous request must not clear newer work.
                if update.request_active == Some(false)
                    && connection.participant.request_active == Some(true)
                    && connection.participant.request_id != update.request_id
                {
                    return Ok(false);
                }
                if update.activity.is_some() {
                    connection.activity_at = timestamp;
                }
                connection.participant.update(update);
                connection.updated = timestamp;
                return Ok(started_listening || previous != connection.participant);
            }
        } else if !update.leave {
            if room.len() >= MAX_SESSIONS_PER_BOARD {
                return Err(StoreError::RateLimited.into());
            }
            room.insert(
                update.session.clone(),
                Connection {
                    principal,
                    local_owner,
                    participant: update,
                    activity_at: timestamp,
                    updated: timestamp,
                    listener_updated: listening.then_some(timestamp),
                },
            );
            return Ok(true);
        }
        Ok(false)
    }

    async fn visible_presence(
        &self,
        conn: &mut sqlx::AnyConnection,
        board: &str,
        principal: Option<&Principal>,
        objects: Option<&[db::Object]>,
    ) -> Result<Vec<Presence>> {
        let connections: Vec<_> = self
            .presence
            .rooms
            .lock()
            .expect("board presence lock")
            .get(board)
            .into_iter()
            .flat_map(HashMap::values)
            .filter(|entry| entry.updated.elapsed() < PRESENCE_TTL)
            .cloned()
            .collect();
        let mut presence = Vec::new();
        for mut entry in connections {
            if entry.principal.is_some() {
                match db::authorize(conn, entry.principal.as_ref(), board).await {
                    Ok(access) => {
                        if access.role != ArtifactRole::Editor {
                            entry.participant.presentation = None;
                        }
                    }
                    Err(
                        StoreError::NotFound | StoreError::Forbidden | StoreError::Unauthorized,
                    ) => continue,
                    Err(error) => return Err(error.into()),
                }
            }
            // A heartbeat is not evidence that the agent is still doing work.
            if entry.participant.agent == Some(true)
                && entry.activity_at.elapsed() > Duration::from_secs(45)
            {
                entry.participant.busy = None;
                entry.participant.activity = None;
            }
            if entry.updated.elapsed() > Duration::from_secs(4) {
                entry.participant.laser = None;
                entry.participant.reaction = None;
                entry.participant.controller = None;
            }
            entry.participant.can_receive = entry.can_receive().then_some(true);
            entry.participant.listening = entry.listening().then_some(true);
            presence.push(entry.participant);
        }
        if presence.iter().any(|person| {
            person.presentation.is_some()
                || person.selection.as_ref().is_some_and(|ids| !ids.is_empty())
        }) {
            let visible: HashSet<_> = match objects {
                Some(objects) => objects.iter().map(|object| object.id.clone()).collect(),
                None => db::visible_object_ids(conn, principal, board).await?,
            };
            for person in &mut presence {
                if person
                    .presentation
                    .as_ref()
                    .is_some_and(|slide| !visible.contains(&slide.frame))
                {
                    person.presentation = None;
                }
                if let Some(selection) = &mut person.selection {
                    selection.retain(|id| visible.contains(id));
                }
            }
        }
        let paired: HashMap<_, _> = presence
            .iter()
            .filter_map(|person| {
                let key = person.presentation.as_ref()?.pair_key.as_ref()?;
                Some((person.session.clone(), key.clone()))
            })
            .collect();
        let presenters: HashSet<_> = presence
            .iter()
            .filter(|person| person.presentation.is_some())
            .map(|person| person.session.clone())
            .collect();
        for person in &mut presence {
            if person
                .presentation_request
                .as_ref()
                .is_some_and(|id| !presenters.contains(id))
            {
                person.presentation_request = None;
            }
            if person
                .controller
                .as_ref()
                .is_some_and(|command| paired.get(&command.target) != Some(&command.pair_key))
            {
                person.controller = None;
            }
        }
        presence.sort_unstable_by(|left, right| left.session.cmp(&right.session));
        Ok(presence)
    }
}

async fn read_presence(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path(id): Path<String>,
) -> Result<Json<Vec<Presence>>> {
    let mut tx = client.read(&app).await?;
    db::authorize(&mut tx, client.0.as_ref(), &id).await?;
    Ok(Json(
        app.visible_presence(&mut tx, &id, client.0.as_ref(), None)
            .await?,
    ))
}

async fn presence(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(update): Json<Presence>,
) -> Result<StatusCode> {
    apply_presence(&app, client, id, &headers, update, false).await
}

async fn apply_presence(
    app: &BoardServer,
    client: BoardClient,
    id: String,
    headers: &HeaderMap,
    mut update: Presence,
    listening: bool,
) -> Result<StatusCode> {
    if !update.valid() {
        return Err(StoreError::Invalid.into());
    }
    let mut tx = client.read(app).await?;
    let access = db::authorize(&mut tx, client.0.as_ref(), &id).await?;
    if update.presentation.is_some() && client.1.unwrap_or(access.role) != ArtifactRole::Editor {
        return Err(StoreError::Forbidden.into());
    }
    if let Some(principal) = &client.0 {
        let name: String = sqlx::query_scalar("SELECT display_name FROM hosted_users WHERE id=$1")
            .bind(&principal.user_id)
            .fetch_one(&mut *tx)
            .await
            .map_err(StoreError::from)?;
        if principal.kind == CredentialKind::Cli {
            update.agent_label = update.name.take();
        }
        update.name = Some(name);
        update.agent = Some(principal.kind == CredentialKind::Cli);
    }
    let local_owner = match &app.mode {
        Mode::Local(owner) => client.1.is_none() && super::authorized(headers, owner),
        Mode::Trusted(_) => true,
        Mode::Authenticated(_) => false,
    };
    if app.update_presence(id.clone(), client.0, local_owner, listening, update)? {
        let _ = app.presence.updates.send(id);
    }
    Ok(StatusCode::OK)
}

struct Subscription {
    app: Arc<BoardServer>,
    client: BoardClient,
    id: String,
    access: db::BoardAccess,
    events: broadcast::Receiver<Signal>,
    presence: broadcast::Receiver<String>,
    shutdown: watch::Receiver<bool>,
    periodic: tokio::time::Interval,
    first: bool,
    ended: bool,
    _slot: super::hosted_access::StreamSlot,
}

async fn events(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path(id): Path<String>,
) -> Result<Response> {
    let events = app.presence.events.subscribe();
    let presence = app.presence.updates.subscribe();
    let shutdown = app.shutdown();
    let mut tx = client.read(&app).await?;
    let access = db::authorize(&mut tx, client.0.as_ref(), &id).await?;
    tx.commit().await.map_err(StoreError::from)?;
    let slot = match (&app.mode, &client.0) {
        (Mode::Authenticated(auth), Some(principal)) => {
            auth.streams.acquire(&principal.credential_id)?
        }
        _ => app.presence.slots.acquire(&id)?,
    };
    let delay = Duration::from_secs(3);
    let mut periodic = tokio::time::interval_at(tokio::time::Instant::now() + delay, delay);
    periodic.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let subscription = Subscription {
        app,
        client,
        id,
        access,
        events,
        presence,
        shutdown,
        periodic,
        first: true,
        ended: false,
        _slot: slot,
    };
    let stream = futures_util::stream::unfold(subscription, |mut sub| async move {
        let event = sub.next().await?;
        Some((Ok::<_, Infallible>(event), sub))
    });
    Ok((
        [("x-accel-buffering", "no")],
        Sse::new(stream).keep_alive(KeepAlive::default()),
    )
        .into_response())
}

impl Subscription {
    async fn next(&mut self) -> Option<Event> {
        if self.ended || *self.shutdown.borrow() {
            return None;
        }
        let refresh = || Event::default().data("refresh");
        if std::mem::take(&mut self.first) {
            return Some(refresh());
        }
        loop {
            let invalidate = tokio::select! {
                _ = self.shutdown.changed() => return None,
                _ = self.periodic.tick() => {
                    self.app.presence.expire();
                    false
                }
                presence = self.presence.recv() => match presence {
                    Ok(id) if id != self.id => continue,
                    Err(broadcast::error::RecvError::Closed) => return None,
                    _ => return Some(Event::default().event("presence").data("refresh")),
                },
                message = self.events.recv() => match message {
                    Ok(Signal::Changed(id)) if id == self.id => return Some(refresh()),
                    Ok(Signal::Changed(_)) => continue,
                    Ok(Signal::Access) | Err(broadcast::error::RecvError::Lagged(_)) => true,
                    Err(broadcast::error::RecvError::Closed) => return None,
                },
            };
            if self.client.0.is_none() {
                if invalidate {
                    return Some(refresh());
                }
                continue;
            }
            let mut tx = self.client.read(&self.app).await.ok()?;
            match db::authorize(&mut tx, self.client.0.as_ref(), &self.id).await {
                Ok(access) if invalidate || access != self.access => {
                    self.access = access;
                    return Some(refresh().event("access"));
                }
                Ok(_) => continue,
                Err(StoreError::NotFound | StoreError::Forbidden | StoreError::Unauthorized) => {
                    self.ended = true;
                    return Some(Event::default().event("revoked").data("refresh"));
                }
                Err(_) => return None,
            }
        }
    }
}

#[cfg(test)]
mod deletion_tests {
    use super::*;
    use crate::{owner::Owner, sources::Sources};

    #[tokio::test]
    async fn cancelling_delete_request_does_not_cancel_local_cleanup() {
        let temp = tempfile::tempdir().unwrap();
        let directory = temp.path().join("profile");
        let store = Store::open_directory(&directory).await.unwrap();
        let source = temp.path().join("test.html");
        std::fs::write(&source, "<p>Original</p>").unwrap();
        let (updates, _) = broadcast::channel(4);
        let (sources, _) = Sources::new(updates.clone());
        let (review, _) = sources.register(&store, source.clone()).await.unwrap();
        let owner = Arc::new(super::super::Service {
            preferences: Default::default(),
            transfer_lock: Default::default(),
            directory,
            owner: Owner {
                port: 12345,
                token: "test-owner".into(),
            },
            store,
            sources,
            updates,
            submission_updates: broadcast::channel(4).0,
            observe: broadcast::channel(4).0,
            observations: broadcast::channel(4).0,
            shutdown: watch::channel(false).0,
            tailnet_links: Default::default(),
            shares: Default::default(),
            board_presence: Default::default(),
            notifications: super::super::notifications::Notifications::new().0,
        });
        let app = board_server(Mode::Local(owner.clone()));
        let mut notifications = owner.updates.subscribe();
        let tx = owner.store.access_tx().await.unwrap();
        let mut headers = HeaderMap::new();
        headers.insert(
            axum::http::header::ORIGIN,
            owner.owner.origin().parse().unwrap(),
        );
        headers.insert(
            axum::http::header::AUTHORIZATION,
            format!("Bearer {}", owner.owner.review_authority("home"))
                .parse()
                .unwrap(),
        );
        let mut response = Box::pin(delete_resource(
            app,
            BoardClient(None, None),
            &headers,
            db::deletion::Resource::Review,
            review.clone(),
        ));
        // Block the deletion transaction, poll the request until its owned task
        // is waiting, and discard the response future before releasing storage.
        assert!(
            tokio::time::timeout(Duration::from_millis(50), &mut response)
                .await
                .is_err()
        );
        drop(response);
        tx.commit().await.unwrap();
        assert_eq!(
            tokio::time::timeout(Duration::from_secs(3), notifications.recv())
                .await
                .unwrap()
                .unwrap(),
            review
        );
        assert!(
            owner
                .sources
                .reconcile(&owner.store, &review, true)
                .await
                .unwrap()
                .is_none()
        );
        assert!(matches!(
            owner.store.preview_revision(&review).await,
            Err(StoreError::NotFound)
        ));
        assert!(source.is_file());
    }
}

#[cfg(test)]
mod presence_tests {
    use super::Presence;
    use serde_json::{Value, json};

    #[test]
    fn paired_devices_publish_only_the_fields_read_by_canvas_clients() {
        let contract: Value =
            serde_json::from_str(include_str!("../../tests/fixtures/presence-contract.json"))
                .unwrap();
        for (role, field) in [("presenter", "presentation"), ("remote", "controller")] {
            let mut incoming = contract[role].clone();
            incoming[field]["pair_key"] = json!("19ad1380-d950-4c15-ad34-e48d435f78fe");
            let presence: Presence = serde_json::from_value(incoming).unwrap();
            assert!(presence.valid());
            assert_eq!(serde_json::to_value(presence).unwrap(), contract[role]);
        }
        for invalid in contract["invalid"].as_array().unwrap() {
            assert!(
                !serde_json::from_value::<Presence>(invalid.clone()).is_ok_and(|p| p.valid()),
                "{invalid}"
            );
        }
    }

    #[test]
    fn laser_samples_must_be_ordered_and_span_at_most_three_seconds() {
        for (times, valid) in [
            ([1, 2, 3001], true),
            ([1, 2, 3002], false),
            ([1, 3, 2], false),
        ] {
            let presence: Presence = serde_json::from_value(json!({
                "session":"speaker", "laser":{"id":"stroke","points":times.map(|t| [1,2,t])}
            }))
            .unwrap();
            assert_eq!(presence.valid(), valid, "{times:?}");
        }
    }

    #[test]
    fn finishing_a_short_operation_does_not_mark_an_active_agent_idle() {
        let mut agent = Presence {
            session: "agent".into(),
            agent: Some(true),
            ..Default::default()
        };
        for (active, busy) in [(Some(true), true), (None, true), (Some(false), false)] {
            agent.update(Presence {
                session: "agent".into(),
                request_active: active,
                busy: Some(false),
                ..Default::default()
            });
            assert_eq!(
                serde_json::to_value(&agent).unwrap(),
                json!({"session":"agent","agent":true,"busy":busy})
            );
        }
    }
}
