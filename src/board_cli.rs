mod chromium;
mod inspect;
mod peer;
mod requests;

use crate::{browser_link, owner, remote::Remote, terminal};
use anyhow::{Context, Result, ensure};
use axum::http::{Method, StatusCode};
use clap::{Args, Subcommand, ValueEnum};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    ffi::OsStr,
    io::{Write, stdout},
    os::unix::ffi::OsStrExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::Duration,
};
use uuid::Uuid;

#[derive(Subcommand)]
pub(crate) enum BoardCommand {
    /// Create a canvas and open it in the browser.
    New {
        title: Option<String>,
        /// Organization for a hosted canvas.
        #[arg(long)]
        organization: Option<Uuid>,
        /// Print the link without opening a browser.
        #[arg(long)]
        no_browser: bool,
    },
    #[command(hide = true)]
    Create {
        title: String,
        /// Organization for an authenticated hosted canvas.
        #[arg(long)]
        organization: Option<Uuid>,
    },
    /// List canvases available to the current profile.
    List,
    /// Open a canvas in the desktop browser and print its URL.
    Open {
        #[arg(value_name = "CANVAS_ID")]
        board: Uuid,
        /// Print the link without opening a browser.
        #[arg(long)]
        no_browser: bool,
    },
    /// Share a local canvas with someone on your Tailnet.
    Share {
        #[arg(value_name = "CANVAS_ID")]
        board: Uuid,
        #[arg(long, required = true)]
        tailnet: bool,
        #[arg(long, value_enum, default_value = "viewer")]
        role: Role,
    },
    /// Publish a copy including HTML, canvas threads and attached screenshots.
    Publish {
        #[arg(value_name = "CANVAS_ID")]
        board: Uuid,
        /// Destination organization on an authenticated server.
        #[arg(long)]
        organization: Option<Uuid>,
    },
    /// Read the complete canvas state as JSON.
    #[command(name = "show", alias = "read")]
    Read {
        #[arg(value_name = "CANVAS_ID")]
        board: Uuid,
    },
    /// Inspect canvas objects, artifact elements, and threads in an area.
    Inspect {
        #[arg(value_name = "CANVAS_ID")]
        board: Uuid,
        #[command(flatten)]
        area: inspect::Area,
        /// Also write a fresh render to this PNG file.
        #[arg(short, long)]
        output: Option<PathBuf>,
    },
    /// Render a canvas area as PNG or download saved live context.
    Capture {
        #[arg(value_name = "CANVAS_ID")]
        board: Uuid,
        #[command(flatten)]
        area: inspect::Area,
        /// Download the live PNG saved on this canvas object.
        #[arg(long, conflicts_with_all = ["object", "region", "session", "zoom", "clean"])]
        context: Option<String>,
        /// Write PNG to a file. Omit to write PNG bytes to stdout.
        #[arg(short, long)]
        output: Option<PathBuf>,
    },
    /// Wait for changes and write one JSON snapshot per line.
    Watch {
        #[arg(value_name = "CANVAS_ID")]
        board: Uuid,
        /// Wait until the canvas reaches a version greater than this one.
        #[arg(long)]
        after: Option<u64>,
        /// Keep watching after writing a snapshot.
        #[arg(long)]
        follow: bool,
    },
    /// Send canvas feedback to an agent and consume its queue.
    Requests {
        #[command(subcommand)]
        command: requests::RequestCommand,
    },
    /// Reply to a canvas conversation as an agent.
    Reply {
        /// Canvas reference in CANVAS_ID/THREAD_ID form.
        thread: String,
        #[arg(long)]
        body: String,
        /// Reuse this UUID when retrying the same reply.
        #[arg(long)]
        attempt: Option<Uuid>,
    },
    /// Apply a JSON canvas update using an explicit expected version.
    Apply {
        #[arg(value_name = "CANVAS_ID")]
        board: Uuid,
        /// File with version, put, and remove. Use - to read stdin.
        file: PathBuf,
    },
    /// Add an existing review or a portable HTML file to the canvas.
    Add {
        #[arg(value_name = "CANVAS_ID")]
        board: Uuid,
        /// Review ID or path to a portable HTML file.
        artifact: PathBuf,
        #[command(flatten)]
        position: Position,
        #[arg(long, default_value_t = 640.0, value_parser = positive_number)]
        width: f64,
        #[arg(long, default_value_t = 480.0, value_parser = positive_number)]
        height: f64,
        #[command(flatten)]
        change: Change,
    },
    /// Place a link to another canvas on this server.
    Nest {
        #[arg(value_name = "CANVAS_ID")]
        board: Uuid,
        child: Uuid,
        #[command(flatten)]
        position: Position,
        #[arg(long, default_value_t = 520.0, value_parser = positive_number)]
        width: f64,
        #[arg(long, default_value_t = 364.0, value_parser = positive_number)]
        height: f64,
        #[command(flatten)]
        change: Change,
    },
    /// Choose a cover by artifact placement ID, or reset to the first artifact.
    Cover {
        #[arg(value_name = "CANVAS_ID")]
        board: Uuid,
        #[arg(required_unless_present = "reset")]
        object: Option<String>,
        #[arg(long, conflicts_with = "object")]
        reset: bool,
        #[command(flatten)]
        change: Change,
    },
    /// Add a note at a position on the canvas.
    Note {
        #[arg(value_name = "CANVAS_ID")]
        board: Uuid,
        text: String,
        #[command(flatten)]
        position: Position,
        #[arg(long)]
        color: Option<String>,
        #[command(flatten)]
        change: Change,
    },
    /// Move a canvas object to a position.
    Move {
        #[arg(value_name = "CANVAS_ID")]
        board: Uuid,
        object: String,
        #[command(flatten)]
        position: Position,
        #[command(flatten)]
        change: Change,
    },
    /// Connect two canvas objects.
    Connect {
        #[arg(value_name = "CANVAS_ID")]
        board: Uuid,
        from: String,
        to: String,
        #[arg(long)]
        color: Option<String>,
        #[command(flatten)]
        change: Change,
    },
    /// Remove one or more canvas objects.
    Remove {
        #[arg(value_name = "CANVAS_ID")]
        board: Uuid,
        #[arg(required = true)]
        objects: Vec<String>,
        #[command(flatten)]
        change: Change,
    },
    /// Join or update a short-lived agent session on the canvas.
    Join {
        #[arg(value_name = "CANVAS_ID")]
        board: Uuid,
        #[arg(long)]
        session: Option<Uuid>,
        #[arg(long)]
        name: Option<String>,
        #[arg(long)]
        activity: Option<String>,
        /// Refresh the session until the command stops.
        #[arg(long)]
        follow: bool,
    },
    /// Set the cursor and camera for an agent session.
    Focus {
        #[arg(value_name = "CANVAS_ID")]
        board: Uuid,
        session: Uuid,
        #[command(flatten)]
        position: Position,
        /// Camera zoom. Omit to update only the cursor.
        #[arg(long, value_parser = positive_number)]
        zoom: Option<f64>,
        #[arg(long)]
        activity: Option<String>,
    },
    /// Update an agent session's selection. Omit objects to clear it.
    Select {
        #[arg(value_name = "CANVAS_ID")]
        board: Uuid,
        session: Uuid,
        objects: Vec<String>,
    },
    /// Remove an agent session from the canvas.
    Leave {
        #[arg(value_name = "CANVAS_ID")]
        board: Uuid,
        session: Uuid,
    },
    /// Read access for an authenticated hosted canvas.
    Access {
        #[arg(value_name = "CANVAS_ID")]
        board: Uuid,
    },
    /// Grant a person access to an authenticated hosted canvas.
    Grant {
        #[arg(value_name = "CANVAS_ID")]
        board: Uuid,
        user: Uuid,
        #[arg(value_enum)]
        role: Role,
        #[arg(long)]
        manage_access: bool,
    },
    /// Revoke a person's access to an authenticated hosted canvas.
    Revoke {
        #[arg(value_name = "CANVAS_ID")]
        board: Uuid,
        user: Uuid,
    },
}

#[derive(Args)]
pub(crate) struct Position {
    #[arg(long, allow_hyphen_values = true, value_parser = finite_number)]
    x: f64,
    #[arg(long, allow_hyphen_values = true, value_parser = finite_number)]
    y: f64,
}

#[derive(Args)]
pub(crate) struct Change {
    /// Require this version of the canvas before applying the change.
    #[arg(long)]
    version: Option<u64>,
}

#[derive(Clone, ValueEnum)]
pub(crate) enum Role {
    Viewer,
    Commenter,
    Editor,
}

impl Role {
    fn as_str(&self) -> &'static str {
        match self {
            Self::Viewer => "viewer",
            Self::Commenter => "commenter",
            Self::Editor => "editor",
        }
    }
}

pub(super) fn finite_number(input: &str) -> std::result::Result<f64, String> {
    input
        .parse::<f64>()
        .ok()
        .filter(|value| value.is_finite())
        .ok_or_else(|| "expected a finite number".into())
}

pub(super) fn positive_number(input: &str) -> std::result::Result<f64, String> {
    let value = finite_number(input)?;
    if value > 0.0 {
        Ok(value)
    } else {
        Err("expected a positive number".into())
    }
}

enum Client {
    Local(owner::Owner),
    Hosted(Remote),
    Peer(peer::Peer),
}

#[derive(Debug)]
struct RequestStatus {
    status: StatusCode,
    detail: Option<String>,
}

impl std::fmt::Display for RequestStatus {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match &self.detail {
            Some(detail) => write!(f, "{}: {detail}", self.status),
            None => self.status.fmt(f),
        }
    }
}

impl std::error::Error for RequestStatus {}

impl Client {
    async fn new(profile: &Path, remote: Option<Remote>) -> Result<Self> {
        match remote {
            Some(remote) => Ok(Self::Hosted(remote)),
            None => Ok(Self::Local(owner::start(profile).await?)),
        }
    }

    fn origin(&self) -> String {
        match self {
            Self::Local(owner) => owner.origin(),
            Self::Hosted(remote) => remote.base_url().to_owned(),
            Self::Peer(peer) => peer.origin.clone(),
        }
    }

    fn board_url(&self, board: Uuid) -> String {
        format!("{}/boards/{board}", self.origin())
    }

    fn browser_link(
        &self,
        profile: &Path,
        board: Uuid,
        output: &mut Value,
        role: Option<&str>,
    ) -> Result<Option<PathBuf>> {
        let url = self.board_url(board);
        output["board_url"] = json!(url);
        match self {
            Self::Local(owner) => {
                let path = owner.publish_board_handoff(profile, board)?;
                let link = url::Url::from_file_path(&path)
                    .map_err(|_| anyhow::anyhow!("invalid canvas launcher path"))?;
                output["launcher_url"] = json!(link.as_str());
                output["browser_url"] = json!(link.as_str());
                output["browser_access"] = browser_link::board("editor", true);
                output["board_url_access"] = browser_link::board("editor", false);
                Ok(Some(path))
            }
            Self::Peer(peer) => {
                let role = role.context("missing shared canvas role")?;
                ensure!(
                    matches!(role, "editor" | "commenter" | "viewer"),
                    "invalid shared canvas role"
                );
                let link = peer.browser_url(&url);
                output["board_url"] = json!(link);
                output["browser_url"] = json!(link);
                output["browser_access"] = browser_link::board(role, true);
                Ok(None)
            }
            Self::Hosted(_) => {
                output["browser_url"] = json!(url);
                output["browser_access"] = browser_link::hosted();
                Ok(None)
            }
        }
    }

    async fn request(&self, method: Method, path: &str, input: Option<Value>) -> Result<Vec<u8>> {
        let (status, bytes) = match self {
            Self::Local(owner) => owner.api_request(method, path, input).await?,
            Self::Peer(peer) => peer.request(method, path, input).await?,
            Self::Hosted(remote) => {
                let request = remote.request(method, path);
                let request = match input {
                    Some(input) => request.json(&input),
                    None => request,
                };
                let response = request.send().await?;
                let status = response.status();
                (status, response.bytes().await?.to_vec())
            }
        };
        if matches!(self, Self::Peer(_)) && !status.is_success() && status != StatusCode::CONFLICT {
            anyhow::bail!("shared canvas request failed ({status})");
        }
        if !status.is_success() {
            let message = String::from_utf8_lossy(&bytes);
            let detail = if status == StatusCode::CONFLICT {
                let recovery = "canvas changed; read its latest version and retry";
                if message.is_empty() {
                    recovery.to_owned()
                } else {
                    format!("{recovery}: {message}")
                }
            } else {
                message.into_owned()
            };
            return Err(RequestStatus {
                status,
                detail: Some(detail),
            }
            .into());
        }
        Ok(bytes)
    }

    async fn get(&self, path: &str) -> Result<Value> {
        let bytes = self.request(Method::GET, path, None).await?;
        Ok(serde_json::from_slice(&bytes)?)
    }

    async fn post(&self, path: &str, input: Value) -> Result<Value> {
        let bytes = self.request(Method::POST, path, Some(input)).await?;
        if bytes.is_empty() {
            Ok(Value::Null)
        } else {
            Ok(serde_json::from_slice(&bytes)?)
        }
    }

    async fn read(&self, board: Uuid) -> Result<Value> {
        let snapshot = self.get(&board_path(board)).await?;
        if let Self::Peer(peer) = self {
            peer.bind_reviews(&snapshot)?;
        }
        Ok(snapshot)
    }

    async fn create(
        &self,
        profile: &Path,
        title: Option<&str>,
        organization: Option<Uuid>,
    ) -> Result<(Value, Option<PathBuf>)> {
        let mut input = match title {
            Some(title) => json!({"title": title}),
            None => json!({"title":"Untitled canvas", "automatic_title":true}),
        };
        if let Some(organization) = organization {
            input["organization_id"] = json!(organization);
        }
        let mut board = self.post("/api/boards", input).await?;
        let launcher = self.browser_link(profile, board_id(&board)?, &mut board, None)?;
        Ok((board, launcher))
    }

    async fn edit(
        &self,
        board: Uuid,
        version: u64,
        put: Vec<Value>,
        remove: Vec<String>,
    ) -> Result<Value> {
        self.apply(
            board,
            json!({"version":version, "put":put, "remove":remove}),
        )
        .await
    }

    async fn apply(&self, board: Uuid, patch: Value) -> Result<Value> {
        let session = agent_session()?;
        let selected: Vec<_> = patch["put"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|o| o["id"].as_str().map(str::to_owned))
            .collect();
        let result = self.post(&board_path(board), patch).await?;
        // A presence failure must never prompt a retry of an accepted edit.
        if let Some(session) = session {
            let mut update = json!({"session":session,"agent":true,"selection":selected,
                "busy":false,"activity": if selected.is_empty() {"Removed objects"} else {"Updated selection"}});
            if let Some(id) = selected.first()
                && let Ok((x, y)) = inspect::object_center(&result, id)
            {
                update["x"] = json!(x);
                update["y"] = json!(y);
            }
            let _ = self.presence(board, update).await;
        }
        Ok(result)
    }

    async fn reply(&self, reference: &str, body: &str, attempt: Uuid) -> Result<Value> {
        let (board, id) = reference
            .split_once('/')
            .context("pass CANVAS_ID/THREAD_ID")?;
        let board = Uuid::parse_str(board).context("invalid canvas ID")?;
        let text = body.trim();
        ensure!(
            !text.is_empty() && text.len() <= 4096,
            "reply must contain 1 to 4096 bytes"
        );
        let snapshot = self.read(board).await?;
        let mut thread = find_object(&snapshot, id)?.clone();
        ensure!(thread["kind"] == "thread", "choose a canvas conversation");
        let messages = thread["messages"]
            .as_array_mut()
            .context("missing thread messages")?;
        let key = attempt.to_string();
        if let Some(existing) = messages.iter().find(|m| m["id"] == key) {
            ensure!(
                existing["text"] == text && existing["agent"] == true,
                "reply ID already used or deleted"
            );
        } else {
            messages.push(json!({"id":attempt,"text":text,"name":"Agent","agent":true}));
            self.edit(board, board_version(&snapshot)?, vec![thread], vec![])
                .await?;
        }
        Ok(json!({"thread":reference,"attempt":attempt}))
    }

    async fn add_object(&self, board: Uuid, version: u64, item: Value) -> Result<Value> {
        let object_id = item["id"].clone();
        let snapshot = self.edit(board, version, vec![item], vec![]).await?;
        Ok(json!({"object_id": object_id, "board": snapshot}))
    }

    async fn review_id(&self, artifact: &Path, snapshot: &Value) -> Result<Uuid> {
        if let Some(review) = artifact
            .to_str()
            .and_then(|value| Uuid::parse_str(value).ok())
        {
            if matches!(self, Self::Peer(_)) {
                let id = review.to_string();
                ensure!(
                    objects(snapshot)?
                        .iter()
                        .any(|item| item["review"].as_str() == Some(&id)),
                    "a shared canvas can only add reviews already on that canvas"
                );
            }
            return Ok(review);
        }
        match self {
            Self::Peer(_) => {
                anyhow::bail!("a shared canvas can only add reviews already on that canvas")
            }
            Self::Local(owner) => {
                let absolute = std::path::absolute(artifact)?;
                let registered = owner
                    .operation("register", absolute.as_os_str().as_bytes())
                    .await?;
                let registration: Value = serde_json::from_str(&registered)?;
                required_id(&registration, "review")
            }
            Self::Hosted(remote) => {
                let path = crate::portable::registration_path(artifact)?;
                let document = crate::portable::load(&path)?;
                let organization = snapshot["organization_id"]
                    .as_str()
                    .map(Uuid::parse_str)
                    .transpose()?;
                publish_html(remote, &document.html, organization).await
            }
        }
    }

    async fn presence(&self, board: Uuid, payload: Value) -> Result<()> {
        self.request(
            Method::POST,
            &format!("{}/presence", board_path(board)),
            Some(payload),
        )
        .await?;
        Ok(())
    }
}

fn agent_session() -> Result<Option<Uuid>> {
    std::env::var("SCENA_BOARD_SESSION")
        .ok()
        .map(|raw| Uuid::parse_str(&raw).context("SCENA_BOARD_SESSION must be a session UUID"))
        .transpose()
}

fn board_path(board: Uuid) -> String {
    format!("/api/boards/{board}")
}

fn required_id(value: &Value, key: &str) -> Result<Uuid> {
    Ok(Uuid::parse_str(value[key].as_str().with_context(
        || format!("missing {key} in server response"),
    )?)?)
}

fn board_id(value: &Value) -> Result<Uuid> {
    required_id(value, "id")
}

fn board_version(value: &Value) -> Result<u64> {
    value["version"]
        .as_u64()
        .context("missing canvas version in server response")
}

fn expected_version(board: &Value, change: &Change) -> Result<u64> {
    let version = board_version(board)?;
    if let Some(expected) = change.version {
        ensure!(
            version == expected,
            "canvas changed from version {expected} to {version}"
        );
    }
    Ok(version)
}

fn objects(board: &Value) -> Result<&[Value]> {
    Ok(board["objects"]
        .as_array()
        .context("missing objects in server response")?)
}

fn find_object<'a>(board: &'a Value, id: &str) -> Result<&'a Value> {
    objects(board)?
        .iter()
        .find(|object| object["id"].as_str() == Some(id))
        .with_context(|| format!("object not found: {}", terminal::visible(id)))
}

fn new_object(kind: &str, x: f64, y: f64, width: f64, height: f64) -> Value {
    json!({"id": Uuid::new_v4(), "kind": kind, "x": x, "y": y, "w": width, "h": height})
}

fn canvas_result(client: &Client, result: &mut Value) {
    result["schema_version"] = json!(2);
    result["resource"] = json!("canvas");
    result["destination"] = json!(match client {
        Client::Local(_) => "local",
        Client::Hosted(_) => "remote",
        Client::Peer(_) => "peer",
    });
    if let Some(fields) = result.as_object_mut() {
        fields.remove("launcher_url");
    }
}

fn print_json(value: &Value) -> Result<()> {
    let mut out = stdout().lock();
    writeln!(out, "{value}")?;
    out.flush()?;
    Ok(())
}

impl BoardCommand {
    pub(crate) async fn run(
        self,
        profile: &Path,
        remote_arg: Option<String>,
        local: bool,
        agent: bool,
    ) -> Result<()> {
        let link = if local || remote_arg.is_some() {
            None
        } else {
            match std::env::var(peer::ENV) {
                Ok(link) => Some(link),
                Err(std::env::VarError::NotPresent) => None,
                Err(std::env::VarError::NotUnicode(_)) => {
                    anyhow::bail!("SCENA_BOARD_LINK must contain a Scena Tailnet canvas URL")
                }
            }
        };
        let mut saved_organization = None;
        let mut target = None;
        let client = if let Some(link) = link {
            ensure!(
                !matches!(self, Self::Publish { .. }),
                "publishing requires a local canvas and a remote destination"
            );
            Client::Peer(peer::Peer::connect(&link).await?)
        } else if let Self::Publish {
            board,
            organization,
        } = self
        {
            let target = crate::destination::require_remote(remote_arg, local, !agent)?;
            let organization = organization.or(target.organization);
            return print_json(
                &publish(profile, target.connect(profile)?, board, organization).await?,
            );
        } else {
            if matches!(self, Self::Share { .. }) {
                ensure!(
                    remote_arg.is_none(),
                    "Tailnet canvas sharing requires a local canvas; omit --remote"
                );
            } else {
                let prompt = (!agent && matches!(self, Self::Create { .. } | Self::New { .. }))
                    .then_some("Where do you want to create this canvas?");
                target = crate::destination::remote(remote_arg, local, prompt)?;
                saved_organization = target.as_ref().and_then(|t| t.organization);
            }
            Client::new(
                profile,
                target.as_ref().map(|t| t.connect(profile)).transpose()?,
            )
            .await?
        };
        let list = matches!(self, Self::List);
        let mut output = match self {
            Self::Publish { .. } => unreachable!(),
            Self::Share {
                board,
                tailnet: _,
                role,
            } => {
                let Client::Local(owner) = client else {
                    anyhow::bail!("Tailnet canvas sharing requires a local canvas");
                };
                let node = crate::tailnet::resolve(None).await?;
                let response = owner
                    .operation_json(
                        &format!("boards/{board}/tailnet?role={}", role.as_str()),
                        serde_json::to_value(node)?,
                    )
                    .await?;
                let mut output: Value = serde_json::from_str(&response)?;
                let ip = output["ip_url"]
                    .as_str()
                    .context("missing shared canvas IP URL")?;
                let peer = Client::Peer(peer::Peer::connect(ip).await?);
                let state = peer.read(board).await?;
                ensure!(
                    state["role"] == role.as_str(),
                    "owner did not issue the requested canvas role"
                );
                let ip = url::Url::parse(ip)
                    .map_err(|_| anyhow::anyhow!("invalid shared canvas IP URL"))?;
                let primary = output["url"]
                    .as_str()
                    .context("missing shared canvas URL")?;
                ensure!(
                    url::Url::parse(primary)
                        .ok()
                        .is_some_and(|link| link.fragment() == ip.fragment()
                            && link.path() == ip.path()
                            && link.port() == ip.port()),
                    "shared canvas URLs disagree; run scena stop and retry"
                );
                // An older owner may omit the DNS field.
                if output.get("dns_url").is_none() && primary != ip.as_str() {
                    output["dns_url"] = json!(primary);
                }
                output["browser_url"] = output["url"].clone();
                output["browser_access"] = browser_link::board(role.as_str(), true);
                output
            }
            Self::New {
                title,
                organization,
                no_browser,
            } => {
                let organization = organization.or(saved_organization);
                ensure!(
                    organization.is_none() || matches!(client, Client::Hosted(_)),
                    "--organization requires a remote instance"
                );
                let (mut result, _) = client
                    .create(profile, title.as_deref(), organization)
                    .await?;
                if agent {
                    canvas_result(&client, &mut result);
                }
                let terminal = terminal::Terminal::stdout();
                if !agent && terminal.interactive() {
                    let title = result["title"].as_str().unwrap_or("Untitled canvas");
                    let url = result["browser_url"]
                        .as_str()
                        .context("missing canvas URL")?;
                    println!(
                        "{}",
                        terminal.card(
                            "Canvas created",
                            &[
                                ("Title", &title),
                                ("Canvas ID", &result["id"].as_str().unwrap_or_default()),
                                ("Browser URL", &url)
                            ]
                        )
                    );
                } else {
                    print_json(&result)?;
                }
                if !no_browser && std::env::var_os("SCENA_NO_BROWSER").is_none() {
                    open_browser(
                        result["browser_url"]
                            .as_str()
                            .context("missing canvas URL")?
                            .as_ref(),
                    );
                }
                return Ok(());
            }
            Self::Create {
                title,
                organization,
            } => {
                let organization = organization.or(saved_organization);
                ensure!(
                    organization.is_none() || matches!(client, Client::Hosted(_)),
                    "--organization requires a remote instance"
                );
                client.create(profile, Some(&title), organization).await?.0
            }
            Self::List => match &client {
                Client::Peer(peer) => {
                    let board = client.read(peer.board).await?;
                    json!([{"id": peer.board, "title": board["title"], "version": board["version"], "created_at": board["created_at"], "updated_at": board["updated_at"]}])
                }
                _ => client.get("/api/boards").await?,
            },
            Self::Open { board, no_browser } => {
                let state = client.read(board).await?;
                let url = client.board_url(board);
                let mut output = json!({"id": board, "title": state["title"]});
                let launcher =
                    client.browser_link(profile, board, &mut output, state["role"].as_str())?;
                if agent {
                    canvas_result(&client, &mut output);
                }
                print_json(&output)?;
                if !no_browser && std::env::var_os("SCENA_NO_BROWSER").is_none() {
                    let destination = match &client {
                        Client::Peer(peer) => peer.launcher(profile, &url)?.into_os_string(),
                        Client::Local(_) => launcher.unwrap().into_os_string(),
                        _ => url.into(),
                    };
                    open_browser(&destination);
                }
                return Ok(());
            }
            Self::Read { board } => {
                let mut state = client.read(board).await?;
                if agent {
                    canvas_result(&client, &mut state);
                }
                state
            }
            Self::Inspect {
                board,
                area,
                output,
            } => {
                return inspect::run(&client, board, area, output.as_deref(), true).await;
            }
            Self::Capture {
                board,
                area,
                context,
                output,
            } => {
                return match context {
                    Some(object) => {
                        inspect::context(&client, board, &object, output.as_deref()).await
                    }
                    None => inspect::run(&client, board, area, output.as_deref(), false).await,
                };
            }
            Self::Watch {
                board,
                after,
                follow,
            } => return watch(&client, board, after, follow).await,
            Self::Requests { command } => return command.run(&client, profile).await,
            Self::Reply {
                thread,
                body,
                attempt,
            } => {
                client
                    .reply(&thread, &body, attempt.unwrap_or_else(Uuid::new_v4))
                    .await?
            }
            Self::Apply { board, file } => {
                let bytes = if file.as_os_str() == OsStr::new("-") {
                    std::io::read_to_string(std::io::stdin().lock())?
                } else {
                    std::fs::read_to_string(&file)
                        .with_context(|| format!("reading {}", file.display()))?
                };
                let update: Value =
                    serde_json::from_str(&bytes).context("invalid canvas update JSON")?;
                board_version(&update)
                    .context("include the expected version in the canvas update")?;
                client.apply(board, update).await?
            }
            Self::Add {
                board,
                artifact,
                position,
                width,
                height,
                change,
            } => {
                let upload = target.as_ref().filter(|_| {
                    artifact
                        .to_str()
                        .and_then(|value| Uuid::parse_str(value).ok())
                        .is_none()
                });
                if let Some(target) = upload {
                    target.require_upload_confirmation(!agent)?;
                }
                let snapshot = client.read(board).await?;
                let version = expected_version(&snapshot, &change)?;
                ensure!(
                    snapshot["role"] == "editor",
                    "adding an artifact requires editor access"
                );
                if let Some(target) = upload {
                    let organization = snapshot["organization_id"]
                        .as_str()
                        .map(Uuid::parse_str)
                        .transpose()?;
                    target.confirm_upload(!agent, organization)?;
                }
                let review = client.review_id(&artifact, &snapshot).await?;
                let mut item = new_object("artifact", position.x, position.y, width, height);
                item["review"] = json!(review);
                let object = required_id(&item, "id")?.to_string();
                let placement = client.add_object(board, version, item).await;
                if upload.is_some() {
                    placement.and_then(|result| {
                        find_object(&result["board"], &object)?;
                        Ok(result)
                    }).with_context(|| format!(
                        "Published review {review}. Check canvas {board} for object {object}. If missing, retry with the review ID instead of the file."
                    ))?
                } else {
                    placement?
                }
            }
            Self::Nest {
                board,
                child,
                position,
                width,
                height,
                change,
            } => {
                let version = expected_version(&client.read(board).await?, &change)?;
                let mut item = new_object("canvas", position.x, position.y, width, height);
                item["board"] = json!(child);
                client.add_object(board, version, item).await?
            }
            Self::Cover {
                board,
                object,
                change,
                ..
            } => {
                let snapshot = client.read(board).await?;
                let version = expected_version(&snapshot, &change)?;
                ensure!(
                    snapshot["cover_locked"] != true,
                    "you need access to the current cover to change it"
                );
                if let Some(id) = &object {
                    ensure!(
                        find_object(&snapshot, id)?["kind"] == "artifact",
                        "choose an HTML artifact placement on this canvas"
                    );
                }
                let mut put = Vec::new();
                for item in objects(&snapshot)? {
                    let selected = object.as_deref() == item["id"].as_str();
                    if selected != (item["cover"] == true) {
                        let mut item = item.clone();
                        item["cover"] = json!(selected);
                        put.push(item);
                    }
                }
                if put.is_empty() {
                    snapshot
                } else {
                    client.edit(board, version, put, vec![]).await?
                }
            }
            Self::Note {
                board,
                text,
                position,
                color,
                change,
            } => {
                let version = expected_version(&client.read(board).await?, &change)?;
                let mut item = new_object("note", position.x, position.y, 240.0, 160.0);
                item["text"] = json!(text);
                if let Some(color) = color {
                    item["color"] = json!(color);
                }
                client.add_object(board, version, item).await?
            }
            Self::Move {
                board,
                object,
                position,
                change,
            } => {
                let snapshot = client.read(board).await?;
                let version = expected_version(&snapshot, &change)?;
                let mut item = find_object(&snapshot, &object)?.clone();
                item["x"] = json!(position.x);
                item["y"] = json!(position.y);
                client.edit(board, version, vec![item], vec![]).await?
            }
            Self::Connect {
                board,
                from,
                to,
                color,
                change,
            } => {
                let snapshot = client.read(board).await?;
                let version = expected_version(&snapshot, &change)?;
                ensure!(from != to, "choose two different canvas objects");
                let first = find_object(&snapshot, &from)?;
                find_object(&snapshot, &to)?;
                let mut item = new_object(
                    "connection",
                    first["x"].as_f64().unwrap_or(0.0),
                    first["y"].as_f64().unwrap_or(0.0),
                    0.0,
                    0.0,
                );
                item["from"] = json!(from);
                item["to"] = json!(to);
                if let Some(color) = color {
                    item["color"] = json!(color);
                }
                client.add_object(board, version, item).await?
            }
            Self::Remove {
                board,
                objects: ids,
                change,
            } => {
                let snapshot = client.read(board).await?;
                let version = expected_version(&snapshot, &change)?;
                let (detach, remove) = removal_set(&snapshot, ids)?;
                client.edit(board, version, detach, remove).await?
            }
            Self::Join {
                board,
                session,
                name,
                activity,
                follow,
            } => {
                let resuming = session.is_some();
                let session = session.unwrap_or_else(Uuid::new_v4);
                let mut input = json!({"session": session, "agent": true});
                if name.is_none() && !resuming {
                    input["name"] = json!("Scena CLI");
                }
                if let Some(name) = name {
                    input["name"] = json!(name);
                }
                if let Some(activity) = activity {
                    input["busy"] = json!(!activity.trim().is_empty());
                    input["activity"] = json!(activity);
                }
                client.presence(board, input.clone()).await?;
                print_json(&json!({"board": board, "session": session}))?;
                if follow {
                    return follow_presence(&client, board, session, input).await;
                }
                return Ok(());
            }
            Self::Focus {
                board,
                session,
                position,
                zoom,
                activity,
            } => {
                let mut input =
                    json!({"session": session, "agent": true, "x": position.x, "y": position.y});
                if let Some(zoom) = zoom {
                    input["camera"] = json!({"x": position.x, "y": position.y, "zoom": zoom});
                }
                if let Some(activity) = activity {
                    input["busy"] = json!(!activity.trim().is_empty());
                    input["activity"] = json!(activity);
                }
                client.presence(board, input).await?;
                json!({"board": board, "session": session})
            }
            Self::Select {
                board,
                session,
                objects,
            } => {
                let mut update = json!({"session":session, "agent":true, "selection":objects});
                if let Some(first) = objects.first() {
                    let snapshot = client.read(board).await?;
                    let (x, y) = inspect::object_center(&snapshot, first)?;
                    update["x"] = json!(x);
                    update["y"] = json!(y);
                }
                client.presence(board, update).await?;
                json!({"board": board, "session": session})
            }
            Self::Leave { board, session } => {
                client
                    .presence(board, json!({"session": session, "leave": true}))
                    .await?;
                json!({"board": board, "session": session})
            }
            Self::Access { board } => client.get(&format!("{}/access", board_path(board))).await?,
            Self::Grant {
                board,
                user,
                role,
                manage_access,
            } => {
                client.post(&format!("{}/access", board_path(board)), json!({"user_id": user, "role": role.as_str(), "manage_access": manage_access})).await?;
                json!({"board": board, "user_id": user, "role": role.as_str(), "manage_access": manage_access})
            }
            Self::Revoke { board, user } => {
                client
                    .post(
                        &format!("{}/access", board_path(board)),
                        json!({"user_id": user, "role": null}),
                    )
                    .await?;
                json!({"board": board, "user_id": user, "role": null})
            }
        };
        if agent && list {
            output = json!({"schema_version":2,"canvases":output});
        }
        print_json(&output)
    }
}

pub(crate) async fn create_local_canvas(
    profile: &Path,
    title: Option<&str>,
) -> Result<(Value, PathBuf)> {
    let client = Client::new(profile, None).await?;
    let (board, launcher) = client.create(profile, title, None).await?;
    Ok((board, launcher.context("missing local canvas launcher")?))
}

pub(crate) fn open_browser(url: &OsStr) {
    let opener = if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    if let Err(error) = Command::new(opener)
        .arg(url)
        .env_remove(peer::ENV)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    {
        eprintln!("Browser launch failed: {error}");
    }
}

async fn watch(client: &Client, board: Uuid, mut after: Option<u64>, follow: bool) -> Result<()> {
    loop {
        let snapshot = client.read(board).await?;
        let version = board_version(&snapshot)?;
        if after.is_none_or(|previous| version > previous) {
            print_json(&snapshot)?;
            if !follow {
                return Ok(());
            }
            after = Some(version);
        }
        tokio::time::sleep(Duration::from_millis(700)).await;
    }
}

async fn follow_presence(client: &Client, board: Uuid, session: Uuid, input: Value) -> Result<()> {
    let signal = tokio::signal::ctrl_c();
    tokio::pin!(signal);
    loop {
        tokio::select! {
            result = &mut signal => {
                result?;
                return client.presence(board, json!({"session": session, "leave": true})).await;
            }
            _ = tokio::time::sleep(Duration::from_secs(5)) => {
                let mut heartbeat = input.clone();
                heartbeat.as_object_mut().expect("presence payload").remove("activity");
                heartbeat.as_object_mut().expect("presence payload").remove("busy");
                client.presence(board, heartbeat).await?;
            }
        }
    }
}

fn removal_set(snapshot: &Value, mut remove: Vec<String>) -> Result<(Vec<Value>, Vec<String>)> {
    let items = objects(snapshot)?;
    let mut seen = HashSet::new();
    remove.retain(|id| seen.insert(id.clone()));
    for id in &remove {
        find_object(snapshot, id)?;
    }
    let mut detach = Vec::new();
    let mut index = 0;
    while index < remove.len() {
        let id = remove[index].clone();
        for item in items {
            let attached = ["anchor", "frame"]
                .iter()
                .chain(
                    (item["kind"] == "connection")
                        .then_some(["from", "to"].as_slice())
                        .into_iter()
                        .flatten(),
                )
                .any(|key| item[key].as_str() == Some(&id));
            if attached
                && let Some(dependent) = item["id"].as_str()
                && seen.insert(dependent.to_owned())
            {
                if item["kind"] == "thread" {
                    detach.push(inspect::detach_thread(snapshot, item)?);
                } else {
                    remove.push(dependent.to_owned());
                }
            }
        }
        index += 1;
    }
    let removed = remove.iter().cloned().collect();
    detach.extend(inspect::detach_arrows(snapshot, &removed)?);
    Ok((detach, remove))
}

async fn publish_html(remote: &Remote, html: &str, organization: Option<Uuid>) -> Result<Uuid> {
    remote
        .publish(html, None, None, organization)
        .await
        .and_then(|response| required_id(&response, "review_id"))
        .context(
            "Could not confirm review publication. Check the destination before uploading again.",
        )
}

async fn upload_png(request: reqwest::RequestBuilder, png: Vec<u8>) -> Result<reqwest::Response> {
    let response = request
        .header("content-type", "image/png")
        .body(png)
        .send()
        .await?;
    ensure!(
        response.status().is_success(),
        "Upload returned {}",
        response.status()
    );
    Ok(response)
}

async fn published_snapshot(
    destination: &Client,
    id: Uuid,
    expected: &[Value],
    uploaded: &[&str],
) -> Result<Value> {
    let snapshot = destination.read(id).await?;
    ensure!(
        board_id(&snapshot)? == id,
        "The server returned a different canvas ID"
    );
    // Saving a screenshot records the reviews visible in this snapshot. Never
    // send the bytes under a new context key if any original placement is gone.
    let current: HashMap<_, _> = objects(&snapshot)?
        .iter()
        .filter_map(|item| Some((item["id"].as_str()?, item)))
        .collect();
    for item in expected {
        let object = item["id"].as_str().context("missing local object ID")?;
        ensure!(
            current.get(object).is_some_and(|saved| {
                ["kind", "review", "image"]
                    .iter()
                    .all(|key| saved[*key] == item[*key])
            }),
            "Destination canvas changed at object {object}"
        );
    }
    let screenshots: HashSet<_> = snapshot["screenshots"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    for object in uploaded {
        ensure!(
            screenshots.contains(object),
            "Could not confirm screenshot {object} on the destination canvas"
        );
    }
    Ok(snapshot)
}

async fn publish(
    profile: &Path,
    remote: Remote,
    board: Uuid,
    organization: Option<Uuid>,
) -> Result<Value> {
    let local = Client::new(profile, None).await?;
    let snapshot = local.read(board).await?;
    let title = snapshot["title"]
        .as_str()
        .context("missing title in local canvas")?;
    let mut objects = objects(&snapshot)?.to_vec();
    ensure!(
        !objects.iter().any(|object| object["kind"] == "canvas"),
        "nested canvases link to this server. Publish the boards separately and link them on the destination"
    );
    let mut images = HashMap::new();
    for digest in objects.iter().filter_map(|item| item["image"].as_str()) {
        if !images.contains_key(digest) {
            let path = format!("{}/images/{digest}", board_path(board));
            images.insert(
                digest.to_owned(),
                local.request(Method::GET, &path, None).await?,
            );
        }
    }
    let mut screenshots = Vec::new();
    for item in snapshot["screenshots"].as_array().into_iter().flatten() {
        let object = item.as_str().context("invalid screenshot reference")?;
        let path = format!("{}/context/{object}", board_path(board));
        let png = local.request(Method::GET, &path, None).await?;
        screenshots.push((object, png));
    }
    ensure!(
        local.read(board).await?["context_key"] == snapshot["context_key"],
        "canvas changed while collecting screenshots; retry publication"
    );
    let mut artifacts = HashMap::new();
    let mut published_reviews = Vec::new();
    let mut published_board = None;
    let result: Result<Value> = async {
        for object in &mut objects {
            let Some(review) = object["review"].as_str() else {
                continue;
            };
            let review = Uuid::parse_str(review).context("invalid review ID in local canvas")?;
            let published = match artifacts.get(&review) {
                Some(id) => *id,
                None => {
                    let bytes = local
                        .request(Method::GET, &format!("/api/reviews/{review}/export"), None)
                        .await?;
                    let html = String::from_utf8(bytes).context("artifact export is not UTF-8")?;
                    let id = publish_html(&remote, &html, organization).await?;
                    published_reviews.push(id);
                    artifacts.insert(review, id);
                    id
                }
            };
            object["review"] = json!(published);
        }
        let destination = Client::Hosted(remote.clone());
        let id = destination
            .post(
                "/api/boards",
                json!({
                    "title":title, "organization_id":organization, "objects":objects, "background":snapshot["background"],
                }),
            )
            .await
            .and_then(|created| board_id(&created))
            .context("Could not confirm canvas creation. Check the destination before publishing again.")?;
        published_board = Some(id);
        for (digest, png) in images {
            let path = format!("{}/images", board_path(id));
            let response = upload_png(remote.request(Method::POST, &path), png)
                .await
                .with_context(|| format!("Could not confirm upload of image {digest}"))?;
            let uploaded: Value = serde_json::from_slice(&response.bytes().await?)?;
            ensure!(
                uploaded["image"] == digest,
                "The server returned a different image ID for {digest}"
            );
        }
        let mut uploaded = Vec::new();
        let mut result = published_snapshot(&destination, id, &objects, &uploaded).await?;
        for (object, png) in screenshots {
            let key = result["context_key"]
                .as_str()
                .context("missing destination context")?;
            let path = format!("{}/context/{object}", board_path(id));
            let request = remote.request(Method::POST, &path).header("x-scena-context", key);
            upload_png(request, png)
                .await
                .with_context(|| format!("Could not confirm upload of screenshot {object}"))?;
            uploaded.push(object);
            result = published_snapshot(&destination, id, &objects, &uploaded).await?;
        }
        destination.browser_link(profile, id, &mut result, None)?;
        result["published_reviews"] = json!(published_reviews);
        Ok(result)
    }
    .await;
    let result = match published_board {
        Some(id) => result
            .with_context(|| format!("Created canvas {id}. Check it before publishing again.")),
        None => result,
    };
    if published_reviews.is_empty() {
        result
    } else {
        result.with_context(|| {
            format!(
                "published review IDs before failure: {}",
                published_reviews
                    .iter()
                    .map(Uuid::to_string)
                    .collect::<Vec<_>>()
                    .join(", ")
            )
        })
    }
}
