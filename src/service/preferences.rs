// A review key can also be a peer link. Never use it to select a person's
// settings. The host cookie follows the browser across listener ports.
use super::*;
use std::{fs::File, io::ErrorKind, path::Path as FilePath};
use tempfile::NamedTempFile;

#[derive(Default, Serialize, Deserialize)]
struct Preferences {
    // None means unanswered. An empty string records an explicit Skip.
    name: Option<String>,
    review_seen: bool,
    canvas_seen: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Action {
    Read,
    Name(String),
    ReviewSeen,
    CanvasSeen,
}

pub(super) async fn local(
    State(app): State<App>,
    Path((kind, id)): Path<(String, Uuid)>,
    headers: HeaderMap,
    Json(action): Json<Action>,
) -> Response {
    let scope = match kind.as_str() {
        "reviews" => id.to_string(),
        "boards" => format!("board-author/{id}"),
        _ => return StatusCode::NOT_FOUND.into_response(),
    };
    if !home::same_origin(&app, &headers)
        || headers.get_all(header::AUTHORIZATION).iter().count() != 1
        || !can_write(&app, &scope, &headers)
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    respond(app, headers, action, "local").await
}

// tailnet_admission checks the origin and the exact review key before routing.
pub(super) async fn peer(
    State(app): State<App>,
    headers: HeaderMap,
    Json(action): Json<Action>,
) -> Response {
    if headers.get_all(header::AUTHORIZATION).iter().count() != 1
        || matches!(action, Action::CanvasSeen)
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    respond(app, headers, action, "peer").await
}

async fn respond(app: App, headers: HeaderMap, action: Action, scope: &'static str) -> Response {
    if let Action::Name(name) = &action
        && (name.chars().count() > 80 || name.chars().any(char::is_control))
    {
        return StatusCode::BAD_REQUEST.into_response();
    }
    tokio::task::spawn_blocking(move || {
        let _guard = app.preferences.lock().unwrap();
        update(&app.directory, &headers, action, scope)
    })
    .await
    .ok()
    .and_then(Result::ok)
    .unwrap_or_else(|| StatusCode::SERVICE_UNAVAILABLE.into_response())
}

#[derive(Serialize, Deserialize)]
struct Browsers {
    namespace: Uuid,
    entries: Vec<(Uuid, Preferences)>,
}

fn update(
    directory: &FilePath,
    headers: &HeaderMap,
    action: Action,
    scope: &str,
) -> Result<Response> {
    let path = directory.join(format!("{scope}-preferences.json"));
    let mut browsers: Browsers = match File::open(&path) {
        Ok(file) => serde_json::from_reader(file)?,
        Err(error) if error.kind() == ErrorKind::NotFound => Browsers {
            namespace: Uuid::new_v4(),
            entries: vec![],
        },
        Err(error) => return Err(error.into()),
    };
    let key = format!("scena-{}", browsers.namespace);
    let id = headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|header| header.to_str().ok())
        .flat_map(|cookies| cookies.split(';'))
        .filter_map(|cookie| cookie.trim().split_once('='))
        .find_map(|(name, value)| (name == key).then(|| Uuid::parse_str(value).ok()).flatten());
    let index = browsers
        .entries
        .iter()
        .position(|(known, _)| Some(*known) == id);
    if index.is_none() && !matches!(action, Action::Read) {
        return Ok(StatusCode::FORBIDDEN.into_response());
    }
    let (id, mut preferences) = index
        .map(|i| browsers.entries.remove(i))
        .unwrap_or_else(|| (Uuid::new_v4(), Preferences::default()));
    let dirty = index.is_none() || !matches!(action, Action::Read);
    match action {
        Action::Read => (),
        Action::Name(name) => preferences.name = Some(name.trim().to_owned()),
        Action::ReviewSeen => preferences.review_seen = true,
        Action::CanvasSeen => preferences.canvas_seen = true,
    }
    let mut response = Json(&preferences).into_response();
    if dirty {
        // Bound disk usage even when a peer repeatedly clears cookies.
        browsers.entries.push((id, preferences));
        if browsers.entries.len() > 128 {
            browsers.entries.remove(0);
        }
        let mut file = NamedTempFile::new_in(directory)?;
        serde_json::to_writer(&mut file, &browsers)?;
        file.persist(path)?;
    }
    response.headers_mut().insert(
        header::SET_COOKIE,
        format!(
            "{key}={id}; Path=/api/preferences/{scope}; Max-Age=31536000; HttpOnly; SameSite=Strict"
        )
        .parse()?,
    );
    Ok(response)
}
