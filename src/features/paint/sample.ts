import { editTarget, type EditTarget } from '../../app/target';
import type { Session } from '../../app/session';
import { compositeDoc } from '../../core/composite';
import { union, type Rect } from '../../core/geom';
import { docRect, findLayer, hasPixels, locate, walk, type Doc } from '../../core/model';
import { readRGBA } from '../../core/paint/shaders';
import { TileImage, type Pixels } from '../../core/tiles';
import type { SampleFrom } from './settings';

/** What painting acts on. A hidden or locked group covers the layers inside it. */
export function paintTarget(s: Session, d: Doc = s.committed.peek()): EditTarget | string {
  const t = editTarget(s, d);
  if (typeof t === 'string' || t.kind !== 'pixels') return t;
  let { lockAlpha } = t;
  for (let g = locate(d, t.layerId!)?.parent; g; g = locate(d, g.id)?.parent) {
    if (g.lockPixels) return `"${g.name}" is locked.`;
    if (!g.visible) return `"${g.name}" is hidden.`;
    lockAlpha ||= g.lockAlpha;
  }
  return { ...t, lockAlpha };
}
/** Reads what a tool copies from as flat RGBA: the edited image itself, or the visible picture. */
export function sampler(doc: Doc, t: EditTarget, from: SampleFrom): (r: Rect) => Pixels {
  if (from === 'current') return r => readRGBA(t.image, r);
  const hide = new Set<number>();
  if (from === 'below' && t.layerId != null) { let above = false; walk(doc.layers, l => { if (above && l.kind !== 'group') hide.add(l.id); if (l.id === t.layerId) above = true; }); }
  return r => compositeDoc(doc, r, { hide });
}
/** The canvas plus whatever the image already has outside it: the area tools may change. */
export const editable = (doc: Doc, image: TileImage): Rect => union(docRect(doc), image.bounds())!;

/** The edited image as it was in the state the History Brush paints from; a sentence when there is none. */
export function historyImage(s: Session, doc: Doc, t: EditTarget): TileImage | string {
  const old = s.brushSource.peek();
  if (old.width !== doc.width || old.height !== doc.height) return 'The history state you are painting from has a different canvas size.';
  if (t.kind === 'quickmask') return old.selection ?? TileImage.empty(1);
  const l = findLayer(old, t.layerId!), im = l && (t.kind === 'mask' ? l.mask?.image : hasPixels(l) ? l.image : null);
  return im || 'This layer does not exist in the history state you are painting from.';
}
