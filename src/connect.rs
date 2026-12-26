use anyhow::{Result, ensure};
use htmlize::unescape_attribute;
use lol_html::{HtmlRewriter, Settings, element};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use url::{Host, Url};

const MAX_ORIGINS: usize = 16;

// Only canonical HTTPS origins are accepted. The same strings become CSP
// host sources, so forbid wildcards and any syntax outside host and port.
pub fn origin(value: &str) -> Result<String> {
    let url = Url::parse(value)?;
    let canonical = url.origin().ascii_serialization();
    ensure!(
        url.scheme() == "https"
            && (value == canonical || value == format!("{canonical}/"))
            && url.host().is_some_and(|host| match host {
                Host::Domain(host) => {
                    !host.is_empty()
                        && host
                            .bytes()
                            .all(|c| c.is_ascii_alphanumeric() || b".-".contains(&c))
                }
                Host::Ipv4(_) => true,
                Host::Ipv6(_) => false,
            })
            && canonical.len() <= 300,
        "expected an exact HTTPS origin such as https://api.example.com"
    );
    Ok(canonical)
}

pub fn declarations(html: &str) -> Result<Vec<String>> {
    let mut origins = Vec::new();
    let settings =
        Settings::default().append_element_content_handler(element!("meta[name]", |el| {
            if el.namespace_uri() == "http://www.w3.org/1999/xhtml"
                && unescape_attribute(el.get_attribute("name").unwrap_or_default())
                    .eq_ignore_ascii_case("scena:connect")
            {
                let value = unescape_attribute(el.get_attribute("content").unwrap_or_default());
                let origin =
                    origin(&value).map_err(|error| format!("invalid scena:connect: {error}"))?;
                if !origins.contains(&origin) {
                    if origins.len() >= MAX_ORIGINS {
                        return Err("too many scena:connect origins (maximum 16)".into());
                    }
                    origins.push(origin);
                }
            }
            Ok(())
        }));
    let mut parser = HtmlRewriter::new(settings, |_: &[u8]| {});
    parser.write(html.as_bytes())?;
    parser.end()?;
    origins.sort();
    Ok(origins)
}

pub fn approved(requested: &[String], allowed: &[String]) -> Result<Vec<String>> {
    let mut approved = Vec::new();
    for value in allowed {
        let origin = origin(value)?;
        ensure!(
            requested.contains(&origin),
            "origin {origin} is absent from the artifact's scena:connect declarations"
        );
        approved.push(origin);
    }
    approved.sort();
    approved.dedup();
    Ok(approved)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Grant {
    pub id: String,
    pub origins: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview: Option<String>,
}

impl Grant {
    pub fn policy(&self, offline_policy: &str) -> String {
        offline_policy.replace(
            "connect-src 'none';",
            &format!("connect-src {};", self.origins.join(" ")),
        )
    }

    pub fn proof(&self, secret: &str, artifact: &str, revision: &str) -> String {
        format!(
            "{:x}",
            Sha256::digest(format!(
                "scena-online/{artifact}/{revision}/{}/{secret}",
                self.id
            ))
        )
    }
}

pub fn revision(html: &str) -> String {
    format!("{:x}", Sha256::digest(html.as_bytes()))
}

pub fn check_revision(expected: Option<&str>, actual: &str) -> anyhow::Result<()> {
    if let Some(expected) = expected {
        anyhow::ensure!(
            !actual.is_empty() && expected == actual,
            "artifact revision changed (expected {expected}, got {actual}); inspect the current revision and obtain new approval"
        );
    }
    Ok(())
}

pub fn hint(requested: &[String], approved: &[String]) {
    if requested.is_empty() {
        return;
    }
    eprintln!("External API origins requested: {}", requested.join(", "));
    if !approved.is_empty() {
        eprintln!(
            "Approved for this revision: {}. Readers choose whether to enable access.",
            approved.join(", ")
        );
    }
    if approved != requested {
        eprintln!(
            "Other origins stay offline. Use --allow-connect ORIGIN for each approved origin."
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn declaration_limit_counts_distinct_decoded_origins() {
        let mut html = (0..16)
            .map(|i| format!("<meta name='scena:connect' content='https://api{i}.example.com'>"))
            .collect::<String>();
        html.push_str("<meta name='scena:connect' content='https://api0.example.com/'>");
        assert_eq!(declarations(&html).unwrap().len(), 16);
        html.push_str("<meta name='scena&#58;connect' content='https&#58;//extra.example.com'>");
        let error = declarations(&html).unwrap_err();
        assert!(
            error.to_string().contains("too many scena:connect"),
            "{error}"
        );
    }

    #[test]
    fn invalid_declarations_reject_the_entire_request() {
        let valid = "<meta name='scena:connect' content='https://api.example.com'>";
        for extra in [
            "<meta name='scena:connect'>",
            "<meta name='scena:connect' content='https://api.example.com&#47;path'>",
            "<meta name='scena:connect' content='https://[::1]'>",
        ] {
            assert!(declarations(&format!("{valid}{extra}")).is_err(), "{extra}");
        }
    }

    #[test]
    fn approvals_are_a_sorted_subset_of_declared_hosts_and_ports() {
        let requested = [
            "https://192.0.2.1".to_owned(),
            "https://api.example.com".to_owned(),
            "https://api.example.com:8443".to_owned(),
        ];
        let mut allowed = vec![
            requested[2].clone(),
            requested[0].clone(),
            format!("{}/", requested[2]),
        ];
        assert_eq!(
            approved(&requested, &allowed).unwrap(),
            [requested[0].as_str(), requested[2].as_str()]
        );
        allowed.push("https://api.example.com:8444".into());
        assert!(approved(&requested, &allowed).is_err());
    }

    #[test]
    fn expected_revision_requires_an_exact_nonempty_match() {
        let current = revision("<p>Accepted</p>");
        check_revision(None, &current).unwrap();
        check_revision(Some(&current), &current).unwrap();
        assert!(check_revision(Some(""), "").is_err());
        assert!(check_revision(Some(&current), "").is_err());
        assert!(check_revision(Some(&current), &revision("<p>Accepted</p>\n")).is_err());
    }

    #[test]
    fn declarations_are_exact_and_deduplicated() {
        let html = r#"<meta name="scena:connect" content="https://example.com">
        <META NAME="SCENA:CONNECT" CONTENT="https://api.example.com:8443/">
        <meta name="scena:connect" content="https://example.com">"#;
        let requested = declarations(html).unwrap();
        assert_eq!(
            requested,
            ["https://api.example.com:8443", "https://example.com"]
        );
        assert_eq!(
            approved(&requested, &["https://example.com/".into()]).unwrap(),
            ["https://example.com"]
        );
        assert!(approved(&requested, &["https://another.example.com".into()]).is_err());
        for invalid in [
            "http://example.com",
            "https://*.example.com",
            "https://example.com/path",
            "https://example.com?x=y",
            "https://example.com#fragment",
            "https://user@example.com",
            "https://example.com;",
            "https://example.com 'self'",
            "https://example.com\nhttps://evil.example",
        ] {
            assert!(origin(invalid).is_err(), "{invalid}");
        }
    }
}
