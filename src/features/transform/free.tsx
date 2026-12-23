// The icon set names these after the mirror line, not the direction.
import flipHIcon from 'lucide-static/icons/flip-vertical-2.svg?raw';
import flipVIcon from 'lucide-static/icons/flip-horizontal-2.svg?raw';
import linkIcon from 'lucide-static/icons/link-2.svg?raw';
import ccwIcon from 'lucide-static/icons/rotate-ccw.svg?raw';
import cwIcon from 'lucide-static/icons/rotate-cw.svg?raw';
import scalingIcon from 'lucide-static/icons/scaling.svg?raw';
import { batch, signal } from '@preact/signals';
import { implement } from '../../app/commands';
import type { Session } from '../../app/session';
import { notify, persisted, session, showExtras, withBusy } from '../../app/state';
import { borrowed, getTool, modal, redrawOverlay, registerOverlay, registerTool, toolId, type ToolEvent, type ViewXform } from '../../app/tools';
import { xform } from '../../app/view';
import { apply, boundsOfTransformed, contains, corners, IDENTITY, invert, mul, rectOfPoints, rotation, scaling, translation, type Mat3, type Point, type Rect } from '../../core/geom';
import { activeLayer, activeLayers, docRect, groupLayer, mapLayers, rasterLayer, setImage, walk, type Doc, type Layer, type RasterLayer } from '../../core/model';
import { transformImage, type Interpolation } from '../../core/resample';
import type { TileImage } from '../../core/tiles';
import { transformPreview } from '../../render';
import { Btn, Check, Num, Sel } from '../../ui/kit';
import { alone } from './doc';
import { arrowCursor, constrain45, crosshair, handle, inside, near, outline, pill } from './draw';
import { floatDoc, lift, moveMaskPixels, pasteOver, remember, visibleIn } from './float';
import { isBackground } from '../layers/ops';
import { join, lockReason, rebase, replaceLayers, setMask, transformBounds, transformLayers } from './layers';
import { bend, full, handlePoints, isIdentity, mirrored, moved, moveRef, params, projective, refDoc, rotated, scaled, start, withParams, type Bend, type Params, type Shape } from './matrix';
import { transformImages, warm } from './pool';
import { drawHits, snapMove, snapPoint, targets, type Hit, type Targets } from './snap';

type Mode = 'free' | 'scale' | 'rotate' | 'skew' | 'distort' | 'perspective';
const MODES: readonly [Mode, string][] = [['free', 'Free Transform'], ['scale', 'Scale'], ['rotate', 'Rotate'], ['skew', 'Skew'], ['distort', 'Distort'], ['perspective', 'Perspective']];
const interp = persisted<Interpolation>('transform.interp', 'bicubic'), linked = persisted('transform.link', true);
/** Hidden by default: it sits exactly where people grab a box to move it. */
const showRef = persisted('transform.ref', false);

// ---- what gets transformed -----------------------------------------------------------------------

interface Target {
  ids: number[];
  box: Rect;
  /** Text can't be bent, only scaled, rotated and skewed. */
  text: boolean;
  /** Document to show meanwhile (with these layers driven by the GPU), or a slow redraw for the odd cases. */
  stage?: { doc: Doc; matrices(m: Mat3): ReadonlyMap<number, Mat3> };
  redraw?(m: Mat3): Doc;
  build(m: Mat3, q: Interpolation): Promise<Doc>;
}
const one = async (img: TileImage, m: Mat3, q: Interpolation) => (await transformImages([{ img, m, q }]))[0];
const orNone = (sel: TileImage, d: Doc) => { const c = sel.crop(docRect(d)); return c.bounds() ? c : null; };

function target(s: Session): Target | string {
  const d = s.committed.peek(), l = activeLayer(d), ls = activeLayers(d), sel = d.selection;
  if (s.quickMask.peek()) {
    const box = sel?.bounds();
    if (!sel || !box) return 'The quick mask is empty.';
    return { ids: [], box, text: false, redraw: m => ({ ...d, selection: transformImage(sel, m, 'nearest') }), build: async (m, q) => ({ ...d, selection: orNone(await one(sel, m, q), d) }) };
  }
  if (!l) return 'Select a layer first.';
  if (s.editMask.peek() && l.mask && ls.length === 1 && (sel || !l.mask.linked)) {
    const mask = l.mask.image, box = (sel ?? mask).bounds(), why = lockReason(d, [l]);
    if (why) return why;
    if (!box) return 'This mask is one flat value, so there is nothing to transform.';
    if (sel) {
      const at = (m: Mat3, q: Interpolation) => ({ ...setMask(d, l.id, { image: moveMaskPixels(mask, sel, i => transformImage(i, m, q)) }), selection: orNone(transformImage(sel, m, q), d) });
      return { ids: [l.id], box, text: false, redraw: m => at(m, 'nearest'), build: async (m, q) => at(m, q) };
    }
    const build = async (m: Mat3, q: Interpolation) => setMask(d, l.id, { image: await one(mask, m, q) });
    if (l.kind === 'adjustment') return { ids: [l.id], box, text: false, build, stage: { doc: setMask(d, l.id, { linked: true }), matrices: m => new Map([[l.id, m]]) } };
    if (l.kind === 'group') return { ids: [l.id], box, text: false, build, redraw: m => setMask(d, l.id, { image: transformImage(mask, m, 'nearest') }) };
    // The renderer moves a layer and its linked mask together, so lend the mask to a group around the layer.
    const inner = { ...l, mask: null, vectorMask: null, effects: null, opacity: 1, fill: 1, blend: 'normal', clip: false, id: rasterLayer('').id } as Layer;
    const { kind: _, image: __, psd: ___, ...look } = l as RasterLayer, g = { ...groupLayer(l.name, [inner]), ...look, mask: { ...l.mask, linked: true }, vectorMask: null, open: false };
    return { ids: [l.id], box, text: false, build, stage: { doc: { ...d, layers: mapLayers(d.layers, l.id, () => g) }, matrices: m => new Map([[l.id, m], [inner.id, IDENTITY]]) } };
  }
  if (sel && ls.length === 1 && l.kind === 'raster') {
    if (!l.visible) return `"${l.name}" is hidden.`;
    if (l.lockPixels || (l.lockPosition && !isBackground(d, l))) return `"${l.name}" is locked.`;
    if (!visibleIn(l.image, sel)) return 'The selected area is empty on this layer.';
    const f = lift(d, l), box = f.image.bounds();
    if (!box) return 'The selected area is empty on this layer.';
    const piece = rasterLayer(l.name, f.image);
    return {
      ids: [l.id], box, text: false, stage: { doc: { ...floatDoc(d, l, f, piece), selection: null }, matrices: m => new Map([[piece.id, m]]) },
      async build(m, q) {
        const [image, area] = await transformImages([{ img: f.image, m, q }, { img: sel, m, q }]), selection = orNone(area, d);
        const next = { ...setImage(d, l.id, pasteOver(f.hole, image, l.lockAlpha)), selection };
        if (selection) remember(next, l.id, { hole: f.hole, image }, selection);
        return next;
      },
    };
  }
  const why = lockReason(d, ls);
  if (why) return why;
  const box = ls.reduce<Rect | null>((r, x) => join(r, transformBounds(x)), null);
  if (!box) return ls.length > 1 ? 'The selected layers are empty.' : `"${l.name}" is empty, so there is nothing to transform.`;
  let text = false;
  walk(ls, x => { text ||= x.kind === 'text'; });
  return { ids: ls.map(x => x.id), box, text, stage: { doc: d, matrices: m => new Map(ls.map(x => [x.id, m])) }, build: async (m, q) => replaceLayers(d, await transformLayers(ls, m, q)) };
}
const BIG = 3e6;
const slowly = <T,>(box: Rect, m: Mat3, fn: () => Promise<T>) => { const o = boundsOfTransformed(m, box); return Math.max(box.w * box.h, o.w * o.h) > BIG ? withBusy('Transforming', fn) : fn(); };

// ---- the modal session ---------------------------------------------------------------------------

interface Live { s: Session; base: Doc; /** Place in history it started from. */ at: number; t: Target; mode: Mode; back: string; undo: Shape[]; busy: boolean; editing: boolean }
const live = signal<Live | null>(null), shape = signal<Shape | null>(null), mode = signal<Mode>('free');
/** For Transform Again: the matrix with the reference point at the origin. */
let again: { n: Mat3; ref: Point; rel: Point; ids: string; doc: WeakRef<Doc>; label: string } | null = null;
const noteAgain = (m: Mat3, ref: Point, box: Rect, ids: number[], doc: Doc, label: string) => {
  again = { n: mul(translation(-ref.x, -ref.y), mul(m, translation(ref.x, ref.y))), ref: apply(m, ref.x, ref.y), rel: { x: (ref.x - box.x) / box.w, y: (ref.y - box.y) / box.h }, ids: ids.join(), doc: new WeakRef(doc), label };
};

let redrawQueued = false;
function show(t: Shape): void {
  const l = live.peek();
  if (!l) return;
  shape.value = t;
  if (l.t.stage) transformPreview.value = l.t.stage.matrices(full(t));
  else if (!redrawQueued) { redrawQueued = true; requestAnimationFrame(() => { redrawQueued = false; const x = live.peek(); if (x === l && !x.busy && shape.peek()) l.s.preview(l.t.redraw!(full(shape.peek()!))); }); }
  redrawOverlay();
}
function begin(s: Session, m: Mode): boolean {
  if (live.peek() || modal.peek()) return false;
  const t = target(s);
  if (typeof t === 'string') { notify(t); return false; }
  if (t.text && (m === 'distort' || m === 'perspective')) { notify('Text can be scaled, rotated and skewed, but not bent. Rasterize it first (Layer > Rasterize Layer).'); return false; }
  const back = toolId.peek();
  warm();
  getTool(back)?.deactivate?.(s);
  batch(() => {
    // Ctrl still down from Ctrl+T has brought up the move tool, but from here on it belongs to the handles.
    borrowed.value = null;
    live.value = { s, base: s.committed.peek(), at: s.index.peek(), t, mode: m, back, undo: [], busy: false, editing: false };
    mode.value = m; toolId.value = TOOL;
    if (t.stage && t.stage.doc !== s.committed.peek()) s.preview(t.stage.doc);
    show(start(t.box));
    modal.value = { name: 'transform', commit, cancel: () => finish(null), undo: back1, autoCommit: true, Options };
  });
  return true;
}
/** Leave the session; `then` runs in the same frame so nothing flickers. */
function finish(then: (() => void) | null): void {
  const l = live.peek();
  if (!l) return;
  const stay = toolId.peek() === TOOL;
  batch(() => {
    l.s.preview(null); transformPreview.value = null; live.value = null; shape.value = null; modal.value = null; drag = null; cursor = 'default';
    then?.();
    if (stay) toolId.value = l.back;
  });
  const now = session.peek();
  if (stay && now) getTool(l.back)?.activate?.(now);
}
async function commit(): Promise<void> {
  const l = live.peek(), t = shape.peek();
  if (!l || !t || l.busy) return;
  const m = full(t);
  if (isIdentity(m)) { finish(null); return; }
  l.busy = true; drag = null;
  try {
    const next = await alone('transform', () => slowly(l.t.box, m, () => l.t.build(m, interp.peek())));
    if (live.peek() !== l) return;
    if (l.s.index.peek() < l.at) { finish(null); notify('The transform was dropped, because you went back to an earlier state.'); return; }
    // The click that applied it may also have picked another layer.
    const doc = rebase(l.base, l.s.committed.peek(), next), label = MODES.find(x => x[0] === l.mode)![1];
    const r = refDoc(t);
    noteAgain(m, apply(invert(m)!, r.x, r.y), l.t.box, l.t.ids, doc, label);
    finish(() => l.s.commit(label, doc));
  } catch (e) { finish(null); notify(`The transform failed: ${(e as Error).message}`, 'error'); }
}
function back1(): void { const l = live.peek(), t = l?.undo.pop(); if (t) show(t); }
const mark = () => { const l = live.peek(); if (l && shape.peek()) { l.undo.push(shape.peek()!); if (l.undo.length > 100) l.undo.shift(); } };
const edit = (fn: (t: Shape) => Shape) => { const l = live.peek(); if (l && !l.busy) { mark(); show(fn(shape.peek()!)); } };

// ---- pointer -------------------------------------------------------------------------------------

interface Hot { on: 'handle' | 'ref' | 'inside' | 'rotate'; /** Handle number. */ i: number }
function hot(t: Shape, box: Rect, v: ViewXform, p: Point): Hot {
  const h = handlePoints(t, box).map(q => { const d = apply(t.A, q.x, q.y); return v.toScreen(d.x, d.y); });
  for (let i = 0; i < 8; i++) if (near(h[i], p, i < 4 ? 8 : 6)) return { on: 'handle', i };
  const r = refDoc(t);
  if (showRef.peek() && near(v.toScreen(r.x, r.y), p, 7) && Math.hypot(h[0].x - h[2].x, h[0].y - h[2].y) > 40) return { on: 'ref', i: -1 };
  return { on: inside(p, h.slice(0, 4)) ? 'inside' : 'rotate', i: -1 };
}
function cursorAt(t: Shape, box: Rect, v: ViewXform, p: Point, bends: boolean): string {
  const h = hot(t, box, v, p), at = (q: Point) => { const d = apply(t.A, q.x, q.y); return v.toScreen(d.x, d.y); };
  if (h.on === 'inside') return 'move';
  if (h.on === 'ref') return 'crosshair';
  const all = handlePoints(t, box).map(at), c = { x: (all[0].x + all[2].x) / 2, y: (all[0].y + all[2].y) / 2 };
  if (h.on === 'rotate') return arrowCursor(Math.atan2(p.y - c.y, p.x - c.x) + Math.PI / 2, true);
  if (bends && h.i < 4) return 'default';
  const { i } = h, q = all[i];
  // Sides point across themselves, corners along the diagonal between their two sides.
  if (i >= 4) { const a = all[i - 4], b = all[(i - 3) % 4]; return arrowCursor(Math.atan2(b.y - a.y, b.x - a.x) + (bends ? 0 : Math.PI / 2)); }
  const a = all[(i + 1) % 4], b = all[(i + 3) % 4], u = (k: Point) => { const l = Math.hypot(k.x - q.x, k.y - q.y) || 1; return { x: (k.x - q.x) / l, y: (k.y - q.y) / l }; }, ua = u(a), ub = u(b);
  return arrowCursor(Math.atan2(ua.y + ub.y, ua.x + ub.x));
}

/** Handles scale evenly. Ctrl or Shift lets width and height go their own way; both together bend the box. */
const bending = (e: { ctrl: boolean; shift: boolean }) => e.ctrl && e.shift;
interface Drag { h: Hot; t0: Shape; x: number; y: number; at: Point; grip: Point; snap: Targets; hits: Hit[]; last: ToolEvent; moved: boolean }
let drag: Drag | null = null, cursor = 'default', warned = false;
/** Upright boxes land on whole pixels and snap; turned ones have no edges to line up. */
const upright = (t: Shape) => { const [a, b, , d, e] = t.A; return !projective(t) && ((Math.abs(b) < 1e-9 && Math.abs(d) < 1e-9) || (Math.abs(a) < 1e-9 && Math.abs(e) < 1e-9)); };

function dragTo(e: ToolEvent): void {
  const l = live.peek(), g = drag;
  if (!l || !g || l.busy) return;
  g.last = e;
  if (!g.moved && Math.hypot(e.sx - g.x, e.sy - g.y) < 2) return;
  if (!g.moved) { g.moved = true; l.undo.push(g.t0); }
  const { t0, h } = g, { box } = l.t, { scale } = xform(l.s.view.peek()), free = !e.ctrl;
  let dx = e.x - g.at.x, dy = e.y - g.at.y;
  g.hits = [];
  if (h.on === 'inside') {
    if (e.shift) ({ x: dx, y: dy } = constrain45(dx, dy));
    dx = Math.round(dx); dy = Math.round(dy);
    if (free && !e.shift) ({ dx, dy, hits: g.hits } = snapMove(rectOfPoints(corners(box).map(p => apply(full(t0), p.x, p.y))), dx, dy, g.snap, scale));
    show(moved(t0, dx, dy)); return;
  }
  if (h.on === 'ref') {
    const v = xform(l.s.view.peek()), pts = handlePoints(t0, box).map(p => apply(t0.A, p.x, p.y)), stick = pts.find(p => near(v.toScreen(p.x, p.y), { x: e.sx, y: e.sy }));
    show(moveRef(t0, stick ?? { x: e.x, y: e.y })); return;
  }
  if (h.on === 'rotate') {
    const c = refDoc(t0), a0 = params(t0).angle, step = Math.PI / 12;
    let a = Math.atan2(e.y - c.y, e.x - c.x) - Math.atan2(g.at.y - c.y, g.at.x - c.x);
    if (e.shift) a = Math.round((a0 + a) / step) * step - a0;
    show(rotated(t0, a)); return;
  }
  const { i } = h, m = l.mode, corner = i < 4, bends = bending(e);
  const how: Bend | null = m === 'perspective' ? (corner ? 'perspective' : 'skew') : m === 'skew' ? 'skew' : m === 'distort' ? (corner ? 'distort' : 'skew')
    : bends ? (!corner ? 'skew' : e.alt ? 'perspective' : 'distort') : null;
  if (how) {
    const next = bend(t0, box, i, { x: dx, y: dy }, how, { straight: m === 'skew' || (e.shift && !(corner && (e.alt || (bends && m !== 'distort')))), mirror: e.alt });
    if (!next) return;
    if (l.t.text && projective(next)) { if (!warned) notify('Text can be scaled, rotated and skewed, but not bent. Rasterize it first (Layer > Rasterize Layer).'); warned = true; return; }
    show(next); return;
  }
  let to = { x: g.grip.x + dx, y: g.grip.y + dy };
  const keep = !e.ctrl && linked.peek() !== e.shift, from = apply(t0.A, ...xy(e.alt ? t0.ref : handlePoints(t0, box)[corner ? (i + 2) % 4 : 4 + ((i - 2) % 4)]));
  if (upright(t0)) {
    to = { x: Math.round(to.x), y: Math.round(to.y) };
    const s = snapPoint(to, g.snap, scale, { x: corner || g.grip.x !== refDoc(t0).x, y: corner || g.grip.y !== refDoc(t0).y });
    if (keep) {
      // Proportional: let the handle land where its diagonal crosses the line it is close to.
      const n = scaled(t0, box, i, to, { keep, centre: e.alt }), p = handlePoints(n, box)[i], at = apply(n.A, p.x, p.y), hit = snapPoint(at, g.snap, scale, { x: Math.abs(g.grip.x - from.x) > 0.5, y: Math.abs(g.grip.y - from.y) > 0.5 }), k = hit.hits[0];
      if (k) {
        const f = k.axis === 'x' ? (k.line.at - from.x) / (g.grip.x - from.x) : (k.line.at - from.y) / (g.grip.y - from.y);
        const q = { x: from.x + (g.grip.x - from.x) * f, y: from.y + (g.grip.y - from.y) * f };
        // On a wide, short box a line close by above can mean a long way sideways: that is no longer snapping.
        if (Number.isFinite(f) && Math.abs(f) > 1e-3 && Math.hypot(q.x - at.x, q.y - at.y) <= 14 / scale) { to = q; g.hits = [k]; }
      }
    } else { to = s.p; g.hits = s.hits; }
  }
  show(scaled(t0, box, i, to, { keep, centre: e.alt }));
}
const xy = (p: Point): [number, number] => [p.x, p.y];

const TOOL = 'transform-box';
const pointer = {
  down(e: ToolEvent, s: Session): void {
    const l = live.peek(), t = shape.peek();
    if (!l || !t || l.busy || l.s !== s || e.button) return;
    const h = hot(t, l.t.box, xform(s.view.peek()), { x: e.sx, y: e.sy });
    if (h.on === 'inside' && e.clicks === 2) { void commit(); return; }
    const p = h.on === 'handle' ? handlePoints(t, l.t.box)[h.i] : null, skip = new Set<number>();
    walk(l.base.layers.length ? activeLayers(l.base) : [], x => { skip.add(x.id); });
    drag = { h, t0: t, x: e.sx, y: e.sy, at: { x: e.x, y: e.y }, grip: p ? apply(t.A, p.x, p.y) : { x: e.x, y: e.y }, snap: targets(l.base, xform(s.view.peek()).scale, skip), hits: [], last: e, moved: false };
    warned = false;
  },
  move(e: ToolEvent): void { dragTo(e); if (drag) cursorFor(e); },
  up(e: ToolEvent): void {
    const g = drag;
    if (g?.moved) dragTo(e);
    drag = null; redrawOverlay();
    // A click outside the box applies it.
    if (g && !g.moved && g.h.on === 'rotate') void commit();
  },
  cancel(): void { if (drag?.moved) back1(); drag = null; },
};
const cursorFor = (e: ToolEvent) => { const l = live.peek(), t = shape.peek(); if (l && t && drag?.h.on !== 'inside') cursor = cursorAt(t, l.t.box, xform(l.s.view.peek()), { x: e.sx, y: e.sy }, bending(e)); };
/** Pressing or letting go of a key in mid-drag shows at once, not at the next move of the mouse. */
const keys = (e: KeyboardEvent) => { if (drag?.moved && ['Control', 'Meta', 'Shift', 'Alt'].includes(e.key)) dragTo({ ...drag.last, ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey, alt: e.altKey }); };
addEventListener('keydown', keys); addEventListener('keyup', keys);
registerTool({
  id: TOOL, name: 'Free Transform', group: '', icon: scalingIcon, cursor: () => cursor, ...pointer,
  hover: cursorFor,
  // Picking another tool in code keeps the work done so far.
  deactivate() { if (live.peek()) void commit(); },
  key(e) {
    const d = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[e.key], n = e.shiftKey ? 10 : 1;
    if (d && live.peek()) { edit(t => moved(t, d[0] * n, d[1] * n)); return true; }
    if (e.key === 'Escape' && drag?.moved) { pointer.cancel(); return true; }
    return false;
  },
});

/** Show Transform Controls: grabbing a handle of the active layer starts a transform with that drag. */
export function beginFrom(e: ToolEvent, s: Session): { move(e: ToolEvent, s: Session): void; up(e: ToolEvent, s: Session): void; cancel(s: Session): void } | null {
  const box = controlBox(s);
  if (!box || hot(start(box), box, xform(s.view.peek()), { x: e.sx, y: e.sy }).on !== 'handle' && !nearBox(box, e, s)) return null;
  if (!begin(s, 'free')) return null;
  pointer.down(e, s);
  return pointer;
}
export function handleCursor(e: ToolEvent, s: Session): string | null {
  const box = controlBox(s), v = xform(s.view.peek()), p = { x: e.sx, y: e.sy };
  return box && (hot(start(box), box, v, p).on === 'handle' || nearBox(box, e, s)) ? cursorAt(start(box), box, v, p, bending(e)) : null;
}
const controlBox = (s: Session) => { const d = s.committed.peek(); return d.selection || s.quickMask.peek() ? null : activeLayers(d).reduce<Rect | null>((r, l) => join(r, transformBounds(l)), null); };
/** Just outside a corner means rotate. */
function nearBox(box: Rect, e: ToolEvent, s: Session): boolean {
  const v = xform(s.view.peek());
  return !contains(box, e.x, e.y) && corners(box).some(c => { const p = v.toScreen(c.x, c.y); return Math.hypot(p.x - e.sx, p.y - e.sy) < 26; });
}

registerOverlay(51, (g, v, s) => {
  const l = live.peek(), t = shape.peek();
  if (!l || !t || l.s !== s || !showExtras.peek()) return;
  const at = (p: Point) => { const d = apply(t.A, p.x, p.y); return v.toScreen(d.x, d.y); }, h = handlePoints(t, l.t.box).map(at), r = refDoc(t);
  outline(g, h.slice(0, 4));
  h.forEach(p => handle(g, p));
  if (showRef.peek()) crosshair(g, v.toScreen(r.x, r.y));
  if (!drag?.moved) return;
  const p = params(t), { last, hits } = drag, b = l.t.box, pc = (n: number) => `${(n * 100).toFixed(1)}%`;
  drawHits(g, v, hits, rectOfPoints(corners(b).map(c => apply(full(t), c.x, c.y))), s.doc.peek());
  const o = params(drag.t0);
  const lines = drag.h.on === 'rotate' ? [`${deg(p.angle)}\u00b0`] : drag.h.on === 'inside' || drag.h.on === 'ref' ? [`\u0394X ${Math.round(p.x - o.x)} px`, `\u0394Y ${Math.round(p.y - o.y)} px`]
    : projective(t) ? [] : [`W ${Math.round(Math.abs(p.w) * b.w)} px  ${pc(p.w)}`, `H ${Math.round(Math.abs(p.h) * b.h)} px  ${pc(p.h)}`];
  if (lines.length) pill(g, v, last.sx + 16, last.sy + 18, lines);
});

// ---- options bar ---------------------------------------------------------------------------------

const deg = (r: number) => +((r * 180) / Math.PI).toFixed(2), rad = (d: number) => (d * Math.PI) / 180;
function Options() {
  const l = live.value, t = shape.value;
  if (!l || !t) return null;
  const p = params(t), h = handlePoints(t, l.t.box), centre = apply(t.Q, l.t.box.x + l.t.box.w / 2, l.t.box.y + l.t.box.h / 2);
  const nine = [h[0], h[4], h[1], h[7], centre, h[5], h[3], h[6], h[2]];
  const set = (c: Partial<Params>) => { if (l.busy) return; if (!l.editing) { mark(); l.editing = true; } show(withParams(shape.peek()!, { ...params(shape.peek()!), ...c })); };
  const size = (k: 'w' | 'h', v: number) => { const o = k === 'w' ? 'h' : 'w', n = (v || 0.01) / 100; set(linked.peek() ? { [k]: n, [o]: p[o] * (n / (p[k] || 1)) } : { [k]: n }); };
  const f = (label: string, value: number, unit: string, step: number, on: (v: number) => void, title: string) => <Num key={label} label={label} value={value} unit={unit} step={step} width={56} title={title} onInput={on} onCommit={() => { l.editing = false; }} />;
  return <>
    <Check checked={showRef.value} onChange={v => { showRef.value = v; redrawOverlay(); }} title="Show the reference point on the canvas, to drag it anywhere" />
    <span title="Reference point: what scaling and turning happen around" style={{ display: 'grid', gridTemplateColumns: 'repeat(3,7px)', gap: 1 }}>
      {nine.map((q, i) => <button key={i} type="button" tabIndex={-1} aria-label={`Reference point ${i + 1}`} onClick={() => edit(x => ({ ...x, ref: q }))}
        style={{ width: 7, height: 7, padding: 0, border: '1px solid #aaa', background: Math.hypot(q.x - t.ref.x, q.y - t.ref.y) < 1e-6 ? '#fff' : 'transparent' }} />)}
    </span>
    {f('X:', p.x, ' px', 0.5, v => set({ x: v }), 'Horizontal position of the reference point')}
    {f('Y:', p.y, ' px', 0.5, v => set({ y: v }), 'Vertical position of the reference point')}
    {f('W:', p.w * 100, '%', 0.01, v => size('w', v), 'Width')}
    <Btn icon={linkIcon} title="Maintain aspect ratio. Hold Ctrl while dragging a handle to change width and height separately" active={linked.value} onClick={() => { linked.value = !linked.peek(); }} />
    {f('H:', p.h * 100, '%', 0.01, v => size('h', v), 'Height')}
    {f('\u2220', deg(p.angle), '\u00b0', 0.01, v => set({ angle: rad(v) }), 'Rotation')}
    {f('Skew H:', deg(p.skh), '\u00b0', 0.1, v => set({ skh: rad(limit(v)) }), 'Horizontal skew')}
    {f('V:', deg(p.skv), '\u00b0', 0.1, v => set({ skv: rad(limit(v)) }), 'Vertical skew')}
    <Sel value={mode.value} options={MODES.filter(([m]) => !l.t.text || (m !== 'distort' && m !== 'perspective'))} title="What dragging a handle does" onChange={m => { mode.value = m; l.mode = m; }} />
    <Sel label="Interpolation:" value={interp.value} options={[['nearest', 'Nearest Neighbor'], ['bilinear', 'Bilinear'], ['bicubic', 'Bicubic']]} onChange={v => { interp.value = v; }} />
    <span class="k-row" style={{ gap: 2 }}>
      <Btn icon={ccwIcon} title={'Rotate 90\u00b0 counter clockwise'} onClick={() => edit(x => rotated(x, -Math.PI / 2))} /><Btn icon={cwIcon} title={'Rotate 90\u00b0 clockwise'} onClick={() => edit(x => rotated(x, Math.PI / 2))} />
      <Btn icon={flipHIcon} title="Flip horizontal" onClick={() => edit(x => mirrored(x, true))} /><Btn icon={flipVIcon} title="Flip vertical" onClick={() => edit(x => mirrored(x, false))} />
    </span>
  </>;
}
const limit = (v: number) => Math.max(-89, Math.min(89, v));

// ---- commands ------------------------------------------------------------------------------------

const hasLayer = (s: Session) => s.committed.value.active.length > 0 || s.quickMask.value;
const command = (id: Parameters<typeof implement>[0], m: Mode) => implement(id, { run: s => void begin(s, m), enabled: hasLayer });
command('edit.freeTransform', 'free'); command('edit.scale', 'scale'); command('edit.rotate', 'rotate'); command('edit.skew', 'skew'); command('edit.distort', 'distort'); command('edit.perspective', 'perspective');

async function now(s: Session, label: string, make: (box: Rect, t: Target) => { m: Mat3; ref: Point }): Promise<void> {
  const t = target(s);
  if (typeof t === 'string') { notify(t); return; }
  const base = s.committed.peek(), { m, ref } = make(t.box, t), next = await alone(label, () => slowly(t.box, m, () => t.build(m, interp.peek()))), doc = rebase(base, s.committed.peek(), next);
  noteAgain(m, ref, t.box, t.ids, doc, label);
  s.commit(label, doc);
}
const about = (f: (x: number, y: number) => Mat3) => (b: Rect) => { const ref = { x: b.x + b.w / 2, y: b.y + b.h / 2 }; return { m: f(ref.x, ref.y), ref }; };
const immediate = (id: Parameters<typeof implement>[0], label: string, f: (x: number, y: number) => Mat3) => implement(id, { run: s => now(s, label, about(f)), enabled: hasLayer });
immediate('edit.rotate180', 'Rotate 180\u00b0', (x, y) => rotation(Math.PI, x, y));
immediate('edit.rotateCW', 'Rotate 90\u00b0 Clockwise', (x, y) => rotation(Math.PI / 2, x, y));
immediate('edit.rotateCCW', 'Rotate 90\u00b0 Counter Clockwise', (x, y) => rotation(-Math.PI / 2, x, y));
immediate('edit.flipH', 'Flip Horizontal', x => scaling(-1, 1, x, 0));
immediate('edit.flipV', 'Flip Vertical', (_, y) => scaling(1, -1, 0, y));
implement('edit.transformAgain', {
  enabled: s => hasLayer(s) && !!again,
  run: s => now(s, again!.label, (b, t) => {
    // Straight after the last one, carry on around the same point; on anything else, the same spot in its box.
    const a = again!, ref = a.doc.deref() === s.committed.peek() && a.ids === t.ids.join() ? a.ref : { x: b.x + a.rel.x * b.w, y: b.y + a.rel.y * b.h };
    return { m: mul(translation(ref.x, ref.y), mul(a.n, translation(-ref.x, -ref.y))), ref };
  }),
});
