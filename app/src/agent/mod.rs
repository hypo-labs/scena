//! The coding agents on this Mac, started through Yokai. The agent is the person's own, with
//! their own sign-in. It runs in Yokai's macOS sandbox: it reads and writes the artifacts
//! folder and those the person added, and nothing else of theirs.

pub mod author;
mod catalog;
mod turn;

#[cfg(test)]
pub use catalog::Offer;
pub use catalog::{Catalog, effort_name};
pub use turn::{Ahead, Done, End, Heard, Order, Sight, is_seen, prepare, run};

use std::ffi::OsString;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::Duration;

use anyhow::{Context as _, Result};
use tori::{AgentLaunch, NativeAcpConnector, ResolveAgent, ToriError};
use yokai::agent_launch::RegistryResolver;
use yokai::chat::confine::{Confined, Limits};

use crate::settings::home;

/// How long an agent is kept near after an answer. The next message then waits for no start.
const KEPT: Duration = Duration::from_secs(5 * 60);

/// Where turns and Scena's commands run. It outlives them: an agent kept between turns lives
/// here.
pub fn start_runtime() -> Result<&'static tokio::runtime::Runtime> {
    static RUNTIME: OnceLock<tokio::runtime::Runtime> = OnceLock::new();
    if RUNTIME.get().is_none() {
        let made = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .thread_name("scena-work")
            .enable_all()
            .build()?;
        let _ = RUNTIME.set(made);
    }
    RUNTIME.get().context("the runtime did not start")
}

/// The PATH of the person's login shell. An app opened from the Finder has almost none.
/// Blocks for as long as the shell takes to start.
pub fn path() -> &'static OsString {
    static PATH: OnceLock<OsString> = OnceLock::new();
    PATH.get_or_init(|| {
        let own = home();
        let usual = format!(
            "/opt/homebrew/bin:/usr/local/bin:{0}/.local/bin:{0}/.cargo/bin:/usr/bin:/bin",
            own.display()
        );
        let known = std::env::var("PATH").unwrap_or_default();
        [ask_shell().unwrap_or_default(), known, usual]
            .iter()
            .filter(|part| !part.is_empty())
            .cloned()
            .collect::<Vec<_>>()
            .join(":")
            .into()
    })
}

fn ask_shell() -> Option<String> {
    let shell = std::env::var_os("SHELL").unwrap_or("/bin/zsh".into());
    let mut child = Command::new(shell)
        .args(["-lic", "printf '\\n<PATH>%s</PATH>' \"$PATH\""])
        .env("TERM", "dumb")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .ok()?;
    let mut out = child.stdout.take()?;
    let (tell, told) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut said = vec![];
        let _ = std::io::Read::read_to_end(&mut out, &mut said);
        let _ = tell.send(String::from_utf8_lossy(&said).into_owned());
    });
    // A profile may wait for an answer nobody gives.
    let said = told.recv_timeout(Duration::from_secs(6)).ok();
    let _ = child.kill();
    let _ = child.wait();
    let said = said?;
    Some(
        said.split_once("<PATH>")?
            .1
            .split_once("</PATH>")?
            .0
            .to_string(),
    )
}

fn registry() -> &'static RegistryResolver {
    static ALL: OnceLock<RegistryResolver> = OnceLock::new();
    ALL.get_or_init(|| {
        RegistryResolver::with(Some(path().clone()), koi_shared::acp_agents::agents_dir())
    })
}

/// The agents that can be started here, by the names Yokai gives them. Blocks: see [`path`].
fn installed() -> Vec<String> {
    let mut all: Vec<String> = yokai::agent_launch::offered()
        .into_iter()
        .filter(|agent| registry().resolution(agent).is_ok())
        .collect();
    all.sort_by_key(|agent| {
        ["claude", "codex"]
            .iter()
            .position(|first| agent == first)
            .unwrap_or(usize::MAX)
    });
    all
}

/// An agent's name as people write it.
pub fn name(agent: &str) -> String {
    if agent == "opencode" {
        return "OpenCode".into();
    }
    let mut letters = agent.chars();
    letters.next().map_or(String::new(), |first| {
        first.to_uppercase().chain(letters).collect()
    })
}

/// The command that signs in to an agent, for those that have one.
pub fn login(agent: &str) -> Option<&'static str> {
    Some(match agent {
        "claude" => "claude auth login",
        "codex" => "codex login",
        "cursor" => "cursor-agent login",
        "opencode" => "opencode auth login",
        _ => return None,
    })
}

/// Agents as Yokai finds them, started with the person's own PATH.
struct Found;

impl ResolveAgent for Found {
    fn resolve(&self, agent: &str) -> Result<AgentLaunch, ToriError> {
        let mut launch = registry().resolve(agent)?;
        launch
            .env
            .entry("PATH".into())
            .or_insert_with(|| path().to_string_lossy().into_owned());
        Ok(launch)
    }
}

/// The sandbox and the connector for one set of folders.
#[derive(Clone)]
struct Host {
    folders: Vec<PathBuf>,
    confined: Arc<Confined<Found>>,
    connector: NativeAcpConnector,
}

/// The host whose agents may work in `folders`. When they change, a new sandbox is made and the
/// agents kept in the old one end with it.
fn host(folders: &[PathBuf]) -> Result<Host> {
    static HOST: Mutex<Option<Host>> = Mutex::new(None);
    let mut kept = HOST.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(host) = kept.as_ref().filter(|host| host.folders == folders) {
        return Ok(host.clone());
    }
    let limits = Limits::from_env().context("there is no home folder to protect")?;
    let limits = folders
        .iter()
        .fold(limits, |limits, folder| limits.writable(folder));
    let confined = Arc::new(Confined::new(Found, limits));
    let connector = NativeAcpConnector::new(confined.clone()).keeping_agents(KEPT);
    let host = Host {
        folders: folders.into(),
        confined,
        connector,
    };
    *kept = Some(host.clone());
    Ok(host)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agents_are_named_as_people_write_them() {
        assert_eq!(
            (name("claude").as_str(), name("opencode").as_str()),
            ("Claude", "OpenCode")
        );
    }

    /// The wall itself: a program started as an agent is writes only where it was let.
    #[test]
    fn the_sandbox_holds() {
        if !yokai::chat::confine::available() {
            return;
        }
        // Outside the temporary folder, which every agent may use.
        let root = tempfile::tempdir_in(env!("CARGO_MANIFEST_DIR")).unwrap();
        let (given, other) = (root.path().join("given"), root.path().join("other"));
        std::fs::create_dir_all(&given).unwrap();
        std::fs::create_dir_all(&other).unwrap();
        let profile = Limits::new(home()).writable(&given).profile("claude", None);
        let touch = |file: PathBuf| {
            Command::new("/usr/bin/sandbox-exec")
                .args(["-p", &profile, "/usr/bin/touch"])
                .arg(file)
                .stderr(Stdio::null())
                .status()
                .unwrap()
                .success()
        };
        assert!(touch(given.canonicalize().unwrap().join("a.html")));
        assert!(!touch(other.canonicalize().unwrap().join("a.html")));
    }
}
