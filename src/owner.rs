use anyhow::{Context, Result, bail, ensure};
use axum::{
    body::Bytes,
    http::{Method, Request},
};
use http_body_util::{BodyExt, Full, Limited};
use hyper_util::rt::TokioIo;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    env,
    fs::{self, DirBuilder, File, OpenOptions},
    io::Write,
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::Duration,
};
use tokio::{
    net::TcpStream,
    time::{sleep, timeout},
};
use uuid::Uuid;

pub fn profile() -> Result<PathBuf> {
    let base = profile_path()?;
    DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&base)?;
    checked_profile(&base)
}

pub(crate) fn existing_profile() -> Result<PathBuf> {
    checked_profile(&profile_path()?)
}

fn profile_path() -> Result<PathBuf> {
    env::var_os("SCENA_PROFILE")
        .map(PathBuf::from)
        .or_else(|| {
            env::var_os("XDG_STATE_HOME")
                .map(PathBuf::from)
                .filter(|path| path.is_absolute())
                .or_else(|| env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/state")))
                .map(|p| p.join("scena"))
        })
        .context("set SCENA_PROFILE to a private directory")
}

fn checked_profile(base: &Path) -> Result<PathBuf> {
    let info = base.symlink_metadata()?;
    ensure!(
        info.is_dir()
            && info.mode() & 0o077 == 0
            && info.uid() == rustix::process::geteuid().as_raw(),
        "Scena profile must be an owner-only directory (mode 0700)"
    );
    Ok(base.canonicalize()?)
}

pub fn lock_file(profile: &Path, name: &str) -> Result<File> {
    Ok(OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .open(profile.join(name))?)
}

#[derive(Serialize, Deserialize)]
pub struct Owner {
    pub port: u16,
    pub token: String,
}

impl Owner {
    pub fn host(&self) -> String {
        format!("127.0.0.1:{}", self.port)
    }

    pub fn origin(&self) -> String {
        format!("http://{}", self.host())
    }

    // Domain-separate review authority from the public identity challenge.
    pub fn review_authority(&self, review: &str) -> String {
        format!(
            "{:x}",
            Sha256::digest(format!("scena-review/{review}/{}", self.token))
        )
    }

    pub fn preview_proof(&self, artifact: &str, revision: &str) -> String {
        format!(
            "{:x}",
            Sha256::digest(format!(
                "scena-preview/{artifact}/{revision}/{}",
                self.token
            ))
        )
    }

    pub fn proof(&self, nonce: &str) -> String {
        format!(
            "{:x}",
            Sha256::digest(format!("scena-owner/{nonce}/{}", self.token))
        )
    }
    // The desktop receives only the path of this private, atomically replaced file.
    pub fn publish_handoff(&self, directory: &Path, review: &str) -> Result<PathBuf> {
        let review = Uuid::parse_str(review)?;
        self.publish_launcher(
            directory,
            &format!("/reviews/{review}"),
            &format!("open --review {review}"),
            &format!("{review}.html"),
            &review.to_string(),
        )
    }

    pub fn publish_thread_handoff(
        &self,
        directory: &Path,
        review: &str,
        thread: &str,
    ) -> Result<PathBuf> {
        let review = Uuid::parse_str(review)?;
        let thread = Uuid::parse_str(thread)?;
        self.publish_launcher(
            directory,
            &format!("/reviews/{review}?thread={thread}"),
            &format!("open --review {review}"),
            &format!("{review}-{thread}.html"),
            &review.to_string(),
        )
    }

    pub fn publish_board_handoff(&self, directory: &Path, board: Uuid) -> Result<PathBuf> {
        self.publish_launcher(
            directory,
            &format!("/boards/{board}"),
            &format!("board open {board}"),
            &format!("board-{board}.html"),
            &format!("board-author/{board}"),
        )
    }

    pub fn publish_home_handoff(&self, directory: &Path) -> Result<PathBuf> {
        self.publish_launcher(directory, "/", "home --local", "home.html", "home")
    }

    fn publish_launcher(
        &self,
        directory: &Path,
        route: &str,
        command: &str,
        file: &str,
        scope: &str,
    ) -> Result<PathBuf> {
        let host = self.host();
        let authority = self.review_authority(scope);
        let mut tmp = tempfile::NamedTempFile::new_in(directory)?;
        let nonce = Uuid::new_v4().to_string();
        let proof = self.proof(&nonce);
        let symbol = include_str!("../web/src/assets/scena-symbol-light.svg");
        let palette = include_str!("../web/src/palette.css");
        writeln!(
            tmp,
            r#"<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Open Scena</title>
<style>
{palette}
body {{ margin:0; min-height:100dvh; display:grid; place-content:center; color:var(--margin-heading); background:var(--margin-paper); text-align:center; font:1rem/1.5 system-ui,sans-serif }}
main {{ max-width:40ch; padding:24px; overflow-wrap:anywhere }}
svg {{ width:36px; height:auto }}
svg g[fill] {{ fill:currentColor }}
svg stop {{ stop-color:currentColor }}
h1 {{ font:550 1.65rem/1.12 Georgia,serif; letter-spacing:-.025em }}
</style>
<main>{symbol}<h1 id="status">Connecting to Scena…</h1>
<p hidden id="recovery">Run <code>scena {command} --no-browser</code> and open the printed link.</p></main>
<script>
(async () => {{
  try {{
    const response = await fetch("http://{host}/owner/identity/{nonce}", {{ credentials:"omit", signal:AbortSignal.timeout(4000) }});
    if (!response.ok || await response.text() !== "{proof}") throw Error();
    location.replace("http://{host}{route}#{authority}");
  }} catch {{
    document.getElementById("status").textContent = "Scena could not reconnect.";
    document.getElementById("recovery").hidden = false;
  }}
}})()
</script>"#
        )?;
        let launcher = directory.join(file);
        tmp.persist(&launcher)?;
        Ok(launcher)
    }

    pub fn publish(&self, profile: &Path) -> Result<()> {
        let mut tmp = tempfile::NamedTempFile::new_in(profile)?;
        serde_json::to_writer(&mut tmp, self)?;
        tmp.flush()?;
        tmp.persist(profile.join("owner.json"))?;
        Ok(())
    }
    async fn verified_connection(
        &self,
    ) -> Result<hyper::client::conn::http1::SendRequest<Full<Bytes>>> {
        let stream = TcpStream::connect(self.host()).await?;
        let (mut tx, connection) =
            hyper::client::conn::http1::handshake(TokioIo::new(stream)).await?;
        tokio::spawn(connection);
        let nonce = Uuid::new_v4().to_string();
        let req = Request::builder()
            .uri(format!("/owner/identity/{nonce}"))
            .header("Host", self.host())
            .body(Full::new(Bytes::new()))?;
        let answer = response_text(tx.send_request(req).await?).await?;
        ensure!(
            answer == self.proof(&nonce),
            "discovered listener failed owner verification"
        );
        Ok(tx)
    }
    pub(crate) async fn api_request(
        &self,
        method: Method,
        path: &str,
        input: Option<serde_json::Value>,
    ) -> Result<(axum::http::StatusCode, Vec<u8>)> {
        timeout(Duration::from_secs(30), async {
            let mut tx = self.verified_connection().await?;
            let request = Request::builder()
                .method(method)
                .uri(path)
                .header("Host", self.host())
                .header("Authorization", format!("Bearer {}", self.token));
            let request = match input {
                Some(input) => request
                    .header("Content-Type", "application/json")
                    .body(Full::new(Bytes::from(serde_json::to_vec(&input)?)))?,
                None => request.body(Full::new(Bytes::new()))?,
            };
            let response = tx.send_request(request).await?;
            let status = response.status();
            let bytes = Limited::new(response.into_body(), 64 * 1024 * 1024)
                .collect()
                .await
                .map_err(|error| anyhow::anyhow!("{error}"))?
                .to_bytes();
            Ok((status, bytes.to_vec()))
        })
        .await?
    }

    pub(crate) async fn api_stream(
        &self,
        path: &str,
    ) -> Result<hyper::Response<hyper::body::Incoming>> {
        let mut tx = self.verified_connection().await?;
        let request = Request::builder()
            .uri(path)
            .header("Host", self.host())
            .header("Authorization", format!("Bearer {}", self.token))
            .header("Accept", "text/event-stream")
            .body(Full::new(Bytes::new()))?;
        Ok(tx.send_request(request).await?)
    }

    pub async fn review_snapshot(&self, review: Uuid) -> Result<String> {
        timeout(Duration::from_secs(10), async {
            let mut tx = self.verified_connection().await?;
            let request = Request::builder()
                .uri(format!("/api/reviews/{review}"))
                .header("Host", self.host())
                .body(Full::new(Bytes::new()))?;
            let response = tx.send_request(request).await?;
            if !response.status().is_success() {
                return response_text(response).await;
            }
            let bytes = response.into_body().collect().await?.to_bytes();
            Ok(String::from_utf8(bytes.to_vec())?)
        })
        .await?
    }

    pub async fn operation(&self, name: &str, body: &[u8]) -> Result<String> {
        self.post(name, body, false).await
    }

    pub async fn operation_json(&self, name: &str, input: serde_json::Value) -> Result<String> {
        self.post(name, &serde_json::to_vec(&input)?, true).await
    }

    async fn send_operation(
        &self,
        name: &str,
        body: &[u8],
        json: bool,
    ) -> Result<hyper::Response<hyper::body::Incoming>> {
        let mut tx = self.verified_connection().await?;
        let req = Request::builder()
            .method(Method::POST)
            .uri(format!("/owner/{name}"))
            .header("Host", self.host())
            .header("Authorization", format!("Bearer {}", self.token));
        let req = if json {
            req.header("Content-Type", "application/json")
        } else {
            req
        };
        let req = req.body(Full::new(Bytes::copy_from_slice(body)))?;
        Ok(tx.send_request(req).await?)
    }

    async fn post(&self, name: &str, body: &[u8], json: bool) -> Result<String> {
        timeout(Duration::from_secs(10), async {
            let response = self.send_operation(name, body, json).await?;
            // A successful thread lookup returns the entire conversation.
            if !json && name.starts_with("threads/") && response.status().is_success() {
                let bytes = response.into_body().collect().await?.to_bytes();
                return Ok(String::from_utf8(bytes.to_vec())?);
            }
            response_text(response).await
        })
        .await?
    }

    pub async fn start_tunnel(&self, review: Uuid) -> Result<String> {
        use crate::quick_tunnel::StartupEvent;

        timeout(Duration::from_secs(75), async {
            let response = self.send_operation(&format!("tunnels/{review}"), b"", false).await?;
            if response.status() == axum::http::StatusCode::NOT_FOUND {
                bail!("review not found or owner needs an update; reopen the review, or run scena stop and retry");
            }
            if !response.status().is_success() {
                return response_text(response).await;
            }
            let mut body = Limited::new(response.into_body(), 32 * 1024);
            let mut pending = Vec::new();
            while let Some(frame) = body.frame().await {
                let frame = frame.map_err(|error| anyhow::anyhow!("{error}"))?;
                let Ok(bytes) = frame.into_data() else { continue };
                pending.extend_from_slice(&bytes);
                while let Some(newline) = pending.iter().position(|byte| *byte == b'\n') {
                    let event = serde_json::from_slice(&pending[..newline])?;
                    pending.drain(..=newline);
                    match event {
                        StartupEvent::Progress(message) => eprintln!("{message}"),
                        StartupEvent::Ready(origin) => return Ok(origin),
                        StartupEvent::Failed(message) => bail!("{message}"),
                    }
                }
            }
            bail!("owner closed the connection before reporting Quick Tunnel status")
        }).await.context("timed out waiting for Scena to start the Quick Tunnel")?
    }
}

async fn response_text(res: hyper::Response<hyper::body::Incoming>) -> Result<String> {
    let status = res.status();
    let bytes = Limited::new(res.into_body(), 128 * 1024)
        .collect()
        .await
        .map_err(|e| anyhow::anyhow!("{e}"))?
        .to_bytes();
    let text = String::from_utf8(bytes.to_vec())?;
    ensure!(status.is_success(), "{status}: {text}");
    Ok(text)
}

pub(crate) fn read(profile: &Path) -> Option<Owner> {
    serde_json::from_slice(&fs::read(profile.join("owner.json")).ok()?).ok()
}

async fn discover(profile: &Path) -> Option<Owner> {
    let owner = read(profile)?;
    timeout(Duration::from_millis(750), owner.verified_connection())
        .await
        .ok()?
        .ok()?;
    Some(owner)
}

pub async fn start(profile: &Path) -> Result<Owner> {
    let lock = lock_file(profile, "start.lock")?;
    lock.lock()?;
    if let Some(owner) = discover(profile).await {
        return Ok(owner);
    }
    spawn_owner(profile, &env::current_exe()?).await
}

async fn spawn_owner(profile: &Path, executable: &Path) -> Result<Owner> {
    // The service holds owner.lock through record cleanup, including foreground starts.
    let mut child = Command::new(executable)
        .env("SCENA_PROFILE", profile)
        .env("SCENA_DETACH", "1")
        .env_remove("SCENA_LISTEN")
        .env_remove("SCENA_DATABASE_URL")
        .env_remove("SCENA_DATABASE_URL_FILE")
        .arg("serve")
        .current_dir("/")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    for _ in 0..200 {
        if let Some(owner) = discover(profile).await {
            return Ok(owner);
        }
        if let Some(status) = child.try_wait()? {
            bail!("owner startup failed ({status})");
        }
        sleep(Duration::from_millis(25)).await;
    }
    bail!("owner startup timed out")
}

pub async fn stop(profile: &Path) -> Result<()> {
    let lock = lock_file(profile, "start.lock")?;
    lock.lock()?;
    let owner = discover(profile).await.context("no verified local owner")?;
    stop_owner(profile, &owner).await
}

pub async fn restart_if_running(profile: &Path, executable: &Path) -> Result<bool> {
    let lock = lock_file(profile, "start.lock")?;
    lock.lock()?;
    let Some(owner) = discover(profile).await else {
        return Ok(false);
    };
    stop_owner(profile, &owner).await?;
    // The service removes its record just before it releases the owner lock.
    lock_file(profile, "owner.lock")?.lock()?;
    spawn_owner(profile, executable).await?;
    Ok(true)
}

async fn stop_owner(profile: &Path, owner: &Owner) -> Result<()> {
    owner.operation("stop", b"").await?;
    for _ in 0..200 {
        if read(profile).is_none_or(|r| r.token != owner.token) {
            return Ok(());
        }
        sleep(Duration::from_millis(25)).await;
    }
    bail!("owner shutdown timed out")
}
