import { intersect, isEmpty, type Rect } from '../geom';
import { TILE, TileImage, tileKey, type Pixels } from '../tiles';

/** A fully selected tile. Shared by identity so big selections cost no memory and combine quickly. */
export const FULL: Pixels = new Uint8ClampedArray(TILE * TILE).fill(255);

/** 0 = empty, 1 = fully selected, 2 = anything else. */
function kindOf(t: Pixels): 0 | 1 | 2 {
  if (t === FULL) return 1;
  const v = new Uint32Array(t.buffer, t.byteOffset, t.length >> 2), first = v[0];
  if (first !== 0 && first !== 0xffffffff) return 2;
  for (let i = 1; i < v.length; i++) if (v[i] !== first) return 2;
  return first ? 1 : 0;
}

/** Build a canvas-aligned selection tile by tile. `tile` returns coverage for a tile rect, or null for none. */
export function buildTiles(region: Rect, tile: (r: Rect) => Pixels | null): TileImage | null {
  if (isEmpty(region)) return null;
  const tiles = new Map<number, Pixels>();
  const x1 = Math.floor((region.x + region.w - 1) / TILE), y1 = Math.floor((region.y + region.h - 1) / TILE);
  for (let ty = Math.floor(region.y / TILE); ty <= y1; ty++) for (let tx = Math.floor(region.x / TILE); tx <= x1; tx++) {
    const t = tile({ x: tx * TILE, y: ty * TILE, w: TILE, h: TILE }), k = t ? kindOf(t) : 0;
    if (k) tiles.set(tileKey(tx, ty), k === 1 ? FULL : t!);
  }
  return tiles.size ? new TileImage(1, 0, tiles) : null;
}

/** Flat coverage over r to a selection; anything outside `clip` is dropped. Null when nothing is selected. */
export function fromPlane(p: Uint8Array | Uint8ClampedArray, r: Rect, clip: Rect = r): TileImage | null {
  const area = intersect(r, clip);
  return buildTiles(area, tr => {
    const t = new Uint8ClampedArray(TILE * TILE), q = intersect(tr, area);
    for (let y = q.y; y < q.y + q.h; y++) {
      const s = (y - r.y) * r.w + q.x - r.x;
      t.set(p.subarray(s, s + q.w), (y - tr.y) * TILE + q.x - tr.x);
    }
    return t;
  });
}

/** Coverage of `img` over the canvas-aligned tile tr. Null when it's all zero; FULL when it's all 255. */
export function tileAt(img: TileImage, tr: Rect): Pixels | null {
  const dx = (tr.x - img.ox) / TILE, dy = (tr.y - img.oy) / TILE;
  const t = Number.isInteger(dx) && Number.isInteger(dy) && !img.fill ? img.tiles.get(tileKey(dx, dy)) : img.read(tr);
  if (!t) return null;
  const k = kindOf(t);
  return k === 0 ? null : k === 1 ? FULL : t;
}

/** Whole-pixel rectangle, clipped to the canvas. */
export function rectMask(r: Rect, width: number, height: number): TileImage | null {
  const area = intersect(r, { x: 0, y: 0, w: width, h: height });
  return buildTiles(area, tr => {
    const q = intersect(tr, area);
    if (q.w === TILE && q.h === TILE) return FULL;
    const t = new Uint8ClampedArray(TILE * TILE);
    for (let y = q.y - tr.y; y < q.y - tr.y + q.h; y++) t.fill(255, y * TILE + q.x - tr.x, y * TILE + q.x - tr.x + q.w);
    return t;
  });
}
