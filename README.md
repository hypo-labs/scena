<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/assets/scena-lockup-dark.svg">
    <img src="docs/brand/assets/scena-lockup-light.svg" alt="Scena" width="260">
  </picture>
</p>

<p align="center">
  Make and review portable HTML artifacts with your coding agent.
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#start-a-review">Start a review</a> ·
  <a href="#share-a-review">Sharing</a> ·
  <a href="https://scena.marcos.id/">Website</a> ·
  <a href="https://scena.marcos.id/docs/">Documentation</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

Scena is a local-first tool for making and reviewing standalone HTML with a
coding agent. Ask your agent to build a proposal, prototype, or interactive
diagram. Open it in Scena, try it in the browser, and comment on a passage or
control. Give your agent the thread reference so it can read the feedback in
context. When the agent saves a change to the local file, the preview refreshes.

![The River Returns example open in Scena, with the review toolbar visible](docs/assets/the-river-returns-review.webp)

The artifact stays a standalone HTML file. You can open it in a browser, send it
to someone, or commit it to Git. Scena stores review threads separately.
[Try the examples in your browser](https://scena.marcos.id/examples/).

Scena is experimental. Commands and storage formats may change.

## Install

Scena ships prebuilt binaries for Linux and macOS on x86-64 and ARM64.
Install the CLI and the agent skill together.

```sh
curl -fsSL https://raw.githubusercontent.com/vmarcosp/scena/main/install.sh | bash -s -- --with-skill
```

To install the CLI on its own, run the installer without `--with-skill`.

```sh
curl -fsSL https://raw.githubusercontent.com/vmarcosp/scena/main/install.sh | bash
```

For [verified installs](docs/misc/howto-install.md#verify-the-release-workflow), add `--verify-provenance` with GitHub CLI installed and authenticated.

The binary goes in `~/.local/bin`. With `--with-skill`, the skill goes in
`~/.agents/skills/scena`. Add `~/.local/bin` to `PATH` if prompted.

If you manage skills with the Skills CLI, install `scena` there.

```sh
npx skills add vmarcosp/scena --skill scena
```

Restart your agent to load the skill.
[Platform requirements, skill options, and updates](docs/misc/howto-install.md)

## Start a review

Run the terminal wizard and choose **This computer** to open the built-in
sample. You can review it locally without an account.

```sh
scena start
```

To review your own file, run `scena start ./proposal.html`. If you installed the
skill, you can also ask your coding agent to use `$scena` to open a sample
review on this computer. The skill includes a document starter and an
interactive starter for new artifacts.

1. Expand the bottom toolbar if it is collapsed. Choose **Comment** and select
   a passage or control.
2. Post your comment and copy the thread reference. Send it to your agent with
   the change you want.
3. After the agent saves the file, check the updated preview and resolve the
   thread when you are done.

[First review guide](https://scena.marcos.id/docs/start/) ·
[Agent skill](https://scena.marcos.id/docs/agents/) ·
[Working with threads](https://scena.marcos.id/docs/threads/)

## Share a review

| What you need | Where to start |
| --- | --- |
| Open a review on another device while your computer is online | Use a [private LAN or VPN link](docs/misc/howto-start.md#choose-who-can-open-the-review). Give other readers a read-only link. |
| Get feedback from someone outside your network | Create a [named guest invite](docs/misc/howto-local-review.md#invite-a-guest-through-a-quick-tunnel). The invite lets the guest comment while your computer runs Scena. |
| Keep reviews available when your computer is off | [Deploy a Scena server](https://scena.marcos.id/docs/deploy/) and publish a copy of the HTML. The server keeps the published revisions and shared threads. |

On a server, **Artifacts** lets you browse and search published HTML. **Reviews**
shows the latest discussion for each artifact and lets you filter for open
threads. With [authenticated hosting](docs/misc/howto-authenticated-hosting.md),
you can invite reviewers to an organization and manage access per artifact.

## Project links

[Repository docs](docs/readme.md) ·
[Development and QA](docs/misc/howto-develop-and-test.md) ·
[MIT license](LICENSE)
