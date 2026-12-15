use super::*;
use crate::store::boards::requests as queue;
use axum::http::header;
use axum::{extract::Query, routing::post};
use uuid::Uuid;

pub(super) fn receiver_routes() -> Router<Arc<BoardServer>> {
    Router::new()
        .route("/api/boards/{id}/requests", get(list))
        .route("/api/boards/{id}/requests/watch", get(watch_request))
        .route("/api/boards/{id}/requests/listener", post(listener))
        .route("/api/boards/{id}/requests/{request}", get(show))
        .route(
            "/api/boards/{id}/requests/{request}/images/{digest}",
            get(super::images::requested),
        )
        .route("/api/boards/{id}/requests/{request}/pending", get(pending))
        .route("/api/boards/{id}/requests/{request}/ack", post(acknowledge))
        .route(
            "/api/boards/{id}/requests/{request}/progress",
            post(progress),
        )
}

fn recipient(app: &BoardServer, board: &str, session: Uuid) -> Option<Connection> {
    app.presence
        .rooms
        .lock()
        .expect("board presence lock")
        .get(board)?
        .get(&session.to_string())
        .filter(|entry| entry.can_receive())
        .cloned()
}

// A loopback reader can arrange the board. Sending work to a running
// conversation or reading the receipts requires the private board launcher.
fn authorize_inbox(
    app: &BoardServer,
    client: &BoardClient,
    board: Uuid,
    headers: &HeaderMap,
) -> Result<()> {
    if let Mode::Local(owner) = &app.mode
        && client.1.is_none()
        && !super::super::authorized(headers, owner)
        && !super::super::can_write(owner, &format!("board-author/{board}"), headers)
    {
        return Err(StoreError::Forbidden.into());
    }
    Ok(())
}

pub(super) async fn context(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path(board): Path<Uuid>,
    headers: HeaderMap,
    Json(input): Json<queue::ContextInput>,
) -> Result<Response> {
    authorize_inbox(&app, &client, board, &headers)?;
    let board = board.to_string();
    let mut tx = client.read(&app).await?;
    let sender = client.0.as_ref();
    queue::authorize_send(&mut tx, sender, &board, client.1).await?;
    match queue::context(&mut tx, sender, &board, input).await {
        Ok(context) => Ok(([(header::CACHE_CONTROL, "no-store")], Json(context)).into_response()),
        Err(error) => send_error(error),
    }
}

pub(super) async fn send(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path(board): Path<Uuid>,
    headers: HeaderMap,
    Json(input): Json<queue::Input>,
) -> Result<Response> {
    authorize_inbox(&app, &client, board, &headers)?;
    let board = board.to_string();
    let mut tx = client.write(&app).await?;
    let sender = client.0.as_ref();
    queue::authorize_send(&mut tx, sender, &board, client.1).await?;
    let shared = client.1.is_some();
    if let Some(receipt) = queue::retry(&mut tx, sender, shared, &board, &input).await? {
        return Ok((StatusCode::ACCEPTED, Json(receipt)).into_response());
    }
    let target = if let Some(session) = input.agent_session {
        let Some(target) = recipient(&app, &board, session) else {
            return Ok((
                StatusCode::CONFLICT,
                "The selected agent session is no longer available.",
            )
                .into_response());
        };
        Some(target)
    } else {
        None
    };
    let recipient = match &target {
        Some(target) => {
            db::authorize(&mut tx, target.principal.as_ref(), &board).await?;
            target.principal.as_ref()
        }
        None => sender,
    };
    let receipt = match queue::send(&mut tx, sender, shared, recipient, &board, input).await {
        Ok(receipt) => receipt,
        Err(error) => return send_error(error),
    };
    if let Some(agent) = target.map(|target| target.participant) {
        let name = [agent.agent_label, agent.name]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join(" · ");
        if !name.is_empty() {
            queue::save_agent_name(&mut tx, &board, &receipt.id, &name).await?;
        }
    }
    tx.commit().await.map_err(StoreError::from)?;
    app.notify(&board);
    Ok((StatusCode::ACCEPTED, Json(receipt)).into_response())
}

fn send_error(error: queue::SendError) -> Result<Response> {
    let (status, message) = match error {
        queue::SendError::Store(error) => return Err(error.into()),
        queue::SendError::Full => (
            StatusCode::TOO_MANY_REQUESTS,
            "This board already has 64 pending requests.",
        ),
        queue::SendError::ContextTooLarge => (
            StatusCode::PAYLOAD_TOO_LARGE,
            "Select a smaller area or fewer objects.",
        ),
    };
    Ok((status, message).into_response())
}

#[derive(Serialize)]
struct List {
    schema_version: u8,
    requests: Vec<queue::Receipt>,
}

async fn list(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path(board): Path<Uuid>,
    headers: HeaderMap,
) -> Result<Json<List>> {
    authorize_inbox(&app, &client, board, &headers)?;
    let mut tx = client.read(&app).await?;
    Ok(Json(List {
        schema_version: 1,
        requests: queue::list(&mut tx, client.0.as_ref(), &board.to_string()).await?,
    }))
}

pub(super) fn authorize_consumer(
    app: &BoardServer,
    client: &BoardClient,
    headers: &HeaderMap,
) -> Result<()> {
    let can_consume = match &app.mode {
        Mode::Local(owner) => client.1.is_none() && super::super::authorized(headers, owner),
        Mode::Trusted(_) => true,
        Mode::Authenticated(_) => client
            .0
            .as_ref()
            .is_some_and(|p| p.kind == CredentialKind::Cli),
    };
    if !can_consume {
        return Err(StoreError::Forbidden.into());
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Listener {
    session: Uuid,
    #[serde(default)]
    leave: bool,
}

async fn listener(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path(board): Path<Uuid>,
    headers: HeaderMap,
    Json(input): Json<Listener>,
) -> Result<StatusCode> {
    // Automatic dispatch runs only on the local owner machine.
    if !matches!(app.mode, Mode::Local(_)) {
        return Err(StoreError::Forbidden.into());
    }
    authorize_consumer(&app, &client, &headers)?;
    let presence = Presence {
        session: input.session.to_string(),
        agent: Some(true),
        leave: input.leave,
        ..Presence::default()
    };
    apply_presence(&app, client, board.to_string(), &headers, presence, true).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Watch {
    agent_session: Option<Uuid>,
    waiting_for_ack: Option<Uuid>,
    #[serde(default)]
    include_default: bool,
}

async fn watch_request(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path(board): Path<Uuid>,
    Query(input): Query<Watch>,
    headers: HeaderMap,
) -> Result<Response> {
    authorize_consumer(&app, &client, &headers)?;
    let board = board.to_string();
    let _slot = match (&app.mode, &client.0) {
        (Mode::Authenticated(auth), Some(principal)) => {
            auth.streams.acquire(&principal.credential_id)?
        }
        _ => app.presence.slots.acquire(&board)?,
    };
    // Subscribe first so an enqueue cannot slip between the lookup and wait.
    let mut events = app.presence.events.subscribe();
    let mut shutdown = app.shutdown();
    if *shutdown.borrow_and_update() {
        return Ok(StatusCode::SERVICE_UNAVAILABLE.into_response());
    }
    let waiting = input.waiting_for_ack.map(|id| id.to_string());
    let wait = async {
        loop {
            let mut tx = client.read(&app).await?;
            let item = queue::next(
                &mut tx,
                client.0.as_ref(),
                &board,
                input.agent_session,
                input.include_default,
            )
            .await?;
            tx.commit().await.map_err(StoreError::from)?;
            if let Some(item) = item
                && waiting.as_ref() != Some(&item.id)
            {
                return Ok::<_, BoardError>(Some(item));
            }
            loop {
                match events.recv().await {
                    Ok(Signal::Changed(id)) if id != board => continue,
                    Err(broadcast::error::RecvError::Closed) => return Ok(None),
                    _ => break,
                }
            }
        }
    };
    tokio::select! {
        _ = shutdown.changed() => Ok(StatusCode::SERVICE_UNAVAILABLE.into_response()),
        result = tokio::time::timeout(Duration::from_secs(5), wait) => match result {
            Ok(Ok(Some(item))) => Ok(Json(item).into_response()),
            Ok(Err(error)) => Err(error),
            _ => Ok(StatusCode::NO_CONTENT.into_response()),
        }
    }
}

async fn show(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path((board, id)): Path<(Uuid, Uuid)>,
    headers: HeaderMap,
) -> Result<Json<queue::Details>> {
    authorize_consumer(&app, &client, &headers)?;
    let mut tx = client.read(&app).await?;
    Ok(Json(
        queue::show(
            &mut tx,
            client.0.as_ref(),
            &board.to_string(),
            &id.to_string(),
        )
        .await?,
    ))
}

async fn pending(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path((board, id)): Path<(Uuid, Uuid)>,
    headers: HeaderMap,
) -> Result<Json<bool>> {
    authorize_consumer(&app, &client, &headers)?;
    let mut tx = client.read(&app).await?;
    Ok(Json(
        queue::pending(
            &mut tx,
            client.0.as_ref(),
            &board.to_string(),
            &id.to_string(),
        )
        .await?,
    ))
}

async fn acknowledge(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path((board, id)): Path<(Uuid, Uuid)>,
    headers: HeaderMap,
) -> Result<StatusCode> {
    update_progress(
        app,
        client,
        board,
        id,
        headers,
        queue::Progress::Acknowledged,
    )
    .await
}

async fn progress(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path((board, id)): Path<(Uuid, Uuid)>,
    headers: HeaderMap,
    Json(progress): Json<queue::Progress>,
) -> Result<StatusCode> {
    update_progress(app, client, board, id, headers, progress).await
}

async fn update_progress(
    app: Arc<BoardServer>,
    client: BoardClient,
    board: Uuid,
    id: Uuid,
    headers: HeaderMap,
    progress: queue::Progress,
) -> Result<StatusCode> {
    authorize_consumer(&app, &client, &headers)?;
    let board = board.to_string();
    let mut tx = client.write(&app).await?;
    queue::update_progress(
        &mut tx,
        client.0.as_ref(),
        &board,
        &id.to_string(),
        progress,
    )
    .await?;
    tx.commit().await.map_err(StoreError::from)?;
    app.notify(&board);
    Ok(StatusCode::NO_CONTENT)
}
