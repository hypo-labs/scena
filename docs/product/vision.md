# Scena product vision

Scena is an open-source tool for creating and reviewing interactive artifacts with people and coding agents. The artifact is where the review happens. Authors and their peers can point to what they see, discuss it, and follow changes as they happen.

A technical proposal might have a diagram you can step through. A prototype might have screens you can navigate. A dashboard might let you filter the data behind a chart. Templates can give authors a place to start, and a freeform artifact leaves the rest up to them.

## What stays true

- Authors control their files. An artifact can live in a temporary folder or a repository. Authors can copy it, version it, and open it outside Scena.
- Review threads belong next to the text or element people are discussing. Inspect mode lets reviewers point at a part of the rendered artifact or select a passage. When an edit removes the target, the thread keeps the original context.
- Authors use the coding agent they already work with. At first, the author calls the agent and decides whether to ask for an answer, a proposal, or a change.
- A review has one home. Sharing a link can give someone access to the same local review. Publishing makes a review available on an instance the team runs.

## The first local review

Start with one author, their usual agent, and a technical proposal they want to work through. The author asks for it with `/scena` and opens it in a browser. Say the proposal walks through a service migration. The author steps through the diagram and comments on the cutover step.

> Where do we check whether it's safe to switch traffic?

Back in the agent's chat, the author asks it to address that comment. The agent gets the thread and can tell which step the author meant. It adds the missing check to the proposal, and the open page updates as the files change. The author reads the change and decides whether it answers the comment.

That first workflow is ready when the author can:

1. Create and open an interactive proposal from `/scena` using their usual agent.
2. Comment on part of the proposal and come back to that thread after reopening it.
3. Refer to the comment in chat without having to describe the same part of the page again.
4. See the change on the open page and check it against the original comment.
5. Copy the artifact files elsewhere and use the proposal's main interaction outside Scena.

## Where the review lives

- **On the author's machine.** The HTML lives in the folder the author chooses. Scena stores the conversation locally. A revocable tunnel invite can give a guest access to that same review while the author is online.
- **On a team instance.** Publishing an HTML file creates a review on the server. The team can open it and comment while the author is away. The operator chooses where to run the server and store its data.
- **A planned local review transfer.** The author can send the HTML, conversation, and versions referenced by comments as one transfer. Once the server confirms receipt, it becomes responsible for the review. The editable file stays with the author. Later publications update the same link and preserve the conversation.

The trusted-network release relies on network reachability. Authenticated hosting adds identity provider sign-in and applies review permissions to the page, preview, previous versions, and downloads. The CLI connects to the chosen instance. Reviewers use the browser.

[Backlog](../../BACKLOG.md) · [Scena documentation](../readme.md)
