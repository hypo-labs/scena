//! Delete explicitly selected catalog items through the existing management API.
use crate::{destination, owner, remote::Remote};
use anyhow::{Result, ensure};
use axum::http::{Method, StatusCode, header::ORIGIN};
use clap::Args;
use serde::Serialize;
use std::{collections::HashSet, path::Path};
use uuid::Uuid;

#[derive(Args)]
pub(crate) struct Delete {
    /// Review ID to delete. Repeat to select more reviews.
    #[arg(long, value_name = "ID", required_unless_present = "canvas")]
    review: Vec<Uuid>,
    /// Canvas ID to delete. Repeat to select more canvases.
    #[arg(long, value_name = "ID", required_unless_present = "review")]
    canvas: Vec<Uuid>,
    /// Confirm permanent deletion of the selected items.
    #[arg(long, required_unless_present = "dry_run", conflicts_with = "dry_run")]
    yes: bool,
    /// Print the destination and selection without sending any delete requests.
    #[arg(long)]
    dry_run: bool,
    /// Return a JSON result for each selected item.
    #[arg(long)]
    json: bool,
}

#[derive(Clone, Copy, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
enum Resource {
    Review,
    Canvas,
}

impl Resource {
    fn name(self) -> &'static str {
        match self {
            Self::Review => "review",
            Self::Canvas => "canvas",
        }
    }

    fn path(self, id: Uuid) -> String {
        let collection = match self {
            Self::Review => "reviews",
            Self::Canvas => "boards",
        };
        format!("/api/{collection}/{id}/delete")
    }
}

#[derive(Serialize)]
struct Item {
    resource: Resource,
    id: Uuid,
    #[serde(flatten)]
    outcome: Outcome,
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
enum Outcome {
    Planned,
    Deleted,
    Failed { error: String },
    Unknown { error: String },
}

impl Outcome {
    fn unknown(error: impl std::fmt::Display) -> Self {
        Self::Unknown {
            error: format!(
                "could not confirm deletion ({error:#}). Check the item's current state before retrying."
            ),
        }
    }

    fn name(&self) -> &'static str {
        match self {
            Self::Planned => "planned",
            Self::Deleted => "deleted",
            Self::Failed { .. } => "failed",
            Self::Unknown { .. } => "unknown",
        }
    }

    fn error(&self) -> Option<&str> {
        match self {
            Self::Failed { error } | Self::Unknown { error } => Some(error),
            Self::Planned | Self::Deleted => None,
        }
    }
}

enum Client {
    Local(owner::Owner),
    Hosted(Remote),
}

impl Client {
    async fn delete(&self, resource: Resource, id: Uuid) -> Outcome {
        let path = resource.path(id);
        let response = match self {
            Self::Local(owner) => owner
                .api_request(Method::POST, &path, None)
                .await
                .map(|(status, _)| status),
            Self::Hosted(remote) => remote
                .request(Method::POST, &path)
                .header(ORIGIN, remote.base_url())
                .send()
                .await
                .map(|response| response.status())
                .map_err(anyhow::Error::from),
        };
        match response {
            Ok(StatusCode::NO_CONTENT) => Outcome::Deleted,
            Ok(status) if status.is_server_error() => Outcome::unknown(status),
            Ok(status) => Outcome::Failed {
                error: format!("unexpected deletion response ({status})"),
            },
            Err(error) => Outcome::unknown(error),
        }
    }
}

impl Delete {
    pub(crate) async fn run(
        self,
        profile: &Path,
        remote_arg: Option<String>,
        local: bool,
    ) -> Result<()> {
        ensure!(
            local || remote_arg.is_some(),
            "select --local or --remote URL explicitly for deletion"
        );
        let target = destination::remote(remote_arg, local, None)?;
        let origin = target
            .as_ref()
            .map(|target| {
                destination::validate_origin(&target.origin)
                    .map(|url| url.origin().ascii_serialization())
            })
            .transpose()?;
        let mut seen = HashSet::new();
        let mut items: Vec<_> = self
            .review
            .into_iter()
            .map(|id| (Resource::Review, id))
            .chain(self.canvas.into_iter().map(|id| (Resource::Canvas, id)))
            .filter(|item| seen.insert(*item))
            .map(|(resource, id)| Item {
                resource,
                id,
                outcome: Outcome::Planned,
            })
            .collect();
        let destination = match &origin {
            Some(origin) => format!("Hosted instance {origin}"),
            None => format!("Local profile {}", profile.display()),
        };
        if !self.json {
            println!("{destination}");
        }
        if self.yes {
            let client = match target {
                Some(target) => Client::Hosted(target.connect(profile)?),
                None => Client::Local(owner::start(profile).await?),
            };
            for item in &mut items {
                item.outcome = client.delete(item.resource, item.id).await;
            }
        }
        if self.json {
            println!(
                "{}",
                serde_json::json!({
                    "schema_version": 1,
                    "destination": if origin.is_some() { "remote" } else { "local" },
                    "remote": origin,
                    "profile": origin.is_none().then(|| profile.display().to_string()),
                    "dry_run": self.dry_run,
                    "items": items,
                })
            );
        } else {
            for item in &items {
                print!(
                    "{} {} {}",
                    item.outcome.name(),
                    item.resource.name(),
                    item.id
                );
                if let Some(error) = item.outcome.error() {
                    print!(" ({error})");
                }
                println!();
            }
        }
        ensure!(
            items.iter().all(|item| item.outcome.error().is_none()),
            "one or more deletions failed or could not be confirmed"
        );
        Ok(())
    }
}
