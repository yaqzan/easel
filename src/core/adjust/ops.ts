import { adjuster } from '../adjust';
import type { Adjustment } from '../model';
import type { Pixels } from '../tiles';
import { applyShadows, type ShadowsHighlights, type ToneMap } from './shadows';

/** What the adjustment commands do to a layer, tile by tile. Plain data, so it can go to a worker. */
export type PixelOp = { kind: 'adjust'; adj: Adjustment } | { kind: 'shadows'; p: ShadowsHighlights; map: ToneMap };
/** (x, y) is the tile's top left corner in the document. */
export function pixelOp(op: PixelOp): (t: Uint8ClampedArray, x: number, y: number) => void {
  return op.kind === 'adjust' ? adjuster(op.adj) : (t, x, y) => applyShadows(t, x, y, op.p, op.map);
}
/** Run on a copy of an RGBA tile, weighted by its selection coverage. Alpha never changes, so this equals writeThrough. */
export function editTile(src: Pixels, x: number, y: number, sel: Pixels | null, fn: ReturnType<typeof pixelOp>): Pixels {
  const t = new Uint8ClampedArray(src);
  fn(t, x, y);
  if (sel) for (let i = 0, j = 0; i < t.length; i += 4, j++) {
    const k = sel[j] / 255;
    if (k < 1) for (let c = 0; c < 3; c++) t[i + c] = src[i + c] + (t[i + c] - src[i + c]) * k;
  }
  return t;
}
