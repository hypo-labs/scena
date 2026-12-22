---
name: Scena Margin
description: The light and dark review interface for Scena.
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
  heading:
    fontFamily: "Fraunces, Georgia, serif"
    fontSize: "2.125rem"
    fontWeight: 550
    lineHeight: 1.05
    letterSpacing: "-0.025em"
  body:
    fontFamily: "Instrument Sans, system-ui, sans-serif"
    fontSize: "1rem"
    lineHeight: 1.5
  control:
    fontFamily: "Instrument Sans, system-ui, sans-serif"
    fontSize: "0.875rem"
    lineHeight: 1.42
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
  drawer-padding: "16px"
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
    backgroundColor: "{colors.panel}"
    rounded: "{rounded.surface}"
---

# Design System: Scena Margin

## Overview

The catalog has a 58 px header with the Scena symbol and destination. Below 681 px, use a 54 px header. The artifact fills the viewport. The reviewer can open a thread or write a comment in a panel at the lower right. A narrow viewport uses a bottom drawer.

See the [brandbook](docs/brand/readme.md) for logo use and the [review interface](docs/product/review-ui.md) for behavior.

## Colors

Papel uses off-white paper and espresso controls in light mode. Dark mode pairs warm graphite with peach controls. Keep the canvas grid quieter than the artwork. Use the dot tokens for the grid and the field border tokens for editable controls.

Use [the app palette](web/src/theme.css) for the canvas, catalog, reviews, and access dialogs. Match the [site palette](site/src/theme.css) across the home page, examples, and docs. Keep logos and artifact colors independent of the interface palette.

Offer **Automatic**, **Light**, and **Dark** in the header or under **Preview options** during a review. Start with **Automatic** and follow system changes while the page is open.

Use a blue outline, translucent fill, dark inset edge, and blue target label for Inspect. Give a verified passage a blue underline and a translucent fill while its desktop thread is open. Use the same colors in both themes so the marks read over light and dark artifacts. Use the shell's warm colors for pins, buttons, filters, and keyboard focus.

## Typography

Use Instrument Sans for 18 px desktop panel headings, 14 px controls, 15 px conversation text, and 12 px metadata. Use Fraunces for mobile panel, review dialog, catalog, and sign-in headings. Reserve rust italics for emphasis in catalog and sign-in headings. Forms use 16 px text. The bundled logo contains the only Recoleta lettering.

## Layout

Use a 26 × 22 px symbol in the catalog header. Pair the destination with an 18 px monitor, server or people icon. Only show a chevron when the user can change organizations. Align the search field with the center of the catalog heading. On narrow screens, put it below the heading. Gallery previews show the actual HTML at a 13:8 aspect ratio.

Center sign-in and administrator forms between the two ribbons. Use the full Scena logo above the heading. Keep account details visible when the administrator confirms access.

Center the expanded desktop toolbar 20 px from the bottom. Place the 342 px panel 22 px from the right and 84 px from the bottom. Allow space for safe-area insets and scroll long conversations inside the panel.

Canvas editing uses one centered dock for history, drawing tools, zoom and discussions. Use remembered split buttons with a mouse and one chooser per family with touch. At intermediate widths, move the zoom steps into Zoom presets. When a single row cannot fit, put the view controls in the upper row and the drawing tools below. Use 44 px touch targets and fit both rows in a 300 px dock on a 320 px phone. Put the remaining commands in Insert and More tools. Open an expandable bottom sheet on phones and anchored popovers on larger screens. Keep the selected tool visible and restore focus to the trigger after dismissal. On tablets, allow a scrolling tool rail on the left or right with view controls at the bottom.

Put object properties in Style and Arrange inspectors. Show controls that apply to the current selection, including mixed values. Keep the inspector clear of the dock. Make every command searchable and associate it with the relevant permission and shortcut. Keep navigation and board actions in More tools. Offer creation style and tool locking in the active tool family and More tools. Fit content into the area clear of the dock and open panels. Remember device preferences independently of board content.

Use one centered bottom toolbar for Canvas presentations. Show the current screen title and route position in the screen menu trigger, between the navigation arrows. Keep space for the toolbar while it is visible. Fullscreen and Hide controls maximize the artifact area. The 48 × 44 px chevron target brings the toolbar back.

At 850 px or less, keep the artifact edge to edge. Open the modal at 80% of the available viewport height, with 14 px top corners and a dimmed backdrop. Let the reviewer expand it. Fit it to the visible viewport when the software keyboard opens. Use the same drawer in short, coarse-pointer layouts.

Opening the desktop panel preserves the artifact’s viewport, scroll position, and interaction state. Measure outlines, pins, and selection actions in preview-local coordinates. Keep them clear of controls that overlap the preview.

## Elevation & Depth

Use a short shadow for the floating toolbar, desktop panel, menus, and selection action. Add a dimmed backdrop behind the phone drawer and name dialog.

## Shapes

Use rounded controls and circular pins. Use 13 px corners on the desktop toolbar and panel.

## Components

Use Lucide for review icons. Set the default icon size to 18 px with a 1.55 px stroke.

Put **Comment**, **Threads**, and **Preview options** in a floating toolbar. When a catalog is available, place the **All artifacts** grid icon first. Start with the toolbar collapsed on all screens, except when a link opens the Inbox. Center the 38 × 18 px chevron at the bottom of the safe area. Give it a 48 × 44 px hit area. Use a 44 px hit area for each control. **Comment** toggles Inspect. Draw the label near the best target and place the **Comment** action next to a text selection. Preserve native selection, including touch handles, and offer **Pick text** as a fallback.

When a standalone review has approved API destinations, show a globe and
**Connections Off** or **Connections On** beside the chevron. Keep it visible
when the toolbar is collapsed. The control and its panel float above the
artifact, which keeps its viewport. Use a compact panel above the dock on
larger screens and a bottom sheet at phone widths. List the exact approved
origins, explain that changing access reloads the artifact, and default the
remember checkbox to unchecked. Use 44 px hit areas for the actions and return
keyboard focus to the opening control after dismissal.

When the toolbar is open, show numbered pins for open threads with visible targets. Use a dashed ring for an approximate location. The Inbox provides search and the **Open** and **Resolved** filters. An underline identifies the selected filter.

Show the current attachment above the conversation. Show the original label or quote below it when the text differs. Set a quote inside a tinted box with a full border so it stays easy to distinguish from messages. The reply composer stays at the bottom where room allows. Put **Resolve** or **Reopen** and the thread menu in the header. Give **Post reply** its own row and keep it in place while disabled.

When the reviewer reveals a target, close the drawer and offer **Back to thread**. Restore focus to the visible toolbar control or the pin that opened the drawer. Display name and thread menus use the same palette and motion as the Inbox.

### Motion

Use 180 ms for hover feedback and 70 ms for a press. Expand the toolbar over 220 ms and collapse it over 140 ms. Fade the panel and conversation content independently. Use the measured rectangle immediately for locked targets, scrolling, and resizing. Allow up to 230 ms of travel between hover targets. Respect reduced motion.
