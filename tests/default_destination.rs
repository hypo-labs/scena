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
    cmd.env("SCENA_CONFIG", dir.join("config.toml"))
        .env("SCENA_PROFILE", dir.join("profile"))
        .env_remove("SCENA_REMOTE")
        .env_remove("SCENA_AUTOMATION_TOKEN_FILE")
        .env_remove("SCENA_BOARD_LINK");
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
            .env("SCENA_PROFILE", dir.join("other"))
            .env("SCENA_REMOTE", "https://unrelated.example"),
    );
    serde_json::from_slice(&output.stdout).unwrap()
}

#[test]
fn preference_crosses_processes_and_profiles_and_preserves_other_sections() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let path = dir.join("config.toml");
    assert_eq!(show(dir), json!({"destination":null}));
    assert!(!path.exists());
    let original = "# My settings\n[notifications]\nsystem = true # keep\n[other]\nfuture = 3\n[start]\nextra = 'ok'\n";
    fs::write(&path, original).unwrap();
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
    assert!(!fs::read_to_string(&path).unwrap().contains(&id));
    assert!(fails(cli(dir).args(["start", "--json"])).contains("--tailscale"));
    success(cli(dir).args(["default", "clear"]));
    assert_eq!(show(dir), json!({"destination":null}));
    assert_eq!(fs::read_to_string(&path).unwrap(), original);
    assert!(!dir.join("other").exists());
}

#[test]
fn reject_conflicts_and_secrets_without_replacing_config_or_printing_credentials() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    success(cli(dir).args(["default", "set", "--local"]));
    let path = dir.join("config.toml");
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
        "[start",
        "[start]\ndestination='local'\nremote='https://example.org'",
        "[start]\ndestination='remote'\nremote='https://alice:SECRET@example.org'",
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
        let invalid = "http://public.example";
        assert!(
            fails(
                cli(dir)
                    .args(["start", "--json"])
                    .env("SCENA_REMOTE", invalid)
            )
            .contains("private HTTP")
        );
        success(
            cli(dir)
                .args(["start", "--json", "--local"])
                .env("SCENA_REMOTE", invalid),
        );
        success(cli(dir).args(["default", "set", "--remote", &origin]));
        for args in [
            &["start", "--json"][..],
            &["start", "--headless"],
            &["start"],
        ] {
            assert!(fails(cli(dir).args(args)).contains("confirm publication"));
        }
        assert!(fails(cli(dir).args(["list", "--json"])).contains("missing --remote"));
        let reopened = success(cli(dir).args(["open", "--review", id, "--json", "--no-browser"]));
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
    let path = dir.join("config.toml");
    fs::write(&path, "[notifications]\nsystem = true\n").unwrap();
    lock.unlock().unwrap();
    assert!(child.wait().unwrap().success());
    assert_eq!(show(dir), json!({"destination":"local"}));
    assert!(fs::read_to_string(path).unwrap().contains("system = true"));
}
