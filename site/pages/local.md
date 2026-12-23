# Local-first reviews

Keep the working HTML in your project. Scena runs the review on your machine and stores the conversation in your local profile.

## Open your project

```sh
scena open ./index.html --local
```

Try a control in the browser, then save a change in your editor. Scena refreshes the preview in place. Use **Pick element** to mark a control, or select text and choose **Comment**.

<!-- loop -->

## What stays on your machine

The HTML contains the artifact itself. Scena keeps review data, including revisions and comments, in [your profile](/docs/profiles/). A teammate who opens a copy of the HTML sees the artifact without the review history.

You can use a self-contained artifact offline. Your coding agent may still need a network connection. Check what your agent sends to its provider before sharing private material.

## Continue a review

Open the original file again from the same profile. Scena reuses its review.

```sh
scena open ./index.html --local
```

If you saved the review ID, run `scena open --review REVIEW_ID --local`.
Use `--local` on thread and canvas commands to keep working with your local
profile even when you have a saved server.

## Invite someone

[Share a temporary link](/docs/sharing/) while the review is running, or [publish the HTML](/docs/publishing/) to an instance you run. Publishing starts a new hosted conversation. To move an existing conversation and its revisions, [transfer the local review](/docs/publishing/#transfer-a-local-review-with-its-history).

## Notifications

Run `scena home --local` and select the bell to see new feedback across your local
reviews. Open a notification to go to the conversation. Without Home access,
the bell in a private review covers that review only.

Open the gear in **Notifications** to change your defaults. You can turn off
banners and still use the bell. To silence one review, use the bell in its
conversation.

Scena reads the following defaults from `~/.config/scena/config.json`.
You can omit any setting that matches the default.

```json
{
  "notifications": {
    "web_toasts": true,
    "agent_replies": true,
    "system": false
  }
}
```

Set `agent_replies = false` to keep notifications from people only.
Set `system = true` if you want desktop notifications while the local service
runs, even with the browser closed. These can show the sender, target and
first line of a message on your desktop.

On Linux, Scena uses the desktop notification service over D-Bus. On macOS,
Scena uses `terminal-notifier` when available and falls back to the built-in
notification service. The built-in alert shows the message. To open its
thread, use the bell in Scena or install `terminal-notifier` for clickable
alerts. Allow notifications in your operating system settings.

If you set an absolute `XDG_CONFIG_HOME`, Scena uses `$XDG_CONFIG_HOME/scena/config.json`.
Set `SCENA_CONFIG` to an absolute file path to override both locations.
Local profiles share these defaults unless you give them separate configuration
files. You can also ask your agent to use the Scena skill to change one setting.

## Run without a desktop

Use `scena open ./index.html --local --no-browser` to print the review information without launching a browser. Open the private launcher on the owner's machine. The plain local HTTP link permits reading and resolving threads. Use the launcher to post comments and replies. For another device, use [the sharing guide](/docs/sharing/).
