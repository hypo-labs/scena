use crate::owner;
use anyhow::{Context, Result};
use clap::Subcommand;
use std::path::Path;
use uuid::Uuid;

#[derive(Subcommand)]
pub(crate) enum Command {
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
}

fn item(reference: &str) -> Result<String> {
    let (review, id) = reference
        .split_once('/')
        .context("expected <review>/<submission>")?;
    let review = Uuid::parse_str(review).context("invalid review ID")?;
    let id = Uuid::parse_str(id).context("invalid submission ID")?;
    Ok(format!("submissions/{review}/{id}"))
}

impl Command {
    pub(crate) async fn run(self, profile: &Path, json: bool) -> Result<()> {
        let watch = matches!(self, Self::Watch { .. });
        let operation = match self {
            Self::List { review, after } => format!("reviews/{review}/submissions?after={after}"),
            Self::Watch { review } => format!("reviews/{review}/submissions/watch"),
            Self::Show { reference } => item(&reference)?,
            Self::Start { reference } => format!("{}/start", item(&reference)?),
            Self::Complete { reference } => format!("{}/complete", item(&reference)?),
            Self::Fail { reference } => format!("{}/fail", item(&reference)?),
        };
        let owner = owner::start(profile).await?;
        loop {
            let response = owner.operation(&operation, b"").await?;
            if watch && response.is_empty() {
                continue;
            }
            if watch || json {
                println!("{response}");
            } else {
                let value: serde_json::Value = serde_json::from_str(&response)?;
                println!("{}", serde_json::to_string_pretty(&value)?);
            }
            return Ok(());
        }
    }
}
