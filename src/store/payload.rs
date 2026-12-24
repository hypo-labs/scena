use super::{AnyConnection, Result, Store, StoreError, artifacts::ArtifactStore, backend::Flag};
use anyhow::ensure;

pub(super) const SCHEMA: &str = include_str!("artifact-storage.sql");

pub(super) async fn migrate_sqlite(conn: &mut AnyConnection) -> Result<()> {
    let installed: Flag = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='artifact_storage')",
    )
    .fetch_one(&mut *conn)
    .await?;
    if !installed.0 {
        sqlx::raw_sql(SCHEMA).execute(conn).await?;
    }
    Ok(())
}

pub(crate) struct PreparedRevision {
    pub(super) doc: super::Document,
    pub(super) digest: String,
    pub(super) inline: bool,
}

impl Store {
    pub(crate) async fn prepare_revision(
        &self,
        doc: super::Document,
        review: Option<&str>,
        title: Option<&str>,
    ) -> Result<PreparedRevision> {
        let digest = Self::revision_digest(&doc, title)?;
        self.prepare_hashed_revision(doc, review, digest).await
    }

    pub(super) fn revision_digest(doc: &super::Document, title: Option<&str>) -> Result<String> {
        use sha2::{Digest, Sha256};
        if title.is_some_and(|raw| {
            raw.chars().any(char::is_control) || raw.trim().chars().count() > 160
        }) {
            return Err(StoreError::Invalid);
        }
        Ok(format!("{:x}", Sha256::digest(doc.html.as_bytes())))
    }

    pub(super) async fn prepare_hashed_revision(
        &self,
        doc: super::Document,
        review: Option<&str>,
        digest: String,
    ) -> Result<PreparedRevision> {
        let mut inline = !self.artifacts().is_external();
        if !inline {
            if let Some(id) = review {
                let existing:Flag=sqlx::query_scalar(
                    "SELECT EXISTS(SELECT 1 FROM revisions v WHERE v.artifact=r.artifact AND v.digest=$1 AND v.external_size IS NULL)
                     FROM registrations r WHERE r.review=$2"
                ).bind(&digest).bind(id).fetch_one(self.pool()).await?;
                inline = existing.0;
            }
            if !inline {
                self.artifacts()
                    .upload(&digest, doc.html.as_bytes())
                    .await?;
            }
        }
        Ok(PreparedRevision {
            doc,
            digest,
            inline,
        })
    }

    pub(crate) fn artifacts(&self) -> &ArtifactStore {
        &self.1
    }

    pub(crate) async fn check_artifacts(&self) -> anyhow::Result<()> {
        let pinned: Option<String> =
            sqlx::query_scalar("SELECT location FROM artifact_storage WHERE id=1")
                .fetch_optional(self.pool())
                .await?;
        ensure!(
            pinned.is_none() || pinned == self.artifacts().location(),
            "artifact storage differs from the original configuration. Restore the original SCENA_ARTIFACT_STORAGE and location before serving"
        );
        Ok(())
    }
}

impl ArtifactStore {
    pub(crate) async fn upload(&self, digest: &str, bytes: &[u8]) -> Result<()> {
        self.put(digest, bytes)
            .await
            .map_err(|_| StoreError::Artifact)
    }

    // Pin only when a write commits. A failed transaction can leave an
    // unreferenced object, but never a reference to an unfinished upload.
    pub(crate) async fn bind_payload<'a>(
        &self,
        conn: &mut AnyConnection,
        bytes: &'a [u8],
        keep_inline: bool,
    ) -> Result<(&'a [u8], Option<i64>)> {
        // Two SQLite servers may have opened the same unpinned volume.
        // Recheck the binding under the write transaction before committing any reference.
        let pinned: Option<String> =
            sqlx::query_scalar("SELECT location FROM artifact_storage WHERE id=1")
                .fetch_optional(&mut *conn)
                .await?;
        let location = self.location();
        if pinned.is_some() && pinned != location {
            return Err(StoreError::Artifact);
        }
        if keep_inline {
            return Ok((bytes, None));
        }
        let Some(location) = location else {
            return Ok((bytes, None));
        };
        if pinned.is_none() {
            sqlx::query("INSERT INTO artifact_storage(id,location) VALUES(1,$1)")
                .bind(location)
                .execute(conn)
                .await?;
        }
        Ok((&[], Some(bytes.len() as i64)))
    }

    pub(crate) async fn resolve(
        &self,
        digest: &str,
        inline: Vec<u8>,
        size: Option<i64>,
    ) -> Result<Vec<u8>> {
        match size {
            None => Ok(inline),
            Some(n)
                if inline.is_empty()
                    && (1..=crate::portable::LIMIT as i64).contains(&n)
                    && self.is_external() =>
            {
                self.get(digest, n as usize)
                    .await
                    .map_err(|_| StoreError::Artifact)
            }
            _ => Err(StoreError::Artifact),
        }
    }
}

impl crate::hosted_storage::HostedStorage {
    pub(crate) async fn verify_artifacts(&self, adopt: bool) -> anyhow::Result<usize> {
        self.verify_location(ArtifactStore::from_env().await?, adopt)
            .await
    }

    async fn verify_location(
        &self,
        artifacts: ArtifactStore,
        adopt: bool,
    ) -> anyhow::Result<usize> {
        use anyhow::Context;
        use futures_util::TryStreamExt;
        let location = artifacts
            .location()
            .context("configure filesystem or s3 to verify external artifacts")?;
        let (pool, _lock) = match self {
            Self::Sqlite(dir) => {
                let lock = super::hosted_auth::lock_volume(dir, true)?;
                (
                    super::backend::sqlite(Store::database_options(dir, false)?).await?,
                    Some(lock),
                )
            }
            Self::Postgres(url) => {
                sqlx::any::install_default_drivers();
                let pool = sqlx::any::AnyPoolOptions::new()
                    .max_connections(1)
                    .connect(url)
                    .await
                    .map_err(|_| {
                        anyhow::anyhow!("cannot connect to PostgreSQL to verify artifacts")
                    })?;
                (pool, None)
            }
        };
        let mut tx = pool.begin().await?;
        if matches!(self, Self::Postgres(_)) {
            sqlx::query("SET LOCAL search_path TO public")
                .execute(&mut *tx)
                .await?;
            let locked: bool = sqlx::query_scalar("SELECT pg_try_advisory_xact_lock(736236241774)")
                .fetch_one(&mut *tx)
                .await?;
            ensure!(locked, "stop Scena before verifying artifacts");
            let version: i32 = sqlx::query_scalar("SELECT version FROM scena_schema WHERE id=1")
                .fetch_one(&mut *tx)
                .await?;
            ensure!(
                matches!(version, 2..=11),
                "expected PostgreSQL schema version 2 through 11"
            );
        }
        let pinned: Option<String> = sqlx::query_scalar(
            "SELECT a.location FROM storage_mode m LEFT JOIN artifact_storage a USING(id)
             WHERE m.id=1 AND m.mode IN ('hosted','authenticated')",
        )
        .fetch_one(&mut *tx)
        .await
        .context("expected a hosted database with artifact storage support")?;
        ensure!(
            pinned.as_ref().is_none_or(|original| original == &location) || adopt,
            "storage location changed. Use --adopt-location to verify and adopt a restored copy"
        );
        let transfer_schema = match self {
            Self::Postgres(_) => {
                "SELECT to_regclass('public.incoming_transfer_revisions') IS NOT NULL"
            }
            Self::Sqlite(_) => {
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='incoming_transfer_revisions')"
            }
        };
        let staged = sqlx::query_scalar::<_, super::backend::Flag>(transfer_schema)
            .fetch_one(&mut *tx)
            .await?
            .0;
        const REVISIONS: &str = "SELECT digest, external_size FROM revisions WHERE external_size IS NOT NULL
             UNION SELECT digest, external_size FROM board_images WHERE external_size IS NOT NULL
             UNION SELECT external_digest, external_size FROM board_context WHERE external_size IS NOT NULL";
        let query = if staged {
            format!(
                "{REVISIONS} UNION SELECT digest, external_size FROM incoming_transfer_revisions WHERE external_size IS NOT NULL"
            )
        } else {
            REVISIONS.to_owned()
        };
        let mut rows =
            sqlx::query_as::<_, (String, i64)>(sqlx::AssertSqlSafe(query)).fetch(&mut *tx);
        let mut count = 0;
        while let Some((digest, size)) = rows.try_next().await? {
            ensure!(pinned.is_some(), "missing location for external artifacts");
            artifacts.resolve(&digest,Vec::new(),Some(size)).await.with_context(|| {
                format!("cannot verify artifact {digest}. Check the configured location, object bytes and read access")
            })?;
            count += 1;
        }
        drop(rows);
        if adopt
            && pinned
                .as_ref()
                .is_some_and(|original| original != &location)
        {
            sqlx::query("UPDATE artifact_storage SET location=$1 WHERE id=1")
                .bind(location)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        Ok(count)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::portable;

    #[tokio::test]
    async fn first_external_write_binds_the_location_even_for_already_open_servers() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let db = root.join("db");
        let mut first = Store::open_hosted(&db).await.unwrap();
        let doc = |label: &str| {
            portable::validate_html(
                format!("<!doctype html><html><body>{label}</body></html>").into_bytes(),
                "review.html".into(),
            )
            .unwrap()
        };
        let (id, _, _, _, _) = first.publish(doc("inline"), None, None).await.unwrap();
        let mut second = Store::open_hosted(&db).await.unwrap();
        let database_only = Store::open_hosted(&db).await.unwrap();
        first.1 = ArtifactStore::filesystem(&root.join("first"))
            .await
            .unwrap();
        second.1 = ArtifactStore::filesystem(&root.join("second"))
            .await
            .unwrap();
        first.publish(doc("inline"), Some(&id), None).await.unwrap();
        let storage = crate::hosted_storage::HostedStorage::Sqlite(db.clone());
        assert_eq!(
            storage
                .verify_location(first.artifacts().clone(), true)
                .await
                .unwrap(),
            0
        );
        second.check_artifacts().await.unwrap();
        first
            .publish(doc("external"), Some(&id), None)
            .await
            .unwrap();
        assert!(
            database_only
                .publish(doc("other"), Some(&id), None)
                .await
                .is_err()
        );
        assert!(second.publish(doc("other"), Some(&id), None).await.is_err());
        assert_eq!(
            first.export_html(&id).await.unwrap().1,
            doc("external").html
        );
        assert!(second.check_artifacts().await.is_err());
        assert!(
            storage
                .verify_location(second.artifacts().clone(), true)
                .await
                .is_err()
        );
        first.check_artifacts().await.unwrap();
        std::fs::rename(root.join("first"), root.join("restored")).unwrap();
        let restored = ArtifactStore::filesystem(&root.join("restored"))
            .await
            .unwrap();
        assert_eq!(
            storage
                .verify_location(restored.clone(), true)
                .await
                .unwrap(),
            1
        );
        assert!(first.check_artifacts().await.is_err());
        second.1 = restored;
        second.check_artifacts().await.unwrap();
        assert_eq!(
            second.export_html(&id).await.unwrap().1,
            doc("external").html
        );
    }
}
