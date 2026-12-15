# Artifacts

An artifact is the HTML your reader opens to read a proposal, explore a diagram, or try a prototype. Scena can open a file you already have or one your agent creates for the review.

## Choose a starting point

- Use the **document** starter for an RFC, incident write-up, or decision brief. It includes a readable text column and print styles.
- Use the **interactive** starter for a simulation, walkthrough, or clickable prototype. It includes local controls and a script that connects them to visible results.
- Start from an existing HTML file when it already fits the reader's task.

For a skill installed with `install.sh --with-skill`, copy a starter into the project before editing it.

```sh
cp "$HOME/.agents/skills/scena/assets/document/index.html" ./proposal.html
scena open ./proposal.html
```

For the interactive starter, change `document` in the source path to `interactive`. You can also ask your [agent](/docs/agents/) to copy the starter into a path you choose.

## Give important targets stable IDs

Readers can comment on ordinary elements or select text. An authored anchor helps Scena find an important target again after an edit.

```html
<h2 id="rollback-plan" data-scena-anchor>Rollback plan</h2>
```

Use a unique ID within the artifact. Keep it when the same target moves or its wording changes. Give a replacement target a new ID.

## Check the result

[Compare phone and desktop widths on a canvas](/docs/canvas/). Try the main interaction with the keyboard and check that each control gives visible feedback. Then [test a copy offline](/docs/portability/) before you send it.
