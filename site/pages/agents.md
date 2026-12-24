# Work with a coding agent

If you use a chat app, [connect it to an authenticated Scena instance over MCP](/docs/mcp/).

Use the Scena skill to turn a draft into a standalone HTML artifact or revise one from a review thread. You can hand off a single thread or set up delivery to an agent session.

## Load the skill

[Install Scena and the skill](/docs/install/), then restart your agent. Launch it from the project where you want the HTML file. Use the same [Scena profile](/docs/profiles/) in the agent and your terminal.

In Codex, type `$scena` in the prompt. Give the agent the reader, the task the artifact supports, and the intended file path.

> $scena Create a brief in `proposal.html` so the on-call team can decide whether to move Tuesday's rollout. Open the local review when the file is ready.

For visual direction, see [tastes](/docs/tastes/). For authoring requirements, see [artifacts](/docs/artifacts/).

## Bring one thread into a conversation

Give the agent the review ID and a few words from the comment. Ask it to find the comment with `scena threads list`. The agent can use `scena threads show` to read the original comment, replies, and target evidence.

When the agent edits the source file, the local preview refreshes. Ask it to verify the changed passage or control before handing the review back. See [review threads](/docs/threads/).

## Deliver comments to an active session

For a local or hosted review, use one monitor to deliver queued comments to the agent session. Select **Send to agent** when you post. Follow [Agent delivery](/docs/delivery/#watch-from-the-same-conversation) for the commands and acknowledgment workflow.

## Read form submissions

Scena can queue structured form responses while an agent is offline. Give
the agent the submission reference, the review destination, and your
request. It reads the stored values with `scena submissions show REVIEW_ID/SUBMISSION_ID --json`.
For a hosted review, it also needs the server URL and queue access.

[Add a form button](/docs/artifacts/#send-a-form-response) or
[set up access and process the queue](/docs/delivery/#receive-form-submissions-from-a-local-review).

## Run an unattended dispatcher

Run the [dispatcher](/docs/delivery/#run-an-unattended-dispatcher) on your machine to start a new agent turn for each request. A fresh turn drafts a reply. To make edits through an existing conversation, connect that session instead.
