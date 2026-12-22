import { inflate, type Rect } from '../geom';
import { boxes, hash } from './kernels';
import { load, pack, type Env, type Out, type Src, type Values } from './work';

/** Paint every pixel with the average of its cell. cellOf returns a cell number below n. */
function byCell(s: Src, all: Rect, out: Rect, n: number, cellOf: (x: number, y: number) => number): Out {
  const p = load(s, all, true), planes = p.a ? [...p.c, p.a] : p.c, id = new Int32Array(all.w * all.h), count = new Float64Array(n);
  for (let y = 0, i = 0; y < all.h; y++) for (let x = 0; x < all.w; x++, i++) count[(id[i] = cellOf(all.x + x, all.y + y))]++;
  for (const c of planes) {
    const sum = new Float64Array(n);
    for (let i = 0; i < c.length; i++) sum[id[i]] += c[i];
    for (let i = 0; i < c.length; i++) c[i] = sum[id[i]] / count[id[i]];
  }
  return pack(p, out, true);
}
export function mosaic(s: Src, out: Rect, p: Values, { frame: f }: Env): Out {
  const k = p.cell as number, x0 = Math.floor((out.x - f.x) / k), y0 = Math.floor((out.y - f.y) / k), x1 = Math.ceil((out.x + out.w - f.x) / k), y1 = Math.ceil((out.y + out.h - f.y) / k), nx = x1 - x0;
  const all = { x: f.x + x0 * k, y: f.y + y0 * k, w: nx * k, h: (y1 - y0) * k };
  return byCell(s, all, out, nx * (y1 - y0), (x, y) => (Math.floor((y - f.y) / k) - y0) * nx + Math.floor((x - f.x) / k) - x0);
}
export function crystallize(s: Src, out: Rect, p: Values, e: Env): Out {
  const k = p.cell as number, all = inflate(out, Math.ceil(k * 2.5)), x0 = Math.floor(all.x / k) - 2, y0 = Math.floor(all.y / k) - 2, nx = Math.ceil(all.w / k) + 5, ny = Math.ceil(all.h / k) + 5;
  const px = new Float32Array(nx * ny), py = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) { px[j * nx + i] = (x0 + i + hash(x0 + i, y0 + j, e.seed)) * k; py[j * nx + i] = (y0 + j + hash(x0 + i, y0 + j, e.seed + 1)) * k; }
  return byCell(s, all, out, nx * ny, (x, y) => {
    const cx = Math.floor(x / k) - x0, cy = Math.floor(y / k) - y0;
    let best = Infinity, id = 0;
    // The nearest seed can sit two cells away; skip rows and columns that can't beat the best so far.
    for (let j = Math.max(0, cy - 2); j <= cy + 2 && j < ny; j++) for (let i = Math.max(0, cx - 2), n = j * nx + i; i <= cx + 2 && i < nx; i++, n++) {
      const dx = px[n] - x, dy = py[n] - y, d = dx * dx + dy * dy;
      if (d < best) { best = d; id = n; }
    }
    return id;
  });
}
/** Each channel becomes ink dots on its own tilted screen; dot area follows how dark the channel is there. */
export function halftone(s: Src, out: Rect, p: Values): Out {
  const maxR = p.radius as number, step = maxR * Math.SQRT2, soft = Math.max(1, Math.round(step / 2)), m = Math.ceil(step) + 2, res = load(s, out, false);
  const src = load(s, inflate(out, m + soft + 1), true), { w, h } = src.r, cover = src.a && boxes(src.a, w, h, soft, 0, 1);
  src.c.forEach((c, n) => {
    const avg = boxes(c, w, h, soft, 0, 1), t = ((p[`a${n + 1}`] as number) * Math.PI) / 180, cs = Math.cos(t), sn = Math.sin(t);
    for (let y = 0, o = 0; y < out.h; y++) for (let x = 0; x < out.w; x++, o++) {
      const X = out.x + x + 0.5, Y = out.y + y + 0.5, u = (X * cs + Y * sn) / step, v = (-X * sn + Y * cs) / step, u0 = Math.floor(u - 0.5), v0 = Math.floor(v - 0.5);
      let ink = 0;
      for (let q = 0; q < 4 && ink < 1; q++) {
        const gu = (u0 + (q & 1) + 0.5) * step, gv = (v0 + (q >> 1) + 0.5) * step, gx = gu * cs - gv * sn, gy = gu * sn + gv * cs;
        const i = (Math.floor(gy) - src.r.y) * w + Math.floor(gx) - src.r.x, a = cover ? cover[i] / 255 : 1, dark = a > 0.01 ? 1 - avg[i] / a / 255 : 0;
        if (dark <= 0.004) continue;
        ink = Math.max(ink, Math.min(1, Math.sqrt(dark) * maxR + 0.5 - Math.hypot(X - gx, Y - gy)));
      }
      res.c[n][o] = 255 * (1 - Math.max(0, ink));
    }
  });
  return pack(res, out, false);
}
