//! The person's agents, as a place of their own: who each one is, what it is told, how it
//! works with the others, and where it is at work. A new one is written by the person's own
//! coding agent from what they say they want, and read before it is kept.

use futures::StreamExt as _;
use gpui::{
    AnyElement, App, ClipboardItem, Context, Div, Entity, EventEmitter, FocusHandle, Focusable,
    FontWeight, IntoElement, MouseButton, Render, SharedString, Task, Window, div, prelude::*,
};
use gpui_component::Disableable as _;
use gpui_component::Sizable as _;
use gpui_component::button::{Button, ButtonVariants as _};
use gpui_component::input::{Input, InputEvent, InputState, Textarea, TextareaState};
use gpui_component::popover::Popover;
use gpui_component::switch::Switch;
use gpui_component_assets::IconName;
use tori::CancelToken;
use yokai::chat::Choice;
use yokai::chat::team::Member;

use super::{arrive, breath, chips, heading, icon, small, who, word_button};
use crate::agent::author::{self, Drafted};
use crate::agent::{self, Catalog};
use crate::settings::{Persona, Settings, agent_creator, is_base};
use crate::talk::Talks;
use crate::theme::{Margin, R_CONTROL, R_SURFACE, fixed, margin, px, weight};

/// The widest the page of one agent reads well.
const PAGE: f32 = 760.;
/// The list of agents beside it.
const LIST: f32 = 304.;
/// Wishes to start from, for a person who has not made an agent before.
const WISHES: [&str; 4] = [
    "Keeps a glossary of the terms this canvas uses",
    "Checks every prototype for accessibility and notes each problem",
    "Turns the notes on the canvas into a list of decisions",
    "Plans the work and gives each part to the agent that fits",
];

pub enum AgentsEvent {
    /// Back to what was open.
    Close,
    /// A conversation with this agent, on what is open.
    Talk(String),
    /// One of its conversations.
    Show(u64),
}

/// An agent is being written: a new one, or a change to `of`.
struct Writing {
    of: Option<String>,
    by: SharedString,
    cancel: CancelToken,
    /// What the coding agent said to the person so far.
    so_far: SharedString,
    _task: Task<()>,
}

pub struct Agents {
    settings: Entity<Settings>,
    talks: Entity<Talks>,
    catalog: Entity<Catalog>,
    focus: FocusHandle,
    /// The agent shown. None is where a new one is described.
    at: Option<String>,
    name: Entity<InputState>,
    does: Entity<TextareaState>,
    /// What the person wants of a new agent, in their words.
    wish: Entity<TextareaState>,
    /// A change the person asks of the agent shown.
    change: Entity<InputState>,
    /// The fields are being set to what is kept: that is not typing.
    setting: bool,
    writing: Option<Writing>,
    /// The agent as it was before the last change that was written for the person.
    before: Option<Persona>,
    /// What the coding agent said about what it wrote.
    said: Option<SharedString>,
    problem: Option<SharedString>,
    /// An agent that was written while no window was at hand: it is shown at the next
    /// drawing.
    next: Option<String>,
    /// The words the agent is told are unfolded.
    pub told_open: bool,
    /// The sheet of who writes is open from the start, for a picture of it.
    pub who_open: bool,
    /// The window's own buttons are over the top left corner: the heading keeps clear.
    pub inset: bool,
}

impl EventEmitter<AgentsEvent> for Agents {}

impl Focusable for Agents {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}

/// What an agent makes, in a line: its first line without "You are the … of this canvas".
pub fn makes(does: &str) -> String {
    let first = does.trim().lines().next().unwrap_or_default();
    let first = first.replace("**", "");
    let rest = first
        .strip_prefix("You are ")
        .and_then(|rest| rest.split_once(". "));
    match rest {
        Some((_, makes)) if !makes.trim().is_empty() => makes.trim().to_string(),
        _ => first,
    }
}

/// How well the words of an agent do what such words are for, as the person reads them
/// while they write: who it is, when its work is done, what it leaves to others, and
/// whether another agent can tell from its first line what it is for.
pub fn reads(does: &str) -> [(bool, &'static str); 4] {
    let text = does.trim();
    let lower = text.to_lowercase();
    let first = text.lines().next().unwrap_or_default();
    // "Rewording a title is for Writing" names the agent itself, so any "is for" counts.
    let leaves = [" is for ", " are for ", "leave", "from an agent"];
    [
        (lower.starts_with("you are"), "Says who it is"),
        (
            (20..=260).contains(&first.chars().count()) && first.contains(". "),
            "First line says what it makes",
        ),
        (
            lower.contains("done when") || lower.contains("is done"),
            "Says when its work is done",
        ),
        (
            leaves.iter().any(|leaves| lower.contains(leaves)),
            "Says what it leaves to others",
        ),
    ]
}

impl Agents {
    pub fn new(
        settings: Entity<Settings>,
        talks: Entity<Talks>,
        catalog: Entity<Catalog>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let name = cx.new(|cx| InputState::new(window, cx).placeholder("Name"));
        let does = cx.new(|cx| {
            TextareaState::new(window, cx).auto_grow(8, 22).placeholder(
                "You are the … of this canvas. Say what it makes, how, when its work is done, \
                 and what it leaves to your other agents.",
            )
        });
        let wish = cx.new(|cx| {
            TextareaState::new(window, cx)
                .auto_grow(4, 10)
                .placeholder("Say what it should do, in your own words and language")
        });
        let change = cx.new(|cx| {
            InputState::new(window, cx)
                .placeholder("Ask for a change: shorter, stricter about sources, also check…")
        });
        for field in [&name, &change] {
            cx.subscribe_in(
                field,
                window,
                |this, field, event, window, cx| match event {
                    InputEvent::Change => this.keep(cx),
                    InputEvent::PressEnter { .. } if *field == this.change => {
                        this.rewrite(window, cx)
                    }
                    _ => {}
                },
            )
            .detach();
        }
        cx.subscribe_in(&does, window, |this, _, event, _, cx| {
            if matches!(event, InputEvent::Change) {
                this.keep(cx);
            }
        })
        .detach();
        // The button follows whether there is something to write from.
        cx.subscribe_in(&wish, window, |_, _, event, _, cx| {
            if matches!(event, InputEvent::Change) {
                cx.notify();
            }
        })
        .detach();
        cx.observe(&settings, |_, _, cx| cx.notify()).detach();
        cx.observe(&talks, |_, _, cx| cx.notify()).detach();
        cx.observe(&catalog, |_, _, cx| cx.notify()).detach();
        Self {
            settings,
            talks,
            catalog,
            focus: cx.focus_handle(),
            at: None,
            name,
            does,
            wish,
            change,
            setting: false,
            writing: None,
            before: None,
            said: None,
            problem: None,
            next: None,
            told_open: false,
            who_open: false,
            inset: false,
        }
    }

    /// The agent shown, as a trial reads it.
    #[cfg(test)]
    pub fn at(&self) -> Option<&str> {
        self.at.as_deref()
    }

    /// The coding agent wrote `member`: a new agent, or a change to `of`.
    #[cfg(test)]
    pub fn hears(&mut self, member: Member, said: &str, of: Option<&str>, cx: &mut Context<Self>) {
        self.take(member, said.into(), of.map(String::from), cx);
        cx.notify();
    }

    /// Whether a coding agent was found to write with.
    #[cfg(test)]
    pub fn has_writer(&self, cx: &App) -> bool {
        self.writer(cx).is_some()
    }

    /// Who would write an agent now.
    #[cfg(test)]
    pub fn written_by(&self, cx: &App) -> Option<Choice> {
        self.writer(cx)
    }

    /// The person presses "Write it" with `wish` in the field.
    #[cfg(test)]
    pub fn wishes(&mut self, wish: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.wish
            .update(cx, |field, cx| field.set_value(wish, window, cx));
        self.write(cx);
    }

    /// Who is writing now, as the page says it.
    #[cfg(test)]
    pub fn writing_by(&self) -> Option<SharedString> {
        self.writing.as_ref().map(|writing| writing.by.clone())
    }

    /// Whether the coding agent is writing, and what went wrong if it did.
    #[cfg(test)]
    pub fn standing(&self) -> (bool, Option<SharedString>) {
        (self.writing.is_some(), self.problem.clone())
    }

    /// The person takes back what the coding agent changed.
    #[cfg(test)]
    pub fn takes_back(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.undo(window, cx);
    }

    /// What a person wished for and what came of it, for a picture of the page.
    #[cfg(test)]
    pub fn stage(&mut self, wish: &str, said: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.wish
            .update(cx, |field, cx| field.set_value(wish, window, cx));
        self.said = (!said.is_empty()).then(|| said.to_string().into());
    }

    /// Shows an agent, or the page where a new one is described.
    pub fn open(&mut self, id: Option<String>, window: &mut Window, cx: &mut Context<Self>) {
        let persona = id.and_then(|id| self.settings.read(cx).persona(&id));
        (self.before, self.said, self.problem) = (None, None, None);
        self.told_open = false;
        match persona {
            Some(persona) => self.show(&persona, window, cx),
            None => self.at = None,
        }
        cx.notify();
    }

    /// Puts an agent in the fields.
    fn show(&mut self, persona: &Persona, window: &mut Window, cx: &mut Context<Self>) {
        self.setting = true;
        let (name, does) = (persona.name.clone(), persona.does.clone());
        self.name
            .update(cx, |field, cx| field.set_value(name, window, cx));
        self.does
            .update(cx, |field, cx| field.set_value(does, window, cx));
        self.change
            .update(cx, |field, cx| field.set_value("", window, cx));
        self.setting = false;
        self.at = Some(persona.id.clone());
    }

    fn change(&self, cx: &mut App, change: impl FnOnce(&mut Settings)) {
        self.settings.update(cx, |settings, cx| {
            change(settings);
            cx.notify();
        });
    }

    /// Keeps the agent as the fields have it. Conversations that are it follow.
    fn keep(&mut self, cx: &mut Context<Self>) {
        if self.setting {
            return;
        }
        let shown = self.at.clone();
        let Some(mut persona) = shown.and_then(|id| self.settings.read(cx).persona(&id)) else {
            return;
        };
        let name = self.name.read(cx).value().trim().to_string();
        let does = self.does.read(cx).value().trim().to_string();
        if (persona.name.as_str(), persona.does.as_str()) == (name.as_str(), does.as_str()) {
            return cx.notify();
        }
        (persona.name, persona.does) = (name, does);
        self.change(cx, |settings| settings.keep_persona(persona));
    }

    /// A new agent with nothing in it, for a person who writes it themselves.
    fn blank(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let persona = Persona {
            id: uuid::Uuid::new_v4().to_string(),
            name: self.free_name("New agent", cx),
            does: String::new(),
            engine: None,
            leads: false,
        };
        self.change(cx, |settings| settings.keep_persona(persona.clone()));
        self.open(Some(persona.id), window, cx);
    }

    /// `name`, or the same with a number when another agent has it.
    fn free_name(&self, name: &str, cx: &App) -> String {
        let taken = self.settings.read(cx).personas();
        let free = |name: &str| !taken.iter().any(|one| one.name.eq_ignore_ascii_case(name));
        if free(name) {
            return name.to_string();
        }
        let numbered = (2..).map(|n| format!("{name} {n}"));
        numbered
            .into_iter()
            .find(|name| free(name))
            .unwrap_or_default()
    }

    fn duplicate(&mut self, persona: &Persona, window: &mut Window, cx: &mut Context<Self>) {
        let copy = Persona {
            id: uuid::Uuid::new_v4().to_string(),
            name: self.free_name(&persona.name, cx),
            ..persona.clone()
        };
        self.change(cx, |settings| settings.keep_persona(copy.clone()));
        self.open(Some(copy.id), window, cx);
    }

    // ---- Written by the person's coding agent -----------------------------------------------

    /// Who writes: the coding agent, model and effort the person chose for it here, and
    /// until then the one they usually use.
    fn writer(&self, cx: &App) -> Option<Choice> {
        let (catalog, settings) = (self.catalog.read(cx), self.settings.read(cx));
        let found = catalog.agents.as_ref()?;
        let chosen = (settings.writer.clone()).filter(|choice| found.contains(&choice.agent));
        let choice = chosen.or_else(|| Some(settings.choice(&catalog.usual(settings)?)))?;
        Some(who::offered(choice, catalog))
    }

    /// The button that says who writes, and the sheet where that is chosen.
    fn who(&self, m: Margin, cx: &mut Context<Self>) -> Option<AnyElement> {
        let choice = self.writer(cx)?;
        let says = "Who writes it";
        let trigger = who::button("writer", says, &choice, self.catalog.read(cx), true, m);
        let me = cx.entity();
        Some(
            // Open from the start, it is another sheet than the one that was closed.
            Popover::new(if self.who_open {
                "writer-sheet-open"
            } else {
                "writer-sheet"
            })
            .anchor(gpui::Anchor::BottomRight)
            .default_open(self.who_open)
            .p_0()
            .trigger(trigger)
            .content(move |_, _, cx| me.update(cx, |this, cx| this.who_sheet(margin(cx), cx)))
            .into_any_element(),
        )
    }

    fn who_sheet(&self, m: Margin, cx: &mut Context<Self>) -> AnyElement {
        let Some(choice) = self.writer(cx) else {
            return div().into_any_element();
        };
        // Its models are asked for the first time the sheet is drawn without them.
        let (catalog, settings) = (self.catalog.clone(), self.settings.clone());
        if !catalog.read(cx).offers.contains_key(&choice.agent) {
            who::ask(&catalog, &settings, &choice.agent, cx);
        }
        let kept = settings.clone();
        let pick = move |choice: Choice, cx: &mut App| {
            kept.update(cx, |settings, cx| {
                settings.writer = Some(choice);
                cx.notify();
            });
        };
        who::sheet(&choice, &catalog, &settings, m, cx, pick)
    }

    /// Asks the coding agent for a new agent, from what the person wished for.
    fn write(&mut self, cx: &mut Context<Self>) {
        let wish = self.wish.read(cx).value().trim().to_string();
        if !wish.is_empty() {
            self.ask(wish, None, cx);
        }
    }

    /// Asks the coding agent to change the agent shown.
    fn rewrite(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let asked = self.change.read(cx).value().trim().to_string();
        let shown = self.at.clone();
        let persona = shown.and_then(|id| self.settings.read(cx).persona(&id));
        let Some(persona) = persona.filter(|_| !asked.is_empty()) else {
            return;
        };
        self.change
            .update(cx, |field, cx| field.set_value("", window, cx));
        self.ask(asked, Some(persona), cx);
    }

    fn ask(&mut self, words: String, current: Option<Persona>, cx: &mut Context<Self>) {
        let Some(choice) = self.writer(cx) else {
            self.problem = Some("No coding agent was found on this Mac to write it.".into());
            return cx.notify();
        };
        let by = who::name(&choice, self.catalog.read(cx));
        let settings = self.settings.read(cx);
        let others: Vec<(String, String)> = (settings.personas().into_iter())
            .filter(|other| Some(&other.id) != current.as_ref().map(|current| &current.id))
            .filter(|other| !other.does.trim().is_empty())
            .map(|other| {
                let first = other.does.trim().lines().next().unwrap_or_default();
                (other.name, first.to_string())
            })
            .collect();
        let member = current.as_ref().map(Persona::member);
        let told = author::brief(agent_creator(), &others, member.as_ref());
        let folders: Vec<_> = std::iter::once(settings.workspace())
            .chain(settings.folders.iter().cloned())
            .collect();
        let cancel = CancelToken::new();
        let heard = author::write(choice, folders, told, words, cancel.clone());
        let mut heard = match heard {
            Ok(heard) => heard,
            Err(error) => {
                self.problem = Some(format!("{error:#}").into());
                return cx.notify();
            }
        };
        let of = current.map(|current| current.id);
        let task = cx.spawn(async move |this, cx| {
            while let Some(drafted) = heard.next().await {
                let kept = this.update(cx, |this, cx| this.drafted(drafted, cx));
                if kept.is_err() {
                    return;
                }
            }
        });
        (self.problem, self.said) = (None, None);
        self.writing = Some(Writing {
            of,
            by: by.into(),
            cancel,
            so_far: SharedString::default(),
            _task: task,
        });
        cx.notify();
    }

    fn drafted(&mut self, drafted: Drafted, cx: &mut Context<Self>) {
        match drafted {
            Drafted::Words(answer) => {
                if let Some(writing) = &mut self.writing {
                    writing.so_far = author::so_far(&answer).into();
                }
            }
            Drafted::Done(done) => {
                let of = self.writing.take().and_then(|writing| writing.of);
                match done {
                    Ok((member, said)) => self.take(member, said, of, cx),
                    Err(why) => self.problem = Some(why.into()),
                }
            }
        }
        cx.notify();
    }

    /// Keeps what was written: a new agent of the person's, or the one that was changed,
    /// with the way back to how it was.
    fn take(&mut self, member: Member, said: String, of: Option<String>, cx: &mut Context<Self>) {
        let current = of.and_then(|id| self.settings.read(cx).persona(&id));
        let persona = match &current {
            Some(current) => Persona {
                name: member.name,
                does: member.does,
                leads: member.leads || current.leads,
                ..current.clone()
            },
            None => Persona {
                id: uuid::Uuid::new_v4().to_string(),
                name: self.free_name(&member.name, cx),
                does: member.does,
                engine: None,
                leads: member.leads,
            },
        };
        self.change(cx, |settings| settings.keep_persona(persona.clone()));
        self.before = current;
        self.said = (!said.is_empty()).then(|| said.into());
        // The fields are set at the next drawing, which has the window they are in.
        self.next = Some(persona.id);
    }

    /// Returns the agent to how it was before the coding agent changed it.
    fn undo(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(before) = self.before.take() else {
            return;
        };
        self.change(cx, |settings| settings.keep_persona(before.clone()));
        self.said = None;
        self.show(&before, window, cx);
        cx.notify();
    }

    fn stop(&mut self, cx: &mut Context<Self>) {
        if let Some(writing) = &self.writing {
            writing.cancel.cancel();
        }
        cx.notify();
    }
}

// ---- Drawing ------------------------------------------------------------------------------------

/// A small label: what an agent is, at a glance.
fn pill(says: impl Into<SharedString>, strong: bool, m: Margin) -> Div {
    div()
        .h(px(20.))
        .px(px(7.))
        .flex()
        .flex_none()
        .items_center()
        .rounded(px(6.))
        .text_size(px(11.5))
        .when(strong, |pill| {
            pill.bg(m.action)
                .text_color(m.on_action)
                .font_weight(weight(FontWeight::MEDIUM))
        })
        .when(!strong, |pill| pill.bg(m.active).text_color(m.muted))
        .child(says.into())
}

/// The name of a part of the page, with a word about it.
fn part(says: &'static str, about: impl Into<SharedString>, m: Margin) -> Div {
    div()
        .flex()
        .flex_col()
        .gap(px(2.))
        .child(
            div()
                .text_size(px(15.))
                .font_weight(weight(FontWeight::SEMIBOLD))
                .text_color(m.heading)
                .child(says),
        )
        .child(small(about, m))
}

/// A sheet for one part of the page.
fn sheet(m: Margin) -> Div {
    div()
        .p(px(16.))
        .flex()
        .flex_col()
        .gap(px(12.))
        .rounded(px(R_SURFACE))
        .border_1()
        .border_color(m.border)
        .bg(m.paper)
}

/// The mark of an agent: a round seat, filled for the one that is chosen.
fn seat(side: f32, chosen: bool, m: Margin) -> Div {
    div()
        .size(px(side))
        .flex()
        .flex_none()
        .items_center()
        .justify_center()
        .rounded_full()
        .bg(if chosen { m.action } else { m.active })
        .child(icon(
            IconName::Bot,
            side * 0.5,
            if chosen { m.on_action } else { m.muted },
        ))
}

impl Agents {
    fn head(&self, m: Margin, cx: &mut Context<Self>) -> Div {
        div()
            .flex_none()
            .pt(px(22.))
            .pb(px(18.))
            .pr(px(20.))
            .pl(fixed(if self.inset { 96. } else { 28. }))
            .flex()
            .items_end()
            .gap(px(16.))
            .border_b_1()
            .border_color(m.border)
            // The top of the window moves it, as everywhere else.
            .on_mouse_down(MouseButton::Left, |event, window, _| {
                match event.click_count {
                    2 => window.titlebar_double_click(),
                    _ => window.start_window_move(),
                }
            })
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .flex_col()
                    .gap(px(4.))
                    .child(heading("Agents", 30., m))
                    .child(small(
                        "Who you work with on a canvas. Each is a name people see there and \
                         the words a coding agent is told, so that it does one kind of work \
                         and leaves the rest to the others.",
                        m,
                    )),
            )
            .child(word_button(
                "agents-done",
                "Done",
                false,
                cx.listener(|_, _, _, cx| cx.emit(AgentsEvent::Close)),
            ))
    }

    /// Every agent, the ones that come with the app first: a card each, with what it makes
    /// and whether it is at work on what is open.
    fn list(&self, m: Margin, cx: &mut Context<Self>) -> AnyElement {
        let personas = self.settings.read(cx).personas();
        let changed = self.settings.read(cx).agents.clone();
        let talks = self.talks.read(cx);
        let (mut base, mut own): (Vec<AnyElement>, Vec<AnyElement>) = (vec![], vec![]);
        for (at, persona) in personas.into_iter().enumerate() {
            let chosen = self.at.as_deref() == Some(persona.id.as_str());
            let there = talks.talk_as(&persona.id);
            let at_work = there.is_some_and(|id| talks.is_at_work(id));
            let present = there.is_some_and(|id| talks.is_seated(id));
            let comes = is_base(&persona.id);
            let edited = comes && changed.iter().any(|own| own.id == persona.id);
            let line = match persona.does.trim().is_empty() {
                true => "Not written yet".to_string(),
                false => makes(&persona.does),
            };
            let id = persona.id.clone();
            let card = div()
                .id(("agent-card", at))
                .p(px(12.))
                .flex()
                .flex_col()
                .gap(px(6.))
                .rounded(px(R_SURFACE))
                .border_1()
                .cursor_pointer()
                .when(chosen, |card| card.border_color(m.action).bg(m.active))
                .when(!chosen, |card| {
                    card.border_color(m.border)
                        .bg(m.paper)
                        .hover(|card| card.bg(m.hover))
                })
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(9.))
                        .child(seat(26., chosen, m))
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .truncate()
                                .text_size(px(14.5))
                                .font_weight(weight(FontWeight::MEDIUM))
                                .child(persona.name.clone()),
                        )
                        .when(persona.leads, |row| row.child(pill("Leads", true, m)))
                        .when(edited, |row| row.child(pill("Changed", false, m)))
                        .when(at_work, |row| row.child(breath(m, cx)))
                        .when(present && !at_work, |row| {
                            row.child(div().size(px(7.)).flex_none().rounded_full().bg(m.alive()))
                        }),
                )
                .child(small(line, m).w_full().line_clamp(2).text_ellipsis())
                .on_click(cx.listener(move |this, _, window, cx| {
                    this.open(Some(id.clone()), window, cx);
                }))
                .into_any_element();
            if comes { &mut base } else { &mut own }.push(card);
        }
        let label = |says: &'static str| {
            div()
                .pt(px(8.))
                .px(px(4.))
                .text_size(px(12.))
                .font_weight(weight(FontWeight::SEMIBOLD))
                .text_color(m.muted)
                .child(says)
        };
        let new = self.at.is_none();
        div()
            .id("agents-list")
            .w(px(LIST))
            .flex_none()
            .h_full()
            .overflow_y_scroll()
            .border_r_1()
            .border_color(m.border)
            .bg(m.panel)
            .p(px(14.))
            .flex()
            .flex_col()
            .gap(px(8.))
            .child(
                div()
                    .id("agent-new")
                    .h(px(40.))
                    .px(px(12.))
                    .flex()
                    .flex_none()
                    .items_center()
                    .gap(px(9.))
                    .rounded(px(R_SURFACE))
                    .border_1()
                    .cursor_pointer()
                    .font_weight(weight(FontWeight::MEDIUM))
                    .when(new, |row| {
                        row.border_color(m.action)
                            .bg(m.action)
                            .text_color(m.on_action)
                    })
                    .when(!new, |row| {
                        row.border_color(m.border)
                            .bg(m.paper)
                            .hover(|row| row.bg(m.hover))
                    })
                    .child(icon(
                        IconName::Plus,
                        15.,
                        if new { m.on_action } else { m.ink },
                    ))
                    .child("New agent")
                    .on_click(cx.listener(|this, _, window, cx| this.open(None, window, cx))),
            )
            .when(!own.is_empty(), |list| {
                list.child(label("Yours")).children(own)
            })
            .child(label("Come with Scena"))
            .children(base)
            .into_any_element()
    }

    /// While the person's coding agent writes: who, what it said so far, and a way to stop.
    fn at_work(&self, writing: &Writing, m: Margin, cx: &mut Context<Self>) -> Div {
        let says = match writing.of {
            Some(_) => format!("{} is changing the agent", writing.by),
            None => format!("{} is writing the agent", writing.by),
        };
        sheet(m)
            .bg(m.panel)
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(9.))
                    .child(breath(m, cx))
                    .child(div().flex_1().min_w_0().child(says))
                    .child(word_button(
                        "stop-writing",
                        "Stop",
                        false,
                        cx.listener(|this, _, _, cx| this.stop(cx)),
                    )),
            )
            .when(!writing.so_far.is_empty(), |sheet| {
                sheet.child(small(writing.so_far.clone(), m))
            })
    }

    fn trouble(&self, m: Margin) -> Option<Div> {
        let problem = self.problem.clone()?;
        Some(
            div()
                .px(px(4.))
                .text_size(px(13.))
                .text_color(m.rust)
                .child(problem),
        )
    }

    /// Where a new agent is described, for the coding agent to write.
    fn new_page(&self, m: Margin, cx: &mut Context<Self>) -> Div {
        let writer = self.writer(cx).map(|choice| agent::name(&choice.agent));
        let has_wish = !self.wish.read(cx).value().trim().is_empty();
        let me = cx.entity();
        let wishes: Vec<(usize, SharedString)> = (WISHES.iter().enumerate())
            .map(|(at, wish)| (at, SharedString::from(*wish)))
            .collect();
        let starts = chips("agent-wish", wishes, None, m, move |at, window, cx| {
            let wish = WISHES[*at];
            me.update(cx, |this, cx| {
                this.wish
                    .update(cx, |field, cx| field.set_value(wish, window, cx));
                cx.notify();
            });
        });
        let by = match &writer {
            Some(writer) => format!(
                "{writer} writes it with the agent creator skill: who the agent is, how it \
                 works, when its work is done and what it leaves to your other agents. You \
                 read it and change what you like before it works."
            ),
            None => "No coding agent was found on this Mac, so write it yourself: start from \
                     a blank one."
                .to_string(),
        };
        let writing = self.writing.as_ref().filter(|writing| writing.of.is_none());
        div()
            .flex()
            .flex_col()
            .gap(px(16.))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(14.))
                    .child(seat(44., true, m))
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .gap(px(2.))
                            .child(heading("A new agent", 24., m))
                            .child(small("Say what you need. It is written for you.", m)),
                    ),
            )
            .child(
                sheet(m)
                    .child(part("What should it do?", by, m))
                    .child(Textarea::new(&self.wish))
                    .child(starts)
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(8.))
                            .child(
                                Button::new("write-agent")
                                    .primary()
                                    .small()
                                    .h(px(34.))
                                    .px(px(14.))
                                    .label("Write it")
                                    .disabled(!has_wish || writer.is_none() || writing.is_some())
                                    .on_click(cx.listener(|this, _, _, cx| this.write(cx))),
                            )
                            .child(word_button(
                                "blank-agent",
                                "Start from a blank one",
                                false,
                                cx.listener(|this, _, window, cx| this.blank(window, cx)),
                            ))
                            .child(div().flex_1())
                            .children(self.who(m, cx).map(|who| {
                                div()
                                    .flex()
                                    .flex_none()
                                    .items_center()
                                    .gap(px(4.))
                                    .child(small("Written by", m))
                                    .child(who)
                            })),
                    ),
            )
            .children(writing.map(|writing| self.at_work(writing, m, cx)))
            .children(self.trouble(m))
    }

    /// How the agent works with the others: who starts whom, drawn.
    fn among(&self, persona: &Persona, m: Margin, cx: &mut Context<Self>) -> Div {
        let team = self.settings.read(cx).team();
        let others: Vec<&Member> = (team.members().iter())
            .filter(|member| member.id != persona.id)
            .collect();
        let name = |says: &str, strong: bool| {
            div()
                .h(px(30.))
                .px(px(11.))
                .flex()
                .flex_none()
                .items_center()
                .gap(px(7.))
                .rounded(px(R_CONTROL))
                .border_1()
                .border_color(if strong { m.action } else { m.border })
                .when(strong, |name| name.font_weight(weight(FontWeight::MEDIUM)))
                .text_size(px(13.))
                .child(icon(
                    IconName::Bot,
                    13.,
                    if strong { m.rust } else { m.muted },
                ))
                .child(says.to_string())
        };
        let arrow = |says: &'static str| {
            div()
                .flex()
                .flex_none()
                .items_center()
                .gap(px(6.))
                .text_size(px(12.))
                .text_color(m.muted)
                .child(div().w(px(18.)).h(px(1.)).bg(m.field_border))
                .child(says)
                .child(icon(IconName::ArrowRight, 13., m.muted))
        };
        let drawn = match (team.get(&persona.id).is_some(), persona.leads) {
            (false, _) => div().child(small(
                "It is not on your team yet. Give it a name no other agent has and words \
                 for what it does, and the others can work with it.",
                m,
            )),
            (true, true) => div()
                .flex()
                .items_start()
                .gap(px(10.))
                .child(name(&persona.name, true))
                .child(arrow("starts").h(px(30.)))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .flex_wrap()
                        .gap(px(6.))
                        .children(others.iter().map(|other| name(&other.name, false))),
                ),
            (true, false) => {
                let leads: Vec<&&Member> = others.iter().filter(|other| other.leads).collect();
                match leads.is_empty() {
                    true => div().child(small(
                        "No agent of yours starts the others, so this one works when you \
                         talk to it.",
                        m,
                    )),
                    false => div()
                        .flex()
                        .items_start()
                        .gap(px(10.))
                        .child(
                            div()
                                .flex()
                                .flex_wrap()
                                .gap(px(6.))
                                .children(leads.iter().map(|lead| name(&lead.name, false))),
                        )
                        .child(arrow("starts").h(px(30.)))
                        .child(name(&persona.name, true)),
                }
            }
        };
        let leading = persona.clone();
        sheet(m)
            .child(part(
                "Working with the others",
                "An agent that starts others gives them tasks on its canvas. Each works in \
                 a conversation of its own, and their reports come back to it together.",
                m,
            ))
            .child(drawn)
            .child(
                div()
                    .pt(px(10.))
                    .border_t_1()
                    .border_color(m.border)
                    .flex()
                    .items_center()
                    .gap(px(12.))
                    .child(div().flex_1().min_w_0().child("Starts your other agents"))
                    .child(
                        Switch::new("agent-leads")
                            .checked(persona.leads)
                            .accessibility_label("Starts your other agents")
                            .on_change(cx.listener(move |this, on: &bool, _, cx| {
                                let mut persona = leading.clone();
                                persona.leads = *on;
                                this.change(cx, |settings| settings.keep_persona(persona));
                            })),
                    ),
            )
    }

    /// The page of one agent: who it is, its words, how it works with the others, who
    /// answers as it, what it is told and where it is at work.
    fn page(&self, persona: &Persona, m: Margin, cx: &mut Context<Self>) -> Div {
        let comes = is_base(&persona.id);
        let edited =
            comes && (self.settings.read(cx).agents.iter()).any(|own| own.id == persona.id);
        let installed = self.catalog.read(cx).agents.clone().unwrap_or_default();
        let usual =
            (self.catalog.read(cx).usual(self.settings.read(cx))).map(|agent| agent::name(&agent));
        let writer = self
            .writer(cx)
            .map(|choice| who::name(&choice, self.catalog.read(cx)));
        let answered = match persona.engine.as_ref().filter(|e| installed.contains(e)) {
            Some(engine) => agent::name(engine),
            None => usual.clone().unwrap_or_else(|| "no agent yet".into()),
        };
        let origin = match (comes, edited) {
            (true, false) => "Comes with Scena",
            (true, true) => "Comes with Scena, changed by you",
            (false, _) => "Yours",
        };
        let talks = self.talks.read(cx);
        let there = talks.talk_as(&persona.id);
        let theirs = talks.talks_as(&persona.id);
        let id = persona.id.clone();
        let talk = match there {
            Some(there) => word_button(
                "agent-open",
                "Open its conversation",
                true,
                cx.listener(move |_, _, _, cx| cx.emit(AgentsEvent::Show(there))),
            ),
            None => word_button(
                "agent-talk",
                "Talk with it",
                true,
                cx.listener(move |_, _, _, cx| cx.emit(AgentsEvent::Talk(id.clone()))),
            ),
        };
        let top = div()
            .flex()
            .items_center()
            .gap(px(14.))
            .child(seat(44., true, m))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .flex_col()
                    .gap(px(3.))
                    .child(heading(persona.name.clone(), 24., m).truncate())
                    .child(
                        div()
                            .flex()
                            .flex_wrap()
                            .items_center()
                            .gap(px(6.))
                            .when(persona.leads, |row| row.child(pill("Leads", true, m)))
                            .child(pill(origin, false, m))
                            .child(pill(format!("Answered by {answered}"), false, m)),
                    ),
            )
            .child(talk);

        // Its words, with how they read and a way to have them changed.
        let checks = reads(&self.does.read(cx).value());
        let checks = div()
            .flex()
            .flex_wrap()
            .gap_x(px(16.))
            .gap_y(px(4.))
            .children(checks.into_iter().map(|(holds, says)| {
                let (mark, color) = match holds {
                    true => (IconName::CircleCheck, m.alive()),
                    false => (IconName::Dash, m.muted),
                };
                div()
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .text_size(px(12.5))
                    .text_color(if holds { m.ink } else { m.muted })
                    .child(icon(mark, 14., color))
                    .child(says)
            }));
        let writing = (self.writing.as_ref())
            .filter(|writing| writing.of.as_deref() == Some(persona.id.as_str()));
        let asked = !self.change.read(cx).value().trim().is_empty();
        let ask = div()
            .flex()
            .items_center()
            .gap(px(8.))
            .child(div().flex_1().min_w_0().child(Input::new(&self.change)))
            .children(self.who(m, cx))
            .child(
                Button::new("rewrite-agent")
                    .outline()
                    .small()
                    .h(px(32.))
                    .px(px(12.))
                    .label("Rewrite")
                    .tooltip(match &writer {
                        Some(writer) => {
                            format!("{writer} changes it, with the agent creator skill")
                        }
                        None => "No coding agent was found on this Mac".to_string(),
                    })
                    .disabled(!asked || writer.is_none() || self.writing.is_some())
                    .on_click(cx.listener(|this, _, window, cx| this.rewrite(window, cx))),
            );
        let said = self.said.clone().map(|said| {
            div()
                .p(px(10.))
                .flex()
                .items_start()
                .gap(px(10.))
                .rounded(px(R_CONTROL))
                .bg(m.panel)
                .child(icon(IconName::Bot, 14., m.rust).mt(px(2.)))
                .child(div().flex_1().min_w_0().text_size(px(13.)).child(said))
                .when(self.before.is_some(), |said| {
                    said.child(
                        Button::new("undo-agent")
                            .ghost()
                            .xsmall()
                            .label("Undo")
                            .tooltip("Return the agent to how it was")
                            .on_click(cx.listener(|this, _, window, cx| this.undo(window, cx))),
                    )
                })
        });
        let words = sheet(m)
            .child(part(
                "What it does",
                "The agent is told this, word for word. Its first line is what your other \
                 agents hear about it.",
                m,
            ))
            .child(Input::new(&self.name))
            .child(Textarea::new(&self.does))
            .child(checks)
            .children(said)
            .children(writing.map(|writing| self.at_work(writing, m, cx)))
            .child(ask);

        // Who answers as it.
        let me = cx.entity();
        let engines: Vec<(Option<String>, SharedString)> =
            std::iter::once((None, "My usual".into()))
                .chain(
                    (installed.iter())
                        .map(|agent| (Some(agent.clone()), agent::name(agent).into())),
                )
                .collect();
        let own = persona.clone();
        let answers = sheet(m)
            .child(part(
                "Answered by",
                "The coding agent that works as it, with your own sign-in.",
                m,
            ))
            .child(chips(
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
            ));

        // What it is told, as it is told it.
        let told = self.settings.read(cx).team().told(&persona.id, &[]);
        let open = self.told_open;
        let told = sheet(m)
            .child(
                div()
                    .id("agent-told")
                    .flex()
                    .items_center()
                    .gap(px(10.))
                    .cursor_pointer()
                    .child(div().flex_1().min_w_0().child(part(
                        "What it is told",
                        "Its words as the coding agent reads them before each turn, with \
                         your other agents. The canvas and its room come after.",
                        m,
                    )))
                    .child(icon(
                        if open {
                            IconName::ChevronUp
                        } else {
                            IconName::ChevronDown
                        },
                        15.,
                        m.muted,
                    ))
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.told_open = !this.told_open;
                        cx.notify();
                    })),
            )
            .when(open, |sheet| {
                sheet.child(
                    div()
                        .id("agent-told-words")
                        .max_h(px(420.))
                        .overflow_y_scroll()
                        .p(px(12.))
                        .rounded(px(R_CONTROL))
                        .bg(m.panel)
                        .text_size(px(12.5))
                        .line_height(px(18.5))
                        .child(told.unwrap_or_else(|| {
                            "Nothing yet: an agent is told its words once it has a name of \
                             its own and says what it does."
                                .into()
                        })),
                )
            });

        // Where it is at work.
        let theirs = (!theirs.is_empty()).then(|| {
            let rows = theirs.into_iter().take(8).map(|(id, title, at_work)| {
                div()
                    .id(("agent-talk-row", id))
                    .h(px(34.))
                    .px(px(10.))
                    .flex()
                    .items_center()
                    .gap(px(9.))
                    .rounded(px(R_CONTROL))
                    .cursor_pointer()
                    .hover(|row| row.bg(m.hover))
                    .child(icon(IconName::MessageSquare, 14., m.muted))
                    .child(div().flex_1().min_w_0().truncate().child(title))
                    .when(at_work, |row| row.child(breath(m, cx)))
                    .on_click(cx.listener(move |_, _, _, cx| cx.emit(AgentsEvent::Show(id))))
            });
            sheet(m)
                .child(part(
                    "Its conversations",
                    "Each is this agent on one canvas, and stays it from its first message.",
                    m,
                ))
                .child(div().flex().flex_col().children(rows))
        });

        // What can be done with the agent itself.
        let (copy, again, gone) = (persona.clone(), persona.clone(), persona.id.clone());
        let ends = div()
            .flex()
            .flex_wrap()
            .items_center()
            .gap(px(8.))
            .child(
                Button::new("duplicate-agent")
                    .ghost()
                    .small()
                    .label("Duplicate")
                    .on_click(cx.listener(move |this, _, window, cx| {
                        this.duplicate(&again, window, cx);
                    })),
            )
            .child(
                Button::new("copy-agent")
                    .ghost()
                    .small()
                    .label("Copy as a file")
                    .tooltip("A Markdown file any program that keeps a team can read")
                    .on_click(cx.listener(move |_, _, _, cx| {
                        let file = copy.member().written();
                        cx.write_to_clipboard(ClipboardItem::new_string(file));
                    })),
            )
            .when(edited, |ends| {
                let back = persona.id.clone();
                ends.child(
                    Button::new("restore-agent")
                        .ghost()
                        .small()
                        .label("Restore as it came")
                        .on_click(cx.listener(move |this, _, window, cx| {
                            let id = back.clone();
                            this.change(cx, |settings| settings.drop_persona(&id));
                            this.open(Some(id), window, cx);
                        })),
                )
            })
            .when(!comes, |ends| {
                ends.child(
                    Button::new("delete-agent")
                        .ghost()
                        .small()
                        .label("Delete this agent")
                        .on_click(cx.listener(move |this, _, window, cx| {
                            let id = gone.clone();
                            this.change(cx, |settings| settings.drop_persona(&id));
                            this.open(None, window, cx);
                        })),
                )
            });

        div()
            .flex()
            .flex_col()
            .gap(px(16.))
            .child(top)
            .child(words)
            .children(self.trouble(m))
            .child(self.among(persona, m, cx))
            .child(answers)
            .child(told)
            .children(theirs)
            .child(ends)
    }
}

impl Render for Agents {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        // An agent that was just written is shown now that its fields can be set.
        let next = self.next.take();
        if let Some(persona) = next.and_then(|next| self.settings.read(cx).persona(&next)) {
            self.show(&persona, window, cx);
        }
        let m = margin(cx);
        let shown = self.at.clone();
        let persona = shown.and_then(|id| self.settings.read(cx).persona(&id));
        let page = match &persona {
            Some(persona) => self.page(persona, m, cx),
            None => self.new_page(m, cx),
        };
        // Each agent's page comes in as it is chosen.
        let key = persona.map_or("new".to_string(), |persona| persona.id);
        let page = arrive(page, SharedString::from(format!("agent-page-{key}")), 0, cx);
        div()
            .id("agents")
            .track_focus(&self.focus)
            .size_full()
            .flex()
            .flex_col()
            .bg(m.paper)
            .text_color(m.ink)
            .text_size(px(14.))
            .child(self.head(m, cx))
            .child(
                div()
                    .flex_1()
                    .min_h_0()
                    .flex()
                    .child(self.list(m, cx))
                    .child(
                        div()
                            .id("agent-page")
                            .flex_1()
                            .min_w_0()
                            .h_full()
                            .overflow_y_scroll()
                            .child(
                                div()
                                    .w_full()
                                    .max_w(px(PAGE))
                                    .mx_auto()
                                    .px(px(28.))
                                    .pt(px(24.))
                                    .pb(px(40.))
                                    .child(page),
                            ),
                    ),
            )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_an_agent_makes_is_its_first_line_without_who_it_is() {
        let bases = crate::settings::bases();
        let research = bases.iter().find(|base| base.id == "research").unwrap();
        assert!(makes(&research.does).starts_with("Find what the work needs to know"));
        assert_eq!(makes("Draw the tables.\nAnd more."), "Draw the tables.");
        assert_eq!(makes("You are the editor."), "You are the editor.");
        assert_eq!(makes(""), "");
    }

    #[test]
    fn the_words_of_an_agent_are_read_as_they_are_written() {
        // Every agent that comes with the app holds all four.
        for base in crate::settings::bases() {
            let held = reads(&base.does);
            assert!(
                held.iter().all(|(holds, _)| *holds),
                "{}: {held:?}",
                base.id
            );
        }
        let none = reads("");
        assert!(none.iter().all(|(holds, _)| !*holds));
        let some = reads("You are the keeper. Keep the notes.");
        let held: Vec<bool> = some.iter().map(|(holds, _)| *holds).collect();
        assert_eq!(held, [true, true, false, false]);
        // An agent named as the one the work is for is what it leaves to others.
        let named = reads("You are the keeper. Keep the notes. Rewording them is for Writing.");
        assert!(named[3].0);
    }
}
