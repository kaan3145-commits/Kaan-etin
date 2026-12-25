/**
 * Shared types of the brick system: catalog definitions, generated parts and the
 * axis-aligned boxes used for placement and collision. Millimetres everywhere.
 */
import type { Id, Mm, SemanticType } from '../model/types';

/** Façade-local rectangle: bottom-left corner plus size. */
export interface Rect {
  x: Mm;
  z: Mm;
  width: Mm;
  height: Mm;
}

/** Façade-local axis-aligned box; y is negative towards the viewer. */
export interface Box {
  id: string;
  kind: 'block' | 'solid';
  x0: Mm;
  x1: Mm;
  z0: Mm;
  z1: Mm;
  y0: Mm;
  y1: Mm;
  /** Other bricks may be mounted in front of it (wall skins). */
  seat: boolean;
}

export interface YRange {
  y0: Mm;
  y1: Mm;
}

export type Side = 'left' | 'right' | 'up';
export type Edge = 'left' | 'right' | 'top' | 'bottom';
export type Anchor = 'floor' | 'datum' | 'support' | 'free';
export type FillPolicy = 'repeat' | 'equal' | 'span';
export type PartRole = 'side' | 'bottom' | 'top' | 'back' | 'shelf' | 'kick' | 'door' | 'drawer' | 'board';

/** One board of a brick, block-local: x in [0,W], z in [0,H], d in [0,D]; d = 0 is the back plane. */
export interface PartSpec {
  key: string;
  role: PartRole;
  name: string;
  x0: Mm;
  x1: Mm;
  z0: Mm;
  z1: Mm;
  d0: Mm;
  d1: Mm;
  /** Uses block.frontMaterial. */
  front: boolean;
  /** Drawn in the elevation and the 2D editor. */
  show: boolean;
  /** Thickness axis (cut list). */
  t: 'x' | 'z' | 'd';
}

export interface Range {
  min: Mm;
  max: Mm;
  def: Mm;
}

export interface ParamDef {
  label: string;
  def: number;
  min: number;
  max: number;
}

export interface BlockDef {
  type: string;
  name: string;
  nameTr: string;
  hotkey: number;
  generator: 'carcass' | 'board';
  fronts: 'none' | 'doors' | 'drawers';
  boardAxis: 'd' | 'z';
  semantic: SemanticType;
  /** Wall skin: other bricks seat in front of it. */
  skin: boolean;
  anchor: Anchor;
  defaultZ: Mm;
  width: Range;
  height: Range;
  /** Default height is null (up to the ceiling). */
  toCeiling: boolean;
  depth: Range;
  /** Width presets. */
  widths: Mm[];
  fill: FillPolicy;
  material: Id;
  frontMaterial: Id | null;
  params: Record<string, ParamDef>;
}
