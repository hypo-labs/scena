mod support;

use serde_json::Value;
use std::{fs, path::Path};

fn generate(dir: &Path, args: &[&str]) -> std::process::Output {
    support::command(env!("CARGO_BIN_EXE_scena"))
        .args([
            "hosted",
            "setup",
            "--app",
            "preview.example.org",
            "--preview",
            "html.team.test",
            "--client-id",
            "demo",
            "--issuer",
            "https://accounts.google.com",
            "--image",
            "ghcr.io/example/scena:v1.2.3",
            "--json",
            "--output",
        ])
        .arg(dir)
        .args(args)
        .output()
        .unwrap()
}

#[test]
fn standalone_fly_bundle_matches_its_own_secret_and_image_paths() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("fly");
    let result = generate(
        &dir,
        &["--target", "fly", "--fly-app", "iad", "--region", "gru"],
    );
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    for name in ["fly.toml", "fly-prepare.toml"] {
        let config = fs::read_to_string(dir.join(name)).unwrap();
        for value in ["iad", "gru", "ghcr.io/example/scena:v1.2.3"] {
            assert!(config.contains(value));
        }
        assert!(!config.contains("scena-example"));
    }
    let config = fs::read_to_string(dir.join("fly.toml")).unwrap();
    assert!(config.contains(r#"SCENA_PUBLIC_URL = "https://preview.example.org""#));
    assert!(config.contains(r#"SCENA_PREVIEW_ORIGIN = "https://html.team.test""#));
    assert!(config.contains(r#"app = "iad""#));
    assert!(config.contains(r#"primary_region = "gru""#));
    let auth: Value = serde_json::from_slice(&fs::read(dir.join("auth.json")).unwrap()).unwrap();
    assert_eq!(
        auth["providers"][0]["client_secret_file"],
        "/mnt/scena/secrets/google-client-secret"
    );
    assert!(!dir.join("compose.yaml").exists());
}

#[test]
fn portainer_uses_the_requested_proxy_and_both_https_hosts() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("stack");
    let result = generate(
        &dir,
        &["--target", "portainer", "--proxy-network", "shared-proxy"],
    );
    assert!(result.status.success());
    let env = fs::read_to_string(dir.join(".env")).unwrap();
    for line in [
        "SCENA_IMAGE=ghcr.io/example/scena:v1.2.3",
        "SCENA_PROXY_NETWORK=shared-proxy",
        "SCENA_PUBLIC_URL=https://preview.example.org",
        "SCENA_PREVIEW_ORIGIN=https://html.team.test",
    ] {
        assert!(env.lines().any(|entry| entry == line));
    }
    assert!(
        fs::read_to_string(dir.join("compose.yaml"))
            .unwrap()
            .contains("SCENA_PROXY_NETWORK")
    );
    assert!(!dir.join("Caddyfile").exists());
}

#[test]
fn reject_mixed_targets_and_template_injection_before_writing() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("stack");
    for args in [
        vec![
            "--target",
            "fly",
            "--fly-app",
            "bad\"name",
            "--region",
            "gru",
        ],
        vec!["--target", "portainer", "--proxy-network", "n\nX=1"],
        vec!["--target", "portainer", "--proxy-network", "n", "--deploy"],
        vec!["--target", "compose", "--fly-app", "app"],
    ] {
        assert!(!generate(&dir, &args).status.success());
        assert!(!dir.exists());
    }
}
