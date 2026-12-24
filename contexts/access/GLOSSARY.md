# Access

Access determines who can see or change a review or canvas and which copy a link opens.

## Language

### People and permissions

**Instance**:
A Scena installation that hosts reviews and canvases under one access policy.

**Account**:
A person's identity on an authenticated **Instance**. Admission alone gives no organization membership.
_Avoid_: Member

**Organization**:
A group on an authenticated **Instance** that owns reviews and canvases.
_Avoid_: Instance, workspace

**Member**:
An **Account** that belongs to a particular **Organization**.
_Avoid_: Signed-in user

**Role**:
A set of permissions for a review or canvas, such as Viewer, Commenter or Editor.

**Grant**:
An assignment of a **Role** to a person or an **Organization** for a particular resource.
_Avoid_: Invitation, membership

**Manage access**:
Permission to change who can use a resource. Editing the content and managing access are separate permissions.
_Avoid_: Editor

**Access request**:
A person's request for permission to use a resource.
_Avoid_: Agent request

### Links and copies

**Private launcher**:
A link for the local author that opens Home, a review or a canvas with its own permissions.
_Avoid_: Share link

**Peer link**:
A scoped link to the author's running local review or canvas.
_Avoid_: Hosted copy, public link

**Guest invite**:
Temporary access to a local review for someone outside the author's private network.
_Avoid_: Organization invitation

**Hosted publication**:
A copy of an artifact or canvas on an **Instance**. Publishing another revision to the same hosted review preserves its threads.
_Avoid_: Transfer, public link

**Public link**:
A read-only link to a specific approved HTML revision and title, without the review's private threads.
_Avoid_: Review URL, guest invite
