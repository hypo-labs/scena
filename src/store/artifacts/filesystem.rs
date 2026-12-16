use std::{
    fs::File,
    io::{Read, Write},
    path::{Component, Path, PathBuf},
    sync::Arc,
};

use anyhow::{Context, Result, bail, ensure};
use rustix::{
    fd::{AsFd, OwnedFd},
    fs::{self, AtFlags, CWD, Mode, OFlags},
    io::Errno,
};
use uuid::Uuid;

use super::{DIGEST_DIRECTORY, verify_content};

const DIRECTORY: OFlags = OFlags::RDONLY
    .union(OFlags::DIRECTORY)
    .union(OFlags::NOFOLLOW)
    .union(OFlags::CLOEXEC);

#[derive(Clone)]
pub(crate) struct Filesystem {
    pub(super) location: String,
    directory: Arc<OwnedFd>,
}

impl Filesystem {
    pub(super) fn open(path: &Path) -> Result<Self> {
        let path: PathBuf = std::path::absolute(path)?.components().collect();
        ensure!(
            path != Path::new("/")
                && !path
                    .components()
                    .any(|component| component == Component::ParentDir),
            "SCENA_ARTIFACT_DIR must name a directory below / without parent segments"
        );
        let path_text = path
            .to_str()
            .context("SCENA_ARTIFACT_DIR must resolve to a UTF-8 path")?;
        let mut root = fs::openat(CWD, "/", DIRECTORY, Mode::empty())?;
        for name in path.components().skip(1) {
            root = open_directory(&root, name.as_os_str())
                .context("open SCENA_ARTIFACT_DIR without following symlinks")?;
        }
        let directory =
            open_directory(&root, DIGEST_DIRECTORY).context("open artifact object directory")?;
        ensure!(
            fs::fstat(&directory)?.st_mode & 0o077 == 0,
            "artifact object directory must be private (mode 0700)"
        );
        Ok(Self {
            location: format!("filesystem:{path_text}"),
            directory: Arc::new(directory),
        })
    }

    pub(super) fn put(&self, digest: &str, bytes: &[u8]) -> Result<()> {
        let dir = self.directory.as_fd();
        let temp = format!(".tmp-{}", Uuid::new_v4());
        let mut file = File::from(
            fs::openat(
                dir,
                temp.as_str(),
                OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC,
                Mode::RUSR | Mode::WUSR,
            )
            .context("create temporary artifact object")?,
        );
        let publish = (|| -> Result<()> {
            file.write_all(bytes)?;
            file.sync_all()?;
            // Linking publishes the prepared bytes atomically and preserves an existing object.
            match fs::linkat(dir, temp.as_str(), dir, digest, AtFlags::empty()) {
                Ok(()) => Ok(()),
                Err(Errno::EXIST) => {
                    let existing = self.get(digest, bytes.len())?;
                    verify_content(digest, bytes.len(), &existing)
                }
                Err(error) => Err(error.into()),
            }
        })();
        let cleanup = fs::unlinkat(dir, temp.as_str(), AtFlags::empty());
        publish.context("store filesystem artifact object")?;
        cleanup.context("remove temporary artifact object")?;
        fs::fsync(dir).context("sync artifact object directory")?;
        Ok(())
    }

    pub(super) fn get(&self, digest: &str, size: usize) -> Result<Vec<u8>> {
        let fd = match fs::openat(
            self.directory.as_fd(),
            digest,
            OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::NONBLOCK,
            Mode::empty(),
        ) {
            Ok(fd) => fd,
            Err(Errno::NOENT) => bail!("filesystem artifact object is missing"),
            Err(error) => return Err(error).context("open filesystem artifact object"),
        };
        let file = File::from(fd);
        let metadata = file.metadata()?;
        ensure!(metadata.is_file(), "artifact object must be a regular file");
        ensure!(
            metadata.len() == size as u64,
            "artifact object size mismatch"
        );
        let mut contents = Vec::with_capacity(size);
        file.take(size as u64 + 1)
            .read_to_end(&mut contents)
            .context("read filesystem artifact object")?;
        Ok(contents)
    }
}

fn open_directory(dir: impl AsFd, name: impl rustix::path::Arg + Copy) -> Result<OwnedFd> {
    match fs::openat(&dir, name, DIRECTORY, Mode::empty()) {
        Ok(fd) => Ok(fd),
        Err(Errno::NOENT) => {
            match fs::mkdirat(&dir, name, Mode::RWXU) {
                Ok(()) | Err(Errno::EXIST) => fs::fsync(&dir)?,
                Err(error) => return Err(error.into()),
            }
            Ok(fs::openat(&dir, name, DIRECTORY, Mode::empty())?)
        }
        Err(error) => Err(error.into()),
    }
}
