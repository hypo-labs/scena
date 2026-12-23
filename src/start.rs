use crate::{
    Operation,
    destination::{self, Destination},
    hosted_cli,
    hosted_setup::{
        self,
        wizard::{choose, choose_with_details, text},
    },
    remote::Remote,
    tailnet,
};
use anyhow::{Context, Result, ensure};
use clap::Args;
use std::{
    io::{self, IsTerminal, Write},
    net::Ipv4Addr,
    path::{Path, PathBuf},
};
use uuid::Uuid;

#[derive(Args)]
pub struct Start {
    /// HTML file or folder. Omit to try the built-in sample.
    path: Option<PathBuf>,
    /// Open on this computer only.
    #[arg(long, conflicts_with_all=["ip", "tailscale", "remote"])]
    local: bool,
    /// Share this review on one trusted LAN or VPN interface.
    #[arg(long, conflicts_with_all=["tailscale", "remote"])]
    ip: Option<Ipv4Addr>,
    /// Share this review on the current Tailscale node.
    #[arg(long, conflicts_with = "remote")]
    tailscale: bool,
    /// Include a private author link for commenting on another device.
    #[arg(long)]
    write: bool,
    /// Publish to an existing organization on an authenticated instance.
    #[arg(long)]
    organization: Option<Uuid>,
    /// Do not open the desktop browser.
    #[arg(long)]
    no_browser: bool,
    /// Never prompt. Only a saved local destination can run unattended.
    #[arg(long)]
    headless: bool,
    /// Approve an exact declared HTTPS origin for this revision. Repeat as needed.
    #[arg(long)]
    allow_connect: Vec<String>,
    /// Require the SHA-256 revision digest returned by connect --json.
    #[arg(long, value_name = "DIGEST")]
    expect_revision: Option<String>,
    /// Return review details as JSON without prompting.
    #[arg(long)]
    json: bool,
}

pub struct Next {
    pub command: Operation,
    pub remote: Option<String>,
    pub share: Option<(tailnet::Node, bool)>,
}

impl Start {
    pub async fn prepare(
        mut self,
        mut remote: Option<String>,
        profile: &Path,
    ) -> Result<Option<Next>> {
        let interactive =
            !self.headless && !self.json && io::stdin().is_terminal() && io::stderr().is_terminal();
        let sharing = self.ip.is_some() || self.tailscale;
        // A global --remote before the subcommand bypasses clap's local conflicts.
        ensure!(
            remote.is_none() || (!self.local && !sharing),
            "--remote conflicts with --local, --ip and --tailscale"
        );
        ensure!(
            !self.write || sharing,
            "--write requires --ip or --tailscale"
        );
        if !self.local && !sharing && remote.is_none() {
            remote = std::env::var("SCENA_REMOTE")
                .ok()
                .filter(|url| !url.trim().is_empty());
        }
        if !self.local && !sharing && remote.is_none() {
            match destination::load()? {
                Some(Destination::Local) => self.local = true,
                Some(Destination::Tailscale) => {
                    ensure!(
                        interactive,
                        "confirm sharing with --tailscale or choose --local"
                    );
                    self.tailscale = true;
                }
                Some(Destination::Remote {
                    origin,
                    organization,
                }) => {
                    ensure!(
                        interactive,
                        "confirm publication with --remote URL or choose --local"
                    );
                    remote = Some(origin);
                    self.organization = self.organization.or(organization);
                }
                None => {}
            }
        }
        ensure!(
            self.organization.is_none() || remote.is_some(),
            "--organization requires a remote instance"
        );
        let mut selected_node = None;
        let mut authenticated_deploy = false;
        if !self.local && !sharing && !self.tailscale && remote.is_none() {
            ensure!(
                interactive,
                "choose --local, --ip ADDRESS, --tailscale or --remote URL"
            );
            let source = self
                .path
                .as_ref()
                .map(|path| path.display().to_string())
                .unwrap_or_else(|| "the built-in sample".into());
            match choose(
                &format!("Where do you want to review {source}?"),
                &[
                    (
                        "This computer",
                        "Open a local review. Only this computer can connect.",
                    ),
                    (
                        "Tailscale",
                        "Share one review while this computer is online. Use the current Tailscale IP.",
                    ),
                    (
                        "Private LAN or VPN",
                        "Anyone who can reach this HTTP link can read this review. Choose one trusted interface.",
                    ),
                    (
                        "New server",
                        "Keep reviews online with Docker. Choose private HTTP or HTTPS with sign-in.",
                    ),
                    (
                        "Existing server",
                        "Publish to a private IP or sign in to an HTTPS instance.",
                    ),
                ],
            )? {
                None => return Ok(None),
                Some(0) => self.local = true,
                Some(1) => self.tailscale = true,
                Some(2) => {
                    let interfaces = hosted_setup::private::interfaces().unwrap_or_default();
                    let labels: Vec<_> = interfaces
                        .iter()
                        .map(|i| format!("{}  {}", i.ip, i.name))
                        .collect();
                    let mut choices: Vec<_> = labels
                        .iter()
                        .zip(&interfaces)
                        .map(|(label, i)| {
                            (
                                label.as_str(),
                                if i.ip.is_loopback() {
                                    "This computer only."
                                } else {
                                    "Choose a network you trust."
                                },
                            )
                        })
                        .collect();
                    choices.push((
                        "Enter an address",
                        "Type a private IPv4 address on this computer.",
                    ));
                    let Some(index) = choose("Which interface can the reader reach?", &choices)?
                    else {
                        return Ok(None);
                    };
                    self.ip = Some(if let Some(item) = interfaces.get(index) {
                        item.ip
                    } else {
                        let Some(value) = text(
                            "Private IPv4 address",
                            "Use this computer's LAN or VPN address.",
                            "",
                        )?
                        else {
                            return Ok(None);
                        };
                        value.parse().context("enter an IPv4 address")?
                    });
                }
                Some(3) => {
                    remote = hosted_setup::guided()?;
                    authenticated_deploy = remote
                        .as_ref()
                        .is_some_and(|url| url.starts_with("https://"));
                    if remote.is_none() {
                        return Ok(None);
                    }
                }
                _ => {
                    remote = text(
                        "App URL",
                        "Use the app address, not the preview address.",
                        "https://",
                    )?;
                    if remote.is_none() {
                        return Ok(None);
                    }
                }
            }
        }
        // Both the wizard and a saved Tailscale destination need consent.
        if !sharing && (self.tailscale || self.ip.is_some()) {
            let node = tailnet::resolve(self.ip).await?;
            let Some(choice) = choose(
                &format!("Share one review on {} over HTTP?", node.ip),
                &[
                    (
                        "Read only",
                        "Anyone who can connect can read it. Run scena stop to disconnect.",
                    ),
                    (
                        "Author link",
                        "Keep the link private. Its holder can comment as the author.",
                    ),
                ],
            )?
            else {
                return Ok(None);
            };
            self.write = choice == 1;
            selected_node = Some(node);
        }
        if let Some(url) = &remote {
            let parsed = destination::validate_origin(url)?;
            let secure = parsed.scheme() == "https";
            if interactive {
                let mut choices = vec![
                    (
                        if secure {
                            "Sign in and publish"
                        } else {
                            "Publish review"
                        },
                        "This sends the HTML to the server and stores it there.",
                    ),
                    ("Cancel", "Leave the server unchanged."),
                ];
                if secure && !authenticated_deploy && self.organization.is_none() {
                    choices.push(("Existing private HTTPS server without sign-in",
                        "Only for a trusted legacy server. Everyone who can connect has full access."));
                }
                let origin = parsed.origin().ascii_serialization();
                let organization_id = self.organization.map(|id| id.to_string());
                let mut details = vec![origin.as_str()];
                if let Some(id) = &organization_id {
                    details.extend(["Organization", id.as_str()]);
                }
                let login =
                    match choose_with_details("Publish to this server?", &details, &choices)? {
                        Some(0) => secure,
                        Some(2) => {
                            ensure!(
                                hosted_cli::read_credential(profile, url)?.is_none()
                                    && std::env::var_os("SCENA_AUTOMATION_TOKEN_FILE").is_none(),
                                "this server has a saved credential. Use the sign-in option"
                            );
                            false
                        }
                        _ => return Ok(None),
                    };
                if login {
                    let auth = hosted_cli::AuthRemote::new(url)?;
                    if !auth.signed_in(profile).await? {
                        auth.login(profile, self.no_browser).await?;
                    }
                    if self.organization.is_none() {
                        let server = Remote::for_profile(url, profile)?;
                        let Some(org) = organization(&server).await? else {
                            return Ok(None);
                        };
                        self.organization = Some(org);
                    }
                }
            }
        }
        if sharing {
            selected_node = Some(tailnet::resolve(self.ip).await?);
        }
        let path = match self.path {
            Some(path) => path,
            None => {
                let mut sample = tempfile::Builder::new()
                    .prefix("first-review-")
                    .suffix(".html")
                    .tempfile_in(profile)?;
                sample.write_all(include_bytes!("first-review.html"))?;
                sample.keep()?.1
            }
        };
        let share = selected_node.map(|node| (node, self.write));
        let command = if remote.is_some() {
            Operation::Publish {
                file_or_folder: path,
                review: None,
                organization: self.organization,
                title: None,
                allow_connect: self.allow_connect,
                expect_revision: self.expect_revision,
                json: self.json,
            }
        } else {
            Operation::Open {
                file_or_folder: Some(path),
                review: None,
                no_browser: self.no_browser || self.headless || self.json,
                allow_connect: self.allow_connect,
                expect_revision: self.expect_revision,
                deny_connect: false,
                json: self.json,
            }
        };
        Ok(Some(Next {
            command,
            remote,
            share,
        }))
    }
}

async fn organization(server: &Remote) -> Result<Option<Uuid>> {
    use reqwest::Method;
    use serde_json::{Value, json};
    let response: Value = serde_json::from_str(
        &server
            .operation(Method::GET, "/api/organizations", None)
            .await?,
    )?;
    let orgs: Vec<_> = response["organizations"]
        .as_array()
        .context("missing organizations")?
        .iter()
        .filter(|org| org["role"].is_string())
        .collect();
    let session: Value = serde_json::from_str(
        &server
            .operation(Method::GET, "/api/auth/session", None)
            .await?,
    )?;
    let admin = session["user"]["instance_admin"] == true;
    ensure!(
        admin || !orgs.is_empty(),
        "Ask an administrator for an invitation. On a new server, finish bootstrap and resume with scena start --remote {}",
        server.base_url()
    );
    let mut choices: Vec<_> = orgs
        .iter()
        .map(|o| {
            (
                o["name"].as_str().unwrap_or("Organization"),
                "Publish to this organization.",
            )
        })
        .collect();
    if admin {
        choices.push((
            "Create an organization",
            "Create a team and publish its first review.",
        ));
    }
    let Some(index) = choose("Where should this review go?", &choices)? else {
        return Ok(None);
    };
    if let Some(org) = orgs.get(index) {
        return Ok(Some(serde_json::from_value(org["id"].clone())?));
    }
    ensure!(admin, "only administrators can create organizations");
    let Some(name) = text(
        "Create organization",
        "Press Enter to create the organization and publish.",
        "Product",
    )?
    else {
        return Ok(None);
    };
    let request = json!({
        "name": name,
        "owner_id": session["user"]["id"],
        "require_new_name": true
    });
    let response = server
        .operation(Method::POST, "/api/organizations", Some(request))
        .await?;
    let org: Value = serde_json::from_str(&response)?;
    Ok(Some(serde_json::from_value(org["id"].clone())?))
}
