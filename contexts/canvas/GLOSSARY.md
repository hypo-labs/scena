# Canvas

A canvas brings previews, drawings and feedback together in one shared space.

## Language

**Canvas**:
A space with its own layout, objects, threads and access rules.
_Avoid_: Board, HTML artifact

**Object**:
An individually positioned element of a **Canvas**, such as a drawing, note or **Placement**.

**Placement**:
An **Object** that puts a review or another **Canvas** at a particular position and size.
_Avoid_: Copy, revision

**Card**:
The visible container for a **Placement** and its controls.

**Nested canvas**:
A **Canvas** referenced by a **Card** on another canvas. It can appear on multiple canvases.
_Avoid_: Embedded copy, sub-board

**Canvas thread**:
A conversation about an area or one or more **Objects**. A comment on HTML inside a **Card** belongs to the review instead.
_Avoid_: Agent request

**Canvas connection**:
A directed path between **Placements** that a presenter can follow.
_Avoid_: External connection

**Frame**:
An **Object** that groups content within a region of a **Canvas**.

**Slide**:
A **Frame** in the presentation sequence.

**Published presentation**:
A read-only snapshot of the included **Slides** and reveal steps.
_Avoid_: Shared canvas
