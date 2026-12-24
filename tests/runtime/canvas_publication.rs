use super::*;
use axum::{
    Json, Router,
    http::StatusCode,
    routing::{get, post},
};
use uuid::Uuid;

async fn run_remote(profile: &Profile, router: Router, args: &[&str]) -> Output {
    let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", socket.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(socket, router).await.unwrap() });
    let output = tokio::process::Command::from(profile.cmd())
        .env_remove("SCENA_AUTOMATION_TOKEN_FILE")
        .args(["--remote", &origin, "canvas"])
        .args(args)
        .arg("--agent")
        .output()
        .await
        .unwrap();
    server.abort();
    output
}

async fn remote_error(profile: &Profile, router: Router, args: &[&str]) -> String {
    let output = run_remote(profile, router, args).await;
    assert!(!output.status.success(), "{output:?}");
    let error: Value = serde_json::from_slice(&output.stderr).unwrap();
    error["error"]["message"].as_str().unwrap().to_owned()
}

async fn canvas_with_screenshot(profile: &Profile) -> (String, Value) {
    use base64::Engine;
    let png = base64::engine::general_purpose::STANDARD
        .decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPQaEgAAAHcAQm9Ii4YAAAAAElFTkSuQmCC")
        .unwrap();
    let (host, review) = url(profile.open(&profile.fixture()));
    let owner: Value = serde_json::from_slice(&fs::read(profile.record()).unwrap()).unwrap();
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
    let client = reqwest::Client::new();
    let boards = format!("http://{host}/api/boards");
    let created: Value = client
        .post(&boards)
        .bearer_auth(owner["token"].as_str().unwrap())
        .json(&json!({"title":"With screenshot"}))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let id = created["id"].as_str().unwrap();
    let board = format!("{boards}/{id}");
    let image: Value = client
        .post(format!("{board}/images"))
        .header("content-type", "image/png")
        .body(png.clone())
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let objects = json!([
        {"id":"photo","kind":"image","image":image["image"],"x":0,"y":0,"w":25,"h":25},
        {"id":"card","kind":"artifact","review":review.strip_prefix("/reviews/").unwrap(),"x":0,"y":0,"w":500,"h":350}
    ]);
    let snapshot = post_json(
        &host,
        &format!("/api/boards/{id}"),
        "Content-Type: application/json\r\n",
        &json!({"version":1,"put":objects}),
        200,
    );
    let saved = client
        .post(format!("{board}/context/photo"))
        .header("content-type", "image/png")
        .header("x-scena-context", snapshot["context_key"].as_str().unwrap())
        .body(png)
        .send()
        .await
        .unwrap();
    assert_eq!(saved.status(), StatusCode::NO_CONTENT);
    (id.to_owned(), objects)
}

#[tokio::test]
async fn publish_checks_upload_status_and_screenshot_dependencies() {
    use std::sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    };
    let profile = Profile::new();
    let (local, mut objects) = canvas_with_screenshot(&profile).await;
    let board = Uuid::new_v4();
    let review = Uuid::new_v4();
    objects[1]["review"] = json!(review);
    for case in [
        "image redirect",
        "screenshot redirect",
        "removed review",
        "replaced review",
        "missing screenshot",
        "success",
    ] {
        let uploaded = Arc::new(AtomicBool::new(false));
        let sent = uploaded.clone();
        let confirmed = uploaded.clone();
        let image = json!({"image":objects[0]["image"]});
        let mut visible = objects.clone();
        if case == "removed review" {
            visible.as_array_mut().unwrap().pop();
        } else if case == "replaced review" {
            visible[1]["review"] = json!(Uuid::new_v4());
        }
        let router = Router::new()
            .route(
                "/api/publish",
                post(move || async move { Json(json!({"review_id":review})) }),
            )
            .route(
                "/api/boards",
                post(move || async move { Json(json!({"id":board})) }),
            )
            .route(
                &format!("/api/boards/{board}/images"),
                post(move || async move {
                    let status = if case == "image redirect" {
                        StatusCode::TEMPORARY_REDIRECT
                    } else {
                        StatusCode::OK
                    };
                    (status, Json(image))
                }),
            )
            .route(
                &format!("/api/boards/{board}"),
                get(move || async move {
                    // Even after a redirect the read endpoint can return a valid snapshot.
                    let screenshots = if confirmed.load(Ordering::SeqCst) && case != "missing screenshot" {
                        vec!["photo"]
                    } else {
                        vec![]
                    };
                    Json(json!({
                        "id":board, "objects":visible, "context_key":"key", "screenshots":screenshots
                    }))
                }),
            )
            .route(
                &format!("/api/boards/{board}/context/photo"),
                post(move || async move {
                    sent.store(true, Ordering::SeqCst);
                    if case == "screenshot redirect" {
                        StatusCode::TEMPORARY_REDIRECT
                    } else {
                        StatusCode::NO_CONTENT
                    }
                }),
            );
        let output = run_remote(&profile, router, &["publish", &local]).await;
        assert_eq!(
            uploaded.load(Ordering::SeqCst),
            !matches!(
                case,
                "image redirect" | "removed review" | "replaced review"
            ),
            "{case}: {output:?}"
        );
        if case == "success" {
            assert!(output.status.success(), "{output:?}");
            continue;
        }
        assert!(!output.status.success(), "{case}: {output:?}");
        let error = String::from_utf8(output.stderr).unwrap();
        assert!(
            error.contains(&board.to_string()) && error.contains(&review.to_string()),
            "{error}"
        );
        let expected = match case {
            "removed review" | "replaced review" => "changed at object card",
            "missing screenshot" => "Could not confirm screenshot photo",
            _ => "307",
        };
        assert!(error.contains(expected), "{case}: {error}");
    }
}

#[tokio::test]
async fn add_keeps_the_uploaded_review_id_when_placement_is_unconfirmed() {
    let profile = Profile::new();
    let file = profile.fixture();
    let board = Uuid::new_v4();
    let review = Uuid::new_v4();
    for status in [StatusCode::CONFLICT, StatusCode::OK] {
        let (sent, mut received) = tokio::sync::mpsc::unbounded_channel();
        let router = Router::new()
            .route(
                "/api/publish",
                post(move || async move { Json(json!({"review_id":review})) }),
            )
            .route(
                &format!("/api/boards/{board}"),
                get(|| async { Json(json!({"role":"editor","version":7})) }).post(
                    move |Json(patch): Json<Value>| async move {
                        sent.send(patch).unwrap();
                        // Either a concurrent edit or a missing response body.
                        status
                    },
                ),
            );
        let error = remote_error(
            &profile,
            router,
            &[
                "add",
                &board.to_string(),
                file.to_str().unwrap(),
                "--x",
                "0",
                "--y",
                "0",
                "--version",
                "7",
            ],
        )
        .await;
        let patch = received.try_recv().unwrap();
        assert!(received.try_recv().is_err());
        assert_eq!(patch["version"], 7);
        assert_eq!(patch["put"][0]["review"], review.to_string());
        assert!(
            error.contains(&format!("Published review {review}")),
            "{error}"
        );
        assert!(error.contains(&board.to_string()));
        assert!(error.contains(patch["put"][0]["id"].as_str().unwrap()));
        if status == StatusCode::CONFLICT {
            assert!(error.contains("409"), "{error}");
        }
    }
}

#[tokio::test]
async fn publish_reports_only_confirmed_ids_after_an_incomplete_response() {
    let profile = Profile::new();
    let created = profile
        .cmd()
        .args(["--local", "canvas", "create", "Example"])
        .output()
        .unwrap();
    assert!(created.status.success(), "{created:?}");
    let local: Value = serde_json::from_slice(&created.stdout).unwrap();
    let local_id = local["id"].as_str().unwrap();
    let added = profile
        .cmd()
        .args(["--local", "canvas", "add", local_id])
        .arg(profile.fixture())
        .args(["--x", "0", "--y", "0"])
        .output()
        .unwrap();
    assert!(added.status.success(), "{added:?}");
    let board = Uuid::new_v4();
    let review = Uuid::new_v4();
    for confirmed in [true, false] {
        let router = Router::new()
            .route(
                "/api/publish",
                post(move || async move { Json(json!({"review_id":review})) }),
            )
            .route(
                "/api/boards",
                post(move || async move {
                    if confirmed {
                        json!({"id":board}).to_string()
                    } else {
                        "{".to_owned()
                    }
                }),
            )
            .route(
                &format!("/api/boards/{board}"),
                get(|| async { StatusCode::BAD_GATEWAY }),
            );
        let error = remote_error(&profile, router, &["publish", local_id]).await;
        assert!(error.contains(&review.to_string()), "{error}");
        if confirmed {
            assert!(
                error.contains(&format!("Created canvas {board}")),
                "{error}"
            );
            assert!(error.contains("502"));
        } else {
            assert!(
                error.contains("Could not confirm canvas creation"),
                "{error}"
            );
            assert!(!error.contains("Created canvas"));
        }
    }
}
