import { boundsOfTransformed, inflate, integerTranslation, intersect, invert, isAffine, isEmpty, type Mat3, type Rect } from '../../core/geom';
import { transformImage, type ResizeMethod } from '../../core/resample';
import { keyX, keyY, TILE, tileKey, TileImage, type Pixels } from '../../core/tiles';
import type { Done, Task } from './worker';

export interface Job { img: TileImage; m: Mat3; q: ResizeMethod; clip?: Rect }
/** Below this many pixels a job runs here: copying to a worker would cost more than it saves. */
const INLINE = 400_000, BAND = 1_500_000;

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

/** Transform many images at once, spreading big ones over worker threads in horizontal bands. */
export const transformImages = (jobs: readonly Job[]): Promise<TileImage[]> => Promise.all(jobs.map(one));

async function one({ img, m, q, clip }: Job): Promise<TileImage> {
  const b = img.bounds();
  if (!b || integerTranslation(m)) return transformImage(img, m, q, clip);
  let out = boundsOfTransformed(m, b);
  if (clip) out = intersect(out, clip);
  if (isEmpty(out)) return TileImage.empty(img.ch, img.fill);
  const work = Math.max(out.w * out.h, isAffine(m) ? Math.min(b.w * b.h, 4 * out.w * out.h) : b.w * b.h), turns = isAffine(m) && [m[0], m[1], m[3], m[4]].every(v => Math.abs(v / m[8]) < 1e-6 || Math.abs(Math.abs(v / m[8]) - 1) < 1e-6);
  if (work < INLINE || turns) return transformImage(img, m, q, clip);
  const rows = Math.ceil(out.h / TILE), bands = Math.min(rows, Math.ceil(work / BAND)), step = Math.ceil(rows / bands) * TILE, back = isAffine(m) ? invert(m) : null;
  const parts: Promise<Done>[] = [];
  for (let y = 0; y < out.h; y += step) {
    const band = { x: out.x, y: out.y + y, w: out.w, h: Math.min(step, out.h - y) };
    let tiles = img.tiles as Map<number, Pixels>;
    if (back) {
      const px = Math.hypot(back[0] / back[8], back[3] / back[8]), py = Math.hypot(back[1] / back[8], back[4] / back[8]);
      const from = inflate(boundsOfTransformed(back, band), Math.ceil(4 * Math.max(1, px, py)) + 4);
      tiles = new Map([...tiles].filter(([k]) => !isEmpty(intersect(img.tileRect(k), from))));
    }
    if (tiles.size) parts.push(send({ ch: img.ch, fill: img.fill, ox: img.ox, oy: img.oy, tiles, bounds: b, m, q, clip: band }));
  }
  const tiles = new Map<number, Pixels>();
  for (const d of await Promise.all(parts)) {
    const dx = (d.ox - out.x) / TILE, dy = (d.oy - out.y) / TILE;
    for (const [k, t] of d.tiles) tiles.set(tileKey(keyX(k) + dx, keyY(k) + dy), t);
  }
  return new TileImage(img.ch, img.fill, tiles, out.x, out.y);
}
