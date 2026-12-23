//! Per-user destination shared by client commands.
use crate::config::Document;
use crate::{config, tailnet};
use anyhow::{Context, Result, ensure};
use clap::Subcommand;
use serde_json::json;
use std::io::{self, IsTerminal};
use uuid::Uuid;

#[derive(Debug)]
pub enum ChoiceRequired {
    Server,
    Upload,
    Share,
    Destination,
}

impl std::fmt::Display for ChoiceRequired {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Server => {
                "missing --remote <URL>; set a default with scena default set --remote <URL>"
            }
            Self::Upload => "confirm publication with --remote URL or choose --local",
            Self::Share => "confirm sharing with --tailscale or choose --local",
            Self::Destination => "choose --local, --ip ADDRESS, --tailscale or --remote URL",
        })
    }
}

impl std::error::Error for ChoiceRequired {}

#[derive(Subcommand)]
pub enum Command {
    /// Print the saved destination.
    Show {
        #[arg(long)]
        json: bool,
    },
    /// Save --local, --tailscale or --remote URL. This never shares a review.
    Set {
        #[arg(long)]
        tailscale: bool,
        /// Organization UUID for an authenticated HTTPS server.
        #[arg(long)]
        organization: Option<Uuid>,
    },
    /// Forget the saved destination.
    Clear,
}

pub enum Destination {
    Local,
    Tailscale,
    Remote {
        origin: String,
        organization: Option<Uuid>,
    },
}

pub struct RemoteDestination {
    pub origin: String,
    pub organization: Option<Uuid>,
    explicit: bool,
}

pub fn remote(
    remote: Option<String>,
    local: bool,
    creation_prompt: Option<&str>,
) -> Result<Option<RemoteDestination>> {
    if let Some(origin) = remote {
        return Ok(Some(RemoteDestination {
            origin,
            organization: None,
            explicit: true,
        }));
    }
    if local {
        return Ok(None);
    }
    Ok(match (load()?, creation_prompt) {
        (
            Some(Destination::Remote {
                origin,
                organization,
            }),
            _,
        ) => Some(RemoteDestination {
            origin,
            organization,
            explicit: false,
        }),
        (None, Some(title)) if interactive() => {
            require_explicit_automation_remote(false)?;
            let choices = [
                (
                    "This computer",
                    "Keep this review or canvas in the local profile.",
                ),
                ("Existing server", "Use a hosted Scena instance."),
            ];
            match crate::hosted_setup::wizard::choose(title, &choices)? {
                Some(0) => None,
                Some(_) => Some(prompt_remote()?),
                None => anyhow::bail!("destination selection cancelled"),
            }
        }
        _ => None,
    })
}

pub fn require_explicit_automation_remote(explicit: bool) -> Result<()> {
    ensure!(
        explicit || std::env::var_os("SCENA_AUTOMATION_TOKEN_FILE").is_none(),
        "SCENA_AUTOMATION_TOKEN_FILE requires an explicit --remote URL for remote operations"
    );
    Ok(())
}

fn prompt_remote() -> Result<RemoteDestination> {
    require_explicit_automation_remote(false)?;
    let origin = crate::hosted_setup::wizard::text(
        "App URL",
        "Enter the hosted Scena app address.",
        "https://",
    )?
    .context("no remote instance selected")?;
    let origin = validate_origin(&origin)?.origin().ascii_serialization();
    Ok(RemoteDestination {
        origin,
        organization: None,
        explicit: false,
    })
}

pub fn require_remote(
    remote_arg: Option<String>,
    local: bool,
    prompt: bool,
) -> Result<RemoteDestination> {
    ensure!(!local, "this command requires a remote instance");
    if let Some(remote) = remote(remote_arg, false, None)? {
        return Ok(remote);
    }
    require_explicit_automation_remote(false)?;
    if prompt && interactive() {
        return prompt_remote();
    }
    anyhow::bail!(ChoiceRequired::Server)
}

pub fn interactive() -> bool {
    io::stdin().is_terminal() && io::stderr().is_terminal() && io::stdout().is_terminal()
}

impl RemoteDestination {
    pub fn connect(&self, profile: &std::path::Path) -> Result<crate::remote::Remote> {
        require_explicit_automation_remote(self.explicit)?;
        crate::remote::Remote::for_profile(&self.origin, profile)
    }

    pub fn require_upload_confirmation(&self, prompt: bool) -> Result<()> {
        require_explicit_automation_remote(self.explicit)?;
        ensure!(
            self.explicit || (prompt && interactive()),
            ChoiceRequired::Upload
        );
        Ok(())
    }

    pub fn confirm_upload(&self, prompt: bool, organization: Option<Uuid>) -> Result<()> {
        self.require_upload_confirmation(prompt)?;
        if self.explicit {
            return Ok(());
        }
        let organization = organization.map(|id| id.to_string());
        let mut details = vec![self.origin.as_str()];
        if let Some(id) = &organization {
            details.extend(["Organization", id.as_str()]);
        }
        ensure!(
            crate::hosted_setup::wizard::choose_with_details(
                "Publish to this server?",
                &details,
                &[
                    ("Cancel", "Leave the server unchanged."),
                    ("Publish", "Send the HTML to the server and store it there."),
                ],
            )? == Some(1),
            "publication cancelled"
        );
        Ok(())
    }
}

pub fn validate_origin(raw: &str) -> Result<url::Url> {
    let url = url::Url::parse(raw).context("invalid remote URL")?;
    let authority = raw
        .strip_suffix('/')
        .unwrap_or(raw)
        .split_once("://")
        .map(|(_, authority)| authority);
    ensure!(
        authority.is_some_and(|s| !s.is_empty()
            && !s.contains(['/', '\\', '@'])
            && !s.contains(char::is_whitespace))
            && url.path() == "/"
            && url.query().is_none()
            && url.fragment().is_none()
            && url.username().is_empty()
            && url.password().is_none()
            && url.host().is_some(),
        "use the app origin without a path or credentials"
    );
    ensure!(
        url.scheme() == "https"
            || (url.scheme() == "http"
                && matches!(url.host(), Some(url::Host::Ipv4(ip)) if tailnet::private_address(ip))),
        "use HTTPS or a private HTTP IPv4 address"
    );
    Ok(url)
}

impl Destination {
    fn remote(raw: &str, organization: Option<Uuid>) -> Result<Self> {
        let url = validate_origin(raw)?;
        ensure!(
            organization.is_none() || url.scheme() == "https",
            "--organization requires HTTPS"
        );
        Ok(Self::Remote {
            origin: url.origin().ascii_serialization(),
            organization,
        })
    }

    fn name(&self) -> &'static str {
        match self {
            Self::Local => "local",
            Self::Tailscale => "tailscale",
            Self::Remote { .. } => "remote",
        }
    }
}

fn parse(document: &Document) -> Result<Option<Destination>> {
    let Some(section) = document.get("default") else {
        return Ok(None);
    };
    let section = section
        .as_object()
        .context("default must be a JSON object")?;
    let string = |key: &str| {
        section
            .get(key)
            .map(|i| {
                i.as_str()
                    .with_context(|| format!("default.{key} must be a string"))
            })
            .transpose()
    };
    let mode = string("destination")?;
    let origin = string("remote")?;
    let organization = string("organization")?
        .map(Uuid::parse_str)
        .transpose()
        .context("invalid default.organization UUID")?;
    Ok(match (mode, origin, organization) {
        (None, None, None) => None,
        (Some("local"), None, None) => Some(Destination::Local),
        (Some("tailscale"), None, None) => Some(Destination::Tailscale),
        (Some("remote"), Some(raw), organization) => Some(Destination::remote(raw, organization)?),
        _ => anyhow::bail!("invalid or conflicting destination in default"),
    })
}

pub fn load() -> Result<Option<Destination>> {
    parse(&config::read_document(&config::config_path()?)?)
}

fn save(destination: Option<&Destination>) -> Result<()> {
    config::update(&config::config_path()?, |document| {
        parse(document)?;
        let section = document
            .entry("default")
            .or_insert_with(|| json!({}))
            .as_object_mut()
            .context("default must be a JSON object")?;
        for key in ["destination", "remote", "organization"] {
            section.remove(key);
        }
        if let Some(destination) = destination {
            section.insert("destination".into(), json!(destination.name()));
            if let Destination::Remote {
                origin,
                organization,
            } = destination
            {
                section.insert("remote".into(), json!(origin));
                if let Some(id) = organization {
                    section.insert("organization".into(), json!(id.to_string()));
                }
            }
        }
        if section.is_empty() {
            document.remove("default");
        }
        Ok(())
    })
}

impl Command {
    pub fn run(self, remote: Option<String>, local: bool) -> Result<()> {
        ensure!(
            (remote.is_none() && !local) || matches!(self, Self::Set { .. }),
            "--local and --remote only apply to default set"
        );
        let (destination, json_output) = match self {
            Self::Show { json } => (load()?, json),
            Self::Clear => {
                save(None)?;
                (None, false)
            }
            Self::Set {
                tailscale,
                organization,
            } => {
                let destination = match (local, tailscale, remote, organization) {
                    (true, false, None, None) => Destination::Local,
                    (false, true, None, None) => Destination::Tailscale,
                    (false, false, Some(raw), organization) => {
                        Destination::remote(&raw, organization)?
                    }
                    _ => anyhow::bail!(
                        "choose exactly one of --local, --tailscale or --remote URL [--organization UUID]"
                    ),
                };
                save(Some(&destination))?;
                (Some(destination), false)
            }
        };
        let mut output = json!({"destination":destination.as_ref().map(Destination::name)});
        let mut label = destination
            .as_ref()
            .map(Destination::name)
            .unwrap_or("none")
            .to_owned();
        if let Some(Destination::Remote {
            origin,
            organization,
        }) = destination
        {
            label.push_str(&format!(" {origin}"));
            output["remote"] = json!(origin);
            if let Some(id) = organization {
                output["organization"] = json!(id);
                label.push_str(&format!(" (organization {id})"));
            }
        }
        if json_output {
            println!("{output}")
        } else {
            println!("Default destination: {label}")
        }
        Ok(())
    }
}
