use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs::OpenOptions,
    io::Read,
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    sync::{Arc, OnceLock},
};

mod png;

const FILE_LIMIT: u64 = 16 * 1024;
const MARK_LIMIT: u64 = 1024 * 1024;
static INSTANCE: OnceLock<Option<Arc<Brands>>> = OnceLock::new();

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Config {
    version: u32,
    default: BrandInput,
    #[serde(default)]
    organizations: HashMap<String, BrandInput>,
}

pub(crate) struct Brands {
    pub(crate) default: Brand,
    organizations: HashMap<String, Brand>,
}

impl Brands {
    pub(crate) fn select(&self, organization: &str) -> &Brand {
        self.organizations
            .get(organization)
            .unwrap_or(&self.default)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BrandInput {
    name: String,
    mark: Option<PathBuf>,
    light: Pair,
    dark: Pair,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Pair {
    action: String,
    on_action: String,
}

/// Validated public identity for one brand.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Brand {
    name: String,
    mark: Option<String>,
    monogram: String,
    light: ResolvedPair,
    dark: ResolvedPair,
    monogram_icon: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ResolvedPair {
    action: String,
    on_action: String,
    action_text: String,
    hover: String,
    pressed: String,
}

fn bounded_file(path: &Path, limit: u64) -> Result<Vec<u8>> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(rustix::fs::OFlags::NONBLOCK.bits() as i32)
        .open(path)?;
    ensure!(file.metadata()?.is_file(), "expected a regular file");
    let mut bytes = Vec::new();
    file.take(limit + 1).read_to_end(&mut bytes)?;
    ensure!(bytes.len() as u64 <= limit, "file exceeds {limit} bytes");
    Ok(bytes)
}

pub(crate) fn load(path: &Path) -> Result<Brands> {
    let bytes = bounded_file(path, FILE_LIMIT).context("brand file")?;
    let mut deserializer = serde_json::Deserializer::from_slice(&bytes);
    let config: Config =
        serde_path_to_error::deserialize(&mut deserializer).context("brand file JSON")?;
    deserializer.end().context("brand file JSON")?;
    ensure!(config.version == 1, "version must be 1");
    let default = config.default.validate(path, "default")?;
    let organizations = config
        .organizations
        .into_iter()
        .map(|(id, input)| {
            let field = format!("organizations.{id}");
            ensure!(
                uuid::Uuid::parse_str(&id).is_ok_and(|uuid| uuid.to_string() == id),
                "{field} must use a Scena organization UUID"
            );
            Ok((id, input.validate(path, &field)?))
        })
        .collect::<Result<_>>()?;
    Ok(Brands {
        default,
        organizations,
    })
}

impl BrandInput {
    fn validate(self, path: &Path, field: &str) -> Result<Brand> {
        let BrandInput {
            name,
            mark,
            light,
            dark,
        } = self;
        ensure!(
            !name.trim().is_empty()
                && name.chars().count() <= 80
                && !name.chars().any(char::is_control),
            "{field}.name must contain 1–80 characters without controls"
        );
        let light = light.validate(
            &format!("{field}.light"),
            &[
                "#faf9f6", "#eeece7", "#f6f4ef", "#ffffff", "#e7e1d8", "#dad1c6",
            ],
        )?;
        let dark = dark.validate(
            &format!("{field}.dark"),
            &[
                "#211e1b", "#191715", "#2e2925", "#231f1c", "#443c36", "#534840",
            ],
        )?;
        let mark = mark
            .map(|mark| {
                ensure!(
                    !mark.as_os_str().is_empty()
                        && url::Url::parse(&mark.to_string_lossy()).is_err(),
                    "expected a local PNG path"
                );
                let path = path.parent().unwrap_or(Path::new(".")).join(mark);
                let bytes = bounded_file(&path, MARK_LIMIT)?;
                let bytes = png::normalize(&bytes)?;
                Ok::<_, anyhow::Error>(format!("data:image/png;base64,{}", STANDARD.encode(bytes)))
            })
            .transpose()
            .with_context(|| format!("{field}.mark"))?;
        let monogram = name
            .split_whitespace()
            .take(2)
            .filter_map(|word| word.chars().next())
            .collect::<String>();
        let monogram_icon = monogram_icon(&monogram, &light);
        Ok(Brand {
            name,
            mark,
            monogram,
            light: light.resolve("#dad1c6"),
            dark: dark.resolve("#534840"),
            monogram_icon,
        })
    }
}

pub(crate) fn initialize() -> Result<()> {
    let brand = std::env::var_os("SCENA_BRAND_FILE")
        .map(|path| {
            let path = PathBuf::from(path);
            ensure!(
                path.is_absolute(),
                "SCENA_BRAND_FILE must be an absolute path"
            );
            load(&path).with_context(|| format!("SCENA_BRAND_FILE {}", path.display()))
        })
        .transpose()?;
    let _ = INSTANCE.set(brand.map(Arc::new));
    Ok(())
}

pub(crate) fn instance_name() -> &'static str {
    instance().map_or("Scena", Brand::name)
}

pub(crate) fn instance() -> Option<&'static Brand> {
    configured().map(|brands| &brands.default)
}

pub(crate) fn configured() -> Option<&'static Arc<Brands>> {
    INSTANCE.get().and_then(Option::as_ref)
}

fn rgb(value: &str) -> Option<[u8; 3]> {
    let hex = value.strip_prefix('#')?;
    if hex.len() != 6 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Some(std::array::from_fn(|i| {
        u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).unwrap()
    }))
}

fn luminance(color: [u8; 3]) -> f64 {
    let [r, g, b] = color.map(|value| {
        let value = f64::from(value) / 255.0;
        if value <= 0.04045 {
            value / 12.92
        } else {
            ((value + 0.055) / 1.055).powf(2.4)
        }
    });
    0.2126 * r + 0.7152 * g + 0.0722 * b
}

fn contrast(a: [u8; 3], b: [u8; 3]) -> f64 {
    let (a, b) = (luminance(a), luminance(b));
    (a.max(b) + 0.05) / (a.min(b) + 0.05)
}

fn mix(color: [u8; 3], end: u8, amount: u16) -> [u8; 3] {
    color.map(|value| {
        ((u16::from(value) * (100 - amount) + u16::from(end) * amount + 50) / 100) as u8
    })
}

fn hex([r, g, b]: [u8; 3]) -> String {
    format!("#{r:02x}{g:02x}{b:02x}")
}

impl Pair {
    fn validate(self, field: &str, surfaces: &[&str]) -> Result<Self> {
        let action =
            rgb(&self.action).with_context(|| format!("{field}.action must be #RRGGBB"))?;
        let ink =
            rgb(&self.on_action).with_context(|| format!("{field}.onAction must be #RRGGBB"))?;
        ensure!(
            contrast(action, ink) >= 4.5,
            "{field}.onAction must have 4.5:1 contrast with action"
        );
        for surface in surfaces {
            ensure!(
                contrast(action, rgb(surface).unwrap()) >= 3.0,
                "{field}.action must have 3:1 contrast with shell surface {surface}"
            );
        }
        Ok(self)
    }

    fn resolve(self, surface: &str) -> ResolvedPair {
        let action = &self.action;
        let ink = &self.on_action;
        let source = rgb(action).unwrap();
        let ink_rgb = rgb(ink).unwrap();
        let surface = rgb(surface).unwrap();
        let end = if luminance(source) < luminance(ink_rgb) {
            0
        } else {
            255
        };
        // Text using the action hue needs stronger contrast than a control edge.
        let text_end = if luminance(source) < luminance(surface) {
            0
        } else {
            255
        };
        let text = (0..=100)
            .map(|amount| mix(source, text_end, amount))
            .find(|color| contrast(*color, surface) >= 4.5)
            .unwrap();
        let state = |amount| {
            (0..=amount)
                .rev()
                .map(|amount| mix(source, end, amount))
                .find(|color| contrast(*color, surface) >= 3.0 && contrast(*color, ink_rgb) >= 4.5)
                .unwrap()
        };
        let (hover, pressed) = (hex(state(12)), hex(state(24)));
        ResolvedPair {
            action: self.action,
            on_action: self.on_action,
            action_text: hex(text),
            hover,
            pressed,
        }
    }
}

impl ResolvedPair {
    fn css(&self) -> String {
        let Self {
            action,
            on_action,
            action_text,
            hover,
            pressed,
        } = self;
        format!(
            "--margin-action:{action};--margin-on-action:{on_action};--margin-accent:{action};--margin-accent-ink:{on_action};--margin-action-text:{action_text};--margin-primary-hover:{hover};--margin-primary-pressed:{pressed};"
        )
    }
}

fn monogram_icon(monogram: &str, light: &Pair) -> String {
    let svg = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="6" fill="{}"/><text x="16" y="21" font-family="sans-serif" font-size="13" text-anchor="middle" fill="{}">{}</text></svg>"#,
        light.action,
        light.on_action,
        escape(monogram)
    );
    format!("data:image/svg+xml;base64,{}", STANDARD.encode(svg))
}

pub(crate) fn escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

impl Brand {
    pub(crate) fn name(&self) -> &str {
        &self.name
    }

    pub(crate) fn favicon(&self) -> &str {
        self.mark.as_deref().unwrap_or(&self.monogram_icon)
    }

    pub(crate) fn head(&self) -> String {
        format!(
            r#"<meta name="scena-brand" content="{}"><link rel="stylesheet" href="/assets/instance-brand.css"><link rel="icon" href="{}">"#,
            escape(&serde_json::to_string(self).expect("serializable brand")),
            self.favicon()
        )
    }

    pub(crate) fn css(&self) -> String {
        let light = self.light.css();
        let dark = self.dark.css();
        format!(
            "@layer base{{:root{{{light}}}:root[data-theme=dark]{{{dark}}}@media(prefers-color-scheme:dark){{:root:not([data-theme]){{{dark}}}}}}}"
        )
    }

    pub(crate) fn lockup(&self) -> String {
        let symbol = match &self.mark {
            Some(mark) => {
                format!(r#"<img class="brand-symbol" src="{mark}" alt="" width="26" height="22">"#)
            }
            None => format!(
                r#"<span class="brand-symbol brand-monogram" aria-hidden="true">{}</span>"#,
                escape(&self.monogram)
            ),
        };
        format!(
            r#"<span class="brand-lockup custom-brand-lockup" role="img" aria-label="{}">{symbol}<span aria-hidden="true">{}</span></span>"#,
            escape(&self.name),
            escape(&self.name)
        )
    }
}

impl Brand {
    fn shell(&self, html: &str) -> String {
        // Append after Vite's stylesheet so the fixed brand properties win in their layer.
        let html: String = html
            .lines()
            .filter(|line| !line.trim_start().starts_with("<link rel=\"icon\""))
            .map(|line| format!("{line}\n"))
            .collect();
        html.replacen("<html lang=\"en\">", "<html lang=\"en\" data-brand>", 1)
            .replacen("</head>", &format!("{}</head>", self.head()), 1)
            .replace(
                "<title>Scena</title>",
                &format!("<title>{}</title>", escape(self.name())),
            )
            .replace(
                "<title>Presentation · Scena</title>",
                &format!("<title>Presentation · {}</title>", escape(self.name())),
            )
    }
}

pub(crate) fn shell(html: &str) -> String {
    instance().map_or_else(|| html.to_owned(), |brand| brand.shell(html))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn config() -> Value {
        json!({"version": 1, "default": {
            "name": "North Studio <&\"",
            "light": {"action": "#164778", "onAction": "#ffffff"},
            "dark": {"action": "#a4d6ff", "onAction": "#102135"}
        }})
    }

    fn from_json(value: Value) -> Result<Brand> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("brand.json");
        std::fs::write(&path, serde_json::to_vec(&value)?)?;
        load(&path).map(|brands| brands.default)
    }

    #[test]
    fn branding_validates_fields_and_escapes_identity() {
        let brand = from_json(config()).unwrap();
        assert_eq!(brand.name(), "North Studio <&\"");
        assert!(brand.head().contains("North Studio &lt;&amp;"));
        assert!(brand.lockup().contains("North Studio &lt;&amp;&quot;"));
        assert!(brand.css().contains("--margin-action:#164778"));
        assert!(brand.css().contains("--margin-action:#a4d6ff"));
        let html = brand.shell(include_str!("../web/dist/index.html"));
        assert!(html.contains("data-brand"));
        assert!(html.contains("<title>North Studio &lt;&amp;&quot;</title>"));
        assert_eq!(html.matches("rel=\"icon\"").count(), 1);
        assert!(html.contains("/assets/instance-brand.css"));
        for (field, value, error) in [
            ("version", json!(2), "version"),
            ("default/name", json!("\n"), "default.name"),
            ("default/name", json!("x".repeat(81)), "default.name"),
            ("default/light/action", json!("red"), "default.light.action"),
            (
                "default/light/action",
                json!("#ffffff"),
                "default.light.onAction",
            ),
            (
                "default/light/action",
                json!("#eeeeee"),
                "default.light.onAction",
            ),
            (
                "default/dark/action",
                json!("#ffffff;"),
                "default.dark.action",
            ),
            (
                "default/mark",
                json!("https://example.test/mark.png"),
                "default.mark",
            ),
            ("default/mark", json!("missing.png"), "default.mark"),
            ("default/css", json!("body{}"), "unknown field"),
            (
                "organizations",
                json!({"invalid": config()["default"]}),
                "organizations.invalid",
            ),
        ] {
            let mut invalid = config();
            let (parent, key) = field.rsplit_once('/').unwrap_or(("", field));
            let parent = if parent.is_empty() {
                &mut invalid
            } else {
                invalid.pointer_mut(&format!("/{parent}")).unwrap()
            };
            parent[key] = value;
            let actual = from_json(invalid).err().unwrap();
            assert!(format!("{actual:#}").contains(error), "{field}: {actual:#}");
        }
        let mut invalid = config();
        invalid["default"]["light"] = json!({"action":"#eeeeee", "onAction":"#111111"});
        assert!(format!("{:#}", from_json(invalid).err().unwrap()).contains("3:1"));
    }

    #[test]
    fn organization_entries_are_complete_validated_brands() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("brand.json");
        let org = uuid::Uuid::new_v4().to_string();
        let mut value = config();
        let mut tenant = value["default"].clone();
        tenant["name"] = json!("Cedar Studio");
        tenant["mark"] = json!("tenant.png");
        value["organizations"] = json!({(org.clone()): tenant});
        std::fs::write(dir.path().join("tenant.png"), png::test_image()).unwrap();
        std::fs::write(&path, serde_json::to_vec(&value).unwrap()).unwrap();
        let brands = load(&path).unwrap();
        let selected = brands.select(&org);
        assert_eq!(selected.name(), "Cedar Studio");
        assert!(
            selected
                .mark
                .as_deref()
                .unwrap()
                .starts_with("data:image/png;base64,")
        );
        assert_eq!(brands.select("unknown").name(), brands.default.name());
        assert!(!brands.default.head().contains("Cedar Studio"));
        assert!(!brands.default.head().contains(&org));
        let public = serde_json::to_value(selected).unwrap();
        assert_eq!(public["light"]["hover"], selected.light.hover);
        assert!(
            selected
                .css()
                .contains(&format!("--margin-primary-hover:{}", selected.light.hover))
        );

        value["organizations"][&org]["dark"]["action"] = json!("red");
        assert!(
            format!("{:#}", from_json(value.clone()).err().unwrap())
                .contains(&format!("organizations.{org}.dark.action"))
        );
        value["organizations"][&org]
            .as_object_mut()
            .unwrap()
            .remove("dark");
        assert!(format!("{:#}", from_json(value).err().unwrap()).contains("missing field `dark`"));
    }

    #[test]
    fn local_mark_is_normalized_and_config_is_bounded() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("brand.json");
        let mut value = config();
        value["default"]["mark"] = json!("mark.png");
        std::fs::write(&path, serde_json::to_vec(&value).unwrap()).unwrap();
        let mark = dir.path().join("mark.png");
        std::fs::write(&mark, png::test_image()).unwrap();
        let brand = load(&path).unwrap();
        let data = brand.default.mark.unwrap();
        let bytes = STANDARD
            .decode(data.strip_prefix("data:image/png;base64,").unwrap())
            .unwrap();
        assert!(!bytes.windows(4).any(|part| part == b"tEXt"));
        assert_eq!(png::normalize(&bytes).unwrap(), bytes);
        std::fs::write(&mark, b"<svg/>").unwrap();
        assert!(load(&path).is_err());
        std::fs::write(&mark, vec![0; MARK_LIMIT as usize + 1]).unwrap();
        assert!(load(&path).is_err());
        std::fs::write(&path, vec![0; FILE_LIMIT as usize + 1]).unwrap();
        assert!(load(&path).is_err());
    }
}
