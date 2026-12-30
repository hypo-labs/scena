//! Public command discovery and opt-in machine output.
use clap::{Arg, ArgAction, ArgMatches, Command};
use serde_json::{Value, json};

const HELP: &str = "{before-help}{about}

{usage-heading} {usage}

Getting started
  start      Try a sample or choose a destination
  open       Open HTML or reopen a review
  publish    Publish HTML or update a hosted review

Artifacts
  inspect    Check external API origins and the revision of a file
  review     List or export hosted reviews
  canvas     Create, edit and share canvases
  delete     Delete selected reviews and canvases
  share      Share a local review privately or invite a guest

Feedback
  threads      Read, post and deliver review comments
  submissions  Collect and process form responses

Preferences
  default    Show, set or clear the saved destination
  auth       Sign in or manage a server credential
  shortcut   Install a desktop shortcut

Administration
  org         Manage hosted organizations and members
  automation  Issue or revoke review credentials
  hosted      Set up, diagnose or maintain a server

System
  serve      Run the local service or a hosted instance
  stop       Stop this profile's local service
  update     Update Scena and the installed skill

Options:
{options}

Run scena without arguments to open Home. Use scena <command> --help for details.
Use --agent where available for noninteractive JSON output.
";

pub fn commands(cmd: Command) -> Command {
    cmd.help_template(HELP)
        .mut_subcommands(|cmd| match cmd.get_name() {
            "start" | "open" | "inspect" | "publish" | "home" | "new" | "list" | "delete" => {
                machine(cmd)
            }
            "default" => cmd.mut_subcommand("show", machine),
            "review" => cmd.mut_subcommand("list", machine),
            "threads" => cmd
                .mut_subcommand("list", machine)
                .mut_subcommand("show", machine),
            "share" => cmd
                .override_usage("scena share [OPTIONS] <COMMAND>")
                .mut_args(|a| a.hide(true))
                .mut_subcommand("private", machine)
                .mut_subcommand("invite", |cmd| {
                    machine(cmd.mut_arg("review", |arg| arg.required(true)))
                }),
            "canvas" => cmd
                .help_template(
                    "{about}

{usage-heading} {usage}

Create and open   new, list, open, show
Edit              add, note, nest, move, connect, remove, cover, apply
Inspect           inspect, capture, watch
Collaborate       requests, reply, share, publish
Access            access, grant, revoke
Agent presence    join, focus, select, leave

Use scena canvas <command> --help for command options.

Options:
{options}{after-help}",
                )
                .mut_subcommands(|leaf| match leaf.get_name() {
                    "new" | "open" | "show" | "inspect" | "add" | "publish" | "list" | "share" => {
                        machine(leaf)
                    }
                    _ => leaf,
                }),
            "submissions" => cmd.mut_subcommands(machine),
            _ => cmd,
        })
}

// Keep this flag local. The dispatch adapter already uses --agent <name>.
fn machine(mut cmd: Command) -> Command {
    cmd = cmd.arg(
        Arg::new("agent_mode")
            .long("agent")
            .action(ArgAction::SetTrue)
            .help("Return JSON without prompts or browser launch"),
    );
    for name in ["json", "no_browser"] {
        if cmd.get_arguments().any(|a| a.get_id() == name) {
            cmd = cmd.mut_arg(name, |arg| {
                arg.default_value_if("agent_mode", "true", "true")
            });
        }
    }
    cmd
}

pub fn agent_mode(mut args: &ArgMatches) -> bool {
    while let Some((_, child)) = args.subcommand() {
        args = child;
    }
    args.try_get_one::<bool>("agent_mode").ok().flatten() == Some(&true)
}

pub fn review(result: &mut Value, destination: &str) {
    result["schema_version"] = json!(2);
    result["resource"] = json!("review");
    result["destination"] = json!(destination);
    if let Some(fields) = result.as_object_mut() {
        if let Some(id) = fields.remove("review_id") {
            fields.insert("id".into(), id);
        }
        fields.remove("launcher_url");
    }
}

pub fn report(error: &anyhow::Error) {
    let message = format!("{error:#}");
    use crate::destination::ChoiceRequired;
    let (code, hint) = match error.downcast_ref::<ChoiceRequired>() {
        Some(ChoiceRequired::Server) => (
            "REMOTE_REQUIRED",
            "Pass --remote URL or configure a default server.",
        ),
        Some(_) => (
            "DESTINATION_REQUIRED",
            "Specify the authorized destination explicitly.",
        ),
        None => (
            "COMMAND_FAILED",
            "Check the command arguments and destination.",
        ),
    };
    eprintln!(
        "{}",
        json!({"error":{"code":code,"message":message,"hint":hint}})
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Cli, Operation, ShareCommand};
    use clap::{CommandFactory, FromArgMatches};

    #[test]
    fn grouped_help_covers_every_visible_command() {
        let cmd = commands(crate::Cli::command());
        cmd.clone().debug_assert();
        for mut group in [cmd.clone(), cmd.find_subcommand("canvas").unwrap().clone()] {
            let help = group.render_help().to_string();
            let words = help
                .split(|ch: char| !ch.is_ascii_alphanumeric() && ch != '-')
                .collect::<Vec<_>>();
            for sub in group
                .get_subcommands()
                .filter(|sub| !sub.is_hide_set() && sub.get_name() != "help")
            {
                assert!(
                    words.contains(&sub.get_name()),
                    "{} missing from help",
                    sub.get_name()
                );
            }
        }
    }

    #[test]
    fn canvas_help_names_the_id_consistently() {
        let cmd = commands(Cli::command());
        let canvas = cmd.find_subcommand("canvas").unwrap();
        let requests = canvas.find_subcommand("requests").unwrap();
        for sub in canvas.get_subcommands().chain(requests.get_subcommands()) {
            if let Some(id) = sub.get_positionals().find(|arg| arg.get_id() == "board") {
                assert_eq!(id.to_string(), "<CANVAS_ID>", "{}", sub.get_name());
            }
        }
    }

    #[test]
    fn agent_mode_implies_no_browser_even_in_a_terminal() {
        for args in [
            &["scena", "open", "report.html", "--agent"][..],
            &["scena", "start", "--agent"],
            &["scena", "canvas", "new", "--agent"],
            &[
                "scena",
                "canvas",
                "open",
                "00000000-0000-0000-0000-000000000001",
                "--agent",
            ],
        ] {
            let matches = commands(crate::Cli::command())
                .try_get_matches_from(args)
                .unwrap();
            assert!(agent_mode(&matches));
            let mut leaf = &matches;
            while let Some((_, child)) = leaf.subcommand() {
                leaf = child;
            }
            assert!(leaf.get_flag("no_browser"));
            if args[1] != "canvas" {
                assert!(leaf.get_flag("json"));
            }
        }
    }

    #[test]
    fn private_shares_and_public_invites_stay_distinct() {
        let id = "00000000-0000-0000-0000-000000000001";
        let parse = |args: &[&str]| {
            let matches = commands(Cli::command()).try_get_matches_from(args)?;
            Cli::from_arg_matches(&matches).map(|cli| cli.command)
        };
        assert!(matches!(
            parse(&[
                "scena",
                "share",
                "private",
                id,
                "--tailscale",
                "--write",
                "--agent"
            ])
            .unwrap(),
            Some(Operation::Share {
                command: Some(ShareCommand::Private(_)),
                ..
            })
        ));
        assert!(matches!(
            parse(&[
                "scena", "share", "invite", id, "--tunnel", "--pin", "--agent"
            ])
            .unwrap(),
            Some(Operation::Share {
                command: Some(ShareCommand::Invite(_)),
                ..
            })
        ));
        assert!(parse(&["scena", "share", "invite", id]).is_err());
        assert!(parse(&["scena", "share", "private", id, "--tunnel"]).is_err());
        assert!(parse(&["scena", "share", "private", id, "--write", "--submit"]).is_err());
        assert!(
            parse(&[
                "scena",
                "share",
                "private",
                id,
                "--tailscale",
                "--ip",
                "10.0.0.2"
            ])
            .is_err()
        );
    }
}
