import { beforeEach, describe, expect, it } from 'vitest';
import { BLOCK_CATALOG } from '../core/blocks/catalog';
import { blockRect } from '../core/blocks/geometry';
import { collectObstacles } from '../core/blocks/placement';
import { createWallPanelingExample } from '../core/examples/wallPaneling';
import { createBlockRegion, createDocument, createFacade, createSketchRegion } from '../core/model/factory';
import { firstFacade } from '../core/model/query';
import type { BlockRegion, KadDocument } from '../core/model/types';
import { addBlocks, addRegion, applyOp, deleteRegion, rectangleOp, setBlock, setFacadeParams } from '../core/ops/operations';
import * as derived from './derived';
import { getDrawings, getModel, getObstacles } from './modelCache';
import { type PointerInput, useStore } from './store';

const PX_PER_MM = 0.2;
const s = () => useStore.getState();
const facade = () => firstFacade(s().doc);
const bricks = () => facade().regions.filter((r): r is BlockRegion => r.source === 'block');
const rects = () => bricks().map((b) => blockRect(b, facade().height));
const xs = () => bricks().map((b) => b.block.x);
const model = () => getModel(s().doc, s().activeFacadeId);
const issueCodes = () => model().issues.map((i) => i.code);

/** A pointer over the 2D view at façade-local (x, z), with a matching screen position. */
const at = (x: number, z: number, over: Partial<PointerInput> = {}): PointerInput => ({
  cursor: { x, y: z },
  pxPerMm: PX_PER_MM,
  sx: x * PX_PER_MM,
  sy: (2800 - z) * PX_PER_MM,
  shift: false,
  alt: false,
  source: '2d',
  ...over,
});
/** Moves the pointer and clicks. */
const click = (x: number, z: number, over: Partial<PointerInput> = {}): boolean => {
  s().pointerAt(at(x, z, over));
  return s().commitGhost();
};

const emptyWall = (width = 4200, height = 2800): KadDocument => createDocument({ facade: { width, height } });

/** A pristine store on the given document: select tool, no brush, no remembered brushes. */
function open(doc: KadDocument): void {
  s().setTool('select');
  s().load(doc);
  useStore.setState({ brush: null });
}

/** Adds a default-sized brick straight through the operation, bypassing the brick tool. */
function stamp(type: string, x: number, over: { z?: number; width?: number; height?: number | null } = {}): BlockRegion {
  const def = BLOCK_CATALOG.find((d) => d.type === type)!;
  const height = over.height !== undefined ? over.height : def.toCeiling ? null : def.height.def;
  const region = createBlockRegion(facade().id, type, { x, z: over.z ?? def.defaultZ, width: over.width ?? def.width.def, height });
  expect(s().apply(addBlocks(facade().id, [region]), 'stamp')).toBe(true);
  return region;
}

/** Tall unit, end panel, five lowers and five uppers, placed with the brick tool in four clicks. */
function buildReferenceWall(): void {
  s().armBrick('tallCabinet');
  expect(click(200, 500)).toBe(true);
  s().armBrick('panel');
  expect(click(4000, 1400)).toBe(true);
  s().armBrick('lowerCabinet');
  expect(click(2000, 300, { shift: true })).toBe(true);
  s().armBrick('upperCabinet');
  expect(click(2000, 1800, { shift: true })).toBe(true);
}

beforeEach(() => open(emptyWall()));

describe('modelCache', () => {
  it('derives a model once per document and façade, and drawings once per model', () => {
    const doc = createWallPanelingExample();
    const id = firstFacade(doc).id;
    const m = getModel(doc, id);
    expect(getModel(doc, id)).toBe(m);
    expect(getDrawings(m)).toBe(getDrawings(m));
    expect(getDrawings(m).length).toBeGreaterThan(0);
    expect(getModel(createWallPanelingExample(), id)).not.toBe(m);
  });

  it('derives the façade that was asked for, and the first one for an unknown id', () => {
    const doc = emptyWall();
    const space = doc.project.spaces[0];
    const second = createFacade(space.id, { name: 'Façade B', width: 3000, height: 2500 });
    space.facades.push(second);
    expect(getModel(doc, second.id).facade).toBe(second);
    expect(getModel(doc, second.id).wall.bbox.max.x).toBe(3000);
    expect(getModel(doc, 'fac_missing').facade).toBe(firstFacade(doc));
  });

  it('caches the obstacles of a model', () => {
    const m = getModel(createWallPanelingExample(), 'any');
    expect(getObstacles(m)).toBe(getObstacles(m));
    expect(getObstacles(m)).toEqual(collectObstacles(m));
    expect(getObstacles(m)).toHaveLength(5);
  });

  it('derived.ts re-exports the same caches', () => {
    expect(derived.getModel).toBe(getModel);
    expect(derived.getDrawings).toBe(getDrawings);
  });
});

describe('store bricks: arming and the brush', () => {
  it('arms the catalog defaults, switches to the brick tool and clears the selection', () => {
    const sketch = createSketchRegion(facade().id);
    s().apply(addRegion(facade().id, sketch), 'sketch');
    s().select({ kind: 'region', id: sketch.id });

    s().armBrick('lowerCabinet');
    expect(s().tool).toBe('brick');
    expect(s().selection).toBeNull();
    expect(s().brush).toEqual({
      type: 'lowerCabinet',
      width: 600,
      height: 820,
      depth: 580,
      material: 'mat_white_lacquer',
      frontMaterial: 'mat_oak',
      params: { plinth: 100, shelves: 1, doors: 0 },
    });
    expect(s().ghost).toBeNull();

    s().armBrick('panel');
    expect(s().brush).toMatchObject({ type: 'panel', width: 600, height: null, depth: 18, material: 'mat_oak', frontMaterial: null });
  });

  it('drops the hover of select mode, by key and by the + handle of a hovered brick', () => {
    const src = stamp('lowerCabinet', 600);
    s().setTool('select');
    s().setHover(src.id);
    s().armBrick('shelf');
    expect(s().hover).toBeNull();

    s().setTool('select');
    s().setHover(src.id);
    expect(s().addNeighbour(src.id, 'right', { sx: 10, sy: 10, source: '2d' })).toBe(true);
    expect(s().tool).toBe('brick');
    expect(s().hover).toBeNull();
  });

  it('copies the settings of the brick it is armed from', () => {
    const src = createBlockRegion(
      facade().id,
      'lowerCabinet',
      { x: 0, z: 0, width: 900, height: 700 },
      { depth: 500, material: 'mat_walnut', frontMaterial: null, params: { shelves: 3 } },
    );
    s().armBrick('lowerCabinet', src);
    expect(s().brush).toEqual({
      type: 'lowerCabinet',
      width: 900,
      height: 700,
      depth: 500,
      material: 'mat_walnut',
      frontMaterial: null,
      params: { plinth: 100, shelves: 3, doors: 0 },
    });
    // a brick of another type is not a source for this brush
    s().armBrick('upperCabinet', src);
    expect(s().brush).toMatchObject({ type: 'upperCabinet', width: 600, height: 720, depth: 340 });
    // and the copied brush is the one remembered for its type
    s().armBrick('lowerCabinet');
    expect(s().brush).toMatchObject({ type: 'lowerCabinet', width: 900, height: 700, material: 'mat_walnut' });
  });

  it('takes only the parameters of the type from a brick, inside their limits', () => {
    const src = createBlockRegion(facade().id, 'lowerCabinet', { x: 0, z: 0, width: 600, height: 820 });
    const loaded = { ...src, block: { ...src.block, params: { shelves: 99, bogus: 1 } } };
    s().armBrick('lowerCabinet', loaded);
    expect(s().brush?.params).toEqual({ plinth: 100, shelves: 8, doors: 0 });
  });

  it('remembers the last brush of each type for the session', () => {
    s().armBrick('lowerCabinet');
    s().setBrush({ width: 900, material: 'mat_anthracite' });
    s().armBrick('upperCabinet');
    expect(s().brush).toMatchObject({ type: 'upperCabinet', width: 600 });
    s().armBrick('lowerCabinet');
    expect(s().brush).toMatchObject({ type: 'lowerCabinet', width: 900, material: 'mat_anthracite' });
    // leaving and re-entering the brick tool keeps the brick that was armed
    s().armBrick('shelf');
    s().setBrush({ width: 1200 });
    s().setTool('select');
    s().setTool('brick');
    expect(s().tool).toBe('brick');
    expect(s().brush).toMatchObject({ type: 'shelf', width: 1200 });
  });

  it('setTool("brick") without a brush arms the first catalog brick', () => {
    s().setTool('brick');
    expect(s().tool).toBe('brick');
    expect(s().brush?.type).toBe(BLOCK_CATALOG[0].type);
  });

  it('rejects an unknown type without changing tool or brush', () => {
    s().armBrick('acme.unknown');
    expect(s().tool).toBe('select');
    expect(s().brush).toBeNull();
    expect(s().error).toMatch(/unknown brick type/i);

    s().armBrick('shelf');
    const brush = s().brush;
    s().setBrush({ type: 'acme.unknown' });
    expect(s().brush).toBe(brush);
  });

  it('setBrush keeps exactly the parameters of the type, inside their limits', () => {
    s().armBrick('lowerCabinet');
    s().setBrush({ params: { shelves: 99, plinth: -5, bogus: 7, doors: Number.NaN } });
    expect(s().brush?.params).toEqual({ plinth: 0, shelves: 8, doors: 0 });
    // a patch with some of the parameters keeps the others
    s().setBrush({ params: { doors: 2 } });
    expect(s().brush?.params).toEqual({ plinth: 0, shelves: 8, doors: 2 });
    s().setBrush({ width: undefined, depth: 400 });
    expect(s().brush).toMatchObject({ width: 600, depth: 400 });
    // a number that is not finite is not a setting
    s().setBrush({ width: Number.NaN, height: Number.POSITIVE_INFINITY, depth: 450 });
    expect(s().brush).toMatchObject({ width: 600, height: 820, depth: 450 });
  });

  it('setBrush with another type switches to that type, then applies the rest of the patch', () => {
    s().armBrick('lowerCabinet');
    s().setBrush({ width: 900 });
    s().setBrush({ type: 'drawerUnit', width: 450 });
    expect(s().brush).toMatchObject({ type: 'drawerUnit', width: 450, height: 820, params: { plinth: 100, drawers: 3 } });
    s().setBrush({ type: 'lowerCabinet' });
    expect(s().brush).toMatchObject({ type: 'lowerCabinet', width: 900 });
  });

  it('setBrush without a brush does nothing', () => {
    s().setBrush({ width: 900 });
    expect(s().brush).toBeNull();
  });

  it('load forgets remembered brushes and resets the current one to the catalog defaults', () => {
    s().armBrick('lowerCabinet');
    s().setBrush({ width: 900, material: 'mat_walnut' });
    s().load(emptyWall());
    expect(s().brush).toMatchObject({ type: 'lowerCabinet', width: 600, material: 'mat_white_lacquer' });
    s().armBrick('upperCabinet');
    s().armBrick('lowerCabinet');
    expect(s().brush?.width).toBe(600);
  });
});

describe('store bricks: the ghost', () => {
  it('pointerAt does nothing unless the brick tool is armed', () => {
    s().pointerAt(at(900, 300));
    expect(s().ghost).toBeNull();
    // and the position is not remembered for a later arm
    s().armBrick('lowerCabinet');
    expect(s().ghost).toBeNull();
    // a brush alone is not enough either
    s().setTool('select');
    s().pointerAt(at(900, 300));
    expect(s().ghost).toBeNull();
  });

  it('previews one brick, snapped and labelled', () => {
    s().armBrick('lowerCabinet');
    s().pointerAt(at(250, 900));
    expect(s().ghost).toEqual({
      mode: 'single',
      status: 'ok',
      rects: [{ x: 0, z: 0, width: 600, height: 820 }],
      depth: 580,
      standoff: 0,
      snapX: 'facadeEdge',
      snapZ: 'anchor',
      guides: [
        { axis: 'x', at: 0, kind: 'facadeEdge' },
        { axis: 'z', at: 0, kind: 'anchor' },
      ],
      clearance: { left: 0, right: 3600 },
      leftover: 0,
      label: '600 x 820 x 580',
    });
    expect(s().chain).toBeNull();
    expect(s().past).toHaveLength(0);
  });

  it('does not notify subscribers while the ghost stays the same', () => {
    s().armBrick('lowerCabinet');
    let calls = 0;
    const off = useStore.subscribe(() => calls++);
    s().pointerAt(at(250, 900));
    expect(calls).toBe(1);
    const ghost = s().ghost;
    s().pointerAt(at(260, 905));
    s().pointerAt(at(240, 880));
    expect(calls).toBe(1);
    expect(s().ghost).toBe(ghost);
    s().pointerAt(at(2000, 300));
    expect(calls).toBe(2);
    off();
  });

  it('Alt places freely in 1 mm steps', () => {
    stamp('tallCabinet', 0);
    s().armBrick('lowerCabinet');
    s().pointerAt(at(1437, 500));
    expect(s().ghost).toMatchObject({ status: 'ok', snapX: 'grid', snapZ: 'anchor', rects: [{ x: 1150, z: 0 }] });
    s().pointerAt(at(1437, 500, { alt: true }));
    expect(s().ghost).toMatchObject({ status: 'ok', snapX: 'free', snapZ: 'free', rects: [{ x: 1137, z: 90 }] });
  });

  it('Shift previews the run that fills the row, with its gap', () => {
    open(emptyWall(3900));
    s().armBrick('lowerCabinet');
    s().pointerAt(at(300, 300, { shift: true }));
    expect(s().ghost).toMatchObject({
      mode: 'fill',
      status: 'ok',
      leftover: 300,
      clearance: { left: 0, right: 300 },
      label: '6 x 600 = 3600 - gap 300',
    });
    expect(s().ghost?.rects.map((r) => r.x)).toEqual([0, 600, 1200, 1800, 2400, 3000]);
    // from the right end the gap is on the left
    s().pointerAt(at(3500, 300, { shift: true }));
    expect(s().ghost?.rects.map((r) => r.x)).toEqual([300, 900, 1500, 2100, 2700, 3300]);
    expect(s().ghost?.clearance).toEqual({ left: 300, right: 0 });
  });

  it('labels an equal fill by its piece width', () => {
    open(emptyWall(4000));
    s().armBrick('panel');
    s().pointerAt(at(2000, 1400, { shift: true }));
    expect(s().ghost).toMatchObject({ mode: 'fill', status: 'ok', leftover: 0, label: '7 x 571.4 = 4000' });
    expect(s().commitGhost()).toBe(true);
    expect(bricks()).toHaveLength(7);
    expect(bricks().every((b) => b.block.height === null)).toBe(true);
    expect(rects().reduce((sum, r) => sum + r.width, 0)).toBeCloseTo(4000, 6);
    expect(model().issues).toEqual([]);
    expect(s().lastAction).toBe('Fill 7 x Wall panel');
  });

  it('shrinks into a gap narrower than the brush (fit) and commits that width', () => {
    stamp('tallCabinet', 0);
    for (let x = 600; x < 3600; x += 600) stamp('lowerCabinet', x);
    stamp('panel', 3900, { width: 300 });
    s().armBrick('lowerCabinet');
    s().pointerAt(at(3700, 300));
    expect(s().ghost).toMatchObject({ status: 'fit', standoff: 0, rects: [{ x: 3600, z: 0, width: 300, height: 820 }], label: '300 x 820 x 580' });
    expect(s().commitGhost()).toBe(true);
    expect(bricks().at(-1)!.block).toMatchObject({ x: 3600, width: 300 });
    // the brush keeps its own width
    expect(s().brush?.width).toBe(600);
  });

  it('is blocked where no brick of the minimum width fits, and a blocked ghost is not committed', () => {
    stamp('tallCabinet', 0);
    for (let x = 600; x < 3600; x += 600) stamp('lowerCabinet', x);
    stamp('panel', 3750, { width: 450 });
    s().armBrick('lowerCabinet');
    s().pointerAt(at(3700, 300));
    expect(s().ghost).toMatchObject({ status: 'blocked', reason: 'No free space on this row' });
    expect(s().ghost?.rects).toHaveLength(1);

    const { doc, past } = s();
    expect(s().commitGhost()).toBe(false);
    expect(s().doc).toBe(doc);
    expect(s().past).toBe(past);
    expect(s().lastPlacedId).toBeNull();
    // in fill mode too
    s().pointerAt(at(3700, 300, { shift: true }));
    expect(s().ghost).toMatchObject({ mode: 'fill', status: 'blocked' });
    expect(s().commitGhost()).toBe(false);
    expect(s().doc).toBe(doc);
  });

  it('blocks a brush whose size the document would refuse, with the reason', () => {
    s().armBrick('lowerCabinet');
    s().pointerAt(at(2000, 300));
    expect(s().ghost?.status).toBe('ok');

    s().setBrush({ width: 2000 });
    expect(s().ghost).toMatchObject({ status: 'blocked', reason: 'Width 2000 mm is outside 300–1200 mm' });
    expect(s().commitGhost()).toBe(false);

    s().setBrush({ width: 600, height: null });
    expect(s().ghost).toMatchObject({ status: 'blocked', reason: 'Height 2800 mm is outside 500–1000 mm' });
    s().setBrush({ height: 820, depth: 100 });
    expect(s().ghost).toMatchObject({ status: 'blocked', reason: 'Depth 100 mm is outside 300–650 mm' });
    s().setBrush({ depth: 0 });
    expect(s().ghost).toMatchObject({ status: 'blocked', reason: 'Invalid size' });

    s().setBrush({ depth: 580 });
    expect(s().ghost?.status).toBe('ok');
    expect(s().past).toHaveLength(0);
    expect(s().commitGhost()).toBe(true);
  });

  it('accepts a ceiling-high brush where the wall height is inside the catalog range', () => {
    open(emptyWall(4200, 2600));
    s().armBrick('tallCabinet');
    s().setBrush({ height: null });
    expect(click(1000, 500)).toBe(true);
    expect(bricks()[0].block.height).toBeNull();
    expect(rects()[0].height).toBe(2600);
    expect(model().issues).toEqual([]);
  });

  it('does not hold a ceiling-high panel to the catalog height', () => {
    open(emptyWall(4200, 3000));
    s().armBrick('panel');
    expect(click(1000, 500)).toBe(true);
    expect(rects()[0]).toEqual({ x: 700, z: 0, width: 600, height: 3000 });
    expect(s().commitGhost()).toBe(true); // chained
    expect(model().issues).toEqual([]);
    // a fixed height is held to it
    s().setBrush({ height: 2900 });
    expect(s().ghost).toMatchObject({ status: 'blocked', reason: 'Height 2900 mm is outside 100–2800 mm' });
  });

  it('setBrush refreshes the ghost at the pointer', () => {
    s().armBrick('lowerCabinet');
    s().pointerAt(at(2000, 300));
    s().setBrush({ width: 900, depth: 500 });
    expect(s().ghost).toMatchObject({ status: 'ok', depth: 500, rects: [{ x: 1550, width: 900 }], label: '900 x 820 x 500' });
    expect(click(2000, 300)).toBe(true);
    expect(bricks()[0]).toMatchObject({ block: { x: 1550, width: 900 }, extrude: { thickness: 500 } });
  });

  it('arming another brick refreshes the ghost at the pointer', () => {
    s().armBrick('lowerCabinet');
    s().pointerAt(at(2000, 1800));
    expect(s().ghost).toMatchObject({ status: 'ok', depth: 580, rects: [{ z: 1360, height: 820 }] });
    s().armBrick('upperCabinet');
    expect(s().ghost).toMatchObject({ status: 'ok', depth: 340, rects: [{ z: 1460, width: 600, height: 720 }] });
  });

  it('clearGhost drops the ghost, the chain and the pointer', () => {
    s().armBrick('lowerCabinet');
    expect(click(900, 300)).toBe(true);
    expect(s().ghost).not.toBeNull();
    expect(s().chain).not.toBeNull();
    s().clearGhost();
    expect(s().ghost).toBeNull();
    expect(s().chain).toBeNull();
    // nothing reappears until the pointer is back over a view
    s().setBrush({ width: 900 });
    s().armBrick('upperCabinet');
    expect(s().ghost).toBeNull();
    expect(s().commitGhost()).toBe(false);
    expect(bricks()).toHaveLength(1);
  });
});

describe('store bricks: commitGhost', () => {
  it('places the brush as one undoable step and shows the next ghost at once', () => {
    s().armBrick('lowerCabinet');
    s().setBrush({ material: 'mat_walnut', frontMaterial: 'mat_anthracite', params: { plinth: 150, shelves: 2, doors: 2 } });
    const revision = s().doc.revision;
    expect(s().commitGhost()).toBe(false); // no ghost yet
    expect(click(900, 300)).toBe(true);

    expect(s().doc.revision).toBe(revision + 1);
    expect(s().past).toHaveLength(1);
    expect(s().lastAction).toBe('Place Lower cabinet');
    const [brick] = bricks();
    expect(brick).toMatchObject({
      name: 'Lower cabinet',
      material: 'mat_walnut',
      semantic: 'cabinet',
      extrude: { thickness: 580, standoff: 0 },
      block: { type: 'lowerCabinet', x: 600, z: 0, width: 600, height: 820, frontMaterial: 'mat_anthracite', params: { plinth: 150, shelves: 2, doors: 2 } },
      provenance: { width: 'assumed', height: 'assumed', thickness: 'assumed', standoff: 'derived' },
    });
    expect(s().lastPlacedId).toBe(brick.id);
    expect(s().selection).toBeNull();
    expect(s().chain).toEqual({ lastId: brick.id, dir: 'right', sx: 180, sy: 500, source: '2d' });
    expect(s().ghost).toMatchObject({
      mode: 'single',
      status: 'ok',
      rects: [{ x: 1200, z: 0, width: 600, height: 820 }],
      snapX: 'contact',
      guides: [{ axis: 'x', at: 1200, kind: 'contact' }],
      clearance: { left: 0, right: 2400 },
      label: '600 x 820 x 580',
    });

    s().undo();
    expect(bricks()).toHaveLength(0);
  });

  it('chains six lowers along the row, then reports the row as full (acceptance)', () => {
    s().armBrick('lowerCabinet');
    expect(click(900, 300)).toBe(true);
    expect(xs()).toEqual([600]);
    for (let k = 0; k < 5; k++) {
      // a few px of hand tremor between clicks keeps the chain
      if (k % 2 === 1) s().pointerAt(at(900, 300, { sx: 183, sy: 504 }));
      expect(s().commitGhost()).toBe(true);
    }
    expect(xs()).toEqual([600, 1200, 1800, 2400, 3000, 3600]);
    expect(s().past).toHaveLength(6);

    const { doc, past } = s();
    expect(s().ghost).toMatchObject({ status: 'blocked', reason: 'Row is full' });
    expect(s().commitGhost()).toBe(false);
    expect(s().ghost?.reason).toBe('Row is full');
    expect(s().doc.revision).toBe(doc.revision);
    expect(s().doc).toBe(doc);
    expect(s().past).toBe(past);
    expect(s().past).toHaveLength(6);
    expect(model().issues).toEqual([]);
  });

  it('leaves the chain when the pointer moves more than 8 px or to the other view', () => {
    s().armBrick('lowerCabinet');
    expect(click(900, 300)).toBe(true);
    const chain = s().chain;

    s().pointerAt(at(900, 300, { sx: 180 + 8, sy: 500 }));
    expect(s().chain).toBe(chain);
    expect(s().ghost?.rects[0].x).toBe(1200);

    s().pointerAt(at(900, 300, { sx: 180 + 8.5, sy: 500 }));
    expect(s().chain).toBeNull();
    // back to cursor placement: the ghost slides off the brick under the cursor
    expect(s().ghost).toMatchObject({ status: 'ok', rects: [{ x: 1200 }] });

    expect(click(2500, 300)).toBe(true);
    expect(s().chain).not.toBeNull();
    s().pointerAt(at(2500, 300, { source: '3d' }));
    expect(s().chain).toBeNull();
    expect(s().ghost?.snapX).not.toBe('facadeEdge');
  });

  it('ties the chain to the latest click, so the pointer may drift between clicks', () => {
    s().armBrick('lowerCabinet');
    expect(click(900, 300)).toBe(true); // at (180, 500) px
    expect(click(900, 300, { sx: 186, sy: 500 })).toBe(true);
    expect(s().chain).toMatchObject({ sx: 186, sy: 500 });
    s().pointerAt(at(900, 300, { sx: 192, sy: 500 })); // 12 px from the first click, 6 from the last
    expect(s().chain).not.toBeNull();
    expect(s().commitGhost()).toBe(true);
    expect(xs()).toEqual([600, 1200, 1800]);
  });

  it('Shift leaves the chain: the preview and the commit are the fill', () => {
    s().armBrick('lowerCabinet');
    expect(click(900, 300)).toBe(true);
    s().pointerAt(at(900, 300, { shift: true }));
    expect(s().chain).toBeNull();
    expect(s().ghost).toMatchObject({ mode: 'fill', status: 'ok', label: '5 x 600 = 3000' });
    expect(s().commitGhost()).toBe(true);
    expect(xs()).toEqual([600, 1200, 1800, 2400, 3000, 3600]);
    expect(s().past).toHaveLength(2);
    expect(s().lastAction).toBe('Fill 5 x Lower cabinet');
    // a fill does not start a chain
    expect(s().chain).toBeNull();
    expect(s().lastPlacedId).toBe(bricks().at(-1)!.id);
  });

  it('chains to the left when the slot on the right is taken, and keeps that direction', () => {
    stamp('tallCabinet', 3600);
    s().armBrick('lowerCabinet');
    expect(click(3300, 300)).toBe(true);
    expect(s().chain?.dir).toBe('left');
    expect(s().ghost).toMatchObject({ status: 'ok', guides: [{ axis: 'x', at: 3000, kind: 'contact' }], clearance: { left: 2400, right: 0 } });
    expect(s().commitGhost()).toBe(true);
    expect(s().commitGhost()).toBe(true);
    expect(s().chain?.dir).toBe('left');
    expect(bricks().filter((b) => b.block.type === 'lowerCabinet').map((b) => b.block.x)).toEqual([3000, 2400, 1800]);
  });

  it('a chained brick takes the brush as it is now', () => {
    s().armBrick('lowerCabinet');
    expect(click(900, 300)).toBe(true);
    s().setBrush({ width: 900, depth: 400 });
    expect(s().ghost).toMatchObject({ status: 'ok', depth: 400, rects: [{ x: 1200, width: 900 }] });
    expect(s().commitGhost()).toBe(true);
    expect(bricks()[1]).toMatchObject({ block: { x: 1200, width: 900 }, extrude: { thickness: 400 } });
    // a size the document would refuse blocks the chained ghost too, with that reason
    s().setBrush({ width: 2000 });
    expect(s().ghost).toMatchObject({ status: 'blocked', reason: 'Width 2000 mm is outside 300–1200 mm' });
    s().setBrush({ width: 0 });
    expect(s().ghost).toMatchObject({ status: 'blocked', reason: 'Width 0 mm is outside 300–1200 mm' });
    s().setBrush({ width: 900, height: null });
    expect(s().ghost).toMatchObject({ status: 'blocked', reason: 'Height 2800 mm is outside 500–1000 mm' });
    expect(s().commitGhost()).toBe(false);
    expect(bricks()).toHaveLength(2);
    // another type starts a new row
    s().setBrush({ type: 'drawerUnit' });
    expect(s().chain).toBeNull();
  });

  it('checks the chained slot at the depth of the brush, not of the last brick', () => {
    // a unit hung 350 mm off the wall: a 300 deep brick passes behind it, a 500 deep one does not
    const hung = stamp('lowerCabinet', 1200);
    expect(s().apply(setBlock(hung.id, { standoff: 350 }), 'hang')).toBe(true);
    s().armBrick('lowerCabinet');
    s().setBrush({ depth: 300 });
    expect(click(900, 300)).toBe(true);
    expect(s().ghost).toMatchObject({ status: 'ok', depth: 300, rects: [{ x: 1200 }] });
    s().setBrush({ depth: 500 });
    expect(s().ghost).toMatchObject({ status: 'blocked', reason: 'Row is full', depth: 500, rects: [{ x: 1200, width: 600 }] });
    expect(s().commitGhost()).toBe(false);
    expect(s().error).toBeNull();
  });

  it('chains a ceiling-high brush at the height left above its row', () => {
    open(emptyWall(4200, 2400));
    s().armBrick('upperCabinet');
    s().setBrush({ height: null });
    expect(click(900, 1900)).toBe(true);
    expect(s().ghost).toMatchObject({ status: 'ok', rects: [{ x: 1200, z: 1460, width: 600, height: 940 }] });
    expect(s().commitGhost()).toBe(true);
    expect(bricks().map((b) => b.block.height)).toEqual([null, null]);
    expect(rects()[1]).toEqual({ x: 1200, z: 1460, width: 600, height: 940 });
    expect(model().issues).toEqual([]);
  });

  it('arming a brick ends the chain', () => {
    s().armBrick('lowerCabinet');
    expect(click(900, 300)).toBe(true);
    expect(s().chain).not.toBeNull();
    s().armBrick('lowerCabinet');
    expect(s().chain).toBeNull();
    expect(s().ghost).toMatchObject({ status: 'ok', snapX: 'contact', rects: [{ x: 1200 }] });
    expect(s().lastPlacedId).toBe(bricks()[0].id);
  });

  it('a chain whose brick was deleted falls back to the cursor', () => {
    s().armBrick('lowerCabinet');
    expect(click(900, 300)).toBe(true);
    expect(s().apply(deleteRegion(bricks()[0].id), 'Delete')).toBe(true);
    s().pointerAt(at(900, 300));
    expect(s().chain).toBeNull();
    expect(s().ghost).toMatchObject({ status: 'ok', rects: [{ x: 600 }] });
  });

  it('builds the reference wall in four steps and restores it exactly (acceptance)', () => {
    s().armBrick('tallCabinet');
    expect(click(200, 500)).toBe(true);
    expect(rects()[0]).toEqual({ x: 0, z: 0, width: 600, height: 2180 });

    s().armBrick('panel');
    expect(click(4000, 1400)).toBe(true);
    expect(bricks()[1].block).toMatchObject({ x: 3600, z: 0, width: 600, height: null });
    expect(bricks()[1].extrude.thickness).toBe(18);

    s().armBrick('lowerCabinet');
    expect(click(2000, 300, { shift: true })).toBe(true);
    const lowers = bricks().slice(2);
    expect(lowers.map((b) => b.block.x)).toEqual([600, 1200, 1800, 2400, 3000]);
    expect(lowers.every((b) => b.block.z === 0 && b.block.height === 820 && b.extrude.thickness === 580)).toBe(true);

    s().armBrick('upperCabinet');
    expect(click(2000, 1800, { shift: true })).toBe(true);
    const uppers = bricks().slice(7);
    expect(uppers.map((b) => b.block.x)).toEqual([600, 1200, 1800, 2400, 3000]);
    expect(uppers.every((b) => b.block.z === 1460 && b.block.height === 720 && b.extrude.thickness === 340)).toBe(true);

    expect(bricks()).toHaveLength(12);
    expect(model().solids).toHaveLength(92);
    expect(model().blocks).toHaveLength(12);
    expect(s().past).toHaveLength(4);
    expect(s().past.map((h) => h.label)).toEqual(['Place Tall cabinet', 'Place Wall panel', 'Fill 5 x Lower cabinet', 'Fill 5 x Upper cabinet']);
    expect(model().issues).toEqual([]);

    const ids = bricks().map((b) => b.id);
    const built = s().doc;
    for (let k = 0; k < 4; k++) s().undo();
    expect(bricks()).toHaveLength(0);
    expect(s().past).toHaveLength(0);
    for (let k = 0; k < 4; k++) s().redo();
    expect(bricks().map((b) => b.id)).toEqual(ids);
    expect(s().doc).toBe(built);
  });

  it('spans a countertop over the lower units of the reference wall (acceptance)', () => {
    buildReferenceWall();
    s().armBrick('countertop');
    s().pointerAt(at(2000, 850, { shift: true }));
    expect(s().ghost).toMatchObject({ mode: 'fill', status: 'ok', snapZ: 'support', leftover: 0, label: '1 x 3000 = 3000' });
    expect(s().commitGhost()).toBe(true);

    expect(bricks()).toHaveLength(13);
    expect(s().past).toHaveLength(5);
    const top = bricks().at(-1)!;
    // acceptance.md says width 3600; that worktop would run through the end panel at 3600..4200
    expect(top.block).toMatchObject({ type: 'countertop', x: 600, z: 820, width: 3000, height: 40 });
    expect(top.extrude).toMatchObject({ thickness: 600, standoff: 0 });
    const solid = model().solids.find((x) => x.regionId === top.id)!;
    expect(solid.bbox.min.y).toBe(-600);
    expect(model().issues).toEqual([]);

    const wide = createBlockRegion(facade().id, 'countertop', { x: 600, z: 860, width: 3600, height: 40 });
    expect(s().apply(addBlocks(facade().id, [wide]), 'too wide')).toBe(false);
    expect(s().error).toMatch(/overlap/i);
  });

  it('never shows a ghost it cannot commit, and a committed ghost raises no issue', () => {
    const walls: Array<[string, () => void]> = [
      ['reference wall', () => (open(emptyWall()), buildReferenceWall())],
      ['shipped wall-paneling example', () => open(createWallPanelingExample())],
    ];
    let committed = 0;
    for (const [wall, build] of walls) {
      build();
      const base = s().doc;
      const count = bricks().length;
      const known = new Set(issueCodes());
      for (const def of BLOCK_CATALOG) {
        s().armBrick(def.type);
        for (const height of [s().brush!.height, null]) {
          s().setBrush({ height });
          for (let x = -100; x <= 4300; x += 550) {
            for (let z = -100; z <= 2900; z += 500) {
              for (const mod of [{}, { shift: true }, { alt: true }]) {
                s().pointerAt(at(x, z, mod));
                const ghost = s().ghost!;
                const where = `${wall}: ${def.type} h=${height} at (${x}, ${z}) ${JSON.stringify(mod)}`;
                if (ghost.status === 'blocked') {
                  expect(s().commitGhost(), where).toBe(false);
                  expect(s().doc, where).toBe(base);
                  continue;
                }
                expect(s().commitGhost(), `${where}: ${s().error}`).toBe(true);
                expect(bricks().length, where).toBe(count + ghost.rects.length);
                expect(issueCodes().filter((c) => !known.has(c)), where).toEqual([]);
                committed++;
                s().undo();
                expect(s().doc, where).toBe(base);
              }
            }
          }
        }
      }
    }
    expect(committed).toBeGreaterThan(1000);
  });
});

describe('store bricks: leaving the brick tool, undo, redo, load', () => {
  it('Escape returns to Select with the last placed brick selected; Delete is one undo step (acceptance)', () => {
    s().armBrick('lowerCabinet');
    expect(click(900, 300)).toBe(true);
    expect(s().commitGhost()).toBe(true);
    const last = bricks()[1];

    s().setTool('select');
    expect(s().tool).toBe('select');
    expect(s().selection).toEqual({ kind: 'region', id: last.id });
    expect(s().ghost).toBeNull();
    expect(s().chain).toBeNull();
    expect(s().lastPlacedId).toBeNull();
    expect(s().brush?.type).toBe('lowerCabinet');

    expect(s().apply(deleteRegion(last.id), 'Delete Lower cabinet')).toBe(true);
    expect(bricks()).toHaveLength(1);
    s().undo();
    expect(bricks().map((b) => b.id)).toContain(last.id);

    // the pointer of the last brick session is forgotten
    s().armBrick('lowerCabinet');
    expect(s().ghost).toBeNull();
  });

  it('keeps the selection when the last placed brick is gone or nothing was placed', () => {
    s().armBrick('lowerCabinet');
    expect(click(900, 300)).toBe(true);
    s().undo();
    s().setTool('rect');
    expect(s().tool).toBe('rect');
    expect(s().selection).toBeNull();
    expect(s().lastPlacedId).toBeNull();

    const kept = stamp('lowerCabinet', 0);
    s().armBrick('upperCabinet');
    s().select({ kind: 'region', id: kept.id });
    s().setTool('select');
    expect(s().selection).toEqual({ kind: 'region', id: kept.id });
  });

  it('switching between the other tools is unchanged', () => {
    const kept = stamp('lowerCabinet', 0);
    s().select({ kind: 'region', id: kept.id });
    s().setTool('line');
    expect(s().tool).toBe('line');
    expect(s().selection).toEqual({ kind: 'region', id: kept.id });
  });

  it('undo and redo clear the ghost and the chain', () => {
    s().armBrick('lowerCabinet');
    expect(click(900, 300)).toBe(true);
    expect(s().ghost).not.toBeNull();
    s().undo();
    expect(s().ghost).toBeNull();
    expect(s().chain).toBeNull();
    expect(s().tool).toBe('brick');

    s().pointerAt(at(900, 300));
    expect(s().ghost).toMatchObject({ status: 'ok', rects: [{ x: 600 }] });
    s().redo();
    expect(s().ghost).toBeNull();
    expect(s().chain).toBeNull();
    expect(xs()).toEqual([600]);
    // the next move shows the ghost against the restored brick
    s().pointerAt(at(900, 300));
    expect(s().ghost).toMatchObject({ status: 'ok', rects: [{ x: 1200 }] });
  });

  it('load clears the ghost, the chain and the last placed brick', () => {
    s().armBrick('lowerCabinet');
    expect(click(900, 300)).toBe(true);
    s().load(emptyWall());
    expect(s().ghost).toBeNull();
    expect(s().chain).toBeNull();
    expect(s().lastPlacedId).toBeNull();
    expect(s().tool).toBe('brick');
    expect(s().past).toHaveLength(0);
    s().setBrush({ width: 900 });
    expect(s().ghost).toBeNull();
  });
});

describe('store bricks: the browser scenario at store level', () => {
  it('tall unit, three lowers without moving the mouse, Escape, "+", five undos', () => {
    s().load(createDocument({ name: 'New project' })); // 'New'
    s().armBrick('tallCabinet'); // 3
    expect(click(250, 300)).toBe(true); // near the bottom-left of the wall
    s().armBrick('lowerCabinet'); // 1, mouse not moved
    for (let k = 0; k < 3; k++) expect(s().commitGhost()).toBe(true);
    s().setTool('select'); // Escape

    expect(bricks()).toHaveLength(4);
    const sel = s().selection;
    expect(sel).toEqual({ kind: 'region', id: bricks()[3].id });
    expect(bricks()[3]).toMatchObject({ block: { x: 1800, width: 600, height: 820 }, extrude: { thickness: 580 } });

    expect(s().addNeighbour(bricks()[3].id, 'right', { sx: 500, sy: 400, source: '2d' })).toBe(true); // '+' disc
    expect(bricks()).toHaveLength(5);
    expect(xs()).toEqual([0, 600, 1200, 1800, 2400]);
    for (let k = 0; k < 5; k++) s().undo();
    expect(bricks()).toHaveLength(0);
    expect(s().past).toHaveLength(0);
  });
});

describe('store bricks: addNeighbour', () => {
  it('clones the brick into the next slot and selects the clone', () => {
    const src = stamp('lowerCabinet', 600, { width: 900 });
    expect(s().addNeighbour(src.id, 'right')).toBe(true);
    expect(s().past).toHaveLength(2);
    expect(s().lastAction).toBe('Add neighbour');
    const clone = bricks()[1];
    expect(clone.id).not.toBe(src.id);
    expect(clone.extrude.id).not.toBe(src.extrude.id);
    expect(clone.block).toEqual({ ...src.block, x: 1500 });
    expect(s().selection).toEqual({ kind: 'region', id: clone.id });
    expect(s().tool).toBe('select');

    expect(s().addNeighbour(src.id, 'left')).toBe(false); // 900 does not fit in 0..600
    s().setError(null);
    expect(s().addNeighbour(clone.id, 'left')).toBe(false); // taken by the source
    expect(s().error).toBe('No room on that side');
    expect(s().past).toHaveLength(2);
    expect(s().addNeighbour(src.id, 'up')).toBe(true);
    expect(bricks()[2].block).toMatchObject({ x: 600, z: 820, width: 900, height: 820 });
    expect(model().issues).toEqual([]);
  });

  it('reports a side without room and leaves the document alone', () => {
    const src = stamp('lowerCabinet', 3600);
    const { doc, past } = s();
    expect(s().addNeighbour(src.id, 'right')).toBe(false);
    expect(s().error).toBe('No room on that side');
    expect(s().doc).toBe(doc);
    expect(s().past).toBe(past);
    expect(s().selection).toBeNull();
  });

  it('keeps a ceiling-high brick ceiling-high and has no room above it', () => {
    const src = stamp('panel', 0);
    expect(s().addNeighbour(src.id, 'right')).toBe(true);
    expect(bricks()[1].block).toMatchObject({ x: 600, z: 0, width: 600, height: null });
    expect(s().addNeighbour(src.id, 'up')).toBe(false);
    expect(s().error).toBe('No room on that side');
  });

  it('refuses a region that is not a brick', () => {
    const sketch = createSketchRegion(facade().id);
    s().apply(addRegion(facade().id, sketch), 'sketch');
    const { doc } = s();
    expect(s().addNeighbour(sketch.id, 'right')).toBe(false);
    expect(s().addNeighbour('reg_missing', 'right')).toBe(false);
    expect(s().doc).toBe(doc);
  });

  it('returns false when the document refuses the clone', () => {
    // a brick below the catalog minimum, as a hand-edited file could contain
    const doc = emptyWall();
    const narrow = createBlockRegion(firstFacade(doc).id, 'lowerCabinet', { x: 600, z: 0, width: 250, height: 820 });
    firstFacade(doc).regions.push(narrow);
    open(doc);
    expect(s().addNeighbour(narrow.id, 'right', { sx: 0, sy: 0, source: '2d' })).toBe(false);
    expect(s().error).toMatch(/width 250 mm is outside/i);
    expect(s().doc).toBe(doc);
    expect(s().selection).toBeNull();
    expect(s().tool).toBe('select');
    expect(s().chain).toBeNull();
  });

  it('clones a brick of an unknown type but cannot arm it', () => {
    const src = createBlockRegion(facade().id, 'acme.unknown', { x: 600, z: 0, width: 500, height: 500 });
    expect(s().apply(addBlocks(facade().id, [src]), 'stamp')).toBe(true);
    expect(s().addNeighbour(src.id, 'right', { sx: 0, sy: 0, source: '2d' })).toBe(true);
    expect(bricks().map((b) => [b.block.type, b.block.x])).toEqual([['acme.unknown', 600], ['acme.unknown', 1100]]);
    expect(s().selection).toEqual({ kind: 'region', id: bricks()[1].id });
    expect(s().tool).toBe('select');
    expect(s().error).toBeNull();
  });

  it('armed from within the brick tool: the chain is tied to the handle, not to the old pointer', () => {
    const src = stamp('lowerCabinet', 600);
    s().armBrick('lowerCabinet');
    s().pointerAt(at(3000, 300));
    expect(s().addNeighbour(src.id, 'right', { sx: 10, sy: 10, source: '2d' })).toBe(true);
    expect(s().ghost).toMatchObject({ status: 'ok', rects: [{ x: 1800 }] });
    expect(s().commitGhost()).toBe(true);
    expect(s().chain).toMatchObject({ sx: 10, sy: 10 });
    expect(s().ghost).toMatchObject({ status: 'ok', rects: [{ x: 2400 }] });
  });

  it('armed: a chain whose brick is deleted ends with the next refresh', () => {
    const src = stamp('lowerCabinet', 600);
    expect(s().addNeighbour(src.id, 'right', { sx: 10, sy: 10, source: '2d' })).toBe(true);
    expect(s().apply(deleteRegion(bricks()[1].id), 'Delete')).toBe(true);
    s().setBrush({});
    expect(s().chain).toBeNull();
    expect(s().ghost).toBeNull();
  });

  it('armed: continues with the brick tool from the handle, one brick per click', () => {
    const src = stamp('lowerCabinet', 600, { width: 900 });
    s().select({ kind: 'region', id: src.id });
    expect(s().addNeighbour(src.id, 'right', { sx: 300, sy: 480, source: '2d' })).toBe(true);
    const clone = bricks()[1];
    expect(s().tool).toBe('brick');
    expect(s().selection).toBeNull();
    expect(s().brush).toMatchObject({ type: 'lowerCabinet', width: 900 });
    expect(s().lastPlacedId).toBe(clone.id);
    expect(s().chain).toEqual({ lastId: clone.id, dir: 'right', sx: 300, sy: 480, source: '2d' });
    expect(s().ghost).toMatchObject({ status: 'ok', rects: [{ x: 2400, z: 0, width: 900, height: 820 }] });

    // click again without moving, then with the pointer reported next to the handle
    expect(s().commitGhost()).toBe(true);
    s().pointerAt(at(1700, 400, { sx: 303, sy: 484 }));
    expect(s().ghost).toMatchObject({ status: 'ok', rects: [{ x: 3300 }] });
    expect(s().commitGhost()).toBe(true);
    expect(s().ghost).toMatchObject({ status: 'blocked', reason: 'Row is full' });
    expect(s().commitGhost()).toBe(false);
    expect(xs()).toEqual([600, 1500, 2400, 3300]);
    expect(s().past).toHaveLength(4);

    s().setTool('select');
    expect(s().selection).toEqual({ kind: 'region', id: bricks()[3].id });
  });

  it('armed upwards: stacks until the ceiling', () => {
    const src = stamp('openUnit', 1000);
    expect(s().addNeighbour(src.id, 'up', { sx: 10, sy: 10, source: '3d' })).toBe(true);
    expect(s().chain).toMatchObject({ dir: 'up', source: '3d' });
    expect(s().ghost).toMatchObject({ status: 'ok', snapZ: 'support', guides: [{ axis: 'z', at: 1600, kind: 'support' }] });
    expect(s().commitGhost()).toBe(true);
    expect(bricks().map((b) => b.block.z)).toEqual([0, 800, 1600]);
    // blocked: the ghost keeps the slot it could not take
    expect(s().ghost).toMatchObject({ status: 'blocked', reason: 'Row is full', rects: [{ x: 1000, z: 2400, width: 800, height: 800 }] });
    expect(s().commitGhost()).toBe(false);
  });
});

describe('store bricks: nudgeSelection', () => {
  it('moves by one module until it touches the neighbour, then reports no change (acceptance)', () => {
    const brick = stamp('lowerCabinet', 600);
    stamp('lowerCabinet', 1300);
    s().select({ kind: 'region', id: brick.id });
    const x = () => bricks()[0].block.x;

    expect(s().nudgeSelection(1, 0, false)).toBe(true);
    expect(x()).toBe(650);
    expect(s().nudgeSelection(1, 0, false)).toBe(true);
    expect(x()).toBe(700);
    const { doc, past } = s();
    expect(past).toHaveLength(4);
    expect(s().nudgeSelection(1, 0, false)).toBe(false);
    expect(s().nudgeSelection(1, 0, true)).toBe(false);
    expect(s().doc).toBe(doc);
    expect(s().past).toBe(past);

    expect(s().nudgeSelection(-1, 0, true)).toBe(true);
    expect(x()).toBe(699);
    expect(s().lastAction).toBe('Nudge brick');
    s().undo();
    expect(x()).toBe(700);
  });

  it('stops flush against a neighbour closer than one step', () => {
    const brick = stamp('lowerCabinet', 600);
    stamp('lowerCabinet', 1230);
    s().select({ kind: 'region', id: brick.id });
    expect(s().nudgeSelection(1, 0, false)).toBe(true);
    expect(bricks()[0].block.x).toBe(630);
    expect(s().nudgeSelection(1, 0, false)).toBe(false);
    expect(s().error).toBeNull();
  });

  it('moves vertically and stops at the façade edges', () => {
    const brick = stamp('shelf', 1000, { z: 30 });
    s().select({ kind: 'region', id: brick.id });
    expect(s().nudgeSelection(0, -1, false)).toBe(true);
    expect(bricks()[0].block.z).toBe(0);
    expect(s().nudgeSelection(0, -1, false)).toBe(false);
    expect(s().nudgeSelection(0, 1, false)).toBe(true);
    expect(bricks()[0].block.z).toBe(50);
    expect(s().nudgeSelection(0, 0, false)).toBe(false);
  });

  it('does nothing without a selected brick', () => {
    const brick = stamp('lowerCabinet', 600);
    const sketch = createSketchRegion(facade().id);
    s().apply(addRegion(facade().id, sketch), 'sketch');
    const { doc, past } = s();
    expect(s().nudgeSelection(1, 0, false)).toBe(false);
    s().select({ kind: 'region', id: sketch.id });
    expect(s().nudgeSelection(1, 0, false)).toBe(false);
    s().select({ kind: 'solid', id: `${brick.id}/door-1/0`, regionId: brick.id });
    expect(s().nudgeSelection(1, 0, false)).toBe(false);
    expect(s().doc).toBe(doc);
    expect(s().past).toBe(past);
  });
});

describe('store bricks: operations through the store', () => {
  it('rejects an overlapping brick without touching document or history (acceptance)', () => {
    stamp('lowerCabinet', 0);
    const { doc, past } = s();
    const overlapping = createBlockRegion(facade().id, 'lowerCabinet', { x: 300, z: 0, width: 600, height: 820 });
    expect(s().apply(addBlocks(facade().id, [overlapping]), 'bad')).toBe(false);
    expect(s().error).toMatch(/overlap/i);
    expect(s().doc).toBe(doc);
    expect(s().past).toBe(past);

    const beside = createBlockRegion(facade().id, 'lowerCabinet', { x: 600, z: 0, width: 600, height: 820 });
    expect(s().apply(addBlocks(facade().id, [beside]), 'good')).toBe(true);
    expect(s().error).toBeNull();
    expect(xs()).toEqual([0, 600]);
  });

  it('a live drag of a brick is one history entry (acceptance)', () => {
    const brick = stamp('lowerCabinet', 600);
    const before = s().past.length;
    s().beginLive('Move brick');
    for (let k = 1; k <= 20; k++) s().applyLive(setBlock(brick.id, { x: 600 + k * 10 }));
    expect(xs()).toEqual([800]);
    expect(s().past).toHaveLength(before + 1);
    s().undo();
    expect(xs()).toEqual([600]);
  });
});

describe('store bricks: seating on the shipped wall-paneling example (acceptance)', () => {
  beforeEach(() => open(createWallPanelingExample()));

  it('mounts a cabinet in front of the lambri', () => {
    s().armBrick('lowerCabinet');
    s().pointerAt(at(2000, 300));
    expect(s().ghost).toMatchObject({ status: 'ok', standoff: 18, label: '600 x 820 x 580 +18' });
    expect(s().commitGhost()).toBe(true);

    const [brick] = bricks();
    expect(brick.extrude.standoff).toBe(18);
    const parts = model().solids.filter((x) => x.regionId === brick.id);
    expect(parts).toHaveLength(8);
    for (const p of parts) {
      expect(p.bbox.min.y).toBeGreaterThanOrEqual(-598);
      expect(p.bbox.max.y).toBeLessThanOrEqual(-18);
    }
    expect(issueCodes()).not.toContain('block-overlap');
    expect(issueCodes()).not.toContain('block-clash');
    expect(model().issues).toEqual([]);

    // the chained neighbour stays on the same plane
    expect(s().commitGhost()).toBe(true);
    expect(bricks()[1].extrude.standoff).toBe(18);
    expect(model().issues).toEqual([]);

    expect(s().apply(setBlock(brick.id, { standoff: 0 }), 'Push into the wall')).toBe(true);
    expect(issueCodes().filter((c) => c === 'block-clash')).toHaveLength(1);
  });

  it('seats a cabinet that only partly covers a panel (left margin)', () => {
    s().armBrick('lowerCabinet');
    s().pointerAt(at(30, 300));
    expect(s().ghost).toMatchObject({ status: 'ok', standoff: 18, rects: [{ x: 0, z: 0, width: 600, height: 820 }] });
  });
});

describe('store bricks: neighbours beside a wall skin over part of the wall', () => {
  beforeEach(() => {
    let doc = emptyWall();
    const fid = firstFacade(doc).id;
    const skin = createSketchRegion(fid, { name: 'Lambri', thickness: 18 });
    doc = applyOp(doc, addRegion(fid, skin));
    open(applyOp(doc, rectangleOp(skin.id, 1200, 0, 3000, 2800).op));
  });
  const placed = () => bricks().map((b) => [b.block.x, b.extrude.standoff]);

  it('chains onto the skin instead of calling the row full', () => {
    s().armBrick('lowerCabinet');
    s().pointerAt(at(300, 300));
    for (let k = 0; k < 2; k++) expect(s().commitGhost()).toBe(true);
    expect(s().ghost).toMatchObject({ status: 'ok', standoff: 18, rects: [{ x: 1200 }] });
    expect(s().commitGhost()).toBe(true);
    expect(placed()).toEqual([[0, 0], [600, 0], [1200, 18]]);
    expect(model().issues).toEqual([]);
  });

  it('adds a seated neighbour with one undo step', () => {
    const brick = stamp('lowerCabinet', 600);
    const before = s().past.length;
    expect(s().addNeighbour(brick.id, 'right')).toBe(true);
    expect(placed()).toEqual([[600, 0], [1200, 18]]);
    expect(s().past).toHaveLength(before + 1);
    expect(model().issues).toEqual([]);
  });
});

describe('store bricks: a brick left outside by a wall resize', () => {
  it('comes back with one inward nudge', () => {
    open(emptyWall());
    const brick = stamp('lowerCabinet', 3600);
    expect(s().apply(setFacadeParams(facade().id, { width: 4000 }), 'Width')).toBe(true);
    s().select({ kind: 'region', id: brick.id });
    expect(s().nudgeSelection(-1, 0, true)).toBe(true);
    expect(xs()).toEqual([3400]);
    expect(model().issues).toEqual([]);
  });
});

describe('store: a project file that cannot be regenerated', () => {
  it('is refused and leaves the open document alone', () => {
    open(emptyWall());
    stamp('lowerCabinet', 0);
    const raw = JSON.parse(s().serialize());
    delete raw.project.spaces[0].facades[0].regions[0].extrude;
    const { doc } = s();
    expect(s().loadText(JSON.stringify(raw))).toBe(false);
    expect(s().error).toMatch(/extrude/);
    expect(s().doc).toBe(doc);
  });
});
