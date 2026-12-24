use anyhow::{Context, Result, bail, ensure};
use cssparser::{ParseError, Parser, ParserInput, Token};
use htmlize::unescape_attribute;
use lol_html::{HtmlRewriter, Settings, element, text};
use oxc_span::SourceType;
use std::{
    cell::Cell,
    fs::File,
    io::Read,
    path::{Path, PathBuf},
};
pub(crate) const LIMIT: usize = 5 * 1024 * 1024;

// Resolve the existing prefix even when a registered file or its directory is gone.
pub fn registration_path(input: &Path) -> Result<PathBuf> {
    let path = std::path::absolute(input)?;
    let path = if path.is_dir() {
        path.join("index.html")
    } else {
        path
    };
    canonical_with_missing(&path, 0)
}

fn canonical_with_missing(path: &Path, links: usize) -> Result<PathBuf> {
    ensure!(links <= 40, "too many symbolic links");
    for prefix in path.ancestors() {
        match prefix.canonicalize() {
            Ok(base) => {
                let suffix = path.strip_prefix(prefix)?;
                return Ok(if suffix.as_os_str().is_empty() {
                    base
                } else {
                    base.join(suffix)
                });
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                if let Ok(target) = std::fs::read_link(prefix) {
                    let mut resolved = prefix
                        .parent()
                        .context("missing symlink parent")?
                        .join(target);
                    let suffix = path.strip_prefix(prefix)?;
                    if !suffix.as_os_str().is_empty() {
                        resolved.push(suffix);
                    }
                    return canonical_with_missing(&resolved, links + 1);
                }
            }
            Err(e) => return Err(e.into()),
        }
    }
    anyhow::bail!("cannot resolve {}", path.display())
}

fn embedded(url: &str) -> bool {
    let url = url.trim();
    url.starts_with('#')
        || url
            .get(..5)
            .is_some_and(|s| s.eq_ignore_ascii_case("data:"))
}
fn supported_resource(tag: &str, attr: &str, value: &str) -> bool {
    match (tag, attr) {
        ("script" | "link", _) => false,
        ("img" | "input" | "audio" | "video" | "source" | "track", "src")
        | ("image" | "feimage", "href" | "xlink:href")
        | ("video", "poster")
        | (_, "background") => embedded(value),
        (_, "href" | "xlink:href") => value.trim().starts_with('#'),
        _ => false,
    }
}
fn html_space(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\n' | '\r' | '\x0c')
}

fn embedded_icon(rel: &str, href: &str) -> bool {
    let mut tokens = rel.split(html_space).filter(|token| !token.is_empty());
    let mut first = tokens.next();
    if first.is_some_and(|token| token.eq_ignore_ascii_case("shortcut")) {
        first = tokens.next();
    }
    if !first.is_some_and(|token| token.eq_ignore_ascii_case("icon")) || tokens.next().is_some() {
        return false;
    }

    let href = href.trim_matches(html_space);
    let href = href.split_once('#').map_or(href, |(url, _)| url);
    let Some((header, _)) = href.split_once(',') else {
        return false;
    };
    let Some((scheme, metadata)) = header.split_once(':') else {
        return false;
    };
    let media_type = metadata
        .split(';')
        .next()
        .unwrap_or_default()
        .trim_matches([' ', '\t', '\r', '\n']);
    let Some((kind, subtype)) = media_type.split_once('/') else {
        return false;
    };
    scheme.eq_ignore_ascii_case("data")
        && kind.eq_ignore_ascii_case("image")
        && !subtype.is_empty()
        && subtype
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&byte))
}

fn validate_srcset(mut input: &str) -> Result<()> {
    loop {
        input = input.trim_start_matches(|c| html_space(c) || c == ',');
        if input.is_empty() {
            return Ok(());
        }
        // A candidate URL runs to whitespace. Interior commas belong to the URL.
        let (token, rest) = input.split_at(input.find(html_space).unwrap_or(input.len()));
        let url = token.trim_end_matches(',');
        ensure!(embedded(url), "{}", dependency(url));
        input = rest;
        if token.ends_with(',') {
            continue;
        }
        // A comma ends the descriptor list unless it occurs inside parentheses.
        let mut in_parens = false;
        let end = input
            .find(|c| match c {
                '(' => {
                    in_parens = true;
                    false
                }
                ')' => {
                    in_parens = false;
                    false
                }
                ',' => !in_parens,
                _ => false,
            })
            .unwrap_or(input.len());
        input = &input[end..];
    }
}

fn dependency(url: &str) -> String {
    format!(
        "unsupported resource {:?}; embed the asset in the HTML",
        url.chars().take(180).collect::<String>()
    )
}

fn css_tokens<'i>(
    parser: &mut Parser<'i, '_>,
    depth: usize,
    image_set: bool,
) -> Result<(), ParseError<'i, String>> {
    if depth > 128 {
        return Err(parser.new_custom_error("CSS nesting limit exceeded"));
    }
    while let Ok(token) = parser.next().cloned() {
        match token {
            Token::QuotedString(url) if image_set && !embedded(&url) => {
                return Err(parser.new_custom_error(dependency(&url)));
            }
            Token::UnquotedUrl(url) if !embedded(&url) => {
                return Err(parser.new_custom_error(dependency(&url)));
            }
            Token::AtKeyword(name) if name.eq_ignore_ascii_case("import") => {
                let url = parser
                    .expect_url_or_string()
                    .map(|url| url.to_string())
                    .unwrap_or_else(|_| "@import".into());
                return Err(parser.new_custom_error(dependency(&url)));
            }
            Token::Function(name) if name.eq_ignore_ascii_case("url") => {
                parser.parse_nested_block(|inner| {
                    let url = inner.expect_string_cloned()?;
                    if embedded(&url) {
                        Ok(())
                    } else {
                        Err(inner.new_custom_error(dependency(&url)))
                    }
                })?;
            }
            Token::Function(name)
                if name.eq_ignore_ascii_case("image-set")
                    || name.eq_ignore_ascii_case("-webkit-image-set") =>
            {
                parser.parse_nested_block(|inner| css_tokens(inner, depth + 1, true))?
            }
            Token::Function(_)
            | Token::ParenthesisBlock
            | Token::CurlyBracketBlock
            | Token::SquareBracketBlock => {
                parser.parse_nested_block(|inner| css_tokens(inner, depth + 1, false))?
            }
            _ => (),
        }
    }
    Ok(())
}
fn css(value: &str) -> Result<()> {
    let mut input = ParserInput::new(value);
    css_tokens(&mut Parser::new(&mut input), 0, false)
        .map_err(|e| anyhow::anyhow!("unsupported CSS: {:?}", e.kind))
}

fn script_type(value: &str) -> Option<SourceType> {
    let kind = value.trim().to_ascii_lowercase();
    match kind.as_str() {
        "module" => Some(SourceType::mjs()),
        ""
        | "application/ecmascript"
        | "application/javascript"
        | "application/x-ecmascript"
        | "application/x-javascript"
        | "text/ecmascript"
        | "text/javascript"
        | "text/javascript1.0"
        | "text/javascript1.1"
        | "text/javascript1.2"
        | "text/javascript1.3"
        | "text/javascript1.4"
        | "text/javascript1.5"
        | "text/jscript"
        | "text/livescript"
        | "text/x-ecmascript"
        | "text/x-javascript" => Some(SourceType::script()),
        _ => None,
    }
}

fn validate_script(source: &str, kind: SourceType) -> Result<()> {
    let arena = oxc_allocator::Allocator::default();
    let parsed = oxc_parser::Parser::new(&arena, source, kind).parse();
    let record = parsed.module_record;
    if let Some(specifier) = record.requested_modules.keys().next() {
        bail!("{}", dependency(specifier));
    }
    if let Some(import) = record.dynamic_imports.first() {
        bail!("{}", dependency(import.module_request.source_text(source)));
    }
    if let Some(error) = parsed.diagnostics.first() {
        bail!("invalid inline script: {error}");
    }
    Ok(())
}

pub struct Document {
    pub source: PathBuf,
    pub html: String,
    pub bridge_offset: usize,
    pub connect_origins: Vec<String>,
}

// Check the retained HTML itself so this also works for previously saved revisions.
pub fn has_declarative_shadow(html: &str) -> bool {
    let mut found = false;
    let settings = Settings::default().append_element_content_handler(element!(
        "template[shadowrootmode]",
        |el| {
            let mode = unescape_attribute(el.get_attribute("shadowrootmode").unwrap_or_default());
            found |= mode.eq_ignore_ascii_case("open") || mode.eq_ignore_ascii_case("closed");
            Ok(())
        }
    ));
    let mut parser = HtmlRewriter::new(settings, |_: &[u8]| {});
    if parser.write(html.as_bytes()).is_err() || parser.end().is_err() {
        return true;
    }
    found
}

pub fn load(path: &Path) -> Result<Document> {
    // The caller resolves aliases at registration. Every subsequent read must
    // still refer to that canonical file, including when an ancestor changes.
    #[cfg(target_os = "linux")]
    use std::os::fd::AsRawFd;
    // A concurrent replacement can leave a FIFO at this path. Validate the
    // descriptor without waiting for another process to open the FIFO.
    use std::os::unix::fs::OpenOptionsExt;
    let file = File::options()
        .read(true)
        .custom_flags(rustix::fs::OFlags::NONBLOCK.bits() as i32)
        .open(path)
        .with_context(|| format!("opening {}", path.display()))?;
    #[cfg(target_os = "linux")]
    let source = std::fs::read_link(format!("/proc/self/fd/{}", file.as_raw_fd()))?;
    #[cfg(target_os = "macos")]
    let source = {
        use std::os::unix::ffi::OsStringExt;
        PathBuf::from(std::ffi::OsString::from_vec(
            rustix::fs::getpath(&file)?.into_bytes(),
        ))
    };
    if source != path || !file.metadata()?.is_file() {
        return Err(std::io::Error::other("registered source is no longer at this path").into());
    }
    let mut bytes = Vec::new();
    file.take((LIMIT + 1) as u64).read_to_end(&mut bytes)?;
    validate_html(bytes, source)
}

pub fn validate_html(bytes: Vec<u8>, source: PathBuf) -> Result<Document> {
    ensure!(bytes.len() <= LIMIT, "HTML exceeds the 5 MiB limit");
    let html = String::from_utf8(bytes).context("expected UTF-8 HTML")?;
    let mut bridge_offset = html.len();
    let mut saw_element = false;
    let mut style = String::new();
    let mut script = String::new();
    let kind = Cell::new(None);
    let settings = Settings::default()
        .append_element_content_handler(element!("*", |el| {
            saw_element = true;
            let tag = el.tag_name();
            // Observe startup requests before author scripts run. Insert outside
            // templates so an inert script cannot make the bridge inert too.
            if matches!(tag.as_str(), "script" | "template") {
                bridge_offset = bridge_offset.min(el.source_location().bytes().start);
            }
            if tag == "script" {
                let value = el.get_attribute("type").unwrap_or_default();
                kind.set(script_type(&unescape_attribute(value)));
            }
            if matches!(
                tag.as_str(),
                "base" | "iframe" | "frame" | "object" | "embed"
            ) || tag == "meta"
                && el
                    .get_attribute("http-equiv")
                    .is_some_and(|v| unescape_attribute(v).eq_ignore_ascii_case("refresh"))
            {
                return Err(format!("unsupported <{tag}>; use inline HTML instead").into());
            }
            for attr in el.attributes() {
                let name = attr.name();
                let value = unescape_attribute(attr.value());
                match name.as_str() {
                    "href"
                        if tag == "link"
                            && el.namespace_uri() == "http://www.w3.org/1999/xhtml"
                            && el.get_attribute("rel").is_some_and(|rel| {
                                embedded_icon(&unescape_attribute(rel), &value)
                            }) => {}
                    "src" | "href" | "xlink:href" | "poster" | "background" | "action"
                    | "formaction"
                        if !supported_resource(&tag, &name, &value) =>
                    {
                        return Err(dependency(&value).into());
                    }
                    "srcset" | "imagesrcset" => validate_srcset(&value)?,
                    "ping" | "manifest" if !value.trim().is_empty() => {
                        return Err(dependency(&value).into());
                    }
                    "style" => css(&value)?,
                    "fill" | "stroke" | "filter" | "clip-path" | "mask" | "cursor" | "marker"
                    | "marker-start" | "marker-mid" | "marker-end" | "color-profile"
                        if el.namespace_uri() == "http://www.w3.org/2000/svg" =>
                    {
                        css(&value)?;
                    }
                    _ => (),
                }
            }
            Ok(())
        }))
        .append_element_content_handler(text!("style", |chunk| {
            style.push_str(chunk.as_str());
            if chunk.last_in_text_node() {
                css(&style)?;
                style.clear();
            }
            Ok(())
        }))
        .append_element_content_handler(text!("script", |chunk| {
            if let Some(kind) = kind.get() {
                script.push_str(chunk.as_str());
                if chunk.last_in_text_node() {
                    validate_script(&script, kind)?;
                    script.clear();
                }
            }
            Ok(())
        }));
    let mut rewriter = HtmlRewriter::new(settings, |_: &[u8]| {});
    rewriter.write(html.as_bytes())?;
    rewriter.end()?;
    if !saw_element {
        bail!("expected an HTML document with at least one element");
    }
    let connect_origins = crate::connect::declarations(&html)?;
    Ok(Document {
        source,
        html,
        bridge_offset,
        connect_origins,
    })
}

pub fn extract_title(html: &str) -> Option<String> {
    let mut title = String::new();
    let mut done = false;
    let settings = Settings::default().append_element_content_handler(text!("title", |chunk| {
        if !done {
            title.push_str(chunk.as_str());
            if chunk.last_in_text_node() {
                done = true;
            }
        }
        Ok(())
    }));
    let mut rewriter = HtmlRewriter::new(settings, |_: &[u8]| {});
    if rewriter.write(html.as_bytes()).is_err() || rewriter.end().is_err() {
        return None;
    }
    let normalized = title.split_whitespace().collect::<Vec<_>>().join(" ");
    if normalized.is_empty() {
        None
    } else {
        Some(normalized.chars().take(160).collect())
    }
}

#[cfg(test)]
mod tests;
