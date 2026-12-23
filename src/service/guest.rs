use super::*;
use crate::quick_tunnel::{StartupEvent, valid_hostname};
use argon2::{
    Argon2,
    password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
};
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use std::{
    collections::VecDeque,
    io::Write,
    net::{IpAddr, SocketAddr},
    process::Stdio,
    sync::atomic::{AtomicBool, Ordering},
    time::Instant,
};
use subtle::ConstantTimeEq;
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::{Child, ChildStderr, Command},
    sync::{Semaphore, mpsc, oneshot},
    task::JoinHandle,
};

#[derive(Default)]
pub(super) struct Shares {
    tunnels: Mutex<HashMap<String, Tunnel>>,
    unlock: Mutex<()>,
}

impl Shares {
    pub(super) async fn stop_review(&self, review: &str) {
        if let Some(tunnel) = self.tunnels.lock().await.remove(review) {
            tunnel.stop().await;
        }
    }

    pub(super) async fn stop_all(&self) {
        for (_, tunnel) in self.tunnels.lock().await.drain() {
            tunnel.stop().await;
        }
    }
}

struct Tunnel {
    scope: Arc<Scope>,
    stop: oneshot::Sender<()>,
    task: JoinHandle<()>,
}

impl Tunnel {
    async fn stop(self) {
        let _ = self.stop.send(());
        let _ = self.task.await;
    }
}

struct Scope {
    host: String,
    origin: String,
    review: String,
    page: String,
    api: String,
    active: AtomicBool,
    requests: Semaphore,
    limits: Mutex<Limits>,
}

#[derive(Default)]
struct Limits {
    tickets: HashMap<[u8; 32], Ticket>,
    writes: Rate<String>,
    pins: Rate<String>,
    ips: Rate<IpAddr>,
    requests: Rate<IpAddr>,
}

impl Limits {
    fn check_pin_rate(&mut self, ip: IpAddr, invite: &str, now: Instant) -> Result<(), StatusCode> {
        if self.ips.allow(ip, Duration::from_secs(60), 12, now)
            && self
                .pins
                .allow(invite.to_owned(), Duration::from_secs(1), 1, now)
        {
            Ok(())
        } else {
            Err(StatusCode::TOO_MANY_REQUESTS)
        }
    }

    fn redeem(&mut self, token: &str, path: &str) -> Result<Ticket, StatusCode> {
        let ticket = self
            .tickets
            .remove(&digest(token))
            .ok_or(StatusCode::UNAUTHORIZED)?;
        if ticket.expires <= Instant::now() || ticket.path != path {
            return Err(StatusCode::FORBIDDEN);
        }
        Ok(ticket)
    }
}

struct Rate<K>(HashMap<K, (Instant, u32)>);

impl<K> Default for Rate<K> {
    fn default() -> Self {
        Self(HashMap::new())
    }
}

impl<K: Eq + std::hash::Hash> Rate<K> {
    fn allow(&mut self, key: K, duration: Duration, max: u32, now: Instant) -> bool {
        self.0.retain(|_, (until, _)| *until > now);
        if self.0.len() >= 1024 && !self.0.contains_key(&key) {
            return false;
        }
        let (_, count) = self.0.entry(key).or_insert((now + duration, 0));
        if *count >= max {
            return false;
        }
        *count += 1;
        true
    }
}

struct Ticket {
    invite: String,
    path: String,
    expires: Instant,
}

#[derive(Clone)]
pub(super) struct PreviewGranted;

#[derive(Clone)]
pub(super) struct GuestActor(pub Actor);

fn random<const N: usize>() -> Result<[u8; N]> {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).map_err(|_| anyhow::anyhow!("system random source unavailable"))?;
    Ok(bytes)
}

fn hex(bytes: [u8; 32]) -> String {
    format!("{:x}", sha2::digest::Output::<Sha256>::from(bytes))
}

fn digest(secret: &str) -> [u8; 32] {
    Sha256::digest(secret).into()
}

fn secret_matches(secret: &str, hash: &[u8]) -> bool {
    bool::from(digest(secret).as_slice().ct_eq(hash))
}

fn valid_secret(secret: &str, len: usize) -> bool {
    secret.len() == len && secret.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn unique_header(headers: &HeaderMap, name: header::HeaderName) -> Result<Option<&str>, ()> {
    let mut values = headers.get_all(name).iter();
    let value = values
        .next()
        .map(|value| value.to_str().map_err(|_| ()))
        .transpose()?;
    if values.next().is_some() {
        return Err(());
    }
    Ok(value)
}

fn status(code: StatusCode) -> Response {
    code.into_response()
}

fn internal(_: impl std::fmt::Display) -> Response {
    status(StatusCode::INTERNAL_SERVER_ERROR)
}

fn connecting_ip(headers: &HeaderMap) -> Option<IpAddr> {
    unique_header(headers, header::HeaderName::from_static("cf-connecting-ip"))
        .ok()
        .flatten()?
        .parse()
        .ok()
}

type AdmissionState = (App, Arc<Scope>);

async fn admission(
    State((app, scope)): State<AdmissionState>,
    req: Request,
    next: Next,
) -> Response {
    let response = tokio::time::timeout(Duration::from_secs(10), admit(&app, &scope, req, next))
        .await
        .unwrap_or_else(|_| status(StatusCode::REQUEST_TIMEOUT));
    // Apply these headers even when admission fails.
    if response.status() == StatusCode::INTERNAL_SERVER_ERROR {
        protect(status(StatusCode::INTERNAL_SERVER_ERROR))
    } else {
        protect(response)
    }
}

#[derive(Deserialize)]
struct TicketQuery {
    ticket: String,
    connect: Option<String>,
}

async fn admit(app: &App, scope: &Scope, mut req: Request, next: Next) -> Response {
    let Ok(_permit) = scope.requests.try_acquire() else {
        return status(StatusCode::TOO_MANY_REQUESTS);
    };
    if !scope.active.load(Ordering::Acquire) || *app.shutdown.borrow() {
        return status(StatusCode::SERVICE_UNAVAILABLE);
    }
    let headers = req.headers();
    let origin = unique_header(headers, header::ORIGIN);
    if unique_header(headers, header::HOST) != Ok(Some(scope.host.as_str()))
        || !matches!(origin, Ok(None)) && origin != Ok(Some(scope.origin.as_str()))
        || req.method() == Method::POST && origin != Ok(Some(scope.origin.as_str()))
    {
        return status(StatusCode::FORBIDDEN);
    }
    let authorization = match unique_header(headers, header::AUTHORIZATION) {
        Ok(None) => None,
        Ok(Some(value)) if value.starts_with("Invite ") => value.strip_prefix("Invite "),
        _ => return status(StatusCode::FORBIDDEN),
    };
    let path = req.uri().path();
    if req.method() == Method::GET && (path == scope.page || path.starts_with("/assets/")) {
        return next.run(req).await;
    }
    if let Some(ip) = connecting_ip(headers)
        && !scope.limits.lock().await.requests.allow(
            ip,
            Duration::from_secs(10),
            80,
            Instant::now(),
        )
    {
        return status(StatusCode::TOO_MANY_REQUESTS);
    }
    if req.method() == Method::GET && path.starts_with("/preview/") {
        if headers
            .get("sec-fetch-dest")
            .is_none_or(|value| value != "iframe")
            || headers
                .get("sec-fetch-site")
                .is_none_or(|value| value != "same-origin")
        {
            return status(StatusCode::FORBIDDEN);
        }
        let Ok(Query(query)) = Query::<TicketQuery>::try_from_uri(req.uri()) else {
            return status(StatusCode::UNAUTHORIZED);
        };
        let token = query.ticket;
        if !valid_secret(&token, 64) {
            return status(StatusCode::UNAUTHORIZED);
        }
        let key = match query.connect {
            Some(proof) => format!("{token}/{proof}"),
            None => token,
        };
        let ticket = match scope.limits.lock().await.redeem(&key, path) {
            Ok(ticket) => ticket,
            Err(code) => return status(code),
        };
        match app.store.invite(&scope.review, &ticket.invite).await {
            Ok(Some(_)) => (),
            Ok(None) => return status(StatusCode::UNAUTHORIZED),
            Err(error) => return internal(error),
        }
        match app.store.current_preview(&scope.review).await {
            Ok(current) if current == path => (),
            Ok(_) => return status(StatusCode::FORBIDDEN),
            Err(error) => return internal(error),
        }
        req.extensions_mut().insert(PreviewGranted);
        return next.run(req).await;
    }
    let suffix = if path == scope.api {
        ""
    } else {
        let Some(suffix) = path
            .strip_prefix(&scope.api)
            .filter(|suffix| suffix.starts_with('/'))
        else {
            return status(StatusCode::NOT_FOUND);
        };
        suffix
    };
    let Some(credential) = authorization else {
        return status(StatusCode::UNAUTHORIZED);
    };
    let Some((id, secret)) = credential.split_once('.') else {
        return status(StatusCode::UNAUTHORIZED);
    };
    if !valid_secret(id, 32) || !valid_secret(secret, 64) {
        return status(StatusCode::UNAUTHORIZED);
    }
    let invite = match app.store.invite(&scope.review, id).await {
        Ok(Some(invite)) => invite,
        Ok(None) => return status(StatusCode::UNAUTHORIZED),
        Err(error) => return internal(error),
    };
    let token = secret_matches(secret, &invite.token_hash);
    let session = invite
        .session_hash
        .as_deref()
        .is_some_and(|hash| secret_matches(secret, hash));
    if !token && !session {
        return status(StatusCode::UNAUTHORIZED);
    }
    if req.method() == Method::POST && suffix == "/unlock" {
        if !token {
            return status(StatusCode::UNAUTHORIZED);
        }
        let secret = secret.to_owned();
        return unlock(app, scope, req, invite, secret).await;
    }
    if invite.pin_hash.is_some() && !session {
        return status(StatusCode::PRECONDITION_REQUIRED);
    }
    if let Err(error) = app.store.invite_seen(id).await {
        return internal(error);
    }
    if req.method() == Method::POST {
        let mut limits = scope.limits.lock().await;
        if !limits
            .writes
            .allow(id.to_owned(), Duration::from_secs(10), 12, Instant::now())
        {
            return status(StatusCode::TOO_MANY_REQUESTS);
        }
        if suffix == "/tickets" {
            drop(limits);
            #[derive(Deserialize)]
            struct ConnectQuery {
                connect: Option<String>,
            }
            let Ok(Query(query)) = Query::<ConnectQuery>::try_from_uri(req.uri()) else {
                return status(StatusCode::BAD_REQUEST);
            };
            return ticket(app, scope, id, query.connect.as_deref()).await;
        }
    }
    let actor = match Actor::guest(invite.id, invite.label) {
        Ok(actor) => actor,
        Err(error) => return internal(error),
    };
    req.extensions_mut().insert(GuestActor(actor));
    next.run(req).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PinInput {
    pin: String,
}

async fn unlock(
    app: &App,
    scope: &Scope,
    mut req: Request,
    invite: crate::store::invites::Invite,
    token: String,
) -> Response {
    let Some(pin_hash) = invite.pin_hash else {
        return status(StatusCode::BAD_REQUEST);
    };
    let Some(ip) = connecting_ip(req.headers()) else {
        return status(StatusCode::FORBIDDEN);
    };
    let body = std::mem::take(req.body_mut());
    let input = match axum::body::to_bytes(body, 128)
        .await
        .ok()
        .and_then(|body| serde_json::from_slice::<PinInput>(&body).ok())
    {
        Some(input)
            if input.pin.len() == 6 && input.pin.bytes().all(|byte| byte.is_ascii_digit()) =>
        {
            input
        }
        _ => return status(StatusCode::BAD_REQUEST),
    };
    let Ok(_guard) = app.shares.unlock.try_lock() else {
        return status(StatusCode::TOO_MANY_REQUESTS);
    };
    {
        let mut limits = scope.limits.lock().await;
        if let Err(code) = limits.check_pin_rate(ip, &invite.id, Instant::now()) {
            return status(code);
        }
    }
    let valid = tokio::task::spawn_blocking(move || {
        PasswordHash::new(&pin_hash).is_ok_and(|hash| {
            Argon2::default()
                .verify_password(input.pin.as_bytes(), &hash)
                .is_ok()
        })
    })
    .await;
    let valid = match valid {
        Ok(valid) => valid,
        Err(error) => return internal(error),
    };
    // An invite always produces the same session within one owner lifetime.
    // This lets a second tab unlock without invalidating the first.
    let mut mac = Hmac::<Sha256>::new_from_slice(app.owner.token.as_bytes()).unwrap();
    mac.update(b"scena-guest-session/");
    mac.update(invite.id.as_bytes());
    mac.update(token.as_bytes());
    let secret = hex(mac.finalize().into_bytes().into());
    let hash = valid.then(|| digest(&secret));
    match app
        .store
        .pin_result(&invite.id, hash.as_ref().map(|bytes| bytes.as_slice()))
        .await
    {
        Ok(true) if valid => {
            Json(serde_json::json!({"session": format!("{}.{secret}", invite.id)})).into_response()
        }
        Ok(_) => status(StatusCode::UNAUTHORIZED),
        Err(error) => internal(error),
    }
}

async fn ticket(app: &App, scope: &Scope, id: &str, connect: Option<&str>) -> Response {
    let path = match app.store.current_preview(&scope.review).await {
        Ok(path) => path,
        Err(error) => return internal(error),
    };
    let secret = match random() {
        Ok(bytes) => hex(bytes),
        Err(error) => return internal(error),
    };
    let (key, suffix) = if let Some(proof) = connect {
        let (artifact, revision) = match app.store.preview_revision(&scope.review).await {
            Ok(value) => value,
            Err(error) => return internal(error),
        };
        match app.store.connection_grant(&artifact, &revision).await {
            Ok(Some(grant)) if grant.proof(&app.owner.token, &artifact, &revision) == proof => (),
            Ok(_) => return status(StatusCode::FORBIDDEN),
            Err(error) => return internal(error),
        }
        (format!("{secret}/{proof}"), format!("&connect={proof}"))
    } else {
        (secret.clone(), String::new())
    };
    let mut limits = scope.limits.lock().await;
    limits
        .tickets
        .retain(|_, ticket| ticket.expires > Instant::now());
    if limits.tickets.len() >= 256 {
        return status(StatusCode::TOO_MANY_REQUESTS);
    }
    limits.tickets.insert(
        digest(&key),
        Ticket {
            invite: id.to_owned(),
            path: path.clone(),
            expires: Instant::now() + Duration::from_secs(60),
        },
    );
    Json(serde_json::json!({"preview":format!("{path}?ticket={secret}{suffix}")})).into_response()
}

#[derive(Deserialize)]
struct SnapshotQuery {
    since: Option<i64>,
}

async fn snapshot(
    State(app): State<App>,
    Path(id): Path<String>,
    Query(query): Query<SnapshotQuery>,
    Extension(guest): Extension<GuestActor>,
) -> Response {
    match app.store.share_version(&id).await {
        Ok(version) if query.since == Some(version) => status(StatusCode::NO_CONTENT),
        Ok(_) => match app.store.snapshot(&id).await {
            Ok(mut review) => {
                if let Err(error) = super::online_preview(&app, &mut review).await {
                    return internal(error);
                }
                if !review.transfer_read_only {
                    ThreadDeletion::for_actor(&guest.0).annotate(&mut review);
                }
                Json(review).into_response()
            }
            Err(error) => internal(error),
        },
        Err(error) => internal(error),
    }
}

fn routes(app: App, scope: Arc<Scope>) -> Router {
    Router::new()
        .route(
            "/reviews/{id}",
            get(async || {
                Html(include_str!("../../web/dist/index.html").replacen(
                    "<head>",
                    "<head><meta name=\"scena-access\" content=\"guest\">",
                    1,
                ))
            }),
        )
        .route("/assets/{name}", get(asset))
        .route("/api/reviews/{id}", get(snapshot))
        .route(
            "/api/reviews/{id}/unlock",
            post(async || StatusCode::NOT_FOUND),
        )
        .route(
            "/api/reviews/{id}/tickets",
            post(async || StatusCode::NOT_FOUND),
        )
        .route("/api/reviews/{id}/threads", post(create))
        .route("/api/reviews/{id}/threads/{thread}/replies", post(reply))
        .route(
            "/api/reviews/{id}/threads/{thread}/delete",
            post(delete_thread_content),
        )
        .route("/preview/{artifact}/{revision}", get(preview))
        .fallback(async || StatusCode::NOT_FOUND)
        .layer(DefaultBodyLimit::max(128 * 1024))
        .layer(middleware::from_fn_with_state(
            (app.clone(), scope),
            admission,
        ))
        .with_state(app)
}

fn tunnel_host(line: &str) -> Option<String> {
    let host = line.split_whitespace().find_map(|word| {
        word.strip_prefix("https://")
            .filter(|host| valid_hostname(host))
    })?;
    Some(host.to_ascii_lowercase())
}

#[derive(Default)]
struct StartupOutput(VecDeque<String>);

impl StartupOutput {
    fn push(&mut self, line: &str) {
        if line.contains("Thank you for trying Cloudflare Tunnel") || line.trim().is_empty() {
            return;
        }
        if self.0.len() == 20 {
            self.0.pop_front();
        }
        self.0.push_back(
            line.chars()
                .filter(|ch| !ch.is_control())
                .take(320)
                .collect(),
        );
    }

    fn error(&self, message: String) -> anyhow::Error {
        if self.0.is_empty() {
            anyhow::anyhow!("{message}")
        } else {
            let lines = self
                .0
                .iter()
                .map(|line| format!("  {line}"))
                .collect::<Vec<_>>()
                .join("\n");
            anyhow::anyhow!("{message}\ncloudflared said:\n{lines}")
        }
    }
}

type CloudflaredOutput = tokio::io::Lines<BufReader<ChildStderr>>;
struct RunningCloudflared {
    host: String,
    child: Child,
    lines: CloudflaredOutput,
}

enum StartupAttempt {
    Connected(Box<RunningCloudflared>),
    Exited(anyhow::Error),
}

async fn start_cloudflared(
    config: &std::path::Path,
    address: SocketAddr,
) -> Result<StartupAttempt> {
    let mut child = Command::new("cloudflared")
        .args(["tunnel", "--config"])
        .arg(config)
        .args([
            "--no-autoupdate",
            "--loglevel",
            "info",
            "--metrics",
            "127.0.0.1:0",
            "--url",
            &format!("http://{address}"),
        ])
        .env_clear()
        .env("PATH", std::env::var_os("PATH").unwrap_or_default())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .context("could not start cloudflared; install it on PATH")?;
    let mut lines = BufReader::new(
        child
            .stderr
            .take()
            .context("cloudflared output unavailable")?,
    )
    .lines();
    let mut output = StartupOutput::default();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    let completion = tokio::time::timeout_at(deadline, async {
        let mut host = None;
        while let Some(line) = lines.next_line().await? {
            output.push(&line);
            if let Some(found) = tunnel_host(&line) {
                host = Some(found);
            }
            if line.contains("Registered tunnel connection")
                && let Some(host) = host
            {
                return Ok(Some(host));
            }
        }
        Ok::<_, std::io::Error>(None)
    })
    .await;
    match completion {
        Ok(Ok(Some(host))) => Ok(StartupAttempt::Connected(Box::new(RunningCloudflared {
            host,
            child,
            lines,
        }))),
        Ok(Ok(None)) => match tokio::time::timeout_at(deadline, child.wait()).await {
            Ok(Ok(status)) => Ok(StartupAttempt::Exited(output.error(format!(
                "cloudflared exited before the quick tunnel connected ({status})"
            )))),
            Ok(Err(error)) => {
                Err(output.error(format!("could not read cloudflared's exit status: {error}")))
            }
            Err(_) => {
                let _ = child.kill().await;
                Err(output.error("cloudflared did not connect within 20 seconds".into()))
            }
        },
        Ok(Err(error)) => {
            let _ = child.kill().await;
            Err(output.error(format!(
                "could not read cloudflared startup output: {error}"
            )))
        }
        Err(_) => {
            let _ = child.kill().await;
            Err(output.error("cloudflared did not connect within 20 seconds".into()))
        }
    }
}

async fn start(app: App, review: String, events: &mpsc::Sender<StartupEvent>) -> Result<Tunnel> {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
    let address = listener.local_addr()?;
    // Pass an explicit empty YAML mapping so cloudflared ignores user configuration.
    let mut config = tempfile::NamedTempFile::new_in(&app.directory)?;
    config.write_all(b"{}\n")?;
    let mut attempt = 1;
    let RunningCloudflared {
        host,
        mut child,
        mut lines,
    } = loop {
        match start_cloudflared(config.path(), address).await? {
            StartupAttempt::Connected(process) => break *process,
            StartupAttempt::Exited(error) if attempt == 3 => return Err(error),
            StartupAttempt::Exited(_) => {
                let delay = if attempt == 1 { 2 } else { 5 };
                attempt += 1;
                events
                    .send(StartupEvent::Progress(format!(
                        "Quick Tunnel failed to start, retrying ({attempt}/3)…"
                    )))
                    .await?;
                tokio::time::sleep(Duration::from_secs(delay)).await;
            }
        }
    };
    let scope = Arc::new(Scope {
        origin: format!("https://{host}"),
        host,
        page: format!("/reviews/{review}"),
        api: format!("/api/reviews/{review}"),
        review,
        active: AtomicBool::new(true),
        requests: Semaphore::new(32),
        limits: Mutex::default(),
    });
    let (stop, stopped) = oneshot::channel();
    let router = routes(app, scope.clone());
    let running = scope.clone();
    let task = tokio::spawn(async move {
        let _config = config;
        // Drain cloudflared output without echoing request diagnostics.
        let drain = async { while matches!(lines.next_line().await, Ok(Some(_))) {} };
        tokio::select! {
            _ = stopped => (),
            _ = child.wait() => (),
            _ = drain => (),
            _ = async { axum::serve(listener, router).await } => (),
        }
        running.active.store(false, Ordering::Release);
        let _ = child.kill().await;
    });
    Ok(Tunnel { scope, stop, task })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ShareInput {
    origin: String,
    name: String,
    pin: bool,
    ttl: i64,
}

fn generate_pin() -> Result<(String, String)> {
    let number = loop {
        let value = u32::from_ne_bytes(random()?);
        if value < 4_294_000_000 {
            break value % 1_000_000;
        }
    };
    let pin = format!("{number:06}");
    let salt =
        SaltString::encode_b64(&random::<16>()?).map_err(|_| anyhow::anyhow!("invalid salt"))?;
    let hash = Argon2::default()
        .hash_password(pin.as_bytes(), &salt)
        .map_err(|_| anyhow::anyhow!("could not hash PIN"))?
        .to_string();
    Ok((pin, hash))
}

async fn open_tunnel(
    State(app): State<App>,
    Path(review): Path<Uuid>,
    headers: HeaderMap,
) -> Response {
    if !authorized(&headers, &app) {
        return status(StatusCode::UNAUTHORIZED);
    }
    let review = review.to_string();
    if let Err(error) = app.store.share_version(&review).await {
        return error.into_response();
    }
    let (sender, messages) = mpsc::channel(3);
    tokio::spawn(async move {
        let mut stopped = app.shutdown.subscribe();
        if *stopped.borrow() {
            return;
        }
        let event = tokio::select! {
            _ = sender.closed() => return,
            _ = stopped.changed() => return,
            result = ensure_tunnel(app.clone(), review, &sender) => match result {
                Ok(origin) => StartupEvent::Ready(origin),
                Err(error) => StartupEvent::Failed(format!("{error:#}")),
            },
        };
        let _ = sender.send(event).await;
    });
    let stream = futures_util::stream::unfold(messages, |mut messages| async {
        let event = messages.recv().await?;
        let mut line = serde_json::to_vec(&event).expect("startup event is serializable");
        line.push(b'\n');
        Some((Ok::<_, Infallible>(line), messages))
    });
    (
        [(header::CONTENT_TYPE, "application/x-ndjson")],
        axum::body::Body::from_stream(stream),
    )
        .into_response()
}

async fn ensure_tunnel(
    app: App,
    review: String,
    events: &mpsc::Sender<StartupEvent>,
) -> Result<String> {
    let mut tunnels = app.shares.tunnels.lock().await;
    app.store.share_version(&review).await?;
    if let Some(tunnel) = tunnels
        .get(&review)
        .filter(|tunnel| !tunnel.task.is_finished())
    {
        return Ok(tunnel.scope.origin.clone());
    }
    let tunnel = start(app.clone(), review.clone(), events).await?;
    if let Err(error) = app.store.share_version(&review).await {
        tunnel.stop().await;
        return Err(error.into());
    }
    let origin = tunnel.scope.origin.clone();
    tunnels.insert(review, tunnel);
    Ok(origin)
}

async fn share(
    State(app): State<App>,
    Path(review): Path<Uuid>,
    headers: HeaderMap,
    Json(input): Json<ShareInput>,
) -> Response {
    if !authorized(&headers, &app) {
        return status(StatusCode::UNAUTHORIZED);
    }
    let name = input.name.trim();
    if name.is_empty()
        || name.chars().count() > 80
        || input.name.chars().any(char::is_control)
        || !(1..=365 * 86400).contains(&input.ttl)
    {
        return status(StatusCode::BAD_REQUEST);
    }
    let review = review.to_string();
    if let Err(error) = app.store.share_version(&review).await {
        return error.into_response();
    }
    let tunnels = app.shares.tunnels.lock().await;
    if *app.shutdown.borrow() {
        return status(StatusCode::SERVICE_UNAVAILABLE);
    }
    let Some(tunnel) = tunnels
        .get(&review)
        .filter(|tunnel| !tunnel.task.is_finished() && tunnel.scope.origin == input.origin)
    else {
        return (
            StatusCode::CONFLICT,
            "Quick Tunnel closed or changed; run scena share invite again",
        )
            .into_response();
    };
    let id = Uuid::new_v4().simple().to_string();
    let secret = match random() {
        Ok(bytes) => hex(bytes),
        Err(error) => return internal(error),
    };
    let pin = if input.pin {
        match tokio::task::spawn_blocking(generate_pin).await {
            Ok(Ok(pin)) => Some(pin),
            _ => return status(StatusCode::INTERNAL_SERVER_ERROR),
        }
    } else {
        None
    };
    if let Err(error) = app
        .store
        .add_invite(
            &id,
            &review,
            name,
            &digest(&secret),
            pin.as_ref().map(|(_, hash)| hash.as_str()),
            input.ttl,
        )
        .await
    {
        return internal(error);
    }
    let url = format!(
        "{}{}#invite={id}.{secret}",
        tunnel.scope.origin, tunnel.scope.page
    );
    Json(serde_json::json!({"id":id,"url":url,"pin":pin.map(|(pin, _)| pin)})).into_response()
}

#[derive(Deserialize)]
struct ListQuery {
    review: Option<Uuid>,
}

async fn list(
    State(app): State<App>,
    headers: HeaderMap,
    Query(query): Query<ListQuery>,
) -> Response {
    if !authorized(&headers, &app) {
        return status(StatusCode::UNAUTHORIZED);
    }
    let review = query.review.map(|id| id.to_string());
    let invites = match app.store.list_invites(review.as_deref()).await {
        Ok(invites) => invites,
        Err(error) => return internal(error),
    };
    let tunnels = app.shares.tunnels.lock().await;
    let result: Vec<_> = invites
        .into_iter()
        .map(|invite| {
            let url = tunnels
                .get(&invite.review)
                .filter(|tunnel| !tunnel.task.is_finished())
                .map(|tunnel| format!("{}{}", tunnel.scope.origin, tunnel.scope.page));
            serde_json::json!({"invite": invite,"review_url": url})
        })
        .collect();
    Json(result).into_response()
}

async fn revoke(State(app): State<App>, Path(id): Path<Uuid>, headers: HeaderMap) -> Response {
    if !authorized(&headers, &app) {
        return status(StatusCode::UNAUTHORIZED);
    }
    match app.store.revoke_invite(&id.simple().to_string()).await {
        Ok(true) => status(StatusCode::NO_CONTENT),
        Ok(false) => status(StatusCode::NOT_FOUND),
        Err(error) => internal(error),
    }
}

async fn stop(State(app): State<App>, Path(review): Path<Uuid>, headers: HeaderMap) -> Response {
    if !authorized(&headers, &app) {
        return status(StatusCode::UNAUTHORIZED);
    }
    app.shares.stop_review(&review.to_string()).await;
    status(StatusCode::NO_CONTENT)
}

pub(super) fn owner_routes() -> Router<App> {
    Router::new()
        .route("/owner/tunnels/{review}", post(open_tunnel))
        .route("/owner/share/{review}", post(share))
        .route("/owner/shares", post(list))
        .route("/owner/shares/{id}/revoke", post(revoke))
        .route("/owner/shares/{review}/stop", post(stop))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pin_attempt_is_limited_until_invite_window_expires() {
        let mut limits = Limits::default();
        let ip = "192.0.2.1".parse().unwrap();
        let now = Instant::now();

        assert_eq!(limits.check_pin_rate(ip, "invite", now), Ok(()));
        assert_eq!(
            limits.check_pin_rate(ip, "invite", now + Duration::from_millis(999)),
            Err(StatusCode::TOO_MANY_REQUESTS)
        );
        assert_eq!(
            limits.check_pin_rate(ip, "invite", now + Duration::from_secs(1)),
            Ok(())
        );
    }

    #[test]
    fn startup_diagnostics_keep_a_bounded_tail() {
        let mut output = StartupOutput::default();
        output.push("Thank you for trying Cloudflare Tunnel.");
        output.push("obsolete");
        for line in 1..=20 {
            output.push(&format!("{line} {}", "x".repeat(400)));
        }
        let diagnostic = output.error("failed (exit status: 23)".into()).to_string();
        assert_eq!(diagnostic.lines().count(), 22);
        assert!(diagnostic.lines().all(|line| line.len() <= 322));
        assert!(diagnostic.starts_with("failed (exit status: 23)"));
        assert!(!diagnostic.contains("obsolete"));
        assert!(!diagnostic.contains("Thank you"));
    }

    #[test]
    fn expired_preview_ticket_is_consumed_without_granting_access() {
        let mut limits = Limits::default();
        let token = "expired";
        let path = "/preview/artifact/revision";
        limits.tickets.insert(
            digest(token),
            Ticket {
                invite: "id".into(),
                path: path.into(),
                expires: Instant::now() - Duration::from_secs(1),
            },
        );
        assert!(matches!(
            limits.redeem(token, path),
            Err(StatusCode::FORBIDDEN)
        ));
        assert!(matches!(
            limits.redeem(token, path),
            Err(StatusCode::UNAUTHORIZED)
        ));
    }
}
