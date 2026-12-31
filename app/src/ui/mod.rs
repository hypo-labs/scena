//! The window: a sidebar, Scena in the middle and the conversation beside it.

mod agents;
mod chat;
#[cfg(test)]
mod paint;
mod preferences;
mod shell;
mod sidebar;
mod thread;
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

use crate::motion::{APPEAR, ARRIVE, CHOSEN, STAGGER, ease_out, staggered, still};
use crate::theme::{BODY, CONTROL, DETAIL, SCREEN};
use crate::theme::{Margin, R_CONTROL, R_SURFACE, fixed, heading_font, px, weight};

icon_assets!(
    ScenaIcons,
    [
        Archive,
        ArchiveRestore,
        ArrowDown,
        AudioLines,
        Bot,
        Cable,
        ChevronsUpDown,
        Circle,
        CircleCheck,
        CornerUpLeft,
        FileText,
        CornerDownRight,
        FilePlus,
        Focus,
        FolderPlus,
        House,
        Image,
        Info,
        Globe,
        Keyboard,
        Laptop,
        Lightbulb,
        Link,
        ListChecks,
        LogIn,
        MessageSquare,
        Monitor,
        Palette,
        Paperclip,
        PencilLine,
        Search,
        Server,
        Shapes,
        SquarePen,
        SquareTerminal,
        Wrench
    ]
);

/// A screen that lies over what is open, beside the sidebar.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Over {
    Agents,
    Settings,
}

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

/// A quiet button that is only an icon, as tall as a control, with its name in a tooltip.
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
        .size(px(CONTROL))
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
        .h(px(CONTROL))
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
        .font_family(heading_font(size >= SCREEN))
        .font_weight(weight(FontWeight::MEDIUM))
        .text_size(px(size))
        .line_height(px((size * 1.16).round()))
        .text_color(m.heading)
        .child(words.into())
}

/// The top of a screen that lies over what is open: its name, a word about it, and the way
/// back. The top of the window moves it, as everywhere else. `inset` keeps clear of the
/// window's own buttons when no sidebar is beside it.
fn screen_head(
    title: &'static str,
    about: &'static str,
    inset: bool,
    m: Margin,
    done: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
) -> Div {
    div()
        .flex_none()
        .pt(px(20.))
        .pb(px(16.))
        .pr(px(20.))
        .pl(fixed(if inset { 96. } else { 32. }))
        .flex()
        .items_end()
        .gap(px(16.))
        .border_b_1()
        .border_color(m.border)
        .on_mouse_down(gpui::MouseButton::Left, |event, window, _| {
            match event.click_count {
                2 => window.titlebar_double_click(),
                _ => window.start_window_move(),
            }
        })
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .flex_col()
                .gap(px(2.))
                .child(heading(title, SCREEN, m))
                .child(small(about, m)),
        )
        .child(
            word_button("screen-done", "Done", false, done).tooltip("Back to what is open (esc)"),
        )
}

fn small(words: impl Into<SharedString>, m: Margin) -> Div {
    div()
        .text_size(px(DETAIL))
        .line_height(px(16.))
        .text_color(m.muted)
        .child(words.into())
}

/// A row that can be chosen, as in the sidebar. The one that is chosen lights up as it is
/// taken, so that the eye follows the choice from one row to the next.
fn row(id: impl Into<ElementId>, chosen: bool, m: Margin) -> Stateful<Div> {
    let lit = || {
        div()
            .absolute()
            .inset_0()
            .rounded(px(R_CONTROL))
            .bg(m.active)
            .with_animation("chosen", Animation::new(CHOSEN), |lit, at| {
                lit.opacity(if still() { 1. } else { ease_out(at) })
            })
    };
    div()
        .id(id)
        .relative()
        .h(px(CONTROL))
        .px(px(8.))
        .flex()
        .flex_none()
        .items_center()
        .gap(px(8.))
        .rounded(px(R_CONTROL))
        .cursor_pointer()
        .text_size(px(BODY))
        .when(chosen, |row| {
            row.font_weight(weight(FontWeight::MEDIUM)).child(lit())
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

/// Lets what takes the place of something else come in quietly: it shows where it is, with no
/// movement, since it happens often. With "Reduce motion" it is simply there.
fn appear<E>(what: E, id: impl Into<ElementId>, cx: &App) -> AnyElement
where
    E: Styled + IntoElement + 'static,
{
    if cx.reduce_motion() {
        return what.into_any_element();
    }
    what.with_animation(id, Animation::new(APPEAR), |what, at| {
        what.opacity(ease_out(at))
    })
    .into_any_element()
}

/// Words for what is being done: a light passes over them for as long as it lasts, so that
/// it reads as alive without anything moving. With "Reduce motion" they are simply there.
fn shimmer(words: impl Into<SharedString>, m: Margin, cx: &App) -> AnyElement {
    let words: SharedString = words.into();
    let line = div().truncate();
    if cx.reduce_motion() {
        return line.text_color(m.ink).child(words).into_any_element();
    }
    let pass = Animation::new(std::time::Duration::from_millis(1800)).repeat();
    // The light keeps its place when the words change under it.
    line.with_animation("shimmer", pass, move |line, at| {
        let lit = lights(&words, at, m.muted, m.ink);
        line.child(gpui::StyledText::new(words.clone()).with_highlights(lit))
    })
    .into_any_element()
}

/// The color of each letter of `words` when the light is `at` of its way across them: `lit`
/// under it, and `dim` away from it.
fn lights(
    words: &str,
    at: f32,
    dim: gpui::Hsla,
    lit: gpui::Hsla,
) -> Vec<(std::ops::Range<usize>, gpui::HighlightStyle)> {
    // It is five letters wide, and comes from before the first to after the last.
    const WIDE: f32 = 5.;
    let count = words.chars().count() as f32;
    let center = -WIDE + at * (count + 2. * WIDE);
    let between = |a: f32, b: f32, share: f32| a + (b - a) * share;
    (words.char_indices().enumerate())
        .map(|(turn, (start, letter))| {
            let far = ((turn as f32 - center) / WIDE).abs().min(1.);
            // Smooth at both ends, so the light has no edge.
            let share = 1. - far * far * (3. - 2. * far);
            let color = gpui::Hsla {
                h: between(dim.h, lit.h, share),
                s: between(dim.s, lit.s, share),
                l: between(dim.l, lit.l, share),
                a: between(dim.a, lit.a, share),
            };
            let style = gpui::HighlightStyle {
                color: Some(color),
                ..Default::default()
            };
            (start..start + letter.len_utf8(), style)
        })
        .collect()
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
            .text_size(px(BODY))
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
            .text_size(px(DETAIL))
            .text_color(m.ink)
            .child(*cap)
    });
    div().flex().flex_none().gap(px(4.)).children(caps)
}

fn many(all: Vec<impl IntoElement>) -> Vec<AnyElement> {
    all.into_iter().map(IntoElement::into_any_element).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_light_passes_over_each_letter_once() {
        let (dim, lit) = (gpui::hsla(0., 0., 0.4, 1.), gpui::hsla(0., 0., 0.1, 1.));
        let words = "Editing café.html";
        let light = |at: f32| -> Vec<f32> {
            let lights = lights(words, at, dim, lit);
            lights
                .iter()
                .map(|(_, style)| style.color.unwrap().l)
                .collect()
        };
        // Before it comes and after it has gone, every letter is dim.
        assert!(light(0.).iter().all(|l| (*l - 0.4).abs() < 0.001));
        assert!(light(1.).iter().all(|l| (*l - 0.4).abs() < 0.001));
        // Half way it is on the middle, and the ends are dim.
        let half = light(0.5);
        assert!((half[half.len() / 2] - 0.1).abs() < 0.02, "{half:?}");
        assert!((half[0] - 0.4).abs() < 0.001 && (half[half.len() - 1] - 0.4).abs() < 0.001);
        // A letter of more than one byte keeps its own range.
        let ranges = lights(words, 0.5, dim, lit);
        assert_eq!(ranges.len(), words.chars().count());
        assert!(
            ranges
                .iter()
                .all(|(range, _)| words.is_char_boundary(range.end))
        );
    }
}
