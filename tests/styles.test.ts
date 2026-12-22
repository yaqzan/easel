import type { LayerEffectsInfo } from 'ag-psd';
import { expect, test } from 'vitest';
import { readyPasses, renderStyle, withPasses } from '../src/core/effects';
import { compositeLayers } from '../src/core/composite';
import { groupLayer, rasterLayer, type Layer, type RasterLayer } from '../src/core/model';
import { TileImage } from '../src/core/tiles';

// Styles are carried along from edit to edit and patched where something changed; nobody would notice a patch
// that is slightly off until it is in the exported file.
test('rule: a layer style brought up to date after edits equals one rendered from scratch', () => {
  let s = 5;
  const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; }, int = (n: number) => Math.floor(rnd() * n), pick = <T>(a: readonly T[]) => a[int(a.length)];
  const canvas = { x: 0, y: 0, w: 900, h: 700 }, px = (value: number) => ({ units: 'Pixels' as const, value }), c = { r: 200, g: 30, b: 60 };
  const dot = (im: TileImage, x: number, y: number, r: number) => im.edit({ x: x - r, y: y - r, w: 2 * r, h: 2 * r }, (t, tr, p) => {
    const ch = im.ch;
    for (let py = p.y; py < p.y + p.h; py++) for (let qx = p.x; qx < p.x + p.w; qx++) { const a = Math.min(1, Math.max(0, r - Math.hypot(qx - x, py - y))) * 255, i = ((py - tr.y) * 256 + qx - tr.x) * ch + ch - 1; if (a > t[i]) t[i] = a; }
  });
  const image = () => { let im = TileImage.empty(4).translate(int(256), int(256)); for (let i = 0; i < 3; i++) im = dot(im, 200 + int(400), 150 + int(300), 20 + int(120)); return im; };
  const styles: (() => LayerEffectsInfo)[] = [
    () => ({ dropShadow: [{ enabled: true, angle: int(360), distance: px(int(40)), size: px(int(60)), choke: px(int(50)), color: c }] }), () => ({ stroke: [{ enabled: true, size: px(1 + int(45)), position: pick(['outside', 'inside', 'center'] as const), color: c, fillType: 'color' }] }),
    () => ({ outerGlow: { enabled: true, size: px(int(50)), color: c }, innerShadow: [{ enabled: true, angle: 40, distance: px(9), size: px(14), color: c }] }), () => ({ bevel: { enabled: true, style: pick(['inner bevel', 'emboss'] as const), size: px(1 + int(20)), strength: 2, angle: 100, altitude: 30, soften: px(int(6)) }, solidFill: [{ enabled: true, color: c }] }),
    () => ({ innerGlow: { enabled: true, size: px(int(40)), color: c, technique: 'precise' }, satin: { enabled: true, size: px(12), distance: px(int(20)), angle: 20, color: c } }),
  ];
  const paint = (l: RasterLayer): RasterLayer => ({ ...l, image: dot(l.image, 150 + int(500), 100 + int(400), 5 + int(40)) }), move = (l: RasterLayer): RasterLayer => ({ ...l, image: l.image.translate(int(60) - 30, int(60) - 30) });
  const fresh = (l: Layer): Layer => ({ ...l, ...(l.kind === 'group' ? { children: l.children.map(fresh) } : { image: (l as RasterLayer).image.translate(1, 0).translate(-1, 0) }) }) as Layer;
  for (let run = 0; run < 10; run++) {
    let l: Layer = run % 2 ? { ...groupLayer('g', [{ ...rasterLayer('a', image()), effects: run % 4 === 3 ? styles[1]() : null }, rasterLayer('b', image()), rasterLayer('c', image())]), effects: pick(styles)() } : { ...rasterLayer('l', image()), effects: styles[(run / 2) % styles.length]() };
    renderStyle(l, canvas, null);
    for (let step = 0; step < 5; step++) {
      const was = l, how = pick(['paint', 'paint', 'move', 'style', 'fill', 'mask', 'both'] as const), edit = (x: RasterLayer) => (how === 'move' ? move(x) : how === 'both' ? paint(move(x)) : paint(x)), one = int(3);
      if (how === 'style') l = { ...l, effects: pick(styles)() };
      else if (how === 'fill') l = { ...l, fill: rnd() };
      else if (how === 'mask') l = { ...l, mask: { image: dot(l.mask?.image ?? TileImage.empty(1, 0), 400, 300, 100 + int(100)), enabled: true, linked: false } };
      else if (l.kind === 'group') l = { ...l, children: l.children.map((x, i) => (i === one || (how === 'move' && step % 2) ? edit(x as RasterLayer) : x)) };
      else l = edit(l as RasterLayer);
      renderStyle(l, canvas, was);
      const flat = (x: Layer) => compositeLayers([x], canvas, { canvas }), a = flat(withPasses(l, readyPasses(l, canvas, null)!)), b = flat(fresh(l));
      let worst = 0;
      for (let i = 0; i < a.length; i += 4) for (let c = 0; c < 4; c++) worst = Math.max(worst, Math.abs(a[i + c] * (c < 3 ? a[i + 3] / 255 : 1) - b[i + c] * (c < 3 ? b[i + 3] / 255 : 1)));
      expect(worst, `run ${run} (${l.kind}, ${Object.keys(l.effects!)}), step ${step}: ${how}`).toBeLessThanOrEqual(1.5);
    }
  }
}, 60000);
