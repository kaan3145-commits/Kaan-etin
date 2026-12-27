import { describe, expect, it } from 'vitest';
import { createFurnishedWallExample } from '../examples/furnishedWall';
import { createWallPanelingExample } from '../examples/wallPaneling';
import { regenerate } from '../parametric/regenerate';
import { explodeDimension, explodeDimensions, hChain, hDim, vChain } from './dimensions';
import { buildDrawings } from './projection';
import type { Dimension, Primitive } from './types';

type Text = Extract<Primitive, { type: 'text' }>;
const texts = (p: Primitive[]): Text[] => p.filter((q): q is Text => q.type === 'text');

/** Pairs of same-direction texts whose boxes overlap, with an independent width estimate. */
function overlaps(prims: Primitive[]): string[] {
  const boxes = texts(prims).map((t) => {
    const half = (t.text.length * 0.7 * t.height) / 2;
    const [u, v] = t.rotation === 90 ? [t.at.y, -t.at.x] : [t.at.x, t.at.y];
    return { t, u0: u - half, u1: u + half, v0: v, v1: v + t.height };
  });
  return boxes.flatMap((a, i) =>
    boxes
      .slice(i + 1)
      .filter((b) => a.t.rotation === b.t.rotation && a.u0 < b.u1 && b.u0 < a.u1 && a.v0 < b.v1 && b.v0 < a.v1)
      .map((b) => `${a.t.text}|${b.t.text}`),
  );
}

const narrow = (at: number): Dimension[] => [
  ...hChain([0, 450, 600, 900, 1200, 1240, 1280, 1320, 4200], 2800, at),
  ...vChain([0, 820, 860, 1400, 1440, 1540, 2800], 4200, 4360),
];

describe('explodeDimensions', () => {
  it('keeps the usual text place when every value fits its segment', () => {
    const dims = [...hChain([0, 600, 1200, 1800], 0, -160), hDim({ x: 0, y: 0 }, { x: 1800, y: 0 }, -320)];
    expect(explodeDimensions(dims, 20)).toEqual(dims.flatMap((d) => explodeDimension(d, 20)));
  });

  it.each([20, 4 / 0.2, 4 / 0.09, 4 / 0.05])('overlaps no texts and drops none at scale %d', (scale) => {
    const docs = [createWallPanelingExample(), createFurnishedWallExample()];
    const sets = [
      narrow(3040),
      narrow(-160),
      ...docs.flatMap((doc) => {
        const [model] = regenerate(doc);
        return buildDrawings(model).map((d) => d.dimensions);
      }),
    ];
    for (const dims of sets) {
      const out = explodeDimensions(dims, scale);
      expect(overlaps(out)).toEqual([]);
      expect(texts(out).map((t) => t.text)).toEqual(texts(dims.flatMap((d) => explodeDimension(d, scale))).map((t) => t.text));
    }
  });

  it('moves a narrow text away from the geometry, clear of its tick marks', () => {
    const dims = hChain([0, 600, 640, 1240], 2800, 3040);
    const [, small] = texts(explodeDimensions(dims, 20));
    expect(small).toMatchObject({ text: '40', at: { x: 620, y: 3040 + 4 * 20 } });
    const below = texts(explodeDimensions(hChain([0, 600, 640, 1240], 0, -160), 20))[1];
    expect(below.at.y + below.height).toBeLessThan(-160 - 1.5 * 20);
  });
});
