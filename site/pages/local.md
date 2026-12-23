# Local-first reviews

Keep the working HTML in your project. Scena runs the review on your machine and stores the conversation in your local profile.

## Open your project

```sh
scena open ./index.html
```

Try a control in the browser, then save a change in your editor. Scena refreshes the preview in place. Use **Pick element** to mark a control, or select text and choose **Comment**.

<!-- loop -->

## What stays on your machine

The HTML contains the artifact itself. Scena keeps review data, including revisions and comments, in [your profile](/docs/profiles/). A teammate who opens a copy of the HTML sees the artifact without the review history.

You can use a self-contained artifact offline. Your coding agent may still need a network connection. Check what your agent sends to its provider before sharing private material.

## Continue a review

Open the original file again from the same profile. Scena reuses its review.

```sh
scena open ./index.html
```

If you saved the review ID, you can run `scena open --review REVIEW_ID` instead.
If you set `SCENA_REMOTE` for a hosted instance, run `unset SCENA_REMOTE`
before working with local threads.

## Invite someone

[Share a temporary link](/docs/sharing/) while the review is running, or [publish the HTML](/docs/publishing/) to an instance you run. Publishing starts a new hosted conversation. To move an existing conversation and its revisions, [transfer the local review](/docs/publishing/#transfer-a-local-review-with-its-history).

## Run without a desktop

Use `scena open ./index.html --no-browser` to print the review information without launching a browser. Open the private launcher on the owner's machine. The plain local HTTP link permits reading and resolving threads. Use the launcher to post comments and replies. For another device, use [the sharing guide](/docs/sharing/).
