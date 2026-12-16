# Work with a coding agent

Use the Scena skill to turn a draft into a standalone HTML artifact or revise one from a review thread. You can hand off a single thread or set up delivery to an agent session.

## Load the skill

[Install Scena and the skill](/docs/install/), then restart your agent. Launch it from the project where you want the HTML file. Use the same [Scena profile](/docs/profiles/) in the agent and your terminal.

In Codex, type `$scena` in the prompt. Give the agent the reader, the task the artifact supports, and the intended file path.

> $scena Create a brief in `proposal.html` so the on-call team can decide whether to move Tuesday's rollout. Open the local review when the file is ready.

For visual direction, see [tastes](/docs/tastes/). For authoring requirements, see [artifacts](/docs/artifacts/).

## Bring one thread into a conversation

Copy the thread reference from the browser and paste it into the conversation with your request. The agent can use `scena threads show` to read the original comment, replies, and target evidence.

When the agent edits the source file, the local preview refreshes. Ask it to verify the changed passage or control before handing the review back. See [review threads](/docs/threads/).

## Deliver comments to an active session

Have the agent open the review and start one monitor for its review ID. In the browser, select **Send to agent** in each comment you want to queue.

```sh
scena threads watch "$review_id" --follow
```

The watcher emits a JSON line containing the thread reference and waits for acknowledgment before delivering the next one. The agent host must route that output to the intended session. A plain terminal displays the reference for you to handle. Use `watch` without `--follow` for a host that only receives command output on exit.

## Read form submissions

A local review shell can queue structured form responses while an agent is
offline. Give the agent a submission reference and your request. It can read
the stored values with `scena submissions show REVIEW_ID/SUBMISSION_ID --json`.

Use a build from source that includes `scena submissions`. The v0.9.0 release
predates the queue. Sending responses from an artifact's browser controls
requires a shell integration. See the
[submission workflow and API](/docs/delivery/#receive-form-submissions-from-a-local-review).

## Run an unattended dispatcher

Start the following on the machine that owns the review. Use an installed, signed-in agent CLI.

```sh
scena threads dispatch "$review_id" --agent codex --background
```

The dispatcher starts a fresh turn for each request to draft a reply. To deliver to an existing conversation, add `--session "$session_id"` with the host's exact session ID. The built-in adapters are `codex`, `cursor`, `claude`, and `opencode`.

Run one watcher or dispatcher per review. Use the PID and log path printed by the background command to manage it. A failed request stays queued for retry. If you use an existing session, check whether it received the request before restarting the dispatcher.
