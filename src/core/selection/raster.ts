import { intersect, isEmpty, outset, rectOfPoints, type Point, type Rect } from '../geom';
import type { TileImage } from '../tiles';
import { fromPlane } from './plane';

/**
 * Fill a closed polygon with exact area coverage: each edge deposits its signed area in the pixels it
 * crosses, then a running sum along the row turns that into coverage. Overlapping loops stay filled.
 */
export function polygonMask(pts: readonly Point[], width: number, height: number, antialias = true): TileImage | null {
  if (pts.length < 3) return null;
  const r = intersect(outset(rectOfPoints(pts)), { x: 0, y: 0, w: width, h: height });
  if (isEmpty(r)) return null;
  const stride = r.w + 2, a = new Float32Array(stride * r.h);
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    clipEdge(a, stride, r.w, r.h, p.x - r.x, p.y - r.y, q.x - r.x, q.y - r.y);
  }
  const out = new Uint8ClampedArray(r.w * r.h);
  for (let y = 0; y < r.h; y++) {
    let s = 0;
    for (let x = 0, i = y * stride, o = y * r.w; x < r.w; x++) { s += a[i++]; const v = Math.abs(s); out[o++] = antialias ? v * 255 : v >= 0.5 ? 255 : 0; }
  }
  return fromPlane(out, r);
}

/** Cut an edge to the region. Parts left or right of it are slid onto the border, which keeps the fill right. */
function clipEdge(a: Float32Array, stride: number, w: number, h: number, x0: number, y0: number, x1: number, y1: number): void {
  if (y0 === y1) return;
  const dir = y0 < y1 ? 1 : -1;
  if (dir < 0) { [x0, x1] = [x1, x0]; [y0, y1] = [y1, y0]; }
  if (y1 <= 0 || y0 >= h) return;
  const k = (x1 - x0) / (y1 - y0);
  if (y0 < 0) { x0 -= k * y0; y0 = 0; }
  if (y1 > h) { x1 -= k * (y1 - h); y1 = h; }
  const cuts = [y0];
  if (k) for (const b of [0, w]) { const y = y0 + (b - x0) / k; if (y > y0 && y < y1) cuts.push(y); }
  cuts.sort((m, n) => m - n).push(y1);
  const at = (y: number) => Math.min(w, Math.max(0, x0 + (y - y0) * k));
  for (let i = 0; i + 1 < cuts.length; i++) deposit(a, stride, at(cuts[i]), cuts[i], at(cuts[i + 1]), cuts[i + 1], dir);
}

function deposit(a: Float32Array, stride: number, x0: number, y0: number, x1: number, y1: number, dir: number): void {
  if (y1 <= y0) return;
  const k = (x1 - x0) / (y1 - y0);
  for (let y = Math.floor(y0), x = x0; y < y1; y++) {
    const dy = Math.min(y + 1, y1) - Math.max(y, y0), next = x + k * dy, d = dy * dir, o = y * stride;
    const l = Math.max(0, Math.min(x, next)), r = Math.min(stride - 2, Math.max(x, next)), first = Math.floor(l), last = Math.ceil(r);
    if (last <= first + 1) { const m = (l + r) / 2 - first; a[o + first] += d - d * m; a[o + first + 1] += d * m; }
    else {
      // The edge crosses several pixels in this row: each gets the area to the right of the edge.
      const s = 1 / (r - l); let done = 0;
      for (let px = first; px < last; px++) {
        const from = Math.max(l, px), to = Math.min(r, px + 1), mid = (from + to) / 2 - px, part = (to - from) * s * d;
        const here = done + part * (1 - mid);
        a[o + px] += here; done = part * mid;
      }
      a[o + last] += done;
    }
    x = next;
  }
}

export function ellipseMask(r: Rect, width: number, height: number, antialias = true): TileImage | null {
  if (isEmpty(r)) return null;
  const rx = r.w / 2, ry = r.h / 2, n = Math.max(16, Math.ceil(Math.PI / Math.acos(1 - 0.01 / Math.max(1, rx, ry)))), pts: Point[] = [];
  for (let i = 0; i < n; i++) { const t = 2 * Math.PI * i / n; pts.push({ x: r.x + rx + rx * Math.cos(t), y: r.y + ry + ry * Math.sin(t) }); }
  return polygonMask(pts, width, height, antialias);
}
