import { describe, expect, it } from 'vitest';
import { blockBox } from '../blocks/geometry';
import { createWallPanelingExample } from '../examples/wallPaneling';
import { createBlockRegion, createDocument, createPanelSystemRegion, createSketchRegion } from '../model/factory';
import { firstFacade } from '../model/query';
import type { BlockRegion, KadDocument, Region } from '../model/types';
import { applyOp, rectangleOp, setPattern } from '../ops/operations';
import { regenerate, regenerateFacade, type FacadeModel, type Solid } from './regenerate';

/** Empty 4200 x 2800 document; regions are pushed straight in so invalid states can be built too. */
function wallDoc(...regions: Region[]): KadDocument {
  const doc = createDocument({ facade: { width: 4200, height: 2800 } });
  const facade = firstFacade(doc);
  for (const r of regions) facade.regions.push({ ...r, parentId: facade.id } as Region);
  return doc;
}
const model = (doc: KadDocument): FacadeModel => regenerateFacade(doc, firstFacade(doc));
const build = (...regions: Region[]): FacadeModel => model(wallDoc(...regions));

const FID = 'fac_test';
type Opts = Parameters<typeof createBlockRegion>[3];
const lower = (x: number, opts: Opts = {}, width = 600) => createBlockRegion(FID, 'lowerCabinet', { x, z: 0, width, height: 820 }, opts);
const upper = (x: number) => createBlockRegion(FID, 'upperCabinet', { x, z: 1460, width: 600, height: 720 });
const tall = (x: number) => createBlockRegion(FID, 'tallCabinet', { x, z: 0, width: 600, height: 2180 });
const panel = (x: number, width = 600) => createBlockRegion(FID, 'panel', { x, z: 0, width, height: null });

const solid = (m: FacadeModel, id: string): Solid => {
  const s = m.solids.find((x) => x.id === id);
  if (!s) throw new Error(`no solid ${id}`);
  return s;
};
const xs = (s: Solid) => [s.bbox.min.x, s.bbox.max.x];
const zs = (s: Solid) => [s.bbox.min.z, s.bbox.max.z];
const ys = (s: Solid) => [s.bbox.min.y, s.bbox.max.y];
const codes = (m: FacadeModel) => m.issues.map((i) => i.code);

describe('regenerate: lower cabinet 600 x 820 x 580 at x = 600', () => {
  const r = lower(600);
  const m = build(r);
  const id = r.id;

  it('derives exactly the eight catalog parts, in emit order', () => {
    expect(m.solids.map((s) => s.id)).toEqual(
      ['back', 'side-l', 'side-r', 'bottom', 'top', 'shelf-1', 'kick', 'door-1'].map((k) => `${id}/${k}/0`),
    );
    expect(m.issues).toEqual([]);
  });

  it('places every part at its exact position', () => {
    const at = (key: string) => solid(m, `${id}/${key}/0`);
    expect([xs(at('back')), zs(at('back')), ys(at('back'))]).toEqual([[618, 1182], [118, 802], [-8, 0]]);
    expect([xs(at('side-l')), zs(at('side-l')), ys(at('side-l'))]).toEqual([[600, 618], [100, 820], [-560, 0]]);
    expect([xs(at('side-r')), zs(at('side-r')), ys(at('side-r'))]).toEqual([[1182, 1200], [100, 820], [-560, 0]]);
    expect([xs(at('bottom')), zs(at('bottom')), ys(at('bottom'))]).toEqual([[618, 1182], [100, 118], [-560, 0]]);
    expect([xs(at('top')), zs(at('top')), ys(at('top'))]).toEqual([[618, 1182], [802, 820], [-560, 0]]);
    expect([xs(at('shelf-1')), zs(at('shelf-1')), ys(at('shelf-1'))]).toEqual([[618, 1182], [451, 469], [-540, -8]]);
    expect([xs(at('kick')), zs(at('kick')), ys(at('kick'))]).toEqual([[600, 1200], [0, 100], [-510, -492]]);
    expect([xs(at('door-1')), zs(at('door-1')), ys(at('door-1'))]).toEqual([[601.5, 1198.5], [101.5, 818.5], [-580, -562]]);
  });

  it('keeps every part inside the nominal box', () => {
    for (const s of m.solids) {
      expect(s.bbox.min.x).toBeGreaterThanOrEqual(600);
      expect(s.bbox.max.x).toBeLessThanOrEqual(1200);
      expect(s.bbox.min.z).toBeGreaterThanOrEqual(0);
      expect(s.bbox.max.z).toBeLessThanOrEqual(820);
      expect(s.bbox.min.y).toBeGreaterThanOrEqual(-580);
      expect(s.bbox.max.y).toBeLessThanOrEqual(0);
    }
  });

  it('describes each solid: ids, feature chain, thickness, standoff, material and part', () => {
    const door = solid(m, `${id}/door-1/0`);
    expect(door).toMatchObject({
      facadeId: m.facade.id,
      regionId: id,
      faceId: `${id}/door-1`,
      featureIds: [r.extrude.id],
      instance: 0,
      semantic: 'cabinet',
      thickness: 18,
      standoff: 562,
      y0: -580,
      y1: -562,
      part: { key: 'door-1', role: 'door', name: 'Door', show: true, t: 'd' },
    });
    expect(door.material.id).toBe('mat_oak');
    expect(door.panelIndex).toBeUndefined();
    expect(door.volume).toBe(597 * 717 * 18);
    expect(door.mesh.indices.length / 3).toBe(12);

    const shelf = solid(m, `${id}/shelf-1/0`);
    expect(shelf).toMatchObject({ thickness: 532, standoff: 8, part: { key: 'shelf-1', role: 'shelf', name: 'Shelf', show: false, t: 'z' } });
    expect(shelf.material.id).toBe('mat_white_lacquer');
    expect(solid(m, `${id}/side-l/0`).part).toEqual({ key: 'side-l', role: 'side', name: 'Side', show: false, t: 'x' });
    expect(solid(m, `${id}/kick/0`).part).toMatchObject({ role: 'kick', show: true, t: 'd' });
    // only the fronts take the front material
    expect(m.solids.filter((s) => s.material.id === 'mat_oak').map((s) => s.part!.key)).toEqual(['door-1']);
  });

  it('lists one face per part', () => {
    expect(m.faces.map((f) => f.id)).toEqual(m.solids.map((s) => s.faceId));
    const door = m.faces.find((f) => f.key === 'door-1')!;
    expect(door).toMatchObject({ id: `${id}/door-1`, regionId: id, boundarySegments: [], area: 597 * 717, semantic: 'cabinet', material: 'mat_oak' });
    expect(door.polygon).toEqual([
      { x: 601.5, y: 101.5 },
      { x: 1198.5, y: 101.5 },
      { x: 1198.5, y: 818.5 },
      { x: 601.5, y: 818.5 },
    ]);
    expect(m.faces.find((f) => f.key === 'back')!.material).toBe('mat_white_lacquer');
  });

  it('reports the brick with its nominal box', () => {
    expect(m.blocks).toEqual([
      {
        regionId: id,
        type: 'lowerCabinet',
        known: true,
        box: { id, kind: 'block', x0: 600, x1: 1200, z0: 0, z1: 820, y0: -580, y1: 0, seat: false },
        solidIds: m.solids.map((s) => s.id),
      },
    ]);
  });

  it('is deterministic', () => {
    const doc = wallDoc(r);
    expect(model(doc)).toEqual(model(doc));
    expect(regenerate(doc)).toEqual(regenerate(doc));
  });
});

describe('regenerate: brick variants', () => {
  it('neighbouring cabinets leave a 3 mm joint between their doors', () => {
    const a = lower(600);
    const b = lower(1200);
    const m = build(a, b);
    expect(solid(m, `${a.id}/door-1/0`).bbox.max.x).toBe(1198.5);
    expect(solid(m, `${b.id}/door-1/0`).bbox.min.x).toBe(1201.5);
    expect(m.solids).toHaveLength(16);
    expect(m.issues).toEqual([]);
  });

  it('a 900 mm cabinet gets two doors', () => {
    const r = lower(0, {}, 900);
    const m = build(r);
    expect(xs(solid(m, `${r.id}/door-1/0`))).toEqual([1.5, 448.5]);
    expect(xs(solid(m, `${r.id}/door-2/0`))).toEqual([451.5, 898.5]);
    expect(m.solids).toHaveLength(9);
  });

  it('a drawer unit has three fronts and no shelf', () => {
    const r = createBlockRegion(FID, 'drawerUnit', { x: 0, z: 0, width: 600, height: 820 });
    const m = build(r);
    expect(m.solids.map((s) => s.part!.key)).toEqual(['back', 'side-l', 'side-r', 'bottom', 'top', 'kick', 'drawer-1', 'drawer-2', 'drawer-3']);
    expect([1, 2, 3].map((k) => zs(solid(m, `${r.id}/drawer-${k}/0`)))).toEqual([[101.5, 338.5], [341.5, 578.5], [581.5, 818.5]]);
    expect(solid(m, `${r.id}/drawer-2/0`).material.id).toBe('mat_oak');
  });

  it('an upper cabinet hangs at 1460 with two shelves and no kick', () => {
    const r = upper(0);
    const m = build(r);
    expect(m.solids.map((s) => s.part!.key)).toEqual(['back', 'side-l', 'side-r', 'bottom', 'top', 'shelf-1', 'shelf-2', 'door-1']);
    expect(zs(solid(m, `${r.id}/side-l/0`))).toEqual([1460, 2180]);
    expect(zs(solid(m, `${r.id}/shelf-1/0`))).toEqual([1460 + 234, 1460 + 252]);
    expect(zs(solid(m, `${r.id}/shelf-2/0`))).toEqual([1460 + 468, 1460 + 486]);
    expect(ys(solid(m, `${r.id}/side-l/0`))).toEqual([-320, 0]);
    expect(ys(solid(m, `${r.id}/door-1/0`))).toEqual([-340, -322]);
    expect(m.blocks[0].box).toMatchObject({ z0: 1460, z1: 2180, y0: -340, y1: 0 });
  });

  it('a wall panel runs up to the ceiling and follows the façade height', () => {
    const r = panel(3600);
    const doc = wallDoc(r);
    const m = model(doc);
    expect(m.solids).toHaveLength(1);
    const board = solid(m, `${r.id}/board/0`);
    expect([xs(board), zs(board), ys(board)]).toEqual([[3601.5, 4198.5], [0, 2800], [-18, 0]]);
    expect(board.part).toEqual({ key: 'board', role: 'board', name: 'Wall panel', show: true, t: 'd' });
    expect(board.material.id).toBe('mat_oak');
    expect(m.blocks[0].box).toMatchObject({ z1: 2800, seat: true });

    firstFacade(doc).height = 2600;
    expect(zs(solid(model(doc), `${r.id}/board/0`))).toEqual([0, 2600]);
  });

  it('fronts fall back to the body material when the brick has no front material', () => {
    const r = lower(0, { frontMaterial: null, material: 'mat_anthracite' });
    const m = build(r);
    expect(new Set(m.solids.map((s) => s.material.id))).toEqual(new Set(['mat_anthracite']));
    const walnut = lower(0, { frontMaterial: 'mat_walnut' });
    expect(solid(build(walnut), `${walnut.id}/door-1/0`).material.id).toBe('mat_walnut');
  });

  it('applies the standoff to every part', () => {
    const r = lower(0, { standoff: 18 });
    const m = build(r);
    expect(ys(solid(m, `${r.id}/back/0`))).toEqual([-26, -18]);
    expect(ys(solid(m, `${r.id}/door-1/0`))).toEqual([-598, -580]);
    expect(solid(m, `${r.id}/back/0`).standoff).toBe(18);
    expect(solid(m, `${r.id}/door-1/0`).standoff).toBe(580);
    expect(m.blocks[0].box).toMatchObject({ y0: -598, y1: -18 });
  });

  it('offsets the solids by the façade origin while the box stays façade-local', () => {
    const r = lower(600);
    const doc = wallDoc(r);
    firstFacade(doc).origin = { x: 1000, y: 200, z: 50 };
    const m = model(doc);
    const door = solid(m, `${r.id}/door-1/0`);
    expect([xs(door), zs(door), ys(door)]).toEqual([[1601.5, 2198.5], [151.5, 868.5], [-380, -362]]);
    expect(m.blocks[0].box).toEqual(blockBox(r, 2800));
    expect(m.issues).toEqual([]);
  });

  it('builds the 12-brick reference wall: 92 solids, no issues', () => {
    const run = [600, 1200, 1800, 2400, 3000];
    const m = build(tall(0), panel(3600), ...run.map((x) => lower(x)), ...run.map((x) => upper(x)));
    expect(m.blocks).toHaveLength(12);
    expect(m.solids).toHaveLength(92);
    expect(m.issues).toEqual([]);
    expect(new Set(m.solids.map((s) => s.id)).size).toBe(92);
    expect(m.blocks.flatMap((b) => b.solidIds)).toEqual(m.solids.map((s) => s.id));
  });
});

describe('regenerate: hidden and broken bricks', () => {
  it('a hidden brick produces no solids and no derived block', () => {
    const hidden: BlockRegion = { ...lower(0), visible: false };
    const shown = lower(600);
    const m = build(hidden, shown);
    expect(m.solids.every((s) => s.regionId === shown.id)).toBe(true);
    expect(m.solids).toHaveLength(8);
    expect(m.blocks.map((b) => b.regionId)).toEqual([shown.id]);
    expect(m.issues).toEqual([]);
    // like every hidden region it still lists its faces
    expect(m.faces.filter((f) => f.regionId === hidden.id)).toHaveLength(8);
  });

  it('a hidden brick raises no warnings about solids it does not have', () => {
    const outside: BlockRegion = { ...lower(4000), visible: false };
    expect(build(outside).issues).toEqual([]);
  });

  it('an unknown type becomes one placeholder box with a warning', () => {
    const r = createBlockRegion(FID, 'acme.unknown', { x: 100, z: 200, width: 500, height: 400 }, { depth: 120, params: { a: 1 } });
    const m = build(r);
    expect(m.solids.map((s) => s.id)).toEqual([`${r.id}/box/0`]);
    const box = m.solids[0];
    expect([xs(box), zs(box), ys(box)]).toEqual([[100, 600], [200, 600], [-120, 0]]);
    expect(box).toMatchObject({ faceId: `${r.id}/box`, thickness: 120, standoff: 0, semantic: 'generic', part: { key: 'box', show: true } });
    expect(m.blocks).toEqual([{ regionId: r.id, type: 'acme.unknown', known: false, box: blockBox(r, 2800), solidIds: [`${r.id}/box/0`] }]);
    expect(m.issues).toEqual([
      expect.objectContaining({ severity: 'warning', code: 'block-unknown-type', entityId: r.id, message: expect.stringContaining('acme.unknown') }),
    ]);
  });

  it('a brick without a usable size is an error and produces nothing', () => {
    const cases: Array<(r: BlockRegion) => void> = [
      (r) => (r.block.width = 0),
      (r) => (r.block.width = NaN),
      (r) => (r.block.height = -5),
      (r) => (r.block.x = Infinity),
      (r) => (r.extrude.thickness = 0),
      (r) => (r.extrude.standoff = NaN),
    ];
    for (const mutate of cases) {
      const r = lower(0);
      mutate(r);
      const m = build(r);
      expect(m.solids, JSON.stringify([r.block, r.extrude])).toEqual([]);
      expect(m.faces).toEqual([]);
      expect(m.blocks).toEqual([]);
      expect(m.issues).toEqual([expect.objectContaining({ severity: 'error', code: 'block-size', entityId: r.id })]);
    }
    // a ceiling-high brick that starts at the ceiling has no height left
    const p = createBlockRegion(FID, 'panel', { x: 0, z: 2800, width: 600, height: null });
    expect(codes(build(p))).toEqual(['block-size']);
  });

  it('a negative standoff is the same error as on any other region', () => {
    const r = lower(0);
    r.extrude.standoff = -10;
    const m = build(r);
    expect(m.solids).toEqual([]);
    expect(m.blocks).toEqual([]);
    expect(m.issues).toEqual([expect.objectContaining({ severity: 'error', code: 'standoff', entityId: r.id })]);
  });

  it('a broken brick does not disturb its neighbours', () => {
    const bad = lower(0);
    bad.block.width = 0;
    const good = lower(600);
    const m = build(bad, good);
    expect(m.solids).toHaveLength(8);
    expect(m.blocks.map((b) => b.regionId)).toEqual([good.id]);
    expect(codes(m)).toEqual(['block-size']);
  });

  it('reports a brick beyond the façade once, not once per part', () => {
    const r = lower(3900); // 3900..4500 on a 4200 wall
    const m = build(r);
    expect(m.solids).toHaveLength(8);
    expect(m.issues).toEqual([expect.objectContaining({ severity: 'warning', code: 'outside-facade', entityId: r.id })]);
    expect(codes(build(createBlockRegion(FID, 'tallCabinet', { x: 0, z: 700, width: 600, height: 2180 })))).toEqual(['outside-facade']);
    expect(codes(build(lower(-1)))).toEqual(['outside-facade']);
    // flush with the edges is inside
    expect(build(lower(3600), panel(0)).issues).toEqual([]);
  });
});

describe('regenerate: brick overlaps and clashes', () => {
  it('reports an overlap as an error on the later brick', () => {
    const a = lower(0);
    const b = lower(300);
    const m = build(a, b);
    expect(m.issues).toEqual([
      { severity: 'error', code: 'block-overlap', message: 'Lower cabinet overlaps Lower cabinet.', entityId: b.id, refs: [a.id] },
    ]);
    // both are still built, so the problem stays visible
    expect(m.solids).toHaveLength(16);
    expect(m.blocks).toHaveLength(2);
  });

  it('reports each overlapping pair once', () => {
    const a = lower(0);
    const b = lower(300);
    const c = lower(500);
    const overlaps = build(a, b, c).issues.map((i) => [i.code, i.entityId, i.refs]);
    expect(overlaps).toEqual([
      ['block-overlap', b.id, [a.id]],
      ['block-overlap', c.id, [a.id]],
      ['block-overlap', c.id, [b.id]],
    ]);
  });

  it('touching and stacked bricks do not overlap', () => {
    const top = createBlockRegion(FID, 'countertop', { x: 0, z: 820, width: 1200, height: 40 });
    expect(build(lower(0), lower(600), top, upper(0)).issues).toEqual([]);
  });

  it('a hidden brick still occupies its slot', () => {
    const hidden: BlockRegion = { ...lower(0), visible: false };
    const b = lower(300);
    expect(build(hidden, b).issues).toEqual([expect.objectContaining({ code: 'block-overlap', entityId: b.id, refs: [hidden.id] })]);
    expect(build(b, hidden).issues).toEqual([expect.objectContaining({ code: 'block-overlap', entityId: hidden.id, refs: [b.id] })]);
  });

  it('a cabinet seated in front of a panel brick is clean, the same cabinet at standoff 0 overlaps', () => {
    expect(build(panel(0), lower(0, { standoff: 18 })).issues).toEqual([]);
    expect(codes(build(panel(0), lower(0)))).toEqual(['block-overlap']);
  });

  it('a countertop run on to the end panel overlaps it; stopped at the last cabinet it does not', () => {
    const run = [600, 1200, 1800, 2400, 3000];
    const base = [tall(0), panel(3600), ...run.map((x) => lower(x)), ...run.map((x) => upper(x))];
    const fits = createBlockRegion(FID, 'countertop', { x: 600, z: 820, width: 3000, height: 40 });
    const m = build(...base, fits);
    expect(m.issues).toEqual([]);
    expect(m.solids).toHaveLength(93);
    expect(ys(solid(m, `${fits.id}/board/0`))).toEqual([-600, 0]);

    const tooLong = createBlockRegion(FID, 'countertop', { x: 600, z: 820, width: 3600, height: 40 });
    expect(build(...base, tooLong).issues).toEqual([
      expect.objectContaining({ code: 'block-overlap', entityId: tooLong.id, refs: [base[1].id] }),
    ]);
  });

  describe('on the milestone-1 panelled wall (18 mm panels, 80..4120)', () => {
    const withBrick = (r: BlockRegion): { doc: KadDocument; m: FacadeModel } => {
      const doc = createWallPanelingExample();
      const draft = JSON.parse(JSON.stringify(doc)) as KadDocument;
      const facade = firstFacade(draft);
      facade.regions.push({ ...r, parentId: facade.id });
      return { doc: draft, m: model(draft) };
    };

    it('a cabinet seated at standoff 18 stands clear of the panels', () => {
      const r = lower(1700, { standoff: 18 });
      const { m } = withBrick(r);
      const parts = m.solids.filter((s) => s.regionId === r.id);
      expect(parts).toHaveLength(8);
      for (const s of parts) {
        expect(s.bbox.min.y).toBeGreaterThanOrEqual(-598);
        expect(s.bbox.max.y).toBeLessThanOrEqual(-18);
      }
      expect(m.issues).toEqual([]);
    });

    it('the same cabinet at standoff 0 yields one block-clash warning', () => {
      const r = lower(1700);
      const { m } = withBrick(r);
      const panelRegion = m.facade.regions[0].id;
      expect(m.issues).toEqual([
        {
          severity: 'warning',
          code: 'block-clash',
          message: 'Lower cabinet intersects another component.',
          entityId: r.id,
          refs: [`${panelRegion}/panel-2/0`],
        },
      ]);
    });

    it('a brick across several panels still yields one warning, listing them', () => {
      const r = lower(600, {}, 1200); // 600..1800 crosses panels 0, 1 and 2
      const { m } = withBrick(r);
      const panelRegion = m.facade.regions[0].id;
      expect(m.issues).toEqual([
        expect.objectContaining({
          code: 'block-clash',
          message: 'Lower cabinet intersects 3 other components.',
          refs: [0, 1, 2].map((i) => `${panelRegion}/panel-${i}/0`),
        }),
      ]);
    });

    it('a cabinet in the 80 mm margin touches no panel', () => {
      const narrow = createBlockRegion(FID, 'lowerCabinet', { x: 0, z: 0, width: 80, height: 820 });
      // 80 mm is below the catalog minimum: reported, still built, no clash
      const { m } = withBrick(narrow);
      expect(codes(m)).toEqual(['block-range']);
      expect(m.issues[0]).toMatchObject({ severity: 'warning', message: 'Lower cabinet: width 80 mm is outside the allowed 300–1200 mm.' });
      expect(m.blocks).toHaveLength(1);
    });

    it('judges the clash in façade-local coordinates, whatever the region order', () => {
      const moved = (r: BlockRegion, sign: number): FacadeModel => {
        const draft = JSON.parse(JSON.stringify(createWallPanelingExample())) as KadDocument;
        const facade = firstFacade(draft);
        facade.regions.unshift({ ...r, parentId: facade.id }); // the brick comes before the panels
        facade.origin = { x: sign * 5000, y: sign * 300, z: sign * 3000 };
        return model(draft);
      };
      for (const sign of [1, -1]) {
        expect(codes(moved(lower(1700), sign))).toEqual(['block-clash']);
        expect(moved(lower(1700, { standoff: 18 }), sign).issues).toEqual([]);
      }
    });

    it('a hidden brick does not clash', () => {
      expect(withBrick({ ...lower(1700), visible: false }).m.issues).toEqual([]);
    });
  });
});

describe('regenerate: panel systems and sketches are unaffected by bricks', () => {
  /** Panel system plus a patterned sketch rectangle, with or without bricks around them. */
  function mixedDoc(withBricks: boolean): KadDocument {
    let doc = createWallPanelingExample();
    const facade = firstFacade(doc);
    const sketch = createSketchRegion(facade.id, { name: 'Frame', thickness: 30, standoff: 18 });
    const draft = JSON.parse(JSON.stringify(doc)) as KadDocument;
    const f = firstFacade(draft);
    if (withBricks) f.regions.unshift({ ...lower(1700, { standoff: 18 }), parentId: f.id });
    f.regions.push(sketch);
    if (withBricks) {
      // seated in front of the 18 mm panels, like the cabinet above
      const seated = createBlockRegion(FID, 'upperCabinet', { x: 600, z: 1460, width: 600, height: 720 }, { standoff: 18 });
      const unknown = createBlockRegion(FID, 'acme.unknown', { x: 0, z: 2000, width: 300, height: 300 }, { standoff: 18 });
      f.regions.push({ ...seated, parentId: f.id }, { ...unknown, parentId: f.id });
    }
    doc = applyOp(draft, rectangleOp(sketch.id, 3000, 1000, 3400, 1300).op);
    return applyOp(doc, setPattern(sketch.id, { count: 2, spacing: 450, axis: 'z' }, 'fea_pattern'));
  }

  it('every façade model carries a blocks list, empty without bricks', () => {
    const doc = createWallPanelingExample();
    expect(model(doc).blocks).toEqual([]);
    expect(model(wallDoc()).blocks).toEqual([]);
    expect(regenerate(mixedDoc(false)).map((m) => m.blocks)).toEqual([[]]);
  });

  it('non-brick solids carry no part', () => {
    const mixed = model(mixedDoc(true));
    expect(mixed.solids.filter((s) => s.part)).toHaveLength(8 + 8 + 1);
    expect(mixed.solids.filter((s) => !s.part)).toHaveLength(5 + 2);
    expect(model(mixedDoc(false)).solids.every((s) => !('part' in s))).toBe(true);
  });

  it('the same panels and sketch solids come out with bricks in the document', () => {
    // ids are random per document, so compare everything that does not depend on them
    const strip = (m: FacadeModel) =>
      m.solids
        .filter((s) => !s.part)
        .map((s) => ({
          profile: s.profile,
          y0: s.y0,
          y1: s.y1,
          bbox: s.bbox,
          volume: s.volume,
          mesh: s.mesh,
          edges: s.edges,
          instance: s.instance,
          panelIndex: s.panelIndex,
          semantic: s.semantic,
          material: s.material,
          thickness: s.thickness,
          standoff: s.standoff,
        }));
    const plain = model(mixedDoc(false));
    const mixed = model(mixedDoc(true));
    expect(strip(plain)).toHaveLength(5 + 2);
    expect(strip(mixed)).toEqual(strip(plain));
    expect(mixed.wall.bbox).toEqual(plain.wall.bbox);
    expect(Object.values(mixed.layouts)).toEqual(Object.values(plain.layouts));
    expect(mixed.faces.filter((f) => f.panelIndex !== undefined || f.boundarySegments.length > 0)).toHaveLength(plain.faces.length);
    expect(plain.issues).toEqual([]);
    expect(codes(mixed)).toEqual(['block-unknown-type']);
  });

  it('a hidden or broken panel system next to bricks behaves as before', () => {
    const system = createPanelSystemRegion(FID, { thickness: 0 });
    const m = build(system, lower(0));
    expect(codes(m)).toEqual(['thickness']);
    expect(m.solids).toHaveLength(8);
  });
});
