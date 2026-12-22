import wandIcon from 'lucide-static/icons/wand.svg?raw';
import { signal } from '@preact/signals';
import type { Session } from '../../app/session';
import { notify, persisted } from '../../app/state';
import { redrawOverlay, registerTool, type Tool, type ToolEvent, type ViewXform } from '../../app/tools';
import { magicWand, QuickSelect, type CombineMode } from '../../core/selection';
import { Check, Num, Sel } from '../../ui/kit';
import { antsState, pathOf, setLive, strokeAnts } from './ants';
import { applyShape, deselect, modeFor, ModeButtons, noteHover, nudge, outlineCancel, outlineDown, outlineMove, outlineUp, selectCursor } from './common';
import { sampleSource } from './sample';

export const wandOpts = persisted('select.wand', { tolerance: 32, antialias: true, contiguous: true, all: false, sample: 1, quickSize: 30, quickAll: false });
const set = (p: Partial<typeof wandOpts.value>) => { wandOpts.value = { ...wandOpts.value, ...p }; };

function click(e: ToolEvent, s: Session): void {
  const d = s.committed.peek(), o = wandOpts.peek(), how = modeFor(e, s);
  if (e.x < 0 || e.y < 0 || e.x >= d.width || e.y >= d.height) { if (how === 'new') deselect(s); return; }
  const src = sampleSource(s, o.all);
  if (typeof src === 'string') { notify(src); return; }
  applyShape(s, magicWand(d.width, d.height, src, e.x, e.y, { tolerance: o.tolerance, contiguous: o.contiguous, antialias: o.antialias, sampleSize: o.sample }), how, 0, 'Magic Wand');
}

registerTool({
  id: 'wand', name: 'Magic Wand Tool', icon: wandIcon, group: 'wand', cursor: selectCursor,
  Options() {
    const o = wandOpts.value;
    return (
      <>
        <ModeButtons />
        <Sel label="Sample Size" value={String(o.sample)} options={[['1', 'Point Sample'], ['3', '3 by 3 Average'], ['5', '5 by 5 Average'], ['11', '11 by 11 Average'], ['31', '31 by 31 Average']]} onChange={v => set({ sample: +v })} />
        <Num label="Tolerance" title="How different a color can be and still be selected" value={o.tolerance} min={0} max={255} onInput={tolerance => set({ tolerance })} />
        <Check checked={o.antialias} onChange={antialias => set({ antialias })}>Anti-alias</Check>
        <Check checked={o.contiguous} onChange={contiguous => set({ contiguous })} title="Only select pixels connected to the one you click">Contiguous</Check>
        <Check checked={o.all} onChange={all => set({ all })}>Sample All Layers</Check>
      </>
    );
  },
  hover: noteHover,
  down(e, s) { if (!outlineDown(e, s)) click(e, s); },
  move(e, s) { outlineMove(e, s); },
  up(e, s) { if (outlineUp(s) === 'click') click(e, s); },
  cancel() { outlineCancel(); },
  deactivate() { outlineCancel(); },
  key: nudge,
});

// ---- quick selection ---------------------------------------------------------------------------

/** Kept apart from the other tools because it switches itself to Add after the first stroke. */
const quickMode = signal<CombineMode>('new');
let stroke: { s: Session; q: QuickSelect; how: CombineMode; x: number; y: number; outline: Path2D | null } | null = null;
let pointer: { x: number; y: number } | null = null;
const stop = () => { stroke = null; antsState.hidden = false; setLive(null); };
/** Dabs a third of a brush apart, so fast strokes leave no gaps. */
function strokeTo(x: number, y: number): void {
  const t = stroke!, n = Math.max(1, Math.ceil(Math.hypot(x - t.x, y - t.y) / Math.max(1, wandOpts.peek().quickSize / 3))), x0 = t.x, y0 = t.y;
  for (let i = 1; i <= n; i++) t.q.dab(x0 + (x - x0) * i / n, y0 + (y - y0) * i / n);
  t.x = x; t.y = y; t.outline = null;
}
function drawLive(g: CanvasRenderingContext2D, v: ViewXform): void {
  if (!stroke) return;
  if (!stroke.outline) { const o = stroke.q.outline(); stroke.outline = o ? pathOf(o) : new Path2D(); }
  strokeAnts(g, v, stroke.outline);
}
const quick: Tool = {
  id: 'quick-select', name: 'Quick Selection Tool', group: 'wand', cursor: 'crosshair',
  icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m13 11 7-8 1 1-7 8"/><path d="M13 11c-3 0-3 3-5 4 3 2 7 0 6-3z"/><circle cx="9" cy="15" r="7" stroke-dasharray="3 3"/></svg>',
  Options() {
    const o = wandOpts.value;
    return (
      <>
        <ModeButtons only={['new', 'add', 'subtract']} value={quickMode} />
        <Num label="Size" title="[ and ] change the size" value={o.quickSize} min={1} max={2000} unit=" px" width={62} onInput={quickSize => set({ quickSize })} />
        <Check checked={o.quickAll} onChange={quickAll => set({ quickAll })}>Sample All Layers</Check>
      </>
    );
  },
  hover(e) { pointer = e; },
  leave() { pointer = null; },
  down(e, s) {
    const src = sampleSource(s, wandOpts.peek().quickAll), d = s.committed.peek();
    if (typeof src === 'string') { notify(src); return; }
    if (e.x < 0 || e.y < 0 || e.x >= d.width || e.y >= d.height) return;
    let how = modeFor(e, s, quickMode);
    if (how === 'intersect') how = 'add'; // painting has no intersect; it extends like Shift does
    stroke = { s, q: new QuickSelect(d.width, d.height, src, wandOpts.peek().quickSize / 2), how, x: e.x, y: e.y, outline: null };
    antsState.hidden = how === 'new';
    setLive({ s, draw: drawLive });
    strokeTo(e.x, e.y);
  },
  move(e) { pointer = e; if (stroke) strokeTo(e.x, e.y); },
  up(_e, s) {
    if (!stroke) return;
    const { q, how } = stroke;
    stop();
    applyShape(s, q.finish(), how, 0, 'Quick Selection');
    // The next stroke extends the selection, so painting in several strokes just works.
    if (how === 'new') quickMode.value = 'add';
  },
  cancel: stop, deactivate: stop,
  key(e, s) {
    if (stroke) { if (e.key === 'Escape') stop(); return true; }
    if ((e.code === 'BracketLeft' || e.code === 'BracketRight') && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
      const v = wandOpts.peek().quickSize, up = e.code === 'BracketRight', step = v < 10 || (v === 10 && !up) ? 1 : v < 50 || (v === 50 && !up) ? 5 : v < 100 || (v === 100 && !up) ? 10 : v < 200 || (v === 200 && !up) ? 25 : 50;
      set({ quickSize: Math.min(2000, Math.max(1, up ? v + step : v - step)) });
      return true;
    }
    return nudge(e, s);
  },
  overlay(g, v, s) {
    if (!pointer) return;
    const p = v.toScreen(pointer.x, pointer.y), r = wandOpts.peek().quickSize / 2 * v.scale, how = modeFor(held, s, quickMode);
    for (const [c, w] of [['#fff', 2.5], ['#000', 1]] as const) {
      g.strokeStyle = c; g.lineWidth = w; g.beginPath(); g.arc(p.x, p.y, Math.max(1, r), 0, 7); g.moveTo(p.x - 3, p.y); g.lineTo(p.x + 3, p.y);
      if (how !== 'subtract') { g.moveTo(p.x, p.y - 3); g.lineTo(p.x, p.y + 3); }
      g.stroke();
    }
  },
};
const held = { shift: false, alt: false };
for (const t of ['keydown', 'keyup'] as const) addEventListener(t, e => { held.shift = e.shiftKey; held.alt = e.altKey; if (pointer) redrawOverlay(); }, true);
registerTool(quick);
