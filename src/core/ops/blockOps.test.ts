import { describe, expect, it } from 'vitest';
import { validateBlocks } from '../blocks/geometry';
import { createWallPanelingExample } from '../examples/wallPaneling';
import { parseDocument, serializeDocument } from '../export/json';
import { cloneBlockRegion, createBlockRegion, createDocument, createSketchRegion } from '../model/factory';
import { firstFacade } from '../model/query';
import type { BlockRegion, KadDocument } from '../model/types';
import { regenerateFacade } from '../parametric/regenerate';
import {
  addBlocks,
  addRegion,
  applyOp,
  batch,
  deleteRegion,
  OpError,
  renameEntity,
  setBlock,
  setBlockParams,
  setExtrude,
  setFacadeParams,
  setPattern,
  setProvenance,
  setRegionParams,
  swapBlockType,
  type Op,
} from './operations';

const FID = 'fac_unused'; // addBlocks re-parents to the real façade
type Opts = Parameters<typeof createBlockRegion>[3];
const brick = (type: string, x: number, z: number, width: number, height: number | null, opts: Opts = {}) =>
  createBlockRegion(FID, type, { x, z, width, height }, opts);
const lower = (x: number, opts: Opts = {}) => brick('lowerCabinet', x, 0, 600, 820, opts);
const upper = (x: number) => brick('upperCabinet', x, 1460, 600, 720);
const panel = (x: number) => brick('panel', x, 0, 600, null);

/** Empty 4200 x 2800 wall with the given bricks placed through addBlocks. */
function wall(...blocks: BlockRegion[]): KadDocument {
  const doc = createDocument({ facade: { width: 4200, height: 2800 } });
  return blocks.length ? applyOp(doc, addBlocks(firstFacade(doc).id, blocks)) : doc;
}
const fid = (doc: KadDocument) => firstFacade(doc).id;
const blockOf = (doc: KadDocument, id: string): BlockRegion => {
  const r = firstFacade(doc).regions.find((x) => x.id === id);
  if (!r || r.source !== 'block') throw new Error(`no brick ${id}`);
  return r;
};
const solidIds = (doc: KadDocument) => regenerateFacade(doc, firstFacade(doc)).solids.map((s) => s.id);
const issues = (doc: KadDocument) => regenerateFacade(doc, firstFacade(doc)).issues;

/** The op must be rejected with an OpError and leave the document exactly as it was. */
function rejects(doc: KadDocument, op: Op, message: RegExp): void {
  const snapshot = serializeDocument(doc);
  let error: unknown;
  try {
    applyOp(doc, op);
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(OpError);
  expect((error as OpError).message).toMatch(message);
  expect(serializeDocument(doc)).toBe(snapshot);
}

describe('addBlocks', () => {
  it('adds a brick next to an existing one', () => {
    const a = lower(0);
    const doc = wall(a);
    const b = lower(600);
    const next = applyOp(doc, addBlocks(fid(doc), [b]));
    expect(firstFacade(next).regions.map((r) => r.id)).toEqual([a.id, b.id]);
    expect(blockOf(next, b.id)).toEqual({ ...b, parentId: fid(doc) });
    expect(next.revision).toBe(doc.revision + 1);
    expect(firstFacade(next).rev).toBe(firstFacade(doc).rev + 1);
    expect(issues(next)).toEqual([]);
    // the input document is untouched, which is what makes undo exact
    expect(firstFacade(doc).regions).toHaveLength(1);
  });

  it('rejects a brick that overlaps one on the same row', () => {
    const doc = wall(lower(0));
    rejects(doc, addBlocks(fid(doc), [lower(300)]), /overlap/i);
    expect(firstFacade(doc).regions).toHaveLength(1);
  });

  it('is atomic: one bad brick rejects the whole batch', () => {
    const doc = wall(lower(0));
    rejects(doc, addBlocks(fid(doc), [lower(600), lower(1200), lower(300)]), /overlap/i);
    rejects(doc, addBlocks(fid(doc), [lower(600), lower(900)]), /overlap/i); // the new bricks overlap each other
    rejects(doc, addBlocks(fid(doc), [lower(600), lower(3900)]), /beyond the façade/);
    rejects(doc, addBlocks(fid(doc), [lower(600), brick('lowerCabinet', 1200, 0, 250, 820)]), /width 250 mm is outside/);
  });

  it('adds a run as one step with one façade revision', () => {
    const doc = wall();
    const run = [600, 1200, 1800, 2400, 3000].map((x) => lower(x));
    const next = applyOp(doc, addBlocks(fid(doc), run));
    expect(firstFacade(next).regions.map((r) => r.id)).toEqual(run.map((r) => r.id));
    expect(next.revision).toBe(doc.revision + 1);
    expect(firstFacade(next).rev).toBe(firstFacade(doc).rev + 1);
    expect(solidIds(next)).toHaveLength(40);
  });

  it('accepts touching, stacked and seated bricks', () => {
    const doc = wall(lower(0), lower(600), upper(0), brick('countertop', 0, 820, 1200, 40), panel(3600));
    expect(firstFacade(doc).regions).toHaveLength(5);
    const seated = applyOp(doc, addBlocks(fid(doc), [lower(3600, { standoff: 18 })]));
    expect(issues(seated)).toEqual([]);
    rejects(doc, addBlocks(fid(doc), [lower(3600)]), /overlap/i);
  });

  it('rejects duplicate ids, an empty list, non-bricks and an unknown façade', () => {
    const a = lower(0);
    const doc = wall(a);
    rejects(doc, addBlocks(fid(doc), [{ ...lower(600), id: a.id }]), /Duplicate/);
    const twin = lower(600);
    rejects(doc, addBlocks(fid(doc), [twin, { ...lower(1200), id: twin.id }]), /Duplicate/);
    rejects(doc, addBlocks(fid(doc), []), /No bricks/);
    rejects(doc, addBlocks(fid(doc), [createSketchRegion(FID) as unknown as BlockRegion]), /not a brick/);
    rejects(doc, addBlocks('fac_missing', [lower(600)]), /not found/);
  });

  it('keeps an unknown type, checked for position and overlap only', () => {
    const doc = wall(lower(0));
    // no catalog entry, so no size range: 2 m deep is accepted as stored
    const odd = brick('acme.unknown', 600, 0, 600, 2800, { depth: 2000 });
    const next = applyOp(doc, addBlocks(fid(doc), [odd]));
    expect(blockOf(next, odd.id).block.type).toBe('acme.unknown');
    rejects(doc, addBlocks(fid(doc), [brick('acme.unknown', 3900, 0, 600, 600)]), /beyond the façade/);
    rejects(doc, addBlocks(fid(doc), [brick('acme.unknown', 300, 0, 600, 600)]), /overlap/i);
  });

  it('addRegion applies the same rules to a brick', () => {
    const doc = wall(lower(0));
    rejects(doc, addRegion(fid(doc), lower(300)), /overlap/i);
    const b = lower(600);
    expect(blockOf(applyOp(doc, addRegion(fid(doc), b)), b.id).parentId).toBe(fid(doc));
  });

  it('round-trips through JSON', () => {
    const doc = wall(lower(0), panel(3600), brick('acme.unknown', 1000, 0, 400, 400));
    expect(parseDocument(serializeDocument(doc))).toEqual(doc);
  });
});

describe('setBlock', () => {
  it('widening a default lower cabinet keeps its solids and adds the second door', () => {
    const a = lower(0);
    const doc = wall(a);
    const before = solidIds(doc);
    expect(before).toHaveLength(8);
    const next = applyOp(doc, setBlock(a.id, { width: 900 }));
    const after = solidIds(next);
    expect(after).toEqual([...before, `${a.id}/door-2/0`]);
    expect(blockOf(next, a.id).block.width).toBe(900);
    expect(blockOf(next, a.id).rev).toBe(blockOf(doc, a.id).rev + 1);
    expect(firstFacade(next).rev).toBe(firstFacade(doc).rev);
    expect(next.revision).toBe(doc.revision + 1);
    expect(blockOf(doc, a.id).block.width).toBe(600);
  });

  it('changes position, size, depth, standoff and front material', () => {
    const a = lower(0);
    const next = applyOp(wall(a), setBlock(a.id, { x: 650, z: 0, width: 450, height: 900, depth: 600, standoff: 18, frontMaterial: 'mat_walnut' }));
    const r = blockOf(next, a.id);
    expect(r.block).toMatchObject({ x: 650, z: 0, width: 450, height: 900, frontMaterial: 'mat_walnut', type: 'lowerCabinet' });
    expect(r.extrude).toMatchObject({ thickness: 600, standoff: 18, id: a.extrude.id });
    expect(r.id).toBe(a.id);
    expect(blockOf(applyOp(next, setBlock(a.id, { frontMaterial: null })), a.id).block.frontMaterial).toBeNull();
  });

  it('changes only the keys of the patch', () => {
    const a = lower(600, { standoff: 18 });
    const doc = wall(a);
    const next = applyOp(doc, setBlock(a.id, { x: 1200, width: undefined, height: undefined }));
    expect(blockOf(next, a.id)).toEqual({ ...blockOf(doc, a.id), rev: 1, block: { ...a.block, x: 1200 } });
  });

  it('a null height runs up to the ceiling', () => {
    const p = brick('panel', 0, 0, 600, 1000);
    const next = applyOp(wall(p), setBlock(p.id, { height: null }));
    expect(blockOf(next, p.id).block.height).toBeNull();
    expect(regenerateFacade(next, firstFacade(next)).solids[0].bbox.max.z).toBe(2800);
    // a cabinet may not: 2800 is beyond its 500-1000 range
    const a = lower(0);
    rejects(wall(a), setBlock(a.id, { height: null }), /height 2800 mm is outside/);
  });

  it('rounds away float noise', () => {
    const a = lower(0);
    const next = applyOp(wall(a), setBlock(a.id, { x: 0.1 + 0.2, width: 600.0000000004 }));
    expect(blockOf(next, a.id).block).toMatchObject({ x: 0.3, width: 600 });
  });

  it('rejects a move or a resize into a neighbour', () => {
    const a = lower(0);
    const b = lower(600);
    const doc = wall(a, b);
    rejects(doc, setBlock(b.id, { x: 599 }), /overlap/i);
    rejects(doc, setBlock(a.id, { width: 601 }), /overlap/i);
    // touching is fine
    const far = applyOp(doc, setBlock(b.id, { x: 900 }));
    expect(blockOf(applyOp(far, setBlock(a.id, { width: 900 })), a.id).block.width).toBe(900);
  });

  it('rejects sizes outside the catalog range, the façade or the number line', () => {
    const a = lower(0);
    const doc = wall(a);
    rejects(doc, setBlock(a.id, { width: 250 }), /width 250 mm is outside the allowed 300–1200 mm/);
    rejects(doc, setBlock(a.id, { width: 1250 }), /width/);
    rejects(doc, setBlock(a.id, { height: 1100 }), /height/);
    rejects(doc, setBlock(a.id, { depth: 700 }), /depth/);
    rejects(doc, setBlock(a.id, { x: 3700 }), /beyond the façade/);
    rejects(doc, setBlock(a.id, { x: -1 }), /beyond the façade/);
    rejects(doc, setBlock(a.id, { z: 2000 }), /beyond the façade/);
    rejects(doc, setBlock(a.id, { width: 0 }), /positive/);
    rejects(doc, setBlock(a.id, { width: NaN }), /finite/);
    rejects(doc, setBlock(a.id, { x: Infinity }), /finite/);
    rejects(doc, setBlock(a.id, { standoff: -1 }), /negative/);
  });

  it('seats a cabinet in front of a panel brick, and refuses to push it back in', () => {
    const p = panel(0);
    const a = lower(0, { standoff: 18 });
    const doc = wall(p, a);
    rejects(doc, setBlock(a.id, { standoff: 0 }), /overlap/i);
    expect(blockOf(applyOp(doc, setBlock(a.id, { standoff: 40 })), a.id).extrude.standoff).toBe(40);
  });

  it('forcing a cabinet to standoff 0 on the panelled wall is allowed but flagged as a clash', () => {
    const base = createWallPanelingExample();
    const a = lower(1700, { standoff: 18 });
    const doc = applyOp(base, addBlocks(fid(base), [a]));
    expect(issues(doc)).toEqual([]);
    const forced = applyOp(doc, setBlock(a.id, { standoff: 0 }));
    expect(issues(forced).map((i) => i.code)).toEqual(['block-clash']);
  });

  it('only works on bricks that exist', () => {
    const doc = createWallPanelingExample();
    rejects(doc, setBlock(firstFacade(doc).regions[0].id, { x: 0 }), /not a brick/);
    rejects(doc, setBlock('reg_missing', { x: 0 }), /not found/);
  });

  it('an empty patch changes nothing but the revision', () => {
    const a = lower(0);
    const doc = wall(a);
    const next = applyOp(doc, setBlock(a.id, {}));
    expect(blockOf(next, a.id)).toEqual({ ...blockOf(doc, a.id), rev: 1 });
  });
});

describe('setBlockParams', () => {
  it('a second shelf keeps the first one', () => {
    const a = lower(0);
    const doc = wall(a);
    const next = applyOp(doc, setBlockParams(a.id, { shelves: 2 }));
    expect(solidIds(doc)).toContain(`${a.id}/shelf-1/0`);
    expect(solidIds(doc)).not.toContain(`${a.id}/shelf-2/0`);
    expect(solidIds(next)).toEqual(expect.arrayContaining([`${a.id}/shelf-1/0`, `${a.id}/shelf-2/0`]));
    expect(solidIds(next)).toHaveLength(9);
    expect(blockOf(next, a.id).block.params).toEqual({ plinth: 100, shelves: 2, doors: 0 });
    expect(blockOf(next, a.id).rev).toBe(1);
    expect(blockOf(doc, a.id).block.params.shelves).toBe(1);
  });

  it('sets several parameters at once', () => {
    const a = lower(0);
    const next = applyOp(wall(a), setBlockParams(a.id, { plinth: 0, shelves: 0, doors: 2 }));
    expect(blockOf(next, a.id).block.params).toEqual({ plinth: 0, shelves: 0, doors: 2 });
    expect(solidIds(next).map((id) => id.split('/')[1])).toEqual(['back', 'side-l', 'side-r', 'bottom', 'top', 'door-1', 'door-2']);
  });

  it('accepts the limits and rejects values beyond them', () => {
    const a = lower(0);
    const doc = wall(a);
    expect(blockOf(applyOp(doc, setBlockParams(a.id, { shelves: 8, plinth: 200 })), a.id).block.params).toMatchObject({ shelves: 8, plinth: 200 });
    rejects(doc, setBlockParams(a.id, { shelves: 9 }), /Shelves must be between 0 and 8/);
    rejects(doc, setBlockParams(a.id, { plinth: -1 }), /Plinth height must be between 0 and 200/);
    rejects(doc, setBlockParams(a.id, { doors: 3 }), /between 0 and 2/);
    rejects(doc, setBlockParams(a.id, { shelves: NaN }), /between/);
    // nothing is applied when a later key is bad
    rejects(doc, setBlockParams(a.id, { shelves: 3, plinth: 500 }), /Plinth/);
  });

  it('rejects keys the catalog entry does not have', () => {
    const a = lower(0);
    const doc = wall(a);
    rejects(doc, setBlockParams(a.id, { drawers: 3 }), /no parameter "drawers"/);
    rejects(doc, setBlockParams(a.id, { toString: 1 }), /no parameter/);
    const shelf = brick('shelf', 0, 1400, 900, 40);
    rejects(wall(shelf), setBlockParams(shelf.id, { joint: 2 }), /no parameter/);
  });

  it('leaves the parameters of an unknown type alone', () => {
    const odd = brick('acme.unknown', 0, 0, 500, 500, { params: { a: 1 } });
    rejects(wall(odd), setBlockParams(odd.id, { a: 2 }), /Unknown brick type "acme.unknown"/);
  });

  it('only works on bricks', () => {
    const doc = createWallPanelingExample();
    rejects(doc, setBlockParams(firstFacade(doc).regions[0].id, { shelves: 1 }), /not a brick/);
  });

  it('like every brick operation, it refuses a brick that is not valid where it stands', () => {
    // the wall shrinks under the brick: it has to be moved back inside before it can be edited
    const a = lower(3600);
    const doc = wall(a);
    const shrunk = applyOp(doc, setFacadeParams(fid(doc), { width: 4000 }));
    rejects(shrunk, setBlockParams(a.id, { shelves: 2 }), /beyond the façade/);
    const fixed = applyOp(shrunk, setBlock(a.id, { x: 3400 }));
    expect(blockOf(applyOp(fixed, setBlockParams(a.id, { shelves: 2 })), a.id).block.params.shelves).toBe(2);
  });
});

describe('swapBlockType', () => {
  it('turns a lower cabinet into a drawer unit in place', () => {
    const a = lower(600, { material: 'mat_anthracite', frontMaterial: 'mat_walnut', standoff: 18 });
    const doc = applyOp(wall(a), setBlockParams(a.id, { plinth: 150, shelves: 3 }));
    const next = applyOp(doc, swapBlockType(a.id, 'drawerUnit'));
    const r = blockOf(next, a.id);
    expect(r.id).toBe(a.id);
    expect(r.extrude).toEqual({ ...a.extrude });
    expect(r).toMatchObject({ name: 'Drawer unit', semantic: 'cabinet', material: 'mat_anthracite', rev: 2 });
    expect(r.block).toEqual({
      type: 'drawerUnit',
      x: 600,
      z: 0,
      width: 600,
      height: 820,
      frontMaterial: 'mat_walnut',
      // the plinth carries over, shelves and doors are gone, drawers start at the default
      params: { plinth: 150, drawers: 3 },
    });
    expect(solidIds(next).map((id) => id.split('/')[1])).toEqual(['back', 'side-l', 'side-r', 'bottom', 'top', 'kick', 'drawer-1', 'drawer-2', 'drawer-3']);
    expect(blockOf(doc, a.id).block.type).toBe('lowerCabinet');
  });

  it('moves the brick to the anchor of the new type', () => {
    const a = lower(0);
    const doc = wall(a);
    // datum: hangs at 1460; 820 x 580 fit the upper ranges and stay
    const up = blockOf(applyOp(doc, swapBlockType(a.id, 'upperCabinet')), a.id);
    expect(up.block).toMatchObject({ z: 1460, height: 820, params: { plinth: 100, shelves: 1, doors: 0 } });
    expect(up.extrude.thickness).toBe(580);
    // floor: back down to 0
    const u = upper(600);
    const down = blockOf(applyOp(wall(u), swapBlockType(u.id, 'lowerCabinet')), u.id);
    expect(down.block).toMatchObject({ z: 0, height: 720, params: { plinth: 0, shelves: 2, doors: 0 } });
    expect(down.extrude.thickness).toBe(340);
    // free and support anchors leave z alone
    expect(blockOf(applyOp(wall(u), swapBlockType(u.id, 'openUnit')), u.id).block.z).toBe(1460);
    const shelf = brick('shelf', 0, 900, 900, 40);
    expect(blockOf(applyOp(wall(shelf), swapBlockType(shelf.id, 'countertop')), shelf.id).block.z).toBe(900);
  });

  it('keeps height and depth where the new range allows, else takes the new default', () => {
    const a = lower(0);
    const doc = wall(a);
    const tall = blockOf(applyOp(doc, swapBlockType(a.id, 'tallCabinet')), a.id);
    expect([tall.block.height, tall.extrude.thickness]).toEqual([2180, 580]);
    expect(tall.block.params).toEqual({ plinth: 100, shelves: 1, doors: 0 });

    const skin = blockOf(applyOp(doc, swapBlockType(a.id, 'panel')), a.id);
    expect(skin).toMatchObject({ semantic: 'panel', name: 'Wall panel', material: 'mat_white_lacquer' });
    expect(skin.block).toMatchObject({ z: 0, width: 600, height: 820, frontMaterial: 'mat_oak', params: { joint: 3 } });
    expect(skin.extrude.thickness).toBe(18);

    const u = upper(0);
    const shelf = blockOf(applyOp(wall(u), swapBlockType(u.id, 'shelf')), u.id);
    expect([shelf.block.z, shelf.block.height, shelf.extrude.thickness]).toEqual([1460, 40, 340]);
    expect(shelf.block.params).toEqual({});
  });

  it('a ceiling-high panel becomes a default-height cabinet, and back to the ceiling', () => {
    const p = panel(0);
    const doc = wall(p);
    const cab = applyOp(doc, swapBlockType(p.id, 'lowerCabinet'));
    expect(blockOf(cab, p.id).block.height).toBe(820);
    expect(blockOf(cab, p.id).extrude.thickness).toBe(580);
    // 820 is a legal panel height, so it stays; a height outside the range falls back to "up to the ceiling"
    expect(blockOf(applyOp(cab, swapBlockType(p.id, 'panel')), p.id).block.height).toBe(820);
    const shelf = brick('shelf', 0, 0, 600, 40);
    expect(blockOf(applyOp(wall(shelf), swapBlockType(shelf.id, 'panel')), shelf.id).block.height).toBeNull();
    // a ceiling height that fits the new range is kept as "up to the ceiling"
    const low = applyOp(doc, setFacadeParams(fid(doc), { height: 2600 }));
    expect(blockOf(applyOp(low, swapBlockType(p.id, 'tallCabinet')), p.id).block.height).toBeNull();
    expect(blockOf(applyOp(doc, swapBlockType(p.id, 'tallCabinet')), p.id).block.height).toBe(2180);
  });

  it('clamps the width and shared parameters into the new range', () => {
    const shelf = brick('shelf', 0, 0, 2400, 40);
    const cab = blockOf(applyOp(wall(shelf), swapBlockType(shelf.id, 'lowerCabinet')), shelf.id);
    expect(cab.block.width).toBe(1200);
    const strip = brick('panel', 0, 0, 100, null);
    expect(blockOf(applyOp(wall(strip), swapBlockType(strip.id, 'openUnit')), strip.id).block.width).toBe(300);

    // a stored value beyond the limit (an older file, say) is clamped rather than carried over
    const a = lower(0);
    a.block.params.shelves = 40;
    expect(blockOf(applyOp(wall(a), swapBlockType(a.id, 'tallCabinet')), a.id).block.params.shelves).toBe(8);
  });

  it('marks substituted sizes as assumed and leaves the others', () => {
    const a = lower(0);
    let doc = wall(a);
    for (const key of ['width', 'height', 'thickness']) doc = applyOp(doc, setProvenance(a.id, key, 'measured'));
    const tall = blockOf(applyOp(doc, swapBlockType(a.id, 'tallCabinet')), a.id);
    expect(tall.provenance).toEqual({ width: 'measured', height: 'assumed', thickness: 'measured', standoff: 'derived' });
    const skin = blockOf(applyOp(doc, swapBlockType(a.id, 'panel')), a.id);
    expect(skin.provenance).toEqual({ width: 'measured', height: 'measured', thickness: 'assumed', standoff: 'derived' });
  });

  it('keeps a name the user chose', () => {
    const a = lower(0, { name: 'Sink base' });
    expect(blockOf(applyOp(wall(a), swapBlockType(a.id, 'drawerUnit')), a.id).name).toBe('Sink base');
  });

  it('gives an unknown type a catalog type', () => {
    const odd = brick('acme.unknown', 600, 0, 500, 700, { depth: 400, params: { shelves: 3, a: 1 } });
    const r = blockOf(applyOp(wall(odd), swapBlockType(odd.id, 'lowerCabinet')), odd.id);
    expect(r).toMatchObject({ name: 'Lower cabinet', semantic: 'cabinet' });
    expect(r.block).toMatchObject({ type: 'lowerCabinet', x: 600, width: 500, height: 700, params: { plinth: 100, shelves: 3, doors: 0 } });
  });

  it('rejects unknown types and swaps that would collide', () => {
    const a = lower(0);
    const u = upper(0);
    const doc = wall(a, u);
    rejects(doc, swapBlockType(a.id, 'acme.unknown'), /Unknown brick type "acme.unknown"/);
    rejects(doc, swapBlockType(u.id, 'lowerCabinet'), /overlap/i); // would drop onto the cabinet below
    rejects(doc, swapBlockType(a.id, 'tallCabinet'), /overlap/i); // would grow into the cabinet above
    const high = brick('shelf', 0, 2700, 900, 40);
    rejects(wall(high), swapBlockType(high.id, 'openUnit'), /beyond the façade/);
  });

  it('swapping to the same type changes nothing', () => {
    const u = brick('upperCabinet', 0, 1500, 600, 720);
    const doc = wall(u);
    expect(firstFacade(applyOp(doc, swapBlockType(u.id, 'upperCabinet')))).toEqual(firstFacade(doc));
  });
});

describe('existing operations on bricks', () => {
  it('setExtrude changes depth and standoff and re-validates', () => {
    const p = panel(0);
    const a = lower(0, { standoff: 18 });
    const doc = wall(p, a);
    const deeper = applyOp(doc, setExtrude(a.id, { thickness: 600 }));
    expect(blockOf(deeper, a.id).extrude).toMatchObject({ thickness: 600, standoff: 18 });
    expect(blockOf(deeper, a.id).rev).toBe(1);
    rejects(doc, setExtrude(a.id, { standoff: 0 }), /overlap/i);
    rejects(doc, setExtrude(a.id, { thickness: 700 }), /depth 700 mm is outside/);
    rejects(doc, setExtrude(p.id, { thickness: 60 }), /depth/); // panels are 8-40 mm
    rejects(doc, setExtrude(a.id, { thickness: 0 }), /positive/);
    rejects(doc, setExtrude(a.id, { standoff: -1 }), /negative/);
  });

  it('setExtrude on other regions is not held to brick rules', () => {
    const doc = createWallPanelingExample();
    const id = firstFacade(doc).regions[0].id;
    expect(firstFacade(applyOp(doc, setExtrude(id, { thickness: 700, standoff: 5 }))).regions[0].extrude).toMatchObject({ thickness: 700, standoff: 5 });
  });

  it('setPattern refuses bricks', () => {
    const a = lower(0);
    const doc = wall(a);
    rejects(doc, setPattern(a.id, { count: 3, spacing: 700, axis: 'x' }), /cannot be patterned/);
    rejects(doc, setPattern(a.id, null), /cannot be patterned/);
    expect(blockOf(doc, a.id).pattern).toBeNull();
  });

  it('deleteRegion frees the slot', () => {
    const a = lower(0);
    const b = lower(600);
    const doc = wall(a, b);
    const next = applyOp(doc, deleteRegion(a.id));
    expect(firstFacade(next).regions.map((r) => r.id)).toEqual([b.id]);
    expect(firstFacade(next).rev).toBe(firstFacade(doc).rev + 1);
    expect(blockOf(applyOp(next, setBlock(b.id, { x: 0 })), b.id).block.x).toBe(0);
  });

  it('renameEntity, setProvenance and setRegionParams work on bricks', () => {
    const a = lower(0);
    let doc = wall(a);
    doc = applyOp(doc, renameEntity(a.id, 'Sink base'));
    doc = applyOp(doc, setProvenance(a.id, 'width', 'measured'));
    doc = applyOp(doc, setRegionParams(a.id, { material: 'mat_anthracite', visible: false }));
    expect(blockOf(doc, a.id)).toMatchObject({
      name: 'Sink base',
      material: 'mat_anthracite',
      visible: false,
      rev: 3,
      provenance: { width: 'measured', height: 'assumed', thickness: 'assumed', standoff: 'derived' },
    });
    expect(solidIds(doc)).toEqual([]);
    // hidden or not, the slot stays taken
    rejects(doc, addBlocks(fid(doc), [lower(300)]), /overlap/i);
  });

  it('batch keeps several brick operations in one atomic step', () => {
    const a = lower(0);
    const doc = wall(a);
    const b = lower(600);
    const next = applyOp(doc, batch(addBlocks(fid(doc), [b]), setBlock(b.id, { width: 900 }), setBlockParams(b.id, { shelves: 2 })));
    expect(next.revision).toBe(doc.revision + 1);
    expect(blockOf(next, b.id).block).toMatchObject({ width: 900, params: { shelves: 2 } });
    rejects(doc, batch(addBlocks(fid(doc), [lower(1200)]), setBlock(a.id, { width: 1250 })), /width/);
  });

  it('a clone lands next to its source', () => {
    const a = lower(0, { standoff: 18 });
    const doc = wall(a);
    const copy = cloneBlockRegion(blockOf(doc, a.id), { x: 600, z: 0 });
    const next = applyOp(doc, addBlocks(fid(doc), [copy]));
    expect(blockOf(next, copy.id).block).toEqual({ ...blockOf(doc, a.id).block, x: 600 });
    expect(validateBlocks(firstFacade(next), [a.id, copy.id])).toBeNull();
  });
});
