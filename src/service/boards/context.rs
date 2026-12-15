// A screenshot may show other previews behind the selected object. Keep its
// original review dependencies even if a collaborator moves that object later.
use super::*;
use crate::store::hosted_access::ArtifactRole;
use axum::{
    body::Bytes,
    http::{HeaderMap, header},
};

pub(super) const LIMIT: usize = 4 * 1024 * 1024;

fn png(bytes: &[u8]) -> bool {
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
    let mut tx = client.write(&app).await?;
    let board = db::snapshot(&mut tx, client.0.as_ref(), &id).await?;
    if client.1.unwrap_or(board.role) != ArtifactRole::Editor
        || !board.objects.iter().any(|o| o.id == object)
    {
        return Err(StoreError::Forbidden.into());
    }
    let reviews: HashSet<_> = board
        .objects
        .iter()
        .filter_map(|o| o.review.as_ref())
        .collect();
    let used: i64 = sqlx::query_scalar(
        "SELECT coalesce(sum(length(png)),0) FROM board_context WHERE board_id=? AND object_id<>?",
    )
    .bind(&id)
    .bind(&object)
    .fetch_one(&mut *tx)
    .await
    .map_err(StoreError::from)?;
    if used + body.len() as i64 > 64 * 1024 * 1024 {
        return Ok(StatusCode::PAYLOAD_TOO_LARGE);
    }
    sqlx::query(
        "INSERT INTO board_context(board_id,object_id,reviews,png) VALUES(?,?,?,?)
        ON CONFLICT(board_id,object_id) DO UPDATE SET reviews=excluded.reviews,png=excluded.png",
    )
    .bind(&id)
    .bind(&object)
    .bind(serde_json::to_string(&reviews).map_err(StoreError::from)?)
    .bind(body.as_ref())
    .execute(&mut *tx)
    .await
    .map_err(StoreError::from)?;
    sqlx::query("UPDATE boards SET version=version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?")
        .bind(&id).execute(&mut *tx).await.map_err(StoreError::from)?;
    tx.commit().await.map_err(StoreError::from)?;
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn load(
    State(app): State<Arc<BoardServer>>,
    client: BoardClient,
    Path((id, object)): Path<(String, String)>,
) -> Result<Response> {
    let mut tx = client.read(&app).await?;
    let board = db::snapshot(&mut tx, client.0.as_ref(), &id).await?;
    if !board.objects.iter().any(|o| o.id == object) {
        return Err(StoreError::NotFound.into());
    }
    let (reviews, bytes): (String, Vec<u8>) =
        sqlx::query_as("SELECT reviews,png FROM board_context WHERE board_id=? AND object_id=?")
            .bind(&id)
            .bind(&object)
            .fetch_one(&mut *tx)
            .await
            .map_err(StoreError::from)?;
    let reviews: Vec<String> = serde_json::from_str(&reviews).map_err(StoreError::from)?;
    if !reviews
        .iter()
        .all(|r| board.objects.iter().any(|o| o.review.as_ref() == Some(r)))
    {
        return Err(StoreError::NotFound.into());
    }
    Ok((
        [
            (header::CONTENT_TYPE, "image/png"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        bytes,
    )
        .into_response())
}
