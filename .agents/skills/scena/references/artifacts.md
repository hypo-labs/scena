# Create or open an artifact

Identify the audience and the decision or interaction the artifact needs to support.
Use the [document starter](../assets/document/index.html) for a memo or brief.
Use the [interactive starter](../assets/interactive/index.html) to explain a sequence or rehearse a decision.
Use the [inline starter](../assets/inline/index.html) for comparisons inside a chat preview. Use radio buttons, checkboxes, CSS and details for local interactions.
Copy the chosen starter into an author-chosen path before editing it.
You can also open an existing standalone HTML file or write one from scratch.

Keep the artifact in one UTF-8 HTML file, up to 5 MiB. Inline its CSS and JavaScript.
Use inline SVG or embedded data URLs for assets. Keep scripts and stylesheets self-contained.
Use native controls and test the main interaction from a copied file with the browser offline.
For an optional review anchor, give the target a unique `id` and `data-scena-anchor`.
Keep the ID across revisions while it refers to the same target.

For a canvas deck or prototype, use `scena canvas add` for each HTML screen and
`scena canvas connect` to define directed transitions between placements. The
canvas **Present** action follows these connections. To make a control inside
an artifact advance during presentation, use a native button with
`data-scena-navigate="next"` when there is one outgoing connection. For a
branch, set the attribute to the destination placement's `object_id` from
`scena canvas add` or its object `id` from `scena canvas show`. Use `id:next` for
a placement named `next`. Keep the destination connected. The player checks
the current graph before advancing. Update explicit IDs when a board is
reconstructed with new placements.
