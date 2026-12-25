/**
 * Writes the sample projects and their derived drawings to examples/.
 *   npm run example
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import {
  buildDrawings,
  createFurnishedWallExample,
  createWallPanelingExample,
  cutListToCsv,
  deriveCutList,
  firstFacade,
  layoutSheet,
  regenerateFacade,
  serializeDocument,
  sheetToDxf,
  sheetToSvg,
  type FacadeModel,
  type KadDocument,
} from '../src/core';

const STAMP = '2026-01-01T00:00:00.000Z';

/**
 * createId() is random, so every rebuild would change each id in the project file.
 * The committed examples number the generated ids in document order instead (reg_01, reg_02, ...).
 */
function withStableIds(doc: KadDocument): KadDocument {
  let text = JSON.stringify(doc);
  const counts: Record<string, number> = {};
  // whole JSON strings shaped like a createId() result: prefix, 10 random hex digits, counter
  for (const [quoted, prefix] of new Map([...text.matchAll(/"([a-z]+)_[0-9a-f]{11,}"/g)].map((m) => [m[0], m[1]]))) {
    counts[prefix] = (counts[prefix] ?? 0) + 1;
    text = text.replaceAll(quoted, `"${prefix}_${String(counts[prefix]).padStart(2, '0')}"`);
  }
  return JSON.parse(text) as KadDocument;
}

/** Writes examples/<name>.{kad.json,dxf,svg} and returns the model the drawings were derived from. */
function writeExample(name: string, source: KadDocument): FacadeModel {
  // fixed timestamps and ids keep the committed example reproducible
  const doc = withStableIds({ ...source, createdAt: STAMP, modifiedAt: STAMP });
  const model = regenerateFacade(doc, firstFacade(doc));
  const sheet = layoutSheet(buildDrawings(model));
  writeFileSync(`examples/${name}.kad.json`, serializeDocument(doc));
  writeFileSync(`examples/${name}.dxf`, sheetToDxf(sheet));
  writeFileSync(`examples/${name}.svg`, sheetToSvg(sheet));
  return model;
}

mkdirSync('examples', { recursive: true });

const paneling = writeExample('wall-paneling', createWallPanelingExample());
const layout = Object.values(paneling.layouts)[0];
console.log(`Panels: ${paneling.solids.length}, margins ${layout.marginStart} / ${layout.marginEnd} mm, run ${layout.runWidth} mm`);
console.log('Wrote examples/wall-paneling.{kad.json,dxf,svg}');

const furnished = writeExample('furnished-wall', createFurnishedWallExample());
const cutList = deriveCutList([furnished]);
writeFileSync('examples/furnished-wall.csv', cutListToCsv(cutList));
const boards = cutList.reduce((n, row) => n + row.qty, 0);
console.log(`Bricks: ${furnished.blocks.length}, parts ${furnished.solids.length}, cut list ${cutList.length} rows / ${boards} boards`);
console.log('Wrote examples/furnished-wall.{kad.json,dxf,svg,csv}');
