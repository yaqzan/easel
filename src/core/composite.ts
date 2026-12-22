import { adjuster } from './adjust';
import { blendIndex, blendRGB, dissolves, fillIsSpecial } from './blend';
import { effectPasses, NO_EFFECTS, type EffectPass } from './effects';
import { boundsOfTransformed, intersect, isEmpty, union, type Mat3, type Rect } from './geom';
import { docRect, effectiveMask, type Adjustment, type BlendMode, type Doc, type Layer } from './model';
import { TILE, type Pixels, type TileImage } from './tiles';

/**
 * Layer compositing. `runStack` decides WHAT is drawn in which order (groups, clipping, styles,
 * adjustments); a Backend decides how. The CPU backend below is the reference, used for export, merging,
 * sampling and tests; render/compositor.ts is the GPU one. Sharing the walk keeps them in agreement.
 *
 * Targets hold premultiplied float colour. For a source with coverage a over a backdrop with alpha ab:
 *   colour = (1-a) * backdrop + a * (ab * B(backdrop, source) + (1-ab) * source),  alpha = a + ab - a*ab
 * "atop" (clipped layers) keeps the backdrop's alpha and drops the (1-ab) term.
 */
export interface Paint { blend: BlendMode; opacity: number; fill: number; atop: boolean }
/** An image, optionally seen through a document-space matrix (GPU transform preview only). */
export interface Placed { image: TileImage; m: Mat3 | null }
export interface Backend<T> {
  /** Document rect every target covers. */
  readonly region: Rect;
  fresh(): T;
  clone(t: T): T;
  free(t: T): void;
  image(dst: T, src: Placed, mask: Placed | null, p: Paint): void;
  /** Blend a finished target. `solid` ignores its alpha except where it is zero. */
  merge(dst: T, src: T, mask: Placed | null, p: Paint, solid?: boolean): void;
  /** dst = mix(dst, src, opacity * mask * shape alpha). */
  lerp(dst: T, src: T, mask: Placed | null, shape: T | null, opacity: number, dissolve: boolean): void;
  adjust(dst: T, adj: Adjustment, mask: Placed | null, p: Paint): void;
}
/** `canvas` places style gradients that are aligned with the document. */
export interface StackOptions { hide?: ReadonlySet<number>; transforms?: ReadonlyMap<number, Mat3>; canvas?: Rect }

const EVERYWHERE: Rect = { x: -1e8, y: -1e8, w: 2e8, h: 2e8 };
const reachCache = new WeakMap<Layer, { r: Rect | null }>();
export const passesOf = (l: Layer, canvas?: Rect) => (l.effects && l.kind !== 'adjustment' ? effectPasses(l, canvas) : NO_EFFECTS);
/** Conservative bounds of the pixels this layer can change. Adjustments reach everywhere their mask does. */
export function layerReach(l: Layer, { transforms, canvas }: StackOptions = {}, inherited: Mat3 | null = null): Rect | null {
  const m = transforms?.get(l.id) ?? inherited;
  if (!transforms) { const hit = reachCache.get(l); if (hit) return hit.r; }
  let r: Rect | null = null;
  if (l.kind === 'adjustment') {
    const k = effectiveMask(l), b = k && k.fill === 0 ? k.tileBounds() : EVERYWHERE;
    r = b && b !== EVERYWHERE && m && l.mask?.linked !== false ? boundsOfTransformed(m, b) : b;
  } else {
    const p = passesOf(l, canvas), own = [...p.below, ...p.inside, ...p.above].map(e => e.image.tileBounds());
    if (l.kind !== 'group') own.push(l.image.tileBounds());
    for (const b of own) if (b) r = union(r, m ? boundsOfTransformed(m, b) : b);
    if (l.kind === 'group') for (const c of l.children) r = union(r, layerReach(c, { transforms, canvas }, m));
  }
  if (!transforms) reachCache.set(l, { r });
  return r;
}

const PLAIN: Paint = { blend: 'normal', opacity: 1, fill: 1, atop: false };
/** Composite `layers` (bottom to top) into acc. */
export function runStack<T>(k: Backend<T>, acc: T, layers: readonly Layer[], o: StackOptions = {}, atop = false, inherited: Mat3 | null = null, clips = false): void {
  const shown = (l: Layer) => { const r = l.visible && !o.hide?.has(l.id) && layerReach(l, o, inherited); return !!r && !isEmpty(intersect(r, k.region)); };
  for (let i = 0; i < layers.length;) {
    const l = layers[i++], from = i;
    // Layers clipped to l follow it directly. In a clipped run (clips = true) that is already settled.
    if (!clips) while (i < layers.length && layers[i].clip) i++;
    if (!shown(l)) continue;
    const clipped = layers.slice(from, i).filter(shown);
    const m = o.transforms?.get(l.id) ?? inherited, em = effectiveMask(l);
    const mask: Placed | null = em && { image: em, m: l.mask?.linked === false ? null : m };
    const { below, inside, above } = passesOf(l, o.canvas);
    const pass = (dst: T, p: EffectPass, opacity: number) => k.image(dst, { image: p.image, m }, null, { blend: p.blend, opacity: p.opacity * opacity, fill: 1, atop });
    for (const p of below) pass(acc, p, l.opacity);
    // A group with something clipped to it has to be one image, so it stops passing through (even while the clipped layer is hidden).
    const through = l.kind === 'group' && l.blend === 'pass through' && i === from && !inside.length, simple = !clipped.length && !inside.length;
    const paint: Paint = { blend: l.blend, opacity: l.opacity, fill: l.fill, atop };
    if (l.kind === 'adjustment') {
      if (simple) k.adjust(acc, l.adj, mask, paint);
      else {
        // Clipped to an adjustment: the clipped layers live inside its mask, over the adjusted backdrop.
        const t = k.clone(acc);
        k.adjust(t, l.adj, null, { ...paint, opacity: 1 });
        runStack(k, t, clipped, o, true, inherited, true);
        k.lerp(acc, t, mask, null, l.opacity, false);
        k.free(t);
      }
    } else if (l.kind === 'group' && through) {
      const a = l.opacity * l.fill;
      if (a >= 1 && !mask) runStack(k, acc, l.children, o, atop, m);
      else {
        const t = k.clone(acc);
        runStack(k, t, l.children, o, atop, m);
        k.lerp(acc, t, mask, null, a, false);
        k.free(t);
      }
    } else if (l.kind !== 'group' && simple) k.image(acc, { image: l.image, m }, mask, paint);
    else {
      const e = k.fresh();
      if (l.kind === 'group') runStack(k, e, l.children, o, false, m);
      else k.image(e, { image: l.image, m }, null, PLAIN);
      runStack(k, e, clipped, o, true, inherited, true);
      if (!inside.length) k.merge(acc, e, mask, paint);
      else {
        // Interior effects ignore Fill and the layer's mode: draw layer then effects as if solid, then
        // fade the lot in through the layer's shape so soft edges don't get covered twice.
        const t = k.clone(acc), dissolve = l.blend === 'dissolve';
        k.merge(t, e, null, { ...paint, blend: dissolve ? 'normal' : l.blend, opacity: 1 }, true);
        for (const p of inside) pass(t, p, 1);
        k.lerp(acc, t, mask, e, l.opacity, dissolve);
        k.free(t);
      }
      k.free(e);
    }
    for (const p of above) pass(acc, p, l.opacity);
  }
}

// ---- CPU backend --------------------------------------------------------------------------------

const adjusters = new WeakMap<Adjustment, (d: Uint8ClampedArray) => void>();
/** Half-up rounding with a nudge, so exact halves land on the same side as in the shader. */
const to8 = (v: number) => Math.floor(v * 255 + 0.501);
const tmp = new Float64Array(3);

interface Target { d: Float32Array; used: boolean }
class CpuBackend implements Backend<Target> {
  region: Rect = { x: 0, y: 0, w: 0, h: 0 };
  private pool: Target[] = [];
  constructor(private readonly size: number) {}

  private take(): Target { return this.pool.pop() ?? { d: new Float32Array(this.size * 4), used: false }; }
  fresh(): Target { const t = this.take(); if (t.used) t.d.fill(0); t.used = false; return t; }
  clone(s: Target): Target { const t = this.take(); t.d.set(s.d); t.used = s.used; return t; }
  free(t: Target): void { this.pool.push(t); }

  /** Mask values over the region; null = no mask, false = hidden everywhere here. */
  private mask(p: Placed | null): Pixels | null | false {
    if (!p) return null;
    let any = false;
    p.image.eachTile(this.region, () => { any = true; });
    return any ? p.image.read(this.region) : p.image.fill === 255 ? null : p.image.fill === 0 ? false : p.image.read(this.region);
  }

  image(dst: Target, src: Placed, mask: Placed | null, p: Paint): void {
    const mk = this.mask(mask), { region: R } = this, D = dst.d;
    if (mk === false) return;
    const put = painter(D, p), quick = p.blend === 'normal' && !p.atop, k = p.opacity * p.fill / 255;
    src.image.eachTile(R, (t, tr, q) => {
      dst.used = true;
      for (let y = q.y; y < q.y + q.h; y++) {
        let s = ((y - tr.y) * TILE + q.x - tr.x) * 4, i = (y - R.y) * R.w + q.x - R.x;
        for (let x = q.x; x < q.x + q.w; x++, s += 4, i++) {
          const sa = t[s + 3];
          if (!sa) continue;
          const c = mk ? mk[i] / 255 : 1;
          if (!c) continue;
          if (!quick) { put(i * 4, t[s] / 255, t[s + 1] / 255, t[s + 2] / 255, (sa / 255) * c, x, y); continue; }
          const a = sa * k * c, j = i * 4;
          if (a >= 1) { D[j] = t[s] / 255; D[j + 1] = t[s + 1] / 255; D[j + 2] = t[s + 2] / 255; D[j + 3] = 1; continue; }
          const n = 1 - a, w = a / 255;
          D[j] = D[j] * n + t[s] * w; D[j + 1] = D[j + 1] * n + t[s + 1] * w; D[j + 2] = D[j + 2] * n + t[s + 2] * w; D[j + 3] = D[j + 3] * n + a;
        }
      }
    });
  }

  merge(dst: Target, src: Target, mask: Placed | null, p: Paint, solid = false): void {
    const mk = this.mask(mask), { region: R } = this, S = src.d;
    if (mk === false || !src.used) return;
    dst.used = true;
    const put = painter(dst.d, p);
    for (let y = 0, i = 0; y < R.h; y++) for (let x = 0; x < R.w; x++, i++) {
      const j = i * 4, a = S[j + 3], c = mk ? mk[i] / 255 : 1;
      if (a > 0 && c) put(j, S[j] / a, S[j + 1] / a, S[j + 2] / a, (solid ? 1 : a) * c, x + R.x, y + R.y);
    }
  }

  lerp(dst: Target, src: Target, mask: Placed | null, shape: Target | null, opacity: number, dissolve: boolean): void {
    const mk = this.mask(mask), { region: R } = this, D = dst.d, S = src.d;
    if (mk === false) return;
    dst.used = true;
    for (let y = 0, i = 0; y < R.h; y++) for (let x = 0; x < R.w; x++, i++) {
      const j = i * 4;
      let w = opacity * (mk ? mk[i] / 255 : 1) * (shape ? shape.d[j + 3] : 1);
      if (dissolve) w = dissolves(w, x + R.x, y + R.y) ? 1 : 0;
      if (w > 0) for (let c = j; c < j + 4; c++) D[c] += (S[c] - D[c]) * w;
    }
  }

  adjust(dst: Target, adj: Adjustment, mask: Placed | null, p: Paint): void {
    const mk = this.mask(mask), { region: R } = this, D = dst.d, n = R.w * R.h;
    if (mk === false || !dst.used) return;
    let fn = adjusters.get(adj);
    if (!fn) adjusters.set(adj, (fn = adjuster(adj)));
    // Adjustments work on 8-bit colour, like the tables behind them.
    const px = new Uint8ClampedArray(n * 4);
    for (let j = 0; j < n * 4; j += 4) { const a = D[j + 3]; if (a > 0) { px[j] = to8(D[j] / a); px[j + 1] = to8(D[j + 1] / a); px[j + 2] = to8(D[j + 2] / a); px[j + 3] = 255; } }
    fn(px);
    const put = painter(D, { ...p, atop: true });
    for (let y = 0, i = 0; y < R.h; y++) for (let x = 0; x < R.w; x++, i++) {
      const j = i * 4, c = mk ? mk[i] / 255 : 1;
      if (D[j + 3] > 0 && c) put(j, px[j] / 255, px[j + 1] / 255, px[j + 2] / 255, c, x + R.x, y + R.y);
    }
  }
}

/** Returns put(offset, r, g, b, coverage, x, y): blend one straight-colour source pixel into D. */
function painter(D: Float32Array, p: Paint) {
  const mode = blendIndex(p.blend), dissolve = p.blend === 'dissolve', { atop } = p;
  const f = fillIsSpecial(p.blend) ? p.fill : 1, k = p.opacity * (fillIsSpecial(p.blend) ? 1 : p.fill);
  return (j: number, r: number, g: number, b: number, cover: number, x: number, y: number): void => {
    let a = cover * k;
    if (dissolve) a = dissolves(a, x, y) ? 1 : 0;
    if (a <= 0) return;
    const ab = D[j + 3], n = 1 - a;
    if (mode < 2) { const w = atop ? a * ab : a; D[j] = D[j] * n + r * w; D[j + 1] = D[j + 1] * n + g * w; D[j + 2] = D[j + 2] * n + b * w; }
    else {
      const w = a * ab, v = atop ? 0 : (1 - ab) * a * f;
      if (ab > 0) blendRGB(mode, Math.min(1, D[j] / ab), Math.min(1, D[j + 1] / ab), Math.min(1, D[j + 2] / ab), r, g, b, f, tmp);
      D[j] = D[j] * n + tmp[0] * w + r * v; D[j + 1] = D[j + 1] * n + tmp[1] * w + g * v; D[j + 2] = D[j + 2] * n + tmp[2] * w + b * v;
    }
    if (!atop) D[j + 3] = ab + (1 - ab) * a * f;
  };
}

/** CPU compositor entry points. */
export interface CompositeOptions { /** Skip these layer ids. */ hide?: ReadonlySet<number>; /** Document rect, for styles aligned with it. compositeDoc fills it in. */ canvas?: Rect }
/** Flat straight RGBA of the visible document over region r (default: the canvas). */
export const compositeDoc = (d: Doc, r: Rect = docRect(d), o: CompositeOptions = {}): Pixels => compositeLayers(d.layers, r, { canvas: docRect(d), ...o });
/** Composite just these layers (bottom to top) onto transparency. */
export function compositeLayers(layers: readonly Layer[], r: Rect, o: CompositeOptions = {}): Pixels {
  const out = new Uint8ClampedArray(Math.max(0, r.w) * Math.max(0, r.h) * 4), k = new CpuBackend(TILE * TILE);
  // One tile-sized block at a time keeps the float buffers in cache and skips layers that aren't there.
  for (let by = 0; by < r.h; by += TILE) for (let bx = 0; bx < r.w; bx += TILE) {
    const w = Math.min(TILE, r.w - bx), h = Math.min(TILE, r.h - by);
    k.region = { x: r.x + bx, y: r.y + by, w, h };
    const acc = k.fresh();
    runStack(k, acc, layers, o);
    if (acc.used) for (let y = 0; y < h; y++) {
      let i = y * w * 4, j = ((by + y) * r.w + bx) * 4;
      for (let x = 0; x < w; x++, i += 4, j += 4) {
        const a = acc.d[i + 3];
        if (a * 255 < 0.5) continue;
        const q = 255 / a;
        out[j] = acc.d[i] * q; out[j + 1] = acc.d[i + 1] * q; out[j + 2] = acc.d[i + 2] * q; out[j + 3] = a * 255;
      }
    }
    k.free(acc);
  }
  return out;
}
