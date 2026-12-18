//! Access carried by a browser URL in CLI output, independent of CLI credentials.
use serde_json::{Value, json};

pub(crate) fn review(
    role: &str,
    artifact_comment: bool,
    submit: bool,
    artifact_resolve: bool,
) -> Value {
    json!({"role":role,"view":true,"artifact_comment":artifact_comment,
        "canvas_comment":false,"canvas_edit":false,"submit":submit,"artifact_resolve":artifact_resolve})
}

pub(crate) fn board(role: &str, author: bool) -> Value {
    let canvas_comment = matches!(role, "editor" | "commenter");
    json!({"role":role,"view":true,"artifact_comment":author && canvas_comment,
        "canvas_comment":canvas_comment,"canvas_edit":role == "editor","submit":false,"artifact_resolve":author && role == "editor"})
}

pub(crate) fn hosted() -> Value {
    // The browser's account (if required) determines access independently.
    json!({"role":"server-dependent","view":null,"artifact_comment":null,
        "canvas_comment":null,"canvas_edit":null,"submit":null,"artifact_resolve":null})
}
