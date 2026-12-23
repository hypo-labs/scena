use super::*;
use std::net::{Ipv4Addr, TcpListener, UdpSocket};

const TEMPLATE: &str = include_str!("../../deploy/private/compose.yaml");
const WARNING: &str = "HTTP without login. Anyone who can connect has full access to all reviews. Never forward these ports to the internet.";

fn default_route() -> Ipv4Addr {
    // Ask the kernel for the default route's source without sending a packet.
    let route = || -> io::Result<IpAddr> {
        let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0))?;
        socket.connect((Ipv4Addr::new(192, 0, 2, 1), 9))?;
        Ok(socket.local_addr()?.ip())
    };
    match route() {
        Ok(IpAddr::V4(ip)) if crate::tailnet::private_address(ip) => ip,
        _ => Ipv4Addr::LOCALHOST,
    }
}

#[derive(Serialize)]
pub(crate) struct Interface {
    pub name: String,
    pub ip: Ipv4Addr,
}

pub(crate) fn interfaces() -> Result<Vec<Interface>> {
    use nix::{ifaddrs::getifaddrs, net::if_::InterfaceFlags};
    let preferred = default_route();
    let mut options = Vec::new();
    for addr in getifaddrs().context("listing network interfaces")? {
        if !addr.flags.contains(InterfaceFlags::IFF_UP) {
            continue;
        }
        let Some(ip) = addr
            .address
            .and_then(|a| a.as_sockaddr_in().map(|v| v.ip()))
        else {
            continue;
        };
        let name = addr.interface_name;
        if !crate::tailnet::private_address(ip)
            || ["docker", "veth", "br-", "virbr"]
                .iter()
                .any(|prefix| name.starts_with(prefix))
        {
            continue;
        }
        options.push(Interface {
            name: crate::terminal::visible(&name),
            ip,
        });
    }
    options.sort_by_key(|a| (a.ip.is_loopback(), a.ip != preferred, a.ip));
    options.dedup_by_key(|a| a.ip);
    Ok(options)
}

pub(crate) fn list_interfaces(json: bool) -> Result<()> {
    let choices = interfaces()?;
    if json {
        println!("{}", serde_json::to_string_pretty(&choices)?);
    } else {
        for item in choices {
            println!(
                "{}  {}{}",
                item.ip,
                item.name,
                if item.ip.is_loopback() {
                    " (this computer only)"
                } else {
                    ""
                }
            );
        }
    }
    Ok(())
}

pub(crate) fn validate(ip: Ipv4Addr, app: u16, preview: u16) -> Result<()> {
    ensure!(
        crate::tailnet::private_address(ip),
        "choose a private, tailnet or loopback IPv4 address on this host"
    );
    ensure!(
        app != 0 && preview != 0 && app != preview,
        "choose two different ports from 1 to 65535"
    );
    Ok(())
}

pub(super) fn check_ports(ip: Ipv4Addr, app: u16, preview: u16) -> Result<()> {
    validate(ip, app, preview)?;
    for (port, flag) in [(app, "app"), (preview, "preview")] {
        TcpListener::bind((ip, port)).with_context(|| {
            format!("cannot bind {ip}:{port}. Check the host IP or change --{flag}-port")
        })?;
    }
    Ok(())
}

pub(super) fn check_bindings(plan: &Plan) -> Result<()> {
    if let Some((ip, app, preview)) = plan.private_ports {
        check_ports(ip, app, preview)?;
    }
    Ok(())
}

pub(super) fn prepare(args: Setup, ip: Ipv4Addr) -> Result<Bundle> {
    ensure!(
        args.app.is_none()
            && args.preview.is_none()
            && args.issuer.is_none()
            && args.client_id.is_none()
            && args.secret_file.is_none()
            && args.ca_file.is_none()
            && !args.external_proxy
            && args.bind_ip.is_none()
            && matches!(args.recipe.resolve()?, recipes::Recipe::Compose),
        "--private-ip requires Compose without authentication or proxy settings"
    );
    ensure!(
        args.accept_full_access,
        "{WARNING} Confirm with --accept-full-access"
    );
    let app = args.app_port.unwrap_or(8787);
    let preview = args.preview_port.unwrap_or(8788);
    validate(ip, app, preview)?;
    let output = args
        .output
        .context("provide --output when running without prompts")?;
    check_destination(&output)?;
    let image = args.image.unwrap_or_else(|| IMAGE.to_owned());
    validate_image(&image)?;
    let app_url = format!("http://{ip}:{app}");
    let preview_origin = format!("http://{ip}:{preview}");
    let project = format!("{}-private", deployment::project_name(&output)?);
    // Freeze reviewed values so shell variables cannot widen the listener on restart.
    let compose = format!("name: {project}\n{TEMPLATE}")
        .replace("${SCENA_IMAGE:?}", &image)
        .replace("${PRIVATE_IP:?}", &ip.to_string())
        .replace("${APP_PORT:?}", &app.to_string())
        .replace("${PREVIEW_PORT:?}", &preview.to_string());
    let mut next_steps = vec![WARNING.to_owned()];
    if !args.deploy {
        next_steps.push("From the output directory, run docker compose up -d --wait.".into());
    }
    next_steps.extend([
        format!("Open {app_url}/healthz from a trusted client. Allow both ports only on the trusted network."),
        format!("scena default set --remote {app_url}"),
        format!("scena start --headless --remote {app_url}"),
    ]);
    Ok(Bundle {
        files: Files::Private(compose),
        plan: Plan {
            mode: "private",
            private_ports: Some((ip, app, preview)),
            target: "compose",
            output,
            app_url,
            preview_origin,
            image,
            bind_ip: Some(ip.into()),
            project_name: Some(project),
            proxy: "none",
            callback_url: String::new(),
            secret_file: String::new(),
            files: vec!["compose.yaml"],
            next_steps,
            dry_run: args.dry_run,
            deploy: args.deploy,
            status: "planned",
        },
    })
}
