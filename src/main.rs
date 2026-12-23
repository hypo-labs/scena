mod board_cli;
mod browser_link;
mod cli;
mod config;
mod connect;
mod desktop;
mod destination;
mod dispatch;
mod first_review;
mod home_cli;
mod hosted_cli;
mod hosted_doctor;
mod hosted_operations;
mod hosted_setup;
mod hosted_storage;
mod notification_config;
mod owner;
mod portable;
mod quick_tunnel;
mod remote;
mod service;
mod sources;
mod start;
mod store;
mod submission_cli;
mod tailnet;
mod terminal;
mod update;

use anyhow::{Context, Result};
use clap::{CommandFactory, FromArgMatches, Parser, Subcommand};
use hosted_storage::HostedStorage;
use serde_json::json;
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::{
    io::Write,
    path::{Path, PathBuf},
    process::{Command, ExitCode, Stdio},
};
use store::hosted_auth::HostedMode;
use terminal::Terminal;
use uuid::Uuid;

#[derive(Parser)]
#[command(version, about = "Open and review portable HTML")]
struct Cli {
    /// Remote hosted Scena URL.
    #[arg(long, global = true, conflicts_with = "local")]
    remote: Option<String>,
    /// Use this computer's local profile.
    #[arg(long, global = true)]
    local: bool,
    #[command(subcommand)]
    command: Option<Operation>,
}

#[derive(Subcommand)]
enum Operation {
    /// Open the Home screen for your local profile (the default command).
    #[command(hide = true)]
    Home(home_cli::BrowserOptions),
    /// Create and open an empty local canvas.
    #[command(hide = true)]
    New {
        name: Option<String>,
        #[command(flatten)]
        options: home_cli::BrowserOptions,
    },
    /// Add Scena to the desktop application menu for this user.
    Shortcut,
    /// Start a first review locally, on a private network, or on a hosted instance.
    Start(start::Start),
    /// Manage the default destination across profiles.
    #[command(subcommand)]
    Default(destination::Command),
    /// Open an artifact or reopen an existing review.
    Open {
        #[arg(required_unless_present = "review", conflicts_with = "review")]
        file_or_folder: Option<PathBuf>,
        #[arg(long)]
        review: Option<Uuid>,
        /// Organization for a new authenticated hosted review.
        #[arg(long, conflicts_with = "review")]
        organization: Option<Uuid>,
        /// Print the private launcher link without launching the desktop browser.
        #[arg(long)]
        no_browser: bool,
        /// Approve an exact declared HTTPS origin for this revision. Repeat as needed.
        #[arg(long)]
        allow_connect: Vec<String>,
        /// Require the SHA-256 revision digest returned by inspect --json.
        #[arg(long, value_name = "DIGEST")]
        expect_revision: Option<String>,
        /// Revoke external API access for this review.
        #[arg(long, conflicts_with = "allow_connect")]
        deny_connect: bool,
        /// Print the review details as JSON.
        #[arg(long)]
        json: bool,
    },
    /// Inspect declared external API origins without opening a review.
    #[command(name = "inspect", alias = "connect")]
    Connect {
        file_or_folder: PathBuf,
        /// Print requested origins and revision as JSON.
        #[arg(long)]
        json: bool,
    },
    /// Create and edit canvases.
    #[command(
        name = "canvas",
        alias = "board",
        after_help = "For a shared Tailnet canvas, set SCENA_BOARD_LINK to its private URL and use the canvas ID from that URL."
    )]
    Board {
        #[command(subcommand)]
        command: board_cli::BoardCommand,
    },
    /// Receive structured form submissions from a local or hosted review.
    Submissions(submission_cli::Options),
    /// Read, post, and deliver review comments.
    Threads {
        #[command(subcommand)]
        command: ThreadCommand,
    },
    #[command(hide = true)]
    Tailnet(PrivateShare),
    /// Share a local review on a private network or invite a guest through a tunnel.
    #[command(
        subcommand_precedence_over_arg = true,
        args_conflicts_with_subcommands = true
    )]
    Share {
        #[command(subcommand)]
        command: Option<ShareCommand>,
        #[command(flatten)]
        legacy: InviteArgs,
    },
    /// Manage hosted organizations and membership.
    Org {
        #[command(subcommand)]
        command: hosted_operations::OrganizationCommand,
    },
    /// Issue and revoke review-scoped automation credentials.
    Automation {
        #[command(subcommand)]
        command: hosted_operations::AutomationCommand,
    },
    /// Publish a portable HTML artifact to a hosted Scena instance.
    Publish {
        file_or_folder: PathBuf,
        /// Publish a new revision to an existing review ID.
        #[arg(long)]
        review: Option<Uuid>,
        /// Organization for a new authenticated review.
        #[arg(long, conflicts_with = "review")]
        organization: Option<Uuid>,
        /// Override the artifact title shown in the catalog.
        #[arg(long)]
        title: Option<String>,
        /// Approve an exact declared HTTPS origin for this revision. Repeat as needed.
        #[arg(long)]
        allow_connect: Vec<String>,
        /// Require the SHA-256 revision digest returned by inspect --json.
        #[arg(long, value_name = "DIGEST")]
        expect_revision: Option<String>,
        /// Print the publish result as JSON.
        #[arg(long)]
        json: bool,
    },
    /// List or export reviews from a hosted instance.
    #[command(subcommand)]
    Review(ReviewCommand),
    #[command(hide = true)]
    /// List reviews on a hosted Scena instance.
    List {
        /// Print the review list as JSON.
        #[arg(long)]
        json: bool,
    },
    /// Download the current portable HTML of a hosted review.
    #[command(hide = true)]
    Export {
        review: Uuid,
        /// Write HTML to this file instead of stdout.
        #[arg(short, long)]
        output: Option<PathBuf>,
    },
    /// Run the local review service or a hosted instance.
    #[command(
        after_help = "For hosted PostgreSQL, set SCENA_DATABASE_URL or SCENA_DATABASE_URL_FILE."
    )]
    Serve {
        /// Listen address for hosted mode (for example 0.0.0.0:8787).
        #[arg(long)]
        listen: Option<String>,
        /// Dedicated SQLite storage directory for hosted mode (or set SCENA_DATA_DIR).
        #[arg(long)]
        data_dir: Option<PathBuf>,
        /// Public base URL for the hosted review app (or set SCENA_PUBLIC_URL, for example https://scena.example.com).
        #[arg(long)]
        public_url: Option<String>,
        /// Separate origin serving sandboxed HTML previews (or set SCENA_PREVIEW_ORIGIN, for example https://scena-preview.example.com).
        #[arg(long)]
        preview_origin: Option<String>,
        /// Require OIDC identities and protected hosted storage.
        #[arg(long)]
        authenticated: bool,
        /// Initialize new authenticated storage before serving.
        #[arg(long, requires = "authenticated")]
        init_if_empty: bool,
        /// JSON file with hosted OIDC provider settings (or set SCENA_AUTH_CONFIG).
        #[arg(long, requires = "authenticated")]
        auth_config: Option<PathBuf>,
    },
    /// Sign in or manage this profile's credential for one hosted instance.
    Auth {
        #[command(subcommand)]
        command: AuthCommand,
    },
    /// Set up, diagnose, and maintain a hosted instance.
    Hosted {
        #[command(subcommand)]
        command: HostedCommand,
    },
    /// Stop the local review service for the current profile.
    Stop,
    /// Update the CLI and existing Scena skill. Restart the current profile if running.
    Update,
}

#[derive(Subcommand)]
enum AuthCommand {
    /// Sign in to the instance through the browser.
    Login {
        /// Print the URL and wait for sign-in without launching the browser.
        #[arg(long)]
        no_browser: bool,
    },
    /// Check the saved credential against the instance.
    Status,
    /// Revoke the saved credential and remove it from this profile.
    Logout,
}

#[derive(Subcommand)]
enum HostedCommand {
    /// Manage review submission capabilities from the trusted-private server.
    Submissions {
        #[command(subcommand)]
        command: submission_cli::PrivateGrant,
    },
    /// List active private IPv4 addresses on this machine without opening a listener.
    Interfaces {
        /// Output address suggestions as JSON.
        #[arg(long)]
        json: bool,
    },
    /// Publish a built-in sample to a signed-in team instance.
    FirstReview(first_review::FirstReview),
    /// Set up private HTTP or authenticated HTTPS hosting. Run without flags for the wizard.
    Setup(hosted_setup::Setup),
    /// Check hosted storage, snapshots, or private HTTP and authenticated HTTPS routing.
    Doctor(hosted_doctor::Doctor),
    /// Initialize authenticated storage.
    Init {
        /// SQLite storage directory (or set SCENA_DATA_DIR).
        #[arg(long)]
        data_dir: Option<PathBuf>,
    },
    /// Back up and migrate a trusted hosted volume.
    Migrate {
        #[arg(long)]
        data_dir: PathBuf,
        #[arg(long)]
        organization: String,
        #[arg(long)]
        backup: PathBuf,
    },
    /// Check external files offline against their stored sizes and SHA-256 digests.
    VerifyArtifacts {
        /// SQLite storage directory (or set SCENA_DATA_DIR).
        #[arg(long)]
        data_dir: Option<PathBuf>,
        /// Adopt a restored artifact location only after every object verifies.
        #[arg(long)]
        adopt_location: bool,
    },
    /// Create a SQLite snapshot at a new path.
    Backup {
        #[arg(long)]
        data_dir: PathBuf,
        #[arg(long)]
        backup: PathBuf,
    },
    /// Restore into an empty directory and revoke any restored authenticated credentials.
    Restore {
        #[arg(long)]
        data_dir: PathBuf,
        #[arg(long)]
        backup: PathBuf,
    },
    /// Issue a short-lived bootstrap code for the first administrator.
    Bootstrap {
        /// SQLite storage directory (or set SCENA_DATA_DIR).
        #[arg(long)]
        data_dir: Option<PathBuf>,
    },
    /// Revoke a browser or CLI credential by ID.
    Revoke {
        /// SQLite storage directory (or set SCENA_DATA_DIR).
        #[arg(long)]
        data_dir: Option<PathBuf>,
        #[arg(long)]
        credential: Uuid,
    },
}

#[derive(Subcommand)]
enum ReviewCommand {
    /// List reviews on a hosted Scena instance.
    List {
        /// Print the review list as JSON.
        #[arg(long)]
        json: bool,
    },
    /// Download the current portable HTML of a hosted review.
    Export {
        review: Uuid,
        /// Write HTML to this file instead of stdout.
        #[arg(short, long)]
        output: Option<PathBuf>,
    },
}

#[derive(clap::Args)]
struct PrivateShare {
    /// Use the Tailscale interface (the default).
    #[arg(long, conflicts_with = "ip")]
    tailscale: bool,

    review: Uuid,
    /// Use a trusted LAN or VPN address instead of detecting Tailscale.
    #[arg(long)]
    ip: Option<std::net::Ipv4Addr>,
    /// Generate a private link that lets the author comment and reply.
    #[arg(long)]
    write: bool,
    /// Generate an expiring link that lets a reviewer send form responses.
    #[arg(long, conflicts_with = "write")]
    submit: bool,
    /// Allow submission credentials and values over unencrypted LAN HTTP.
    #[arg(long, requires = "submit")]
    allow_insecure_submissions: bool,
}

#[derive(clap::Args)]
struct InviteArgs {
    #[arg(requires = "tunnel")]
    review: Option<Uuid>,
    /// Start or reuse the review's Quick Tunnel.
    #[arg(long, requires = "review")]
    tunnel: bool,
    /// Attribute this guest's posts to this label.
    #[arg(long, requires = "review")]
    name: Option<String>,
    /// Require a separately shared six-digit PIN.
    #[arg(long, requires = "review")]
    pin: bool,
    /// Invite lifetime (for example 7d, 24h, 30m, or 60s).
    #[arg(long, requires = "review", value_parser = share_ttl)]
    ttl: Option<i64>,
}

#[derive(Subcommand)]
enum ShareCommand {
    /// Share over Tailscale or a trusted LAN or VPN.
    Private(PrivateShare),
    /// Invite a guest through a public Cloudflare Quick Tunnel.
    Invite(InviteArgs),
    /// List invite metadata and the current tunnel URL.
    List { review: Option<Uuid> },
    /// Revoke one invite and its sessions.
    Revoke { invite: Uuid },
    /// Stop this review's Quick Tunnel.
    Stop { review: Uuid },
}

fn share_ttl(value: &str) -> std::result::Result<i64, String> {
    let invalid = || "use a positive lifetime up to 365d, with suffix s, m, h, or d".to_owned();
    let (index, _) = value.char_indices().next_back().ok_or_else(invalid)?;
    let (amount, suffix) = value.split_at(index);
    let scale = match suffix {
        "s" => 1,
        "m" => 60,
        "h" => 3600,
        "d" => 86400,
        _ => return Err(invalid()),
    };
    amount
        .parse::<i64>()
        .ok()
        .and_then(|amount| amount.checked_mul(scale))
        .filter(|seconds| (1..=365 * 86400).contains(seconds))
        .ok_or_else(invalid)
}

#[derive(Subcommand)]
enum ThreadCommand {
    /// List all comments and replies in a review, including resolved threads.
    List {
        review: Uuid,
        /// Print compact JSON for scripts and agents.
        #[arg(long)]
        json: bool,
    },
    /// Show the current conversation and evidence for a thread.
    Show {
        reference: String,
        #[arg(long)]
        json: bool,
    },
    /// Wait for one comment sent to an agent and print its thread reference as JSON.
    Watch {
        review: Uuid,
        /// Keep waiting for the next comment after each acknowledgement.
        #[arg(long)]
        follow: bool,
    },
    /// Process comments automatically using a local agent.
    Dispatch(dispatch::Dispatch),
    /// Acknowledge a comment sent to an agent.
    Ack { reference: String },
    /// Post an agent comment on an authored anchor.
    Comment {
        review: Uuid,
        #[arg(long)]
        anchor: String,
        #[arg(long)]
        body: String,
        /// Reuse this UUID when retrying the same comment.
        #[arg(long)]
        attempt: Option<Uuid>,
    },
    /// Post an agent reply in an existing conversation.
    Reply {
        reference: String,
        #[arg(long)]
        body: String,
        /// Reuse this UUID when retrying the same reply.
        #[arg(long)]
        attempt: Option<Uuid>,
    },
}

fn thread_reference(reference: &str) -> Result<(Uuid, Uuid)> {
    let (review, thread) = reference
        .split_once('/')
        .context("expected <review>/<thread>")?;
    let review = Uuid::parse_str(review).context("invalid review ID")?;
    let thread = Uuid::parse_str(thread).context("invalid thread ID")?;
    Ok((review, thread))
}

fn require_remote(
    remote_arg: Option<String>,
    local: bool,
    profile: &Path,
) -> Result<remote::Remote> {
    destination::require_remote(remote_arg, local, true)?.connect(profile)
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    let terminal = Terminal::stdout();
    let mut parser = cli::commands(Cli::command()).styles(terminal::help_styles());
    if terminal.interactive() {
        parser = parser.before_help(terminal.help_banner());
    }
    if terminal.interactive() && !terminal.color() {
        parser = parser.color(clap::ColorChoice::Never);
    }
    let mut matches = parser.get_matches();
    let agent = cli::agent_mode(&matches);
    let cli = Cli::from_arg_matches_mut(&mut matches).unwrap_or_else(|error| error.exit());
    if let Err(error) = run(cli, terminal, agent).await {
        if agent {
            cli::report(&error);
        } else {
            Terminal::stderr().report_error(&error);
        }
        ExitCode::FAILURE
    } else {
        ExitCode::SUCCESS
    }
}

async fn run(cli: Cli, terminal: Terminal, agent: bool) -> Result<()> {
    let remote_arg = cli.remote;
    let mut local = cli.local;
    anyhow::ensure!(
        !local || remote_arg.is_none(),
        "--remote conflicts with --local"
    );
    let command = match cli.command.unwrap_or(Operation::Home(Default::default())) {
        Operation::Review(ReviewCommand::List { json }) => Operation::List { json },
        Operation::Review(ReviewCommand::Export { review, output }) => {
            Operation::Export { review, output }
        }
        Operation::Share {
            command: Some(ShareCommand::Private(args)),
            ..
        } => Operation::Tailnet(args),
        Operation::Share {
            command: Some(ShareCommand::Invite(args)),
            ..
        } => Operation::Share {
            command: None,
            legacy: args,
        },
        other => other,
    };
    if let Operation::Default(args) = command {
        return args.run(remote_arg, local);
    }
    if let Operation::Serve {
        listen,
        data_dir,
        public_url,
        preview_origin,
        authenticated,
        init_if_empty,
        auth_config,
    } = command
    {
        let listen = listen.or_else(|| {
            std::env::var("SCENA_LISTEN")
                .ok()
                .filter(|v| !v.trim().is_empty())
        });
        let auth_config = auth_config.or_else(|| {
            std::env::var_os("SCENA_AUTH_CONFIG")
                .filter(|value| !value.is_empty())
                .map(PathBuf::from)
        });
        anyhow::ensure!(
            authenticated || auth_config.is_none(),
            "use --authenticated with SCENA_AUTH_CONFIG"
        );
        anyhow::ensure!(
            listen.is_some() || !authenticated,
            "authenticated mode requires --listen or SCENA_LISTEN"
        );
        if let Some(listen) = listen {
            let storage = HostedStorage::from_env(data_dir)?;
            let public_url = public_url
                .or_else(|| {
                    std::env::var("SCENA_PUBLIC_URL")
                        .ok()
                        .filter(|v| !v.trim().is_empty())
                })
                .context("hosted mode requires --public-url or SCENA_PUBLIC_URL")?;
            let preview_origin = preview_origin
                .or_else(|| {
                    std::env::var("SCENA_PREVIEW_ORIGIN")
                        .ok()
                        .filter(|v| !v.trim().is_empty())
                })
                .context("hosted mode requires --preview-origin or SCENA_PREVIEW_ORIGIN")?;
            if authenticated {
                let config = auth_config
                    .context("authenticated mode requires --auth-config or SCENA_AUTH_CONFIG")?;
                let (store, _volume_lock) =
                    storage.open_authenticated_for_serve(init_if_empty).await?;
                service::hosted_auth::serve_authenticated(
                    &listen,
                    store,
                    &public_url,
                    &preview_origin,
                    &config,
                )
                .await?;
            } else {
                let (store, _volume_lock) = storage
                    .open(
                        HostedMode::Private,
                        store::backend::Open::Serve {
                            init_if_empty: true,
                        },
                    )
                    .await?;
                service::serve_hosted(&listen, store, &public_url, &preview_origin).await?;
            }
            return Ok(());
        }
        anyhow::ensure!(
            !hosted_storage::postgres_configured(),
            "hosted PostgreSQL requires --listen or SCENA_LISTEN"
        );
        let profile = owner::profile()?;
        let detached = std::env::var_os("SCENA_DETACH").is_some();
        if detached {
            rustix::process::setsid()?;
        }
        service::serve(&profile, detached).await?;
        return Ok(());
    }
    if let Operation::Hosted { command } = command {
        use store::hosted_auth;
        match command {
            HostedCommand::Submissions { command } => {
                anyhow::ensure!(
                    remote_arg.is_none(),
                    "run hosted submissions on the server without --remote"
                );
                command.run().await?;
            }
            HostedCommand::FirstReview(args) => {
                args.run(require_remote(remote_arg, local, &owner::profile()?)?)
                    .await?;
            }
            HostedCommand::Interfaces { json } => hosted_setup::private::list_interfaces(json)?,
            HostedCommand::Setup(args) => hosted_setup::run(args)?,
            HostedCommand::Doctor(args) => hosted_doctor::run(args).await?,
            HostedCommand::Init { data_dir } => {
                let storage = HostedStorage::from_env(data_dir)?;
                println!("{}", storage.init_authenticated().await?);
            }
            HostedCommand::Migrate {
                data_dir,
                organization,
                backup,
            } => {
                hosted_storage::require_sqlite()?;
                hosted_auth::migrate(&data_dir, &organization, &backup).await?;
                println!(
                    "Authenticated volume ready. Backup saved to {}",
                    backup.display()
                );
            }
            HostedCommand::VerifyArtifacts {
                data_dir,
                adopt_location,
            } => {
                let count = HostedStorage::from_env(data_dir)?
                    .verify_artifacts(adopt_location)
                    .await?;
                println!("Verified {count} external artifact objects.");
            }
            HostedCommand::Backup { data_dir, backup } => {
                hosted_storage::require_sqlite()?;
                hosted_auth::backup(&data_dir, &backup).await?;
                println!("Backup saved to {}", backup.display());
                eprintln!(
                    "SQLite snapshots exclude external artifact files. Back up the configured file store separately."
                );
            }
            HostedCommand::Restore { data_dir, backup } => {
                hosted_storage::require_sqlite()?;
                hosted_auth::restore(&data_dir, &backup).await?;
                println!("Hosted volume restored.");
            }
            HostedCommand::Bootstrap { data_dir } => {
                let storage = HostedStorage::from_env(data_dir)?;
                let (store, _volume_lock) = storage
                    .open(HostedMode::Authenticated, store::backend::Open::Existing)
                    .await?;
                println!("{}", store.issue_bootstrap().await?);
            }
            HostedCommand::Revoke {
                data_dir,
                credential,
            } => {
                let storage = HostedStorage::from_env(data_dir)?;
                let (store, _volume_lock) = storage
                    .open(HostedMode::Authenticated, store::backend::Open::Existing)
                    .await?;
                anyhow::ensure!(
                    store.revoke_credential(&credential.to_string()).await?,
                    "credential is missing or already revoked"
                );
                println!("Credential revoked.");
            }
        }
        return Ok(());
    }
    if let Operation::Connect {
        file_or_folder,
        json,
    } = command
    {
        let doc = portable::load(&portable::registration_path(&file_or_folder)?)?;
        if json {
            println!(
                "{}",
                json!({"schema_version":1,"revision":connect::revision(&doc.html),
                "connect_requested":doc.connect_origins})
            );
        } else if doc.connect_origins.is_empty() {
            println!("No external API origins declared.");
        } else {
            connect::hint(&doc.connect_origins, &[]);
        }
        return Ok(());
    }

    if matches!(command, Operation::Shortcut) {
        return desktop::install();
    }
    if let Operation::Home(options) | Operation::New { options, .. } = &command {
        options.require_local(remote_arg.as_deref(), local)?;
    }

    let profile = owner::profile()?;
    let mut share = None;
    let (command, remote_arg) = if let Operation::Start(args) = command {
        let Some(next) = args.prepare(remote_arg, local, &profile).await? else {
            return Ok(());
        };
        share = next.share;
        local = next.remote.is_none();
        (next.command, next.remote)
    } else {
        (command, remote_arg)
    };
    let mut open_published = false;
    let (command, remote_arg) = match command {
        Operation::Open {
            file_or_folder: Some(file_or_folder),
            review: None,
            organization,
            no_browser,
            allow_connect,
            expect_revision,
            deny_connect,
            json,
        } => {
            if let Some(target) = destination::remote(
                remote_arg,
                local,
                (!json).then_some("Where do you want to open this review?"),
            )? {
                anyhow::ensure!(
                    !deny_connect,
                    "publish a new revision to change hosted connection permissions"
                );
                let organization = organization.or(target.organization);
                target.confirm_upload(!json, organization)?;
                open_published = !no_browser;
                (
                    Operation::Publish {
                        file_or_folder,
                        review: None,
                        organization,
                        title: None,
                        allow_connect,
                        expect_revision,
                        json,
                    },
                    Some(target.origin),
                )
            } else {
                anyhow::ensure!(
                    organization.is_none(),
                    "--organization requires a remote instance"
                );
                (
                    Operation::Open {
                        file_or_folder: Some(file_or_folder),
                        review: None,
                        organization,
                        no_browser,
                        allow_connect,
                        expect_revision,
                        deny_connect,
                        json,
                    },
                    None,
                )
            }
        }
        command => (command, remote_arg),
    };
    match command {
        Operation::Review(_)
        | Operation::Start(_)
        | Operation::Default(_)
        | Operation::Serve { .. }
        | Operation::Hosted { .. }
        | Operation::Connect { .. }
        | Operation::Shortcut => unreachable!(),
        Operation::Home(options) => home_cli::open(&profile, options).await?,
        Operation::New { name, options } => {
            home_cli::new_canvas(&profile, name.as_deref(), options).await?
        }
        Operation::Auth { command } => {
            let remote = require_remote(remote_arg, local, &profile)?;
            let auth = hosted_cli::AuthRemote::new(remote.base_url())?;
            match command {
                AuthCommand::Login { no_browser } => auth.login(&profile, no_browser).await?,
                AuthCommand::Status => auth.status(&profile).await?,
                AuthCommand::Logout => auth.logout(&profile).await?,
            }
        }
        Operation::Board { command } => {
            command.run(&profile, remote_arg, local, agent).await?;
        }
        Operation::Org { command } => {
            command
                .run(&require_remote(remote_arg, local, &profile)?)
                .await?;
        }
        Operation::Automation { command } => {
            command
                .run(&require_remote(remote_arg, local, &profile)?)
                .await?;
        }
        Operation::Publish {
            file_or_folder,
            review,
            organization,
            title,
            allow_connect,
            expect_revision,
            json,
        } => {
            let target = destination::require_remote(remote_arg, local, !json)?;
            let organization = if review.is_none() {
                organization.or(target.organization)
            } else {
                organization
            };
            let remote = target.connect(&profile)?;
            let path = portable::registration_path(&file_or_folder)?;
            let doc = portable::load(&path)?;
            connect::check_revision(expect_revision.as_deref(), &connect::revision(&doc.html))?;
            let allowed = connect::approved(&doc.connect_origins, &allow_connect)?;
            let mut published = remote
                .publish_with_connect(&doc.html, title.as_deref(), review, organization, &allowed)
                .await?;
            connect::check_revision(
                expect_revision.as_deref(),
                published["revision"].as_str().unwrap_or_default(),
            )?;
            if !doc.connect_origins.is_empty() {
                // A server must acknowledge the exact requested permission.
                if !allowed.is_empty() {
                    anyhow::ensure!(
                        published["connect_allowed"] == json!(allowed),
                        "server did not acknowledge external API access; upgrade the server"
                    );
                }
                published["connect_requested"] = json!(doc.connect_origins);
                published["connect_allowed"] = json!(allowed);
                if !json {
                    connect::hint(&doc.connect_origins, &allowed);
                }
            }
            published["browser_url"] = published["review_url"].clone();
            published["browser_access"] = browser_link::hosted();
            if open_published && std::env::var_os("SCENA_NO_BROWSER").is_none() {
                let id: Uuid = serde_json::from_value(published["review_id"].clone())?;
                let url = format!("{}/reviews/{id}", remote.base_url());
                board_cli::open_browser(url.as_ref());
            }
            if json {
                if agent {
                    cli::review(&mut published, "remote");
                }
                println!("{published}");
            } else {
                let id = published["review_id"].as_str().unwrap_or("");
                let url = published["review_url"].as_str().unwrap_or("");
                let doc_title = published["title"].as_str().unwrap_or("");
                let version = published["version"].as_i64().unwrap_or(1);
                if terminal.interactive() {
                    println!(
                        "{}",
                        terminal.card(
                            "Published review",
                            &[
                                ("Title", &doc_title),
                                ("Review ID", &id),
                                ("Version", &version),
                                ("Review URL", &url),
                                ("Browser access", &"Depends on server and browser account"),
                            ]
                        )
                    );
                } else {
                    println!("Review {id}\nTitle {doc_title}\nVersion {version}\nReview URL {url}");
                    eprintln!("Browser access depends on the server and browser account.");
                }
            }
        }
        Operation::List { json } => {
            let remote =
                destination::require_remote(remote_arg, local, !json)?.connect(&profile)?;
            let reviews = remote.list().await?;
            if agent {
                println!("{}", json!({"schema_version":2,"reviews":reviews}));
            } else if json {
                println!("{}", serde_json::to_string_pretty(&reviews)?);
            } else if terminal.interactive() {
                println!("{}", terminal.heading("Hosted reviews"));
                if reviews.is_empty() {
                    println!("{}", terminal.detail("No reviews published."));
                }
                for item in reviews {
                    println!("{}", terminal.stage(&item.title));
                    println!("{}", terminal.field("Review ID", &item.review));
                    println!("{}", terminal.field("Version", item.version));
                    println!(
                        "{}",
                        terminal.field(
                            "Threads",
                            format_args!("{}/{} open", item.open_threads, item.total_threads)
                        )
                    );
                    println!(
                        "{}",
                        terminal.field(
                            "Review URL",
                            format_args!("{}/reviews/{}", remote.base_url(), item.review)
                        )
                    );
                }
                println!("{}", terminal.close());
            } else if reviews.is_empty() {
                println!("No reviews published.");
            } else {
                for item in reviews {
                    println!(
                        "{}  v{}  {}/{} open  {}  {}/reviews/{}",
                        item.review,
                        item.version,
                        item.open_threads,
                        item.total_threads,
                        item.title,
                        remote.base_url(),
                        item.review
                    );
                }
            }
        }
        Operation::Export { review, output } => {
            let remote = require_remote(remote_arg, local, &profile)?;
            let html = remote.export(review).await?;
            if let Some(path) = output {
                std::fs::write(&path, html.as_bytes())?;
                if terminal.interactive() {
                    println!(
                        "{}",
                        terminal.card("Review exported", &[("File", &path.display())])
                    );
                }
            } else {
                std::io::stdout().write_all(html.as_bytes())?;
            }
        }
        Operation::Submissions(mut options) => {
            options.json |= agent;
            options.run(&profile, remote_arg, local).await?
        }
        Operation::Threads { command } => {
            let remote = destination::remote(remote_arg, local, None)?
                .map(|target| target.connect(&profile))
                .transpose()?;
            let result = match command {
                ThreadCommand::List { review, json } => {
                    let snapshot = if let Some(remote) = &remote {
                        remote.review_snapshot(review).await?
                    } else {
                        owner::start(&profile)
                            .await?
                            .review_snapshot(review)
                            .await?
                    };
                    let snapshot: store::Review = serde_json::from_str(&snapshot)?;
                    let result = json!({
                        "schema_version": 1,
                        "review": snapshot.review,
                        "revision": snapshot.revision,
                        "threads": snapshot.threads,
                    });
                    if json {
                        result.to_string()
                    } else {
                        serde_json::to_string_pretty(&result)?
                    }
                }
                ThreadCommand::Show { reference, json: _ } => {
                    let (review, thread) = thread_reference(&reference)?;
                    if let Some(remote) = &remote {
                        remote.thread_show(review, thread).await?
                    } else {
                        owner::start(&profile)
                            .await?
                            .operation(&format!("threads/{review}/{thread}"), b"")
                            .await?
                    }
                }
                ThreadCommand::Watch { review, follow } => {
                    anyhow::ensure!(
                        remote.is_none(),
                        "remote agent watch is not supported yet; use local mode"
                    );
                    let owner = owner::start(&profile).await?;
                    let watch = format!("reviews/{review}/threads/watch");
                    let mut operation = watch.clone();
                    loop {
                        let result = owner.operation(&operation, b"").await?;
                        if result.is_empty() {
                            continue;
                        }
                        if !follow {
                            break result;
                        }
                        #[derive(serde::Deserialize)]
                        struct Delivery {
                            thread: String,
                        }
                        let delivery: Delivery = serde_json::from_str(&result)?;
                        let (_, thread) = thread_reference(&delivery.thread)?;
                        let next = format!("{watch}?waiting_for_ack={thread}");
                        anyhow::ensure!(
                            next != operation,
                            "owner does not support --follow; run scena stop and retry"
                        );
                        writeln!(std::io::stdout(), "{result}")?;
                        std::io::stdout().flush()?;
                        operation = next;
                    }
                }
                ThreadCommand::Dispatch(dispatch) => {
                    anyhow::ensure!(
                        remote.is_none(),
                        "remote agent dispatch is not supported yet; use local mode"
                    );
                    return dispatch.run(&profile).await;
                }
                ThreadCommand::Ack { reference } => {
                    anyhow::ensure!(
                        remote.is_none(),
                        "remote agent ack is not supported yet; use local mode"
                    );
                    let (review, thread) = thread_reference(&reference)?;
                    owner::start(&profile)
                        .await?
                        .operation(&format!("threads/{review}/{thread}/ack"), b"")
                        .await?;
                    return Ok(());
                }
                ThreadCommand::Comment {
                    review,
                    anchor,
                    body,
                    attempt,
                } => {
                    let attempt = attempt.unwrap_or_else(Uuid::new_v4).to_string();
                    if let Some(remote) = &remote {
                        remote
                            .thread_comment(review, &attempt, &anchor, &body)
                            .await?
                    } else {
                        owner::start(&profile)
                            .await?
                            .operation_json(
                                &format!("reviews/{review}/threads"),
                                json!({"attempt":attempt, "anchor":anchor, "body":body}),
                            )
                            .await?
                    }
                }
                ThreadCommand::Reply {
                    reference,
                    body,
                    attempt,
                } => {
                    let (review, thread) = thread_reference(&reference)?;
                    let attempt = attempt.unwrap_or_else(Uuid::new_v4).to_string();
                    if let Some(remote) = &remote {
                        remote.thread_reply(review, thread, &attempt, &body).await?
                    } else {
                        owner::start(&profile)
                            .await?
                            .operation_json(
                                &format!("threads/{review}/{thread}/replies"),
                                json!({"attempt":attempt, "body":body}),
                            )
                            .await?
                    }
                }
            };
            println!("{result}");
        }
        Operation::Stop => {
            owner::stop(&profile).await?;
            if terminal.interactive() {
                println!("{}", terminal.notice("Local review service stopped"));
            }
        }
        Operation::Update => update::run(&profile).await?,
        Operation::Share {
            command,
            legacy:
                InviteArgs {
                    review,
                    tunnel,
                    name,
                    pin,
                    ttl,
                },
        } => {
            anyhow::ensure!(
                remote_arg.is_none(),
                "share requires a local review; omit --remote"
            );
            anyhow::ensure!(
                command.is_some() || (tunnel && review.is_some()),
                "expected scena share invite <review> --tunnel"
            );
            let owner = owner::start(&profile).await?;
            match command {
                Some(ShareCommand::Private(_) | ShareCommand::Invite(_)) => unreachable!(),
                Some(ShareCommand::List { review }) => {
                    let query = review
                        .map(|review| format!("?review={review}"))
                        .unwrap_or_default();
                    println!("{}", owner.operation(&format!("shares{query}"), b"").await?);
                }
                Some(ShareCommand::Revoke { invite }) => {
                    owner
                        .operation(&format!("shares/{invite}/revoke"), b"")
                        .await?;
                    if terminal.interactive() {
                        println!("{}", terminal.notice("Invite revoked"));
                    }
                }
                Some(ShareCommand::Stop { review }) => {
                    owner
                        .operation(&format!("shares/{review}/stop"), b"")
                        .await?;
                    if terminal.interactive() {
                        println!("{}", terminal.notice("Quick Tunnel stopped"));
                    }
                }
                None => {
                    let review = review
                        .filter(|_| tunnel)
                        .context("expected scena share invite <review> --tunnel")?;
                    let warning =
                        "Cloudflare Quick Tunnels are for testing and have no uptime guarantee.";
                    let stderr = Terminal::stderr();
                    if agent {
                        eprintln!("{}", json!({"warning":warning}));
                    } else if stderr.interactive() {
                        eprintln!("{}", stderr.heading("Open a Quick Tunnel"));
                        eprintln!("{}", stderr.warning(warning));
                    } else {
                        eprintln!("{warning}");
                    }
                    let origin = owner.start_tunnel(review).await?;
                    quick_tunnel::wait_for_shell(&origin, review).await?;
                    let result = owner
                        .operation_json(
                            &format!("share/{review}"),
                            json!({"origin": origin, "name": name.unwrap_or_else(|| "Guest".into()), "pin": pin,
                            "ttl":ttl.unwrap_or(7 * 86400)}),
                        )
                        .await?;
                    if terminal.interactive() && !agent {
                        let invite: serde_json::Value = serde_json::from_str(&result)?;
                        println!("{}", terminal.heading("Guest invite"));
                        println!(
                            "{}",
                            terminal.field("Invite URL", invite["url"].as_str().unwrap_or(""))
                        );
                        println!(
                            "{}",
                            terminal.field("Invite ID", invite["id"].as_str().unwrap_or(""))
                        );
                        if let Some(pin) = invite["pin"].as_str() {
                            println!("{}", terminal.field("PIN", pin));
                        }
                        println!("{}", terminal.close());
                    } else {
                        println!("{result}");
                    }
                }
            }
        }
        Operation::Tailnet(PrivateShare {
            tailscale: _,
            review,
            write,
            ip,
            submit,
            allow_insecure_submissions,
        }) => {
            anyhow::ensure!(
                remote_arg.is_none(),
                "share private requires a local review; omit --remote"
            );
            let node = tailnet::resolve(ip).await?;
            share_private(
                &profile,
                review,
                node,
                if submit {
                    PrivateAccess::Submitter(allow_insecure_submissions)
                } else if write {
                    PrivateAccess::Author
                } else {
                    PrivateAccess::Viewer
                },
                ShareOutput::new(agent, false, terminal),
                None,
            )
            .await?;
        }
        Operation::Open {
            file_or_folder,
            review,
            organization: _,
            no_browser,
            allow_connect,
            expect_revision,
            deny_connect,
            json,
        } => {
            if let Some(id) = review
                && let Some(target) = destination::remote(remote_arg, local, None)?
            {
                anyhow::ensure!(
                    allow_connect.is_empty() && !deny_connect,
                    "publish a new revision to change hosted connection permissions"
                );
                let remote = target.connect(&profile)?;
                let snapshot: store::Review =
                    serde_json::from_str(&remote.review_snapshot(id).await?)?;
                connect::check_revision(expect_revision.as_deref(), &snapshot.revision)?;
                let url = format!("{}/reviews/{id}", remote.base_url());
                if json {
                    let mut result = json!({"schema_version":1, "review_id":id, "review_url":url,
                        "browser_url":url, "browser_access":browser_link::hosted(), "revision":snapshot.revision});
                    if agent {
                        cli::review(&mut result, "remote");
                    }
                    println!("{result}");
                } else {
                    println!("Review {id}\nReview URL {url}");
                }
                if !no_browser && std::env::var_os("SCENA_NO_BROWSER").is_none() {
                    board_cli::open_browser(url.as_ref());
                }
                return Ok(());
            }
            let owner = owner::start(&profile).await?;
            let body = if let Some(id) = review {
                owner.operation(&format!("reviews/{id}"), b"").await?
            } else {
                let path = std::path::absolute(file_or_folder.context("missing source path")?)?;
                owner
                    .operation("register", path.as_os_str().as_bytes())
                    .await?
            };
            #[derive(serde::Deserialize)]
            struct Registration {
                review: String,
                launcher: Vec<u8>,
                source: String,
                #[serde(default)]
                revision: String,
                #[serde(default)]
                connect_requested: Vec<String>,
                #[serde(default)]
                connect_allowed: Vec<String>,
                transfer_read_only: Option<bool>,
            }
            let mut review: Registration = serde_json::from_str(&body)?;
            let id = Uuid::parse_str(&review.review)?;
            connect::check_revision(expect_revision.as_deref(), &review.revision)?;
            if !allow_connect.is_empty() || deny_connect {
                let allowed = connect::approved(&review.connect_requested, &allow_connect)?;
                let response = owner
                    .operation_json(
                        &format!("reviews/{id}/connect"),
                        json!({"revision":review.revision,"origins":allowed}),
                    )
                    .await?;
                let result: serde_json::Value = serde_json::from_str(&response)?;
                anyhow::ensure!(
                    result["connect_allowed"] == json!(allowed),
                    "could not confirm external API access"
                );
                review.connect_allowed = allowed;
            }
            if !json {
                connect::hint(&review.connect_requested, &review.connect_allowed);
            }
            if let Some((node, write)) = share {
                let connection = (agent || !review.connect_requested.is_empty()).then(|| {
                    json!({
                        "connect_requested":review.connect_requested,
                        "connect_allowed":review.connect_allowed,
                        "revision":review.revision,
                    })
                });
                return share_private(
                    &profile,
                    id,
                    node,
                    if write {
                        PrivateAccess::Author
                    } else {
                        PrivateAccess::Viewer
                    },
                    ShareOutput::new(agent, json, terminal),
                    connection,
                )
                .await;
            }
            let handoff = PathBuf::from(std::ffi::OsString::from_vec(review.launcher));
            let browser_url = url::Url::from_file_path(&handoff)
                .map_err(|_| anyhow::anyhow!("invalid browser handoff path"))?;
            let review_url = format!("{}/reviews/{id}", owner.origin());
            let read_only =
                review_transfer_read_only(&owner, id, review.transfer_read_only).await?;
            if json {
                let mut result = json!({
                    "schema_version": 1,
                    "review_id": id,
                    "review_url": review_url,
                    "launcher_url": browser_url.as_str(),
                    "browser_url": browser_url.as_str(),
                    "browser_access": browser_link::review("author", !read_only, !read_only, !read_only),
                    "review_url_access": browser_link::review("viewer", false, false, !read_only),
                    "source_path": review.source,
                });
                if agent || !review.connect_requested.is_empty() {
                    result["connect_requested"] = json!(review.connect_requested);
                    result["connect_allowed"] = json!(review.connect_allowed);
                    result["revision"] = json!(review.revision);
                }
                if agent {
                    cli::review(&mut result, "local");
                }
                println!("{result}");
            } else if terminal.interactive() {
                println!(
                    "{}",
                    terminal.card(
                        "Local review",
                        &[
                            ("Source", &review.source),
                            ("Review ID", &id),
                            ("Launcher", &browser_url),
                            (
                                "Launcher access",
                                &if read_only {
                                    "Author (read-only due to transfer)"
                                } else {
                                    "Author (comment and submit)"
                                }
                            ),
                            ("Review URL", &review_url),
                            (
                                "Review URL access",
                                &if read_only {
                                    "Read-only due to transfer"
                                } else {
                                    "Read and resolve threads"
                                }
                            ),
                        ]
                    )
                );
            } else {
                let display = terminal::visible(&review.source);
                println!("Review {id}\n{browser_url}\nSource {display}");
                println!("Review URL {review_url}");
                if read_only {
                    eprintln!(
                        "The private author launcher and Review URL are read-only due to transfer."
                    );
                } else {
                    eprintln!(
                        "Open the private launcher above for author access. The Review URL can read and resolve threads."
                    );
                }
            }
            std::io::stdout().flush()?;
            if !no_browser && std::env::var_os("SCENA_NO_BROWSER").is_none() {
                let opener = if cfg!(target_os = "macos") {
                    "open"
                } else {
                    "xdg-open"
                };
                let result = Command::new(opener)
                    .arg(&handoff)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn();
                if let Err(error) = result {
                    let stderr = Terminal::stderr();
                    if stderr.interactive() {
                        eprintln!("{}", stderr.heading("Browser launch failed"));
                        eprintln!("{}", stderr.detail(&error.to_string()));
                        eprintln!("{}", stderr.close());
                    } else {
                        eprintln!("Browser launch failed: {error}");
                    }
                }
            }
        }
    }
    Ok(())
}

async fn review_transfer_read_only(
    owner: &owner::Owner,
    review: Uuid,
    reported: Option<bool>,
) -> Result<bool> {
    if let Some(read_only) = reported {
        return Ok(read_only);
    }
    // An already running owner may predate the registration and sharing field.
    #[derive(serde::Deserialize)]
    struct TransferState {
        #[serde(default)]
        transfer_read_only: bool,
    }
    let snapshot: TransferState = serde_json::from_str(&owner.review_snapshot(review).await?)?;
    Ok(snapshot.transfer_read_only)
}

enum PrivateAccess {
    Viewer,
    Author,
    Submitter(bool),
}

enum ShareOutput {
    Human(Terminal),
    Json,
    Agent,
}

impl ShareOutput {
    fn new(agent: bool, json: bool, terminal: Terminal) -> Self {
        if agent {
            Self::Agent
        } else if json || !terminal.interactive() {
            Self::Json
        } else {
            Self::Human(terminal)
        }
    }
}

async fn share_private(
    profile: &Path,
    review: Uuid,
    node: tailnet::Node,
    access: PrivateAccess,
    output: ShareOutput,
    connection: Option<serde_json::Value>,
) -> Result<()> {
    let write = matches!(access, PrivateAccess::Author);
    let submit = match access {
        PrivateAccess::Submitter(allow_insecure) => Some(allow_insecure),
        _ => None,
    };
    let owner = owner::start(profile).await?;
    let links = owner
        .operation_json(
            &format!(
                "tailnet/{review}?write={write}&submit={}&allow_insecure_submissions={}",
                submit.is_some(),
                submit.unwrap_or(false)
            ),
            serde_json::to_value(node)?,
        )
        .await?;
    let mut response: serde_json::Value = serde_json::from_str(&links)?;
    let ip = response["ip_url"]
        .as_str()
        .and_then(|url| url::Url::parse(url).ok())
        .context("owner did not return a valid IP URL; run scena stop and retry")?;
    let expected_author = owner.review_authority(&review.to_string());
    let fragment = ip.fragment();
    anyhow::ensure!(
        if write {
            fragment == Some(expected_author.as_str())
        } else if submit.is_some() {
            response["grant_id"].is_string()
                && fragment.is_some_and(|value| {
                    value.strip_prefix("submit=").is_some_and(|token| {
                        token.len() == 64 && token.bytes().all(|b| b.is_ascii_hexdigit())
                    })
                })
        } else {
            fragment.is_none()
        },
        "owner did not issue the requested link access; run scena stop and retry"
    );
    if let Some(dns) = response["dns_url"].as_str() {
        anyhow::ensure!(
            url::Url::parse(dns)
                .ok()
                .is_some_and(|dns| dns.fragment() == fragment
                    && dns.path() == ip.path()
                    && dns.port() == ip.port()),
            "private network URLs disagree; run scena stop and retry"
        );
    }
    let reported = response
        .as_object_mut()
        .and_then(|fields| fields.remove("transfer_read_only"))
        .map(serde_json::from_value)
        .transpose()?;
    let read_only = review_transfer_read_only(&owner, review, reported).await?;
    let access = if submit.is_some() {
        browser_link::review("submitter", false, !read_only, false)
    } else if write {
        browser_link::review("author", !read_only, false, !read_only)
    } else {
        browser_link::review("viewer", false, false, false)
    };
    response["browser_url"] = if response["dns_url"].is_string() {
        response["dns_url"].clone()
    } else {
        response["ip_url"].clone()
    };
    response["browser_access"] = access;
    if let ShareOutput::Human(terminal) = output {
        println!(
            "{}",
            terminal.heading(if submit.is_some() {
                "Private network submission link"
            } else if write {
                "Private network author link"
            } else {
                "Private network read-only link"
            })
        );
        println!(
            "{}",
            terminal.field(
                "Browser URL",
                response["browser_url"].as_str().unwrap_or("")
            )
        );
        if read_only {
            println!("{}", terminal.detail("Read-only due to transfer"));
        }
        println!(
            "{}",
            terminal.field("IP URL", response["ip_url"].as_str().unwrap_or(""))
        );
        if let Some(dns) = response["dns_url"].as_str() {
            println!("{}", terminal.field("DNS URL", dns));
        }
        if let Some(grant) = response["grant_id"].as_str() {
            println!("{}", terminal.field("Grant ID", grant));
            println!(
                "{}",
                terminal.field("Expires at (UTC Unix time)", &response["expires_at"])
            );
        }
        println!("{}", terminal.close());
    } else {
        let mut result = response;
        result["review_id"] = json!(review);
        if let Some(connection) = connection {
            result
                .as_object_mut()
                .unwrap()
                .extend(connection.as_object().unwrap().clone());
        }
        if matches!(output, ShareOutput::Agent) {
            cli::review(&mut result, "local");
        }
        println!("{result}");
    }

    Ok(())
}
