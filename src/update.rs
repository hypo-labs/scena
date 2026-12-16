use crate::{
    owner,
    terminal::{self, Terminal, visible},
};
use anyhow::{Context, Result, ensure};
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Stdio,
};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::Command,
};

enum Skill {
    Absent,
    Managed(PathBuf),
    Installed(PathBuf),
}

fn installed(path: &Path) -> bool {
    let file = path.join("SKILL.md");
    !path.is_symlink()
        && !file.is_symlink()
        && fs::read_to_string(file).is_ok_and(|text| {
            text.lines()
                .take(12)
                .any(|line| line.trim() == "name: scena")
        })
}

fn detect(home: Option<&Path>, custom: Option<PathBuf>) -> Result<Skill> {
    let roots = if let Some(root) = custom {
        ensure!(
            root.is_absolute(),
            "SCENA_SKILLS_DIR must be an absolute path."
        );
        vec![root]
    } else if let Some(home) = home.filter(|p| p.is_absolute()) {
        [".agents/skills", ".claude/skills", ".codex/skills"]
            .map(|dir| home.join(dir))
            .to_vec()
    } else {
        return Ok(Skill::Absent);
    };
    let mut fallback = Skill::Absent;
    for root in roots {
        let path = root.join("scena");
        if !path.is_symlink() && !path.exists() {
            continue;
        }
        if root.is_symlink() || !installed(&path) || manager_owns(&root) {
            fallback = Skill::Managed(path);
            continue;
        }
        return Ok(Skill::Installed(path));
    }
    Ok(fallback)
}

fn manager_owns(root: &Path) -> bool {
    let lock = root.join("../.skill-lock.json");
    match fs::read(lock) {
        Ok(bytes) => serde_json::from_slice::<serde_json::Value>(&bytes)
            .map_or(true, |v| v["skills"].get("scena").is_some()),
        Err(e) => e.kind() != std::io::ErrorKind::NotFound,
    }
}

// Stage beside the destination so both directory renames stay on one filesystem.
fn replace(stage: tempfile::TempDir, path: &Path, profile: &Path) -> Result<()> {
    let new = stage.path().join("scena");
    ensure!(
        installed(&new)
            && new.join("assets/document/index.html").is_file()
            && new.join("assets/interactive/index.html").is_file(),
        "Incomplete Scena skill in release"
    );
    let root = path.parent().unwrap();
    ensure!(
        installed(path) && !root.is_symlink() && !manager_owns(root),
        "Skill destination changed"
    );
    // Keep one recoverable copy outside the skill, including any local edits.
    let backup = profile.join("previous-skill.tar.gz");
    let archive = tempfile::NamedTempFile::new_in(profile)?;
    let status = std::process::Command::new("tar")
        .args(["-czf", "-", "-C"])
        .arg(root)
        .arg("scena")
        .stdout(archive.as_file().try_clone()?)
        .status()?;
    ensure!(status.success(), "Could not back up the Scena skill");
    archive.persist(backup)?;
    let old = stage.path().join("previous");
    fs::rename(path, &old)?;
    if let Err(e) = fs::rename(new, path) {
        if fs::rename(&old, path).is_err() {
            anyhow::bail!(
                "Could not restore skill. Recover it from {}/previous: {e}",
                stage.keep().display()
            );
        }
        return Err(e.into());
    }
    Ok(())
}

struct Display {
    terminal: Terminal,
    interactive: bool,
    drawn: bool,
}

impl Display {
    fn show(&mut self, version: &str, cli: &str, skill: &str) {
        if self.interactive && self.drawn {
            eprint!("\x1b[3A\r\x1b[J");
        }
        let title = self.terminal.style("1;36", "Scena");
        eprintln!("  {title}   {version}\n  CLI     {cli}\n  Skill   {skill}");
        self.drawn = true;
    }
}

pub async fn run(profile: &Path) -> Result<()> {
    let executable = env::current_exe()?;
    let directory = env::var_os("SCENA_BIN_DIR")
        .filter(|d| !d.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| executable.parent().unwrap().to_owned());
    let home = env::var_os("HOME").map(PathBuf::from);
    let custom = env::var_os("SCENA_SKILLS_DIR")
        .filter(|d| !d.is_empty())
        .map(PathBuf::from);
    let skill = detect(home.as_deref(), custom)?;
    let (pending, path) = match &skill {
        Skill::Absent => ("– Absent", None),
        Skill::Managed(path) => ("– Skipped", Some(path)),
        Skill::Installed(path) => ("Found", Some(path)),
    };
    let terminal = Terminal::stderr();
    let interactive = terminal.interactive() && Terminal::stdout().interactive();
    let mut display = Display {
        terminal,
        interactive: interactive
            && rustix::termios::tcgetwinsize(std::io::stderr())
                .is_ok_and(|size| size.ws_col >= 36 && size.ws_row >= 5),
        drawn: false,
    };
    let current = env!("CARGO_PKG_VERSION");
    if interactive {
        let _ = terminal::ribbon::play(terminal).await;
    }
    eprintln!(
        "  Updating Scena will interrupt running previews and shared links for this profile."
    );
    if display.interactive {
        display.show(current, "Checking release", pending);
    }
    let installer = tempfile::NamedTempFile::new()?;
    let status = Command::new("curl")
        .args(["-fsSL", "--output"])
        .arg(installer.path())
        .arg("https://raw.githubusercontent.com/hypo-labs/scena/main/install.sh")
        .status()
        .await
        .context("could not download the Scena installer")?;
    ensure!(
        status.success(),
        "Scena installer download failed ({status})"
    );

    let mut install = Command::new("bash");
    install
        .arg(installer.path())
        .env("SCENA_BIN_DIR", &directory);
    let stage = if let Skill::Installed(path) = &skill {
        let stage = tempfile::Builder::new()
            .prefix(".scena-update-")
            .tempdir_in(path.parent().unwrap());
        if let Ok(dir) = &stage {
            install
                .arg("--with-skill")
                .env("SCENA_SKILLS_DIR", dir.path());
        }
        Some(stage)
    } else {
        None
    };
    let mut child = install
        .stdout(Stdio::piped())
        .spawn()
        .context("could not run the Scena installer with Bash")?;
    let mut lines = BufReader::new(child.stdout.take().unwrap()).split(b'\n');
    let mut version = current.to_owned();
    let mut ticks = tokio::time::interval(std::time::Duration::from_millis(120));
    ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut downloading = false;
    let mut frame = 0usize;
    loop {
        let line = tokio::select! {
            line = lines.next_segment() => line?,
            _ = ticks.tick(), if display.interactive && downloading => {
                let left = (frame % 16).abs_diff(8);
                let bar = format!("{}███{}", "░".repeat(left), "░".repeat(8-left));
                display.show(current, &terminal.style("36", &bar), pending);
                frame += 1;
                continue;
            }
        };
        let Some(line) = line else { break };
        let line = String::from_utf8_lossy(&line);
        if line.trim().starts_with("Downloading ") {
            if display.interactive {
                downloading = true;
            } else {
                eprintln!("{}", visible(&line));
            }
        }
        if let Some(next) = line.trim().strip_prefix("Installed scena ") {
            version = format!("{current} → {}", visible(next));
        }
    }
    let status = child.wait().await?;
    if !status.success() {
        eprintln!("  CLI     ! Installation failed\n  Skill   – Unchanged");
        anyhow::bail!("Scena installer failed ({status})");
    }
    let done = terminal.style("32", "✓ Updated");
    let result = match (stage, path) {
        (Some(stage), Some(path)) => {
            if display.interactive {
                display.show(&version, &done, "Updating…");
            }
            stage
                .map_err(anyhow::Error::from)
                .and_then(|dir| replace(dir, path, profile))
        }
        _ => Ok(()),
    };
    let summary = if result.is_err() {
        "! Failed"
    } else if matches!(skill, Skill::Installed(_)) {
        &done
    } else {
        pending
    };
    display.show(&version, &done, summary);
    if let Some(path) = path {
        eprintln!("          {}", visible(&path.display().to_string()));
    }
    match skill {
        Skill::Managed(_) => eprintln!("  Check the skill source or use your skill manager."),
        Skill::Installed(_) if result.is_ok() => {
            eprintln!("  Restart your agent to load the updated skill.")
        }
        _ => {}
    }
    if owner::restart_if_running(profile, &directory.join("scena"))
        .await
        .context("could not restart Scena after installation")?
    {
        eprintln!("  Scena restarted. Reopen your reviews to reconnect.");
    }
    result.context("CLI updated, but the Scena skill update failed")
}
