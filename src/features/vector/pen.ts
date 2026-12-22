import icon from 'lucide-static/icons/pen-tool.svg?raw';
import type { BezierPath } from 'ag-psd';
import type { Session } from '../../app/session';
import { showExtras } from '../../app/state';
import type { Tool, ToolEvent } from '../../app/tools';
import type { Point } from '../../core/geom';
import type { Doc } from '../../core/model';
import { insertKnot, knot } from '../../core/vector';
import { PenBar } from './PathBar';
import { drawAnchors, strokeOutline } from './pathDraw';
import { direct, GRAB, holders, knotAt, moveHandle, pathsOf, putPaths, segmentAt, setKnot, setPath, type Holder, type Ref } from './pathEdit';
import { pathToSelection, workShown } from './pathOps';
import { addShape, shapeDefaults, viewScale } from './shape';
import { snap45 } from './shapeTools';

/** The open path being drawn. Undo can remove it, so always look it up through current(). */
let at: { s: Session; h: Holder; path: number } | null = null;
/** ref = the knot whose handles the drag pulls out; both = smooth point, else only the outgoing handle. */
let drag: { base: Doc; ref: Ref; anchor: Point; label: string; moved: boolean; close: boolean } | 'direct' | null = null;
let hover: { e: Point; hint: 'add' | 'delete' | 'close' | 'new' } | null = null;

function current(s: Session, d = s.committed.peek()): { h: Holder; path: number; p: BezierPath } | null {
  const p = at?.s === s ? pathsOf(d, at.h)[at.path] : null;
  if (!at || !p?.open) { at = null; return null; }
  return { h: at.h, path: at.path, p };
}
const anchor = (p: BezierPath, k: number): Point => ({ x: p.knots[k].points[2], y: p.knots[k].points[3] });
const reversed = (p: BezierPath): BezierPath => ({ ...p, knots: [...p.knots].reverse().map(k => { const q = k.points; return { ...k, points: [q[4], q[5], q[2], q[3], q[0], q[1]] }; }) });
/** What a click here would do to existing points. */
function target(d: Doc, e: Point, s: Session) {
  const tol = GRAB / viewScale(s), cur = current(s, d), k = knotAt(d, e, tol), n = cur?.p.knots.length ?? 0, mine = k && cur && k.h === cur.h && k.path === cur.path;
  if (mine && k.k === 0 && n > 1) return { do: 'close' as const, k, cur: cur! };
  if (mine && k.k === n - 1) return { do: 'last' as const, k };
  if (k) return { do: 'knot' as const, k };
  const g = segmentAt(d, e, tol);
  return g ? { do: 'segment' as const, g } : null;
}

function down(e: ToolEvent, s: Session): void {
  if (e.button !== 0) return;
  if (e.ctrl) { drag = 'direct'; direct.down(e, s); return; }
  let d = s.committed.peek();
  const cur = current(s), t = target(d, e, s), start = (base: Doc, ref: Ref, label: string, close = false) => { drag = { base, ref, anchor: anchor(pathsOf(base, ref.h)[ref.path], ref.k), label, moved: false, close }; s.preview(base); };
  if (t?.do === 'close') {
    const list = pathsOf(d, t.k.h);
    start(putPaths(d, t.k.h, setPath(list, t.k.path, { ...list[t.k.path], open: false })), { ...t.k, k: 0 }, 'Close Path', true);
    return;
  }
  if (t?.do === 'segment') {
    const list = pathsOf(d, t.g.h);
    start(putPaths(d, t.g.h, setPath(list, t.g.path, insertKnot(list[t.g.path], t.g.seg, t.g.t))), { h: t.g.h, path: t.g.path, k: t.g.seg + 1 }, 'Add Anchor Point');
    return;
  }
  if (t && (t.do === 'last' || e.alt)) {
    // Alt turns a smooth point into a corner; dragging pulls fresh handles out of it.
    const { h, path, k } = t.k, list = pathsOf(d, h), p = list[path];
    start(putPaths(d, h, setPath(list, path, setKnot(p, k, q => (t.do === 'last' ? { linked: false, points: [...q.points.slice(0, 4), q.points[2], q.points[3]] } : knot(q.points[2], q.points[3]))))), t.k, 'Convert Point');
    return;
  }
  if (t?.do === 'knot') {
    const { h, path, k } = t.k, list = pathsOf(d, h), p = list[path], end = p.open && (k === 0 || k === p.knots.length - 1);
    if (end && !cur) {
      // Carry on from the end of an open path.
      if (k === 0 && p.knots.length > 1) { d = putPaths(d, h, setPath(list, path, reversed(p))); s.commit('Continue Path', d); }
      at = { s, h, path };
      return;
    }
    if (p.knots.length > 1) s.commit('Delete Anchor Point', putPaths(d, h, setPath(list, path, { ...p, knots: p.knots.filter((_, i) => i !== k) })));
    return;
  }
  if (cur) {
    const q = e.shift ? snap45(anchor(cur.p, cur.p.knots.length - 1), e) : e, list = pathsOf(d, cur.h);
    start(putPaths(d, cur.h, setPath(list, cur.path, { ...cur.p, knots: [...cur.p.knots, knot(q.x, q.y)] })), { h: cur.h, path: cur.path, k: cur.p.knots.length }, 'New Anchor Point');
    return;
  }
  const first: BezierPath = { open: true, operation: 'combine', fillRule: 'non-zero', knots: [knot(e.x, e.y)] };
  if (shapeDefaults.peek().penMode === 'shape') {
    d = addShape(d, 'Shape', [first]);
    at = { s, h: d.active[0], path: 0 };
  } else {
    // A path that became a selection is done with: the next one starts over.
    const path = [...(workShown(d) ? d.path! : []), first];
    at = { s, h: 'work', path: path.length - 1 }; d = { ...d, path };
  }
  start(d, { h: at.h, path: at.path, k: 0 }, at.h === 'work' ? 'New Work Path' : 'New Shape Layer');
}
function move(e: ToolEvent, s: Session): void {
  hover = { e, hint: 'new' };
  if (drag === 'direct') { direct.move(e, s); return; }
  const g = drag;
  if (!g || (!g.moved && Math.hypot(e.x - g.anchor.x, e.y - g.anchor.y) * viewScale(s) < 3)) return;
  g.moved = true;
  const to = e.shift ? snap45(g.anchor, e) : e, list = pathsOf(g.base, g.ref.h), back = { x: 2 * g.anchor.x - to.x, y: 2 * g.anchor.y - to.y };
  // Closing pulls the incoming handle the opposite way, so the curve leaves where it is dragged.
  const f = (q: BezierPath['knots'][number]) => (g.label === 'Convert Point' && at ? moveHandle(q, 4, to, true) : e.alt ? moveHandle(q, g.close ? 0 : 4, g.close ? back : to, true) : { linked: true, points: [back.x, back.y, g.anchor.x, g.anchor.y, to.x, to.y] });
  s.preview(putPaths(g.base, g.ref.h, setPath(list, g.ref.path, setKnot(list[g.ref.path], g.ref.k, f))));
}
function up(s: Session): void {
  const g = drag;
  drag = null;
  if (g === 'direct') { direct.up(s); return; }
  if (!g) return;
  s.commit(g.label, s.doc.peek());
  if (g.close) at = null;
}
function removeLast(s: Session): boolean {
  const c = current(s), d = s.committed.peek();
  if (!c) return false;
  const list = pathsOf(d, c.h), knots = c.p.knots.slice(0, -1);
  s.commit('Delete Anchor Point', putPaths(d, c.h, setPath(list, c.path, knots.length ? { ...c.p, knots } : null)));
  if (!knots.length) at = null;
  return true;
}
const CURSOR = { add: 'copy', delete: 'not-allowed', close: 'pointer', new: 'crosshair' } as const;

export const penTool: Tool = {
  id: 'pen', name: 'Pen Tool', icon, group: 'pen', Options: PenBar, cursor: () => CURSOR[hover?.hint ?? 'new'],
  deactivate(s) { if (drag) this.cancel?.(s); at = null; hover = null; },
  down, move, up: (_e, s) => up(s),
  cancel(s) { if (drag === 'direct') direct.cancel(s); else if (drag) s.preview(null); drag = null; },
  hover(e, s) {
    const t = e.ctrl ? null : target(s.committed.peek(), e, s), c = current(s);
    const end = t?.do === 'knot' && !c && (() => { const p = pathsOf(s.committed.peek(), t.k.h)[t.k.path]; return p.open && (t.k.k === 0 || t.k.k === p.knots.length - 1); })();
    hover = { e: { x: e.x, y: e.y }, hint: t?.do === 'segment' ? 'add' : t?.do === 'close' || end ? 'close' : t?.do === 'knot' && !e.alt ? 'delete' : 'new' };
  },
  leave() { hover = null; },
  key(e, s) {
    if (drag) return ['Shift', 'Alt', ' '].includes(e.key);
    if (e.ctrlKey && e.key === 'Enter') { at = null; return pathToSelection(s); }
    if (e.ctrlKey || e.altKey) return false;
    if ((e.key === 'Enter' || e.key === 'Escape') && current(s)) { at = null; return true; }
    return (e.key === 'Backspace' || e.key === 'Delete') && removeLast(s);
  },
  overlay(g, v, s) {
    if (!showExtras.peek()) return;
    const d = s.doc.peek(), c = current(s, d);
    for (const h of holders(d)) {
      const list = pathsOf(d, h), hot = drag && drag !== 'direct' ? drag.ref : null;
      strokeOutline(g, v, list);
      drawAnchors(g, v, list, (path, k) => (drag === 'direct' ? direct.picked(h)(path, k) : hot ? hot.h === h && hot.path === path && hot.k === k : c?.h === h && c.path === path && k === c.p.knots.length - 1));
    }
    if (!c || !hover || drag || hover.hint === 'add') return;
    // Rubber band: the segment a click here would add.
    const l = c.p.knots[c.p.knots.length - 1].points, q = hover.hint === 'close' ? anchor(c.p, 0) : hover.e;
    strokeOutline(g, v, [{ open: true, fillRule: 'non-zero', knots: [knot(l[2], l[3], l[2], l[3], l[4], l[5]), knot(q.x, q.y)] }], '#1a8cff88');
  },
};
