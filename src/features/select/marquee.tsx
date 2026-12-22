import circle from 'lucide-static/icons/circle-dashed.svg?raw';
import square from 'lucide-static/icons/square-dashed.svg?raw';
import type { Session } from '../../app/session';
import { persisted, showGuides, snapping } from '../../app/state';
import { redrawOverlay, registerTool, type Tool, type ToolEvent, type ViewXform } from '../../app/tools';
import { intersect, isEmpty, type Rect } from '../../core/geom';
import { ellipseMask, rectMask, type CombineMode } from '../../core/selection';
import { Btn, Check, Num, Sel } from '../../ui/kit';
import { antsState, setLive, strokeAnts } from './ants';
import { applyShape, canvasOf, deselect, label, modeFor, ModeButtons, noteHover, nudge, onKeyUp, outlineCancel, outlineDown, outlineMove, outlineUp, selectCursor } from './common';

type Kind = 'rect' | 'ellipse' | 'row' | 'col';
type Style = 'normal' | 'ratio' | 'size';
const opts = persisted('select.marquee', { feather: 0, antialias: true, style: 'normal' as Style, rw: 1, rh: 1, w: 64, h: 64 });
const set = (p: Partial<typeof opts.value>) => { opts.value = { ...opts.value, ...p }; };

interface Drag {
  s: Session; kind: Kind; mode: CombineMode;
  /** Anchor and pointer in document pixels, pointer in stage pixels. */
  ax: number; ay: number; px: number; py: number; sx: number; sy: number; x0: number; y0: number;
  shift: boolean; alt: boolean; space: boolean; moved: boolean;
  /** Shift/Alt chose the mode when the drag began; they only constrain once released and pressed again. */
  shiftUsed: boolean; altUsed: boolean;
}
let drag: Drag | null = null;

function snapped(v: number, axis: 'x' | 'y', s: Session): number {
  const d = s.committed.peek(), size = axis === 'x' ? d.width : d.height, near = 6 / s.view.peek().zoom;
  if (snapping.peek()) for (const g of [0, size, size / 2, ...(showGuides.peek() ? d.guides[axis] : [])]) if (Math.abs(v - g) < near) return Math.round(g);
  return Math.round(v);
}
/** The shape being drawn, in whole pixels, not yet clipped to the canvas. */
function box(d: Drag): Rect {
  const o = opts.peek(), canvas = canvasOf(d.s);
  if (d.kind === 'row') return { x: 0, y: Math.floor(d.py), w: canvas.w, h: 1 };
  if (d.kind === 'col') return { x: Math.floor(d.px), y: 0, w: 1, h: canvas.h };
  const centred = d.alt && !d.altUsed;
  if (o.style === 'size') { const x = Math.round(d.px), y = Math.round(d.py), w = Math.max(1, Math.round(o.w)), h = Math.max(1, Math.round(o.h)); return centred ? { x: x - (w >> 1), y: y - (h >> 1), w, h } : { x, y, w, h }; }
  const x0 = snapped(d.ax, 'x', d.s), y0 = snapped(d.ay, 'y', d.s), ratio = o.style === 'ratio' ? Math.max(0.001, o.rw / o.rh) : d.shift && !d.shiftUsed ? 1 : 0;
  const x1 = ratio ? Math.round(d.px) : snapped(d.px, 'x', d.s), y1 = ratio ? Math.round(d.py) : snapped(d.py, 'y', d.s);
  let w = Math.abs(x1 - x0), h = Math.abs(y1 - y0);
  if (ratio) { if (w > h * ratio) h = Math.round(w / ratio); else w = Math.round(h * ratio); }
  return centred ? { x: x0 - w, y: y0 - h, w: 2 * w, h: 2 * h } : { x: d.px < d.ax ? x0 - w : x0, y: d.py < d.ay ? y0 - h : y0, w, h };
}

function draw(g: CanvasRenderingContext2D, v: ViewXform): void {
  if (!drag || (!drag.moved && drag.kind !== 'row' && drag.kind !== 'col' && opts.peek().style !== 'size')) return;
  const b = box(drag), p = new Path2D(), q = intersect(b, canvasOf(drag.s));
  if (drag.kind === 'ellipse') p.ellipse(b.x + b.w / 2, b.y + b.h / 2, b.w / 2, b.h / 2, 0, 0, 2 * Math.PI);
  else if (!isEmpty(q)) p.rect(q.x, q.y, q.w, q.h);
  strokeAnts(g, v, p);
  label(g, drag.sx, drag.sy, drag.kind === 'row' ? [`Y: ${b.y} px`] : drag.kind === 'col' ? [`X: ${b.x} px`] : [`W: ${b.w} px`, `H: ${b.h} px`]);
}
const NAMES: Record<Kind, string> = { rect: 'Rectangular Marquee', ellipse: 'Elliptical Marquee', row: 'Single Row Marquee', col: 'Single Column Marquee' };

function begin(kind: Kind, e: ToolEvent, s: Session): void {
  const had = !!s.committed.peek().selection, mode = modeFor(e, s);
  drag = { s, kind, mode, ax: e.x, ay: e.y, px: e.x, py: e.y, sx: e.sx, sy: e.sy, x0: e.sx, y0: e.sy, shift: e.shift, alt: e.alt, space: false, moved: false, shiftUsed: had && e.shift, altUsed: had && e.alt };
  antsState.hidden = mode === 'new';
  setLive({ s, draw });
}
function finish(d: Drag): void {
  stop();
  const o = opts.peek(), b = box(d), single = d.kind === 'row' || d.kind === 'col', { w, h } = canvasOf(d.s);
  if (!single && o.style !== 'size' && (!d.moved || isEmpty(b))) { if (d.mode === 'new') deselect(d.s); return; }
  applyShape(d.s, d.kind === 'ellipse' ? ellipseMask(b, w, h, o.antialias) : rectMask(b, w, h), d.mode, o.feather, NAMES[d.kind]);
}
function stop(): void { drag = null; antsState.hidden = false; setLive(null); }

const track = (e: ToolEvent, d: Drag) => {
  if (d.space) { d.ax += e.x - d.px; d.ay += e.y - d.py; }
  d.px = e.x; d.py = e.y; d.sx = e.sx; d.sy = e.sy; d.shift = e.shift; d.alt = e.alt;
  if (!e.shift) d.shiftUsed = false;
  if (!e.alt) d.altUsed = false;
  if (Math.hypot(e.sx - d.x0, e.sy - d.y0) > 2) d.moved = true;
};
onKeyUp(e => {
  if (!drag) return;
  if (e.key === ' ') drag.space = false;
  else if (e.key === 'Shift') drag.shift = drag.shiftUsed = false;
  else if (e.key === 'Alt') drag.alt = drag.altUsed = false;
});

function Options({ kind }: { kind: Kind }) {
  const o = opts.value;
  return (
    <>
      <ModeButtons />
      <Num label="Feather" value={o.feather} min={0} max={1000} step={0.1} unit=" px" onInput={feather => set({ feather })} />
      {kind === 'ellipse' && <Check checked={o.antialias} onChange={antialias => set({ antialias })}>Anti-alias</Check>}
      {(kind === 'rect' || kind === 'ellipse') && <>
        <Sel<Style> label="Style" value={o.style} options={[['normal', 'Normal'], ['ratio', 'Fixed Ratio'], ['size', 'Fixed Size']]} onChange={style => set({ style })} />
        {o.style === 'ratio' && <><Num label="Width" value={o.rw} min={0.001} max={999} step={0.01} onInput={rw => set({ rw })} /><Btn title="Swap width and height" onClick={() => set({ rw: o.rh, rh: o.rw })}>&#8644;</Btn><Num label="Height" value={o.rh} min={0.001} max={999} step={0.01} onInput={rh => set({ rh })} /></>}
        {o.style === 'size' && <><Num label="Width" value={o.w} min={1} max={30000} unit=" px" width={62} onInput={w => set({ w })} /><Btn title="Swap width and height" onClick={() => set({ w: o.h, h: o.w })}>&#8644;</Btn><Num label="Height" value={o.h} min={1} max={30000} unit=" px" width={62} onInput={h => set({ h })} /></>}
      </>}
    </>
  );
}

const line = (path: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path stroke-dasharray="3 3" d="${path}"/></svg>`;
const marquee = (kind: Kind, name: string, icon: string): Tool => ({
  id: `marquee-${kind}`, name, icon, group: 'marquee', cursor: selectCursor, Options: () => <Options kind={kind} />,
  hover: noteHover,
  down(e, s) { if (!outlineDown(e, s)) begin(kind, e, s); },
  move(e, s) { if (!outlineMove(e, s) && drag) track(e, drag); },
  up(e, s) {
    const o = outlineUp(s);
    if (o === 'click') {
      if (kind === 'rect' || kind === 'ellipse') { if (opts.peek().style !== 'size') { deselect(s); return; } }
      begin(kind, e, s); finish(drag!);
    }
    else if (!o && drag) { track(e, drag); finish(drag); }
  },
  cancel() { outlineCancel(); stop(); },
  deactivate() { outlineCancel(); stop(); },
  key(e, s) {
    if (!drag) return nudge(e, s);
    if (e.key === 'Escape') { stop(); return true; }
    if (e.key === ' ') drag.space = true;
    else if (e.key === 'Shift' && !e.repeat) drag.shift = true;
    else if (e.key === 'Alt' && !e.repeat) drag.alt = true;
    redrawOverlay();
    return true; // nothing else may react to keys in the middle of a drag
  },
});

registerTool(marquee('rect', 'Rectangular Marquee Tool', square));
registerTool(marquee('ellipse', 'Elliptical Marquee Tool', circle));
registerTool(marquee('row', 'Single Row Marquee Tool', line('M2 12h20')));
registerTool(marquee('col', 'Single Column Marquee Tool', line('M12 2v20')));
