use serde_json::Value;
use std::{fs, net::TcpListener, process::Command};

fn cli() -> Command {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_scena"));
    cmd.env_remove("SCENA_REMOTE")
        .env_remove("SCENA_AUTOMATION_TOKEN_FILE");
    cmd
}

#[test]
fn private_plan_matches_fixed_compose_without_auth_or_ambient_overrides() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("stack");
    let mut cmd = cli();
    cmd.args([
        "hosted",
        "setup",
        "--private-ip",
        "100.80.1.2",
        "--accept-full-access",
        "--app-port",
        "9100",
        "--preview-port",
        "9101",
        "--json",
        "--output",
    ])
    .arg(&path)
    .env("PATH", "")
    .env("PRIVATE_IP", "0.0.0.0");
    let generated = cmd.output().unwrap();
    assert!(generated.status.success(), "{:?}", generated);
    let plan: Value = serde_json::from_slice(&generated.stdout).unwrap();
    assert_eq!(plan["mode"], "private");
    assert!(plan.get("callback_url").is_none());
    assert_eq!(plan["app_url"], "http://100.80.1.2:9100");
    assert_eq!(plan["preview_origin"], "http://100.80.1.2:9101");
    assert_eq!(fs::read_dir(&path).unwrap().count(), 1);
    let file = fs::read_to_string(path.join("compose.yaml")).unwrap();
    for value in [
        "100.80.1.2:9100:8787",
        "100.80.1.2:9101:8787",
        "scena-data:/data",
    ] {
        assert!(file.contains(value));
    }
    assert!(!file.contains('$') && !file.contains("auth.json"));
    assert!(!cmd.output().unwrap().status.success());
}

#[test]
fn refuse_public_mixed_unconfirmed_or_occupied_private_deployments() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("stack");
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port().to_string();
    for args in [
        vec!["--private-ip", "127.0.0.1"],
        vec!["--private-ip", "0.0.0.0", "--accept-full-access"],
        vec!["--private-ip", "8.8.8.8", "--accept-full-access"],
        vec![
            "--private-ip",
            "192.168.1.1",
            "--accept-full-access",
            "--app",
            "example.org",
        ],
        vec![
            "--private-ip",
            "127.0.0.1",
            "--accept-full-access",
            "--app-port",
            "8788",
        ],
        vec![
            "--private-ip",
            "127.0.0.1",
            "--accept-full-access",
            "--preview-port",
            "0",
        ],
        vec![
            "--private-ip",
            "127.0.0.1",
            "--accept-full-access",
            "--target",
            "fly",
        ],
        vec![
            "--private-ip",
            "127.0.0.1",
            "--accept-full-access",
            "--deploy",
            "--app-port",
            &port,
        ],
    ] {
        let result = cli()
            .args(["hosted", "setup", "--headless", "--output"])
            .arg(&path)
            .args(&args)
            .env("PATH", "")
            .output()
            .unwrap();
        assert!(!result.status.success(), "{args:?}");
        if args.contains(&"--deploy") {
            assert!(String::from_utf8_lossy(&result.stderr).contains("cannot bind"));
        }
        assert!(!path.exists());
    }
    assert!(
        cli()
            .args([
                "hosted",
                "setup",
                "--headless",
                "--private-ip",
                "10.1.2.3",
                "--accept-full-access",
                "--deploy",
                "--dry-run",
                "--output"
            ])
            .arg(&path)
            .env("PATH", "")
            .output()
            .unwrap()
            .status
            .success()
    );
    assert!(!path.exists());
}

#[test]
fn start_requires_explicit_scope_without_a_terminal() {
    let dir = tempfile::tempdir().unwrap();
    for args in [
        vec![],
        vec!["--ip", "0.0.0.0"],
        vec!["--local", "--write"],
        vec!["--remote", "http://example.com"],
        vec!["--local", "--remote", "http://127.0.0.1"],
    ] {
        let result = cli()
            .env("SCENA_CONFIG", dir.path().join("config.toml"))
            .args(["start", "--headless"])
            .args(&args)
            .env("SCENA_PROFILE", dir.path().join("profile"))
            .output()
            .unwrap();
        assert!(!result.status.success(), "{args:?}");
    }
}

#[test]
fn start_sample_and_share_one_review_without_exposing_the_owner() {
    let dir = tempfile::tempdir().unwrap();
    let run = |args: &[&str]| {
        cli()
            .env("SCENA_PROFILE", dir.path().join("profile"))
            .args(args)
            .output()
            .unwrap()
    };
    let local = run(&["start", "--local", "--headless", "--json"]);
    let shared = run(&["start", "--ip", "127.0.0.1", "--headless", "--json"]);
    let check = || {
        assert!(local.status.success(), "{local:?}");
        assert!(shared.status.success(), "{shared:?}");
        let local: Value = serde_json::from_slice(&local.stdout).unwrap();
        let link: Value = serde_json::from_slice(&shared.stdout).unwrap();
        let url = url::Url::parse(link["ip_url"].as_str().unwrap()).unwrap();
        assert!(url.fragment().is_none() && link.get("launcher_url").is_none());
        let get = |path: &str| {
            use std::io::{Read, Write};
            let mut stream =
                std::net::TcpStream::connect(("127.0.0.1", url.port().unwrap())).unwrap();
            write!(
                stream,
                "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n",
                url.port().unwrap()
            )
            .unwrap();
            let mut result = String::new();
            stream.read_to_string(&mut result).unwrap();
            result
        };
        assert!(get(url.path()).starts_with("HTTP/1.1 200"));
        assert!(get("/owner").starts_with("HTTP/1.1 404"));
        assert!(
            get(&format!(
                "/reviews/{}",
                local["review_id"].as_str().unwrap()
            ))
            .starts_with("HTTP/1.1 404")
        );
    };
    let result = std::panic::catch_unwind(check);
    run(&["stop"]);
    result.unwrap();
}

#[test]
fn interface_discovery_only_suggests_private_ipv4() {
    let output = cli()
        .args(["hosted", "interfaces", "--json"])
        .env("PATH", "")
        .output()
        .unwrap();
    assert!(output.status.success());
    let choices: Vec<Value> = serde_json::from_slice(&output.stdout).unwrap();
    for item in choices {
        let ip: std::net::Ipv4Addr = item["ip"].as_str().unwrap().parse().unwrap();
        assert!(
            ip.is_loopback() || ip.is_private() || matches!(ip.octets(), [100, 64..=127, _, _])
        );
        assert!(!item["name"].as_str().unwrap().is_empty());
    }
}
