//! What the app keeps between openings, apart from conversations. Scena keeps its own state.

use std::collections::BTreeMap;
use std::io::Write as _;
use std::os::unix::fs::{DirBuilderExt as _, PermissionsExt as _};
use std::path::{Path, PathBuf};

use anyhow::{Context as _, Result, ensure};
use serde::{Deserialize, Serialize};
use url::Url;
use yokai::chat::Choice;

use crate::scena::{Place, Subject};
use crate::theme::{Appearance, Reading, Typeface};

/// What starts when a comment is sent to the agent from Scena.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Feedback {
    /// It waits in the conversation until the person hands it over.
    #[default]
    Ask,
    /// The author's own comments start at once. Those of others still wait.
    Start,
}

/// The model and effort preferred for one agent. None is the agent's own.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Liking {
    pub model: Option<String>,
    pub effort: Option<String>,
}

/// A link someone shared. It can carry a credential: this file is the owner's alone.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Shared {
    pub title: String,
    pub url: Url,
}

/// What the agent does by itself when people change a canvas, in the person's words.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Echoing {
    pub canvas: Subject,
    pub rule: String,
    /// Listening now. Off keeps the rule for the next time.
    pub on: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub appearance: Appearance,
    /// The size of text, as a share of the designed one.
    pub text_size: f32,
    pub typeface: Typeface,
    pub bolder_text: bool,
    /// Darker lines and quiet text. macOS can ask for it too.
    pub more_contrast: bool,
    pub agent: Option<String>,
    pub likings: BTreeMap<String, Liking>,
    pub feedback: Feedback,
    /// Comments sent to the agent from the open canvas or artifact reach its conversation.
    pub listen: bool,
    /// Where the agent writes artifacts.
    pub workspace: Option<PathBuf>,
    /// Other folders the person let the agent edit.
    pub folders: Vec<PathBuf>,
    pub hosts: Vec<Url>,
    pub shared: Vec<Shared>,
    /// The canvases whose echoes the agent acts on.
    pub echoes: Vec<Echoing>,
    /// Canvases of instances the agent may publish files to without asking each time.
    pub publishes: Vec<Subject>,
    /// The agent publishes files to any canvas of an instance without asking, as it would
    /// from a terminal.
    pub publish_freely: bool,
    pub place: Place,
    pub sidebar: bool,
    pub sidebar_width: f32,
    pub chat: bool,
    pub chat_width: f32,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            appearance: Appearance::System,
            text_size: 1.,
            typeface: Typeface::Scena,
            bolder_text: false,
            more_contrast: false,
            agent: None,
            likings: BTreeMap::new(),
            feedback: Feedback::Ask,
            listen: true,
            workspace: None,
            folders: vec![],
            hosts: vec![],
            shared: vec![],
            echoes: vec![],
            publishes: vec![],
            publish_freely: false,
            place: Place::Local,
            sidebar: true,
            sidebar_width: 248.,
            chat: true,
            chat_width: 392.,
        }
    }
}

impl Settings {
    /// How text is to be set. `system` is whether macOS asks for more contrast.
    pub fn reading(&self, system: bool) -> Reading {
        Reading {
            appearance: self.appearance,
            size: self.text_size,
            typeface: self.typeface,
            bolder: self.bolder_text,
            contrast: self.more_contrast || system,
        }
    }

    pub fn echoing(&self, canvas: &Subject) -> Option<&Echoing> {
        self.echoes.iter().find(|echoing| echoing.canvas == *canvas)
    }

    /// Sets the rule for a canvas, and whether it is listened to. Without words there is
    /// nothing to act on, so it is off.
    pub fn echo(&mut self, canvas: &Subject, rule: &str, on: bool) {
        self.echoes.retain(|echoing| echoing.canvas != *canvas);
        let rule = rule.trim().to_string();
        if !rule.is_empty() {
            self.echoes.push(Echoing {
                canvas: canvas.clone(),
                on,
                rule,
            });
        }
    }

    pub fn choice(&self, agent: &str) -> Choice {
        let liking = self.likings.get(agent).cloned().unwrap_or_default();
        Choice {
            agent: agent.into(),
            model: liking.model,
            effort: liking.effort,
        }
    }

    pub fn workspace(&self) -> PathBuf {
        self.workspace
            .clone()
            .unwrap_or_else(|| home().join("Scena"))
    }

    pub fn load(file: &Path) -> Self {
        match std::fs::read(file).map(|bytes| serde_json::from_slice(&bytes)) {
            Ok(Ok(settings)) => settings,
            Ok(Err(error)) => {
                // It is kept beside, never written over.
                let aside = file.with_extension("unreadable.json");
                eprintln!("scena: settings could not be read ({error}); kept as {aside:?}");
                let _ = std::fs::rename(file, aside);
                Self::default()
            }
            Err(_) => Self::default(),
        }
    }

    pub fn save(&self, file: &Path) -> Result<()> {
        write_private(file, &serde_json::to_vec_pretty(self)?)
    }
}

/// Writes a file whole or not at all, readable by its owner only.
pub fn write_private(file: &Path, bytes: &[u8]) -> Result<()> {
    let folder = file.parent().context("a file needs a folder")?;
    let mut next = tempfile::NamedTempFile::new_in(folder)?;
    next.as_file()
        .set_permissions(std::fs::Permissions::from_mode(0o600))?;
    next.write_all(bytes)?;
    next.persist(file)?;
    Ok(())
}

pub fn home() -> PathBuf {
    PathBuf::from(std::env::var_os("HOME").unwrap_or_default())
}

/// The app's own folder. `SCENA_APP_HOME` names another, for tests and trials.
pub fn data_dir() -> Result<PathBuf> {
    let folder = std::env::var_os("SCENA_APP_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| home().join("Library/Application Support/co.hypolabs.scena"));
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&folder)?;
    Ok(folder)
}

/// Whether the agent may be let into `folder`. Broad folders, and those its sandbox always
/// closes, are refused here so that the person is not told a grant that does nothing.
pub fn check_grant(folder: &Path, home: &Path) -> Result<()> {
    const CLOSED: [&str; 8] = [
        "Documents",
        "Desktop",
        "Downloads",
        "Pictures",
        "Movies",
        "Music",
        "Library",
        ".ssh",
    ];
    ensure!(folder.is_absolute(), "choose a folder on this Mac");
    ensure!(
        !home.starts_with(folder),
        "{} is too broad to share",
        folder.display()
    );
    for name in CLOSED {
        ensure!(
            !folder.starts_with(home.join(name)),
            "agents are kept out of {name}. Make a copy to work on it"
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_come_back_as_they_were_kept() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("settings.json");
        let mut settings = Settings::default();
        settings.likings.insert(
            "claude".into(),
            Liking {
                model: Some("opus".into()),
                effort: None,
            },
        );
        settings.place = Place::Host(Url::parse("https://reviews.example.org").unwrap());
        settings.save(&file).unwrap();
        assert_eq!(Settings::load(&file), settings);
        assert_eq!(
            std::fs::metadata(&file).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }

    #[test]
    fn unreadable_settings_are_kept_aside() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("settings.json");
        std::fs::write(&file, "{ not json").unwrap();
        assert_eq!(Settings::load(&file), Settings::default());
        assert!(folder.path().join("settings.unreadable.json").exists());
    }

    #[test]
    fn broad_and_private_folders_are_not_granted() {
        let home = Path::new("/Users/ada");
        for refused in [
            "/",
            "/Users",
            "/Users/ada",
            "/Users/ada/Documents/deck",
            "/Users/ada/.ssh",
        ] {
            assert!(check_grant(Path::new(refused), home).is_err(), "{refused}");
        }
        assert!(check_grant(Path::new("/Users/ada/code/shop"), home).is_ok());
    }
}
