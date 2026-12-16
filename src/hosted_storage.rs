use crate::store::{
    Store,
    backend::Open,
    hosted_auth::{self, HostedMode},
    hosted_publication,
};
use anyhow::{Context, Result, ensure};
use std::{env, ffi::OsString, fs::File, path::PathBuf};

const DATABASE_URL: &str = "SCENA_DATABASE_URL";
const DATABASE_URL_FILE: &str = "SCENA_DATABASE_URL_FILE";

pub(crate) enum HostedStorage {
    Sqlite(PathBuf),
    Postgres(String),
}

pub(crate) fn postgres_configured() -> bool {
    env::var_os(DATABASE_URL).is_some() || env::var_os(DATABASE_URL_FILE).is_some()
}

pub(crate) fn require_sqlite() -> Result<()> {
    ensure!(
        !postgres_configured(),
        "SQLite volume commands require SCENA_DATABASE_URL and SCENA_DATABASE_URL_FILE to be unset"
    );
    Ok(())
}

impl HostedStorage {
    pub(crate) fn from_env(data_dir: Option<PathBuf>) -> Result<Self> {
        Self::from_config(
            data_dir,
            env::var_os("SCENA_DATA_DIR"),
            env::var_os(DATABASE_URL),
            env::var_os(DATABASE_URL_FILE),
        )
    }

    fn from_config(
        data_dir: Option<PathBuf>,
        default_dir: Option<OsString>,
        url: Option<OsString>,
        url_file: Option<OsString>,
    ) -> Result<Self> {
        ensure!(
            url.is_none() || url_file.is_none(),
            "set only one of SCENA_DATABASE_URL or SCENA_DATABASE_URL_FILE"
        );
        if url.is_none() && url_file.is_none() {
            let directory = data_dir
                .or_else(|| default_dir.filter(|path| !path.is_empty()).map(PathBuf::from))
                .context("hosted mode requires --data-dir or SCENA_DATA_DIR for SQLite, or a PostgreSQL database URL")?;
            return Ok(Self::Sqlite(directory));
        }
        ensure!(
            data_dir.is_none(),
            "--data-dir selects SQLite and conflicts with SCENA_DATABASE_URL or SCENA_DATABASE_URL_FILE"
        );

        let url = if let Some(file) = url_file {
            let content = std::fs::read_to_string(file)
                .context("reading PostgreSQL URL from SCENA_DATABASE_URL_FILE")?;
            content.trim_end_matches(['\r', '\n']).to_owned()
        } else {
            url.and_then(|value| value.into_string().ok())
                .context("SCENA_DATABASE_URL must be UTF-8")?
        };
        ensure!(
            url.trim() == url
                && !url.bytes().any(|byte| byte.is_ascii_control())
                && url::Url::parse(&url)
                    .is_ok_and(|parsed| matches!(parsed.scheme(), "postgres" | "postgresql")),
            "SCENA_DATABASE_URL or SCENA_DATABASE_URL_FILE must provide a PostgreSQL URL"
        );
        Ok(Self::Postgres(url))
    }

    pub(crate) async fn open(
        &self,
        mode: HostedMode,
        purpose: Open,
    ) -> Result<(Store, Option<File>)> {
        let serving = matches!(purpose, Open::Serve { .. });
        let artifacts = if serving {
            crate::store::artifacts::ArtifactStore::from_env().await?
        } else {
            Default::default()
        };
        let (store, lock) = match self {
            Self::Sqlite(directory) => {
                let lock = hosted_auth::lock_volume(directory, false)?;
                let mut store = match mode {
                    HostedMode::Private => Store::open_hosted(directory).await?,
                    HostedMode::Authenticated => Store::open_protected(directory).await?,
                };
                store.1 = artifacts;
                if serving && matches!(mode, HostedMode::Authenticated) {
                    store.init_access().await?;
                }
                (store, Some(lock))
            }
            Self::Postgres(url) => {
                let mode = match mode {
                    HostedMode::Private => "hosted",
                    HostedMode::Authenticated => "authenticated",
                };
                (
                    Store::open_postgres(url, mode, purpose, artifacts).await?,
                    None,
                )
            }
        };
        if serving {
            store.check_artifacts().await?;
        }
        Ok((store, lock))
    }

    pub(crate) async fn open_authenticated_for_serve(
        &self,
        init_if_empty: bool,
    ) -> Result<(Store, Option<File>)> {
        if let Self::Sqlite(directory) = self
            && init_if_empty
        {
            hosted_auth::init_if_empty(directory).await?;
        }
        let (store, lock) = self
            .open(HostedMode::Authenticated, Open::Serve { init_if_empty })
            .await?;
        if matches!(self, Self::Sqlite(_)) {
            hosted_publication::install(store.pool()).await?;
        }
        Ok((store, lock))
    }

    pub(crate) async fn init_authenticated(&self) -> Result<&'static str> {
        match self {
            Self::Sqlite(directory) => {
                hosted_auth::init(directory).await?;
                Ok("Authenticated volume ready.")
            }
            Self::Postgres(_) => {
                self.open(HostedMode::Authenticated, Open::Initialize)
                    .await?;
                Ok("Authenticated PostgreSQL database ready.")
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn selects_sqlite_without_a_postgres_url() {
        let directory = PathBuf::from("explicit");
        let configured =
            HostedStorage::from_config(Some(directory.clone()), Some("default".into()), None, None);
        assert!(matches!(configured, Ok(HostedStorage::Sqlite(path)) if path == directory));
        let configured = HostedStorage::from_config(None, Some("default".into()), None, None);
        assert!(
            matches!(configured, Ok(HostedStorage::Sqlite(path)) if path == std::path::Path::new("default"))
        );
        assert!(HostedStorage::from_config(None, None, None, None).is_err());
    }

    #[test]
    fn selects_postgres_over_the_default_directory() {
        let url = "postgresql://test:password@localhost/test";
        let configured =
            HostedStorage::from_config(None, Some("/data".into()), Some(url.into()), None);
        assert!(matches!(configured, Ok(HostedStorage::Postgres(actual)) if actual == url));

        let mut file = tempfile::NamedTempFile::new().unwrap();
        writeln!(file, "{url}").unwrap();
        let configured = HostedStorage::from_config(None, None, None, Some(file.path().into()));
        assert!(matches!(configured, Ok(HostedStorage::Postgres(actual)) if actual == url));
    }

    #[test]
    fn rejects_invalid_and_conflicting_credentials_without_printing_them() {
        let secret = "secret-password";
        let postgres = format!("postgres://test:{secret}@localhost/test");
        for result in [
            HostedStorage::from_config(
                None,
                None,
                Some(postgres.clone().into()),
                Some("file".into()),
            ),
            HostedStorage::from_config(Some("/data".into()), None, Some(postgres.into()), None),
            HostedStorage::from_config(None, Some("/data".into()), Some(secret.into()), None),
            HostedStorage::from_config(None, Some("/data".into()), Some("".into()), None),
            HostedStorage::from_config(None, Some("/data".into()), None, Some("".into())),
        ] {
            let error = result.err().expect("expected configuration to fail");
            assert!(!format!("{error:#}").contains(secret));
        }
    }
}
