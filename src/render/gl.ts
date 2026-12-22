import { TILE, type Pixels } from '../core/tiles';

/** Small WebGL2 helpers: programs with cached uniform lookups, textures with framebuffers, the tile cache. */
export type GL = WebGL2RenderingContext;

/** Compiles in the background: asking whether it worked would wait for it, so that is left to the first use. */
export class Program {
  readonly id: WebGLProgram;
  private readonly at = new Map<string, WebGLUniformLocation | null>();
  private readonly shaders: WebGLShader[] = [];
  private checked = false;
  constructor(private readonly gl: GL, vs: string, fs: string, private readonly samplers: Record<string, number>) {
    const p = (this.id = gl.createProgram()!);
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(p, s);
      this.shaders.push(s);
    }
    gl.linkProgram(p);
  }
  private check(): void {
    const { gl, id } = this;
    this.checked = true;
    if (!gl.getProgramParameter(id, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`Program: ${gl.getProgramInfoLog(id)} ${this.shaders.map(s => gl.getShaderInfoLog(s)).join(' ')}`);
    for (const s of this.shaders.splice(0)) gl.deleteShader(s);
    gl.useProgram(id);
    for (const [name, unit] of Object.entries(this.samplers)) gl.uniform1i(this.loc(name), unit);
  }
  loc(name: string): WebGLUniformLocation | null {
    let l = this.at.get(name);
    if (l === undefined) this.at.set(name, (l = this.gl.getUniformLocation(this.id, name)));
    return l;
  }
  use(): this { if (this.checked) this.gl.useProgram(this.id); else this.check(); return this; }
  f(name: string, v: number): this { this.gl.uniform1f(this.loc(name), v); return this; }
  i(name: string, v: number | boolean): this { this.gl.uniform1i(this.loc(name), Number(v)); return this; }
  f2(name: string, x: number, y: number): this { this.gl.uniform2f(this.loc(name), x, y); return this; }
  i2(name: string, x: number, y: number): this { this.gl.uniform2i(this.loc(name), x, y); return this; }
}

/** A 2D texture you can also draw into. */
export interface Surface { tex: WebGLTexture; fbo: WebGLFramebuffer; w: number; h: number }
export function surface(gl: GL, w: number, h: number, format: number, levels = 1): Surface {
  const tex = gl.createTexture()!, fbo = gl.createFramebuffer()!;
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texStorage2D(gl.TEXTURE_2D, levels, format, w, h);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, levels > 1 ? gl.LINEAR_MIPMAP_LINEAR : gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, levels > 1 ? gl.LINEAR : gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  return { tex, fbo, w, h };
}
export function dropSurface(gl: GL, s: Surface | null | undefined): void { if (s) { gl.deleteTexture(s.tex); gl.deleteFramebuffer(s.fbo); } }

interface Page { tex: WebGLTexture; free: number[] }
export interface Slot { page: number; layer: number }
const PER_PAGE = 64;
/**
 * Tiles on the GPU, one array-texture layer each, keyed by the tile array itself. Tiles are never
 * mutated, so a tile is uploaded once however many layers, history states or positions use it, and
 * moving a layer or undoing costs nothing.
 */
export class TileCache {
  private readonly pages: (Page | null)[] = [];
  private readonly slots = new Map<Pixels, Slot>();
  uploads = 0;
  /** Tiles travel through a buffer: writing them straight into a texture can wait for everything the GPU still has to do. */
  private staging: WebGLBuffer | null = null;
  private used = Infinity;
  constructor(private readonly gl: GL, readonly ch: 1 | 4) {}
  get bytes(): number { return this.slots.size * TILE * TILE * this.ch; }
  page(i: number): WebGLTexture { return this.pages[i]!.tex; }

  slot(t: Pixels): Slot {
    const hit = this.slots.get(t);
    if (hit) return hit;
    const { gl } = this;
    let i = this.pages.findIndex(p => p && p.free.length);
    gl.activeTexture(gl.TEXTURE0);
    if (i < 0) {
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, this.ch === 4 ? gl.RGBA8 : gl.R8, TILE, TILE, PER_PAGE);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      const page = { tex, free: Array.from({ length: PER_PAGE }, (_, k) => PER_PAGE - 1 - k) };
      i = this.pages.indexOf(null);
      if (i < 0) i = this.pages.push(page) - 1; else this.pages[i] = page;
    }
    const s = { page: i, layer: this.pages[i]!.free.pop()! };
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.pages[i]!.tex);
    const size = t.length, room = size * PER_PAGE;
    gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, (this.staging ??= gl.createBuffer()!));
    // A full buffer is swapped for a new one instead of waiting until the GPU has read it.
    if (this.used + size > room) { gl.bufferData(gl.PIXEL_UNPACK_BUFFER, room, gl.STREAM_DRAW); this.used = 0; }
    gl.bufferSubData(gl.PIXEL_UNPACK_BUFFER, this.used, t);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, s.layer, TILE, TILE, 1, this.ch === 4 ? gl.RGBA : gl.RED, gl.UNSIGNED_BYTE, this.used);
    gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);
    this.used += size;
    this.slots.set(t, s);
    this.uploads++;
    return s;
  }

  rest(): void { this.gl.deleteBuffer(this.staging); this.staging = null; this.used = Infinity; }

  /** Forget the oldest tiles that aren't live until at most `spare` bytes of them remain. */
  sweep(live: ReadonlySet<Pixels>, spare: number): void {
    const size = TILE * TILE * this.ch, dead = [...this.slots.keys()].filter(t => !live.has(t));
    for (const t of dead.slice(0, Math.max(0, dead.length - Math.floor(spare / size)))) {
      const s = this.slots.get(t)!, p = this.pages[s.page]!;
      this.slots.delete(t);
      p.free.push(s.layer);
      if (p.free.length === PER_PAGE) { this.gl.deleteTexture(p.tex); this.pages[s.page] = null; }
    }
  }
}
