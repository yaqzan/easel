import { type AdjustLayer, activeLayer, type Doc, type FillLayer, insertAbove, locate } from '../../core/model';
import { TileImage } from '../../core/tiles';

/**
 * Put a new adjustment or fill layer above the active one. The selection becomes its mask and is used
 * up; without one the mask is plain white. Inside a clipping group the new layer joins it.
 */
export function placed<L extends AdjustLayer | FillLayer>(d: Doc, layer: L): Doc {
  const on = activeLayer(d), at = on && locate(d, on.id), clip = !!at && !!at.siblings[at.index + 1]?.clip;
  const mask = { image: d.selection ?? TileImage.empty(1, 255), enabled: true, linked: true };
  return { ...insertAbove(d, on?.id ?? null, [{ ...layer, clip, mask }]), selection: null };
}
