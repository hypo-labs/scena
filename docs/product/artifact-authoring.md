# Artifact authoring

The Scena skill can start from one of two complete HTML files, reuse an existing artifact, or write a freeform page. The two starters cover different jobs. A document helps someone read and decide. An interactive artifact helps someone explore, rehearse, or try something.

## What comes in a starter

Each starter is a copyable `index.html` with local CSS, real example content, and a few clearly named sections. Both start with a responsive layout, usable typography, spacing and color variables, visible focus, and optional examples of stable comment anchors.

| Starter | What it includes | What an agent might make |
| --- | --- | --- |
| **Document** | A title and short summary, a readable text column, semantic headings, lists, a table, a decision callout, and print styles. For the example, use a migration decision memo. | An RFC, brief, incident write-up, comparison, or walkthrough someone can read and print. |
| **Interactive** | A clickable diagram with a text equivalent, a couple of controls, a mock panel that reflects their state, and a short inline script. Include initial, selected, disabled, and reset states where the example needs them. Its motion respects reduced-motion preferences. | A rollout simulator, clickable mockup, architecture walkthrough, calculator, or explorable dashboard. |

The examples show the level of finish we want. The skill uses the parts that fit the request. A migration memo might keep the decision block and drop the table. A rehearsal might use the same control logic with a completely different visual direction.

## Optional visual direction

The skill leaves the visual direction open unless you choose a taste. Pass
`--taste <name>` to the skill, for example `$scena --taste folio Draft a project brief`
or `/scena --taste signal Explain the cutover with a diagram`.

| Name | Visual direction |
| --- | --- |
| [paper](../../.agents/skills/scena/references/taste-paper.md) | Warm paper, Fraunces headings, and fine rules, as in *The River Returns*. |
| [folio](../../.agents/skills/scena/references/taste-folio.md) | Long-form reading with a serif text column, indigo accents, and margin notes. |
| [index](../../.agents/skills/scena/references/taste-index.md) | Swiss typography, red accents, and aligned rows for quick comparisons. |
| [signal](../../.agents/skills/scena/references/taste-signal.md) | Dark diagrams with cyan and mint traces for exploring a system. |
| [punch](../../.agents/skills/scena/references/taste-punch.md) | Poster lettering, saturated color fields, and bold illustrations. |

The skill reads only the selected reference. Earlier versions used bare
`--taste` for Paper. Use `--taste paper` now. A missing or unknown name prompts
the agent to ask which taste you want.

## What authors can change

The copy belongs to the author. The agent can rewrite the entire DOM, styles, script, layout, and content. The local release opens a self-contained HTML document with inline CSS and optional JavaScript. It can also open a hand-written file or HTML exported by the author’s tools.

An authored anchor is an optional promise about one target. Keep its ID when the element moves or its wording changes and it still means the same thing. Use a fresh ID for a different target. Retire IDs when their target goes away. Reviewers can also select ordinary elements and passages of text in Inspect mode. [Selection behavior](review-ui.md) · [Anchor resolution](../architecture/readme.md#comment-anchors)

## Portable output

If you generate HTML, inline the styles and scripts and embed the assets. Copy the exported HTML to another folder and open it offline. Check the styling and the main interaction there. [Portable HTML decision](../architecture/adr/0001-portable-html.md)

Optional live data can come from an HTTPS API using ordinary JavaScript.
Declare each exact origin with `<meta name="scena:connect" content="https://api.example.com">`.
The author approves destinations for one artifact revision through the CLI.
Each standalone reader can enable them in the review shell. Keep a useful
offline state and use an API that allows cross-origin requests without
credentials. See the [live data guide](https://scena.marcos.id/docs/artifacts/#fetch-live-data-from-an-api).
<a id="optional-local-responses"></a>

## Optional form responses

The [rollout form](../../tests/fixtures/priorities.html) shows a copyable
summary offline. In a local author review on Scena v0.11.0 or later,
`window.scena.submit` lets the author confirm and queue those values. The
same artifact works in private network and hosted reviews with explicit
submission access on Scena v0.13.0 or later. See the
[button example](https://scena.marcos.id/docs/artifacts/#send-a-form-response)
and [field limits and destinations](https://scena.marcos.id/docs/delivery/#receive-form-submissions-from-a-local-review).

## Use the review palette

A canvas cover sheet can follow the review's colors while the checkout
designs next to it keep their authored styles. Add this tag to the head
of the cover sheet.

```html
<meta name="scena:theme" content="v1">
<style>
  button {
    background: var(--scena-action, #164778);
    color: var(--scena-on-action, #ffffff);
  }
</style>
```

Scena supplies six CSS custom properties in opted-in previews.
Each value is a six-digit sRGB hex color from the current review palette.

| Property | Use |
| --- | --- |
| `--scena-action` | Primary controls |
| `--scena-on-action` | Text on primary controls |
| `--scena-paper` | Page background |
| `--scena-text` | Body text |
| `--scena-panel` | Panel background |
| `--scena-border` | Panel borders |

They update when the reviewer changes between Automatic, Light, and Dark
or when the shell palette changes. The HTML document stays mounted.
Choose the selectors, layout, typography, and `color-scheme` in your own CSS.
Give every property a fallback for standalone use, older Scena versions,
and previews without a bridge. An unsupported marker version also uses
these fallbacks. Leave out the tag to use authored colors throughout a review.

Try the [checkout cover sheet](../../tests/fixtures/themed-cover.html) from
the repository root with a fresh local profile.

```sh
run=$(mktemp -d)
cp tests/fixtures/themed-cover.html "$run/cover.html"
SCENA_PROFILE="$run/profile" scena open "$run/cover.html"
```

In **Preview options**, choose Light, then Dark. Type a review note and switch
back to check that the input stays intact. Open the same HTML file directly
in a browser to see its fallback colors. Live captures can use the current
shell palette. For pixel comparisons, use fixed authored colors.

After the review, stop the temporary profile in the same terminal.

```sh
SCENA_PROFILE="$run/profile" scena stop
```

## What the skill teaches

The skill’s main instructions should fit on a short read. They should help an agent make the following decisions.

1. **Find the reader’s job.** Identify the audience, the decision or action, and the facts the artifact can rely on. Use the current conversation and repo before asking for context. For a revision, identify what the author asked to change and any current comment anchors.
2. **Choose the form.** Pick a document when the reader mainly needs to understand or decide. Pick the interactive starter when manipulating something teaches or tests it. Start freeform or adapt an existing artifact when its structure already fits.
3. **Choose a visual direction from the subject.** Decide what the reader sees first, how they move through it, and where emphasis belongs. Use the author’s style and constraints when supplied. Treat the starter’s type and color variables as editable defaults.
4. **Make it work.** Use real data where available and label assumptions or fixtures. Give each control a result the reader can see. Use native controls where they fit, and include keyboard, touch, and reduced-motion behavior as needed.
5. **Check the artifact as a reader.** Open it, check phone and desktop widths, exercise the main interaction, and reopen a copy outside Scena. Use a screenshot or rendered inspection for visual review where the environment supports it. When revising from a thread, check the edited passage or element in the live review.
6. **Open and hand back the result.** Open the Scena review preview in the desktop browser by default. Check for **Ready** when browser tools are available. Give the author the Scena `browser_url` first. Use the private launcher on the host or an author link on the requested private network. Follow it with the browser verification result, review ID, and HTML path. Include the thread or target addressed when relevant. The author decides what to do with review feedback.

## What the skill loads on demand

| Reference | When the agent reads it |
| --- | --- |
| Writing and layout | A substantial document, a dense report, or a request to change the visual direction. |
| Diagrams and charts | The reader needs to understand a relationship, a sequence, or a pattern in data. |
| Mockups and interaction | The reader needs to try a flow, change inputs, or step through an explanation. |
| Review and revisions | The author refers to a thread, asks for changes, or has an artifact with existing anchors. |

Keep the CLI commands and the authoring workflow in the main skill. Put examples, checklists by artifact type, and review edge cases in the linked references. The package ships the starter files with the skill assets.

## Evaluating changes to the skill

Compare freeform authoring, a starter alone, and a starter with the proposed guidance. Reuse the same model, prompt, source material, and tool budget. Check whether the reader can complete the main task, whether the file works offline and at phone widths, and whether the agent can act on one thread while preserving surrounding content.
