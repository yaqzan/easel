/**
 * PNG writer for straight RGBA. The canvas encoder premultiplies first, which shifts the colours of
 * semi-transparent pixels, so saving a PNG back would slowly damage it.
 */
export async function encodePng(rgba: Uint8ClampedArray, w: number, h: number, ppi?: number): Promise<Blob> {
  let opaque = true;
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) { opaque = false; break; }
  const bpp = opaque ? 3 : 4, stride = w * bpp, raw = new Uint8Array((stride + 1) * h);
  let prev = new Uint8Array(stride), cur = new Uint8Array(stride);
  const tries = [0, 1, 2, 4].map(type => ({ type, row: new Uint8Array(stride) }));
  let best = tries[0];
  for (let y = 0; y < h; y++) {
    for (let x = 0, s = y * w * 4, d = 0; x < w; x++, s += 4) { cur[d++] = rgba[s]; cur[d++] = rgba[s + 1]; cur[d++] = rgba[s + 2]; if (bpp === 4) cur[d++] = rgba[s + 3]; }
    // Usual heuristic: the filter whose output is closest to zero compresses best. Neighbouring rows agree, so ask every fourth.
    if (y % 4) filter(best.type, cur, prev, best.row, bpp);
    else { let low = Infinity; for (const t of tries) { const cost = filter(t.type, cur, prev, t.row, bpp); if (cost < low) { low = cost; best = t; } } }
    const o = y * (stride + 1);
    raw[o] = best.type; raw.set(best.row, o + 1);
    [prev, cur] = [cur, prev];
  }
  const data = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
  const ihdr = new Uint8Array(13), v = new DataView(ihdr.buffer);
  v.setUint32(0, w); v.setUint32(4, h); ihdr[8] = 8; ihdr[9] = opaque ? 2 : 6;
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('sRGB', new Uint8Array([0]))];
  if (ppi) { const p = new Uint8Array(9), pv = new DataView(p.buffer), m = Math.round(ppi / 0.0254); pv.setUint32(0, m); pv.setUint32(4, m); p[8] = 1; parts.push(chunk('pHYs', p)); }
  parts.push(chunk('IDAT', data), chunk('IEND', new Uint8Array(0)));
  return new Blob(parts, { type: 'image/png' });
}
/** Returns how far the filtered row is from zero. One loop per filter: this runs over every byte. */
function filter(type: number, cur: Uint8Array, up: Uint8Array, out: Uint8Array, bpp: number): number {
  const n = cur.length;
  if (type === 0) out.set(cur);
  else if (type === 1) { for (let i = 0; i < bpp; i++) out[i] = cur[i]; for (let i = bpp; i < n; i++) out[i] = cur[i] - cur[i - bpp]; }
  else if (type === 2) for (let i = 0; i < n; i++) out[i] = cur[i] - up[i];
  else {
    for (let i = 0; i < bpp; i++) out[i] = cur[i] - up[i];
    for (let i = bpp; i < n; i++) {
      const a = cur[i - bpp], b = up[i], c = up[i - bpp];
      let pa = b - c, pb = a - c, pc = pa + pb;
      if (pa < 0) pa = -pa; if (pb < 0) pb = -pb; if (pc < 0) pc = -pc;
      out[i] = cur[i] - (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
    }
  }
  let sum = 0;
  for (let i = 0; i < n; i++) { const v = (out[i] << 24) >> 24; sum += v < 0 ? -v : v; }
  return sum;
}
const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
function chunk(name: string, body: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(body.length + 12), v = new DataView(out.buffer);
  v.setUint32(0, body.length);
  for (let i = 0; i < 4; i++) out[4 + i] = name.charCodeAt(i);
  out.set(body, 8);
  let c = 0xffffffff;
  for (let i = 4; i < out.length - 4; i++) c = CRC[(c ^ out[i]) & 255] ^ (c >>> 8);
  v.setUint32(out.length - 4, ~c >>> 0);
  return out;
}
