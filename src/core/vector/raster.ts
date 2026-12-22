import type { BezierPath, VectorContent } from 'ag-psd';
import { psdColor } from '../color';
import { inflate, intersect, isEmpty, outset, rect, type Rect } from '../geom';
import { gradientAxis, gradientRamp, paintGradient, solidGradient } from '../gradient';
import type { RGB, Shape } from '../model';
import { keyX, keyY, TILE, TileImage, tileKey, type Pixels } from '../tiles';
import { cubicAt, pathBounds, segments } from './paths';

/**
 * Tile rasteriser. Only tiles an outline passes through are drawn on a canvas; the rest are known to be
 * full or empty, so a shape as big as the canvas costs its perimeter, not its area. We read back alpha
 * only and add colour ourselves: canvas pixels are premultiplied and would come back with wrong RGB at soft edges.
 */
export type Ctx = OffscreenCanvasRenderingContext2D;
const CHUNK = 4 * TILE, N = TILE * TILE;
let scratch: Ctx | null = null;
const canvas = (): Ctx => (scratch ??= new OffscreenCanvas(CHUNK, CHUNK).getContext('2d', { willReadFrequently: true })!);
/** Tile -> coverage. A number means the whole tile has that value; missing tiles are 0. */
type Coverage = Map<number, Pixels | 255>;
const cells = (r: Rect) => ({ nx: Math.ceil(r.w / TILE), ny: Math.ceil(r.h / TILE) });

/** Draw (in document space) the touched tiles of r and collect their alpha. Tile (0,0) sits at r.x, r.y. */
export function cover(r: Rect, touched: ReadonlySet<number>, draw: (g: Ctx, chunk: Rect) => void): Coverage {
  const out: Coverage = new Map(), { nx, ny } = cells(r), g = canvas();
  for (let cy = 0; cy < ny; cy += 4) for (let cx = 0; cx < nx; cx += 4) {
    let drawn = false;
    for (let ty = cy; ty < Math.min(ny, cy + 4); ty++) for (let tx = cx; tx < Math.min(nx, cx + 4); tx++) {
      const k = tileKey(tx, ty);
      if (!touched.has(k)) continue;
      if (!drawn) {
        drawn = true;
        const chunk = rect(r.x + cx * TILE, r.y + cy * TILE, CHUNK, CHUNK);
        g.reset(); g.setTransform(1, 0, 0, 1, -chunk.x, -chunk.y);
        draw(g, chunk);
      }
      const d = new Uint32Array(g.getImageData((tx - cx) * TILE, (ty - cy) * TILE, TILE, TILE).data.buffer), a = new Uint8ClampedArray(N);
      let any = 0;
      for (let i = 0; i < N; i++) any |= (a[i] = d[i] >>> 24);
      if (any) out.set(k, a);
    }
  }
  return out;
}
/** Tiles of r within pad px of a rectangle. */
export function touch(set: Set<number>, r: Rect, a: Rect): void {
  const i = intersect(r, a);
  if (isEmpty(i)) return;
  for (let ty = Math.floor((i.y - r.y) / TILE); ty * TILE < i.y + i.h - r.y; ty++) for (let tx = Math.floor((i.x - r.x) / TILE); tx * TILE < i.x + i.w - r.x; tx++) set.add(tileKey(tx, ty));
}
function touchOutline(paths: readonly BezierPath[], r: Rect, pad: number, close: boolean): Set<number> {
  const set = new Set<number>();
  for (const p of paths) for (const s of segments(p, close || !p.open)) {
    let len = 0;
    for (let i = 0; i < 6; i += 2) len += Math.hypot(s[i + 2] - s[i], s[i + 3] - s[i + 1]);
    const n = Math.max(1, Math.ceil(len / 128)), m = pad + len / n / 2;
    let a = cubicAt(s, 0);
    for (let i = 1; i <= n; i++) { const b = cubicAt(s, i / n); touch(set, r, inflate(rect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(a.x - b.x), Math.abs(a.y - b.y)), m)); a = b; }
  }
  return set;
}

// ---- paths ------------------------------------------------------------------------------------

export function addToPath(o: Path2D, p: BezierPath): Path2D {
  segments(p).forEach((s, i) => { if (!i) o.moveTo(s[0], s[1]); o.bezierCurveTo(s[2], s[3], s[4], s[5], s[6], s[7]); });
  if (!p.open && p.knots.length > 1) o.closePath();
  return o;
}
interface Region { full: boolean; parts: { op: NonNullable<BezierPath['operation']>; rule: CanvasFillRule; path: Path2D }[] }
/**
 * Subpaths without an operation belong to the part before them (letters with holes). When the first part
 * subtracts or intersects, the shape starts out as everything, which is how PSD files mean it.
 */
function region(paths: readonly BezierPath[]): Region {
  const parts: Region['parts'] = [];
  for (const p of paths) {
    if (!parts.length || p.operation) parts.push({ op: p.operation ?? 'combine', rule: p.fillRule === 'even-odd' ? 'evenodd' : 'nonzero', path: new Path2D() });
    addToPath(parts[parts.length - 1].path, p);
  }
  return { full: parts[0]?.op === 'subtract' || parts[0]?.op === 'intersect', parts };
}
const OPS = { combine: 'source-over', subtract: 'destination-out', intersect: 'destination-in', exclude: 'xor' } as const;
function fillRegion(g: Ctx, chunk: Rect, { full, parts }: Region): void {
  g.fillStyle = '#000';
  if (full) g.fillRect(chunk.x, chunk.y, chunk.w, chunk.h);
  for (const p of parts) { g.globalCompositeOperation = OPS[p.op]; g.fill(p.path, p.rule); }
  g.globalCompositeOperation = 'source-over';
}
function inRegion({ full, parts }: Region, x: number, y: number): boolean {
  const g = canvas();
  g.setTransform(1, 0, 0, 1, 0, 0);
  let v = full;
  for (const p of parts) { const i = g.isPointInPath(p.path, x, y, p.rule); v = p.op === 'combine' ? v || i : p.op === 'subtract' ? v && !i : p.op === 'intersect' ? v && i : v !== i; }
  return v;
}
function coverRegion(paths: readonly BezierPath[], r: Rect): Coverage {
  const reg = region(paths);
  const touched = touchOutline(paths, r, 2, true), { nx, ny } = cells(r);
  const out = cover(r, touched, (g, c) => fillRegion(g, c, reg));
  for (let ty = 0; ty < ny; ty++) for (let tx = 0; tx < nx; tx++) { const k = tileKey(tx, ty); if (!touched.has(k) && inRegion(reg, r.x + (tx + 0.5) * TILE, r.y + (ty + 0.5) * TILE)) out.set(k, 255); }
  return out;
}

export interface StrokeStyle { cap?: CanvasLineCap; join?: CanvasLineJoin; /** Dash, gap, ... in px. */ dash?: number[] }
const MITER = 10;
const reach = (w: number, s: StrokeStyle) => ((s.join ?? 'miter') === 'miter' ? MITER : s.cap === 'square' ? 1.5 : 1) * w / 2 + 2;
function coverStroke(paths: readonly BezierPath[], r: Rect, width: number, s: StrokeStyle): Coverage {
  const o = new Path2D();
  for (const p of paths) addToPath(o, p);
  return cover(r, touchOutline(paths, r, reach(width, s), false), g => {
    g.lineWidth = width; g.lineCap = s.cap ?? 'butt'; g.lineJoin = s.join ?? 'miter'; g.miterLimit = MITER;
    if (s.dash?.length && s.dash.some(v => v > 0)) g.setLineDash(s.dash.map(v => Math.max(0, v)));
    g.stroke(o);
  });
}
const FULL = new Uint8ClampedArray(N).fill(255);
const maskTiles = (c: Coverage) => new Map([...c].map(([k, v]) => [k, v === 255 ? FULL : v] as const));

/** Antialiased coverage (ch 1) of paths, limited to clip. `fill` is the value outside clip; the path itself is never inverted. */
export function rasterizePaths(paths: readonly BezierPath[], clip: Rect, fill = 0): TileImage {
  const r = outset(clip);
  if (isEmpty(r)) return TileImage.empty(1, fill);
  const tiles = maskTiles(coverRegion(paths, r));
  if (fill) { const { nx, ny } = cells(r); for (let ty = 0; ty < ny; ty++) for (let tx = 0; tx < nx; tx++) { const k = tileKey(tx, ty); if (!tiles.has(k)) tiles.set(k, new Uint8ClampedArray(N)); } }
  return new TileImage(1, fill, tiles, r.x, r.y).crop(r);
}
/** Coverage (ch 1) of a line drawn along paths. */
export function strokePaths(paths: readonly BezierPath[], width: number, style: StrokeStyle = {}, clip?: Rect): TileImage {
  const b = pathBounds(paths), all = b && outset(inflate(b, reach(width, style))), r = all && clip ? intersect(all, outset(clip)) : all;
  return !r || isEmpty(r) ? TileImage.empty(1) : new TileImage(1, 0, maskTiles(coverStroke(paths, r, width, style)), r.x, r.y).crop(r);
}

// ---- colour -----------------------------------------------------------------------------------

/** Straight RGBA for a tile. Solid paints hand back one shared tile. */
type Paint = (r: Rect) => Pixels;
const solidPaint = (c: RGB): Paint => {
  const t = new Uint8ClampedArray(N * 4);
  new Uint32Array(t.buffer).fill(pack(c, 255));
  return () => t;
};
const pack = (c: RGB, a: number) => ((a << 24) | (Math.round(c.b) << 16) | (Math.round(c.g) << 8) | Math.round(c.r)) >>> 0;
function paintFor(c: VectorContent, box: Rect): Paint {
  if (c.type === 'color') return solidPaint(psdColor(c.color));
  // Pattern tiles aren't kept in the document, so a re-rendered pattern becomes flat grey.
  if (c.type === 'pattern') return solidPaint({ r: 128, g: 128, b: 128 });
  const g = c.type === 'solid' ? c : solidGradient(c.name, rgb01(c.min), rgb01(c.max));
  const style = c.style ?? 'linear', ramp = gradientRamp(g, 1024, c.reverse), [a, b] = gradientAxis(box, c.angle ?? 90, c.scale ?? 1, c.offset, style);
  if (style !== 'linear' || c.dither) return r => paintGradient(r, style, a, b, ramp, c.dither);
  // Same result as paintGradient, stepping along rows: a full-canvas gradient has to keep up with a slider.
  const px = new Uint32Array(ramp.buffer), dx = b.x - a.x, dy = b.y - a.y, k = 1023 / (dx * dx + dy * dy || 1e-9);
  // Along one axis, tiles in the same row or column are identical and can be shared.
  const flatX = Math.abs(dx * k) < 1e-7, flatY = Math.abs(dy * k) < 1e-7, same = new Map<number, Pixels>();
  return r => {
    const key = flatX ? r.y : r.x, seen = (flatX || flatY) && same.get(key);
    if (seen) return seen;
    const t = new Uint8ClampedArray(r.w * r.h * 4), o = new Uint32Array(t.buffer);
    for (let y = 0, i = 0; y < r.h; y++) {
      const v0 = ((r.x + 0.5 - a.x) * dx + (r.y + y + 0.5 - a.y) * dy) * k + 0.5;
      for (let x = 0; x < r.w; x++, i++) { const v = v0 + x * dx * k; o[i] = px[v < 0 ? 0 : v > 1023 ? 1023 : v | 0]; }
    }
    if (flatX || flatY) same.set(key, t);
    return t;
  };
}
const rgb01 = (v: number[] = []): RGB => ({ r: (v[0] ?? 0) * 255, g: (v[1] ?? 0) * 255, b: (v[2] ?? 0) * 255 });

/** A flat colour seen through coverage. */
export function tint(cov: TileImage, c: RGB): TileImage {
  const tiles = new Map<number, Pixels>(), full = solidPaint(c), rgb = pack(c, 0);
  for (const [k, a] of cov.tiles) tiles.set(k, a === FULL ? full(cov.tileRect(k)) : colorTile(a, rgb));
  return new TileImage(4, 0, tiles, cov.ox, cov.oy);
}
function colorTile(a: Pixels, rgb: number): Pixels {
  const t = new Uint8ClampedArray(N * 4), o = new Uint32Array(t.buffer);
  for (let i = 0; i < N; i++) if (a[i]) o[i] = ((a[i] << 24) | rgb) >>> 0;
  return t;
}

/** Fill, then stroke. clip only matters for shapes that start out as "everything minus". */
export function renderShape(s: Shape, clip?: Rect): TileImage {
  const box = pathBounds(s.paths), st = s.stroke && s.stroke.width > 0 ? s.stroke : null;
  if (!box) return TileImage.empty(4);
  // A line has no inside, so its stroke is always centred.
  const align = st && s.paths.every(p => p.open) ? 'center' : st?.align, lw = !st ? 0 : align === 'center' ? st.width : st.width * 2;
  const style: StrokeStyle = { dash: st?.dash?.map(v => v * st.width) }, start = region(s.paths).full && clip ? outset(clip) : null;
  const r = start ?? outset(inflate(box, st && align !== 'inside' ? reach(lw, style) : 1));
  const R = coverRegion(s.paths, r), S = st ? coverStroke(s.paths, r, lw, style) : null;
  const fill = s.fill ? paintFor(s.fill, box) : null, flat = s.fill?.type === 'color' ? pack(psdColor(s.fill.color), 0) : -1;
  const tiles = new Map<number, Pixels>(), sc = st && pack(st.color, 0);
  for (const k of new Set([...(fill || st ? R.keys() : []), ...(S?.keys() ?? [])])) {
    const c = R.get(k) ?? 0, e = S?.get(k) ?? 0, tr = rect(r.x + keyX(k) * TILE, r.y + keyY(k) * TILE, TILE, TILE);
    if (!e) {
      if (!fill || !c) continue;
      if (c === 255) { tiles.set(k, fill(tr)); continue; }
      if (flat >= 0) { tiles.set(k, colorTile(c, flat)); continue; }
    }
    // Split each pixel into the part the stroke covers and the part the fill still shows, so no fill colour leaks past the stroke.
    const t = new Uint8ClampedArray(N * 4), o = new Uint32Array(t.buffer), f = fill?.(tr);
    for (let i = 0; i < N; i++) {
      const ci = typeof c === 'number' ? c / 255 : c[i] / 255, ei = typeof e === 'number' ? e / 255 : e[i] / 255;
      const cs = align === 'inside' ? ei * ci : align === 'outside' ? ei * (1 - ci) : ei, cf = f ? (align === 'outside' ? ci : ci * (1 - ei)) * f[i * 4 + 3] / 255 : 0, a = cs + cf;
      if (a <= 0) continue;
      if (!cs) { o[i] = ((Math.round(cf * 255) << 24) | (f![i * 4 + 2] << 16) | (f![i * 4 + 1] << 8) | f![i * 4]) >>> 0; continue; }
      if (!cf) { o[i] = ((Math.round(cs * 255) << 24) | sc!) >>> 0; continue; }
      const q = i * 4;
      t[q] = (st!.color.r * cs + f![q] * cf) / a; t[q + 1] = (st!.color.g * cs + f![q + 1] * cf) / a; t[q + 2] = (st!.color.b * cs + f![q + 2] * cf) / a; t[q + 3] = a * 255;
    }
    tiles.set(k, t);
  }
  const img = new TileImage(4, 0, tiles, r.x, r.y);
  return start ? img.crop(start) : img;
}

/** Fill layer content covering r. */
export function renderFill(c: VectorContent, r: Rect): TileImage {
  if (isEmpty(r)) return TileImage.empty(4);
  if (c.type === 'color') { const k = psdColor(c.color); return TileImage.solid(r, [Math.round(k.r), Math.round(k.g), Math.round(k.b), 255]); }
  const paint = paintFor(c, r), tiles = new Map<number, Pixels>(), { nx, ny } = cells(r);
  for (let ty = 0; ty < ny; ty++) for (let tx = 0; tx < nx; tx++) tiles.set(tileKey(tx, ty), paint(rect(r.x + tx * TILE, r.y + ty * TILE, TILE, TILE)));
  return new TileImage(4, 0, tiles, r.x, r.y).crop(r);
}
