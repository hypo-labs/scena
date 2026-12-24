//! What there is: the canvases and artifacts of one Scena, and the conversations.

use gpui::{
    AnyElement, App, ClipboardItem, Context, Div, Entity, EventEmitter, FontWeight, IntoElement,
    Render, SharedString, Window, div, prelude::*,
};
use gpui_component::Selectable as _;
use gpui_component::Sizable as _;
use gpui_component::button::{Button, ButtonVariants as _};
use gpui_component::menu::{ContextMenuExt as _, DropdownMenu as _, PopupMenuItem};
use gpui_component::popover::Popover;
use gpui_component::scroll::ScrollableElement as _;
use gpui_component_assets::IconName;
use yokai::chat::store::Titled;

use super::preferences::Preferences;
use super::{icon, icon_button, many, row, small, symbol, word_button};
use crate::library::{Library, State};
use crate::scena::{Item, Kind, Place, Subject};
use crate::settings::Settings;
use crate::talk::{TalkEvent, Talks};
use crate::theme::{Margin, fixed, margin, px, weight};

/// How many of a kind show before the rest are asked for.
const FEW: usize = 7;

pub enum SidebarEvent {
    Open(Subject),
    Link(url::Url),
    Talk(u64),
    NewTalk,
    NewCanvas,
    AddFile,
    Home,
    Hide,
    Zen,
    /// Open the person's agents on one of them, or where a new one is described.
    Agent(Option<String>),
    /// Talk to one of the person's agents about what is open.
    TalkWith(String),
    /// Sign in to the instance that is listed, here in the app.
    SignIn(url::Url),
    /// Sign out of it: the agent's credential and the pages' session.
    SignOut(url::Url),
}

pub struct Sidebar {
    settings: Entity<Settings>,
    library: Entity<Library>,
    talks: Entity<Talks>,
    preferences: Entity<Preferences>,
    pub open: Option<Subject>,
    pub preferring: bool,
    /// The person's agents are open, and on which of them. The inner None is a new one.
    pub agents: Option<Option<String>>,
    all: [bool; 3],
    archived: bool,
}

impl EventEmitter<SidebarEvent> for Sidebar {}

impl Sidebar {
    pub fn new(
        settings: Entity<Settings>,
        library: Entity<Library>,
        talks: Entity<Talks>,
        preferences: Entity<Preferences>,
        cx: &mut Context<Self>,
    ) -> Self {
        cx.observe(&library, |_, _, cx| cx.notify()).detach();
        cx.observe(&settings, |_, _, cx| cx.notify()).detach();
        // Not on every word an agent writes: only when the lists change.
        cx.subscribe(&talks, |_, _, event, cx| {
            if matches!(event, TalkEvent::Listed) {
                cx.notify();
            }
        })
        .detach();
        Self {
            settings,
            library,
            talks,
            preferences,
            open: None,
            preferring: false,
            agents: None,
            all: [false; 3],
            archived: false,
        }
    }

    fn head(says: &'static str, m: Margin) -> Div {
        div()
            .h(px(28.))
            .mt(px(14.))
            .pl(px(8.))
            .flex()
            .items_center()
            .justify_between()
            .text_size(px(12.))
            .font_weight(weight(FontWeight::SEMIBOLD))
            .text_color(m.muted)
            .child(says)
    }

    fn item(&self, item: &Item, m: Margin, cx: &mut Context<Self>) -> AnyElement {
        let subject = item.subject.clone();
        let chosen = self.open.as_ref() == Some(&subject);
        let name = match subject.kind {
            Kind::Canvas => IconName::Shapes,
            Kind::Artifact => IconName::File,
        };
        let to = subject.clone();
        let id = SharedString::from(format!("item-{}", subject.id));
        row(id, chosen, m)
            .child(icon(name, 15., m.muted))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .truncate()
                    .child(item.title.clone()),
            )
            .when(item.open_threads > 0, |row| {
                row.child(
                    div()
                        .px(px(6.))
                        .rounded_full()
                        .bg(m.active)
                        .text_size(px(11.))
                        .line_height(px(17.))
                        .text_color(m.ink)
                        .child(item.open_threads.to_string()),
                )
            })
            .on_click(cx.listener(move |_, _, _, cx| cx.emit(SidebarEvent::Open(to.clone()))))
            .context_menu(move |menu, _, _| {
                let id = subject.id.to_string();
                menu.item(
                    PopupMenuItem::new("Copy ID").on_click(move |_, _, cx: &mut App| {
                        cx.write_to_clipboard(ClipboardItem::new_string(id.clone()));
                    }),
                )
            })
            .into_any_element()
    }

    /// The first few of a list, and the way to the rest.
    fn few<T>(
        &self,
        which: usize,
        list: Vec<T>,
        m: Margin,
        cx: &mut Context<Self>,
        mut draw: impl FnMut(&Self, T, &mut Context<Self>) -> AnyElement,
    ) -> Vec<AnyElement> {
        let (count, all) = (list.len(), self.all[which]);
        let shown = if all { count } else { FEW };
        let mut rows: Vec<AnyElement> = list
            .into_iter()
            .take(shown)
            .map(|one| draw(self, one, cx))
            .collect();
        if count > FEW {
            let says = if all {
                "Show fewer".to_string()
            } else {
                format!("Show all {count}")
            };
            rows.push(
                row(("more", which), false, m)
                    .pl(px(32.))
                    .text_size(px(13.))
                    .text_color(m.muted)
                    .child(says)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.all[which] ^= true;
                        cx.notify();
                    }))
                    .into_any_element(),
            );
        }
        rows
    }

    fn talk(&self, titled: Titled, m: Margin, cx: &mut Context<Self>) -> AnyElement {
        let talks = self.talks.read(cx);
        let id = titled.id;
        let (at_work, away) = (talks.is_at_work(id), titled.archived);
        let fresh = talks.about.get(&id).is_some_and(|about| about.fresh);
        // Present on its canvas as an agent of its own, whether or not it is in front.
        let present = talks.is_seated(id);
        let part = talks
            .part(Some(id))
            .map(|part| part.name.trim().to_string());
        let part = part.filter(|name| !name.is_empty());
        let mark = if at_work {
            div()
                .size(px(7.))
                .rounded_full()
                .border_2()
                .border_color(m.rust)
        } else {
            div()
                .size(px(7.))
                .rounded_full()
                .when(fresh, |dot| dot.bg(m.rust))
                .when(present && !fresh, |dot| dot.bg(m.alive()))
        };
        let all = self.talks.clone();
        let name = titled.title.clone();
        row(("talk", id), talks.front == Some(id), m)
            .group("talk")
            .child(if at_work || fresh || present {
                div()
                    .w(px(15.))
                    .flex()
                    .justify_center()
                    .child(mark)
                    .into_any_element()
            } else {
                icon(IconName::MessageSquare, 15., m.muted).into_any_element()
            })
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .truncate()
                    .when(fresh, |title| {
                        title.font_weight(weight(FontWeight::SEMIBOLD))
                    })
                    .child(titled.title),
            )
            // Its role on the canvas, when it has one: what tells it from its neighbors.
            .children(part.map(|part| {
                div()
                    .flex_none()
                    .max_w(px(92.))
                    .truncate()
                    .px(px(6.))
                    .rounded(px(5.))
                    .bg(m.active)
                    .text_size(px(11.))
                    .text_color(m.muted)
                    .child(part)
            }))
            .on_click(cx.listener(move |_, _, _, cx| cx.emit(SidebarEvent::Talk(id))))
            .context_menu(move |menu, _, _| {
                let (talks, gone, named) = (all.clone(), all.clone(), name.clone());
                let says = if away { "Put back" } else { "Archive" };
                menu.item(PopupMenuItem::new(says).disabled(at_work).on_click(
                    move |_, _, cx: &mut App| {
                        talks.update(cx, |talks, cx| talks.archive(id, !away, cx));
                    },
                ))
                .separator()
                .item(PopupMenuItem::new("Delete…").disabled(at_work).on_click(
                    move |_, window, cx: &mut App| {
                        // For good, so it is asked once.
                        let asked = window.prompt(
                            gpui::PromptLevel::Warning,
                            &format!("Delete \u{201c}{named}\u{201d}?"),
                            Some(
                                "The conversation is deleted from this Mac. What the agent \
                                  made in Scena stays.",
                            ),
                            &["Delete", "Cancel"],
                            cx,
                        );
                        let gone = gone.clone();
                        cx.spawn(async move |cx| {
                            if asked.await == Ok(0) {
                                gone.update(cx, |talks, cx| talks.delete(id, cx));
                            }
                        })
                        .detach();
                    },
                ))
            })
            .into_any_element()
    }

    /// The person's agents: who they work with on what is open. A click starts a
    /// conversation with one, or brings the one already there in front. Each shows whether
    /// it is present on the canvas and whether it is at work.
    fn agents(&self, m: Margin, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let talks = self.talks.read(cx);
        // While their own place is open, the one shown there. Else the one in front.
        let front = talks.part(talks.front).and_then(|part| part.agent.clone());
        let shown = match &self.agents {
            Some(shown) => shown.clone(),
            None => front,
        };
        let mut rows: Vec<AnyElement> = (self.settings.read(cx).personas().into_iter())
            .enumerate()
            .map(|(at, persona)| {
                let there = talks.talk_as(&persona.id);
                let at_work = there.is_some_and(|id| talks.is_at_work(id));
                let present = there.is_some_and(|id| talks.is_seated(id));
                let chosen = shown.as_deref() == Some(persona.id.as_str());
                let (id, talk) = (persona.id.clone(), persona.id.clone());
                let mark = div()
                    .size(px(7.))
                    .flex_none()
                    .rounded_full()
                    .when(at_work, |dot| dot.border_2().border_color(m.rust))
                    .when(present && !at_work, |dot| dot.bg(m.alive()));
                row(("agent", at), chosen, m)
                    .group("agent")
                    .child(icon(
                        IconName::Bot,
                        15.,
                        if chosen { m.rust } else { m.muted },
                    ))
                    .child(div().flex_1().min_w_0().truncate().child(persona.name))
                    .child(mark)
                    .child(
                        div()
                            .invisible()
                            .group_hover("agent", |talk| talk.visible())
                            .child(
                                Button::new(("talk-agent", at))
                                    .ghost()
                                    .xsmall()
                                    .icon(icon(IconName::MessageSquare, 13., m.muted))
                                    .tooltip("Talk with it about what is open")
                                    .on_click(cx.listener(move |_, _, _, cx| {
                                        cx.stop_propagation();
                                        cx.emit(SidebarEvent::TalkWith(talk.clone()));
                                    })),
                            ),
                    )
                    .on_click(cx.listener(move |_, _, _, cx| {
                        cx.emit(SidebarEvent::Agent(Some(id.clone())));
                    }))
                    .into_any_element()
            })
            .collect();
        let new = self.agents == Some(None);
        rows.push(
            row("new-agent", new, m)
                .when(!new, |row| row.text_color(m.muted))
                .child(icon(IconName::SquarePen, 15., m.muted))
                .child("New agent")
                .on_click(cx.listener(|_, _, _, cx| cx.emit(SidebarEvent::Agent(None))))
                .into_any_element(),
        );
        rows
    }

    /// Which Scena the lists are of. One alone needs no choosing.
    fn place(&self, m: Margin, cx: &mut Context<Self>) -> AnyElement {
        let place = self.library.read(cx).place.clone();
        let hosts = self.settings.read(cx).hosts.clone();
        let mark = match place {
            Place::Local => IconName::Monitor,
            Place::Host(_) | Place::Shared(_) => IconName::Server,
        };
        let home = icon_button(
            "home",
            IconName::House,
            "Scena Home",
            cx.listener(|_, _, _, cx| cx.emit(SidebarEvent::Home)),
        );
        let label = div()
            .flex()
            .items_center()
            .gap(px(9.))
            .child(icon(mark, 15., m.muted))
            .child(div().truncate().child(place.name()));
        let chooser = if hosts.is_empty() {
            div()
                .pl(px(8.))
                .text_size(px(14.))
                .child(label)
                .into_any_element()
        } else {
            let (settings, chosen) = (self.settings.clone(), place);
            Button::new("place")
                .ghost()
                .small()
                .child(label)
                .dropdown_caret(true)
                .dropdown_menu(move |menu, _, _| {
                    let places =
                        std::iter::once(Place::Local).chain(hosts.iter().cloned().map(Place::Host));
                    places.fold(menu, |menu, place| {
                        let settings = settings.clone();
                        let item = PopupMenuItem::new(place.name()).checked(place == chosen);
                        menu.item(item.on_click(move |_, _, cx: &mut App| {
                            settings.update(cx, |settings, cx| {
                                settings.place = place.clone();
                                cx.notify();
                            });
                        }))
                    })
                })
                .into_any_element()
        };
        // Who this Mac is on the instance, with the way out beside the name.
        let library = self.library.read(cx);
        let account = match (&library.place, &library.who) {
            (Place::Host(origin), Some(name)) => {
                let origin = origin.clone();
                Some(
                    div()
                        .id("account")
                        .group("account")
                        .h(px(26.))
                        .pl(px(8.))
                        .pr(px(2.))
                        .flex()
                        .items_center()
                        .gap(px(8.))
                        .text_size(px(12.))
                        .text_color(m.muted)
                        .child(div().size(px(6.)).flex_none().rounded_full().bg(m.rust))
                        .child(div().flex_1().min_w_0().truncate().child(name.clone()))
                        .child(
                            div()
                                .invisible()
                                .group_hover("account", |out| out.visible())
                                .child(
                                    Button::new("sign-out")
                                        .ghost()
                                        .xsmall()
                                        .label("Sign out")
                                        .tooltip(
                                            "Sign out of this instance, here and for the agent",
                                        )
                                        .on_click(cx.listener(move |_, _, _, cx| {
                                            cx.emit(SidebarEvent::SignOut(origin.clone()));
                                        })),
                                ),
                        ),
                )
            }
            _ => None,
        };
        div()
            .mt(px(10.))
            .flex()
            .flex_col()
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .child(div().min_w_0().child(chooser))
                    .child(home),
            )
            .children(account)
            .into_any_element()
    }

    /// What stands where the lists would, when they cannot be read.
    fn trouble(&self, m: Margin, cx: &mut Context<Self>) -> Option<AnyElement> {
        let library = self.library.clone();
        let again = move |id, says, sign_in: bool| {
            let library = library.clone();
            word_button(id, says, sign_in, move |_, _, cx: &mut App| {
                library.update(cx, |library, cx| {
                    if library.cli.is_some() {
                        library.refresh(cx)
                    } else {
                        library.find(cx)
                    }
                    cx.notify();
                });
            })
        };
        let (says, button) = match &self.library.read(cx).state {
            State::Ready => return None,
            State::Loading => ("Reading Scena…".to_string(), None),
            State::Failed(why) => (why.clone(), Some(again("again", "Try again", false))),
            State::SignIn(origin) => {
                let origin = origin.clone();
                let says = format!(
                    "Sign in to {} to see its canvases and artifacts.",
                    self.place_name(cx)
                );
                let button = word_button(
                    "sign-in",
                    "Sign in",
                    true,
                    cx.listener(move |_, _, _, cx| cx.emit(SidebarEvent::SignIn(origin.clone()))),
                );
                (says, Some(button))
            }
        };
        Some(
            div()
                .px(px(8.))
                .pt(px(10.))
                .flex()
                .flex_col()
                .items_start()
                .gap(px(8.))
                .child(small(says, m))
                .children(button)
                .into_any_element(),
        )
    }

    fn place_name(&self, cx: &App) -> String {
        self.library.read(cx).place.name()
    }
}

impl Render for Sidebar {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let m = margin(cx);
        let library = self.library.read(cx);
        let canvases: Vec<Item> = library.of(Kind::Canvas).cloned().collect();
        let artifacts: Vec<Item> = library.of(Kind::Artifact).cloned().collect();
        let ready = library.state == State::Ready || !library.items.is_empty();
        let mut talks: Vec<Titled> = self.talks.read(cx).titles.clone();
        talks.sort_by_key(|t| {
            (
                !self.talks.read(cx).is_at_work(t.id),
                std::cmp::Reverse(t.used),
            )
        });
        let agents = self.agents(m, cx);
        let (away, talks): (Vec<_>, Vec<_>) = talks.into_iter().partition(|t| t.archived);
        let shared = self.settings.read(cx).shared.clone();

        let trouble = self.trouble(m, cx);
        let place = self.place(m, cx);
        let no_canvases = canvases.is_empty();
        let no_artifacts = artifacts.is_empty();
        let canvases = self.few(0, canvases, m, cx, |this, item, cx| this.item(&item, m, cx));
        let artifacts = self.few(1, artifacts, m, cx, |this, item, cx| {
            this.item(&item, m, cx)
        });
        // The conversations about what is open come first, under its name: a canvas can
        // have several, each an agent of its own there.
        let here = self.talks.read(cx).beside.clone();
        let about_it = |talk: &Titled| {
            let about = self.talks.read(cx).about.get(&talk.id);
            here.is_some() && about.and_then(|about| about.subjects.first()) == here.as_ref()
        };
        let (beside, talks): (Vec<_>, Vec<_>) = talks.into_iter().partition(about_it);
        let beside_head = here
            .as_ref()
            .filter(|_| !beside.is_empty())
            .map(|subject| match subject.kind {
                Kind::Canvas => "On this canvas",
                Kind::Artifact => "On this artifact",
            });
        let beside: Vec<AnyElement> = beside
            .into_iter()
            .map(|talk| self.talk(talk, m, cx))
            .collect();
        let only_here = talks.is_empty() && !beside.is_empty();
        let no_talks = talks.is_empty() && beside.is_empty();
        let talks = self.few(2, talks, m, cx, |this, talk, cx| this.talk(talk, m, cx));
        let count = away.len();
        let away: Vec<AnyElement> = match self.archived {
            true => away
                .into_iter()
                .map(|talk| self.talk(talk, m, cx))
                .collect(),
            false => vec![],
        };
        let shared: Vec<_> = shared
            .into_iter()
            .enumerate()
            .map(|(at, shared)| {
                row(("shared", at), false, m)
                    .child(icon(IconName::Link, 15., m.muted))
                    .child(div().flex_1().min_w_0().truncate().child(shared.title))
                    .on_click(cx.listener(move |_, _, _, cx| {
                        cx.emit(SidebarEvent::Link(shared.url.clone()));
                    }))
            })
            .collect();

        let preferences = self.preferences.clone();
        let me = cx.entity();
        let settings_button = Popover::new("preferences")
            .anchor(gpui::Anchor::BottomLeft)
            .open(self.preferring)
            .on_open_change(move |open, _, cx| {
                me.update(cx, |this, cx| {
                    this.preferring = *open;
                    cx.notify();
                });
            })
            .p_0()
            .trigger(
                Button::new("settings")
                    .ghost()
                    .small()
                    .h(px(32.))
                    .accessibility_label("Settings")
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(9.))
                            .text_size(px(14.))
                            .child(icon(IconName::Settings2, 15., m.muted))
                            .child("Settings"),
                    )
                    .selected(self.preferring),
            )
            .content(move |_, _, _| preferences.clone());

        div()
            .size_full()
            .flex()
            .flex_col()
            .bg(m.frame)
            .text_color(m.ink)
            .child(
                // Room for the window's own buttons.
                div()
                    .h(px(52.))
                    .flex_none()
                    .pl(fixed(94.))
                    .pr(px(8.))
                    .flex()
                    .items_center()
                    .justify_between()
                    .child(symbol(m, 17.))
                    .child(icon_button(
                        "hide-sidebar",
                        IconName::PanelLeft,
                        "Hide the sidebar",
                        cx.listener(|_, _, _, cx| cx.emit(SidebarEvent::Hide)),
                    )),
            )
            .child(
                div()
                    .px(px(8.))
                    .flex_none()
                    .flex()
                    .flex_col()
                    .child(
                        row("new-talk", false, m)
                            .child(icon(IconName::SquarePen, 15., m.action))
                            .child("New chat")
                            .on_click(cx.listener(|_, _, _, cx| cx.emit(SidebarEvent::NewTalk))),
                    )
                    .child(
                        row("new-canvas", false, m)
                            .child(icon(IconName::Shapes, 15., m.action))
                            .child("New canvas")
                            .on_click(cx.listener(|_, _, _, cx| cx.emit(SidebarEvent::NewCanvas))),
                    )
                    .child(
                        row("add-file", false, m)
                            .child(icon(IconName::FilePlus, 15., m.action))
                            .child("Add artifact")
                            .on_click(cx.listener(|_, _, _, cx| cx.emit(SidebarEvent::AddFile))),
                    ),
            )
            .child(
                div().flex_1().min_h_0().child(
                    div()
                        .id("lists")
                        .size_full()
                        .px(px(8.))
                        .pb(px(12.))
                        .flex()
                        .flex_col()
                        .overflow_y_scrollbar()
                        .child(Self::head("Agents", m).mt(px(4.)))
                        .children(agents)
                        .child(place)
                        .children(trouble)
                        .when(ready, |lists| {
                            lists
                                .child(Self::head("Canvases", m))
                                .children(canvases)
                                .when(no_canvases, |l| l.child(nothing("No canvases yet", m)))
                                .child(Self::head("Artifacts", m))
                                .children(artifacts)
                                .when(no_artifacts, |l| l.child(nothing("No artifacts yet", m)))
                        })
                        .when(!shared.is_empty(), |lists| {
                            lists
                                .child(Self::head("Shared with you", m))
                                .children(many(shared))
                        })
                        .children(beside_head.map(|says| Self::head(says, m)))
                        .children(beside)
                        .when(!only_here, |lists| lists.child(Self::head("Chats", m)))
                        .children(talks)
                        .when(no_talks, |lists| lists.child(nothing("No chats yet", m)))
                        .when(count > 0, |lists| {
                            lists.child(
                                row("archived", false, m)
                                    .text_size(px(13.))
                                    .text_color(m.muted)
                                    .child(icon(IconName::Archive, 15., m.muted))
                                    .child(format!("Archived ({count})"))
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.archived ^= true;
                                        cx.notify();
                                    })),
                            )
                        })
                        .children(away),
                ),
            )
            .child(
                div()
                    .h(px(48.))
                    .flex_none()
                    .px(px(8.))
                    .flex()
                    .items_center()
                    .justify_between()
                    .border_t_1()
                    .border_color(m.border)
                    .child(settings_button)
                    .child(icon_button(
                        "zen",
                        IconName::Focus,
                        "Zen mode (⇧⌘F)",
                        cx.listener(|_, _, _, cx| cx.emit(SidebarEvent::Zen)),
                    )),
            )
    }
}

fn nothing(says: &'static str, m: Margin) -> Div {
    small(says, m).px(px(8.)).py(px(4.))
}
