//! Scena Margin, as the app draws it. The values are those of `web/src/theme.css`
//! and `web/src/palette.css`.

use std::borrow::Cow;

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};

use gpui::{
    App, FontWeight, Global, Hsla, Pixels, SharedString, Window, WindowAppearance, rgb, rgba,
};
use gpui_component::{Theme, ThemeMode};
use serde::{Deserialize, Serialize};

const UI: &str = "Instrument Sans";
const HEADING: &str = "Fraunces";
/// Fraunces as it is cut for large type.
const DISPLAY: &str = "Fraunces Display";
/// What macOS sets its own windows in.
const SYSTEM: &str = ".SystemUIFont";

/// The sizes text can have, as a share of the designed one. ⌘+ and ⌘− step through them.
pub const SIZES: [f32; 8] = [0.85, 0.92, 1., 1.1, 1.2, 1.35, 1.5, 1.7];

// How text is set. Every view reads it while it draws, and none of them needs to be told.
static SCALE: AtomicU32 = AtomicU32::new(1f32.to_bits());
static BOLDER: AtomicBool = AtomicBool::new(false);
static PLAIN: AtomicBool = AtomicBool::new(false);

fn scale() -> f32 {
    f32::from_bits(SCALE.load(Ordering::Relaxed))
}

/// A length that grows with the text: type, and the room around it.
pub fn px(length: f32) -> Pixels {
    gpui::px(length * scale())
}

/// A length of the window itself, which the size of text does not change.
pub fn fixed(length: f32) -> Pixels {
    gpui::px(length)
}

/// A weight, one step heavier when the person asked for bolder text.
pub fn weight(weight: FontWeight) -> FontWeight {
    heavier(weight, BOLDER.load(Ordering::Relaxed))
}

fn heavier(weight: FontWeight, bolder: bool) -> FontWeight {
    match bolder {
        true => FontWeight((weight.0 + 100.).min(700.)),
        false => weight,
    }
}

pub fn ui_font() -> &'static str {
    if PLAIN.load(Ordering::Relaxed) {
        SYSTEM
    } else {
        UI
    }
}

/// The face of titles, and of the one large line when `large`.
pub fn heading_font(large: bool) -> &'static str {
    match (PLAIN.load(Ordering::Relaxed), large) {
        (true, _) => SYSTEM,
        (false, true) => DISPLAY,
        (false, false) => HEADING,
    }
}

/// The size after `size`, larger or smaller. None at either end.
pub fn step(size: f32, larger: bool) -> Option<f32> {
    let at = SIZES
        .iter()
        .position(|one| (one - size).abs() < 0.03)
        .unwrap_or(2);
    let next = if larger { at + 1 } else { at.checked_sub(1)? };
    SIZES.get(next).copied()
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Typeface {
    /// Instrument Sans and Fraunces, as Scena is drawn everywhere.
    #[default]
    Scena,
    /// The face of macOS, for those who read it more easily.
    System,
}

impl Typeface {
    pub const ALL: [Self; 2] = [Self::Scena, Self::System];

    pub fn name(self) -> &'static str {
        match self {
            Self::Scena => "Scena",
            Self::System => "System",
        }
    }
}

/// How the person wants text: what they chose, joined with what macOS says they need.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Reading {
    pub appearance: Appearance,
    pub size: f32,
    pub typeface: Typeface,
    pub bolder: bool,
    pub contrast: bool,
}

/// The sizes text is set in at 100%, after the text styles of macOS: Subheadline, Callout,
/// Body, Title 3, Title 2, Title 1 and Large Title. Every text in the app is one of these, so
/// that each step reads as a step and none sits between two.
///
/// What labels something, such as a badge, a key or a count.
pub const CAPTION: f32 = 11.;
/// What explains: a word under a setting, a section's name, when something happened.
pub const DETAIL: f32 = 12.;
/// Rows, controls, menus and settings. The size of the window's own text.
pub const BODY: f32 = 13.;
/// What is read at length: the conversation, and the name of a part of a page.
pub const READING: f32 = 15.;
/// The name of what is open, above it.
pub const PANEL: f32 = 17.;
/// The heading of a page or of a dialog.
pub const TITLE: f32 = 22.;
/// The heading of a screen.
pub const SCREEN: f32 = 28.;
/// The question the app opens with.
pub const OPENING: f32 = 38.;
/// How tall a row or a control with words is: the default size of a control on a Mac.
pub const CONTROL: f32 = 28.;

/// The face of code, of what a command printed and of a change: one that every Mac has.
pub const MONO: &str = "Menlo";

/// Corners of a control and of a surface.
pub const R_CONTROL: f32 = 9.;
pub const R_SURFACE: f32 = 13.;

/// Cut by `assets/fonts/build.py` from the variable fonts of the web app.
const FONTS: [&[u8]; 10] = [
    include_bytes!("../assets/fonts/instrument-sans-400.ttf"),
    include_bytes!("../assets/fonts/instrument-sans-400-italic.ttf"),
    include_bytes!("../assets/fonts/instrument-sans-500.ttf"),
    include_bytes!("../assets/fonts/instrument-sans-600.ttf"),
    include_bytes!("../assets/fonts/instrument-sans-700.ttf"),
    include_bytes!("../assets/fonts/fraunces-500.ttf"),
    include_bytes!("../assets/fonts/fraunces-600.ttf"),
    include_bytes!("../assets/fonts/fraunces-display-500.ttf"),
    include_bytes!("../assets/fonts/fraunces-display-600.ttf"),
    include_bytes!("../assets/fonts/fraunces-display-500-italic.ttf"),
];

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Appearance {
    #[default]
    System,
    Light,
    Dark,
}

impl Appearance {
    pub const ALL: [Self; 3] = [Self::System, Self::Light, Self::Dark];

    pub fn name(self) -> &'static str {
        match self {
            Self::System => "System",
            Self::Light => "Light",
            Self::Dark => "Dark",
        }
    }

    fn dark(self, system: WindowAppearance) -> bool {
        match self {
            Self::System => {
                matches!(
                    system,
                    WindowAppearance::Dark | WindowAppearance::VibrantDark
                )
            }
            Self::Light => false,
            Self::Dark => true,
        }
    }
}

/// The colors, by what they are for.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Margin {
    pub dark: bool,
    pub paper: Hsla,
    pub heading: Hsla,
    pub rust: Hsla,
    pub frame: Hsla,
    pub panel: Hsla,
    pub field: Hsla,
    pub border: Hsla,
    pub field_border: Hsla,
    pub focus: Hsla,
    pub ink: Hsla,
    pub muted: Hsla,
    pub action: Hsla,
    pub on_action: Hsla,
    pub action_hover: Hsla,
    pub action_pressed: Hsla,
    pub hover: Hsla,
    pub active: Hsla,
    pub pressed: Hsla,
    pub selection: Hsla,
}

impl Global for Margin {}

impl Margin {
    /// The green of something alive: an agent that is present, a link that holds. Quiet on
    /// either paper.
    /// What was taken away, in a change: the danger red of the web app.
    pub fn gone(&self) -> Hsla {
        Hsla::from(rgb(if self.dark { 0xffab96 } else { 0x9d3122 }))
    }

    pub fn alive(&self) -> Hsla {
        match self.dark {
            true => gpui::hsla(140. / 360., 0.36, 0.58, 1.),
            false => gpui::hsla(140. / 360., 0.42, 0.36, 1.),
        }
    }

    /// With `contrast`, lines are as dark as those of fields and quiet text is ink.
    pub fn of(dark: bool, contrast: bool) -> Self {
        let m = Self::plain(dark);
        match contrast {
            true => Self {
                border: m.field_border,
                field_border: m.ink,
                muted: m.ink,
                rust: m.focus,
                ..m
            },
            false => m,
        }
    }

    fn plain(dark: bool) -> Self {
        let c = |light: u32, night: u32| Hsla::from(rgb(if dark { night } else { light }));
        Self {
            dark,
            paper: c(0xfaf9f6, 0x211e1b),
            heading: c(0x382820, 0xf5ebe2),
            rust: c(0xae421e, 0xf1b18d),
            frame: c(0xeeece7, 0x191715),
            panel: c(0xf6f4ef, 0x2e2925),
            field: c(0xffffff, 0x231f1c),
            border: c(0xded9d0, 0x50463f),
            field_border: c(0x96887c, 0x948477),
            focus: c(0x8d4a27, 0xf1b88a),
            ink: c(0x382820, 0xf5ebe2),
            muted: c(0x705e52, 0xcdbfb2),
            action: c(0x593628, 0xf1b18d),
            on_action: c(0xfffaf4, 0x321d13),
            action_hover: c(0x48291d, 0xf6c5a8),
            action_pressed: c(0x3d2116, 0xf9d4be),
            hover: c(0xeeeae3, 0x3a3430),
            active: c(0xe7e1d8, 0x443c36),
            pressed: c(0xe4ddd4, 0x534840),
            selection: c(0xefcfad, 0x563625),
        }
    }
}

/// The colors in use.
pub fn margin(cx: &App) -> Margin {
    *cx.global::<Margin>()
}

pub fn load_fonts(cx: &App) -> anyhow::Result<()> {
    cx.text_system().add_fonts(FONTS.map(Cow::Borrowed).into())
}

/// Dresses the app, and the controls of gpui-component with it.
pub fn wear(reading: Reading, window: &mut Window, cx: &mut App) {
    let dark = reading.appearance.dark(window.appearance());
    let size = reading.size.clamp(SIZES[0], SIZES[SIZES.len() - 1]);
    let set = (
        size.to_bits(),
        reading.bolder,
        reading.typeface == Typeface::System,
    );
    let was = (
        SCALE.swap(set.0, Ordering::Relaxed),
        BOLDER.swap(set.1, Ordering::Relaxed),
        PLAIN.swap(set.2, Ordering::Relaxed),
    );
    // What the controls measure in rems grows with the rest.
    window.set_rem_size(gpui::px(16. * size));
    dress(dark, reading.contrast, set != was, cx);
    if set != was {
        window.refresh();
    }
}

pub fn dress(dark: bool, contrast: bool, again: bool, cx: &mut App) {
    let m = Margin::of(dark, contrast);
    if cx.try_global::<Margin>() == Some(&m) && !again {
        return;
    }
    cx.set_global(m);
    Theme::change(
        if dark {
            ThemeMode::Dark
        } else {
            ThemeMode::Light
        },
        None,
        cx,
    );
    Theme::update(cx, |theme| {
        theme.font_family = SharedString::from(ui_font());
        theme.font_size = px(BODY);
        theme.radius = px(R_CONTROL);
        theme.radius_lg = px(R_SURFACE);
        let c = &mut theme.colors;
        c.background = m.paper;
        c.foreground = m.ink;
        c.border = m.border;
        c.input = m.field_border;
        c.ring = m.focus;
        c.caret = m.ink;
        c.selection = m.selection;
        c.muted = m.active;
        c.muted_foreground = m.muted;
        c.accent = m.active;
        c.accent_foreground = m.ink;
        c.popover = m.panel;
        c.popover_foreground = m.ink;
        (c.primary, c.primary_hover) = (m.action, m.action_hover);
        (c.primary_active, c.primary_foreground) = (m.action_pressed, m.on_action);
        (c.button_primary, c.button_primary_hover) = (m.action, m.action_hover);
        (c.button_primary_active, c.button_primary_foreground) = (m.action_pressed, m.on_action);
        (c.secondary, c.secondary_hover) = (m.active, m.hover);
        (c.secondary_active, c.secondary_foreground) = (m.pressed, m.ink);
        (c.link, c.link_hover, c.link_active) = (m.rust, m.focus, m.focus);
        (c.switch, c.switch_thumb) = (m.pressed, m.field);
        (c.list, c.list_hover, c.list_active) = (m.panel, m.hover, m.active);
        c.scrollbar_thumb = m.field_border.opacity(0.5);
        c.scrollbar_thumb_hover = m.field_border;
    });
}

/// The short shadow under what floats.
pub fn lift(m: Margin) -> Vec<gpui::BoxShadow> {
    let (color, blur) = if m.dark {
        (0x100a0864, 16.)
    } else {
        (0x21171126, 14.)
    };
    vec![gpui::BoxShadow {
        color: rgba(color).into(),
        offset: gpui::point(fixed(0.), fixed(4.)),
        blur_radius: fixed(blur),
        spread_radius: fixed(0.),
        inset: false,
    }]
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::Rgba;

    fn contrast(a: Hsla, b: Hsla) -> f32 {
        let light = |c: Hsla| {
            let c = Rgba::from(c);
            let f = |v: f32| {
                if v <= 0.04045 {
                    v / 12.92
                } else {
                    ((v + 0.055) / 1.055).powf(2.4)
                }
            };
            0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b) + 0.05
        };
        let (a, b) = (light(a), light(b));
        a.max(b) / a.min(b)
    }

    #[test]
    fn text_is_readable_on_every_surface() {
        for (dark, more) in [(false, false), (true, false), (false, true), (true, true)] {
            let m = Margin::of(dark, more);
            for ground in [m.paper, m.panel, m.field, m.frame, m.active] {
                assert!(contrast(m.ink, ground) > 7., "ink, dark {dark}");
                assert!(contrast(m.muted, ground) > 4.5, "muted, dark {dark}");
            }
            assert!(contrast(m.on_action, m.action) > 4.5);
            assert!(contrast(m.rust, m.paper) > 4.5);
        }
    }

    /// The app copies the colors of the web app and reads a few marks of its pages. When the
    /// web app changes one of them this fails, and says what to bring over.
    #[test]
    fn the_web_app_still_has_what_the_app_copies_and_reads() {
        let web = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../web");
        let read = |file: &str| {
            std::fs::read_to_string(web.join(file)).unwrap_or_else(|_| panic!("{file} is gone"))
        };
        // The colors a page can show before the app loads are in a file of their own.
        let css = (read("src/theme.css") + &read("src/palette.css")).to_lowercase();
        for dark in [false, true] {
            let m = Margin::plain(dark);
            let named = [
                ("paper", m.paper),
                ("heading", m.heading),
                ("rust", m.rust),
                ("frame", m.frame),
                ("panel", m.panel),
                ("field", m.field),
                ("border", m.border),
                ("ink", m.ink),
                ("muted", m.muted),
                ("action", m.action),
                ("hover", m.hover),
                ("active", m.active),
                ("pressed", m.pressed),
            ];
            for (name, color) in named {
                let c = Rgba::from(color);
                let part = |v: f32| (v * 255.).round() as u8;
                let hex = format!("#{:02x}{:02x}{:02x}", part(c.r), part(c.g), part(c.b));
                assert!(
                    css.contains(&hex),
                    "{name} {hex} (dark {dark}) is not in theme.css or palette.css"
                );
            }
        }
        // What `page.js` and `page.rs` look for in a page of Scena.
        for (file, mark) in [
            ("index.html", "id=\"root\""),
            ("src/ui/opening.tsx", "app-opening"),
            ("src/canvas/canvas-app.tsx", "data-selected"),
            ("src/canvas/canvas-app.tsx", "data-object"),
            ("src/canvas/canvas-app.tsx", "data-kind"),
            ("src/canvas/canvas-dock.tsx", "data-command={id}"),
            ("src/canvas/canvas-dock.tsx", "id=\"fit\""),
            ("src/ui/review-theme.tsx", "'scena/review-theme'"),
            // What tells the app that Home lists something else.
            ("src/catalog/catalog-app.tsx", "catalog-main"),
            ("src/catalog/catalog-app.tsx", "catalog-search"),
            (
                "src/catalog/artifact-item.tsx",
                "className=\"catalog-title\"",
            ),
            ("src/catalog/canvas-item.tsx", "className=\"catalog-title\""),
        ] {
            assert!(
                read(file).contains(mark),
                "{mark} is no longer in web/{file}"
            );
        }
        for font in ["instrument-sans", "fraunces", "fraunces-italic"] {
            assert!(
                web.join(format!("src/assets/{font}.woff2")).exists(),
                "{font}"
            );
        }
    }

    #[test]
    fn sizes_step_between_their_ends() {
        assert_eq!(step(1., true), Some(1.1));
        assert_eq!(step(1., false), Some(0.92));
        assert_eq!(step(1.7, true), None);
        assert_eq!(step(0.85, false), None);
        // A size written by hand lands on the designed one.
        assert_eq!(step(1.01, true), Some(1.1));
    }

    #[test]
    fn bolder_text_never_leaves_the_weights_there_are() {
        assert_eq!(heavier(FontWeight::NORMAL, true), FontWeight::MEDIUM);
        assert_eq!(heavier(FontWeight::BOLD, true), FontWeight::BOLD);
        assert_eq!(heavier(FontWeight::NORMAL, false), FontWeight::NORMAL);
    }
}
