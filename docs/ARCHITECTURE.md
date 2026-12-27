# KAD Geometry Engine — architecture (v0.1, milestones 1 and 2)

## Goal

Turn a measured façade, user-defined regions and (optionally) a reference image into
dimensionally exact, editable geometry: 2D elevation, synchronized orthographic 3D
model, and CAD drawings — without manually redrawing anything.

The axonometric view is only a *view* of the model. The source of truth is a typed,
versioned, parametric document in real-world millimetre coordinates.

## Layers

```
            ┌────────────── UI (React) ──────────────┐
            │ LeftPanel   Editor2D (Konva)  RightPanel│
            │             Viewer3D (Three.js)         │
            └───────▲───────────────┬────────────────┘
          derived   │               │ ops (commands)
          model     │               ▼
            ┌───────┴─────── state (zustand) ────────┐
            │ doc · undo/redo history · selection     │
            │ brick tool: brush · ghost · chain       │
            └───────▲───────────────┬────────────────┘
                    │ regenerate()  │ applyOp()
            ┌───────┴─────── core (pure TS) ─────────┐
            │ model → parametric → sketch → solid →  │
            │ drawing → export (DXF/SVG/JSON/CSV)    │
            │ blocks: catalog, generators, placement │
            └────────────────────────────────────────┘
```

`src/core` has no UI or rendering dependencies, so it can be moved into KAD Atlas as a
package (or run in a worker / on a server) unchanged.

## Document model (`core/model/types.ts`)

```
KadDocument (format, schemaVersion = 2, revision, units = mm)
└─ Project            materials[]
   └─ Space
      └─ Façade       width, height, origin, wallThickness, reference image, drawings[]
         └─ Region    semantic type, material, Extrude feature, LinearPattern feature
            ├─ panelSystem: PanelLayoutParams + per-panel overrides
            ├─ sketch:      Sketch { points, segments, constraints }
            └─ block:       BlockParams { type, x, z, width, height | null, frontMaterial, params }
```

Every entity has a stable `id`, `parentId`, `name`, `rev` (bumped on change) and optional
per-parameter `provenance` (`measured` / `assumed` / `derived`).

Derived (never stored): `DerivedFace` → `Solid` (prism B-rep: profile, y-range, bbox,
volume, mesh, edges) → `Drawing` (primitives + dimensions). For bricks also `DerivedBlock`
(nominal box + the ids of its part solids) and the cut list.

Mapping to the conceptual hierarchy *Project → Space → Façade → Region → Sketch → Face →
Feature → Solid → Drawing*: Sketch and layout rules live in the Region; Faces are derived
from them; Features (extrude, pattern) are region parameters; Solids and Drawings are
derived; drawing *definitions* (type, scale, section position) are stored on the Façade.

## Algorithms

| Step | Module | Notes |
|---|---|---|
| Calibration | `calibration/homography.ts` | 4-point DLT homography pixel ↔ façade; image rectified per pixel in the UI |
| Points | `sketch/snap.ts` | endpoint/vertex › axis alignment › grid; adaptive snap increment |
| Lines → faces | `sketch/faces.ts` | crossing/overlap detection, dangling-chain pruning, planar half-edge face tracing, stable face keys (hash of boundary segment ids), nested-contour warning |
| Constraints | `sketch/constraints.ts` | iterative solver: horizontal, vertical, fixed, distance; dragged point pinned |
| Layout rules | `parametric/panelLayout.ts` | `run = n·w + (n−1)·g`; fixed-width (centre/start/end) or fill-width; overflow is an error, never clipped |
| Brick parts | `blocks/catalog.ts`, `blocks/generators.ts` | 8 catalog entries; two generators (carcass, board) emit axis-aligned boards inside the nominal box |
| Brick placement | `blocks/placement.ts`, `blocks/fill.ts` | anchor lock, tiered magnetic snap, seat on wall skins, box collision, slide / fit / blocked; fill policies |
| Solids | `solid/extrude.ts` | exact prism: ear-clipping caps, outward normals, edges, volume |
| Regeneration | `parametric/regenerate.ts` | region → faces → extrude → pattern → solids; brick → parts → one solid per part; validation issues |
| Drawings | `drawing/projection.ts` | elevation (XZ), plan (XY), section at X (profile ∩ cutting plane); chain + overall dimensions; texts too wide for their segment move to a further row (`explodeDimensions`) |
| Export | `export/dxf.ts`, `svg.ts`, `json.ts`, `cutlist.ts`; `render/glb.ts` | DXF R12 with layers; SVG at scale; JSON with schema validation + migrations; CSV cut list; GLB visual mesh |

## Brick system (`core/blocks`)

Click-to-build furnishing: a brick is armed, a ghost follows the pointer, a click places it.
All of the geometry and all of the placement rules are pure functions in `src/core/blocks`;
the store and the two views only feed them a pointer position and draw the result.

### Model

A brick is a `BlockRegion`: one more variant of `Region`, with `source: 'block'`. It stores
a **nominal box** and nothing about its boards:

- `block.x`, `block.z`, `block.width`, `block.height` — façade-local bottom-left corner and
  size. `height: null` means "up to the ceiling" (`facade.height − z`), so a ceiling-high
  panel follows the wall when its height changes.
- `extrude.thickness` is the overall depth, fronts included; `extrude.standoff` is the
  distance of the back plane from the wall. Nominal box in façade-local y:
  `[−(standoff + depth), −standoff]`.
- `block.type` is a catalog id, `block.params` a snapshot of the catalog parameters
  (plinth, shelves, doors, drawers, joint), `region.material` the body material and
  `block.frontMaterial` the material of doors and drawer fronts (null → body material).
- `pattern` is always null. Provenance on creation: width, height and thickness `assumed`,
  standoff `derived`.

Because a brick is a region, selection, rename, visibility, Delete and undo work as for
any other region. `geometry.ts` reads rectangles and boxes straight from the document
(`blockRect`, `blockBox`, `blockBoxes`) and holds the rule every brick operation keeps,
`validateBlocks`: finite positive size, size inside the catalog range (known types only;
the derived height of a ceiling-high brick is exempt), inside the façade, no shared volume
with another brick. Touching is legal.

### Catalog and generators

`catalog.ts` is a frozen table of eight `BlockDef`s in hotkey order: lowerCabinet,
upperCabinet, tallCabinet, drawerUnit, panel, shelf, openUnit, countertop. A definition
carries the generator (`carcass` or `board`), the kind of fronts, the anchor
(`floor` / `datum` / `support` / `free`) with its default height, the size ranges and width
presets, the fill policy (`repeat` / `equal` / `span`), default materials, numeric
parameters with limits, and `skin` (only the wall panel: other bricks seat in front of it).

`generators.ts` turns a definition, a size and parameters into `PartSpec[]` in block-local
coordinates (x in [0, W], z in [0, H], d in [0, D], d = 0 at the back):

- **carcass** — back, two sides, bottom, top, shelves, a kick board when the plinth is
  above 0, then doors or drawer fronts. Fronts are inset by half the 3 mm reveal on every
  side, so neighbouring bricks tile on round module sizes with a uniform joint and no gap
  entry. With fronts, only the fronts and the kick are flagged `show`; an open unit shows
  its carcass (not the back).
- **board** — one part filling the box, narrowed by the `joint` parameter for wall panels.

Extents are clamped to the nominal box and empty parts are dropped, so no part can leave
its brick. Emit order is fixed (back, side-l, side-r, bottom, top, shelf-n, kick,
door-n | drawer-n), which keeps solid ids and exports stable.

### Regeneration

`regenerateFacade` handles a brick before the face pipeline of the other regions, which is
untouched. Per part it builds one `DerivedFace` and one prism through the existing kernel:
profile = the part's rectangle on the façade plane, y-range from the standoff and the
part's depth range, id `${regionId}/${part.key}/0`, material = front or body material.
Each solid carries `part` (key, role, name, `show`, thickness axis); `model.blocks` lists
one `DerivedBlock` per visible brick. A hidden brick has no solids and no `DerivedBlock`.
A brick of an unknown type is kept and regenerates as one placeholder box.

Issues: `block-size` and negative `standoff` (errors, no solids), `block-overlap` (error on
the later brick), `block-unknown-type`, `outside-facade` (once per brick, on its box),
`block-range` (size outside the catalog range) and `block-clash` (the box runs into a solid
of another region) as warnings.

### Placement pipeline (`resolvePlacement`)

Input: catalog definition, brush size, façade-local cursor, façade size, obstacles
(`collectObstacles`: every brick box from the document plus the bounding box of every other
solid), zoom (`pxPerMm`), `free` (Alt) and `allowFit`. Output: a `Placement` with status
`ok` / `fit` / `blocked`, the rect, the standoff, snap kinds, guides and the clearance left
and right. The function is total: any input yields a finite rect, and an `ok` or `fit` rect
is inside the façade and collides with nothing. Fixed order:

1. **Input check** — non-finite or non-positive sizes give `blocked: Invalid size`.
2. **Z anchor** — the height the type rests at: 0 (`floor`), `defaultZ` (`datum`), the top
   nearest to the cursor among the bricks under it, else `defaultZ` (`support`), none
   (`free`). A ceiling-high brush starts there and runs to the ceiling. Otherwise the ghost
   locks to the anchor while the cursor is within max(height, 300 mm) of the resting centre,
   so the user aims in X only.
3. **Z tiers** when not locked — support (16 px: floor, ceiling, top or underside of a brick
   above / below) → datums and levels of other bricks (10 px; `DATUMS` = 0, 100, 820, 860,
   1460, 2180) → 50 mm grid (`MODULE`).
4. **X tiers** — contact with a brick on the same row (16 px) → façade edge (16 px) →
   alignment with bricks on other rows (10 px) → 50 mm grid. The radius in mm is the pixel
   radius at the current zoom, clamped to 5 mm … 45 % of the ghost size and to at most
   75 mm (16 px tiers) or 40 mm (10 px tiers), so the grid stays reachable when zoomed out. Inside a tier the
   nearest candidate wins; a tie goes to the smaller coordinate.
5. **Free mode** replaces steps 2–4 by rounding to 1 mm.
6. **Clamp into the façade**; a ghost wider or taller than the wall is blocked.
7. **Seat** (`seatStandoff`) — the standoff becomes the largest front of the wall skins
   behind the ghost: non-brick solids whose front is at most `SEAT_MAX` = 60 mm off the wall
   and that the rect overlaps (a lambri panel system), and skin bricks under the cursor.
   A skin ghost (wall panel) seats on non-brick skins only: skin bricks are ordinary
   obstacles to it, so panels are never stacked on panel bricks.
8. **Collision** at y = `[−(standoff + depth), −standoff]` against every box.
9. **Slide or fit** when it collides, using the free x-intervals of the row
   (`freeIntervalsX`): stay under the cursor if that interval is wide enough; else shrink
   into it when it is at least the minimum width of the type and `allowFit` is set (`fit`);
   else move to the nearest interval that takes the full width, at its nearer end; else
   `blocked: No free space on this row`.
10. **Re-seat** at the final position; a collision there blocks the ghost. The clearance is
    the distance from the rect to the ends of its free interval.

`fill.ts` expands a placement into a run (Shift): the free interval around the placed rect
is divided by the type's policy — `repeat` (as many bricks of the brush width as fit,
leftover reported), `equal` (equal widths, no leftover) or `span` (one piece, limited to
the unbroken run of bricks it rests on, `supportSpan`). All rects share the placement's z,
height and standoff.

The same module keeps edits of placed bricks legal: `neighbourSlot` (the slot beside or on
top of a brick, null when taken or outside), `resizeRect` (an edge snaps, stays inside the
size range of the type and stops at the first obstacle) and `nudgeRect` (a step that stops
flush). `resizeRect` and `nudgeRect` return the input rect itself when nothing changes,
which is the no-op test. `intersectFacadePlane` maps a 3D pick ray to the façade-local
cursor.

### Operations

Four ops in `core/ops/operations.ts`: `addBlocks` (atomic: all bricks or none), `setBlock`
(position, size, depth, standoff, front material), `setBlockParams` (keys and limits from
the catalog entry) and `swapBlockType` (same id and x; z moves to the anchor of floor and
datum types, the width is clamped, height and depth are kept where the new type allows
them, shared parameters carry over). Each runs `validateBlocks`
after the change and throws `OpError`, which leaves the document untouched. `setExtrude`
re-validates when the region is a brick; `setPattern` rejects bricks.

### Store (`state/store.ts`, `state/modelCache.ts`)

Brick-tool state is UI state and never part of the document:

- `brush` — settings of the next brick (type, width, height or null, depth, materials,
  parameters). The last brush of each type is remembered for the session and dropped when a
  project is loaded.
- `ghost` — what a click would add: one rect or a fill run, status, reason when blocked,
  standoff, guides, clearance and a size label. `pointerAt(input)` recomputes it through
  `resolvePlacement` (and `planFill` with Shift); a size the document would refuse blocks
  the ghost, so a ghost that is not blocked can always be committed.
- `chain` — click-again-to-continue. After a single placement the next ghost is the slot
  beside the last brick while the pointer stays within 8 px of where it was; direction
  right if that slot is free, else left. `+` handles start a chain in their direction.
- `commitGhost()` creates the regions and calls `apply(addBlocks(...))` once: one click is
  one undo step. `addNeighbour` clones a brick into a neighbouring slot; `nudgeSelection`
  moves the selected brick by 50 mm or 1 mm. Undo, redo and load clear ghost and chain;
  leaving the brick tool selects the last placed brick.

`modelCache.ts` caches the regenerated model, its drawings and the obstacle list per
document identity. It imports neither React nor the store, so the store can read derived
geometry without an import cycle.

Both views call the same store actions. The 2D editor also offers drag-move, resize grips
and `+` handles on the selected brick; the 3D viewer places and selects only.

### Drawings and cut list

- **Elevation** draws of a brick only the parts flagged `show`. Brick boxes are dimensioned
  in the top and right chains together with sketched components, so no board thickness,
  reveal or plinth leaks into the set-out. Panel-system chains (bottom, left) are unchanged.
- **Plan** draws one footprint per brick (its nominal box) on the layer of its semantic
  type; `KAD-COUNTERTOP` is new.
- **Section** cuts every board in the cutting plane onto `KAD-CUT` and dimensions the
  nominal boxes of the bricks it passes through.
- Output of documents without bricks is byte-identical to milestone 1.
- **Cut list** (`export/cutlist.ts`): `deriveCutList(models)` gives one row per material and
  board size (name, quantity, length, width, thickness). A brick part is measured along its
  own thickness axis; any other solid is a sheet of its extrusion thickness cut from the
  bounding rectangle of its profile. Placeholder boxes are skipped. `cutListToCsv` writes
  `;`-separated lines with `.` decimals and guards text fields against spreadsheet formulas.

### Schema v2

`SCHEMA_VERSION` is 2. v2 adds block regions and the `countertop` semantic; every v1
document is a valid v2 document, so `MIGRATIONS[1]` only bumps the version. `parseDocument`
accepts `source: 'block'` and checks the type string, a finite position, a positive width,
a height that is null or positive, and a parameter object. The type is not checked against
the catalog: a brick from a newer catalog survives a load / save round trip unchanged.

### Acceptance

`core/blocks/furnishedWall.test.ts` is the milestone-2 acceptance test. It builds the
furnished wall (`core/examples/furnishedWall.ts`: five clicks → 13 bricks → 93 boards)
through the placement rules and checks positions, solids, issues, all three drawings, the
DXF, determinism, the cut list, the save / reopen round trip and the committed files in
`examples/`.

## Decisions

- **Own DXF writer instead of Maker.js.** We need TEXT entities for dimension values,
  explicit layer colours/linetypes, R12 compatibility and byte-deterministic output for
  tests. The writer is ~150 lines and validated with ezdxf (0 audit errors). The drawing
  model (`Primitive[]`) is exporter-agnostic, so Maker.js or another backend can be added.
- **Prism kernel now, OpenCascade later.** 2.5D façade components (panels, lambri, niches,
  shelves, carcasses) are exact prisms. `core/kernel/GeometryKernel.ts` defines the interface
  an OpenCascade.js kernel will implement for booleans, fillets, free-form parts and STEP.
- **Immutable documents (immer).** Exact undo/redo, cheap change detection, and a model
  cache keyed by document identity.
- **Raw Three.js instead of react-three-fiber.** Keeps rendering a thin one-way adapter.
- **A brick is a region, not a new entity kind.** Selection, Delete, undo, visibility and
  the `${regionId}/${key}/${instance}` solid ids work unchanged, and v1 files need no data
  migration.
- **One placement module for every entry point.** The ghost in 2D and 3D, drag-move, resize,
  nudge, chain and `+` handles, the example builder and the tests all call
  `core/blocks/placement.ts`, so a brick lands in the same place however it was put there.
- **A `show` flag instead of hidden-line removal.** The generator knows which boards are
  behind the fronts, which is deterministic and needs no occlusion geometry.
- **The catalog is code.** Eight definitions and two generators are easier to test than a
  data format; golden tests per brick guard the generated boards.

## Known limits (v0.1)

- Holes/voids inside a contour are reported, not subtracted (needs B-Rep booleans).
- Clash detection covers bricks only: brick against brick is an error, brick against a
  solid of another region a warning. Overlapping solids of two non-brick regions are not
  reported.
- Elevation drawing has no hidden-line removal. Brick parts carry a `show` flag instead, but
  a brick standing in front of another solid (a cabinet in front of a wall panel) does not
  hide it.
- One façade per space in the UI (the model already supports several).
- Arcs/curves are not in the sketch model yet (phase 2: free-form furniture and curves).
- Placement obstacles are axis-aligned boxes. A non-rectangular sketch solid blocks and
  seats bricks by its bounding box. Of the geometry on the wall only bricks are snap
  targets; the ghost does not snap to panel systems or sketches.
- A wall panel is kept off panel bricks at its own depth only. On a wall that is partly
  clad with a lambri panel system, a panel seated on the lambri can still reach in front of
  a panel brick standing on the bare wall beside it; fill and chain behave the same way.
- Generator constants live in code (board 18, back 8, front 18, air gap 2, reveal 3, shelf
  setback 20, kick recess 50 mm). Changing one changes the boards of every saved project;
  there is no catalog versioning, so such a change needs a schema migration.
- `DATUMS` and `MODULE` are constants, not per-façade settings.
- Brick settings (the brush) are remembered per session only.
- Deferred, not built: multi-select and batch edits; filler brick and slat panel; press-drag
  runs and duplicate / swap hotkeys; `+` handles, drag-move and resize in the 3D viewer;
  per-part material overrides; rails, dividers and other joinery detail with its validation;
  cut-list extras (grain direction, edge banding, hardware, nesting); one-click compositions
  and user-saved bricks; recessed niches and worktop cut-outs (need B-Rep booleans); STEP
  export of bricks (only with a kernel whose `capabilities.step` is true).
