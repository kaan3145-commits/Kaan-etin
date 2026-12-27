import { create } from 'zustand';
import { BLOCK_CATALOG, defaultParams, getBlockDef } from '../core/blocks/catalog';
import { planFill } from '../core/blocks/fill';
import { blockRect } from '../core/blocks/geometry';
import {
  MODULE,
  collectObstacles,
  freeIntervalsX,
  neighbourSlot,
  slotRect,
  slotStandoff,
  nudgeRect,
  resolvePlacement,
  type Guide,
  type PlacementInput,
  type SnapKind,
} from '../core/blocks/placement';
import type { BlockDef, Box, Range, Rect, Side, YRange } from '../core/blocks/types';
import { formatMm } from '../core/drawing/dimensions';
import { createWallPanelingExample } from '../core/examples/wallPaneling';
import { parseDocument, serializeDocument } from '../core/export/json';
import { EPS, round6, type Vec2 } from '../core/geometry/vec';
import { cloneBlockRegion, createBlockRegion } from '../core/model/factory';
import { findFacade, findRegion, firstFacade } from '../core/model/query';
import type { BlockRegion, Facade, Id, KadDocument, Mm } from '../core/model/types';
import { addBlocks, applyOp, setBlock, type Op } from '../core/ops/operations';
import type { SnapSettings } from '../core/sketch/snap';
import { getModel, getObstacles } from './modelCache';

export type Tool = 'select' | 'point' | 'line' | 'rect' | 'brick';

export type Selection =
  | { kind: 'facade'; id: Id }
  | { kind: 'region'; id: Id }
  | { kind: 'solid'; id: string; regionId: Id }
  | { kind: 'point'; id: Id; regionId: Id }
  | { kind: 'segment'; id: Id; regionId: Id }
  | null;

export type ViewPreset = 'iso' | 'front' | 'top' | 'right';

/** Settings of the next brick to place. `height` null = up to the ceiling. */
export interface Brush {
  type: string;
  width: Mm;
  height: Mm | null;
  depth: Mm;
  material: Id;
  frontMaterial: Id | null;
  params: Record<string, number>;
}

/** Preview of what `commitGhost` would add: one brick, or a run of them in fill mode. */
export interface Ghost {
  mode: 'single' | 'fill';
  status: 'ok' | 'fit' | 'blocked';
  /** Why the ghost is blocked. */
  reason?: string;
  /** Façade-local, left to right. A blocked ghost keeps the rect it could not take, for drawing only. */
  rects: Rect[];
  depth: Mm;
  standoff: Mm;
  snapX: SnapKind;
  snapZ: SnapKind;
  guides: Guide[];
  /** Free run left and right of the rects on their row. */
  clearance: { left: Mm; right: Mm };
  /** Fill mode: what remains of the row, in mm. */
  leftover: Mm;
  label: string;
}

/** A pointer position over a view: façade-local cursor (`y` is façade z) plus its screen position. */
export interface PointerInput {
  cursor: Vec2;
  pxPerMm: number;
  sx: number;
  sy: number;
  shift: boolean;
  alt: boolean;
  source: '2d' | '3d';
}

/** Click-again-to-continue: the next ghost is the slot beside `lastId` while the pointer stays put. */
export interface Chain {
  lastId: Id;
  dir: Side;
  sx: number;
  sy: number;
  source: '2d' | '3d';
}

interface HistoryEntry {
  doc: KadDocument;
  label: string;
}

interface State {
  doc: KadDocument;
  past: HistoryEntry[];
  future: HistoryEntry[];
  /** Label of the last committed operation, for the status bar. */
  lastAction: string;
  selection: Selection;
  hover: string | null;
  tool: Tool;
  /** Sketch region receiving new points/lines. */
  activeRegionId: Id | null;
  activeFacadeId: Id;
  error: string | null;
  viewPreset: { preset: ViewPreset; nonce: number };
  layout: 'split' | '2d' | '3d';
  snaps: SnapSettings;
  showDimensions: boolean;
  calibrating: boolean;
  /** Brick tool: the brick to place next; null until a brick is armed. */
  brush: Brush | null;
  ghost: Ghost | null;
  chain: Chain | null;
  /** Last brick placed since the brick tool was armed; selected when the tool is left. */
  lastPlacedId: Id | null;

  /** Applies an operation as one undoable step. Returns false (and sets `error`) when it is rejected. */
  apply: (op: Op, label: string) => boolean;
  /** Starts an interactive edit (drag): records one undo step, subsequent `applyLive` calls are not recorded. */
  beginLive: (label: string) => void;
  applyLive: (op: Op) => void;
  undo: () => void;
  redo: () => void;
  load: (doc: KadDocument) => void;
  loadText: (text: string) => boolean;
  serialize: () => string;
  select: (s: Selection) => void;
  setHover: (id: string | null) => void;
  setTool: (t: Tool) => void;
  setActiveRegion: (id: Id | null) => void;
  setError: (e: string | null) => void;
  setView: (p: ViewPreset) => void;
  setLayout: (l: 'split' | '2d' | '3d') => void;
  setSnaps: (s: Partial<SnapSettings>) => void;
  setShowDimensions: (v: boolean) => void;
  setCalibrating: (v: boolean) => void;

  /** Switches to the brick tool with a brush copied from `from`, else the last brush of that type, else the catalog defaults. */
  armBrick: (type: string, from?: BlockRegion) => void;
  setBrush: (patch: Partial<Brush>) => void;
  /** Brick tool: recomputes the ghost for a pointer position. */
  pointerAt: (p: PointerInput) => void;
  /** The pointer left the view: no ghost, no chain. */
  clearGhost: () => void;
  /** Adds the ghost's bricks as one undoable step. False when there is no ghost or it is blocked. */
  commitGhost: () => boolean;
  /** Clones a brick into the free slot on one of its sides; `arm` continues with the brick tool from that screen position. */
  addNeighbour: (regionId: Id, side: Side, arm?: { sx: number; sy: number; source: '2d' | '3d' }) => boolean;
  /** Moves the selected brick by one module (50 mm), or 1 mm when `fine`. False when it cannot move. */
  nudgeSelection: (dx: -1 | 0 | 1, dz: -1 | 0 | 1, fine: boolean) => boolean;
}

const HISTORY_LIMIT = 200;
const AUTOSAVE_KEY = 'kad-geometry-engine:autosave';
/** A chain continues while the pointer stays this close (px) to where it was started. */
const CHAIN_PX = 8;

function initialDoc(): KadDocument {
  try {
    const saved = localStorage.getItem(AUTOSAVE_KEY);
    if (saved) return parseDocument(saved);
  } catch {
    /* no storage or corrupt autosave: fall back to the example */
  }
  return createWallPanelingExample();
}

const startDoc = initialDoc();

// ---------------------------------------------------------------- bricks

/**
 * Where the pointer last was over a view while the brick tool is armed; null once it has left.
 * Kept out of the state because it changes on every mouse move.
 */
let pointer: PointerInput | null = null;
/** Last brush of each brick type, for this session and document only. */
const brushes = new Map<string, Brush>();

type GhostState = Pick<State, 'ghost' | 'chain'>;
type GhostContext = Pick<State, 'doc' | 'activeFacadeId' | 'brush' | 'chain'>;

const activeFacade = (s: Pick<State, 'doc' | 'activeFacadeId'>): Facade => findFacade(s.doc, s.activeFacadeId) ?? firstFacade(s.doc);
const yOf = (standoff: Mm, depth: Mm): YRange => ({ y0: round6(-(standoff + depth)), y1: round6(-standoff) });
const sameGhost = (a: Ghost | null, b: Ghost | null): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/** A brush carries exactly the parameters of its type, inside their limits. */
function cleanParams(def: BlockDef, params: Record<string, number>): Record<string, number> {
  const out = defaultParams(def);
  for (const [key, p] of Object.entries(def.params)) {
    const v = params[key];
    if (Number.isFinite(v)) out[key] = Math.min(p.max, Math.max(p.min, v));
  }
  return out;
}

function defaultBrush(def: BlockDef): Brush {
  return {
    type: def.type,
    width: def.width.def,
    height: def.toCeiling ? null : def.height.def,
    depth: def.depth.def,
    material: def.material,
    frontMaterial: def.frontMaterial,
    params: defaultParams(def),
  };
}

function brushOf(def: BlockDef, r: BlockRegion): Brush {
  const { block } = r;
  return {
    type: def.type,
    width: block.width,
    height: block.height,
    depth: r.extrude.thickness,
    material: r.material,
    frontMaterial: block.frontMaterial,
    params: cleanParams(def, block.params),
  };
}

/**
 * Why the document would refuse bricks of these sizes, or null. Mirrors the catalog range
 * check of `validateBlocks`, so a ghost that is not blocked can always be committed.
 */
function sizeProblem(def: BlockDef, brush: Brush, rects: readonly Rect[]): string | null {
  const checks: Array<[string, Mm, Range]> = [];
  for (const r of rects) {
    checks.push(['Width', r.width, def.width]);
    // A ceiling-high brick follows the façade, so its height is not held to the range.
    if (!(brush.height === null && def.toCeiling)) checks.push(['Height', r.height, def.height]);
  }
  checks.push(['Depth', brush.depth, def.depth]);
  for (const [what, value, range] of checks) {
    if (!(value >= range.min - EPS && value <= range.max + EPS)) {
      return `${what} ${formatMm(value)} mm is outside ${range.min}–${range.max} mm`;
    }
  }
  return null;
}

/** Free run left and right of a row of rects (listed left to right) on their band. */
function clearanceOf(rects: readonly Rect[], y: YRange, boxes: readonly Box[], facadeWidth: Mm): { left: Mm; right: Mm } {
  const first = rects[0];
  const last = rects[rects.length - 1];
  const x1 = last.x + last.width;
  const home = freeIntervalsX({ z0: first.z, z1: first.z + first.height, ...y }, boxes, facadeWidth).find(
    (s) => first.x >= s.a - EPS && x1 <= s.b + EPS,
  );
  return home ? { left: Math.max(0, round6(first.x - home.a)), right: Math.max(0, round6(home.b - x1)) } : { left: 0, right: 0 };
}

const sizeLabel = (r: Rect, depth: Mm, standoff: Mm): string =>
  `${formatMm(r.width)} x ${formatMm(r.height)} x ${formatMm(depth)}${standoff > 0 ? ` +${formatMm(standoff)}` : ''}`;

function fillLabel(rects: readonly Rect[], leftover: Mm): string {
  const total = rects.reduce((sum, r) => sum + r.width, 0);
  return `${rects.length} x ${formatMm(rects[0].width)} = ${formatMm(total)}${leftover > 0 ? ` - gap ${formatMm(leftover)}` : ''}`;
}

/**
 * The slot a brush-sized brick takes beside `last`, flush with that brick or in front of the
 * wall skin behind the slot, whichever is further out. `slot` is null
 * when it is taken or leaves the façade; `want` is the rect it would have had.
 */
function chainSlot(brush: Brush, last: BlockRegion, dir: Side, boxes: readonly Box[], facade: Facade) {
  const of = blockRect(last, facade.height);
  const z = dir === 'up' ? round6(of.z + of.height) : of.z;
  const size = { width: brush.width, height: brush.height ?? round6(facade.height - z) };
  const want = slotRect(of, dir, size);
  const standoff = slotStandoff(want, last.extrude.standoff, boxes);
  // The depth is the new brick's, so the check covers the box that would be created.
  const y = yOf(standoff, brush.depth);
  return { slot: neighbourSlot(of, dir, size, y, boxes, facade), want, standoff, y };
}

function chainGhost(def: BlockDef, brush: Brush, last: BlockRegion, dir: Side, boxes: readonly Box[], facade: Facade): Ghost {
  const { slot, want, standoff, y } = chainSlot(brush, last, dir, boxes, facade);
  const rect = slot ?? want;
  const base: Omit<Ghost, 'status' | 'reason' | 'guides' | 'clearance'> = {
    mode: 'single',
    rects: [rect],
    depth: brush.depth,
    standoff,
    snapX: dir === 'up' ? 'align' : 'contact',
    snapZ: dir === 'up' ? 'support' : 'align',
    leftover: 0,
    label: sizeLabel(rect, brush.depth, standoff),
  };
  const reason = sizeProblem(def, brush, [want]) ?? (slot ? undefined : 'Row is full');
  if (!slot || reason) return { ...base, status: 'blocked', reason, guides: [], clearance: { left: 0, right: 0 } };
  // The guide marks the face shared with the previous brick.
  const guide: Guide =
    dir === 'up'
      ? { axis: 'z', at: slot.z, kind: 'support' }
      : { axis: 'x', at: dir === 'right' ? slot.x : round6(slot.x + slot.width), kind: 'contact' };
  return { ...base, status: 'ok', guides: [guide], clearance: clearanceOf([slot], y, boxes, facade.width) };
}

/**
 * The ghost for a pointer position (null: the pointer is over no view). While a chain holds,
 * the ghost is the slot beside the last brick; otherwise it follows the cursor, and Shift
 * expands it to a run. Shift always leaves the chain, so the fill preview is what a commit adds.
 */
function ghostAt(s: GhostContext, p: PointerInput | null): GhostState {
  const { brush, chain } = s;
  const def = brush && getBlockDef(brush.type);
  if (!brush || !def) return { ghost: null, chain: null };
  const facade = activeFacade(s);
  const boxes = getObstacles(getModel(s.doc, facade.id));

  // Without a pointer (keyboard, or right after a '+' handle) the chain holds as it is.
  if (chain && (!p || (!p.shift && p.source === chain.source && Math.hypot(p.sx - chain.sx, p.sy - chain.sy) <= CHAIN_PX))) {
    const last = facade.regions.find((r) => r.id === chain.lastId);
    if (last?.source === 'block') return { ghost: chainGhost(def, brush, last, chain.dir, boxes, facade), chain };
  }
  if (!p) return { ghost: null, chain: null };

  const input: PlacementInput = {
    def,
    width: brush.width,
    height: brush.height,
    depth: brush.depth,
    cursor: p.cursor,
    facade: { width: facade.width, height: facade.height },
    boxes,
    pxPerMm: p.pxPerMm,
    free: p.alt,
    allowFit: true,
  };
  const at = resolvePlacement(input);
  const mode = p.shift ? 'fill' : 'single';
  let { status, reason } = at;
  let rects = [at.rect];
  let leftover = 0;
  if (mode === 'fill' && status !== 'blocked') {
    const fill = planFill(input, at);
    if (fill.rects.length > 0) ({ rects, leftover } = fill);
    else reason = 'Nothing to fill';
  }
  // A size the document would refuse blocks the ghost, like a missing slot does.
  if (status !== 'blocked') reason ??= sizeProblem(def, brush, rects) ?? undefined;
  if (reason) status = 'blocked';
  const run = mode === 'fill' && status !== 'blocked';
  return {
    chain: null,
    ghost: {
      mode,
      status,
      ...(reason ? { reason } : {}),
      rects,
      depth: brush.depth,
      standoff: at.standoff,
      snapX: at.snapX,
      snapZ: at.snapZ,
      guides: at.guides,
      clearance: run ? clearanceOf(rects, yOf(at.standoff, brush.depth), boxes, facade.width) : at.clearance,
      leftover,
      label: run ? fillLabel(rects, leftover) : sizeLabel(rects[0], brush.depth, at.standoff),
    },
  };
}

// ---------------------------------------------------------------- store

export const useStore = create<State>((set, get) => {
  /** Publishes a recomputed ghost; nothing is set (and no subscriber runs) when it did not change. */
  const show = (next: GhostState) => {
    const s = get();
    if (next.chain !== s.chain || !sameGhost(next.ghost, s.ghost)) set(next);
  };

  return {
    doc: startDoc,
    past: [],
    future: [],
    lastAction: 'Opened project',
    selection: null,
    hover: null,
    tool: 'select',
    activeRegionId: null,
    activeFacadeId: firstFacade(startDoc).id,
    error: null,
    viewPreset: { preset: 'iso', nonce: 0 },
    layout: 'split',
    snaps: { grid: true, endpoint: true, axis: true },
    showDimensions: true,
    calibrating: false,
    brush: null,
    ghost: null,
    chain: null,
    lastPlacedId: null,

    apply(op, label) {
      const { doc, past } = get();
      try {
        const next = applyOp(doc, op);
        set({ doc: next, past: [...past, { doc, label }].slice(-HISTORY_LIMIT), future: [], lastAction: label, error: null });
        return true;
      } catch (e) {
        set({ error: e instanceof Error ? e.message : String(e) });
        return false;
      }
    },

    beginLive(label) {
      const { doc, past } = get();
      set({ past: [...past, { doc, label }].slice(-HISTORY_LIMIT), future: [], lastAction: label });
    },

    applyLive(op) {
      try {
        set({ doc: applyOp(get().doc, op), error: null });
      } catch (e) {
        set({ error: e instanceof Error ? e.message : String(e) });
      }
    },

    undo() {
      const { past, future, doc } = get();
      const prev = past[past.length - 1];
      if (!prev) return;
      set({
        doc: prev.doc,
        past: past.slice(0, -1),
        future: [{ doc, label: prev.label }, ...future],
        lastAction: `Undo: ${prev.label}`,
        selection: validSelection(prev.doc, get().selection),
        ghost: null,
        chain: null,
      });
    },

    redo() {
      const { past, future, doc } = get();
      const next = future[0];
      if (!next) return;
      set({
        doc: next.doc,
        past: [...past, { doc, label: next.label }],
        future: future.slice(1),
        lastAction: `Redo: ${next.label}`,
        selection: validSelection(next.doc, get().selection),
        ghost: null,
        chain: null,
      });
    },

    load(doc) {
      // Brushes name materials of the document they were made in, so none survives a load.
      pointer = null;
      brushes.clear();
      const def = getBlockDef(get().brush?.type ?? '');
      set({
        doc,
        past: [],
        future: [],
        selection: null,
        activeRegionId: null,
        activeFacadeId: firstFacade(doc).id,
        lastAction: `Opened ${doc.project.name}`,
        error: null,
        brush: def ? defaultBrush(def) : null,
        ghost: null,
        chain: null,
        lastPlacedId: null,
      });
    },

    loadText(text) {
      try {
        get().load(parseDocument(text));
        return true;
      } catch (e) {
        set({ error: e instanceof Error ? e.message : String(e) });
        return false;
      }
    },

    serialize() {
      return serializeDocument({ ...get().doc, modifiedAt: new Date().toISOString() });
    },

    select: (selection) => set({ selection }),
    setHover: (hover) => set({ hover }),

    setTool(tool) {
      const s = get();
      if (tool === 'brick') return s.armBrick(s.brush?.type ?? BLOCK_CATALOG[0].type);
      if (s.tool !== 'brick') return set({ tool });
      // Leaving the brick tool: the last brick placed becomes the selection.
      pointer = null;
      const placed = s.lastPlacedId !== null && findRegion(s.doc, s.lastPlacedId) !== undefined;
      set({
        tool,
        ghost: null,
        chain: null,
        lastPlacedId: null,
        selection: placed ? { kind: 'region', id: s.lastPlacedId! } : s.selection,
      });
    },

    setActiveRegion: (activeRegionId) => set({ activeRegionId }),
    setError: (error) => set({ error }),
    setView: (preset) => set((s) => ({ viewPreset: { preset, nonce: s.viewPreset.nonce + 1 } })),
    setLayout: (layout) => set({ layout }),
    setSnaps: (p) => set((s) => ({ snaps: { ...s.snaps, ...p } })),
    setShowDimensions: (showDimensions) => set({ showDimensions }),
    setCalibrating: (calibrating) => set({ calibrating }),

    armBrick(type, from) {
      const def = getBlockDef(type);
      if (!def) {
        set({ error: `Unknown brick type "${type}"` });
        return;
      }
      const brush = from?.block.type === type ? brushOf(def, from) : brushes.get(type) ?? defaultBrush(def);
      brushes.set(type, brush);
      // A new brush starts a new row: the ghost follows the pointer again. Nothing is hovered while
      // placing, so a highlight from select mode (the brick whose + was clicked) must not stay behind.
      set({ tool: 'brick', selection: null, hover: null, brush, ...ghostAt({ ...get(), brush, chain: null }, pointer) });
    },

    setBrush(patch) {
      const s = get();
      if (!s.brush) return;
      const type = patch.type ?? s.brush.type;
      const def = getBlockDef(type);
      if (!def) {
        set({ error: `Unknown brick type "${type}"` });
        return;
      }
      const retyped = type !== s.brush.type;
      const base = retyped ? brushes.get(type) ?? defaultBrush(def) : s.brush;
      // Keys without a value, or with a number that is not finite, leave the brush as it is.
      const usable = (v: unknown) => v !== undefined && (typeof v !== 'number' || Number.isFinite(v));
      const given = Object.fromEntries(Object.entries(patch).filter(([, v]) => usable(v))) as Partial<Brush>;
      const brush: Brush = { ...base, ...given, type, params: cleanParams(def, { ...base.params, ...given.params }) };
      brushes.set(type, brush);
      set({ brush, ...ghostAt({ ...s, brush, chain: retyped ? null : s.chain }, pointer) });
    },

    pointerAt(p) {
      const s = get();
      if (s.tool !== 'brick' || !s.brush) return;
      pointer = p;
      show(ghostAt(s, p));
    },

    clearGhost() {
      pointer = null;
      show({ ghost: null, chain: null });
    },

    commitGhost() {
      const s = get();
      const { ghost, brush } = s;
      if (!ghost || !brush || ghost.status === 'blocked' || ghost.rects.length === 0) return false;
      const facade = activeFacade(s);
      const blocks = ghost.rects.map((r) =>
        createBlockRegion(
          facade.id,
          brush.type,
          { x: r.x, z: r.z, width: r.width, height: brush.height === null ? null : r.height },
          { depth: ghost.depth, standoff: ghost.standoff, material: brush.material, frontMaterial: brush.frontMaterial, params: brush.params },
        ),
      );
      const name = getBlockDef(brush.type)?.name ?? brush.type;
      const label = ghost.mode === 'fill' ? `Fill ${blocks.length} x ${name}` : `Place ${name}`;
      if (!s.apply(addBlocks(facade.id, blocks), label)) return false;

      const placed = get();
      const last = blocks[blocks.length - 1];
      // The chain is tied to where the pointer is now; without one (keyboard), to where it already was.
      const at = pointer ?? s.chain;
      let chain: Chain | null = null;
      if (ghost.mode === 'single' && at) {
        const after = activeFacade(placed);
        const boxes = getObstacles(getModel(placed.doc, after.id));
        const dir = s.chain?.dir ?? (chainSlot(brush, last, 'right', boxes, after).slot ? 'right' : 'left');
        chain = { lastId: last.id, dir, sx: at.sx, sy: at.sy, source: at.source };
      }
      set({ lastPlacedId: last.id, ...ghostAt({ ...placed, chain }, pointer) });
      return true;
    },

    addNeighbour(regionId, side, arm) {
      const s = get();
      const found = findRegion(s.doc, regionId);
      if (!found || found.region.source !== 'block') {
        set({ error: 'Not a brick' });
        return false;
      }
      const { facade, region } = found;
      const of = blockRect(region, facade.height);
      const boxes = getObstacles(getModel(s.doc, facade.id));
      const standoff = slotStandoff(slotRect(of, side, of), region.extrude.standoff, boxes);
      const slot = neighbourSlot(of, side, { width: of.width, height: of.height }, yOf(standoff, region.extrude.thickness), boxes, facade);
      if (!slot) {
        set({ error: 'No room on that side' });
        return false;
      }
      // Only the position is passed, so a ceiling-high brick stays ceiling-high.
      const clone = cloneBlockRegion(region, { x: slot.x, z: slot.z });
      clone.extrude.standoff = standoff;
      if (!s.apply(addBlocks(facade.id, [clone]), 'Add neighbour')) return false;
      if (!arm || !getBlockDef(clone.block.type)) {
        set({ selection: { kind: 'region', id: clone.id } });
        return true;
      }
      // Armed: the next ghost is the following slot until the pointer moves away from the handle.
      pointer = null;
      get().armBrick(clone.block.type, clone);
      const chain: Chain = { lastId: clone.id, dir: side, sx: arm.sx, sy: arm.sy, source: arm.source };
      set({ lastPlacedId: clone.id, ...ghostAt({ ...get(), chain }, null) });
      return true;
    },

    nudgeSelection(dx, dz, fine) {
      const s = get();
      const found = s.selection?.kind === 'region' ? findRegion(s.doc, s.selection.id) : undefined;
      if (!found || found.region.source !== 'block') return false;
      const { facade, region } = found;
      const step = fine ? 1 : MODULE;
      const rect = blockRect(region, facade.height);
      const boxes = collectObstacles(getModel(s.doc, facade.id), new Set([region.id]));
      const y = yOf(region.extrude.standoff, region.extrude.thickness);
      const moved = nudgeRect(rect, dx * step, dz * step, y, boxes, facade);
      if (moved === rect) return false;
      return s.apply(setBlock(region.id, { x: moved.x, z: moved.z }), 'Nudge brick');
    },
  };
});

/** Drops a selection that no longer exists in the given document. */
function validSelection(doc: KadDocument, sel: Selection): Selection {
  if (!sel) return null;
  const facades = doc.project.spaces.flatMap((s) => s.facades);
  if (sel.kind === 'facade') return facades.some((f) => f.id === sel.id) ? sel : null;
  const regions = facades.flatMap((f) => f.regions);
  if (sel.kind === 'region') return regions.some((r) => r.id === sel.id) ? sel : null;
  const region = regions.find((r) => r.id === sel.regionId);
  if (!region) return null;
  if (sel.kind === 'point') return region.source === 'sketch' && region.sketch.points.some((p) => p.id === sel.id) ? sel : null;
  if (sel.kind === 'segment') return region.source === 'sketch' && region.sketch.segments.some((p) => p.id === sel.id) ? sel : null;
  return sel;
}

// Autosave (best effort; the explicit Save button writes a .kad.json file)
let saveTimer: ReturnType<typeof setTimeout> | undefined;
useStore.subscribe((s, prev) => {
  if (s.doc === prev.doc) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(AUTOSAVE_KEY, serializeDocument(s.doc));
    } catch {
      /* storage unavailable or full */
    }
  }, 400);
});
