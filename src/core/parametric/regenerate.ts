import { getBlockDef } from '../blocks/catalog';
import { generateParts } from '../blocks/generators';
import { blockBox, blockRect, boxesCollide, blockRangeProblem } from '../blocks/geometry';
import type { Box, PartRole, PartSpec } from '../blocks/types';
import { EPS, round6, type Vec2, type Vec3 } from '../geometry/vec';
import { findMaterial } from '../model/materials';
import type {
  BlockRegion,
  Facade,
  Id,
  KadDocument,
  Material,
  Mm,
  PanelSystemRegion,
  SemanticType,
  SketchRegion,
} from '../model/types';
import { analyzeSketch } from '../sketch/faces';
import { buildPrism, type PrismDerived, type PrismGeometry } from '../solid/extrude';
import { computePanelLayout, type PanelLayoutResult } from './panelLayout';

export interface DerivedFace {
  /** Unique within the façade: `${regionId}/${faceKey}`. */
  id: string;
  regionId: Id;
  key: string;
  polygon: Vec2[];
  boundarySegments: Id[];
  /** Outward normal of the planar face (the façade plane faces −Y). */
  normal: Vec3;
  area: number;
  semantic: SemanticType;
  material: Id;
  panelIndex?: number;
}

/** The catalog part a brick solid was generated from. */
export interface SolidPart {
  key: string;
  role: PartRole;
  name: string;
  /** Drawn in the elevation and the 2D editor. */
  show: boolean;
  /** Thickness axis (cut list). */
  t: 'x' | 'z' | 'd';
}

export interface Solid extends PrismGeometry, PrismDerived {
  /** `${regionId}/${faceKey}/${instance}` — stable while the source definitions are stable. */
  id: string;
  facadeId: Id;
  regionId: Id;
  faceId: string;
  /** Feature chain that produced this solid. */
  featureIds: Id[];
  instance: number;
  panelIndex?: number;
  semantic: SemanticType;
  material: Material;
  thickness: Mm;
  standoff: Mm;
  /** Set on every solid of a brick, the placeholder box of an unknown type included. */
  part?: SolidPart;
}

/** A visible brick with a usable size: its nominal box and the solids generated from it. */
export interface DerivedBlock {
  regionId: Id;
  type: string;
  /** False when the type is not in the catalog; the brick is then a single placeholder box. */
  known: boolean;
  /** Façade-local nominal box. */
  box: Box;
  solidIds: string[];
}

export interface ModelIssue {
  severity: 'error' | 'warning';
  code: string;
  message: string;
  entityId: Id;
  refs?: Id[];
}

export interface FacadeModel {
  facade: Facade;
  wall: Solid;
  faces: DerivedFace[];
  solids: Solid[];
  layouts: Record<Id, PanelLayoutResult>;
  /** One entry per visible brick with a usable size, in document order; empty when there is none. */
  blocks: DerivedBlock[];
  issues: ModelIssue[];
}

const FACADE_NORMAL: Vec3 = { x: 0, y: -1, z: 0 };

function rectPolygon(x: number, z: number, w: number, h: number): Vec2[] {
  return [
    { x, y: z },
    { x: x + w, y: z },
    { x: x + w, y: z + h },
    { x, y: z + h },
  ];
}

function regionFaces(
  facade: Facade,
  region: PanelSystemRegion | SketchRegion,
  layouts: Record<Id, PanelLayoutResult>,
  issues: ModelIssue[],
): DerivedFace[] {
  if (region.source === 'panelSystem') {
    const layout = computePanelLayout(facade.width, facade.height, region.layout);
    layouts[region.id] = layout;
    for (const i of layout.issues) issues.push({ ...i, entityId: region.id });
    return layout.panels
      .filter((p) => !region.overrides[String(p.index)]?.suppressed)
      .map((p) => ({
        id: `${region.id}/panel-${p.index}`,
        regionId: region.id,
        key: `panel-${p.index}`,
        polygon: rectPolygon(p.x, p.z, p.width, p.height),
        boundarySegments: [],
        normal: FACADE_NORMAL,
        area: p.width * p.height,
        semantic: region.semantic,
        material: region.overrides[String(p.index)]?.material ?? region.material,
        panelIndex: p.index,
      }));
  }

  const analysis = analyzeSketch(region.sketch);
  for (const i of analysis.issues) issues.push({ severity: i.severity, code: i.code, message: i.message, entityId: region.id, refs: i.refs });
  return analysis.faces.map((f) => ({
    id: `${region.id}/${f.key}`,
    regionId: region.id,
    key: f.key,
    polygon: f.polygon,
    boundarySegments: f.boundarySegments,
    normal: FACADE_NORMAL,
    area: f.area,
    semantic: region.semantic,
    material: region.material,
  }));
}

/** Stand-in for a brick whose type this build does not know: its nominal box as one part. */
function placeholderPart(size: { width: Mm; height: Mm; depth: Mm }): PartSpec {
  return {
    key: 'box',
    role: 'board',
    name: 'Placeholder',
    x0: 0,
    x1: size.width,
    z0: 0,
    z1: size.height,
    d0: 0,
    d1: size.depth,
    front: false,
    show: true,
    t: 'd',
  };
}

/**
 * Brick → catalog parts → one face and one prism per part. A hidden brick keeps its slot:
 * its definition is still checked and its faces are listed, but nothing is built from it.
 * `placed` collects the boxes of the bricks handled so far, for the overlap check.
 */
function regenerateBlock(
  facade: Facade,
  region: BlockRegion,
  materials: Material[],
  placed: Box[],
  out: Pick<FacadeModel, 'faces' | 'solids' | 'blocks' | 'issues'>,
): void {
  const { block, extrude, name } = region;
  const rect = blockRect(region, facade.height);
  const depth = extrude.thickness;
  const { standoff } = extrude;

  const finite = [rect.x, rect.z, rect.width, rect.height, depth, standoff].every(Number.isFinite);
  if (!finite || !(rect.width > 0 && rect.height > 0 && depth > 0)) {
    out.issues.push({
      severity: 'error',
      code: 'block-size',
      message: `${name}: position and size must be finite, with a positive width, height and depth.`,
      entityId: region.id,
    });
    return;
  }
  if (standoff < 0) {
    out.issues.push({ severity: 'error', code: 'standoff', message: `${name}: standoff cannot be negative.`, entityId: region.id });
    return;
  }

  const box = blockBox(region, facade.height);
  for (const other of placed) {
    if (!boxesCollide(box, other)) continue;
    const otherName = facade.regions.find((r) => r.id === other.id)?.name ?? other.id;
    out.issues.push({ severity: 'error', code: 'block-overlap', message: `${name} overlaps ${otherName}.`, entityId: region.id, refs: [other.id] });
  }
  placed.push(box);

  const def = getBlockDef(block.type);
  if (!def) {
    out.issues.push({
      severity: 'warning',
      code: 'block-unknown-type',
      message: `${name}: unknown brick type "${block.type}", kept as a placeholder box.`,
      entityId: region.id,
    });
  }
  const range = blockRangeProblem(region, facade.height);
  if (range) out.issues.push({ severity: 'warning', code: 'block-range', message: range, entityId: region.id });
  const size = { width: rect.width, height: rect.height, depth };
  const parts = def ? generateParts(def, size, block.params) : [placeholderPart(size)];

  const solidIds: string[] = [];
  for (const part of parts) {
    const x0 = round6(rect.x + part.x0);
    const x1 = round6(rect.x + part.x1);
    const z0 = round6(rect.z + part.z0);
    const z1 = round6(rect.z + part.z1);
    // exact corners: x0 + (x1 - x0) could differ from x1 in the last bit
    const corners = (): Vec2[] => [
      { x: x0, y: z0 },
      { x: x1, y: z0 },
      { x: x1, y: z1 },
      { x: x0, y: z1 },
    ];
    const materialId = part.front && block.frontMaterial ? block.frontMaterial : region.material;
    const face: DerivedFace = {
      id: `${region.id}/${part.key}`,
      regionId: region.id,
      key: part.key,
      polygon: corners(),
      boundarySegments: [],
      normal: FACADE_NORMAL,
      area: round6((x1 - x0) * (z1 - z0)),
      semantic: region.semantic,
      material: materialId,
    };
    out.faces.push(face);
    if (!region.visible) continue;

    const geom: PrismGeometry = {
      profile: corners(),
      origin: facade.origin,
      y0: round6(-(standoff + part.d1)),
      y1: round6(-(standoff + part.d0)),
    };
    const solid: Solid = {
      ...geom,
      ...buildPrism(geom),
      id: `${face.id}/0`,
      facadeId: facade.id,
      regionId: region.id,
      faceId: face.id,
      featureIds: [extrude.id],
      instance: 0,
      semantic: region.semantic,
      material: findMaterial(materials, materialId),
      thickness: round6(part.d1 - part.d0),
      standoff: round6(standoff + part.d0),
      part: { key: part.key, role: part.role, name: part.name, show: part.show, t: part.t },
    };
    out.solids.push(solid);
    solidIds.push(solid.id);
  }
  if (!region.visible) return;

  // reported once on the nominal box, not once per part
  if (box.x0 < -EPS || box.x1 > facade.width + EPS || box.z0 < -EPS || box.z1 > facade.height + EPS) {
    out.issues.push({ severity: 'warning', code: 'outside-facade', message: `${name}: brick extends beyond the façade.`, entityId: region.id });
  }
  out.blocks.push({ regionId: region.id, type: block.type, known: def !== undefined, box, solidIds });
}

/**
 * Regenerates all derived geometry of a façade from its parametric definition:
 *   region → faces (layout or sketch analysis) → extrude feature → pattern → solids;
 *   brick  → catalog parts → one face and one solid per part.
 * Pure and deterministic: the same document always yields the same model.
 */
export function regenerateFacade(doc: KadDocument, facade: Facade): FacadeModel {
  const materials = doc.project.materials;
  const issues: ModelIssue[] = [];
  const layouts: Record<Id, PanelLayoutResult> = {};
  const faces: DerivedFace[] = [];
  const solids: Solid[] = [];
  const blocks: DerivedBlock[] = [];
  const placedBlocks: Box[] = [];

  if (!(facade.width > 0) || !(facade.height > 0)) {
    issues.push({ severity: 'error', code: 'facade-size', message: 'Façade width and height must be positive.', entityId: facade.id });
  }
  if (!(facade.wallThickness > 0)) {
    issues.push({ severity: 'error', code: 'wall-thickness', message: 'Wall thickness must be positive.', entityId: facade.id });
  }

  const wallGeom: PrismGeometry = {
    profile: rectPolygon(0, 0, Math.max(facade.width, 1e-3), Math.max(facade.height, 1e-3)),
    origin: facade.origin,
    y0: 0,
    y1: Math.max(facade.wallThickness, 1e-3),
  };
  const wall: Solid = {
    ...wallGeom,
    ...buildPrism(wallGeom),
    id: `${facade.id}/wall`,
    facadeId: facade.id,
    regionId: facade.id,
    faceId: `${facade.id}/wall`,
    featureIds: [],
    instance: 0,
    semantic: 'wall',
    material: findMaterial(materials, facade.wallMaterial),
    thickness: facade.wallThickness,
    standoff: 0,
  };

  for (const region of facade.regions) {
    if (region.source === 'block') {
      regenerateBlock(facade, region, materials, placedBlocks, { faces, solids, blocks, issues });
      continue;
    }
    const rFaces = regionFaces(facade, region, layouts, issues);
    faces.push(...rFaces);
    if (!region.visible) continue;

    const { extrude, pattern } = region;
    if (!(extrude.thickness > 0)) {
      issues.push({ severity: 'error', code: 'thickness', message: `${region.name}: thickness must be positive.`, entityId: region.id });
      continue;
    }
    if (extrude.standoff < 0) {
      issues.push({ severity: 'error', code: 'standoff', message: `${region.name}: standoff cannot be negative.`, entityId: region.id });
      continue;
    }
    const instances = pattern ? Math.max(1, Math.floor(pattern.count)) : 1;
    const featureIds = pattern ? [extrude.id, pattern.id] : [extrude.id];

    for (const face of rFaces) {
      const override =
        region.source === 'panelSystem' && face.panelIndex !== undefined ? region.overrides[String(face.panelIndex)] : undefined;
      const thickness = override?.thickness ?? extrude.thickness;
      if (!(thickness > 0)) {
        issues.push({ severity: 'error', code: 'thickness', message: `${region.name}: panel thickness must be positive.`, entityId: region.id });
        continue;
      }
      for (let k = 0; k < instances; k++) {
        const dx = pattern && pattern.axis === 'x' ? k * pattern.spacing : 0;
        const dz = pattern && pattern.axis === 'z' ? k * pattern.spacing : 0;
        const geom: PrismGeometry = {
          profile: face.polygon.map((p) => ({ x: p.x + dx, y: p.y + dz })),
          origin: facade.origin,
          y0: -(extrude.standoff + thickness),
          y1: -extrude.standoff,
        };
        const derived = buildPrism(geom);
        const solid: Solid = {
          ...geom,
          ...derived,
          id: `${face.id}/${k}`,
          facadeId: facade.id,
          regionId: region.id,
          faceId: face.id,
          featureIds,
          instance: k,
          panelIndex: face.panelIndex,
          semantic: region.semantic,
          material: findMaterial(materials, face.material),
          thickness,
          standoff: extrude.standoff,
        };
        const outside =
          derived.bbox.min.x < facade.origin.x - 1e-6 ||
          derived.bbox.max.x > facade.origin.x + facade.width + 1e-6 ||
          derived.bbox.min.z < facade.origin.z - 1e-6 ||
          derived.bbox.max.z > facade.origin.z + facade.height + 1e-6;
        if (outside) {
          issues.push({ severity: 'warning', code: 'outside-facade', message: `${region.name}: solid extends beyond the façade.`, entityId: region.id, refs: [solid.id] });
        }
        solids.push(solid);
      }
    }
  }

  // A brick may sit in front of a panel or a sketch solid, but must not run into one.
  // Checked last: those solids can come from regions listed after the brick.
  const o = facade.origin;
  const others: Box[] = solids
    .filter((s) => !s.part)
    .map((s) => ({
      id: s.id,
      kind: 'solid',
      x0: s.bbox.min.x - o.x,
      x1: s.bbox.max.x - o.x,
      z0: s.bbox.min.z - o.z,
      z1: s.bbox.max.z - o.z,
      y0: s.bbox.min.y - o.y,
      y1: s.bbox.max.y - o.y,
      seat: false,
    }));
  for (const b of blocks) {
    const hits = others.filter((other) => boxesCollide(b.box, other));
    if (hits.length === 0) continue;
    const name = facade.regions.find((r) => r.id === b.regionId)?.name ?? b.regionId;
    const what = hits.length === 1 ? 'another component' : `${hits.length} other components`;
    issues.push({ severity: 'warning', code: 'block-clash', message: `${name} intersects ${what}.`, entityId: b.regionId, refs: hits.map((h) => h.id) });
  }

  return { facade, wall, faces, solids, layouts, blocks, issues };
}

export function regenerate(doc: KadDocument): FacadeModel[] {
  return doc.project.spaces.flatMap((s) => s.facades.map((f) => regenerateFacade(doc, f)));
}
