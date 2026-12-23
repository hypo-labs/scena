//! Notification feeds use committed review messages. System alerts belong to the local owner.
use super::*;
use crate::{
    notification_config::{self, Patch, Settings},
    store::{Reply, notification_preferences as db},
};
#[cfg(target_os = "macos")]
use std::process::Stdio;
use std::{future::Future, path::Path as FsPath};
#[cfg(target_os = "macos")]
use tokio::{io::AsyncWriteExt, process::Command};
use tokio::{
    sync::{Semaphore, mpsc},
    time::{Instant, timeout},
};

const GROUP_WINDOW: Duration = Duration::from_secs(1);
const MAX_BATCH: usize = 64;
const MAX_QUEUED_MESSAGES: usize = 1024;
const MAX_ACTIVE: usize = 64;
const MAX_PENDING: usize = 256;

#[derive(Clone, PartialEq, Eq, Hash)]
struct Conversation {
    review: String,
    thread: String,
}

pub(super) struct Message {
    conversation: Conversation,
    // The original comment has no reply ID. Read the saved message at delivery
    // so deleting a message during the grouping window suppresses its alert.
    reply: Option<String>,
}

pub(super) struct Notifications(mpsc::Sender<Message>);

impl Notifications {
    pub(super) fn new() -> (Self, mpsc::Receiver<Message>) {
        let (tx, rx) = mpsc::channel(MAX_QUEUED_MESSAGES);
        (Self(tx), rx)
    }

    pub(super) async fn comment(&self, store: &Store, review: &str, thread: &Thread) {
        self.enqueue(store, review, &thread.thread, None, thread.actor.as_ref())
            .await;
    }

    pub(super) async fn reply(&self, store: &Store, review: &str, thread: &str, reply: &Reply) {
        self.enqueue(
            store,
            review,
            thread,
            Some(reply.id.clone()),
            reply.actor.as_ref(),
        )
        .await;
    }

    async fn enqueue(
        &self,
        store: &Store,
        review: &str,
        thread: &str,
        reply: Option<String>,
        actor: Option<&Actor>,
    ) {
        let Some((_, agent)) = actor.and_then(Actor::notification_actor) else {
            return;
        };
        let Ok(settings) = notification_config::load() else {
            return;
        };
        if settings.system
            && (!agent || settings.agent_replies)
            && store
                .notification_allowed(review, thread, reply.as_deref())
                .await
                .unwrap_or(false)
        {
            if self
                .0
                .try_send(Message {
                    conversation: Conversation {
                        review: review.to_owned(),
                        thread: thread.to_owned(),
                    },
                    reply,
                })
                .is_err()
            {
                eprintln!("Desktop alert queue is full or stopped");
            }
        }
    }
}

#[derive(Deserialize)]
pub(super) struct FeedRequest {
    scope_review: Option<Uuid>,
    #[serde(flatten)]
    action: FeedAction,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase")]
enum FeedAction {
    List {
        #[serde(default)]
        quiet: Vec<db::Quiet>,
    },
    Read {
        ids: Vec<String>,
        read: bool,
    },
    Mute {
        review: Uuid,
        muted: bool,
    },
    Settings {
        settings: Patch,
    },
}

#[derive(Serialize)]
pub(super) struct Feed {
    items: Vec<db::Item>,
    muted: Vec<String>,
    settings: Settings,
    scope: &'static str,
    server_ms: u64,
}

fn server_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub(super) async fn local_feed(
    State(app): State<App>,
    headers: HeaderMap,
    Json(input): Json<FeedRequest>,
) -> Result<Json<Feed>, StoreError> {
    if !home::same_origin(&app, &headers)
        || headers.get_all(header::AUTHORIZATION).iter().count() != 1
    {
        return Err(StoreError::Forbidden);
    }
    let scope = if can_write(&app, "home", &headers) {
        None
    } else {
        let review = input.scope_review.ok_or(StoreError::Forbidden)?.to_string();
        if !can_write(&app, &review, &headers) {
            return Err(StoreError::Forbidden);
        }
        Some(review)
    };
    let mut tx = app.store.pool().begin().await?;
    if let Some(review) = &scope {
        ensure_review(&mut tx, review).await?;
    }
    match input.action {
        FeedAction::List { quiet } => {
            if !quiet.is_empty() {
                return Err(StoreError::Invalid);
            }
        }
        FeedAction::Read { ids, read } => {
            db::set_read(&mut tx, scope.as_deref(), &ids, read).await?
        }
        FeedAction::Mute { review, muted } => {
            let review = review.to_string();
            if scope.as_deref().is_some_and(|scope| scope != review) {
                return Err(StoreError::Forbidden);
            }
            ensure_review(&mut tx, &review).await?;
            db::set_muted(&mut tx, &review, muted).await?;
        }
        FeedAction::Settings { settings } => {
            if scope.is_some() {
                return Err(StoreError::Forbidden);
            }
            notification_config::apply(settings).map_err(|error| {
                StoreError::Storage(sqlx::Error::Protocol(format!(
                    "notification settings: {error}"
                )))
            })?;
        }
    }
    let response = Feed {
        items: db::local_items(&mut tx, scope.as_deref()).await?,
        muted: db::muted_reviews(&mut tx, scope.as_deref()).await?,
        settings: notification_config::load().unwrap_or_default(),
        server_ms: server_ms(),
        scope: if scope.is_some() { "review" } else { "home" },
    };
    tx.commit().await?;
    Ok(Json(response))
}

async fn ensure_review(conn: &mut sqlx::AnyConnection, review: &str) -> Result<(), StoreError> {
    sqlx::query_scalar::<_, String>("SELECT review FROM registrations WHERE review=$1")
        .bind(review)
        .fetch_one(conn)
        .await?;
    Ok(())
}

pub(super) async fn hosted_feed(
    app: &hosted_auth::HostedAuth,
    principal: &crate::store::hosted_auth::Principal,
    input: FeedRequest,
) -> Result<Json<Feed>, StoreError> {
    let FeedAction::List { quiet } = input.action else {
        return Err(StoreError::Forbidden);
    };
    if input.scope_review.is_some() {
        return Err(StoreError::Forbidden);
    }
    let mut tx = app.store.pool().begin().await?;
    let items = db::hosted_items(&mut tx, principal, &quiet).await?;
    tx.commit().await?;
    Ok(Json(Feed {
        items,
        muted: vec![],
        settings: Settings::default(),
        server_ms: server_ms(),
        scope: "hosted",
    }))
}

pub(super) async fn run(app: App, mut rx: mpsc::Receiver<Message>) {
    let mut stopped = app.shutdown.subscribe();
    let Ok(directory) = tempfile::tempdir_in(&app.directory) else {
        return;
    };
    let directory = Arc::new(directory);
    let dispatch = DeliveryQueue::new(MAX_ACTIVE, MAX_PENDING);
    loop {
        let first = tokio::select! {
            _ = stopped.changed() => return,
            message = rx.recv() => match message { Some(message) => message, None => return },
        };
        let deadline = Instant::now() + GROUP_WINDOW;
        let mut groups = HashMap::<Conversation, Vec<Option<String>>>::new();
        groups
            .entry(first.conversation)
            .or_default()
            .push(first.reply);
        // Use a fixed window from the first message so a steady stream cannot
        // postpone delivery indefinitely. Bound memory and live OS processes.
        for _ in 1..MAX_BATCH {
            tokio::select! {
                _ = stopped.changed() => return,
                _ = tokio::time::sleep_until(deadline) => break,
                message = rx.recv() => match message {
                    Some(message) => groups.entry(message.conversation).or_default().push(message.reply),
                    None => return,
                },
            }
        }
        for (conversation, messages) in groups {
            let app = app.clone();
            let directory = directory.clone();
            if !dispatch.submit(stopped.clone(), async move {
                deliver(&app, directory.path(), conversation, messages).await;
            }) {
                eprintln!("Desktop alert delivery queue is full");
            }
        }
    }
}

// A slow desktop server or an unclicked alert cannot block comment writes.
// Keep a bounded waiting queue so busy delivery slots do not discard a batch.
struct DeliveryQueue {
    active: Arc<Semaphore>,
    pending: Arc<Semaphore>,
}

impl DeliveryQueue {
    fn new(active: usize, pending: usize) -> Self {
        Self {
            active: Arc::new(Semaphore::new(active)),
            pending: Arc::new(Semaphore::new(pending)),
        }
    }

    fn submit(
        &self,
        mut stopped: watch::Receiver<bool>,
        delivery: impl Future<Output = ()> + Send + 'static,
    ) -> bool {
        let Ok(waiting) = self.pending.clone().try_acquire_owned() else {
            return false;
        };
        let active = self.active.clone();
        tokio::spawn(async move {
            tokio::select! {
                _ = stopped.changed() => (),
                _ = async move {
                    let Ok(_permit) = active.acquire_owned().await else { return };
                    drop(waiting);
                    delivery.await;
                } => (),
            }
        });
        true
    }
}

async fn deliver(
    app: &Service,
    directory: &FsPath,
    conversation: Conversation,
    messages: Vec<Option<String>>,
) {
    let Ok(settings) = notification_config::load() else {
        return;
    };
    if !settings.system {
        return;
    }
    let Ok((review_title, thread, replies)) = app
        .store
        .notification_thread(&conversation.review, &conversation.thread)
        .await
    else {
        return;
    };
    let mut lines = Vec::new();
    for message in messages {
        if !app
            .store
            .notification_allowed(
                &conversation.review,
                &conversation.thread,
                message.as_deref(),
            )
            .await
            .unwrap_or(false)
        {
            continue;
        }
        let (actor, body, deleted) = match message {
            None => (thread.actor.as_ref(), &thread.body, thread.deleted),
            Some(id) => match replies.iter().find(|reply| reply.id == id) {
                Some(reply) => (reply.actor.as_ref(), &reply.body, reply.deleted),
                None => continue,
            },
        };
        if deleted {
            continue;
        }
        let Some((name, agent)) = actor.and_then(Actor::notification_actor) else {
            continue;
        };
        if agent && !settings.agent_replies {
            continue;
        }
        lines.push(format!(
            "{}: {}",
            first_line(name, 80),
            first_line(body, 160)
        ));
    }
    if lines.is_empty() {
        return;
    }
    let title = format!(
        "Scena · {}",
        first_line(review_title.as_deref().unwrap_or("Untitled artifact"), 80)
    );
    let target = first_line(thread.current_target.notification_label(), 100);
    let subtitle = if lines.len() == 1 {
        format!("Thread · {target}")
    } else {
        format!("{} messages · {target}", lines.len())
    };
    let body = format!("{subtitle}\n{}", lines.join("\n"));
    let Ok(launcher) =
        app.owner
            .publish_thread_handoff(directory, &conversation.review, &conversation.thread)
    else {
        return;
    };
    show(&title, &body, &launcher).await;
}

fn first_line(text: &str, limit: usize) -> String {
    let line = text
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or("")
        .trim();
    let mut characters = line.chars().filter(|c| !c.is_control());
    let mut result: String = characters.by_ref().take(limit).collect();
    if characters.next().is_some() {
        result.push('…');
    }
    result
}

#[cfg(target_os = "linux")]
fn escape_markup(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

#[cfg(target_os = "linux")]
async fn show(title: &str, body: &str, launcher: &FsPath) {
    if let Ok(Ok(true)) = timeout(Duration::from_secs(600), notify_linux(title, body)).await {
        crate::board_cli::open_browser(launcher.as_os_str());
    }
}

#[cfg(target_os = "linux")]
async fn notify_linux(title: &str, body: &str) -> zbus::Result<bool> {
    use futures_util::StreamExt;
    use zbus::{Connection, Proxy, fdo::DBusProxy, zvariant::Value};
    const SERVICE: &str = "org.freedesktop.Notifications";
    let setup = timeout(Duration::from_secs(5), async {
        let connection = Connection::session().await?;
        let bus = DBusProxy::new(&connection).await?;
        // Bind the ID and its signals to a specific desktop server. Allow the
        // session bus to activate an installed server if it has no owner yet.
        let server = match bus.get_name_owner(SERVICE.try_into()?).await {
            Ok(owner) => owner,
            Err(zbus::fdo::Error::NameHasNoOwner(_)) => {
                bus.start_service_by_name(SERVICE.try_into()?, 0).await?;
                bus.get_name_owner(SERVICE.try_into()?).await?
            }
            Err(error) => return Err(error.into()),
        };
        let proxy = Proxy::new(
            &connection,
            server,
            "/org/freedesktop/Notifications",
            SERVICE,
        )
        .await?;
        let capabilities: Vec<String> = proxy.call("GetCapabilities", &()).await?;
        let body = if capabilities
            .iter()
            .any(|capability| capability == "body-markup")
        {
            escape_markup(body)
        } else {
            body.to_owned()
        };
        // Subscribe before Notify so an immediate click is not lost. One stream
        // preserves the server's ordering of ActionInvoked and NotificationClosed.
        let signals = proxy.receive_all_signals().await?;
        let hints = HashMap::<&str, Value>::new();
        let id: u32 = proxy
            .call(
                "Notify",
                &(
                    "Scena",
                    0_u32,
                    "co.hypolabs.scena.home",
                    title,
                    body,
                    vec!["default", "Open thread"],
                    hints,
                    30_000_i32,
                ),
            )
            .await?;
        Ok::<_, zbus::Error>((signals, id))
    })
    .await;
    let Ok(setup) = setup else { return Ok(false) };
    let (mut signals, id) = setup?;
    while let Some(signal) = signals.next().await {
        match signal.header().member().map(|member| member.as_str()) {
            Some("ActionInvoked") => {
                let (notification, action): (u32, String) = signal.body().deserialize()?;
                if notification == id && action == "default" {
                    return Ok(true);
                }
            }
            Some("NotificationClosed") => {
                let (notification, _reason): (u32, u32) = signal.body().deserialize()?;
                if notification == id {
                    return Ok(false);
                }
            }
            _ => (),
        }
    }
    Ok(false)
}

#[cfg(target_os = "macos")]
async fn show(title: &str, body: &str, launcher: &FsPath) {
    let Ok(url) = url::Url::from_file_path(launcher) else {
        return;
    };
    // Only the launcher path and a fixed title enter the process arguments.
    // Pipe review text via stdin so other users cannot read it from argv.
    let _ = timeout(Duration::from_secs(10), async {
        if let Ok(mut child) = Command::new("terminal-notifier")
            .args(["-title", "Scena", "-open", url.as_str()])
            .kill_on_drop(true)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        {
            if let Some(mut stdin) = child.stdin.take() {
                stdin
                    .write_all(format!("{title}\n{body}").as_bytes())
                    .await?;
            }
            return child.wait().await;
        }
        // macOS can display alerts without terminal-notifier. Standard
        // Additions does not support opening a thread when the alert is clicked.
        let mut child = Command::new("/usr/bin/osascript")
            .args(["-l", "JavaScript", "-"])
            .kill_on_drop(true)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(macos_notification_script(title, body).as_bytes())
                .await?;
        }
        child.wait().await
    })
    .await;
}

#[cfg(any(target_os = "macos", test))]
fn macos_notification_script(title: &str, body: &str) -> String {
    // JSON string literals keep user content inside JavaScript strings.
    // Escape Unicode line separators for older JavaScript engines as well.
    format!(
        "var app = Application.currentApplication();\napp.includeStandardAdditions = true;\napp.displayNotification({}, {{withTitle: {}}});\n",
        serde_json::json!(body),
        serde_json::json!(title),
    )
    .replace('\u{2028}', "\\u2028")
    .replace('\u{2029}', "\\u2029")
}

#[test]
fn macos_script_quotes_notification_content() {
    let body = "\"}); app.quit(); //\n\\\u{2028}\u{2029}";
    let title = "Title \"quoted\"";
    let script = macos_notification_script(title, body);
    assert_eq!(
        script,
        concat!(
            "var app = Application.currentApplication();\n",
            "app.includeStandardAdditions = true;\n",
            r#"app.displayNotification("\"}); app.quit(); //\n\\\u2028\u2029", {withTitle: "Title \"quoted\""});"#,
            "\n",
        )
    );
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
async fn show(_: &str, _: &str, _: &FsPath) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn saturated_delivery_slots_queue_later_conversations_without_waiting_on_submitter() {
        let queue = DeliveryQueue::new(1, 2);
        let (_stop, stopped) = watch::channel(false);
        let (entered, first_started) = oneshot::channel();
        let (release, hold) = oneshot::channel();
        assert!(queue.submit(stopped.clone(), async move {
            entered.send(()).unwrap();
            hold.await.unwrap();
        }));
        first_started.await.unwrap();
        let (done, mut pending) = oneshot::channel();
        assert!(queue.submit(stopped, async move {
            done.send(()).unwrap();
        }));
        // The later conversation was accepted while all delivery slots were
        // occupied, and cannot run before the active delivery releases its slot.
        assert!(
            timeout(Duration::from_millis(20), &mut pending)
                .await
                .is_err()
        );
        release.send(()).unwrap();
        timeout(Duration::from_secs(1), pending)
            .await
            .unwrap()
            .unwrap();
    }
}
