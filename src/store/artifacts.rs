mod filesystem;
mod s3;

use std::path::Path;

use anyhow::{Result, bail, ensure};
use sha2::{Digest, Sha256};

use self::{filesystem::Filesystem, s3::S3};

const DIGEST_DIRECTORY: &str = "sha256";
// The largest object handled here is an accepted 5 MiB HTML revision.
const MAX_BYTES: usize = 5 * 1024 * 1024;

#[derive(Clone, Default)]
pub(crate) enum ArtifactStore {
    #[default]
    Database,
    Filesystem(Filesystem),
    S3(S3),
}

impl ArtifactStore {
    pub(crate) async fn from_env() -> Result<Self> {
        match config("SCENA_ARTIFACT_STORAGE")?.as_deref() {
            None | Some("database") => Ok(Self::Database),
            Some("filesystem") => {
                let path = required_config("SCENA_ARTIFACT_DIR")?;
                Self::filesystem(Path::new(&path)).await
            }
            Some("s3") => Ok(Self::S3(S3::from_env().await?)),
            Some(_) => bail!("SCENA_ARTIFACT_STORAGE must be database, filesystem, or s3"),
        }
    }

    pub(crate) async fn filesystem(path: &Path) -> Result<Self> {
        let path = path.to_owned();
        tokio::task::spawn_blocking(move || Filesystem::open(&path).map(Self::Filesystem)).await?
    }

    pub(crate) fn is_external(&self) -> bool {
        !matches!(self, Self::Database)
    }

    pub(crate) fn location(&self) -> Option<String> {
        match self {
            Self::Database => None,
            Self::Filesystem(store) => Some(store.location.clone()),
            Self::S3(store) => Some(store.location.clone()),
        }
    }

    pub(crate) async fn put(&self, digest: &str, bytes: &[u8]) -> Result<()> {
        validate_object(digest, bytes.len())?;
        verify_content(digest, bytes.len(), bytes)?;
        match self {
            Self::Database => bail!("artifact bytes belong in the database"),
            Self::Filesystem(store) => {
                let (store, digest, bytes) = (store.clone(), digest.to_owned(), bytes.to_vec());
                tokio::task::spawn_blocking(move || store.put(&digest, &bytes)).await?
            }
            Self::S3(store) => store.put(digest, bytes).await,
        }
    }

    pub(crate) async fn get(&self, digest: &str, size: usize) -> Result<Vec<u8>> {
        validate_object(digest, size)?;
        let contents = match self {
            Self::Database => bail!("artifact bytes belong in the database"),
            Self::Filesystem(store) => {
                let (store, digest) = (store.clone(), digest.to_owned());
                tokio::task::spawn_blocking(move || store.get(&digest, size)).await??
            }
            Self::S3(store) => store.get(digest, size).await?,
        };
        verify_content(digest, size, &contents)?;
        Ok(contents)
    }
}

fn validate_object(digest: &str, size: usize) -> Result<()> {
    ensure!(
        digest.len() == 64
            && digest
                .bytes()
                .all(|byte| byte.is_ascii_digit() || matches!(byte, b'a'..=b'f')),
        "invalid artifact object digest"
    );
    ensure!(size <= MAX_BYTES, "artifact object exceeds the 5 MiB limit");
    Ok(())
}

fn verify_content(digest: &str, size: usize, bytes: &[u8]) -> Result<()> {
    ensure!(bytes.len() == size, "artifact object size mismatch");
    ensure!(
        format!("{:x}", Sha256::digest(bytes)) == digest,
        "artifact object digest mismatch"
    );
    Ok(())
}

fn config(name: &str) -> Result<Option<String>> {
    match std::env::var(name) {
        Ok(value) => Ok(Some(value)),
        Err(std::env::VarError::NotPresent) => Ok(None),
        Err(std::env::VarError::NotUnicode(_)) => bail!("{name} must contain UTF-8"),
    }
}

fn required_config(name: &str) -> Result<String> {
    config(name)?
        .filter(|value| !value.is_empty())
        .ok_or_else(|| anyhow::anyhow!("set {name} for the selected artifact storage backend"))
}

#[cfg(test)]
mod tests {
    use std::{
        fs,
        os::unix::fs::{PermissionsExt, symlink},
        path::PathBuf,
    };

    use super::*;

    const HTML: &[u8] = b"<p>Hello</p>";

    async fn filesystem() -> (tempfile::TempDir, PathBuf, ArtifactStore) {
        let fixture = tempfile::tempdir().unwrap();
        let root = fixture.path().canonicalize().unwrap().join("objects");
        let store = ArtifactStore::filesystem(&root).await.unwrap();
        (fixture, root, store)
    }

    #[tokio::test]
    async fn filesystem_stores_a_private_immutable_object() {
        let (_fixture, root, store) = filesystem().await;
        let digest = format!("{:x}", Sha256::digest(HTML));
        assert_eq!(
            store.location(),
            Some(format!("filesystem:{}", root.display()))
        );
        assert!(store.is_external());
        assert!(store.put("../escape", HTML).await.is_err());
        assert!(store.put(&digest, b"wrong bytes").await.is_err());
        assert!(store.get(&digest, HTML.len()).await.is_err());

        let (first, second) = tokio::join!(store.put(&digest, HTML), store.put(&digest, HTML));
        first.unwrap();
        second.unwrap();
        assert_eq!(store.get(&digest, HTML.len()).await.unwrap(), HTML);
        assert!(store.get(&digest, HTML.len() - 1).await.is_err());
        assert!(store.get(&digest, MAX_BYTES + 1).await.is_err());
        let directory = root.join(DIGEST_DIRECTORY);
        assert_eq!(fs::read_dir(&directory).unwrap().count(), 1);
        assert_eq!(
            directory.metadata().unwrap().permissions().mode() & 0o777,
            0o700
        );
        let path = directory.join(&digest);
        assert_eq!(path.metadata().unwrap().permissions().mode() & 0o777, 0o600);

        let corrupt = vec![b'x'; HTML.len()];
        fs::write(&path, &corrupt).unwrap();
        assert!(store.get(&digest, HTML.len()).await.is_err());
        assert!(store.put(&digest, HTML).await.is_err());
        assert_eq!(fs::read(&path).unwrap(), corrupt);
        assert_eq!(fs::read_dir(&directory).unwrap().count(), 1);
    }

    #[tokio::test]
    async fn filesystem_rejects_symlinks_to_objects_and_directories() {
        let (fixture, root, store) = filesystem().await;
        let digest = format!("{:x}", Sha256::digest(HTML));
        let file = fixture.path().join("outside.html");
        fs::write(&file, HTML).unwrap();
        let directory = root.join(DIGEST_DIRECTORY);
        symlink(&file, directory.join(&digest)).unwrap();
        assert!(store.get(&digest, HTML.len()).await.is_err());
        assert!(store.put(&digest, HTML).await.is_err());
        assert_eq!(fs::read(&file).unwrap(), HTML);

        let alias = fixture.path().canonicalize().unwrap().join("alias");
        symlink(&root, &alias).unwrap();
        assert!(ArtifactStore::filesystem(&alias).await.is_err());
        fs::rename(&directory, root.join("old")).unwrap();
        symlink(fixture.path(), &directory).unwrap();
        assert!(ArtifactStore::filesystem(&root).await.is_err());
    }
}
