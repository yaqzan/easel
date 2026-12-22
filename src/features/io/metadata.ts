/** Resolution and camera data (EXIF) in JPEG and PNG files, which browsers' decoders and encoders drop. */
const ascii = (b: Uint8Array, at: number, s: string) => [...s].every((c, i) => b[at + i] === c.charCodeAt(0));

/** Header segments of a JPEG: [start, end) including the marker. */
function* segments(b: Uint8Array): Generator<{ marker: number; start: number; end: number }> {
  for (let i = 2; i + 4 <= b.length && b[i] === 0xff && b[i + 1] !== 0xda;) {
    const end = i + 2 + ((b[i + 2] << 8) | b[i + 3]);
    yield { marker: b[i + 1], start: i, end };
    i = end;
  }
}
const isJpeg = (b: Uint8Array) => b[0] === 0xff && b[1] === 0xd8;

/** A tag from the first EXIF directory; `at` is where the TIFF header starts. */
function exifTag(b: Uint8Array, at: number, tag: number): { v: DataView; le: boolean; entry: number } | null {
  const v = new DataView(b.buffer, b.byteOffset + at, b.byteLength - at), le = v.getUint16(0) === 0x4949;
  const dir = v.getUint32(4, le), n = v.getUint16(dir, le);
  for (let i = 0; i < n; i++) { const e = dir + 2 + i * 12; if (v.getUint16(e, le) === tag) return { v, le, entry: e }; }
  return null;
}

export function readPpi(b: Uint8Array): number | null {
  try {
    if (isJpeg(b)) {
      let ppi: number | null = null;
      for (const s of segments(b)) {
        if (s.marker === 0xe0 && ascii(b, s.start + 4, 'JFIF')) { const u = b[s.start + 11], x = (b[s.start + 12] << 8) | b[s.start + 13]; if (u && x > 1) ppi = u === 2 ? x * 2.54 : x; }
        if (s.marker === 0xe1 && ascii(b, s.start + 4, 'Exif')) {
          const x = exifTag(b, s.start + 10, 0x011a), u = exifTag(b, s.start + 10, 0x0128);
          if (x) { const o = x.v.getUint32(x.entry + 8, x.le), r = x.v.getUint32(o, x.le) / x.v.getUint32(o + 4, x.le); if (r > 1 && isFinite(r)) ppi = u && u.v.getUint16(u.entry + 8, u.le) === 3 ? r * 2.54 : r; }
        }
      }
      return ppi;
    }
    if (ascii(b, 1, 'PNG')) {
      const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
      for (let i = 8; i + 12 < b.length && !ascii(b, i + 4, 'IDAT'); i += 12 + v.getUint32(i)) if (ascii(b, i + 4, 'pHYs') && b[i + 16] === 1) return Math.round(v.getUint32(i + 8) * 0.0254 * 100) / 100;
    }
  } catch { /* damaged header: no resolution */ }
  return null;
}

/** Camera data, captions and the like from the original JPEG, moved into the newly encoded one. */
export async function keepJpegMetadata(encoded: Blob, original: Uint8Array | null, ppi: number): Promise<Blob> {
  const b = new Uint8Array(await encoded.arrayBuffer());
  let at = 2;
  const first = segments(b).next().value;
  if (first && first.marker === 0xe0 && ascii(b, first.start + 4, 'JFIF')) {
    const d = Math.round(ppi);
    b[first.start + 11] = 1; b[first.start + 12] = b[first.start + 14] = d >> 8; b[first.start + 13] = b[first.start + 15] = d & 255;
    at = first.end;
  }
  const keep: Uint8Array<ArrayBuffer>[] = [];
  if (original && isJpeg(original)) for (const s of segments(original)) {
    if (s.marker !== 0xe1 && s.marker !== 0xed) continue;
    const seg = original.slice(s.start, s.end);
    // The pixels are upright now, so the rotation note has to go or viewers would turn them again.
    if (ascii(seg, 4, 'Exif')) try { const o = exifTag(seg, 10, 0x0112); o?.v.setUint16(o.entry + 8, 1, o.le); } catch { continue; }
    keep.push(seg);
  }
  return new Blob([b.subarray(0, at), ...keep, b.subarray(at)], { type: 'image/jpeg' });
}
