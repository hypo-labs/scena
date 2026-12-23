use super::*;
use crate::store::{
    StoreError,
    admission::{MemberStatus, Overview, Policy},
};

pub(super) fn router(app: Arc<HostedAuth>) -> Router {
    Router::new()
        .route("/api/administration", get(overview))
        .route("/api/administration/invitations", post(invite))
        .route(
            "/api/administration/reviews/{id}/invitations",
            post(review_invite),
        )
        .route("/api/administration/invitations/{id}", post(revoke_invite))
        .route("/api/administration/people/{id}", post(member))
        .route("/api/administration/policy", post(policy))
        .route(
            "/api/administration/default-organization",
            post(default_organization),
        )
        .layer(DefaultBodyLimit::max(4096))
        .with_state(app)
}

async fn browser(
    app: &HostedAuth,
    headers: &HeaderMap,
    write: bool,
) -> Result<Principal, StoreError> {
    let principal = app
        .authenticate(headers)
        .await?
        .ok_or(StoreError::Unauthorized)?;
    if principal.kind != CredentialKind::Browser
        || (write && !app.verify_browser_write(headers, &principal))
    {
        return Err(StoreError::Forbidden);
    }
    Ok(principal)
}

#[derive(Serialize)]
struct Administration {
    #[serde(flatten)]
    overview: Overview,
    providers: Vec<ProviderOption>,
    google_workspace: bool,
}

async fn overview(
    State(app): State<Arc<HostedAuth>>,
    headers: HeaderMap,
) -> Result<Json<Administration>, StoreError> {
    let principal = browser(&app, &headers, false).await?;
    Ok(Json(Administration {
        overview: app.store.admission_overview(&principal).await?,
        providers: app
            .providers
            .iter()
            .map(|provider| ProviderOption {
                id: provider.id.clone(),
                label: provider.label.clone(),
                login_url: format!("/auth/login/{}", provider.id),
            })
            .collect(),
        google_workspace: app.google_workspace(),
    }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DefaultOrganization {
    #[serde(deserialize_with = "Option::deserialize")]
    organization_id: Option<String>,
}

async fn default_organization(
    State(app): State<Arc<HostedAuth>>,
    headers: HeaderMap,
    Json(input): Json<DefaultOrganization>,
) -> Result<StatusCode, StoreError> {
    let principal = browser(&app, &headers, true).await?;
    app.store
        .default_organization(&principal, input.organization_id.as_deref())
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct Invite {
    email: String,
    provider: String,
    organization_id: Option<String>,
}

async fn invite(
    State(app): State<Arc<HostedAuth>>,
    headers: HeaderMap,
    Json(input): Json<Invite>,
) -> Result<Json<serde_json::Value>, StoreError> {
    let principal = browser(&app, &headers, true).await?;
    let provider = app.provider(&input.provider).ok_or(StoreError::Invalid)?;
    let token = app
        .store
        .admission_invite(
            &principal,
            &input.email,
            &provider.id,
            provider.issuer(),
            input.organization_id.as_deref(),
        )
        .await?;
    Ok(Json(
        serde_json::json!({"url":format!("{}/auth/invite/{token}",app.app_origin)}),
    ))
}

async fn revoke_invite(
    State(app): State<Arc<HostedAuth>>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<StatusCode, StoreError> {
    let principal = browser(&app, &headers, true).await?;
    app.store.admission_revoke_invite(&principal, &id).await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct MemberUpdate {
    expected: MemberStatus,
    #[serde(flatten)]
    next: MemberStatus,
}

async fn member(
    State(app): State<Arc<HostedAuth>>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<MemberUpdate>,
) -> Result<StatusCode, StoreError> {
    let principal = browser(&app, &headers, true).await?;
    app.store
        .admission_member(&principal, &id, input.expected, input.next)
        .await?;
    app.board_presence.notify_access();
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct PolicyUpdate {
    mode: String,
    domain: Option<String>,
    impact: String,
}

async fn policy(
    State(app): State<Arc<HostedAuth>>,
    headers: HeaderMap,
    Json(input): Json<PolicyUpdate>,
) -> Result<StatusCode, StoreError> {
    let principal = browser(&app, &headers, true).await?;
    if input.mode == "domain" && !app.google_workspace() {
        return Err(StoreError::Invalid);
    }
    app.store
        .admission_policy(
            &principal,
            Policy {
                mode: input.mode,
                domain: input.domain,
            },
            &input.impact,
        )
        .await?;
    app.board_presence.notify_access();
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct ReviewInvite {
    email: String,
    provider: String,
    role: crate::store::hosted_access::ArtifactRole,
}

async fn review_invite(
    State(app): State<Arc<HostedAuth>>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<ReviewInvite>,
) -> Result<Json<serde_json::Value>, StoreError> {
    let principal = browser(&app, &headers, true).await?;
    let provider = app.provider(&input.provider).ok_or(StoreError::Invalid)?;
    let token = app
        .store
        .admission_review_invite(
            &principal,
            &input.email,
            &provider.id,
            provider.issuer(),
            &id,
            input.role,
        )
        .await?;
    Ok(Json(
        serde_json::json!({"url":format!("{}/auth/invite/{token}",app.app_origin)}),
    ))
}
