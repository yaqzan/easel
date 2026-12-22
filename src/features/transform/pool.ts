import { apply, corners, inflate, integerTranslation, intersect, invert, isAffine, isEmpty, outset, rectOfPoints, type Mat3, type Rect } from '../../core/geom';
import { localScale, sourceOf, transformImage, type ResizeMethod } from '../../core/resample';
import { keyX, keyY, TILE, tileKey, TileImage, type Pixels } from '../../core/tiles';
import type { Done, Task } from './worker';

export interface Job { img: TileImage; m: Mat3; q: ResizeMethod; clip?: Rect }
/** Below this many pixels a job runs here: copying to a worker would cost more than it saves. */
const INLINE = 400_000, BAND = 1_500_000, BLOCK = 1024;

let workers: Worker[] | null = null, next = 0, n = 0;
const waiting = new Map<number, { ok(d: Done): void; fail(e: Error): void }>();
function pool(): Worker[] {
  return (workers ??= Array.from({ length: Math.min(8, Math.max(2, navigator.hardwareConcurrency - 1)) }, () => {
    const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<Done>) => { const p = waiting.get(e.data.id); waiting.delete(e.data.id); if (e.data.error) p?.fail(new Error(e.data.error)); else p?.ok(e.data); };
    w.onerror = e => { for (const p of waiting.values()) p.fail(new Error(e.message || 'the background worker stopped')); waiting.clear(); workers = null; };
    return w;
  }));
}
/** Start the threads ahead of time, so the first commit doesn't wait for them. */
export const warm = () => void pool();
const send = (t: Omit<Task, 'id'>) => new Promise<Done>((ok, fail) => {
  const id = ++n, w = pool();
  waiting.set(id, { ok, fail });
  w[next++ % w.length].postMessage({ ...t, id } satisfies Task);
});

/** Transform many images at once, spreading big ones over worker threads in pieces. */
export const transformImages = (jobs: readonly Job[]): Promise<TileImage[]> => Promise.all(jobs.map(one));

async function one({ img, m, q, clip }: Job): Promise<TileImage> {
  const b = img.bounds();
  if (!b || integerTranslation(m)) return transformImage(img, m, q, clip);
  const affine = isAffine(m), unit = (v: number) => Math.abs(v) < 1e-6, [x0, y0, , x1, y1] = m.map(v => v / m[8]), straight = affine && ((unit(x1) && unit(y0)) || (unit(x0) && unit(y1)));
  // An edge within rounding error of a whole pixel is on it, as the resampler has it; pieces must agree on where the result starts.
  const snap = (v: number) => (Math.abs(v - Math.round(v)) < 1e-3 ? Math.round(v) : v);
  let out = outset(rectOfPoints(corners(b).map(p => apply(m, p.x, p.y)).map(p => ({ x: snap(p.x), y: snap(p.y) }))));
  if (clip) out = intersect(out, clip);
  if (isEmpty(out)) return TileImage.empty(img.ch, img.fill);
  const work = Math.max(out.w * out.h, affine ? Math.min(b.w * b.h, 4 * out.w * out.h) : b.w * b.h), turns = straight && [x0, y0, x1, y1].every(v => unit(v) || unit(Math.abs(v) - 1));
  const back = invert(m);
  if (work < INLINE || turns || !back) return transformImage(img, m, q, clip);
  // Copying tiles to a worker blocks the page, so each piece should need few of them: bands across for resizing,
  // but blocks once turned, where a band would need most of the image. Shrinking reads more per pixel, so smaller blocks.
  const rows = Math.ceil(out.h / TILE), side = Math.max(1, Math.round(BLOCK / TILE / Math.max(1, Math.sqrt((b.w * b.h) / (out.w * out.h))))) * TILE;
  const w = straight ? out.w : side, h = straight ? Math.ceil(rows / Math.min(rows, Math.ceil(work / BAND))) * TILE : side;
  const parts: Promise<Done>[] = [];
  for (let y = 0; y < out.h; y += h) for (let x = 0; x < out.w; x += w) {
    const piece = { x: out.x + x, y: out.y + y, w: Math.min(w, out.w - x), h: Math.min(h, out.h - y) }, from = sourceOf(m, piece);
    // How far a filter reaches, in source pixels: further where the result is smaller.
    const reach = Math.ceil(4 * Math.max(1, ...corners(piece).map(p => localScale(back, p)).flatMap(s => [s.x, s.y]).filter(Number.isFinite))) + 4;
    const lands = (r: Rect) => { const to = sourceOf(back, r); return !to || !isEmpty(intersect(to, piece)); };
    const tiles = new Map([...img.tiles as Map<number, Pixels>].filter(([k]) => { const r = inflate(img.tileRect(k), reach); return (!from || !isEmpty(intersect(r, from))) && lands(r); }));
    if (!tiles.size) continue;
    parts.push(send({ ch: img.ch, fill: img.fill, ox: img.ox, oy: img.oy, tiles, bounds: b, m, q, clip: piece }));
    await new Promise(r => setTimeout(r));
  }
  const tiles = new Map<number, Pixels>();
  for (const d of await Promise.all(parts)) {
    const dx = (d.ox - out.x) / TILE, dy = (d.oy - out.y) / TILE;
    for (const [k, t] of d.tiles) tiles.set(tileKey(keyX(k) + dx, keyY(k) + dy), t);
  }
  return new TileImage(img.ch, img.fill, tiles, out.x, out.y);
}
