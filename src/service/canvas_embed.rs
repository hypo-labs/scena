use axum::{
    extract::Query,
    http::{StatusCode, header},
    response::{Html, IntoResponse, Response},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Deserialize;
use std::collections::BTreeMap;
use url::Url;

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

fn https(url: &Url) -> bool {
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && url.fragment().is_none()
}

fn id(value: &str, limit: usize) -> bool {
    (1..=limit).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

fn segment(value: &str) -> bool {
    (1..=160).contains(&value.len())
        && value != "."
        && value != ".."
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-_.$".contains(&byte))
}

fn number(value: &str) -> bool {
    id(value, 160) && value.bytes().all(|byte| byte.is_ascii_digit())
}

fn paths(url: &Url) -> Vec<&str> {
    let path = url.path().strip_prefix('/').unwrap_or(url.path());
    let path = path.strip_suffix('/').unwrap_or(path);
    if path.is_empty() {
        Vec::new()
    } else {
        path.split('/').collect()
    }
}

fn query(url: &Url) -> Option<BTreeMap<String, String>> {
    let mut result = BTreeMap::new();
    for (key, value) in url.query_pairs() {
        if result
            .insert(key.into_owned(), value.into_owned())
            .is_some()
        {
            return None;
        }
    }
    Some(result)
}

fn keys(query: &BTreeMap<String, String>, allowed: &[&str]) -> bool {
    query.keys().all(|key| allowed.contains(&key.as_str()))
}

fn figma_source(value: &str) -> bool {
    let Ok(url) = Url::parse(value) else {
        return false;
    };
    if !https(&url) || url.host_str() != Some("www.figma.com") {
        return false;
    }
    let path = paths(&url);
    let [kind, file, title] = path.as_slice() else {
        return false;
    };
    if !["file", "design", "proto", "board", "slides"].contains(kind)
        || !id(file, 160)
        || !segment(title)
    {
        return false;
    }
    query(&url).is_some_and(|query| {
        keys(&query, &["node-id", "starting-point-node-id", "page-id"])
            && query.values().all(|value| {
                (1..=160).contains(&value.len())
                    && value
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || b":_-".contains(&byte))
            })
    })
}

fn simplepdf_host(host: &str) -> Option<&str> {
    let labels = host.split('.').collect::<Vec<_>>();
    let [tenant, "simplepdf", "eu" | "com"] = labels.as_slice() else {
        return None;
    };
    if (1..=63).contains(&tenant.len())
        && tenant
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        && !tenant.starts_with('-')
        && !tenant.ends_with('-')
    {
        host.split('.').next()
    } else {
        None
    }
}

fn simplepdf_document(value: &str) -> bool {
    let Ok(url) = Url::parse(value) else {
        return false;
    };
    if !https(&url) || url.host_str() != Some("cdn.simplepdf.com") || url.query().is_some() {
        return false;
    }
    let path = paths(&url);
    let ["simple-pdf", "assets", files @ ..] = path.as_slice() else {
        return false;
    };
    !files.is_empty()
        && files.iter().all(|file| segment(file))
        && files
            .last()
            .is_some_and(|file| file.to_ascii_lowercase().ends_with(".pdf"))
}

#[derive(Clone, Copy, PartialEq)]
enum Provider {
    YouTube,
    Direct,
    Opaque,
    Forms,
    SimplePdf,
    Gist,
}

fn allowed(url: &Url) -> Option<Provider> {
    if !https(url) {
        return None;
    }
    let path = paths(url);
    let query = query(url)?;
    let value = |key: &str| query.get(key).map(String::as_str);
    let empty = query.is_empty();
    let host = url.host_str()?;
    match (host, path.as_slice()) {
        ("www.youtube-nocookie.com", ["embed", "videoseries"])
            if keys(&query, &["list"]) && value("list").is_some_and(|list| id(list, 160)) =>
        {
            Some(Provider::YouTube)
        }
        ("www.youtube-nocookie.com", ["embed", video])
            if empty && *video != "videoseries" && id(video, 160) =>
        {
            Some(Provider::YouTube)
        }
        ("player.vimeo.com", ["video", video]) if empty && number(video) => Some(Provider::Direct),
        ("drive.google.com", ["file", "d", file, "preview"]) if empty && id(file, 160) => {
            Some(Provider::Direct)
        }
        (
            "docs.google.com",
            [
                "document" | "spreadsheets" | "presentation",
                "d",
                file,
                "preview",
            ],
        ) if empty && id(file, 160) => Some(Provider::Direct),
        ("www.figma.com", ["embed"])
            if keys(&query, &["embed_host", "url"])
                && value("embed_host") == Some("scena")
                && value("url").is_some_and(figma_source) =>
        {
            Some(Provider::Direct)
        }
        ("www.instagram.com", ["p" | "reel" | "tv", post, "embed"]) if empty && id(post, 160) => {
            Some(Provider::Direct)
        }
        ("platform.twitter.com", ["embed", "Tweet.html"])
            if keys(&query, &["id", "dnt"])
                && value("id").is_some_and(number)
                && value("dnt") == Some("true") =>
        {
            Some(Provider::Direct)
        }
        ("giphy.com", ["embed", gif])
            if empty
                && (1..=80).contains(&gif.len())
                && gif.bytes().all(|byte| byte.is_ascii_alphanumeric()) =>
        {
            Some(Provider::Opaque)
        }
        ("stackblitz.com", ["edit", project])
            if id(project, 160) && keys(&query, &["embed"]) && value("embed") == Some("1") =>
        {
            Some(Provider::Direct)
        }
        ("stackblitz.com", ["github", owner, repo, rest @ ..])
            if id(owner, 160)
                && segment(repo)
                && rest.len() <= 13
                && rest.iter().all(|part| segment(part))
                && keys(&query, &["embed"])
                && value("embed") == Some("1") =>
        {
            Some(Provider::Direct)
        }
        ("www.val.town", ["embed", val])
            if empty
                && val.split_once('.').is_some_and(|(owner, name)| {
                    [owner, name].iter().all(|part| {
                        (1..=80).contains(&part.len())
                            && part.as_bytes().first().is_some_and(|byte| {
                                byte.is_ascii_alphabetic() || b"_$".contains(byte)
                            })
                            && part
                                .bytes()
                                .all(|byte| byte.is_ascii_alphanumeric() || b"_$".contains(&byte))
                    })
                }) =>
        {
            Some(Provider::Opaque)
        }
        ("www.val.town", ["embed", "x", owner, project, rest @ ..])
            if empty
                && id(owner, 160)
                && segment(project)
                && rest.len() <= 13
                && rest.iter().all(|part| segment(part)) =>
        {
            Some(Provider::Opaque)
        }
        (
            "forms.microsoft.com" | "forms.office.com" | "forms.cloud.microsoft",
            ["Pages", "ResponsePage.aspx"],
        ) if keys(&query, &["id", "embed"])
            && value("embed") == Some("true")
            && value("id").is_some_and(|id_value| id(id_value, 512)) =>
        {
            Some(Provider::Forms)
        }
        ("forms.microsoft.com" | "forms.office.com" | "forms.cloud.microsoft", ["r", form])
            if id(form, 160) && keys(&query, &["embed"]) && value("embed") == Some("true") =>
        {
            Some(Provider::Forms)
        }
        ("embed.reddit.com", ["r", community, "comments", post, rest @ ..])
            if id(community, 160)
                && id(post, 160)
                && rest.len() <= 2
                && rest.iter().all(|part| id(part, 160))
                && keys(&query, &["embed"])
                && value("embed") == Some("true") =>
        {
            Some(Provider::Direct)
        }
        ("gist.github.com", [user, file])
            if empty
                && id(user, 160)
                && file.strip_suffix(".js").is_some_and(|gist| id(gist, 160)) =>
        {
            Some(Provider::Gist)
        }
        ("link.excalidraw.com", ["p", "readonly", drawing]) if empty && id(drawing, 160) => {
            Some(Provider::Opaque)
        }
        (host, [] | ["editor"])
            if simplepdf_host(host).is_some()
                && keys(&query, &["open"])
                && value("open").is_none_or(simplepdf_document) =>
        {
            Some(Provider::SimplePdf)
        }
        (host, [lang, "documents", document])
            if simplepdf_host(host).is_some()
                && empty
                && lang.len() == 2
                && lang.bytes().all(|byte| byte.is_ascii_lowercase())
                && id(document, 160) =>
        {
            Some(Provider::SimplePdf)
        }
        _ => None,
    }
}

// The broker is always script-free. For a Gist, the clicked link opens a
// data document in an opaque nested sandbox. The inherited CSP permits only
// the validated script URL and GitHub's static style/image assets. No widget
// endpoint can be navigated to by an artifact to start the provider early.
fn gist_document(url: &Url) -> String {
    let script = escape(url.as_str());
    let document = format!(
        r#"<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><title>GitHub Gist</title><style>body{{margin:0}}.gist{{max-width:100%;overflow:auto}}</style><body><script src="{script}"></script></body></html>"#
    );
    format!(
        "data:text/html;charset=utf-8;base64,{}",
        STANDARD.encode(document)
    )
}

pub(super) async fn page(Query(query): Query<EmbedQuery>, theme: super::InstanceTheme) -> Response {
    let Ok(url) = Url::parse(&query.url) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let Some(provider) = allowed(&url) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    if query.url.len() > 4096 {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let origin = url.origin().ascii_serialization();
    let host = url.host_str().unwrap_or("Web embed");
    let name = escape(host);
    let mut frame_sources = origin;
    let mut extra_policy = String::new();
    let mut sandbox = "allow-scripts allow-same-origin allow-presentation";
    let mut target = escape(url.as_str());
    let referrer = if provider == Provider::YouTube {
        "origin"
    } else {
        "no-referrer"
    };
    match provider {
        Provider::Gist => {
            frame_sources = "data:".to_owned();
            sandbox = "allow-scripts";
            target = gist_document(&url);
            // The path is validated using ASCII identifiers before insertion in CSP.
            extra_policy = format!(
                "script-src {}; img-src data: https://github.githubassets.com https://avatars.githubusercontent.com; ",
                url.as_str()
            );
        }
        Provider::Opaque => sandbox = "allow-scripts allow-presentation",
        Provider::Forms => {
            frame_sources = "https://forms.microsoft.com https://forms.office.com https://forms.cloud.microsoft".to_owned();
            sandbox = "allow-scripts allow-same-origin allow-forms allow-presentation";
        }
        Provider::SimplePdf => {
            let tenant = simplepdf_host(host).expect("validated SimplePDF hostname");
            frame_sources = format!("https://{tenant}.simplepdf.eu https://{tenant}.simplepdf.com");
            sandbox = "allow-scripts allow-same-origin allow-forms allow-presentation";
        }
        _ => {}
    }
    if theme.as_ref().is_some_and(|theme| theme.has_css()) {
        extra_policy.push_str("font-src data:; ");
        if provider != Provider::Gist {
            extra_policy.push_str("img-src data:; ");
        }
    }
    let styles = if provider == Provider::Gist {
        "'unsafe-inline' https://github.githubassets.com"
    } else {
        "'unsafe-inline'"
    };
    let policy = format!(
        "default-src 'none'; {extra_policy}style-src {styles}; frame-src {frame_sources}; base-uri 'none'; form-action 'none'"
    );
    // The preview origin cannot load the app stylesheet under the broker's CSP.
    let palette = include_str!("../../web/src/palette.css");
    let html = format!(
        r#"<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>External content</title><style>
{palette}
html,body{{width:100%;height:100%;margin:0}}
body{{display:flex;flex-direction:column;background:var(--margin-paper);color:var(--margin-heading);font:.875rem/1.4 var(--font-body,system-ui,sans-serif)}}
header{{padding:8px;display:flex;align-items:center;gap:8px;justify-content:center}}
a{{box-sizing:border-box;display:flex;align-items:center;min-height:44px;background:var(--margin-primary-fill);color:var(--margin-primary-ink);text-decoration:none;padding:var(--embed-button-padding,9px 14px);border:var(--line-width,1px) var(--line-style,solid) var(--button-primary-border,transparent);border-radius:var(--button-radius,var(--radius-control,9px));font-weight:var(--button-weight,600);box-shadow:var(--button-primary-shadow,none);overflow-wrap:anywhere}}
a:hover{{background:var(--margin-primary-hover)}}
a:active{{background:var(--margin-primary-pressed)}}
a:focus-visible{{outline:var(--focus-width,2px) solid currentColor;outline-offset:-2px}}
iframe{{flex:1;width:100%;min-height:0;border:0}}
</style><header><a href="{target}" target="external" referrerpolicy="{referrer}">Load {name}</a><span>External content</span></header><iframe name="external" title="{name}" sandbox="{sandbox}" allow="fullscreen; encrypted-media; picture-in-picture" referrerpolicy="{referrer}" allowfullscreen></iframe></html>"#
    );
    (
        [
            (header::CONTENT_SECURITY_POLICY, policy),
            (header::CACHE_CONTROL, "no-store".to_owned()),
            (header::REFERRER_POLICY, "no-referrer".to_owned()),
        ],
        Html(match theme {
            Some(axum::Extension(theme)) => theme.inline(html, "embed"),
            None => html,
        }),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_only_known_embed_endpoints() {
        for value in [
            "https://www.youtube-nocookie.com/embed/abc",
            "https://www.youtube-nocookie.com/embed/videoseries?list=abc",
            "https://player.vimeo.com/video/123",
            "https://drive.google.com/file/d/abcdef/preview",
            "https://docs.google.com/document/d/abcdef/preview",
            "https://www.figma.com/embed?embed_host=scena&url=https%3A%2F%2Fwww.figma.com%2Fdesign%2FfileID%2FDrawing%3Fnode-id%3D1%253A2",
            "https://www.instagram.com/p/abc/embed/",
            "https://platform.twitter.com/embed/Tweet.html?id=123&dnt=true",
            "https://giphy.com/embed/YsTs5ltWtEhnq",
            "https://stackblitz.com/edit/angular?embed=1",
            "https://stackblitz.com/github/astro-js/astro-theme-starter?embed=1",
            "https://www.val.town/embed/user.val",
            "https://www.val.town/embed/x/valdottown/hello-embed/embed.tsx",
            "https://company.simplepdf.eu/editor",
            "https://company.simplepdf.com/en/documents/a-b-c",
            "https://company.simplepdf.eu/editor?open=https%3A%2F%2Fcdn.simplepdf.com%2Fsimple-pdf%2Fassets%2Fexample_en.pdf",
            "https://forms.microsoft.com/Pages/ResponsePage.aspx?id=abc&embed=true",
            "https://forms.office.com/r/abc?embed=true",
            "https://forms.cloud.microsoft/Pages/ResponsePage.aspx?id=abc&embed=true",
            "https://embed.reddit.com/r/redditdev/comments/16tqlth/post_title/?embed=true",
            "https://gist.github.com/user/abcd1234.js",
            "https://link.excalidraw.com/p/readonly/abc",
        ] {
            assert!(allowed(&Url::parse(value).unwrap()).is_some(), "{value}");
        }
        for value in [
            "https://evil.example/embed/abc",
            "https://www.youtube-nocookie.com.evil.example/embed/abc",
            "https://user@www.youtube-nocookie.com/embed/abc",
            "https://www.youtube-nocookie.com:8443/embed/abc",
            "http://www.youtube-nocookie.com/embed/abc",
            "https://www.youtube-nocookie.com/watch?v=abc",
            "https://www.youtube-nocookie.com/embed/videoseries",
            "https://www.youtube-nocookie.com/embed/abc?next=https://evil.example",
            "https://www.figma.com/embed?embed_host=scena&url=https://evil.example/design/abc/Drawing",
            "https://www.figma.com/embed?embed_host=scena&url=https://www.figma.com.evil.example/design/abc/Drawing",
            "https://www.figma.com/embed?embed_host=scena&url=https%3A%2F%2Fwww.figma.com%2Fdesign%2Fabc%2FDrawing%3Fnext%3Dhttps%3A%2F%2Fevil.example",
            "https://www.figma.com/embed?embed_host=scena&url=https://www.figma.com/design/abc/Drawing&url=https://evil.example",
            "https://giphy.com.example/embed/abc",
            "https://stackblitz.com/edit/abc?embed=1&initialpath=https://evil.example",
            "https://stackblitz.com/github/owner/repo/%2fabc?embed=1",
            "https://www.val.town/embed/new?code=evil",
            "https://company.simplepdf.eu.evil.example/editor",
            "https://nested.company.simplepdf.eu/editor",
            "https://company.simplepdf.eu/editor?open=https://evil.example/file.pdf",
            "https://company.simplepdf.eu/editor?open=https://cdn.simplepdf.com.evil.example/simple-pdf/assets/a.pdf",
            "https://forms.microsoft.com/r/abc?embed=true&redirect=https://evil.example",
            "https://embed.reddit.com/r/a/comments/b/?embed=true&redirect=https://evil.example",
            "https://gist.github.com/user/abcd1234.js?file=https://evil.example",
            "https://gist.github.com/user/abcd1234.js/extra",
            "https://link.excalidraw.com/redirect?url=https://evil.example",
        ] {
            assert!(allowed(&Url::parse(value).unwrap()).is_none(), "{value}");
        }
    }
}
