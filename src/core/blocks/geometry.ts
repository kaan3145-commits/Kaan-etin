/**
 * Brick geometry read straight from the document: nominal rectangles and boxes,
 * collision and the validity rule every brick operation must keep.
 * Needs no regenerated model, so operations can validate before they commit.
 */
import { EPS, round6 } from '../geometry/vec';
import type { BlockRegion, Facade, Id, Mm } from '../model/types';
import { getBlockDef } from './catalog';
import type { Box, Range, Rect } from './types';

/** Façade-local nominal rectangle; a null height resolves to "up to the ceiling". */
export function blockRect(r: BlockRegion, facadeHeight: Mm): Rect {
  const { x, z, width, height } = r.block;
  return { x, z, width, height: height ?? round6(facadeHeight - z) };
}

/** Façade-local nominal box: y ∈ [−(standoff + depth), −standoff]. */
export function blockBox(r: BlockRegion, facadeHeight: Mm): Box {
  const rect = blockRect(r, facadeHeight);
  const { thickness, standoff } = r.extrude;
  return {
    id: r.id,
    kind: 'block',
    x0: rect.x,
    x1: round6(rect.x + rect.width),
    z0: rect.z,
    z1: round6(rect.z + rect.height),
    y0: round6(-(standoff + thickness)),
    y1: round6(-standoff),
    seat: getBlockDef(r.block.type)?.skin ?? false,
  };
}

/** True when the boxes share volume: an overlap larger than `eps` on all three axes. Touching is legal. */
export function boxesCollide(a: Box, b: Box, eps: number = EPS): boolean {
  return (
    Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > eps &&
    Math.min(a.z1, b.z1) - Math.max(a.z0, b.z0) > eps &&
    Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > eps
  );
}

function blockRegions(facade: Facade): BlockRegion[] {
  return facade.regions.filter((r): r is BlockRegion => r.source === 'block');
}

/** Boxes of every brick of the façade in document order, hidden ones included. */
export function blockBoxes(facade: Facade, exclude?: ReadonlySet<Id>): Box[] {
  return blockRegions(facade)
    .filter((r) => !exclude?.has(r.id))
    .map((r) => blockBox(r, facade.height));
}

const outside = (v: Mm, range: Range): boolean => v < range.min - EPS || v > range.max + EPS;

/** Message when a brick of a known type has a size outside its catalog range, else null. */
export function blockRangeProblem(region: BlockRegion, facadeHeight: Mm): string | null {
  const def = getBlockDef(region.block.type);
  if (!def) return null;
  const rect = blockRect(region, facadeHeight);
  // A ceiling-high brick follows the façade, so its derived height is not held to the range.
  const derivedHeight = region.block.height === null && def.toCeiling;
  const checks: Array<[string, Mm, Range, boolean]> = [
    ['width', rect.width, def.width, false],
    ['height', rect.height, def.height, derivedHeight],
    ['depth', region.extrude.thickness, def.depth, false],
  ];
  for (const [what, value, range, skip] of checks) {
    if (!skip && outside(value, range)) {
      return `${region.name}: ${what} ${round6(value)} mm is outside the allowed ${range.min}–${range.max} mm.`;
    }
  }
  return null;
}

/**
 * Checks the listed bricks: finite positive size, size inside the catalog range (known
 * types only), inside the façade, and no collision with any other brick. Returns the
 * first problem as a message, or null. Ids that are not bricks of this façade are ignored.
 */
export function validateBlocks(facade: Facade, ids: readonly Id[]): string | null {
  const blocks = blockRegions(facade);
  const boxes = new Map(blocks.map((r) => [r.id, blockBox(r, facade.height)]));

  for (const id of ids) {
    const region = blocks.find((r) => r.id === id);
    const box = boxes.get(id);
    if (!region || !box) continue;
    const { name, block, extrude } = region;
    const rect = blockRect(region, facade.height);
    const depth = extrude.thickness;

    const numbers = [block.x, block.z, rect.width, rect.height, depth, extrude.standoff];
    if (!numbers.every(Number.isFinite)) return `${name}: position and size must be finite numbers.`;
    if (!(rect.width > 0 && rect.height > 0 && depth > 0)) return `${name}: width, height and depth must be positive.`;
    if (extrude.standoff < 0) return `${name}: standoff cannot be negative.`;

    const range = blockRangeProblem(region, facade.height);
    if (range) return range;

    if (box.x0 < -EPS || box.x1 > facade.width + EPS || box.z0 < -EPS || box.z1 > facade.height + EPS) {
      return `${name} extends beyond the façade.`;
    }

    for (const other of blocks) {
      if (other.id === id) continue;
      if (boxesCollide(box, boxes.get(other.id)!)) return `${name} overlaps ${other.name}.`;
    }
  }
  return null;
}
