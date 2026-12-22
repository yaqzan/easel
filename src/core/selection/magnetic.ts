import { clamp, inflate, intersect, isEmpty, outset, rectOfPoints, type Point } from '../geom';
import { readSource, type TileSource } from './flood';

export interface EdgeOptions { /** Search radius around the pointer, document px. */ width: number; /** 0..1: weaker edges are ignored. */ contrast: number; /** Document px per grid cell; use about one screen pixel. */ step: number }

/**
 * The cheapest path from a to b where strong edges are cheap to follow (Magnetic Lasso). The end snaps
 * to the strongest edge within `width`. Searches a small window, so it runs on every pointer move.
 */
export function edgePath(src: TileSource, width: number, height: number, a: Point, b: Point, o: EdgeOptions): Point[] {
  const span = rectOfPoints([a, b]), k = Math.max(1, Math.round(o.step), Math.ceil((Math.max(span.w, span.h) + 2 * o.width) / 360));
  const r = intersect(outset(inflate(span, Math.max(o.width, 6 * k) + 2 * k)), { x: 0, y: 0, w: width, h: height });
  if (isEmpty(r)) return [a, b];
  const w = Math.ceil(r.w / k), h = Math.ceil(r.h / k), n = w * h, px = readSource(src, r, width, height), c = [0, 1, 2].map(() => new Float32Array(n));
  if (w < 3 || h < 3) return [a, b];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let m = 0; const i = y * w + x, s = [0, 0, 0];
    for (let v = y * k; v < Math.min(r.h, y * k + k); v++) for (let u = x * k; u < Math.min(r.w, x * k + k); u++, m++) { const j = (v * r.w + u) * 4, al = px[j + 3] / 255; for (let q = 0; q < 3; q++) s[q] += 255 + (px[j + q] - 255) * al; }
    for (let q = 0; q < 3; q++) c[q][i] = s[q] / m;
  }
  const g = new Float32Array(n); let top = 24;
  for (let y = 1; y < h - 1; y++) for (let i = y * w + 1; i < y * w + w - 1; i++) {
    let best = 0;
    for (const p of c) {
      const gx = p[i - w + 1] + 2 * p[i + 1] + p[i + w + 1] - p[i - w - 1] - 2 * p[i - 1] - p[i + w - 1], gy = p[i + w - 1] + 2 * p[i + w] + p[i + w + 1] - p[i - w - 1] - 2 * p[i - w] - p[i - w + 1];
      best = Math.max(best, Math.hypot(gx, gy) / 4);
    }
    g[i] = best; if (best > top) top = best;
  }
  const cell = (p: Point) => ({ x: clamp(Math.floor((p.x - r.x) / k), 0, w - 1), y: clamp(Math.floor((p.y - r.y) / k), 0, h - 1) });
  const from = cell(a), to = cell(b), R = Math.max(1, Math.round(o.width / k)); let goal = to.y * w + to.x, score = 0;
  for (let y = Math.max(0, to.y - R); y <= Math.min(h - 1, to.y + R); y++) for (let x = Math.max(0, to.x - R); x <= Math.min(w - 1, to.x + R); x++) {
    const d = Math.hypot(x - to.x, y - to.y) / R, v = g[y * w + x] / top;
    if (d <= 1 && v >= o.contrast && v * (1 - d * 0.6) > score) { score = v * (1 - d * 0.6); goal = y * w + x; }
  }
  // Dijkstra with integer costs in circular buckets.
  const cost = new Uint8Array(n), dist = new Int32Array(n).fill(0x7fffffff), prev = new Int32Array(n).fill(-1), SPAN = 128, buckets: number[][] = Array.from({ length: SPAN }, () => []);
  for (let i = 0; i < n; i++) { const v = g[i] / top; cost[i] = 2 + 48 * (1 - (v < o.contrast ? 0 : v)) ** 2; }
  const start = from.y * w + from.x; dist[start] = 0; buckets[0].push(start);
  for (let d = 0, open = 1; open; d++) {
    const q = buckets[d % SPAN];
    while (q.length) {
      const i = q.pop()!; open--;
      if (dist[i] !== d) continue;
      if (i === goal) { open = 0; break; }
      const x = i % w, y = (i - x) / w;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if ((!dx && !dy) || x + dx < 0 || y + dy < 0 || x + dx >= w || y + dy >= h) continue;
        const j = i + dy * w + dx, t = d + Math.max(1, Math.round(cost[j] * (dx && dy ? 1.414 : 1)));
        if (t < dist[j]) { dist[j] = t; prev[j] = i; buckets[t % SPAN].push(j); open++; }
      }
    }
  }
  const path: Point[] = [];
  for (let i = goal; i !== start && i >= 0; i = prev[i]) path.push({ x: r.x + (i % w + 0.5) * k, y: r.y + (Math.floor(i / w) + 0.5) * k });
  path.push(a);
  return path.reverse();
}
