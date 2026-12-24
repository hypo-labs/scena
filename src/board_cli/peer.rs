use anyhow::{Context, Result, ensure};
use axum::http::{Method, StatusCode};
use reqwest::{Client, RequestBuilder, header};
use serde_json::Value;
use std::{
    cell::RefCell,
    collections::HashSet,
    io::Write,
    net::Ipv4Addr,
    path::{Path, PathBuf},
    time::Duration,
};
use url::{Host, Url};
use uuid::Uuid;

pub(super) const ENV: &str = "SCENA_BOARD_LINK";
pub(super) const HEADER: &str = "X-Scena-Board";

pub(super) struct Peer {
    pub board: Uuid,
    pub origin: String,
    pub token: String,
    reviews: RefCell<HashSet<Uuid>>,
    client: Client,
}

struct Link {
    host: Host<String>,
    port: u16,
    board: Uuid,
    token: String,
}

impl Link {
    fn parse(raw: &str) -> Result<Self> {
        let invalid = "SCENA_BOARD_LINK must contain a Scena Tailnet canvas URL";
        let url = Url::parse(raw.trim()).map_err(|_| anyhow::anyhow!(invalid))?;
        ensure!(
            url.scheme() == "http"
                && url.username().is_empty()
                && url.password().is_none()
                && url.query().is_none(),
            "{invalid}"
        );
        let port = url.port().filter(|port| *port != 0).context(invalid)?;
        let board = url
            .path()
            .strip_prefix("/boards/")
            .and_then(|id| {
                Uuid::parse_str(id)
                    .ok()
                    .filter(|uuid| id == uuid.to_string())
            })
            .context(invalid)?;
        let token = url
            .fragment()
            .filter(|token| {
                token.len() == 64
                    && token
                        .bytes()
                        .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
            })
            .context(invalid)?
            .to_owned();
        let host = url.host().context(invalid)?.to_owned();
        match &host {
            Host::Ipv4(ip) => ensure!(crate::tailnet::private_address(*ip), "{invalid}"),
            Host::Domain(name) => ensure!(crate::tailnet::is_machine_name(name), "{invalid}"),
            Host::Ipv6(_) => anyhow::bail!("{invalid}"),
        }
        Ok(Self {
            host,
            port,
            board,
            token,
        })
    }

    async fn pinned_ip(&self) -> Result<Ipv4Addr> {
        if let Host::Ipv4(ip) = self.host {
            return Ok(ip);
        }
        let Host::Domain(name) = &self.host else {
            unreachable!("validated canvas link host")
        };
        let addresses = tokio::time::timeout(
            Duration::from_secs(5),
            tokio::net::lookup_host((name.as_str(), self.port)),
        )
        .await
        .context("resolving the canvas host timed out")?
        .context("could not resolve the canvas host; use the share link's IP URL")?;
        addresses
            .filter_map(|address| match address.ip() {
                std::net::IpAddr::V4(ip) if crate::tailnet::is_tailnet_ipv4(ip) => Some(ip),
                _ => None,
            })
            .next()
            .context("the canvas host did not resolve to a Tailnet IP; use the share link's IP URL")
    }
}

impl Peer {
    pub async fn connect(raw: &str) -> Result<Self> {
        let link = Link::parse(raw)?;
        let ip = link.pinned_ip().await?;
        #[allow(
            deprecated,
            reason = "ring keeps the build free of CMake and platform TLS SDKs"
        )]
        let _ = rustls::crypto::ring::default_provider().install_default();
        let client = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(30))
            .build()?;
        Ok(Self {
            board: link.board,
            origin: format!("http://{ip}:{}", link.port),
            token: link.token,
            reviews: RefCell::default(),
            client,
        })
    }

    pub fn bind_reviews(&self, snapshot: &Value) -> Result<()> {
        let reviews = super::objects(snapshot)?
            .iter()
            .filter_map(|object| object["review"].as_str())
            .map(Uuid::parse_str)
            .collect::<std::result::Result<HashSet<_>, _>>()?;
        self.reviews.replace(reviews);
        Ok(())
    }

    pub fn path_allowed(&self, method: &Method, path: &str) -> bool {
        let board = self.board.to_string();
        let parts = path.split('/').collect::<Vec<_>>();
        match (method, parts.as_slice()) {
            (&Method::GET | &Method::POST, ["", "api", "boards", id])
            | (&Method::POST, ["", "api", "boards", id, "requests"])
            | (&Method::POST, ["", "api", "boards", id, "presence"]) => *id == board,
            (&Method::GET, ["", "api", "boards", id, "images", digest]) => {
                *id == board && digest.len() == 64 && digest.bytes().all(|b| b.is_ascii_hexdigit())
            }
            (&Method::GET, ["", "api", "boards", id, "context", object]) => {
                *id == board
                    && (1..=128).contains(&object.len())
                    && object
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
            }
            (&Method::GET, ["", "api", "reviews", id]) => {
                Uuid::parse_str(id).is_ok_and(|id| self.reviews.borrow().contains(&id))
            }
            _ => false,
        }
    }

    fn request_builder(&self, method: Method, path: &str) -> Result<RequestBuilder> {
        ensure!(
            self.path_allowed(&method, path),
            "this operation requires canvas owner access"
        );
        let mut token = header::HeaderValue::from_str(&self.token)?;
        token.set_sensitive(true);
        Ok(self
            .client
            .request(method, format!("{}{path}", self.origin))
            .header(header::ORIGIN, self.origin.as_str())
            .header(HEADER, token))
    }

    pub async fn request(
        &self,
        method: Method,
        path: &str,
        input: Option<Value>,
    ) -> Result<(StatusCode, Vec<u8>)> {
        let request = self.request_builder(method, path)?;
        let request = match input {
            Some(input) => request.json(&input),
            None => request,
        };
        let mut response = request
            .send()
            .await
            .context("requesting the shared canvas")?;
        let status = response.status();
        // A remote error may echo the request headers. Do not print its body.
        if !status.is_success() {
            return Ok((status, Vec::new()));
        }
        let mut bytes = Vec::new();
        const LIMIT: usize = 64 * 1024 * 1024;
        while let Some(chunk) = response.chunk().await? {
            ensure!(
                bytes.len() + chunk.len() <= LIMIT,
                "shared canvas response is too large"
            );
            bytes.extend(chunk);
        }
        Ok((status, bytes))
    }

    pub fn browser_url(&self, board_url: &str) -> String {
        format!("{board_url}#{}", self.token)
    }

    pub fn launcher(&self, profile: &Path, board_url: &str) -> Result<PathBuf> {
        let url = serde_json::to_string(&self.browser_url(board_url))?;
        let mut file = tempfile::NamedTempFile::new_in(profile)?;
        writeln!(
            file,
            "<!doctype html><meta charset=utf-8><meta name=referrer content=no-referrer><title>Open Scena canvas</title><script>location.replace({url})</script>"
        )?;
        let path = profile.join(format!("shared-board-{}.html", self.board));
        file.persist(&path)?;
        Ok(path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};

    #[test]
    fn links_require_an_explicit_board_path_and_private_host() {
        let board = Uuid::new_v4();
        let token = "c".repeat(64);
        for host in ["100.64.0.1", "127.0.0.1", "workstation"] {
            let raw = format!("http://{host}:9179/boards/{board}#{token}");
            assert_eq!(Link::parse(&raw).unwrap().board, board);
        }
        for origin in [
            "https://100.64.0.1:9179",
            "http://8.8.8.8:9179",
            "http://example.com:9179",
            "http://user@workstation:9179",
            "http://workstation",
        ] {
            let raw = format!("{origin}/boards/{board}#{token}");
            let message = Link::parse(&raw).err().unwrap().to_string();
            assert!(!message.contains(&token));
        }
    }

    #[tokio::test]
    async fn requests_scope_methods_and_never_replay_the_capability_on_redirect() {
        let board = Uuid::new_v4();
        let token = "c".repeat(64);
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let peer = Peer::connect(&format!("{origin}/boards/{board}#{token}"))
            .await
            .unwrap();
        assert!(
            peer.request_builder(Method::GET, &format!("/api/boards/{}", Uuid::new_v4()))
                .is_err()
        );
        assert!(
            peer.request_builder(Method::POST, &format!("/api/boards/{board}/access"))
                .is_err()
        );
        assert!(
            peer.request_builder(Method::GET, &format!("//external/boards/{board}"))
                .is_err()
        );
        let review = Uuid::new_v4();
        let path = format!("/api/reviews/{review}");
        assert!(!peer.path_allowed(&Method::GET, &path));
        peer.bind_reviews(&serde_json::json!({"objects":[{"review":review}]}))
            .unwrap();
        assert!(peer.path_allowed(&Method::GET, &path));
        let handle = std::thread::spawn(move || {
            let (mut connection, _) = listener.accept().unwrap();
            let mut request = String::new();
            let mut reader = BufReader::new(&mut connection);
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" || line.is_empty() {
                    break;
                }
                request.push_str(&line);
            }
            assert!(request.contains(&format!("x-scena-board: {token}")));
            assert!(request.contains(&format!("origin: {origin}")));
            write!(connection, "HTTP/1.1 307 Temporary Redirect\r\nLocation: {origin}/api/boards/{board}\r\nContent-Length: 64\r\nConnection: close\r\n\r\n{token}").unwrap();
        });
        let (status, bytes) = peer
            .request(Method::GET, &format!("/api/boards/{board}"), None)
            .await
            .unwrap();
        assert_eq!(status, StatusCode::TEMPORARY_REDIRECT);
        assert!(bytes.is_empty());
        handle.join().unwrap();
    }
}
