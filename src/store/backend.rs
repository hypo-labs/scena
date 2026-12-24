use super::Store;
use anyhow::{Context, ensure};
use sqlx::{
    Any, AnyPool, ConnectOptions, Decode, Type, ValueRef,
    any::{AnyPoolOptions, AnyTypeInfo, AnyValueRef},
    error::BoxDynError,
    sqlite::SqliteConnectOptions,
};
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

// SQLite returns integers for predicates. PostgreSQL returns native booleans.
pub(crate) struct Flag(pub bool);

impl Type<Any> for Flag {
    fn type_info() -> AnyTypeInfo {
        <bool as Type<Any>>::type_info()
    }
    fn compatible(ty: &AnyTypeInfo) -> bool {
        <bool as Type<Any>>::compatible(ty) || <i64 as Type<Any>>::compatible(ty)
    }
}

impl<'r> Decode<'r, Any> for Flag {
    fn decode(value: AnyValueRef<'r>) -> Result<Self, BoxDynError> {
        if <bool as Type<Any>>::compatible(&value.type_info()) {
            <bool as Decode<Any>>::decode(value).map(Self)
        } else {
            <i64 as Decode<Any>>::decode(value).map(|i| Self(i != 0))
        }
    }
}

impl From<Flag> for bool {
    fn from(value: Flag) -> Self {
        value.0
    }
}

pub(super) async fn sqlite(options: SqliteConnectOptions) -> Result<AnyPool, sqlx::Error> {
    sqlx::any::install_default_drivers();
    let path = std::fs::canonicalize(options.get_filename())?;
    let mut url = options.filename("/").to_url_lossy();
    let filename = path
        .to_str()
        .ok_or_else(|| sqlx::Error::Protocol("invalid SQLite path".into()))?;
    url.set_path(&filename.replace('%', "%25"));
    AnyPoolOptions::new()
        .max_connections(1)
        .connect(url.as_str())
        .await
}

// Match SQLite's BEGIN IMMEDIATE for write paths that first read a grant,
// version, or capacity limit. Administration can run alongside the server.
pub(crate) async fn write(pool: &AnyPool) -> Result<super::hosted_access::Tx, sqlx::Error> {
    if pool.connect_options().database_url.scheme() == "sqlite" {
        return pool.begin_with("BEGIN IMMEDIATE").await;
    }
    let mut tx = pool.begin().await?;
    sqlx::query("SELECT 1 FROM pg_advisory_xact_lock(736236241773)")
        .execute(&mut *tx)
        .await?;
    Ok(tx)
}

#[derive(Clone, Copy)]
pub(crate) enum Open {
    Existing,
    Initialize,
    Serve { init_if_empty: bool },
}

async fn configure_postgres(
    conn: &mut sqlx::AnyConnection,
    purpose: Open,
    mode: &str,
    validate: bool,
    location: Option<String>,
) -> Result<(), sqlx::Error> {
    sqlx::query("SET search_path TO public")
        .execute(&mut *conn)
        .await?;
    if matches!(purpose, Open::Serve { .. }) {
        sqlx::query("SELECT 1 FROM pg_advisory_lock(736236241774)")
            .execute(&mut *conn)
            .await?;
    }
    if validate {
        let compatible: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM scena_schema s JOIN storage_mode m USING(id)
             WHERE s.id=1 AND s.version=11 AND m.mode=$1) AND ($3 OR NOT EXISTS(
                SELECT 1 FROM artifact_storage WHERE location IS DISTINCT FROM $2::text))",
        )
        .bind(mode)
        .bind(location)
        .bind(!matches!(purpose, Open::Serve { .. }))
        .fetch_one(conn)
        .await?;
        if !compatible {
            return Err(sqlx::Error::Protocol(
                "incompatible Scena storage on reconnect".into(),
            ));
        }
    }
    Ok(())
}

impl Store {
    pub(crate) async fn open_postgres(
        dsn: &str,
        mode: &'static str,
        purpose: Open,
        artifacts: super::artifacts::ArtifactStore,
    ) -> anyhow::Result<Self> {
        ensure!(
            matches!(mode, "hosted" | "authenticated"),
            "invalid PostgreSQL storage mode"
        );
        ensure!(
            matches!(
                url::Url::parse(dsn).as_ref().map(url::Url::scheme),
                Ok("postgres" | "postgresql")
            ),
            "expected a PostgreSQL URL"
        );
        sqlx::any::install_default_drivers();
        // A replacement connection may reach a different database after
        // failover. Only the initial connection may run initialization.
        let initialized = Arc::new(AtomicBool::new(false));
        let reconnect = initialized.clone();
        let location = artifacts.location();
        let pool = AnyPoolOptions::new()
            .max_connections(1)
            .idle_timeout(None)
            .max_lifetime(None)
            .acquire_timeout(Duration::from_secs(10))
            // Board presence, private preview keys and SSE are process-local.
            // Acquire ownership on the actual serving connection, including
            // every reconnect. A separate lease could outlive a lost session.
            .after_connect(move |conn, _| {
                let validate = reconnect.load(Ordering::Acquire);
                Box::pin(configure_postgres(conn, purpose, mode, validate, location.clone()))
            })
            .connect(dsn).await
            .map_err(|_| anyhow::anyhow!("cannot connect to PostgreSQL; check the database URL, network, TLS configuration and whether another Scena server owns this database"))?;
        let mut tx = pool.begin().await?;
        sqlx::query("SELECT 1 FROM pg_advisory_xact_lock(736236241772)")
            .execute(&mut *tx)
            .await?;
        let installed: bool =
            sqlx::query_scalar("SELECT to_regclass('public.scena_schema') IS NOT NULL")
                .fetch_one(&mut *tx)
                .await?;
        if !installed {
            ensure!(
                matches!(
                    purpose,
                    Open::Initialize
                        | Open::Serve {
                            init_if_empty: true
                        }
                ),
                "PostgreSQL database is not initialized; run scena hosted init or use --init-if-empty"
            );
            let empty: bool = sqlx::query_scalar("SELECT NOT EXISTS(SELECT FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r','p','v','m','f'))")
                .fetch_one(&mut *tx).await?;
            ensure!(empty, "refusing to initialize a nonempty PostgreSQL schema");
            sqlx::query("CREATE TABLE scena_schema (id integer PRIMARY KEY CHECK (id=1), version integer NOT NULL)")
            .execute(&mut *tx).await?;
        }
        let version: Option<i32> =
            sqlx::query_scalar("SELECT version FROM scena_schema WHERE id=1")
                .fetch_optional(&mut *tx)
                .await?;
        match version {
            None if !installed => {
                sqlx::raw_sql(include_str!("postgres/001.sql"))
                    .execute(&mut *tx)
                    .await
                    .context("creating PostgreSQL schema")?;
                sqlx::query("INSERT INTO storage_mode(id,mode) VALUES (1,$1)")
                    .bind(mode)
                    .execute(&mut *tx)
                    .await?;
                sqlx::query("INSERT INTO scena_schema(id,version) VALUES(1,1)")
                    .execute(&mut *tx)
                    .await?;
            }
            None => anyhow::bail!("missing PostgreSQL schema version"),
            Some(1..=11) => (),
            Some(v) => anyhow::bail!("unsupported Scena PostgreSQL schema version {v}"),
        }
        let stored: String = sqlx::query_scalar("SELECT mode FROM storage_mode WHERE id=1")
            .fetch_one(&mut *tx)
            .await?;
        ensure!(
            stored == mode,
            "refusing to open {stored} storage in {mode} mode"
        );
        let version = version.unwrap_or_default();
        if version < 2 {
            sqlx::raw_sql(super::payload::SCHEMA)
                .execute(&mut *tx)
                .await?;
            sqlx::query("UPDATE scena_schema SET version=2 WHERE id=1")
                .execute(&mut *tx)
                .await?;
        }
        // Both features previously used version 3 on separate branches. Reapply
        // the idempotent submission migration and connection table creation
        // for either version 3 database, preserving existing data and grants.
        if version < 4 {
            sqlx::raw_sql(include_str!("postgres/003.sql"))
                .execute(&mut *tx)
                .await?;
            super::submissions::init_grants(&mut tx).await?;
            sqlx::raw_sql(super::connect::SCHEMA)
                .execute(&mut *tx)
                .await?;
            sqlx::query("UPDATE scena_schema SET version=4 WHERE id=1")
                .execute(&mut *tx)
                .await?;
        }
        if version < 5 {
            sqlx::raw_sql(super::boards::SETTINGS_SCHEMA)
                .execute(&mut *tx)
                .await?;
            sqlx::query("UPDATE scena_schema SET version=5 WHERE id=1")
                .execute(&mut *tx)
                .await?;
        }
        if version < 6 {
            sqlx::raw_sql(super::boards::SLIDE_SCHEMA)
                .execute(&mut *tx)
                .await?;
            sqlx::query("UPDATE scena_schema SET version=6 WHERE id=1")
                .execute(&mut *tx)
                .await?;
        }
        if version < 7 {
            sqlx::raw_sql(include_str!("postgres/007.sql"))
                .execute(&mut *tx)
                .await?;
            sqlx::query("UPDATE scena_schema SET version=7 WHERE id=1")
                .execute(&mut *tx)
                .await?;
        }
        if version < 8 {
            sqlx::raw_sql(super::admission::SCHEMA)
                .execute(&mut *tx)
                .await?;
            sqlx::query("UPDATE scena_schema SET version=8 WHERE id=1")
                .execute(&mut *tx)
                .await?;
        }
        if version < 9 {
            sqlx::raw_sql(super::transfer::SCHEMA)
                .execute(&mut *tx)
                .await?;
            sqlx::query("UPDATE scena_schema SET version=9 WHERE id=1")
                .execute(&mut *tx)
                .await?;
        }
        if version < 10 {
            sqlx::raw_sql(super::admission::MEMBERSHIP_SCHEMA)
                .execute(&mut *tx)
                .await?;
            sqlx::query("UPDATE scena_schema SET version=10 WHERE id=1")
                .execute(&mut *tx)
                .await?;
        }
        if version < 11 {
            sqlx::raw_sql(super::catalog::SCHEMA)
                .execute(&mut *tx)
                .await?;
            sqlx::query("UPDATE scena_schema SET version=11 WHERE id=1")
                .execute(&mut *tx)
                .await?;
        }
        if matches!(purpose, Open::Serve { .. }) {
            sqlx::raw_sql(super::notification_preferences::INDEXES)
                .execute(&mut *tx)
                .await?;
            sqlx::raw_sql(super::hosted_access::CATALOG_INDEXES)
                .execute(&mut *tx)
                .await?;
            // Public tickets expire with the serving process on both backends.
            sqlx::query("DELETE FROM hosted_public_tickets")
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        initialized.store(true, Ordering::Release);
        Ok(Self(pool, artifacts))
    }
}
