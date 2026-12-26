use anyhow::{Context, Result, bail, ensure};
use clap::Args;
use rustix::fs::{CWD, RenameFlags, renameat_with};
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    fs::{DirBuilder, OpenOptions, Permissions},
    io::{self, IsTerminal, Write},
    net::IpAddr,
    os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
};
use url::Url;

mod deployment;
pub(crate) mod private;
mod recipes;
pub(crate) mod wizard;

const CA_FILE: &str = "secrets/issuer-ca.pem";

const COMPOSE: &str = include_str!("../deploy/authenticated/compose.yaml");
const EXTERNAL_COMPOSE: &str = include_str!("../deploy/authenticated/compose.external.yaml");
const CADDYFILE: &str = include_str!("../deploy/authenticated/Caddyfile");
const GITIGNORE: &str = "/.env\n/auth.json\n/secrets/\n";
const IMAGE: &str = concat!("ghcr.io/hypo-labs/scena:v", env!("CARGO_PKG_VERSION"));
const GOOGLE_ISSUER: &str = "https://accounts.google.com";

#[derive(Args, Clone, Default)]
pub struct Setup {
    /// Never open the wizard. Supply all required settings as flags.
    #[arg(long)]
    headless: bool,
    /// Serve HTTP without login on one private IPv4 address (Compose only).
    #[arg(long)]
    private_ip: Option<std::net::Ipv4Addr>,
    /// Anyone who can connect gets full access. Required with --private-ip.
    #[arg(long)]
    accept_full_access: bool,
    /// Private HTTP app port [default: 8787].
    #[arg(long)]
    app_port: Option<u16>,
    /// Private HTTP preview port [default: 8788].
    #[arg(long)]
    preview_port: Option<u16>,
    #[command(flatten)]
    recipe: recipes::Options,
    /// App DNS hostname.
    #[arg(long, value_name = "HOSTNAME")]
    app: Option<String>,
    /// Separate preview DNS hostname.
    #[arg(long, value_name = "HOSTNAME")]
    preview: Option<String>,
    /// HTTPS issuer URL from the provider's discovery document.
    #[arg(long, value_name = "URL")]
    issuer: Option<String>,
    /// OIDC client ID.
    #[arg(long, value_name = "ID")]
    client_id: Option<String>,
    /// New directory for the deployment bundle.
    #[arg(long, value_name = "DIRECTORY")]
    output: Option<PathBuf>,
    /// Plan the bundle without writing files.
    #[arg(long)]
    dry_run: bool,
    /// Print the deployment plan as JSON. Requires all inputs as flags.
    #[arg(long)]
    json: bool,
    /// Use an existing proxy on the host instead of the bundled Caddy service.
    #[arg(long, conflicts_with = "bind_ip")]
    external_proxy: bool,
    /// Generate files and start a new Docker Compose deployment.
    #[arg(long)]
    deploy: bool,
    /// Private, operator-owned file containing the OIDC client secret.
    #[arg(long, value_name = "FILE")]
    secret_file: Option<PathBuf>,
    /// PEM CA bundle for the OIDC issuer.
    #[arg(long, value_name = "PEM")]
    ca_file: Option<PathBuf>,
    /// Scena image reference, including a local tag or registry digest.
    #[arg(long, value_name = "REF")]
    image: Option<String>,
    /// IP address for the bundled Caddy listener [default: 127.0.0.1].
    #[arg(long, value_name = "IP")]
    bind_ip: Option<IpAddr>,
}

#[derive(Serialize)]
struct Plan {
    #[serde(skip)]
    private_ports: Option<(std::net::Ipv4Addr, u16, u16)>,
    mode: &'static str,
    target: &'static str,
    output: PathBuf,
    app_url: String,
    preview_origin: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    callback_url: String,
    proxy: &'static str,
    image: String,
    bind_ip: Option<IpAddr>,
    project_name: Option<String>,
    files: Vec<&'static str>,
    #[serde(skip_serializing_if = "String::is_empty")]
    secret_file: String,
    next_steps: Vec<String>,
    dry_run: bool,
    deploy: bool,
    status: &'static str,
}

struct Bundle {
    plan: Plan,
    files: Files,
}

enum Files {
    Private(String),
    Authenticated(AuthFiles),
}

struct AuthFiles {
    recipe: recipes::Recipe,
    env: String,
    auth: Value,
    secret_source: Option<PathBuf>,
    ca_source: Option<PathBuf>,
}

pub fn run(args: Setup) -> Result<()> {
    let json_output = args.json;
    let complete = args.output.is_some()
        && if args.private_ip.is_some() {
            args.accept_full_access
        } else {
            args.app.is_some()
                && args.preview.is_some()
                && args.issuer.is_some()
                && args.client_id.is_some()
                && match args.recipe.target.unwrap_or_default() {
                    recipes::Target::Compose => true,
                    recipes::Target::Fly => {
                        args.recipe.fly_app.is_some() && args.recipe.region.is_some()
                    }
                    recipes::Target::Portainer => args.recipe.proxy_network.is_some(),
                }
                && (!args.deploy || args.dry_run || args.secret_file.is_some())
        };
    let bundle = if !complete
        && !args.headless
        && !args.json
        && io::stdin().is_terminal()
        && io::stderr().is_terminal()
    {
        let Some(bundle) = wizard::run(args)? else {
            return Ok(());
        };
        bundle
    } else {
        Bundle::prepare(args)?
    };
    execute(bundle, json_output).map(|_| ())
}

pub(crate) fn guided() -> Result<Option<String>> {
    let Some(bundle) = wizard::run(Setup::default())? else {
        return Ok(None);
    };
    let url = bundle.plan.deploy.then(|| bundle.plan.app_url.clone());
    let docker = execute(bundle, false)?;
    if let Some((docker, plan)) = docker
        && plan.mode == "authenticated"
    {
        let sign_in = format!(
            "Open {}/auth/bootstrap to set up the first administrator. Keep this terminal private.",
            plan.app_url
        );
        if wizard::choose(
            "Set up the first administrator",
            &[
                ("Show a one-time code", &sign_in),
                (
                    "Finish later",
                    "Use the saved deployment instructions to resume after DNS and TLS are ready.",
                ),
            ],
        )? != Some(0)
        {
            return Ok(None);
        }
        let code = docker.bootstrap(&plan)?;
        let instruction = format!(
            "Enter the code at {}/auth/bootstrap, sign in, and return here.\n\n{}",
            plan.app_url,
            code.trim()
        );
        if wizard::choose("One-time code", &[("I finished bootstrap", &instruction)])?.is_none() {
            return Ok(None);
        }
    }
    Ok(url)
}

fn execute(mut bundle: Bundle, json_output: bool) -> Result<Option<(deployment::Docker, Plan)>> {
    let mut deployed = None;
    if bundle.plan.deploy && !bundle.plan.dry_run {
        private::check_bindings(&bundle.plan)?;
    }
    if !bundle.plan.dry_run {
        let deploy = bundle
            .plan
            .project_name
            .as_deref()
            .filter(|_| bundle.plan.deploy)
            .map(deployment::Docker::preflight)
            .transpose()?;
        bundle.write()?;
        if let Some(docker) = deploy {
            docker.start(&bundle.plan).with_context(|| {
                format!(
                    "deployment bundle saved in {}; run docker compose ps there to check startup",
                    bundle.plan.output.display()
                )
            })?;
            bundle.plan.status = "healthy";
            deployed = Some(docker);
        } else {
            bundle.plan.status = "generated";
        }
    }
    let plan = bundle.plan;
    if json_output {
        println!("{}", serde_json::to_string_pretty(&plan)?);
    } else {
        let action = match (plan.dry_run, plan.deploy) {
            (true, true) => "Would create and deploy",
            (true, false) => "Would create",
            (false, true) => "Created and deployed",
            (false, false) => "Created",
        };
        println!("{action} deployment bundle in {}", plan.output.display());
        println!("App URL       {}", plan.app_url);
        println!("Preview URL   {}", plan.preview_origin);
        if !plan.callback_url.is_empty() {
            println!("Callback URL  {}", plan.callback_url);
        }
        println!("Proxy         {}", plan.proxy);
        println!("Image         {}", plan.image);
        if let Some(bind_ip) = plan.bind_ip {
            println!("Bind IP       {bind_ip}");
        }
        if plan.status == "healthy" {
            println!("Health        Scena container healthy");
        }
        if let Some(project) = &plan.project_name {
            println!("Project       {project}");
        }
        println!("Files         {}", plan.files.join(", "));
        println!("\nNext steps");
        for step in &plan.next_steps {
            println!("  {step}");
        }
    }
    Ok(deployed.map(|docker| (docker, plan)))
}

impl Bundle {
    fn prepare(args: Setup) -> Result<Self> {
        if let Some(ip) = args.private_ip {
            return private::prepare(args, ip);
        }
        ensure!(
            args.app_port.is_none() && args.preview_port.is_none() && !args.accept_full_access,
            "--app-port, --preview-port and --accept-full-access require --private-ip"
        );
        let recipe = args.recipe.resolve()?;
        let compose = matches!(recipe, recipes::Recipe::Compose);
        ensure!(
            compose || (!args.deploy && !args.external_proxy && args.bind_ip.is_none()),
            "--deploy, --external-proxy and --bind-ip require the Compose target"
        );
        let app = hostname(&input(args.app, "app")?, "app")?;
        let preview = hostname(&input(args.preview, "preview")?, "preview")?;
        ensure!(app != preview, "app and preview hostnames must differ");
        let issuer = input(args.issuer, "issuer")?;
        let google = google_provider(&issuer)?;
        let (provider, secret_name) = if google {
            ("google", "google-client-secret")
        } else {
            ("local", "oidc-client-secret")
        };
        let app_url = format!("https://{app}");
        let callback_url = format!("{app_url}/auth/callback/{provider}");
        let client_id = input(args.client_id, "client-id")?;
        ensure!(
            !client_id.trim().is_empty()
                && client_id.len() <= 512
                && !client_id.chars().any(char::is_control),
            "client ID must contain 1 to 512 bytes without control characters"
        );
        let output = args
            .output
            .context("provide --output when running without prompts")?;
        check_destination(&output)?;
        ensure!(
            args.deploy || args.secret_file.is_none(),
            "--secret-file requires --deploy"
        );
        ensure!(
            !args.deploy || args.dry_run || args.secret_file.is_some(),
            "--deploy requires --secret-file"
        );
        let bind_ip = (!args.external_proxy).then(|| {
            args.bind_ip
                .unwrap_or(IpAddr::V4(std::net::Ipv4Addr::LOCALHOST))
        });
        let image = args.image.unwrap_or_else(|| IMAGE.to_owned());
        validate_image(&image)?;
        let project_name = args
            .deploy
            .then(|| deployment::project_name(&output))
            .transpose()?;

        let secret_file = format!("secrets/{secret_name}");
        let mut config = json!({
            "id": provider,
            "client_id": client_id,
            "client_secret_file": format!("/secrets/{secret_name}"),
        });
        if google {
            config["preset"] = json!("google");
        } else {
            config["issuer"] = json!(issuer);
            config["label"] = json!("your organization");
        }

        let mut files = vec![
            "compose.yaml",
            "Caddyfile",
            ".env",
            "auth.json",
            ".gitignore",
            "secrets/",
        ];
        let mut auth = json!({ "providers": [config] });
        if args.ca_file.is_some() {
            auth["ca_file"] = json!(format!("/{CA_FILE}"));
            files.push(CA_FILE);
        }
        if args.deploy {
            files.push(if google {
                "secrets/google-client-secret"
            } else {
                "secrets/oidc-client-secret"
            });
        }
        let env_bind_ip = match bind_ip {
            Some(IpAddr::V6(ip)) => format!("[{ip}]"),
            Some(IpAddr::V4(ip)) => ip.to_string(),
            None => "127.0.0.1".to_owned(),
        };
        let mut env = format!(
            "SCENA_IMAGE={image}\nSCENA_APP_HOST={app}\nSCENA_PREVIEW_HOST={preview}\nSCENA_BIND_IP={env_bind_ip}\n"
        );
        if let Some(project) = &project_name {
            env.push_str(&format!("COMPOSE_PROJECT_NAME={project}\n"));
        }
        let (proxy, proxy_step) = if args.external_proxy {
            files.push("compose.external.yaml");
            env.push_str("COMPOSE_PROFILES=\nCOMPOSE_FILE=compose.yaml:compose.external.yaml\n");
            (
                "external",
                "Route both HTTPS hostnames to http://127.0.0.1:8787 and preserve the incoming Host header.",
            )
        } else {
            env.push_str("COMPOSE_PROFILES=proxy\n");
            (
                "caddy",
                "Point both hostnames at Caddy. Ensure SCENA_BIND_IP in .env is reachable by clients. Run docker compose up -d after any change to .env.",
            )
        };
        let mut next_steps = vec![
            "Register the exact callback URL with your OIDC provider.".to_owned(),
            proxy_step.to_owned(),
            "Run the Docker Compose commands from the output directory.".to_owned(),
        ];
        if !args.deploy {
            let ca_target = if args.ca_file.is_some() {
                " secrets/issuer-ca.pem"
            } else {
                ""
            };
            next_steps.extend([
                format!("From the output directory, write the client secret to {secret_file} with a private editor or secret manager."),
                format!("sudo chmod 0700 secrets && sudo chmod 0400 auth.json {secret_file}{ca_target} && sudo chown 568:568 auth.json secrets {secret_file}{ca_target}"),
                "docker compose config --quiet".to_owned(),
                "docker compose up -d --pull missing".to_owned(),
            ]);
        }
        next_steps.extend([
            format!(
                "scena hosted doctor --public-url {app_url} --preview-origin https://{preview}"
            ),
            "docker compose exec scena scena hosted doctor --data-dir /data".to_owned(),
            format!("Sign in at {app_url} with the administrator account."),
            "docker compose exec scena scena hosted bootstrap --data-dir /data".to_owned(),
            format!("Enter the one-time credential at {app_url}/auth/bootstrap, then sign in."),
            format!("scena default set --remote {app_url}"),
            format!("After bootstrap, run scena start --remote {app_url} to sign in and publish a sample."),
            "For headless publication after scena auth login, run scena hosted first-review --create-organization Product."
                .to_owned(),
        ]);
        let mut plan = Plan {
            mode: "authenticated",
            private_ports: None,
            target: "compose",
            output,
            app_url,
            preview_origin: format!("https://{preview}"),
            callback_url,
            proxy,
            image,
            bind_ip,
            project_name,
            files,
            secret_file,
            next_steps,
            dry_run: args.dry_run,
            deploy: args.deploy,
            status: "planned",
        };
        recipe.configure(&mut plan, &mut auth);
        Ok(Self {
            plan,
            files: Files::Authenticated(AuthFiles {
                recipe,
                env,
                auth,
                secret_source: args.secret_file,
                ca_source: args.ca_file,
            }),
        })
    }

    fn write(&self) -> Result<()> {
        let destination = &self.plan.output;
        let staging = tempfile::Builder::new()
            .prefix(".scena-hosted-")
            .permissions(Permissions::from_mode(0o700))
            .tempdir_in(output_parent(destination))
            .context("staging deployment bundle")?;
        let root = staging.path();
        match &self.files {
            Files::Private(compose) => write_file(&root.join("compose.yaml"), compose.as_bytes())?,
            Files::Authenticated(files) => files.write(root, &self.plan)?,
        }
        renameat_with(CWD, root, CWD, destination, RenameFlags::NOREPLACE)
            .context("publishing deployment bundle to a new directory")?;
        let _ = staging.keep();
        Ok(())
    }
}

impl AuthFiles {
    fn write(&self, root: &Path, plan: &Plan) -> Result<()> {
        self.recipe.write(root, plan, &self.env)?;
        write_file(&root.join(".gitignore"), GITIGNORE.as_bytes())?;
        write_file(
            &root.join("auth.json"),
            format!("{}\n", serde_json::to_string_pretty(&self.auth)?).as_bytes(),
        )?;
        DirBuilder::new()
            .mode(0o700)
            .create(root.join("secrets"))
            .context("creating private secrets directory")?;
        if let Some(source) = &self.secret_source {
            deployment::copy_secret(source, &root.join(&plan.secret_file))?;
        }
        if let Some(source) = &self.ca_source {
            deployment::copy_ca(source, &root.join(CA_FILE))?;
        }
        Ok(())
    }
}

fn validate_image(image: &str) -> Result<()> {
    ensure!(
        image.len() <= 512
            && image
                .as_bytes()
                .first()
                .is_some_and(u8::is_ascii_alphanumeric)
            && image
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"/.:@_-".contains(&byte)),
        "--image must be a Docker image reference"
    );
    Ok(())
}

fn hostname(raw: &str, flag: &str) -> Result<String> {
    let valid_labels = raw.len() <= 253
        && raw.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        });
    ensure!(
        valid_labels,
        "--{flag} must be a DNS hostname without a scheme, path, or port"
    );
    let host = raw.to_ascii_lowercase();
    ensure!(
        Url::parse(&format!("https://{host}")).is_ok_and(|url| url.domain() == Some(&host)),
        "--{flag} must be a DNS hostname"
    );
    Ok(host)
}

fn google_provider(issuer: &str) -> Result<bool> {
    let message = "issuer must be an HTTPS URL without credentials, a query, or a fragment";
    let authority = issuer
        .strip_prefix("https://")
        .and_then(|tail| tail.split('/').next());
    ensure!(
        authority.is_some_and(|host| !host.is_empty() && !host.contains('@'))
            && !issuer.contains('\\')
            && !issuer
                .chars()
                .any(|ch| ch.is_whitespace() || ch.is_control()),
        "{message}"
    );
    let url = Url::parse(issuer).ok().context(message)?;
    ensure!(
        url.host().is_some() && url.query().is_none() && url.fragment().is_none(),
        "{message}"
    );
    Ok(issuer == GOOGLE_ISSUER || issuer.strip_suffix('/') == Some(GOOGLE_ISSUER))
}

fn check_destination(path: &Path) -> Result<()> {
    ensure!(
        path.file_name().is_some()
            && path
                .to_str()
                .is_some_and(|value| !value.chars().any(char::is_control)),
        "output must be a new directory with a valid path"
    );
    match path.symlink_metadata() {
        Ok(_) => bail!("output already exists: {}", path.display()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => (),
        Err(error) => return Err(error).context("checking output path"),
    }
    ensure!(
        output_parent(path).is_dir(),
        "output parent directory must exist"
    );
    Ok(())
}

fn output_parent(path: &Path) -> &Path {
    path.parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or(Path::new("."))
}

fn write_file(path: &Path, contents: &[u8]) -> Result<()> {
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
        .and_then(|mut file| file.write_all(contents))
        .with_context(|| format!("writing {}", path.display()))
}

fn input(value: Option<String>, flag: &str) -> Result<String> {
    value.with_context(|| format!("provide --{flag} when running without prompts"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        os::unix::fs::{PermissionsExt, symlink},
    };

    fn setup(output: &Path) -> Setup {
        Setup {
            headless: false,
            private_ip: None,
            accept_full_access: false,
            app_port: None,
            preview_port: None,
            recipe: recipes::Options::default(),
            app: Some("Reviews.example.org".to_owned()),
            preview: Some("preview.example.org".to_owned()),
            issuer: Some("https://login.example.org/realms/reviews".to_owned()),
            client_id: Some("scena".to_owned()),
            output: Some(output.to_owned()),
            dry_run: false,
            json: true,
            external_proxy: false,
            deploy: false,
            secret_file: None,
            ca_file: None,
            image: None,
            bind_ip: None,
        }
    }

    #[test]
    fn generates_generic_compose_bundle_with_private_files() {
        let temp = tempfile::tempdir().unwrap();
        let output = temp.path().join("hosted");
        run(setup(&output)).unwrap();
        let env = fs::read_to_string(output.join(".env")).unwrap();
        assert!(env.contains(&format!("SCENA_IMAGE={IMAGE}\n")));
        assert!(env.contains("SCENA_APP_HOST=reviews.example.org\n"));
        assert!(env.contains("SCENA_BIND_IP=127.0.0.1\n"));
        assert!(env.contains("COMPOSE_PROFILES=proxy\n"));
        assert_eq!(
            fs::read_to_string(output.join("compose.yaml")).unwrap(),
            COMPOSE
        );
        assert_eq!(
            fs::read_to_string(output.join("Caddyfile")).unwrap(),
            CADDYFILE
        );
        assert_eq!(
            fs::read_to_string(output.join(".gitignore")).unwrap(),
            GITIGNORE
        );
        let auth_path = output.join("auth.json");
        let auth: Value = serde_json::from_slice(&fs::read(&auth_path).unwrap()).unwrap();
        assert_eq!(
            auth["providers"][0],
            json!({
                "id": "local",
                "issuer": "https://login.example.org/realms/reviews",
                "label": "your organization",
                "client_id": "scena",
                "client_secret_file": "/secrets/oidc-client-secret",
            })
        );
        assert_eq!(
            fs::metadata(auth_path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        let secrets = output.join("secrets");
        assert_eq!(
            fs::metadata(&secrets).unwrap().permissions().mode() & 0o777,
            0o700
        );
        assert!(fs::read_dir(secrets).unwrap().next().is_none());
        assert!(!output.join("compose.external.yaml").exists());
    }

    #[test]
    fn uses_google_preset_and_external_proxy() {
        let temp = tempfile::tempdir().unwrap();
        let output = temp.path().join("hosted");
        let mut args = setup(&output);
        args.external_proxy = true;
        args.issuer = Some(format!("{GOOGLE_ISSUER}/"));
        let bundle = Bundle::prepare(args).unwrap();
        assert_eq!(
            bundle.plan.callback_url,
            "https://reviews.example.org/auth/callback/google"
        );
        assert_eq!(bundle.plan.secret_file, "secrets/google-client-secret");
        let Files::Authenticated(files) = &bundle.files else {
            panic!()
        };
        assert_eq!(files.auth["providers"][0]["preset"], "google");
        assert!(files.auth["providers"][0].get("issuer").is_none());
        bundle.write().unwrap();
        let env = fs::read_to_string(output.join(".env")).unwrap();
        assert!(
            env.contains("COMPOSE_PROFILES=\nCOMPOSE_FILE=compose.yaml:compose.external.yaml\n")
        );
        assert_eq!(
            fs::read_to_string(output.join("compose.external.yaml")).unwrap(),
            EXTERNAL_COMPOSE
        );
    }

    #[test]
    fn dry_run_creates_nothing_and_existing_output_is_preserved() {
        let temp = tempfile::tempdir().unwrap();
        let output = temp.path().join("hosted");
        let mut args = setup(&output);
        args.dry_run = true;
        run(args).unwrap();
        assert!(fs::read_dir(temp.path()).unwrap().next().is_none());
        let bundle = Bundle::prepare(setup(&output)).unwrap();
        fs::create_dir(&output).unwrap();
        assert!(bundle.write().is_err());
        assert!(fs::read_dir(&output).unwrap().next().is_none());
        let dangling = temp.path().join("dangling");
        symlink(temp.path().join("absent"), &dangling).unwrap();
        assert!(run(setup(&dangling)).is_err());
        assert!(dangling.symlink_metadata().unwrap().is_symlink());
    }

    #[test]
    fn invalid_ca_removes_the_staged_bundle_including_the_copied_secret() {
        let inputs = tempfile::tempdir().unwrap();
        let deployments = tempfile::tempdir().unwrap();
        let secret = inputs.path().join("secret");
        let ca = inputs.path().join("ca.pem");
        fs::write(&secret, "fixture-secret").unwrap();
        fs::set_permissions(&secret, Permissions::from_mode(0o600)).unwrap();
        fs::write(&ca, "no certificates here").unwrap();
        let mut args = setup(&deployments.path().join("stack"));
        args.deploy = true;
        args.secret_file = Some(secret.clone());
        args.ca_file = Some(ca);
        let bundle = Bundle::prepare(args).unwrap();

        let error = bundle.write().unwrap_err();
        assert!(error.to_string().contains("--ca-file"), "{error:#}");
        assert!(!format!("{error:#}").contains("fixture-secret"));
        assert!(fs::read_dir(deployments.path()).unwrap().next().is_none());
        assert_eq!(fs::read_to_string(secret).unwrap(), "fixture-secret");
    }

    #[test]
    fn rejects_unsafe_values_and_missing_flags() {
        let temp = tempfile::tempdir().unwrap();
        let output = temp.path().join("hosted");
        for value in [
            "https://reviews.example.org",
            "bad\nVALUE=1",
            "127.0.0.1",
            "-example.org",
        ] {
            assert!(hostname(value, "app").is_err());
        }
        for value in [
            "http://login.example.org",
            "https://creds@login.example.org",
            "https://login.example.org?query",
            "https://login.example.org#fragment",
            "https://login.example.org/\npath",
        ] {
            assert!(google_provider(value).is_err());
        }
        let mut args = setup(&output);
        args.preview = Some("reviews.example.org".to_owned());
        assert!(run(args).is_err());
        let mut args = setup(&output);
        args.client_id = None;
        assert!(run(args).is_err());
        assert!(!output.exists());
    }
}
