//! Settings, in a popover: who answers, what the agent may touch, which Scenas there are.

use std::collections::HashMap;
use std::path::PathBuf;

use gpui::{
    AnyElement, App, Context, Entity, FontWeight, IntoElement, PathPromptOptions, Render,
    SharedString, Window, div, prelude::*,
};
use gpui_component::Disableable as _;
use gpui_component::Sizable as _;
use gpui_component::button::{Button, ButtonVariants as _};
use gpui_component::input::{Input, InputEvent, InputState, Textarea, TextareaState};
use gpui_component::menu::{DropdownMenu as _, PopupMenuItem};
use gpui_component::scroll::ScrollableElement as _;
use gpui_component::switch::Switch;
use gpui_component_assets::IconName;
use url::Url;

use super::{
    chips, group, heading, icon, icon_button, keys, many, row, small, symbol, word_button,
};
use crate::agent::{self, Catalog, effort_name};
use crate::library::{Library, work};
use crate::scena::{Address, Place, Service, address, subject_of};
use crate::settings::{Feedback, Liking, Persona, Settings, Shared, check_grant, home, is_base};
use crate::theme::{Appearance, Margin, SIZES, Typeface, fixed, margin, px, weight};

const WIDE: f32 = 664.;
const TALL: f32 = 548.;
/// The list of pages at the left.
const RAIL: f32 = 176.;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tab {
    /// The person's agents: those of the app and their own.
    Agents,
    /// Who answers when an agent names nobody, what reaches the chat and where it may write.
    Agent,
    Connections,
    /// How the app looks and reads.
    General,
    Keys,
    About,
}

#[derive(Clone, Copy, PartialEq)]
enum Access {
    Asking,
    In,
    Out,
    SigningIn,
    /// A private network's Scena: whoever reaches it is let in.
    Open,
    /// It did not answer.
    Away,
}

pub struct Preferences {
    settings: Entity<Settings>,
    catalog: Entity<Catalog>,
    library: Entity<Library>,
    pub tab: Tab,
    field: Entity<InputState>,
    /// The agent being edited, and its name and what it does as they are typed. None while
    /// the fields are set to what is kept.
    agent_at: Option<String>,
    agent_name: Entity<InputState>,
    agent_does: Entity<TextareaState>,
    access: HashMap<Url, Access>,
    /// Who this Mac is signed in as, where it is.
    names: HashMap<Url, String>,
    /// The instance saved for the terminal with `scena default set --remote`.
    saved: Option<Url>,
    /// The Scena that answers on this Mac, once it was asked.
    service: Option<Result<Service, SharedString>>,
    problem: Option<SharedString>,
}

/// A link the person connected: it is opened at once.
pub struct Connected(pub Url);

impl gpui::EventEmitter<Connected> for Preferences {}

impl Preferences {
    pub fn new(
        settings: Entity<Settings>,
        catalog: Entity<Catalog>,
        library: Entity<Library>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let field =
            cx.new(|cx| InputState::new(window, cx).placeholder("reviews.example.org, or a link"));
        cx.subscribe_in(&field, window, |this, _, event, window, cx| {
            if matches!(event, InputEvent::PressEnter { .. }) {
                this.connect(window, cx);
            }
        })
        .detach();
        let agent_name = cx.new(|cx| InputState::new(window, cx).placeholder("Name"));
        let agent_does = cx.new(|cx| {
            TextareaState::new(window, cx)
                .auto_grow(5, 14)
                .placeholder("You are the … of this canvas. Say what it makes, when its work is done, and what it leaves to other agents.")
        });
        cx.subscribe_in(&agent_name, window, |this, _, event, _, cx| {
            if matches!(event, InputEvent::Change) {
                this.keep_agent(cx);
            }
        })
        .detach();
        cx.subscribe_in(&agent_does, window, |this, _, event, _, cx| {
            if matches!(event, InputEvent::Change) {
                this.keep_agent(cx);
            }
        })
        .detach();
        cx.observe(&settings, |_, _, cx| cx.notify()).detach();
        cx.observe(&catalog, |_, _, cx| cx.notify()).detach();
        cx.observe(&library, |_, _, cx| cx.notify()).detach();
        Self {
            settings,
            catalog,
            library,
            tab: Tab::Agents,
            field,
            agent_at: None,
            agent_name,
            agent_does,
            access: HashMap::new(),
            names: HashMap::new(),
            saved: None,
            service: None,
            problem: None,
        }
    }

    // ---- The person's agents ----------------------------------------------------------------

    /// Opens the agents on one of them, or on a new one of the person's own.
    pub fn edit_agent(&mut self, id: Option<String>, window: &mut Window, cx: &mut Context<Self>) {
        (self.tab, self.problem) = (Tab::Agents, None);
        let id = id.unwrap_or_else(|| {
            let persona = Persona {
                id: uuid::Uuid::new_v4().to_string(),
                name: "New agent".into(),
                does: String::new(),
                engine: None,
                leads: false,
            };
            let id = persona.id.clone();
            self.change(cx, |settings| settings.keep_persona(persona));
            id
        });
        self.choose_agent(id, window, cx);
    }

    /// Shows an agent in the fields.
    fn choose_agent(&mut self, id: String, window: &mut Window, cx: &mut Context<Self>) {
        let Some(persona) = self.settings.read(cx).persona(&id) else {
            return;
        };
        // None while the fields are set, so that setting them is not taken for typing.
        self.agent_at = None;
        self.agent_name
            .update(cx, |field, cx| field.set_value(persona.name, window, cx));
        self.agent_does
            .update(cx, |field, cx| field.set_value(persona.does, window, cx));
        self.agent_at = Some(id);
        cx.notify();
    }

    /// Keeps the agent as the fields have it. Conversations that are it follow.
    fn keep_agent(&mut self, cx: &mut Context<Self>) {
        let Some(id) = self.agent_at.clone() else {
            return;
        };
        let Some(mut persona) = self.settings.read(cx).persona(&id) else {
            return;
        };
        let name = self.agent_name.read(cx).value().trim().to_string();
        let does = self.agent_does.read(cx).value().trim().to_string();
        if (persona.name.as_str(), persona.does.as_str()) == (name.as_str(), does.as_str()) {
            return;
        }
        (persona.name, persona.does) = (name, does);
        self.change(cx, |settings| settings.keep_persona(persona));
    }

    fn agents(&self, m: Margin, cx: &mut Context<Self>) -> AnyElement {
        let settings = self.settings.read(cx).clone();
        let personas = settings.personas();
        let chosen = self.agent_at.clone();
        let mut list: Vec<AnyElement> = personas
            .iter()
            .enumerate()
            .map(|(at, persona)| {
                let is = chosen.as_deref() == Some(persona.id.as_str());
                let (id, base) = (persona.id.clone(), is_base(&persona.id));
                let changed = base && settings.agents.iter().any(|own| own.id == persona.id);
                let about = match (base, changed) {
                    (true, false) => "Comes with Scena",
                    (true, true) => "Comes with Scena, changed by you",
                    (false, _) => "Yours",
                };
                div()
                    .id(("agent-row", at))
                    .h(px(36.))
                    .px(px(14.))
                    .flex()
                    .items_center()
                    .gap(px(10.))
                    .cursor_pointer()
                    .when(is, |row| row.bg(m.active))
                    .hover(|row| row.bg(m.hover))
                    .child(icon(IconName::Bot, 15., if is { m.rust } else { m.muted }))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .truncate()
                            .child(persona.name.clone()),
                    )
                    .child(div().flex_none().child(small(about, m)))
                    .on_click(cx.listener(move |this, _, window, cx| {
                        this.choose_agent(id.clone(), window, cx);
                    }))
                    .into_any_element()
            })
            .collect();
        list.push(
            div()
                .px(px(6.))
                .py(px(6.))
                .flex()
                .child(
                    Button::new("new-agent")
                        .ghost()
                        .small()
                        .icon(icon(IconName::Bot, 15., m.muted))
                        .label("New agent")
                        .on_click(cx.listener(|this, _, window, cx| {
                            this.edit_agent(None, window, cx);
                        })),
                )
                .into_any_element(),
        );
        let editing = chosen.and_then(|id| settings.persona(&id));
        let Some(persona) = editing else {
            return page()
                .child(group(list, m))
                .child(small(
                    "Choose an agent to change it, or make one of your own. In the sidebar, a \
                     click on an agent starts a conversation with it on what is open.",
                    m,
                ))
                .into_any_element();
        };
        let installed = self.catalog.read(cx).agents.clone().unwrap_or_default();
        let me = cx.entity();
        let engines: Vec<(Option<String>, SharedString)> =
            std::iter::once((None, "My usual".into()))
                .chain(
                    (installed.iter())
                        .map(|agent| (Some(agent.clone()), agent::name(agent).into())),
                )
                .collect();
        let (id, own, leading) = (persona.id.clone(), persona.clone(), persona.clone());
        let answered = chips(
            "agent-engine",
            engines,
            Some(&persona.engine),
            m,
            move |engine, _, cx| {
                let mut persona = own.clone();
                persona.engine = engine.clone();
                me.update(cx, |this, cx| {
                    this.change(cx, |settings| settings.keep_persona(persona.clone()));
                });
            },
        );
        let base = is_base(&id);
        let changed = settings.agents.iter().any(|own| own.id == id);
        let gone = id.clone();
        let fields = vec![
            stacked(
                "Name",
                Some("What people see on the canvas, beside the agent's cursor."),
                m,
            )
            .child(Input::new(&self.agent_name))
            .into_any_element(),
            stacked(
                "What it does",
                Some(
                    "The agent is told this, word for word. Say what it makes, when its work \
                     is done, and what it leaves to your other agents.",
                ),
                m,
            )
            .child(Textarea::new(&self.agent_does))
            .into_any_element(),
            stacked("Answered by", Some("The coding agent that works as it."), m)
                .child(answered)
                .into_any_element(),
            line(
                "Starts your other agents",
                Some(
                    "It can give tasks to the others on its canvas. Each works in a \
                     conversation of its own, and their reports come back to this one.",
                ),
                m,
            )
            .child(
                Switch::new("agent-leads")
                    .checked(persona.leads)
                    .accessibility_label("Starts your other agents")
                    .on_change(cx.listener(move |this, on: &bool, _, cx| {
                        let mut persona = leading.clone();
                        persona.leads = *on;
                        this.change(cx, |settings| settings.keep_persona(persona));
                    })),
            )
            .into_any_element(),
            div()
                .px(px(6.))
                .py(px(6.))
                .flex()
                .when(base && changed, |row| {
                    row.child(
                        Button::new("restore-agent")
                            .ghost()
                            .small()
                            .label("Restore as it came")
                            .on_click(cx.listener(move |this, _, window, cx| {
                                let id = gone.clone();
                                this.change(cx, |settings| settings.drop_persona(&id));
                                this.choose_agent(id, window, cx);
                            })),
                    )
                })
                .when(!base, |row| {
                    let gone = id.clone();
                    row.child(
                        Button::new("delete-agent")
                            .ghost()
                            .small()
                            .label("Delete this agent")
                            .on_click(cx.listener(move |this, _, _, cx| {
                                let id = gone.clone();
                                this.change(cx, |settings| settings.drop_persona(&id));
                                this.agent_at = None;
                                cx.notify();
                            })),
                    )
                })
                .when(base && !changed, |row| {
                    row.child(div().px(px(8.)).child(small(
                        "Change it here and it is yours. The one that came stays a click away.",
                        m,
                    )))
                })
                .into_any_element(),
        ];
        page()
            .child(group(list, m))
            .child(part("This agent", m))
            .child(group(fields, m))
            .into_any_element()
    }

    /// What Connections shows of an instance signed in to and of one saved for the terminal.
    #[cfg(test)]
    pub fn stage_connections(&mut self, signed_in: Url, name: &str, saved: Url) {
        self.access.insert(signed_in.clone(), Access::In);
        self.names.insert(signed_in, name.into());
        self.saved = Some(saved);
    }

    /// Asks what is not known yet, when the popover opens.
    pub fn opened(&mut self, cx: &mut Context<Self>) {
        self.problem = None;
        let hosts = self.settings.read(cx).hosts.clone();
        hosts.into_iter().for_each(|origin| self.check(origin, cx));
        if let Some(agent) = self.catalog.read(cx).usual(self.settings.read(cx)) {
            self.ask(&agent, false, cx);
        }
        if let Some(cli) = self.library.read(cx).cli.clone() {
            cx.spawn(async move |this, cx| {
                let asked = cli.clone();
                let found = work(async move { asked.service().await }).await;
                let saved = work(async move { cli.saved().await }).await;
                let _ = this.update(cx, |this, cx| {
                    this.service = Some(found.map_err(|error| format!("{error:#}").into()));
                    this.saved = saved.ok().flatten();
                    if let Some(origin) = this.saved.clone() {
                        this.check(origin, cx);
                    }
                    cx.notify();
                });
            })
            .detach();
        }
        cx.notify();
    }

    /// The versions this app is made of and works with, one to a line: what a report of a
    /// fault should begin with.
    fn versions(&self, cx: &App) -> Vec<(&'static str, String, bool)> {
        let app = match env!("SCENA_APP_COMMIT") {
            "" => env!("CARGO_PKG_VERSION").to_string(),
            commit => format!("{} ({commit})", env!("CARGO_PKG_VERSION")),
        };
        let cli = match &self.library.read(cx).cli {
            Some(cli) => format!("{}, {}", cli.version, shorter(cli.program())),
            None => "not found".into(),
        };
        let (service, stale) = match &self.service {
            None => ("looking".to_string(), false),
            Some(Err(why)) => (format!("not known: {why}"), false),
            Some(Ok(service)) => {
                let long = match service.running.as_secs() {
                    days @ 172_800.. => format!("{} days", days / 86_400),
                    hours @ 7_200.. => format!("{} hours", hours / 3_600),
                    short => format!("{} minutes", short.div_ceil(60)),
                };
                let program = shorter(&service.program);
                match service.stale {
                    // The file is newer than the process: what runs is older than it says.
                    true => (
                        format!(
                            "started {long} ago, before {program} was updated to {}. Run \
                             scena update to restart it",
                            service.version
                        ),
                        true,
                    ),
                    false => (format!("{}, {program}, for {long}", service.version), false),
                }
            }
        };
        vec![
            ("Scena for macOS", app, false),
            ("Scena command line", cli, false),
            ("Scena on this Mac", service, stale),
            ("Yokai (Koi)", env!("KOI_VERSION").into(), false),
            ("GPUI", env!("GPUI_VERSION").into(), false),
        ]
    }

    fn ask(&self, agent: &str, anew: bool, cx: &mut Context<Self>) {
        let folder = self.settings.read(cx).workspace();
        if std::fs::create_dir_all(&folder).is_ok() {
            self.catalog
                .update(cx, |catalog, cx| catalog.ask(agent, folder, anew, cx));
        }
    }

    fn change(&self, cx: &mut App, change: impl FnOnce(&mut Settings)) {
        self.settings.update(cx, |settings, cx| {
            change(settings);
            cx.notify();
        });
    }

    /// Asks an instance who this Mac is signed in as.
    fn check(&mut self, origin: Url, cx: &mut Context<Self>) {
        let Some(cli) = self.library.read(cx).cli.clone() else {
            return;
        };
        if origin.scheme() != "https" {
            self.access.insert(origin, Access::Open);
            return cx.notify();
        }
        self.access.entry(origin.clone()).or_insert(Access::Asking);
        cx.spawn(async move |this, cx| {
            let asked = origin.clone();
            let who = work(async move { cli.who(&asked).await }).await;
            let _ = this.update(cx, |this, cx| {
                // Signing in is under way in the browser: its end says how it went.
                if this.access.get(&origin) == Some(&Access::SigningIn) {
                    return;
                }
                let is = match who {
                    Ok(Some(name)) => {
                        this.names.insert(origin.clone(), name);
                        Access::In
                    }
                    Ok(None) => Access::Out,
                    Err(_) => Access::Away,
                };
                this.access.insert(origin, is);
                cx.notify();
            });
        })
        .detach();
    }

    /// Signs in to an instance in the person's browser, through `scena auth login`. Their
    /// password never passes here.
    pub fn sign_in(&mut self, origin: Url, cx: &mut Context<Self>) {
        let Some(cli) = self.library.read(cx).cli.clone() else {
            return;
        };
        if self.access.get(&origin) == Some(&Access::SigningIn) {
            return;
        }
        self.access.insert(origin.clone(), Access::SigningIn);
        self.problem = None;
        cx.spawn(async move |this, cx| {
            let asked = origin.clone();
            let done = work(async move { cli.sign_in(&asked).await }).await;
            let _ = this.update(cx, |this, cx| {
                this.access.insert(origin.clone(), Access::Asking);
                if let Err(error) = done {
                    this.problem = Some(format!("Sign-in did not finish: {error:#}").into());
                }
                this.check(origin, cx);
                this.library.update(cx, |library, cx| library.refresh(cx));
                cx.notify();
            });
        })
        .detach();
        cx.notify();
    }

    /// Revokes this Mac's credential on an instance, through `scena auth logout`.
    fn sign_out(&mut self, origin: Url, cx: &mut Context<Self>) {
        let Some(cli) = self.library.read(cx).cli.clone() else {
            return;
        };
        self.access.insert(origin.clone(), Access::Asking);
        self.problem = None;
        cx.spawn(async move |this, cx| {
            let asked = origin.clone();
            let done = work(async move { cli.sign_out(&asked).await }).await;
            let _ = this.update(cx, |this, cx| {
                if let Err(error) = done {
                    this.problem = Some(format!("Sign-out did not finish: {error:#}").into());
                }
                this.names.remove(&origin);
                this.check(origin, cx);
                this.library.update(cx, |library, cx| library.refresh(cx));
                cx.notify();
            });
        })
        .detach();
        cx.notify();
    }

    /// Lists an instance in this app and turns to it.
    fn add_host(&mut self, origin: Url, cx: &mut Context<Self>) {
        self.change(cx, |settings| {
            if !settings.hosts.contains(&origin) {
                settings.hosts.push(origin.clone());
            }
            settings.place = Place::Host(origin.clone());
        });
        self.check(origin, cx);
    }

    /// Adds what the field names: an instance, or one shared canvas or artifact.
    fn connect(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let typed = self.field.read(cx).value();
        self.problem = None;
        match address(&typed) {
            Ok(Address::Instance(origin)) => self.add_host(origin, cx),
            Ok(Address::Link(url)) if subject_of(&url).is_some() => {
                let host = Place::Host(url.clone()).name();
                let kind = if url.path().contains("/boards/") {
                    "Canvas"
                } else {
                    "Artifact"
                };
                let opened = url.clone();
                self.change(cx, |settings| {
                    settings
                        .shared
                        .retain(|known| known.url.path() != url.path());
                    settings.shared.push(Shared {
                        title: format!("{kind} on {host}"),
                        url,
                    });
                });
                cx.emit(Connected(opened));
            }
            Ok(Address::Link(_)) => {
                self.problem =
                    Some("That link shows no canvas or artifact. Paste the whole link.".into());
                return cx.notify();
            }
            Err(error) => {
                let mut why = error.to_string();
                if let Some(first) = why.get_mut(..1) {
                    first.make_ascii_uppercase();
                }
                self.problem = Some(why.into());
                return cx.notify();
            }
        }
        self.field
            .update(cx, |field, cx| field.set_value("", window, cx));
        cx.notify();
    }

    fn choose_folder(&mut self, for_work: bool, cx: &mut Context<Self>) {
        let asked = cx.prompt_for_paths(PathPromptOptions {
            files: false,
            directories: true,
            multiple: false,
            prompt: Some(if for_work {
                "Use Folder".into()
            } else {
                "Allow".into()
            }),
        });
        cx.spawn(async move |this, cx| {
            let Ok(Ok(Some(chosen))) = asked.await else {
                return;
            };
            let Some(folder) = chosen.into_iter().next() else {
                return;
            };
            let _ = this.update(cx, |this, cx| match check_grant(&folder, &home()) {
                Ok(()) => this.change(cx, |settings| {
                    if for_work {
                        settings.workspace = Some(folder);
                    } else if !settings.folders.contains(&folder) {
                        settings.folders.push(folder);
                    }
                }),
                Err(error) => {
                    this.problem = Some(format!("{error:#}.").into());
                    cx.notify();
                }
            });
        })
        .detach();
    }

    // ---- The three pages ---------------------------------------------------------------------

    fn agent(&self, m: Margin, cx: &mut Context<Self>) -> AnyElement {
        let settings = self.settings.read(cx).clone();
        let catalog = self.catalog.read(cx);
        let Some(agents) = catalog.agents.clone() else {
            return small("Looking for agents on this Mac…", m).into_any_element();
        };
        let Some(usual) = catalog.usual(&settings) else {
            return div()
                .flex()
                .flex_col()
                .gap(px(6.))
                .child("No coding agent was found on this Mac.")
                .child(small(
                    "Install Claude Code, Codex, Cursor or OpenCode, sign in to it, then open \
                     Scena again.",
                    m,
                ))
                .into_any_element();
        };
        let choice = settings.choice(&usual);
        let offer = catalog.offers.get(&usual).cloned();
        let asking = catalog.asking.contains(&usual);
        let failed = catalog.failed.contains(&usual);
        let model = catalog.model_name(&choice);

        let me = cx.entity();
        let agent_chips = {
            let me = me.clone();
            let all = agents
                .iter()
                .map(|agent| (agent.clone(), agent::name(agent).into()))
                .collect();
            chips("pick-agent", all, Some(&usual), m, move |agent, _, cx| {
                let agent = agent.clone();
                me.update(cx, |this, cx| {
                    this.change(cx, |settings| settings.agent = Some(agent.clone()));
                    this.ask(&agent, false, cx);
                });
            })
        };
        let set = {
            let usual = usual.clone();
            move |me: &Entity<Self>, cx: &mut App, liking: Liking| {
                let usual = usual.clone();
                me.update(cx, |this, cx| {
                    this.change(cx, |settings| drop(settings.likings.insert(usual, liking)));
                });
            }
        };
        let models = offer.as_ref().map(|offer| {
            let (me, set, choice, offer) = (me.clone(), set.clone(), choice.clone(), offer.clone());
            let says = model.clone().unwrap_or_else(|| "Its own choice".into());
            picker("pick-model", says).dropdown_menu(move |menu, _, _| {
                offer
                    .models
                    .iter()
                    .fold(menu.scrollable(true), |menu, model| {
                        let (me, set, id) = (me.clone(), set.clone(), model.id.clone());
                        let effort = choice.effort.clone();
                        let chosen =
                            choice.model.as_ref().or(offer.own.as_ref()) == Some(&model.id);
                        let item = PopupMenuItem::new(model.name.clone()).checked(chosen);
                        menu.item(item.on_click(move |_, _, cx: &mut App| {
                            set(
                                &me,
                                cx,
                                Liking {
                                    model: Some(id.clone()),
                                    effort: effort.clone(),
                                },
                            );
                        }))
                    })
            })
        });
        let efforts = offer
            .filter(|offer| !offer.efforts.is_empty())
            .map(|offer| {
                let (me, model) = (me.clone(), choice.model.clone());
                let all = offer
                    .efforts
                    .iter()
                    .map(|effort| (effort.clone(), effort_name(effort).into()))
                    .collect();
                chips(
                    "pick-effort",
                    all,
                    choice.effort.as_ref(),
                    m,
                    move |effort, _, cx| {
                        let liking = Liking {
                            model: model.clone(),
                            effort: Some(effort.clone()),
                        };
                        set(&me, cx, liking);
                    },
                )
            });
        let state = match (asking, failed) {
            (true, _) => Some(small("Asking which models it offers…", m).into_any_element()),
            (_, true) => {
                let agent = usual.clone();
                let hint = agent::login(&usual).map_or("Sign in with its own app.".into(), |c| {
                    format!("Run {c} to sign in.")
                });
                Some(
                    div()
                        .flex()
                        .items_center()
                        .justify_between()
                        .gap(px(12.))
                        .child(small(
                            format!("{} did not name its models. {hint}", agent::name(&usual)),
                            m,
                        ))
                        .child(word_button(
                            "ask-again",
                            "Ask again",
                            false,
                            cx.listener(move |this, _, _, cx| this.ask(&agent, true, cx)),
                        ))
                        .into_any_element(),
                )
            }
            _ => None,
        };

        let starts = settings.feedback == Feedback::Start;
        let folders: Vec<AnyElement> = settings
            .folders
            .iter()
            .enumerate()
            .map(|(at, folder)| {
                line(shorter(folder), None, m)
                    .child(icon_button(
                        ("remove-folder", at),
                        IconName::Close,
                        "Stop sharing this folder",
                        cx.listener(move |this, _, _, cx| {
                            this.change(cx, |settings| {
                                if at < settings.folders.len() {
                                    settings.folders.remove(at);
                                }
                            });
                        }),
                    ))
                    .into_any_element()
            })
            .collect();
        let mut answers = vec![
            stacked("Agent", None, m)
                .child(agent_chips)
                .into_any_element(),
        ];
        answers.extend(models.map(|menu| line("Model", None, m).child(menu).into_any_element()));
        answers.extend(efforts.map(|efforts| {
            stacked(
                "Effort",
                Some("Lower answers sooner. Higher thinks longer."),
                m,
            )
            .child(efforts)
            .into_any_element()
        }));
        answers.extend(state.map(|state| {
            div()
                .px(px(14.))
                .py(px(10.))
                .child(state)
                .into_any_element()
        }));
        let comments = vec![
            line(
                "Bring comments here",
                Some("Those sent to the agent from what is open."),
                m,
            )
            .child(
                Switch::new("listen")
                    .checked(settings.listen)
                    .accessibility_label("Bring comments here")
                    .on_change(cx.listener(|this, on: &bool, _, cx| {
                        this.change(cx, |settings| settings.listen = *on);
                    })),
            )
            .into_any_element(),
            line(
                "Start on mine at once",
                Some("Comments from other people always wait for you."),
                m,
            )
            .child(
                Switch::new("starts")
                    .checked(starts)
                    .accessibility_label("Start on my comments at once")
                    .on_change(cx.listener(|this, on: &bool, _, cx| {
                        let feedback = if *on { Feedback::Start } else { Feedback::Ask };
                        this.change(cx, |settings| settings.feedback = feedback);
                    })),
            )
            .into_any_element(),
        ];
        let mut places = vec![
            line(
                shorter(&settings.workspace()),
                Some("New artifacts are made here."),
                m,
            )
            .child(word_button(
                "workspace",
                "Change",
                false,
                cx.listener(|this, _, _, cx| this.choose_folder(true, cx)),
            ))
            .into_any_element(),
        ];
        places.extend(folders);
        places.push(
            div()
                .px(px(6.))
                .py(px(6.))
                .flex()
                .child(
                    Button::new("add-folder")
                        .ghost()
                        .small()
                        .icon(icon(IconName::FolderPlus, 15., m.muted))
                        .label("Add a folder")
                        .on_click(cx.listener(|this, _, _, cx| this.choose_folder(false, cx))),
                )
                .into_any_element(),
        );
        let publishing = vec![
            line(
                "Publish without asking",
                Some(
                    "A file the agent places on a canvas of an instance is uploaded there at \
                     once. Off, each one waits for you in the conversation.",
                ),
                m,
            )
            .child(
                Switch::new("publish-freely")
                    .checked(settings.publish_freely)
                    .accessibility_label("Publish without asking")
                    .on_change(cx.listener(|this, on: &bool, _, cx| {
                        this.change(cx, |settings| settings.publish_freely = *on);
                    })),
            )
            .into_any_element(),
        ];
        page()
            .child(group(answers, m))
            .child(part("Comments from Scena", m))
            .child(group(comments, m))
            .child(part("Files on other Scenas", m))
            .child(group(publishing, m))
            .child(part("Folders the agent can edit", m))
            .child(group(places, m))
            .into_any_element()
    }

    fn connections(&self, m: Margin, cx: &mut Context<Self>) -> AnyElement {
        let settings = self.settings.read(cx).clone();
        let version = match &self.library.read(cx).cli {
            Some(cli) => format!("Scena {}", cli.version),
            None => "Scena was not found".into(),
        };
        let hosts: Vec<AnyElement> = settings
            .hosts
            .iter()
            .enumerate()
            .map(|(at, origin)| {
                let is = self.access.get(origin).copied().unwrap_or(Access::Asking);
                let terminal = self.saved.as_ref() == Some(origin);
                let says = match (is, self.names.get(origin)) {
                    (Access::Asking, _) => "Checking…".to_string(),
                    (Access::In, Some(name)) => format!("Signed in as {name}"),
                    (Access::In, None) => "Signed in".into(),
                    (Access::Out, _) => "Not signed in".into(),
                    (Access::SigningIn, _) => "Finish signing in in your browser".into(),
                    (Access::Open, _) => "On your network, no sign-in".into(),
                    (Access::Away, _) => "Not answering".into(),
                };
                let says = match terminal {
                    true => format!("{says} · also the terminal's default"),
                    false => says,
                };
                let (to, out, again, gone) = (
                    origin.clone(),
                    origin.clone(),
                    origin.clone(),
                    origin.clone(),
                );
                line(Place::Host(origin.clone()).name(), Some(&says), m)
                    .when(is == Access::Out, |line| {
                        line.child(word_button(
                            ("sign-in", at),
                            "Sign in",
                            true,
                            cx.listener(move |this, _, _, cx| this.sign_in(to.clone(), cx)),
                        ))
                    })
                    .when(is == Access::In, |line| {
                        line.child(word_button(
                            ("sign-out", at),
                            "Sign out",
                            false,
                            cx.listener(move |this, _, _, cx| this.sign_out(out.clone(), cx)),
                        ))
                    })
                    .when(is == Access::Away, |line| {
                        line.child(word_button(
                            ("ask-again", at),
                            "Try again",
                            false,
                            cx.listener(move |this, _, _, cx| {
                                this.access.insert(again.clone(), Access::Asking);
                                this.check(again.clone(), cx);
                                cx.notify();
                            }),
                        ))
                    })
                    .child(icon_button(
                        ("remove-host", at),
                        IconName::Close,
                        "Remove from this app",
                        cx.listener(move |this, _, _, cx| {
                            this.change(cx, |settings| {
                                settings.hosts.retain(|host| *host != gone);
                                if settings.place == Place::Host(gone.clone()) {
                                    settings.place = Place::Local;
                                }
                            });
                        }),
                    ))
                    .into_any_element()
            })
            .collect();
        let shared: Vec<AnyElement> = settings
            .shared
            .iter()
            .enumerate()
            .map(|(at, shared)| {
                line(shared.title.clone(), None, m)
                    .child(icon_button(
                        ("remove-shared", at),
                        IconName::Close,
                        "Remove from this app",
                        cx.listener(move |this, _, _, cx| {
                            this.change(cx, |settings| {
                                if at < settings.shared.len() {
                                    settings.shared.remove(at);
                                }
                            });
                        }),
                    ))
                    .into_any_element()
            })
            .collect();
        let mut places = vec![line("This Mac", Some(&version), m).into_any_element()];
        places.extend(hosts);
        // What `scena default set --remote` saved for the terminal is offered, never assumed.
        let offered = self
            .saved
            .clone()
            .filter(|saved| !settings.hosts.contains(saved));
        let offered = offered.map(|origin| {
            let add = origin.clone();
            let row = line(
                Place::Host(origin).name(),
                Some("The default in your terminal, saved with scena default set"),
                m,
            )
            .child(word_button(
                "add-saved",
                "Add",
                true,
                cx.listener(move |this, _, _, cx| this.add_host(add.clone(), cx)),
            ));
            vec![row.into_any_element()]
        });
        let connect = vec![
            div()
                .px(px(14.))
                .py(px(12.))
                .flex()
                .flex_col()
                .gap(px(8.))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(8.))
                        .child(div().flex_1().child(Input::new(&self.field)))
                        .child(word_button(
                            "connect",
                            "Connect",
                            true,
                            cx.listener(|this, _, window, cx| this.connect(window, cx)),
                        )),
                )
                .child(small(
                    "The address of your team's Scena, or the link to a canvas or artifact \
                     someone shared with you. Your agent joins a shared canvas with the role \
                     the link gives.",
                    m,
                ))
                .into_any_element(),
        ];
        page()
            .child(group(places, m))
            .children(offered.map(|offered| group(offered, m)))
            .when(!shared.is_empty(), |page| {
                page.child(part("Shared with you", m))
                    .child(group(many(shared), m))
            })
            .child(part("Connect to another Scena", m))
            .child(group(connect, m))
            .into_any_element()
    }

    fn general(&self, m: Margin, cx: &mut Context<Self>) -> AnyElement {
        let settings = self.settings.read(cx).clone();
        let me = cx.entity();
        let looks = {
            let me = me.clone();
            let all = Appearance::ALL
                .map(|look| (look, look.name().into()))
                .into();
            chips(
                "look",
                all,
                Some(&settings.appearance),
                m,
                move |look, _, cx| {
                    let look = *look;
                    me.update(cx, |this, cx| {
                        this.change(cx, |settings| settings.appearance = look)
                    });
                },
            )
        };
        let faces = {
            let all = Typeface::ALL.map(|face| (face, face.name().into())).into();
            chips(
                "face",
                all,
                Some(&settings.typeface),
                m,
                move |face, _, cx| {
                    let face = *face;
                    me.update(cx, |this, cx| {
                        this.change(cx, |settings| settings.typeface = face)
                    });
                },
            )
        };
        let resize = |larger: bool| {
            let to = crate::theme::step(settings.text_size, larger);
            let (id, name, says) = match larger {
                true => ("larger-text", IconName::Plus, "Larger text (⌘+)"),
                false => ("smaller-text", IconName::Minus, "Smaller text (⌘−)"),
            };
            let change = cx.listener(move |this, _, _, cx| {
                if let Some(to) = to {
                    this.change(cx, |settings| settings.text_size = to);
                }
            });
            icon_button(id, name, says, change).disabled(to.is_none())
        };
        let size = div()
            .flex()
            .items_center()
            .gap(px(2.))
            .child(resize(false))
            .child(
                div()
                    .id("designed-text")
                    .w(px(52.))
                    .text_center()
                    .cursor_pointer()
                    .child(format!("{:.0}%", settings.text_size * 100.))
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.change(cx, |settings| settings.text_size = SIZES[2]);
                    })),
            )
            .child(resize(true));
        let look = vec![line("Appearance", None, m).child(looks).into_any_element()];
        let reading = vec![
            line(
                "Text size",
                Some("Also ⌘+ and ⌘−. ⌘0 is the designed size."),
                m,
            )
            .child(size)
            .into_any_element(),
            line(
                "Typeface",
                Some("System is the face of macOS, for those who read it more easily."),
                m,
            )
            .child(faces)
            .into_any_element(),
            line("Bolder text", None, m)
                .child(
                    Switch::new("bolder")
                        .checked(settings.bolder_text)
                        .accessibility_label("Bolder text")
                        .on_change(cx.listener(|this, on: &bool, _, cx| {
                            this.change(cx, |settings| settings.bolder_text = *on);
                        })),
                )
                .into_any_element(),
            line(
                "More contrast",
                Some("Darker lines and text. Always on when macOS is set to increase contrast."),
                m,
            )
            .child(
                Switch::new("contrast")
                    .checked(settings.more_contrast)
                    .accessibility_label("More contrast")
                    .on_change(cx.listener(|this, on: &bool, _, cx| {
                        this.change(cx, |settings| settings.more_contrast = *on);
                    })),
            )
            .into_any_element(),
        ];
        page()
            .child(group(look, m))
            .child(part("Reading", m))
            .child(group(reading, m))
            .into_any_element()
    }

    fn keys(&self, m: Margin) -> AnyElement {
        const WINDOW: [(&str, &[&str]); 5] = [
            ("New chat", &["⌘", "N"]),
            ("New canvas", &["⇧", "⌘", "N"]),
            ("Add an artifact", &["⌘", "O"]),
            ("Reload what is open", &["⌘", "R"]),
            ("Close what is open", &["⌘", "W"]),
        ];
        const VIEW: [(&str, &[&str]); 6] = [
            ("Show or hide the chat", &["⌘", "L"]),
            ("Show or hide the sidebar", &["⌘", "\\"]),
            ("Zen mode", &["⇧", "⌘", "F"]),
            ("Larger text", &["⌘", "+"]),
            ("Smaller text", &["⌘", "−"]),
            ("Text as designed", &["⌘", "0"]),
        ];
        const AGENT: [(&str, &[&str]); 4] = [
            ("Send", &["↵"]),
            ("Say what waits now", &["⌘", "↵"]),
            ("Stop the agent", &["⌘", "."]),
            ("Settings", &["⌘", ","]),
        ];
        let rows = |all: &[(&'static str, &'static [&'static str])]| -> Vec<AnyElement> {
            all.iter()
                .map(|(what, caps)| line(*what, None, m).child(keys(caps, m)).into_any_element())
                .collect()
        };
        page()
            .child(group(rows(&WINDOW), m))
            .child(part("View", m))
            .child(group(rows(&VIEW), m))
            .child(part("Conversation", m))
            .child(group(rows(&AGENT), m))
            .into_any_element()
    }

    fn about(&self, m: Margin, cx: &mut Context<Self>) -> AnyElement {
        let versions = self.versions(cx);
        let copy = versions.clone();
        // The app itself is named over the list.
        let rows = versions.into_iter().skip(1).map(|(name, says, warns)| {
            // A dot says at a glance whether a part is as it should be.
            let dot = if warns { m.rust } else { m.border };
            div()
                .px(px(14.))
                .py(px(11.))
                .flex()
                .items_start()
                .gap(px(10.))
                .child(
                    div()
                        .mt(px(7.))
                        .size(px(7.))
                        .flex_none()
                        .rounded_full()
                        .bg(dot),
                )
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .child(name)
                        .child(small(says, m).when(warns, |says| says.text_color(m.rust))),
                )
                .into_any_element()
        });
        let app = match env!("SCENA_APP_COMMIT") {
            "" => format!("Version {}", env!("CARGO_PKG_VERSION")),
            commit => format!("Version {}, built from {commit}", env!("CARGO_PKG_VERSION")),
        };
        page()
            .child(
                div()
                    .py(px(6.))
                    .flex()
                    .items_center()
                    .gap(px(14.))
                    .child(
                        div()
                            .size(px(52.))
                            .flex()
                            .flex_none()
                            .items_center()
                            .justify_center()
                            .rounded(px(13.))
                            .border_1()
                            .border_color(m.border)
                            .bg(m.paper)
                            .child(symbol(m, 22.)),
                    )
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .child(heading("Scena for macOS", 20., m))
                            .child(small(app, m)),
                    )
                    .child(word_button(
                        "copy-versions",
                        "Copy details",
                        false,
                        move |_, _, cx| {
                            let lines: Vec<_> = copy
                                .iter()
                                .map(|(name, says, _)| format!("{name}: {says}"))
                                .collect();
                            cx.write_to_clipboard(gpui::ClipboardItem::new_string(
                                lines.join("\n"),
                            ));
                        },
                    )),
            )
            .child(part("What it runs on", m))
            .child(group(rows.collect(), m))
            .into_any_element()
    }
}

/// A page of settings: its groups, one under the other.
fn page() -> gpui::Div {
    div().flex().flex_col().gap(px(10.))
}

/// A line of settings: what it is, a word about it, and its control.
fn line(says: impl Into<SharedString>, about: Option<&str>, m: Margin) -> gpui::Div {
    div()
        .min_h(px(46.))
        .px(px(14.))
        .py(px(8.))
        .flex()
        .items_center()
        .gap(px(12.))
        .child(
            div()
                .flex_1()
                .min_w_0()
                .child(div().truncate().child(says.into()))
                .children(about.map(|about| small(about.to_string(), m))),
        )
}

/// A setting whose choices take the width: its name over them.
fn stacked(says: &'static str, about: Option<&str>, m: Margin) -> gpui::Div {
    div()
        .px(px(14.))
        .py(px(12.))
        .flex()
        .flex_col()
        .gap(px(8.))
        .child(
            div()
                .child(says)
                .children(about.map(|about| small(about.to_string(), m))),
        )
}

fn part(says: &'static str, m: Margin) -> gpui::Div {
    div()
        .pt(px(10.))
        .px(px(4.))
        .text_size(px(12.))
        .font_weight(weight(FontWeight::SEMIBOLD))
        .text_color(m.muted)
        .child(says)
}

fn picker(id: &'static str, says: String) -> Button {
    Button::new(id)
        .outline()
        .small()
        .h(px(32.))
        .px(px(10.))
        .label(says)
        .dropdown_caret(true)
}

/// A path as people say it: from the home folder.
fn shorter(path: &std::path::Path) -> String {
    match path.strip_prefix(home()) {
        Ok(rest) => PathBuf::from("~").join(rest).display().to_string(),
        Err(_) => path.display().to_string(),
    }
}

impl Render for Preferences {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let m = margin(cx);
        let (title, about, page) = match self.tab {
            Tab::Agents => (
                "Agents",
                "Who you work with on a canvas. Each has a name and is told what it does.",
                self.agents(m, cx),
            ),
            Tab::Agent => (
                "Defaults",
                "Who answers when an agent names nobody, what reaches the chat and where it \
                 may write.",
                self.agent(m, cx),
            ),
            Tab::Connections => (
                "Connections",
                "The Scena on this Mac, your team's, and what was shared with you.",
                self.connections(m, cx),
            ),
            Tab::General => (
                "Appearance",
                "How the app looks and how its text is set.",
                self.general(m, cx),
            ),
            Tab::Keys => (
                "Shortcuts",
                "Everything the keyboard does here.",
                self.keys(m),
            ),
            Tab::About => (
                "About",
                "What this app is made of. Copy it into a report of a fault.",
                self.about(m, cx),
            ),
        };
        let pages = [
            ("Agents", IconName::Bot, Tab::Agents),
            ("Defaults", IconName::Wrench, Tab::Agent),
            ("Connections", IconName::Cable, Tab::Connections),
            ("Appearance", IconName::Palette, Tab::General),
            ("Shortcuts", IconName::Keyboard, Tab::Keys),
            ("About", IconName::Info, Tab::About),
        ]
        .map(|(says, name, to)| {
            let chosen = self.tab == to;
            row(says, chosen, m)
                .child(icon(name, 15., if chosen { m.ink } else { m.muted }))
                .child(says)
                .on_click(cx.listener(move |this, _, _, cx| {
                    (this.tab, this.problem) = (to, None);
                    cx.notify();
                }))
        });
        let room = f32::from(window.viewport_size().height) - 80.;
        div()
            .w(px(WIDE))
            .h(px(TALL).min(fixed(room)))
            .flex()
            .text_size(px(14.))
            .text_color(m.ink)
            .child(
                div()
                    .w(px(RAIL))
                    .h_full()
                    .flex_none()
                    .p(px(10.))
                    .flex()
                    .flex_col()
                    .gap(px(2.))
                    .border_r_1()
                    .border_color(m.border)
                    .bg(m.frame)
                    .child(
                        div()
                            .px(px(8.))
                            .pt(px(8.))
                            .pb(px(12.))
                            .child(heading("Settings", 20., m)),
                    )
                    .children(pages),
            )
            .child(
                div().flex_1().min_w_0().h_full().child(
                    div()
                        .id("page")
                        .size_full()
                        .p(px(20.))
                        .overflow_y_scrollbar()
                        .child(
                            div()
                                .pb(px(14.))
                                .child(
                                    div()
                                        .text_size(px(16.))
                                        .font_weight(weight(FontWeight::SEMIBOLD))
                                        .child(title),
                                )
                                .child(small(about, m)),
                        )
                        .child(page)
                        .children(self.problem.clone().map(|problem| {
                            div()
                                .pt(px(12.))
                                .text_color(m.rust)
                                .text_size(px(13.))
                                .child(problem)
                        })),
                ),
            )
    }
}
