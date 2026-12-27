/**
 * Brick placement: where a ghost lands for a cursor position, and the edits that keep a
 * placed brick legal (neighbour slot, resize, nudge). Pure functions over façade-local
 * boxes, so the 2D editor, the 3D viewer and the store share one set of rules.
 */
import { EPS, len3, round6, type Vec2, type Vec3 } from '../geometry/vec';
import type { Id, Mm } from '../model/types';
import type { FacadeModel } from '../parametric/regenerate';
import { blockBoxes, boxesCollide } from './geometry';
import type { BlockDef, Box, Edge, Rect, Side, YRange } from './types';

/** Grid step of the last snapping tier. */
export const MODULE = 50;
/** A non-brick solid whose front is at most this far off the wall is a skin that bricks mount onto. */
export const SEAT_MAX = 60;
/** Heights brick edges snap to: floor, plinth, worktop underside and top, wall-unit underside and top. */
export const DATUMS: readonly Mm[] = [0, 100, 820, 860, 1460, 2180];

export type SnapKind = 'anchor' | 'support' | 'datum' | 'contact' | 'facadeEdge' | 'align' | 'grid' | 'free';

export interface Guide {
  axis: 'x' | 'z';
  at: Mm;
  kind: SnapKind;
}

export interface PlacementInput {
  def: BlockDef;
  width: Mm;
  /** null → up to the ceiling. */
  height: Mm | null;
  depth: Mm;
  /** Façade-local cursor; `y` is façade z. The ghost is centred on it. */
  cursor: Vec2;
  facade: { width: Mm; height: Mm };
  /** Obstacles, without the brick being moved. */
  boxes: readonly Box[];
  pxPerMm: number;
  /** Alt: no snapping, 1 mm steps. */
  free: boolean;
  /** Allow shrinking into a gap narrower than the ghost. */
  allowFit: boolean;
}

export interface Placement {
  status: 'ok' | 'fit' | 'blocked';
  reason?: string;
  rect: Rect;
  standoff: Mm;
  snapX: SnapKind;
  snapZ: SnapKind;
  guides: Guide[];
  /** Free run left and right of the rect on its row. */
  clearance: { left: Mm; right: Mm };
}

type Interval = { a: Mm; b: Mm };
/** A snap candidate: `v` is the resulting min coordinate of the rect, `at` the line it snapped to. */
interface Cand {
  v: Mm;
  at: Mm | null;
  kind: SnapKind;
}

const CONTACT_PX = 16;
const ALIGN_PX = 10;
const MIN_RADIUS = 5;
/** Caps in mm on the pixel radii, so the 50 mm grid stays reachable when zoomed out. */
export const SNAP_STRONG_MAX = 75;
export const SNAP_WEAK_MAX = 40;
/** Shared range (mm) two bricks need on the other axis to count as neighbours. */
const MIN_OVERLAP = 1;
const LOCK_MIN = 300;
const NO_SPACE = 'No free space on this row';

const overlap = (a0: Mm, a1: Mm, b0: Mm, b1: Mm): Mm => Math.min(a1, b1) - Math.max(a0, b0);
const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);
/** Nearest multiple of `step`; a tie goes to the smaller one. */
const toStep = (v: Mm, step: Mm): Mm => round6(Math.ceil(v / step - 0.5) * step);
const yRange = (standoff: Mm, depth: Mm): YRange => ({ y0: -(standoff + depth), y1: -standoff });
const band = (r: Rect, y: YRange) => ({ z0: r.z, z1: r.z + r.height, ...y });

function collides(r: Rect, y: YRange, boxes: readonly Box[]): boolean {
  const ghost: Box = { id: '', kind: 'block', x0: r.x, x1: r.x + r.width, z0: r.z, z1: r.z + r.height, ...y, seat: false };
  return boxes.some((b) => boxesCollide(ghost, b));
}

/** Snap radius in mm: `px` on screen, never below 5 mm nor above `cap` or 45 % of the ghost on that axis. */
function radius(px: number, pxPerMm: number, size: Mm, cap: Mm): Mm {
  const max = Math.max(MIN_RADIUS, Math.min(0.45 * size, cap));
  return pxPerMm > 0 ? clamp(px / pxPerMm, MIN_RADIUS, max) : max;
}

/** Nearest candidate within `r` of `raw`; a tie goes to the smaller coordinate. */
function nearest<T extends { v: Mm }>(raw: Mm, cands: readonly T[], r: Mm): T | null {
  let best: T | null = null;
  let bestD = Infinity;
  for (const c of cands) {
    const d = Math.abs(c.v - raw);
    if (d > r + EPS) continue;
    if (!best || d < bestD - EPS || (d <= bestD + EPS && c.v < best.v - EPS)) {
      best = c;
      bestD = d;
    }
  }
  return best;
}

/**
 * Everything a brick can hit or sit on: every brick of the façade (hidden ones included)
 * plus one box per derived solid of the other regions. `exclude` lists region ids to leave out.
 */
export function collectObstacles(model: FacadeModel, exclude?: ReadonlySet<Id>): Box[] {
  const { facade } = model;
  // Bricks are read from the document, so their part solids must not be counted twice.
  const blockIds = new Set(facade.regions.filter((r) => r.source === 'block').map((r) => r.id));
  const out = blockBoxes(facade, exclude);
  for (const s of model.solids) {
    if (blockIds.has(s.regionId) || exclude?.has(s.regionId)) continue;
    const y0 = round6(s.bbox.min.y - facade.origin.y);
    out.push({
      id: s.id,
      kind: 'solid',
      x0: round6(s.bbox.min.x - facade.origin.x),
      x1: round6(s.bbox.max.x - facade.origin.x),
      z0: round6(s.bbox.min.z - facade.origin.z),
      z1: round6(s.bbox.max.z - facade.origin.z),
      y0,
      y1: round6(s.bbox.max.y - facade.origin.y),
      seat: -y0 <= SEAT_MAX + EPS,
    });
  }
  return out;
}

/** Maximal x intervals of [0, facadeWidth] that no box crossing the band occupies, left to right. */
export function freeIntervalsX(band: { z0: Mm; z1: Mm } & YRange, boxes: readonly Box[], facadeWidth: Mm): Interval[] {
  const taken = boxes
    .filter((b) => overlap(band.z0, band.z1, b.z0, b.z1) > EPS && overlap(band.y0, band.y1, b.y0, b.y1) > EPS)
    .map((b) => ({ a: Math.max(0, b.x0), b: Math.min(facadeWidth, b.x1) }))
    .filter((s) => s.b > s.a)
    .sort((p, q) => p.a - q.a || p.b - q.b);
  const out: Interval[] = [];
  let x = 0;
  for (const s of taken) {
    if (s.a - x > EPS) out.push({ a: round6(x), b: round6(s.a) });
    x = Math.max(x, s.b);
  }
  if (facadeWidth - x > EPS) out.push({ a: round6(x), b: round6(facadeWidth) });
  return out;
}

/**
 * Standoff that mounts the rect in front of the wall skins behind it: the largest front of
 * the seat solids it overlaps and of the seat bricks the cursor is over. A null cursor
 * (it no longer points at the rect) judges seat bricks by overlap too.
 */
export function seatStandoff(rect: Rect, cursorX: Mm | null, boxes: readonly Box[]): Mm {
  let standoff = 0;
  for (const b of boxes) {
    if (!b.seat || overlap(rect.z, rect.z + rect.height, b.z0, b.z1) <= EPS) continue;
    // A skin brick is a seat only under the cursor; next to it, it is a neighbour to butt against.
    const behind =
      b.kind === 'solid' || cursorX === null
        ? overlap(rect.x, rect.x + rect.width, b.x0, b.x1) > EPS
        : cursorX >= b.x0 - EPS && cursorX <= b.x1 + EPS;
    if (behind) standoff = Math.max(standoff, -b.y0);
  }
  return round6(standoff);
}

/** Step 2: the height the brick type wants to stand at, or null for free-floating types. */
function anchorTarget(def: BlockDef, cx: Mm, cz: Mm, blocks: readonly Box[]): Cand | null {
  if (def.anchor === 'free') return null;
  if (def.anchor === 'floor') return { v: 0, at: 0, kind: 'anchor' };
  if (def.anchor === 'datum') return { v: def.defaultZ, at: def.defaultZ, kind: 'anchor' };
  // Support: the top nearest to the cursor among the bricks under it, else the catalog height.
  const tops = blocks.filter((b) => cx >= b.x0 - EPS && cx <= b.x1 + EPS).map((b) => ({ v: b.z1 }));
  const z = nearest(cz, tops, Infinity)?.v ?? def.defaultZ;
  return { v: z, at: z, kind: 'support' };
}

/** Step 3: bottom z of an unlocked ghost. `x0..x1` is its raw x range. */
function snapZTiers(rawZ: Mm, h: Mm, x0: Mm, x1: Mm, blocks: readonly Box[], H: Mm, pxPerMm: number): Cand {
  const support: Cand[] = [
    { v: 0, at: 0, kind: 'support' },
    { v: H - h, at: H, kind: 'support' },
  ];
  const level: Cand[] = [];
  for (const d of DATUMS) level.push({ v: d, at: d, kind: 'datum' }, { v: d - h, at: d, kind: 'datum' });
  for (const b of blocks) {
    if (overlap(x0, x1, b.x0, b.x1) > MIN_OVERLAP) {
      support.push({ v: b.z1, at: b.z1, kind: 'support' }, { v: b.z0 - h, at: b.z0, kind: 'support' });
    }
    for (const e of [b.z0, b.z1]) level.push({ v: e, at: e, kind: 'align' }, { v: e - h, at: e, kind: 'align' });
  }
  return (
    nearest(rawZ, support, radius(CONTACT_PX, pxPerMm, h, SNAP_STRONG_MAX)) ??
    nearest(rawZ, level, radius(ALIGN_PX, pxPerMm, h, SNAP_WEAK_MAX)) ?? { v: toStep(rawZ, MODULE), at: null, kind: 'grid' }
  );
}

/** Step 4: left x of the ghost once its z range is known. */
function snapXTiers(rawX: Mm, w: Mm, z: Mm, h: Mm, blocks: readonly Box[], W: Mm, pxPerMm: number): Cand {
  const contact: Cand[] = [];
  const align: Cand[] = [];
  for (const b of blocks) {
    if (overlap(z, z + h, b.z0, b.z1) > MIN_OVERLAP) {
      contact.push({ v: b.x1, at: b.x1, kind: 'contact' }, { v: b.x0 - w, at: b.x0, kind: 'contact' });
    } else {
      align.push({ v: b.x0, at: b.x0, kind: 'align' }, { v: b.x1 - w, at: b.x1, kind: 'align' });
    }
  }
  const edges: Cand[] = [
    { v: 0, at: 0, kind: 'facadeEdge' },
    { v: W - w, at: W, kind: 'facadeEdge' },
  ];
  const r = radius(CONTACT_PX, pxPerMm, w, SNAP_STRONG_MAX);
  return (
    nearest(rawX, contact, r) ??
    nearest(rawX, edges, r) ??
    nearest(rawX, align, radius(ALIGN_PX, pxPerMm, w, SNAP_WEAK_MAX)) ?? { v: toStep(rawX, MODULE), at: null, kind: 'grid' }
  );
}

/** Step 9: where a colliding ghost goes on its row. `free` is sorted left to right. */
function slide(
  x: Mm,
  w: Mm,
  cursorX: Mm,
  free: readonly Interval[],
  minWidth: Mm,
  allowFit: boolean,
): { x: Mm; width: Mm; status: 'ok' | 'fit' } | null {
  const fits = (s: Interval): boolean => s.b - s.a >= w - EPS;
  const here = free.find((s) => cursorX >= s.a - EPS && cursorX <= s.b + EPS);
  if (here && fits(here)) return { x: clamp(x, here.a, here.b - w), width: w, status: 'ok' };
  if (here && allowFit && here.b - here.a >= minWidth - EPS) return { x: here.a, width: here.b - here.a, status: 'fit' };
  let best: Interval | null = null;
  let bestD = Infinity;
  for (const s of free) {
    if (!fits(s)) continue;
    const d = cursorX < s.a ? s.a - cursorX : cursorX - s.b;
    // `<=`: of two equally near intervals the right one wins.
    if (d <= bestD + EPS) {
      best = s;
      bestD = d;
    }
  }
  return best && { x: cursorX < best.a ? best.a : best.b - w, width: w, status: 'ok' };
}

/**
 * Resolves the ghost for a cursor position. Total: any input yields a finite rect, and an
 * 'ok' or 'fit' rect lies inside the façade and collides with nothing at the returned standoff.
 *
 * Order: anchor lock (or z tiers) → x tiers → clamp into the façade → seat on wall skins
 * (a skin brick itself only on the skins of other regions) → collision → slide or shrink
 * along the row.
 */
export function resolvePlacement(i: PlacementInput): Placement {
  const { def, cursor, boxes, depth } = i;
  const { width: W, height: H } = i.facade;
  const w = i.width;
  const numbers = [w, depth, cursor.x, cursor.y, W, H, i.height ?? 0];
  if (!numbers.every(Number.isFinite) || !(w > 0) || !(depth > 0) || (i.height !== null && !(i.height > 0))) {
    return {
      status: 'blocked',
      reason: 'Invalid size',
      rect: { x: 0, z: 0, width: 0, height: 0 },
      standoff: 0,
      snapX: 'free',
      snapZ: 'free',
      guides: [],
      clearance: { left: 0, right: 0 },
    };
  }

  const blocks = boxes.filter((b) => b.kind === 'block');
  // "Under the cursor" for a cursor beside the wall means under its nearest point on the wall,
  // so the ghost does not change seat or row end when the pointer crosses the façade edge.
  const cx = clamp(cursor.x, 0, Math.max(0, W));
  const target = anchorTarget(def, cx, cursor.y, blocks);
  const rawX = cursor.x - w / 2;

  // Steps 1-3 and 5: height and bottom.
  let h: Mm;
  let zc: Cand;
  if (i.height === null) {
    const zT = target?.v ?? def.defaultZ;
    h = H - zT;
    zc = i.free ? { v: zT, at: null, kind: 'free' } : target ?? { v: zT, at: zT, kind: 'anchor' };
  } else {
    h = i.height;
    const rawZ = cursor.y - h / 2;
    if (i.free) zc = { v: toStep(rawZ, 1), at: null, kind: 'free' };
    else if (target && Math.abs(rawZ - target.v) <= Math.max(h, LOCK_MIN) + EPS) zc = target;
    else zc = snapZTiers(rawZ, h, rawX, rawX + w, blocks, H, i.pxPerMm);
  }
  // Steps 4 and 5: left edge.
  const xc: Cand = i.free
    ? { v: toStep(rawX, 1), at: null, kind: 'free' }
    : snapXTiers(rawX, w, zc.v, h, blocks, W, i.pxPerMm);

  // Step 6: clamp into the façade.
  const tooBig = !(h > 0) ? 'No room above' : w > W + EPS ? 'Wider than the wall' : h > H + EPS ? 'Taller than the wall' : null;
  const x = clamp(xc.v, 0, Math.max(0, W - w));
  const z = clamp(zc.v, 0, Math.max(0, H - h));
  let snapX = xc.kind;
  let xGuides: Mm[] = xc.at === null ? [] : [xc.at];
  if (Math.abs(x - xc.v) > EPS) {
    snapX = 'facadeEdge';
    xGuides = [x <= EPS ? 0 : W];
  }
  let snapZ = zc.kind;
  let zGuide = zc.at;
  if (Math.abs(z - zc.v) > EPS) {
    snapZ = 'facadeEdge';
    zGuide = z <= EPS ? 0 : H;
  }

  let rect: Rect = { x: round6(x), z: round6(z), width: round6(w), height: round6(Math.max(h, 0)) };
  let standoff = 0;
  let clearance = { left: 0, right: 0 };
  const result = (status: Placement['status'], reason?: string): Placement => {
    const guides: Guide[] = xGuides.map((at) => ({ axis: 'x', at, kind: snapX }));
    if (zGuide !== null) guides.push({ axis: 'z', at: zGuide, kind: snapZ });
    return { status, ...(reason ? { reason } : {}), rect, standoff, snapX, snapZ, guides, clearance };
  };
  if (tooBig) return result('blocked', tooBig);

  // Steps 7-9: seat, collision, then slide or shrink along the row.
  // A skin is never stacked on a skin brick: to a skin ghost those are obstacles like any
  // other brick, so only the skins of other regions (lambri) can seat it.
  const seats = def.skin ? boxes.filter((b) => b.kind !== 'block') : boxes;
  const freeAt = (): Interval[] => freeIntervalsX(band(rect, yRange(standoff, depth)), boxes, W);
  standoff = seatStandoff(rect, cx, seats);
  let status: 'ok' | 'fit' = 'ok';
  const moved = collides(rect, yRange(standoff, depth), boxes);
  if (moved) {
    const slot = slide(rect.x, w, cx, freeAt(), def.width.min, i.allowFit);
    if (!slot) return result('blocked', NO_SPACE);
    rect = { ...rect, x: round6(slot.x), width: round6(slot.width) };
    status = slot.status;
    // Step 10: the new position may sit on a different skin, and off the cursor.
    const under = cx >= rect.x - EPS && cx <= rect.x + rect.width + EPS;
    standoff = seatStandoff(rect, under ? cx : null, seats);
    if (collides(rect, yRange(standoff, depth), boxes)) return result('blocked', NO_SPACE);
  }

  const x1 = rect.x + rect.width;
  const home = freeAt().find((s) => rect.x >= s.a - EPS && x1 <= s.b + EPS);
  if (home) clearance = { left: Math.max(0, round6(rect.x - home.a)), right: Math.max(0, round6(home.b - x1)) };
  if (moved) {
    // A ghost pushed out of a collision rests against what it hit; guides mark the ends it touches.
    snapX = 'contact';
    xGuides = home ? [home.a, home.b].filter((e) => Math.abs(e - rect.x) <= EPS || Math.abs(e - x1) <= EPS) : [];
  }
  return result(status);
}

/** The rect next to (or on top of) `of`. Bottoms align for 'left' / 'right', left edges for 'up'. */
export function slotRect(of: Rect, side: Side, size: { width: Mm; height: Mm }): Rect {
  return {
    x: round6(side === 'right' ? of.x + of.width : side === 'left' ? of.x - size.width : of.x),
    z: round6(side === 'up' ? of.z + of.height : of.z),
    width: size.width,
    height: size.height,
  };
}

/**
 * Standoff for a neighbour slot: flush with the brick it continues (`own`), or further out
 * where a wall skin is behind the slot. Skin bricks are neighbours there, not seats.
 */
export function slotStandoff(slot: Rect, own: Mm, boxes: readonly Box[]): Mm {
  return Math.max(own, seatStandoff(slot, null, boxes.filter((b) => b.kind === 'solid')));
}

/** `slotRect` at the depth range `y`; null when it leaves the façade or collides. */
export function neighbourSlot(
  of: Rect,
  side: Side,
  size: { width: Mm; height: Mm },
  y: YRange,
  boxes: readonly Box[],
  facade: { width: Mm; height: Mm },
): Rect | null {
  const slot = slotRect(of, side, size);
  const inside =
    size.width > 0 &&
    size.height > 0 &&
    slot.x >= -EPS &&
    slot.x + slot.width <= facade.width + EPS &&
    slot.z >= -EPS &&
    slot.z + slot.height <= facade.height + EPS;
  return inside && !collides(slot, y, boxes) ? slot : null;
}

/**
 * Drags one edge of a brick to the raw coordinate (x for left / right, z for top / bottom).
 * The edge snaps (contact, façade edge, align / datum, 50 mm grid; 1 mm when `free`), then
 * stays inside the catalog size range and stops at the façade and at the first obstacle ahead.
 * `ctx.boxes` must not contain the brick itself. Returns `rect` itself when nothing changes.
 */
export function resizeRect(
  rect: Rect,
  edge: Edge,
  raw: Mm,
  ctx: { def?: BlockDef; y: YRange; boxes: readonly Box[]; facade: { width: Mm; height: Mm }; pxPerMm: number; free: boolean },
): Rect {
  if (!Number.isFinite(raw)) return rect;
  const horizontal = edge === 'left' || edge === 'right';
  /** The moving edge is the upper bound of its axis. */
  const upper = edge === 'right' || edge === 'top';
  const lo0 = horizontal ? rect.x : rect.z;
  const hi0 = lo0 + (horizontal ? rect.width : rect.height);
  const current = upper ? hi0 : lo0;
  const fixed = upper ? lo0 : hi0;
  const limit = upper ? (horizontal ? ctx.facade.width : ctx.facade.height) : 0;
  const range = horizontal ? ctx.def?.width : ctx.def?.height;
  const along = (b: Box): [Mm, Mm] => (horizontal ? [b.x0, b.x1] : [b.z0, b.z1]);
  const across = (b: Box): Mm =>
    horizontal ? overlap(rect.z, rect.z + rect.height, b.z0, b.z1) : overlap(rect.x, rect.x + rect.width, b.x0, b.x1);

  let v: Mm;
  if (ctx.free) {
    v = toStep(raw, 1);
  } else {
    const contact: Array<{ v: Mm }> = [];
    const align: Array<{ v: Mm }> = horizontal ? [] : DATUMS.map((d) => ({ v: d }));
    for (const b of ctx.boxes) {
      if (b.kind !== 'block') continue;
      const [b0, b1] = along(b);
      const neighbour = across(b) > MIN_OVERLAP;
      if (neighbour) contact.push({ v: upper ? b0 : b1 });
      if (!horizontal) align.push({ v: b0 }, { v: b1 });
      else if (!neighbour) align.push({ v: upper ? b1 : b0 });
    }
    const r = radius(CONTACT_PX, ctx.pxPerMm, hi0 - lo0, SNAP_STRONG_MAX);
    v = (
      nearest(raw, contact, r) ??
      nearest(raw, [{ v: limit }], r) ??
      nearest(raw, align, radius(ALIGN_PX, ctx.pxPerMm, hi0 - lo0, SNAP_WEAK_MAX)) ?? { v: toStep(raw, MODULE) }
    ).v;
  }

  // First obstacle ahead of the edge; boxes behind it (or wrongly inside the rect) do not count.
  let stop = limit;
  for (const b of ctx.boxes) {
    if (across(b) <= EPS || overlap(ctx.y.y0, ctx.y.y1, b.y0, b.y1) <= EPS) continue;
    const [b0, b1] = along(b);
    if (upper && b0 >= current - EPS) stop = Math.min(stop, b0);
    if (!upper && b1 <= current + EPS) stop = Math.max(stop, b1);
  }
  const min = range?.min ?? 1;
  const max = range?.max ?? Infinity;
  const lo = upper ? fixed + min : Math.max(stop, fixed - max);
  const hi = upper ? Math.min(stop, fixed + max) : fixed - min;
  if (lo > hi + EPS) return rect;
  // An edge already past its range (ceiling-high panel on a tall wall) stays until dragged back into it.
  const beyond = (e: Mm): number => (e > hi + EPS ? 1 : e < lo - EPS ? -1 : 0);
  if (beyond(current) !== 0 && beyond(v) === beyond(current)) return rect;
  v = round6(clamp(v, lo, hi));
  if (Math.abs(v - current) <= EPS) return rect;
  const size = round6(upper ? v - fixed : fixed - v);
  if (horizontal) return upper ? { ...rect, width: size } : { ...rect, x: v, width: size };
  return upper ? { ...rect, height: size } : { ...rect, z: v, height: size };
}

/** How far the rect can travel by `d` along one axis before the façade edge or the first box ahead. */
function travel(rect: Rect, d: Mm, horizontal: boolean, y: YRange, boxes: readonly Box[], limit: Mm): Mm {
  if (!Number.isFinite(d) || d === 0) return 0;
  const lo = horizontal ? rect.x : rect.z;
  const hi = lo + (horizontal ? rect.width : rect.height);
  let room = d > 0 ? limit - hi : lo;
  for (const b of boxes) {
    const across = horizontal
      ? overlap(rect.z, rect.z + rect.height, b.z0, b.z1)
      : overlap(rect.x, rect.x + rect.width, b.x0, b.x1);
    if (across <= EPS || overlap(y.y0, y.y1, b.y0, b.y1) <= EPS) continue;
    const [b0, b1] = horizontal ? [b.x0, b.x1] : [b.z0, b.z1];
    if (d > 0 && b0 >= hi - EPS) room = Math.min(room, b0 - hi);
    if (d < 0 && b1 <= lo + EPS) room = Math.min(room, lo - b1);
  }
  // A rect left outside by a wall resize comes back flush with the edge in one step.
  const out = d > 0 ? -lo : hi - limit;
  return Math.sign(d) * clamp(room, 0, Math.max(Math.abs(d), out));
}

/**
 * Moves the rect by (dx, dz), x first, stopping flush at the façade edge or at the first
 * box in the way. Returns `rect` itself when it cannot move.
 */
export function nudgeRect(rect: Rect, dx: Mm, dz: Mm, y: YRange, boxes: readonly Box[], facade: { width: Mm; height: Mm }): Rect {
  const tx = travel(rect, dx, true, y, boxes, facade.width);
  const shifted = tx === 0 ? rect : { ...rect, x: round6(rect.x + tx) };
  const tz = travel(shifted, dz, false, y, boxes, facade.height);
  return tz === 0 ? shifted : { ...shifted, z: round6(shifted.z + tz) };
}

/**
 * Façade-local (x, z) where a world-space ray meets the wall surface plane y = facadeOrigin.y.
 * Null when the ray is parallel to the wall or the wall is behind its origin.
 */
export function intersectFacadePlane(origin: Vec3, dir: Vec3, facadeOrigin: Vec3): Vec2 | null {
  if (Math.abs(dir.y) <= EPS * len3(dir)) return null;
  const t = (facadeOrigin.y - origin.y) / dir.y;
  if (!(t >= 0)) return null;
  return { x: round6(origin.x + t * dir.x - facadeOrigin.x), y: round6(origin.z + t * dir.z - facadeOrigin.z) };
}
