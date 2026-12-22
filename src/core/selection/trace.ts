import type { Rect } from '../geom';
import type { TileImage } from '../tiles';

/** Closed loops of corner points (x,y pairs) along pixel edges, selected side on the right. */
export interface Outline { loops: Int32Array[]; corners: number; length: number }

/**
 * Outline of the pixels in p (w x h, non-zero = inside) placed at (ox, oy), each pixel `scale` units wide.
 * The outer ring of p must be empty. Returns null once there are more than `limit` corners.
 */
export function traceLoops(p: Uint8Array | Uint8ClampedArray, w: number, h: number, ox = 0, oy = 0, scale = 1, limit = Infinity): Outline | null {
  const seen = new Uint8Array(w * h), loops: Int32Array[] = [];
  let total = 0, length = 0;
  const step = [1, w, -1, -w];
  for (let y = 1; y < h; y++) for (let i = y * w + 1, e = i + w - 1; i < e; i++) {
    if (!p[i] || p[i - w] || seen[i]) continue;
    // Corner index i means the top-left corner of pixel i. dir: 0 right, 1 down, 2 left, 3 up.
    const pts: number[] = []; let c = i, dir = 0;
    do {
      // Every turn is a corner; follow the straight run to the next one.
      pts.push(ox + (c % w) * scale, oy + Math.floor(c / w) * scale);
      for (;;) {
        if (dir === 0) seen[c] = 1;
        c += step[dir]; length++;
        // The two pixels ahead of this corner, on the right and left of the direction of travel.
        const right = dir === 0 ? c : dir === 1 ? c - 1 : dir === 2 ? c - w - 1 : c - w;
        const left = dir === 0 ? c - w : dir === 1 ? c : dir === 2 ? c - 1 : c - w - 1;
        if (!p[right]) { dir = (dir + 1) & 3; break; }
        if (p[left]) { dir = (dir + 3) & 3; break; }
      }
    } while (c !== i || dir !== 0);
    loops.push(Int32Array.from(pts));
    if ((total += pts.length / 2) > limit) return null;
  }
  return { loops, corners: total, length: length * scale };
}

/** Pixels at or above 50%, with an empty ring around them. */
export function insidePlane(sel: TileImage, b: Rect): { p: Uint8Array; r: Rect } {
  const r = { x: b.x - 1, y: b.y - 1, w: b.w + 2, h: b.h + 2 }, c = sel.read(r), p = new Uint8Array(c.length);
  for (let i = 0; i < c.length; i++) p[i] = c[i] >> 7;
  return { p, r };
}
/** The 50% contour of a selection in document pixels. */
export function traceOutline(sel: TileImage, limit = Infinity): Outline | null {
  const b = sel.bounds();
  if (!b) return { loops: [], corners: 0, length: 0 };
  const { p, r } = insidePlane(sel, b);
  return traceLoops(p, r.w, r.h, r.x, r.y, 1, limit);
}
