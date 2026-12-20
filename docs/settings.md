# Settings Specification

## Principles

- Settings expose stable user preferences. The device-local [Scroll Preload Margin](#scroll-preload-margin) adjusts only how much nearby content is prepared. Autosave delays, horizontal culling margin, spatial-index size, cache and scheduler limits, worker thresholds, animation-frame batching, and serialization precision are implementation constants.
- Every value available in a tool's Style menu MUST have a configurable default for that tool.
- Changing a default affects newly created elements only. It never rewrites existing elements.
- Settings UI rejects invalid values and does not persist them. On load, an invalid persisted field falls back to its documented built-in default; the loader does not silently clamp it.
- The vault settings schema is version 4. A completely valid version 3 value is migrated by adding the built-in Select, snapping, and hold-to-shape defaults while preserving every existing value. A valid earlier version 4 value without snapping settings, `selectionHighlightsEnabled`, or `holdToShape` loads with the corresponding built-in defaults. Missing older `shapes.star` defaults are completed independently. Versions 1, 2, and unknown versions remain unsupported and fall back to built-in defaults. Device-local settings use their independent version 2 schema and migrate valid version 1 values. Supported device settings without `scrollPreloadMarginPx` receive its built-in default without an invalid-field diagnostic.

## Scope and Precedence

Settings have four scopes:

| Scope            | Storage                | Examples                                                                                                  |
| ---------------- | ---------------------- | --------------------------------------------------------------------------------------------------------- |
| Vault            | Obsidian plugin data   | Tool defaults, selection highlights, snapping, hold to shape, page defaults, placement, refresh-rate mode |
| Device and vault | Obsidian local storage | Language, finger drawing, pen-tap insertion, handedness, motion, canvas shortcuts, scroll preload margin  |
| File             | Editable SVG snapshot  | Current background type and spacing, element styles                                                       |
| Session          | Memory only            | Current tool, current menu values, finger toggle, zoom, camera position                                   |

Vault settings use `Plugin.loadData()` and `Plugin.saveData()`. Device settings use `App.loadLocalStorage("inkbook:device-settings:v2")` and `App.saveLocalStorage(...)`. They are local to the current device and vault and contain preferences only, never vault paths, note content, clipboard data, or ink data.

Precedence from highest to lowest:

1. an explicit change applied to the current selection
2. the current session value for the active tool
3. the vault default for that tool
4. the built-in default in this document

On editor activation, session tool values are initialized from vault defaults. Switching tools restores that tool's own session values. File background values come from the file and are not replaced by vault defaults after creation.

## Onboarding Preference

Device settings include `onboardingDismissed`, a boolean that defaults to `false`. Valid earlier version 1 or version 2 device settings without this field receive `false` without a diagnostic. An invalid present value receives the normal field diagnostic and built-in fallback.

The first ready active embed without document elements consumes the invitation by storing `true` through the existing Obsidian device-and-vault local-storage API. Embeds with existing or imported content neither show nor consume the automatic invitation. This flag records that the invitation has been offered, not whether the tour was completed. Ignoring or declining it never causes another automatic invitation. Starting a tour manually also stores `true`, covering its later dismissal or completion. Resetting general settings preserves the flag; `More options` → `Quick tour` remains available regardless of its value only while the active embed is empty. The flag contains no identifier or drawing data and is never stored in the SVG. The presentation contract is defined in [Embed UI](embed-ui.md#optional-quick-tour).

If local storage fails, a warning explains that the preference was not saved and the invitation may reappear after restart. Drawing remains available, the current session does not repeatedly offer the invitation, and Start tour or Skip retries saving the preference.

## Settings Root

The native Inkbook tab and owned settings dialog show a yellow width notice above the groups when Obsidian's `readableLineLength` is explicitly `true`. The notice explains that using the full width changes the readable line length preference for every note in this vault. All three actions display an icon and visible text, wrapping within the notice on narrow screens. The public `SettingTab` configuration access reads this value and the **Use full width** action sets it to `false`; unknown or unavailable host values show no notice. **Hide until Inkbook restarts** hides it until Inkbook reloads. **Don't show again** stores the device-and-vault boolean `readableLineWidthWarningDismissed`, whose built-in value is `false`. Earlier valid device settings receive that default without diagnostics. Group resets preserve dismissal; a complete reset clears both dismissals without changing Obsidian's width preference. Failed writes retain the notice and expose the shared inline error.

```ts
interface InkbookSettingsV4 {
  version: 4;
  copyTextFieldsAsText: boolean;
  startupTool: StartupToolV1;
  selectionHighlightsEnabled: boolean;
  toolDefaults: ToolDefaultsV1;
  fontLibrary: FontLibraryEntryV2[];
  snapping: SnappingSettingsV1;
  holdToShape: { enabled: boolean; holdDurationMs: number; jitterTolerancePx: number };
  pageDefaults: PageDefaultsV3;
  filePlacement: FilePlacementV1;
  refreshRatePreference: "auto" | 60 | 90 | 120 | 144 | 240;
}

interface ToolDefaultsV1 {
  text: TextDefaultsV2;
  select: {
    area: "rectangle" | "lasso";
    inclusion: "fully-enclosed" | "touched";
  };
  pen: PenDefaultsV1;
  highlighter: HighlighterDefaultsV1;
  straightHighlighter: HighlighterDefaultsV1;
  eraser: EraserDefaultsV1;
  shapes: Record<ClosedShapeToolV1, ShapeDefaultsV1> & Record<OutlineOnlyToolV1, OutlineDefaultsV1>;
  line: { snappingEnabled: boolean };
  arrow: { startNode: ArrowNodeV1; endNode: ArrowNodeV1; snappingEnabled: boolean };
  coordinateSystem: { dimension: "2d" | "3d" };
  table: { columns: number };
}

interface SnappingSettingsV1 {
  enabled: boolean;
  angles: boolean;
  bends: boolean;
  connections: boolean;
  structures: boolean;
}

interface InkbookDeviceSettingsV2 {
  version: 2;
  language: "auto" | "de" | "en";
  onboardingDismissed: boolean;
  readableLineWidthWarningDismissed: boolean;
  fingerDrawingEnabled: boolean;
  penTapInsertion: "off" | "handwriting";
  leftHandedToolbar: boolean;
  motion: "system" | "full" | "reduced";
  keyboardShortcuts: KeyboardShortcutSettingsV1;
  scrollPreloadMarginPx: number;
}
```

`StartupToolV1` is `"text" | "select" | "eraser" | "draw" | "highlighter" | "straight-highlighter" | "line" | "arrow" | "rectangle" | "ellipse" | "triangle" | "octagon" | "parallelogram" | "diamond" | "star" | "coordinate-system" | "table"`.

`ClosedShapeToolV1` is `"rectangle" | "ellipse" | "triangle" | "octagon" | "parallelogram" | "diamond" | "star"`.

`OutlineOnlyToolV1` is `"line" | "arrow" | "coordinate-system" | "table"`.

The built-in startup tool is `draw`.

Version 3 introduced the first released vault-settings schema with absolute background spacing in the shared 25, 100 / 3, 50, and 100 page-unit series and the fixed 100-unit layout step. Version 4 adds the two Select defaults. The loader migrates only a completely valid version 3 object, preserves every existing value, adds `select: { area: "lasso", inclusion: "touched" }` plus the built-in snapping settings, and returns canonical version 4. A valid version 4 object from before snapping settings existed receives those same defaults without a version change. A malformed version 3 value is not partially migrated. Versions 1, 2, and unknown vault settings are rejected as unsupported rather than transformed. Device-settings version 2 adds the configurable keyboard map. A valid version 1 value is migrated without changing its earlier preferences. Exact bindings, ownership, and conflict rules are canonical in [Keyboard Shortcuts](keyboard-shortcuts.md).

## Select Defaults

Select owns two independent session and vault defaults:

- selection area: `rectangle` or `lasso`; built-in `lasso`
- inclusion: `fully-enclosed` or `touched`; built-in `touched`

Rectangle uses the drag start and current pointer as opposite corners. Lasso records at most 512 simplified freeform pointer points and treats the resulting path as closed. Touched includes an element when any visible painted geometry intersects or lies within the area. Fully enclosed includes it only when all visible painted geometry, including stroke width and arrow nodes, lies within the area. These values affect selection behavior only, never existing elements or Inkbook files. The Style menu changes the active editor session, while Settings changes the vault default used by subsequently activated editors.

## Selection Highlights

`selectionHighlightsEnabled` is a vault preference exposed as **Selection highlights** in Performance settings. It defaults to `true` and controls optional centerline indicators on handwriting, both highlighter tools, closed shapes, tables, and coordinate systems. The description explains that these additional indicators can increase rendering work, particularly for large selections, and that disabling them reduces that optional work. Line and arrow center traces remain visible independently. The visual contract, including coincident rectangle-frame suppression, is defined in [Editor Tools](editor-tools.md#select). Selection frames and handles remain available regardless of this preference; selection geometry, hit testing, transforms, history, and saved document content are unchanged.

Changing the preference updates all active presentations, including pop-outs, immediately. Disabling it releases optional indicator nodes; enabling it recreates indicators only for mounted selected elements through the scene scheduler. Missing values in supported older settings load as `true`; invalid values fall back to `true` with an invalid-field diagnostic. Performance and full settings resets restore `true`.

## Hold to Shape

`holdToShape` is a vault preference exposed in the **Hold to shape** settings group. It contains `enabled` (built-in `true`), `holdDurationMs` (built-in `400`, integer range `200..2000`, UI step `50`), and `jitterTolerancePx` (built-in `20`, integer range `1..32`, UI step `1`). Tolerance is measured in screen CSS pixels independently of zoom and does not alter the geometric acceptance thresholds. Disabling recognition preserves both numeric preferences and disables their controls. New installations, the group reset, and the full settings reset use these defaults. Existing explicitly saved durations and tolerances remain unchanged when the built-in defaults change.

Both numeric preferences use the shared settings slider with its synchronized number field on the right, matching page buffer and scroll preload controls. Slider input previews the number locally and commits on change; typed input uses the same validation and write-recovery path. Disabling recognition disables both the slider and number field without discarding their saved values.

Changes propagate to mounted presentations and are adopted by the next drawing gesture, preserving an in-progress gesture's snapshot. Supported older vault settings without `holdToShape` receive the built-in object without a schema-version change or invalid-field diagnostic. Invalid present fields use the usual diagnostic and per-field fallback. The [Editor Tools contract](editor-tools.md#hold-to-shape) owns the interaction and preview behavior. Supported older tool defaults without `shapes.star` receive only that shape's built-in style while preserving the existing custom styles.

## Snapping

Snapping is a vault preference with one global switch and four independent behavior switches. All five built-in values are enabled:

- Angle snapping covers selection rotation, horizontal or vertical line, arrow, and straight-highlighter directions, and 45-degree coordinate-system axes.
- Bend snapping covers straight and symmetric bend positions for lines and arrows.
- Connection snapping covers line and arrow endpoints attaching to semantic shape anchors or other linear endpoints.
- Structure snapping covers table separators returning to the default header or equal-column position.

Disabling the global switch suppresses snapping without overwriting the four individual choices. Re-enabling it restores the previously configured combination. The individual controls are hidden while the global switch is off because they are temporarily inactive, but their values remain persisted. Direct Line and Arrow creation additionally respect their captured per-tool `snappingEnabled` preference. Holding Alt temporarily inverts the combined enable state (`global.enabled && tool.snappingEnabled` for those creation tools, otherwise `global.enabled`) for each subsequent pointer frame, preserving the per-kind choices. Releasing Alt restores the configured state, and the modifier never persists a settings change. These settings affect interaction behavior only and never rewrite existing elements or Inkbook files.

The four dependent controls enter and leave through the same declarative zero-to-auto block-size motion contract as settings disclosures. They become inert while closing and settle on the native hidden state. Full and system motion animate the change unless the operating system requests reduced motion; Inkbook's reduced-motion preference applies the final state immediately.

## Display Refresh Rate

The Performance settings group offers `Auto`, `60 Hz`, `90 Hz`, `120 Hz`, `144 Hz`, and `240 Hz`. The built-in value is `Auto`. This preference is stored in the vault settings, so vault synchronization may carry it between devices. While `Auto` is selected, the closed dropdown reports `Auto (detecting…)` until measurement completes and then `Auto (<rate> Hz)` for the settings window.

`Auto` therefore performs one quick `requestAnimationFrame` measurement for the main Obsidian window when the plugin runtime starts and for each additional owning pop-out window after it first becomes visible. It samples 18 valid frame intervals, selects the next conservative supported profile, keeps that result weakly associated with the window in memory, and performs no recurring or background measurement. Closing and reopening presentations in the same live window reuses the result. A pop-out window measures independently. Until measurement completes, or when no valid result can be obtained, the window uses the 120-Hz profile. A fixed choice starts no measurement. Switching from a fixed choice to `Auto` clears any previous Auto result and starts one measurement for each observed window; switching from `Auto` to a fixed choice cancels any unfinished measurement immediately. Changing the setting applies to active presentations without rewriting any Inkbook file.

The choice controls the shared owning-window work budget and the same scheduling policy in its document worker. Changes update existing schedulers and in-flight workers. It does not cap the display refresh rate, change animation duration, weaken correctness checks, or expose internal cache and geometry limits. See [Central Work Scheduling](rendering-and-performance.md#central-work-scheduling). Higher profiles yield sooner and can make long non-interactive operations take slightly longer while preserving more frame time for Obsidian, style, paint, and compositing.

## Color Values

The built-in palette uses these exact snapshot values:

| Name       | Value                    |
| ---------- | ------------------------ |
| Auto       | `{ type: "theme-text" }` |
| Black      | `#000000FF`              |
| Dark gray  | `#374151FF`              |
| Light gray | `#D1D5DBFF`              |
| White      | `#FFFFFFFF`              |
| Gray       | `#6B7280FF`              |
| Yellow     | `#EAB308FF`              |
| Amber      | `#F59E0BFF`              |
| Orange     | `#F97316FF`              |
| Brown      | `#92400EFF`              |
| Red        | `#EF4444FF`              |
| Pink       | `#EC4899FF`              |
| Violet     | `#8B5CF6FF`              |
| Indigo     | `#6366F1FF`              |
| Blue       | `#3B82F6FF`              |
| Lime       | `#84CC16FF`              |
| Green      | `#22C55EFF`              |
| Teal       | `#0F766EFF`              |
| Cyan       | `#06B6D4FF`              |
| Sky blue   | `#7DD3FCFF`              |

Custom colors are not part of the first release. Opacity remains a separate normalized value.

Every drawing-color picker exposes the same twenty choices in four rows of five, in the table's order. Auto is the first choice, shown with a split light/dark symbol and a localized label identifying that it follows the Obsidian theme. It uses the original scheme-dependent document paint for strokes, shapes, text, and available fills and backgrounds. It never inspects image pixels. Black, White, and the other seventeen RGBA choices retain their exact values in both light and dark mode. Fill and text-background pickers offer a separate full-width **None** choice above the complete palette. Host chrome continues to use live Obsidian variables, while document paint is portable. See [Standalone SVG Envelope and Theme Rendering](svg-envelope.md).

## Pen Defaults

```ts
interface PenDefaultsV1 {
  color: ColorV1;
  width: 2 | 4 | 8 | 14 | 22;
  opacity: number;
  pressureEnabled: boolean;
  holdToShapeEnabled: boolean;
}
```

Built-in values:

- color: Auto, `{ type: "theme-text" }`
- width: S, 4
- opacity: 1
- pressure enabled: true
- hold to shape enabled: true

Pressure sensitivity is shown in the pen Style menu and in Settings. Smoothing remains an implementation constant in version 1 to avoid exposing a low-level performance control.

The adjacent `Hold to shape` switch changes only the active Pen session. Its Settings counterpart changes `toolDefaults.pen.holdToShapeEnabled` for subsequently activated editors. Recognition requires both this captured tool preference and the global [Hold to shape](#hold-to-shape) enable switch. An off tool switch starts no hold timers or recognition work. Changes do not modify existing strokes or a gesture already in progress.

## Highlighter Defaults

Freehand and straight highlighters have independent defaults:

```ts
interface HighlighterDefaultsV1 {
  color: ColorV1;
  width: 2 | 4 | 8 | 14 | 22;
  opacity: number;
}
```

Built-in values for both:

- color: Yellow, `#EAB308FF`
- base width: 8
- effective rendered width: base width multiplied by 2.5
- opacity: 0.4
- pressure: always disabled and not configurable

## Shape Defaults

Every shape type has its own persisted default entry, even when several entries initially share the same values.

```ts
interface OutlineDefaultsV1 {
  outlineColor: ColorV1;
  outlineWidth: 2 | 4 | 8 | 14 | 22;
  outlineStyle: "solid" | "dashed" | "dotted";
  outlineOpacity: number;
}

interface ShapeDefaultsV1 extends OutlineDefaultsV1 {
  fillColor: ColorV1 | null;
  fillOpacity: number;
}
```

Built-in outline values for every shape:

- outline color: Auto, `{ type: "theme-text" }`
- outline width: S, 4
- outline style: solid
- outline opacity: 1

Built-in fill values for every closed shape are `fillColor: null` and `fillOpacity: 0.5`. Fill controls and fields exist only for rectangle, ellipse, triangle, octagon, parallelogram, diamond, and star. A null fill always renders with zero effective fill opacity. Line, arrow, coordinate-system, and table defaults cannot store fill fields.

### Line Defaults

`toolDefaults.line.snappingEnabled` is a boolean with built-in `true`. The `Snapping` switch appears in the Line Style menu and its Settings default section. Style changes affect the current session; Settings defaults apply after the next editor activation. The switch controls direct creation, including angle and endpoint connection snapping. It does not disconnect existing elements or override selection/handle behavior. Draw recognition continues to use its own Pen preference and global snapping settings.

### Arrow Defaults

- start node: none
- end node: arrow
- allowed nodes: none, arrow, triangle, diamond, circle
- snapping enabled: true (`toolDefaults.arrow.snappingEnabled`)

Line defaults use none for both nodes. Node settings are not shown for other shape types.

Arrow exposes the same session/default `Snapping` control and creation-only semantics as [Line](#line-defaults), independently of the Line preference. Both flags are boolean-only and default to enabled when loading older valid settings. Missing Pen recognition and Line/Arrow snapping preferences are completed without replacing saved paint or node choices; explicit invalid values still produce validation diagnostics. Group reset restores the corresponding tool preferences, and full reset restores all three.

### Coordinate-System Defaults

- dimension: 2D
- axis geometry follows [File Format and Geometry](file-format.md)
- no fill

### Table Defaults

- columns: 2
- valid range: 1 through 12
- header height: follows the canonical [initial header-height rule](file-format.md#tables), including its half-height cap and canonical rounding
- no fill and no data-row separators; each table has exactly one horizontal header separator

## Eraser Defaults

```ts
interface EraserDefaultsV1 {
  radius: number;
}
```

- built-in radius: 20 screen pixels
- valid range: 8 through 64 screen pixels
- adjustment step: 4 pixels

The eraser radius is available in the Eraser Style menu and Settings. It is screen-relative and therefore visually stable while zooming.

## Page Defaults

```ts
interface PageDefaultsV3 {
  backgroundType: "none" | "lines" | "dots" | "squares";
  backgroundSpacing: {
    lines: 25 | 33.333333333333336 | 50 | 100;
    dots: 25 | 33.333333333333336 | 50 | 100;
    squares: 25 | 33.333333333333336 | 50 | 100;
  };
  activeBufferLines: number;
  lockedBufferLines: 1;
}
```

Built-in values:

- background type: Squares
- Lines spacing: L, 50 page units
- Dots spacing: M, 100 / 3 page units
- Squares spacing: M, 100 / 3 page units
- active buffer lines: 3
- locked compatibility value: 1

Validation:

- active buffer lines: integer from 1 through 8, step 1
- locked compatibility value: current writers use 1; the loader still accepts legacy integers from 0 through 8

The selected background type and all three spacing defaults are independent. A new file copies the selected type, that type's absolute spacing, and the active buffer count into its `PageV1`, then writes the canonical locked value `1`. The fixed 100-unit layout step is an implementation constant and is not persisted. Locked trailing space and the layout-step size are fixed by the page-extent contract and are not exposed as settings. Switching an existing file to another background type copies that type's current vault spacing into the file through one undoable background command. Later vault-setting changes never mutate existing files.

## Validation Matrix

All numeric ranges are inclusive.

| Field                         | Accepted values                      |  UI step |
| ----------------------------- | ------------------------------------ | -------: |
| Pen or highlighter opacity    | finite number from 0 through 1       |     0.05 |
| Shape outline or fill opacity | finite number from 0 through 1       |     0.05 |
| Pen or highlighter width      | the listed discrete width values     | Discrete |
| Shape outline width           | the listed discrete width values     | Discrete |
| Eraser radius                 | integer from 8 through 64 CSS pixels |        4 |
| Table columns                 | integer from 1 through 12            |        1 |
| Display refresh rate          | auto, 60, 90, 120, 144, or 240       | Discrete |
| Active buffer lines           | integer from 1 through 8             |        1 |
| Selection area                | rectangle or lasso                   | Discrete |
| Selection inclusion           | fully-enclosed or touched            | Discrete |
| Hold and snapping switches    | boolean                              | Discrete |
| Enumerations and colors       | exactly one documented value         | Discrete |

Unknown object properties, missing required properties, invalid enum values, non-finite numbers, and values outside these ranges make the containing persisted settings field invalid. The loader replaces only that field with its built-in default, records a non-content diagnostic code, and continues loading the other valid fields.

## File Placement

```ts
type FilePlacementV1 =
  | { mode: "obsidian-attachment-folder" }
  | { mode: "note-folder" }
  | { mode: "custom-vault-folder"; folder: string };
```

The built-in mode is `obsidian-attachment-folder`, falling back to `note-folder` when Obsidian has no attachment folder configured.

Custom folders:

- are normalized as vault-relative paths
- must not be absolute or contain traversal segments
- are limited before normalization to 4,096 UTF-8 bytes, 128 path segments, and 255 UTF-8 bytes per segment
- are created only after explicit user confirmation through Settings
- fall back to the note folder when unavailable

## Device Settings

Finger drawing and pen-tap insertion use matching toggle controls. The pen-tap toggle maps the enabled state to the persisted `"handwriting"` mode and the disabled state to `"off"`; no select menu is shown for this binary preference.

### Language

The Appearance group offers **Auto**, **Deutsch**, and **English**. The device-and-vault-local `language` preference defaults to `auto`. Auto follows Obsidian's language: German language variants resolve to German and other host languages resolve to English. An explicit selection overrides the host language. Supported older device settings without `language` receive `auto`; an invalid present value falls back to `auto` with a field diagnostic. The Appearance group and full reset restore the default. See [Localization](localization.md) for translation scope and implementation.

### Scroll Preload Margin

`scrollPreloadMarginPx` is exposed as **Scroll preload margin** in Performance settings. It defaults to 300 and accepts integers from 100 through 800, measured in screen pixels above and below the visible area. A slider and directly editable **Screen pixels** field expose the same integer domain. The value is stored per device and vault and is not written to Inkbook files or synchronized through vault plugin data.

The description explains that strokes are prepared outside the visible area before scrolling reaches them. Larger margins can reduce visible loading during scrolling but require more memory and preparation; smaller margins prepare less in advance. Large jumps can still expose content that needs loading. It also identifies the device-and-vault storage scope.

Changes update already active presentations, including pop-outs, through the existing device-settings subscription. Performance group reset and full reset restore the built-in value while preserving unrelated device preferences during a group reset. The open settings surface refreshes after reset while preserving its scroll position. Older supported device settings without the field receive the default; invalid present values receive an invalid-field diagnostic and fall back to the default on load. UI changes reject invalid values without saving them. Rendering, refill, and scheduler behavior follow [Viewport Culling](rendering-and-performance.md#viewport-culling).

### Finger Drawing

- device-and-vault-local default: disabled
- when disabled, the per-embed toolbar toggle is hidden
- when enabled, each newly activated embed starts with its local finger-drawing toggle disabled
- the per-embed toggle is session-only and resets on lock

### Pen-Tap Insertion

- default: off
- handwriting mode follows the insertion rules in [Features](features.md)

### Handedness

- default: right-handed layout
- left-handed mode changes only toolbar alignment, not icon order, commands, or canvas coordinates

### Motion

- default: system
- system follows `prefers-reduced-motion`
- full enables all specified transitions
- reduced removes non-essential interpolation while preserving immediate state changes, focus movement, feedback, and final geometry

Each owned surface reads the saved device preference when it mounts and observes changes from its owning window. Updating the preference refreshes every attached presentation, including pop-outs; when `system` is selected, a change to that window's reduced-motion setting also updates the scene, toolbar, feedback, settings controls, and automatic activation or lock transitions. Reduced motion finishes an in-progress transition at its correct final geometry after required content or scene readiness is established. `Full` overrides the system preference.

### Keyboard Shortcuts

- configurable canvas bindings are stored per device and vault
- the settings recorder supports reassignment, clearing, per-action reset, and full reset
- fixed system bindings and Obsidian commands are reference-only
- exact defaults, event ownership, and current Obsidian-command conflict rejection are defined in [Keyboard Shortcuts](keyboard-shortcuts.md)

## Settings UI

The settings tab uses these logical groups and this order:

1. **General**: startup tool, file placement, and text-field copy behavior. Its visible heading and rows appear first in both settings surfaces. Its group reset restores only these vault preferences.
2. **Appearance**: language, handedness, motion, and font-library management. Its group reset restores only these device-and-vault-local preferences. General and Appearance resets preserve each other, Input, Performance, and tool style defaults.
3. **Input**: finger drawing and pen-tap insertion.
4. **Page defaults**: background type, the independent Lines, Dots, and Squares spacing defaults, and the active buffer line count.
5. **Drawing tools**: Select, Pen, Highlighter, Straight highlighter, Text, and Eraser. Each tool is one independently collapsible section. Its reset restores tool defaults and preserves the General text-field copy preference.
6. **Shapes and structures**: Line, Arrow, Rectangle, Ellipse, Triangle, Octagon, Parallelogram, Diamond, Star, Coordinate system, and Table. Each tool is one independently collapsible section.
7. **Snapping**: global enable switch followed by Angle, Bend, Connection, and Structure switches.
8. **Hold to shape**: enable switch, hold delay, movement tolerance, and a group reset.
9. **Shortcuts**: configurable device-local canvas bindings plus fixed system, gesture-modifier, and Obsidian-command references.
10. **Performance**: display refresh-rate preference, scroll preload margin, and selection highlights. Descriptions explain each control's performance trade-off. Its group reset restores only these preferences; General and Appearance resets preserve them, and Performance reset preserves startup, file placement, and unrelated device preferences.
11. **Import**: the optional **Find handwriting** action and **Import history** disclosure, when the import workflow is available.

All group headings use sentence case and omit the word `settings`. General and Appearance are separate logical groups for definitions, validation, and reset behavior. Every tool default in the schema has exactly one corresponding section, including each shape type's separate persisted entry. The full Inkbook settings dialog opens directly on the settings groups. On phones, swipe down to dismiss the sheet or use Escape to return to the menu. The sheet observes the visible scrollport for size changes. Expanding a section within a height-limited dialog does not reposition the sheet unless its visible dimensions change. The native plugin settings tab retains Obsidian’s own navigation and search.

The Import group contains a **Find handwriting** action whose description identifies Obsidian Ink, followed immediately by a default-collapsed **Import history** disclosure. Choosing this action immediately starts the read-only local search described in [Importing from Obsidian Ink](features.md#importing-from-obsidian-ink). It opens the file selection as soon as the search finishes. History loads only when the disclosure is expanded. Its runs show localized dates and statuses, with at most 25 entries per page. Selecting a run opens its details and available recovery actions directly. While loading, the disclosure shows a loading state; an empty history says that no imports are saved, and a failed load can be retried. When an import, undo, or cleanup dialog closes, an expanded history refreshes. Import remains an explicit action and adds no Inkbook setting or startup scan.

Settings and Keyboard shortcuts opened in a desktop or tablet Inkbook dialog expose `role="dialog"`, `aria-modal="true"`, and a stable `aria-labelledby` relationship to that instance's visible title. The shared native dialog shell owns this semantic contract; the phone adaptive panel owns its equivalent named-dialog semantics. Focus restoration and toggle detection work for native settings controls adopted from another window. Label-backed native toggles use the associated checkbox as their single tab stop. Its name, description and checked state follow the visible switch on load, keyboard and pointer changes, and recovery after a failed save.

### Collapsible tool sections

Every section in Drawing tools and Shapes and structures is a keyboard-operable disclosure control. Its header shows the corresponding toolbar symbol and title, the saved default where applicable, and a Lucide chevron. Pen and highlighters preview stroke color, width and opacity. Select shows the selection shape, Text shows the font family and size, Eraser shows the radius, and Coordinate system shows its dimension. Previews read saved defaults without activating hidden controls or loading a font. A successful tool change updates that preview and already active controls in all open settings views. Pending edits retain their own values. A failed write restores only the affected control. The chevron is the only disclosure indicator: native `<details>` triangles and other leading disclosure markers are not used. The chevron points right when collapsed and down when expanded, and its state is exposed through `aria-expanded` and `aria-controls`. The section content has a stable, unique controlled ID, the accessible name combines the title and preview value, and the visible keyboard focus ring stays on the header. Enter and Space toggle the section without changing a tool value. Opening and closing use Motion's declarative zero-to-auto content block size, keep the content non-interactive while closing, and settle on the native hidden state; reduced-motion preferences switch directly to the final state. Tool icons and expanded content use the same inline inset as native group actions. Long titles can wrap without displacing the chevron. Visual choices may wrap earlier on narrow phones rather than reducing this content inset. The first and subsequent controls share that inset without additional phone-menu card padding. The pointer feedback fills the complete disclosure row between adjacent host dividers and follows the native card radius at an outer edge. Touch feedback is present only while the pointer is pressed and MUST NOT remain highlighted after release; hover feedback is limited to non-mobile platforms with a hover-capable fine pointer. Sections are independent, so opening one does not close another; users may keep multiple tools open for comparison.

Tool controls are prepared on disclosure pointer entry, keyboard focus, or pointer down, or on the first expansion without prior intent. Preparation keeps the panel hidden and inert and leaves focus unchanged; validation motion, control feedback, document-level font listeners, and selected-font previews activate only when opened. First expansion compares current defaults and font options with the prepared values and rebuilds only stale content before Motion measures its natural size. Collapsing and reopening retains unchanged controls and their owned resources until the settings view is disposed or structurally rebuilt; rebuilding releases prepared content and handlers while preserving expansion state.

### Menu-recognizable controls

Settings MUST reuse the same typed option models, labels, ordering, selected-state treatment, previews, and control patterns as the corresponding Style and Background menus. A user must be able to recognize a setting from the menu without translating it to a different control. Shared control definitions prevent the two surfaces from acquiring different values or meanings.

Standalone numeric rows show one Obsidian setting heading and help block. The slider and editable value share that help. Style controls within tool defaults keep their own labels without the decorative menu heading icons. Headings for swatches and icon-only choices identify the selected value as in [Style](embed-ui.md#menus-and-adaptive-panels).

Settings inherit Obsidian's neutral `SettingGroup` surface and its host-owned radius rather than adding a nested surface or copying the enclosing border, radius, or panel treatment from an adaptive Style or Background menu. In phone and tablet Inkbook dialogs, cards use the host interactive-normal color. Dropdowns and text fields within those cards use background-primary, with background-primary-alt for hover, so unfocused controls remain distinct from the card. The surrounding modal surface retains its native color. Native host dividers separate independent settings rows. Side-by-side native dropdown and toggle controls are vertically centered against the complete label-and-description block in every settings group, including wrapped descriptions. Phone rows retain their native stacked layout. Expanded tool content and the Background type-and-spacing composition use whitespace instead of additional nested separator lines. Changing Background between None and a patterned type animates the bounded content-height change while the Spacing control leaves or enters; reduced motion applies the final height immediately. Background choice grids use the same radius on every corner of each choice; the first/last-item radii and dividers of the standalone phone Background list never apply to settings. Menu recognition applies to the control content and interaction model. Visual choice collections use all available inline space and keep their canonical order: choices remain in one row when they fit and wrap without horizontal scrolling when the settings viewport is narrower. A control commit updates its mounted row in place and preserves the settings scroll position. A setting whose value changes conditional row structure may rebuild that structure, but it restores the exact preceding scroll position before returning control to the user.

The following controls are visual choices rather than plain dropdowns:

- Select area uses icon-only Rectangle and Lasso choices with accessible names. The Select toolbar icon follows the active area choice immediately. Select inclusion uses a two-column Fully enclosed and Touched choice row whose labels wrap inside their controls instead of overflowing a narrow adaptive panel. The two independent groups retain this order and expose the same labels, values, and selected state in Style and Settings.
- Colors use the same twenty labelled Auto and fixed-color choices and selected state as Style.
- Outline style uses exactly three buttons, in the same order, with the same solid, dashed, and dotted line previews.
- Pen, highlighter, and outline widths use five evenly sized XS-through-XL choices with real line-width previews. The stored width values remain those in the type definitions and validation matrix.
- Fill uses the same No fill choice, color swatches, selected states, and fill-opacity treatment as Style. Fill is present only for closed shapes.
- Arrow start and end nodes use the same None, Arrow, Triangle, Diamond, and Circle endpoint icons and independent start/end selections.
- Coordinate-system dimension uses the same 2D and 3D axis icons.
- Table columns use the same compact stepper and retain the valid range of 1 through 12.
- Background type uses the same None, Lines, Dots, and Squares pattern choices and previews. Background spacing uses the same padded S/M/L/XL range with the absolute values documented above.

Numeric settings that benefit from continuous adjustment use a slider paired with a directly editable text field, not a dropdown. This applies to opacity, eraser radius, active buffer lines, and scroll preload margin. The slider and field update each other live, preserve the documented numeric representation and units, and commit one setting change on `change`. Opacity remains a finite normalized value from 0 through 1 even when the field presents a percentage. The field rejects incomplete, non-finite, out-of-range, or otherwise invalid input without persisting it. Background spacing retains the menu's discrete S/M/L/XL slider and visible current-size output. The table stepper remains a discrete numeric control because its bounded integer range is best communicated through increment and decrement actions.

Text font family uses the same compact dropdown in Style and tool defaults. The trigger uses Obsidian's `dropdown` class for native size, padding, colors, shadow, focus feedback, and double-chevron decoration, without a separate Inkbook appearance. Text-tool defaults place the content-sized control to the right of its label and description. Its intrinsic size accounts for the available font names and is capped at 240 pixels and the available control width; measurement labels remain hidden from assistive technology. The picker creates option rows on pointer entry, pointer down, keyboard focus, or opening. Each instance reuses its prepared rows, and keyboard navigation updates only the previous and next active rows. Each visible option is previewed in its own locally loaded font and vertically centered in its row. The owned popup follows the trigger's width, capped by the visual viewport, and updates when the trigger resizes. Desktop options use the shared compact menu typography and spacing; tablet and phone rows retain 44-pixel minimum touch targets. A list that fits reserves no empty scrollbar gutter. The selected option uses the shared visual-choice accent border and tinted background; keyboard navigation keeps its separate active-option feedback. It floats above adjacent controls in its owner's overlay layer, without changing the Style surface's height or scroll extent. It flips and clamps against the owning visual viewport within 264 CSS pixels; its listbox scrolls independently above a separated, full-width **Add font** row with a small plus icon and visible localized text. The complete row is clickable, uses the font options' hover and keyboard-focus treatment without a separate circular background, has a localized tooltip and accessible name, remains outside the font options, and opens the shared font library described in [Text Fields](text-fields.md#fonts-and-settings). Arrow keys, Home, End, and initial-letter navigation move the active option; Enter commits, while Escape or outside contact closes without changing the value. Tab moves from the open combobox to the Add font action; Shift+Tab returns to the combobox. Long names truncate visually and retain their full accessible name. The dropdown's temporary native Escape scope takes priority over the enclosing dialog. Mixed values select no option. Preview leases are temporary and do not add document font resources.

Other dropdowns are reserved for discrete values without a meaningful visual preview, such as startup tool, file placement, display refresh rate, and motion. Pen-tap insertion uses the binary toggle defined under [Device Settings](#device-settings). A dropdown MUST NOT replace a shared swatch, width preview, outline-style button group, endpoint or dimension icon group, pattern choice, slider-plus-field control, or table stepper merely for implementation convenience.

All controls have a visible sentence-case label, an accessible name and a visible focus state. Add a concise description when it explains a consequence, unit or dependency that the label and current value leave unclear. Choice controls expose their selected state to assistive technology. Touch targets are at least 44 CSS pixels in the phone settings layout. Multi-field forms use a modal with Save and Cancel only when one row cannot reasonably contain the fields.

### Persistence, validation, and reset behavior

- Invalid values show an inline error and are not persisted. The persisted-data loader repeats the same validation and falls back to the documented built-in default for an invalid field without silently clamping it.
- Rejected settings writes restore editable controls from the current confirmed settings and expose a concise inline persistence error associated with the affected control. Reset actions await their persistence result and use the same error presentation. Errors announce politely without moving focus or replacing the control; editing again or repeating the action retries normally and clears the previous message. Only the latest operation for that control may update its feedback. Superseded validation or write completions and disposed views cannot overwrite newer feedback or recreate detached controls; this UI lifetime guard does not cancel an already admitted storage write.
- Under full motion, validation messages enter, exit, and replace one another with Motion while the actual error text, hidden state, and `aria-describedby` relationship update immediately. Messages use the shared danger text tone. The decorative transition copy is hidden from assistive technology and inert. Its opacity and presence use the shared native Full Motion bridge in the element's owning window, so feedback does not wait for a React projection frame from another window. The affected setting row and following native rows retain their single layout-motion owner. Background pattern changes use this same native-row projection owner over 180 milliseconds. Identical validation text causes no additional projection work; changed text still remeasures wrapping and neighboring rows. Focus stays on the edited control, and reduced motion settles the same content and layout immediately.
- Each logical group provides a caution-toned `Reset group to defaults` action at its actual group end. The Shortcuts group presents four initially collapsed disclosures using the same native setting surface, typography, inline inset, bounded dividers, outer radius, and measured disclosure motion as tool sections, followed by its group reset. Expanded shortcut and reference entries use native setting-item name, description, and control structure. The expanded Canvas shortcuts disclosure provides per-action Reset and Clear controls. A final danger-toned `Reset all Inkbook settings` action requires confirmation. Resetting settings never modifies existing files or elements. Group and full resets preserve each open settings surface's expanded disclosures, visible row position, and keyboard focus. The native tab and canvas dialog retain their own presentation state, including the outer scroll owner of phone subpages. Rebuilt disclosures start in their retained state without replaying an expansion transition. If conditional content changes, the surviving visible row remains at the same viewport offset within the available scroll range. Presentation state is not persisted as a setting.
- Tool-default changes update vault defaults immediately. An already active editor keeps every current per-tool session value, so its next elements remain predictable; locking and reopening the editor initializes new session values from the changed defaults. Page-default changes affect only files created afterward. Device-setting changes apply immediately when safe, while an active pointer gesture retains the input mode with which it began.
- One typed declaration tree from `getControlDefinitions()` supplies the Inkbook modal and native tab. `PluginSettingTab.getSettingDefinitions()` adapts its simple controls to public render definitions that reuse the modal's asynchronous write/recovery renderer: native declarative persistence does not provide the required rollback and inline feedback after rejected writes. Names, descriptions, search aliases, dropdown option labels, conditional `visible` rules, and disabled state remain available. Typed `getControlValue()` and `setControlValue()` adapters expose nested settings without duplicate flattened state. Row teardown, owning-window `pagehide`, and plugin disposal release the native render adapter's feedback idempotently; reset actions retain their bounded render callback.
- `getSettingDefinitions()` performs no file access or expensive work. Declarative UI validation is repeated during persisted settings loading.

### Verifying settings parity

When changing a configurable Style or Background option, compare its settings default path, value domain, label, ordering, selected state, and control in both surfaces. Verify the affected Select area and inclusion choices, the three outline-style buttons, width previews, palette swatches, fill and opacity, endpoint and dimension icons, the table stepper, background choices, and S/M/L/XL spacing in Obsidian. Exercise affected version 3 vault or version 1 device migration, shortcut canonicalization, Inkbook and Obsidian shortcut conflicts, custom removal of host defaults, malformed hotkey-state fallback, slider and field synchronization, invalid input rollback, inline errors, group and full reset, persistence failures, and accessibility of collapsible sections. Preserve the existing vault and session semantics.

## Text Defaults and Font Library

`ToolDefaultsV1` also includes `text: TextDefaultsV2`, and `StartupToolV1` includes `"text"`. `InkbookSettingsV4` includes `fontLibrary: FontLibraryEntryV2[]`; valid earlier version 4 settings receive the built-in text defaults and an empty font index. Text defaults and the import/remove behavior are canonical in [Text Fields](text-fields.md#fonts-and-settings). **Appearance > Manage font library** and the font picker's **Add font** action open the same library. The library stores only face metadata in plugin data; local binaries use public Vault APIs and remain after an entry is removed. Existing text documents retain their embedded faces independently of this index.

Text defaults reuse the Style control order and font-size UI range defined in [Text Fields](text-fields.md#fonts-and-settings), including preservation of valid stored sizes outside the slider endpoints. Settings preview slider values locally and persist on change; canvas selection previews have their own lifecycle and do not mutate these defaults.

The General settings group exposes the vault-wide `copyTextFieldsAsText` toggle, separate from element style defaults. Its built-in value is `false`; valid older settings receive that value additively. Changes apply immediately to active editors. The General group reset and complete reset restore `false`. Clipboard representations and retained Markdown/LaTeX behavior are canonical in [Text Fields](text-fields.md#persistence-clipboard-and-pdf).

## Related Documentation

See the [implementation specification](specification.md), [file format](file-format.md), [editor tools](editor-tools.md), and [features](features.md) for the surrounding product contracts.
See [keyboard shortcuts](keyboard-shortcuts.md), [quality and testing](quality-and-testing.md), and [Obsidian integration](obsidian-integration.md) for their respective boundaries.
