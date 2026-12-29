//! Draws the window on the GPU without showing one. `SCENA_PAINT=<folder> cargo test paint`
//! leaves each state as a PNG, light and dark, to look at after a visual change.

use std::cell::RefCell;
use std::path::Path;
use std::rc::Rc;
use std::sync::Arc;

use gpui::{
    AnyWindowHandle, AppContext as _, Context, Entity, HeadlessAppContext, Window, px, size,
};
use gpui_component::Root;
use uuid::Uuid;
use yokai::chat::diagnose::{Cause, Diagnosis, Remedy};
use yokai::chat::thread::{Outcome, PlanItem, PlanState, TurnEnd};
use yokai::chat::{Entry, Tool, ToolState};

use super::preferences::Tab;
use super::{Assets, Over, Shell, bind};
use crate::library::State;
use crate::page::Selected;
use crate::scena::{Act, Item, Kind, Place, Request, Source, Subject};
use crate::settings::{Persona, Shared, is_base};
use crate::talk::{Message, Row, Shelf};
use crate::theme::{self, Appearance, Typeface};

/// The size of text is one for the whole app, so windows are drawn one test at a time.
static ONE_WINDOW: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn alone() -> std::sync::MutexGuard<'static, ()> {
    ONE_WINDOW
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn subject(kind: Kind, n: u128) -> Subject {
    Subject {
        place: Place::Local,
        kind,
        id: Uuid::from_u128(n),
    }
}

fn item(kind: Kind, n: u128, title: &str, open_threads: u64) -> Item {
    let updated = "2026-12-22T20:53:47.765Z".into();
    Item {
        subject: subject(kind, n),
        title: title.into(),
        updated,
        open_threads,
    }
}

fn tool(title: &str, state: ToolState) -> Entry {
    Entry::Tool(Tool {
        id: title.into(),
        title: title.into(),
        kind: "edit".into(),
        state,
        files: vec![],
        output: String::new(),
        diffs: vec![],
    })
}

fn person(text: &str) -> Entry {
    Entry::Person {
        text: text.into(),
        pictures: vec![],
    }
}

fn agent(text: &str) -> Entry {
    Entry::Agent {
        text: text.into(),
        thought: String::new(),
    }
}

fn conversation() -> Vec<Entry> {
    vec![
        person("Compare a one-page checkout with a three-step one, side by side"),
        Entry::Plan(vec![
            PlanItem {
                text: "Write both versions".into(),
                state: PlanState::Done,
            },
            PlanItem {
                text: "Lay them out on a canvas".into(),
                state: PlanState::Running,
            },
        ]),
        tool("Write checkout-one-page.html", ToolState::Done),
        tool("Write checkout-steps.html", ToolState::Done),
        agent(
            "Both use the same cart, so only the flow differs.\n\n- **One page** shows the total \
             the whole time\n- **Three steps** asks for less at once\n\nI left the `express` \
             button out of both. Do you want it in?\n\n```scena\n{\"canvas\":\"Checkout\"}\n\
             {\"place\":\"checkout-one-page.html\",\"x\":0,\"y\":0}\n```\n",
        ),
        Entry::End(TurnEnd {
            outcome: Outcome::Answered,
            agent: "claude".into(),
            model: Some("opus".into()),
            tokens: Some(12_430),
            cost_usd: None,
            seconds: 74.,
            error: None,
            artifacts: vec![],
        }),
        person("[From Scena] Lin on Pay button\nThis is easy to miss on a phone"),
        tool("Edit checkout-one-page.html", ToolState::Running),
    ]
}

fn did(title: &str, kind: &str, state: ToolState) -> Tool {
    Tool {
        id: title.into(),
        title: title.into(),
        kind: kind.into(),
        state,
        files: vec![],
        output: String::new(),
        diffs: vec![],
    }
}

fn plan(items: &[(&str, PlanState)]) -> Entry {
    let items = items.iter().map(|(text, state)| PlanItem {
        text: text.to_string(),
        state: *state,
    });
    Entry::Plan(items.collect())
}

/// A turn with every kind of step, and a second one that runs: what was read and searched,
/// the thought that led to an edit, the edit with what it changed, and a command with what
/// it printed.
fn steps() -> Vec<Entry> {
    let old = "<button class=\"pay\">Pay</button>\n<p class=\"total\">Total</p>\n";
    let new = "<button class=\"pay wide\">Pay now</button>\n<p class=\"total\">Total</p>\n\
               <p class=\"note\">Free shipping over 50</p>\n";
    let edit = Tool {
        diffs: vec![yokai::chat::thread::Diff {
            path: "/Users/ada/Scena/checkout-one-page.html".into(),
            old: Some(old.into()),
            new: new.into(),
            old_lines: 2,
            new_lines: 3,
            truncated: false,
        }],
        ..did("Edit checkout-one-page.html", "edit", ToolState::Done)
    };
    let test = Tool {
        output: "> checkout@1.0.0 test\n> vitest run\n\n ✓ pay button is 44 px tall\n ✓ total \
                 stays in view\n\n Test Files  1 passed (1)\n      Tests  2 passed (2)\n"
            .into(),
        ..did("npm test", "execute", ToolState::Done)
    };
    vec![
        person("Make the pay button easier to hit on a phone"),
        plan(&[
            ("Read the page", PlanState::Done),
            ("Make the button larger", PlanState::Done),
            ("Check it still passes", PlanState::Done),
        ]),
        Entry::Tool(did("Read checkout-one-page.html", "read", ToolState::Done)),
        Entry::Tool(did("Search for .pay", "search", ToolState::Done)),
        Entry::Agent {
            text: String::new(),
            thought: "The button is 32 px tall. On a phone 44 is the least that is easy to \
                      hit.\nMake it as wide as the column under 480 px."
                .into(),
        },
        Entry::Tool(edit),
        Entry::Tool(test),
        agent(
            "The button is now **44 px** tall and as wide as the column on a phone. I also \
             said what shipping costs under the total.",
        ),
        Entry::End(TurnEnd {
            outcome: Outcome::Answered,
            agent: "claude".into(),
            model: Some("opus".into()),
            tokens: Some(48_210),
            cost_usd: None,
            seconds: 38.,
            error: None,
            artifacts: vec![],
        }),
        person("Now the same for the one in three steps"),
        plan(&[
            ("Read the three pages", PlanState::Done),
            ("Make each button larger", PlanState::Running),
            ("Check they still pass", PlanState::Pending),
        ]),
        Entry::Tool(did("Read checkout-steps.html", "read", ToolState::Done)),
        Entry::Tool(did("Edit checkout-steps.html", "edit", ToolState::Running)),
    ]
}

fn request(from: Option<&str>, text: &str) -> Request {
    Request {
        source: Source::Review(text.into()),
        place: Place::Local,
        from: from.map(Into::into),
        about: "Order summary".into(),
        text: text.into(),
        context: String::new(),
    }
}

/// The app's window, drawn and not shown, with its data in `folder`.
fn open(folder: &Path) -> (HeadlessAppContext, AnyWindowHandle, Entity<Shell>) {
    open_sized(folder, 1280., 820.)
}

fn open_sized(
    folder: &Path,
    wide: f32,
    tall: f32,
) -> (HeadlessAppContext, AnyWindowHandle, Entity<Shell>) {
    let shelf = Shelf::open(folder).unwrap();
    let mut cx = HeadlessAppContext::with_platform(
        Arc::new(gpui_platform_apple::AppleTextSystem::new()),
        Arc::new(Assets),
        gpui_platform::current_headless_renderer,
    );
    cx.update(|cx| {
        gpui_component::init(cx);
        theme::load_fonts(cx).unwrap();
        theme::dress(false, false, false, cx);
        bind(cx);
    });
    let made: Rc<RefCell<Option<Entity<Shell>>>> = Rc::default();
    let (keep, data) = (made.clone(), folder.to_path_buf());
    let window = cx
        .open_window(size(px(wide), px(tall)), move |window, cx| {
            let shell = cx.new(|cx| Shell::new(data, shelf, window, cx));
            *keep.borrow_mut() = Some(shell.clone());
            cx.new(|cx| Root::new(shell, window, cx))
        })
        .unwrap()
        .into();
    let shell = made.borrow_mut().take().unwrap();
    cx.run_until_parked();
    (cx, window, shell)
}

/// Conversations stay alive together. Going from one to another, starting a new one or
/// opening another canvas leaves each of them present on its canvas as the same agent, and
/// one of them at a time is told what people change.
#[test]
fn conversations_stay_on_their_canvas_when_another_comes_in_front() {
    let _alone = alone();
    let kept = tempfile::tempdir().unwrap();
    let (mut cx, window, shell) = open(kept.path());
    cx.update_window(window, |_, _, cx| {
        let talks = shell.read(cx).talks.clone();
        let settings = shell.read(cx).settings.clone();
        let (canvas, other) = (subject(Kind::Canvas, 1), subject(Kind::Canvas, 2));
        let made = |title: &str, cx: &mut gpui::App| {
            talks.update(cx, |talks, cx| {
                talks.begin(Some(canvas.clone()), cx);
                talks.stage(title, conversation(), None, cx);
                talks.front.unwrap()
            })
        };
        let (first, second) = (made("Draw the architecture", cx), made("Prototype it", cx));
        let seats = |cx: &mut gpui::App| talks.update(cx, |talks, cx| talks.seats(cx));
        let at = |seats: &[(Option<u64>, Subject, String, bool)], id: Option<u64>| {
            let found = seats.iter().find(|(of, ..)| *of == id);
            found.map(|(_, canvas, session, echoes)| (canvas.clone(), session.clone(), *echoes))
        };

        // Both are there, the second in front. The one in front hears the echoes.
        let before = seats(cx);
        assert_eq!(before.len(), 2, "{before:?}");
        let (one, two) = (
            at(&before, Some(first)).unwrap(),
            at(&before, Some(second)).unwrap(),
        );
        assert_eq!(
            (&one.0, &two.0, one.2, two.2),
            (&canvas, &canvas, false, true)
        );
        assert_ne!(one.1, two.1, "each is an agent of its own");

        // The first comes in front: both stay, each under the session it had.
        talks.update(cx, |talks, cx| talks.show(first, cx));
        let after = seats(cx);
        assert_eq!(after.len(), 2);
        assert_eq!(at(&after, Some(first)).unwrap().1, one.1);
        assert_eq!(at(&after, Some(second)).unwrap().1, two.1);
        assert!(at(&after, Some(first)).unwrap().2 && !at(&after, Some(second)).unwrap().2);

        // The second is named to answer the echoes: it does, from behind.
        settings.update(cx, |settings, _| {
            settings.echo_as(&canvas, "", true, true);
            settings.echo_to(&canvas, Some(second));
        });
        let named = seats(cx);
        assert!(!at(&named, Some(first)).unwrap().2 && at(&named, Some(second)).unwrap().2);

        // A new conversation on the same canvas joins them, and takes nobody's place.
        talks.update(cx, |talks, cx| talks.begin(Some(canvas.clone()), cx));
        let with_new = seats(cx);
        assert_eq!(with_new.len(), 3);
        assert_eq!(at(&with_new, None).unwrap().0, canvas);
        assert_eq!(at(&with_new, Some(first)).unwrap().1, one.1);

        // Another canvas is opened: those two stay on theirs. Echoes are of what is open.
        talks.update(cx, |talks, cx| talks.begin(Some(other.clone()), cx));
        let away = seats(cx);
        assert_eq!(at(&away, None).unwrap().0, other);
        for id in [first, second] {
            let (on, session, echoes) = at(&away, Some(id)).unwrap();
            assert_eq!((on, echoes), (canvas.clone(), false));
            assert!(session == one.1 || session == two.1);
        }

        // Archived, a conversation leaves its canvas.
        talks.update(cx, |talks, cx| talks.archive(first, true, cx));
        assert!(at(&seats(cx), Some(first)).is_none());
    })
    .unwrap();
}

/// An agent that leads starts others on its canvas, each in a conversation of its own, and
/// is told what came of them once, when the last one is done.
#[test]
fn one_agent_starts_others_and_hears_their_reports_together() {
    let _alone = alone();
    let kept = tempfile::tempdir().unwrap();
    let (mut cx, window, shell) = open(kept.path());
    cx.update_window(window, |_, _, cx| {
        let talks = shell.read(cx).talks.clone();
        let orchestrator = shell.read(cx).settings.read(cx).persona("orchestrator");
        let canvas = subject(Kind::Canvas, 1);
        let lead = talks.update(cx, |talks, cx| {
            talks.rehearse();
            talks.begin(Some(canvas.clone()), cx);
            talks.begin_as(orchestrator.as_ref().unwrap(), cx);
            talks.stage("Plan the upload flow", conversation(), None, cx);
            // It is the agent it began as: another cannot be put in its place.
            let research = Persona {
                id: "research".into(),
                ..orchestrator.clone().unwrap()
            };
            talks.become_agent(Some(&research), cx);
            assert_eq!(talks.part(talks.front).unwrap().name, "Orchestrator");
            assert!(!talks.can_choose_agent());
            talks.front.unwrap()
        });
        let start = |agent: &str, task: &str| Act::Start {
            agent: agent.into(),
            task: task.into(),
        };
        let count = |cx: &mut gpui::App| talks.read(cx).beside_it().len();
        assert_eq!(count(cx), 1);
        talks.update(cx, |talks, cx| {
            talks.acts(lead, start("research", "Find the upload limit"), cx);
            talks.acts(lead, start("prototype", "Make the upload page"), cx);
            talks.acts(lead, Act::Post("Uploads are the first screen.".into()), cx);
        });

        // Each has a conversation of its own on the canvas, at work on what it was asked.
        assert_eq!(count(cx), 3);
        let (research, prototype) = talks.read_with(cx, |talks, _| {
            let found = (talks.talk_as("research"), talks.talk_as("prototype"));
            (found.0.unwrap(), found.1.unwrap())
        });
        talks.read_with(cx, |talks, _| {
            assert!(talks.is_at_work(research) && talks.is_at_work(prototype));
            assert!(!talks.is_at_work(lead));
            assert_eq!(
                talks.last_row(research),
                Some(&Row::Person {
                    text: "Find the upload limit".into(),
                    from: Some("Orchestrator asks".into()),
                    pictures: vec![]
                })
            );
            let part = talks.part(Some(research)).unwrap();
            assert_eq!((part.name.as_str(), part.leads), ("Research", false));
            // The room has what was asked and what was left for all, and the one in front
            // waits for both.
            let heads: Vec<String> = talks.room().iter().map(|said| said.head()).collect();
            let asked = ["Orchestrator asks Research", "Orchestrator asks Prototype"];
            assert_eq!(heads, [asked[0], asked[1], "Orchestrator"]);
            assert_eq!(talks.awaited(), ["Research", "Prototype"]);
        });

        // One reports: it is in the room, and the one that asked still waits for the other.
        talks.update(cx, |talks, cx| talks.ends(research, cx));
        talks.read_with(cx, |talks, _| {
            let last = talks.room().last().unwrap();
            assert_eq!(last.head(), "Research to Orchestrator");
            assert_eq!(talks.awaited(), ["Prototype"]);
            assert!(!talks.is_at_work(lead), "it is woken once, by all of them");
        });
        talks.update(cx, |talks, cx| talks.ends(prototype, cx));
        talks.read_with(cx, |talks, _| {
            assert!(talks.is_at_work(lead) && talks.awaited().is_empty());
            let told = Row::Notice("Reports from Research, Prototype".into());
            assert_eq!(talks.last_row(lead), Some(&told));
        });

        // Asked again, the same agent works on in the conversation it has.
        talks.update(cx, |talks, cx| {
            talks.ends(lead, cx);
            talks.acts(lead, start("research", "And the limit on phones"), cx);
        });
        assert_eq!(count(cx), 3);
        talks.read_with(cx, |talks, _| {
            assert!(talks.is_at_work(research));
            assert_eq!(talks.awaited(), ["Research"]);
        });

        // The conversation that asked is deleted: nobody is left to tell.
        talks.update(cx, |talks, cx| {
            talks.delete(lead, cx);
            talks.ends(research, cx);
        });
        talks.read_with(cx, |talks, _| {
            assert!(talks.talk_as("orchestrator").is_none() && !talks.is_at_work(research));
        });
    })
    .unwrap();
}

/// The person's agents are a place of their own: the sidebar opens it on one of them, it
/// lies over what is open, and talking with an agent from there starts a conversation that
/// is that agent.
#[test]
fn the_agents_have_a_place_of_their_own() {
    let _alone = alone();
    let kept = tempfile::tempdir().unwrap();
    let (mut cx, window, shell) = open_sized(kept.path(), 1280., 1900.);
    cx.update_window(window, |_, window, cx| {
        shell.update(cx, |shell, cx| {
            shell.motion.reduce = true;
            cx.set_reduce_motion(true);
            shell.pretend(Some(subject(Kind::Canvas, 1)), None, cx);
            // One of the person's own, not finished: it waits outside the team.
            shell.settings.update(cx, |settings, cx| {
                settings.keep_persona(Persona {
                    id: "x1".into(),
                    name: "Glossary".into(),
                    does: String::new(),
                    engine: None,
                    leads: false,
                });
                cx.notify();
            });
            let orchestrator = shell.settings.read(cx).persona("orchestrator").unwrap();
            shell.talks.update(cx, |talks, cx| {
                talks.rehearse();
                talks.begin(Some(subject(Kind::Canvas, 1)), cx);
                talks.begin_as(&orchestrator, cx);
                talks.stage("Plan the upload flow", vec![], None, cx);
                let lead = talks.front.unwrap();
                let start = crate::scena::Act::Start {
                    agent: "research".into(),
                    task: "Find how large an upload the server takes".into(),
                };
                talks.acts(lead, start, cx);
            });
            shell.open_agents(Some("orchestrator".into()), window, cx);
            shell.agents.update(cx, |agents, _| agents.told_open = true);
            assert_eq!(shell.over, Some(Over::Agents));
            assert_eq!(shell.sidebar.read(cx).over, Some(Over::Agents));
            assert_eq!(shell.agents.read(cx).at(), Some("orchestrator"));
        });
    })
    .unwrap();
    for _ in 0..3 {
        cx.run_until_parked();
        cx.update_window(window, |_, window, cx| window.draw(cx).clear(cx))
            .unwrap();
    }
    let image = cx.capture_screenshot(window).unwrap();
    if let Some(folder) = std::env::var_os("SCENA_PAINT") {
        let folder = std::path::PathBuf::from(folder);
        image.save(folder.join("4-agents-whole-Light.png")).unwrap();
    }
    // What the coding agent writes becomes an agent of the person's, shown at once. A name
    // that is taken gets a number, and a change can be taken back.
    let member = |name: &str, does: &str| yokai::chat::team::Member {
        id: "draft".into(),
        name: name.into(),
        does: does.into(),
        agent: None,
        model: None,
        effort: None,
        leads: false,
    };
    let draw = |cx: &mut HeadlessAppContext| {
        cx.run_until_parked();
        cx.update_window(window, |_, window, cx| window.draw(cx).clear(cx))
            .unwrap();
    };
    cx.update_window(window, |_, _, cx| {
        let agents = shell.read(cx).agents.clone();
        agents.update(cx, |agents, cx| {
            let written = member("Research", "You are the **checker**. Check each page.");
            agents.hears(written, "Um agente que confere.", None, cx);
        });
    })
    .unwrap();
    draw(&mut cx);
    let made = cx
        .update_window(window, |_, _, cx| {
            let shell = shell.read(cx);
            let made = shell.agents.read(cx).at().unwrap().to_string();
            let kept = shell.settings.read(cx).persona(&made).unwrap();
            assert_eq!(kept.name, "Research 2", "a name of its own");
            assert!(kept.does.starts_with("You are the **checker**") && !is_base(&made));
            made
        })
        .unwrap();
    cx.update_window(window, |_, window, cx| {
        let agents = shell.read(cx).agents.clone();
        agents.update(cx, |agents, cx| {
            let changed = member("Checker", "You are the **checker**. Check each page twice.");
            agents.hears(changed, "Agora confere duas vezes.", Some(&made), cx);
        });
        let kept = shell.read(cx).settings.read(cx).persona(&made).unwrap();
        assert_eq!(kept.name, "Checker");
        assert!(kept.does.ends_with("twice."));
        agents.update(cx, |agents, cx| agents.takes_back(window, cx));
        let kept = shell.read(cx).settings.read(cx).persona(&made).unwrap();
        assert_eq!(kept.name, "Research 2");
        assert!(kept.does.ends_with("Check each page."));
    })
    .unwrap();
    draw(&mut cx);

    // Who writes an agent is chosen on the page: another coding agent than the usual one,
    // with a model and an effort of its own. What that agent does not offer is left to it,
    // and one that is not on this Mac gives way to the usual one.
    cx.update_window(window, |_, _, cx| {
        let shell = shell.read(cx);
        let (agents, settings) = (shell.agents.clone(), shell.settings.clone());
        let chat = shell.chat.clone();
        chat.update(cx, |chat, cx| {
            chat.stage_offers(cx);
            chat.who_open = false;
        });
        let choice = |agent: &str, model: &str, effort: &str| yokai::chat::Choice {
            agent: agent.into(),
            model: Some(model.into()),
            effort: Some(effort.into()),
        };
        let writes = |choice: Option<yokai::chat::Choice>, cx: &mut gpui::App| {
            settings.update(cx, |settings, _| settings.writer = choice);
            agents.read(cx).written_by(cx).unwrap()
        };
        let usual = writes(None, cx);
        assert_eq!((usual.agent.as_str(), usual.model), ("claude", None));
        assert_eq!(
            writes(Some(choice("codex", "opus", "high")), cx),
            choice("codex", "opus", "high")
        );
        let left = writes(Some(choice("codex", "gone", "ultra")), cx);
        assert_eq!(
            (left.agent.as_str(), left.model, left.effort),
            ("codex", None, None)
        );
        assert_eq!(
            writes(Some(choice("cursor", "opus", "high")), cx).agent,
            "claude"
        );
        writes(None, cx);
    })
    .unwrap();

    // Talking with an agent from its page leaves the page and begins a conversation that
    // is it, on what is open.
    cx.update_window(window, |_, _, cx| {
        let agents = shell.read(cx).agents.clone();
        agents.update(cx, |_, cx| {
            cx.emit(super::agents::AgentsEvent::Talk("prototype".into()));
        });
    })
    .unwrap();
    cx.run_until_parked();
    cx.update_window(window, |_, _, cx| {
        let shell = shell.read(cx);
        assert!(shell.over.is_none() && shell.sidebar.read(cx).over.is_none());
        let talks = shell.talks.read(cx);
        assert_eq!(talks.front, None, "a new conversation");
        assert_eq!(talks.part(None).unwrap().name, "Prototype");
        assert!(talks.can_choose_agent());
    })
    .unwrap();
}

/// cargo test a_real_agent_writes_an_agent_from_the_page -- --ignored --nocapture
///
/// What "Write it" does, with the person's own coding agent: the wish goes to it with the
/// agent creator skill, and what it writes is kept as an agent of theirs and shown.
/// `WRITER`, with `MODEL` and `EFFORT`, is who the person chose to write it.
#[test]
#[ignore = "asks a real agent"]
fn a_real_agent_writes_an_agent_from_the_page() {
    let _alone = alone();
    let kept = tempfile::tempdir().unwrap();
    let (mut cx, window, shell) = open(kept.path());
    let pump = |cx: &mut HeadlessAppContext| {
        cx.run_until_parked();
        cx.update_window(window, |_, window, cx| window.draw(cx).clear(cx))
            .unwrap();
        std::thread::sleep(std::time::Duration::from_millis(200));
    };
    // The agents of this Mac are looked for after the window opens.
    let began = std::time::Instant::now();
    while cx.update(|cx| !shell.read(cx).agents.read(cx).has_writer(cx)) {
        assert!(began.elapsed().as_secs() < 30, "no coding agent was found");
        pump(&mut cx);
    }
    let workspace = kept.path().join("work");
    cx.update_window(window, |_, window, cx| {
        shell.update(cx, |shell, cx| {
            shell.settings.update(cx, |settings, cx| {
                settings.workspace = Some(workspace.clone());
                settings.writer = std::env::var("WRITER")
                    .ok()
                    .map(|agent| yokai::chat::Choice {
                        agent,
                        model: std::env::var("MODEL").ok(),
                        effort: std::env::var("EFFORT").ok(),
                    });
                cx.notify();
            });
            shell.open_agents(None, window, cx);
            shell
                .agents
                .update(cx, |agents, cx| agents.open(None, window, cx));
            shell.agents.update(cx, |agents, cx| {
                let wish = "Um agente que mantém um glossário dos termos usados no canvas";
                agents.wishes(wish, window, cx);
                assert_eq!(agents.standing(), (true, None), "it began to write");
                let by = agents.writing_by().unwrap();
                println!("written by {by}");
                if let Ok(writer) = std::env::var("WRITER") {
                    assert!(by.starts_with(crate::agent::name(&writer).as_str()), "{by}");
                }
            });
        });
    })
    .unwrap();
    let began = std::time::Instant::now();
    loop {
        pump(&mut cx);
        let (writing, problem) = cx.update(|cx| shell.read(cx).agents.read(cx).standing());
        assert_eq!(problem, None);
        assert!(began.elapsed().as_secs() < 120, "the agent did not finish");
        if !writing {
            break;
        }
    }
    pump(&mut cx);
    cx.update(|cx| {
        let shell = shell.read(cx);
        let made = shell.agents.read(cx).at().expect("the new agent is shown");
        let persona = shell.settings.read(cx).persona(made).unwrap();
        println!("{}\n{}", persona.name, persona.does);
        assert!(!is_base(made) && persona.does.starts_with("You are the **"));
        let held = super::agents::reads(&persona.does);
        assert!(held.iter().all(|(holds, _)| *holds), "{held:?}");
        assert!(
            shell.settings.read(cx).team().get(made).is_some(),
            "on the team"
        );
    });
}

/// The person's agents and the settings are screens of their own, one at a time, over what is
/// open. The sidebar marks the one that is shown, and what was open comes back as it was.
#[test]
fn a_screen_lies_over_what_is_open_and_leaves_it_as_it_was() {
    let _alone = alone();
    let kept = tempfile::tempdir().unwrap();
    let (mut cx, window, shell) = open(kept.path());
    cx.update_window(window, |_, window, cx| {
        shell.update(cx, |shell, cx| {
            shell.pretend(Some(subject(Kind::Canvas, 1)), None, cx);
            let open = shell.sidebar.read(cx).open.clone();
            // The agents open on the first of them, and come back to the one last shown.
            shell.open_agents(None, window, cx);
            assert_eq!(shell.over, Some(Over::Agents));
            assert_eq!(shell.agents.read(cx).at(), Some("orchestrator"));
            shell.open_agents(Some("review".into()), window, cx);
            shell.close_over(cx);
            assert_eq!((shell.over, shell.sidebar.read(cx).over), (None, None));
            shell.open_agents(None, window, cx);
            assert_eq!(shell.agents.read(cx).at(), Some("review"));
            // The settings take their place, on the pane that was asked for, and keep it.
            shell.open_settings(Some(Tab::Connections), window, cx);
            assert_eq!(shell.over, Some(Over::Settings));
            assert_eq!(shell.sidebar.read(cx).over, Some(Over::Settings));
            shell.close_over(cx);
            shell.open_settings(None, window, cx);
            assert_eq!(shell.preferences.read(cx).tab, Tab::Connections);
            // Zen has no room for a screen: it ends when one is asked for.
            shell.close_over(cx);
            shell.zen = true;
            shell.open_settings(None, window, cx);
            assert!(!shell.zen);
            shell.close_over(cx);
            assert_eq!(
                shell.sidebar.read(cx).open,
                open,
                "what was open stays open"
            );
        });
    })
    .unwrap();
    // It leaves in a few frames, and then nothing of it is drawn.
    for _ in 0..3 {
        cx.run_until_parked();
        cx.update_window(window, |_, window, cx| window.draw(cx).clear(cx))
            .unwrap();
    }
}

/// While an agent works a light passes over what it does and its steps unfold: all of it is
/// drawn frame after frame, also without "Reduce motion".
#[test]
fn a_conversation_at_work_is_drawn_as_it_moves() {
    let _alone = alone();
    let kept = tempfile::tempdir().unwrap();
    let (mut cx, window, shell) = open(kept.path());
    cx.update_window(window, |_, _, cx| {
        shell.update(cx, |shell, cx| {
            shell.pretend(Some(subject(Kind::Canvas, 1)), None, cx);
            shell.talks.update(cx, |talks, cx| {
                talks.beside = Some(subject(Kind::Canvas, 1));
                talks.stage("Make the pay button larger", steps(), Some(9), cx);
                let talk = talks.talk().unwrap();
                assert_eq!(talk.doing().as_deref(), Some("Edit checkout-steps.html"));
                assert_eq!(talk.plan().unwrap().len(), 3);
            });
            let id = shell.talks.read(cx).front.unwrap();
            shell.chat.update(cx, |chat, _| {
                chat.unfolded.insert((id, 2));
                chat.opened.extend([(id, 4), (id, 5), (id, 6)]);
            });
            cx.notify();
        });
    })
    .unwrap();
    for _ in 0..4 {
        cx.run_until_parked();
        cx.update_window(window, |_, window, cx| window.draw(cx).clear(cx))
            .unwrap();
        std::thread::sleep(std::time::Duration::from_millis(30));
    }
    assert!(cx.capture_screenshot(window).unwrap().width() > 0);
}

/// Every text is set in a size of the scale, so that no two sizes sit a half point apart.
#[test]
fn text_is_set_in_the_sizes_of_the_scale() {
    let folder = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/ui");
    for file in std::fs::read_dir(folder).unwrap() {
        let file = file.unwrap().path();
        let text = std::fs::read_to_string(&file).unwrap();
        for (at, line) in text.lines().enumerate() {
            let sized = line.split("text_size(px(").nth(1);
            let by_hand = sized.is_some_and(|size| size.starts_with(|c: char| c.is_ascii_digit()));
            assert!(!by_hand, "{}:{}: {}", file.display(), at + 1, line.trim());
        }
    }
}

/// Once nothing happens nothing is drawn: a window that asks for frame after frame makes the
/// page in it flicker, and empties the battery.
#[test]
fn the_window_comes_to_rest() {
    let _alone = alone();
    let kept = tempfile::tempdir().unwrap();
    let (mut cx, window, shell) = open(kept.path());
    type Act = fn(&mut Shell, &mut Context<Shell>);
    let steps: [(&str, Act); 4] = [
        ("with something open", |shell, cx| {
            shell.pretend(Some(subject(Kind::Canvas, 1)), Some("Not now".into()), cx);
        }),
        ("without the sidebar", |shell, cx| {
            shell.settings.update(cx, |settings, cx| {
                settings.sidebar = false;
                cx.notify();
            });
        }),
        ("in zen", |shell, _| shell.zen = true),
        ("with nothing open", |shell, cx| {
            shell.zen = false;
            shell.pretend(None, None, cx);
        }),
    ];
    for (name, act) in steps {
        cx.update_window(window, |_, _, cx| {
            shell.update(cx, |shell, cx| {
                act(shell, cx);
                cx.notify();
            });
        })
        .unwrap();
        let mut asked = vec![];
        for _ in 0..170 {
            // GPUI's animations count on the executor's clock, the springs on the real one.
            let frame = std::time::Duration::from_millis(8);
            std::thread::sleep(frame);
            cx.background_executor().advance_clock(frame);
            cx.run_until_parked();
            asked.push(
                cx.update_window(window, |_, window, cx| {
                    let asked = window.simulate_next_frame(cx);
                    window.draw(cx).clear(cx);
                    asked
                })
                .unwrap(),
            );
        }
        assert!(asked[..20].iter().sum::<usize>() > 0, "{name}: it moves");
        assert_eq!(asked[150..].iter().sum::<usize>(), 0, "{name}: it rests");
    }
}

#[test]
fn paint_the_window() {
    let _alone = alone();
    let folder = std::env::var_os("SCENA_PAINT").map(std::path::PathBuf::from);
    for look in [Appearance::Light, Appearance::Dark] {
        let kept = tempfile::tempdir().unwrap();
        let (mut cx, window, shell) = open(kept.path());
        type Act<'a> = &'a dyn Fn(&mut Shell, &mut Window, &mut Context<Shell>);
        let mut step = |name: &str, act: Act| {
            cx.update_window(window, |_, window, cx| {
                shell.update(cx, |shell, cx| {
                    act(shell, window, cx);
                    cx.notify();
                });
            })
            .unwrap();
            // The second frame has what the first measured.
            for _ in 0..3 {
                cx.run_until_parked();
                cx.update_window(window, |_, window, cx| window.draw(cx).clear(cx))
                    .unwrap();
            }
            let image = cx.capture_screenshot(window).unwrap();
            assert!(image.width() > 0);
            if let Some(folder) = &folder {
                image
                    .save(folder.join(format!("{name}-{}.png", look.name())))
                    .unwrap();
            }
        };

        step("1-start", &|shell, _, cx| {
            shell.motion.reduce = true;
            cx.set_reduce_motion(true);
            let workspace = kept.path().join("work");
            shell.settings.update(cx, |settings, cx| {
                settings.appearance = look;
                settings.workspace = Some(workspace);
                cx.notify();
            });
            shell.library.update(cx, |library, cx| {
                library.state = State::Ready;
                library.items = vec![
                    item(Kind::Canvas, 1, "Checkout", 0),
                    item(
                        Kind::Canvas,
                        2,
                        "Onboarding, second round of ideas from the team",
                        0,
                    ),
                    item(Kind::Artifact, 3, "Checkout, one page", 2),
                    item(Kind::Artifact, 4, "Checkout in three steps", 0),
                ];
                cx.notify();
            });
        });
        step("2-beside-a-canvas", &|shell, _, cx| {
            shell.pretend(Some(subject(Kind::Canvas, 1)), None, cx);
            shell.talks.update(cx, |talks, cx| {
                talks.beside = Some(subject(Kind::Canvas, 1));
                talks.stage("Compare a one-page checkout", conversation(), Some(6), cx);
            });
        });
        // The steps of a turn, unfolded to what one of them changed, and the plan of the
        // turn that runs above the field.
        step("2-steps", &|shell, _, cx| {
            shell.talks.update(cx, |talks, cx| {
                talks.stage("Make the pay button larger", steps(), Some(9), cx);
            });
            let id = shell.talks.read(cx).front.unwrap();
            shell.chat.update(cx, |chat, cx| {
                chat.stage_offers(cx);
                chat.who_open = false;
                // The run of steps is the third row, and the edit the sixth entry.
                chat.unfolded.insert((id, 2));
                chat.opened.insert((id, 5));
                cx.notify();
            });
        });
        step("2-steps-printed", &|shell, _, cx| {
            let id = shell.talks.read(cx).front.unwrap();
            shell.chat.update(cx, |chat, cx| {
                chat.opened.remove(&(id, 5));
                chat.opened.extend([(id, 4), (id, 6)]);
                cx.notify();
            });
            // From its beginning, where the steps are.
            let talks = shell.talks.read(cx);
            let list = talks.talk().unwrap().scroller.clone();
            list.update(cx, |list, cx| {
                list.remeasure(cx);
                list.scroll_to_item(0, cx);
            });
        });
        step("2-with-a-selection", &|shell, _, cx| {
            // Back to the conversation the pictures after this one are of.
            shell.talks.update(cx, |talks, cx| {
                let first = talks
                    .titles
                    .iter()
                    .find(|one| one.title.starts_with("Compare"));
                let first = first.map(|one| one.id).unwrap();
                talks.show(first, cx);
            });

            shell.talks.update(cx, |talks, cx| {
                let label = "How the money moves between the buyer, the shop and the bank".into();
                talks.select(
                    vec![Selected {
                        id: "a".into(),
                        kind: "rect".into(),
                        label,
                    }],
                    cx,
                );
            });
        });
        step("2-who-answers", &|shell, _, cx| {
            shell.chat.update(cx, |chat, cx| {
                chat.stage_offers(cx);
                cx.notify();
            });
        });
        step("2-echoes", &|shell, window, cx| {
            shell.chat.update(cx, |chat, cx| {
                chat.stage_echoes("Keep answers under ten words", window, cx);
            });
        });
        step("2-threads", &|shell, _, cx| {
            shell.chat.update(cx, |chat, _| chat.echoes_open = false);
            shell.talks.update(cx, |talks, cx| {
                talks.begin(Some(subject(Kind::Canvas, 1)), cx);
                talks.stage("Try a darker palette", conversation(), None, cx);
            });
        });
        step("2-agent", &|shell, _, cx| {
            let agent = shell.settings.read(cx).persona("architecture").unwrap();
            shell.talks.update(cx, |talks, cx| {
                talks.begin_as(&agent, cx);
                talks.stage("Draw how the checkout is built", conversation(), None, cx);
            });
        });
        // The agent that leads started two others, which work beside it and share a room.
        step("2-team", &|shell, _, cx| {
            let orchestrator = shell.settings.read(cx).persona("orchestrator");
            shell.talks.update(cx, |talks, cx| {
                talks.rehearse();
                talks.begin(Some(subject(Kind::Canvas, 1)), cx);
                talks.begin_as(orchestrator.as_ref().unwrap(), cx);
                talks.stage("Plan the upload flow", vec![], None, cx);
                let lead = talks.front.unwrap();
                let start = |agent: &str, task: &str| crate::scena::Act::Start {
                    agent: agent.into(),
                    task: task.into(),
                };
                let find = "Find how large an upload the server takes, and note it by the box";
                talks.acts(lead, start("research", find), cx);
                talks.acts(lead, start("prototype", "Make the upload page"), cx);
            });
        });
        step("2-room", &|shell, _, cx| {
            shell.talks.update(cx, |talks, cx| {
                let research = talks.talk_as("research").unwrap();
                let found = "Uploads stop at 5 MB, in server/upload.rs line 12.";
                talks.acts(research, crate::scena::Act::Post(found.into()), cx);
                talks.ends(research, cx);
                talks.tell_room("Keep every page in Portuguese.", cx);
            });
            shell.chat.update(cx, |chat, _| chat.room_open = true);
        });
        step("2-door", &|shell, _, cx| {
            // The team leaves, and the conversation that was in front returns.
            shell.chat.update(cx, |chat, _| chat.room_open = false);
            shell.talks.update(cx, |talks, cx| {
                let team = ["prototype", "orchestrator", "research"];
                let team = team.map(|agent| talks.talk_as(agent).unwrap());
                for id in team {
                    if talks.is_at_work(id) {
                        talks.ends(id, cx);
                    }
                }
                team.into_iter().for_each(|id| talks.delete(id, cx));
                talks.clear_room(cx);
                let back = talks.talk_as("architecture").unwrap();
                talks.show(back, cx);
            });
            shell.stage_door(url::Url::parse("https://reviews.example.org/").unwrap());
            cx.notify();
        });
        step("2-account", &|shell, _, cx| {
            shell.library.update(cx, |library, cx| {
                let origin = url::Url::parse("https://reviews.example.org/").unwrap();
                library.place = crate::scena::Place::Host(origin);
                library.who = Some("Ada Lovelace".into());
                cx.notify();
            });
        });
        step("3-everything-waits", &|shell, _, cx| {
            shell.library.update(cx, |library, cx| {
                library.place = crate::scena::Place::Local;
                library.who = None;
                cx.notify();
            });
            shell.chat.update(cx, |chat, _| chat.who_open = false);
            shell.chat.update(cx, |chat, _| chat.echoes_open = false);
            shell.talks.update(cx, |talks, _| {
                let seen = |id: &str, text: &str| crate::scena::Seen {
                    id: id.into(),
                    kind: "note".into(),
                    text: text.into(),
                };
                talks.publishing = vec![crate::scena::Publish {
                    file: "/Users/ada/Scena/praia-por-do-sol.html".into(),
                    canvas: crate::scena::Subject {
                        place: crate::scena::Place::Host(
                            url::Url::parse("https://reviews.example.org/").unwrap(),
                        ),
                        ..subject(Kind::Canvas, 1)
                    },
                    spot: [0., 0.],
                    sides: [640., 480.],
                }];
                talks.echo_waiting = Some(crate::scena::Echo {
                    added: vec![seen("n1", "Why three steps?"), seen("n2", "Too long")],
                    changed: vec![seen("b1", "Pay")],
                    ..Default::default()
                });
            });
            shell.chat.update(cx, |chat, _| {
                chat.outside = Some("/Users/Shared/shop/checkout.html".into());
            });
            shell.talks.update(cx, |talks, cx| {
                talks.requests = vec![
                    request(None, "Say what shipping costs before the last step"),
                    request(
                        Some("A-very-long-name-without-any-break-in-it-at-all"),
                        "Why?",
                    ),
                ];
                talks.front_mut().asking = Some((
                    "Which checkout should lead the comparison?".into(),
                    vec![
                        "One page".into(),
                        "Three steps".into(),
                        "Both, side by side".into(),
                    ],
                ));
                talks.front_mut().queue.push_back(Message {
                    words: "Then make a dark version of both, and check the contrast".into(),
                    pictures: vec![],
                    request: None,
                    job: None,
                });
                cx.notify();
            });
        });
        step("4-it-failed", &|shell, _, cx| {
            shell.chat.update(cx, |chat, _| chat.outside = None);
            shell.talks.update(cx, |talks, cx| {
                talks.requests.clear();
                let talk = talks.front_mut();
                talk.queue.clear();
                talk.asking = None;
                talk.trouble = Some(Diagnosis {
                    cause: Cause::Login,
                    title: "Sign in".into(),
                    summary: String::new(),
                    detail: None,
                    remedies: vec![
                        ("Try again".into(), Remedy::Retry),
                        ("Leave it".into(), Remedy::Leave),
                    ],
                });
                cx.notify();
            });
        });
        // The person's agents, as a place of their own: one that comes with the app, the
        // one that leads with what it is told, and where a new one is described.
        step("4-agents", &|shell, window, cx| {
            shell.open_agents(Some("research".into()), window, cx);
            shell.agents.update(cx, |agents, cx| {
                let said = "Now each note also names the file and the line it comes from.";
                agents.stage("", said, window, cx);
            });
        });
        step("4-agents-lead", &|shell, window, cx| {
            shell.open_agents(Some("orchestrator".into()), window, cx);
            shell.agents.update(cx, |agents, _| agents.told_open = true);
        });
        step("4-agents-new", &|shell, window, cx| {
            shell.open_agents(None, window, cx);
            shell
                .agents
                .update(cx, |agents, cx| agents.open(None, window, cx));
            shell.agents.update(cx, |agents, cx| {
                let wish = "Um agente que confere a acessibilidade de cada protótipo e deixa \
                            uma nota ao lado de cada problema";
                agents.stage(wish, "", window, cx);
            });
        });
        step("4-agents-writer", &|shell, window, cx| {
            shell.open_agents(None, window, cx);
            shell
                .agents
                .update(cx, |agents, cx| agents.open(None, window, cx));
            shell.chat.update(cx, |chat, cx| {
                chat.stage_offers(cx);
                chat.who_open = false;
            });
            shell.settings.update(cx, |settings, _| {
                settings.writer = Some(yokai::chat::Choice {
                    agent: "claude".into(),
                    model: Some("opus".into()),
                    effort: Some("high".into()),
                });
            });
            shell.agents.update(cx, |agents, cx| {
                let wish = "Um agente que confere a acessibilidade de cada protótipo e deixa \
                            uma nota ao lado de cada problema";
                agents.stage(wish, "", window, cx);
                agents.who_open = true;
            });
        });
        for (name, tab) in [
            ("5-defaults", Tab::Agent),
            ("6-connections", Tab::Connections),
            ("7-general", Tab::General),
            ("7-keys", Tab::Keys),
            ("7-about", Tab::About),
        ] {
            step(name, &|shell, _, cx| {
                shell.agents.update(cx, |agents, _| agents.who_open = false);
                shell.settings.update(cx, |settings, _| {
                    settings.hosts = vec![url::Url::parse("https://reviews.example.org/").unwrap()];
                    let url = url::Url::parse("http://100.64.0.2:4100/boards/x").unwrap();
                    settings.shared = vec![Shared {
                        title: "Canvas on 100.64.0.2:4100".into(),
                        url,
                    }];
                });
                shell.preferences.update(cx, |preferences, _| {
                    preferences.tab = tab;
                    preferences.stage_connections(
                        url::Url::parse("https://reviews.example.org/").unwrap(),
                        "Ada Lovelace",
                        url::Url::parse("https://team.example.org/").unwrap(),
                    );
                });
                shell.stage_over(Some(Over::Settings), cx);
            });
        }
        step("7-large-text", &|shell, _, cx| {
            shell.settings.update(cx, |settings, cx| {
                (settings.text_size, settings.bolder_text) = (1.5, true);
                settings.more_contrast = true;
                cx.notify();
            });
        });
        step("7-large-text-chat", &|shell, _, cx| {
            shell.stage_over(None, cx)
        });
        step("7-system-face", &|shell, _, cx| {
            shell.settings.update(cx, |settings, cx| {
                (settings.text_size, settings.bolder_text) = (1., false);
                (settings.more_contrast, settings.typeface) = (false, Typeface::System);
                cx.notify();
            });
        });
        step("7-small-text", &|shell, _, cx| {
            shell.settings.update(cx, |settings, cx| {
                (settings.text_size, settings.typeface) = (0.85, Typeface::Scena);
                cx.notify();
            });
        });
        step("8-zen", &|shell, _, cx| {
            shell.settings.update(cx, |settings, cx| {
                settings.text_size = 1.;
                cx.notify();
            });
            shell.stage_over(None, cx);
            shell
                .talks
                .update(cx, |talks, _| talks.front_mut().trouble = None);
            shell.zen = true;
        });
        step("9-zen-chat", &|shell, _, _| shell.whisper = true);
        step("10-zen-alone", &|shell, _, cx| {
            shell.pretend(None, None, cx);
            shell.talks.update(cx, |talks, cx| talks.begin(None, cx));
        });
    }
}

/// Pulls an edge as a hand would: down on it, across, and up.
fn pull(cx: &mut HeadlessAppContext, window: AnyWindowHandle, from: f32, to: f32, clicks: usize) {
    use gpui::{MouseButton, MouseDownEvent, MouseMoveEvent, MouseUpEvent, PlatformInput, point};
    let at = |x: f32| point(px(x), px(400.));
    let mut send = |event: PlatformInput| {
        cx.update_window(window, |_, window, cx| {
            window.dispatch_event(event, cx);
        })
        .unwrap();
        // What the event changed is drawn before the next one is aimed.
        cx.run_until_parked();
        cx.update_window(window, |_, window, cx| window.draw(cx).clear(cx))
            .unwrap();
    };
    send(PlatformInput::MouseDown(MouseDownEvent {
        button: MouseButton::Left,
        position: at(from),
        modifiers: Default::default(),
        click_count: clicks,
        first_mouse: false,
    }));
    let steps = 6;
    for step in 1..=steps {
        send(PlatformInput::MouseMove(MouseMoveEvent {
            position: at(from + (to - from) * step as f32 / steps as f32),
            pressed_button: Some(MouseButton::Left),
            modifiers: Default::default(),
        }));
    }
    send(PlatformInput::MouseUp(MouseUpEvent {
        button: MouseButton::Left,
        position: at(to),
        modifiers: Default::default(),
        click_count: clicks,
    }));
    // The panel comes to rest where it is kept, as it has by the time a hand is back.
    for _ in 0..90 {
        std::thread::sleep(std::time::Duration::from_millis(8));
        cx.run_until_parked();
        cx.update_window(window, |_, window, cx| {
            window.simulate_next_frame(cx);
            window.draw(cx).clear(cx);
        })
        .unwrap();
    }
}

#[test]
fn an_edge_follows_the_hand_resists_at_its_ends_and_puts_the_panel_away() {
    let _alone = alone();
    let kept = tempfile::tempdir().unwrap();
    let (mut cx, window, shell) = open(kept.path());
    cx.update_window(window, |_, window, cx| window.draw(cx).clear(cx))
        .unwrap();
    let kept_now = |cx: &mut HeadlessAppContext| {
        cx.update(|cx| {
            let settings = shell.read(cx).settings.read(cx);
            (settings.sidebar, settings.sidebar_width)
        })
    };
    assert_eq!(kept_now(&mut cx), (true, 248.));
    // Between its limits it is as wide as the hand left it.
    pull(&mut cx, window, 248., 300., 1);
    assert_eq!(kept_now(&mut cx), (true, 300.));
    // Beyond them it comes back to the limit.
    pull(&mut cx, window, 300., 700., 1);
    assert_eq!(kept_now(&mut cx), (true, 360.));
    pull(&mut cx, window, 360., 150., 1);
    assert_eq!(kept_now(&mut cx), (true, 208.));
    // Twice on the edge is the designed width.
    pull(&mut cx, window, 208., 208., 2);
    assert_eq!(kept_now(&mut cx), (true, 248.));
    // Pulled well under, it is put away, and keeps its width for when it comes back.
    pull(&mut cx, window, 248., 60., 1);
    assert_eq!(kept_now(&mut cx), (false, 248.));
}

/// Films the window frame by frame, for evidence of how it moves. Every frame is a thirtieth
/// of a second for the springs and for GPUI's animations alike.
///
/// SCENA_FILM=<folder> cargo test film_the_window -- --ignored
#[test]
#[ignore = "writes hundreds of pictures"]
fn film_the_window() {
    use gpui::{MouseButton, MouseDownEvent, MouseMoveEvent, MouseUpEvent, PlatformInput, point};
    let _alone = alone();
    let folder = std::path::PathBuf::from(std::env::var_os("SCENA_FILM").expect("SCENA_FILM"));
    let kept = tempfile::tempdir().unwrap();
    let (mut cx, window, shell) = open(kept.path());
    let frame = std::time::Duration::from_millis(34);
    let pointer: RefCell<Option<(f32, bool)>> = RefCell::new(None);
    let (count, scene) = (RefCell::new(0usize), RefCell::new(String::new()));
    let marks: RefCell<Vec<String>> = RefCell::default();

    let shoot = |cx: &mut HeadlessAppContext, frames: usize| {
        for _ in 0..frames {
            std::thread::sleep(frame);
            cx.background_executor().advance_clock(frame);
            cx.run_until_parked();
            cx.update_window(window, |_, window, cx| {
                window.simulate_next_frame(cx);
                window.draw(cx).clear(cx);
            })
            .unwrap();
            let mut image = cx.capture_screenshot(window).unwrap();
            // Where the hand is: a ring, filled while it holds.
            if let Some((x, held)) = *pointer.borrow() {
                let (cx_, cy_) = (x * 2., 800.);
                for dy in -22i32..=22 {
                    for dx in -22i32..=22 {
                        let far = ((dx * dx + dy * dy) as f32).sqrt();
                        let on = if held {
                            far <= 20.
                        } else {
                            (16. ..=20.).contains(&far)
                        };
                        let (px_, py_) = (cx_ as i32 + dx, cy_ as i32 + dy);
                        if on && px_ >= 0 && (px_ as u32) < image.width() {
                            image.get_pixel_mut(px_ as u32, py_ as u32).0 = [174, 66, 30, 255];
                        }
                    }
                }
            }
            let at = count.replace_with(|at| *at + 1);
            let name = format!("{}-{at:04}.png", scene.borrow());
            image.save(folder.join(name)).unwrap();
        }
    };
    let begin = |name: &str| {
        *scene.borrow_mut() = name.into();
        *count.borrow_mut() = 0;
    };
    // A caption begins at this frame of the scene.
    let mark = |says: &str| {
        marks
            .borrow_mut()
            .push(format!("{}\t{}\t{says}", scene.borrow(), count.borrow()));
    };
    let act = |cx: &mut HeadlessAppContext, act: &dyn Fn(&mut Shell, &mut Context<Shell>)| {
        cx.update_window(window, |_, _, cx| {
            shell.update(cx, |shell, cx| {
                act(shell, cx);
                cx.notify();
            });
        })
        .unwrap();
    };
    let send = |cx: &mut HeadlessAppContext, event: PlatformInput| {
        cx.update_window(window, |_, window, cx| {
            window.dispatch_event(event, cx);
        })
        .unwrap();
    };
    let at = |x: f32| point(px(x), px(400.));
    // Pulls an edge over `frames`, holds, and lets go.
    let pull = |cx: &mut HeadlessAppContext, from: f32, to: f32, frames: usize, clicks: usize| {
        *pointer.borrow_mut() = Some((from, false));
        shoot(cx, 8);
        send(
            cx,
            PlatformInput::MouseDown(MouseDownEvent {
                button: MouseButton::Left,
                position: at(from),
                modifiers: Default::default(),
                click_count: clicks,
                first_mouse: false,
            }),
        );
        for step in 1..=frames {
            // Slower at both ends, as a hand is.
            let part = step as f32 / frames as f32;
            let part = part * part * (3. - 2. * part);
            let x = from + (to - from) * part;
            *pointer.borrow_mut() = Some((x, true));
            send(
                cx,
                PlatformInput::MouseMove(MouseMoveEvent {
                    position: at(x),
                    pressed_button: Some(MouseButton::Left),
                    modifiers: Default::default(),
                }),
            );
            shoot(cx, 1);
        }
        shoot(cx, 10);
        send(
            cx,
            PlatformInput::MouseUp(MouseUpEvent {
                button: MouseButton::Left,
                position: at(to),
                modifiers: Default::default(),
                click_count: clicks,
            }),
        );
        *pointer.borrow_mut() = Some((to, false));
        shoot(cx, 6);
        *pointer.borrow_mut() = None;
        shoot(cx, 30);
    };
    let stock = |shell: &mut Shell, cx: &mut Context<Shell>| {
        let workspace = shell.settings.read(cx).workspace();
        shell.settings.update(cx, |settings, cx| {
            settings.appearance = Appearance::Light;
            settings.workspace = Some(workspace);
            cx.notify();
        });
        shell.library.update(cx, |library, cx| {
            library.state = State::Ready;
            library.items = vec![
                item(Kind::Canvas, 1, "Checkout", 0),
                item(Kind::Canvas, 2, "Onboarding, second round", 0),
                item(Kind::Artifact, 3, "Checkout, one page", 2),
                item(Kind::Artifact, 4, "Checkout in three steps", 0),
            ];
            cx.notify();
        });
    };

    // ---- The start screen, and something opening beside the conversation.
    begin("start");
    act(&mut cx, &stock);
    mark("The start screen arrives: the question, then each idea");
    act(&mut cx, &|shell, cx| {
        shell.talks.update(cx, |talks, cx| talks.begin(None, cx));
    });
    shoot(&mut cx, 50);
    mark(
        "Opening a canvas moves the conversation beside it (the page itself is not in this recording)",
    );
    act(&mut cx, &|shell, cx| {
        shell.pretend(Some(subject(Kind::Canvas, 1)), Some(String::new()), cx);
        shell.talks.update(cx, |talks, cx| {
            talks.beside = Some(subject(Kind::Canvas, 1));
            talks.stage("Compare a one-page checkout", conversation(), None, cx);
        });
    });
    shoot(&mut cx, 55);

    // ---- The edges of the panels.
    begin("panels");
    mark("Between its limits the sidebar is as wide as the hand leaves it");
    pull(&mut cx, 248., 320., 22, 1);
    mark("Past its widest it resists, and comes back when let go");
    pull(&mut cx, 320., 640., 30, 1);
    mark("A little under its narrowest it resists too, and comes back");
    pull(&mut cx, 360., 150., 28, 1);
    mark("Let go well under it, the sidebar fades and is put away");
    pull(&mut cx, 208., 30., 30, 1);
    mark("It comes back as wide as it was kept");
    act(&mut cx, &|shell, cx| {
        shell.settings.update(cx, |settings, cx| {
            settings.sidebar = true;
            cx.notify();
        });
    });
    shoot(&mut cx, 40);
    mark("The conversation has the same edge");
    pull(&mut cx, 888., 700., 26, 1);
    pull(&mut cx, 700., 1010., 30, 1);
    mark("Twice on an edge puts it back as it was designed");
    pull(&mut cx, 960., 960., 2, 2);

    // ---- Reading.
    begin("reading");
    mark("Settings, General: how text is set");
    act(&mut cx, &|shell, cx| {
        shell
            .preferences
            .update(cx, |preferences, _| preferences.tab = Tab::General);
        shell.stage_over(Some(Over::Settings), cx);
    });
    shoot(&mut cx, 45);
    mark("Cmd + makes all text larger, with the room around it");
    for _ in 0..4 {
        act(&mut cx, &|shell, cx| shell.resize_text(Some(true), cx));
        shoot(&mut cx, 22);
    }
    mark("Bolder text");
    act(&mut cx, &|shell, cx| {
        shell.settings.update(cx, |settings, cx| {
            settings.bolder_text = true;
            cx.notify();
        });
    });
    shoot(&mut cx, 40);
    mark("More contrast: darker lines and quiet text");
    act(&mut cx, &|shell, cx| {
        shell.settings.update(cx, |settings, cx| {
            settings.more_contrast = true;
            cx.notify();
        });
    });
    shoot(&mut cx, 40);
    mark("The conversation at 150%, bolder and with more contrast");
    act(&mut cx, &|shell, cx| {
        shell.stage_over(None, cx);
    });
    shoot(&mut cx, 50);
    mark("Cmd 0 is the designed size. The system typeface, for those who read it more easily");
    act(&mut cx, &|shell, cx| {
        shell.resize_text(None, cx);
        shell.settings.update(cx, |settings, cx| {
            (settings.bolder_text, settings.more_contrast) = (false, false);
            settings.typeface = Typeface::System;
            cx.notify();
        });
    });
    shoot(&mut cx, 50);
    mark("Cmd - makes it smaller");
    act(&mut cx, &|shell, cx| {
        shell.settings.update(cx, |settings, cx| {
            settings.typeface = Typeface::Scena;
            cx.notify();
        });
        shell.resize_text(Some(false), cx);
    });
    shoot(&mut cx, 22);
    act(&mut cx, &|shell, cx| shell.resize_text(Some(false), cx));
    shoot(&mut cx, 40);
    act(&mut cx, &|shell, cx| shell.resize_text(None, cx));
    shoot(&mut cx, 30);

    // ---- A turn.
    begin("turn");
    mark("While the agent works, a line says what it is doing and for how long");
    act(&mut cx, &|shell, cx| {
        shell.talks.update(cx, |talks, cx| {
            talks.stage("Compare a one-page checkout", conversation(), Some(6), cx);
        });
    });
    shoot(&mut cx, 75);
    mark("The agent asks: an answer is one click");
    act(&mut cx, &|shell, cx| {
        shell.talks.update(cx, |talks, cx| {
            talks.front_mut().asking = Some((
                "Which checkout should lead the comparison?".into(),
                vec![
                    "One page".into(),
                    "Three steps".into(),
                    "Both, side by side".into(),
                ],
            ));
            cx.notify();
        });
    });
    shoot(&mut cx, 70);
    mark("A request sent from the canvas waits to be handed to the agent");
    act(&mut cx, &|shell, cx| {
        shell.talks.update(cx, |talks, cx| {
            talks.front_mut().asking = None;
            talks.requests = vec![request(
                None,
                "Say what shipping costs before the last step",
            )];
            cx.notify();
        });
    });
    shoot(&mut cx, 70);
    mark("Zen mode: only the work, and one line of what the agent does");
    act(&mut cx, &|shell, cx| {
        shell.talks.update(cx, |talks, cx| {
            talks.requests.clear();
            cx.notify();
        });
        shell.zen = true;
    });
    shoot(&mut cx, 60);
    act(&mut cx, &|shell, _| shell.whisper = true);
    shoot(&mut cx, 50);
    act(&mut cx, &|shell, _| {
        (shell.zen, shell.whisper) = (false, false)
    });
    shoot(&mut cx, 45);

    // ---- Screens.
    begin("screens");
    type InWindow<'a> = &'a dyn Fn(&mut Shell, &mut Window, &mut Context<Shell>);
    let within = |cx: &mut HeadlessAppContext, act: InWindow| {
        cx.update_window(window, |_, window, cx| {
            shell.update(cx, |shell, cx| {
                act(shell, window, cx);
                cx.notify();
            });
        })
        .unwrap();
    };
    mark("Agents are one row of the sidebar, and a screen of their own over what is open");
    shoot(&mut cx, 12);
    within(&mut cx, &|shell, window, cx| {
        shell.open_agents(None, window, cx)
    });
    shoot(&mut cx, 55);
    within(&mut cx, &|shell, window, cx| {
        shell.open_agents(Some("research".into()), window, cx);
    });
    shoot(&mut cx, 45);
    mark("Settings are a screen too, with their panes at the left");
    within(&mut cx, &|shell, window, cx| {
        shell.open_settings(Some(Tab::Agent), window, cx);
    });
    shoot(&mut cx, 45);
    within(&mut cx, &|shell, window, cx| {
        shell.open_settings(Some(Tab::Connections), window, cx);
    });
    shoot(&mut cx, 40);
    within(&mut cx, &|shell, window, cx| {
        shell.open_settings(Some(Tab::General), window, cx);
    });
    shoot(&mut cx, 40);
    mark("Done goes back to the work, which is as it was");
    act(&mut cx, &|shell, cx| shell.close_over(cx));
    shoot(&mut cx, 45);
    mark("The sidebar leaves and comes back");
    let turn_sidebar = |cx: &mut HeadlessAppContext| {
        act(cx, &|shell, cx| {
            shell.settings.update(cx, |settings, cx| {
                settings.sidebar ^= true;
                cx.notify();
            });
        });
    };
    turn_sidebar(&mut cx);
    shoot(&mut cx, 40);
    turn_sidebar(&mut cx);
    shoot(&mut cx, 45);

    // ---- The steps of a turn.
    begin("steps");
    mark(
        "While the agent works: the step that runs under a passing light, and how far the plan is",
    );
    act(&mut cx, &|shell, cx| {
        shell.talks.update(cx, |talks, cx| {
            talks.stage("Make the pay button larger", steps(), Some(9), cx);
        });
        shell.chat.update(cx, |chat, cx| {
            chat.stage_offers(cx);
            chat.who_open = false;
        });
    });
    shoot(&mut cx, 90);
    mark("A run of steps unfolds into each step, with the lines it added and took away");
    let unfold = |cx: &mut HeadlessAppContext, entry: Option<usize>| {
        act(cx, &|shell, cx| {
            let talks = shell.talks.read(cx);
            let (id, list) = (talks.front.unwrap(), talks.talk().unwrap().scroller.clone());
            shell.chat.update(cx, |chat, _| match entry {
                Some(entry) => drop(chat.opened.insert((id, entry))),
                None => drop(chat.unfolded.insert((id, 2))),
            });
            list.update(cx, |list, cx| {
                list.remeasure(cx);
                list.scroll_to_item(1, cx);
            });
        });
    };
    unfold(&mut cx, None);
    shoot(&mut cx, 55);
    mark("An edit shows what it changed");
    unfold(&mut cx, Some(5));
    shoot(&mut cx, 60);
    mark("A command shows what it printed, and a thought what led to the step");
    unfold(&mut cx, Some(6));
    shoot(&mut cx, 50);
    unfold(&mut cx, Some(4));
    shoot(&mut cx, 60);
    std::fs::write(folder.join("marks.tsv"), marks.borrow().join("\n")).unwrap();
}

/// Films the conversation of real turns: a real agent, a real canvas in a Scena of its own.
/// The page is not drawn here, so another program films it meanwhile, and each frame is named
/// by the clock for the two to be put together. A file `fit-<n>` tells that program when the
/// app would bring a first drawing into view.
///
/// SCENA_FILM=<folder> SCENA_FILM_CANVAS=<id> SCENA_PROFILE=… SCENA_APP_CLI=… \
///   cargo test film_real_turns -- --ignored
#[test]
#[ignore = "asks a real agent"]
fn film_real_turns() {
    let _alone = alone();
    let folder = std::path::PathBuf::from(std::env::var_os("SCENA_FILM").expect("SCENA_FILM"));
    let canvas: Uuid = std::env::var("SCENA_FILM_CANVAS").unwrap().parse().unwrap();
    let canvas = Subject {
        place: Place::Local,
        kind: Kind::Canvas,
        id: canvas,
    };
    crate::agent::start_runtime().unwrap();
    let kept = tempfile::tempdir().unwrap();
    let (mut cx, window, shell) = open_sized(kept.path(), 1440., 900.);
    let now = || {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis()
    };
    let marks: RefCell<Vec<String>> = RefCell::default();
    let mark = |says: &str| marks.borrow_mut().push(format!("{}\t{says}", now()));
    // Fifteen pictures a second, as the clock runs.
    let shoot = |cx: &mut HeadlessAppContext| {
        let began = std::time::Instant::now();
        for _ in 0..2 {
            cx.background_executor()
                .advance_clock(std::time::Duration::from_millis(33));
            cx.run_until_parked();
            cx.update_window(window, |_, window, cx| {
                window.simulate_next_frame(cx);
                window.draw(cx).clear(cx);
            })
            .unwrap();
            std::thread::sleep(std::time::Duration::from_millis(8));
        }
        let image = cx.capture_screenshot(window).unwrap();
        image
            .save(folder.join(format!("app-{}.png", now())))
            .unwrap();
        let left = std::time::Duration::from_millis(66).saturating_sub(began.elapsed());
        std::thread::sleep(left);
    };
    let act = |cx: &mut HeadlessAppContext, act: &dyn Fn(&mut Shell, &mut Context<Shell>)| {
        cx.update_window(window, |_, _, cx| {
            shell.update(cx, |shell, cx| {
                act(shell, cx);
                cx.notify();
            });
        })
        .unwrap();
    };
    let read = |cx: &mut HeadlessAppContext| {
        cx.update(|cx| {
            let shell = shell.read(cx);
            let talks = shell.talks.read(cx);
            let talk = talks.talk();
            (
                talk.is_some_and(|talk| talk.at_work()),
                talk.map_or(0, |talk| talk.done),
                talk.and_then(|talk| talk.asking.clone()),
            )
        })
    };
    let say = |cx: &mut HeadlessAppContext, words: &str| {
        let words = words.to_string();
        act(cx, &move |shell, cx| {
            let message = Message {
                words: words.clone(),
                pictures: vec![],
                request: None,
                job: None,
            };
            assert!(shell.talks.update(cx, |talks, cx| talks.say(message, cx)));
        });
    };
    // Until the agent rests, and a little longer for the eye.
    let fits = RefCell::new(0usize);
    let wait = |cx: &mut HeadlessAppContext, fit: bool| {
        let began = std::time::Instant::now();
        let mut fitted = !fit;
        loop {
            shoot(cx);
            let (at_work, done, _) = read(cx);
            if !fitted && done > 0 {
                fitted = true;
                let n = fits.replace_with(|n| *n + 1);
                std::fs::write(folder.join(format!("fit-{n}")), "").unwrap();
            }
            assert!(began.elapsed().as_secs() < 150, "the agent did not finish");
            if !at_work && began.elapsed().as_secs() >= 2 {
                break;
            }
        }
        (0..36).for_each(|_| shoot(cx));
    };

    let workspace = folder.join("work");
    std::fs::create_dir_all(&workspace).unwrap();
    act(&mut cx, &|shell, cx| {
        shell.settings.update(cx, |settings, cx| {
            settings.appearance = Appearance::Light;
            settings.workspace = Some(workspace.clone());
            settings.agent = Some(std::env::var("AGENT").unwrap_or("claude".into()));
            cx.notify();
        });
    });
    // Scena and the agents are looked for when the window opens.
    for _ in 0..400 {
        std::thread::sleep(std::time::Duration::from_millis(50));
        cx.run_until_parked();
        let ready = cx.update(|cx| {
            let (library, talks) = {
                let shell = shell.read(cx);
                (shell.library.clone(), shell.talks.clone())
            };
            let _ = library;
            talks.update(cx, |talks, cx| talks.choice(cx)).is_some()
        });
        if ready {
            break;
        }
    }
    // Without a window that is shown the library is not read: it is given what the app finds.
    let runtime = crate::agent::start_runtime().unwrap();
    let cli = runtime
        .block_on(crate::scena::Cli::find(crate::agent::path()))
        .unwrap();
    let listed = item(Kind::Canvas, canvas.id.as_u128(), "Photo sharing app", 0);
    act(&mut cx, &move |shell, cx| {
        shell.library.update(cx, |library, cx| {
            library.cli = Some(cli.clone());
            library.state = State::Ready;
            library.items = vec![listed.clone()];
            cx.notify();
        });
    });
    let beside = canvas.clone();
    act(&mut cx, &move |shell, cx| {
        shell.pretend(Some(beside.clone()), Some(String::new()), cx);
        shell
            .talks
            .update(cx, |talks, cx| talks.begin(Some(beside.clone()), cx));
    });
    mark("An empty canvas, and its conversation beside it");
    (0..30).for_each(|_| shoot(&mut cx));

    mark("Asked in the chat, a real agent draws on the canvas as it answers");
    say(
        &mut cx,
        "Draw the architecture of a photo sharing app: the clients, the backend and where photos are kept",
    );
    wait(&mut cx, true);

    mark("It changes what it drew, by the names it gave");
    say(
        &mut cx,
        "Make the API gateway red, and add a CDN that serves the photos",
    );
    wait(&mut cx, false);

    mark("Asked to check first, the agent asks, and one click answers");
    say(
        &mut cx,
        "I want to add a cache. Ask me where it should go before you draw it",
    );
    wait(&mut cx, false);
    if let (_, _, Some((_, choices))) = read(&mut cx) {
        (0..30).for_each(|_| shoot(&mut cx));
        mark("The answer goes to the agent, and the cache is drawn");
        say(&mut cx, &choices[0]);
        wait(&mut cx, false);
    }
    std::fs::write(folder.join("marks.tsv"), marks.borrow().join("\n")).unwrap();
}
