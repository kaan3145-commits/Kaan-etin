import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { sheetToDxf } from '../export/dxf';
import { sheetToSvg } from '../export/svg';
import { createWallPanelingExample } from '../examples/wallPaneling';
import { createBlockRegion, createDocument, createSketchRegion } from '../model/factory';
import { firstFacade } from '../model/query';
import type { BlockRegion, KadDocument } from '../model/types';
import { addBlocks, addRegion, applyOp, rectangleOp, setDrawingParams, setRegionParams } from '../ops/operations';
import { regenerateFacade, type FacadeModel } from '../parametric/regenerate';
import { buildDrawings, layoutSheet } from './projection';
import { LAYER_COLORS, type Drawing, type Primitive } from './types';

const FID = 'fac_test';
type Rect = Parameters<typeof createBlockRegion>[2];
type Opts = Parameters<typeof createBlockRegion>[3];
const brick = (type: string, rect: Rect, opts?: Opts) => createBlockRegion(FID, type, rect, opts);
const lower = (x: number, opts?: Opts) => brick('lowerCabinet', { x, z: 0, width: 600, height: 820 }, opts);
const upper = (x: number) => brick('upperCabinet', { x, z: 1460, width: 600, height: 720 });

const emptyWall = (): KadDocument => createDocument({ facade: { width: 4200, height: 2800 } });
const place = (doc: KadDocument, ...blocks: BlockRegion[]): KadDocument => applyOp(doc, addBlocks(firstFacade(doc).id, blocks));
const model = (doc: KadDocument): FacadeModel => regenerateFacade(doc, firstFacade(doc));
/** Moves the section cut of the default drawing set. */
function cutAt(doc: KadDocument, cutX: number): KadDocument {
  const f = firstFacade(doc);
  return applyOp(doc, setDrawingParams(f.id, f.drawings.find((d) => d.type === 'section')!.id, { cutX }));
}

type Polyline = Extract<Primitive, { type: 'polyline' }>;
const view = (m: FacadeModel, type: Drawing['type']): Drawing => buildDrawings(m).find((d) => d.type === type)!;
const polys = (d: Drawing, layer?: string): Polyline[] =>
  d.primitives.filter((p): p is Polyline => p.type === 'polyline' && (layer === undefined || p.layer === layer));
const layerCounts = (d: Drawing): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const p of polys(d)) out[p.layer] = (out[p.layer] ?? 0) + 1;
  return out;
};
const corners = (p: Polyline) => p.points.map((q) => [q.x, q.y]);
/** Dimension values on one dimension line (direction + position), in chain order. */
const chain = (d: Drawing, direction: 'h' | 'v', at: number) =>
  d.dimensions.filter((x) => x.direction === direction && x.at === at).map((x) => x.value);
const dxfOf = (m: FacadeModel) => sheetToDxf(layoutSheet(buildDrawings(m)));

// 1:20 drawings: dimension line spacing 8 mm on paper = 160 mm
const SP = 160;
const XS = [600, 1200, 1800, 2400, 3000];

/** Tall unit, five lowers, five uppers and an end panel on a 4200 x 2800 wall. */
function referenceWall() {
  const tall = brick('tallCabinet', { x: 0, z: 0, width: 600, height: 2180 });
  const panel = brick('panel', { x: 3600, z: 0, width: 600, height: null });
  const lowers = XS.map((x) => lower(x));
  const uppers = XS.map((x) => upper(x));
  return { doc: place(emptyWall(), tall, panel, ...lowers, ...uppers), tall, panel, lowers, uppers };
}

describe('drawings of the 12-brick reference wall', () => {
  const { doc, tall, panel, lowers, uppers } = referenceWall();
  const m = model(doc);
  const [elevation, plan, section] = (['elevation', 'plan', 'section'] as const).map((t) => view(m, t));

  it('is the wall the acceptance numbers are stated for', () => {
    expect(m.blocks).toHaveLength(12);
    expect(m.solids).toHaveLength(92);
    expect(m.issues).toEqual([]);
  });

  describe('elevation', () => {
    it('dimensions the bricks by their boxes: seven of 600 and 820, 640, 720, 620', () => {
      expect(chain(elevation, 'h', 2800 + 1.5 * SP)).toEqual([600, 600, 600, 600, 600, 600, 600]);
      expect(chain(elevation, 'v', 4200 + SP)).toEqual([820, 640, 720, 620]);
      // overall sizes; no panel system, so nothing on the bottom and left chains
      expect(chain(elevation, 'h', -2 * SP)).toEqual([4200]);
      expect(chain(elevation, 'v', -2 * SP)).toEqual([2800]);
      expect(chain(elevation, 'h', -SP)).toEqual([]);
      expect(chain(elevation, 'v', -SP)).toEqual([]);
      expect(elevation.dimensions).toHaveLength(13);
    });

    it('carries no board thickness, reveal or front inset as a dimension', () => {
      const values = elevation.dimensions.map((d) => d.value);
      for (const v of [18, 8, 1.5, 3, 2, 100]) expect(values).not.toContain(v);
    });

    it('runs the top chain along the wall head, station by station', () => {
      const top = elevation.dimensions.filter((d) => d.direction === 'h' && d.at === 2800 + 1.5 * SP);
      expect(top.map((d) => [d.a, d.b])).toEqual(
        [0, 600, 1200, 1800, 2400, 3000, 3600].map((x) => [
          { x, y: 2800 },
          { x: x + 600, y: 2800 },
        ]),
      );
    });

    it('draws 17 fronts and kicks on KAD-CABINET and the panel on KAD-PANEL', () => {
      expect(layerCounts(elevation)).toEqual({ 'KAD-WALL': 1, 'KAD-CABINET': 17, 'KAD-PANEL': 1 });
      expect(polys(elevation, 'KAD-CABINET').map((p) => p.ref)).toEqual([
        `${tall.id}/kick/0`,
        `${tall.id}/door-1/0`,
        ...lowers.flatMap((r) => [`${r.id}/kick/0`, `${r.id}/door-1/0`]),
        ...uppers.map((r) => `${r.id}/door-1/0`),
      ]);
      expect(polys(elevation, 'KAD-PANEL').map((p) => p.ref)).toEqual([`${panel.id}/board/0`]);
    });

    it('draws each shown part at its true position', () => {
      const at = (ref: string) => corners(polys(elevation).find((p) => p.ref === ref)!);
      expect(at(`${lowers[0].id}/door-1/0`)).toEqual([[601.5, 101.5], [1198.5, 101.5], [1198.5, 818.5], [601.5, 818.5]]);
      expect(at(`${lowers[0].id}/kick/0`)).toEqual([[600, 0], [1200, 0], [1200, 100], [600, 100]]);
      expect(at(`${uppers[4].id}/door-1/0`)).toEqual([[3001.5, 1461.5], [3598.5, 1461.5], [3598.5, 2178.5], [3001.5, 2178.5]]);
      expect(at(`${tall.id}/door-1/0`)).toEqual([[1.5, 101.5], [598.5, 101.5], [598.5, 2178.5], [1.5, 2178.5]]);
      expect(at(`${panel.id}/board/0`)).toEqual([[3601.5, 0], [4198.5, 0], [4198.5, 2800], [3601.5, 2800]]);
    });
  });

  describe('plan', () => {
    it('draws one footprint per brick: 11 on KAD-CABINET and 1 on KAD-PANEL', () => {
      expect(layerCounts(plan)).toEqual({ 'KAD-WALL': 1, 'KAD-CABINET': 11, 'KAD-PANEL': 1 });
      expect(polys(plan, 'KAD-CABINET').map((p) => p.ref)).toEqual([tall, ...lowers, ...uppers].map((r) => r.id));
      expect(polys(plan, 'KAD-PANEL').map((p) => p.ref)).toEqual([panel.id]);
    });

    it('takes each footprint from the nominal box', () => {
      const at = (ref: string) => corners(polys(plan).find((p) => p.ref === ref)!);
      expect(at(tall.id)).toEqual([[0, -580], [600, -580], [600, 0], [0, 0]]);
      expect(at(lowers[2].id)).toEqual([[1800, -580], [2400, -580], [2400, 0], [1800, 0]]);
      expect(at(uppers[2].id)).toEqual([[1800, -340], [2400, -340], [2400, 0], [1800, 0]]);
      expect(at(panel.id)).toEqual([[3600, -18], [4200, -18], [4200, 0], [3600, 0]]);
    });

    it('chains the depths of the boxes and sets the overall width off the deepest brick', () => {
      expect(chain(plan, 'v', 4200 + SP)).toEqual([240, 322, 18, 150]); // -580, -340, -18, 0, 150
      const overall = plan.dimensions.filter((d) => d.direction === 'h');
      expect(overall).toHaveLength(1);
      expect(overall[0]).toMatchObject({ a: { x: 0, y: -580 }, b: { x: 4200, y: -580 }, at: -580 - 1.5 * SP, value: 4200 });
      expect(plan.dimensions).toHaveLength(5);
    });
  });

  describe('section at x = 2100', () => {
    it('cuts the wall, six parts of the lower and six of the upper cabinet onto KAD-CUT', () => {
      expect(layerCounts(section)).toEqual({ 'KAD-CUT': 13 });
      const parts = (id: string, keys: string[]) => keys.map((k) => `${id}/${k}/0`);
      expect(polys(section).map((p) => p.ref)).toEqual([
        m.wall.id,
        ...parts(lowers[2].id, ['back', 'bottom', 'top', 'shelf-1', 'kick', 'door-1']),
        ...parts(uppers[2].id, ['back', 'bottom', 'top', 'shelf-1', 'shelf-2', 'door-1']),
      ]);
    });

    it('cuts each board at its real depth and height', () => {
      const at = (ref: string) => corners(polys(section).find((p) => p.ref === ref)!);
      expect(at(`${lowers[2].id}/door-1/0`)).toEqual([[-580, 101.5], [-562, 101.5], [-562, 818.5], [-580, 818.5]]);
      expect(at(`${lowers[2].id}/kick/0`)).toEqual([[-510, 0], [-492, 0], [-492, 100], [-510, 100]]);
      expect(at(`${lowers[2].id}/shelf-1/0`)).toEqual([[-540, 451], [-8, 451], [-8, 469], [-540, 469]]);
      expect(at(`${uppers[2].id}/back/0`)).toEqual([[-8, 1478], [0, 1478], [0, 2162], [-8, 2162]]);
    });

    it('dimensions the boxes of the two cut bricks only', () => {
      expect(chain(section, 'h', -SP)).toEqual([240, 340, 150]); // -580, -340, 0, 150
      expect(chain(section, 'v', 150 + SP)).toEqual([820, 640, 720, 620]);
      expect(section.dimensions).toHaveLength(7);
      const title = section.primitives.find((p) => p.type === 'text');
      expect(title).toMatchObject({ text: 'SECTION A-A  (X = 2100)  1:20', at: { x: -580, y: -3 * SP } });
    });

    it('follows the cut: the tall unit, the end panel, a joint between two bricks', () => {
      const through = (x: number) => view(model(cutAt(doc, x)), 'section');

      const inTall = through(300);
      expect(polys(inTall).map((p) => p.ref)).toEqual([
        m.wall.id,
        ...['back', 'bottom', 'top', 'shelf-1', 'shelf-2', 'shelf-3', 'shelf-4', 'kick', 'door-1'].map((k) => `${tall.id}/${k}/0`),
      ]);
      expect(chain(inTall, 'h', -SP)).toEqual([580, 150]);
      expect(chain(inTall, 'v', 150 + SP)).toEqual([2180, 620]);

      const inPanel = through(3900);
      expect(polys(inPanel).map((p) => p.ref)).toEqual([m.wall.id, `${panel.id}/board/0`]);
      expect(chain(inPanel, 'h', -SP)).toEqual([18, 150]);
      expect(chain(inPanel, 'v', 150 + SP)).toEqual([2800]);

      // x = 600 is the joint between the tall unit and the first lower: the half-open cut rule
      // takes the bricks starting there, i.e. their left sides and the kick
      const onJoint = through(600);
      expect(polys(onJoint).map((p) => p.ref)).toEqual([
        m.wall.id,
        `${lowers[0].id}/side-l/0`,
        `${lowers[0].id}/kick/0`,
        `${uppers[0].id}/side-l/0`,
      ]);
      expect(chain(onJoint, 'h', -SP)).toEqual([240, 340, 150]);
      expect(chain(onJoint, 'v', 150 + SP)).toEqual([820, 640, 720, 620]);

      // inside the 1.5 mm joint of the panel brick nothing but the wall is cut
      const inJoint = through(3600.5);
      expect(polys(inJoint).map((p) => p.ref)).toEqual([m.wall.id]);
      expect(inJoint.dimensions.map((d) => d.value)).toEqual([150, 2800]);
    });
  });

  describe('DXF', () => {
    const dxf = dxfOf(m);

    it('is identical on two runs and for the same wall rebuilt with fresh ids', () => {
      expect(dxfOf(model(doc))).toBe(dxf);
      const again = referenceWall();
      expect(again.tall.id).not.toBe(tall.id);
      expect(dxfOf(model(again.doc))).toBe(dxf);
      expect(sheetToSvg(layoutSheet(buildDrawings(model(again.doc))))).toBe(sheetToSvg(layoutSheet(buildDrawings(m))));
    });

    it('carries the brick layers and no board-level dimension text in the elevation', () => {
      const layers = [...dxf.matchAll(/\n0\nLAYER\n2\n(KAD-[A-Z]+)\n70\n0\n62\n(\d+)\n/g)].map((x) => [x[1], Number(x[2])]);
      expect(layers).toEqual([
        ['KAD-ANNO', 3],
        ['KAD-CABINET', 6],
        ['KAD-CUT', 7],
        ['KAD-DIM', 1],
        ['KAD-PANEL', 30],
        ['KAD-TITLE', 7],
        ['KAD-WALL', 8],
      ]);
      expect(dxf.match(/\n0\nPOLYLINE\n8\nKAD-CABINET\n/g)).toHaveLength(17 + 11);
      expect(dxf.match(/\n0\nPOLYLINE\n8\nKAD-CUT\n/g)).toHaveLength(13);

      const elevationOnly = sheetToDxf([{ drawing: elevation, offset: { x: 0, y: 0 } }]);
      // TEXT: layer, insertion point (10/20/30) and height (40) precede the value (group 1)
      const texts = [...elevationOnly.matchAll(/\n0\nTEXT\n8\nKAD-DIM\n(?:.*\n){8}1\n(.*)\n/g)].map((x) => x[1]);
      expect([...texts].sort()).toEqual(['2800', '4200', '600', '600', '600', '600', '600', '600', '600', '620', '640', '720', '820']);
    });
  });
});

describe('bricks next to other components', () => {
  it('keeps the panel-system chains and adds a seated cabinet to the component chains', () => {
    const plain = createWallPanelingExample();
    const cabinet = lower(1800, { standoff: 18 });
    const m = model(place(plain, cabinet));
    expect(m.issues).toEqual([]);
    const before = view(model(plain), 'elevation');
    const elevation = view(m, 'elevation');

    expect(layerCounts(elevation)).toEqual({ 'KAD-WALL': 1, 'KAD-PANEL': 5, 'KAD-CABINET': 2 });
    // bottom and left: the panel set-out, exactly as without the brick
    expect(before.dimensions).toHaveLength(13);
    expect(elevation.dimensions.slice(0, 13)).toEqual(before.dimensions);
    expect(chain(elevation, 'h', -SP)).toEqual([80, 800, 10, 800, 10, 800, 10, 800, 10, 800, 80]);
    // top and right: the brick's box
    expect(chain(elevation, 'h', 2800 + 1.5 * SP)).toEqual([1800, 600, 1800]);
    expect(chain(elevation, 'v', 4200 + SP)).toEqual([820, 1980]);
    expect(elevation.dimensions).toHaveLength(18);

    const plan = view(m, 'plan');
    expect(layerCounts(plan)).toEqual({ 'KAD-WALL': 1, 'KAD-PANEL': 5, 'KAD-CABINET': 1 });
    expect(corners(polys(plan, 'KAD-CABINET')[0])).toEqual([[1800, -598], [2400, -598], [2400, -18], [1800, -18]]);
    expect(chain(plan, 'v', 4200 + SP)).toEqual([580, 18, 150]);
    expect(plan.dimensions[0]).toMatchObject({ a: { x: 0, y: -598 }, at: -598 - 1.5 * SP });

    // the cut at x = 2100 passes through the middle panel and the cabinet
    const section = view(m, 'section');
    expect(polys(section)).toHaveLength(1 + 1 + 6);
    expect(chain(section, 'h', -SP)).toEqual([580, 18, 150]);
    expect(chain(section, 'v', 150 + SP)).toEqual([820, 1980]);
  });

  it('dimensions the gap behind a brick that stands off the wall', () => {
    const m = model(place(emptyWall(), lower(1800, { standoff: 30 })));
    expect(chain(view(m, 'plan'), 'v', 4200 + SP)).toEqual([580, 30, 150]);
    expect(chain(view(m, 'section'), 'h', -SP)).toEqual([580, 30, 150]);
  });

  it('merges sketched solids and brick boxes into one component chain', () => {
    let doc = emptyWall();
    const fid = firstFacade(doc).id;
    const sketch = createSketchRegion(fid, { semantic: 'shelf', thickness: 250 });
    doc = applyOp(doc, addRegion(fid, sketch));
    doc = applyOp(doc, rectangleOp(sketch.id, 1000, 1500, 2200, 1530).op);
    const cabinet = lower(0);
    const m = model(cutAt(place(doc, cabinet), 300));

    const elevation = view(m, 'elevation');
    expect(chain(elevation, 'h', 2800 + 1.5 * SP)).toEqual([600, 400, 1200, 2000]);
    expect(chain(elevation, 'v', 4200 + SP)).toEqual([820, 680, 30, 1270]);

    const plan = view(m, 'plan');
    expect(polys(plan).map((p) => [p.layer, p.ref])).toEqual([
      ['KAD-WALL', m.wall.id],
      ['KAD-SHELF', m.solids[0].id],
      ['KAD-CABINET', cabinet.id],
    ]);
    expect(chain(plan, 'v', 4200 + SP)).toEqual([330, 250, 150]);

    // the cut passes through the cabinet only: the shelf leaves no station
    const section = view(m, 'section');
    expect(chain(section, 'h', -SP)).toEqual([580, 150]);
    expect(chain(section, 'v', 150 + SP)).toEqual([820, 1980]);
  });

  it('draws in façade-local coordinates wherever the façade stands in the world', () => {
    const doc = place(createWallPanelingExample(), lower(1800, { standoff: 18 }), upper(600));
    const moved = structuredClone(doc);
    firstFacade(moved).origin = { x: 1250, y: -400, z: 300 };
    expect(model(moved).solids[5].bbox.min).toEqual({ x: 3068, y: -426, z: 418 }); // back panel of the cabinet
    expect(buildDrawings(model(moved))).toEqual(buildDrawings(model(doc)));
  });

  it('leaves a hidden brick out of every drawing', () => {
    const cabinet = lower(1200);
    const base = place(emptyWall(), lower(0));
    const hidden = applyOp(place(base, cabinet), setRegionParams(cabinet.id, { visible: false }));
    expect(buildDrawings(model(hidden))).toEqual(buildDrawings(model(base)));
  });

  it('shows the carcass of an open unit, without its back', () => {
    const unit = brick('openUnit', { x: 1000, z: 0, width: 800, height: 800 });
    const m = model(cutAt(place(emptyWall(), unit), 1400));
    expect(polys(view(m, 'elevation'), 'KAD-NICHE').map((p) => p.ref)).toEqual(
      ['side-l', 'side-r', 'bottom', 'top', 'shelf-1'].map((k) => `${unit.id}/${k}/0`),
    );
    expect(polys(view(m, 'plan'), 'KAD-NICHE').map((p) => p.ref)).toEqual([unit.id]);
    expect(polys(view(m, 'section')).map((p) => p.ref)).toEqual([
      m.wall.id,
      ...['back', 'bottom', 'top', 'shelf-1'].map((k) => `${unit.id}/${k}/0`),
    ]);
  });

  it('draws the placeholder box of an unknown type on KAD-GENERIC', () => {
    const unknown = brick('acme.unknown', { x: 1000, z: 500, width: 700, height: 400 }, { depth: 200 });
    const m = model(cutAt(place(emptyWall(), unknown), 1300));
    const elevation = view(m, 'elevation');
    expect(polys(elevation, 'KAD-GENERIC').map((p) => [p.ref, corners(p)])).toEqual([
      [`${unknown.id}/box/0`, [[1000, 500], [1700, 500], [1700, 900], [1000, 900]]],
    ]);
    expect(chain(elevation, 'h', 2800 + 1.5 * SP)).toEqual([1000, 700, 2500]);
    expect(polys(view(m, 'plan'), 'KAD-GENERIC').map((p) => [p.ref, corners(p)])).toEqual([
      [unknown.id, [[1000, -200], [1700, -200], [1700, 0], [1000, 0]]],
    ]);
    const section = view(m, 'section');
    expect(polys(section).map((p) => p.ref)).toEqual([m.wall.id, `${unknown.id}/box/0`]);
    expect(chain(section, 'v', 150 + SP)).toEqual([500, 400, 1900]);
  });

  it('puts a countertop on its own yellow layer', () => {
    const top = brick('countertop', { x: 600, z: 820, width: 3000, height: 40 });
    const m = model(place(emptyWall(), ...XS.map((x) => lower(x)), top));
    expect(m.issues).toEqual([]);
    expect(layerCounts(view(m, 'elevation'))).toEqual({ 'KAD-WALL': 1, 'KAD-CABINET': 10, 'KAD-COUNTERTOP': 1 });
    expect(layerCounts(view(m, 'plan'))).toEqual({ 'KAD-WALL': 1, 'KAD-CABINET': 5, 'KAD-COUNTERTOP': 1 });
    expect(chain(view(m, 'elevation'), 'v', 4200 + SP)).toEqual([820, 40, 1940]);
    expect(chain(view(m, 'plan'), 'v', 4200 + SP)).toEqual([20, 580, 150]); // worktop 20 mm proud of the doors
    expect(LAYER_COLORS['KAD-COUNTERTOP']).toBe(2);
    expect(dxfOf(m)).toContain('\n0\nLAYER\n2\nKAD-COUNTERTOP\n70\n0\n62\n2\n');
  });
});

describe('documents without bricks', () => {
  // line ends normalised, so a checkout with CRLF conversion compares equal too
  const committed = (name: string) => readFileSync(new URL(`../../../examples/${name}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

  it('still produce the committed milestone-1 DXF and SVG byte for byte', () => {
    // built the way scripts/build-example.ts builds them; neither file contains ids or timestamps
    const doc = createWallPanelingExample();
    const sheet = layoutSheet(buildDrawings(model(doc)));
    expect(sheetToDxf(sheet)).toBe(committed('wall-paneling.dxf'));
    expect(sheetToSvg(sheet)).toBe(committed('wall-paneling.svg'));
  });

  it('still draw, dimension and cut every solid of a sketch', () => {
    let doc = emptyWall();
    const fid = firstFacade(doc).id;
    const sketch = createSketchRegion(fid, { semantic: 'cabinet', thickness: 400, standoff: 20 });
    doc = applyOp(doc, addRegion(fid, sketch));
    doc = applyOp(doc, rectangleOp(sketch.id, 1800, 100, 2400, 900).op);
    const m = model(doc);
    expect(m.blocks).toEqual([]);
    const id = m.solids[0].id;

    const elevation = view(m, 'elevation');
    expect(polys(elevation, 'KAD-CABINET').map((p) => p.ref)).toEqual([id]);
    expect(chain(elevation, 'h', 2800 + 1.5 * SP)).toEqual([1800, 600, 1800]);
    expect(chain(elevation, 'v', 4200 + SP)).toEqual([100, 800, 1900]);

    const plan = view(m, 'plan');
    expect(polys(plan, 'KAD-CABINET').map((p) => [p.ref, corners(p)])).toEqual([[id, [[1800, -420], [2400, -420], [2400, -20], [1800, -20]]]]);
    expect(chain(plan, 'v', 4200 + SP)).toEqual([400, 20, 150]);

    const section = view(m, 'section');
    expect(polys(section).map((p) => p.ref)).toEqual([m.wall.id, id]);
    expect(chain(section, 'h', -SP)).toEqual([400, 20, 150]);
    expect(chain(section, 'v', 150 + SP)).toEqual([100, 800, 1900]);
  });
});
