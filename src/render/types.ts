import type { Mat3 } from '../core/geom';
import type { Doc } from '../core/model';
import type { TileImage } from '../core/tiles';
import type { View } from '../app/session';

/** Per-frame extras that aren't part of the document. */
export interface RenderExtras {
  /** Draw these layers' images (and linked masks) through a document-space matrix: free transform preview. */
  transforms?: ReadonlyMap<number, Mat3>;
  /** Red overlay where the selection is NOT (quick mask). */
  quickMask?: TileImage | null;
  /** Show only this layer mask, as greyscale. */
  soloMask?: TileImage | null;
}
export interface Renderer {
  /** Draw doc for view into the canvas (backing store is already sized: css size x dpr). Cheap when only the view changed. */
  render(doc: Doc, view: View, extras: RenderExtras): void;
  dispose(): void;
}
