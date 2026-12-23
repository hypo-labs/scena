//! What the agent is told before a turn: a guide for the place it is in, and what is there now.

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use serde_json::Value;
use yokai::chat::commands::Commands;

use super::acts::{COLORS, InTeam, NAMED};
use super::{BLOCK, Cli, Kind, Names, Place, Subject};

/// The longest text quoted from one object, and the most a whole scene takes.
const WORDS: usize = 280;
const SCENE: usize = 16_000;
/// Where artifacts the agent may not reach are copied for it to read, in its folder.
const COPIES: &str = ".scena";
/// How many artifacts of a canvas are looked up.
const PAGES: usize = 24;

/// What a message is said about.
#[derive(Clone, Debug, Default)]
pub struct Asked {
    pub subject: Option<Subject>,
    /// Which Scena the person is looking at: what is made anew is made there.
    pub place: Place,
    /// The person allowed files to be published to the canvas that is open.
    pub publish: bool,
    /// The skill the agent follows on echoes of this canvas, when the person chose it.
    pub skill: Option<String>,
    /// The part this conversation plays among those of the same canvas, as the agent is told.
    pub part: Option<String>,
    /// What the agents of this canvas told each other, as this one is told.
    pub room: Option<String>,
    /// Where this conversation stands among the person's agents.
    pub team: InTeam,
    /// What the person has selected on the canvas, by Scena's ids.
    pub selected: Vec<String>,
    /// The size of the page in the window, to tell what is in view.
    pub page: [f32; 2],
    pub workspace: PathBuf,
    /// Other folders the agent works in.
    pub folders: Vec<PathBuf>,
}

/// What is beside the conversation, read from Scena just before a turn.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Scene {
    pub told: String,
    guide: Guide,
    /// It has something that words do not tell: a drawing, a picture, a page.
    pub worth_seeing: bool,
}

impl Scene {
    pub fn says(told: &str) -> Self {
        Self {
            told: told.into(),
            ..Self::default()
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
enum Guide {
    #[default]
    Start,
    Canvas,
    Artifact,
}

/// The folders the person opened to the agent besides its own, as it is told. A path in a
/// task or a note means little to an agent that does not know which ones it may read.
pub fn folders(asked: &Asked) -> Option<String> {
    if asked.folders.is_empty() {
        return None;
    }
    let mut told = String::from(
        "# Folders you work in\n\nBesides your own folder, the person opened these to you, \
         to read and to change:\n",
    );
    for folder in &asked.folders {
        let _ = writeln!(told, "- `{}`", folder.display());
    }
    Some(told)
}

/// `more` are further parts of the instructions, each beginning with its own `# heading`.
pub fn instructions(scene: &Scene, faults: Option<&str>, more: &[&str]) -> String {
    let here = match scene.guide {
        Guide::Start => include_str!("guide-start.md"),
        Guide::Canvas => include_str!("guide-canvas.md"),
        Guide::Artifact => include_str!("guide-artifact.md"),
    };
    let here = here
        .replace("{artifact}", include_str!("guide-page.md").trim())
        .replace("{colors}", &COLORS.map(|(name, _)| name).join(", "));
    let guide = include_str!("guide.md")
        .replace("{rules}", &Commands::new(BLOCK).rules())
        .replace("{here}", here.trim());
    let mut all = format!("{guide}\n## What is here now\n\n{}\n", scene.told);
    for part in more {
        // Its own heading is one level down from the guide's.
        let _ = write!(all, "\n#{}\n", part.trim());
    }
    if let Some(faults) = faults {
        let _ = write!(
            all,
            "\n## Lines of your last answer that were not done\n\n{faults}\n"
        );
    }
    all
}

/// Reads what is open. A Scena that does not answer costs the agent the view, not the turn.
pub async fn scene(cli: &Cli, asked: &Asked, names: &mut Names) -> Scene {
    let Some(subject) = &asked.subject else {
        names.leave();
        return Scene::says(&match &asked.place {
            Place::Local => "Nothing is open yet.".to_string(),
            away => format!(
                "Nothing is open yet. The person is looking at {}: a canvas you make is made \
                 there, where others may see it.",
                away.name()
            ),
        });
    };
    let mut scene = match subject.kind {
        Kind::Canvas => {
            names.turn_to(subject);
            let mut scene = Scene {
                guide: Guide::Canvas,
                ..Scene::default()
            };
            match cli.read_board(subject).await {
                Ok(board) => {
                    let pages = pages(cli, &board, asked).await;
                    scene.told = canvas(&board, asked, &pages, names);
                    scene.worth_seeing = objects(&board).any(|object| {
                        matches!(
                            object["kind"].as_str(),
                            Some("draw" | "image" | "embed" | "artifact")
                        )
                    });
                }
                Err(error) => scene.told = format!("A canvas that cannot be read: {error}."),
            }
            scene
        }
        Kind::Artifact => {
            names.leave();
            artifact(cli, subject, asked).await
        }
    };
    scene.told = cut(&scene.told, SCENE);
    scene
}

fn cut(text: &str, most: usize) -> String {
    match text.char_indices().nth(most) {
        Some((at, _)) => format!("{}…", &text[..at]),
        None => text.into(),
    }
}

/// Text from Scena on one line, so that it cannot pass for a part of the brief.
fn line(text: &str) -> String {
    cut(
        &text.split_whitespace().collect::<Vec<_>>().join(" "),
        WORDS,
    )
}

fn objects(board: &Value) -> impl Iterator<Item = &Value> {
    board["objects"].as_array().into_iter().flatten()
}

/// Where the agent finds the file of an artifact, in words that end a sentence.
fn file_of(source: &Path, id: &str, asked: &Asked) -> String {
    let real = |folder: &Path| folder.canonicalize().unwrap_or(folder.into());
    let root = real(&asked.workspace);
    if let Ok(name) = source.strip_prefix(&root) {
        return format!("file `{}`", name.display());
    }
    if asked
        .folders
        .iter()
        .any(|folder| source.starts_with(real(folder)))
    {
        return format!("file `{}`", source.display());
    }
    // Its folder is closed to the agent. It can read a copy, and the app offers the rest.
    let folder = asked.workspace.join(COPIES);
    let copy = folder.join(format!("{id}.html"));
    match std::fs::create_dir_all(&folder).and_then(|()| std::fs::copy(source, copy)) {
        Ok(_) => format!(
            "a copy to read in `{COPIES}/{id}.html`; its own file is closed to you, so to change \
             it ask the person to press Allow edits or Work on a copy"
        ),
        Err(_) => "its file cannot be read".into(),
    }
}

/// The title and the file of each artifact on a canvas, by review.
async fn pages(cli: &Cli, board: &Value, asked: &Asked) -> BTreeMap<String, String> {
    let place = asked
        .subject
        .as_ref()
        .map(|subject| subject.place.clone())
        .unwrap_or_default();
    let ids: Vec<&str> = objects(board)
        .filter_map(|object| object["review"].as_str())
        .take(PAGES)
        .collect();
    if ids.is_empty() {
        return BTreeMap::new();
    }
    let titles: BTreeMap<String, String> = cli
        .list(&place)
        .await
        .unwrap_or_default()
        .into_iter()
        .map(|item| (item.subject.id.to_string(), item.title))
        .collect();
    let found = ids.iter().map(async |id| {
        let title = titles
            .get(*id)
            .map_or("an artifact".into(), |title| format!("\"{}\"", line(title)));
        let source = match (&place, id.parse()) {
            (Place::Local, Ok(uuid)) => {
                let subject = Subject {
                    place: Place::Local,
                    kind: Kind::Artifact,
                    id: uuid,
                };
                cli.open(&subject)
                    .await
                    .ok()
                    .and_then(|opened| opened.source)
            }
            _ => None,
        };
        let file = source.map(|file| format!(", {}", file_of(&file, id, asked)));
        (id.to_string(), title + &file.unwrap_or_default())
    });
    futures::future::join_all(found).await.into_iter().collect()
}

async fn artifact(cli: &Cli, subject: &Subject, asked: &Asked) -> Scene {
    let source = cli
        .open(subject)
        .await
        .ok()
        .and_then(|opened| opened.source);
    let id = subject.id.to_string();
    let title = cli.list(&subject.place).await.unwrap_or_default();
    let title = title.iter().find(|item| item.subject == *subject);
    let title = title.map_or("untitled".into(), |item| {
        format!("\"{}\"", line(&item.title))
    });
    let mut told = match (&source, &subject.place) {
        (Some(file), _) => format!("The artifact {title}: {}.\n", file_of(file, &id, asked)),
        (None, Place::Host(_) | Place::Shared(_)) => format!(
            "The artifact {title}, published on {}. You do not have its file, so you can talk \
             about it but not change it.\n",
            subject.place.name()
        ),
        (None, Place::Local) => format!(
            "The artifact {title}. It has no file on this Mac, so you can talk about it but not \
             change it.\n"
        ),
    };
    let threads: anyhow::Result<Value> = cli
        .json(&subject.place, &["threads", "list", &id, "--json"])
        .await;
    if let Ok(threads) = threads {
        told.push_str(&open_threads(&threads));
    }
    Scene {
        told,
        guide: Guide::Artifact,
        worth_seeing: true,
    }
}

fn open_threads(list: &Value) -> String {
    let open: Vec<String> = list["threads"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|thread| thread["lifecycle"] == "open")
        .take(20)
        .map(|thread| {
            let label = thread["original_target"]["label"]
                .as_str()
                .unwrap_or("the artifact");
            let body = thread["body"].as_str().unwrap_or_default();
            format!("- on {}: {}", line(label), line(body))
        })
        .collect();
    match open.is_empty() {
        true => String::new(),
        false => format!("\nOpen comments on it:\n{}\n", open.join("\n")),
    }
}

/// What the person sees of a canvas now, as `x, y, width, height`.
fn view(board: &Value, page: [f32; 2]) -> Option<[f64; 4]> {
    // Several people can be there. Only one alone is surely the person at this window.
    let mut people = board["presence"]
        .as_array()?
        .iter()
        .filter(|one| one["agent"] != true);
    let camera = &people.next()?["camera"];
    if people.next().is_some() {
        return None;
    }
    let zoom = camera["zoom"].as_f64().filter(|zoom| *zoom > 0.)?;
    let [w, h] = page.map(|side| f64::from(side) / zoom);
    Some([camera["x"].as_f64()?, camera["y"].as_f64()?, w, h])
}

fn canvas(
    board: &Value,
    asked: &Asked,
    pages: &BTreeMap<String, String>,
    names: &mut Names,
) -> String {
    let title = line(board["title"].as_str().unwrap_or("Untitled canvas"));
    let place = asked.subject.as_ref().map(|subject| &subject.place);
    let mut told = format!("The canvas \"{title}\"");
    if let Some(place @ (Place::Host(_) | Place::Shared(_))) = place {
        let _ = write!(told, " on {}. Others see what you change", place.name());
    }
    let view = view(board, asked.page);
    let seen = view.map(|[x, y, w, h]| {
        format!(
            "The person sees x {x:.0} to {:.0} and y {y:.0} to {:.0}.",
            x + w,
            y + h
        )
    });
    let count = objects(board).count();
    if count == 0 {
        let _ = write!(told, ". It is empty. {}", seen.unwrap_or_default());
        told.push_str(" What you draw is brought into view, so begin at 0,0.");
        return told;
    }
    told.push_str(". What is on it, by the names to use in lines:\n");
    // Named first, so that an arrow can be told by its ends.
    for object in objects(board).take(NAMED) {
        if let (Some(id), Some(kind)) = (object["id"].as_str(), object["kind"].as_str()) {
            names.name(id, kind);
        }
    }
    let mut selected = vec![];
    for object in objects(board).take(NAMED) {
        let (Some(id), Some(kind)) = (object["id"].as_str(), object["kind"].as_str()) else {
            continue;
        };
        let name = names.name(id, kind);
        if asked.selected.iter().any(|one| one == id) {
            selected.push(name.clone());
        }
        let says = object["text"]
            .as_str()
            .filter(|text| !text.trim().is_empty());
        let says = says
            .map(|text| format!(", says \"{}\"", line(text)))
            .unwrap_or_default();
        if let (Some(from), Some(to)) = (object["from"].as_str(), object["to"].as_str()) {
            let (from, to) = (names.name(from, "object"), names.name(to, "object"));
            let _ = writeln!(told, "- {name}: {from} to {to}{says}");
            continue;
        }
        let at = |key: &str| object[key].as_f64().unwrap_or_default().round();
        // What is in a frame is kept by its place in it. The agent is told places on the canvas.
        let frame = object["frame"].as_str();
        let frame = frame.and_then(|id| objects(board).find(|one| one["id"] == id));
        let from = |key: &str| {
            frame
                .and_then(|frame| frame[key].as_f64())
                .unwrap_or_default()
        };
        let (x, y) = (at("x") + from("x").round(), at("y") + from("y").round());
        let (w, h) = (at("w"), at("h"));
        let inside = frame.and_then(|frame| Some(names.name(frame["id"].as_str()?, "frame")));
        let inside = inside
            .map(|frame| format!(" in {frame}"))
            .unwrap_or_default();
        let page = object["review"]
            .as_str()
            .and_then(|review| pages.get(review));
        let page = page.map(|page| format!(", {page}")).unwrap_or_default();
        let _ = write!(
            told,
            "- {name} ({kind}{inside}): at {x},{y}, {w} by {h}{says}{page}"
        );
        for message in object["messages"].as_array().into_iter().flatten() {
            let who = line(message["name"].as_str().unwrap_or("Someone"));
            let _ = write!(
                told,
                "\n  {who}: {}",
                line(message["text"].as_str().unwrap_or(""))
            );
        }
        told.push('\n');
    }
    if count > NAMED {
        let _ = writeln!(told, "And {} more.", count - NAMED);
    }
    if let Some(seen) = seen {
        let _ = writeln!(told, "\n{seen}");
    }
    if !selected.is_empty() {
        let _ = writeln!(
            told,
            "\n**Selected now: {}.** That is what \"this\" means.",
            selected.join(", ")
        );
    }
    told
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use uuid::Uuid;

    fn asked(selected: &[&str]) -> Asked {
        let id = Uuid::nil();
        Asked {
            subject: Some(Subject {
                place: Place::Local,
                kind: Kind::Canvas,
                id,
            }),
            selected: selected.iter().map(|id| id.to_string()).collect(),
            page: [900., 600.],
            ..Asked::default()
        }
    }

    #[test]
    fn a_canvas_is_told_by_names_with_what_is_selected_and_seen() {
        let mut names = Names::default();
        let board = json!({"title":"Flow","objects":[
            {"id":"1","kind":"artifact","x":0.0,"y":0.4,"w":640.0,"h":480.0,"review":"r"},
            {"id":"2","kind":"note","x":700.0,"y":0.0,"w":240.0,"h":160.0,"text":"Who\n\n## pays?"},
            {"id":"4","kind":"frame","x":100.0,"y":900.0,"w":280.0,"h":160.0,"text":"Bank"},
            {"id":"5","kind":"rect","x":40.0,"y":40.0,"w":200.0,"h":80.0,"text":"Ledger","frame":"4"},
            {"id":"3","kind":"arrow","from":"1","to":"2","text":"asks"}
        ],"presence":[
            {"agent":true,"camera":{"x":9,"y":9,"zoom":1}},
            {"camera":{"x":-100.0,"y":-50.0,"zoom":0.5}}
        ]});
        let pages = BTreeMap::from([("r".to_string(), "\"Pay\", file `pay.html`".to_string())]);
        let told = canvas(&board, &asked(&["2"]), &pages, &mut names);
        assert!(
            told.contains("- artifact-1 (artifact): at 0,0, 640 by 480, \"Pay\", file `pay.html`")
        );
        assert!(
            told.contains("says \"Who ## pays?\""),
            "what people wrote stays on one line"
        );
        assert!(told.contains("- arrow-1: artifact-1 to note-1, says \"asks\""));
        assert!(told.contains("x -100 to 1700 and y -50 to 1150"));
        assert!(
            told.contains("- rect-1 (rect in frame-1): at 140,940"),
            "{told}"
        );
        assert!(told.contains("Selected now: note-1."));
        assert!(!canvas(&board, &asked(&[]), &pages, &mut names).contains("Selected"));
    }

    #[test]
    fn two_people_have_no_one_view() {
        let person = json!({"camera":{"x":0,"y":0,"zoom":1}});
        assert!(view(&json!({"presence":[person]}), [1., 1.]).is_some());
        assert_eq!(view(&json!({"presence":[person, person]}), [1., 1.]), None);
        assert_eq!(view(&json!({"presence":[]}), [1., 1.]), None);
    }

    #[test]
    fn each_place_has_its_own_guide() {
        let told = |guide| {
            instructions(
                &Scene {
                    guide,
                    ..Scene::default()
                },
                None,
                &[],
            )
        };
        let (start, canvas) = (told(Guide::Start), told(Guide::Canvas));
        assert!(canvas.contains("{\"box\"") && canvas.contains("brown, red"));
        assert!(start.contains("{\"canvas\"") && !canvas.contains("{\"canvas\""));
        for all in [start, canvas, told(Guide::Artifact)] {
            assert!(all.contains("```scena"));
            for left in ["{rules}", "{here}", "{artifact}", "{colors}"] {
                assert!(!all.contains(left), "{left}");
            }
        }
        assert!(instructions(&Scene::default(), Some("- x: no"), &[]).contains("were not done"));
        let skilled = instructions(
            &Scene::default(),
            None,
            &["# Collaborate\n\nBe a co-author."],
        );
        assert!(skilled.contains("\n## Collaborate\n\nBe a co-author."));
        let mut asked = Asked::default();
        assert_eq!(folders(&asked), None);
        asked.folders = vec!["/code/shop".into()];
        assert!(
            folders(&asked)
                .unwrap()
                .ends_with("to change:\n- `/code/shop`\n")
        );
    }

    #[test]
    fn a_file_that_is_closed_to_the_agent_can_be_read_as_a_copy() {
        let all = tempfile::tempdir().unwrap();
        let root = all.path().canonicalize().unwrap();
        let asked = Asked {
            workspace: root.join("work"),
            folders: vec![root.join("shop")],
            ..Asked::default()
        };
        for name in ["work", "shop", "other"] {
            std::fs::create_dir(root.join(name)).unwrap();
            std::fs::write(root.join(name).join("a.html"), name).unwrap();
        }
        assert_eq!(
            file_of(&root.join("work/a.html"), "id", &asked),
            "file `a.html`"
        );
        assert!(file_of(&root.join("shop/a.html"), "id", &asked).starts_with("file `/"));
        assert!(file_of(&root.join("other/a.html"), "id", &asked).contains(".scena/id.html"));
        assert_eq!(
            std::fs::read_to_string(root.join("work/.scena/id.html")).unwrap(),
            "other"
        );
    }
}
