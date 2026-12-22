import { computed, signal } from '@preact/signals';
import type { Session } from '../app/session';
import { session, showExtras, showGrid, showGuides } from '../app/state';
import { registerOverlay, type ViewXform } from '../app/tools';
import { stageSize, xform } from '../app/view';
import type { Doc } from '../core/model';

/** Guides and grid: drawing them on the canvas, dragging them around, and the ruler origin. */
const origins = signal<ReadonlyMap<number, { x: number; y: number }>>(new Map());
/** Where the rulers read zero, per document. */
export const rulerOrigin = computed(() => origins.value.get(session.value?.id ?? -1) ?? { x: 0, y: 0 });
export const setOrigin = (s: Session, p: { x: number; y: number }) => { origins.value = new Map(origins.peek()).set(s.id, p); };

export interface GuideDrag { cursor: string; move(sx: number, sy: number, shift: boolean): void; end(cancelled: boolean): void }
const withGuide = (d: Doc, axis: 'x' | 'y', i: number, at: number | null): Doc => {
  const list = [...d.guides[axis]];
  if (at === null) list.splice(i, 1); else list[i] = at;
  return { ...d, guides: { ...d.guides, [axis]: list } };
};
/** Drag guide i of an axis (i = length makes a new one). Dropping it off the canvas area removes it. */
export function dragGuide(s: Session, axis: 'x' | 'y', i: number): GuideDrag {
  const d = s.committed.peek(), fresh = i >= d.guides[axis].length;
  let at: number | null = fresh ? null : d.guides[axis][i];
  return {
    cursor: axis === 'x' ? 'col-resize' : 'row-resize',
    move(sx, sy, shift) {
      const v = xform(s.view.peek()), { w, h } = stageSize.peek(), out = sx < 0 || sy < 0 || sx > w || sy > h;
      const step = shift ? tickStep(v.scale).minor : 1, o = rulerOrigin.peek()[axis];
      at = out ? null : Math.round((v.toDoc(sx, sy)[axis] - o) / step) * step + o;
      s.preview(withGuide(d, axis, i, at));
    },
    end(cancelled) {
      s.preview(null);
      if (cancelled || (fresh && at === null) || at === d.guides[axis][i]) return;
      s.commit(fresh ? 'New Guide' : at === null ? 'Delete Guide' : 'Move Guide', withGuide(d, axis, i, at));
    },
  };
}
/** The guide under the pointer, ready to drag. A double click removes it. */
export function guideDrag(s: Session, p: { x: number; y: number }, clicks: number): GuideDrag | null {
  if (!showGuides.peek() || !showExtras.peek()) return null;
  const { scale } = xform(s.view.peek()), g = s.committed.peek().guides, near = (list: readonly number[], v: number) => list.findIndex(x => Math.abs(x - v) * scale <= 4);
  const ix = near(g.x, p.x), iy = ix < 0 ? near(g.y, p.y) : -1;
  if (ix < 0 && iy < 0) return null;
  const axis = ix >= 0 ? 'x' as const : 'y' as const, i = ix >= 0 ? ix : iy;
  if (clicks === 2) { s.commit('Delete Guide', withGuide(s.committed.peek(), axis, i, null)); return { cursor: 'default', move() {}, end() {} }; }
  return dragGuide(s, axis, i);
}

/** Ruler divisions that stay readable at any zoom: labelled every `major` px, ticks every `minor`. */
export function tickStep(scale: number): { major: number; minor: number } {
  const want = 64 / scale;
  let major = 1;
  for (let p = 1; major < want; p *= 10) for (const k of [1, 2, 5, 10]) if ((major = p * k) >= want) break;
  const minor = major >= 10 ? major / 10 : 1;
  return { major, minor: minor * scale < 4 ? major / 5 : minor };
}

const line = (g: CanvasRenderingContext2D, a: { x: number; y: number }, b: { x: number; y: number }) => {
  // Half-pixel positions keep unrotated lines one crisp pixel wide.
  const r = a.x === b.x || a.y === b.y ? (v: number) => Math.round(v) + 0.5 : (v: number) => v;
  g.moveTo(r(a.x), r(a.y)); g.lineTo(r(b.x), r(b.y));
};
const GRID = 100, SUBS = 4;
function drawGrid(g: CanvasRenderingContext2D, v: ViewXform, d: Doc): void {
  const corners = [v.toDoc(0, 0), v.toDoc(v.w, 0), v.toDoc(0, v.h), v.toDoc(v.w, v.h)], pad = (n: number, hi: number) => Math.max(0, Math.min(hi, n));
  const x0 = pad(Math.min(...corners.map(p => p.x)), d.width), x1 = pad(Math.max(...corners.map(p => p.x)), d.width), y0 = pad(Math.min(...corners.map(p => p.y)), d.height), y1 = pad(Math.max(...corners.map(p => p.y)), d.height);
  let major = GRID; while (major * v.scale < 24) major *= 2;
  for (const [step, alpha] of [[major / SUBS, 0.22], [major, 0.5]] as const) {
    if (step * v.scale < 6) continue;
    g.strokeStyle = `rgba(150,150,150,${alpha})`; g.beginPath();
    for (let x = Math.ceil(x0 / step) * step; x <= x1; x += step) line(g, v.toScreen(x, y0), v.toScreen(x, y1));
    for (let y = Math.ceil(y0 / step) * step; y <= y1; y += step) line(g, v.toScreen(x0, y), v.toScreen(x1, y));
    g.stroke();
  }
}
registerOverlay(10, (g, v, s) => {
  const d = s.doc.peek();
  if (!showExtras.peek()) return;
  g.lineWidth = 1;
  if (showGrid.peek()) drawGrid(g, v, d);
  if (!showGuides.peek() || !(d.guides.x.length + d.guides.y.length)) return;
  const far = (v.w + v.h) / v.scale, c = v.toDoc(v.w / 2, v.h / 2);
  g.strokeStyle = '#27c7e8'; g.beginPath();
  for (const x of d.guides.x) line(g, v.toScreen(x, c.y - far), v.toScreen(x, c.y + far));
  for (const y of d.guides.y) line(g, v.toScreen(c.x - far, y), v.toScreen(c.x + far, y));
  g.stroke();
});
