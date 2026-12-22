/** Rasterisers and geometry for text, shapes and paths. They draw on an OffscreenCanvas, so browser or worker only. */
export { renderFill, renderShape, rasterizePaths, strokePaths, tint, type StrokeStyle } from './vector/raster';
export { cubicAt, ellipsePath, insertKnot, knot, linePath, livePaths, liveShape, nearestOnPaths, pathBounds, polygonPath, rectPath, segments, transformPaths } from './vector/paths';
export { caretAt, clearTextCaches, commonStyle, hitText, layoutText, lineEnds, moveLine, paraAt, paraRange, renderText, replaceText, selectionRects, stops, styleAt, styleRange, textBounds, textMatrix, textScale, textToDoc } from './vector/text';
export { facesOf, fontFace, fontFamilies, fontInstalled, hasLocalFonts, psName, quote, setLocalFonts, type Face } from './vector/fonts';
