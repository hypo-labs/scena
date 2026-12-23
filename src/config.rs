//! Per-user configuration shared across profiles and processes.
use anyhow::{Context, Result};
use serde::{Deserialize, Deserializer, de};
use serde_json::{Map, Value};
use std::{
    env, fmt, fs,
    io::{Read, Write},
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
};

pub(crate) type Document = Map<String, Value>;
pub(crate) const MAX_CONFIG_BYTES: u64 = 1_048_576;

pub(crate) fn config_path() -> Result<PathBuf> {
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
    Ok(directory.join("scena/config.json"))
}

pub(crate) fn read_document(path: &Path) -> Result<Document> {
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
                    return Ok(Document::new());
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
    match serde_json::from_str::<ConfigValue>(&text) {
        Ok(ConfigValue(Value::Object(document))) => Ok(document),
        _ => anyhow::bail!("Invalid JSON object at {}", path.display()),
    }
}

// Reject ambiguous duplicate keys before they can be overwritten by a map.
struct ConfigValue(Value);

impl<'de> Deserialize<'de> for ConfigValue {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Visitor;

        impl<'de> de::Visitor<'de> for Visitor {
            type Value = ConfigValue;

            fn expecting(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
                formatter.write_str("a JSON value with unique object keys")
            }

            fn visit_map<A: de::MapAccess<'de>>(
                self,
                mut entries: A,
            ) -> Result<Self::Value, A::Error> {
                let mut object = Map::new();
                while let Some((key, ConfigValue(value))) =
                    entries.next_entry::<String, ConfigValue>()?
                {
                    if object.insert(key, value).is_some() {
                        return Err(de::Error::custom("duplicate configuration key"));
                    }
                }
                Ok(ConfigValue(Value::Object(object)))
            }

            fn visit_seq<A: de::SeqAccess<'de>>(
                self,
                mut entries: A,
            ) -> Result<Self::Value, A::Error> {
                let mut array = Vec::new();
                while let Some(ConfigValue(value)) = entries.next_element()? {
                    array.push(value);
                }
                Ok(ConfigValue(Value::Array(array)))
            }

            fn visit_bool<E: de::Error>(self, value: bool) -> Result<Self::Value, E> {
                Ok(ConfigValue(Value::from(value)))
            }

            fn visit_i64<E: de::Error>(self, value: i64) -> Result<Self::Value, E> {
                Ok(ConfigValue(Value::from(value)))
            }

            fn visit_u64<E: de::Error>(self, value: u64) -> Result<Self::Value, E> {
                Ok(ConfigValue(Value::from(value)))
            }

            fn visit_f64<E: de::Error>(self, value: f64) -> Result<Self::Value, E> {
                Ok(ConfigValue(Value::from(value)))
            }

            fn visit_str<E: de::Error>(self, value: &str) -> Result<Self::Value, E> {
                Ok(ConfigValue(Value::from(value)))
            }

            fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(ConfigValue(Value::Null))
            }
        }

        deserializer.deserialize_any(Visitor)
    }
}

pub(crate) fn update<T>(path: &Path, edit: impl FnOnce(&mut Document) -> Result<T>) -> Result<T> {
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
    let result = edit(&mut document)?;
    let mut temporary = tempfile::NamedTempFile::new_in(directory)?;
    let mut text = serde_json::to_string_pretty(&document)?;
    text.push('\n');
    anyhow::ensure!(
        text.len() as u64 <= MAX_CONFIG_BYTES,
        "Config exceeds 1 MiB"
    );
    temporary.write_all(text.as_bytes())?;
    temporary.as_file().sync_all()?;
    temporary.persist(&path)?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn config_path_precedence() {
        assert_eq!(
            path_from(
                Some("override.json".into()),
                Some("/xdg".into()),
                Some("/home".into()),
            )
            .unwrap(),
            Path::new("override.json")
        );
        assert_eq!(
            path_from(None, Some("/xdg".into()), None).unwrap(),
            Path::new("/xdg/scena/config.json")
        );
        assert_eq!(
            path_from(None, Some("relative".into()), Some("/home".into())).unwrap(),
            Path::new("/home/.config/scena/config.json")
        );
        assert!(path_from(None, None, None).is_err());
    }
}
