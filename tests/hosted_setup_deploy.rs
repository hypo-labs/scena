mod support;

use serde_json::Value;
use std::{
    fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::{Command, Output},
};

const SECRET: &str = "test-fixture-secret";

const DOCKER_STUB: &str = r#"#!/bin/sh
set -eu
if env | grep -E '^(SCENA_|COMPOSE_)' >/dev/null; then exit 31; fi
printf '%s\n' "$*" >> "$DOCKER_TRACE"
if [ "$1" = context ]; then
    printf '%s\n' "${MOCK_ENDPOINT:-unix:///test/docker.sock}"
    exit 0
fi
[ "$1" = --host ] && [ "$2" = unix:///test/docker.sock ]
shift 2
case "$*" in
    "volume ls"*) [ "${MOCK_COLLISION:-}" = yes ] && printf 'existing-volume\n' ;;
    "compose "*"config --quiet") [ -f .env ] && [ -f compose.yaml ] ;;
    "compose "*"up --wait --wait-timeout 90 --pull missing")
        if [ "${MOCK_UNHEALTHY:-}" = yes ]; then
            cat secrets/oidc-client-secret
            cat secrets/oidc-client-secret >&2
            exit 42
        fi ;;
esac
exit 0
"#;

struct Fixture {
    root: tempfile::TempDir,
    output: PathBuf,
    secret: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let output = root.path().join("new-stack");
        let secret = root.path().join("client-secret");
        fs::write(&secret, format!("{SECRET}\n")).unwrap();
        mode(&secret, 0o600);
        let docker = root.path().join("docker");
        fs::write(&docker, DOCKER_STUB).unwrap();
        mode(&docker, 0o700);
        Self {
            root,
            output,
            secret,
        }
    }

    fn setup(&self) -> Command {
        let mut cli = support::command(env!("CARGO_BIN_EXE_scena"));
        let path = std::env::join_paths(
            [self.root.path().to_owned()]
                .into_iter()
                .chain(std::env::split_paths(&std::env::var_os("PATH").unwrap())),
        )
        .unwrap();
        cli.args([
            "hosted",
            "setup",
            "--deploy",
            "--json",
            "--app",
            "reviews.example.test",
            "--preview",
            "preview.example.test",
            "--issuer",
            "https://id.example.test",
            "--client-id",
            "test-client",
            "--image",
            "scena:local-build",
            "--secret-file",
        ])
        .arg(&self.secret)
        .arg("--output")
        .arg(&self.output)
        .env("PATH", path)
        .env("DOCKER_TRACE", self.root.path().join("docker-trace"))
        .env("COMPOSE_PROJECT_NAME", "unrelated")
        .env("COMPOSE_FILE", "/unrelated.yaml")
        .env("COMPOSE_PROFILES", "unrelated")
        .env("COMPOSE_ENV_FILES", "/unrelated.env")
        .env("SCENA_IMAGE", "wrong:image");
        cli
    }

    fn trace(&self) -> String {
        fs::read_to_string(self.root.path().join("docker-trace")).unwrap()
    }
}

fn mode(path: &Path, value: u32) {
    fs::set_permissions(path, fs::Permissions::from_mode(value)).unwrap();
}

fn assert_no_secret(output: &Output) {
    for bytes in [&output.stdout, &output.stderr] {
        assert!(!String::from_utf8_lossy(bytes).contains(SECRET));
    }
}

#[test]
fn deploys_new_project_and_uses_explicit_configuration() {
    let fixture = Fixture::new();
    let result = fixture.setup().arg("--external-proxy").output().unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    assert_no_secret(&result);
    let plan: Value = serde_json::from_slice(&result.stdout).unwrap();
    assert_eq!(plan["status"], "healthy");
    assert_eq!(plan["proxy"], "external");
    assert_eq!(plan["image"], "scena:local-build");
    let project = plan["project_name"].as_str().unwrap();
    let env = fs::read_to_string(fixture.output.join(".env")).unwrap();
    assert!(env.contains(&format!("COMPOSE_PROJECT_NAME={project}")));
    assert!(env.contains("SCENA_IMAGE=scena:local-build"));
    let trace = fixture.trace();
    assert!(trace.contains(&format!(
        "--project-name {project} --file compose.yaml --file compose.external.yaml config --quiet"
    )));
    let config = trace.find("config --quiet").unwrap();
    let helper = trace
        .find("run --rm --pull missing --network none")
        .unwrap();
    let up = trace
        .find("up --wait --wait-timeout 90 --pull missing")
        .unwrap();
    assert!(config < helper && helper < up);
    assert!(trace.contains("--entrypoint /bin/sh scena:local-build"));
    assert!(trace.contains("target=/setup-auth.json"));
    assert!(trace.contains("target=/setup-secrets"));
    assert!(!trace.contains(SECRET));
    assert!(!trace.contains(fixture.secret.to_str().unwrap()));
    assert_eq!(
        fs::metadata(&fixture.output).unwrap().permissions().mode() & 0o777,
        0o700
    );
    let copied = fixture.output.join("secrets/oidc-client-secret");
    assert_eq!(
        fs::read(&copied).unwrap(),
        fs::read(&fixture.secret).unwrap()
    );
    assert_eq!(
        fs::metadata(copied).unwrap().permissions().mode() & 0o777,
        0o600
    );
}

#[test]
fn dry_run_skips_docker_and_credential_inputs() {
    let fixture = Fixture::new();
    fs::remove_file(&fixture.secret).unwrap();
    let result = fixture
        .setup()
        .args([
            "--dry-run",
            "--bind-ip",
            "::1",
            "--ca-file",
            "/does-not-exist",
        ])
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    let plan: Value = serde_json::from_slice(&result.stdout).unwrap();
    assert_eq!(plan["status"], "planned");
    assert_eq!(plan["bind_ip"], "::1");
    assert_eq!(plan["deploy"], true);
    assert!(!fixture.output.exists());
    assert!(!fixture.root.path().join("docker-trace").exists());
}

#[test]
fn rejects_collisions_remote_docker_and_exposed_secrets() {
    let fixture = Fixture::new();
    for (key, value, error) in [
        ("MOCK_COLLISION", "yes", "already has resources"),
        (
            "MOCK_ENDPOINT",
            "ssh://example.test",
            "requires a local Docker Unix socket",
        ),
    ] {
        let result = fixture.setup().env(key, value).output().unwrap();
        assert!(!result.status.success());
        assert!(String::from_utf8_lossy(&result.stderr).contains(error));
        assert!(!fixture.output.exists());
    }
    mode(&fixture.secret, 0o644);
    let result = fixture.setup().output().unwrap();
    assert!(!result.status.success());
    assert!(String::from_utf8_lossy(&result.stderr).contains("no group or other permissions"));
    assert!(!fixture.output.exists());
}

#[test]
fn retains_bundle_and_hides_subprocess_output_if_health_check_fails() {
    let fixture = Fixture::new();
    let result = fixture
        .setup()
        .env("MOCK_UNHEALTHY", "yes")
        .output()
        .unwrap();
    assert!(!result.status.success());
    assert!(String::from_utf8_lossy(&result.stderr).contains("waiting for a healthy Scena server"));
    assert!(fixture.output.join("compose.yaml").is_file());
    assert_no_secret(&result);
}
