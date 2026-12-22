//! Browser operations on the local catalog. Neither the owner token nor a
//! filesystem path crosses the catalog API.
use super::*;
use crate::portable;

fn same_origin(app: &Service, headers: &HeaderMap) -> bool {
    // Admission has already rejected every nonmatching Origin.
    headers.contains_key(header::ORIGIN)
        && headers.get_all(header::ORIGIN).iter().count() == 1
        && headers[header::ORIGIN] == app.owner.origin()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Import {
    html: String,
    title: Option<String>,
}

pub(super) async fn import(
    State(app): State<App>,
    headers: HeaderMap,
    Json(input): Json<Import>,
) -> Response {
    if !same_origin(&app, &headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let doc = match portable::validate_html(input.html.into_bytes(), PathBuf::from("import.html")) {
        Ok(doc) => doc,
        Err(error) => return (StatusCode::BAD_REQUEST, format!("{error:#}")).into_response(),
    };
    // An import is an independent revision, never a registration of a path
    // supplied by the browser. No external connections are approved here.
    match app
        .store
        .publish_with_connect(doc, None, input.title.as_deref(), &[])
        .await
    {
        Ok((review_id, revision, version, title, _)) => Json(serde_json::json!({
            "review_id": review_id, "revision": revision, "version": version, "title": title
        }))
        .into_response(),
        Err(error) => error.into_response(),
    }
}

pub(super) async fn access(
    State(app): State<App>,
    Path((kind, id)): Path<(String, Uuid)>,
    headers: HeaderMap,
) -> Result<String, StoreError> {
    if !same_origin(&app, &headers) || !can_write(&app, "home", &headers) {
        return Err(StoreError::Forbidden);
    }
    let id = id.to_string();
    let scope = match kind.as_str() {
        "boards" => {
            let mut conn = app.store.pool().acquire().await?;
            crate::store::boards::authorize(&mut conn, None, &id).await?;
            format!("board-author/{id}")
        }
        "reviews" => {
            app.store.preview_revision(&id).await?;
            id
        }
        _ => return Err(StoreError::NotFound),
    };
    Ok(app.owner.review_authority(&scope))
}
