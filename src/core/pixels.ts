import type { Rect } from './geom';
import { TILE, type TileImage } from './tiles';

/**
 * Put `next` (flat, same channels as img, covering r) into img, weighted by the selection.
 * The standard way for fills, filters and adjustments to respect a selection and "lock transparency".
 */
export function writeThrough(img: TileImage, r: Rect, next: ArrayLike<number>, selection: TileImage | null, lockAlpha = false, opacity = 1): TileImage {
  if (!selection && !lockAlpha && opacity >= 1) return img.write(r, next);
  const { ch } = img, sel = selection?.read(r);
  return img.edit(r, (t, tr, p) => {
    for (let y = p.y; y < p.y + p.h; y++) for (let x = p.x; x < p.x + p.w; x++) {
      const j = (y - r.y) * r.w + (x - r.x), k = (sel ? sel[j] / 255 : 1) * opacity;
      if (k <= 0) continue;
      const d = ((y - tr.y) * TILE + (x - tr.x)) * ch, s = j * ch;
      if (ch === 1) { t[d] += (next[s] - t[d]) * k; continue; }
      const a0 = t[d + 3], a1 = lockAlpha ? a0 : next[s + 3];
      if (k >= 1) { t[d] = next[s]; t[d + 1] = next[s + 1]; t[d + 2] = next[s + 2]; t[d + 3] = a1; continue; }
      // Interpolate premultiplied so soft selection edges don't pick up hidden colour.
      const wa = a0 * (1 - k), wb = a1 * k, a = wa + wb;
      if (a > 0) for (let c = 0; c < 3; c++) t[d + c] = (t[d + c] * wa + next[s + c] * wb) / a;
      t[d + 3] = a;
    }
  });
}
