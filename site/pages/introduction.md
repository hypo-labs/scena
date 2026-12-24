# Scena documentation

Scena lets you review interactive HTML with your coding agent. Open a file, try it in your browser, and comment directly on it.

See the [glossary](/docs/glossary/) for the difference between an artifact, a review and a revision.

## Why Scena?

[Claude Artifacts](https://support.claude.com/en/articles/17153992-what-are-artifacts-and-how-do-i-use-them) is an excellent way to turn an idea into something teammates can try. We wanted that same experience without vendor lock-in. You can export files, but the built-in review workflow stays with Claude, whether you start in chat or [Claude Code](https://code.claude.com/docs/en/artifacts).

With Scena, you and your teammates can review a prototype, diagram, or proposal with any coding agent harness. You own the [HTML file](/docs/portability/) and the review data. Keep them on your machine or [host reviews yourself](/docs/deploy/). You can switch agents and pick up the same [thread](/docs/threads/).

<!-- loop -->

## Start a review

[Install Scena](/docs/install/) and open a file from your project.

```sh
scena open ./index.html --local
```

No account required. The [quickstart](/docs/quickstart/) walks through your first edit with a sample file.

## Compare previews

Open the same prototype at two widths on a [canvas](/docs/canvas/). Draw around the button that wraps on the smaller screen, then send the marked area to your agent.

## Invite a teammate

- [Share a link](/docs/sharing/) while your computer is online.
- [Publish to a team server](/docs/publishing/) to keep the review available after you close your laptop.

Scena is experimental. Check the [changelog](/changelog/) before updating.
