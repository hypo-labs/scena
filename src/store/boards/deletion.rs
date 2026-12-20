use super::*;

#[derive(Clone, Copy)]
pub(crate) enum Resource {
    Review,
    Board,
}

// These writes run under the same write transaction as graph mutations and
// access changes. Deleting a resource also removes its graph dependencies,
// including placements in boards the manager cannot otherwise edit.
pub(crate) async fn delete(
    conn: &mut AnyConnection,
    principal: Option<&Principal>,
    resource: Resource,
    id: &str,
) -> Result<Vec<String>> {
    match resource {
        Resource::Review => {
            if let Some(principal) = principal {
                access::authorize(conn, principal, id, access::Action::Manage).await?;
                access::audit(conn, principal, id, "review_delete", id).await?;
            }
            sqlx::query_scalar::<_, String>("SELECT review FROM registrations WHERE review=$1")
                .bind(id)
                .fetch_one(&mut *conn)
                .await?;
        }
        Resource::Board => {
            let rights = authorize(conn, principal, id).await?;
            if let Some(principal) = principal {
                if !rights.manage {
                    return Err(StoreError::Forbidden);
                }
                access::audit(conn, principal, id, "board_delete", id).await?;
            }
        }
    }
    let key = match resource {
        Resource::Review => "$.review",
        Resource::Board => "$.board",
    };
    let mut affected: HashSet<String> = sqlx::query_scalar(
        "SELECT DISTINCT board_id FROM board_objects WHERE json_extract(object,$1)=$2",
    )
    .bind(key)
    .bind(id)
    .fetch_all(&mut *conn)
    .await?
    .into_iter()
    .collect();
    for board in &affected {
        let graph = objects(conn, board).await?;
        let mut removed: HashSet<&str> = graph
            .iter()
            .filter(|object| match resource {
                Resource::Review => object.review.as_deref() == Some(id),
                Resource::Board => object.board.is_some_and(|child| child.to_string() == id),
            })
            .map(|object| object.id.as_str())
            .collect();
        loop {
            let previous = removed.len();
            for object in &graph {
                if object
                    .references()
                    .any(|reference| removed.contains(reference))
                {
                    removed.insert(&object.id);
                }
            }
            if removed.len() == previous {
                break;
            }
        }
        for object in removed {
            sqlx::query("DELETE FROM board_objects WHERE board_id=$1 AND id=$2")
                .bind(board)
                .bind(object)
                .execute(&mut *conn)
                .await?;
        }
        if principal.is_some() {
            sharing::prune(conn, board).await?;
        }
    }
    // Captured request objects outlive placements, so check saved context too.
    let requests: Vec<String> = sqlx::query_scalar(
        "DELETE FROM board_requests WHERE EXISTS (SELECT 1 FROM json_each(board_requests.objects) AS o
         WHERE json_extract(o.value,$1)=$2) RETURNING board_id",
    ).bind(key).bind(id).fetch_all(&mut *conn).await?;
    affected.extend(requests);
    match resource {
        Resource::Review => {
            let screenshots: Vec<String> = sqlx::query_scalar(
                "DELETE FROM board_context WHERE EXISTS(SELECT 1 FROM json_each(board_context.reviews) AS r WHERE r.value=$1) RETURNING board_id",
            ).bind(id).fetch_all(&mut *conn).await?;
            affected.extend(screenshots);
            let publications: Vec<String> = sqlx::query_scalar(
                "DELETE FROM slide_publications WHERE id IN (SELECT publication_id FROM slide_publication_reviews WHERE review_id=$1) RETURNING board_id",
            ).bind(id).fetch_all(&mut *conn).await?;
            affected.extend(publications);
            delete_review_rows(conn, principal, id).await?;
        }
        Resource::Board => {
            if principal.is_some() {
                sharing::invalidate_tickets(conn, id).await?;
                sqlx::query("DELETE FROM board_access_requests WHERE review=$1")
                    .bind(id)
                    .execute(&mut *conn)
                    .await?;
            }
            sqlx::query("DELETE FROM boards WHERE id=$1")
                .bind(id)
                .execute(&mut *conn)
                .await?;
            affected.remove(id);
        }
    }
    for board in &affected {
        sqlx::query("UPDATE boards SET version=version+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=$1")
            .bind(board).execute(&mut *conn).await?;
    }
    Ok(affected.into_iter().collect())
}

async fn delete_review_rows(
    conn: &mut AnyConnection,
    principal: Option<&Principal>,
    id: &str,
) -> Result<()> {
    // Authenticated-only tables do not exist in every SQLite profile.
    if principal.is_some() {
        for statement in [
            "DELETE FROM hosted_public_tickets WHERE publication IN (SELECT id FROM hosted_publications WHERE review=$1)",
            "DELETE FROM hosted_publications WHERE review=$1",
            "DELETE FROM access_preview_tickets WHERE review=$1",
            "DELETE FROM access_observations WHERE review=$1",
            "UPDATE hosted_credentials SET revoked_at=unixepoch() WHERE id IN (SELECT credential_id FROM access_scopes WHERE review=$1)",
            "DELETE FROM access_scopes WHERE review=$1",
            "DELETE FROM access_invitations WHERE review=$1",
            "DELETE FROM access_requests WHERE review=$1",
            "DELETE FROM artifact_grants WHERE review=$1",
            "DELETE FROM artifact_access WHERE review=$1",
            "DELETE FROM hosted_migrated_artifacts WHERE artifact IN (SELECT artifact FROM registrations WHERE review=$1)",
        ] {
            sqlx::query(statement).bind(id).execute(&mut *conn).await?;
        }
    }
    for statement in [
        "DELETE FROM invites WHERE review=$1",
        "DELETE FROM submissions WHERE review=$1",
        "DELETE FROM submission_grants WHERE review=$1",
        "DELETE FROM preview_connections WHERE review=$1",
        "DELETE FROM deleted_thread_attempts WHERE review=$1",
        "DELETE FROM replies WHERE review=$1",
        "DELETE FROM threads WHERE review=$1",
        "DELETE FROM revisions WHERE artifact IN (SELECT artifact FROM registrations WHERE review=$1)",
        "DELETE FROM registrations WHERE review=$1",
    ] {
        sqlx::query(statement).bind(id).execute(&mut *conn).await?;
    }
    Ok(())
}
