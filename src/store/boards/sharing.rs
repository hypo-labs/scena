use super::*;
use sqlx::Row;

// Sharing rights attach to a direct review relationship for as long as at
// least one placement remains on this canvas.
pub(super) async fn approve(
    conn: &mut AnyConnection,
    principal: &Principal,
    board: &str,
    review: &str,
) -> Result<()> {
    let affected = sqlx::query(
        "INSERT INTO board_review_shares(board_id,review) VALUES($1,$2) ON CONFLICT DO NOTHING",
    )
    .bind(board)
    .bind(review)
    .execute(&mut *conn)
    .await?
    .rows_affected();
    if affected > 0 {
        access::audit(conn, principal, board, "board_share_review", review).await?;
    }
    Ok(())
}

// Pre-existing references were allowed with read access alone. Promote them
// only during an explicit sharing action by a manager of each review.
pub(crate) async fn approve_legacy(
    conn: &mut AnyConnection,
    p: &Principal,
    board: &str,
) -> Result<()> {
    let reviews = unapproved(conn, board).await?;
    for review in &reviews {
        require_manage(conn, p, review).await?;
    }
    for review in reviews {
        approve(conn, p, board, &review).await?;
    }
    Ok(())
}

async fn unapproved(conn: &mut AnyConnection, board: &str) -> Result<Vec<String>> {
    let reviews: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT json_extract(object,'$.review') FROM board_objects o WHERE board_id=$1
         AND json_extract(object,'$.review') IS NOT NULL AND NOT EXISTS(
            SELECT 1 FROM board_review_shares s WHERE s.board_id=o.board_id AND s.review=json_extract(o.object,'$.review'))")
        .bind(board).fetch_all(&mut *conn).await?;
    Ok(reviews)
}

pub(crate) async fn invalidate_tickets(conn: &mut AnyConnection, board: &str) -> Result<()> {
    sqlx::query("DELETE FROM access_preview_tickets WHERE review IN (SELECT review FROM board_review_shares WHERE board_id=$1)")
        .bind(board).execute(conn).await?;
    Ok(())
}

pub(super) async fn prune(conn: &mut AnyConnection, board: &str) -> Result<()> {
    let removed: Vec<String> = sqlx::query_scalar("DELETE FROM board_review_shares AS s WHERE board_id=$1 AND NOT EXISTS(
        SELECT 1 FROM board_objects o WHERE o.board_id=s.board_id AND json_extract(o.object,'$.review')=s.review) RETURNING review")
        .bind(board).fetch_all(&mut *conn).await?;
    for review in removed {
        sqlx::query("DELETE FROM access_preview_tickets WHERE review=$1")
            .bind(review)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

pub(crate) async fn in_directory(conn: &mut AnyConnection, id: &str, user: &str) -> Result<bool> {
    Ok(sqlx::query_scalar::<_, crate::store::backend::Flag>(
        "SELECT EXISTS(SELECT 1 FROM hosted_memberships m JOIN boards b ON b.org_id=m.org_id WHERE b.id=$1 AND m.user_id=$2)
         OR EXISTS(SELECT 1 FROM board_grants WHERE board_id=$3 AND user_id=$4)")
        .bind(id).bind(user).bind(id).bind(user).fetch_one(conn).await?.0)
}

pub(crate) async fn directory(conn: &mut AnyConnection, id: &str, q: &str) -> Result<Value> {
    if q.len() > 256 {
        return Err(StoreError::Invalid);
    }
    let rows: Vec<(String,String,Option<String>)> = sqlx::query_as(
        "SELECT u.id,u.display_name,u.email FROM hosted_users u JOIN hosted_memberships m ON m.user_id=u.id
         JOIN boards b ON b.org_id=m.org_id WHERE b.id=$1 AND
         (instr(lower(u.display_name),lower($2))>0 OR instr(lower(COALESCE(u.email,'')),lower($3))>0)
         ORDER BY u.display_name,u.id LIMIT 50")
        .bind(id).bind(q).bind(q).fetch_all(conn).await?;
    Ok(
        json!({"people":rows.into_iter().map(|(id,name,email)|json!({"id":id,"name":name,"email":email})).collect::<Vec<_>>()}),
    )
}

pub(crate) async fn management(conn: &mut AnyConnection, p: &Principal, id: &str) -> Result<Value> {
    let org = management_org(conn, p, id).await?;
    let org_role: Option<String> =
        sqlx::query_scalar("SELECT org_role FROM board_audiences WHERE board_id=$1")
            .bind(id)
            .fetch_optional(&mut *conn)
            .await?;
    let rows = sqlx::query(
        "SELECT u.id,u.display_name,u.email,g.role,COALESCE(g.manage,0) manage,CASE WHEN m.role IS NOT NULL THEN a.org_role END inherited
         FROM boards b CROSS JOIN hosted_users u LEFT JOIN board_grants g ON g.board_id=b.id AND g.user_id=u.id
         LEFT JOIN hosted_memberships m ON m.org_id=b.org_id AND m.user_id=u.id LEFT JOIN board_audiences a ON a.board_id=b.id
         WHERE b.id=$1 AND (g.role IS NOT NULL OR (m.role IS NOT NULL AND a.org_role IS NOT NULL))
         ORDER BY u.display_name,u.id")
        .bind(id).fetch_all(&mut *conn).await?;
    let people = rows.iter().map(|r| Ok(json!({
        "id":r.try_get::<String,_>("id")?, "name":r.try_get::<String,_>("display_name")?,
        "email":r.try_get::<Option<String>,_>("email")?, "role":r.try_get::<Option<String>,_>("role")?,
        "manage_access":r.try_get::<i64,_>("manage")? != 0, "inherited_role":r.try_get::<Option<String>,_>("inherited")?
    }))).collect::<Result<Vec<_>>>()?;
    let needs_artifact_approval = !unapproved(conn, id).await?.is_empty();
    let (requests, invitations) =
        access::request_lists(access::AccessKind::Board, conn, id).await?;
    Ok(
        json!({"organization_id":org,"manage_access":true,"audience":if org_role.is_some(){"organization"}else{"specific"},
        "organization_role":org_role.as_deref().unwrap_or("viewer"),"people":people,"requests":requests,"invitations":invitations,
        "publication":null,"can_publish_publicly":false,"needs_artifact_approval":needs_artifact_approval}),
    )
}

pub(crate) async fn audience(
    conn: &mut AnyConnection,
    p: &Principal,
    id: &str,
    input: access::Audience,
) -> Result<()> {
    if input.organization_role == ArtifactRole::Editor {
        return Err(StoreError::Invalid);
    }
    match input.audience.as_str() {
        "organization" => {
            let previous: Option<String> =
                sqlx::query_scalar("SELECT org_role FROM board_audiences WHERE board_id=$1")
                    .bind(id)
                    .fetch_optional(&mut *conn)
                    .await?;
            if previous
                .as_deref()
                .map(ArtifactRole::parse)
                .transpose()?
                .is_none_or(|role| input.organization_role > role)
            {
                approve_legacy(conn, p, id).await?;
            }
            sqlx::query("INSERT INTO board_audiences(board_id,org_role) VALUES($1,$2) ON CONFLICT(board_id) DO UPDATE SET org_role=excluded.org_role")
                .bind(id).bind(input.organization_role.name()).execute(&mut *conn).await?;
        }
        "specific" => {
            sqlx::query("DELETE FROM board_audiences WHERE board_id=$1")
                .bind(id)
                .execute(&mut *conn)
                .await?;
        }
        _ => return Err(StoreError::Invalid),
    }
    invalidate_tickets(conn, id).await?;
    access::audit(conn, p, id, "board_audience", &input.audience).await
}

pub(crate) async fn add_people(
    conn: &mut AnyConnection,
    p: &Principal,
    id: &str,
    input: access::GrantInput,
) -> Result<()> {
    if input.people.is_empty() || input.people.len() > 100 {
        return Err(StoreError::Invalid);
    }
    for user_id in input.people {
        update_grant(
            conn,
            p,
            id,
            Grant {
                user_id,
                role: Some(input.role),
                manage_access: input.manage_access,
            },
        )
        .await?;
    }
    Ok(())
}

pub(super) async fn require_manage(
    conn: &mut AnyConnection,
    p: &Principal,
    review: &str,
) -> Result<()> {
    match access::authorize(conn, p, review, access::Action::Manage).await {
        Ok(_) => Ok(()),
        Err(StoreError::Forbidden | StoreError::NotFound) => Err(StoreError::SharePermission),
        Err(error) => Err(error),
    }
}
