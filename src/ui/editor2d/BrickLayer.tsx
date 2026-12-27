import { memo, useMemo } from 'react';
import { Circle, Group, Label, Line, Rect, Tag, Text } from 'react-konva';
import { getBlockDef } from '../../core/blocks/catalog';
import { blockRect } from '../../core/blocks/geometry';
import { neighbourSlot, slotRect, slotStandoff } from '../../core/blocks/placement';
import type { Edge, Side } from '../../core/blocks/types';
import { formatMm } from '../../core/drawing/dimensions';
import type { Id } from '../../core/model/types';
import type { FacadeModel } from '../../core/parametric/regenerate';
import { getObstacles } from '../../state/modelCache';
import type { Ghost } from '../../state/store';

export interface View {
  scale: number; // px per mm
  ox: number;
  oy: number;
}

const GHOST_COLORS = { ok: '#39c0ff', fit: '#ffb020', blocked: '#ff5a5a' } as const;
const EDGE = '#101214';
const SELECT = '#ff8a00';
const HOVER = '#8cc8ff';
const FONT = 'IBM Plex Mono, Menlo, monospace';
/** Distance (px) of a '+' disc from the edge it extends. */
const PLUS_OFFSET = 20;
/** Thickness (px) of a resize grip. */
const GRIP = 6;

/** Screen rectangle of a façade-local extent. */
const screenRect = (v: View, x0: number, x1: number, z0: number, z1: number) => ({
  x: v.ox + x0 * v.scale,
  y: v.oy - z1 * v.scale,
  width: (x1 - x0) * v.scale,
  height: (z1 - z0) * v.scale,
});

/** Bricks of the façade: one hit rectangle per brick, with its visible parts drawn on top. */
export const BrickShapes = memo(function BrickShapes(p: {
  model: FacadeModel;
  view: View;
  selectedId: Id | null;
  hoverId: string | null;
  faded: boolean;
}) {
  const { model, view } = p;
  const solids = useMemo(() => new Map(model.solids.map((s) => [s.id, s])), [model]);
  // Back to front, so a brick seated on a wall panel is drawn, and hit, above it.
  const blocks = useMemo(() => [...model.blocks].sort((a, b) => b.box.y0 - a.box.y0), [model]);
  return (
    <>
      {blocks.map((b) => {
        const r = screenRect(view, b.box.x0, b.box.x1, b.box.z0, b.box.z1);
        const parts = b.solidIds.flatMap((id) => solids.get(id) ?? []);
        return (
          <Group key={b.regionId}>
            <Rect
              name={`block|${b.regionId}|${b.regionId}`}
              {...r}
              // the body material, dimmed: what shows between the fronts or inside an open unit
              fill={parts[0]?.material.color ?? '#888888'}
              opacity={p.faded ? 0.3 : 0.5}
              stroke={EDGE}
              strokeWidth={1}
              perfectDrawEnabled={false}
            />
            {parts
              .filter((s) => s.part?.show)
              .map((s) => {
                const [a, , c] = s.profile;
                return (
                  <Rect
                    key={s.id}
                    {...screenRect(view, a.x, c.x, a.y, c.y)}
                    fill={s.material.color}
                    opacity={p.faded ? 0.55 : 0.92}
                    stroke={EDGE}
                    strokeWidth={1}
                    dash={b.known ? undefined : [6, 4]}
                    perfectDrawEnabled={false}
                    listening={false}
                  />
                );
              })}
          </Group>
        );
      })}
      {/* above every brick, or a neighbour drawn later would cover half of the outline */}
      {blocks.map((b) => {
        const sel = p.selectedId === b.regionId;
        if (!sel && p.hoverId !== b.regionId) return null;
        const r = screenRect(view, b.box.x0, b.box.x1, b.box.z0, b.box.z1);
        return <Rect key={b.regionId} {...r} stroke={sel ? SELECT : HOVER} strokeWidth={sel ? 2.5 : 2} listening={false} />;
      })}
    </>
  );
});

/** Resize grips and '+' discs of the selected brick. */
export const BrickHandles = memo(function BrickHandles(p: { model: FacadeModel; view: View; regionId: Id }) {
  const { model, view, regionId } = p;
  const b = model.blocks.find((x) => x.regionId === regionId);
  const region = model.facade.regions.find((x) => x.id === regionId);
  if (!b || region?.source !== 'block') return null;
  const r = screenRect(view, b.box.x0, b.box.x1, b.box.z0, b.box.z1);
  const cx = r.x + r.width / 2;
  const cy = r.y + r.height / 2;

  const grips: Array<[Edge, number, number]> = [
    ['left', r.x, cy],
    ['right', r.x + r.width, cy],
    ['top', cx, r.y],
  ];
  // Only a free-floating brick has a bottom edge that may leave its floor, datum or support.
  if (getBlockDef(b.type)?.anchor === 'free') grips.push(['bottom', cx, r.y + r.height]);

  // the same question `addNeighbour` asks: is there room for a copy of this brick on that side?
  const of = blockRect(region, model.facade.height);
  const discs: Array<[Side, number, number]> = [
    ['left', r.x - PLUS_OFFSET, cy],
    ['right', r.x + r.width + PLUS_OFFSET, cy],
    ['up', cx, r.y - PLUS_OFFSET],
  ];
  const boxes = getObstacles(model);
  const free = discs.filter(([side]) => {
    const standoff = slotStandoff(slotRect(of, side, of), region.extrude.standoff, boxes);
    return neighbourSlot(of, side, of, { y0: -(standoff + region.extrude.thickness), y1: -standoff }, boxes, model.facade);
  });

  return (
    <>
      {grips.map(([edge, x, y]) => {
        const across = edge === 'left' || edge === 'right';
        const w = across ? GRIP : 16;
        const h = across ? 16 : GRIP;
        return (
          <Rect
            key={edge}
            name={`grip|${regionId}|${edge}`}
            // a tab outside the edge: the body of a thin brick (a 40 mm shelf) stays free to grab
            x={edge === 'left' ? x - w : edge === 'right' ? x : x - w / 2}
            y={edge === 'top' ? y - h : edge === 'bottom' ? y : y - h / 2}
            width={w}
            height={h}
            cornerRadius={2}
            fill="#ffffff"
            stroke={SELECT}
            strokeWidth={1.5}
            hitStrokeWidth={4}
          />
        );
      })}
      {free.map(([side, x, y]) => (
        <Group key={side}>
          <Circle name={`plus|${regionId}|${side}`} x={x} y={y} radius={9} fill="#1d2024" stroke={GHOST_COLORS.ok} strokeWidth={1.5} />
          <Line points={[x - 4.5, y, x + 4.5, y]} stroke={GHOST_COLORS.ok} strokeWidth={1.5} listening={false} />
          <Line points={[x, y - 4.5, x, y + 4.5]} stroke={GHOST_COLORS.ok} strokeWidth={1.5} listening={false} />
        </Group>
      ))}
    </>
  );
});

/** HUD of the brick tool: what the next click adds, why it cannot, and the keys of the tool. */
export function BrickHud({ ghost }: { ghost: Ghost | null }) {
  const first = ghost?.rects[0];
  return (
    <div className="editor-hud" data-testid="bricks-hud">
      {ghost ? (
        <div>
          {ghost.label}
          {first && (
            <span className="muted">
              {' '}
              · X {formatMm(first.x)} · Z {formatMm(first.z)} mm · snap: {ghost.snapX} / {ghost.snapZ}
            </span>
          )}
          {ghost.reason && <span style={{ color: GHOST_COLORS.blocked }}> · {ghost.reason}</span>}
        </div>
      ) : (
        <div>Move over the wall to place a brick</div>
      )}
      <div className="muted">Click: place · click again: next · Shift+click: fill row · Alt: free · Esc: done</div>
    </div>
  );
}

/** Width (px) of a chip, from the advance of the monospace font; Konva text is not measured before it is drawn. */
const chipWidth = (s: string) => s.length * 6.7 + 6;

/** Text on a dark tag, readable over any material. */
function Chip(p: { x: number; y: number; text: string; color: string }) {
  return (
    <Label x={p.x} y={p.y}>
      <Tag fill="rgba(18, 20, 22, 0.85)" cornerRadius={3} />
      <Text text={p.text} fontSize={11} fontFamily={FONT} fill={p.color} padding={3} />
    </Label>
  );
}

/** Free run beside the ghost: a dimension line from `from` to `to` (screen x) with its length in mm. */
function Clearance(p: { from: number; to: number; y: number; mm: number; color: string }) {
  const tick = (x: number) => [x, p.y - 4, x, p.y + 4];
  const text = formatMm(p.mm);
  return (
    <Group opacity={0.9}>
      <Line points={[p.from, p.y, p.to, p.y]} stroke={p.color} strokeWidth={1} />
      <Line points={tick(p.from)} stroke={p.color} strokeWidth={1} />
      <Line points={tick(p.to)} stroke={p.color} strokeWidth={1} />
      <Chip x={(p.from + p.to - chipWidth(text)) / 2} y={p.y - 22} text={text} color={p.color} />
    </Group>
  );
}

/**
 * Preview of the brick tool: the rect(s) a click would add, in the colour of their status,
 * with the size label, the reason when blocked, the snap guides and the free run on each side.
 * `at` is the pointer (screen px), where the texts go when the ghost has no drawable rect;
 * `width` is the canvas width the texts are kept inside.
 */
export function BrickGhost(p: {
  ghost: Ghost;
  view: View;
  facade: { width: number; height: number };
  at: { x: number; y: number } | null;
  width: number;
}) {
  const { ghost, view, facade } = p;
  const color = GHOST_COLORS[ghost.status];
  // A blocked ghost may carry a zero-sized rect, or one outside the façade.
  const rects = ghost.rects.filter((r) => [r.x, r.z, r.width, r.height].every(Number.isFinite) && r.width > 0 && r.height > 0);
  const wall = screenRect(view, 0, facade.width, 0, facade.height);

  let box: ReturnType<typeof screenRect> | null = null;
  if (rects.length > 0) {
    const x0 = Math.min(...rects.map((r) => r.x));
    const x1 = Math.max(...rects.map((r) => r.x + r.width));
    const z0 = Math.min(...rects.map((r) => r.z));
    const z1 = Math.max(...rects.map((r) => r.z + r.height));
    box = screenRect(view, x0, x1, z0, z1);
  }
  const text = box ? { x: box.x, y: box.y - 22 } : p.at && { x: p.at.x + 14, y: p.at.y - 26 };
  // Above a ghost that reaches the ceiling the label would cover the dimension chain: it goes inside instead.
  const inside = box !== null && box.y - 22 < wall.y - 4;
  const labelY = inside ? box!.y + 4 : text ? Math.max(text.y, ghost.reason ? 24 : 4) : 0;
  /** Left edge of a chip that stays inside the canvas; one inside the ghost also stays off the dimensions right of the wall. */
  const right = inside ? Math.min(p.width, wall.x + wall.width) : p.width;
  const chipX = (s: string) => Math.max(4, Math.min((text?.x ?? 0) + (inside ? 4 : 0), right - 4 - chipWidth(s)));
  const midY = box ? box.y + box.height / 2 : 0;

  return (
    <Group>
      {ghost.guides.map((g, i) => {
        const points =
          g.axis === 'x'
            ? [view.ox + g.at * view.scale, wall.y - 14, view.ox + g.at * view.scale, wall.y + wall.height + 14]
            : [wall.x - 14, view.oy - g.at * view.scale, wall.x + wall.width + 14, view.oy - g.at * view.scale];
        return <Line key={i} points={points} stroke={color} strokeWidth={1} dash={[5, 4]} opacity={0.75} />;
      })}
      {rects.map((r, i) => {
        const s = screenRect(view, r.x, r.x + r.width, r.z, r.z + r.height);
        return (
          <Group key={i}>
            <Rect {...s} fill={color} opacity={0.35} />
            <Rect {...s} stroke={color} strokeWidth={1.5} />
          </Group>
        );
      })}
      {box && ghost.clearance.left > 0 && (
        <Clearance from={box.x - ghost.clearance.left * view.scale} to={box.x} y={midY} mm={ghost.clearance.left} color={color} />
      )}
      {box && ghost.clearance.right > 0 && (
        <Clearance from={box.x + box.width} to={box.x + box.width + ghost.clearance.right * view.scale} y={midY} mm={ghost.clearance.right} color={color} />
      )}
      {text && <Chip x={chipX(ghost.label)} y={labelY} text={ghost.label} color={color} />}
      {text && ghost.reason && <Chip x={chipX(ghost.reason)} y={labelY + (inside ? 20 : -20)} text={ghost.reason} color={GHOST_COLORS.blocked} />}
    </Group>
  );
}
