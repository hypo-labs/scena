mod support;

use std::process::Command;
use std::{fs, os::unix::fs::PermissionsExt};

fn hosted() -> Command {
    let mut cli = support::command(env!("CARGO_BIN_EXE_scena"));
    cli.arg("hosted");
    cli
}

fn check<'a>(report: &'a serde_json::Value, name: &str) -> &'a serde_json::Value {
    report["checks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|check| check["name"] == name)
        .unwrap()
}

#[test]
fn doctor_reports_bootstrap_without_creating_or_changing_storage() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path().join("data");
    let doctor = || {
        hosted()
            .args(["doctor", "--json", "--data-dir"])
            .arg(&dir)
            .output()
            .unwrap()
    };
    let missing = doctor();
    assert!(!missing.status.success());
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&missing.stdout).unwrap()["ok"],
        false
    );
    assert!(!dir.exists());
    for _ in 0..2 {
        assert!(
            hosted()
                .args(["init", "--data-dir"])
                .arg(&dir)
                .status()
                .unwrap()
                .success()
        );
    }
    let database = dir.join("reviews.sqlite3");
    let before = std::fs::read(&database).unwrap();
    let result = doctor();
    assert!(result.status.success());
    let json: serde_json::Value = serde_json::from_slice(&result.stdout).unwrap();
    assert_eq!(json["ok"], true);
    assert_eq!(check(&json, "administrator")["status"], "warn");
    assert_eq!(check(&json, "sqlite_integrity")["status"], "pass");
    assert_eq!(check(&json, "sqlite_foreign_keys")["status"], "pass");
    assert_eq!(check(&json, "backup")["status"], "warn");
    assert_eq!(std::fs::read(database).unwrap(), before);
}

#[test]
fn doctor_checks_a_snapshot_in_place_and_rejects_corrupt_or_incomplete_files() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path().join("data");
    let snapshot = root.path().join("snapshot.sqlite3");
    assert!(
        hosted()
            .args(["init", "--data-dir"])
            .arg(&dir)
            .status()
            .unwrap()
            .success()
    );
    assert!(
        hosted()
            .args(["backup", "--data-dir"])
            .arg(&dir)
            .arg("--backup")
            .arg(&snapshot)
            .status()
            .unwrap()
            .success()
    );
    let doctor = || {
        let output = hosted()
            .args(["doctor", "--json", "--backup"])
            .arg(&snapshot)
            .output()
            .unwrap();
        let json: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
        let passed = output.status.success();
        assert_eq!(json["ok"], passed);
        assert_eq!(
            check(&json, "backup")["status"],
            if passed { "pass" } else { "fail" }
        );
        passed
    };
    let bytes = fs::read(&snapshot).unwrap();
    fs::set_permissions(&snapshot, fs::Permissions::from_mode(0o400)).unwrap();
    assert!(doctor());
    assert_eq!(fs::read(&snapshot).unwrap(), bytes);
    assert_eq!(fs::read_dir(root.path()).unwrap().count(), 2);

    let journal = root.path().join("snapshot.sqlite3-wal");
    fs::write(&journal, b"stale journal").unwrap();
    assert!(!doctor());
    fs::remove_file(journal).unwrap();
    fs::set_permissions(&snapshot, fs::Permissions::from_mode(0o600)).unwrap();
    fs::write(&snapshot, b"not a database").unwrap();
    assert!(!doctor());
}

#[test]
fn doctor_omits_private_config_values_from_errors() {
    let root = tempfile::tempdir().unwrap();
    let config = root.path().join("auth.json");
    let value = "PRIVATE_CONFIGURATION_FIXTURE";
    fs::write(&config, format!(r#"{{"unexpected": "{value}"}}"#)).unwrap();
    let output = hosted()
        .args([
            "doctor",
            "--json",
            "--public-url",
            "https://one.test",
            "--preview-origin",
            "https://two.test",
            "--auth-config",
        ])
        .arg(config)
        .env("SSL_CERT_FILE", root.path().join("missing.pem"))
        .output()
        .unwrap();
    assert!(!output.status.success());
    let json: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(check(&json, "oidc_discovery")["status"], "fail");
    for stream in [output.stdout, output.stderr] {
        assert!(!String::from_utf8_lossy(&stream).contains(value));
    }
}

#[test]
fn diagnostics_require_a_complete_pair_of_distinct_https_hosts() {
    for args in [
        vec![],
        vec!["--public-url", "https://one.test"],
        vec!["--preview-origin", "https://two.test"],
        vec!["--auth-config", "auth.json"],
        vec!["--review", "00000000-0000-0000-0000-000000000001"],
        vec![
            "--public-url",
            "https://one.test",
            "--preview-origin",
            "https://one.test:9443",
        ],
        vec![
            "--public-url",
            "http://one.test",
            "--preview-origin",
            "https://two.test",
        ],
    ] {
        assert!(
            !hosted()
                .arg("doctor")
                .args(args)
                .output()
                .unwrap()
                .status
                .success()
        );
    }
}

#[test]
fn json_includes_configuration_failures_and_keeps_local_results() {
    let root = tempfile::tempdir().unwrap();
    for (preview, name) in [("https://one.test", "origins"), ("https://two.test", "tls")] {
        let output = hosted()
            .args([
                "doctor",
                "--json",
                "--public-url",
                "https://one.test",
                "--preview-origin",
                preview,
                "--data-dir",
            ])
            .arg(root.path())
            .env("SSL_CERT_FILE", root.path().join("missing.pem"))
            .output()
            .unwrap();
        assert!(!output.status.success());
        let json: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(json["ok"], false);
        assert_eq!(json["checks"][0]["name"], "storage");
        assert_eq!(json["checks"][1]["name"], name);
        assert_eq!(json["checks"][1]["status"], "fail");
    }
}

#[test]
fn first_review_requires_one_explicit_destination() {
    for args in [
        vec![],
        vec!["--json"],
        vec![
            "--create-organization",
            "Example",
            "--organization",
            "6d74b6b5-70f7-46c1-9a16-364cad23f997",
        ],
    ] {
        let out = hosted().arg("first-review").args(args).output().unwrap();
        assert_eq!(out.status.code(), Some(2));
    }
}

#[test]
fn private_doctor_reports_connection_failures_in_a_fresh_cli_process() {
    // Hold two non-listening sockets so the kernel rejects connections on our own ports.
    let reserve = || {
        let socket = tokio::net::TcpSocket::new_v4().unwrap();
        socket.bind("127.0.0.1:0".parse().unwrap()).unwrap();
        socket
    };
    let app = reserve();
    let preview = reserve();
    let result = hosted()
        .args([
            "doctor",
            "--json",
            "--private-ip",
            "127.0.0.1",
            "--app-port",
        ])
        .arg(app.local_addr().unwrap().port().to_string())
        .arg("--preview-port")
        .arg(preview.local_addr().unwrap().port().to_string())
        .output()
        .unwrap();
    assert!(!result.status.success());
    let report: serde_json::Value = serde_json::from_slice(&result.stdout).unwrap();
    assert_eq!(check(&report, "app_ready")["status"], "fail");
    assert_eq!(check(&report, "preview_ready")["status"], "fail");
}
