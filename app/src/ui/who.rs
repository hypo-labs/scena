//! Who answers: a coding agent, its model and its effort, chosen in one sheet. A conversation
//! chooses there who answers it, and the agents' page who writes an agent.

use gpui::{AnyElement, App, Entity, FontWeight, IntoElement, div, prelude::*};
use gpui_component::Sizable as _;
use gpui_component::button::{Button, ButtonVariants as _};
use gpui_component_assets::IconName;
use yokai::chat::Choice;

use super::{chips, icon, small};
use crate::agent::{self, Catalog, effort_name};
use crate::settings::Settings;
use crate::theme::{BODY, CAPTION, CONTROL};
use crate::theme::{Margin, R_CONTROL, px, weight};

/// The choice as an agent can take it: a model or an effort it does not offer is left to
/// the agent. What is not known yet is kept as chosen.
pub fn offered(mut choice: Choice, catalog: &Catalog) -> Choice {
    if let Some(offer) = catalog.offers.get(&choice.agent) {
        let has = |model: &String| offer.models.iter().any(|offered| offered.id == *model);
        choice.model = choice.model.filter(has);
        choice.effort = (choice.effort).filter(|effort| offer.efforts.contains(effort));
    }
    choice
}

/// The chosen one in words: "Claude, Opus 5.6" once its model is known.
pub fn name(choice: &Choice, catalog: &Catalog) -> String {
    let agent = agent::name(&choice.agent);
    match catalog.model_name(choice) {
        Some(model) => format!("{agent}, {model}"),
        None => agent,
    }
}

/// The button that says what is chosen and opens the sheet. `with_agent` names the coding
/// agent beside its model, where nothing else says which one it is.
pub fn button(
    id: &'static str,
    says: &'static str,
    choice: &Choice,
    catalog: &Catalog,
    with_agent: bool,
    m: Margin,
) -> Button {
    let model = catalog.model_name(choice);
    let effort = choice.effort.as_deref().map(effort_name);
    let agent = agent::name(&choice.agent);
    let (before, name) = match model {
        Some(model) if with_agent => (Some(agent), model),
        Some(model) => (None, model),
        None => (None, agent),
    };
    Button::new(id)
        .ghost()
        .small()
        .h(px(28.))
        .tooltip(says)
        .accessibility_label(says)
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(6.))
                .text_size(px(BODY))
                .children(before.map(|agent| div().text_color(m.muted).child(agent)))
                .child(div().text_color(m.ink).child(name))
                .children(effort.map(|effort| {
                    div()
                        .px(px(6.))
                        .rounded(px(5.))
                        .bg(m.active)
                        .text_size(px(CAPTION))
                        .text_color(m.muted)
                        .child(effort)
                }))
                .child(icon(IconName::ChevronDown, 13., m.muted)),
        )
}

/// Asks an agent what it offers when that is not known today, so that its models and efforts
/// can be chosen. Nothing is sent to a model.
pub fn ask(catalog: &Entity<Catalog>, settings: &Entity<Settings>, agent: &str, cx: &mut App) {
    let folder = settings.read(cx).workspace();
    if !cfg!(test) && std::fs::create_dir_all(&folder).is_ok() {
        catalog.update(cx, |catalog, cx| catalog.ask(agent, folder, false, cx));
    }
}

/// The sheet: the agents found on this Mac, the models of the chosen one, and its efforts.
/// Each click is one `pick`, and the sheet stays open for the next.
pub fn sheet(
    choice: &Choice,
    catalog: &Entity<Catalog>,
    settings: &Entity<Settings>,
    m: Margin,
    cx: &App,
    pick: impl Fn(Choice, &mut App) + Clone + 'static,
) -> AnyElement {
    let known = catalog.read(cx);
    let agents = known.agents.clone().unwrap_or_default();
    let offer = known.offers.get(&choice.agent).cloned();
    let asking = known.asking.contains(&choice.agent);
    let caption = |says: &'static str| {
        div()
            .text_size(px(CAPTION))
            .font_weight(weight(FontWeight::SEMIBOLD))
            .text_color(m.muted)
            .child(says)
    };
    let part = || div().p(px(12.)).flex().flex_col().gap(px(8.));

    let who = {
        let (pick, catalog, settings) = (pick.clone(), catalog.clone(), settings.clone());
        let all = agents
            .iter()
            .map(|agent| (agent.clone(), agent::name(agent).into()))
            .collect();
        chips(
            "who-agent",
            all,
            Some(&choice.agent),
            m,
            move |agent, _, cx| {
                ask(&catalog, &settings, agent, cx);
                let choice = settings.read(cx).choice(agent);
                pick(choice, cx);
            },
        )
    };
    let now = offer
        .as_ref()
        .and_then(|offer| choice.model.clone().or(offer.own.clone()));
    let models = offer.as_ref().map(|offer| {
        let rows = offer.models.iter().enumerate().map(|(at, model)| {
            let is = now.as_ref() == Some(&model.id);
            let (pick, to) = (pick.clone(), choice.clone());
            let id = model.id.clone();
            div()
                .id(("who-model", at))
                .h(px(CONTROL))
                .px(px(10.))
                .flex()
                .items_center()
                .gap(px(8.))
                .rounded(px(R_CONTROL))
                .cursor_pointer()
                .when(is, |row| {
                    row.bg(m.active).font_weight(weight(FontWeight::MEDIUM))
                })
                .when(!is, |row| row.hover(|row| row.bg(m.hover)))
                .active(|row| row.bg(m.pressed))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .truncate()
                        .child(model.name.clone()),
                )
                .when(is, |row| row.child(icon(IconName::Check, 14., m.rust)))
                .on_click(move |_, _, cx| {
                    let model = Some(id.clone());
                    pick(
                        Choice {
                            model,
                            ..to.clone()
                        },
                        cx,
                    );
                })
        });
        div()
            .id("who-models")
            .max_h(px(232.))
            .overflow_y_scroll()
            .flex()
            .flex_col()
            .gap(px(1.))
            .children(rows)
    });
    let efforts = offer
        .as_ref()
        .filter(|offer| !offer.efforts.is_empty())
        .map(|offer| {
            let (pick, to) = (pick.clone(), choice.clone());
            let all = offer
                .efforts
                .iter()
                .map(|effort| (effort.clone(), effort_name(effort).into()))
                .collect();
            chips(
                "who-effort",
                all,
                choice.effort.as_ref(),
                m,
                move |effort, _, cx| {
                    let effort = Some(effort.clone());
                    pick(
                        Choice {
                            effort,
                            ..to.clone()
                        },
                        cx,
                    );
                },
            )
        });
    div()
        .w(px(312.))
        .flex()
        .flex_col()
        .text_size(px(BODY))
        .text_color(m.ink)
        .child(part().child(caption("Agent")).child(who))
        .when(asking && models.is_none(), |sheet| {
            sheet.child(
                part()
                    .border_t_1()
                    .border_color(m.border)
                    .child(small("Asking which models it offers…", m)),
            )
        })
        .children(models.map(|models| {
            part()
                .px(px(6.))
                .border_t_1()
                .border_color(m.border)
                .child(div().px(px(6.)).child(caption("Model")))
                .child(models)
        }))
        .children(efforts.map(|efforts| {
            part()
                .border_t_1()
                .border_color(m.border)
                .child(caption("Effort"))
                .child(efforts)
                .child(small("Lower answers sooner. Higher thinks longer.", m))
        }))
        .into_any_element()
}
