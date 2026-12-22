import { expect, test } from 'vitest';
import { compositeDoc } from '../src/core/composite';
import { apply, invert } from '../src/core/geom';
import { newDoc, setImage } from '../src/core/model';
import { ellipseMask } from '../src/core/selection';
import { TileImage } from '../src/core/tiles';
import { planFill, toWorking } from '../src/features/fill/crop';
import { unscaled, withFill, working } from '../src/features/fill/pixels';

const limits = { maxPixels: 1_100_000, multiple: 32 };

/** Rule: what is sent covers the selection, stays on the canvas, is a size the model takes, and maps back exactly. */
test.each([
  ['ordinary', 4500, 2500, [1200, 700, 800, 600]], ['whole canvas', 4500, 2500, [0, 0, 4500, 2500]], ['one pixel in a corner', 4500, 2500, [4499, 2499, 1, 1]],
  ['small canvas', 90, 61, [3, 5, 40, 50]], ['a thin strip', 3000, 2000, [0, 1990, 3000, 7]], ['banner', 6000, 40, [100, 0, 5000, 40]], ['one pixel canvas', 1, 1, [0, 0, 1, 1]], ['odd sizes', 1999, 1501, [777, 333, 501, 99]],
] as const)('crop: %s', (_, width, height, [x, y, w, h]) => {
  const p = planFill({ width, height }, { x, y, w, h }, limits), r = p.rect;
  expect([r.x, r.y, r.w, r.h].every(Number.isInteger)).toBe(true);
  expect(r.x >= 0 && r.y >= 0 && r.x + r.w <= width && r.y + r.h <= height).toBe(true);
  expect(r.x <= x && r.y <= y && r.x + r.w >= x + w && r.y + r.h >= y + h).toBe(true);
  expect(r.w).toBeGreaterThanOrEqual(Math.min(512, width));
  expect(r.h).toBeGreaterThanOrEqual(Math.min(512, height));
  expect([p.width % 32, p.height % 32]).toEqual([0, 0]);
  expect(p.width * p.height).toBeLessThanOrEqual(limits.maxPixels);
  const m = toWorking(p), back = invert(m)!, end = apply(m, r.x + r.w, r.y + r.h), home = apply(back, p.width, p.height);
  expect(apply(m, r.x, r.y).x).toBeCloseTo(0, 6); expect(end.x).toBeCloseTo(p.width, 6); expect(end.y).toBeCloseTo(p.height, 6);
  expect(home.x).toBeCloseTo(r.x + r.w, 6); expect(home.y).toBeCloseTo(r.y + r.h, 6);
});

/** Rule: adding a fill never changes a pixel that wasn't selected, by even one step. */
test('pixels outside the selection are identical after adding a result', () => {
  const size = { width: 700, height: 600 }, all = { x: 0, y: 0, w: 700, h: 600 }, px = new Uint8ClampedArray(700 * 600 * 4);
  for (let i = 0; i < px.length; i++) px[i] = (i * 2654435761) >>> 24;
  const blank = newDoc(size.width, size.height, null), sel = ellipseMask({ x: 200.5, y: 150, w: 260, h: 180 }, 700, 600)!, doc = { ...setImage(blank, blank.layers[0].id, TileImage.from(4, all, px)), selection: sel };
  const plan = planFill(size, sel.bounds()!, limits), { rect } = plan, { picture } = working(doc, plan, sel.read(rect));
  // The worst a model can do: everything changed.
  const result = TileImage.from(4, { x: 0, y: 0, w: plan.width, h: plan.height }, picture.map((v, i) => (i % 4 === 3 ? 255 : 255 - v)));
  const image = unscaled(result, plan.width, plan.height, rect);
  expect(image.bounds()).toEqual(rect);
  const before = compositeDoc(doc), after = compositeDoc(withFill(doc, 'x', image, TileImage.from(1, rect, sel.read(rect)))), s = sel.read(all);
  let outside = 0, inside = 0;
  for (let i = 0; i < before.length; i++) if (before[i] !== after[i]) { if (s[i >> 2]) inside++; else outside++; }
  expect(outside).toBe(0);
  expect(inside).toBeGreaterThan(10_000);
});
