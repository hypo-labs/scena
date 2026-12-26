use super::{
    Client, board_path, board_version, chromium, find_object, finite_number, objects,
    positive_number, print_json,
};
use crate::store::boards::{Object, requests, validate_references};
use anyhow::{Context, Result, ensure};
use axum::http::Method;
use clap::Args;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    io::{Write, stdout},
    path::Path,
};
use uuid::Uuid;

#[derive(Args)]
pub(crate) struct Area {
    /// Limit inspection to this object. Repeat for a selection.
    #[arg(long, value_name = "ID", conflicts_with_all = ["region", "session"])]
    object: Vec<String>,
    /// World coordinates for the requested area.
    #[arg(long, num_args = 4, value_names = ["X", "Y", "WIDTH", "HEIGHT"],
        allow_hyphen_values = true, value_parser = finite_number, conflicts_with = "session")]
    region: Vec<f64>,
    /// Read the selection or camera from this presence session.
    #[arg(long)]
    session: Option<Uuid>,
    /// Output pixels per world unit. Defaults to a scale that fits the area.
    #[arg(long, value_parser = positive_number)]
    zoom: Option<f64>,
    /// Hide canvas annotations in the PNG.
    #[arg(long)]
    clean: bool,
}

#[derive(Clone, Copy)]
struct Bounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl Bounds {
    fn intersects(self, other: Self) -> bool {
        self.x <= other.x + other.width
            && self.x + self.width >= other.x
            && self.y <= other.y + other.height
            && self.y + self.height >= other.y
    }

    fn union(self, other: Self) -> Self {
        let x = self.x.min(other.x);
        let y = self.y.min(other.y);
        Self {
            x,
            y,
            width: (self.x + self.width).max(other.x + other.width) - x,
            height: (self.y + self.height).max(other.y + other.height) - y,
        }
    }

    fn pad(self, world_units: f64) -> Self {
        Self {
            x: self.x - world_units,
            y: self.y - world_units,
            width: self.width + world_units * 2.0,
            height: self.height + world_units * 2.0,
        }
    }

    fn json(self) -> Value {
        json!({"x": self.x, "y": self.y, "width": self.width, "height": self.height})
    }
}

const DEFAULT_AREA: Bounds = Bounds {
    x: 0.0,
    y: 0.0,
    width: 1280.0,
    height: 800.0,
};
const MAX_IMAGE_SIDE: f64 = 4096.0;

fn number(value: &Value, field: &str) -> f64 {
    value[field].as_f64().unwrap_or(0.0)
}

fn world_bounds(board: &Value, item: &Value, ancestors: &mut HashSet<String>) -> Result<Bounds> {
    let mut bounds = Bounds {
        x: number(item, "x"),
        y: number(item, "y"),
        width: number(item, "w"),
        height: number(item, "h"),
    };
    let id = item["id"].as_str().context("missing canvas object ID")?;
    ancestors.insert(id.to_owned());
    let mut parent = container_id(item);
    while let Some(id) = parent {
        ensure!(
            ancestors.insert(id.to_owned()),
            "cyclic canvas links at object {id}"
        );
        let current = find_object(board, id)?;
        bounds.x += number(current, "x");
        bounds.y += number(current, "y");
        parent = container_id(current);
    }
    ancestors.clear();
    Ok(bounds)
}

fn container_id(item: &Value) -> Option<&str> {
    item["anchor"].as_str().or_else(|| item["frame"].as_str())
}

fn map_geometry(items: &[Object]) -> Result<HashMap<&str, &Object>> {
    let map: HashMap<_, _> = items.iter().map(|item| (item.id.as_str(), item)).collect();
    ensure!(map.len() == items.len(), "duplicate canvas object ID");
    validate_references(&map).map_err(|_| anyhow::anyhow!("invalid canvas object links"))?;
    Ok(map)
}

impl From<requests::Region> for Bounds {
    fn from(value: requests::Region) -> Self {
        Self {
            x: value.x,
            y: value.y,
            width: value.w,
            height: value.h,
        }
    }
}

type Geometry = HashMap<String, (Bounds, Option<Bounds>)>;

fn board_geometry(board: &Value) -> Result<Geometry> {
    let items: Vec<Object> =
        serde_json::from_value(board["objects"].clone()).context("invalid canvas geometry")?;
    let map = map_geometry(&items)?;
    Ok(items
        .iter()
        .map(|item| {
            let (bounds, visible) = requests::geometry(item, &map);
            (item.id.clone(), (bounds.into(), visible.map(Bounds::from)))
        })
        .collect())
}

pub(super) fn detach_arrows(snapshot: &Value, removed: &HashSet<String>) -> Result<Vec<Value>> {
    let items: Vec<Object> =
        serde_json::from_value(snapshot["objects"].clone()).context("invalid canvas geometry")?;
    let map = map_geometry(&items)?;
    items
        .iter()
        .filter(|item| !removed.contains(&item.id))
        .filter_map(|item| requests::detach_arrow(item, &map, removed))
        .map(|item| serde_json::to_value(item).context("serializing detached arrow"))
        .collect()
}

fn geometry_for(geometry: &Geometry, item: &Value) -> Result<(Bounds, Option<Bounds>)> {
    let id = item["id"].as_str().context("missing canvas object ID")?;
    geometry
        .get(id)
        .copied()
        .context("missing canvas object geometry")
}

pub(super) fn object_center(board: &Value, id: &str) -> Result<(f64, f64)> {
    let items: Vec<Object> =
        serde_json::from_value(board["objects"].clone()).context("invalid canvas geometry")?;
    let map = map_geometry(&items)?;
    let item = map.get(id).context("missing canvas object ID")?;
    Ok(center(requests::geometry(item, &map).0.into()))
}

pub(super) fn detach_thread(snapshot: &Value, thread: &Value) -> Result<Value> {
    let bounds = world_bounds(snapshot, thread, &mut HashSet::new())?;
    let mut detached = thread.clone();
    detached["x"] = json!(bounds.x);
    detached["y"] = json!(bounds.y);
    detached
        .as_object_mut()
        .context("invalid thread")?
        .remove("anchor");
    Ok(detached)
}

fn center(bounds: Bounds) -> (f64, f64) {
    (
        bounds.x + bounds.width / 2.0,
        bounds.y + bounds.height / 2.0,
    )
}

fn area_for(board: &Value, area: &Area, geometry: &Geometry) -> Result<(Bounds, Vec<String>)> {
    if let [x, y, width, height] = area.region.as_slice() {
        ensure!(
            *width > 0.0 && *height > 0.0,
            "region width and height must be positive"
        );
        return Ok((
            Bounds {
                x: *x,
                y: *y,
                width: *width,
                height: *height,
            },
            Vec::new(),
        ));
    }
    let mut selected = area.object.clone();
    let mut fallback = DEFAULT_AREA;
    if let Some(session) = area.session {
        let session = session.to_string();
        let presence = board["presence"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|entry| entry["session"].as_str() == Some(&session))
            .context("presence session not found on canvas")?;
        selected = presence["selection"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|id| id.as_str().map(str::to_owned))
            .collect();
        let camera = &presence["camera"];
        if let Some(zoom) = camera["zoom"].as_f64().filter(|value| *value > 0.0) {
            fallback = Bounds {
                x: number(camera, "x"),
                y: number(camera, "y"),
                width: DEFAULT_AREA.width / zoom,
                height: DEFAULT_AREA.height / zoom,
            };
        }
        if selected.is_empty() {
            return Ok((fallback, selected));
        }
    }
    let items = if selected.is_empty() {
        objects(board)?.iter().collect::<Vec<_>>()
    } else {
        selected
            .iter()
            .map(|id| find_object(board, id))
            .collect::<Result<Vec<_>>>()?
    };
    let mut combined: Option<Bounds> = None;
    for item in items {
        let (bounds, visible) = geometry_for(geometry, item)?;
        let visible = visible.or_else(|| (!selected.is_empty()).then_some(bounds));
        if let Some(bounds) = visible {
            combined = Some(combined.map_or(bounds, |current| current.union(bounds)));
        }
    }
    Ok((
        combined.map_or(fallback, |bounds| bounds.pad(24.0)),
        selected,
    ))
}

pub(super) async fn context(
    client: &Client,
    board: Uuid,
    object: &str,
    output: Option<&Path>,
) -> Result<()> {
    let mut path = url::Url::parse(&client.origin())?;
    path.path_segments_mut()
        .map_err(|_| anyhow::anyhow!("invalid canvas URL"))?
        .clear()
        .extend(["api", "boards", &board.to_string(), "context", object]);
    let png = client.request(Method::GET, path.path(), None).await?;
    write_png(&png, output)?;
    if let Some(output) = output {
        print_json(
            &json!({"board": board, "object": object, "source": "live_context", "png": output}),
        )?;
    }
    Ok(())
}

pub(super) async fn run(
    client: &Client,
    board: Uuid,
    area: Area,
    output: Option<&Path>,
    inspect: bool,
) -> Result<()> {
    let snapshot = client.read(board).await?;
    let version = board_version(&snapshot)?;
    let geometry = board_geometry(&snapshot)?;
    let (bounds, selected) = area_for(&snapshot, &area, &geometry)?;
    let zoom = area
        .zoom
        .unwrap_or_else(|| (MAX_IMAGE_SIDE / bounds.width.max(bounds.height)).min(1.0));
    let width = (bounds.width * zoom).ceil();
    let height = (bounds.height * zoom).ceil();
    ensure!(
        width.is_finite()
            && height.is_finite()
            && width >= 1.0
            && height >= 1.0
            && width <= MAX_IMAGE_SIDE
            && height <= MAX_IMAGE_SIDE,
        "capture size must be between 1 and 4096 pixels per side; choose a smaller region or zoom"
    );
    let width = width as u32;
    let height = height as u32;
    let viewport = Bounds {
        width: f64::from(width) / zoom,
        height: f64::from(height) / zoom,
        ..bounds
    };
    ensure!(
        viewport.width.is_finite() && viewport.height.is_finite(),
        "zoom produces an invalid canvas area"
    );
    let mut included = Vec::new();
    let mut expected_cards = BTreeMap::new();
    for item in objects(&snapshot)? {
        let (_, visible) = geometry_for(&geometry, item)?;
        let Some(item_bounds) = visible else {
            continue;
        };
        if item_bounds.intersects(viewport) {
            if item["kind"] == "artifact" {
                let id = item["id"].as_str().context("missing canvas object ID")?;
                let review = item["review"]
                    .as_str()
                    .context("missing canvas artifact review")?;
                expected_cards.insert(id, Uuid::parse_str(review)?);
            }
            included.push(json!({"object": item, "bounds": item_bounds.json()}));
        }
    }
    let mut reports = Vec::new();
    let mut elements = Vec::new();
    let mut cards = Vec::new();
    let needs_png = !inspect || output.is_some();
    if needs_png || (inspect && !expected_cards.is_empty()) {
        let mut url = url::Url::parse(&client.board_url(board))?;
        url.query_pairs_mut()
            .append_pair("capture", "1")
            .append_pair("x", &bounds.x.to_string())
            .append_pair("y", &bounds.y.to_string())
            .append_pair("zoom", &zoom.to_string());
        if area.clean {
            url.query_pairs_mut().append_pair("clean", "1");
        }
        let access = match client {
            Client::Local(_) => chromium::Access::Local,
            Client::Hosted(remote) => remote
                .credential()
                .map_or(chromium::Access::Local, chromium::Access::Hosted),
            Client::Peer(peer) => chromium::Access::Peer(peer),
        };
        let label = if inspect {
            "Inspecting canvas"
        } else {
            "Capturing canvas"
        };
        let rendered = with_presence(
            client,
            board,
            bounds,
            zoom,
            &selected,
            label,
            chromium::render(chromium::Render {
                url,
                width,
                height,
                version,
                access,
                png: needs_png,
                elements: inspect,
            }),
        )
        .await?;
        elements = rendered.elements;
        cards = rendered.cards;
        if inspect {
            let revisions = revisions_for_cards(&expected_cards, &cards)?;
            for (review, revision) in revisions {
                let state = client.get(&format!("/api/reviews/{review}")).await?;
                ensure!(
                    state["revision"].as_str() == Some(revision),
                    "preview revision changed for review {review}; retry the command"
                );
                reports.push(
                    json!({"review": review, "revision": revision, "threads": state["threads"]}),
                );
            }
        }
        if let Some(png) = rendered.png {
            write_png(&png, output)?;
        }
    }
    if inspect || output.is_some() {
        let mut result = json!({
            "schema_version": 1, "board": board, "version": version, "region": bounds.json(),
            "selection": selected, "source": "fresh_render", "pixels": {"width":width, "height":height},
        });
        if inspect {
            result["objects"] = json!(included);
            result["reviews"] = json!(reports);
            result["artifacts"] = json!(elements);
            result["rendered_cards"] = json!(cards);
            result["screenshots"] = snapshot
                .get("screenshots")
                .cloned()
                .unwrap_or_else(|| json!([]));
        }
        if let Some(path) = output {
            result["png"] = json!(path);
        }
        print_json(&result)?;
    }
    Ok(())
}

fn revisions_for_cards<'a>(
    expected: &BTreeMap<&str, Uuid>,
    cards: &'a [Value],
) -> Result<BTreeMap<Uuid, &'a str>> {
    let mut by_review = BTreeMap::new();
    let mut seen = HashSet::new();
    for card in cards {
        let id = card["object_id"]
            .as_str()
            .context("missing rendered artifact ID")?;
        let review = card["review"]
            .as_str()
            .context("missing rendered artifact review")?;
        let review = Uuid::parse_str(review)?;
        ensure!(
            expected.get(id) == Some(&review) && seen.insert(id),
            "rendered artifacts changed during inspection; retry the command"
        );
        let revision = card["revision"]
            .as_str()
            .filter(|revision| !revision.is_empty())
            .with_context(|| format!("missing rendered revision for review {review}"))?;
        if let Some(previous) = by_review.insert(review, revision) {
            ensure!(
                revision == previous,
                "rendered cards show different revisions for review {review}; retry the command"
            );
        }
    }
    ensure!(
        seen.len() == expected.len(),
        "a rendered artifact is missing; retry the command"
    );
    Ok(by_review)
}

async fn with_presence<T>(
    client: &Client,
    board: Uuid,
    bounds: Bounds,
    zoom: f64,
    selection: &[String],
    activity: &str,
    task: impl Future<Output = Result<T>>,
) -> Result<T> {
    let existing = super::agent_session()?;
    let session = existing.unwrap_or_else(Uuid::new_v4);
    let presence = json!({
        "session":session, "agent":true, "activity":activity, "busy":true, "selection":selection,
        "x":bounds.x + bounds.width / 2., "y":bounds.y + bounds.height / 2., "camera":{"x":bounds.x,"y":bounds.y,"zoom":zoom},
    });
    let path = format!("{}/presence", board_path(board));
    let update = || client.request(Method::POST, &path, Some(presence.clone()));
    // Read access is enough to inspect. Some viewer links may not allow presence.
    let joined = update().await.is_ok();
    tokio::pin!(task);
    let rendered = loop {
        tokio::select! {
            result = &mut task => break result,
            _ = tokio::time::sleep(std::time::Duration::from_secs(5)), if joined => {
                let _ = update().await;
            }
        }
    };
    if joined {
        let completed = if existing.is_some() {
            json!({"session":session,"agent":true,"busy":false,"activity": if rendered.is_ok() {"Inspection complete"} else {"Inspection failed"}})
        } else {
            json!({"session":session,"leave":true})
        };
        let _ = client.presence(board, completed).await;
    }
    rendered
}

pub(super) fn write_png(png: &[u8], output: Option<&Path>) -> Result<()> {
    ensure!(
        png.starts_with(b"\x89PNG\r\n\x1a\n"),
        "server did not return a PNG image"
    );
    if let Some(output) = output {
        let directory = output
            .parent()
            .filter(|path| !path.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        let mut file = tempfile::NamedTempFile::new_in(directory)?;
        file.write_all(png)?;
        file.persist(output)
            .with_context(|| format!("writing {}", output.display()))?;
    } else {
        stdout().lock().write_all(png)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arrow_bounds_follow_the_current_ports_and_free_endpoint() {
        let board = json!({"objects": [
            {"id":"origin","kind":"rect","x":100,"y":100,"w":100,"h":100},
            {"id":"arrow","kind":"arrow","x":10,"y":10,"w":200,"h":140,"from":"origin","points":[[0,0],[400,140]]},
        ]});
        let arrow = find_object(&board, "arrow").unwrap();
        let bounds = geometry_for(&board_geometry(&board).unwrap(), arrow)
            .unwrap()
            .0;
        assert_eq!(
            bounds.json(),
            json!({"x":206.25,"y":150.0,"width":203.75,"height":0.0})
        );
    }

    #[test]
    fn cli_bounds_include_waypoints_and_survive_unbinding_a_deleted_shape() {
        let board = json!({"objects":[
            {"id":"left","kind":"rect","x":0,"y":0,"w":100,"h":100},
            {"id":"right","kind":"rect","x":300,"y":0,"w":100,"h":100},
            {"id":"arrow","kind":"arrow","x":50,"y":50,"w":300,"h":100,
             "from":"left","to":"right","from_port":[1,0.5],"points":[[0,0],[150,100],[300,0]]},
            {"id":"connection","kind":"connection","x":50,"y":50,"w":300,"h":100,
             "from":"left","to":"right"}
        ]});
        let geometry = board_geometry(&board).unwrap();
        assert_eq!(
            geometry["arrow"].0.json(),
            json!({"x":100.0,"y":50.0,"width":193.75,"height":100.0})
        );
        let (detached, removed) = super::super::removal_set(&board, vec!["left".into()]).unwrap();
        assert_eq!(removed, ["left", "connection"]);
        assert_eq!(detached.len(), 1);
        assert_eq!(detached[0]["id"], "arrow");
        assert!(detached[0]["from"].is_null() && detached[0]["from_port"].is_null());
        assert_eq!(detached[0]["to"], "right");
        assert_eq!(detached[0]["points"].as_array().unwrap().len(), 3);
    }

    #[test]
    fn reports_require_one_consistent_rendered_revision_per_review() {
        let review = Uuid::new_v4();
        let expected = BTreeMap::from([("left", review), ("right", review)]);
        let left = json!({"object_id":"left","review":review,"revision":"abc"});
        let right = json!({"object_id":"right","review":review,"revision":"abc"});
        assert!(revisions_for_cards(&expected, std::slice::from_ref(&left)).is_err());
        assert_eq!(
            revisions_for_cards(&expected, &[left.clone(), right.clone()]).unwrap()[&review],
            "abc"
        );
        let mut stale = right;
        stale["revision"] = json!("def");
        assert!(revisions_for_cards(&expected, &[left, stale]).is_err());
    }

    #[test]
    fn inspection_uses_only_the_requested_sessions_selection_or_camera() {
        let session = Uuid::new_v4();
        let mut board = json!({
            "objects":[
                {"id":"left","kind":"rect","x":-100,"y":10,"w":50,"h":40},
                {"id":"right","kind":"rect","x":200,"y":-50,"w":40,"h":30},
                {"id":"other","kind":"rect","x":800,"y":800,"w":100,"h":100}
            ],
            "presence":[
                {"session":Uuid::new_v4(),"selection":["other"]},
                {"session":session,"selection":["right","left"],"camera":{"x":-70,"y":42,"zoom":2}}
            ]
        });
        let geometry = board_geometry(&board).unwrap();
        let area = Area {
            object: vec![],
            region: vec![],
            session: Some(session),
            zoom: None,
            clean: false,
        };
        let (bounds, selected) = area_for(&board, &area, &geometry).unwrap();
        assert_eq!(selected, ["right", "left"]);
        assert_eq!(
            bounds.json(),
            json!({"x":-124.0,"y":-74.0,"width":388.0,"height":148.0})
        );

        board["presence"][1]["selection"] = json!([]);
        let (camera, selected) = area_for(&board, &area, &geometry).unwrap();
        assert!(selected.is_empty());
        assert_eq!(
            camera.json(),
            json!({"x":-70.0,"y":42.0,"width":640.0,"height":400.0})
        );

        // A stale selection or session must not expand the capture to the full canvas.
        board["presence"][1]["selection"] = json!(["deleted"]);
        assert!(area_for(&board, &area, &geometry).is_err());
        board["presence"] = json!([]);
        assert!(area_for(&board, &area, &geometry).is_err());
    }

    #[test]
    fn inspection_refuses_ambiguous_or_incomplete_rendered_evidence() {
        let review = Uuid::new_v4();
        let other = Uuid::new_v4();
        let expected = BTreeMap::from([("first", review), ("second", other)]);
        let first = json!({"object_id":"first","review":review,"revision":"v1"});
        let second = json!({"object_id":"second","review":other,"revision":"v2"});
        let check = |cards: &[Value]| revisions_for_cards(&expected, cards).is_err();
        assert!(!check(&[second.clone(), first.clone()]));
        assert!(check(&[first.clone(), second.clone(), first.clone()]));
        for change in [
            json!({"object_id":"second","review":review,"revision":"v1"}),
            json!({"object_id":"second","review":other,"revision":""}),
            json!({"object_id":"second","review":other}),
            json!({"object_id":"unexpected","review":other,"revision":"v2"}),
        ] {
            assert!(check(&[first.clone(), change.clone()]), "{change}");
        }
    }

    #[test]
    fn selection_uses_world_coordinates_for_anchored_objects() {
        let board = json!({"objects": [
            {"id":"artifact","kind":"artifact","x":100,"y":200,"w":100,"h":100},
            {"id":"note","kind":"note","x":10,"y":20,"w":50,"h":80,"anchor":"artifact"},
        ]});
        let area = Area {
            object: vec!["note".into()],
            region: vec![],
            session: None,
            zoom: None,
            clean: false,
        };
        let (bounds, _) = area_for(&board, &area, &board_geometry(&board).unwrap()).unwrap();
        assert_eq!(
            bounds.json(),
            json!({"x":86.0,"y":196.0,"width":98.0,"height":128.0})
        );
    }

    #[test]
    fn framed_content_uses_world_coordinates_and_cascades_on_removal() {
        let board = json!({"objects": [
            {"id":"frame","kind":"frame","x":100,"y":200,"w":300,"h":300},
            {"id":"artifact","kind":"artifact","x":30,"y":20,"w":100,"h":100,"frame":"frame"},
            {"id":"line","kind":"line","x":10,"y":15,"w":60,"h":2,"anchor":"artifact","points":[[0,2],[60,0]]},
            {"id":"thread","kind":"thread","x":5,"y":6,"w":24,"h":24,"anchor":"line"},
        ]});
        let line = find_object(&board, "line").unwrap();
        let bounds = geometry_for(&board_geometry(&board).unwrap(), line)
            .unwrap()
            .0;
        assert_eq!(
            bounds.json(),
            json!({"x":140.0,"y":235.0,"width":60.0,"height":2.0})
        );

        let (detached, removed) = super::super::removal_set(&board, vec!["frame".into()]).unwrap();
        assert_eq!(removed, ["frame", "artifact", "line"]);
        assert_eq!(
            detached,
            vec![json!({"id":"thread","kind":"thread","x":145.0,"y":241.0,"w":24,"h":24})]
        );
    }

    #[test]
    fn framed_content_bounds_match_the_clipped_region() {
        let board = json!({"objects": [
            {"id":"frame","kind":"frame","x":100,"y":200,"w":100,"h":100},
            {"id":"note","kind":"note","x":75,"y":80,"w":50,"h":50,"frame":"frame"},
        ]});
        let note = find_object(&board, "note").unwrap();
        let visible = geometry_for(&board_geometry(&board).unwrap(), note)
            .unwrap()
            .1
            .unwrap();
        assert_eq!(
            visible.json(),
            json!({"x":175.0,"y":280.0,"width":25.0,"height":20.0})
        );
    }
}
