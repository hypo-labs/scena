//! Machine-wide notification settings shared by local owner processes.
use crate::config::{Document, config_path, read_document, update};
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::path::Path;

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

fn settings(document: &Document) -> Result<Settings> {
    let defaults = Settings::default();
    let Some(section) = document.get("notifications") else {
        return Ok(defaults);
    };
    let section = section
        .as_object()
        .context("notifications must be a JSON object")?;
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
    update(path, |document| {
        // Validate the existing settings before writing so malformed user data is
        // never silently discarded.
        let previous = settings(document)?;
        let new_settings = Settings {
            web_toasts: patch.web_toasts.unwrap_or(previous.web_toasts),
            agent_replies: patch.agent_replies.unwrap_or(previous.agent_replies),
            system: patch.system.unwrap_or(previous.system),
        };
        let section = document
            .entry("notifications")
            .or_insert_with(|| json!({}))
            .as_object_mut()
            .context("notifications must be a JSON object")?;
        for (key, enabled) in [
            ("web_toasts", new_settings.web_toasts),
            ("agent_replies", new_settings.agent_replies),
            ("system", new_settings.system),
        ] {
            section.insert(key.into(), json!(enabled));
        }
        Ok(new_settings)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::MAX_CONFIG_BYTES;
    use std::fs;

    #[test]
    fn unrelated_changes_keep_system_disabled() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("config.json");
        fs::write(&path, r#"{"notifications":{"system":true}}"#).unwrap();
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
    fn defaults_and_partial_values() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("new/config.json");
        let defaults = Settings::default();
        assert!(defaults.web_toasts);
        assert!(defaults.agent_replies);
        assert!(!defaults.system);
        assert_eq!(settings(&read_document(&path).unwrap()).unwrap(), defaults);
        assert!(!path.exists());
        save_to(&path, defaults).unwrap();
        assert_eq!(settings(&read_document(&path).unwrap()).unwrap(), defaults);
        fs::write(&path, r#"{"notifications":{"agent_replies":false}}"#).unwrap();
        assert_eq!(
            settings(&read_document(&path).unwrap()).unwrap(),
            Settings {
                agent_replies: false,
                ..defaults
            }
        );
    }

    #[test]
    fn updates_preserve_other_keys_and_sections() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("config.json");
        let original = json!({
            "notifications": {"system": false, "future": 3},
            "default": {"destination": "remote", "remote": "https://reviews.example.org"},
            "other": {"key": ["keep me", 42, -1, 0.125, null]}
        });
        fs::write(&path, original.to_string()).unwrap();
        let enabled = Settings {
            web_toasts: false,
            agent_replies: false,
            system: true,
        };
        save_to(&path, enabled).unwrap();
        assert_eq!(settings(&read_document(&path).unwrap()).unwrap(), enabled);
        let updated = read_document(&path).unwrap();
        assert_eq!(updated["default"], original["default"]);
        assert_eq!(updated["other"], original["other"]);
        assert_eq!(updated["notifications"]["future"], json!(3));
        save_to(&path, Settings::default()).unwrap();
        assert_eq!(
            settings(&read_document(&path).unwrap()).unwrap(),
            Settings::default()
        );
    }

    #[test]
    fn partial_updates_keep_unknown_keys() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("config.json");
        fs::write(
            &path,
            r#"{"notifications":{"system":true,"future":{"enabled":false}}}"#,
        )
        .unwrap();
        apply_to(
            &path,
            Patch {
                agent_replies: Some(false),
                ..Patch::default()
            },
        )
        .unwrap();
        let document = read_document(&path).unwrap();
        assert_eq!(
            settings(&document).unwrap(),
            Settings {
                system: true,
                agent_replies: false,
                ..Settings::default()
            }
        );
        assert_eq!(
            document["notifications"]["future"],
            json!({"enabled":false})
        );
    }

    #[test]
    fn updates_follow_existing_symlinks() {
        let directory = tempfile::tempdir().unwrap();
        let target = directory.path().join("target.json");
        let path = directory.path().join("config.json");
        std::os::unix::fs::symlink(&target, &path).unwrap();
        assert!(read_document(&path).is_err());
        assert!(save_to(&path, Settings::default()).is_err());
        assert!(!target.exists());
        fs::write(&target, r#"{"notifications":{"system":true}}"#).unwrap();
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
        let path = directory.path().join("config.json");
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
            r#"{"web_toasts":true,"agent_replies":true,"system":true,"path":"/tmp/config.json"}"#;
        assert!(serde_json::from_str::<Patch>(unknown).is_err());
    }

    #[test]
    fn malformed_config_is_rejected_and_untouched() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("config.json");
        for malformed in [
            "{",
            "[]",
            "null",
            r#"{"notifications":true}"#,
            r#"{"notifications":null}"#,
            r#"{"notifications":{"system":"yes"}}"#,
            r#"{"notifications":{"system":true,"agent_replies":3}}"#,
            r#"{"notifications":{"system":null}}"#,
            r#"{"notifications":{"system":true,}}"#,
            r#"{"notifications":{"system":false,"system":true}}"#,
            r#"{"notifications":{},"notifications":{}}"#,
            r#"{"other":[{"key":1,"key":2}]}"#,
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
