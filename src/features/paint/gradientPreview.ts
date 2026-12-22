import { batch } from '@preact/signals';
import type { Session } from '../../app/session';
import type { EditTarget } from '../../app/target';
import { lum } from '../../core/color';
import { corners, IDENTITY, mul, rotation, scaling, translation, type Mat3, type Point } from '../../core/geom';
import { paintGradient } from '../../core/gradient';
import { docRect, findLayer, groupLayer, mapLayers, rasterLayer, updateLayer, type BlendMode, type Doc, type Layer } from '../../core/model';
import { TileImage } from '../../core/tiles';
import { transformPreview } from '../../render';

/**
 * The gradient while its line is being dragged. Moved, turned or scaled, a gradient is still the same gradient,
 * so a small drawing of it sent through a matrix by the renderer follows the pointer at any canvas size.
 */
type Style = Parameters<typeof paintGradient>[1];
export interface Look { style: Style; ramp: Uint8ClampedArray; mode: BlendMode; /** 0..1 */ opacity: number }

/** Side of the small drawing, in pixels. */
const SIDE = 1100;
let shown: { s: Session; octave: number; matrices(m: Mat3): Map<number, Mat3> } | null = null;

/** False when this target can't be previewed this way. */
export function previewGradient(s: Session, d: Doc, t: EditTarget, a: Point, b: Point, o: Look): boolean {
  const len = Math.hypot(b.x - a.x, b.y - a.y), octave = Math.floor(Math.log2(Math.max(1, len))), unit = 2 ** octave;
  // The drawing is centred on the start of the line and reaches the farthest corner whichever way it is turned.
  const reach = Math.max(...corners(docRect(d)).map(c => Math.hypot(c.x - a.x, c.y - a.y))), k = Math.max(1, (2 * reach) / SIDE);
  return batch(() => {
    if (shown?.s !== s || shown.octave !== octave) {
      const n = Math.ceil(reach / k) + 2, r = { x: -n, y: -n, w: 2 * n, h: 2 * n }, st = stage(s, d, t, o, () => paintGradient(r, o.style, { x: 0, y: 0 }, { x: unit / k, y: 0 }, o.ramp), r);
      if (!st) return false;
      shown = { s, octave, matrices: st.matrices };
      s.preview(st.doc, d);
    }
    transformPreview.value = shown.matrices(mul(translation(a.x, a.y), mul(rotation(Math.atan2(b.y - a.y, b.x - a.x)), scaling((k * len) / unit, (k * len) / unit))));
    return true;
  });
}
export function endPreview(s: Session): void { batch(() => { shown = null; transformPreview.value = null; s.preview(null); }); }

/** The document with the small gradient in place, and which layers the matrix applies to. */
function stage(s: Session, d: Doc, t: EditTarget, o: Look, draw: () => Uint8ClampedArray<ArrayBuffer>, r: { x: number; y: number; w: number; h: number }): { doc: Doc; matrices(m: Mat3): Map<number, Mat3> } | null {
  const l = t.layerId != null ? findLayer(d, t.layerId) : null;
  // Styles are drawn from the finished pixels.
  if (!l || l.effects || l.vectorMask) return null;
  const { kind: _, image: __, psd: ___, ...look } = l as Layer & { image?: TileImage };
  // Everything about the layer but its pixels goes onto a group around it.
  const wrap = (extra: Layer[], mask = l.mask) => {
    const inner = { ...l, id: rasterLayer('').id, mask: null, opacity: 1, fill: 1, blend: 'normal', clip: false, visible: true } as Layer;
    return { inner, doc: { ...d, layers: mapLayers(d.layers, l.id, () => ({ ...groupLayer(l.name, [inner, ...extra]), ...look, mask, open: false }) as Layer) } };
  };
  if (t.kind === 'pixels') {
    const g: Layer = { ...rasterLayer('', TileImage.from(4, r, draw())), blend: o.mode, opacity: o.opacity, clip: t.lockAlpha, mask: t.selection && { image: t.selection, enabled: true, linked: false } };
    return { doc: wrap([g]).doc, matrices: m => new Map([[g.id, m]]) };
  }
  // A mask can only be stood in for when the gradient replaces all of it.
  if (!l.mask || t.selection || s.soloMask.peek() != null || o.mode !== 'normal' || o.opacity < 1 || o.ramp.some((v, i) => i % 4 === 3 && v < 255)) return null;
  const px = draw(), v = new Uint8ClampedArray(px.length / 4);
  for (let i = 0; i < v.length; i++) v[i] = lum(px[i * 4], px[i * 4 + 1], px[i * 4 + 2]);
  const mask = { image: TileImage.from(1, r, v), enabled: true, linked: true };
  if (l.kind === 'group' || l.kind === 'adjustment')
    return { doc: updateLayer(d, l.id, { mask }), matrices: m => new Map([[l.id, m], ...(l.kind === 'group' ? l.children.map(c => [c.id, IDENTITY] as const) : [])]) };
  const { inner, doc } = wrap([], mask);
  return { doc, matrices: m => new Map([[l.id, m], [inner.id, IDENTITY]]) };
}
