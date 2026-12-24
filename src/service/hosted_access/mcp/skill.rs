//! SEP-2640. All skill URIs address immutable bytes in the binary.
use super::author::{CHAT, GUIDES, INDEX, Taste};
use base64::{Engine, engine::general_purpose::STANDARD};
use rmcp::{
    ErrorData,
    model::{
        GetSkillResult, ListSkillsResult, PaginatedRequestParams, ReadResourceResponse,
        ReadResourceResult, Resource, ResourceContents, SKILL_MD, Skill, SkillFrontmatter,
        SkillResource, SkillResources,
    },
};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, sync::LazyLock};

const ROOT: &str = "skill://scena/";
const DESCRIPTION: &str = "Create or revise portable HTML in Scena, review feedback, work on shared canvases, and process form submissions.";

pub(super) static ENTRY: LazyLock<String> = LazyLock::new(|| {
    format!(
        r#"---
name: scena
description: {DESCRIPTION}
---

# Scena

{CHAT}

## Choose where to work

Keep existing work on its original server. Confirm the destination and audience
before publishing if either is unclear. Use `list_reviews` to find a review and `show_review` to preview it.
Follow `next_offset` until it is null. Keep the same revision across HTML pages.

## Write or revise HTML

{INDEX}

Pass the existing `review_id` to update a review. For a taste, read
`references/taste-<name>.md` and let Scena embed the fonts.

- [artifacts](references/artifacts.md)
- [starter-document](assets/document/index.html)
- [starter-inline](assets/inline/index.html)
- [starter-interactive](assets/interactive/index.html)

If your client cannot load these files, use `get_guide` without a topic to list them.

## Work with reviewers

- Use `read_feedback` for [threads and replies](references/feedback.md). Share the returned `thread_url`.
- Read the [canvas](references/canvas.md) before editing. Use its current version for each change.
- Check [canvas requests](references/canvas-requests.md) and [submissions](references/submissions.md)
  before updating their status.
"#
    )
});

enum File {
    Text(&'static str, &'static str),
    Font(&'static [u8]),
}

static FILES: LazyLock<BTreeMap<String, File>> = LazyLock::new(|| {
    let mut files = BTreeMap::new();
    for &(topic, source) in GUIDES.iter() {
        let (path, file) = match topic {
            "skill" => (SKILL_MD.into(), File::Text(source, "text/markdown")),
            "starter-document" => (
                "assets/document/index.html".into(),
                File::Text(source, "text/html"),
            ),
            "starter-inline" => (
                "assets/inline/index.html".into(),
                File::Text(source, "text/html"),
            ),
            "starter-interactive" => (
                "assets/interactive/index.html".into(),
                File::Text(source, "text/html"),
            ),
            _ => (
                format!("references/{topic}.md"),
                File::Text(source, "text/markdown"),
            ),
        };
        files.insert(format!("{ROOT}{path}"), file);
    }
    // Some tastes share a face, and the two Literata cuts share a license.
    for taste in [
        Taste::Paper,
        Taste::Folio,
        Taste::Index,
        Taste::Signal,
        Taste::Punch,
    ] {
        for face in taste.faces() {
            files.insert(format!("{ROOT}{}", face.path), File::Font(face.bytes));
            files.insert(
                format!("{ROOT}{}", face.license_path),
                File::Text(face.license, "text/plain"),
            );
        }
    }
    files
});

static SKILL: LazyLock<Skill> = LazyLock::new(|| {
    let files = FILES
        .iter()
        .map(|(uri, file)| {
            let bytes = match file {
                File::Text(text, _) => text.as_bytes(),
                File::Font(bytes) => *bytes,
            };
            SkillResource::new(
                uri,
                format!("sha256:{:x}", Sha256::digest(bytes)),
                bytes.len() as u64,
            )
        })
        .collect();
    Skill::new(
        format!("{ROOT}{SKILL_MD}"),
        SkillFrontmatter::new("scena", DESCRIPTION),
        SkillResources::Files(files),
    )
});

pub(super) fn list(request: Option<PaginatedRequestParams>) -> Result<ListSkillsResult, ErrorData> {
    if request.is_some_and(|params| params.cursor.is_some()) {
        return Err(ErrorData::invalid_params("Unknown skill cursor", None));
    }
    Ok(ListSkillsResult::with_all_items(vec![SKILL.clone()]))
}

pub(super) fn get(uri: &str) -> Result<GetSkillResult, ErrorData> {
    if uri != SKILL.uri {
        return Err(ErrorData::invalid_params("Unknown Scena skill", None));
    }
    Ok(GetSkillResult::new(SKILL.clone()))
}

pub(super) fn resource() -> Resource {
    Resource::new(&SKILL.uri, SKILL_MD)
        .with_description(DESCRIPTION)
        .with_mime_type("text/markdown")
        .with_size(ENTRY.len() as u64)
}

pub(super) fn read(uri: &str) -> Result<ReadResourceResponse, ErrorData> {
    let content = match FILES.get(uri) {
        Some(File::Text(text, mime)) => ResourceContents::text(*text, uri).with_mime_type(*mime),
        Some(File::Font(bytes)) => {
            ResourceContents::blob(STANDARD.encode(bytes), uri).with_mime_type("font/woff2")
        }
        None => return Err(ErrorData::invalid_params("Unknown Scena skill file", None)),
    };
    Ok(ReadResourceResult::new(vec![content]).into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use rmcp::model::ErrorCode;

    #[test]
    fn skill_matches_its_manifest_and_the_files_we_serve() {
        let entry = resource();
        let skill = get(&entry.uri).unwrap().skill;
        skill.validate().unwrap();
        assert_eq!(
            list(None).unwrap().skills.as_slice(),
            std::slice::from_ref(&skill)
        );
        assert_eq!(entry.size, Some(ENTRY.len() as u64));
        assert!(ENTRY.starts_with(&format!(
            "---\nname: {}\ndescription: {}\n---\n",
            skill.name(),
            skill.frontmatter.description
        )));
        assert!(ENTRY.contains(CHAT));
        let SkillResources::Files(files) = skill.resources else {
            panic!()
        };
        for file in files {
            let ReadResourceResponse::Complete(page) = read(&file.uri).unwrap() else {
                panic!()
            };
            let bytes = match &page.contents[..] {
                [ResourceContents::TextResourceContents { uri, text, .. }] => {
                    assert_eq!(uri, &file.uri);
                    text.as_bytes().to_vec()
                }
                [ResourceContents::BlobResourceContents { uri, blob, .. }] => {
                    assert_eq!(uri, &file.uri);
                    assert!(uri.ends_with(".woff2"));
                    STANDARD.decode(blob).unwrap()
                }
                _ => panic!(),
            };
            assert_eq!(bytes.len() as u64, file.size);
            assert_eq!(format!("sha256:{:x}", Sha256::digest(&bytes)), file.digest);
        }
    }

    #[test]
    fn relative_links_in_hosted_and_shipped_guides_resolve_in_the_manifest() {
        for (uri, file) in FILES.iter() {
            let File::Text(text, "text/markdown") = file else {
                continue;
            };
            let base = url::Url::parse(uri).unwrap();
            for link in text.split("](").skip(1) {
                let (target, _) = link.split_once(')').unwrap();
                let mut resolved = base.join(target).unwrap();
                resolved.set_fragment(None);
                if resolved.scheme() == "skill" {
                    assert!(FILES.contains_key(resolved.as_str()), "{uri} -> {target}");
                }
            }
        }
    }

    #[test]
    fn only_exact_manifest_uris_are_readable() {
        for path in [
            "../Cargo.toml",
            "%2e%2e/Cargo.toml",
            "references/../SKILL.md",
            "SKILL.md?x",
            "SKILL.md#x",
            "references/",
            "other/SKILL.md",
        ] {
            let uri = format!("{ROOT}{path}");
            assert_eq!(get(&uri).unwrap_err().code, ErrorCode::INVALID_PARAMS);
            assert_eq!(read(&uri).unwrap_err().code, ErrorCode::INVALID_PARAMS);
        }
        let cursor = PaginatedRequestParams::default().with_cursor(Some("1".into()));
        assert_eq!(
            list(Some(cursor)).unwrap_err().code,
            ErrorCode::INVALID_PARAMS
        );
    }
}
