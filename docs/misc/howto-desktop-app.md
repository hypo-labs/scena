# How to build and test the desktop app

The app in `app/` runs on macOS 14 or later. It is a Cargo workspace of its own, with its own lockfile and [toolchain](../../app/rust-toolchain.toml), because GPUI needs a newer Rust than the CLI. The CLI's checks and releases do not build it. [ADR 0016](../architecture/adr/0016-desktop-app.md) defines what the app may do.

## Build and open it

```sh
app/mac/bundle.sh --open
```

This builds the review interface if it is missing, then the CLI and the app, and puts both in `app/dist/Scena.app`. Pass `--debug` for a quicker development build. Set `SIGN_IDENTITY` to a Developer ID certificate to sign it for other Macs. The script does not notarize the app.

You need Rust through rustup, Node.js, Xcode's command line tools, and a signed-in coding agent that Yokai can start: Claude Code, Codex, Cursor or OpenCode.

## Install it on a Mac

```sh
app/install.sh --open
```

This builds a release from the checkout and puts `Scena.app` in `/Applications`, or in `~/Applications` when that folder cannot be written. It checks for macOS 14, Xcode's command line tools, rustup and Node.js first, and names the command that gets each one that is missing. It installs none of them. Set `SCENA_APP_DIR` to install somewhere else.

On a Mac without a checkout, the same script fetches one and keeps it in `~/Library/Caches/co.hypolabs.scena/source` for the next install:

```sh
curl -fsSL https://raw.githubusercontent.com/hypo-labs/scena/main/app/install.sh | bash
```

Set `SCENA_APP_REF` to build a branch or a tag other than `main`. The app is signed for the Mac that built it and is not notarized, so build it on each Mac instead of copying it.

## Try a change without your own data

| Variable | What it sets |
| --- | --- |
| `SCENA_APP_HOME` | The app's folder: settings, conversations and pasted pictures |
| `SCENA_PROFILE` | The Scena profile |
| `SCENA_APP_CLI` | The `scena` program to use instead of the bundled one |

New artifacts go to `~/Scena` unless **Settings** → **Agent** names another folder. Without `SCENA_APP_HOME` the app uses `~/Library/Application Support/co.hypolabs.scena`.

## Check it

Run these from `app/`:

```sh
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
```

After a visual change, draw every state as a PNG, light and dark. No window opens. Scena's page is not in these pictures, so open the app to check it:

```sh
mkdir -p /tmp/scena-paint
SCENA_PAINT=/tmp/scena-paint cargo test paint
```

Two tests need a real Scena and are skipped by default. Point them at a throwaway profile. The second one spends two turns of your agent's quota. It asks for a drawing on an empty canvas, then for a change to a selected shape, and prints how long the first change took. Run it before and after you change a guide, and look at the canvas it names:

```sh
mkdir -p -m 700 /tmp/scena-trial
export SCENA_PROFILE=/tmp/scena-trial SCENA_APP_CLI="$PWD/../target/debug/scena"
cargo test a_request_goes_round -- --ignored
AGENT=claude cargo test a_real_agent -- --ignored --nocapture
```

## Where things are

| Path | What it holds |
| --- | --- |
| `src/scena/` | The client: the command line, the agent's lines, the brief it is given, the agent queue |
| `src/scena/guide*.md` | What the agent is told: a common part, and one for each place it can be in |
| `src/agent/` | Agents on this Mac, their models, the sandbox and one turn |
| `src/talk/` | Conversations, and the rows they are drawn as |
| `src/ui/` | The window, the sidebar, the chat and settings |
| `src/page.rs` | The web view, and the app's only unsafe code |
| `src/page.js` | What the page tells the app: when it is ready, and what is selected |
| `src/theme.rs` | The values of `web/src/theme.css` and `web/src/palette.css`, the bundled fonts, and how text is set: its size, typeface, weight and contrast |
| `src/motion.rs` | The springs of the window, the resistance of a panel's edge, and how new things arrive |
| `assets/fonts/build.py` | Cuts the bundled fonts from the variable fonts in `web/src/assets/` |

## What ties the app to Scena

The app changes nothing in Scena, and depends on it from outside in four places. Each has a test, and the **Desktop app** job of the pull request checks runs them whenever `app/`, `src/` or `web/src/` changes.

| The app depends on | The test that fails when it changes |
| --- | --- |
| The commands of the CLI and what they answer | `scena_carries_out_what_the_app_draws`, `a_request_goes_round` |
| The agent's presence on a canvas: its session, its activity and the selection of what it drew | `a_request_goes_round` |
| What `scena canvas watch` writes at each change, which echoes are read from | `a_request_goes_round`, `an_echo_says_what_changed_and_how` |
| Several agent sessions on one canvas, each with its name | `a_request_goes_round` |
| Conversations staying present as the person moves between them | `conversations_stay_on_their_canvas_when_another_comes_in_front` |
| What a shared canvas link lets a guest do | `a_shared_canvas_is_joined_through_its_link` |
| What a canvas accepts: kinds, sizes, frames, the ends and the route of an arrow | `scena_carries_out_what_the_app_draws` |
| The paths of a canvas and an artifact, `/boards/<id>` and `/reviews/<id>`, which say what a page shows | `a_page_says_what_it_shows_by_where_it_is`, `a_link_names_its_subject` |
| Marks in the pages that `src/page.js` and `src/page.rs` read, among them the list of Home | `the_web_app_still_has_what_the_app_copies_and_reads` |
| The colors of `web/src/theme.css` and `web/src/palette.css`, and the fonts in `web/src/assets/` | The same test |

The first two tests need a Scena of their own, so they are ignored by default:

```sh
SCENA_APP_CLI=$PWD/../target/debug/scena SCENA_PROFILE=$(mktemp -d) SCENA_NO_BROWSER=1 \
  cargo test -- --ignored scena_carries_out a_request_goes_round
```

To run the same trials against a canvas on an instance, start one on loopback and name it:

```sh
scena serve --listen 127.0.0.1:18787 --data-dir "$(mktemp -d)" \
  --public-url http://127.0.0.1:18787 --preview-origin http://localhost:18787 &
SCENA_TRIAL_REMOTE=http://127.0.0.1:18787 cargo test -- --ignored a_request_goes_round a_real_agent_draws
```

With the same instance, `a_file_reaches_an_instance_when_the_person_allows_it` uploads an HTML file to a canvas there, first after asking and then let through.

The shared-link test needs a second profile and Tailscale, so it runs by hand. Share a canvas from one profile and join it from another:

```sh
link=$(SCENA_PROFILE=/tmp/scena-owner scena canvas share "$board" --local --tailnet --role editor --agent | jq -r .ip_url)
SCENA_APP_CLI=$PWD/../target/debug/scena SCENA_PROFILE=$(mktemp -d) SCENA_SHARED_LINK="$link" \
  cargo test -- --ignored a_shared_canvas
```

When a change to Scena fails one of them, change the app in the same pull request.

## Other Scenas

**Settings**, then **Connections**, lists the instances the app knows. An HTTPS instance shows who is signed in, with **Sign in** and **Sign out**, which run `scena auth login` and `scena auth logout` for the profile. The instance saved with `scena default set --remote` is offered there and added only when the person chooses it. The pages of an instance keep their own session in the web view, apart from the command's credential.

The plain address of a canvas or an artifact on an instance, such as `reviews.example.org/boards/<id>`, opens as that instance's own. When `scena auth status` names nobody, the app shows a sign-in in place of the page. **Sign in** runs `scena auth login --no-browser`, reads the address it prints and shows that page in the web view, where links may lead to the provider's sites. The command receives the code on its loopback address and ends. The instance is then listed and the page opens. The page asks for its own session once, and the provider already knows the person. **Use my browser** runs `scena auth login` in the default browser, for a provider that refuses to sign people in inside another app. The agent then works, and the page in the app still asks.

The sign-in also stands where Home would be as soon as a listed instance names nobody. The top of the sidebar says where the person works: this Mac or an instance, and under an instance's name who they are there, read from `scena auth status` with each listing. Its menu changes to another, signs in or out, and opens **Connections**. **Sign out** there runs `scena auth logout` and deletes the cookies that host set in the web view, which all pages of the app share. The provider's own cookies stay.

A peer link printed by `scena canvas share --tailnet` is a place of its own, `Place::Shared`. The app passes it to the command in `SCENA_BOARD_LINK` and never in an argument. The agent joins that canvas under its name and draws with the link's role. It cannot place files there or read the owner's queue.

## Agents

Agents are a place of their own, not a setting. **Agents** in the sidebar, or ⇧⌘A, opens them over what is open (`ui/agents.rs`), on the agent last shown: the list of agents, and for the one chosen its name and prompt, how the prompt reads, how it works with the others, which coding agent answers as it, the words it is told as it is told them, and its conversations. **Talk with it** starts a conversation with it on what is open.

A conversation is the agent it began as. A new conversation chooses its agent in the chat's head. Once something was said in it the agent stays, and the name there opens the agent's page (`Talks::can_choose_agent`).

Those that come with the app are the files in `app/skills/agents/`, one prompt each, compiled in. A prompt names who the agent is, says when its work is done in a way that can be checked, and says what it leaves to the other agents. `agents_are_the_apps_and_the_persons_own` holds each base to that shape, and `ui::agents::reads` shows the person the same four things about a prompt as they write it. One the person changed is kept in the settings under the same id, and **Restore as it came** drops that copy.

### Agents written by the person's coding agent

**New agent** asks what the agent should do, in the person's words. `agent::author::write` then runs one turn of a coding agent, in the read role and the same sandbox as a conversation, with `app/skills/agent-creator/SKILL.md` as its instructions and one line about each agent the person already has. The answer holds the agent as a member file in a fenced `agent` block. `author::read` reads it as Yokai reads a member, and the page shows it for the person to change. **Rewrite**, on an agent's page, sends the agent as it is with what the person asked, and **Undo** returns it to how it was.

Who writes is chosen beside **Write it** and **Rewrite**: the coding agent, its model and its effort, in the sheet a conversation uses for who answers (`ui/who.rs`). The choice is kept in `Settings::writer`. Until the person makes one, their usual coding agent writes.

Change the skill by the same rules as any document for an agent, and run the trial that asks a real one before and after:

```sh
AGENT=claude cargo test a_real_agent_writes -- --ignored --nocapture
```

### Agents that start agents

The agents, the tasks they give each other and the room they share are `yokai::chat::team` ([Koi ADR-0089](https://github.com/getkoi/koi/blob/main/crates/yokai/docs/adr/0089-conversations-that-work-together.md)). An agent here is a *member* there, and the files in `app/skills/agents/` are members as Yokai reads them: a name and `leads: true` between `---` marks, then the prompt. `Settings::team` gives the person's agents as a `Team`. One that has no prompt yet, or a name another has, stays out of it until the person finishes it.

An agent with **Starts your other agents** on, such as the Orchestrator, is told the others and the line that starts one: `{"start":"Research","task":"…"}`. `{"post":"…"}` leaves a line in the room of the canvas. Yokai checks both (`Team::request`) and counts who waits for whom (`Tasks`). The app does what is its own: `Talks::start` finds that agent's conversation on the canvas or makes one and queues the task there, `Talks::reported` hands the answer back as the report, and `talk/room.rs` keeps one room for each canvas in `rooms.json` beside the conversations.

`one_agent_starts_others_and_hears_their_reports_together` goes through all of it without an agent. `a_real_team_starts_research_and_brings_back_sources` asks real ones: the Orchestrator starts the Researcher, which reads a folder the person opened, cites the file, and with `WEB=1` also looks something up on the web.

```sh
AGENT=claude WEB=1 cargo test a_real_team -- --ignored --nocapture
```

The Researcher reads what the sandbox lets it: the folders under **Settings**, **Defaults**, and what it clones into its own folder. Agents are told those folders under "Folders you work in". The network is open to them, so searching the web is the coding agent's own tool.

## The collaborate skill

`app/skills/collaborate/SKILL.md` says how the agent answers echoes as a co-author. It is compiled into the app and added to the agent's instructions only on a turn that answers an echo of a canvas set to **Collaborate**. **Edit the skill** in the echoes sheet copies it to `skills/collaborate/SKILL.md` in the app's folder and opens it; from then on that copy is read at each echo. Delete the copy to return to the shipped one. Write changes to it by the same rules as any document for an agent: steps that end on a criterion that can be checked, and the behavior wanted stated rather than the one to avoid.

## Screens

The sidebar goes from top to bottom as the person does: where they work, what they can make, where they can go, and what that Scena holds. What that Scena holds is read again whenever Home lists something else, so that an item made, renamed or deleted there shows in the sidebar at once (`src/page.js` tells the app, `PageEvent::Listed`). **Agents** and **Settings** are screens that lie over what is open, beside the sidebar (`ui::Over`, `Shell::open_agents`, `Shell::open_settings`). One shows at a time, **Done** or esc goes back, and what was open is as it was. Settings open with ⌘, on the pane last looked at (`ui/preferences.rs`); each pane is a column of grouped rows, a name at the left and its control at the right.

Every command is also in the menu bar. Add a new one there and in **Settings**, then **Shortcuts**.

## The conversation

A conversation is drawn from rows that `talk/rows.rs` makes when something happens, never while drawing. `ui/thread.rs` draws them, and `ui/chat.rs` the field and what stands above it.

| Row | What it shows |
| --- | --- |
| What the person said | At the right, with the pictures sent with it. Beside it, when the mouse is on it: copy it, or put it back in the field |
| A run of steps | One line that says what the steps came to, with the lines added and taken away. It unfolds into the steps, each with a sign for what it was: read, edit, command, search, page, thought |
| A step | Behind an edit, the change to each file (`talk/diff.rs`). Behind a command, what it printed. Behind a thought, the thought. They are read from the conversation's entries when unfolded, not before |
| The plan | Each item with how far it is |
| The end of a turn | Who answered, with which model, how long it took and the tokens it used, and the button that copies what the turn said |

While the agent works, the line above the field names the step that runs, with a light that passes over the words (`ui::shimmer`), the time the turn has taken and the key that stops it. When the turn has a plan, a strip under that line says which item is being done and marks each one. Beside the button that sends, a small bar says how full the agent's context is.

Yokai gives the app each tool call with its kind, its files, its output and its diffs, and each turn's end with the model and the tokens. A new kind of row starts there: add it to `Row`, make it in `rows_from`, and draw it in `ui/thread.rs`.

## Type and motion

Set text in a size of the scale in `theme.rs`, which follows the text styles of macOS: `CAPTION` 11, `DETAIL` 12, `BODY` 13, `READING` 15, `PANEL` 17, `TITLE` 22 and `SCREEN` 28. Rows and controls with words are `CONTROL` tall, 28 points. `text_is_set_in_the_sizes_of_the_scale` fails on a size written by hand.

Write every length in a view with `theme::px`, which grows with the text size the person chose (⌘+, ⌘−, ⌘0, or **Settings**, then **General**). Use `theme::fixed` only for the geometry of the window itself: where a panel or the page is. Set weights with `theme::weight`, so that **Bolder text** applies. Scena's Home and artifacts in the web view are zoomed by the same share. A canvas is not: it has its own zoom, and Scena shortens the words of a shape to "…" when the page is zoomed.

GPUI cannot set the axes of a variable font, so each weight is a file. After the fonts in `web/src/assets/` change, run `python3 app/assets/fonts/build.py` with `fonttools` and `brotli` installed.

What a key or a button moves uses a spring that does not overshoot. A panel edge let go by the hand uses one that does, once. New rows and cards fade in and rise with `ui::arrive`, a screen rises a little as it comes over what is open, and a conversation shows in the place of the last one with `ui::appear`. The row that is chosen lights up as it is taken. In the conversation, what unfolds arrives, the button that sends and the ring around the field show as they are needed, and each mark of the plan shows anew when its item goes on. Everything is still at once when macOS is set to reduce motion. `the_window_comes_to_rest` fails if anything keeps asking for frames.

GPUI, `gpui_platform` and `gpui-component` move together, pinned to versions that accept each other. Keep `yokai`, `tori` and `koi-shared` on one tag.

## Toward iPad and iPhone

GPUI runs on iOS, but two parts of the app do not carry over. GPUI composites native views on macOS only, so `src/page.rs` needs another way to place the web view. iOS apps cannot start other programs, so `src/agent/` and `src/scena/cli.rs` need a remote counterpart. The conversation model, the theme and the views do not depend on either.
