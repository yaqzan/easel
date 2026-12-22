import type { LevelsAdjustment } from 'ag-psd';
import { defaultLevels, levelsTable } from '../../core/adjust/tone';
import { clamp } from '../../core/geom';
import type { Adjustment, RGB } from '../../core/model';
import type { TileImage } from '../../core/tiles';
import { computeHistogram, ends, type HistogramData } from './histogram';

const range = ([lo, hi]: [number, number]) => ({ ...defaultLevels(), shadowInput: lo, highlightInput: hi });
/** Same stretch for every channel: more contrast, same colours. */
export const autoContrast = (h: HistogramData): LevelsAdjustment => ({ type: 'levels', channels: [range(ends(h.rgb)), defaultLevels(), defaultLevels(), defaultLevels()] });
/** Each channel stretched on its own: also removes colour casts. */
export const autoTone = (h: HistogramData): LevelsAdjustment => ({ type: 'levels', channels: [defaultLevels(), range(ends(h.r)), range(ends(h.g)), range(ends(h.b))] });

/** Midtone gamma that takes level u (0..1) to v. */
export const gammaFor = (u: number, v: number) => clamp(Math.log(clamp(u, 0.004, 0.996)) / Math.log(clamp(v, 0.004, 0.996)), 0.1, 9.99);
/** Auto Tone, then the average of the nearly neutral midtones is made truly neutral. */
export function autoColor(img: TileImage, selection: TileImage | null): Adjustment {
  const a = autoTone(computeHistogram(img, selection)), ch = a.channels!, t = [1, 2, 3].map(i => levelsTable(ch[i])), sum = [0, 0, 0];
  let n = 0;
  const step = (Math.max(1, Math.ceil((img.tiles.size * 65536) / 1e6)) | 1) * 4;
  for (const [k, px] of img.tiles) {
    const sel = selection?.read(img.tileRect(k));
    for (let i = 0; i < px.length; i += step) {
      if (!px[i + 3] || (sel && sel[i >> 2] < 128)) continue;
      const r = t[0][px[i]], g = t[1][px[i + 1]], b = t[2][px[i + 2]], mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      if (mx - mn > 60 || mx > 220 || mn < 35) continue;
      sum[0] += r; sum[1] += g; sum[2] += b; n++;
    }
  }
  if (n) {
    const mean = sum.map(v => v / n / 255), grey = (mean[0] + mean[1] + mean[2]) / 3;
    mean.forEach((m, i) => { ch[i + 1] = { ...ch[i + 1], midtoneInput: +clamp(gammaFor(m, grey), 0.5, 2).toFixed(2) }; });
  }
  return a;
}
export const channelOf = (c: RGB, i: number) => Math.round([c.r, c.g, c.b][i]);
