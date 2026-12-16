use super::{App, authorized, can_write, json_error, wait_for_reference};
use crate::store::{
    StoreError,
    submissions::{Action, Input, MAX_BYTES},
};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, Query, Request, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::post,
};
use serde::{Deserialize, Deserializer, de};
use serde_json::{Value, json};

// Never merge these routes into review_routes(), which also serves peer links.
pub(super) fn local(app: App) -> Router<App> {
    Router::new()
        .route("/owner/reviews/{review}/submissions", post(list))
        .route("/owner/reviews/{review}/submissions/watch", post(watch))
        .route("/owner/submissions/{review}/{id}", post(show))
        .route("/owner/submissions/{review}/{id}/{action}", post(advance))
        .route_layer(middleware::from_fn_with_state(app, owner_only))
        .route(
            "/api/reviews/{review}/submissions",
            post(enqueue).layer(DefaultBodyLimit::max(MAX_BYTES)),
        )
}

async fn owner_only(State(app): State<App>, request: Request, next: Next) -> Response {
    let headers = request.headers();
    if headers.get_all(header::AUTHORIZATION).iter().count() != 1 || !authorized(headers, &app) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    next.run(request).await
}

fn reference(review: &str, id: &str) -> Value {
    json!({"schema_version": 1, "submission": format!("{review}/{id}")})
}

// Serde also accepts positional arrays for a derived struct. The HTTP
// contract requires an object. Forward the map so duplicate keys survive
// until Input's field checks run.
struct Submission(Input);

impl<'de> Deserialize<'de> for Submission {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Object;
        impl<'de> de::Visitor<'de> for Object {
            type Value = Submission;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("a submission object")
            }
            fn visit_map<A: de::MapAccess<'de>>(self, map: A) -> Result<Submission, A::Error> {
                Input::deserialize(de::value::MapAccessDeserializer::new(map)).map(Submission)
            }
        }
        deserializer.deserialize_map(Object)
    }
}

async fn enqueue(
    State(app): State<App>,
    Path(review): Path<String>,
    headers: HeaderMap,
    input: Result<Json<Submission>, JsonRejection>,
) -> Response {
    // Local admission already checks every supplied Origin against this owner.
    if headers.get_all(header::ORIGIN).iter().count() != 1
        || headers.get_all(header::AUTHORIZATION).iter().count() != 1
        || !can_write(&app, &review, &headers)
    {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let input = match input {
        Ok(Json(Submission(input))) => input,
        Err(error) => return json_error(error),
    };
    if app
        .sources
        .reconcile(&app.store, &review, true)
        .await
        .is_err()
    {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }
    match app.store.enqueue_submission(&review, input).await {
        Ok(id) => {
            let event = reference(&review, &id);
            let _ = app.submission_updates.send(review);
            Json(event).into_response()
        }
        Err(StoreError::Invalid) => (StatusCode::BAD_REQUEST, "invalid submission").into_response(),
        Err(StoreError::Stale) => {
            (StatusCode::CONFLICT, "review changed or unavailable").into_response()
        }
        Err(StoreError::Conflict) => {
            (StatusCode::CONFLICT, "submission attempt already used").into_response()
        }
        Err(error) => error.into_response(),
    }
}

#[derive(Deserialize)]
struct Page {
    #[serde(default)]
    after: i64,
}

async fn list(
    State(app): State<App>,
    Path(review): Path<String>,
    Query(page): Query<Page>,
) -> Result<Json<Value>, StoreError> {
    let submissions = app.store.submissions(&review, page.after).await?;
    Ok(Json(
        json!({"schema_version":1,"review":review,"submissions":submissions}),
    ))
}

async fn show(
    State(app): State<App>,
    Path((review, id)): Path<(String, String)>,
) -> Result<Json<Value>, StoreError> {
    let detail = app.store.submission(&review, &id).await?;
    Ok(Json(json!({"schema_version":1,"detail":detail})))
}

async fn watch(State(app): State<App>, Path(review): Path<String>) -> Response {
    wait_for_reference(
        &app,
        &review,
        app.submission_updates.subscribe(),
        || async {
            Ok(app
                .store
                .next_submission(&review)
                .await?
                .map(|id| reference(&review, &id)))
        },
    )
    .await
}

async fn advance(
    State(app): State<App>,
    Path((review, id, action)): Path<(String, String, Action)>,
) -> Response {
    match app.store.advance_submission(&review, &id, action).await {
        Ok(summary) => {
            let _ = app.submission_updates.send(review);
            Json(json!({"schema_version":1,"detail":summary})).into_response()
        }
        Err(StoreError::Conflict) => (
            StatusCode::CONFLICT,
            "submission status changed; use submissions show",
        )
            .into_response(),
        Err(error) => error.into_response(),
    }
}
