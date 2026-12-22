import { clamp } from '../../core/geom';
import { TileImage } from '../../core/tiles';

/** Counts per 8-bit level. `rgb` is the three channels together, what the composite channel shows. */
export interface HistogramData { r: Float64Array; g: Float64Array; b: Float64Array; rgb: Float64Array; lum: Float64Array; count: number }
export type HistogramChannel = 'rgb' | 'r' | 'g' | 'b' | 'lum';
/** Big layers are sampled: this many pixels is plenty for a picture 256 columns wide. */
const ENOUGH = 1.5e6;

/** Of flat RGBA, or of an image (limited to a selection). Fully transparent pixels don't count. */
export function computeHistogram(src: ArrayLike<number> | TileImage, selection: TileImage | null = null): HistogramData {
  const z = () => new Float64Array(256), h: HistogramData = { r: z(), g: z(), b: z(), rgb: z(), lum: z(), count: 0 };
  const add = (d: ArrayLike<number>, ch: number, step: number, sel?: ArrayLike<number>) => {
    for (let i = 0, p = 0; i < d.length; i += ch * step, p += step) {
      if ((sel && sel[p] < 128) || (ch === 4 && !d[i + 3])) continue;
      const r = d[i], g = ch === 4 ? d[i + 1] : r, b = ch === 4 ? d[i + 2] : r;
      h.r[r]++; h.g[g]++; h.b[b]++; h.lum[(4915 * r + 9667 * g + 1802 * b + 8192) >> 14]++; h.count++;
    }
  };
  if (src instanceof TileImage) {
    // An odd step walks over all columns instead of a few.
    const step = Math.max(1, Math.ceil((src.tiles.size * 65536) / ENOUGH)) | 1;
    for (const [k, t] of src.tiles) add(t, src.ch, step, selection?.read(src.tileRect(k)));
  } else add(src, 4, Math.max(1, Math.ceil(src.length / 4 / ENOUGH)) | 1);
  for (let i = 0; i < 256; i++) h.rgb[i] = h.r[i] + h.g[i] + h.b[i];
  return h;
}

const COLORS: Record<HistogramChannel, string> = { rgb: '#c9c9c9', lum: '#c9c9c9', r: '#e2655f', g: '#5fbf66', b: '#6a92ec' };
/** One filled outline. Lone spikes (clipped blacks, flat backgrounds) are cut off so the rest stays readable. */
function outline(c: Float64Array): string {
  const top = [...c].sort((a, b) => b - a), max = Math.max(1, Math.min(top[0], top[3] * 1.4 || top[0]));
  let d = 'M0 100';
  for (let i = 0; i < 256; i++) d += `L${i} ${(100 - Math.min(1, c[i] / max) * 100).toFixed(1)}`;
  return d + 'L255 100Z';
}
/** Fills its box. Omit `channel` for the overlaid colour view. */
export function Histogram({ data, channel, class: cls = 'adj-hist' }: { data: HistogramData | null; channel?: HistogramChannel; class?: string }) {
  return (
    <svg class={cls} viewBox="0 0 255 100" preserveAspectRatio="none" aria-hidden="true">
      {data && data.count > 0 && (channel ? <path d={outline(data[channel])} fill={COLORS[channel]} /> : (['r', 'g', 'b'] as const).map(c => <path key={c} d={outline(data[c])} fill={COLORS[c]} style={{ mixBlendMode: 'screen' }} opacity={0.8} />))}
    </svg>
  );
}

/** The levels where `clip` (a fraction) of the pixels lie below and above. */
export function ends(c: Float64Array, clip = 0.001): [number, number] {
  const total = c.reduce((a, b) => a + b, 0), cut = total * clip;
  if (!total) return [0, 255];
  let lo = 0, hi = 255;
  for (let s = c[0]; lo < 254 && s <= cut; s += c[++lo]);
  for (let s = c[255]; hi > 1 && s <= cut; s += c[--hi]);
  return hi > lo ? [lo, hi] : [clamp(lo - 1, 0, 254), clamp(lo, 1, 255)];
}
