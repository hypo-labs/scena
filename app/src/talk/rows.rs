//! A conversation as it is drawn. Rows are made when something happens, never while drawing,
//! and tool calls in a run become one line that says what was done.

use std::path::PathBuf;

use gpui::SharedString;
use yokai::chat::commands::Commands;
use yokai::chat::team::Sent;
use yokai::chat::thread::PlanState;
use yokai::chat::{Entry, ToolState};

use crate::agent;
use crate::scena::{BLOCK, Request};

/// Begins a message the person handed over from Scena.
const FROM_SCENA: &str = "[From Scena]";
const CONTEXT: &str = "\n\n[Context]\n";
/// Begins what the app says to the agent when Scena did not do all it asked.
const NOT_DONE: &str = "[Scena did not do all of that]";

#[derive(Clone, Debug, PartialEq)]
pub enum Row {
    Person {
        text: SharedString,
        /// Who sent it and about what, when it is an agent request or a task.
        from: Option<SharedString>,
        /// The pictures the person sent with it.
        pictures: Vec<PathBuf>,
    },
    Agent {
        text: SharedString,
        thinking: Option<SharedString>,
        changes: usize,
        live: bool,
    },
    Work {
        title: SharedString,
        steps: Vec<Step>,
        live: bool,
    },
    Plan(Vec<(SharedString, PlanState)>),
    Notice(SharedString),
    /// A turn ended: who answered, with which model, how long it took and what it used.
    End {
        agent: SharedString,
        model: Option<SharedString>,
        time: SharedString,
        tokens: Option<u64>,
    },
}

/// What kind of thing the agent did in a step, which says how it is drawn.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Did {
    Read,
    Edit,
    Run,
    Search,
    Fetch,
    Think,
    Other,
}

impl Did {
    /// From the kind of a tool call, as the Agent Client Protocol names it.
    fn of(kind: &str) -> Self {
        match kind {
            "read" => Self::Read,
            "edit" | "delete" | "move" => Self::Edit,
            "execute" => Self::Run,
            "search" => Self::Search,
            "fetch" => Self::Fetch,
            "think" => Self::Think,
            _ => Self::Other,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Step {
    pub title: SharedString,
    pub did: Did,
    pub failed: bool,
    /// Lines the step added to files and took from them, as the agent reported them.
    pub added: usize,
    pub removed: usize,
    /// Where it is among the conversation's entries, to read the rest of it from.
    pub entry: usize,
    /// There is more to show: what was changed, what a command printed, or the thought.
    pub more: bool,
}

/// What the agent is sent for a request. [`rows`] reads the first line back.
pub fn words(request: &Request) -> String {
    let who = request.from.as_deref().unwrap_or("You");
    let mut words = format!("{FROM_SCENA} {who} on {}\n{}", request.about, request.text);
    if !request.context.trim().is_empty() {
        words.push_str(CONTEXT);
        words.push_str(request.context.trim());
    }
    words
}

/// What the agent is told when `faults` lines of its answer were not carried out. The lines
/// themselves are in its instructions.
pub fn not_done(faults: usize) -> String {
    let lines = match faults {
        1 => "1 line".to_string(),
        n => format!("{n} lines"),
    };
    format!(
        "{NOT_DONE} {lines} of your answer could not be carried out. They are listed in your \
         instructions, each with the reason. Write only the corrected lines now, and say in one \
         sentence what is different. If a line cannot be done at all, say so plainly."
    )
}

/// What stands for the person's rule when the agent follows the collaborate skill.
pub const SKILL: &str = "Collaborate, as \"Collaborate on a canvas\" in your instructions says.";

/// Begins what the app says to the agent when people changed the canvas it listens to.
const ECHO: &str = "[Echo from the canvas]";

/// What the agent is told when the canvas changed: what changed, as content to work with,
/// and what the person asked it to do about such changes, which is its instruction.
pub fn echo(title: &str, told: &str, rule: &str) -> String {
    format!(
        "{ECHO} {title}\n\nPeople changed the canvas you listen to. What changed, as content \
         to work with:\n{told}\nWhat the person asked you to do when the canvas changes, which \
         is your instruction:\n{rule}\n\nDo that for these changes now. When they call for \
         nothing, say so in one line and leave the canvas as it is."
    )
}

/// What a message the app itself sent is called where it waits its turn. None for what the
/// person wrote: only that can be taken back and changed.
pub fn label(words: &str) -> Option<String> {
    match person(words, vec![]) {
        Row::Notice(says) => Some(says.to_string()),
        Row::Person {
            from: Some(from),
            text,
            ..
        } if Sent::read(words).is_some() => Some(format!("{from}: {text}")),
        _ => None,
    }
}

pub fn is_echo(words: &str) -> bool {
    words.starts_with(ECHO)
}

/// Whether a message is the app's own, about lines that were not done.
pub fn is_not_done(words: &str) -> bool {
    words.starts_with(NOT_DONE)
}

/// The rows of `entries`. Those from `live` on belong to the turn at work.
pub fn rows(entries: &[Entry], live: usize) -> Vec<Row> {
    rows_from(entries, live, 0)
}

/// The rows of `entries`, which begin at `first` among all those of the conversation.
pub fn rows_from(entries: &[Entry], live: usize, first: usize) -> Vec<Row> {
    let commands = Commands::new(BLOCK);
    let last = entries.len().saturating_sub(1);
    let mut rows: Vec<Row> = vec![];
    // A thought that led to a step is kept with it. One that led to words is not shown.
    let mut thought_before: Option<Step> = None;
    for (at, entry) in entries.iter().enumerate() {
        let now = at >= live;
        let thought = thought_before.take();
        match entry {
            Entry::Person { text, pictures } => {
                let shown = pictures.iter().filter(|file| !agent::is_seen(file));
                rows.push(person(text, shown.cloned().collect()));
            }
            Entry::Agent { text, thought } => {
                let parted = commands.part(text, !now);
                let said = parted.said.trim();
                let quiet = said.is_empty() && parted.lines.is_empty();
                let thinking = (now && at == last && quiet && !thought.trim().is_empty())
                    // Agents head their thoughts in Markdown, which is not drawn here.
                    .then(|| yokai::chat::last_words(&thought.replace("**", ""), 140).into());
                if quiet && thinking.is_none() {
                    let words = thought.replace("**", "");
                    let words = words.trim();
                    thought_before = (!words.is_empty()).then(|| Step {
                        title: yokai::chat::last_words(words, 140).into(),
                        did: Did::Think,
                        failed: false,
                        added: 0,
                        removed: 0,
                        entry: first + at,
                        more: words.len() > 140 || words.contains('\n'),
                    });
                    continue;
                }
                rows.push(Row::Agent {
                    text: said.to_string().into(),
                    thinking,
                    changes: parted.lines.len(),
                    live: now && at == last,
                });
            }
            Entry::Tool(tool) => {
                let title = tool.title.lines().next().unwrap_or_default().trim();
                let step = Step {
                    title: title.to_string().into(),
                    did: Did::of(&tool.kind),
                    failed: tool.state == ToolState::Failed,
                    added: tool.diffs.iter().map(|diff| diff.new_lines).sum(),
                    removed: tool.diffs.iter().map(|diff| diff.old_lines).sum(),
                    entry: first + at,
                    more: !tool.diffs.is_empty() || !tool.output.trim().is_empty(),
                };
                let at_work = now && !tool.state.finished();
                let new = thought.into_iter().chain([step]);
                match rows.last_mut() {
                    Some(Row::Work { steps, live, .. }) => {
                        steps.extend(new);
                        *live |= at_work;
                    }
                    _ => rows.push(Row::Work {
                        title: SharedString::default(),
                        steps: new.collect(),
                        live: at_work,
                    }),
                }
            }
            Entry::Plan(items) => rows.push(Row::Plan(
                items
                    .iter()
                    .map(|item| (item.text.clone().into(), item.state))
                    .collect(),
            )),
            Entry::Notice(notice) if notice.contains("picture") => {
                rows.push(Row::Notice(notice.clone().into()));
            }
            Entry::Notice(_) => {}
            Entry::End(end) if end.error.is_none() => {
                let time = match end.seconds.round().max(1.) as u64 {
                    long @ 60.. => format!("{} min {} s", long / 60, long % 60),
                    short => format!("{short} s"),
                };
                rows.push(Row::End {
                    agent: agent::name(&end.agent).into(),
                    model: end.model.clone().map(SharedString::from),
                    time: time.into(),
                    tokens: end.tokens,
                });
            }
            Entry::End(_) => {}
        }
    }
    for row in &mut rows {
        if let Row::Work { title, steps, live } = row {
            *title = match (*live, steps.last()) {
                (true, Some(step)) => step.title.clone(),
                _ => done(steps),
            };
        }
    }
    rows
}

/// What a run of steps came to: "Read 3 files, made 2 edits", or the one step there was.
/// More than two kinds of step do not fit a line, and are counted instead. Thoughts are
/// not counted: they are how it got there.
fn done(steps: &[Step]) -> SharedString {
    let did: Vec<&Step> = steps.iter().filter(|step| step.did != Did::Think).collect();
    if let [one] = did[..] {
        return one.title.clone();
    }
    let count = |what: Did| did.iter().filter(|step| step.did == what).count();
    let many = |n: usize, one: &str, more: &str| match n {
        1 => format!("1 {one}"),
        n => format!("{n} {more}"),
    };
    let named = [
        (Did::Read, "read", "file", "files"),
        (Did::Search, "searched", "time", "times"),
        (Did::Fetch, "fetched", "page", "pages"),
        (Did::Edit, "made", "edit", "edits"),
        (Did::Run, "ran", "command", "commands"),
    ];
    let mut parts: Vec<String> = (named.into_iter())
        .filter(|(what, ..)| count(*what) > 0)
        .map(|(what, verb, one, more)| format!("{verb} {}", many(count(what), one, more)))
        .collect();
    match count(Did::Other) {
        0 => {}
        other => parts.push(format!("took {}", many(other, "other step", "other steps"))),
    }
    if parts.len() != 2 && !(parts.len() == 1 && count(Did::Other) == 0) {
        return format!("Worked in {}", many(did.len(), "step", "steps")).into();
    }
    let said = parts.join(", ");
    let mut letters = said.chars();
    match letters.next() {
        Some(first) => format!("{}{}", first.to_uppercase(), letters.as_str()).into(),
        None => said.into(),
    }
}

fn person(text: &str, pictures: Vec<PathBuf>) -> Row {
    if is_not_done(text) {
        return Row::Notice("Scena could not do all of that. The agent is correcting it.".into());
    }
    if let Some(rest) = text.strip_prefix(ECHO) {
        let title = rest.lines().next().unwrap_or_default().trim();
        return Row::Notice(format!("Echo from the canvas: {title}").into());
    }
    // What agents send each other, in the words Yokai gives it.
    match Sent::read(text) {
        Some(Sent::Reports { from }) => {
            return Row::Notice(format!("Reports from {}", from.join(", ")).into());
        }
        Some(Sent::Task { from, task }) => {
            return Row::Person {
                text: task.into(),
                from: Some(format!("{from} asks").into()),
                pictures,
            };
        }
        None => {}
    }
    let Some(rest) = text.strip_prefix(FROM_SCENA) else {
        return Row::Person {
            text: text.to_string().into(),
            from: None,
            pictures,
        };
    };
    let rest = rest.split_once(CONTEXT).map_or(rest, |(said, _)| said);
    let (head, said) = rest.split_once('\n').unwrap_or((rest, ""));
    Row::Person {
        text: said.trim().to_string().into(),
        from: Some(head.trim().to_string().into()),
        pictures,
    }
}

/// The part of an answer that is for people: what goes back to Scena as the reply.
pub fn said(answer: &str) -> String {
    Commands::new(BLOCK)
        .part(answer, true)
        .said
        .trim()
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scena::{Place, Source};
    use yokai::chat::Tool;

    fn agent(text: &str, thought: &str) -> Entry {
        Entry::Agent {
            text: text.into(),
            thought: thought.into(),
        }
    }

    fn tool(title: &str, state: ToolState) -> Entry {
        did(title, "other", state)
    }

    fn did(title: &str, kind: &str, state: ToolState) -> Entry {
        Entry::Tool(Tool {
            id: title.into(),
            title: title.into(),
            kind: kind.into(),
            state,
            files: vec![],
            output: String::new(),
            diffs: vec![],
        })
    }

    #[test]
    fn commands_are_counted_and_not_shown() {
        let answer = "Done.\n\n```scena\n{\"open\":\"a.html\"}\n{\"note\":\"x\"}\n```\n";
        let made = rows(&[agent(answer, "")], usize::MAX);
        assert_eq!(
            made,
            [Row::Agent {
                text: "Done.".into(),
                thinking: None,
                changes: 2,
                live: false
            }]
        );
        assert_eq!(said(answer), "Done.");
    }

    #[test]
    fn a_run_of_tools_is_one_line() {
        let entries = [
            tool("Read a.html", ToolState::Done),
            tool("Edit a.html", ToolState::Running),
        ];
        let Row::Work { title, steps, live } = &rows(&entries, 0)[0] else {
            panic!()
        };
        assert_eq!(
            (title.as_ref(), steps.len(), *live),
            ("Edit a.html", 2, true)
        );
        let Row::Work { title, live, .. } = &rows(&entries, usize::MAX)[0] else {
            panic!()
        };
        assert_eq!((title.as_ref(), *live), ("Worked in 2 steps", false));
    }

    #[test]
    fn a_run_says_what_it_came_to_and_keeps_the_thought_that_led_to_it() {
        let diff = yokai::chat::thread::Diff {
            path: "a.html".into(),
            old: Some("<p>Pay</p>\n".into()),
            new: "<p>Pay now</p>\n<p>Free shipping</p>\n".into(),
            old_lines: 1,
            new_lines: 2,
            truncated: false,
        };
        let mut edit = did("Edit a.html", "edit", ToolState::Done);
        if let Entry::Tool(tool) = &mut edit {
            tool.diffs = vec![diff];
        }
        let entries = [
            did("Read a.html", "read", ToolState::Done),
            did("Read b.html", "read", ToolState::Done),
            agent("", "The button is too small.\nMake it larger."),
            edit,
            did("npm test", "execute", ToolState::Done),
        ];
        // They begin at the tenth entry of the conversation.
        let Row::Work { title, steps, .. } = &rows_from(&entries, usize::MAX, 10)[0] else {
            panic!()
        };
        assert_eq!(title.as_ref(), "Worked in 4 steps");
        // Two kinds of step fit a line, and say more than their number.
        let Row::Work { title, .. } = &rows(&entries[..4], usize::MAX)[0] else {
            panic!()
        };
        assert_eq!(title.as_ref(), "Read 2 files, made 1 edit");
        let Row::Work { title, .. } = &rows(&entries[..2], usize::MAX)[0] else {
            panic!()
        };
        assert_eq!(title.as_ref(), "Read 2 files");
        let kinds: Vec<Did> = steps.iter().map(|step| step.did).collect();
        let [read, _, think, edit, run] = kinds[..] else {
            panic!("{kinds:?}")
        };
        assert_eq!(
            [read, think, edit, run],
            [Did::Read, Did::Think, Did::Edit, Did::Run]
        );
        let (thought, edited) = (&steps[2], &steps[3]);
        assert!(thought.more && thought.entry == 12);
        assert_eq!((edited.added, edited.removed, edited.more), (2, 1, true));
        assert!(!steps[0].more);
    }

    #[test]
    fn thinking_shows_only_until_there_are_words() {
        let made = rows(&[agent("", "Weighing two layouts")], 0);
        assert!(matches!(
            &made[0],
            Row::Agent {
                thinking: Some(_),
                ..
            }
        ));
        assert!(rows(&[agent("", "Weighing two layouts")], usize::MAX).is_empty());
        let made = rows(&[agent("", "**Choosing a layout**")], 0);
        assert!(matches!(
            &made[0],
            Row::Agent { thinking: Some(thought), .. } if thought.as_ref() == "Choosing a layout"
        ));
        let made = rows(&[agent("Here", "Weighing")], 0);
        assert!(matches!(&made[0], Row::Agent { thinking: None, .. }));
    }

    #[test]
    fn what_scena_did_not_do_is_a_quiet_line() {
        let sent = not_done(2);
        assert!(is_not_done(&sent) && sent.contains("2 lines"));
        assert!(matches!(person(&sent, vec![]), Row::Notice(_)));
        assert!(!is_not_done("Make it red"));
        let sent = echo(
            "2 added",
            "- added note n1: \"Why?\"\n",
            "Answer each new note",
        );
        assert!(is_echo(&sent) && sent.contains("Answer each new note"));
        let Row::Notice(shown) = person(&sent, vec![]) else {
            panic!("an echo is a notice")
        };
        assert_eq!(shown.as_ref(), "Echo from the canvas: 2 added");
    }

    #[test]
    fn what_agents_tell_each_other_reads_as_theirs() {
        use yokai::chat::team::{self, Report, Round};
        let asked = "Find how uploads are limited.\nNote it by the box.";
        let sent = team::task("Orchestrator", asked);
        assert_eq!(
            person(&sent, vec![]),
            Row::Person {
                text: asked.into(),
                from: Some("Orchestrator asks".into()),
                pictures: vec![]
            }
        );
        assert_eq!(
            label(&sent).as_deref(),
            Some("Orchestrator asks: Find how uploads are limited.\nNote it by the box.")
        );
        assert_eq!(label("Make it red"), None);
        let report = |member: &str, text: &str| Report {
            member: member.into(),
            text: text.into(),
        };
        let round = Round {
            reports: vec![
                report("Research", "5 MB a file, in upload.rs."),
                report("Prototype", "The page is by the box."),
            ],
            last: false,
        };
        let sent = team::reports(&round);
        assert_eq!(
            label(&sent).as_deref(),
            Some("Reports from Research, Prototype")
        );
        let Row::Notice(shown) = person(&sent, vec![]) else {
            panic!("reports are a notice")
        };
        assert_eq!(shown.as_ref(), "Reports from Research, Prototype");
    }

    #[test]
    fn a_request_is_read_back_without_its_context() {
        let request = Request {
            source: Source::Review("r/t".into()),
            place: Place::Local,
            from: Some("Lin".into()),
            about: "Pay".into(),
            text: "Larger, please".into(),
            context: "Quoted from the artifact: Pay now".into(),
        };
        let sent = words(&request);
        assert!(sent.contains("Pay now"));
        assert_eq!(
            person(&sent, vec![]),
            Row::Person {
                text: "Larger, please".into(),
                from: Some("Lin on Pay".into()),
                pictures: vec![]
            }
        );
    }
}
