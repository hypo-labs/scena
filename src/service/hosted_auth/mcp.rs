//! Streamable HTTP and OAuth run only on the authenticated app origin.
mod consent;
mod oauth;
use super::{HostedAuth, Principal, RateLimit, header_value, internal, random_token};
use crate::{
    service::hosted_access::mcp::{Caller, Tools},
    store::mcp as db,
};
use anyhow::{Result, ensure};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Request, State},
    http::{HeaderMap, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use rmcp::transport::streamable_http_server::{
    StreamableHttpServerConfig, StreamableHttpService, session::local::LocalSessionManager,
};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use url::Url;

const SCOPES: [&str; 8] = [
    "scena:read",
    "scena:write",
    "offline_access",
    "scena:canvas:read",
    "scena:canvas:write",
    "scena:submissions:read",
    "scena:submissions:write",
    "scena:placements:write",
];
const METHODS: [&str; 3] = ["none", "client_secret_basic", "client_secret_post"];
const DEFAULT_CALLBACKS: [&str; 2] = [
    "https://claude.ai/api/mcp/auth_callback",
    "https://chatgpt.com/connector_platform_oauth_redirect",
];

struct Gateway {
    app: Arc<HostedAuth>,
    resource: String,
    callbacks: Vec<String>,
    registrations: RateLimit,
    starts: RateLimit,
    exchanges: RateLimit,
    requests: RateLimit,
    pending: Mutex<HashMap<String, (Instant, consent::Pending)>>,
}
type Shared = Arc<Gateway>;

pub(super) async fn configured(app: Arc<HostedAuth>) -> Result<Router> {
    match std::env::var("SCENA_MCP").as_deref() {
        Ok("1") => (),
        Ok("0") | Err(std::env::VarError::NotPresent) => return Ok(Router::new()),
        _ => anyhow::bail!("SCENA_MCP must be 0 or 1"),
    }
    let callbacks: Vec<String> = match std::env::var("SCENA_MCP_REDIRECT_URIS") {
        Ok(list) => list.split(',').map(|s| s.trim().to_owned()).collect(),
        Err(std::env::VarError::NotPresent) => DEFAULT_CALLBACKS.map(String::from).to_vec(),
        Err(e) => return Err(e.into()),
    };
    let routes = router(app.clone(), callbacks.clone())?;
    db::enforce_callbacks(&app.store, &callbacks).await?;
    Ok(routes)
}

fn router(app: Arc<HostedAuth>, callbacks: Vec<String>) -> Result<Router> {
    for callback in &callbacks {
        let url = Url::parse(callback)?;
        ensure!(
            url.scheme() == "https"
                && url.host().is_some()
                && url.username().is_empty()
                && url.password().is_none()
                && url.query().is_none()
                && url.fragment().is_none()
                && url.as_str() == callback
                && !callback.contains('*')
                && callback.len() <= 512,
            "MCP redirects must be exact HTTPS URLs without credentials, queries or fragments"
        );
    }
    let config = StreamableHttpServerConfig::default()
        .with_legacy_session_mode(false)
        .with_json_response(true)
        .with_allowed_hosts([app.app_authority.clone()])
        .with_max_request_body_bytes(6 * 1024 * 1024)
        .enforce_origin_validation();
    let service: StreamableHttpService<Tools, LocalSessionManager> =
        StreamableHttpService::new(|| Ok(Tools), Default::default(), config);
    let gateway = Arc::new(Gateway {
        resource: format!("{}/mcp", app.app_origin),
        app,
        callbacks,
        registrations: RateLimit::new(8, Duration::from_secs(60)),
        starts: RateLimit::new(8, Duration::from_secs(1)),
        exchanges: RateLimit::new(24, Duration::from_secs(1)),
        requests: RateLimit::new(64, Duration::from_secs(1)),
        pending: Mutex::default(),
    });
    Ok(Router::new()
        .route_service("/mcp", service)
        .route_layer(middleware::from_fn_with_state(
            gateway.clone(),
            authenticate,
        ))
        .merge(
            Router::new()
                .route(
                    "/.well-known/oauth-protected-resource/mcp",
                    get(resource_metadata),
                )
                .route(
                    "/.well-known/oauth-protected-resource",
                    get(resource_metadata),
                )
                .route("/.well-known/oauth-authorization-server", get(metadata))
                .route("/oauth/register", post(oauth::register))
                .route("/oauth/authorize", get(consent::start))
                .route("/auth/mcp/{flow}", get(consent::show).post(consent::submit))
                .route(
                    "/auth/mcp",
                    get(consent::connections).post(consent::disconnect),
                )
                .route("/oauth/token", post(oauth::token))
                .route("/oauth/revoke", post(oauth::revoke))
                .layer(DefaultBodyLimit::max(8192))
                .with_state(gateway),
        ))
}

async fn resource_metadata(State(g): State<Shared>) -> Json<Value> {
    Json(
        json!({"resource":g.resource,"authorization_servers":[g.app.app_origin],
        "scopes_supported":SCOPES,"bearer_methods_supported":["header"]}),
    )
}

async fn metadata(State(g): State<Shared>) -> Json<Value> {
    let origin = &g.app.app_origin;
    Json(json!({"issuer":origin,
        "authorization_endpoint":format!("{origin}/oauth/authorize"),
        "token_endpoint":format!("{origin}/oauth/token"),
        "registration_endpoint":format!("{origin}/oauth/register"),
        "revocation_endpoint":format!("{origin}/oauth/revoke"),
        "authorization_response_iss_parameter_supported":true,
        "response_types_supported":["code"],"grant_types_supported":["authorization_code","refresh_token"],
        "code_challenge_methods_supported":["S256"],"scopes_supported":SCOPES,
        "token_endpoint_auth_methods_supported":METHODS,"revocation_endpoint_auth_methods_supported":METHODS}))
}

fn authorization<'a>(headers: &'a HeaderMap, scheme: &str) -> Option<&'a str> {
    let (kind, value) = header_value(headers, "authorization")?.split_once(' ')?;
    kind.eq_ignore_ascii_case(scheme)
        .then_some(value.trim_start_matches(' '))
}

async fn authenticate(
    State(g): State<Shared>,
    mut req: Request,
    next: Next,
) -> Result<Response, StatusCode> {
    let headers = req.headers();
    if headers.contains_key(header::ORIGIN) || headers.contains_key(header::COOKIE) {
        return Err(StatusCode::FORBIDDEN);
    }
    let challenge = |reason: &str| {
        let metadata = format!(
            "{}/.well-known/oauth-protected-resource/mcp",
            g.app.app_origin
        );
        // Advertise available scopes in discovery. A challenge cannot know the
        // client's registered scope ceiling or the user's consent decision.
        let value = format!(r#"Bearer resource_metadata="{metadata}"{reason}"#);
        (
            StatusCode::UNAUTHORIZED,
            [(header::WWW_AUTHENTICATE, value)],
        )
            .into_response()
    };
    let Some(token) = authorization(headers, "Bearer") else {
        return Ok(challenge(""));
    };
    if !g.requests.allow() {
        return Err(StatusCode::TOO_MANY_REQUESTS);
    }
    let Some((principal, scope)) = db::authenticate(&g.app.store, &g.resource, token)
        .await
        .map_err(internal)?
    else {
        return Ok(challenge(r#", error="invalid_token""#));
    };
    req.headers_mut().remove(header::AUTHORIZATION);
    let has = |name: &str| scope.split_whitespace().any(|s| s == name);
    req.extensions_mut().insert(Caller {
        app: g.app.clone(),
        principal,
        write: has("scena:write"),
        canvas_read: has("scena:canvas:read"),
        canvas_write: has("scena:canvas:write"),
        placement_write: has("scena:placements:write"),
        submissions_read: has("scena:submissions:read"),
        submissions_write: has("scena:submissions:write"),
    });
    Ok(next.run(req).await)
}

fn error(status: StatusCode, name: &'static str) -> Response {
    (status, Json(json!({"error":name}))).into_response()
}
fn invalid(name: &'static str) -> Response {
    error(StatusCode::BAD_REQUEST, name)
}
fn failed<E>(_: E) -> Response {
    error(StatusCode::INTERNAL_SERVER_ERROR, "server_error")
}
fn busy() -> Response {
    error(StatusCode::TOO_MANY_REQUESTS, "temporarily_unavailable")
}

fn scopes(request: &str) -> Option<String> {
    let requested = request.split_ascii_whitespace().collect::<Vec<_>>();
    (requested.contains(&"scena:read") && requested.iter().all(|s| SCOPES.contains(s))).then(|| {
        SCOPES
            .into_iter()
            .filter(|s| requested.contains(s))
            .collect::<Vec<_>>()
            .join(" ")
    })
}

#[cfg(test)]
mod tests;
