import { signal } from '@preact/signals';
import { clamp } from '../core/geom';
import type { Session, View } from './session';
import type { ViewXform } from './tools';

/** Stage size in CSS px, kept current by ui/Stage. */
export const stageSize = signal({ w: 800, h: 600 });
export const dpr = () => window.devicePixelRatio || 1;

export function xform(v: View, size = stageSize.peek()): ViewXform {
  const scale = v.zoom / dpr(), c = Math.cos(v.rot), s = Math.sin(v.rot), hw = size.w / 2, hh = size.h / 2;
  return {
    scale, rot: v.rot, w: size.w, h: size.h,
    toScreen(x, y) { const dx = (x - v.cx) * scale, dy = (y - v.cy) * scale; return { x: hw + dx * c - dy * s, y: hh + dx * s + dy * c }; },
    toDoc(sx, sy) { const dx = (sx - hw) / scale, dy = (sy - hh) / scale; return { x: v.cx + dx * c + dy * s, y: v.cy - dx * s + dy * c }; },
  };
}
export const MIN_ZOOM = 0.01, MAX_ZOOM = 64;
/** Photoshop's zoom stops. */
const STOPS = [0.01, 0.02, 0.03, 0.04, 0.05, 0.0625, 0.0833, 0.125, 0.1667, 0.25, 0.3333, 0.5, 0.6667, 1, 2, 3, 4, 5, 6, 7, 8, 12, 16, 32, 64];
/** Zoom keeping the document point under (sx, sy) still. */
export function zoomAt(s: Session, zoom: number, sx?: number, sy?: number): void {
  const v = s.view.peek(), { w, h } = stageSize.peek();
  const z = clamp(zoom, MIN_ZOOM, MAX_ZOOM), px = sx ?? w / 2, py = sy ?? h / 2;
  const p = xform(v).toDoc(px, py), q = xform({ ...v, zoom: z }).toDoc(px, py);
  s.view.value = { ...v, zoom: z, cx: v.cx + p.x - q.x, cy: v.cy + p.y - q.y };
}
export function zoomStep(s: Session, dir: 1 | -1, sx?: number, sy?: number): void {
  const z = s.view.peek().zoom;
  const next = dir > 0 ? STOPS.find(x => x > z * 1.001) : [...STOPS].reverse().find(x => x < z * 0.999);
  if (next) zoomAt(s, next, sx, sy);
}
export function fit(s: Session): void {
  const d = s.doc.peek(), { w, h } = stageSize.peek(), v = s.view.peek();
  const c = Math.abs(Math.cos(v.rot)), k = Math.abs(Math.sin(v.rot)), bw = d.width * c + d.height * k, bh = d.width * k + d.height * c;
  s.view.value = { ...v, zoom: clamp(Math.min((w - 40) / bw, (h - 40) / bh) * dpr(), MIN_ZOOM, MAX_ZOOM), cx: d.width / 2, cy: d.height / 2 };
}
export function panBy(s: Session, dsx: number, dsy: number): void {
  const v = s.view.peek(), x = xform(v), a = x.toDoc(0, 0), b = x.toDoc(dsx, dsy);
  s.view.value = { ...v, cx: v.cx - (b.x - a.x), cy: v.cy - (b.y - a.y) };
}
