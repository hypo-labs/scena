use crate::{remote::Remote, service::hosted_auth::https_origin};
use anyhow::{Context, Result, ensure};
use clap::Args;
use reqwest::Method;
use serde_json::{Value, json};
use uuid::Uuid;

#[derive(Args)]
#[command(group(clap::ArgGroup::new("destination").required(true).args(["organization", "create_organization"])))]
pub(crate) struct FirstReview {
    /// Publish the sample in an existing organization.
    #[arg(long)]
    organization: Option<Uuid>,
    /// Create an organization owned by the signed-in administrator, then publish.
    #[arg(long, value_name = "NAME")]
    create_organization: Option<String>,
    /// Print the organization, review ID and URL as JSON.
    #[arg(long)]
    json: bool,
}

impl FirstReview {
    pub(crate) async fn run(self, remote: Remote) -> Result<()> {
        https_origin(remote.base_url())?;
        let session: Value = serde_json::from_str(
            &remote
                .operation(Method::GET, "/api/auth/session", None)
                .await?,
        )?;
        ensure!(
            session["authenticated"] == true,
            "sign in with scena auth login first"
        );
        let organization = if let Some(name) = self.create_organization {
            let name = name.trim();
            ensure!(!name.is_empty(), "choose an organization name");
            ensure!(
                session["user"]["instance_admin"] == true,
                "finish administrator bootstrap or select an existing --organization"
            );
            let owner: Uuid = serde_json::from_value(session["user"]["id"].clone())?;
            let existing: Value = serde_json::from_str(
                &remote
                    .operation(Method::GET, "/api/organizations", None)
                    .await?,
            )?;
            let organizations = existing["organizations"]
                .as_array()
                .context("missing organization list")?;
            ensure!(
                !organizations.iter().any(|org| org["name"] == name),
                "organization already exists; use scena org list and pass --organization ID"
            );
            let created: Value = serde_json::from_str(
                &remote
                    .operation(
                        Method::POST,
                        "/api/organizations",
                        Some(json!({"name": name, "owner_id": owner, "require_new_name": true})),
                    )
                    .await?,
            )?;
            serde_json::from_value(created["id"].clone()).context("invalid organization ID")?
        } else {
            self.organization.context("choose an organization")?
        };
        let result = remote
            .publish(
                include_str!("first-review.html"),
                None,
                None,
                Some(organization),
            )
            .await
            .with_context(|| {
                format!(
                    "check scena review list before retrying with --organization {organization}"
                )
            })?;
        let id: Uuid = serde_json::from_value(result["review_id"].clone())?;
        let url = format!("{}/reviews/{id}", remote.base_url());
        if self.json {
            println!(
                "{}",
                json!({"organization_id": organization, "review_id": id, "review_url": url,
                    "browser_url": url, "browser_access": crate::browser_link::hosted()})
            );
        } else {
            println!(
                "Organization {organization}\nReview URL {url}\nBrowser access depends on the server and browser account.\nOpen the review and choose Manage access to invite a commenter."
            );
        }
        Ok(())
    }
}
