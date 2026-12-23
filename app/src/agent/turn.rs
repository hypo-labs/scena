//! One turn, off the window's thread: read what is open, say the message, carry out the lines
//! of the answer as they are written, and report everything over a channel.

use std::hash::{DefaultHasher, Hash as _, Hasher as _};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use anyhow::Result;
use futures::channel::mpsc::{UnboundedReceiver, unbounded};
use tori::{CancelToken, ProgressEvent};
use yokai::chat::commands::Commands;
use yokai::chat::diagnose::{self, Cause, Diagnosis, Menu, Remedy};
use yokai::chat::{Chat, Entry, Picture, Prepared, Reply, Thread, Update};

use super::{host, start_runtime};
use crate::scena::{self, Act, Acts, Asked, BLOCK, Cli, Names, Scene};

/// How long the lines of an answer are gathered before they are drawn.
const TOGETHER: Duration = Duration::from_millis(60);
/// How long a picture of the page may take.
const LOOK: Duration = Duration::from_millis(600);
/// Begins the name of a picture the app took, and the person did not send.
pub const SEEN: &str = "seen-";

/// An agent called before anything was said to it.
pub type Ahead = tokio::task::JoinHandle<Option<Prepared>>;
/// What the page looks like, as a JPEG.
pub type Sight = futures::channel::oneshot::Receiver<Option<Vec<u8>>>;

pub struct Order {
    pub chat: Chat,
    /// None answers what was said already: a turn that failed is tried again.
    pub words: Option<(String, Vec<Picture>)>,
    pub cli: Option<Cli>,
    pub asked: Asked,
    pub names: Names,
    /// The lines of the last answer that were not done.
    pub faults: Option<String>,
    pub others: Menu,
    pub ahead: Option<Ahead>,
    pub sight: Option<Sight>,
    /// Where pictures of the page are kept.
    pub pictures: PathBuf,
}

pub enum Heard {
    /// The agent is there, and reads.
    Open,
    Entry(usize, Entry),
    /// The agent began again: entries from here on are void.
    Cut(usize),
    Act(Act),
    Over(Box<Done>),
}

pub struct Done {
    pub chat: Chat,
    pub names: Names,
    pub faults: Option<String>,
    pub end: End,
}

pub enum End {
    Answered,
    Stopped,
    Failed(Diagnosis),
}

pub fn run(order: Order, cancel: CancelToken) -> Result<UnboundedReceiver<Heard>> {
    let (tell, told) = unbounded();
    start_runtime()?.spawn(async move {
        let say = |heard| drop(tell.unbounded_send(heard));
        let done = turn(order, cancel, &say).await;
        say(Heard::Over(Box::new(done)));
    });
    Ok(told)
}

async fn turn(order: Order, cancel: CancelToken, say: &(dyn Fn(Heard) + Send + Sync)) -> Done {
    let Order {
        mut chat,
        mut words,
        cli,
        asked,
        mut names,
        faults,
        others,
        ahead,
        sight,
        pictures,
    } = order;
    let began = SystemTime::now();
    // All that is waited for before the message goes is waited for at once.
    let (scene, ahead, sight) = tokio::join!(
        async {
            match &cli {
                Some(cli) => scena::scene(cli, &asked, &mut names).await,
                None => Scene::says("Scena cannot be reached now."),
            }
        },
        async { ahead?.await.ok().flatten() },
        async {
            tokio::time::timeout(LOOK, sight?)
                .await
                .ok()?
                .ok()
                .flatten()
        },
    );
    if let Some(ahead) = ahead {
        chat.adopt(ahead);
    }
    if let (Some((_, sent)), Some(sight)) = (&mut words, sight.filter(|_| scene.worth_seeing)) {
        sent.extend(seen(&sight, &pictures, &chat));
    }
    chat.instruct(scena::instructions(&scene, faults.as_deref()));

    let before = chat.clone();
    let Asked {
        workspace, folders, ..
    } = asked;
    let mut acts = cli.map(|cli| Acts::new(cli, workspace.clone(), &folders, names.clone()));
    let (line, mut lines) = tokio::sync::mpsc::unbounded_channel::<String>();
    let carrying_out = async {
        let mut faults = vec![];
        while let Some(first) = lines.recv().await {
            // Lines written together are drawn together, and none waits long.
            tokio::time::sleep(TOGETHER).await;
            let mut all = vec![first];
            while let Ok(more) = lines.try_recv() {
                all.push(more);
            }
            let done = match &mut acts {
                Some(acts) => acts.take(all).await,
                None => {
                    let why = || "Scena cannot be reached".to_string();
                    all.into_iter()
                        .map(|line| Act::Failed { line, why: why() })
                        .collect()
                }
            };
            for act in done {
                if let Act::Failed { line, why } = &act {
                    faults.push(format!("- {line}: {why}"));
                }
                say(Heard::Act(act));
            }
        }
        faults
    };
    let answering = async {
        let commands = Commands::new(BLOCK);
        let (mut reader, mut sent) = (commands.reader(), 0);
        let hear = |thread: &Thread, update: Update| match update {
            Update::Progress(ProgressEvent::SessionOpened { .. }) => say(Heard::Open),
            Update::Progress(_) => {}
            Update::Added(at) | Update::Changed(at) => {
                let Some(entry) = thread.entries().get(at) else {
                    return;
                };
                say(Heard::Entry(at, entry.clone()));
                if matches!(entry, Entry::Agent { .. }) {
                    let parted = reader.read(&thread.last_answer(), false);
                    for new in parted.lines.iter().skip(sent) {
                        let _ = line.send(new.clone());
                    }
                    sent = parted.lines.len().max(sent);
                }
            }
            Update::Cut(at) => {
                (reader, sent) = (commands.reader(), 0);
                say(Heard::Cut(at));
            }
        };
        let mut roots = vec![workspace.clone()];
        roots.extend(folders.iter().cloned());
        let reply = match host(&roots) {
            Ok(host) => match words {
                Some((words, pictures)) => {
                    chat.say_with(&host.connector, words, pictures, cancel, hear)
                        .await
                }
                None => chat.answer(&host.connector, cancel, hear).await,
            },
            Err(error) => Err(error),
        };
        if let Ok(Reply::Answered { text, .. }) = &reply {
            // The last line may have waited for its end.
            for rest in commands.part(text, true).lines {
                let _ = line.send(rest);
            }
        }
        drop(line);
        reply
    };
    let (reply, faults) = tokio::join!(answering, carrying_out);

    let end = match reply {
        Ok(Reply::Answered { .. }) => End::Answered,
        Ok(Reply::Stopped { .. }) => End::Stopped,
        Ok(Reply::Failed { summary }) => {
            End::Failed(diagnose::turn(&summary, chat.choice(), &others))
        }
        Err(error) => {
            // Nothing is known of where it broke: the conversation goes back to before.
            chat = before;
            End::Failed(Diagnosis {
                cause: Cause::Unknown,
                title: "The agent could not be started".into(),
                summary: format!("{error:#}"),
                detail: None,
                remedies: vec![("Try again".into(), Remedy::Retry)],
            })
        }
    };
    if let (End::Answered, Some(acts)) = (&end, &mut acts)
        && let Some(act) = acts.forgotten(began).await
    {
        say(Heard::Act(act));
    }
    Done {
        chat,
        names: acts.map_or(names, |acts| acts.names),
        faults: (!faults.is_empty()).then(|| faults.join("\n")),
        end,
    }
}

/// The picture of the page, unless the agent was sent the same one last.
fn seen(sight: &[u8], folder: &Path, chat: &Chat) -> Option<Picture> {
    let mut hasher = DefaultHasher::new();
    sight.hash(&mut hasher);
    let file = folder.join(format!("{SEEN}{:016x}.jpg", hasher.finish()));
    let shown = chat
        .transcript()
        .iter()
        .rev()
        .flat_map(|message| message.pictures.iter().rev());
    let last = shown.into_iter().find(|picture| is_seen(&picture.path));
    if last.is_some_and(|last| last.path == file) {
        return None;
    }
    std::fs::create_dir_all(folder).ok()?;
    crate::settings::write_private(&file, sight).ok()?;
    Picture::at(file)
}

pub fn is_seen(file: &Path) -> bool {
    file.file_name()
        .is_some_and(|name| name.to_string_lossy().starts_with(SEEN))
}

/// Starts the agent of a conversation ahead of its first message.
pub fn prepare(chat: Chat, folders: Vec<PathBuf>) -> Option<Ahead> {
    Some(start_runtime().ok()?.spawn(async move {
        let host = host(&folders).ok()?;
        chat.prepare(&host.connector).await
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scena::{Place, Signal, finish, listen, said_in_test};
    use futures::StreamExt as _;
    use yokai::chat::{Choice, Role};

    /// A Scena of its own, away from the person's: `SCENA_APP_CLI` names the program.
    async fn scena() -> (Cli, tempfile::TempDir) {
        assert!(
            std::env::var_os("SCENA_PROFILE").is_some(),
            "name a profile for the trial"
        );
        (
            Cli::find(crate::agent::path()).await.unwrap(),
            tempfile::tempdir().unwrap(),
        )
    }

    /// SCENA_APP_CLI=… SCENA_PROFILE=… AGENT=claude cargo test a_real_agent -- --ignored --nocapture
    ///
    /// Asks what a person asked on an empty canvas, and then about what they selected. `EFFORT`
    /// and `MODEL` choose how, `COLD=1` leaves out the call ahead.
    #[tokio::test]
    #[ignore = "asks a real agent"]
    async fn a_real_agent_draws_on_the_canvas_it_is_beside() {
        let agent = std::env::var("AGENT").unwrap_or("claude".into());
        let (cli, work) = scena().await;
        let canvas = cli.new_canvas(&Place::Local, "Trial").await.unwrap();
        let choice = Choice {
            agent,
            model: std::env::var("MODEL").ok(),
            effort: Some(std::env::var("EFFORT").unwrap_or("low".into())),
        };
        let mut chat = Chat::new(work.path(), Role::Write, choice).with_artifacts(false);
        let roots = vec![work.path().to_path_buf()];
        let ahead = match std::env::var_os("COLD") {
            Some(_) => None,
            None => {
                // The person opens the canvas, and writes for a while.
                let ahead = prepare(chat.clone(), roots);
                tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                ahead
            }
        };
        let asks = [
            "draw the architecture of a full stack application that clones instagram",
            "make this one red and say in one line what it does",
        ];
        let (mut names, mut ahead) = (Names::default(), ahead);
        for (turn, words) in asks.into_iter().enumerate() {
            let board = cli.read_board(&canvas).await.unwrap();
            let all = board["objects"].as_array().unwrap();
            let one = all
                .iter()
                .find(|o| o["kind"] == "rect")
                .and_then(|o| o["id"].as_str());
            let selected: Vec<String> = one.into_iter().map(String::from).collect();
            let order = Order {
                chat,
                words: Some((words.into(), vec![])),
                cli: Some(cli.clone()),
                asked: Asked {
                    subject: Some(canvas.clone()),
                    selected: selected.clone(),
                    page: [900., 700.],
                    workspace: work.path().into(),
                    folders: vec![],
                },
                names,
                faults: None,
                others: Menu::default(),
                ahead: ahead.take(),
                sight: None,
                pictures: work.path().join("pictures"),
            };
            let began = std::time::Instant::now();
            let mut told = run(order, CancelToken::new()).unwrap();
            let (mut first, mut count, mut tools) = (None, 0, vec![]);
            let done = loop {
                match told.next().await.unwrap() {
                    Heard::Act(Act::Drew { count: more, .. }) => {
                        first.get_or_insert(began.elapsed());
                        count += more;
                    }
                    Heard::Act(act) => println!("{act:?}"),
                    Heard::Entry(_, Entry::Tool(tool)) => tools.push(tool.title),
                    Heard::Over(done) => break done,
                    _ => {}
                }
            };
            if let End::Failed(why) = &done.end {
                panic!("{} {} {:?}", why.title, why.summary, why.detail);
            }
            let said = crate::talk::said(&done.chat.thread().last_answer());
            tools.dedup();
            println!(
                "{words}\n  first change {first:.1?}, all {:.1?}, {count} changes, tools {tools:?}, faults {:?}\n  {said}",
                began.elapsed(),
                done.faults
            );
            assert!(count > 0);
            if turn == 1 {
                let board = cli.read_board(&canvas).await.unwrap();
                let all = board["objects"].as_array().unwrap();
                let one = all
                    .iter()
                    .find(|o| o["id"] == selected[0].as_str())
                    .unwrap();
                assert_eq!(one["color"], "#e03131", "it changed what was selected");
            }
            (chat, names) = (done.chat, done.names);
        }
        println!("canvas {}", canvas.id);
    }

    /// SCENA_APP_CLI=… SCENA_PROFILE=… cargo test a_comment_goes_round -- --ignored
    #[tokio::test]
    #[ignore = "needs a Scena of its own"]
    async fn a_comment_goes_round() {
        let (cli, _work) = scena().await;
        let canvas = cli.new_canvas(&Place::Local, "Round trip").await.unwrap();
        let (listener, mut told) = listen(
            cli.clone(),
            canvas.clone(),
            "Claude".into(),
            start_runtime().unwrap(),
        );
        let wait = std::time::Duration::from_secs(20);
        let mut next = async || {
            tokio::time::timeout(wait, told.next())
                .await
                .unwrap()
                .unwrap()
        };
        // First it says that Scena hears it, and under which session the agent is seen.
        let Signal::Live(Some(session)) = next().await else {
            panic!("the listener did not join")
        };
        assert_eq!(said_in_test::session(&cli, &canvas).await, session);

        // What the agent is doing shows beside its name on the canvas, and goes when it ends.
        let doing = async |what: Option<&str>| {
            listener.doing(what);
            for _ in 0..50 {
                let board = cli.read_board(&canvas).await.unwrap();
                let shown = board["presence"][0]["activity"].as_str().unwrap_or("");
                if shown == what.unwrap_or("") {
                    return;
                }
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            }
            panic!("the canvas does not show {what:?}");
        };
        doing(Some("Thinking")).await;
        doing(None).await;

        // What is drawn as the agent is selected under its session, where people look for it.
        let board = cli.read_board(&canvas).await.unwrap();
        let note = serde_json::json!({
            "id": "n1", "kind": "note", "x": 0, "y": 0, "w": 200, "h": 120, "text": "Seen"
        });
        let patch = serde_json::json!({"version": board["version"], "put": [note], "remove": []});
        let agent = cli.as_agent(Some(session.clone()));
        agent.apply(&canvas, &patch).await.unwrap();
        let board = cli.read_board(&canvas).await.unwrap();
        assert_eq!(board["presence"][0]["selection"][0], "n1", "{board}");

        said_in_test::send(&cli, &canvas, &session, "Too small").await;
        let Signal::Comment(comment) = next().await else {
            panic!("the comment did not come")
        };
        assert_eq!((comment.text.as_str(), &comment.from), ("Too small", &None));
        finish(&cli, &comment, Some("Made it larger"))
            .await
            .unwrap();
        assert_eq!(said_in_test::statuses(&cli, &canvas).await, ["completed"]);
        drop(listener);
    }
}
