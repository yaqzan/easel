import type { Mat3, Rect } from '../core/geom';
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
/** Work counters, for performance checks. */
export interface RenderStats {
  /** Frames that recomposited something. */ composites: number;
  /** Tiles sent to the GPU so far. */ uploads: number;
  /** Area recomposited last. */ dirty: Rect | null;
  gpuTileBytes: number;
}
export interface Renderer {
  /** Draw doc for view into the canvas (backing store is already sized: css size x dpr). Cheap when only the view changed. */
  render(doc: Doc, view: View, extras: RenderExtras): void;
  /** The last document was closed: let go of everything that belonged to it. */
  forget(): void;
  dispose(): void;
  /** Straight RGBA of the last GPU composite. Null when the software path drew it. */
  readComposite?(): Uint8Array | null;
  /** Resolves when every layer style on screen is up to date (they are rendered in a worker). */
  settled(): Promise<void>;
  readonly stats?: RenderStats | null;
}
