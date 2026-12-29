<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/assets/scena-lockup-dark.svg">
    <img src="docs/brand/assets/scena-lockup-light.svg" alt="Scena" width="260">
  </picture>
</p>

<p align="center">
  Point to what you want your coding agent to change.
</p>

<p align="center">
  <a href="https://scena.hypolabs.co/docs/quickstart/"><strong>Get started</strong></a> ·
  <a href="https://scena.hypolabs.co/examples/">Examples</a> ·
  <a href="https://scena.hypolabs.co/docs/">Documentation</a> ·
  <a href="https://github.com/hypo-labs/scena/releases">Releases</a>
</p>

Draw a dashboard on a canvas and ask OpenCode to build it in HTML. Try the
filters. If the chart runs off the edge, select it and ask Codex to fix it.
Scena refreshes the preview when the agent saves the file.

[![OpenCode builds an interactive dashboard beside a sketch. Codex fits the chart inside its card.](docs/assets/sketch-to-dashboard.webp)](https://scena.hypolabs.co/show-hn/)

[Watch the recorded session](https://scena.hypolabs.co/show-hn/) ·
[Try ten workflows with sample HTML and prompts](examples/workflows/README.md)

You can use one agent throughout. Claude Code, Codex, OpenCode, and other
agents with terminal access can read comments through the Scena CLI.
Give your agent a thread reference or
[set up a listener](https://scena.hypolabs.co/docs/delivery/) to receive feedback as you send it.

## What Scena does

Your artifact is a standalone HTML file. You can open it in a browser, send it
to someone, or commit it to Git. Scena stores review threads separately.
The optional agent skill includes a document starter and an interactive starter.

| Where you review | How it works |
| --- | --- |
| On your computer | Open a local file and comment on a passage or control. The preview refreshes as you edit. |
| With a guest | Share a private link to another device or send a named guest invite so someone can comment while Scena is running. |
| On your own server | Publish HTML revisions for your team. Browse published artifacts and find open threads even when the author's computer is off. |

Scena is experimental. Commands and storage formats may change. See the
[changelog](CHANGELOG.md) for changes in each release.

## Get started

Paste the [setup prompt](https://scena.hypolabs.co/docs/quickstart/) into your
coding agent to open a sample review and request your first edit.

To try Scena without an agent, [install the CLI](https://scena.hypolabs.co/docs/install/)
on Linux or macOS (x86-64 or ARM64). Run `scena start` for the sample,
`scena` to open Home, or `scena canvas new` to start an empty canvas.

Run `scena update` to update the CLI and an existing Scena skill.
[See which skill gets updated](https://scena.hypolabs.co/docs/update/).
You can run a local review without an account.

## Contributing

Start with the [repository docs](docs/readme.md) for the project layout and
[architecture](docs/architecture/readme.md). The
[development and QA guide](docs/misc/howto-develop-and-test.md) covers building
and testing Scena from source.

## License

Scena is licensed under the [MIT License](LICENSE).
