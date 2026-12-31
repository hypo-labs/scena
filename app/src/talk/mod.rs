//! The conversations: kept in a folder, any number at work at once, each beside the canvases
//! and artifacts it is about.

pub(crate) mod diff;
pub(crate) mod room;
pub(crate) mod rows;

pub use room::Said;
pub use rows::{Did, Row, Step, said};

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{Context as _, Result};
use futures::StreamExt as _;
use gpui::{App, AppContext as _, Context, Entity, EventEmitter, SharedString, Task};
use gpui_component::message_scroller::MessageScrollerState;
use serde::{Deserialize, Serialize};
use tori::CancelToken;
use yokai::chat::diagnose::{Diagnosis, Remedy};
use yokai::chat::store::{Kept, Store, Titled};
use yokai::chat::team::{self, Tasks, Team};
use yokai::chat::{Chat, Choice, Entry, Picture, Role};

use crate::agent::{self, Ahead, Catalog, Done, End, Heard, Order};
use crate::library::{Library, work};
use crate::page::{Eye, Selected};
use crate::scena::{
    self, Act, Asked, Echo, InTeam, Kind, Listener, Names, Place, Publish, Request, Seat, Signal,
    Subject,
};
use crate::settings::{Feedback, Persona, Settings, write_private};

/// What is known of a conversation besides what was said.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct About {
    /// What it is about, the latest first.
    pub subjects: Vec<Subject>,
    names: Names,
    faults: Option<String>,
    /// Answered, and not looked at since.
    pub fresh: bool,
    /// The part it plays on its canvas, when the person gave it one.
    pub part: Option<Part>,
}

/// The agent a conversation is on its canvas: what it is called there, and what it does.
/// People on the canvas see the name, and the agent is told both. It is one of the person's
/// agents as it was when it was chosen, and follows that agent when it is changed.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Part {
    pub name: String,
    pub does: String,
    /// Which of the person's agents it is.
    #[serde(default)]
    pub agent: Option<String>,
    /// It starts the other agents of its canvas.
    #[serde(default)]
    pub leads: bool,
}

impl From<&Persona> for Part {
    fn from(persona: &Persona) -> Self {
        Self {
            name: persona.name.clone(),
            does: persona.does.clone(),
            agent: Some(persona.id.clone()),
            leads: persona.leads,
        }
    }
}

impl Part {
    fn is_empty(&self) -> bool {
        self.name.trim().is_empty() && self.does.trim().is_empty()
    }

    /// What the agent is told: who it is, and which other agents the person has, in the
    /// words Yokai gives a member of `team`. `beside` are the agents on the same canvas. A
    /// part that is none of the person's agents is told only its own words.
    pub(crate) fn told(&self, team: &Team, beside: &[&str]) -> String {
        let known = self.agent.as_deref().and_then(|me| team.told(me, beside));
        known.unwrap_or_else(|| format!("# You are {}\n\n{}\n", self.name.trim(), self.does.trim()))
    }
}

/// Something to say: typed by the person, or a request they handed over.
#[derive(Clone, Debug, PartialEq)]
pub struct Message {
    pub words: String,
    pub pictures: Vec<Picture>,
    pub request: Option<Request>,
    /// The task this is, when another agent gave it.
    pub job: Option<u64>,
}

struct Turn {
    cancel: CancelToken,
    /// The agent is there.
    open: bool,
    /// Its first entry, and the first of its rows. What came before does not change.
    first: usize,
    base: usize,
    request: Option<Request>,
    job: Option<u64>,
    began: Instant,
    /// The person has more to say: the next message goes as soon as this one stops.
    hurry: bool,
}

pub struct Talk {
    kept: Kept,
    entries: Vec<Entry>,
    pub rows: Vec<Row>,
    pub scroller: Entity<MessageScrollerState>,
    turn: Option<Turn>,
    pub trouble: Option<Diagnosis>,
    pub queue: VecDeque<Message>,
    pub done: usize,
    /// What the agent asked the person, until they answer.
    pub asking: Option<(SharedString, Vec<SharedString>)>,
}

impl Talk {
    fn new(kept: Kept, cx: &mut Context<Talks>) -> Self {
        let entries = kept.chat.thread().entries().to_vec();
        let rows = rows::rows(&entries, usize::MAX);
        let scroller = cx.new(|cx| MessageScrollerState::new(rows.len(), cx));
        Self {
            kept,
            entries,
            rows,
            scroller,
            turn: None,
            trouble: None,
            queue: VecDeque::new(),
            done: 0,
            asking: None,
        }
    }

    pub fn at_work(&self) -> bool {
        self.turn.is_some()
    }

    /// One of the conversation's entries, for the rest of a step that a row only names.
    pub fn entry(&self, at: usize) -> Option<&Entry> {
        self.entries.get(at)
    }

    /// The plan of the turn that is running, as the agent last sent it.
    pub fn plan(&self) -> Option<Vec<(SharedString, yokai::chat::thread::PlanState)>> {
        let turn = self.turn.as_ref()?;
        let rows = self.rows.get(turn.base..)?;
        rows.iter().rev().find_map(|row| match row {
            Row::Plan(items) => Some(items.clone()),
            _ => None,
        })
    }

    /// What the agent is doing this moment, when it has a name: the step that is running.
    pub fn doing(&self) -> Option<SharedString> {
        let turn = self.turn.as_ref()?;
        match self.rows.get(turn.base..).and_then(<[Row]>::last) {
            Some(Row::Work {
                live: true, title, ..
            }) => Some(title.clone()),
            _ => None,
        }
    }

    /// How full the agent's context is, as it last said: tokens used, and how many fit.
    pub fn context(&self) -> Option<(u64, u64)> {
        (self.kept.chat.thread().context()).filter(|(_, size)| *size > 0)
    }

    /// What the agent is doing now, and for how long this turn has run. There is always
    /// something to say while it works: silence reads as a turn that hangs.
    pub fn status(&self) -> Option<(SharedString, Duration)> {
        let turn = self.turn.as_ref()?;
        let says: SharedString = match self.rows.get(turn.base..).and_then(<[Row]>::last) {
            _ if !turn.open => "Starting the agent".into(),
            Some(Row::Work { live: true, .. }) => "Working".into(),
            Some(Row::Agent {
                live: true,
                thinking: Some(_),
                ..
            }) => "Thinking".into(),
            Some(Row::Agent {
                live: true,
                text,
                changes,
                ..
            }) if text.is_empty() && *changes > 0 => match self.done {
                0 => "Changing what is open".into(),
                1 => "Changing what is open, 1 done".into(),
                n => format!("Changing what is open, {n} done").into(),
            },
            Some(Row::Agent { live: true, .. }) => "Writing".into(),
            Some(Row::Plan(_)) => "Planning".into(),
            _ => "Thinking".into(),
        };
        Some((says, turn.began.elapsed()))
    }

    /// The last thing the agent wrote, in a line: for a look at a conversation that is not
    /// in front.
    pub fn glimpse(&self) -> Option<SharedString> {
        let said = self.rows.iter().rev().find_map(|row| match row {
            Row::Agent { text, .. } if !text.trim().is_empty() => Some(text),
            _ => None,
        })?;
        let line = said.lines().rev().find(|line| !line.trim().is_empty())?;
        Some(line.trim().chars().take(200).collect::<String>().into())
    }

    pub fn choice(&self) -> &Choice {
        self.kept.chat.choice()
    }

    /// Draws the entries again, and tells the list only of the rows that differ.
    fn redraw(&mut self, cx: &mut Context<Talks>) {
        let (from, base, live) = match &self.turn {
            Some(turn) => (turn.first.min(self.entries.len()), turn.base, 0),
            None => (0, 0, usize::MAX),
        };
        let next = rows::rows_from(&self.entries[from..], live, from);
        let same = self.rows[base..]
            .iter()
            .zip(&next)
            .take_while(|(a, b)| a == b)
            .count();
        if same == next.len() && base + same == self.rows.len() {
            return;
        }
        let (old, new) = (base + same..self.rows.len(), next.len() - same);
        self.rows.truncate(base + same);
        self.rows.extend(next.into_iter().skip(same));
        self.scroller
            .update(cx, |list, cx| list.splice(old, new, cx));
    }
}

pub enum TalkEvent {
    /// The agent made or opened something in the conversation in front.
    Show(Subject),
    /// Something was drawn on a canvas that was empty.
    Drew,
    /// The lists changed: a title, who is at work, what was answered.
    Listed,
    /// Another conversation came to the front.
    Turned,
}

/// The conversations on disk, opened before there is a window to show them.
pub struct Shelf {
    store: Arc<Store>,
    about_file: PathBuf,
    titles: Vec<Titled>,
    about: HashMap<u64, About>,
    pictures: PathBuf,
    rooms: room::Rooms,
}

impl Shelf {
    pub fn open(folder: &Path) -> Result<Self> {
        let store = Arc::new(Store::open(folder.join("chats"))?);
        let titles = store.titles()?.chats;
        let about_file = folder.join("chats.json");
        let about = std::fs::read(&about_file)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        Ok(Self {
            store,
            about_file,
            titles,
            about,
            pictures: folder.join("pictures"),
            rooms: room::Rooms::open(&folder.join("rooms.json")),
        })
    }
}

pub struct Talks {
    store: Arc<Store>,
    about_file: PathBuf,
    /// Saves in the order they were asked for.
    save: futures::channel::mpsc::UnboundedSender<Kept>,
    _saving: Task<()>,
    pub titles: Vec<Titled>,
    pub about: HashMap<u64, About>,
    talks: HashMap<u64, Talk>,
    /// The one shown. None is a new one, which exists once something is said.
    pub front: Option<u64>,
    /// What a new conversation would be about.
    pub beside: Option<Subject>,
    /// Who answers in a new conversation.
    pick: Option<Choice>,
    /// Comments waiting for the person to hand them over.
    pub requests: Vec<Request>,
    /// The conversations that are present on a canvas, each an agent of its own there, in
    /// front or not, at work or not. None is the new conversation in front.
    seated: HashMap<Option<u64>, Seated>,
    /// The canvas the echoes that are added up belong to.
    echo_canvas: Option<Subject>,
    /// The session each conversation is seen under, the same for as long as the app runs.
    /// None is the new conversation, which keeps its session once something is said.
    seats: HashMap<Option<u64>, String>,
    /// The part given to the new conversation, kept until something is said in it.
    new_part: Option<Part>,
    /// The conversation a request was sent to, by the request's place in its queue.
    sent_to: Vec<(scena::Source, u64)>,
    /// How the listening stands, for the chat to show.
    pub link: Link,
    /// What people changed on the canvas, added up until it settles.
    heard: Echo,
    settling: Option<Task<()>>,
    /// Until when changes are taken to be the agent's own, after it worked.
    deaf_until: Instant,
    /// How many echoes in a row started work, with nothing said by the person in between.
    echoed: usize,
    /// An echo from a canvas others can change, until the person decides.
    pub echo_waiting: Option<Echo>,
    /// Files the agent wants on a canvas of an instance, until the person decides.
    pub publishing: Vec<Publish>,
    /// What the agents of each canvas told each other.
    rooms: room::Rooms,
    /// The tasks agents gave each other that are not reported back yet, and how many
    /// rounds of reports each conversation was woken by, as Yokai counts them.
    tasks: Tasks,
    /// A trial of the window starts no agent: what a turn would say is all that is kept.
    dry: bool,
    pub problem: Option<SharedString>,
    /// What is selected on the canvas that is open.
    pub selected: Vec<Selected>,
    /// The size of the page in the window.
    pub page: [f32; 2],
    /// Pictures the page that is open.
    pub eye: Option<Eye>,
    pictures: PathBuf,
    /// The agent called ahead: for which conversation, None for a new one, and with what choice.
    ahead: Option<(Option<u64>, Choice, Ahead)>,
    preparing: Option<Task<()>>,
    settings: Entity<Settings>,
    catalog: Entity<Catalog>,
    library: Entity<Library>,
}

/// A conversation present on a canvas: where, as whom, and how its listening stands.
struct Seated {
    canvas: Subject,
    seat: Seat,
    listener: Listener,
    link: Link,
    _task: Task<()>,
}

/// How many conversations besides the one in front stay present at once.
const SEATS: usize = 8;

/// A conversation at work beside the one in front, at a glance.
#[derive(Clone, Debug, PartialEq)]
pub struct Beside {
    pub id: u64,
    pub title: SharedString,
    pub agent: SharedString,
    pub status: SharedString,
    pub lasted: Duration,
    pub glimpse: Option<SharedString>,
}

/// How the conversation is tied to the canvas or artifact beside it.
#[derive(Clone, Debug, Default, PartialEq)]
pub enum Link {
    /// Nothing is listened to: nothing is open, or listening is turned off.
    #[default]
    Off,
    Joining,
    /// Scena hears this app. `seen` is whether the agent shows on the canvas under its name.
    Live {
        seen: bool,
    },
    /// It stopped. It is tried again every few seconds.
    Lost(SharedString),
}

/// Which conversation answers an echo: the one named for it while it is `there`, still kept
/// and about that canvas, else the one in front. One at a time, so that a change is answered
/// once.
fn answerer(named: Option<u64>, front: Option<u64>, there: impl Fn(&u64) -> bool) -> Option<u64> {
    named.filter(there).or(front)
}

/// How long the canvas is quiet before the agent is woken for what changed.
const SETTLED: Duration = Duration::from_secs(4);
/// How long after the agent worked a change is taken to be its own.
const OWN_CHANGES: Duration = Duration::from_secs(3);
/// How many echoes in a row start work before the person is asked to go on.
const ECHOES_IN_A_ROW: usize = 5;

impl EventEmitter<TalkEvent> for Talks {}

impl Talks {
    pub fn new(
        shelf: Shelf,
        settings: Entity<Settings>,
        catalog: Entity<Catalog>,
        library: Entity<Library>,
        cx: &mut Context<Self>,
    ) -> Self {
        let Shelf {
            store,
            about_file,
            titles,
            about,
            pictures,
            rooms,
        } = shelf;
        let (save, mut saves) = futures::channel::mpsc::unbounded::<Kept>();
        let kept_in = store.clone();
        let saving = cx.background_spawn(async move {
            while let Some(mut kept) = saves.next().await {
                if let Err(error) = kept_in.save(&mut kept) {
                    eprintln!("scena: {error:#}");
                }
            }
        });
        // Who may answer, and where Scena is, are found after the window opens.
        cx.observe(&catalog, |this, _, cx| {
            this.listen(cx);
            this.prepare(cx);
            cx.notify();
        })
        .detach();
        cx.observe(&library, |this, _, cx| this.listen(cx)).detach();
        cx.observe(&settings, |this, _, cx| {
            this.listen(cx);
            cx.notify();
        })
        .detach();
        Self {
            store,
            about_file,
            save,
            _saving: saving,
            titles,
            about,
            talks: HashMap::new(),
            front: None,
            beside: None,
            pick: None,
            requests: vec![],
            seated: HashMap::new(),
            echo_canvas: None,
            seats: HashMap::new(),
            new_part: None,
            sent_to: vec![],
            link: Link::Off,
            heard: Echo::default(),
            settling: None,
            deaf_until: Instant::now(),
            echoed: 0,
            echo_waiting: None,
            publishing: vec![],
            rooms,
            tasks: Tasks::default(),
            dry: false,
            problem: None,
            selected: vec![],
            page: [900., 700.],
            eye: None,
            pictures,
            ahead: None,
            preparing: None,
            settings,
            catalog,
            library,
        }
    }

    /// A conversation that says `entries`, for drawing. From `live` on it is at work.
    #[cfg(test)]
    pub fn stage(
        &mut self,
        words: &str,
        entries: Vec<Entry>,
        live: Option<usize>,
        cx: &mut Context<Self>,
    ) {
        let message = Message {
            words: words.into(),
            pictures: vec![],
            request: None,
            job: None,
        };
        let id = self.make(&message, cx).unwrap();
        let talk = self.talks.get_mut(&id).unwrap();
        talk.entries = entries;
        talk.rows = rows::rows(&talk.entries[..live.unwrap_or_default()], usize::MAX);
        let settled = talk.rows.len();
        talk.scroller.update(cx, |list, cx| list.reset(settled, cx));
        talk.turn = live.map(|first| Turn {
            cancel: CancelToken::new(),
            open: true,
            first,
            base: settled,
            request: None,
            job: None,
            // Long enough ago for the time to show in a picture of it.
            began: Instant::now() - Duration::from_secs(12),
            hurry: false,
        });
        talk.redraw(cx);
        self.turned(cx);
        self.link = Link::Live { seen: true };
    }

    /// From here on a turn starts no agent. A trial then says itself what the agent would.
    #[cfg(test)]
    pub fn rehearse(&mut self) {
        self.dry = true;
    }

    /// The agent of `id` writes `act` in its answer.
    #[cfg(test)]
    pub fn acts(&mut self, id: u64, act: Act, cx: &mut Context<Self>) {
        self.hear(id, vec![Heard::Act(act)], cx);
    }

    /// The turn of `id` ends with an answer.
    #[cfg(test)]
    pub fn ends(&mut self, id: u64, cx: &mut Context<Self>) {
        let chat = self.talks[&id].kept.chat.clone();
        let done = Done {
            chat,
            names: Names::default(),
            faults: None,
            end: End::Answered,
        };
        self.over(id, done, cx);
    }

    /// What `id` was last sent, as it is drawn.
    #[cfg(test)]
    pub fn last_row(&self, id: u64) -> Option<&Row> {
        self.talks.get(&id)?.rows.last()
    }

    #[cfg(test)]
    pub fn front_mut(&mut self) -> &mut Talk {
        self.talks.get_mut(&self.front.unwrap()).unwrap()
    }

    pub fn talk(&self) -> Option<&Talk> {
        self.talks.get(&self.front?)
    }

    /// A conversation that is loaded, whichever is in front.
    pub fn talk_of(&self, id: u64) -> Option<&Talk> {
        self.talks.get(&id)
    }

    pub fn title(&self) -> Option<&str> {
        let front = self.front?;
        self.titles
            .iter()
            .find(|t| t.id == front)
            .map(|t| t.title.as_str())
    }

    pub fn is_at_work(&self, id: u64) -> bool {
        self.talks.get(&id).is_some_and(Talk::at_work)
    }

    /// Who answers in the conversation in front.
    pub fn choice(&self, cx: &Context<impl Sized>) -> Option<Choice> {
        if let Some(talk) = self.talk() {
            return Some(talk.choice().clone());
        }
        self.pick.clone().or_else(|| {
            let settings = self.settings.read(cx);
            let agent = self.catalog.read(cx).usual(settings)?;
            Some(settings.choice(&agent))
        })
    }

    // ---- Going from one to another ----------------------------------------------------------

    /// A new conversation, about `subject` when something is open.
    pub fn begin(&mut self, subject: Option<Subject>, cx: &mut Context<Self>) {
        self.front = None;
        self.beside = subject;
        self.pick = None;
        self.turned(cx);
    }

    pub fn show(&mut self, id: u64, cx: &mut Context<Self>) {
        if let Err(error) = self.load(id, cx) {
            self.problem = Some(format!("{error:#}").into());
            cx.notify();
            return;
        }
        self.front = Some(id);
        let about = self.about.entry(id).or_default();
        about.fresh = false;
        self.beside = about.subjects.first().cloned();
        self.turned(cx);
    }

    /// Brings the conversation about `subject` to the front: the one there if it is about it,
    /// else the latest, else a new one.
    pub fn about(&mut self, subject: &Subject, cx: &mut Context<Self>) {
        let is_about = |id: u64| {
            self.about
                .get(&id)
                .is_some_and(|about| about.subjects.contains(subject))
        };
        let latest = || {
            let mut known: Vec<&Titled> = self
                .titles
                .iter()
                .filter(|t| !t.archived && is_about(t.id))
                .collect();
            known.sort_by_key(|t| std::cmp::Reverse(t.used));
            known.first().map(|t| t.id)
        };
        match self.front.filter(|id| is_about(*id)).or_else(latest) {
            Some(id) if self.front == Some(id) => {
                self.connect(id, subject.clone());
                self.beside = Some(subject.clone());
                self.turned(cx);
            }
            Some(id) => {
                self.connect(id, subject.clone());
                self.show(id, cx);
            }
            None => self.begin(Some(subject.clone()), cx),
        }
    }

    fn turned(&mut self, cx: &mut Context<Self>) {
        self.problem = None;
        self.listen(cx);
        self.prepare(cx);
        cx.emit(TalkEvent::Turned);
        self.listed(cx);
    }

    fn listed(&mut self, cx: &mut Context<Self>) {
        cx.emit(TalkEvent::Listed);
        cx.notify();
    }

    fn load(&mut self, id: u64, cx: &mut Context<Self>) -> Result<()> {
        if !self.talks.contains_key(&id) {
            let kept = self.store.load(id)?.context("that conversation is gone")?;
            self.talks.insert(id, Talk::new(kept, cx));
        }
        Ok(())
    }

    fn connect(&mut self, id: u64, subject: Subject) {
        let about = self.about.entry(id).or_default();
        about.subjects.retain(|known| *known != subject);
        about.subjects.insert(0, subject);
        about.subjects.truncate(12);
        self.save_about();
    }

    fn save_about(&self) {
        let kept = serde_json::to_vec(&self.about).map_err(anyhow::Error::from);
        if let Err(error) = kept.and_then(|bytes| write_private(&self.about_file, &bytes)) {
            eprintln!("scena: {error:#}");
        }
    }

    /// Calls the agent before it is asked anything, once the person stays somewhere: the first
    /// message then waits for no start. A new conversation has said nothing yet, so the agent
    /// called for one serves any other.
    fn prepare(&mut self, cx: &mut Context<Self>) {
        const STAYS: Duration = Duration::from_millis(400);
        let Some(choice) = self.choice(cx) else {
            return;
        };
        let of = self.front;
        let ready = |ahead: &(Option<u64>, Choice, Ahead)| ahead.0 == of && ahead.1 == choice;
        if self.ahead.as_ref().is_some_and(ready) || of.is_some_and(|id| self.is_at_work(id)) {
            return;
        }
        self.preparing = Some(cx.spawn(async move |this, cx| {
            cx.background_executor().timer(STAYS).await;
            let _ = this.update(cx, |this, cx| {
                if this.front != of || cfg!(test) {
                    return;
                }
                let folders = this.folders(cx);
                let mut chat = match this.talk() {
                    Some(talk) => talk.kept.chat.clone(),
                    None => new_chat(folders[0].clone(), choice.clone()),
                };
                chat.choose(this.catalog.read(cx).checked(choice.clone()));
                if std::fs::create_dir_all(&folders[0]).is_ok()
                    && let Some(ahead) = agent::prepare(chat, folders)
                {
                    this.ahead = Some((of, choice, ahead));
                }
            });
        }));
    }

    /// The page tells what is selected.
    pub fn select(&mut self, selected: Vec<Selected>, cx: &mut Context<Self>) {
        if self.selected != selected {
            self.selected = selected;
            cx.notify();
        }
    }

    fn folders(&self, cx: &Context<Self>) -> Vec<PathBuf> {
        let settings = self.settings.read(cx);
        std::iter::once(settings.workspace())
            .chain(settings.folders.iter().cloned())
            .collect()
    }

    // ---- Saying something -------------------------------------------------------------------

    /// Says something in the conversation in front. While its agent works, it waits its turn.
    /// False when nobody can answer: the words stay with the person.
    pub fn say(&mut self, message: Message, cx: &mut Context<Self>) -> bool {
        let id = match self.front {
            Some(id) => id,
            None => match self.make(&message, cx) {
                Ok(id) => id,
                Err(error) => {
                    self.problem = Some(format!("{error:#}").into());
                    cx.notify();
                    return false;
                }
            },
        };
        // The person spoke: echoes are counted anew.
        if !rows::is_echo(&message.words) {
            self.echoed = 0;
            self.tasks.heard(id);
        }
        if let Some(talk) = self.talks.get_mut(&id) {
            // Whatever they say answers what was asked.
            talk.asking = None;
            talk.queue.push_back(message);
        }
        self.next(id, cx);
        true
    }

    fn make(&mut self, message: &Message, cx: &mut Context<Self>) -> Result<u64> {
        let choice = self
            .choice(cx)
            .context("No coding agent was found on this Mac")?;
        let words = message
            .request
            .as_ref()
            .map_or(&message.words, |request| &request.text);
        let id = self.add(choice, words, cx)?;
        // The new conversation was seen on the canvas already: it stays the same agent.
        if let Some(seat) = self.seats.remove(&None) {
            self.seats.insert(Some(id), seat);
        }
        if let Some(part) = self.new_part.take() {
            self.about.entry(id).or_default().part = Some(part);
        }
        self.front = Some(id);
        if let Some(subject) = self.beside.clone() {
            self.connect(id, subject);
        }
        Ok(id)
    }

    /// A conversation that `choice` answers, named after its first `words`.
    fn add(&mut self, choice: Choice, words: &str, cx: &mut Context<Self>) -> Result<u64> {
        let folder = self.settings.read(cx).workspace();
        std::fs::create_dir_all(&folder)
            .with_context(|| format!("{} could not be made", folder.display()))?;
        let mut kept = self.store.add(new_chat(folder, choice))?;
        kept.title = title(words);
        let id = kept.id;
        self.titles.insert(
            0,
            Titled {
                id,
                title: kept.title.clone(),
                made: kept.made,
                used: kept.used,
                archived: false,
            },
        );
        self.talks.insert(id, Talk::new(kept, cx));
        Ok(id)
    }

    /// Takes the next message of `id`, when its agent is free.
    fn next(&mut self, id: u64, cx: &mut Context<Self>) {
        let Some(talk) = self.talks.get_mut(&id).filter(|talk| !talk.at_work()) else {
            return cx.notify();
        };
        let Some(message) = talk.queue.pop_front() else {
            return self.listed(cx);
        };
        let words = match &message.request {
            Some(request) => rows::words(request),
            None => message.words,
        };
        let (request, job) = (message.request, message.job);
        self.turn(id, Some((words, message.pictures)), request, job, cx);
    }

    fn turn(
        &mut self,
        id: u64,
        words: Option<(String, Vec<Picture>)>,
        request: Option<Request>,
        job: Option<u64>,
        cx: &mut Context<Self>,
    ) {
        self.seat_all(Some(id), cx);
        let settings = self.settings.read(cx);
        let (workspace, folders) = (settings.workspace(), settings.folders.clone());
        // The conversation in front is about what is on the screen now, whatever it was
        // about before: "this canvas" is the one the person looks at.
        let front = self.front == Some(id);
        if let Some(shown) = self.beside.clone().filter(|_| front) {
            let about = self.about.entry(id).or_default();
            if about.subjects.first() != Some(&shown) {
                self.connect(id, shown);
                self.save_about();
            }
        }
        let about = self.about.entry(id).or_default().clone();
        let subject = about.subjects.first().cloned();
        // On the canvas the agent is seen on, what it draws is drawn as that session.
        let session = self.seen_as(id);
        let cli = self.library.read(cx).cli.clone();
        let cli = cli.map(|cli| cli.as_agent(session));
        // The one called for this conversation, or for a new one that this has just become.
        let begun = self
            .talks
            .get(&id)
            .is_some_and(|talk| talk.entries.is_empty());
        let agent = self.talks.get(&id).map(|talk| talk.choice().agent.clone());
        let ahead = self.ahead.take_if(|(of, choice, _)| {
            (*of == Some(id) || of.is_none() && begun) && Some(&choice.agent) == agent.as_ref()
        });
        let ahead = ahead.map(|(.., ahead)| ahead);
        let part = self.part_told(id, cx);
        let in_team = self.in_team(id, job.is_some(), cx);
        let room = (about.part.as_ref().zip(subject.as_ref()))
            .filter(|(_, canvas)| canvas.kind == Kind::Canvas)
            .map(|(_, canvas)| self.rooms.told(canvas));
        let Some(talk) = self.talks.get_mut(&id) else {
            return;
        };
        let catalog = self.catalog.read(cx);
        let mut chat = talk.kept.chat.clone();
        chat.choose(catalog.checked(chat.choice().clone()));
        if let Some(mode) = catalog.mode(&chat.choice().agent) {
            chat = chat.with_session_option("Mode", mode);
        }
        if let (Some(cli), Some(request)) = (cli.clone(), request.clone()) {
            let begun = async move {
                scena::start(&cli, &request).await;
                Ok(())
            };
            cx.spawn(async move |_, _| work(begun).await).detach();
        }
        let order = Order {
            others: catalog.menu(&chat.choice().agent),
            chat,
            words: words.clone(),
            cli,
            asked: Asked {
                part,
                room,
                team: in_team,
                skill: subject
                    .as_ref()
                    .and_then(|canvas| settings.echoing(canvas))
                    .filter(|echoing| echoing.on && echoing.skill)
                    .map(|_| crate::settings::collaborate()),
                publish: settings.publish_freely
                    || subject
                        .as_ref()
                        .is_some_and(|canvas| settings.publishes.contains(canvas)),
                subject,
                place: self.library.read(cx).place.clone(),
                selected: match front {
                    true => self.selected.iter().map(|one| one.id.clone()).collect(),
                    false => vec![],
                },
                page: self.page,
                workspace,
                folders,
            },
            names: about.names,
            faults: about.faults,
            ahead,
            // The page in the window is that of the conversation in front.
            sight: self.eye.as_ref().filter(|_| front).map(|eye| eye()),
            pictures: self.pictures.clone(),
        };
        let cancel = CancelToken::new();
        let told = match self.dry {
            true => Ok(futures::channel::mpsc::unbounded().1),
            false => agent::run(order, cancel.clone()),
        };
        let mut told = match told {
            Ok(told) => told,
            Err(error) => {
                self.problem = Some(format!("{error:#}").into());
                return cx.notify();
            }
        };
        let (first, base) = (talk.entries.len(), talk.rows.len());
        // The message shows at once. The turn reports the same entry when it begins.
        if let Some((text, pictures)) = words {
            let pictures = pictures.into_iter().map(|picture| picture.path).collect();
            talk.entries.push(Entry::Person { text, pictures });
        }
        talk.trouble = None;
        talk.done = 0;
        talk.turn = Some(Turn {
            cancel,
            open: false,
            first,
            base,
            request,
            job,
            began: Instant::now(),
            hurry: false,
        });
        talk.redraw(cx);
        talk.scroller.update(cx, |list, cx| list.scroll_to_end(cx));
        cx.spawn(async move |this, cx| {
            // Whatever came since the last frame is drawn once.
            while let Some(heard) = told.next().await {
                let mut all = vec![heard];
                while let Ok(more) = told.try_recv() {
                    all.push(more);
                }
                if this.update(cx, |this, cx| this.hear(id, all, cx)).is_err() {
                    return;
                }
            }
        })
        .detach();
        self.tell_canvas(cx);
        self.listed(cx);
    }

    fn hear(&mut self, id: u64, all: Vec<Heard>, cx: &mut Context<Self>) {
        let mut over = None;
        for heard in all {
            let Some(talk) = self.talks.get_mut(&id) else {
                return;
            };
            match heard {
                Heard::Open => {
                    if let Some(turn) = &mut talk.turn {
                        turn.open = true;
                    }
                }
                Heard::Entry(at, entry) if at < talk.entries.len() => talk.entries[at] = entry,
                Heard::Entry(_, entry) => talk.entries.push(entry),
                Heard::Cut(at) => talk.entries.truncate(at),
                Heard::Act(Act::Show(subject)) => {
                    talk.done += 1;
                    self.connect(id, subject.clone());
                    self.library.update(cx, |library, cx| library.refresh(cx));
                    if self.front == Some(id) {
                        self.beside = Some(subject.clone());
                        cx.emit(TalkEvent::Show(subject));
                    }
                }
                Heard::Act(Act::Drew { count, fit }) => {
                    talk.done += count;
                    if fit && self.front == Some(id) {
                        cx.emit(TalkEvent::Drew);
                    }
                }
                Heard::Act(Act::Ask { question, choices }) => {
                    let choices = choices.into_iter().map(SharedString::from).collect();
                    talk.asking = Some((question.into(), choices));
                }
                Heard::Act(Act::Publish(publish)) => {
                    if !self.publishing.contains(&publish) {
                        self.publishing.push(publish);
                    }
                }
                Heard::Act(Act::Start { agent, task }) => {
                    talk.done += 1;
                    self.start(id, &agent, &task, cx);
                }
                Heard::Act(Act::Post(words)) => {
                    talk.done += 1;
                    self.post(id, &words, cx);
                }
                Heard::Act(Act::Failed { .. }) => {}
                Heard::Over(done) => over = Some(done),
            }
        }
        if let Some(talk) = self.talks.get_mut(&id) {
            talk.redraw(cx);
        }
        match over {
            Some(done) => self.over(id, *done, cx),
            None => cx.notify(),
        }
        self.tell_canvas(cx);
    }

    fn over(&mut self, id: u64, done: Done, cx: &mut Context<Self>) {
        let front = self.front == Some(id);
        let Some(talk) = self.talks.get_mut(&id) else {
            return;
        };
        // A model picked while the agent worked is for the next turn.
        let choice = talk.kept.chat.choice().clone();
        talk.kept.chat = done.chat;
        talk.kept.chat.choose(choice);
        talk.entries = talk.kept.chat.thread().entries().to_vec();
        let turn = talk.turn.take();
        let hurry = turn.as_ref().is_some_and(|turn| turn.hurry);
        // Once: an agent that is told again what it was told would go round.
        let own = turn.as_ref().and_then(|turn| talk.entries.get(turn.first));
        let echo = matches!(own, Some(Entry::Person { text, .. }) if rows::is_echo(text));
        let own = matches!(own, Some(Entry::Person { text, .. }) if rows::is_not_done(text));
        let not_done = done
            .faults
            .as_ref()
            .map_or(0, |faults| faults.lines().count());
        let job = turn.as_ref().and_then(|turn| turn.job);
        let request = turn.and_then(|turn| turn.request);
        talk.redraw(cx);
        let _ = self.save.unbounded_send(talk.kept.clone());

        let answered = matches!(done.end, End::Answered);
        let answer = said(&talk.kept.chat.thread().last_answer());

        // What the agent that started this one is told came of it.
        let report = match &done.end {
            End::Answered if answer.is_empty() => "Done, with nothing to report.".to_string(),
            End::Answered => answer.clone(),
            End::Stopped => "The person stopped it before it was done.".into(),
            End::Failed(diagnosis) => format!("It did not finish: {}.", diagnosis.title),
        };
        if let End::Failed(diagnosis) = done.end {
            talk.trouble = Some(diagnosis);
        }
        if let Some(kept) = self.titles.iter_mut().find(|t| t.id == id) {
            kept.used = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(kept.used, |now| now.as_secs());
        }
        let about = self.about.entry(id).or_default();
        about.names = done.names;
        about.faults = done.faults;
        about.fresh = answered && !front;
        self.save_about();
        if let Some(request) = request {
            match answered {
                true => self.settle(request, Some(answer), cx),
                // It was not answered: the person decides again.
                false => self.requests.push(request),
            }
        }
        self.seat_all(None, cx);
        // The canvas says once more what the agent just drew: that is not an echo.
        if self.is_beside(id) {
            self.deaf_until = Instant::now() + OWN_CHANGES;
            self.heard = Echo::default();
            self.settling = None;
            if echo && !answered {
                let says = "The agent did not finish answering an echo, so listening is paused.";
                self.pause_echoes(says.into(), cx);
            }
        }
        self.library.update(cx, |library, cx| library.refresh(cx));
        // Scena answered the agent too: what it refused goes back, and the agent corrects it
        // before the person has to ask.
        if answered && not_done > 0 && !own && !hurry {
            self.turn(id, Some((rows::not_done(not_done), vec![])), None, job, cx);
            return;
        }
        if let Some(job) = job {
            self.reported(job, id, &report, cx);
        }
        if answered && not_done > 0 {
            let says = match not_done {
                1 => "Scena could not make 1 of the changes.".to_string(),
                n => format!("Scena could not make {n} of the changes."),
            };
            self.problem = Some(says.into());
        }
        if answered || hurry {
            self.next(id, cx);
        }
        self.listed(cx);
    }

    /// Sends the answer back to where the request is, or only lets it go.
    fn settle(&mut self, request: Request, answer: Option<String>, cx: &mut Context<Self>) {
        let Some(cli) = self.library.read(cx).cli.clone() else {
            return;
        };
        let answer = answer.map(|answer| match answer.is_empty() {
            true => "Done.".into(),
            false => answer,
        });
        cx.spawn(async move |this, cx| {
            let sent =
                work(async move { scena::finish(&cli, &request, answer.as_deref()).await }).await;
            if let Err(error) = sent {
                let _ = this.update(cx, |this, cx| {
                    let why = format!("The reply did not reach Scena: {error:#}");
                    this.problem = Some(why.into());
                    cx.notify();
                });
            }
        })
        .detach();
    }

    // ---- While it works ---------------------------------------------------------------------

    pub fn stop(&mut self, id: u64, cx: &mut Context<Self>) {
        if let Some(turn) = self.talks.get(&id).and_then(|talk| talk.turn.as_ref()) {
            turn.cancel.cancel();
        }
        cx.notify();
    }

    /// Stops the answer so that what waits is said now.
    pub fn hurry(&mut self, cx: &mut Context<Self>) {
        let Some(id) = self.front else { return };
        let Some(talk) = self.talks.get_mut(&id) else {
            return;
        };
        match &mut talk.turn {
            Some(turn) => {
                turn.hurry = true;
                turn.cancel.cancel();
                cx.notify();
            }
            None => self.next(id, cx),
        }
    }

    /// Takes a waiting message back, to change it or to leave it.
    pub fn unqueue(&mut self, at: usize, cx: &mut Context<Self>) -> Option<Message> {
        let id = self.front?;
        let message = self.talks.get_mut(&id)?.queue.remove(at)?;
        if let Some(request) = &message.request {
            self.requests.push(request.clone());
        }
        cx.notify();
        Some(message)
    }

    /// Follows a way out of a turn that failed.
    pub fn remedy(&mut self, remedy: &Remedy, cx: &mut Context<Self>) {
        let Some(id) = self.front else { return };
        if let Remedy::Choose(choice) = remedy {
            self.pick(choice.clone(), cx);
        }
        match remedy {
            Remedy::Leave => {
                if let Some(talk) = self.talks.get_mut(&id) {
                    talk.trouble = None;
                }
                cx.notify();
            }
            _ => self.turn(id, None, None, None, cx),
        }
    }

    pub fn pick(&mut self, choice: Choice, cx: &mut Context<Self>) {
        match self.front.and_then(|id| self.talks.get_mut(&id)) {
            Some(talk) => {
                talk.kept.chat.choose(choice);
                let _ = self.save.unbounded_send(talk.kept.clone());
            }
            None => self.pick = Some(choice),
        }
        self.listen(cx);
        self.prepare(cx);
        cx.notify();
    }

    // ---- Requests from Scena ----------------------------------------------------------------

    /// Keeps every conversation that is alive present where it belongs: the one in front on
    /// what is open, and each other one on its canvas, whether it works or waits. Going from
    /// one conversation to another leaves them all where they are.
    fn listen(&mut self, cx: &mut Context<Self>) {
        self.follow_agents(cx);
        self.seat_all(None, cx);
    }

    /// The conversations that stay present, and where: `starting` is one whose work begins
    /// now. The most used come first, and only so many are kept at once.
    fn wanted(
        &mut self,
        starting: Option<u64>,
        cx: &mut Context<Self>,
    ) -> Vec<(Option<u64>, Subject, Seat)> {
        if !self.settings.read(cx).listen {
            return vec![];
        }
        let front = self.front;
        // Those with a role on the canvas that is open are there from the moment it opens.
        let open = self.beside.clone().filter(|open| open.kind == Kind::Canvas);
        let with_part: Vec<u64> = (self.about.iter())
            .filter(|(_, about)| about.part.is_some() && about.subjects.first() == open.as_ref())
            .map(|(id, _)| *id)
            .filter(|id| self.titles.iter().any(|t| t.id == *id && !t.archived))
            .collect();
        for id in with_part {
            let _ = self.load(id, cx);
        }
        let used = |id: &u64| {
            let titled = self.titles.iter().find(|titled| titled.id == *id);
            std::cmp::Reverse(titled.map_or(0, |titled| titled.used))
        };
        let mut alive: Vec<u64> = (self.talks.iter())
            .filter(|(id, _)| Some(**id) != front)
            .filter(|(id, _)| self.titles.iter().any(|t| t.id == **id && !t.archived))
            .map(|(id, _)| *id)
            .collect();
        // Those at work are never the ones left out.
        alive.sort_by_key(|id| {
            let works = self.is_at_work(*id) || Some(*id) == starting;
            (!works, used(id))
        });
        let mut wanted = vec![];
        // The one in front, on what is open: a canvas anywhere, or an artifact of this Mac,
        // whose requests are read from one queue.
        let here = self
            .beside
            .clone()
            .filter(|open| open.kind == Kind::Canvas || open.place == Place::Local);
        if let Some((open, choice)) = here.zip(self.choice(cx)) {
            wanted.push((front, open, agent::name(&choice.agent)));
        }
        for id in alive.into_iter().take(SEATS) {
            let canvas = self.about.get(&id).and_then(|about| about.subjects.first());
            let agent = self
                .talks
                .get(&id)
                .map(|talk| agent::name(&talk.choice().agent));
            if let Some((canvas, agent)) = canvas.cloned().zip(agent)
                && canvas.kind == Kind::Canvas
            {
                wanted.push((Some(id), canvas, agent));
            }
        }
        // One of them is told what people change on the canvas that is open.
        let answers = self.echo_answerer(cx);
        wanted
            .into_iter()
            .map(|(id, canvas, agent)| {
                let echoes = canvas.kind == Kind::Canvas
                    && Some(&canvas) == self.beside.as_ref()
                    && (id == answers || (answers.is_none() && id == front));
                let seat = Seat {
                    name: self.seat_name(id, &canvas, &agent),
                    session: self.seat(id),
                    echoes,
                };
                (id, canvas, seat)
            })
            .collect()
    }

    fn seat_all(&mut self, starting: Option<u64>, cx: &mut Context<Self>) {
        // A picture of the window stages the link without a Scena to listen to.
        if cfg!(test) && self.seated.is_empty() && self.link != Link::Off {
            return;
        }
        // Echoes that were adding up belong to the canvas that was open.
        if self.echo_canvas != self.beside {
            self.echo_canvas = self.beside.clone();
            self.heard = Echo::default();
            self.settling = None;
            self.echo_waiting = None;
            self.echoed = 0;
        }
        let wanted = self.wanted(starting, cx);
        let same = |id: &Option<u64>, seated: &Seated| {
            (wanted.iter()).any(|(at, canvas, seat)| {
                at == id && *canvas == seated.canvas && *seat == seated.seat
            })
        };
        self.seated.retain(|id, seated| same(id, seated));
        let cli = self.library.read(cx).cli.clone();
        if let (Some(cli), Ok(runtime)) = (cli, agent::start_runtime()) {
            for (id, canvas, seat) in wanted {
                if self.seated.contains_key(&id) {
                    continue;
                }
                let (listener, mut told) =
                    scena::listen(cli.clone(), canvas.clone(), seat.clone(), runtime);
                let task = cx.spawn(async move |this, cx| {
                    while let Some(signal) = told.next().await {
                        let heard = this.update(cx, |this, cx| this.signaled(id, signal, cx));
                        if heard.is_err() {
                            return;
                        }
                    }
                });
                let seated = Seated {
                    canvas,
                    seat,
                    listener,
                    link: Link::Joining,
                    _task: task,
                };
                self.seated.insert(id, seated);
            }
        }
        let front = self.seated.get(&self.front);
        self.link = front.map_or(Link::Off, |seated| seated.link.clone());
        self.tell_canvas(cx);
    }

    /// Who would be present where, as a trial reads it: the conversation, its canvas, its
    /// session and whether it is the one told what people change.
    #[cfg(test)]
    pub fn seats(&mut self, cx: &mut Context<Self>) -> Vec<(Option<u64>, Subject, String, bool)> {
        let mut seats: Vec<_> = (self.wanted(None, cx).into_iter())
            .map(|(id, canvas, seat)| (id, canvas, seat.session, seat.echoes))
            .collect();
        seats.sort_by_key(|(id, ..)| *id);
        seats
    }

    /// Whether a conversation is present on its canvas now.
    pub fn is_seated(&self, id: u64) -> bool {
        self.seated.contains_key(&Some(id))
    }

    /// The session a conversation is seen under on any canvas.
    fn seat(&mut self, id: Option<u64>) -> String {
        let new = || uuid::Uuid::new_v4().to_string();
        self.seats.entry(id).or_insert_with(new).clone()
    }

    /// The name a conversation has on a canvas: the agent's, and what it is about when the
    /// canvas has several, so that people there tell them apart.
    fn seat_name(&self, id: Option<u64>, canvas: &Subject, agent: &str) -> String {
        let is_about = |about: &About| about.subjects.first() == Some(canvas);
        let several = self.about.values().filter(|about| is_about(about)).count() > 1;
        // Its part says who it is there. Without one, what it is about does.
        if let Some(part) = self.part(id).filter(|part| !part.name.trim().is_empty()) {
            let short: String = part.name.trim().chars().take(28).collect();
            return format!("{agent} · {short}");
        }
        let title = id.and_then(|id| self.titles.iter().find(|titled| titled.id == id));
        match title.filter(|_| several) {
            Some(titled) => {
                let short: String = titled.title.chars().take(28).collect();
                format!("{agent} · {}", short.trim())
            }
            None => agent.to_string(),
        }
    }

    /// The part a conversation plays. None is asked for the new one.
    pub fn part(&self, id: Option<u64>) -> Option<&Part> {
        match id {
            Some(id) => self.about.get(&id)?.part.as_ref(),
            None => self.new_part.as_ref(),
        }
    }

    /// The conversation on what is open that is `agent`, if the person has one there.
    pub fn talk_as(&self, agent: &str) -> Option<u64> {
        let is = |id: u64| {
            let part = self.about.get(&id).and_then(|about| about.part.as_ref());
            part.and_then(|part| part.agent.as_deref()) == Some(agent)
        };
        let found = self.beside_it().into_iter().find(|titled| is(titled.id));
        found.map(|titled| titled.id)
    }

    /// A new conversation with one of the person's agents, about what is open. The coding
    /// agent it names answers, when this Mac has it.
    pub fn begin_as(&mut self, persona: &Persona, cx: &mut Context<Self>) {
        let beside = self.beside.clone();
        self.begin(beside, cx);
        self.new_part = Some(Part::from(persona));
        self.answer_as(persona, cx);
        self.listen(cx);
        cx.notify();
    }

    /// Makes the conversation in front one of the person's agents, or none.
    pub fn become_agent(&mut self, persona: Option<&Persona>, cx: &mut Context<Self>) {
        self.play(persona.map(Part::from).unwrap_or_default(), cx);
        if let Some(persona) = persona {
            self.answer_as(persona, cx);
        }
    }

    /// Lets the coding agent an agent names answer in the conversation in front.
    fn answer_as(&mut self, persona: &Persona, cx: &mut Context<Self>) {
        let installed = self.catalog.read(cx).agents.clone().unwrap_or_default();
        if let Some(engine) = persona.engine.clone().filter(|e| installed.contains(e)) {
            let choice = self.settings.read(cx).choice(&engine);
            self.pick(choice, cx);
        }
    }

    /// Conversations follow their agents: one that was renamed or told something else is
    /// that in every conversation that is it.
    fn follow_agents(&mut self, cx: &mut Context<Self>) {
        let personas = self.settings.read(cx).personas();
        let mut changed = false;
        for about in self.about.values_mut() {
            let Some(part) = about.part.as_mut() else {
                continue;
            };
            let now = part
                .agent
                .as_ref()
                .and_then(|id| personas.iter().find(|p| p.id == *id));
            let differs = |now: &&Persona| {
                (&now.name, &now.does, now.leads) != (&part.name, &part.does, part.leads)
            };
            if let Some(now) = now.filter(differs) {
                (part.name, part.does) = (now.name.clone(), now.does.clone());
                part.leads = now.leads;
                changed = true;
            }
        }
        if changed {
            self.save_about();
        }
    }

    /// Whether the conversation in front can still be given an agent. A conversation is the
    /// agent it began as: once something was said in it, its agent stays, so that what it
    /// did and what it does next are the work of one.
    pub fn can_choose_agent(&self) -> bool {
        self.talk()
            .is_none_or(|talk| talk.entries.is_empty() && !talk.at_work())
    }

    /// The conversations that are `agent`, on any canvas, the latest first: which, what it
    /// is called and whether it is at work.
    pub fn talks_as(&self, agent: &str) -> Vec<(u64, SharedString, bool)> {
        let is = |id: u64| {
            let part = self.about.get(&id).and_then(|about| about.part.as_ref());
            part.and_then(|part| part.agent.as_deref()) == Some(agent)
        };
        let mut found: Vec<&Titled> = (self.titles.iter())
            .filter(|titled| !titled.archived && is(titled.id))
            .collect();
        found.sort_by_key(|titled| std::cmp::Reverse(titled.used));
        (found.into_iter())
            .map(|titled| {
                let title: SharedString = titled.title.clone().into();
                (titled.id, title, self.is_at_work(titled.id))
            })
            .collect()
    }

    /// Gives the conversation in front its part. Empty takes it away. One that began
    /// keeps the part it has.
    pub fn play(&mut self, part: Part, cx: &mut Context<Self>) {
        if !self.can_choose_agent() {
            return;
        }
        let part = (!part.is_empty()).then_some(part);
        match self.front {
            Some(id) => {
                self.about.entry(id).or_default().part = part;
                self.save_about();
            }
            None => self.new_part = part,
        }
        // Its name on the canvas follows.
        self.listen(cx);
        cx.notify();
    }

    /// What a conversation is told of its part. One that leads is told every agent it can
    /// start. Another is told those the person has on the same canvas.
    fn part_told(&self, id: u64, cx: &App) -> Option<String> {
        let about = self.about.get(&id)?;
        let part = about.part.as_ref()?;
        let canvas = about.subjects.first();
        let beside: Vec<&str> = (self.about.iter())
            .filter(|(other, about)| **other != id && about.subjects.first() == canvas)
            .filter(|_| canvas.is_some())
            .filter(|(other, _)| self.titles.iter().any(|t| t.id == **other && !t.archived))
            .filter_map(|(_, about)| about.part.as_ref()?.agent.as_deref())
            .collect();
        Some(part.told(&self.settings.read(cx).team(), &beside))
    }

    // ---- Agents that work together: one starts others, and all share a room ---------------

    /// Where a conversation stands among the person's agents, for Yokai to check what it
    /// asks of them. `on_task` is whether another agent started it for what it does now.
    fn in_team(&self, id: u64, on_task: bool, cx: &App) -> InTeam {
        let me = self.part(Some(id)).and_then(|part| part.agent.clone());
        InTeam {
            team: self.settings.read(cx).team(),
            me: me.unwrap_or_default(),
            standing: self.tasks.standing(id, on_task),
        }
    }

    /// What a conversation is called among the agents: its part, else who answers in it.
    fn name_of(&self, id: u64) -> String {
        let part = self.part(Some(id)).map(|part| part.name.trim().to_string());
        let agent = || {
            let talk = self.talks.get(&id);
            talk.map_or("An agent".into(), |talk| agent::name(&talk.choice().agent))
        };
        part.filter(|name| !name.is_empty()).unwrap_or_else(agent)
    }

    /// The canvas a conversation works on.
    fn canvas_of(&self, id: u64) -> Option<Subject> {
        let canvas = self.about.get(&id)?.subjects.first()?;
        (canvas.kind == Kind::Canvas).then(|| canvas.clone())
    }

    /// The conversation `lead` asked for a task: `agent` gets it, in its conversation on the
    /// same canvas, or in a new one. What comes of it goes back to `lead`.
    fn start(&mut self, lead: u64, agent: &str, task: &str, cx: &mut Context<Self>) {
        let (Some(canvas), Some(persona)) =
            (self.canvas_of(lead), self.settings.read(cx).persona(agent))
        else {
            return;
        };
        let asks = self.name_of(lead);
        let said = Said::now(&asks, Some(&persona.name), task, room::Kind::Task);
        self.rooms.add(&canvas, said);
        let job = self.tasks.give(lead, &persona.member());
        match self.enlist(&persona, &canvas, lead, task, cx) {
            Ok(worker) => {
                let message = Message {
                    words: team::task(&asks, task),
                    pictures: vec![],
                    request: None,
                    job: Some(job),
                };
                if let Some(talk) = self.talks.get_mut(&worker) {
                    talk.queue.push_back(message);
                }
                self.next(worker, cx);
            }
            // The one that asked is told, as it is told of work that failed.
            Err(error) => {
                let report = format!("It could not be started: {error:#}.");
                self.reported(job, lead, &report, cx);
            }
        }
    }

    /// The conversation that is `persona` on `canvas`, besides `lead`: the one there is, or
    /// a new one, answered by the coding agent the persona names.
    fn enlist(
        &mut self,
        persona: &Persona,
        canvas: &Subject,
        lead: u64,
        task: &str,
        cx: &mut Context<Self>,
    ) -> Result<u64> {
        let is_it = |id: &u64| {
            let about = self.about.get(id);
            let part = about.and_then(|about| about.part.as_ref());
            *id != lead
                && about.and_then(|about| about.subjects.first()) == Some(canvas)
                && part.and_then(|part| part.agent.as_ref()) == Some(&persona.id)
        };
        let mut known: Vec<&Titled> = self.titles.iter().filter(|t| !t.archived).collect();
        known.sort_by_key(|t| std::cmp::Reverse(t.used));
        if let Some(id) = known.iter().map(|t| t.id).find(is_it) {
            self.load(id, cx)?;
            return Ok(id);
        }
        let settings = self.settings.read(cx);
        let catalog = self.catalog.read(cx);
        let installed = catalog.agents.clone().unwrap_or_default();
        let engine = persona.engine.clone().filter(|e| installed.contains(e));
        let engine = engine
            .or_else(|| catalog.usual(settings))
            .context("no coding agent was found on this Mac")?;
        let choice = settings.choice(&engine);
        let id = self.add(choice, task, cx)?;
        self.about.entry(id).or_default().part = Some(Part::from(persona));
        self.connect(id, canvas.clone());
        Ok(id)
    }

    /// A task is over. Once every agent `lead` started has reported, it is woken with all
    /// their reports at once.
    fn reported(&mut self, job: u64, worker: u64, report: &str, cx: &mut Context<Self>) {
        let Some(given) = self.tasks.report(job, report) else {
            return;
        };
        let (lead, name) = (given.from, given.member);
        if let Some(canvas) = self.canvas_of(worker).or_else(|| self.canvas_of(lead)) {
            let to = self.name_of(lead);
            let said = Said::now(&name, Some(&to), report, room::Kind::Report);
            self.rooms.add(&canvas, said);
        }
        self.report_back(lead, cx);
    }

    fn report_back(&mut self, lead: u64, cx: &mut Context<Self>) {
        let Some(round) = self.tasks.ready(lead) else {
            return cx.notify();
        };
        if self.load(lead, cx).is_err() {
            return;
        }
        let message = Message {
            words: team::reports(&round),
            pictures: vec![],
            request: None,
            job: None,
        };
        if let Some(talk) = self.talks.get_mut(&lead) {
            talk.queue.push_back(message);
        }
        self.next(lead, cx);
    }

    /// A line an agent leaves in the room of its canvas.
    fn post(&mut self, id: u64, words: &str, cx: &mut Context<Self>) {
        if let Some(canvas) = self.canvas_of(id) {
            let said = Said::now(&self.name_of(id), None, words, room::Kind::Post);
            self.rooms.add(&canvas, said);
            cx.notify();
        }
    }

    /// What the agents of the canvas that is open told each other.
    pub fn room(&self) -> &[Said] {
        let open = self
            .beside
            .as_ref()
            .filter(|open| open.kind == Kind::Canvas);
        open.map_or(&[], |canvas| self.rooms.of(canvas))
    }

    /// The person leaves a line in the room: every agent of the canvas reads it when it
    /// next works.
    pub fn tell_room(&mut self, words: &str, cx: &mut Context<Self>) {
        if let Some(canvas) = self.beside.clone().filter(|open| open.kind == Kind::Canvas) {
            let said = Said::now("The person", None, words, room::Kind::Post);
            self.rooms.add(&canvas, said);
            cx.notify();
        }
    }

    pub fn clear_room(&mut self, cx: &mut Context<Self>) {
        if let Some(canvas) = self.beside.clone() {
            self.rooms.clear(&canvas);
            cx.notify();
        }
    }

    /// The agents the conversation in front started that have not reported back yet.
    pub fn awaited(&self) -> Vec<SharedString> {
        let awaited = self.front.map(|lead| self.tasks.awaited(lead));
        let awaited = awaited.unwrap_or_default().into_iter();
        awaited.map(|name| name.to_string().into()).collect()
    }

    /// Lets go of the tasks a conversation that is gone gave or had.
    fn forget_jobs(&mut self, id: u64, cx: &mut Context<Self>) {
        // What it was given is reported first, so that the one that gave it does not wait.
        let had: Vec<u64> = (self.talks.get(&id).into_iter())
            .flat_map(|talk| talk.queue.iter().filter_map(|message| message.job))
            .collect();
        for job in had {
            self.reported(job, id, "Its conversation was closed before it began.", cx);
        }
        self.tasks.forget(id);
    }

    /// The conversation that answers the echoes of the canvas that is listened to: the one
    /// the person named, while it is still there and about this canvas, else the one in front.
    pub fn echo_answerer(&self, cx: &App) -> Option<u64> {
        let canvas = self.beside.as_ref()?;
        let named = self.settings.read(cx).echoing(canvas)?.talk;
        let there = |id: &u64| {
            let about = self.about.get(id).and_then(|about| about.subjects.first());
            let kept = self.titles.iter().any(|t| t.id == *id && !t.archived);
            kept && about == Some(canvas)
        };
        answerer(named, self.front, there)
    }

    /// The session a conversation's changes are made under, where it is seen on a canvas.
    fn seen_as(&self, id: u64) -> Option<String> {
        let seated = self.seated.get(&Some(id))?;
        Some(seated.seat.session.clone())
    }

    // ---- Echoes: what people change on the canvas, and the agent acting on it -----------

    /// The rule for the canvas that is listened to, when it is on.
    fn rule(&self, cx: &Context<Self>) -> Option<String> {
        // Someone is told what changes on the canvas that is open.
        let canvas = self.beside.as_ref()?;
        self.seated.values().find(|seated| seated.seat.echoes)?;
        let echoing = self.settings.read(cx).echoing(canvas)?;
        let rule = match (echoing.skill, echoing.rule.is_empty()) {
            // The skill says how. What the person wrote is added to it.
            (true, true) => rows::SKILL.to_string(),
            (true, false) => format!("{} Also: {}", rows::SKILL, echoing.rule),
            (false, _) => echoing.rule.clone(),
        };
        echoing.on.then_some(rule)
    }

    /// Whether the agent works beside the canvas that is listened to.
    fn busy_beside(&self) -> bool {
        (self.talks.iter()).any(|(id, talk)| talk.at_work() && self.is_beside(*id))
    }

    fn echoed(&mut self, echo: Echo, cx: &mut Context<Self>) {
        // What changes while the agent works, and just after, is its own doing.
        if self.rule(cx).is_none() || self.busy_beside() || Instant::now() < self.deaf_until {
            return;
        }
        self.heard.and(echo);
        if self.heard.is_empty() {
            self.settling = None;
            return;
        }
        // People change several things in a row. The agent is woken once they stop.
        self.settling = Some(cx.spawn(async move |this, cx| {
            cx.background_executor().timer(SETTLED).await;
            let _ = this.update(cx, |this, cx| this.settled(cx));
        }));
    }

    fn settled(&mut self, cx: &mut Context<Self>) {
        self.settling = None;
        let echo = std::mem::take(&mut self.heard);
        let Some(canvas) = &self.beside else {
            return;
        };
        if echo.is_empty() || self.rule(cx).is_none() {
            return;
        }
        // On this Mac the canvas is the person's own. Where others draw too, what they
        // change does not start work: the person decides, as with their requests.
        if canvas.place != Place::Local {
            let mut waiting = self.echo_waiting.take().unwrap_or_default();
            waiting.and(echo);
            self.echo_waiting = Some(waiting);
            return self.listed(cx);
        }
        if self.echoed >= ECHOES_IN_A_ROW {
            let says = format!(
                "The agent answered {ECHOES_IN_A_ROW} echoes in a row, so listening is \
                 paused. Turn it on again to go on."
            );
            return self.pause_echoes(says, cx);
        }
        self.act_on(echo, cx);
    }

    /// Starts work on an echo, in the conversation beside the canvas.
    pub fn act_on(&mut self, echo: Echo, cx: &mut Context<Self>) {
        let Some(rule) = self.rule(cx) else { return };
        self.echo_waiting = None;
        self.echoed += 1;
        let message = Message {
            words: rows::echo(&echo.title(), &echo.told(), &rule),
            pictures: vec![],
            request: None,
            job: None,
        };
        // One conversation answers, so that two do not act on the same change.
        match self.echo_answerer(cx).filter(|id| Some(*id) != self.front) {
            Some(id) => {
                if !self.talks.contains_key(&id) {
                    let _ = self.load(id, cx);
                }
                if let Some(talk) = self.talks.get_mut(&id) {
                    talk.queue.push_back(message);
                }
                self.next(id, cx);
            }
            None => {
                self.say(message, cx);
                // The one that answered first keeps answering, wherever the person goes.
                if let (Some(id), Some(canvas)) = (self.front, self.beside.clone()) {
                    self.settings.update(cx, |settings, cx| {
                        let unnamed = settings.echoing(&canvas).is_some_and(|e| e.talk.is_none());
                        if unnamed {
                            settings.echo_to(&canvas, Some(id));
                            cx.notify();
                        }
                    });
                }
            }
        }
        cx.notify();
    }

    /// Uploads a file the agent made to the instance of the canvas and places it there:
    /// the person said so. `always` lets the agent do the same on that canvas from now on.
    pub fn publish(&mut self, publish: &Publish, always: bool, cx: &mut Context<Self>) {
        let Some(cli) = self.library.read(cx).cli.clone() else {
            return;
        };
        self.publishing.retain(|other| other != publish);
        if always {
            let canvas = publish.canvas.clone();
            self.settings.update(cx, |settings, cx| {
                if !settings.publishes.contains(&canvas) {
                    settings.publishes.push(canvas);
                    cx.notify();
                }
            });
        }
        let sent = publish.clone();
        cx.spawn(async move |this, cx| {
            let done = work(async move { cli.publish(&sent).await }).await;
            let _ = this.update(cx, |this, cx| {
                match done {
                    Ok(()) => {
                        // The canvas says it once more: that is not an echo.
                        this.deaf_until = Instant::now() + OWN_CHANGES;
                        this.library.update(cx, |library, cx| library.refresh(cx));
                        cx.emit(TalkEvent::Drew);
                    }
                    Err(error) => {
                        this.problem = Some(format!("It was not published: {error:#}").into());
                    }
                }
                cx.notify();
            });
        })
        .detach();
        cx.notify();
    }

    pub fn keep_here(&mut self, publish: &Publish, cx: &mut Context<Self>) {
        self.publishing.retain(|other| other != publish);
        cx.notify();
    }

    pub fn let_echo_go(&mut self, cx: &mut Context<Self>) {
        self.echo_waiting = None;
        cx.notify();
    }

    /// Stops listening for echoes and says why. The rule is kept.
    fn pause_echoes(&mut self, says: String, cx: &mut Context<Self>) {
        let Some(canvas) = self.beside.clone() else {
            return;
        };
        self.settings.update(cx, |settings, cx| {
            if let Some(rule) = settings.echoing(&canvas).map(|e| e.rule.clone()) {
                settings.echo(&canvas, &rule, false);
                cx.notify();
            }
        });
        self.echoed = 0;
        self.problem = Some(says.into());
        cx.notify();
    }

    /// `of` is the conversation whose listener speaks.
    fn signaled(&mut self, of: Option<u64>, signal: Signal, cx: &mut Context<Self>) {
        let link = match signal {
            Signal::Request(request) => {
                // It was sent to this agent: it is for this conversation, wherever the
                // person is by the time they hand it over.
                if let Some(id) = of.or(self.front) {
                    self.sent_to.retain(|(source, _)| *source != request.source);
                    self.sent_to.push((request.source.clone(), id));
                }
                return self.arrived(*request, cx);
            }
            Signal::Echo(echo) => {
                // Only the canvas that is open is added up.
                let open =
                    self.seated.get(&of).map(|seated| &seated.canvas) == self.beside.as_ref();
                return if open {
                    self.echoed(echo, cx)
                };
            }
            Signal::Live(session) => Link::Live {
                seen: session.is_some(),
            },
            Signal::Lost(why) => Link::Lost(why.into()),
        };
        if let Some(seated) = self.seated.get_mut(&of) {
            seated.link = link.clone();
        }
        // The link the chat shows is that of the conversation in front.
        if of == self.front {
            self.link = link;
        }
        // A turn under way when the listening began again is still under way.
        self.tell_canvas(cx);
        cx.notify();
    }

    /// Whether `id` is a conversation about the canvas or artifact that is open.
    fn is_beside(&self, id: u64) -> bool {
        let about = self.about.get(&id).and_then(|about| about.subjects.first());
        self.beside.is_some() && self.beside.as_ref() == about
    }

    /// Says on each canvas what the agents there are doing, as the chat says it here. The
    /// one that answers echoes says that it listens while it waits.
    fn tell_canvas(&mut self, cx: &mut Context<Self>) {
        let listens = self.rule(cx).is_some();
        for (id, seated) in &self.seated {
            // Without the count, which would be said again at every change.
            let doing = id.and_then(|id| self.talks.get(&id)).and_then(Talk::status);
            let doing = doing.and_then(|(says, _)| says.split(',').next().map(String::from));
            let waits = (listens && seated.seat.echoes).then_some("Listening for echoes");
            seated.listener.doing(doing.as_deref().or(waits));
        }
    }

    fn arrived(&mut self, request: Request, cx: &mut Context<Self>) {
        let known = |other: &Request| other.source == request.source;
        let in_hand = self.talks.values().any(|talk| {
            talk.queue
                .iter()
                .filter_map(|m| m.request.as_ref())
                .any(known)
                || talk
                    .turn
                    .as_ref()
                    .and_then(|t| t.request.as_ref())
                    .is_some_and(known)
        });
        // Scena says a request again when the listening began again.
        if in_hand || self.requests.iter().any(known) {
            return;
        }
        let starts = self.settings.read(cx).feedback == Feedback::Start;
        self.requests.push(request.clone());
        // Only the person's own requests may start work without them.
        if starts && request.from.is_none() {
            self.hand_over(&request, cx);
        }
        self.listed(cx);
    }

    /// The person hands a request to the agent.
    pub fn hand_over(&mut self, request: &Request, cx: &mut Context<Self>) {
        let message = Message {
            words: String::new(),
            pictures: vec![],
            request: Some(request.clone()),
            job: None,
        };
        // To the conversation it was sent to, when that one is still here.
        let sent = (self.sent_to.iter()).find(|(source, _)| *source == request.source);
        let to = sent
            .map(|(_, id)| *id)
            .filter(|id| self.talks.contains_key(id));
        let said = match to.filter(|id| Some(*id) != self.front) {
            Some(id) => {
                if let Some(talk) = self.talks.get_mut(&id) {
                    talk.queue.push_back(message);
                }
                self.next(id, cx);
                true
            }
            None => self.say(message, cx),
        };
        if said {
            self.requests.retain(|other| other != request);
            self.sent_to.retain(|(source, _)| *source != request.source);
        }
        cx.notify();
    }

    /// Lets a request go. It stays in Scena, and is not sent to the agent again.
    pub fn dismiss(&mut self, request: &Request, cx: &mut Context<Self>) {
        self.requests.retain(|other| other != request);
        self.settle(request.clone(), None, cx);
        cx.notify();
    }

    // ---- Keeping them -----------------------------------------------------------------------

    pub fn archive(&mut self, id: u64, away: bool, cx: &mut Context<Self>) {
        if self.is_at_work(id) {
            return;
        }
        match self.store.archive(id, away) {
            Ok(_) => {
                self.forget_jobs(id, cx);
                if let Some(titled) = self.titles.iter_mut().find(|t| t.id == id) {
                    titled.archived = away;
                }
                self.talks.remove(&id);
                if self.front == Some(id) {
                    let beside = self.beside.clone();
                    self.begin(beside, cx);
                }
            }
            Err(error) => self.problem = Some(format!("{error:#}").into()),
        }
        self.listed(cx);
    }

    /// Deletes a conversation for good: what was said, and what was known about it.
    pub fn delete(&mut self, id: u64, cx: &mut Context<Self>) {
        if self.is_at_work(id) {
            return;
        }
        match self.store.delete(id) {
            Ok(_) => {
                self.forget_jobs(id, cx);
                self.titles.retain(|titled| titled.id != id);
                self.talks.remove(&id);
                self.about.remove(&id);
                self.save_about();
                if self.front == Some(id) {
                    let beside = self.beside.clone();
                    self.begin(beside, cx);
                }
            }
            Err(error) => self.problem = Some(format!("{error:#}").into()),
        }
        self.listed(cx);
    }

    /// The other conversations at work on what is open, each an agent of its own there:
    /// which, what it is called, what it does and for how long, and its last words.
    pub fn at_work_beside(&self) -> Vec<Beside> {
        let mut found: Vec<Beside> = (self.beside_it().into_iter())
            .filter(|titled| Some(titled.id) != self.front)
            .filter_map(|titled| {
                let talk = self.talks.get(&titled.id)?;
                let (status, lasted) = talk.status()?;
                Some(Beside {
                    id: titled.id,
                    // Its role tells it from the others better than what was first said.
                    title: match self.part(Some(titled.id)).map(|part| part.name.trim()) {
                        Some(name) if !name.is_empty() => name.to_string().into(),
                        _ => titled.title.clone().into(),
                    },
                    agent: agent::name(&talk.choice().agent).into(),
                    status,
                    lasted,
                    glimpse: talk.glimpse(),
                })
            })
            .collect();
        found.sort_by_key(|beside| beside.id);
        found
    }

    /// The conversations about what is open, the latest first. A canvas can have several.
    pub fn beside_it(&self) -> Vec<&Titled> {
        let Some(subject) = &self.beside else {
            return vec![];
        };
        let is_about = |id: u64| {
            let about = self.about.get(&id);
            about.is_some_and(|about| about.subjects.contains(subject))
        };
        let mut found: Vec<&Titled> = (self.titles.iter())
            .filter(|titled| !titled.archived && is_about(titled.id))
            .collect();
        found.sort_by_key(|titled| std::cmp::Reverse(titled.used));
        found
    }

    /// Ends every turn and stops listening, before the app closes.
    pub fn close(&mut self) {
        self.seated.clear();
        for turn in self.talks.values().filter_map(|talk| talk.turn.as_ref()) {
            turn.cancel.cancel();
        }
    }
}

/// The agent writes in its folders and nowhere else, which its sandbox sees to. What a turn
/// changed is seen in Scena, so it is not looked up in Git.
fn new_chat(folder: PathBuf, choice: Choice) -> Chat {
    Chat::new(folder, Role::Write, choice).with_artifacts(false)
}

fn title(words: &str) -> String {
    const LONG: usize = 60;
    let line = words.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() <= LONG {
        return if line.is_empty() {
            "New chat".into()
        } else {
            line
        };
    }
    let cut: String = line.chars().take(LONG - 1).collect();
    let whole = cut
        .rsplit_once(' ')
        .map_or(cut.as_str(), |(whole, _)| whole);
    format!("{whole}…")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_conversation_keeps_to_its_part() {
        let settings = Settings::default();
        let team = settings.team();
        let base = |id: &str| Part::from(&settings.persona(id).unwrap());
        let (architecture, prototype) = (base("architecture"), base("prototype"));
        assert_eq!(architecture.agent.as_deref(), Some("architecture"));
        // Alone on the canvas, it is told who it is and nothing of others.
        let alone = architecture.told(&team, &[]);
        assert!(alone.starts_with("# You are Architecture\n\nYou are the **architect**"));
        assert!(!alone.contains("other agents"));
        // Beside another, it is told what the other makes, in a line, and whose a request is.
        let beside = architecture.told(&team, &["prototype"]);
        assert!(beside.contains("- Prototype: You are the prototyper of this canvas. Make HTML"));
        assert!(
            !beside.contains("A prototype is done when") && !beside.contains("- Review"),
            "only its first line, and only who is beside it"
        );
        assert!(beside.contains("say which agent it is for") && !beside.contains("\"start\""));
        assert!(Part::default().is_empty() && !architecture.is_empty());
        // The one that leads is told every agent it can start, how, and when it hears back.
        let (lead, research) = (base("orchestrator"), base("research"));
        assert!(lead.leads && !research.leads);
        let leading = lead.told(&team, &[]);
        assert!(leading.contains("## The agents you can start\n\n- Research: You are the"));
        assert!(leading.contains("- Writing: ") && !leading.contains("- Orchestrator: "));
        assert!(leading.contains("{\"start\":\"Its name\",\"task\":"));
        assert!(leading.contains("reach you in one message") && !leading.contains("is yours"));
        // A part that is none of the person's agents is told its own words.
        let own = Part {
            name: "Palette".into(),
            does: "Choose the colors.".into(),
            ..Part::default()
        };
        assert_eq!(
            own.told(&team, &["prototype"]),
            "# You are Palette\n\nChoose the colors.\n"
        );
        let _ = prototype;
    }

    #[test]
    fn one_conversation_answers_the_echoes_of_a_canvas() {
        let all = |_: &u64| true;
        // The one the person named answers, wherever they are.
        assert_eq!(answerer(Some(7), Some(9), all), Some(7));
        assert_eq!(answerer(Some(7), None, all), Some(7));
        // Deleted, archived or moved to another canvas, it gives way to the one in front.
        assert_eq!(answerer(Some(7), Some(9), |_| false), Some(9));
        // None named: the one in front. Nobody there: nobody answers.
        assert_eq!(answerer(None, Some(9), all), Some(9));
        assert_eq!(answerer(None, None, all), None);
    }

    #[test]
    fn titles_are_short_and_whole() {
        assert_eq!(title("  A checkout\nflow "), "A checkout flow");
        assert_eq!(title(" "), "New chat");
        let long = title(&"word ".repeat(40));
        assert!(long.ends_with("word…") && long.chars().count() <= 60);
    }
}
