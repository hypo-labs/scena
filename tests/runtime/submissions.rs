use super::*;
use uuid::Uuid;

fn payload(revision: &Value) -> Value {
    json!({
        "schema_version":1,"revision":revision,"attempt":Uuid::new_v4(),"form_id":"priorities",
        "values":{"items":["safety","recovery"],"enabled":true,"budget":15.5,"note":"private note"}
    })
}

fn parse(output: Output) -> Value {
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).unwrap()
}

#[tokio::test]
async fn submissions_are_durable_scoped_and_exclusively_claimed() {
    let p = Profile::new();
    let source = p.fixture();
    let (host, path) = url(p.open(&source));
    let review = path.strip_prefix("/reviews/").unwrap();
    let author = format!("{}Origin: http://{host}\r\n", review_headers(&p, &source));
    let route = format!("/api{path}/submissions");
    let original = snapshot(&host, &path);
    let input = payload(&original["revision"]);
    let send = |input: &Value| post_json(&host, &route, &author, input, 200);
    let cli = |args: &[&str]| p.cmd().arg("submissions").args(args).output().unwrap();
    let run = |args: &[&str]| parse(cli(args));
    let watch = || {
        tokio::process::Command::from(p.cmd())
            .args(["submissions", "watch", review])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap()
    };
    let delivery = |child: tokio::process::Child| async move {
        parse(
            tokio::time::timeout(Duration::from_secs(5), child.wait_with_output())
                .await
                .expect("watch never received a submission")
                .unwrap(),
        )
    };
    let mut waiting = watch();
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(waiting.try_wait().unwrap().is_none());
    let first = thread::scope(|scope| {
        let retry = scope.spawn(|| send(&input));
        let first = send(&input);
        assert_eq!(first, retry.join().unwrap());
        first
    });
    let reference = first["submission"].as_str().unwrap();
    assert!(reference.starts_with(&format!("{review}/")));
    assert_eq!(first, json!({"schema_version":1, "submission":reference}));
    assert_eq!(delivery(waiting).await, first);
    assert_eq!(delivery(watch()).await, first);
    assert_eq!(snapshot(&host, &path), original);
    let second = send(&payload(&original["revision"]));
    let second_ref = second["submission"].as_str().unwrap();
    let listed = run(&["list", review, "--json"]);
    assert_eq!(listed["submissions"].as_array().unwrap().len(), 2);
    assert!(!listed.to_string().contains("private note"));
    let cursor = listed["submissions"][0]["sequence"].to_string();
    let page = run(&["list", review, "--after", &cursor]);
    assert_eq!(page["submissions"], json!([listed["submissions"][1]]));
    for operation in [
        format!("reviews/{review}/submissions"),
        format!("reviews/{review}/submissions/watch"),
        format!("submissions/{reference}"),
        format!("submissions/{reference}/start"),
    ] {
        post_json(
            &host,
            &format!("/owner/{operation}"),
            &author,
            &Value::Null,
            401,
        );
    }
    assert!(!cli(&["complete", reference]).status.success());
    thread::scope(|scope| {
        let claim = || cli(&["start", reference]).status.success();
        let other = scope.spawn(claim);
        assert_ne!(claim(), other.join().unwrap());
    });
    assert_eq!(delivery(watch()).await, second);
    replace(&source, "<!doctype html><title>New revision</title>");
    post_json(&host, &route, &author, &payload(&original["revision"]), 409);
    assert_eq!(send(&input), first);
    let mut changed = input.clone();
    changed["values"]["enabled"] = json!(false);
    post_json(&host, &route, &author, &changed, 409);
    assert!(p.cmd().arg("stop").status().unwrap().success());
    let detail = run(&["show", reference, "--json"]);
    assert_eq!(detail["detail"]["status"], "working");
    assert_eq!(detail["detail"]["input"], input);
    assert_eq!(delivery(watch()).await, second);
    assert!(!cli(&["start", reference]).status.success());
    let completed = run(&["complete", reference]);
    assert_eq!(completed["detail"]["status"], "completed");
    assert_eq!(run(&["complete", reference]), completed);
    assert!(!cli(&["fail", reference]).status.success());
    run(&["start", second_ref]);
    assert_eq!(run(&["fail", second_ref])["detail"]["status"], "failed");
    assert!(!cli(&["complete", second_ref]).status.success());
    let (new_host, _) = url(p.open(&source));
    let new_author = format!(
        "{}Origin: http://{new_host}\r\n",
        review_headers(&p, &source)
    );
    assert_eq!(
        post_json(&new_host, &route, &new_author, &input, 200),
        first
    );
    assert_eq!(run(&["show", reference])["detail"]["status"], "completed");
}

#[test]
fn submissions_require_local_review_authority_and_bounded_fields() {
    let p = Profile::new();
    let source = p.fixture();
    let (host, path) = url(p.open(&source));
    let review = path.strip_prefix("/reviews/").unwrap();
    let route = format!("/api{path}/submissions");
    let input = payload(&snapshot(&host, &path)["revision"]);
    let author = review_headers(&p, &source);
    let origin = format!("Origin: http://{host}\r\n");
    let headers = format!("{author}{origin}");
    post_json(&host, &route, &author, &input, 401);
    post_json(
        &host,
        &route,
        &format!("Content-Type: application/json\r\n{origin}"),
        &input,
        401,
    );
    post_json(
        &host,
        &route,
        &format!("{author}Origin: null\r\n"),
        &input,
        403,
    );
    post_json(&host, &route, &format!("{headers}{origin}"), &input, 401);
    post_json(&host, &route, &format!("{headers}{author}"), &input, 401);
    let link = parse(
        p.cmd()
            .args(["tailnet", review, "--ip", "127.0.0.1", "--write"])
            .output()
            .unwrap(),
    );
    let peer_url = url::Url::parse(link["ip_url"].as_str().unwrap()).unwrap();
    let peer = peer_url.authority();
    post_json(
        peer,
        &route,
        &format!("{author}Origin: http://{peer}\r\n"),
        &input,
        404,
    );
    let other = source.with_file_name("other.html");
    fs::copy(&source, &other).unwrap();
    let (_, other_path) = url(p.open(&other));
    let other_route = format!("/api{other_path}/submissions");
    post_json(&host, &other_route, &headers, &input, 401);
    let other_author = format!("{}{origin}", review_headers(&p, &other));
    let separate = post_json(&host, &other_route, &other_author, &input, 200);
    let other_id = separate["submission"]
        .as_str()
        .unwrap()
        .split_once('/')
        .unwrap()
        .1;
    assert!(
        !p.cmd()
            .args(["submissions", "show", &format!("{review}/{other_id}")])
            .output()
            .unwrap()
            .status
            .success()
    );
    for (key, bad) in [
        ("schema_version", json!(2)),
        ("form_id", json!(" ")),
        ("attempt", json!("bad")),
        ("revision", json!("x")),
        ("status", json!("working")),
        ("values", json!({})),
        ("values", json!({"x":null})),
        ("values", json!({"x":{"a":1}})),
        ("values", json!({"x":[[true]]})),
        ("values", json!({"x":vec![1;65]})),
        ("values", json!({"x":9007199254740992_i64})),
        ("values", json!({"x":"a".repeat(8193)})),
    ] {
        let mut invalid = input.clone();
        invalid[key] = bad;
        post_json(&host, &route, &headers, &invalid, 400);
    }
    let positional = json!([
        1,
        input["attempt"],
        input["revision"],
        input["form_id"],
        input["values"]
    ]);
    post_json(&host, &route, &headers, &positional, 400);
    let duplicate = input
        .to_string()
        .replace("\"enabled\":true", "\"enabled\":true,\"enabled\":false");
    assert!(
        request_body(&host, "POST", &route, &host, &headers, &duplicate)
            .0
            .starts_with("HTTP/1.1 400")
    );
    let mut huge = input.clone();
    huge["values"] = json!({"x":vec!["x".repeat(8192);4]});
    post_json(&host, &route, &headers, &huge, 413);
    let listed = parse(
        p.cmd()
            .args(["submissions", "list", review])
            .output()
            .unwrap(),
    );
    assert_eq!(listed["submissions"], json!([]));
    let accepted = post_json(&host, &route, &headers, &input, 200);
    assert_ne!(accepted, separate);
    assert!(
        p.cmd()
            .args(["default", "set", "--remote", "http://127.0.0.1:1"])
            .output()
            .unwrap()
            .status
            .success()
    );
    assert!(
        !p.cmd()
            .args(["submissions", "list", review])
            .output()
            .unwrap()
            .status
            .success()
    );
}

#[test]
fn submissions_apply_capacity_to_queued_and_working_items() {
    let p = Profile::new();
    let source = p.fixture();
    let (host, path) = url(p.open(&source));
    let review = path.strip_prefix("/reviews/").unwrap();
    let headers = format!("{}Origin: http://{host}\r\n", review_headers(&p, &source));
    let route = format!("/api{path}/submissions");
    let revision = snapshot(&host, &path)["revision"].clone();
    let submit = |input: &Value, status| post_json(&host, &route, &headers, input, status);
    let input = payload(&revision);
    let first = submit(&input, 200);
    let reference = first["submission"].as_str().unwrap();
    let run = |args: &[&str]| parse(p.cmd().arg("submissions").args(args).output().unwrap());
    run(&["start", reference]);
    thread::scope(|scope| {
        for _ in 0..7 {
            scope.spawn(|| {
                for _ in 0..9 {
                    submit(&payload(&revision), 200);
                }
            });
        }
    });
    assert_eq!(
        run(&["list", review])["submissions"]
            .as_array()
            .unwrap()
            .len(),
        64
    );
    let next = payload(&revision);
    submit(&next, 429);
    assert_eq!(submit(&input, 200), first);
    run(&["fail", reference]);
    submit(&next, 200);
}

#[test]
fn submissions_limit_the_wire_body_before_number_normalization() {
    let p = Profile::new();
    let source = p.fixture();
    let (host, path) = url(p.open(&source));
    let headers = format!("{}Origin: http://{host}\r\n", review_headers(&p, &source));
    let route = format!("/api{path}/submissions");
    let numbers = ["1e15"; 64].join(",");
    let fields = (0..64)
        .map(|i| format!(r#""field{i}":[{numbers}]"#))
        .collect::<Vec<_>>()
        .join(",");
    let body = format!(
        r#"{{"schema_version":1,"revision":{},"attempt":"{}","form_id":"prices","values":{{{fields}}}}}"#,
        snapshot(&host, &path)["revision"],
        Uuid::new_v4(),
    );
    let input: Value = serde_json::from_str(&body).unwrap();
    assert!(input.to_string().len() > 32 * 1024);
    let submit = |body: &str| {
        assert!(body.len() <= 32 * 1024);
        let (head, receipt) = request_body(&host, "POST", &route, &host, &headers, body);
        assert!(head.starts_with("HTTP/1.1 200"), "{head}\n{receipt}");
        serde_json::from_str::<Value>(&receipt).unwrap()
    };
    let first = submit(&body);
    let equivalent_fields = fields.replace("1e15", "1E+15");
    assert_eq!(submit(&body.replace(&fields, &equivalent_fields)), first);
    let reference = first["submission"].as_str().unwrap();
    let shown = parse(
        p.cmd()
            .args(["submissions", "show", reference, "--json"])
            .output()
            .unwrap(),
    );
    assert_eq!(shown["detail"]["input"], input);
}

#[test]
fn private_network_submission_links_are_scoped_and_revocable() {
    let p = Profile::new();
    let source = p.fixture();
    let (host, path) = url(p.open(&source));
    let review = path.strip_prefix("/reviews/").unwrap();
    let cli = |args: &[&str]| p.cmd().args(args).output().unwrap();
    let create = || {
        parse(cli(&[
            "tailnet",
            review,
            "--ip",
            "127.0.0.1",
            "--submit",
            "--allow-insecure-submissions",
        ]))
    };
    assert!(
        !cli(&["tailnet", review, "--ip", "127.0.0.1", "--submit"])
            .status
            .success()
    );
    let link = create();
    assert!(link["browser_url"] == link["ip_url"]);
    assert_eq!(link["browser_access"]["role"], "submitter");
    assert_eq!(link["browser_access"]["submit"], true);
    assert_eq!(link["browser_access"]["artifact_comment"], false);
    let peer_url = url::Url::parse(link["ip_url"].as_str().unwrap()).unwrap();
    let peer = peer_url.authority();
    let token = peer_url
        .fragment()
        .unwrap()
        .strip_prefix("submit=")
        .unwrap();
    let token_header = format!("X-Scena-Submission-Token: {token}\r\n");
    let snapshot_route = format!("/api{path}");
    let route = format!("{snapshot_route}/submissions");
    let snapshot = |headers: &str| request(peer, "GET", &snapshot_route, peer, headers);
    let (head, body) = snapshot(&token_header);
    let scope = head
        .lines()
        .find_map(|line| line.strip_prefix("scena-submissions: "))
        .expect("submission capability");
    assert_eq!(scope.len(), 64);
    assert!(!snapshot("").0.contains("scena-submissions:"));
    assert!(
        !snapshot(&review_headers(&p, &source))
            .0
            .contains("scena-submissions:")
    );
    let review_snapshot: Value = serde_json::from_str(&body).unwrap();
    let input = payload(&review_snapshot["revision"]);
    let headers =
        format!("{token_header}Origin: http://{peer}\r\nContent-Type: application/json\r\n");
    let approved = format!("{headers}Scena-Submissions: {scope}\r\n");
    post_json(peer, &route, &headers, &input, 403);
    post_json(
        peer,
        &route,
        &format!("{approved}Origin: null\r\n"),
        &input,
        403,
    );
    post_json(
        peer,
        &format!("{snapshot_route}/threads"),
        &approved,
        &input,
        403,
    );
    let local_headers = format!(
        "{token_header}Content-Type: application/json\r\nOrigin: http://{host}\r\nScena-Submissions: {scope}\r\n"
    );
    post_json(&host, &route, &local_headers, &input, 401);
    let first = post_json(peer, &route, &approved, &input, 200);
    assert_eq!(post_json(peer, &route, &approved, &input, 200), first);
    let reference = first["submission"].as_str().unwrap();
    assert_eq!(
        request(
            peer,
            "POST",
            &format!("/owner/submissions/{reference}"),
            peer,
            &approved
        )
        .0
        .split_whitespace()
        .nth(1),
        Some("404")
    );
    assert_eq!(
        parse(cli(&["submissions", "show", reference]))["detail"]["input"],
        input
    );
    let other = source.with_file_name("other.html");
    fs::copy(&source, &other).unwrap();
    let (_, other_path) = url(p.open(&other));
    post_json(
        peer,
        &format!("/api{other_path}/submissions"),
        &approved,
        &input,
        404,
    );

    let second = create();
    let second_url = url::Url::parse(second["ip_url"].as_str().unwrap()).unwrap();
    let second_token = second_url
        .fragment()
        .unwrap()
        .strip_prefix("submit=")
        .unwrap();
    let second_header = format!("X-Scena-Submission-Token: {second_token}\r\n");
    let second_head = snapshot(&second_header).0;
    let second_scope = second_head
        .lines()
        .find_map(|line| line.strip_prefix("scena-submissions: "))
        .unwrap();
    assert_ne!(second_scope, scope);
    let second_headers =
        format!("{second_header}Origin: http://{peer}\r\nContent-Type: application/json\r\n");
    post_json(
        peer,
        &route,
        &format!("{second_headers}Scena-Submissions: {scope}\r\n"),
        &input,
        403,
    );
    let receipt = post_json(
        peer,
        &route,
        &format!("{second_headers}Scena-Submissions: {second_scope}\r\n"),
        &input,
        200,
    );
    assert_ne!(receipt, first);

    assert!(
        cli(&[
            "submissions",
            "revoke-local",
            review,
            link["grant_id"].as_str().unwrap()
        ])
        .status
        .success()
    );
    assert!(!snapshot(&token_header).0.contains("scena-submissions:"));
    post_json(peer, &route, &approved, &input, 403);
    let listed = parse(cli(&["submissions", "list", review]));
    assert_eq!(listed["submissions"].as_array().unwrap().len(), 2);

    // The second grant has not expired or been revoked explicitly. Restart
    // must invalidate it before a new listener can open on another network.
    assert!(cli(&["stop"]).status.success());
    let _ = url(p.open(&source));
    let reopened = parse(cli(&["tailnet", review, "--ip", "127.0.0.1"]));
    let reopened_url = url::Url::parse(reopened["ip_url"].as_str().unwrap()).unwrap();
    let reopened_peer = reopened_url.authority();
    assert!(
        !request(
            reopened_peer,
            "GET",
            &snapshot_route,
            reopened_peer,
            &second_header
        )
        .0
        .contains("scena-submissions:")
    );
    post_json(
        reopened_peer,
        &route,
        &format!(
            "{second_header}Origin: http://{reopened_peer}\r\nContent-Type: application/json\r\nScena-Submissions: {second_scope}\r\n"
        ),
        &input,
        403,
    );
    let fresh = create();
    assert_ne!(fresh["grant_id"], second["grant_id"]);
    assert_eq!(parse(cli(&["submissions", "list", review])), listed);
}

#[tokio::test]
async fn unavailable_submission_storage_does_not_look_like_revocation() {
    use sqlx::{Connection, SqliteConnection, sqlite::SqliteConnectOptions};
    let p = Profile::new();
    let source = p.fixture();
    let (host, path) = url(p.open(&source));
    let headers = review_headers(&p, &source);
    let route = format!("/api{path}");
    let snapshot = || request(&host, "GET", &route, &host, &headers).0;
    let original = snapshot();
    let scope = original
        .lines()
        .find_map(|line| line.strip_prefix("scena-submissions: "))
        .unwrap();
    let db = p.dir.path().join("private/reviews.sqlite3");
    let mut conn = SqliteConnection::connect_with(&SqliteConnectOptions::new().filename(db))
        .await
        .unwrap();
    let identity: String =
        sqlx::query_scalar("SELECT identity FROM submission_instance WHERE id=1")
            .fetch_one(&mut conn)
            .await
            .unwrap();
    sqlx::query("DELETE FROM submission_instance WHERE id=1")
        .execute(&mut conn)
        .await
        .unwrap();
    assert_eq!(snapshot().split_whitespace().nth(1), Some("500"));
    sqlx::query("INSERT INTO submission_instance(id,identity) VALUES(1,?)")
        .bind(identity)
        .execute(&mut conn)
        .await
        .unwrap();
    assert!(snapshot().contains(&format!("scena-submissions: {scope}")));
}

#[test]
fn submissions_do_not_fall_back_from_automation_to_saved_account() {
    use sha2::{Digest, Sha256};
    let p = Profile::new();
    let profile = p.dir.path().join("private");
    fs::create_dir(&profile).unwrap();
    fs::set_permissions(&profile, fs::Permissions::from_mode(0o700)).unwrap();
    let origin = "https://scena.example.test";
    let credential = profile.join(format!("hosted-credential-{:x}", Sha256::digest(origin)));
    let automation = p.dir.path().join("automation-token");
    for (path, token) in [(&credential, "a".repeat(64)), (&automation, "b".repeat(64))] {
        fs::write(path, token).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o600)).unwrap();
    }
    let out = p
        .cmd()
        .env("SCENA_AUTOMATION_TOKEN_FILE", automation)
        .args([
            "submissions",
            "list",
            &uuid::Uuid::new_v4().to_string(),
            "--remote",
            origin,
        ])
        .output()
        .unwrap();
    assert!(!out.status.success());
    assert!(String::from_utf8_lossy(&out.stderr).contains("unset SCENA_AUTOMATION_TOKEN_FILE"));
}

#[test]
fn trusted_hosted_submission_queue_requires_separate_grants() {
    let p = Profile::new();
    let source = p.fixture();
    let data = p.dir.path().join("hosted-data");
    let data_dir = data.to_str().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    drop(listener);
    let host = address.to_string();
    let origin = format!("http://{host}");
    let preview = format!("http://localhost:{}", address.port());
    let cli = |args: &[&str]| {
        p.cmd()
            .env_remove("SCENA_DATABASE_URL")
            .env_remove("SCENA_DATABASE_URL_FILE")
            .args(args)
            .output()
            .unwrap()
    };
    let serve = |enabled: bool| {
        let mut command = p.cmd();
        command
            .env_remove("SCENA_DATABASE_URL")
            .env_remove("SCENA_DATABASE_URL_FILE");
        command.env(
            "SCENA_ALLOW_INSECURE_SUBMISSIONS",
            if enabled { "1" } else { "0" },
        );
        let server = Foreground(
            command
                .args([
                    "serve",
                    "--listen",
                    &host,
                    "--data-dir",
                    data_dir,
                    "--public-url",
                    &origin,
                    "--preview-origin",
                    &preview,
                ])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .unwrap(),
        );
        for _ in 0..100 {
            if TcpStream::connect(&host).is_ok() {
                return server;
            }
            thread::sleep(Duration::from_millis(30));
        }
        panic!("hosted instance did not start");
    };
    let server = serve(true);
    let published = parse(cli(&[
        "publish",
        source.to_str().unwrap(),
        "--remote",
        &origin,
        "--json",
    ]));
    let review = published["review_id"].as_str().unwrap();
    let grant = |access: &str| {
        parse(cli(&[
            "hosted",
            "submissions",
            "grant",
            review,
            "--access",
            access,
            "--data-dir",
            data_dir,
            "--public-url",
            &origin,
            "--allow-insecure-submissions",
        ]))
    };
    let producer = grant("submit");
    assert!(producer.get("token").is_none());
    let processor = grant("process");
    assert!(processor.get("url").is_none());
    let url = url::Url::parse(producer["url"].as_str().unwrap()).unwrap();
    let token = url.fragment().unwrap().strip_prefix("submit=").unwrap();
    let token_header = format!("X-Scena-Submission-Token: {token}\r\n");
    let processor_token = processor["token"].as_str().unwrap();
    let file = p.dir.path().join("processor-token");
    fs::write(&file, format!("{processor_token}\n")).unwrap();
    fs::set_permissions(&file, fs::Permissions::from_mode(0o600)).unwrap();
    let file = file.to_str().unwrap();
    let path = format!("/api/reviews/{review}");
    let route = format!("{path}/submissions");
    let queue = format!("/api/submission-queue/reviews/{review}/submissions");
    let head = request(&host, "GET", &path, &host, &token_header).0;
    let scope = head
        .lines()
        .find_map(|line| line.strip_prefix("scena-submissions: "))
        .expect("submission capability");
    assert!(
        !request(&host, "GET", &path, &host, "")
            .0
            .contains("scena-submissions:")
    );
    let input = payload(&published["revision"]);
    let approved =
        format!("{token_header}Scena-Submissions: {scope}\r\nContent-Type: application/json\r\n");
    post_json(&host, &route, &approved, &input, 403);
    let approved = format!("{approved}Origin: {origin}\r\n");
    let receipt = post_json(&host, &route, &approved, &input, 200);
    let reference = receipt["submission"].as_str().unwrap();
    post_json(&host, &queue, "", &Value::Null, 401);
    post_json(
        &host,
        &queue,
        &format!("Authorization: Bearer {token}\r\n"),
        &Value::Null,
        403,
    );
    let second_review = parse(cli(&[
        "publish",
        source.to_str().unwrap(),
        "--remote",
        &origin,
        "--json",
    ]));
    let second_review = second_review["review_id"].as_str().unwrap();
    assert_ne!(review, second_review);
    post_json(
        &host,
        &format!("/api/reviews/{second_review}/submissions"),
        &approved,
        &input,
        403,
    );
    post_json(
        &host,
        &format!("/api/submission-queue/reviews/{second_review}/submissions"),
        &format!("Authorization: Bearer {processor_token}\r\n"),
        &Value::Null,
        403,
    );
    post_json(
        &host,
        &route,
        &format!(
            "X-Scena-Submission-Token: {processor_token}\r\nOrigin: {origin}\r\nScena-Submissions: {scope}\r\nContent-Type: application/json\r\n"
        ),
        &input,
        403,
    );
    let run = |args: &[&str]| {
        let mut command = vec![
            "submissions",
            "--remote",
            &origin,
            "--submission-token-file",
            file,
            "--allow-insecure-submissions",
        ];
        command.extend(args);
        parse(cli(&command))
    };
    assert!(
        !cli(&[
            "submissions",
            "--remote",
            &origin,
            "--submission-token-file",
            file,
            "list",
            review
        ])
        .status
        .success()
    );
    assert_eq!(run(&["watch", review]), receipt);
    // A deliberately selected private processor credential remains usable
    // in a shell that also carries a comment-only automation token.
    assert_eq!(
        parse(
            p.cmd()
                .env("SCENA_AUTOMATION_TOKEN_FILE", "/unused")
                .args([
                    "submissions",
                    "--remote",
                    &origin,
                    "--submission-token-file",
                    file,
                    "--allow-insecure-submissions",
                    "watch",
                    review
                ])
                .output()
                .unwrap()
        ),
        receipt
    );
    assert_eq!(run(&["show", reference])["detail"]["input"], input);
    assert_eq!(run(&["start", reference])["detail"]["status"], "working");
    drop(server);
    let server = serve(false);
    assert!(
        !request(&host, "GET", &path, &host, &token_header)
            .0
            .contains("scena-submissions:")
    );
    post_json(&host, &route, &approved, &input, 403);
    drop(server);
    let _server = serve(true);
    assert_eq!(post_json(&host, &route, &approved, &input, 200), receipt);
    assert_eq!(
        run(&["complete", reference])["detail"]["status"],
        "completed"
    );
    for grant in [producer, processor] {
        assert!(
            cli(&[
                "hosted",
                "submissions",
                "revoke",
                review,
                grant["grant_id"].as_str().unwrap(),
                "--data-dir",
                data_dir,
            ])
            .status
            .success()
        );
    }
    assert!(
        !request(&host, "GET", &path, &host, &token_header)
            .0
            .contains("scena-submissions:")
    );
    post_json(&host, &route, &approved, &input, 403);
    assert!(
        !cli(&[
            "submissions",
            "--remote",
            &origin,
            "--submission-token-file",
            file,
            "--allow-insecure-submissions",
            "show",
            reference
        ])
        .status
        .success()
    );
}
