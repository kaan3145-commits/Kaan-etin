import { getBlockDef } from '../blocks/catalog';
import { planFill } from '../blocks/fill';
import { collectObstacles, resolvePlacement, type PlacementInput } from '../blocks/placement';
import { createBlockRegion, createDocument } from '../model/factory';
import { firstFacade } from '../model/query';
import type { KadDocument, Mm } from '../model/types';
import { addBlocks, applyOp } from '../ops/operations';
import { regenerateFacade } from '../parametric/regenerate';

/** Zoom the clicks are resolved at: 1 px = 5 mm, a 4200 mm wall across an 840 px view. */
const PX_PER_MM = 0.2;

/**
 * One click of the brick tool with the catalog defaults of `type`: the ghost under the
 * façade-local cursor (x, z) becomes a brick, or with `fill` (Shift) a run along its free row.
 * Position, size and seating come from the placement rules, as they do in the editor.
 */
function click(doc: KadDocument, type: string, x: Mm, z: Mm, fill = false): KadDocument {
  const def = getBlockDef(type);
  if (!def) throw new Error(`Unknown brick type "${type}"`);
  const facade = firstFacade(doc);
  const input: PlacementInput = {
    def,
    width: def.width.def,
    height: def.toCeiling ? null : def.height.def,
    depth: def.depth.def,
    cursor: { x, y: z },
    facade: { width: facade.width, height: facade.height },
    boxes: collectObstacles(regenerateFacade(doc, facade)),
    pxPerMm: PX_PER_MM,
    free: false,
    allowFit: true,
  };
  const at = resolvePlacement(input);
  if (at.status === 'blocked') throw new Error(`${def.name} cannot be placed at (${x}, ${z}): ${at.reason}`);
  const rects = fill ? planFill(input, at).rects : [at.rect];
  const blocks = rects.map((r) =>
    createBlockRegion(
      facade.id,
      type,
      // a ceiling-high brick stays ceiling-high: its height is not stored
      { x: r.x, z: r.z, width: r.width, height: input.height === null ? null : r.height },
      { depth: input.depth, standoff: at.standoff },
    ),
  );
  return applyOp(doc, addBlocks(facade.id, blocks));
}

/**
 * Second milestone demonstration: a 4200 × 2800 mm wall furnished in five clicks. A tall
 * cabinet at the left, a ceiling-high end panel at the right, and between them a run of five
 * lower cabinets, five upper cabinets and a countertop over the lowers.
 */
export function createFurnishedWallExample(): KadDocument {
  let doc = createDocument({
    name: 'Furnished wall — milestone 2',
    facade: { width: 4200, height: 2800, name: 'Façade A' },
  });
  doc = click(doc, 'tallCabinet', 200, 500);
  doc = click(doc, 'panel', 4000, 1400);
  doc = click(doc, 'lowerCabinet', 2000, 300, true);
  doc = click(doc, 'upperCabinet', 2000, 1800, true);
  doc = click(doc, 'countertop', 2000, 850, true);
  return { ...doc, revision: 0 };
}
