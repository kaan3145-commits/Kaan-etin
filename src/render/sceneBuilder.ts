import * as THREE from 'three';
import type { Rect } from '../core/blocks/types';
import type { Vec3 } from '../core/geometry/vec';
import type { FacadeModel, Solid } from '../core/parametric/regenerate';

/**
 * Converts derived solids into Three.js objects. This is a one-way view of the
 * geometry model: nothing here is ever read back into the document.
 * World coordinates are used as-is (millimetres, Z up).
 */

export interface SolidObject {
  solid: Solid;
  mesh: THREE.Mesh;
  edges: THREE.LineSegments;
}

export function meshGeometry(solid: Solid): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(solid.mesh.positions, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(solid.mesh.normals, 3));
  g.setIndex(solid.mesh.indices);
  g.computeBoundingSphere();
  return g;
}

export function edgeGeometry(solid: Solid): THREE.BufferGeometry {
  const pts: number[] = [];
  for (const [a, b] of solid.edges) pts.push(a.x, a.y, a.z, b.x, b.y, b.z);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  return g;
}

const materialCache = new Map<string, THREE.MeshStandardMaterial>();

export function surfaceMaterial(solid: Solid): THREE.MeshStandardMaterial {
  const key = `${solid.material.id}|${solid.material.color}|${solid.semantic === 'wall'}`;
  let m = materialCache.get(key);
  if (!m) {
    m = new THREE.MeshStandardMaterial({
      color: new THREE.Color(solid.material.color),
      roughness: solid.material.roughness,
      metalness: solid.material.category === 'metal' ? 0.6 : 0,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    m.name = solid.material.name;
    materialCache.set(key, m);
  }
  return m;
}

/** `blockType` is the catalog type of the brick a part solid belongs to. */
export function buildSolidObject(solid: Solid, edgeColor = 0x2a2a2a, blockType?: string): SolidObject {
  const mesh = new THREE.Mesh(meshGeometry(solid), surfaceMaterial(solid).clone());
  mesh.name = solid.id;
  // userData travels into the GLB as node `extras`
  mesh.userData = {
    solidId: solid.id,
    regionId: solid.regionId,
    semantic: solid.semantic,
    material: solid.material.name,
    thickness_mm: solid.thickness,
    volume_mm3: solid.volume,
    ...(solid.part && { partKey: solid.part.key, partRole: solid.part.role, partName: solid.part.name, blockType }),
  };
  const edges = new THREE.LineSegments(edgeGeometry(solid), new THREE.LineBasicMaterial({ color: edgeColor }));
  edges.name = `${solid.id}#edges`;
  edges.userData = { solidId: solid.id, isEdges: true };
  mesh.add(edges);
  return { solid, mesh, edges };
}

/** Whole façade model (wall + components) as a scene graph. */
export function buildModelGroup(model: FacadeModel): { group: THREE.Group; objects: SolidObject[] } {
  const group = new THREE.Group();
  group.name = model.facade.name;
  const blockTypes = new Map(model.blocks.map((b) => [b.regionId, b.type]));
  const objects = [
    buildSolidObject(model.wall, 0x777777),
    ...model.solids.map((s) => buildSolidObject(s, undefined, s.part && blockTypes.get(s.regionId))),
  ];
  for (const o of objects) group.add(o.mesh);
  return { group, objects };
}

/**
 * Preview of the bricks a click would add: one translucent prism with edge lines per
 * façade-local rect. It is not part of the model, so it is never picked or exported.
 * A blocked ghost can carry empty or non-finite rects; those are skipped.
 */
export function buildGhostGroup(
  rects: readonly Rect[],
  depth: number,
  standoff: number,
  origin: Vec3,
  color: THREE.ColorRepresentation,
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'ghost';
  group.userData = { isGhost: true };
  if (!(depth > 0) || !Number.isFinite(depth + standoff)) return group;
  const fill = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.35, depthWrite: false });
  // drawn over everything, so a ghost that is blocked inside a brick still shows its outline
  const line = new THREE.LineBasicMaterial({ color, depthTest: false });
  for (const r of rects) {
    if (!(r.width > 0 && r.height > 0) || !Number.isFinite(r.x + r.z + r.width + r.height)) continue;
    const box = new THREE.BoxGeometry(r.width, depth, r.height);
    const mesh = new THREE.Mesh(box, fill);
    mesh.position.set(origin.x + r.x + r.width / 2, origin.y - standoff - depth / 2, origin.z + r.z + r.height / 2);
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(box), line);
    edges.renderOrder = 1;
    mesh.add(edges);
    group.add(mesh);
  }
  return group;
}

export function disposeGroup(group: THREE.Object3D) {
  group.traverse((o) => {
    if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) {
      o.geometry.dispose();
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      mats.forEach((m) => m.dispose());
    }
  });
}
