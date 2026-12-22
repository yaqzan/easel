import { runStack, type Backend, type Paint, type Placed } from '../composite';
import { dissolves } from '../blend';
import type { Rect } from '../geom';
import type { Layer } from '../model';
import { TILE, type TileImage } from '../tiles';

/** The compositor with everything but alpha left out: a group's outline, at a fraction of the cost of its picture. */
class AlphaBackend implements Backend<Float32Array> {
  region: Rect = { x: 0, y: 0, w: 0, h: 0 };
  private readonly pool: Float32Array[] = [];
  private take() { return this.pool.pop() ?? new Float32Array(TILE * TILE); }
  fresh() { return this.take().fill(0); }
  clone(t: Float32Array) { const c = this.take(); c.set(t); return c; }
  free(t: Float32Array) { this.pool.push(t); }
  image(dst: Float32Array, src: Placed, mask: Placed | null, p: Paint) {
    if (p.atop) return;
    const { region: R } = this, { ch } = src.image, mk = mask && mask.image.read(R), k = (p.opacity * p.fill) / 255, dissolve = p.blend === 'dissolve';
    src.image.eachTile(R, (t, tr, q) => {
      for (let y = q.y; y < q.y + q.h; y++) for (let x = q.x, s = ((y - tr.y) * TILE + x - tr.x) * ch + ch - 1, i = (y - R.y) * R.w + x - R.x; x < q.x + q.w; x++, s += ch, i++) {
        let a = t[s] * k * (mk ? mk[i] / 255 : 1);
        if (dissolve) a = dissolves(a, x, y) ? 1 : 0;
        dst[i] += (1 - dst[i]) * a;
      }
    });
  }
  merge(dst: Float32Array, src: Float32Array, mask: Placed | null, p: Paint, solid = false) {
    if (!p.atop) this.each(mask, p.opacity * p.fill, p.blend === 'dissolve', (i, w) => { if (src[i] > 0) dst[i] += (1 - dst[i]) * w; }, solid ? null : src);
  }
  lerp(dst: Float32Array, src: Float32Array, mask: Placed | null, shape: Float32Array | null, opacity: number, dissolve: boolean) {
    this.each(mask, opacity, dissolve, (i, w) => { dst[i] += (src[i] - dst[i]) * w; }, shape);
  }
  adjust() { /* never changes alpha */ }
  private each(mask: Placed | null, opacity: number, dissolve: boolean, fn: (i: number, w: number) => void, cover: Float32Array | null) {
    const { region: R } = this, mk = mask && mask.image.read(R);
    for (let y = 0, i = 0; y < R.h; y++) for (let x = 0; x < R.w; x++, i++) {
      let w = opacity * (mk ? mk[i] / 255 : 1) * (cover ? cover[i] : 1);
      if (dissolve) w = dissolves(w, x + R.x, y + R.y) ? 1 : 0;
      if (w > 0) fn(i, w);
    }
  }
}
/** `img` (coverage) with region r replaced by the alpha of these layers put together. */
export function writeCoverage(img: TileImage, layers: readonly Layer[], r: Rect, canvas?: Rect): TileImage {
  const k = new AlphaBackend();
  return img.edit(r, (t, tr, p) => {
    k.region = p;
    const a = k.fresh();
    runStack(k, a, layers, { canvas });
    for (let y = 0, i = 0; y < p.h; y++) for (let x = 0, o = (p.y + y - tr.y) * TILE + p.x - tr.x; x < p.w; x++) t[o++] = a[i++] * 255;
    k.free(a);
  });
}
