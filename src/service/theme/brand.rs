//! Resolve only manifest entries at startup. Requests never open files.
use super::{MAX_BYTES, Theme};
use anyhow::{Context, Result, ensure};
use axum::{
    body::Bytes,
    http::header,
    response::{IntoResponse, Response},
};
use rustix::fs::{Mode, OFlags, open};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{Cursor, Read},
    path::Path,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Manifest {
    css: Option<String>,
    name: String,
    icon: Option<String>,
    icon_dark: Option<String>,
    logo: Option<String>,
    logo_dark: Option<String>,
}

pub(super) struct Asset {
    pub(super) path: String,
    mime: &'static str,
    bytes: Bytes,
}

impl Asset {
    pub(super) fn inline_icon(&self) -> Option<String> {
        use base64::Engine;
        (self.mime == "image/png").then(|| {
            format!(
                "data:image/png;base64,{}",
                base64::engine::general_purpose::STANDARD.encode(&self.bytes)
            )
        })
    }
    pub(super) fn response(&self) -> Response {
        (
            [
                (header::CONTENT_TYPE, self.mime),
                (
                    header::CONTENT_SECURITY_POLICY,
                    "default-src 'none'; sandbox; frame-ancestors 'none'; base-uri 'none'",
                ),
                (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            ],
            self.bytes.clone(),
        )
            .into_response()
    }
}

fn read(path: &Path, limit: u64) -> Result<Vec<u8>> {
    let fd = open(
        path,
        OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC,
        Mode::empty(),
    )?;
    let file = File::from(fd);
    ensure!(file.metadata()?.is_file(), "expected a regular file");
    let mut data = Vec::new();
    file.take(limit + 1).read_to_end(&mut data)?;
    ensure!(
        data.len() as u64 <= limit,
        "theme file exceeds {limit} bytes"
    );
    Ok(data)
}

fn png(data: &[u8], icon: bool) -> Result<()> {
    let mut decoder = png::Decoder::new(Cursor::new(data));
    decoder.set_limits(png::Limits {
        bytes: 32 * 1024 * 1024,
    });
    let mut reader = decoder.read_info()?;
    let info = reader.info();
    ensure!(
        info.width <= 4096 && info.height <= 4096 && info.animation_control.is_none(),
        "expected a static PNG up to 4096 pixels per side"
    );
    ensure!(!icon || info.width == info.height, "icons must be square");
    let len = reader.output_buffer_size().context("invalid PNG size")?;
    ensure!(len <= 32 * 1024 * 1024, "PNG exceeds decoded size limit");
    reader.next_frame(&mut vec![0; len])?;
    reader.finish()?;
    Ok(())
}

// Static vector artwork only. Never insert SVG markup into the host document.
fn svg(data: &[u8]) -> Result<()> {
    let text = std::str::from_utf8(data)?;
    let doc = roxmltree::Document::parse_with_options(
        text,
        roxmltree::ParsingOptions {
            nodes_limit: 20000,
            ..Default::default()
        },
    )?;
    const NS: &str = "http://www.w3.org/2000/svg";
    ensure!(
        doc.root_element().has_tag_name((NS, "svg")),
        "expected SVG root"
    );
    for node in doc.descendants() {
        ensure!(
            !node.is_pi(),
            "SVG processing instructions are not supported"
        );
        if !node.is_element() {
            continue;
        }
        let tag = node.tag_name();
        ensure!(
            tag.namespace() == Some(NS)
                && matches!(
                    tag.name(),
                    "svg"
                        | "g"
                        | "defs"
                        | "title"
                        | "desc"
                        | "path"
                        | "circle"
                        | "ellipse"
                        | "rect"
                        | "line"
                        | "polyline"
                        | "polygon"
                        | "linearGradient"
                        | "radialGradient"
                        | "stop"
                        | "clipPath"
                        | "mask"
                        | "text"
                        | "tspan"
                ),
            "unsupported SVG element {}",
            tag.name()
        );
        for a in node.attributes() {
            let name = a.name().to_ascii_lowercase();
            ensure!(
                !name.starts_with("on")
                    && !matches!(name.as_str(), "href" | "src" | "style" | "base"),
                "unsupported SVG attribute {name}"
            );
            let value = a.value().trim().to_ascii_lowercase();
            if value.contains("url(") || value.contains('\\') || value.contains("/*") {
                ensure!(
                    value
                        .strip_prefix("url(#")
                        .and_then(|s| s.strip_suffix(')'))
                        .is_some_and(|id| !id.is_empty()
                            && id
                                .bytes()
                                .all(|c| c.is_ascii_alphanumeric() || b"_-.".contains(&c))),
                    "only local SVG paint references are supported"
                );
            }
        }
    }
    Ok(())
}

fn sibling(dir: &Path, file: &str) -> Result<Vec<u8>> {
    ensure!(
        Path::new(file).file_name() == Some(file.as_ref()) && !file.contains(['\\', ':']),
        "expected a filename beside the theme manifest"
    );
    read(&dir.join(file), MAX_BYTES).with_context(|| format!("reading theme file {file}"))
}

impl Theme {
    pub(super) fn from_manifest(path: &Path) -> Result<Self> {
        let manifest: Manifest = serde_json::from_slice(&read(path, 16384)?)?;
        ensure!(
            !manifest.name.trim().is_empty() && !manifest.name.chars().any(char::is_control),
            "invalid theme name"
        );
        ensure!(
            manifest.icon.is_some() || manifest.icon_dark.is_none(),
            "iconDark requires icon"
        );
        ensure!(
            manifest.logo.is_some() || manifest.logo_dark.is_none(),
            "logoDark requires logo"
        );
        let dir = path.parent().context("missing theme directory")?;
        let mut theme = Self::default();
        if let Some(file) = manifest.css {
            ensure!(file.ends_with(".css"), "expected a .css filename");
            let bytes = sibling(dir, &file)?;
            theme = Self::parse(std::str::from_utf8(&bytes)?)?;
            ensure!(
                !theme.identity(),
                "duplicate identity in {file}: move name and images to the JSON manifest and remove the CSS metadata header"
            );
        }
        theme.name = Some(manifest.name.trim().into());
        theme.icon = theme.image(dir, manifest.icon, true)?;
        theme.icon_dark = theme.image(dir, manifest.icon_dark, true)?;
        theme.logo = theme.image(dir, manifest.logo, false)?;
        theme.logo_dark = theme.image(dir, manifest.logo_dark, false)?;
        Ok(theme)
    }

    fn image(&mut self, dir: &Path, file: Option<String>, icon: bool) -> Result<Option<String>> {
        let Some(file) = file else { return Ok(None) };
        let bytes = sibling(dir, &file)?;
        let (ext, mime) = if file.ends_with(".png") {
            png(&bytes, icon).with_context(|| format!("invalid PNG {file}"))?;
            ("png", "image/png")
        } else {
            ensure!(
                !icon && file.ends_with(".svg"),
                "expected .png icon or .png/.svg logo"
            );
            svg(&bytes).with_context(|| format!("invalid SVG {file}"))?;
            ("svg", "image/svg+xml")
        };
        let path = format!("brand-{:x}.{ext}", Sha256::digest(&bytes));
        let url = format!("/assets/{path}");
        self.assets.push(Asset {
            path,
            mime,
            bytes: bytes.into(),
        });
        Ok(Some(url))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::symlink};
    const PNG: &[u8] = include_bytes!("../../../deploy/theme/orbit/icon.png");
    const SVG: &[u8] = include_bytes!("../../../deploy/theme/orbit/orbit.svg");

    #[test]
    fn identity_without_css_serves_only_named_images_and_keeps_preview_isolated() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let path = dir.join("theme.json");
        fs::write(dir.join("symbol.png"), PNG).unwrap();
        fs::write(dir.join("brand.svg"), SVG).unwrap();
        fs::write(
            &path,
            r#"{"name":"A & B","icon":"symbol.png","logo":"brand.svg","logoDark":"symbol.png"}"#,
        )
        .unwrap();
        let theme = Theme::read(&path).unwrap();
        let shell = theme.shell("<html lang=en><head><title>Scena</title></head>");
        assert!(shell.contains("A &amp; B"));
        assert!(shell.contains("/assets/brand-"));
        assert!(!shell.contains("instance.css"));
        assert!(theme.asset("instance.css").is_none());
        assert!(theme.asset("scena.webmanifest").is_some());
        assert!(theme.asset("theme.json").is_none());
        assert!(theme.asset("brand.svg").is_none());
        let html = "<html lang=en><style></style>".to_owned();
        for surface in ["public", "embed"] {
            assert_eq!(theme.inline(html.clone(), surface), html);
        }
        assert!(
            theme
                .slides("<html lang=en><head></head>")
                .contains("data:image/png;base64,")
        );
        let logo = theme
            .logo
            .as_deref()
            .unwrap()
            .strip_prefix("/assets/")
            .unwrap();
        fs::write(dir.join("brand.svg"), [SVG, b"\n"].concat()).unwrap();
        fs::write(
            &path,
            r#"{"name":"A & B","icon":"symbol.png","logo":"brand.svg","css":"theme.css"}"#,
        )
        .unwrap();
        fs::write(dir.join("theme.css"), "/* name: Old */\nbody{}").unwrap();
        let error = Theme::read(&path).err().unwrap().to_string();
        assert!(error.contains("remove the CSS metadata header"));
        fs::write(dir.join("theme.css"), "body{}").unwrap();
        let changed = Theme::read(&path).unwrap();
        assert!(
            changed
                .inline(html.clone(), "public")
                .contains(r#"rel="icon" href="/assets/brand-"#)
        );
        let embed = changed.inline(html, "embed");
        assert!(embed.contains(r#"rel="icon" href="data:image/png;base64,"#));
        assert!(!embed.contains("/assets/brand-"));
        assert_ne!(changed.logo, theme.logo);
        assert!(changed.asset(logo).is_none());
        assert_eq!(changed.name(), "A & B");
        assert!(changed.asset("instance.css").is_some());
        assert_eq!(
            theme.asset(logo).unwrap().headers()[header::CONTENT_TYPE],
            "image/svg+xml"
        );
    }

    #[test]
    fn rejects_undeclared_paths_and_invalid_files() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let path = dir.join("theme.json");
        fs::write(dir.join("good.png"), PNG).unwrap();
        fs::write(dir.join("bad.png"), b"not a PNG").unwrap();
        fs::write(dir.join("bad.svg"), PNG).unwrap();
        fs::write(dir.join("avatar.svg"), SVG).unwrap();
        symlink("good.png", dir.join("link.png")).unwrap();
        fs::write(dir.join("unsafe.css"), "</style>").unwrap();
        fs::write(dir.join("big.css"), vec![b' '; MAX_BYTES as usize + 1]).unwrap();
        symlink("good.png", dir.join("link.css")).unwrap();
        for json in [
            r#"{"name":"Test","css":"unsafe.css"}"#,
            r#"{"name":"Test","css":"big.css"}"#,
            r#"{"name":"Test","css":"missing.css"}"#,
            r#"{"name":"Test","css":"link.css"}"#,
            r#"{"name":"Test","css":"../theme.css"}"#,
            r#"{"name":"Test","css":"https://example.org/style.css"}"#,
            r#"{"name":"Test","css":"good.png"}"#,
            r#"{"name":"Test","logoDark":"good.png"}"#,
            r#"{"name":" "}"#,
            r#"{"name":"Test","other":true}"#,
            r#"{"name":"Test","iconDark":"good.png"}"#,
            r#"{"name":"Test","icon":"avatar.svg"}"#,
            r#"{"name":"Test","logo":"bad.svg"}"#,
            r#"{"name":"Test","icon":"bad.png"}"#,
            r#"{"name":"Test","logo":"./good.png"}"#,
            r#"{"name":"Test","logo":"link.png"}"#,
            r#"{"name":"Test","logo":"/good.png"}"#,
            r#"{"name":"Test","logo":"../good.png"}"#,
        ] {
            fs::write(&path, json).unwrap();
            assert!(Theme::read(&path).is_err(), "{json}");
        }
    }

    #[test]
    fn logos_are_static_svg_documents() {
        assert!(svg(SVG).is_ok());
        assert!(svg(br#"<svg xmlns="http://www.w3.org/2000/svg"><path id="curl" fill="burlywood"/></svg>"#).is_ok());
        for content in [
            "<script/>",
            "<path onclick='x'/>",
            "<image href='a'/>",
            "<foreignObject/>",
            "<style/>",
            "<path fill='url(external)'/>",
            "<?xml-stylesheet href='x'?>",
        ] {
            assert!(
                svg(format!("<svg xmlns='http://www.w3.org/2000/svg'>{content}</svg>").as_bytes())
                    .is_err()
            );
        }
    }
}
