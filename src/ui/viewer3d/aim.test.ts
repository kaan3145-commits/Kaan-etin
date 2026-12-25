import { describe, expect, it } from 'vitest';
import { getBlockDef } from '../../core/blocks/catalog';
import { blockBox } from '../../core/blocks/geometry';
import { intersectFacadePlane, resolvePlacement } from '../../core/blocks/placement';
import type { Box } from '../../core/blocks/types';
import { normalize3, type Vec3 } from '../../core/geometry/vec';
import { createBlockRegion } from '../../core/model/factory';
import { GRAZE, aimCursor, homeZ, spanAcross } from './aim';

const FACADE = { origin: { x: 0, y: 0, z: 0 }, width: 4200, height: 2800 };
const def = (type: string) => getBlockDef(type)!;

// view directions of the presets, pointing away from the viewer
const ISO = normalize3({ x: -1, y: 1, z: -1 });
const FRONT: Vec3 = { x: 0, y: 1, z: 0 };
const TOP = normalize3({ x: 0, y: 1e-4, z: -1 });
const RIGHT: Vec3 = { x: -1, y: 0, z: 0 };

/** Ray origin 10 m in front of `through`, as an orthographic camera would have it. */
const from = (through: Vec3, dir: Vec3): Vec3 => ({ x: through.x - 1e4 * dir.x, y: through.y - 1e4 * dir.y, z: through.z - 1e4 * dir.z });

describe('aimCursor', () => {
  it('facing the wall, takes the hit point rather than the wall plane behind it', () => {
    // a point on the front of a 580 mm deep brick, seen in the isometric view
    const hit = { x: 1000, y: -580, z: 400 };
    expect(aimCursor(from(hit, ISO), ISO, hit, FACADE, 0)).toEqual({ x: 1000, y: 400 });
    // the wall plane along the same ray is the brick depth away, to the left and down
    const plane = intersectFacadePlane(from(hit, ISO), ISO, FACADE.origin)!;
    expect(plane.x).toBeCloseTo(420, 3);
    expect(plane.y).toBeCloseTo(-180, 3);
  });

  it('facing the wall without a hit, falls back to the wall plane', () => {
    const through = { x: 5000, y: 0, z: 300 };
    const c = aimCursor(from(through, ISO), ISO, null, FACADE, 0)!;
    expect(c.x).toBeCloseTo(5000, 3);
    expect(c.y).toBeCloseTo(300, 3);
    expect(aimCursor(from(through, FRONT), FRONT, null, FACADE, 0)).toEqual({ x: 5000, y: 300 });
  });

  it('is façade-local: the façade origin is subtracted', () => {
    const facade = { origin: { x: 500, y: 200, z: 100 }, width: 4200 };
    expect(aimCursor({ x: 0, y: -9000, z: 0 }, FRONT, { x: 1500, y: 200, z: 900 }, facade, 0)).toEqual({ x: 1000, y: 800 });
    expect(aimCursor({ x: 1500, y: -9000, z: 900 }, FRONT, null, facade, 0)).toEqual({ x: 1000, y: 800 });
  });

  it('has no cursor when the wall is behind the ray origin', () => {
    expect(aimCursor({ x: 1000, y: 500, z: 400 }, FRONT, null, FACADE, 0)).toBeNull();
  });

  it('plan view: x from the pointer, z the home height, whatever the ray hits', () => {
    const home = homeZ(def('upperCabinet'), 720, 2800);
    // over the top of the wall the hit is at the ceiling; in front of it the wall plane is kilometres below
    const wallTop = { x: 2000, y: 75, z: 2800 };
    expect(aimCursor(from(wallTop, TOP), TOP, wallTop, FACADE, home)).toEqual({ x: 2000, y: home });
    const floor = { x: 2600, y: -300, z: 0 };
    expect(intersectFacadePlane(from(floor, TOP), TOP, FACADE.origin)!.y).toBeLessThan(-1e6);
    expect(aimCursor(from(floor, TOP), TOP, null, FACADE, home)).toEqual({ x: 2600, y: home });
  });

  it('tilted plan view: x is read where the ray crosses the home height', () => {
    const dir = normalize3({ x: 0.3, y: 0.05, z: -1 });
    expect(Math.abs(dir.y)).toBeLessThan(GRAZE);
    const c = aimCursor(from({ x: 1800, y: -200, z: 410 }, dir), dir, null, FACADE, 410)!;
    expect(c.x).toBeCloseTo(1800, 3);
    expect(c.y).toBe(410);
  });

  it('side view: z from the pointer, x the end of the wall nearer to the viewer', () => {
    const p = { x: 9000, y: -300, z: 400 };
    expect(aimCursor(p, RIGHT, null, FACADE, 0)).toEqual({ x: 4200, y: 400 });
    expect(aimCursor({ ...p, x: -9000 }, { x: 1, y: 0, z: 0 }, null, FACADE, 0)).toEqual({ x: 0, y: 400 });
    // a hit on the side of the last brick does not move the cursor into the row
    expect(aimCursor(p, RIGHT, { x: 3600, y: -300, z: 400 }, FACADE, 0)).toEqual({ x: 4200, y: 400 });
  });

  it('switches to the edge-on rules below the grazing limit only', () => {
    const at = (y: number): Vec3 => ({ x: 0, y, z: -Math.sqrt(1 - y * y) });
    const hit = { x: 700, y: 0, z: 2800 };
    expect(aimCursor(from(hit, at(GRAZE)), at(GRAZE), hit, FACADE, 410)).toEqual({ x: 700, y: 2800 });
    expect(aimCursor(from(hit, at(GRAZE - 1e-3)), at(GRAZE - 1e-3), hit, FACADE, 410)).toEqual({ x: 700, y: 410 });
  });
});

describe('home height', () => {
  const place = (type: string, x: number, boxes: Box[] = []) => {
    const d = def(type);
    const height = d.toCeiling ? null : d.height.def;
    const cursor = aimCursor(from({ x, y: -200, z: 0 }, TOP), TOP, null, FACADE, homeZ(d, height, FACADE.height))!;
    return resolvePlacement({ def: d, width: d.width.def, height, depth: d.depth.def, cursor, facade: FACADE, boxes, pxPerMm: 0.135, free: false, allowFit: true });
  };

  it('stands every brick type at its catalog level in the plan view', () => {
    expect(place('lowerCabinet', 2000).rect).toMatchObject({ x: 1700, z: 0 });
    expect(place('upperCabinet', 2000).rect).toMatchObject({ x: 1700, z: 1460 });
    expect(place('tallCabinet', 2000).rect).toMatchObject({ z: 0, height: 2180 });
    expect(place('shelf', 2000).rect).toMatchObject({ z: 1400 });
    expect(place('panel', 2000).rect).toMatchObject({ z: 0, height: 2800 });
    for (const type of ['lowerCabinet', 'upperCabinet', 'tallCabinet', 'drawerUnit', 'panel', 'shelf', 'openUnit', 'countertop']) {
      expect(place(type, 2000).status, type).toBe('ok');
      expect(place(type, 2000).rect.z, type).toBe(def(type).defaultZ);
    }
  });

  it('puts a countertop on the cabinet under the pointer', () => {
    const lower = blockBox(createBlockRegion('fac', 'lowerCabinet', { x: 1700, z: 0, width: 600, height: 900 }), FACADE.height);
    expect(place('countertop', 2000, [lower]).rect).toMatchObject({ x: 1700, z: 900 });
  });
});

describe('spanAcross', () => {
  const wall = { width: 4200, height: 2800, wallThickness: 150 };
  // screen-right unit vectors of the view presets
  const right = { iso: normalize3({ x: 1, y: 1, z: 0 }), front: { x: 1, y: 0, z: 0 }, side: { x: 0, y: 1, z: 0 } };

  it('is the wall width seen from the front and the room in front of the wall seen from the side', () => {
    expect(spanAcross(right.front, wall)).toBe(4200);
    expect(spanAcross(right.side, wall)).toBe(1200);
    expect(spanAcross(right.iso, wall)).toBeCloseTo((4200 + 1200) / Math.SQRT2, 6);
    expect(spanAcross({ x: 0, y: 0, z: 1 }, wall)).toBe(2800);
  });

  it('covers every corner of the wall and of the 600 mm in front of it', () => {
    for (const r of Object.values(right)) {
      const half = spanAcross(r, wall) / 2;
      for (const x of [0, wall.width]) {
        for (const y of [-600, wall.wallThickness]) {
          for (const z of [0, wall.height]) {
            // offset from the middle of the wall face, where the presets look
            const across = (x - wall.width / 2) * r.x + y * r.y + (z - wall.height / 2) * r.z;
            expect(Math.abs(across)).toBeLessThanOrEqual(half + 1e-9);
          }
        }
      }
    }
  });

  it('a split pane narrower than the wall needs a larger frustum than the preset radius rule gives', () => {
    // 520 x 794 px pane (split layout at 1600 x 900): the old rule showed 2.3 x radius x aspect across
    const aspect = 520 / 794;
    const shown = 2.3 * (Math.hypot(4200, 2800, 750) / 2) * aspect;
    expect(shown).toBeLessThan(spanAcross(right.front, wall)); // the wall ends were cut off
    expect(shown).toBeGreaterThan(spanAcross(right.side, wall)); // the side view already fitted
  });
});
