import { collectObstacles } from '../core/blocks/placement';
import type { Box } from '../core/blocks/types';
import { buildDrawings } from '../core/drawing/projection';
import type { Drawing } from '../core/drawing/types';
import { findFacade, firstFacade } from '../core/model/query';
import type { KadDocument } from '../core/model/types';
import { type FacadeModel, regenerateFacade } from '../core/parametric/regenerate';

// Regeneration is pure, so results are cached per (document, façade) identity.
// This module imports neither React nor the store, so the store can read derived geometry.
const modelCache = new WeakMap<KadDocument, Map<string, FacadeModel>>();
const drawingCache = new WeakMap<FacadeModel, Drawing[]>();
const obstacleCache = new WeakMap<FacadeModel, readonly Box[]>();

export function getModel(doc: KadDocument, facadeId: string): FacadeModel {
  let byFacade = modelCache.get(doc);
  if (!byFacade) {
    byFacade = new Map();
    modelCache.set(doc, byFacade);
  }
  let m = byFacade.get(facadeId);
  if (!m) {
    m = regenerateFacade(doc, findFacade(doc, facadeId) ?? firstFacade(doc));
    byFacade.set(facadeId, m);
  }
  return m;
}

export function getDrawings(m: FacadeModel): Drawing[] {
  let d = drawingCache.get(m);
  if (!d) {
    d = buildDrawings(m);
    drawingCache.set(m, d);
  }
  return d;
}

/** Everything a brick can hit or sit on in the model; shared by every pointer move on one document. */
export function getObstacles(m: FacadeModel): readonly Box[] {
  let boxes = obstacleCache.get(m);
  if (!boxes) {
    boxes = collectObstacles(m);
    obstacleCache.set(m, boxes);
  }
  return boxes;
}
