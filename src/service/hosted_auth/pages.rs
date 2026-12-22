use super::escape;
use axum::{
    http::header,
    response::{Html, IntoResponse, Response},
};
use std::fmt::Write;

const LEFT_RIBBON: &str = include_str!("../../../web/src/access/gate-ribbon-left.svg");
const RIGHT_RIBBON: &str = include_str!("../../../web/src/access/gate-ribbon-right.svg");
const LIGHT_LOGO: &str = include_str!("../../../web/src/assets/scena-lockup-light.svg");
const DARK_LOGO: &str = include_str!("../../../web/src/assets/scena-lockup-dark.svg");
const ARROW: &str = r#"<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14m-7-7 7 7-7 7"/></svg>"#;

pub(super) fn page(
    heading: &str,
    emphasis: &str,
    description: &str,
    content: &str,
) -> Html<String> {
    let stylesheet = include_str!("../../../web/dist/index.html")
        .lines()
        .filter(|line| line.trim_start().starts_with("<link rel=\"stylesheet\""))
        .collect::<Vec<_>>()
        .join("\n");
    render(
        &stylesheet,
        heading,
        emphasis,
        description,
        content,
        crate::brand::instance(),
    )
}

fn render(
    stylesheet: &str,
    heading: &str,
    emphasis: &str,
    description: &str,
    content: &str,
    brand: Option<&crate::brand::Brand>,
) -> Html<String> {
    // The light and dark masters share a gradient ID.
    let dark_logo = DARK_LOGO.replace("dobra", "scena-dark-fold");
    let name = brand.map_or("Scena", |brand| brand.name());
    let name = escape(name);
    let heading = escape(heading);
    let emphasis = escape(emphasis);
    let description = escape(description);
    let brand_attribute = if brand.is_some() { " data-brand" } else { "" };
    let brand_head = brand.map(|brand| brand.head()).unwrap_or_default();
    let brand_lockup = brand.map(|brand| brand.lockup()).unwrap_or_else(|| format!(r#"<span class="brand-lockup" role="img" aria-label="Scena"><span class="access-logo-light" aria-hidden="true">{LIGHT_LOGO}</span><span class="access-logo-dark" aria-hidden="true">{dark_logo}</span></span>"#));
    Html(format!(
        r#"<!doctype html>
<html lang="en"{brand_attribute}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">
<title>{heading} {emphasis} · {name}</title>
{stylesheet}
{brand_head}
</head>
<body>
<div class="access-gate-scroll">
<main class="access-gate">
<div class="access-ribbons" aria-hidden="true">{LEFT_RIBBON}{RIGHT_RIBBON}</div>
<section class="access-gate-content" aria-labelledby="access-heading">
{brand_lockup}
<h1 id="access-heading">{heading} <em>{emphasis}</em></h1>
<p class="access-gate-description">{description}</p>
{content}
</section>
</main>
</div>
</body>
</html>"#
    ))
}

pub(super) fn action_link(href: &str, label: &str, primary: bool) -> String {
    let (variant, arrow) = if primary {
        ("primary", ARROW)
    } else {
        ("outline", "")
    };
    format!(
        r#"<a class="access-button access-button-{variant}" href="{}">{}{arrow}</a>"#,
        escape(href),
        escape(label),
    )
}

pub(super) fn submit_button(label: &str) -> String {
    format!(
        r#"<button class="access-button access-button-primary" type="submit">{}{ARROW}</button>"#,
        escape(label),
    )
}

pub(super) fn provider_button(id: &str, label: &str, primary: bool) -> String {
    let (variant, arrow) = if primary {
        ("primary", ARROW)
    } else {
        ("outline", "")
    };
    format!(
        r#"<button class="access-button access-button-{variant}" type="submit" name="provider" value="{}">Continue with {}{arrow}</button>"#,
        escape(id),
        escape(label),
    )
}

pub(crate) fn terminal_page() -> Response {
    // The loopback listener closes after the handoff. The document has no external assets.
    let mut css = String::from("<style>*{box-sizing:border-box}body{margin:0}");
    for (family, style, weight, bytes) in [
        (
            "Instrument Sans",
            "normal",
            "400 700",
            include_bytes!("../../../web/src/assets/instrument-sans.woff2").as_slice(),
        ),
        (
            "Fraunces",
            "normal",
            "100 900",
            include_bytes!("../../../web/src/assets/fraunces.woff2").as_slice(),
        ),
        (
            "Fraunces",
            "italic",
            "100 900",
            include_bytes!("../../../web/src/assets/fraunces-italic.woff2").as_slice(),
        ),
    ] {
        let font: String = url::form_urlencoded::byte_serialize(bytes)
            .map(|part| if part == "+" { "%20" } else { part })
            .collect();
        write!(css, "@font-face{{font-family:'{family}';font-style:{style};font-weight:{weight};src:url('data:font/woff2,{font}') format('woff2');font-display:swap}}").unwrap();
    }
    css.push_str(include_str!("../../../web/src/access/gate.css"));
    css.push_str("</style>");
    (
        [
            (header::CACHE_CONTROL, "no-store"),
            (header::REFERRER_POLICY, "no-referrer"),
            (header::CONTENT_SECURITY_POLICY, "default-src 'none'; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"),
        ],
        render(&css, "Return to your", "terminal", "Finish signing in there. You can close this tab.", "", None),
    ).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn instance_brand_preserves_provider_labels_and_escapes_server_rendered_gate() {
        let file = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(file.path(), r##"{"version":1,"default":{"name":"North <&> Studio","light":{"action":"#164778","onAction":"#ffffff"},"dark":{"action":"#a4d6ff","onAction":"#102135"}}}"##).unwrap();
        let brand = crate::brand::load(file.path()).unwrap();
        let provider = provider_button("fixture", "Example & identity", true);
        let Html(html) = render(
            "",
            "Sign in",
            "to continue",
            "Choose an account.",
            &provider,
            Some(&brand.default),
        );
        assert!(html.contains("data-brand"));
        assert!(html.contains("North &lt;&amp;&gt; Studio"));
        assert!(html.contains("Continue with Example &amp; identity"));
        assert!(html.contains("/assets/instance-brand.css"));
        assert!(!html.contains("<script"));
        assert!(!html.contains("North <&> Studio"));
        let Html(default) = render(
            "",
            "Sign in",
            "to continue",
            "Choose an account.",
            &provider,
            None,
        );
        assert!(default.contains("aria-label=\"Scena\""));
        assert!(!default.contains("instance-brand.css"));
    }
}
