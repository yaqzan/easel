import { signal } from '@preact/signals';
import type { Mat3 } from '../core/geom';
import type { Renderer } from './types';
import { Software } from './software';
import { Engine } from './webgl';

/** Free-transform preview matrices by layer id; set by the transform tool, read by the stage. */
export const transformPreview = signal<ReadonlyMap<number, Mat3> | null>(null);

/** Asked on a spare canvas: once a canvas has a WebGL context it can't fall back to 2D. */
function usable(): boolean {
  const g = document.createElement('canvas').getContext('webgl2');
  const ok = !!g && !!(g.getExtension('EXT_color_buffer_float') || g.getExtension('EXT_color_buffer_half_float'));
  g?.getExtension('WEBGL_lose_context')?.loseContext();
  return ok;
}

/** `software` / `maxSize` force the Canvas2D path (everywhere / above a size), for tests. */
export function createRenderer(canvas: HTMLCanvasElement, opts: { software?: boolean; maxSize?: number } = {}): Renderer {
  const gl = opts.software || !usable() ? null : canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' });
  let engine: Engine | null = null, soft: Software | null = null, last: Parameters<Renderer['render']> | null = null, usedGPU = false;
  const start = () => gl && new Engine(gl);
  engine = start();
  const plain = gl ? document.createElement('canvas') : canvas;

  const render: Renderer['render'] = (doc, view, extras) => {
    last = [doc, view, extras];
    if (gl?.isContextLost()) return;
    usedGPU = !!engine && Math.max(doc.width, doc.height) <= Math.min(engine.maxSize, opts.maxSize ?? Infinity);
    if (usedGPU) { soft = null; engine!.render(doc, view, extras); return; }
    if (plain !== canvas) { plain.width = canvas.width; plain.height = canvas.height; }
    (soft ??= new Software()).draw(plain.getContext('2d')!, doc, view, extras);
    if (plain !== canvas) engine?.show(plain);
  };
  const lost = (e: Event) => { e.preventDefault(); engine?.dispose(); engine = null; };
  const restored = () => { engine = start(); if (last) render(...last); };
  canvas.addEventListener('webglcontextlost', lost);
  canvas.addEventListener('webglcontextrestored', restored);
  return {
    render,
    readComposite: () => (usedGPU ? engine!.read() : null),
    get stats() { return usedGPU && engine ? engine.stats : null; },
    dispose() {
      canvas.removeEventListener('webglcontextlost', lost);
      canvas.removeEventListener('webglcontextrestored', restored);
      engine?.dispose();
    },
  };
}
