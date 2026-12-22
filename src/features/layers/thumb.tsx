import { useEffect, useRef } from 'preact/hooks';
import { persisted } from '../../app/state';
import type { Rect } from '../../core/geom';
import { docRect, hasPixels, type Doc, type Layer } from '../../core/model';
import { TILE, TileImage, tileKey } from '../../core/tiles';

/** Small pictures of big layers, sampled straight from their tiles: a fraction of a millisecond each. */

/** r scaled to w x h, averaging n x n samples per pixel. Same channels as img. */
export function sampleDown(img: TileImage, r: Rect, w: number, h: number, n = 3): Uint8ClampedArray<ArrayBuffer> {
  const { ch } = img, out = new Uint8ClampedArray(w * h * ch), W = w * n, sum = new Float32Array(w * ch);
  const xs = new Int32Array(W), txs = new Int32Array(W);
  for (let i = 0; i < W; i++) { const x = Math.floor(r.x + (i + 0.5) * r.w / W) - img.ox; txs[i] = Math.floor(x / TILE); xs[i] = x - txs[i] * TILE; }
  for (let y = 0; y < h; y++) {
    sum.fill(0);
    for (let k = 0; k < n; k++) {
      const py = Math.floor(r.y + (y * n + k + 0.5) * r.h / (h * n)) - img.oy, ty = Math.floor(py / TILE), row = (py - ty * TILE) * TILE;
      let tx = NaN, t: Uint8ClampedArray | undefined;
      for (let i = 0; i < W; i++) {
        if (txs[i] !== tx) { tx = txs[i]; t = img.tiles.get(tileKey(tx, ty)); }
        const d = ((i / n) | 0) * ch;
        if (ch === 1) { sum[d] += t ? t[row + xs[i]] : img.fill; continue; }
        if (!t) continue;
        const s = (row + xs[i]) * 4, a = t[s + 3];
        sum[d] += t[s] * a; sum[d + 1] += t[s + 1] * a; sum[d + 2] += t[s + 2] * a; sum[d + 3] += a;
      }
    }
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * ch;
      if (ch === 1) { out[o] = sum[x] / (n * n); continue; }
      const a = sum[x * 4 + 3];
      if (a) { out[o] = sum[x * 4] / a; out[o + 1] = sum[x * 4 + 1] / a; out[o + 2] = sum[x * 4 + 2] / a; out[o + 3] = a / (n * n); }
    }
  }
  return out;
}
/** Paint an image into a canvas: masks in grey, pixels over a checkerboard (or over nothing). */
export function drawThumb(cv: HTMLCanvasElement, img: TileImage, r: Rect, checker = true): void {
  const { width: w, height: h } = cv, px = sampleDown(img, r, w, h), out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const o = i * 4;
    if (img.ch === 1) { out[o] = out[o + 1] = out[o + 2] = px[i]; out[o + 3] = 255; continue; }
    if (!checker) { for (let c = 0; c < 4; c++) out[o + c] = px[o + c]; continue; }
    const a = px[o + 3] / 255, back = ((((i % w) >> 2) + (((i / w) | 0) >> 2)) & 1) ? 203 : 255;
    for (let c = 0; c < 3; c++) out[o + c] = px[o + c] * a + back * (1 - a);
    out[o + 3] = 255;
  }
  cv.getContext('2d')!.putImageData(new ImageData(out, w, h), 0, 0);
}

/** Redraws wait their turn: at most a few milliseconds per frame, and about ten updates a second while painting. */
const queue = new Map<object, () => void>();
let timer = 0;
export function enqueue(key: object, job: () => void): void {
  queue.set(key, job);
  timer ||= setTimeout(work, 90) as unknown as number;
}
function work(): void {
  const t0 = performance.now();
  for (const [k, job] of queue) { queue.delete(k); job(); if (performance.now() - t0 > 6) break; }
  timer = queue.size ? requestAnimationFrame(() => { timer = 0; work(); }) : 0;
}

/** Box of at most maxW x maxH with the document's proportions. */
export function fitBox(w: number, h: number, maxW: number, maxH: number): { w: number; h: number } {
  const k = Math.min(maxW / w, maxH / h);
  return { w: Math.max(6, Math.round(w * k)), h: Math.max(6, Math.round(h * k)) };
}
/** Thumbnails show the whole canvas instead of just the layer's own content. */
export const wholeThumbs = persisted('wholeThumbs', false);
export function Thumb({ image, w, h, whole, max = 34 }: { image: TileImage; w: number; h: number; whole: boolean; max?: number }) {
  const ref = useRef<HTMLCanvasElement>(null), maxH = Math.round(max * 0.86), first = fitBox(w, h, max, maxH);
  useEffect(() => {
    const cv = ref.current!;
    enqueue(cv, () => {
      if (!cv.isConnected) return;
      const r = (!whole && image.bounds()) || { x: 0, y: 0, w, h }, box = fitBox(r.w, r.h, max, maxH), k = Math.min(2, window.devicePixelRatio || 1);
      cv.width = Math.round(box.w * k); cv.height = Math.round(box.h * k); cv.style.width = `${box.w}px`; cv.style.height = `${box.h}px`;
      drawThumb(cv, image, r);
    });
  }, [image, w, h, whole, max]);
  return <canvas ref={ref} width={first.w} height={first.h} />;
}

const small = new WeakMap<TileImage, { key: string; img: TileImage }>();
/** A miniature of the whole document that the compositor can render in a moment. Layer styles are left out. */
export function shrinkDoc(d: Doc, w: number, h: number): Doc {
  const r = docRect(d), key = `${w}x${h}/${d.width}x${d.height}`;
  const mini = (img: TileImage): TileImage => {
    const hit = small.get(img);
    if (hit?.key === key) return hit.img;
    const m = TileImage.from(img.ch, { x: 0, y: 0, w, h }, sampleDown(img, r, w, h, 2), img.fill);
    small.set(img, { key, img: m });
    return m;
  };
  const go = (l: Layer): Layer => {
    const base = { ...l, effects: null, mask: l.mask && { ...l.mask, image: mini(l.mask.image) }, vectorMask: l.vectorMask && { ...l.vectorMask, image: mini(l.vectorMask.image) } } as Layer;
    return base.kind === 'group' ? { ...base, children: base.children.map(go) } : hasPixels(base) ? { ...base, image: mini(base.image) } as Layer : base;
  };
  return { ...d, width: w, height: h, layers: d.layers.map(go), selection: null };
}
