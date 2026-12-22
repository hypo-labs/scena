use crate::store::hosted_auth::{Identity, Login};
use anyhow::{Context, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use openidconnect::{
    AccessTokenHash, AsyncHttpClient, AuthType, AuthorizationCode, ClaimsVerificationError,
    ClientId, ClientSecret, CsrfToken, EndpointMaybeSet, EndpointNotSet, EndpointSet, HttpRequest,
    HttpResponse, IssuerUrl, Nonce, OAuth2TokenResponse, PkceCodeChallenge, PkceCodeVerifier,
    PrivateSigningKey, RedirectUrl, Scope, SignatureVerificationError, TokenResponse,
    core::{
        CoreAuthenticationFlow, CoreClient, CoreClientAuthMethod, CoreHmacKey, CoreJsonWebKeySet,
        CoreJwsSigningAlgorithm, CoreProviderMetadata, CoreTokenResponse,
    },
};
use serde::Deserialize;
use std::{
    future::Future,
    path::{Path, PathBuf},
    pin::Pin,
    time::{Duration, Instant},
};
use tokio::sync::RwLock;
use url::Url;

const GOOGLE_ISSUER: &str = "https://accounts.google.com";
const MAX_PROVIDER_RESPONSE: usize = 1024 * 1024;
const JWKS_MAX_AGE: Duration = Duration::from_secs(600);
const JWKS_RETRY_INTERVAL: Duration = Duration::from_secs(5);
type Client = CoreClient<
    EndpointSet,
    EndpointNotSet,
    EndpointNotSet,
    EndpointNotSet,
    EndpointMaybeSet,
    EndpointMaybeSet,
>;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Config {
    ca_file: Option<PathBuf>,
    providers: Vec<ProviderConfig>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProviderConfig {
    id: String,
    label: Option<String>,
    issuer: Option<String>,
    preset: Option<Preset>,
    client_id: String,
    client_secret_file: Option<PathBuf>,
    client_secret_env: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Preset {
    Google,
}

pub(super) struct Provider {
    pub id: String,
    pub label: String,
    issuer: IssuerUrl,
    client_id: ClientId,
    secret: ClientSecret,
    redirect: RedirectUrl,
    keys: RwLock<ProviderKeys>,
    auth_type: AuthType,
    http: ProviderHttp,
}

struct ProviderKeys {
    metadata: CoreProviderMetadata,
    fetched_at: Instant,
    attempted_at: Option<Instant>,
}

fn config_path(config: &Path, file: &Path) -> PathBuf {
    config.parent().unwrap_or(Path::new(".")).join(file)
}

pub(crate) fn secure_http(ca_file: Option<&Path>) -> Result<reqwest::Client> {
    #[allow(deprecated, reason = "ring keeps release builds free of CMake")]
    let _ = rustls::crypto::ring::default_provider().install_default();
    let mut builder = reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(15));
    if let Some(path) = ca_file {
        let bytes = std::fs::read(path).context("reading private CA bundle")?;
        let certificates =
            reqwest::Certificate::from_pem_bundle(&bytes).context("invalid CA bundle")?;
        ensure!(!certificates.is_empty(), "CA bundle has no certificates");
        builder = builder.tls_certs_merge(certificates);
    }
    Ok(builder.build()?)
}

fn https_url(raw: &str) -> Result<Url> {
    let parsed = Url::parse(raw).map_err(|_| anyhow::anyhow!("invalid URL"))?;
    ensure!(
        parsed.scheme() == "https"
            && parsed.host().is_some()
            && parsed.username().is_empty()
            && parsed.password().is_none()
            && parsed.fragment().is_none(),
        "provider URLs must use HTTPS without URL credentials or fragments"
    );
    Ok(parsed)
}

impl Provider {
    pub(super) fn issuer(&self) -> &str {
        self.issuer.as_str()
    }

    pub(super) fn callback_url(&self) -> &str {
        self.redirect.as_str()
    }

    pub(super) async fn load(path: &Path, app_origin: &str) -> Result<Vec<Self>> {
        let raw = std::fs::read(path).context("reading hosted authentication configuration")?;
        let config: Config = serde_json::from_slice(&raw).map_err(|error| {
            anyhow::anyhow!(
                "invalid hosted authentication configuration at line {}, column {}",
                error.line(),
                error.column()
            )
        })?;
        ensure!(
            !config.providers.is_empty() && config.providers.len() <= 16,
            "configure between 1 and 16 OIDC providers"
        );
        let http = ProviderHttp(secure_http(
            config
                .ca_file
                .as_deref()
                .map(|file| config_path(path, file))
                .as_deref(),
        )?);
        let mut providers = Vec::new();
        for config in config.providers {
            ensure!(
                !config.id.is_empty()
                    && config.id.len() <= 40
                    && config.id.bytes().all(|value| value.is_ascii_lowercase()
                        || value.is_ascii_digit()
                        || value == b'-'),
                "provider IDs must use 1 to 40 lowercase letters, digits and hyphens"
            );
            ensure!(
                !providers
                    .iter()
                    .any(|provider: &Self| provider.id == config.id),
                "duplicate OIDC provider ID {}",
                config.id
            );
            let (issuer, default_label) = match (config.issuer, config.preset) {
                (Some(issuer), None) => (issuer, "Sign in"),
                (None, Some(Preset::Google)) => (GOOGLE_ISSUER.to_owned(), "Google"),
                _ => bail!(
                    "OIDC provider {} requires either issuer or preset",
                    config.id
                ),
            };
            ensure!(
                https_url(&issuer)?.query().is_none(),
                "issuer URL must not include a query"
            );
            let issuer =
                IssuerUrl::new(issuer).map_err(|_| anyhow::anyhow!("invalid configured issuer"))?;
            let label = config.label.unwrap_or_else(|| default_label.to_owned());
            ensure!(
                valid_text(&label, 100),
                "invalid label for OIDC provider {}",
                config.id
            );
            ensure!(
                valid_text(&config.client_id, 512),
                "invalid client ID for OIDC provider {}",
                config.id
            );
            let secret = match (config.client_secret_file, config.client_secret_env) {
                (Some(file), None) => std::fs::read_to_string(config_path(path, &file))
                    .with_context(|| {
                        format!("reading client secret file for OIDC provider {}", config.id)
                    })?
                    .trim_end_matches(['\r', '\n'])
                    .to_owned(),
                (None, Some(var)) => std::env::var(var).with_context(|| {
                    format!(
                        "reading client secret environment variable for OIDC provider {}",
                        config.id
                    )
                })?,
                _ => bail!(
                    "OIDC provider {} requires one client secret source",
                    config.id
                ),
            };
            ensure!(
                valid_text(&secret, 8192),
                "invalid client secret for OIDC provider {}",
                config.id
            );

            let metadata = CoreProviderMetadata::discover_async(issuer.clone(), &http)
                .await
                .map_err(|_| anyhow::anyhow!("OIDC discovery failed for provider {}", config.id))?;
            ensure!(
                metadata.issuer() == &issuer,
                "OIDC issuer mismatch for provider {}",
                config.id
            );
            https_url(metadata.authorization_endpoint().as_str())?;
            let token_endpoint = metadata
                .token_endpoint()
                .context("OIDC provider is missing a token endpoint")?;
            https_url(token_endpoint.as_str())?;
            let auth_type = match metadata.token_endpoint_auth_methods_supported() {
                None => AuthType::BasicAuth,
                Some(methods) if methods.contains(&CoreClientAuthMethod::ClientSecretBasic) => {
                    AuthType::BasicAuth
                }
                Some(methods) if methods.contains(&CoreClientAuthMethod::ClientSecretPost) => {
                    AuthType::RequestBody
                }
                _ => bail!(
                    "OIDC provider {} does not support client secret authentication",
                    config.id
                ),
            };
            let redirect = RedirectUrl::new(format!("{app_origin}/auth/callback/{}", config.id))?;
            providers.push(Self {
                id: config.id,
                label,
                issuer,
                client_id: ClientId::new(config.client_id),
                secret: ClientSecret::new(secret),
                redirect,
                keys: RwLock::new(ProviderKeys {
                    metadata,
                    fetched_at: Instant::now(),
                    attempted_at: None,
                }),
                auth_type,
                http: http.clone(),
            });
        }
        Ok(providers)
    }

    fn client(&self, metadata: CoreProviderMetadata) -> Client {
        CoreClient::from_provider_metadata(
            metadata,
            self.client_id.clone(),
            Some(self.secret.clone()),
        )
        .set_auth_type(self.auth_type.clone())
        .set_redirect_uri(self.redirect.clone())
    }

    pub(super) async fn authorize(
        &self,
        return_to: String,
        cli_flow: Option<String>,
    ) -> (Url, CsrfToken, Login) {
        let client = self.client(self.keys.read().await.metadata.clone());
        let (challenge, verifier) = PkceCodeChallenge::new_random_sha256();
        let (url, state, nonce) = client
            .authorize_url(
                CoreAuthenticationFlow::AuthorizationCode,
                CsrfToken::new_random,
                Nonce::new_random,
            )
            .add_scope(Scope::new("email".to_owned()))
            .add_scope(Scope::new("profile".to_owned()))
            .set_pkce_challenge(challenge)
            .url();
        (
            url,
            state,
            Login {
                nonce: nonce.secret().clone(),
                verifier: verifier.secret().clone(),
                return_to,
                cli_flow,
                admission: None,
            },
        )
    }

    pub(super) fn accepts_response_issuer(&self, issuer: Option<&str>) -> bool {
        issuer.is_none_or(|issuer| issuer == self.issuer.as_str())
    }

    pub(super) async fn identity(
        &self,
        code: String,
        nonce: String,
        verifier: String,
    ) -> Result<Identity> {
        let client = self.verified_client().await?;
        let token = client
            .exchange_code(AuthorizationCode::new(code))?
            .set_pkce_verifier(PkceCodeVerifier::new(verifier))
            .request_async(&self.http)
            .await
            .map_err(|_| anyhow::anyhow!("OIDC token exchange failed"))?;
        let nonce = Nonce::new(nonce);
        match self.verify_token(&client, &token, &nonce) {
            Err(ClaimsVerificationError::SignatureVerification(
                SignatureVerificationError::NoMatchingKey,
            )) => {
                let mut keys = self.keys.write().await;
                if let Ok(identity) =
                    self.verify_token(&self.client(keys.metadata.clone()), &token, &nonce)
                {
                    return Ok(identity);
                }
                self.try_refresh(&mut keys).await?;
                self.verify_token(&self.client(keys.metadata.clone()), &token, &nonce)
            }
            result => result,
        }
        .map_err(|_| anyhow::anyhow!("OIDC ID token failed verification"))
    }

    async fn verified_client(&self) -> Result<Client> {
        let keys = self.keys.read().await;
        if keys.fetched_at.elapsed() < JWKS_MAX_AGE {
            return Ok(self.client(keys.metadata.clone()));
        }
        drop(keys);
        let mut keys = self.keys.write().await;
        if keys.fetched_at.elapsed() >= JWKS_MAX_AGE {
            self.try_refresh(&mut keys).await?;
            ensure!(
                keys.fetched_at.elapsed() < JWKS_MAX_AGE,
                "OIDC signing key cache expired"
            );
        }
        Ok(self.client(keys.metadata.clone()))
    }

    async fn try_refresh(&self, keys: &mut ProviderKeys) -> Result<()> {
        if keys
            .attempted_at
            .is_some_and(|attempt| attempt.elapsed() < JWKS_RETRY_INTERVAL)
        {
            return Ok(());
        }
        keys.attempted_at = Some(Instant::now());
        let refreshed = CoreJsonWebKeySet::fetch_async(keys.metadata.jwks_uri(), &self.http)
            .await
            .map_err(|_| anyhow::anyhow!("OIDC signing key refresh failed"))?;
        keys.metadata = keys.metadata.clone().set_jwks(refreshed);
        keys.fetched_at = Instant::now();
        Ok(())
    }

    fn verify_token(
        &self,
        client: &Client,
        token: &CoreTokenResponse,
        nonce: &Nonce,
    ) -> Result<Identity, ClaimsVerificationError> {
        let rejected = || ClaimsVerificationError::Other("invalid ID token".into());
        let id_token = token.id_token().ok_or_else(rejected)?;
        let verifier = client.id_token_verifier();
        let claims = id_token.claims(&verifier, nonce)?;
        if claims.issuer() != &self.issuer
            || claims
                .authorized_party()
                .is_some_and(|party| party != &self.client_id)
            || !valid_text(claims.subject().as_str(), 255)
        {
            return Err(rejected());
        }
        if let Some(expected) = claims.access_token_hash() {
            let algorithm = id_token.signing_alg().map_err(|_| rejected())?;
            let hash = if matches!(
                algorithm,
                CoreJwsSigningAlgorithm::HmacSha256
                    | CoreJwsSigningAlgorithm::HmacSha384
                    | CoreJwsSigningAlgorithm::HmacSha512
            ) {
                let key = CoreHmacKey::new(self.secret.secret().as_bytes()).as_verification_key();
                AccessTokenHash::from_token(token.access_token(), algorithm, &key)
            } else {
                let key = id_token
                    .signing_key(&verifier)
                    .map_err(ClaimsVerificationError::SignatureVerification)?;
                AccessTokenHash::from_token(token.access_token(), algorithm, key)
            }
            .map_err(|_| rejected())?;
            if expected != &hash {
                return Err(rejected());
            }
        }
        let email = claims
            .email()
            .filter(|email| {
                claims.email_verified() == Some(true) && valid_text(email.as_str(), 254)
            })
            .map(|email| email.as_str().to_owned());
        let display_name = claims
            .name()
            .and_then(|name| name.get(None))
            .map(|name| name.as_str())
            .filter(|name| valid_text(name, 200))
            .or(email.as_deref())
            .unwrap_or("Scena user")
            .to_owned();
        // The library verifies the original signed JWT above. Read Google's
        // additional claim from that same payload, as CoreClaims omits it.
        let hosted_domain = if self.issuer.as_str() == GOOGLE_ISSUER && email.is_some() {
            id_token
                .to_string()
                .split('.')
                .nth(1)
                .and_then(|payload| URL_SAFE_NO_PAD.decode(payload).ok())
                .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
                .and_then(|claims| {
                    claims
                        .get("hd")
                        .and_then(|value| value.as_str())
                        .map(str::to_owned)
                })
                .filter(|domain| crate::store::admission::valid_domain(domain))
        } else {
            None
        };
        Ok(Identity {
            issuer: self.issuer.as_str().to_owned(),
            subject: claims.subject().as_str().to_owned(),
            email,
            display_name,
            hosted_domain,
        })
    }
}

fn valid_text(value: &str, max: usize) -> bool {
    !value.trim().is_empty() && value.len() <= max && !value.chars().any(char::is_control)
}

#[derive(Clone)]
struct ProviderHttp(reqwest::Client);

impl<'a> AsyncHttpClient<'a> for ProviderHttp {
    type Error = std::io::Error;
    type Future = Pin<Box<dyn Future<Output = Result<HttpResponse, Self::Error>> + Send + 'a>>;

    fn call(&'a self, request: HttpRequest) -> Self::Future {
        Box::pin(async move {
            let http_error = |_| std::io::Error::other("OIDC HTTP request failed");
            let input = request.uri().to_string();
            let url = https_url(&input)
                .map_err(|_| std::io::Error::other("OIDC endpoint must use HTTPS"))?;
            let mut response = self
                .0
                .request(request.method().clone(), url)
                .headers(request.headers().clone())
                .body(request.into_body())
                .send()
                .await
                .map_err(http_error)?;
            if response.status().is_redirection() {
                return Err(std::io::Error::other("OIDC endpoint returned a redirect"));
            }
            let mut contents = Vec::new();
            while let Some(chunk) = response.chunk().await.map_err(http_error)? {
                if contents.len() + chunk.len() > MAX_PROVIDER_RESPONSE {
                    return Err(std::io::Error::other("OIDC response exceeds size limit"));
                }
                contents.extend_from_slice(&chunk);
            }
            let mut result = HttpResponse::new(contents);
            *result.status_mut() = response.status();
            *result.headers_mut() = response.headers().clone();
            Ok(result)
        })
    }
}

#[cfg(test)]
mod tests;
