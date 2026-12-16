// A screenshot may show other previews behind the selected object. Keep its
// original review dependencies even if a collaborator moves that object later.
use super::*;
use crate::store::hosted_access::ArtifactRole;
use axum::{
    body::Bytes,
    http::{HeaderMap, header},
};

pub(super) const LIMIT: usize = 4 * 1024 * 1024;

pub(super) fn png(bytes: &[u8]) -> bool {
    bytes.len() >= 45
        && bytes.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR")
        && bytes.ends_with(b"\0\0\0\0IEND\xaeB\x60\x82")
        && [16, 20].into_iter().all(|pos| {
            (1..=4096).contains(&u32::from_be_bytes(bytes[pos..pos + 4].try_into().unwrap()))
        })
}

pub(super) async fn save(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path((id, object)): Path<(String, String)>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<StatusCode> {
    if !headers
        .get(header::CONTENT_TYPE)
        .is_some_and(|v| v == "image/png")
        || !png(&body)
    {
        return Err(StoreError::Invalid.into());
    }
    use sha2::{Digest, Sha256};
    let digest = format!("{:x}", Sha256::digest(&body));
    let artifacts = app.store().artifacts();
    let mut uploaded = false;
    // Recheck access, board state and quota after releasing the SQL connection for upload.
    let (mut tx, reviews) = loop {
        let mut tx = client.write(&app).await?;
        let board = db::snapshot(&mut tx, client.0.as_ref(), &id).await?;
        if client.1.unwrap_or(board.role) != ArtifactRole::Editor
            || !board.objects.iter().any(|o| o.id == object)
        {
            return Err(StoreError::Forbidden.into());
        }
        if !headers
            .get("x-scena-context")
            .is_some_and(|value| value.as_bytes() == board.context_key.as_bytes())
        {
            return Err(StoreError::Stale.into());
        }
        let reviews: HashSet<_> = board
            .objects
            .iter()
            .filter_map(|o| o.review.clone())
            .collect();
        let used: i64 = sqlx::query_scalar(
            "SELECT CAST(coalesce(sum(coalesce(external_size,length(png))),0) AS BIGINT)
             FROM board_context WHERE board_id=$1 AND object_id<>$2",
        )
        .bind(&id)
        .bind(&object)
        .fetch_one(&mut *tx)
        .await
        .map_err(StoreError::from)?;
        if used + body.len() as i64 > 64 * 1024 * 1024 {
            return Ok(StatusCode::PAYLOAD_TOO_LARGE);
        }

        if artifacts.is_external() && !uploaded {
            tx.rollback().await.map_err(StoreError::from)?;
            artifacts.upload(&digest, &body).await?;
            uploaded = true;
            continue;
        }
        break (tx, reviews);
    };
    let (inline, size) = artifacts.bind_payload(&mut tx, &body, false).await?;
    sqlx::query(
        "INSERT INTO board_context(board_id,object_id,reviews,png,external_size,external_digest) VALUES($1,$2,$3,$4,$5,$6)
        ON CONFLICT(board_id,object_id) DO UPDATE SET reviews=excluded.reviews,png=excluded.png, external_size=excluded.external_size,external_digest=excluded.external_digest",
    )
    .bind(&id)
    .bind(&object)
    .bind(serde_json::to_string(&reviews).map_err(StoreError::from)?)
    .bind(inline).bind(size).bind(size.map(|_| digest))
    .execute(&mut *tx)
    .await
    .map_err(StoreError::from)?;
    sqlx::query("UPDATE boards SET version=version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=$1")
        .bind(&id).execute(&mut *tx).await.map_err(StoreError::from)?;
    tx.commit().await.map_err(StoreError::from)?;
    app.notify(&id);
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn load(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path((id, object)): Path<(String, String)>,
) -> Result<Response> {
    let mut tx = client.read(&app).await?;
    let board = db::snapshot(&mut tx, client.0.as_ref(), &id).await?;
    if !board.screenshots.contains(&object) {
        return Err(StoreError::NotFound.into());
    }
    let (inline,size,digest):(_,_,Option<String>) =
        sqlx::query_as("SELECT png,external_size,external_digest FROM board_context WHERE board_id=$1 AND object_id=$2")
            .bind(&id)
            .bind(&object)
            .fetch_one(&mut *tx)
            .await
            .map_err(StoreError::from)?;
    drop(tx);
    let bytes = app
        .store()
        .artifacts()
        .resolve(&digest.unwrap_or_default(), inline, size)
        .await?;
    Ok((
        [
            (header::CONTENT_TYPE, "image/png"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        bytes,
    )
        .into_response())
}
