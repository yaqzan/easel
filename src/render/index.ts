import { signal } from '@preact/signals';
import { compositeDoc } from '../core/composite';
import type { Mat3 } from '../core/geom';
import type { Doc } from '../core/model';
import type { Renderer } from './types';

/** Free-transform preview matrices by layer id; set by the transform tool, read by the stage. */
export const transformPreview = signal<ReadonlyMap<number, Mat3> | null>(null);

/** STUB: CPU composite + drawImage. The WebGL2 renderer replaces this. */
export function createRenderer(canvas: HTMLCanvasElement): Renderer {
  const g = canvas.getContext('2d')!, buf = document.createElement('canvas');
  let last: Doc['layers'] | null = null;
  return {
    render(doc, v) {
      if (doc.layers !== last) {
        buf.width = doc.width; buf.height = doc.height;
        buf.getContext('2d')!.putImageData(new ImageData(compositeDoc(doc), doc.width, doc.height), 0, 0);
        last = doc.layers;
      }
      g.resetTransform(); g.clearRect(0, 0, canvas.width, canvas.height);
      g.translate(canvas.width / 2, canvas.height / 2); g.rotate(v.rot); g.scale(v.zoom, v.zoom); g.translate(-v.cx, -v.cy);
      g.fillStyle = '#fff'; g.fillRect(0, 0, doc.width, doc.height);
      g.imageSmoothingEnabled = v.zoom < 2; g.drawImage(buf, 0, 0);
    },
    dispose() {},
  };
}
