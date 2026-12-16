// Images are board content. Unlike screenshots of a live viewport they don't
// contain other reviews, and may be reused by several placements and undo.
use super::*;
use axum::{
    body::Bytes,
    http::{HeaderMap, header},
};
use sha2::{Digest, Sha256};

pub(super) async fn upload(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path(id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response> {
    if !headers
        .get(header::CONTENT_TYPE)
        .is_some_and(|v| v == "image/png")
        || !context::png(&body)
    {
        return Err(StoreError::Invalid.into());
    }
    let mut tx = client.write(&app).await?;
    let board = db::snapshot(&mut tx, client.0.as_ref(), &id).await?;
    if client.1.unwrap_or(board.role) != ArtifactRole::Editor {
        return Err(StoreError::Forbidden.into());
    }
    let digest = format!("{:x}", Sha256::digest(&body));
    db::prune_images(&mut tx, &id).await?;
    let (used, count): (i64, i64) = sqlx::query_as(
        "SELECT coalesce(sum(length(png)),0),count(*) FROM board_images WHERE board_id=$1 AND digest<>$2")
        .bind(&id).bind(&digest).fetch_one(&mut *tx).await.map_err(StoreError::from)?;
    if used + body.len() as i64 > 64 * 1024 * 1024 || count >= 1024 {
        return Ok(StatusCode::PAYLOAD_TOO_LARGE.into_response());
    }
    sqlx::query(
        "INSERT INTO board_images(board_id,digest,png) VALUES($1,$2,$3)
        ON CONFLICT(board_id,digest) DO UPDATE SET touched=unixepoch()",
    )
    .bind(&id)
    .bind(&digest)
    .bind(body.as_ref())
    .execute(&mut *tx)
    .await
    .map_err(StoreError::from)?;
    tx.commit().await.map_err(StoreError::from)?;
    Ok(Json(serde_json::json!({"image": digest})).into_response())
}

pub(super) async fn load(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path((id, digest)): Path<(String, String)>,
) -> Result<Response> {
    let mut tx = client.read(&app).await?;
    let board = db::snapshot(&mut tx, client.0.as_ref(), &id).await?;
    if !board
        .objects
        .iter()
        .any(|o| o.image.as_ref() == Some(&digest))
    {
        return Err(StoreError::NotFound.into());
    }
    respond(&mut tx, &id, &digest).await
}

pub(super) async fn requested(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path((board, request, digest)): Path<(uuid::Uuid, uuid::Uuid, String)>,
    headers: HeaderMap,
) -> Result<Response> {
    requests::authorize_consumer(&app, &client, &headers)?;
    let mut tx = client.read(&app).await?;
    let id = board.to_string();
    let saved = db::requests::show(&mut tx, client.0.as_ref(), &id, &request.to_string()).await?;
    if !saved
        .objects
        .iter()
        .any(|object| object.image.as_ref() == Some(&digest))
    {
        return Err(StoreError::NotFound.into());
    }
    respond(&mut tx, &id, &digest).await
}

async fn respond(conn: &mut sqlx::AnyConnection, id: &str, digest: &str) -> Result<Response> {
    let bytes: Vec<u8> =
        sqlx::query_scalar("SELECT png FROM board_images WHERE board_id=$1 AND digest=$2")
            .bind(id)
            .bind(digest)
            .fetch_optional(&mut *conn)
            .await
            .map_err(StoreError::from)?
            .ok_or(StoreError::NotFound)?;
    Ok((
        [
            (header::CONTENT_TYPE, "image/png"),
            (header::CACHE_CONTROL, "no-store"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        bytes,
    )
        .into_response())
}
