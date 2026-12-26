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

/// The first Scena with `--local`, `canvas` and a saved destination.
const LEAST: (u64, u64) = (0, 17);
const PATIENCE: Duration = Duration::from_secs(30);
/// A file on its way to an instance.
const UPLOAD: Duration = Duration::from_secs(120);
/// Signing in waits for a person in a browser.
const SIGN_IN: Duration = Duration::from_secs(10 * 60);

#[derive(Clone, Debug)]
pub struct Cli {
    program: PathBuf,
    pub version: String,
    /// The session the agent is seen under on a canvas. What changes with it shows there as
    /// the agent's: its cursor goes to what it drew.
    session: Option<String>,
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
            session: None,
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
            version: "0.17.0".into(),
            session: None,
        }
    }

    /// The same command line, acting as the agent that is present under `session`.
    pub fn as_agent(&self, session: Option<String>) -> Self {
        Self {
            session,
            ..self.clone()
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
        command
            .env_remove("SCENA_REMOTE")
            .env_remove("SCENA_BOARD_LINK");
        // Always said: a destination saved for the terminal is not what the app asks.
        match place {
            Place::Local => command.arg("--local"),
            Place::Host(origin) => command
                .arg("--remote")
                .arg(origin.as_str().trim_end_matches('/')),
            // The link is the key, and Scena reads it from the environment only.
            Place::Shared(link) => command.env("SCENA_BOARD_LINK", link.as_str()),
        };
        command
            .args(args)
            .env_remove("SCENA_BOARD_SESSION")
            .envs(self.session.iter().map(|s| ("SCENA_BOARD_SESSION", s)))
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
                tokio::try_join!(self.json::<Vec<Board>>(place, &["canvas", "list"]), async {
                    let answer = reqwest::get(reviews).await?.error_for_status()?;
                    Ok(answer.json::<Vec<Review>>().await?)
                })?
            }
            Place::Host(_) => tokio::try_join!(
                self.json::<Vec<Board>>(place, &["canvas", "list"]),
                self.json::<Vec<Review>>(place, &["review", "list", "--json"]),
            )?,
            // A shared link opens one canvas and nothing else.
            Place::Shared(_) => (self.json(place, &["canvas", "list"]).await?, vec![]),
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
        self.json(&Place::Local, &["home", "--no-browser", "--json"])
            .await
    }

    /// What to load for the front page of an instance.
    pub async fn open_home(&self, place: &Place) -> Result<Url> {
        match place {
            Place::Local => Ok(self.launch_home().await?.launcher_url),
            Place::Host(origin) | Place::Shared(origin) => Ok(origin.clone()),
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
            (Place::Shared(link), _) => {
                return Ok(Opened {
                    subject: subject.clone(),
                    url: link.clone(),
                    source: None,
                });
            }
            (place, Kind::Canvas) => {
                self.json(place, &["canvas", "open", &id, "--no-browser"])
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
        let made: Launchless = self
            .json(place, &["canvas", "new", "--agent", "--", title])
            .await?;
        Ok(Subject {
            place: place.clone(),
            kind: Kind::Canvas,
            id: made.id,
        })
    }

    /// Uploads an HTML file to the instance of a canvas and places it there. Only called
    /// once the person allowed it.
    pub async fn publish(&self, publish: &super::Publish) -> Result<()> {
        let file = publish
            .file
            .to_str()
            .context("that file's name cannot be read")?;
        ensure!(
            file.starts_with('/'),
            "a file is published by its full path"
        );
        let id = publish.canvas.id.to_string();
        let [x, y] = publish.spot.map(|at| at.round().to_string());
        let [w, h] = publish.sides.map(|side| side.round().to_string());
        let place = ["--x", &x, "--y", &y, "--width", &w, "--height", &h];
        let args = [&["canvas", "add", &id, file, "--agent"][..], &place].concat();
        self.run(&publish.canvas.place, &args, UPLOAD)
            .await
            .map(drop)
    }

    pub async fn read_board(&self, subject: &Subject) -> Result<Value> {
        self.json(&subject.place, &["canvas", "show", &subject.id.to_string()])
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
        self.json(&canvas.place, &["canvas", "apply", &id, path])
            .await
    }

    /// Who this profile is on an instance, or nobody. Scena answers both without failing.
    pub async fn who(&self, origin: &Url) -> Result<Option<String>> {
        let place = Place::Host(origin.clone());
        let said = self.run(&place, &["auth", "status"], PATIENCE).await?;
        Ok(signed_in_as(&String::from_utf8_lossy(&said)))
    }

    /// Signs in through the person's browser and waits for them. Scena opens the browser:
    /// the password, and the code that comes back, never pass through the app.
    pub async fn sign_in(&self, origin: &Url) -> Result<()> {
        let mut command = self.command(&Place::Host(origin.clone()), &["auth", "login"]);
        command.env_remove("SCENA_NO_BROWSER");
        let output = tokio::time::timeout(SIGN_IN, command.output())
            .await
            .context("nobody signed in")?
            .context("Scena could not be started")?;
        ensure!(
            output.status.success(),
            "{}",
            plain_error(&String::from_utf8_lossy(&output.stderr))
        );
        Ok(())
    }

    /// Begins `scena auth login` without a browser of its own, and says where the person
    /// signs in. The app shows that page itself. What is typed there stays between the page
    /// and the instance, and the code that comes back goes to Scena's command line.
    pub async fn begin_sign_in(&self, origin: &Url) -> Result<SigningIn> {
        use tokio::io::{AsyncBufReadExt as _, BufReader};
        let args = ["auth", "login", "--no-browser"];
        let mut child = self.command(&Place::Host(origin.clone()), &args).spawn()?;
        let out = child.stdout.take().context("no output")?;
        let mut lines = BufReader::new(out).lines();
        let url = tokio::time::timeout(PATIENCE, async {
            while let Some(line) = lines.next_line().await? {
                if let Some(url) = line.strip_prefix("Open ") {
                    return Ok(Url::parse(url.trim())?);
                }
            }
            anyhow::Ok(Url::parse("about:blank")?)
        })
        .await
        .context("Scena took too long to answer")??;
        if url.origin() != origin.origin() {
            // It ended without saying where: what it wrote on the way out says why.
            // One that still runs asked for somewhere else, and is not waited for.
            let _ = child.start_kill();
            let output = child.wait_with_output().await?;
            bail!("{}", plain_error(&String::from_utf8_lossy(&output.stderr)));
        }
        Ok(SigningIn {
            url,
            child,
            _lines: lines,
        })
    }

    /// Revokes this profile's credential on an instance and forgets it.
    pub async fn sign_out(&self, origin: &Url) -> Result<()> {
        self.quiet(&Place::Host(origin.clone()), &["auth", "logout"])
            .await
    }

    /// The instance saved for the terminal with `scena default set --remote`, if any.
    pub async fn saved(&self) -> Result<Option<Url>> {
        #[derive(Deserialize)]
        struct Saved {
            remote: Option<Url>,
        }
        // Asked without `--local`: that would be an answer, not a question.
        let mut asked = Command::new(&self.program);
        asked
            .args(["default", "show", "--json"])
            .env_remove("SCENA_REMOTE")
            .current_dir("/")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        let output = tokio::time::timeout(PATIENCE, asked.output())
            .await
            .context("Scena took too long to answer")??;
        let saved: Saved = serde_json::from_slice(&output.stdout)
            .context("Scena answered something this app cannot read")?;
        Ok(saved.remote.filter(|url| url.scheme() == "https"))
    }
}

/// A sign-in under way: Scena's command line waits for the person at `url`.
pub struct SigningIn {
    pub url: Url,
    child: tokio::process::Child,
    /// Kept open, so that what Scena prints as it ends has somewhere to go.
    _lines: tokio::io::Lines<tokio::io::BufReader<tokio::process::ChildStdout>>,
}

impl SigningIn {
    /// Waits for the person. It is given up when `stop` is dropped, and Scena ends with it.
    pub async fn done(mut self, stop: tokio::sync::oneshot::Receiver<()>) -> Result<()> {
        let status = tokio::select! {
            status = tokio::time::timeout(SIGN_IN, self.child.wait()) => {
                status.context("nobody signed in")??
            }
            _ = stop => bail!("the sign-in was left"),
        };
        if status.success() {
            return Ok(());
        }
        let mut said = String::new();
        if let Some(mut err) = self.child.stderr.take() {
            use tokio::io::AsyncReadExt as _;
            let _ = err.read_to_string(&mut said).await;
        }
        bail!("{}", plain_error(&said))
    }
}

/// The name in what `scena auth status` prints: `Signed in to <origin> as <name>`.
fn signed_in_as(said: &str) -> Option<String> {
    let first = said.lines().next()?.trim();
    let (_, name) = first.strip_prefix("Signed in to ")?.split_once(" as ")?;
    Some(name.trim().to_string())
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
            session: None,
        };
        let args = ["-c", "echo $$; exec sleep 60"];
        // A place that adds no words of its own to the command.
        let place = Place::Shared(Url::parse("http://100.64.0.2:4100/").unwrap());
        let mut child = cli.watching(&place, &args).spawn().unwrap();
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
        assert!(new_enough("0.17.0") && new_enough("1.0.0-alpha.1") && new_enough("0.20.0"));
        assert!(!new_enough("0.16.1") && !new_enough("unknown"));
    }

    fn asked(place: &Place) -> (Vec<String>, Option<String>) {
        let cli = Cli::nowhere();
        let command = cli.command(place, &["canvas", "list"]);
        let command = command.as_std();
        let args = command.get_args().map(|arg| arg.to_string_lossy().into());
        let link = command
            .get_envs()
            .find(|(name, _)| *name == "SCENA_BOARD_LINK")
            .and_then(|(_, value)| value.map(|v| v.to_string_lossy().into()));
        (args.collect(), link)
    }

    #[test]
    fn every_command_says_where_it_goes() {
        // A destination saved for the terminal would answer in place of this Mac otherwise.
        assert_eq!(asked(&Place::Local).0, ["--local", "canvas", "list"]);
        let host = Place::Host(Url::parse("https://reviews.example.org/").unwrap());
        let said = ["--remote", "https://reviews.example.org", "canvas", "list"];
        assert_eq!(asked(&host), (said.map(String::from).to_vec(), None));
        let link = "http://100.64.0.2:4100/boards/7e6e46d2-be67-4232-a8f0-dfa237710e11#k";
        let shared = Place::Shared(Url::parse(link).unwrap());
        let (args, key) = asked(&shared);
        assert_eq!(
            (args, key.as_deref()),
            (vec!["canvas".into(), "list".into()], Some(link))
        );
    }

    /// A stand-in for Scena that prints what `auth login` prints, then ends as `ends` says.
    fn stand_in(ends: &str) -> (tempfile::TempDir, Cli) {
        use std::os::unix::fs::PermissionsExt as _;
        let folder = tempfile::tempdir().unwrap();
        let program = folder.path().join("scena");
        let script = format!(
            "#!/bin/sh\necho 'Open https://r.example.org/auth/cli/abc'\necho Callback x\n{ends}\n"
        );
        std::fs::write(&program, script).unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        let cli = Cli {
            program,
            version: String::new(),
            session: None,
        };
        (folder, cli)
    }

    #[tokio::test]
    async fn a_sign_in_says_where_and_waits_for_the_person() {
        let origin = Url::parse("https://r.example.org/").unwrap();
        let (_folder, cli) = stand_in("sleep 0.2; echo 'Signed in'");
        let signing = cli.begin_sign_in(&origin).await.unwrap();
        assert_eq!(signing.url.as_str(), "https://r.example.org/auth/cli/abc");
        let (_stop, stopped) = tokio::sync::oneshot::channel();
        signing.done(stopped).await.unwrap();

        // What Scena says as it fails is what the person is told.
        let (_folder, cli) = stand_in("echo 'Error: CLI sign-in timed out' >&2; exit 1");
        let signing = cli.begin_sign_in(&origin).await.unwrap();
        let (_stop, stopped) = tokio::sync::oneshot::channel();
        let why = signing.done(stopped).await.unwrap_err().to_string();
        assert_eq!(why, "CLI sign-in timed out");

        // Left behind, it ends at once, and Scena with it.
        let (_folder, cli) = stand_in("exec sleep 60");
        let signing = cli.begin_sign_in(&origin).await.unwrap();
        let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
        drop(stop);
        let wait = Duration::from_secs(5);
        let left = tokio::time::timeout(wait, signing.done(stopped))
            .await
            .unwrap();
        assert!(left.is_err());

        // A sign-in page somewhere else than the instance is not shown.
        let other = Url::parse("https://elsewhere.example.org/").unwrap();
        assert!(cli.begin_sign_in(&other).await.is_err());
    }

    #[test]
    fn who_is_signed_in_is_read_from_what_scena_prints() {
        let said = "Signed in to https://r.example.org as Ada Lovelace\nUser 1\nCredential 2\n";
        assert_eq!(signed_in_as(said).as_deref(), Some("Ada Lovelace"));
        assert_eq!(signed_in_as("Signed out of https://r.example.org\n"), None);
        assert_eq!(signed_in_as(""), None);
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
