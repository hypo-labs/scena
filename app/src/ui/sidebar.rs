//! What there is: the canvases and artifacts of one Scena, and the conversations.

use gpui::{
    AnyElement, App, ClipboardItem, Context, Div, Entity, EventEmitter, FontWeight, IntoElement,
    Render, SharedString, Window, div, prelude::*,
};
use gpui_component::button::Button;
use gpui_component::menu::{ContextMenuExt as _, DropdownMenu as _, PopupMenuItem};
use gpui_component::scroll::ScrollableElement as _;
use gpui_component_assets::IconName;
use yokai::chat::store::Titled;

use super::preferences::Tab;
use super::{Over, arrive, icon, icon_button, many, row, small, symbol, word_button};
use crate::library::{Library, State};
use crate::scena::{Item, Kind, Place, Subject};
use crate::settings::Settings;
use crate::talk::{TalkEvent, Talks};
use crate::theme::{BODY, CAPTION, DETAIL};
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
    /// Open the person's agents.
    Agents,
    /// Open the settings, on one of their panes when it is named.
    Settings(Option<Tab>),
    /// Sign in to the instance that is listed, here in the app.
    SignIn(url::Url),
    /// Sign out of it: the agent's credential and the pages' session.
    SignOut(url::Url),
}

pub struct Sidebar {
    settings: Entity<Settings>,
    library: Entity<Library>,
    talks: Entity<Talks>,
    pub open: Option<Subject>,
    /// Home is what the middle shows.
    pub home: bool,
    /// The screen that lies over what is open, which the sidebar marks instead of it.
    pub over: Option<Over>,
    all: [bool; 3],
    archived: bool,
}

impl EventEmitter<SidebarEvent> for Sidebar {}

impl Sidebar {
    pub fn new(
        settings: Entity<Settings>,
        library: Entity<Library>,
        talks: Entity<Talks>,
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
            open: None,
            home: false,
            over: None,
            all: [false; 3],
            archived: false,
        }
    }

    fn head(says: &'static str, m: Margin) -> Div {
        div()
            .h(px(24.))
            .mt(px(14.))
            .pl(px(8.))
            .flex()
            .flex_none()
            .items_center()
            .justify_between()
            .text_size(px(DETAIL))
            .font_weight(weight(FontWeight::SEMIBOLD))
            .text_color(m.muted)
            .child(says)
    }

    fn item(&self, item: &Item, m: Margin, cx: &mut Context<Self>) -> AnyElement {
        let subject = item.subject.clone();
        // A screen over what is open is what the sidebar marks.
        let chosen = self.over.is_none() && self.open.as_ref() == Some(&subject);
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
                        .text_size(px(CAPTION))
                        .line_height(px(16.))
                        .text_color(m.muted)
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
        // The ones that were asked for arrive one after the other, under those in view.
        let mut rows: Vec<AnyElement> = list
            .into_iter()
            .take(shown)
            .enumerate()
            .map(|(at, one)| match at < FEW {
                true => draw(self, one, cx),
                false => {
                    let id = SharedString::from(format!("rest-{which}-{at}"));
                    arrive(div().child(draw(self, one, cx)), id, (at - FEW).min(8), cx)
                }
            })
            .collect();
        if count > FEW {
            let says = if all {
                "Show fewer".to_string()
            } else {
                format!("Show all {count}")
            };
            rows.push(
                row(("more", which), false, m)
                    .pl(px(31.))
                    .text_size(px(DETAIL))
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
        row(
            ("talk", id),
            self.over.is_none() && talks.front == Some(id),
            m,
        )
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
                .text_size(px(CAPTION))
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

    /// The person's agents, as one place: how many there are, and whether any is at work.
    fn agents(&self, m: Margin, cx: &mut Context<Self>) -> AnyElement {
        let talks = self.talks.read(cx);
        let personas = self.settings.read(cx).personas();
        let at_work = personas
            .iter()
            .any(|persona| (talks.talk_as(&persona.id)).is_some_and(|id| talks.is_at_work(id)));
        let chosen = self.over == Some(Over::Agents);
        row("agents", chosen, m)
            .child(icon(
                IconName::Bot,
                15.,
                if chosen { m.rust } else { m.muted },
            ))
            .child(div().flex_1().min_w_0().truncate().child("Agents"))
            .when(at_work, |row| {
                row.child(
                    div()
                        .size(px(7.))
                        .flex_none()
                        .rounded_full()
                        .border_2()
                        .border_color(m.rust),
                )
            })
            .child(
                div()
                    .flex_none()
                    .text_size(px(CAPTION))
                    .text_color(m.muted)
                    .child(personas.len().to_string()),
            )
            .on_click(cx.listener(|_, _, _, cx| cx.emit(SidebarEvent::Agents)))
            .into_any_element()
    }

    /// Which Scena everything below is of, at the top of the sidebar: this Mac, or an
    /// instance. It says who the person is there, and opens the others, Home, and the
    /// connections.
    fn place(&self, m: Margin, cx: &mut Context<Self>) -> AnyElement {
        let library = self.library.read(cx);
        let place = library.place.clone();
        let hosts = self.settings.read(cx).hosts.clone();
        let signed_out = match &library.state {
            State::SignIn(origin) => Some(origin.clone()),
            _ => None,
        };
        let signed_in = match (&place, &library.who) {
            (Place::Host(origin), Some(name)) => Some((origin.clone(), name.clone())),
            _ => None,
        };
        let (mark, about): (IconName, SharedString) = match (&place, &signed_in) {
            (Place::Local, _) => (IconName::Laptop, "Scena on this Mac".into()),
            (_, Some((_, name))) => (IconName::Globe, name.clone().into()),
            _ if signed_out.is_some() => (IconName::Globe, "Signed out".into()),
            _ => (IconName::Globe, "Scena of your team".into()),
        };
        let label = div()
            .flex_1()
            .min_w_0()
            .flex()
            .items_center()
            .gap(px(10.))
            .child(
                div()
                    .size(px(28.))
                    .flex_none()
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded(px(7.))
                    .bg(m.active)
                    .child(icon(mark, 15., m.action)),
            )
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .flex_col()
                    .items_start()
                    .child(
                        div()
                            .w_full()
                            .truncate()
                            .text_size(px(BODY))
                            .line_height(px(17.))
                            .font_weight(weight(FontWeight::MEDIUM))
                            .text_color(m.ink)
                            .child(place.name()),
                    )
                    .child(
                        div()
                            .w_full()
                            .truncate()
                            .text_size(px(CAPTION))
                            .line_height(px(14.))
                            .font_weight(weight(FontWeight::NORMAL))
                            .text_color(m.muted)
                            .child(about),
                    ),
            )
            .child(icon(IconName::ChevronsUpDown, 14., m.muted));
        let (settings, chosen, me) = (self.settings.clone(), place.clone(), cx.entity());
        Button::new("place")
            .outline()
            .w_full()
            .h(px(46.))
            .px(px(8.))
            .tooltip("Where you work: this Mac, or a Scena of your team")
            .accessibility_label(format!("Scena: {}", place.name()))
            .child(label)
            .dropdown_menu(move |menu, _, _| {
                let places =
                    std::iter::once(Place::Local).chain(hosts.iter().cloned().map(Place::Host));
                let menu = places.fold(menu, |menu, place| {
                    let settings = settings.clone();
                    let item = PopupMenuItem::new(place.name()).checked(place == chosen);
                    menu.item(item.on_click(move |_, _, cx: &mut App| {
                        settings.update(cx, |settings, cx| {
                            settings.place = place.clone();
                            cx.notify();
                        });
                    }))
                });
                let menu = match (&signed_in, &signed_out) {
                    (Some((origin, _)), _) => {
                        let (me, origin) = (me.clone(), origin.clone());
                        menu.separator()
                            .item(PopupMenuItem::new("Sign out").on_click(
                                move |_, _, cx: &mut App| {
                                    let origin = origin.clone();
                                    me.update(cx, |_, cx| cx.emit(SidebarEvent::SignOut(origin)));
                                },
                            ))
                    }
                    (None, Some(origin)) => {
                        let (me, origin) = (me.clone(), origin.clone());
                        menu.separator()
                            .item(PopupMenuItem::new("Sign in…").on_click(
                                move |_, _, cx: &mut App| {
                                    let origin = origin.clone();
                                    me.update(cx, |_, cx| cx.emit(SidebarEvent::SignIn(origin)));
                                },
                            ))
                    }
                    _ => menu,
                };
                let me = me.clone();
                menu.separator()
                    .item(
                        PopupMenuItem::new("Connections…").on_click(move |_, _, cx: &mut App| {
                            let pane = Some(Tab::Connections);
                            me.update(cx, |_, cx| cx.emit(SidebarEvent::Settings(pane)));
                        }),
                    )
            })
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
        let home = row("home", self.over.is_none() && self.home, m)
            .child(icon(IconName::House, 15., m.muted))
            .child("Home")
            .on_click(cx.listener(|_, _, _, cx| cx.emit(SidebarEvent::Home)));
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

        let preferring = self.over == Some(Over::Settings);
        let settings_row = row("settings", preferring, m)
            .flex_1()
            .child(icon(
                IconName::Settings2,
                15.,
                if preferring { m.rust } else { m.muted },
            ))
            .child("Settings")
            .on_click(cx.listener(|_, _, _, cx| cx.emit(SidebarEvent::Settings(None))));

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
            // Where the person works comes first: everything below is of it.
            .child(div().flex_none().px(px(8.)).pb(px(10.)).child(place))
            .child(
                div()
                    .px(px(8.))
                    .flex_none()
                    .flex()
                    .flex_col()
                    .gap(px(1.))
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
                    )
                    // The places to go, apart from what is made.
                    .child(div().h(px(1.)).my(px(7.)).mx(px(8.)).bg(m.border))
                    .child(home)
                    .child(agents),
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
                        .gap(px(1.))
                        .overflow_y_scrollbar()
                        .children(trouble)
                        // What a Scena holds comes in once it was read, also after another
                        // one was chosen at the top.
                        .when(ready, |lists| {
                            let held = div()
                                .flex()
                                .flex_col()
                                .flex_none()
                                .gap(px(1.))
                                .child(Self::head("Canvases", m).mt(px(6.)))
                                .children(canvases)
                                .when(no_canvases, |l| l.child(nothing("No canvases yet", m)))
                                .child(Self::head("Artifacts", m))
                                .children(artifacts)
                                .when(no_artifacts, |l| l.child(nothing("No artifacts yet", m)));
                            lists.child(arrive(held, "held", 0, cx))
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
                    .h(px(44.))
                    .flex_none()
                    .px(px(8.))
                    .flex()
                    .items_center()
                    .gap(px(4.))
                    .border_t_1()
                    .border_color(m.border)
                    .child(settings_row)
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
