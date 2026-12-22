import { intersect } from '../geom';
import type { TileImage } from '../tiles';
import { readSource, softenEdges, type TileSource } from './flood';
import { fromPlane } from './plane';
import { traceLoops, type Outline } from './trace';

/** Colours are read in blocks of cells, on demand. */
const BLOCK = 32;

/**
 * Quick Selection: every dab learns the colours under the brush and grows from there through similar,
 * edge-free pixels. Works on a grid of averaged cells (a brush is about 12 cells wide) so it keeps up
 * with the pointer at any image size; finish() redraws the border pixel by pixel.
 */
export class QuickSelect {
  readonly k: number;
  private gw: number; private gh: number;
  private mask: Uint8Array; private cells: Uint8Array; private loaded: Uint8Array; private bw: number;
  private palette: number[][] = [];
  private box = { x0: Infinity, y0: Infinity, x1: -1, y1: -1 };

  constructor(private width: number, private height: number, private src: TileSource, private radius: number) {
    const k = this.k = Math.max(1, Math.floor(radius / 6));
    this.gw = Math.ceil(width / k); this.gh = Math.ceil(height / k); this.bw = Math.ceil(this.gw / BLOCK);
    this.mask = new Uint8Array(this.gw * this.gh); this.cells = new Uint8Array(this.gw * this.gh * 4);
    this.loaded = new Uint8Array(this.bw * Math.ceil(this.gh / BLOCK));
  }

  /** Average premultiplied colour of every cell in the block holding cell (cx, cy). */
  private load(cx: number, cy: number): void {
    const bx = Math.floor(cx / BLOCK), by = Math.floor(cy / BLOCK), n = by * this.bw + bx;
    if (this.loaded[n]) return;
    this.loaded[n] = 1;
    const { k, gw } = this, r = intersect({ x: bx * BLOCK * k, y: by * BLOCK * k, w: BLOCK * k, h: BLOCK * k }, { x: 0, y: 0, w: this.width, h: this.height });
    const px = readSource(this.src, r, this.width, this.height), step = Math.max(1, k >> 2);
    for (let y = 0; y * k < r.h; y++) for (let x = 0; x * k < r.w; x++) {
      const s = [0, 0, 0, 0]; let c = 0;
      for (let v = y * k; v < Math.min(r.h, y * k + k); v += step) for (let u = x * k; u < Math.min(r.w, x * k + k); u += step) {
        const i = (v * r.w + u) * 4, a = px[i + 3];
        s[0] += px[i] * a / 255; s[1] += px[i + 1] * a / 255; s[2] += px[i + 2] * a / 255; s[3] += a; c++;
      }
      const o = ((by * BLOCK + y) * gw + bx * BLOCK + x) * 4;
      for (let j = 0; j < 4; j++) this.cells[o + j] = s[j] / c;
    }
  }
  private dist(i: number, c: ArrayLike<number>, o = 0): number {
    const p = this.cells, j = i * 4;
    return Math.sqrt((p[j] - c[o]) ** 2 + (p[j + 1] - c[o + 1]) ** 2 + (p[j + 2] - c[o + 2]) ** 2 + (p[j + 3] - c[o + 3]) ** 2);
  }

  /** One brush position in document pixels. */
  dab(x: number, y: number): void {
    const { gw, gh, k, cells, mask } = this, rad = Math.max(0.5, this.radius / k), cx = x / k, cy = y / k, queue: number[] = [];
    // One dab can only grow so far; in a large flat area the stroke carries it on.
    const reach = (rad * 20) ** 2;
    // The middle of the brush says what to select; its rim may already hang over an edge.
    const local: number[][] = [], rim: number[] = [];
    for (let v = Math.max(0, Math.floor(cy - rad)); v <= Math.min(gh - 1, cy + rad); v++) for (let u = Math.max(0, Math.floor(cx - rad)); u <= Math.min(gw - 1, cx + rad); u++) {
      const d = (u + 0.5 - cx) ** 2 + (v + 0.5 - cy) ** 2, i = v * gw + u;
      if (d > rad * rad && !(u === Math.floor(cx) && v === Math.floor(cy))) continue;
      this.load(u, v);
      if (d > Math.max(1, rad * rad / 4)) { rim.push(i); continue; }
      if (!local.some(c => this.dist(i, c) < 14)) local.push([...cells.subarray(i * 4, i * 4 + 4)]);
      queue.push(i);
    }
    for (const c of local) if (!this.palette.some(p => Math.hypot(...p.map((q, j) => q - c[j])) < 14)) this.palette.push(c);
    if (this.palette.length > 24) this.palette.splice(0, this.palette.length - 24);
    // The more varied the stroke, the more variation it accepts.
    const limit = 22 + Math.min(14, local.length * 2), edge = 20 + Math.min(10, local.length * 1.5);
    for (const i of rim) if (local.some(c => this.dist(i, c) < limit)) queue.push(i);
    for (const i of queue) if (!mask[i]) { mask[i] = 1; this.include(i % gw, Math.floor(i / gw)); }
    while (queue.length) {
      const i = queue.pop()!, u = i % gw, v = (i - u) / gw;
      for (let n = 0; n < 4; n++) {
        const nu = u + (n === 0 ? 1 : n === 1 ? -1 : 0), nv = v + (n === 2 ? 1 : n === 3 ? -1 : 0);
        if (nu < 0 || nv < 0 || nu >= gw || nv >= gh || (nu - cx) ** 2 + (nv - cy) ** 2 > reach) continue;
        const j = nv * gw + nu;
        if (mask[j]) continue;
        this.load(nu, nv);
        if (this.dist(j, cells, i * 4) > edge || !this.palette.some(c => this.dist(j, c) < limit)) continue;
        mask[j] = 1; this.include(nu, nv); queue.push(j);
      }
    }
  }
  private include(u: number, v: number): void { const b = this.box; if (u < b.x0) b.x0 = u; if (v < b.y0) b.y0 = v; if (u > b.x1) b.x1 = u; if (v > b.y1) b.y1 = v; }

  /** Cells with specks and pinholes voted away, plus an empty ring; (x, y) is the cell of its corner. */
  private tidy(pad: number) {
    const { x0, y0, x1, y1 } = this.box, x = x0 - pad, y = y0 - pad, w = x1 - x0 + 1 + 2 * pad, h = y1 - y0 + 1 + 2 * pad, m = new Uint8Array(w * h), o = new Uint8Array(w * h);
    for (let v = y0; v <= y1; v++) m.set(this.mask.subarray(v * this.gw + x0, v * this.gw + x1 + 1), (v - y) * w + x0 - x);
    for (let v = 1; v < h - 1; v++) for (let i = v * w + 1; i < v * w + w - 1; i++) {
      const s = m[i - 1] + m[i + 1] + m[i - w] + m[i + w] + m[i - w - 1] + m[i - w + 1] + m[i + w - 1] + m[i + w + 1];
      o[i] = s >= 6 ? 1 : s <= 1 ? 0 : m[i];
    }
    return { x, y, w, h, m: o };
  }
  /** Current region for live feedback. */
  outline(): Outline | null {
    if (this.box.x1 < 0) return null;
    const g = this.tidy(2);
    return traceLoops(g.m, g.w, g.h, g.x * this.k, g.y * this.k, this.k);
  }

  finish(): TileImage | null {
    if (this.box.x1 < 0) return null;
    const { k, gw, gh, width, height } = this, g = this.tidy(3), r = { x: g.x * k, y: g.y * k, w: g.w * k, h: g.h * k }, out = new Uint8ClampedArray(r.w * r.h);
    const at = (u: number, v: number) => u >= 0 && v >= 0 && u < g.w && v < g.h && g.m[v * g.w + u];
    for (let v = 0; v < g.h; v++) for (let u = 0; u < g.w; u++) {
      const c = at(u, v); let mixed = false;
      for (let b = -1; b <= 1 && !mixed; b++) for (let a = -1; a <= 1; a++) if (at(u + a, v + b) !== c && !(u + a + g.x < 0 || v + b + g.y < 0 || u + a + g.x >= gw || v + b + g.y >= gh)) { mixed = true; break; }
      if (!mixed || k === 1) { if (c) for (let y = v * k; y < v * k + k; y++) out.fill(255, y * r.w + u * k, y * r.w + u * k + k); continue; }
      if (g.x + u < 0 || g.y + v < 0 || g.x + u >= gw || g.y + v >= gh) continue;
      // Border cell: give each pixel to whichever side's nearby average colour it is closer to.
      const s = [[0, 0, 0, 0, 0], [0, 0, 0, 0, 0]];
      for (let b = -3; b <= 3; b++) for (let a = -3; a <= 3; a++) {
        const cu = u + a + g.x, cv = v + b + g.y;
        if (cu < 0 || cv < 0 || cu >= gw || cv >= gh) continue;
        this.load(cu, cv);
        const t = s[at(u + a, v + b) ? 1 : 0], i = (cv * gw + cu) * 4;
        for (let j = 0; j < 4; j++) t[j] += this.cells[i + j];
        t[4]++;
      }
      const cell = { x: (g.x + u) * k, y: (g.y + v) * k, w: k, h: k }, px = readSource(this.src, cell, width, height);
      for (let y = 0; y < k; y++) for (let x = 0; x < k; x++) {
        const i = (y * k + x) * 4, al = px[i + 3]; let d = 0;
        for (let j = 0; j < 4; j++) { const p = j < 3 ? px[i + j] * al / 255 : al; d += (p - s[0][j] / s[0][4]) ** 2 - (p - s[1][j] / s[1][4]) ** 2; }
        if (d > 0) out[(v * k + y) * r.w + u * k + x] = 255;
      }
    }
    return fromPlane(softenEdges(out, r.w, r.h), r, { x: 0, y: 0, w: width, h: height });
  }
}
