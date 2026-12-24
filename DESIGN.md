---
name: Scena Margin
description: Scena's visual language, interaction patterns and web design tokens.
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
  hover: "#eeeae3"
  primary-hover: "#48291d"
  primary-pressed: "#3d2116"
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
  dark-hover: "#3a3430"
  dark-primary-hover: "#f6c5a8"
  dark-primary-pressed: "#f9d4be"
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
  button-surface:
    backgroundColor: "{colors.panel}"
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

Scena Margin defines how the interface looks and behaves across platforms. The measurements and tokens here describe the web app. For native desktop and mobile clients, use the platform's controls, text scaling and keyboard shortcuts. Keep the same action names and outcomes.

Use the [brandbook](docs/brand/readme.md) for logos and covers. Authors control the appearance of their HTML and drawings.

## Colors

The [app](web/src/theme.css) and [public site](site/src/theme.css) pair off-white paper with espresso actions in light mode. Dark mode uses warm graphite and peach. **Automatic** follows the system theme. A reviewer can change the app theme without recoloring the artifact.

| Role | Where to use it |
| --- | --- |
| `paper`, `frame` | Use paper for Home and the canvas. Keep the canvas dots faint. Frame surrounds the preview in a presentation. |
| `panel`, `border` | Group controls in toolbars, menus and panels. Use a 1 px border. |
| `field`, `field-border` | Give editable fields a stronger boundary than the surrounding panel. |
| `ink`, `muted` | Use ink for labels and messages. Use muted for timestamps, counts and hints. |
| `action`, `on-action` | Pair the main action's fill with its label and icon. Keep that pairing when its menu opens. |
| `danger` | Mark destructive menu items and errors. Name the action or explain the error in text. |

The [shared palette](web/src/palette.css) also runs in the local launcher, the CLI sign-in page and the external embed prompt. These pages follow the system theme. Keep the palette self-contained so they can render without a stylesheet request.

Check small text against its actual background in both themes. The [contrast test](web/e2e/theme.spec.ts) requires at least 4.5 to 1, including on pressed buttons.

Use blue for the target outline, label and translucent fill over the artifact. Underline selected passages. Check these marks on both light and dark artifacts. Pins and keyboard focus use the app palette.

## Typography

| Surface | Type |
| --- | --- |
| Reviews and canvases | Set desktop panel titles in Instrument Sans at 18 px. Use Fraunces for dialog headings, empty states and phone drawer titles. Keep short section headings at 16 px in Instrument Sans. |
| [Canvas](web/src/canvas/canvas.css) | Set the canvas title in Fraunces at 1.1rem, or 1rem on narrow screens. Use Instrument Sans for controls. |
| [Home](web/src/catalog/catalog-app.tsx) and Administration | Scale the page title from 2.625rem to 3.5rem in Fraunces. On narrow screens, allow a smaller Administration title to keep **Invite** beside it. |
| [Sign-in](web/src/access/gate.css) | Set the heading in Fraunces at 2.75rem, or 2.25rem on narrow screens. Use rust italics for emphasis. |
| [Desktop app](app/src/theme.rs) | Use Fraunces for the opening question, the title of what is open and the headings of screens. Use Instrument Sans for the sidebar, controls and conversation. Set text in the sizes of macOS: 11, 12 and 13 pt for controls and rows, 15 pt for the conversation, and 17, 22 and 28 pt for titles. |
| [Public site](site/fonts.css) | Use Fraunces for display headings and DM Sans for body text and controls. |

Use the [app type scale](web/src/theme.css) for menus, controls and conversations. At the default browser size, metadata uses 12 px and supporting details use 13 px. Set labels, menu items and quotes at 14 px. Use 15 px for messages and 16 px for body text. Let labels wrap and action rows grow when people increase text size.

## Layout

Choose the layout by available space and the hit area by input method. A wide tablet can use the desktop panel with touch targets. A narrow window still needs keyboard navigation.

When a window shrinks or a device rotates, keep the selected tool, open thread and draft. On a native client, the Inbox can move from a floating panel to a bottom sheet. Use the platform's dismissal gesture and keep the reply field above the keyboard.

Leave 20 px inside dialogs. Use 8 px between related actions, 12 px between messages and 16 px between form sections. Increase the space between messages to 20 px in the phone drawer.

### Home

Home uses a 58 px header, or 54 px at widths up to 680 px, plus the top safe area. Pair the 26 × 22 px Scena symbol with an 18 px monitor, server or people icon for the destination. Show a chevron only when the user can switch organizations.

At widths up to 620 px, split the search field's width between **Import HTML** and **New canvas**. Keep a 12 px gap and a minimum height of 44 px. Support touch, keyboard and file drops in the import dialog.

### Review and canvas

Use one loading screen while the editor and canvas data load. Delay the Scena logo and progress indicator by 160 ms so fast loads skip them.

Center the review toolbar at the bottom. On phones, use a 48 px high **Review** button with the Scena symbol and a chevron. Expand it into a row of icons. Keep the desktop labels. Put Collapse first, followed by Comment, Threads, Share when permitted, Notifications when available, and More.

On phones, put **Hide controls** in the More menu. Explain how to restore the controls before hiding them. With motion access, a shake hides or shows the controls. A one-second press on the preview restores them even without motion access.

On desktop, anchor the 342 px panel at the lower right and scroll the conversation inside it. Keep the reply field in reach.

At widths up to 850 px, open the Inbox in a bottom drawer at 80% of the visible height. Use the same layout on coarse-pointer screens up to 500 px tall. Fit the drawer to the visible viewport when the keyboard opens. Respect safe areas.

Keep the active tool visible in the [canvas dock](web/src/canvas/canvas-dock.tsx). On narrow screens, put view controls above the drawing tools. On tablets, the tools can move to a side rail. Keep inspectors clear of the dock.

In [presentations](web/src/canvas/presentation.css), reserve space below the artifact for the centered toolbar while it's visible.

In the [desktop app](app/src/ui/shell.rs), center the conversation until something is open, then move it beside the work. In zen mode, show only the work. Float the conversation at the lower right when the user asks for it. Let the user resize the sidebar and the conversation by their edge. Resist beyond the least and the most width, and put the panel away when the edge is let go well under the least. Scale all text and its spacing together with the text size the user chose.

## Elevation & Depth

Use a short shadow under floating controls and panels. Keep the artifact interactive around a nonmodal panel. Dim it behind a modal drawer and keep focus inside. Leave the target sharp while its conversation is open. On dismissal, return focus to the control that opened the overlay if it still exists.

## Shapes

Use a 9 px radius for buttons, fields, switches and menu items. This includes sign-in links, the account button and the buttons for following collaborators. Cards, menus, toolbars and floating panels use 13 px. Round only the top corners of a partial-height drawer to 14 px. A full-screen drawer has square corners.

Keep pins, status dots and avatars in conversations circular. Use a dashed ring for approximate pin locations. Preserve the shapes of drawing handles and the artwork inside each preview.

## Components

### Actions and fields

Use [shared controls](web/src/ui/controls.tsx) across the app. Choose a primary button for the main action, such as **Post reply**. Use an outlined surface button for an alternative like **Preview** beside **Download**. A ghost button has a transparent background and fits a toolbar or a **Cancel** action.

Compact buttons have a minimum target of 32 × 32 px and use 16 px Lucide icons with a 1.7 stroke. Form buttons align with 44 px fields. On touch devices, increase button targets to at least 44 × 44 px and icons to 18 px. Keep the 48 × 44 px hit area around the collapsed desktop toolbar chevron. Give icon buttons an accessible name even when the toolbar hides the label.

Use a labeled field for text and a select for a choice of values. A filter in Home can put the select over a custom label. Keep the focus indicator visible around the whole control.

Group related commands in a [menu](web/src/ui/menu.tsx). Leave 8 px between the icon and label. Show a checkmark beside the current theme so reviewers can tell which option they chose as they move focus.

### Interaction states

| State | Feedback |
| --- | --- |
| Hover | Highlight available actions with `hover` or `primary-hover`. Keep commands accessible by keyboard and touch. |
| Press | Use `pressed` or `primary-pressed` until release. Keep `on-action` for the primary label and icon. |
| Selected or expanded | Keep the `active` fill on **Comment** while picking in a standalone review and on **Threads** while the Inbox is open. Expose the state to assistive technology. Underline the current Inbox filter. |
| Keyboard focus | Draw a 2 px outline even when the control is selected. Match the outline to the label on a filled primary button. |
| Disabled | Mute the label and suppress hover and press feedback. Explain any input the user needs to correct beside the field. |

### Replies and destructive actions

While posting a [reply](web/src/threads/reply-composer.tsx), show **Posting reply…** and prevent duplicate submissions. If Scena can't confirm the post, keep the draft and offer **Retry reply**. Announce the result to screen readers.

For [deletion](web/src/ui/delete-resource.tsx), name the item and say what Scena removes and what it keeps. Focus **Cancel** first. Label the confirmation **Delete artifact** or **Delete canvas**.

### Inspection and motion

Use the speech bubble with a plus sign for **Comment** in standalone reviews. Keep the dashed square and pointer for **Select element** on a canvas. Move the outline immediately during scrolling and resizing. Animate travel only between hover targets.

On the web, allow 180 ms for control feedback, 220 ms to reveal a dialog and 140 ms to dismiss it. With reduced motion, show the final state immediately. Keep focus and selection visible throughout.
