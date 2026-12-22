import { initializeCanvas, readPsd } from 'ag-psd';
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compositeDoc, compositeLayers } from '../src/core/composite';
import { groupLayer, newDoc, rasterLayer, type Doc, type Layer } from '../src/core/model';
import { TileImage } from '../src/core/tiles';

const SAMPLE = new URL('../samples/sample.psd', import.meta.url);
const px = { x: 0, y: 0, w: 1, h: 1 };
const dot = (name: string, rgba: [number, number, number, number], props: Partial<Layer> = {}) =>
  ({ ...rasterLayer(name, TileImage.solid(px, rgba)), ...props }) as Layer;
const result = (...layers: Layer[]) => [...compositeLayers(layers, px)];

describe('rule: the CPU compositor matches the composite stored in the PSD', () => {
  it.skipIf(!existsSync(SAMPLE))('sample.psd: at most 2/255 off where opaque', { timeout: 60000 }, () => {
    initializeCanvas(() => { throw new Error('no canvas in Node'); }, (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }) as unknown as ImageData);
    const psd = readPsd(readFileSync(SAMPLE), { useImageData: true, skipThumbnail: true });
    const layers = psd.children!.map(l => {
      const im = l.imageData, w = im?.width ?? 0, h = im?.height ?? 0;
      return { ...rasterLayer(l.name ?? '', TileImage.from(4, { x: l.left!, y: l.top!, w, h }, im?.data ?? [])), visible: !l.hidden, opacity: l.opacity ?? 1, fill: l.fillOpacity ?? 1, blend: l.blendMode ?? 'normal', clip: !!l.clipping } as Layer;
    });
    const doc: Doc = { ...newDoc(psd.width, psd.height, null), layers };
    const t0 = performance.now(), got = compositeDoc(doc), ms = performance.now() - t0;
    const want = psd.imageData!.data;
    let max = 0, sum = 0, n = 0;
    for (let i = 0; i < got.length; i += 4) {
      if (got[i + 3] < 255) continue;
      for (let c = 0; c < 3; c++) { const d = Math.abs(got[i + c] - want[i + c]); if (d > max) max = d; sum += d; n++; }
    }
    console.log(`sample.psd: max error ${max}, mean ${(sum / n).toFixed(5)}, ${layers.length} layers, ${n / 3} opaque pixels, ${ms.toFixed(0)} ms`);
    expect(n / 3).toBeGreaterThan(got.length / 8);
    expect(max).toBeLessThanOrEqual(2);
  });
});

describe('rule: groups and clipping nest the way PSD files expect (values worked out by hand)', () => {
  // Grey 100 backdrop throughout.
  const back = dot('back', [100, 100, 100, 255]);

  it('a clipped layer blends onto its base, then the pair blends with the base mode and opacity', () => {
    // Clipped white at 50% over base 200 -> 227.5. Multiplied with 100 -> 89.2. Half opacity: (100 + 89.2) / 2 = 94.6.
    const base = dot('base', [200, 200, 200, 255], { blend: 'multiply', opacity: 0.5 });
    const clipped = dot('clipped', [255, 255, 255, 255], { clip: true, opacity: 0.5 });
    expect(result(back, base, clipped)).toEqual([95, 95, 95, 255]);
    // Nothing shows outside the base, and hiding the base hides what is clipped to it.
    expect(result(back, dot('base', [0, 0, 0, 0]), clipped)).toEqual([100, 100, 100, 255]);
    expect(result(back, { ...base, visible: false }, clipped)).toEqual([100, 100, 100, 255]);
  });

  it('a pass-through group lets children blend with what is below, then fades between before and after', () => {
    // 100 x 128/255 = 50.2, then half way back to 100 -> 75.1.
    const g = { ...groupLayer('g', [dot('m', [128, 128, 128, 255], { blend: 'multiply' })]), opacity: 0.5 };
    expect(result(back, g)).toEqual([75, 75, 75, 255]);
  });

  it('an isolated group composites on its own first', () => {
    // Inside the group multiply has nothing below it, so 128 stays 128. At 50% over 100 -> 114.
    const g = { ...groupLayer('g', [dot('m', [128, 128, 128, 255], { blend: 'multiply' })]), blend: 'normal' as const, opacity: 0.5 };
    expect(result(back, g)).toEqual([114, 114, 114, 255]);
  });
});
