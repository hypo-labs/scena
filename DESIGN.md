---
name: Scena Margin
description: Shared styles for Scena reviews, canvases, the catalog and the public site.
colors:
  dot: "#d1cdc5"
  dark-dot: "#49413a"
  paper: "#faf9f6"
  heading: "#382820"
  rust: "#ae421e"
  dark-paper: "#211e1b"
  dark-heading: "#f5ebe2"
  dark-rust: "#f1b18d"
  frame: "#eeece7"
  panel: "#f6f4ef"
  field: "#ffffff"
  border: "#ded9d0"
  field-border: "#96887c"
  ink: "#382820"
  muted: "#705e52"
  action: "#593628"
  on-action: "#fffaf4"
  active: "#e7e1d8"
  focus: "#8d4a27"
  dark-frame: "#191715"
  dark-panel: "#2e2925"
  dark-field: "#231f1c"
  dark-border: "#50463f"
  dark-field-border: "#948477"
  dark-ink: "#f5ebe2"
  dark-muted: "#cdbfb2"
  dark-action: "#f1b18d"
  dark-on-action: "#321d13"
  dark-active: "#443c36"
  dark-focus: "#f1b88a"
  inspect-outline: "#3079ef"
  inspect-fill: "#4388fc22"
  inspect-label: "#164fae"
  inspect-label-ink: "#ffffff"
typography:
  panel-heading:
    fontFamily: "Instrument Sans, system-ui, sans-serif"
    fontSize: "1.125rem"
    fontWeight: 650
    lineHeight: 1.15
    letterSpacing: "-0.025em"
  dialog-heading:
    fontFamily: "Fraunces, Georgia, serif"
    fontSize: "1.65rem"
    fontWeight: 550
    lineHeight: 1.12
    letterSpacing: "-0.025em"
  body:
    fontFamily: "Instrument Sans, system-ui, sans-serif"
    fontSize: "1rem"
    lineHeight: 1.5
  control:
    fontFamily: "Instrument Sans, system-ui, sans-serif"
    fontSize: "0.875rem"
  conversation:
    fontFamily: "Instrument Sans, system-ui, sans-serif"
    fontSize: "0.9375rem"
    lineHeight: 1.44
  quote:
    fontFamily: "Instrument Sans, system-ui, sans-serif"
    fontSize: "0.875rem"
  metadata:
    fontFamily: "Instrument Sans, system-ui, sans-serif"
    fontSize: "0.75rem"
rounded:
  control: "9px"
  surface: "13px"
  phone-drawer: "14px"
spacing:
  desktop-toolbar-bottom: "20px"
  desktop-panel-right: "22px"
  desktop-panel-bottom: "84px"
  desktop-panel-gutter: "16px"
  phone-drawer-gutter: "20px"
components:
  button:
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
  button-primary:
    backgroundColor: "{colors.action}"
    textColor: "{colors.on-action}"
    rounded: "{rounded.control}"
  comment-field:
    backgroundColor: "{colors.field}"
    rounded: "{rounded.control}"
  review-toolbar:
    backgroundColor: "{colors.panel}"
    rounded: "{rounded.surface}"
  thread-panel:
    width: "342px"
    backgroundColor: "{colors.panel}"
    rounded: "{rounded.surface}"
---

# Design System: Scena Margin

## Overview

When a reviewer opens the Inbox over a diagram, the diagram stays in place. Float the review controls over the artifact so it keeps its viewport, scroll position and theme.

Use the [brandbook](docs/brand/readme.md) for logos and covers.

## Colors

The [app](web/src/theme.css) and [public site](site/src/theme.css) pair off-white paper with espresso actions in light mode. Dark mode uses warm graphite and peach. Keep the canvas dots faint and give editable fields a stronger border than panels.

Use blue for the target outline, label and translucent fill over the artifact. Underline selected passages. Check these marks on both light and dark artifacts. Pins and keyboard focus use the app palette.

## Typography

| Surface | Type |
| --- | --- |
| Review | Use Instrument Sans for desktop panel headings, controls and conversations. Use Fraunces for dialog headings and phone drawer titles. |
| [Canvas](web/src/canvas/canvas.css) | Set the board title in Fraunces at 1.1rem, or 1rem on narrow screens. Use Instrument Sans for controls. |
| [Catalog](web/src/catalog/catalog-app.tsx) and [sign-in](web/src/access/gate.css) | Use Fraunces with rust italics for emphasis. Catalog titles scale from 2.625rem to 3.5rem. |
| [Desktop app](app/src/theme.rs) | Use Fraunces for the opening question, the title of what is open and Settings. Use Instrument Sans for the sidebar, controls and conversation. |
| [Public site](site/fonts.css) | Use Fraunces for display headings and DM Sans for body text and controls. |

## Layout

Home uses a 58 px header, or 54 px at widths up to 680 px, plus the top safe area. Pair the 26 × 22 px Scena symbol with an 18 px monitor, server or people icon for the destination. Show a chevron only when the user can switch organizations.

At widths up to 620 px, split the search field’s width between **Import HTML** and **New canvas**. Keep a 12 px gap and a minimum height of 44 px. Support touch, keyboard and file drops in the import dialog.

Use one loading screen while the editor and canvas data load. Delay the Scena logo and progress indicator by 160 ms so fast loads skip them.

Center the review toolbar at the bottom. On desktop, anchor the panel at the lower right and scroll the conversation inside it. Keep the reply field in reach.

At widths up to 850 px, open the Inbox in a bottom drawer at 80% of the visible height. Use the same layout on coarse-pointer screens up to 500 px tall. Fit the drawer to the visible viewport when the keyboard opens. Respect safe areas.

Keep the active tool visible in the [canvas dock](web/src/canvas/canvas-dock.tsx). On narrow screens, put view controls above the drawing tools. On tablets, the tools can move to a side rail. Keep inspectors clear of the dock.

In [presentations](web/src/canvas/presentation.css), reserve space below the artifact for the centered toolbar while it's visible.

In the [desktop app](app/src/ui/shell.rs), center the conversation until something is open, then move it beside the work. In zen mode, show only the work. Float the conversation at the lower right when the user asks for it. Let the user resize the sidebar and the conversation by their edge. Resist beyond the least and the most width, and put the panel away when the edge is let go well under the least. Scale all text and its spacing together with the text size the user chose.

## Elevation & Depth

Use a short shadow under floating controls and panels. Dim the artifact behind a modal drawer. Leave the target sharp while its conversation is open.

## Shapes

Round controls and give panels a larger radius. Round only the top corners of a partial-height drawer. Use circular pins with a dashed ring for approximate locations.

## Components

[Review buttons](web/src/ui/review-controls.tsx) have a 32 px minimum target and 16 px Lucide icons with a 1.7 stroke. On touch devices, use 44 px targets and 18 px icons. Keep the 48 × 44 px hit area around the collapsed toolbar chevron.

Use the crosshair for **Pick element** and the comment icon for **Comment** on selected text. Move the outline immediately during scrolling and resizing. Animate travel only between hover targets and respect reduced motion.
