use crate::store::{Store, hosted_auth};
use sqlx::{AssertSqlSafe, Connection, PgConnection};
use url::Url;
use uuid::Uuid;

pub(super) enum Database {
    Sqlite(tempfile::TempDir),
    Postgres(PostgresDatabase),
}

pub(super) struct PostgresDatabase {
    admin: Url,
    url: Url,
    name: String,
}

impl Database {
    pub(super) async fn new() -> (Self, Store) {
        if let Some(admin) = std::env::var_os("SCENA_TEST_POSTGRES_URL") {
            let admin = Url::parse(admin.to_str().expect("PostgreSQL test URL must be UTF-8"))
                .expect("invalid PostgreSQL test URL");
            let db = Self::Postgres(PostgresDatabase::create(admin).await);
            let store = db.open().await;
            sqlx::query("INSERT INTO hosted_organizations(id, name) VALUES ($1, 'Imported')")
                .bind(Uuid::new_v4().to_string())
                .execute(store.pool())
                .await
                .unwrap();
            (db, store)
        } else {
            let dir = tempfile::tempdir().unwrap();
            let volume = dir.path().join("volume");
            Store::open_hosted(&volume)
                .await
                .unwrap()
                .pool()
                .close()
                .await;
            hosted_auth::migrate(&volume, "Imported", &dir.path().join("backup.sqlite3"))
                .await
                .unwrap();
            let db = Self::Sqlite(dir);
            let store = db.open().await;
            store.init_access().await.unwrap();
            (db, store)
        }
    }

    pub(super) async fn open(&self) -> Store {
        self.try_open().await.unwrap()
    }

    pub(super) async fn try_open(&self) -> anyhow::Result<Store> {
        match self {
            Self::Postgres(db) => {
                Store::open_postgres(
                    db.url.as_str(),
                    "authenticated",
                    crate::store::backend::Open::Initialize,
                    Default::default(),
                )
                .await
            }
            Self::Sqlite(dir) => Store::open_protected(&dir.path().join("volume")).await,
        }
    }
}

impl PostgresDatabase {
    async fn create(admin: Url) -> Self {
        assert!(matches!(admin.scheme(), "postgres" | "postgresql"));
        assert!(
            !admin
                .query_pairs()
                .any(|(key, _)| matches!(key.as_ref(), "database" | "dbname")),
            "specify the maintenance database using the URL path"
        );
        let name = format!("scena_access_{}", Uuid::new_v4().simple());
        let mut conn = PgConnection::connect(admin.as_str()).await.unwrap();
        // The identifier consists solely of our fixed prefix and a generated hex UUID.
        sqlx::raw_sql(AssertSqlSafe(format!(
            "CREATE DATABASE {name} TEMPLATE template0"
        )))
        .execute(&mut conn)
        .await
        .unwrap();
        let mut url = admin.clone();
        url.set_path(&name);
        let db = Self { admin, url, name };
        let mut target = PgConnection::connect(db.url.as_str()).await.unwrap();
        let actual: String = sqlx::query_scalar("SELECT current_database()")
            .fetch_one(&mut target)
            .await
            .unwrap();
        assert_eq!(actual, db.name);
        db
    }
}

impl Drop for PostgresDatabase {
    fn drop(&mut self) {
        // Drop also runs during assertion failures. A dedicated runtime finishes
        // cleanup before the current-thread test runtime shuts down.
        let cleanup = std::thread::scope(|scope| {
            scope
                .spawn(|| {
                    tokio::runtime::Builder::new_current_thread()
                        .enable_all()
                        .build()?
                        .block_on(async {
                            let mut conn = PgConnection::connect(self.admin.as_str()).await?;
                            sqlx::raw_sql(AssertSqlSafe(format!(
                                "DROP DATABASE {} WITH (FORCE)",
                                self.name
                            )))
                            .execute(&mut conn)
                            .await?;
                            Ok::<_, anyhow::Error>(())
                        })
                })
                .join()
        });
        if !matches!(cleanup, Ok(Ok(()))) {
            let message = format!("failed to remove PostgreSQL test database {}", self.name);
            if std::thread::panicking() {
                eprintln!("{message}");
            } else {
                panic!("{message}");
            }
        }
    }
}
