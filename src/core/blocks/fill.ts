/**
 * Fill: turning one placement into a run of bricks along its free row (Shift).
 */
import { EPS, round6 } from '../geometry/vec';
import type { Mm } from '../model/types';
import { freeIntervalsX, type Placement, type PlacementInput } from './placement';
import type { Box, FillPolicy, Rect } from './types';

/**
 * Divides [a, b] into pieces, listed left to right.
 * - repeat: as many pieces of `width` as fit, starting at the `from` end; the rest is `leftover`.
 * - equal: the fewest equal pieces no wider than `width`, or fewer and wider ones where those would be
 *   narrower than `minWidth`; no leftover.
 * - span: one piece from the `from` end, at most `maxWidth` wide.
 * Pieces that would fall outside [minWidth, maxWidth] are not produced.
 */
export function computeFill(a: {
  a: Mm;
  b: Mm;
  width: Mm;
  minWidth: Mm;
  maxWidth: Mm;
  policy: FillPolicy;
  from: 'left' | 'right';
}): { spans: Array<{ x: Mm; width: Mm }>; leftover: Mm } {
  const L = a.b - a.a;
  const none = { spans: [], leftover: L > 0 ? round6(L) : 0 };
  // The 1 mm floors bound the piece count for any input.
  if (!(L > EPS) || !(a.maxWidth >= 1)) return none;

  if (a.policy === 'span') {
    const width = Math.min(L, a.maxWidth);
    if (!(width >= a.minWidth - EPS)) return none;
    const x = a.from === 'left' ? a.a : a.b - width;
    return { spans: [{ x: round6(x), width: round6(width) }], leftover: round6(L - width) };
  }

  const w = a.width;
  if (!(w >= 1)) return none;

  if (a.policy === 'equal') {
    let n = Math.max(1, Math.ceil(L / w - 1e-9), Math.ceil(L / a.maxWidth - 1e-9));
    if (a.minWidth > 0) n = Math.min(n, Math.floor((L + EPS) / a.minWidth));
    if (!(n >= 1) || L / n > a.maxWidth + EPS) return none;
    // Shared boundaries, so neighbours meet exactly and the last piece ends on b.
    const xs = Array.from({ length: n + 1 }, (_, k) => round6(a.a + (k * L) / n));
    return { spans: xs.slice(0, n).map((x, k) => ({ x, width: round6(xs[k + 1] - x) })), leftover: 0 };
  }

  const n = Math.floor((L + 1e-6) / w);
  const start = a.from === 'left' ? a.a : a.b - n * w;
  return {
    spans: Array.from({ length: n }, (_, k) => ({ x: round6(start + k * w), width: round6(w) })),
    leftover: Math.max(0, round6(L - n * w)),
  };
}

/** The unbroken run of bricks whose tops are at height `z` and which lies under `x`; null when there is none. */
export function supportSpan(boxes: readonly Box[], x: Mm, z: Mm): { a: Mm; b: Mm } | null {
  const tops = boxes
    .filter((b) => b.kind === 'block' && Math.abs(b.z1 - z) <= EPS)
    .sort((p, q) => p.x0 - q.x0 || p.x1 - q.x1);
  let run: { a: Mm; b: Mm } | null = null;
  for (const b of tops) {
    if (run && b.x0 <= run.b + EPS) {
      run.b = Math.max(run.b, b.x1);
    } else {
      if (run && x <= run.b + EPS) break;
      run = { a: b.x0, b: b.x1 };
    }
  }
  return run && x >= run.a - EPS && x <= run.b + EPS ? run : null;
}

/**
 * The run a placement expands to: the free interval around the placed rect, divided by the
 * brick type's fill policy, left to right. Every rect shares the placement's z, height and
 * standoff, so the run is collision-free by construction. A blocked placement yields nothing;
 * any other placement yields at least its own rect.
 */
export function planFill(i: PlacementInput, at: Placement): { rects: Rect[]; leftover: Mm } {
  if (at.status === 'blocked') return { rects: [], leftover: 0 };
  // A gap that only takes a fitted brick, or a row the policy cannot divide: the ghost alone.
  const single = { rects: [at.rect], leftover: 0 };
  const { rect, standoff } = at;
  const band = { z0: rect.z, z1: rect.z + rect.height, y0: -(standoff + i.depth), y1: -standoff };
  const free = freeIntervalsX(band, i.boxes, i.facade.width).find(
    (s) => rect.x >= s.a - EPS && rect.x + rect.width <= s.b + EPS,
  );
  if (!free) return single;

  // As in resolvePlacement, a cursor beside the wall counts as its nearest point on the wall.
  const cx = Math.min(Math.max(i.cursor.x, 0), i.facade.width);
  let { a, b } = free;
  if (i.def.fill === 'span') {
    // A worktop covers the run of units it rests on, not the whole free row.
    const support = supportSpan(i.boxes, cx, rect.z);
    if (support && Math.min(b, support.b) - Math.max(a, support.a) > EPS) {
      a = Math.max(a, support.a);
      b = Math.min(b, support.b);
    }
  }
  const { spans, leftover } = computeFill({
    a,
    b,
    width: i.width,
    minWidth: i.def.width.min,
    maxWidth: i.def.width.max,
    policy: i.def.fill,
    from: cx < (a + b) / 2 ? 'left' : 'right',
  });
  if (spans.length === 0) return single;
  return { rects: spans.map((s) => ({ x: s.x, z: rect.z, width: s.width, height: rect.height })), leftover };
}
