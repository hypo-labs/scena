//! One immutable, user-independent MCP Apps view. The host mediates all
//! authenticated operations. No preview tickets or bearer tokens enter the UI.
use rmcp::{
    ErrorData,
    model::{
        CallToolResult, ListResourcesResult, MetaObject, ReadResourceResponse, ReadResourceResult,
        Resource, ResourceContents, Tool,
    },
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::sync::LazyLock;

const HTML: &str = include_str!("../../../../web/dist/mcp-app.html");
pub(super) const PREVIEW_LIMIT: usize = 384 * 1024;
const MIME: &str = "text/html;profile=mcp-app";
static URI: LazyLock<String> =
    LazyLock::new(|| format!("ui://scena/workspace-{:x}.html", Sha256::digest(HTML)));

fn metadata() -> MetaObject {
    let mut meta = MetaObject::new();
    meta.insert("ui".into(), json!({
        "prefersBorder": true, "availableDisplayModes":["inline","fullscreen"],
        "csp": {"connectDomains": [], "resourceDomains": [], "frameDomains": [], "baseUriDomains": []}
    }));
    meta.insert(
        "openai/widgetDescription".into(),
        json!("Browse Scena, preview drafts and artifacts, review feedback and explore canvases."),
    );
    meta
}

pub(super) fn list() -> ListResourcesResult {
    ListResourcesResult {
        resources: vec![
            Resource::new(URI.as_str(), "Scena")
                .with_mime_type(MIME)
                .with_size(HTML.len() as u64)
                .with_meta(metadata()),
        ],
        ..Default::default()
    }
}

pub(super) fn read(uri: &str) -> Result<ReadResourceResponse, ErrorData> {
    if uri != URI.as_str() {
        return Err(ErrorData::resource_not_found("Unknown Scena view", None));
    }
    Ok(ReadResourceResult::new(vec![
        ResourceContents::text(HTML, uri)
            .with_mime_type(MIME)
            .with_meta(metadata()),
    ])
    .into())
}

pub(super) fn describe(mut tool: Tool) -> Tool {
    let display = matches!(
        tool.name.as_ref(),
        "open_scena"
            | "inspect_html"
            | "list_reviews"
            | "publish"
            | "show_review"
            | "read_feedback"
            | "list_canvases"
            | "read_canvas"
            | "place_artifact"
            | "create_canvas"
            | "edit_canvas"
    );
    let callable = matches!(
        tool.name.as_ref(),
        "list_reviews"
            | "show_review"
            | "read_html"
            | "read_feedback"
            | "comment"
            | "reply"
            | "list_canvases"
            | "read_canvas"
            | "edit_canvas"
            | "comment_canvas"
            | "list_organizations"
            | "create_canvas"
    );
    let meta = tool.meta.get_or_insert_with(MetaObject::new);
    let mut ui = json!({"visibility":["model"]});
    if callable {
        ui["visibility"] = json!(["model", "app"]);
        meta.insert("openai/widgetAccessible".into(), json!(true));
    }
    if display {
        ui["resourceUri"] = json!(URI.as_str());
        meta.insert("openai/outputTemplate".into(), json!(URI.as_str()));
    }
    if tool.name == "open_scena" {
        ui["entrypoints"] = json!([{"type":"global"}, {"type":"thread"}]);
    }
    meta.insert("ui".into(), ui);
    tool
}

// Keep the source out of the conversational result. Larger previews use
// revision-pinned read_html calls so the host can bound each response.
pub(super) fn preview(data: Value, html: Option<String>) -> CallToolResult {
    let mut result = CallToolResult::structured(data);
    if let Some(html) = html.filter(|s| s.len() <= PREVIEW_LIMIT) {
        let mut meta = MetaObject::new();
        meta.insert("scenaPreview".into(), Value::String(html));
        result.meta = Some(meta);
    }
    result
}
