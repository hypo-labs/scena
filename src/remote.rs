use crate::store::ReviewSummary;
use anyhow::{Context, Result, ensure};
use reqwest::{Client, Method, RequestBuilder};
use serde_json::{Value, json};
use std::{os::unix::fs::PermissionsExt, path::Path, time::Duration};
use url::Url;
use uuid::Uuid;

#[derive(Clone)]
pub struct Remote {
    base: String,
    client: Client,
    credential: Option<String>,
}

impl Remote {
    #[cfg(test)]
    pub fn new(raw: &str) -> Result<Self> {
        Self::connect(raw, None)
    }

    pub(crate) fn for_profile(raw: &str, profile: &Path) -> Result<Self> {
        let credential = match std::env::var_os("SCENA_AUTOMATION_TOKEN_FILE") {
            Some(path) => Some(read_automation_token(Path::new(&path))?),
            None => crate::hosted_cli::read_credential(profile, raw)?,
        };
        Self::connect(raw, credential)
    }

    pub(crate) fn for_submissions(
        raw: &str,
        profile: &Path,
        token_file: Option<&Path>,
        allow_http: bool,
    ) -> Result<Self> {
        let credential = match token_file {
            Some(path) => {
                crate::hosted_cli::read_token(path)?.context("submission token file is missing")?
            }
            None => {
                ensure!(
                    std::env::var_os("SCENA_AUTOMATION_TOKEN_FILE").is_none(),
                    "submission queues require a CLI sign-in or explicit --submission-token-file; unset SCENA_AUTOMATION_TOKEN_FILE before using your account"
                );
                crate::hosted_cli::read_credential(profile, raw)?
                    .context("sign in to this server or provide --submission-token-file")?
            }
        };
        Self::connect_with_transport(raw, Some(credential), token_file.is_some() && allow_http)
    }

    pub(crate) fn for_transfer(raw: &str, profile: &Path, trusted: bool) -> Result<Self> {
        let url = Url::parse(raw.trim()).context("invalid destination URL")?;
        ensure!(
            matches!(url.scheme(), "http" | "https")
                && url.host_str().is_some()
                && url.path() == "/"
                && url.username().is_empty()
                && url.password().is_none()
                && url.query().is_none()
                && url.fragment().is_none(),
            "enter the destination's app origin"
        );
        let credential = if trusted {
            None
        } else {
            crate::hosted_cli::read_credential(profile, raw)?
        };
        Self::connect(&url.origin().ascii_serialization(), credential)
    }

    fn connect(raw: &str, credential: Option<String>) -> Result<Self> {
        Self::connect_with_transport(raw, credential, false)
    }

    fn connect_with_transport(
        raw: &str,
        credential: Option<String>,
        allow_private_http: bool,
    ) -> Result<Self> {
        #[allow(
            deprecated,
            reason = "ring keeps the build free of CMake and platform TLS SDKs"
        )]
        let _ = rustls::crypto::ring::default_provider().install_default();
        let url = Url::parse(raw.trim()).context("invalid remote URL")?;
        ensure!(
            matches!(url.scheme(), "http" | "https") && url.host_str().is_some(),
            "remote URL must use http:// or https://"
        );
        let base = url.as_str().trim_end_matches('/').to_owned();
        // A redirect can replay an artifact upload to an unconfirmed destination.
        let mut builder = Client::builder()
            .timeout(Duration::from_secs(30))
            .redirect(reqwest::redirect::Policy::none());
        if credential.is_some() {
            let private_http = allow_private_http
                && url.scheme() == "http"
                && matches!(url.host(), Some(url::Host::Ipv4(ip)) if crate::tailnet::private_address(ip));
            ensure!(
                (url.scheme() == "https" || private_http)
                    && url.path() == "/"
                    && url.username().is_empty()
                    && url.password().is_none()
                    && url.query().is_none()
                    && url.fragment().is_none(),
                "credentials require a canonical HTTPS origin or explicitly opted-in private IPv4 HTTP"
            );
            builder = if private_http {
                builder.no_proxy()
            } else {
                builder.https_only(true)
            };
        }
        if url.scheme() == "https"
            && let Some(path) = std::env::var_os("SSL_CERT_FILE")
        {
            let pem = std::fs::read(path).context("reading CLI certificate bundle")?;
            let roots = reqwest::Certificate::from_pem_bundle(&pem)?;
            ensure!(!roots.is_empty(), "CLI certificate bundle is empty");
            builder = builder.tls_certs_merge(roots);
        }
        Ok(Self {
            base,
            client: builder.build()?,
            credential,
        })
    }

    pub fn base_url(&self) -> &str {
        &self.base
    }

    pub(crate) fn credential(&self) -> Option<&str> {
        self.credential.as_deref()
    }

    pub(crate) fn request(&self, method: Method, path: &str) -> RequestBuilder {
        let request = self.client.request(method, format!("{}{path}", self.base));
        match &self.credential {
            Some(credential) => request.bearer_auth(credential),
            None => request,
        }
    }

    pub(crate) async fn operation(
        &self,
        method: Method,
        path: &str,
        input: Option<Value>,
    ) -> Result<String> {
        let request = self.request(method, path);
        let request = match input {
            Some(input) => request.json(&input),
            None => request,
        };
        response_text(request.send().await?).await
    }

    pub async fn publish(
        &self,
        html: &str,
        title: Option<&str>,
        review: Option<Uuid>,
        organization: Option<Uuid>,
    ) -> Result<Value> {
        self.publish_with_connect(html, title, review, organization, &[])
            .await
    }

    pub async fn publish_with_connect(
        &self,
        html: &str,
        title: Option<&str>,
        review: Option<Uuid>,
        organization: Option<Uuid>,
        allowed: &[String],
    ) -> Result<Value> {
        let mut input = json!({
            "html": html,
            "title": title,
            "review": review,
        });
        if !allowed.is_empty() {
            input["allow_connect"] = json!(allowed);
        }
        if let Some(organization) = organization {
            input["organization_id"] = json!(organization);
        }
        let res = self
            .request(Method::POST, "/api/publish")
            .json(&input)
            .send()
            .await?;
        let text = response_text(res).await?;
        Ok(serde_json::from_str(&text)?)
    }

    pub async fn list(&self) -> Result<Vec<ReviewSummary>> {
        let res = self.request(Method::GET, "/api/reviews").send().await?;
        let text = response_text(res).await?;
        Ok(serde_json::from_str(&text)?)
    }

    pub async fn review_snapshot(&self, review: Uuid) -> Result<String> {
        let res = self
            .request(Method::GET, &format!("/api/reviews/{review}"))
            .send()
            .await?;
        response_text(res).await
    }

    pub async fn export(&self, review: Uuid) -> Result<String> {
        let res = self
            .request(Method::GET, &format!("/api/reviews/{review}/export"))
            .send()
            .await?;
        response_text(res).await
    }

    pub async fn thread_show(&self, review: Uuid, thread: Uuid) -> Result<String> {
        let res = self
            .request(Method::POST, &format!("/api/threads/{review}/{thread}"))
            .send()
            .await?;
        response_text(res).await
    }

    pub async fn thread_comment(
        &self,
        review: Uuid,
        attempt: &str,
        anchor: &str,
        body: &str,
    ) -> Result<String> {
        let res = self
            .request(
                Method::POST,
                &format!("/api/reviews/{review}/agent/threads"),
            )
            .json(&json!({
                "attempt": attempt,
                "anchor": anchor,
                "body": body,
            }))
            .send()
            .await?;
        response_text(res).await
    }

    pub async fn thread_reply(
        &self,
        review: Uuid,
        thread: Uuid,
        attempt: &str,
        body: &str,
    ) -> Result<String> {
        let res = self
            .request(
                Method::POST,
                &format!("/api/threads/{review}/{thread}/agent/replies"),
            )
            .json(&json!({
                "attempt": attempt,
                "body": body,
                "acknowledge": false,
            }))
            .send()
            .await?;
        response_text(res).await
    }
}

fn read_automation_token(path: &Path) -> Result<String> {
    let metadata = path
        .metadata()
        .context("reading automation token metadata")?;
    ensure!(
        metadata.is_file() && metadata.permissions().mode() & 0o077 == 0,
        "automation token requires a private file"
    );
    ensure!(metadata.len() <= 4096, "automation token file is too large");
    let token = std::fs::read_to_string(path).context("reading automation token")?;
    let token = token.trim();
    ensure!(!token.is_empty(), "automation token file is empty");
    Ok(token.to_owned())
}

async fn response_text(res: reqwest::Response) -> Result<String> {
    let status = res.status();
    let text = res.text().await?;
    ensure!(status.is_success(), "{status}: {text}");
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    #[tokio::test]
    async fn private_upload_never_follows_an_http_redirect() {
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let other = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let remote = Remote::new(&format!("http://{}", server.local_addr().unwrap())).unwrap();
        let target = other.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut stream, _) = server.accept().await.unwrap();
            let mut request = [0; 4096];
            let n = stream.read(&mut request).await.unwrap();
            assert!(request[..n].starts_with(b"POST "));
            stream.write_all(format!("HTTP/1.1 307 Temporary Redirect\r\nLocation: http://{target}/\r\nContent-Length: 0\r\n\r\n").as_bytes()).await.unwrap();
        });
        tokio::select! {
            _ = other.accept() => panic!("unexpected second connection"),
            result = remote.publish("sample",None,None,None) => assert!(result.unwrap_err().to_string().contains("307")),
        }
    }
}
