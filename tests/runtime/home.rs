use super::*;

fn home_key(p: &Profile, host: &str) -> String {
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
    fragment.split_once('"').unwrap().0.to_owned()
}

#[test]
fn home_import_is_independent_of_source_and_survives_owner_restart() {
    let p = Profile::new();
    let source = p.fixture();
    let (host, path) = url(p.open(&source));
    let content = fs::read_to_string(&source).unwrap();
    let key = home_key(&p, &host);
    let headers = format!(
        "Content-Type: application/json\r\nOrigin: http://{host}\r\nAuthorization: Bearer {key}\r\n"
    );
    let import =
        json!({"attempt":uuid::Uuid::new_v4(),"html":content,"title":"Imported"}).to_string();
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
    let new_key = home_key(&p, &host);
    let retry_headers = format!(
        "Content-Type: application/json\r\nOrigin: http://{host}\r\nAuthorization: Bearer {new_key}\r\n"
    );
    let (head, body) = request_body(
        &host,
        "POST",
        "/api/publish",
        &host,
        &retry_headers,
        &import,
    );
    assert!(head.contains("200 OK"), "{head} {body}");
    let retry: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(retry["review_id"], id);
    assert_eq!(retry["title"], "Copy");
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
    let key = home_key(&p, &host);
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
    assert!(exchange("/api/home", &headers).0.contains("204 No Content"));
    for invalid in [&auth, &origin, &headers.replace(&key, &scoped)] {
        assert!(exchange("/api/home", invalid).0.contains("403 Forbidden"));
    }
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
    assert_ne!(review(&key)["local_write"], true);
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
            &format!("{headers}Content-Type: application/json\r\n"),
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
            &format!(
                "{origin}Authorization: Bearer {access}\r\nContent-Type: application/json\r\n"
            ),
            r#"{"title":"Roadmap"}"#
        )
        .0
        .contains("204 No Content")
    );
    let next: Value = serde_json::from_str(&get(&host, &board_path).1).unwrap();
    assert_eq!(next["title"], "Roadmap");
}

#[test]
fn local_catalog_writes_require_current_authority() {
    let p = Profile::new();
    let source = p.fixture();
    let (host, review) = url(p.open(&source));
    let key = home_key(&p, &host);
    let origin = format!("Origin: http://{host}\r\n");
    let bearer = |key: &str| format!("Authorization: Bearer {key}\r\n");
    let auth = format!("{origin}{}", bearer(&key));
    let post = |host: &str, route: &str, headers: &str, body: Value| {
        request_body(
            host,
            "POST",
            route,
            host,
            &format!("{headers}Content-Type: application/json\r\n"),
            &body.to_string(),
        )
    };
    let check = |response: (String, String), status| {
        assert!(
            response.0.starts_with(&format!("HTTP/1.1 {status}")),
            "{response:?}"
        );
        response.1
    };
    let board: Value = serde_json::from_str(&check(
        post(&host, "/api/boards", &auth, json!({"title":"Original"})),
        201,
    ))
    .unwrap();
    let board_id = board["id"].as_str().unwrap();
    let board_api = format!("/api/boards/{board_id}");
    let review_api = format!("/api{review}");
    let board_key = check(
        post(
            &host,
            &format!("/api/home/boards/{board_id}"),
            &auth,
            json!({}),
        ),
        200,
    );
    let review_key = check(
        post(&host, &format!("/api/home{review}"), &auth, json!({})),
        200,
    );
    let board_auth = format!("{origin}{}", bearer(&board_key));
    let review_auth = format!("{origin}{}", bearer(&review_key));

    let writes = [
        ("/api/publish".to_owned(), json!({"html":"<p>New</p>"})),
        ("/api/boards".to_owned(), json!({"title":"Another"})),
        (format!("{board_api}/rename"), json!({"title":"Changed"})),
        (format!("{review_api}/rename"), json!({"title":"Changed"})),
        (format!("{board_api}/delete"), json!({})),
        (format!("{review_api}/delete"), json!({})),
    ];
    for (route, input) in &writes {
        for headers in [
            origin.clone(),
            bearer(&key),
            format!("Origin: https://wrong.example\r\n{}", bearer(&key)),
            format!("{auth}{origin}"),
            format!("{auth}{}", bearer(&key)),
            format!("{origin}{}", bearer("invalid")),
        ] {
            check(post(&host, route, &headers, input.clone()), 403);
        }
    }
    for (route, input) in &writes[..2] {
        check(post(&host, route, &board_auth, input.clone()), 403);
        check(post(&host, route, &review_auth, input.clone()), 403);
    }
    for (route, input) in &writes[2..] {
        let wrong = if route.starts_with(&board_api) {
            &review_auth
        } else {
            &board_auth
        };
        check(post(&host, route, wrong, input.clone()), 403);
    }
    assert_eq!(
        serde_json::from_str::<Value>(&get(&host, &board_api).1).unwrap()["title"],
        "Original"
    );
    check(
        post(
            &host,
            &format!("{board_api}/rename"),
            &board_auth,
            json!({"title":"Renamed"}),
        ),
        204,
    );
    check(
        post(
            &host,
            &format!("{review_api}/rename"),
            &review_auth,
            json!({"title":"Renamed review"}),
        ),
        403,
    );
    check(
        post(
            &host,
            &format!("{review_api}/delete"),
            &review_auth,
            json!({}),
        ),
        403,
    );
    check(
        post(
            &host,
            &format!("{review_api}/rename"),
            &auth,
            json!({"title":"Renamed review"}),
        ),
        204,
    );

    assert!(p.cmd().arg("stop").status().unwrap().success());
    let (host, _) = url(p.open(&source));
    let stale = format!("Origin: http://{host}\r\n{}", bearer(&key));
    for (route, input) in writes {
        check(post(&host, &route, &stale, input), 403);
    }
    let current = format!("Origin: http://{host}\r\n{}", bearer(&home_key(&p, &host)));
    check(
        post(&host, &format!("{board_api}/delete"), &current, json!({})),
        204,
    );
    check(
        post(&host, &format!("{review_api}/delete"), &current, json!({})),
        204,
    );
}
