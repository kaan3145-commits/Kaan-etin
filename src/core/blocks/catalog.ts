import type { BlockDef, ParamDef, Range } from './types';

const range = (min: number, max: number, def: number): Range => ({ min, max, def });

const PLINTH = (def: number): ParamDef => ({ label: 'Plinth height', def, min: 0, max: 200 });
const SHELVES = (def: number): ParamDef => ({ label: 'Shelves', def, min: 0, max: 8 });
/** 0 = automatic: one door up to 600 mm wide, two above. */
const DOORS: ParamDef = { label: 'Doors (0 = auto)', def: 0, min: 0, max: 2 };
const DRAWERS: ParamDef = { label: 'Drawers', def: 3, min: 1, max: 5 };
const JOINT: ParamDef = { label: 'Joint', def: 3, min: 0, max: 10 };

const CABINET_WIDTHS = [300, 400, 450, 500, 600, 800, 900, 1000, 1200];
const PANEL_WIDTHS = [300, 450, 600, 900, 1200];
const BOARD_WIDTHS = [600, 900, 1200, 1800];

/** Fields shared by the floor-standing and wall-hung cabinets. */
const CABINET = {
  generator: 'carcass',
  boardAxis: 'd',
  semantic: 'cabinet',
  skin: false,
  toCeiling: false,
  width: range(300, 1200, 600),
  fill: 'repeat',
  material: 'mat_white_lacquer',
  frontMaterial: 'mat_oak',
} as const;

/** The brick palette, in hotkey order (1..8). */
export const BLOCK_CATALOG: readonly BlockDef[] = [
  {
    ...CABINET,
    type: 'lowerCabinet',
    name: 'Lower cabinet',
    nameTr: 'Alt dolap',
    hotkey: 1,
    fronts: 'doors',
    anchor: 'floor',
    defaultZ: 0,
    height: range(500, 1000, 820),
    depth: range(300, 650, 580),
    widths: [...CABINET_WIDTHS],
    params: { plinth: PLINTH(100), shelves: SHELVES(1), doors: DOORS },
  },
  {
    ...CABINET,
    type: 'upperCabinet',
    name: 'Upper cabinet',
    nameTr: 'Ust dolap',
    hotkey: 2,
    fronts: 'doors',
    anchor: 'datum',
    defaultZ: 1460,
    height: range(300, 1000, 720),
    depth: range(250, 600, 340),
    widths: [...CABINET_WIDTHS],
    params: { plinth: PLINTH(0), shelves: SHELVES(2), doors: DOORS },
  },
  {
    ...CABINET,
    type: 'tallCabinet',
    name: 'Tall cabinet',
    nameTr: 'Boy dolap',
    hotkey: 3,
    fronts: 'doors',
    anchor: 'floor',
    defaultZ: 0,
    height: range(1800, 2700, 2180),
    depth: range(300, 650, 580),
    widths: [...CABINET_WIDTHS],
    params: { plinth: PLINTH(100), shelves: SHELVES(4), doors: DOORS },
  },
  {
    ...CABINET,
    type: 'drawerUnit',
    name: 'Drawer unit',
    nameTr: 'Cekmeceli modul',
    hotkey: 4,
    fronts: 'drawers',
    anchor: 'floor',
    defaultZ: 0,
    height: range(500, 1000, 820),
    depth: range(300, 650, 580),
    widths: [...CABINET_WIDTHS],
    params: { plinth: PLINTH(100), drawers: DRAWERS },
  },
  {
    type: 'panel',
    name: 'Wall panel',
    nameTr: 'Duvar paneli',
    hotkey: 5,
    generator: 'board',
    fronts: 'none',
    boardAxis: 'd',
    semantic: 'panel',
    skin: true,
    anchor: 'floor',
    defaultZ: 0,
    width: range(100, 1200, 600),
    // The default height is null (toCeiling); `def` only serves as a numeric fallback.
    height: range(100, 2800, 2800),
    toCeiling: true,
    depth: range(8, 40, 18),
    widths: [...PANEL_WIDTHS],
    fill: 'equal',
    material: 'mat_oak',
    frontMaterial: null,
    params: { joint: JOINT },
  },
  {
    type: 'shelf',
    name: 'Wall shelf',
    nameTr: 'Duvar rafi',
    hotkey: 6,
    generator: 'board',
    fronts: 'none',
    boardAxis: 'z',
    semantic: 'shelf',
    skin: false,
    anchor: 'free',
    defaultZ: 1400,
    width: range(300, 2400, 900),
    height: range(18, 60, 40),
    toCeiling: false,
    depth: range(150, 400, 250),
    widths: [...BOARD_WIDTHS],
    fill: 'repeat',
    material: 'mat_oak',
    frontMaterial: null,
    params: {},
  },
  {
    type: 'openUnit',
    name: 'Open unit',
    nameTr: 'Nis / acik raf',
    hotkey: 7,
    generator: 'carcass',
    fronts: 'none',
    boardAxis: 'd',
    semantic: 'niche',
    skin: false,
    anchor: 'free',
    defaultZ: 0,
    width: range(300, 1200, 800),
    height: range(300, 2700, 800),
    toCeiling: false,
    depth: range(150, 600, 300),
    widths: [...CABINET_WIDTHS],
    fill: 'repeat',
    material: 'mat_oak',
    frontMaterial: null,
    params: { plinth: PLINTH(0), shelves: SHELVES(1) },
  },
  {
    type: 'countertop',
    name: 'Countertop',
    nameTr: 'Tezgah',
    hotkey: 8,
    generator: 'board',
    fronts: 'none',
    boardAxis: 'z',
    semantic: 'countertop',
    skin: false,
    anchor: 'support',
    defaultZ: 820,
    width: range(300, 4100, 600),
    height: range(20, 60, 40),
    toCeiling: false,
    depth: range(300, 900, 600),
    widths: [...BOARD_WIDTHS],
    fill: 'span',
    material: 'mat_travertine',
    frontMaterial: null,
    params: {},
  },
];

// The catalog is shared by every document and view; freezing turns an accidental edit into an error.
function deepFreeze(value: unknown): void {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) return;
  Object.freeze(value);
  for (const v of Object.values(value)) deepFreeze(v);
}
deepFreeze(BLOCK_CATALOG);

const BY_TYPE = new Map(BLOCK_CATALOG.map((d) => [d.type, d]));

/** Catalog entry of a brick type; undefined for types this build does not know. */
export function getBlockDef(type: string): BlockDef | undefined {
  return BY_TYPE.get(type);
}

/** Fresh snapshot of a definition's parameter defaults. */
export function defaultParams(def: BlockDef): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, p] of Object.entries(def.params)) out[key] = p.def;
  return out;
}
