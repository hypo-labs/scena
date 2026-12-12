# ADR 0009: Margin review interface

Status: Accepted

A reviewer on desktop needs to keep both the artifact and its discussion in view. Margin places the conversation over the lower-right corner of the artifact and keeps the bottom toolbar. This updates the visual design and desktop layout from [ADR 0007](0007-neutral-inbox-review-interface.md).

Apply the [Margin design tokens](../../../DESIGN.md) to the review and hosted catalog. Use Fraunces for headings, Instrument Sans for text and controls, and the approved Scena logo in the hosted catalog. Use blue for the Inspect overlay over any artifact palette.

Keep one sandboxed iframe when the panel or light and dark theme changes. The frame keeps its own color-scheme preference. Measure selections and pins in preview-local coordinates. Let the artifact handle the resize when the side panel opens.

On narrow and short touch layouts, keep the modal drawer so the artifact can use the full viewport width. The Inbox, thread routes, and review permissions stay shared across layouts and themes. Give the artifact the full viewport on both layouts. Provide a collapsible toolbar with one Comment toggle. Keep theme and revision details in Preview options. Local and private network reviewers can choose a theme per browser origin. Authenticated reviews follow the system theme. [Review interface](../../product/review-ui.md)
