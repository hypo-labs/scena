use super::*;
use crate::{
    service::hosted_auth::{SESSION_COOKIE, protected_router, secure_http},
    store::{Store, hosted_auth},
};
use axum::http::Method;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use reqwest::{Client, RequestBuilder, Response, redirect::Policy};
use sha2::{Digest, Sha256};
use tokio::{net::TcpListener, task::JoinHandle};

const APP: &str = "https://app.example.test";
const HOST: &str = "app.example.test";
const PREVIEW: &str = "https://preview.example.test";
const PREVIEW_HOST: &str = "preview.example.test";
const RESOURCE: &str = "https://app.example.test/mcp";
const CALLBACK: &str = "https://client.example.test/oauth/callback";
const VERIFIER: &str = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const STATE: &str = "test & state=1";

struct Browser {
    cookie: String,
    csrf: String,
}

struct Fixture {
    _dir: tempfile::TempDir,
    server: JoinHandle<()>,
    base: String,
    http: Client,
    owner: Browser,
    other: Browser,
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.server.abort();
    }
}

impl Fixture {
    async fn new(enabled: bool) -> Self {
        let dir = tempfile::tempdir().unwrap();
        hosted_auth::init(dir.path()).await.unwrap();
        let store = Store::open_protected(dir.path()).await.unwrap();
        store.init_access().await.unwrap();
        let browser = async |user: &str| {
            sqlx::query("INSERT INTO hosted_users(id,issuer,subject,display_name) VALUES($1,'https://issuer.example.test',$1,$1)")
                .bind(user).execute(store.pool()).await.unwrap();
            let token = random_token().unwrap();
            sqlx::query("INSERT INTO hosted_credentials(id,user_id,kind,digest,expires_at) VALUES($1,$1,'browser',$2,unixepoch()+3600)")
                .bind(user).bind(hosted_auth::credential_digest(&token))
                .execute(store.pool()).await.unwrap();
            let principal = store.hosted_principal(&token, true).await.unwrap().unwrap();
            Browser {
                cookie: format!("{SESSION_COOKIE}={token}"),
                csrf: principal.csrf_token().unwrap().to_owned(),
            }
        };
        let owner = browser("owner").await;
        let other = browser("other").await;
        let app = HostedAuth::test_app(store, APP, PREVIEW).unwrap();
        let private = if enabled {
            router(app.clone(), vec![CALLBACK.into()]).unwrap()
        } else {
            configured(app.clone()).await.unwrap()
        };
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            axum::serve(listener, protected_router(app, private))
                .await
                .unwrap();
        });
        secure_http(None).unwrap();
        let http = Client::builder()
            .no_proxy()
            .redirect(Policy::none())
            .timeout(Duration::from_secs(10))
            .build()
            .unwrap();
        Self {
            _dir: dir,
            server,
            base,
            http,
            owner,
            other,
        }
    }

    fn request(&self, method: Method, path: &str) -> RequestBuilder {
        self.on_host(method, path, HOST)
    }

    fn on_host(&self, method: Method, path: &str, host: &str) -> RequestBuilder {
        self.http
            .request(method, format!("{}{path}", self.base))
            .header(header::HOST, host)
    }

    fn registration(&self, redirect: &str, method: &str) -> RequestBuilder {
        self.request(Method::POST, "/oauth/register").json(&json!({
            "redirect_uris": [redirect], "token_endpoint_auth_method": method,
            "grant_types": ["authorization_code", "refresh_token"], "response_types": ["code"]
        }))
    }

    async fn register(&self, method: &str) -> Value {
        let response = self.registration(CALLBACK, method).send().await.unwrap();
        assert_eq!(response.status(), StatusCode::CREATED);
        let client: Value = response.json().await.unwrap();
        assert_eq!(client["token_endpoint_auth_method"], method);
        assert_eq!(client["redirect_uris"], json!([CALLBACK]));
        client
    }

    fn authorize(
        &self,
        client: &str,
        scope: &str,
        resource: &str,
        redirect: &str,
        method: &str,
    ) -> RequestBuilder {
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(VERIFIER.as_bytes()));
        let query = encoded(&[
            ("client_id", client),
            ("scope", scope),
            ("redirect_uri", redirect),
            ("response_type", "code"),
            ("state", STATE),
            ("resource", resource),
            ("code_challenge", &challenge),
            ("code_challenge_method", method),
        ]);
        self.request(Method::GET, &format!("/oauth/authorize?{query}"))
    }

    async fn start(&self, client: &str, scope: &str) -> String {
        let response = self
            .authorize(client, scope, RESOURCE, CALLBACK, "S256")
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::SEE_OTHER);
        let flow = response.headers()[header::LOCATION].to_str().unwrap();
        assert!(flow.starts_with("/auth/mcp/"));
        flow.to_owned()
    }

    async fn decide(&self, flow: &str, decision: &str) -> HashMap<String, String> {
        let response = form(
            self.request(Method::POST, flow)
                .header(header::COOKIE, &self.owner.cookie)
                .header(header::ORIGIN, APP),
            &[("csrf", &self.owner.csrf), ("decision", decision)],
        )
        .send()
        .await
        .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        assert_eq!(response.headers()[header::REFERRER_POLICY], "no-referrer");
        let url = Url::parse(
            response.headers()["refresh"]
                .to_str()
                .unwrap()
                .strip_prefix("0; url=")
                .unwrap(),
        )
        .unwrap();
        assert_eq!(
            url.origin().ascii_serialization(),
            "https://client.example.test"
        );
        assert_eq!(url.path(), "/oauth/callback");
        let params: HashMap<_, _> = url.query_pairs().into_owned().collect();
        assert_eq!(params["state"], STATE);
        assert_eq!(params["iss"], APP);
        params
    }

    fn redeem(
        &self,
        code: &str,
        verifier: &str,
        resource: &str,
        credentials: &[(&str, &str)],
    ) -> RequestBuilder {
        let mut fields = vec![
            ("grant_type", "authorization_code"),
            ("code", code),
            ("code_verifier", verifier),
            ("redirect_uri", CALLBACK),
            ("resource", resource),
        ];
        fields.extend_from_slice(credentials);
        form(self.request(Method::POST, "/oauth/token"), &fields)
    }

    fn refresh(&self, token: &str, credentials: &[(&str, &str)]) -> RequestBuilder {
        let mut fields = vec![
            ("grant_type", "refresh_token"),
            ("refresh_token", token),
            ("resource", RESOURCE),
        ];
        fields.extend_from_slice(credentials);
        form(self.request(Method::POST, "/oauth/token"), &fields)
    }

    fn tools(&self, token: &str, method: &str, params: Value) -> RequestBuilder {
        self.request(Method::POST, "/mcp")
            .header(header::AUTHORIZATION, format!("bearer {token}"))
            .header(header::ACCEPT, "application/json, text/event-stream")
            .header("mcp-protocol-version", "2025-11-25")
            .json(&json!({"jsonrpc":"2.0", "id":1, "method":method, "params":params}))
    }
}

fn encoded(fields: &[(&str, &str)]) -> String {
    url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs(fields)
        .finish()
}

fn form(request: RequestBuilder, fields: &[(&str, &str)]) -> RequestBuilder {
    request
        .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .body(encoded(fields))
}

async fn error_is(response: Response, status: StatusCode, error: &str) {
    assert_eq!(response.status(), status);
    assert_eq!(response.json::<Value>().await.unwrap()["error"], error);
}

fn string<'a>(value: &'a Value, field: &str) -> &'a str {
    value[field].as_str().unwrap()
}

async fn token_response(response: Response) -> Value {
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    let tokens: Value = response.json().await.unwrap();
    assert_eq!(tokens["token_type"], "Bearer");
    assert_eq!(tokens["expires_in"], 3600);
    assert!(!string(&tokens, "access_token").is_empty());
    tokens
}

const ROUTES: &[(Method, &str)] = &[
    (Method::POST, "/mcp"),
    (Method::GET, "/.well-known/oauth-protected-resource/mcp"),
    (Method::GET, "/.well-known/oauth-protected-resource"),
    (Method::GET, "/.well-known/oauth-authorization-server"),
    (Method::POST, "/oauth/register"),
    (Method::GET, "/oauth/authorize"),
    (Method::POST, "/oauth/token"),
    (Method::POST, "/oauth/revoke"),
    (Method::GET, "/auth/mcp"),
    (Method::POST, "/auth/mcp"),
    (Method::GET, "/auth/mcp/fixture"),
    (Method::POST, "/auth/mcp/fixture"),
];

#[tokio::test]
async fn disabled_by_default_and_preview_origin_exposes_no_mcp_routes() {
    // Avoid changing process-wide environment while other tests are executing.
    if std::env::var_os("SCENA_MCP").is_some() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "service::hosted_auth::mcp::tests::disabled_by_default_and_preview_origin_exposes_no_mcp_routes"])
            .env_remove("SCENA_MCP")
            .output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stdout)
        );
        return;
    }
    let disabled = Fixture::new(false).await;
    let enabled = Fixture::new(true).await;
    for (method, path) in ROUTES {
        for (fixture, host) in [(&disabled, HOST), (&enabled, PREVIEW_HOST)] {
            let response = fixture
                .on_host(method.clone(), path, host)
                .send()
                .await
                .unwrap();
            assert_eq!(
                response.status(),
                StatusCode::NOT_FOUND,
                "{host} {method} {path}"
            );
        }
    }
    let response = enabled.request(Method::POST, "/mcp").send().await.unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    assert!(
        response.headers()[header::WWW_AUTHENTICATE]
            .to_str()
            .unwrap()
            .contains(&format!("{APP}/.well-known/oauth-protected-resource/mcp"))
    );
    let resource: Value = enabled
        .request(Method::GET, "/.well-known/oauth-protected-resource/mcp")
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(resource["resource"], RESOURCE);
    assert_eq!(resource["authorization_servers"], json!([APP]));
    let metadata: Value = enabled
        .request(Method::GET, "/.well-known/oauth-authorization-server")
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(metadata["issuer"], APP);
    assert_eq!(
        metadata["authorization_response_iss_parameter_supported"],
        true
    );
    assert_eq!(
        metadata["code_challenge_methods_supported"],
        json!(["S256"])
    );
}

#[tokio::test]
async fn registration_and_authorization_reject_unlisted_redirects_pkce_scope_and_resource() {
    let fixture = Fixture::new(true).await;
    for redirect in [
        "http://client.example.test/oauth/callback",
        "https://extra.client.example.test/oauth/callback",
        "https://client.example.test/oauth/callback/",
        "https://client.example.test/oauth/callback?next=https://evil.example.test",
        "https://client.example.test/oauth/callback#fragment",
        "https://client.example.test@evil.example.test/oauth/callback",
    ] {
        error_is(
            fixture.registration(redirect, "none").send().await.unwrap(),
            StatusCode::BAD_REQUEST,
            "invalid_redirect_uri",
        )
        .await;
    }
    error_is(
        fixture
            .registration(CALLBACK, "private_key_jwt")
            .send()
            .await
            .unwrap(),
        StatusCode::BAD_REQUEST,
        "invalid_client_metadata",
    )
    .await;
    let client = fixture.register("none").await;
    assert!(client.get("client_secret").is_none());
    let id = string(&client, "client_id");
    for (scope, resource, redirect, method, error) in [
        (
            "scena:read",
            RESOURCE,
            "https://evil.example.test/",
            "S256",
            "invalid_request",
        ),
        ("scena:read", RESOURCE, CALLBACK, "plain", "invalid_request"),
        (
            "scena:read",
            "https://wrong.example.test/mcp",
            CALLBACK,
            "S256",
            "invalid_target",
        ),
        ("scena:admin", RESOURCE, CALLBACK, "S256", "invalid_scope"),
        ("scena:write", RESOURCE, CALLBACK, "S256", "invalid_scope"),
    ] {
        let response = fixture
            .authorize(id, scope, resource, redirect, method)
            .send()
            .await
            .unwrap();
        assert!(!response.headers().contains_key(header::LOCATION));
        error_is(response, StatusCode::BAD_REQUEST, error).await;
    }
}

#[tokio::test]
async fn browser_consent_requires_cookie_same_origin_and_csrf_and_supports_denial() {
    let fixture = Fixture::new(true).await;
    let client = fixture.register("none").await;
    let flow = fixture
        .start(
            string(&client, "client_id"),
            "scena:read scena:write offline_access",
        )
        .await;
    let signed_out = fixture
        .request(Method::GET, &flow)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(signed_out.contains("Sign in to review MCP access"));
    assert!(!signed_out.contains("Allow access"));
    let page = fixture
        .request(Method::GET, &flow)
        .header(header::COOKIE, &fixture.owner.cookie)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    for text in [
        CALLBACK,
        "Allow read only",
        "Allow access",
        "Deny",
        &fixture.owner.csrf,
    ] {
        assert!(page.contains(text), "missing {text}");
    }
    for (cookie, origin, csrf) in [
        (None, Some(APP), fixture.owner.csrf.as_str()),
        (
            Some(&fixture.owner.cookie),
            None,
            fixture.owner.csrf.as_str(),
        ),
        (
            Some(&fixture.owner.cookie),
            Some(PREVIEW),
            fixture.owner.csrf.as_str(),
        ),
        (Some(&fixture.owner.cookie), Some(APP), "wrong"),
        (
            Some(&fixture.other.cookie),
            Some(APP),
            fixture.owner.csrf.as_str(),
        ),
    ] {
        let mut request = fixture.request(Method::POST, &flow);
        if let Some(cookie) = cookie {
            request = request.header(header::COOKIE, cookie);
        }
        if let Some(origin) = origin {
            request = request.header(header::ORIGIN, origin);
        }
        let response = form(request, &[("csrf", csrf), ("decision", "allow")])
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
    }
    let denied = fixture.decide(&flow, "deny").await;
    assert_eq!(denied["error"], "access_denied");
    assert!(!denied.contains_key("code"));
    let response = form(
        fixture
            .request(Method::POST, &flow)
            .header(header::COOKIE, &fixture.owner.cookie)
            .header(header::ORIGIN, APP),
        &[("csrf", &fixture.owner.csrf), ("decision", "allow")],
    )
    .send()
    .await
    .unwrap();
    assert_eq!(response.status(), StatusCode::GONE);
}

#[tokio::test]
async fn confidential_clients_must_use_registered_authentication_and_valid_pkce() {
    let fixture = Fixture::new(true).await;
    for method in ["client_secret_basic", "client_secret_post"] {
        let client = fixture.register(method).await;
        let id = string(&client, "client_id");
        let secret = string(&client, "client_secret");
        assert!(!secret.is_empty());
        let flow = fixture.start(id, "scena:read offline_access").await;
        let callback = fixture.decide(&flow, "allow").await;
        let code = &callback["code"];
        error_is(
            fixture
                .redeem(code, VERIFIER, RESOURCE, &[("client_id", id)])
                .send()
                .await
                .unwrap(),
            StatusCode::UNAUTHORIZED,
            "invalid_client",
        )
        .await;
        let credentials = [("client_id", id), ("client_secret", secret)];
        let request = if method == "client_secret_basic" {
            fixture.redeem(code, VERIFIER, RESOURCE, &credentials)
        } else {
            fixture
                .redeem(code, VERIFIER, RESOURCE, &[])
                .basic_auth(id, Some(secret))
        };
        let rejected = request.send().await.unwrap();
        assert_eq!(
            rejected.headers()[header::WWW_AUTHENTICATE],
            r#"Basic realm="Scena OAuth""#
        );
        error_is(rejected, StatusCode::UNAUTHORIZED, "invalid_client").await;
        let exchange = |code: &str, verifier: &str, resource: &str, secret: &str| {
            if method == "client_secret_basic" {
                fixture.redeem(code, verifier, resource, &[]).header(
                    header::AUTHORIZATION,
                    format!(
                        "basic {}",
                        base64::engine::general_purpose::STANDARD.encode(format!("{id}:{secret}"))
                    ),
                )
            } else {
                fixture.redeem(
                    code,
                    verifier,
                    resource,
                    &[("client_id", id), ("client_secret", secret)],
                )
            }
        };
        error_is(
            exchange(code, VERIFIER, RESOURCE, "wrong")
                .send()
                .await
                .unwrap(),
            StatusCode::UNAUTHORIZED,
            "invalid_client",
        )
        .await;
        error_is(
            exchange(code, VERIFIER, PREVIEW, secret)
                .send()
                .await
                .unwrap(),
            StatusCode::BAD_REQUEST,
            "invalid_target",
        )
        .await;
        error_is(
            exchange(code, &"x".repeat(43), RESOURCE, secret)
                .send()
                .await
                .unwrap(),
            StatusCode::BAD_REQUEST,
            "invalid_grant",
        )
        .await;
        error_is(
            exchange(code, VERIFIER, RESOURCE, secret)
                .send()
                .await
                .unwrap(),
            StatusCode::BAD_REQUEST,
            "invalid_grant",
        )
        .await;
        let flow = fixture.start(id, "scena:read offline_access").await;
        let callback = fixture.decide(&flow, "allow").await;
        let code = &callback["code"];
        let tokens = token_response(
            exchange(code, VERIFIER, RESOURCE, secret)
                .send()
                .await
                .unwrap(),
        )
        .await;
        assert_eq!(tokens["scope"], "scena:read offline_access");
        error_is(
            exchange(code, VERIFIER, RESOURCE, secret)
                .send()
                .await
                .unwrap(),
            StatusCode::BAD_REQUEST,
            "invalid_grant",
        )
        .await;
        let refresh = string(&tokens, "refresh_token");
        let request = if method == "client_secret_basic" {
            fixture.refresh(refresh, &[]).basic_auth(id, Some(secret))
        } else {
            fixture.refresh(refresh, &credentials)
        };
        let fresh = token_response(request.send().await.unwrap()).await;
        assert_ne!(fresh["access_token"], tokens["access_token"]);
        assert_ne!(fresh["refresh_token"], tokens["refresh_token"]);
        assert_eq!(fresh["scope"], tokens["scope"]);
    }
}

#[tokio::test]
async fn read_only_consent_limits_tools_and_owner_disconnect_revokes_the_grant() {
    let fixture = Fixture::new(true).await;
    let client = fixture.register("none").await;
    let id = string(&client, "client_id");
    let flow = fixture
        .start(id, "scena:read scena:write offline_access")
        .await;
    let callback = fixture.decide(&flow, "read").await;
    let tokens = token_response(
        fixture
            .redeem(&callback["code"], VERIFIER, RESOURCE, &[("client_id", id)])
            .send()
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(tokens["scope"], "scena:read offline_access");
    let token = string(&tokens, "access_token");
    for (header, value) in [
        (header::COOKIE, fixture.owner.cookie.as_str()),
        (header::ORIGIN, APP),
        (header::ORIGIN, PREVIEW),
    ] {
        let response = fixture
            .tools(token, "tools/list", json!({}))
            .header(header, value)
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
    }
    let response = fixture
        .tools(token, "tools/list", json!({}))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body: Value = response.json().await.unwrap();
    let mut tools: Vec<_> = body["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| string(tool, "name"))
        .collect();
    tools.sort_unstable();
    assert_eq!(
        tools,
        [
            "get_guide",
            "inspect_html",
            "list_organizations",
            "list_reviews",
            "open_scena",
            "read_feedback",
            "read_html",
            "show_review"
        ]
    );
    let uri = "skill://scena/SKILL.md";
    let listed: Value = fixture
        .tools(token, "skills/list", json!({}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(listed["result"]["skills"][0]["uri"], uri, "{listed}");
    let loaded: Value = fixture
        .tools(token, "skills/get", json!({"uri":uri}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(loaded["result"]["skill"], listed["result"]["skills"][0]);
    let response = fixture
        .tools(
            token,
            "tools/call",
            json!({"name":"publish","arguments":{"html":"<html></html>"}}),
        )
        .send()
        .await
        .unwrap();
    let denied: Value = response.json().await.unwrap();
    assert!(denied.get("error").is_some() || denied["result"]["isError"] == true);
    // MCP credentials do not authenticate general hosted API requests.
    let session: Value = fixture
        .request(Method::GET, "/api/auth/session")
        .header(header::AUTHORIZATION, format!("bearer {token}"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(session["authenticated"], false);
    let page = fixture
        .request(Method::GET, "/auth/mcp")
        .header(header::COOKIE, &fixture.owner.cookie)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(page.contains(CALLBACK));
    let grant_id = page
        .split_once("name=\"id\" value=\"")
        .unwrap()
        .1
        .split('"')
        .next()
        .unwrap();
    let other_page = fixture
        .request(Method::GET, "/auth/mcp")
        .header(header::COOKIE, &fixture.other.cookie)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(other_page.contains("You have no active connections"));
    assert!(!other_page.contains(grant_id));
    let disconnect = |browser: &Browser, origin: &str, csrf: &str| {
        form(
            fixture
                .request(Method::POST, "/auth/mcp")
                .header(header::COOKIE, &browser.cookie)
                .header(header::ORIGIN, origin),
            &[("csrf", csrf), ("id", grant_id)],
        )
    };
    for (origin, csrf) in [(PREVIEW, fixture.owner.csrf.as_str()), (APP, "wrong")] {
        assert_eq!(
            disconnect(&fixture.owner, origin, csrf)
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::FORBIDDEN
        );
    }
    assert_eq!(
        disconnect(&fixture.other, APP, &fixture.other.csrf)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::SEE_OTHER
    );
    assert_eq!(
        fixture
            .tools(token, "tools/list", json!({}))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );
    let response = disconnect(&fixture.owner, APP, &fixture.owner.csrf)
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::SEE_OTHER);
    assert_eq!(response.headers()[header::LOCATION], "/auth/mcp");
    assert_eq!(
        fixture
            .tools(token, "tools/list", json!({}))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::UNAUTHORIZED
    );
    error_is(
        fixture
            .refresh(string(&tokens, "refresh_token"), &[("client_id", id)])
            .send()
            .await
            .unwrap(),
        StatusCode::BAD_REQUEST,
        "invalid_grant",
    )
    .await;
    let page = fixture
        .request(Method::GET, "/auth/mcp")
        .header(header::COOKIE, &fixture.owner.cookie)
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(page.contains("You have no active connections"));
}

#[tokio::test]
async fn registration_limits_the_permissions_a_client_can_request() {
    let fixture = Fixture::new(true).await;
    let client: Value = fixture
        .request(Method::POST, "/oauth/register")
        .json(&json!({
            "redirect_uris":[CALLBACK],"token_endpoint_auth_method":"none",
            "scope":"scena:read","grant_types":["authorization_code"]
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(client["scope"], "scena:read");
    assert_eq!(client["grant_types"], json!(["authorization_code"]));
    let id = string(&client, "client_id");
    for scope in ["scena:read scena:write", "scena:read offline_access"] {
        let response = fixture
            .authorize(id, scope, RESOURCE, CALLBACK, "S256")
            .send()
            .await
            .unwrap();
        error_is(response, StatusCode::BAD_REQUEST, "invalid_scope").await;
    }
}
