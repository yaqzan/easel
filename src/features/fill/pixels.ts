import { compositeDoc } from '../../core/composite';
import { scaling, type Mat3, type Rect } from '../../core/geom';
import { insertAt, rasterLayer, type Doc } from '../../core/model';
import { transformImage } from '../../core/resample';
import { TileImage, type Pixels } from '../../core/tiles';
import { toWorking, type Plan } from './crop';
import { hideSeam } from './seam';

/** The pixel work of a fill. All but withFill runs in the file worker. */

/** The visible picture and the selection at the size the model draws. `selection` covers plan.rect. */
export function working(doc: Doc, plan: Plan, selection: Pixels): { picture: Pixels; mask: Pixels } {
  const { rect, width, height } = plan, m = toWorking(plan), all = { x: 0, y: 0, w: width, h: height }, px = compositeDoc(doc, rect);
  const picture = transformImage(TileImage.from(4, rect, onWhite(px)), m, 'lanczos', undefined, rect).read(all);
  return { picture, mask: smallMask(TileImage.from(1, rect, selection), plan) };
}
/** In place: see-through parts turn white. */
export function onWhite(px: Pixels): Pixels {
  for (let i = 0; i < px.length; i += 4) {
    const a = px[i + 3];
    if (a < 255) { for (let c = i; c < i + 3; c++) px[c] = 255 + (px[c] - 255) * a / 255; px[i + 3] = 255; }
  }
  return px;
}
/** Lanczos would ring: faint selection where there is none. */
const smallMask = (mask: TileImage, plan: Plan): Pixels => transformImage(mask, toWorking(plan), 'bilinear', undefined, plan.rect).read({ x: 0, y: 0, w: plan.width, h: plan.height });
/** What becomes the layer: the result with its edge hidden, at document size and in its old place. */
export function layerImage(sent: TileImage, result: TileImage, mask: TileImage, plan: Plan): TileImage {
  const { rect, width, height } = plan, all = { x: 0, y: 0, w: width, h: height };
  return unscaled(TileImage.from(4, all, hideSeam(sent.read(all), result.read(all), smallMask(mask, plan), width, height)), width, height, rect);
}
/** A result back at document size and in its old place. */
export function unscaled(result: TileImage, width: number, height: number, r: Rect): TileImage {
  const s = scaling(r.w / width, r.h / height), m: Mat3 = [s[0], 0, r.x, 0, s[4], r.y, 0, 0, 1];
  return transformImage(result, m, 'lanczos', undefined, { x: 0, y: 0, w: width, h: height });
}

export const greyToRgba = (grey: Pixels): Pixels => {
  const out = new Uint8ClampedArray(grey.length * 4);
  for (let i = 0, d = 0; i < grey.length; i++, d += 4) { out[d] = out[d + 1] = out[d + 2] = grey[i]; out[d + 3] = 255; }
  return out;
};
export const rgbaToGrey = (rgba: Pixels): Pixels => { const out = new Uint8ClampedArray(rgba.length / 4); for (let i = 0; i < out.length; i++) out[i] = rgba[i * 4]; return out; };

/** The whole result as the top layer, since the model saw the picture with every layer in it. Shows only what was selected; painting its mask reveals more. */
export function withFill(d: Doc, name: string, image: TileImage, mask: TileImage): Doc {
  const l = { ...rasterLayer(name, image), mask: { image: mask, enabled: true, linked: true } };
  return { ...insertAt(d, null, d.layers.length, [l]), active: [l.id] };
}
