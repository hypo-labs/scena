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
use gpui_component::input::{Input, InputEvent, InputState};
use gpui_component::menu::{DropdownMenu as _, PopupMenuItem};
use gpui_component::scroll::ScrollableElement as _;
use gpui_component::switch::Switch;
use gpui_component_assets::IconName;
use url::Url;

use super::{heading, icon, icon_button, many, small, word_button};
use crate::agent::{self, Catalog, effort_name};
use crate::library::{Library, work};
use crate::scena::{Address, Place, Service, address, subject_of};
use crate::settings::{Feedback, Liking, Settings, Shared, check_grant, home};
use crate::theme::{Appearance, Margin, R_CONTROL, SIZES, Typeface, fixed, margin, px, weight};

const WIDE: f32 = 420.;
const TALL: f32 = 520.;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tab {
    Agent,
    Connections,
    General,
}

#[derive(Clone, Copy, PartialEq)]
enum Access {
    Asking,
    In,
    Out,
    SigningIn,
}

pub struct Preferences {
    settings: Entity<Settings>,
    catalog: Entity<Catalog>,
    library: Entity<Library>,
    pub tab: Tab,
    field: Entity<InputState>,
    access: HashMap<Url, Access>,
    /// The Scena that answers on this Mac, once it was asked.
    service: Option<Result<Service, SharedString>>,
    problem: Option<SharedString>,
}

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
        cx.observe(&settings, |_, _, cx| cx.notify()).detach();
        cx.observe(&catalog, |_, _, cx| cx.notify()).detach();
        cx.observe(&library, |_, _, cx| cx.notify()).detach();
        Self {
            settings,
            catalog,
            library,
            tab: Tab::Agent,
            field,
            access: HashMap::new(),
            service: None,
            problem: None,
        }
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
                let found = work(async move { cli.service().await }).await;
                let _ = this.update(cx, |this, cx| {
                    this.service = Some(found.map_err(|error| format!("{error:#}").into()));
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

    fn check(&mut self, origin: Url, cx: &mut Context<Self>) {
        let Some(cli) = self.library.read(cx).cli.clone() else {
            return;
        };
        self.access.entry(origin.clone()).or_insert(Access::Asking);
        cx.spawn(async move |this, cx| {
            let asked = origin.clone();
            let signed_in = work(async move { Ok(cli.signed_in(&asked).await) }).await;
            let _ = this.update(cx, |this, cx| {
                let is = if matches!(signed_in, Ok(true)) {
                    Access::In
                } else {
                    Access::Out
                };
                this.access.insert(origin, is);
                cx.notify();
            });
        })
        .detach();
    }

    /// Signs in to an instance in the person's browser. Their password never passes here.
    pub fn sign_in(&mut self, origin: Url, cx: &mut Context<Self>) {
        let Some(cli) = self.library.read(cx).cli.clone() else {
            return;
        };
        self.access.insert(origin.clone(), Access::SigningIn);
        self.problem = None;
        cx.spawn(async move |this, cx| {
            let asked = origin.clone();
            let done = work(async move { cli.sign_in(&asked).await }).await;
            let _ = this.update(cx, |this, cx| {
                this.access.insert(
                    origin,
                    if done.is_ok() {
                        Access::In
                    } else {
                        Access::Out
                    },
                );
                if let Err(error) = done {
                    this.problem = Some(format!("Sign-in did not finish: {error:#}").into());
                }
                this.library.update(cx, |library, cx| library.refresh(cx));
                cx.notify();
            });
        })
        .detach();
        cx.notify();
    }

    /// Adds what the field names: an instance, or one shared canvas or artifact.
    fn connect(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let typed = self.field.read(cx).value();
        self.problem = None;
        match address(&typed) {
            Ok(Address::Instance(origin)) => {
                self.change(cx, |settings| {
                    if !settings.hosts.contains(&origin) {
                        settings.hosts.push(origin.clone());
                    }
                    settings.place = Place::Host(origin.clone());
                });
                self.check(origin, cx);
            }
            Ok(Address::Link(url)) if subject_of(&url).is_some() => {
                let host = Place::Host(url.clone()).name();
                let kind = if url.path().contains("/boards/") {
                    "Canvas"
                } else {
                    "Artifact"
                };
                self.change(cx, |settings| {
                    settings
                        .shared
                        .retain(|known| known.url.path() != url.path());
                    settings.shared.push(Shared {
                        title: format!("{kind} on {host}"),
                        url,
                    });
                });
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
        let agent_menu = {
            let (me, usual) = (me.clone(), usual.clone());
            picker("pick-agent", agent::name(&usual)).dropdown_menu(move |menu, _, _| {
                agents.iter().fold(menu, |menu, agent| {
                    let (me, agent) = (me.clone(), agent.clone());
                    let item = PopupMenuItem::new(agent::name(&agent)).checked(agent == usual);
                    menu.item(item.on_click(move |_, _, cx: &mut App| {
                        me.update(cx, |this, cx| {
                            this.change(cx, |settings| settings.agent = Some(agent.clone()));
                            this.ask(&agent, false, cx);
                        });
                    }))
                })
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
                let (me, choice) = (me.clone(), choice.clone());
                let says = choice
                    .effort
                    .as_deref()
                    .map_or("Its own choice".into(), effort_name);
                picker("pick-effort", says).dropdown_menu(move |menu, _, _| {
                    offer.efforts.iter().fold(menu, |menu, effort| {
                        let (me, set, model) = (me.clone(), set.clone(), choice.model.clone());
                        let chosen = choice.effort.as_ref() == Some(effort);
                        let item = PopupMenuItem::new(effort_name(effort)).checked(chosen);
                        let effort = effort.clone();
                        menu.item(item.on_click(move |_, _, cx: &mut App| {
                            set(
                                &me,
                                cx,
                                Liking {
                                    model: model.clone(),
                                    effort: Some(effort.clone()),
                                },
                            );
                        }))
                    })
                })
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
        div()
            .flex()
            .flex_col()
            .gap(px(12.))
            .child(line("Agent", None, m).child(agent_menu))
            .children(models.map(|menu| line("Model", None, m).child(menu)))
            .children(efforts.map(|menu| line("Effort", None, m).child(menu)))
            .children(state)
            .child(part("Comments from Scena", m))
            .child(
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
                ),
            )
            .child(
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
                ),
            )
            .child(part("Folders the agent can edit", m))
            .child(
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
                )),
            )
            .children(folders)
            .child(
                div().flex().child(
                    Button::new("add-folder")
                        .ghost()
                        .small()
                        .icon(icon(IconName::FolderPlus, 15., m.muted))
                        .label("Add a folder")
                        .on_click(cx.listener(|this, _, _, cx| this.choose_folder(false, cx))),
                ),
            )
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
                let says = match is {
                    Access::Asking => "Checking…",
                    Access::In => "Connected",
                    Access::Out => "Not signed in",
                    Access::SigningIn => "Finish signing in in your browser",
                };
                let (to, gone) = (origin.clone(), origin.clone());
                line(Place::Host(origin.clone()).name(), Some(says), m)
                    .when(is == Access::Out, |line| {
                        line.child(word_button(
                            ("sign-in", at),
                            "Sign in",
                            true,
                            cx.listener(move |this, _, _, cx| this.sign_in(to.clone(), cx)),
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
        div()
            .flex()
            .flex_col()
            .gap(px(12.))
            .child(line("This Mac", Some(&version), m))
            .children(hosts)
            .when(!shared.is_empty(), |page| {
                page.child(part("Shared with you", m))
                    .children(many(shared))
            })
            .child(part("Connect to another Scena", m))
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
                "The address of your team's Scena, or the link to a canvas or artifact someone \
                 shared with you.",
                m,
            ))
            .into_any_element()
    }

    fn general(&self, m: Margin, cx: &mut Context<Self>) -> AnyElement {
        let now = self.settings.read(cx).appearance;
        let looks: Vec<_> = Appearance::ALL
            .into_iter()
            .map(|look| {
                tab(look.name(), look == now, m).on_click(cx.listener(move |this, _, _, cx| {
                    this.change(cx, |settings| settings.appearance = look);
                }))
            })
            .collect();
        let settings = self.settings.read(cx).clone();
        let faces: Vec<_> = Typeface::ALL
            .into_iter()
            .map(|face| {
                let chosen = face == settings.typeface;
                tab(face.name(), chosen, m).on_click(cx.listener(move |this, _, _, cx| {
                    this.change(cx, |settings| settings.typeface = face);
                }))
            })
            .collect();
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
        let versions = self.versions(cx);
        let keys = [
            ("Larger or smaller text", "⌘+  ⌘−"),
            ("Text as designed", "⌘0"),
            ("New chat", "⌘N"),
            ("New canvas", "⇧⌘N"),
            ("Add artifact", "⌘O"),
            ("Show or hide the chat", "⌘L"),
            ("Show or hide the sidebar", "⌘\\"),
            ("Zen mode", "⇧⌘F"),
            ("Stop the agent", "⌘."),
            ("Say what waits now", "⌘↵"),
        ];
        div()
            .flex()
            .flex_col()
            .gap(px(12.))
            .child(
                line("Appearance", None, m).child(div().flex().gap(px(2.)).children(many(looks))),
            )
            .child(part("Reading", m))
            .child(line("Text size", None, m).child(size))
            .child(
                line(
                    "Typeface",
                    Some("System is the face of macOS, for those who read it more easily."),
                    m,
                )
                .child(div().flex().gap(px(2.)).children(many(faces))),
            )
            .child(
                line("Bolder text", None, m).child(
                    Switch::new("bolder")
                        .checked(settings.bolder_text)
                        .accessibility_label("Bolder text")
                        .on_change(cx.listener(|this, on: &bool, _, cx| {
                            this.change(cx, |settings| settings.bolder_text = *on);
                        })),
                ),
            )
            .child(
                line(
                    "More contrast",
                    Some(
                        "Darker lines and text. Always on when macOS is set to increase contrast.",
                    ),
                    m,
                )
                .child(
                    Switch::new("contrast")
                        .checked(settings.more_contrast)
                        .accessibility_label("More contrast")
                        .on_change(cx.listener(|this, on: &bool, _, cx| {
                            this.change(cx, |settings| settings.more_contrast = *on);
                        })),
                ),
            )
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .child(part("Versions", m))
                    .child(icon_button("copy-versions", IconName::Copy, "Copy", {
                        let all = versions.clone();
                        move |_, _, cx| {
                            let lines: Vec<_> = all
                                .iter()
                                .map(|(name, says, _)| format!("{name}: {says}"))
                                .collect();
                            cx.write_to_clipboard(gpui::ClipboardItem::new_string(
                                lines.join("\n"),
                            ));
                        }
                    })),
            )
            .children(versions.into_iter().map(|(name, says, warns)| {
                let color = if warns { m.rust } else { m.muted };
                div()
                    .flex()
                    .items_start()
                    .gap(px(12.))
                    .child(div().w(px(150.)).flex_none().child(name))
                    .child(div().flex_1().min_w_0().text_color(color).child(says))
            }))
            .child(part("Keys", m))
            .children(
                keys.map(|(what, key)| {
                    line(what, None, m).child(div().text_color(m.muted).child(key))
                }),
            )
            .into_any_element()
    }
}

/// A line of settings: what it is, a word about it, and its control.
fn line(says: impl Into<SharedString>, about: Option<&str>, m: Margin) -> gpui::Div {
    div()
        .min_h(px(32.))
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

fn part(says: &'static str, m: Margin) -> gpui::Div {
    div()
        .pt(px(8.))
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

fn tab(says: &'static str, chosen: bool, m: Margin) -> gpui::Stateful<gpui::Div> {
    div()
        .id(says)
        .h(px(30.))
        .px(px(11.))
        .flex()
        .items_center()
        .rounded(px(R_CONTROL))
        .cursor_pointer()
        .when(chosen, |tab| {
            tab.bg(m.active).font_weight(weight(FontWeight::SEMIBOLD))
        })
        .when(!chosen, |tab| {
            tab.text_color(m.muted).hover(|tab| tab.bg(m.hover))
        })
        .child(says)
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
        let page = match self.tab {
            Tab::Agent => self.agent(m, cx),
            Tab::Connections => self.connections(m, cx),
            Tab::General => self.general(m, cx),
        };
        let tabs = [
            ("Agent", Tab::Agent),
            ("Connections", Tab::Connections),
            ("General", Tab::General),
        ]
        .map(|(says, to)| {
            tab(says, self.tab == to, m).on_click(cx.listener(move |this, _, _, cx| {
                (this.tab, this.problem) = (to, None);
                cx.notify();
            }))
        });
        let room = f32::from(window.viewport_size().height) - 80.;
        div()
            .w(px(WIDE))
            .h(px(TALL).min(fixed(room)))
            .flex()
            .flex_col()
            .text_size(px(14.))
            .text_color(m.ink)
            .child(
                div()
                    .px(px(18.))
                    .pt(px(18.))
                    .pb(px(10.))
                    .flex()
                    .flex_col()
                    .gap(px(12.))
                    .child(heading("Settings", 22., m))
                    .child(div().ml(px(-6.)).flex().gap(px(2.)).children(tabs)),
            )
            .child(
                div().flex_1().min_h_0().child(
                    div()
                        .id("page")
                        .size_full()
                        .px(px(18.))
                        .pb(px(18.))
                        .overflow_y_scrollbar()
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
