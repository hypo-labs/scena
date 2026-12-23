use super::*;
use crate::store::Reply;
use crate::store::hosted_access::{ArtifactRole, Tx};

pub(super) fn routes() -> Router<App> {
    Router::new()
        .route("/api/boards/{board}/reviews/{id}/export", post(export))
        .route("/api/boards/{board}/reviews/{id}/threads", post(create))
        .route(
            "/api/boards/{board}/reviews/{id}/threads/{thread}/replies",
            post(reply),
        )
        .route(
            "/api/boards/{board}/reviews/{id}/threads/{thread}/attach",
            post(attach),
        )
        .route(
            "/api/boards/{board}/reviews/{id}/threads/{thread}/delete",
            post(delete_thread_content),
        )
        .route(
            "/api/boards/{board}/reviews/{id}/threads/{thread}/{action}",
            post(lifecycle),
        )
        .route(
            "/api/boards/{board}/reviews/{id}/observations/{request}",
            post(observed),
        )
        .layer(DefaultBodyLimit::max(128 * 1024))
        .layer(middleware::from_fn(check_origin))
}

async fn check_origin(req: Request, next: Next) -> Response {
    // The outer admission checks Host against the listener before this route.
    // A canvas browser may write only from its own origin.
    let headers = req.headers();
    let mut origins = headers.get_all(header::ORIGIN).iter();
    let origin = headers
        .get(header::HOST)
        .and_then(|host| host.to_str().ok())
        .map(|host| format!("http://{host}"));
    if req.method() != Method::POST
        || origin.is_none_or(|origin| origins.next().is_none_or(|value| value != origin.as_str()))
        || origins.next().is_some()
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    next.run(req).await
}

#[derive(Clone, Copy)]
struct Access(Option<Extension<boards::SharedRole>>);

impl Access {
    fn actor(
        self,
        name: Option<String>,
        headers: &HeaderMap,
        review: &str,
    ) -> Result<Actor, StoreError> {
        if self.0.is_some() {
            Ok(Actor::reviewer(name)?.with_browser_key(browser_author_key(headers), review))
        } else {
            Actor::author(name)
        }
    }

    async fn write(
        self,
        app: &Service,
        board: &str,
        review: &str,
        headers: &HeaderMap,
        edit: bool,
    ) -> Result<Tx, StoreError> {
        if self.0.is_none()
            && !can_write(app, review, headers)
            && !can_write(app, &format!("board-author/{board}"), headers)
            && !authorized(headers, app)
        {
            return Err(StoreError::Forbidden);
        }
        if self.0.is_some_and(|Extension(role)| {
            role.0 == ArtifactRole::Viewer || (edit && role.0 != ArtifactRole::Editor)
        }) {
            return Err(StoreError::Forbidden);
        }
        let mut tx = app.store.access_tx().await?;
        let placed = placed_artifact(&mut tx, board, review).await?;
        if !placed {
            return Err(StoreError::NotFound);
        }
        Ok(tx)
    }
}

pub(super) async fn placed_artifact(
    conn: &mut sqlx::AnyConnection,
    board: &str,
    review: &str,
) -> Result<bool, StoreError> {
    let placed = sqlx::query_scalar::<_, crate::store::backend::Flag>(
        "SELECT EXISTS(
             SELECT 1 FROM board_objects WHERE board_id=$1
             AND json_extract(object, '$.kind')='artifact'
             AND json_extract(object, '$.review')=$2
         )",
    )
    .bind(board)
    .bind(review)
    .fetch_one(conn)
    .await?;
    Ok(placed.0)
}

// Local author capabilities may export only a review placed on their board.
// Scoped peer credentials never open the original artifact source.
async fn export(
    State(app): State<App>,
    Path((board, id)): Path<(String, String)>,
    role: Option<Extension<boards::SharedRole>>,
    headers: HeaderMap,
) -> Result<Response, StoreError> {
    if role.is_some() {
        return Err(StoreError::Forbidden);
    }
    let mut tx = Access(role)
        .write(&app, &board, &id, &headers, false)
        .await?;
    let (title, html, digest, size) =
        crate::store::hosted_access::export(&mut tx, &id, None).await?;
    tx.commit().await?;
    let html =
        crate::store::decode_html(app.store.artifacts().resolve(&digest, html, size).await?)?;
    Ok(hosted::artifact_download(&title, html))
}

async fn create(
    State(app): State<App>,
    Path((board, id)): Path<(String, String)>,
    role: Option<Extension<boards::SharedRole>>,
    headers: HeaderMap,
    Json(mut input): Json<Attempt>,
) -> Result<Json<Thread>, StoreError> {
    let access = Access(role);
    let mut tx = access.write(&app, &board, &id, &headers, false).await?;
    let peer = role
        .map(|_| access.actor(input.name.clone(), &headers, &id))
        .transpose()?;
    // The canvas handoff has its own confirmation and queue.
    input.send_to_agent = false;
    let (thread, added) = Store::create_in(&mut tx, &id, input, peer).await?;
    tx.commit().await?;
    if added {
        app.notifications.comment(&app.store, &id, &thread).await;
    }
    let _ = app.updates.send(id);
    Ok(Json(thread))
}

async fn reply(
    State(app): State<App>,
    Path((board, id, thread)): Path<(String, String, String)>,
    role: Option<Extension<boards::SharedRole>>,
    headers: HeaderMap,
    Json(input): Json<ReplyAttempt>,
) -> Result<Json<Reply>, StoreError> {
    let access = Access(role);
    let mut tx = access.write(&app, &board, &id, &headers, false).await?;
    let actor = access.actor(input.name, &headers, &id)?;
    let (reply, changed) = Store::reply_in(
        &mut tx,
        &id,
        &thread,
        &input.attempt,
        &input.body,
        actor,
        false,
    )
    .await?;
    tx.commit().await?;
    if changed {
        app.notifications
            .reply(&app.store, &id, &thread, &reply)
            .await;
        let _ = app.updates.send(id);
    }
    Ok(Json(reply))
}

async fn attach(
    State(app): State<App>,
    Path((board, id, thread)): Path<(String, String, String)>,
    role: Option<Extension<boards::SharedRole>>,
    headers: HeaderMap,
    Json(input): Json<Attachment>,
) -> Result<Json<Thread>, StoreError> {
    let mut tx = Access(role)
        .write(&app, &board, &id, &headers, true)
        .await?;
    let thread = Store::attach_in(&mut tx, &id, &thread, input).await?;
    tx.commit().await?;
    let _ = app.updates.send(id);
    Ok(Json(thread))
}

pub(super) fn shared_deletion(
    role: boards::SharedRole,
    headers: &HeaderMap,
    review: &str,
) -> ThreadDeletion {
    if role.0 == ArtifactRole::Viewer {
        ThreadDeletion::default()
    } else {
        ThreadDeletion::browser(browser_author_key(headers), review, false)
    }
}

async fn delete_thread_content(
    State(app): State<App>,
    Path((board, id, thread)): Path<(String, String, String)>,
    role: Option<Extension<boards::SharedRole>>,
    headers: HeaderMap,
    Json(input): Json<DeleteThreadContent>,
) -> Result<StatusCode, StoreError> {
    let mut tx = Access(role)
        .write(&app, &board, &id, &headers, false)
        .await?;
    let access = role.map_or_else(ThreadDeletion::local_author, |Extension(role)| {
        shared_deletion(role, &headers, &id)
    });
    let changed = Store::delete_thread_content_in(&mut tx, &id, &thread, input, access).await?;
    tx.commit().await?;
    if changed {
        let _ = app.updates.send(id);
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn lifecycle(
    State(app): State<App>,
    Path((board, id, thread, action)): Path<(String, String, String, String)>,
    role: Option<Extension<boards::SharedRole>>,
    headers: HeaderMap,
    Json(input): Json<LifecycleInput>,
) -> Result<Json<LifecycleResult>, StoreError> {
    let state = match action.as_str() {
        "resolve" => "resolved",
        "reopen" => "open",
        _ => return Err(StoreError::NotFound),
    };
    let access = Access(role);
    let mut tx = access.write(&app, &board, &id, &headers, true).await?;
    let actor = access.actor(input.name, &headers, &id)?;
    let (thread, changed) =
        Store::lifecycle_in(&mut tx, &id, &thread, state, actor, input.if_status_version).await?;
    tx.commit().await?;
    if changed {
        let _ = app.updates.send(id);
    }
    Ok(Json(LifecycleResult { thread, changed }))
}

async fn observed(
    State(app): State<App>,
    Path((board, id, request)): Path<(String, String, String)>,
    role: Option<Extension<boards::SharedRole>>,
    headers: HeaderMap,
    Json(observation): Json<Observation>,
) -> Result<StatusCode, StoreError> {
    if role.is_some() {
        return Err(StoreError::Forbidden);
    }
    if Uuid::parse_str(&request).is_err() || observation.revision.len() != 64 {
        return Err(StoreError::Invalid);
    }
    let tx = Access(None)
        .write(&app, &board, &id, &headers, false)
        .await?;
    tx.commit().await?;
    let _ = app.observations.send((id, request, observation));
    Ok(StatusCode::NO_CONTENT)
}
