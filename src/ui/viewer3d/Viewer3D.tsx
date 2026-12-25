import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { getBlockDef } from '../../core/blocks/catalog';
import type { Facade } from '../../core/model/types';
import { buildGhostGroup, buildModelGroup, disposeGroup, type SolidObject } from '../../render/sceneBuilder';
import { useModel } from '../../state/derived';
import { type Ghost, type PointerInput, type ViewPreset, useStore } from '../../state/store';
import { blurFormFocus } from '../util/download';
import { aimCursor, homeZ, spanAcross } from './aim';

const VIEW_DIRS: Record<ViewPreset, { dir: THREE.Vector3; up: THREE.Vector3 }> = {
  // true isometric: equal angles to X, Y and Z, seen from front-right-above
  iso: { dir: new THREE.Vector3(1, -1, 1).normalize(), up: new THREE.Vector3(0, 0, 1) },
  front: { dir: new THREE.Vector3(0, -1, 0), up: new THREE.Vector3(0, 0, 1) },
  top: { dir: new THREE.Vector3(0, -1e-4, 1).normalize(), up: new THREE.Vector3(0, 0, 1) },
  right: { dir: new THREE.Vector3(1, 0, 0), up: new THREE.Vector3(0, 0, 1) },
};

const SELECT_COLOR = new THREE.Color('#ff8a00');
const HOVER_EMISSIVE = new THREE.Color('#2a3b55');
const GHOST_COLORS: Record<Ghost['status'], string> = { ok: '#39c0ff', fit: '#ffb020', blocked: '#ff5a5a' };
/** Pointer travel (px) from which a press is an orbit or pan drag, not a click. */
const DRAG_PX = 4;

interface Ctx {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.OrthographicCamera;
  controls: OrbitControls;
  group: THREE.Group | null;
  ghost: THREE.Group | null;
  objects: SolidObject[];
  meshes: THREE.Mesh[];
  facade: Facade | null;
  frustum: number;
  /** The camera is where a view preset left it, so the view is fitted again when the pane changes size. */
  pristine: boolean;
  render: () => void;
  /** Brick tool: recomputes the ghost for where the pointer rests over this view. */
  aim: () => boolean;
  /** Puts the size label (and the reason when blocked) above the ghost; without an argument it follows the camera. */
  label: (ghost?: Ghost | null) => void;
}

const drawable = (r: Ghost['rects'][number]) => r.width > 0 && r.height > 0 && Number.isFinite(r.x + r.z + r.width + r.height);

export function Viewer3D() {
  const hostRef = useRef<HTMLDivElement>(null);
  const ctxRef = useRef<Ctx | null>(null);
  const model = useModel();
  const selection = useStore((s) => s.selection);
  const hover = useStore((s) => s.hover);
  const viewPreset = useStore((s) => s.viewPreset);
  const ghost = useStore((s) => s.ghost);
  const tool = useStore((s) => s.tool);
  const fitted = useRef({ id: '', wall: '' });

  // one-time renderer setup
  useEffect(() => {
    const host = hostRef.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setClearColor(0x1d2024);
    host.appendChild(renderer.domElement);
    const canvas = renderer.domElement;

    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xffffff, 0x3a3a3a, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(3000, -5000, 6000);
    scene.add(sun);
    const fill = new THREE.DirectionalLight(0xffffff, 0.5);
    fill.position.set(-4000, -2000, 1000);
    scene.add(fill);

    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 200000);
    camera.up.set(0, 0, 1);
    const controls = new OrbitControls(camera, canvas);
    controls.enableDamping = false;
    controls.screenSpacePanning = true;

    const ray = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const aimRay = (clientX: number, clientY: number) => {
      const r = canvas.getBoundingClientRect();
      const sx = clientX - r.left;
      const sy = clientY - r.top;
      ray.setFromCamera(ndc.set((sx / r.width) * 2 - 1, -(sy / r.height) * 2 + 1), camera);
      return { sx, sy, height: r.height };
    };

    /** Where the pointer rests over the canvas (client px) with the modifier keys; null once it has left. */
    let at: { x: number; y: number; shift: boolean; alt: boolean } | null = null;
    let down: { x: number; y: number } | null = null;
    let dragged = false;

    const aim = (): boolean => {
      const s = useStore.getState();
      const f = ctx.facade;
      const def = s.brush && getBlockDef(s.brush.type);
      if (s.tool !== 'brick' || !at || !f || !s.brush || !def) return false;
      const { sx, sy, height } = aimRay(at.x, at.y);
      const hit = ray.intersectObjects(ctx.meshes, false)[0];
      const cursor = aimCursor(ray.ray.origin, ray.ray.direction, hit?.point ?? null, f, homeZ(def, s.brush.height, f.height));
      if (!cursor) {
        s.clearGhost();
        return false;
      }
      const p: PointerInput = { cursor, pxPerMm: (height * camera.zoom) / ctx.frustum, sx, sy, shift: at.shift, alt: at.alt, source: '3d' };
      s.pointerAt(p);
      return true;
    };

    // The 2D editor labels its own ghost; this label shows only while the pointer is over the 3D view.
    const chip = document.createElement('div');
    chip.className = 'ghost-chip';
    chip.hidden = true;
    host.appendChild(chip);
    let labelled: Ghost | null = null;
    const corner = new THREE.Vector3();
    const label = (g: Ghost | null = labelled) => {
      labelled = g;
      const f = ctx.facade;
      chip.hidden = !g || !f || !at;
      if (!g || !f || !at) return;
      const w = host.clientWidth;
      const h = host.clientHeight;
      // above the ghost's outline on screen; a ghost without a drawable rect is labelled at the pointer
      const box = canvas.getBoundingClientRect();
      let x0 = at.x - box.left;
      let x1 = x0;
      let top = at.y - box.top;
      const rects = g.rects.filter(drawable);
      if (rects.length > 0) {
        x0 = top = Infinity;
        x1 = -Infinity;
        for (const r of rects) {
          for (const k of [0, 1, 2, 3, 4, 5, 6, 7]) {
            corner.set(f.origin.x + r.x + (k & 1) * r.width, f.origin.y - g.standoff - ((k >> 1) & 1) * g.depth, f.origin.z + r.z + (k >> 2) * r.height);
            corner.project(camera);
            const px = ((corner.x + 1) / 2) * w;
            x0 = Math.min(x0, px);
            x1 = Math.max(x1, px);
            top = Math.min(top, ((1 - corner.y) / 2) * h);
          }
        }
      }
      chip.textContent = g.reason ? `${g.label}\n${g.reason}` : g.label;
      chip.style.color = GHOST_COLORS[g.status];
      chip.style.left = `${Math.max(4, Math.min((x0 + x1 - chip.offsetWidth) / 2, w - chip.offsetWidth - 4))}px`;
      chip.style.top = `${Math.max(4, top - chip.offsetHeight - 6)}px`;
    };

    const ctx: Ctx = {
      renderer,
      scene,
      camera,
      controls,
      group: null,
      ghost: null,
      objects: [],
      meshes: [],
      facade: null,
      frustum: 6000,
      pristine: false,
      render: () => renderer.render(scene, camera),
      aim,
      label,
    };
    ctxRef.current = ctx;
    const onControls = () => {
      ctx.pristine = false;
      // zoom and pan move the wall under a resting pointer; during a drag the ghost waits for the release
      if (!down) aim();
      ctx.render();
      label();
    };
    controls.addEventListener('change', onControls);

    const resize = () => {
      const w = host.clientWidth || 1;
      const h = host.clientHeight || 1;
      renderer.setSize(w, h);
      const aspect = w / h;
      camera.left = (-ctx.frustum * aspect) / 2;
      camera.right = (ctx.frustum * aspect) / 2;
      camera.top = ctx.frustum / 2;
      camera.bottom = -ctx.frustum / 2;
      camera.updateProjectionMatrix();
      ctx.render();
      if (ctx.pristine) applyViewRef.current(useStore.getState().viewPreset.preset);
    };
    const ro = new ResizeObserver(resize);
    ro.observe(host);
    resize();

    const pick = (ev: PointerEvent): SolidObject | undefined => {
      aimRay(ev.clientX, ev.clientY);
      const hits = ray.intersectObjects(ctx.meshes, false);
      return ctx.objects.find((o) => o.mesh === hits[0]?.object);
    };
    const onDown = (ev: PointerEvent) => {
      blurFormFocus();
      down = { x: ev.clientX, y: ev.clientY };
      dragged = false;
    };
    const onMove = (ev: PointerEvent) => {
      const s = useStore.getState();
      if (ev.buttons) {
        // a drag that returns to where it started is still a drag
        if (down && Math.hypot(ev.clientX - down.x, ev.clientY - down.y) >= DRAG_PX) dragged = true;
        return;
      }
      at = { x: ev.clientX, y: ev.clientY, shift: ev.shiftKey, alt: ev.altKey };
      if (s.tool === 'brick') {
        if (s.hover !== null) s.setHover(null);
        aim();
        return;
      }
      const hit = pick(ev);
      // a brick is hovered as a whole, under its region id
      const id = !hit || hit.solid.semantic === 'wall' ? null : hit.solid.part ? hit.solid.regionId : hit.solid.id;
      if (s.hover !== id) s.setHover(id);
    };
    const onUp = (ev: PointerEvent) => {
      const click = down !== null && !dragged && Math.hypot(ev.clientX - down.x, ev.clientY - down.y) < DRAG_PX;
      down = null;
      const s = useStore.getState();
      if (s.tool === 'brick') {
        // an orbit or pan never places; it only moved the wall under the pointer
        at = { x: ev.clientX, y: ev.clientY, shift: ev.shiftKey, alt: ev.altKey };
        if (aim() && click && ev.button === 0) s.commitGhost();
        return;
      }
      if (!click) return;
      const hit = pick(ev);
      if (!hit) s.select(null);
      else if (hit.solid.semantic === 'wall') s.select({ kind: 'facade', id: hit.solid.facadeId });
      // Delete, nudge and the Brick panel act on the region, so a brick part selects its brick.
      else if (hit.solid.part) s.select({ kind: 'region', id: hit.solid.regionId });
      else s.select({ kind: 'solid', id: hit.solid.id, regionId: hit.solid.regionId });
    };
    const onLeave = () => {
      at = null;
      down = null;
      const s = useStore.getState();
      if (s.tool === 'brick') s.clearGhost();
      if (s.hover !== null) s.setHover(null);
    };
    // The store does not listen to keys: Shift (fill) and Alt (free) refresh the ghost under a resting pointer.
    const onKey = (ev: KeyboardEvent) => {
      if (!at || (at.shift === ev.shiftKey && at.alt === ev.altKey)) return;
      at = { ...at, shift: ev.shiftKey, alt: ev.altKey };
      if (!down) aim();
    };
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onLeave);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerleave', onLeave);
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);

    return () => {
      ro.disconnect();
      controls.dispose();
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onLeave);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerleave', onLeave);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
      if (ctx.group) disposeGroup(ctx.group);
      if (ctx.ghost) disposeGroup(ctx.ghost);
      renderer.dispose();
      canvas.remove();
      chip.remove();
      ctxRef.current = null;
    };
  }, []);

  const applyView = (preset: ViewPreset) => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    const f = model.facade;
    const center = new THREE.Vector3(f.origin.x + f.width / 2, f.origin.y, f.origin.z + f.height / 2);
    const radius = Math.hypot(f.width, f.height, f.wallThickness + 600) / 2;
    const { dir, up } = VIEW_DIRS[preset];
    ctx.camera.up.copy(up);
    ctx.camera.position.copy(center.clone().add(dir.clone().multiplyScalar(radius * 6)));
    ctx.camera.near = 1;
    ctx.camera.far = radius * 20;
    ctx.camera.zoom = 1;
    ctx.controls.target.copy(center);
    ctx.controls.update();
    const host = hostRef.current!;
    const aspect = (host.clientWidth || 1) / (host.clientHeight || 1);
    // A narrow pane (split layout) would cut the ends of the wall off: the view widens until the
    // wall and the 600 mm in front of it fit across.
    ctx.camera.updateMatrixWorld();
    const right = new THREE.Vector3().setFromMatrixColumn(ctx.camera.matrixWorld, 0);
    ctx.frustum = Math.max(radius * 2.3, (spanAcross(right, f) * 1.06) / aspect);
    ctx.camera.left = (-ctx.frustum * aspect) / 2;
    ctx.camera.right = (ctx.frustum * aspect) / 2;
    ctx.camera.top = ctx.frustum / 2;
    ctx.camera.bottom = -ctx.frustum / 2;
    ctx.camera.updateProjectionMatrix();
    ctx.render();
    ctx.pristine = true;
  };
  const applyViewRef = useRef(applyView);
  applyViewRef.current = applyView;

  // rebuild scene objects whenever the derived model changes
  useEffect(() => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    const old = ctx.group;
    if (old) ctx.scene.remove(old);
    const { group, objects } = buildModelGroup(model);
    ctx.scene.add(group);
    ctx.group = group;
    ctx.objects = objects;
    ctx.meshes = objects.map((o) => o.mesh);
    ctx.facade = model.facade;
    // a wall that changes size is fitted again only while the view is still the preset
    const wall = `${model.facade.width}x${model.facade.height}`;
    if (fitted.current.id !== model.facade.id || (ctx.pristine && fitted.current.wall !== wall)) {
      fitted.current = { id: model.facade.id, wall };
      applyView(useStore.getState().viewPreset.preset);
    }
    ctx.render();
    // Only after the render: the new materials then hold the shader programs of the old ones.
    // Disposed first, the programs would be deleted and compiled again on every change (a live drag).
    if (old) disposeGroup(old);
  }, [model]);

  // The ghost lives in its own group, so a pointer move never rebuilds the model.
  const origin = model.facade.origin;
  useEffect(() => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    const old = ctx.ghost;
    if (old) ctx.scene.remove(old);
    ctx.ghost = ghost && buildGhostGroup(ghost.rects, ghost.depth, ghost.standoff, origin, GHOST_COLORS[ghost.status]);
    if (ctx.ghost) ctx.scene.add(ctx.ghost);
    ctx.render();
    // after the render, like the model group: a moving ghost keeps its shader program
    if (old) disposeGroup(old);
    ctx.label(ghost);
  }, [ghost, origin]);

  // highlight
  useEffect(() => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    for (const o of ctx.objects) {
      const mat = o.mesh.material as THREE.MeshStandardMaterial;
      const edgeMat = o.edges.material as THREE.LineBasicMaterial;
      const selected =
        (selection?.kind === 'solid' && selection.id === o.solid.id) ||
        (selection?.kind === 'region' && selection.id === o.solid.regionId) ||
        (selection?.kind === 'facade' && o.solid.semantic === 'wall' && selection.id === o.solid.facadeId);
      const hovered = hover !== null && (hover === o.solid.id || (o.solid.part !== undefined && hover === o.solid.regionId));
      mat.emissive.copy(selected ? SELECT_COLOR.clone().multiplyScalar(0.35) : hovered ? HOVER_EMISSIVE : new THREE.Color(0));
      edgeMat.color.set(selected ? SELECT_COLOR : o.solid.semantic === 'wall' ? 0x777777 : 0x2a2a2a);
    }
    ctx.render();
  }, [selection, hover, model]);

  useEffect(() => {
    applyView(viewPreset.preset);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewPreset]);

  // Arming a brick from the keyboard shows the ghost under a pointer that already rests here;
  // so does an undo or a redo, which clear it (and change what lies under the pointer).
  useEffect(() => {
    if (tool === 'brick') ctxRef.current?.aim();
  }, [tool, model]);

  return <div ref={hostRef} className="viewer3d" data-testid="viewer3d" style={tool === 'brick' ? { cursor: 'crosshair' } : undefined} />;
}
