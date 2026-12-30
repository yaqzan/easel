import type { Rect } from '../../core/geom';
import type { Doc, Layer, RGB } from '../../core/model';
import { type Pixels, TileImage } from '../../core/tiles';
import type { NewJob } from '../fill/contract';
import type { Plan } from '../fill/crop';

export type Format = 'png' | 'jpg' | 'webp';
export interface EncodeOptions { format: Format; /** 1..100 */ quality: number; width: number; height: number; /** Colour behind transparent pixels; null keeps transparency. */ matte: RGB | null; ppi?: number }
export interface Encoded { blob: Blob; width: number; height: number }
export interface OpenedPsd { doc: Doc; warnings: string[]; lost: string[]; thumb: Blob | null }
export interface OpenedImage { image: TileImage; width: number; height: number; opaque: boolean; ppi: number | null; thumb: Blob | null; frames: number }
type Box = { w: number; h: number };
/** What the worker can do. */
export interface Jobs {
  openPsd(a: { buf: ArrayBuffer; name: string }): OpenedPsd;
  openImage(a: { source: Blob | ImageBitmap; /** Shrink to fit (never enlarges). */ fit?: Box }): OpenedImage;
  flattenPsd(a: { buf: ArrayBuffer; fit: Box }): OpenedImage;
  savePsd(a: { doc: Doc; psb: boolean; name: string }): { bytes: ArrayBuffer; thumb: Blob };
  /** Flatten a document and keep the result for encode(). */
  flatten(a: { doc: Doc }): void;
  /** Part of a document as it looks, for the clipboard. */
  merged(a: { doc: Doc; rect: Rect }): { image: TileImage };
  encode(a: EncodeOptions): Encoded;
  release(a: object): void;
  /** What a fill starts from. `selection` covers plan.rect. */
  fillParts(a: { doc: Doc; plan: Plan; selection: Pixels }): Pick<NewJob, 'picture' | 'mask' | 'paste'>;
  /** A reference photo as NewJob wants it. */
  fillReference(a: { pixels: Pixels; width: number; height: number }): string;
  /** A finished fill as layer pixels and layer mask, in place. */
  fillLayer(a: { picture: Blob; result: Blob; paste: Blob; rect: Rect }): { image: TileImage; mask: TileImage };
}

/** postMessage strips classes: give every TileImage its methods back. Works in place, so shared images stay shared. */
export function revive(d: { layers: readonly Layer[] }): void {
  const fix = (i: TileImage | null | undefined) => { if (i && !(i instanceof TileImage)) Object.setPrototypeOf(i, TileImage.prototype); };
  const go = (ls: readonly Layer[]) => {
    for (const l of ls) {
      fix(l.mask?.image); fix(l.vectorMask?.image); fix(l.psd?.image); fix(l.psd?.mask); fix(l.psd?.vectorMask);
      if (l.kind === 'group') go(l.children); else if (l.kind !== 'adjustment') fix(l.image);
    }
  };
  go(d.layers);
}
