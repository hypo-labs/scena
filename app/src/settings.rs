//! What the app keeps between openings, apart from conversations. Scena keeps its own state.

use std::collections::BTreeMap;
use std::io::Write as _;
use std::os::unix::fs::{DirBuilderExt as _, PermissionsExt as _};
use std::path::{Path, PathBuf};

use anyhow::{Context as _, Result, ensure};
use serde::{Deserialize, Serialize};
use url::Url;
use yokai::chat::Choice;
use yokai::chat::team::{Member, Team};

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
    /// The agent follows the collaborate skill. The rule, if any, is added to it.
    #[serde(default)]
    pub skill: bool,
    /// The conversation that answers. A canvas has several, and one of them listens.
    #[serde(default)]
    pub talk: Option<u64>,
}

/// An agent the person works with on a canvas: a name people see there, and what it does,
/// which is what it is told. Some come with the app, and the person makes their own.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Persona {
    pub id: String,
    pub name: String,
    pub does: String,
    /// The coding agent that answers as it. None is whichever the person usually uses.
    #[serde(default)]
    pub engine: Option<String>,
    /// It starts the person's other agents on its canvas, and is told what they report.
    #[serde(default)]
    pub leads: bool,
}

impl Persona {
    /// The agent as a member of the person's team.
    pub fn member(&self) -> Member {
        Member {
            id: self.id.clone(),
            name: self.name.clone(),
            does: self.does.clone(),
            agent: self.engine.clone(),
            model: None,
            effort: None,
            leads: self.leads,
        }
    }
}

/// The agents that come with the app. Each says what is its own, when its work is done, and
/// what it leaves to the others.
const BASES: [(&str, &str); 6] = [
    (
        "orchestrator",
        include_str!("../skills/agents/orchestrator.md"),
    ),
    ("research", include_str!("../skills/agents/research.md")),
    (
        "architecture",
        include_str!("../skills/agents/architecture.md"),
    ),
    ("prototype", include_str!("../skills/agents/prototype.md")),
    ("review", include_str!("../skills/agents/review.md")),
    ("writing", include_str!("../skills/agents/writing.md")),
];

/// The agents that come with the app, as shipped. Each file is a member as Yokai reads
/// one, so the same file serves any program that keeps a team. A test holds that all of
/// them read.
pub fn bases() -> Vec<Persona> {
    let base = |(id, file): &(&str, &str)| {
        let member = Member::read(id, file).ok()?;
        Some(Persona {
            id: member.id,
            name: member.name,
            does: member.does,
            engine: member.agent,
            leads: member.leads,
        })
    };
    BASES.iter().filter_map(base).collect()
}

/// Whether an agent is one that comes with the app.
pub fn is_base(id: &str) -> bool {
    BASES.iter().any(|(base, _)| *base == id)
}

/// The skill by which the person's coding agent writes one of their agents.
pub fn agent_creator() -> &'static str {
    body(include_str!("../skills/agent-creator/SKILL.md"))
}

/// The skill the agent follows when it collaborates on a canvas by itself, as shipped.
const COLLABORATE: &str = include_str!("../skills/collaborate/SKILL.md");

/// Where the person's own copy of the skill is kept, to change how the agent collaborates.
pub fn skill_file() -> Result<PathBuf> {
    Ok(data_dir()?.join("skills/collaborate/SKILL.md"))
}

/// The person's copy of the skill, made from the shipped one the first time it is asked for.
pub fn own_skill() -> Result<PathBuf> {
    let file = skill_file()?;
    if !file.exists() {
        let folder = file.parent().context("a file needs a folder")?;
        std::fs::create_dir_all(folder)?;
        write_private(&file, COLLABORATE.as_bytes())?;
    }
    Ok(file)
}

/// The collaborate skill as the agent reads it: the person's copy if there is one, without
/// the lines that only name it.
pub fn collaborate() -> String {
    let own = skill_file()
        .ok()
        .and_then(|file| std::fs::read_to_string(file).ok());
    body(&own.unwrap_or_else(|| COLLABORATE.into())).to_string()
}

/// A skill without its front matter.
fn body(skill: &str) -> &str {
    let rest = skill
        .strip_prefix("---")
        .and_then(|rest| rest.split_once("\n---"));
    rest.map_or(skill, |(_, body)| body).trim()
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
    /// Who writes the person's agents for them, when it is not their usual coding agent.
    pub writer: Option<Choice>,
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
    /// The person's own agents, and the ones of the app that they changed, by the same id.
    pub agents: Vec<Persona>,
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
            writer: None,
            feedback: Feedback::Ask,
            listen: true,
            workspace: None,
            folders: vec![],
            hosts: vec![],
            shared: vec![],
            echoes: vec![],
            agents: vec![],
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

    /// Every agent there is: those of the app, as the person changed them, then their own.
    pub fn personas(&self) -> Vec<Persona> {
        let changed = |base: Persona| {
            let own = self.agents.iter().find(|own| own.id == base.id);
            own.cloned().unwrap_or(base)
        };
        let own = self.agents.iter().filter(|own| !is_base(&own.id));
        (bases().into_iter().map(changed))
            .chain(own.cloned())
            .collect()
    }

    /// The person's agents as the team Yokai counts with. One that cannot be a member
    /// yet, with nothing to say what it does or a name another has, is left out until the
    /// person finishes it: nobody can start it meanwhile.
    pub fn team(&self) -> Team {
        let mut members: Vec<Member> = vec![];
        for persona in self.personas() {
            let mut with = members.clone();
            with.push(persona.member());
            if Team::new(with.clone()).is_ok() {
                members = with;
            }
        }
        Team::new(members).unwrap_or_default()
    }

    pub fn persona(&self, id: &str) -> Option<Persona> {
        self.personas().into_iter().find(|persona| persona.id == id)
    }

    /// Keeps an agent as it is now: a new one, or one that was changed.
    pub fn keep_persona(&mut self, persona: Persona) {
        match self.agents.iter_mut().find(|own| own.id == persona.id) {
            Some(own) => *own = persona,
            None => self.agents.push(persona),
        }
    }

    /// Deletes one of the person's agents. One of the app's returns to how it shipped.
    pub fn drop_persona(&mut self, id: &str) {
        self.agents.retain(|own| own.id != id);
    }

    pub fn echoing(&self, canvas: &Subject) -> Option<&Echoing> {
        self.echoes.iter().find(|echoing| echoing.canvas == *canvas)
    }

    /// Sets the rule for a canvas, and whether it is listened to. Without words there is
    /// nothing to act on, so it is off.
    pub fn echo(&mut self, canvas: &Subject, rule: &str, on: bool) {
        let skill = self.echoing(canvas).is_some_and(|echoing| echoing.skill);
        self.echo_as(canvas, rule, skill, on);
    }

    /// The same, saying also whether the agent follows the collaborate skill. With the
    /// skill there is something to act on without any words.
    pub fn echo_as(&mut self, canvas: &Subject, rule: &str, skill: bool, on: bool) {
        let talk = self.echoing(canvas).and_then(|echoing| echoing.talk);
        self.echoes.retain(|echoing| echoing.canvas != *canvas);
        let rule = rule.trim().to_string();
        if skill || !rule.is_empty() {
            self.echoes.push(Echoing {
                canvas: canvas.clone(),
                on,
                rule,
                skill,
                talk,
            });
        }
    }

    /// Names the conversation that answers the echoes of a canvas.
    pub fn echo_to(&mut self, canvas: &Subject, talk: Option<u64>) {
        if let Some(echoing) = self.echoes.iter_mut().find(|e| e.canvas == *canvas) {
            echoing.talk = talk;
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
    fn the_skill_is_read_without_its_front_matter() {
        let read = body(COLLABORATE);
        assert!(read.starts_with("# Collaborate on a canvas"), "{read}");
        assert!(!read.contains("disable-model-invocation"));
        assert_eq!(body("No front matter"), "No front matter");
        // A canvas can listen with the skill alone, and loses it with neither.
        let canvas = Subject {
            place: Place::Local,
            kind: crate::scena::Kind::Canvas,
            id: uuid::Uuid::nil(),
        };
        let mut settings = Settings::default();
        settings.echo_as(&canvas, "", true, true);
        assert!(
            settings
                .echoing(&canvas)
                .is_some_and(|echoing| echoing.skill)
        );
        settings.echo(&canvas, "Also keep it short", true);
        let kept = settings.echoing(&canvas).unwrap();
        assert!(kept.skill && kept.rule == "Also keep it short");
        settings.echo_as(&canvas, "", false, true);
        assert!(settings.echoing(&canvas).is_none());
    }

    #[test]
    fn agents_are_the_apps_and_the_persons_own() {
        let mut settings = Settings::default();
        let names = |settings: &Settings| -> Vec<String> {
            let all = settings.personas();
            all.into_iter().map(|persona| persona.name).collect()
        };
        const BASES: [&str; 6] = [
            "Orchestrator",
            "Research",
            "Architecture",
            "Prototype",
            "Review",
            "Writing",
        ];
        assert_eq!(names(&settings), BASES);
        // One of them starts the others.
        let leads = settings
            .personas()
            .into_iter()
            .filter(|persona| persona.leads);
        assert_eq!(
            leads.map(|persona| persona.id).collect::<Vec<_>>(),
            ["orchestrator"]
        );
        // Each base says who it is, when its work is done and what it leaves to others.
        for base in bases() {
            assert!(base.does.starts_with("You are the **"), "{}", base.id);
            assert!(base.does.contains(" is done when "), "{}", base.id);
            assert!(!base.does.contains("\n\n\n") && base.does.len() < 900);
        }
        // One of the app's that the person changed keeps its place. Their own come after.
        let mut review = settings.persona("review").unwrap();
        review.name = "Critic".into();
        settings.keep_persona(review);
        settings.keep_persona(Persona {
            id: "x1".into(),
            name: "Data".into(),
            does: "Draw the tables.".into(),
            engine: Some("codex".into()),
            leads: false,
        });
        assert_eq!(
            names(&settings)[2..],
            ["Architecture", "Prototype", "Critic", "Writing", "Data"]
        );
        // Dropped, the app's is as it shipped and the person's own is gone.
        settings.drop_persona("review");
        settings.drop_persona("x1");
        assert_eq!(names(&settings), BASES);
        assert!(is_base("review") && !is_base("x1"));
        // They are a team for Yokai. One with nothing to say, or with a name that is
        // taken, waits outside it.
        settings.keep_persona(Persona {
            id: "x2".into(),
            name: "New agent".into(),
            does: String::new(),
            engine: None,
            leads: false,
        });
        settings.keep_persona(Persona {
            id: "x3".into(),
            name: "research".into(),
            does: "Look it up.".into(),
            engine: None,
            leads: true,
        });
        let team = settings.team();
        assert_eq!(team.members().len(), BASES.len());
        assert!(team.get("orchestrator").unwrap().leads && team.get("x2").is_none());
        assert!(team.get("x3").is_none());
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
