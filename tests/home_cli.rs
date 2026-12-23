use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::{Command, Output},
    thread,
    time::Duration,
};
use tempfile::TempDir;
use uuid::Uuid;

struct Profile(TempDir);

impl Profile {
    fn path(&self) -> PathBuf {
        self.0.path().join("private")
    }

    fn command(&self) -> Command {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_scena"));
        cmd.env("SCENA_PROFILE", self.path())
            .env("SCENA_NO_BROWSER", "1")
            .env("SCENA_CONFIG", self.0.path().join("config.json"))
            .env_remove("SCENA_BOARD_LINK");
        cmd
    }

    fn run(&self, args: &[&str]) -> Output {
        self.command().args(args).output().unwrap()
    }
}

impl Drop for Profile {
    fn drop(&mut self) {
        let _ = self.run(&["stop"]);
    }
}

fn success(output: Output) -> String {
    assert!(output.status.success(), "{output:?}");
    String::from_utf8(output.stdout).unwrap()
}

fn read_json(output: Output) -> Value {
    serde_json::from_str(&success(output)).unwrap()
}

fn check_launcher(path: &Path, url: &str, owner: &Value, scope: &str) {
    let token = owner["token"].as_str().unwrap();
    let authority = format!(
        "{:x}",
        Sha256::digest(format!("scena-review/{scope}/{token}"))
    );
    let html = fs::read_to_string(path).unwrap();
    assert_eq!(
        fs::metadata(path).unwrap().permissions().mode() & 0o777,
        0o600
    );
    assert!(!html.contains(token));
    assert!(html.contains(&format!("location.replace(\"{url}#{authority}\")")));
    let nonce = html
        .split_once("/owner/identity/")
        .unwrap()
        .1
        .split_once('"')
        .unwrap()
        .0;
    Uuid::parse_str(nonce).unwrap();
    let proof = format!(
        "{:x}",
        Sha256::digest(format!("scena-owner/{nonce}/{token}"))
    );
    assert!(html.contains(&format!("await response.text() !== \"{proof}\"")));
}

#[test]
fn home_starts_the_owner_then_bare_scena_opens_its_private_launcher() {
    let profile = Profile(tempfile::tempdir().unwrap());
    let home = read_json(profile.run(&["home", "--no-browser", "--json"]));
    let owner: Value =
        serde_json::from_slice(&fs::read(profile.path().join("owner.json")).unwrap()).unwrap();
    let url = format!("http://127.0.0.1:{}/", owner["port"]);
    assert_eq!(home["home_url"], url);
    assert_eq!(home["schema_version"], 1);
    assert_eq!(home["browser_url"], home["launcher_url"]);
    let launcher = url::Url::parse(home["launcher_url"].as_str().unwrap())
        .unwrap()
        .to_file_path()
        .unwrap();
    assert_eq!(
        launcher,
        profile.path().canonicalize().unwrap().join("home.html")
    );
    assert!(!home.to_string().contains(owner["token"].as_str().unwrap()));
    check_launcher(&launcher, &url, &owner, "home");

    // Capture the desktop opener's argument without starting a browser.
    let opener = profile.0.path().join(if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    });
    fs::write(
        &opener,
        "#!/bin/sh\nprintf '%s' \"$1\" > \"$SCENA_TEST_BROWSER_ARG\"\n",
    )
    .unwrap();
    fs::set_permissions(&opener, fs::Permissions::from_mode(0o700)).unwrap();
    let captured = profile.0.path().join("browser-argument");
    let bare = success(
        profile
            .command()
            .env_remove("SCENA_NO_BROWSER")
            .env("PATH", profile.0.path())
            .env("SCENA_TEST_BROWSER_ARG", &captured)
            .output()
            .unwrap(),
    );
    assert!(bare.contains(home["launcher_url"].as_str().unwrap()));
    assert!(!bare.contains(owner["token"].as_str().unwrap()));
    for _ in 0..100 {
        if fs::read_to_string(&captured).ok().as_deref() == launcher.to_str() {
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(
        fs::read_to_string(captured).unwrap(),
        launcher.to_str().unwrap()
    );
    let reused: Value =
        serde_json::from_slice(&fs::read(profile.path().join("owner.json")).unwrap()).unwrap();
    assert_eq!(reused, owner);
}

#[test]
fn new_creates_a_local_canvas_and_returns_the_author_launcher() {
    let profile = Profile(tempfile::tempdir().unwrap());
    for (args, expected_title) in [
        (vec!["new", "--no-browser", "--json"], "Untitled canvas"),
        (vec!["new", "--no-browser", "--json"], "Untitled canvas 2"),
        (
            vec!["new", "Product review", "--no-browser", "--json"],
            "Product review",
        ),
    ] {
        let board = read_json(profile.run(&args));
        let id = Uuid::parse_str(board["id"].as_str().unwrap()).unwrap();
        assert_eq!(board["title"], expected_title);
        assert_eq!(board["browser_url"], board["launcher_url"]);
        let owner: Value =
            serde_json::from_slice(&fs::read(profile.path().join("owner.json")).unwrap()).unwrap();
        let launcher = url::Url::parse(board["launcher_url"].as_str().unwrap())
            .unwrap()
            .to_file_path()
            .unwrap();
        assert!(!board.to_string().contains(owner["token"].as_str().unwrap()));
        check_launcher(
            &launcher,
            board["board_url"].as_str().unwrap(),
            &owner,
            &format!("board-author/{id}"),
        );
        let read = read_json(profile.run(&["board", "read", &id.to_string()]));
        assert_eq!(read["title"], expected_title);
        assert_eq!(read["objects"].as_array().unwrap().len(), 0);
    }
    let boards = read_json(profile.run(&["board", "list"]));
    assert_eq!(boards.as_array().unwrap().len(), 3);
}

#[test]
fn remote_configuration_requires_an_explicit_local_choice() {
    let profile = Profile(tempfile::tempdir().unwrap());
    let remote_url = "http://127.0.0.1:1";
    success(profile.run(&["default", "set", "--remote", remote_url]));
    for args in [&[][..], &["home", "--json"], &["new", "--json"]] {
        let output = profile.run(args);
        assert!(!output.status.success());
        assert!(String::from_utf8_lossy(&output.stderr).contains("--local"));
        assert!(!profile.path().exists());
    }
    success(profile.run(&["default", "clear"]));
    let output = profile
        .command()
        .env("SCENA_BOARD_LINK", remote_url)
        .args(["new", "--json"])
        .output()
        .unwrap();
    assert!(!output.status.success());
    assert!(String::from_utf8_lossy(&output.stderr).contains("--local"));
    assert!(!profile.path().exists());
    success(profile.run(&["default", "set", "--remote", remote_url]));
    let explicit = profile.run(&["new", "--remote", remote_url, "--local", "--json"]);
    assert!(!explicit.status.success());
    assert!(!profile.path().exists());
    let local = profile
        .command()
        .args(["new", "--local", "--no-browser", "--json"])
        .output()
        .unwrap();
    assert_eq!(read_json(local)["title"], "Untitled canvas");
}

#[test]
fn shortcut_is_opt_in_and_invokes_the_cli_home_command() {
    let profile = Profile(tempfile::tempdir().unwrap());
    let directory = profile.0.path();
    success(
        profile
            .command()
            .env("HOME", directory)
            .env("XDG_DATA_HOME", directory)
            .arg("shortcut")
            .output()
            .unwrap(),
    );
    assert!(!profile.path().exists());
    let path = if cfg!(target_os = "macos") {
        directory.join("Applications/Scena Home.app/Contents/MacOS/scena-home")
    } else {
        directory.join("applications/scena.desktop")
    };
    let entry = fs::read_to_string(&path).unwrap();
    assert!(entry.contains(env!("CARGO_BIN_EXE_scena")));
    assert!(entry.contains(" home --local"));
    assert!(!entry.contains("http://127.0.0.1"));
}

#[cfg(target_os = "linux")]
#[test]
fn shortcut_preserves_existing_icons() {
    let profile = Profile(tempfile::tempdir().unwrap());
    let directory = profile.0.path();
    let icons = directory.join("icons/hicolor/scalable/apps");
    fs::create_dir_all(&icons).unwrap();
    let legacy = icons.join("scena.svg");
    let icon = icons.join("co.hypolabs.scena.home.svg");
    fs::write(&legacy, "unrelated icon").unwrap();
    let shortcut = || {
        success(
            profile
                .command()
                .env("HOME", directory)
                .env("XDG_DATA_HOME", directory)
                .arg("shortcut")
                .output()
                .unwrap(),
        );
    };
    shortcut();
    let entry = fs::read_to_string(directory.join("applications/scena.desktop")).unwrap();
    assert!(entry.contains("Icon=co.hypolabs.scena.home\n"));
    assert_eq!(
        fs::read_to_string(&icon).unwrap(),
        include_str!("../web/src/assets/scena-symbol-light.svg")
    );
    fs::write(&icon, "customized icon").unwrap();
    shortcut();
    assert_eq!(fs::read_to_string(&legacy).unwrap(), "unrelated icon");
    assert_eq!(fs::read_to_string(&icon).unwrap(), "customized icon");
}

#[test]
fn agent_opens_only_the_requested_revision_and_keeps_external_access_off() {
    let profile = Profile(tempfile::tempdir().unwrap());
    let path = profile.0.path().join("report.html");
    fs::write(
        &path,
        r#"<meta name="scena:connect" content="https://api.example.com"><p>Report</p>"#,
    )
    .unwrap();
    let file = path.to_str().unwrap();
    let inspected = read_json(profile.run(&["inspect", file, "--agent"]));
    assert_eq!(inspected["connect_requested"][0], "https://api.example.com");
    let open = [
        "open",
        file,
        "--local",
        "--agent",
        "--expect-revision",
        inspected["revision"].as_str().unwrap(),
    ];
    let result = read_json(profile.run(&open));
    assert_eq!(result["schema_version"], 2);
    assert_eq!(result["destination"], "local");
    assert_eq!(result["resource"], "review");
    assert_eq!(result["revision"], inspected["revision"]);
    assert_eq!(result["connect_allowed"], serde_json::json!([]));
    assert_eq!(result["browser_access"]["artifact_comment"], true);
    assert!(result["browser_url"].is_string());
    let id = result["id"].as_str().unwrap();
    for command in ["submissions", "threads"] {
        let list = read_json(profile.run(&[command, "list", id, "--local", "--agent"]));
        assert_eq!(list["review"], id);
        assert_eq!(list[command], serde_json::json!([]));
    }
    success(profile.run(&["stop"]));
    let reopened =
        read_json(profile.run(&["open", "--review", id, "--local", "--no-browser", "--json"]));
    assert_eq!(reopened["review_id"], id);
    assert_eq!(reopened["revision"], result["revision"]);
    fs::write(&path, "<p>Changed</p>").unwrap();
    let failed = profile.run(&open);
    assert!(!failed.status.success());
    assert!(failed.stdout.is_empty());
    let error: Value = serde_json::from_slice(&failed.stderr).unwrap();
    assert!(
        error["error"]["message"]
            .as_str()
            .unwrap()
            .contains("revision")
    );
}

#[test]
fn canvas_handoff_survives_an_owner_restart_and_an_older_command_spelling() {
    let profile = Profile(tempfile::tempdir().unwrap());
    let board = read_json(profile.run(&["board", "create", "Planning", "--local"]));
    let id = board["id"].as_str().unwrap();
    success(profile.run(&["stop"]));
    let opened = read_json(profile.run(&["canvas", "open", id, "--local", "--agent"]));
    assert_eq!(opened["id"], id);
    assert_eq!(opened["resource"], "canvas");
    assert_eq!(opened["browser_access"]["artifact_comment"], true);
    assert_eq!(opened["board_url_access"]["artifact_comment"], false);
    let new = read_json(profile.run(&["canvas", "new", "--local", "--agent"]));
    assert_eq!(new["schema_version"], 2);
    assert_ne!(new["id"], id);
    let list = read_json(profile.run(&["canvas", "list", "--local", "--agent"]));
    assert_eq!(list["canvases"].as_array().unwrap().len(), 2);
    let state = read_json(profile.run(&["canvas", "show", id, "--local", "--agent"]));
    assert_eq!(state["title"], "Planning");
    assert_eq!(state["destination"], "local");
}

#[test]
fn saved_server_never_authorizes_an_agent_upload() {
    let profile = Profile(tempfile::tempdir().unwrap());
    let missing = profile.run(&["review", "list", "--agent"]);
    assert!(!missing.status.success());
    let error: Value = serde_json::from_slice(&missing.stderr).unwrap();
    assert_eq!(error["error"]["code"], "REMOTE_REQUIRED");
    success(profile.run(&["default", "set", "--remote", "https://example.org"]));
    let settings = read_json(profile.run(&["default", "show", "--agent"]));
    assert_eq!(settings["destination"], "remote");
    let failed = profile.run(&["open", "report.html", "--agent"]);
    assert!(!failed.status.success());
    assert!(failed.stdout.is_empty());
    let error: Value = serde_json::from_slice(&failed.stderr).unwrap();
    assert_eq!(error["error"]["code"], "DESTINATION_REQUIRED");
}
