//! Scena as the app sees it: where it runs, what it holds and how it is asked. The app is a
//! client. Reviews, canvases, permissions and discussion stay with the Scena that owns them.

mod acts;
mod brief;
mod cli;
mod inbox;

pub use acts::{Act, Acts, Names, is_html};
pub use brief::{Asked, Scene, instructions, scene};
pub use cli::{Cli, Opened, Service};
pub use inbox::{Comment, Listener, finish, listen, start};
#[cfg(test)]
pub use inbox::{Source, said_in_test};

use serde::{Deserialize, Serialize};
use url::Url;
use uuid::Uuid;

/// The fence the agent writes Scena commands in.
pub const BLOCK: &str = "scena";

/// Which Scena.
#[derive(Clone, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Place {
    /// The person's own profile on this Mac.
    #[default]
    Local,
    /// A hosted instance, by its origin.
    Host(Url),
}

impl Place {
    pub fn name(&self) -> String {
        match self {
            Self::Local => "This Mac".into(),
            Self::Host(origin) => {
                let host = origin.host_str().unwrap_or_default();
                match origin.port() {
                    Some(port) => format!("{host}:{port}"),
                    None => host.into(),
                }
            }
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Canvas,
    Artifact,
}

/// One canvas or artifact, wherever it is.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Subject {
    pub place: Place,
    pub kind: Kind,
    pub id: Uuid,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Item {
    pub subject: Subject,
    pub title: String,
    pub updated: String,
    pub open_threads: u64,
}

/// What an address in a paste or a field leads to.
#[derive(Clone, Debug, PartialEq)]
pub enum Address {
    /// The front page of an instance.
    Instance(Url),
    /// One canvas or artifact, with whatever credential the link carries.
    Link(Url),
}

/// Reads an address a person typed or pasted. Only web addresses, and no name or password
/// inside them.
pub fn address(text: &str) -> anyhow::Result<Address> {
    let text = text.trim();
    let whole = if text.contains("://") {
        text.to_string()
    } else {
        format!("https://{text}")
    };
    let url = Url::parse(&whole).map_err(|_| anyhow::anyhow!("that is not a web address"))?;
    anyhow::ensure!(
        matches!(url.scheme(), "http" | "https"),
        "use an http or https address"
    );
    anyhow::ensure!(
        url.host_str().is_some_and(|h| !h.is_empty()),
        "that address has no host"
    );
    anyhow::ensure!(
        url.username().is_empty() && url.password().is_none(),
        "leave the name and password out of the address"
    );
    if url.path().trim_matches('/').is_empty() && url.fragment().is_none() {
        let mut origin = url;
        origin.set_path("/");
        origin.set_query(None);
        return Ok(Address::Instance(origin));
    }
    Ok(Address::Link(url))
}

/// What a link shows, when its path says so: `…/boards/<id>` or `…/reviews/<id>`.
pub fn subject_of(url: &Url) -> Option<Subject> {
    let mut parts = url.path_segments()?.rev().filter(|p| !p.is_empty());
    let id = Uuid::parse_str(parts.next()?).ok()?;
    let kind = match parts.next()? {
        "boards" => Kind::Canvas,
        "reviews" => Kind::Artifact,
        _ => return None,
    };
    let origin = Url::parse(&url.origin().ascii_serialization()).ok()?;
    Some(Subject {
        place: Place::Host(origin),
        kind,
        id,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses_are_told_apart() {
        let origin = Url::parse("https://reviews.example.org/").unwrap();
        assert_eq!(
            address("reviews.example.org").unwrap(),
            Address::Instance(origin)
        );
        assert!(matches!(
            address("http://100.64.0.2:4100/boards/x#key"),
            Ok(Address::Link(_))
        ));
        for refused in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "https://me:pw@host/",
            "",
            "a b",
        ] {
            assert!(address(refused).is_err(), "{refused}");
        }
    }

    #[test]
    fn a_link_names_its_subject() {
        let id = "7e6e46d2-be67-4232-a8f0-dfa237710e11";
        let url = Url::parse(&format!("http://100.64.0.2:4100/boards/{id}#secret")).unwrap();
        let subject = subject_of(&url).unwrap();
        assert_eq!(
            (subject.kind, subject.id.to_string().as_str()),
            (Kind::Canvas, id)
        );
        assert_eq!(subject.place.name(), "100.64.0.2:4100");
        assert_eq!(
            subject_of(&Url::parse("https://example.org/docs/").unwrap()),
            None
        );
    }
}
