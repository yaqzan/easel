import lassoIcon from 'lucide-static/icons/lasso.svg?raw';
import magnetIcon from 'lucide-static/icons/magnet.svg?raw';
import type { Session } from '../../app/session';
import { persisted } from '../../app/state';
import { redrawOverlay, registerTool, type Tool, type ToolEvent, type ViewXform } from '../../app/tools';
import { dpr } from '../../app/view';
import { clamp, type Point } from '../../core/geom';
import { edgePath, polygonMask, type CombineMode } from '../../core/selection';
import { Check, Num } from '../../ui/kit';
import { antsState, setLive } from './ants';
import { applyShape, canvasOf, deselect, modeFor, ModeButtons, noteHover, nudge, onKeyUp, outlineCancel, outlineDown, outlineMove, outlineUp, selectCursor } from './common';
import { visibleSource } from './sample';

type Kind = 'free' | 'poly' | 'magnetic';
const opts = persisted('select.lasso', { feather: 0, antialias: true, width: 10, contrast: 10, frequency: 57 });
const set = (p: Partial<typeof opts.value>) => { opts.value = { ...opts.value, ...p }; };

/** One lasso outline in progress. The three tools share it, so Alt can switch between them mid-way. */
interface Path {
  s: Session; kind: Kind; mode: CombineMode;
  pts: Point[];
  /** How many points each placed anchor left us with, so Backspace can step back. */
  stops: number[];
  /** Where the pointer is; joined to the last point while no button is down. */
  cursor: Point;
  /** Magnetic: the live stretch from the last anchor to the pointer. */
  wire: Point[];
  down: boolean; alt: boolean; altUsed: boolean; moved: boolean; sx: number; sy: number;
}
let path: Path | null = null;
const NAMES: Record<Kind, string> = { free: 'Lasso', poly: 'Polygonal Lasso', magnetic: 'Magnetic Lasso' };

const clampTo = (s: Session, p: Point): Point => { const c = canvasOf(s); return { x: clamp(p.x, 0, c.w), y: clamp(p.y, 0, c.h) }; };
const last = (p: Path) => p.pts[p.pts.length - 1];
/** Shift locks a straight segment to 45 degree steps. */
function aim(p: Path, e: ToolEvent): Point {
  const o = last(p);
  if (!e.shift || p.kind === 'magnetic') return { x: e.x, y: e.y };
  const dx = e.x - o.x, dy = e.y - o.y, a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * Math.PI / 4, r = dx * Math.cos(a) + dy * Math.sin(a);
  return { x: o.x + r * Math.cos(a), y: o.y + r * Math.sin(a) };
}
/** Within a few screen pixels of where the outline began. */
const atStart = (p: Path, e: ToolEvent) => p.stops.length > 1 && Math.hypot(e.x - p.pts[0].x, e.y - p.pts[0].y) * p.s.view.peek().zoom < 8 * dpr();

function draw(g: CanvasRenderingContext2D, v: ViewXform): void {
  if (!path) return;
  g.beginPath();
  for (const [i, p] of [...path.pts, ...path.wire].entries()) { const q = v.toScreen(p.x, p.y); if (i) g.lineTo(q.x, q.y); else g.moveTo(q.x, q.y); }
  if (!path.wire.length) { const q = v.toScreen(path.cursor.x, path.cursor.y); g.lineTo(q.x, q.y); }
  g.lineJoin = 'round';
  g.strokeStyle = '#fff'; g.lineWidth = 2.5; g.stroke();
  g.strokeStyle = '#000'; g.lineWidth = 1; g.stroke();
  if (path.kind === 'free') return;
  for (const n of [1, ...path.stops]) { const p = path.pts[n - 1], q = v.toScreen(p.x, p.y); g.fillStyle = '#fff'; g.fillRect(q.x - 2.5, q.y - 2.5, 5, 5); g.strokeRect(q.x - 2.5, q.y - 2.5, 5, 5); }
}

function begin(kind: Kind, e: ToolEvent, s: Session): void {
  const had = !!s.committed.peek().selection, p = { x: e.x, y: e.y }, mode = modeFor(e, s);
  path = { s, kind, mode, pts: [p], stops: [1], cursor: p, wire: [], down: true, alt: e.alt, altUsed: had && e.alt, moved: false, sx: e.sx, sy: e.sy };
  antsState.hidden = mode === 'new';
  setLive({ s, draw });
}
function stop(): void { path = null; antsState.hidden = false; setLive(null); }
function finish(): void {
  const p = path!;
  if (p.kind === 'magnetic' && p.pts.length > 1) p.pts.push(...wireTo(p, p.pts[0], 0));
  stop();
  const { w, h } = canvasOf(p.s), shape = polygonMask(p.pts, w, h, opts.peek().antialias);
  if (!shape) { if (p.mode === 'new') deselect(p.s); return; }
  applyShape(p.s, shape, p.mode, opts.peek().feather, NAMES[p.kind]);
}
function anchor(p: Path, at: Point): void {
  p.pts.push(...(p.wire.length ? p.wire.slice(1) : [at]));
  p.stops.push(p.pts.length); p.wire = [];
}
function stepBack(p: Path): void {
  if (p.stops.length < 2) { stop(); return; }
  p.stops.pop(); p.pts.length = p.stops[p.stops.length - 1]; p.wire = [];
}

/** Width is in screen pixels, so it feels the same at every zoom. */
function wireTo(p: Path, to: Point, width = opts.peek().width): Point[] {
  const d = p.s.committed.peek(), step = 1 / p.s.view.peek().zoom;
  return edgePath(visibleSource(d), d.width, d.height, last(p), to, { width: width * step, contrast: opts.peek().contrast / 100, step });
}
/** Magnetic: re-route to the pointer, and pin the older part of the wire once it gets long. */
function follow(p: Path, to: Point): void {
  p.wire = wireTo(p, clampTo(p.s, to));
  const zoom = p.s.view.peek().zoom, every = 20 + (100 - opts.peek().frequency) * 1.5;
  let length = 0; for (let i = 1; i < p.wire.length; i++) length += Math.hypot(p.wire[i].x - p.wire[i - 1].x, p.wire[i].y - p.wire[i - 1].y) * zoom;
  if (length < every || p.wire.length < 6) return;
  const n = Math.floor(p.wire.length * 0.6), rest = p.wire.slice(n - 1);
  p.wire = p.wire.slice(0, n); anchor(p, to); p.wire = rest;
}

onKeyUp(e => {
  if (e.key !== 'Alt' || !path) return;
  path.alt = path.altUsed = false;
  // Lasso drawn in straight pieces with Alt: letting go closes it.
  if (path.kind === 'free' && !path.down && path.stops.length > 0) finish();
});

function Options({ kind }: { kind: Kind }) {
  const o = opts.value;
  return (
    <>
      <ModeButtons />
      <Num label="Feather" value={o.feather} min={0} max={1000} step={0.1} unit=" px" onInput={feather => set({ feather })} />
      <Check checked={o.antialias} onChange={antialias => set({ antialias })}>Anti-alias</Check>
      {kind === 'magnetic' && <>
        <Num label="Width" title="How far from the pointer to look for edges" value={o.width} min={1} max={256} unit=" px" onInput={width => set({ width })} />
        <Num label="Contrast" title="Ignore edges weaker than this" value={o.contrast} min={1} max={100} unit="%" onInput={contrast => set({ contrast })} />
        <Num label="Frequency" title="How often points are pinned down" value={o.frequency} min={0} max={100} onInput={frequency => set({ frequency })} />
      </>}
    </>
  );
}

const lasso = (kind: Kind, id: string, name: string, icon: string): Tool => ({
  id, name, icon, group: 'lasso', cursor: s => (path ? 'crosshair' : selectCursor(s)), Options: () => <Options kind={kind} />,
  hover(e) {
    noteHover(e);
    if (!path) return;
    if (path.kind === 'magnetic') follow(path, e); else path.cursor = aim(path, e);
  },
  down(e, s) {
    if (path && path.s !== s) stop();
    if (!path) { if (!outlineDown(e, s)) begin(kind, e, s); return; }
    path.down = true; path.sx = e.sx; path.sy = e.sy; path.moved = false;
    if (path.kind !== 'free' && (atStart(path, e) || e.clicks > 1 || e.ctrl)) { if (!atStart(path, e) && e.clicks < 2) anchor(path, aim(path, e)); finish(); return; }
    if (path.kind === 'magnetic') { follow(path, e); anchor(path, e); } else anchor(path, aim(path, e));
  },
  move(e, s) {
    if (outlineMove(e, s) || !path) return;
    const p = path;
    p.alt = e.alt; if (!e.alt) p.altUsed = false;
    p.moved ||= Math.hypot(e.sx - p.sx, e.sy - p.sy) > 2;
    if (!p.moved) return;
    // Alt while dragging turns the polygonal lasso into the freehand one.
    if (p.kind === 'free' || (p.kind === 'poly' && e.alt && !p.altUsed)) { p.pts.push({ x: e.x, y: e.y }); p.stops[p.stops.length - 1] = p.pts.length; p.cursor = e; }
    else if (p.kind === 'magnetic') follow(p, e);
    else p.cursor = aim(p, e);
  },
  up(_e, s) {
    const o = outlineUp(s);
    if (o) { if (o === 'click') deselect(s); return; }
    if (!path) return;
    path.down = false;
    if (path.kind !== 'free') return;
    if (path.alt && !path.altUsed) return; // Alt held: carry on with straight segments
    finish();
  },
  cancel() { outlineCancel(); stop(); },
  deactivate() { outlineCancel(); stop(); },
  key(e, s) {
    if (!path) return nudge(e, s);
    switch (e.key) {
      case 'Escape': stop(); return true;
      case 'Enter': finish(); return true;
      case 'Backspace': case 'Delete': stepBack(path); redrawOverlay(); return true;
      case 'Alt': if (!e.repeat) path.alt = true; return true;
      case 'Shift': case 'Control': case 'Meta': return true;
      case 'z': case 'Z': if (e.ctrlKey || e.metaKey) { stepBack(path); return true; }
    }
    return path.down;
  },
});
registerTool(lasso('free', 'lasso', 'Lasso Tool', lassoIcon));
registerTool(lasso('poly', 'lasso-poly', 'Polygonal Lasso Tool', '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"><path d="M9 17 3 12 8 3l13 2-6 6 4 5-10 1-1 5"/></svg>'));
registerTool(lasso('magnetic', 'lasso-magnetic', 'Magnetic Lasso Tool', magnetIcon));
