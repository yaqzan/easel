import { effect, signal } from '@preact/signals';
import type { Session } from '../../app/session';
import { session, showExtras } from '../../app/state';
import { redrawOverlay, registerOverlay, type ViewXform } from '../../app/tools';
import { dpr } from '../../app/view';
import type { Rect } from '../../core/geom';
import { insidePlane, traceOutline, type Outline } from '../../core/selection';
import type { TileImage } from '../../core/tiles';

/**
 * Marching ants. The outline is traced once per selection and kept as a Path2D. Outlines too intricate
 * to stroke every frame (a magic wand on noise) are drawn pixel by pixel instead, at a fixed cost.
 */
interface Traced { path: Path2D | null; length: number; plane?: { p: Uint8Array; r: Rect } }
/** Keyed by the tile map, which translated copies share: coordinates are relative to the image origin. */
const cache = new WeakMap<object, Traced>();
const MAX_CORNERS = 12000, MAX_LENGTH = 60000;

export function pathOf(o: Outline, dx = 0, dy = 0): Path2D {
  const p = new Path2D();
  for (const l of o.loops) { p.moveTo(l[0] + dx, l[1] + dy); for (let i = 2; i < l.length; i += 2) p.lineTo(l[i] + dx, l[i + 1] + dy); p.closePath(); }
  return p;
}
function trace(sel: TileImage): Traced {
  let t = cache.get(sel.tiles);
  if (!t) { const o = traceOutline(sel, MAX_CORNERS); cache.set(sel.tiles, (t = { path: o && pathOf(o, -sel.ox, -sel.oy), length: o?.length ?? Infinity })); }
  return t;
}

let phase = 0;
/** Stroke a document-space path as ants. */
export function strokeAnts(g: CanvasRenderingContext2D, v: ViewXform, path: Path2D, dx = 0, dy = 0): void {
  const o = v.toScreen(dx, dy), c = Math.cos(v.rot) * v.scale, s = Math.sin(v.rot) * v.scale;
  g.save();
  g.transform(c, s, -s, c, o.x, o.y);
  g.lineWidth = 1 / v.scale;
  g.strokeStyle = '#fff'; g.stroke(path);
  g.setLineDash([4 / v.scale, 4 / v.scale]); g.lineDashOffset = -phase / v.scale;
  g.strokeStyle = '#000'; g.stroke(path);
  g.restore();
}

let buf: HTMLCanvasElement | null = null;
let edges: { plane: Uint8Array; key: string; at: Uint32Array; W: number; H: number } | null = null;
/** Per device pixel: look up inside/outside in the selection and keep the outermost pixels inside. */
function edgePixels(v: ViewXform, p: Uint8Array, r: Rect, dx: number, dy: number) {
  const k = dpr(), W = Math.round(v.w * k), H = Math.round(v.h * k);
  const o = v.toDoc(0.5 / k, 0.5 / k), ax = v.toDoc(1.5 / k, 0.5 / k), ay = v.toDoc(0.5 / k, 1.5 / k), ux = ax.x - o.x, uy = ax.y - o.y, wx = ay.x - o.x, wy = ay.y - o.y;
  const ox = o.x - dx - r.x, oy = o.y - dy - r.y, key = [ox, oy, ux, uy, W, H].join();
  if (edges?.plane === p && edges.key === key) return edges;
  const inside = new Uint8Array(W * H), at: number[] = [];
  for (let y = 0, i = 0; y < H; y++) {
    let x0 = ox + wx * y, y0 = oy + wy * y;
    for (let x = 0; x < W; x++, i++, x0 += ux, y0 += uy) if (x0 >= 0 && y0 >= 0 && x0 < r.w && y0 < r.h) inside[i] = p[(y0 | 0) * r.w + (x0 | 0)];
  }
  for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i++)
    if (inside[i] && !((x === 0 || inside[i - 1]) && (x === W - 1 || inside[i + 1]) && (y === 0 || inside[i - W]) && (y === H - 1 || inside[i + W]))) at.push(i);
  return (edges = { plane: p, key, at: Uint32Array.from(at), W, H });
}
function rasterAnts(g: CanvasRenderingContext2D, v: ViewXform, sel: TileImage, t: Traced, dx: number, dy: number): void {
  const b = sel.bounds();
  if (!b) return;
  t.plane ??= (() => { const { p, r } = insidePlane(sel, b); return { p, r: { ...r, x: r.x - sel.ox, y: r.y - sel.oy } }; })();
  const { at, W, H } = edgePixels(v, t.plane.p, t.plane.r, sel.ox + dx, sel.oy + dy), img = new ImageData(W, H), px = new Uint32Array(img.data.buffer);
  const size = Math.max(1, Math.round(4 * dpr())), shift = 2 * size - Math.round(phase / 4 * size);
  for (const i of at) px[i] = Math.floor((i % W + Math.floor(i / W) + shift) / size) & 1 ? 0xff000000 : 0xffffffff;
  buf ??= document.createElement('canvas');
  if (buf.width !== W || buf.height !== H) { buf.width = W; buf.height = H; }
  buf.getContext('2d')!.putImageData(img, 0, 0);
  g.save(); g.resetTransform(); g.drawImage(buf, 0, 0); g.restore();
}

/** Set while the outline is being dragged (offset) or replaced by the shape being drawn (hidden). */
export const antsState = { dx: 0, dy: 0, hidden: false };
/** What an unfinished selection tool draws. Drawn even while Space or Ctrl borrows another tool. */
export interface Live { s: Session; draw(g: CanvasRenderingContext2D, v: ViewXform): void }
export const live = { current: null as Live | null };
/** A shape or stroke is unfinished. A polygonal or magnetic lasso stays so between clicks, with no button down. */
export const drawing = signal(false);
export function setLive(l: Live | null): void { live.current = l; drawing.value = !!l; syncTimer(); redrawOverlay(); }

registerOverlay(20, (g, v, s) => {
  const sel = s.doc.peek().selection;
  if (sel && !antsState.hidden && showExtras.peek() && !s.quickMask.peek()) {
    const t = trace(sel), dx = antsState.dx, dy = antsState.dy;
    if (t.path && t.length * v.scale < MAX_LENGTH) strokeAnts(g, v, t.path, sel.ox + dx, sel.oy + dy);
    else rasterAnts(g, v, sel, t, dx, dy);
  }
  if (live.current?.s === s) live.current.draw(g, v);
});

let timer = 0, wanted = false;
function syncTimer(): void {
  const on = wanted || !!live.current;
  if (on && !timer) timer = window.setInterval(() => { if (document.hidden) return; phase = (phase + 1) % 8; redrawOverlay(); }, 125);
  else if (!on && timer) { clearInterval(timer); timer = 0; }
}
effect(() => { const s = session.value; wanted = !!s && !!s.doc.value.selection && showExtras.value && !s.quickMask.value; syncTimer(); });
