import { signal } from '@preact/signals';
import { redrawOverlay, type ToolEvent, type ViewXform } from '../../app/tools';
import type { BrushTip } from '../../core/brush';

/** Where the pointer is, for cursors drawn on the overlay. Null while it's off the canvas. */
export const pointer: { at: { sx: number; sy: number } | null } = { at: null };
export const track = (e: ToolEvent) => { pointer.at = { sx: e.sx, sy: e.sy }; capsLock.value = e.raw.getModifierState('CapsLock'); altDown.value = e.alt; };
export const capsLock = signal(false), altDown = signal(false);
for (const type of ['keydown', 'keyup'] as const) addEventListener(type, e => { capsLock.value = e.getModifierState?.('CapsLock') ?? false; altDown.value = e.altKey; redrawOverlay(); }, true);

/** Draw a path twice, dark around light, so it shows on any background. */
export function twoTone(g: CanvasRenderingContext2D, path: () => void, width = 1) {
  g.beginPath(); path(); g.lineWidth = width + 2; g.strokeStyle = 'rgba(0,0,0,.75)'; g.stroke();
  g.lineWidth = width; g.strokeStyle = '#fff'; g.stroke();
}
export function crosshair(g: CanvasRenderingContext2D, x: number, y: number, r = 7) {
  twoTone(g, () => { g.moveTo(x - r, y); g.lineTo(x - 2, y); g.moveTo(x + 2, y); g.lineTo(x + r, y); g.moveTo(x, y - r); g.lineTo(x, y - 2); g.moveTo(x, y + 2); g.lineTo(x, y + r); });
}
/** Target shown while Alt is held to pick a source point. */
export function target(g: CanvasRenderingContext2D, x: number, y: number) {
  twoTone(g, () => { g.arc(x, y, 7, 0, 7); g.moveTo(x - 11, y); g.lineTo(x - 3, y); g.moveTo(x + 3, y); g.lineTo(x + 11, y); g.moveTo(x, y - 11); g.lineTo(x, y - 3); g.moveTo(x, y + 3); g.lineTo(x, y + 11); });
}
/** Outline of the dab a click would make at screen point (sx, sy). */
export function brushOutline(g: CanvasRenderingContext2D, v: ViewXform, tip: BrushTip, sx: number, sy: number) {
  const r = (tip.size / 2) * v.scale;
  if (capsLock.peek() || r < 2) { crosshair(g, sx, sy); return; }
  if (tip.aliased) {
    const p = v.toDoc(sx, sy), odd = Math.round(tip.size) % 2, snap = (n: number) => (odd ? Math.floor(n) + 0.5 : Math.round(n)), q = v.toScreen(snap(p.x), snap(p.y));
    sx = q.x; sy = q.y;
  }
  const rot = v.rot - (tip.angle * Math.PI) / 180;
  const ring = (d: number, color: string) => { g.beginPath(); g.ellipse(sx, sy, Math.max(0.5, r + d), Math.max(0.5, r * tip.roundness + d), rot, 0, 7); g.lineWidth = 1; g.strokeStyle = color; g.stroke(); };
  ring(0.5, 'rgba(0,0,0,.8)'); ring(-0.5, 'rgba(255,255,255,.9)');
}
