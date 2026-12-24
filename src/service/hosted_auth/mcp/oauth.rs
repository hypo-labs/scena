use super::*;
use crate::store::hosted_auth::credential_digest;
use axum::Form;
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use serde::Deserialize;
use sha2::{Digest, Sha256};

#[derive(Deserialize)]
pub(super) struct Registration {
    redirect_uris: Vec<String>,
    token_endpoint_auth_method: Option<String>,
    grant_types: Option<Vec<String>>,
    response_types: Option<Vec<String>>,
    scope: Option<String>,
}

pub(super) async fn register(
    State(g): State<Shared>,
    Json(input): Json<Registration>,
) -> Result<Response, Response> {
    if !g.registrations.allow() {
        return Err(busy());
    }
    let redirects = input.redirect_uris;
    if redirects.is_empty()
        || redirects.len() > 8
        || !redirects.iter().all(|r| g.callbacks.contains(r))
    {
        return Err(invalid("invalid_redirect_uri"));
    }
    let method = input
        .token_endpoint_auth_method
        .as_deref()
        .unwrap_or("client_secret_basic");
    let grants = input
        .grant_types
        .unwrap_or_else(|| vec!["authorization_code".into(), "refresh_token".into()]);
    let offline = grants.iter().any(|s| s == "refresh_token");
    // This is a registration ceiling. Optional grants still require a checked box.
    let default = SCOPES
        .into_iter()
        .filter(|s| offline || *s != "offline_access")
        .collect::<Vec<_>>()
        .join(" ");
    let scope = scopes(input.scope.as_deref().unwrap_or(&default))
        .ok_or_else(|| invalid("invalid_client_metadata"))?;
    if !METHODS.contains(&method)
        || !grants.iter().any(|s| s == "authorization_code")
        || grants
            .iter()
            .any(|s| !matches!(s.as_str(), "authorization_code" | "refresh_token"))
        || input.response_types.is_some_and(|v| v != ["code"])
        || (!offline && scope.contains("offline_access"))
    {
        return Err(invalid("invalid_client_metadata"));
    }
    let (id, secret) = db::register(&g.app.store, &redirects, method, &scope)
        .await
        .map_err(failed)?;
    let mut out = json!({"client_id":id,"redirect_uris":redirects,
        "token_endpoint_auth_method":method,"grant_types":grants,"scope":scope,
        "response_types":["code"]});
    if let Some(secret) = secret {
        out["client_secret"] = json!(secret);
        out["client_secret_expires_at"] = json!(0);
    }
    Ok((StatusCode::CREATED, Json(out)).into_response())
}

#[derive(Deserialize)]
pub(super) struct Exchange {
    client_id: Option<String>,
    client_secret: Option<String>,
    grant_type: Option<String>,
    code: Option<String>,
    code_verifier: Option<String>,
    redirect_uri: Option<String>,
    resource: Option<String>,
    refresh_token: Option<String>,
    token: Option<String>,
    scope: Option<String>,
}

fn basic(headers: &HeaderMap) -> Option<(String, String)> {
    let encoded = authorization(headers, "Basic")?;
    let decoded = String::from_utf8(STANDARD.decode(encoded).ok()?).ok()?;
    // Scena issues URL-safe IDs and secrets only.
    let (id, secret) = decoded.split_once(':')?;
    Some((id.to_owned(), secret.to_owned()))
}

async fn client(g: &Gateway, headers: &HeaderMap, input: &Exchange) -> Result<String, Response> {
    if !g.exchanges.allow() {
        return Err(busy());
    }
    let denied = || {
        let mut response = error(StatusCode::UNAUTHORIZED, "invalid_client");
        response.headers_mut().insert(
            header::WWW_AUTHENTICATE,
            axum::http::HeaderValue::from_static(r#"Basic realm="Scena OAuth""#),
        );
        response
    };
    let (id, secret, method) = if headers.contains_key(header::AUTHORIZATION) {
        let (id, secret) = basic(headers).ok_or_else(denied)?;
        if input.client_secret.is_some() || input.client_id.as_ref().is_some_and(|s| s != &id) {
            return Err(denied());
        }
        (id, Some(secret), "client_secret_basic")
    } else {
        let method = if input.client_secret.is_some() {
            "client_secret_post"
        } else {
            "none"
        };
        (
            input.client_id.clone().ok_or_else(denied)?,
            input.client_secret.clone(),
            method,
        )
    };
    let entry = db::client(&g.app.store, &id)
        .await
        .map_err(failed)?
        .ok_or_else(denied)?;
    if entry.method != method
        || !match (entry.secret_digest, secret) {
            (Some(expected), Some(raw)) => {
                super::super::constant_eq(&expected, &credential_digest(&raw))
            }
            (None, None) => true,
            _ => false,
        }
    {
        return Err(denied());
    }
    Ok(id)
}

fn verifies(verifier: &str, challenge: &str) -> bool {
    (43..=128).contains(&verifier.len())
        && verifier
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-._~".contains(&b))
        && super::super::constant_eq(
            challenge,
            &URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes())),
        )
}

pub(super) async fn token(
    State(g): State<Shared>,
    headers: HeaderMap,
    Form(input): Form<Exchange>,
) -> Result<Json<db::Tokens>, Response> {
    let id = client(&g, &headers, &input).await?;
    let bad = || invalid("invalid_grant");
    if input.resource.as_ref().is_some_and(|r| r != &g.resource) {
        return Err(invalid("invalid_target"));
    }
    let result = match input.grant_type.as_deref() {
        Some("authorization_code") => {
            let code = input.code.as_deref().ok_or_else(bad)?;
            let Some(consent::Pending::Code(request, principal)) = g.take(code) else {
                return Err(bad());
            };
            if request.client_id != id
                || input.redirect_uri.as_ref() != Some(&request.redirect_uri)
                || !input
                    .code_verifier
                    .as_deref()
                    .is_some_and(|v| verifies(v, &request.code_challenge))
            {
                return Err(bad());
            }
            db::redeem(
                &g.app.store,
                &principal,
                &id,
                &g.resource,
                &request.scope,
                &request.redirect_uri,
            )
            .await
        }
        Some("refresh_token") => {
            let requested = input
                .scope
                .as_deref()
                .map(|s| scopes(s).ok_or_else(|| invalid("invalid_scope")))
                .transpose()?;
            db::refresh(
                &g.app.store,
                &id,
                &g.resource,
                input.refresh_token.as_deref().ok_or_else(bad)?,
                requested.as_deref(),
            )
            .await
        }
        _ => return Err(invalid("unsupported_grant_type")),
    };
    Ok(Json(result.map_err(failed)?.ok_or_else(bad)?))
}

pub(super) async fn revoke(
    State(g): State<Shared>,
    headers: HeaderMap,
    Form(input): Form<Exchange>,
) -> Result<StatusCode, Response> {
    let id = client(&g, &headers, &input).await?;
    db::revoke(
        &g.app.store,
        &id,
        input
            .token
            .as_deref()
            .ok_or_else(|| invalid("invalid_request"))?,
    )
    .await
    .map_err(failed)?;
    Ok(StatusCode::OK)
}
