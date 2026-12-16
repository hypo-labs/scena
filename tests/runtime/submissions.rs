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
        !p.cmd()
            .env("SCENA_REMOTE", "http://127.0.0.1:1")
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
