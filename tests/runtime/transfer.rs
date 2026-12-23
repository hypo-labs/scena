use super::*;
use uuid::Uuid;

fn assert_open_access(local: &Profile, source: &Path, path: &str, read_only: bool) {
    let id = path.strip_prefix("/reviews/").unwrap();
    for target in [&["--review", id][..], &[source.to_str().unwrap()]] {
        for mode in ["--agent", "--json"] {
            let output = local
                .cmd()
                .args(["open", "--local", "--no-browser", mode])
                .args(target)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            let opened: Value = serde_json::from_slice(&output.stdout).unwrap();
            assert_eq!(
                opened[if mode == "--agent" { "id" } else { "review_id" }],
                id
            );
            assert_eq!(opened["browser_access"]["role"], "author");
            assert_eq!(opened["browser_access"]["view"], true);
            for capability in ["artifact_comment", "artifact_resolve", "submit"] {
                assert_eq!(opened["browser_access"][capability], !read_only);
            }
            assert_eq!(opened["review_url_access"]["role"], "viewer");
            assert_eq!(opened["review_url_access"]["view"], true);
            assert_eq!(opened["review_url_access"]["artifact_comment"], false);
            assert_eq!(opened["review_url_access"]["submit"], false);
            assert_eq!(opened["review_url_access"]["artifact_resolve"], !read_only);
        }
        let output = local
            .cmd()
            .args(["open", "--local", "--no-browser"])
            .args(target)
            .output()
            .unwrap();
        assert!(output.status.success());
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert_eq!(stderr.contains("read-only due to transfer"), read_only);
        assert_eq!(stderr.contains("read and resolve threads"), !read_only);
    }
}

fn assert_private_access(local: &Profile, path: &str, read_only: bool) {
    let id = path.strip_prefix("/reviews/").unwrap();
    for mode in ["--write", "--submit"] {
        let mut cmd = local.cmd();
        cmd.args(["share", "private", id, "--ip", "127.0.0.1", mode, "--agent"]);
        if mode == "--submit" {
            cmd.arg("--allow-insecure-submissions");
        }
        let output = cmd.output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let shared: Value = serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(shared["browser_access"]["view"], true);
        assert_eq!(
            shared["browser_access"]["artifact_comment"],
            mode == "--write" && !read_only
        );
        assert_eq!(
            shared["browser_access"]["artifact_resolve"],
            mode == "--write" && !read_only
        );
        assert_eq!(
            shared["browser_access"]["submit"],
            mode == "--submit" && !read_only
        );
    }
}

#[test]
fn transfer_local_review_to_trusted_host_and_resume_after_restart() {
    let local = Profile::new();
    let source = local.dir.path().join("transfer.html");
    fs::write(
        &source,
        "<title>Original</title><p data-scena-anchor='cta'>First</p>",
    )
    .unwrap();
    let (host, path) = url(local.open(&source));
    let author = format!(
        "{}Origin: http://{host}\r\n",
        review_headers(&local, &source)
    );
    let first = snapshot(&host, &path);
    let payload = json!({
        "attempt": Uuid::new_v4(),
        "revision": first["revision"],
        "target": {"anchor":"cta","label":"CTA","quote":"First","before":"","after":"","truncated":false},
        "body": "Keep this target", "name":"Local author"
    });
    let thread = post_json(
        &host,
        &format!("/api{path}/threads"),
        &author,
        &payload,
        200,
    );
    replace(
        &source,
        "<title>Second</title><p data-scena-anchor='cta'>Second</p>",
    );
    let second = wait_snapshot(&host, &path, |snapshot| {
        snapshot["revision"] != first["revision"]
    });
    post_json(
        &host,
        &format!(
            "/api{path}/threads/{}/replies",
            thread["thread"].as_str().unwrap()
        ),
        &author,
        &json!({"attempt":Uuid::new_v4(),"body":"Follow-up","name":"Local author"}),
        200,
    );
    let submission_route = format!("/api{path}/submissions");
    let submission = json!({"schema_version":1,"revision":second["revision"],"attempt":Uuid::new_v4(),
        "form_id":"transfer","values":{"comment":"saved before transfer"}});
    let accepted_submission = post_json(&host, &submission_route, &author, &submission, 200);
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let server = listener.local_addr().unwrap().to_string();
    let preview = format!("127.0.0.2:{}", listener.local_addr().unwrap().port());
    drop(listener);
    let public = format!("http://{server}");
    let mut hosted = Foreground(
        local
            .cmd()
            .args([
                "serve",
                "--listen",
                &server,
                "--public-url",
                &public,
                "--preview-origin",
                &format!("http://{preview}"),
                "--data-dir",
            ])
            .arg(local.dir.path().join("hosted"))
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap(),
    );
    for _ in 0..100 {
        if TcpStream::connect(&server).is_ok() {
            break;
        }
        assert!(hosted.0.try_wait().unwrap().is_none());
        thread::sleep(Duration::from_millis(20));
    }
    let transfer_route = format!("/api{path}/transfer");
    let post = |action: Value| post_json(&host, &transfer_route, &author, &action, 200);
    post_json(
        &host,
        &transfer_route,
        "Content-Type: application/json\r\n",
        &json!({"action":"status"}),
        403,
    );
    let target = post(json!({"action":"destination","origin":public}));
    assert_eq!(target["trusted"], true);
    let begin = json!({"action":"begin","origin":public,"trusted":true,"publisher":target["publisher"],"organization":null});
    let pending = post(begin.clone());
    assert_eq!(pending["transfer"]["state"], "pending");
    assert_eq!(pending["revisions"], 2);
    assert_eq!(pending["messages"], 2);
    let frozen = snapshot(&host, &path);
    assert_eq!(frozen["transfer_read_only"], true);
    assert_open_access(&local, &source, &path, true);
    assert_private_access(&local, &path, true);
    let mut rejected = payload.clone();
    rejected["attempt"] = json!(Uuid::new_v4());
    rejected["revision"] = frozen["revision"].clone();
    post_json(
        &host,
        &format!("/api{path}/threads"),
        &author,
        &rejected,
        403,
    );
    assert_eq!(
        post_json(&host, &submission_route, &author, &submission, 200),
        accepted_submission
    );
    let mut new_submission = submission.clone();
    new_submission["attempt"] = json!(Uuid::new_v4());
    post_json(&host, &submission_route, &author, &new_submission, 403);
    let stage = post(json!({"action":"step"}));
    assert_eq!(stage["transfer"]["uploaded"], 1);
    assert!(get(&server, "/api/reviews").1 == "[]");
    // Cancel after a partial upload and verify local feedback resumes.
    assert_eq!(
        post(json!({"action":"cancel"}))["transfer"]["state"],
        "local"
    );
    assert_open_access(&local, &source, &path, false);
    assert_private_access(&local, &path, false);
    post_json(
        &host,
        &format!("/api{path}/threads"),
        &author,
        &rejected,
        200,
    );
    post(begin);
    post(json!({"action":"step"}));
    assert!(local.cmd().arg("stop").status().unwrap().success());
    replace(
        &source,
        "<title>Third</title><p data-scena-anchor='cta'>Local draft</p>",
    );
    let (host, restarted_path) = url(local.open(&source));
    assert_eq!(path, restarted_path);
    let author = format!(
        "{}Origin: http://{host}\r\n",
        review_headers(&local, &source)
    );
    let post = |action: Value| post_json(&host, &transfer_route, &author, &action, 200);
    assert_eq!(post(json!({"action":"status"}))["transfer"]["uploaded"], 1);
    assert_eq!(snapshot(&host, &path)["revision"], second["revision"]);
    assert_eq!(post(json!({"action":"step"}))["transfer"]["uploaded"], 2);
    let mut finished = post(json!({"action":"step"}));
    for _ in 0..8 {
        if finished["transfer"]["state"] != "pending" {
            break;
        }
        finished = post(json!({"action":"step"}));
    }
    assert_eq!(finished["transfer"]["state"], "hosted");
    assert_open_access(&local, &source, &path, true);
    assert_private_access(&local, &path, true);
    let hosted_url = url::Url::parse(finished["transfer"]["url"].as_str().unwrap()).unwrap();
    let remote_path = hosted_url.path();
    let remote = snapshot(&server, remote_path);
    assert_eq!(remote["revision"], second["revision"]);
    assert_eq!(remote["threads"][0]["original_revision"], first["revision"]);
    assert_eq!(remote["threads"][0]["original_target"]["quote"], "First");
    assert_eq!(remote["threads"][0]["replies"][0]["body"], "Follow-up");
    assert_eq!(remote["history"].as_array().unwrap().len(), 2);
    let original_preview =
        url::Url::parse(remote["history"][0]["preview"].as_str().unwrap()).unwrap();
    let (head, html) = request(
        &server,
        "GET",
        &format!(
            "{}?{}",
            original_preview.path(),
            original_preview.query().unwrap()
        ),
        &preview,
        "Sec-Fetch-Dest: iframe
",
    );
    assert!(head.starts_with("HTTP/1.1 200"));
    assert!(html.contains(">First</p>"));

    let published = post(json!({"action":"publish"}));
    assert_eq!(published["transfer"]["dirty"], false);
    let current = snapshot(&server, remote_path);
    let local_copy: Value =
        serde_json::from_str(&request(&host, "GET", &format!("/api{path}"), &host, &author).1)
            .unwrap();
    assert_eq!(local_copy["revision"], second["revision"]);
    assert_eq!(local_copy["latest_published_revision"], current["revision"]);
    assert_eq!(local_copy["history"].as_array().unwrap().len(), 3);
    assert_eq!(published["revisions"], 2);

    assert_ne!(current["revision"], second["revision"]);
    assert_eq!(current["history"].as_array().unwrap().len(), 3);
    assert_eq!(current["threads"], remote["threads"]);
    assert_eq!(
        post(json!({"action":"publish"}))["transfer"]["url"],
        finished["transfer"]["url"]
    );
    let reviews: Value = serde_json::from_str(&get(&server, "/api/reviews").1).unwrap();
    assert_eq!(reviews.as_array().unwrap().len(), 1);
    assert!(fs::read_to_string(&source).unwrap().contains("Local draft"));
}
