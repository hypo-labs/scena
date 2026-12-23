# Quickstart

Try a sample review and ask your agent to revise it. [Compare setup options by audience and network](/docs/start/).

## Open a review

[Install Scena and its skill](/docs/install/) and restart your agent. Ask it
to open a sample Scena review, or give it a path to your own HTML file. Tell
it if someone else needs to open the review.

To choose in a terminal, run the wizard. It opens the built-in sample unless
you pass an HTML path. If you have saved a destination, use `scena start --local`
for a sample on this computer.

```sh
scena start
```

Choose **This computer** for your first review. To remember your choice,
run `scena default set --local`. See [Choose a review setup](/docs/start/)
for sharing and hosting options.

## Leave a comment

For a local review, open the private launcher on the author's computer.
A read-only link does not allow comments. Guests need a named invitation.
On a server with sign-in, ask for comment access if needed.

1. Expand the bottom toolbar if needed.
2. Choose **Pick element**, then select a heading or control. You can also select text and choose **Comment**.
3. Write a comment and choose **Post comment**.
4. Open the thread menu and choose **Copy reference**.

## Revise the file

Give your agent the reference and tell it what to change. If you installed the Scena skill during this session, restart the agent first.

> Read Scena thread `<review-id>/<thread-id>`. Shorten the selected heading, then verify the change in the open review.

For a local review, Scena refreshes the preview when the agent saves a valid
revision. For a hosted review, publish the updated HTML to the same review ID
to keep the URL and conversation.

```sh
scena publish ./proposal.html --remote "$APP_URL" --review "$REVIEW_ID"
```

Open **Threads** to check the original feedback, then resolve the thread if the change addresses it. See [review controls](/docs/review/) and [agent setup](/docs/agents/).
