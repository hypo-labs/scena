use super::*;

async fn browser(f: &Fixture, user: &str) -> (String, String) {
    let token = secret();
    sqlx::query("INSERT INTO hosted_credentials(id,user_id,kind,digest,expires_at) VALUES($1,$2,'browser',$3,unixepoch()+600)")
        .bind(Uuid::new_v4().to_string()).bind(user).bind(hosted_auth::credential_digest(&token)).execute(f.store.pool()).await.unwrap();
    let p = f
        .store
        .hosted_principal(&token, true)
        .await
        .unwrap()
        .unwrap();
    (
        format!("__Host-scena-session={token}"),
        p.csrf_token().unwrap().to_owned(),
    )
}

#[tokio::test]
async fn only_editor_cli_consumes_human_requests_and_commits_reply_with_ack() {
    let f = Fixture::new().await;
    let mut tx = f.store.access_tx().await.unwrap();
    grant(&mut tx, &f.id, "member", ArtifactRole::Commenter, false)
        .await
        .unwrap();
    let service = issue_automation(&mut tx, &f.owner, &f.id, ArtifactRole::Editor, 600)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let automation = service["token"].as_str().unwrap();
    let h = Http::start(&f).await;
    let owner = cli(&f.store, "owner").await;
    let member = cli(&f.store, "member").await;
    let outsider = cli(&f.store, "outsider").await;
    let member_session = browser(&f, "member").await;
    let owner_session = browser(&f, "owner").await;
    let post = |path: &str, (cookie, csrf): &(String, String)| {
        h.post(path)
            .header("cookie", cookie)
            .header("origin", "https://app.example.org")
            .header("x-scena-csrf", csrf)
    };
    let route = format!("/api/reviews/{}/threads", f.id);
    let watch = format!("{route}/watch");
    let request = json!({
        "attempt":Uuid::new_v4(), "revision":f.rev, "body":"Inspect title", "send_to_agent":true,
        "target":{"anchor":"intro","label":"Introduction","quote":"","before":"","after":"","truncated":false}
    });
    let status =
        |req: reqwest::RequestBuilder| async move { req.send().await.unwrap().status().as_u16() };
    let read = |req: reqwest::RequestBuilder| async move {
        req.send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .json::<Value>()
            .await
            .unwrap()
    };
    assert_eq!(
        status(h.post(&route).bearer_auth(automation).json(&request)).await,
        403
    );
    assert_eq!(
        status(h.post(&route).bearer_auth(&outsider).json(&request)).await,
        404
    );
    assert_eq!(
        status(
            h.post(&route)
                .header("cookie", &member_session.0)
                .json(&request)
        )
        .await,
        403
    );
    let enqueue = || post(&route, &member_session).json(&request);
    let thread = read(enqueue()).await;
    assert_eq!(thread["actor"]["name"], "member");
    assert_eq!(read(enqueue()).await, thread);
    let reference = format!("{}/{}", f.id, thread["thread"].as_str().unwrap());
    let pending = format!("/api/threads/{reference}/pending");
    let ack = format!("/api/threads/{reference}/ack");
    let replies = format!("/api/threads/{reference}/agent/replies");
    let reply = json!({"attempt":Uuid::new_v4(),"body":"Done","acknowledge":true});
    for path in [&watch, &pending, &ack, &replies] {
        assert_eq!(status(h.post(path).json(&reply)).await, 401);
        assert_eq!(
            status(h.post(path).bearer_auth(&outsider).json(&reply)).await,
            404
        );
        assert_eq!(
            status(h.post(path).bearer_auth(&member).json(&reply)).await,
            403
        );
        assert_eq!(
            status(h.post(path).bearer_auth(automation).json(&reply)).await,
            403
        );
        assert_eq!(status(post(path, &owner_session).json(&reply)).await, 403);
    }
    let consume = |path: &str| h.post(path).bearer_auth(&owner);
    assert_eq!(
        read(consume(&watch)).await,
        json!({"schema_version":1,"thread":reference})
    );
    assert_eq!(read(consume(&pending)).await, true);
    let mut invalid = reply.clone();
    invalid["body"] = json!("");
    assert_eq!(status(consume(&replies).json(&invalid)).await, 400);
    assert_eq!(read(consume(&pending)).await, true);
    let result = read(consume(&replies).json(&reply)).await;
    assert_eq!(result["actor"]["role"], "agent");
    assert_eq!(read(consume(&replies).json(&reply)).await, result);
    assert_eq!(read(consume(&pending)).await, false);
    assert_eq!(status(consume(&ack)).await, 204);
    let mut late = reply.clone();
    late["attempt"] = json!(Uuid::new_v4());
    assert_eq!(status(consume(&replies).json(&late)).await, 404);
    let snapshot = read(h.get(&format!("/api/reviews/{}", f.id)).bearer_auth(&owner)).await;
    assert_eq!(snapshot["threads"].as_array().unwrap().len(), 1);
    assert_eq!(snapshot["threads"][0]["lifecycle"], "open");
    assert_eq!(
        snapshot["threads"][0]["replies"].as_array().unwrap().len(),
        1
    );
}

#[tokio::test]
async fn watch_rechecks_editor_access_while_waiting() {
    let f = Fixture::new().await;
    let h = Http::start(&f).await;
    let member = cli(&f.store, "member").await;
    let mut tx = f.store.access_tx().await.unwrap();
    grant(&mut tx, &f.id, "member", ArtifactRole::Editor, false)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let route = format!("/api/reviews/{}/threads/watch", f.id);
    let watch = || h.post(&route).bearer_auth(&member);
    assert_eq!(
        h.post(&format!("{route}?check=true"))
            .bearer_auth(&member)
            .send()
            .await
            .unwrap()
            .status(),
        204
    );
    let waiting = tokio::spawn(watch().send());
    tokio::time::sleep(std::time::Duration::from_millis(150)).await;
    assert!(!waiting.is_finished());
    let mut tx = f.store.access_tx().await.unwrap();
    update_grant(
        &mut tx,
        &f.owner,
        &f.id,
        "member",
        GrantUpdate {
            role: Some(ArtifactRole::Commenter),
            manage_access: false,
        },
    )
    .await
    .unwrap();
    tx.commit().await.unwrap();
    assert_eq!(waiting.await.unwrap().unwrap().status(), 403);
}
