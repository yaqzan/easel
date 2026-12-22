import { adjustGL, defaultAdjustment, type GLAdjust } from '../core/adjust';
import { blendIndex, fillIsSpecial } from '../core/blend';
import type { Backend, Paint, Placed } from '../core/composite';
import { boundsOfTransformed, corners, integerTranslation, intersect, invert, isEmpty, union, type Mat3, type Rect } from '../core/geom';
import type { Adjustment } from '../core/model';
import { TILE, type TileImage } from '../core/tiles';
import { dropSurface, Program, surface, TileCache, type GL, type Surface } from './gl';
import { flattenFS, FULL_VS, LERP_FS, paintFS, QUADS_VS, WARP_FS } from './shaders';

/** Documents are composited in blocks this big, so scratch memory doesn't grow with the canvas. */
export const BLOCK = 1024;
const UNITS = { uBack: 0, uSrc: 1, uMaskT: 2, uShape: 3, uLut: 4, uTiles: 5, uMasks: 6, uColor: 0, uMask: 1 };
const IDENTITY_ADJUST: GLAdjust = { key: 'identity', glsl: 'vec3 adjust(vec3 c) { return c; }' };

/** Premultiplied float block. `r` = document rect drawn so far; outside it the block is transparent. */
export interface Block { s: Surface; r: Rect | null }
interface Batch { src: number; mask: number; data: number[]; r: Rect }
interface MaskSource { tiles: TileImage | null; block: Block | null }

/** The GPU half of core/composite.ts: same operations, same formulas (core/blend.ts holds both versions). */
export class GLBackend implements Backend<Block> {
  region: Rect = { x: 0, y: 0, w: 0, h: 0 };
  readonly colour: TileCache;
  readonly masks: TileCache;
  private readonly format: number;
  private readonly directBlend: boolean;
  private readonly pool: Surface[] = [];
  private readonly programs = new Map<string, Program>();
  private readonly none: WebGLTexture;
  private readonly noneArray: WebGLTexture;
  private readonly lut: WebGLTexture;
  private readonly vao: WebGLVertexArrayObject;
  private readonly instances: WebGLBuffer;
  private readonly flats = new Map<TileImage, { s: Surface; r: Rect }>();
  private readonly adj = new WeakMap<Adjustment, GLAdjust>();
  private readonly aniso: { ext: EXT_texture_filter_anisotropic; max: number } | null;

  constructor(private readonly gl: GL) {
    // Float targets keep faint pixels exact. Every WebGL2 GPU of the last decade has the extension.
    if (gl.getExtension('EXT_color_buffer_float')) { this.format = gl.RGBA32F; this.directBlend = !!gl.getExtension('EXT_float_blend'); }
    else if (gl.getExtension('EXT_color_buffer_half_float')) { this.format = gl.RGBA16F; this.directBlend = true; }
    else throw new Error('No float render targets');
    const an = gl.getExtension('EXT_texture_filter_anisotropic');
    this.aniso = an && { ext: an, max: Math.min(8, gl.getParameter(an.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number) };
    this.colour = new TileCache(gl, 4);
    this.masks = new TileCache(gl, 1);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.activeTexture(gl.TEXTURE0);
    this.none = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.none); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 1, 1);
    this.lut = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.lut); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 256, 1);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    this.noneArray = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.noneArray); gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, 1, 1, 1);
    this.vao = gl.createVertexArray()!;
    this.instances = gl.createBuffer()!;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
    [[4, 0], [3, 16], [3, 28]].forEach(([n, at], i) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, 40, at); gl.vertexAttribDivisor(i, 1); });
    gl.bindVertexArray(null);
    // Compile the everyday programs now rather than on the first stroke or slider.
    this.program('tiles', () => paintFS('tiles')); this.program('target', () => paintFS('target')); this.program('lerp', () => LERP_FS);
    for (const a of [IDENTITY_ADJUST, adjustGL({ type: 'invert' }), adjustGL({ ...defaultAdjustment('hue/saturation'), master: { hue: 1, saturation: 0, lightness: 0 } })]) if (a) this.program(`adjust:${a.key}`, () => paintFS({ glsl: a.glsl }));
  }

  /** Give back scratch memory and upload buffers; both are made again when needed. */
  rest(): void { for (const p of this.pool.splice(0)) dropSurface(this.gl, p); this.colour.rest(); this.masks.rest(); }

  // ---- targets
  private take(): Block { return { s: this.pool.pop() ?? surface(this.gl, BLOCK, BLOCK, this.format), r: null }; }
  fresh(): Block {
    const b = this.take(), { gl, region: R } = this;
    this.into(b.s, { ...R, x: 0, y: 0 });
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    return b;
  }
  clone(b: Block): Block { const t = this.take(); this.copy(b.s, t.s, this.region); t.r = b.r; return t; }
  free(b: Block): void { this.pool.push(b.s); }

  /** Draw into s, limited to rect r (target pixels). */
  into(s: Surface | null, r: Rect): void {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, s && s.fbo);
    if (s) gl.viewport(0, 0, s.w, s.h);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(r.x, r.y, Math.max(0, r.w), Math.max(0, r.h));
  }
  private copy(a: Surface, b: Surface, r: Rect): void {
    const { gl, region: R } = this, x = r.x - R.x, y = r.y - R.y;
    gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, a.fbo); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, b.fbo);
    gl.blitFramebuffer(x, y, x + r.w, y + r.h, x, y, x + r.w, y + r.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
  }
  program(key: string, fs: () => string, vs = QUADS_VS): Program {
    let p = this.programs.get(key);
    if (!p) this.programs.set(key, (p = new Program(this.gl, vs, fs(), UNITS)));
    return p;
  }
  bind(unit: number, tex: WebGLTexture | null, array = false): void {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(array ? gl.TEXTURE_2D_ARRAY : gl.TEXTURE_2D, tex ?? (array ? this.noneArray : this.none));
  }

  // ---- geometry
  /** Cut r along the mask's tiles; parts where the mask is 0 are dropped. */
  private cut(r: Rect, mask: TileImage | null, each: (q: Rect, page: number, x: number, y: number, z: number) => void): void {
    if (!mask) return each(r, -1, 1, 0, -1);
    const { ox, oy, fill } = mask;
    const hit: Rect[] = [];
    mask.eachTile(r, (t, tr, q) => { const s = this.masks.slot(t); each(q, s.page, tr.x, tr.y, s.layer); hit.push(q); });
    if (!fill) return;
    if (!hit.length) return each(r, -1, fill / 255, 0, -1);
    const key = new Set(hit.map(q => `${Math.floor((q.x - ox) / TILE)},${Math.floor((q.y - oy) / TILE)}`));
    for (let ty = Math.floor((r.y - oy) / TILE); oy + ty * TILE < r.y + r.h; ty++) for (let tx = Math.floor((r.x - ox) / TILE); ox + tx * TILE < r.x + r.w; tx++)
      if (!key.has(`${tx},${ty}`)) each(intersect(r, { x: ox + tx * TILE, y: oy + ty * TILE, w: TILE, h: TILE }), -1, fill / 255, 0, -1);
  }
  private batches(): { add: (r: Rect, src: [number, number, number, number], page: number, x: number, y: number, z: number) => void; list: () => Batch[] } {
    const by = new Map<number, Batch>();
    return {
      add: (r, [sp, sx, sy, sz], page, x, y, z) => {
        const k = (sp + 1) * 4096 + page + 1;
        let b = by.get(k);
        if (!b) by.set(k, (b = { src: sp, mask: page, data: [], r }));
        b.data.push(r.x, r.y, r.w, r.h, sx, sy, sz, x, y, z);
        b.r = union(b.r, r)!;
      },
      list: () => [...by.values()],
    };
  }
  private rects(r: Rect, mask: TileImage | null): Batch[] {
    const b = this.batches();
    this.cut(r, mask, (q, page, x, y, z) => b.add(q, [-1, 0, 0, -1], page, x, y, z));
    return b.list();
  }
  private tiles(img: TileImage, mask: TileImage | null, clip: Rect): Batch[] {
    const b = this.batches();
    img.eachTile(clip, (t, tr, part) => {
      const s = this.colour.slot(t);
      this.cut(part, mask, (q, page, x, y, z) => b.add(q, [s.page, tr.x, tr.y, s.layer], page, x, y, z));
    });
    return b.list();
  }
  /** Draw batches with p (already in use, target already bound). */
  quads(p: Program, list: readonly Batch[], src: TileCache, size: { w: number; h: number }, origin: { x: number; y: number }): void {
    const { gl } = this;
    p.i2('uOrigin', origin.x, origin.y).f2('uSize', size.w, size.h);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instances);
    for (const b of list) {
      this.bind(UNITS.uTiles, b.src < 0 ? null : src.page(b.src), true);
      this.bind(UNITS.uMasks, b.mask < 0 ? null : this.masks.page(b.mask), true);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(b.data), gl.STREAM_DRAW);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, b.data.length / 10);
    }
    gl.bindVertexArray(null);
  }

  // ---- operations
  private paint(dst: Block, prog: Program, list: Batch[], p: Paint, o: { src?: Block; mask: MaskSource; solid?: boolean; needsBack?: boolean }): void {
    const { gl, region: R } = this;
    let r: Rect | null = null;
    for (const b of list) r = union(r, b.r);
    if (!r) return;
    const special = fillIsSpecial(p.blend), mode = blendIndex(p.blend), direct = this.directBlend && mode < 2 && !o.needsBack;
    const back = direct ? null : this.take();
    if (back) this.copy(dst.s, back.s, r);
    prog.use().i('uMode', mode).f('uOpacity', p.opacity * (special ? 1 : p.fill)).f('uFill', special ? p.fill : 1)
      .i('uAtop', p.atop).i('uSolid', !!o.solid).i('uDirect', direct).i('uUseMaskT', !!o.mask.block);
    this.bind(UNITS.uBack, back && back.s.tex); this.bind(UNITS.uSrc, o.src ? o.src.s.tex : null); this.bind(UNITS.uMaskT, o.mask.block && o.mask.block.s.tex);
    this.into(dst.s, { x: r.x - R.x, y: r.y - R.y, w: r.w, h: r.h });
    if (direct) { gl.enable(gl.BLEND); if (p.atop) gl.blendFuncSeparate(gl.DST_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE); else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); }
    this.quads(prog, list, this.colour, dst.s, R);
    gl.disable(gl.BLEND);
    if (back) this.free(back);
    dst.r = union(dst.r, r);
  }

  image(dst: Block, src: Placed, mask: Placed | null, p: Paint): void {
    const mk = this.mask(mask), move = src.m && integerTranslation(src.m);
    if (!src.m || move) {
      const img = move ? src.image.translate(move.x, move.y) : src.image;
      this.paint(dst, this.program('tiles', () => paintFS('tiles')), this.tiles(img, mk.tiles, this.region), p, { mask: mk });
    } else {
      const w = this.warp(src.image, src.m);
      if (w) { this.mergeWith(dst, w, mk, p, false); this.free(w); }
    }
    if (mk.block) this.free(mk.block);
  }
  merge(dst: Block, src: Block, mask: Placed | null, p: Paint, solid = false): void {
    const mk = this.mask(mask);
    this.mergeWith(dst, src, mk, p, solid);
    if (mk.block) this.free(mk.block);
  }
  private mergeWith(dst: Block, src: Block, mask: MaskSource, p: Paint, solid: boolean): void {
    if (src.r) this.paint(dst, this.program('target', () => paintFS('target')), this.rects(src.r, mask.tiles), p, { src, mask, solid });
  }
  adjust(dst: Block, adj: Adjustment, mask: Placed | null, p: Paint): void {
    if (!dst.r) return;
    let a = this.adj.get(adj);
    // An adjustment that changes nothing still blends the image with itself in, say, Multiply.
    if (!a) this.adj.set(adj, (a = adjustGL(adj) ?? IDENTITY_ADJUST));
    const { gl } = this, mk = this.mask(mask), { glsl } = a, prog = this.program(`adjust:${a.key}`, () => paintFS({ glsl })).use();
    if (a.params) gl.uniform1fv(prog.loc('uP') ?? prog.loc('uP[0]'), a.params);
    this.bind(UNITS.uLut, this.lut);
    if (a.lut) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 1, gl.RGBA, gl.UNSIGNED_BYTE, a.lut);
    this.paint(dst, prog, this.rects(dst.r, mk.tiles), { ...p, atop: true }, { mask: mk, needsBack: true });
    if (mk.block) this.free(mk.block);
  }
  lerp(dst: Block, src: Block, mask: Placed | null, shape: Block | null, opacity: number, dissolve: boolean): void {
    const { region: R } = this, area = shape ? shape.r : union(dst.r, src.r);
    if (!area) return;
    const mk = this.mask(mask), list = this.rects(area, mk.tiles), back = this.take();
    this.copy(dst.s, back.s, area);
    const prog = this.program('lerp', () => LERP_FS).use().f('uOpacity', opacity).i('uUseShape', !!shape).i('uDissolve', dissolve).i('uUseMaskT', !!mk.block);
    this.bind(UNITS.uBack, back.s.tex); this.bind(UNITS.uSrc, src.s.tex); this.bind(UNITS.uShape, shape && shape.s.tex); this.bind(UNITS.uMaskT, mk.block && mk.block.s.tex);
    this.into(dst.s, { x: area.x - R.x, y: area.y - R.y, w: area.w, h: area.h });
    this.quads(prog, list, this.colour, dst.s, R);
    this.free(back);
    if (mk.block) this.free(mk.block);
    dst.r = union(dst.r, area);
  }

  // ---- transform preview
  private mask(p: Placed | null): MaskSource {
    if (!p) return { tiles: null, block: null };
    const move = p.m && integerTranslation(p.m);
    if (!p.m || move) return { tiles: move ? p.image.translate(move.x, move.y) : p.image, block: null };
    const block = this.warp(p.image, p.m);
    return block ? { tiles: null, block } : { tiles: p.image, block: null };
  }
  /** The image drawn through m into a new block. Null when nothing lands here (masks: only the fill). */
  private warp(img: TileImage, m: Mat3): Block | null {
    const inv = invert(m), f = inv && this.flatten(img), { gl, region: R } = this;
    if (!inv || !f) return null;
    // Corners behind the viewer make bounds meaningless; then just cover the block.
    const behind = corners(f.r).some(c => m[6] * c.x + m[7] * c.y + m[8] <= 0);
    const area = img.ch === 1 || behind ? R : intersect(R, boundsOfTransformed(m, f.r));
    if (isEmpty(area)) return null;
    const b = img.ch === 1 ? this.take() : this.fresh(), p = this.program('warp', () => WARP_FS, FULL_VS).use();
    p.i2('uOrigin', R.x, R.y).f('uOutside', img.ch === 1 ? img.fill / 255 : 0);
    gl.uniform4f(p.loc('uRect'), f.r.x, f.r.y, f.r.w, f.r.h);
    // Sign the matrix so h.z > 0 means "in front".
    const c = corners(f.r)[0], z = m[6] * c.x + m[7] * c.y + m[8] < 0 ? -1 : 1;
    gl.uniformMatrix3fv(p.loc('uInv'), true, inv.map(v => v * z));
    this.bind(UNITS.uSrc, f.s.tex);
    this.into(b.s, { x: area.x - R.x, y: area.y - R.y, w: area.w, h: area.h });
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    b.r = area;
    return b;
  }
  /** Whole image as one mipmapped texture (premultiplied), kept while a transform is on screen. */
  private flatten(img: TileImage): { s: Surface; r: Rect } | null {
    const hit = this.flats.get(img);
    if (hit) return hit;
    const r = img.bounds(), { gl } = this, limit = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    if (!r || r.w > limit || r.h > limit) return null;
    const s = surface(gl, r.w, r.h, img.ch === 4 ? gl.RGBA8 : gl.R8, 1 + Math.floor(Math.log2(Math.max(r.w, r.h))));
    if (this.aniso) gl.texParameterf(gl.TEXTURE_2D, this.aniso.ext.TEXTURE_MAX_ANISOTROPY_EXT, this.aniso.max);
    this.into(s, { x: 0, y: 0, w: r.w, h: r.h });
    const f = img.fill / 255, cache = img.ch === 4 ? this.colour : this.masks, b = this.batches();
    gl.clearColor(f, f, f, f); gl.clear(gl.COLOR_BUFFER_BIT);
    img.eachTile(r, (t, tr, q) => { const k = cache.slot(t); b.add(q, [k.page, tr.x, tr.y, k.layer], -1, 1, 0, -1); });
    const p = this.program(`flatten${img.ch}`, () => flattenFS(img.ch)).use();
    this.into(s, { x: 0, y: 0, w: r.w, h: r.h });
    this.quads(p, b.list(), cache, s, r);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, s.tex); gl.generateMipmap(gl.TEXTURE_2D);
    const e = { s, r };
    this.flats.set(img, e);
    return e;
  }
  dropFlats(): void { for (const f of this.flats.values()) dropSurface(this.gl, f.s); this.flats.clear(); }

  /** Coverage image into a document-sized single channel surface, over rect r. */
  drawMask(dst: Surface, img: TileImage, r: Rect): void {
    const b = this.batches();
    this.cut(r, img, (q, page, x, y, z) => b.add(q, page < 0 ? [-1, x, 0, -1] : [page, x, y, z], -1, 1, 0, -1));
    const p = this.program('flatten1', () => flattenFS(1)).use();
    this.into(dst, r);
    this.gl.clearColor(0, 0, 0, 0); this.gl.clear(this.gl.COLOR_BUFFER_BIT);
    this.quads(p, b.list(), this.masks, dst, { x: 0, y: 0 });
  }
}
