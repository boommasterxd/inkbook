# Prepared Selection Groups

## Context

Updating a transform on every mounted selected element repeats SVG attribute and
style work during continuous gestures. The scene can share a transform when its
existing retained nodes form a valid, profitable set of contiguous paint-order
runs. Grouping is a presentation optimization; the Store and saved SVG retain
their complete element identities, geometry, order and connections.

## Ownership and admission

The existing scene scheduler prepares and validates a plan through its shared
deadline. Preparation retains the original selection identity and a version-bound
render-order cursor. It checks every selected ID while grouping only mounted
members. Unselected or missing ranks and band boundaries split the runs. Up to
three of the longest contiguous runs can share parents, including separate runs
in the same band. Other mounted members keep individual feedback. A plan must
save transform surfaces and its initial exceptions must fit the snapshot budget.
The selection identity, Store order and geometry versions must remain valid.

Canonical snapshot path costs, including filled arrow nodes, remain bounded by
the existing 256-path preview capacity. The initial cohort follows mount order
and stays stable as a resize moves its members across viewport edges.
When the requested matrix becomes singular, the existing direct writer takes
over for the gesture. Pressure fills and filled arrow nodes can still publish
their canonical snapshots under the last invertible physical parent.

An entering selected root receives individual feedback in its own rank.
It can leave this temporary set when neither its original nor its transformed
bounds require it. The original runs stay intact through the gesture. Selection
changes and canonical reconciliation release their temporary membership.

## Gesture and commit behavior

The scene owns the prepared ink and selection-indicator parents. The physical
parent matrices stay invertible, including during a zero-scale gesture. Required
per-element residuals use the existing feedback writer and canonical snapshot
pipeline. No additional singular-paint surface, retry queue or rendering engine
is retained.

Move and Rotate supply numeric matrix coefficients and the original selection
identity only when every selected element participates in the affine preview.
Selected connected-line or arrow exceptions retain their existing producer and
per-element path. A ready full-selection Move uses the same group owner and lazy
transform view as Resize; it does not construct another per-element transform
map or materialize new model geometry for pointer feedback.

An early Move retains complete individual feedback while the existing central
frame admission advances pending selection traces and group preparation before
the immediate input writer. Admission may accept only the same selection's
fully published finite translation on unchanged mounted geometry, without
loosening ordinary canonical-member validation. Once the group is ready, its
last complete local translation `B` remains on the members and the shared parent
publishes `M * inverse(B)` for the current requested translation `M`. This avoids
an atomic per-member reset. The temporary local basis is separate from snapshot
bases and model commits. Commit uses the existing canonical prefix/suffix drain;
Cancel retains `inverse(B)` until original canonical geometry has replaced each
local basis. An owned Cancel drain receives the same early admission when a new
selection starts moving; another local basis is adopted only after that drain
finishes. Non-translation requests retain the existing admission rules.

Canonical publication adopts complete element geometry with its Auto or fixed RGBA paint.
Viewport readmission keeps a previously hidden member on the existing geometry
dirty queue until its canonical pose is ready. Incomplete text and pressure
geometry preparation resumes under the same central deadline before visibility
is restored.

A preview owner retains at most one computed feedback transform for members
without a canonical snapshot basis. Its key includes request identity, version
and zoom. Individual snapshot bases remain independent; request replacement and
release clear the retained result.

Production matrix metadata composes retained transforms numerically across
overlapping commits. The existing commit handoff, visibility reconciliation and
central canonical drain preserve the last complete preview. Offscreen members
do not build replacement geometry until required for visibility; they must have
current canonical geometry before readmission exposes their paint. Cancellation,
selection changes, stale plans and presentation disposal release their owners.

Prepared inactive nodes retain natural SVG paint. Only transformed run parents
activate their finite local width/dash palette. Camera changes do not rewrite a
selection palette on the SVG root or modify a stylesheet.

## Verification boundary

When changing these paths, observe actual SVG writes and ownership, geometry publication,
snapshot admission, ordering, cancellation, overlapping gestures, viewport reentry
and cleanup under the injected scheduler. Follow [direct runtime verification](../performance-ci.md#direct-runtime-verification).
Native Obsidian verification compares complete persisted documents as well as
input feedback, release, pan, zoom, scrolling and intermediate visible geometry.
Callback timing, browser layout/paint and physical presentation remain distinct
measurements. Grouping does not promise constant-time model commits or browser
paint, change persisted file size, or establish physical mobile-device latency.
