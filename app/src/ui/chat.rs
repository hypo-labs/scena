//! The conversation. Alone it sits in the middle of the window; with something open it moves
//! beside it. The field is always at hand: what is said while the agent works waits its turn.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use anyhow::{Context as _, Result};
use gpui::{
    AnyElement, App, ClipboardEntry, ClipboardItem, Context, Div, Entity, EventEmitter,
    FocusHandle, Focusable, FontStyle, FontWeight, HighlightStyle, IntoElement, PathPromptOptions,
    Render, SharedString, StyledText, Task, Window, div, prelude::*,
};
use gpui_component::Disableable as _;
use gpui_component::Sizable as _;
use gpui_component::button::{Button, ButtonVariants as _};
use gpui_component::input::{Input, InputEvent, InputState, Textarea, TextareaState};
use gpui_component::menu::{DropdownMenu as _, PopupMenuItem};
use gpui_component::message_scroller::MessageScroller;
use gpui_component::popover::Popover;
use gpui_component::switch::Switch;
use gpui_component::text::TextView;
use gpui_component_assets::IconName;
use yokai::chat::diagnose::{Cause, Diagnosis};
use yokai::chat::thread::PlanState;
use yokai::chat::{Choice, Picture};

use super::{arrive, breath, card, chips, heading, icon, icon_button, small, word_button};
use crate::agent::{self, Catalog, effort_name};
use crate::motion::ARRIVE;
use crate::scena::{Comment, Echo, Kind, Place, Publish, Subject};
use crate::settings::{Settings, check_grant, home};
use crate::talk::{Beside, Link, Message, Row, Said, TalkEvent, Talks};
use crate::theme::{Margin, R_CONTROL, R_SURFACE, heading_font, margin, px, weight};

/// The longest line of conversation, wherever it sits.
const COLUMN: f32 = 680.;
const FIRST_HINT: &str = "Ask for something to look at";

pub enum ChatEvent {
    Hide,
    New,
    /// Another conversation about what is open.
    Show(u64),
    /// Open the person's agents, to change or make one.
    Agents,
    /// An HTML file to open for review.
    File(PathBuf),
}

pub struct Chat {
    talks: Entity<Talks>,
    settings: Entity<Settings>,
    catalog: Entity<Catalog>,
    field: Entity<TextareaState>,
    /// What was typed and not said, by conversation.
    drafts: HashMap<Option<u64>, (String, Vec<Picture>)>,
    shown: Option<u64>,
    pictures: Vec<Picture>,
    pictures_dir: PathBuf,
    unfolded: HashSet<(u64, usize)>,
    /// The file of the open artifact, when it is outside the folders the agent may edit.
    pub outside: Option<PathBuf>,
    /// What is open: the chat is about it.
    pub about: Option<(Kind, SharedString)>,
    /// The Scena it is on, when that is not this Mac.
    pub place: Option<SharedString>,
    /// Alone in the window, not beside anything.
    pub alone: bool,
    /// Over the page, in zen: it has no heading of its own.
    pub floating: bool,
    hint: &'static str,
    /// The sheet of who answers is open from the start, for a picture of it.
    pub who_open: bool,
    /// What the agent does about echoes of the canvas that is open, as it is typed.
    rule: Entity<InputState>,
    /// The canvas the rule in the field is for.
    rule_of: Option<Subject>,
    /// The sheet of echoes is open from the start, for a picture of it.
    pub echoes_open: bool,
    /// What the person leaves in the room of the canvas, as it is typed.
    room_line: Entity<InputState>,
    /// The room is open from the start, for a picture of it.
    pub room_open: bool,
    /// Counts the seconds of a turn, also when nothing else is drawn.
    ticking: Option<Task<()>>,
    /// How many rows of each conversation were drawn, and the first of those that are new.
    drawn: HashMap<u64, usize>,
    born: Option<(u64, usize, Instant)>,
    problem: Option<SharedString>,
}

impl EventEmitter<ChatEvent> for Chat {}

impl Focusable for Chat {
    fn focus_handle(&self, cx: &App) -> FocusHandle {
        self.field.focus_handle(cx)
    }
}

impl Chat {
    pub fn new(
        talks: Entity<Talks>,
        settings: Entity<Settings>,
        catalog: Entity<Catalog>,
        pictures_dir: PathBuf,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let field = cx.new(|cx| {
            TextareaState::new(window, cx)
                .auto_grow(1, 10)
                .submit_on_enter(true)
                .placeholder(FIRST_HINT)
        });
        cx.subscribe_in(&field, window, |this, _, event, window, cx| match event {
            InputEvent::PressEnter {
                secondary: true, ..
            } => {
                this.send(window, cx);
                this.talks.update(cx, |talks, cx| talks.hurry(cx));
            }
            InputEvent::PressEnter { shift: false, .. } => this.send(window, cx),
            // The send button follows whether there is something to say.
            InputEvent::Change => cx.notify(),
            _ => {}
        })
        .detach();
        cx.observe(&talks, |this, _, cx| {
            this.tick(cx);
            cx.notify();
        })
        .detach();
        cx.subscribe_in(&talks, window, |this, _, event, window, cx| {
            if matches!(event, TalkEvent::Turned) {
                this.turned(window, cx);
            }
        })
        .detach();
        cx.observe(&catalog, |_, _, cx| cx.notify()).detach();
        cx.observe(&settings, |_, _, cx| cx.notify()).detach();
        let rule =
            cx.new(|cx| InputState::new(window, cx).placeholder("Answer each new note beside it"));
        cx.subscribe_in(&rule, window, |this, _, event, _, cx| match event {
            // Kept as it is typed. Words alone do not start the listening.
            InputEvent::Change => this.echo(None, cx),
            InputEvent::PressEnter { .. } => this.echo(Some(true), cx),
            _ => {}
        })
        .detach();
        let room_line =
            cx.new(|cx| InputState::new(window, cx).placeholder("Leave a line for all of them"));
        cx.subscribe_in(&room_line, window, |this, field, event, window, cx| {
            if let InputEvent::PressEnter { .. } = event {
                let words = field.read(cx).value().trim().to_string();
                if !words.is_empty() {
                    this.talks
                        .update(cx, |talks, cx| talks.tell_room(&words, cx));
                    field.update(cx, |field, cx| field.set_value("", window, cx));
                }
            }
        })
        .detach();
        Self {
            talks,
            settings,
            catalog,
            field,
            drafts: HashMap::new(),
            shown: None,
            pictures: vec![],
            pictures_dir,
            unfolded: HashSet::new(),
            outside: None,
            about: None,
            alone: true,
            floating: false,
            place: None,
            hint: FIRST_HINT,
            who_open: false,
            rule,
            rule_of: None,
            echoes_open: false,
            room_line,
            room_open: false,
            ticking: None,
            drawn: HashMap::new(),
            born: None,
            problem: None,
        }
    }

    /// Another conversation is in front: each keeps its own draft.
    /// Keeps the rule for the canvas that is open as the field has it. `on` turns the
    /// listening on or off; None leaves it as it is.
    fn echo(&mut self, on: Option<bool>, cx: &mut Context<Self>) {
        let Some(canvas) = self.rule_of.clone() else {
            return;
        };
        let rule = self.rule.read(cx).value().to_string();
        self.settings.update(cx, |settings, cx| {
            let was = settings.echoing(&canvas).is_some_and(|echoing| echoing.on);
            // A canvas that was never set up starts with the skill: one switch is enough.
            let skill = settings
                .echoing(&canvas)
                .is_none_or(|echoing| echoing.skill);
            settings.echo_as(&canvas, &rule, skill, on.unwrap_or(was));
            cx.notify();
        });
    }

    /// Chooses how the agent answers echoes of the canvas that is open: as a co-author, by
    /// the collaborate skill, or by the person's sentence alone.
    fn echo_by(&mut self, skill: bool, cx: &mut Context<Self>) {
        let Some(canvas) = self.rule_of.clone() else {
            return;
        };
        let rule = self.rule.read(cx).value().to_string();
        self.settings.update(cx, |settings, cx| {
            let was = settings.echoing(&canvas).is_some_and(|echoing| echoing.on);
            // Without the skill and without words there is nothing to listen for.
            settings.echo_as(
                &canvas,
                &rule,
                skill,
                was && (skill || !rule.trim().is_empty()),
            );
            cx.notify();
        });
    }

    /// Opens the person's copy of the skill in their editor, to change how the agent
    /// collaborates. What they save is read at the next echo.
    fn edit_skill(&mut self, cx: &mut Context<Self>) {
        match crate::settings::own_skill() {
            Ok(file) => cx.open_url(&format!("file://{}", file.display())),
            Err(error) => self.problem = Some(format!("{error:#}").into()),
        }
        cx.notify();
    }

    /// The field of the rule follows the canvas that is open.
    fn rule_turned(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let canvas = self.talks.read(cx).beside.clone();
        let canvas = canvas.filter(|subject| subject.kind == Kind::Canvas);
        if canvas == self.rule_of {
            return;
        }
        let settings = self.settings.read(cx);
        let rule = canvas.as_ref().and_then(|canvas| settings.echoing(canvas));
        let rule = rule.map(|echoing| echoing.rule.clone()).unwrap_or_default();
        // None while the field is set, so that setting it is not taken for typing.
        self.rule_of = None;
        self.rule
            .update(cx, |field, cx| field.set_value(rule, window, cx));
        self.rule_of = canvas;
    }

    /// Makes the conversation in front the one that answers the echoes of its canvas, or
    /// leaves that to whichever is in front when one comes.
    fn answer_echoes(&mut self, on: bool, cx: &mut Context<Self>) {
        let talks = self.talks.read(cx);
        let (Some(canvas), front) = (talks.beside.clone(), talks.front) else {
            return;
        };
        self.settings.update(cx, |settings, cx| {
            settings.echo_to(&canvas, front.filter(|_| on));
            cx.notify();
        });
    }

    fn turned(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.rule_turned(window, cx);
        let front = self.talks.read(cx).front;
        if front == self.shown {
            return;
        }
        let draft = (
            self.field.read(cx).value().to_string(),
            std::mem::take(&mut self.pictures),
        );
        // What was typed in a new conversation became its first message.
        self.drafts.insert(self.shown, draft);
        let (text, pictures) = self.drafts.remove(&front).unwrap_or_default();
        self.pictures = pictures;
        self.field
            .update(cx, |field, cx| field.set_value(text, window, cx));
        self.shown = front;
        self.problem = None;
    }

    /// Draws once a second while the agent works: the time it has taken is on show.
    fn tick(&mut self, cx: &mut Context<Self>) {
        let talks = self.talks.read(cx);
        let any = talks.talk().is_some_and(|talk| talk.at_work());
        if !any && talks.at_work_beside().is_empty() {
            self.ticking = None;
        } else if self.ticking.is_none() {
            self.ticking = Some(cx.spawn(async move |this, cx| {
                loop {
                    cx.background_executor().timer(Duration::from_secs(1)).await;
                    if this.update(cx, |_, cx| cx.notify()).is_err() {
                        return;
                    }
                }
            }));
        }
    }

    /// Opens the sheet of echoes on a rule, for a picture of it.
    #[cfg(test)]
    pub fn stage_echoes(&mut self, rule: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(canvas) = self.talks.read(cx).beside.clone() else {
            return;
        };
        self.settings.update(cx, |settings, cx| {
            settings.echo_as(&canvas, rule, true, true);
            cx.notify();
        });
        self.rule_turned(window, cx);
        self.who_open = false;
        self.echoes_open = true;
        cx.notify();
    }

    /// Gives the agents models and efforts to choose from, for a picture of the sheet.
    #[cfg(test)]
    pub fn stage_offers(&mut self, cx: &mut Context<Self>) {
        let models = [
            ("opus", "Opus 5.6"),
            ("sonnet", "Sonnet 5.6"),
            ("haiku", "Haiku 5.5"),
        ];
        let offer = crate::agent::Offer::staged(&models, &["low", "medium", "high", "xhigh"]);
        self.catalog.update(cx, |catalog, cx| {
            let agents = catalog.agents.clone().unwrap_or_default();
            for agent in agents {
                catalog.offers.insert(agent, offer.clone());
            }
            cx.notify();
        });
        self.who_open = true;
    }

    /// Notes which rows are new since the last drawing, so that they arrive and the rest, which
    /// the list draws again as it scrolls, stay as they are.
    fn note_new(&mut self, cx: &App) {
        let talks = self.talks.read(cx);
        let (Some(id), Some(talk)) = (talks.front, talks.talk()) else {
            return;
        };
        let now = talk.rows.len();
        let fresh = |when: &Instant| when.elapsed() < ARRIVE * 2;
        match self.drawn.insert(id, now) {
            Some(before) if now > before => {
                let still = self.born.filter(|(of, _, when)| *of == id && fresh(when));
                let from = still.map_or(before, |(_, from, _)| from.min(before));
                self.born = Some((id, from, Instant::now()));
            }
            _ => {}
        }
    }

    fn send(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let words = self.field.read(cx).value().trim().to_string();
        if words.is_empty() {
            return;
        }
        let message = Message {
            words,
            pictures: self.pictures.clone(),
            comment: None,
            job: None,
        };
        if self.talks.update(cx, |talks, cx| talks.say(message, cx)) {
            self.pictures.clear();
            self.field
                .update(cx, |field, cx| field.set_value("", window, cx));
            self.shown = self.talks.read(cx).front;
        }
        cx.notify();
    }

    fn write(&mut self, words: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.field.update(cx, |field, cx| {
            field.set_value("", window, cx);
            field.insert(words.to_string(), window, cx);
            field.focus(window, cx);
        });
        cx.notify();
    }

    /// Takes files dropped or chosen: a page is opened, pictures go with the next message.
    pub fn take(&mut self, files: &[PathBuf], cx: &mut Context<Self>) {
        if let Some(page) = crate::library::html_of(files) {
            return cx.emit(ChatEvent::File(page));
        }
        let pictures: Vec<Picture> = files.iter().filter_map(Picture::at).collect();
        self.problem = pictures
            .is_empty()
            .then(|| "Add an HTML file to open it, or a PNG, JPEG, GIF or WebP picture.".into());
        self.pictures.extend(pictures);
        self.pictures.truncate(tori::PROMPT_IMAGES);
        cx.notify();
    }

    fn choose(&mut self, cx: &mut Context<Self>) {
        let asked = cx.prompt_for_paths(PathPromptOptions {
            files: true,
            directories: false,
            multiple: true,
            prompt: Some("Add".into()),
        });
        cx.spawn(async move |this, cx| {
            if let Ok(Ok(Some(files))) = asked.await {
                let _ = this.update(cx, |this, cx| this.take(&files, cx));
            }
        })
        .detach();
    }

    /// A picture in the clipboard goes with the message. Text is left to the field.
    fn paste(&mut self, item: &ClipboardItem, cx: &mut Context<Self>) -> bool {
        let image = item.entries().iter().find_map(|entry| match entry {
            ClipboardEntry::Image(image) => Some(image),
            _ => None,
        });
        let Some(image) = image else { return false };
        match keep_picture(&self.pictures_dir, image) {
            Ok(picture) => self.pictures.push(picture),
            Err(error) => self.problem = Some(format!("{error:#}").into()),
        }
        cx.notify();
        true
    }

    // ---- What was said -----------------------------------------------------------------------

    fn welcome(&self, m: Margin, cx: &mut Context<Self>) -> Div {
        let kind = self
            .talks
            .read(cx)
            .beside
            .as_ref()
            .map(|subject| subject.kind);
        // Those about what is open can be sent as they are. The others are begun for the person.
        let (ideas, ready): ([&str; 3], bool) = match kind {
            None => (
                [
                    "Sketch a landing page for ",
                    "Compare these options side by side on a canvas: ",
                    "Turn these notes into a one-page brief: ",
                ],
                false,
            ),
            Some(Kind::Artifact) => (
                [
                    "What would you improve here?",
                    "Go through the open comments",
                    "Make an alternative to compare it with",
                ],
                true,
            ),
            Some(Kind::Canvas) => (
                [
                    "What is missing on this canvas?",
                    "Arrange this in reading order",
                    "Connect these into a flow",
                ],
                true,
            ),
        };
        let title: AnyElement = match kind {
            None => {
                let words = "What should we make?";
                let at = words.len() - "make?".len()..words.len() - 1;
                let mark = HighlightStyle {
                    color: Some(m.rust),
                    font_style: Some(FontStyle::Italic),
                    ..Default::default()
                };
                div()
                    .font_family(heading_font(true))
                    .font_weight(weight(FontWeight::MEDIUM))
                    .text_size(px(38.))
                    .line_height(px(43.))
                    .text_color(m.heading)
                    .child(StyledText::new(words).with_highlights([(at, mark)]))
                    .into_any_element()
            }
            Some(Kind::Artifact) => heading("About this artifact", 24., m).into_any_element(),
            Some(Kind::Canvas) => heading("On this canvas", 24., m).into_any_element(),
        };
        let ideas = ideas.into_iter().enumerate().map(|(at, words)| {
            let says = words.trim_end().trim_end_matches([':', ' ']);
            let says = if ready {
                says.to_string()
            } else {
                format!("{says}…")
            };
            let idea = div()
                .id(("idea", at))
                .px(px(12.))
                .py(px(8.))
                .rounded(px(R_CONTROL))
                .border_1()
                .border_color(m.border)
                .text_size(px(14.))
                .text_color(m.muted)
                .cursor_pointer()
                .hover(|idea| idea.bg(m.hover).text_color(m.ink))
                .active(|idea| idea.bg(m.pressed))
                .child(says)
                .on_click(cx.listener(move |this, _, window, cx| {
                    this.write(words, window, cx);
                    if ready {
                        this.send(window, cx);
                    }
                }));
            arrive(idea, ("idea-in", at), at + 1, cx)
        });
        let ideas: Vec<_> = ideas.collect();
        div()
            .flex()
            .flex_col()
            .gap(px(20.))
            .child(arrive(div().child(title), "title-in", 0, cx))
            .child(match self.alone {
                true => div().flex().flex_wrap().gap(px(8.)).children(ideas),
                false => div()
                    .flex()
                    .flex_col()
                    .items_start()
                    .gap(px(8.))
                    .children(ideas),
            })
    }

    fn row(&self, at: usize, m: Margin, cx: &mut Context<Self>) -> AnyElement {
        let talks = self.talks.read(cx);
        let (Some(id), Some(talk)) = (talks.front, talks.talk()) else {
            return div().into_any_element();
        };
        let Some(row) = talk.rows.get(at).cloned() else {
            return div().into_any_element();
        };
        let done = talk.done;
        let new = self
            .born
            .is_some_and(|(of, from, when)| of == id && at >= from && when.elapsed() < ARRIVE * 2);
        let column = div().w_full().max_w(px(COLUMN)).mx_auto().px(px(20.));
        let row = match row {
            Row::Person {
                text,
                comment,
                pictures,
            } => div().flex().justify_end().child(
                div()
                    .max_w(gpui::relative(0.86))
                    .px(px(14.))
                    .py(px(9.))
                    .rounded(px(R_SURFACE))
                    .bg(m.active)
                    .text_size(px(15.))
                    .line_height(px(21.6))
                    .children(comment.map(|from| {
                        div()
                            .pb(px(2.))
                            .flex()
                            .items_center()
                            .gap(px(6.))
                            .text_size(px(12.))
                            .text_color(m.rust)
                            .child(icon(IconName::CornerDownRight, 13., m.rust))
                            .child(from)
                    }))
                    .child(text)
                    .when(pictures > 0, |bubble| {
                        let says = match pictures {
                            1 => "1 picture".to_string(),
                            n => format!("{n} pictures"),
                        };
                        bubble.child(small(says, m))
                    }),
            ),
            Row::Agent {
                text,
                thinking,
                changes,
                live,
            } => {
                let copy = text.clone();
                div()
                    .group("answer")
                    .relative()
                    .flex()
                    .flex_col()
                    .gap(px(6.))
                    .text_size(px(15.))
                    .line_height(px(21.6))
                    .children(thinking.map(|thought| {
                        div()
                            .italic()
                            .text_size(px(13.))
                            .text_color(m.muted)
                            .child(thought)
                    }))
                    .when(!text.is_empty(), |answer| {
                        answer.child(
                            TextView::markdown(
                                SharedString::from(format!("answer-{id}-{at}")),
                                text,
                            )
                            .selectable(true)
                            .stream_fade(live),
                        )
                    })
                    .when(changes > 0, |answer| {
                        let says = match (live, changes) {
                            (true, _) if done > 0 => format!("Working in Scena, {done} done"),
                            (true, _) => "Working in Scena".into(),
                            (_, 1) => "1 change in Scena".into(),
                            (_, n) => format!("{n} changes in Scena"),
                        };
                        answer.child(
                            div()
                                .flex()
                                .items_center()
                                .gap(px(6.))
                                .text_size(px(13.))
                                .text_color(m.muted)
                                .child(icon(IconName::Shapes, 14., m.rust))
                                .child(says),
                        )
                    })
                    .when(!live && !copy.is_empty(), |answer| {
                        answer.child(
                            div()
                                .absolute()
                                .top(px(-6.))
                                .right(px(-8.))
                                .rounded(px(R_CONTROL))
                                .bg(m.paper)
                                .invisible()
                                .group_hover("answer", |button| button.visible())
                                .child(icon_button(
                                    ("copy", at),
                                    IconName::Copy,
                                    "Copy",
                                    move |_, _, cx| {
                                        let text = ClipboardItem::new_string(copy.to_string());
                                        cx.write_to_clipboard(text);
                                    },
                                )),
                        )
                    })
            }
            Row::Work { title, steps, live } => {
                let key = (id, at);
                let open = self.unfolded.contains(&key);
                let failed = steps.iter().any(|step| step.failed);
                let mark = if failed {
                    IconName::TriangleAlert
                } else {
                    IconName::Wrench
                };
                div()
                    .child(
                        div()
                            .id(("work", at))
                            .flex()
                            .items_center()
                            .gap(px(7.))
                            .text_size(px(13.))
                            .text_color(m.muted)
                            .cursor_pointer()
                            .hover(|row| row.text_color(m.ink))
                            .child(icon(mark, 14., if live { m.rust } else { m.muted }))
                            .child(div().min_w_0().truncate().child(title))
                            .when(steps.len() > 1, |row| {
                                let name = if open {
                                    IconName::ChevronUp
                                } else {
                                    IconName::ChevronDown
                                };
                                row.child(icon(name, 13., m.muted))
                            })
                            .on_click(cx.listener(move |this, _, _, cx| {
                                if !this.unfolded.remove(&key) {
                                    this.unfolded.insert(key);
                                }
                                this.remeasure(at, cx);
                                cx.notify();
                            })),
                    )
                    .when(open && steps.len() > 1, |work| {
                        work.child(
                            div()
                                .mt(px(6.))
                                .ml(px(6.))
                                .pl(px(14.))
                                .border_l_1()
                                .border_color(m.border)
                                .flex()
                                .flex_col()
                                .gap(px(3.))
                                .children(steps.into_iter().map(|step| {
                                    let color = if step.failed { m.rust } else { m.muted };
                                    small(step.title, m).truncate().text_color(color)
                                })),
                        )
                    })
            }
            Row::Plan(items) => {
                div()
                    .flex()
                    .flex_col()
                    .gap(px(4.))
                    .children(items.into_iter().map(|(text, state)| {
                        let (name, color) = match state {
                            PlanState::Done => (IconName::CircleCheck, m.muted),
                            PlanState::Running => (IconName::ArrowRight, m.rust),
                            _ => (IconName::Dash, m.muted),
                        };
                        div()
                            .flex()
                            .items_start()
                            .gap(px(8.))
                            .text_size(px(13.))
                            .child(icon(name, 14., color).mt(px(3.)))
                            .child(div().flex_1().child(text))
                    }))
            }
            Row::Notice(notice) => small(notice, m),
            Row::End(end) => small(end, m).text_size(px(11.)),
        };
        match new {
            true => column
                .child(arrive(row, ("row-in", at), 0, cx))
                .into_any_element(),
            false => column.child(row).into_any_element(),
        }
    }

    fn remeasure(&self, at: usize, cx: &mut Context<Self>) {
        if let Some(talk) = self.talks.read(cx).talk() {
            let list = talk.scroller.clone();
            list.update(cx, |list, cx| list.remeasure_items(at..at + 1, cx));
        }
    }

    // ---- Above the field ---------------------------------------------------------------------

    /// A turn that failed: why, and what can be done about it.
    fn trouble(&self, trouble: &Diagnosis, agent: &str, m: Margin, cx: &mut Context<Self>) -> Div {
        let sign_in = trouble.cause == Cause::Login;
        let (title, says) = match (sign_in, agent::login(agent)) {
            (true, Some(command)) => (
                format!("{} needs you to sign in", agent::name(agent)),
                format!("Run {command} in a terminal, then try again."),
            ),
            (true, None) => (
                format!("{} needs you to sign in", agent::name(agent)),
                "Sign in with its own app, then try again.".into(),
            ),
            _ => (
                trouble.title.clone(),
                trouble.summary.chars().take(280).collect(),
            ),
        };
        let ways = trouble
            .remedies
            .iter()
            .take(3)
            .enumerate()
            .map(|(at, (label, remedy))| {
                let remedy = remedy.clone();
                word_button(
                    ("way", at),
                    label.clone(),
                    at == 0,
                    cx.listener(move |this, _, _, cx| {
                        this.talks.update(cx, |talks, cx| talks.remedy(&remedy, cx));
                    }),
                )
            });
        card(m)
            .child(div().font_weight(weight(FontWeight::SEMIBOLD)).child(title))
            .child(small(says, m))
            .child(div().flex().flex_wrap().gap(px(8.)).children(ways))
    }

    /// What the agent asked. An answer is one click, or whatever the person types instead.
    fn asked(
        &self,
        question: &SharedString,
        choices: &[SharedString],
        m: Margin,
        cx: &mut Context<Self>,
    ) -> Div {
        let answers = choices.iter().enumerate().map(|(at, choice)| {
            let words = choice.to_string();
            word_button(
                ("answer", at),
                choice.clone(),
                false,
                cx.listener(move |this, _, _, cx| {
                    let message = Message {
                        words: words.clone(),
                        pictures: vec![],
                        comment: None,
                        job: None,
                    };
                    this.talks.update(cx, |talks, cx| talks.say(message, cx));
                }),
            )
        });
        card(m)
            .child(
                div()
                    .flex()
                    .items_start()
                    .gap(px(8.))
                    .child(icon(IconName::MessageSquare, 14., m.rust).mt(px(3.)))
                    .child(div().flex_1().child(question.clone())),
            )
            .child(div().flex().flex_wrap().gap(px(8.)).children(answers))
    }

    /// A comment sent to the agent from Scena, until the person decides.
    fn comment(&self, at: usize, comment: &Comment, m: Margin, cx: &mut Context<Self>) -> Div {
        let who = comment.from.clone().unwrap_or_else(|| "You".into());
        let (take, leave) = (comment.clone(), comment.clone());
        card(m)
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .text_size(px(12.))
                    .text_color(m.muted)
                    .child(icon(IconName::CornerDownRight, 13., m.rust))
                    .child(
                        div()
                            .truncate()
                            .child(format!("{who} on {}", comment.about)),
                    ),
            )
            .child(div().line_clamp(4).child(comment.text.clone()))
            .child(
                div()
                    .flex()
                    .gap(px(8.))
                    .child(word_button(
                        ("take", at),
                        "Hand to the agent",
                        true,
                        cx.listener(move |this, _, _, cx| {
                            this.talks
                                .update(cx, |talks, cx| talks.hand_over(&take, cx));
                        }),
                    ))
                    .child(word_button(
                        ("leave", at),
                        "Dismiss",
                        false,
                        cx.listener(move |this, _, _, cx| {
                            this.talks.update(cx, |talks, cx| talks.dismiss(&leave, cx));
                        }),
                    )),
            )
    }

    /// The artifact's own file is where the agent may not write.
    fn elsewhere(&self, file: &Path, m: Margin, cx: &mut Context<Self>) -> Div {
        let folder = file.parent().unwrap_or(file).to_path_buf();
        let name = folder
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        let can = check_grant(&folder, &home()).is_ok();
        let copy = file.to_path_buf();
        card(m)
            .child(small(
                "The agent can see this artifact but not change its file, which is outside your \
                 Scena folder.",
                m,
            ))
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .gap(px(8.))
                    .when(can, |ways| {
                        ways.child(word_button(
                            "allow",
                            format!("Allow edits in {name}"),
                            false,
                            cx.listener(move |this, _, _, cx| {
                                let folder = folder.clone();
                                this.outside = None;
                                this.settings.update(cx, |settings, cx| {
                                    settings.folders.push(folder);
                                    cx.notify();
                                });
                            }),
                        ))
                    })
                    .child(word_button(
                        "copy-file",
                        "Work on a copy",
                        false,
                        cx.listener(move |this, _, _, cx| {
                            let folder = this.settings.read(cx).workspace();
                            match copy_into(&copy, &folder) {
                                Ok(file) => cx.emit(ChatEvent::File(file)),
                                Err(error) => this.problem = Some(format!("{error:#}").into()),
                            }
                            cx.notify();
                        }),
                    )),
            )
    }

    fn queued(&self, at: usize, message: &Message, m: Margin, cx: &mut Context<Self>) -> Div {
        // What the app sent itself, for another agent or about the canvas, waits under its
        // name and is not the person's to take back.
        let own = crate::talk::rows::label(&message.words).filter(|_| message.comment.is_none());
        let says = message
            .comment
            .as_ref()
            .map_or(&message.words, |comment| &comment.text);
        if let Some(says) = own {
            return div()
                .h(px(32.))
                .flex()
                .items_center()
                .px(px(12.))
                .rounded(px(R_CONTROL))
                .bg(m.panel)
                .text_size(px(13.))
                .text_color(m.muted)
                .child(div().flex_1().min_w_0().truncate().child(says));
        }
        div()
            .flex()
            .items_center()
            .gap(px(4.))
            .pl(px(12.))
            .rounded(px(R_CONTROL))
            .bg(m.panel)
            .text_size(px(13.))
            .text_color(m.muted)
            .child(div().flex_1().min_w_0().truncate().child(says.clone()))
            .child(icon_button(
                ("unqueue", at),
                IconName::PencilLine,
                "Take it back to change it",
                cx.listener(move |this, _, window, cx| {
                    let back = this.talks.update(cx, |talks, cx| talks.unqueue(at, cx));
                    if let Some(message) = back.filter(|message| message.comment.is_none()) {
                        let typed = this.field.read(cx).value();
                        let words = match typed.trim().is_empty() {
                            true => message.words,
                            false => format!("{}\n{typed}", message.words),
                        };
                        this.pictures.extend(message.pictures);
                        this.write(&words, window, cx);
                    }
                }),
            ))
    }

    /// Who answers: agent, model and effort in one place. The button says what is chosen, and
    /// opens a sheet where all three can be changed without it closing in between.
    fn who(&self, m: Margin, cx: &mut Context<Self>) -> Option<AnyElement> {
        let choice = self.talks.update(cx, |talks, cx| talks.choice(cx))?;
        let catalog = self.catalog.read(cx);
        catalog.agents.as_ref()?;
        let model = catalog.model_name(&choice);
        let effort = choice.effort.as_deref().map(effort_name);
        let name = model.unwrap_or_else(|| agent::name(&choice.agent));
        let me = cx.entity();
        let trigger = Button::new("who")
            .ghost()
            .small()
            .h(px(28.))
            .tooltip("Who answers")
            .accessibility_label("Who answers")
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .text_size(px(13.))
                    .child(div().text_color(m.ink).child(name))
                    .children(effort.map(|effort| {
                        div()
                            .px(px(6.))
                            .rounded(px(5.))
                            .bg(m.active)
                            .text_size(px(11.5))
                            .text_color(m.muted)
                            .child(effort)
                    }))
                    .child(icon(IconName::ChevronDown, 13., m.muted)),
            );
        Some(
            // Open from the start, it is another sheet than the one that was closed.
            Popover::new(if self.who_open {
                "who-sheet-open"
            } else {
                "who-sheet"
            })
            .anchor(gpui::Anchor::BottomLeft)
            .default_open(self.who_open)
            .p_0()
            .trigger(trigger)
            .content(move |_, _, cx| me.update(cx, |this, cx| this.who_sheet(margin(cx), cx)))
            .into_any_element(),
        )
    }

    fn who_sheet(&self, m: Margin, cx: &mut Context<Self>) -> AnyElement {
        let Some(choice) = self.talks.update(cx, |talks, cx| talks.choice(cx)) else {
            return div().into_any_element();
        };
        let catalog = self.catalog.read(cx);
        let agents = catalog.agents.clone().unwrap_or_default();
        let offer = catalog.offers.get(&choice.agent).cloned();
        let asking = catalog.asking.contains(&choice.agent);
        let settings = self.settings.read(cx).clone();
        let talks = self.talks.clone();
        let pick = move |choice: Choice, cx: &mut App| {
            talks.update(cx, |talks, cx| talks.pick(choice, cx));
        };
        let caption = |says: &'static str| {
            div()
                .text_size(px(11.5))
                .font_weight(weight(FontWeight::SEMIBOLD))
                .text_color(m.muted)
                .child(says)
        };
        let part = || div().p(px(12.)).flex().flex_col().gap(px(8.));

        let who = {
            let pick = pick.clone();
            let all = agents
                .iter()
                .map(|agent| (agent.clone(), agent::name(agent).into()))
                .collect();
            chips(
                "who-agent",
                all,
                Some(&choice.agent),
                m,
                move |agent, _, cx| {
                    pick(settings.choice(agent), cx);
                },
            )
        };
        let now = offer
            .as_ref()
            .and_then(|offer| choice.model.clone().or(offer.own.clone()));
        let models = offer.as_ref().map(|offer| {
            let rows = offer.models.iter().enumerate().map(|(at, model)| {
                let is = now.as_ref() == Some(&model.id);
                let (pick, to) = (pick.clone(), choice.clone());
                let id = model.id.clone();
                div()
                    .id(("who-model", at))
                    .h(px(32.))
                    .px(px(10.))
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .rounded(px(R_CONTROL))
                    .cursor_pointer()
                    .when(is, |row| {
                        row.bg(m.active).font_weight(weight(FontWeight::MEDIUM))
                    })
                    .when(!is, |row| row.hover(|row| row.bg(m.hover)))
                    .active(|row| row.bg(m.pressed))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .truncate()
                            .child(model.name.clone()),
                    )
                    .when(is, |row| row.child(icon(IconName::Check, 14., m.rust)))
                    .on_click(move |_, _, cx| {
                        let model = Some(id.clone());
                        pick(
                            Choice {
                                model,
                                ..to.clone()
                            },
                            cx,
                        );
                    })
            });
            div()
                .id("who-models")
                .max_h(px(232.))
                .overflow_y_scroll()
                .flex()
                .flex_col()
                .gap(px(1.))
                .children(rows)
        });
        let efforts = offer
            .as_ref()
            .filter(|offer| !offer.efforts.is_empty())
            .map(|offer| {
                let (pick, to) = (pick.clone(), choice.clone());
                let all = offer
                    .efforts
                    .iter()
                    .map(|effort| (effort.clone(), effort_name(effort).into()))
                    .collect();
                chips(
                    "who-effort",
                    all,
                    choice.effort.as_ref(),
                    m,
                    move |effort, _, cx| {
                        let effort = Some(effort.clone());
                        pick(
                            Choice {
                                effort,
                                ..to.clone()
                            },
                            cx,
                        );
                    },
                )
            });
        div()
            .w(px(312.))
            .flex()
            .flex_col()
            .text_size(px(14.))
            .text_color(m.ink)
            .child(part().child(caption("Agent")).child(who))
            .when(asking && models.is_none(), |sheet| {
                sheet.child(
                    part()
                        .border_t_1()
                        .border_color(m.border)
                        .child(small("Asking which models it offers…", m)),
                )
            })
            .children(models.map(|models| {
                part()
                    .px(px(6.))
                    .border_t_1()
                    .border_color(m.border)
                    .child(div().px(px(6.)).child(caption("Model")))
                    .child(models)
            }))
            .children(efforts.map(|efforts| {
                part()
                    .border_t_1()
                    .border_color(m.border)
                    .child(caption("Effort"))
                    .child(efforts)
                    .child(small("Lower answers sooner. Higher thinks longer.", m))
            }))
            .into_any_element()
    }

    /// What the field says while it is empty follows what is open.
    fn hint(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let talks = self.talks.read(cx);
        let at_work = talks.talk().is_some_and(|talk| talk.at_work());
        let hint = match (at_work, talks.beside.as_ref().map(|subject| subject.kind)) {
            (true, _) => "Say what comes next",
            _ if !talks.selected.is_empty() => "Ask about what you selected, or change it",
            (_, Some(Kind::Canvas)) => "Ask about this canvas, or change it",
            (_, Some(Kind::Artifact)) => "Ask about this artifact, or change it",
            (_, None) => FIRST_HINT,
        };
        if self.hint != hint {
            self.hint = hint;
            self.field
                .update(cx, |field, cx| field.set_placeholder(hint, window, cx));
        }
    }

    /// What the next message is about: the canvas or artifact that is open, and what is selected
    /// on it. It follows the page as the person clicks.
    fn tie(&self, m: Margin, cx: &Context<Self>) -> Option<Div> {
        let Some((kind, title)) = self.about.clone() else {
            // Nothing is open. On another Scena, what the agent makes is made there.
            let place = self.place.clone()?;
            return Some(
                div()
                    .px(px(4.))
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .text_size(px(12.))
                    .line_height(px(18.))
                    .text_color(m.muted)
                    .child(icon(IconName::Server, 13., m.muted))
                    .child(div().flex_none().max_w(px(180.)).truncate().child(place))
                    .child(
                        div()
                            .min_w_0()
                            .truncate()
                            .child("New canvases are made there"),
                    ),
            );
        };
        let name = if kind == Kind::Canvas {
            IconName::Shapes
        } else {
            IconName::File
        };
        let selected = &self.talks.read(cx).selected;
        let says: Option<String> = match selected.as_slice() {
            [] => None,
            [one] if !one.label.is_empty() => Some(format!("\u{201c}{}\u{201d}", one.label)),
            [one] => Some(format!(
                "1 {}",
                if one.kind.is_empty() {
                    "object"
                } else {
                    &one.kind
                }
            )),
            many => Some(format!("{} selected", many.len())),
        };
        let chosen = says.is_some();
        let link = self.link(kind, m, cx);
        Some(
            div()
                .px(px(4.))
                .flex()
                .items_center()
                .gap(px(6.))
                .text_size(px(12.))
                .line_height(px(18.))
                .text_color(m.muted)
                .child(icon(name, 13., if chosen { m.rust } else { m.muted }))
                .child(div().flex_none().max_w(px(150.)).truncate().child(title))
                .children(self.place.clone().map(|place| {
                    div()
                        .flex_none()
                        .max_w(px(130.))
                        .truncate()
                        .child(format!("on {place}"))
                }))
                .children(says.map(|says| {
                    div()
                        .min_w_0()
                        .truncate()
                        .px(px(6.))
                        .rounded(px(5.))
                        .bg(m.active)
                        .text_color(m.ink)
                        .child(says)
                }))
                .child(div().flex_1())
                .children(link),
        )
    }

    /// How this conversation is tied to Scena: a dot that says the agent is there and hears
    /// what is sent to it, and words only when that is not so.
    fn link(&self, kind: Kind, m: Margin, cx: &Context<Self>) -> Option<AnyElement> {
        let talks = self.talks.read(cx);
        let where_ = if kind == Kind::Canvas {
            "canvas"
        } else {
            "artifact"
        };
        let alive = m.alive();
        let (color, filled, says, tells) = match &talks.link {
            Link::Off => return None,
            Link::Joining => (
                m.muted,
                false,
                Some("Connecting"),
                "Reaching Scena".to_string(),
            ),
            Link::Live { seen: true } => (
                alive,
                true,
                None,
                format!(
                    "Your agent is on this {where_}. People see what it does, and what they \
                     send to it arrives here"
                ),
            ),
            Link::Live { seen: false } => (
                alive,
                true,
                None,
                format!("Comments sent to the agent from this {where_} arrive here"),
            ),
            Link::Lost(why) => (
                m.rust,
                false,
                Some("Reconnecting"),
                format!("Scena stopped answering: {why}. Trying again"),
            ),
        };
        let dot = div()
            .size(px(7.))
            .rounded_full()
            .border_1()
            .border_color(color)
            .when(filled, |dot| dot.bg(color));
        let canvas = talks.beside.clone().filter(|_| kind == Kind::Canvas);
        let Some(canvas) = canvas else {
            return Some(
                div()
                    .id("link")
                    .flex_none()
                    .h(px(18.))
                    .px(px(4.))
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .text_color(color)
                    .children(says)
                    .child(dot)
                    .tooltip(move |window, cx| {
                        gpui_component::tooltip::Tooltip::new(tells.clone()).build(window, cx)
                    })
                    .into_any_element(),
            );
        };
        // On a canvas the same place opens what the agent does by itself there.
        let echoing = self.settings.read(cx).echoing(&canvas).cloned();
        let listens = echoing.as_ref().is_some_and(|echoing| echoing.on);
        let name = match (says, listens) {
            (Some(says), _) => Some(says),
            (None, true) => Some("Echoes"),
            (None, false) => None,
        };
        let trigger = Button::new("echoes")
            .ghost()
            .small()
            .h(px(22.))
            .px(px(6.))
            .tooltip(if listens {
                "Listening to echoes of this canvas"
            } else {
                "Echoes: let the agent act when this canvas changes"
            })
            .accessibility_label("Echoes")
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .text_size(px(12.))
                    .text_color(color)
                    .when(listens, |pill| {
                        pill.child(icon(IconName::AudioLines, 13., color))
                    })
                    .children(name)
                    .child(dot),
            );
        let me = cx.entity();
        Some(
            Popover::new(if self.echoes_open {
                "echoes-sheet-open"
            } else {
                "echoes-sheet"
            })
            .anchor(gpui::Anchor::BottomRight)
            .default_open(self.echoes_open)
            .p_0()
            .trigger(trigger)
            .content(move |_, _, cx| {
                me.update(cx, |this, cx| {
                    this.echoes_sheet(&canvas, tells.clone(), color, margin(cx), cx)
                })
            })
            .into_any_element(),
        )
    }

    /// What the agent does by itself when people change the canvas: one sentence of the
    /// person's, and whether it listens now.
    fn echoes_sheet(
        &self,
        canvas: &Subject,
        tells: String,
        color: gpui::Hsla,
        m: Margin,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let echoing = self.settings.read(cx).echoing(canvas).cloned();
        let listens = echoing.as_ref().is_some_and(|echoing| echoing.on);
        let skill = echoing.as_ref().is_none_or(|echoing| echoing.skill);
        let has_rule = skill || !self.rule.read(cx).value().trim().is_empty();
        let me = cx.entity();
        let ways = chips(
            "echo-way",
            vec![(true, "Collaborate".into()), (false, "My rule".into())],
            Some(&skill),
            m,
            move |skill, _, cx| me.update(cx, |this, cx| this.echo_by(*skill, cx)),
        );
        let way = match skill {
            true => {
                "As a co-author: one small move for each change, beside it, and a question \
                 before a large one. What you write below is added."
            }
            false => "Your sentence alone says what the agent does.",
        };
        // One conversation answers, so that a change is answered once: this one, or another
        // of the person's on this canvas.
        let talks = self.talks.read(cx);
        let front = talks.front;
        let named = echoing.as_ref().and_then(|echoing| echoing.talk);
        let answers = front.is_some() && named == front;
        let other = named
            .filter(|id| Some(*id) != front && talks.echo_answerer(cx) == Some(*id))
            .and_then(|id| {
                let agent = talks.part(Some(id)).map(|part| part.name.clone());
                let title = (talks.titles.iter())
                    .find(|t| t.id == id)
                    .map(|t| t.title.clone());
                agent.filter(|name| !name.trim().is_empty()).or(title)
            });
        let who = match (front, other) {
            (None, _) => {
                "After your first message here, this conversation can be the one.".to_string()
            }
            (_, Some(other)) => format!("Now \u{201c}{other}\u{201d} answers them."),
            _ if answers => "It wakes with each change, whichever conversation you are in.".into(),
            _ => "Whichever conversation is in front answers them.".into(),
        };
        let own = canvas.place == Place::Local;
        let how = match own {
            true => {
                "The agent is woken once the canvas is quiet for a few seconds, and told only \
                 what changed. After five echoes in a row it waits for you."
            }
            false => {
                "Other people draw here too, so each echo waits in the conversation for you \
                 to hand it to the agent."
            }
        };
        div()
            .w(px(340.))
            .text_size(px(13.5))
            .text_color(m.ink)
            .child(
                div()
                    .p(px(14.))
                    .flex()
                    .flex_col()
                    .gap(px(10.))
                    .child(
                        div()
                            .flex()
                            .items_start()
                            .gap(px(10.))
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .child(
                                        div()
                                            .font_family(heading_font(false))
                                            .font_weight(weight(FontWeight::SEMIBOLD))
                                            .text_size(px(16.))
                                            .text_color(m.heading)
                                            .child("Listen to echoes and act"),
                                    )
                                    .child(small(
                                        "When people change this canvas, your agent does what \
                                         you ask here.",
                                        m,
                                    )),
                            )
                            .child(
                                Switch::new("echoes-on")
                                    .checked(listens)
                                    .disabled(!has_rule)
                                    .accessibility_label("Listen to echoes and act")
                                    .on_change(cx.listener(|this, on: &bool, _, cx| {
                                        this.echo(Some(*on), cx);
                                    })),
                            ),
                    )
                    .child(ways)
                    .child(
                        div()
                            .flex()
                            .items_start()
                            .gap(px(8.))
                            .child(div().flex_1().min_w_0().child(small(way, m)))
                            .when(skill, |row| {
                                row.child(
                                    Button::new("edit-skill")
                                        .ghost()
                                        .xsmall()
                                        .label("Edit the skill")
                                        .tooltip("Open your copy of the skill in your editor")
                                        .on_click(
                                            cx.listener(|this, _, _, cx| this.edit_skill(cx)),
                                        ),
                                )
                            }),
                    )
                    .child(Input::new(&self.rule))
                    .child(small(how, m)),
            )
            .child(
                div()
                    .px(px(14.))
                    .py(px(10.))
                    .border_t_1()
                    .border_color(m.border)
                    .flex()
                    .items_start()
                    .gap(px(10.))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .child("This conversation answers")
                            .child(small(who, m)),
                    )
                    .child(
                        Switch::new("echoes-here")
                            .checked(answers)
                            .disabled(front.is_none() || echoing.is_none())
                            .accessibility_label("This conversation answers the echoes")
                            .on_change(cx.listener(|this, on: &bool, _, cx| {
                                this.answer_echoes(*on, cx);
                            })),
                    ),
            )
            .child(
                div()
                    .px(px(14.))
                    .py(px(10.))
                    .border_t_1()
                    .border_color(m.border)
                    .flex()
                    .items_start()
                    .gap(px(8.))
                    .child(
                        div()
                            .mt(px(5.))
                            .size(px(7.))
                            .flex_none()
                            .rounded_full()
                            .bg(color),
                    )
                    .child(div().flex_1().min_w_0().child(small(tells, m))),
            )
            .into_any_element()
    }

    /// Another conversation of the person's at work on the same canvas, live: what it does
    /// and its last words. A click brings it in front.
    fn beside_card(&self, beside: &Beside, m: Margin, cx: &mut Context<Self>) -> AnyElement {
        let id = beside.id;
        let lasted = beside.lasted.as_secs();
        let time = match lasted {
            0..60 => format!("{lasted} s"),
            _ => format!("{} min {} s", lasted / 60, lasted % 60),
        };
        div()
            .id(("beside", id))
            .px(px(12.))
            .py(px(9.))
            .rounded(px(R_SURFACE))
            .border_1()
            .border_color(m.border)
            .bg(m.panel)
            .cursor_pointer()
            .hover(|card| card.bg(m.hover))
            .flex()
            .flex_col()
            .gap(px(3.))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .text_size(px(12.5))
                    .child(breath(m, cx))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .truncate()
                            .font_weight(weight(FontWeight::MEDIUM))
                            .child(format!("{} · {}", beside.agent, beside.title)),
                    )
                    .child(
                        div()
                            .flex_none()
                            .text_color(m.muted)
                            .child(format!("{}  {time}", beside.status)),
                    ),
            )
            .children(beside.glimpse.clone().map(|said| {
                div()
                    .pl(px(15.))
                    .text_size(px(12.5))
                    .text_color(m.muted)
                    .line_clamp(2)
                    .child(said)
            }))
            .on_click(cx.listener(move |_, _, _, cx| cx.emit(ChatEvent::Show(id))))
            .into_any_element()
    }

    /// A file the agent made and wants on a canvas of an instance. Putting it there uploads
    /// it, so the person says whether, and whether to ask again for this canvas.
    fn publish_card(&self, at: usize, publish: &Publish, m: Margin, cx: &mut Context<Self>) -> Div {
        let name = publish.file.file_name().unwrap_or_default();
        let name = name.to_string_lossy().into_owned();
        let host = publish.canvas.place.name();
        let (once, always, keep) = (publish.clone(), publish.clone(), publish.clone());
        card(m)
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .text_size(px(12.))
                    .text_color(m.muted)
                    .child(icon(IconName::Server, 13., m.rust))
                    .child(div().truncate().child(format!("Publish to {host}"))),
            )
            .child(div().child(div().truncate().child(name)).child(small(
                "Placing it on this canvas uploads the file. People with access to \
                         the canvas can then see it.",
                m,
            )))
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .gap(px(8.))
                    .child(word_button(
                        ("publish", at),
                        "Publish",
                        true,
                        cx.listener(move |this, _, _, cx| {
                            this.talks
                                .update(cx, |talks, cx| talks.publish(&once, false, cx));
                        }),
                    ))
                    .child(word_button(
                        ("publish-always", at),
                        "Always on this canvas",
                        false,
                        cx.listener(move |this, _, _, cx| {
                            this.talks
                                .update(cx, |talks, cx| talks.publish(&always, true, cx));
                        }),
                    ))
                    .child(word_button(
                        ("publish-keep", at),
                        "Not now",
                        false,
                        cx.listener(move |this, _, _, cx| {
                            this.talks
                                .update(cx, |talks, cx| talks.keep_here(&keep, cx));
                        }),
                    )),
            )
    }

    /// What people changed on a canvas that is not only the person's, until they decide.
    fn echo_card(&self, echo: &Echo, m: Margin, cx: &mut Context<Self>) -> Div {
        let take = echo.clone();
        card(m)
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .text_size(px(12.))
                    .text_color(m.muted)
                    .child(icon(IconName::AudioLines, 13., m.rust))
                    .child("Echo from the canvas"),
            )
            .child(div().line_clamp(3).child(echo.title()))
            .child(
                div()
                    .flex()
                    .gap(px(8.))
                    .child(word_button(
                        "echo-take",
                        "Hand to the agent",
                        true,
                        cx.listener(move |this, _, _, cx| {
                            let echo = take.clone();
                            this.talks.update(cx, |talks, cx| talks.act_on(echo, cx));
                        }),
                    ))
                    .child(word_button(
                        "echo-leave",
                        "Let it go",
                        false,
                        cx.listener(|this, _, _, cx| {
                            this.talks.update(cx, |talks, cx| talks.let_echo_go(cx));
                        }),
                    )),
            )
    }

    fn composer(&self, window: &Window, m: Margin, cx: &mut Context<Self>) -> Div {
        let talks = self.talks.read(cx);
        let (at_work, front) = (talks.talk().is_some_and(|talk| talk.at_work()), talks.front);
        let focused = self.field.focus_handle(cx).is_focused(window);
        let empty = self.field.read(cx).value().trim().is_empty();
        let me = cx.entity();
        let act = if at_work && empty {
            Button::new("stop")
                .outline()
                .icon(icon(IconName::Square, 13., m.ink))
                .size(px(32.))
                .tooltip("Stop (⌘.)")
                .accessibility_label("Stop")
                .on_click(cx.listener(move |this, _, _, cx| {
                    if let Some(id) = front {
                        this.talks.update(cx, |talks, cx| talks.stop(id, cx));
                    }
                }))
        } else {
            let says = if at_work {
                "Say it next (↵), or now (⌘↵)"
            } else {
                "Send (↵)"
            };
            Button::new("send")
                .primary()
                .icon(icon(IconName::ArrowUp, 16., m.on_action))
                .size(px(32.))
                .tooltip(says)
                .accessibility_label("Send")
                .when(empty, |button| button.opacity(0.45))
                .on_click(cx.listener(|this, _, window, cx| this.send(window, cx)))
        };
        let pictures = self.pictures.iter().enumerate().map(|(at, picture)| {
            let name = picture
                .path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned();
            div()
                .flex()
                .items_center()
                .gap(px(6.))
                .pl(px(6.))
                .rounded(px(R_CONTROL))
                .bg(m.panel)
                .child(
                    gpui::img(picture.path.clone())
                        .size(px(28.))
                        .rounded(px(5.))
                        .object_fit(gpui::ObjectFit::Cover),
                )
                .child(small(name, m).max_w(px(140.)).truncate())
                .child(icon_button(
                    ("remove-picture", at),
                    IconName::Close,
                    "Remove",
                    cx.listener(move |this, _, _, cx| {
                        if at < this.pictures.len() {
                            this.pictures.remove(at);
                        }
                        cx.notify();
                    }),
                ))
        });
        let pictures: Vec<_> = pictures.collect();
        div()
            .rounded(px(R_SURFACE))
            .border_1()
            .border_color(if focused { m.focus } else { m.field_border })
            .bg(m.field)
            .px(px(8.))
            .pt(px(8.))
            .pb(px(6.))
            .flex()
            .flex_col()
            .gap(px(4.))
            .children(self.tie(m, cx))
            .when(!pictures.is_empty(), |field| {
                field.child(div().flex().flex_wrap().gap(px(6.)).children(pictures))
            })
            .child(
                div().text_size(px(15.)).child(
                    Textarea::new(&self.field)
                        .appearance(false)
                        .bordered(false)
                        .aria_label("Message")
                        .on_paste(move |item, _, cx| {
                            me.update(cx, |this, cx| this.paste(item, cx))
                        }),
                ),
            )
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .child(icon_button(
                                "attach",
                                IconName::Paperclip,
                                "Add a picture or an HTML file",
                                cx.listener(|this, _, _, cx| this.choose(cx)),
                            ))
                            .children(self.who(m, cx)),
                    )
                    .child(act),
            )
    }

    fn foot(&self, window: &Window, m: Margin, cx: &mut Context<Self>) -> Div {
        let talks = self.talks.read(cx);
        let (inbox, problem) = (talks.inbox.clone(), talks.problem.clone());
        let echo = talks.echo_waiting.clone();
        let publishing = talks.publishing.clone();
        let beside = talks.at_work_beside();
        let awaited = talks.awaited();
        let talk = talks.talk();
        let trouble =
            talk.and_then(|talk| talk.trouble.clone().zip(Some(talk.choice().agent.clone())));
        let asking = talk.and_then(|talk| talk.asking.clone());
        let queue: Vec<Message> = talk
            .map(|talk| talk.queue.iter().cloned().collect())
            .unwrap_or_default();
        let trouble = trouble.map(|(trouble, agent)| {
            arrive(self.trouble(&trouble, &agent, m, cx), "trouble-in", 0, cx)
        });
        let inbox: Vec<_> = inbox
            .iter()
            .enumerate()
            .map(|(at, one)| arrive(self.comment(at, one, m, cx), ("comment-in", at), at, cx))
            .collect();
        let queue: Vec<_> = queue
            .iter()
            .enumerate()
            .map(|(at, one)| arrive(self.queued(at, one, m, cx), ("queued-in", at), 0, cx))
            .collect();
        let outside = self
            .outside
            .clone()
            .map(|file| arrive(self.elsewhere(&file, m, cx), "elsewhere-in", 0, cx));
        let problem = self.problem.clone().or(problem);
        div()
            .w_full()
            .max_w(px(COLUMN))
            .mx_auto()
            .px(px(14.))
            .pb(px(14.))
            .flex()
            .flex_none()
            .flex_col()
            .gap(px(8.))
            .children(trouble)
            .children(asking.map(|(question, choices)| {
                arrive(self.asked(&question, &choices, m, cx), "asked-in", 0, cx)
            }))
            .children(inbox)
            .children(echo.map(|echo| arrive(self.echo_card(&echo, m, cx), "echo-in", 0, cx)))
            .children(publishing.iter().enumerate().map(|(at, one)| {
                arrive(
                    self.publish_card(at, one, m, cx),
                    ("publish-in", at),
                    at,
                    cx,
                )
            }))
            .children(outside)
            .children(queue)
            .children(problem.map(|problem| {
                div()
                    .px(px(4.))
                    .text_size(px(13.))
                    .text_color(m.rust)
                    .child(problem)
            }))
            .children((!awaited.is_empty()).then(|| {
                // The agent in front started others, and is told once they are all done.
                div()
                    .px(px(4.))
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .text_size(px(12.5))
                    .text_color(m.muted)
                    .child(breath(m, cx))
                    .child(format!("Waiting for {} to report", listed(&awaited)))
            }))
            .children(
                beside
                    .iter()
                    .map(|one| self.beside_card(one, m, cx))
                    .collect::<Vec<_>>(),
            )
            .child(self.composer(window, m, cx))
    }

    fn head(&self, _: Margin, cx: &mut Context<Self>) -> Div {
        let title = self
            .talks
            .read(cx)
            .title()
            .unwrap_or("New chat")
            .to_string();
        div()
            .h(px(52.))
            .flex_none()
            .pl(px(20.))
            .pr(px(8.))
            .flex()
            .items_center()
            .gap(px(2.))
            .child(div().flex_1().min_w_0().child(self.threads(title, cx)))
            .children(self.room(margin(cx), cx))
            .child(self.agent(margin(cx), cx))
            .child(icon_button(
                "new-here",
                IconName::SquarePen,
                "New chat (⌘N)",
                cx.listener(|_, _, _, cx| cx.emit(ChatEvent::New)),
            ))
            .child(icon_button(
                "hide-chat",
                IconName::PanelRight,
                "Hide the chat (⌘L)",
                cx.listener(|_, _, _, cx| cx.emit(ChatEvent::Hide)),
            ))
    }
}

/// "Research", "Research and Prototype", "Research, Prototype and Review".
fn listed(names: &[SharedString]) -> String {
    match names {
        [] => String::new(),
        [one] => one.to_string(),
        [first @ .., last] => format!("{} and {last}", first.join(", ")),
    }
}

/// How long ago, in a word or two.
fn ago(at: u64) -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(at, |now| now.as_secs());
    match now.saturating_sub(at) {
        0..60 => "now".into(),
        minutes @ 60..3_600 => format!("{} min", minutes / 60),
        hours @ 3_600..86_400 => format!("{} h", hours / 3_600),
        days => format!("{} d", days / 86_400),
    }
}

impl Chat {
    /// The room of the canvas that is open, in the head: how much the person's agents there
    /// told each other. It opens what they said, the latest first, and a field to leave them
    /// a line. It shows once the canvas has agents: one in front, or something said.
    fn room(&self, m: Margin, cx: &mut Context<Self>) -> Option<AnyElement> {
        let talks = self.talks.read(cx);
        let canvas = talks
            .beside
            .as_ref()
            .filter(|open| open.kind == Kind::Canvas);
        let count = talks.room().len();
        let has_part = talks.part(talks.front).is_some();
        canvas.filter(|_| count > 0 || has_part)?;
        let trigger = Button::new("room")
            .ghost()
            .small()
            .h(px(28.))
            .px(px(6.))
            .tooltip("Team room: what your agents on this canvas tell each other")
            .accessibility_label("Team room")
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(5.))
                    .text_size(px(12.5))
                    .text_color(m.muted)
                    .child(icon(IconName::MessageSquare, 14., m.muted))
                    .when(count > 0, |pill| pill.child(count.to_string())),
            );
        let me = cx.entity();
        Some(
            Popover::new(if self.room_open {
                "room-sheet-open"
            } else {
                "room-sheet"
            })
            .anchor(gpui::Anchor::TopRight)
            .default_open(self.room_open)
            .p_0()
            .trigger(trigger)
            .content(move |_, _, cx| me.update(cx, |this, cx| this.room_sheet(margin(cx), cx)))
            .into_any_element(),
        )
    }

    fn room_sheet(&self, m: Margin, cx: &mut Context<Self>) -> AnyElement {
        /// How many of the latest lines are drawn.
        const SHOWN: usize = 40;
        let said: Vec<Said> = self.talks.read(cx).room().to_vec();
        let lines = said.iter().rev().take(SHOWN).enumerate().map(|(at, said)| {
            let color = match said.kind {
                crate::talk::room::Kind::Task => m.rust,
                _ => m.ink,
            };
            div()
                .px(px(14.))
                .py(px(9.))
                .when(at > 0, |line| line.border_t_1().border_color(m.border))
                .flex()
                .flex_col()
                .gap(px(2.))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(8.))
                        .text_size(px(12.5))
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .truncate()
                                .font_weight(weight(FontWeight::MEDIUM))
                                .text_color(color)
                                // The agents are told of "the person". The person reads "You".
                                .child(said.head().replace("The person", "You")),
                        )
                        .child(div().flex_none().child(small(ago(said.at), m))),
                )
                .child(
                    div()
                        .text_size(px(13.))
                        .line_height(px(18.5))
                        .line_clamp(8)
                        .child(said.words.clone()),
                )
        });
        let lines: Vec<_> = lines.collect();
        let empty = lines.is_empty();
        div()
            .w(px(380.))
            .text_size(px(13.5))
            .text_color(m.ink)
            .child(
                div()
                    .p(px(14.))
                    .flex()
                    .items_start()
                    .gap(px(10.))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .child(
                                div()
                                    .font_family(heading_font(false))
                                    .font_weight(weight(FontWeight::SEMIBOLD))
                                    .text_size(px(16.))
                                    .text_color(m.heading)
                                    .child("Team room"),
                            )
                            .child(small(
                                "What your agents on this canvas tell each other: the tasks \
                                 one gives, the reports that come back, and what they found. \
                                 Each reads it before it works.",
                                m,
                            )),
                    )
                    .when(!empty, |head| {
                        head.child(
                            Button::new("clear-room")
                                .ghost()
                                .xsmall()
                                .label("Clear")
                                .tooltip("Empty the room. The canvas stays as it is")
                                .on_click(cx.listener(|this, _, _, cx| {
                                    this.talks.update(cx, |talks, cx| talks.clear_room(cx));
                                })),
                        )
                    }),
            )
            .child(match empty {
                true => div()
                    .px(px(14.))
                    .pb(px(12.))
                    .child(small(
                        "Nothing was said yet. Ask the Orchestrator for something, and it starts \
                     the agents the work needs.",
                        m,
                    ))
                    .into_any_element(),
                false => div()
                    .id("room-lines")
                    .max_h(px(340.))
                    .overflow_y_scroll()
                    .border_t_1()
                    .border_color(m.border)
                    .children(lines)
                    .into_any_element(),
            })
            .child(
                div()
                    .px(px(14.))
                    .py(px(10.))
                    .border_t_1()
                    .border_color(m.border)
                    .flex()
                    .flex_col()
                    .gap(px(6.))
                    .child(Input::new(&self.room_line))
                    .child(small(
                        "Return leaves it in the room. It starts no work: the agents read it \
                         when they next do.",
                        m,
                    )),
            )
            .into_any_element()
    }

    /// Which of the person's agents the conversation in front is, in the head. It opens the
    /// list of them: one click makes this conversation another agent, or none.
    fn agent(&self, m: Margin, cx: &mut Context<Self>) -> AnyElement {
        let talks = self.talks.read(cx);
        let part = talks.part(talks.front).cloned();
        let now = part.as_ref().and_then(|part| part.agent.clone());
        let name = part.map(|part| part.name.trim().to_string());
        let name = name.filter(|name| !name.is_empty());
        let has = name.is_some();
        let personas = self.settings.read(cx).personas();
        let me = cx.entity();
        Button::new("agent")
            .ghost()
            .small()
            .h(px(28.))
            .px(px(6.))
            .tooltip("The agent this conversation is on the canvas")
            .accessibility_label("Agent")
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .text_size(px(12.5))
                    .child(icon(IconName::Bot, 14., if has { m.rust } else { m.muted }))
                    .child(
                        div()
                            .max_w(px(120.))
                            .truncate()
                            .text_color(if has { m.ink } else { m.muted })
                            .child(name.unwrap_or_else(|| "No agent".into())),
                    ),
            )
            .dropdown_caret(true)
            .dropdown_menu(move |menu, _, _| {
                let menu = personas.iter().fold(menu, |menu, persona| {
                    let (me, chosen) = (me.clone(), persona.clone());
                    let item = PopupMenuItem::new(persona.name.clone())
                        .checked(now.as_deref() == Some(persona.id.as_str()));
                    menu.item(item.on_click(move |_, _, cx: &mut App| {
                        me.update(cx, |this, cx| {
                            this.talks
                                .update(cx, |talks, cx| talks.become_agent(Some(&chosen), cx));
                        });
                    }))
                });
                let (none, edit) = (me.clone(), me.clone());
                menu.separator()
                    .item(
                        PopupMenuItem::new("No agent")
                            .checked(now.is_none())
                            .on_click(move |_, _, cx: &mut App| {
                                none.update(cx, |this, cx| {
                                    this.talks
                                        .update(cx, |talks, cx| talks.become_agent(None, cx));
                                });
                            }),
                    )
                    .item(
                        PopupMenuItem::new("Edit agents…").on_click(move |_, _, cx: &mut App| {
                            edit.update(cx, |_, cx| cx.emit(ChatEvent::Agents));
                        }),
                    )
            })
            .into_any_element()
    }

    /// The title of the conversation. Where what is open has several, it opens their list:
    /// one canvas can be talked about in as many threads as the person likes.
    fn threads(&self, title: String, cx: &mut Context<Self>) -> AnyElement {
        let talks = self.talks.read(cx);
        let front = talks.front;
        let others: Vec<(u64, SharedString, bool)> = talks
            .beside_it()
            .into_iter()
            .map(|titled| {
                let at_work = talks.is_at_work(titled.id);
                (titled.id, titled.title.clone().into(), at_work)
            })
            .collect();
        let name = div()
            .min_w_0()
            .truncate()
            .text_size(px(15.))
            .font_weight(weight(FontWeight::SEMIBOLD))
            .child(title);
        // One conversation, or the new one alone, needs no list.
        let several = others.len() > 1 || (front.is_none() && !others.is_empty());
        if !several {
            return name.into_any_element();
        }
        let me = cx.entity();
        let count = others.len();
        Button::new("threads")
            .ghost()
            .small()
            .h(px(30.))
            .max_w_full()
            .tooltip(format!("{count} chats about this"))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .min_w_0()
                    .child(name)
                    .child(
                        div()
                            .flex_none()
                            .px(px(6.))
                            .rounded(px(5.))
                            .text_size(px(11.5))
                            .child(count.to_string()),
                    ),
            )
            .dropdown_caret(true)
            .dropdown_menu(move |menu, _, _| {
                let menu = others.iter().fold(menu, |menu, (id, title, at_work)| {
                    let (id, me) = (*id, me.clone());
                    let says: SharedString = match at_work {
                        true => format!("{title} (working)").into(),
                        false => title.clone(),
                    };
                    let item = PopupMenuItem::new(says).checked(front == Some(id));
                    menu.item(item.on_click(move |_, _, cx: &mut App| {
                        me.update(cx, |_, cx| cx.emit(ChatEvent::Show(id)));
                    }))
                });
                let me = me.clone();
                menu.separator()
                    .item(PopupMenuItem::new("New chat here").on_click(
                        move |_, _, cx: &mut App| me.update(cx, |_, cx| cx.emit(ChatEvent::New)),
                    ))
            })
            .into_any_element()
    }
}

/// Keeps a pasted picture where a later turn still finds it.
fn keep_picture(folder: &Path, image: &gpui::Image) -> Result<Picture> {
    let end = match image.format() {
        gpui::ImageFormat::Png => "png",
        gpui::ImageFormat::Jpeg => "jpg",
        gpui::ImageFormat::Gif => "gif",
        gpui::ImageFormat::Webp => "webp",
        _ => anyhow::bail!("agents take PNG, JPEG, GIF and WebP pictures"),
    };
    std::fs::create_dir_all(folder)?;
    let file = folder.join(format!("{}.{end}", uuid::Uuid::new_v4()));
    crate::settings::write_private(&file, image.bytes())?;
    Picture::at(file).context("that picture cannot be sent")
}

/// Copies an artifact into the agent's folder, under a name nothing there has.
fn copy_into(file: &Path, folder: &Path) -> Result<PathBuf> {
    std::fs::create_dir_all(folder)?;
    let stem = file
        .file_stem()
        .context("that file has no name")?
        .to_string_lossy()
        .into_owned();
    let to = (1..)
        .map(|n| match n {
            1 => folder.join(format!("{stem}.html")),
            n => folder.join(format!("{stem}-{n}.html")),
        })
        .find(|to| !to.exists())
        .context("no name is free")?;
    std::fs::copy(file, &to).with_context(|| format!("{} could not be copied", file.display()))?;
    Ok(to)
}

impl Render for Chat {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.hint(window, cx);
        self.note_new(cx);
        let m = margin(cx);
        let talks = self.talks.read(cx);
        let (scroller, waiting) = match talks.talk() {
            Some(talk) => (Some(talk.scroller.clone()), talk.status()),
            None => (None, None),
        };
        let panel = div()
            .size_full()
            .flex()
            .flex_col()
            // Over the page it lies on a rounded sheet, which has the color.
            .when(!self.floating, |panel| panel.bg(m.paper))
            .text_color(m.ink)
            .text_size(px(14.))
            .when(!self.alone && !self.floating, |panel| {
                panel.child(self.head(m, cx))
            });
        let Some(scroller) = scroller else {
            let foot = self.foot(window, m, cx);
            let welcome = div()
                .w_full()
                .max_w(px(COLUMN))
                .mx_auto()
                .px(px(20.))
                .child(self.welcome(m, cx));
            // Alone, the field is where the eyes are: under the question.
            return match self.alone {
                true => panel
                    .justify_center()
                    .gap(px(22.))
                    .child(welcome)
                    .child(foot),
                false => panel
                    .child(
                        div()
                            .id("welcome")
                            .flex_1()
                            .min_h_0()
                            .pt(px(12.))
                            .overflow_y_scroll()
                            .child(welcome),
                    )
                    .child(foot),
            };
        };
        let me = cx.entity();
        panel
            .child(
                div()
                    .flex_1()
                    .min_h_0()
                    .when(self.alone, |list| list.pt(px(40.)))
                    .child(
                        MessageScroller::new("messages", scroller, move |at, _, cx| {
                            me.update(cx, |this, cx| this.row(at, margin(cx), cx))
                        })
                        .size_full()
                        .with_row_style(gpui::StyleRefinement::default().pb(px(14.)))
                        .with_bottom_fade(m.paper),
                    ),
            )
            .children(waiting.map(|(says, long)| {
                // The time shows once a turn is long enough to wonder about.
                let long = match long.as_secs() {
                    0..=3 => None,
                    short @ 4..=59 => Some(format!("{short} s")),
                    long => Some(format!("{} min {} s", long / 60, long % 60)),
                };
                div()
                    .w_full()
                    .max_w(px(COLUMN))
                    .mx_auto()
                    .px(px(20.))
                    .pb(px(10.))
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .text_size(px(13.))
                    .text_color(m.muted)
                    .child(breath(m, cx))
                    .child(div().text_color(m.ink).child(says))
                    .children(long)
            }))
            .child(self.foot(window, m, cx))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_copy_never_replaces_a_file() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("plan.html");
        std::fs::write(&file, "one").unwrap();
        let to = folder.path().join("scena");
        assert_eq!(copy_into(&file, &to).unwrap(), to.join("plan.html"));
        assert_eq!(copy_into(&file, &to).unwrap(), to.join("plan-2.html"));
    }
}
