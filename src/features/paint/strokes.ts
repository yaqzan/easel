import type { ComponentType } from 'preact';
import type { EditTarget } from '../../app/target';
import type { Session } from '../../app/session';
import { bg, fg, notify } from '../../app/state';
import { redrawOverlay, registerTool, type ToolEvent, type ViewXform } from '../../app/tools';
import { xform } from '../../app/view';
import { dabKernel, LiveStroke, StrokePath, type Dab, type Shader } from '../../core/brush';
import { compositeDoc } from '../../core/composite';
import { clamp, inflate, intersect, type Point, type Rect } from '../../core/geom';
import type { Doc } from '../../core/model';
import { findPatch, healPatch } from '../../core/paint/heal';
import { cachedSource, erase, paint, readRGBA, restore, saturate, tone, veil } from '../../core/paint/shaders';
import { WetStroke } from '../../core/paint/wet';
import { TILE, TileImage, type Pixels } from '../../core/tiles';
import { altDown, brushOutline, capsLock, crosshair, pointer, target as targetMark, track } from './cursor';
import { editable, historyImage, paintTarget, sampler } from './sample';
import { brushes, digitOf, digitPercent, setBrush, stepSize, tipOf, type BrushSettings, type BrushToolId } from './settings';

/** Everything that paints with a brush tip: one interaction, different engines. */
interface Engine { dab(d: Dab): void; frame(): TileImage; /** Final image; null = nothing changed; a sentence = why it couldn't be done. */ finish(): TileImage | null | string }
interface Start { s: Session; doc: Doc; t: EditTarget; b: BrushSettings; id: BrushToolId; clip: Rect; at: Point; alt: boolean }
interface Def { id: BrushToolId; name: string; icon: string; group: string; label: string; begin(c: Start): Engine | string; /** Alt+click sets the point to copy from. */ source?: true; /** One dab per step: for tools where dabs pile up on each other. */ loose?: true }

interface Active { s: Session; t: EditTarget; doc: Doc; engine: Engine; path: StrokePath; def: Def; last: ToolEvent; /** Shift: the axis movement is held to. */ lock: { x: number; y: number; axis: 'x' | 'y' | null } | null; timer: number; queued: boolean }
let active: Active | null = null;
const lastPoint = new WeakMap<Session, Point>();

// ---- source point for clone and heal ------------------------------------------------------------
interface CopyFrom { x: number; y: number; /** Fixed once the first aligned stroke has started. */ offset: Point | null }
const copyFrom = new WeakMap<Session, CopyFrom>();
let shownOffset: Point | null = null;
function offsetFor(c: Start): Point | string {
  const f = copyFrom.get(c.s);
  if (!f) return 'Alt+click first to choose where to copy from.';
  const o = c.b.aligned && f.offset ? f.offset : { x: Math.round(f.x - c.at.x), y: Math.round(f.y - c.at.y) };
  if (c.b.aligned) f.offset = o;
  return (shownOffset = o);
}

// ---- engines --------------------------------------------------------------------------------------
function live(c: Start, shade: Shader, finish?: (l: LiveStroke) => TileImage | null | string): Engine {
  const l = new LiveStroke(c.t.image, c.clip, c.t.selection, shade), tip = tipOf(c.id, c.b), flow = c.b.flow / 100;
  return { dab: d => l.stamp(d.x, d.y, dabKernel(tip, d.size, flow, d.parts), d.cap), frame: () => l.frame(), finish: () => (finish ? finish(l) : l.finish()) };
}
const opts = (c: Start) => ({ mode: c.b.mode, opacity: c.b.opacity / 100, lockAlpha: c.t.lockAlpha });
const wet = (kind: 'blur' | 'sharpen' | 'smudge') => (c: Start) => new WetStroke(c.t.image, c.clip, c.t.selection, tipOf(c.id, c.b), { kind, strength: c.b.opacity / 100, lockAlpha: c.t.lockAlpha, finger: c.b.finger && kind === 'smudge' ? fg.peek() : undefined });
/** Alt swaps Dodge and Burn for one stroke. */
const toning = (sign: number) => (c: Start) => live(c, tone(c.b.range, (c.alt ? -sign : sign) * c.b.opacity / 100));

/** Replace the stroked area with texture from offset `o` away (or the best match nearby), blended into its surroundings. */
function heal(c: Start, l: LiveStroke, read: (r: Rect) => Pixels, o?: Point): TileImage | null | string {
  if (!l.bounds) return null;
  const r = inflate(l.bounds, 1), hole = holeOf(l, r);
  if (!o) {
    const w = intersect(inflate(l.bounds, clamp(Math.round(Math.max(l.bounds.w, l.bounds.h) * 1.5), 40, 400)), c.clip), p = findPatch(read(w), holeOf(l, w), w.w, w.h);
    if (!p) return c.b.sample === 'current' ? 'Nothing here to heal from. For an empty layer, set Sample to All Layers.' : 'No clean area nearby to heal from. Try a smaller brush.';
    o = { x: p.dx, y: p.dy };
  }
  const patch = TileImage.from(4, r, healPatch(read(r), read({ ...r, x: r.x + o.x, y: r.y + o.y }), hole, r.w, r.h));
  // The patch already meets its surroundings, so only the very rim needs fading; a half-covered blemish would shine through.
  for (const cov of l.cov.values()) for (let i = 0; i < cov.length; i++) if (cov[i]) cov[i] = Math.min(1, cov[i] * 5);
  l.reshade(paint(tr => patch.read(tr), { opacity: 1, lockAlpha: c.t.lockAlpha }));
  return l.finish();
}
function holeOf(l: LiveStroke, r: Rect): Uint8Array {
  const hole = new Uint8Array(r.w * r.h);
  for (const [k, cov] of l.cov) {
    const tr = l.base.tileRect(k), q = intersect(tr, r);
    for (let y = q.y; y < q.y + q.h; y++) for (let x = q.x; x < q.x + q.w; x++) if (cov[(y - tr.y) * TILE + x - tr.x] > 0.01) hole[(y - r.y) * r.w + x - r.x] = 1;
  }
  return hole;
}

export const strokeTools: Record<BrushToolId, Omit<Def, 'id' | 'icon'>> = {
  brush: { name: 'Brush Tool', group: 'brush', label: 'Brush Tool', begin: c => live(c, paint(fg.peek(), opts(c))) },
  pencil: {
    name: 'Pencil Tool', group: 'brush', label: 'Pencil', begin: c => {
      let color = fg.peek();
      if (c.b.autoErase) { const p = compositeDoc(c.doc, { x: Math.floor(c.at.x), y: Math.floor(c.at.y), w: 1, h: 1 }); if (p[3] && p[0] === color.r && p[1] === color.g && p[2] === color.b) color = bg.peek(); }
      return live(c, paint(color, opts(c)));
    },
  },
  clone: {
    name: 'Clone Stamp Tool', group: 'stamp', label: 'Clone Stamp', source: true, begin: c => {
      const o = offsetFor(c), read = sampler(c.doc, c.t, c.b.sample);
      return typeof o === 'string' ? o : live(c, paint(cachedSource(tr => read({ ...tr, x: tr.x + o.x, y: tr.y + o.y })), opts(c)));
    },
  },
  'spot-heal': { name: 'Spot Healing Brush Tool', group: 'heal', label: 'Spot Healing Brush', begin: c => live(c, veil, l => heal(c, l, sampler(c.doc, c.t, c.b.sample))) },
  heal: {
    name: 'Healing Brush Tool', group: 'heal', label: 'Healing Brush', source: true, begin: c => {
      const o = offsetFor(c), read = sampler(c.doc, c.t, c.b.sample);
      return typeof o === 'string' ? o : live(c, paint(cachedSource(tr => read({ ...tr, x: tr.x + o.x, y: tr.y + o.y })), { lockAlpha: c.t.lockAlpha }), l => heal(c, l, read, o));
    },
  },
  'history-brush': {
    name: 'History Brush Tool', group: 'historybrush', label: 'History Brush', begin: c => {
      const im = historyImage(c.s, c.doc, c.t);
      if (typeof im === 'string') return im;
      const src = cachedSource(tr => readRGBA(im, tr));
      return live(c, c.b.mode === 'normal' ? restore(src, c.b.opacity / 100, c.t.lockAlpha) : paint(src, opts(c)));
    },
  },
  eraser: {
    name: 'Eraser Tool', group: 'eraser', label: 'Eraser', begin: c => {
      const o = c.b.opacity / 100;
      if (c.b.toHistory) { const im = historyImage(c.s, c.doc, c.t); return typeof im === 'string' ? im : live(c, restore(cachedSource(tr => readRGBA(im, tr)), o, c.t.lockAlpha)); }
      return live(c, c.t.lockAlpha || c.t.image.ch === 1 ? paint(bg.peek(), { opacity: o, lockAlpha: c.t.lockAlpha }) : erase(o));
    },
  },
  'blur-tool': { name: 'Blur Tool', group: 'blur', label: 'Blur Tool', loose: true, begin: wet('blur') },
  'sharpen-tool': { name: 'Sharpen Tool', group: 'blur', label: 'Sharpen Tool', loose: true, begin: wet('sharpen') },
  smudge: { name: 'Smudge Tool', group: 'blur', label: 'Smudge Tool', loose: true, begin: wet('smudge') },
  dodge: { name: 'Dodge Tool', group: 'dodge', label: 'Dodge Tool', begin: toning(1) },
  burn: { name: 'Burn Tool', group: 'dodge', label: 'Burn Tool', begin: toning(-1) },
  sponge: { name: 'Sponge Tool', group: 'dodge', label: 'Sponge Tool', begin: c => (c.t.image.ch === 1 ? 'Masks have no color to change with the Sponge.' : live(c, saturate((c.b.saturate ? 1 : -1) * c.b.opacity / 100, c.b.vibrance))) },
};

// ---- interaction -----------------------------------------------------------------------------------
function start(def: Def, e: ToolEvent, s: Session) {
  const doc = s.committed.peek(), t = paintTarget(s, doc);
  if (typeof t === 'string') { notify(t); return; }
  const b = brushes[def.id].peek(), at = { x: e.x, y: e.y }, engine = def.begin({ s, doc, t, b, id: def.id, clip: editable(doc, t.image), at, alt: e.alt });
  if (typeof engine === 'string') { notify(engine); return; }
  const tip = tipOf(def.id, b);
  // Dabs that reread the canvas cost the same however close they sit, so big ones go further apart.
  if (def.loose) tip.spacing = Math.max(tip.spacing, Math.min(0.25, tip.spacing * tip.size / 200));
  const path = new StrokePath({ ...tip, flow: b.flow / 100, smoothing: b.smoothing / 100, pressureSize: b.pressureSize, pressureOpacity: b.pressureOpacity }, d => engine.dab(d), !def.loose);
  active = { s, t, doc, engine, path, def, last: e, lock: null, timer: 0, queued: false };
  const from = lastPoint.get(s);
  // Shift+click: a straight line from where the last stroke ended.
  if (e.shift && from) { path.add(from.x, from.y, e.pressure); path.settle(); path.add(e.x, e.y, e.pressure); path.settle({ x: e.x, y: e.y, p: e.pressure }); }
  else path.add(e.x, e.y, e.pressure);
  if (e.shift) active.lock = { x: e.x, y: e.y, axis: null };
  lastPoint.set(s, at);
  queue();
}
function step(e: ToolEvent) {
  const a = active!;
  let { x, y } = e;
  if (e.shift) {
    const l = (a.lock ??= { x: a.last.x, y: a.last.y, axis: null }), dx = Math.abs(x - l.x), dy = Math.abs(y - l.y);
    if (!l.axis) { if (Math.max(dx, dy) * xform(a.s.view.peek()).scale < 3) return; l.axis = dx >= dy ? 'x' : 'y'; }
    if (l.axis === 'x') y = l.y; else x = l.x;
  } else a.lock = null;
  a.last = { ...e, x, y };
  a.path.add(x, y, e.pressure);
  lastPoint.set(a.s, { x, y });
  queue();
  // The curve needs the next sample to finish its last piece; when the pointer rests, draw it anyway.
  clearTimeout(a.timer);
  a.timer = window.setTimeout(() => { if (active === a) { a.path.settle({ x, y, p: e.pressure }); queue(); } }, 80);
}
/** Show the stroke once per batch of pointer samples. */
function queue() {
  const a = active!;
  if (a.queued) return;
  a.queued = true;
  queueMicrotask(() => { a.queued = false; if (active === a) a.s.preview(a.t.put(a.doc, a.engine.frame())); });
}
function finish() {
  const a = active!;
  clearTimeout(a.timer);
  a.path.settle({ x: a.last.x, y: a.last.y, p: a.last.pressure });
  active = null; shownOffset = null;
  const im = a.engine.finish();
  if (im instanceof TileImage) a.s.commit(a.def.label, a.t.put(a.doc, im));
  else { a.s.preview(null); if (im) notify(im); }
}
function cancelStroke() {
  if (!active) return;
  clearTimeout(active.timer); active.s.preview(null); active = null; shownOffset = null;
}

// Alt+right-drag: sideways = size, up and down = hardness.
let resizing: { id: BrushToolId; sx: number; sy: number; size: number; hardness: number; scale: number } | null = null;
export function startResize(id: BrushToolId, e: ToolEvent, s: Session) {
  const b = brushes[id].peek();
  resizing = { id, sx: e.sx, sy: e.sy, size: b.size, hardness: b.hardness, scale: xform(s.view.peek()).scale };
}
export function moveResize(e: ToolEvent): boolean {
  const r = resizing;
  if (r) setBrush(r.id, { size: clamp(Math.round(r.size + ((e.sx - r.sx) * 2) / r.scale), 1, 5000), hardness: clamp(Math.round(r.hardness + (e.sy - r.sy) / 2), 0, 100) });
  return r !== null;
}
export function endResize(): boolean { const was = resizing !== null; resizing = null; return was; }

export function brushCursor(g: CanvasRenderingContext2D, v: ViewXform, id: BrushToolId, onlyResizing = false) {
  const tip = tipOf(id, brushes[id].peek()), r = resizing;
  if (r) {
    const rad = (tip.size / 2) * v.scale, fill = g.createRadialGradient(r.sx, r.sy, rad * Math.min(0.99, tip.hardness), r.sx, r.sy, rad);
    fill.addColorStop(0, 'rgba(255,60,60,.6)'); fill.addColorStop(1, 'rgba(255,60,60,0)');
    g.fillStyle = fill; g.beginPath(); g.arc(r.sx, r.sy, rad, 0, 7); g.fill();
    brushOutline(g, v, tip, r.sx, r.sy);
    g.font = '12px "Segoe UI",system-ui,sans-serif'; g.fillStyle = '#000c'; g.fillRect(r.sx + 14, r.sy + 14, 96, 36);
    g.fillStyle = '#fff'; g.fillText(`Size: ${tip.size} px`, r.sx + 20, r.sy + 29); g.fillText(`Hardness: ${Math.round(tip.hardness * 100)}%`, r.sx + 20, r.sy + 44);
  } else if (pointer.at && !onlyResizing) brushOutline(g, v, tip, pointer.at.sx, pointer.at.sy);
}

/** Bracket and number keys, shared by every brush tool. */
function key(def: Def, e: KeyboardEvent): boolean {
  if (active) { if (e.key === 'Escape') cancelStroke(); return true; }
  const b = brushes[def.id].peek(), d = digitOf(e);
  if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.code === 'BracketLeft' || e.code === 'BracketRight')) {
    const dir = e.code === 'BracketRight' ? 1 : -1;
    if (e.shiftKey) setBrush(def.id, { hardness: clamp((dir > 0 ? Math.floor(b.hardness / 25) + 1 : Math.ceil(b.hardness / 25) - 1) * 25, 0, 100) });
    else setBrush(def.id, { size: stepSize(b.size, dir) });
    return true;
  }
  if (d !== null && def.group !== 'heal') { const slot = e.shiftKey ? 'flow' : 'opacity'; setBrush(def.id, { [slot]: digitPercent(d, slot, e.timeStamp) }); return true; }
  return false;
}

export function registerStrokeTools(icons: Record<BrushToolId, string>, options: (id: BrushToolId) => ComponentType, popup: (id: BrushToolId, x: number, y: number) => void) {
  for (const id of Object.keys(strokeTools) as BrushToolId[]) {
    const def: Def = { ...strokeTools[id], id, icon: icons[id] };
    brushes[id].subscribe(redrawOverlay);
    registerTool({
      id, name: def.name, icon: def.icon, group: def.group, Options: options(id),
      cursor: s => (typeof paintTarget(s) === 'string' ? 'not-allowed' : 'none'),
      down(e, s) {
        track(e);
        if (active) return;
        if (e.button === 2) { if (e.alt) startResize(id, e, s); else popup(id, e.raw.clientX, e.raw.clientY); return; }
        if (e.button !== 0) return;
        if (def.source && e.alt) { copyFrom.set(s, { x: e.x, y: e.y, offset: null }); return; }
        start(def, e, s);
      },
      move(e) { track(e); if (!moveResize(e) && active) step(e); },
      up() { if (!endResize() && active) finish(); },
      cancel() { endResize(); cancelStroke(); },
      hover: track,
      leave() { pointer.at = null; },
      deactivate() { if (active) finish(); pointer.at = null; },
      key: e => key(def, e),
      overlay(g, v, s) {
        const p = pointer.at;
        if (!resizing && typeof paintTarget(s) === 'string') return;
        if (p && def.source && altDown.peek() && !active && !resizing) { if (capsLock.peek()) crosshair(g, p.sx, p.sy); else targetMark(g, p.sx, p.sy); return; }
        brushCursor(g, v, id);
        if (active && shownOffset) { const q = v.toScreen(active.last.x + shownOffset.x, active.last.y + shownOffset.y); crosshair(g, q.x, q.y); }
      },
    });
  }
}
