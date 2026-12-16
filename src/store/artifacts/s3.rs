use std::{fs::File, future::Future, io::Read, time::Duration};

use anyhow::{Context, Result, bail, ensure};
use futures_util::StreamExt;
use http_body_util::{BodyExt, Limited};
use object_store::{
    ClientConfigKey, ClientOptions, Error, ObjectStore, ObjectStoreExt, PutMode, PutOptions,
    RetryConfig,
    aws::{AmazonS3, AmazonS3Builder, AmazonS3ConfigKey, S3ConditionalPut},
    client::{
        HttpClient, HttpConnector, HttpError, HttpErrorKind, HttpRequest, HttpResponse,
        HttpResponseBody, HttpService,
    },
    path::Path,
};
use url::Url;

use super::{DIGEST_DIRECTORY, MAX_BYTES, config, required_config, verify_content};

const TIMEOUT: Duration = Duration::from_secs(20);
const MAX_PREFIX: usize = 1024 - DIGEST_DIRECTORY.len() - 64 - 2;

#[derive(Clone)]
pub(crate) struct S3 {
    pub(super) location: String,
    directory: Path,
    client: AmazonS3,
}

impl S3 {
    pub(super) async fn from_env() -> Result<Self> {
        let bucket = required_config("SCENA_S3_BUCKET")?;
        ensure!(
            (3..=63).contains(&bucket.len())
                && bucket.starts_with(|c: char| c.is_ascii_alphanumeric())
                && bucket.ends_with(|c: char| c.is_ascii_alphanumeric())
                && bucket
                    .bytes()
                    .all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'.' | b'-')),
            "SCENA_S3_BUCKET must contain a valid bucket name"
        );
        let prefix = config("SCENA_S3_PREFIX")?.unwrap_or_default();
        let prefix = validate_prefix(&prefix)?;
        let allow_http = match config("SCENA_S3_ALLOW_HTTP")?.as_deref() {
            None | Some("false") => false,
            Some("true") => true,
            Some(_) => bail!("SCENA_S3_ALLOW_HTTP must be true or false"),
        };
        let endpoint = config("SCENA_S3_ENDPOINT")?
            .as_deref()
            .map(|value| parse_endpoint(value, allow_http))
            .transpose()?;
        let r2 = endpoint
            .as_ref()
            .and_then(Url::host_str)
            .is_some_and(|host| host.ends_with(".r2.cloudflarestorage.com"));
        let region = match config("SCENA_S3_REGION")? {
            Some(region) => region,
            None if r2 => "auto".into(),
            None => config("AWS_REGION")?
                .or(config("AWS_DEFAULT_REGION")?)
                .unwrap_or_else(|| "us-east-1".into()),
        };
        ensure!(
            !region.is_empty()
                && region
                    .bytes()
                    .all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'-')),
            "the S3 region must contain lowercase letters, digits, or hyphens"
        );
        let endpoint = endpoint.map_or_else(
            || {
                let suffix = if region.starts_with("cn-") {
                    "amazonaws.com.cn"
                } else {
                    "amazonaws.com"
                };
                format!("https://s3.{region}.{suffix}")
            },
            |url| url.origin().ascii_serialization(),
        );

        // Use only the AWS credentials and role settings. Scena owns the endpoint and key layout.
        let builder = tokio::task::spawn_blocking(credentials).await??;
        #[allow(
            deprecated,
            reason = "ring keeps the build free of CMake and platform TLS SDKs"
        )]
        let _ = rustls::crypto::ring::default_provider().install_default();
        let client = builder
            .with_bucket_name(&bucket)
            .with_region(region)
            .with_endpoint(&endpoint)
            .with_conditional_put(S3ConditionalPut::ETagMatch)
            .with_allow_http(allow_http)
            .with_http_connector(S3Connector)
            .with_retry(RetryConfig {
                max_retries: 2,
                retry_timeout: TIMEOUT,
                ..Default::default()
            })
            .build()
            .map_err(|_| anyhow::anyhow!("could not configure S3 artifact storage"))?;
        let directory = Path::parse(prefix)?.join(DIGEST_DIRECTORY);
        let location = if prefix.is_empty() {
            format!("s3:{endpoint}/{bucket}")
        } else {
            format!("s3:{endpoint}/{bucket}/{prefix}")
        };
        Ok(Self {
            location,
            directory,
            client,
        })
    }

    pub(super) async fn put(&self, digest: &str, bytes: &[u8]) -> Result<()> {
        bounded(async {
            let key = self.directory.clone().join(digest);
            let options = PutOptions {
                mode: PutMode::Create,
                ..Default::default()
            };
            match self
                .client
                .put_opts(&key, bytes.to_vec().into(), options)
                .await
            {
                Ok(_) => Ok(()),
                Err(Error::AlreadyExists { .. }) => {
                    let existing = self.get(digest, bytes.len()).await?;
                    verify_content(digest, bytes.len(), &existing)
                }
                Err(error) => Err(storage_error(error)),
            }
        })
        .await
    }

    pub(super) async fn get(&self, digest: &str, size: usize) -> Result<Vec<u8>> {
        bounded(async {
            let key = self.directory.clone().join(digest);
            let result = self.client.get(&key).await.map_err(storage_error)?;
            ensure!(
                result.meta.size == size as u64,
                "artifact object size mismatch"
            );
            let mut stream = result.into_stream();
            let mut contents = Vec::with_capacity(size);
            while let Some(chunk) = stream.next().await {
                let chunk = chunk.map_err(storage_error)?;
                ensure!(
                    chunk.len() <= size - contents.len(),
                    "artifact object size mismatch"
                );
                contents.extend_from_slice(&chunk);
            }
            Ok(contents)
        })
        .await
    }
}

#[derive(Debug)]
struct S3Connector;

impl HttpConnector for S3Connector {
    fn connect(&self, options: &ClientOptions) -> object_store::Result<HttpClient> {
        // The builder sets AllowHttp independently for STS and instance/container metadata.
        let allow_http = options.get_config_value(&ClientConfigKey::AllowHttp);
        let client = reqwest::Client::builder()
            .https_only(allow_http.as_deref() != Some("true"))
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(3))
            .timeout(Duration::from_secs(10))
            .build()
            .map_err(|source| Error::Generic {
                store: "S3 HTTP client",
                source: Box::new(source),
            })?;
        Ok(HttpClient::new(BoundedTransport(HttpClient::new(client))))
    }
}

#[derive(Debug)]
struct BoundedTransport(HttpClient);

#[async_trait::async_trait]
impl HttpService for BoundedTransport {
    async fn call(&self, request: HttpRequest) -> Result<HttpResponse, HttpError> {
        let (parts, body) = self.0.execute(request).await?.into_parts();
        let body = if parts.status.is_success() {
            HttpResponseBody::new(
                Limited::new(body, MAX_BYTES)
                    .map_err(|error| HttpError::new_boxed(HttpErrorKind::Decode, error)),
            )
        } else {
            // Preserve the status for S3 error mapping without exposing provider response text.
            Vec::new().into()
        };
        Ok(HttpResponse::from_parts(parts, body))
    }
}

async fn bounded<T>(request: impl Future<Output = Result<T>>) -> Result<T> {
    tokio::time::timeout(TIMEOUT, request)
        .await
        .context("S3 artifact object operation timed out")?
}

fn storage_error(error: Error) -> anyhow::Error {
    // Upstream errors may include endpoint response bodies or authentication details.
    let message = match error {
        Error::NotFound { .. } => "S3 artifact object is missing",
        Error::PermissionDenied { .. } | Error::Unauthenticated { .. } => {
            "S3 artifact storage denied access"
        }
        _ => "S3 artifact object operation failed",
    };
    anyhow::anyhow!("{message}")
}

fn validate_prefix(prefix: &str) -> Result<&str> {
    let prefix = prefix.trim_matches('/');
    ensure!(
        prefix.is_empty()
            || (prefix.len() <= MAX_PREFIX
                && prefix.split('/').all(|segment| {
                    !matches!(segment, "" | "." | "..")
                        && segment
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
                })),
        "SCENA_S3_PREFIX must contain valid slash-separated key segments"
    );
    Ok(prefix)
}

fn parse_endpoint(value: &str, allow_http: bool) -> Result<Url> {
    let endpoint = Url::parse(value).context("SCENA_S3_ENDPOINT must be an HTTP(S) origin")?;
    ensure!(
        matches!(endpoint.scheme(), "http" | "https")
            && endpoint.host_str().is_some()
            && endpoint.username().is_empty()
            && endpoint.password().is_none()
            && endpoint.path() == "/"
            && endpoint.query().is_none()
            && endpoint.fragment().is_none(),
        "SCENA_S3_ENDPOINT must be an HTTP(S) origin without credentials"
    );
    ensure!(
        endpoint.scheme() == "https" || allow_http,
        "HTTP S3 endpoints require SCENA_S3_ALLOW_HTTP=true"
    );
    Ok(endpoint)
}

fn credentials() -> Result<AmazonS3Builder> {
    let mut builder = AmazonS3Builder::new();
    let access = credential("AWS_ACCESS_KEY_ID", "AWS_ACCESS_KEY_ID_FILE")?;
    let secret = credential("AWS_SECRET_ACCESS_KEY", "AWS_SECRET_ACCESS_KEY_FILE")?;
    let token = credential("AWS_SESSION_TOKEN", "AWS_SESSION_TOKEN_FILE")?;
    match (access, secret, token) {
        (Some(access), Some(secret), token) => {
            builder = builder
                .with_access_key_id(access)
                .with_secret_access_key(secret);
            if let Some(token) = token {
                builder = builder.with_token(token);
            }
        }
        (None, None, None) => {
            for key in [
                AmazonS3ConfigKey::WebIdentityTokenFile,
                AmazonS3ConfigKey::RoleArn,
                AmazonS3ConfigKey::RoleSessionName,
                AmazonS3ConfigKey::ContainerCredentialsRelativeUri,
                AmazonS3ConfigKey::ContainerCredentialsFullUri,
                AmazonS3ConfigKey::ContainerAuthorizationTokenFile,
            ] {
                if let Some(value) = config(&key.as_ref().to_ascii_uppercase())? {
                    builder = builder.with_config(key, value);
                }
            }
        }
        _ => bail!(
            "S3 static credentials require both AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY or their _FILE forms"
        ),
    }
    Ok(builder)
}

fn credential(name: &str, file_name: &str) -> Result<Option<String>> {
    const LIMIT: u64 = 16 * 1024;
    let value = match (config(name)?, std::env::var_os(file_name)) {
        (None, None) => return Ok(None),
        (Some(value), None) => value,
        (None, Some(path)) => {
            let file = File::open(path).with_context(|| format!("open {file_name}"))?;
            let mut value = String::new();
            file.take(LIMIT + 1)
                .read_to_string(&mut value)
                .with_context(|| format!("read {file_name}"))?;
            ensure!(value.len() as u64 <= LIMIT, "{file_name} exceeds 16 KiB");
            value
        }
        (Some(_), Some(_)) => bail!("set only one of {name} or {file_name}"),
    };
    let value = value.trim();
    ensure!(
        !value.is_empty(),
        "{name} must provide a nonempty credential"
    );
    Ok(Some(value.to_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_endpoint_and_requires_opt_in_for_http() {
        assert_eq!(
            parse_endpoint("HTTPS://example.test:443/", false)
                .unwrap()
                .origin()
                .ascii_serialization(),
            "https://example.test"
        );
        assert!(parse_endpoint("http://127.0.0.1:9000", false).is_err());
        assert!(parse_endpoint("http://127.0.0.1:9000", true).is_ok());
        for endpoint in [
            "https://user:password@example.test",
            "https://example.test/?secret=query",
            "https://example.test/path",
            "https://example.test/#fragment",
        ] {
            let error = parse_endpoint(endpoint, true).unwrap_err();
            assert!(!format!("{error:#}").contains(endpoint));
        }
    }

    #[test]
    fn normalizes_prefix_and_rejects_ambiguous_keys() {
        assert_eq!(validate_prefix("/scena/prod/").unwrap(), "scena/prod");
        assert_eq!(validate_prefix("").unwrap(), "");
        for prefix in ["a/../b", "a/./b", "a//b", "a?b", "a/%2Fb"] {
            assert!(validate_prefix(prefix).is_err());
        }
        assert!(validate_prefix(&"x".repeat(MAX_PREFIX + 1)).is_err());
    }
}
