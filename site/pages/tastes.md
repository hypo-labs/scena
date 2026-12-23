# Tastes and templates

Scena leaves the design to you by default. You can use your own HTML, describe a look in a prompt, or ask your agent to choose. You never have to pick a taste or template.

## Start with your own direction

Try this prompt with the Scena skill in Codex.

```text
$scena Turn the notes in launch.md into a one-page brief. Keep the typography from our existing site. Put the decision first.
```

Your agent can reuse your design system as long as the result works as [standalone HTML](/docs/portability/). Without the skill, open a file directly with `scena open ./index.html --local`.

## Choose a taste

[Compare five treatments of the same passage](/#tastes). A taste gives your agent a palette, type choices, and spacing guidance. You can change any of them.

Use one name after `--taste` in a skill prompt. In Codex, try this.

```text
$scena --taste folio Turn launch.md into a one-page brief. Put the decision first.
```

In an agent that uses slash commands, try `/scena --taste signal Trace the steps in a cache miss.` The flag belongs to the skill. You still open the file with `scena open`.

If you omit the flag, your agent chooses a direction based on your prompt. A bare `--taste` asks you to choose one.

| Taste | Direction |
| --- | --- |
| Paper | Fraunces headings, Instrument Sans body text, warm colors, and thin rules. |
| Folio | Serif text with indigo and lavender for long reads. |
| Index | A Swiss grid with black type and red accents for reference material. |
| Signal | Cyan and mint on a dark surface for interactive diagrams. |
| Punch | Condensed headlines, acid yellow, violet, and pink for visual stories. |

## Paper-only skill

Scena v0.3.0 shipped a skill where a bare `--taste` selected Paper.
[Update your skill](/docs/update/) to choose from all five tastes.

## Choose a structure separately

A taste guides the visual design. A starter gives your agent editable HTML. Use the document starter for a decision memo, the interactive starter for a walkthrough, or skip both. [Read about artifacts](/docs/artifacts/).
