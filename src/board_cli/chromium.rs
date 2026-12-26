use super::peer::{self, Peer};
use anyhow::{Context, Result, bail, ensure};
use axum::http::Method;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{
    ffi::OsString,
    os::{fd::AsRawFd, unix::net::UnixStream as StdUnixStream},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, ReadHalf, WriteHalf},
    net::UnixStream,
    process::{Child, Command},
    time::{sleep, timeout},
};
use url::Url;

pub(super) struct Render<'a> {
    pub url: Url,
    pub width: u32,
    pub height: u32,
    pub version: u64,
    pub access: Access<'a>,
    pub png: bool,
    pub elements: bool,
}

pub(super) struct Rendered {
    pub png: Option<Vec<u8>>,
    pub elements: Vec<Value>,
    pub cards: Vec<Value>,
}

#[derive(Clone, Copy)]
pub(super) enum Access<'a> {
    Local,
    Hosted(&'a str),
    Peer(&'a Peer),
}

struct DevTools<'a> {
    reader: BufReader<ReadHalf<UnixStream>>,
    writer: WriteHalf<UnixStream>,
    next_id: u64,
    origin: url::Origin,
    access: Access<'a>,
    top_frame: String,
}

pub(super) async fn render(settings: Render<'_>) -> Result<Rendered> {
    let profile = tempfile::tempdir().context("creating temporary Chromium profile")?;
    let (parent, browser) = StdUnixStream::pair()?;
    // Avoid remapping a source descriptor that happens to be 3 or 4.
    let descriptor = rustix::io::fcntl_dupfd_cloexec(&browser, 5)?;
    drop(browser);
    parent.set_nonblocking(true)?;
    let (reader, writer) = tokio::io::split(UnixStream::from_std(parent)?);
    let mut browser = launch(
        profile.path(),
        descriptor.as_raw_fd(),
        matches!(settings.access, Access::Peer(_)),
    )?;
    drop(descriptor);
    let mut channel = DevTools {
        reader: BufReader::new(reader),
        writer,
        next_id: 0,
        origin: settings.url.origin(),
        access: settings.access,
        top_frame: String::new(),
    };
    let access = settings.access;
    let result = timeout(Duration::from_secs(30), channel.render(settings)).await;
    let _ = channel.send(None, "Browser.close", json!({})).await;
    let _ = timeout(Duration::from_secs(3), browser.wait()).await;
    result
        .context("timed out waiting for Chromium to render the canvas")?
        .map_err(|error| {
            if let Access::Peer(peer) = access {
                anyhow::anyhow!(error.to_string().replace(&peer.token, "[redacted]"))
            } else {
                error
            }
        })
}

fn launch(profile: &std::path::Path, descriptor: i32, peer: bool) -> Result<Child> {
    let commands = match std::env::var_os("SCENA_CHROMIUM") {
        Some(path) => vec![path],
        None => [
            "chromium",
            "chromium-browser",
            "google-chrome",
            "google-chrome-stable",
        ]
        .into_iter()
        .map(OsString::from)
        .collect(),
    };
    for executable in commands {
        let mut profile_arg = OsString::from("--user-data-dir=");
        profile_arg.push(profile);
        let mut command = Command::new(&executable);
        if peer {
            command.arg("--no-proxy-server");
        }
        command
            .env_remove(peer::ENV)
            .args([
                "--headless",
                "--remote-debugging-pipe",
                "--disable-background-networking",
                "--disable-component-update",
                "--no-first-run",
                "--no-default-browser-check",
                "about:blank",
            ])
            .arg(profile_arg)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        // Chromium accepts DevTools commands on fd 3 and writes replies on fd 4.
        // Both descriptors can use the browser end of the same Unix socket.
        unsafe {
            command.pre_exec(move || {
                if nix::libc::dup2(descriptor, 3) < 0 || nix::libc::dup2(descriptor, 4) < 0 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
        match command.spawn() {
            Ok(browser) => return Ok(browser),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error).context("starting Chromium"),
        }
    }
    bail!(
        "Chromium is required to render canvas previews. Set SCENA_CHROMIUM to its executable path."
    )
}

impl DevTools<'_> {
    async fn send(&mut self, session: Option<&str>, method: &str, params: Value) -> Result<u64> {
        self.next_id += 1;
        let id = self.next_id;
        let mut command = json!({"id": id, "method": method, "params": params});
        if let Some(session) = session {
            command["sessionId"] = json!(session);
        }
        let mut message = serde_json::to_vec(&command)?;
        message.push(0);
        self.writer
            .write_all(&message)
            .await
            .context("sending a Chromium command")?;
        Ok(id)
    }

    async fn command(
        &mut self,
        session: Option<&str>,
        method: &str,
        params: Value,
    ) -> Result<Value> {
        let id = self.send(session, method, params).await?;
        let mut buffer = Vec::new();
        loop {
            buffer.clear();
            let received = self
                .reader
                .read_until(0, &mut buffer)
                .await
                .context("reading a Chromium response")?;
            ensure!(received > 0, "Chromium closed before it finished rendering");
            ensure!(buffer.pop() == Some(0), "incomplete Chromium response");
            let message: Value = serde_json::from_slice(&buffer)?;
            if message["method"] == "Fetch.requestPaused" {
                self.continue_request(&message).await?;
            }
            if message["id"].as_u64() == Some(id) {
                if let Some(error) = message.get("error") {
                    bail!("Chromium {method}: {error}");
                }
                return Ok(message.get("result").cloned().unwrap_or(Value::Null));
            }
        }
    }

    async fn continue_request(&mut self, event: &Value) -> Result<()> {
        let request = &event["params"];
        let mut params = json!({"requestId": request["requestId"]});
        let session = event["sessionId"].as_str();
        if let Some(status) = request["responseStatusCode"].as_u64()
            && matches!(self.access, Access::Peer(_))
        {
            if (300..400).contains(&status) && status != 304 {
                params["errorReason"] = json!("BlockedByClient");
                self.send(session, "Fetch.failRequest", params).await?;
            } else {
                self.send(session, "Fetch.continueResponse", params).await?;
            }
            return Ok(());
        }
        if matches!(self.access, Access::Peer(_)) && request["responseErrorReason"].is_string() {
            self.send(session, "Fetch.continueRequest", params).await?;
            return Ok(());
        }
        let url = request["request"]["url"]
            .as_str()
            .and_then(|url| Url::parse(url).ok());
        let same_origin = url.as_ref().is_some_and(|url| url.origin() == self.origin);
        let top_frame = request["frameId"].as_str() == Some(&self.top_frame);
        let method = request["request"]["method"].as_str();
        let path = url.as_ref().map_or("", Url::path);
        let authorization = match self.access {
            Access::Hosted(token) if same_origin && top_frame && authorized_path(method, path) => {
                Some(("Authorization", format!("Bearer {token}")))
            }
            Access::Peer(peer)
                if same_origin
                    && top_frame
                    && url.as_ref().is_some_and(|url| url.query().is_none())
                    && method
                        .and_then(|method| Method::from_bytes(method.as_bytes()).ok())
                        .is_some_and(|method| peer.path_allowed(&method, path)) =>
            {
                Some((peer::HEADER, peer.token.clone()))
            }
            _ => None,
        };
        if let Some((header, token)) = authorization {
            let mut headers = request["request"]["headers"]
                .as_object()
                .into_iter()
                .flatten()
                .filter(|(name, _)| {
                    !name.eq_ignore_ascii_case(header)
                        && !(matches!(self.access, Access::Peer(_))
                            && name.eq_ignore_ascii_case("origin"))
                })
                .map(|(name, value)| json!({"name": name, "value": value}))
                .collect::<Vec<_>>();
            headers.push(json!({"name": header, "value": token}));
            if let Access::Peer(peer) = self.access {
                headers.push(json!({"name": "Origin", "value": peer.origin}));
            }
            params["headers"] = json!(headers);
        }
        if matches!(self.access, Access::Peer(_)) {
            params["interceptResponse"] = json!(true);
        }
        self.send(session, "Fetch.continueRequest", params).await?;
        Ok(())
    }

    async fn render(&mut self, settings: Render<'_>) -> Result<Rendered> {
        let target = self
            .command(None, "Target.createTarget", json!({"url": "about:blank"}))
            .await?;
        let session = self.attach(field(&target, "targetId")?).await?;
        let page = Some(session.as_str());
        let tree = self.command(page, "Page.getFrameTree", json!({})).await?;
        self.top_frame = field(&tree["frameTree"]["frame"], "id")?.to_owned();
        let suffix = match self.access {
            Access::Local => None,
            Access::Hosted(_) => Some("/api/*"),
            Access::Peer(_) => Some("/*"),
        };
        if let Some(suffix) = suffix {
            self.command(page, "Fetch.enable", json!({"patterns": [{"urlPattern": format!("{}{suffix}", self.origin.ascii_serialization())}]})).await?;
        }
        self.command(
            page,
            "Emulation.setDeviceMetricsOverride",
            json!({
                "width": settings.width, "height": settings.height,
                "deviceScaleFactor": 1, "mobile": false,
            }),
        )
        .await?;
        let navigation = self
            .command(page, "Page.navigate", json!({"url": settings.url.as_str()}))
            .await?;
        if let Some(error) = navigation["errorText"].as_str() {
            bail!("Chromium could not open the canvas: {error}");
        }
        loop {
            let state = self.evaluate(page, "({ready: document.body?.dataset.ready, error: document.body?.dataset.captureError, version: document.body?.dataset.version, fonts: document.fonts.status})", None).await;
            if let Ok(state) = state {
                ensure!(
                    state["error"] != "true",
                    "canvas or visible artifact preview is unavailable"
                );
                if state["ready"] == "true" && state["fonts"] == "loaded" {
                    ensure!(
                        state["version"]
                            .as_str()
                            .and_then(|version| version.parse().ok())
                            == Some(settings.version),
                        "canvas changed during render; retry the command"
                    );
                    break;
                }
            }
            sleep(Duration::from_millis(100)).await;
        }
        let cards = if settings.elements {
            self.cards(page).await?
        } else {
            Vec::new()
        };
        let png = if settings.png {
            let image = self
                .command(
                    page,
                    "Page.captureScreenshot",
                    json!({"format": "png", "fromSurface": true}),
                )
                .await?;
            Some(STANDARD.decode(field(&image, "data")?)?)
        } else {
            None
        };
        let elements = if settings.elements {
            self.elements(&session, settings.width, settings.height)
                .await?
        } else {
            Vec::new()
        };
        let version = self
            .evaluate(page, "document.body?.dataset.version", None)
            .await?;
        ensure!(
            version.as_str().and_then(|version| version.parse().ok()) == Some(settings.version),
            "canvas changed during render; retry the command"
        );
        if settings.elements {
            ensure!(
                self.cards(page).await? == cards,
                "a preview revision changed during render; retry the command"
            );
        }
        Ok(Rendered {
            png,
            elements,
            cards,
        })
    }

    async fn cards(&mut self, page: Option<&str>) -> Result<Vec<Value>> {
        let cards = self.evaluate(page, r#"Array.from(document.querySelectorAll('article[data-kind="artifact"]'), ({dataset}) => ({
            object_id: dataset.object, review: dataset.review, revision: dataset.revision,
        }))"#, None).await?;
        Ok(serde_json::from_value(cards)?)
    }

    async fn attach(&mut self, target_id: &str) -> Result<String> {
        let attached = self
            .command(
                None,
                "Target.attachToTarget",
                json!({"targetId": target_id, "flatten": true}),
            )
            .await?;
        Ok(field(&attached, "sessionId")?.to_owned())
    }

    async fn evaluate(
        &mut self,
        session: Option<&str>,
        expression: &str,
        context: Option<u64>,
    ) -> Result<Value> {
        let mut params = json!({"expression": expression, "returnByValue": true});
        if let Some(context) = context {
            params["contextId"] = json!(context);
        }
        let result = self.command(session, "Runtime.evaluate", params).await?;
        ensure!(
            result.get("exceptionDetails").is_none(),
            "Chromium could not evaluate the canvas document"
        );
        Ok(result["result"]["value"].clone())
    }

    async fn elements(&mut self, page: &str, width: u32, height: u32) -> Result<Vec<Value>> {
        let tree = self
            .command(Some(page), "Page.getFrameTree", json!({}))
            .await?;
        let targets = self.command(None, "Target.getTargets", json!({})).await?;
        let mut frames = Vec::new();
        for frame in tree["frameTree"]["childFrames"]
            .as_array()
            .into_iter()
            .flatten()
        {
            if let Some(id) = frame["frame"]["id"].as_str() {
                frames.push((id, false));
            }
        }
        for target in targets["targetInfos"].as_array().into_iter().flatten() {
            if target["type"] == "iframe"
                && let Some(id) = target["targetId"].as_str()
                && !frames.iter().any(|(frame, _)| *frame == id)
            {
                frames.push((id, true));
            }
        }
        let mut artifacts = Vec::new();
        for (frame, separate_target) in frames {
            let owner = match self.frame_owner(page, frame).await {
                Ok(owner) if owner["id"].is_string() => owner,
                _ => continue,
            };
            let session = if separate_target {
                self.attach(frame).await?
            } else {
                page.to_owned()
            };
            let world = self
                .command(
                    Some(&session),
                    "Page.createIsolatedWorld",
                    json!({"frameId": frame, "worldName": "scena-board-inspect"}),
                )
                .await?;
            let context = world["executionContextId"]
                .as_u64()
                .context("missing Chromium frame context")?;
            let elements = self
                .evaluate(Some(&session), ELEMENTS, Some(context))
                .await?;
            let viewport = &owner["bounds"];
            let elements = visible_elements(elements, viewport, &owner["clip"], width, height)?;
            artifacts.push(
                json!({"object_id": owner["id"], "review": owner["review"], "revision": owner["revision"], "viewport": viewport, "elements": elements}),
            );
        }
        Ok(artifacts)
    }

    async fn frame_owner(&mut self, page: &str, frame: &str) -> Result<Value> {
        let owner = self
            .command(Some(page), "DOM.getFrameOwner", json!({"frameId": frame}))
            .await?;
        let node = self
            .command(
                Some(page),
                "DOM.resolveNode",
                json!({"backendNodeId": owner["backendNodeId"]}),
            )
            .await?;
        let result = self
            .command(
                Some(page),
                "Runtime.callFunctionOn",
                json!({
                    "objectId": node["object"]["objectId"], "returnByValue": true,
                    "functionDeclaration": r#"function () {
                const item = this.closest('[data-kind=artifact][data-object]');
                const clip = this.closest('.canvas-artifact-clip');
                return item && clip && {id: item.dataset.object, review: item.dataset.review,
                    revision: item.dataset.revision, bounds: this.getBoundingClientRect().toJSON(),
                    clip: clip.getBoundingClientRect().toJSON()};
            }"#,
                }),
            )
            .await?;
        Ok(result["result"]["value"].clone())
    }
}

fn field<'a>(value: &'a Value, key: &str) -> Result<&'a str> {
    value[key]
        .as_str()
        .with_context(|| format!("missing Chromium response field {key}"))
}

fn authorized_path(method: Option<&str>, path: &str) -> bool {
    let parts = path.split('/').collect::<Vec<_>>();
    match (method, parts.as_slice()) {
        (Some("GET"), ["", "api", "auth", "session"]) => true,
        (Some("GET"), ["", "api", "boards", id, "images", digest]) => {
            uuid::Uuid::parse_str(id).is_ok()
                && digest.len() == 64
                && digest.bytes().all(|b| b.is_ascii_hexdigit())
        }
        (Some("GET"), ["", "api", "boards" | "reviews", id])
        | (Some("POST"), ["", "api", "reviews", id, "preview-ticket"]) => {
            uuid::Uuid::parse_str(id).is_ok()
        }
        _ => false,
    }
}

fn visible_elements(
    snapshot: Value,
    viewport: &Value,
    clip: &Value,
    width: u32,
    height: u32,
) -> Result<Vec<Value>> {
    let number = |value: &Value, key: &str| value[key].as_f64().unwrap_or(0.0);
    let origin_x = number(viewport, "x");
    let origin_y = number(viewport, "y");
    let scale_x = number(viewport, "width") / number(&snapshot, "width").max(1.0);
    let scale_y = number(viewport, "height") / number(&snapshot, "height").max(1.0);
    let clip_x = number(clip, "x");
    let clip_y = number(clip, "y");
    let left = clip_x.max(0.0);
    let top = clip_y.max(0.0);
    let right = (clip_x + number(clip, "width")).min(f64::from(width));
    let bottom = (clip_y + number(clip, "height")).min(f64::from(height));
    let elements = snapshot["elements"]
        .as_array()
        .context("Chromium frame returned no element list")?;
    Ok(elements
        .iter()
        .filter_map(|element| {
            let bounds = &element["bounds"];
            let x = origin_x + number(bounds, "x") * scale_x;
            let y = origin_y + number(bounds, "y") * scale_y;
            let w = number(bounds, "width") * scale_x;
            let h = number(bounds, "height") * scale_y;
            let visible_x = x.max(left);
            let visible_y = y.max(top);
            let visible_w = (x + w).min(right) - visible_x;
            let visible_h = (y + h).min(bottom) - visible_y;
            if visible_w <= 0.0 || visible_h <= 0.0 {
                return None;
            }
            let mut element = element.clone();
            element["image_bounds"] =
                json!({"x":visible_x,"y":visible_y,"width":visible_w,"height":visible_h});
            Some(element)
        })
        .collect())
}

const ELEMENTS: &str = r#"(() => {
  const visible = [], doc = document.documentElement;
  const selectors = '[data-scena-anchor],h1,h2,h3,h4,p,li,button,a,input,select,textarea,dialog,[role]';
  for (const element of document.querySelectorAll(selectors)) {
    const style = getComputedStyle(element);
    if (style.visibility !== 'visible' || !element.checkVisibility({opacityProperty: true})) continue;
    const { x, y, width, height } = element.getBoundingClientRect();
    if (width <= 0 || height <= 0 || x >= doc.clientWidth || y >= doc.clientHeight || x + width <= 0 || y + height <= 0) continue;
    const text = (element.getAttribute('aria-label') || element.innerText || element.getAttribute('title') || '').trim().slice(0, 500);
    const authored = element.hasAttribute('data-scena-anchor');
    if (!text && !authored) continue;
    visible.push({ tag: element.localName, anchor: authored ? (element.getAttribute('data-scena-anchor') || element.id).slice(0, 256) : null,
      text, bounds: {x,y,width,height} });
    if (visible.length === 200) break;
  }
  return { width: innerWidth, height: innerHeight, elements: visible };
})()"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn element_image_bounds_respect_frame_clipping() {
        let viewport = json!({"x": 0, "y": 0, "width": 100, "height": 100});
        let clip = json!({"x": 10, "y": 10, "width": 50, "height": 50});
        let snapshot = json!({"width": 200, "height": 200, "elements": [
            {"text": "Fully clipped", "bounds": {"x": 62, "y": 122, "width": 30, "height": 20}},
            {"text": "Partly visible", "bounds": {"x": 0, "y": 98, "width": 30, "height": 28}}
        ]});
        let elements = visible_elements(snapshot, &viewport, &clip, 80, 80).unwrap();
        assert_eq!(elements.len(), 1);
        assert_eq!(elements[0]["text"], "Partly visible");
        assert_eq!(
            elements[0]["image_bounds"],
            json!({"x": 10.0, "y": 49.0, "width": 5.0, "height": 11.0})
        );
    }

    // Exercise the actual NUL-delimited DevTools transport without a browser process.
    fn channel<'a>(access: Access<'a>, origin: &str) -> (DevTools<'a>, BufReader<UnixStream>) {
        let (client, browser) = UnixStream::pair().unwrap();
        let (reader, writer) = tokio::io::split(client);
        (
            DevTools {
                reader: BufReader::new(reader),
                writer,
                next_id: 0,
                origin: Url::parse(origin).unwrap().origin(),
                access,
                top_frame: "main".into(),
            },
            BufReader::new(browser),
        )
    }

    async fn read_command(browser: &mut BufReader<UnixStream>) -> Value {
        let mut bytes = Vec::new();
        timeout(Duration::from_secs(2), browser.read_until(0, &mut bytes))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(bytes.pop(), Some(0));
        serde_json::from_slice(&bytes).unwrap()
    }

    #[tokio::test]
    async fn paused_fetch_during_navigation_does_not_consume_the_navigation_reply() {
        let (mut client, mut browser) = channel(Access::Hosted("current"), "https://app.test");
        let paused = json!({"method":"Fetch.requestPaused","sessionId":"page","params":{
            "frameId":"main","requestId":"req","request":{
                "url":"https://app.test/api/auth/session","method":"GET",
                "headers":{"aUThorization":"stale","Accept":"application/json"}
            }
        }});
        let replies = format!(
            "{paused}\0{}\0{}\0",
            json!({"id":2,"result":{}}),
            json!({"id":1,"result":{"frameId":"main"}})
        );
        browser
            .get_mut()
            .write_all(replies.as_bytes())
            .await
            .unwrap();
        browser.get_mut().shutdown().await.unwrap();
        let reply = client
            .command(
                Some("page"),
                "Page.navigate",
                json!({"url":"https://app.test"}),
            )
            .await
            .unwrap();
        assert_eq!(reply, json!({"frameId":"main"}));
        assert_eq!(read_command(&mut browser).await["method"], "Page.navigate");
        assert_eq!(
            read_command(&mut browser).await,
            json!({
                "method":"Fetch.continueRequest","sessionId":"page","id":2,"params":{
                    "requestId":"req","headers":[
                        {"name":"Accept","value":"application/json"},
                        {"name":"Authorization","value":"Bearer current"}
                    ]
                }
            })
        );
    }

    #[tokio::test]
    async fn hosted_capture_scopes_the_bearer_to_top_level_reads_and_preview_tickets() {
        let (mut client, mut browser) = channel(Access::Hosted("current"), "https://app.test");
        let id = uuid::Uuid::new_v4();
        let review = format!("https://app.test/api/reviews/{id}");
        let image = format!("https://app.test/api/boards/{id}/images/{}", "d".repeat(64));
        for (frame, method, url, authorized) in [
            ("main", "GET", review.clone(), true),
            ("main", "POST", format!("{review}/preview-ticket"), true),
            ("main", "GET", image.clone(), true),
            ("main", "GET", format!("{image}0"), false),
            ("main", "POST", review.clone(), false),
            ("main", "GET", format!("{review}/preview-ticket"), false),
            ("child", "GET", review.clone(), false),
            (
                "main",
                "GET",
                review.replace("app.test", "app.test:8443"),
                false,
            ),
            ("main", "GET", review.replace("https:", "http:"), false),
        ] {
            client
                .continue_request(&json!({"params":{"frameId":frame,"requestId":"req",
                "request":{"url":url,"method":method}}}))
                .await
                .unwrap();
            let command = read_command(&mut browser).await;
            assert_eq!(command["method"], "Fetch.continueRequest");
            let expected = if authorized {
                json!([{"name":"Authorization","value":"Bearer current"}])
            } else {
                Value::Null
            };
            assert_eq!(
                command["params"]["headers"], expected,
                "{frame} {method} {url}"
            );
        }
    }

    #[tokio::test]
    async fn peer_capture_blocks_redirects_but_allows_cache_revalidation() {
        let origin = "http://127.0.0.1:8000";
        let link = format!(
            "{origin}/boards/{}#{}",
            uuid::Uuid::new_v4(),
            "a".repeat(64)
        );
        let peer = Peer::connect(&link).await.unwrap();
        let (mut client, mut browser) = channel(Access::Peer(&peer), origin);
        let board = format!("{origin}/api/boards/{}", peer.board);
        for url in [board.clone(), format!("{board}?revision=1")] {
            client
                .continue_request(&json!({"params":{
                    "requestId":"req","frameId":"main",
                    "request":{"method":"GET","url":url,"headers":{"origin":"null"}}
                }}))
                .await
                .unwrap();
            let request = read_command(&mut browser).await;
            assert_eq!(request["method"], "Fetch.continueRequest");
            assert_eq!(request["params"]["interceptResponse"], true);
            if url == board {
                assert_eq!(
                    request["params"]["headers"],
                    json!([
                        {"name":peer::HEADER,"value":peer.token},
                        {"name":"Origin","value":origin}
                    ])
                );
            } else {
                assert!(request["params"].get("headers").is_none());
            }
        }
        for status in [200, 301, 302, 304, 307, 308, 401] {
            client
                .continue_request(
                    &json!({"params":{"requestId":"req","responseStatusCode":status}}),
                )
                .await
                .unwrap();
            let reply = read_command(&mut browser).await;
            if matches!(status, 301 | 302 | 307 | 308) {
                assert_eq!(reply["method"], "Fetch.failRequest");
                assert_eq!(reply["params"]["errorReason"], "BlockedByClient");
            } else {
                assert_eq!(reply["method"], "Fetch.continueResponse");
            }
            assert_eq!(reply["params"]["requestId"], "req");
        }
    }

    #[tokio::test]
    async fn a_closed_or_truncated_channel_never_yields_a_successful_capture() {
        for (data, reason) in [
            ("", "Chromium closed"),
            (r#"{"id":1,"result":{}}"#, "incomplete Chromium response"),
            (
                "{\"id\":1,\"error\":{\"message\":\"target gone\"}}\0",
                "target gone",
            ),
        ] {
            let (mut client, mut browser) = channel(Access::Local, "http://localhost");
            browser.get_mut().write_all(data.as_bytes()).await.unwrap();
            browser.get_mut().shutdown().await.unwrap();
            let error = client
                .command(None, "Page.captureScreenshot", json!({}))
                .await
                .unwrap_err();
            assert!(error.to_string().contains(reason), "{error}");
        }
    }
}
