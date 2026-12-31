//! The rooms of the canvases: what the person's agents on each tell each other. A room, what
//! is said in it and how an agent is told of it are Yokai's (`yokai::chat::team`). The app
//! keeps one room for each canvas, all in one file that is the person's alone. Scena knows
//! nothing of it.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use yokai::chat::team::Room;
pub use yokai::chat::team::{Kind, Said};

use crate::scena::Subject;
use crate::settings::write_private;

/// The room of one canvas, kept as `{canvas, said}`.
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Kept {
    canvas: Subject,
    #[serde(flatten)]
    room: Room,
}

/// Every room, by canvas.
#[derive(Default)]
pub struct Rooms {
    file: PathBuf,
    rooms: Vec<Kept>,
}

impl Rooms {
    pub fn open(file: &Path) -> Self {
        let rooms = std::fs::read(file)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        Self {
            file: file.into(),
            rooms,
        }
    }

    fn room(&self, canvas: &Subject) -> Option<&Room> {
        let kept = self.rooms.iter().find(|kept| kept.canvas == *canvas);
        kept.map(|kept| &kept.room)
    }

    pub fn of(&self, canvas: &Subject) -> &[Said] {
        self.room(canvas).map_or(&[], Room::said)
    }

    pub fn add(&mut self, canvas: &Subject, said: Said) {
        if said.words.is_empty() {
            return;
        }
        let at = match self.rooms.iter().position(|kept| kept.canvas == *canvas) {
            Some(at) => at,
            None => {
                self.rooms.push(Kept {
                    canvas: canvas.clone(),
                    room: Room::default(),
                });
                self.rooms.len() - 1
            }
        };
        self.rooms[at].room.add(said);
        self.save();
    }

    pub fn clear(&mut self, canvas: &Subject) {
        self.rooms.retain(|kept| kept.canvas != *canvas);
        self.save();
    }

    fn save(&self) {
        let kept = serde_json::to_vec(&self.rooms).map_err(anyhow::Error::from);
        if let Err(error) = kept.and_then(|bytes| write_private(&self.file, &bytes)) {
            eprintln!("scena: {error:#}");
        }
    }

    /// What an agent of the canvas is told of its room before it works.
    pub fn told(&self, canvas: &Subject) -> String {
        match self.room(canvas) {
            Some(room) => room.told(),
            None => Room::default().told(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scena::{Kind as What, Place};

    fn canvas(n: u128) -> Subject {
        Subject {
            place: Place::Local,
            kind: What::Canvas,
            id: uuid::Uuid::from_u128(n),
        }
    }

    #[test]
    fn each_canvas_has_a_room_of_its_own_that_is_there_the_next_time() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("rooms.json");
        let mut rooms = Rooms::open(&file);
        let (one, other) = (canvas(1), canvas(2));
        assert!(rooms.told(&one).contains("Nothing was said in it yet."));
        let asked = Said::now(
            "Orchestrator",
            Some("Research"),
            "Find the limit",
            Kind::Task,
        );
        rooms.add(&one, asked);
        rooms.add(&one, Said::now("Research", None, "  ", Kind::Post));
        rooms.add(
            &other,
            Said::now("The person", None, "Use blue", Kind::Post),
        );
        let told = rooms.told(&one);
        assert!(
            told.contains("- Orchestrator asks Research: Find the limit\n"),
            "{told}"
        );
        assert!(!told.contains("Use blue") && rooms.of(&one).len() == 1);
        // The file keeps a room as its canvas and what was said, and is read back.
        let kept: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        assert_eq!(kept[0]["said"][0]["kind"], "task");
        assert!(kept[0]["canvas"].is_object() && kept[0].get("room").is_none());
        let again = Rooms::open(&file);
        assert_eq!(again.of(&other)[0].words, "Use blue");
        rooms.clear(&other);
        assert!(Rooms::open(&file).of(&other).is_empty());
        assert_eq!(Rooms::open(&file).of(&one).len(), 1);
    }
}
