import type { BlendMode, Layer } from './model';
import type { TileImage } from './tiles';

/** One extra image a layer style contributes. Opacity already includes the effect's own opacity; the compositor multiplies by layer.opacity. */
export interface EffectPass { image: TileImage; blend: BlendMode; opacity: number }
/** `below` draws before the layer's pixels, `inside` recolours the layer's own pixels (clipped to its alpha), `above` draws after. */
export interface EffectPasses { below: readonly EffectPass[]; inside: readonly EffectPass[]; above: readonly EffectPass[] }
export const NO_EFFECTS: EffectPasses = { below: [], inside: [], above: [] };
/** Rendered layer style for a pixel layer or group. Cached on (image, mask, effects). STUB. */
export const effectPasses = (_l: Layer): EffectPasses => NO_EFFECTS;
