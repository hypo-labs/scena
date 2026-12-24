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
  pressed: "#e4ddd4"
  success: "#35664c"
  danger: "#9d3122"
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
  dark-pressed: "#534840"
  dark-success: "#a6cfb4"
  dark-danger: "#ffab96"
  dark-focus: "#f1b88a"
  inspect-outline: "#3079ef"
  inspect-fill: "#4388fc22"
  inspect-label: "#164fae"
  inspect-label-ink: "#ffffff"
typography:
  display:
    fontFamily: "Fraunces, Georgia, serif"
    fontSize: "clamp(2.625rem, 4vw, 3.5rem)"
    fontWeight: 500
    lineHeight: 1.08
    letterSpacing: "-0.04em"
  section-heading:
    fontFamily: "Instrument Sans, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 650
    lineHeight: 1.25
    letterSpacing: "-0.025em"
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
  detail:
    fontFamily: "Instrument Sans, system-ui, sans-serif"
    fontSize: "0.8125rem"
    lineHeight: 1.44
  metadata:
    fontFamily: "Instrument Sans, system-ui, sans-serif"
    fontSize: "0.75rem"
rounded:
  control: "9px"
  surface: "13px"
  phone-drawer: "14px"
spacing:
  dialog-gutter: "20px"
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

The [shared palette](web/src/palette.css) also runs in the local launcher, the CLI sign-in page and the external embed prompt. These pages follow the system theme. Keep the palette self-contained so they can render without a stylesheet request.

Use the danger color for errors and destructive menu items. Check small text against its actual background in both themes. The [contrast test](web/e2e/theme.spec.ts) requires at least 4.5 to 1, including on pressed buttons.

Use blue for the target outline, label and translucent fill over the artifact. Underline selected passages. Check these marks on both light and dark artifacts. Pins and keyboard focus use the app palette.

## Typography

| Surface | Type |
| --- | --- |
| Reviews and canvases | Set desktop panel titles in Instrument Sans at 18 px. Use Fraunces for dialog headings, empty states and phone drawer titles. Keep short section headings at 16 px in Instrument Sans. |
| [Canvas](web/src/canvas/canvas.css) | Set the board title in Fraunces at 1.1rem, or 1rem on narrow screens. Use Instrument Sans for controls. |
| [Catalog](web/src/catalog/catalog-app.tsx) and Administration | Scale the page title from 2.625rem to 3.5rem in Fraunces. On narrow screens, allow a smaller Administration title to keep **Invite** beside it. |
| [Sign-in](web/src/access/gate.css) | Set the heading in Fraunces at 2.75rem, or 2.25rem on narrow screens. Use rust italics for emphasis. |
| [Public site](site/fonts.css) | Use Fraunces for display headings and DM Sans for body text and controls. |

Use the [app type scale](web/src/theme.css) for menus, controls and conversations. At the default browser size, metadata uses 12 px and supporting details use 13 px. Set labels, menu items and quotes at 14 px. Use 15 px for messages and 16 px for body text. Preserve the fonts and sizes authors choose for drawings and embedded HTML.

## Layout

Leave 20 px inside dialogs. Use 8 px between related actions, 12 px between messages and 16 px between form sections. Increase the space between messages to 20 px in the phone drawer.

Home uses a 58 px header, or 54 px at widths up to 680 px, plus the top safe area. Pair the 26 × 22 px Scena symbol with an 18 px monitor, server or people icon for the destination. Show a chevron only when the user can switch organizations.

At widths up to 620 px, split the search field’s width between **Import HTML** and **New canvas**. Keep a 12 px gap and a minimum height of 44 px. Support touch, keyboard and file drops in the import dialog.

Use one loading screen while the editor and canvas data load. Delay the Scena logo and progress indicator by 160 ms so fast loads skip them.

Center the review toolbar at the bottom. On desktop, anchor the panel at the lower right and scroll the conversation inside it. Keep the reply field in reach.

At widths up to 850 px, open the Inbox in a bottom drawer at 80% of the visible height. Use the same layout on coarse-pointer screens up to 500 px tall. Fit the drawer to the visible viewport when the keyboard opens. Respect safe areas.

Keep the active tool visible in the [canvas dock](web/src/canvas/canvas-dock.tsx). On narrow screens, put view controls above the drawing tools. On tablets, the tools can move to a side rail. Keep inspectors clear of the dock.

In [presentations](web/src/canvas/presentation.css), reserve space below the artifact for the centered toolbar while it's visible.

## Elevation & Depth

Use a short shadow under floating controls and panels. Dim the artifact behind a modal drawer. Leave the target sharp while its conversation is open.

## Shapes

Use a 9 px radius for buttons, fields, switches and menu items. This includes sign-in links, the account button and the buttons for following collaborators. Cards, menus, toolbars and floating panels use 13 px. Round only the top corners of a partial-height drawer to 14 px. A full-screen drawer has square corners.

Keep pins, status dots and avatars in conversations circular. Use a dashed ring for approximate pin locations. Preserve the shapes of drawing handles and the artwork inside each preview.

## Components

Use the [shared button styles](web/src/ui/review-controls.tsx) across the app. Give each button a minimum target of 32 × 32 px and use 16 px Lucide icons with a 1.7 stroke. On touch devices, increase the target to at least 44 × 44 px and icons to 18 px. Keep the 48 × 44 px hit area around the collapsed toolbar chevron.

Use a 1 px border for panels and outlined buttons. Give editable fields the stronger field border. Show a 2 px outline on keyboard focus. On a filled primary button, match the outline to the label so it stays visible against the fill.

Use the pointer inside a dashed square for **Select element** and the comment icon for **Comment** on selected text. Move the outline immediately during scrolling and resizing. Animate travel only between hover targets and respect reduced motion.
