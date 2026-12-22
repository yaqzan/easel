import icon from 'lucide-static/icons/type.svg?raw';
import type { Session } from '../../app/session';
import { redrawOverlay, selectTool, type Tool, type ToolEvent, type ViewXform } from '../../app/tools';
import { apply, corners, inflate, invert, type Point, type Rect } from '../../core/geom';
import { findLayer, isShown, walk, type LayerTextData, type TextLayer } from '../../core/model';
import { caretAt, hitText, layoutText, selectionRects, textBounds, textMatrix, textToDoc } from '../../core/vector';
import { viewScale as scale } from './shape';
import { applyText, beginText, caretOn, commitText, editing, newText, newTextLayer, rangeOf, refocus, select, strayKey } from './textEdit';
import { TextBar } from './TextControls';

/** Document point to the text's own space. */
const inText = (t: LayerTextData, x: number, y: number): Point => { const m = invert(textMatrix(t)); return m ? apply(m, x, y) : { x: NaN, y: NaN }; };
const within = (r: Rect, p: Point) => p.x >= r.x && p.y >= r.y && p.x <= r.x + r.w && p.y <= r.y + r.h;
/** How far outside the letters still counts as the text: 8 screen px, in text units. */
const slack = (t: LayerTextData, e: ToolEvent, s: Session) => { const p = inText(t, e.x, e.y), q = inText(t, e.x + 8 / scale(s), e.y); return Math.hypot(q.x - p.x, q.y - p.y); };
function textUnder(e: ToolEvent, s: Session): TextLayer | null {
  let hit: TextLayer | null = null;
  const d = s.committed.peek();
  walk(d.layers, l => { if (l.kind === 'text' && !l.lockPixels && within(inflate(textBounds(l.text), slack(l.text, e, s) / 2), inText(l.text, e.x, e.y)) && isShown(d, l.id)) hit = l; });
  return hit;
}
/** The word, line or paragraph around a caret. */
function around(t: string, i: number, clicks: number): [number, number] {
  if (clicks === 2) {
    for (const w of new Intl.Segmenter(undefined, { granularity: 'word' }).segment(t)) if (i < w.index + w.segment.length || w.index + w.segment.length === t.length) return [w.index, w.index + w.segment.length];
    return [i, i];
  }
  if (clicks > 3) return [0, t.length];
  const nl = t.indexOf('\n', i);
  return [t.lastIndexOf('\n', i - 1) + 1, nl < 0 ? t.length : nl];
}
/** Box handles: 0 left/top, 1 right/bottom, 0.5 middle. */
const HANDLES = [[0, 0], [0.5, 0], [1, 0], [1, 0.5], [1, 1], [0.5, 1], [0, 1], [0, 0.5]] as const;
const handleAt = (t: LayerTextData, b: Rect, h: readonly [number, number]) => textToDoc(t, { x: b.x + b.w * h[0], y: b.y + b.h * h[1] });

type Drag = { mode: 'new'; from: ToolEvent; to: Point } | { mode: 'select'; unit: [number, number]; clicks: number } | { mode: 'move'; from: Point; t: number[] } | { mode: 'box'; h: readonly [number, number]; b: number[] };
let drag: Drag | null = null, n = 0;

function overHandle(e: ToolEvent, s: Session): readonly [number, number] | null {
  const t = editing.peek()?.text, b = t && layoutText(t).box;
  return (b && HANDLES.find(h => { const p = handleAt(t, b, h); return Math.hypot(p.x - e.x, p.y - e.y) * scale(s) < 6; })) ?? null;
}
function newBox(d: Extract<Drag, { mode: 'new' }>): Rect | null {
  const w = d.to.x - d.from.x, h = d.to.y - d.from.y;
  return Math.hypot(w, h) < 1 ? null : { x: Math.min(d.from.x, d.to.x), y: Math.min(d.from.y, d.to.y), w: Math.abs(w), h: Math.abs(h) };
}
let cursor = 'text';

export const typeTool: Tool = {
  id: 'type', name: 'Type Tool', icon, group: 'type', Options: TextBar, cursor: () => cursor,
  deactivate() { commitText(); drag = null; },
  down(e, s) {
    if (e.button !== 0) return;
    let ed = editing.peek();
    n++;
    if (ed) {
      const { text } = ed, h = overHandle(e, s);
      if (h) { drag = { mode: 'box', h, b: [...text.boxBounds!] }; refocus(); return; }
      if (e.ctrl) { drag = { mode: 'move', from: e, t: [...(text.transform ?? [1, 0, 0, 1, 0, 0])] }; refocus(); return; }
      // A click away from the text finishes it, and does nothing else.
      if (!within(inflate(textBounds(text), slack(text, e, s) * 2), inText(text, e.x, e.y))) { commitText(); return; }
    } else {
      const l = e.shift ? null : textUnder(e, s);
      if (!l) { drag = { mode: 'new', from: e, to: e }; return; }
      beginText(s, l, false);
      ed = editing.peek();
      if (!ed) return;
    }
    const p = inText(ed.text, e.x, e.y), i = hitText(ed.text, p.x, p.y), unit: [number, number] = e.clicks > 1 ? around(ed.text.text, i, e.clicks) : [e.shift ? ed.anchor : i, i];
    drag = { mode: 'select', unit, clicks: e.clicks };
    select(...unit); refocus();
  },
  move(e, s) {
    const ed = editing.peek();
    if (drag?.mode === 'new') { drag.to = e.shift ? square(drag.from, e) : e; return; }
    if (!drag || !ed) return;
    if (drag.mode === 'move') { applyText({ transform: [...drag.t.slice(0, 4), drag.t[4] + e.x - drag.from.x, drag.t[5] + e.y - drag.from.y] }, `move ${n}`); return; }
    const p = inText(ed.text, e.x, e.y);
    if (drag.mode === 'box') {
      const { h, b } = drag, min = 4 / scale(s), q = [...b];
      if (h[0] !== 0.5) q[h[0] * 2] = h[0] ? Math.max(b[0] + min, p.x) : Math.min(b[2] - min, p.x);
      if (h[1] !== 0.5) q[h[1] * 2 + 1] = h[1] ? Math.max(b[1] + min, p.y) : Math.min(b[3] - min, p.y);
      applyText({ boxBounds: q }, `box ${n}`);
      return;
    }
    const i = hitText(ed.text, p.x, p.y), [a, b] = drag.unit;
    if (drag.clicks < 2) { if (i !== ed.focus) select(a, i); return; }
    const [c, d] = around(ed.text.text, i, drag.clicks);
    if (c < a) select(b, c); else select(a, Math.max(b, d));
  },
  up(e, s) {
    const d = drag;
    drag = null;
    if (d?.mode !== 'new') return;
    const r = newBox(d);
    if (r && Math.hypot(e.sx - d.from.sx, e.sy - d.from.sy) > 4) newTextLayer(s, newText([1, 0, 0, 1, r.x, r.y], [0, 0, r.w, r.h]));
    else newTextLayer(s, newText([1, 0, 0, 1, d.from.x, d.from.y]));
  },
  cancel() { drag = null; },
  hover(e, s) { cursor = overHandle(e, s) ? 'pointer' : editing.peek() && e.ctrl ? 'move' : 'text'; },
  key: e => strayKey(e),
  overlay(g, v, s) {
    if (drag?.mode === 'new') { const r = newBox(drag); if (r) outline(g, v, corners(r)); }
    const e = editing.peek();
    if (!e || e.s !== s) return;
    const { text } = e, box = layoutText(text).box, [a, b] = rangeOf(e), quad = (r: Rect) => corners(r).map(p => textToDoc(text, p));
    if (box) {
      outline(g, v, quad(box));
      g.fillStyle = '#fff'; g.strokeStyle = '#222'; g.lineWidth = 1;
      for (const h of HANDLES) { const q = handleAt(text, box, h), p = v.toScreen(q.x, q.y); g.beginPath(); g.rect(Math.round(p.x) - 3.5, Math.round(p.y) - 3.5, 7, 7); g.fill(); g.stroke(); }
    }
    g.fillStyle = 'rgba(56,132,255,.38)';
    for (const r of selectionRects(text, a, b)) { path(g, v, quad(r)); g.fill(); }
    if (a !== b || !caretOn) return;
    const [p, q] = caretAt(text, e.focus).map(k => { const d = textToDoc(text, k); return v.toScreen(d.x, d.y); });
    for (const [c, w] of [['#fff', 3], ['#000', 1.25]] as const) { g.strokeStyle = c; g.lineWidth = w; g.beginPath(); g.moveTo(p.x, p.y); g.lineTo(q.x, q.y); g.stroke(); }
  },
};
const square = (a: Point, b: Point): Point => { const d = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y)); return { x: a.x + Math.sign(b.x - a.x) * d, y: a.y + Math.sign(b.y - a.y) * d }; };
function path(g: CanvasRenderingContext2D, v: ViewXform, quad: readonly Point[]): void {
  g.beginPath();
  for (const q of quad) { const p = v.toScreen(q.x, q.y); g.lineTo(p.x, p.y); }
  g.closePath();
}
function outline(g: CanvasRenderingContext2D, v: ViewXform, quad: readonly Point[]): void {
  path(g, v, quad);
  g.lineWidth = 1; g.strokeStyle = 'rgba(255,255,255,.8)'; g.stroke();
  g.setLineDash([3, 3]); g.strokeStyle = '#000'; g.stroke(); g.setLineDash([]);
}
/** Open a text layer for editing with everything selected: double-click on its thumbnail. */
export function openTextEditor(s: Session, layerId: number): void {
  const l = findLayer(s.committed.peek(), layerId);
  if (l?.kind !== 'text') return;
  selectTool('type');
  beginText(s, l, false);
  if (editing.peek()?.layer.id === layerId) { select(0, l.text.text.length); redrawOverlay(); }
}
