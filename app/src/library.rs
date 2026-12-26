//! What the chosen Scena holds, as the sidebar lists it.

use std::path::PathBuf;

use anyhow::Result;
use gpui::{AppContext as _, Context, Task};
use url::Url;

use crate::agent;
use crate::scena::{Cli, Item, Kind, Place, Subject};

#[derive(Clone, Debug, PartialEq)]
pub enum State {
    Loading,
    Ready,
    /// A hosted instance this profile is not signed in to.
    SignIn(Url),
    Failed(String),
}

pub struct Library {
    /// None until Scena was found on this Mac.
    pub cli: Option<Cli>,
    pub place: Place,
    pub items: Vec<Item>,
    pub state: State,
    /// Who this Mac is signed in as on the instance that is listed.
    pub who: Option<String>,
    /// What each Scena held when it was last looked at, shown at once on the way back.
    kept: std::collections::HashMap<Place, (Vec<Item>, Option<String>)>,
    reading: Option<Task<()>>,
}

impl Library {
    pub fn new(place: Place, cx: &mut Context<Self>) -> Self {
        let mut this = Self {
            cli: None,
            place,
            items: vec![],
            state: State::Loading,
            who: None,
            kept: Default::default(),
            reading: None,
        };
        // Tests say themselves what there is.
        if !cfg!(test) {
            this.find(cx);
        }
        this
    }

    /// Looks for Scena, and reads what it holds.
    pub fn find(&mut self, cx: &mut Context<Self>) {
        self.state = State::Loading;
        // The login shell is asked for the PATH first, off this thread.
        let path = cx.background_spawn(async { agent::path().clone() });
        self.reading = Some(cx.spawn(async move |this, cx| {
            let path = path.await;
            let found = work(async move { Cli::find(&path).await }).await;
            let _ = this.update(cx, |this, cx| {
                match found {
                    Ok(cli) => {
                        this.cli = Some(cli);
                        this.refresh(cx);
                    }
                    Err(error) => this.state = State::Failed(format!("{error:#}")),
                }
                cx.notify();
            });
        }));
    }

    pub fn turn_to(&mut self, place: Place, cx: &mut Context<Self>) {
        if self.place != place {
            if self.state == State::Ready {
                let held = (std::mem::take(&mut self.items), self.who.take());
                self.kept.insert(self.place.clone(), held);
            }
            // What it held last time shows while it is read again.
            let known = self.kept.get(&place).cloned();
            self.state = match known {
                Some(_) => State::Ready,
                None => State::Loading,
            };
            (self.items, self.who) = known.unwrap_or_default();
            self.place = place;
            self.refresh(cx);
            cx.notify();
        }
    }

    /// Reads the lists again. What is shown stays until the answer comes.
    pub fn refresh(&mut self, cx: &mut Context<Self>) {
        let Some(cli) = self.cli.clone() else { return };
        let place = self.place.clone();
        self.reading = Some(cx.spawn(async move |this, cx| {
            let asked = place.clone();
            let read = work(async move {
                // Scena says who is signed in without failing, so nobody is an answer. Only
                // an instance that signs people in is asked.
                let known = async {
                    match &asked {
                        Place::Host(origin) if origin.scheme() == "https" => {
                            cli.who(origin).await.ok()
                        }
                        _ => None,
                    }
                };
                Ok(tokio::join!(cli.list(&asked), known))
            })
            .await;
            let _ = this.update(cx, |this, cx| {
                let (items, state, who) = match (read, &place) {
                    (Ok((_, Some(None))), Place::Host(origin)) => {
                        (vec![], State::SignIn(origin.clone()), None)
                    }
                    (Ok((Ok(items), who)), _) => (items, State::Ready, who.flatten()),
                    (Ok((Err(error), _)) | Err(error), _) => (
                        std::mem::take(&mut this.items),
                        State::Failed(format!("{error:#}")),
                        None,
                    ),
                };
                if this.items != items || this.state != state || this.who != who {
                    (this.items, this.state, this.who) = (items, state, who);
                    cx.notify();
                }
            });
        }));
    }

    pub fn title(&self, subject: &Subject) -> Option<String> {
        self.items
            .iter()
            .find(|item| item.subject == *subject)
            .map(|item| item.title.clone())
    }

    pub fn of(&self, kind: Kind) -> impl Iterator<Item = &Item> {
        self.items
            .iter()
            .filter(move |item| item.subject.kind == kind)
    }
}

/// Runs Scena's commands where they can be waited for without holding the window.
pub async fn work<T: Send + 'static>(
    task: impl Future<Output = Result<T>> + Send + 'static,
) -> Result<T> {
    agent::start_runtime()?.spawn(task).await?
}

/// The one HTML file among those dropped or chosen, or none.
pub fn html_of(files: &[PathBuf]) -> Option<PathBuf> {
    files
        .iter()
        .find(|file| crate::scena::is_html(file))
        .cloned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scena::Kind;
    use gpui::TestAppContext;

    #[gpui::test]
    fn what_a_scena_held_shows_at_once_on_the_way_back(cx: &mut TestAppContext) {
        let host = Place::Host(Url::parse("https://reviews.example.org/").unwrap());
        let library = cx.new(|cx| Library::new(Place::Local, cx));
        let item = |place: &Place, title: &str| Item {
            subject: Subject {
                place: place.clone(),
                kind: Kind::Canvas,
                id: uuid::Uuid::nil(),
            },
            title: title.into(),
            updated: String::new(),
            open_threads: 0,
        };
        library.update(cx, |library, cx| {
            (library.items, library.state) = (vec![item(&Place::Local, "Mine")], State::Ready);
            // Never seen: it is read before anything shows.
            library.turn_to(host.clone(), cx);
            assert!(library.items.is_empty() && library.state == State::Loading);
            (library.items, library.state) = (vec![item(&host, "Ours")], State::Ready);
            library.who = Some("Ada".into());
            // Back, and there again: each shows what it held, and who was signed in.
            library.turn_to(Place::Local, cx);
            assert_eq!(
                (library.items[0].title.as_str(), &library.who),
                ("Mine", &None)
            );
            assert_eq!(library.state, State::Ready);
            library.turn_to(host.clone(), cx);
            assert_eq!(library.items[0].title, "Ours");
            assert_eq!(library.who.as_deref(), Some("Ada"));
        });
    }
}
