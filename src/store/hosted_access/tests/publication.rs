use super::*;

async fn start(f: &Fixture) -> (Http, String) {
    hosted_publication::install(f.store.pool()).await.unwrap();
    let path = format!("/api/reviews/{}/access/publication", f.id);
    (Http::start(f).await, path)
}

fn withdraw(http: &Http, path: &str) -> RequestBuilder {
    http.client
        .delete(format!("{}{path}", http.base))
        .header("host", "app.example.org")
}

fn public_path(link: &Value) -> &str {
    link["url"]
        .as_str()
        .unwrap()
        .strip_prefix("https://app.example.org")
        .unwrap()
}

fn head(http: &Http, path: &str) -> RequestBuilder {
    http.client
        .head(format!("{}{path}", http.base))
        .header("host", "app.example.org")
}

fn assert_policy(response: &reqwest::Response, directives: &[&str]) {
    let headers = response.headers();
    assert_eq!(headers["cache-control"], "no-store");
    assert_eq!(headers["referrer-policy"], "no-referrer");
    let csp = headers["content-security-policy"].to_str().unwrap();
    for directive in directives {
        assert!(
            csp.split(';').map(str::trim).any(|d| d == *directive),
            "{csp}"
        );
    }
}

async fn page(http: &Http, path: &str) -> (String, String) {
    let response = http.get(path).send().await.unwrap();
    assert_eq!(response.status(), 200);
    assert_policy(
        &response,
        &[
            "frame-src https://preview.example.org",
            "frame-ancestors 'none'",
        ],
    );
    let html = response.text().await.unwrap();
    let (_, src) = html
        .split_once("src=\"https://preview.example.org")
        .unwrap();
    let (preview, _) = src.split_once('"').unwrap();
    assert!(preview.starts_with(&format!("/preview{path}/")));
    let preview = preview.to_owned();
    (html, preview)
}

fn preview(http: &Http, path: &str) -> RequestBuilder {
    http.client
        .get(format!("{}{path}", http.base))
        .header("host", "preview.example.org")
}

#[tokio::test]
async fn publishing_and_withdrawing_require_manage_access_and_valid_browser_writes() {
    let f = Fixture::new().await;
    let (http, path) = start(&f).await;
    let editor = cli(&f.store, "member").await;
    let outsider = cli(&f.store, "outsider").await;
    let (cookie, csrf) = browser(&f, "owner").await;
    let mut tx = f.store.access_tx().await.unwrap();
    grant(&mut tx, &f.id, "member", ArtifactRole::Editor, false)
        .await
        .unwrap();
    let automation = issue_automation(&mut tx, &f.owner, &f.id, ArtifactRole::Editor, 600)
        .await
        .unwrap();
    // Manage access does not require the Editor role.
    grant(&mut tx, &f.id, "owner", ArtifactRole::Viewer, true)
        .await
        .unwrap();
    tx.commit().await.unwrap();

    let input = json!({"revision":f.rev, "title":"Untitled artifact"});
    let access = format!("/api/reviews/{}/access", f.id);
    let management = || http.get(&access).header("cookie", &cookie);
    let mut active = Value::Null;
    for publish in [true, false] {
        let request = || {
            if publish {
                http.post(&path).json(&input)
            } else {
                withdraw(&http, &path)
            }
        };
        assert_eq!(status(request()).await, 404);
        assert_eq!(status(request().bearer_auth(&outsider)).await, 404);
        assert_eq!(status(request().bearer_auth(&editor)).await, 403);
        assert_eq!(
            status(request().bearer_auth(automation["token"].as_str().unwrap())).await,
            403
        );
        let browser_write =
            |origin: &str| request().header("cookie", &cookie).header("origin", origin);
        assert_eq!(status(browser_write("https://app.example.org")).await, 403);
        assert_eq!(
            status(browser_write("https://preview.example.org").header("x-scena-csrf", &csrf))
                .await,
            403
        );
        assert_eq!(read(management()).await["publication"], active);
        let valid = browser_write("https://app.example.org").header("x-scena-csrf", &csrf);
        if publish {
            active = read(valid).await;
            assert_eq!(active["revision"], f.rev);
        } else {
            assert_eq!(status(valid).await, 204);
            assert!(read(management()).await["publication"].is_null());
        }
    }
}

#[tokio::test]
async fn public_preview_is_single_use_offline_and_excludes_private_feedback() {
    let f = Fixture::new().await;
    let (http, path) = start(&f).await;
    let owner = cli(&f.store, "owner").await;
    let title = r#"Plans & "estimates" <draft>"#;
    let html = r#"<meta name="scena:connect" content="https://api.example.org"><p>Report</p>"#;
    let saved = read(http.post("/api/publish").bearer_auth(&owner).json(&json!({
        "review":f.id,"title":title,"html":html,"allow_connect":["https://api.example.org"]
    })))
    .await;
    assert_eq!(saved["connect_allowed"], json!(["https://api.example.org"]));
    let review = format!("/api/reviews/{}", f.id);
    read(http.post(&format!("{review}/threads")).bearer_auth(&owner).json(&json!({
        "attempt":Uuid::new_v4(),"revision":saved["revision"],"body":"Internal discussion",
        "target":{"anchor":"intro","label":"Report","quote":"","before":"","after":"","truncated":false}
    }))).await;
    let link = read(http.post(&path).bearer_auth(&owner).json(&json!({
        "revision":saved["revision"], "title":title
    })))
    .await;
    let public = public_path(&link);
    assert!(public.starts_with("/public/"));
    assert_eq!(status(head(&http, public)).await, 200);
    let tickets: i64 = sqlx::query_scalar("SELECT count(*) FROM hosted_public_tickets")
        .fetch_one(f.store.pool())
        .await
        .unwrap();
    assert_eq!(tickets, 0);
    let (shell, ticket) = page(&http, public).await;
    let escaped = "Plans &amp; &quot;estimates&quot; &lt;draft&gt;";
    assert!(shell.contains(&format!("<title>{escaped}</title>")));
    assert!(shell.contains(&format!(r#"title="{escaped}""#)));
    assert!(shell.contains(r#"sandbox="allow-scripts""#));
    assert!(!shell.contains("Internal discussion"));
    assert!(!shell.contains(&f.id));
    assert_eq!(status(http.get(&review)).await, 401);
    assert_eq!(status(http.get(&ticket)).await, 404);
    assert_eq!(
        status(preview(&http, &ticket).header("sec-fetch-dest", "document")).await,
        404
    );
    let iframe = || preview(&http, &ticket).header("sec-fetch-dest", "iframe");
    let response = iframe().send().await.unwrap();
    assert_eq!(response.status(), 200);
    assert_policy(
        &response,
        &[
            "sandbox allow-scripts",
            "connect-src 'none'",
            "frame-ancestors https://app.example.org",
        ],
    );
    assert_eq!(response.text().await.unwrap(), html);
    assert_eq!(status(iframe()).await, 404);
}

#[tokio::test]
async fn replacing_or_withdrawing_a_public_link_revokes_pending_previews_once() {
    let f = Fixture::new().await;
    let (http, path) = start(&f).await;
    let owner = cli(&f.store, "owner").await;
    let publish = |input: &Value| http.post(&path).bearer_auth(&owner).json(input);
    let original = json!({"revision":f.rev,"title":"Untitled artifact"});
    let first = read(publish(&original)).await;
    assert_eq!(read(publish(&original)).await, first);

    let saved = read(http.post("/api/publish").bearer_auth(&owner).json(&json!({
        "review":f.id,"html":doc("Revised").html,"title":"Second edition"
    })))
    .await;
    for stale in [
        json!({"revision":f.rev,"title":saved["title"]}),
        json!({"revision":saved["revision"],"title":original["title"]}),
    ] {
        assert_eq!(status(publish(&stale)).await, 409);
    }
    let old = public_path(&first);
    let (shell, issued) = page(&http, old).await;
    assert!(shell.contains("<title>Untitled artifact</title>"));
    assert_eq!(
        preview(&http, &issued)
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap(),
        doc("private").html
    );
    let (_, outstanding) = page(&http, old).await;

    let second = read(publish(
        &json!({"revision":saved["revision"],"title":saved["title"]}),
    ))
    .await;
    let current = public_path(&second);
    assert_ne!(old, current);
    assert_eq!(status(http.get(old)).await, 404);
    assert_eq!(status(preview(&http, &outstanding)).await, 404);
    let (_, outstanding) = page(&http, current).await;
    for _ in 0..2 {
        assert_eq!(
            status(withdraw(&http, &path).bearer_auth(&owner)).await,
            204
        );
    }
    assert_eq!(status(http.get(current)).await, 404);
    assert_eq!(status(head(&http, current)).await, 404);
    assert_eq!(status(preview(&http, &outstanding)).await, 404);

    let events: Vec<(String, String)> = sqlx::query_as(
        "SELECT event,subject FROM access_audit
         WHERE resource=$1 AND event LIKE 'public.%' ORDER BY id",
    )
    .bind(&f.id)
    .fetch_all(f.store.pool())
    .await
    .unwrap();
    let expected: Vec<_> = [old, current]
        .into_iter()
        .flat_map(|path| {
            let id = path.strip_prefix("/public/").unwrap();
            ["public.publish", "public.withdraw"].map(|event| (event.to_owned(), id.to_owned()))
        })
        .collect();
    assert_eq!(events, expected);
}

#[tokio::test]
async fn instance_theme_reaches_anonymous_pages_but_stays_out_of_published_html() {
    let f = Fixture::new().await;
    hosted_publication::install(f.store.pool()).await.unwrap();
    let http =
        Http::start_with_theme(&f, Some(include_str!("../../../../deploy/theme/orbit.css"))).await;
    for path in [
        "/",
        "/administration",
        "/auth/invite/missing",
        "/auth/cli/expired",
    ] {
        let body = http.get(path).send().await.unwrap().text().await.unwrap();
        assert!(body.contains("Orbit</title>"), "{path}");
        assert!(body.contains("/assets/instance.css"));
        assert!(!body.contains("Return to Scena"));
    }
    assert_eq!(status(http.get("/assets/instance.css")).await, 200);
    let path = format!("/api/reviews/{}/access/publication", f.id);
    let owner = cli(&f.store, "owner").await;
    let link = read(http.post(&path).bearer_auth(&owner).json(&json!({
        "revision":f.rev, "title":"Untitled artifact"
    })))
    .await;
    let (shell, ticket) = page(&http, public_path(&link)).await;
    assert!(shell.contains(r#"data-surface="public""#));
    assert!(shell.contains(r#"rel="icon" href="data:image/png;base64,"#));
    assert!(shell.contains("--margin-paper: light-dark(#f3f4ff"));
    let html = preview(&http, &ticket)
        .header("sec-fetch-dest", "iframe")
        .send()
        .await
        .unwrap();
    assert_eq!(html.status(), 200);
    assert!(!html.text().await.unwrap().contains("Orbit"));
}
