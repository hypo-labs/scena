use super::{
    Client, board_path, board_version, chromium, find_object, finite_number, objects,
    positive_number, print_json,
};
use anyhow::{Context, Result, ensure};
use axum::http::Method;
use clap::Args;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashSet},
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
    /// Hide board annotations in the PNG.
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

    fn intersection(self, other: Self) -> Option<Self> {
        if !self.intersects(other) {
            return None;
        }
        let x = self.x.max(other.x);
        let y = self.y.max(other.y);
        Some(Self {
            x,
            y,
            width: (self.x + self.width).min(other.x + other.width) - x,
            height: (self.y + self.height).min(other.y + other.height) - y,
        })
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
    let id = item["id"].as_str().context("missing board object ID")?;
    ensure!(
        ancestors.insert(id.to_owned()),
        "cyclic board links at object {id}"
    );
    let mut bounds = Bounds {
        x: number(item, "x"),
        y: number(item, "y"),
        width: number(item, "w"),
        height: number(item, "h"),
    };
    if let Some(anchor) = container_id(item) {
        let anchor = world_bounds(board, find_object(board, anchor)?, ancestors)?;
        bounds.x += anchor.x;
        bounds.y += anchor.y;
    }
    ancestors.remove(id);
    Ok(bounds)
}

fn container_id(item: &Value) -> Option<&str> {
    item["anchor"].as_str().or_else(|| item["frame"].as_str())
}

fn clipped_bounds(board: &Value, item: &Value, bounds: Bounds) -> Result<Option<Bounds>> {
    if matches!(item["kind"].as_str(), Some("thread" | "connection"))
        || item["from"].is_string()
        || item["to"].is_string()
    {
        return Ok(Some(bounds));
    }
    let mut parent = container_id(item);
    let mut seen = HashSet::new();
    while let Some(id) = parent {
        ensure!(seen.insert(id), "cyclic board links at object {id}");
        let current = find_object(board, id)?;
        if current["kind"] == "frame" {
            let frame = world_bounds(board, current, &mut HashSet::new())?;
            return Ok(bounds.intersection(frame));
        }
        parent = container_id(current);
    }
    Ok(Some(bounds))
}

pub(super) fn object_center(board: &Value, id: &str) -> Result<(f64, f64)> {
    Ok(center(object_bounds(
        board,
        find_object(board, id)?,
        &mut HashSet::new(),
    )?))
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

fn object_bounds(board: &Value, item: &Value, ancestors: &mut HashSet<String>) -> Result<Bounds> {
    let bounds = world_bounds(board, item, ancestors)?;
    if !matches!(item["kind"].as_str(), Some("arrow" | "line" | "connection")) {
        return Ok(bounds);
    }
    let from = line_target(board, item, "from", ancestors)?;
    let to = line_target(board, item, "to", ancestors)?;
    let fixed_start = line_point(item, 0, bounds, (0.0, 0.0));
    let fixed_end = line_point(item, 1, bounds, (bounds.width, bounds.height));
    let start = from.map_or(fixed_start, |(shape, kind)| {
        port(
            shape,
            to.map_or(fixed_end, |(bounds, _)| center(bounds)),
            kind,
        )
    });
    let end = to.map_or(fixed_end, |(shape, kind)| {
        port(
            shape,
            from.map_or(fixed_start, |(bounds, _)| center(bounds)),
            kind,
        )
    });
    Ok(Bounds {
        x: start.0.min(end.0),
        y: start.1.min(end.1),
        width: (start.0 - end.0).abs(),
        height: (start.1 - end.1).abs(),
    })
}

fn line_target<'a>(
    board: &'a Value,
    item: &Value,
    key: &str,
    ancestors: &mut HashSet<String>,
) -> Result<Option<(Bounds, &'a str)>> {
    item[key]
        .as_str()
        .map(|id| {
            let target = find_object(board, id)?;
            Ok((
                world_bounds(board, target, ancestors)?,
                target["kind"].as_str().unwrap_or_default(),
            ))
        })
        .transpose()
}

fn line_point(item: &Value, index: usize, bounds: Bounds, fallback: (f64, f64)) -> (f64, f64) {
    let point = &item["points"][index];
    (
        bounds.x + point[0].as_f64().unwrap_or(fallback.0),
        bounds.y + point[1].as_f64().unwrap_or(fallback.1),
    )
}

fn center(bounds: Bounds) -> (f64, f64) {
    (
        bounds.x + bounds.width / 2.0,
        bounds.y + bounds.height / 2.0,
    )
}

fn port(bounds: Bounds, (target_x, target_y): (f64, f64), kind: &str) -> (f64, f64) {
    let (x, y) = center(bounds);
    let dx = target_x - x;
    let dy = target_y - y;
    let rx = dx / (bounds.width / 2.0).max(1.0);
    let ry = dy / (bounds.height / 2.0).max(1.0);
    let factor = match kind {
        "ellipse" => rx.hypot(ry),
        "diamond" => rx.abs() + ry.abs(),
        _ => rx.abs().max(ry.abs()),
    };
    if factor > 0.0 {
        (x + dx / factor, y + dy / factor)
    } else {
        (x, y)
    }
}

fn area_for(board: &Value, area: &Area) -> Result<(Bounds, Vec<String>)> {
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
            .context("presence session not found on board")?;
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
        let bounds = object_bounds(board, item, &mut HashSet::new())?;
        let visible = clipped_bounds(board, item, bounds)?
            .or_else(|| (!selected.is_empty()).then_some(bounds));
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
        .map_err(|_| anyhow::anyhow!("invalid board URL"))?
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
    let (bounds, selected) = area_for(&snapshot, &area)?;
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
        let item_bounds = object_bounds(&snapshot, item, &mut HashSet::new())?;
        let Some(item_bounds) = clipped_bounds(&snapshot, item, item_bounds)? else {
            continue;
        };
        if item_bounds.intersects(viewport) {
            if item["kind"] == "artifact" {
                let id = item["id"].as_str().context("missing board object ID")?;
                let review = item["review"]
                    .as_str()
                    .context("missing board artifact review")?;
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
            "Inspecting board"
        } else {
            "Capturing board"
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
        let bounds = object_bounds(&board, arrow, &mut HashSet::new()).unwrap();
        assert_eq!(
            bounds.json(),
            json!({"x":200.0,"y":150.0,"width":210.0,"height":0.0})
        );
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
        let (bounds, _) = area_for(&board, &area).unwrap();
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
        let bounds = object_bounds(&board, line, &mut HashSet::new()).unwrap();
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
        let bounds = object_bounds(&board, note, &mut HashSet::new()).unwrap();
        let visible = clipped_bounds(&board, note, bounds).unwrap().unwrap();
        assert_eq!(
            visible.json(),
            json!({"x":175.0,"y":280.0,"width":25.0,"height":20.0})
        );
    }
}
