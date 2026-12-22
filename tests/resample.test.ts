import { expect, test } from 'vitest';
import { mul, rotation, scaling, type Mat3 } from '../src/core/geom';
import { transformImage } from '../src/core/resample';
import { TileImage } from '../src/core/tiles';

/** Big transforms are cut into pieces for worker threads; a piece that reads too little shows up as a faint seam nobody would look for. */
test('rule: a transform done in pieces equals the same transform in one go', () => {
  const r = { x: -133, y: -71, w: 700, h: 500 }, px = new Uint8ClampedArray(r.w * r.h * 4);
  for (let i = 0; i < r.w * r.h; i++) { const x = i % r.w, y = Math.floor(i / r.w); px.set([(x * 7) ^ y, x >> 2, y >> 1, ((x >> 6) + (y >> 6)) & 1 ? 255 : 90], i * 4); }
  const img = TileImage.from(4, r, px), tilted: Mat3 = [1, 0.1, 20, 0.05, 1, -30, 0.0002, 0.0003, 1];
  for (const m of [rotation(0.3, 20, 10), mul(rotation(0.7), scaling(0.15, 0.4)), mul(rotation(1), scaling(2, 1.4)), tilted]) for (const q of ['bilinear', 'bicubic'] as const) {
    const whole = transformImage(img, m, q), b = whole.bounds()!;
    for (let y = b.y; y < b.y + b.h; y += 256) for (let x = b.x; x < b.x + b.w; x += 256) {
      const clip = { x, y, w: Math.min(256, b.x + b.w - x), h: Math.min(256, b.y + b.h - y) }, want = whole.read(clip), got = transformImage(img, m, q, clip).read(clip);
      let worst = 0;
      for (let i = 0; i < want.length; i++) worst = Math.max(worst, Math.abs(want[i] - got[i]));
      expect(worst, `${m.map(v => v.toFixed(4))} ${q} at ${x},${y}`).toBeLessThanOrEqual(1);
    }
  }
});
