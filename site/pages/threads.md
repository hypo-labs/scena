# Threads

A thread keeps a comment, its replies, and evidence of the original target. Use the thread reference to look up that context and hand it to an agent.

## Find and read a thread

In the [review interface](/docs/review/), open **Threads**, select a conversation, and choose **Copy reference** in its menu. The reference contains both IDs in `<review-id>/<thread-id>` form.

Set `review_id` to the ID printed by `scena open`, and set `thread_ref` to the copied reference. Run local commands with the same [profile](/docs/profiles/) as the review.

```sh
scena threads list "$review_id" --json
scena threads show "$thread_ref" --json
```

The list includes open and resolved threads. The detailed response includes `quoted_content`, the original target, and the current target and source status. Compare `revision` with `current_revision` before editing a target from an older preview. The current JSON schema version is `1`.

## Reply or start a thread

Use an authored anchor ID to start a thread from the CLI, or reply with the full reference.

```sh
scena threads comment "$review_id" --anchor rollback-plan --body "Who owns the rollback?"
scena threads reply "$thread_ref" --body "I added the owner to the rollback plan."
```

Local and trusted-network reviews attribute these messages to **Agent**. Authenticated reviews use the account name, such as **Marcos’s agent**. Reuse the same UUID with `--attempt` if you retry the same post. Replying to a resolved thread keeps it resolved. Use **Reopen** in the browser to change its status.

## Acknowledge queued feedback

A comment sent to an agent stays queued until the consumer handles and acknowledges it.

```sh
scena threads ack "$thread_ref"
```

Acknowledging advances delivery. The browser's **Resolve** control manages the thread lifecycle. See [agent delivery](/docs/delivery/) for monitoring and dispatch. For hosted threads, use `--remote` or `SCENA_REMOTE` when you read or post.
