import { activeLayer, type Doc, findLayer, hasPixels, updateLayer } from '../core/model';
import { TileImage } from '../core/tiles';
import type { Session } from './session';

/**
 * What painting, filling, filters and adjustments act on right now: the active layer's pixels, its
 * mask (session.editMask) or the selection itself (session.quickMask).
 * ch 1 targets take luminance: white reveals/selects.
 */
export interface EditTarget {
  kind: 'pixels' | 'mask' | 'quickmask';
  layerId: number | null;
  image: TileImage;
  /** Keep existing alpha. */
  lockAlpha: boolean;
  /** Limits edits; null for unrestricted. (Always null in quick mask.) */
  selection: TileImage | null;
  /** Put a new image back into a document. */
  put(d: Doc, image: TileImage): Doc;
}
/** Returns a sentence to show the user when nothing can be edited. */
export function editTarget(s: Session, d: Doc = s.committed.peek()): EditTarget | string {
  if (s.quickMask.peek()) {
    const { width, height } = d;
    return { kind: 'quickmask', layerId: null, image: d.selection ?? QM_EMPTY, lockAlpha: false, selection: null, put: (x, image) => ({ ...x, selection: image.crop({ x: 0, y: 0, w: width, h: height }) }) };
  }
  const l = activeLayer(d);
  if (!l || d.active.length !== 1) return d.active.length > 1 ? 'Select a single layer first.' : 'Select a layer first.';
  // Adjustment and fill layers have nothing else to edit, so their mask is the target without having to pick it.
  if (l.mask && (s.editMask.peek() || l.kind === 'adjustment' || l.kind === 'fill')) return { kind: 'mask', layerId: l.id, image: l.mask.image, lockAlpha: false, selection: d.selection, put: (x, image) => updateLayer(x, l.id, o => ({ ...o, mask: o.mask && { ...o.mask, image } })) };
  if (!hasPixels(l)) return `"${l.name}" has no pixels. Select a pixel layer or its mask.`;
  if (l.kind !== 'raster') return `"${l.name}" is a ${l.kind} layer. Rasterize it first (Layer > Rasterize Layer).`;
  if (l.lockPixels) return `"${l.name}" is locked.`;
  if (!l.visible) return `"${l.name}" is hidden.`;
  return { kind: 'pixels', layerId: l.id, image: l.image, lockAlpha: l.lockAlpha, selection: d.selection, put: (x, image) => (findLayer(x, l.id) ? updateLayer(x, l.id, o => ({ ...o, image }) as typeof o) : x) };
}
const QM_EMPTY = TileImage.empty(1, 0);
