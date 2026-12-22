import type { BezierPath, LayerTextData, Shape, VectorContent } from './model';
import type { Rect } from './geom';
import { TileImage } from './tiles';

/** Rasterisers for text, shapes and paths. They use an OffscreenCanvas, so browser only. STUB. */
/** Antialiased coverage (ch 1) of paths, limited to clip. `fill` 255 inverts nothing: it is just the value outside clip. */
export const rasterizePaths = (_p: readonly BezierPath[], _clip: Rect, fill = 0): TileImage => TileImage.empty(1, fill);
export const renderShape = (_s: Shape): TileImage => TileImage.empty(4);
export const renderText = (_t: LayerTextData): TileImage => TileImage.empty(4);
/** Fill layer content covering r. */
export const renderFill = (_c: VectorContent, _r: Rect): TileImage => TileImage.empty(4);
