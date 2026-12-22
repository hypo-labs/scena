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
use super::{Assets, Shell, bind};
use crate::library::State;
use crate::page::Selected;
use crate::scena::{Comment, Item, Kind, Place, Source, Subject};
use crate::settings::Shared;
use crate::talk::{Message, Shelf};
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
            model: None,
            tokens: None,
            cost_usd: None,
            seconds: 74.,
            error: None,
            artifacts: vec![],
        }),
        person("[From Scena] Lin on Pay button\nThis is easy to miss on a phone"),
        tool("Edit checkout-one-page.html", ToolState::Running),
    ]
}

fn comment(from: Option<&str>, text: &str) -> Comment {
    Comment {
        source: Source::Thread(text.into()),
        place: Place::Local,
        from: from.map(Into::into),
        about: "Order summary".into(),
        text: text.into(),
        context: String::new(),
    }
}

/// The app's window, drawn and not shown, with its data in `folder`.
fn open(folder: &Path) -> (HeadlessAppContext, AnyWindowHandle, Entity<Shell>) {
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
        .open_window(size(px(1280.), px(820.)), move |window, cx| {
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
        step("2-with-a-selection", &|shell, _, cx| {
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
        step("3-everything-waits", &|shell, _, cx| {
            shell.chat.update(cx, |chat, _| {
                chat.outside = Some("/Users/Shared/shop/checkout.html".into());
            });
            shell.talks.update(cx, |talks, cx| {
                talks.inbox = vec![
                    comment(None, "Say what shipping costs before the last step"),
                    comment(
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
                    comment: None,
                });
                cx.notify();
            });
        });
        step("4-it-failed", &|shell, _, cx| {
            shell.chat.update(cx, |chat, _| chat.outside = None);
            shell.talks.update(cx, |talks, cx| {
                talks.inbox.clear();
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
        for (name, tab) in [
            ("5-agent", Tab::Agent),
            ("6-connections", Tab::Connections),
            ("7-general", Tab::General),
        ] {
            step(name, &|shell, _, cx| {
                shell.settings.update(cx, |settings, _| {
                    settings.hosts = vec![url::Url::parse("https://reviews.example.org/").unwrap()];
                    let url = url::Url::parse("http://100.64.0.2:4100/boards/x").unwrap();
                    settings.shared = vec![Shared {
                        title: "Canvas on 100.64.0.2:4100".into(),
                        url,
                    }];
                });
                shell
                    .preferences
                    .update(cx, |preferences, _| preferences.tab = tab);
                shell.sidebar.update(cx, |sidebar, cx| {
                    sidebar.preferring = true;
                    cx.notify();
                });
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
            shell.sidebar.update(cx, |sidebar, cx| {
                sidebar.preferring = false;
                cx.notify();
            });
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
            shell
                .sidebar
                .update(cx, |sidebar, _| sidebar.preferring = false);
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
