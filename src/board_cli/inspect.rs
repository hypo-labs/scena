use super::{
    Client, board_path, board_version, chromium, find_object, finite_number, objects,
    positive_number, print_json,
};
use anyhow::{Context, Result, ensure};
use axum::http::Method;
use clap::Args;
use serde_json::{Value, json};
use std::{
    collections::HashSet,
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

fn object_bounds(board: &Value, item: &Value, ancestors: &mut HashSet<String>) -> Result<Bounds> {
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
    if let Some(anchor) = item["anchor"].as_str() {
        let anchor = object_bounds(board, find_object(board, anchor)?, ancestors)?;
        bounds.x += anchor.x;
        bounds.y += anchor.y;
    }
    if item["kind"] == "connection"
        && let (Some(from), Some(to)) = (item["from"].as_str(), item["to"].as_str())
    {
        let center = |bounds: Bounds| Bounds {
            x: bounds.x + bounds.width / 2.0,
            y: bounds.y + bounds.height / 2.0,
            width: 0.0,
            height: 0.0,
        };
        let from = center(object_bounds(board, find_object(board, from)?, ancestors)?);
        let to = center(object_bounds(board, find_object(board, to)?, ancestors)?);
        bounds = from.union(to);
    }
    ancestors.remove(id);
    Ok(bounds)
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
        combined = Some(combined.map_or(bounds, |current| current.union(bounds)));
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
    let mut included = Vec::new();
    let mut review_ids = HashSet::new();
    for item in objects(&snapshot)? {
        let item_bounds = object_bounds(&snapshot, item, &mut HashSet::new())?;
        if item_bounds.intersects(bounds) {
            if let Some(review) = item["review"].as_str() {
                review_ids.insert(Uuid::parse_str(review)?);
            }
            included.push(json!({"object": item, "bounds": item_bounds.json()}));
        }
    }
    let mut reports = Vec::new();
    if inspect {
        let mut review_ids = review_ids.iter().copied().collect::<Vec<_>>();
        review_ids.sort_unstable();
        for review in review_ids {
            let state = client.get(&format!("/api/reviews/{review}")).await?;
            reports.push(json!({"review": review, "revision": state["revision"], "threads": state["threads"]}));
        }
    }
    let mut elements = Vec::new();
    let needs_png = !inspect || output.is_some();
    if needs_png || (inspect && !review_ids.is_empty()) {
        let mut url = url::Url::parse(&client.board_url(board))?;
        url.query_pairs_mut()
            .append_pair("capture", "1")
            .append_pair("x", &bounds.x.to_string())
            .append_pair("y", &bounds.y.to_string())
            .append_pair("zoom", &zoom.to_string());
        if area.clean {
            url.query_pairs_mut().append_pair("clean", "1");
        }
        let credential = match client {
            Client::Local(_) => None,
            Client::Hosted(remote) => remote.credential(),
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
                credential,
                png: needs_png,
                elements: inspect,
            }),
        )
        .await?;
        elements = rendered.elements;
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
        }
        if let Some(path) = output {
            result["png"] = json!(path);
        }
        print_json(&result)?;
    }
    Ok(())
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
    let session = Uuid::new_v4();
    let presence = json!({
        "session":session, "agent":true, "activity":activity, "selection":selection,
        "x":bounds.x, "y":bounds.y, "camera":{"x":bounds.x,"y":bounds.y,"zoom":zoom},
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
        let _ = client
            .presence(board, json!({"session":session, "leave":true}))
            .await;
    }
    rendered
}

fn write_png(png: &[u8], output: Option<&Path>) -> Result<()> {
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
}
