import { compositeDoc } from '../../core/composite';
import { type Doc, hasPixels, type Layer, walk } from '../../core/model';
import { docFromPsd, psdFromDoc } from '../../core/psd';
import { TileImage } from '../../core/tiles';
import { greyToRgba, rgbaToGrey, layerImage, onWhite, working } from '../fill/pixels';
import { keepJpegMetadata, readPpi } from './metadata';
import { fitInto, readBitmap, resizeBitmap, thumbnail } from './pixels';
import { encodePng } from './png';
import { type EncodeOptions, type Encoded, type Jobs, type OpenedImage, type OpenedPsd, revive } from './protocol';

/** Everything slow about files: parsing, compositing, encoding. One job at a time keeps memory in check. */
const TYPES = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' } as const;
let flat: ImageData | null = null;
let say: (text: string) => void = () => {};

const jobs: { [K in keyof Jobs]: (a: Parameters<Jobs[K]>[0]) => Promise<ReturnType<Jobs[K]>> } = {
  async openPsd({ buf, name }): Promise<OpenedPsd> {
    const r = docFromPsd(buf, (n, of) => { if (n % 5 === 0) say(`Opening ${name}: layer ${n} of ${of}`); });
    const t = r.doc.psd?.imageResources?.thumbnailRaw;
    walk(r.doc.layers, l => { if (hasPixels(l)) l.image.bounds(); }); // cached on the image, so the page doesn't have to
    return { ...r, thumb: t ? new Blob([t.data as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }) : null };
  },
  async openImage({ source, fit }): Promise<OpenedImage> {
    let bmp = source instanceof Blob ? await createImageBitmap(source, { premultiplyAlpha: 'none', imageOrientation: 'from-image' }) : source;
    const { width, height } = bmp, s = fit ? fitInto(width, height, fit) : { w: width, h: height };
    if (s.w !== width || s.h !== height) { const b = await resizeBitmap(bmp, s.w, s.h); bmp.close(); bmp = b; }
    const image = await readBitmap(bmp), thumb = fit ? null : (await thumbnail(bmp, s.w, s.h, 320)).blob;
    bmp.close();
    const px = image.read({ x: 0, y: 0, w: s.w, h: s.h });
    let opaque = true;
    for (let i = 3; i < px.length; i += 4) if (px[i] !== 255) { opaque = false; break; }
    let frames = 1, ppi: number | null = null;
    if (source instanceof Blob && !fit) {
      ppi = readPpi(new Uint8Array(await source.slice(0, 262144).arrayBuffer()));
      frames = await countFrames(source);
    }
    image.bounds();
    return { image, width: s.w, height: s.h, opaque, ppi, thumb, frames };
  },
  /** A PSD placed into another document comes in as one flat picture. */
  async flattenPsd({ buf, fit }): Promise<OpenedImage> {
    const { doc } = docFromPsd(buf), px = new ImageData(compositeDoc(doc), doc.width, doc.height), s = fitInto(doc.width, doc.height, fit);
    const image = s.w === doc.width && s.h === doc.height ? TileImage.from(4, { x: 0, y: 0, ...s }, px.data) : await readBitmap(await resizeBitmap(px, s.w, s.h));
    return { image, width: s.w, height: s.h, opaque: false, ppi: null, thumb: null, frames: 1 };
  },
  async savePsd({ doc, psb, name }) {
    say(`Saving ${name}: flattening`);
    const px = new ImageData(compositeDoc(doc), doc.width, doc.height);
    say(`Saving ${name}: writing layers`);
    const small = await thumbnail(px, doc.width, doc.height, 160), thumb = (await thumbnail(px, doc.width, doc.height, 320)).blob;
    const data = new Uint8Array(await small.blob.arrayBuffer());
    return { bytes: psdFromDoc(doc, { psb, composite: px.data, thumbnail: { width: small.width, height: small.height, data } }), thumb };
  },
  async flatten({ doc }) { flat = new ImageData(compositeDoc(doc), doc.width, doc.height); },
  async merged({ doc, rect }) { const image = TileImage.from(4, rect, compositeDoc(doc, rect)); image.bounds(); return { image }; },
  async encode(o) { return encode(flat!, o); },
  async release() { flat = null; },
  async fillParts({ doc, plan, selection }) {
    const { rect: r, width, height } = plan, { picture, mask } = working(doc, plan, selection);
    return { picture: await base64(picture, width, height), mask: await base64(greyToRgba(mask), width, height), paste: await base64(greyToRgba(selection), r.w, r.h) };
  },
  async fillReference({ pixels, width, height }) { return base64(onWhite(pixels), width, height); },
  async fillLayer({ picture, result, paste, rect }) {
    const [a, b, sent] = await Promise.all([result, paste, picture].map(f => createImageBitmap(f, { premultiplyAlpha: 'none' })));
    if (b.width !== rect.w || b.height !== rect.h || sent.width !== a.width || sent.height !== a.height) throw new Error('The pictures of this fill do not fit together.');
    const mask = TileImage.from(1, rect, rgbaToGrey((await readBitmap(b)).read({ x: 0, y: 0, w: rect.w, h: rect.h })));
    const image = layerImage(await readBitmap(sent), await readBitmap(a), mask, { rect, width: a.width, height: a.height });
    a.close(); b.close(); sent.close();
    image.bounds(); mask.bounds();
    return { image, mask };
  },
};

async function encode(px: ImageData, o: EncodeOptions): Promise<Encoded> {
  const width = Math.max(1, Math.round(o.width)), height = Math.max(1, Math.round(o.height));
  let data = px.data;
  if (width !== px.width || height !== px.height) data = (await readBitmap(await resizeBitmap(px, width, height))).read({ x: 0, y: 0, w: width, h: height });
  if (o.matte) {
    data = new Uint8ClampedArray(data);
    const m = [o.matte.r, o.matte.g, o.matte.b];
    for (let i = 0; i < data.length; i += 4) { const a = data[i + 3] / 255; if (a < 1) { for (let c = 0; c < 3; c++) data[i + c] = data[i + c] * a + m[c] * (1 - a); data[i + 3] = 255; } }
  }
  if (o.format === 'png') return { blob: await encodePng(data, width, height, o.ppi), width, height };
  const c = new OffscreenCanvas(width, height);
  c.getContext('2d')!.putImageData(new ImageData(data, width, height), 0, 0);
  const blob = await c.convertToBlob({ type: TYPES[o.format], quality: o.quality / 100 });
  return { blob: o.format === 'jpg' && o.ppi ? await keepJpegMetadata(blob, null, o.ppi) : blob, width, height };
}

async function base64(rgba: Uint8ClampedArray, w: number, h: number): Promise<string> {
  const png = await encodePng(rgba, w, h), r = new FileReader();
  await new Promise((ok, no) => { r.onload = ok; r.onerror = no; r.readAsDataURL(png); });
  return (r.result as string).split(',', 2)[1];
}

/** More than one frame means an animation, of which only the first picture is opened. */
async function countFrames(b: Blob): Promise<number> {
  const D = (self as unknown as { ImageDecoder?: new (i: { data: ArrayBuffer; type: string }) => { tracks: { ready: Promise<void>; selectedTrack?: { frameCount: number } }; close(): void } }).ImageDecoder;
  if (!D || !/gif|webp|png|avif/.test(b.type)) return 1;
  try { const d = new D({ data: await b.arrayBuffer(), type: b.type }); await d.tracks.ready; const n = d.tracks.selectedTrack?.frameCount ?? 1; d.close(); return n; } catch { return 1; }
}

/** Hand pixel buffers over instead of copying them. */
function buffersOf(v: unknown): ArrayBuffer[] {
  const out = new Set<ArrayBuffer>();
  const add = (i: TileImage) => { for (const t of i.tiles.values()) out.add(t.buffer); };
  const images = (ls: readonly Layer[]) => walk(ls, l => { if (hasPixels(l)) add(l.image); if (l.mask) add(l.mask.image); if (l.vectorMask) add(l.vectorMask.image); });
  const r = v as { doc?: Doc; image?: TileImage; mask?: TileImage | string; bytes?: ArrayBuffer } | undefined;
  if (r?.doc) images(r.doc.layers);
  if (r?.image) add(r.image);
  if (r?.mask instanceof TileImage) add(r.mask);
  if (r?.bytes) out.add(r.bytes);
  return [...out];
}

let queue: Promise<void> = Promise.resolve();
self.onmessage = (e: MessageEvent<{ id: number; job: keyof Jobs; args: never }>) => {
  const { id, job, args } = e.data;
  queue = queue.then(async () => {
    say = progress => self.postMessage({ id, progress });
    try {
      const { doc } = args as { doc?: Doc };
      if (doc) revive(doc);
      const result = await jobs[job](args);
      self.postMessage({ id, result }, { transfer: buffersOf(result) });
    } catch (err) { console.error(err); self.postMessage({ id, error: (err as Error).message || String(err) }); }
  });
};
