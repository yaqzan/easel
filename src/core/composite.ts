import { docRect, effectiveMask, hasPixels, type Doc, type Layer } from './model';
import { intersect, isEmpty, type Rect } from './geom';
import type { Pixels } from './tiles';

/** CPU compositor: the reference result, used for export, merging, sampling and tests. STUB: normal blend only. */
export interface CompositeOptions { /** Skip these layer ids. */ hide?: ReadonlySet<number> }
/** Flat straight RGBA of the visible document over region r (default: the canvas). */
export const compositeDoc = (d: Doc, r: Rect = docRect(d), o: CompositeOptions = {}): Pixels => compositeLayers(d.layers, r, o);
/** Composite just these layers (bottom to top) onto transparency. */
export function compositeLayers(layers: readonly Layer[], r: Rect, o: CompositeOptions = {}): Pixels {
  const out = new Uint8ClampedArray(r.w * r.h * 4);
  const go = (ls: readonly Layer[]) => {
    for (const l of ls) {
      if (!l.visible || o.hide?.has(l.id)) continue;
      if (l.kind === 'group') { go(l.children); continue; }
      if (!hasPixels(l)) continue;
      const b = l.image.tileBounds(), q = b && intersect(b, r);
      if (!q || isEmpty(q)) continue;
      const src = l.image.read(q), m = effectiveMask(l)?.read(q);
      for (let y = 0; y < q.h; y++) for (let x = 0; x < q.w; x++) {
        const i = y * q.w + x, sa = (src[i * 4 + 3] / 255) * l.opacity * l.fill * (m ? m[i] / 255 : 1);
        if (!sa) continue;
        const j = ((y + q.y - r.y) * r.w + x + q.x - r.x) * 4, da = out[j + 3] / 255, a = sa + da * (1 - sa);
        for (let c = 0; c < 3; c++) out[j + c] = (src[i * 4 + c] * sa + out[j + c] * da * (1 - sa)) / a;
        out[j + 3] = a * 255;
      }
    }
  };
  go(layers);
  return out;
}
