use axum::{
    extract::Query,
    http::{StatusCode, header},
    response::{Html, IntoResponse, Response},
};
use serde::Deserialize;

#[derive(Deserialize)]
pub(super) struct EmbedQuery {
    url: String,
}

fn escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn allowed(url: &url::Url) -> bool {
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
    {
        return false;
    }
    let path = url.path();
    match url.host_str() {
        Some("www.youtube-nocookie.com") => path.starts_with("/embed/"),
        Some("player.vimeo.com") => path.starts_with("/video/"),
        Some("drive.google.com") => path.starts_with("/file/d/") && path.ends_with("/preview"),
        Some("docs.google.com") => {
            ["/document/d/", "/spreadsheets/d/", "/presentation/d/"]
                .iter()
                .any(|prefix| path.starts_with(prefix))
                && path.ends_with("/preview")
        }
        Some("www.figma.com") => path == "/embed",
        Some("www.instagram.com") => path.ends_with("/embed/"),
        Some("platform.twitter.com") => path == "/embed/Tweet.html",
        _ => false,
    }
}

// Reviews stay offline. The shell's frame-src still limits their own
// navigations to Scena. This separate document never loads an external
// provider until the user clicks its link; the original preview's scripts
// cannot survive a navigation into this script-free document.
pub(super) async fn page(Query(query): Query<EmbedQuery>) -> Response {
    let Ok(url) = url::Url::parse(&query.url) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    if query.url.len() > 4096 || !allowed(&url) {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let origin = url.origin().ascii_serialization();
    let name = escape(url.host_str().unwrap_or("Web embed"));
    let target = escape(url.as_str());
    let policy = format!(
        "default-src 'none'; style-src 'unsafe-inline'; frame-src {origin}; base-uri 'none'; form-action 'none'"
    );
    let html = format!(
        r#"<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>External content</title><style>html,body{{width:100%;height:100%;margin:0}}body{{display:flex;flex-direction:column;background:#faf9f6;color:#382820;font:14px system-ui,sans-serif}}header{{padding:8px;display:flex;align-items:center;gap:10px;justify-content:center}}a{{background:#593628;color:#fffaf4;text-decoration:none;padding:9px 14px;border-radius:9px;font-weight:600}}iframe{{flex:1;width:100%;min-height:0;border:0}}</style><header><a href="{target}" target="external" referrerpolicy="no-referrer">Load {name}</a><span>External content</span></header><iframe name="external" title="{name}" sandbox="allow-scripts allow-same-origin allow-presentation" allow="fullscreen; encrypted-media; picture-in-picture" referrerpolicy="no-referrer" allowfullscreen></iframe></html>"#
    );
    (
        [
            (header::CONTENT_SECURITY_POLICY, policy),
            (header::CACHE_CONTROL, "no-store".to_owned()),
            (header::REFERRER_POLICY, "no-referrer".to_owned()),
        ],
        Html(html),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_only_known_embed_endpoints() {
        assert!(allowed(
            &url::Url::parse("https://www.youtube-nocookie.com/embed/abc").unwrap()
        ));
        for value in [
            "https://evil.example/embed/abc",
            "https://www.youtube-nocookie.com.evil.example/embed/abc",
            "https://user@www.youtube-nocookie.com/embed/abc",
            "http://www.youtube-nocookie.com/embed/abc",
            "https://www.youtube-nocookie.com/watch?v=abc",
        ] {
            assert!(!allowed(&url::Url::parse(value).unwrap()), "{value}");
        }
    }
}
