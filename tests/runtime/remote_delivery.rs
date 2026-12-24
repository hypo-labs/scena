use super::*;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::time::timeout;
use uuid::Uuid;

#[tokio::test]
async fn remote_delivery_survives_restart_and_waits_for_a_local_consumer() {
    let p = Profile::new();
    let socket = TcpListener::bind("127.0.0.1:0").unwrap();
    let host = socket.local_addr().unwrap().to_string();
    let origin = format!("http://{host}");
    let preview = format!("http://localhost:{}", socket.local_addr().unwrap().port());
    drop(socket);
    let serve = || {
        let mut server = Foreground(
            p.cmd()
                .args([
                    "serve",
                    "--listen",
                    &host,
                    "--public-url",
                    &origin,
                    "--preview-origin",
                    &preview,
                    "--data-dir",
                ])
                .arg(p.dir.path().join("hosted"))
                .spawn()
                .unwrap(),
        );
        for _ in 0..150 {
            if TcpStream::connect(&host).is_ok() {
                return server;
            }
            assert!(server.0.try_wait().unwrap().is_none());
            thread::sleep(Duration::from_millis(20));
        }
        panic!("hosted server did not start")
    };
    let first_server = serve();
    let json_headers = "Content-Type: application/json\r\n";
    let published = post_json(
        &host,
        "/api/publish",
        json_headers,
        &json!({"title":"Remote","html":"<h1 data-scena-anchor='heading'>Hello</h1>"}),
        200,
    );
    let review = published["review_id"].as_str().unwrap();
    let path = format!("/reviews/{review}");
    let send = |body: &str, active: bool| {
        let input = json!({"attempt":Uuid::new_v4(),"revision":published["revision"],"body":body,"send_to_agent":active,
            "target":{"anchor":"heading","label":"Hello","quote":"Hello","before":"","after":"","truncated":false}});
        let route = format!("/api{path}/threads");
        let posted = post_json(&host, &route, json_headers, &input, 200);
        assert_eq!(post_json(&host, &route, json_headers, &input, 200), posted);
        format!("{review}/{}", posted["thread"].as_str().unwrap())
    };
    let pending = |reference: &str| {
        post_json(
            &host,
            &format!("/api/threads/{reference}/pending"),
            json_headers,
            &json!(null),
            200,
        )
    };
    let ordinary = send("For discussion", false);
    assert_eq!(pending(&ordinary), false);
    let first = send("First", true);
    let second = send("Second", true);
    drop(first_server);
    let _restarted = serve();
    assert!(
        p.cmd()
            .args(["default", "set", "--remote", &origin])
            .status()
            .unwrap()
            .success()
    );
    let mut watcher = tokio::process::Command::from(p.cmd())
        .args(["threads", "watch", review, "--follow"])
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut lines = BufReader::new(watcher.stdout.take().unwrap()).lines();
    for reference in [&first, &second] {
        let line = timeout(Duration::from_secs(5), lines.next_line())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&line).unwrap(),
            json!({"schema_version":1,"thread":reference})
        );
        assert!(
            timeout(Duration::from_millis(200), lines.next_line())
                .await
                .is_err()
        );
        if reference == &first {
            for _ in 0..2 {
                assert!(
                    p.cmd()
                        .args(["--remote", &origin, "threads", "ack", reference])
                        .status()
                        .unwrap()
                        .success()
                );
            }
        }
    }
    watcher.kill().await.unwrap();
    assert_eq!(pending(&first), false);
    assert_eq!(pending(&second), true);

    // A failed local command leaves the same delivery ready for another worker.
    let dispatch = |args: &[&str]| {
        let mut command = tokio::process::Command::from(p.cmd());
        command
            .args(["threads", "dispatch", review])
            .args(args)
            .kill_on_drop(true);
        command
    };
    let failed = timeout(Duration::from_secs(8), dispatch(&["--", "false"]).output())
        .await
        .unwrap()
        .unwrap();
    assert!(!failed.status.success());
    assert!(String::from_utf8_lossy(&failed.stderr).contains("still pending"));
    assert_eq!(pending(&second), true);
    let mut worker = dispatch(&[
        "--",
        "sh",
        "-c",
        r#"grep -q Second && printf 'Handled remotely'"#,
    ])
    .spawn()
    .unwrap();
    let result = wait_snapshot(&host, &path, |snapshot| {
        snapshot["threads"][2]["replies"][0]["body"] == "Handled remotely"
    });
    assert_eq!(result["threads"][2]["replies"][0]["actor"]["role"], "agent");
    assert_eq!(pending(&second), false);
    worker.kill().await.unwrap();
    // A detached worker keeps the selected server, even after the default changes.
    let session = Uuid::new_v4().to_string();
    let executable = p.dir.path().join("codex");
    let log = p.dir.path().join("queued");
    fs::write(&executable, "#!/bin/sh\nprintf '%s\\n' \"$@\" > queued\n").unwrap();
    fs::set_permissions(&executable, fs::Permissions::from_mode(0o700)).unwrap();
    let worker = dispatch(&["--agent", "codex", "--session", &session, "--background"])
        .env("PATH", p.dir.path())
        .env("XDG_STATE_HOME", p.dir.path().join("state"))
        .output()
        .await
        .unwrap();
    assert!(
        worker.status.success(),
        "{}",
        String::from_utf8_lossy(&worker.stderr)
    );
    let output = String::from_utf8(worker.stdout).unwrap();
    let pid = output
        .lines()
        .next()
        .unwrap()
        .strip_prefix("Dispatcher ")
        .unwrap();
    let cleared = p
        .cmd()
        .args(["default", "set", "--local"])
        .status()
        .unwrap();
    let third = send("Keep this text out of session instructions", true);
    for _ in 0..100 {
        if log.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    let stopped = Command::new("kill").args(["-TERM", pid]).status().unwrap();
    assert!(cleared.success() && stopped.success());
    let instructions = fs::read_to_string(log).unwrap();
    assert!(instructions.contains(&format!("--thread\n{session}\n")));
    assert!(instructions.contains(&format!("--remote '{origin}' threads show {third}")));
    assert!(instructions.contains(&format!("--remote '{origin}' threads ack {third}")));
    assert!(!instructions.contains("Keep this text"));
    // Retrying an interrupted session uses the same attempt as the first reply.
    let attempt = third.split_once('/').unwrap().1;
    assert!(instructions.contains(&format!(
        "--remote '{origin}' threads reply {third} --attempt {attempt} "
    )));
    for _ in 0..2 {
        let reply = p
            .cmd()
            .args([
                "--remote",
                &origin,
                "threads",
                "reply",
                &third,
                "--attempt",
                attempt,
                "--body",
                "Reviewed in session",
            ])
            .output()
            .unwrap();
        assert!(
            reply.status.success(),
            "{}",
            String::from_utf8_lossy(&reply.stderr)
        );
    }
    let snapshot = snapshot(&host, &path);
    assert_eq!(
        snapshot["threads"][3]["replies"].as_array().unwrap().len(),
        1
    );
    assert_eq!(pending(&third), true);
    assert!(!p.record().exists());
}

// Script the response to each request, including changes while "show" waits
// for a browser observation. Unexpected requests fail instead of looping.
async fn scripted_threads(
    p: &Profile,
    args: &[&str],
    script: Vec<(String, u16, String)>,
) -> Output {
    use axum::{
        Router,
        http::{StatusCode, Uri},
    };
    use std::sync::{Arc, Mutex};

    let expected: Vec<_> = script
        .iter()
        .map(|(path, _, _)| format!("POST {path}"))
        .collect();
    let requests = Arc::new(Mutex::new(Vec::new()));
    let captured = requests.clone();
    let router = Router::new().fallback(move |method: axum::http::Method, uri: Uri| {
        let mut paths = captured.lock().unwrap();
        let step = script.get(paths.len()).cloned();
        paths.push(format!("{method} {uri}"));
        async move {
            match step {
                Some((_, code, body)) => (StatusCode::from_u16(code).unwrap(), body),
                None => (StatusCode::BAD_REQUEST, String::new()),
            }
        }
    });
    let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", socket.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(socket, router).await.unwrap() });
    let output = timeout(
        Duration::from_secs(5),
        tokio::process::Command::from(p.cmd())
            .args(["--remote", &origin, "threads"])
            .args(args)
            .kill_on_drop(true)
            .output(),
    )
    .await
    .unwrap()
    .unwrap();
    server.abort();
    assert_eq!(
        *requests.lock().unwrap(),
        expected,
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    output
}

#[tokio::test]
async fn watch_retries_empty_polls_and_preserves_the_ack_cursor() {
    let p = Profile::new();
    let (review, thread) = (Uuid::new_v4(), Uuid::new_v4());
    let watch = format!("/api/reviews/{review}/threads/watch");
    let waiting = format!("{watch}?waiting_for_ack={thread}");
    let event = json!({"schema_version":1,"thread":format!("{review}/{thread}")});
    let output = scripted_threads(
        &p,
        &["watch", &review.to_string(), "--follow"],
        vec![
            (watch.clone(), 204, String::new()),
            (watch, 200, event.to_string()),
            (waiting.clone(), 204, String::new()),
            // A server that ignores the cursor must not cause duplicate deliveries.
            (waiting, 200, event.to_string()),
        ],
    )
    .await;
    assert!(!output.status.success());
    assert!(
        String::from_utf8_lossy(&output.stderr).contains("does not support --follow"),
        "{output:?}"
    );
    assert_eq!(
        serde_json::from_slice::<Value>(&output.stdout).unwrap(),
        event
    );
}

#[tokio::test]
async fn watch_rejects_malformed_foreign_and_unsupported_deliveries_without_output() {
    let p = Profile::new();
    let (review, thread) = (Uuid::new_v4(), Uuid::new_v4());
    let watch = format!("/api/reviews/{review}/threads/watch");
    for (delivery, message) in [
        (
            json!({"schema_version": 1,"thread":thread}),
            "expected <review>/<thread>",
        ),
        (
            json!({"schema_version": 1,"thread":format!("{}/{thread}", Uuid::new_v4())}),
            "unexpected review delivery",
        ),
        (
            json!({"schema_version": 2,"thread":format!("{review}/{thread}")}),
            "unexpected review delivery",
        ),
    ] {
        let output = scripted_threads(
            &p,
            &["watch", &review.to_string()],
            vec![(watch.clone(), 200, delivery.to_string())],
        )
        .await;
        assert_eq!(output.status.code(), Some(1), "{output:?}");
        assert!(
            String::from_utf8_lossy(&output.stderr).contains(message),
            "{output:?}"
        );
        assert!(output.stdout.is_empty(), "{delivery}");
    }
}

async fn expect_no_dispatch(
    p: &Profile,
    review: Uuid,
    thread: Uuid,
    context: Value,
    recheck: Option<(u16, &'static str)>,
) {
    let watch = format!("/api/reviews/{review}/threads/watch");
    let show = format!("/api/threads/{review}/{thread}");
    let pending = format!("{show}/pending");
    let reference = json!({"schema_version":1,"thread":format!("{review}/{thread}")});
    let mut script = vec![
        (format!("{watch}?check=true"), 204, String::new()),
        (watch.clone(), 200, reference.to_string()),
        (pending.clone(), 200, "true".to_owned()),
        (show, 200, context.to_string()),
    ];
    if let Some((code, body)) = recheck {
        script.push((pending, code, body.to_owned()));
        if (code, body) == (200, "false") {
            // The request was already handled. The worker should ask for the next one.
            script.push((watch, 410, String::new()));
        }
    }
    let output = scripted_threads(
        p,
        &[
            "dispatch",
            &review.to_string(),
            "--",
            "sh",
            "-c",
            "echo ran > agent-called; printf SCENA_NO_REPLY",
        ],
        script,
    )
    .await;
    assert!(
        !p.dir.path().join("agent-called").exists(),
        "agent ran after lookup"
    );
    assert!(!output.status.success());
}

#[tokio::test]
async fn dispatch_rechecks_pending_after_lookup() {
    let p = Profile::new();
    let (review, thread) = (Uuid::new_v4(), Uuid::new_v4());
    let context = json!({"schema_version":1,"review":review,"thread":thread,"quoted_content":{"body":"Check title"}});
    for change in [(200, "false"), (404, "deleted"), (403, "revoked")] {
        expect_no_dispatch(&p, review, thread, context.clone(), Some(change)).await;
    }
}

#[tokio::test]
async fn dispatch_watches_again_when_comment_is_deleted_during_lookup() {
    let p = Profile::new();
    let (review, thread) = (Uuid::new_v4(), Uuid::new_v4());
    let context = json!({
        "schema_version": 1, "review": review, "thread": thread,
        "quoted_content": {"body": "", "deleted": true}
    });
    expect_no_dispatch(&p, review, thread, context, Some((200, "false"))).await;
}

#[tokio::test]
async fn dispatch_rejects_malformed_and_mismatched_lookups() {
    let p = Profile::new();
    let (review, thread) = (Uuid::new_v4(), Uuid::new_v4());
    let context = json!({"schema_version":1,"review":review,"thread":thread,"quoted_content":{"body":"Check title"}});
    for (field, value) in [
        ("thread", json!(Uuid::new_v4())),
        ("review", json!(Uuid::new_v4())),
        ("schema_version", json!(2)),
    ] {
        let mut invalid = context.clone();
        invalid[field] = value;
        expect_no_dispatch(&p, review, thread, invalid, None).await;
    }
    for content in [
        json!({}),
        json!({"body":42}),
        json!({"body":"  "}),
        json!({"body":"","deleted":true}),
        json!({"body":"stale","deleted":true}),
    ] {
        let mut invalid = context.clone();
        invalid["quoted_content"] = content;
        expect_no_dispatch(&p, review, thread, invalid, Some((200, "true"))).await;
    }
}
