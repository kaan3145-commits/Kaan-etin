import type { Vec2 } from '../geometry/vec';
import type { Dimension, Primitive } from './types';

/** Formats a millimetre value for annotation: integers stay integers, otherwise one decimal. */
export function formatMm(v: number): string {
  const r = Math.round(v * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

export function hDim(a: Vec2, b: Vec2, at: number, layer = 'KAD-DIM'): Dimension {
  return { a, b, direction: 'h', at, value: Math.abs(b.x - a.x), layer };
}

export function vDim(a: Vec2, b: Vec2, at: number, layer = 'KAD-DIM'): Dimension {
  return { a, b, direction: 'v', at, value: Math.abs(b.y - a.y), layer };
}

/**
 * Chain of horizontal dimensions through sorted x stations. A chain with a
 * single link would only repeat the overall dimension, so it is omitted.
 */
export function hChain(xs: number[], fromY: number, at: number, allowSingle = false): Dimension[] {
  if (xs.length < 3 && !allowSingle) return [];
  const out: Dimension[] = [];
  for (let i = 0; i + 1 < xs.length; i++) {
    if (xs[i + 1] - xs[i] > 1e-6) out.push(hDim({ x: xs[i], y: fromY }, { x: xs[i + 1], y: fromY }, at));
  }
  return out;
}

export function vChain(ys: number[], fromX: number, at: number, allowSingle = false): Dimension[] {
  if (ys.length < 3 && !allowSingle) return [];
  const out: Dimension[] = [];
  for (let i = 0; i + 1 < ys.length; i++) {
    if (ys[i + 1] - ys[i] > 1e-6) out.push(vDim({ x: fromX, y: ys[i] }, { x: fromX, y: ys[i + 1] }, at));
  }
  return out;
}

// Paper sizes in mm.
const TEXT_HEIGHT = 2.5;
const TEXT_LIFT = 0.8;
const EXT = 1.5;
const ROW_GAP = 0.7;
/** Advance per character relative to the text height; CAD fonts run wide. */
const CHAR_WIDTH = 0.8;
const MAX_ROWS = 12;

/**
 * Explodes a dimension into CAD primitives: extension lines, dimension line,
 * architectural oblique ticks and a value label. Sizes follow the drawing scale
 * (paper text height 2.5 mm). `lift` is the paper distance from the dimension line up to
 * the text baseline; drawings use `explodeDimensions`, which picks it so no texts overlap.
 */
export function explodeDimension(d: Dimension, scale: number, lift: number = TEXT_LIFT): Primitive[] {
  const textH = TEXT_HEIGHT * scale;
  const tick = 1.5 * scale;
  const gap = 1 * scale;
  const ext = EXT * scale;
  const out: Primitive[] = [];
  const L = d.layer;
  const text = formatMm(d.value);

  if (d.direction === 'h') {
    const y = d.at;
    const x1 = Math.min(d.a.x, d.b.x);
    const x2 = Math.max(d.a.x, d.b.x);
    const pa = d.a.x <= d.b.x ? d.a : d.b;
    const pb = d.a.x <= d.b.x ? d.b : d.a;
    const sign = y >= pa.y ? 1 : -1;
    out.push({ type: 'line', a: { x: x1, y: pa.y + sign * gap }, b: { x: x1, y: y + sign * ext }, layer: L });
    out.push({ type: 'line', a: { x: x2, y: pb.y + sign * gap }, b: { x: x2, y: y + sign * ext }, layer: L });
    out.push({ type: 'line', a: { x: x1, y }, b: { x: x2, y }, layer: L });
    for (const x of [x1, x2]) {
      out.push({ type: 'line', a: { x: x - tick / 2, y: y - tick / 2 }, b: { x: x + tick / 2, y: y + tick / 2 }, layer: L });
    }
    out.push({ type: 'text', at: { x: (x1 + x2) / 2, y: y + lift * scale }, text, height: textH, rotation: 0, align: 'center', layer: L });
  } else {
    const x = d.at;
    const y1 = Math.min(d.a.y, d.b.y);
    const y2 = Math.max(d.a.y, d.b.y);
    const pa = d.a.y <= d.b.y ? d.a : d.b;
    const pb = d.a.y <= d.b.y ? d.b : d.a;
    const sign = x >= pa.x ? 1 : -1;
    out.push({ type: 'line', a: { x: pa.x + sign * gap, y: y1 }, b: { x: x + sign * ext, y: y1 }, layer: L });
    out.push({ type: 'line', a: { x: pb.x + sign * gap, y: y2 }, b: { x: x + sign * ext, y: y2 }, layer: L });
    out.push({ type: 'line', a: { x, y: y1 }, b: { x, y: y2 }, layer: L });
    for (const y of [y1, y2]) {
      out.push({ type: 'line', a: { x: x - tick / 2, y: y - tick / 2 }, b: { x: x + tick / 2, y: y + tick / 2 }, layer: L });
    }
    out.push({ type: 'text', at: { x: x - lift * scale, y: (y1 + y2) / 2 }, text, height: textH, rotation: 90, align: 'center', layer: L });
  }
  return out;
}

/** Text box of a dimension: `u` runs along the measured direction, `v` along the text's up axis. */
interface TextBox {
  direction: 'h' | 'v';
  u0: number;
  u1: number;
  v0: number;
  v1: number;
}

function textBox(d: Dimension, scale: number, lift: number): TextBox {
  const [a, b, line] = d.direction === 'h' ? [d.a.x, d.b.x, d.at] : [d.a.y, d.b.y, -d.at];
  const half = (formatMm(d.value).length * CHAR_WIDTH * TEXT_HEIGHT * scale) / 2;
  const mid = (a + b) / 2;
  return { direction: d.direction, u0: mid - half, u1: mid + half, v0: line + lift * scale, v1: line + (lift + TEXT_HEIGHT) * scale };
}

/**
 * Explodes all dimensions of one drawing. A text wider than its own segment moves to a
 * further row, away from the geometry first, so that no two dimension texts of the same
 * direction overlap. Values, lines and output order are unchanged.
 */
export function explodeDimensions(dims: readonly Dimension[], scale: number): Primitive[] {
  const lifts = new Map<Dimension, number>();
  const taken: TextBox[] = [];
  const isFree = (t: TextBox): boolean =>
    taken.every((o) => o.direction !== t.direction || t.u1 <= o.u0 || t.u0 >= o.u1 || t.v1 <= o.v0 || t.v0 >= o.v1);
  const put = (d: Dimension, lift: number): void => {
    lifts.set(d, lift);
    taken.push(textBox(d, scale, lift));
  };

  // Texts that fit their segment keep the usual place, so they are never pushed by narrow ones.
  for (const d of dims) {
    const t = textBox(d, scale, TEXT_LIFT);
    if (t.u1 - t.u0 <= d.value - EXT * scale && isFree(t)) put(d, TEXT_LIFT);
  }
  const row = TEXT_HEIGHT + ROW_GAP;
  for (const d of dims) {
    if (lifts.has(d)) continue;
    const above = (k: number): number => TEXT_LIFT + k * row;
    const below = (k: number): number => -EXT - k * row;
    const outwardIsUp = d.direction === 'h' ? d.at >= d.a.y : d.at < d.a.x;
    const [out, back] = outwardIsUp ? [above, below] : [below, above];
    const rows = [out(1), out(2), back(1), back(2)];
    for (let k = 3; k <= MAX_ROWS; k++) rows.push(out(k));
    put(d, rows.find((lift) => isFree(textBox(d, scale, lift))) ?? rows[rows.length - 1]);
  }
  return dims.flatMap((d) => explodeDimension(d, scale, lifts.get(d)));
}
