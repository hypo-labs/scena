# Scena artifact depth and interaction study

On December 13, 2026, we tested whether Scena's authoring guidance constrains
how much a reader can learn or do with an artifact. We used three rounds to
look at task complexity, prompt clarity, and interaction design.

The [skill](../../../.agents/skills/scena/SKILL.md) now asks agents to infer what
the reader needs to understand, decide, or try. It ties the format and depth to
that task. For a sequence, it asks for the main progression and an explanation
of the transitions. It also asks the author to try the reader's task in an
offline copy.

## Depth across tasks

The [study report](depth-comparison/report.html) includes the research on
Claude Artifacts, Gemini Canvas, ChatGPT Canvas, v0, and related projects.
It also explains the test and shows the results. The three tasks were a
[short reminder](depth-comparison/briefs/notice.md), a
[decision memo](depth-comparison/briefs/memo.md), and a
[rehearsal](depth-comparison/briefs/rehearsal.md).

Independent GPT-6.2 Sol authors at high effort made one artifact per task and
condition. They used the [portable HTML instructions](portable-html.md), the
[Scena skill at the start of the study](https://github.com/vmarcosp/scena/blob/e17c4767ae12a4c8be6306f5d857818bb7be9fd2/.agents/skills/scena/SKILL.md),
or that same skill with the paragraph reproduced in the report. The
[condition map](depth-comparison/conditions.tsv) identifies all nine samples.

The [blind Astra assessment](depth-comparison/astra-notes.md) gave every
sample the maximum under the [rubric](depth-comparison/rubric.md). The written
notes record differences the score misses. The expanded skill produced a
rehearsal with an inspectable diff and a case where two checks fail at once.
The study used one generation per cell.

## Prompt clarity on one topic

The [open prompt](prompt-clarity/briefs/open.md) asked for an artifact about
reviewing HTML in Scena. The [decision prompt](prompt-clarity/briefs/decision.md)
asked for help choosing a review mode. All eight authors received the
[same notes](prompt-clarity/briefs/notes.md). The
[protocol](prompt-clarity/protocol.md) and
[assignments](prompt-clarity/assignment.tsv) capture the setup.

The four open prompts produced reading guides. The four decision prompts
produced working selectors. The two decision artifacts with the skill let
readers combine audience and author availability. If the same external
guest needs access while the author's machine is off, the recommendation
changes from a tunnel to authenticated hosting. See the
[blind review](prompt-clarity/astra-blind.md) for examples and caveats.
There were two independent generations per condition on one topic.

## French Revolution timeline

These examples show what different interaction requests produced with the
updated skill. The authoring sources included historical notes. The outputs
contain the resulting synthesis, public source citations, and credits.

| Artifact | Request and author | Reader task |
| --- | --- | --- |
| [Session timeline](french-revolution/session-timeline.html) | The main GPT-6.2 Sol session at high effort used the original request. | Read the sequence and compare forms of government. |
| [Sequence](french-revolution/sequence.html) | [Prompt](french-revolution/sequence-prompt.md), new GPT-6.2 Sol agent at high effort. | Jump between phases and open more context for an event. |
| [Exploration](french-revolution/exploration.html) | [Prompt](french-revolution/exploration-prompt.md), a follow-up for the same high-effort Sol author. | Switch between guided and continuous reading, highlight a theme, and compare voting rules. |
| [Investigation](french-revolution/investigation.html) | [Prompt](french-revolution/investigation-prompt.md), new GPT-6.2 Sol agent at medium effort. | Compare any two moments, open evidence, and return to the same reading position. |

In the investigation example, start in 1791 and choose the voting thread.
Compare with 1792 and open the evidence for each year's rules. Closing the
comparison returns to the same year, thread, focus, and scroll position.
We checked that path in Chromium offline at 320, 390, and 1280 pixels and
in a local Scena preview. These examples show what the requests elicited.
The prompts, author context, and reasoning effort differ across versions.

## Open an artifact

Open any archived HTML file in a browser, or open it as a Scena review
from the repository root.

~~~sh
scena open docs/research/artifact-depth/french-revolution/investigation.html
~~~

Each HTML file contains its own assets. Both experimental rounds include the
recorded [depth checks](depth-comparison/browser-results.json) and
[prompt checks](prompt-clarity/browser-results.json).
