use crate::{board_cli, owner, terminal};
use anyhow::{Result, ensure};
use clap::Args;
use serde_json::{Value, json};
use std::{io::Write, path::Path};

#[derive(Args, Default)]
pub(crate) struct BrowserOptions {
    /// Use the local profile even when a remote or shared board is configured.
    #[arg(long)]
    local: bool,
    /// Print the private launcher link without opening the desktop browser.
    #[arg(long)]
    no_browser: bool,
    /// Print the launcher details as JSON.
    #[arg(long)]
    json: bool,
}

impl BrowserOptions {
    pub(crate) fn require_local(&self, remote: Option<&str>) -> Result<()> {
        ensure!(
            remote.is_none(),
            "this command opens the local profile; omit --remote"
        );
        let remote_configured = std::env::var_os("SCENA_REMOTE")
            .is_some_and(|value| !value.to_string_lossy().trim().is_empty());
        ensure!(
            self.local || (!remote_configured && std::env::var_os("SCENA_BOARD_LINK").is_none()),
            "a remote or shared board is configured; use --local to open the local profile"
        );
        Ok(())
    }

    fn finish(&self, launcher: &Path, output: &Value, label: &str) -> Result<()> {
        if self.json {
            println!("{output}");
        } else {
            println!(
                "{label}\n{}",
                output["launcher_url"].as_str().unwrap_or_default()
            );
        }
        std::io::stdout().flush()?;
        if !self.no_browser && std::env::var_os("SCENA_NO_BROWSER").is_none() {
            board_cli::open_browser(launcher.as_os_str());
        }
        Ok(())
    }
}

pub(crate) async fn open(profile: &Path, options: BrowserOptions) -> Result<()> {
    let owner = owner::start(profile).await?;
    let launcher = owner.publish_home_handoff(profile)?;
    let link = url::Url::from_file_path(&launcher)
        .map_err(|_| anyhow::anyhow!("invalid home launcher path"))?;
    let output = json!({
        "schema_version": 1,
        "home_url": format!("{}/", owner.origin()),
        "launcher_url": link.as_str(),
        "browser_url": link.as_str(),
    });
    options.finish(&launcher, &output, "Scena Home")
}

pub(crate) async fn new_canvas(
    profile: &Path,
    name: Option<&str>,
    options: BrowserOptions,
) -> Result<()> {
    let (mut output, launcher) = board_cli::create_local_canvas(profile, name).await?;
    output["schema_version"] = json!(1);
    let title = output["title"].as_str().unwrap_or("Untitled canvas");
    let label = format!("Canvas {}", terminal::visible(title));
    options.finish(&launcher, &output, &label)
}
