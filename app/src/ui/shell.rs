//! The window as a whole: where each part is, what is open in the middle, and zen.

use std::path::PathBuf;
use std::time::Duration;

use anyhow::Result;
use futures::StreamExt as _;
use gpui::{
    Animation, AnimationExt as _, AnyElement, App, Context, CursorStyle, Entity, ExternalPaths,
    FocusHandle, Focusable, FontWeight, IntoElement, KeyBinding, Menu, MenuItem, MouseButton,
    MouseMoveEvent, OsAction, PathPromptOptions, Pixels, Render, SharedString, Task, Window,
    actions, div, prelude::*,
};
use gpui_component_assets::IconName;
use url::Url;

use super::agents::{Agents, AgentsEvent};
use super::chat::{Chat, ChatEvent};
use super::preferences::{Closed, Connected, Preferences, Tab};
use super::sidebar::{Sidebar, SidebarEvent};
use super::{Margin, Over, card, heading, icon_button, small, symbol, word_button};
use crate::agent::Catalog;
use crate::library::{Library, State, html_of, work};
use crate::motion::{Motion, held};
use crate::page::{Page, PageEvent, show_window_buttons, wants_contrast};
use crate::scena::{Kind, Opened, Place, Subject, subject_of};
use crate::settings::Settings;
use crate::talk::{Row, Shelf, TalkEvent, Talks};
use crate::theme::{BODY, PANEL, TITLE};
use crate::theme::{R_SURFACE, fixed, lift, margin, px, step, wear, weight};

actions!(
    scena,
    [
        NewChat,
        NewCanvas,
        AddArtifact,
        ToggleChat,
        ToggleSidebar,
        Zen,
        StopAgent,
        OpenSettings,
        OpenAgents,
        Reload,
        OpenInBrowser,
        CloseSubject,
        Leave,
        LargerText,
        SmallerText,
        DesignedText
    ]
);

/// How many pages stay loaded, so that going back is at once.
const KEPT: usize = 4;
/// How long a page may take before it is shown as it is.
const PATIENCE: Duration = Duration::from_secs(6);
const HEAD: f32 = 52.;
const SIDEBAR: [f32; 2] = [208., 360.];
const CHAT: [f32; 2] = [320., 640.];
/// How far under its least width an edge is pulled before letting go puts the panel away.
const AWAY: f32 = 110.;
/// How long a word at the bottom of the window stays.
const SAID: Duration = Duration::from_secs(6);
const SAID_BRIEFLY: Duration = Duration::from_millis(1400);
/// The least room for Scena beside the chat.
const STAGE: f32 = 360.;
/// How far a screen rises as it comes over what is open.
const RISE: f32 = 10.;

pub fn bind(cx: &mut App) {
    cx.bind_keys([
        KeyBinding::new("cmd-n", NewChat, None),
        KeyBinding::new("cmd-shift-n", NewCanvas, None),
        KeyBinding::new("cmd-o", AddArtifact, None),
        KeyBinding::new("cmd-l", ToggleChat, None),
        KeyBinding::new("cmd-\\", ToggleSidebar, None),
        KeyBinding::new("cmd-shift-f", Zen, None),
        KeyBinding::new("cmd-.", StopAgent, None),
        KeyBinding::new("cmd-,", OpenSettings, None),
        KeyBinding::new("cmd-shift-a", OpenAgents, None),
        KeyBinding::new("cmd-r", Reload, None),
        KeyBinding::new("cmd-w", CloseSubject, None),
        KeyBinding::new("cmd-=", LargerText, None),
        KeyBinding::new("cmd-+", LargerText, None),
        KeyBinding::new("cmd--", SmallerText, None),
        KeyBinding::new("cmd-0", DesignedText, None),
        KeyBinding::new("escape", Leave, Some("Scena")),
    ]);
}

pub fn menus(quit: MenuItem) -> Vec<Menu> {
    use gpui_component::input::{Copy, Cut, Paste, Redo, SelectAll, Undo};
    vec![
        Menu::new("Scena").items([
            MenuItem::action("Settings…", OpenSettings),
            MenuItem::separator(),
            quit,
        ]),
        Menu::new("File").items([
            MenuItem::action("New Chat", NewChat),
            MenuItem::action("New Canvas", NewCanvas),
            MenuItem::action("Import HTML…", AddArtifact),
            MenuItem::separator(),
            MenuItem::action("Close", CloseSubject),
        ]),
        Menu::new("Edit").items([
            MenuItem::os_action("Undo", Undo, OsAction::Undo),
            MenuItem::os_action("Redo", Redo, OsAction::Redo),
            MenuItem::separator(),
            MenuItem::os_action("Cut", Cut, OsAction::Cut),
            MenuItem::os_action("Copy", Copy, OsAction::Copy),
            MenuItem::os_action("Paste", Paste, OsAction::Paste),
            MenuItem::os_action("Select All", SelectAll, OsAction::SelectAll),
        ]),
        Menu::new("View").items([
            MenuItem::action("Agents", OpenAgents),
            MenuItem::separator(),
            MenuItem::action("Show or Hide Sidebar", ToggleSidebar),
            MenuItem::action("Show or Hide Chat", ToggleChat),
            MenuItem::action("Zen Mode", Zen),
            MenuItem::separator(),
            MenuItem::action("Larger Text", LargerText),
            MenuItem::action("Smaller Text", SmallerText),
            MenuItem::action("Designed Size", DesignedText),
            MenuItem::separator(),
            MenuItem::action("Reload", Reload),
            MenuItem::action("Open in Browser", OpenInBrowser),
            MenuItem::separator(),
            MenuItem::action("Stop the Agent", StopAgent),
        ]),
    ]
}

/// What the middle of the window shows.
#[derive(Clone, Debug, PartialEq)]
enum Stage {
    Home,
    Subject(Subject),
    Link(Url),
    /// The sign-in of an instance, shown in place of what waits behind it.
    SignIn(Url),
}

/// What a page of `place` shows at the address it says it is at: a canvas, an artifact or
/// Home. None is somewhere that says nothing, such as a provider's sign-in.
fn shown_at(at: &Url, place: Place) -> Option<Stage> {
    // Only Scena's own pages say what is open.
    let own = match &place {
        Place::Local => matches!(at.host_str(), Some("127.0.0.1" | "localhost")),
        Place::Host(origin) => at.origin() == origin.origin(),
        Place::Shared(link) => at.origin() == link.origin(),
    };
    if !own {
        return None;
    }
    match subject_of(at) {
        Some(subject) => Some(Stage::Subject(Subject { place, ..subject })),
        None if at.path().trim_matches('/').is_empty() => Some(Stage::Home),
        None => None,
    }
}

/// How much a page is zoomed for the size of text the person chose. A canvas is not: it has
/// its own zoom, and Scena fits the words of a shape for a page that is not zoomed.
fn zoom_of(stage: &Stage, text_size: f32) -> f32 {
    let canvas = match stage {
        Stage::Subject(subject) => subject.kind == Kind::Canvas,
        Stage::Link(url) => subject_of(url).is_some_and(|subject| subject.kind == Kind::Canvas),
        Stage::Home | Stage::SignIn(_) => false,
    };
    if canvas { 1. } else { text_size }
}

struct Loaded {
    /// Its own, for as long as it lives: what it shows can change under it.
    id: u64,
    /// Where the page says it is, until that is acted on.
    at: Option<Url>,
    stage: Stage,
    page: Page,
    ready: bool,
    problem: Option<String>,
    _heard: Task<()>,
    _patience: Task<()>,
}

struct Middle {
    stage: Stage,
    source: Option<PathBuf>,
    /// Why it could not be opened at all.
    problem: Option<String>,
    _opening: Option<Task<()>>,
}

/// An instance that asks who this is before it shows what is open.
struct Door {
    stage: Stage,
    origin: Url,
    /// A sign-in is under way: here, or in the person's browser.
    signing_in: bool,
    /// Its page is shown here, in place of what waits.
    here: bool,
    why: Option<String>,
    /// Dropped with the door: Scena's command line then stops waiting.
    _stop: Option<tokio::sync::oneshot::Sender<()>>,
}

/// Why something on an instance was not opened: nobody is signed in there.
#[derive(Debug)]
struct SignedOut(Url);

impl std::fmt::Display for SignedOut {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "not signed in to {}", Place::Host(self.0.clone()).name())
    }
}

impl std::error::Error for SignedOut {}

#[derive(Clone, Copy, PartialEq)]
enum Edge {
    Sidebar,
    Chat,
}

/// An edge in the hand. Nothing is kept until it is let go.
#[derive(Clone, Copy)]
struct Drag {
    edge: Edge,
    from: Pixels,
    was: f32,
    /// The width the hand asks for, which may be beyond what the panel can have.
    wanted: f32,
}

pub struct Shell {
    pub(super) settings: Entity<Settings>,
    pub(super) library: Entity<Library>,
    pub(super) talks: Entity<Talks>,
    pub(super) sidebar: Entity<Sidebar>,
    pub(super) chat: Entity<Chat>,
    pub(super) preferences: Entity<Preferences>,
    /// The person's agents, as a place of their own.
    pub(super) agents: Entity<Agents>,
    /// That place is open, over what is in the middle and the conversation.
    /// The screen that lies over what is open: the person's agents, or the settings.
    pub(super) over: Option<Over>,
    /// The one that is drawn, also while it leaves.
    over_drawn: Over,
    middle: Option<Middle>,
    /// A file to open once Scena is found.
    waiting: Option<PathBuf>,
    /// The latest shown last.
    pages: Vec<Loaded>,
    pub(super) zen: bool,
    /// The conversation over the page, in zen.
    pub(super) whisper: bool,
    dragging: Option<Drag>,
    /// How many pages were loaded, to name the next.
    loaded: u64,
    /// What is open is on an instance this Mac is not signed in to.
    door: Option<Door>,
    /// How wide the sidebar was last drawn: it leaves as wide as it was.
    side_drawn: f32,
    notice: Option<(SharedString, Option<PathBuf>, Task<()>)>,
    /// The notice is on its way out.
    said: bool,
    pub(super) motion: Motion,
    focus: FocusHandle,
}

impl Focusable for Shell {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}

impl Shell {
    pub fn new(folder: PathBuf, shelf: Shelf, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let file = folder.join("settings.json");
        let settings = cx.new(|_| Settings::load(&file));
        wear(settings.read(cx).reading(wants_contrast()), window, cx);
        let place = settings.read(cx).place.clone();
        let catalog = cx.new(|cx| Catalog::new(folder.join("models.json"), cx));
        let library = cx.new(|cx| Library::new(place, cx));
        let talks = cx.new(|cx| {
            Talks::new(
                shelf,
                settings.clone(),
                catalog.clone(),
                library.clone(),
                cx,
            )
        });
        let preferences = cx.new(|cx| {
            Preferences::new(
                settings.clone(),
                catalog.clone(),
                library.clone(),
                window,
                cx,
            )
        });
        let sidebar =
            cx.new(|cx| Sidebar::new(settings.clone(), library.clone(), talks.clone(), cx));
        let chat = cx.new(|cx| {
            let pictures = folder.join("pictures");
            Chat::new(
                talks.clone(),
                settings.clone(),
                catalog.clone(),
                pictures,
                window,
                cx,
            )
        });

        let agents =
            cx.new(|cx| Agents::new(settings.clone(), talks.clone(), catalog.clone(), window, cx));
        cx.subscribe_in(&agents, window, |this, _, event, window, cx| {
            this.close_over(cx);
            match event {
                AgentsEvent::Close => this.focus_chat(window, cx),
                AgentsEvent::Talk(agent) => this.talk_to(agent, window, cx),
                AgentsEvent::Show(id) => this.show_talk(*id, window, cx),
            }
        })
        .detach();

        cx.observe_in(&settings, window, move |this, settings, window, cx| {
            let now = settings.read(cx).clone();
            wear(now.reading(wants_contrast()), window, cx);
            this.dress_pages(cx);
            let moved = this.library.read(cx).place != now.place;
            this.library
                .update(cx, |library, cx| library.turn_to(now.place.clone(), cx));
            // Another Scena was chosen: its Home takes the place of the last one's.
            // A canvas or an artifact that is open stays until the person leaves it.
            let at_home = (this.middle.as_ref()).is_some_and(|m| m.stage == Stage::Home);
            if moved && at_home {
                this.home(window, cx);
            }
            if let Err(error) = now.save(&file) {
                this.say(format!("Settings were not saved: {error:#}"), None, cx);
            }
            cx.notify();
        })
        .detach();
        cx.observe_window_appearance(window, |this, window, cx| {
            wear(this.settings.read(cx).reading(wants_contrast()), window, cx);
            this.dress_pages(cx);
            cx.notify();
        })
        .detach();
        cx.observe_window_activation(window, |this, window, cx| {
            // Canvases may have been made elsewhere meanwhile, and macOS set to more contrast.
            if window.is_window_active() {
                wear(this.settings.read(cx).reading(wants_contrast()), window, cx);
                this.library.update(cx, |library, cx| library.refresh(cx));
            }
        })
        .detach();
        cx.observe_in(&library, window, |this, library, window, cx| {
            if library.read(cx).cli.is_some()
                && let Some(file) = this.waiting.take()
            {
                this.open_file(file, window, cx);
            }
            cx.notify();
        })
        .detach();
        cx.subscribe_in(&talks, window, |this, _, event, window, cx| match event {
            TalkEvent::Show(subject) => this.open(subject.clone(), window, cx),
            // In zen the last words show over the page.
            TalkEvent::Drew => {
                if let Some(loaded) = this.page() {
                    loaded.page.fit();
                }
            }
            TalkEvent::Listed | TalkEvent::Turned => cx.notify(),
        })
        .detach();
        cx.subscribe_in(&sidebar, window, |this, _, event, window, cx| {
            // What the sidebar opens takes the place of the screen that lay over it.
            let stays = matches!(
                event,
                SidebarEvent::Agents
                    | SidebarEvent::Settings(_)
                    | SidebarEvent::Hide
                    | SidebarEvent::Zen
            );
            if !stays {
                this.close_over(cx);
            }
            match event {
                SidebarEvent::Open(subject) => {
                    this.open(subject.clone(), window, cx);
                    this.talks.update(cx, |talks, cx| talks.about(subject, cx));
                }
                SidebarEvent::Link(url) => this.follow(url.clone(), window, cx),
                SidebarEvent::Talk(id) => this.show_talk(*id, window, cx),
                SidebarEvent::NewTalk => this.new_chat(window, cx),
                SidebarEvent::NewCanvas => this.new_canvas(window, cx),
                SidebarEvent::AddFile => this.add_file(window, cx),
                SidebarEvent::Home => this.home(window, cx),
                SidebarEvent::Hide => this.toggle_sidebar(cx),
                SidebarEvent::Zen => this.toggle_zen(window, cx),
                // A second click on what is open goes back to the work.
                SidebarEvent::Agents if this.over == Some(Over::Agents) => {
                    this.close_over(cx);
                    this.focus_chat(window, cx);
                }
                SidebarEvent::Agents => this.open_agents(None, window, cx),
                SidebarEvent::Settings(None) if this.over == Some(Over::Settings) => {
                    this.close_over(cx);
                    this.focus_chat(window, cx);
                }
                SidebarEvent::Settings(pane) => this.open_settings(*pane, window, cx),
                SidebarEvent::SignIn(origin) => {
                    this.shut(origin.clone(), cx);
                    this.sign_in_here(window, cx);
                }
                SidebarEvent::SignOut(origin) => this.sign_out(origin.clone(), window, cx),
            }
        })
        .detach();
        // An instance that is listed and asks who this is shows its sign-in at once, where
        // its Home would be. Something else that is open stays.
        cx.observe(&library, |this, library, cx| {
            let State::SignIn(origin) = library.read(cx).state.clone() else {
                return;
            };
            let idle = (this.middle.as_ref()).is_none_or(|middle| middle.stage == Stage::Home);
            if idle {
                this.shut(origin, cx);
            }
        })
        .detach();
        cx.subscribe_in(
            &preferences,
            window,
            |this, _, connected: &Connected, window, cx| {
                // What was just connected is what the person wants to see.
                this.close_over(cx);
                this.follow(connected.0.clone(), window, cx);
            },
        )
        .detach();
        cx.subscribe_in(&preferences, window, |this, _, _: &Closed, window, cx| {
            this.close_over(cx);
            this.focus_chat(window, cx);
        })
        .detach();
        cx.subscribe_in(&chat, window, |this, _, event, window, cx| match event {
            ChatEvent::Hide => this.toggle_chat(window, cx),
            ChatEvent::New => {
                let beside = this.subject();
                this.talks.update(cx, |talks, cx| talks.begin(beside, cx));
                this.focus_chat(window, cx);
            }
            ChatEvent::Show(id) => this.show_talk(*id, window, cx),
            ChatEvent::Agents => {
                // On the one this conversation is, when it is one of them.
                let agent = this.talks.read(cx);
                let agent = agent.part(agent.front).and_then(|part| part.agent.clone());
                let agent = agent.or_else(|| {
                    let all = this.settings.read(cx).personas();
                    all.first().map(|persona| persona.id.clone())
                });
                this.open_agents(agent, window, cx);
            }
            ChatEvent::File(file) => this.open_file(file.clone(), window, cx),
        })
        .detach();

        let this = Self {
            settings,
            library,
            talks,
            sidebar,
            chat,
            preferences,
            agents,
            over: None,
            over_drawn: Over::Agents,
            middle: None,
            waiting: None,
            pages: vec![],
            zen: false,
            whisper: false,
            dragging: None,
            loaded: 0,
            door: None,
            side_drawn: SIDEBAR[0],
            notice: None,
            said: false,
            motion: Motion::default(),
            focus: cx.focus_handle(),
        };
        this.focus_chat(window, cx);
        this
    }

    /// Shows a subject as if it were open. No page is drawn: there is no window in a test.
    #[cfg(test)]
    pub fn pretend(
        &mut self,
        subject: Option<Subject>,
        problem: Option<String>,
        cx: &mut Context<Self>,
    ) {
        self.middle = subject.map(|subject| Middle {
            stage: Stage::Subject(subject),
            source: None,
            problem,
            _opening: None,
        });
        cx.notify();
    }

    pub fn close(&mut self, cx: &mut Context<Self>) {
        self.talks.update(cx, |talks, _| talks.close());
    }

    fn focus_chat(&self, window: &mut Window, cx: &mut Context<Self>) {
        window.focus(&self.chat.focus_handle(cx), cx);
    }

    /// Says something for a moment, with a file to show when there is one.
    fn say(&mut self, words: String, file: Option<PathBuf>, cx: &mut Context<Self>) {
        self.say_for(SAID, words, file, cx);
    }

    fn say_for(
        &mut self,
        long: Duration,
        words: String,
        file: Option<PathBuf>,
        cx: &mut Context<Self>,
    ) {
        let gone = cx.spawn(async move |this, cx| {
            cx.background_executor().timer(long).await;
            // It stays as it is while it fades.
            let _ = this.update(cx, |this: &mut Self, cx| {
                this.said = false;
                cx.notify();
            });
        });
        self.notice = Some((words.into(), file, gone));
        self.said = true;
        cx.notify();
    }

    /// Sets text a step larger or smaller, or as it was designed.
    pub(super) fn resize_text(&mut self, larger: Option<bool>, cx: &mut Context<Self>) {
        let now = self.settings.read(cx).text_size;
        let next = match larger {
            Some(larger) => step(now, larger),
            None => Some(1.),
        };
        let says = match (next, larger) {
            (Some(next), _) => format!("Text at {:.0}%", next * 100.),
            (None, Some(true)) => "Text is as large as it gets".into(),
            (None, _) => "Text is as small as it gets".into(),
        };
        if let Some(next) = next.filter(|next| *next != now) {
            self.settings.update(cx, |settings, cx| {
                settings.text_size = next;
                cx.notify();
            });
        }
        self.say_for(SAID_BRIEFLY, says, None, cx);
    }

    /// Covers the middle at once. It clears when what comes next is ready.
    fn cover(&mut self) {
        self.motion.jump("curtain", 1.);
    }

    // ---- What is open ------------------------------------------------------------------------

    fn subject(&self) -> Option<Subject> {
        match &self.middle.as_ref()?.stage {
            Stage::Subject(subject) => Some(subject.clone()),
            // A sign-in is a page of its own, never what the middle is about.
            Stage::Home | Stage::SignIn(_) => None,
            Stage::Link(url) => subject_of(url),
        }
    }

    fn page(&self) -> Option<&Loaded> {
        let stage = &self.middle.as_ref()?.stage;
        self.pages.iter().find(|loaded| loaded.stage == *stage)
    }

    fn open(&mut self, subject: Subject, window: &mut Window, cx: &mut Context<Self>) {
        let stage = Stage::Subject(subject.clone());
        if self
            .middle
            .as_ref()
            .is_some_and(|m| m.stage == stage && m.problem.is_none())
        {
            return;
        }
        self.sidebar.update(cx, |sidebar, cx| {
            sidebar.open = Some(subject.clone());
            cx.notify();
        });
        let Some(cli) = self.library.read(cx).cli.clone() else {
            return;
        };
        // The instance that is listed already said who this is: it is not asked again.
        let library = self.library.read(cx);
        let known = library.place == subject.place && library.who.is_some();
        let opened = async move {
            // An instance that signs people in is asked first who this Mac is there. The
            // page would open without it, but the agent could not read or draw.
            if let Place::Host(origin) = &subject.place
                && !known
                && origin.scheme() == "https"
                && cli.who(origin).await?.is_none()
            {
                return Err(SignedOut(origin.clone()).into());
            }
            cli.open(&subject).await
        };
        self.fetch(stage, opened, window, cx);
    }

    /// Shuts what is open behind a sign-in, for a picture of it.
    #[cfg(test)]
    pub(super) fn stage_door(&mut self, origin: Url) {
        if let Some(middle) = &mut self.middle {
            middle.problem = Some(String::new());
            self.door = Some(Door {
                stage: middle.stage.clone(),
                origin,
                signing_in: false,
                here: false,
                why: None,
                _stop: None,
            });
        }
    }

    /// Brings one of the person's agents in front, on what is open: the conversation that
    /// is it there, or a new one. What is open stays open.
    fn talk_to(&mut self, agent: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(persona) = self.settings.read(cx).persona(agent) else {
            return;
        };
        let beside = self.subject();
        let there = self.talks.update(cx, |talks, cx| {
            // The lists of what is beside follow what is open, before the agent is looked for.
            if talks.beside != beside {
                talks.begin(beside.clone(), cx);
            }
            let there = talks.talk_as(&persona.id);
            if there.is_none() {
                talks.begin_as(&persona, cx);
            }
            there
        });
        if let Some(id) = there {
            self.talks.update(cx, |talks, cx| talks.show(id, cx));
        }
        self.settings.update(cx, |settings, cx| {
            if !settings.chat {
                settings.chat = true;
                cx.notify();
            }
        });
        self.focus_chat(window, cx);
        cx.notify();
    }

    /// Opens the person's agents on one of them, or where the person left them. They lie
    /// over what is open, which stays as it is behind them.
    pub(super) fn open_agents(
        &mut self,
        agent: Option<String>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.agents.update(cx, |agents, cx| match agent {
            Some(agent) => agents.open(Some(agent), window, cx),
            None => agents.resume(window, cx),
        });
        self.lay_over(Over::Agents, window, cx);
        window.focus(&self.agents.focus_handle(cx), cx);
    }

    /// Opens the settings on a pane, or on the one last looked at.
    pub(super) fn open_settings(
        &mut self,
        pane: Option<Tab>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let opening = self.over != Some(Over::Settings);
        self.preferences.update(cx, |preferences, cx| {
            if let Some(pane) = pane {
                preferences.tab = pane;
            }
            if opening {
                preferences.opened(cx);
            }
            cx.notify();
        });
        self.lay_over(Over::Settings, window, cx);
        window.focus(&self.focus, cx);
    }

    /// Lays a screen over what is open. Zen has no room for one, so it ends.
    fn lay_over(&mut self, over: Over, window: &mut Window, cx: &mut Context<Self>) {
        if self.zen {
            (self.zen, self.whisper) = (false, false);
            show_window_buttons(true, window);
        }
        // One screen after another changes at once: only the first comes in.
        if self.over.is_some() && self.over != Some(over) {
            self.motion.jump("over", 1.);
        }
        (self.over, self.over_drawn) = (Some(over), over);
        self.sidebar.update(cx, |sidebar, cx| {
            sidebar.over = Some(over);
            cx.notify();
        });
        cx.notify();
    }

    /// Lays a screen over what is open, or takes it away, as a picture needs it.
    #[cfg(test)]
    pub(super) fn stage_over(&mut self, over: Option<Over>, cx: &mut Context<Self>) {
        self.over = over;
        self.over_drawn = over.unwrap_or(self.over_drawn);
        self.sidebar.update(cx, |sidebar, cx| {
            sidebar.over = over;
            cx.notify();
        });
        cx.notify();
    }

    /// Back to what is open.
    pub(super) fn close_over(&mut self, cx: &mut Context<Self>) {
        if self.over.take().is_none() {
            return;
        }
        self.sidebar.update(cx, |sidebar, cx| {
            sidebar.over = None;
            cx.notify();
        });
        cx.notify();
    }

    /// Puts the sign-in of an instance where its Home would be.
    fn shut(&mut self, origin: Url, cx: &mut Context<Self>) {
        if self.door.as_ref().is_some_and(|door| door.origin == origin) {
            return;
        }
        self.sidebar.update(cx, |sidebar, _| sidebar.open = None);
        self.pages.retain(|loaded| loaded.stage != Stage::Home);
        self.middle = Some(Middle {
            stage: Stage::Home,
            source: None,
            // Nothing to wait for: the door shows in place of the page.
            problem: Some(String::new()),
            _opening: None,
        });
        self.door = Some(Door {
            stage: Stage::Home,
            origin,
            signing_in: false,
            here: false,
            why: None,
            _stop: None,
        });
        cx.notify();
    }

    /// Signs out of an instance everywhere in this app: Scena's command line revokes its
    /// credential, which the agent used, and the pages forget their session.
    fn sign_out(&mut self, origin: Url, window: &mut Window, cx: &mut Context<Self>) {
        let Some(cli) = self.library.read(cx).cli.clone() else {
            return;
        };
        let place = Place::Host(origin.clone());
        // Its pages go first: they would keep showing what the person may no longer see.
        self.pages.retain(|loaded| match &loaded.stage {
            Stage::Subject(subject) => subject.place != place,
            Stage::Home | Stage::Link(_) | Stage::SignIn(_) => false,
        });
        if let Some(host) = origin.host_str()
            && let Err(error) = crate::page::forget(host)
        {
            eprintln!("scena: {error:#}");
        }
        cx.spawn_in(window, async move |this, cx| {
            let asked = origin.clone();
            let done = work(async move { cli.sign_out(&asked).await }).await;
            let _ = this.update_in(cx, |this, _, cx| {
                if let Err(error) = done {
                    this.say(format!("Sign-out did not finish: {error:#}"), None, cx);
                }
                this.library.update(cx, |library, cx| library.refresh(cx));
                this.shut(origin, cx);
            });
        })
        .detach();
    }

    /// Signs in to the instance of what is open, on its own page shown here. Scena's command
    /// line begins the sign-in and waits for it, so one sign-in serves the page and the agent:
    /// the provider remembers the person when the page asks next.
    fn sign_in_here(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let cli = self.library.read(cx).cli.clone();
        let (Some(cli), Some(door)) = (cli, self.door.as_mut()) else {
            return;
        };
        let (stop, stopped) = tokio::sync::oneshot::channel();
        (door.signing_in, door.here, door.why) = (true, false, None);
        door._stop = Some(stop);
        let origin = door.origin.clone();
        cx.spawn_in(window, async move |this, cx| {
            let asked = origin.clone();
            let begun = work(async move { cli.begin_sign_in(&asked).await }).await;
            let signing = match begun {
                Ok(signing) => signing,
                Err(error) => {
                    let _ = this.update_in(cx, |this, window, cx| {
                        this.signed_in(&origin, Err(error), window, cx);
                    });
                    return;
                }
            };
            let shown = this.update_in(cx, |this, window, cx| {
                let stage = Stage::SignIn(origin.clone());
                this.pages.retain(|loaded| loaded.stage != stage);
                this.load(stage.clone(), &signing.url, window, cx);
                if let Some(loaded) = this.pages.iter().find(|loaded| loaded.stage == stage) {
                    loaded.page.roam();
                }
                if let Some(door) = this.door.as_mut().filter(|door| door.origin == origin) {
                    door.here = true;
                }
                cx.notify();
            });
            if shown.is_err() {
                return;
            }
            let done = work(signing.done(stopped)).await;
            let _ = this.update_in(cx, |this, window, cx| {
                this.signed_in(&origin, done, window, cx);
            });
        })
        .detach();
        cx.notify();
    }

    /// Signs in with `scena auth login` in the person's own browser: for an instance whose
    /// provider does not sign people in inside another app. The agent can then read and draw.
    /// The page here still asks, because a browser's session is not this app's.
    fn sign_in(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let cli = self.library.read(cx).cli.clone();
        let (Some(cli), Some(door)) = (cli, self.door.as_mut()) else {
            return;
        };
        (door.signing_in, door.here, door.why) = (true, false, None);
        door._stop = None;
        let origin = door.origin.clone();
        self.pages
            .retain(|loaded| loaded.stage != Stage::SignIn(origin.clone()));
        cx.spawn_in(window, async move |this, cx| {
            let asked = origin.clone();
            let done = work(async move { cli.sign_in(&asked).await }).await;
            let _ = this.update_in(cx, |this, window, cx| {
                this.signed_in(&origin, done, window, cx);
            });
        })
        .detach();
        cx.notify();
    }

    /// A sign-in ended. Done well, the instance is listed and what waited opens.
    fn signed_in(
        &mut self,
        origin: &Url,
        done: Result<()>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(door) = self.door.as_mut().filter(|door| door.origin == *origin) else {
            return;
        };
        (door.signing_in, door.here, door._stop) = (false, false, None);
        self.pages
            .retain(|loaded| loaded.stage != Stage::SignIn(origin.clone()));
        match done {
            Ok(()) => {
                self.settings.update(cx, |settings, cx| {
                    if !settings.hosts.contains(origin) {
                        settings.hosts.push(origin.clone());
                    }
                    settings.place = Place::Host(origin.clone());
                    cx.notify();
                });
                // Not "sign in" any more, before the lists are read again.
                self.library.update(cx, |library, cx| {
                    library.state = State::Loading;
                    library.refresh(cx);
                });
                self.reload(window, cx);
            }
            Err(error) => {
                if let Some(door) = self.door.as_mut() {
                    door.why = Some(format!("Sign-in did not finish: {error:#}"));
                }
            }
        }
        cx.notify();
    }

    /// Leaves a sign-in that is under way, back to the choice of how to sign in.
    fn leave_sign_in(&mut self, cx: &mut Context<Self>) {
        if let Some(door) = self.door.as_mut() {
            (door.signing_in, door.here, door._stop) = (false, false, None);
            let stage = Stage::SignIn(door.origin.clone());
            self.pages.retain(|loaded| loaded.stage != stage);
        }
        cx.notify();
    }

    /// Shows a stage at once, with its page if that is still loaded, and asks Scena for it.
    fn fetch(
        &mut self,
        stage: Stage,
        opened: impl Future<Output = Result<Opened>> + Send + 'static,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.cover();
        self.door = None;
        let expected = stage.clone();
        let opening = cx.spawn_in(window, async move |this, cx| {
            let opened = work(opened).await;
            let _ = this.update_in(cx, |this, window, cx| {
                let Some(middle) = this.middle.as_mut().filter(|m| m.stage == expected) else {
                    return;
                };
                match opened {
                    Err(error) if error.is::<SignedOut>() => {
                        let origin = match error.downcast_ref::<SignedOut>() {
                            Some(SignedOut(origin)) => origin.clone(),
                            None => return,
                        };
                        // Nothing to wait for: the door shows in place of the page.
                        middle.problem = Some(String::new());
                        this.door = Some(Door {
                            stage: expected,
                            origin,
                            signing_in: false,
                            here: false,
                            why: None,
                            _stop: None,
                        });
                    }
                    Ok(opened) => {
                        middle.source = opened.source;
                        this.load(expected, &opened.url, window, cx);
                        this.look_outside(cx);
                    }
                    Err(error) => middle.problem = Some(format!("{error:#}")),
                }
                cx.notify();
            });
        });
        self.middle = Some(Middle {
            stage,
            source: None,
            problem: None,
            _opening: Some(opening),
        });
        self.look_outside(cx);
        cx.notify();
    }

    fn load(&mut self, stage: Stage, url: &Url, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(at) = self.pages.iter().position(|loaded| loaded.stage == stage) {
            let loaded = self.pages.remove(at);
            // A page that works keeps its place: where it was scrolled, what was selected.
            if loaded.problem.is_none() {
                self.pages.push(loaded);
                self.look_at_page(cx);
                return;
            }
        }
        let m = margin(cx);
        let (page, mut told) = match Page::open(url, m.dark, m.paper, window, cx) {
            Ok(opened) => opened,
            Err(error) => {
                if let Some(middle) = &mut self.middle {
                    middle.problem = Some(format!("{error:#}"));
                }
                return;
            }
        };
        page.zoom(zoom_of(&stage, self.settings.read(cx).text_size));
        // These work whatever the page does with the keys. The rest are the page's first.
        page.view.reserve_action::<Zen>();
        page.view.reserve_action::<ToggleChat>();
        page.view.reserve_action::<ToggleSidebar>();
        self.loaded += 1;
        let id = self.loaded;
        let heard = cx.spawn_in(window, async move |this, cx| {
            while let Some(event) = told.next().await {
                let heard = this.update_in(cx, |this, window, cx| {
                    this.heard(id, event, window, cx);
                });
                if heard.is_err() {
                    return;
                }
            }
        });
        let patience = self.patience(id, cx);
        self.pages.push(Loaded {
            _patience: patience,
            id,
            at: None,
            stage,
            page,
            ready: false,
            problem: None,
            _heard: heard,
        });
        if self.pages.len() > KEPT {
            self.pages.remove(0);
        }
        self.look_at_page(cx);
    }

    /// A page that never says it is ready is shown all the same.
    fn patience(&self, id: u64, cx: &mut Context<Self>) -> Task<()> {
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(PATIENCE).await;
            let _ = this.update(cx, |this, cx| {
                let waiting = |loaded: &&mut Loaded| loaded.id == id && !loaded.ready;
                if let Some(loaded) = this.pages.iter_mut().find(waiting) {
                    eprintln!("scena: a page did not say it was ready, and is shown as it is");
                    loaded.ready = true;
                    cx.notify();
                }
            });
        })
    }

    /// The page went somewhere by itself: from Home to a canvas, to an artifact,
    /// or back. It is the same page, so it is kept, and what the window, the sidebar and
    /// the conversation take to be open follows it.
    fn follow_page(&mut self, id: u64, window: &mut Window, cx: &mut Context<Self>) {
        let Some(loaded) = self.pages.iter_mut().find(|loaded| loaded.id == id) else {
            return;
        };
        // On its way somewhere, a page passes through addresses it does not stay at.
        if !loaded.ready {
            return;
        }
        let (Some(at), of) = (loaded.at.take(), loaded.stage.clone()) else {
            return;
        };
        let place = match &of {
            Stage::Subject(subject) => subject.place.clone(),
            Stage::Home => self.library.read(cx).place.clone(),
            Stage::Link(_) | Stage::SignIn(_) => return,
        };
        let Some(next) = shown_at(&at, place) else {
            return;
        };
        if next == of {
            return;
        }
        let showing = self.middle.as_ref().is_some_and(|m| m.stage == of);
        // An artifact of this Mac has a file, which Scena names when it is opened.
        if let Stage::Subject(subject) = &next
            && subject.kind == Kind::Artifact
            && subject.place == Place::Local
        {
            self.pages.retain(|loaded| loaded.id != id);
            if showing {
                self.open(subject.clone(), window, cx);
                self.talks.update(cx, |talks, cx| talks.about(subject, cx));
            }
            return;
        }
        self.pages
            .retain(|loaded| loaded.id == id || loaded.stage != next);
        let size = self.settings.read(cx).text_size;
        if let Some(loaded) = self.pages.iter_mut().find(|loaded| loaded.id == id) {
            loaded.stage = next.clone();
            loaded.page.zoom(zoom_of(&next, size));
        }
        if !showing {
            return;
        }
        self.door = None;
        if let Some(middle) = &mut self.middle {
            (middle.stage, middle.source, middle.problem) = (next.clone(), None, None);
        }
        let shown = match &next {
            Stage::Subject(subject) => Some(subject.clone()),
            _ => None,
        };
        self.sidebar.update(cx, |sidebar, cx| {
            sidebar.open = shown.clone();
            cx.notify();
        });
        self.talks.update(cx, |talks, cx| match &shown {
            Some(subject) => talks.about(subject, cx),
            None => talks.begin(None, cx),
        });
        self.look_outside(cx);
        cx.notify();
    }

    fn heard(&mut self, id: u64, event: PageEvent, window: &mut Window, cx: &mut Context<Self>) {
        let patience = (event == PageEvent::Loading).then(|| self.patience(id, cx));
        let Some(loaded) = self.pages.iter_mut().find(|loaded| loaded.id == id) else {
            return;
        };
        let of = &loaded.stage.clone();
        if let Some(patience) = patience {
            loaded._patience = patience;
        }
        match event {
            PageEvent::Loading => loaded.ready = false,
            PageEvent::Selected(selected) => {
                if self
                    .middle
                    .as_ref()
                    .is_some_and(|middle| middle.stage == *of)
                {
                    self.talks
                        .update(cx, |talks, cx| talks.select(selected, cx));
                }
                return;
            }
            // The sidebar says what Home says, also after a deletion there.
            PageEvent::Listed => {
                self.library.update(cx, |library, cx| library.refresh(cx));
                return;
            }
            PageEvent::Ready => {
                (loaded.ready, loaded.problem) = (true, None);
                self.follow_page(id, window, cx);
            }
            PageEvent::Went(at) => {
                loaded.at = Some(at);
                self.follow_page(id, window, cx);
            }
            PageEvent::Failed(why) => loaded.problem = Some(why),
            PageEvent::Open(url) => {
                // Another canvas or artifact of the same Scena opens here.
                let own = loaded
                    .page
                    .address()
                    .is_some_and(|here| here.origin() == url.origin());
                match subject_of(&url).filter(|_| own) {
                    Some(mut subject) => {
                        if let Stage::Subject(from) = of {
                            subject.place = from.place.clone();
                        } else if *of == Stage::Home {
                            subject.place = self.library.read(cx).place.clone();
                        }
                        self.open(subject.clone(), window, cx);
                        self.talks.update(cx, |talks, cx| talks.about(&subject, cx));
                    }
                    None if matches!(url.scheme(), "http" | "https" | "mailto") => {
                        cx.open_url(url.as_str());
                    }
                    None => {}
                }
            }
            PageEvent::Downloaded(file) => {
                let name = file
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned();
                self.say(format!("{name} is in Downloads"), Some(file), cx);
            }
        }
        cx.notify();
    }

    /// Gives the conversation eyes for the page that is open, and forgets those of the last.
    fn look_at_page(&mut self, cx: &mut Context<Self>) {
        let eye = self.page().map(|loaded| loaded.page.eye());
        self.talks.update(cx, |talks, cx| {
            talks.eye = eye;
            talks.select(vec![], cx);
        });
    }

    /// Whether the open artifact's file is one the agent may write. The chat says so if not.
    fn look_outside(&mut self, cx: &mut Context<Self>) {
        self.look_at_page(cx);
        let settings = self.settings.read(cx);
        let real = |folder: &PathBuf| folder.canonicalize().unwrap_or(folder.clone());
        let given = [settings.workspace()];
        let given: Vec<PathBuf> = given.iter().chain(&settings.folders).map(real).collect();
        let outside = self
            .middle
            .as_ref()
            .and_then(|middle| middle.source.clone())
            .filter(|file| !given.iter().any(|folder| real(file).starts_with(folder)));
        self.chat.update(cx, |chat, cx| {
            chat.outside = outside;
            cx.notify();
        });
    }

    /// Opens the page among files given from outside, as soon as Scena is found.
    pub fn open_files(&mut self, files: Vec<PathBuf>, window: &mut Window, cx: &mut Context<Self>) {
        let Some(file) = html_of(&files) else { return };
        if self.library.read(cx).cli.is_some() {
            return self.open_file(file, window, cx);
        }
        self.waiting = Some(file);
    }

    fn open_file(&mut self, file: PathBuf, window: &mut Window, cx: &mut Context<Self>) {
        let Some(cli) = self.library.read(cx).cli.clone() else {
            return;
        };
        cx.spawn_in(window, async move |this, cx| {
            let opened = work(async move { cli.open_file(&file).await }).await;
            let _ = this.update_in(cx, |this, window, cx| match opened {
                Ok(opened) => {
                    this.library.update(cx, |library, cx| library.refresh(cx));
                    this.open(opened.subject.clone(), window, cx);
                    this.talks
                        .update(cx, |talks, cx| talks.about(&opened.subject, cx));
                }
                Err(error) => this.say(format!("{error:#}"), None, cx),
            });
        })
        .detach();
    }

    fn add_file(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let asked = cx.prompt_for_paths(PathPromptOptions {
            files: true,
            directories: false,
            multiple: false,
            prompt: Some("Open".into()),
        });
        cx.spawn_in(window, async move |this, cx| {
            let Ok(Ok(Some(files))) = asked.await else {
                return;
            };
            let _ = this.update_in(cx, |this, window, cx| match html_of(&files) {
                Some(file) => this.open_file(file, window, cx),
                None => this.say("Choose an HTML file".into(), None, cx),
            });
        })
        .detach();
    }

    fn new_canvas(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let library = self.library.read(cx);
        let (Some(cli), place) = (library.cli.clone(), library.place.clone()) else {
            return;
        };
        cx.spawn_in(window, async move |this, cx| {
            let made = work(async move { cli.new_canvas(&place, "Untitled canvas").await }).await;
            let _ = this.update_in(cx, |this, window, cx| match made {
                Ok(subject) => {
                    this.library.update(cx, |library, cx| library.refresh(cx));
                    this.open(subject.clone(), window, cx);
                    this.talks
                        .update(cx, |talks, cx| talks.begin(Some(subject), cx));
                }
                Err(error) => this.say(format!("{error:#}"), None, cx),
            });
        })
        .detach();
    }

    /// Scena's own Home, where canvases and artifacts are renamed and deleted.
    fn home(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let library = self.library.read(cx);
        let (Some(cli), place) = (library.cli.clone(), library.place.clone()) else {
            return;
        };
        self.sidebar.update(cx, |sidebar, _| sidebar.open = None);
        // The page of another Scena is not this one's.
        self.pages.retain(|loaded| loaded.stage != Stage::Home);
        let opened = async move { cli.open_home(&place).await };
        self.middle = None;
        self.fetch_home(opened, window, cx);
        self.talks.update(cx, |talks, cx| talks.begin(None, cx));
    }

    fn fetch_home(
        &mut self,
        url: impl Future<Output = Result<Url>> + Send + 'static,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.cover();
        self.door = None;
        let opening = cx.spawn_in(window, async move |this, cx| {
            let url = work(url).await;
            let _ = this.update_in(cx, |this, window, cx| {
                if this.middle.as_ref().is_none_or(|m| m.stage != Stage::Home) {
                    return;
                }
                match url {
                    Ok(url) => this.load(Stage::Home, &url, window, cx),
                    Err(error) => {
                        if let Some(middle) = &mut this.middle {
                            middle.problem = Some(format!("{error:#}"));
                        }
                    }
                }
                cx.notify();
            });
        });
        self.middle = Some(Middle {
            stage: Stage::Home,
            source: None,
            problem: None,
            _opening: Some(opening),
        });
        self.look_outside(cx);
        cx.notify();
    }

    fn follow(&mut self, url: Url, window: &mut Window, cx: &mut Context<Self>) {
        // A canvas shared with its key is one Scena's command line reaches too, so the agent
        // joins it like any other. Other links are pages to look at.
        // So is a canvas or an artifact of an instance, by its plain address: it opens as
        // that instance's own, with the sign-in Scena's command line keeps.
        let reached = |subject: &Subject| match &subject.place {
            Place::Shared(_) => true,
            Place::Host(_) => url.fragment().is_none() && url.query().is_none(),
            Place::Local => false,
        };
        if let Some(subject) = subject_of(&url).filter(reached) {
            self.open(subject.clone(), window, cx);
            self.talks.update(cx, |talks, cx| talks.about(&subject, cx));
            return;
        }
        self.sidebar.update(cx, |sidebar, cx| {
            sidebar.open = None;
            cx.notify();
        });
        self.cover();
        let stage = Stage::Link(url.clone());
        self.middle = Some(Middle {
            stage: stage.clone(),
            source: None,
            problem: None,
            _opening: None,
        });
        self.load(stage, &url, window, cx);
        self.look_outside(cx);
        // The command line has no key to this link, so its requests are not listened to.
        self.talks.update(cx, |talks, cx| talks.begin(None, cx));
        cx.notify();
    }

    fn close_middle(&mut self, cx: &mut Context<Self>) {
        self.middle = None;
        self.sidebar.update(cx, |sidebar, cx| {
            sidebar.open = None;
            cx.notify();
        });
        self.look_outside(cx);
        cx.notify();
    }

    fn show_talk(&mut self, id: u64, window: &mut Window, cx: &mut Context<Self>) {
        self.talks.update(cx, |talks, cx| talks.show(id, cx));
        match self.talks.read(cx).beside.clone() {
            Some(subject) => self.open(subject, window, cx),
            None => self.close_middle(cx),
        }
        self.settings.update(cx, |settings, cx| {
            if !settings.chat {
                settings.chat = true;
                cx.notify();
            }
        });
        self.focus_chat(window, cx);
    }

    fn new_chat(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.close_middle(cx);
        self.talks.update(cx, |talks, cx| talks.begin(None, cx));
        self.focus_chat(window, cx);
    }

    fn reload(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(middle) = self.middle.take() else {
            return;
        };
        self.pages.retain(|loaded| loaded.stage != middle.stage);
        match middle.stage {
            Stage::Home | Stage::SignIn(_) => self.home(window, cx),
            Stage::Subject(subject) => self.open(subject, window, cx),
            Stage::Link(url) => self.follow(url, window, cx),
        }
    }

    /// The same page in the person's browser, with the access they have here.
    fn in_browser(&mut self, cx: &mut Context<Self>) {
        match self.middle.as_ref().map(|middle| middle.stage.clone()) {
            Some(Stage::Link(url)) => cx.open_url(url.as_str()),
            Some(Stage::Subject(subject)) => {
                let Some(cli) = self.library.read(cx).cli.clone() else {
                    return;
                };
                cx.spawn(async move |this, cx| {
                    let opened = work(async move { cli.open(&subject).await }).await;
                    let _ = this.update(cx, |this, cx| match opened {
                        Ok(opened) => cx.open_url(opened.url.as_str()),
                        Err(error) => this.say(format!("{error:#}"), None, cx),
                    });
                })
                .detach();
            }
            _ => {}
        }
    }

    fn dress_pages(&self, cx: &mut Context<Self>) {
        let (m, size) = (margin(cx), self.settings.read(cx).text_size);
        for loaded in &self.pages {
            loaded.page.wear(m.dark, m.paper, cx);
            loaded.page.zoom(zoom_of(&loaded.stage, size));
        }
    }

    // ---- Where things are --------------------------------------------------------------------

    fn toggle_sidebar(&mut self, cx: &mut Context<Self>) {
        self.settings.update(cx, |settings, cx| {
            settings.sidebar ^= true;
            cx.notify();
        });
    }

    fn toggle_chat(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let shown = if self.zen {
            self.whisper ^= true;
            self.whisper
        } else {
            self.settings.update(cx, |settings, cx| {
                // Alone in the window it has nowhere to go.
                settings.chat = !settings.chat || self.middle.is_none();
                cx.notify();
            });
            self.settings.read(cx).chat
        };
        match shown {
            true => self.focus_chat(window, cx),
            false => window.focus(&self.focus, cx),
        }
        cx.notify();
    }

    /// Only the work. The sidebar, the chat and the window's buttons step back.
    fn toggle_zen(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.zen ^= true;
        self.whisper = false;
        show_window_buttons(!self.zen, window);
        match self.page() {
            Some(loaded) if self.zen => {
                let page = loaded.page.view.focus_handle(cx);
                window.focus(&page, cx);
            }
            _ => self.focus_chat(window, cx),
        }
        cx.notify();
    }

    fn leave(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.over.is_some() {
            self.close_over(cx);
            self.focus_chat(window, cx);
        } else if self.zen && self.whisper {
            self.toggle_chat(window, cx);
        } else if self.zen {
            self.toggle_zen(window, cx);
        }
    }

    /// The least and the most a panel may be. Larger text needs more room.
    fn limits(&self, edge: Edge, window: &Window, cx: &App) -> [f32; 2] {
        let grow = f32::from(px(1.)).clamp(1., 1.3);
        match edge {
            Edge::Sidebar => [SIDEBAR[0] * grow, SIDEBAR[1] * grow],
            Edge::Chat => {
                let settings = self.settings.read(cx);
                let side = match settings.sidebar {
                    true => settings.sidebar_width,
                    false => 0.,
                };
                let room = f32::from(window.viewport_size().width) - side;
                let least = CHAT[0] * grow;
                [least, (CHAT[1] * grow).min(room - STAGE).max(least)]
            }
        }
    }

    /// The width a panel shows now: as the hand holds it, or as it is kept.
    fn width(&self, edge: Edge, window: &Window, cx: &App) -> f32 {
        let [least, most] = self.limits(edge, window, cx);
        match self.dragging.filter(|drag| drag.edge == edge) {
            Some(drag) => held(drag.wanted, least, most),
            None => {
                let settings = self.settings.read(cx);
                match edge {
                    Edge::Sidebar => settings.sidebar_width.clamp(least, most),
                    Edge::Chat => settings.chat_width.clamp(least, most),
                }
            }
        }
    }

    /// How near letting go is to putting the panel away, from 0 to 1.
    fn leaving(&self, edge: Edge, window: &Window, cx: &App) -> f32 {
        let [least, _] = self.limits(edge, window, cx);
        self.dragging
            .filter(|drag| drag.edge == edge)
            .map_or(0., |drag| ((least - drag.wanted) / AWAY).clamp(0., 1.))
    }

    fn drag(&mut self, event: &MouseMoveEvent, cx: &mut Context<Self>) {
        let Some(drag) = &mut self.dragging else {
            return;
        };
        let moved = f32::from(event.position.x - drag.from);
        drag.wanted = match drag.edge {
            Edge::Sidebar => drag.was + moved,
            Edge::Chat => drag.was - moved,
        };
        cx.notify();
    }

    /// Keeps the width the hand chose. Pulled well under its least, the panel is put away, and
    /// comes back as wide as it was.
    fn let_go(&mut self, window: &Window, cx: &mut Context<Self>) {
        let Some(drag) = self.dragging else { return };
        let [least, most] = self.limits(drag.edge, window, cx);
        let shown = self.width(drag.edge, window, cx);
        let away = drag.wanted < least - AWAY;
        self.dragging = None;
        match drag.edge {
            Edge::Sidebar => {
                self.side_drawn = shown;
                self.motion.throw("sidebar-width", shown);
            }
            Edge::Chat if !away => {
                let side = self.width(Edge::Sidebar, window, cx);
                let side = side * f32::from(u8::from(self.settings.read(cx).sidebar));
                let room = f32::from(window.viewport_size().width) - side;
                self.motion.throw("chat", shown / room.max(1.));
            }
            Edge::Chat => {}
        }
        self.settings.update(cx, |settings, cx| {
            let kept = drag.wanted.clamp(least, most);
            match (drag.edge, away) {
                (Edge::Sidebar, true) => settings.sidebar = false,
                (Edge::Sidebar, false) => settings.sidebar_width = kept,
                (Edge::Chat, true) => settings.chat = false,
                (Edge::Chat, false) => settings.chat_width = kept,
            }
            cx.notify();
        });
        cx.notify();
    }

    fn edge(&self, edge: Edge, at: f32, m: Margin, cx: &mut Context<Self>) -> impl IntoElement {
        let id = match edge {
            Edge::Sidebar => "sidebar-edge",
            Edge::Chat => "chat-edge",
        };
        let held = self.dragging.is_some_and(|drag| drag.edge == edge);
        // A line shows where the hand can take hold.
        let line = div().w(fixed(2.)).h_full().mx_auto().rounded_full();
        div()
            .id(id)
            .group(id)
            .absolute()
            .top_0()
            .bottom_0()
            .left(fixed(at - 4.))
            .w(fixed(8.))
            .occlude()
            .cursor(CursorStyle::ResizeLeftRight)
            .child(match held {
                true => line.bg(m.focus),
                false => line.group_hover(id, |line| line.bg(m.focus.opacity(0.5))),
            })
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |this, event: &gpui::MouseDownEvent, window, cx| {
                    // Twice puts it back as it was designed.
                    if event.click_count == 2 {
                        let designed = Settings::default();
                        this.settings.update(cx, |settings, cx| {
                            match edge {
                                Edge::Sidebar => settings.sidebar_width = designed.sidebar_width,
                                Edge::Chat => settings.chat_width = designed.chat_width,
                            }
                            cx.notify();
                        });
                        return;
                    }
                    let was = this.width(edge, window, cx);
                    this.dragging = Some(Drag {
                        edge,
                        from: event.position.x,
                        was,
                        wanted: was,
                    });
                    cx.notify();
                }),
            )
    }

    /// `side` is how much of the sidebar shows: the title moves aside for the window's buttons
    /// as it leaves.
    fn head(&self, sidebar: bool, side: f32, m: Margin, cx: &mut Context<Self>) -> AnyElement {
        let middle = self.middle.as_ref();
        let (title, place) = match middle.map(|middle| &middle.stage) {
            None | Some(Stage::SignIn(_)) => (String::new(), None),
            Some(Stage::Home) => ("Home".into(), Some(self.library.read(cx).place.name())),
            Some(Stage::Link(url)) => {
                let host = Place::Host(url.clone()).name();
                ("Shared with you".into(), Some(host))
            }
            Some(Stage::Subject(subject)) => {
                let title = self.library.read(cx).title(subject).unwrap_or_else(|| {
                    if subject.kind == Kind::Canvas {
                        "Canvas"
                    } else {
                        "Artifact"
                    }
                    .into()
                });
                let away = subject.place != Place::Local;
                (title, away.then(|| subject.place.name()))
            }
        };
        let chat = self.settings.read(cx).chat;
        div()
            .id("head")
            .h(px(HEAD))
            .flex_none()
            .pl(fixed(84. - 68. * side.clamp(0., 1.)))
            .pr(px(8.))
            .flex()
            .items_center()
            .gap(px(2.))
            .bg(m.paper)
            .on_mouse_down(MouseButton::Left, |event, window, _| {
                match event.click_count {
                    2 => window.titlebar_double_click(),
                    _ => window.start_window_move(),
                }
            })
            .when(!sidebar, |head| {
                head.child(icon_button(
                    "show-sidebar",
                    IconName::PanelLeft,
                    "Show the sidebar (⌘\\)",
                    cx.listener(|this, _, _, cx| this.toggle_sidebar(cx)),
                ))
            })
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .items_baseline()
                    .gap(px(8.))
                    .child(heading(title, PANEL, m).truncate())
                    .children(place.map(|place| small(place, m).flex_none())),
            )
            .when(middle.is_some(), |head| {
                head.child(icon_button(
                    "reload",
                    IconName::RefreshCw,
                    "Reload (⌘R)",
                    cx.listener(|this, _, window, cx| this.reload(window, cx)),
                ))
                .child(icon_button(
                    "browser",
                    IconName::ExternalLink,
                    "Open in the browser",
                    cx.listener(|this, _, _, cx| this.in_browser(cx)),
                ))
                .child(icon_button(
                    "zen-here",
                    IconName::Focus,
                    "Zen mode (⇧⌘F)",
                    cx.listener(|this, _, window, cx| this.toggle_zen(window, cx)),
                ))
                .when(!chat, |head| {
                    head.child(icon_button(
                        "show-chat",
                        IconName::MessageSquare,
                        "Show the chat (⌘L)",
                        cx.listener(|this, _, window, cx| this.toggle_chat(window, cx)),
                    ))
                })
            })
            .into_any_element()
    }

    fn stage(&self, curtain: f32, m: Margin, cx: &mut Context<Self>) -> AnyElement {
        let page = self.page();
        let problem = self
            .middle
            .as_ref()
            .and_then(|middle| middle.problem.clone())
            .or_else(|| page.and_then(|loaded| loaded.problem.clone()));
        let center = || {
            div()
                .size_full()
                .flex()
                .flex_col()
                .items_center()
                .justify_center()
                .gap(px(14.))
        };
        let stage = self.middle.as_ref().map(|middle| &middle.stage);
        if let Some(door) = self.door.as_ref().filter(|door| Some(&door.stage) == stage) {
            let host = Place::Host(door.origin.clone()).name();
            let signing = Stage::SignIn(door.origin.clone());
            let shown = self.pages.iter().find(|loaded| loaded.stage == signing);
            if let Some(loaded) = shown.filter(|_| door.here) {
                // The instance's own sign-in, with a way out above it.
                return div()
                    .size_full()
                    .flex()
                    .flex_col()
                    .bg(m.paper)
                    .child(
                        div()
                            .h(px(44.))
                            .flex_none()
                            .px(px(16.))
                            .flex()
                            .items_center()
                            .gap(px(8.))
                            .border_b_1()
                            .border_color(m.border)
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .truncate()
                                    .text_size(px(BODY))
                                    .text_color(m.muted)
                                    .child(format!(
                                        "Signing in to {host}. What you type goes to it, \
                                         not to this app"
                                    )),
                            )
                            .child(word_button(
                                "door-browser",
                                "Use my browser instead",
                                false,
                                cx.listener(|this, _, window, cx| this.sign_in(window, cx)),
                            ))
                            .child(word_button(
                                "door-leave",
                                "Cancel",
                                false,
                                cx.listener(|this, _, _, cx| this.leave_sign_in(cx)),
                            )),
                    )
                    .child(
                        div()
                            .flex_1()
                            .min_h_0()
                            .relative()
                            .child(loaded.page.view.clone()),
                    )
                    .into_any_element();
            }
            let says = match door.signing_in {
                true => "Finish signing in in your browser. This opens here when you are done.",
                false => {
                    "Sign in once, here. Your agent then reads and draws as you, and nothing \
                     you type passes through this app."
                }
            };
            return center()
                .child(heading(format!("Sign in to {host}"), TITLE, m))
                .child(small(says, m).max_w(px(420.)).text_center())
                .children(door.why.clone().map(|why| {
                    small(why, m)
                        .max_w(px(420.))
                        .text_center()
                        .text_color(m.rust)
                }))
                .child(
                    div()
                        .flex()
                        .gap(px(8.))
                        .when(!door.signing_in, |buttons| {
                            buttons.child(word_button(
                                "door-sign-in",
                                "Sign in",
                                true,
                                cx.listener(|this, _, window, cx| this.sign_in_here(window, cx)),
                            ))
                        })
                        .child(word_button(
                            "door-browser",
                            if door.signing_in {
                                "Open the browser again"
                            } else {
                                "Use my browser"
                            },
                            false,
                            cx.listener(|this, _, window, cx| this.sign_in(window, cx)),
                        ))
                        .when(door.signing_in, |buttons| {
                            buttons.child(word_button(
                                "door-leave",
                                "Cancel",
                                false,
                                cx.listener(|this, _, _, cx| this.leave_sign_in(cx)),
                            ))
                        }),
                )
                .into_any_element();
        }
        if let Some(problem) = problem.filter(|problem| !problem.is_empty()) {
            return center()
                .child(heading("This could not be opened", TITLE, m))
                .child(small(problem, m).max_w(px(420.)).text_center())
                .child(word_button(
                    "try-again",
                    "Try again",
                    true,
                    cx.listener(|this, _, window, cx| this.reload(window, cx)),
                ))
                .into_any_element();
        }
        div()
            .size_full()
            .relative()
            .bg(m.paper)
            .children(page.map(|loaded| loaded.page.view.clone()))
            .when(curtain > 0.004, |stage| {
                stage.child(self.curtain(curtain, m, cx))
            })
            .into_any_element()
    }

    /// Whether what is open is not worth seeing yet.
    fn waits(&self) -> bool {
        self.middle.as_ref().is_some_and(|middle| {
            middle.problem.is_none()
                && self
                    .page()
                    .is_none_or(|loaded| !loaded.ready && loaded.problem.is_none())
        })
    }

    /// Lies over the page while it loads, in the color of the paper. As in Scena, the symbol
    /// comes only when there is something to wait for.
    fn curtain(&self, opacity: f32, m: Margin, cx: &App) -> AnyElement {
        const DELAY: f32 = 160.;
        const APPEAR: f32 = 220.;
        let sheet = div()
            .absolute()
            .inset_0()
            .occlude()
            .bg(m.paper)
            .opacity(opacity)
            .flex()
            .flex_col()
            .items_center()
            .justify_center()
            .gap(px(22.));
        if !self.waits() {
            return sheet.into_any_element();
        }
        let line = div().w(px(96.)).h(px(2.)).bg(m.border);
        let mark = div().w(px(34.)).h_full().bg(m.rust);
        if cx.reduce_motion() {
            let line = line.flex().justify_center().child(mark);
            return sheet.child(symbol(m, 30.)).child(line).into_any_element();
        }
        let mark = mark.with_animation(
            "curtain-mark",
            Animation::new(Duration::from_millis(2200)).repeat(),
            |mark, at| {
                let there = 0.5 - 0.5 * (at * std::f32::consts::TAU).cos();
                mark.ml(px(62. * there))
            },
        );
        let word = div()
            .flex()
            .flex_col()
            .items_center()
            .gap(px(22.))
            .child(symbol(m, 30.))
            .child(line.child(mark));
        let word = word.with_animation(
            "curtain-word",
            Animation::new(Duration::from_millis((DELAY + APPEAR) as u64)),
            |word, at| word.opacity(((at * (DELAY + APPEAR) - DELAY) / APPEAR).clamp(0., 1.)),
        );
        sheet.child(word).into_any_element()
    }

    /// In zen: the chat over the page, or one line of it while the agent works.
    fn over(&self, m: Margin, cx: &mut Context<Self>) -> Option<AnyElement> {
        self.middle.as_ref()?;
        let at = div().absolute().right(px(24.)).bottom(px(24.));
        if self.whisper {
            return Some(
                at.w(px(392.))
                    .h(gpui::relative(0.7))
                    .max_h(px(620.))
                    .occlude()
                    .pt(px(8.))
                    .rounded(px(R_SURFACE))
                    .border_1()
                    .border_color(m.border)
                    .bg(m.paper)
                    .shadow(lift(m))
                    .overflow_hidden()
                    .child(self.chat.clone())
                    .into_any_element(),
            );
        }
        let talks = self.talks.read(cx);
        let waiting = talks.requests.len();
        let talk = talks.talk().filter(|talk| talk.at_work());
        let says: SharedString = match (talk, waiting) {
            (Some(talk), _) => match talk.rows.last() {
                Some(Row::Work { title, .. }) => title.clone(),
                Some(Row::Agent { text, .. }) if !text.is_empty() => {
                    yokai::chat::last_words(text, 60).into()
                }
                _ => "At work".into(),
            },
            (None, 1) => "1 request for the agent".into(),
            (None, n) if n > 1 => format!("{n} requests for the agent").into(),
            _ => return None,
        };
        Some(
            at.id("whisper")
                .h(px(32.))
                .max_w(px(320.))
                .px(px(12.))
                .occlude()
                .flex()
                .items_center()
                .gap(px(8.))
                .rounded_full()
                .border_1()
                .border_color(m.border)
                .bg(m.panel)
                .shadow(lift(m))
                .text_size(px(BODY))
                .cursor_pointer()
                .hover(|line| line.bg(m.hover))
                .child(div().size(px(7.)).flex_none().rounded_full().bg(m.rust))
                .child(div().truncate().child(says))
                .on_click(cx.listener(|this, _, window, cx| this.toggle_chat(window, cx)))
                .into_any_element(),
        )
    }

    /// Scena is missing or too old: nothing here works until that is settled.
    fn missing(&self, m: Margin, cx: &mut Context<Self>) -> Option<AnyElement> {
        let library = self.library.read(cx);
        let State::Failed(why) = &library.state else {
            return None;
        };
        if library.cli.is_some() {
            return None;
        }
        Some(
            card(m)
                .w(px(420.))
                .absolute()
                .top(px(HEAD + 12.))
                .left_1_2()
                .ml(px(-210.))
                .occlude()
                .shadow(lift(m))
                .child(
                    div()
                        .font_weight(weight(FontWeight::SEMIBOLD))
                        .child(why.clone()),
                )
                .child(small(
                    "Canvases and artifacts need Scena 0.16 or later on this Mac. See \
                     scena.hypolabs.co/docs/install.",
                    m,
                ))
                .child(div().flex().child(word_button(
                    "find-again",
                    "Look again",
                    true,
                    cx.listener(|this, _, _, cx| {
                        this.library.update(cx, |library, cx| library.find(cx));
                    }),
                )))
                .into_any_element(),
        )
    }
}

impl Render for Shell {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let m = margin(cx);
        let settings = self.settings.read(cx).clone();
        let wide = f32::from(window.viewport_size().width);
        let dragging = self.dragging.is_some();
        // What the hand holds follows it at once.
        self.motion.reduce = cx.reduce_motion() || dragging;
        crate::motion::keep_still(cx.reduce_motion());
        self.motion.tick(window);
        let head = f32::from(px(HEAD));

        let beside = self.middle.is_some();
        let one = |on: bool| if on { 1. } else { 0. };
        let has_sidebar = settings.sidebar && !self.zen;
        let shown = settings.chat && !self.zen;

        let side = self.motion.at("sidebar", one(has_sidebar), window);
        let side_width = self.width(Edge::Sidebar, window, cx);
        if has_sidebar {
            // It comes back as wide as it is kept, not as it left.
            if side <= 0.002 {
                self.motion.jump("sidebar-width", side_width);
            }
            self.side_drawn = side_width;
        }
        let drawn = self.motion.at("sidebar-width", self.side_drawn, window);

        // The page takes its last place at once, and the sidebar, the heading and the chat slide
        // over it. macOS moves a page a frame or two apart from the window's own drawing, so a
        // page that moved along with them would flicker on every frame.
        let page_left = side_width * one(has_sidebar);
        let page_room = wide - page_left;
        let chat_width = self
            .width(Edge::Chat, window, cx)
            .min((page_room - STAGE).max(CHAT[0]));
        let page_width = page_room - chat_width * one(shown);
        let page_top = head * one(!self.zen);

        let left = drawn * side;
        let zen = self.motion.at("zen", one(self.zen), window).clamp(0., 1.);
        // How much of the room right of the sidebar the chat has: all of it when it is alone.
        let share = match (beside, shown) {
            (false, _) => 1.,
            (true, true) => chat_width / page_room.max(1.),
            (true, false) => 0.,
        };
        let share = self.motion.at("chat", share, window).clamp(0., 1.);
        let chat = (wide - left) * share;
        let fading = |edge| 1. - 0.6 * self.leaving(edge, window, cx);
        let (side_fade, chat_fade) = (fading(Edge::Sidebar), fading(Edge::Chat));
        // The sidebar shows as it slides in, and is gone a little before it is out.
        let side_fade = side_fade * (side.clamp(0., 1.) * 1.25 - 0.25).max(0.);
        let noticed = self.motion.at("notice", one(self.said), window);
        let noticed = noticed.clamp(0., 1.);
        let waits = self.waits();
        if waits {
            self.cover();
        }
        let curtain = self.motion.at("curtain", one(waits), window).clamp(0., 1.);
        let alone = !beside;
        // As the page counts: its own points grow with the text.
        let zoom = self
            .middle
            .as_ref()
            .map_or(1., |middle| zoom_of(&middle.stage, settings.text_size));
        let page = [
            page_width / zoom,
            (f32::from(window.viewport_size().height) - page_top) / zoom,
        ];
        self.talks.update(cx, |talks, _| talks.page = page);
        let about = self.subject().map(|subject| {
            let title = self.library.read(cx).title(&subject);
            let kind = if subject.kind == Kind::Canvas {
                "Canvas"
            } else {
                "Artifact"
            };
            (
                subject.kind,
                SharedString::from(title.unwrap_or(kind.into())),
            )
        });
        // Which Scena the conversation acts on, when it is not this Mac's.
        let place = match self.subject() {
            Some(subject) => subject.place,
            None => self.library.read(cx).place.clone(),
        };
        let place = (place != Place::Local).then(|| SharedString::from(place.name()));
        self.chat.update(cx, |chat, _| {
            (chat.alone, chat.floating) = (alone, self.zen && beside);
            chat.about = about;
            chat.place = place;
        });
        let chat_inner = if alone { page_room } else { chat_width };
        let bar = (beside && zen < 0.99).then(|| {
            div()
                .absolute()
                .top(fixed(-head * zen))
                .left(fixed(page_left))
                .w(fixed(page_width))
                .child(self.head(has_sidebar, side, m, cx))
        });
        let middle = beside.then(|| {
            div()
                .absolute()
                .top(fixed(page_top))
                .bottom_0()
                .left(fixed(page_left))
                .w(fixed(page_width))
                .child(self.stage(curtain, m, cx))
        });
        let conversation = (chat > 0.5 && !(self.zen && beside && self.whisper)).then(|| {
            div()
                .absolute()
                .top_0()
                .bottom_0()
                .right_0()
                .w(fixed(chat))
                .overflow_hidden()
                .bg(m.paper)
                .when(beside, |chat| chat.border_l_1().border_color(m.border))
                .child(
                    div()
                        .w(fixed(chat_inner))
                        .h_full()
                        .opacity(chat_fade)
                        .child(self.chat.clone()),
                )
                .when(alone, |chat| {
                    chat.child(
                        div()
                            .id("drag-alone")
                            .absolute()
                            .top_0()
                            .left_0()
                            .right_0()
                            .h(px(40.))
                            .on_mouse_down(MouseButton::Left, |event, window, _| {
                                match event.click_count {
                                    2 => window.titlebar_double_click(),
                                    _ => window.start_window_move(),
                                }
                            }),
                    )
                    .when(!has_sidebar && !self.zen, |chat| {
                        chat.child(div().absolute().top(fixed(10.)).left(fixed(84.)).child(
                            icon_button(
                                "show-sidebar-alone",
                                IconName::PanelLeft,
                                "Show the sidebar (⌘\\)",
                                cx.listener(|this, _, _, cx| this.toggle_sidebar(cx)),
                            ),
                        ))
                    })
                })
        });
        // A screen lies over the middle and the conversation, beside the sidebar. It comes
        // up into place as it fades in, and leaves the way it came, a little faster to the
        // eye because what is behind it is already there.
        self.agents
            .update(cx, |agents, _| agents.inset = !has_sidebar);
        self.preferences
            .update(cx, |preferences, _| preferences.inset = !has_sidebar);
        let at_home = (self.middle.as_ref()).is_some_and(|middle| middle.stage == Stage::Home);
        self.sidebar.update(cx, |sidebar, _| sidebar.home = at_home);
        let lies = self.motion.at("over", one(self.over.is_some()), window);
        let lies = lies.clamp(0., 1.);
        let over_screen = (lies > 0.004).then(|| {
            let screen = match self.over_drawn {
                Over::Agents => self.agents.clone().into_any_element(),
                Over::Settings => self.preferences.clone().into_any_element(),
            };
            div()
                .absolute()
                .top(px(RISE * (1. - lies)))
                .bottom_0()
                .right_0()
                .left(fixed(left))
                .opacity(lies)
                .when(self.over.is_some(), |screen| screen.occlude())
                .bg(m.paper)
                .child(screen)
        });
        let over = (self.zen && zen > 0.9).then(|| self.over(m, cx)).flatten();
        // It comes as the rest has left.
        let over = over.map(|over| {
            div()
                .absolute()
                .inset_0()
                .opacity(((zen - 0.9) * 10.).clamp(0., 1.))
                .child(over)
        });
        let missing = self.missing(m, cx);
        let notice = self.notice.as_ref().filter(|_| noticed > 0.01);
        let notice = notice.map(|(words, file, _)| {
            let file = file.clone();
            div()
                .absolute()
                .bottom(px(20. - 10. * (1. - noticed)))
                .opacity(noticed)
                .left_0()
                .right_0()
                .flex()
                .justify_center()
                .child(
                    div()
                        .occlude()
                        .flex()
                        .items_center()
                        .gap(px(10.))
                        .px(px(14.))
                        .py(px(8.))
                        .rounded(px(R_SURFACE))
                        .border_1()
                        .border_color(m.border)
                        .bg(m.panel)
                        .shadow(lift(m))
                        .child(words.clone())
                        .children(file.map(|file| {
                            word_button("reveal", "Show in Finder", false, move |_, _, cx| {
                                cx.reveal_path(&file);
                            })
                        })),
                )
        });
        let leave = (self.zen && alone).then(|| {
            div()
                .absolute()
                .top(px(10.))
                .right(px(10.))
                .opacity(0.7)
                .child(icon_button(
                    "leave-zen",
                    IconName::Focus,
                    "Leave zen mode (⇧⌘F)",
                    cx.listener(|this, _, window, cx| this.toggle_zen(window, cx)),
                ))
        });

        div()
            .id("shell")
            .key_context("Scena")
            .track_focus(&self.focus)
            .size_full()
            .relative()
            .overflow_hidden()
            .bg(m.paper)
            .text_color(m.ink)
            .text_size(px(BODY))
            .font_weight(weight(FontWeight::NORMAL))
            .on_action(cx.listener(|this, _: &LargerText, _, cx| this.resize_text(Some(true), cx)))
            .on_action(
                cx.listener(|this, _: &SmallerText, _, cx| this.resize_text(Some(false), cx)),
            )
            .on_action(cx.listener(|this, _: &DesignedText, _, cx| this.resize_text(None, cx)))
            .on_action(cx.listener(|this, _: &NewChat, window, cx| this.new_chat(window, cx)))
            .on_action(cx.listener(|this, _: &NewCanvas, window, cx| this.new_canvas(window, cx)))
            .on_action(cx.listener(|this, _: &AddArtifact, window, cx| this.add_file(window, cx)))
            .on_action(cx.listener(|this, _: &ToggleChat, window, cx| this.toggle_chat(window, cx)))
            .on_action(cx.listener(|this, _: &ToggleSidebar, _, cx| this.toggle_sidebar(cx)))
            .on_action(cx.listener(|this, _: &Zen, window, cx| this.toggle_zen(window, cx)))
            .on_action(cx.listener(|this, _: &Leave, window, cx| this.leave(window, cx)))
            .on_action(cx.listener(|this, _: &Reload, window, cx| this.reload(window, cx)))
            .on_action(cx.listener(|this, _: &OpenInBrowser, _, cx| this.in_browser(cx)))
            .on_action(cx.listener(
                |this, _: &CloseSubject, window, cx| match this.middle.is_some() {
                    true => this.new_chat(window, cx),
                    false => window.minimize_window(),
                },
            ))
            .on_action(cx.listener(|this, _: &StopAgent, _, cx| {
                this.talks.update(cx, |talks, cx| {
                    if let Some(id) = talks.front {
                        talks.stop(id, cx);
                    }
                });
            }))
            .on_action(cx.listener(|this, _: &OpenSettings, window, cx| {
                match this.over == Some(Over::Settings) {
                    true => {
                        this.close_over(cx);
                        this.focus_chat(window, cx);
                    }
                    false => this.open_settings(None, window, cx),
                }
            }))
            .on_action(cx.listener(|this, _: &OpenAgents, window, cx| {
                match this.over == Some(Over::Agents) {
                    true => {
                        this.close_over(cx);
                        this.focus_chat(window, cx);
                    }
                    false => this.open_agents(None, window, cx),
                }
            }))
            .on_drop(cx.listener(|this, files: &ExternalPaths, _, cx| {
                this.chat
                    .update(cx, |chat, cx| chat.take(files.paths(), cx));
            }))
            .children(middle)
            .children(bar)
            .children(conversation)
            .children(over_screen)
            .when(side > 0.002, |shell| {
                shell.child(
                    div()
                        .absolute()
                        .top_0()
                        .bottom_0()
                        .left(fixed(left - drawn))
                        .w(fixed(drawn))
                        .opacity(side_fade)
                        .border_r_1()
                        .border_color(m.border)
                        .child(self.sidebar.clone())
                        .child(
                            div()
                                .id("drag-sidebar")
                                .absolute()
                                .top_0()
                                .left_0()
                                .right(px(48.))
                                .h(px(HEAD))
                                .on_mouse_down(MouseButton::Left, |event, window, _| {
                                    match event.click_count {
                                        2 => window.titlebar_double_click(),
                                        _ => window.start_window_move(),
                                    }
                                }),
                        ),
                )
            })
            .when(has_sidebar, |shell| {
                shell.child(self.edge(Edge::Sidebar, left, m, cx))
            })
            .when(beside && shown && self.over.is_none(), |shell| {
                shell.child(self.edge(Edge::Chat, wide - chat, m, cx))
            })
            .children(over)
            .children(leave)
            .children(missing)
            .children(notice)
            // In front of the page, which would keep the mouse to itself.
            .when(dragging, |shell| {
                shell.child(
                    div()
                        .absolute()
                        .inset_0()
                        .occlude()
                        .cursor(CursorStyle::ResizeLeftRight)
                        .on_mouse_move(cx.listener(|this, event, _, cx| this.drag(event, cx)))
                        .on_mouse_up(
                            MouseButton::Left,
                            cx.listener(|this, _, window, cx| this.let_go(window, cx)),
                        ),
                )
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_says_what_it_shows_by_where_it_is() {
        let id = "7e6e46d2-be67-4232-a8f0-dfa237710e11";
        let url = |text: &str| Url::parse(text).unwrap();
        let host = Place::Host(url("https://scena.example.org/"));
        let is = |at: &str, place: &Place| shown_at(&url(at), place.clone());
        // From Home of an instance to one of its canvases, and back.
        let canvas = is(&format!("https://scena.example.org/boards/{id}"), &host);
        let Some(Stage::Subject(subject)) = canvas else {
            panic!("a canvas is shown")
        };
        assert_eq!((subject.kind, &subject.place), (Kind::Canvas, &host));
        assert_eq!(is("https://scena.example.org/", &host), Some(Stage::Home));
        // The same on this Mac, where the canvas is this Mac's and not a host's.
        let local = is(
            &format!("http://127.0.0.1:4100/reviews/{id}"),
            &Place::Local,
        );
        let Some(Stage::Subject(subject)) = local else {
            panic!("an artifact is shown")
        };
        assert_eq!(
            (subject.kind, subject.place),
            (Kind::Artifact, Place::Local)
        );
        // A sign-in, a provider's page or another site says nothing of what is open.
        assert_eq!(is("https://scena.example.org/auth/cli/abc", &host), None);
        assert_eq!(is("https://accounts.example.com/", &host), None);
        assert_eq!(
            is(&format!("https://evil.example/boards/{id}"), &host),
            None
        );
        assert_eq!(
            is(&format!("https://evil.example/boards/{id}"), &Place::Local),
            None
        );
    }

    #[test]
    fn a_canvas_is_never_zoomed_with_the_text() {
        let subject = |kind| Subject {
            place: Place::Local,
            kind,
            id: uuid::Uuid::from_u128(1),
        };
        let link =
            |path: &str| Stage::Link(Url::parse(&format!("https://s.example/{path}")).unwrap());
        assert_eq!(zoom_of(&Stage::Subject(subject(Kind::Canvas)), 1.5), 1.);
        assert_eq!(zoom_of(&Stage::Subject(subject(Kind::Artifact)), 1.5), 1.5);
        assert_eq!(zoom_of(&Stage::Home, 1.5), 1.5);
        let id = uuid::Uuid::from_u128(1);
        assert_eq!(zoom_of(&link(&format!("boards/{id}")), 1.5), 1.);
        assert_eq!(zoom_of(&link(&format!("reviews/{id}")), 1.5), 1.5);
    }
}
