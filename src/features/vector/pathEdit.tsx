import arrow from 'lucide-static/icons/mouse-pointer.svg?raw';
import solidArrow from 'lucide-static/icons/mouse-pointer-2.svg?raw';
import type { BezierKnot, BezierPath } from 'ag-psd';
import type { Session } from '../../app/session';
import { notify, showExtras } from '../../app/state';
import type { Tool, ToolEvent, ViewXform } from '../../app/tools';
import type { Point } from '../../core/geom';
import { activeLayer, findLayer, isShown, removeLayers, updateLayer, walk, type Doc, type ShapeLayer } from '../../core/model';
import { cubicAt, nearestOnPaths, segments } from '../../core/vector';
import { drawAnchors, strokeOutline } from './pathDraw';
import { pathToSelection, showWork, workShown } from './pathOps';
import { snap45 } from './shapeTools';
import { viewScale, withShape } from './shape';
import { PathBar } from './PathBar';

/** Paths live in two places: the work path of the document, or a shape layer (by id). */
export type Holder = 'work' | number;
export function pathsOf(d: Doc, h: Holder): readonly BezierPath[] { if (h === 'work') return d.path ?? []; const l = findLayer(d, h); return l?.kind === 'shape' ? l.shape.paths : []; }
/** Put paths back. Nothing left removes the work path or the shape layer. */
export function putPaths(d: Doc, h: Holder, paths: readonly BezierPath[]): Doc {
  if (h === 'work') return { ...d, path: paths.length ? paths : null };
  return paths.length ? updateLayer<ShapeLayer>(d, h, l => withShape(l, { ...l.shape, paths: [...paths] }, d)) : removeLayers(d, [h]);
}
/** What can be edited now: the active shape layer first, then the work path. */
export function holders(d: Doc): Holder[] {
  const l = activeLayer(d);
  return [...(l?.kind === 'shape' && !l.lockPixels && isShown(d, l.id) ? [l.id] : []), ...(workShown(d) ? ['work' as const] : [])];
}
export const GRAB = 6;

export interface Ref { h: Holder; path: number; k: number }
/** Knot (part 2), or its in/out handle (0/4), under the pointer. Handles count only where they are drawn. */
export function knotAt(d: Doc, e: Point, tol: number, handles?: (r: Ref) => boolean): (Ref & { part: 0 | 2 | 4 }) | null {
  let best: (Ref & { part: 0 | 2 | 4 }) | null = null, near = tol;
  for (const h of holders(d)) pathsOf(d, h).forEach((p, path) => p.knots.forEach((kn, k) => {
    const q = kn.points, r = { h, path, k };
    for (const part of [2, 0, 4] as const) {
      if (part !== 2 && (!handles?.(r) || (q[part] === q[2] && q[part + 1] === q[3]))) continue;
      const dist = Math.hypot(q[part] - e.x, q[part + 1] - e.y);
      if (dist < near) { near = dist; best = { ...r, part }; }
    }
  }));
  return best;
}
export function segmentAt(d: Doc, e: Point, tol: number): { h: Holder; path: number; seg: number; t: number } | null {
  for (const h of holders(d)) { const n = nearestOnPaths(pathsOf(d, h), e.x, e.y); if (n && n.dist < tol) return { h, path: n.path, seg: n.seg, t: n.t }; }
  return null;
}
export const setKnot = (p: BezierPath, k: number, f: (q: BezierKnot) => BezierKnot): BezierPath => ({ ...p, knots: p.knots.map((q, i) => (i === k ? f(q) : q)) });
export const setPath = (list: readonly BezierPath[], i: number, p: BezierPath | null): BezierPath[] => (p ? list.map((q, k) => (k === i ? p : q)) : list.filter((_, k) => k !== i));
export const moveKnot = (q: BezierKnot, dx: number, dy: number): BezierKnot => ({ ...q, points: q.points.map((v, i) => v + (i % 2 ? dy : dx)) });
/** Move one handle. A linked knot turns the other one to stay in line, keeping its length. */
export function moveHandle(q: BezierKnot, part: 0 | 4, to: Point, breakLink: boolean): BezierKnot {
  const p = q.points.slice(), o = 4 - part, linked = q.linked && !breakLink;
  p[part] = to.x; p[part + 1] = to.y;
  const len = Math.hypot(p[o] - p[2], p[o + 1] - p[3]), a = Math.hypot(to.x - p[2], to.y - p[3]);
  if (linked && len > 0 && a > 0) { p[o] = p[2] - ((to.x - p[2]) / a) * len; p[o + 1] = p[3] - ((to.y - p[3]) / a) * len; }
  return { linked, points: p };
}

// ---- selection tools --------------------------------------------------------------------------

const key = (r: Ref) => `${r.h}:${r.path}:${r.k}`;
let picked = new Set<string>(), pickedIn: Session | null = null;
const isPicked = (r: Ref) => picked.has(key(r));
const neighbour = (d: Doc) => (r: Ref) => { const p = pathsOf(d, r.h)[r.path], n = p.knots.length; return [0, -1, 1].some(o => { const k = r.k + o; return (!p.open || (k >= 0 && k < n)) && isPicked({ ...r, k: (k + n) % n }); }); };
type Drag = { from: Point; base: Doc; whole: boolean; label: string; moved: boolean } & ({ mode: 'points' } | { mode: 'handle'; ref: Ref; part: 0 | 4 } | { mode: 'curve'; h: Holder; path: number; seg: number; t: number } | { mode: 'box'; to: Point; add: Set<string> });
let drag: Drag | null = null;

/** Knots of the picked set shifted by (dx, dy). */
function shifted(d: Doc, dx: number, dy: number): Doc {
  for (const h of holders(d)) {
    const list = pathsOf(d, h), next = list.map((p, path) => (p.knots.some((_, k) => isPicked({ h, path, k })) ? { ...p, knots: p.knots.map((q, k) => (isPicked({ h, path, k }) ? moveKnot(q, dx, dy) : q)) } : p));
    if (next.some((p, i) => p !== list[i])) d = putPaths(d, h, next);
  }
  return d;
}
const all = (d: Doc, h: Holder, path: number) => pathsOf(d, h)[path].knots.map((_, k) => key({ h, path, k }));
/** Is the point inside the outline? */
const encloses = (p: BezierPath, x: number, y: number): boolean => {
  let n = false;
  for (const s of segments(p, true)) for (let i = 0, a = cubicAt(s, 0); i < 16; i++) { const b = cubicAt(s, (i + 1) / 16); if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) n = !n; a = b; }
  return n;
};
function pathAt(d: Doc, e: Point, tol: number): { h: Holder; path: number } | null {
  const s = segmentAt(d, e, tol);
  if (s) return s;
  for (const h of holders(d)) { const list = pathsOf(d, h); for (let path = list.length - 1; path >= 0; path--) if (encloses(list[path], e.x, e.y)) return { h, path }; }
  return null;
}
/** Clicking another layer's shape makes that layer active. */
function reachOther(s: Session, e: Point): void {
  const d = s.committed.peek();
  let hit = 0;
  walk(d.layers, l => { if (l.kind === 'shape' && isShown(d, l.id) && !l.lockPixels && l.shape.paths.some(p => encloses(p, e.x, e.y))) hit = l.id; });
  if (hit) s.setActive([hit]);
}
const pick = (keys: string[], add: boolean) => { if (add) { const on = keys.every(k => picked.has(k)); for (const k of keys) if (on) picked.delete(k); else picked.add(k); } else if (!keys.every(k => picked.has(k))) picked = new Set(keys); };

function begin(s: Session, e: ToolEvent, whole: boolean): void {
  if (e.button !== 0) return;
  if (pickedIn !== s) { picked = new Set(); pickedIn = s; }
  const tol = GRAB / viewScale(s), from = { x: e.x, y: e.y };
  let d = s.committed.peek();
  if (!pathAt(d, e, tol) && !knotAt(d, e, tol, neighbour(d))) { reachOther(s, e); d = s.committed.peek(); }
  const start = { from, base: d, whole, moved: false };
  if (whole) {
    const p = pathAt(d, e, tol);
    if (!p) { drag = { ...start, mode: 'box', to: from, add: e.shift ? new Set(picked) : new Set(), label: '' }; if (!e.shift) picked = new Set(); return; }
    pick(all(d, p.h, p.path), e.shift);
    if (e.alt) {
      // Alt-drag leaves the original behind and moves a copy.
      const list = pathsOf(d, p.h), copy = list.filter((_, i) => isPicked({ h: p.h, path: i, k: 0 }));
      drag = { ...start, mode: 'points', label: 'Duplicate Path', base: putPaths(d, p.h, [...list, ...copy]) };
      picked = new Set(copy.flatMap((c, i) => c.knots.map((_, k) => key({ h: p.h, path: list.length + i, k }))));
      return;
    }
    drag = { ...start, mode: 'points', label: 'Move Path' };
    return;
  }
  const k = knotAt(d, e, tol, neighbour(d));
  if (k && k.part !== 2) { drag = { ...start, mode: 'handle', ref: k, part: k.part, label: 'Drag Handle' }; return; }
  if (k) { pick([key(k)], e.shift); drag = { ...start, mode: 'points', label: 'Drag Anchor Point' }; return; }
  const g = segmentAt(d, e, tol);
  if (g) {
    const p = pathsOf(d, g.h)[g.path], n = p.knots.length, a = p.knots[g.seg].points, b = p.knots[(g.seg + 1) % n].points, straight = a[4] === a[2] && a[5] === a[3] && b[0] === b[2] && b[1] === b[3];
    pick([key({ h: g.h, path: g.path, k: g.seg }), key({ h: g.h, path: g.path, k: (g.seg + 1) % n })], e.shift);
    drag = straight ? { ...start, mode: 'points', label: 'Drag Segment' } : { ...start, mode: 'curve', ...g, t: Math.min(0.9, Math.max(0.1, g.t)), label: 'Drag Segment' };
    return;
  }
  drag = { ...start, mode: 'box', to: from, add: e.shift ? new Set(picked) : new Set(), label: '' };
  if (!e.shift) picked = new Set();
}
function during(s: Session, e: ToolEvent): void {
  const d = drag;
  if (!d) return;
  const to = e.shift && d.mode !== 'box' ? snap45(d.mode === 'handle' ? anchorOf(d.base, d.ref) : d.from, e) : { x: e.x, y: e.y }, dx = to.x - d.from.x, dy = to.y - d.from.y;
  if (d.mode === 'box') {
    d.to = to;
    const x0 = Math.min(d.from.x, to.x), x1 = Math.max(d.from.x, to.x), y0 = Math.min(d.from.y, to.y), y1 = Math.max(d.from.y, to.y);
    picked = new Set(d.add);
    for (const h of holders(d.base)) pathsOf(d.base, h).forEach((p, path) => {
      const inBox = p.knots.flatMap((q, k) => (q.points[2] >= x0 && q.points[2] <= x1 && q.points[3] >= y0 && q.points[3] <= y1 ? [key({ h, path, k })] : []));
      for (const k of d.whole && inBox.length ? all(d.base, h, path) : inBox) picked.add(k);
    });
    return;
  }
  if (!d.moved && Math.hypot(dx, dy) * viewScale(s) < 2) return;
  d.moved = true;
  if (d.mode === 'points') s.preview(shifted(d.base, dx, dy));
  else if (d.mode === 'handle') { const { h, path, k } = d.ref, list = pathsOf(d.base, h); s.preview(putPaths(d.base, h, setPath(list, path, setKnot(list[path], k, q => moveHandle(q, d.part, to, e.alt))))); }
  else {
    // Bend the curve so the grabbed spot follows the pointer, sharing the change between both handles.
    const list = pathsOf(d.base, d.h), p = list[d.path], u = 1 - d.t, b1 = 3 * u * u * d.t, b2 = 3 * u * d.t * d.t, m = b1 * b1 + b2 * b2, j = (d.seg + 1) % p.knots.length;
    const add = (i: 0 | 4, w: number) => (q: BezierKnot): BezierKnot => moveHandle(q, i, { x: q.points[i] + (dx * w) / m, y: q.points[i + 1] + (dy * w) / m }, false);
    s.preview(putPaths(d.base, d.h, setPath(list, d.path, setKnot(setKnot(p, d.seg, add(4, b1)), j, add(0, b2)))));
  }
}
function finish(s: Session): void {
  const d = drag;
  drag = null;
  if (d?.moved) s.commit(d.label, s.doc.peek());
}
const abort = (s: Session) => { if (drag?.moved) s.preview(null); drag = null; };
const anchorOf = (d: Doc, r: Ref): Point => { const q = pathsOf(d, r.h)[r.path].knots[r.k].points; return { x: q[2], y: q[3] }; };
/** Remove picked knots; a path that loses all of them goes away. */
function removePicked(s: Session, whole: boolean): boolean {
  let d = s.committed.peek();
  const before = d;
  for (const h of holders(d)) {
    const list = pathsOf(d, h), next = list.flatMap((p, path) => { const knots = p.knots.filter((_, k) => !isPicked({ h, path, k })); return knots.length === p.knots.length ? [p] : knots.length && !whole ? [{ ...p, knots, open: p.open || knots.length < 2 }] : []; });
    if (next.length !== list.length || next.some((p, i) => p !== list[i])) d = putPaths(d, h, next);
  }
  if (d === before) return false;
  picked = new Set();
  s.commit(whole ? 'Delete Path' : 'Delete Anchor Point', d);
  return true;
}
function keys(e: KeyboardEvent, s: Session, whole: boolean): boolean {
  if (drag) return ['Shift', 'Alt', ' '].includes(e.key);
  if (e.ctrlKey && e.key === 'Enter') return pathToSelection(s);
  if (e.ctrlKey || e.altKey) return false;
  if (e.key === 'Delete' || e.key === 'Backspace') return removePicked(s, whole);
  if (e.key === 'Escape' && picked.size) { picked = new Set(); return true; }
  const by = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[e.key];
  if (!by || !picked.size) return false;
  const k = e.shiftKey ? 10 : 1, d = s.committed.peek(), next = shifted(d, by[0] * k, by[1] * k);
  if (next !== d) s.commit(whole ? 'Move Path' : 'Move Anchor Point', next, 'nudge');
  return next !== d;
}
function draw(g: CanvasRenderingContext2D, v: ViewXform, s: Session, whole: boolean): void {
  if (pickedIn !== s) { picked = new Set(); pickedIn = s; }
  if (!showExtras.peek()) return;
  const d = s.doc.peek();
  for (const h of holders(d)) { const list = pathsOf(d, h); strokeOutline(g, v, list); drawAnchors(g, v, list, (path, k) => isPicked({ h, path, k }), !whole); }
  if (drag?.mode === 'box') {
    const a = v.toScreen(drag.from.x, drag.from.y), b = v.toScreen(drag.to.x, drag.to.y), c = v.toScreen(drag.to.x, drag.from.y), e = v.toScreen(drag.from.x, drag.to.y);
    g.strokeStyle = '#1a8cff'; g.fillStyle = '#1a8cff22'; g.lineWidth = 1; g.beginPath(); for (const p of [a, c, b, e]) g.lineTo(p.x, p.y); g.closePath(); g.fill(); g.stroke();
  }
}
const tool = (id: string, name: string, icon: string, whole: boolean): Tool => ({
  id, name, icon, group: 'pathselect', cursor: 'default', Options: PathBar,
  activate(s) { showWork(); const d = s.committed.peek(); if (!holders(d).length && !hasShape(d)) notify('There is no path here yet. Draw one with the Pen or a shape tool.'); },
  deactivate(s) { abort(s); picked = new Set(); },
  down: (e, s) => begin(s, e, whole), move: (e, s) => during(s, e), up: (_e, s) => finish(s), cancel: abort,
  key: (e, s) => keys(e, s, whole), overlay: (g, v, s) => draw(g, v, s, whole),
});
const hasShape = (d: Doc) => !walk(d.layers, l => (l.kind === 'shape' ? false : undefined));
export const pathTools: Tool[] = [tool('path-select', 'Path Selection Tool', solidArrow, true), tool('direct-select', 'Direct Selection Tool', arrow, false)];
/** The pen borrows the direct selection tool while Ctrl is held. */
export const direct = { down: (e: ToolEvent, s: Session) => begin(s, e, false), move: (e: ToolEvent, s: Session) => during(s, e), up: finish, cancel: abort, picked: (h: Holder) => (path: number, k: number) => pickedIn !== null && isPicked({ h, path, k }) };
