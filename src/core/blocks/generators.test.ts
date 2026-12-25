import { describe, expect, it } from 'vitest';
import { BLOCK_CATALOG, defaultParams, getBlockDef } from './catalog';
import { generateParts } from './generators';
import type { BlockDef, PartSpec, Range } from './types';

const def = (type: string): BlockDef => getBlockDef(type)!;
const sizeOf = (d: BlockDef) => ({ width: d.width.def, height: d.height.def, depth: d.depth.def });
const defaults = (type: string, size: Partial<{ width: number; height: number; depth: number }> = {}, params: Record<string, number> = {}) =>
  generateParts(def(type), { ...sizeOf(def(type)), ...size }, { ...defaultParams(def(type)), ...params });
const part = (parts: PartSpec[], key: string): PartSpec => {
  const p = parts.find((x) => x.key === key);
  if (!p) throw new Error(`no part ${key}`);
  return p;
};
const x = (p: PartSpec) => [p.x0, p.x1];
const z = (p: PartSpec) => [p.z0, p.z1];
const d = (p: PartSpec) => [p.d0, p.d1];

/** Cut size as the cut list derives it: [length, width, thickness]. */
function cutSize(p: PartSpec): [number, number, number] {
  const ext = { x: p.x1 - p.x0, z: p.z1 - p.z0, d: p.d1 - p.d0 };
  const others = (['x', 'z', 'd'] as const).filter((a) => a !== p.t).map((a) => ext[a]);
  return [Math.max(...others), Math.min(...others), ext[p.t]];
}

describe('generateParts: carcass golden numbers', () => {
  it('lower cabinet 600 x 820 x 580', () => {
    const parts = defaults('lowerCabinet');
    expect(parts.map((p) => p.key)).toEqual(['back', 'side-l', 'side-r', 'bottom', 'top', 'shelf-1', 'kick', 'door-1']);

    const back = part(parts, 'back');
    expect([x(back), z(back), d(back)]).toEqual([[18, 582], [118, 802], [0, 8]]);
    const sideL = part(parts, 'side-l');
    expect([x(sideL), z(sideL), d(sideL)]).toEqual([[0, 18], [100, 820], [0, 560]]);
    const sideR = part(parts, 'side-r');
    expect([x(sideR), z(sideR), d(sideR)]).toEqual([[582, 600], [100, 820], [0, 560]]);
    const bottom = part(parts, 'bottom');
    expect([x(bottom), z(bottom), d(bottom)]).toEqual([[18, 582], [100, 118], [0, 560]]);
    const top = part(parts, 'top');
    expect([x(top), z(top), d(top)]).toEqual([[18, 582], [802, 820], [0, 560]]);
    const shelf = part(parts, 'shelf-1');
    expect([x(shelf), z(shelf), d(shelf)]).toEqual([[18, 582], [451, 469], [8, 540]]);
    const kick = part(parts, 'kick');
    expect([x(kick), z(kick), d(kick)]).toEqual([[0, 600], [0, 100], [492, 510]]);
    const door = part(parts, 'door-1');
    expect([x(door), z(door), d(door)]).toEqual([[1.5, 598.5], [101.5, 818.5], [562, 580]]);
  });

  it('names, roles and thickness axes feed the cut list', () => {
    const parts = defaults('lowerCabinet');
    expect(parts.map((p) => [p.key, p.role, p.name, p.t])).toEqual([
      ['back', 'back', 'Back', 'd'],
      ['side-l', 'side', 'Side', 'x'],
      ['side-r', 'side', 'Side', 'x'],
      ['bottom', 'bottom', 'Bottom', 'z'],
      ['top', 'top', 'Top', 'z'],
      ['shelf-1', 'shelf', 'Shelf', 'z'],
      ['kick', 'kick', 'Kick', 'd'],
      ['door-1', 'door', 'Door', 'd'],
    ]);
    expect(Object.fromEntries(parts.map((p) => [p.key, cutSize(p)]))).toEqual({
      back: [684, 564, 8],
      'side-l': [720, 560, 18],
      'side-r': [720, 560, 18],
      bottom: [564, 560, 18],
      top: [564, 560, 18],
      'shelf-1': [564, 532, 18],
      kick: [600, 100, 18],
      'door-1': [717, 597, 18],
    });
  });

  it('only fronts use the front material', () => {
    expect(defaults('lowerCabinet').filter((p) => p.front).map((p) => p.key)).toEqual(['door-1']);
    expect(defaults('drawerUnit').filter((p) => p.front).map((p) => p.key)).toEqual(['drawer-1', 'drawer-2', 'drawer-3']);
    expect(defaults('openUnit').some((p) => p.front)).toBe(false);
    expect(defaults('panel').some((p) => p.front)).toBe(false);
  });

  it('a 900 wide cabinet gets two doors with a 3 mm joint', () => {
    const parts = defaults('lowerCabinet', { width: 900 });
    expect(parts.map((p) => p.key)).toEqual(['back', 'side-l', 'side-r', 'bottom', 'top', 'shelf-1', 'kick', 'door-1', 'door-2']);
    expect(x(part(parts, 'door-1'))).toEqual([1.5, 448.5]);
    expect(x(part(parts, 'door-2'))).toEqual([451.5, 898.5]);
  });

  it('neighbouring cabinets leave the same 3 mm between their doors', () => {
    const door = part(defaults('lowerCabinet'), 'door-1');
    const rightEdgeOfFirst = 600 + door.x1;
    const leftEdgeOfSecond = 1200 + door.x0;
    expect([rightEdgeOfFirst, leftEdgeOfSecond]).toEqual([1198.5, 1201.5]);
  });

  it('door count: automatic up to 600, explicit otherwise', () => {
    const doors = (width: number, n: number) => defaults('lowerCabinet', { width }, { doors: n }).filter((p) => p.role === 'door');
    expect(doors(600, 0)).toHaveLength(1);
    expect(doors(601, 0)).toHaveLength(2);
    expect(doors(1200, 1).map(x)).toEqual([[1.5, 1198.5]]);
    expect(doors(600, 2).map(x)).toEqual([[1.5, 298.5], [301.5, 598.5]]);
    // odd widths stay exact to 1e-6
    expect(doors(455, 2).map(x)).toEqual([[1.5, 226], [229, 453.5]]);
  });

  it('drawer unit 600 x 820: three fronts, no shelf', () => {
    const parts = defaults('drawerUnit');
    expect(parts.map((p) => p.key)).toEqual(['back', 'side-l', 'side-r', 'bottom', 'top', 'kick', 'drawer-1', 'drawer-2', 'drawer-3']);
    const fronts = parts.filter((p) => p.role === 'drawer');
    expect(fronts.map(z)).toEqual([[101.5, 338.5], [341.5, 578.5], [581.5, 818.5]]);
    for (const f of fronts) {
      expect(x(f)).toEqual([1.5, 598.5]);
      expect(d(f)).toEqual([562, 580]);
    }
    expect(defaults('drawerUnit', {}, { drawers: 5 }).filter((p) => p.role === 'drawer').map(z)).toEqual([
      [101.5, 242.5],
      [245.5, 386.5],
      [389.5, 530.5],
      [533.5, 674.5],
      [677.5, 818.5],
    ]);
  });

  it('upper cabinet 600 x 720 x 340: two shelves, no kick', () => {
    const parts = defaults('upperCabinet');
    expect(parts.map((p) => p.key)).toEqual(['back', 'side-l', 'side-r', 'bottom', 'top', 'shelf-1', 'shelf-2', 'door-1']);
    expect(z(part(parts, 'shelf-1'))).toEqual([234, 252]);
    expect(z(part(parts, 'shelf-2'))).toEqual([468, 486]);
    for (const key of ['side-l', 'side-r', 'bottom', 'top']) expect(d(part(parts, key))).toEqual([0, 320]);
    expect(z(part(parts, 'side-l'))).toEqual([0, 720]);
    expect(d(part(parts, 'door-1'))).toEqual([322, 340]);
    expect(z(part(parts, 'door-1'))).toEqual([1.5, 718.5]);
  });

  it('tall cabinet: four shelves with equal clear gaps', () => {
    const parts = defaults('tallCabinet');
    const levels = [part(parts, 'bottom'), ...parts.filter((p) => p.role === 'shelf'), part(parts, 'top')];
    expect(levels).toHaveLength(6);
    const gaps = levels.slice(1).map((p, i) => p.z0 - levels[i].z1);
    // C = 2180 - 100 - 36 = 2044, (2044 - 4 * 18) / 5 = 394.4
    for (const g of gaps) expect(g).toBeCloseTo(394.4, 6);
    expect(parts.filter((p) => p.role === 'shelf').map((p) => p.z0)).toEqual([512.4, 924.8, 1337.2, 1749.6]);
  });

  it('open unit: no fronts, carcass uses the full depth', () => {
    const parts = defaults('openUnit');
    expect(parts.map((p) => p.key)).toEqual(['back', 'side-l', 'side-r', 'bottom', 'top', 'shelf-1']);
    expect(d(part(parts, 'side-l'))).toEqual([0, 300]);
    expect(d(part(parts, 'shelf-1'))).toEqual([8, 280]);
    expect(z(part(parts, 'shelf-1'))).toEqual([391, 409]);
    const withPlinth = defaults('openUnit', {}, { plinth: 80 });
    expect(d(part(withPlinth, 'kick'))).toEqual([232, 250]);
    expect(z(part(withPlinth, 'side-l'))).toEqual([80, 800]);
  });

  it('show: fronts and kick only with fronts, everything but the back without', () => {
    const shown = (parts: PartSpec[]) => parts.filter((p) => p.show).map((p) => p.key);
    expect(shown(defaults('lowerCabinet'))).toEqual(['kick', 'door-1']);
    expect(shown(defaults('upperCabinet'))).toEqual(['door-1']);
    expect(shown(defaults('drawerUnit'))).toEqual(['kick', 'drawer-1', 'drawer-2', 'drawer-3']);
    expect(shown(defaults('openUnit', {}, { plinth: 80 }))).toEqual(['side-l', 'side-r', 'bottom', 'top', 'shelf-1', 'kick']);
  });
});

describe('generateParts: boards', () => {
  it('wall panel: one board inset by half the joint on each side', () => {
    const parts = defaults('panel', { height: 2800 });
    expect(parts).toEqual([
      { key: 'board', role: 'board', name: 'Wall panel', x0: 1.5, x1: 598.5, z0: 0, z1: 2800, d0: 0, d1: 18, front: false, show: true, t: 'd' },
    ]);
    expect(x(defaults('panel', {}, { joint: 0 })[0])).toEqual([0, 600]);
  });

  it('shelf and countertop: full box, thickness along z', () => {
    expect(defaults('shelf')).toEqual([
      { key: 'board', role: 'board', name: 'Wall shelf', x0: 0, x1: 900, z0: 0, z1: 40, d0: 0, d1: 250, front: false, show: true, t: 'z' },
    ]);
    const top = defaults('countertop', { width: 3600 })[0];
    expect([x(top), z(top), d(top), top.t]).toEqual([[0, 3600], [0, 40], [0, 600], 'z']);
    expect(cutSize(top)).toEqual([3600, 600, 40]);
  });
});

describe('generateParts: parameters', () => {
  const lower = def('lowerCabinet');
  const size = sizeOf(lower);

  it('missing or non-finite parameters fall back to the definition default', () => {
    const expected = generateParts(lower, size, defaultParams(lower));
    expect(generateParts(lower, size, {})).toEqual(expected);
    expect(generateParts(lower, size, { plinth: NaN, shelves: Infinity, doors: NaN })).toEqual(expected);
    expect(generateParts(lower, size, { unknownKey: 5 })).toEqual(expected);
  });

  it('out-of-range parameters are clamped to the definition', () => {
    expect(generateParts(lower, size, { shelves: 1e9 }).filter((p) => p.role === 'shelf')).toHaveLength(8);
    expect(generateParts(lower, size, { shelves: -3 }).filter((p) => p.role === 'shelf')).toHaveLength(0);
    expect(part(generateParts(lower, size, { plinth: 5000 }), 'kick').z1).toBe(200);
    expect(generateParts(lower, size, { plinth: -50 }).some((p) => p.key === 'kick')).toBe(false);
    expect(generateParts(lower, size, { doors: 9 }).filter((p) => p.role === 'door')).toHaveLength(2);
    expect(generateParts(def('drawerUnit'), size, { drawers: 0 }).filter((p) => p.role === 'drawer')).toHaveLength(1);
  });

  it('fractional counts are floored', () => {
    expect(generateParts(lower, size, { shelves: 2.9 }).filter((p) => p.role === 'shelf')).toHaveLength(2);
  });

  it('a zero plinth drops the kick and starts the carcass at the floor', () => {
    const parts = generateParts(lower, size, { plinth: 0 });
    expect(parts.some((p) => p.key === 'kick')).toBe(false);
    expect(z(part(parts, 'side-l'))).toEqual([0, 820]);
    expect(z(part(parts, 'door-1'))).toEqual([1.5, 818.5]);
  });

  it('never stacks more shelves than fit with a clear gap', () => {
    // upper cabinet at its minimum height with the tallest plinth: C = 300 - 200 - 36 = 64 → 3 shelves of 18
    const upper = def('upperCabinet');
    const parts = generateParts(upper, { width: 600, height: 300, depth: 340 }, { plinth: 200, shelves: 8 });
    const shelves = parts.filter((p) => p.role === 'shelf');
    expect(shelves.map((p) => p.key)).toEqual(['shelf-1', 'shelf-2', 'shelf-3']);
    const levels = [part(parts, 'bottom'), ...shelves, part(parts, 'top')];
    for (let i = 1; i < levels.length; i++) expect(levels[i].z0 - levels[i - 1].z1).toBeCloseTo(2.5, 6);
  });

  it('does not mutate its inputs', () => {
    const params = { plinth: 100, shelves: 1, doors: 0 };
    const s = { ...size };
    generateParts(lower, s, params);
    expect(params).toEqual({ plinth: 100, shelves: 1, doors: 0 });
    expect(s).toEqual(size);
  });
});

describe('generateParts: invariants', () => {
  const steps = (r: Range) => [r.min, r.def, r.max];
  const paramSets = (b: BlockDef): Array<[string, Record<string, number>]> => [
    ['default params', defaultParams(b)],
    ['min params', Object.fromEntries(Object.entries(b.params).map(([k, p]) => [k, p.min]))],
    ['max params', Object.fromEntries(Object.entries(b.params).map(([k, p]) => [k, p.max]))],
  ];

  function check(b: BlockDef, size: { width: number; height: number; depth: number }, params: Record<string, number>) {
    const label = `${b.type} ${size.width}x${size.height}x${size.depth} ${JSON.stringify(params)}`;
    const parts = generateParts(b, size, params);
    expect(parts.length, label).toBeGreaterThan(0);
    expect(generateParts(b, size, params), label).toEqual(parts);
    expect(new Set(parts.map((p) => p.key)).size, label).toBe(parts.length);
    for (const p of parts) {
      for (const v of [p.x0, p.x1, p.z0, p.z1, p.d0, p.d1]) expect(Number.isFinite(v), `${label} ${p.key}`).toBe(true);
      const inside =
        p.x0 >= 0 && p.x1 <= size.width && p.z0 >= 0 && p.z1 <= size.height && p.d0 >= 0 && p.d1 <= size.depth &&
        p.x1 > p.x0 && p.z1 > p.z0 && p.d1 > p.d0;
      expect(inside, `${label} ${p.key} inside the nominal box`).toBe(true);
    }
    for (let i = 0; i < parts.length; i++) {
      for (let j = i + 1; j < parts.length; j++) {
        const a = parts[i];
        const c = parts[j];
        const overlap =
          Math.min(a.x1, c.x1) - Math.max(a.x0, c.x0) > 1e-6 &&
          Math.min(a.z1, c.z1) - Math.max(a.z0, c.z0) > 1e-6 &&
          Math.min(a.d1, c.d1) - Math.max(a.d0, c.d0) > 1e-6;
        expect(overlap, `${label}: ${a.key} overlaps ${c.key}`).toBe(false);
      }
    }
    return parts;
  }

  it.each(BLOCK_CATALOG.map((b) => [b.type, b] as const))('%s at min, default and max size', (_type, b) => {
    for (const s of ['min', 'def', 'max'] as const) {
      check(b, { width: b.width[s], height: b.height[s], depth: b.depth[s] }, defaultParams(b));
    }
  });

  it.each(BLOCK_CATALOG.map((b) => [b.type, b] as const))('%s over every size corner and parameter extreme', (_type, b) => {
    for (const width of steps(b.width)) {
      for (const height of steps(b.height)) {
        for (const depth of steps(b.depth)) {
          for (const [, params] of paramSets(b)) check(b, { width, height, depth }, params);
        }
      }
    }
  });

  it('carcass parts keep their board thickness everywhere in range', () => {
    for (const b of BLOCK_CATALOG.filter((c) => c.generator === 'carcass')) {
      for (const s of ['min', 'def', 'max'] as const) {
        const parts = check(b, { width: b.width[s], height: b.height[s], depth: b.depth[s] }, defaultParams(b));
        for (const p of parts) {
          const ext = { x: p.x1 - p.x0, z: p.z1 - p.z0, d: p.d1 - p.d0 }[p.t];
          expect(ext, `${b.type} ${p.key}`).toBeCloseTo(p.role === 'back' ? 8 : 18, 6);
        }
      }
    }
  });

  it('degenerate sizes drop parts instead of leaving the box', () => {
    const lower = def('lowerCabinet');
    for (const size of [
      { width: 20, height: 820, depth: 580 },
      { width: 600, height: 60, depth: 580 },
      { width: 600, height: 820, depth: 30 },
      { width: 1, height: 1, depth: 1 },
    ]) {
      for (const p of generateParts(lower, size, defaultParams(lower))) {
        expect(p.x0 >= 0 && p.x1 <= size.width && p.z0 >= 0 && p.z1 <= size.height && p.d0 >= 0 && p.d1 <= size.depth).toBe(true);
        expect(p.x1 > p.x0 && p.z1 > p.z0 && p.d1 > p.d0).toBe(true);
      }
    }
    expect(generateParts(lower, { width: 0, height: 820, depth: 580 }, {})).toEqual([]);
    expect(generateParts(lower, { width: NaN, height: 820, depth: 580 }, {})).toEqual([]);
    expect(generateParts(def('panel'), { width: 600, height: -5, depth: 18 }, {})).toEqual([]);
  });
});
