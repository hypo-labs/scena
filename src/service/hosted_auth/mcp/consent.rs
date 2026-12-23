use super::super::{CredentialKind, escape, form_page, pages};
use super::*;
use crate::store::hosted_auth::credential_digest;
use axum::{
    Form,
    extract::{Path, Query},
    response::Redirect,
};
use serde::Deserialize;

#[derive(Deserialize)]
pub(super) struct Authorization {
    pub client_id: String,
    pub redirect_uri: String,
    pub code_challenge: String,
    code_challenge_method: String,
    response_type: String,
    state: Option<String>,
    resource: Option<String>,
    #[serde(rename = "scope")]
    requested_scope: Option<String>,
    #[serde(skip)]
    pub scope: String,
}

pub(super) enum Pending {
    Consent(Authorization),
    Code(Authorization, Principal),
}

impl Gateway {
    // A restart cancels unfinished logins. Active grants live in the database.
    fn save(&self, item: Pending, ttl: u64) -> Result<String, Response> {
        let id = random_token().map_err(failed)?;
        let mut pending = self.pending.lock().map_err(failed)?;
        let now = Instant::now();
        pending.retain(|_, (expiry, _)| *expiry > now);
        if pending.len() >= 1024 {
            return Err(busy());
        }
        pending.insert(
            credential_digest(&id),
            (now + Duration::from_secs(ttl), item),
        );
        Ok(id)
    }

    pub(super) fn take(&self, id: &str) -> Option<Pending> {
        let (expiry, item) = self.pending.lock().ok()?.remove(&credential_digest(id))?;
        (expiry > Instant::now()).then_some(item)
    }

    async fn browser(&self, headers: &HeaderMap) -> Result<Option<Principal>, Response> {
        Ok(self
            .app
            .authenticate(headers)
            .await
            .map_err(failed)?
            .filter(|p| p.kind == CredentialKind::Browser))
    }

    async fn verify(&self, headers: &HeaderMap, csrf: &str) -> Result<Principal, Response> {
        self.browser(headers)
            .await?
            .filter(|p| self.app.verify_browser_form(headers, p, csrf))
            .ok_or_else(|| StatusCode::FORBIDDEN.into_response())
    }

    fn login(&self, path: &str) -> Response {
        let buttons = self
            .app
            .providers
            .iter()
            .enumerate()
            .map(|(i, provider)| {
                let mut link = Url::parse(&self.app.app_origin).unwrap();
                link.set_path(&format!("/auth/login/{}", provider.id));
                link.query_pairs_mut().append_pair("return_to", path);
                pages::action_link(
                    link.as_str(),
                    &format!("Continue with {}", provider.label),
                    i == 0,
                )
            })
            .collect::<String>();
        form_page(
            "Sign in to",
            "Scena",
            "Sign in to review MCP access.",
            &buttons,
        )
    }
}

pub(super) async fn start(
    State(g): State<Shared>,
    Query(mut input): Query<Authorization>,
) -> Result<Redirect, Response> {
    if !g.starts.allow() {
        return Err(busy());
    }
    let registration = db::client(&g.app.store, &input.client_id)
        .await
        .map_err(failed)?
        .ok_or_else(|| invalid("invalid_request"))?;
    if !registration.redirects.contains(&input.redirect_uri)
        || !g.callbacks.contains(&input.redirect_uri)
        || input.response_type != "code"
        || input.code_challenge_method != "S256"
        || input.code_challenge.len() != 43
        || !input
            .code_challenge
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
        || input.state.as_ref().is_some_and(|s| s.len() > 2048)
    {
        return Err(invalid("invalid_request"));
    }
    if input.resource.as_ref().is_some_and(|s| s != &g.resource) {
        return Err(invalid("invalid_target"));
    }
    input.scope = scopes(
        input
            .requested_scope
            .as_deref()
            .unwrap_or(&registration.scope),
    )
    .filter(|scope| {
        scope.split_whitespace().all(|s| {
            registration
                .scope
                .split_whitespace()
                .any(|allowed| s == allowed)
        })
    })
    .ok_or_else(|| invalid("invalid_scope"))?;
    let flow = g.save(Pending::Consent(input), 600)?;
    Ok(Redirect::to(&format!("/auth/mcp/{flow}")))
}

fn client_label(redirect: &str) -> String {
    // Never present an unverified name supplied by dynamic registration.
    if redirect == DEFAULT_CALLBACKS[0] {
        "Claude (claude.ai)".into()
    } else if redirect == DEFAULT_CALLBACKS[1] {
        "ChatGPT (chatgpt.com)".into()
    } else {
        escape(redirect)
    }
}

const OPTIONAL: [(&str, &str); 5] = [
    ("scena:canvas:read", "Read canvases, comments and requests."),
    (
        "scena:canvas:write",
        "Create and edit canvases, remove objects, comment and update requests. Requires canvas read access.",
    ),
    (
        "scena:submissions:read",
        "Read form responses, including submitted values.",
    ),
    (
        "scena:submissions:write",
        "Claim, complete and fail form responses. Requires form read access.",
    ),
    (
        "scena:placements:write",
        "Place reviews on canvases. Current and future canvas participants can access the entire review. Requires review and canvas write access.",
    ),
];

fn permissions(scope: &str) -> String {
    let mut text = "Read accessible organizations, reviews, HTML and comments.".to_owned();
    if scope.split_whitespace().any(|s| s == "scena:write") {
        text.push_str(" Publish and update artifacts, post comments and reply as an agent.");
    }
    for (name, label) in OPTIONAL {
        if scope.split_whitespace().any(|s| s == name) {
            text.push(' ');
            text.push_str(label);
        }
    }
    if scope.split_whitespace().any(|s| s == "offline_access") {
        text.push_str(" Stay connected for up to 30 days.");
    } else {
        text.push_str(" Access ends in one hour.");
    }
    text
}

pub(super) async fn show(
    State(g): State<Shared>,
    Path(flow): Path<String>,
    headers: HeaderMap,
) -> Result<Response, Response> {
    if !super::super::valid_token(&flow) {
        return Err(StatusCode::NOT_FOUND.into_response());
    }
    let Some(p) = g.browser(&headers).await? else {
        return Ok(g.login(&format!("/auth/mcp/{flow}")));
    };
    let user = g.app.store.hosted_user(&p.user_id).await.map_err(failed)?;
    let pending = g.pending.lock().map_err(failed)?;
    let Some((_, Pending::Consent(req))) = pending
        .get(&credential_digest(&flow))
        .filter(|(expiry, _)| *expiry > Instant::now())
    else {
        return Err(StatusCode::GONE.into_response());
    };
    let csrf = p.csrf_token().unwrap_or_default();
    let description = format!(
        "Continue only if you started this connection. <strong>{}</strong> requests access as <strong>{}</strong>. {}",
        client_label(&req.redirect_uri),
        escape(&user.display_name),
        permissions(&req.scope)
    );
    let optional: String = OPTIONAL
        .iter()
        .filter(|(name, _)| req.scope.split_whitespace().any(|s| s == *name))
        .map(|(name, label)| {
            format!(r#"<label><input type="checkbox" name="{name}" value="yes"> {label}</label>"#)
        })
        .collect();
    let read_only = if req.scope.split_whitespace().any(|s| s.ends_with(":write")) {
        r#"<button class="access-button access-button-outline" name="decision" value="read">Allow read only</button>"#
    } else {
        ""
    };
    Ok(form_page(
        "Connect to",
        "Scena?",
        &description,
        &format!(
            r#"<form method="post">
        <input type="hidden" name="csrf" value="{csrf}">
        {optional}
        <button class="access-button access-button-primary" name="decision" value="allow">Allow access</button>
        {read_only}
        <button class="access-button access-button-outline" name="decision" value="deny">Deny</button></form>"#
        ),
    ))
}

#[derive(Deserialize)]
pub(super) struct Decision {
    csrf: String,
    decision: String,
    #[serde(flatten)]
    selected: HashMap<String, String>,
}

impl Decision {
    fn granted(&self, requested: &str) -> String {
        let selected = |name: &str| {
            requested.split_whitespace().any(|s| s == name)
                && self.selected.get(name).is_some_and(|v| v == "yes")
        };
        requested
            .split_whitespace()
            .filter(|s| self.decision != "read" || !s.ends_with(":write"))
            .filter(|s| !OPTIONAL.iter().any(|(name, _)| name == s) || selected(s))
            .filter(|s| match *s {
                "scena:placements:write" => {
                    selected("scena:canvas:read")
                        && selected("scena:canvas:write")
                        && requested.split_whitespace().any(|s| s == "scena:write")
                }
                "scena:canvas:write" => selected("scena:canvas:read"),
                "scena:submissions:write" => selected("scena:submissions:read"),
                _ => true,
            })
            .collect::<Vec<_>>()
            .join(" ")
    }
}

pub(super) async fn submit(
    State(g): State<Shared>,
    Path(flow): Path<String>,
    headers: HeaderMap,
    Form(form): Form<Decision>,
) -> Result<Response, Response> {
    let principal = g.verify(&headers, &form.csrf).await?;
    let Some(Pending::Consent(mut req)) = g.take(&flow) else {
        return Err(StatusCode::GONE.into_response());
    };
    let mut callback = Url::parse(&req.redirect_uri).map_err(failed)?;
    {
        let mut params = callback.query_pairs_mut();
        params.append_pair("iss", &g.app.app_origin);
        if let Some(state) = &req.state {
            params.append_pair("state", state);
        }
        match form.decision.as_str() {
            "allow" | "read" => {
                // Consent can only narrow the validated registration and request.
                req.scope = form.granted(&req.scope);
                let code = g.save(Pending::Code(req, principal), 60)?;
                params.append_pair("code", &code);
            }
            "deny" => {
                params.append_pair("error", "access_denied");
            }
            _ => return Err(invalid("invalid_request")),
        }
    }
    // A new navigation avoids carrying form-action 'self' into the client's origin.
    Ok((
        [("refresh", format!("0; url={callback}"))],
        pages::page(
            "Return to",
            "your app",
            "You can close this window after the redirect.",
            &pages::action_link(callback.as_str(), "Continue", true),
        ),
    )
        .into_response())
}

pub(super) async fn connections(
    State(g): State<Shared>,
    headers: HeaderMap,
) -> Result<Response, Response> {
    let Some(p) = g.browser(&headers).await? else {
        return Ok(g.login("/auth/mcp"));
    };
    let csrf = p.csrf_token().unwrap_or_default();
    let mut content = String::new();
    for (id, redirect, scope) in db::connections(&g.app.store, &p).await.map_err(failed)? {
        content.push_str(&format!(r#"<form method="post"><p class="access-gate-description"><strong>{}</strong> {}</p>
            <input type="hidden" name="csrf" value="{csrf}">
            <button class="access-button access-button-outline" name="id" value="{}">Disconnect</button></form>"#,client_label(&redirect),permissions(&scope),escape(&id)));
    }
    let description = if content.is_empty() {
        "You have no active connections."
    } else {
        "Disconnect an app to revoke its access immediately."
    };
    Ok(form_page(
        "Manage",
        "MCP connections",
        description,
        &content,
    ))
}

#[derive(Deserialize)]
pub(super) struct Disconnect {
    csrf: String,
    id: String,
}

pub(super) async fn disconnect(
    State(g): State<Shared>,
    headers: HeaderMap,
    Form(form): Form<Disconnect>,
) -> Result<Redirect, Response> {
    let p = g.verify(&headers, &form.csrf).await?;
    db::disconnect(&g.app.store, &p, &form.id)
        .await
        .map_err(failed)?;
    Ok(Redirect::to("/auth/mcp"))
}

#[test]
fn optional_writes_require_requested_and_selected_reads() {
    let mut form = Decision {
        csrf: String::new(),
        decision: "allow".into(),
        selected: HashMap::new(),
    };
    let all = SCOPES.join(" ");
    for (name, _) in OPTIONAL {
        if name.ends_with(":write") {
            form.selected.insert(name.into(), "yes".into());
        }
    }
    assert_eq!(form.granted(&all), "scena:read scena:write offline_access");
    for (name, _) in OPTIONAL {
        form.selected.insert(name.into(), "yes".into());
    }
    assert_eq!(form.granted(&all), all);
    assert_eq!(
        form.granted("scena:read scena:canvas:write scena:submissions:write"),
        "scena:read"
    );
    assert_eq!(
        form.granted("scena:read scena:canvas:read scena:canvas:write scena:placements:write"),
        "scena:read scena:canvas:read scena:canvas:write"
    );
    form.decision = "read".into();
    assert_eq!(
        form.granted(&all),
        "scena:read offline_access scena:canvas:read scena:submissions:read"
    );
}
