import type { Rect } from '../../core/geom';
import { TileImage } from '../../core/tiles';

/** Worker-side bitmap helpers. */
const STEP = 4096;
let gl: WebGL2RenderingContext | null = null;

/** Exact straight RGBA of a bitmap. Goes through a texture because a 2D canvas premultiplies. */
export async function readBitmap(bmp: ImageBitmap): Promise<TileImage> {
  let img = TileImage.empty(4);
  for (let y = 0; y < bmp.height; y += STEP) for (let x = 0; x < bmp.width; x += STEP) {
    const r = { x, y, w: Math.min(STEP, bmp.width - x), h: Math.min(STEP, bmp.height - y) };
    img = img.write(r, await readPart(bmp, r));
  }
  return img;
}
async function readPart(bmp: ImageBitmap, r: Rect): Promise<Uint8ClampedArray> {
  const part = await createImageBitmap(bmp, r.x, r.y, r.w, r.h, { premultiplyAlpha: 'none' });
  try {
    gl ??= new OffscreenCanvas(1, 1).getContext('webgl2');
    if (gl && !gl.isContextLost() && Math.max(r.w, r.h) <= gl.getParameter(gl.MAX_TEXTURE_SIZE)) {
      const out = new Uint8Array(r.w * r.h * 4), tex = gl.createTexture(), fb = gl.createFramebuffer();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, part);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      gl.readPixels(0, 0, r.w, r.h, gl.RGBA, gl.UNSIGNED_BYTE, out);
      const ok = !gl.getError();
      gl.deleteFramebuffer(fb); gl.deleteTexture(tex);
      if (ok) return new Uint8ClampedArray(out.buffer);
    }
    const g = new OffscreenCanvas(r.w, r.h).getContext('2d', { willReadFrequently: true })!;
    g.drawImage(part, 0, 0);
    return g.getImageData(0, 0, r.w, r.h).data;
  } finally { part.close(); }
}

export const fitInto = (w: number, h: number, box: { w: number; h: number }) => { const k = Math.min(1, box.w / w, box.h / h); return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) }; };
export async function resizeBitmap(src: ImageBitmapSource, w: number, h: number): Promise<ImageBitmap> {
  return createImageBitmap(src, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high', premultiplyAlpha: 'none' });
}
/** Small JPEG on white. */
export async function thumbnail(src: ImageBitmapSource, sw: number, sh: number, max: number): Promise<{ width: number; height: number; blob: Blob }> {
  const { w, h } = fitInto(sw, sh, { w: max, h: max }), small = await createImageBitmap(src, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' });
  const c = new OffscreenCanvas(w, h), g = c.getContext('2d')!;
  g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); g.drawImage(small, 0, 0); small.close();
  return { width: w, height: h, blob: await c.convertToBlob({ type: 'image/jpeg', quality: 0.85 }) };
}
