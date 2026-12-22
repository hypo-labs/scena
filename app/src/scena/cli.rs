//! Scena's own command line, the only way the app changes anything in Scena. Its local owner
//! token never reaches the app, let alone the agent.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use anyhow::{Context as _, Result, bail, ensure};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::Value;
use tokio::process::Command;
use url::Url;
use uuid::Uuid;

use super::{Item, Kind, Place, Subject};

/// The first Scena with `home` and `new`.
const LEAST: (u64, u64) = (0, 16);
const PATIENCE: Duration = Duration::from_secs(30);
/// Signing in waits for a person in a browser.
const SIGN_IN: Duration = Duration::from_secs(10 * 60);

#[derive(Clone, Debug)]
pub struct Cli {
    program: PathBuf,
    pub version: String,
}

/// A canvas or artifact ready to be shown.
#[derive(Clone, Debug, PartialEq)]
pub struct Opened {
    pub subject: Subject,
    /// What the window loads. For this Mac it is Scena's private launcher page.
    pub url: Url,
    /// The file an artifact is kept in, when it is on this Mac.
    pub source: Option<PathBuf>,
}

#[derive(Deserialize)]
struct Launch {
    launcher_url: Url,
    #[serde(default)]
    source_path: Option<PathBuf>,
    #[serde(default)]
    review_id: Option<Uuid>,
}

#[derive(Deserialize)]
struct Review {
    review: Uuid,
    title: String,
    updated_at: String,
    #[serde(default)]
    open_threads: u64,
}

#[derive(Deserialize)]
struct Board {
    id: Uuid,
    title: String,
    updated_at: String,
}

impl Cli {
    /// Finds Scena: the one `SCENA_APP_CLI` names, the one in the app's bundle, or the one on
    /// `path`.
    pub async fn find(path: &OsString) -> Result<Self> {
        let named = std::env::var_os("SCENA_APP_CLI").map(PathBuf::from);
        let bundled = std::env::current_exe()
            .ok()
            .map(|exe| exe.with_file_name("scena"));
        let program = named
            .into_iter()
            .chain(bundled)
            .chain(std::env::split_paths(path).map(|folder| folder.join("scena")))
            .find(|file| file.is_file())
            .context("Scena is not installed on this Mac")?;
        let mut cli = Self {
            program,
            version: String::new(),
        };
        let said = cli.run(&Place::Local, &["--version"], PATIENCE).await?;
        cli.version = String::from_utf8_lossy(&said)
            .trim()
            .trim_start_matches("scena ")
            .into();
        ensure!(
            new_enough(&cli.version),
            "Scena {} is too old for this app. Run scena update",
            cli.version
        );
        Ok(cli)
    }

    /// A Scena that cannot be started.
    #[cfg(test)]
    pub fn nowhere() -> Self {
        Self {
            program: "/nonexistent/scena".into(),
            version: "0.16.1".into(),
        }
    }

    /// A command that asks `place`, whatever the environment the app was opened in names.
    pub fn command(&self, place: &Place, args: &[&str]) -> Command {
        self.asked(Command::new(&self.program), place, args)
    }

    /// A command that runs until it is stopped, and that stops with this app however the app
    /// ends. Its guard holds a pipe from here: when that closes, the guard ends the command.
    pub fn watching(&self, place: &Place, args: &[&str]) -> Command {
        const GUARD: &str = r#"exec 3<&0; "$@" 3<&- </dev/null & scena=$!
{ read -r _ <&3; kill "$scena" 2>/dev/null; } & guard=$!
exec 3<&-; wait "$scena"; said=$?; kill "$guard" 2>/dev/null; exit "$said""#;
        let mut guard = Command::new("/bin/sh");
        guard.args(["-c", GUARD, "scena-guard"]).arg(&self.program);
        let mut command = self.asked(guard, place, args);
        // The guard ends by itself once the pipe is dropped with the child.
        command.stdin(Stdio::piped()).kill_on_drop(false);
        command
    }

    fn asked(&self, mut command: Command, place: &Place, args: &[&str]) -> Command {
        if let Place::Host(origin) = place {
            command
                .arg("--remote")
                .arg(origin.as_str().trim_end_matches('/'));
        }
        command
            .args(args)
            .env_remove("SCENA_REMOTE")
            .env_remove("SCENA_BOARD_LINK")
            .env_remove("SCENA_BOARD_SESSION")
            .env("SCENA_NO_BROWSER", "1")
            .current_dir("/")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        command
    }

    async fn run(&self, place: &Place, args: &[&str], patience: Duration) -> Result<Vec<u8>> {
        let output = tokio::time::timeout(patience, self.command(place, args).output())
            .await
            .context("Scena took too long to answer")?
            .context("Scena could not be started")?;
        if output.status.success() {
            return Ok(output.stdout);
        }
        let said = String::from_utf8_lossy(&output.stderr);
        bail!("{}", plain_error(&said))
    }

    pub async fn json<T: DeserializeOwned>(&self, place: &Place, args: &[&str]) -> Result<T> {
        let bytes = self.run(place, args, PATIENCE).await?;
        serde_json::from_slice(&bytes).context("Scena answered something this app cannot read")
    }

    /// A command whose output does not matter.
    pub async fn quiet(&self, place: &Place, args: &[&str]) -> Result<()> {
        self.run(place, args, PATIENCE).await.map(drop)
    }

    pub async fn list(&self, place: &Place) -> Result<Vec<Item>> {
        let (boards, reviews) = match place {
            Place::Local => {
                // The command line lists reviews of hosted instances only. This Mac's catalog
                // is the one its own Home reads.
                let home = self.home().await?;
                let reviews = home.join("api/reviews")?;
                tokio::try_join!(self.json::<Vec<Board>>(place, &["board", "list"]), async {
                    let answer = reqwest::get(reviews).await?.error_for_status()?;
                    Ok(answer.json::<Vec<Review>>().await?)
                })?
            }
            Place::Host(_) => tokio::try_join!(
                self.json::<Vec<Board>>(place, &["board", "list"]),
                self.json::<Vec<Review>>(place, &["list", "--json"]),
            )?,
        };
        let subject = |kind, id| Subject {
            place: place.clone(),
            kind,
            id,
        };
        let mut items: Vec<Item> = boards
            .into_iter()
            .map(|b| Item {
                subject: subject(Kind::Canvas, b.id),
                title: b.title,
                updated: b.updated_at,
                open_threads: 0,
            })
            .chain(reviews.into_iter().map(|r| Item {
                subject: subject(Kind::Artifact, r.review),
                title: r.title,
                updated: r.updated_at,
                open_threads: r.open_threads,
            }))
            .collect();
        items.sort_by(|a, b| b.updated.cmp(&a.updated));
        Ok(items)
    }

    /// The address of this Mac's Home, after starting its service if it was not running.
    /// Where this command line is.
    pub fn program(&self) -> &Path {
        &self.program
    }

    /// What is known of the Scena that answers on this Mac. Scena does not say which version
    /// is running, so this looks at the process: the program it was started from, and whether
    /// that file changed since. One that was updated under a running service still runs as
    /// it was.
    pub async fn service(&self) -> Result<Service> {
        let port = self
            .home()
            .await?
            .port()
            .context("Scena's Home has no port")?;
        let listening = format!("-iTCP:{port}");
        let said = printed(
            "/usr/sbin/lsof",
            &["-nP", &listening, "-sTCP:LISTEN", "-Fp"],
        )
        .await?;
        let pid = said
            .lines()
            .find_map(|line| line.strip_prefix('p'))
            .context("nothing answers where Scena's Home is")?
            .to_string();
        let program = PathBuf::from(said_by("comm=", &pid).await?);
        let running = elapsed(&said_by("etime=", &pid).await?).context("how long is not known")?;
        let changed = std::fs::metadata(&program).and_then(|file| file.modified());
        let stale = changed.is_ok_and(|changed| {
            changed
                .elapsed()
                .is_ok_and(|ago| ago + Duration::from_secs(2) < running)
        });
        let version = printed(&program.to_string_lossy(), &["--version"]).await?;
        let version = version.trim().trim_start_matches("scena ").to_string();
        Ok(Service {
            program,
            version,
            running,
            stale,
        })
    }

    async fn home(&self) -> Result<Url> {
        let home = self.launch_home().await?.home_url;
        ensure!(
            matches!(home.host_str(), Some("127.0.0.1" | "localhost")),
            "Scena's Home is not on this Mac"
        );
        Ok(home)
    }

    async fn launch_home(&self) -> Result<Home> {
        self.json(
            &Place::Local,
            &["home", "--local", "--no-browser", "--json"],
        )
        .await
    }

    /// What to load for the front page of an instance.
    pub async fn open_home(&self, place: &Place) -> Result<Url> {
        match place {
            Place::Local => Ok(self.launch_home().await?.launcher_url),
            Place::Host(origin) => Ok(origin.clone()),
        }
    }

    pub async fn open(&self, subject: &Subject) -> Result<Opened> {
        let id = subject.id.to_string();
        let launch: Launch = match (&subject.place, subject.kind) {
            (Place::Host(origin), kind) => {
                let path = if kind == Kind::Canvas {
                    "boards"
                } else {
                    "reviews"
                };
                let url = origin.join(&format!("{path}/{id}"))?;
                return Ok(Opened {
                    subject: subject.clone(),
                    url,
                    source: None,
                });
            }
            (place, Kind::Canvas) => {
                self.json(place, &["board", "open", &id, "--no-browser"])
                    .await?
            }
            (place, Kind::Artifact) => {
                self.json(place, &["open", "--review", &id, "--no-browser", "--json"])
                    .await?
            }
        };
        Ok(Opened {
            subject: subject.clone(),
            url: launch.launcher_url,
            source: launch.source_path,
        })
    }

    /// Opens an HTML file for review. The same file is always the same review.
    pub async fn open_file(&self, file: &Path) -> Result<Opened> {
        let file = file.to_str().context("that file's name cannot be read")?;
        ensure!(file.starts_with('/'), "a file is opened by its full path");
        let launch: Launch = self
            .json(&Place::Local, &["open", file, "--no-browser", "--json"])
            .await?;
        let id = launch.review_id.context("Scena did not name the review")?;
        Ok(Opened {
            subject: Subject {
                place: Place::Local,
                kind: Kind::Artifact,
                id,
            },
            url: launch.launcher_url,
            source: launch.source_path,
        })
    }

    pub async fn new_canvas(&self, place: &Place, title: &str) -> Result<Subject> {
        let made: Launchless = self.json(place, &["board", "create", "--", title]).await?;
        Ok(Subject {
            place: place.clone(),
            kind: Kind::Canvas,
            id: made.id,
        })
    }

    pub async fn read_board(&self, subject: &Subject) -> Result<Value> {
        self.json(&subject.place, &["board", "read", &subject.id.to_string()])
            .await
    }

    /// Changes a canvas in one step, on the version the change was made for.
    pub async fn apply(&self, canvas: &Subject, patch: &Value) -> Result<Value> {
        // By a file: the command reads its input whole before it answers.
        let mut file = tempfile::NamedTempFile::new()?;
        serde_json::to_writer(&mut file, patch)?;
        std::io::Write::flush(&mut file)?;
        let path = file.path().to_str().context("no temporary folder")?;
        let id = canvas.id.to_string();
        self.json(&canvas.place, &["board", "apply", &id, path])
            .await
    }

    pub async fn signed_in(&self, origin: &Url) -> bool {
        let place = Place::Host(origin.clone());
        self.run(&place, &["auth", "status"], PATIENCE)
            .await
            .is_ok()
    }

    /// Signs in through the person's browser and waits for them.
    pub async fn sign_in(&self, origin: &Url) -> Result<()> {
        self.run(&Place::Host(origin.clone()), &["auth", "login"], SIGN_IN)
            .await
            .map(drop)
    }
}

#[derive(Deserialize)]
struct Home {
    home_url: Url,
    launcher_url: Url,
}

#[derive(Deserialize)]
struct Launchless {
    id: Uuid,
}

/// The Scena that answers on this Mac, as far as its process tells.
#[derive(Clone, Debug, PartialEq)]
pub struct Service {
    pub program: PathBuf,
    /// The version of the program file now.
    pub version: String,
    pub running: Duration,
    /// The file changed after the service started: it runs an older version than this one.
    pub stale: bool,
}

/// What a short system command prints.
async fn printed(program: &str, args: &[&str]) -> Result<String> {
    let run = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .kill_on_drop(true)
        .output();
    let output = tokio::time::timeout(PATIENCE, run)
        .await
        .context("that took too long")??;
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

async fn said_by(what: &str, pid: &str) -> Result<String> {
    let found = printed("/bin/ps", &["-o", what, "-p", pid]).await?;
    ensure!(!found.is_empty(), "that process is gone");
    Ok(found)
}

/// How long `ps` says a process has run: `[[days-]hours:]minutes:seconds`.
fn elapsed(etime: &str) -> Option<Duration> {
    let (days, clock) = match etime.trim().split_once('-') {
        Some((days, clock)) => (days.parse::<u64>().ok()?, clock),
        None => (0, etime.trim()),
    };
    let mut seconds = 0;
    for part in clock.split(':') {
        seconds = seconds * 60 + part.parse::<u64>().ok()?;
    }
    Some(Duration::from_secs(days * 86_400 + seconds))
}

fn new_enough(version: &str) -> bool {
    let mut parts = version
        .split(['.', '-'])
        .map(|p| p.parse::<u64>().unwrap_or(0));
    (parts.next().unwrap_or(0), parts.next().unwrap_or(0)) >= LEAST
}

/// The first line of what went wrong, without the mark the command line puts before it.
fn plain_error(said: &str) -> String {
    let line = said.lines().map(str::trim).find(|line| !line.is_empty());
    let line = line.unwrap_or("Scena stopped without saying why");
    let line = line
        .strip_prefix("Error:")
        .or(line.strip_prefix("error:"))
        .unwrap_or(line);
    line.trim().chars().take(300).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Whether a process is there and running.
    fn alive(pid: &str) -> bool {
        let state = std::process::Command::new("/bin/ps")
            .args(["-o", "state=", "-p", pid])
            .output();
        let state = state.unwrap().stdout;
        !state.is_empty() && !state.starts_with(b"Z")
    }

    #[tokio::test]
    async fn what_listens_ends_with_its_pipe() {
        use tokio::io::{AsyncBufReadExt as _, BufReader};
        let cli = Cli {
            program: "/bin/sh".into(),
            version: String::new(),
        };
        let args = ["-c", "echo $$; exec sleep 60"];
        let mut child = cli.watching(&Place::Local, &args).spawn().unwrap();
        let pipe = child.stdin.take().unwrap();
        let out = child.stdout.take().unwrap();
        let pid = BufReader::new(out)
            .lines()
            .next_line()
            .await
            .unwrap()
            .unwrap();
        assert!(alive(&pid));
        // What is left of an app that was killed: a closed pipe.
        drop(pipe);
        tokio::time::timeout(Duration::from_secs(5), child.wait())
            .await
            .unwrap()
            .unwrap();
        assert!(!alive(&pid));
    }

    #[test]
    fn the_time_a_process_has_run_is_read() {
        let secs = |etime: &str| elapsed(etime).map(|long| long.as_secs());
        assert_eq!(secs("00:42"), Some(42));
        assert_eq!(secs(" 01:02:03"), Some(3723));
        assert_eq!(
            secs("5-23:21:19"),
            Some(5 * 86_400 + 23 * 3600 + 21 * 60 + 19)
        );
        assert_eq!(secs("soon"), None);
    }

    #[test]
    fn old_versions_are_refused() {
        assert!(new_enough("0.16.1") && new_enough("1.0.0-alpha.1") && new_enough("0.20.0"));
        assert!(!new_enough("0.13.0") && !new_enough("unknown"));
    }

    #[test]
    fn errors_are_one_plain_line() {
        assert_eq!(
            plain_error("\nError: board not found\n\nCaused by:\n  x"),
            "board not found"
        );
        assert_eq!(plain_error(""), "Scena stopped without saying why");
    }
}
