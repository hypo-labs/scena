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
        .route("/api/boards/{id}/requests/events", get(queue_events))
        .route("/api/boards/{id}/requests/{request}/delivery", post(claim))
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
    if shared && headers.contains_key("x-scena-author") {
        super::super::browser_author_key(&headers).ok_or(StoreError::Invalid)?;
    }
    let (browser_author, _) = discussion_identity(&app, &client, &board, &headers);
    let shared_author = if shared {
        browser_author.as_deref()
    } else {
        None
    };
    if let Some(receipt) =
        queue::retry(&mut tx, sender, shared, &board, &input, shared_author).await?
    {
        return Ok(match receipt {
            queue::Retry::Live(receipt) => (StatusCode::ACCEPTED, Json(receipt)).into_response(),
            queue::Retry::Pruned => {
                (StatusCode::GONE, "Discussion posted; receipt expired").into_response()
            }
        });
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
    let authority = queue::SendAuthority {
        shared_role: client.1,
        browser_author,
    };
    let receipt = match queue::send(&mut tx, sender, authority, recipient, &board, input).await {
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

pub(super) async fn mine(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path(board): Path<Uuid>,
    headers: HeaderMap,
) -> Result<Response> {
    let role = client.1.ok_or(StoreError::Forbidden)?;
    let key = super::super::browser_author_key(&headers).ok_or(StoreError::Forbidden)?;
    let board = board.to_string();
    let mut tx = client.read(&app).await?;
    queue::authorize_send(&mut tx, None, &board, Some(role)).await?;
    let author = db::discussions::identity(&board, None, Some(&key.to_string()))
        .ok_or(StoreError::Forbidden)?;
    let list = List {
        schema_version: 1,
        requests: queue::list_mine(&mut tx, &board, &author).await?,
    };
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(list)).into_response())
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
    if matches!(app.mode, Mode::Trusted(_)) {
        return Err(StoreError::Forbidden.into());
    }
    authorize_consumer(&app, &client, &headers)?;
    let board = board.to_string();
    if matches!(app.mode, Mode::Authenticated(_)) {
        require_listener_owner(&app, &client, &board, input.session, false)?;
    }
    let presence = Presence {
        session: input.session.to_string(),
        agent: Some(true),
        leave: input.leave,
        ..Presence::default()
    };
    apply_presence(&app, client, board, &headers, presence, true).await
}

fn require_listener_owner(
    app: &BoardServer,
    client: &BoardClient,
    board: &str,
    session: Uuid,
    listening: bool,
) -> Result<()> {
    let entry = recipient(app, board, session).ok_or(StoreError::NotFound)?;
    let credential = |p: &Option<Principal>| p.as_ref().map(|p| p.credential_id.clone());
    if credential(&entry.principal) != credential(&client.0) || (listening && !entry.listening()) {
        return Err(StoreError::NotFound.into());
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct QueueScope {
    agent_session: Uuid,
}

async fn queue_events(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path(board): Path<Uuid>,
    Query(scope): Query<QueueScope>,
    headers: HeaderMap,
) -> Result<Response> {
    authorize_consumer(&app, &client, &headers)?;
    let board = board.to_string();
    let events = app.presence.events.subscribe();
    let shutdown = app.shutdown();
    let session = scope.agent_session;
    let head = listener_head(&app, &client, &board, session).await?;
    let slot = queue_slot(&app, &client, &board)?;
    let mut periodic = tokio::time::interval(Duration::from_secs(3));
    periodic.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let subscription = QueueSubscription {
        app,
        client,
        board,
        session,
        head,
        events,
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
        [("x-accel-buffering", "no"), ("cache-control", "no-store")],
        Sse::new(stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(5))),
    )
        .into_response())
}

fn queue_slot(
    app: &BoardServer,
    client: &BoardClient,
    board: &str,
) -> Result<super::super::hosted_access::StreamSlot> {
    Ok(match (&app.mode, &client.0) {
        (Mode::Authenticated(auth), Some(principal)) => {
            auth.streams.acquire(&principal.credential_id)?
        }
        _ => app.presence.slots.acquire(board)?,
    })
}

async fn listener_head(
    app: &BoardServer,
    client: &BoardClient,
    board: &str,
    session: Uuid,
) -> Result<Option<String>> {
    require_listener_owner(app, client, board, session, true)?;
    let mut tx = client.read(app).await?;
    Ok(
        queue::next(&mut tx, client.0.as_ref(), board, Some(session), true)
            .await?
            .map(|item| item.id),
    )
}

struct QueueSubscription {
    app: Arc<BoardServer>,
    client: BoardClient,
    board: String,
    session: Uuid,
    head: Option<String>,
    events: broadcast::Receiver<Signal>,
    shutdown: watch::Receiver<bool>,
    periodic: tokio::time::Interval,
    first: bool,
    ended: bool,
    _slot: super::super::hosted_access::StreamSlot,
}

impl QueueSubscription {
    async fn next(&mut self) -> Option<Event> {
        if self.ended || *self.shutdown.borrow() {
            return None;
        }
        let refresh = || Event::default().event("queue").data("refresh");
        if std::mem::take(&mut self.first) {
            return Some(refresh());
        }
        loop {
            tokio::select! {
                _ = self.shutdown.changed() => return None,
                _ = self.periodic.tick() => (),
                result = self.events.recv() => match result {
                    Ok(Signal::Changed(board)) if board != self.board => continue,
                    Err(broadcast::error::RecvError::Closed) => return None,
                    _ => (),
                }
            }
            match listener_head(&self.app, &self.client, &self.board, self.session).await {
                Ok(head) if head != self.head => {
                    self.head = head;
                    return Some(refresh());
                }
                Ok(_) => (),
                Err(BoardError(
                    StoreError::NotFound | StoreError::Forbidden | StoreError::Unauthorized,
                )) => {
                    self.ended = true;
                    return Some(Event::default().event("revoked").data("refresh"));
                }
                Err(_) => return None,
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Claim {
    session: Uuid,
}

async fn claim(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path((board, id)): Path<(Uuid, Uuid)>,
    headers: HeaderMap,
    Json(input): Json<Claim>,
) -> Result<Json<queue::Delivery>> {
    authorize_consumer(&app, &client, &headers)?;
    let board = board.to_string();
    require_listener_owner(&app, &client, &board, input.session, true)?;
    let mut tx = client.write(&app).await?;
    let result = queue::claim_delivery(
        &mut tx,
        client.0.as_ref(),
        &board,
        &id.to_string(),
        input.session,
    )
    .await?;
    tx.commit().await.map_err(StoreError::from)?;
    if matches!(result, queue::Delivery::Paused) {
        app.notify(&board);
    }
    Ok(Json(result))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Watch {
    agent_session: Option<Uuid>,
    waiting_for_ack: Option<Uuid>,
    #[serde(default)]
    include_default: bool,
    #[serde(default = "wait_by_default")]
    wait: bool,
}

fn wait_by_default() -> bool {
    true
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
    let _slot = input
        .wait
        .then(|| queue_slot(&app, &client, &board))
        .transpose()?;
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
            if !input.wait {
                return Ok(None);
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
