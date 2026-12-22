import type { Point } from '../../core/geom';
import type { ViewXform } from '../../app/tools';

/** Overlay drawing shared by the move, transform, crop and rotate tools. All in CSS px. */
type G = CanvasRenderingContext2D;
export const MAGENTA = '#ff4fd8', BLUE = '#4a9bff';
const crisp = (v: number) => Math.round(v) + 0.5;

export function segment(g: G, a: Point, b: Point, color: string, width = 1): void {
  g.strokeStyle = color; g.lineWidth = width; g.beginPath(); g.moveTo(crisp(a.x), crisp(a.y)); g.lineTo(crisp(b.x), crisp(b.y)); g.stroke();
}
export function polygon(g: G, pts: readonly Point[], color: string, width = 1): void {
  g.strokeStyle = color; g.lineWidth = width; g.beginPath();
  pts.forEach((p, i) => (i ? g.lineTo(crisp(p.x), crisp(p.y)) : g.moveTo(crisp(p.x), crisp(p.y)))); g.closePath(); g.stroke();
}
/** A box outline that reads on any picture. */
export function outline(g: G, pts: readonly Point[]): void { polygon(g, pts, '#0009', 3); polygon(g, pts, '#dfe8f5'); }
export function handle(g: G, p: Point): void {
  const x = Math.round(p.x) - 4, y = Math.round(p.y) - 4;
  g.fillStyle = '#fff'; g.fillRect(x, y, 8, 8); g.strokeStyle = '#222'; g.lineWidth = 1; g.strokeRect(x + 0.5, y + 0.5, 7, 7);
}
export function crosshair(g: G, p: Point): void {
  for (const [c, w] of [['#0009', 3], ['#fff', 1]] as const) {
    g.strokeStyle = c; g.lineWidth = w; g.beginPath(); g.arc(crisp(p.x), crisp(p.y), 4, 0, 7);
    g.moveTo(crisp(p.x) - 8, crisp(p.y)); g.lineTo(crisp(p.x) + 8, crisp(p.y)); g.moveTo(crisp(p.x), crisp(p.y) - 8); g.lineTo(crisp(p.x), crisp(p.y) + 8); g.stroke();
  }
}
/** Small readout; stays inside the stage. */
export function pill(g: G, v: ViewXform, x: number, y: number, lines: readonly string[], color = '#1b1b1be8'): void {
  g.font = '11px "Segoe UI",system-ui,sans-serif'; g.textBaseline = 'middle';
  const w = Math.max(...lines.map(l => g.measureText(l).width)) + 14, h = lines.length * 15 + 6;
  x = Math.min(Math.max(4, x), v.w - w - 4); y = Math.min(Math.max(4, y), v.h - h - 4);
  g.fillStyle = color; g.beginPath(); g.roundRect(x, y, w, h, 3); g.fill();
  g.fillStyle = '#fff'; lines.forEach((l, i) => g.fillText(l, x + 7, y + 11 + i * 15));
}
export const px = (n: number) => `${+n.toFixed(Number.isInteger(n) ? 0 : 1)} px`;
export const near = (a: Point, b: Point, d = 8) => Math.abs(a.x - b.x) <= d && Math.abs(a.y - b.y) <= d;
export function inside(p: Point, q: readonly Point[]): boolean {
  let c = false;
  for (let i = 0, j = q.length - 1; i < q.length; j = i++) if ((q[i].y > p.y) !== (q[j].y > p.y) && p.x < ((q[j].x - q[i].x) * (p.y - q[i].y)) / (q[j].y - q[i].y) + q[i].x) c = !c;
  return c;
}
/** Keep a drag on the nearest 45 degree line. */
export function constrain45(dx: number, dy: number): Point {
  const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4), c = Math.cos(a), s = Math.sin(a), l = dx * c + dy * s;
  return { x: l * c, y: l * s };
}

const cache = new Map<string, string>();
/** Two-headed arrow at any screen angle, or a curved one for rotating. */
export function arrowCursor(rad: number, curved = false): string {
  const deg = ((Math.round((rad * 180) / Math.PI / 5) * 5) % 360 + 360) % (curved ? 360 : 180), k = `${curved}${deg}`;
  let c = cache.get(k);
  if (!c) {
    const d = curved ? 'M-6 4A7.5 7.5 0 0 1 6 4M-6 4l-1.2-4.6M-6 4l4.4-1.7M6 4l1.2-4.6M6 4L1.6 2.3' : 'M-8 0H8M-8 0l3.6-3.4M-8 0l3.6 3.4M8 0L4.4-3.4M8 0L4.4 3.4';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="-12 -12 24 24"><g transform="rotate(${deg})" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="${d}" stroke="#fff" stroke-width="4"/><path d="${d}" stroke="#000" stroke-width="1.7"/></g></svg>`;
    cache.set(k, (c = `url("data:image/svg+xml,${encodeURIComponent(svg)}") 12 12, ${curved ? 'grab' : 'nwse-resize'}`));
  }
  return c;
}
