import { describe, expect, it } from 'vitest';
import { createWallPanelingExample } from '../examples/wallPaneling';
import { round6 } from '../geometry/vec';
import { createBlockRegion, createDocument } from '../model/factory';
import { firstFacade } from '../model/query';
import type { BlockRegion, KadDocument } from '../model/types';
import { regenerateFacade } from '../parametric/regenerate';
import { BLOCK_CATALOG, getBlockDef } from './catalog';
import { computeFill, planFill, supportSpan } from './fill';
import { blockBox, boxesCollide, validateBlocks } from './geometry';
import { collectObstacles, resolvePlacement, type PlacementInput } from './placement';
import type { Box, FillPolicy, Rect } from './types';

const FACADE = { width: 4200, height: 2800 };
const def = (type: string) => getBlockDef(type)!;

type BrickOpts = { z?: number; width?: number; height?: number | null; standoff?: number };

function brick(type: string, x: number, o: BrickOpts = {}): Box {
  const d = def(type);
  const height = o.height !== undefined ? o.height : d.toCeiling ? null : d.height.def;
  const region = createBlockRegion('fac', type, { x, z: o.z ?? d.defaultZ, width: o.width ?? d.width.def, height }, o);
  return blockBox(region, FACADE.height);
}
const run = (type: string, x: number, count: number, o: BrickOpts = {}): Box[] =>
  Array.from({ length: count }, (_, k) => brick(type, x + k * (o.width ?? def(type).width.def), o));
const solid = (id: string, x0: number, x1: number, z0: number, z1: number, front: number, seat: boolean): Box => ({
  id,
  kind: 'solid',
  x0,
  x1,
  z0,
  z1,
  y0: -front,
  y1: 0,
  seat,
});

function input(type: string, x: number, z: number, boxes: readonly Box[] = [], over: Partial<PlacementInput> = {}): PlacementInput {
  const d = def(type);
  return {
    def: d,
    width: d.width.def,
    height: d.toCeiling ? null : d.height.def,
    depth: d.depth.def,
    cursor: { x, y: z },
    facade: FACADE,
    boxes,
    pxPerMm: 0.2,
    free: false,
    allowFit: true,
    ...over,
  };
}
/** Placement plus fill, as Shift+move does it. */
function fill(...args: Parameters<typeof input>) {
  const i = input(...args);
  const at = resolvePlacement(i);
  return { at, ...planFill(i, at) };
}
function hits(r: Rect, standoff: number, depth: number, boxes: readonly Box[]): boolean {
  const y = { y0: -(standoff + depth), y1: -standoff };
  const ghost: Box = { id: 'ghost', kind: 'block', x0: r.x, x1: r.x + r.width, z0: r.z, z1: r.z + r.height, ...y, seat: false };
  return boxes.some((b) => boxesCollide(ghost, b));
}

const TALL = brick('tallCabinet', 0);
const END_PANEL = brick('panel', 3600);
const LOWERS = run('lowerCabinet', 600, 5);
const UPPERS = run('upperCabinet', 600, 5);
const REFERENCE: Box[] = [TALL, END_PANEL, ...LOWERS, ...UPPERS];

const cabinets = (a: number, b: number, policy: FillPolicy, from: 'left' | 'right' = 'left', width = 600) =>
  computeFill({ a, b, width, minWidth: 300, maxWidth: 1200, policy, from });

describe('computeFill: acceptance scenarios', () => {
  it('repeats the width from the left', () => {
    expect(cabinets(600, 3600, 'repeat')).toEqual({
      spans: [600, 1200, 1800, 2400, 3000].map((x) => ({ x, width: 600 })),
      leftover: 0,
    });
  });

  it('leaves the rest at the far end', () => {
    const left = cabinets(600, 3750, 'repeat', 'left');
    expect(left.spans.map((s) => s.x)).toEqual([600, 1200, 1800, 2400, 3000]);
    expect(left.leftover).toBe(150);
    const right = cabinets(600, 3750, 'repeat', 'right');
    expect(right.spans.map((s) => s.x)).toEqual([750, 1350, 1950, 2550, 3150]);
    expect(right.spans.every((s) => s.width === 600)).toBe(true);
    expect(right.leftover).toBe(150);
  });

  it('divides into equal pieces', () => {
    expect(cabinets(600, 3750, 'equal')).toEqual({
      spans: [600, 1125, 1650, 2175, 2700, 3225].map((x) => ({ x, width: 525 })),
      leftover: 0,
    });
  });

  it('makes seven pieces of a 4000 mm run whose widths sum to exactly 4000', () => {
    const { spans, leftover } = cabinets(0, 4000, 'equal');
    expect(spans).toHaveLength(7);
    expect(leftover).toBe(0);
    expect(round6(spans.reduce((sum, s) => sum + s.width, 0))).toBe(4000);
    // pieces meet exactly after the rounding every brick box goes through
    spans.forEach((s, k) => expect(round6(s.x + s.width)).toBe(k < 6 ? spans[k + 1].x : 4000));
    for (const s of spans) expect(Math.abs(s.width - 4000 / 7)).toBeLessThan(1e-6);
    expect(spans[0].x).toBe(0);
  });

  it('spans the interval with one piece', () => {
    expect(computeFill({ a: 600, b: 4200, width: 600, minWidth: 300, maxWidth: 4100, policy: 'span', from: 'left' })).toEqual({
      spans: [{ x: 600, width: 3600 }],
      leftover: 0,
    });
  });
});

describe('computeFill: repeat', () => {
  it('places nothing in an interval narrower than the width', () => {
    expect(cabinets(600, 1199, 'repeat')).toEqual({ spans: [], leftover: 599 });
    expect(cabinets(600, 1200, 'repeat')).toEqual({ spans: [{ x: 600, width: 600 }], leftover: 0 });
  });

  it('tolerates float noise on an exact multiple', () => {
    expect(cabinets(0, 1800 - 1e-7, 'repeat').spans).toHaveLength(3);
    expect(cabinets(0, 1800 - 1e-7, 'repeat').leftover).toBe(0);
    expect(cabinets(0.1, 0.1 + 3 * 0.7 * 1000, 'repeat', 'left', 700).spans.map((s) => s.x)).toEqual([0.1, 700.1, 1400.1]);
  });

  it('gives the same pieces from both ends when nothing is left over', () => {
    expect(cabinets(600, 3600, 'repeat', 'right')).toEqual(cabinets(600, 3600, 'repeat', 'left'));
  });
});

describe('computeFill: equal', () => {
  it('does not add a piece on an exact multiple, and adds one just above it', () => {
    expect(cabinets(0, 3000, 'equal').spans).toEqual([0, 600, 1200, 1800, 2400].map((x) => ({ x, width: 600 })));
    const six = cabinets(0, 3001, 'equal').spans;
    expect(six).toHaveLength(6);
    expect(six[1].x).toBe(500.166667);
  });

  it('uses one piece for an interval narrower than the width', () => {
    expect(cabinets(100, 550, 'equal')).toEqual({ spans: [{ x: 100, width: 450 }], leftover: 0 });
  });

  it('uses fewer, wider pieces rather than going below the minimum width', () => {
    // 1250 / 3 = 416.7 is below 500, so two pieces of 625
    expect(computeFill({ a: 0, b: 1250, width: 600, minWidth: 500, maxWidth: 1200, policy: 'equal', from: 'left' }).spans).toEqual([
      { x: 0, width: 625 },
      { x: 625, width: 625 },
    ]);
  });

  it('uses more pieces rather than going above the maximum width', () => {
    const { spans } = computeFill({ a: 0, b: 3000, width: 2000, minWidth: 100, maxWidth: 1200, policy: 'equal', from: 'left' });
    expect(spans.map((s) => s.width)).toEqual([1000, 1000, 1000]);
  });

  it('places nothing when no piece count satisfies the range', () => {
    expect(cabinets(0, 250, 'equal')).toEqual({ spans: [], leftover: 250 });
    const tight = computeFill({ a: 0, b: 1000, width: 650, minWidth: 600, maxWidth: 700, policy: 'equal', from: 'left' });
    expect(tight).toEqual({ spans: [], leftover: 1000 });
  });

  it('does not depend on the side', () => {
    expect(cabinets(600, 3750, 'equal', 'right')).toEqual(cabinets(600, 3750, 'equal', 'left'));
  });
});

describe('computeFill: span', () => {
  const span = (a: number, b: number, from: 'left' | 'right') =>
    computeFill({ a, b, width: 600, minWidth: 300, maxWidth: 4100, policy: 'span', from });

  it('is capped at the maximum width and anchored at the chosen end', () => {
    expect(span(0, 4200, 'left')).toEqual({ spans: [{ x: 0, width: 4100 }], leftover: 100 });
    expect(span(0, 4200, 'right')).toEqual({ spans: [{ x: 100, width: 4100 }], leftover: 100 });
  });

  it('places nothing below the minimum width', () => {
    expect(span(0, 299, 'left')).toEqual({ spans: [], leftover: 299 });
    expect(span(0, 300, 'left')).toEqual({ spans: [{ x: 0, width: 300 }], leftover: 0 });
  });
});

describe('computeFill: degenerate input', () => {
  it('returns no pieces instead of looping or throwing', () => {
    for (const policy of ['repeat', 'equal', 'span'] as const) {
      expect(cabinets(600, 600, policy)).toEqual({ spans: [], leftover: 0 });
      expect(cabinets(600, 100, policy)).toEqual({ spans: [], leftover: 0 });
      expect(computeFill({ a: 0, b: 1000, width: 600, minWidth: 300, maxWidth: 0, policy, from: 'left' }).spans).toEqual([]);
      expect(computeFill({ a: NaN, b: 1000, width: 600, minWidth: 300, maxWidth: 1200, policy, from: 'left' }).spans).toEqual([]);
    }
    for (const width of [0, -600, NaN, 1e-9]) {
      expect(cabinets(0, 3000, 'repeat', 'left', width)).toEqual({ spans: [], leftover: 3000 });
      expect(cabinets(0, 3000, 'equal', 'left', width)).toEqual({ spans: [], leftover: 3000 });
    }
  });
});

describe('computeFill: invariants', () => {
  it('keeps every run inside the interval, ordered, gap-free where it should be, and accounted for', () => {
    for (const policy of ['repeat', 'equal', 'span'] as const) {
      for (const from of ['left', 'right'] as const) {
        for (const width of [300, 450, 600, 900, 1200]) {
          for (let a = 0; a <= 900; a += 333.3) {
            for (let b = a + 150; b <= 4200; b += 271.7) {
              const { spans, leftover } = computeFill({ a, b, width, minWidth: 300, maxWidth: 1200, policy, from });
              const where = `${policy} ${from} w=${width} [${a}, ${b}]`;
              const total = spans.reduce((sum, s) => sum + s.width, 0);
              expect(leftover, where).toBeGreaterThanOrEqual(0);
              expect(Math.abs(total + leftover - (b - a)), where).toBeLessThan(1e-5);
              spans.forEach((s, k) => {
                expect(s.width, where).toBeGreaterThanOrEqual(300 - 1e-6);
                expect(s.width, where).toBeLessThanOrEqual(1200 + 1e-6);
                expect(s.x, where).toBeGreaterThanOrEqual(a - 1e-6);
                expect(s.x + s.width, where).toBeLessThanOrEqual(b + 1e-6);
                // consecutive pieces touch: no overlap, no gap
                if (k > 0) expect(Math.abs(spans[k - 1].x + spans[k - 1].width - s.x), where).toBeLessThan(1e-6);
              });
              if (policy === 'repeat') expect(leftover, where).toBeLessThan(width);
              if (policy === 'repeat' && spans.length) {
                const end = from === 'left' ? spans[0].x - a : b - (spans[spans.length - 1].x + width);
                expect(Math.abs(end), where).toBeLessThan(1e-6);
              }
            }
          }
        }
      }
    }
  });
});

describe('supportSpan', () => {
  it('is the unbroken run of bricks with their top at that height under x', () => {
    expect(supportSpan(REFERENCE, 2000, 820)).toEqual({ a: 600, b: 3600 });
    expect(supportSpan(REFERENCE, 600, 820)).toEqual({ a: 600, b: 3600 });
    expect(supportSpan(REFERENCE, 3600, 820)).toEqual({ a: 600, b: 3600 });
    expect(supportSpan(REFERENCE, 1200, 820)).toEqual({ a: 600, b: 3600 }); // on a joint
    expect(supportSpan(REFERENCE, 300, 2180)).toEqual({ a: 0, b: 3600 }); // tall unit and uppers share a top
  });

  it('is null where nothing ends at that height', () => {
    expect(supportSpan(REFERENCE, 300, 820)).toBeNull();
    expect(supportSpan(REFERENCE, 3900, 820)).toBeNull();
    expect(supportSpan(REFERENCE, 2000, 860)).toBeNull();
    expect(supportSpan([], 2000, 820)).toBeNull();
  });

  it('stops at a gap and does not depend on the order of the boxes', () => {
    const boxes = [...run('lowerCabinet', 2400, 2), brick('lowerCabinet', 1200), brick('lowerCabinet', 600)];
    expect(supportSpan(boxes, 900, 820)).toEqual({ a: 600, b: 1800 });
    expect(supportSpan(boxes, 3000, 820)).toEqual({ a: 2400, b: 3600 });
    expect(supportSpan(boxes, 2100, 820)).toBeNull();
  });

  it('only counts bricks', () => {
    expect(supportSpan([solid('box', 600, 1800, 0, 820, 300, false)], 900, 820)).toBeNull();
  });
});

describe('planFill: acceptance scenarios (reference wall)', () => {
  it('fills the lower row between the tall unit and the end panel', () => {
    const { at, rects, leftover } = fill('lowerCabinet', 2000, 300, [TALL, END_PANEL]);
    expect(at.status).toBe('ok');
    expect(rects).toEqual([600, 1200, 1800, 2400, 3000].map((x) => ({ x, z: 0, width: 600, height: 820 })));
    expect(leftover).toBe(0);
  });

  it('fills the upper row at 1460', () => {
    const { rects, leftover } = fill('upperCabinet', 2000, 1800, [TALL, END_PANEL, ...LOWERS]);
    expect(rects).toEqual([600, 1200, 1800, 2400, 3000].map((x) => ({ x, z: 1460, width: 600, height: 720 })));
    expect(leftover).toBe(0);
  });

  it('lays one worktop over the lowers it rests on', () => {
    // acceptance.md lists this brick as {600, 820, 3600, 40}; the run of lowers ends at x = 3600, so the
    // width is 3000. A 3600 mm worktop would run through the end panel at 3600..4200.
    const { at, rects, leftover } = fill('countertop', 2000, 850, REFERENCE);
    expect(at).toMatchObject({ status: 'ok', standoff: 0, snapZ: 'support' });
    expect(rects).toEqual([{ x: 600, z: 820, width: 3000, height: 40 }]);
    expect(leftover).toBe(0);
    expect(hits(rects[0], 0, 600, REFERENCE)).toBe(false);
    expect(hits({ x: 600, z: 820, width: 3600, height: 40 }, 0, 600, REFERENCE)).toBe(true);
  });
});

describe('planFill', () => {
  it('returns nothing for a blocked placement', () => {
    const { at, rects, leftover } = fill('lowerCabinet', 2000, 300, run('lowerCabinet', 0, 7));
    expect(at.status).toBe('blocked');
    expect(rects).toEqual([]);
    expect(leftover).toBe(0);
  });

  it('returns the fitted rect alone for a fit placement', () => {
    const { at, rects, leftover } = fill('lowerCabinet', 3700, 300, [TALL, ...LOWERS, brick('panel', 3900, { width: 300 })]);
    expect(at.status).toBe('fit');
    expect(rects).toEqual([{ x: 3600, z: 0, width: 300, height: 820 }]);
    expect(leftover).toBe(0);
  });

  it('starts at the end of the row the cursor is nearer to', () => {
    const wide = { facade: { width: 4350, height: 2800 } };
    const left = fill('lowerCabinet', 1000, 300, [TALL], wide);
    expect(left.rects.map((r) => r.x)).toEqual([600, 1200, 1800, 2400, 3000, 3600]);
    expect(left.leftover).toBe(150);
    const right = fill('lowerCabinet', 3000, 300, [TALL], wide);
    expect(right.rects.map((r) => r.x)).toEqual([750, 1350, 1950, 2550, 3150, 3750]);
    expect(right.leftover).toBe(150);
  });

  it('uses the brush width, wherever the single ghost landed', () => {
    const { at, rects } = fill('lowerCabinet', 2137, 300, [TALL], { free: true, width: 900 });
    expect(at.rect.x).toBe(1687);
    expect(rects.map((r) => [r.x, r.width])).toEqual([
      [600, 900],
      [1500, 900],
      [2400, 900],
      [3300, 900],
    ]);
  });

  it('divides a wall into equal panels, floor to ceiling', () => {
    const empty = fill('panel', 2000, 1400);
    expect(empty.rects).toEqual([0, 600, 1200, 1800, 2400, 3000, 3600].map((x) => ({ x, z: 0, width: 600, height: 2800 })));
    expect(fill('panel', 2000, 1400, [TALL]).rects.map((r) => r.x)).toEqual([600, 1200, 1800, 2400, 3000, 3600]);

    const odd = fill('panel', 2000, 1400, [], { facade: { width: 4000, height: 2800 } });
    expect(odd.rects).toHaveLength(7);
    expect(odd.leftover).toBe(0);
    odd.rects.forEach((r, k) => expect(round6(r.x + r.width)).toBe(k < 6 ? odd.rects[k + 1].x : 4000));
  });

  it('limits a worktop to the run of units under the cursor', () => {
    const boxes = [...run('lowerCabinet', 600, 2), ...run('lowerCabinet', 2400, 2)];
    expect(fill('countertop', 900, 850, boxes).rects).toEqual([{ x: 600, z: 820, width: 1200, height: 40 }]);
    expect(fill('countertop', 3000, 850, boxes).rects).toEqual([{ x: 2400, z: 820, width: 1200, height: 40 }]);
  });

  it('spans the free row, up to the maximum width, where nothing supports the worktop', () => {
    expect(fill('countertop', 2000, 850)).toMatchObject({ rects: [{ x: 0, z: 820, width: 4100, height: 40 }], leftover: 100 });
    expect(fill('countertop', 2200, 850)).toMatchObject({ rects: [{ x: 100, z: 820, width: 4100, height: 40 }], leftover: 100 });
    // between a tall unit and the end panel
    expect(fill('countertop', 2000, 850, [TALL, END_PANEL]).rects).toEqual([{ x: 600, z: 820, width: 3000, height: 40 }]);
  });

  it('falls back to the single ghost when its support is too narrow to span', () => {
    // a tall obstacle leaves only 200 mm of the supporting lowers under the free row
    const boxes = [...run('lowerCabinet', 600, 2), solid('column', 0, 1600, 820, 2800, 700, false)];
    const { at, rects, leftover } = fill('countertop', 1700, 850, boxes);
    expect(at).toMatchObject({ status: 'ok', rect: { x: 1600, z: 820, width: 600, height: 40 } });
    expect(rects).toEqual([at.rect]);
    expect(leftover).toBe(0);
  });

  it('keeps the whole run on the seat of the placement', () => {
    const doc = createWallPanelingExample();
    const boxes = collectObstacles(regenerateFacade(doc, firstFacade(doc)));
    const { at, rects, leftover } = fill('lowerCabinet', 2000, 300, boxes);
    expect(at.standoff).toBe(18);
    expect(rects.map((r) => r.x)).toEqual([0, 600, 1200, 1800, 2400, 3000, 3600]);
    expect(leftover).toBe(0);
    for (const r of rects) {
      expect(hits(r, 18, 580, boxes)).toBe(false);
      expect(hits(r, 0, 580, boxes)).toBe(true);
    }
  });

  it('fills only the free run around the ghost', () => {
    const boxes = [TALL, brick('lowerCabinet', 2400)];
    expect(fill('lowerCabinet', 1000, 300, boxes).rects.map((r) => r.x)).toEqual([600, 1200, 1800]);
    expect(fill('lowerCabinet', 3500, 300, boxes).rects.map((r) => r.x)).toEqual([3000, 3600]);
  });

  it('produces legal, ordered runs for every brick type all over a furnished wall', () => {
    const FURNISHED: Box[] = [
      solid('lambri-1', 100, 900, 0, 2800, 18, true),
      solid('lambri-2', 910, 1710, 0, 2800, 18, true),
      solid('beam', 2000, 2300, 2400, 2800, 200, false),
      brick('lowerCabinet', 300, { standoff: 18 }),
      brick('lowerCabinet', 900, { standoff: 18 }),
      brick('lowerCabinet', 2400),
      brick('countertop', 2400),
      brick('panel', 3000, { width: 450 }),
      brick('tallCabinet', 3600),
      brick('upperCabinet', 1900),
      brick('shelf', 2450, { width: 500 }),
    ];
    const problems: string[] = [];
    let runs = 0;
    for (const d of BLOCK_CATALOG) {
      for (let x = -400; x <= 4600; x += 131) {
        for (let z = -300; z <= 3100; z += 149) {
          const i = input(d.type, x, z, FURNISHED);
          const at = resolvePlacement(i);
          const { rects, leftover } = planFill(i, at);
          const tag = `${d.type} @ (${x}, ${z}) ${at.status} -> ${JSON.stringify(rects)}`;
          if (at.status === 'blocked') {
            if (rects.length) problems.push(`rects for a blocked ghost: ${tag}`);
            continue;
          }
          if (rects.length === 0) problems.push(`empty run: ${tag}`);
          if (rects.length > 1) runs++;
          if (!(leftover >= 0)) problems.push(`leftover: ${tag}`);
          rects.forEach((r, k) => {
            if (r.z !== at.rect.z || r.height !== at.rect.height) problems.push(`row changed: ${tag}`);
            if (r.x < 0 || r.x + r.width > FACADE.width + 1e-6) problems.push(`outside: ${tag}`);
            if (r.width < d.width.min - 1e-6 || r.width > d.width.max + 1e-6) problems.push(`width out of range: ${tag}`);
            if (hits(r, at.standoff, i.depth, FURNISHED)) problems.push(`collides: ${tag}`);
            if (k > 0 && rects[k - 1].x + rects[k - 1].width > r.x + 1e-6) problems.push(`overlapping or unordered: ${tag}`);
          });
        }
      }
    }
    expect(problems.slice(0, 10)).toEqual([]);
    expect(runs).toBeGreaterThan(100);
  });
});

describe('placement and fill against the document', () => {
  /** What the store does on a click: obstacles from the regenerated model, then one brick per rect. */
  function stamp(doc: KadDocument, type: string, x: number, z: number, shift: boolean): BlockRegion[] {
    const facade = firstFacade(doc);
    const d = def(type);
    const i = input(type, x, z, collectObstacles(regenerateFacade(doc, facade)), { facade });
    const at = resolvePlacement(i);
    const rects = shift ? planFill(i, at).rects : at.status === 'blocked' ? [] : [at.rect];
    const bricks = rects.map((r) =>
      createBlockRegion(facade.id, type, { ...r, height: d.toCeiling ? null : r.height }, { depth: i.depth, standoff: at.standoff }),
    );
    facade.regions.push(...bricks);
    expect(validateBlocks(facade, bricks.map((b) => b.id))).toBeNull();
    return bricks;
  }
  const boxOf = (b: BlockRegion) => [b.block.x, b.block.z, b.block.width, b.block.height, b.extrude.thickness, b.extrude.standoff];

  it('builds the reference wall click by click into bricks the document accepts', () => {
    const doc = createDocument({ facade: { width: 4200, height: 2800 } });
    expect(stamp(doc, 'tallCabinet', 200, 500, false).map(boxOf)).toEqual([[0, 0, 600, 2180, 580, 0]]);
    expect(stamp(doc, 'panel', 4000, 1400, false).map(boxOf)).toEqual([[3600, 0, 600, null, 18, 0]]);
    expect(stamp(doc, 'lowerCabinet', 2000, 300, true).map(boxOf)).toEqual([600, 1200, 1800, 2400, 3000].map((x) => [x, 0, 600, 820, 580, 0]));
    expect(stamp(doc, 'upperCabinet', 2000, 1800, true).map(boxOf)).toEqual([600, 1200, 1800, 2400, 3000].map((x) => [x, 1460, 600, 720, 340, 0]));
    expect(stamp(doc, 'countertop', 2000, 850, true).map(boxOf)).toEqual([[600, 820, 3000, 40, 600, 0]]);

    const facade = firstFacade(doc);
    expect(facade.regions).toHaveLength(13);
    expect(validateBlocks(facade, facade.regions.map((r) => r.id))).toBeNull();
    expect(regenerateFacade(doc, facade).issues).toEqual([]);
    // the wall is full on every row it uses
    expect(stamp(doc, 'lowerCabinet', 2000, 300, true)).toEqual([]);
    expect(stamp(doc, 'upperCabinet', 2000, 1800, false)).toEqual([]);
  });

  it('stamps a row of cabinets in front of the lambri of the shipped example', () => {
    const doc = structuredClone(createWallPanelingExample());
    const run = stamp(doc, 'lowerCabinet', 2000, 300, true);
    expect(run.map(boxOf)).toEqual([0, 600, 1200, 1800, 2400, 3000, 3600].map((x) => [x, 0, 600, 820, 580, 18]));
    expect(stamp(doc, 'upperCabinet', 30, 1800, false).map(boxOf)).toEqual([[0, 1460, 600, 720, 340, 18]]);
    // a seated worktop on the seated lowers
    expect(stamp(doc, 'countertop', 2000, 850, true).map(boxOf)).toEqual([[0, 820, 4100, 40, 600, 18]]);
    const model = regenerateFacade(doc, firstFacade(doc));
    expect(model.issues.filter((issue) => issue.code.startsWith('block-'))).toEqual([]);
  });
});
