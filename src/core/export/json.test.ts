import { describe, expect, it } from 'vitest';
import { createWallPanelingExample } from '../examples/wallPaneling';
import { createBlockRegion, createDocument } from '../model/factory';
import { firstFacade } from '../model/query';
import { SCHEMA_VERSION, type BlockRegion, type KadDocument } from '../model/types';
import { regenerateFacade } from '../parametric/regenerate';
import { DocumentFormatError, parseDocument, serializeDocument } from './json';

/** Empty 4200 x 2800 document carrying the given bricks. */
function brickDocument(build: (facadeId: string) => BlockRegion[]): KadDocument {
  const doc = createDocument({ name: 'Bricks', facade: { width: 4200, height: 2800 } });
  const facade = firstFacade(doc);
  facade.regions.push(...build(facade.id));
  return doc;
}

const furnished = () =>
  brickDocument((fid) => [
    createBlockRegion(fid, 'tallCabinet', { x: 0, z: 0, width: 600, height: 2180 }),
    createBlockRegion(fid, 'lowerCabinet', { x: 600, z: 0, width: 600, height: 820 }, { params: { shelves: 2 } }),
    createBlockRegion(fid, 'upperCabinet', { x: 600, z: 1460, width: 600, height: 720 }),
    createBlockRegion(fid, 'countertop', { x: 600, z: 820, width: 600, height: 40 }),
    createBlockRegion(fid, 'panel', { x: 3600, z: 0, width: 600, height: null }),
  ]);

/** Serialized document with one brick whose stored fields are patched before parsing. */
function withBrick(patch: (region: Record<string, any>) => void): string {
  const raw = JSON.parse(serializeDocument(brickDocument((fid) => [createBlockRegion(fid, 'lowerCabinet', { x: 0, z: 0, width: 600, height: 820 })])));
  patch(raw.project.spaces[0].facades[0].regions[0]);
  return JSON.stringify(raw);
}

describe('schema version', () => {
  it('is 2 and new documents carry it', () => {
    expect(SCHEMA_VERSION).toBe(2);
    expect(createDocument().schemaVersion).toBe(2);
    expect(JSON.parse(serializeDocument(createDocument())).schemaVersion).toBe(2);
  });

  it('migrates a v1 project to v2 without touching its geometry', () => {
    const doc = createWallPanelingExample();
    const v1 = JSON.stringify({ ...doc, schemaVersion: 1 });
    const reopened = parseDocument(v1);
    expect(reopened.schemaVersion).toBe(2);
    expect(reopened).toEqual(doc);

    const model = regenerateFacade(reopened, firstFacade(reopened));
    expect(model.issues).toEqual([]);
    expect(model.solids.map((s) => [s.bbox.min.x, s.bbox.max.x])).toEqual([
      [80, 880],
      [890, 1690],
      [1700, 2500],
      [2510, 3310],
      [3320, 4120],
    ]);
    for (const s of model.solids) {
      expect([s.bbox.min.y, s.bbox.max.y, s.bbox.min.z, s.bbox.max.z]).toEqual([-18, 0, 0, 2800]);
    }
  });

  it('a migrated project saves as v2 and reopens unchanged', () => {
    const v1 = JSON.stringify({ ...createWallPanelingExample(), schemaVersion: 1 });
    const migrated = parseDocument(v1);
    const saved = serializeDocument(migrated);
    expect(JSON.parse(saved).schemaVersion).toBe(2);
    expect(parseDocument(saved)).toEqual(migrated);
  });

  it('rejects a project from a newer application', () => {
    const doc = createWallPanelingExample();
    expect(() => parseDocument(JSON.stringify({ ...doc, schemaVersion: 3 }))).toThrow(/newer/);
    expect(() => parseDocument(JSON.stringify({ ...doc, schemaVersion: 3 }))).toThrow(DocumentFormatError);
    expect(() => parseDocument(JSON.stringify({ ...doc, schemaVersion: 0 }))).toThrow(/schema version/);
    expect(() => parseDocument(JSON.stringify({ ...doc, schemaVersion: undefined }))).toThrow(/schema version/);
  });
});

describe('bricks in project files', () => {
  it('round-trips a document with bricks', () => {
    const doc = furnished();
    const text = serializeDocument(doc);
    const reopened = parseDocument(text);
    expect(reopened).toEqual(doc);
    expect(serializeDocument(reopened)).toBe(text);

    const regions = firstFacade(reopened).regions;
    expect(regions.map((r) => r.source)).toEqual(['block', 'block', 'block', 'block', 'block']);
    const lower = regions[1] as BlockRegion;
    expect(lower.block).toEqual({
      type: 'lowerCabinet',
      x: 600,
      z: 0,
      width: 600,
      height: 820,
      frontMaterial: 'mat_oak',
      params: { plinth: 100, shelves: 2, doors: 0 },
    });
    // "up to the ceiling" survives as null
    expect((regions[4] as BlockRegion).block.height).toBeNull();
  });

  it('keeps bricks next to panel systems', () => {
    const doc = createWallPanelingExample();
    const facade = firstFacade(doc);
    const brick = createBlockRegion(facade.id, 'lowerCabinet', { x: 600, z: 0, width: 600, height: 820 }, { standoff: 18 });
    const mixed: KadDocument = JSON.parse(JSON.stringify(doc));
    firstFacade(mixed).regions.push(brick);
    const reopened = parseDocument(serializeDocument(mixed));
    expect(reopened).toEqual(mixed);
    // the panel system is regenerated as before
    expect(regenerateFacade(reopened, firstFacade(reopened)).solids.filter((s) => s.regionId === facade.regions[0].id)).toHaveLength(5);
  });

  it('keeps a brick of an unknown type exactly as it was saved', () => {
    const doc = brickDocument((fid) => [
      createBlockRegion(fid, 'acme.unknown', { x: 100, z: 200, width: 500, height: 400 }, { depth: 120, params: { ribs: 4 } }),
    ]);
    const text = serializeDocument(doc);
    const reopened = parseDocument(text);
    const brick = firstFacade(reopened).regions[0] as BlockRegion;
    expect(brick.block).toEqual({ type: 'acme.unknown', x: 100, z: 200, width: 500, height: 400, frontMaterial: null, params: { ribs: 4 } });
    expect(brick.extrude.thickness).toBe(120);
    expect(serializeDocument(reopened)).toBe(text);
  });

  it('rejects a region with an unknown source', () => {
    expect(() => parseDocument(withBrick((r) => (r.source = 'hologram')))).toThrow(/unknown source/);
  });

  it.each<[string, (r: Record<string, any>) => void, RegExp]>([
    ['no block definition', (r) => delete r.block, /no block definition/],
    ['a null block definition', (r) => (r.block = null), /no block definition/],
    ['a missing type', (r) => delete r.block.type, /no type/],
    ['an empty type', (r) => (r.block.type = ''), /no type/],
    ['a numeric type', (r) => (r.block.type = 7), /no type/],
    ['a missing x', (r) => delete r.block.x, /position or width/],
    ['a non-finite z (NaN is saved as null)', (r) => (r.block.z = null), /position or width/],
    ['a text width', (r) => (r.block.width = '600'), /position or width/],
    ['a zero width', (r) => (r.block.width = 0), /position or width/],
    ['a negative width', (r) => (r.block.width = -600), /position or width/],
    ['a missing height', (r) => delete r.block.height, /invalid height/],
    ['a zero height', (r) => (r.block.height = 0), /invalid height/],
    ['a negative height', (r) => (r.block.height = -1), /invalid height/],
    ['a text height', (r) => (r.block.height = 'fill'), /invalid height/],
    ['missing parameters', (r) => delete r.block.params, /no parameters/],
    ['null parameters', (r) => (r.block.params = null), /no parameters/],
    ['a parameter list', (r) => (r.block.params = [1, 2]), /no parameters/],
  ])('rejects a brick with %s', (_what, patch, message) => {
    expect(() => parseDocument(withBrick(patch))).toThrow(message);
    expect(() => parseDocument(withBrick(patch))).toThrow(DocumentFormatError);
  });

  it('accepts the unpatched brick used by the rejection cases', () => {
    expect(() => parseDocument(withBrick(() => undefined))).not.toThrow();
    expect(() => parseDocument(withBrick((r) => (r.block.height = null)))).not.toThrow();
    expect(() => parseDocument(withBrick((r) => (r.block.params = {})))).not.toThrow();
  });

  it('still rejects duplicate ids and wrong parents for bricks', () => {
    const doc = brickDocument((fid) => [createBlockRegion(fid, 'lowerCabinet', { x: 0, z: 0, width: 600, height: 820 })]);
    const twice: KadDocument = JSON.parse(serializeDocument(doc));
    const regions = firstFacade(twice).regions;
    const first = regions[0] as BlockRegion;
    regions.push({ ...first, block: { ...first.block, x: 600 } });
    expect(() => parseDocument(JSON.stringify(twice))).toThrow(/Duplicate id/);
    expect(() => parseDocument(withBrick((r) => (r.parentId = 'fac_other')))).toThrow(/wrong parent/);
  });
});

describe('regions that would crash regeneration', () => {
  it.each([
    ['extrude missing', (r: Record<string, any>) => delete r.extrude],
    ['extrude null', (r: Record<string, any>) => (r.extrude = null)],
    ['semantic missing', (r: Record<string, any>) => delete r.semantic],
    ['semantic not a string', (r: Record<string, any>) => (r.semantic = 4)],
  ])('refuses a brick with %s', (_, patch) => {
    expect(() => parseDocument(withBrick(patch))).toThrow(DocumentFormatError);
  });

  it('refuses a panel system without its extrude feature', () => {
    const raw = JSON.parse(serializeDocument(createWallPanelingExample()));
    delete raw.project.spaces[0].facades[0].regions[0].extrude;
    expect(() => parseDocument(JSON.stringify(raw))).toThrow(DocumentFormatError);
  });
});
