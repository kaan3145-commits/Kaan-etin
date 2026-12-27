import { describe, expect, it } from 'vitest';
import { cloneBlockRegion, createBlockRegion, createDocument, createPanelSystemRegion } from '../model/factory';
import { firstFacade } from '../model/query';
import type { BlockRegion, Facade } from '../model/types';
import { getBlockDef } from './catalog';
import { blockBox, blockBoxes, blockRect, boxesCollide, validateBlocks } from './geometry';
import type { Box } from './types';

/** Empty 4200 x 2800 façade carrying the given bricks. */
function wall(...blocks: BlockRegion[]): Facade {
  const facade = firstFacade(createDocument({ facade: { width: 4200, height: 2800 } }));
  facade.regions.push(...blocks);
  return facade;
}
const FID = 'fac_test';
const lower = (x: number, opts: Parameters<typeof createBlockRegion>[3] = {}) =>
  createBlockRegion(FID, 'lowerCabinet', { x, z: 0, width: 600, height: 820 }, opts);
const panel = (x: number, width = 600) => createBlockRegion(FID, 'panel', { x, z: 0, width, height: null });
const box = (x0: number, x1: number, over: Partial<Box> = {}): Box => ({
  id: `b${x0}`,
  kind: 'block',
  x0,
  x1,
  z0: 0,
  z1: 820,
  y0: -580,
  y1: 0,
  seat: false,
  ...over,
});

describe('createBlockRegion', () => {
  it('snapshots the catalog defaults', () => {
    const r = createBlockRegion(FID, 'lowerCabinet', { x: 600, z: 0, width: 600, height: 820 });
    expect(r).toMatchObject({
      kind: 'region',
      source: 'block',
      parentId: FID,
      name: 'Lower cabinet',
      rev: 0,
      semantic: 'cabinet',
      material: 'mat_white_lacquer',
      visible: true,
      pattern: null,
      extrude: { type: 'extrude', thickness: 580, standoff: 0 },
      block: {
        type: 'lowerCabinet',
        x: 600,
        z: 0,
        width: 600,
        height: 820,
        frontMaterial: 'mat_oak',
        params: { plinth: 100, shelves: 1, doors: 0 },
      },
      provenance: { width: 'assumed', height: 'assumed', thickness: 'assumed', standoff: 'derived' },
    });
    expect(r.id).toMatch(/^reg_/);
    expect(r.extrude.id).toMatch(/^fea_/);
    // the snapshot does not alias the catalog
    r.block.params.shelves = 5;
    expect(getBlockDef('lowerCabinet')!.params.shelves.def).toBe(1);
  });

  it('gives every brick its own ids', () => {
    const a = lower(0);
    const b = lower(600);
    expect(a.id).not.toBe(b.id);
    expect(a.extrude.id).not.toBe(b.extrude.id);
  });

  it('applies the options', () => {
    const r = createBlockRegion(FID, 'lowerCabinet', { x: 0, z: 0, width: 900, height: 900 }, {
      depth: 600,
      standoff: 18,
      material: 'mat_anthracite',
      frontMaterial: null,
      params: { shelves: 3, bogus: 9, toString: 1, plinth: NaN },
      name: 'Sink base',
    });
    expect(r.name).toBe('Sink base');
    expect(r.material).toBe('mat_anthracite');
    expect(r.extrude).toMatchObject({ thickness: 600, standoff: 18 });
    expect(r.block.frontMaterial).toBeNull();
    // only the definition's own keys are stored, non-finite values fall back to the default
    expect(r.block.params).toEqual({ plinth: 100, shelves: 3, doors: 0 });
  });

  it('a wall panel defaults to ceiling height and has no front material', () => {
    const r = panel(3600);
    expect(r.block.height).toBeNull();
    expect(r.extrude.thickness).toBe(18);
    expect(r.material).toBe('mat_oak');
    expect(r.block.frontMaterial).toBeNull();
    expect(r.semantic).toBe('panel');
    expect(r.block.params).toEqual({ joint: 3 });
  });

  it('keeps an unknown type as a plain box', () => {
    const r = createBlockRegion(FID, 'acme.unknown', { x: 0, z: 0, width: 500, height: 500 }, { params: { a: 1 } });
    expect(r).toMatchObject({ name: 'acme.unknown', semantic: 'generic', extrude: { thickness: 18, standoff: 0 } });
    expect(r.block).toEqual({ type: 'acme.unknown', x: 0, z: 0, width: 500, height: 500, frontMaterial: null, params: { a: 1 } });
  });

  it('rounds away float noise', () => {
    const r = createBlockRegion(FID, 'lowerCabinet', { x: 0.1 + 0.2, z: 0, width: 600.0000000004, height: 820 });
    expect(r.block.x).toBe(0.3);
    expect(r.block.width).toBe(600);
  });
});

describe('cloneBlockRegion', () => {
  const src = createBlockRegion(FID, 'lowerCabinet', { x: 600, z: 0, width: 900, height: 820 }, {
    standoff: 18,
    material: 'mat_anthracite',
    frontMaterial: 'mat_walnut',
    params: { shelves: 2 },
    name: 'Base',
  });

  it('copies the settings to a new position with fresh ids', () => {
    const c = cloneBlockRegion(src, { x: 1500, z: 0 });
    expect(c.id).not.toBe(src.id);
    expect(c.extrude.id).not.toBe(src.extrude.id);
    expect(c).toEqual({
      ...src,
      id: c.id,
      extrude: { ...src.extrude, id: c.extrude.id },
      block: { ...src.block, x: 1500 },
    });
  });

  it('does not share mutable state with the source', () => {
    const c = cloneBlockRegion(src, { x: 1500, z: 0 });
    c.block.params.shelves = 6;
    c.provenance!.width = 'measured';
    expect(src.block.params.shelves).toBe(2);
    expect(src.provenance!.width).toBe('assumed');
  });

  it('takes an optional new size, including a ceiling-high one', () => {
    expect(cloneBlockRegion(src, { x: 0, z: 100, width: 450 }).block).toMatchObject({ x: 0, z: 100, width: 450, height: 820 });
    expect(cloneBlockRegion(src, { x: 0, z: 0, height: 700 }).block).toMatchObject({ width: 900, height: 700 });
    expect(cloneBlockRegion(src, { x: 0, z: 0, height: null }).block.height).toBeNull();
    expect(cloneBlockRegion(panel(0), { x: 600, z: 0 }).block.height).toBeNull();
  });

  it('starts at revision 0 and is visible', () => {
    const c = cloneBlockRegion({ ...src, rev: 7, visible: false }, { x: 0, z: 0 });
    expect(c.rev).toBe(0);
    expect(c.visible).toBe(true);
  });
});

describe('blockRect / blockBox', () => {
  it('resolves a null height up to the ceiling', () => {
    expect(blockRect(panel(3600), 2800)).toEqual({ x: 3600, z: 0, width: 600, height: 2800 });
    const raised = createBlockRegion(FID, 'panel', { x: 0, z: 100, width: 600, height: null });
    expect(blockRect(raised, 2800)).toEqual({ x: 0, z: 100, width: 600, height: 2700 });
    expect(blockRect(lower(600), 2800)).toEqual({ x: 600, z: 0, width: 600, height: 820 });
  });

  it('spans the nominal box towards the viewer', () => {
    const r = lower(600);
    expect(blockBox(r, 2800)).toEqual({ id: r.id, kind: 'block', x0: 600, x1: 1200, z0: 0, z1: 820, y0: -580, y1: 0, seat: false });
    expect(blockBox(lower(600, { standoff: 18 }), 2800)).toMatchObject({ y0: -598, y1: -18 });
    const upper = createBlockRegion(FID, 'upperCabinet', { x: 0, z: 1460, width: 600, height: 720 });
    expect(blockBox(upper, 2800)).toMatchObject({ z0: 1460, z1: 2180, y0: -340, y1: 0 });
  });

  it('only skins are seats', () => {
    expect(blockBox(panel(0), 2800)).toMatchObject({ z1: 2800, y0: -18, y1: 0, seat: true });
    expect(blockBox(lower(0), 2800).seat).toBe(false);
    const unknown = createBlockRegion(FID, 'acme.unknown', { x: 0, z: 0, width: 500, height: 500 });
    expect(blockBox(unknown, 2800).seat).toBe(false);
  });
});

describe('boxesCollide', () => {
  it('touching boxes on one row are legal', () => {
    expect(boxesCollide(box(0, 600), box(600, 1200))).toBe(false);
    expect(boxesCollide(box(600, 1200), box(0, 600))).toBe(false);
  });

  it('a 1 mm overlap collides', () => {
    expect(boxesCollide(box(0, 600), box(599, 1199))).toBe(true);
    expect(boxesCollide(box(599, 1199), box(0, 600))).toBe(true);
  });

  it('a cabinet seated in front of a panel does not collide with it', () => {
    const skin = box(0, 600, { z1: 2800, y0: -18, y1: 0, seat: true });
    expect(boxesCollide(skin, box(0, 600, { y0: -598, y1: -18 }))).toBe(false);
    expect(boxesCollide(skin, box(0, 600))).toBe(true);
  });

  it('needs an overlap on all three axes', () => {
    const upper = box(0, 600, { z0: 820, z1: 1540 });
    expect(boxesCollide(box(0, 600), upper)).toBe(false);
    expect(boxesCollide(box(0, 600), { ...upper, z0: 819 })).toBe(true);
    expect(boxesCollide(box(0, 600), box(100, 200, { z0: 100, z1: 200, y0: -300, y1: -200 }))).toBe(true);
  });

  it('ignores overlaps up to the tolerance', () => {
    expect(boxesCollide(box(0, 600), box(600 - 1e-7, 1200))).toBe(false);
    expect(boxesCollide(box(0, 600), box(600 - 1e-5, 1200))).toBe(true);
    expect(boxesCollide(box(0, 600), box(599, 1199), 2)).toBe(false);
  });
});

describe('blockBoxes', () => {
  it('lists every brick in document order, hidden ones included, and nothing else', () => {
    const a = lower(0);
    const hidden = { ...lower(600), visible: false };
    const p = panel(3600);
    const facade = wall(a, hidden, p);
    facade.regions.splice(1, 0, createPanelSystemRegion(facade.id));
    expect(blockBoxes(facade).map((b) => b.id)).toEqual([a.id, hidden.id, p.id]);
    expect(blockBoxes(facade)[2]).toMatchObject({ x0: 3600, x1: 4200, z0: 0, z1: 2800, seat: true });
    expect(blockBoxes(facade, new Set([hidden.id])).map((b) => b.id)).toEqual([a.id, p.id]);
    expect(blockBoxes(wall())).toEqual([]);
  });
});

describe('validateBlocks', () => {
  const ids = (f: Facade) => f.regions.map((r) => r.id);

  it('accepts a legal row of touching bricks', () => {
    const f = wall(lower(0), lower(600), lower(1200), panel(3600));
    expect(validateBlocks(f, ids(f))).toBeNull();
  });

  it('rejects an overlap on the same row', () => {
    const f = wall(lower(0), lower(300));
    expect(validateBlocks(f, [f.regions[1].id])).toMatch(/overlap/i);
    expect(validateBlocks(f, [f.regions[0].id])).toMatch(/overlap/i);
  });

  it('a hidden brick still occupies its place', () => {
    const f = wall({ ...lower(0), visible: false }, lower(300));
    expect(validateBlocks(f, [f.regions[1].id])).toMatch(/overlap/i);
  });

  it('a cabinet seated on a panel brick is legal, the same cabinet at standoff 0 is not', () => {
    const seated = wall(panel(0), lower(0, { standoff: 18 }));
    expect(validateBlocks(seated, ids(seated))).toBeNull();
    const clashing = wall(panel(0), lower(0));
    expect(validateBlocks(clashing, ids(clashing))).toMatch(/overlap/i);
  });

  it('accepts the reference wall and a countertop over the lower run', () => {
    const xs = [600, 1200, 1800, 2400, 3000];
    const f = wall(
      createBlockRegion(FID, 'tallCabinet', { x: 0, z: 0, width: 600, height: 2180 }),
      panel(3600),
      ...xs.map((x) => lower(x)),
      ...xs.map((x) => createBlockRegion(FID, 'upperCabinet', { x, z: 1460, width: 600, height: 720 })),
    );
    expect(f.regions).toHaveLength(12);
    expect(validateBlocks(f, ids(f))).toBeNull();

    // over the cabinets (600..3600) the worktop is free; its front is 20 mm beyond the doors
    const top = createBlockRegion(FID, 'countertop', { x: 600, z: 820, width: 3000, height: 40 });
    f.regions.push(top);
    expect(blockBox(top, f.height)).toMatchObject({ x0: 600, x1: 3600, z0: 820, z1: 860, y0: -600, y1: 0 });
    expect(validateBlocks(f, ids(f))).toBeNull();

    // run on to the façade edge at standoff 0 it would pass through the end panel (y −18..0)
    top.block.width = 3600;
    expect(validateBlocks(f, [top.id])).toBe('Countertop overlaps Wall panel.');
  });

  it('stacked bricks may touch', () => {
    const upper = createBlockRegion(FID, 'upperCabinet', { x: 0, z: 1460, width: 600, height: 720 });
    const top = createBlockRegion(FID, 'countertop', { x: 0, z: 820, width: 600, height: 40 });
    const f = wall(lower(0), top, upper);
    expect(validateBlocks(f, ids(f))).toBeNull();
  });

  it('only checks the listed bricks', () => {
    const bad = lower(4000); // sticks out on the right
    const f = wall(bad, lower(0));
    expect(validateBlocks(f, [f.regions[1].id])).toBeNull();
    expect(validateBlocks(f, [bad.id])).toMatch(/beyond the façade/);
    expect(validateBlocks(f, [])).toBeNull();
  });

  it('ignores ids that are not bricks of the façade', () => {
    const f = wall(lower(0));
    f.regions.push(createPanelSystemRegion(f.id));
    expect(validateBlocks(f, [...ids(f), 'reg_missing'])).toBeNull();
  });

  it('rejects non-finite and non-positive sizes', () => {
    const cases: Array<(r: BlockRegion) => void> = [
      (r) => (r.block.width = 0),
      (r) => (r.block.width = -600),
      (r) => (r.block.width = NaN),
      (r) => (r.block.height = 0),
      (r) => (r.block.height = Infinity),
      (r) => (r.block.x = NaN),
      (r) => (r.block.z = -Infinity),
      (r) => (r.extrude.thickness = 0),
      (r) => (r.extrude.thickness = NaN),
      (r) => (r.extrude.standoff = NaN),
      (r) => (r.extrude.standoff = -5),
    ];
    for (const mutate of cases) {
      const r = lower(0);
      mutate(r);
      expect(validateBlocks(wall(r), [r.id]), JSON.stringify([r.block, r.extrude])).toMatch(/finite|positive|negative/);
    }
    // a ceiling-high brick that starts at the ceiling has no height left
    const p = createBlockRegion(FID, 'panel', { x: 0, z: 2800, width: 600, height: null });
    expect(validateBlocks(wall(p), [p.id])).toMatch(/positive/);
  });

  it('holds known types to the catalog ranges', () => {
    const check = (rect: { width: number; height: number }, depth?: number) => {
      const r = createBlockRegion(FID, 'lowerCabinet', { x: 0, z: 0, ...rect }, { depth });
      return validateBlocks(wall(r), [r.id]);
    };
    expect(check({ width: 300, height: 500 }, 300)).toBeNull();
    expect(check({ width: 1200, height: 1000 }, 650)).toBeNull();
    expect(check({ width: 299, height: 820 })).toMatch(/width 299 mm is outside the allowed 300–1200 mm/);
    expect(check({ width: 1201, height: 820 })).toMatch(/width/);
    expect(check({ width: 600, height: 499 })).toMatch(/height 499 mm/);
    expect(check({ width: 600, height: 1001 })).toMatch(/height/);
    expect(check({ width: 600, height: 820 }, 299)).toMatch(/depth 299 mm/);
    expect(check({ width: 600, height: 820 }, 651)).toMatch(/depth/);
    // values within 1e-6 of a limit pass (set directly: the factory would round them away)
    const edge = lower(0);
    edge.block.width = 300 - 1e-7;
    expect(validateBlocks(wall(edge), [edge.id])).toBeNull();
    edge.block.width = 300 - 1e-5;
    expect(validateBlocks(wall(edge), [edge.id])).toMatch(/width/);
  });

  it('does not range-check unknown types but keeps the other rules', () => {
    const odd = (x: number, width: number) => createBlockRegion(FID, 'acme.unknown', { x, z: 0, width, height: 5 }, { depth: 3 });
    const ok = odd(0, 4200);
    expect(validateBlocks(wall(ok), [ok.id])).toBeNull();
    const wide = odd(0, 4300);
    expect(validateBlocks(wall(wide), [wide.id])).toMatch(/beyond the façade/);
    const f = wall(odd(0, 100), odd(50, 100));
    expect(validateBlocks(f, ids(f))).toMatch(/overlap/i);
    const flat = odd(0, 100);
    flat.block.height = 0;
    expect(validateBlocks(wall(flat), [flat.id])).toMatch(/positive/);
  });

  it('keeps bricks inside the façade within 1e-6', () => {
    const at = (x: number, z = 0) => {
      const r = createBlockRegion(FID, 'lowerCabinet', { x, z, width: 600, height: 820 });
      r.block.x = x; // bypass the factory rounding
      return validateBlocks(wall(r), [r.id]);
    };
    expect(at(0)).toBeNull();
    expect(at(3600)).toBeNull();
    expect(at(3600 + 1e-7)).toBeNull();
    expect(at(-1e-7)).toBeNull();
    expect(at(3601)).toMatch(/beyond the façade/);
    expect(at(-1)).toMatch(/beyond the façade/);
    expect(at(0, 1981)).toMatch(/beyond the façade/);
    expect(at(0, -1)).toMatch(/beyond the façade/);
    expect(at(0, 1980)).toBeNull();
  });

  it('a ceiling-high panel follows the façade, an explicit height does not', () => {
    const tallWall = (r: BlockRegion) => {
      const f = wall(r);
      f.height = 3000;
      return validateBlocks(f, [r.id]);
    };
    expect(tallWall(panel(0))).toBeNull();
    const fixed = createBlockRegion(FID, 'panel', { x: 0, z: 0, width: 600, height: 3000 });
    expect(tallWall(fixed)).toMatch(/height 3000 mm is outside the allowed 100–2800 mm/);
    // null on a brick that is not ceiling-high by definition is still held to its range
    const cabinet = createBlockRegion(FID, 'lowerCabinet', { x: 0, z: 0, width: 600, height: null });
    expect(tallWall(cabinet)).toMatch(/height 3000 mm/);
  });

  it('reports the first problem of the first listed brick, deterministically', () => {
    const f = wall(lower(0), lower(300), lower(4000));
    const all = ids(f);
    expect(validateBlocks(f, all)).toBe(validateBlocks(f, all));
    expect(validateBlocks(f, all)).toBe('Lower cabinet overlaps Lower cabinet.');
    expect(validateBlocks(f, [all[2], all[0]])).toBe('Lower cabinet extends beyond the façade.');
  });

  it('does not change the façade', () => {
    const f = wall(lower(0), lower(300));
    const before = JSON.stringify(f);
    validateBlocks(f, ids(f));
    blockBoxes(f);
    expect(JSON.stringify(f)).toBe(before);
  });
});

describe('cloneBlockRegion provenance', () => {
  it('never presents a copy as measured', () => {
    const src = createBlockRegion(FID, 'lowerCabinet', { x: 0, z: 0, width: 600, height: 820 });
    src.provenance = { ...src.provenance, width: 'measured', thickness: 'measured' };
    expect(cloneBlockRegion(src, { x: 600, z: 0 }).provenance).toEqual({
      width: 'assumed',
      height: 'assumed',
      thickness: 'assumed',
      standoff: 'derived',
    });
    expect(src.provenance.width).toBe('measured');
  });
});
