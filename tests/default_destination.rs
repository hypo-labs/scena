use serde_json::{Value, json};
use std::{
    fs,
    net::TcpListener,
    os::unix::fs::PermissionsExt,
    path::Path,
    process::{Command, Output},
};

fn cli(dir: &Path) -> Command {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_scena"));
    cmd.env("SCENA_CONFIG", dir.join("config.json"))
        .env("SCENA_PROFILE", dir.join("profile"))
        .env_remove("SCENA_AUTOMATION_TOKEN_FILE")
        .env_remove("SCENA_BOARD_LINK")
        .env("SCENA_NO_BROWSER", "1");
    cmd
}

fn success(cmd: &mut Command) -> Output {
    let result = cmd.output().unwrap();
    assert!(result.status.success(), "{result:?}");
    result
}

fn fails(cmd: &mut Command) -> String {
    let result = cmd.output().unwrap();
    assert!(!result.status.success(), "{result:?}");
    String::from_utf8(result.stderr).unwrap()
}

fn show(dir: &Path) -> Value {
    let output = success(
        cli(dir)
            .args(["default", "show", "--json"])
            .env("SCENA_PROFILE", dir.join("other")),
    );
    serde_json::from_slice(&output.stdout).unwrap()
}

#[test]
fn preference_crosses_processes_and_profiles_and_preserves_other_sections() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let path = dir.join("config.json");
    assert_eq!(show(dir), json!({"destination":null}));
    assert!(!path.exists());
    let original = json!({
        "notifications": {"system": true},
        "other": {"future": 3},
        "default": {"extra": "ok"}
    });
    fs::write(&path, original.to_string()).unwrap();
    let id = uuid::Uuid::new_v4().to_string();
    success(cli(dir).args([
        "default",
        "set",
        "--remote",
        "https://Reviews.example:443/",
        "--organization",
        &id,
    ]));
    assert_eq!(
        show(dir),
        json!({"destination":"remote","remote":"https://reviews.example","organization":id})
    );
    assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o077, 0);
    success(cli(dir).args(["default", "set", "--tailscale"]));
    assert_eq!(show(dir), json!({"destination":"tailscale"}));
    let saved: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(
        saved["default"],
        json!({"destination": "tailscale", "extra": "ok"})
    );
    assert!(fails(cli(dir).args(["start", "--json"])).contains("--tailscale"));
    success(cli(dir).args(["default", "clear"]));
    assert_eq!(show(dir), json!({"destination":null}));
    assert_eq!(
        serde_json::from_slice::<Value>(&fs::read(&path).unwrap()).unwrap(),
        original
    );
    assert!(!dir.join("other").exists());
}

#[test]
fn reject_conflicts_and_secrets_without_replacing_config_or_printing_credentials() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    success(cli(dir).args(["default", "set", "--local"]));
    let path = dir.join("config.json");
    let before = fs::read(&path).unwrap();
    for args in [
        &[][..],
        &["--local", "--tailscale"],
        &["--local", "--remote", "https://example.org"],
        &["--remote", "https://alice:SECRET@example.org"],
        &["--remote", "https://example.org/?token=SECRET"],
        &["--remote", "https://example.org/#SECRET"],
        &["--remote", "https://example.org/SECRET/.."],
        &["--remote", "http://example.org"],
        &[
            "--local",
            "--organization",
            "00000000-0000-0000-0000-000000000000",
        ],
    ] {
        let stderr = fails(cli(dir).args(["default", "set"]).args(args));
        assert!(!stderr.contains("SECRET"));
        assert_eq!(fs::read(&path).unwrap(), before);
    }
    for invalid in [
        "{",
        "[]",
        "null",
        r#"{"default":false}"#,
        r#"{"default":{"destination":"local","remote":"https://example.org"}}"#,
        r#"{"default":{"destination":"remote","remote":"https://alice:SECRET@example.org"}}"#,
        r#"{"default":{"destination":null}}"#,
        r#"{"default":{"destination":"local","destination":"remote","remote":"https://example.org"}}"#,
        r#"{"default":{"destination":"remote","remote":"https://example.org","organization":"invalid"}}"#,
    ] {
        fs::write(&path, invalid).unwrap();
        for args in [
            &["default", "show", "--json"][..],
            &["default", "set", "--local"],
            &["default", "clear"],
            &["start", "--json"],
        ] {
            assert!(!fails(cli(dir).args(args)).contains("SECRET"));
            assert_eq!(fs::read_to_string(&path).unwrap(), invalid);
        }
    }
}

#[test]
fn start_honors_precedence_and_never_publishes_from_a_saved_destination_alone() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let local = || {
        success(cli(dir).args(["default", "set", "--local"]));
        let result = success(cli(dir).args(["start", "--json"]));
        let review: Value = serde_json::from_slice(&result.stdout).unwrap();
        let id = review["review_id"].as_str().unwrap();
        for args in [&["--local"][..], &["--ip", "127.0.0.1"], &["--tailscale"]] {
            assert!(
                fails(
                    cli(dir)
                        .args(["--remote", "http://public.example", "start", "--json"])
                        .args(args)
                )
                .contains("conflicts")
            );
        }
        assert!(
            fails(cli(dir).args(["start", "--json", "--remote", "http://public.example"]))
                .contains("private HTTP")
        );
        success(cli(dir).args(["default", "set", "--remote", &origin]));
        for args in [
            &["start", "--json"][..],
            &["start", "--headless"],
            &["start"],
        ] {
            assert!(fails(cli(dir).args(args)).contains("confirm publication"));
        }
        let artifact = dir.join("artifact.html");
        fs::write(&artifact, "<h1>Example</h1>").unwrap();
        assert!(
            fails(cli(dir).args(["open", "--json"]).arg(&artifact)).contains("confirm publication")
        );
        let reopened =
            success(cli(dir).args(["--local", "open", "--review", id, "--json", "--no-browser"]));
        let reopened: Value = serde_json::from_slice(&reopened.stdout).unwrap();
        assert_eq!(reopened["review_id"], id);
        success(cli(dir).args(["start", "--local", "--json"]));
        assert_eq!(show(dir), json!({"destination":"remote","remote":origin}));
        assert_eq!(
            listener.accept().unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
    };
    let result = std::panic::catch_unwind(local);
    cli(dir).arg("stop").output().unwrap();
    result.unwrap();
}

#[test]
fn setting_a_default_uses_the_same_lock_as_notification_changes() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let lock = fs::File::open(dir).unwrap();
    lock.lock().unwrap();
    let mut child = cli(dir)
        .args(["default", "set", "--local"])
        .stdout(std::process::Stdio::null())
        .spawn()
        .unwrap();
    // Simulate a notification update already holding the shared directory lock.
    let path = dir.join("config.json");
    fs::write(&path, r#"{"notifications":{"system":true}}"#).unwrap();
    lock.unlock().unwrap();
    assert!(child.wait().unwrap().success());
    assert_eq!(show(dir), json!({"destination":"local"}));
    assert_eq!(
        serde_json::from_slice::<Value>(&fs::read(path).unwrap()).unwrap(),
        json!({"default": {"destination": "local"}, "notifications": {"system": true}})
    );
}

#[test]
fn normal_commands_share_the_saved_hosted_destination() {
    use std::{
        net::TcpStream,
        process::{Child, Stdio},
        thread,
        time::Duration,
    };

    struct Server(Child);
    impl Drop for Server {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let data = dir.join("hosted");
    let socket = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = socket.local_addr().unwrap();
    let origin = format!("http://{address}");
    let preview = TcpListener::bind("127.0.0.1:0").unwrap();
    let preview_origin = format!("http://{}", preview.local_addr().unwrap());
    drop(socket);
    let mut server = Server(
        cli(dir)
            .args([
                "serve",
                "--listen",
                &address.to_string(),
                "--public-url",
                &origin,
                "--preview-origin",
                &preview_origin,
                "--data-dir",
            ])
            .arg(&data)
            .stdout(Stdio::null())
            .spawn()
            .unwrap(),
    );
    for _ in 0..100 {
        if TcpStream::connect(address).is_ok() {
            break;
        }
        assert!(server.0.try_wait().unwrap().is_none());
        thread::sleep(Duration::from_millis(20));
    }
    assert!(TcpStream::connect(address).is_ok());

    let artifact = dir.join("artifact.html");
    fs::write(
        &artifact,
        "<!doctype html><title>Example</title><h1>Example</h1>",
    )
    .unwrap();
    let value =
        |cmd: &mut Command| -> Value { serde_json::from_slice(&success(cmd).stdout).unwrap() };
    success(cli(dir).args(["default", "set", "--remote", &origin]));
    let test = || {
        let published = value(cli(dir).args(["publish", "--json"]).arg(&artifact));
        let id = published["review_id"].as_str().unwrap();
        assert_eq!(published["review_url"], format!("{origin}/reviews/{id}"));
        let reopened = value(cli(dir).args(["open", "--review", id, "--json", "--no-browser"]));
        assert_eq!(reopened["review_url"], published["review_url"]);
        let listed = value(cli(dir).args(["list", "--json"]));
        assert_eq!(listed.as_array().unwrap().len(), 1);

        let reopened = value(cli(dir).args(["open", "--review", id, "--agent"]));
        assert_eq!(reopened["destination"], "remote");
        assert_eq!(reopened["id"], id);
        assert_eq!(reopened["browser_access"]["role"], "server-dependent");
        let agent_list = value(cli(dir).args(["review", "list", "--agent"]));
        assert_eq!(agent_list["reviews"], listed);
        let exported = success(cli(dir).args(["review", "export", id]));
        assert_eq!(exported.stdout, fs::read(&artifact).unwrap());
        assert!(
            fails(
                cli(dir)
                    .args(["open", "--remote", &origin, "--deny-connect", "--agent"])
                    .arg(&artifact)
            )
            .contains("connection permissions")
        );

        let board = value(cli(dir).args(["board", "create", "Hosted board"]));
        let board_id = board["id"].as_str().unwrap();
        assert_eq!(board["board_url"], format!("{origin}/boards/{board_id}"));
        let boards = value(cli(dir).args(["board", "list"]));
        assert_eq!(boards.as_array().unwrap().len(), 1);
        assert!(
            fails(
                cli(dir)
                    .args(["board", "add", board_id, "--x", "0", "--y", "0"])
                    .arg(&artifact)
            )
            .contains("confirm publication")
        );
        assert_eq!(
            value(cli(dir).args(["list", "--json"]))
                .as_array()
                .unwrap()
                .len(),
            1
        );

        let added = value(cli(dir).args(["board", "add", board_id, id, "--x", "0", "--y", "0"]));
        assert_eq!(added["board"]["objects"][0]["review"], id);

        let local = value(cli(dir).args(["--local", "board", "create", "Local board"]));
        let local_id = local["id"].as_str().unwrap();
        assert!(local["launcher_url"].is_string());
        let boards = value(cli(dir).args(["board", "list", "--local"]));
        assert_eq!(boards.as_array().unwrap().len(), 1);
        let copied = value(cli(dir).args(["board", "publish", local_id]));
        assert!(copied["board_url"].as_str().unwrap().starts_with(&origin));

        let canvas = value(cli(dir).args(["canvas", "new", "Planning", "--agent"]));
        assert_eq!(canvas["destination"], "remote");
        assert_eq!(canvas["browser_access"]["role"], "server-dependent");
        let hosted_id = canvas["id"].as_str().unwrap();
        assert!(
            fails(
                cli(dir)
                    .args([
                        "canvas", "add", hosted_id, "--x", "0", "--y", "0", "--agent"
                    ])
                    .arg(&artifact)
            )
            .contains("DESTINATION_REQUIRED")
        );
        let closed = TcpListener::bind("127.0.0.1:0").unwrap();
        let different = format!("http://{}", closed.local_addr().unwrap());
        success(cli(dir).args(["default", "set", "--remote", &different]));
        let explicit = value(
            cli(dir)
                .args(["--remote", &origin, "open", "--json", "--no-browser"])
                .arg(&artifact),
        );
        assert!(
            explicit["review_url"]
                .as_str()
                .unwrap()
                .starts_with(&origin)
        );
        assert_eq!(
            show(dir),
            json!({"destination": "remote", "remote": different})
        );
        assert!(
            fails(
                cli(dir)
                    .args(["board", "add", board_id, "--x", "0", "--y", "0"])
                    .arg(&artifact)
            )
            .contains("confirm publication")
        );
        success(cli(dir).args(["default", "clear"]));
        assert!(fails(cli(dir).args(["list", "--json"])).contains("missing --remote"));
    };
    let result = std::panic::catch_unwind(test);
    cli(dir).arg("stop").output().unwrap();
    result.unwrap();
}

#[test]
fn unscoped_automation_tokens_require_an_explicit_remote() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let origin = format!("https://{}", listener.local_addr().unwrap());
    success(cli(dir).args(["default", "set", "--remote", &origin]));
    let artifact = dir.join("artifact.html");
    fs::write(&artifact, "<h1>Example</h1>").unwrap();
    let id = uuid::Uuid::new_v4().to_string();
    // An absent token file proves the destination is rejected before the token
    // is even read, let alone sent to the configured instance.
    let run = |args: &[&str]| {
        let mut cmd = cli(dir);
        cmd.env("SCENA_AUTOMATION_TOKEN_FILE", dir.join("missing-token"))
            .args(args);
        cmd
    };
    let artifact = artifact.to_str().unwrap();
    for args in [
        &["list", "--json"][..],
        &["publish", artifact, "--json"],
        &["start", "--headless"],
        &["open", artifact, "--json"],
        &["open", "--review", &id, "--json"],
        &["board", "create", "Hosted board"],
        &["board", "list"],
        &["board", "add", &id, artifact, "--x", "0", "--y", "0"],
        &["board", "requests", "dispatch", &id, "--session", &id],
        &["threads", "list", &id],
        &["threads", "watch", &id],
        &["auth", "status"],
        &["org", "list"],
        &["export", &id],
        &["hosted", "first-review", "--organization", &id],
    ] {
        let message = fails(&mut run(args));
        assert!(
            message.contains("requires an explicit --remote"),
            "{args:?}: {message}"
        );
        assert!(!message.contains("reading automation token"), "{message}");
    }

    // Explicit remote selection permits credential reading; the missing file
    // fails here without any network access.
    assert!(
        fails(&mut run(&["list", "--json", "--remote", &origin]))
            .contains("reading automation token metadata")
    );

    let test = || {
        success(&mut run(&[
            "open",
            artifact,
            "--local",
            "--json",
            "--no-browser",
        ]));
        success(&mut run(&["board", "create", "Local board", "--local"]));
        success(&mut run(&["start", "--local", "--json"]));
        success(cli(dir).args(["default", "clear"]));
        assert!(fails(&mut run(&["list", "--json"])).contains("requires an explicit --remote"));
        success(&mut run(&[
            "board",
            "create",
            "Local board without a saved default",
        ]));
    };
    let result = std::panic::catch_unwind(test);
    cli(dir).arg("stop").output().unwrap();
    result.unwrap();
    assert_eq!(
        listener.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
}
