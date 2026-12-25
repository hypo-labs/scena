use super::{CA_FILE, Plan, output_parent, write_file};
use anyhow::{Context, Result, ensure};
use rustix::{
    fs::{Mode, OFlags, open},
    process::geteuid,
};
use sha2::{Digest, Sha256};
use std::{
    env,
    fs::File,
    io::Read,
    os::unix::fs::MetadataExt,
    path::Path,
    process::{Command, Stdio},
};

pub(super) fn project_name(output: &Path) -> Result<String> {
    let parent = output_parent(output)
        .canonicalize()
        .context("resolving deployment parent directory")?;
    let path = parent.join(
        output
            .file_name()
            .context("missing deployment directory name")?,
    );
    let digest = format!("{:x}", Sha256::digest(path.as_os_str().as_encoded_bytes()));
    Ok(format!("scena-{}", &digest[..32]))
}

pub(super) fn copy_secret(source: &Path, destination: &Path) -> Result<()> {
    let file = File::from(
        open(
            source,
            OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC,
            Mode::empty(),
        )
        .context("opening --secret-file as a regular file without following symlinks")?,
    );
    let metadata = file.metadata().context("checking --secret-file")?;
    ensure!(
        metadata.is_file() && metadata.uid() == geteuid().as_raw() && metadata.mode() & 0o077 == 0,
        "--secret-file must be a regular file owned by you with no group or other permissions"
    );
    let mut bytes = Vec::new();
    file.take(8195)
        .read_to_end(&mut bytes)
        .context("reading --secret-file")?;
    let content = std::str::from_utf8(&bytes)
        .ok()
        .context("--secret-file must contain UTF-8 text")?
        .trim_end_matches(['\r', '\n']);
    ensure!(
        bytes.len() <= 8194
            && content.len() <= 8192
            && !content.trim().is_empty()
            && !content.chars().any(char::is_control),
        "--secret-file must contain a single nonempty line of at most 8192 bytes"
    );
    write_file(destination, &bytes)
}

pub(super) fn copy_ca(source: &Path, destination: &Path) -> Result<()> {
    let file = File::from(
        open(
            source,
            OFlags::RDONLY | OFlags::NONBLOCK | OFlags::CLOEXEC,
            Mode::empty(),
        )
        .context("opening --ca-file")?,
    );
    ensure!(
        file.metadata()?.is_file(),
        "--ca-file must be a regular file"
    );
    let mut bytes = Vec::new();
    file.take(1_048_577)
        .read_to_end(&mut bytes)
        .context("reading --ca-file")?;
    ensure!(bytes.len() <= 1_048_576, "--ca-file is larger than 1 MiB");
    ensure!(
        !reqwest::Certificate::from_pem_bundle(&bytes)
            .context("invalid --ca-file PEM bundle")?
            .is_empty(),
        "--ca-file contains no certificates"
    );
    write_file(destination, &bytes)
}

pub(super) struct Docker {
    endpoint: String,
}

impl Docker {
    pub(super) fn preflight(project: &str) -> Result<Self> {
        let endpoint = docker_output(
            docker_command().args([
                "context",
                "inspect",
                "--format",
                "{{.Endpoints.docker.Host}}",
            ]),
            "reading active Docker endpoint",
        )?;
        let endpoint = endpoint.trim().to_owned();
        ensure!(
            endpoint.starts_with("unix:///") && !endpoint.chars().any(char::is_control),
            "--deploy requires a local Docker Unix socket for deployment file mounts"
        );
        let docker = Self { endpoint };
        docker_output(
            docker.command().args(["compose", "version"]),
            "checking Docker Compose availability",
        )?;
        let label = format!("label=com.docker.compose.project={project}");
        let prefix = format!("name=^{project}[_-]");
        for args in [
            ["container", "ls", "--all", "--quiet", "--filter", &label].as_slice(),
            ["container", "ls", "--all", "--quiet", "--filter", &prefix].as_slice(),
            ["network", "ls", "--quiet", "--filter", &label].as_slice(),
            ["network", "ls", "--quiet", "--filter", &prefix].as_slice(),
            ["volume", "ls", "--quiet", "--filter", &label].as_slice(),
            ["volume", "ls", "--quiet", "--filter", &prefix].as_slice(),
        ] {
            let entries = docker_output(
                docker.command().args(args),
                "checking for existing Docker Compose project resources",
            )?;
            ensure!(
                entries.trim().is_empty(),
                "Docker project {project} already has resources"
            );
        }
        Ok(docker)
    }

    pub(super) fn start(&self, plan: &Plan) -> Result<()> {
        let root = plan
            .output
            .canonicalize()
            .context("resolving saved deployment directory")?;
        let mut config = self.compose(&root, plan)?;
        config.args(["config", "--quiet"]);
        docker_output(&mut config, "validating Docker Compose configuration")?;

        if plan.mode == "authenticated" {
            self.prepare_permissions(&root, plan)?;
        }

        let mut compose = self.compose(&root, plan)?;
        compose.args(["up", "--wait", "--wait-timeout", "90", "--pull", "missing"]);
        docker_output(
            &mut compose,
            "starting Docker Compose and waiting for a healthy Scena server",
        )?;
        Ok(())
    }

    pub(super) fn bootstrap(&self, plan: &Plan) -> Result<String> {
        let mut cmd = self.compose(&plan.output.canonicalize()?, plan)?;
        let code = docker_output(
            cmd.args([
                "exec",
                "-T",
                "scena",
                "scena",
                "hosted",
                "bootstrap",
                "--data-dir",
                "/data",
            ]),
            "issuing the first administrator code",
        )?;
        ensure!(
            crate::store::hosted_auth::valid_token(code.trim()),
            "invalid bootstrap response"
        );
        Ok(code)
    }

    fn compose(&self, root: &Path, plan: &Plan) -> Result<Command> {
        let mut command = self.command();
        command
            .current_dir(root)
            .args([
                "compose",
                "--env-file",
                if plan.mode == "private" {
                    "/dev/null"
                } else {
                    ".env"
                },
                "--project-directory",
                ".",
                "--project-name",
            ])
            .arg(
                plan.project_name
                    .as_deref()
                    .context("missing deployment project name")?,
            )
            .args(["--file", "compose.yaml"]);
        if plan.proxy == "external" {
            command.args(["--file", "compose.external.yaml"]);
        } else if plan.proxy == "caddy" {
            command.args(["--profile", "proxy"]);
        }
        Ok(command)
    }

    fn prepare_permissions(&self, root: &Path, plan: &Plan) -> Result<()> {
        let auth = bind_mount(&root.join("auth.json"), "/setup-auth.json")?;
        let secrets = bind_mount(&root.join("secrets"), "/setup-secrets")?;
        let secret = Path::new(&plan.secret_file)
            .file_name()
            .context("missing generated secret name")?;
        let mut command = self.command();
        command
            .args([
                "run", "--rm", "--pull", "missing", "--network", "none",
                "--read-only", "--no-healthcheck", "--log-driver", "none", "--cap-drop", "ALL", "--cap-add",
                "CHOWN", "--cap-add", "FOWNER", "--cap-add", "DAC_OVERRIDE", "--security-opt", "no-new-privileges",
                "--user", "0:0", "--mount", &auth, "--mount", &secrets,
                "--entrypoint", "/bin/sh",
            ])
            .arg(&plan.image)
            .args([
                "-eu", "-c",
                "chmod 0400 /setup-auth.json \"$@\"; chmod 0700 /setup-secrets; chown -h 568:568 /setup-auth.json \"$@\" /setup-secrets",
                "scena-setup",
            ])
            .arg(Path::new("/setup-secrets").join(secret));
        if plan.files.contains(&CA_FILE) {
            command.arg("/setup-secrets/issuer-ca.pem");
        }
        docker_output(
            &mut command,
            "preparing private files for container UID 568",
        )?;
        Ok(())
    }

    fn command(&self) -> Command {
        let mut command = docker_command();
        command
            .env_remove("DOCKER_CONTEXT")
            .env_remove("DOCKER_HOST")
            .args(["--host", &self.endpoint]);
        command
    }
}

fn docker_command() -> Command {
    let mut command = Command::new("docker");
    command.stdin(Stdio::null());
    for (name, _) in env::vars_os() {
        let raw = name.as_encoded_bytes();
        if raw.starts_with(b"COMPOSE_") || raw.starts_with(b"SCENA_") {
            command.env_remove(name);
        }
    }
    command
}

fn docker_output(command: &mut Command, operation: &str) -> Result<String> {
    // Do not forward Docker or container output. A selected image can read the secret.
    let output = command
        .output()
        .with_context(|| format!("{operation}: unable to run Docker"))?;
    ensure!(
        output.status.success(),
        "{operation} failed ({})",
        output.status
    );
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn bind_mount(path: &Path, target: &str) -> Result<String> {
    let path = path
        .to_str()
        .context("deployment path must be valid UTF-8")?;
    ensure!(
        !path.chars().any(char::is_control),
        "deployment path contains control characters"
    );
    // Docker parses --mount as CSV, so quote the entire source field.
    Ok(format!(
        "type=bind,\"source={}\",target={target}",
        path.replace('"', "\"\"")
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        os::unix::fs::{PermissionsExt, symlink},
    };

    #[test]
    fn secret_copy_rejects_links_and_invalid_lines_before_creating_the_destination() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("input");
        let link = temp.path().join("link");
        let destination = temp.path().join("copied");
        fs::write(&source, "fixture").unwrap();
        fs::set_permissions(&source, fs::Permissions::from_mode(0o600)).unwrap();
        symlink(&source, &link).unwrap();
        assert!(copy_secret(&link, &destination).is_err());
        assert!(!destination.exists());

        for invalid in [
            b"   \r\n".to_vec(),
            b"first\nsecond".to_vec(),
            b"embedded\0control".to_vec(),
            vec![0xff],
            vec![b'x'; 8193],
        ] {
            fs::write(&source, invalid).unwrap();
            assert!(copy_secret(&source, &destination).is_err());
            assert!(!destination.exists());
        }

        let maximum = format!("{}\r\n", "é".repeat(4096));
        fs::write(&source, &maximum).unwrap();
        copy_secret(&source, &destination).unwrap();
        assert_eq!(fs::read_to_string(destination).unwrap(), maximum);
    }

    #[test]
    fn bind_mount_keeps_commas_and_quotes_in_the_source_path() {
        assert_eq!(
            bind_mount(
                Path::new(r#"/srv/team, "ops"/auth.json"#),
                "/setup-auth.json"
            )
            .unwrap(),
            r#"type=bind,"source=/srv/team, ""ops""/auth.json",target=/setup-auth.json"#
        );
        assert!(bind_mount(Path::new("/srv/team\nops"), "/setup-auth.json").is_err());
    }
}
