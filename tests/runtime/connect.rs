use super::*;

#[test]
fn local_external_access_requires_explicit_revision_scoped_permission() {
    let p = Profile::new();
    let source = p.dir.path().join("weather.html");
    let html = r#"<meta name="scena:connect" content="https://api.example.com">
        <meta name="scena:connect" content="https://second.example.com"><p>Weather</p>"#;
    fs::write(&source, html).unwrap();
    let discover = p
        .cmd()
        .args(["connect", "--json"])
        .arg(&source)
        .output()
        .unwrap();
    assert!(discover.status.success());
    assert!(!p.record().exists());
    let declared: Value = serde_json::from_slice(&discover.stdout).unwrap();
    assert_eq!(
        declared["connect_requested"],
        json!(["https://api.example.com", "https://second.example.com"])
    );

    let opened = p
        .cmd()
        .args(["start", "--local", "--headless", "--no-browser", "--json"])
        .arg(&source)
        .output()
        .unwrap();
    assert!(opened.status.success(), "{:?}", opened);
    let metadata: Value = serde_json::from_slice(&opened.stdout).unwrap();
    assert_eq!(metadata["connect_requested"], declared["connect_requested"]);
    assert_eq!(metadata["connect_allowed"], json!([]));
    let url = url::Url::parse(metadata["review_url"].as_str().unwrap()).unwrap();
    let host = url.authority();
    let path = url.path();
    let before = snapshot(host, path);
    assert!(before["connect"].is_null());
    let iframe = "Sec-Fetch-Dest: iframe\r\nSec-Fetch-Site: same-origin\r\n";
    let preview = |path: &str| request(host, "GET", path, host, iframe);
    assert!(
        preview(before["preview"].as_str().unwrap())
            .0
            .contains("connect-src 'none'")
    );

    let digest = declared["revision"].as_str().unwrap();
    let allow = |origin: &str| {
        p.cmd()
            .args([
                "open",
                "--json",
                "--no-browser",
                "--allow-connect",
                origin,
                "--expect-revision",
                digest,
            ])
            .arg(&source)
            .output()
            .unwrap()
    };
    assert!(!allow("https://undeclared.example").status.success());
    let allowed = allow("https://api.example.com");
    assert!(allowed.status.success(), "{:?}", allowed);
    let metadata: Value = serde_json::from_slice(&allowed.stdout).unwrap();
    assert_eq!(
        metadata["connect_allowed"],
        json!(["https://api.example.com"])
    );
    let current = snapshot(host, path);
    assert_eq!(
        current["connect"]["origins"],
        json!(["https://api.example.com"])
    );
    let online = current["connect"]["preview"].as_str().unwrap();
    let offline = current["preview"].as_str().unwrap();
    let head = preview(online).0;
    assert!(
        head.contains("connect-src https://api.example.com;"),
        "{head}"
    );
    assert!(head.contains("sandbox allow-scripts;"));
    assert!(head.contains("script-src 'unsafe-inline';"));
    assert!(preview(offline).0.contains("connect-src 'none'"));
    assert!(
        preview(&format!("{offline}&connect=true"))
            .0
            .starts_with("HTTP/1.1 403")
    );
    assert!(
        request(host, "GET", online, host, "")
            .0
            .starts_with("HTTP/1.1 403")
    );

    let thumbnail: Value =
        serde_json::from_str(&get(host, &format!("/api{path}/thumbnail")).1).unwrap();
    assert_eq!(thumbnail["url"], current["preview"]);
    let revoke = p
        .cmd()
        .args([
            "open",
            "--review",
            metadata["review_id"].as_str().unwrap(),
            "--deny-connect",
            "--json",
            "--no-browser",
        ])
        .output()
        .unwrap();
    assert!(revoke.status.success(), "{:?}", revoke);
    assert!(snapshot(host, path)["connect"].is_null());
    assert!(preview(online).0.starts_with("HTTP/1.1 403"));
    assert!(allow("https://api.example.com").status.success());
    let again = snapshot(host, path);
    assert_ne!(again["connect"]["id"], current["connect"]["id"]);
    assert!(preview(online).0.starts_with("HTTP/1.1 403"));
    let new_online = again["connect"]["preview"].as_str().unwrap();

    // A different artifact with identical bytes has its own permissions.
    let other = p.dir.path().join("other.html");
    fs::write(&other, html).unwrap();
    let (_, other_path) = super::url(p.open(&other));
    assert!(snapshot(host, &other_path)["connect"].is_null());

    // Even a revision with the same declarations needs new approval.
    replace(&source, format!("{html}<p>Changed</p>"));
    let changed = wait_snapshot(host, path, |s| s["revision"] != again["revision"]);
    assert!(changed["connect"].is_null());
    assert!(preview(new_online).0.starts_with("HTTP/1.1 403"));
    let stale = allow("https://api.example.com");
    assert!(!stale.status.success());
    assert!(String::from_utf8_lossy(&stale.stderr).contains("artifact revision changed"));
    let review_id = metadata["review_id"].as_str().unwrap();
    for args in [
        vec!["start", "--local", "--headless", source.to_str().unwrap()],
        vec!["open", "--review", review_id],
    ] {
        let result = p
            .cmd()
            .args(args)
            .args([
                "--json",
                "--no-browser",
                "--allow-connect",
                "https://api.example.com",
                "--expect-revision",
                digest,
            ])
            .output()
            .unwrap();
        assert!(!result.status.success(), "{result:?}");
        assert!(String::from_utf8_lossy(&result.stderr).contains("artifact revision changed"));
        assert!(snapshot(host, path)["connect"].is_null());
    }
    let approved = p
        .cmd()
        .args([
            "open",
            "--review",
            review_id,
            "--json",
            "--no-browser",
            "--allow-connect",
            "https://api.example.com",
            "--expect-revision",
            changed["revision"].as_str().unwrap(),
        ])
        .output()
        .unwrap();
    assert!(approved.status.success(), "{approved:?}");
    assert_eq!(
        snapshot(host, path)["connect"]["origins"],
        json!(["https://api.example.com"])
    );
    // Returning to previously approved bytes must not resurrect the grant.
    replace(&source, html);
    let reverted = wait_snapshot(host, path, |s| s["revision"] == again["revision"]);
    assert!(reverted["connect"].is_null());
}

#[test]
fn hosted_publish_and_start_require_the_expected_revision_when_supplied() {
    let p = Profile::new();
    let source = p.dir.path().join("weather.html");
    let html = r#"<meta name="scena:connect" content="https://api.example.com"><p>Weather</p>"#;
    fs::write(&source, html).unwrap();
    let discover = || {
        let result = p
            .cmd()
            .args(["connect", "--json"])
            .arg(&source)
            .output()
            .unwrap();
        assert!(result.status.success(), "{result:?}");
        serde_json::from_slice::<Value>(&result.stdout).unwrap()
    };
    let declared = discover();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap().to_string();
    drop(listener);
    let remote = format!("http://{address}");
    let _server = Foreground(
        p.cmd()
            .args([
                "serve",
                "--listen",
                &address,
                "--public-url",
                &remote,
                "--preview-origin",
                "http://127.0.0.1:1",
                "--data-dir",
            ])
            .arg(p.dir.path().join("hosted"))
            .spawn()
            .unwrap(),
    );
    for _ in 0..100 {
        if TcpStream::connect(&address).is_ok() {
            break;
        }
        thread::sleep(Duration::from_millis(50));
    }
    let publish = |command, revision: &Value| {
        let mut cmd = p.cmd();
        cmd.args(["--remote", &remote, command]);
        if command == "start" {
            cmd.arg("--headless");
        }
        cmd.arg(&source)
            .args([
                "--json",
                "--allow-connect",
                "https://api.example.com",
                "--expect-revision",
                revision.as_str().unwrap(),
            ])
            .output()
            .unwrap()
    };
    replace(&source, format!("{html}<p>Changed</p>"));
    for command in ["publish", "start"] {
        let stale = publish(command, &declared["revision"]);
        assert!(!stale.status.success(), "{stale:?}");
        assert!(String::from_utf8_lossy(&stale.stderr).contains("artifact revision changed"));
    }
    let reviews: Value = serde_json::from_str(&get(&address, "/api/reviews").1).unwrap();
    assert_eq!(reviews, json!([]));
    let changed = discover();
    for command in ["publish", "start"] {
        let accepted = publish(command, &changed["revision"]);
        assert!(accepted.status.success(), "{accepted:?}");
        let result: Value = serde_json::from_slice(&accepted.stdout).unwrap();
        assert_eq!(result["revision"], changed["revision"]);
        assert_eq!(result["browser_url"], result["review_url"]);
        assert_eq!(result["browser_access"]["role"], "server-dependent");
        assert!(result["browser_access"]["artifact_comment"].is_null());
        assert_eq!(
            result["connect_allowed"],
            json!(["https://api.example.com"])
        );
    }
    let text = p
        .cmd()
        .args(["--remote", &remote, "publish"])
        .arg(&source)
        .output()
        .unwrap();
    assert!(text.status.success());
    let stdout = String::from_utf8(text.stdout).unwrap();
    assert_eq!(stdout.lines().count(), 4);
    assert!(
        stdout
            .lines()
            .last()
            .unwrap()
            .starts_with(&format!("Review URL {remote}/reviews/"))
    );
    assert!(
        String::from_utf8_lossy(&text.stderr)
            .contains("Browser access depends on the server and browser account.")
    );
}
