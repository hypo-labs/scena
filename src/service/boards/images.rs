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
    let digest = format!("{:x}", Sha256::digest(&body));
    let artifacts = app.store().artifacts();
    let mut uploaded = false;
    // Recheck access, board state and quota after releasing the SQL connection for upload.
    let mut tx = loop {
        let mut tx = client.write(&app).await?;
        let access = db::authorize(&mut tx, client.0.as_ref(), &id).await?;
        if client.1.unwrap_or(access.role) != ArtifactRole::Editor {
            return Err(StoreError::Forbidden.into());
        }

        db::prune_images(&mut tx, &id).await?;
        let (used, count): (i64, i64) = sqlx::query_as(
            "SELECT CAST(coalesce(sum(coalesce(external_size,length(png))),0) AS BIGINT),
                        count(*)
                 FROM board_images WHERE board_id=$1 AND digest<>$2",
        )
        .bind(&id)
        .bind(&digest)
        .fetch_one(&mut *tx)
        .await
        .map_err(StoreError::from)?;
        if used + body.len() as i64 > 128 * 1024 * 1024 || count >= db::MAX_OBJECTS as i64 {
            return Ok(StatusCode::PAYLOAD_TOO_LARGE.into_response());
        }
        if artifacts.is_external() && !uploaded {
            let touched = sqlx::query(
                "UPDATE board_images SET touched=unixepoch()
                 WHERE board_id=$1 AND digest=$2 AND external_size IS NULL",
            )
            .bind(&id)
            .bind(&digest)
            .execute(&mut *tx)
            .await
            .map_err(StoreError::from)?;
            if touched.rows_affected() != 0 {
                tx.commit().await.map_err(StoreError::from)?;
                return Ok(Json(serde_json::json!({"image":digest})).into_response());
            }
            tx.rollback().await.map_err(StoreError::from)?;
            artifacts.upload(&digest, &body).await?;
            uploaded = true;
            continue;
        }
        break tx;
    };
    let (inline, size) = artifacts.bind_payload(&mut tx, &body, false).await?;
    sqlx::query(
        "INSERT INTO board_images(board_id,digest,png,external_size) VALUES($1,$2,$3,$4)
        ON CONFLICT(board_id,digest) DO UPDATE SET touched=unixepoch()",
    )
    .bind(&id)
    .bind(&digest)
    .bind(inline)
    .bind(size)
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
    respond(app.store(), tx, &id, &digest).await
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
    respond(app.store(), tx, &id, &digest).await
}

async fn respond(
    store: &Store,
    mut conn: sqlx::Transaction<'_, sqlx::Any>,
    id: &str,
    digest: &str,
) -> Result<Response> {
    let (inline, size) = sqlx::query_as(
        "SELECT png,external_size FROM board_images WHERE board_id=$1 AND digest=$2",
    )
    .bind(id)
    .bind(digest)
    .fetch_optional(&mut *conn)
    .await
    .map_err(StoreError::from)?
    .ok_or(StoreError::NotFound)?;
    drop(conn);
    let bytes = store.artifacts().resolve(digest, inline, size).await?;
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
