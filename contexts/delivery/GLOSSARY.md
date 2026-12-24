# Agent delivery

Agent delivery tracks work that people explicitly send to an agent. A thread can exist without a request.

## Language

**Agent request**:
A request to act on feedback with the context saved at send time. An agent can receive it after the author closes the preview.
_Avoid_: Comment, submission, access request

**Agent queue**:
Pending **Agent requests** for a review or canvas and their intended recipient.
_Avoid_: Inbox, form queue

**Agent session**:
A specific connected agent that can receive an **Agent request**. A request addressed to that session is reserved for it.
_Avoid_: Browser session

**Acknowledgment**:
Confirmation that a consumer received an **Agent request**. It says nothing about whether the proposed change worked.
_Avoid_: Resolution, completion

**Outcome**:
The result a recipient records for an **Agent request**, such as completion or failure.
_Avoid_: Thread status

**Form submission**:
A structured response sent from an HTML artifact with the revision the reviewer saw.
_Avoid_: Agent request, comment

**Form queue**:
The **Form submissions** awaiting processing for a review. A submission can arrive without a thread.
_Avoid_: Agent queue
