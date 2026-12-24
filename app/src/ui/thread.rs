//! What a conversation is made of, as it is drawn: what the person said, what the agent
//! answered, the steps it took with what each changed, its plan, and how a turn ended. Above
//! the field, what it does this moment and how far its plan is.

use std::path::PathBuf;
use std::time::{Duration, Instant};

use gpui::{
    AnyElement, App, ClipboardItem, Context, Div, FontWeight, IntoElement, SharedString, div,
    prelude::*,
};
use gpui_component::Sizable as _;
use gpui_component::button::{Button, ButtonVariants as _};
use gpui_component::text::TextView;
use gpui_component_assets::IconName;
use yokai::chat::Entry;
use yokai::chat::thread::PlanState;

use super::chat::Chat;
use super::{appear, arrive, breath, icon, shimmer, small};
use crate::talk::diff::{self, Sign};
use crate::talk::{Did, Row, Step};
use crate::theme::{BODY, CAPTION, DETAIL, MONO, READING};
use crate::theme::{Margin, R_CONTROL, R_SURFACE, px, weight};

/// How long a copy says that it was made.
const COPIED: Duration = Duration::from_millis(1400);
/// The most lines of a change, and of what a command printed, that a step shows.
const LINES: usize = 28;
/// The most pictures of a message that are shown, and the files a step shows the change of.
const SHOWN: usize = 4;

type Plan = Vec<(SharedString, PlanState)>;

fn sign_of(did: Did) -> IconName {
    match did {
        Did::Read => IconName::FileText,
        Did::Edit => IconName::PencilLine,
        Did::Run => IconName::SquareTerminal,
        Did::Search => IconName::Search,
        Did::Fetch => IconName::Globe,
        Did::Think => IconName::Lightbulb,
        Did::Other => IconName::Wrench,
    }
}

/// "+12 −3": the lines a step added and took away.
fn tally(added: usize, removed: usize, m: Margin) -> Option<Div> {
    (added + removed > 0).then(|| {
        div()
            .flex()
            .flex_none()
            .gap(px(6.))
            .font_family(MONO)
            .text_size(px(CAPTION))
            .when(added > 0, |tally| {
                tally.child(div().text_color(m.alive()).child(format!("+{added}")))
            })
            .when(removed > 0, |tally| {
                tally.child(
                    div()
                        .text_color(m.gone())
                        .child(format!("\u{2212}{removed}")),
                )
            })
    })
}

/// "12.4k tokens", as short as it reads well.
pub fn tokens(count: u64) -> String {
    match count {
        0..=999 => format!("{count} tokens"),
        1_000..=99_999 => format!("{:.1}k tokens", count as f64 / 1000.),
        100_000..=999_999 => format!("{}k tokens", count / 1000),
        _ => format!("{:.1}M tokens", count as f64 / 1_000_000.),
    }
}

/// A line as code is read: no tab is lost, and the end of a long one is cut.
fn code(line: &str) -> String {
    line.replace('\t', "    ")
}

fn mark(state: PlanState, m: Margin) -> gpui_component::Icon {
    match state {
        PlanState::Done => icon(IconName::CircleCheck, 14., m.alive()),
        PlanState::Running => icon(IconName::ArrowRight, 14., m.rust),
        _ => icon(IconName::Circle, 14., m.field_border),
    }
}

/// The items of a plan, each with how far it is.
fn items(plan: &Plan, m: Margin) -> Div {
    div()
        .flex()
        .flex_col()
        .gap(px(5.))
        .children(plan.iter().map(|(text, state)| {
            let (color, heavy) = match state {
                PlanState::Done => (m.muted, FontWeight::NORMAL),
                PlanState::Running => (m.ink, FontWeight::MEDIUM),
                _ => (m.ink, FontWeight::NORMAL),
            };
            div()
                .flex()
                .items_start()
                .gap(px(8.))
                .text_size(px(BODY))
                .line_height(px(18.))
                .child(div().pt(px(2.)).flex_none().child(mark(*state, m)))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .text_color(color)
                        .font_weight(weight(heavy))
                        .child(text.clone()),
                )
        }))
}

/// How many items of a plan are done, and which one is being done.
fn progress(plan: &Plan) -> (usize, Option<SharedString>) {
    let done = (plan.iter())
        .filter(|(_, state)| *state == PlanState::Done)
        .count();
    let running = plan.iter().find(|(_, state)| *state == PlanState::Running);
    (done, running.map(|(text, _)| text.clone()))
}

impl Chat {
    /// A copy was made of what `key` names: it says so for a moment.
    fn copy(&mut self, key: (u64, usize), text: String, cx: &mut Context<Self>) {
        cx.write_to_clipboard(ClipboardItem::new_string(text));
        self.copied = Some((key, Instant::now()));
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(COPIED).await;
            let _ = this.update(cx, |this, cx| {
                this.copied = None;
                cx.notify();
            });
        })
        .detach();
        cx.notify();
    }

    /// A small button that copies, and shows for a moment that it did.
    fn copier(
        &self,
        id: &'static str,
        key: (u64, usize),
        text: SharedString,
        m: Margin,
        cx: &mut Context<Self>,
    ) -> Button {
        let copied = (self.copied).is_some_and(|(of, when)| of == key && when.elapsed() < COPIED);
        let (name, says, color) = match copied {
            true => (IconName::Check, "Copied", m.alive()),
            false => (IconName::Copy, "Copy", m.muted),
        };
        Button::new((id, key.1))
            .ghost()
            .xsmall()
            .icon(icon(name, 13., color))
            .tooltip(says)
            .accessibility_label(says)
            .on_click(cx.listener(move |this, _, _, cx| this.copy(key, text.to_string(), cx)))
    }

    /// What the person said: at the right, with its pictures above it. What can be done with
    /// it shows beside it when the mouse is on it, where it moves nothing.
    pub(super) fn person(
        &self,
        key: (u64, usize),
        text: SharedString,
        comment: Option<SharedString>,
        pictures: Vec<PathBuf>,
        m: Margin,
        cx: &mut Context<Self>,
    ) -> Div {
        let again = text.clone();
        let more = pictures.len().saturating_sub(SHOWN);
        let shown = pictures.into_iter().take(SHOWN).map(|file| {
            gpui::img(file)
                .size(px(76.))
                .rounded(px(10.))
                .border_1()
                .border_color(m.border)
                .object_fit(gpui::ObjectFit::Cover)
        });
        let shown: Vec<_> = shown.collect();
        let acts = div()
            .flex()
            .flex_none()
            .items_center()
            .invisible()
            .group_hover("said", |acts| acts.visible())
            .child(
                Button::new(("again", key.1))
                    .ghost()
                    .xsmall()
                    .icon(icon(IconName::CornerUpLeft, 13., m.muted))
                    .tooltip("Put it back in the field, to say it another way")
                    .accessibility_label("Say it again")
                    .on_click(cx.listener(move |this, _, window, cx| {
                        this.write(&again, window, cx);
                    })),
            )
            .child(self.copier("copy-said", key, text.clone(), m, cx));
        div()
            .group("said")
            .flex()
            .flex_col()
            .items_end()
            .gap(px(6.))
            .when(!shown.is_empty(), |said| {
                said.child(
                    div()
                        .flex()
                        .flex_wrap()
                        .justify_end()
                        .items_center()
                        .gap(px(6.))
                        .children(shown)
                        .when(more > 0, |all| {
                            all.child(small(format!("and {more} more"), m))
                        }),
                )
            })
            .child(
                div()
                    .w_full()
                    .flex()
                    .items_center()
                    .justify_end()
                    .gap(px(4.))
                    .child(acts)
                    .child(
                        div()
                            .max_w(gpui::relative(0.82))
                            .px(px(14.))
                            .py(px(8.))
                            .rounded(px(R_SURFACE + 5.))
                            .bg(m.active)
                            .text_size(px(READING))
                            .line_height(px(22.))
                            .children(comment.map(|from| {
                                div()
                                    .pb(px(2.))
                                    .flex()
                                    .items_center()
                                    .gap(px(6.))
                                    .text_size(px(DETAIL))
                                    .text_color(m.rust)
                                    .child(icon(IconName::CornerDownRight, 13., m.rust))
                                    .child(from)
                            }))
                            .child(text),
                    ),
            )
    }

    /// What the agent answered. While it only thinks, the thought it is on.
    pub(super) fn answer(
        &self,
        key: (u64, usize),
        text: SharedString,
        thinking: Option<SharedString>,
        changes: (usize, usize),
        live: bool,
        m: Margin,
    ) -> Div {
        let (changes, done) = changes;
        div()
            .flex()
            .flex_col()
            .gap(px(6.))
            .text_size(px(READING))
            .line_height(px(22.))
            .children(thinking.map(|thought| {
                div()
                    .pl(px(10.))
                    .border_l_2()
                    .border_color(m.border)
                    .italic()
                    .text_size(px(BODY))
                    .line_height(px(18.))
                    .text_color(m.muted)
                    .child(thought)
            }))
            .when(!text.is_empty(), |answer| {
                answer.child(
                    TextView::markdown(
                        SharedString::from(format!("answer-{}-{}", key.0, key.1)),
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
                        .text_size(px(BODY))
                        .text_color(m.muted)
                        .child(icon(IconName::Shapes, 14., m.rust))
                        .child(says),
                )
            })
    }

    /// The steps the agent took, as one line that says what they came to. It unfolds into the
    /// steps, and a step into what it changed, what it printed, or the thought behind it.
    pub(super) fn work(
        &self,
        key: (u64, usize),
        title: SharedString,
        steps: Vec<Step>,
        live: bool,
        m: Margin,
        cx: &mut Context<Self>,
    ) -> Div {
        let (id, at) = key;
        let open = self.unfolded.contains(&key);
        let failed = steps.iter().any(|step| step.failed);
        let one = (steps.len() == 1).then(|| steps[0].clone());
        let unfolds = steps.len() > 1 || one.as_ref().is_some_and(|step| step.more);
        let (added, removed) = (steps.iter()).fold((0, 0), |sum, step| {
            (sum.0 + step.added, sum.1 + step.removed)
        });
        // The step that runs, or the only one, says what kind of work it is.
        let last = steps.last().map_or(Did::Other, |step| step.did);
        let sign = match (failed, live || one.is_some()) {
            (true, _) => IconName::TriangleAlert,
            (false, true) => sign_of(last),
            (false, false) => IconName::ListChecks,
        };
        let words: AnyElement = match live {
            true => shimmer(title, m, cx),
            false => div().truncate().child(title).into_any_element(),
        };
        let head = div()
            .id(("work", at))
            .flex()
            .items_center()
            .gap(px(7.))
            .text_size(px(BODY))
            .text_color(m.muted)
            .when(unfolds, |head| {
                head.cursor_pointer()
                    .hover(|head| head.text_color(m.ink))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if !this.unfolded.remove(&key) {
                            this.unfolded.insert(key);
                        }
                        this.remeasure(at, cx);
                        cx.notify();
                    }))
            })
            .child(icon(
                sign,
                14.,
                if live || failed { m.rust } else { m.muted },
            ))
            .child(div().min_w_0().child(words))
            .children(tally(added, removed, m))
            .when(unfolds, |head| {
                let name = match open {
                    true => IconName::ChevronUp,
                    false => IconName::ChevronDown,
                };
                head.child(icon(name, 13., m.muted))
            });
        let body = match (open, one) {
            (false, _) => None,
            // The one step there was shows what is behind it at once.
            (true, Some(step)) => self
                .behind(id, &step, m, cx)
                .map(|behind| div().mt(px(6.)).child(behind)),
            (true, None) => {
                let lines = steps.into_iter().map(|step| self.step(key, step, m, cx));
                Some(
                    div()
                        .mt(px(7.))
                        .ml(px(6.))
                        .pl(px(13.))
                        .border_l_1()
                        .border_color(m.border)
                        .flex()
                        .flex_col()
                        .gap(px(5.))
                        .children(lines),
                )
            }
        };
        let body = body.map(|body| {
            let id = SharedString::from(format!("steps-{id}-{at}"));
            arrive(body, id, 0, cx)
        });
        div().child(head).children(body)
    }

    /// One step among several: what it was, what it changed, and behind it the rest.
    fn step(&self, key: (u64, usize), step: Step, m: Margin, cx: &mut Context<Self>) -> Div {
        let (id, at) = key;
        let which = (id, step.entry);
        let open = step.more && self.opened.contains(&which);
        let color = match (step.failed, step.did) {
            (true, _) => m.rust,
            (false, Did::Think) => m.muted,
            (false, _) => m.ink,
        };
        let line = div()
            .id(("step", step.entry))
            .flex()
            .items_center()
            .gap(px(7.))
            .text_size(px(DETAIL))
            .line_height(px(18.))
            .when(step.more, |line| {
                line.cursor_pointer()
                    .hover(|line| line.text_color(m.ink))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if !this.opened.remove(&which) {
                            this.opened.insert(which);
                        }
                        this.remeasure(at, cx);
                        cx.notify();
                    }))
            })
            .child(icon(sign_of(step.did), 13., m.muted))
            .child(
                div()
                    .min_w_0()
                    .truncate()
                    .text_color(color)
                    .when(step.did == Did::Think, |words| words.italic())
                    .child(step.title.clone()),
            )
            .children(tally(step.added, step.removed, m))
            .when(step.more, |line| {
                let name = match open {
                    true => IconName::ChevronUp,
                    false => IconName::ChevronDown,
                };
                line.child(icon(name, 12., m.muted))
            });
        let behind = (open.then(|| self.behind(id, &step, m, cx)).flatten()).map(|behind| {
            let id = SharedString::from(format!("behind-{id}-{}", step.entry));
            arrive(div().pt(px(1.)).pb(px(3.)).child(behind), id, 0, cx)
        });
        div()
            .flex()
            .flex_col()
            .gap(px(4.))
            .child(line)
            .children(behind)
    }

    /// What is behind a step: the change it made to each file, what the command printed, or
    /// the thought in full. Read from the conversation when it is unfolded, not before.
    fn behind(&self, id: u64, step: &Step, m: Margin, cx: &App) -> Option<AnyElement> {
        let talks = self.talks.read(cx);
        let entry = talks.talk_of(id)?.entry(step.entry)?;
        let sheet = || {
            div()
                .rounded(px(R_CONTROL))
                .border_1()
                .border_color(m.border)
                .bg(m.panel)
                .overflow_hidden()
        };
        let left = |count: usize| {
            let says = match count {
                1 => "and 1 more line".to_string(),
                n => format!("and {n} more lines"),
            };
            div()
                .px(px(10.))
                .py(px(4.))
                .text_size(px(CAPTION))
                .text_color(m.muted)
                .child(says)
        };
        let shown = match entry {
            Entry::Agent { thought, .. } => sheet()
                .px(px(12.))
                .py(px(9.))
                .italic()
                .text_size(px(DETAIL))
                .line_height(px(18.))
                .text_color(m.muted)
                .child(thought.replace("**", "").trim().to_string()),
            Entry::Tool(tool) if !tool.diffs.is_empty() => {
                let files = tool
                    .diffs
                    .iter()
                    .take(SHOWN)
                    .enumerate()
                    .map(|(at, change)| {
                        let read =
                            diff::lines(change.old.as_deref().unwrap_or_default(), &change.new);
                        let (read, more) = diff::brief(&read, 2, LINES);
                        let lines = read.into_iter().map(|(sign, line)| {
                            let (mark, tint, color) = match sign {
                                Sign::Added => ("+", Some(m.alive()), m.ink),
                                Sign::Removed => ("\u{2212}", Some(m.gone()), m.ink),
                                Sign::Same => (" ", None, m.muted),
                            };
                            div()
                                .px(px(10.))
                                .flex()
                                .gap(px(8.))
                                .when_some(tint, |line, tint| line.bg(tint.opacity(0.13)))
                                .child(
                                    div()
                                        .w(px(8.))
                                        .flex_none()
                                        .text_color(tint.unwrap_or(m.muted))
                                        .child(mark),
                                )
                                .child(
                                    div()
                                        .flex_1()
                                        .min_w_0()
                                        .truncate()
                                        .text_color(color)
                                        .child(code(line)),
                                )
                        });
                        let lines: Vec<_> = lines.collect();
                        let name = change.path.rsplit('/').next().unwrap_or(&change.path);
                        div()
                            .flex()
                            .flex_col()
                            .when(at > 0, |file| file.border_t_1().border_color(m.border))
                            .child(
                                div()
                                    .px(px(10.))
                                    .py(px(6.))
                                    .flex()
                                    .items_center()
                                    .gap(px(8.))
                                    .border_b_1()
                                    .border_color(m.border)
                                    .text_size(px(CAPTION))
                                    .text_color(m.muted)
                                    .child(
                                        div().flex_1().min_w_0().truncate().child(name.to_string()),
                                    )
                                    .when(change.old.is_none(), |head| head.child("new file"))
                                    .children(tally(change.new_lines, change.old_lines, m)),
                            )
                            .child(div().py(px(4.)).flex().flex_col().children(lines))
                            .when(more > 0 || change.truncated, |file| {
                                file.child(left(more.max(1)))
                            })
                    });
                let files: Vec<_> = files.collect();
                sheet()
                    .font_family(MONO)
                    .text_size(px(CAPTION))
                    .line_height(px(17.))
                    .children(files)
            }
            Entry::Tool(tool) => {
                let printed: Vec<&str> = tool.output.trim_end().lines().collect();
                let more = printed.len().saturating_sub(LINES);
                let lines = (printed.into_iter().take(LINES))
                    .map(|line| div().truncate().child(code(line)));
                let lines: Vec<_> = lines.collect();
                sheet()
                    .font_family(MONO)
                    .text_size(px(CAPTION))
                    .line_height(px(17.))
                    .text_color(m.ink)
                    .child(
                        div()
                            .px(px(10.))
                            .py(px(7.))
                            .flex()
                            .flex_col()
                            .children(lines),
                    )
                    .when(more > 0, |printed| printed.child(left(more)))
            }
            _ => return None,
        };
        Some(shown.into_any_element())
    }

    /// The agent's plan where it was made: each item with how far it is.
    pub(super) fn planned(&self, plan: Plan, m: Margin) -> Div {
        let (done, _) = progress(&plan);
        div()
            .flex()
            .flex_col()
            .gap(px(7.))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(7.))
                    .text_size(px(DETAIL))
                    .text_color(m.muted)
                    .child(icon(IconName::ListChecks, 14., m.muted))
                    .child(format!("Plan, {done} of {} done", plan.len())),
            )
            .child(div().pl(px(2.)).child(items(&plan, m)))
    }

    /// A word of the app's own between what was said: quiet, with a line at each side.
    pub(super) fn notice(&self, says: SharedString, m: Margin) -> Div {
        let line = || div().flex_1().h(px(1.)).bg(m.border);
        div()
            .py(px(2.))
            .flex()
            .items_center()
            .gap(px(12.))
            .child(line())
            .child(small(says, m).flex_none().max_w(gpui::relative(0.8)))
            .child(line())
    }

    /// How a turn ended: who answered and with what, how long it took and what it used, and
    /// the way to copy what it said.
    pub(super) fn ended(
        &self,
        key: (u64, usize),
        end: (
            SharedString,
            Option<SharedString>,
            SharedString,
            Option<u64>,
        ),
        m: Margin,
        cx: &mut Context<Self>,
    ) -> Div {
        let (agent, model, time, used) = end;
        let talks = self.talks.read(cx);
        // What the turn said, from the message before it down to here.
        let said: Vec<String> = (talks.talk_of(key.0))
            .map(|talk| {
                let turn = talk.rows[..key.1.min(talk.rows.len())].iter().rev();
                let mut said: Vec<String> = turn
                    .take_while(|row| !matches!(row, Row::Person { .. } | Row::End { .. }))
                    .filter_map(|row| match row {
                        Row::Agent { text, .. } if !text.is_empty() => Some(text.to_string()),
                        _ => None,
                    })
                    .collect();
                said.reverse();
                said
            })
            .unwrap_or_default();
        let model = model.and_then(|model| self.model_name(&model, cx));
        let parts = [Some(agent.to_string()), model, Some(time.to_string())];
        let mut says: Vec<String> = parts.into_iter().flatten().collect();
        says.extend(used.filter(|used| *used > 0).map(tokens));
        div()
            .flex()
            .items_center()
            .gap(px(6.))
            .when(!said.is_empty(), |end| {
                let text = SharedString::from(said.join("\n\n"));
                end.child(
                    div()
                        .ml(px(-5.))
                        .child(self.copier("copy-answer", key, text, m, cx)),
                )
            })
            .child(
                div()
                    .text_size(px(CAPTION))
                    .text_color(m.muted)
                    .child(says.join(" \u{00b7} ")),
            )
    }

    /// The model as its agent calls it. One that only says "the usual one" is left out.
    fn model_name(&self, model: &str, cx: &App) -> Option<String> {
        let offers = &self.catalog.read(cx).offers;
        let named = (offers.values())
            .flat_map(|offer| offer.models.iter())
            .find(|offered| offered.id == model)
            .map(|offered| offered.name.clone());
        named.filter(|name| !name.to_lowercase().starts_with("default"))
    }

    /// What the agent does this moment, above the field: a light passes over the words while
    /// it lasts, with how long the turn has taken and the key that stops it.
    pub(super) fn status(
        &self,
        says: SharedString,
        long: Duration,
        m: Margin,
        cx: &mut Context<Self>,
    ) -> Div {
        // The time shows once a turn is long enough to wonder about.
        let long = match long.as_secs() {
            0..=3 => None,
            short @ 4..=59 => Some(format!("{short} s")),
            long => Some(format!("{} min {} s", long / 60, long % 60)),
        };
        div()
            .flex()
            .items_center()
            .gap(px(8.))
            .text_size(px(BODY))
            .text_color(m.muted)
            .child(breath(m, cx))
            .child(div().min_w_0().child(shimmer(says, m, cx)))
            .children(long.map(|long| div().flex_none().child(long)))
            .child(div().flex_1())
            .child(
                div()
                    .flex_none()
                    .text_size(px(CAPTION))
                    .child("\u{2318}. stops it"),
            )
    }

    /// How far the plan of the turn is, above the field, for when the plan itself has gone
    /// out of view: the item being done, how many are, and a mark for each.
    pub(super) fn plan_strip(&self, plan: Plan, m: Margin, cx: &App) -> Div {
        let (done, running) = progress(&plan);
        let now = running.unwrap_or_else(|| match done == plan.len() {
            true => "All done".into(),
            false => "Planning".into(),
        });
        let marks = plan.iter().enumerate().map(|(at, (_, state))| {
            let color = match state {
                PlanState::Done => m.alive(),
                PlanState::Running => m.rust,
                _ => m.border,
            };
            // Each mark shows anew when its item goes on, so the eye catches the step.
            let turn = SharedString::from(format!("plan-mark-{at}-{state:?}"));
            appear(div().h(px(3.)).flex_1().rounded_full().bg(color), turn, cx)
        });
        let marks: Vec<_> = marks.collect();
        div()
            .px(px(6.))
            .flex()
            .flex_col()
            .gap(px(7.))
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .text_size(px(DETAIL))
                    .child(icon(IconName::ListChecks, 13., m.muted))
                    .child(div().flex_1().min_w_0().truncate().child(now))
                    .child(
                        div()
                            .flex_none()
                            .text_size(px(CAPTION))
                            .text_color(m.muted)
                            .child(format!("{done} of {}", plan.len())),
                    ),
            )
            .child(div().flex().gap(px(3.)).children(marks))
    }

    /// How full the agent's context is, beside the button that sends: a small bar, and the
    /// figures when the mouse is on it.
    pub(super) fn meter(&self, used: u64, size: u64, m: Margin) -> impl IntoElement + use<> {
        let share = (used as f32 / size as f32).clamp(0., 1.);
        let says = format!(
            "The agent's context is {}% full: {} of {}",
            (share * 100.).round(),
            tokens(used),
            tokens(size)
        );
        let color = match share {
            full if full >= 0.85 => m.rust,
            _ => m.field_border,
        };
        div()
            .id("context")
            .h(px(28.))
            .px(px(6.))
            .flex()
            .flex_none()
            .items_center()
            .gap(px(6.))
            .text_size(px(CAPTION))
            .text_color(m.muted)
            .tooltip(move |window, cx| {
                gpui_component::tooltip::Tooltip::new(says.clone()).build(window, cx)
            })
            .child(
                div()
                    .w(px(26.))
                    .h(px(4.))
                    .rounded_full()
                    .bg(m.active)
                    .child(
                        div()
                            .h_full()
                            .w(gpui::relative(share.max(0.04)))
                            .rounded_full()
                            .bg(color),
                    ),
            )
            .child(format!("{}%", (share * 100.).round()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_read_short() {
        assert_eq!(tokens(840), "840 tokens");
        assert_eq!(tokens(12_430), "12.4k tokens");
        assert_eq!(tokens(184_000), "184k tokens");
        assert_eq!(tokens(1_250_000), "1.2M tokens");
    }

    #[test]
    fn a_plan_says_how_far_it_is() {
        let plan: Plan = vec![
            ("Write both".into(), PlanState::Done),
            ("Lay them out".into(), PlanState::Running),
            ("Compare".into(), PlanState::Pending),
        ];
        let (done, running) = progress(&plan);
        assert_eq!((done, running.as_deref()), (1, Some("Lay them out")));
    }
}
