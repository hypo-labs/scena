use super::*;

fn validate(html: &str) -> Result<Document> {
    validate_html(html.as_bytes().to_vec(), "artifact.html".into())
}

fn rejects_resource(html: &str, resource: &str) {
    let error = validate(html).err().expect(html);
    assert!(error.to_string().contains(resource), "{html}: {error}");
}

#[test]
fn registration_keeps_the_same_path_when_an_aliased_directory_disappears() {
    use std::{fs, os::unix::fs::symlink};

    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let source = root.join("drafts/nested/index.html");
    fs::create_dir_all(source.parent().unwrap()).unwrap();
    fs::write(&source, "<p>Original</p>").unwrap();
    symlink("drafts", root.join("current")).unwrap();
    symlink("current/nested", root.join("latest")).unwrap();
    let alias = root.join("latest/index.html");

    assert_eq!(registration_path(&root.join("latest")).unwrap(), source);
    assert_eq!(registration_path(&alias).unwrap(), source);
    fs::rename(root.join("drafts"), root.join("archive")).unwrap();
    assert_eq!(registration_path(&alias).unwrap(), source);
}

#[test]
fn title_normalization_precedes_the_unicode_character_limit() {
    let tail = "🦀".repeat(158);
    let html = format!("<title> \n A\t  {tail}末 </title><title>Later</title>");
    assert_eq!(extract_title(&html), Some(format!("A {tail}")));
    assert_eq!(extract_title("<title> \t\n </title>"), None);
}

#[test]
fn bridge_offset_precedes_the_first_script_or_template_in_the_original_bytes() {
    for prefix in [
        "<p>São Paulo 🦀</p>\r\n",
        "<!-- <script> --><p title='<template>'>Text</p>",
        "<textarea><template></template><script></script></textarea>",
    ] {
        for suffix in [
            "",
            "<sCrIpT>void 0</sCrIpT><template></template>",
            "<template><script>void 0</script></template><script>void 1</script>",
            "<script type='application/json'>{}</script><script>void 0</script>",
        ] {
            let html = format!("{prefix}{suffix}");
            let doc = validate(&html).unwrap();
            assert_eq!(doc.html, html);
            assert_eq!(doc.html.split_at(doc.bridge_offset), (prefix, suffix));
        }
    }
}

#[test]
fn every_image_candidate_must_be_embedded() {
    for attribute in ["img srcset", "source srcset", "link imagesrcset"] {
        for separator in [", ", ",&#9;", ",\n"] {
            let candidates = [
                "data:image/png;base64,AA==",
                "data:image/svg+xml,%3Csvg%3E,%3C/svg%3E 2x",
                "DATA:image/png;base64,AQ== 3x",
            ];
            let markup = |urls: &[&str]| format!("<{attribute}='{}'>", urls.join(separator));
            validate(&markup(&candidates)).unwrap();
            for index in 0..candidates.len() {
                let mut mixed = candidates;
                mixed[index] = "missing&#46;png 4x";
                rejects_resource(&markup(&mixed), "missing.png");
            }
        }
    }
}

#[test]
fn embedded_icons_require_an_image_type_and_a_payload_separator_before_the_fragment() {
    let icon = |url: &str| format!("<link rel='shortcut&#9;ICON' href='{url}'>");
    validate(&icon("data:image/svg+xml;charset=utf-8,%3Csvg/%3E#icon")).unwrap();
    for url in [
        "data:image/png#icon,AA==",
        "data:image/png;base64",
        "image/png,AA==",
        "data:image,AA==",
        "data:image/png/extra,AA==",
        "data:text/plain,AA==",
    ] {
        rejects_resource(&icon(url), url);
    }
}

#[test]
fn media_and_svg_allow_local_references_and_reject_file_dependencies() {
    for html in [
        "<video poster='#local'></video>",
        "<audio src='#local'></audio>",
        "<video><track src='#local'></video>",
        "<table background='#local'></table>",
        "<svg><image href='#local'/></svg>",
        "<svg><filter><feImage xlink:href='#local'/></filter></svg>",
        "<svg><use href='#local'/></svg>",
    ] {
        validate(html).unwrap();
        rejects_resource(
            &html.replace("#local", "other.svg#local"),
            "other.svg#local",
        );
    }
}

#[test]
fn only_executable_inline_scripts_are_checked_for_imports() {
    let script = |kind: &str| format!("<script type='{kind}'>import('./lazy.js')</script>");
    validate(&script("text/plain")).unwrap();
    for kind in [
        "",
        " MoDuLe ",
        "application/javascript",
        "text/x-javascript",
    ] {
        rejects_resource(&script(kind), "./lazy.js");
    }
    let module = "<script type='module'>export {run} from './actions.js'</script>";
    rejects_resource(module, "./actions.js");
}

#[test]
fn nested_css_distinguishes_image_candidates_from_mime_types_and_literal_text() {
    for function in ["image-set", "-webkit-image-set"] {
        let markup = |url: &str| {
            format!(
                r#"<style>
                p::after {{ content: 'url(literal.png)'; }}
                p {{ background: var(--fallback, {function}(
                    url(data:image/png;base64,AA==) type("image/png") 1x,
                    "{url}" type("image/png") 2x
                )); }}
                </style>"#
            )
        };
        validate(&markup("data:image/png;base64,AQ==")).unwrap();
        rejects_resource(&markup("missing.png"), "missing.png");
    }
}

#[test]
fn declarative_shadow_requires_a_template_with_a_recognized_mode() {
    for mode in ["open", "ClOsEd", "op&#101;n"] {
        let html = format!("<div><template shadowrootmode='{mode}'></template></div>");
        assert!(has_declarative_shadow(&html), "{html}");
    }
    for html in [
        "<template shadowrootmode='unknown'></template>",
        "<div shadowrootmode='open'></div>",
        "<!-- <template shadowrootmode='open'> -->",
        r#"<script>const example = "<template shadowrootmode='closed'>"</script>"#,
    ] {
        assert!(!has_declarative_shadow(html), "{html}");
    }
}
