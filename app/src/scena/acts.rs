//! What the agent asks of Scena, one JSON object to a line in its answer. Each line is a
//! request from a language model: every field is checked, files must lie in folders the person
//! gave the agent, and only what the agent added itself can be taken away.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::path::{Component, Path, PathBuf};
use std::time::SystemTime;

use anyhow::{Context as _, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use uuid::Uuid;
use yokai::chat::team::{Request, Standing, Team};

use super::{Cli, Place, Subject};

/// Around what a frame holds, and between things that are placed for the agent.
const INSIDE: f64 = 40.;
const BETWEEN: f64 = 180.;
/// Between two things stacked in a frame: room for an arrow from one to the other and its
/// label.
const STACKED: f64 = 72.;
/// Over a frame, for its name.
const NAME: f64 = 60.;
/// How an arrow is routed. A Scena older than the app does not know it.
const STYLE: &str = "style";
const NO_CANVAS: &str = "no canvas is open: make one first";
const TEAM_CANVAS: &str = "agents work together on a canvas: make one first";
const TITLE: usize = 120;
const NOTE: usize = 4_000;
/// A canvas is wide, not endless.
const FAR: f64 = 200_000.;
/// How many objects are given names when a canvas is read.
pub const NAMED: usize = 150;
/// The colors of Scena's own palette, by name.
pub const COLORS: [(&str, &str); 6] = [
    ("brown", "#593628"),
    ("red", "#e03131"),
    ("green", "#2f9e44"),
    ("blue", "#1971c2"),
    ("orange", "#f08c00"),
    ("purple", "#9c36b5"),
];

/// The canvas a conversation works on and what the agent calls the things there.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Names {
    pub canvas: Option<Subject>,
    objects: BTreeMap<String, String>,
    /// Objects the agent added: those it may also remove.
    own: BTreeSet<String>,
}

impl Names {
    /// Turns to a canvas. The names of another do not carry over.
    pub fn turn_to(&mut self, canvas: &Subject) {
        if self.canvas.as_ref() != Some(canvas) {
            *self = Self {
                canvas: Some(canvas.clone()),
                ..Self::default()
            };
        }
    }

    /// Leaves the canvas, for an artifact that is open alone.
    pub fn leave(&mut self) {
        *self = Self::default();
    }

    /// The name of an object, given now if it had none.
    pub fn name(&mut self, id: &str, kind: &str) -> String {
        if let Some((name, _)) = self.objects.iter().find(|(_, known)| *known == id) {
            return name.clone();
        }
        let name = (1..)
            .map(|n| format!("{kind}-{n}"))
            .find(|name| !self.objects.contains_key(name))
            .unwrap_or_default();
        self.objects.insert(name.clone(), id.into());
        name
    }

    fn id(&self, name: &str) -> Result<String> {
        self.objects
            .get(name)
            .cloned()
            .with_context(|| format!("nothing here is called {name}"))
    }

    fn added(&mut self, name: Option<&str>, kind: &str, id: String) {
        self.own.insert(id.clone());
        match name.filter(|name| !name.is_empty()) {
            Some(name) => drop(self.objects.insert(name.into(), id)),
            None => drop(self.name(&id, kind)),
        }
    }
}

/// What came of a line.
#[derive(Clone, Debug, PartialEq)]
pub enum Act {
    /// Something to look at: a new artifact, or a canvas that was made.
    Show(Subject),
    /// So many things changed on the canvas. `fit` when it was empty before this answer: what
    /// is drawn is then brought into view.
    Drew {
        count: usize,
        fit: bool,
    },
    /// A question for the person, with the answers the agent can go on from.
    Ask {
        question: String,
        choices: Vec<String>,
    },
    /// A file the agent wants on a canvas of an instance. Placing it there uploads it, so
    /// it waits for the person to say so.
    Publish(Publish),
    /// A task for another of the person's agents on this canvas, by its id.
    Start {
        agent: String,
        task: String,
    },
    /// Something for the room all agents of this canvas read.
    Post(String),
    Failed {
        line: String,
        why: String,
    },
}

/// A file to upload to an instance and place on one of its canvases.
#[derive(Clone, Debug, PartialEq)]
pub struct Publish {
    pub file: PathBuf,
    pub canvas: Subject,
    pub spot: [f64; 2],
    pub sides: [f64; 2],
}

/// Where a conversation stands among the person's agents: the agents there are, which of
/// them it is, and whether it may start others now.
#[derive(Clone, Debug)]
pub struct InTeam {
    pub team: Team,
    /// The agent this conversation is. Empty when it is none of them.
    pub me: String,
    pub standing: Standing,
}

impl Default for InTeam {
    fn default() -> Self {
        Self {
            team: Team::default(),
            me: String::new(),
            standing: Standing::Free,
        }
    }
}

/// The canvas as last read, to change it without asking for it before every line.
#[derive(Default)]
struct Board {
    version: u64,
    objects: BTreeMap<String, Map<String, Value>>,
}

impl Board {
    fn of(read: &Value) -> Self {
        let objects = read["objects"].as_array().into_iter().flatten();
        Self {
            version: read["version"].as_u64().unwrap_or_default(),
            objects: objects
                .filter_map(|o| Some((o["id"].as_str()?.to_string(), o.as_object()?.clone())))
                .collect(),
        }
    }

    /// `[x, y, width, height]` on the canvas. What is in a frame is kept by its place in it.
    fn bounds(&self, id: &str) -> Option<[f64; 4]> {
        let object = self.objects.get(id)?;
        let side = |key: &str| object.get(key).and_then(Value::as_f64).unwrap_or(0.);
        let [x, y] = self.origin(object);
        Some([x + side("x"), y + side("y"), side("w"), side("h")])
    }

    /// Where the place of an object is counted from.
    fn origin(&self, object: &Map<String, Value>) -> [f64; 2] {
        let frame = object.get("frame").and_then(Value::as_str);
        let frame = frame.and_then(|frame| self.objects.get(frame));
        ["x", "y"].map(|key| frame.and_then(|f| f.get(key)?.as_f64()).unwrap_or(0.))
    }

    /// The next place in a frame: under what it holds. With it, how tall the frame has to be.
    fn next_in(&self, frame: &str) -> Option<([f64; 3], f64)> {
        let [x, y, w, _] = self.bounds(frame)?;
        let held = self
            .objects
            .iter()
            .filter(|(_, object)| object.get("frame").and_then(Value::as_str) == Some(frame))
            .filter_map(|(id, _)| self.bounds(id));
        let under = held
            .map(|[_, top, _, tall]| top + tall + STACKED)
            .fold(y + INSIDE, f64::max);
        Some(([x + INSIDE, under, w - 2. * INSIDE], under - y))
    }

    /// A place clear of everything: right of it all, level with the top.
    fn free(&self) -> [f64; 2] {
        // A title is wide and lies over the rest: what comes next goes under it.
        let all = self
            .objects
            .iter()
            .filter(|(_, object)| object["kind"] != "text");
        let all = all.filter_map(|(id, _)| self.bounds(id));
        let (right, top) = all.fold((f64::MIN, f64::MAX), |(right, top), [x, y, w, _]| {
            (right.max(x + w), top.min(y))
        });
        if right == f64::MIN {
            // The first thing goes under a title, wherever the agent put that, with room for
            // the name of a frame.
            let titles = self
                .objects
                .iter()
                .filter(|(_, object)| object["kind"] == "text");
            let under = titles
                .filter_map(|(id, _)| self.bounds(id))
                .map(|[_, y, _, tall]| y + tall + NAME);
            [0., under.fold(0., f64::max)]
        } else {
            [right + BETWEEN, top]
        }
    }
}

/// One change to a canvas: a whole new object, or fields of one that is there.
#[derive(Clone)]
enum Change {
    Add(Map<String, Value>),
    Edit(String, Map<String, Value>),
}

/// A line, understood.
enum Step {
    Done(Act),
    Change(Vec<Change>),
}

pub struct Acts {
    cli: Cli,
    /// The Scena the person is looking at.
    home: Place,
    /// Whether a file may be uploaded to the canvas without asking again.
    publish: bool,
    /// Where this conversation stands among the person's agents.
    team: InTeam,
    workspace: PathBuf,
    /// The folders files may come from, links followed.
    roots: Vec<PathBuf>,
    pub names: Names,
    board: Option<Board>,
    /// The canvas had nothing on it when this answer began.
    blank: bool,
    done: HashSet<String>,
    showed: bool,
    /// This Scena is older than the app and does not know how arrows bend: they go straight.
    straight: bool,
}

impl Acts {
    /// The person allowed files to be published to the canvas that is open.
    pub fn publishing(mut self, allowed: bool) -> Self {
        self.publish = allowed;
        self
    }

    /// Where this conversation stands among the person's agents: Yokai checks by it who
    /// may start whom.
    pub fn in_team(mut self, team: InTeam) -> Self {
        self.team = team;
        self
    }

    /// `home` is the Scena the person is looking at, where a new canvas is made.
    pub fn at(mut self, home: Place) -> Self {
        self.home = home;
        self
    }

    pub fn new(cli: Cli, workspace: PathBuf, folders: &[PathBuf], names: Names) -> Self {
        let roots = std::iter::once(&workspace)
            .chain(folders)
            .filter_map(|folder| folder.canonicalize().ok())
            .collect();
        Self {
            cli,
            home: Place::Local,
            publish: false,
            team: InTeam::default(),
            workspace,
            roots,
            names,
            board: None,
            blank: false,
            done: HashSet::new(),
            showed: false,
            straight: false,
        }
    }

    /// Carries out the lines that came together, as one change to the canvas where that can be.
    /// An agent that begins its answer again repeats lines: each is done once.
    pub async fn take(&mut self, lines: Vec<String>) -> Vec<Act> {
        let (mut acts, mut changes): (_, Vec<(String, Vec<Change>)>) = (vec![], vec![]);
        for line in lines {
            if !self.done.insert(line.clone()) {
                continue;
            }
            // What is taken away has to be there: what waits to be drawn is drawn first.
            if line.contains("\"remove\"") {
                acts.extend(self.draw(std::mem::take(&mut changes)).await);
            }
            match self.read(&line).await {
                Ok(Step::Done(act)) => {
                    self.showed |= matches!(act, Act::Show(_));
                    acts.push(act);
                }
                Ok(Step::Change(change)) => {
                    // The lines after it can already name it, and lie under it.
                    change.iter().for_each(|change| self.foresee(change));
                    changes.push((line, change));
                }
                Err(error) => acts.push(Act::Failed {
                    line,
                    why: format!("{error:#}"),
                }),
            }
        }
        acts.extend(self.draw(changes).await);
        acts
    }

    /// Puts what the lines add and change on the canvas, as one change where that can be.
    async fn draw(&mut self, changes: Vec<(String, Vec<Change>)>) -> Vec<Act> {
        if changes.is_empty() {
            return vec![];
        }
        let all: Vec<Change> = changes
            .iter()
            .flat_map(|(_, change)| change.clone())
            .collect();
        if self.apply(&all).await.is_ok() {
            self.showed = true;
            return vec![Act::Drew {
                count: changes.len(),
                fit: self.blank,
            }];
        }
        // One bad line spoils the whole change: they go one by one, and only it fails.
        let mut acts = vec![];
        for (line, change) in changes {
            acts.push(match self.apply(&change).await {
                Ok(()) => {
                    self.showed = true;
                    Act::Drew {
                        count: 1,
                        fit: self.blank,
                    }
                }
                Err(error) => Act::Failed {
                    line,
                    why: format!("{error:#}"),
                },
            });
        }
        acts
    }

    /// Reads the canvas: its version, and what people changed on it.
    async fn look(&mut self) -> Result<&Board> {
        let canvas = self.names.canvas.clone().context(NO_CANVAS)?;
        let read = Board::of(&self.cli.read_board(&canvas).await?);
        Ok(self.board.insert(read))
    }

    /// The canvas as last read, or read now for the first time in this answer.
    async fn board(&mut self) -> Result<&Board> {
        if self.board.is_none() {
            let blank = self.look().await?.objects.is_empty();
            self.blank = blank;
        }
        self.board.as_ref().context(NO_CANVAS)
    }

    /// Puts a change that was not sent yet on the canvas as it is known here.
    fn foresee(&mut self, change: &Change) {
        let Some(board) = &mut self.board else { return };
        match change {
            Change::Add(object) => {
                board.objects.insert(id_of(object), object.clone());
            }
            Change::Edit(id, fields) => {
                if let Some(object) = board.objects.get_mut(id) {
                    object.extend(fields.clone());
                }
            }
        }
    }

    async fn apply(&mut self, changes: &[Change]) -> Result<()> {
        const TRIES: usize = 4;
        let canvas = self.names.canvas.clone().context(NO_CANVAS)?;
        for tried in 1..=TRIES {
            if tried > 1 || self.board.is_none() {
                // Someone changed the canvas meanwhile. Their change is kept, and ours goes on it.
                self.look().await?;
            }
            let board = self.board.as_ref().context(NO_CANVAS)?;
            let mut put: BTreeMap<String, Map<String, Value>> = BTreeMap::new();
            for change in changes {
                match change {
                    Change::Add(object) => drop(put.insert(id_of(object), object.clone())),
                    Change::Edit(id, fields) => {
                        let now = put.get(id).or_else(|| board.objects.get(id));
                        let mut object = now.cloned().context("that is no longer on the canvas")?;
                        object.extend(fields.clone());
                        put.insert(id.clone(), object);
                    }
                }
            }
            let mut put: Vec<_> = put.into_values().collect();
            let bent = put.iter().any(|object| object.contains_key(STYLE));
            if self.straight {
                put.iter_mut().for_each(|object| drop(object.remove(STYLE)));
            }
            let patch = json!({ "version": board.version, "put": put, "remove": [] });
            match self.cli.apply(&canvas, &patch).await {
                Ok(read) => {
                    self.board = Some(Board::of(&read));
                    return Ok(());
                }
                Err(error) if tried < TRIES && format!("{error:#}").contains("409") => {}
                // An older Scena refuses what it does not know. The arrow matters, not its bend.
                Err(_) if tried < TRIES && bent && !self.straight => self.straight = true,
                Err(error) => {
                    // What was foreseen did not come.
                    self.board = None;
                    return Err(error);
                }
            }
        }
        bail!("the canvas keeps changing")
    }

    async fn read(&mut self, line: &str) -> Result<Step> {
        let line: Map<String, Value> =
            serde_json::from_str(line).context("this is not one JSON object")?;
        let has = |key: &str| line.contains_key(key);
        if has("ask") {
            return ask(&line).map(Step::Done);
        }
        if has("start") || has("post") {
            // The room of a canvas is where its agents tell each other.
            ensure!(self.names.canvas.is_some(), TEAM_CANVAS);
            let InTeam { team, me, standing } = &self.team;
            return match team.request(&line, me, *standing) {
                Some(Ok(Request::Start { member, task })) => Ok(Step::Done(Act::Start {
                    agent: member,
                    task,
                })),
                Some(Ok(Request::Post(words))) => Ok(Step::Done(Act::Post(words))),
                Some(Err(why)) => bail!("{why}"),
                None => bail!("Scena takes no such line"),
            };
        }
        if has("open") || has("place") {
            let key = if has("open") { "open" } else { "place" };
            let file = self.file(text(&line, key, 400)?)?;
            // On a canvas the work stays on the canvas.
            if key == "place" || self.names.canvas.is_some() {
                return self.place(&file, &line).await;
            }
            return Ok(Step::Done(Act::Show(
                self.cli.open_file(&file).await?.subject,
            )));
        }
        if has("canvas") {
            ensure!(
                self.names.canvas.is_none(),
                "you are on a canvas already: draw on it. The person makes new ones"
            );
            let title = text(&line, "canvas", TITLE)?;
            let canvas = self.cli.new_canvas(&self.home, title).await?;
            self.names.turn_to(&canvas);
            self.board().await?;
            return Ok(Step::Done(Act::Show(canvas)));
        }
        self.board().await?;
        if has("edit") || has("move") {
            return self.edit(&line, if has("edit") { "edit" } else { "move" });
        }
        if has("remove") {
            return self.remove(text(&line, "remove", TITLE)?).await;
        }
        if has("connect") {
            return self.connect(&line);
        }
        if has("box") {
            let words = text(&line, "box", NOTE)?;
            let kind = match line.get("shape").and_then(Value::as_str) {
                None | Some("rect" | "rectangle" | "box") => "rect",
                Some(shape @ ("ellipse" | "diamond")) => shape,
                Some(_) => bail!("\"shape\" is rect, ellipse or diamond"),
            };
            if let Some(frame) = line.get("in") {
                return self.inside(frame, kind, words, &line);
            }
            let w = size(&line, "width")?.unwrap_or(200.);
            // Words that do not fit are worse than a taller box.
            let least = lines_of(words, w - 32., 16.) * 24. + 28.;
            let h = size(&line, "height")?.unwrap_or(80.).max(least);
            let spot = self.spot(&line)?;
            return self.add(kind, "box", spot, [w, h], Some(words), &line);
        }
        if has("frame") {
            let title = text(&line, "frame", TITLE)?.replace(char::is_control, " ");
            // Without a size it grows with what is put in it.
            let w = size(&line, "width")?.unwrap_or(280.);
            let h = size(&line, "height")?.unwrap_or(120.);
            let spot = self.spot(&line)?;
            return self.add("frame", "frame", spot, [w, h], Some(&title), &line);
        }
        if has("note") {
            let words = text(&line, "note", NOTE)?;
            let h = (lines_of(words, 208., 16.) * 24. + 40.).max(160.);
            let spot = self.spot(&line)?;
            return self.add("note", "note", spot, [240., h], Some(words), &line);
        }
        if has("text") {
            let words = text(&line, "text", NOTE)?;
            let tall = if has("size") {
                number(&line, "size")?
            } else {
                20.
            };
            ensure!((8. ..=128.).contains(&tall), "\"size\" is 8 to 128");
            let longest = words.lines().map(|l| l.chars().count()).max().unwrap_or(1) as f64;
            let w = size(&line, "width")?.unwrap_or((longest * tall * 0.62).max(40.));
            let h = lines_of(words, w, tall) * tall * 1.4 + 24.;
            let spot = match (&self.board, placed(&line)) {
                // A title goes over it all, clear of the names of the frames.
                (Some(board), false) if !board.objects.is_empty() => {
                    let all = board.objects.keys().filter_map(|id| board.bounds(id));
                    let corner =
                        |least: [f64; 2], [x, y, ..]: [f64; 4]| [least[0].min(x), least[1].min(y)];
                    let [x, y] = all.fold([f64::MAX; 2], corner);
                    [x, y - h - NAME]
                }
                (_, false) => [0., -h - NAME],
                _ => at(&line)?,
            };
            let mut step = self.add("text", "text", spot, [w, h], Some(words), &line)?;
            if let Step::Change(changes) = &mut step
                && let [Change::Add(object), ..] = changes.as_mut_slice()
            {
                object.insert("font_size".into(), (tall.round() as u64).into());
            }
            return Ok(step);
        }
        bail!("Scena takes no such line")
    }

    /// A new object, under the name the line gives it.
    fn add(
        &mut self,
        kind: &str,
        called: &str,
        [x, y]: [f64; 2],
        [w, h]: [f64; 2],
        words: Option<&str>,
        line: &Map<String, Value>,
    ) -> Result<Step> {
        let id = Uuid::new_v4().to_string();
        let mut object = Map::new();
        for (key, value) in [("id", json!(id)), ("kind", json!(kind)), ("x", json!(x))] {
            object.insert(key.into(), value);
        }
        for (key, value) in [("y", y), ("w", w), ("h", h)] {
            object.insert(key.into(), value.into());
        }
        if let Some(words) = words {
            object.insert("text".into(), words.into());
        }
        looks(line, &mut object)?;
        self.names
            .added(line.get("id").and_then(Value::as_str), called, id);
        Ok(Step::Change(vec![Change::Add(object)]))
    }

    /// Where a line puts something, or else a place that is free.
    fn spot(&self, line: &Map<String, Value>) -> Result<[f64; 2]> {
        if placed(line) {
            return at(line);
        }
        Ok(self.board.as_ref().map_or([0., 0.], Board::free))
    }

    /// A shape in a frame, under what is there. The frame grows to hold it.
    fn inside(
        &mut self,
        frame: &Value,
        kind: &str,
        words: &str,
        line: &Map<String, Value>,
    ) -> Result<Step> {
        let id = self.names.id(frame.as_str().unwrap_or_default())?;
        let board = self.board.as_ref().context(NO_CANVAS)?;
        let is_frame = board
            .objects
            .get(&id)
            .is_some_and(|object| object["kind"] == "frame");
        ensure!(is_frame, "\"in\" takes the name of a frame");
        let ([x, y, w], under) = board.next_in(&id).context("that frame is gone")?;
        let h = (lines_of(words, w - 32., 16.) * 24. + 28.).max(80.);
        let [left, top, ..] = board.bounds(&id).context("that frame is gone")?;
        let tall = board
            .bounds(&id)
            .map_or(0., |[.., tall]| tall)
            .max(under + h + INSIDE);
        let mut step = self.add(kind, "box", [x - left, y - top], [w, h], Some(words), line)?;
        if let Step::Change(changes) = &mut step {
            if let [Change::Add(object)] = changes.as_mut_slice() {
                object.insert("frame".into(), id.clone().into());
            }
            changes.push(Change::Edit(
                id,
                Map::from_iter([("h".to_string(), tall.into())]),
            ));
        }
        Ok(step)
    }

    async fn place(&mut self, file: &Path, line: &Map<String, Value>) -> Result<Step> {
        let canvas = self.names.canvas.clone().context(NO_CANVAS)?;
        ensure!(
            !matches!(canvas.place, Place::Shared(_)),
            "a file cannot be placed on a canvas someone shared by link. Draw on it instead"
        );
        if canvas.place != Place::Local {
            // On an instance, placing a file uploads it for others to see. The app finds
            // the place, and the person says whether it goes there.
            let board = self.board().await?;
            let spot = match placed(line) {
                true => at(line)?,
                false => board.free(),
            };
            let sides = [
                size(line, "width")?.unwrap_or(640.),
                size(line, "height")?.unwrap_or(480.),
            ];
            let publish = Publish {
                file: file.to_path_buf(),
                canvas,
                spot,
                sides,
            };
            if !self.publish {
                return Ok(Step::Done(Act::Publish(publish)));
            }
            self.cli.publish(&publish).await?;
            // Scena placed it: the canvas is read again before the next line.
            let fit = self.blank;
            self.board = None;
            return Ok(Step::Done(Act::Drew { count: 1, fit }));
        }
        let review = self.cli.open_file(file).await?.subject.id.to_string();
        let board = self.board().await?;
        let shows =
            |o: &Map<String, Value>| o.get("review").and_then(Value::as_str) == Some(&review);
        if board.objects.values().any(shows) {
            // An artifact that is there redraws by itself.
            return Ok(Step::Done(Act::Drew {
                count: 1,
                fit: false,
            }));
        }
        let spot = if placed(line) {
            at(line)?
        } else {
            board.free()
        };
        let sides = [
            size(line, "width")?.unwrap_or(640.),
            size(line, "height")?.unwrap_or(480.),
        ];
        let mut step = self.add("artifact", "artifact", spot, sides, None, line)?;
        if let Step::Change(changes) = &mut step
            && let [Change::Add(object), ..] = changes.as_mut_slice()
        {
            object.insert("review".into(), review.into());
        }
        Ok(step)
    }

    fn connect(&mut self, line: &Map<String, Value>) -> Result<Step> {
        let ends = line["connect"]
            .as_array()
            .context("\"connect\" takes two names")?;
        let [from, to] = ends.as_slice() else {
            bail!("\"connect\" takes two names")
        };
        let end = |value: &Value| self.names.id(value.as_str().unwrap_or_default());
        let (from, to) = (end(from)?, end(to)?);
        ensure!(from != to, "\"connect\" takes two different things");
        let board = self.board.as_ref().context(NO_CANVAS)?;
        let middle = |id: &str| {
            let [x, y, w, h] = board
                .bounds(id)
                .context("that is no longer on the canvas")?;
            Ok::<_, anyhow::Error>([x + w / 2., y + h / 2.])
        };
        let ([ax, ay], [bx, by]) = (middle(&from)?, middle(&to)?);
        // Presentations follow connections between artifacts. The rest are arrows.
        let page = |id: &str| {
            board
                .objects
                .get(id)
                .is_some_and(|o| o["kind"] == "artifact")
        };
        let kind = if page(&from) && page(&to) {
            "connection"
        } else {
            "arrow"
        };
        let words = match line.contains_key("label") {
            true => Some(text(line, "label", TITLE)?),
            false => None,
        };
        let (spot, sides) = ([ax.min(bx), ay.min(by)], [(bx - ax).abs(), (by - ay).abs()]);
        let mut step = self.add(kind, "arrow", spot, sides, words, line)?;
        if let Step::Change(changes) = &mut step
            && let [Change::Add(object), ..] = changes.as_mut_slice()
        {
            object.insert("from".into(), from.into());
            object.insert("to".into(), to.into());
            object.insert(STYLE.into(), json!({ "route": "elbow" }));
        }
        Ok(step)
    }

    fn edit(&self, line: &Map<String, Value>, key: &str) -> Result<Step> {
        let id = self.names.id(text(line, key, TITLE)?)?;
        let mut fields = Map::new();
        for key in ["x", "y"] {
            if line.contains_key(key) {
                let value = number(line, key)?;
                ensure!(value.abs() <= FAR, "that is too far away");
                let board = self.board.as_ref();
                let object = board.and_then(|board| Some((board, board.objects.get(&id)?)));
                let [x, y] = object.map_or([0., 0.], |(board, object)| board.origin(object));
                let value = value - if key == "x" { x } else { y };
                fields.insert(key.into(), value.into());
            }
        }
        for (key, field) in [("width", "w"), ("height", "h")] {
            if let Some(value) = size(line, key)? {
                fields.insert(field.into(), value.into());
            }
        }
        if line.contains_key("text") {
            fields.insert("text".into(), text(line, "text", NOTE)?.into());
        }
        looks(line, &mut fields)?;
        ensure!(!fields.is_empty(), "say what to change");
        Ok(Step::Change(vec![Change::Edit(id, fields)]))
    }

    async fn remove(&mut self, name: &str) -> Result<Step> {
        let id = self.names.id(name)?;
        ensure!(
            self.names.own.contains(&id),
            "{name} was not added by you. Ask the person to remove it"
        );
        let canvas = self.names.canvas.clone().context(NO_CANVAS)?;
        // The command also lets go of the arrows that were attached to it.
        let args = ["canvas", "remove", &canvas.id.to_string(), &id];
        self.cli.quiet(&canvas.place, &args).await?;
        self.names.own.remove(&id);
        self.names.objects.retain(|_, known| *known != id);
        self.look().await?;
        Ok(Step::Done(Act::Drew {
            count: 1,
            fit: false,
        }))
    }

    /// The file a line names: HTML, in a folder the person gave the agent.
    fn file(&self, name: &str) -> Result<PathBuf> {
        let named = Path::new(name);
        ensure!(
            !named.components().any(|part| part == Component::ParentDir),
            "name the file without .."
        );
        let file = self.workspace.join(named);
        let file = file
            .canonicalize()
            .with_context(|| format!("there is no file {name}"))?;
        ensure!(
            self.roots.iter().any(|root| file.starts_with(root)),
            "{name} is outside the folders you were given"
        );
        ensure!(
            is_html(&file) && file.is_file(),
            "{name} is not an HTML file"
        );
        Ok(file)
    }

    /// An artifact written since `began` that no line showed: agents sometimes forget to.
    pub async fn forgotten(&mut self, began: SystemTime) -> Option<Act> {
        if self.showed {
            return None;
        }
        let newest = std::fs::read_dir(&self.workspace)
            .ok()?
            .flatten()
            .filter(|entry| is_html(&entry.path()))
            .filter_map(|entry| Some((entry.metadata().ok()?.modified().ok()?, entry.path())))
            .filter(|(changed, _)| *changed >= began)
            .max()?;
        let line = json!({ "open": newest.1.file_name()?.to_str()? }).to_string();
        self.take(vec![line])
            .await
            .pop()
            .filter(|act| !matches!(act, Act::Failed { .. }))
    }
}

pub fn is_html(file: &Path) -> bool {
    file.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("html") || e.eq_ignore_ascii_case("htm"))
}

fn id_of(object: &Map<String, Value>) -> String {
    object
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .into()
}

/// A question, and two to four short answers to choose from.
fn ask(line: &Map<String, Value>) -> Result<Act> {
    const ANSWER: usize = 60;
    let question = text(line, "ask", 280)?.to_string();
    let choices = line.get("choices").and_then(Value::as_array);
    let choices: Vec<String> = choices
        .context("\"choices\" takes two to four short answers")?
        .iter()
        .filter_map(|choice| Some(choice.as_str()?.trim().to_string()))
        .filter(|choice| !choice.is_empty() && choice.chars().count() <= ANSWER)
        .collect();
    ensure!(
        (2..=4).contains(&choices.len()),
        "\"choices\" takes two to four answers of at most {ANSWER} characters"
    );
    Ok(Act::Ask { question, choices })
}

fn text<'a>(line: &'a Map<String, Value>, key: &str, most: usize) -> Result<&'a str> {
    let text = line[key]
        .as_str()
        .with_context(|| format!("\"{key}\" takes text"))?
        .trim();
    ensure!(!text.is_empty(), "\"{key}\" is empty");
    ensure!(
        text.chars().count() <= most,
        "\"{key}\" is longer than {most} characters"
    );
    Ok(text)
}

fn number(line: &Map<String, Value>, key: &str) -> Result<f64> {
    line.get(key)
        .and_then(Value::as_f64)
        .with_context(|| format!("\"{key}\" takes a number"))
}

fn placed(line: &Map<String, Value>) -> bool {
    line.contains_key("x") && line.contains_key("y")
}

fn at(line: &Map<String, Value>) -> Result<[f64; 2]> {
    let spot = [number(line, "x")?, number(line, "y")?];
    ensure!(spot.iter().all(|v| v.abs() <= FAR), "that is too far away");
    Ok(spot)
}

fn size(line: &Map<String, Value>, key: &str) -> Result<Option<f64>> {
    if !line.contains_key(key) {
        return Ok(None);
    }
    let size = number(line, key)?;
    ensure!((8. ..=20_000.).contains(&size), "\"{key}\" is 8 to 20000");
    Ok(Some(size))
}

/// How many lines words take in a width, generously.
fn lines_of(words: &str, width: f64, tall: f64) -> f64 {
    let fit = (width / (tall * 0.56)).floor().max(1.);
    words
        .lines()
        .map(|line| (line.chars().count() as f64 / fit).ceil().max(1.))
        .sum()
}

/// The color and the strokes a line asks for.
fn looks(line: &Map<String, Value>, object: &mut Map<String, Value>) -> Result<()> {
    if line.contains_key("color") {
        let name = text(line, "color", 20)?.to_lowercase();
        let known = COLORS.iter().find(|(known, _)| *known == name);
        let (_, color) = known.with_context(|| format!("there is no color {name}"))?;
        object.insert("color".into(), (*color).into());
    }
    for key in ["filled", "dashed"] {
        if let Some(on) = line.get(key) {
            let on = on
                .as_bool()
                .with_context(|| format!("\"{key}\" is true or false"))?;
            object.insert(key.into(), on.into());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scena::Kind;
    use yokai::chat::team::Member;

    fn canvas(place: Place) -> Subject {
        Subject {
            place,
            kind: Kind::Canvas,
            id: Uuid::nil(),
        }
    }

    fn acts(workspace: &Path, names: Names) -> Acts {
        // A Scena that cannot be started: a line that passed its checks says so.
        let cli = Cli::nowhere();
        Acts::new(cli, workspace.into(), &[], names)
    }

    async fn why(acts: &mut Acts, line: &str) -> String {
        match acts.take(vec![line.into()]).await.pop() {
            Some(Act::Failed { why, .. }) => why,
            other => panic!("{line} gave {other:?}"),
        }
    }

    #[tokio::test]
    async fn one_agent_starts_another_only_when_it_leads() {
        let folder = tempfile::tempdir().unwrap();
        let canvas = Subject {
            place: Place::Local,
            kind: crate::scena::Kind::Canvas,
            id: Uuid::nil(),
        };
        let on = |canvas: &Subject| {
            let mut names = Names::default();
            names.turn_to(canvas);
            acts(folder.path(), names)
        };
        let start = r#"{"start":"research","task":" Find the upload limit. "}"#;
        // Without a canvas there is no room to work together in.
        let mut nowhere = acts(folder.path(), Names::default());
        assert!(why(&mut nowhere, start).await.contains("make one first"));
        // One that does not lead says whose the work is, and starts nobody.
        let mut alone = on(&canvas);
        assert!(
            why(&mut alone, start)
                .await
                .contains("only an agent that leads")
        );
        // It may leave a line in the room all the same.
        let posted = alone
            .take(vec![r#"{"post":"Uploads stop at 5 MB."}"#.into()])
            .await;
        assert_eq!(posted, [Act::Post("Uploads stop at 5 MB.".into())]);
        let member = |id: &str, name: &str, leads: bool| Member {
            id: id.into(),
            name: name.into(),
            does: format!("You are {name}."),
            agent: None,
            model: None,
            effort: None,
            leads,
        };
        let team = Team::new(vec![
            member("lead", "Lead", true),
            member("research", "Research", false),
            member("x1", "Data", false),
        ])
        .unwrap();
        let leading = |standing| InTeam {
            team: team.clone(),
            me: "lead".into(),
            standing,
        };
        let mut lead = on(&canvas).in_team(leading(Standing::Free));
        let started = lead.take(vec![start.into()]).await;
        let task = "Find the upload limit.".to_string();
        assert_eq!(
            started,
            [Act::Start {
                agent: "research".into(),
                task
            }]
        );
        // By the name people see, whatever its case, and to its id.
        let by_name = lead.take(vec![r#"{"start":"data","task":"Draw the tables"}"#.into()]);
        assert!(matches!(&by_name.await[..], [Act::Start { agent, .. }] if agent == "x1"));
        let unknown = why(&mut lead, r#"{"start":"Sales","task":"Sell"}"#).await;
        assert_eq!(
            unknown,
            "no agent is called Sales: there are Research, Data"
        );
        assert!(
            why(&mut lead, r#"{"start":"Data"}"#)
                .await
                .contains("needs a \"task\"")
        );
        // Started by another, or left alone too long, it starts none and is told why.
        let mut on_task = on(&canvas).in_team(leading(Standing::OnTask));
        assert!(why(&mut on_task, start).await.contains("report to it"));
        let mut spent = on(&canvas).in_team(leading(Standing::Spent));
        assert!(
            why(&mut spent, start)
                .await
                .contains("wait for their answer")
        );
    }

    #[tokio::test]
    async fn files_stay_in_the_folders_given() {
        let folder = tempfile::tempdir().unwrap();
        let (inside, outside) = (folder.path().join("in"), folder.path().join("out"));
        std::fs::create_dir_all(&inside).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(inside.join("a.html"), "").unwrap();
        std::fs::write(inside.join("a.txt"), "").unwrap();
        std::fs::write(outside.join("b.html"), "").unwrap();
        std::os::unix::fs::symlink(outside.join("b.html"), inside.join("link.html")).unwrap();
        let mut acts = acts(&inside, Names::default());
        assert!(
            why(&mut acts, r#"{"open":"a.html"}"#)
                .await
                .contains("could not be started")
        );
        assert!(
            why(&mut acts, r#"{"open":"a.txt"}"#)
                .await
                .contains("not an HTML")
        );
        assert!(
            why(&mut acts, r#"{"open":"../out/b.html"}"#)
                .await
                .contains("without ..")
        );
        assert!(
            why(&mut acts, r#"{"open":"link.html"}"#)
                .await
                .contains("outside")
        );
        let absolute = format!(r#"{{"open":"{}"}}"#, outside.join("b.html").display());
        assert!(why(&mut acts, &absolute).await.contains("outside"));
    }

    #[tokio::test]
    async fn only_what_the_agent_added_is_removed() {
        let folder = tempfile::tempdir().unwrap();
        let mut names = Names::default();
        names.turn_to(&canvas(Place::Local));
        let theirs = names.name("object-of-the-person", "note");
        names.added(Some("mine"), "note", "object-of-the-agent".into());
        let mut acts = acts(folder.path(), names);
        acts.board = Some(Board::default());
        let line = format!(r#"{{"remove":"{theirs}"}}"#);
        assert!(why(&mut acts, &line).await.contains("not added by you"));
        assert!(
            why(&mut acts, r#"{"remove":"mine"}"#)
                .await
                .contains("could not be started")
        );
        assert!(
            why(&mut acts, r#"{"remove":"ghost"}"#)
                .await
                .contains("nothing here")
        );
    }

    #[tokio::test]
    async fn a_file_is_published_only_when_the_person_says_so() {
        let folder = tempfile::tempdir().unwrap();
        std::fs::write(folder.path().join("a.html"), "").unwrap();
        let team = canvas(Place::Host(
            url::Url::parse("https://team.example/").unwrap(),
        ));
        let mut names = Names::default();
        names.turn_to(&team);
        let mut asking = acts(folder.path(), names);
        asking.board = Some(Board::default());
        // It is not sent: it waits, with the place the app found for it.
        let line = r#"{"place":"a.html","width":800}"#;
        let Some(Act::Publish(publish)) = asking.take(vec![line.into()]).await.pop() else {
            panic!("the file waits for the person")
        };
        assert_eq!((&publish.canvas, publish.sides), (&team, [800., 480.]));
        assert!(publish.file.ends_with("a.html") && publish.file.is_absolute());

        // Once allowed for this canvas it goes by itself: here Scena cannot be started.
        let mut names = Names::default();
        names.turn_to(&team);
        let mut allowed = acts(folder.path(), names).publishing(true);
        allowed.board = Some(Board::default());
        let said = why(&mut allowed, r#"{"place":"a.html"}"#).await;
        assert!(said.contains("could not be started"), "{said}");

        // A link someone shared carries no right to upload.
        let link = "http://100.64.0.2:4100/boards/00000000-0000-0000-0000-000000000000";
        let mut names = Names::default();
        names.turn_to(&canvas(Place::Shared(url::Url::parse(link).unwrap())));
        let mut shared = acts(folder.path(), names).publishing(true);
        let said = why(&mut shared, r#"{"place":"a.html"}"#).await;
        assert!(said.contains("shared by link"), "{said}");
    }

    #[tokio::test]
    async fn lines_are_checked_and_done_once() {
        let folder = tempfile::tempdir().unwrap();
        let mut acts = acts(folder.path(), Names::default());
        assert!(
            why(&mut acts, r#"{"note":"hi","x":0,"y":0}"#)
                .await
                .contains("no canvas")
        );
        assert!(
            acts.take(vec![r#"{"note":"hi","x":0,"y":0}"#.into()])
                .await
                .is_empty()
        );
        acts.names.turn_to(&canvas(Place::Local));
        acts.board = Some(Board::default());
        assert!(
            why(&mut acts, r#"{"note":"hi","x":"0","y":0}"#)
                .await
                .contains("a number")
        );
        assert!(
            why(&mut acts, r#"{"note":"hi","x":1e9,"y":0}"#)
                .await
                .contains("too far")
        );
        assert!(
            why(&mut acts, r#"{"connect":["a"]}"#)
                .await
                .contains("two names")
        );
        assert!(
            why(&mut acts, r#"{"drop":"everything"}"#)
                .await
                .contains("no such line")
        );
        assert!(why(&mut acts, "nonsense").await.contains("JSON"));
    }

    /// What a line would add, with the canvas as it is known.
    async fn drawn(acts: &mut Acts, line: &str) -> Map<String, Value> {
        let Ok(Step::Change(mut changes)) = acts.read(line).await else {
            panic!("{line}")
        };
        changes.iter().for_each(|change| acts.foresee(change));
        let Change::Add(object) = changes.remove(0) else {
            panic!("{line} adds nothing")
        };
        object
    }

    #[tokio::test]
    async fn shapes_hold_their_words_and_arrows_find_them() {
        let folder = tempfile::tempdir().unwrap();
        let mut names = Names::default();
        names.turn_to(&canvas(Place::Local));
        let mut acts = acts(folder.path(), names);
        acts.board = Some(Board::default());
        let gate = drawn(
            &mut acts,
            r#"{"box":"Gateway","x":0,"y":0,"id":"gw","color":"blue"}"#,
        )
        .await;
        assert_eq!(
            (gate["w"].as_f64(), gate["h"].as_f64()),
            (Some(200.), Some(80.))
        );
        assert_eq!(gate["color"], "#1971c2");
        let long = format!(
            r#"{{"box":"{}","x":400,"y":0,"id":"db"}}"#,
            "many words ".repeat(20)
        );
        assert!(drawn(&mut acts, &long).await["h"].as_f64().unwrap() > 200.);
        // Both ends were drawn by the same answer, and not sent yet.
        let arrow = drawn(&mut acts, r#"{"connect":["gw","db"],"label":"reads"}"#).await;
        assert_eq!(
            (&arrow["kind"], &arrow["from"]),
            (&json!("arrow"), &gate["id"])
        );
        assert!(
            why(&mut acts, r#"{"box":"x","x":0,"y":0,"color":"url(x)"}"#)
                .await
                .contains("no color")
        );
        assert!(
            why(&mut acts, r#"{"canvas":"Another"}"#)
                .await
                .contains("already")
        );
        let Ok(Step::Change(changes)) = acts
            .read(r#"{"edit":"gw","text":"Edge","width":300}"#)
            .await
        else {
            panic!()
        };
        let [Change::Edit(id, fields)] = changes.as_slice() else {
            panic!()
        };
        assert_eq!(
            (json!(id), &fields["text"], &fields["w"]),
            (gate["id"].clone(), &json!("Edge"), &json!(300.))
        );
        assert_eq!(acts.board.as_ref().unwrap().free(), [780., 0.]);
    }

    #[tokio::test]
    async fn what_is_put_in_a_frame_never_overlaps() {
        let folder = tempfile::tempdir().unwrap();
        let mut names = Names::default();
        names.turn_to(&canvas(Place::Local));
        let mut acts = acts(folder.path(), names);
        acts.board = Some(Board::default());
        for line in [
            r#"{"frame":"Clients","id":"c"}"#,
            r#"{"box":"Web","in":"c","id":"web"}"#,
            r#"{"box":"A phone, a tablet and everything else people carry around","in":"c"}"#,
            r#"{"frame":"Backend","id":"b"}"#,
            r#"{"box":"Gateway","in":"b","id":"gw"}"#,
            r#"{"text":"How it works","size":28}"#,
        ] {
            drawn(&mut acts, line).await;
        }
        let board = acts.board.as_ref().unwrap();
        let of = |kind: &str| -> Vec<[f64; 4]> {
            let all = board.objects.iter().filter(|(_, o)| o["kind"] == kind);
            all.filter_map(|(id, _)| board.bounds(id)).collect()
        };
        let apart = |a: &[f64; 4], b: &[f64; 4]| {
            a[0] + a[2] <= b[0] || b[0] + b[2] <= a[0] || a[1] + a[3] <= b[1] || b[1] + b[3] <= a[1]
        };
        let (frames, boxes) = (of("frame"), of("rect"));
        assert!(apart(&frames[0], &frames[1]) && apart(&frames[0], &of("text")[0]));
        for (at, one) in boxes.iter().enumerate() {
            assert!(boxes[at + 1..].iter().all(|other| apart(one, other)));
            let holds = |f: &[f64; 4]| {
                f[0] < one[0]
                    && f[1] < one[1]
                    && f[0] + f[2] > one[0] + one[2]
                    && f[1] + f[3] > one[1] + one[3]
            };
            assert_eq!(frames.iter().filter(|frame| holds(frame)).count(), 1);
        }
        // Two stacked boxes leave room for an arrow between them and its label.
        let mut tops: Vec<f64> = boxes.iter().filter(|b| b[0] < 280.).map(|b| b[1]).collect();
        tops.sort_by(f64::total_cmp);
        assert!(tops[1] - tops[0] >= 80. + STACKED);
        assert!(
            why(&mut acts, r#"{"box":"x","in":"web"}"#)
                .await
                .contains("name of a frame")
        );
    }

    #[tokio::test]
    async fn a_title_is_never_under_what_comes_after_it() {
        let apart = |a: [f64; 4], b: [f64; 4]| a[1] + a[3] + NAME <= b[1];
        // Whether the app chose the place of the title or the agent did.
        for title in [
            r#"{"text":"Photo sharing app","size":28}"#,
            r#"{"text":"Photo sharing app","size":28,"x":0,"y":0}"#,
        ] {
            let folder = tempfile::tempdir().unwrap();
            let mut names = Names::default();
            names.turn_to(&canvas(Place::Local));
            let mut acts = acts(folder.path(), names);
            acts.board = Some(Board::default());
            for line in [
                title,
                r#"{"frame":"Clients","id":"c"}"#,
                r#"{"frame":"Backend"}"#,
            ] {
                drawn(&mut acts, line).await;
            }
            let board = acts.board.as_ref().unwrap();
            let of = |kind: &str| -> Vec<[f64; 4]> {
                let all = board.objects.iter().filter(|(_, o)| o["kind"] == kind);
                all.filter_map(|(id, _)| board.bounds(id)).collect()
            };
            let (title, frames) = (of("text")[0], of("frame"));
            assert!(
                frames.iter().all(|frame| apart(title, *frame)),
                "{title:?} {frames:?}"
            );
            assert_eq!(frames[0][1], frames[1][1]);
        }
    }

    /// SCENA_APP_CLI=… SCENA_PROFILE=… SCENA_TRIAL_REMOTE=http://127.0.0.1:18787 \
    ///   cargo test a_file_reaches_an_instance -- --ignored
    ///
    /// On a canvas of an instance a file waits for the person, and is uploaded and placed
    /// once they allow it: asked each time, or let through for that canvas.
    #[tokio::test]
    #[ignore = "needs Scena and an instance"]
    async fn a_file_reaches_an_instance_when_the_person_allows_it() {
        let origin = std::env::var("SCENA_TRIAL_REMOTE").expect("name the instance");
        let place = Place::Host(url::Url::parse(&origin).unwrap());
        let cli = Cli::find(crate::agent::path()).await.unwrap();
        let canvas = cli.new_canvas(&place, "Published").await.unwrap();
        let folder = tempfile::tempdir().unwrap();
        let page = "<!doctype html><title>Beach</title><h1>Sunset</h1>";
        std::fs::write(folder.path().join("beach.html"), page).unwrap();
        let pages = async |cli: &Cli| {
            let board = cli.read_board(&canvas).await.unwrap();
            let all = board["objects"].as_array().unwrap().clone();
            all.into_iter()
                .filter(|object| object["kind"] == "artifact")
                .count()
        };

        // Asked each time: nothing is sent until the person says so.
        let mut names = Names::default();
        names.turn_to(&canvas);
        let mut acts = Acts::new(cli.clone(), folder.path().into(), &[], names);
        let line = r#"{"place":"beach.html"}"#;
        let Some(Act::Publish(publish)) = acts.take(vec![line.into()]).await.pop() else {
            panic!("the file waits for the person")
        };
        assert_eq!(pages(&cli).await, 0);
        cli.publish(&publish).await.unwrap();
        assert_eq!(pages(&cli).await, 1);

        // Let through for this canvas: the agent's line places it, beside the first.
        std::fs::write(folder.path().join("waves.html"), page).unwrap();
        let mut names = Names::default();
        names.turn_to(&canvas);
        let mut acts = Acts::new(cli.clone(), folder.path().into(), &[], names).publishing(true);
        let lines = [r#"{"place":"waves.html"}"#, r#"{"note":"Two takes"}"#];
        let done = acts.take(lines.map(String::from).into()).await;
        assert!(
            done.iter().all(|act| matches!(act, Act::Drew { .. })),
            "{done:?}"
        );
        assert_eq!(pages(&cli).await, 2);
        let board = cli.read_board(&canvas).await.unwrap();
        let all = board["objects"].as_array().unwrap();
        let at: Vec<f64> = all
            .iter()
            .filter(|object| object["kind"] == "artifact")
            .filter_map(|object| object["x"].as_f64())
            .collect();
        assert_ne!(at[0], at[1], "the second is not put over the first");
    }

    /// SCENA_APP_CLI=… SCENA_PROFILE=… SCENA_SHARED_LINK=… cargo test a_shared_canvas -- --ignored
    ///
    /// The link is what `scena canvas share <id> --tailnet --role editor` prints on another
    /// profile. With it alone, the app finds the canvas, the agent is seen on it and draws.
    #[tokio::test]
    #[ignore = "needs Scena and a shared canvas"]
    async fn a_shared_canvas_is_joined_through_its_link() {
        let link = std::env::var("SCENA_SHARED_LINK").expect("name the shared link");
        let canvas = crate::scena::subject_of(&url::Url::parse(&link).unwrap()).unwrap();
        assert!(matches!(canvas.place, Place::Shared(_)));
        let cli = Cli::find(crate::agent::path()).await.unwrap();
        let listed = cli.list(&canvas.place).await.unwrap();
        assert_eq!(listed.len(), 1, "a link opens one canvas");
        assert_eq!(listed[0].subject, canvas);
        assert_eq!(cli.open(&canvas).await.unwrap().url.as_str(), link);

        let id = canvas.id.to_string();
        let join = ["canvas", "join", &id, "--name", "App"];
        let joined: Value = cli.json(&canvas.place, &join).await.unwrap();
        let session = joined["session"].as_str().unwrap().to_string();

        let folder = tempfile::tempdir().unwrap();
        let mut names = Names::default();
        names.turn_to(&canvas);
        let mut acts = Acts::new(cli.clone(), folder.path().into(), &[], names);
        let lines = [
            r#"{"box":"From a guest","id":"guest"}"#,
            r#"{"note":"Drawn through the link"}"#,
        ];
        let done = acts.take(lines.map(String::from).into()).await;
        assert!(
            done.iter().all(|act| !matches!(act, Act::Failed { .. })),
            "{done:?}"
        );
        let board = cli.read_board(&canvas).await.unwrap();
        let said = board.to_string();
        assert!(said.contains("From a guest") && said.contains("Drawn through the link"));
        let present = board["presence"].to_string();
        assert!(present.contains(&session), "{present}");
        // What is made on this Mac is not sent to someone else's through a link.
        std::fs::write(folder.path().join("a.html"), "<p>a</p>").unwrap();
        let why = why(&mut acts, r#"{"place":"a.html"}"#).await;
        assert!(why.contains("shared by link"), "{why}");
        let leave = ["canvas", "leave", &id, &session];
        cli.quiet(&canvas.place, &leave).await.unwrap();
    }

    /// SCENA_APP_CLI=… SCENA_PROFILE=… cargo test scena_carries_out -- --ignored
    ///
    /// The contract with Scena: every kind of line the agent can write is carried out by the
    /// command line of this checkout, and comes back as the app reads it. A change to a
    /// command, to its answer or to what a canvas accepts fails here, not in someone's window.
    #[tokio::test]
    #[ignore = "needs Scena"]
    async fn scena_carries_out_what_the_app_draws() {
        assert!(
            std::env::var_os("SCENA_PROFILE").is_some(),
            "name a profile for the trial"
        );
        let cli = Cli::find(crate::agent::path()).await.unwrap();
        let folder = tempfile::tempdir().unwrap();
        let canvas = cli.new_canvas(&Place::Local, "Contract").await.unwrap();
        let listed = cli.list(&Place::Local).await.unwrap();
        let found = listed.iter().find(|item| item.subject == canvas);
        assert_eq!(found.map(|item| item.title.as_str()), Some("Contract"));
        let opened = cli.open(&canvas).await.unwrap();
        assert!(
            matches!(opened.url.scheme(), "file" | "http"),
            "{}",
            opened.url
        );
        cli.open_home(&Place::Local).await.unwrap();
        // Settings says which Scena answers here: the one this command line just started.
        let service = cli.service().await.unwrap();
        assert_eq!(
            (service.version.as_str(), service.stale),
            (cli.version.as_str(), false)
        );

        let mut names = Names::default();
        names.turn_to(&canvas);
        let mut acts = Acts::new(cli.clone(), folder.path().into(), &[], names);
        let lines = [
            r#"{"text":"How a post is saved","size":28}"#,
            r#"{"frame":"Clients","id":"c"}"#,
            r#"{"box":"Web app","in":"c","id":"web"}"#,
            r#"{"box":"Phone","in":"c","id":"phone","shape":"ellipse","color":"blue"}"#,
            r#"{"frame":"Backend","id":"b"}"#,
            r#"{"box":"Gateway","in":"b","id":"gw","filled":true,"dashed":true}"#,
            r#"{"box":"Is it cached?","id":"if","shape":"diamond"}"#,
            r#"{"connect":["web","gw"],"label":"asks"}"#,
            r#"{"connect":["phone","gw"],"dashed":true}"#,
            r#"{"note":"Which one is faster?","id":"q"}"#,
            r#"{"edit":"gw","text":"API gateway","color":"red"}"#,
            // In the same answer as what it takes away.
            r#"{"remove":"q"}"#,
        ];
        let done = acts.take(lines.map(String::from).into()).await;
        let failed: Vec<_> = done
            .iter()
            .filter(|act| matches!(act, Act::Failed { .. }))
            .collect();
        assert!(failed.is_empty(), "{failed:?}");
        assert!(
            !acts.straight,
            "this Scena refused how the app bends arrows"
        );

        let read = cli.read_board(&canvas).await.unwrap();
        assert!(read["version"].as_u64().is_some(), "a canvas has a version");
        let objects = read["objects"].as_array().unwrap();
        let of =
            |kind: &str| -> Vec<&Value> { objects.iter().filter(|o| o["kind"] == kind).collect() };
        let counts = [
            "text", "frame", "rect", "ellipse", "diamond", "arrow", "note",
        ]
        .map(|kind| of(kind).len());
        assert_eq!(counts, [1, 2, 2, 1, 1, 2, 0], "{read}");
        for object in objects {
            assert!(object["id"].is_string(), "{object}");
            for side in ["x", "y", "w", "h"] {
                assert!(object[side].is_number(), "{side} of {object}");
            }
        }
        let gateway = objects.iter().find(|o| o["text"] == "API gateway").unwrap();
        let frame = of("frame")
            .into_iter()
            .find(|f| f["text"] == "Backend")
            .unwrap();
        assert_eq!(
            gateway["frame"], frame["id"],
            "a box says which frame holds it"
        );
        let arrow = of("arrow")
            .into_iter()
            .find(|a| a["text"] == "asks")
            .unwrap();
        assert_eq!(arrow["to"], gateway["id"], "an arrow says where it ends");
        assert_eq!(arrow["style"]["route"], "elbow");
    }

    #[test]
    fn a_question_takes_a_few_short_answers() {
        let read = |line: &str| ask(&serde_json::from_str(line).unwrap());
        let asked = read(r#"{"ask":"Which one?","choices":["A list"," A board ",""]}"#).unwrap();
        let Act::Ask { question, choices } = asked else {
            panic!()
        };
        assert_eq!(
            (question.as_str(), choices),
            ("Which one?", vec!["A list".to_string(), "A board".into()])
        );
        assert!(read(r#"{"ask":"Which one?"}"#).is_err());
        assert!(read(r#"{"ask":"Which one?","choices":["Only this"]}"#).is_err());
    }

    #[test]
    fn names_last_as_long_as_the_canvas() {
        let mut names = Names::default();
        names.turn_to(&canvas(Place::Local));
        assert_eq!(names.name("x", "note"), "note-1");
        assert_eq!(names.name("y", "note"), "note-2");
        assert_eq!(names.name("x", "note"), "note-1");
        names.turn_to(&canvas(Place::Local));
        assert_eq!(names.id("note-2").unwrap(), "y");
        let other = Subject {
            id: Uuid::max(),
            ..canvas(Place::Local)
        };
        names.turn_to(&other);
        assert!(names.id("note-1").is_err());
    }
}
