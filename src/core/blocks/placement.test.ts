import { describe, expect, it } from 'vitest';
import { createWallPanelingExample } from '../examples/wallPaneling';
import { createBlockRegion, createDocument, createPanelSystemRegion } from '../model/factory';
import { firstFacade } from '../model/query';
import { regenerateFacade, type FacadeModel } from '../parametric/regenerate';
import { BLOCK_CATALOG, getBlockDef } from './catalog';
import { blockBox, boxesCollide } from './geometry';
import {
  DATUMS,
  MODULE,
  SEAT_MAX,
  collectObstacles,
  freeIntervalsX,
  intersectFacadePlane,
  neighbourSlot,
  nudgeRect,
  resizeRect,
  resolvePlacement,
  seatStandoff,
  slotRect,
  slotStandoff,
  type Placement,
  type PlacementInput,
} from './placement';
import type { Box, Rect, YRange } from './types';

const FACADE = { width: 4200, height: 2800 };
const NO_SPACE = 'No free space on this row';
const def = (type: string) => getBlockDef(type)!;

type BrickOpts = { z?: number; width?: number; height?: number | null; standoff?: number; depth?: number };

/** Box of a real brick region: catalog size and default z unless overridden. */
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
const place = (...args: Parameters<typeof input>): Placement => resolvePlacement(input(...args));

const yOf = (standoff: number, depth: number): YRange => ({ y0: -(standoff + depth), y1: -standoff });
const asBox = (r: Rect, y: YRange): Box => ({
  id: 'ghost',
  kind: 'block',
  x0: r.x,
  x1: r.x + r.width,
  z0: r.z,
  z1: r.z + r.height,
  ...y,
  seat: false,
});
const hits = (r: Rect, y: YRange, boxes: readonly Box[]): boolean => boxes.some((b) => boxesCollide(asBox(r, y), b));

const TALL = brick('tallCabinet', 0);
/** Tall unit, end panel, five lowers and five uppers: the reference wall of the acceptance scenarios. */
const REFERENCE_TYPES = ['tallCabinet', 'panel', ...Array<string>(5).fill('lowerCabinet'), ...Array<string>(5).fill('upperCabinet')];
const REFERENCE: Box[] = [TALL, brick('panel', 3600), ...run('lowerCabinet', 600, 5), ...run('upperCabinet', 600, 5)];

/** The shipped milestone-1 wall: five 800 mm lambri panels, 18 mm thick, x 80..4120. */
function exampleModel(): FacadeModel {
  const doc = createWallPanelingExample();
  return regenerateFacade(doc, firstFacade(doc));
}

describe('constants', () => {
  it('match the contract', () => {
    expect(MODULE).toBe(50);
    expect(SEAT_MAX).toBe(60);
    expect(DATUMS).toEqual([0, 100, 820, 860, 1460, 2180]);
  });
});

describe('collectObstacles', () => {
  it('turns the lambri of the shipped example into seat boxes', () => {
    const model = exampleModel();
    const boxes = collectObstacles(model);
    expect(boxes.map((b) => [b.x0, b.x1])).toEqual([
      [80, 880],
      [890, 1690],
      [1700, 2500],
      [2510, 3310],
      [3320, 4120],
    ]);
    for (const b of boxes) expect(b).toMatchObject({ kind: 'solid', z0: 0, z1: 2800, y0: -18, y1: 0, seat: true });
    expect(boxes.map((b) => b.id)).toEqual(model.solids.map((s) => s.id));
  });

  it('lists bricks from the document first, hidden ones included, and never their part solids', () => {
    const doc = structuredClone(createWallPanelingExample());
    const facade = firstFacade(doc);
    const a = createBlockRegion(facade.id, 'lowerCabinet', { x: 600, z: 0, width: 600, height: 820 }, { standoff: 18 });
    const b = createBlockRegion(facade.id, 'panel', { x: 3600, z: 0, width: 600, height: null });
    b.visible = false;
    facade.regions.push(a, b);
    const model = regenerateFacade(doc, facade);
    const lambri = model.solids.filter((s) => s.regionId !== a.id && s.regionId !== b.id);
    // A part solid of brick `a`, as the block branch of regenerate emits them.
    const part = { ...lambri[0], id: `${a.id}/door-1/0`, regionId: a.id };
    const boxes = collectObstacles({ ...model, solids: [...lambri, part] });

    expect(boxes.map((x) => x.id)).toEqual([a.id, b.id, ...lambri.map((s) => s.id)]);
    expect(boxes[0]).toEqual({ id: a.id, kind: 'block', x0: 600, x1: 1200, z0: 0, z1: 820, y0: -598, y1: -18, seat: false });
    expect(boxes[1]).toMatchObject({ kind: 'block', z1: 2800, y0: -18, y1: 0, seat: true });
  });

  it('leaves out the excluded regions, bricks and others alike', () => {
    const doc = structuredClone(createWallPanelingExample());
    const facade = firstFacade(doc);
    const a = createBlockRegion(facade.id, 'lowerCabinet', { x: 600, z: 0, width: 600, height: 820 });
    const b = createBlockRegion(facade.id, 'lowerCabinet', { x: 1200, z: 0, width: 600, height: 820 });
    facade.regions.push(a, b);
    const model = regenerateFacade(doc, facade);
    const lambriId = facade.regions[0].id;
    expect(collectObstacles(model, new Set([a.id])).filter((x) => x.kind === 'block').map((x) => x.id)).toEqual([b.id]);
    expect(collectObstacles(model, new Set([a.id])).filter((x) => x.kind === 'solid')).toHaveLength(5);
    expect(collectObstacles(model, new Set([lambriId])).map((x) => x.id)).toEqual([a.id, b.id]);
  });

  it('returns façade-local boxes for a façade that is not at the world origin', () => {
    const doc = structuredClone(createWallPanelingExample());
    const facade = firstFacade(doc);
    facade.origin = { x: 1000, y: 250, z: 40 };
    const boxes = collectObstacles(regenerateFacade(doc, facade));
    expect(boxes[0]).toMatchObject({ x0: 80, x1: 880, z0: 0, z1: 2800, y0: -18, y1: 0, seat: true });
  });

  it('treats a solid as a seat only while its front is within SEAT_MAX of the wall', () => {
    const seatOf = (thickness: number, standoff: number): boolean => {
      const doc = createDocument({ facade: { width: 4200, height: 2800 } });
      const facade = firstFacade(doc);
      facade.regions.push(createPanelSystemRegion(facade.id, { thickness, standoff, layout: { count: 1, panelWidth: 800 } }));
      const [box] = collectObstacles(regenerateFacade(doc, facade));
      expect(box.y0).toBe(-(thickness + standoff));
      return box.seat;
    };
    expect(seatOf(18, 0)).toBe(true);
    expect(seatOf(60, 0)).toBe(true);
    expect(seatOf(61, 0)).toBe(false);
    expect(seatOf(18, 50)).toBe(false);
  });

  it('is empty for an empty wall', () => {
    const doc = createDocument();
    expect(collectObstacles(regenerateFacade(doc, firstFacade(doc)))).toEqual([]);
  });
});

describe('freeIntervalsX', () => {
  const row = { z0: 0, z1: 820, y0: -580, y1: 0 };

  it('is the whole wall without boxes', () => {
    expect(freeIntervalsX(row, [], 4200)).toEqual([{ a: 0, b: 4200 }]);
  });

  it('merges touching boxes and keeps the gaps, whatever the input order', () => {
    const boxes = [brick('lowerCabinet', 1800), TALL, brick('lowerCabinet', 600), brick('lowerCabinet', 3000)];
    expect(freeIntervalsX(row, boxes, 4200)).toEqual([
      { a: 1200, b: 1800 },
      { a: 2400, b: 3000 },
      { a: 3600, b: 4200 },
    ]);
  });

  it('merges overlapping boxes and clips boxes that stick out of the façade', () => {
    const column = (id: string, x0: number, x1: number): Box => solid(id, x0, x1, 0, 2800, 300, false);
    const boxes = [column('a', -200, 500), column('b', 400, 900), column('c', 4000, 4600)];
    expect(freeIntervalsX(row, boxes, 4200)).toEqual([{ a: 900, b: 4000 }]);
    const outside = [column('right', 4200, 4800), column('left', -600, 0), column('far', 5000, 5600)];
    expect(freeIntervalsX(row, outside, 4200)).toEqual([{ a: 0, b: 4200 }]);
  });

  it('ignores boxes that only touch or miss the band in z', () => {
    const uppers = run('upperCabinet', 600, 5);
    expect(freeIntervalsX(row, uppers, 4200)).toEqual([{ a: 0, b: 4200 }]);
    // a worktop row resting on the lowers
    expect(freeIntervalsX({ z0: 820, z1: 860, y0: -600, y1: 0 }, run('lowerCabinet', 600, 5), 4200)).toEqual([{ a: 0, b: 4200 }]);
  });

  it('ignores boxes at another depth: a panel is behind a seated row but in the way of a row on the wall', () => {
    const panel = brick('panel', 3600);
    expect(freeIntervalsX({ z0: 0, z1: 820, y0: -598, y1: -18 }, [panel], 4200)).toEqual([{ a: 0, b: 4200 }]);
    expect(freeIntervalsX(row, [panel], 4200)).toEqual([{ a: 0, b: 3600 }]);
  });

  it('is empty for a full row and for a wall without width', () => {
    expect(freeIntervalsX(row, run('lowerCabinet', 0, 7), 4200)).toEqual([]);
    expect(freeIntervalsX(row, [], 0)).toEqual([]);
  });
});

describe('seatStandoff', () => {
  const rect: Rect = { x: 1700, z: 0, width: 600, height: 820 };
  const lambri = solid('lambri', 1700, 2500, 0, 2800, 18, true);

  it('is 0 on a bare wall and next to a skin', () => {
    expect(seatStandoff(rect, 2000, [])).toBe(0);
    expect(seatStandoff({ ...rect, x: 1100 }, 1400, [lambri])).toBe(0); // touches at x = 1700
    expect(seatStandoff({ ...rect, z: 2800 }, 2000, [lambri])).toBe(0); // touches at z = 2800
  });

  it('is the front of a seat solid the rect overlaps, wherever the cursor is', () => {
    expect(seatStandoff(rect, 2000, [lambri])).toBe(18);
    expect(seatStandoff({ ...rect, x: 1101 }, -999, [lambri])).toBe(18);
  });

  it('takes the largest front and skips boxes that are not seats', () => {
    const thick = solid('thick', 2200, 2400, 0, 400, 40, true);
    const deep = solid('deep', 1700, 2300, 0, 820, 300, false);
    expect(seatStandoff(rect, 2000, [lambri, thick, deep, brick('lowerCabinet', 1700)])).toBe(40);
  });

  it('counts a skin brick only while the cursor is over it', () => {
    const panel = brick('panel', 3600);
    const over: Rect = { x: 3400, z: 0, width: 600, height: 820 };
    expect(seatStandoff(over, 3700, [panel])).toBe(18);
    expect(seatStandoff(over, 3600, [panel])).toBe(18);
    expect(seatStandoff(over, 3599, [panel])).toBe(0);
    expect(seatStandoff({ ...over, z: 2800 }, 3700, [panel])).toBe(0);
    // a panel that is itself seated on lambri: front = standoff + depth
    expect(seatStandoff(over, 3700, [brick('panel', 3600, { standoff: 18 })])).toBe(36);
  });
});

describe('resolvePlacement: acceptance scenarios', () => {
  it('locks a lower cabinet to the floor and snaps to the façade edge on an empty wall', () => {
    const p = place('lowerCabinet', 250, 900);
    expect(p).toEqual({
      status: 'ok',
      rect: { x: 0, z: 0, width: 600, height: 820 },
      standoff: 0,
      snapX: 'facadeEdge',
      snapZ: 'anchor',
      guides: [
        { axis: 'x', at: 0, kind: 'facadeEdge' },
        { axis: 'z', at: 0, kind: 'anchor' },
      ],
      clearance: { left: 0, right: 3600 },
    });
  });

  it('keeps the floor lock up to one brick height above the resting centre, then snaps to datums', () => {
    const locked = place('lowerCabinet', 2000, 1230);
    expect(locked.rect).toEqual({ x: 1700, z: 0, width: 600, height: 820 });
    expect(locked.snapZ).toBe('anchor');
    expect(locked.snapX).toBe('grid');

    const loose = place('lowerCabinet', 2000, 1300);
    expect(loose.rect.z).toBe(860);
    expect(loose.snapZ).toBe('datum');
    expect(loose.guides).toContainEqual({ axis: 'z', at: 860, kind: 'datum' });
    expect(loose.status).toBe('ok');
  });

  it('holds an upper cabinet at 1460 for every cursor height in [1100, 2540]', () => {
    for (let z = 1100; z <= 2540; z += 20) {
      const p = place('upperCabinet', 2000, z);
      expect(p.rect).toEqual({ x: 1700, z: 1460, width: 600, height: 720 });
      expect(p.snapZ).toBe('anchor');
    }
    // one millimetre outside the window the lock lets go
    expect(place('upperCabinet', 2000, 1099)).toMatchObject({ rect: { z: 740 }, snapZ: 'datum' });
    expect(place('upperCabinet', 2000, 2541).snapZ).not.toBe('anchor');
  });

  it('snaps into contact with a tall unit, falls back to the 50 mm grid, and to 1 mm when free', () => {
    const contact = place('lowerCabinet', 960, 400, [TALL]);
    expect(contact).toMatchObject({ status: 'ok', rect: { x: 600, z: 0 }, snapX: 'contact' });
    expect(contact.guides).toContainEqual({ axis: 'x', at: 600, kind: 'contact' });

    expect(place('lowerCabinet', 1437, 300, [TALL])).toMatchObject({ status: 'ok', rect: { x: 1150 }, snapX: 'grid' });
    expect(place('lowerCabinet', 1437, 300, [TALL], { free: true })).toMatchObject({ status: 'ok', rect: { x: 1137 }, snapX: 'free' });
  });

  it('slides past an occupied slot to the nearest free one', () => {
    const p = place('lowerCabinet', 900, 400, [TALL, brick('lowerCabinet', 600)]);
    expect(p).toMatchObject({ status: 'ok', rect: { x: 1200, z: 0, width: 600, height: 820 }, standoff: 0, snapX: 'contact' });
    expect(p.clearance).toEqual({ left: 0, right: 2400 });
    expect(p.guides).toContainEqual({ axis: 'x', at: 1200, kind: 'contact' });
  });

  it('shrinks into a 300 mm gap, and is blocked by a 150 mm one', () => {
    const row = [TALL, ...run('lowerCabinet', 600, 5)];
    const fit = place('lowerCabinet', 3700, 300, [...row, brick('panel', 3900, { width: 300 })]);
    expect(fit).toMatchObject({ status: 'fit', rect: { x: 3600, z: 0, width: 300, height: 820 }, standoff: 0, snapX: 'contact' });
    expect(fit.clearance).toEqual({ left: 0, right: 0 });
    expect(fit.guides.filter((g) => g.axis === 'x').map((g) => g.at)).toEqual([3600, 3900]);

    const blocked = place('lowerCabinet', 3700, 300, [...row, brick('panel', 3750, { width: 450 })]);
    expect(blocked).toMatchObject({ status: 'blocked', reason: NO_SPACE });
  });

  it('seats a cabinet in front of the lambri of the shipped example', () => {
    const boxes = collectObstacles(exampleModel());
    const mid = resolvePlacement(input('lowerCabinet', 2000, 300, boxes));
    expect(mid).toMatchObject({ status: 'ok', rect: { x: 1700, z: 0, width: 600, height: 820 }, standoff: 18 });
    expect(hits(mid.rect, yOf(18, 580), boxes)).toBe(false);
    expect(hits(mid.rect, yOf(0, 580), boxes)).toBe(true);

    const margin = resolvePlacement(input('lowerCabinet', 30, 300, boxes));
    expect(margin).toMatchObject({ status: 'ok', rect: { x: 0, z: 0 }, standoff: 18, snapX: 'facadeEdge' });
  });

  it('builds the reference wall positions', () => {
    expect(place('tallCabinet', 200, 500).rect).toEqual({ x: 0, z: 0, width: 600, height: 2180 });
    const panel = place('panel', 4000, 1400, [TALL]);
    expect(panel).toMatchObject({ status: 'ok', rect: { x: 3600, z: 0, width: 600, height: 2800 }, snapX: 'facadeEdge', snapZ: 'anchor' });

    const wall = [TALL, brick('panel', 3600)];
    expect(place('lowerCabinet', 2000, 300, wall)).toMatchObject({ status: 'ok', rect: { x: 1700, z: 0 }, clearance: { left: 1100, right: 1300 } });
    expect(place('upperCabinet', 2000, 1800, [...wall, ...run('lowerCabinet', 600, 5)])).toMatchObject({
      status: 'ok',
      rect: { x: 1700, z: 1460, width: 600, height: 720 },
    });
    // a worktop rests on the lower under the cursor
    expect(place('countertop', 2000, 850, REFERENCE)).toMatchObject({
      status: 'ok',
      rect: { x: 1700, z: 820, width: 600, height: 40 },
      standoff: 0,
      snapZ: 'support',
    });
  });
});

describe('resolvePlacement: anchors and z tiers', () => {
  it('uses the nearest top under the cursor as the support of a worktop', () => {
    const boxes = [TALL, ...run('lowerCabinet', 600, 2), brick('upperCabinet', 600)];
    expect(place('countertop', 900, 700, boxes)).toMatchObject({ rect: { z: 820 }, snapZ: 'support' });
    // over the tall unit its own top is the only support
    expect(place('countertop', 300, 2300, boxes)).toMatchObject({ rect: { z: 2180 }, snapZ: 'support' });
    // between a lower and the upper over it: 820 and 2180 are equally far from z = 1500, the lower one wins
    expect(place('countertop', 900, 1090, boxes)).toMatchObject({ rect: { z: 820 }, snapZ: 'support' });
    expect(place('countertop', 900, 1090, [...boxes].reverse())).toMatchObject({ rect: { z: 820 }, snapZ: 'support' });
    // no brick under the cursor: the catalog height
    expect(place('countertop', 3000, 850, boxes)).toMatchObject({ rect: { z: 820 }, snapZ: 'support' });
    expect(place('countertop', 3000, 1100, boxes)).toMatchObject({ rect: { z: 820 }, snapZ: 'support' });
    // more than 300 mm from the resting centre the lock lets go
    expect(place('countertop', 3000, 1141, boxes).snapZ).not.toBe('support');
  });

  it('snaps an unanchored brick onto the floor, the ceiling and brick tops before datums', () => {
    expect(place('openUnit', 2000, 380)).toMatchObject({ rect: { z: 0 }, snapZ: 'support' });
    expect(place('openUnit', 2000, 2430)).toMatchObject({ rect: { z: 2000 }, snapZ: 'support' });
    expect(place('openUnit', 2000, 2430).guides).toContainEqual({ axis: 'z', at: 2800, kind: 'support' });

    const lowers = run('lowerCabinet', 1200, 3);
    // bottom onto the top of the lowers below (820), although the 860 datum is as close
    expect(place('openUnit', 2100, 1260, lowers)).toMatchObject({ rect: { z: 820 }, snapZ: 'support' });
    // top against the underside of an upper above
    expect(place('openUnit', 2100, 1040, [brick('upperCabinet', 1800)])).toMatchObject({ rect: { z: 660 }, snapZ: 'support' });
    // a brick that is not above or below does not support
    expect(place('openUnit', 400, 1260, lowers)).toMatchObject({ rect: { z: 860 }, snapZ: 'datum' });
  });

  it('aligns to the levels of bricks elsewhere on the wall, then falls back to the grid', () => {
    const shelf = brick('shelf', 3000, { z: 1300 });
    // open unit top (raw 1310) to the shelf's underside at 1300
    expect(place('openUnit', 1000, 910, [shelf])).toMatchObject({ rect: { z: 500 }, snapZ: 'align' });
    expect(place('openUnit', 1000, 910, [shelf]).guides).toContainEqual({ axis: 'z', at: 1300, kind: 'align' });
    // top (raw 1420) to the 1460 datum, exactly at the 40 mm cap; 2 mm further it is the grid
    expect(place('openUnit', 1000, 1020)).toMatchObject({ rect: { z: 660 }, snapZ: 'datum' });
    expect(place('openUnit', 1000, 1018)).toMatchObject({ rect: { z: 600 }, snapZ: 'grid' });
    expect(place('openUnit', 1000, 712)).toMatchObject({ rect: { z: 300 }, snapZ: 'grid' });
    expect(place('openUnit', 1000, 712).guides.filter((g) => g.axis === 'z')).toEqual([]);
  });

  it('resolves ties towards the smaller coordinate', () => {
    // bottom at 840: datums 820 and 860 are both 20 away
    expect(place('openUnit', 2000, 1240)).toMatchObject({ rect: { z: 820 }, snapZ: 'datum' });
    // raw z 425 and raw x 1125 are both half-way between grid lines
    expect(place('openUnit', 1525, 825)).toMatchObject({ rect: { x: 1100, z: 400 }, snapX: 'grid', snapZ: 'grid' });
    expect(place('lowerCabinet', 1425, 400).rect.x).toBe(1100);
    // 50 mm from the tall unit on the left and from a lower on the right, in either box order
    expect(place('lowerCabinet', 950, 400, [TALL, brick('lowerCabinet', 1300)])).toMatchObject({ rect: { x: 600 }, snapX: 'contact' });
    expect(place('lowerCabinet', 950, 400, [brick('lowerCabinet', 1300), TALL])).toMatchObject({ rect: { x: 600 }, snapX: 'contact' });
    // bottom at 1100: the underside of one shelf (1120) and the top of another (1080) are both 20 away
    const shelves = [brick('shelf', 3000, { z: 1120 }), brick('shelf', 2000, { z: 1040 })];
    expect(place('openUnit', 1000, 1500, shelves)).toMatchObject({ rect: { z: 1080 }, snapZ: 'align' });
    expect(place('openUnit', 1000, 1500, [...shelves].reverse())).toMatchObject({ rect: { z: 1080 }, snapZ: 'align' });
  });
});

describe('resolvePlacement: x tiers', () => {
  it('prefers contact over the façade edge and the façade edge over alignment, even when the lower tier is nearer', () => {
    // raw left 3590: contact at 3550 is 40 away, the façade edge (left 3600) only 10
    expect(place('lowerCabinet', 3890, 400, [brick('lowerCabinet', 2950)])).toMatchObject({ status: 'ok', rect: { x: 3550 }, snapX: 'contact' });
    // raw left 3570: the façade edge is 30 away, alignment with the upper at 3560 only 10
    expect(place('lowerCabinet', 3870, 400, [brick('upperCabinet', 3560)])).toMatchObject({ status: 'ok', rect: { x: 3600 }, snapX: 'facadeEdge' });
  });

  it('aligns with bricks on other rows inside 10 px and butts against neighbours inside 16 px', () => {
    // an upper far above does not z-overlap a lower ghost: alignment only
    const upper = brick('upperCabinet', 1230);
    expect(place('lowerCabinet', 1560, 400, [upper])).toMatchObject({ rect: { x: 1230 }, snapX: 'align' });
    expect(place('lowerCabinet', 1560, 400, [upper]).guides).toContainEqual({ axis: 'x', at: 1230, kind: 'align' });
    // right edges align too
    expect(place('lowerCabinet', 1500, 400, [brick('upperCabinet', 1130, { width: 700 })])).toMatchObject({ rect: { x: 1230 }, snapX: 'align' });
    // at 0.25 px/mm the alignment radius is 10 px (40 mm), the contact radius 16 px (64 mm)
    const zoom = { pxPerMm: 0.25 };
    expect(place('lowerCabinet', 1570, 400, [upper], zoom)).toMatchObject({ rect: { x: 1230 }, snapX: 'align' });
    expect(place('lowerCabinet', 1572, 400, [upper], zoom)).toMatchObject({ rect: { x: 1250 }, snapX: 'grid' });
    expect(place('lowerCabinet', 1963, 400, [brick('lowerCabinet', 1000)], zoom)).toMatchObject({ rect: { x: 1600 }, snapX: 'contact' });
    expect(place('lowerCabinet', 1966, 400, [brick('lowerCabinet', 1000)], zoom)).toMatchObject({ rect: { x: 1650 }, snapX: 'grid' });
  });

  it('butts the right edge of the ghost against the left edge of a neighbour', () => {
    const p = place('lowerCabinet', 2650, 400, [brick('lowerCabinet', 3000)]);
    expect(p).toMatchObject({ status: 'ok', rect: { x: 2400 }, snapX: 'contact', clearance: { left: 2400, right: 0 } });
    expect(p.guides).toContainEqual({ axis: 'x', at: 3000, kind: 'contact' });
  });

  it('snaps to the right façade edge', () => {
    const p = place('lowerCabinet', 3850, 400);
    expect(p).toMatchObject({ rect: { x: 3600 }, snapX: 'facadeEdge' });
    expect(p.guides).toContainEqual({ axis: 'x', at: 4200, kind: 'facadeEdge' });
  });

  it('needs more than 1 mm of shared height for contact', () => {
    // an open unit resting on a lower shares no height with it: contact with its side is not offered
    const lower = brick('lowerCabinet', 600);
    expect(place('openUnit', 1640, 1220, [lower])).toMatchObject({ rect: { x: 1250, z: 820 }, snapX: 'grid' });
    expect(place('openUnit', 1640, 400, [lower])).toMatchObject({ rect: { x: 1200, z: 0 }, snapX: 'contact' });
  });
});

describe('resolvePlacement: zoom', () => {
  it('shrinks the radius to 5 mm when zoomed far in', () => {
    expect(place('lowerCabinet', 960, 400, [TALL], { pxPerMm: 100 })).toMatchObject({ rect: { x: 650 }, snapX: 'grid' });
    expect(place('lowerCabinet', 905, 400, [TALL], { pxPerMm: 100 })).toMatchObject({ rect: { x: 600 }, snapX: 'contact' });
    expect(place('lowerCabinet', 906, 400, [TALL], { pxPerMm: 100 })).toMatchObject({ rect: { x: 600 }, snapX: 'grid' });
    expect(place('lowerCabinet', 931, 400, [TALL], { pxPerMm: 1e9 })).toMatchObject({ rect: { x: 650 }, snapX: 'grid' });
  });

  it('caps the radius at 75 mm, and at 45 % of a thin ghost, when zoomed far out', () => {
    for (const pxPerMm of [0.09, 0.05, 0.001, 1e-12, 0, -1, NaN]) {
      expect(place('lowerCabinet', 960, 400, [TALL], { pxPerMm })).toMatchObject({ rect: { x: 600 }, snapX: 'contact' });
      expect(place('lowerCabinet', 975, 400, [TALL], { pxPerMm })).toMatchObject({ rect: { x: 600 }, snapX: 'contact' });
      // the next grid steps beside a neighbour stay reachable
      expect(place('lowerCabinet', 1000, 400, [TALL], { pxPerMm })).toMatchObject({ rect: { x: 700 }, snapX: 'grid' });
    }
    // a 40 mm shelf: 0.45 x 40 = 18 mm on z, whatever the zoom
    expect(place('shelf', 2000, 30, [], { pxPerMm: 0.001 })).toMatchObject({ rect: { z: 0 }, snapZ: 'support' });
    expect(place('shelf', 2000, 50, [], { pxPerMm: 0.001 })).toMatchObject({ rect: { z: 50 }, snapZ: 'grid' });
  });
});

describe('resolvePlacement: ceiling-high bricks', () => {
  it('runs a panel from the floor to the ceiling for any cursor height', () => {
    for (const z of [-500, 0, 1400, 2800, 5000]) {
      expect(place('panel', 2000, z)).toMatchObject({ status: 'ok', rect: { x: 1700, z: 0, width: 600, height: 2800 }, snapZ: 'anchor' });
    }
    expect(place('panel', 2000, 1400, [], { facade: { width: 4200, height: 2500 } }).rect.height).toBe(2500);
  });

  it('starts at the anchor of the brick type', () => {
    expect(place('upperCabinet', 2000, 200, [], { height: null })).toMatchObject({ rect: { z: 1460, height: 1340 }, snapZ: 'anchor' });
    expect(place('openUnit', 2000, 1500, [], { height: null })).toMatchObject({ rect: { z: 0, height: 2800 }, snapZ: 'anchor' });
    expect(place('countertop', 2000, 850, run('lowerCabinet', 600, 5), { height: null })).toMatchObject({
      status: 'ok',
      rect: { x: 1700, z: 820, width: 600, height: 1980 },
      snapZ: 'support',
    });
  });

  it('stays floor to ceiling in free mode', () => {
    expect(place('panel', 2000.4, 900, [], { free: true })).toMatchObject({
      status: 'ok',
      rect: { x: 1700, z: 0, width: 600, height: 2800 },
      snapX: 'free',
      snapZ: 'free',
      guides: [],
    });
  });

  it('is blocked when nothing is left above the support', () => {
    const p = place('countertop', 3900, 2700, [brick('panel', 3600)], { height: null });
    expect(p).toMatchObject({ status: 'blocked', reason: 'No room above' });
    expect(Object.values(p.rect).every(Number.isFinite)).toBe(true);
  });

  it('seats and slides like any other brick', () => {
    // over the lambri of the shipped example a panel brick mounts in front of it
    const boxes = collectObstacles(exampleModel());
    expect(resolvePlacement(input('panel', 2000, 1400, boxes))).toMatchObject({ status: 'ok', rect: { x: 1700, height: 2800 }, standoff: 18 });
    // overlapping an existing panel brick without the cursor on it, the ghost slides off it
    expect(place('panel', 3500, 1400, [brick('panel', 3600)])).toMatchObject({ status: 'ok', rect: { x: 3000 }, standoff: 0, snapX: 'contact' });
  });
});

describe('resolvePlacement: free mode', () => {
  it('rounds to 1 mm, ignores anchors and emits no guides', () => {
    const p = place('lowerCabinet', 1437.4, 743.3, [TALL], { free: true });
    expect(p).toEqual({
      status: 'ok',
      rect: { x: 1137, z: 333, width: 600, height: 820 },
      standoff: 0,
      snapX: 'free',
      snapZ: 'free',
      guides: [],
      clearance: { left: 537, right: 2463 },
    });
  });

  it('still stays inside the façade and out of other bricks', () => {
    expect(place('lowerCabinet', 100, -50, [], { free: true })).toMatchObject({
      status: 'ok',
      rect: { x: 0, z: 0 },
      snapX: 'facadeEdge',
      snapZ: 'facadeEdge',
    });
    expect(place('lowerCabinet', 707, 410, [TALL], { free: true })).toMatchObject({ status: 'ok', rect: { x: 600, z: 0 }, snapX: 'contact' });
    expect(place('lowerCabinet', 300, 410, run('lowerCabinet', 0, 7), { free: true })).toMatchObject({ status: 'blocked', reason: NO_SPACE });
  });
});

describe('resolvePlacement: façade bounds', () => {
  it('clamps a cursor outside the façade back onto the wall', () => {
    expect(place('lowerCabinet', -5000, -5000)).toMatchObject({
      status: 'ok',
      rect: { x: 0, z: 0, width: 600, height: 820 },
      snapX: 'facadeEdge',
      snapZ: 'facadeEdge',
    });
    const far = place('lowerCabinet', 9000, 9000);
    expect(far).toMatchObject({ status: 'ok', rect: { x: 3600, z: 1980 }, snapX: 'facadeEdge', snapZ: 'facadeEdge' });
    expect(far.guides).toEqual([
      { axis: 'x', at: 4200, kind: 'facadeEdge' },
      { axis: 'z', at: 2800, kind: 'facadeEdge' },
    ]);
    // outside, next to a full-height obstacle: nearest free run, not a blocked ghost
    expect(place('lowerCabinet', -400, 300, [TALL])).toMatchObject({ status: 'ok', rect: { x: 600 }, snapX: 'contact' });
    // the largest finite coordinates still give a finite rect, snapped or free
    for (const free of [false, true]) {
      expect(place('lowerCabinet', 1e300, -1e300, [], { free }).rect).toEqual({ x: 3600, z: 0, width: 600, height: 820 });
      expect(place('openUnit', -Number.MAX_VALUE, Number.MAX_VALUE, [], { free }).rect).toEqual({ x: 0, z: 2000, width: 800, height: 800 });
    }
  });

  it('blocks a ghost wider or taller than the wall with a finite rect', () => {
    const wide = place('lowerCabinet', 2000, 400, [], { width: 5000 });
    expect(wide).toMatchObject({ status: 'blocked', reason: 'Wider than the wall', rect: { x: 0, z: 0, width: 5000, height: 820 } });
    const tall = place('tallCabinet', 2000, 400, [], { facade: { width: 4200, height: 2000 } });
    expect(tall).toMatchObject({ status: 'blocked', reason: 'Taller than the wall', rect: { x: 1700, z: 0 } });
    // exactly as wide as the wall is fine
    expect(place('countertop', 2000, 850, [], { width: 4200 })).toMatchObject({ status: 'ok', rect: { x: 0, width: 4200 } });
  });

  it('answers malformed input with a blocked, finite placement instead of throwing', () => {
    const bad: Array<Partial<PlacementInput>> = [
      { cursor: { x: NaN, y: 0 } },
      { cursor: { x: 0, y: Infinity } },
      { width: 0 },
      { width: -600 },
      { width: NaN },
      { height: 0 },
      { height: -1 },
      { depth: 0 },
      { depth: Infinity },
      { facade: { width: NaN, height: 2800 } },
    ];
    for (const over of bad) {
      const p = place('lowerCabinet', 2000, 400, [TALL], over);
      expect(p.status).toBe('blocked');
      expect(p.reason).toBeTruthy();
      expect([...Object.values(p.rect), p.standoff].every(Number.isFinite)).toBe(true);
    }
  });
});

describe('resolvePlacement: slide, fit and seat', () => {
  it('reports the free run around the ghost on an empty wall and between touching neighbours', () => {
    expect(place('lowerCabinet', 2000, 400).clearance).toEqual({ left: 1700, right: 1900 });
    const p = place('lowerCabinet', 900, 400, [TALL, brick('lowerCabinet', 1200)]);
    expect(p).toMatchObject({ status: 'ok', rect: { x: 600 }, snapX: 'contact', clearance: { left: 0, right: 0 } });
  });

  it('is blocked on a full row and leaves a finite rect to draw', () => {
    const row = run('lowerCabinet', 0, 7);
    for (const x of [-100, 300, 2100, 4199, 6000]) {
      const p = place('lowerCabinet', x, 400, row);
      expect(p).toMatchObject({ status: 'blocked', reason: NO_SPACE, clearance: { left: 0, right: 0 } });
      expect(Object.values(p.rect).every(Number.isFinite)).toBe(true);
    }
    // the row above is free
    expect(place('upperCabinet', 2100, 1800, row).status).toBe('ok');
  });

  it('keeps the ghost under the cursor when its free run is wide enough', () => {
    // lowers at 0..600 and 1500..2100: the 900 mm gap holds the ghost at either end
    const boxes = [brick('lowerCabinet', 0), brick('lowerCabinet', 1500)];
    expect(place('lowerCabinet', 700, 400, boxes, { pxPerMm: 100 })).toMatchObject({ status: 'ok', rect: { x: 600 }, snapX: 'contact' });
    expect(place('lowerCabinet', 1400, 400, boxes, { pxPerMm: 100 })).toMatchObject({ status: 'ok', rect: { x: 900 }, snapX: 'contact' });
  });

  it('goes to the nearest run that is wide enough, at its nearer end; a tie goes right', () => {
    const one = [brick('lowerCabinet', 1700)];
    expect(place('lowerCabinet', 1900, 400, one)).toMatchObject({ status: 'ok', rect: { x: 1100 } });
    expect(place('lowerCabinet', 2100, 400, one)).toMatchObject({ status: 'ok', rect: { x: 2300 } });
    expect(place('lowerCabinet', 2000, 400, one)).toMatchObject({ status: 'ok', rect: { x: 2300 }, clearance: { left: 0, right: 1300 } });
    // the left run (0..400) is nearer but too narrow
    expect(place('lowerCabinet', 500, 400, [brick('lowerCabinet', 400, { width: 1200 })], { allowFit: false })).toMatchObject({
      status: 'ok',
      rect: { x: 1600 },
    });
  });

  it('fits only when allowed and only down to the minimum width of the brick', () => {
    // a lower at 0..600, a gap of the given width, then 2400 mm of lowers
    const gap = (width: number): Box[] => [brick('lowerCabinet', 0), ...run('lowerCabinet', 600 + width, 2, { width: 1200 })];
    const full = (width: number): Box[] => [...gap(width), solid('rest', 3000 + width, 4200, 0, 2800, 300, false)];

    expect(place('lowerCabinet', 700, 400, full(300))).toMatchObject({ status: 'fit', rect: { x: 600, width: 300 } });
    expect(place('lowerCabinet', 700, 400, full(599))).toMatchObject({ status: 'fit', rect: { x: 600, width: 599 } });
    expect(place('lowerCabinet', 700, 400, full(299))).toMatchObject({ status: 'blocked', reason: NO_SPACE });
    expect(place('lowerCabinet', 700, 400, full(300), { allowFit: false })).toMatchObject({ status: 'blocked', reason: NO_SPACE });
    // without fitting, the ghost moves on to a run that takes it whole
    expect(place('lowerCabinet', 700, 400, gap(300), { allowFit: false })).toMatchObject({ status: 'ok', rect: { x: 3300, width: 600 } });
    // a gap of exactly the ghost width is a plain 'ok'
    expect(place('lowerCabinet', 700, 400, full(600))).toMatchObject({ status: 'ok', rect: { x: 600, width: 600 } });
  });

  it('mounts in front of a skin brick under the cursor and treats it as a neighbour otherwise', () => {
    expect(place('upperCabinet', 3900, 1800, REFERENCE)).toMatchObject({
      status: 'ok',
      rect: { x: 3600, z: 1460, width: 600, height: 720 },
      standoff: 18,
      snapX: 'contact',
    });
    expect(place('upperCabinet', 3590, 1800, REFERENCE)).toMatchObject({ status: 'blocked', reason: NO_SPACE });
    // a lower slides off its occupied neighbours onto the panel under the cursor
    expect(place('lowerCabinet', 3650, 400, REFERENCE)).toMatchObject({ status: 'ok', rect: { x: 3600 }, standoff: 18 });
  });

  it('treats a cursor beside the wall as its nearest point on the wall', () => {
    // past the right edge the ghost stays seated on the end panel instead of jumping back off it
    const panel = [brick('panel', 3600)];
    const on = place('lowerCabinet', 4200, 400, panel);
    expect(on).toMatchObject({ status: 'ok', rect: { x: 3600 }, standoff: 18 });
    expect(place('lowerCabinet', 4205, 400, panel)).toEqual(on);
    expect(place('lowerCabinet', 9000, 400, panel)).toEqual(on);
    // left of the wall a worktop still finds the unit at the wall's end, and a narrow end gap still fits
    expect(place('countertop', -300, 2200, [TALL])).toMatchObject({ status: 'ok', rect: { x: 0, z: 2180 }, snapZ: 'support' });
    const row = [...run('lowerCabinet', 300, 6), brick('lowerCabinet', 3900, { width: 300 })];
    expect(place('lowerCabinet', -50, 400, row)).toMatchObject({ status: 'fit', rect: { x: 0, width: 300 } });
  });

  it('re-seats after sliding: off the lambri the standoff drops to 0, on it the seat is kept', () => {
    const lambri = solid('lambri', 0, 1000, 0, 2800, 18, true);
    const seated = brick('lowerCabinet', 400, { standoff: 18 });
    const p = place('lowerCabinet', 700, 300, [lambri, seated]);
    expect(p).toMatchObject({ status: 'ok', rect: { x: 1000, width: 600 }, standoff: 0, snapX: 'contact', clearance: { left: 0, right: 2600 } });
    // a ghost on the bare wall treats the lambri as an obstacle and slides away from it
    expect(place('lowerCabinet', 1300, 300, [lambri, brick('lowerCabinet', 1000)])).toMatchObject({ status: 'ok', rect: { x: 1600 }, standoff: 0 });
    // a seated ghost that slides along the lambri stays seated
    expect(place('lowerCabinet', 1250, 300, [solid('lambri', 0, 1010, 0, 2800, 18, true), brick('lowerCabinet', 1010)])).toMatchObject({
      status: 'ok',
      rect: { x: 410 },
      standoff: 18,
    });
  });

  it('is blocked when the slot it slid to collides at its new seat', () => {
    const lambri = solid('lambri', 0, 1000, 0, 2800, 18, true);
    const seated = brick('lowerCabinet', 400, { standoff: 18 });
    // a cabinet simply mounts on the panel brick it slid to; a skin cannot, so it is in the way
    expect(place('lowerCabinet', 700, 300, [lambri, seated, brick('panel', 1000)])).toMatchObject({ status: 'ok', rect: { x: 1000 }, standoff: 18 });
    const p = place('panel', 700, 1400, [lambri, brick('panel', 400, { standoff: 18 }), brick('panel', 1000)]);
    expect(p).toMatchObject({ status: 'blocked', reason: NO_SPACE });
  });

  it('drops the seat of a skin brick the ghost slid away from', () => {
    const boxes = [brick('panel', 0, { width: 1000 }), brick('lowerCabinet', 400, { standoff: 18 })];
    for (const x of [700, 1100]) {
      expect(place('lowerCabinet', x, 300, boxes)).toMatchObject({ status: 'ok', rect: { x: 1000 }, standoff: 0 });
    }
    const wall = [brick('panel', 1800), brick('lowerCabinet', 1800, { standoff: 18 }), brick('lowerCabinet', 1200), brick('tallCabinet', 2400)];
    expect(place('lowerCabinet', 2100, 300, wall)).toMatchObject({ status: 'ok', rect: { x: 3000 }, standoff: 0 });
    // the next panel seats it again
    const panels = [brick('panel', 1800), brick('panel', 2400), brick('lowerCabinet', 1800, { standoff: 18 })];
    expect(place('lowerCabinet', 2100, 300, panels)).toMatchObject({ status: 'ok', rect: { x: 2400 }, standoff: 18 });
  });

  it('seats a neighbour slot on the wall skin behind it, never behind the brick it continues', () => {
    const slot = slotRect({ x: 600, z: 0, width: 600, height: 820 }, 'right', { width: 600, height: 820 });
    expect(slot).toEqual({ x: 1200, z: 0, width: 600, height: 820 });
    const lambri = solid('lambri', 1200, 3000, 0, 2800, 18, true);
    expect(slotStandoff(slot, 0, [lambri])).toBe(18);
    expect(slotStandoff(slot, 30, [lambri])).toBe(30);
    expect(slotStandoff(slot, 18, [])).toBe(18);
    expect(slotStandoff(slot, 0, [brick('panel', 1200)])).toBe(0);
  });

  it('puts a dragged brick back where it is: every brick of the reference wall is a fixed point', () => {
    REFERENCE.forEach((self, k) => {
      const others = REFERENCE.filter((b) => b !== self);
      const rect = { x: self.x0, z: self.z0, width: self.x1 - self.x0, height: self.z1 - self.z0 };
      const p = place(REFERENCE_TYPES[k], rect.x + rect.width / 2, rect.z + rect.height / 2, others, { allowFit: false });
      expect(p).toMatchObject({ status: 'ok', rect, standoff: 0 });
    });
  });
});

describe('resolvePlacement: a skin never seats on a skin brick', () => {
  it('slides a panel beside the panel brick under the cursor instead of mounting in front of it', () => {
    // end panel at 3600..4200: wherever the cursor is over it, the ghost takes the slot on its left
    const end = [brick('panel', 3600)];
    for (const x of [3600, 3700, 3900, 4100, 4200, 4500]) {
      const p = place('panel', x, 1400, end);
      expect(p).toMatchObject({ status: 'ok', rect: { x: 3000, z: 0, width: 600, height: 2800 }, standoff: 0, snapX: 'contact' });
      expect(p.clearance).toEqual({ left: 3000, right: 0 });
      expect(p.guides).toContainEqual({ axis: 'x', at: 3600, kind: 'contact' });
    }
    // mid-wall it goes to the nearer side, a tie to the right
    const mid = [brick('panel', 1800)];
    expect(place('panel', 1900, 1400, mid)).toMatchObject({ status: 'ok', rect: { x: 1200 }, standoff: 0 });
    expect(place('panel', 2300, 1400, mid)).toMatchObject({ status: 'ok', rect: { x: 2400 }, standoff: 0 });
    expect(place('panel', 2100, 1400, mid)).toMatchObject({ status: 'ok', rect: { x: 2400 }, standoff: 0 });
    // free placement and a ghost of another thickness follow the same rule
    expect(place('panel', 2000.4, 900, mid, { free: true })).toMatchObject({ status: 'ok', rect: { x: 1200 }, standoff: 0, snapX: 'contact' });
    expect(place('panel', 1900, 1400, mid, { depth: 40 })).toMatchObject({ status: 'ok', rect: { x: 1200 }, standoff: 0 });
    expect(place('panel', 1900, 1400, [brick('panel', 1800, { depth: 40 })])).toMatchObject({ status: 'ok', rect: { x: 1200 }, standoff: 0 });
  });

  it('keeps seating on lambri, but not on a panel brick that is seated there', () => {
    // a panel brick at 1700..2300 in front of the lambri of the shipped example: y -36..-18
    const boxes = [...collectObstacles(exampleModel()), brick('panel', 1700, { standoff: 18 })];
    const p = resolvePlacement(input('panel', 2000, 1400, boxes));
    expect(p).toMatchObject({ status: 'ok', rect: { x: 2300, width: 600, height: 2800 }, standoff: 18, snapX: 'contact' });
    expect(hits(p.rect, yOf(18, 18), boxes)).toBe(false);
    // a cabinet over the same panel brick mounts in front of both skins
    expect(resolvePlacement(input('lowerCabinet', 2000, 300, boxes))).toMatchObject({ status: 'ok', rect: { x: 1700 }, standoff: 36 });
  });

  it('still mounts every other brick in front of the panel brick under the cursor', () => {
    const end = [brick('panel', 3600)];
    expect(place('lowerCabinet', 3900, 400, end)).toMatchObject({
      status: 'ok',
      rect: { x: 3600, z: 0, width: 600, height: 820 },
      standoff: 18,
    });
    const others = BLOCK_CATALOG.filter((d) => !d.skin);
    expect(others).toHaveLength(7);
    for (const d of others) {
      const p = place(d.type, 3900, 1400, end);
      expect(p).toMatchObject({ status: 'ok', standoff: 18 });
      expect(p.rect.x + p.rect.width).toBe(4200);
    }
  });

  it('is blocked on a wall fully clad with panel bricks, and finds the one slot that is left', () => {
    const full = run('panel', 0, 7);
    for (const x of [-100, 300, 2100, 4199, 6000]) {
      for (const over of [{}, { free: true }, { allowFit: false }, { depth: 40 }]) {
        const p = place('panel', x, 1400, full, over);
        expect(p).toMatchObject({ status: 'blocked', reason: NO_SPACE, standoff: 0, clearance: { left: 0, right: 0 } });
        expect(Object.values(p.rect).every(Number.isFinite)).toBe(true);
      }
    }
    // cabinets still stand in front of the cladding
    expect(place('lowerCabinet', 2100, 400, full)).toMatchObject({ status: 'ok', rect: { x: 1800 }, standoff: 18 });

    const six = run('panel', 0, 6);
    expect(place('panel', 300, 1400, six)).toMatchObject({ status: 'ok', rect: { x: 3600, width: 600 }, standoff: 0 });
    // a 300 mm gap takes a fitted panel under the cursor; from over a panel there is no slot of the ghost width
    const gap = [...six, brick('panel', 3900, { width: 300 })];
    expect(place('panel', 3700, 1400, gap)).toMatchObject({ status: 'fit', rect: { x: 3600, width: 300 }, standoff: 0 });
    expect(place('panel', 300, 1400, gap)).toMatchObject({ status: 'blocked', reason: NO_SPACE, standoff: 0 });
  });

  it('never leaves a panel ghost over a panel brick, whatever the cursor, thickness or mode', () => {
    // a bare wall with panel bricks of two thicknesses and a cabinet seated on one of them
    const wall = [
      brick('panel', 600),
      brick('panel', 1200, { depth: 30 }),
      brick('panel', 3000, { width: 450 }),
      brick('lowerCabinet', 600, { standoff: 18 }),
    ];
    const skins = wall.filter((b) => b.seat);
    expect(skins).toHaveLength(3);
    const problems: string[] = [];
    let legal = 0;
    let slid = 0;
    for (const depth of [8, 18, 40]) {
      for (const free of [false, true]) {
        for (const allowFit of [false, true]) {
          for (let x = -200; x <= 4400; x += 37) {
            const p = place('panel', x, 1400, wall, { depth, free, allowFit });
            const tag = `depth=${depth} free=${free} fit=${allowFit} x=${x} -> ${p.status} ${JSON.stringify(p.rect)} s=${p.standoff}`;
            if (p.standoff !== 0) problems.push(`seated: ${tag}`);
            if (p.status === 'blocked') continue;
            legal++;
            const r = p.rect;
            if (skins.some((b) => Math.min(r.x + r.width, b.x1) - Math.max(r.x, b.x0) > 1e-6)) problems.push(`over a skin: ${tag}`);
            if (hits(r, yOf(0, depth), wall)) problems.push(`collides: ${tag}`);
            if (skins.some((b) => x >= b.x0 && x <= b.x1)) slid++;
          }
        }
      }
    }
    expect(problems.slice(0, 10)).toEqual([]);
    expect(legal).toBeGreaterThan(1000);
    // cursors over a panel brick are part of the sample
    expect(slid).toBeGreaterThan(300);
  });
});

describe('resolvePlacement: totality on a furnished wall', () => {
  /** Lambri on the left third, a deep beam, bricks on and off the lambri, a skin brick and a 150 mm gap. */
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
  const cursors: Array<[number, number]> = [];
  for (let x = -400; x <= 4600; x += 97) for (let z = -300; z <= 3100; z += 113) cursors.push([x, z]);

  it('uses a fixture that is itself collision-free', () => {
    for (const a of FURNISHED) for (const b of FURNISHED) if (a !== b) expect(boxesCollide(a, b)).toBe(false);
  });

  it('returns a finite rect everywhere, and a legal one whenever the status is ok or fit', () => {
    const problems: string[] = [];
    const seen = { ok: 0, fit: 0, blocked: 0 };
    const seated = new Set<number>();
    for (const d of BLOCK_CATALOG) {
      for (const free of [false, true]) {
        for (const allowFit of [false, true]) {
          for (const [x, z] of cursors) {
            const i = input(d.type, x, z, FURNISHED, { free, allowFit });
            const p = resolvePlacement(i);
            const tag = `${d.type} @ (${x}, ${z}) free=${free} fit=${allowFit} -> ${p.status} ${JSON.stringify(p.rect)} s=${p.standoff}`;
            seen[p.status]++;
            const r = p.rect;
            const numbers = [r.x, r.z, r.width, r.height, p.standoff, p.clearance.left, p.clearance.right, ...p.guides.map((g) => g.at)];
            if (!numbers.every(Number.isFinite)) problems.push(`not finite: ${tag}`);
            if (p.standoff < 0 || p.clearance.left < 0 || p.clearance.right < 0) problems.push(`negative: ${tag}`);
            if (p.status === 'blocked') {
              if (!p.reason) problems.push(`no reason: ${tag}`);
              continue;
            }
            seated.add(p.standoff);
            if (p.reason !== undefined) problems.push(`reason on a legal placement: ${tag}`);
            if (!(r.width > 0 && r.height > 0)) problems.push(`empty: ${tag}`);
            if (r.x < 0 || r.z < 0 || r.x + r.width > FACADE.width + 1e-6 || r.z + r.height > FACADE.height + 1e-6) problems.push(`outside: ${tag}`);
            if (hits(r, yOf(p.standoff, i.depth), FURNISHED)) problems.push(`collides: ${tag}`);
            // a skin ghost seats on the lambri only: skin bricks are obstacles to it
            const seats = d.skin ? FURNISHED.filter((b) => b.kind === 'solid') : FURNISHED;
            const cx = Math.min(Math.max(x, 0), FACADE.width);
            const under = cx >= r.x - 1e-6 && cx <= r.x + r.width + 1e-6;
            if (p.standoff !== seatStandoff(r, under ? cx : null, seats)) problems.push(`wrong seat: ${tag}`);
            if (p.standoff > seatStandoff(r, null, seats)) problems.push(`seat without a skin behind it: ${tag}`);
            if (i.height !== null && r.height !== i.height) problems.push(`height changed: ${tag}`);
            if (p.status === 'ok' && r.width !== i.width) problems.push(`width changed: ${tag}`);
            if (p.status === 'fit' && !(allowFit && r.width < i.width && r.width >= d.width.min)) problems.push(`bad fit: ${tag}`);
            // the reported clearance is real: the rect can move that far and no further
            const y = yOf(p.standoff, i.depth);
            const { left, right } = p.clearance;
            if (hits({ ...r, x: r.x - left, width: r.width + left + right }, y, FURNISHED)) problems.push(`clearance too large: ${tag}`);
            if (r.x - left > 1e-6 && !hits({ ...r, x: r.x - left - 1, width: 1 }, y, FURNISHED)) problems.push(`left clearance too small: ${tag}`);
            if (r.x + r.width + right < FACADE.width - 1e-6 && !hits({ ...r, x: r.x + r.width + right, width: 1 }, y, FURNISHED)) {
              problems.push(`right clearance too small: ${tag}`);
            }
          }
        }
      }
    }
    expect(problems.slice(0, 10)).toEqual([]);
    expect(problems).toHaveLength(0);
    // the sample is not vacuous: all outcomes and both seats occur
    expect(seen.ok).toBeGreaterThan(1000);
    expect(seen.fit).toBeGreaterThan(10);
    expect(seen.blocked).toBeGreaterThan(10);
    expect([...seated].sort((a, b) => a - b)).toEqual([0, 18]);
  });

  it('is deterministic', () => {
    for (const d of BLOCK_CATALOG) {
      for (const [x, z] of cursors.filter((_, k) => k % 7 === 0)) {
        const i = input(d.type, x, z, FURNISHED);
        expect(resolvePlacement(i)).toEqual(resolvePlacement(i));
      }
    }
  });

  it('never reports a full row while a slot of the ghost width exists on it (reference wall)', () => {
    // Every edge of the reference wall and every default width is a multiple of 50, so a
    // 50 mm scan finds any slot that exists.
    const problems: string[] = [];
    let blocked = 0;
    for (const d of BLOCK_CATALOG) {
      for (const allowFit of [false, true]) {
        for (const [x, z] of cursors.filter((_, k) => k % 2 === 0)) {
          const i = input(d.type, x, z, REFERENCE, { allowFit });
          const p = resolvePlacement(i);
          if (p.status !== 'blocked') {
            if (hits(p.rect, yOf(p.standoff, i.depth), REFERENCE)) problems.push(`collides: ${d.type} @ (${x}, ${z})`);
            continue;
          }
          blocked++;
          if (p.reason !== NO_SPACE) problems.push(`unexpected reason ${p.reason}: ${d.type} @ (${x}, ${z})`);
          for (let sx = 0; sx + i.width <= FACADE.width; sx += 50) {
            if (!hits({ ...p.rect, x: sx, width: i.width }, yOf(p.standoff, i.depth), REFERENCE)) {
              problems.push(`blocked although x = ${sx} is free: ${d.type} @ (${x}, ${z}) fit=${allowFit}`);
              break;
            }
          }
        }
      }
    }
    expect(problems.slice(0, 10)).toEqual([]);
    expect(blocked).toBeGreaterThan(50);
  });
});

describe('neighbourSlot', () => {
  const size = { width: 600, height: 820 };
  const y = yOf(0, 580);
  const of: Rect = { x: 600, z: 0, width: 600, height: 820 };

  it('is the adjacent slot on each side', () => {
    expect(neighbourSlot(of, 'right', size, y, [], FACADE)).toEqual({ x: 1200, z: 0, width: 600, height: 820 });
    expect(neighbourSlot(of, 'left', size, y, [], FACADE)).toEqual({ x: 0, z: 0, width: 600, height: 820 });
    expect(neighbourSlot(of, 'up', size, y, [], FACADE)).toEqual({ x: 600, z: 820, width: 600, height: 820 });
  });

  it('uses the size of the new brick, bottoms and left edges aligned', () => {
    const upper = { width: 900, height: 720 };
    expect(neighbourSlot(of, 'right', upper, y, [], FACADE)).toEqual({ x: 1200, z: 0, width: 900, height: 720 });
    expect(neighbourSlot(of, 'left', upper, y, [], FACADE)).toBeNull(); // 600 - 900 < 0
    expect(neighbourSlot({ ...of, x: 1000 }, 'left', upper, y, [], FACADE)).toEqual({ x: 100, z: 0, width: 900, height: 720 });
    expect(neighbourSlot(of, 'up', upper, y, [], FACADE)).toEqual({ x: 600, z: 820, width: 900, height: 720 });
  });

  it('chains a row to the end of the wall and then stops', () => {
    const boxes: Box[] = [brick('lowerCabinet', 600)];
    let last = of;
    const xs: number[] = [];
    for (;;) {
      const next = neighbourSlot(last, 'right', size, y, boxes, FACADE);
      if (!next) break;
      xs.push(next.x);
      boxes.push(asBox(next, y));
      last = next;
    }
    expect(xs).toEqual([1200, 1800, 2400, 3000, 3600]);
    expect(neighbourSlot(last, 'left', size, y, boxes, FACADE)).toBeNull();
  });

  it('is null outside the façade', () => {
    expect(neighbourSlot({ ...of, x: 0 }, 'left', size, y, [], FACADE)).toBeNull();
    expect(neighbourSlot({ ...of, x: 3601 }, 'right', size, y, [], FACADE)).toBeNull();
    expect(neighbourSlot({ ...of, x: 3000 }, 'right', size, y, [], FACADE)).toEqual({ x: 3600, z: 0, width: 600, height: 820 });
    expect(neighbourSlot({ x: 0, z: 0, width: 600, height: 2180 }, 'up', size, y, [], FACADE)).toBeNull();
  });

  it('is null when occupied; a touching brick is no obstacle', () => {
    expect(neighbourSlot(of, 'right', size, y, [brick('lowerCabinet', 600), brick('lowerCabinet', 1500)], FACADE)).toBeNull();
    expect(neighbourSlot(of, 'right', size, y, [brick('lowerCabinet', 600), brick('lowerCabinet', 1800)], FACADE)).not.toBeNull();
    expect(neighbourSlot(of, 'up', size, y, [brick('upperCabinet', 600)], FACADE)).toBeNull(); // 820..1640 meets 1460..2180
    expect(neighbourSlot(of, 'up', { width: 600, height: 640 }, y, [brick('upperCabinet', 600)], FACADE)).not.toBeNull();
  });

  it('judges collisions at the depth range of the row', () => {
    const panel = [brick('panel', 1200)];
    expect(neighbourSlot(of, 'right', size, y, panel, FACADE)).toBeNull();
    expect(neighbourSlot(of, 'right', size, yOf(18, 580), panel, FACADE)).toEqual({ x: 1200, z: 0, width: 600, height: 820 });
  });

  it('is null for a size that is not positive and finite', () => {
    for (const bad of [{ width: 0, height: 820 }, { width: 600, height: -1 }, { width: NaN, height: 820 }]) {
      expect(neighbourSlot(of, 'right', bad, y, [], FACADE)).toBeNull();
    }
  });
});

describe('resizeRect', () => {
  const lower = def('lowerCabinet');
  const rect: Rect = { x: 600, z: 0, width: 600, height: 820 };
  const ctx = (boxes: readonly Box[] = [], over: Partial<Parameters<typeof resizeRect>[3]> = {}) => ({
    def: lower,
    y: yOf(0, 580),
    boxes,
    facade: FACADE,
    pxPerMm: 0.2,
    free: false,
    ...over,
  });

  it('snaps the right edge to the grid, to contact, and stops at the neighbour (acceptance)', () => {
    const boxes = [brick('lowerCabinet', 1500)];
    expect(resizeRect(rect, 'right', 1337, ctx(boxes))).toEqual({ x: 600, z: 0, width: 750, height: 820 });
    expect(resizeRect(rect, 'right', 1480, ctx(boxes))).toEqual({ x: 600, z: 0, width: 900, height: 820 });
    expect(resizeRect(rect, 'right', 1700, ctx(boxes))).toEqual({ x: 600, z: 0, width: 900, height: 820 });
  });

  it('is not held back by bricks behind the moving edge', () => {
    const boxes = [TALL, brick('lowerCabinet', 1500), brick('lowerCabinet', 2100)];
    expect(resizeRect(rect, 'right', 1337, ctx(boxes)).width).toBe(750);
    expect(resizeRect({ ...rect, x: 900 }, 'left', 760, ctx(boxes))).toEqual({ x: 750, z: 0, width: 750, height: 820 });
    expect(resizeRect({ ...rect, x: 900 }, 'left', 100, ctx(boxes))).toEqual({ x: 600, z: 0, width: 900, height: 820 });
  });

  it('snaps to the façade edge and aligns with bricks on other rows', () => {
    const end: Rect = { x: 3000, z: 0, width: 600, height: 820 };
    expect(resizeRect(end, 'right', 4150, ctx()).width).toBe(1200);
    expect(resizeRect(end, 'right', 4100, ctx()).width).toBe(1100);
    // the upper at 900..1560 shares no height with the lower: its edges are alignment targets only
    const upper = [brick('upperCabinet', 900, { width: 660 })];
    expect(resizeRect(rect, 'right', 1530, ctx(upper)).width).toBe(960);
    expect(resizeRect(rect, 'right', 1500, ctx(upper)).width).toBe(900);
    expect(resizeRect({ ...rect, x: 1200 }, 'left', 930, ctx(upper))).toEqual({ x: 900, z: 0, width: 900, height: 820 });
  });

  it('returns the same rect when the edge does not move', () => {
    expect(resizeRect(rect, 'right', 1210, ctx())).toBe(rect);
    expect(resizeRect(rect, 'left', 580, ctx([TALL]))).toBe(rect); // already in contact
    expect(resizeRect(rect, 'top', 815, ctx())).toBe(rect);
    expect(resizeRect(rect, 'right', NaN, ctx())).toBe(rect);
  });

  it('keeps the size inside the catalog range', () => {
    expect(resizeRect(rect, 'right', 700, ctx()).width).toBe(300);
    expect(resizeRect(rect, 'right', -900, ctx()).width).toBe(300);
    expect(resizeRect(rect, 'right', 2500, ctx()).width).toBe(1200);
    expect(resizeRect(rect, 'top', 300, ctx()).height).toBe(500);
    expect(resizeRect(rect, 'top', 1300, ctx()).height).toBe(1000);
    expect(resizeRect(rect, 'left', 1100, ctx())).toEqual({ x: 900, z: 0, width: 300, height: 820 });
  });

  it('moves the left edge and keeps the right one', () => {
    expect(resizeRect(rect, 'left', 712, ctx())).toEqual({ x: 700, z: 0, width: 500, height: 820 });
    expect(resizeRect(rect, 'left', 60, ctx())).toEqual({ x: 0, z: 0, width: 1200, height: 820 }); // façade edge
    expect(resizeRect(rect, 'left', -500, ctx())).toEqual({ x: 0, z: 0, width: 1200, height: 820 });
    const narrow = [brick('lowerCabinet', 0, { width: 300 })];
    expect(resizeRect(rect, 'left', 330, ctx(narrow))).toEqual({ x: 300, z: 0, width: 900, height: 820 }); // contact
    expect(resizeRect(rect, 'left', 100, ctx(narrow))).toEqual({ x: 300, z: 0, width: 900, height: 820 }); // stopped
  });

  it('snaps the top edge to datums and brick levels, and stops under a brick above', () => {
    expect(resizeRect(rect, 'top', 850, ctx())).toEqual({ x: 600, z: 0, width: 600, height: 860 });
    expect(resizeRect(rect, 'top', 940, ctx([brick('shelf', 3000, { z: 950 })]))).toEqual({ x: 600, z: 0, width: 600, height: 950 });
    expect(resizeRect(rect, 'top', 930, ctx())).toEqual({ x: 600, z: 0, width: 600, height: 950 }); // grid

    const open: Rect = { x: 600, z: 0, width: 800, height: 800 };
    const o = ctx([brick('upperCabinet', 900)], { def: def('openUnit'), y: yOf(0, 300) });
    expect(resizeRect(open, 'top', 1400, o).height).toBe(1460); // contact with the underside
    expect(resizeRect(open, 'top', 2000, o).height).toBe(1460); // stopped
    // an upper that is not above the brick does not stop it
    expect(resizeRect(open, 'top', 2000, { ...o, boxes: [brick('upperCabinet', 1400)] }).height).toBe(2000);
    expect(resizeRect(open, 'top', 2790, { ...o, boxes: [] }).height).toBe(2700); // 2800 snaps, the range caps at 2700
  });

  it('moves the bottom edge of an unanchored brick', () => {
    const open: Rect = { x: 600, z: 400, width: 800, height: 800 };
    const o = ctx([], { def: def('openUnit'), y: yOf(0, 300) });
    expect(resizeRect(open, 'bottom', 130, o)).toEqual({ x: 600, z: 100, width: 800, height: 1100 }); // datum 100
    expect(resizeRect(open, 'bottom', -50, o)).toEqual({ x: 600, z: 0, width: 800, height: 1200 }); // floor
    expect(resizeRect(open, 'bottom', 1100, o)).toEqual({ x: 600, z: 900, width: 800, height: 300 }); // minimum height
    const onLower = { ...o, boxes: [brick('lowerCabinet', 600, { height: 300 })] };
    expect(resizeRect(open, 'bottom', 100, onLower)).toEqual({ x: 600, z: 300, width: 800, height: 900 });
  });

  it('ignores obstacles on other rows and at other depths', () => {
    expect(resizeRect(rect, 'right', 1800, ctx([brick('upperCabinet', 1300)])).width).toBe(1200);
    expect(resizeRect(rect, 'right', 1800, ctx([brick('panel', 1300)])).width).toBe(700);
    expect(resizeRect(rect, 'right', 1800, ctx([brick('panel', 1300)], { y: yOf(18, 580) })).width).toBe(1200);
    // a non-brick solid stops the edge but is not a snap target
    const box = solid('niche', 1480, 1700, 0, 500, 300, false);
    expect(resizeRect(rect, 'right', 1440, ctx([box])).width).toBe(850);
    expect(resizeRect(rect, 'right', 1500, ctx([box])).width).toBe(880);
  });

  it('follows the cursor to the millimetre when free', () => {
    const boxes = [brick('lowerCabinet', 1500)];
    expect(resizeRect(rect, 'right', 1337.4, ctx(boxes, { free: true })).width).toBe(737);
    expect(resizeRect(rect, 'right', 1493, ctx(boxes, { free: true })).width).toBe(893);
    expect(resizeRect(rect, 'right', 1600, ctx(boxes, { free: true })).width).toBe(900);
  });

  it('uses a tighter radius when zoomed in', () => {
    const boxes = [brick('lowerCabinet', 1500)];
    expect(resizeRect(rect, 'right', 1480, ctx(boxes, { pxPerMm: 100 })).width).toBe(900); // grid 1500
    expect(resizeRect(rect, 'right', 1470, ctx(boxes, { pxPerMm: 100 })).width).toBe(850);
    expect(resizeRect(rect, 'right', 1470, ctx(boxes, { pxPerMm: 0.2 })).width).toBe(900);
  });

  it('works without a catalog entry: any positive size', () => {
    expect(resizeRect(rect, 'right', 100, ctx([], { def: undefined }))).toEqual({ x: 600, z: 0, width: 1, height: 820 });
    expect(resizeRect(rect, 'right', 9000, ctx([], { def: undefined })).width).toBe(3600);
  });

  it('leaves a rect alone that cannot be made legal on that edge', () => {
    // 200 mm wide (below the minimum) with a neighbour 200 mm away: neither 300 nor more fits
    const stuck: Rect = { x: 600, z: 0, width: 200, height: 820 };
    expect(resizeRect(stuck, 'right', 1000, ctx([brick('lowerCabinet', 800)]))).toBe(stuck);
  });
});

describe('nudgeRect', () => {
  const y = yOf(0, 580);
  const rect: Rect = { x: 600, z: 0, width: 600, height: 820 };

  it('steps until it touches the neighbour, then stays (acceptance)', () => {
    const boxes = [brick('lowerCabinet', 1300)];
    const a = nudgeRect(rect, 50, 0, y, boxes, FACADE);
    expect(a).toEqual({ x: 650, z: 0, width: 600, height: 820 });
    const b = nudgeRect(a, 50, 0, y, boxes, FACADE);
    expect(b.x).toBe(700);
    expect(nudgeRect(b, 50, 0, y, boxes, FACADE)).toBe(b);
    expect(nudgeRect(b, 1, 0, y, boxes, FACADE)).toBe(b);
    expect(nudgeRect(b, -1, 0, y, boxes, FACADE).x).toBe(699);
  });

  it('closes a gap smaller than the step and stops flush', () => {
    expect(nudgeRect({ ...rect, x: 620 }, 50, 0, y, [brick('lowerCabinet', 1250)], FACADE).x).toBe(650);
    expect(nudgeRect({ ...rect, x: 620 }, -50, 0, y, [TALL], FACADE).x).toBe(600);
    expect(nudgeRect({ ...rect, x: 20 }, -50, 0, y, [], FACADE).x).toBe(0);
    expect(nudgeRect({ ...rect, x: 3580 }, 50, 0, y, [], FACADE).x).toBe(3600);
  });

  it('stops at the façade edges', () => {
    const left = { ...rect, x: 0 };
    expect(nudgeRect(left, -50, 0, y, [], FACADE)).toBe(left);
    expect(nudgeRect(rect, 0, -50, y, [], FACADE)).toBe(rect);
    const top = { ...rect, z: 1980 };
    expect(nudgeRect(top, 0, 50, y, [], FACADE)).toBe(top);
    expect(nudgeRect({ ...rect, z: 1960 }, 0, 50, y, [], FACADE).z).toBe(1980);
  });

  it('moves vertically up to the brick above and down onto the brick below', () => {
    const boxes = [brick('upperCabinet', 600), brick('lowerCabinet', 600, { height: 500 })];
    const open: Rect = { x: 600, z: 600, width: 600, height: 800 };
    expect(nudgeRect(open, 0, 50, y, boxes, FACADE).z).toBe(650);
    expect(nudgeRect({ ...open, z: 650 }, 0, 50, y, boxes, FACADE).z).toBe(660); // 660 + 800 = 1460
    expect(nudgeRect(open, 0, -50, y, boxes, FACADE).z).toBe(550);
    expect(nudgeRect({ ...open, z: 520 }, 0, -50, y, boxes, FACADE).z).toBe(500);
    const resting = { ...open, z: 500 };
    expect(nudgeRect(resting, 0, -50, y, boxes, FACADE)).toBe(resting);
  });

  it('does not jump over a thin obstacle', () => {
    const fin = solid('fin', 1210, 1220, 0, 2800, 300, false);
    expect(nudgeRect(rect, 50, 0, y, [fin], FACADE).x).toBe(610);
    expect(nudgeRect(rect, 500, 0, y, [fin], FACADE).x).toBe(610);
  });

  it('ignores boxes on other rows and at other depths', () => {
    expect(nudgeRect(rect, 50, 0, y, [brick('upperCabinet', 1200)], FACADE).x).toBe(650);
    expect(nudgeRect(rect, 50, 0, y, [brick('panel', 1200)], FACADE)).toBe(rect);
    expect(nudgeRect(rect, 50, 0, yOf(18, 580), [brick('panel', 1200)], FACADE).x).toBe(650);
  });

  it('moves on both axes at once, x first', () => {
    expect(nudgeRect(rect, 50, 50, y, [], FACADE)).toEqual({ x: 650, z: 50, width: 600, height: 820 });
    // x is blocked, z is not
    expect(nudgeRect(rect, 50, 50, y, [brick('lowerCabinet', 1200, { height: 1000 })], FACADE)).toEqual({ x: 600, z: 50, width: 600, height: 820 });
    // after the x step the rect is under a brick that was beside it: z is blocked
    expect(nudgeRect(rect, 50, 50, y, [brick('openUnit', 1200, { z: 820 })], FACADE)).toEqual({ x: 650, z: 0, width: 600, height: 820 });
  });

  it('never ends in a collision, whatever the step', () => {
    const boxes = REFERENCE.slice(1); // without the tall unit
    for (const start of REFERENCE.slice(2)) {
      const others = boxes.filter((b) => b !== start);
      const r0: Rect = { x: start.x0, z: start.z0, width: start.x1 - start.x0, height: start.z1 - start.z0 };
      const yr = { y0: start.y0, y1: start.y1 };
      for (const [dx, dz] of [[50, 0], [-50, 0], [0, 50], [0, -50], [1, 0], [-1, 1], [700, 0], [-5000, 0], [0, 5000], [333, -333]]) {
        const r = nudgeRect(r0, dx, dz, yr, others, FACADE);
        expect(hits(r, yr, others)).toBe(false);
        expect(r.x).toBeGreaterThanOrEqual(0);
        expect(r.z).toBeGreaterThanOrEqual(0);
        expect(r.x + r.width).toBeLessThanOrEqual(4200);
        expect(r.z + r.height).toBeLessThanOrEqual(2800);
      }
    }
  });

  it('treats a zero or non-finite step as no move', () => {
    expect(nudgeRect(rect, 0, 0, y, [], FACADE)).toBe(rect);
    expect(nudgeRect(rect, NaN, Infinity, y, [], FACADE)).toBe(rect);
  });
});

describe('intersectFacadePlane', () => {
  const s = 1 / Math.sqrt(3);

  it('finds the façade-local point under an isometric ray (acceptance)', () => {
    const p = intersectFacadePlane({ x: 1300, y: -300, z: 800 }, { x: -s, y: s, z: -s }, { x: 0, y: 0, z: 0 })!;
    expect(p.x).toBeCloseTo(1000, 6);
    expect(p.y).toBeCloseTo(500, 6);
  });

  it('is null for a ray parallel to the wall', () => {
    expect(intersectFacadePlane({ x: 0, y: -300, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 })).toBeNull();
    expect(intersectFacadePlane({ x: 0, y: -300, z: 0 }, { x: 0.6, y: 0, z: -0.8 }, { x: 0, y: 0, z: 0 })).toBeNull();
    expect(intersectFacadePlane({ x: 0, y: -300, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 })).toBeNull();
  });

  it('is null when the wall is behind the ray', () => {
    expect(intersectFacadePlane({ x: 0, y: -300, z: 0 }, { x: 0, y: -1, z: 0 }, { x: 0, y: 0, z: 0 })).toBeNull();
  });

  it('subtracts the façade origin and does not need a unit direction', () => {
    const origin = { x: 500, y: 100, z: 300 };
    expect(intersectFacadePlane({ x: 2500, y: -900, z: 1300 }, { x: 0, y: 1, z: 0 }, origin)).toEqual({ x: 2000, y: 1000 });
    expect(intersectFacadePlane({ x: 2500, y: -900, z: 1300 }, { x: 0, y: 250, z: 0 }, origin)).toEqual({ x: 2000, y: 1000 });
    // from behind the wall, looking out
    expect(intersectFacadePlane({ x: 2500, y: 600, z: 1300 }, { x: 1, y: -1, z: 0 }, origin)).toEqual({ x: 2500, y: 1000 });
    // starting on the wall
    expect(intersectFacadePlane({ x: 700, y: 100, z: 300 }, { x: 0, y: 1, z: 0 }, origin)).toEqual({ x: 200, y: 0 });
  });
});

describe('bricks the wall no longer fits', () => {
  it('leaves the top edge of a ceiling-high panel on a tall wall alone until it is dragged into the range', () => {
    const rect: Rect = { x: 1800, z: 0, width: 600, height: 3000 };
    const facade = { width: 4200, height: 3000 };
    const drag = (raw: number, free: boolean): Rect =>
      resizeRect(rect, 'top', raw, { def: def('panel'), y: yOf(0, 18), boxes: [], facade, pxPerMm: 0.2, free });
    for (const free of [false, true]) {
      for (const raw of [3200, 3025, 3000, 2990, 2900, 2830]) expect(drag(raw, free)).toBe(rect);
      expect(drag(2800, free).height).toBe(2800);
      expect(drag(2600, free).height).toBe(2600);
    }
  });

  it('nudges a brick outside the wall back flush with the edge in one step', () => {
    const nudge = (x: number, dx: number): number =>
      nudgeRect({ x, z: 0, width: 600, height: 820 }, dx, 0, yOf(0, 580), [], { width: 4000, height: 2800 }).x;
    expect(nudge(3600, -50)).toBe(3400);
    expect(nudge(-130, 1)).toBe(0);
    expect(nudge(3600, 50)).toBe(3600);
    expect(nudge(1000, 50)).toBe(1050);
  });

  it('reaches every 50 mm width beside a neighbour in the split-view zoom', () => {
    const rect: Rect = { x: 600, z: 0, width: 600, height: 820 };
    const width = (raw: number): number =>
      resizeRect(rect, 'right', raw, { def: def('lowerCabinet'), y: yOf(0, 580), boxes: [brick('lowerCabinet', 1500)], facade: FACADE, pxPerMm: 0.09, free: false }).width;
    expect([1250, 1300, 1350, 1400, 1430, 1500].map(width)).toEqual([650, 700, 750, 800, 900, 900]);
  });
});
