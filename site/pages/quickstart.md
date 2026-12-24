# Quickstart

Open a sample HTML review, point to a paragraph, and ask your agent to change it.

## Start with your agent

Paste this prompt into Codex or another coding agent with terminal access.

```text
Install Scena and its skill from https://scena.hypolabs.co/docs/install/ if needed. Keep my existing settings. Ask where to open the sample if I have no default. Confirm before uploading. Show me how to request one change.
```

If the agent needs a restart, reopen it and ask it to use the Scena skill to open the sample.

## Choose where to work

<div class="destinations" role="group" aria-label="Review destination">
<label><input type="radio" name="destination" value="local" checked> This computer</label>
<label><input type="radio" name="destination" value="server"> Existing server</label>
<div>
<p>Start here for a private draft. Keep Scena running while you review the file.</p>
<p>On your iPad, ask for a Tailscale link with comment access. You can also use a trusted private network. Keep your computer awake and the author link private.</p>
</div>
<div>
<p>Use a server when teammates need access while your computer is off. Give your agent the Scena app URL and sign in if needed.</p>
<p>Check the organization and who can open the review before you approve the upload.</p>
</div>
</div>

If your CLI supports `scena default`, ask the agent to remember this computer, Tailscale, or a server across projects. Say “local this time” for a private draft. With older versions, tell the agent where to open each review.

<span id="leave-a-comment"></span>

## Make one change

1. In **Our first review**, choose **Select element** and click or tap the proposal.
2. Type “Start with a launch checklist.” Choose **Post comment**.
3. Ask your agent to find the launch checklist comment in this review and make the edit.
4. Check the updated preview. Open **Threads** and resolve the comment if the change looks right.

If your agent [listens for feedback](/docs/delivery/), select **Send to agent** and choose **Post and send** instead. The comment stays queued until an agent picks it up and acknowledges it.

## Move to a server

Confirm the server, organization, and audience before you upload the file.

- **Continue the conversation.** Open **Preview options** in the local review and choose [Transfer review](/docs/publishing/#transfer-a-local-review-with-its-history). The server keeps the comments and earlier revisions. The local history becomes read-only.
- **Start a separate review.** Ask your agent to [publish the HTML](/docs/publishing/) as a new review. The original conversation stays local.

Keep editing the file on your computer. Publish each update to the same hosted review ID to keep the team's link and discussion.

For a canvas, ask the agent to publish a copy with its artifacts. Open **Share** and choose who can comment. Grant **Editor** to each teammate who needs to change the canvas. Copy the new link and share it with them. The local and hosted copies are independent.

## Start without an agent

[Install the CLI](/docs/install/#cli-only) and run `scena start --local` to try the sample on this computer. See [setup options](/docs/start/) for other devices.

Open the local Home page (`scena --local home` on versions with saved destinations) and choose **New canvas**. Draw freely or choose **Add artifact** to place an existing review. Select a drawing and choose **Comment on selection** to attach feedback to that mark. Use **Comment area** to drag across a region of the [canvas](/docs/canvas/). **Comment on artifact** also shows it in the review.
