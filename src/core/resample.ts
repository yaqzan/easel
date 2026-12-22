import { boundsOfTransformed, integerTranslation, type Mat3 } from './geom';
import { TileImage } from './tiles';

export type Interpolation = 'nearest' | 'bilinear' | 'bicubic';
/** Transform an image by m (document space to document space). Masks (ch 1) keep their fill outside. STUB: nearest. */
export function transformImage(img: TileImage, m: Mat3, _q: Interpolation = 'bicubic'): TileImage {
  const t = integerTranslation(m);
  if (t) return img.translate(t.x, t.y);
  const b = img.bounds();
  return b ? TileImage.empty(img.ch, img.fill).write(boundsOfTransformed(m, b), new Uint8ClampedArray(0)) : img;
}
