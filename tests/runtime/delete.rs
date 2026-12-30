use super::*;

fn run(p: &Profile, args: &[&str]) -> Output {
    p.cmd().args(args).output().unwrap()
}

fn success(output: Output) -> Value {
    assert!(output.status.success(), "{output:?}");
    serde_json::from_slice(&output.stdout).unwrap()
}

fn board(p: &Profile, destination: &[&str]) -> String {
    let output = p
        .cmd()
        .args(destination)
        .args(["canvas", "new", "Canvas", "--agent"])
        .output()
        .unwrap();
    success(output)["id"].as_str().unwrap().to_owned()
}

#[test]
fn local_delete_requires_confirmation_and_explicit_destination_and_preserves_unselected_items() {
    let p = Profile::new();
    let source = p.fixture();
    let keep_source = source.with_file_name("keep.html");
    fs::copy(&source, &keep_source).unwrap();
    let original = fs::read(&source).unwrap();
    let (host, path) = url(p.open(&source));
    let (_, keep_path) = url(p.open(&keep_source));
    let review = path.strip_prefix("/reviews/").unwrap();
    let keep_review = keep_path.strip_prefix("/reviews/").unwrap();
    let canvas = board(&p, &["--local"]);
    let keep_canvas = board(&p, &["--local"]);
    let add = run(
        &p,
        &[
            "canvas",
            "add",
            &keep_canvas,
            review,
            "--x",
            "0",
            "--y",
            "0",
            "--local",
        ],
    );
    assert!(add.status.success(), "{add:?}");
    let get_status = |path: &str| request(&host, "GET", path, &host, "").0;
    let review_api = format!("/api{path}");
    let canvas_api = format!("/api/boards/{canvas}");
    assert!(
        run(&p, &["default", "set", "--remote", "https://example.org"])
            .status
            .success()
    );
    for args in [
        &["delete", "--local", "--review", review][..],
        &["delete", "--dry-run", "--review", review],
        &["delete", "--yes", "--review", review],
        &["delete", "--local", "--yes"],
        &[
            "delete", "--local", "--yes", "--review", review, "--canvas", "invalid",
        ],
        &[
            "delete",
            "--local",
            "--yes",
            "--dry-run",
            "--review",
            review,
        ],
        &["delete", "--remote", "", "--yes", "--review", review],
    ] {
        let output = run(&p, args);
        assert!(!output.status.success(), "{args:?}: {output:?}");
    }
    let preview = success(run(
        &p,
        &[
            "delete",
            "--local",
            "--dry-run",
            "--agent",
            "--review",
            review,
            "--review",
            review,
            "--canvas",
            &canvas,
        ],
    ));
    assert_eq!(preview["destination"], "local");
    assert_eq!(preview["dry_run"], true);
    assert_eq!(
        preview["items"],
        json!([
            {"resource":"review","id":review,"status":"planned"},
            {"resource":"canvas","id":canvas,"status":"planned"}
        ])
    );
    assert!(get_status(&review_api).contains("200 OK"));
    assert!(get_status(&canvas_api).contains("200 OK"));

    let missing = uuid::Uuid::new_v4().to_string();
    let output = run(
        &p,
        &[
            "delete", "--local", "--yes", "--json", "--review", &missing, "--review", review,
            "--review", review, "--canvas", &canvas,
        ],
    );
    assert!(!output.status.success(), "{output:?}");
    let result: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(result["items"].as_array().unwrap().len(), 3);
    assert_eq!(result["items"][0]["status"], "failed");
    assert!(
        result["items"][0]["error"]
            .as_str()
            .unwrap()
            .contains("404")
    );
    assert_eq!(result["items"][1]["status"], "deleted");
    assert_eq!(result["items"][2]["status"], "deleted");
    assert!(get_status(&review_api).contains("404 Not Found"));
    assert!(get_status(&canvas_api).contains("404 Not Found"));
    assert!(get_status(&format!("/api{keep_path}")).contains("200 OK"));
    let snapshot: Value =
        serde_json::from_str(&get(&host, &format!("/api/boards/{keep_canvas}")).1).unwrap();
    assert_eq!(snapshot["objects"], json!([]));
    assert_eq!(fs::read(&source).unwrap(), original);
    assert_eq!(fs::read(&keep_source).unwrap(), original);
    fs::write(&source, "<p>Saved after deletion</p>").unwrap();
    let reopened = success(run(
        &p,
        &["open", "--review", keep_review, "--local", "--agent"],
    ));
    assert_eq!(reopened["id"], keep_review);
    let reviews: Value = serde_json::from_str(&get(&host, "/api/reviews").1).unwrap();
    assert_eq!(reviews.as_array().unwrap().len(), 1);
    assert_eq!(reviews[0]["review"], keep_review);
    let output = run(
        &p,
        &["delete", "--local", "--yes", "--canvas", &keep_canvas],
    );
    assert!(output.status.success(), "{output:?}");
    assert!(
        String::from_utf8_lossy(&output.stdout).contains(&format!("deleted canvas {keep_canvas}"))
    );
}

#[test]
fn hosted_delete_uses_management_routes_and_keeps_local_original() {
    let p = Profile::new();
    let source = p.fixture();
    let (local_host, local_path) = url(p.open(&source));
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap().to_string();
    drop(listener);
    let remote = format!("http://{address}");
    let mut server = Foreground(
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
    for _ in 0..150 {
        if TcpStream::connect(&address).is_ok() {
            break;
        }
        assert!(server.0.try_wait().unwrap().is_none());
        thread::sleep(Duration::from_millis(20));
    }
    let published = success(run(
        &p,
        &[
            "publish",
            source.to_str().unwrap(),
            "--remote",
            &remote,
            "--agent",
        ],
    ));
    let review = published["id"].as_str().unwrap();
    let canvas = board(&p, &["--remote", &remote]);
    let keep_canvas = board(&p, &["--remote", &remote]);
    let api = format!("/api/reviews/{review}");
    assert!(
        request(&address, "POST", &format!("{api}/delete"), &address, "")
            .0
            .contains("403 Forbidden")
    );
    let preview = success(run(
        &p,
        &[
            "delete",
            "--dry-run",
            "--remote",
            &remote,
            "--review",
            review,
            "--canvas",
            &canvas,
            "--json",
        ],
    ));
    assert_eq!(preview["remote"], remote);
    assert!(get(&address, &api).0.contains("200 OK"));
    let result = success(run(
        &p,
        &[
            "delete", "--yes", "--remote", &remote, "--review", review, "--canvas", &canvas,
            "--json",
        ],
    ));
    assert_eq!(
        result["items"],
        json!([
            {"resource":"review","id":review,"status":"deleted"},
            {"resource":"canvas","id":canvas,"status":"deleted"}
        ])
    );
    assert!(
        request(&address, "GET", &api, &address, "")
            .0
            .contains("404 Not Found")
    );
    assert!(
        request(
            &address,
            "GET",
            &format!("/api/boards/{canvas}"),
            &address,
            ""
        )
        .0
        .contains("404 Not Found")
    );
    assert!(
        get(&address, &format!("/api/boards/{keep_canvas}"))
            .0
            .contains("200 OK")
    );
    assert!(
        get(&local_host, &format!("/api{local_path}"))
            .0
            .contains("200 OK")
    );
    assert!(source.exists());
}

#[test]
fn preview_and_invalid_remote_never_contact_server_and_non_204_is_failure() {
    let p = Profile::new();
    let id = uuid::Uuid::new_v4().to_string();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let remote = format!("http://{}", listener.local_addr().unwrap());
    for invalid in [
        format!("{remote}/wrong"),
        format!("{remote}/?token=SECRET"),
        remote.replace("http://", "http://user:SECRET@"),
    ] {
        let output = run(
            &p,
            &["delete", "--yes", "--remote", &invalid, "--review", &id],
        );
        assert!(!output.status.success());
        assert!(!String::from_utf8_lossy(&output.stderr).contains("SECRET"));
    }
    success(run(
        &p,
        &[
            "delete",
            "--dry-run",
            "--remote",
            &remote,
            "--review",
            &id,
            "--json",
        ],
    ));
    assert_eq!(
        listener.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
    assert!(!p.record().exists());
    let mut child = p
        .cmd()
        .args([
            "delete", "--yes", "--remote", &remote, "--review", &id, "--json",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    mock_delete_response(
        &listener,
        &mut child,
        &remote,
        &format!("/api/reviews/{id}/delete"),
        Some(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"),
    );
    let output = child.wait_with_output().unwrap();
    assert!(!output.status.success(), "{output:?}");
    let result: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(result["items"][0]["status"], "failed");
    assert!(
        result["items"][0]["error"]
            .as_str()
            .unwrap()
            .contains("200")
    );
}

fn mock_delete_response(
    listener: &TcpListener,
    child: &mut Child,
    remote: &str,
    path: &str,
    response: Option<&[u8]>,
) {
    let mut socket = accept_cli(listener, child);
    let request = read_headers(&socket);
    assert!(request.starts_with(&format!("POST {path} HTTP/1.1")));
    assert!(
        request
            .to_lowercase()
            .contains(&format!("origin: {remote}"))
    );
    if let Some(response) = response {
        socket.write_all(response).unwrap();
    }
}

fn accept_cli(listener: &TcpListener, child: &mut Child) -> TcpStream {
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    let socket = loop {
        match listener.accept() {
            Ok((socket, _)) => break socket,
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                assert!(child.try_wait().unwrap().is_none());
                if std::time::Instant::now() > deadline {
                    child.kill().unwrap();
                    child.wait().unwrap();
                    panic!("delete request did not arrive");
                }
                thread::sleep(Duration::from_millis(10));
            }
            Err(error) => panic!("{error}"),
        }
    };
    socket
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    socket
}

fn read_headers(socket: &TcpStream) -> String {
    let mut request = String::new();
    let mut reader = BufReader::new(socket);
    loop {
        let mut line = String::new();
        assert_ne!(reader.read_line(&mut line).unwrap(), 0);
        if line == "\r\n" {
            break;
        }
        request.push_str(&line);
    }
    request
}

#[test]
fn unconfirmed_responses_are_unknown_and_later_items_are_attempted() {
    let p = Profile::new();
    let review = uuid::Uuid::new_v4().to_string();
    let gateway_timeout = uuid::Uuid::new_v4().to_string();
    let forbidden = uuid::Uuid::new_v4().to_string();
    let canvas = uuid::Uuid::new_v4().to_string();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let remote = format!("http://{}", listener.local_addr().unwrap());
    let mut child = p
        .cmd()
        .args([
            "delete",
            "--yes",
            "--remote",
            &remote,
            "--review",
            &review,
            "--review",
            &gateway_timeout,
            "--review",
            &forbidden,
            "--canvas",
            &canvas,
            "--json",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    // Receive the POST, then close the connection without acknowledging it.
    // The client cannot determine whether the server committed the operation.
    mock_delete_response(
        &listener,
        &mut child,
        &remote,
        &format!("/api/reviews/{review}/delete"),
        None,
    );
    mock_delete_response(
        &listener,
        &mut child,
        &remote,
        &format!("/api/reviews/{gateway_timeout}/delete"),
        Some(b"HTTP/1.1 504 Gateway Timeout\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"),
    );
    mock_delete_response(
        &listener,
        &mut child,
        &remote,
        &format!("/api/reviews/{forbidden}/delete"),
        Some(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"),
    );
    mock_delete_response(
        &listener,
        &mut child,
        &remote,
        &format!("/api/boards/{canvas}/delete"),
        Some(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n"),
    );
    let output = child.wait_with_output().unwrap();
    assert!(!output.status.success(), "{output:?}");
    let result: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(result["items"][0]["status"], "unknown");
    assert!(
        result["items"][0]["error"]
            .as_str()
            .unwrap()
            .contains("before retrying")
    );
    assert_eq!(result["items"][1]["status"], "unknown");
    let proxy_error = result["items"][1]["error"].as_str().unwrap();
    assert!(proxy_error.contains("504"));
    assert!(proxy_error.contains("before retrying"));
    assert_eq!(result["items"][2]["status"], "failed");
    assert!(
        result["items"][2]["error"]
            .as_str()
            .unwrap()
            .contains("403")
    );
    assert_eq!(
        result["items"][3],
        json!({"resource":"canvas","id":canvas,"status":"deleted"})
    );
}

#[test]
fn local_dropped_response_reports_unknown_in_human_output() {
    use sha2::{Digest, Sha256};

    let p = Profile::new();
    let review = uuid::Uuid::new_v4().to_string();
    let token = uuid::Uuid::new_v4().to_string();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let profile = p.dir.path().join("private");
    fs::create_dir(&profile).unwrap();
    fs::set_permissions(&profile, fs::Permissions::from_mode(0o700)).unwrap();
    fs::write(
        p.record(),
        json!({"port":listener.local_addr().unwrap().port(),"token":token}).to_string(),
    )
    .unwrap();
    let mut child = p
        .cmd()
        .args(["delete", "--local", "--yes", "--review", &review])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let prove = |socket: &mut TcpStream| {
        let request = read_headers(socket);
        let nonce = request
            .lines()
            .next()
            .unwrap()
            .strip_prefix("GET /owner/identity/")
            .unwrap()
            .strip_suffix(" HTTP/1.1")
            .unwrap();
        let proof = format!(
            "{:x}",
            Sha256::digest(format!("scena-owner/{nonce}/{token}"))
        );
        write!(
            socket,
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{proof}",
            proof.len()
        )
        .unwrap();
    };
    // The first connection discovers the owner. The second verifies the
    // listener again before it sends the authenticated deletion request.
    let mut discovery = accept_cli(&listener, &mut child);
    prove(&mut discovery);
    drop(discovery);
    let mut socket = accept_cli(&listener, &mut child);
    prove(&mut socket);
    let request = read_headers(&socket);
    assert!(request.starts_with(&format!("POST /api/reviews/{review}/delete HTTP/1.1")));
    assert!(request.contains(&format!("authorization: Bearer {token}")));
    drop(socket);
    drop(listener);
    let output = child.wait_with_output().unwrap();
    assert!(!output.status.success(), "{output:?}");
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(
        stdout.contains(&format!("unknown review {review}")),
        "{stdout}"
    );
    assert!(stdout.contains("before retrying"));
}
