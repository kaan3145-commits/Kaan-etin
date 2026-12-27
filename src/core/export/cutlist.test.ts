import { describe, expect, it } from 'vitest';
import { createWallPanelingExample } from '../examples/wallPaneling';
import { createBlockRegion, createDocument, createFacade, createSketchRegion } from '../model/factory';
import { createId } from '../model/ids';
import { firstFacade } from '../model/query';
import type { BlockRegion, KadDocument } from '../model/types';
import {
  addBlocks,
  addPoint,
  addRegion,
  addSegment,
  applyOp,
  rectangleOp,
  setBlock,
  setPanelOverride,
  setPattern,
  setRegionParams,
} from '../ops/operations';
import { regenerate, regenerateFacade } from '../parametric/regenerate';
import { cutListToCsv, deriveCutList, type CutRow } from './cutlist';

const FID = 'fac_test';
type Rect = Parameters<typeof createBlockRegion>[2];
type Opts = Parameters<typeof createBlockRegion>[3];
const brick = (type: string, rect: Rect, opts?: Opts) => createBlockRegion(FID, type, rect, opts);
const lower = (x: number, opts?: Opts, width = 600) => brick('lowerCabinet', { x, z: 0, width, height: 820 }, opts);

/** Empty 4200 x 2800 wall with the given bricks, added through the validating op. */
function wall(...blocks: BlockRegion[]): KadDocument {
  const doc = createDocument({ facade: { width: 4200, height: 2800 } });
  return blocks.length ? applyOp(doc, addBlocks(firstFacade(doc).id, blocks)) : doc;
}
const cutList = (doc: KadDocument): CutRow[] => deriveCutList(regenerate(doc));
/** Rows as compact tuples: name, qty, L, W, T, material id. */
const brief = (rows: CutRow[]) => rows.map((r) => [r.name, r.qty, r.length, r.width, r.thickness, r.materialId]);

function referenceWall(): KadDocument {
  const xs = [600, 1200, 1800, 2400, 3000];
  return wall(
    brick('tallCabinet', { x: 0, z: 0, width: 600, height: 2180 }),
    brick('panel', { x: 3600, z: 0, width: 600, height: null }),
    ...xs.map((x) => lower(x)),
    ...xs.map((x) => brick('upperCabinet', { x, z: 1460, width: 600, height: 720 })),
  );
}

describe('deriveCutList: one default lower cabinet', () => {
  const cabinet = lower(600);
  const rows = cutList(wall(cabinet));

  it('lists 6 rows and 8 boards, sorted by material, then thickness, length and width (largest first)', () => {
    expect(brief(rows)).toEqual([
      ['Door', 1, 717, 597, 18, 'mat_oak'],
      ['Side', 2, 720, 560, 18, 'mat_white_lacquer'],
      ['Kick', 1, 600, 100, 18, 'mat_white_lacquer'],
      ['Bottom, Top', 2, 564, 560, 18, 'mat_white_lacquer'],
      ['Shelf', 1, 564, 532, 18, 'mat_white_lacquer'],
      ['Back', 1, 684, 564, 8, 'mat_white_lacquer'],
    ]);
    expect(rows.reduce((n, r) => n + r.qty, 0)).toBe(8);
    expect(rows.map((r) => r.materialName)).toEqual(['Oak veneer', ...Array<string>(5).fill('White lacquer')]);
  });

  it('references the solids of each row in model order', () => {
    const id = cabinet.id;
    expect(rows.map((r) => r.solidIds)).toEqual([
      [`${id}/door-1/0`],
      [`${id}/side-l/0`, `${id}/side-r/0`],
      [`${id}/kick/0`],
      [`${id}/bottom/0`, `${id}/top/0`],
      [`${id}/shelf-1/0`],
      [`${id}/back/0`],
    ]);
  });

  it('does not depend on where the brick stands', () => {
    const seated = brick('lowerCabinet', { x: 2400, z: 0, width: 600, height: 820 }, { standoff: 18 });
    expect(brief(cutList(wall(seated)))).toEqual(brief(rows));
  });

  it('keeps a front in the body material as its own row when the brick has no front material', () => {
    const plain = cutList(wall(lower(0, { frontMaterial: null })));
    expect(plain).toHaveLength(6);
    expect(plain.every((r) => r.materialId === 'mat_white_lacquer')).toBe(true);
    expect(brief(plain)[1]).toEqual(['Door', 1, 717, 597, 18, 'mat_white_lacquer']);
  });

  it('writes the CSV with a header, one line per row and a final newline', () => {
    expect(cutListToCsv(rows)).toBe(
      [
        'Part;Qty;L (mm);W (mm);T (mm);Material',
        'Door;1;717;597;18;Oak veneer',
        'Side;2;720;560;18;White lacquer',
        'Kick;1;600;100;18;White lacquer',
        'Bottom, Top;2;564;560;18;White lacquer',
        'Shelf;1;564;532;18;White lacquer',
        'Back;1;684;564;8;White lacquer',
        '',
      ].join('\n'),
    );
    expect(cutListToCsv([])).toBe('Part;Qty;L (mm);W (mm);T (mm);Material\n');
  });
});

describe('deriveCutList: grouping', () => {
  it('merges equal boards across the 12 bricks of the reference wall', () => {
    const doc = referenceWall();
    const rows = cutList(doc);
    expect(brief(rows)).toEqual([
      ['Wall panel', 1, 2800, 597, 18, 'mat_oak'],
      ['Door', 1, 2077, 597, 18, 'mat_oak'],
      ['Door', 10, 717, 597, 18, 'mat_oak'],
      ['Side', 2, 2080, 560, 18, 'mat_white_lacquer'],
      ['Side', 10, 720, 560, 18, 'mat_white_lacquer'],
      ['Side', 10, 720, 320, 18, 'mat_white_lacquer'],
      ['Kick', 6, 600, 100, 18, 'mat_white_lacquer'],
      ['Bottom, Top', 12, 564, 560, 18, 'mat_white_lacquer'],
      ['Shelf', 9, 564, 532, 18, 'mat_white_lacquer'],
      ['Bottom, Top', 10, 564, 320, 18, 'mat_white_lacquer'],
      ['Shelf', 10, 564, 292, 18, 'mat_white_lacquer'],
      ['Back', 1, 2044, 564, 8, 'mat_white_lacquer'],
      ['Back', 10, 684, 564, 8, 'mat_white_lacquer'],
    ]);
    // every solid is on the list exactly once
    const solids = regenerate(doc).flatMap((m) => m.solids.map((s) => s.id));
    expect(solids).toHaveLength(92);
    expect(rows.flatMap((r) => r.solidIds).sort()).toEqual([...solids].sort());
    expect(rows.every((r) => r.qty === r.solidIds.length)).toBe(true);
  });

  it('measures a board along its thickness axis: length is the larger of the other two extents', () => {
    const rows = cutList(
      wall(
        brick('shelf', { x: 0, z: 1400, width: 900, height: 40 }),
        brick('countertop', { x: 500, z: 820, width: 3000, height: 40 }),
        // deeper than wide: the depth becomes the length
        brick('countertop', { x: 0, z: 2000, width: 300, height: 20 }, { depth: 900 }),
        brick('panel', { x: 3600, z: 0, width: 600, height: null }, { params: { joint: 0 } }),
      ),
    );
    expect(brief(rows)).toEqual([
      ['Wall shelf', 1, 900, 250, 40, 'mat_oak'],
      ['Wall panel', 1, 2800, 600, 18, 'mat_oak'],
      ['Countertop', 1, 3000, 600, 40, 'mat_travertine'],
      ['Countertop', 1, 900, 300, 20, 'mat_travertine'],
    ]);
  });

  it('orders equal lengths by width, whatever the order of the bricks in the document', () => {
    const rows = cutList(wall(brick('upperCabinet', { x: 0, z: 1460, width: 600, height: 720 }), lower(0)));
    expect(brief(rows).filter(([name]) => name === 'Side')).toEqual([
      ['Side', 2, 720, 560, 18, 'mat_white_lacquer'],
      ['Side', 2, 720, 320, 18, 'mat_white_lacquer'],
    ]);
  });

  it('keeps boards of one size apart when their material differs', () => {
    const rows = cutList(wall(lower(0), lower(600, { frontMaterial: 'mat_walnut' })));
    expect(brief(rows).slice(0, 3)).toEqual([
      ['Door', 1, 717, 597, 18, 'mat_oak'],
      ['Door', 1, 717, 597, 18, 'mat_walnut'],
      ['Side', 4, 720, 560, 18, 'mat_white_lacquer'],
    ]);
  });

  it('keeps one row per size when a width change splits the fronts', () => {
    const cabinet = lower(0);
    const doc = applyOp(wall(cabinet), setBlock(cabinet.id, { width: 901 }));
    const rows = cutList(doc);
    expect(brief(rows)[0]).toEqual(['Door', 2, 717, 447.5, 18, 'mat_oak']);
    expect(cutListToCsv(rows).split('\n')[1]).toBe('Door;2;717;447.5;18;Oak veneer');
  });

  it('skips placeholder boxes of unknown types and hidden bricks', () => {
    const unknown = brick('acme.unknown', { x: 0, z: 0, width: 500, height: 500 });
    const hidden = lower(1000);
    const doc = applyOp(wall(unknown, hidden), setRegionParams(hidden.id, { visible: false }));
    expect(regenerate(doc)[0].solids.map((s) => s.id)).toEqual([`${unknown.id}/box/0`]);
    expect(cutList(doc)).toEqual([]);
  });

  it('sums over every façade of the document', () => {
    let doc = createDocument({ facade: { width: 4200, height: 2800 } });
    const space = doc.project.spaces[0];
    const second = createFacade(space.id, { name: 'Façade B', width: 3000, height: 2600 });
    space.facades.push(second);
    doc = applyOp(doc, addBlocks(firstFacade(doc).id, [lower(0)]));
    doc = applyOp(doc, addBlocks(second.id, [lower(600)]));
    const models = regenerate(doc);
    expect(models).toHaveLength(2);
    expect(brief(deriveCutList(models)).map(([name, qty]) => [name, qty])).toEqual([
      ['Door', 2],
      ['Side', 4],
      ['Kick', 2],
      ['Bottom, Top', 4],
      ['Shelf', 2],
      ['Back', 2],
    ]);
    expect(deriveCutList([])).toEqual([]);
  });
});

describe('deriveCutList: panel systems and sketches', () => {
  it('lists the milestone-1 example as one row of five panels', () => {
    const rows = cutList(createWallPanelingExample());
    expect(brief(rows)).toEqual([['Wall panels', 5, 2800, 800, 18, 'mat_oak']]);
    expect(rows[0].solidIds).toHaveLength(5);
    expect(cutListToCsv(rows)).toBe('Part;Qty;L (mm);W (mm);T (mm);Material\nWall panels;5;2800;800;18;Oak veneer\n');
  });

  it('splits a panel with its own thickness and material into its own row', () => {
    const doc = createWallPanelingExample();
    const edited = applyOp(doc, setPanelOverride(firstFacade(doc).regions[0].id, 2, { thickness: 25, material: 'mat_walnut' }));
    expect(brief(cutList(edited))).toEqual([
      ['Wall panels', 4, 2800, 800, 18, 'mat_oak'],
      ['Wall panels', 1, 2800, 800, 25, 'mat_walnut'],
    ]);
    // same material, same face size: the thicker panel is still a different board
    const thicker = applyOp(doc, setPanelOverride(firstFacade(doc).regions[0].id, 2, { thickness: 25 }));
    expect(brief(cutList(thicker))).toEqual([
      ['Wall panels', 1, 2800, 800, 25, 'mat_oak'],
      ['Wall panels', 4, 2800, 800, 18, 'mat_oak'],
    ]);
  });

  it('takes a sketched solid as a sheet of its thickness, cut from the bounding rectangle of its profile', () => {
    let doc = createDocument({ facade: { width: 4200, height: 2800 } });
    const fid = firstFacade(doc).id;
    const region = createSketchRegion(fid, { name: 'L bracket', material: 'mat_mdf', thickness: 40 });
    doc = applyOp(doc, addRegion(fid, region));
    const corners = [
      [0, 0],
      [600, 0],
      [600, 300],
      [300, 300],
      [300, 900],
      [0, 900],
    ];
    const ids = corners.map(() => createId('pt'));
    corners.forEach(([x, z], i) => (doc = applyOp(doc, addPoint(region.id, { id: ids[i], x, z }))));
    ids.forEach((id, i) => (doc = applyOp(doc, addSegment(region.id, createId('seg'), id, ids[(i + 1) % ids.length]))));
    doc = applyOp(doc, setPattern(region.id, { count: 3, spacing: 1000, axis: 'x' }));
    expect(brief(cutList(doc))).toEqual([['L bracket', 3, 900, 600, 40, 'mat_mdf']]);
  });

  it('joins the names of different regions that share a board size, in first-seen order', () => {
    let doc = createDocument({ facade: { width: 4200, height: 2800 } });
    const fid = firstFacade(doc).id;
    for (const [name, x] of [
      ['Shelf B', 0],
      ['Shelf A', 1000],
      ['Shelf B', 2000],
    ] as Array<[string, number]>) {
      const region = createSketchRegion(fid, { name, thickness: 250 });
      doc = applyOp(doc, addRegion(fid, region));
      doc = applyOp(doc, rectangleOp(region.id, x, 1000, x + 800, 1030).op);
    }
    expect(brief(cutList(doc))).toEqual([['Shelf B, Shelf A', 3, 800, 30, 250, 'mat_white_lacquer']]);
  });
});

describe('cutListToCsv', () => {
  const row = (name: string, materialName = 'Oak veneer'): CutRow => ({
    name,
    qty: 1,
    length: 333.333333,
    width: 100,
    thickness: 18,
    materialId: 'mat_oak',
    materialName,
    solidIds: ['s'],
  });

  it('is byte-identical on two runs and for a rebuilt document with fresh ids', () => {
    const doc = referenceWall();
    const csv = cutListToCsv(cutList(doc));
    expect(cutListToCsv(cutList(doc))).toBe(csv);
    expect(cutListToCsv(cutList(referenceWall()))).toBe(csv);
    expect(csv.split('\n')).toHaveLength(15); // header + 13 rows + final newline
  });

  it('formats sizes like dimension texts: one decimal at most', () => {
    expect(cutListToCsv([row('Rail')])).toBe('Part;Qty;L (mm);W (mm);T (mm);Material\nRail;1;333.3;100;18;Oak veneer\n');
  });

  it('quotes text that holds a separator, a quote or a line break', () => {
    const line = (r: CutRow) => cutListToCsv([r]).split('\n').slice(1, -1).join('\n');
    expect(line(row('Shelf; left'))).toBe('"Shelf; left";1;333.3;100;18;Oak veneer');
    expect(line(row('18" rail'))).toBe('"18"" rail";1;333.3;100;18;Oak veneer');
    expect(line(row('Rail', 'Oak;\nveneer'))).toBe('Rail;1;333.3;100;18;"Oak;\nveneer"');
  });

  it('never lets a name start a spreadsheet formula', () => {
    const csv = cutListToCsv([row('=HYPERLINK("http://x";"y")'), row('+1'), row('-1'), row('@x'), row('\t=1'), row('Shelf - left')]);
    expect(csv.split('\n').slice(1, -1)).toEqual([
      '"\'=HYPERLINK(""http://x"";""y"")";1;333.3;100;18;Oak veneer',
      "'+1;1;333.3;100;18;Oak veneer",
      "'-1;1;333.3;100;18;Oak veneer",
      "'@x;1;333.3;100;18;Oak veneer",
      "'\t=1;1;333.3;100;18;Oak veneer",
      'Shelf - left;1;333.3;100;18;Oak veneer',
    ]);
    expect(cutListToCsv([row('Rail', '\r=1')])).toBe('Part;Qty;L (mm);W (mm);T (mm);Material\nRail;1;333.3;100;18;"\'\r=1"\n');
  });

  it('exports what regenerate derived for a single façade model too', () => {
    const doc = wall(lower(0));
    const model = regenerateFacade(doc, firstFacade(doc));
    expect(cutListToCsv(deriveCutList([model]))).toBe(cutListToCsv(cutList(doc)));
  });
});

describe('board sizes that carry rounding noise', () => {
  it('lists equal drawer fronts of 500 mm units in one row', () => {
    const units = [0, 600, 1200].map((x) => brick('drawerUnit', { x, z: 0, width: 600, height: 500 }));
    const doc = wall(...units);
    const rows = cutList(doc);
    expect(rows.filter((r) => r.name === 'Drawer front').map((r) => [r.qty, r.width])).toEqual([[9, 130.333]]);
    const sizes = cutListToCsv(rows).trim().split('\n').slice(1).map((l) => l.split(';').slice(2).join(';'));
    expect(new Set(sizes).size).toBe(sizes.length);
    expect(rows.reduce((n, r) => n + r.qty, 0)).toBe(regenerate(doc)[0].solids.length);
  });
});
