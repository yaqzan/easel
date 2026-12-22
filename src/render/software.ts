import type { View } from '../app/session';
import { dpr } from '../app/view';
import { compositeDoc } from '../core/composite';
import { intersect, isEmpty, type Mat3, type Rect } from '../core/geom';
import { docRect, hasPixels, type Doc, type Layer } from '../core/model';
import { transformImage } from '../core/resample';
import type { TileImage } from '../core/tiles';
import { changedArea, changedTiles, type Tree } from './dirty';
import type { RenderExtras } from './types';

/** Canvas2D path: no WebGL2, or a document wider than the GPU's textures. Same pictures, slower. */
export class Software {
  private readonly buf = document.createElement('canvas');
  private readonly red = document.createElement('canvas');
  private tree: Tree | null = null;
  private maskImage: TileImage | null = null;
  private solo = false;

  draw(g: CanvasRenderingContext2D, d: Doc, v: View, x: RenderExtras): void {
    this.sync(d, x);
    const { width: w, height: h } = g.canvas, c = Math.cos(v.rot), s = Math.sin(v.rot), square = Math.abs(Math.sin(2 * v.rot)) < 1e-9;
    let ox = w / 2 + v.zoom * (-v.cx * c + v.cy * s), oy = h / 2 + v.zoom * (-v.cx * s - v.cy * c);
    if (square) { ox = Math.round(ox); oy = Math.round(oy); }
    g.resetTransform(); g.clearRect(0, 0, w, h);
    g.save();
    const place = () => g.setTransform(v.zoom * c, v.zoom * s, -v.zoom * s, v.zoom * c, ox, oy);
    place(); g.beginPath(); g.rect(0, 0, d.width, d.height); g.clip();
    g.resetTransform(); g.fillStyle = this.checks(g); g.fillRect(0, 0, w, h);
    place();
    g.imageSmoothingEnabled = v.zoom < 2; g.imageSmoothingQuality = 'high';
    if (!this.solo) g.drawImage(this.buf, 0, 0);
    if (this.maskImage) g.drawImage(this.red, 0, 0);
    if (v.zoom >= 8) {
      const r = Math.hypot(w, h) / 2 / v.zoom + 1, x0 = Math.max(0, Math.floor(v.cx - r)), x1 = Math.min(d.width, v.cx + r), y0 = Math.max(0, Math.floor(v.cy - r)), y1 = Math.min(d.height, v.cy + r), t = 1 / v.zoom;
      g.fillStyle = 'rgba(128,128,128,.35)';
      for (let i = x0; i < x1; i++) g.fillRect(i, y0, t, y1 - y0);
      for (let i = y0; i < y1; i++) g.fillRect(x0, i, x1 - x0, t);
    }
    g.restore();
  }
  private tile: CanvasPattern | null = null;
  private checks(g: CanvasRenderingContext2D): CanvasPattern {
    if (this.tile) return this.tile;
    const n = Math.round(8 * dpr()), c = document.createElement('canvas'), q = c.getContext('2d')!;
    c.width = c.height = 2 * n;
    q.fillStyle = '#fff'; q.fillRect(0, 0, 2 * n, 2 * n);
    q.fillStyle = '#ccc'; q.fillRect(n, 0, n, n); q.fillRect(0, n, n, n);
    return (this.tile = g.createPattern(c, 'repeat')!);
  }

  private sync(d: Doc, x: RenderExtras): void {
    const all = docRect(d), fresh = this.buf.width !== d.width || this.buf.height !== d.height;
    if (fresh) { this.buf.width = d.width; this.buf.height = d.height; this.tree = this.maskImage = null; }
    const next: Tree = { layers: d.layers, transforms: x.transforms, canvas: all }, old = this.tree;
    const r = !old ? all : changedArea(old, next), dirty = r && intersect(r, all);
    this.tree = next;
    const shown = x.transforms ? { ...d, layers: baked(d.layers, x.transforms, null) } : d;
    if (dirty) strips(dirty, q => this.buf.getContext('2d')!.putImageData(new ImageData(compositeDoc(shown, q), q.w, q.h), q.x, q.y));
    const mask = x.soloMask ?? x.quickMask ?? null, solo = !!x.soloMask;
    if (mask && (mask !== this.maskImage || solo !== this.solo)) {
      const whole = !this.maskImage || solo !== this.solo;
      if (this.red.width !== d.width || this.red.height !== d.height) { this.red.width = d.width; this.red.height = d.height; }
      const area = whole ? all : changedTiles(this.maskImage!, mask), m = area && intersect(area, all);
      if (m) strips(m, q => {
        const a = mask.read(q), px = new ImageData(q.w, q.h), o = px.data;
        for (let i = 0, j = 0; i < a.length; i++, j += 4) { if (solo) { o[j] = o[j + 1] = o[j + 2] = a[i]; o[j + 3] = 255; } else { o[j] = 255; o[j + 3] = (255 - a[i]) / 2; } }
        this.red.getContext('2d')!.putImageData(px, q.x, q.y);
      });
    }
    this.maskImage = mask; this.solo = solo;
  }
}

/** Work through r in strips so a huge canvas never needs one huge buffer. */
function strips(r: Rect, fn: (q: Rect) => void): void {
  if (!isEmpty(r)) for (let y = r.y; y < r.y + r.h; y += 512) fn({ x: r.x, y, w: r.w, h: Math.min(512, r.y + r.h - y) });
}
/** The layers with preview transforms applied to their pixels and linked masks. */
function baked(layers: readonly Layer[], t: ReadonlyMap<number, Mat3>, inherited: Mat3 | null): Layer[] {
  return layers.map(l => {
    const m = t.get(l.id) ?? inherited, kids = l.kind === 'group' ? { children: baked(l.children, t, m) } : null;
    if (!m) return kids ? { ...l, ...kids } as Layer : l;
    return {
      ...l, ...kids, ...(hasPixels(l) && { image: transformImage(l.image, m, 'bilinear') }),
      mask: l.mask && l.mask.linked ? { ...l.mask, image: transformImage(l.mask.image, m, 'bilinear') } : l.mask,
      vectorMask: l.vectorMask && { ...l.vectorMask, image: transformImage(l.vectorMask.image, m, 'bilinear') },
    } as Layer;
  });
}
