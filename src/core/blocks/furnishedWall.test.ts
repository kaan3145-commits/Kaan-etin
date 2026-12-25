/**
 * Milestone 2 acceptance test — a wall furnished with bricks.
 * Wall 4200 × 2800 mm: a tall cabinet, five lower and five upper cabinets, a countertop over the
 * lowers and a ceiling-high end panel, placed by five clicks through the placement rules.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildDrawings, layoutSheet } from '../drawing/projection';
import type { Drawing, Primitive } from '../drawing/types';
import { createFurnishedWallExample } from '../examples/furnishedWall';
import { cutListToCsv, deriveCutList } from '../export/cutlist';
import { sheetToDxf } from '../export/dxf';
import { parseDocument, serializeDocument } from '../export/json';
import { sheetToSvg } from '../export/svg';
import { firstFacade } from '../model/query';
import type { BlockRegion, KadDocument } from '../model/types';
import { applyOp, deleteRegion, setBlock, swapBlockType } from '../ops/operations';
import { regenerateFacade, type FacadeModel } from '../parametric/regenerate';
import { boxesCollide, validateBlocks } from './geometry';

const XS = [600, 1200, 1800, 2400, 3000];
// 1:20 drawings: dimension lines 8 mm apart on paper = 160 mm
const SP = 160;

const bricksOf = (doc: KadDocument): BlockRegion[] =>
  firstFacade(doc).regions.filter((r): r is BlockRegion => r.source === 'block');
const modelOf = (doc: KadDocument): FacadeModel => regenerateFacade(doc, firstFacade(doc));
/** Type, x, z, width, stored height, depth and standoff of every brick, in document order. */
const placed = (doc: KadDocument) =>
  bricksOf(doc).map((r) => [r.block.type, r.block.x, r.block.z, r.block.width, r.block.height, r.extrude.thickness, r.extrude.standoff]);
const sheetOf = (doc: KadDocument) => layoutSheet(buildDrawings(modelOf(doc)));
const csvOf = (doc: KadDocument) => cutListToCsv(deriveCutList([modelOf(doc)]));

type Polyline = Extract<Primitive, { type: 'polyline' }>;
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

/** Minimal DXF reader: layer table, closed polylines with their vertices, and texts. */
function readDxf(text: string) {
  const lines = text.split('\n');
  const pairs: Array<[number, string]> = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([Number(lines[i]), lines[i + 1]]);
  const layers: string[] = [];
  const polylines: Array<{ layer: string; points: number[][] }> = [];
  const texts: string[] = [];
  let section = '';
  let entity = '';
  for (let i = 0; i < pairs.length; i++) {
    const [code, value] = pairs[i];
    if (code === 0) {
      entity = value;
      if (value === 'SECTION') section = pairs[i + 1][1];
      if (section === 'TABLES' && value === 'LAYER') layers.push(pairs[i + 1][1]);
      if (section === 'ENTITIES' && value === 'POLYLINE') polylines.push({ layer: '', points: [] });
    } else if (section === 'ENTITIES') {
      const poly = polylines[polylines.length - 1];
      if (entity === 'POLYLINE' && code === 8) poly.layer = value;
      if (entity === 'VERTEX' && code === 10) poly.points.push([Number(value), Number(pairs[i + 1][1])]);
      if (entity === 'TEXT' && code === 1) texts.push(value);
    }
  }
  return { pairs, layers, polylines, texts };
}

describe('milestone 2: furnished wall', () => {
  const doc = createFurnishedWallExample();
  const facade = firstFacade(doc);
  const [tall, panel, ...rest] = bricksOf(doc);
  const lowers = rest.slice(0, 5);
  const uppers = rest.slice(5, 10);
  const top = rest[10];
  const m = modelOf(doc);
  const [elevation, plan, section] = (['elevation', 'plan', 'section'] as const).map(
    (type) => buildDrawings(m).find((d) => d.type === type)!,
  );

  it('1. places thirteen bricks at their exact positions with five clicks', () => {
    expect(doc.project.name).toBe('Furnished wall — milestone 2');
    expect([facade.width, facade.height]).toEqual([4200, 2800]);
    expect(facade.regions).toHaveLength(13);
    expect(placed(doc)).toEqual([
      ['tallCabinet', 0, 0, 600, 2180, 580, 0],
      ['panel', 3600, 0, 600, null, 18, 0], // ceiling-high: the height follows the wall
      ...XS.map((x) => ['lowerCabinet', x, 0, 600, 820, 580, 0]),
      ...XS.map((x) => ['upperCabinet', x, 1460, 600, 720, 340, 0]),
      ['countertop', 600, 820, 3000, 40, 600, 0],
    ]);
    expect(new Set([...facade.regions.map((r) => r.id), ...facade.regions.map((r) => r.extrude.id)]).size).toBe(26);
    expect([doc.schemaVersion, doc.revision]).toEqual([2, 0]);
    // nothing was measured: catalog sizes are assumptions, the seat is derived from the wall
    for (const r of bricksOf(doc)) {
      expect(r.provenance).toEqual({ width: 'assumed', height: 'assumed', thickness: 'assumed', standoff: 'derived' });
    }
    expect(validateBlocks(facade, facade.regions.map((r) => r.id))).toBeNull();
  });

  it('2. fills the wall from edge to edge without gaps or overlaps', () => {
    const box = new Map(m.blocks.map((b) => [b.regionId, b.box]));
    const floorRow = [tall, ...lowers, panel].map((r) => box.get(r.id)!);
    expect(floorRow.map((b) => [b.x0, b.x1])).toEqual([0, 600, 1200, 1800, 2400, 3000, 3600].map((x) => [x, x + 600]));
    expect(uppers.map((r) => box.get(r.id)!).map((b) => [b.x0, b.x1, b.z0, b.z1])).toEqual(XS.map((x) => [x, x + 600, 1460, 2180]));
    expect(box.get(panel.id)).toMatchObject({ z0: 0, z1: 2800, y0: -18, y1: 0 });
    // the worktop covers exactly the lowers and stands 20 mm proud of their doors (y = −580)
    expect(box.get(top.id)).toMatchObject({ x0: 600, x1: 3600, z0: 820, z1: 860, y0: -600, y1: 0 });
    const boxes = m.blocks.map((b) => b.box);
    for (const a of boxes) for (const b of boxes) if (a !== b) expect(boxesCollide(a, b)).toBe(false);
  });

  it('3. derives 93 part solids and no issues', () => {
    expect(m.issues).toEqual([]);
    expect(m.blocks).toHaveLength(13);
    expect(m.solids).toHaveLength(93);
    expect(m.faces).toHaveLength(93);
    // tall: carcass + 4 shelves + kick + door; lower: 8 boards; upper: 8 (two shelves, no kick); boards: 1
    expect(m.blocks.map((b) => b.solidIds.length)).toEqual([11, 1, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 1]);
    expect(m.blocks.find((b) => b.regionId === lowers[0].id)!.solidIds).toEqual(
      ['back', 'side-l', 'side-r', 'bottom', 'top', 'shelf-1', 'kick', 'door-1'].map((key) => `${lowers[0].id}/${key}/0`),
    );

    const part = (id: string) => {
      const s = m.solids.find((x) => x.id === id)!;
      return { x: [s.bbox.min.x, s.bbox.max.x], z: [s.bbox.min.z, s.bbox.max.z], y: [s.bbox.min.y, s.bbox.max.y], material: s.material.id };
    };
    expect(part(`${lowers[0].id}/door-1/0`)).toEqual({ x: [601.5, 1198.5], z: [101.5, 818.5], y: [-580, -562], material: 'mat_oak' });
    expect(part(`${lowers[0].id}/kick/0`)).toEqual({ x: [600, 1200], z: [0, 100], y: [-510, -492], material: 'mat_white_lacquer' });
    expect(part(`${lowers[0].id}/shelf-1/0`)).toEqual({ x: [618, 1182], z: [451, 469], y: [-540, -8], material: 'mat_white_lacquer' });
    expect(part(`${uppers[4].id}/door-1/0`)).toEqual({ x: [3001.5, 3598.5], z: [1461.5, 2178.5], y: [-340, -322], material: 'mat_oak' });
    expect(part(`${uppers[4].id}/side-r/0`)).toEqual({ x: [3582, 3600], z: [1460, 2180], y: [-320, 0], material: 'mat_white_lacquer' });
    expect(part(`${tall.id}/door-1/0`)).toEqual({ x: [1.5, 598.5], z: [101.5, 2178.5], y: [-580, -562], material: 'mat_oak' });
    expect(part(`${panel.id}/board/0`)).toEqual({ x: [3601.5, 4198.5], z: [0, 2800], y: [-18, 0], material: 'mat_oak' });
    expect(part(`${top.id}/board/0`)).toEqual({ x: [600, 3600], z: [820, 860], y: [-600, 0], material: 'mat_travertine' });

    // every board stays inside the nominal box of its brick
    for (const b of m.blocks) {
      for (const s of m.solids.filter((x) => x.regionId === b.regionId)) {
        expect(s.bbox.min.x).toBeGreaterThanOrEqual(b.box.x0);
        expect(s.bbox.max.x).toBeLessThanOrEqual(b.box.x1);
        expect(s.bbox.min.z).toBeGreaterThanOrEqual(b.box.z0);
        expect(s.bbox.max.z).toBeLessThanOrEqual(b.box.z1);
        expect(s.bbox.min.y).toBeGreaterThanOrEqual(b.box.y0);
        expect(s.bbox.max.y).toBeLessThanOrEqual(b.box.y1);
      }
    }
    expect(modelOf(doc)).toEqual(m);
  });

  it('4. draws the elevation: fronts and kicks only, dimensioned brick by brick', () => {
    expect(layerCounts(elevation)).toEqual({ 'KAD-WALL': 1, 'KAD-CABINET': 17, 'KAD-PANEL': 1, 'KAD-COUNTERTOP': 1 });
    expect(polys(elevation, 'KAD-CABINET').map((p) => p.ref)).toEqual([
      `${tall.id}/kick/0`,
      `${tall.id}/door-1/0`,
      ...lowers.flatMap((r) => [`${r.id}/kick/0`, `${r.id}/door-1/0`]),
      ...uppers.map((r) => `${r.id}/door-1/0`),
    ]);
    const at = (ref: string) => corners(polys(elevation).find((p) => p.ref === ref)!);
    expect(at(`${lowers[0].id}/door-1/0`)).toEqual([[601.5, 101.5], [1198.5, 101.5], [1198.5, 818.5], [601.5, 818.5]]);
    expect(at(`${top.id}/board/0`)).toEqual([[600, 820], [3600, 820], [3600, 860], [600, 860]]);
    expect(at(`${panel.id}/board/0`)).toEqual([[3601.5, 0], [4198.5, 0], [4198.5, 2800], [3601.5, 2800]]);

    expect(chain(elevation, 'h', 2800 + 1.5 * SP)).toEqual([600, 600, 600, 600, 600, 600, 600]);
    expect(chain(elevation, 'v', 4200 + SP)).toEqual([820, 40, 600, 720, 620]);
    expect(chain(elevation, 'h', -2 * SP)).toEqual([4200]);
    expect(chain(elevation, 'v', -2 * SP)).toEqual([2800]);
    expect(elevation.dimensions).toHaveLength(14);
    // no board thickness, reveal or plinth leaks into the set-out
    const values = elevation.dimensions.map((d) => d.value);
    for (const v of [18, 8, 1.5, 3, 100]) expect(values).not.toContain(v);
  });

  it('5. draws the plan: one footprint per brick', () => {
    expect(layerCounts(plan)).toEqual({ 'KAD-WALL': 1, 'KAD-CABINET': 11, 'KAD-PANEL': 1, 'KAD-COUNTERTOP': 1 });
    expect(polys(plan, 'KAD-CABINET').map((p) => p.ref)).toEqual([tall, ...lowers, ...uppers].map((r) => r.id));
    expect(polys(plan, 'KAD-COUNTERTOP').map((p) => [p.ref, corners(p)])).toEqual([[top.id, [[600, -600], [3600, -600], [3600, 0], [600, 0]]]]);
    expect(polys(plan, 'KAD-PANEL').map((p) => [p.ref, corners(p)])).toEqual([[panel.id, [[3600, -18], [4200, -18], [4200, 0], [3600, 0]]]]);
    // fronts at 600 (worktop), 580 (floor units), 340 (wall units) and 18 (panel), then the wall
    expect(chain(plan, 'v', 4200 + SP)).toEqual([20, 240, 322, 18, 150]);
    expect(chain(plan, 'h', -600 - 1.5 * SP)).toEqual([4200]);
    expect(plan.dimensions).toHaveLength(6);
  });

  it('6. cuts the section through a lower unit, the worktop and an upper unit', () => {
    expect(facade.drawings.find((d) => d.type === 'section')!.cutX).toBe(2100);
    expect(layerCounts(section)).toEqual({ 'KAD-CUT': 14 });
    const keys = (r: BlockRegion, ...parts: string[]) => parts.map((key) => `${r.id}/${key}/0`);
    expect(polys(section).map((p) => p.ref)).toEqual([
      m.wall.id,
      ...keys(lowers[2], 'back', 'bottom', 'top', 'shelf-1', 'kick', 'door-1'),
      ...keys(uppers[2], 'back', 'bottom', 'top', 'shelf-1', 'shelf-2', 'door-1'),
      ...keys(top, 'board'),
    ]);
    const at = (ref: string) => corners(polys(section).find((p) => p.ref === ref)!);
    expect(at(`${top.id}/board/0`)).toEqual([[-600, 820], [0, 820], [0, 860], [-600, 860]]);
    expect(at(`${lowers[2].id}/door-1/0`)).toEqual([[-580, 101.5], [-562, 101.5], [-562, 818.5], [-580, 818.5]]);
    expect(at(`${uppers[2].id}/shelf-2/0`)).toEqual([[-300, 1928], [-8, 1928], [-8, 1946], [-300, 1946]]);
    expect(chain(section, 'h', -SP)).toEqual([20, 240, 340, 150]);
    expect(chain(section, 'v', 150 + SP)).toEqual([820, 40, 600, 720, 620]);
    expect(section.dimensions).toHaveLength(9);
  });

  it('7. exports a valid, layer-separated DXF with true millimetre coordinates', () => {
    const dxf = sheetToDxf(sheetOf(doc));
    const { pairs, layers, polylines, texts } = readDxf(dxf);
    expect(pairs.find(([c, v]) => c === 1 && v === 'AC1009')).toBeTruthy();
    expect(pairs[pairs.findIndex(([c, v]) => c === 9 && v === '$INSUNITS') + 1]).toEqual([70, '4']);
    expect(dxf.trim().endsWith('EOF')).toBe(true);
    expect(layers).toEqual(
      expect.arrayContaining(['KAD-WALL', 'KAD-CABINET', 'KAD-PANEL', 'KAD-COUNTERTOP', 'KAD-CUT', 'KAD-DIM', 'KAD-ANNO', 'KAD-TITLE']),
    );
    const count = (layer: string) => polylines.filter((p) => p.layer === layer).length;
    // elevation + plan (+ the section's cut faces)
    expect(['KAD-WALL', 'KAD-CABINET', 'KAD-PANEL', 'KAD-COUNTERTOP', 'KAD-CUT'].map(count)).toEqual([2, 28, 2, 2, 14]);
    // the elevation sits at the sheet origin
    const on = (layer: string) => polylines.filter((p) => p.layer === layer).map((p) => p.points);
    expect(on('KAD-CABINET')).toContainEqual([[601.5, 101.5], [1198.5, 101.5], [1198.5, 818.5], [601.5, 818.5]]);
    expect(on('KAD-COUNTERTOP')).toContainEqual([[600, 820], [3600, 820], [3600, 860], [600, 860]]);
    expect(on('KAD-PANEL')).toContainEqual([[3601.5, 0], [4198.5, 0], [4198.5, 2800], [3601.5, 2800]]);
    for (const t of ['600', '4200', '2800', '820', '40', '720', '620', '20', '240', '322', '340', '150']) expect(texts).toContain(t);
    expect(texts.filter((t) => t === '600')).toHaveLength(9); // seven units, plus the splashback zone twice
    expect(sheetToSvg(sheetOf(doc))).toContain('id="KAD-COUNTERTOP"');
  });

  it('8. is deterministic: two builds give byte-identical DXF, SVG and cut list', () => {
    const again = createFurnishedWallExample();
    // fresh ids on every build, and none of them reaches the output
    expect(firstFacade(again).id).not.toBe(facade.id);
    expect(bricksOf(again).map((r) => r.id)).not.toEqual(bricksOf(doc).map((r) => r.id));
    expect(placed(again)).toEqual(placed(doc));
    expect(sheetToDxf(sheetOf(again))).toBe(sheetToDxf(sheetOf(doc)));
    expect(sheetToSvg(sheetOf(again))).toBe(sheetToSvg(sheetOf(doc)));
    expect(csvOf(again)).toBe(csvOf(doc));
    expect(sheetToDxf(sheetOf(doc))).toBe(sheetToDxf(sheetOf(doc)));
  });

  it('9. lists every board in the cut list: 14 rows, 93 boards', () => {
    const rows = deriveCutList([m]);
    expect(rows.map((r) => [r.name, r.qty, r.length, r.width, r.thickness, r.materialId])).toEqual([
      ['Wall panel', 1, 2800, 597, 18, 'mat_oak'],
      ['Door', 1, 2077, 597, 18, 'mat_oak'], // tall unit
      ['Door', 10, 717, 597, 18, 'mat_oak'], // lower and upper doors are the same blank
      ['Countertop', 1, 3000, 600, 40, 'mat_travertine'],
      ['Side', 2, 2080, 560, 18, 'mat_white_lacquer'],
      ['Side', 10, 720, 560, 18, 'mat_white_lacquer'],
      ['Side', 10, 720, 320, 18, 'mat_white_lacquer'],
      ['Kick', 6, 600, 100, 18, 'mat_white_lacquer'],
      ['Bottom, Top', 12, 564, 560, 18, 'mat_white_lacquer'], // tall + lowers
      ['Shelf', 9, 564, 532, 18, 'mat_white_lacquer'], // 4 + 5
      ['Bottom, Top', 10, 564, 320, 18, 'mat_white_lacquer'],
      ['Shelf', 10, 564, 292, 18, 'mat_white_lacquer'],
      ['Back', 1, 2044, 564, 8, 'mat_white_lacquer'],
      ['Back', 10, 684, 564, 8, 'mat_white_lacquer'], // lower and upper backs are the same blank
    ]);
    const qty = (materialId: string) => rows.filter((r) => r.materialId === materialId).reduce((n, r) => n + r.qty, 0);
    expect([qty('mat_oak'), qty('mat_travertine'), qty('mat_white_lacquer')]).toEqual([12, 1, 80]);
    // each solid is exactly one board
    expect(rows.flatMap((r) => r.solidIds).sort()).toEqual(m.solids.map((s) => s.id).sort());

    const csv = cutListToCsv(rows);
    expect(csv.split('\n')).toHaveLength(16); // header, 14 rows, final newline
    expect(csv.startsWith('Part;Qty;L (mm);W (mm);T (mm);Material\nWall panel;1;2800;597;18;Oak veneer\n')).toBe(true);
    expect(csv.endsWith('Back;10;684;564;8;White lacquer\n')).toBe(true);
  });

  it('10. saves and reopens the complete editable project', () => {
    const reopened = parseDocument(serializeDocument(doc));
    expect(reopened).toEqual(doc);
    expect(modelOf(reopened)).toEqual(m);

    // still editable after reopening: a lower becomes a drawer unit and keeps its identity
    const swapped = applyOp(reopened, swapBlockType(lowers[1].id, 'drawerUnit'));
    const ms = modelOf(swapped);
    expect(placed(swapped)[3]).toEqual(['drawerUnit', 1200, 0, 600, 820, 580, 0]);
    expect(ms.issues).toEqual([]);
    expect(ms.solids).toHaveLength(94);
    expect(ms.solids.filter((s) => s.regionId === lowers[1].id && s.part?.role === 'drawer')).toHaveLength(3);
    // the bricks keep their rules: the worktop cannot grow into the end panel or the tall unit
    expect(() => applyOp(reopened, setBlock(top.id, { width: 3600 }))).toThrow(/overlap/i);
    expect(() => applyOp(reopened, setBlock(top.id, { x: 0 }))).toThrow(/overlap/i);
    const without = applyOp(reopened, deleteRegion(top.id));
    expect(modelOf(without).solids).toHaveLength(92);
    // the original document is untouched
    expect(placed(doc)[3][0]).toBe('lowerCabinet');
    expect(bricksOf(doc)).toHaveLength(13);
  });
});

describe('committed furnished-wall example', () => {
  // line ends normalised, so a checkout with CRLF conversion compares equal too
  const committed = (name: string) => readFileSync(new URL(`../../../examples/${name}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const doc = createFurnishedWallExample();

  it('is what the example builds today (run `npm run example` after changing drawings or exports)', () => {
    expect(sheetToDxf(sheetOf(doc))).toBe(committed('furnished-wall.dxf'));
    expect(sheetToSvg(sheetOf(doc))).toBe(committed('furnished-wall.svg'));
    expect(csvOf(doc)).toBe(committed('furnished-wall.csv'));
  });

  it('reopens from its project file to the same wall and the same drawings', () => {
    const saved = parseDocument(committed('furnished-wall.kad.json'));
    expect(placed(saved)).toEqual(placed(doc));
    expect(modelOf(saved).issues).toEqual([]);
    expect(sheetToDxf(sheetOf(saved))).toBe(committed('furnished-wall.dxf'));
    expect(csvOf(saved)).toBe(committed('furnished-wall.csv'));
    // the file is reproducible: fixed timestamps and ids numbered in document order
    expect(saved.createdAt).toBe('2026-01-01T00:00:00.000Z');
    expect(bricksOf(saved).map((r) => r.id)).toEqual(Array.from({ length: 13 }, (_, i) => `reg_${String(i + 1).padStart(2, '0')}`));
  });
});
