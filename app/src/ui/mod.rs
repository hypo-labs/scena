//! The window: a sidebar, Scena in the middle and the conversation beside it.

mod agents;
mod chat;
#[cfg(test)]
mod paint;
mod preferences;
mod shell;
mod sidebar;
mod who;

pub use shell::{Shell, bind, menus};

use std::borrow::Cow;

use gpui::{
    Animation, AnimationExt as _, AnyElement, App, AssetSource, ClickEvent, Div, ElementId,
    FontWeight, IntoElement, SharedString, Stateful, Window, div, prelude::*,
};
use gpui_component::button::{Button, ButtonVariants as _};
use gpui_component::{Icon, Sizable as _};
use gpui_component_assets::{Assets as ComponentIcons, IconName, icon_assets};

use crate::motion::{ARRIVE, STAGGER, staggered};
use crate::theme::{Margin, R_CONTROL, R_SURFACE, heading_font, px, weight};

icon_assets!(
    ScenaIcons,
    [
        Archive,
        ArchiveRestore,
        AudioLines,
        Bot,
        Cable,
        CornerDownRight,
        FilePlus,
        Focus,
        FolderPlus,
        House,
        Image,
        Info,
        Keyboard,
        Link,
        LogIn,
        MessageSquare,
        Monitor,
        Palette,
        Paperclip,
        PencilLine,
        Server,
        Shapes,
        SquarePen,
        Wrench
    ]
);

const SYMBOL: &str = "icons/scena-symbol.svg";

/// Scena's symbol, the icons picked above and those the controls draw.
pub struct Assets;

impl AssetSource for Assets {
    fn load(&self, path: &str) -> anyhow::Result<Option<Cow<'static, [u8]>>> {
        if path == SYMBOL {
            let symbol = include_bytes!("../../assets/icons/scena-symbol.svg");
            return Ok(Some(Cow::Borrowed(symbol)));
        }
        match ScenaIcons.load(path)? {
            Some(icon) => Ok(Some(icon)),
            None => ComponentIcons.load(path),
        }
    }

    fn list(&self, path: &str) -> anyhow::Result<Vec<SharedString>> {
        ComponentIcons.list(path)
    }
}

/// The symbol keeps its proportions: 26 by 22, as on Scena's Home.
fn symbol(m: Margin, height: f32) -> impl IntoElement {
    gpui::svg()
        .path(SYMBOL)
        .w(px(height * 26. / 22.))
        .h(px(height))
        .text_color(m.action)
}

fn icon(name: IconName, side: f32, color: gpui::Hsla) -> Icon {
    Icon::new(name).size(px(side)).text_color(color)
}

/// A quiet button that is only an icon, 32 px, with its name in a tooltip.
fn icon_button(
    id: impl Into<ElementId>,
    name: IconName,
    says: impl Into<SharedString>,
    act: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
) -> Button {
    let says = says.into();
    Button::new(id)
        .ghost()
        .icon(Icon::new(name).size(px(16.)))
        .size(px(32.))
        .accessibility_label(says.clone())
        .tooltip(says)
        .on_click(act)
}

/// A button with words. The primary one is espresso on paper.
fn word_button(
    id: impl Into<ElementId>,
    says: impl Into<SharedString>,
    primary: bool,
    act: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
) -> Button {
    let button = Button::new(id)
        .label(says)
        .small()
        .h(px(32.))
        .px(px(12.))
        .on_click(act);
    if primary {
        button.primary()
    } else {
        button.outline()
    }
}

fn heading(words: impl Into<SharedString>, size: f32, m: Margin) -> Div {
    div()
        .font_family(heading_font(size >= 30.))
        .font_weight(weight(FontWeight::MEDIUM))
        .text_size(px(size))
        .line_height(px(size * 1.14))
        .text_color(m.heading)
        .child(words.into())
}

fn small(words: impl Into<SharedString>, m: Margin) -> Div {
    div()
        .text_size(px(12.))
        .line_height(px(17.))
        .text_color(m.muted)
        .child(words.into())
}

/// A row that can be chosen, as in the sidebar.
fn row(id: impl Into<ElementId>, chosen: bool, m: Margin) -> Stateful<Div> {
    div()
        .id(id)
        .h(px(32.))
        .px(px(8.))
        .flex()
        .flex_none()
        .items_center()
        .gap(px(9.))
        .rounded(px(R_CONTROL))
        .cursor_pointer()
        .text_size(px(14.))
        .when(chosen, |row| {
            row.bg(m.active).font_weight(weight(FontWeight::MEDIUM))
        })
        .when(!chosen, |row| row.hover(|row| row.bg(m.hover)))
        .active(|row| row.bg(m.pressed))
}

/// Something that needs a word from the person, above the field.
fn card(m: Margin) -> Div {
    div()
        .p(px(12.))
        .flex()
        .flex_col()
        .gap(px(8.))
        .rounded(px(R_CONTROL))
        .border_1()
        .border_color(m.border)
        .bg(m.panel)
}

/// Lets what is new arrive: it fades in and rises into place. `turn` is its turn among several
/// that come together. With "Reduce motion" it is simply there.
fn arrive<E>(what: E, id: impl Into<ElementId>, turn: usize, cx: &App) -> AnyElement
where
    E: Styled + IntoElement + 'static,
{
    if cx.reduce_motion() {
        return what.into_any_element();
    }
    let whole = ARRIVE + STAGGER * turn as u32;
    what.with_animation(id, Animation::new(whole), move |what, at| {
        let there = staggered(at, turn, whole);
        what.opacity(there).relative().top(px(8. * (1. - there)))
    })
    .into_any_element()
}

/// A dot that breathes while something is awaited.
fn breath(m: Margin, cx: &App) -> AnyElement {
    let dot = div().size(px(7.)).flex_none().rounded_full().bg(m.rust);
    if cx.reduce_motion() {
        return dot.into_any_element();
    }
    let slow = Animation::new(std::time::Duration::from_millis(1400)).repeat();
    dot.with_animation("breath", slow, |dot, at| {
        dot.opacity(0.35 + 0.65 * (0.5 - 0.5 * (at * std::f32::consts::TAU).cos()))
    })
    .into_any_element()
}

/// Rows that belong together: one sheet, a line between them.
fn group(rows: Vec<AnyElement>, m: Margin) -> Div {
    let rows = rows.into_iter().enumerate().map(|(at, row)| {
        div()
            .when(at > 0, |row| row.border_t_1().border_color(m.border))
            .child(row)
    });
    div()
        .rounded(px(R_SURFACE))
        .border_1()
        .border_color(m.border)
        .bg(m.paper)
        .overflow_hidden()
        .children(rows)
}

/// A few choices, all in view. The chosen one is filled; a click takes another.
fn chips<T: Clone + PartialEq + 'static>(
    id: &'static str,
    all: Vec<(T, SharedString)>,
    chosen: Option<&T>,
    m: Margin,
    pick: impl Fn(&T, &mut Window, &mut App) + 'static,
) -> Div {
    let pick = std::rc::Rc::new(pick);
    let chips = all.into_iter().enumerate().map(|(at, (value, says))| {
        let (is, pick) = (chosen == Some(&value), pick.clone());
        div()
            .id((id, at))
            .h(px(28.))
            .px(px(11.))
            .flex()
            .flex_none()
            .items_center()
            .rounded(px(R_CONTROL))
            .border_1()
            .text_size(px(13.))
            .cursor_pointer()
            .when(is, |chip| {
                chip.border_color(m.action)
                    .bg(m.action)
                    .text_color(m.on_action)
                    .font_weight(weight(FontWeight::MEDIUM))
            })
            .when(!is, |chip| {
                chip.border_color(m.border)
                    .bg(m.paper)
                    .hover(|chip| chip.bg(m.hover))
                    .active(|chip| chip.bg(m.pressed))
            })
            .child(says)
            .on_click(move |_, window, cx| pick(&value, window, cx))
    });
    div().flex().flex_wrap().gap(px(6.)).children(chips)
}

/// The keys of a shortcut, each on its own cap.
fn keys(caps: &[&'static str], m: Margin) -> Div {
    let caps = caps.iter().map(|cap| {
        div()
            .min_w(px(24.))
            .h(px(24.))
            .px(px(6.))
            .flex()
            .items_center()
            .justify_center()
            .rounded(px(6.))
            .border_1()
            .border_color(m.border)
            .bg(m.panel)
            .text_size(px(12.))
            .text_color(m.ink)
            .child(*cap)
    });
    div().flex().flex_none().gap(px(4.)).children(caps)
}

fn many(all: Vec<impl IntoElement>) -> Vec<AnyElement> {
    all.into_iter().map(IntoElement::into_any_element).collect()
}
