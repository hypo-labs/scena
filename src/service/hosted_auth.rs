mod administration;
mod oidc;
mod pages;

use super::{hosted_access::StreamSlots, rate_limit::RateLimit};

use crate::store::{
    Store,
    hosted_auth::{
        BROWSER_TTL, CredentialKind, HostedUser, LOGIN_TTL, PendingLogin, Principal, random_token,
        valid_token,
    },
};
use anyhow::{Context, Result, ensure};
use axum::{
    Form, Json, Router,
    extract::{DefaultBodyLimit, Path, Query, Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    middleware::{self, Next},
    response::{Html, IntoResponse, Redirect, Response},
    routing::{get, post},
};
use oidc::Provider;
use serde::{Deserialize, Serialize};
use std::{sync::Arc, time::Duration};
use subtle::ConstantTimeEq;
use tokio::net::TcpListener;
use url::Url;

pub(crate) use oidc::secure_http;
pub(crate) use pages::terminal_page;

pub(crate) const READY_MODE: &str = "x-scena-mode";
pub(crate) const READY_HOST_ROLE: &str = "x-scena-host-role";
pub(crate) const READY_VERSION: &str = "x-scena-version";

const SESSION_COOKIE: &str = "__Host-scena-session";
const LOGIN_COOKIE: &str = "__Host-scena-login";
const ADMISSION_COOKIE: &str = "__Host-scena-admission";
const CLI_COOKIE: &str = "__Host-scena-cli";
const CLI_CALLBACK_PATH: &str = "/auth/callback";
const CSRF_HEADER: &str = "x-scena-csrf";
const PREVIEW_CSP: &str = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'";

pub(crate) struct HostedAuth {
    pub(crate) store: Store,
    pub(crate) shutdown: tokio::sync::watch::Sender<bool>,
    pub(super) delivery_updates: tokio::sync::broadcast::Sender<String>,
    pub(super) submission_updates: tokio::sync::broadcast::Sender<String>,
    pub(crate) app_origin: String,
    pub(crate) preview_origin: String,
    pub(super) streams: StreamSlots,
    pub(super) board_presence: super::boards::PresenceRooms,
    app_authority: String,
    preview_authority: String,
    pub(super) theme: Arc<super::theme::Theme>,
    shell_csp: HeaderValue,
    pub(super) preview_csp: HeaderValue,
    providers: Vec<Provider>,
    browser_starts: RateLimit,
    cli_starts: RateLimit,
    cli_authorizations: RateLimit,
    callbacks: RateLimit,
    cli_exchanges: RateLimit,
}

impl HostedAuth {
    pub(crate) async fn new(
        store: Store,
        public_url: &str,
        preview_url: &str,
        config: &std::path::Path,
    ) -> Result<Self> {
        let mut app = Self::build(store, public_url, preview_url, super::theme::Theme::load()?)?;
        app.providers = Provider::load(config, &app.app_origin).await?;
        Ok(app)
    }

    fn build(
        store: Store,
        public_url: &str,
        preview_url: &str,
        theme: Arc<super::theme::Theme>,
    ) -> Result<Self> {
        let app = https_origin(public_url)?;
        let preview = https_origin(preview_url)?;
        ensure!(
            app.host() != preview.host(),
            "authenticated app and preview origins require different hosts"
        );
        let app_origin = app.origin().ascii_serialization();
        let preview_origin = preview.origin().ascii_serialization();
        let fonts = theme.font_sources();
        let shell_csp = format!("default-src 'none'; script-src 'self'; manifest-src 'self'; style-src 'self'; font-src {fonts}; img-src 'self' blob: data:; connect-src 'self'; frame-src {preview_origin}; base-uri 'none'; form-action 'self'; frame-ancestors 'none'").parse()?;
        let preview_csp = format!("{PREVIEW_CSP}; frame-ancestors {app_origin}").parse()?;
        Ok(Self {
            store,
            shutdown: tokio::sync::watch::channel(false).0,
            delivery_updates: tokio::sync::broadcast::channel(64).0,
            submission_updates: tokio::sync::broadcast::channel(64).0,
            providers: Vec::new(),
            theme,
            shell_csp,
            preview_csp,
            app_authority: authority(&app),
            preview_authority: authority(&preview),
            app_origin,
            preview_origin,
            streams: StreamSlots::default(),
            board_presence: super::boards::PresenceRooms::default(),
            browser_starts: RateLimit::new(12, Duration::from_secs(1)),
            cli_starts: RateLimit::new(8, Duration::from_secs(1)),
            cli_authorizations: RateLimit::new(8, Duration::from_secs(1)),
            callbacks: RateLimit::new(24, Duration::from_secs(1)),
            cli_exchanges: RateLimit::new(16, Duration::from_secs(1)),
        })
    }

    #[cfg(test)]
    pub(crate) fn test_app(store: Store, public_url: &str, preview_url: &str) -> Result<Arc<Self>> {
        Self::themed_test_app(store, public_url, preview_url, None)
    }

    #[cfg(test)]
    pub(crate) fn themed_test_app(
        store: Store,
        public_url: &str,
        preview_url: &str,
        theme_path: Option<&str>,
    ) -> Result<Arc<Self>> {
        let theme = theme_path
            .map(|path| super::theme::Theme::read(std::path::Path::new(path)))
            .transpose()?
            .unwrap_or_default();
        Ok(Arc::new(Self::build(
            store,
            public_url,
            preview_url,
            Arc::new(theme),
        )?))
    }

    pub(crate) async fn authenticate(
        &self,
        headers: &HeaderMap,
    ) -> Result<Option<Principal>, sqlx::Error> {
        if headers.contains_key(header::AUTHORIZATION) {
            let token = header_value(headers, header::AUTHORIZATION.as_str())
                .and_then(|value| value.strip_prefix("Bearer "));
            if let Some(token) = token.filter(|_| cookie(headers, SESSION_COOKIE).is_none()) {
                return self.store.hosted_principal(token, false).await;
            }
            return Ok(None);
        }
        match cookie(headers, SESSION_COOKIE) {
            Some(token) => self.store.hosted_principal(token, true).await,
            None => Ok(None),
        }
    }

    pub(crate) fn google_workspace(&self) -> bool {
        self.providers
            .iter()
            .any(|provider| provider.issuer() == "https://accounts.google.com")
    }

    pub(crate) fn verify_browser_write(&self, headers: &HeaderMap, principal: &Principal) -> bool {
        self.verify_browser_form(
            headers,
            principal,
            header_value(headers, CSRF_HEADER).unwrap_or(""),
        )
    }

    fn verify_browser_form(&self, headers: &HeaderMap, principal: &Principal, csrf: &str) -> bool {
        principal.kind == CredentialKind::Browser
            && self.same_origin(headers)
            && principal
                .csrf_token()
                .is_some_and(|expected| constant_eq(expected, csrf))
    }

    fn same_origin(&self, headers: &HeaderMap) -> bool {
        header_value(headers, header::ORIGIN.as_str()) == Some(self.app_origin.as_str())
    }

    fn provider(&self, id: &str) -> Option<&Provider> {
        self.providers.iter().find(|provider| provider.id == id)
    }
}

pub(crate) fn https_origin(raw: &str) -> Result<Url> {
    let url = Url::parse(raw).map_err(|_| anyhow::anyhow!("invalid hosted origin URL"))?;
    ensure!(
        url.scheme() == "https"
            && url.host().is_some()
            && url.username().is_empty()
            && url.password().is_none()
            && url.path() == "/"
            && url.query().is_none()
            && url.fragment().is_none(),
        "authenticated mode requires an HTTPS origin without credentials, path, query, or fragment"
    );
    Ok(url)
}

pub(crate) async fn inspect_oidc(config: &std::path::Path, app: &Url) -> Result<Vec<String>> {
    let providers = Provider::load(config, &app.origin().ascii_serialization()).await?;
    Ok(providers
        .iter()
        .map(|provider| provider.callback_url().to_owned())
        .collect())
}

fn authority(url: &Url) -> String {
    let host = url.host().unwrap();
    match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_string(),
    }
}

fn header_value<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    let mut values = headers.get_all(name).iter();
    let value = values.next()?.to_str().ok()?;
    values.next().is_none().then_some(value)
}

fn cookie<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    let mut values = headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|line| line.to_str().ok())
        .flat_map(|line| line.split(';'))
        .filter_map(|part| part.trim().split_once('='))
        .filter_map(|(key, value)| (key == name).then_some(value));
    let value = values.next()?;
    (values.next().is_none() && valid_token(value)).then_some(value)
}

fn set_cookie(response: &mut Response, name: &str, value: &str, ttl: i64) {
    response.headers_mut().append(
        header::SET_COOKIE,
        format!("{name}={value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age={ttl}")
            .parse()
            .expect("validated cookie value"),
    );
}

fn constant_eq(expected: &str, actual: &str) -> bool {
    bool::from(expected.as_bytes().ct_eq(actual.as_bytes()))
}

pub async fn serve_authenticated(
    listen: &str,
    store: Store,
    public_url: &str,
    preview_origin: &str,
    config: &std::path::Path,
) -> Result<()> {
    let app = Arc::new(HostedAuth::new(store, public_url, preview_origin, config).await?);
    let listener = TcpListener::bind(listen)
        .await
        .with_context(|| format!("binding authenticated listener on {listen}"))?;
    let mut terminate = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    let private = super::hosted_access::router(app.clone())
        .merge(super::hosted_publication::router(app.clone()));
    let shutdown = app.shutdown.clone();
    axum::serve(listener, protected_router(app, private))
        .with_graceful_shutdown(async move {
            tokio::select! {
                _ = tokio::signal::ctrl_c() => (),
                _ = terminate.recv() => (),
            }
            shutdown.send_replace(true);
        })
        .await?;
    Ok(())
}

pub(crate) fn protected_router(app: Arc<HostedAuth>, private: Router) -> Router {
    auth_router(app.clone())
        .merge(administration::router(app.clone()))
        .merge(private)
        .merge(super::submissions::authenticated(app.clone()))
        .merge(super::boards::authenticated(app.clone()))
        .layer(axum::Extension(app.theme.clone()))
        .layer(middleware::from_fn_with_state(app, admission))
}

pub(crate) fn auth_router(app: Arc<HostedAuth>) -> Router {
    Router::new()
        .route("/healthz", get(async || "ok"))
        .route("/readyz", get(ready))
        .route("/assets/{name}", get(super::asset))
        .route("/preview/embed-provider", get(super::canvas_embed::page))
        .route("/", get(shell))
        .route("/reviews/{id}", get(shell))
        .route("/boards/{id}", get(shell))
        .route(
            "/auth/login/{provider}",
            get(browser_start).head(reject_head),
        )
        .route("/auth/callback/{provider}", get(callback).head(reject_head))
        .route(
            "/auth/bootstrap",
            get(bootstrap_page).post(bootstrap_submit),
        )
        .route("/auth/invite/{token}", get(invite_page).post(invite_submit))
        .route("/administration", get(shell))
        .route("/auth/logout", post(browser_logout))
        .route("/auth/cli/{flow}", get(cli_page).post(cli_authorize))
        .route("/api/auth/session", get(session))
        .route("/api/auth/logout", post(logout))
        .route("/api/auth/cli/start", post(cli_start))
        .route("/api/auth/cli/exchange", post(cli_exchange))
        .layer(DefaultBodyLimit::max(4096))
        .with_state(app)
}

async fn ready(State(app): State<Arc<HostedAuth>>) -> Result<Response, StatusCode> {
    let mode: String = sqlx::query_scalar("SELECT mode FROM storage_mode WHERE id = 1")
        .fetch_one(app.store.pool())
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    if mode != "authenticated" {
        return Err(StatusCode::SERVICE_UNAVAILABLE);
    }
    Ok((
        [
            (READY_MODE, "authenticated"),
            (READY_VERSION, env!("CARGO_PKG_VERSION")),
        ],
        "ready",
    )
        .into_response())
}

async fn reject_head() -> StatusCode {
    StatusCode::METHOD_NOT_ALLOWED
}

enum LoginError {
    Status(StatusCode),
    RateLimited(i64),
}

impl From<StatusCode> for LoginError {
    fn from(status: StatusCode) -> Self {
        Self::Status(status)
    }
}

impl IntoResponse for LoginError {
    fn into_response(self) -> Response {
        match self {
            Self::Status(status) => status.into_response(),
            Self::RateLimited(retry_after) => (
                StatusCode::TOO_MANY_REQUESTS,
                [(header::RETRY_AFTER, retry_after.to_string())],
                "Try signing in again shortly.",
            )
                .into_response(),
        }
    }
}

fn check_rate(rate: &RateLimit) -> Result<(), LoginError> {
    if !rate.allow() {
        return Err(LoginError::RateLimited(1));
    }
    Ok(())
}

fn accept_pending<T>(result: PendingLogin<T>) -> Result<T, LoginError> {
    match result {
        PendingLogin::Created(value) => Ok(value),
        PendingLogin::AtCapacity { retry_after } => Err(LoginError::RateLimited(retry_after)),
    }
}

async fn admission(State(app): State<Arc<HostedAuth>>, request: Request, next: Next) -> Response {
    let (parts, body) = request.into_parts();
    let path = parts.uri.path();
    let host = header_value(&parts.headers, header::HOST.as_str());
    let matches = |authority: &str| {
        host.is_some_and(|host| host.eq_ignore_ascii_case(authority))
            && parts
                .uri
                .authority()
                .is_none_or(|value| value.as_str().eq_ignore_ascii_case(authority))
    };
    let csp = if parts.method == Method::GET && path == "/healthz" {
        &app.shell_csp
    } else if matches(&app.preview_authority) {
        if parts.method != Method::GET || (path != "/readyz" && !path.starts_with("/preview/")) {
            return StatusCode::NOT_FOUND.into_response();
        }
        &app.preview_csp
    } else if matches(&app.app_authority) {
        if path.starts_with("/preview/") {
            return StatusCode::NOT_FOUND.into_response();
        }
        if !parts.method.is_safe() && !path.starts_with("/auth/") && !path.starts_with("/api/auth/")
        {
            match app.authenticate(&parts.headers).await {
                Ok(Some(principal))
                    if principal.kind == CredentialKind::Browser
                        && !app.verify_browser_write(&parts.headers, &principal) =>
                {
                    return StatusCode::FORBIDDEN.into_response();
                }
                Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
                _ => {}
            }
        }
        &app.shell_csp
    } else {
        return StatusCode::FORBIDDEN.into_response();
    };
    let ready_host = (path == "/readyz").then(|| {
        if matches(&app.preview_authority) {
            "preview"
        } else {
            "app"
        }
    });
    let mut response = next.run(Request::from_parts(parts, body)).await;
    let ready = response.status() == StatusCode::OK;
    let headers = response.headers_mut();
    if let Some(role) = ready_host.filter(|_| ready) {
        headers.insert(READY_HOST_ROLE, HeaderValue::from_static(role));
    }
    headers.insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    headers
        .entry("referrer-policy")
        .or_insert(HeaderValue::from_static("no-referrer"));
    headers.insert("cache-control", HeaderValue::from_static("no-store"));
    headers
        .entry("content-security-policy")
        .or_insert_with(|| csp.clone());
    response
}

#[derive(Serialize)]
struct ProviderOption {
    id: String,
    label: String,
    login_url: String,
}

#[derive(Serialize)]
struct Session {
    authenticated: bool,
    providers: Vec<ProviderOption>,
    user: Option<HostedUser>,
    csrf_token: Option<String>,
    expires_at: Option<i64>,
    credential_id: Option<String>,
    setup_required: bool,
}

async fn session(
    State(app): State<Arc<HostedAuth>>,
    headers: HeaderMap,
) -> Result<Json<Session>, StatusCode> {
    let principal = app
        .authenticate(&headers)
        .await
        .map_err(internal)?
        .filter(|principal| principal.kind != CredentialKind::Automation);
    let user = match &principal {
        Some(principal) => Some(
            app.store
                .hosted_user(&principal.user_id)
                .await
                .map_err(internal)?,
        ),
        None => None,
    };
    let providers = app
        .providers
        .iter()
        .map(|provider| ProviderOption {
            id: provider.id.clone(),
            label: provider.label.clone(),
            login_url: format!("/auth/login/{}", provider.id),
        })
        .collect();
    Ok(Json(Session {
        authenticated: principal.is_some(),
        providers,
        user,
        csrf_token: principal
            .as_ref()
            .and_then(Principal::csrf_token)
            .map(str::to_owned),
        expires_at: principal.as_ref().map(|principal| principal.expires_at),
        credential_id: principal.map(|principal| principal.credential_id),
        setup_required: !sqlx::query_scalar::<_, crate::store::backend::Flag>(
            "SELECT EXISTS(SELECT 1 FROM hosted_users WHERE instance_admin=1 AND disabled=0)",
        )
        .fetch_one(app.store.pool())
        .await
        .map_err(internal)?
        .0,
    }))
}

async fn shell(State(app): State<Arc<HostedAuth>>) -> Html<String> {
    super::hosted::shell_html("authenticated", &app.preview_origin, &app.theme)
}

fn form_page(
    theme: &super::theme::Theme,
    heading: &str,
    emphasis: &str,
    description: &str,
    content: &str,
) -> Response {
    // Same-origin form navigation must keep its Origin header for CSRF validation.
    (
        [(header::REFERRER_POLICY, "same-origin")],
        pages::page(theme, heading, emphasis, description, content),
    )
        .into_response()
}

pub(super) fn escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn safe_return(value: Option<&str>) -> String {
    let Some(value) = value else {
        return "/".into();
    };
    let path = value.split(['?', '#']).next().unwrap_or_default();
    if value.len() > 2048 || value.chars().any(char::is_control) || value.contains('\\') {
        return "/".into();
    }
    if path == "/"
        || path == "/administration"
        || path
            .strip_prefix("/reviews/")
            .or_else(|| path.strip_prefix("/boards/"))
            .is_some_and(|id| {
                !id.is_empty()
                    && id
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
            })
    {
        return value.to_owned();
    }
    "/".into()
}

fn login_failure(app: &HostedAuth, path: Option<&str>, description: &str) -> Html<String> {
    if let Some(path) = path.filter(|path| path.starts_with("/auth/cli/")) {
        return pages::page(
            &app.theme,
            "Sign-in",
            "failed",
            description,
            &pages::action_link(path, "Return to CLI sign-in", true),
        );
    }
    if app.providers.is_empty() {
        return pages::page(
            &app.theme,
            "Sign-in",
            "unavailable",
            "Ask your Scena administrator to configure sign-in.",
            "",
        );
    }
    let query = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("return_to", path.unwrap_or("/"))
        .finish();
    let options = app
        .providers
        .iter()
        .enumerate()
        .map(|(index, provider)| {
            pages::action_link(
                &format!("/auth/login/{}?{query}", provider.id),
                &format!("Continue with {}", provider.label),
                index == 0,
            )
        })
        .collect::<String>();
    pages::page(&app.theme, "Sign-in", "failed", description, &options)
}

fn browser_login_error(app: &HostedAuth, error: LoginError, path: Option<&str>) -> Response {
    match error {
        LoginError::Status(status) => {
            (status, login_failure(app, path, "Try signing in again.")).into_response()
        }
        LoginError::RateLimited(retry_after) => (
            StatusCode::TOO_MANY_REQUESTS,
            [(header::RETRY_AFTER, retry_after.to_string())],
            login_failure(app, path, "Wait a moment before signing in again."),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
struct ReturnPath {
    return_to: Option<String>,
}

async fn browser_start(
    State(app): State<Arc<HostedAuth>>,
    Path(provider): Path<String>,
    Query(path): Query<ReturnPath>,
) -> Response {
    let return_to = safe_return(path.return_to.as_deref());
    if let Err(error) = check_rate(&app.browser_starts) {
        return browser_login_error(&app, error, Some(&return_to));
    }
    start_login(&app, &provider, return_to.clone(), None, None)
        .await
        .unwrap_or_else(|error| browser_login_error(&app, error, Some(&return_to)))
}

async fn start_login(
    app: &HostedAuth,
    id: &str,
    return_to: String,
    cli_flow: Option<String>,
    admission: Option<String>,
) -> Result<Response, LoginError> {
    let provider = app.provider(id).ok_or(StatusCode::NOT_FOUND)?;
    let browser = random_token().map_err(internal)?;
    let cli = cli_flow.is_some();
    let form_navigation = cli || admission.is_some();
    let (url, state, mut login) = provider.authorize(return_to, cli_flow).await;
    login.admission = admission;
    let stored = app
        .store
        .create_oidc_login(state.secret(), &browser, id, &login)
        .await
        .map_err(internal)?;
    accept_pending(stored)?;
    // Form submissions inherit the same-origin form CSP across redirects.
    // Start a new navigation before leaving for the provider.
    let mut response = if form_navigation {
        (
            [("refresh", format!("0; url={url}"))],
            pages::page(
                &app.theme,
                "Signing in to the",
                if cli { "Scena CLI" } else { "Scena instance" },
                "If your browser doesn’t redirect you, continue below.",
                &pages::action_link(url.as_str(), "Continue to sign in", true),
            ),
        )
            .into_response()
    } else {
        Redirect::to(url.as_str()).into_response()
    };
    set_cookie(&mut response, LOGIN_COOKIE, &browser, LOGIN_TTL);
    Ok(response)
}

#[derive(Deserialize)]
struct ProviderCallback {
    state: Option<String>,
    code: Option<String>,
    error: Option<String>,
    iss: Option<String>,
}

async fn callback(
    State(app): State<Arc<HostedAuth>>,
    Path(id): Path<String>,
    Query(callback): Query<ProviderCallback>,
    headers: HeaderMap,
) -> Response {
    if let Err(error) = check_rate(&app.callbacks) {
        return browser_login_error(&app, error, None);
    }
    match finish_login(&app, &id, callback, &headers).await {
        Ok(mut response) => {
            set_cookie(&mut response, LOGIN_COOKIE, "", 0);
            response
        }
        Err((status, path)) => {
            let html = if status == StatusCode::FORBIDDEN {
                pages::page(
                    &app.theme,
                    "Access",
                    "required",
                    "This account cannot sign in to Scena. Ask your administrator for an invitation or check your invitation and sign-in account.",
                    &pages::action_link("/", &format!("Return to {}", app.theme.name()), true),
                )
            } else {
                login_failure(&app, path.as_deref(), "Try signing in again.")
            };
            let mut response = (status, html).into_response();
            if path.is_some() {
                set_cookie(&mut response, LOGIN_COOKIE, "", 0);
            }
            response
        }
    }
}

async fn finish_login(
    app: &HostedAuth,
    id: &str,
    callback: ProviderCallback,
    headers: &HeaderMap,
) -> Result<Response, (StatusCode, Option<String>)> {
    let invalid = || (StatusCode::BAD_REQUEST, None);
    let provider = app.provider(id).ok_or_else(invalid)?;
    let state = callback
        .state
        .as_deref()
        .filter(|state| state.len() <= 256)
        .ok_or_else(invalid)?;
    let browser = cookie(headers, LOGIN_COOKIE).ok_or_else(invalid)?;
    let login = app
        .store
        .take_oidc_login(state, browser, id)
        .await
        .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, None))?
        .ok_or_else(invalid)?;
    let return_to = login.return_to;
    let reject = || (StatusCode::BAD_REQUEST, Some(return_to.clone()));
    if callback.error.is_some() || !provider.accepts_response_issuer(callback.iss.as_deref()) {
        return Err(reject());
    }
    let code = callback
        .code
        .filter(|code| !code.is_empty() && code.len() <= 4096)
        .ok_or_else(reject)?;
    let identity = provider
        .identity(code, login.nonce, login.verifier)
        .await
        .map_err(|_| reject())?;
    let completion = app
        .store
        .complete_oidc_login(
            identity,
            login.cli_flow.as_deref(),
            cookie(headers, SESSION_COOKIE),
            id,
            login.admission.as_deref(),
        )
        .await
        .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, Some(return_to.clone())))?
        .ok_or_else(|| (StatusCode::FORBIDDEN, Some(return_to.clone())))?;
    if let Some((destination, code)) = completion.cli_redirect {
        let mut destination = loopback_callback(&destination).ok_or_else(reject)?;
        destination
            .query_pairs_mut()
            .append_pair("code", &code)
            .append_pair("flow", login.cli_flow.as_deref().unwrap());
        return Ok(Redirect::to(destination.as_str()).into_response());
    }
    let mut response = Redirect::to(&return_to).into_response();
    if let Some(token) = completion.browser_token {
        set_cookie(&mut response, SESSION_COOKIE, &token, BROWSER_TTL);
    }
    Ok(response)
}

fn internal<E>(_: E) -> StatusCode {
    StatusCode::INTERNAL_SERVER_ERROR
}

async fn logout(
    State(app): State<Arc<HostedAuth>>,
    headers: HeaderMap,
) -> Result<Response, StatusCode> {
    let principal = app
        .authenticate(&headers)
        .await
        .map_err(internal)?
        .ok_or(StatusCode::UNAUTHORIZED)?;
    if principal.kind == CredentialKind::Automation
        || (principal.kind == CredentialKind::Browser
            && !app.verify_browser_write(&headers, &principal))
        || (principal.kind == CredentialKind::Cli && headers.contains_key(header::ORIGIN))
    {
        return Err(StatusCode::FORBIDDEN);
    }
    app.store
        .revoke_credential(&principal.credential_id)
        .await
        .map_err(internal)?;
    app.board_presence.notify_access();
    let mut response = StatusCode::NO_CONTENT.into_response();
    if principal.kind == CredentialKind::Browser {
        set_cookie(&mut response, SESSION_COOKIE, "", 0);
    }
    Ok(response)
}

#[derive(Deserialize)]
struct CsrfForm {
    csrf: String,
}

async fn browser_logout(
    State(app): State<Arc<HostedAuth>>,
    headers: HeaderMap,
    Form(form): Form<CsrfForm>,
) -> Result<Response, StatusCode> {
    let principal = app
        .authenticate(&headers)
        .await
        .map_err(internal)?
        .ok_or(StatusCode::UNAUTHORIZED)?;
    if !app.verify_browser_form(&headers, &principal, &form.csrf) {
        return Err(StatusCode::FORBIDDEN);
    }
    app.store
        .revoke_credential(&principal.credential_id)
        .await
        .map_err(internal)?;
    app.board_presence.notify_access();
    let mut response = Redirect::to("/").into_response();
    set_cookie(&mut response, SESSION_COOKIE, "", 0);
    Ok(response)
}

async fn bootstrap_page(State(app): State<Arc<HostedAuth>>) -> Result<Response, StatusCode> {
    admission_form(&app, true, None)
}

async fn invite_page(
    State(app): State<Arc<HostedAuth>>,
    Path(token): Path<String>,
) -> Result<Response, StatusCode> {
    match invite_provider(&app, &token).await {
        Ok((provider, _)) => admission_form(&app, false, Some(&provider)),
        Err(StatusCode::NOT_FOUND) => Ok(invite_unavailable(&app)),
        Err(status) => Err(status),
    }
}

fn invite_unavailable(app: &HostedAuth) -> Response {
    (StatusCode::NOT_FOUND, pages::page(&app.theme, "Invitation", "unavailable",
        "This invitation may have expired, been revoked, or already been used. Ask your administrator for a new link.",
        &pages::action_link("/", &format!("Return to {}",app.theme.name()), true))).into_response()
}

async fn invite_provider(app: &HostedAuth, token: &str) -> Result<(String, String), StatusCode> {
    if !valid_token(token) {
        return Err(StatusCode::NOT_FOUND);
    }
    let (provider, review): (String, Option<String>) = sqlx::query_as(
        "SELECT provider,review FROM hosted_admission_invites WHERE digest=$1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at>unixepoch()"
    ).bind(crate::store::admission::invite_proof(token).strip_prefix("invite:").unwrap())
        .fetch_optional(app.store.pool()).await.map_err(internal)?.ok_or(StatusCode::NOT_FOUND)?;
    Ok((
        provider,
        review
            .map(|id| format!("/reviews/{id}"))
            .unwrap_or_else(|| "/".into()),
    ))
}

fn admission_form(
    app: &HostedAuth,
    bootstrap: bool,
    provider: Option<&str>,
) -> Result<Response, StatusCode> {
    let csrf = random_token().map_err(internal)?;
    let options = app
        .providers
        .iter()
        .filter(|p| provider.is_none_or(|id| p.id == id))
        .enumerate()
        .map(|(index, p)| pages::provider_button(&p.id, &p.label, index == 0))
        .collect::<String>();
    let field = if bootstrap {
        r#"<label for="bootstrap-code">Bootstrap code</label><input id="bootstrap-code" class="access-gate-field" type="password" name="token" required autocomplete="off">"#
    } else {
        ""
    };
    let mut response = form_page(
        &app.theme,
        if bootstrap { "Set up the" } else { "You're" },
        if bootstrap {
            "administrator"
        } else {
            "invited"
        },
        if bootstrap {
            "Enter the one-time code from your server, then sign in with your administrator account."
        } else {
            "Sign in using the account your administrator invited."
        },
        &format!(
            r#"<form method="post"><input type="hidden" name="csrf" value="{csrf}">{field}{options}</form>"#
        ),
    );
    set_cookie(&mut response, ADMISSION_COOKIE, &csrf, LOGIN_TTL);
    Ok(response)
}

#[derive(Deserialize)]
struct AdmissionForm {
    csrf: String,
    provider: String,
    token: Option<String>,
}

async fn bootstrap_submit(
    State(app): State<Arc<HostedAuth>>,
    headers: HeaderMap,
    Form(form): Form<AdmissionForm>,
) -> Result<Response, StatusCode> {
    let token = form
        .token
        .as_deref()
        .filter(|token| valid_token(token))
        .ok_or(StatusCode::BAD_REQUEST)?;
    admission_start(
        &app,
        &headers,
        &form,
        crate::store::admission::bootstrap_proof(token),
        "/".into(),
    )
    .await
}

async fn invite_submit(
    State(app): State<Arc<HostedAuth>>,
    Path(token): Path<String>,
    headers: HeaderMap,
    Form(form): Form<AdmissionForm>,
) -> Result<Response, StatusCode> {
    let (provider, return_to) = match invite_provider(&app, &token).await {
        Ok(invite) => invite,
        Err(StatusCode::NOT_FOUND) => return Ok(invite_unavailable(&app)),
        Err(status) => return Err(status),
    };
    if provider != form.provider {
        return Err(StatusCode::FORBIDDEN);
    }
    admission_start(
        &app,
        &headers,
        &form,
        crate::store::admission::invite_proof(&token),
        return_to,
    )
    .await
}

async fn admission_start(
    app: &HostedAuth,
    headers: &HeaderMap,
    form: &AdmissionForm,
    proof: String,
    return_to: String,
) -> Result<Response, StatusCode> {
    if !app.same_origin(headers)
        || !cookie(headers, ADMISSION_COOKIE)
            .is_some_and(|expected| constant_eq(expected, &form.csrf))
    {
        return Err(StatusCode::FORBIDDEN);
    }
    if let Err(error) = check_rate(&app.browser_starts) {
        return Ok(browser_login_error(app, error, None));
    }
    let mut response = start_login(app, &form.provider, return_to, None, Some(proof))
        .await
        .unwrap_or_else(|error| browser_login_error(app, error, None));
    set_cookie(&mut response, ADMISSION_COOKIE, "", 0);
    Ok(response)
}

pub(crate) fn loopback_callback(raw: &str) -> Option<Url> {
    let url = Url::parse(raw).ok()?;
    (url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.port().is_some_and(|port| port > 0)
        && url.path() == CLI_CALLBACK_PATH
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
        && url.as_str() == raw)
        .then_some(url)
}

#[derive(Deserialize)]
struct CliStart {
    callback: String,
    challenge: String,
}

#[derive(Serialize)]
struct CliStartResult {
    flow: String,
}

async fn cli_start(
    State(app): State<Arc<HostedAuth>>,
    headers: HeaderMap,
    Json(input): Json<CliStart>,
) -> Result<Json<CliStartResult>, LoginError> {
    if headers.contains_key(header::ORIGIN)
        || !valid_token(&input.challenge)
        || loopback_callback(&input.callback).is_none()
    {
        return Err(StatusCode::BAD_REQUEST.into());
    }
    check_rate(&app.cli_starts)?;
    let stored = app
        .store
        .create_cli_login(&input.callback, &input.challenge)
        .await
        .map_err(internal)?;
    Ok(Json(CliStartResult {
        flow: accept_pending(stored)?,
    }))
}

fn cli_expired(app: &HostedAuth) -> Response {
    (
        StatusCode::NOT_FOUND,
        pages::page(
            &app.theme,
            "Sign-in",
            "expired",
            "Start a new sign-in from your terminal.",
            "",
        ),
    )
        .into_response()
}

async fn cli_page(
    State(app): State<Arc<HostedAuth>>,
    Path(flow): Path<String>,
) -> Result<Response, StatusCode> {
    if !valid_token(&flow) || !app.store.cli_login_pending(&flow).await.map_err(internal)? {
        return Ok(cli_expired(&app));
    }
    let csrf = random_token().map_err(internal)?;
    let mut response = if app.providers.is_empty() {
        form_page(
            &app.theme,
            "Sign-in",
            "unavailable",
            "Ask your Scena administrator to configure sign-in.",
            "",
        )
    } else {
        let options = app
            .providers
            .iter()
            .enumerate()
            .map(|(index, provider)| {
                pages::provider_button(&provider.id, &provider.label, index == 0)
            })
            .collect::<String>();
        form_page(
            &app.theme,
            "Sign in to the",
            "Scena CLI",
            "Continue only if you started this sign-in from your terminal.",
            &format!(
                r#"<form method="post"><input type="hidden" name="csrf" value="{csrf}">{options}</form>"#
            ),
        )
    };
    set_cookie(&mut response, CLI_COOKIE, &csrf, LOGIN_TTL);
    Ok(response)
}

#[derive(Deserialize)]
struct CliAuthForm {
    csrf: String,
    provider: String,
}

async fn cli_authorize(
    State(app): State<Arc<HostedAuth>>,
    Path(flow): Path<String>,
    headers: HeaderMap,
    Form(form): Form<CliAuthForm>,
) -> Result<Response, StatusCode> {
    if !app.same_origin(&headers)
        || !cookie(&headers, CLI_COOKIE).is_some_and(|expected| constant_eq(expected, &form.csrf))
    {
        return Err(StatusCode::FORBIDDEN);
    }
    if !valid_token(&flow) || !app.store.cli_login_pending(&flow).await.map_err(internal)? {
        return Ok(cli_expired(&app));
    }
    let return_to = format!("/auth/cli/{flow}");
    if let Err(error) = check_rate(&app.cli_authorizations) {
        return Ok(browser_login_error(&app, error, Some(&return_to)));
    }
    let mut response =
        match start_login(&app, &form.provider, return_to.clone(), Some(flow), None).await {
            Ok(response) => response,
            Err(error) => return Ok(browser_login_error(&app, error, Some(&return_to))),
        };
    set_cookie(&mut response, CLI_COOKIE, "", 0);
    Ok(response)
}

#[derive(Deserialize)]
struct CliExchange {
    flow: String,
    code: String,
    verifier: String,
}

#[derive(Serialize)]
struct CliCredential {
    token: String,
}

async fn cli_exchange(
    State(app): State<Arc<HostedAuth>>,
    headers: HeaderMap,
    Json(input): Json<CliExchange>,
) -> Result<Json<CliCredential>, LoginError> {
    if headers.contains_key(header::ORIGIN)
        || ![&input.flow, &input.code, &input.verifier]
            .into_iter()
            .all(|value| valid_token(value))
    {
        return Err(StatusCode::BAD_REQUEST.into());
    }
    check_rate(&app.cli_exchanges)?;
    let token = app
        .store
        .exchange_cli_login(&input.flow, &input.code, &input.verifier)
        .await
        .map_err(internal)?
        .ok_or(StatusCode::UNAUTHORIZED)?;
    Ok(Json(CliCredential { token }))
}

#[cfg(test)]
mod tests;
