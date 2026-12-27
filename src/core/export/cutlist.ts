import { formatMm } from '../drawing/dimensions';
import { bounds2 } from '../geometry/vec';
import type { Id, Mm } from '../model/types';
import type { FacadeModel, Solid } from '../parametric/regenerate';

/** Boards of one size in one material. */
export interface CutRow {
  /** Part names sharing this size, joined in first-seen order (e.g. "Bottom, Top"). */
  name: string;
  qty: number;
  length: Mm;
  width: Mm;
  thickness: Mm;
  materialId: Id;
  materialName: string;
  solidIds: string[];
}

/**
 * Blank size of a solid. A brick part is measured along its own thickness axis; any other
 * solid is a sheet of its extrusion thickness, cut from the bounding rectangle of its profile.
 */
function boardSize(s: Solid): Pick<CutRow, 'length' | 'width' | 'thickness'> {
  const b = bounds2(s.profile);
  const extent = { x: b.max.x - b.min.x, z: b.max.y - b.min.y, d: s.thickness };
  const axis = s.part?.t ?? 'd';
  const [p, q] = (['x', 'z', 'd'] as const).filter((a) => a !== axis).map((a) => extent[a]);
  // Extents are differences of rounded coordinates, so their last digits are noise.
  const mm3 = (v: number): Mm => Math.round(v * 1000) / 1000;
  return { length: mm3(Math.max(p, q)), width: mm3(Math.min(p, q)), thickness: mm3(extent[axis]) };
}

// plain code-unit order: the same on every machine, unlike localeCompare
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Cut list of every derived solid: one row per material and board size. Placeholder boxes of
 * unknown brick types are skipped, since they are not parts. Rows are sorted by material name,
 * then thickness, length and width, largest first.
 */
export function deriveCutList(models: FacadeModel[]): CutRow[] {
  const rows = new Map<string, Omit<CutRow, 'name'> & { names: string[] }>();
  for (const m of models) {
    const regionNames = new Map(m.facade.regions.map((r) => [r.id, r.name]));
    const placeholders = new Set(m.blocks.filter((b) => !b.known).flatMap((b) => b.solidIds));
    for (const s of m.solids) {
      if (placeholders.has(s.id)) continue;
      const size = boardSize(s);
      const name = s.part?.name ?? regionNames.get(s.regionId) ?? s.semantic;
      const key = JSON.stringify([s.material.id, ...[size.thickness, size.length, size.width].map(formatMm)]);
      const row = rows.get(key);
      if (!row) {
        rows.set(key, { names: [name], qty: 1, ...size, materialId: s.material.id, materialName: s.material.name, solidIds: [s.id] });
        continue;
      }
      row.qty += 1;
      row.solidIds.push(s.id);
      if (!row.names.includes(name)) row.names.push(name);
    }
  }
  return [...rows.values()]
    .map(({ names, ...row }): CutRow => ({ name: names.join(', '), ...row }))
    .sort((a, b) => byText(a.materialName, b.materialName) || b.thickness - a.thickness || b.length - a.length || b.width - a.width);
}

const CSV_HEADER = 'Part;Qty;L (mm);W (mm);T (mm);Material';

/** Free text as one CSV field: quoted when it holds a separator, and never read as a formula. */
function csvText(text: string): string {
  // names come from project files; a leading = + - @ would run as a formula in a spreadsheet
  const v = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[;"\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** Semicolon-separated cut list, one line per row, `\n` line ends. */
export function cutListToCsv(rows: CutRow[]): string {
  const lines = rows.map((r) =>
    [csvText(r.name), r.qty, formatMm(r.length), formatMm(r.width), formatMm(r.thickness), csvText(r.materialName)].join(';'),
  );
  return [CSV_HEADER, ...lines].join('\n') + '\n';
}
