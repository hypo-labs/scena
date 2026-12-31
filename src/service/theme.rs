//! Operator-supplied styles apply only to the instance's own documents.
use super::hosted_auth::escape;
use anyhow::{Context, Result, ensure};
use axum::{
    http::header,
    response::{IntoResponse, Response},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use std::{fmt::Write, io::Read, path::Path, sync::Arc};

const MAX_BYTES: u64 = 1024 * 1024;

#[derive(Default)]
pub(super) struct Theme {
    css: Option<String>,
    name: Option<String>,
    icon: Option<String>,
    icon_dark: Option<String>,
    logo: Option<String>,
    logo_dark: Option<String>,
}

impl Theme {
    pub(super) fn load() -> Result<Arc<Self>> {
        let Some(path) = std::env::var_os("SCENA_THEME_FILE").filter(|p| !p.is_empty()) else {
            return Ok(Arc::default());
        };
        Self::read(Path::new(&path))
            .map(Arc::new)
            .context("invalid SCENA_THEME_FILE")
    }

    fn read(path: &Path) -> Result<Self> {
        ensure!(path.is_file(), "expected a regular CSS file");
        let mut source = String::new();
        std::fs::File::open(path)?
            .take(MAX_BYTES + 1)
            .read_to_string(&mut source)?;
        ensure!(source.len() <= MAX_BYTES as usize, "theme exceeds 1 MiB");
        Self::parse(&source)
    }

    pub(super) fn parse(source: &str) -> Result<Self> {
        let mut theme = Self::default();
        let mut css = source.trim_start_matches('\u{feff}').trim_start();
        while let Some(line) = css.lines().next() {
            let Some((field, value)) = line
                .trim()
                .strip_prefix("/*")
                .and_then(|line| line.strip_suffix("*/"))
                .and_then(|line| line.split_once(':'))
            else {
                break;
            };
            let field = field.trim();
            let value = value.trim();
            let slot = match field {
                "name" => &mut theme.name,
                "icon" => &mut theme.icon,
                "icon-dark" => &mut theme.icon_dark,
                "logo" => &mut theme.logo,
                "logo-dark" => &mut theme.logo_dark,
                _ => break,
            };
            ensure!(slot.is_none(), "duplicate {field}");
            ensure!(
                !value.is_empty() && !value.contains("*/") && !value.chars().any(char::is_control),
                "invalid {field}"
            );
            if field != "name" {
                let png = value
                    .strip_prefix("data:image/png;base64,")
                    .and_then(|data| STANDARD.decode(data).ok());
                ensure!(
                    png.is_some_and(|bytes| bytes.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR")
                        && bytes.ends_with(b"IEND\xaeB\x60\x82")),
                    "expected a base64 PNG data URL for {field}"
                );
            }
            *slot = Some(value.into());
            css = css[line.len()..].trim_start();
        }
        ensure!(
            theme.icon_dark.is_none() || theme.icon.is_some(),
            "icon-dark requires icon"
        );
        ensure!(
            theme.logo_dark.is_none() || theme.logo.is_some(),
            "logo-dark requires logo"
        );
        // Public links and the embed broker already carry inline styles under their own CSP.
        ensure!(
            !css.contains('\0') && !css.to_ascii_lowercase().contains("</style"),
            "unsafe CSS for inline style"
        );
        theme.css = Some(css.into());
        Ok(theme)
    }

    pub(super) fn font_sources(&self) -> &'static str {
        if self.css.is_some() {
            "'self' data:"
        } else {
            "'self'"
        }
    }

    pub(super) fn enabled(&self) -> bool {
        self.css.is_some()
    }

    fn identity(&self) -> bool {
        self.name.is_some() || self.icon.is_some() || self.logo.is_some()
    }

    pub(super) fn name(&self) -> &str {
        self.name.as_deref().unwrap_or("Scena")
    }

    pub(super) fn lockup(&self) -> Option<String> {
        if !self.identity() {
            return None;
        }
        let name = escape(self.name());
        let Some(src) = self.logo.as_ref().or(self.icon.as_ref()) else {
            return Some(name);
        };
        let dark = if self.logo.is_some() {
            &self.logo_dark
        } else {
            &self.icon_dark
        };
        let source = dark
            .as_ref()
            .map(|url| format!(r#"<source media="(prefers-color-scheme: dark)" srcset="{url}">"#))
            .unwrap_or_default();
        let width = if self.logo.is_some() { 160 } else { 40 };
        Some(format!(
            r#"<picture>{source}<img width="{width}" src="{src}" alt="{name}"></picture>"#
        ))
    }

    pub(super) fn asset(&self, path: &str) -> Option<Response> {
        let css = self.css.as_ref()?;
        match path {
            "instance.css" => Some(
                (
                    [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
                    css.clone(),
                )
                    .into_response(),
            ),
            "scena.webmanifest" => {
                let mut manifest: serde_json::Value =
                    serde_json::from_str(include_str!("../../web/dist/assets/scena.webmanifest"))
                        .unwrap();
                manifest["name"] = self.name().into();
                manifest["short_name"] = self.name().into();
                if let Some(object) = manifest.as_object_mut() {
                    object.remove("theme_color");
                    object.remove("background_color");
                }
                if self.identity() {
                    manifest["icons"] = self
                        .icon
                        .iter()
                        .map(|url| serde_json::json!({"src":url,"type":"image/png"}))
                        .collect();
                }
                Some(
                    (
                        [(header::CONTENT_TYPE, "application/manifest+json")],
                        manifest.to_string(),
                    )
                        .into_response(),
                )
            }
            _ => None,
        }
    }

    // Only transform Vite's two static templates, before adding any dynamic content.
    pub(super) fn shell(&self, template: &str) -> String {
        if self.css.is_none() {
            return template.into();
        }
        let name = escape(self.name());
        let html = template
            .lines()
            .filter(|line| {
                !line.contains(r#"name="theme-color""#)
                    && !(self.identity()
                        && (line.contains(r#"rel="apple-touch-"#)
                            || line.contains(r#"rel="icon""#)))
            })
            .collect::<Vec<_>>()
            .join("\n")
            .replace(
                r#"name="apple-mobile-web-app-title" content="Scena""#,
                &format!(r#"name="apple-mobile-web-app-title" content="{name}""#),
            )
            .replace("Scena</title>", &format!("{name}</title>"));
        self.page(html)
    }

    pub(super) fn page(&self, html: String) -> String {
        if self.css.is_none() {
            return html;
        }
        let head = self.document_metadata();
        html.replacen("<html ", "<html data-branded ", 1).replacen(
            "</head>",
            &format!("{head}<link rel=\"stylesheet\" href=\"/assets/instance.css\"></head>"),
            1,
        )
    }

    fn document_metadata(&self) -> String {
        let mut head = self.metadata();
        if let Some(icon) = &self.icon {
            write!(
                head,
                r#"<link rel="icon" href="{icon}"><link rel="apple-touch-icon" href="{icon}">"#
            )
            .unwrap();
            if let Some(dark) = &self.icon_dark {
                write!(
                    head,
                    r#"<link rel="icon" media="(prefers-color-scheme: dark)" href="{dark}">"#
                )
                .unwrap();
            }
        }
        head
    }

    fn metadata(&self) -> String {
        let mut head = String::new();
        for (field, value) in [
            ("name", &self.name),
            ("icon", &self.icon),
            ("icon-dark", &self.icon_dark),
            ("logo", &self.logo),
            ("logo-dark", &self.logo_dark),
        ] {
            if let Some(value) = value {
                write!(
                    head,
                    r#"<meta name="scena-{field}" content="{}">"#,
                    escape(value)
                )
                .unwrap();
            }
        }
        head
    }

    pub(super) fn inline(&self, html: String, surface: &str) -> String {
        match &self.css {
            None => html,
            Some(css) => html
                .replacen(
                    "<html ",
                    &format!(r#"<html data-branded data-surface="{surface}" "#),
                    1,
                )
                .replacen(
                    "</style>",
                    &format!("</style>{}<style>{css}</style>", self.document_metadata()),
                    1,
                ),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ICON: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
    const INDEX: &str = include_str!("../../web/dist/index.html");

    #[test]
    fn defaults_and_palette_only_keep_the_product_identity() {
        assert_eq!(Theme::default().shell(INDEX), INDEX);
        let theme = Theme::parse(":root { --margin-paper: white; }").unwrap();
        let page = theme.shell(INDEX);
        assert!(page.contains("<title>Scena</title>"));
        assert!(page.contains("apple-touch-startup-image"));
        assert!(page.contains("data-branded"));
        assert!(!page.contains("theme-color"));
        assert!(theme.lockup().is_none());
    }

    #[test]
    fn invalid_files_and_metadata_fail_closed() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("instance.css");
        assert!(Theme::read(&path).is_err());
        std::fs::write(&path, [0xff]).unwrap();
        assert!(Theme::read(&path).is_err());
        std::fs::write(&path, vec![b' '; MAX_BYTES as usize + 1]).unwrap();
        assert!(Theme::read(&path).is_err());
        for source in [
            "/* name:  */",
            "/* name: A */\n/* name: B */",
            "/* icon: https://example.com/icon.png */",
            "/* logo: data:image/png;base64,QUJD */",
            "/* logo: data:image/png;base64,! */",
            &format!("/* logo-dark: {ICON} */"),
            "a{} </sTyLE ><script>",
            "a\0b",
        ] {
            assert!(Theme::parse(source).is_err(), "{source}");
        }
    }

    #[tokio::test]
    async fn identity_is_escaped_and_replaces_default_artwork() {
        let theme = Theme::parse(&format!("\u{feff}/* name: A & \"<B>\" */\r\n/* icon: {ICON} */\n/* icon-dark: {ICON} */\n/* logo: {ICON} */\n/* logo-dark: {ICON} */\nbody{{}}")).unwrap();
        let page = theme.shell(INDEX);
        assert!(page.contains("<title>A &amp; &quot;&lt;B&gt;&quot;</title>"));
        assert!(page.contains(r#"name="scena-logo-dark""#));
        assert!(page.contains(&format!(r#"rel="apple-touch-icon" href="{ICON}""#)));
        assert!(!page.contains("apple-touch-startup-image"));
        assert!(!page.contains("scena-symbol"));
        assert!(theme.lockup().unwrap().contains("<picture>"));
        let response = theme.asset("scena.webmanifest").unwrap();
        let bytes = axum::body::to_bytes(response.into_body(), MAX_BYTES as usize)
            .await
            .unwrap();
        let manifest: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(manifest["name"], "A & \"<B>\"");
        assert_eq!(manifest["icons"][0]["src"], ICON);
    }
}
