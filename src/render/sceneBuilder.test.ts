import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createWallPanelingExample } from '../core/examples/wallPaneling';
import { createBlockRegion } from '../core/model/factory';
import { firstFacade } from '../core/model/query';
import { addBlocks, applyOp } from '../core/ops/operations';
import { regenerateFacade } from '../core/parametric/regenerate';
import { buildGhostGroup, buildModelGroup, disposeGroup } from './sceneBuilder';

const ORIGIN = { x: 100, y: 50, z: 20 };

describe('buildGhostGroup', () => {
  it('builds one translucent prism with edge lines per rect, in front of the wall', () => {
    const rects = [
      { x: 700, z: 0, width: 600, height: 820 },
      { x: 1300, z: 0, width: 450, height: 820 },
    ];
    const group = buildGhostGroup(rects, 580, 18, ORIGIN, '#39c0ff');
    expect(group.userData.isGhost).toBe(true);
    expect(group.children).toHaveLength(2);
    const [a, b] = group.children as THREE.Mesh<THREE.BoxGeometry, THREE.MeshBasicMaterial>[];
    // y spans [-(standoff + depth), -standoff] from the façade origin
    expect(a.position.toArray()).toEqual([100 + 700 + 300, 50 - 18 - 290, 20 + 410]);
    expect(b.position.toArray()).toEqual([100 + 1300 + 225, 50 - 18 - 290, 20 + 410]);
    expect(a.geometry.parameters).toMatchObject({ width: 600, height: 580, depth: 820 });
    expect(b.geometry.parameters).toMatchObject({ width: 450, height: 580, depth: 820 });
    expect(a.material).toMatchObject({ opacity: 0.35, transparent: true, depthWrite: false });
    expect(a.material.color.getHexString()).toBe('39c0ff');
    for (const mesh of [a, b]) {
      expect(mesh.children).toHaveLength(1);
      const edges = mesh.children[0] as THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
      expect(edges).toBeInstanceOf(THREE.LineSegments);
      expect(edges.geometry.getAttribute('position').count).toBe(24); // 12 box edges
      expect(edges.material.color.getHexString()).toBe('39c0ff');
    }
  });

  it('skips empty and non-finite rects and a ghost without depth', () => {
    const rects = [
      { x: 0, z: 0, width: 0, height: 0 },
      { x: Number.NaN, z: 0, width: 600, height: 820 },
      { x: 0, z: 0, width: 600, height: Number.POSITIVE_INFINITY },
      { x: -700, z: 0, width: 600, height: 820 }, // outside the façade, still drawn
    ];
    expect(buildGhostGroup(rects, 580, 0, ORIGIN, '#ff5a5a').children).toHaveLength(1);
    expect(buildGhostGroup(rects, 0, 0, ORIGIN, '#ff5a5a').children).toHaveLength(0);
    expect(buildGhostGroup(rects, Number.NaN, 0, ORIGIN, '#ff5a5a').children).toHaveLength(0);
    expect(buildGhostGroup(rects, 580, Number.NaN, ORIGIN, '#ff5a5a').children).toHaveLength(0);
  });

  it('is released completely by disposeGroup', () => {
    const group = buildGhostGroup([{ x: 0, z: 0, width: 600, height: 820 }], 580, 0, ORIGIN, '#39c0ff');
    const live = new Set<object>();
    group.traverse((o) => {
      if (!(o instanceof THREE.Mesh || o instanceof THREE.LineSegments)) return;
      for (const res of [o.geometry, o.material as THREE.Material]) {
        live.add(res);
        res.addEventListener('dispose', () => live.delete(res));
      }
    });
    expect(live.size).toBe(4); // box, fill material, edge geometry, line material
    disposeGroup(group);
    expect(live.size).toBe(0);
  });
});

describe('buildModelGroup', () => {
  it('tags every brick mesh with its part and brick type, and leaves other solids untagged', () => {
    let doc = createWallPanelingExample();
    const facade = firstFacade(doc);
    const cabinet = createBlockRegion(facade.id, 'lowerCabinet', { x: 700, z: 0, width: 600, height: 820 }, { standoff: 18 });
    const unknown = createBlockRegion(facade.id, 'mysteryUnit', { x: 2000, z: 0, width: 500, height: 900 }, { depth: 400, standoff: 18 });
    doc = applyOp(doc, addBlocks(facade.id, [cabinet, unknown]));
    const model = regenerateFacade(doc, firstFacade(doc));
    const { group, objects } = buildModelGroup(model);

    expect(objects).toHaveLength(model.solids.length + 1);
    expect(group.children).toHaveLength(objects.length);
    const parts = objects.filter((o) => o.solid.part);
    expect(parts.length).toBeGreaterThan(5);
    for (const { solid, mesh } of parts) {
      expect(mesh.userData).toMatchObject({
        solidId: solid.id,
        regionId: solid.regionId,
        partKey: solid.part!.key,
        partRole: solid.part!.role,
        partName: solid.part!.name,
        blockType: solid.regionId === cabinet.id ? 'lowerCabinet' : 'mysteryUnit',
        material: solid.material.name,
        thickness_mm: solid.thickness,
      });
    }
    const door = parts.find((o) => o.solid.part!.role === 'door')!;
    expect(door.mesh.userData).toMatchObject({ partKey: 'door-1', blockType: 'lowerCabinet', material: 'Oak veneer', thickness_mm: 18 });
    expect(parts.filter((o) => o.solid.regionId === unknown.id).map((o) => o.mesh.userData.partKey)).toEqual(['box']);
    for (const { solid, mesh } of objects.filter((o) => !o.solid.part)) {
      expect(mesh.userData, solid.id).not.toHaveProperty('partKey');
      expect(mesh.userData, solid.id).not.toHaveProperty('blockType');
    }
    // extras must survive JSON, which is how they reach the GLB
    expect(JSON.parse(JSON.stringify(door.mesh.userData)).partRole).toBe('door');
    disposeGroup(group);
  });
});
