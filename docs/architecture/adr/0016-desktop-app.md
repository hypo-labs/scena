# ADR 0016 — Desktop app

**Status** Accepted.

The desktop app in [app/](../../../app/) is a client of Scena. It joins a conversation with a coding agent to the review interface. Scena keeps reviews, canvases, permissions and discussion. The app keeps conversations, preferences and links to other instances.

**One interface.** The app shows Scena's own pages in a web view. GPUI draws the window, the sidebar and the conversation, and composites them over the page. The app does not draw canvases or artifacts itself.

**Access through the command line.** The app reads and changes Scena with the `scena` command, which holds the owner token and hosted credentials. Every command names its destination with `--local` or `--remote`, so the destination saved with `scena default set` never redirects the app. Signing in and out run `scena auth login` and `scena auth logout`: the browser and the command hold the exchange, and the app only learns the account's name. A canvas shared with a private link is reached through that link, with the role it carries, and the app keeps the link in its own folder. Local pages open through the private launcher. The one exception reads the local review catalog over loopback, because the command lists reviews of hosted instances only.

**A conversation belongs to what is open.** Opening a canvas or an artifact brings its conversation. Before each message the app reads that subject from Scena and tells the agent its contents, the open comments, what the person selected and what is in view. When it has drawings, images or pages, the app also sends a picture of the page as the person sees it. On a canvas the agent draws on that canvas and does not open something else.

**The app lays out drawings.** The agent says what belongs together and the app finds the places, so that shapes do not overlap. Changes are applied to the version of the canvas they were made for, and applied again on the newer one when a person changed it meanwhile.

**A confined agent.** Yokai starts the author's own agent in the macOS sandbox. The agent writes in the artifacts folder and in folders the author added, and cannot read the Scena profile. For an open artifact whose file is elsewhere, the app puts a copy to read in `.scena` inside the artifacts folder. The sandbox leaves the network open. Where the sandbox is missing, the agent does not start.

**Commands are requests.** The agent acts on Scena by writing lines in its answer. The app checks each one and carries it out once. Files must resolve inside a folder the agent was given. The agent can remove only canvas objects it added. It cannot publish a file to a hosted instance. Failed lines are reported to the agent on its next turn.

**Comments keep their authority.** While a conversation is beside a local artifact or a canvas, the app consumes its agent queue under [ADR 0008](0008-agent-comment-delivery.md). A comment waits for the author to hand it over. The author can let their own comments start work at once. Comments from guests and from hosted instances always wait. While it listens to a canvas the agent is present there under its name. The canvas shows what the agent is doing, and what it draws is selected under its session. The conversation shows whether Scena hears it, and the app joins again by itself when that stops. **Echoes are the author's standing request.** For a canvas, the author can write one sentence that the agent carries out whenever people change that canvas. The app tells the agent what changed, quoted as data, and the author's sentence as the instruction. Changes made while the agent works are taken to be its own. On a local canvas an echo starts work once the canvas is quiet. On a hosted or shared canvas it waits for the author, like a comment from someone else. Listening pauses after five echoes in a row and when a turn fails.

On a canvas shared by link the agent is present and can draw, and reads no queue, because the queue belongs to the owner. A comment is acknowledged when it is answered or dismissed, so closing the app loses nothing. Processes that listen end with the app, including after a crash.
