//! A placement can share a review, so it has its own route and permission.
use super::*;
use crate::store::{backend::Flag, boards, hosted_access as access};

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct PlaceArtifact {
    #[schemars(with = "String")]
    canvas_id: Uuid,
    /// Current version from read_canvas. Read again after a conflict.
    version: i64,
    #[schemars(with = "String")]
    review_id: Uuid,
    /// Left edge in canvas coordinates.
    x: f64,
    /// Top edge in canvas coordinates.
    y: f64,
    /// Positive width.
    w: f64,
    /// Positive height.
    h: f64,
}

#[tool_router(router = placement_tools, vis = "pub(super)")]
impl Tools {
    /// Place one live artifact on a canvas in the same organization. Requires canvas editing and review access management.
    /// This shares the review with the current and future canvas audience while a placement remains.
    /// Viewers inherit view access. Commenters and editors inherit comment access. Use only when the user requests sharing.
    #[tool(annotations(
        read_only_hint = false,
        destructive_hint = true,
        idempotent_hint = false,
        open_world_hint = false
    ))]
    async fn place_artifact(
        &self,
        Extension(c): Extension<Caller>,
        Parameters(input): Parameters<PlaceArtifact>,
    ) -> AccessResult<CallToolResult> {
        if input.w <= 0.0 || input.h <= 0.0 {
            return Err(StoreError::Invalid);
        }
        let id = input.canvas_id.to_string();
        let review = input.review_id.to_string();
        let object_id = Uuid::new_v4();
        let mutation = serde_json::from_value(json!({
            "version":input.version,
            "put":[{
                "id":object_id, "kind":"artifact", "review":review,
                "x":input.x, "y":input.y, "w":input.w, "h":input.h
            }]
        }))?;
        let mut tx = c.app.store.access_tx().await?;
        // mutate checks the canvas editor role and requires review management
        // for the first placement. Require management even on subsequent ones.
        access::authorize(&mut tx, &c.principal, &review, access::Action::Manage).await?;
        let board = boards::mutate(&mut tx, Some(&c.principal), &id, mutation, None).await?;
        // A legacy placement can exist without approval. Commit only an
        // approved relationship within this canvas's organization.
        let approved = sqlx::query_scalar::<_, Flag>(
            "SELECT EXISTS(SELECT 1 FROM board_review_shares s
             JOIN artifact_access a ON a.review=s.review
             WHERE s.board_id=$1 AND s.review=$2 AND a.org_id=$3)",
        )
        .bind(&id)
        .bind(&review)
        .bind(board.organization_id.as_deref())
        .fetch_one(&mut *tx)
        .await?;
        if !approved.0 {
            return Err(StoreError::Forbidden);
        }
        tx.commit().await?;
        c.app.board_presence.notify(&id);
        if board.sharing_changed {
            c.app.board_presence.notify_access();
        }
        let mut result = canvas::summary(&c, &board.summary, board.role);
        result["review_id"] = json!(review);
        result["review_url"] = json!(c.review_url(&review));
        result["object_id"] = json!(object_id);
        result["sharing_changed"] = json!(board.sharing_changed);
        Ok(CallToolResult::structured(result))
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{arguments, caller};
    use super::*;
    use access::ArtifactRole;
    use serde_json::Value;

    async fn setup() -> (tempfile::TempDir, Caller, Value) {
        let (dir, mut c) = caller().await;
        c.canvas_read = true;
        c.canvas_write = true;
        c.placement_write = true;
        let published = Tools
            .publish(
                Extension(c.clone()),
                arguments(json!({"html":"<html><body>Plan</body></html>"})),
            )
            .await
            .unwrap()
            .structured_content
            .unwrap();
        let mut tx = c.app.store.access_tx().await.unwrap();
        let create = serde_json::from_value(json!({"title":"Planning"})).unwrap();
        let board = boards::create(&mut tx, Some(&c.principal), create)
            .await
            .unwrap();
        tx.commit().await.unwrap();
        let input = json!({
            "canvas_id":board.id, "version":board.version, "review_id":published["review_id"],
            "x":-10, "y":20, "w":800, "h":600
        });
        (dir, c, input)
    }

    async fn place(c: &Caller, input: &Value) -> AccessResult<Value> {
        let result = Tools
            .place_artifact(Extension(c.clone()), arguments(input.clone()))
            .await?;
        Ok(result.structured_content.unwrap())
    }

    #[tokio::test]
    async fn placement_route_requires_all_four_permissions() {
        let (_dir, mut c) = caller().await;
        for mask in 0..16 {
            c.canvas_read = mask & 1 != 0;
            c.canvas_write = mask & 2 != 0;
            c.write = mask & 4 != 0;
            c.placement_write = mask & 8 != 0;
            assert_eq!(router(&c).has_route("place_artifact"), mask == 15);
        }
    }

    #[tokio::test]
    async fn placement_shares_with_current_and_future_canvas_members() {
        let (_dir, c, mut input) = setup().await;
        let id = input["canvas_id"].as_str().unwrap().to_owned();
        let review = input["review_id"].as_str().unwrap().to_owned();
        let mut tx = c.app.store.access_tx().await.unwrap();
        // The review manager only needs editor access on the destination.
        boards::grant(
            &mut tx,
            &id,
            &c.principal.user_id,
            Some(ArtifactRole::Editor),
            false,
        )
        .await
        .unwrap();
        boards::grant(&mut tx, &id, "reader", Some(ArtifactRole::Viewer), false)
            .await
            .unwrap();
        tx.commit().await.unwrap();
        let result = place(&c, &input).await.unwrap();
        assert_eq!(result["canvas_id"], id);
        assert_eq!(result["title"], "Planning");
        assert_eq!(result["review_id"], review);
        assert_eq!(result["version"], input["version"].as_i64().unwrap() + 1);
        assert_eq!(result["sharing_changed"], true);
        assert!(matches!(place(&c, &input).await, Err(StoreError::Stale)));
        let mut tx = c.app.store.access_tx().await.unwrap();
        let board = boards::snapshot(&mut tx, Some(&c.principal), &id)
            .await
            .unwrap();
        assert_eq!(board.objects.len(), 1);
        let object = json!(board.objects[0]);
        assert_eq!(object["id"], result["object_id"]);
        assert_eq!(object["kind"], "artifact");
        assert_eq!(object["review"], review);
        for field in ["x", "y", "w", "h"] {
            assert_eq!(object[field].as_f64(), input[field].as_f64());
        }
        boards::grant(&mut tx, &id, "later", Some(ArtifactRole::Editor), false)
            .await
            .unwrap();
        let grants: Vec<(String, String, i64)> = sqlx::query_as(
            "SELECT user_id, role, manage FROM artifact_effective_grants
             WHERE review=$1 AND user_id IN ('reader','later') ORDER BY user_id",
        )
        .bind(&review)
        .fetch_all(&mut *tx)
        .await
        .unwrap();
        assert_eq!(
            grants,
            [
                ("later".into(), "commenter".into(), 0),
                ("reader".into(), "viewer".into(), 0)
            ]
        );
        tx.commit().await.unwrap();
        input["version"] = result["version"].clone();
        let second = place(&c, &input).await.unwrap();
        assert_ne!(result["object_id"], second["object_id"]);
        assert_eq!(second["sharing_changed"], false);
        let audit: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM access_audit WHERE event='board_share_review'
             AND resource=$1 AND subject=$2 AND actor=$3",
        )
        .bind(&id)
        .bind(&review)
        .bind(&c.principal.user_id)
        .fetch_one(c.app.store.pool())
        .await
        .unwrap();
        assert_eq!(audit, 1);
        sqlx::query("UPDATE artifact_grants SET manage=0")
            .execute(c.app.store.pool())
            .await
            .unwrap();
        input["version"] = second["version"].clone();
        assert!(matches!(
            place(&c, &input).await,
            Err(StoreError::Forbidden)
        ));
    }

    #[tokio::test]
    async fn existing_unapproved_placements_do_not_bypass_sharing_checks() {
        let (_dir, c, mut input) = setup().await;
        let result = place(&c, &input).await.unwrap();
        sqlx::query("DELETE FROM board_review_shares")
            .execute(c.app.store.pool())
            .await
            .unwrap();
        input["version"] = result["version"].clone();
        assert!(matches!(
            place(&c, &input).await,
            Err(StoreError::Forbidden)
        ));
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM board_objects")
            .fetch_one(c.app.store.pool())
            .await
            .unwrap();
        assert_eq!(count, 1);
    }

    #[tokio::test]
    async fn invalid_or_unauthorized_placements_leave_no_object_share_or_audit() {
        let (_dir, c, input) = setup().await;
        let pool = c.app.store.pool();
        let mut extra = input.clone();
        extra["remove"] = json!(["another"]);
        assert!(serde_json::from_value::<PlaceArtifact>(extra).is_err());
        let mut invalid = input.clone();
        invalid["w"] = json!(0);
        assert!(matches!(
            place(&c, &invalid).await,
            Err(StoreError::Invalid)
        ));
        let mut stale = input.clone();
        stale["version"] = json!(0);
        assert!(matches!(place(&c, &stale).await, Err(StoreError::Stale)));
        sqlx::query("UPDATE board_grants SET role='commenter'")
            .execute(pool)
            .await
            .unwrap();
        assert!(matches!(
            place(&c, &input).await,
            Err(StoreError::Forbidden)
        ));
        sqlx::raw_sql(
            "UPDATE board_grants SET role='editor';
             INSERT INTO hosted_organizations(id,name) VALUES('other','Other');
             UPDATE boards SET org_id='other';",
        )
        .execute(pool)
        .await
        .unwrap();
        assert!(matches!(
            place(&c, &input).await,
            Err(StoreError::Forbidden)
        ));
        c.app
            .store
            .revoke_credential(&c.principal.credential_id)
            .await
            .unwrap();
        assert!(matches!(
            place(&c, &input).await,
            Err(StoreError::Unauthorized)
        ));
        let state: (i64, i64, i64, i64) = sqlx::query_as(
            "SELECT version, (SELECT COUNT(*) FROM board_objects),
             (SELECT COUNT(*) FROM board_review_shares),
             (SELECT COUNT(*) FROM access_audit WHERE event='board_share_review') FROM boards",
        )
        .fetch_one(pool)
        .await
        .unwrap();
        assert_eq!(state, (input["version"].as_i64().unwrap(), 0, 0, 0));
    }
}
