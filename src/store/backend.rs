use super::Store;
use anyhow::{Context, ensure};
use sqlx::{
    Any, AnyPool, ConnectOptions, Decode, Type, ValueRef,
    any::{AnyPoolOptions, AnyTypeInfo, AnyValueRef},
    error::BoxDynError,
    sqlite::SqliteConnectOptions,
};
use std::time::Duration;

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

impl Store {
    pub(crate) async fn open_postgres(dsn: &str, mode: &str) -> anyhow::Result<Self> {
        Self::postgres(dsn, mode, false).await
    }

    pub(crate) async fn postgres_server(dsn: &str, mode: &str) -> anyhow::Result<Self> {
        Self::postgres(dsn, mode, true).await
    }

    async fn postgres(dsn: &str, mode: &str, serve: bool) -> anyhow::Result<Self> {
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
        let pool = AnyPoolOptions::new()
            .max_connections(1)
            .idle_timeout(None)
            .max_lifetime(None)
            .acquire_timeout(Duration::from_secs(10))
            // Board presence, private preview keys and SSE are process-local.
            // Acquire ownership on the actual serving connection, including
            // every reconnect. A separate lease could outlive a lost session.
            .after_connect(move |conn, _| Box::pin(async move {
                if serve {
                    sqlx::query("SELECT 1 FROM pg_advisory_lock(736236241774)")
                        .execute(conn).await?;
                }
                Ok(())
            }))
            .connect(dsn).await
            .map_err(|_| anyhow::anyhow!("cannot connect to PostgreSQL; check the database URL, network, TLS configuration and whether another Scena server owns this database"))?;
        let mut tx = pool.begin().await?;
        sqlx::query("SELECT 1 FROM pg_advisory_xact_lock(736236241772)")
            .execute(&mut *tx)
            .await?;
        sqlx::query("CREATE TABLE IF NOT EXISTS scena_schema (id integer PRIMARY KEY CHECK (id=1), version integer NOT NULL)")
            .execute(&mut *tx).await?;
        let version: Option<i32> =
            sqlx::query_scalar("SELECT version FROM scena_schema WHERE id=1")
                .fetch_optional(&mut *tx)
                .await?;
        match version {
            None => {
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
            Some(1) => (),
            Some(v) => anyhow::bail!("unsupported Scena PostgreSQL schema version {v}"),
        }
        let stored: String = sqlx::query_scalar("SELECT mode FROM storage_mode WHERE id=1")
            .fetch_one(&mut *tx)
            .await?;
        ensure!(
            stored == mode,
            "refusing to open {stored} storage in {mode} mode"
        );
        tx.commit().await?;
        Ok(Self(pool))
    }
}
