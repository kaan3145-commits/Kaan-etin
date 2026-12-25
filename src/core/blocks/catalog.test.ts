import { describe, expect, it } from 'vitest';
import { DEFAULT_MATERIALS } from '../model/materials';
import { SEMANTIC_TYPES } from '../model/types';
import { BLOCK_CATALOG, defaultParams, getBlockDef } from './catalog';

const CABINET_WIDTHS = [300, 400, 450, 500, 600, 800, 900, 1000, 1200];

type Triple = [min: number, max: number, def: number];
/** One row of the contract table. */
type Row = [
  type: string,
  generator: string,
  fronts: string,
  anchor: string,
  defaultZ: number,
  width: Triple,
  height: Triple,
  depth: Triple,
  params: Record<string, number>,
  semantic: string,
  fill: string,
  material: string,
  frontMaterial: string | null,
];

const TABLE: Row[] = [
  ['lowerCabinet', 'carcass', 'doors', 'floor', 0, [300, 1200, 600], [500, 1000, 820], [300, 650, 580], { plinth: 100, shelves: 1, doors: 0 }, 'cabinet', 'repeat', 'mat_white_lacquer', 'mat_oak'],
  ['upperCabinet', 'carcass', 'doors', 'datum', 1460, [300, 1200, 600], [300, 1000, 720], [250, 600, 340], { plinth: 0, shelves: 2, doors: 0 }, 'cabinet', 'repeat', 'mat_white_lacquer', 'mat_oak'],
  ['tallCabinet', 'carcass', 'doors', 'floor', 0, [300, 1200, 600], [1800, 2700, 2180], [300, 650, 580], { plinth: 100, shelves: 4, doors: 0 }, 'cabinet', 'repeat', 'mat_white_lacquer', 'mat_oak'],
  ['drawerUnit', 'carcass', 'drawers', 'floor', 0, [300, 1200, 600], [500, 1000, 820], [300, 650, 580], { plinth: 100, drawers: 3 }, 'cabinet', 'repeat', 'mat_white_lacquer', 'mat_oak'],
  ['panel', 'board', 'none', 'floor', 0, [100, 1200, 600], [100, 2800, 2800], [8, 40, 18], { joint: 3 }, 'panel', 'equal', 'mat_oak', null],
  ['shelf', 'board', 'none', 'free', 1400, [300, 2400, 900], [18, 60, 40], [150, 400, 250], {}, 'shelf', 'repeat', 'mat_oak', null],
  ['openUnit', 'carcass', 'none', 'free', 0, [300, 1200, 800], [300, 2700, 800], [150, 600, 300], { plinth: 0, shelves: 1 }, 'niche', 'repeat', 'mat_oak', null],
  ['countertop', 'board', 'none', 'support', 820, [300, 4100, 600], [20, 60, 40], [300, 900, 600], {}, 'countertop', 'span', 'mat_travertine', null],
];

describe('block catalog', () => {
  it('lists the eight bricks in hotkey order', () => {
    expect(BLOCK_CATALOG.map((d) => d.type)).toEqual(TABLE.map((row) => row[0]));
    expect(BLOCK_CATALOG.map((d) => d.hotkey)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(BLOCK_CATALOG.map((d) => d.nameTr)).toEqual([
      'Alt dolap',
      'Üst dolap',
      'Boy dolap',
      'Çekmeceli modül',
      'Duvar paneli',
      'Duvar rafı',
      'Niş / açık raf',
      'Tezgâh',
    ]);
    for (const d of BLOCK_CATALOG) expect(d.name.length).toBeGreaterThan(0);
  });

  it.each(TABLE)('%s matches the contract table', (type, generator, fronts, anchor, defaultZ, w, h, d, params, semantic, fill, material, front) => {
    const def = getBlockDef(type)!;
    expect(def).toMatchObject({ type, generator, fronts, anchor, defaultZ, semantic, fill, material, frontMaterial: front });
    expect(def.width).toEqual({ min: w[0], max: w[1], def: w[2] });
    expect(def.height).toEqual({ min: h[0], max: h[1], def: h[2] });
    expect(def.depth).toEqual({ min: d[0], max: d[1], def: d[2] });
    expect(defaultParams(def)).toEqual(params);
  });

  it('only the wall panel is a ceiling-high skin', () => {
    expect(BLOCK_CATALOG.filter((d) => d.skin).map((d) => d.type)).toEqual(['panel']);
    expect(BLOCK_CATALOG.filter((d) => d.toCeiling).map((d) => d.type)).toEqual(['panel']);
  });

  it('boards run along the right axis', () => {
    expect(getBlockDef('panel')!.boardAxis).toBe('d');
    expect(getBlockDef('shelf')!.boardAxis).toBe('z');
    expect(getBlockDef('countertop')!.boardAxis).toBe('z');
  });

  it('offers the width presets of the contract', () => {
    for (const type of ['lowerCabinet', 'upperCabinet', 'tallCabinet', 'drawerUnit', 'openUnit']) {
      expect(getBlockDef(type)!.widths).toEqual(CABINET_WIDTHS);
    }
    expect(getBlockDef('panel')!.widths).toEqual([300, 450, 600, 900, 1200]);
    expect(getBlockDef('shelf')!.widths).toEqual([600, 900, 1200, 1800]);
    expect(getBlockDef('countertop')!.widths).toEqual([600, 900, 1200, 1800]);
  });

  it('limits the parameters', () => {
    const limits: Record<string, [number, number]> = { plinth: [0, 200], shelves: [0, 8], doors: [0, 2], drawers: [1, 5], joint: [0, 10] };
    for (const def of BLOCK_CATALOG) {
      for (const [key, p] of Object.entries(def.params)) {
        expect([p.min, p.max], `${def.type}.${key}`).toEqual(limits[key]);
        expect(p.label.length).toBeGreaterThan(0);
      }
    }
  });

  it('is internally consistent', () => {
    const materialIds = DEFAULT_MATERIALS.map((m) => m.id);
    expect(new Set(BLOCK_CATALOG.map((d) => d.type)).size).toBe(BLOCK_CATALOG.length);
    for (const def of BLOCK_CATALOG) {
      for (const r of [def.width, def.height, def.depth]) {
        expect(r.min).toBeGreaterThan(0);
        expect(r.def).toBeGreaterThanOrEqual(r.min);
        expect(r.def).toBeLessThanOrEqual(r.max);
      }
      for (const w of def.widths) {
        expect(w).toBeGreaterThanOrEqual(def.width.min);
        expect(w).toBeLessThanOrEqual(def.width.max);
      }
      expect(def.widths).toContain(def.width.def);
      for (const p of Object.values(def.params)) {
        expect(p.def).toBeGreaterThanOrEqual(p.min);
        expect(p.def).toBeLessThanOrEqual(p.max);
      }
      expect(materialIds).toContain(def.material);
      if (def.frontMaterial !== null) expect(materialIds).toContain(def.frontMaterial);
      expect(def.fronts !== 'none').toBe(def.frontMaterial !== null);
      expect(['wall', ...SEMANTIC_TYPES]).toContain(def.semantic);
    }
    expect(SEMANTIC_TYPES).toContain('countertop');
  });

  it('getBlockDef returns undefined for unknown types', () => {
    expect(getBlockDef('lowerCabinet')).toBe(BLOCK_CATALOG[0]);
    expect(getBlockDef('acme.unknown')).toBeUndefined();
    expect(getBlockDef('')).toBeUndefined();
    // Object.prototype keys must not resolve to anything
    expect(getBlockDef('constructor')).toBeUndefined();
  });

  it('defaultParams returns an independent snapshot', () => {
    const def = getBlockDef('lowerCabinet')!;
    const a = defaultParams(def);
    a.shelves = 7;
    expect(defaultParams(def)).toEqual({ plinth: 100, shelves: 1, doors: 0 });
    expect(defaultParams(getBlockDef('shelf')!)).toEqual({});
  });

  it('cannot be edited by accident', () => {
    const def = getBlockDef('lowerCabinet')!;
    expect(() => {
      def.width.def = 700;
    }).toThrow(TypeError);
    expect(() => def.widths.push(1)).toThrow(TypeError);
    expect(def.width.def).toBe(600);
  });
});
