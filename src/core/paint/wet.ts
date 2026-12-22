import { dabKernel, dropEmpty, kernelAt, type BrushTip, type Dab } from '../brush';
import { clamp, inflate, intersect, isEmpty, type Rect } from '../geom';
import type { RGB } from '../model';
import { lum } from '../color';
import { TILE, TileImage, tileKey, type Pixels } from '../tiles';

/**
 * Tools that work on what is already on the canvas (blur, sharpen, smudge): every dab reads the result
 * of the ones before it. Dabs edit private tile copies; frame() freezes the ones that changed.
 * Colours are averaged premultiplied, so transparent neighbours don't bleed hidden colour.
 */
export interface WetOptions { kind: 'blur' | 'sharpen' | 'smudge'; /** 0..1 */ strength: number; lockAlpha: boolean; /** Smudge starts with this colour on the finger. */ finger?: RGB }

export class WetStroke {
  private readonly cur: Map<number, Pixels>;
  private readonly view: TileImage;
  private readonly own = new Map<number, Pixels>();
  private readonly frozen: Map<number, Pixels>;
  private readonly dirty = new Set<number>();
  private readonly clip: Rect;
  private carry: Float32Array | null = null;

  constructor(private readonly base: TileImage, clip: Rect, private readonly selection: TileImage | null, private readonly tip: BrushTip, private readonly o: WetOptions) {
    this.cur = new Map(base.tiles); this.frozen = new Map(base.tiles);
    this.view = new TileImage(base.ch, base.fill, this.cur, base.ox, base.oy);
    this.clip = clip;
  }

  dab({ x, y, size, cap }: Dab): void {
    const K = dabKernel(this.tip, size), { ch } = this.base, smudge = this.o.kind === 'smudge';
    const S = smudge ? Math.ceil(this.tip.size) + 4 : 0;
    const box: Rect = smudge ? { x: Math.floor(x - S / 2), y: Math.floor(y - S / 2), w: S, h: S }
      : { x: Math.floor(x - K.hx), y: Math.floor(y - K.hy), w: Math.ceil(x + K.hx) - Math.floor(x - K.hx), h: Math.ceil(y + K.hy) - Math.floor(y - K.hy) };
    const q = intersect(smudge ? box : inflate(box, 2), this.clip), part = intersect(box, this.clip);
    if (isEmpty(part)) return;
    const src = this.premultiplied(q), sel = this.selection?.read(part);
    let next: Float32Array;
    if (smudge) {
      const first = !this.carry, f = this.o.finger, keep = first && !f ? 0 : this.o.strength;
      const carry = (this.carry ??= new Float32Array(S * S * ch));
      if (first && f) { const c = ch === 4 ? [f.r, f.g, f.b, 255] : [lum(f.r, f.g, f.b)]; for (let i = 0; i < carry.length; i++) carry[i] = c[i % ch]; }
      for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
        // Past the edge of the picture the edge pixels repeat, so nothing gets pulled in from outside.
        const p = (clamp(box.y + j - q.y, 0, q.h - 1) * q.w + clamp(box.x + i - q.x, 0, q.w - 1)) * ch, d = (j * S + i) * ch;
        for (let c = 0; c < ch; c++) carry[d + c] = carry[d + c] * keep + src[p + c] * (1 - keep);
      }
      if (first && !f) return;
      next = carry;
    } else next = blur5(src, q.w, q.h, ch);

    const amount = smudge ? cap : this.o.strength * cap, sharpen = this.o.kind === 'sharpen';
    this.edit(part, (t, tr, p) => {
      for (let py = p.y; py < p.y + p.h; py++) for (let px = p.x; px < p.x + p.w; px++) {
        let m = kernelAt(K, px + 0.5 - x, py + 0.5 - y) * amount;
        if (sel) m *= sel[(py - part.y) * part.w + px - part.x] / 255;
        if (m <= 0) continue;
        const d = ((py - tr.y) * TILE + px - tr.x) * ch, s = ((py - q.y) * q.w + px - q.x) * ch;
        const n = smudge ? ((py - box.y) * S + px - box.x) * ch : s, k = sharpen ? -m : m;
        if (ch === 1) { t[d] = src[s] + (next[n] - src[s]) * k; continue; }
        const a0 = src[s + 3], a = sharpen ? a0 : a0 + (next[n + 3] - a0) * k;
        if (a <= 0 || (this.o.lockAlpha && !t[d + 3])) { if (!this.o.lockAlpha) t[d + 3] = a; continue; }
        for (let c = 0; c < 3; c++) t[d + c] = (src[s + c] + (next[n + c] - src[s + c]) * k) * 255 / a;
        if (!this.o.lockAlpha) t[d + 3] = a;
      }
    });
  }
  private premultiplied(r: Rect): Float32Array {
    const d = this.view.read(r), o = new Float32Array(d);
    if (this.base.ch === 4) for (let i = 0; i < d.length; i += 4) { const a = d[i + 3]; if (a !== 255) { o[i] *= a / 255; o[i + 1] *= a / 255; o[i + 2] *= a / 255; } }
    return o;
  }
  private edit(r: Rect, fn: (t: Pixels, tr: Rect, part: Rect) => void) {
    const { ox, oy, ch, fill } = this.base;
    for (let ty = Math.floor((r.y - oy) / TILE); ty * TILE + oy < r.y + r.h; ty++) for (let tx = Math.floor((r.x - ox) / TILE); tx * TILE + ox < r.x + r.w; tx++) {
      const k = tileKey(tx, ty), tr = this.base.tileRect(k);
      let t = this.own.get(k);
      if (!t) { t = this.cur.get(k)?.slice() ?? new Uint8ClampedArray(TILE * TILE * ch).fill(fill); this.own.set(k, t); this.cur.set(k, t); }
      this.dirty.add(k);
      fn(t, tr, intersect(tr, r));
    }
  }
  frame(): TileImage {
    for (const k of this.dirty) this.frozen.set(k, this.own.get(k)!.slice());
    this.dirty.clear();
    return new TileImage(this.base.ch, this.base.fill, new Map(this.frozen), this.base.ox, this.base.oy);
  }
  finish(): TileImage | null { return this.own.size ? dropEmpty(this.frame(), this.own.keys()) : null; }
}

/** 1-4-6-4-1 blur both ways; edges repeat. */
function blur5(s: Float32Array, w: number, h: number, ch: number): Float32Array {
  const pass = (s: Float32Array, len: number, lines: number, step: number, stride: number) => {
    const d = new Float32Array(s.length);
    for (let l = 0; l < lines; l++) for (let c = 0; c < ch; c++) {
      const o = l * stride + c, end = o + (len - 1) * step;
      for (let i = 0, p = o; i < len; i++, p += step) {
        const a = i > 1 ? s[p - 2 * step] : s[o], b = i > 0 ? s[p - step] : s[o], e = i < len - 1 ? s[p + step] : s[end], f = i < len - 2 ? s[p + 2 * step] : s[end];
        d[p] = (a + f + 4 * (b + e) + 6 * s[p]) / 16;
      }
    }
    return d;
  };
  return pass(pass(s, w, h, ch, w * ch), h, w, w * ch, ch);
}
