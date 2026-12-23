//! Machine-wide notification settings shared by local owner processes.
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::{
    env, fs,
    io::{Read, Write},
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
};
use toml_edit::{DocumentMut, Item, Table, Value, value};

const MAX_CONFIG_BYTES: u64 = 1_048_576;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Settings {
    pub web_toasts: bool,
    pub agent_replies: bool,
    pub system: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            web_toasts: true,
            agent_replies: true,
            system: false,
        }
    }
}

pub(crate) fn load() -> Result<Settings> {
    settings(&read_document(&config_path()?)?)
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Patch {
    pub web_toasts: Option<bool>,
    pub agent_replies: Option<bool>,
    pub system: Option<bool>,
}

pub(crate) fn apply(patch: Patch) -> Result<Settings> {
    apply_to(&config_path()?, patch)
}

fn config_path() -> Result<PathBuf> {
    let path = path_from(
        env::var_os("SCENA_CONFIG").map(PathBuf::from),
        env::var_os("XDG_CONFIG_HOME").map(PathBuf::from),
        env::var_os("HOME").map(PathBuf::from),
    )?;
    anyhow::ensure!(!path.as_os_str().is_empty(), "SCENA_CONFIG is empty");
    Ok(path)
}

fn path_from(
    override_path: Option<PathBuf>,
    xdg_config_home: Option<PathBuf>,
    home: Option<PathBuf>,
) -> Result<PathBuf> {
    if let Some(path) = override_path {
        return Ok(path);
    }
    let directory = match xdg_config_home.filter(|path| path.is_absolute()) {
        Some(path) => path,
        None => home.context("HOME is not set")?.join(".config"),
    };
    Ok(directory.join("scena/config.toml"))
}

fn read_document(path: &Path) -> Result<DocumentMut> {
    // Open without waiting in case the configured path is a FIFO.
    let file = match fs::File::options()
        .read(true)
        .custom_flags(rustix::fs::OFlags::NONBLOCK.bits() as i32)
        .open(path)
    {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            // Treat an absent file as defaults, but reject a dangling symlink.
            match fs::symlink_metadata(path) {
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    return Ok(DocumentMut::new());
                }
                _ => return Err(error).with_context(|| format!("Read {}", path.display())),
            }
        }
        Err(error) => return Err(error).with_context(|| format!("Read {}", path.display())),
    };
    let metadata = file.metadata()?;
    anyhow::ensure!(metadata.is_file(), "Config must be a regular file");
    anyhow::ensure!(metadata.len() <= MAX_CONFIG_BYTES, "Config exceeds 1 MiB");
    let mut text = String::new();
    file.take(MAX_CONFIG_BYTES + 1).read_to_string(&mut text)?;
    anyhow::ensure!(
        text.len() as u64 <= MAX_CONFIG_BYTES,
        "Config exceeds 1 MiB"
    );
    text.parse()
        .map_err(|_| anyhow::anyhow!("Invalid TOML at {}", path.display()))
}

fn settings(document: &DocumentMut) -> Result<Settings> {
    let defaults = Settings::default();
    let Some(section) = document.get("notifications") else {
        return Ok(defaults);
    };
    let section = section
        .as_table_like()
        .context("notifications must be a TOML table")?;
    let boolean = |key: &str, default: bool| -> Result<bool> {
        match section.get(key) {
            Some(item) => item
                .as_bool()
                .with_context(|| format!("notifications.{key} must be a boolean")),
            None => Ok(default),
        }
    };
    Ok(Settings {
        web_toasts: boolean("web_toasts", defaults.web_toasts)?,
        agent_replies: boolean("agent_replies", defaults.agent_replies)?,
        system: boolean("system", defaults.system)?,
    })
}

fn apply_to(path: &Path, patch: Patch) -> Result<Settings> {
    // Update a symlink's target so dotfile-managed links remain intact.
    // Canonicalization also rejects existing dangling symlinks.
    let path = match fs::symlink_metadata(path) {
        Ok(_) => fs::canonicalize(path).with_context(|| format!("Resolve {}", path.display()))?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => path.to_owned(),
        Err(error) => return Err(error).with_context(|| format!("Resolve {}", path.display())),
    };
    let directory = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(directory)?;
    // Lock a stable inode across profiles. The config itself is atomically replaced.
    let lock = fs::File::open(directory)?;
    lock.lock()?;
    let mut document = read_document(&path)?;
    // Validate the existing settings before writing so malformed user data is
    // never silently discarded.
    let previous = settings(&document)?;
    let new_settings = Settings {
        web_toasts: patch.web_toasts.unwrap_or(previous.web_toasts),
        agent_replies: patch.agent_replies.unwrap_or(previous.agent_replies),
        system: patch.system.unwrap_or(previous.system),
    };
    if !document.contains_key("notifications") {
        document["notifications"] = Item::Table(Table::new());
    }
    let section = document["notifications"]
        .as_table_like_mut()
        .context("notifications must be a TOML table")?;
    for (key, enabled) in [
        ("web_toasts", new_settings.web_toasts),
        ("agent_replies", new_settings.agent_replies),
        ("system", new_settings.system),
    ] {
        if let Some(previous) = section.get_mut(key).and_then(Item::as_value_mut) {
            let mut updated = Value::from(enabled);
            *updated.decor_mut() = previous.decor().clone();
            *previous = updated;
        } else {
            section.insert(key, value(enabled));
        }
    }
    let mut temporary = tempfile::NamedTempFile::new_in(directory)?;
    let text = document.to_string();
    anyhow::ensure!(
        text.len() as u64 <= MAX_CONFIG_BYTES,
        "Config exceeds 1 MiB"
    );
    temporary.write_all(text.as_bytes())?;
    temporary.as_file().sync_all()?;
    temporary.persist(&path)?;
    Ok(new_settings)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unrelated_changes_keep_system_disabled() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("config.toml");
        fs::write(&path, "[notifications]\nsystem = true\n").unwrap();
        let update = |json| apply_to(&path, serde_json::from_str(json).unwrap()).unwrap();
        update(r#"{"system":false}"#);
        let latest = update(r#"{"web_toasts":false}"#);
        assert!(!latest.system && !latest.web_toasts);
        assert_eq!(settings(&read_document(&path).unwrap()).unwrap(), latest);
    }

    fn save_to(path: &Path, settings: Settings) -> Result<Settings> {
        apply_to(
            path,
            Patch {
                web_toasts: Some(settings.web_toasts),
                agent_replies: Some(settings.agent_replies),
                system: Some(settings.system),
            },
        )
    }

    #[test]
    fn config_path_precedence() {
        assert_eq!(
            path_from(
                Some("override.toml".into()),
                Some("/xdg".into()),
                Some("/home".into()),
            )
            .unwrap(),
            Path::new("override.toml")
        );
        assert_eq!(
            path_from(None, Some("/xdg".into()), None).unwrap(),
            Path::new("/xdg/scena/config.toml")
        );
        assert_eq!(
            path_from(None, Some("relative".into()), Some("/home".into())).unwrap(),
            Path::new("/home/.config/scena/config.toml")
        );
        assert!(path_from(None, None, None).is_err());
    }

    #[test]
    fn defaults_and_partial_values() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("new/config.toml");
        let defaults = Settings::default();
        assert!(defaults.web_toasts);
        assert!(defaults.agent_replies);
        assert!(!defaults.system);
        assert_eq!(settings(&read_document(&path).unwrap()).unwrap(), defaults);
        assert!(!path.exists());
        save_to(&path, defaults).unwrap();
        assert_eq!(settings(&read_document(&path).unwrap()).unwrap(), defaults);
        fs::write(&path, "[notifications]\nagent_replies = false\n").unwrap();
        assert_eq!(
            settings(&read_document(&path).unwrap()).unwrap(),
            Settings {
                agent_replies: false,
                ..defaults
            }
        );
    }

    #[test]
    fn updates_preserve_other_keys_and_comments() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("config.toml");
        let original = "# My config\n[notifications]\n# Native alerts\nsystem = false # desktop\nfuture = 3\n\n[other]\nkey = 'keep me'\n";
        fs::write(&path, original).unwrap();
        let enabled = Settings {
            web_toasts: false,
            agent_replies: false,
            system: true,
        };
        save_to(&path, enabled).unwrap();
        assert_eq!(settings(&read_document(&path).unwrap()).unwrap(), enabled);
        let updated = fs::read_to_string(&path).unwrap();
        for text in [
            "# My config",
            "# Native alerts",
            "system = true # desktop",
            "future = 3",
            "key = 'keep me'",
        ] {
            assert!(updated.contains(text), "{updated}");
        }
        save_to(&path, Settings::default()).unwrap();
        assert_eq!(
            settings(&read_document(&path).unwrap()).unwrap(),
            Settings::default()
        );
    }

    #[test]
    fn inline_notification_tables_keep_unknown_keys() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("config.toml");
        fs::write(&path, "notifications = { system = true, future = 3 }\n").unwrap();
        save_to(&path, Settings::default()).unwrap();
        let document = read_document(&path).unwrap();
        assert_eq!(settings(&document).unwrap(), Settings::default());
        assert_eq!(document["notifications"]["future"].as_integer(), Some(3));
    }

    #[test]
    fn updates_follow_existing_symlinks() {
        let directory = tempfile::tempdir().unwrap();
        let target = directory.path().join("target.toml");
        let path = directory.path().join("config.toml");
        std::os::unix::fs::symlink(&target, &path).unwrap();
        assert!(read_document(&path).is_err());
        assert!(save_to(&path, Settings::default()).is_err());
        assert!(!target.exists());
        fs::write(&target, "[notifications]\nsystem = true\n").unwrap();
        assert!(settings(&read_document(&path).unwrap()).unwrap().system);
        save_to(&path, Settings::default()).unwrap();
        assert!(fs::symlink_metadata(&path).unwrap().is_symlink());
        assert_eq!(
            settings(&read_document(&target).unwrap()).unwrap(),
            Settings::default()
        );
    }

    #[test]
    fn rejects_oversized_or_nonregular_files() {
        let directory = tempfile::tempdir().unwrap();
        assert!(read_document(directory.path()).is_err());
        let path = directory.path().join("config.toml");
        fs::File::create(&path)
            .unwrap()
            .set_len(MAX_CONFIG_BYTES + 1)
            .unwrap();
        assert!(read_document(&path).is_err());
        assert!(save_to(&path, Settings::default()).is_err());
        assert_eq!(fs::metadata(&path).unwrap().len(), MAX_CONFIG_BYTES + 1);
        fs::remove_file(&path).unwrap();
        assert!(
            std::process::Command::new("mkfifo")
                .arg(&path)
                .status()
                .unwrap()
                .success()
        );
        assert!(read_document(&path).is_err());
        assert!(save_to(&path, Settings::default()).is_err());
    }

    #[test]
    fn rejects_unknown_fields_in_settings_requests() {
        let unknown =
            r#"{"web_toasts":true,"agent_replies":true,"system":true,"path":"/tmp/config.toml"}"#;
        assert!(serde_json::from_str::<Patch>(unknown).is_err());
    }

    #[test]
    fn malformed_config_is_rejected_and_untouched() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("config.toml");
        for malformed in [
            "[notifications\n",
            "notifications = true\n",
            "[notifications]\nsystem = 'yes'\n",
            "[notifications]\nsystem = true\nagent_replies = 3\n",
        ] {
            fs::write(&path, malformed).unwrap();
            assert!(
                read_document(&path)
                    .and_then(|document| settings(&document))
                    .is_err()
            );
            assert!(save_to(&path, Settings::default()).is_err());
            assert_eq!(fs::read_to_string(&path).unwrap(), malformed);
        }
    }
}
