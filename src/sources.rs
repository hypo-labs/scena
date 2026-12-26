use crate::{portable, store::Store};
use anyhow::Result;
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::{
    collections::{HashMap, HashSet},
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tokio::sync::{broadcast, mpsc};

#[derive(Clone)]
struct Registration {
    review: String,
    watched_parent: Arc<Mutex<Option<(u64, u64)>>>,
    reconciled: Arc<tokio::sync::Mutex<Reconciliation>>,
}

#[derive(Default)]
enum Reconciliation {
    #[default]
    Pending,
    Ready,
    Removed,
}

struct DirectoryWatches {
    watcher: Option<RecommendedWatcher>,
    parents: HashMap<PathBuf, (u64, u64)>,
}

pub struct Sources {
    updates: broadcast::Sender<String>,
    overflow: Arc<AtomicBool>,
    watches: Mutex<DirectoryWatches>,
    registered: tokio::sync::Mutex<HashMap<PathBuf, Registration>>,
}

impl Sources {
    pub fn new(
        updates: broadcast::Sender<String>,
    ) -> (Self, mpsc::Receiver<notify::Result<Event>>) {
        let (tx, rx) = mpsc::channel(256);
        let overflow = Arc::new(AtomicBool::new(false));
        let full = overflow.clone();
        let watcher = notify::recommended_watcher(move |event: notify::Result<Event>| {
            if !matches!(&event, Ok(ev) if matches!(ev.kind, EventKind::Access(_)))
                && let Err(mpsc::error::TrySendError::Full(_)) = tx.try_send(event)
            {
                full.store(true, Ordering::Release);
            }
        })
        .inspect_err(|error| eprintln!("Source monitoring unavailable: {error}"))
        .ok();
        (
            Self {
                updates,
                overflow,
                watches: Mutex::new(DirectoryWatches {
                    watcher,
                    parents: HashMap::new(),
                }),
                registered: Default::default(),
            },
            rx,
        )
    }

    fn watch(&self, source: &Path) -> Option<(u64, u64)> {
        let mut watches = self.watches.lock().unwrap();
        let DirectoryWatches { watcher, parents } = &mut *watches;
        let watcher = watcher.as_mut()?;
        let parent = source.parent()?;
        let identity = parent_identity(source);
        if parents.get(parent).copied() == identity {
            return identity;
        }
        if parents.remove(parent).is_some() {
            // Notify removes by its stored descriptor even after the path moves.
            if let Err(error) = watcher.unwatch(parent) {
                eprintln!("Source unwatch: {error}");
            }
        }
        let identity = identity?;
        watcher
            .watch(parent, RecursiveMode::NonRecursive)
            .inspect_err(|error| eprintln!("Source watch: {error}"))
            .ok()?;
        parents.insert(parent.to_owned(), identity);
        Some(identity)
    }

    pub async fn register(&self, store: &Store, path: PathBuf) -> Result<(String, PathBuf)> {
        let mut paths = self.registered.lock().await;
        let path = match portable::registration_path(&path) {
            // A filesystem lookup can fail anywhere along its former path.
            Err(_) if paths.contains_key(&path) => path,
            result => result?,
        };
        let index = path.join("index.html");
        let path = if !paths.contains_key(&path) && !path.exists() && paths.contains_key(&index) {
            index
        } else {
            path
        };
        if let Some(registered) = paths.get(&path).cloned() {
            match store.preview_revision(&registered.review).await {
                Ok(_) => {
                    self.refresh(store, &registered, &path, true).await?;
                    return Ok((registered.review, path));
                }
                // Recover from a committed deletion whose response was interrupted.
                Err(crate::store::StoreError::NotFound) => {
                    *registered.reconciled.lock().await = Reconciliation::Removed;
                    paths.remove(&path);
                }
                Err(error) => return Err(error.into()),
            }
        }
        let (review, _) = store.register(read(&path).await?).await?;
        let registration = Registration {
            review: review.clone(),
            watched_parent: Default::default(),
            reconciled: Default::default(),
        };
        paths.insert(path.clone(), registration.clone());
        // Install the watch, then read again to cover saves during validation.
        self.refresh(store, &registration, &path, true).await?;
        Ok((review, path))
    }

    pub async fn delete_review(
        &self,
        store: &Store,
        review: &str,
    ) -> crate::store::hosted_access::AccessResult<Vec<String>> {
        let mut paths = self.registered.lock().await;
        let registered = paths
            .iter()
            .find(|(_, entry)| entry.review == review)
            .map(|(path, entry)| (path.clone(), entry.clone()));
        let mut reconciled = match &registered {
            Some((_, entry)) => Some(entry.reconciled.lock().await),
            None => None,
        };
        let mut tx = store.access_tx().await?;
        let affected = crate::store::boards::deletion::delete(
            &mut tx,
            None,
            crate::store::boards::deletion::Resource::Review,
            review,
        )
        .await?;
        tx.commit().await?;
        if let Some(state) = reconciled.as_deref_mut() {
            *state = Reconciliation::Removed;
        }
        if let Some((path, _)) = &registered {
            paths.remove(path);
            if let Some(parent) = path.parent()
                && !paths.keys().any(|path| path.parent() == Some(parent))
            {
                let mut watches = self.watches.lock().unwrap();
                if watches.parents.remove(parent).is_some()
                    && let Some(watcher) = watches.watcher.as_mut()
                    && let Err(error) = watcher.unwatch(parent)
                {
                    eprintln!("Source unwatch: {error}");
                }
            }
        }
        Ok(affected)
    }

    pub async fn restore(&self, registrations: Vec<(String, PathBuf)>) {
        let mut paths = self.registered.lock().await;
        for (id, path) in registrations {
            let watched_parent = Arc::new(Mutex::new(self.watch(&path)));
            paths.insert(
                path,
                Registration {
                    review: id,
                    watched_parent,
                    reconciled: Default::default(),
                },
            );
        }
    }

    pub async fn reconcile(
        &self,
        store: &Store,
        review: &str,
        force: bool,
    ) -> Result<Option<PathBuf>> {
        let registration = self
            .registered
            .lock()
            .await
            .iter()
            .find(|(_, entry)| entry.review == review)
            .map(|(path, entry)| (path.clone(), entry.clone()));
        if let Some((path, entry)) = registration {
            self.refresh(store, &entry, &path, force).await?;
            return Ok(Some(path));
        }
        Ok(None)
    }

    pub async fn run(&self, store: &Store, mut events: mpsc::Receiver<notify::Result<Event>>) {
        // Reconcile only after watches are installed. Startup discovery does
        // not wait for HTML validation, and each path has its own read lock.
        let mut fallback = tokio::time::interval(Duration::from_secs(2));
        fallback.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut initial = true;
        loop {
            let mut changed = HashSet::new();
            let mut rescan = initial;
            let mut retry_watches = false;
            let mut collect = |event: notify::Result<Event>| match event {
                Ok(ev) if !ev.need_rescan() => changed.extend(ev.paths),
                _ => rescan = true,
            };
            if initial {
                initial = false;
            } else {
                tokio::select! {
                    Some(first) = events.recv() => {
                        collect(first);
                        tokio::time::sleep(Duration::from_millis(80)).await;
                        while let Ok(next) = events.try_recv() { collect(next); }
                    }
                    _ = fallback.tick() => retry_watches = true,
                }
            }
            rescan |= self.overflow.swap(false, Ordering::AcqRel);
            let paths = self.registered.lock().await.clone();
            for (path, id) in paths.iter() {
                if rescan
                    || (retry_watches && {
                        let watched = *id.watched_parent.lock().unwrap();
                        watched.is_none() || watched != parent_identity(path)
                    })
                    || changed.iter().any(|p| path.starts_with(p))
                {
                    match self.refresh(store, id, path, true).await {
                        Ok(()) => {}
                        Err(e) => eprintln!("Source refresh: {e}"),
                    }
                }
            }
        }
    }
    async fn refresh(
        &self,
        store: &Store,
        registered: &Registration,
        path: &Path,
        force: bool,
    ) -> Result<()> {
        let mut reconciled = registered.reconciled.lock().await;
        match *reconciled {
            Reconciliation::Removed => return Ok(()),
            Reconciliation::Ready if !force => return Ok(()),
            _ => (),
        }
        // Retry on the next fallback tick if this refresh fails or is cancelled,
        // even when the parent directory still has the same identity.
        *registered.watched_parent.lock().unwrap() = None;
        let watched = self.watch(path);
        let changed = match read(path).await {
            Ok(doc) => store.refresh_source(doc, &registered.review).await?,
            Err(error) => {
                store
                    .status(&registered.review, source_status(path, &error))
                    .await?
            }
        };
        *registered.watched_parent.lock().unwrap() = watched;
        if changed {
            let _ = self.updates.send(registered.review.clone());
        }
        *reconciled = Reconciliation::Ready;
        Ok(())
    }
}

// A directory watch follows its inode when an ancestor is renamed.
fn parent_identity(path: &Path) -> Option<(u64, u64)> {
    let parent = path.parent()?.metadata().ok()?;
    Some((parent.dev(), parent.ino()))
}

fn source_status(path: &Path, err: &anyhow::Error) -> &'static str {
    if !path.is_file() || err.downcast_ref::<std::io::Error>().is_some() {
        "unavailable"
    } else {
        "invalid"
    }
}

async fn read(path: &Path) -> Result<portable::Document> {
    let path = path.to_owned();
    tokio::task::spawn_blocking(move || portable::load(&path)).await?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn reconciliation_publishes_only_changes_to_status_or_accepted_bytes() {
        let temp = tempfile::tempdir().unwrap();
        let store = Store::open_directory(&temp.path().join("profile"))
            .await
            .unwrap();
        let path = temp.path().join("artifact.html");
        let first = "<title>First</title><p>Original</p>";
        let second = "<title>Second</title><p>Updated</p>";
        std::fs::write(&path, first).unwrap();
        let (updates, mut received) = broadcast::channel(4);
        let (sources, _events) = Sources::new(updates);
        let (id, path) = sources.register(&store, path).await.unwrap();
        let initial = store.snapshot(&id).await.unwrap();
        let mut version = initial.version;
        let mut previous = ("available", first);

        for (save, status, accepted) in [
            (Some(first), "available", first),
            (Some("<img src='missing.png'>"), "invalid", first),
            (Some("plain text"), "invalid", first),
            (None, "unavailable", first),
            (Some(first), "available", first),
            (Some(second), "available", second),
            (None, "unavailable", second),
            (Some("<script>const</script>"), "invalid", second),
            (Some(first), "available", first),
        ] {
            match save {
                Some(html) => std::fs::write(&path, html).unwrap(),
                None => std::fs::remove_file(&path).unwrap(),
            }
            // A second event for the same save must be a no-op.
            for _ in 0..2 {
                sources.reconcile(&store, &id, true).await.unwrap();
                if previous != (status, accepted) {
                    version += 1;
                    assert_eq!(received.try_recv().unwrap(), id);
                    previous = (status, accepted);
                }
                assert!(received.is_empty(), "duplicate update for {save:?}");
                let review = store.snapshot(&id).await.unwrap();
                assert_eq!(review.version, version, "{save:?}");
                assert_eq!(review.source_status, status, "{save:?}");
                assert_eq!(
                    review.revision,
                    crate::connect::revision(accepted),
                    "{save:?}"
                );
                assert_eq!(
                    store.export_html(&id).await.unwrap().1,
                    accepted,
                    "{save:?}"
                );
            }
        }
    }

    #[tokio::test]
    async fn healthy_watch_retries_failed_refresh_without_another_save() {
        use sha2::{Digest, Sha256};

        let temp = tempfile::tempdir().unwrap();
        let store = Store::open_directory(&temp.path().join("profile"))
            .await
            .unwrap();
        let path = temp.path().join("artifact.html");
        std::fs::write(&path, "<p>Original</p>").unwrap();
        let (updates, mut received) = broadcast::channel(4);
        let (sources, _native_events) = Sources::new(updates);
        // Keep the real watch installed, but exclude duplicate filesystem events.
        let (_tx, events) = mpsc::channel(1);
        let verify = async {
            let (id, path) = sources.register(&store, path).await.unwrap();
            let entry = sources.registered.lock().await[&path].clone();
            assert!(entry.watched_parent.lock().unwrap().is_some());
            let original = store.snapshot(&id).await.unwrap();
            let mut tx = store.access_tx().await.unwrap();
            sqlx::query("CREATE TRIGGER reject_refresh BEFORE UPDATE OF revision ON registrations BEGIN SELECT RAISE(ABORT, 'reject refresh'); END")
                .execute(&mut *tx).await.unwrap();
            tx.commit().await.unwrap();

            let saved = "<p>Saved once</p>";
            std::fs::write(&path, saved).unwrap();
            let error = sources
                .refresh(&store, &entry, &path, true)
                .await
                .unwrap_err();
            assert!(format!("{error:#}").contains("reject refresh"));
            assert_eq!(
                store.snapshot(&id).await.unwrap().revision,
                original.revision
            );
            assert!(received.is_empty());

            let mut tx = store.access_tx().await.unwrap();
            // Count even no-op refreshes, which would emit no notification.
            sqlx::raw_sql(
                "DROP TRIGGER reject_refresh;
                CREATE TABLE attempts (digest TEXT);
                CREATE TRIGGER count_refresh BEFORE INSERT ON revisions
                BEGIN INSERT INTO attempts VALUES (NEW.digest); END;",
            )
            .execute(&mut *tx)
            .await
            .unwrap();
            tx.commit().await.unwrap();
            assert_eq!(received.recv().await.unwrap(), id);
            tokio::time::sleep(Duration::from_millis(2200)).await;
            let mut tx = store.access_tx().await.unwrap();
            let attempts: i64 = sqlx::query_scalar("SELECT count(*) FROM attempts")
                .fetch_one(&mut *tx)
                .await
                .unwrap();
            tx.commit().await.unwrap();
            assert_eq!(attempts, 1);
            let recovered = store.snapshot(&id).await.unwrap();
            assert_eq!(recovered.revision, format!("{:x}", Sha256::digest(saved)));
            assert_eq!(recovered.version, original.version + 1);
            assert_eq!(
                *entry.watched_parent.lock().unwrap(),
                parent_identity(&path)
            );
            assert!(received.is_empty());
        };
        tokio::select! {
            // Finish the initial scan of the empty registry before registering.
            biased;
            _ = sources.run(&store, events) => panic!("watcher stopped"),
            result = tokio::time::timeout(Duration::from_secs(8), verify) => result.unwrap(),
        }
    }

    #[tokio::test]
    async fn stale_watcher_does_not_recreate_deleted_source() {
        let temp = tempfile::tempdir().unwrap();
        let store = Store::open_directory(&temp.path().join("profile"))
            .await
            .unwrap();
        let path = temp.path().join("artifact.html");
        std::fs::write(&path, "<p>Original</p>").unwrap();
        let (sources, _) = Sources::new(broadcast::channel(4).0);
        let (old, path) = sources.register(&store, path).await.unwrap();
        let stale = sources.registered.lock().await[&path].clone();
        let sibling = path.with_file_name("other.html");
        std::fs::write(&sibling, "<p>Sibling</p>").unwrap();
        let (other, _) = sources.register(&store, sibling).await.unwrap();
        let watched = sources
            .watches
            .lock()
            .unwrap()
            .parents
            .contains_key(path.parent().unwrap());
        sources.delete_review(&store, &old).await.unwrap();
        assert_eq!(
            sources
                .watches
                .lock()
                .unwrap()
                .parents
                .contains_key(path.parent().unwrap()),
            watched
        );
        sources.delete_review(&store, &other).await.unwrap();
        assert!(
            !sources
                .watches
                .lock()
                .unwrap()
                .parents
                .contains_key(path.parent().unwrap())
        );
        std::fs::write(&path, "<p>Updated</p>").unwrap();
        sources.refresh(&store, &stale, &path, true).await.unwrap();
        assert!(store.list_reviews().await.unwrap().is_empty());
        assert!(
            !sources
                .watches
                .lock()
                .unwrap()
                .parents
                .contains_key(path.parent().unwrap())
        );
        let (new, _) = sources.register(&store, path.clone()).await.unwrap();
        assert_ne!(old, new);
        let revision = store.snapshot(&new).await.unwrap().revision;
        std::fs::write(&path, "<p>Later save</p>").unwrap();
        sources.refresh(&store, &stale, &path, true).await.unwrap();
        assert_eq!(store.snapshot(&new).await.unwrap().revision, revision);
    }

    #[tokio::test]
    async fn restore_serves_retained_bytes_and_tracks_changes_without_a_watcher() {
        let temp = tempfile::tempdir().unwrap();
        let store = Store::open_directory(&temp.path().join("profile"))
            .await
            .unwrap();
        let path = temp.path().join("proposal.html");
        std::fs::write(&path, "<p>accepted</p>").unwrap();
        let (id, _) = store.register(read(&path).await.unwrap()).await.unwrap();
        let revision = store.snapshot(&id).await.unwrap().revision;
        std::fs::write(&path, "<p>replacement</p>").unwrap();

        let (updates, mut received) = broadcast::channel(1);
        let (sources, events) = Sources::new(updates);
        // Simulate inotify exhaustion before restoring the registry.
        sources.watches.lock().unwrap().watcher.take();
        sources.restore(store.paths().await.unwrap()).await;
        assert_eq!(store.snapshot(&id).await.unwrap().revision, revision);

        let worker = sources.run(&store, events);
        let verify = async {
            assert_eq!(received.recv().await.unwrap(), id);
            assert_ne!(store.snapshot(&id).await.unwrap().revision, revision);
            std::fs::remove_file(path).unwrap();
            loop {
                assert_eq!(received.recv().await.unwrap(), id);
                if store.snapshot(&id).await.unwrap().source_status == "unavailable" {
                    break;
                }
            }
        };
        tokio::select! {
            _ = worker => panic!("watcher stopped"),
            result = tokio::time::timeout(Duration::from_secs(5), verify) => result.unwrap(),
        }
    }
}
