import type { Mat3, Rect } from '../../core/geom';
import { transformImage, type ResizeMethod } from '../../core/resample';
import { TileImage, type Pixels } from '../../core/tiles';

/** A piece of one image transform. `tiles` holds only what the piece reads. */
export interface Task { id: number; ch: 1 | 4; fill: number; ox: number; oy: number; tiles: Map<number, Pixels>; bounds: Rect; m: Mat3; q: ResizeMethod; clip: Rect }
export interface Done { id: number; ox: number; oy: number; tiles: Map<number, Pixels>; error?: string }

self.onmessage = (e: MessageEvent<Task>) => {
  const t = e.data;
  try {
    const r = transformImage(new TileImage(t.ch, t.fill, t.tiles, t.ox, t.oy), t.m, t.q, t.clip, t.bounds);
    postMessage({ id: t.id, ox: r.ox, oy: r.oy, tiles: r.tiles as Map<number, Pixels> } satisfies Done, { transfer: [...r.tiles.values()].map(p => p.buffer) });
  } catch (err) { postMessage({ id: t.id, ox: 0, oy: 0, tiles: new Map(), error: (err as Error).message } satisfies Done); }
};
