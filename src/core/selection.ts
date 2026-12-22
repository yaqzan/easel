import type { TileImage } from './tiles';
export type CombineMode = 'new' | 'add' | 'subtract' | 'intersect';
/** Combine a new selection with the existing one. Returns null when nothing ends up selected. STUB. */
export const combine = (_old: TileImage | null, add: TileImage, _mode: CombineMode): TileImage | null => add;
