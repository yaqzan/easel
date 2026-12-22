import circle from 'lucide-static/icons/circle.svg?raw';
import hexagon from 'lucide-static/icons/hexagon.svg?raw';
import slash from 'lucide-static/icons/slash.svg?raw';
import square from 'lucide-static/icons/square.svg?raw';
import { useState } from 'preact/hooks';
import { openDialog, type DialogProps } from '../../app/dialogs';
import type { Session } from '../../app/session';
import { redrawOverlay, type Tool } from '../../app/tools';
import type { Point, Rect } from '../../core/geom';
import type { BezierPath, Shape } from '../../core/model';
import { linePath, livePaths, renderShape } from '../../core/vector';
import { Check, Dialog, Num, Row } from '../../ui/kit';
import { pill, px } from '../transform/draw';
import { drawHits, snapPoint, targets, type Hit, type Targets } from '../transform/snap';
import { drawWork, strokeOutline } from './pathDraw';
import { pathToSelection } from './pathOps';
import { addShape, newFill, paintImage, shapeDefaults, viewScale } from './shape';
import { ShapeBar } from './ShapeControls';

type Kind = 'rect' | 'ellipse' | 'polygon' | 'line';
interface Drag { kind: Kind; from: Point; to: Point; shift: boolean; alt: boolean; space: boolean; sx: number; sy: number; snap: Targets; hits: Hit[]; last: Point }
let drag: Drag | null = null;
const LABEL: Record<Kind, [tool: string, layer: string]> = { rect: ['Rectangle Tool', 'Rectangle'], ellipse: ['Ellipse Tool', 'Ellipse'], polygon: ['Polygon Tool', 'Polygon'], line: ['Line Tool', 'Line'] };

/** Drag to a box: Shift keeps it square, Alt grows it from the first point. */
function boxOf(d: Drag): Rect {
  let w = d.to.x - d.from.x, h = d.to.y - d.from.y;
  if (d.shift) { const m = Math.max(Math.abs(w), Math.abs(h)); w = m * (Math.sign(w) || 1); h = m * (Math.sign(h) || 1); }
  const x0 = d.alt ? d.from.x - w : d.from.x, y0 = d.alt ? d.from.y - h : d.from.y, x1 = d.from.x + w, y1 = d.from.y + h;
  return { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
}
export function snap45(a: Point, b: Point): Point {
  const t = Math.round(Math.atan2(b.y - a.y, b.x - a.x) / (Math.PI / 4)) * (Math.PI / 4), k = (b.x - a.x) * Math.cos(t) + (b.y - a.y) * Math.sin(t);
  return { x: a.x + k * Math.cos(t), y: a.y + k * Math.sin(t) };
}
function endsOf(d: Drag): [Point, Point] {
  const b = d.shift ? snap45(d.from, d.to) : d.to;
  return [d.alt ? { x: 2 * d.from.x - b.x, y: 2 * d.from.y - b.y } : d.from, b];
}
function geometry(d: Drag): { paths: BezierPath[]; live?: Shape['live'] } | null {
  const o = shapeDefaults.peek();
  if (d.kind === 'line') { const [a, b] = endsOf(d); return Math.hypot(b.x - a.x, b.y - a.y) < 0.5 ? null : { paths: [linePath(a, b, o.weight, { start: o.arrowStart, end: o.arrowEnd })] }; }
  return fromBox(d.kind, boxOf(d));
}
function fromBox(kind: Exclude<Kind, 'line'>, rect: Rect) {
  const o = shapeDefaults.peek();
  if (rect.w < 0.5 || rect.h < 0.5) return null;
  const live: NonNullable<Shape['live']> = { type: kind, rect, ...(kind === 'rect' && { radius: Math.min(o.radius, rect.w / 2, rect.h / 2) }), ...(kind === 'polygon' && { sides: o.sides, ...(o.star && { star: o.star }) }) };
  return { paths: livePaths(live)!, live };
}
function make(s: Session, kind: Kind, g: { paths: BezierPath[]; live?: Shape['live'] }): void {
  const d = s.committed.peek(), o = shapeDefaults.peek(), [label, name] = LABEL[kind];
  if (o.mode === 'path') s.commit(label, { ...d, path: [...(d.path ?? []), ...g.paths] });
  else if (o.mode === 'pixels') paintImage(s, renderShape({ paths: g.paths, fill: newFill(), stroke: o.stroke }), label);
  else { s.editMask.value = false; s.commit(label, addShape(d, name, g.paths, g.live)); }
}

let size = { w: 200, h: 200, centre: false };
/** A click without a drag asks for exact numbers. */
const SizeDialog = ({ close }: DialogProps<typeof size>) => {
  const [v, set] = useState(size);
  return (
    <Dialog title="Create Shape" width={300} onOk={() => close(v)} onCancel={() => close(null)}>
      <Row><Num label="Width" unit=" px" width={70} min={1} max={30000} value={v.w} onInput={w => set({ ...v, w })} /><Num label="Height" unit=" px" width={70} min={1} max={30000} value={v.h} onInput={h => set({ ...v, h })} /></Row>
      <Check checked={v.centre} onChange={centre => set({ ...v, centre })}>From center</Check>
    </Dialog>
  );
};

const at = (d: Drag, e: { x: number; y: number }, s: Session): Point => {
  // Whole pixels keep straight edges sharp; snapping lines win over that.
  const r = snapPoint(e, d.snap, viewScale(s));
  d.hits = r.hits;
  return d.kind === 'line' ? r.p : { x: Math.round(r.p.x), y: Math.round(r.p.y) };
};
const shapeTool = (kind: Kind, icon: string): Tool => ({
  id: `shape-${kind}`, name: LABEL[kind][0], icon, group: 'shape', cursor: 'crosshair', Options: () => <ShapeBar type={kind} />,
  deactivate() { drag = null; },
  down(e, s) {
    if (e.button !== 0) return;
    drag = { kind, from: e, to: e, shift: e.shift, alt: e.alt, space: false, sx: e.sx, sy: e.sy, snap: targets(s.committed.peek(), viewScale(s)), hits: [], last: e };
    drag.from = drag.to = at(drag, e, s);
  },
  move(e, s) {
    if (!drag) return;
    drag.shift = e.shift; drag.alt = e.alt;
    if (drag.space) { const dx = e.x - drag.last.x, dy = e.y - drag.last.y, by = (p: Point) => ({ x: p.x + dx, y: p.y + dy }); drag.from = by(drag.from); drag.to = by(drag.to); drag.hits = []; }
    else drag.to = at(drag, e, s);
    drag.last = e;
  },
  up(e, s) {
    const d = drag;
    drag = null;
    if (!d) return;
    if (kind !== 'line' && Math.hypot(e.sx - d.sx, e.sy - d.sy) < 3) { void byNumbers(s, kind, d.from); return; }
    if (kind !== 'line') { const r = (p: Point) => ({ x: Math.round(p.x), y: Math.round(p.y) }); d.from = r(d.from); d.to = r(d.to); }
    const g = geometry(d);
    if (g) make(s, kind, g);
  },
  cancel() { drag = null; },
  key(e, s) {
    if (drag) { if (e.code === 'Space') { drag.space = true; return true; } return modifiers(e); }
    return e.ctrlKey && e.key === 'Enter' ? pathToSelection(s) : false;
  },
  overlay(g, v, s) {
    drawWork(g, v, s.doc.peek());
    const d = drag, shape = d && geometry(d);
    if (!d || !shape) return;
    strokeOutline(g, v, shape.paths);
    const b = boxOf(d), at = v.toScreen(d.to.x, d.to.y);
    if (d.kind === 'line') { const [p, q] = endsOf(d); pill(g, v, at.x + 14, at.y + 14, [`L  ${px(Math.hypot(q.x - p.x, q.y - p.y))}`, `${+((-Math.atan2(q.y - p.y, q.x - p.x) * 180) / Math.PI).toFixed(1)}\u00b0`]); }
    else pill(g, v, at.x + 14, at.y + 14, [`W  ${px(b.w)}`, `H  ${px(b.h)}`]);
    if (d.hits.length && !d.shift) drawHits(g, v, d.hits, b, s.doc.peek());
  },
});
async function byNumbers(s: Session, kind: Exclude<Kind, 'line'>, p: Point): Promise<void> {
  const v = await openDialog(SizeDialog);
  if (!v) return;
  size = v;
  const g = fromBox(kind, { x: p.x - (v.centre ? Math.round(v.w / 2) : 0), y: p.y - (v.centre ? Math.round(v.h / 2) : 0), w: v.w, h: v.h });
  if (g) make(s, kind, g);
}
/** Shift, Alt and Space act the moment they are pressed or let go, without waiting for the mouse. */
function modifiers(e: KeyboardEvent): boolean {
  if (!drag || !['Shift', 'Alt', ' '].includes(e.key)) return false;
  drag.shift = e.shiftKey; drag.alt = e.altKey;
  redrawOverlay();
  return true;
}
addEventListener('keyup', e => { if (drag && e.code === 'Space') drag.space = false; modifiers(e); });

export const shapeTools: Tool[] = [shapeTool('rect', square), shapeTool('ellipse', circle), shapeTool('polygon', hexagon), shapeTool('line', slash)];
