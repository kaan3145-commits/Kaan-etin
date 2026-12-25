import { intersectFacadePlane } from '../../core/blocks/placement';
import type { BlockDef } from '../../core/blocks/types';
import { round6, type Vec2, type Vec3 } from '../../core/geometry/vec';
import type { Mm } from '../../core/model/types';

/** Below this |view direction · façade normal| the façade is seen edge-on (top and side views). */
export const GRAZE = 0.1;

/** Cursor height that stands a brick at its catalog level: the middle of the brick there. */
export function homeZ(def: BlockDef, height: Mm | null, facadeHeight: Mm): Mm {
  return def.defaultZ + (height ?? facadeHeight - def.defaultZ) / 2;
}

/**
 * Façade-local cursor of the brick tool for a view ray; `dir` is a unit vector pointing away
 * from the viewer and `hit` the first point the ray meets on the model, if any.
 *
 * Facing the wall, the cursor is the hit point, else the point on the wall plane; on the front
 * of a deep brick the two differ by its depth, so the hit point wins. Edge-on, the pointer
 * cannot say where along the view direction the brick goes: a plan view takes x from the
 * pointer and the brick stands at `home`; a side view takes z from the pointer and the brick
 * goes to the end of the wall nearer to the viewer.
 */
export function aimCursor(origin: Vec3, dir: Vec3, hit: Vec3 | null, facade: { origin: Vec3; width: Mm }, home: Mm): Vec2 | null {
  const o = facade.origin;
  if (Math.abs(dir.y) >= GRAZE) {
    return hit ? { x: round6(hit.x - o.x), y: round6(hit.z - o.z) } : intersectFacadePlane(origin, dir, o);
  }
  if (Math.abs(dir.z) >= Math.abs(dir.x)) {
    const t = (o.z + home - origin.z) / dir.z;
    return { x: round6(origin.x + t * dir.x - o.x), y: home };
  }
  const x = dir.x < 0 ? facade.width : 0;
  const t = (o.x + x - origin.x) / dir.x;
  return { x, y: round6(origin.z + t * dir.z - o.z) };
}

/**
 * Width (mm) a view needs across the screen to show the whole wall and the 600 mm in front of
 * it, where the bricks stand. `right` is the unit vector that points right on the screen; the
 * view looks at the middle of the wall face.
 */
export function spanAcross(right: Vec3, facade: { width: Mm; height: Mm; wallThickness: Mm }): Mm {
  return facade.width * Math.abs(right.x) + 2 * Math.max(600, facade.wallThickness) * Math.abs(right.y) + facade.height * Math.abs(right.z);
}
