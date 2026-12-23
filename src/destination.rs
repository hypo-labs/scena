//! Saved destinations apply only to new reviews created with `scena start`.
use crate::{config, tailnet};
use anyhow::{Context, Result, ensure};
use clap::Subcommand;
use serde_json::json;
use toml_edit::{DocumentMut, Item, Table, value};
use uuid::Uuid;

#[derive(Subcommand)]
pub enum Command {
    /// Print the saved destination, ignoring environment overrides.
    Show {
        #[arg(long)]
        json: bool,
    },
    /// Save --local, --tailscale or --remote URL. This never shares a review.
    Set {
        #[arg(long)]
        local: bool,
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

fn parse(document: &DocumentMut) -> Result<Option<Destination>> {
    let Some(section) = document.get("start") else {
        return Ok(None);
    };
    let section = section
        .as_table_like()
        .context("start must be a TOML table")?;
    let string = |key: &str| {
        section
            .get(key)
            .map(|i| {
                i.as_str()
                    .with_context(|| format!("start.{key} must be a string"))
            })
            .transpose()
    };
    let mode = string("destination")?;
    let origin = string("remote")?;
    let organization = string("organization")?
        .map(Uuid::parse_str)
        .transpose()
        .context("invalid start.organization UUID")?;
    Ok(match (mode, origin, organization) {
        (None, None, None) => None,
        (Some("local"), None, None) => Some(Destination::Local),
        (Some("tailscale"), None, None) => Some(Destination::Tailscale),
        (Some("remote"), Some(raw), organization) => Some(Destination::remote(raw, organization)?),
        _ => anyhow::bail!("invalid or conflicting destination in [start]"),
    })
}

pub fn load() -> Result<Option<Destination>> {
    parse(&config::read_document(&config::config_path()?)?)
}

fn save(destination: Option<&Destination>) -> Result<()> {
    config::update(&config::config_path()?, |document| {
        parse(document)?;
        if !document.contains_key("start") {
            document["start"] = Item::Table(Table::new());
        }
        let section = document["start"]
            .as_table_like_mut()
            .context("start must be a TOML table")?;
        for key in ["destination", "remote", "organization"] {
            section.remove(key);
        }
        if let Some(destination) = destination {
            section.insert("destination", value(destination.name()));
            if let Destination::Remote {
                origin,
                organization,
            } = destination
            {
                section.insert("remote", value(origin));
                if let Some(id) = organization {
                    section.insert("organization", value(id.to_string()));
                }
            }
        }
        if section.is_empty() {
            document.remove("start");
        }
        Ok(())
    })
}

impl Command {
    pub fn run(self, remote: Option<String>) -> Result<()> {
        ensure!(
            remote.is_none() || matches!(self, Self::Set { .. }),
            "--remote only applies to default set"
        );
        let (destination, json_output) = match self {
            Self::Show { json } => (load()?, json),
            Self::Clear => {
                save(None)?;
                (None, false)
            }
            Self::Set {
                local,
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
