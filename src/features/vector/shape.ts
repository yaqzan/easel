import type { VectorContent } from 'ag-psd';
import type { Session } from '../../app/session';
import { currentGradient, fg, notify, persisted, session } from '../../app/state';
import { lum } from '../../core/color';
import { intersect, isEmpty } from '../../core/geom';
import { activeLayer, docRect, findLayer, insertAbove, layerBase, nextName, updateLayer, type BezierPath, type Doc, type Shape, type ShapeLayer, type ShapeStroke } from '../../core/model';
import { writeThrough } from '../../core/pixels';
import type { TileImage } from '../../core/tiles';
import { livePaths, liveShape, renderShape } from '../../core/vector';
import { paintTarget } from '../paint/sample';

/** CSS px per document px. */
export const viewScale = (s: Session) => s.view.peek().zoom / (window.devicePixelRatio || 1);

/** Drawing settings for new shapes. A 'fg' fill follows the foreground colour. */
export type Mode = 'shape' | 'path' | 'pixels';
export const shapeDefaults = persisted('shape', {
  mode: 'shape' as Mode, penMode: 'path' as Mode, fill: 'fg' as 'fg' | VectorContent | null, stroke: null as ShapeStroke | null,
  radius: 0, sides: 5, star: 0, weight: 4, arrowStart: false, arrowEnd: false,
});
export const setDefault = (p: Partial<typeof shapeDefaults.value>) => { shapeDefaults.value = { ...shapeDefaults.peek(), ...p }; };
export const newFill = (): VectorContent | null => { const f = shapeDefaults.value.fill; return f === 'fg' ? { type: 'color', color: fg.value } : f; };
export const newStroke = (): ShapeStroke => ({ color: { r: 0, g: 0, b: 0 }, width: 4, align: 'inside' });
export const gradientFill = (): VectorContent => ({ ...currentGradient.peek(), style: 'linear', angle: 90, scale: 1 });

export const withShape = (l: ShapeLayer, shape: Shape, d: Doc): ShapeLayer => ({ ...l, shape, image: renderShape(shape, docRect(d)) });
/** Add a shape layer above the active one. */
export function addShape(d: Doc, name: string, paths: BezierPath[], live?: Shape['live']): Doc {
  const shape: Shape = { paths, fill: newFill(), stroke: shapeDefaults.peek().stroke, ...(live && { live }) };
  return insertAbove(d, activeLayer(d)?.id ?? null, [{ ...layerBase(nextName(d, name)), kind: 'shape', shape, image: renderShape(shape, docRect(d)) }]);
}
export function shapeLayer(layerId?: number): ShapeLayer | null {
  const d = session.value?.doc.value, l = d && (layerId == null ? activeLayer(d) : findLayer(d, layerId));
  return l?.kind === 'shape' ? l : null;
}
/** Change the shape layer the controls describe. `live` previews; the next call without it makes the undo step. */
export function editShape(p: Partial<Shape> | ((s: Shape) => Shape), live = false, layerId?: number, label = 'Edit Shape'): void {
  const s = session.peek(), d = s?.committed.peek(), l = d && (layerId == null ? activeLayer(d) : findLayer(d, layerId));
  if (!s || !d || l?.kind !== 'shape') return;
  if (l.lockPixels) { if (!live) notify(`"${l.name}" is locked.`); return; }
  const next = typeof p === 'function' ? p(l.shape) : { ...l.shape, ...p };
  if (JSON.stringify(next) === JSON.stringify(l.shape)) { if (s.previewing) s.preview(null); return; }
  const doc = updateLayer<ShapeLayer>(d, l.id, withShape(l, next, d));
  if (live) s.preview(doc); else s.commit(label, doc);
}
/** Change radius, sides... of a shape that still has its parametric form. */
export function editLive(p: Partial<NonNullable<Shape['live']>>, preview = false, layerId?: number): void {
  editShape(s => { const l = liveShape(s); if (!l) return s; const live = { ...l, ...p }; return { ...s, live, paths: livePaths(live)!.map((q, i) => ({ ...q, operation: s.paths[i].operation })) }; }, preview, layerId);
}

/** Put pixels onto whatever is being painted on: the layer, its mask or the quick mask. False when nothing can be. */
export function paintImage(s: Session, img: TileImage, label: string): boolean {
  const d = s.committed.peek(), t = paintTarget(s, d), b = img.bounds(), r = b && intersect(b, docRect(d));
  if (typeof t === 'string') { notify(t); return false; }
  if (!r || isEmpty(r)) { notify('That is outside the canvas.'); return false; }
  const top = img.read(r), cur = t.image.read(r), n = r.w * r.h;
  for (let i = 0; i < n; i++) {
    const q = i * 4, a = top[q + 3] / 255;
    if (!a) continue;
    if (t.image.ch === 1) { cur[i] += (lum(top[q], top[q + 1], top[q + 2]) - cur[i]) * a; continue; }
    const k = (cur[q + 3] / 255) * (1 - a), o = a + k;
    for (let c = 0; c < 3; c++) cur[q + c] = (top[q + c] * a + cur[q + c] * k) / o;
    cur[q + 3] = o * 255;
  }
  s.commit(label, t.put(d, writeThrough(t.image, r, cur, t.selection, t.lockAlpha)));
  return true;
}
