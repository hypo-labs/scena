//! The agents on this Mac and what each offers: asked of them once a day, and remembered.

use std::collections::{BTreeMap, HashSet};
use std::path::PathBuf;
use std::time::{Duration, SystemTime};

use gpui::{AppContext as _, Context};
use serde::{Deserialize, Serialize};
use yokai::chat::Choice;
use yokai::chat::diagnose::Menu;

use super::{host, installed, start_runtime};
use crate::settings::{Settings, write_private};

const FRESH: Duration = Duration::from_secs(24 * 3600);

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Model {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Offer {
    /// The model the agent uses when none is asked for.
    pub own: Option<String>,
    pub models: Vec<Model>,
    /// How hard it can think, from least to most.
    pub efforts: Vec<String>,
    /// Its working modes, and the one it starts in.
    modes: Vec<String>,
    mode: Option<String>,
    at: SystemTime,
}

pub struct Catalog {
    file: PathBuf,
    /// None until they were looked for.
    pub agents: Option<Vec<String>>,
    pub offers: BTreeMap<String, Offer>,
    pub asking: HashSet<String>,
    pub failed: HashSet<String>,
}

impl Offer {
    /// What an agent offers, for a picture of it.
    #[cfg(test)]
    pub fn staged(models: &[(&str, &str)], efforts: &[&str]) -> Self {
        Self {
            own: models.first().map(|(id, _)| id.to_string()),
            models: models
                .iter()
                .map(|(id, name)| Model {
                    id: id.to_string(),
                    name: name.to_string(),
                })
                .collect(),
            efforts: efforts.iter().map(|effort| effort.to_string()).collect(),
            modes: vec![],
            mode: None,
            at: SystemTime::now(),
        }
    }
}

impl Catalog {
    pub fn new(file: PathBuf, cx: &mut Context<Self>) -> Self {
        let offers = std::fs::read(&file)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        // The shell is asked for the PATH, which can take seconds. Tests ask nobody.
        let found = cx.background_spawn(async {
            if cfg!(test) {
                vec!["claude".into(), "codex".into()]
            } else {
                installed()
            }
        });
        cx.spawn(async move |this, cx| {
            let found = found.await;
            let _ = this.update(cx, |this, cx| {
                this.agents = Some(found);
                cx.notify();
            });
        })
        .detach();
        Self {
            file,
            agents: None,
            offers,
            asking: HashSet::new(),
            failed: HashSet::new(),
        }
    }

    /// Who answers where nothing else was picked.
    pub fn usual(&self, settings: &Settings) -> Option<String> {
        let agents = self.agents.as_ref()?;
        let kept = settings
            .agent
            .clone()
            .filter(|agent| agents.contains(agent));
        kept.or_else(|| agents.first().cloned())
    }

    /// Asks an agent what it offers, unless it said so today. Nothing is sent to a model.
    pub fn ask(&mut self, agent: &str, folder: PathBuf, anew: bool, cx: &mut Context<Self>) {
        let known = self
            .offers
            .get(agent)
            .is_some_and(|offer| offer.at.elapsed().is_ok_and(|age| age < FRESH));
        if self.asking.contains(agent) || (!anew && (known || self.failed.contains(agent))) {
            return;
        }
        let Ok(runtime) = start_runtime() else { return };
        self.asking.insert(agent.into());
        let agent = agent.to_string();
        let asked = runtime.spawn(ask(agent.clone(), folder));
        cx.spawn(async move |this, cx| {
            let offer = asked.await.ok().and_then(Result::ok);
            let _ = this.update(cx, |this, cx| {
                this.asking.remove(&agent);
                match offer {
                    Some(offer) => {
                        this.failed.remove(&agent);
                        this.offers.insert(agent, offer);
                        let bytes = serde_json::to_vec(&this.offers).unwrap_or_default();
                        let _ = write_private(&this.file, &bytes);
                    }
                    None => drop(this.failed.insert(agent)),
                }
                cx.notify();
            });
        })
        .detach();
        cx.notify();
    }

    /// The model of a choice, as its agent calls it.
    pub fn model_name(&self, choice: &Choice) -> Option<String> {
        let offer = self.offers.get(&choice.agent);
        let id = choice.model.as_ref().or(offer?.own.as_ref())?;
        let named = offer.and_then(|o| o.models.iter().find(|model| model.id == *id));
        Some(named.map_or_else(|| id.clone(), |model| model.name.clone()))
    }

    /// A choice the agent can take: an effort it does not offer is left out, and without one it
    /// thinks as little as it can. Beside something open, an answer now is worth more.
    pub fn checked(&self, mut choice: Choice) -> Choice {
        let efforts = self.offers.get(&choice.agent).map(|offer| &offer.efforts);
        let has = |effort: &String| efforts.is_none_or(|all| all.contains(effort));
        let least = || efforts?.iter().find(|effort| *effort == "low").cloned();
        choice.effort = choice.effort.filter(has).or_else(least);
        choice
    }

    /// The mode to work in. The sandbox around the agent is the wall, and one sandbox cannot be
    /// started inside another: an agent that would start its own is asked not to.
    pub fn mode(&self, agent: &str) -> Option<String> {
        let offer = self.offers.get(agent)?;
        let full = || offer.modes.iter().find(|mode| mode.contains("full"));
        match agent {
            "codex" => full().cloned().or(offer.mode.clone()),
            _ => offer.mode.clone(),
        }
    }

    /// What else could answer, for the ways out of a failed turn.
    pub fn menu(&self, agent: &str) -> Menu {
        let offer = self.offers.get(agent);
        Menu {
            agents: self.agents.clone().unwrap_or_default(),
            models: offer
                .map(|o| {
                    o.models
                        .iter()
                        .map(|m| (m.id.clone(), m.name.clone()))
                        .collect()
                })
                .unwrap_or_default(),
            default_model: offer.and_then(|o| o.own.clone()),
            efforts: offer.map(|o| o.efforts.clone()).unwrap_or_default(),
        }
    }
}

async fn ask(agent: String, folder: PathBuf) -> anyhow::Result<Offer> {
    let host = host(std::slice::from_ref(&folder))?;
    let resolver = host.confined.as_ref();
    let (menu, options) = tokio::join!(
        tori::list_models(resolver, &agent, &folder),
        tori::native_acp::list_session_options(resolver, &agent, &folder),
    );
    let (menu, options) = (menu?, options.map(|o| o.options).unwrap_or_default());
    anyhow::ensure!(!menu.models.is_empty(), "{agent} named no models");
    let option = |category: &str| {
        options
            .iter()
            .find(|o| o.category.as_deref() == Some(category))
    };
    let mode = option("Mode");
    Ok(Offer {
        own: menu.current,
        models: menu
            .models
            .into_iter()
            .map(|model| Model {
                name: short_name(&model.name),
                id: model.id,
            })
            .collect(),
        efforts: option("ThoughtLevel")
            .map(|o| o.values.clone())
            .unwrap_or_default(),
        modes: mode.map(|o| o.values.clone()).unwrap_or_default(),
        mode: mode.map(|o| o.current.clone()),
        at: SystemTime::now(),
    })
}

/// "Provider / Model" is the model to a person.
fn short_name(name: &str) -> String {
    name.rsplit(" / ").next().unwrap_or(name).trim().into()
}

pub fn effort_name(effort: &str) -> String {
    match effort {
        "xhigh" => "Extra high".into(),
        "default" => "Automatic".into(),
        other => super::name(other),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn catalog() -> Catalog {
        let offer = Offer {
            own: Some("m1".into()),
            models: vec![Model {
                id: "m1".into(),
                name: "One".into(),
            }],
            efforts: vec!["low".into(), "high".into()],
            modes: vec!["read-only".into(), "auto".into(), "full-access".into()],
            mode: Some("auto".into()),
            at: SystemTime::now(),
        };
        Catalog {
            file: PathBuf::new(),
            agents: Some(vec!["claude".into(), "codex".into()]),
            offers: [
                ("codex".to_string(), offer.clone()),
                ("claude".into(), offer),
            ]
            .into(),
            asking: HashSet::new(),
            failed: HashSet::new(),
        }
    }

    #[test]
    fn a_choice_falls_back_to_what_there_is() {
        let catalog = catalog();
        let mut settings = Settings {
            agent: Some("gone".into()),
            ..Default::default()
        };
        assert_eq!(catalog.usual(&settings).as_deref(), Some("claude"));
        settings.agent = Some("codex".into());
        assert_eq!(catalog.usual(&settings).as_deref(), Some("codex"));
        let choice = Choice {
            agent: "codex".into(),
            model: None,
            effort: Some("xhigh".into()),
        };
        assert_eq!(catalog.model_name(&choice).as_deref(), Some("One"));
        assert_eq!(catalog.checked(choice).effort.as_deref(), Some("low"));
    }

    #[test]
    fn only_codex_leaves_its_own_sandbox_for_ours() {
        assert_eq!(catalog().mode("codex").as_deref(), Some("full-access"));
        assert_eq!(catalog().mode("claude").as_deref(), Some("auto"));
        assert_eq!(catalog().mode("cursor"), None);
    }
}
