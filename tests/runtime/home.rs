use super::*;

#[test]
fn home_import_is_independent_of_source_and_survives_owner_restart() {
    let p = Profile::new();
    let source = p.fixture();
    let (host, path) = url(p.open(&source));
    let content = fs::read_to_string(&source).unwrap();
    let headers = format!("Content-Type: application/json\r\nOrigin: http://{host}\r\n");
    let import = json!({"html":content,"title":"Imported"}).to_string();
    let post = |path: &str, body: &str| request_body(&host, "POST", path, &host, &headers, body);
    let (head, _) = request_body(
        &host,
        "POST",
        "/api/publish",
        &host,
        "Content-Type: application/json\r\n",
        &import,
    );
    assert!(head.contains("403 Forbidden"), "{head}");
    let (head, body) = post("/api/publish", &import);
    assert!(head.contains("200 OK"), "{head} {body}");
    let imported: Value = serde_json::from_str(&body).unwrap();
    let id = imported["review_id"].as_str().unwrap();
    assert_ne!(id, path.trim_start_matches("/reviews/"));
    for (link, title) in [
        (format!("/api{path}/rename"), "Source"),
        (format!("/api/reviews/{id}/rename"), "Copy"),
    ] {
        assert!(
            post(&link, &json!({"title":title}).to_string())
                .0
                .contains("204 No Content")
        );
    }
    fs::write(
        &source,
        "<!doctype html><html><head><title>Changed</title></head><body>Hello</body></html>",
    )
    .unwrap();
    let _ = url(p.open(&source));
    assert!(p.cmd().arg("stop").status().unwrap().success());
    let (host, _) = url(p.open(&source));
    let items: Value = serde_json::from_str(&get(&host, "/api/reviews").1).unwrap();
    assert_eq!(items.as_array().unwrap().len(), 2);
    assert!(
        items
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["title"] == "Source" && r["revision"] != imported["revision"])
    );
    let copy = items
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["review"] == id)
        .unwrap();
    assert_eq!(copy["title"], "Copy");
    assert_eq!(copy["revision"], imported["revision"]);
    let opened = p
        .cmd()
        .args(["open", "--review", id, "--json", "--no-browser"])
        .output()
        .unwrap();
    assert!(
        opened.status.success(),
        "{}",
        String::from_utf8_lossy(&opened.stderr)
    );
    let snapshot: Value =
        serde_json::from_str(&get(&host, &format!("/api/reviews/{id}")).1).unwrap();
    assert_eq!(snapshot["source_status"], "available");
}

#[test]
fn home_exchanges_only_its_private_key_for_existing_scoped_keys() {
    let p = Profile::new();
    let (host, path) = url(p.open(&p.fixture()));
    let open = p
        .cmd()
        .args(["home", "--no-browser", "--json"])
        .output()
        .unwrap();
    assert!(open.status.success(), "{open:?}");
    let launcher = fs::read_to_string(p.dir.path().join("private/home.html")).unwrap();
    let (_, fragment) = launcher
        .split_once(&format!("location.replace(\"http://{host}/#"))
        .unwrap();
    let key = fragment.split_once('"').unwrap().0;
    let target = format!("/api/home{path}");
    let origin = format!("Origin: http://{host}\r\n");
    let auth = format!("Authorization: Bearer {key}\r\n");
    let exchange = |route: &str, headers: &str| request(&host, "POST", route, &host, headers);
    for headers in [&origin, &auth] {
        assert!(exchange(&target, headers).0.contains("403 Forbidden"));
    }
    let headers = format!("{origin}{auth}");
    let (head, scoped) = exchange(&target, &headers);
    assert!(head.contains("200 OK"), "{head}");
    assert_ne!(scoped, key);
    let review = |token: &str| -> Value {
        serde_json::from_str(
            &request(
                &host,
                "GET",
                &format!("/api{path}"),
                &host,
                &format!("Authorization: Bearer {token}\r\n"),
            )
            .1,
        )
        .unwrap()
    };
    assert_ne!(review(key)["local_write"], true);
    assert_eq!(review(&scoped)["local_write"], true);
    assert!(
        exchange(
            &target,
            &format!("{origin}Authorization: Bearer {scoped}\r\n")
        )
        .0
        .contains("403 Forbidden")
    );
    let other = target.replace("/reviews/", "/boards/");
    assert!(exchange(&other, &headers).0.contains("404 Not Found"));
    let board: Value = serde_json::from_str(
        &request_body(
            &host,
            "POST",
            "/api/boards",
            &host,
            "Content-Type: application/json\r\n",
            r#"{"title":"Plan"}"#,
        )
        .1,
    )
    .unwrap();
    let id = board["id"].as_str().unwrap();
    let (head, access) = exchange(&format!("/api/home/boards/{id}"), &headers);
    assert!(head.contains("200 OK"), "{head}");
    let board_path = format!("/api/boards/{id}");
    let snapshot: Value = serde_json::from_str(
        &request(
            &host,
            "GET",
            &board_path,
            &host,
            &format!("Authorization: Bearer {access}\r\n"),
        )
        .1,
    )
    .unwrap();
    assert_eq!(snapshot["local_author"], true);
    assert_ne!(review(&access)["local_write"], true);
    assert!(
        request_body(
            &host,
            "POST",
            &format!("{board_path}/rename"),
            &host,
            &format!("{origin}Content-Type: application/json\r\n"),
            r#"{"title":"Roadmap"}"#
        )
        .0
        .contains("204 No Content")
    );
    let next: Value = serde_json::from_str(&get(&host, &board_path).1).unwrap();
    assert_eq!(next["title"], "Roadmap");
}
