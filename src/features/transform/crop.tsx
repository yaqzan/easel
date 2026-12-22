import cropIcon from 'lucide-static/icons/crop.svg?raw';
import levelIcon from 'lucide-static/icons/ruler.svg?raw';
import swapIcon from 'lucide-static/icons/arrow-left-right.svg?raw';
import perspIcon from 'lucide-static/icons/scan.svg?raw';
import { signal } from '@preact/signals';
import type { Session } from '../../app/session';
import { bg, notify, persisted, session } from '../../app/state';
import { modal, redrawOverlay, registerOverlay, registerTool, toolId, type ToolEvent, type ViewXform } from '../../app/tools';
import { xform } from '../../app/view';
import { corners, invert, mul, rectToQuad, rotation, scaling, translation, type Mat3, type Point } from '../../core/geom';
import type { Doc } from '../../core/model';
import { Btn, Check, Num, Sel } from '../../ui/kit';
import { applyCanvas, hasText, sizeProblem } from './doc';
import { arrowCursor, handle, inside, near, outline, pill, segment } from './draw';
import { mid } from './matrix';
import { snapPoint, targets, type Targets } from './snap';

/** The crop box: centre, size and clockwise angle in document space. */
interface Box { x: number; y: number; w: number; h: number; a: number }
interface State { s: Session; doc: Doc; box: Box; /** Differs from "the whole canvas". */ touched: boolean; /** null = untouched. */ undo: (Box | null)[] }
const state = signal<State | null>(null);

type Preset = 'free' | 'size' | 'original' | '1:1' | '4:5' | '5:7' | '2:3' | '16:9';
const PRESETS: readonly ([Preset, string] | null)[] = [['free', 'Ratio'], ['size', 'W x H x Resolution'], null, ['original', 'Original Ratio'], ['1:1', '1 : 1 (Square)'], ['4:5', '4 : 5 (8 : 10)'], ['5:7', '5 : 7'], ['2:3', '2 : 3 (4 : 6)'], ['16:9', '16 : 9']];
const preset = signal<Preset>('free'), want = signal({ w: 0, h: 0 }), res = signal(0), straighten = signal(false);
const remove = persisted('crop.delete', true), guide = persisted<'thirds' | 'grid' | 'diagonal' | 'golden' | 'none'>('crop.guide', 'thirds');
const ratio = () => (want.peek().w > 0 && want.peek().h > 0 ? want.peek().w / want.peek().h : 0);

const whole = (d: Doc): Box => ({ x: d.width / 2, y: d.height / 2, w: d.width, h: d.height, a: 0 });
const out = (b: Box, x: number, y: number): Point => { const c = Math.cos(b.a), s = Math.sin(b.a); return { x: b.x + x * c - y * s, y: b.y + x * s + y * c }; };
const local = (b: Box, p: Point): Point => { const c = Math.cos(b.a), s = Math.sin(b.a), x = p.x - b.x, y = p.y - b.y; return { x: x * c + y * s, y: -x * s + y * c }; };
const quad = (b: Box): Point[] => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => out(b, (x * b.w) / 2, (y * b.h) / 2));
const handles = (q: readonly Point[]): Point[] => [...q, ...q.map((p, i) => mid(p, q[(i + 1) % 4]))];

/** Current state, started over whenever the document changed underneath it. */
function current(s: Session): State {
  const st = state.peek(), d = s.committed.peek();
  if (st && st.s === s && st.doc === d) return st;
  const next: State = { s, doc: d, box: whole(d), touched: false, undo: [] };
  state.value = next;
  if (modal.peek()?.name === 'crop') modal.value = null;
  return next;
}
function set(s: Session, box: Box): void {
  const st = current(s);
  state.value = { ...st, box, touched: true };
  modal.value ??= { name: 'crop', commit, cancel: reset, undo, autoCommit: true, Options };
  redrawOverlay();
}
const mark = (s: Session) => { const st = current(s); st.undo.push(st.touched ? st.box : null); };
function undo(): void { const st = state.peek(), b = st?.undo.pop(); if (st && b) set(st.s, b); else if (st && b === null) reset(); }
function reset(): void { drag = null; state.value = null; if (modal.peek()?.name === 'crop') modal.value = null; const s = session.peek(); if (s) current(s); redrawOverlay(); }

/** Biggest box of ratio r inside b, same centre. */
const fitRatio = (b: Box, r: number): Box => { const w = Math.min(b.w, b.h * r); return { ...b, w: Math.max(1, Math.round(w)), h: Math.max(1, Math.round(w / r)) }; };
function choose(p: Preset): void {
  const s = session.peek(), d = s?.committed.peek();
  if (!s || !d) return;
  preset.value = p;
  const [w, h] = p === 'free' ? [0, 0] : p === 'original' ? [d.width, d.height] : p === 'size' ? [d.width, d.height] : p.split(':').map(Number);
  want.value = { w, h };
  if (p === 'size' && !res.peek()) res.value = d.ppi;
  applyRatio();
}
function applyRatio(): void {
  const s = session.peek(), r = ratio();
  if (!s || !r) return;
  const st = current(s);
  mark(s); set(s, fitRatio(st.touched ? st.box : whole(st.doc), r));
}

async function commit(): Promise<void> {
  const st = state.peek();
  if (!st) return;
  const { s, box: b, doc: d } = st, size = preset.peek() === 'size' && ratio() > 0;
  const w = size ? Math.round(want.peek().w) : Math.max(1, Math.round(b.w)), h = size ? Math.round(want.peek().h) : Math.max(1, Math.round(b.h)), bad = sizeProblem(w, h);
  if (bad) { notify(bad); return; }
  // Whole-pixel boxes stay on the pixel grid, so nothing gets resampled unless it has to be.
  const turn = b.a ? mul(translation(b.w / 2, b.h / 2), mul(rotation(-b.a), translation(-b.x, -b.y))) : translation(-Math.round(b.x - b.w / 2), -Math.round(b.y - b.h / 2));
  reset();
  await applyCanvas(s, 'Crop', size ? mul(scaling(w / b.w, h / b.h), turn) : turn, w, h, { crop: remove.peek(), deselect: true, extend: bg.peek(), ppi: size ? res.peek() || d.ppi : undefined, q: size && w < b.w ? 'lanczos' : 'bicubic' });
}

// ---- pointer -------------------------------------------------------------------------------------

type Grab = { on: 'handle'; i: number } | { on: 'inside' | 'rotate' | 'new' | 'level'; i: -1 };
interface Drag { g: Grab; b: Box; from: ToolEvent; last: ToolEvent; snap: Targets; moved: boolean; r: number }
let drag: Drag | null = null, cursor = 'crosshair';
function hot(st: State, v: ViewXform, e: ToolEvent): Grab {
  const p = { x: e.sx, y: e.sy }, q = quad(st.box).map(c => v.toScreen(c.x, c.y));
  if (straighten.peek() || e.ctrl) return { on: 'level', i: -1 };
  const h = handles(q);
  for (let i = 0; i < 8; i++) if (near(h[i], p, i < 4 ? 10 : 8)) return { on: 'handle', i };
  // Sides can be grabbed anywhere along their length.
  for (let i = 0; i < 4; i++) { const a = q[i], b = q[(i + 1) % 4], l = Math.hypot(b.x - a.x, b.y - a.y) || 1, t = ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / l; if (t > 0 && t < l && Math.abs((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / l < 5) return { on: 'handle', i: i + 4 }; }
  return { on: inside(p, q) ? (st.touched ? 'inside' : 'new') : 'rotate', i: -1 };
}
function point(st: State, v: ViewXform, e: ToolEvent): string {
  const g = hot(st, v, e), rot = st.box.a + v.rot;
  if (g.on === 'inside') return 'move';
  if (g.on === 'rotate') { const c = v.toScreen(st.box.x, st.box.y); return arrowCursor(Math.atan2(e.sy - c.y, e.sx - c.x) + Math.PI / 2, true); }
  if (g.on !== 'handle') return 'crosshair';
  return arrowCursor(rot + [1, 3, 1, 3, 2, 0, 2, 0][g.i] * Math.PI / 4);
}
/** Resize from a handle; `anchor` stays put (or the centre with Alt). */
function resize(b: Box, i: number, to: Point, r: number, alt: boolean): Box {
  const sx = [-1, 1, 1, -1, 0, 1, 0, -1][i], sy = [-1, -1, 1, 1, -1, 0, 1, 0][i], p = local(b, to), ax = alt ? 0 : (-sx * b.w) / 2, ay = alt ? 0 : (-sy * b.h) / 2, k = alt ? 2 : 1;
  let w = sx ? Math.abs(p.x - ax) * k : b.w, h = sy ? Math.abs(p.y - ay) * k : b.h;
  if (r) { if (sx && sy) { if (w / h > r) h = w / r; else w = h * r; } else if (sx) h = w / r; else w = h * r; }
  if (!b.a) { w = Math.round(w); h = Math.round(h); }
  w = Math.max(1, w); h = Math.max(1, h);
  const dx = Math.sign(p.x - ax) || sx, dy = Math.sign(p.y - ay) || sy;
  const c = out(b, alt || !sx ? 0 : ax + (dx * w) / 2, alt || !sy ? 0 : ay + (dy * h) / 2);
  return { x: c.x, y: c.y, w, h, a: b.a };
}
function dragTo(e: ToolEvent, s: Session): void {
  const d = drag;
  if (!d) return;
  d.last = e;
  if (!d.moved && Math.hypot(e.sx - d.from.sx, e.sy - d.from.sy) < 3) return;
  if (!d.moved) { d.moved = true; if (d.g.on !== 'level') mark(s); }
  const { b, from } = d, scale = xform(s.view.peek()).scale;
  const stick = (p: Point): Point => { if (b.a || e.ctrl) return p; const q = snapPoint(p, d.snap, scale).p; return { x: Math.round(q.x), y: Math.round(q.y) }; };
  switch (d.g.on) {
    case 'level': redrawOverlay(); return;
    case 'handle': { const g = handles(quad(b))[d.g.i]; set(s, resize(b, d.g.i, stick({ x: g.x + e.x - from.x, y: g.y + e.y - from.y }), d.r || (e.shift ? b.w / b.h : 0), e.alt)); return; }
    case 'new': {
      const p = stick({ x: from.x, y: from.y }), q = stick({ x: e.x, y: e.y });
      set(s, resize({ x: p.x, y: p.y, w: 0, h: 0, a: 0 }, 2, q, d.r || (e.shift ? 1 : 0), e.alt)); return;
    }
    case 'inside': {
      let dx = Math.round(e.x - from.x), dy = Math.round(e.y - from.y);
      if (e.shift) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
      set(s, { ...b, x: b.x + dx, y: b.y + dy }); return;
    }
    case 'rotate': {
      let a = b.a + Math.atan2(e.y - b.y, e.x - b.x) - Math.atan2(from.y - b.y, from.x - b.x);
      a = Math.atan2(Math.sin(a), Math.cos(a));
      if (e.shift) a = Math.round(a / (Math.PI / 12)) * (Math.PI / 12);
      set(s, { ...b, a: Math.abs(a) < 1e-4 ? 0 : a });
    }
  }
}
/** Turn the box so the drawn line becomes level or plumb, and shrink it to stay inside the picture. */
function level(s: Session, a: Point, b: Point): void {
  const st = current(s), d = st.doc, raw = Math.atan2(b.y - a.y, b.x - a.x), t = raw - Math.round(raw / (Math.PI / 2)) * (Math.PI / 2);
  mark(s);
  const box = st.touched ? st.box : whole(d), c = Math.abs(Math.cos(t)), k = Math.abs(Math.sin(t)), r = ratio() || box.w / box.h;
  // Largest box of this shape, turned by t, that fits the canvas around its centre.
  const h = Math.min(d.width / (r * c + k), d.height / (r * k + c));
  set(s, { x: d.width / 2, y: d.height / 2, w: Math.floor(h * r), h: Math.floor(h), a: t });
  straighten.value = false;
}

registerTool({
  id: 'crop', name: 'Crop Tool', group: 'crop', icon: cropIcon, cursor: () => cursor, Options,
  activate(s) {
    state.value = null;
    const st = current(s), r = st.doc.selection?.bounds();
    if (r) set(s, { x: r.x + r.w / 2, y: r.y + r.h / 2, w: r.w, h: r.h, a: 0 });
    else if (ratio()) applyRatio();
  },
  deactivate() { drag = null; state.value = null; straighten.value = false; if (modal.peek()?.name === 'crop') modal.value = null; },
  hover(e, s) { cursor = point(current(s), xform(s.view.peek()), e); },
  down(e, s) {
    if (e.button) return;
    const st = current(s), g = hot(st, xform(s.view.peek()), e);
    if (g.on === 'inside' && e.clicks === 2) { void commit(); return; }
    drag = { g, b: st.box, from: e, last: e, snap: targets(st.doc, xform(s.view.peek()).scale), moved: false, r: ratio() };
  },
  move: dragTo,
  up(e, s) {
    const d = drag;
    dragTo(e, s);
    drag = null;
    if (d?.moved && d.g.on === 'level') level(s, d.from, e);
    // A click outside the box applies it.
    if (d && !d.moved && d.g.on === 'rotate' && state.peek()?.touched) void commit();
    redrawOverlay();
  },
  cancel() { if (drag?.moved && drag.g.on !== 'level') undo(); drag = null; },
  key(e, s) {
    const d = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[e.key], n = e.shiftKey ? 10 : 1;
    if (d && state.peek()?.touched) { mark(s); const { box } = state.peek()!; set(s, { ...box, x: box.x + d[0] * n, y: box.y + d[1] * n }); return true; }
    // Swap portrait and landscape.
    if (e.code === 'KeyX' && !e.ctrlKey && !e.altKey) { swap(); return true; }
    return false;
  },
});
function swap(): void {
  const s = session.peek();
  if (ratio()) { want.value = { w: want.peek().h, h: want.peek().w }; applyRatio(); return; }
  if (s) { const { box: b } = current(s); mark(s); set(s, { ...b, w: b.h, h: b.w }); }
}

function shade(g: CanvasRenderingContext2D, v: ViewXform, q: readonly Point[], strong: boolean): void {
  g.fillStyle = strong ? '#000a' : '#0006'; g.beginPath(); g.rect(0, 0, v.w, v.h);
  q.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y))); g.closePath(); g.fill('evenodd');
}
/** Thin guide line that shows on light and dark pictures. */
function rule(g: CanvasRenderingContext2D, a: Point, b: Point): void { segment(g, a, b, '#0004', 3); segment(g, a, b, '#ffffffb0'); }
/** Composition lines at fractions across a quad. */
function rules(g: CanvasRenderingContext2D, q: readonly Point[], at: readonly number[]): void {
  const on = (a: Point, b: Point, t: number) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  for (const t of at) for (const [a, b] of [[on(q[0], q[1], t), on(q[3], q[2], t)], [on(q[0], q[3], t), on(q[1], q[2], t)]]) rule(g, a, b);
}
/** Corner brackets and side bars, like a crop frame rather than a transform box. */
function frame(g: CanvasRenderingContext2D, q: readonly Point[]): void {
  for (const [color, width] of [['#000a', 5], ['#fff', 3]] as const) {
    g.strokeStyle = color; g.lineWidth = width; g.beginPath();
    q.forEach((p, i) => {
      const n = q[(i + 1) % 4], m = q[(i + 3) % 4], to = (a: Point, l: number) => { const d = Math.hypot(a.x - p.x, a.y - p.y) || 1, k = Math.min(l, d / 3) / d; return { x: p.x + (a.x - p.x) * k, y: p.y + (a.y - p.y) * k }; }, a = to(n, 16), b = to(m, 16);
      g.moveTo(a.x, a.y); g.lineTo(p.x, p.y); g.lineTo(b.x, b.y);
      const c = mid(p, n), d = Math.hypot(n.x - p.x, n.y - p.y) || 1, k = Math.min(9, d / 6) / d;
      g.moveTo(c.x - (n.x - p.x) * k, c.y - (n.y - p.y) * k); g.lineTo(c.x + (n.x - p.x) * k, c.y + (n.y - p.y) * k);
    });
    g.stroke();
  }
}
registerOverlay(51, (g, v, s) => {
  if (toolId.peek() !== 'crop') return;
  const st = current(s), q = quad(st.box).map(p => v.toScreen(p.x, p.y));
  if (st.touched) shade(g, v, q, !drag?.moved);
  outline(g, q);
  if (st.touched || drag) {
    const k = guide.peek();
    if (k === 'thirds') rules(g, q, [1 / 3, 2 / 3]); else if (k === 'grid') rules(g, q, Array.from({ length: 9 }, (_, i) => (i + 1) / 10)); else if (k === 'golden') rules(g, q, [0.382, 0.618]);
    else if (k === 'diagonal') { rule(g, q[0], q[2]); rule(g, q[1], q[3]); }
  }
  frame(g, q);
  if (!drag?.moved) return;
  const { last, g: grab, from } = drag, b = st.box;
  if (grab.on === 'level') { const a = v.toScreen(from.x, from.y); segment(g, a, { x: last.sx, y: last.sy }, '#000a', 3); segment(g, a, { x: last.sx, y: last.sy }, '#fff'); return; }
  pill(g, v, last.sx + 16, last.sy + 18, grab.on === 'rotate' ? [`${((b.a * 180) / Math.PI).toFixed(1)}\u00b0`] : grab.on === 'inside' ? [`X ${Math.round(b.x - b.w / 2)} px`, `Y ${Math.round(b.y - b.h / 2)} px`] : [`W ${Math.round(b.w)} px`, `H ${Math.round(b.h)} px`]);
});

function Options() {
  const st = state.value, p = preset.value, w = want.value, size = p === 'size';
  const num = (k: 'w' | 'h') => <Num label={k === 'w' ? 'W:' : 'H:'} value={w[k]} unit={size ? ' px' : ''} step={size ? 1 : 0.01} min={0} width={size ? 64 : 48} title={k === 'w' ? 'Width' : 'Height'} onInput={v => { want.value = { ...want.peek(), [k]: v }; if (!size && p !== 'free') preset.value = 'free'; }} onCommit={applyRatio} />;
  return <>
    <Sel value={p} options={PRESETS} onChange={choose} title="Aspect ratio" />
    {num('w')}<Btn icon={swapIcon} title="Swap width and height (X)" onClick={swap} />{num('h')}
    {size && <Num label="Resolution:" value={res.value} unit=" ppi" min={1} max={9999} width={62} onInput={v => { res.value = v; }} />}
    <Btn disabled={!w.w && !w.h} onClick={() => { preset.value = 'free'; want.value = { w: 0, h: 0 }; }}>Clear</Btn>
    <Btn icon={levelIcon} active={straighten.value} title="Draw a line along something that should be level or upright" onClick={() => { straighten.value = !straighten.peek(); }}>Straighten</Btn>
    <Sel label="Overlay:" value={guide.value} options={[['thirds', 'Rule of Thirds'], ['grid', 'Grid'], ['diagonal', 'Diagonal'], ['golden', 'Golden Ratio'], ['none', 'None']]} onChange={v => { guide.value = v; redrawOverlay(); }} />
    <Check checked={remove.value} onChange={v => { remove.value = v; }} title="Off keeps what lies outside the new canvas, so you can move it back in">Delete Cropped Pixels</Check>
    {st?.touched && <Btn title="Start over" onClick={reset}>Reset</Btn>}
  </>;
}

// ---- perspective crop ----------------------------------------------------------------------------

const corner = signal<{ s: Session; doc: Doc; q: Point[] } | null>(null);
let pull: { i: number; q: Point[]; from: ToolEvent } | null = null, pcursor = 'crosshair';
const showGrid = signal(true);
const pstate = (s: Session) => { const c = corner.peek(); return c && c.s === s && c.doc === s.committed.peek() ? c : null; };
const setQuad = (s: Session, q: Point[]) => { corner.value = { s, doc: s.committed.peek(), q }; modal.value ??= { name: 'perspective-crop', commit: straightenQuad, cancel: clearQuad, autoCommit: true, Options: QuadOptions }; redrawOverlay(); };
function clearQuad(): void { corner.value = null; pull = null; if (modal.peek()?.name === 'perspective-crop') modal.value = null; redrawOverlay(); }
const convex = (q: readonly Point[]) => { const k = q.map((a, i) => { const b = q[(i + 1) % 4], c = q[(i + 2) % 4]; return (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x); }); return k.every(v => v > 1) || k.every(v => v < -1); };
async function straightenQuad(): Promise<void> {
  const c = corner.peek();
  if (!c) return;
  const [a, b, d, e] = c.q, len = (p: Point, q: Point) => Math.hypot(p.x - q.x, p.y - q.y);
  const w = Math.max(1, Math.round(Math.max(len(a, b), len(e, d)))), h = Math.max(1, Math.round(Math.max(len(a, e), len(b, d)))), m = rectToQuad({ x: 0, y: 0, w, h }, c.q), inv = m && invert(m);
  clearQuad();
  if (!inv) { notify('That shape is too flat to straighten.'); return; }
  if (hasText(c.doc.layers)) notify('Text layers were turned into pixels to follow the new perspective.');
  await applyCanvas(c.s, 'Perspective Crop', inv.map(v => v / inv[8]) as unknown as Mat3, w, h, { crop: true, deselect: true, extend: bg.peek() });
}
const QuadOptions = () => <><Check checked={showGrid.value} onChange={v => { showGrid.value = v; redrawOverlay(); }}>Show Grid</Check><span class="k-label">{corner.value ? 'Drag the corners onto something that should be a rectangle, then press Enter.' : 'Drag a box around the area to straighten.'}</span></>;
registerTool({
  id: 'perspective-crop', name: 'Perspective Crop Tool', group: 'crop', icon: perspIcon, cursor: () => pcursor, Options: QuadOptions,
  deactivate: clearQuad,
  hover(e, s) { const c = pstate(s), v = xform(s.view.peek()); pcursor = c && handles(c.q).some(p => near(v.toScreen(p.x, p.y), { x: e.sx, y: e.sy }, 9)) ? 'move' : 'crosshair'; },
  down(e, s) {
    if (e.button) return;
    const c = pstate(s), v = xform(s.view.peek()), p = { x: e.sx, y: e.sy };
    if (!c) { pull = { i: -1, q: [], from: e }; return; }
    const i = handles(c.q).findIndex(h => near(v.toScreen(h.x, h.y), p, 9)), hit = i >= 0 ? i : inside(p, c.q.map(k => v.toScreen(k.x, k.y))) ? 8 : -2;
    if (hit === 8 && e.clicks === 2) { void straightenQuad(); return; }
    if (hit > -2) pull = { i: hit, q: c.q, from: e };
  },
  move(e, s) {
    if (!pull) return;
    const { i, q, from } = pull, dx = e.x - from.x, dy = e.y - from.y;
    if (i < 0) { if (Math.abs(dx) > 2 && Math.abs(dy) > 2) setQuad(s, corners({ x: Math.min(from.x, e.x), y: Math.min(from.y, e.y), w: Math.abs(dx), h: Math.abs(dy) })); return; }
    const next = q.map((p, k) => (i === 8 || k === i || (i >= 4 && (k === i - 4 || k === (i - 3) % 4)) ? { x: p.x + dx, y: p.y + dy } : p));
    if (convex(next)) setQuad(s, next);
  },
  up() { pull = null; }, cancel() { pull = null; },
});
registerOverlay(51, (g, v, s) => {
  const c = toolId.peek() === 'perspective-crop' ? pstate(s) : null;
  if (!c) return;
  const q = c.q.map(p => v.toScreen(p.x, p.y));
  shade(g, v, q, !pull);
  if (showGrid.peek()) {
    const m = rectToQuad({ x: 0, y: 0, w: 1, h: 1 }, c.q);
    // Even steps in the straightened result, so the grid shows the perspective.
    if (m) for (let i = 1; i < 8; i++) for (const [a, b] of [[[i / 8, 0], [i / 8, 1]], [[0, i / 8], [1, i / 8]]]) {
      const at = ([x, y]: number[]) => { const w = m[6] * x + m[7] * y + m[8]; return v.toScreen((m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w); };
      rule(g, at(a), at(b));
    }
  }
  outline(g, q); handles(q).forEach(p => handle(g, p));
});
