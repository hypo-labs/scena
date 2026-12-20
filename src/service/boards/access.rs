use super::*;
use crate::store::hosted_access::{self as policy, AccessKind};
use axum::extract::Query;
use serde_json::{Value, json};

pub(super) fn routes() -> Router<Arc<BoardServer>> {
    Router::new()
        .route("/api/boards/{id}/access/people", get(directory))
        .route("/api/boards/{id}/access/audience", post(audience))
        .route("/api/boards/{id}/access/artifacts", post(approve_artifacts))
        .route("/api/boards/{id}/access/grants", post(add_people))
        .route(
            "/api/boards/{id}/access/grants/{person}",
            post(update_grant),
        )
        .route(
            "/api/boards/{id}/access/request",
            get(request_status).post(request_access),
        )
        .route("/api/boards/{id}/access/requests/{request}", post(decide))
        .route("/api/boards/{id}/access/invitations", post(invite))
        .route(
            "/api/boards/{id}/access/invitations/{invitation}",
            post(revoke),
        )
        .route("/api/boards/{id}/access/redeem", post(redeem))
}

async fn manager(client: &BoardClient, tx: &mut Tx, id: &str) -> Result<Principal> {
    let p = client.0.as_ref().ok_or(StoreError::NotFound)?;
    if !db::authorize(tx, Some(p), id).await?.manage {
        return Err(StoreError::Forbidden.into());
    }
    Ok(p.clone())
}
async fn human(client: &BoardClient, tx: &mut Tx) -> Result<Principal> {
    let p = client.0.as_ref().ok_or(StoreError::NotFound)?;
    policy::human(tx, p).await?;
    Ok(p.clone())
}
async fn done(app: &BoardServer, tx: Tx, access_changed: bool) -> Result<StatusCode> {
    tx.commit().await.map_err(StoreError::from)?;
    if access_changed {
        app.presence.notify_access();
    }
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn management(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    let mut tx = client.read(&app).await?;
    let p = manager(&client, &mut tx, &id).await?;
    Ok(Json(db::sharing::management(&mut tx, &p, &id).await?))
}
#[derive(Deserialize)]
struct Search {
    #[serde(default)]
    q: String,
}
async fn directory(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path(id): Path<String>,
    Query(input): Query<Search>,
) -> Result<Json<Value>> {
    let mut tx = client.read(&app).await?;
    manager(&client, &mut tx, &id).await?;
    Ok(Json(db::sharing::directory(&mut tx, &id, &input.q).await?))
}
async fn approve_artifacts(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path(id): Path<String>,
) -> Result<StatusCode> {
    let mut tx = client.write(&app).await?;
    let p = manager(&client, &mut tx, &id).await?;
    let changed = db::sharing::approve_legacy(&mut tx, &p, &id).await?;
    done(&app, tx, changed).await
}
async fn audience(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path(id): Path<String>,
    Json(input): Json<policy::Audience>,
) -> Result<StatusCode> {
    let mut tx = client.write(&app).await?;
    let p = manager(&client, &mut tx, &id).await?;
    db::sharing::audience(&mut tx, &p, &id, input).await?;
    done(&app, tx, true).await
}
async fn add_people(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path(id): Path<String>,
    Json(input): Json<policy::GrantInput>,
) -> Result<StatusCode> {
    let mut tx = client.write(&app).await?;
    let p = manager(&client, &mut tx, &id).await?;
    db::sharing::add_people(&mut tx, &p, &id, input).await?;
    done(&app, tx, true).await
}
async fn update_grant(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path((id, user_id)): Path<(String, String)>,
    Json(input): Json<policy::GrantUpdate>,
) -> Result<StatusCode> {
    let mut tx = client.write(&app).await?;
    let p = manager(&client, &mut tx, &id).await?;
    db::update_grant(
        &mut tx,
        &p,
        &id,
        db::Grant {
            user_id,
            role: input.role,
            manage_access: input.manage_access,
        },
    )
    .await?;
    done(&app, tx, true).await
}
async fn request_status(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    let mut tx = client.read(&app).await?;
    let p = human(&client, &mut tx).await?;
    Ok(Json(
        policy::request_status_for(AccessKind::Board, &mut tx, &p, &id).await?,
    ))
}
#[derive(Deserialize)]
struct Message {
    #[serde(default)]
    message: String,
}
async fn request_access(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path(id): Path<String>,
    Json(input): Json<Message>,
) -> Result<Json<Value>> {
    let mut tx = client.write(&app).await?;
    let p = human(&client, &mut tx).await?;
    let result =
        policy::request_access_for(AccessKind::Board, &mut tx, &p, &id, &input.message).await?;
    done(&app, tx, false).await?;
    Ok(Json(result))
}
async fn decide(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path((id, request)): Path<(String, String)>,
    Json(input): Json<policy::Decision>,
) -> Result<StatusCode> {
    let mut tx = client.write(&app).await?;
    let p = manager(&client, &mut tx, &id).await?;
    let approved = input.decision == "approve";
    policy::decide_for(AccessKind::Board, &mut tx, &p, &id, &request, input).await?;
    done(&app, tx, approved).await
}
async fn invite(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path(id): Path<String>,
    Json(input): Json<policy::InviteInput>,
) -> Result<Json<Value>> {
    let mut tx = client.write(&app).await?;
    let p = manager(&client, &mut tx, &id).await?;
    let (token, changed) = policy::invite_for(AccessKind::Board, &mut tx, &p, &id, input).await?;
    done(&app, tx, changed).await?;
    Ok(Json(json!({"url":format!("/boards/{id}?invite={token}")})))
}
#[derive(Deserialize)]
struct InvitationAction {
    action: String,
}
async fn revoke(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path((id, invitation)): Path<(String, String)>,
    Json(input): Json<InvitationAction>,
) -> Result<StatusCode> {
    let mut tx = client.write(&app).await?;
    let p = manager(&client, &mut tx, &id).await?;
    if input.action != "revoke" {
        return Err(StoreError::Invalid.into());
    }
    policy::revoke_invite_for(AccessKind::Board, &mut tx, &p, &id, &invitation).await?;
    done(&app, tx, false).await
}
#[derive(Deserialize)]
struct Token {
    token: String,
}
async fn redeem(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path(id): Path<String>,
    Json(input): Json<Token>,
) -> Result<Json<Value>> {
    let mut tx = client.write(&app).await?;
    let p = human(&client, &mut tx).await?;
    let result = policy::redeem_for(AccessKind::Board, &mut tx, &p, &id, &input.token).await?;
    done(&app, tx, result["status"] == "approved").await?;
    Ok(Json(result))
}
