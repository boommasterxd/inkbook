# Editor Tools

## Tool Cursors

All mouse and pen creation tools and both selection-area modes use the native system `crosshair` cursor at the exact input point; Inkbook does not draw a substitute crosshair. An 18-CSS-pixel icon sits at a fixed screen offset of 10 pixels right and 28 pixels above that point. It uses the same registered icon and variant as the toolbar, including all arrow start/end combinations and 2D/3D coordinate systems. Drawing icons use the configured tool color, shapes use their outline color, and selection icons use the host's neutral foreground. Icons preserve configured color alpha and tool opacity. Closed-shape icons show outline and fill colors with independent outline and fill opacity; a null fill remains unfilled. Width, pressure, and dash patterns do not change the icon geometry. The native crosshair and offset icon remain visible throughout drawing and after release, without a filled stroke-width preview or visibility handoff.

Movable selections use the system `move` cursor only after movement crosses the existing drag threshold. Hovering a movable body or pressing without dragging retains the tool feedback. Secondary-button presses also retain the tool feedback until page dragging is accepted, so opening a context menu does not flash a `grabbing` cursor. Resize handles use the directional system resize cursor matching their visible orientation. Rotation uses `grab` before dragging and `grabbing` during dragging; accepted page dragging uses `grabbing`. These interactions replace the crosshair and icon. Temporary eraser input follows the existing input-arbitration rules. Touch does not show tool icons or hover feedback.

Eraser feedback replaces the icon with one unfilled circle with alternating white and black 4-CSS-pixel segments centered on the crosshair. A solid black base and a white dashed layer of the same width keep the circumference visible on light images and dark canvas backgrounds in either theme. Its radius comes from the same configured CSS-pixel radius used by hit testing; the page-space hit radius is that value divided by zoom. Its continuous swept whole-element behavior is defined under [Eraser](#eraser). The ring remains visible during an accepted eraser gesture, including touch erasing; mouse and pen retain the native crosshair. Wheel and keyboard zoom are disabled while an eraser gesture is active; a layout resize cancels it before changing scale, preserving equality with the gesture's captured hit radius. Menu interaction, disabled input, navigation, pointer cancellation, owning-window blur, pointer departure, and presentation disposal suppress or clear incompatible feedback.

Some Wayland Chromium versions report pen proximity loss as a mouse `pointerleave` with a different pointer ID. An unpressed mouse leave with no related target clears idle pen feedback only; active gestures, handle drags, internal target transitions, and foreign touch or pen departures retain pointer ownership. Fresh input restores the decoration without polling or timeouts.

The icon and ring are decorative additions to the native cursor; Inkbook does not hide or replace it. System-cursor changes occur when the resolved interaction changes. Rendering ownership and scheduling are defined in [Rendering and Performance](rendering-and-performance.md#tool-cursor-rendering).

## Select

The Select tool is used to select and edit existing elements.

The focused canvas also supports logical object navigation and explicit geometry editing through the fixed [canvas keyboard controls](keyboard-shortcuts.md#canvas-object-navigation-and-geometry-editing). Keyboard edits reuse the same Move, resize, rotation, endpoint, bend, coordinate-system, and table-separator handles that the current selection exposes, together with the existing validation, history, and cancellation boundaries. Locked elements remain selectable but follow the [element lock rules](#element-locks). The keyboard contract defines exact step sizes, disabled snapping, announcements, reveal behavior, and normal focus exit.

Available interactions:

- With mouse or pen input, click an element to select it while Select is active. Selection resolves at release from the initial press position, and a plain click replaces the current selection. Movement up to and including 6 CSS pixels remains a click. The threshold uses the greatest excursion in each validated coalesced batch, so moving outward and returning before the batch ends still starts an area. That complete batch reaches the area preview once. Pending presses, including their cancellation, do not change selection; noncontact pen release coordinates do not turn a tap into a drag.
- With touch input, complete a short stationary tap to select an element regardless of the active tool. Contact alone, pan, and note scroll do not change selection. A touch drag moves an annotation only when it was already selected before contact.
- Drag from empty canvas or an unselected element with a mouse or pen while Select is active to draw either an axis-aligned rectangle or a freeform lasso area. Movement beyond 6 CSS pixels starts the configured area at the initial press position without first selecting or moving the element underneath. Pointer-down checks only the existing selection and its handles; document hit testing runs only for a confirmed click or a normal pen's 500 ms long press. Shift preserves the gesture-start selection for additive areas. Touch never creates a selection area and remains reserved for tap selection, navigation, pinch, and long press. Lasso is not a separate toolbar tool. The live selection-area outline uses a 1.5-CSS-pixel stroke with a 3-pixel SVG dash and 3-pixel gap, round caps, and round joins; the committed selection bounding box stays solid at 1.5 CSS pixels and its border is centered on the geometric selection frame without paint-width expansion. Resize anchors and handle positions use that same frame. Degenerate boxes do not acquire a minimum extent to draw the border. These widths and dash lengths stay constant through zoom.
- Hold `Ctrl` or `Cmd` while clicking to add one element without discarding the other selected elements. The configurable Select-all binding selects every element in all three render bands of the active Inkbook document when the canvas owns the shortcut scope. Its built-in value and the remaining bindings are defined in [Keyboard Shortcuts](keyboard-shortcuts.md).
- Move an existing selection with mouse, pen, or touch regardless of the active tool. Mouse movement begins beyond 2 CSS pixels; pen and touch retain the 6 CSS pixel threshold. The first feedback frame applies the complete displacement. A normal pen hold on selected geometry or with Select active opens the context menu after 500 ms while movement remains within 6 CSS pixels. It resolves an unselected target once at the initial press point only when the timer fires. A winning drag cancels the timer, and release after a long press cannot move or select again. Touch retains its long-press arbitration; mouse right-click remains independent. The selected overlay takes precedence over creation tools, while an explicit temporary eraser input remains destructive. Noncontact pen release coordinates never start or extend a Move or Lasso preview; the release retains any validated final contact samples before committing.
- With [Selection highlights](settings.md#selection-highlights) enabled (the default), selected annotations receive an opaque accent indicator along their geometric centerlines or logical contours. It uses a screen-fixed 1.5-CSS-pixel solid stroke with round caps and joins, including when the underlying ink is dashed or dotted. Pressure, pen width, highlighter width, and source opacity do not widen this indicator or modify document paint. Filled arrow decorations use their logical contours without half-outline-width expansion. A single-point stroke receives a round indicator dot. Disabling highlights removes optional indicators while retaining line and arrow center traces. A selected rectangle suppresses its coincident frame outline only while its contour indicator is mounted; its translucent selection fill and handles remain. Disabling highlights restores that frame outline. Indicators follow movement, rotation, resizing, and zoom, disappear on deselection, and are never persisted. Preparation and ownership are defined in [Rendering and Performance](rendering-and-performance.md#selection-highlight-geometry).
- Individual and group selection frames use geometric bounds without adding half the pen, highlighter, or outline width. Freehand bounds enclose smoothed centerline samples before simplification; shapes and tables use logical geometry; arrows and coordinate systems retain their geometric endpoint-decoration extents without paint expansion. A group frame encloses these bounds in its active orientation. Painted bounds remain authoritative for culling, page extent, hit testing, and area-selection predicates, as defined in [Bounds](file-format.md#bounds).
- Scale a single element or multi-selection using corner and side handles. Without text, scaling is free: a side handle changes only its selection-frame axis, including for tables inside a multi-selection, and holding Shift preserves the original selection-frame aspect ratio, including rotated elements and side handles. Shift may be pressed or released while dragging. A single text field always reflows through its side handles, including while Shift is held; its corner handles scale uniformly. Any multi-selection containing text always scales uniformly, including side-handle gestures. Uniform text scaling keeps the smallest base or explicit range font size at least 0.001 page units. See [Text Fields](text-fields.md#scope-and-interaction). The opposite corner or complete opposite side remains fixed in world coordinates throughout preview and commit. Geometry changes, but line and outline widths remain unchanged. All selection previews use the canonical element geometry and paint. Selecting, moving, or rotating an element never substitutes another brush representation. Constant-width freehand resize previews transform retained canonical centerlines with fixed stroke width. Pressure strokes and shapes use bounded canonical replacement snapshots with continuous residual-transform feedback as defined in [Rendering and Performance](rendering-and-performance.md). Pointer updates coalesce without changing brush width, pressure, or opacity. The bounding box remains tight through a precomputed geometric frame without paint expansion rather than materializing every selected element on each pointer frame. Every raw handle-pointer burst retains only its latest coordinates and modifier state for the next animation frame. Pointer release synchronously flushes that latest state before the exact commit, while cancellation, pointer-capture loss, and disposal discard it.
- Rotate a selection. Rotation briefly snaps to absolute multiples of 90 degrees within a five-screen-pixel arc around the rotation handle. While the magnet is active, a plain screen-space axis runs from the snapped handle through the selection center and extends by the same center-to-handle distance on the opposite side. The rotation guide has no cross, badge, or connector marker. The screen-space threshold is converted through the active zoom so higher zoom permits finer angular control. A single element snaps its final stored rotation, not the gesture delta, so reopening an element at 10 degrees and rotating it toward 90 degrees produces 90 degrees rather than 100 degrees. A multi-selection snaps the orientation of its active selection frame while preserving every relative element rotation. The live outline and handles use that current orientation even when connected selected lines require exact geometry. That frame retains its rotated orientation across subsequent move, scale, and zoom updates until the selection membership changes. Selecting one element again uses that element's stored rotation as the reference. The resulting rotation value is stored without a transient snap offset. Pointer release retains the last matching overlay while an asynchronous transform commit owns the graphic preview; success, cancellation, and failure settle it through the existing history handoff.
- Modify rectangles and ellipses using the same transform-backed scale handles as other box selections, so every frame and the final commit use one geometry path.
- Edit lines, arrows, and straight highlighters using their start and end handles. A singly selected linear element has no box or rotation handle, and its overlay is always the open centerline rather than a filled rectangular selection.
- Bend lines, arrows, and straight highlighters using an always-present middle handle. A straight linear element places this handle at its canonical midpoint so dragging it can introduce a curve. A curved element places it at the visible quadratic midpoint rather than the off-curve control point, and dragging the handle keeps that visible curve point under the pointer for unrotated and rotated elements. Bringing the visible handle back within 5 screen pixels of the straight segment canonicalizes the bend to `null`, so a later endpoint edit cannot restore an invisible historical curve. This straight-line magnet displays the complete endpoint chord and a plain cross at its midpoint. Away from the straight segment, bringing the handle within 5 screen pixels of the chord midpoint's perpendicular bisector centers it along the chord while preserving its perpendicular distance and therefore produces a symmetric curve. This symmetry magnet displays the perpendicular bisector from just beyond the chord through and just beyond the handle, plus a plain cross at the handle. Their screen-space thresholds are converted through the active zoom so higher zoom permits finer placement.
- During line, arrow, or straight-highlighter creation and endpoint editing, an endpoint within 5 CSS pixels of an absolute horizontal or vertical direction snaps briefly to that 90-degree direction. The threshold is converted through the active zoom. Angular snapping and linear direction guides activate only when the endpoint distance reaches 8 CSS pixels on screen, and disappear immediately below that length, including when an existing endpoint or bend is edited. Shorter geometry follows the pointer freely; this activation threshold never imposes a minimum element size. For lines and arrows, a valid semantic endpoint anchor always wins over angular snapping. Its target cross appears immediately, including at pointer-down and zero length; the direction-guide activation threshold never hides connection crosses. Straight highlighters use angle snapping without semantic endpoint anchors or connections. For a curved linear element, the angular chord guide remains hidden while the rendered curve is still bent. If an endpoint edit brings the rendered quadratic midpoint within the same zoom-dependent threshold of the prospective chord, that frame previews a straight element and displays the complete chord guide. The gesture-start bend remains authoritative for later drag frames, so leaving the straight threshold before release restores the curve. Releasing while the straight preview is active commits `bend: null`; only that committed state makes later endpoint edits remain straight until the bend handle is used again. Coordinate-system axis endpoints use the same zoom-dependent threshold at every 45 degrees. Moving the coordinate origin evaluates the same 45-degree directions from every fixed axis endpoint, chooses the closest eligible screen-space candidate, and keeps all axis endpoints fixed. A selected coordinate system draws every editable axis in the accent color. A selected table draws its editable header separator and every inner column separator in the accent color.

When Select is active without an element selection, its Style controls configure two independent session values. **Selection area** chooses Rectangle or Lasso through accessible icon buttons, and the Select toolbar icon mirrors the active choice. **Include elements** chooses Touched or Fully enclosed. An active element selection replaces these tool controls with only the style properties shared by its editable elements. Lasso is the built-in area, and Touched is the built-in inclusion rule. Touched includes an element when any visible painted geometry intersects or lies within the area. Fully enclosed includes it only when all visible painted geometry, including stroke width and arrow nodes, lies within the area. The same inclusion rule applies to both area shapes. Select owns mouse and pen area gestures independently of the finger-drawing toggle. Touch never starts a Rectangle or Lasso area gesture. A freeform lasso processes every coalesced input batch once, filters and simplifies in screen space through the gesture-start zoom, retains at most 512 points, and uses the same even-odd closed polygon for its visible fill and selection predicate. Simplification preserves the first and latest retained points and increases its bounded error tolerance only when the point budget is reached. Unchanged input with an unchanged camera performs no outline rebuild. The preview retains projected path segments, appends newly retained points, and invalidates the projected prefix on simplification or a changed affine camera basis; three basis projections detect zoom, pan, and scroll even when the projection callback identity is unchanged. Final SVG path assembly remains linear in retained points. Candidate lookup first queries the spatial index with the area bounds and never scans the complete element store. Additive selection uses the selection captured when the gesture began, so an unrelated later UI update cannot change the commit basis. A filled box or group selection can be moved with mouse, pen, or touch from every point inside its highlighted overlay, including transparent gaps between selected geometry, even while another creation tool is active. A single line or arrow remains movable only from its visible centerline or handles.

For a point hit, the spatial index limits the candidates to the pointer tolerance. If several candidates remain, the editor tests their current paint order from front to back (content, highlight, then image, highest rank first in each band). It stops at the first exact geometry hit.

Selection chrome and gesture startup reuse one Store-version-bound selected-record snapshot. A single freehand stroke additionally reuses one local geometric frame for its outline, handles, overlay hit test, and transform basis. Camera-only updates reproject that snapshot; membership or relevant Store changes invalidate it. Stroke preparation caches and resource ownership are defined in [Path Caches](rendering-and-performance.md#path-caches).

Lasso boundary and point-parity queries reuse a bounded Y-interval edge index for immutable point arrays created by the selection-area factory. Arrays supplied structurally without that ownership proof do not populate the cache. Up to 32 edges use a direct scan; larger polygons use a segment tree over 32 Y bins, avoiding duplication across every bin for long edges. Candidate bounds, capsule and polygon contact, point parity, and segment-containment checks query relevant edges while preserving even-odd semantics, inclusive boundaries, and each predicate's tolerance. For enclosure topology, larger owned polygons also retain conservative edge-block bounds and direction information. Blocks that cannot contribute an interior projection or a coincident edge are skipped. Remaining candidates undergo the exact resumable overlap and multiplicity tests so retraced edges retain even-odd behavior. Index construction and queries charge actual insertions, visited tree nodes and edge memberships, including duplicate visits, in batches of at most 32; exact edge tests also charge partial batches before early returns. The cache is weakly owned by the immutable polygon and the polygon remains limited to 512 points.

Area selection after pointer release uses resumable geometry and predicate steps. With the central scheduler, an admitted owner makes at least one bounded step of progress, then yields when the shared owning-window deadline is exhausted and publishes the complete result atomically; additive selection retains the gesture-start basis. Each candidate completion costs one unit. The stroke whole-bounds shortcut charges one unit for each cheap index, segment-clipping, or point-parity checkpoint of at most 32 insertions, visits, or segment tests; the underlying generators retain their raw work counts for direct work verification. Other lasso primitive and geometry checkpoints retain their existing charges. The deadline is checked after every checkpoint, including these weighted cheap batches. A completed painted primitive costs one unit for a rectangle or `1 + ceil(polygonPointCount / 32)` for a lasso. Small nested predicate and geometry-preparation checkpoints report their actual point, edge, or piece counts. Scheduling caps each numeric charge at 64 units; unmeasured expensive domain-geometry checkpoints and spatial batches retain the 64-unit charge. The deadline is checked after every checkpoint. Selection identity is rechecked after each quantum of 4,096 charged work units, with at most a 63-unit overrun; that quantum does not force another frame while shared time remains. The source and cancellation subscriptions remain active throughout preparation, and selection identity is rechecked before publication. Each step has bounded geometric work, rather than treating an entire long stroke as one step. Conservative whole-bounds acceptance avoids rebuilding geometry when containment is already proven. The stroke shortcut refines index AABB candidates with an inclusive segment-to-box clipping test, expanding each box by `1e-9 * (abs(edgeDx) + abs(edgeDy) + 1)` to conservatively retain near-boundary cases. Distant diagonal edges therefore do not force detailed stroke geometry merely because their AABBs overlap. When a stroke bounding box avoids the entire lasso boundary, one corner test also proves complete exclusion, so an outside result stops before constructing pressure geometry. For Touched lasso queries, a conservative precheck expands simplified pressure-capsule radii by `pressureContourOutwardError(width)` before preparing outward contour additions. If none of these expanded capsules touches the area, the additions cannot hit and their union preparation is skipped. The existing indexed predicates bound edge work, and a separate checkpoint after at most 32 capsules keeps even immediate bounds misses cancellable. Positioned strokes translate the precheck centers into page coordinates in resumable batches; world-space prepared pressure windows are not passed into local geometry. Fully enclosed selection and near-boundary cases retain complete addition preparation. A new gesture, document mutation, selection replacement, controller reset, or disposal cancels pending work, its scheduled frame, and subscriptions. Essential selection bounds and handles become visible when the result commits, independently of the deferred highlight queue.

The active-canvas input boundary validates browser-coalesced pen samples and admits at most 4,096 samples into one bounded frame batch. Freehand drawing, freehand highlighting, lasso, and erasing retain the ordered path samples needed for geometry while publishing live geometry or feedback at most once per animation frame. When the frame batch reaches its bound, deterministic endpoint-preserving compaction retains a representative ordered path instead of allowing unbounded memory growth. Drag-created shapes and straight highlighters retain only the latest endpoint for the next frame. Commit synchronously flushes the latest pending batch, while cancellation and capture loss discard it. Selection move and handle gestures apply the same frame cadence through their specialized projection and modifier-aware schedulers.

Every selection handle uses a larger invisible interaction target than its visible circle. At zoom 1 the radius is 13 CSS pixels for mouse, 16 for pen, and 24 for touch. The radius scales inversely with the square root of zoom and is clamped between 11 and 28 CSS pixels, so low and medium zoom remain forgiving while high zoom allows finer endpoint, bend, resize, and rotation control. Visible handle geometry remains screen-sized and unchanged. The rotation handle remains exactly 28 CSS pixels beyond the transformed top edge throughout resize and zoom, and selection frames and handles become fully visible immediately when selection results are adopted, independently of pending highlight work. Deselecting removes ink highlights on the next scene frame and may animate frame and handle opacity for 120 ms without scaling the overlay. This essential feedback runs before pending geometry work. A handle gesture captures the canonical visible geometry and the pointer-to-handle grab offset once. Every later preview and commit uses that immutable gesture snapshot, so touching an expanded target cannot cause an initial size jump and concurrent Store presentation updates cannot move the overlay away from its elements. Uniform resize projects pointer movement onto the original handle direction; perpendicular pointer noise has no scale component, and crossing the fixed anchor clamps the scale at zero without mirroring.

The vault-level Snapping settings apply to newly started gestures in every active presentation. The global switch disables snap behavior without changing the saved per-kind choices. Direct Line and Arrow creation also respect the independent `Snapping` switch in their active Style menu. Angle snapping controls selection rotation, linear directions, and coordinate-system editing. Bend snapping controls straight and symmetric bend magnets. Connection snapping controls creation, endpoint editing, and single-element movement attachment to semantic anchors. Structure snapping controls table separator magnets. A gesture snapshots these configured choices when it begins, so changing Settings cannot alter an interaction already in progress. Holding Alt temporarily inverts the effective snap enable state defined in [Settings](settings.md#snapping), preserving the per-kind choices. Pressing or releasing Alt during a gesture takes effect on the next pointer frame and never changes persisted settings.

An eligible primary mouse or pen action outside the selected geometry and its handles clears the selection before a creation tool continues. Select defers this change until an empty click releases or a nonadditive area begins; clicking an unselected element replaces or adds it at release. Claimed finger drawing clears at gesture start, before its creation preview begins. With finger drawing disabled, only a confirmed short empty-canvas tap clears the selection; contact that becomes note scroll, page pan, pinch, or long press preserves it. Context clicks also preserve the current selection. With an empty selection, ordinary primary mouse and pen input for Draw, Highlighter, or Eraser skips the pointer-down selection-target query. Select, touch, context gestures, and existing selections retain their usual targeting.

Selection movement checks contact and gesture thresholds against the validated raw samples, then projects only the last valid sample in each burst into page coordinates. During a move, the gesture reuses its starting outline and handle geometry while zoom is unchanged. It still projects the overlay to the current screen position and rebuilds exact geometry when a single connected element changes shape. The move resolves snapping, connected elements, the selection overlay, and page extent at most once per animation frame. Pointer release synchronously flushes the latest pending sample before commit; cancellation, capture loss, and disposal discard it. When a selection is dragged to the edge of the visible area, the plugin automatically continues scrolling and reprojects the held viewport point after every applied scroll frame. Autoscroll starts only within the final 24 CSS pixels inside each scroll-viewport edge; at 24 pixels or farther inward it is inactive. Speed increases quadratically from zero at the inner boundary to 960 CSS pixels per second exactly at the edge and remains capped beyond it, symmetrically in both directions. At 18, 12, and 6 pixels inward the requested speeds are 60, 240, and 540 CSS pixels per second. Frame deltas remain capped at twice the 60-Hz reference step after a delayed frame. If the preview needs additional space below the current page, the layout grows monotonically to the next writing-row-aligned height through the bounded 180-millisecond page transition. Preview growth never acquires passive scroll stabilization, so native autoscroll and pointer projection retain control. Cancellation animates back to the original height. A successful commit uses the greater of the Store maximum bottom and the final rendered preview bottom, so the embed never settles below moved or dependent geometry even when Store publication and gesture completion occur in adjacent frames.

Every annotation retains its exact page-space geometry when it is created, moved, scaled, rotated, or edited. A translated box or table derives its pivot from the canonical moved origin and unchanged canonical dimensions, preventing independent decimal rounding from invalidating an otherwise valid mixed-selection commit. Resize factors use the geometric selection-frame extents without paint expansion and the immutable initial pointer displacement, so the dragged handle retains its initial grab offset. Nonnegative dimensions, uniform-scale projection, and representable geometry for differently rotated boxes still constrain the requested position. Resize materialization measures the resulting geometric selection frame and applies one canonical correction translation so rounded stored geometry cannot move the opposite gesture anchor. The same correction is included in the live element transform, preventing a preview-to-commit jump for freehand strokes, shapes, tables, and other scalable elements. Portions beyond the fixed left, right, or top page edge are hidden by the active canvas and standalone SVG viewport, never translated back into view. Moving an annotation inward later reveals the preserved outside portion. Positive-y geometry continues to participate in automatic downward page growth.

Closed-shape and group selection polygons keep the translucent accent fill. A singly selected line or arrow remains unfilled. A move that would exceed the valid document coordinate range is rejected while preview, edge-drag, and pointer cleanup still complete normally.

## Arrange

Selected annotations can be reordered through four actions in the selection context menu:

- Bring forward
- Send backward
- Bring to front
- Send to back

Images occupy the bottom image band. Highlighter and straight-highlighter elements occupy the highlight band above images. Every other annotation occupies the content band above highlights. An arrange action changes order only inside each selected element's band, so a highlighter always remains below content. For a mixed or multi-element selection, each band is reordered independently and the selected elements retain their relative order. A successful arrange action is one undo step; an action that cannot change order creates no history entry.

## Draw

Draw is the actual pen tool.

Internally, a stroke consists of:

- a unique ID
- a list containing `x`, `y`, and pressure values
- color
- base width
- pressure sensitivity
- smoothing parameters
- creation time
- retained shape-space points and an optional position offset; committed moves retain the samples, while resizing changes the shape under the [file-format rules](file-format.md#freehand-strokes)

The default pen uses:

- color: Auto, stored as `{ type: "theme-text" }`
- width: 4 page units
- dynamic stroke width: enabled
- real pressure data when a pen is detected
- simulated pressure for a mouse or finger

Pressure rendering uses the canonical continuous pressure outline construction defined in [Rendering and Performance](rendering-and-performance.md#deterministic-stroke-construction). Pressure is interpolated continuously without display quantization.

In the default mode, the editor automatically detects whether input is more likely to come from a pen or a mouse. A smoother, simulated pressure curve is used for mouse and finger input.

## Hold to Shape

With both the global and Pen-session Hold to shape switches enabled, Draw can convert the current pen, mouse, or claimed finger stroke into a native shape. The Pen Style menu exposes the session switch beside Pressure sensitivity; [Pen defaults](settings.md#pen-defaults) define its default and precedence. Only the current uninterrupted stroke participates; earlier ink is never searched or replaced. Highlighter, selection, navigation, and context-menu long presses retain their own behavior.

The gesture snapshots its vault preferences when it starts. Screen-space movement beyond a fixed quiet anchor resets the hold, including an excursion that returns within one coalesced input batch. Movement within the configured tolerance and pressure-only changes do not reset it. After a quiet grace of `min(100 ms, holdDurationMs / 4)`, recognition may calculate through the central scheduler while the hold continues. The configured duration controls the earliest preview publication, not a delay before calculation. If preparation finishes later, the original ink remains visible until a valid candidate is ready.

A successful candidate appears behind the unchanged live stroke at 30 percent of its normal fill and outline opacity. It is non-interactive, absent from document bounds, history, hit testing, and export. This is immediate live-input feedback under the Animation Contract. Significant movement removes it immediately and starts a new hold attempt over the extended stroke. Capture loss, cancellation, detach, and disposal cancel timers and pending work. Stale work cannot publish.

Release commits the visible candidate as one normal Create history entry. If no candidate has been published, release commits the original stroke without waiting or replacing it later. Undo removes the resulting element; Redo restores it. Recognized elements use the same creation, validation, renderer, and persistence pipeline as their corresponding shape tools. Initial outline color, constant width, and opacity come from the captured pen defaults; closed shapes start unfilled, and the native tool's outline pattern is retained. They subsequently support the same normal shape styles, including fill. Recognition does not apply an additional direction snap.

With connection snapping enabled, a Draw gesture can show a provisional start-anchor marker without modifying its raw ink. Once a line or arrow is recognized, the existing native connection lookup checks both recognized geometric endpoints. The snapped candidate and completed anchor markers appear in the hold preview. This reuses the same spatial index, target validation, settings and temporary snapping override as normal line and arrow creation. Connections are stored as semantic anchor references and follow later target movement. Pending release lookup follows the existing [connection refinement contract](#line-and-arrow-connections), preserving the same Create history entry, curve, decorations and paint. Continued drawing cancels the candidate, its markers and its pending lookup; an unchanged held candidate reuses valid lookup results.

Supported targets are straight or quadratic curved lines and arrows, rectangle, ellipse/circle, triangle, diamond, parallelogram, octagon, and five-point star. A line can have any angle. Gentle bows favor a straight line; clear intentional curves retain their bend, while unsupported bends, ambiguous contours, and scribbles remain freehand. Rectangles tolerate an imperfect seam along one side and a short initial or final corner overshoot. An unresolved near-closed contour remains freehand rather than becoming an arrow on its closing seam. Stars accept both the outer contour and the usual crossing five-edge pentagram gesture. The native isosceles-triangle and fixed-parallelogram geometry still constrain fitting. Arrow recognition separates shaft geometry from both endpoint decorations. Circle, triangle and diamond contours may attach at their near boundary without drawing through their interior, in either stroke order; the resulting native endpoint is the decoration's outward tip. Disconnected arrowheads, tables, and coordinate systems are outside this single-stroke operation.

Preference ranges and defaults are canonical in [Settings](settings.md#hold-to-shape). Algorithm ownership, bounded work, and verification limits are recorded in [Hold-to-shape recognition](decisions/hold-to-shape-recognition.md).

## Highlighter

The highlighter uses the same input and rendering path as the pen, but differs visually:

- yellow by default
- 40 percent opacity
- constant width, independent of pressure
- 2.5 times the selected base width
- always rendered below regular pen strokes and shapes

This keeps text or ink beneath the highlighter visible.

New freehand highlighter samples store canonical pressure `0` and skip pressure and velocity simulation. Position retention, smoothing, and derived centerline geometry use the shared stroke pipeline. Existing files retain their stored pressure values unchanged; highlighter rendering remains independent of those values.

## Straight Highlighter

The straight highlighter uses the same input and rendering path as lines, but differs visually:

- yellow by default
- 40 percent opacity
- constant width, independent of pressure
- 2.5 times the selected base width
- always rendered below regular pen strokes and shapes

This keeps text or ink beneath the highlighter visible.

## Shapes

The toolbar has adjacent Active Shape and Shape Picker controls. The Active Shape control displays the exact currently selected shape icon and activates that shape tool. The Shape Picker opens the shape selection and updates the Active Shape control; it is not itself a drawing tool. The available shapes are:

- Line
- Arrow
- Rectangle
- Ellipse
- Triangle
- Octagon
- Parallelogram
- Diamond
- Star
- Coordinate System
- Table

The Active Shape control remembers the most recently selected shape. Repeated activation keeps that tool active; only the adjacent Shape Picker opens or closes the selection.

Lines, arrows, closed shapes, coordinate systems, and tables are created by dragging from a start point to an end point. The live preview uses normalized geometry, and pointer release commits one element. There is no positive minimum geometry during preview, commit, endpoint editing, or selection scaling. Pointer-down begins at zero extent; dragging expands from that point, subject only to canonical 0.001-page-unit precision and enabled snapping. A collapsed outline renders as a point at its configured stroke width. A single collapsed closed shape or table can be expanded again with its resize handles, including after commit. The gesture recovers only zero dimensions without changing the initial visible geometry; a recovered table uses equal columns and the default header position for dimensions that were zero. Arrow decorations shrink to the available endpoint distance and disappear at zero length. When coordinate-axis handles overlap the origin, axis handles win equal-distance hits so collapsed axes can be pulled out individually.

Lines, arrows, coordinate systems, and tables do not have a fill. All closed shapes additionally support a fill color.

All element contours use round caps and round joins, including both side-arm ends of open arrowheads, coordinate axes, table separators, and every dashed contour segment. Dash arrays remain `4w 3w` for dashed and `0 2.5w` for dotted contours, where `w` is outline width; round caps extend each dash by half the width at either end. Closed polygon shapes retain their straight-edged geometry and receive only the existing stroke-join rounding, not an additional corner radius. Open arrowheads share the shaft's solid, dashed, or dotted style. Each side arm is a separate subpath starting at the common tip, so its dash pattern restarts at the tip and runs outward symmetrically. This applies to both arrow endpoints and every axis of two- and three-dimensional coordinate systems. Shafts and heads share one stroked path so their overlapping paint is composited once. Creation previews and standalone SVG use the same element presentation. Selection indicators follow the separate [selection contract](#select).

Filled triangle and diamond arrow nodes use an outer contour equivalent to a filled polygon with round stroke joins at the configured outline width. Each corner is a circular arc of radius `outlineWidth / 2`; circle nodes add the same radius to their filled disk. This contains the shaft's round cap without shortening or deforming the shaft, including strongly curved and very short arrows. Semantic endpoints and connections remain unchanged. Area selection represents the same rounded exterior exactly as the filled polygon plus one round-ended capsule per edge; spatial bounds retain the existing polygon hull expanded by half the outline width.

A coordinate system can be either two-dimensional or three-dimensional. Its dimensionality is selected in the Style menu when the tool is active and remains editable there when existing coordinate systems are selected. Scaling changes the lengths of its axes without changing their line width. While its origin is moved, every axis that simultaneously satisfies the 45-degree snap rule displays its own extended guide line. A two-dimensional system can therefore show two concurrent origin guides and a three-dimensional system can show three.

The Table tool creates one horizontal header separator and the requested inner vertical column separators without an outer border. Its logical outer bounds remain available for selection, scaling, culling, and connections. The number of columns is configurable during creation and remains editable in the Style menu when existing tables are selected. It has no other row separators. The built-in header position is 25 percent of the initial height, raised to 24 page units when space permits, and always capped at half the table height, rounding down to canonical precision when necessary. The header separator has a centered drag handle for free vertical movement from the logical top edge through the logical bottom edge, and every inner column separator has a centered drag handle for free horizontal movement from the logical left edge through the logical right edge. A column separator may pass another separator; canonical offset order follows their resulting visual order. Coincident separators and zero-sized inner segments are valid. Each handle briefly snaps to the default header position or the equal-column position. Scaling changes the lengths of its lines without changing their line width.

Group-scale commits prepare the selected oriented frame before atomic history adoption, including small groups. The anchor stabilization pass can supply that frame when it needs no coordinate correction, the exact replacement array covers the selection without extra dependents and the frame rotation matches. Otherwise the interruptible frame generator filters membership as it walks the replacements, without constructing a separate array for selected records. The captured gesture generation, document revision, attachment, and history traversal state must remain current through geometry preparation, frame preparation, and Store adoption. Translation and rotation retain their constant-size frame transitions. No frame wait is added while the central scheduler admits work.

## Line and Arrow Connections

When the central scheduler defers final connection lookup, release commits the currently painted canonical line or arrow immediately in its original creation order. Exact current lookup may then refine that same Create history entry through the existing prepared replacement pipeline; it adds no second Undo step. Undo cancels only that creation's refinement. Later drawing and Undo of a later creation do not remove the earlier element. Refinement excludes its own ID and targets created or geometrically changed after the raw Create, and requires the created record to remain unchanged and have no new dependents. A new input gesture aborts a released creation's unfinished refinement through the existing interaction signal, preserving the committed geometry and preventing a later endpoint correction underneath the next gesture. The abort listener is released when refinement settles. If those proofs, attachment, idle history, validation, or retained-history capacity no longer hold, the already committed geometry remains authoritative. Lock and detach therefore preserve the released drawing even when its deferred connection cannot finish. No incomplete or stale snap cross is published while lookup remains pending.

The start and end of a line or arrow independently snap to nearby semantic anchors during creation, endpoint editing, and movement of an existing line or arrow with at least one free endpoint. Only a single selected line or arrow uses the deterministically nearest eligible free endpoint to adjust its translation and persist that endpoint's semantic connection. Moving or resizing multiple selected elements never acquires new semantic connections or snaps the group to other elements; this restriction also applies while Alt temporarily enables snapping. Multi-selection movement skips endpoint candidate searches entirely. It never replaces an existing endpoint connection and never targets an element that moves inside the same selection. Straight highlighters do not connect, but lines and arrows can target the endpoints of other lines and arrows. A connection to itself or any target that would create a cycle is rejected. The supported anchors are:

- Rectangle and table: four corners and four outer-edge midpoints.
- Ellipse or circle: the four cardinal points at 90 degrees on the bottom, 180 degrees on the left, 270 degrees on the top, and 360 degrees on the right. The file format canonicalizes 360 degrees to 0 degrees.
- Triangle: three vertices and the midpoint of each of its three edges.
- Diamond, parallelogram, octagon, and star: every vertex and every edge midpoint; a star has ten of each.
- Coordinate system: the origin and every current axis endpoint.
- Line and arrow: the start and end endpoints.

Anchors are derived from the target's current scaled and rotated geometry. They are not stored as canvas elements. The nearest candidate within 12 CSS pixels for mouse or pen input and 16 CSS pixels for touch input is previewed with a plain screen-sized target cross. Each arm extends 12 CSS pixels from the snapped anchor in all four directions at every zoom. The same marker is used for new lines and arrows, endpoint handles, and whole-line movement. All snap guides use a 1.5-CSS-pixel stroke with a 3-pixel SVG dash and 3-pixel gap, round caps and joins, no fill, and no shadow. Direction, bend, rotation, and separator guides extend 24 CSS pixels beyond each end of their reference segment. These presentation dimensions stay constant through zoom. It clears immediately when the candidate is released, without an exit transition. An existing candidate remains active until the pointer is 4 CSS pixels beyond the acquisition radius. Equal-distance candidates resolve by frontmost render order, then target ID, then semantic anchor order. Semantic anchors take precedence over the 90-degree angular guide when both are eligible.

Pointer release persists a connection to the semantic target anchor rather than only the resolved page coordinate. Moving, scaling, rotating, or editing the target recomputes connected endpoints in the same frame within the [exact-preview work limits](quality-and-testing.md#performance-architecture-rules). Larger cohorts keep immediate selected-element feedback while mounted dependents update through the shared scheduler under the [connection-preview contract](rendering-and-performance.md#ordering-snapping-and-connections). Commit remains completely validated and atomic. A curved line retains its page-space bend point, so its endpoint tangent and arrow node reorient exactly as they do after a manual endpoint edit.

Dragging a connected endpoint previews a detached free endpoint. Releasing it over an eligible anchor replaces the connection; releasing it elsewhere leaves it detached at the free position. Deleting an attached target detaches each dependent endpoint at its last resolved position. Undo and Redo restore target geometry and connection state atomically.

Connected endpoints may coincide; connections impose no positive minimum line length. Exact schema, target validation, transform propagation, and clipboard behavior are defined in [File Format and Geometry](file-format.md).

## Element Locks

Every element kind can be locked through the canvas context menu. A selection with one or more unlocked elements offers **Lock selection**, which locks only those unlocked members; an entirely locked selection offers **Unlock selection**. The lock command applies to the complete selection and records each changed element's prior state as one history entry. Undo restores those individual states and Redo reapplies the command.

Lasso and rectangle selection skip locked candidates for both touched and fully enclosed inclusion. An additive area selection preserves locked elements that were already selected explicitly. Locked elements remain available through direct context-menu targeting and canvas keyboard navigation. The canvas context menu offers **Select all locked elements** whenever any exist, including when it is opened on empty canvas. Selecting does not change lock state or create history. A locked selection uses a pointer-transparent outline with a lock indicator in its top-right corner, without editable handles or the ordinary filled highlight. For a mixed selection, the editable selection frame and handles use only the unlocked elements; locked elements retain their distinct indicator. A locked overlay does not intercept drawing or eraser input.

Move, scale, rotation, structural handles, style, text editing, image crop, arrangement, Cut, Delete, and Erase all apply only to unlocked elements. Copy includes the whole selection; Cut copies and removes only unlocked members. Paste preserves each copied element's lock state. The eraser ignores locked elements. Locked elements remain valid as connection targets, but a user operation that would alter a locked connected element is rejected atomically rather than silently moving or detaching it. This restriction includes indirect endpoint changes or detachments caused by a target edit or removal. Undo and Redo can restore previously recorded document states.

The persisted shared lock field and version boundary are defined in [File Format and Geometry](file-format.md#shared-types). The [image import option](images.md#import-and-local-processing) can create a page-width locked background as one undoable batch.

## Eraser

The eraser removes complete unlocked annotations. It skips [locked elements](#element-locks) and [images](images.md#element-geometry-and-crop). To remove an unlocked image, select it and choose Delete.

This means:

- A touched stroke is removed completely.
- A touched shape is removed completely.
- The movement between two input points is checked as a continuous sweep so that thin lines cannot slip through gaps between sample points.
- The effect radius can be configured in the Style menu.
- Touched elements preview an opacity fade over 150 milliseconds using the [`erase` easing](quality-and-testing.md#animation-tokens), but remain in the model until pointer release removes them together. The fade preserves the element's starting opacity and applies no blur or filter. Cancellation restores them immediately. Eraser and Selection Delete use the same [retained-node fade](rendering-and-performance.md#imperative-scene-ownership).
- The gesture reports candidate membership; its presentation adapter reads the shared motion token and owns the fade duration.
- One erasing gesture creates one undo step.

Each sweep owns a bounded section-index cache for exclusively Store-owned immutable strokes with at least 64 points. A first complete negative check retains only a cold identity marker; first hits and first misses allocate no index buffers and record no section bounds. A subsequent check may collect bounds for 32-segment sections using its existing sample reads; each bounds update and later parent construction is a separate resumable work unit. This admits at most two complete cold scans before indexed reuse when the entry remains retained. Axis-aligned parent bounds and conservative oriented leaf bounds reject irrelevant sections before another exact segment scan. Adjacent segments reuse their local endpoint, and leaf queries use fixed scratch storage instead of per-leaf objects or tuples. Rotation, offsets, effective width, and continuous capsule coverage retain the same exact intersection checks. Both sweep endpoints share the same rotation calculation; zero rotation needs no trigonometry while preserving the existing subtraction and addition order. Mutable external strokes bypass the cache, and replacement identities never reuse an old entry. The gesture retains at most 1,024 entries including cold markers, 131,072 tree nodes, and 8 MiB of numeric buffers, evicts least-recently-used entries within those limits, and releases all ownership on completion or cancellation. These memory limits do not force a CPU yield while the central scheduler still admits work; JavaScript object overhead is separate from numeric-buffer accounting. See the [local-work decision](decisions/eraser-local-work.md).

The eraser can also be activated temporarily:

- by holding `Ctrl` or `Cmd`
- by using the eraser tip of a supported pen
- by using the side button of a supported pen

When released, the editor automatically switches back to the previous tool.

Pen side buttons are recognized from either barrel bit (`buttons & 2` or `buttons & 4`), including combined tip-contact values. Eraser-tip contact uses bit 32. Wacom drivers that report hardware erasing as mouse input are also recognized from bit 32 or `button: 5` on contact start with a nonempty button mask. Mouse movement uses the mask rather than the changed-button ordinal, because `button: 5` can also report a chorded release. Ordinary mouse right and middle buttons retain their normal behavior. Hover button changes update the cursor without starting a gesture or querying document content. Tip contact can start erasing through `pointermove` alone after a hover press, without leaving pen proximity. Contact is reported by tip/eraser bits or positive pressure.

For drawing tools, pressing the pen button during contact cancels the unfinished drawing preview and begins an eraser sweep at the current point without releasing pointer capture. Releasing the button while contact continues commits the sweep, restores the previous tool, and suppresses further marks until the tip lifts. Capture remains owned until that contact ends, including outside the canvas; cancellation and reset release it. Selection interactions and the permanently selected eraser retain their existing behavior. Noncontact release coordinates never extend the eraser sweep.

A standalone no-contact button release has a 300-millisecond confirmation window, matching the Wacom event sequence where a synthetic release precedes tip contact. Reasserting the button or starting contact within that window retains temporary erasing; a release with continuing contact takes effect immediately. One pending timer belongs to the presentation's owning window and is cleared on cancellation, departure, focus loss, or disposal. This compatibility handling depends on the pen events delivered by Obsidian; physical Android and digitizer behavior still require device verification.

The confirmation window applies only to pen input. Mouse-reported hardware erasing releases its temporary role immediately when the eraser signal disappears, so a subsequent ordinary mouse click cannot inherit it. A contact started with `button: 5` but without bit 32 retains erasing through ordinary contact movement until a chorded `button: 5` release, lost contact, or a terminal event. If bit 32 becomes available, subsequent movement follows that mask. Contactless terminal coordinates do not extend the sweep; cancellation reverts it and restores the previous tool. These mappings still require identifiable events and do not resolve the Android limitation below.

### Android Side-Button Limitation

Temporary erasing requires Obsidian to deliver identifiable pen-button press and release events. It is not reliable on every Android device: pressing the S Pen or Wacom side button and touching the drawing can open a context menu instead of erasing. Hover activation and switching during contact are unavailable when the required signals are missing. The toolbar eraser remains available; a toggle or next-stroke gesture is not an equivalent implementation of hold-to-erase.

The known affected configuration is Android 16 on device model `SM-S938B`, Obsidian 1.13.8 and Chromium WebView 153.0.8010.36. Its available pen contact and terminal signals (`buttons: 1` and `buttons: 0`) do not distinguish a held barrel button. Zero-pressure pen hover and identifiable button `keydown` or `keyup` signals are unavailable. Context-menu events with empty or mouse pointer type, `button: -1` and `buttons: 0`, and unidentified composition events provide no substitute hold/release mapping. JavaScript cannot reconstruct the missing state from these signals. This limitation applies to that device and configuration, not universally to Android, and does not identify which native component consumes the input. Inkbook includes no diagnostic recorder or trace-collection commands.

Related Android event-loss constraints are described in [js-draw's upstream report](https://github.com/personalizedrefrigerator/js-draw/issues/52) and [Chromium issue 40241490](https://issues.chromium.org/issues/40241490). Inkbook has no verified drop-in JavaScript workaround. A native library such as [react-native-s-pen](https://github.com/alihamzaazhar/react-native-s-pen) requires native host integration and an Android application rebuild; it cannot be enabled by adding an Inkbook JavaScript dependency.

The effect of optional accessibility services on Inkbook's pen signals remains unverified. [Bitwarden's Android hover report](https://github.com/bitwarden/mobile/issues/3037) concerns S Pen hover suppression by accessibility-based autofill in Chrome on Android 12; it does not establish a side-button fix for Inkbook. A native companion or host bridge is also unverified, particularly simultaneous button observation and uninterrupted drawing in Obsidian. Physical-device testing must establish both press and release delivery before claiming support.

## Style

Style is not a standalone drawing tool, but a context-sensitive adaptive Obsidian menu. Its line-style choices use decorative SVG samples with round caps and the same width-relative dash calculation as document contours; line-width samples remain rounded bars.

The toolbar Style control uses the canonical Palette glyph and continuously previews the active tool defaults. Its glyph outline uses the current pen, highlighter, line, arrow, or shape color. Pen and highlighter glyphs remain solid and unfilled. Line, arrow, and shape glyphs reproduce the active `solid`, `dashed`, or `dotted` outline style. A closed shape additionally fills the palette body with its current fill color at the configured fill opacity; no-fill shapes leave the body transparent. Select and Eraser use the neutral host icon color because they have no paint color. The four canonical palette wells retain the same solid outline color and geometry regardless of the outer dash style or fill.

The following options are available for the pen and the highlighters:

- color
- width
- opacity

Opacity is presented as a rounded slider with a compact percentage field. Dragging updates the local percentage display continuously and commits the bounded normalized value when the interaction changes, avoiding one history or render update per pointer sample.

Pen widths:

- XS: 2
- S: 4
- M: 8
- L: 14
- XL: 22

Pressure sensitivity is additionally shown for the pen. This setting applies to newly created strokes. It is not available for the highlighter because the highlighter intentionally uses a constant width.

The following options are available for shapes:

- outline color
- outline width
- outline style
- fill color, where applicable
- outline opacity
- fill opacity

Shape widths:

- XS: 2
- S: 4
- M: 8
- L: 14
- XL: 22

Outline styles:

- Solid
- Dashed
- Dotted

Arrows only:

- start and end nodes: None, Arrow, Triangle, Diamond, or Circle

The active Arrow tool icon renders the configured start and end node independently. Every combination of the five node types is representable without changing the shared line body. Toolbar, shape-picker, style choices, and cursor icons share the native endpoint geometry: Arrow stays open; Triangle, Diamond, and Circle are filled with the icon color and sit inside their respective endpoint. Their icon contours retain round caps and joins.

Coordinate systems only:

- dimensionality: 2D or 3D

The active Coordinate System tool icon renders two axes for 2D and three axes for 3D.

Tables only:

- number of columns

The coordinate-system dimensionality and table column-count controls apply both to the active creation tool and to an existing applicable editable selection. An editable selection containing only coordinate systems exposes dimensionality. An editable selection containing only tables exposes column count. If all editable selected elements support the same structural property but currently have different values, the control shows a mixed state until the user chooses one concrete value; that value is then applied independently to each editable element. An editable selection containing another element kind hides these structural controls.

Changing the column count of a selected table preserves that table's current column width. Adding a column extends the table by one column width on its local right side, while removing a column removes the local rightmost column and shrinks the total width by one column width. Height, header height, rotation, and line width remain unchanged. The rendered local left edge stays fixed, including for a rotated table.

Colors use the canonical twenty-choice built-in palette defined in [Settings](settings.md#color-values). The list and serialized values are maintained only in that document.

When elements are selected, the menu edits the unlocked selection instead of the current tool. Select area and inclusion controls remain unavailable until the selection is cleared. The menu exposes the full intersection of selection-editable properties supported by every unlocked selected element, regardless of whether their current values match. A selection containing only locked elements exposes no editable style controls. For example, lines and arrows share outline color, width, style, and opacity; closed shapes additionally share fill color and opacity. Each accepted paint or structural change is one atomic undo step and changes neither session tool values nor vault defaults. Choosing the existing value is a no-op with no revision or history entry.

Editable selections combining freehand or highlighter strokes with lines, arrows, shapes, coordinate systems, or tables expose Color, Width, and Opacity. These controls edit stroke paint on strokes and outline paint on the other elements; they preserve fills, outline patterns, arrow nodes, and geometry. Different existing values appear as Mixed until a concrete value is chosen. Fill, outline-pattern, arrow-node, and structural controls remain available only when every unlocked selected element supports them.

Exact geometry, hit tolerances, bounds, node sizing, and serialization are defined in [File Format and Geometry](file-format.md). Built-in and user-configurable defaults are defined in [Settings](settings.md).

## Text

The Text tool creates editable multiline fields. Click or tap an already singly selected field to edit it, including after Lasso selection and with touch or pen. First-click selection remains unchanged. Enter or **Edit text** (**Text bearbeiten**) in the adaptive context menu also opens source editing; Escape finishes it. Shift+Enter enters keyboard geometry editing for a text selection. The fixed bindings are defined in [Keyboard Shortcuts](keyboard-shortcuts.md#canvas-object-navigation-and-geometry-editing). Text participates in ordinary selection, history, arrangement, erasure, and endpoint connections. Side-width resizing reflows text while preserving its rotated world-space origin; corner resizing scales its font sizes uniformly. [Text Fields](text-fields.md) defines activation gesture exclusions, Markdown Live Preview, source-range styling, four paragraph alignments, independent text/background opacity, and local font behavior.

## Related Documentation

- [Core model](core-model.md)
- [Embed UI](embed-ui.md)
- [File format](file-format.md)
- [Feature behavior](features.md)
- [Implementation specification](specification.md)
- [Settings](settings.md)

## Images and Crop

The Image action imports PNG, JPEG, static WebP or selected PDF pages into the image band. An image can be selected, transformed and arranged through the existing element controls. Its crop action opens a nondestructive inline canvas overlay with draggable grips and keyboard controls. Import placement, crop geometry, Undo, resource limits and failure behavior are canonical in [Images and PDF Pages](images.md).
