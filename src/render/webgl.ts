import type { View } from '../app/session';
import { dpr } from '../app/view';
import { passesOf, runStack } from '../core/composite';
import { intersect, isEmpty, union, type Rect } from '../core/geom';
import { docRect, hasPixels, walk, type Doc } from '../core/model';
import type { Pixels, TileImage } from '../core/tiles';
import { BLOCK, GLBackend } from './compositor';
import { changedArea, changedTiles, type Tree } from './dirty';
import { dropSurface, surface, type GL, type Surface } from './gl';
import { COPY_FS, FINISH_FS, FULL_VS, HALVE_FS, VIEW_FS } from './shaders';
import type { RenderExtras, RenderStats } from './types';

const KEEP_BYTES = 256e6, KEEP_MS = 30000;

/** A document-sized image with half-size levels, refreshed only where it changed and only as deep as the zoom needs. */
class Pyramid {
  readonly levels: Surface[] = [];
  private stale: (Rect | null)[] = [];
  constructor(private readonly k: GLBackend, private readonly gl: GL, readonly w: number, readonly h: number, private readonly format: number, private readonly straight: boolean) {
    this.levels.push(surface(gl, w, h, format));
  }
  touch(r: Rect): void { this.stale = this.levels.map((_, i) => (i ? union(this.stale[i] ?? null, r) : null)); }
  /** Bring level n (or the smallest there is) up to date and return its index. */
  level(n: number): number {
    const { gl, k } = this;
    let i = 0;
    while (i < n && Math.max(this.levels[i].w, this.levels[i].h) > 1) {
      const from = this.levels[i++];
      let to = this.levels[i], r = this.stale[i] ?? null;
      if (!to) { this.levels.push((to = surface(gl, Math.ceil(from.w / 2), Math.ceil(from.h / 2), this.format))); r = { x: 0, y: 0, w: this.w, h: this.h }; }
      if (!r) continue;
      this.stale[i] = null;
      const s = 2 ** i, x = Math.floor(r.x / s), y = Math.floor(r.y / s);
      k.program('halve', () => HALVE_FS, FULL_VS).use().i('uStraight', this.straight && i === 1);
      k.bind(1, from.tex);
      k.into(to, { x, y, w: Math.ceil((r.x + r.w) / s) - x, h: Math.ceil((r.y + r.h) / s) - y });
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    return i;
  }
  drop(): void { for (const s of this.levels) dropSurface(this.gl, s); }
}

/** Everything that lives on the GPU for one context. Rebuilt from scratch after a lost context. */
export class Engine {
  private readonly k: GLBackend;
  private doc: Pyramid | null = null;
  private mask: Pyramid | null = null;
  private maskImage: TileImage | null = null;
  private tree: Tree | null = null;
  private last: Doc | null = null;
  private screen: { tex: WebGLTexture; w: number; h: number } | null = null;
  private idle = 0;
  readonly maxSize: number;
  readonly stats: RenderStats = { composites: 0, uploads: 0, dirty: null, gpuTileBytes: 0 };

  constructor(readonly gl: GL) {
    this.k = new GLBackend(gl);
    this.maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.DITHER);
    this.k.program('view', () => VIEW_FS, FULL_VS); this.k.program('finish', () => FINISH_FS, FULL_VS); this.k.program('halve', () => HALVE_FS, FULL_VS);
  }

  render(d: Doc, v: View, x: RenderExtras): void {
    this.sync(d, x);
    const { gl, k } = this, cw = gl.drawingBufferWidth, ch = gl.drawingBufferHeight, mask = x.soloMask ?? x.quickMask;
    const n = Math.max(0, Math.floor(Math.log2(1 / v.zoom) + 1e-6)), colour = this.doc!, l = colour.level(n);
    if (mask) this.mask!.level(n);
    const c = Math.cos(v.rot), s = Math.sin(v.rot), square = Math.abs(Math.sin(2 * v.rot)) < 1e-9;
    // Unrotated: put the canvas corner on a whole device pixel, so 100% is exact and edges are crisp.
    let ox = cw / 2 + v.zoom * (-v.cx * c + v.cy * s), oy = ch / 2 + v.zoom * (-v.cx * s - v.cy * c);
    if (square) { ox = Math.round(ox); oy = Math.round(oy); }
    const p = k.program('view', () => VIEW_FS, FULL_VS).use();
    p.i('uStraight', l === 0).i('uNearest', square && v.zoom >= 2).i('uRotated', !square).i('uSolo', !!x.soloMask).i('uQuick', !!x.quickMask && !x.soloMask)
      .f2('uDoc', d.width, d.height).f2('uAt', ox, oy).f('uCanvasH', ch).f('uZoom', v.zoom).f('uScale', 2 ** -l).f('uCheck', 8 * dpr());
    gl.uniformMatrix2fv(p.loc('uInv'), false, [c / v.zoom, -s / v.zoom, s / v.zoom, c / v.zoom]);
    k.bind(0, colour.levels[l].tex); k.bind(1, mask ? this.mask!.levels[l].tex : null);
    this.toScreen();
  }
  private toScreen(): void {
    const { gl } = this, w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.disable(gl.SCISSOR_TEST); gl.viewport(0, 0, w, h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Recomposite what changed since the last frame. */
  private sync(d: Doc, x: RenderExtras): void {
    const { gl, k } = this, before = k.colour.uploads + k.masks.uploads, all = docRect(d);
    if (!this.doc || this.doc.w !== d.width || this.doc.h !== d.height) {
      this.doc?.drop(); this.mask?.drop();
      this.doc = new Pyramid(k, gl, d.width, d.height, gl.RGBA8, true);
      this.mask = this.maskImage = this.tree = null;
    }
    const next: Tree = { layers: d.layers, transforms: x.transforms, canvas: all }, old = this.tree;
    const area = !old ? all : old.layers === next.layers && old.transforms === next.transforms ? null : changedArea(old, next);
    this.tree = next; this.last = d;
    const dirty = area && intersect(area, all);
    if (dirty && !isEmpty(dirty)) {
      for (let y = Math.floor(dirty.y / BLOCK) * BLOCK; y < dirty.y + dirty.h; y += BLOCK) for (let bx = Math.floor(dirty.x / BLOCK) * BLOCK; bx < dirty.x + dirty.w; bx += BLOCK)
        this.block(d, x, intersect(dirty, { x: bx, y, w: BLOCK, h: BLOCK }));
      this.doc.touch(dirty);
      this.stats.composites++;
      this.stats.dirty = dirty;
    }
    if (!x.transforms) k.dropFlats();
    const mask = x.soloMask ?? x.quickMask ?? null;
    if (mask && mask !== this.maskImage) {
      this.mask ??= new Pyramid(k, gl, d.width, d.height, gl.R8, false);
      const r = this.maskImage ? changedTiles(this.maskImage, mask) : all, q = r && intersect(r, all);
      if (q && !isEmpty(q)) { k.drawMask(this.mask.levels[0], mask, q); this.mask.touch(q); }
      this.maskImage = mask;
    }
    const added = k.colour.uploads + k.masks.uploads - before;
    this.stats.uploads += added;
    this.stats.gpuTileBytes = k.colour.bytes + k.masks.bytes;
    if (added || area) {
      if (this.stats.gpuTileBytes > this.sweptTo + 2 * KEEP_BYTES) this.sweep(KEEP_BYTES);
      clearTimeout(this.idle);
      this.idle = window.setTimeout(() => { if (!gl.isContextLost()) this.sweep(0); }, KEEP_MS);
    }
  }
  private block(d: Doc, x: RenderExtras, r: Rect): void {
    const { gl, k } = this;
    k.region = r;
    const acc = k.fresh();
    runStack(k, acc, d.layers, { transforms: x.transforms, canvas: docRect(d) });
    k.program('finish', () => FINISH_FS, FULL_VS).use().i2('uOrigin', r.x, r.y);
    k.bind(1, acc.s.tex);
    k.into(this.doc!.levels[0], r);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    k.free(acc);
  }

  /** Tiles of old history states stay on the GPU for a while (undo), then go. */
  private sweptTo = 0;
  private sweep(spare: number): void {
    const live = new Set<Pixels>(), add = (im: TileImage | null | undefined) => { if (im) for (const t of im.tiles.values()) live.add(t); };
    walk(this.last!.layers, l => {
      if (hasPixels(l)) add(l.image);
      add(l.mask?.image); add(l.vectorMask?.image);
      const p = passesOf(l, docRect(this.last!));
      for (const e of [...p.below, ...p.inside, ...p.above]) add(e.image);
    });
    add(this.maskImage);
    this.k.colour.sweep(live, spare); this.k.masks.sweep(live, spare / 4);
    this.sweptTo = this.stats.gpuTileBytes = this.k.colour.bytes + this.k.masks.bytes;
  }

  /** Straight RGBA of the last composite, top row first. */
  read(): Uint8Array {
    const { gl } = this, { w, h, levels: [s] } = this.doc!, out = new Uint8Array(w * h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, s.fbo);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, out);
    return out;
  }

  /** Show a finished screen image (software fallback on a canvas that already has a GL context). */
  show(img: HTMLCanvasElement): void {
    const { gl, k } = this;
    gl.activeTexture(gl.TEXTURE1);
    if (!this.screen || this.screen.w !== img.width || this.screen.h !== img.height) {
      if (this.screen) gl.deleteTexture(this.screen.tex);
      this.screen = { tex: gl.createTexture()!, w: img.width, h: img.height };
      gl.bindTexture(gl.TEXTURE_2D, this.screen.tex); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, img.width, img.height);
    }
    k.program('copy', () => COPY_FS, FULL_VS).use().f('uCanvasH', gl.drawingBufferHeight);
    k.bind(1, this.screen.tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    this.toScreen();
  }
  /** No document any more: give its memory back, keep the programs. */
  forget(): void {
    clearTimeout(this.idle);
    this.doc?.drop(); this.mask?.drop();
    this.doc = this.mask = this.maskImage = this.tree = this.last = null;
    this.k.dropFlats();
    for (const c of [this.k.colour, this.k.masks]) c.sweep(new Set(), 0);
    this.k.rest();
    this.sweptTo = 0;
  }
  dispose(): void { clearTimeout(this.idle); }
}
