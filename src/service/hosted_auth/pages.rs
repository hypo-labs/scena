use super::{super::theme::Theme, escape};
use axum::{
    http::header,
    response::{Html, IntoResponse, Response},
};
use std::fmt::Write;

const LIGHT_LOGO: &str = include_str!("../../../web/src/assets/scena-lockup-light.svg");
const DARK_LOGO: &str = include_str!("../../../web/src/assets/scena-lockup-dark.svg");
const ARROW: &str = r#"<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14m-7-7 7 7-7 7"/></svg>"#;

pub(super) fn page(
    theme: &Theme,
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
    render(theme, &stylesheet, heading, emphasis, description, content)
}

fn render(
    theme: &Theme,
    stylesheet: &str,
    heading: &str,
    emphasis: &str,
    description: &str,
    content: &str,
) -> Html<String> {
    // Both signatures are inline, so their gradients and clip paths share one ID space.
    let dark_logo = DARK_LOGO
        .replace("id=\"", "id=\"dark-")
        .replace("url(#", "url(#dark-");
    let name = escape(theme.name());
    let emphasis = emphasis.replace("Scena", &name);
    let description = description.replace("Scena", &name);
    let lockup = theme.lockup().unwrap_or_else(|| format!(r#"<span class="access-logo-light" aria-hidden="true">{LIGHT_LOGO}</span><span class="access-logo-dark" aria-hidden="true">{dark_logo}</span>"#));
    Html(theme.page(format!(
        r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">
<title>{heading} {emphasis} · {name}</title>
{stylesheet}
</head>
<body>
<div class="access-gate-scroll">
<main class="access-gate">
<section class="access-gate-content" aria-labelledby="access-heading">
<span class="brand-lockup" role="img" aria-label="{name}">{lockup}</span>
<h1 id="access-heading">{heading} <em>{emphasis}</em></h1>
<p class="access-gate-description">{description}</p>
{content}
</section>
</main>
</div>
</body>
</html>"#
    )))
}

fn action_style(primary: bool) -> (&'static str, &'static str) {
    if primary {
        ("review-button-primary", ARROW)
    } else {
        ("access-button-outline", "")
    }
}

pub(super) fn action_link(href: &str, label: &str, primary: bool) -> String {
    let (variant, arrow) = action_style(primary);
    format!(
        r#"<a class="access-button review-button {variant}" href="{}">{}{arrow}</a>"#,
        escape(href),
        escape(label),
    )
}

pub(super) fn provider_button(id: &str, label: &str, primary: bool) -> String {
    let (variant, arrow) = action_style(primary);
    format!(
        r#"<button class="access-button review-button {variant}" type="submit" name="provider" value="{}">Continue with {}{arrow}</button>"#,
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
    css.push_str(include_str!("../../../web/src/palette.css"));
    css.push_str(include_str!("../../../web/src/access/gate.css"));
    css.push_str("</style>");
    (
        [
            (header::CACHE_CONTROL, "no-store"),
            (header::REFERRER_POLICY, "no-referrer"),
            (header::CONTENT_SECURITY_POLICY, "default-src 'none'; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"),
        ],
        render(&Theme::default(), &css, "Return to your", "terminal", "Finish signing in there. You can close this tab.", ""),
    ).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn login_links_and_provider_forms_use_the_same_controls() {
        for primary in [false, true] {
            let link = action_link("/login", "Sign in", primary);
            let button = provider_button("example", "Example", primary);
            for action in [link, button] {
                let variant = if primary {
                    "review-button-primary"
                } else {
                    "access-button-outline"
                };
                assert!(
                    action.contains(&format!(r#"class="access-button review-button {variant}""#))
                );
                assert_eq!(action.contains(ARROW), primary);
            }
        }
    }

    #[test]
    fn branded_login_escapes_the_name_and_preserves_provider_labels() {
        let theme = Theme::parse("/* name: A & <B> */").unwrap();
        let Html(html) = page(
            &theme,
            "Sign in to",
            "Scena CLI",
            "Ask your Scena administrator.",
            &provider_button("scena", "Scena ID", true),
        );
        assert!(
            html.contains("<title>Sign in to A &amp; &lt;B&gt; CLI · A &amp; &lt;B&gt;</title>")
        );
        assert!(html.contains("Ask your A &amp; &lt;B&gt; administrator."));
        assert!(html.contains("Continue with Scena ID"));
        assert!(!html.contains("access-logo-light"));
        assert!(html.contains("/assets/instance.css"));
    }

    #[test]
    fn each_inline_signature_resolves_its_own_folds_and_outline() {
        let Html(page) = render(&Theme::default(), "", "Sign in to", "Scena", "", "");
        assert!(!page.contains("access-ribbon"));
        assert_eq!(page.matches("<svg ").count(), 2);
        for svg in page.split("<svg ").skip(1) {
            let svg = svg.split_once("</svg>").unwrap().0;
            for reference in svg.split("url(#").skip(1) {
                let id = reference.split_once(')').unwrap().0;
                let definition = format!("id=\"{id}\"");
                assert!(svg.contains(&definition));
                assert_eq!(page.matches(&definition).count(), 1);
            }
        }
    }
}
