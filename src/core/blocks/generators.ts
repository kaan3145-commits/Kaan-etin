import { round6 } from '../geometry/vec';
import type { Mm } from '../model/types';
import type { BlockDef, PartRole, PartSpec } from './types';

/** Carcass board thickness. */
export const BOARD = 18;
/** Back panel thickness. */
export const BACK = 8;
/** Door / drawer front thickness. */
export const FRONT = 18;
/** Air gap between the carcass and its fronts. */
export const AIR = 2;
/** Joint between neighbouring fronts; each front is inset by half of it. */
export const REVEAL = 3;
/** Shelves stop this far behind the carcass front edge. */
export const SHELF_SETBACK = 20;
/** The kick board sits this far behind the carcass front edge. */
export const KICK_RECESS = 50;

type Extent = Pick<PartSpec, 'x0' | 'x1' | 'z0' | 'z1' | 'd0' | 'd1'>;

/**
 * Derives the boards of a brick in block-local coordinates (x in [0,W], z in [0,H],
 * d in [0,D] with d = 0 at the back). Pure and deterministic. Emit order is fixed:
 * back, side-l, side-r, bottom, top, shelf-1..n, kick, door-1..n | drawer-1..n.
 */
export function generateParts(
  def: BlockDef,
  size: { width: Mm; height: Mm; depth: Mm },
  params: Record<string, number>,
): PartSpec[] {
  const { width: W, height: H, depth: D } = size;
  const parts: PartSpec[] = [];

  /** Parameter value clamped to its definition; missing or non-finite values use the default. */
  const param = (key: string): number => {
    if (!Object.hasOwn(def.params, key)) return 0;
    const p = def.params[key];
    const v = params[key];
    return typeof v === 'number' && Number.isFinite(v) ? Math.min(p.max, Math.max(p.min, v)) : p.def;
  };
  const count = (key: string): number => Math.max(0, Math.floor(param(key)));

  // Extents are clamped to the nominal box, so no part can leave it whatever the size.
  const emit = (key: string, role: PartRole, name: string, t: PartSpec['t'], show: boolean, e: Extent, front = false): void => {
    const part: PartSpec = {
      key,
      role,
      name,
      x0: round6(Math.max(0, e.x0)),
      x1: round6(Math.min(W, e.x1)),
      z0: round6(Math.max(0, e.z0)),
      z1: round6(Math.min(H, e.z1)),
      d0: round6(Math.max(0, e.d0)),
      d1: round6(Math.min(D, e.d1)),
      front,
      show,
      t,
    };
    if (part.x1 > part.x0 && part.z1 > part.z0 && part.d1 > part.d0) parts.push(part);
  };

  if (def.generator === 'board') {
    const j = param('joint');
    emit('board', 'board', def.name, def.boardAxis, true, { x0: j / 2, x1: W - j / 2, z0: 0, z1: H, d0: 0, d1: D });
    return parts;
  }

  const t = BOARD;
  const hasFronts = def.fronts !== 'none';
  // With fronts only the fronts and the kick are visible in the elevation; an open unit shows its carcass.
  const body = !hasFronts;
  const P = param('plinth');
  const Dc = hasFronts ? D - FRONT - AIR : D;
  const inner = { x0: t, x1: W - t };

  emit('back', 'back', 'Back', 'd', false, { ...inner, z0: P + t, z1: H - t, d0: 0, d1: BACK });
  emit('side-l', 'side', 'Side', 'x', body, { x0: 0, x1: t, z0: P, z1: H, d0: 0, d1: Dc });
  emit('side-r', 'side', 'Side', 'x', body, { x0: W - t, x1: W, z0: P, z1: H, d0: 0, d1: Dc });
  emit('bottom', 'bottom', 'Bottom', 'z', body, { ...inner, z0: P, z1: P + t, d0: 0, d1: Dc });
  emit('top', 'top', 'Top', 'z', body, { ...inner, z0: H - t, z1: H, d0: 0, d1: Dc });

  const C = H - P - 2 * t;
  // Never more shelves than fit with a clear gap between them.
  const shelves = Math.min(count('shelves'), Math.max(0, Math.ceil(C / t) - 1));
  const gap = (C - shelves * t) / (shelves + 1);
  for (let i = 1; i <= shelves; i++) {
    const z = P + t + i * gap + (i - 1) * t;
    emit(`shelf-${i}`, 'shelf', 'Shelf', 'z', body, { ...inner, z0: z, z1: z + t, d0: BACK, d1: Dc - SHELF_SETBACK });
  }

  if (P > 0) {
    emit('kick', 'kick', 'Kick', 'd', true, { x0: 0, x1: W, z0: 0, z1: P, d0: Dc - KICK_RECESS - t, d1: Dc - KICK_RECESS });
  }

  const R = REVEAL;
  if (def.fronts === 'doors') {
    const n = count('doors') || (W <= 600 ? 1 : 2);
    const wd = (W - n * R) / n;
    for (let k = 1; k <= n; k++) {
      const x = R / 2 + (k - 1) * (wd + R);
      emit(`door-${k}`, 'door', 'Door', 'd', true, { x0: x, x1: x + wd, z0: P + R / 2, z1: H - R / 2, d0: D - FRONT, d1: D }, true);
    }
  } else if (def.fronts === 'drawers') {
    const n = Math.max(1, count('drawers'));
    const hf = (H - P - n * R) / n;
    for (let k = 1; k <= n; k++) {
      const z = P + R / 2 + (k - 1) * (hf + R);
      emit(`drawer-${k}`, 'drawer', 'Drawer front', 'd', true, { x0: R / 2, x1: W - R / 2, z0: z, z1: z + hf, d0: D - FRONT, d1: D }, true);
    }
  }

  return parts;
}
