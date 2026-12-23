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
    let open = scena::folders(&asked);
    let more: Vec<&str> = [&asked.part, &asked.room, &open, &asked.skill]
        .map(Option::as_deref)
        .into_iter()
        .flatten()
        .collect();
    chat.instruct(scena::instructions(&scene, faults.as_deref(), &more));

    let before = chat.clone();
    let Asked {
        workspace,
        folders,
        place,
        publish,
        team,
        ..
    } = asked;
    let mut acts = cli.map(|cli| {
        Acts::new(cli, workspace.clone(), &folders, names.clone())
            .at(place.clone())
            .publishing(publish)
            .in_team(team)
    });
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
    use crate::scena::{Place, Seat, Signal, finish, listen, said_in_test};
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
        let canvas = cli.new_canvas(&trial_place(), "Trial").await.unwrap();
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
        // The third is an echo: a person adds a note, and the agent does what it was asked
        // to do about such changes, without being told in the chat.
        let asked = "Where are the photos kept?";
        let echo = crate::scena::Echo {
            added: vec![crate::scena::Seen {
                id: "asked".into(),
                kind: "note".into(),
                text: asked.into(),
            }],
            ..Default::default()
        };
        let rule = crate::talk::rows::SKILL;
        let asks = [
            "draw the architecture of a full stack application that clones instagram".to_string(),
            "make this one red and say in one line what it does".into(),
            crate::talk::rows::echo(&echo.title(), &echo.told(), rule),
        ];
        let (mut names, mut ahead) = (Names::default(), ahead);
        for (turn, words) in asks.into_iter().enumerate() {
            if turn == 2 {
                let board = cli.read_board(&canvas).await.unwrap();
                let note = serde_json::json!({
                    "id": "asked", "kind": "note", "x": -400, "y": -300, "w": 220, "h": 140,
                    "text": asked
                });
                let patch = serde_json::json!({
                    "version": board["version"], "put": [note], "remove": []
                });
                cli.apply(&canvas, &patch).await.unwrap();
            }
            let board = cli.read_board(&canvas).await.unwrap();
            let all = board["objects"].as_array().unwrap();
            let notes = all.iter().filter(|o| o["kind"] == "note").count();
            let one = all
                .iter()
                .find(|o| o["kind"] == "rect")
                .and_then(|o| o["id"].as_str());
            let selected: Vec<String> = match turn {
                2 => vec![],
                _ => one.into_iter().map(String::from).collect(),
            };
            let order = Order {
                chat,
                words: Some((words.clone(), vec![])),
                cli: Some(cli.clone()),
                asked: Asked {
                    subject: Some(canvas.clone()),
                    selected: selected.clone(),
                    page: [900., 700.],
                    place: trial_place(),
                    publish: std::env::var_os("SCENA_TRIAL_PUBLISH").is_some(),
                    skill: (turn == 2).then(crate::settings::collaborate),
                    part: None,
                    room: None,
                    team: Default::default(),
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
            if turn == 2 {
                let board = cli.read_board(&canvas).await.unwrap();
                let all = board["objects"].as_array().unwrap();
                let now = all.iter().filter(|o| o["kind"] == "note").count();
                assert!(now > notes, "it answered the note with one of its own");
                let kept = all.iter().any(|o| o["id"] == "asked" && o["text"] == asked);
                assert!(kept, "it left the person's note as it was");
            }
            (chat, names) = (done.chat, done.names);
        }
        println!("canvas {}", canvas.id);
    }

    /// One turn of a trial: what the agent did, how many things it drew, and how it ended.
    async fn one_turn(order: Order) -> (Done, Vec<Act>, usize) {
        let mut told = run(order, CancelToken::new()).unwrap();
        let (mut acts, mut count) = (vec![], 0);
        let done = loop {
            match told.next().await.unwrap() {
                Heard::Act(Act::Drew { count: more, .. }) => count += more,
                Heard::Act(act) => acts.push(act),
                Heard::Over(done) => break done,
                _ => {}
            }
        };
        if let End::Failed(why) = &done.end {
            panic!("{} {} {:?}", why.title, why.summary, why.detail);
        }
        (*done, acts, count)
    }

    /// SCENA_APP_CLI=… SCENA_PROFILE=… AGENT=claude cargo test a_real_team -- --ignored --nocapture
    ///
    /// The orchestrator is asked for something that takes a look at code, and starts the
    /// researcher. The researcher reads the folder the person opened, notes what it found
    /// with its source, and reports; with `WEB=1` it is also asked for what only the web has.
    /// The orchestrator then tells the person, from the report.
    #[tokio::test]
    #[ignore = "asks real agents"]
    async fn a_real_team_starts_research_and_brings_back_sources() {
        use crate::scena::InTeam;
        use crate::talk::room;
        use yokai::chat::team::{self, Report, Round, Standing};
        let agent = std::env::var("AGENT").unwrap_or("claude".into());
        let (cli, work) = scena().await;
        let canvas = cli.new_canvas(&trial_place(), "Team trial").await.unwrap();
        // A repository of the person's with one fact to find, outside the folder every
        // agent may use.
        let repo = tempfile::tempdir_in(env!("CARGO_MANIFEST_DIR")).unwrap();
        std::fs::create_dir_all(repo.path().join("server")).unwrap();
        let code = "//! Uploads.\n\n/// The largest file a person may send.\n\
                    pub const MAX_UPLOAD_BYTES: usize = 7 * 1024 * 1024;\n";
        std::fs::write(repo.path().join("server/upload.rs"), code).unwrap();

        // The person's agents as they come with the app.
        let agents = crate::settings::Settings::default().team();
        let standing = |me: &str, standing| InTeam {
            team: agents.clone(),
            me: me.into(),
            standing,
        };
        let (lead, research) = ("orchestrator", "research");
        let choice = Choice {
            agent,
            model: std::env::var("MODEL").ok(),
            effort: Some(std::env::var("EFFORT").unwrap_or("low".into())),
        };
        let chat = || Chat::new(work.path(), Role::Write, choice.clone()).with_artifacts(false);
        let mut rooms = room::Rooms::open(&work.path().join("rooms.json"));
        let order = |chat: Chat, words: String, part: String, team, room: String, names| Order {
            chat,
            words: Some((words, vec![])),
            cli: Some(cli.clone()),
            asked: Asked {
                subject: Some(canvas.clone()),
                page: [900., 700.],
                place: trial_place(),
                part: Some(part),
                room: Some(room),
                team,
                workspace: work.path().into(),
                folders: vec![repo.path().into()],
                ..Asked::default()
            },
            names,
            faults: None,
            others: Menu::default(),
            ahead: None,
            sight: None,
            pictures: work.path().join("pictures"),
        };

        // The person asks the one that leads.
        let asks = format!(
            "How large a file can a person upload, going by the code in {}? I want it on \
             this canvas.",
            repo.path().display()
        );
        let told = (agents.told(lead, &[]).unwrap(), rooms.told(&canvas));
        let free = standing(lead, Standing::Free);
        let leading = order(chat(), asks, told.0, free, told.1, Names::default());
        let (led, acts, _) = one_turn(leading).await;
        println!(
            "lead: {acts:?}\n  {}",
            crate::talk::said(&led.chat.thread().last_answer())
        );
        let task = acts.iter().find_map(|act| match act {
            Act::Start { agent, task } if agent == "research" => Some(task.clone()),
            _ => None,
        });
        let task = task.expect("it started the researcher");
        rooms.add(
            &canvas,
            room::Said::now("Orchestrator", Some("Research"), &task, room::Kind::Task),
        );

        // The researcher works in a conversation of its own, and its answer is its report.
        let mut tasks = vec![task];
        if std::env::var_os("WEB").is_some() {
            tasks.push(
                "Find on the web which HTTP status a server answers when an upload is too \
                 large, and note it on the canvas with its source."
                    .into(),
            );
        }
        let (mut talk, mut names, mut reports) = (chat(), Names::default(), vec![]);
        for task in tasks {
            let told = (agents.told(research, &[lead]).unwrap(), rooms.told(&canvas));
            let words = team::task("Orchestrator", &task);
            // Started by another, it starts none itself.
            let on_task = standing(research, Standing::OnTask);
            let (done, acts, count) =
                one_turn(order(talk, words, told.0, on_task, told.1, names)).await;
            let report = crate::talk::said(&done.chat.thread().last_answer());
            println!(
                "research: {count} drawn, {acts:?}, faults {:?}\n  {report}",
                done.faults
            );
            assert!(count > 0, "what it found is on the canvas");
            assert!(!acts.iter().any(|act| matches!(act, Act::Start { .. })));
            rooms.add(
                &canvas,
                room::Said::now(
                    "Research",
                    Some("Orchestrator"),
                    &report,
                    room::Kind::Report,
                ),
            );
            reports.push(report);
            (talk, names) = (done.chat, done.names);
        }
        let board = cli.read_board(&canvas).await.unwrap();
        let notes: Vec<&str> = (board["objects"].as_array().unwrap().iter())
            .filter_map(|object| object["text"].as_str())
            .collect();
        println!("on the canvas: {notes:?}");
        assert!(
            notes.iter().any(|note| note.contains("upload.rs")),
            "with its source"
        );
        assert!(reports[0].contains('7'), "{}", reports[0]);
        if let Some(web) = reports.get(1) {
            assert!(web.contains("413"), "{web}");
            assert!(
                notes
                    .iter()
                    .any(|note| note.contains("413") && note.contains("http"))
            );
        }

        // Told what came of it, the one that leads answers the person.
        let reports = (reports.into_iter())
            .map(|text| Report {
                member: "Research".into(),
                text,
            })
            .collect();
        let round = Round {
            reports,
            last: false,
        };
        let told = (agents.told(lead, &[]).unwrap(), rooms.told(&canvas));
        let free = standing(lead, Standing::Free);
        let (done, acts, _) = one_turn(order(
            led.chat,
            team::reports(&round),
            told.0,
            free,
            told.1,
            led.names,
        ))
        .await;
        let said = crate::talk::said(&done.chat.thread().last_answer());
        println!("lead, told: {acts:?}\n  {said}");
        assert!(said.contains('7'), "{said}");
        println!("canvas {}", canvas.id);
    }

    /// Where the trials make their canvas: this Mac, or the instance `SCENA_TRIAL_REMOTE`
    /// names, to try the same with a canvas that is somewhere else.
    fn trial_place() -> Place {
        match std::env::var("SCENA_TRIAL_REMOTE") {
            Ok(origin) => Place::Host(url::Url::parse(&origin).unwrap()),
            Err(_) => Place::Local,
        }
    }

    /// SCENA_APP_CLI=… SCENA_PROFILE=… cargo test a_comment_goes_round -- --ignored
    #[tokio::test]
    #[ignore = "needs a Scena of its own"]
    async fn a_comment_goes_round() {
        let (cli, _work) = scena().await;
        let canvas = cli.new_canvas(&trial_place(), "Round trip").await.unwrap();
        let seat = Seat {
            name: "Claude".into(),
            session: uuid::Uuid::new_v4().to_string(),
            echoes: true,
        };
        let (listener, mut told) = listen(
            cli.clone(),
            canvas.clone(),
            seat.clone(),
            start_runtime().unwrap(),
        );
        // A second conversation of the same person on the same canvas is another agent
        // there, under its own name, and hears only what is sent to it.
        let other = Seat {
            name: "Claude · Palette".into(),
            session: uuid::Uuid::new_v4().to_string(),
            echoes: false,
        };
        let (second, mut told_second) = listen(
            cli.clone(),
            canvas.clone(),
            other.clone(),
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
        assert_eq!(session, seat.session);
        let wait_second = tokio::time::timeout(wait, told_second.next());
        assert_eq!(
            wait_second.await.unwrap(),
            Some(Signal::Live(Some(other.session.clone())))
        );
        let board = cli.read_board(&canvas).await.unwrap();
        let mut seen: Vec<&str> = (board["presence"].as_array().unwrap().iter())
            .filter_map(|one| one["name"].as_str())
            .collect();
        seen.sort_unstable();
        assert_eq!(seen, ["Claude", "Claude · Palette"]);
        drop(second);

        // Each agent on the canvas is found by its session.
        let mine = |board: &serde_json::Value| {
            let all = board["presence"].as_array().cloned().unwrap_or_default();
            let found = all
                .into_iter()
                .find(|one| one["session"] == session.as_str());
            found.unwrap_or_default()
        };
        // What the agent is doing shows beside its name on the canvas, and goes when it ends.
        let doing = async |what: Option<&str>| {
            listener.doing(what);
            for _ in 0..50 {
                let board = cli.read_board(&canvas).await.unwrap();
                let shown = mine(&board)["activity"].as_str().unwrap_or("").to_string();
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
        let patch =
            serde_json::json!({"version": board["version"], "put": [note.clone()], "remove": []});
        let agent = cli.as_agent(Some(session.clone()));
        agent.apply(&canvas, &patch).await.unwrap();
        let board = cli.read_board(&canvas).await.unwrap();
        assert_eq!(mine(&board)["selection"][0], "n1", "{board}");
        // Every change to the canvas is told, whoever made it: the conversation knows which
        // were the agent's own. Something a person adds and edits comes as what they did.
        let Signal::Echo(echo) = next().await else {
            panic!("the change was not heard")
        };
        assert_eq!((echo.added.len(), echo.added[0].id.as_str()), (1, "n1"));
        let mut asks = note.clone();
        asks["text"] = "Why?".into();
        let version = cli.read_board(&canvas).await.unwrap()["version"].clone();
        let patch = serde_json::json!({"version": version, "put": [asks], "remove": []});
        cli.apply(&canvas, &patch).await.unwrap();
        let Signal::Echo(echo) = next().await else {
            panic!("the edit was not heard")
        };
        assert_eq!(echo.title(), "1 changed");
        assert_eq!(echo.told(), "- changed note n1: \"Why?\"\n");

        said_in_test::send(&cli, &canvas, &session, "Too small").await;
        let Signal::Comment(comment) = next().await else {
            panic!("the comment did not come")
        };
        assert_eq!(comment.text, "Too small");
        // Only on this Mac is a comment known to be the person's own. From an instance it
        // has a sender, and waits to be handed over.
        assert_eq!(comment.from.is_none(), trial_place() == Place::Local);
        finish(&cli, &comment, Some("Made it larger"))
            .await
            .unwrap();
        assert_eq!(said_in_test::statuses(&cli, &canvas).await, ["completed"]);
        drop(listener);
    }
}
