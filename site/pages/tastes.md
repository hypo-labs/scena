# Tastes and templates

Scena leaves the design to you by default. You can use your own HTML, describe a look in a prompt, or ask your agent to choose. You never have to pick a taste or template.

## Start with your own direction

Try this prompt with the Scena skill in Codex.

```text
$scena Turn the notes in launch.md into a one-page brief. Keep the typography from our existing site. Put the decision first.
```

Your agent can reuse your design system as long as the result works as [standalone HTML](/docs/portability/). Without the skill, open a file directly with `scena open ./index.html`.

## Choose a taste

[Compare five treatments of the same passage](/#tastes). A taste gives your agent a palette, type choices, and spacing guidance. You can change any of them.

The [current skill](https://github.com/hypo-labs/scena/blob/main/.agents/skills/scena/SKILL.md) accepts a taste name. If your installed skill only describes Paper, follow the [earlier syntax](#paper-only-skill) below.

Use one name after `--taste` in a skill prompt. In Codex, try this.

```text
$scena --taste folio Turn launch.md into a one-page brief. Put the decision first.
```

In an agent that uses slash commands, try `/scena --taste signal Trace the steps in a cache miss.` The flag belongs to the skill. You still open the file with `scena open`.

If you omit the flag, your agent chooses a direction based on your prompt. With the new skill, `--taste` without a name asks you to choose one.

| Taste | Direction |
| --- | --- |
| Paper | Fraunces headings, Instrument Sans body text, warm colors, and thin rules. |
| Folio | Serif text with indigo and lavender for long reads. |
| Index | A Swiss grid with black type and red accents for reference material. |
| Signal | Cyan and mint on a dark surface for interactive diagrams. |
| Punch | Condensed headlines, acid yellow, violet, and pink for visual stories. |

## Paper-only skill

The skill distributed with Scena v0.3.0 uses a bare flag for Paper. In that version, use this form instead of supplying a name.

```text
$scena --taste Turn launch.md into a one-page brief. Put the decision first.
```

[Check how to update your skill](/docs/update/).

## Choose a structure separately

A taste guides the visual design. A starter gives your agent editable HTML. Use the document starter for a decision memo, the interactive starter for a walkthrough, or skip both. [Read about artifacts](/docs/artifacts/).
