/** Selections: TileImages with ch 1, fill 0, cropped to the canvas. null = nothing selected. */
export { all, border, clipToCanvas, colorRange, combine, contract, expand, feather, fromAlpha, fromMask, hasVisibleEdge, inverse, rangeValue, smooth, type CombineMode } from './selection/ops';
export { rectMask } from './selection/plane';
export { ellipseMask, polygonMask } from './selection/raster';
export { averageColor, growSimilar, magicWand, readSource, type TileSource, type WandOptions } from './selection/flood';
export { insidePlane, traceLoops, traceOutline, type Outline } from './selection/trace';
export { QuickSelect } from './selection/quick';
export { edgePath } from './selection/magnetic';
