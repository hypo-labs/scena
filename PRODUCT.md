# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

The primary user is an artifact author who works with a coding agent. The author opens a technical proposal, prototype, or dashboard in a browser and reviews it in use. Invited reviewers are a secondary audience for browser-link sharing.

## Product Purpose

An author can step through a migration diagram, comment on the cutover step, and ask their agent to address that comment. The agent can find the target from the thread. The author sees the updated artifact in the open review and decides whether the change answers the comment.

## Operating Context

The local review runs on the author's machine. The author opens an artifact with `/scena` and asks their usual agent to answer a comment, propose a change, or edit the artifact. Scena reloads the open review when the files change. [Local review guide](docs/misc/howto-local-review.md)

## Capabilities and Constraints

- Artifact files and local review comments stay on the author's machine. The author can copy or version the files and open the artifact outside Scena.
- The artifact's controls work by default. Comment mode lets the reviewer attach a comment to an element or a passage.
- When a revision removes a target or makes it ambiguous, keep the thread and its original context available.
- Reviewers can follow the system appearance or choose light or dark controls. The review shell leaves the artifact in control of its own layout, type, colors, and color scheme. [Review interface](docs/product/review-ui.md)
- A guest link shares one local review while the author is online. Publishing to a team instance keeps a review online when the author is away. [Product vision](docs/product/vision.md)

## Product Principles

- Review the artifact in use. Give it the space and controls needed to try the interaction under discussion.
- Keep feedback tied to what the reviewer saw. They should be able to reopen a thread and recover its context after an edit.
- Let authors control their files, choose their coding agent, and decide which feedback to act on.
