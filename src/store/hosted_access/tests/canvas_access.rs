use super::*;

struct Canvas {
    http: Http,
    id: String,
    owner: String,
    member: String,
    outsider: String,
}

impl Canvas {
    async fn new(f: &Fixture) -> Self {
        let http = Http::start(f).await;
        let owner = cli(&f.store, "owner").await;
        let canvas = read(http.post("/api/boards").bearer_auth(&owner).json(&json!({
            "title":"Design","objects":[
                {"id":"card","kind":"artifact","x":0,"y":0,"w":80,"h":50,"review":f.id}
            ]
        })))
        .await;
        Self {
            http,
            owner,
            id: canvas["id"].as_str().unwrap().into(),
            member: cli(&f.store, "member").await,
            outsider: cli(&f.store, "outsider").await,
        }
    }

    fn get(&self, token: &str, path: &str) -> RequestBuilder {
        self.http
            .get(&format!("/api/boards/{}{path}", self.id))
            .bearer_auth(token)
    }

    fn post(&self, token: &str, path: &str, body: Value) -> RequestBuilder {
        self.http
            .post(&format!("/api/boards/{}/access/{path}", self.id))
            .bearer_auth(token)
            .json(&body)
    }
}

#[tokio::test]
async fn failed_batch_rolls_back_and_editing_does_not_grant_management() {
    let f = Fixture::new().await;
    let c = Canvas::new(&f).await;
    let grant =
        |people: Value| c.post(&c.owner, "grants", json!({"people":people,"role":"editor"}));
    assert_eq!(status(grant(json!(["member", "outsider"]))).await, 404);
    assert_eq!(status(c.get(&c.member, "")).await, 404);
    assert_eq!(status(grant(json!(["member"]))).await, 204);
    assert_eq!(read(c.get(&c.member, "")).await["role"], "editor");
    let delegate = |token: &str| {
        c.post(
            token,
            "grants/member",
            json!({"role":"viewer","manage_access":true}),
        )
    };
    assert_eq!(status(delegate(&c.member)).await, 403);
    assert_eq!(status(c.get(&c.member, "/access/people")).await, 403);
    assert_eq!(status(delegate(&c.owner)).await, 204);
    let directory = read(c.get(&c.member, "/access/people")).await;
    let ids: Vec<_> = directory["people"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| &p["id"])
        .collect();
    assert_eq!(ids, ["member", "owner"]);
}

#[tokio::test]
async fn private_requests_and_revocation_follow_canvas_and_placement_access() {
    let f = Fixture::new().await;
    let c = Canvas::new(&f).await;
    let review = || {
        c.http
            .get(&format!("/api/reviews/{}", f.id))
            .bearer_auth(&c.outsider)
    };
    for (decision, expected) in [("decline", "declined"), ("approve", "approved")] {
        let request = read(c.post(&c.outsider, "request", json!({"message":"Join"}))).await;
        assert_eq!(request["status"], "pending");
        assert_eq!(
            read(c.get(&c.member, "/access/request")).await["status"],
            "none"
        );
        assert_eq!(status(c.get(&c.outsider, "/access")).await, 404);
        assert_eq!(status(review()).await, 404);
        let overview = read(c.get(&c.owner, "/access")).await;
        let row = &overview["requests"][0];
        assert_eq!(row["person"]["id"], "outsider");
        let path = format!("requests/{}", row["id"].as_str().unwrap());
        let input = json!({"decision":decision, "role":"viewer"});
        assert_eq!(status(c.post(&c.owner, &path, input)).await, 204);
        assert_eq!(
            read(c.get(&c.outsider, "/access/request")).await["status"],
            expected
        );
    }
    assert_eq!(status(review()).await, 200);
    let revoke = c.post(&c.owner, "grants/outsider", json!({"role":null}));
    assert_eq!(status(revoke).await, 204);
    assert_eq!(status(review()).await, 404);
    assert_eq!(
        read(c.get(&c.outsider, "/access/request")).await["status"],
        "revoked"
    );
}

#[tokio::test]
async fn bound_invitation_grants_access_once_to_the_selected_account() {
    let f = Fixture::new().await;
    let c = Canvas::new(&f).await;
    // An identical verified email does not make two accounts interchangeable.
    sqlx::query("UPDATE hosted_users SET email='member@example.org' WHERE id='outsider'")
        .execute(f.store.pool())
        .await
        .unwrap();
    let invite = json!({"email":"member@example.org","role":"commenter","user_id":"member"});
    let result = read(c.post(&c.owner, "invitations", invite)).await;
    let prefix = format!("/boards/{}?invite=", c.id);
    let token = result["url"]
        .as_str()
        .unwrap()
        .strip_prefix(&prefix)
        .unwrap();
    let redeem = |user: &str| c.post(user, "redeem", json!({"token":token}));
    assert_eq!(status(redeem(&c.outsider)).await, 404);
    assert_eq!(read(redeem(&c.member)).await["status"], "approved");
    assert_eq!(read(c.get(&c.member, "")).await["role"], "commenter");
    assert_eq!(status(redeem(&c.member)).await, 404);
}

#[tokio::test]
async fn organization_access_reaches_legacy_placements_only_after_approval() {
    let f = Fixture::new().await;
    let c = Canvas::new(&f).await;
    let audience = |scope: &str| {
        c.post(
            &c.owner,
            "audience",
            json!({
                "audience":scope, "organization_role":"commenter"
            }),
        )
    };
    assert_eq!(status(audience("organization")).await, 204);
    // Older canvases could contain a placement without a sharing approval.
    sqlx::query("DELETE FROM board_review_shares WHERE board_id=$1")
        .bind(&c.id)
        .execute(f.store.pool())
        .await
        .unwrap();
    let review = || {
        c.http
            .get(&format!("/api/reviews/{}", f.id))
            .bearer_auth(&c.member)
    };
    assert_eq!(read(c.get(&c.member, "")).await["role"], "commenter");
    assert_eq!(status(c.get(&c.outsider, "")).await, 404);
    assert_eq!(status(c.post(&c.member, "artifacts", json!({}))).await, 403);
    assert_eq!(status(review()).await, 404);
    assert_eq!(status(c.post(&c.owner, "artifacts", json!({}))).await, 204);
    assert_eq!(status(review()).await, 200);
    assert_eq!(status(audience("specific")).await, 204);
    assert_eq!(status(review()).await, 404);
    assert_eq!(status(c.get(&c.member, "")).await, 404);
}
