// A board link grants access only to reviews currently placed on that board.
// Never merge the owner or catalog endpoints into this listener.
use super::*;
use crate::store::{boards as db, hosted_access::ArtifactRole};

#[derive(Deserialize)]
pub(super) struct Options {
    role: ArtifactRole,
}

struct Scope {
    board: String,
    hosts: Vec<String>,
}

fn credential(app: &Service, board: &str, role: ArtifactRole) -> String {
    app.owner
        .review_authority(&format!("board/{board}/{}", role.name()))
}

pub(super) async fn expose(
    State(app): State<App>,
    Path(board): Path<Uuid>,
    Query(options): Query<Options>,
    headers: HeaderMap,
    Json(node): Json<Node>,
) -> Response {
    if !authorized(&headers, &app) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    if !tailnet::private_address(node.ip)
        || node.name.as_deref().is_some_and(|name| {
            !tailnet::is_tailnet_ipv4(node.ip) || !tailnet::is_machine_name(name)
        })
    {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let board = board.to_string();
    let mut links = app.tailnet_links.lock().await;
    if snapshot(&app, &board).await.is_err() {
        return StatusCode::NOT_FOUND.into_response();
    }
    let key = format!("board:{board}");
    if !links.contains_key(&key) {
        let Ok(listener) = TcpListener::bind((node.ip, 0)).await else {
            return StatusCode::SERVICE_UNAVAILABLE.into_response();
        };
        let port = listener.local_addr().expect("bound board listener").port();
        let mut hosts = vec![format!("{}:{port}", node.ip)];
        if let Some(name) = &node.name {
            hosts.push(format!("{name}:{port}"));
        }
        let scope = Arc::new(Scope {
            board: board.clone(),
            hosts,
        });
        let routes = review_routes()
            .merge(board_reviews::routes())
            .merge(boards::scoped_local(app.clone()))
            .layer(middleware::from_fn_with_state((app.clone(), scope), admit))
            .with_state(app.clone());
        links.insert(
            key.clone(),
            TailnetLink::serve(node, port, listener, routes, app.shutdown.subscribe()),
        );
    }
    let link = &links[&key];
    let token = credential(&app, &board, options.role);
    let path = format!(":{}/boards/{board}#{token}", link.port);
    let ip_url = format!("http://{}{path}", link.node.ip);
    let url = link
        .node
        .name
        .as_ref()
        .map_or_else(|| ip_url.clone(), |name| format!("http://{name}{path}"));
    let dns_url = link
        .node
        .name
        .as_ref()
        .map(|name| format!("http://{name}{path}"));
    Json(serde_json::json!({"url":url,"ip_url":ip_url,"dns_url":dns_url})).into_response()
}

async fn snapshot(app: &App, id: &str) -> Result<db::Snapshot, StoreError> {
    let mut tx = app.store.pool().begin().await?;
    db::snapshot(&mut tx, None, id).await
}

async fn admit(
    State((app, scope)): State<(App, Arc<Scope>)>,
    mut req: Request,
    next: Next,
) -> Response {
    let headers = req.headers();
    let Some(host) = headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .filter(|host| {
            scope
                .hosts
                .iter()
                .any(|allowed| allowed.eq_ignore_ascii_case(host))
        })
    else {
        return StatusCode::FORBIDDEN.into_response();
    };
    let origin = format!("http://{host}");
    let mut origins = headers.get_all(header::ORIGIN).iter();
    let first = origins.next();
    if first.is_some_and(|v| v != origin.as_str())
        || origins.next().is_some()
        || (req.method() != Method::GET && first.is_none())
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let id = &scope.board;
    let path = req.uri().path();
    if req.method() == Method::GET {
        if path == format!("/boards/{id}") {
            return protect(
                Html(crate::brand::shell(
                    &include_str!("../../web/dist/index.html").replacen(
                        "<head>",
                        "<head><meta name=\"scena-access\" content=\"board-share\">",
                        1,
                    ),
                ))
                .into_response(),
            );
        }
        if path.starts_with("/assets/") {
            return protect(next.run(req).await);
        }
        let slide = path.strip_prefix("/slides/").or_else(|| {
            path.strip_prefix("/api/slides/")
                .map(|path| path.strip_suffix("/status").unwrap_or(path))
        });
        if slide.is_some_and(|id| Uuid::parse_str(id).is_ok()) {
            req.extensions_mut()
                .insert(boards::ScopedPublicationBoard(id.clone()));
            return protect(next.run(req).await);
        }
    }
    let api = format!("/api/boards/{id}");
    let credential_role = [
        ArtifactRole::Editor,
        ArtifactRole::Commenter,
        ArtifactRole::Viewer,
    ]
    .into_iter()
    .find(|role| {
        headers
            .get("x-scena-board")
            .is_some_and(|token| token.as_bytes() == credential(&app, id, *role).as_bytes())
    });
    let has_token = credential_role.is_some();
    let send_request = req.method() == Method::POST
        && (path == format!("{api}/requests") || path == format!("{api}/requests/context"));
    let read_own_requests = req.method() == Method::GET && path == format!("{api}/requests/mine");
    let board_request = path == api
        || send_request
        || read_own_requests
        || path == format!("{api}/images")
        || path
            .strip_prefix(&format!("{api}/images/"))
            .is_some_and(db::identifier)
        || path == format!("{api}/presence")
        || path
            .strip_prefix(&format!("{api}/context/"))
            .is_some_and(db::identifier);
    let review_write = req.method() == Method::POST && path.starts_with(&format!("{api}/reviews/"));
    if review_write {
        let Some(role) = credential_role else {
            return StatusCode::FORBIDDEN.into_response();
        };
        req.extensions_mut().insert(boards::SharedRole(role));
        return protect(next.run(req).await);
    }
    if board_request {
        let Some(role) = credential_role else {
            return StatusCode::FORBIDDEN.into_response();
        };
        if req.method() == Method::POST
            && path != format!("{api}/presence")
            && (role == ArtifactRole::Viewer
                || (role == ArtifactRole::Commenter && path != api && !send_request))
        {
            return StatusCode::FORBIDDEN.into_response();
        }
        req.extensions_mut().insert(boards::SharedRole(role));
        return protect(next.run(req).await);
    }
    if req.method() != Method::GET {
        return StatusCode::NOT_FOUND.into_response();
    }
    if !has_token && !path.starts_with("/preview/") {
        return StatusCode::NOT_FOUND.into_response();
    }
    let Ok(board) = snapshot(&app, id).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    for review_id in board
        .objects
        .iter()
        .filter_map(|object| object.review.as_deref())
    {
        if path == format!("/api/reviews/{review_id}")
            && let Some(role) = credential_role
        {
            req.extensions_mut().insert(boards::SharedRole(role));
            return protect(next.run(req).await);
        }
        if path.starts_with("/preview/")
            && app
                .store
                .snapshot(review_id)
                .await
                .is_ok_and(|review| review.preview == path)
        {
            req.extensions_mut().insert(TailnetPreview);
            return protect(next.run(req).await);
        }
    }
    StatusCode::NOT_FOUND.into_response()
}
