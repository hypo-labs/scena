use crate::{
    service::hosted_auth::{https_origin, secure_http, terminal_page},
    store::hosted_auth::{LOGIN_TTL, cli_challenge, random_token, valid_token},
};
use anyhow::{Context, Result, ensure};
use axum::{
    Router,
    extract::{Query, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use rustix::fs::{FlockOperation, OFlags, flock};
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    fs::OpenOptions,
    io::{Read, Write},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{net::TcpListener, sync::oneshot};

pub(crate) fn read_credential(profile: &Path, instance: &str) -> Result<Option<String>> {
    let Ok(url) = https_origin(instance) else {
        return Ok(None);
    };
    read_token(&credential_path(
        profile,
        &url.origin().ascii_serialization(),
    ))
}

fn credential_path(profile: &Path, origin: &str) -> PathBuf {
    let digest = Sha256::digest(origin.as_bytes());
    profile.join(format!("hosted-credential-{digest:x}"))
}

pub(crate) fn read_token(path: &Path) -> Result<Option<String>> {
    let file = match OpenOptions::new()
        .read(true)
        .custom_flags(OFlags::NOFOLLOW.bits() as i32)
        .open(path)
    {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error).context("opening saved hosted credential"),
    };
    let info = file.metadata()?;
    ensure!(
        info.is_file()
            && info.mode() & 0o077 == 0
            && info.nlink() == 1
            && info.uid() == rustix::process::geteuid().as_raw(),
        "hosted CLI credential must be an owner-only file"
    );
    let mut token = String::new();
    file.take(67).read_to_string(&mut token)?;
    let token = token
        .strip_suffix("\r\n")
        .or_else(|| token.strip_suffix('\n'))
        .unwrap_or(&token);
    ensure!(valid_token(token), "saved hosted CLI credential is invalid");
    Ok(Some(token.to_owned()))
}

fn lock_credentials(profile: &Path) -> Result<std::fs::File> {
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .custom_flags(OFlags::NOFOLLOW.bits() as i32)
        .open(profile.join("hosted-credentials.lock"))?;
    flock(&file, FlockOperation::LockExclusive)?;
    Ok(file)
}

fn save_token(profile: &Path, path: &Path, token: &str) -> Result<()> {
    let _guard = lock_credentials(profile)?;
    let mut staged = tempfile::NamedTempFile::new_in(profile)?;
    staged.write_all(token.as_bytes())?;
    staged.as_file().sync_all()?;
    staged
        .persist(path)
        .context("saving hosted CLI credential")?;
    std::fs::File::open(profile)?.sync_all()?;
    Ok(())
}

pub(crate) struct AuthRemote {
    origin: String,
    client: reqwest::Client,
}

#[derive(Deserialize)]
struct Session {
    user: Option<User>,
    credential_id: Option<String>,
}

#[derive(Deserialize)]
struct User {
    id: String,
    name: String,
}

#[derive(Deserialize)]
struct Flow {
    flow: String,
}

#[derive(Deserialize)]
struct Credential {
    token: String,
}

impl AuthRemote {
    pub(crate) fn new(instance: &str) -> Result<Self> {
        let origin = https_origin(instance)?.origin().ascii_serialization();
        let ca_file = std::env::var_os("SSL_CERT_FILE")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from);
        let client = secure_http(ca_file.as_deref())?;
        Ok(Self { origin, client })
    }

    pub(crate) async fn login(&self, profile: &Path, no_browser: bool) -> Result<()> {
        let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).await?;
        let address = listener.local_addr()?.to_string();
        let callback = format!("http://{address}/auth/callback");
        let verifier = random_token()?;
        let Flow { flow } = self
            .client
            .post(format!("{}/api/auth/cli/start", self.origin))
            .json(&json!({ "callback": &callback, "challenge": cli_challenge(&verifier) }))
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        ensure!(
            valid_token(&flow),
            "instance returned an invalid CLI sign-in flow"
        );
        let (sender, receiver) = oneshot::channel();
        let state = Loopback {
            address,
            flow: flow.clone(),
            sender: Mutex::new(Some(sender)),
        };
        let router = Router::new()
            .route("/auth/callback", get(loopback))
            .with_state(Arc::new(state));
        let (stop, stopped) = oneshot::channel();
        let mut task = tokio::spawn(async move {
            axum::serve(listener, router)
                .with_graceful_shutdown(async {
                    let _ = stopped.await;
                })
                .await
        });
        let browser_url = format!("{}/auth/cli/{flow}", self.origin);
        println!("Open {browser_url}");
        println!("Callback {callback}");
        std::io::stdout().flush()?;
        if !no_browser && std::env::var_os("SCENA_NO_BROWSER").is_none() {
            let opener = if cfg!(target_os = "macos") {
                "open"
            } else {
                "xdg-open"
            };
            if let Err(error) = Command::new(opener)
                .arg(&browser_url)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
            {
                eprintln!("Could not open the browser. {error}");
            }
        }
        let result = tokio::time::timeout(Duration::from_secs(LOGIN_TTL as u64), receiver).await;
        let _ = stop.send(());
        match tokio::time::timeout(Duration::from_secs(2), &mut task).await {
            Ok(result) => result??,
            Err(_) => task.abort(),
        }
        let code = result
            .context("CLI sign-in timed out")?
            .context("CLI sign-in closed")?;
        let response = self
            .client
            .post(format!("{}/api/auth/cli/exchange", self.origin))
            .json(&json!({ "flow": flow, "code": code, "verifier": verifier }))
            .send()
            .await?;
        let Credential { token } = login_response(response)?.json().await?;
        ensure!(
            valid_token(&token),
            "instance returned an invalid CLI credential"
        );
        if let Err(error) = save_token(profile, &credential_path(profile, &self.origin), &token) {
            let _ = self.revoke_token(&token).await;
            return Err(error);
        }
        println!("Signed in to {}", self.origin);
        Ok(())
    }

    async fn current_session(&self, profile: &Path) -> Result<Option<Session>> {
        let Some(token) = read_credential(profile, &self.origin)? else {
            return Ok(None);
        };
        let res = self
            .client
            .get(format!("{}/api/auth/session", self.origin))
            .bearer_auth(token)
            .send()
            .await?;
        if res.status() == StatusCode::UNAUTHORIZED {
            return Ok(None);
        }
        Ok(Some(res.error_for_status()?.json().await?))
    }

    pub(crate) async fn signed_in(&self, profile: &Path) -> Result<bool> {
        Ok(self
            .current_session(profile)
            .await?
            .is_some_and(|session| session.user.is_some() && session.credential_id.is_some()))
    }

    pub(crate) async fn status(&self, profile: &Path) -> Result<()> {
        if let Some(session) = self.current_session(profile).await?
            && let (Some(user), Some(id)) = (session.user, session.credential_id)
        {
            println!(
                "Signed in to {} as {}\nUser {}\nCredential {}",
                self.origin,
                crate::terminal::visible(&user.name),
                crate::terminal::visible(&user.id),
                crate::terminal::visible(&id)
            );
            return Ok(());
        }
        println!("Signed out of {}", self.origin);
        Ok(())
    }

    pub(crate) async fn logout(&self, profile: &Path) -> Result<()> {
        let path = credential_path(profile, &self.origin);
        if let Some(token) = read_token(&path)? {
            self.revoke_token(&token).await?;
            let _guard = lock_credentials(profile)?;
            if read_token(&path)?.as_deref() == Some(&token) {
                std::fs::remove_file(path)?;
                std::fs::File::open(profile)?.sync_all()?;
            }
        }
        println!("Signed out of {}", self.origin);
        Ok(())
    }
    async fn revoke_token(&self, token: &str) -> Result<()> {
        let response = self
            .client
            .post(format!("{}/api/auth/logout", self.origin))
            .bearer_auth(token)
            .send()
            .await?;
        ensure!(
            matches!(
                response.status(),
                StatusCode::NO_CONTENT | StatusCode::UNAUTHORIZED
            ),
            "instance rejected CLI logout ({})",
            response.status()
        );
        Ok(())
    }
}

fn login_response(response: reqwest::Response) -> Result<reqwest::Response> {
    if response.status() == StatusCode::TOO_MANY_REQUESTS
        && let Some(seconds) = response
            .headers()
            .get(header::RETRY_AFTER)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.parse::<u64>().ok())
    {
        anyhow::bail!("hosted sign-in is busy; retry after {seconds} seconds");
    }
    Ok(response.error_for_status()?)
}

struct Loopback {
    address: String,
    flow: String,
    sender: Mutex<Option<oneshot::Sender<String>>>,
}

#[derive(Deserialize)]
struct Handoff {
    flow: String,
    code: String,
}

async fn loopback(
    State(state): State<Arc<Loopback>>,
    headers: HeaderMap,
    Query(input): Query<Handoff>,
) -> Response {
    if headers
        .get(header::HOST)
        .and_then(|host| host.to_str().ok())
        != Some(state.address.as_str())
        || state.flow != input.flow
        || !valid_token(&input.code)
    {
        return StatusCode::BAD_REQUEST.into_response();
    }
    if let Some(sender) = state.sender.lock().expect("loopback sender lock").take() {
        let response = terminal_page();
        let _ = sender.send(input.code);
        return response;
    }
    StatusCode::GONE.into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn saved_credentials_are_private_and_scoped_to_canonical_https_instances() {
        let dir = tempfile::tempdir().unwrap();
        let origin = "https://scena.example.test";
        let path = credential_path(dir.path(), origin);
        let token = random_token().unwrap();
        save_token(dir.path(), &path, &token).unwrap();
        assert_eq!(path.metadata().unwrap().mode() & 0o777, 0o600);
        assert_eq!(
            read_credential(dir.path(), "https://SCENA.example.test:443/")
                .unwrap()
                .as_deref(),
            Some(token.as_str())
        );
        for other in [
            "https://scena.example.test:8443",
            "http://scena.example.test",
            "https://scena.example.test/path",
            "https://review.example.test",
        ] {
            assert!(read_credential(dir.path(), other).unwrap().is_none());
        }
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o640)).unwrap();
        assert!(read_credential(dir.path(), origin).is_err());
    }
}
