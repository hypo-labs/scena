# Agree on what to listen for

When opening a canvas or artifact for feedback, share the usable link first.
Start a queue listener only if the user asks for live delivery. If they ask for
live feedback and have yet to choose a scope, ask once in chat, using their language. For
example: “Should I listen for canvas requests, comments on Checkout, both,
or neither?” Name the relevant HTML review. Skip choices that do not apply.
If the user already gave an instruction, follow it without asking again.

Explain what each choice covers before starting a listener. The canvas queue
receives explicit **Send to agent** requests. Ordinary comments, drawings and
stickies stay on the canvas or HTML review until someone sends them. Read
them on demand. The local HTML watcher receives comments marked **Send to
agent** on that review. Hosted HTML comments are available through
`threads list`. An embedded HTML handoff goes to the canvas queue.

## Choose delivery for this agent session

Once the user opts in, check what this harness can actually deliver to the
current conversation. Set up the best available option for the chosen scope.

1. Prefer a native monitor that can wake this session with each line of
   output. Use the matching watch command in [feedback](feedback.md) or [canvas requests](canvas-requests.md). If the host delivers output
   only on completion, use a one-shot watch in a background task that reports
   back here. Rearm it after handling the request. Renew expiring monitors.
2. If the harness supports an existing-session dispatcher, use the matching
   adapter in the corresponding guide with the exact session ID. A background shell that only
   writes logs cannot wake the conversation. Never guess a session ID.
   The two Codex dispatchers require exclusive use of their target session.
   Never run both in one session.
3. If live delivery is unavailable, check the chosen sources at natural
   checkpoints while working and before handing back control. Use
   `scena canvas requests list "$board"` and `scena threads list "$review" --agent`
   as appropriate. Keep the same profile and server. Avoid polling in an
   open turn. Tell the user which sources still need a manual check.

For all canvas comments, compare thread messages across `scena canvas show`
snapshots. A native monitor can filter `scena canvas watch "$board" --follow`
for new messages. Read placed HTML reviews separately. Monitoring ordinary
comments does not authorize edits or replies.

Verify that the chosen monitor or worker started. Report what it covers,
what it cannot deliver and whether it stops when the session ends. Never
start a listener for “neither”. Use one consumer per queue. Deduplicate
replayed deliveries by board/request ID or by standalone review/thread ID.
Two canvas requests can refer to the same thread. Handle and acknowledge
each request separately.
