import { intersect, isEmpty, type Rect } from './geom';

/**
 * TileImage: an immutable, sparse, copy-on-write pixel store. THE pixel type of the app.
 *
 *  - ch 4 = straight (NOT premultiplied) RGBA; ch 1 = coverage (layer masks, selections).
 *  - Missing tiles read as `fill` in every channel (0 for pixels; masks may use 255).
 *  - (ox, oy) is where tile (0,0) sits in document space, so moving a layer is O(1) and keeps every
 *    tile's identity.
 *  - NEVER mutate a tile you got from `tiles`: undo history, the GPU cache and other layers share it.
 *    Tile array identity is how the renderer knows what changed.
 */
export const TILE = 256;
const BIAS = 1 << 20, SPAN = 1 << 21;
export const tileKey = (tx: number, ty: number) => (ty + BIAS) * SPAN + (tx + BIAS);
export const keyX = (k: number) => (k % SPAN) - BIAS;
export const keyY = (k: number) => Math.floor(k / SPAN) - BIAS;

export type Pixels = Uint8ClampedArray<ArrayBuffer>;
export type TileMap = ReadonlyMap<number, Pixels>;

export class TileImage {
  private _bounds: Rect | null | undefined;
  constructor(
    readonly ch: 1 | 4,
    readonly fill: number,
    readonly tiles: TileMap,
    readonly ox = 0,
    readonly oy = 0,
  ) {}

  static empty(ch: 1 | 4 = 4, fill = 0): TileImage { return new TileImage(ch, fill, new Map()); }

  /** Wrap a flat buffer (row-major, r.w*r.h*ch) placed at r. Uniform-fill tiles are dropped. */
  static from(ch: 1 | 4, r: Rect, data: ArrayLike<number>, fill = 0): TileImage {
    return new TileImage(ch, fill, new Map(), r.x, r.y).write(r, data);
  }

  /** A constant-colour rectangle; interior tiles share one array. */
  static solid(r: Rect, rgba: readonly [number, number, number, number]): TileImage {
    if (isEmpty(r)) return TileImage.empty(4);
    const full = new Uint8ClampedArray(TILE * TILE * 4);
    new Uint32Array(full.buffer).fill(((rgba[3] << 24) | (rgba[2] << 16) | (rgba[1] << 8) | rgba[0]) >>> 0);
    const tiles = new Map<number, Pixels>();
    for (let ty = 0; ty * TILE < r.h; ty++) for (let tx = 0; tx * TILE < r.w; tx++) {
      const w = Math.min(TILE, r.w - tx * TILE), h = Math.min(TILE, r.h - ty * TILE);
      if (w === TILE && h === TILE) { tiles.set(tileKey(tx, ty), full); continue; }
      const t = new Uint8ClampedArray(TILE * TILE * 4);
      for (let y = 0; y < h; y++) t.set(full.subarray(0, w * 4), y * TILE * 4);
      tiles.set(tileKey(tx, ty), t);
    }
    return new TileImage(4, 0, tiles, r.x, r.y);
  }
  /** Constant coverage inside r, `fill` outside. */
  static solidMask(r: Rect, value = 255, fill = 0): TileImage {
    return isEmpty(r) ? TileImage.empty(1, fill) : TileImage.from(1, r, new Uint8ClampedArray(r.w * r.h).fill(value), fill);
  }

  translate(dx: number, dy: number): TileImage {
    if (!dx && !dy) return this;
    const t = new TileImage(this.ch, this.fill, this.tiles, this.ox + Math.round(dx), this.oy + Math.round(dy));
    if (this._bounds) t._bounds = { ...this._bounds, x: this._bounds.x + Math.round(dx), y: this._bounds.y + Math.round(dy) };
    else t._bounds = this._bounds;
    return t;
  }
  tileRect(key: number): Rect { return { x: this.ox + keyX(key) * TILE, y: this.oy + keyY(key) * TILE, w: TILE, h: TILE }; }

  /** Copy a region out as a flat row-major buffer. Areas without tiles come back as `fill`. */
  read(r: Rect): Pixels {
    const { ch } = this, out = new Uint8ClampedArray(Math.max(0, r.w * r.h * ch));
    if (this.fill) out.fill(this.fill);
    this.eachTile(r, (tile, tr, ix) => {
      for (let y = ix.y; y < ix.y + ix.h; y++) {
        const s = ((y - tr.y) * TILE + (ix.x - tr.x)) * ch;
        out.set(tile.subarray(s, s + ix.w * ch), ((y - r.y) * r.w + (ix.x - r.x)) * ch);
      }
    });
    return out;
  }

  /** New image with region r replaced by `data`. Untouched tiles are shared; uniform-fill tiles are dropped. */
  write(r: Rect, data: ArrayLike<number>): TileImage {
    if (isEmpty(r)) return this;
    const { ch } = this, src = data as Uint8ClampedArray;
    return this.edit(r, (tile, tr, ix) => {
      for (let y = ix.y; y < ix.y + ix.h; y++) {
        const s = ((y - r.y) * r.w + (ix.x - r.x)) * ch;
        const d = ((y - tr.y) * TILE + (ix.x - tr.x)) * ch;
        if (typeof src.subarray === 'function') tile.set(src.subarray(s, s + ix.w * ch), d);
        else for (let i = 0; i < ix.w * ch; i++) tile[d + i] = src[s + i];
      }
    });
  }

  /**
   * Copy-on-write edit: fn gets a private mutable copy of each tile touching r, the tile's document
   * rect, and the part of r inside it. Fastest way to change pixels in place.
   */
  edit(r: Rect, fn: (tile: Pixels, tileRect: Rect, part: Rect) => void): TileImage {
    if (isEmpty(r)) return this;
    const tiles = new Map(this.tiles);
    const x0 = Math.floor((r.x - this.ox) / TILE), x1 = Math.floor((r.x + r.w - 1 - this.ox) / TILE);
    const y0 = Math.floor((r.y - this.oy) / TILE), y1 = Math.floor((r.y + r.h - 1 - this.oy) / TILE);
    for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) {
      const k = tileKey(tx, ty), old = this.tiles.get(k), tr = this.tileRect(k);
      const t = old ? new Uint8ClampedArray(old) : new Uint8ClampedArray(TILE * TILE * this.ch);
      if (!old && this.fill) t.fill(this.fill);
      fn(t, tr, intersect(tr, r));
      if (isUniform(t, this.ch, this.fill)) tiles.delete(k); else tiles.set(k, t);
    }
    return new TileImage(this.ch, this.fill, tiles, this.ox, this.oy);
  }

  /** Visit existing tiles overlapping r (read-only!). */
  eachTile(r: Rect, fn: (tile: Pixels, tileRect: Rect, part: Rect) => void): void {
    if (isEmpty(r)) return;
    const x0 = Math.floor((r.x - this.ox) / TILE), x1 = Math.floor((r.x + r.w - 1 - this.ox) / TILE);
    const y0 = Math.floor((r.y - this.oy) / TILE), y1 = Math.floor((r.y + r.h - 1 - this.oy) / TILE);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > this.tiles.size * 2) {
      for (const [k, t] of this.tiles) { const tr = this.tileRect(k), ix = intersect(tr, r); if (!isEmpty(ix)) fn(t, tr, ix); }
      return;
    }
    for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) {
      const k = tileKey(tx, ty), t = this.tiles.get(k);
      if (t) { const tr = this.tileRect(k); fn(t, tr, intersect(tr, r)); }
    }
  }

  /** Everything outside r becomes `fill`. */
  crop(r: Rect): TileImage {
    const tiles = new Map<number, Pixels>();
    for (const [k, t] of this.tiles) {
      const tr = this.tileRect(k), ix = intersect(tr, r);
      if (isEmpty(ix)) continue;
      if (ix.w === TILE && ix.h === TILE) { tiles.set(k, t); continue; }
      const n = new Uint8ClampedArray(t.length);
      if (this.fill) n.fill(this.fill);
      for (let y = ix.y - tr.y; y < ix.y - tr.y + ix.h; y++) {
        const s = (y * TILE + ix.x - tr.x) * this.ch;
        n.set(t.subarray(s, s + ix.w * this.ch), s);
      }
      if (!isUniform(n, this.ch, this.fill)) tiles.set(k, n);
    }
    return new TileImage(this.ch, this.fill, tiles, this.ox, this.oy);
  }

  /** Channel c at a document pixel. */
  at(x: number, y: number, c = 0): number {
    const px = x - this.ox, py = y - this.oy, tx = Math.floor(px / TILE), ty = Math.floor(py / TILE);
    const t = this.tiles.get(tileKey(tx, ty));
    return t ? t[((py - ty * TILE) * TILE + (px - tx * TILE)) * this.ch + c] : this.fill;
  }

  /** Union of allocated tiles: cheap and conservative. */
  tileBounds(): Rect | null {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const k of this.tiles.keys()) { const x = keyX(k), y = keyY(k); x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    return this.tiles.size ? { x: this.ox + x0 * TILE, y: this.oy + y0 * TILE, w: (x1 - x0 + 1) * TILE, h: (y1 - y0 + 1) * TILE } : null;
  }

  /** Exact bounds of non-transparent pixels (ch 4) or of values != fill (ch 1). Cached. */
  bounds(): Rect | null {
    if (this._bounds !== undefined) return this._bounds;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const { ch, fill } = this, a = ch === 4 ? 3 : 0, skip = ch === 4 ? 0 : fill;
    for (const [k, t] of this.tiles) {
      const tr = this.tileRect(k);
      if (tr.x >= x0 && tr.y >= y0 && tr.x + TILE <= x1 && tr.y + TILE <= y1) continue;
      for (let y = 0; y < TILE; y++) {
        const row = y * TILE * ch + a;
        let l = 0; while (l < TILE && t[row + l * ch] === skip) l++;
        if (l === TILE) continue;
        let r = TILE - 1; while (t[row + r * ch] === skip) r--;
        x0 = Math.min(x0, tr.x + l); x1 = Math.max(x1, tr.x + r + 1); y0 = Math.min(y0, tr.y + y); y1 = Math.max(y1, tr.y + y + 1);
      }
    }
    return (this._bounds = x1 > x0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null);
  }
}

function isUniform(t: Pixels, ch: number, fill: number): boolean {
  // Fully transparent pixels count as empty whatever their hidden RGB.
  if (ch === 4 && fill === 0) { for (let i = 3; i < t.length; i += 4) if (t[i]) return false; return true; }
  for (let i = 0; i < t.length; i++) if (t[i] !== fill) return false;
  return true;
}
