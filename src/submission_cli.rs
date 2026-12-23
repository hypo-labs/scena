use crate::{
    hosted_storage::HostedStorage,
    owner,
    remote::Remote,
    store::{
        backend::Open,
        hosted_auth::HostedMode,
        submissions::{Access, DEFAULT_TTL_DAYS, GrantKind},
    },
};
use anyhow::{Context, Result, ensure};
use clap::{Args, Subcommand};
use reqwest::Method;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use uuid::Uuid;

#[derive(Args)]
pub(crate) struct Options {
    /// Print compact JSON.
    #[arg(long, global = true)]
    pub(crate) json: bool,
    /// Read a trusted-private hosted processor token from an owner-only file.
    #[arg(long, global = true)]
    submission_token_file: Option<PathBuf>,
    /// Allow a token to travel over HTTP to an explicit private IPv4 address.
    #[arg(long, global = true, requires = "submission_token_file")]
    allow_insecure_submissions: bool,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// List up to 100 submissions in arrival order, without the form values.
    List {
        review: Uuid,
        /// Resume after the last sequence returned by list.
        #[arg(long, default_value_t = 0, value_parser = clap::value_parser!(i64).range(0..))]
        after: i64,
    },
    /// Wait for the oldest queued submission and print only its reference.
    Watch { review: Uuid },
    /// Read the stored values and current status.
    Show { reference: String },
    /// Claim a queued submission before processing it.
    Start { reference: String },
    /// Mark a working submission as completed.
    Complete { reference: String },
    /// Mark a working submission as failed.
    Fail { reference: String },
    /// Allow an account to submit or process responses on an authenticated server.
    Grant {
        review: Uuid,
        #[arg(long)]
        user: Uuid,
        #[arg(long, value_enum)]
        access: Access,
        #[arg(long, default_value_t = DEFAULT_TTL_DAYS, value_parser = clap::value_parser!(i64).range(1..=30))]
        ttl_days: i64,
    },
    /// Revoke an account's submission grant on an authenticated server.
    Revoke { review: Uuid, grant: Uuid },
    /// Revoke a local review's LAN or Tailscale submission link.
    RevokeLocal { review: Uuid, grant: Uuid },
}

#[derive(Subcommand)]
pub(crate) enum PrivateGrant {
    /// Create a trusted-private review's submit link or processor token.
    Grant {
        review: Uuid,
        #[arg(long, value_enum)]
        access: Access,
        #[arg(long, default_value_t = DEFAULT_TTL_DAYS, value_parser = clap::value_parser!(i64).range(1..=30))]
        ttl_days: i64,
        /// SQLite storage directory (or set SCENA_DATA_DIR).
        #[arg(long)]
        data_dir: Option<PathBuf>,
        /// The server's app origin (or set SCENA_PUBLIC_URL).
        #[arg(long)]
        public_url: Option<String>,
        /// Allow submission credentials and values over HTTP on a trusted private network.
        #[arg(long)]
        allow_insecure_submissions: bool,
    },
    /// Revoke a trusted-private review's submit link or processor token.
    Revoke {
        review: Uuid,
        grant: Uuid,
        /// SQLite storage directory (or set SCENA_DATA_DIR).
        #[arg(long)]
        data_dir: Option<PathBuf>,
    },
}

impl PrivateGrant {
    pub(crate) async fn run(self) -> Result<()> {
        match self {
            Self::Grant {
                review,
                access,
                ttl_days,
                data_dir,
                public_url,
                allow_insecure_submissions,
            } => {
                let origin = public_url
                    .or_else(|| std::env::var("SCENA_PUBLIC_URL").ok())
                    .context("provide the server's --public-url or SCENA_PUBLIC_URL")?;
                let url = url::Url::parse(&origin).context("invalid app origin")?;
                ensure!(
                    url.path() == "/"
                        && url.username().is_empty()
                        && url.password().is_none()
                        && url.query().is_none()
                        && url.fragment().is_none()
                        && url.host().is_some(),
                    "provide the app origin without credentials, a path, query, or fragment"
                );
                ensure!(
                    url.scheme() == "https"
                        || (url.scheme() == "http"
                            && allow_insecure_submissions
                            && matches!(url.host(), Some(url::Host::Ipv4(ip)) if crate::tailnet::private_address(ip))),
                    "HTTP requires --allow-insecure-submissions and a private IPv4 app origin"
                );
                let storage = HostedStorage::from_env(data_dir)?;
                let (store, _lock) = storage.open(HostedMode::Private, Open::Existing).await?;
                let mut grant = store
                    .issue_submission_token(
                        &review.to_string(),
                        GrantKind::Private,
                        access,
                        ttl_days,
                    )
                    .await?;
                let url = (access == Access::Submit).then(|| {
                    format!(
                        "{}/reviews/{review}#submit={}",
                        url.origin().ascii_serialization(),
                        grant.token.take().expect("private grant includes a token")
                    )
                });
                let mut result = serde_json::to_value(grant)?;
                if let Some(url) = url {
                    result["url"] = json!(url);
                }
                println!("{result}");
            }
            Self::Revoke {
                review,
                grant,
                data_dir,
            } => {
                let storage = HostedStorage::from_env(data_dir)?;
                let (store, _lock) = storage.open(HostedMode::Private, Open::Existing).await?;
                store
                    .revoke_submission_token(
                        &review.to_string(),
                        &grant.to_string(),
                        GrantKind::Private,
                    )
                    .await?;
            }
        }
        Ok(())
    }
}

fn item(reference: &str) -> Result<String> {
    let (review, id) = reference
        .split_once('/')
        .context("expected <review>/<submission>")?;
    let review = Uuid::parse_str(review).context("invalid review ID")?;
    let id = Uuid::parse_str(id).context("invalid submission ID")?;
    Ok(format!("submissions/{review}/{id}"))
}

impl Options {
    pub(crate) async fn run(
        self,
        profile: &Path,
        remote: Option<String>,
        local: bool,
    ) -> Result<()> {
        let watch = matches!(self.command, Command::Watch { .. });
        let admin = matches!(self.command, Command::Grant { .. } | Command::Revoke { .. });
        let local_admin = matches!(self.command, Command::RevokeLocal { .. });
        ensure!(
            !admin || remote.is_some(),
            "account grants require an explicit --remote origin"
        );
        ensure!(
            !local_admin || remote.is_none(),
            "revoke-local uses the owner's local profile"
        );
        ensure!(
            self.submission_token_file.is_none() || (remote.is_some() && !admin),
            "--submission-token-file requires --remote and a queue operation"
        );
        ensure!(
            local_admin
                || remote.is_some()
                || local
                || crate::destination::remote(None, false, None)?.is_none(),
            "pass an explicit --remote to select a hosted submission queue"
        );
        let mut input = None;
        let operation = match self.command {
            Command::List { review, after } => {
                format!("reviews/{review}/submissions?after={after}")
            }
            Command::Watch { review } => format!("reviews/{review}/submissions/watch"),
            Command::Show { reference } => item(&reference)?,
            Command::Start { reference } => format!("{}/start", item(&reference)?),
            Command::Complete { reference } => format!("{}/complete", item(&reference)?),
            Command::Fail { reference } => format!("{}/fail", item(&reference)?),
            Command::Grant {
                review,
                user,
                access,
                ttl_days,
            } => {
                input = Some(json!({"user":user,"access":access,"ttl_days":ttl_days}));
                format!("reviews/{review}/submission-grants")
            }
            Command::Revoke { review, grant } | Command::RevokeLocal { review, grant } => {
                format!("reviews/{review}/submission-grants/{grant}/revoke")
            }
        };

        let remote = remote
            .as_deref()
            .map(|origin| {
                Remote::for_submissions(
                    origin,
                    profile,
                    self.submission_token_file.as_deref(),
                    self.allow_insecure_submissions,
                )
            })
            .transpose()?;
        let owner = if remote.is_none() {
            Some(owner::start(profile).await?)
        } else {
            None
        };
        loop {
            let response = match (&remote, &owner) {
                (Some(remote), _) => {
                    let prefix = if admin {
                        "/api"
                    } else {
                        "/api/submission-queue"
                    };
                    remote
                        .operation(
                            Method::POST,
                            &format!("{prefix}/{operation}"),
                            input.clone(),
                        )
                        .await?
                }
                (_, Some(owner)) => owner.operation(&operation, b"").await?,
                _ => unreachable!("queue destination has been selected"),
            };
            if watch && response.is_empty() {
                continue;
            }
            if !response.is_empty() {
                if watch || self.json {
                    println!("{response}");
                } else {
                    let value: Value = serde_json::from_str(&response)?;
                    println!("{}", serde_json::to_string_pretty(&value)?);
                }
            }
            return Ok(());
        }
    }
}
