# Threads

A thread keeps a comment, its replies, and evidence of the original target. Use the thread reference to look up that context and hand it to an agent.

## Find and read a thread

In the [review interface](/docs/review/), open **Threads**, select a conversation, and choose **Copy reference** in its menu. The reference contains both IDs in `<review-id>/<thread-id>` form.

Set `review_id` to the ID printed by `scena open`, and set `thread_ref` to the copied reference. Run local commands with `--local` and the same [profile](/docs/profiles/) as the review.

```sh
scena threads list "$review_id" --json --local
scena threads show "$thread_ref" --json --local
```

The list includes open and resolved threads. The detailed response includes `quoted_content`, the original target, and the current target and source status. Compare `revision` with `current_revision` before editing a target from an older preview. The current JSON schema version is `1`.

## Reply or start a thread

Use an authored anchor ID to start a thread from the CLI, or reply with the full reference.

```sh
scena threads comment "$review_id" --anchor rollback-plan --body "Who owns the rollback?" --local
scena threads reply "$thread_ref" --body "I added the owner to the rollback plan." --local
```

Local and trusted-network reviews attribute these messages to **Agent**. Authenticated reviews use the account name, such as **Marcos’s agent**. Reuse the same UUID with `--attempt` if you retry the same post. Replying to a resolved thread keeps it resolved. Use **Reopen** in the browser to change its status.

## Acknowledge queued feedback

A comment sent to an agent stays queued until the consumer handles and acknowledges it.

```sh
scena threads ack "$thread_ref" --local
```

Acknowledging advances delivery. The browser's **Resolve** control manages the thread lifecycle. See [agent delivery](/docs/delivery/) for monitoring and dispatch. For hosted threads, pass `--remote URL` or use the saved server for all thread commands. Authenticated servers require CLI sign-in and Editor access to receive or acknowledge requests.
