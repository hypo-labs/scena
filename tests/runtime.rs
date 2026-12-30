mod support;

#[path = "runtime/canvas_publication.rs"]
mod canvas_publication;

#[path = "runtime/remote_delivery.rs"]
mod remote_delivery;

#[path = "runtime/home.rs"]
mod home;

#[path = "runtime/delete.rs"]
mod delete;

#[path = "runtime/connect.rs"]
mod connect;

#[path = "runtime/submissions.rs"]
mod submissions;

#[path = "runtime/transfer.rs"]
mod transfer;

use serde_json::{Value, json};
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::{Child, Command, Output, Stdio},
    thread,
    time::Duration,
};
use tempfile::TempDir;

struct Profile {
    dir: TempDir,
    binary: PathBuf,
}
impl Profile {
    fn new() -> Self {
        Self {
            dir: TempDir::new().unwrap(),
            binary: PathBuf::from(env!("CARGO_BIN_EXE_scena")),
        }
    }
    // Only the update fixture needs a disposable executable it can replace.
    fn installed() -> Self {
        let dir = TempDir::new().unwrap();
        let binary = dir.path().join("scena");
        // Keep the writable executable descriptor out of concurrent test forks.
        let copied = Command::new("cp")
            .arg(env!("CARGO_BIN_EXE_scena"))
            .arg(&binary)
            .status()
            .unwrap();
        assert!(copied.success(), "failed to copy the test executable");
        Self { dir, binary }
    }
    fn cmd(&self) -> Command {
        let mut cmd = support::command(&self.binary);
        cmd.current_dir(self.dir.path())
            .env("SCENA_PROFILE", self.dir.path().join("private"))
            .env("SCENA_CONFIG", self.dir.path().join("config.json"))
            .env("SCENA_NO_BROWSER", "1");
        cmd
    }
    fn record(&self) -> PathBuf {
        self.dir.path().join("private/owner.json")
    }
    fn open(&self, path: &Path) -> Output {
        self.cmd().arg("open").arg(path).output().unwrap()
    }
    fn fixture(&self) -> PathBuf {
        let path = self.dir.path().join("index.html");
        fs::write(&path, include_str!("fixtures/proposal.html")).unwrap();
        path
    }
}
impl Drop for Profile {
    fn drop(&mut self) {
        let _ = self.cmd().arg("stop").output();
    }
}
struct Foreground(Child);
impl Drop for Foreground {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
fn url(out: Output) -> (String, String) {
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let text = String::from_utf8(out.stdout).unwrap();
    let mut lines = text.lines();
    let review = lines.next().unwrap().strip_prefix("Review ").unwrap();
    let file = url::Url::parse(lines.next().unwrap())
        .unwrap()
        .to_file_path()
        .unwrap();
    let handoff = fs::read_to_string(file).unwrap();
    let destination = handoff
        .split_once("location.replace(\"http://")
        .unwrap()
        .1
        .split_once('#')
        .unwrap()
        .0;
    assert!(lines.any(|line| line == format!("Review URL http://{destination}")));
    let (host, path) = destination.split_once('/').unwrap();
    assert_eq!(path, format!("reviews/{review}"));
    (host.to_string(), format!("/{path}"))
}
fn request(
    host: &str,
    method: &str,
    path: &str,
    authority: &str,
    headers: &str,
) -> (String, String) {
    request_body(host, method, path, authority, headers, "")
}
fn request_body(
    host: &str,
    method: &str,
    path: &str,
    authority: &str,
    headers: &str,
    body: &str,
) -> (String, String) {
    let (head, body) = request_bytes(host, method, path, authority, headers, body);
    (head, String::from_utf8(body).unwrap())
}
fn request_bytes(
    host: &str,
    method: &str,
    path: &str,
    authority: &str,
    headers: &str,
    body: &str,
) -> (String, Vec<u8>) {
    let mut socket = TcpStream::connect(host).unwrap();
    socket
        .set_read_timeout(Some(Duration::from_secs(12)))
        .unwrap();
    write!(socket,"{method} {path} HTTP/1.1\r\nHost: {authority}\r\n{headers}Content-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
    let mut response = Vec::new();
    socket.read_to_end(&mut response).unwrap();
    let end = response
        .windows(4)
        .position(|bytes| bytes == b"\r\n\r\n")
        .unwrap();
    let head = String::from_utf8(response[..end].to_vec()).unwrap();
    (head, response[end + 4..].to_vec())
}
fn get(host: &str, path: &str) -> (String, String) {
    let res = request(host, "GET", path, host, "");
    assert!(res.0.starts_with("HTTP/1.1 200"), "{}", res.0);
    res
}
#[test]
fn open_json_reports_the_same_review_for_a_source_and_an_id() {
    let p = Profile::new();
    let source = p.fixture();
    let opened = p
        .cmd()
        .args(["open", "--json", "--no-browser"])
        .arg(&source)
        .output()
        .unwrap();
    let (host, path) = url(p.open(&source));
    let review_id = path.strip_prefix("/reviews/").unwrap();
    let reopened = p
        .cmd()
        .args(["open", "--review", review_id, "--json", "--no-browser"])
        .output()
        .unwrap();
    for output in [&opened, &reopened] {
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
    let metadata: Value = serde_json::from_slice(&opened.stdout).unwrap();
    assert_eq!(
        metadata,
        serde_json::from_slice::<Value>(&reopened.stdout).unwrap()
    );
    assert_eq!(metadata["schema_version"], 1);
    assert_eq!(metadata["review_id"], review_id);
    assert_eq!(metadata["review_url"], format!("http://{host}{path}"));
    assert_eq!(metadata["browser_url"], metadata["launcher_url"]);
    assert_eq!(metadata["browser_access"]["role"], "author");
    assert_eq!(metadata["browser_access"]["artifact_comment"], true);
    assert_eq!(metadata["browser_access"]["submit"], true);
    assert_eq!(metadata["review_url_access"]["artifact_comment"], false);
    assert_eq!(metadata["review_url_access"]["artifact_resolve"], true);
    assert_eq!(
        metadata["source_path"],
        source.canonicalize().unwrap().to_str().unwrap()
    );
    let launcher = url::Url::parse(metadata["launcher_url"].as_str().unwrap()).unwrap();
    let handoff = fs::read_to_string(launcher.to_file_path().unwrap()).unwrap();
    assert!(handoff.contains(&format!("location.replace(\"http://{host}{path}#")));
    let token = &handoff.split(&format!("{path}#")).nth(1).unwrap()[..64];
    assert!(!String::from_utf8_lossy(&opened.stdout).contains(token));
    let api = format!("/api{path}");
    let plain: Value = serde_json::from_str(&get(&host, &api).1).unwrap();
    assert_eq!(plain["local_write"], false);
    let (_, body) = request(
        &host,
        "GET",
        &api,
        &host,
        &format!("Authorization: Bearer {token}\r\n"),
    );
    assert_eq!(
        serde_json::from_str::<Value>(&body).unwrap()["local_write"],
        true
    );
}

#[test]
fn private_review_link_output_identifies_read_and_author_access_without_dns() {
    let p = Profile::new();
    let (_, path) = url(p.open(&p.fixture()));
    let id = path.strip_prefix("/reviews/").unwrap();
    for write in [false, true] {
        let mut cmd = p.cmd();
        cmd.args(["tailnet", id, "--ip", "127.0.0.1"]);
        if write {
            cmd.arg("--write");
        }
        let output = cmd.output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let metadata: Value = serde_json::from_slice(&output.stdout).unwrap();
        assert!(metadata["browser_url"] == metadata["ip_url"]);
        assert!(metadata["dns_url"].is_null());
        assert_eq!(metadata["browser_access"]["artifact_comment"], write);
        assert_eq!(metadata["browser_access"]["submit"], false);
        let link = url::Url::parse(metadata["browser_url"].as_str().unwrap()).unwrap();
        let headers = link
            .fragment()
            .map(|token| format!("Authorization: Bearer {token}\r\n"))
            .unwrap_or_default();
        let (status, body) = request(
            link.authority(),
            "GET",
            &format!("/api{path}"),
            link.authority(),
            &headers,
        );
        assert!(status.starts_with("HTTP/1.1 200"));
        assert_eq!(
            serde_json::from_str::<Value>(&body).unwrap()["local_write"],
            write
        );
    }
}

#[test]
fn update_restarts_the_profile_with_the_installed_binary() {
    let profile = Profile::installed();
    let directory = profile.dir.path();
    let curl = directory.join("curl");
    fs::write(
        &curl,
        r#"#!/bin/sh
set -eu
test "$1" = -fsSL
test "$2" = --output
test "$4" = https://raw.githubusercontent.com/hypo-labs/scena/main/install.sh
cat > "$3" <<'INSTALLER'
set -eu
test "$(cd "$SCENA_BIN_DIR" && pwd -P)" = "$(pwd -P)"
test "$#" = 0
test "$SCENA_TEST_INSTALL" = success
mv "$SCENA_BIN_DIR/scena" "$SCENA_BIN_DIR/previous-scena"
cat > "$SCENA_BIN_DIR/scena" <<'REPLACEMENT'
#!/bin/sh
directory=${0%/*}
if [ "$1" = serve ]; then
    touch "$directory/started-updated-owner"
fi
exec "$directory/previous-scena" "$@"
REPLACEMENT
chmod +x "$SCENA_BIN_DIR/scena"
INSTALLER
"#,
    )
    .unwrap();
    fs::set_permissions(&curl, fs::Permissions::from_mode(0o755)).unwrap();
    let path = std::env::join_paths(
        std::iter::once(directory.to_owned())
            .chain(std::env::split_paths(&std::env::var_os("PATH").unwrap())),
    )
    .unwrap();
    let update = |result| {
        profile
            .cmd()
            .arg("update")
            .env("PATH", &path)
            .env("HOME", directory)
            .env("SCENA_TEST_INSTALL", result)
            .output()
            .unwrap()
    };

    let (host, review) = url(profile.open(&profile.fixture()));
    let owner = fs::read(profile.record()).unwrap();
    let failed = update("failure");
    assert!(!failed.status.success());
    assert!(String::from_utf8_lossy(&failed.stderr).contains("Scena installer failed"));
    assert_eq!(fs::read(profile.record()).unwrap(), owner);
    get(&host, &review);

    let updated = update("success");
    let stderr = String::from_utf8_lossy(&updated.stderr);
    assert!(updated.status.success(), "{stderr}");
    assert!(stderr.contains("interrupt running previews"));
    assert!(directory.join("started-updated-owner").exists());
    let replacement = fs::read(profile.record()).unwrap();
    assert_ne!(replacement, owner);
    let (new_host, reopened) = url(profile.open(&profile.fixture()));
    assert_eq!(reopened, review);
    assert_eq!(fs::read(profile.record()).unwrap(), replacement);
    get(&new_host, &reopened);
}

#[test]
fn detached_handoff_and_delivery() {
    let p = Profile::new();
    let source = p.fixture();
    let spawn = || {
        p.cmd()
            .arg("open")
            .arg(&source)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap()
    };
    let first = spawn();
    let second = spawn();
    let (host, path) = url(first.wait_with_output().unwrap());
    assert_eq!(
        url(second.wait_with_output().unwrap()),
        (host.clone(), path.clone())
    );
    let folder = p.open(p.dir.path());
    assert!(
        String::from_utf8_lossy(&folder.stdout)
            .lines()
            .any(|line| line == format!("Source {}", source.canonicalize().unwrap().display()))
    );
    assert_eq!(url(folder), (host.clone(), path.clone()));
    let failed_launch = p
        .cmd()
        .env_remove("SCENA_NO_BROWSER")
        .env("PATH", "")
        .arg("open")
        .arg(&source)
        .output()
        .unwrap();
    assert!(String::from_utf8_lossy(&failed_launch.stderr).contains("Browser launch failed"));
    assert_eq!(url(failed_launch), (host.clone(), path.clone()));
    let opener = if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    let launcher = p.dir.path().join(opener);
    fs::write(
        &launcher,
        "#!/bin/sh\n[ \"$#\" = 1 ] && [ -f \"$1\" ] && printf '%s' \"$1\" > launcher-path\n",
    )
    .unwrap();
    fs::set_permissions(&launcher, fs::Permissions::from_mode(0o700)).unwrap();
    let suppressed = p
        .cmd()
        .env_remove("SCENA_NO_BROWSER")
        .env("PATH", p.dir.path())
        .args(["open", "--no-browser"])
        .arg(&source)
        .output()
        .unwrap();
    assert_eq!(url(suppressed), (host.clone(), path.clone()));
    assert!(!p.dir.path().join("launcher-path").exists());
    let launch = p
        .cmd()
        .env_remove("SCENA_NO_BROWSER")
        .env("PATH", p.dir.path())
        .arg("open")
        .arg(&source)
        .output()
        .unwrap();
    assert_eq!(url(launch), (host.clone(), path.clone()));
    let expected = p
        .dir
        .path()
        .join("private")
        .join(format!("{}.html", path.rsplit('/').next().unwrap()));
    let captured = p.dir.path().join("launcher-path");
    for _ in 0..100 {
        if fs::read(&captured).is_ok_and(|bytes| bytes == expected.as_os_str().as_encoded_bytes()) {
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(
        fs::read(captured).unwrap(),
        expected.as_os_str().as_encoded_bytes()
    );
    let copy = p.dir.path().join("copy.html");
    fs::copy(&source, &copy).unwrap();
    assert_ne!(url(p.open(&copy)).1, path);
    let (_, shell) = get(&host, &path);
    let mut count = 0;
    for asset in shell
        .split('"')
        .filter(|value| value.starts_with("/assets/"))
    {
        let (head, body) = request_bytes(&host, "GET", asset, &host, "", "");
        assert!(head.starts_with("HTTP/1.1 200"), "{head}");
        let mime = match Path::new(&asset).extension().and_then(|ext| ext.to_str()) {
            Some("js") => "text/javascript",
            Some("css") => "text/css",
            Some("svg") => "image/svg+xml",
            Some("png") => "image/png",
            Some("webmanifest") => "application/manifest+json",
            extension => panic!("unexpected embedded asset extension: {extension:?}"),
        };
        assert!(head.contains(mime));
        assert!(!body.is_empty());
        count += 1;
    }
    assert!(count >= 2);
    let review: Value = serde_json::from_str(&get(&host, &format!("/api{path}")).1).unwrap();
    let preview = review["preview"].as_str().unwrap();
    let (unsigned, _) = preview.split_once('?').unwrap();
    let cross_site = "Sec-Fetch-Dest: iframe\r\nSec-Fetch-Site: cross-site\r\n";
    for path in [unsigned.to_owned(), format!("{unsigned}?reload=invalid")] {
        assert!(
            request(&host, "GET", &path, &host, cross_site)
                .0
                .starts_with("HTTP/1.1 403")
        );
    }
    let direct = request(&host, "GET", preview, &host, "Sec-Fetch-Dest: document\r\n");
    assert!(direct.0.starts_with("HTTP/1.1 403"));
    assert!(!direct.1.contains("<script"));
    let (headers, html) = request(
        &host,
        "GET",
        preview,
        &host,
        "Sec-Fetch-Dest: iframe\r\nSec-Fetch-Site: same-origin\r\n",
    );
    assert!(headers.starts_with("HTTP/1.1 200"));
    for policy in [
        "sandbox allow-scripts;",
        "default-src 'none'",
        "form-action 'none'",
        "frame-ancestors 'self'",
    ] {
        assert!(headers.contains(policy));
    }
    assert_eq!(
        html.replace(include_str!("../src/preview-bridge.html"), ""),
        include_str!("fixtures/proposal.html")
    );
    assert_eq!(
        fs::read_to_string(source).unwrap(),
        include_str!("fixtures/proposal.html")
    );
    assert_eq!(
        fs::metadata(p.record()).unwrap().permissions().mode() & 0o077,
        0
    );
    let record: Value = serde_json::from_slice(&fs::read(p.record()).unwrap()).unwrap();
    let auth = format!(
        "Authorization: Bearer {}\r\n",
        record["token"].as_str().unwrap()
    );
    for route in ["/owner/register", "/owner/stop"] {
        for (authority, headers, status) in [
            (host.as_str(), String::new(), 401),
            ("untrusted.invalid", auth.clone(), 403),
            (host.as_str(), format!("{auth}Origin: null\r\n"), 403),
        ] {
            assert!(
                request(&host, "POST", route, authority, &headers)
                    .0
                    .starts_with(&format!("HTTP/1.1 {status}"))
            );
        }
    }
    get(&host, &path);
    assert!(p.cmd().arg("stop").status().unwrap().success());
    assert!(!p.record().exists());
    assert!(TcpStream::connect(host).is_err());
}
#[test]
fn foreground_and_stale_record() {
    let p = Profile::new();
    let source = p.fixture();
    let mut fg = Foreground(p.cmd().arg("serve").spawn().unwrap());
    for _ in 0..200 {
        if p.record().exists() {
            break;
        }
        thread::sleep(Duration::from_millis(25));
    }
    let (host, path) = url(p.open(&source));
    get(&host, &path);
    fg.0.kill().unwrap();
    fg.0.wait().unwrap();
    assert!(p.record().exists());
    let (host, path) = url(p.open(&source));
    get(&host, &path);
}
#[test]
#[cfg(target_os = "linux")] // Counts Linux inotify watches through /proc.
fn rejected_opens_preserve_only_registered_watches() {
    let p = Profile::new();
    let fg = Foreground(p.cmd().arg("serve").spawn().unwrap());
    for _ in 0..200 {
        if p.record().exists() {
            break;
        }
        thread::sleep(Duration::from_millis(25));
    }
    assert!(p.record().exists());
    let watches = || {
        fs::read_dir(format!("/proc/{}/fdinfo", fg.0.id()))
            .unwrap()
            .flatten()
            .filter_map(|fd| fs::read_to_string(fd.path()).ok())
            .map(|info| {
                info.lines()
                    .filter(|line| line.starts_with("inotify wd:"))
                    .count()
            })
            .sum::<usize>()
    };
    let source = p.fixture();
    let (host, path) = url(p.open(&source));
    let registered = watches();
    assert!(registered > 0);
    for dir in [p.dir.path().join("other"), p.dir.path().to_owned()] {
        fs::create_dir_all(&dir).unwrap();
        let bad = dir.join("invalid.html");
        fs::write(&bad, "<img src='external.png'>").unwrap();
        assert!(!p.open(&bad).status.success());
        assert_eq!(watches(), registered);
    }
    let original = snapshot(&host, &path);
    replace(&source, "<p>A valid replacement</p>");
    wait_snapshot(&host, &path, |s| s["revision"] != original["revision"]);

    let ancestor = p.dir.path().join("ancestor");
    let parent = ancestor.join("reviews");
    let first = parent.join("one.html");
    let second = parent.join("two.html");
    for generation in 0..4 {
        fs::create_dir_all(&parent).unwrap();
        fs::write(&first, "<p>One</p>").unwrap();
        fs::write(&second, "<p>Two</p>").unwrap();
        url(p.open(&first));
        let (_, second_path) = url(p.open(&second));
        assert_eq!(watches(), registered + 1);
        let before = snapshot(&host, &second_path);
        replace(&second, "<p>Updated</p>");
        wait_snapshot(&host, &second_path, |s| s["revision"] != before["revision"]);
        fs::rename(&ancestor, p.dir.path().join(format!("moved-{generation}"))).unwrap();
    }
}
#[test]
fn stop_verifies_identity_before_sending_credentials() {
    let profile = Profile::new();
    let source = profile.fixture();
    url(profile.open(&source));
    let mut stale: Value = serde_json::from_slice(&fs::read(profile.record()).unwrap()).unwrap();
    assert!(profile.cmd().arg("stop").status().unwrap().success());

    let other = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    stale["port"] = other.local_addr().unwrap().port().into();
    fs::write(profile.record(), serde_json::to_vec(&stale).unwrap()).unwrap();
    let responder = thread::spawn(move || {
        let (mut client, _) = other.accept().unwrap();
        let mut request = [0; 2048];
        let count = client.read(&mut request).unwrap();
        let head = std::str::from_utf8(&request[..count]).unwrap();
        assert!(head.starts_with("GET /owner/identity/"));
        assert!(!head.to_ascii_lowercase().contains("authorization:"));
        client
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nother")
            .unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        assert_eq!(client.read(&mut request).unwrap(), 0);
    });
    assert!(!profile.cmd().arg("stop").output().unwrap().status.success());
    responder.join().unwrap();
    url(profile.open(&source));
}
#[test]
fn portable_boundaries() {
    let p = Profile::new();
    assert!(String::from_utf8_lossy(&p.open(p.dir.path()).stderr).contains("index.html"));
    let file = p.dir.path().join("index.html");
    let mut html =
        b"<style>p{color:red}</style><svg><circle r='1'/></svg><p>ok</p><script>void 0</script>"
            .to_vec();
    html.resize(5 * 1024 * 1024, b' ');
    fs::write(&file, &html).unwrap();
    url(p.open(&file));
    assert_eq!(fs::read(&file).unwrap(), html);
    html.push(b' ');
    let oversized = p.dir.path().join("oversized.html");
    fs::write(&oversized, &html).unwrap();
    assert!(String::from_utf8_lossy(&p.open(&oversized).stderr).contains("5 MiB"));
    let local = r##"<svg><defs><linearGradient id="local"/></defs><rect fill="url(#local)"/></svg>
        <picture><source srcset="data:image/png;base64,AA== 1x, data:image/png;base64,AQ== 2x"><img srcset="data:image/png;base64,AA==, data:image/png;base64,AQ== 2x"></picture>
        <a href="&#35;local">Local</a><a href="&num;local">Local</a>
        <script type="application/json">{"sample":"import('./sample.js')"}</script>
        <script type="module">export const example = "import './sample.js'";</script>"##;
    fs::write(&file, local).unwrap();
    url(p.open(&file));
    assert_eq!(fs::read_to_string(&file).unwrap(), local);
    const PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPQaEgAAAHcAQm9Ii4YAAAAAElFTkSuQmCC";
    for (name, rel) in [
        ("icon.html", "icon"),
        ("shortcut.html", " ShOrTcUt&#9;\u{c}IcOn\n"),
    ] {
        let icon = p.dir.path().join(name);
        let html = format!("<link rel='{rel}' href='dAtA:ImAgE/PNG;base64,{PNG}'><p>Icon</p>");
        fs::write(&icon, &html).unwrap();
        url(p.open(&icon));
        assert_eq!(fs::read_to_string(&icon).unwrap(), html);
    }
    for (input, dependency) in [
        ("<img src='photo.png'>", "photo.png"),
        (
            "<link rel='icon' href='https://example.test/favicon.png'>",
            "https://example.test/favicon.png",
        ),
        (
            "<link rel='shortcut icon' href='favicon.png'>",
            "favicon.png",
        ),
        (
            "<link rel='icon' type='image/png' href='data:text/plain,hello'>",
            "data:text/plain",
        ),
        (
            "<link rel='icon' href='data:image/;base64,AA=='>",
            "data:image/;base64",
        ),
        (
            "<link rel='icon' href='data:image/png&nbsp;;base64,AA=='>",
            "data:image/png",
        ),
        (
            "<link rel='stylesheet' href='data:image/png;base64,AA=='>",
            "data:image/png",
        ),
        (
            "<link rel='icon preload' href='data:image/png;base64,AA=='>",
            "data:image/png",
        ),
        (
            "<link rel='shortcut&nbsp;icon' href='data:image/png;base64,AA=='>",
            "data:image/png",
        ),
        (
            "<svg><link rel='icon' href='data:image/png;base64,AA=='/></svg>",
            "data:image/png",
        ),
        (
            "<img srcset='data:image/png;base64,AA== 1x, missing.png 2x'>",
            "missing.png",
        ),
        ("<img src='photo&#46;png'>", "photo.png"),
        ("<script>import('./controls.js')</script>", "./controls.js"),
        (
            "<script type='mod&#117;le'>import './controls.js'</script>",
            "./controls.js",
        ),
        (
            "<style>p{background:image-set('photo.png' 1x)}</style>",
            "photo.png",
        ),
        (
            "<script src='data:text/javascript,/*photo.png*/'></script>",
            "photo.png",
        ),
        ("<style>div{background:url(photo.png)}</style>", "photo.png"),
        (
            "<svg><g filter='url(filters.svg#shadow)'/></svg>",
            "filters.svg#shadow",
        ),
        (
            r#"<svg><path fill="url('paint.svg#ink')"/></svg>"#,
            "paint.svg#ink",
        ),
        (
            "<script type='MODULE'>import { init } from './controls.js'; init()</script>",
            "./controls.js",
        ),
        (
            "<script type='module'>export * from './actions.js';</script>",
            "./actions.js",
        ),
        (
            "<script type='module'>await import('./panel.js')</script>",
            "./panel.js",
        ),
    ] {
        let file = p.dir.path().join("incompatible.html");
        fs::write(&file, input).unwrap();
        let out = p.open(&file);
        assert!(!out.status.success());
        assert!(String::from_utf8_lossy(&out.stderr).contains(dependency));
        assert_eq!(fs::read_to_string(&file).unwrap(), input);
    }
}
#[test]
fn bridge_admission() {
    assert!(
        Command::new("node")
            .arg("tests/bridge.mjs")
            .status()
            .unwrap()
            .success()
    );
}

fn snapshot(host: &str, path: &str) -> Value {
    serde_json::from_str(&get(host, &format!("/api{path}")).1).unwrap()
}

fn wait_snapshot(host: &str, path: &str, matches: impl Fn(&Value) -> bool) -> Value {
    for _ in 0..150 {
        let value = snapshot(host, path);
        if matches(&value) {
            return value;
        }
        thread::sleep(Duration::from_millis(40));
    }
    panic!("review did not reach expected state");
}

fn replace(path: &Path, bytes: impl AsRef<[u8]>) {
    let temp = path.with_extension("new");
    fs::write(&temp, bytes).unwrap();
    fs::rename(temp, path).unwrap();
}

fn show(p: &Profile, reference: &str) -> Output {
    p.cmd()
        .args(["threads", "show", reference, "--json"])
        .output()
        .unwrap()
}

fn review_headers(p: &Profile, source: &Path) -> String {
    let output = p.open(source);
    assert!(output.status.success());
    let stdout = String::from_utf8(output.stdout).unwrap();
    let handoff = url::Url::parse(stdout.lines().nth(1).unwrap())
        .unwrap()
        .to_file_path()
        .unwrap();
    assert_eq!(
        fs::metadata(&handoff).unwrap().permissions().mode() & 0o077,
        0
    );
    let html = fs::read_to_string(handoff).unwrap();
    let capability = html
        .split_once("location.replace(")
        .unwrap()
        .1
        .split_once('#')
        .unwrap()
        .1
        .split('"')
        .next()
        .unwrap();
    assert_eq!(capability.len(), 64);
    assert!(!stdout.contains(capability));
    format!("Content-Type: application/json\r\nAuthorization: Bearer {capability}\r\n")
}

fn post_json(host: &str, route: &str, headers: &str, body: &Value, status: u16) -> Value {
    let (head, body) = request_body(host, "POST", route, host, headers, &body.to_string());
    assert!(
        head.starts_with(&format!("HTTP/1.1 {status} ")),
        "{head}\n{body}"
    );
    if status == 200 {
        serde_json::from_str(&body).unwrap()
    } else {
        Value::Null
    }
}

#[test]
fn reader_lifecycle_requires_exact_origin_and_records_each_transition() {
    let p = Profile::new();
    let source = p.fixture();
    let (host, path) = url(p.open(&source));
    let other_source = source.with_file_name("other.html");
    fs::copy(&source, &other_source).unwrap();
    let (_, other) = url(p.open(&other_source));
    let author = review_headers(&p, &source);
    let reader = format!("Content-Type: application/json\r\nOrigin: http://{host}\r\n");
    let route = format!("/api{path}/threads");
    let revision = snapshot(&host, &path)["revision"].clone();
    let input = json!({"attempt":uuid::Uuid::new_v4().to_string(), "revision":revision,
        "body":"Check the rollback.", "target":{"anchor":"cutover",
        "label":"2. Cut over","quote":"2. Cut over","before":"","after":"","truncated":false}});
    post_json(&host, &route, &reader, &input, 401);
    let created = post_json(&host, &route, &author, &input, 200);
    assert!(created.get("status_actor").is_none());
    assert_eq!(created["status_version"], 0);
    let thread = created["thread"].as_str().unwrap();
    let route = format!("{route}/{thread}");
    let resolve = format!("{route}/resolve");
    let reopen = format!("{route}/reopen");
    let before = snapshot(&host, &path);
    let version = before["version"].as_i64().unwrap();
    for (headers, status) in [
        ("Content-Type: application/json\r\n".to_owned(), 401),
        ("Origin: null\r\n".to_owned(), 403),
        ("Origin: http://foreign.invalid\r\n".to_owned(), 403),
        (format!("{reader}Origin: http://{host}\r\n"), 401),
        (format!("{reader}Authorization: Bearer invalid\r\n"), 401),
        (
            format!("{reader}{author}Authorization: Bearer invalid\r\n"),
            401,
        ),
    ] {
        post_json(&host, &resolve, &headers, &json!({}), status);
        post_json(&host, &reopen, &headers, &json!({}), status);
    }
    post_json(
        &host,
        &format!("/api{other}/threads/{thread}/resolve"),
        &reader,
        &json!({}),
        404,
    );
    for (action, body) in [
        (
            "attach",
            json!({"revision":revision,"target":input["target"]}),
        ),
        (
            "replies",
            json!({"attempt":uuid::Uuid::new_v4().to_string(),"body":"Reply."}),
        ),
    ] {
        post_json(&host, &format!("{route}/{action}"), &reader, &body, 401);
    }
    post_json(&host, &resolve, &reader, &json!({"role":"author"}), 400);
    post_json(&host, &resolve, &reader, &json!({"name":"\nMarcos"}), 400);
    assert_eq!(snapshot(&host, &path), before);

    let resolved = post_json(&host, &resolve, &reader, &json!({"name":"  Marcos  "}), 200);
    assert_eq!(resolved["lifecycle"], "resolved");
    assert_eq!(
        resolved["status_actor"],
        json!({"role":"reviewer","name":"Marcos"})
    );
    assert_eq!(resolved["changed"], true);
    assert_eq!(resolved["status_version"], 1);
    assert_eq!(snapshot(&host, &path)["version"], version + 1);
    let mut expected_no_change = resolved.clone();
    expected_no_change["changed"] = json!(false);
    assert_eq!(
        post_json(&host, &resolve, &author, &json!({"name":"Different"}), 200),
        expected_no_change
    );
    assert_eq!(snapshot(&host, &path)["version"], version + 1);

    let reopened = post_json(
        &host,
        &reopen,
        &reader,
        &json!({"if_status_version":1}),
        200,
    );
    assert_eq!(reopened["lifecycle"], "open");
    assert_eq!(reopened["status_actor"], json!({"role":"reviewer"}));
    assert_eq!(reopened["changed"], true);
    assert_eq!(reopened["status_version"], 2);
    assert_eq!(snapshot(&host, &path)["version"], version + 2);
    let (head, body) = request(&host, "POST", &resolve, &host, &author);
    assert!(head.starts_with("HTTP/1.1 200"));
    let resolved_by_author: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(resolved_by_author["status_actor"], json!({"role":"author"}));
    assert_eq!(resolved_by_author["status_version"], 3);
    let newer = snapshot(&host, &path);
    assert_eq!(newer["version"], version + 3);
    for action in [&resolve, &reopen] {
        post_json(
            &host,
            action,
            &reader,
            &json!({"if_status_version":1,"name":"Stale reader"}),
            409,
        );
    }
    assert_eq!(snapshot(&host, &path), newer);
    let reopened = post_json(
        &host,
        &reopen,
        &reader,
        &json!({"if_status_version":3,"name":"Marcos"}),
        200,
    );
    assert_eq!(reopened["lifecycle"], "open");
    assert_eq!(reopened["status_version"], 4);
    assert_eq!(
        reopened["status_actor"],
        json!({"role":"reviewer","name":"Marcos"})
    );
    assert_eq!(snapshot(&host, &path)["version"], version + 4);
}

#[test]
fn agent_commands_bind_roles_scope_and_retries_to_the_verified_owner() {
    let p = Profile::new();
    let source = p.fixture();
    let (host, path) = url(p.open(&source));
    let author = review_headers(&p, &source);
    let review = path.strip_prefix("/reviews/").unwrap();
    let route = format!("/api{path}/threads");
    let revision = snapshot(&host, &path)["revision"].clone();
    let name = "🦀".repeat(80);
    let attempt = uuid::Uuid::new_v4().to_string();
    let mut input = json!({"attempt":attempt,"revision":revision,"body":"Author's note.",
        "target":{"anchor":"cutover","label":"2. Cut over","quote":"2. Cut over",
        "before":"","after":"","truncated":false},"name":format!(" {name} ")});
    for (field, value, status) in [
        ("role", json!("agent"), 422),
        ("actor", json!({"role":"agent"}), 422),
        ("name", json!("🦀".repeat(81)), 400),
        ("name", json!("Title\u{85}"), 400),
    ] {
        let mut invalid = input.clone();
        invalid[field] = value;
        post_json(&host, &route, &author, &invalid, status);
    }
    let author_comment = post_json(&host, &route, &author, &input, 200);
    assert_eq!(
        author_comment["actor"],
        json!({"role":"author","name":name})
    );
    input["name"] = json!(name);
    assert_eq!(
        post_json(&host, &route, &author, &input, 200),
        author_comment
    );
    input["name"] = json!("Different");
    post_json(&host, &route, &author, &input, 422);

    let cli = |args: &[&str]| p.cmd().arg("threads").args(args).output().unwrap();
    let parse = |output: Output| -> Value {
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        serde_json::from_slice(&output.stdout).unwrap()
    };
    let create = |body| {
        cli(&[
            "comment",
            review,
            "--anchor",
            "cutover",
            "--body",
            body,
            "--attempt",
            &attempt,
        ])
    };
    assert!(!create("Author's note.").status.success());
    let attempt = uuid::Uuid::new_v4().to_string();
    let create = || {
        cli(&[
            "comment",
            review,
            "--anchor",
            "cutover",
            "--body",
            "Agent's note.",
            "--attempt",
            &attempt,
        ])
    };
    post_json(
        &host,
        &format!("/owner/reviews/{review}/threads"),
        &author,
        &json!({"attempt":attempt,"anchor":"cutover","body":"Agent's note."}),
        401,
    );
    let agent_comment = parse(create());
    assert_eq!(agent_comment["actor"], json!({"role":"agent"}));
    assert_eq!(agent_comment["revision"], revision);
    assert_eq!(agent_comment["original_target"]["anchor"], "cutover");
    assert_eq!(agent_comment["original_target"]["incomplete"], true);
    assert_eq!(agent_comment["original_target"]["quote"], "");
    assert_eq!(parse(create()), agent_comment);

    replace(
        &source,
        format!("{}<!-- next -->", include_str!("fixtures/proposal.html")),
    );
    let after = wait_snapshot(&host, &path, |s| s["revision"] != revision);
    assert_eq!(parse(create()), agent_comment);
    assert_eq!(snapshot(&host, &path), after);
    let thread = agent_comment["thread"].as_str().unwrap();
    let reference = format!("{review}/{thread}");
    let lookup = parse(show(&p, &reference));
    assert_eq!(lookup["actor"], agent_comment["actor"]);
    assert_eq!(lookup["current_target_status"], "unavailable");
    post_json(
        &host,
        &format!("{route}/{thread}/resolve"),
        &author,
        &json!({"name":"Author"}),
        200,
    );

    let reply = || {
        cli(&[
            "reply",
            &reference,
            "--body",
            "Agent's reply.",
            "--attempt",
            &attempt,
        ])
    };
    let reply_route = format!("{route}/{thread}/replies");
    let input = json!({"attempt":attempt,"body":"Agent's reply.","role":"agent"});
    post_json(&host, &reply_route, &author, &input, 400);
    post_json(
        &host,
        &format!("/owner/threads/{reference}/replies"),
        &author,
        &json!({"attempt":attempt,"body":"Agent's reply."}),
        401,
    );
    let agent_reply = parse(reply());
    assert_eq!(agent_reply["actor"], json!({"role":"agent"}));
    assert_eq!(parse(reply()), agent_reply);
    post_json(
        &host,
        &reply_route,
        &author,
        &json!({"attempt":attempt,"body":"Agent's reply."}),
        422,
    );

    let other_source = source.with_file_name("other.html");
    fs::copy(&source, &other_source).unwrap();
    let (_, other) = url(p.open(&other_source));
    let other_review = other.strip_prefix("/reviews/").unwrap();
    let foreign_reference = format!("{other_review}/{thread}");
    assert!(
        !cli(&["reply", &foreign_reference, "--body", "Wrong review."])
            .status
            .success()
    );

    let attempt = uuid::Uuid::new_v4().to_string();
    let author_reply = post_json(
        &host,
        &reply_route,
        &author,
        &json!({"attempt":attempt,"body":"Author's reply.","name":" Test reviewer "}),
        200,
    );
    assert_eq!(
        author_reply["actor"],
        json!({"role":"author","name":"Test reviewer"})
    );
    let final_snapshot = snapshot(&host, &path);
    assert!(p.cmd().arg("stop").status().unwrap().success());
    let (host, restored_path) = url(p.open(&source));
    assert_eq!(restored_path, path);
    assert_eq!(snapshot(&host, &path)["threads"], final_snapshot["threads"]);
    let lookup = parse(show(&p, &reference));
    assert_eq!(lookup["actor"], json!({"role":"agent"}));
    assert_eq!(
        lookup["status_actor"],
        json!({"role":"author","name":"Author"})
    );
    assert_eq!(lookup["lifecycle"], "resolved");
    assert_eq!(
        lookup["quoted_content"],
        json!({"body":"Agent's note.",
        "replies":[agent_reply, author_reply]})
    );
}

#[tokio::test]
async fn agent_watch_waits_for_scoped_requests_until_explicit_acknowledgement() {
    let p = Profile::new();
    let source = p.fixture();
    let (host, path) = url(p.open(&source));
    let author = review_headers(&p, &source);
    let review = path.strip_prefix("/reviews/").unwrap();
    let other_source = source.with_file_name("other.html");
    fs::copy(&source, &other_source).unwrap();
    let (_, other_path) = url(p.open(&other_source));
    let other_author = review_headers(&p, &other_source);
    let other_review = other_path.strip_prefix("/reviews/").unwrap();
    let route = format!("/api{path}/threads");
    let revision = snapshot(&host, &path)["revision"].clone();
    let input = || {
        json!({"attempt":uuid::Uuid::new_v4().to_string(),"revision":revision,
        "body":"Check the cutover steps.","target":{"anchor":"cutover","label":"2. Cut over",
        "quote":"2. Cut over","before":"","after":"","truncated":false}})
    };
    let queued = || {
        let mut value = input();
        value["send_to_agent"] = json!(true);
        value
    };
    let cli = |args: &[&str]| p.cmd().arg("threads").args(args).output().unwrap();
    let watch = |review: &str| {
        tokio::process::Command::from(p.cmd())
            .args(["threads", "watch", review])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap()
    };
    let watch_output = |child: tokio::process::Child| async move {
        tokio::time::timeout(Duration::from_secs(3), child.wait_with_output())
            .await
            .expect("watch did not exit")
            .unwrap()
    };
    let parse = |output: Output| -> Value {
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        serde_json::from_slice(&output.stdout).unwrap()
    };
    let reference =
        |review, thread: &Value| format!("{review}/{}", thread["thread"].as_str().unwrap());
    let event = |reference: &str| json!({"schema_version":1,"thread":reference});

    let list = |review| parse(cli(&["list", review, "--json"]));
    assert_eq!(list(review)["threads"], json!([]));
    let regular = post_json(&host, &route, &author, &input(), 200);
    let regular_ref = reference(review, &regular);
    assert!(!cli(&["ack", &regular_ref]).status.success());
    parse(cli(&[
        "comment",
        review,
        "--anchor",
        "cutover",
        "--body",
        "Agent comment.",
    ]));
    parse(cli(&["reply", &regular_ref, "--body", "Agent reply."]));
    let other = post_json(
        &host,
        &format!("/api{other_path}/threads"),
        &other_author,
        &queued(),
        200,
    );

    post_json(
        &host,
        &format!("{route}/{}/resolve", regular["thread"].as_str().unwrap()),
        &author,
        &json!({"if_status_version": regular["status_version"]}),
        200,
    );

    let watch_route = format!("/owner/reviews/{review}/threads/watch");
    post_json(&host, &watch_route, &author, &json!(null), 401);
    let unknown = uuid::Uuid::new_v4().to_string();
    assert!(String::from_utf8_lossy(&watch_output(watch(&unknown)).await.stderr).contains("404"));
    let missing = cli(&["list", &unknown, "--json"]);
    assert!(!missing.status.success());
    assert!(String::from_utf8_lossy(&missing.stderr).contains("404"));
    let waiting = watch(review);

    let mut stale = queued();
    stale["revision"] = json!("0".repeat(64));
    post_json(&host, &route, &author, &stale, 409);
    let first_attempt = queued();
    let first = post_json(&host, &route, &author, &first_attempt, 200);
    let first_ref = reference(review, &first);
    let second = post_json(&host, &route, &author, &queued(), 200);
    let second_ref = reference(review, &second);
    let listed = list(review);
    assert_eq!(listed["schema_version"], 1);
    assert_eq!(listed["review"], review);
    assert_eq!(listed["revision"], revision);
    assert_eq!(listed["threads"], snapshot(&host, &path)["threads"]);
    assert_eq!(listed["threads"].as_array().unwrap().len(), 4);
    assert_eq!(listed["threads"][0]["thread"], regular["thread"]);
    assert_eq!(listed["threads"][0]["lifecycle"], "resolved");
    assert_eq!(listed["threads"][0]["replies"][0]["body"], "Agent reply.");
    assert_eq!(listed["threads"][2]["thread"], first["thread"]);
    assert_eq!(
        list(other_review)["threads"],
        snapshot(&host, &other_path)["threads"]
    );
    assert_eq!(parse(watch_output(waiting).await), event(&first_ref));
    assert_eq!(parse(watch_output(watch(review)).await), event(&first_ref));
    assert_eq!(
        parse(show(&p, &first_ref))["quoted_content"]["body"],
        first_attempt["body"]
    );
    parse(cli(&[
        "reply",
        &first_ref,
        "--body",
        "Checked the cutover steps.",
    ]));

    assert!(
        !cli(&["ack", &reference(other_review, &first)])
            .status
            .success()
    );
    post_json(
        &host,
        &format!("/owner/threads/{first_ref}/ack"),
        &author,
        &json!(null),
        401,
    );
    for _ in 0..2 {
        let ack = cli(&["ack", &first_ref]);
        assert!(ack.status.success());
        assert!(ack.stdout.is_empty());
    }
    let mut changed = first_attempt.clone();
    changed["send_to_agent"] = json!(false);
    post_json(&host, &route, &author, &changed, 422);

    assert!(p.cmd().arg("stop").status().unwrap().success());
    let (host, _) = url(p.open(&source));
    let author = review_headers(&p, &source);
    assert_eq!(
        post_json(&host, &route, &author, &first_attempt, 200),
        first
    );
    assert_eq!(parse(watch_output(watch(review)).await), event(&second_ref));
    assert_eq!(
        parse(watch_output(watch(other_review)).await),
        event(&reference(other_review, &other))
    );
    assert!(cli(&["ack", &first_ref]).status.success());
    assert!(cli(&["ack", &second_ref]).status.success());
}

#[tokio::test]
async fn follow_waits_for_ack_and_delivers_new_comments_on_the_same_process() {
    use tokio::io::{AsyncBufReadExt, BufReader};

    let p = Profile::new();
    let source = p.fixture();
    let (host, path) = url(p.open(&source));
    let author = review_headers(&p, &source);
    let review = path.strip_prefix("/reviews/").unwrap();
    let revision = snapshot(&host, &path)["revision"].clone();
    let send = || {
        let thread = post_json(
            &host,
            &format!("/api{path}/threads"),
            &author,
            &json!({
                "attempt": uuid::Uuid::new_v4().to_string(), "revision": revision,
                "body": "Check the cutover.", "send_to_agent": true,
                "target": {"anchor": "cutover", "label": "Cut over", "quote": "Cut over",
                    "before": "", "after": "", "truncated": false}
            }),
            200,
        );
        format!("{review}/{}", thread["thread"].as_str().unwrap())
    };
    let ack = |reference: &str| {
        assert!(
            p.cmd()
                .args(["threads", "ack", reference])
                .status()
                .unwrap()
                .success()
        );
    };

    let mut child = tokio::process::Command::from(p.cmd())
        .args(["threads", "watch", review, "--follow"])
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let first = send();
    let second = send();
    for reference in [first, second] {
        let line = tokio::time::timeout(Duration::from_secs(3), lines.next_line())
            .await
            .unwrap()
            .unwrap()
            .expect("watch ended");
        assert_eq!(
            serde_json::from_str::<Value>(&line).unwrap(),
            json!({"schema_version": 1, "thread": reference})
        );
        // The open stream prints neither duplicates nor the next pending item
        // until this request has been acknowledged.
        assert!(
            tokio::time::timeout(Duration::from_millis(250), lines.next_line())
                .await
                .is_err()
        );
        ack(&reference);
    }

    assert!(
        tokio::time::timeout(Duration::from_millis(250), lines.next_line())
            .await
            .is_err()
    );
    let third = send();
    let line = tokio::time::timeout(Duration::from_secs(3), lines.next_line())
        .await
        .unwrap()
        .unwrap()
        .expect("watch ended while idle");
    assert_eq!(
        serde_json::from_str::<Value>(&line).unwrap()["thread"],
        third
    );
    child.kill().await.unwrap();
    // Cancelling the watcher does not acknowledge its last delivery.
    assert_eq!(
        serde_json::from_slice::<Value>(
            &p.cmd()
                .args(["threads", "watch", review])
                .output()
                .unwrap()
                .stdout
        )
        .unwrap()["thread"],
        third
    );
}

#[test]
fn dispatcher_runs_without_a_chat_turn_and_keeps_unhandled_requests() {
    let p = Profile::new();
    let source = p.fixture();
    let (host, path) = url(p.open(&source));
    let author = review_headers(&p, &source);
    let review = path.strip_prefix("/reviews/").unwrap();
    let revision = snapshot(&host, &path)["revision"].clone();
    let send = |body: &str| {
        post_json(
            &host,
            &format!("/api{path}/threads"),
            &author,
            &json!({
                "attempt": uuid::Uuid::new_v4().to_string(), "revision": revision,
                "body": body, "send_to_agent": true,
                "target": {"anchor": "cutover", "label": "Cut over", "quote": "Cut over",
                    "before": "", "after": "", "truncated": false}
            }),
            200,
        )
    };
    let pending = send("Sent before the dispatcher.");
    let failed = p
        .cmd()
        .args(["threads", "dispatch", review, "--", "sh", "-c", "exit 9"])
        .output()
        .unwrap();
    assert!(!failed.status.success());
    assert!(String::from_utf8_lossy(&failed.stderr).contains("still pending"));
    assert_eq!(
        snapshot(&host, &path)["threads"][0]["thread"],
        pending["thread"]
    );

    let worker = p
        .cmd()
        .args([
            "threads",
            "dispatch",
            review,
            "--background",
            "--",
            "sh",
            "-c",
            r#"test -n "$SCENA_THREAD" && cat >/dev/null && printf 'Handled automatically.'"#,
        ])
        .output()
        .unwrap();
    assert!(
        worker.status.success(),
        "{}",
        String::from_utf8_lossy(&worker.stderr)
    );
    let worker_info = String::from_utf8(worker.stdout).unwrap();
    let pid = worker_info
        .lines()
        .next()
        .unwrap()
        .strip_prefix("Dispatcher ")
        .unwrap();
    assert!(
        !p.cmd()
            .args(["threads", "dispatch", review, "--", "false"])
            .output()
            .unwrap()
            .status
            .success()
    );
    send("Sent while the dispatcher was idle or handling the first request.");
    let snapshot = wait_snapshot(&host, &path, |snapshot| {
        snapshot["threads"].as_array().unwrap().len() == 2
            && snapshot["threads"]
                .as_array()
                .unwrap()
                .iter()
                .all(|t| t["replies"].as_array().is_some_and(|r| r.len() == 1))
    });
    for thread in snapshot["threads"].as_array().unwrap() {
        assert_eq!(thread["replies"][0]["body"], "Handled automatically.");
        assert_eq!(thread["replies"][0]["actor"]["role"], "agent");
    }
    let owner = serde_json::from_slice::<Value>(&fs::read(p.record()).unwrap()).unwrap();
    let owner_headers = format!(
        "Authorization: Bearer {}\r\n",
        owner["token"].as_str().unwrap()
    );
    for thread in snapshot["threads"].as_array().unwrap() {
        let reference = format!("{review}/{}", thread["thread"].as_str().unwrap());
        let status = post_json(
            &host,
            &format!("/owner/threads/{reference}/pending"),
            &owner_headers,
            &json!(null),
            200,
        );
        assert_eq!(status, false);
    }
    assert!(
        Command::new("kill")
            .args(["-TERM", pid])
            .status()
            .unwrap()
            .success()
    );
}

fn connect_events(host: &str, review_path: &str) -> BufReader<TcpStream> {
    let mut socket = TcpStream::connect(host).unwrap();
    socket
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    write!(
        socket,
        "GET /api{review_path}/events HTTP/1.1\r\nHost: {host}\r\nAccept: text/event-stream\r\n\r\n"
    )
    .unwrap();
    let mut stream = BufReader::new(socket);
    let mut line = String::new();
    stream.read_line(&mut line).unwrap();
    assert!(line.starts_with("HTTP/1.1 200"));
    read_refresh(&mut stream);
    stream
}

fn read_refresh(stream: &mut BufReader<TcpStream>) {
    let mut line = String::new();
    loop {
        line.clear();
        assert_ne!(stream.read_line(&mut line).unwrap(), 0);
        if line.trim_end() == "data: refresh" {
            break;
        }
    }
}

#[test]
fn missing_file_registration_precedes_former_folder_index() {
    let p = Profile::new();
    let source = p.dir.path().join("proposal");
    fs::create_dir(&source).unwrap();
    let index = source.join("index.html");
    fs::write(&index, "<p>Folder</p>").unwrap();
    let (_, folder_review) = url(p.open(&source));
    fs::remove_file(&index).unwrap();
    fs::remove_dir(&source).unwrap();
    fs::write(&source, "<p>File</p>").unwrap();
    let (_, file_review) = url(p.open(&source));
    assert_ne!(file_review, folder_review);
    fs::remove_file(&source).unwrap();
    assert!(p.cmd().arg("stop").status().unwrap().success());
    assert_eq!(url(p.open(&source)).1, file_review);
    assert_eq!(url(p.open(&index)).1, folder_review);
}

#[test]
fn symlink_replacement_retains_registered_revision() {
    let p = Profile::new();
    let source = p.fixture();
    let (host, review) = url(p.open(&source));
    let original = snapshot(&host, &review);
    let elsewhere = p.dir.path().join("other");
    fs::create_dir(&elsewhere).unwrap();
    let target = elsewhere.join("proposal.html");
    fs::write(&target, "<p>Another review</p>").unwrap();
    let replacement = elsewhere.join("link");
    std::os::unix::fs::symlink(&target, &replacement).unwrap();
    fs::rename(&replacement, &source).unwrap();
    let retained = wait_snapshot(&host, &review, |s| s["source_status"] == "unavailable");
    assert_eq!(retained["revision"], original["revision"]);
    let (_, other) = url(p.open(&source));
    assert_ne!(other, review);
    fs::write(&replacement, "<p>Restored source</p>").unwrap();
    fs::rename(&replacement, &source).unwrap();
    let restored = wait_snapshot(&host, &review, |s| s["source_status"] == "available");
    assert_ne!(restored["revision"], original["revision"]);
}

#[test]
fn fifo_replacement_retains_revision_and_regular_save_recovers() {
    let p = Profile::new();
    let source = p.fixture();
    let (host, review) = url(p.open(&source));
    let original = snapshot(&host, &review);
    let replacement = source.with_extension("tmp");
    assert!(
        Command::new("mkfifo")
            .arg(&replacement)
            .status()
            .unwrap()
            .success()
    );
    fs::rename(&replacement, &source).unwrap();
    let retained = wait_snapshot(&host, &review, |s| s["source_status"] == "unavailable");
    assert_eq!(retained["revision"], original["revision"]);
    fs::write(&replacement, "<p>Regular file again</p>").unwrap();
    fs::rename(&replacement, &source).unwrap();
    let restored = wait_snapshot(&host, &review, |s| s["source_status"] == "available");
    assert_ne!(restored["revision"], original["revision"]);
}

#[test]
fn review_id_recovers_file_after_directory_replacement() {
    let p = Profile::new();
    let source = p.fixture();
    let (host, review) = url(p.open(&source));
    let original = snapshot(&host, &review);
    let id = review.strip_prefix("/reviews/").unwrap();
    assert!(p.cmd().arg("stop").status().unwrap().success());
    fs::remove_file(&source).unwrap();
    fs::create_dir(&source).unwrap();
    for populated in [false, true] {
        if populated {
            fs::write(source.join("index.html"), "<p>Different artifact</p>").unwrap();
        }
        let (host, recovered) = url(p
            .cmd()
            .args(["open", "--review", id, "--no-browser"])
            .output()
            .unwrap());
        assert_eq!(recovered, review);
        let retained = snapshot(&host, &review);
        assert_eq!(retained["revision"], original["revision"]);
        assert_eq!(retained["source_status"], "unavailable");
        assert!(
            request(&host, "POST", &format!("/owner/reviews/{id}"), &host, "")
                .0
                .contains("401")
        );
        let folder = p.open(&source);
        if populated {
            assert_ne!(url(folder).1, review);
        } else {
            assert!(!folder.status.success());
        }
        assert!(p.cmd().arg("stop").status().unwrap().success());
    }
}

#[test]
fn reopen_stored_path_after_parent_becomes_a_file() {
    let p = Profile::new();
    let parent = p.dir.path().join("former-directory");
    fs::create_dir(&parent).unwrap();
    let source = parent.join("proposal.html");
    fs::write(&source, "<p>Retained</p>").unwrap();
    let (host, review) = url(p.open(&source));
    let original = snapshot(&host, &review);
    assert!(p.cmd().arg("stop").status().unwrap().success());
    fs::rename(&parent, parent.with_extension("moved")).unwrap();
    fs::write(&parent, "replacement").unwrap();
    let (host, restored) = url(p.open(&source));
    assert_eq!(restored, review);
    let retained = snapshot(&host, &review);
    assert_eq!(retained["source_status"], "unavailable");
    assert_eq!(retained["revision"], original["revision"]);
}

#[test]
fn reopen_stored_path_without_directory_traversal_permission() {
    let p = Profile::new();
    let parent = p.dir.path().join("restricted");
    fs::create_dir(&parent).unwrap();
    let source = parent.join("proposal.html");
    fs::write(&source, "<p>Retained</p>").unwrap();
    let (old_host, review) = url(p.open(&source));
    let original = snapshot(&old_host, &review);
    assert!(p.cmd().arg("stop").status().unwrap().success());
    fs::set_permissions(&parent, fs::Permissions::from_mode(0o600)).unwrap();
    let inaccessible = source.canonicalize().is_err();
    let reopened = p.open(&source);
    let (host, restored) = url(reopened);
    let retained = snapshot(&host, &restored);
    fs::set_permissions(&parent, fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(restored, review);
    assert_eq!(retained["revision"], original["revision"]);
    // A privileged test runner can traverse mode-0600 directories.
    if inaccessible {
        assert_eq!(retained["source_status"], "unavailable");
    }
}

#[test]
fn scoped_reviews_survive_saves_retries_source_loss_and_restart() {
    use std::{ffi::OsStr, os::unix::ffi::OsStrExt};

    let p = Profile::new();
    let container = p.dir.path().join("unwatched");
    let native = container.join(OsStr::from_bytes(b"native-\xff\n"));
    let parent = native.join("nested");
    fs::create_dir_all(&parent).unwrap();
    let source = parent.join("index.html");
    let html = include_str!("fixtures/proposal.html");
    fs::write(&source, html).unwrap();
    let alias = p.dir.path().join("proposal-link");
    std::os::unix::fs::symlink(source.strip_prefix(p.dir.path()).unwrap(), &alias).unwrap();
    let opened = p.open(&alias);
    assert!(
        opened.status.success(),
        "{}",
        String::from_utf8_lossy(&opened.stderr)
    );
    let output = String::from_utf8_lossy(&opened.stdout);
    assert_eq!(output.lines().count(), 4);
    assert!(
        output
            .lines()
            .nth(2)
            .unwrap()
            .ends_with(r"native-�\n/nested/index.html")
    );
    let (host, path) = url(opened);
    let first = snapshot(&host, &path);
    let (_, other) = url(p.open(&p.fixture()));
    let second = snapshot(&host, &other);
    assert_ne!(first["artifact"], second["artifact"]);
    assert_ne!(first["review"], second["review"]);
    assert_ne!(first["review"], first["artifact"]);
    assert_eq!(first["revision"], second["revision"]);
    assert_eq!(url(p.open(&source)).1, path);
    let moved = container.join("moved");
    fs::rename(&native, &moved).unwrap();
    let missing = wait_snapshot(&host, &path, |s| s["source_status"] == "unavailable");
    assert_eq!(missing["revision"], first["revision"]);
    fs::rename(&moved, &native).unwrap();
    wait_snapshot(&host, &path, |s| s["source_status"] == "available");
    let copy = native.join("copy.html");
    fs::copy(&source, &copy).unwrap();
    let (_, copied) = url(p.open(&copy));
    assert_ne!(copied, path);
    assert_ne!(copied, other);

    assert!(first.get("authority").is_none());
    assert!(second.get("authority").is_none());
    let headers = review_headers(&p, &source);
    let other_headers = review_headers(&p, &p.dir.path().join("index.html"));
    let threads = format!("/api{path}/threads");
    let target = json!({"anchor":"cutover","label":"2. Cut over","quote":"2. Cut over","before":"","after":"","truncated":false});
    let submission = json!({"attempt": uuid::Uuid::new_v4().to_string(), "revision":first["revision"], "body":"Explain the rollback.", "target":target});
    let post = |route: &str, headers: &str, data: &Value| {
        request_body(&host, "POST", route, &host, headers, &data.to_string())
    };
    let denied = |head: String| {
        assert!(
            head.starts_with("HTTP/1.1 401") || head.starts_with("HTTP/1.1 403"),
            "{head}"
        )
    };
    denied(post(&threads, "Content-Type: application/json\r\n", &submission).0);
    denied(post(&threads, &other_headers, &submission).0);

    thread::scope(|s| {
        let submit = || post(&threads, &headers, &submission);
        let a = s.spawn(submit);
        let b = submit();
        for result in [a.join().unwrap(), b] {
            assert!(result.0.starts_with("HTTP/1.1 2"), "{}", result.0);
        }
    });
    let saved = snapshot(&host, &path);
    let rows = saved["threads"].as_array().unwrap();
    assert_eq!(rows.len(), 1);
    let thread = rows[0]["thread"].as_str().unwrap();
    let review = first["review"].as_str().unwrap();
    let reference = format!("{review}/{thread}");
    assert!(
        !show(
            &p,
            &format!("{}/{thread}", second["review"].as_str().unwrap())
        )
        .status
        .success()
    );
    let foreign_route = format!("/api{other}/threads/{thread}/resolve");
    assert!(
        post(&foreign_route, &other_headers, &json!({}))
            .0
            .starts_with("HTTP/1.1 404")
    );
    let action = |verb: &str| format!("{threads}/{thread}/{verb}");
    for (verb, state) in [("resolve", "resolved"), ("reopen", "open")] {
        denied(post(&action(verb), &other_headers, &json!({})).0);
        assert!(
            post(&action(verb), &headers, &json!({}))
                .0
                .starts_with("HTTP/1.1 2")
        );
        assert_eq!(snapshot(&host, &path)["threads"][0]["lifecycle"], state);
    }

    connect_events(&host, &path);
    replace(&source, "<img src='external.png'>");
    let invalid = wait_snapshot(&host, &path, |s| s["source_status"] == "invalid");
    assert_eq!(invalid["revision"], first["revision"]);
    assert_eq!(url(p.open(&source)).1, path);
    connect_events(&host, &path);
    assert_eq!(snapshot(&host, &path)["version"], invalid["version"]);
    replace(&source, html);
    let recovered = wait_snapshot(&host, &path, |s| s["source_status"] == "available");
    assert_eq!(recovered["revision"], first["revision"]);
    for i in 0..4 {
        replace(&source, format!("{html}<!-- save {i} -->"));
    }
    let final_html = format!("{html}<!-- save 3 -->");
    use sha2::{Digest, Sha256};
    let digest = format!("{:x}", Sha256::digest(final_html.as_bytes()));
    let updated = wait_snapshot(&host, &path, |s| s["revision"] == digest);
    let replacement = json!({"kind":"range","tag":"li","path":[1,2],"label":"Verify","quote":"Verify","before":"Cut over","after":"","truncated":false});
    let confirmation = json!({"revision":digest,"target":replacement});
    let stale = json!({"revision":first["revision"],"target":replacement});
    denied(post(&action("attach"), &other_headers, &confirmation).0);
    assert!(
        post(
            &format!("/api{other}/threads/{thread}/attach"),
            &other_headers,
            &confirmation
        )
        .0
        .starts_with("HTTP/1.1 404")
    );
    assert!(
        post(&action("attach"), &headers, &stale)
            .0
            .starts_with("HTTP/1.1 409")
    );
    let version = updated["version"].as_i64().unwrap();
    assert_eq!(snapshot(&host, &path)["version"], version);
    assert!(
        post(&action("attach"), &headers, &confirmation)
            .0
            .starts_with("HTTP/1.1 2")
    );
    let updated = snapshot(&host, &path);
    assert_eq!(updated["version"], version + 1);
    let confirmed = &updated["threads"][0];
    assert_eq!(confirmed["original_target"], target);
    assert_eq!(confirmed["original_revision"], first["revision"]);
    assert_eq!(confirmed["current_target"], replacement);
    assert_eq!(confirmed["current_revision"], digest);
    replace(&source, &final_html);
    let replay = post(&threads, &headers, &submission);
    assert!(replay.0.starts_with("HTTP/1.1 2"));
    assert_eq!(
        serde_json::from_str::<Value>(&replay.1).unwrap()["thread"],
        thread
    );
    for (changed, status) in [
        (json!({"attempt": uuid::Uuid::new_v4().to_string()}), 409),
        (json!({"body":"different"}), 422),
    ] {
        let mut bad = submission.clone();
        for (k, v) in changed.as_object().unwrap() {
            bad[k] = v.clone();
        }
        assert!(
            post(&threads, &headers, &bad)
                .0
                .starts_with(&format!("HTTP/1.1 {status}"))
        );
    }
    let after_retry = snapshot(&host, &path);
    assert_eq!(after_retry["version"], updated["version"]);
    assert_eq!(after_retry["threads"], updated["threads"]);
    assert!(p.cmd().arg("stop").status().unwrap().success());
    // Discover the restored owner through another registration before replacing the native path.
    let (host, _) = url(p.open(&copy));
    assert_eq!(snapshot(&host, &path)["revision"], digest);
    replace(&source, format!("{html}<!-- after restart -->"));
    let updated = wait_snapshot(&host, &path, |s| s["revision"] != digest);
    assert!(p.cmd().arg("stop").status().unwrap().success());
    fs::remove_file(&source).unwrap();
    let out = show(&p, &reference);
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let lookup: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(lookup["schema_version"], 1);
    assert_eq!(lookup["quoted_content"]["body"], "Explain the rollback.");
    assert_eq!(lookup["current_target_status"], "unavailable");
    assert_eq!(lookup["source_status"], "unavailable");
    assert_eq!(lookup["revision"], first["revision"]);
    assert_eq!(
        lookup["source_path_bytes"],
        json!(source.as_os_str().as_bytes())
    );
    assert!(
        lookup["source_path"]
            .as_str()
            .unwrap()
            .contains("index.html")
    );
    assert_eq!(lookup["review"], review);
    assert_eq!(lookup["thread"], thread);
    assert_eq!(lookup["lifecycle"], "open");
    assert_eq!(lookup["original_target"], target);
    assert_eq!(lookup["original_revision"], first["revision"]);
    assert_eq!(lookup["current_target"], replacement);
    assert_eq!(lookup["attachment_revision"], digest);
    let (host, retained) = url(p.open(&alias));
    assert_eq!(retained, path);
    let restored = snapshot(&host, &path);
    assert_eq!(restored["source_status"], "unavailable");
    assert_eq!(restored["threads"], updated["threads"]);
    let (_, preview) = request(
        &host,
        "GET",
        restored["preview"].as_str().unwrap(),
        &host,
        "Sec-Fetch-Dest: iframe\r\nSec-Fetch-Site: same-origin\r\n",
    );
    assert!(preview.contains("<!-- after restart -->"));
}

#[tokio::test]
async fn replies_migrate_append_across_tabs_and_survive_restart() {
    use sqlx::{Connection, SqliteConnection, sqlite::SqliteConnectOptions};
    use std::sync::Barrier;

    let p = Profile::new();
    let source = p.fixture();
    let (host, path) = url(p.open(&source));
    let headers = review_headers(&p, &source);
    let post = |host: &str, route: &str, headers: &str, input: &Value, status: u16| {
        let (head, body) = request_body(host, "POST", route, host, headers, &input.to_string());
        assert!(
            head.starts_with(&format!("HTTP/1.1 {status} ")),
            "{head}\n{body}"
        );
        body
    };
    let target = json!({"anchor":"cutover","label":"2. Cut over","quote":"2. Cut over",
        "before":"","after":"","truncated":false});
    let create = |host: &str, path: &str, headers: &str| {
        let input = json!({"attempt":uuid::Uuid::new_v4().to_string(),
            "revision":snapshot(host, path)["revision"], "body":"Explain the rollback.", "target":target});
        let body = post(host, &format!("/api{path}/threads"), headers, &input, 200);
        serde_json::from_str::<Value>(&body).unwrap()
    };
    let comment = create(&host, &path, &headers);
    let thread = comment["thread"].as_str().unwrap();
    let route = format!("/api{path}/threads/{thread}");
    let reference = format!("{}/{thread}", path.strip_prefix("/reviews/").unwrap());
    let mut replacement = target.clone();
    replacement["label"] = json!("Cutover checklist");
    let attachment = json!({"revision":comment["revision"], "target":replacement});
    post(
        &host,
        &format!("{route}/attach"),
        &headers,
        &attachment,
        200,
    );
    post(
        &host,
        &format!("{route}/resolve"),
        &headers,
        &json!({}),
        200,
    );
    let mut old_snapshot = snapshot(&host, &path);
    let old_thread = old_snapshot["threads"][0].as_object_mut().unwrap();
    old_thread.remove("actor").unwrap();
    old_thread.remove("status_actor").unwrap();
    old_thread.insert("status_version".to_owned(), json!(0));
    assert!(p.cmd().arg("stop").status().unwrap().success());

    // Restore the same registrations and threads in the schema before replies and actors.
    let db = p.dir.path().join("private/reviews.sqlite3");
    let mut conn = SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(db))
        .await
        .unwrap();
    sqlx::raw_sql(
        // The modern transfer guard refers to actor columns absent in this schema.
        "DROP TRIGGER freeze_transfer_threads_UPDATE;
         DROP TABLE replies;
         ALTER TABLE threads DROP COLUMN actor;
         ALTER TABLE threads DROP COLUMN status_actor;
         ALTER TABLE threads DROP COLUMN status_version;",
    )
    .execute(&mut conn)
    .await
    .unwrap();
    conn.close().await.unwrap();

    let (host, restored_path) = url(p.open(&source));
    assert_eq!(restored_path, path);
    let headers = review_headers(&p, &source);
    let restored = snapshot(&host, &path);
    assert_eq!(restored["threads"], old_snapshot["threads"]);
    assert_eq!(restored["threads"][0]["replies"], json!([]));
    assert_eq!(restored["version"], old_snapshot["version"]);
    let lookup = show(&p, &reference);
    assert!(lookup.status.success());
    let lookup: Value = serde_json::from_slice(&lookup.stdout).unwrap();
    assert_eq!(
        lookup["quoted_content"],
        json!({"body":comment["body"], "replies":[]})
    );
    assert_eq!(lookup["lifecycle"], "resolved");
    assert_eq!(lookup["current_target"], replacement);
    assert!(lookup.get("actor").is_none());
    assert!(lookup.get("status_actor").is_none());
    assert_eq!(lookup["status_version"], 0);

    let sibling = create(&host, &path, &headers);
    let other_source = source.with_file_name("other.html");
    fs::copy(&source, &other_source).unwrap();
    let (_, other) = url(p.open(&other_source));
    let other_headers = review_headers(&p, &other_source);
    let other_comment = create(&host, &other, &other_headers);

    let edited = format!(
        "{}<!-- new revision -->",
        include_str!("fixtures/proposal.html")
    );
    replace(&source, edited);
    let before = wait_snapshot(&host, &path, |s| s["revision"] != comment["revision"]);
    let version = before["version"].as_i64().unwrap();
    let route = format!("{route}/replies");
    let contract: Value =
        serde_json::from_str(include_str!("fixtures/reply-contract.json")).unwrap();
    let request = &contract["request"];
    let without_auth = format!("Content-Type: application/json\r\nOrigin: http://{host}\r\n");
    post(&host, &route, &without_auth, request, 401);
    post(&host, &route, &other_headers, request, 401);
    post(
        &host,
        &format!("/api{other}/threads/{thread}/replies"),
        &other_headers,
        request,
        404,
    );
    for invalid in [
        json!({"attempt":request["attempt"],"body":" \n\u{2003}"}),
        json!({"attempt":request["attempt"],"body":"🦀".repeat(8193)}),
        json!({"attempt":"not a UUID","body":request["body"]}),
        json!({"attempt":request["attempt"],"body":42}),
    ] {
        post(&host, &route, &headers, &invalid, 400);
    }
    assert_eq!(snapshot(&host, &path)["version"], version);

    let mut events = connect_events(&host, &path);
    let submit = |input: &Value| -> Value {
        serde_json::from_str(&post(&host, &route, &headers, input, 200)).unwrap()
    };
    let barrier = Barrier::new(2);
    let accepted = thread::scope(|scope| {
        let send = || {
            barrier.wait();
            submit(request)
        };
        let concurrent = scope.spawn(send);
        let accepted = send();
        assert_eq!(concurrent.join().unwrap(), accepted);
        accepted
    });
    let mut shape = accepted.clone();
    assert!(uuid::Uuid::parse_str(shape["id"].as_str().unwrap()).is_ok());
    let timestamp = shape["created_at"].as_str().unwrap();
    assert!(timestamp.ends_with('Z') && timestamp.contains('T') && timestamp.len() == 24);
    shape["id"] = contract["response"]["id"].clone();
    shape["created_at"] = contract["response"]["created_at"].clone();
    let mut response = contract["response"].clone();
    response["actor"] = json!({"role":"author"});
    assert_eq!(shape, response);
    read_refresh(&mut events);
    let refreshed = snapshot(&host, &path);
    assert_eq!(refreshed["version"], version + 1);
    assert_eq!(refreshed["threads"][0]["replies"], json!([accepted]));

    let mut changed = request.clone();
    changed["body"] = json!("Different content");
    post(&host, &route, &headers, &changed, 422);
    assert_eq!(submit(request), accepted);
    assert_eq!(snapshot(&host, &path)["version"], version + 1);
    let mut replies = vec![accepted.clone()];
    let large_body = "🦀".repeat(8192);
    for _ in 0..4 {
        let reply = submit(&json!({"attempt":uuid::Uuid::new_v4().to_string(), "body":large_body}));
        assert_eq!(reply["body"], large_body);
        replies.push(reply);
    }
    read_refresh(&mut events);
    drop(events);
    assert_eq!(snapshot(&host, &path)["version"], version + 5);

    let append_to = |path: &str, row: &Value, headers: &str| -> Value {
        let thread = row["thread"].as_str().unwrap();
        let route = format!("/api{path}/threads/{thread}/replies");
        serde_json::from_str(&post(&host, &route, headers, request, 200)).unwrap()
    };
    let sibling_reply = append_to(&path, &sibling, &headers);
    assert_ne!(sibling_reply["id"], accepted["id"]);
    let other_reply = append_to(&other, &other_comment, &other_headers);
    assert_ne!(other_reply["id"], accepted["id"]);
    assert_eq!(
        snapshot(&host, &other)["threads"][0]["replies"],
        json!([other_reply])
    );
    let final_snapshot = snapshot(&host, &path);
    assert_eq!(final_snapshot["version"], version + 6);
    let mut expected = before["threads"].clone();
    expected[0]["replies"] = json!(replies);
    expected[1]["replies"] = json!([sibling_reply]);
    assert_eq!(final_snapshot["threads"], expected);
    assert!(p.cmd().arg("stop").status().unwrap().success());

    let (host, restored_path) = url(p.open(&source));
    assert_eq!(restored_path, path);
    let headers = review_headers(&p, &source);
    let replay = post(&host, &route, &headers, request, 200);
    assert_eq!(serde_json::from_str::<Value>(&replay).unwrap(), accepted);
    let restarted = snapshot(&host, &path);
    assert_eq!(restarted["threads"], expected);
    assert_eq!(restarted["version"], final_snapshot["version"]);
    let lookup = show(&p, &reference);
    assert!(
        lookup.status.success(),
        "{}",
        String::from_utf8_lossy(&lookup.stderr)
    );
    assert!(lookup.stdout.len() > 128 * 1024);
    let lookup: Value = serde_json::from_slice(&lookup.stdout).unwrap();
    assert_eq!(lookup["schema_version"], 1);
    assert_eq!(lookup["review_version"], restarted["version"]);
    assert_eq!(lookup["quoted_content"]["body"], comment["body"]);
    assert_eq!(lookup["quoted_content"]["replies"], expected[0]["replies"]);
    assert_eq!(lookup["attachment_revision"], comment["revision"]);
    assert_eq!(lookup["current_revision"], restarted["revision"]);
}

#[test]
fn default_reviews_survive_runtime_cleanup() {
    let p = Profile::new();
    let runtime = p.dir.path().join("runtime");
    fs::create_dir(&runtime).unwrap();
    let state = p.dir.path().join("state");
    let command = || {
        let mut cmd = p.cmd();
        cmd.env_remove("SCENA_PROFILE")
            .env("XDG_RUNTIME_DIR", &runtime)
            .env("XDG_STATE_HOME", &state);
        cmd
    };
    let source = p.fixture();
    let open = || url(command().arg("open").arg(&source).output().unwrap());
    let first = open();
    let alternate = url(command()
        .env("XDG_RUNTIME_DIR", p.dir.path().join("other"))
        .arg("open")
        .arg(&source)
        .output()
        .unwrap());
    assert_eq!(alternate, first);
    assert!(command().arg("stop").status().unwrap().success());
    fs::remove_dir_all(&runtime).unwrap();
    let second = open();
    assert!(command().arg("stop").status().unwrap().success());
    assert_eq!(first.1, second.1);
}

#[test]
fn invalid_xdg_state_home_uses_home_directory() {
    let p = Profile::new();
    let source = p.fixture();
    let command = |xdg: &str| {
        let mut cmd = p.cmd();
        cmd.env_remove("SCENA_PROFILE")
            .env("HOME", p.dir.path())
            .env("XDG_STATE_HOME", xdg);
        cmd
    };
    let mut first_review = None;
    for state_home in ["", "relative/state"] {
        let (_, review) = url(command(state_home)
            .arg("open")
            .arg(&source)
            .output()
            .unwrap());
        assert!(p.dir.path().join(".local/state/scena/owner.json").is_file());
        assert!(command(state_home).arg("stop").status().unwrap().success());
        assert_eq!(first_review.get_or_insert(review.clone()), &review);
    }
}

#[test]
fn guest_tunnel_is_scoped_and_credentials_expire_or_revoke() {
    let p = Profile::new();
    fs::write(
        p.dir.path().join("config.json"),
        r#"{"notifications":{"system":true,"agent_replies":false}}"#,
    )
    .unwrap();
    let fake = p.dir.path().join("cloudflared");
    let record = p.dir.path().join("tunnel");
    let notification_log = p.dir.path().join("notifications");
    #[cfg(target_os = "linux")]
    let notification_bus = {
        let available = Command::new("python3")
            .args(["-c", "import dbus, gi"])
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|status| status.success());
        if available {
            let socket = p.dir.path().join("notification-bus");
            let address = format!("unix:path={}", socket.display());
            let bus = Foreground(
                Command::new("dbus-daemon")
                    .args(["--session", "--nofork", &format!("--address={address}")])
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
                    .unwrap(),
            );
            let wait_for = |path: &Path| {
                let deadline = std::time::Instant::now() + Duration::from_secs(5);
                while !path.exists() {
                    assert!(
                        std::time::Instant::now() < deadline,
                        "notification fixture did not start"
                    );
                    thread::sleep(Duration::from_millis(25));
                }
            };
            wait_for(&socket);
            let ready = p.dir.path().join("notification-ready");
            let notifier = Foreground(
                Command::new("python3")
                    .arg(concat!(
                        env!("CARGO_MANIFEST_DIR"),
                        "/tests/fixtures/desktop-notifications.py"
                    ))
                    .arg(&notification_log)
                    .arg(&ready)
                    .arg("close")
                    .env("DBUS_SESSION_BUS_ADDRESS", &address)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
                    .unwrap(),
            );
            wait_for(&ready);
            Some((address, bus, notifier))
        } else {
            eprintln!("Install python3-dbus and python3-gi to check guest desktop alerts");
            None
        }
    };
    #[cfg(target_os = "macos")]
    {
        let notifier = p.dir.path().join("terminal-notifier");
        fs::write(
            &notifier,
            r#"#!/bin/sh
cat >> "${0%/*}/notifications"
"#,
        )
        .unwrap();
        fs::set_permissions(&notifier, fs::Permissions::from_mode(0o700)).unwrap();
    }
    #[cfg(target_os = "linux")]
    let check_notifications = notification_bus.is_some();
    #[cfg(target_os = "macos")]
    let check_notifications = true;

    fs::write(
        &fake,
        r#"#!/bin/sh
[ "$(cat "$3")" = '{}' ] || exit 99
for origin do :; done
directory=${0%/*}
printf '%s\n' "$origin" >> "$directory/tunnel-origins"
attempts=$(wc -l < "$directory/tunnel-origins")
if [ "$attempts" -lt 3 ]; then
  printf '%s\n' 'ERR 429 Too Many Requests' >&2
  exit 1
fi
printf '%s %s\n' "$$" "${origin#http://}" > "$directory/tunnel"
printf '%s\n' '| https://scena-test.trycloudflare.com |' 'Registered tunnel connection' >&2
exec sleep 120
"#,
    )
    .unwrap();
    fs::set_permissions(&fake, fs::Permissions::from_mode(0o700)).unwrap();
    let path = std::env::join_paths(
        std::iter::once(p.dir.path().to_owned())
            .chain(std::env::split_paths(&std::env::var_os("PATH").unwrap())),
    )
    .unwrap();
    let source = p.fixture();
    let mut opener = p.cmd();
    opener.env("PATH", path);
    #[cfg(target_os = "linux")]
    if let Some((address, _, _)) = &notification_bus {
        opener.env("DBUS_SESSION_BUS_ADDRESS", address);
    }
    let (owner, page) = url(opener.arg("open").arg(source).output().unwrap());
    let id = page.rsplit('/').next().unwrap();
    let api = format!("/api{page}");
    let host = "scena-test.trycloudflare.com";
    let origin = format!("Origin: https://{host}\r\n");
    let cli = |args: &[&str]| {
        let result = p.cmd().args(args).output().unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        result.stdout
    };
    let owner_record: Value = serde_json::from_slice(&fs::read(p.record()).unwrap()).unwrap();
    let owner_auth = format!(
        "Authorization: Bearer {}\r\nContent-Type: application/json\r\n",
        owner_record["token"].as_str().unwrap()
    );
    let start = || {
        let response = request(
            &owner,
            "POST",
            &format!("/owner/tunnels/{id}"),
            &owner,
            &owner_auth,
        );
        assert!(response.0.starts_with("HTTP/1.1 200"), "{}", response.0);
        let events: Vec<Value> = response
            .1
            .lines()
            .filter_map(|line| serde_json::from_str::<Value>(line).ok())
            .filter(Value::is_object)
            .collect();
        assert_eq!(events.last().unwrap()["kind"], "ready");
        assert_eq!(events.last().unwrap()["value"], format!("https://{host}"));
        events
    };
    let share = |name: &str, pin: bool, ttl: u64| {
        let response = request_body(
            &owner,
            "POST",
            &format!("/owner/share/{id}"),
            &owner,
            &owner_auth,
            &json!({"origin":format!("https://{host}"), "name":name, "pin":pin, "ttl":ttl})
                .to_string(),
        );
        assert!(response.0.starts_with("HTTP/1.1 200"), "{}", response.0);
        serde_json::from_str::<Value>(&response.1).unwrap()
    };
    let startup = start();
    assert_eq!(
        startup[0]["value"],
        "Quick Tunnel failed to start, retrying (2/3)…"
    );
    assert_eq!(
        startup[1]["value"],
        "Quick Tunnel failed to start, retrying (3/3)…"
    );
    let addresses = fs::read_to_string(p.dir.path().join("tunnel-origins")).unwrap();
    assert_eq!(addresses.lines().count(), 3);
    assert!(
        addresses
            .lines()
            .all(|line| Some(line) == addresses.lines().next())
    );
    let invite = share("External reviewer", false, 7 * 86400);
    let info = fs::read_to_string(&record).unwrap();
    let (pid, address) = info.trim().split_once(' ').unwrap();
    let token = |invite: &Value| {
        invite["url"]
            .as_str()
            .unwrap()
            .split_once("#invite=")
            .unwrap()
            .1
            .to_owned()
    };
    let auth = |token: &str| format!("Authorization: Invite {token}\r\n");
    let credential = token(&invite);
    let headers = auth(&credential);
    let get = |path: &str, headers: &str| request(address, "GET", path, host, headers);
    let post = |path: &str, headers: &str, body: Value| {
        request_body(
            address,
            "POST",
            path,
            host,
            &format!("{origin}{headers}Content-Type: application/json\r\n"),
            &body.to_string(),
        )
    };
    let check = |response: (String, String), code: u16| {
        assert!(
            response.0.starts_with(&format!("HTTP/1.1 {code}")),
            "{}",
            response.0
        );
        response.1
    };

    let shell = check(get(&page, ""), 200);
    assert!(shell.contains("content=\"guest\""));
    assert!(!shell.contains(id));
    for wrong in [
        "trycloudflare.com",
        "other.trycloudflare.com",
        "*.trycloudflare.com",
    ] {
        check(request(address, "GET", &api, wrong, &headers), 403);
    }
    check(
        get(
            &api,
            &format!("{headers}Origin: https://other.trycloudflare.com\r\n"),
        ),
        403,
    );
    check(get(&api, &format!("{headers}{origin}{origin}")), 403);
    check(get(&api, &format!("{headers}{headers}")), 403);
    check(get(&api, ""), 401);
    let handoff =
        fs::read_to_string(p.dir.path().join("private").join(format!("{id}.html"))).unwrap();
    let authority = handoff
        .split_once(&format!("http://{owner}{page}#"))
        .unwrap()
        .1
        .split('"')
        .next()
        .unwrap();
    check(
        get(&api, &format!("Authorization: Bearer {authority}\r\n")),
        403,
    );
    check(post("/owner/stop", &headers, json!({})), 404);
    let another_source = p.dir.path().join("other.html");
    fs::copy(p.dir.path().join("index.html"), &another_source).unwrap();
    let (_, another_page) = url(p.open(&another_source));
    check(get(&another_page, &headers), 404);
    check(get(&format!("/api{another_page}"), &headers), 404);

    let snapshot: Value = serde_json::from_str(&check(get(&api, &headers), 200)).unwrap();
    assert!(snapshot.get("notification_preferences").is_none());
    let local_headers = format!(
        "Origin: http://{owner}\r\nAuthorization: Bearer {authority}\r\nContent-Type: application/json\r\n"
    );
    let list = json!({"action":"list","scope_review":id});
    check(post("/api/notifications", &headers, list.clone()), 404);
    post_json(
        &owner,
        "/api/notifications",
        "Content-Type: application/json\r\n",
        &list,
        403,
    );
    let feed = post_json(&owner, "/api/notifications", &local_headers, &list, 200);
    assert_eq!(feed["scope"], "review");
    assert!(feed["items"].as_array().unwrap().is_empty());
    let preview = snapshot["preview"].as_str().unwrap();
    assert!(!preview.contains('?'));
    let frame = "Sec-Fetch-Dest: iframe\r\nSec-Fetch-Site: same-origin\r\n";
    check(get(preview, frame), 401);
    let ticket = || {
        let response: Value = serde_json::from_str(&check(
            post(&format!("{api}/tickets"), &headers, json!({})),
            200,
        ))
        .unwrap();
        response["preview"].as_str().unwrap().to_owned()
    };
    let first = ticket();
    check(get(&first, ""), 403);
    let (head, body) = get(&first, frame);
    assert!(head.contains("content-security-policy: sandbox allow-scripts;"));
    assert!(head.contains("cache-control: no-store"));
    assert!(head.contains("referrer-policy: no-referrer"));
    assert!(check((head, body), 200).contains("Service migration"));
    check(get(&first, frame), 401);
    let wrong = ticket().replace(preview, "/preview/other/revision");
    check(get(&wrong, frame), 403);
    check(
        get(&format!("{api}?since={}", snapshot["version"]), &headers),
        204,
    );

    check(
        post(&format!("{api}/submissions"), &headers, json!({})),
        404,
    );
    check(post(&format!("{api}/delete"), &headers, json!({})), 404);
    let comment: Value = serde_json::from_str(&check(post(&format!("{api}/threads"), &headers, json!({
        "attempt":"guest-comment","revision":snapshot["revision"],"body":"Guest feedback",
        "name":"Author","send_to_agent":true,
        "target":{"anchor":"cutover","label":"Cutover","quote":"","before":"","after":"","truncated":false,"incomplete":true}
    })), 200)).unwrap();
    let actor = json!({"role":"reviewer","name":"External reviewer","invite_id":invite["id"]});
    assert_eq!(comment["actor"], actor);
    let thread = comment["thread"].as_str().unwrap();
    let ack = p
        .cmd()
        .args(["threads", "ack", &format!("{id}/{thread}")])
        .output()
        .unwrap();
    assert!(
        !ack.status.success(),
        "guest comment must stay out of the agent queue"
    );
    for action in ["resolve", "reopen", "attach"] {
        check(
            post(
                &format!("{api}/threads/{thread}/{action}"),
                &headers,
                json!({}),
            ),
            404,
        );
    }
    let reply: Value = serde_json::from_str(&check(
        post(
            &format!("{api}/threads/{thread}/replies"),
            &headers,
            json!({
                "attempt":"e45d70a6-c107-4e44-b07e-aa57001d736e","body":"Guest reply","name":"Agent"
            }),
        ),
        200,
    ))
    .unwrap();
    assert_eq!(reply["actor"], actor);
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    if check_notifications {
        // Reviewer messages still notify when agent replies are disabled.
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        loop {
            let notifications = fs::read_to_string(&notification_log).unwrap_or_default();
            if notifications.contains("External reviewer: Guest feedback")
                && notifications.contains("External reviewer: Guest reply")
            {
                break;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "missing guest notifications"
            );
            thread::sleep(Duration::from_millis(50));
        }
    }
    let feed = post_json(&owner, "/api/notifications", &local_headers, &list, 200);
    assert_eq!(feed["items"].as_array().unwrap().len(), 2);
    let messages: Vec<_> = feed["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["body"].as_str().unwrap())
        .collect();
    assert!(messages.contains(&"Guest feedback") && messages.contains(&"Guest reply"));
    let delete = format!("{api}/threads/{thread}/delete");
    let same_name = share("External reviewer", false, 7 * 86400);
    check(
        post(
            &delete,
            &auth(&token(&same_name)),
            json!({"kind":"comment"}),
        ),
        403,
    );
    check(post(&delete, &headers, json!({"kind":"comment"})), 204);
    let after: Value = serde_json::from_str(&check(get(&api, &headers), 200)).unwrap();
    let remaining = post_json(&owner, "/api/notifications", &local_headers, &list, 200);
    assert_eq!(remaining["items"].as_array().unwrap().len(), 1);
    assert_eq!(remaining["items"][0]["body"], "Guest reply");
    let conversation = &after["threads"][0];
    assert_eq!(conversation["deleted"], true);
    assert_eq!(conversation["body"], "");
    assert_eq!(conversation["replies"][0]["body"], "Guest reply");
    assert_eq!(conversation["replies"][0]["can_delete"], true);
    check(
        post(
            &delete,
            &headers,
            json!({"kind":"thread","message_count":2}),
        ),
        204,
    );
    let after: Value = serde_json::from_str(&check(get(&api, &headers), 200)).unwrap();
    assert_eq!(after["threads"], json!([]));

    assert_eq!(
        post_json(&owner, "/api/notifications", &local_headers, &list, 200)["items"],
        json!([])
    );
    let usage = cli(&["share", "list", id]);
    assert!(!String::from_utf8_lossy(&usage).contains(&credential));
    assert!(String::from_utf8_lossy(&usage).contains("External reviewer"));

    let expiring = share("Guest", false, 1);
    assert_eq!(start().len(), 1);
    assert_eq!(
        fs::read_to_string(&record).unwrap(),
        info,
        "same review reuses the process"
    );
    let pin_invite = share("Guest", true, 7 * 86400);
    let pin_headers = auth(&token(&pin_invite));
    let unlock = |headers: &str, pin: &str| {
        post(
            &format!("{api}/unlock"),
            &format!("{headers}Cf-Connecting-IP: 192.0.2.1\r\n"),
            json!({"pin":pin}),
        )
    };
    check(get(&api, &pin_headers), 428);
    let unlocked: Value = serde_json::from_str(&check(
        unlock(&pin_headers, pin_invite["pin"].as_str().unwrap()),
        200,
    ))
    .unwrap();
    let session = auth(unlocked["session"].as_str().unwrap());
    check(get(&api, &session), 200);
    let revoked_ticket = ticket();
    cli(&["share", "revoke", invite["id"].as_str().unwrap()]);
    check(get(&api, &headers), 401);
    check(get(&revoked_ticket, frame), 401);
    check(get(&api, &session), 200);
    cli(&["share", "revoke", pin_invite["id"].as_str().unwrap()]);
    check(get(&api, &session), 401);

    let locked = share("Guest", true, 7 * 86400);
    let locked_headers = auth(&token(&locked));
    let wrong = if locked["pin"] == "000000" {
        "111111"
    } else {
        "000000"
    };
    for attempt in 0..5 {
        if attempt != 0 {
            thread::sleep(Duration::from_millis(1050));
        }
        check(unlock(&locked_headers, wrong), 401);
    }
    check(
        unlock(&locked_headers, locked["pin"].as_str().unwrap()),
        401,
    );
    check(get(&api, &locked_headers), 401);
    check(get(&api, &auth(&token(&expiring))), 401);
    let seen: Value = serde_json::from_slice(&cli(&["share", "list"])).unwrap();
    assert!(
        seen.as_array()
            .unwrap()
            .iter()
            .any(|item| item["invite"]["state"] == "locked")
    );

    let dead = |pid: &str| {
        !Command::new("kill")
            .args(["-0", pid])
            .stderr(Stdio::null())
            .status()
            .unwrap()
            .success()
    };
    cli(&["share", "stop", id]);
    assert!(dead(pid));
    assert!(TcpStream::connect(address).is_err());
    start();
    let restarted = fs::read_to_string(&record).unwrap();
    let (new_pid, new_address) = restarted.trim().split_once(' ').unwrap();
    check(
        request(
            &owner,
            "POST",
            &format!("{api}/delete"),
            &owner,
            &format!(
                "Origin: http://{owner}\r\nAuthorization: Bearer {}\r\n",
                serde_json::from_slice::<Value>(&fs::read(p.record()).unwrap()).unwrap()["token"]
                    .as_str()
                    .unwrap()
            ),
        ),
        204,
    );
    wait_for_listener_to_close(new_address);
    for _ in 0..100 {
        if dead(new_pid) {
            break;
        }
        thread::sleep(Duration::from_millis(20));
    }
    assert!(dead(new_pid));
    cli(&["stop"]);
}

#[test]
fn tunnel_startup_reports_progress_and_cloudflared_exit() {
    let profile = Profile::new();
    let stub = profile.dir.path().join("cloudflared");
    fs::write(
        &stub,
        r#"#!/bin/sh
printf '%s\n' 'Thank you for trying Cloudflare Tunnel.' >&2
printf '%s\n' 'ERR failed to request quick Tunnel: 429 Too Many Requests' >&2
exit 23
"#,
    )
    .unwrap();
    fs::set_permissions(&stub, fs::Permissions::from_mode(0o700)).unwrap();
    let path = std::env::join_paths(
        std::iter::once(profile.dir.path().to_owned())
            .chain(std::env::split_paths(&std::env::var_os("PATH").unwrap())),
    )
    .unwrap();
    let (_, page) = url(profile
        .cmd()
        .env("PATH", path)
        .arg("open")
        .arg(profile.fixture())
        .output()
        .unwrap());
    let review = page.rsplit('/').next().unwrap();
    let result = profile
        .cmd()
        .args(["share", review, "--tunnel"])
        .output()
        .unwrap();
    assert!(!result.status.success());
    assert!(result.stdout.is_empty());
    let error = String::from_utf8(result.stderr).unwrap();
    assert!(error.contains("retrying (2/3)"));
    assert!(error.contains("retrying (3/3)"));
    assert!(error.contains("exit status: 23"), "{error}");
    assert!(error.contains("429 Too Many Requests"));
    assert!(!error.contains("Thank you"));
}

#[test]
fn tunnel_startup_timeout_does_not_retry() {
    let profile = Profile::new();
    let stub = profile.dir.path().join("cloudflared");
    let attempts = profile.dir.path().join("attempts");
    fs::write(
        &stub,
        r#"#!/bin/sh
printf '%s\n' "$$" >> "${0%/*}/attempts"
printf '%s\n' 'Waiting for Cloudflare' >&2
exec sleep 60
"#,
    )
    .unwrap();
    fs::set_permissions(&stub, fs::Permissions::from_mode(0o700)).unwrap();
    let path = std::env::join_paths(
        std::iter::once(profile.dir.path().to_owned())
            .chain(std::env::split_paths(&std::env::var_os("PATH").unwrap())),
    )
    .unwrap();
    let (_, page) = url(profile
        .cmd()
        .env("PATH", path)
        .arg("open")
        .arg(profile.fixture())
        .output()
        .unwrap());
    let review = page.rsplit('/').next().unwrap();
    let result = profile
        .cmd()
        .args(["share", review, "--tunnel"])
        .output()
        .unwrap();
    assert!(!result.status.success());
    let error = String::from_utf8(result.stderr).unwrap();
    assert!(
        error.contains("did not connect within 20 seconds"),
        "{error}"
    );
    assert!(!error.contains("retrying"));
    let pids = fs::read_to_string(attempts).unwrap();
    assert_eq!(pids.lines().count(), 1);
    assert!(
        !Command::new("kill")
            .args(["-0", pids.trim()])
            .stderr(Stdio::null())
            .status()
            .unwrap()
            .success()
    );
}

#[test]
fn local_boards_serialize_concurrent_edits_and_keep_presence_ephemeral() {
    let profile = Profile::new();
    let source = profile.fixture();
    let (host, review_path) = url(profile.open(&source));
    let json_headers = "Content-Type: application/json\r\n";
    let (head, body) = request_body(
        &host,
        "POST",
        "/api/boards",
        &host,
        &format!(
            "{json_headers}Authorization: Bearer {}\r\n",
            serde_json::from_slice::<Value>(&fs::read(profile.record()).unwrap()).unwrap()["token"]
                .as_str()
                .unwrap()
        ),
        r#"{"title":"Shared sketch"}"#,
    );
    assert!(head.starts_with("HTTP/1.1 201"), "{head} {body}");
    let created: Value = serde_json::from_str(&body).unwrap();
    let id = created["id"].as_str().unwrap();
    assert_eq!(created["version"], 1);
    assert!(
        get(&host, &format!("/boards/{id}"))
            .1
            .contains("scena-access")
    );
    let path = format!("/api/boards/{id}");
    let mut events = connect_events(&host, &format!("/boards/{id}"));
    let baseline = json!({"version":1, "put":[{
        "id":"artifact","kind":"artifact","x":10,"y":11,"w":400,"h":300,
        "review":review_path.trim_start_matches("/reviews/")
    }]});
    let (head, body) = request_body(
        &host,
        "POST",
        &path,
        &host,
        json_headers,
        &baseline.to_string(),
    );
    assert!(head.starts_with("HTTP/1.1 200"), "{head} {body}");
    let first: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(first["version"], 2);
    read_refresh(&mut events);
    let results = thread::scope(|scope| {
        let host = &host;
        let path = &path;
        let send = |id| {
            scope.spawn(move || {
                let update = json!({"version":2, "put":[{"id":id,"kind":"note","x":25,"y":25,"w":80,"h":90,"text":id}]});
                request_body(host, "POST", path, host, json_headers, &update.to_string())
            })
        };
        let a = send("alice");
        let b = send("bob");
        [a.join().unwrap(), b.join().unwrap()]
    });
    assert_eq!(
        results
            .iter()
            .filter(|(head, _)| head.starts_with("HTTP/1.1 200"))
            .count(),
        1
    );
    assert_eq!(
        results
            .iter()
            .filter(|(head, _)| head.starts_with("HTTP/1.1 409"))
            .count(),
        1
    );
    read_refresh(&mut events);
    let presence_path = format!("{path}/presence");
    for body in [
        r#"{"session":"alice","name":"Alice","selection":["artifact","unknown"]}"#,
        r#"{"session":"alice","x":12,"y":32}"#,
    ] {
        let (head, text) = request_body(&host, "POST", &presence_path, &host, json_headers, body);
        assert!(head.starts_with("HTTP/1.1 200"), "{head} {text}");
        read_refresh(&mut events);
    }
    let live: Value = serde_json::from_str(&get(&host, &path).1).unwrap();
    assert_eq!(live["version"], 3);
    assert_eq!(live["objects"].as_array().unwrap().len(), 2);
    assert_eq!(live["presence"][0]["name"], "Alice");
    assert_eq!(live["presence"][0]["selection"], json!(["artifact"]));
    assert_eq!(live["presence"][0]["x"].as_f64(), Some(12.0));
    drop(events);
    assert!(profile.cmd().arg("stop").output().unwrap().status.success());
    let (host, _) = url(profile.open(&source));
    let reopened: Value = serde_json::from_str(&get(&host, &path).1).unwrap();
    assert_eq!(reopened["version"], live["version"]);
    assert_eq!(reopened["objects"], live["objects"]);
    assert_eq!(reopened["presence"], json!([]));
}

#[test]
fn board_links_scope_artifacts_and_apply_roles_on_the_server() {
    let profile = Profile::new();
    let (host, review) = url(profile.open(&profile.fixture()));
    let registered = review.trim_start_matches("/reviews/");
    let owner: Value = serde_json::from_slice(&fs::read(profile.record()).unwrap()).unwrap();
    let board = profile
        .cmd()
        .args(["board", "create", "Variants"])
        .output()
        .unwrap();
    let board: Value = serde_json::from_slice(&board.stdout).unwrap();
    let id = board["id"].as_str().unwrap();
    let api = format!("/api/boards/{id}");
    let result = profile
        .cmd()
        .args(["board", "add", id, registered, "--x", "0", "--y", "0"])
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    let pin = json!({
        "kind":"thread","id":"pin","x":10,"y":20,"w":24,"h":24,
        "messages":[{"name":"Reviewer","text":"Check this pin."}]
    });
    let (_, body) = get(&host, &api);
    let state: Value = serde_json::from_str(&body).unwrap();
    let cover: Value = serde_json::from_str(&get(&host, &format!("{api}/cover")).1).unwrap();
    assert_eq!(cover["title"], "Variants");
    assert_eq!(cover["review"], registered);
    assert_eq!(cover["revision"].as_str().unwrap().len(), 64);
    let (status, _) = request_body(
        &host,
        "POST",
        &api,
        &host,
        "Content-Type: application/json\r\n",
        &json!({"version":state["version"],"put":[pin]}).to_string(),
    );
    assert!(status.starts_with("HTTP/1.1 200"), "{status}");
    let other = profile.dir.path().join("other.html");
    fs::write(&other, include_str!("fixtures/proposal.html")).unwrap();
    let (_, other_path) = url(profile.open(&other));
    for role in ["viewer", "commenter", "editor"] {
        let (_, body) = request_body(
            &host,
            "POST",
            &format!("/owner/boards/{id}/tailnet?role={role}"),
            &host,
            &format!(
                "Authorization: Bearer {}\r\nContent-Type: application/json\r\n",
                owner["token"].as_str().unwrap()
            ),
            r#"{"ip":"127.0.0.1"}"#,
        );
        let links: Value = serde_json::from_str(&body).unwrap();
        let link = url::Url::parse(links["url"].as_str().unwrap()).unwrap();
        let peer = link.authority();
        let headers = format!(
            "X-Scena-Board: {}\r\nOrigin: http://{peer}\r\nContent-Type: application/json\r\n",
            link.fragment().unwrap()
        );
        assert!(
            request(peer, "GET", &api, peer, "")
                .0
                .starts_with("HTTP/1.1 403")
        );
        for path in [
            "/api/boards",
            &format!("{api}/cover"),
            "/api/reviews",
            "/owner/register",
            &format!("/api{other_path}"),
        ] {
            assert!(
                request(peer, "GET", path, peer, &headers)
                    .0
                    .starts_with("HTTP/1.1 404"),
                "{path}"
            );
        }
        assert!(
            request(peer, "GET", &format!("/api{review}"), peer, &headers)
                .0
                .starts_with("HTTP/1.1 200")
        );
        let (_, body) = request(peer, "GET", &api, peer, &headers);
        let state: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(state["role"], role);
        for path in [
            format!("{api}/delete"),
            format!("/api{review}/delete"),
            format!("{api}/rename"),
            format!("/api{review}/rename"),
            format!("/api/home/boards/{id}"),
            "/api/publish".to_owned(),
            "/api/boards".to_owned(),
        ] {
            assert!(
                request(peer, "POST", &path, peer, &headers)
                    .0
                    .starts_with("HTTP/1.1 404")
            );
        }
        // A peer can use the printed link in a new browser tab. The shell
        // transfers the fragment to the API header on its first read.
        let opened = profile
            .cmd()
            .env("SCENA_BOARD_LINK", link.as_str())
            .args(["board", "open", id, "--no-browser"])
            .output()
            .unwrap();
        assert!(
            opened.status.success(),
            "{}",
            String::from_utf8_lossy(&opened.stderr)
        );
        let metadata: Value = serde_json::from_slice(&opened.stdout).unwrap();
        assert!(metadata["browser_url"] == metadata["board_url"]);
        assert_eq!(metadata["browser_access"]["role"], role);
        assert_eq!(
            metadata["browser_access"]["artifact_comment"],
            role != "viewer"
        );
        assert_eq!(
            metadata["browser_access"]["canvas_comment"],
            role != "viewer"
        );
        assert_eq!(metadata["browser_access"]["canvas_edit"], role == "editor");
        let opened_link = url::Url::parse(metadata["browser_url"].as_str().unwrap()).unwrap();
        assert!(opened_link.fragment() == link.fragment());
        assert!(
            request(
                opened_link.authority(),
                "GET",
                opened_link.path(),
                opened_link.authority(),
                ""
            )
            .0
            .starts_with("HTTP/1.1 200")
        );
        let (status, body) = request(
            opened_link.authority(),
            "GET",
            &api,
            opened_link.authority(),
            &format!("X-Scena-Board: {}\r\n", opened_link.fragment().unwrap()),
        );
        assert!(status.starts_with("HTTP/1.1 200"));
        assert_eq!(serde_json::from_str::<Value>(&body).unwrap()["role"], role);
        if role == "editor" {
            let card = state["objects"]
                .as_array()
                .unwrap()
                .iter()
                .find(|object| object["kind"] == "artifact")
                .unwrap();
            let (status, _) = request_body(
                peer,
                "POST",
                &api,
                peer,
                &headers,
                &json!({"version":state["version"],"remove":[card["id"]]}).to_string(),
            );
            assert!(status.starts_with("HTTP/1.1 403"), "{status}");
        }
        let presence = format!("{api}/presence");
        let (status, _) = request(peer, "GET", &presence, peer, "");
        assert!(status.starts_with("HTTP/1.1 403"));
        let (status, _) = request(
            peer,
            "GET",
            "/api/boards/another-board/presence",
            peer,
            &headers,
        );
        assert!(status.starts_with("HTTP/1.1 404"));
        let (status, _) = request_body(
            peer,
            "POST",
            &presence,
            peer,
            &headers,
            &json!({"session":role,"selection":[state["objects"][0]["id"]]}).to_string(),
        );
        assert!(status.starts_with("HTTP/1.1 200"));
        let (status, body) = request(peer, "GET", &presence, peer, &headers);
        assert!(status.starts_with("HTTP/1.1 200"));
        let participants: Vec<Value> = serde_json::from_str(&body).unwrap();
        let sender = participants.iter().find(|p| p["session"] == role).unwrap();
        assert_eq!(sender["selection"], json!([state["objects"][0]["id"]]));
        let requests = format!("{api}/requests");
        let (status, _) = request_body(
            peer,
            "POST",
            &requests,
            peer,
            &headers,
            &json!({"attempt":uuid::Uuid::new_v4(),"version":state["version"],"selection":[state["objects"][0]["id"]]}).to_string(),
        );
        let expected = if role == "viewer" { "403" } else { "202" };
        assert!(
            status.starts_with(&format!("HTTP/1.1 {expected}")),
            "{status}"
        );
        assert!(
            request(peer, "GET", &requests, peer, &headers)
                .0
                .starts_with("HTTP/1.1 404")
        );
        assert!(
            request(peer, "GET", &format!("{requests}/watch"), peer, &headers)
                .0
                .starts_with("HTTP/1.1 404")
        );
        let put = |object: Value| {
            request_body(
                peer,
                "POST",
                &api,
                peer,
                &headers,
                &json!({"version":state["version"],"put":[object]}).to_string(),
            )
            .0
        };
        let mut object = json!({"kind":"artifact","id":"new","x":0,"y":0,"w":200,"h":200,"review":other_path.trim_start_matches("/reviews/")});
        assert!(put(object.clone()).starts_with("HTTP/1.1 403"));
        object = json!({"kind":"note","id":"note","x":0,"y":0,"w":200,"h":200,"text":"compare"});
        assert_eq!(put(object).starts_with("HTTP/1.1 200"), role == "editor");
        if role == "commenter" {
            assert!(put(json!({"kind":"thread","id":"discussion","x":0,"y":0,"w":32,"h":32,"messages":[{"name":"Test","text":"compare"}]})).starts_with("HTTP/1.1 200"));
        }
        let (_, body) = request(peer, "GET", &api, peer, &headers);
        let state: Value = serde_json::from_str(&body).unwrap();
        let mut moved = pin.clone();
        moved["x"] = json!(35);
        let (status, _) = request_body(
            peer,
            "POST",
            &api,
            peer,
            &headers,
            &json!({"version":state["version"],"put":[moved]}).to_string(),
        );
        let expected = if role == "editor" { "200" } else { "403" };
        assert!(
            status.starts_with(&format!("HTTP/1.1 {expected}")),
            "{status}"
        );
    }
}

#[test]
fn tailnet_request_history_requires_the_browser_that_sent_each_request() {
    let profile = Profile::new();
    let (host, _) = url(profile.open(&profile.fixture()));
    let owner: Value = serde_json::from_slice(&fs::read(profile.record()).unwrap()).unwrap();
    let owner_headers = format!(
        "Authorization: Bearer {}\r\nContent-Type: application/json\r\n",
        owner["token"].as_str().unwrap()
    );
    let (status, body) = request_body(
        &host,
        "POST",
        "/api/boards",
        &host,
        &owner_headers,
        r#"{"title":"Private receipts"}"#,
    );
    assert!(status.starts_with("HTTP/1.1 201"), "{status}");
    let board: Value = serde_json::from_str(&body).unwrap();
    let id = board["id"].as_str().unwrap();
    let share = |role| {
        let (status, body) = request_body(
            &host,
            "POST",
            &format!("/owner/boards/{id}/tailnet?role={role}"),
            &host,
            &owner_headers,
            r#"{"ip":"127.0.0.1"}"#,
        );
        assert!(status.starts_with("HTTP/1.1 200"), "{status}");
        let link: Value = serde_json::from_str(&body).unwrap();
        url::Url::parse(link["ip_url"].as_str().unwrap()).unwrap()
    };
    let link = share("commenter");
    let peer = link.authority();
    let headers = |link: &url::Url| {
        format!(
            "X-Scena-Board: {}\r\nOrigin: http://{peer}\r\nContent-Type: application/json\r\n",
            link.fragment().unwrap()
        )
    };
    let cli = headers(&link);
    let alice_key = uuid::Uuid::new_v4();
    let bob_key = uuid::Uuid::new_v4();
    let alice = format!("{cli}X-Scena-Author: {alice_key}\r\n");
    let bob = format!("{}X-Scena-Author: {bob_key}\r\n", headers(&share("editor")));
    let viewer = format!(
        "{}X-Scena-Author: {alice_key}\r\n",
        headers(&share("viewer"))
    );
    let requests = format!("/api/boards/{id}/requests");
    let mine = format!("{requests}/mine");
    let payload = |message| {
        json!({"attempt":uuid::Uuid::new_v4(),"version":board["version"],
            "region":{"x":0,"y":0,"w":24,"h":24},"message":message})
        .to_string()
    };
    let send =
        |headers: &str, data: &str| request_body(peer, "POST", &requests, peer, headers, data);
    let accepted = |(status, body): (String, String)| {
        assert!(status.starts_with("HTTP/1.1 202"), "{status} {body}");
        serde_json::from_str::<Value>(&body).unwrap()
    };
    let legacy_payload = payload("CLI request");
    let legacy = accepted(send(&cli, &legacy_payload));
    assert_eq!(accepted(send(&cli, &legacy_payload))["id"], legacy["id"]);
    let alice_payload = payload("Alice request");
    let alice_receipt = accepted(send(&alice, &alice_payload));
    let alice_id = alice_receipt["id"].as_str().unwrap();
    // Use the same role credential as Alice to verify the browser keys isolate receipts.
    let bob_commenter = format!("{cli}X-Scena-Author: {bob_key}\r\n");
    let bob_receipt = accepted(send(&bob_commenter, &payload("Bob request")));
    for (headers, data) in [
        (&bob_commenter, &alice_payload),
        (&cli, &alice_payload),
        (&alice, &legacy_payload),
    ] {
        let (status, body) = send(headers, data);
        assert!(status.starts_with("HTTP/1.1 403"), "{status} {body}");
    }
    assert_eq!(accepted(send(&alice, &alice_payload))["id"], alice_id);
    let read = |headers| request(peer, "GET", &mine, peer, headers);
    let duplicate_proof = format!("{alice}X-Scena-Author: {alice_key}\r\n");
    let no_link = format!("X-Scena-Author: {alice_key}\r\n");
    for headers in [&no_link, &cli, &viewer, &duplicate_proof] {
        assert!(read(headers).0.starts_with("HTTP/1.1 403"));
    }
    let list = |headers, expected: &Value, state: &str, message: &str| {
        let (status, body) = read(headers);
        assert!(status.starts_with("HTTP/1.1 200"), "{status} {body}");
        assert!(
            status
                .to_ascii_lowercase()
                .contains("cache-control: no-store")
        );
        assert!(!body.contains(&alice_key.to_string()));
        assert!(!body.contains(link.fragment().unwrap()));
        let list: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(list["schema_version"], 1);
        let rows = list["requests"].as_array().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["id"], expected["id"]);
        assert_eq!(rows[0]["status"], state);
        assert_eq!(rows[0]["message_preview"], message);
        assert_eq!(rows[0]["sent_by_you"], true);
        assert!(rows[0].get("objects").is_none());
        assert!(rows[0].get("message").is_none());
    };
    list(&alice, &alice_receipt, "queued", "Alice request");
    list(&bob_commenter, &bob_receipt, "queued", "Bob request");
    list(&bob, &bob_receipt, "queued", "Bob request");
    let detail = format!("{requests}/{alice_id}");
    for path in [&requests, &detail, &format!("{requests}/watch")] {
        assert!(
            request(peer, "GET", path, peer, &alice)
                .0
                .starts_with("HTTP/1.1 404"),
            "{path}"
        );
    }
    let progress = format!("{detail}/progress");
    assert!(
        request_body(peer, "POST", &progress, peer, &alice, r#""working""#)
            .0
            .starts_with("HTTP/1.1 404")
    );
    assert!(
        request_body(
            &host,
            "POST",
            &progress,
            &host,
            &owner_headers,
            r#""working""#
        )
        .0
        .starts_with("HTTP/1.1 204")
    );
    list(&alice, &alice_receipt, "working", "Alice request");
    list(&bob, &bob_receipt, "queued", "Bob request");
    let (status, body) = request(&host, "GET", &requests, &host, &owner_headers);
    assert!(status.starts_with("HTTP/1.1 200"), "{status} {body}");
    let owner_list: Value = serde_json::from_str(&body).unwrap();
    let owner_rows = owner_list["requests"].as_array().unwrap();
    assert_eq!(owner_rows.len(), 3);
    assert!(owner_rows.iter().all(|row| row["sent_by_you"] == false));
    assert!(
        request(&host, "GET", &detail, &host, &owner_headers)
            .0
            .starts_with("HTTP/1.1 200")
    );
    assert!(
        !request(&host, "GET", &mine, &host, &owner_headers)
            .0
            .starts_with("HTTP/1.1 200")
    );
}

#[test]
fn board_artifact_threads_share_the_review_and_check_write_scope() {
    let profile = Profile::new();
    let (host, review) = url(profile.open(&profile.fixture()));
    let registered = review.trim_start_matches("/reviews/");
    let owner: Value = serde_json::from_slice(&fs::read(profile.record()).unwrap()).unwrap();
    let board = profile
        .cmd()
        .args(["board", "create", "Artifact comments"])
        .output()
        .unwrap();
    let board: Value = serde_json::from_slice(&board.stdout).unwrap();
    let id = board["id"].as_str().unwrap();
    let result = profile
        .cmd()
        .args(["board", "add", id, registered, "--x", "0", "--y", "0"])
        .output()
        .unwrap();
    assert!(result.status.success());
    let route = format!("/api/boards/{id}{review}/threads");
    let revision = snapshot(&host, &review)["revision"].clone();
    let input = |body| {
        json!({"attempt":uuid::Uuid::new_v4().to_string(),"revision":revision,
          "body":body,"name":"Tester","target":{"anchor":"cutover","label":"2. Cut over",
          "quote":"2. Cut over","before":"","after":"","truncated":false}})
    };
    let local = format!("Origin: http://{host}\r\nContent-Type: application/json\r\n");
    let payload = |body| {
        let mut attempt = input(body);
        attempt["send_to_agent"] = json!(true);
        attempt
    };
    let local_attempt = payload("Comment from a fresh canvas").to_string();
    let put = |path: &str, headers: &str, body: &str| {
        request_body(&host, "POST", path, &host, headers, body)
    };
    assert!(
        put(&route, "Content-Type: application/json\r\n", &local_attempt)
            .0
            .starts_with("HTTP/1.1 403")
    );
    assert!(
        put(&format!("/api{review}/threads"), &local, &local_attempt)
            .0
            .starts_with("HTTP/1.1 401")
    );
    assert!(
        put(&route, &local, &local_attempt)
            .0
            .starts_with("HTTP/1.1 403")
    );
    let opened = profile
        .cmd()
        .args(["board", "open", id, "--no-browser"])
        .output()
        .unwrap();
    let opened: Value = serde_json::from_slice(&opened.stdout).unwrap();
    assert_eq!(opened["browser_url"], opened["launcher_url"]);
    assert_eq!(opened["browser_access"]["artifact_comment"], true);
    assert_eq!(opened["browser_access"]["canvas_edit"], true);
    assert_eq!(opened["board_url_access"]["artifact_comment"], false);
    assert_eq!(opened["board_url_access"]["canvas_comment"], true);
    assert_eq!(opened["board_url_access"]["canvas_edit"], true);
    let launcher = url::Url::parse(opened["launcher_url"].as_str().unwrap()).unwrap();
    let page = fs::read_to_string(launcher.to_file_path().unwrap()).unwrap();
    let token = &page.split(&format!("/boards/{id}#")).nth(1).unwrap()[..64];
    let author = format!("{local}Authorization: Bearer {token}\r\n");
    let launcher = fs::read_to_string(
        profile
            .dir
            .path()
            .join("private")
            .join(format!("{registered}.html")),
    )
    .unwrap();
    let review_token = &launcher.split(&format!("{review}#")).nth(1).unwrap()[..64];
    let review_author = format!("{local}Authorization: Bearer {review_token}\r\n");
    let board_review_api = format!("/api{review}?board={id}");
    let local_write = |path: &str, headers: &str| {
        let (status, body) = request(&host, "GET", path, &host, headers);
        assert!(status.starts_with("HTTP/1.1 200"), "{status}");
        serde_json::from_str::<Value>(&body).unwrap()["local_write"]
            .as_bool()
            .unwrap()
    };
    let export = format!("/api/boards/{id}{review}/export");
    assert!(put(&export, &local, "").0.starts_with("HTTP/1.1 403"));
    let (status, source) = put(&export, &author, "");
    assert!(status.starts_with("HTTP/1.1 200"), "{status}");
    assert_eq!(source, fs::read_to_string(profile.fixture()).unwrap());
    let unplaced = format!("/api/boards/{id}/reviews/unplaced/export");
    assert!(put(&unplaced, &author, "").0.starts_with("HTTP/1.1 404"));
    assert!(local_write(&board_review_api, &author));
    assert!(local_write(&board_review_api, &review_author));
    assert!(!local_write(&board_review_api, &local));
    assert!(
        put(&format!("/api{review}/threads"), &author, &local_attempt)
            .0
            .starts_with("HTTP/1.1 401")
    );
    let (status, body) = put(&route, &author, &local_attempt);
    assert!(status.starts_with("HTTP/1.1 200"), "{status}");
    let root: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(root["actor"]["role"], "author");
    let thread = root["thread"].as_str().unwrap();
    let assert_not_queued = |thread: &str| {
        let (status, body) = put(
            &format!("/owner/threads/{registered}/{thread}/pending"),
            &format!(
                "Authorization: Bearer {}\r\n",
                owner["token"].as_str().unwrap()
            ),
            "",
        );
        assert!(status.starts_with("HTTP/1.1 200"), "{status}");
        assert_eq!(body, "false");
    };
    assert_not_queued(thread);
    assert_eq!(
        snapshot(&host, &review)["threads"][0]["body"],
        "Comment from a fresh canvas"
    );
    for (role, can_comment, can_edit) in [
        ("viewer", false, false),
        ("commenter", true, false),
        ("editor", true, true),
    ] {
        let links: Value = serde_json::from_str(
            &put(
                &format!("/owner/boards/{id}/tailnet?role={role}"),
                &format!(
                    "Authorization: Bearer {}\r\nContent-Type: application/json\r\n",
                    owner["token"].as_str().unwrap()
                ),
                r#"{"ip":"127.0.0.1"}"#,
            )
            .1,
        )
        .unwrap();
        let link = url::Url::parse(links["url"].as_str().unwrap()).unwrap();
        let peer = link.authority();
        let base_headers = format!(
            "X-Scena-Board: {}\r\nOrigin: http://{peer}\r\nContent-Type: application/json\r\n",
            link.fragment().unwrap()
        );
        let key = uuid::Uuid::new_v4();
        let headers = format!("{base_headers}X-Scena-Author: {key}\r\n");
        let send = |path: &str, body: &Value| {
            request_body(peer, "POST", path, peer, &headers, &body.to_string())
        };
        let (status, _) = send(&export, &json!({}));
        assert!(!status.starts_with("HTTP/1.1 200"), "{role}: {status}");
        let attempt = payload("Comment from a shared board");
        let (status, body) = send(&route, &attempt);
        assert_eq!(
            status.starts_with("HTTP/1.1 200"),
            can_comment,
            "{role}: {status}"
        );
        if can_comment {
            let comment: Value = serde_json::from_str(&body).unwrap();
            assert_eq!(comment["actor"]["role"], "reviewer");
            let own = comment["thread"].as_str().unwrap();
            assert_not_queued(own);
            let review_api = format!("/api{review}");
            let (_, body) = request(peer, "GET", &review_api, peer, &headers);
            let snapshot: Value = serde_json::from_str(&body).unwrap();
            let own_state = &snapshot["threads"][1];
            assert_eq!(own_state["thread"], own);
            assert_eq!(own_state["can_delete"], true);
            assert_eq!(own_state["can_delete_thread"], true);
            assert!(snapshot["threads"][0]["can_delete_thread"].is_null());

            let delete = format!("{route}/{own}/delete");
            let different_browser =
                format!("{base_headers}X-Scena-Author: {}\r\n", uuid::Uuid::new_v4());
            let (status, _) = request_body(
                peer,
                "POST",
                &delete,
                peer,
                &different_browser,
                r#"{"kind":"comment"}"#,
            );
            assert!(status.starts_with("HTTP/1.1 403"));
            assert!(
                send(&delete, &json!({"kind":"thread","message_count":1}))
                    .0
                    .starts_with("HTTP/1.1 204")
            );
            assert!(send(&route, &attempt).0.starts_with("HTTP/1.1 422"));
        }

        let reply = json!({"attempt":uuid::Uuid::new_v4().to_string(),"body":"Reply from the board","name":"Tester"});
        assert_eq!(
            send(&format!("{route}/{thread}/replies"), &reply)
                .0
                .starts_with("HTTP/1.1 200"),
            can_comment
        );
        let delete = format!("{route}/{thread}/delete");
        assert!(
            send(&delete, &json!({"kind":"thread","message_count":3}))
                .0
                .starts_with("HTTP/1.1 403"),
            "{role} must have review management authority"
        );
        let attach = json!({"target":input("unused")["target"], "revision":revision});
        assert_eq!(
            send(&format!("{route}/{thread}/attach"), &attach)
                .0
                .starts_with("HTTP/1.1 200"),
            can_edit
        );
        assert_eq!(
            send(&format!("{route}/{thread}/resolve"), &json!({}))
                .0
                .starts_with("HTTP/1.1 200"),
            can_edit
        );
        assert!(
            send(&format!("/api{review}/threads"), &attempt)
                .0
                .starts_with("HTTP/1.1 404")
        );
        assert!(
            send(
                &format!(
                    "/api/boards/{}/{}/threads",
                    uuid::Uuid::new_v4(),
                    review.trim_start_matches('/')
                ),
                &attempt
            )
            .0
            .starts_with("HTTP/1.1 404")
        );
    }
    let delete = format!("{route}/{thread}/delete");
    assert!(
        put(&delete, &author, r#"{"kind":"thread","message_count":2}"#)
            .0
            .starts_with("HTTP/1.1 409")
    );
    assert!(
        put(&delete, &author, r#"{"kind":"thread","message_count":3}"#)
            .0
            .starts_with("HTTP/1.1 204")
    );
    assert_eq!(snapshot(&host, &review)["threads"], json!([]));

    let path = format!("/api/boards/{id}");
    let board: Value = serde_json::from_str(&get(&host, &path).1).unwrap();
    let remove = json!({"version":board["version"],"remove":[board["objects"][0]["id"]]});
    assert!(
        put(&path, &local, &remove.to_string())
            .0
            .starts_with("HTTP/1.1 200")
    );
    assert!(
        put(&route, &author, &input("Removed").to_string())
            .0
            .starts_with("HTTP/1.1 404")
    );
    assert!(!local_write(&board_review_api, &author));
    assert!(!local_write(&board_review_api, &review_author));
    assert!(local_write(&format!("/api{review}"), &review_author));
    assert!(!local_write(&format!("/api{review}"), &author));
}

#[test]
fn board_requests_preserve_selection_and_fifo_across_restart() {
    let profile = Profile::new();
    let run = |args: &[&str]| {
        let result = profile.cmd().args(args).output().unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        serde_json::from_slice::<Value>(&result.stdout).unwrap_or(Value::Null)
    };
    let board = run(&["board", "create", "Feedback"]);
    let id = board["id"].as_str().unwrap();
    let note = run(&[
        "board",
        "note",
        id,
        "Original text",
        "--x",
        "10",
        "--y",
        "20",
    ]);
    let object = note["object_id"].as_str().unwrap();
    let attempt = uuid::Uuid::new_v4().to_string();
    let send = [
        "board",
        "requests",
        "send",
        id,
        "--object",
        object,
        "--version",
        "2",
        "--attempt",
        &attempt,
        "--message",
        "Please verify the note.",
    ];
    let first = run(&send);
    let first_ref = first["request"].as_str().unwrap();
    assert_eq!(first["acknowledged_at"], Value::Null);
    assert!(first.get("message").is_none());
    assert_eq!(first["sent_by_you"], true);
    run(&["board", "remove", id, object]);
    assert_eq!(run(&send), first);
    let second = run(&[
        "board", "requests", "send", id, "--region", "1", "2", "3", "4",
    ]);
    let second_ref = second["request"].as_str().unwrap();
    assert_ne!(first_ref, second_ref);

    let owner: Value = serde_json::from_slice(&fs::read(profile.record()).unwrap()).unwrap();
    let host = format!("127.0.0.1:{}", owner["port"].as_u64().unwrap());
    let path = format!("/api/boards/{id}/requests");
    let detail = first["id"].as_str().unwrap();
    let payload =
        json!({"attempt":uuid::Uuid::new_v4(),"version":3,"region":{"x":1,"y":2,"w":3,"h":4}})
            .to_string();
    let headers = format!("Origin: http://{host}\r\nContent-Type: application/json\r\n");
    assert!(
        request_body(&host, "POST", &path, &host, &headers, &payload)
            .0
            .starts_with("HTTP/1.1 403")
    );
    assert!(
        request(&host, "GET", &path, &host, "")
            .0
            .starts_with("HTTP/1.1 403")
    );
    assert!(
        request(&host, "GET", &format!("{path}/{detail}"), &host, "")
            .0
            .starts_with("HTTP/1.1 403")
    );
    assert!(
        request(&host, "GET", &format!("{path}/watch"), &host, "")
            .0
            .starts_with("HTTP/1.1 403")
    );
    assert!(
        request(&host, "POST", &format!("{path}/{detail}/ack"), &host, "")
            .0
            .starts_with("HTTP/1.1 403")
    );
    assert!(profile.cmd().arg("stop").output().unwrap().status.success());

    let watch = ["board", "requests", "watch", id, "--board-queue"];
    let event = run(&watch);
    assert_eq!(event["request"], first_ref);
    assert_eq!(event["schema_version"], 1);
    assert!(event.get("message").is_none());
    assert!(event.get("objects").is_none());
    assert_eq!(run(&watch), event);
    let frozen = run(&["board", "requests", "show", first_ref]);
    assert_eq!(frozen["objects"][0]["text"], "Original text");
    assert_eq!(frozen["message"], "Please verify the note.");
    assert_eq!(frozen["status"], "queued");
    let session = uuid::Uuid::new_v4().to_string();
    for args in [
        &["board", "requests", "start", first_ref][..],
        &["board", "note", id, "During work", "--x", "0", "--y", "1"][..],
    ] {
        assert!(
            profile
                .cmd()
                .env("SCENA_BOARD_SESSION", &session)
                .args(args)
                .output()
                .unwrap()
                .status
                .success()
        );
    }
    assert_eq!(run(&["board", "read", id])["presence"][0]["busy"], true);
    let active = run(&["board", "requests", "list", id]);
    assert_eq!(active["requests"][0]["status"], "working");
    assert_eq!(
        active["requests"][0]["message_preview"],
        "Please verify the note."
    );
    assert_eq!(run(&watch), event);
    assert!(
        profile
            .cmd()
            .env("SCENA_BOARD_SESSION", &session)
            .args(["board", "requests", "complete", first_ref])
            .output()
            .unwrap()
            .status
            .success()
    );
    assert_eq!(run(&["board", "read", id])["presence"][0]["busy"], false);
    run(&["board", "requests", "complete", first_ref]);
    run(&["board", "requests", "ack", first_ref]);
    assert!(
        !profile
            .cmd()
            .args(["board", "requests", "start", first_ref])
            .output()
            .unwrap()
            .status
            .success()
    );
    assert_eq!(run(&watch)["request"], second_ref);
    let listed = run(&["board", "requests", "list", id]);
    assert_eq!(listed["requests"][0]["request"], second_ref);
    assert!(listed["requests"][1]["acknowledged_at"].is_string());
    assert_eq!(listed["requests"][1]["status"], "completed");
    for (action, reference) in [
        ("start", second_ref),
        ("complete", first_ref),
        ("ack", first_ref),
        ("fail", second_ref),
    ] {
        assert!(
            profile
                .cmd()
                .env("SCENA_BOARD_SESSION", &session)
                .args(["board", "requests", action, reference])
                .output()
                .unwrap()
                .status
                .success()
        );
        assert_eq!(
            run(&["board", "read", id])["presence"][0]["busy"],
            action != "fail"
        );
    }
    let failed = run(&["board", "requests", "show", second_ref]);
    assert_eq!(failed["status"], "failed");
    assert!(failed["acknowledged_at"].is_string());
}

#[tokio::test]
async fn board_dispatcher_passes_only_one_reference_to_the_exact_codex_thread() {
    use sqlx::{Connection, SqliteConnection, sqlite::SqliteConnectOptions};

    let profile = Profile::new();
    let output = profile
        .cmd()
        .args(["board", "create", "Dispatch"])
        .output()
        .unwrap();
    assert!(output.status.success());
    let board: Value = serde_json::from_slice(&output.stdout).unwrap();
    let id = board["id"].as_str().unwrap();
    let log = profile.dir.path().join("queued");
    let codex = profile.dir.path().join("codex");
    fs::write(
        &codex,
        "#!/bin/sh\nprintf '%s\\n' \"$@\" >> \"$SCENA_TEST_QUEUE_LOG\"\n",
    )
    .unwrap();
    fs::set_permissions(&codex, fs::Permissions::from_mode(0o755)).unwrap();
    let path = std::env::join_paths(
        std::iter::once(profile.dir.path().to_owned())
            .chain(std::env::split_paths(&std::env::var_os("PATH").unwrap())),
    )
    .unwrap();
    let session = uuid::Uuid::new_v4().to_string();
    let state = profile.dir.path().join("state");
    let spawn = || {
        let mut worker = Foreground(
            profile
                .cmd()
                .args(["board", "requests", "dispatch", id, "--session", &session])
                .env("PATH", &path)
                .env("XDG_STATE_HOME", &state)
                .env("SCENA_TEST_QUEUE_LOG", &log)
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .unwrap(),
        );
        let mut ready = String::new();
        BufReader::new(worker.0.stdout.take().unwrap())
            .read_line(&mut ready)
            .unwrap();
        assert_eq!(ready.trim(), "Ready");
        worker
    };
    let mut worker = spawn();
    let board = profile.cmd().args(["board", "read", id]).output().unwrap();
    let board: Value = serde_json::from_slice(&board.stdout).unwrap();
    let presence = &board["presence"][0];
    assert_eq!(presence["can_receive"], true);
    assert_eq!(presence["listening"], true);
    let public = presence["session"].as_str().unwrap();
    assert_ne!(public, &session);
    let ordinary = uuid::Uuid::new_v4().to_string();
    let joined = profile
        .cmd()
        .args(["board", "join", id, "--session", &ordinary])
        .output()
        .unwrap();
    assert!(joined.status.success());
    let owner: Value = serde_json::from_slice(&fs::read(profile.record()).unwrap()).unwrap();
    let host = format!("127.0.0.1:{}", owner["port"].as_u64().unwrap());
    let board_path = format!("/api/boards/{id}");
    let (head, _) = request_body(
        &host,
        "POST",
        &format!("{board_path}/requests/listener"),
        &host,
        "Content-Type: application/json\r\n",
        &json!({"session":ordinary}).to_string(),
    );
    assert!(head.starts_with("HTTP/1.1 403"));
    let live: Value = serde_json::from_str(&get(&host, &board_path).1).unwrap();
    let ordinary_presence = live["presence"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["session"] == ordinary)
        .unwrap();
    assert_eq!(ordinary_presence["can_receive"], true);
    assert!(ordinary_presence.get("listening").is_none());

    let other = Profile::new();
    let new_board = other
        .cmd()
        .args(["board", "create", "Another board"])
        .output()
        .unwrap();
    assert!(new_board.status.success());
    let other_board: Value = serde_json::from_slice(&new_board.stdout).unwrap();
    let other_id = other_board["id"].as_str().unwrap();
    let assert_conflict = |args: &[&str]| {
        let mut competing = Foreground(
            other
                .cmd()
                .args(args)
                .env("PATH", &path)
                .env("XDG_STATE_HOME", &state)
                .stderr(Stdio::piped())
                .spawn()
                .unwrap(),
        );
        let conflict = (0..100)
            .find_map(|_| {
                let status = competing.0.try_wait().unwrap();
                if status.is_none() {
                    thread::sleep(Duration::from_millis(20));
                }
                status
            })
            .expect("second dispatcher must exit before receiving requests");
        assert!(!conflict.success());
        let mut conflict_error = String::new();
        competing
            .0
            .stderr
            .take()
            .unwrap()
            .read_to_string(&mut conflict_error)
            .unwrap();
        assert!(conflict_error.contains("a dispatcher is already running for this Codex thread"));
    };
    assert_conflict(&[
        "board",
        "requests",
        "dispatch",
        other_id,
        "--session",
        &session,
    ]);
    let (_, review_path) = url(other.open(&other.fixture()));
    assert_conflict(&[
        "threads",
        "dispatch",
        review_path.strip_prefix("/reviews/").unwrap(),
        "--agent",
        "codex",
        "--session",
        &session.to_uppercase(),
    ]);
    let send = |message, target: Option<&str>| {
        let mut command = profile.cmd();
        command.args([
            "board",
            "requests",
            "send",
            id,
            "--region",
            "0",
            "0",
            "10",
            "10",
            "--message",
            message,
        ]);
        if let Some(target) = target {
            command.args(["--agent-session", target]);
        }
        let output = command.output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        serde_json::from_slice::<Value>(&output.stdout).unwrap()
    };
    let first = send(
        "Keep this feedback out of the wake-up message.",
        Some(public),
    );
    let second = send("Wait for the first request to be handled.", None);
    let first_ref = first["request"].as_str().unwrap();
    let second_ref = second["request"].as_str().unwrap();
    let wait_for = |reference| {
        for _ in 0..100 {
            let text = fs::read_to_string(&log).unwrap_or_default();
            if text.contains(reference) {
                return text;
            }
            thread::sleep(Duration::from_millis(60));
        }
        panic!("missing Codex notification for {reference}");
    };
    let queued = wait_for(first_ref);
    assert!(queued.starts_with(&format!(
        "queue\n--thread\n{session}\n--resume\n--message\n"
    )));
    assert!(queued.contains(&format!("SCENA_BOARD_SESSION={public} ")));
    assert!(queued.contains(&format!(
        "canvas focus {id} {public} --x X --y Y --activity TEXT"
    )));
    assert!(queued.contains(&format!("canvas select {id} {public} OBJECT")));
    for step in ["start", "complete", "fail"] {
        assert!(queued.contains(&format!("canvas requests {step} {first_ref}")));
    }
    let waiting = profile.cmd().args(["board", "read", id]).output().unwrap();
    let waiting: Value = serde_json::from_slice(&waiting.stdout).unwrap();
    let listener = waiting["presence"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["session"] == public)
        .unwrap();
    assert_ne!(listener["busy"], true);
    assert!(!queued.contains("Keep this feedback"));
    assert!(!queued.contains(second_ref));
    assert!(profile.cmd().arg("stop").output().unwrap().status.success());

    assert!(
        profile
            .cmd()
            .args(["board", "requests", "ack", first_ref])
            .output()
            .unwrap()
            .status
            .success()
    );
    let queued = wait_for(second_ref);
    assert_eq!(queued.matches("queue\n--thread").count(), 2);
    assert!(!queued.contains("Wait for the first request"));
    worker.0.kill().unwrap();
    worker.0.wait().unwrap();
    let third = send("Only deliver after explicit acknowledgment.", None);
    let third_ref = third["request"].as_str().unwrap();
    let mut worker = spawn();
    let status = (0..100).find_map(|_| {
        let output = profile
            .cmd()
            .args(["board", "requests", "show", second_ref])
            .output()
            .unwrap();
        assert!(output.status.success());
        let request: Value = serde_json::from_slice(&output.stdout).unwrap();
        if request["status"] == "delivery_unconfirmed" {
            return Some(request);
        }
        thread::sleep(Duration::from_millis(20));
        None
    });
    assert!(
        status.is_some(),
        "restart must pause the ambiguous delivery"
    );
    let queued = fs::read_to_string(&log).unwrap();
    assert_eq!(queued.matches("queue\n--thread").count(), 2);
    assert!(!queued.contains(third_ref));
    assert!(
        profile
            .cmd()
            .args(["board", "requests", "ack", second_ref])
            .output()
            .unwrap()
            .status
            .success()
    );
    let queued = wait_for(third_ref);
    assert_eq!(queued.matches("queue\n--thread").count(), 3);

    // Make the active request unreadable while the board remains available. This
    // exercises the same per-request 404 as a revoked hosted artifact grant.
    let third_id = third["id"].as_str().unwrap();
    let options =
        SqliteConnectOptions::new().filename(profile.dir.path().join("private/reviews.sqlite3"));
    let mut db = SqliteConnection::connect_with(&options).await.unwrap();
    let changed = sqlx::query("UPDATE board_requests SET recipient=? WHERE board_id=? AND id=?")
        .bind(uuid::Uuid::new_v4().to_string())
        .bind(id)
        .bind(third_id)
        .execute(&mut db)
        .await
        .unwrap();
    assert_eq!(changed.rows_affected(), 1);
    db.close().await.unwrap();
    let hidden = profile
        .cmd()
        .args(["board", "requests", "show", third_ref])
        .output()
        .unwrap();
    assert!(!hidden.status.success());
    assert!(String::from_utf8_lossy(&hidden.stderr).contains("404 Not Found"));
    let fourth = send("Deliver after the prior request becomes unavailable.", None);
    let queued = wait_for(fourth["request"].as_str().unwrap());
    assert_eq!(queued.matches("queue\n--thread").count(), 4);

    rustix::process::kill_process(
        rustix::process::Pid::from_raw(worker.0.id() as i32).unwrap(),
        rustix::process::Signal::TERM,
    )
    .unwrap();
    assert!(worker.0.wait().unwrap().success());
    let output = profile.cmd().args(["board", "read", id]).output().unwrap();
    assert!(output.status.success());
    let live: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert!(
        live["presence"]
            .as_array()
            .unwrap()
            .iter()
            .all(|entry| entry["session"] != public)
    );
}

#[test]
fn board_agent_replies_to_the_same_thread_once() {
    let profile = Profile::new();
    let run = |args: &[&str]| {
        let output = profile.cmd().args(args).output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        serde_json::from_slice::<Value>(&output.stdout).unwrap()
    };
    let board = run(&["board", "create", "Discussion"]);
    let id = board["id"].as_str().unwrap();
    let patch = profile.dir.path().join("thread.json");
    std::fs::write(&patch,json!({"version":1,"put":[{"id":"pin","kind":"thread","x":1,"y":2,"w":24,"h":24,"messages":[{"name":"Reviewer","text":"Where?"}]}]}).to_string()).unwrap();
    run(&["board", "apply", id, patch.to_str().unwrap()]);
    let reference = format!("{id}/pin");
    let key = uuid::Uuid::new_v4().to_string();
    for _ in 0..2 {
        run(&[
            "board",
            "reply",
            &reference,
            "--body",
            "Fixed",
            "--attempt",
            &key,
        ]);
    }
    let saved = run(&["board", "read", id]);
    let messages = saved["objects"][0]["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 2);
    assert_eq!(messages[1]["agent"], true);
    assert!(
        !profile
            .cmd()
            .args([
                "board",
                "reply",
                &reference,
                "--body",
                "Other",
                "--attempt",
                &key
            ])
            .status()
            .unwrap()
            .success()
    );
}

#[test]
fn local_board_thread_management_requires_the_owner_launcher() {
    let profile = Profile::new();
    let (host, _) = url(profile.open(&profile.fixture()));
    let run = |args: &[&str]| {
        serde_json::from_slice::<Value>(&profile.cmd().args(args).output().unwrap().stdout).unwrap()
    };
    let id = run(&["board", "create", "Private"])["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let api = format!("/api/boards/{id}");
    let opened = run(&["board", "open", &id, "--no-browser"]);
    let launcher = url::Url::parse(opened["launcher_url"].as_str().unwrap()).unwrap();
    let page = fs::read_to_string(launcher.to_file_path().unwrap()).unwrap();
    let token = &page.split(&format!("/boards/{id}#")).nth(1).unwrap()[..64];
    let plain = format!("Origin: http://{host}\r\nContent-Type: application/json\r\n");
    let owner = format!("{plain}Authorization: Bearer {token}\r\n");
    let post =
        |headers: &str, v: Value| request_body(&host, "POST", &api, &host, headers, &v.to_string());
    let root = json!({"id":"thread","kind":"thread","x":0,"y":0,"w":24,"h":24,"messages":[{"name":"Owner","text":"Here"}]});
    let (head, body) = post(&owner, json!({"version":1,"put":[root]}));
    assert!(head.starts_with("HTTP/1.1 200"), "{head}");
    let data: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(data["discussion_access"]["thread"]["messages"], json!([0]));
    let mut reply = root;
    reply["messages"]
        .as_array_mut()
        .unwrap()
        .push(json!({"name":"Owner","text":"Not the same author"}));
    let (head, body) = post(&plain, json!({"version":2,"put":[reply]}));
    assert!(head.starts_with("HTTP/1.1 200"), "{head}");
    assert_eq!(
        serde_json::from_str::<Value>(&body).unwrap()["discussion_access"]["thread"]["thread"],
        false
    );
    let remove = json!({"version":3,"remove":["thread"]});
    assert!(post(&plain, remove.clone()).0.starts_with("HTTP/1.1 403"));
    assert!(post(&owner, remove).0.starts_with("HTTP/1.1 200"));
}

#[test]
fn update_installs_only_the_existing_scena_skill() {
    let status = support::command("bash")
        .args(["tests/update.sh", env!("CARGO_BIN_EXE_scena")])
        .status()
        .unwrap();
    assert!(status.success());
}

#[test]
fn board_cli_places_a_child_and_changes_its_cover() {
    let profile = Profile::new();
    let run = |args: &[&str]| {
        let output = profile.cmd().args(args).output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        serde_json::from_slice::<Value>(&output.stdout).unwrap()
    };
    let parent = run(&["board", "create", "Overview"]);
    let child = run(&["board", "create", "Detail"]);
    let parent = parent["id"].as_str().unwrap();
    let child = child["id"].as_str().unwrap();
    let path = profile.dir.path().join("cover.html");
    fs::write(&path, "<!doctype html><p>Cover</p>").unwrap();
    let placement = run(&[
        "board",
        "add",
        child,
        path.to_str().unwrap(),
        "--x",
        "0",
        "--y",
        "0",
    ]);
    let selected = run(&[
        "board",
        "cover",
        child,
        placement["object_id"].as_str().unwrap(),
    ]);
    assert_eq!(selected["objects"][0]["cover"], true);
    run(&["board", "nest", parent, child, "--x", "12", "--y", "34"]);
    let saved = run(&["board", "read", parent]);
    assert_eq!(saved["objects"][0]["board"], child);
    assert_eq!(saved["objects"][0]["kind"], "canvas");
    let reset = run(&["board", "cover", child, "--reset"]);
    assert!(reset["objects"][0].get("cover").is_none());
}

#[test]
fn deleting_local_review_preserves_the_source_and_old_registration_stays_deleted() {
    let p = Profile::new();
    let source = p.fixture();
    let (host, path) = url(p.open(&source));
    let api = format!("/api{path}");
    let review = path.strip_prefix("/reviews/").unwrap();
    let link = p
        .cmd()
        .args(["tailnet", review, "--ip", "127.0.0.1"])
        .output()
        .unwrap();
    assert!(link.status.success());
    let link: Value = serde_json::from_slice(&link.stdout).unwrap();
    let peer = url::Url::parse(link["ip_url"].as_str().unwrap()).unwrap();
    let mut events = connect_events(peer.authority(), &path);
    let board = p
        .cmd()
        .args(["board", "create", "Disposable board"])
        .output()
        .unwrap();
    assert!(board.status.success());
    let board: Value = serde_json::from_slice(&board.stdout).unwrap();
    let board_id = board["id"].as_str().unwrap();
    let owner: Value = serde_json::from_slice(&fs::read(p.record()).unwrap()).unwrap();
    let shared = request_body(
        &host,
        "POST",
        &format!("/owner/boards/{board_id}/tailnet?role=editor"),
        &host,
        &format!(
            "Authorization: Bearer {}\r\nContent-Type: application/json\r\n",
            owner["token"].as_str().unwrap()
        ),
        r#"{"ip":"127.0.0.1"}"#,
    );
    assert!(shared.0.starts_with("HTTP/1.1 200"));
    let shared: Value = serde_json::from_str(&shared.1).unwrap();
    let board_peer = url::Url::parse(shared["ip_url"].as_str().unwrap()).unwrap();
    assert!(TcpStream::connect(board_peer.authority()).is_ok());
    assert!(
        request(
            &host,
            "POST",
            &format!("/api/boards/{board_id}/delete"),
            &host,
            &format!(
                "Origin: http://{host}\r\nAuthorization: Bearer {}\r\n",
                owner["token"].as_str().unwrap()
            )
        )
        .0
        .starts_with("HTTP/1.1 204")
    );
    wait_for_listener_to_close(board_peer.authority());
    let delete = format!("{api}/delete");
    assert!(
        request(&host, "POST", &delete, &host, "")
            .0
            .starts_with("HTTP/1.1 403")
    );
    assert!(
        request(
            &host,
            "POST",
            &delete,
            &host,
            "Origin: https://wrong.example\r\n"
        )
        .0
        .starts_with("HTTP/1.1 403")
    );
    let metadata: Value = serde_json::from_str(&get(&host, &api).1).unwrap();
    assert!(
        request(
            &host,
            "POST",
            &delete,
            &host,
            &format!(
                "Origin: http://{host}\r\nAuthorization: Bearer {}\r\n",
                owner["token"].as_str().unwrap()
            )
        )
        .0
        .starts_with("HTTP/1.1 204")
    );
    let mut event = String::new();
    loop {
        event.clear();
        assert_ne!(events.read_line(&mut event).unwrap(), 0);
        if event.trim_end() == "event: revoked" {
            break;
        }
    }
    drop(events);
    wait_for_listener_to_close(peer.authority());
    assert!(source.is_file());
    fs::write(&source, "<!doctype html><p>Saved after deletion</p>").unwrap();
    assert!(
        request(&host, "GET", &api, &host, "")
            .0
            .starts_with("HTTP/1.1 404")
    );
    assert!(
        request(
            &host,
            "GET",
            metadata["preview"].as_str().unwrap(),
            &host,
            "Sec-Fetch-Dest: iframe\r\nSec-Fetch-Site: same-origin\r\n"
        )
        .0
        .starts_with("HTTP/1.1 404")
    );
    thread::sleep(Duration::from_millis(250));
    assert_eq!(
        serde_json::from_str::<Value>(&get(&host, "/api/reviews").1).unwrap(),
        json!([])
    );
    assert!(p.cmd().arg("stop").output().unwrap().status.success());
    let (host, new_path) = url(p.open(&source));
    assert_ne!(new_path, path);
    let catalog: Value = serde_json::from_str(&get(&host, "/api/reviews").1).unwrap();
    assert_eq!(catalog.as_array().unwrap().len(), 1);
    assert!(
        request(&host, "GET", &api, &host, "")
            .0
            .starts_with("HTTP/1.1 404")
    );
}

fn wait_for_listener_to_close(address: &str) {
    for _ in 0..100 {
        if TcpStream::connect(address).is_err() {
            return;
        }
        thread::sleep(Duration::from_millis(20));
    }
    panic!("listener still accepts connections at {address}");
}

#[test]
fn slide_capability_uses_only_its_local_board_listener() {
    let profile = Profile::new();
    let (host, _) = url(profile.open(&profile.fixture()));
    let owner: Value = serde_json::from_slice(&fs::read(profile.record()).unwrap()).unwrap();
    let auth = format!(
        "Authorization: Bearer {}\r\nOrigin: http://{host}\r\nContent-Type: application/json\r\n",
        owner["token"].as_str().unwrap()
    );
    let make_board = || {
        let (head, body) = request_body(
            &host,
            "POST",
            "/api/boards",
            &host,
            &auth,
            r#"{"title":"Private slideshow","objects":[{"id":"frame","kind":"frame","x":0,"y":0,"w":640,"h":360}]}"#,
        );
        assert!(head.starts_with("HTTP/1.1 201"), "{head} {body}");
        let board: Value = serde_json::from_str(&body).unwrap();
        board["id"].as_str().unwrap().to_owned()
    };
    let board = make_board();
    let other = make_board();
    let expose = |board: &str| {
        let (head, body) = request_body(
            &host,
            "POST",
            &format!("/owner/boards/{board}/tailnet?role=viewer"),
            &host,
            &auth,
            r#"{"ip":"127.0.0.1"}"#,
        );
        assert!(head.starts_with("HTTP/1.1 200"), "{head} {body}");
        let link: Value = serde_json::from_str(&body).unwrap();
        url::Url::parse(link["url"].as_str().unwrap()).unwrap()
    };
    let peer = expose(&board);
    let unrelated = expose(&other);
    let api = format!("/api/boards/{board}");
    let manager = format!("{api}/slides");
    let snapshot: Value = serde_json::from_str(&get(&host, &api).1).unwrap();
    let data = json!({"version":snapshot["version"],"context_key":snapshot["context_key"],"deck":{"slides":[["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2ioAAAAASUVORK5CYII="]]}}).to_string();
    let (head, body) = request_body(&host, "POST", &manager, &host, &auth, &data);
    assert!(head.starts_with("HTTP/1.1 200"), "{head} {body}");
    let publication: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(
        publication["origin"],
        format!("http://{}", peer.authority())
    );
    let path = format!("/api/slides/{}", publication["id"].as_str().unwrap());
    let token = format!(
        "X-Scena-Slides: {}\r\n",
        publication["token"].as_str().unwrap()
    );
    let read = |peer: &url::Url, path: &str| {
        request(peer.authority(), "GET", path, peer.authority(), &token).0
    };
    assert!(read(&peer, &path).starts_with("HTTP/1.1 200"));
    assert!(read(&unrelated, &path).starts_with("HTTP/1.1 404"));
    assert!(read(&peer, &api).starts_with("HTTP/1.1 403"));
    let board_token = format!(
        "X-Scena-Board: {}\r\nOrigin: http://{}\r\nContent-Type: application/json\r\n",
        peer.fragment().unwrap(),
        peer.authority()
    );
    assert!(
        request_body(
            peer.authority(),
            "POST",
            &manager,
            peer.authority(),
            &board_token,
            &data
        )
        .0
        .starts_with("HTTP/1.1 404")
    );
    assert!(
        request(&host, "DELETE", &manager, &host, &auth)
            .0
            .starts_with("HTTP/1.1 204")
    );
    assert!(read(&peer, &path).starts_with("HTTP/1.1 404"));
}

#[test]
fn notification_feed_persists_across_restart_and_preserves_owner_scopes() {
    let p = Profile::new();
    let source = p.fixture();
    let other = p.dir.path().join("other.html");
    fs::copy(&source, &other).unwrap();
    let (host, path) = url(p.open(&source));
    let (_, other_path) = url(p.open(&other));
    let review = path.trim_start_matches("/reviews/");
    let other_review = other_path.trim_start_matches("/reviews/");
    let key = |host: &str| {
        assert!(
            p.cmd()
                .args(["home", "--no-browser"])
                .output()
                .unwrap()
                .status
                .success()
        );
        let launcher = fs::read_to_string(p.dir.path().join("private/home.html")).unwrap();
        launcher
            .split_once(&format!("location.replace(\"http://{host}/#"))
            .unwrap()
            .1
            .split('"')
            .next()
            .unwrap()
            .to_owned()
    };
    let headers = |host: &str, key: &str| {
        format!(
            "Authorization: Bearer {key}\r\nOrigin: http://{host}\r\nContent-Type: application/json\r\n"
        )
    };
    let home = headers(&host, &key(&host));
    let (head, scoped) = request(&host, "POST", &format!("/api/home{path}"), &host, &home);
    assert!(head.contains("200 OK"));
    let review_headers = headers(&host, &scoped);
    let list = json!({"action":"list"});
    let scoped_list = json!({"action":"list","scope_review":review});
    let feed =
        |body: &Value, status: u16| post_json(&host, "/api/notifications", &home, body, status);
    let scoped_feed = |body: &Value, status: u16| {
        post_json(&host, "/api/notifications", &review_headers, body, status)
    };
    let comment = |review: &str, body: &str| {
        let output = p
            .cmd()
            .args([
                "threads", "comment", review, "--anchor", "cutover", "--body", body,
            ])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        serde_json::from_slice::<Value>(&output.stdout).unwrap()
    };
    let settings = json!({"web_toasts":true,"agent_replies":true,"system":false});
    assert_eq!(feed(&list, 200)["settings"], settings);
    let enable_system = feed(
        &json!({"action":"settings","settings":{"system":true}}),
        200,
    );
    assert_eq!(enable_system["settings"]["system"], true);
    let web_off = feed(
        &json!({"action":"settings","settings":{"web_toasts":false}}),
        200,
    );
    assert_eq!(
        web_off["settings"],
        json!({"web_toasts":false,"agent_replies":true,"system":true})
    );
    let system_off = feed(
        &json!({"action":"settings","settings":{"system":false}}),
        200,
    );
    assert_eq!(
        system_off["settings"],
        json!({"web_toasts":false,"agent_replies":true,"system":false})
    );

    post_json(
        &host,
        "/api/notifications",
        "Content-Type: application/json\r\n",
        &list,
        403,
    );
    scoped_feed(&list, 403);
    scoped_feed(&json!({"action":"list","scope_review":other_review}), 403);
    scoped_feed(
        &json!({"action":"settings","scope_review":review,"settings":settings}),
        403,
    );
    let first = comment(review, "First line\nSecond line");
    comment(other_review, "Other review");
    let local_snapshot = snapshot(&host, &path);
    post_json(
        &host,
        &format!("/api{path}/threads"),
        &review_headers,
        &json!({
            "attempt":uuid::Uuid::new_v4().to_string(), "revision":local_snapshot["revision"], "body":"Own message",
            "target":first["current_target"]
        }),
        200,
    );
    let items = feed(&list, 200)["items"].clone();
    assert_eq!(items.as_array().unwrap().len(), 2);
    let first_notice = items
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["review"] == review)
        .unwrap();
    assert_eq!(first_notice["body"], "First line");
    assert_eq!(first_notice["thread"], first["thread"]);
    assert_eq!(first_notice["agent"], true);
    assert_eq!(first_notice["read"], false);
    let other_notice = items
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["review"] == other_review)
        .unwrap();
    let read =
        json!({"action":"read","scope_review":review,"ids":[first_notice["id"]],"read":true});
    assert_eq!(scoped_feed(&read, 200)["items"][0]["read"], true);
    assert_eq!(
        scoped_feed(&scoped_list, 200)["items"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    scoped_feed(
        &json!({"action":"read","scope_review":review,"ids":[other_notice["id"]],"read":true}),
        403,
    );
    scoped_feed(
        &json!({"action":"mute","scope_review":review,"review":other_review,"muted":true}),
        403,
    );
    let mute = |muted| json!({"action":"mute","scope_review":review,"review":review,"muted":muted});
    assert_eq!(scoped_feed(&mute(true), 200)["muted"], json!([review]));
    comment(review, "Suppressed by mute");
    scoped_feed(&mute(false), 200);
    feed(
        &json!({"action":"settings","settings":{"web_toasts":false,"agent_replies":false,"system":false}}),
        200,
    );
    comment(other_review, "Suppressed by agent setting");
    feed(&json!({"action":"settings","settings":settings}), 200);
    assert_eq!(feed(&list, 200)["items"].as_array().unwrap().len(), 2);
    let third = comment(review, "After unmute");
    scoped_feed(&mute(true), 200);
    assert!(p.cmd().arg("stop").output().unwrap().status.success());
    let (host, _) = url(p.open(&source));
    let home = headers(&host, &key(&host));
    let restored = post_json(&host, "/api/notifications", &home, &list, 200);
    assert_eq!(restored["items"].as_array().unwrap().len(), 3);
    assert_eq!(restored["muted"], json!([review]));
    assert!(
        restored["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["id"] == first_notice["id"] && item["read"] == true)
    );
    assert!(
        restored["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["thread"] == third["thread"])
    );
    post_json(&host, &format!("/api{path}/delete"), &home, &json!({}), 204);
    let remaining = post_json(&host, "/api/notifications", &home, &list, 200);
    assert_eq!(remaining["muted"], json!([]));
    assert_eq!(remaining["items"].as_array().unwrap().len(), 1);
    assert_eq!(remaining["items"][0]["review"], other_review);
}
