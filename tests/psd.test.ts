import { existsSync, readFileSync } from 'node:fs';
import { getLayerImageData, readPsd, type Layer as PsdLayer } from 'ag-psd';
import { expect, test } from 'vitest';
import { adjustLayer, type Doc, groupLayer, layerBase, newDoc, type RasterLayer, rasterLayer, setImage, type TextLayer, walk } from '../src/core/model';
import { docFromPsd, psdFromDoc } from '../src/core/psd';
import { lossesIn } from '../src/core/psd/losses';
import { TileImage } from '../src/core/tiles';

/**
 * Rule: opening and saving a PSD loses nothing. People overwrite their only copy with Ctrl+S, so a layer
 * that comes back shifted, recoloured or missing is gone for good.
 */
const SAMPLE = 'samples/sample.psd';
const buffer = (p: string) => { const b = readFileSync(p); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; };
const read = (b: ArrayBuffer) => readPsd(b, { useRawData: true, useRawThumbnail: true, totalMemoryLimit: undefined });
const describe = (ls: PsdLayer[]): unknown[] => ls.map(l => [l.name, l.left, l.top, l.right, l.bottom, l.opacity, l.fillOpacity, l.blendMode, l.clipping, l.hidden, l.transparencyProtected, l.id, l.effects, l.blendingRanges, l.children ? describe(l.children) : null]);
const flat = (ls: PsdLayer[]): PsdLayer[] => ls.flatMap(l => [l, ...flat(l.children ?? [])]);
/** Index of the first visible pixel that differs, or -1. Colour under zero alpha doesn't count. */
function firstDiff(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length) return 0;
  for (let i = 0; i < a.length; i += 4) if (a[i + 3] !== b[i + 3] || (a[i + 3] && (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]))) return i / 4;
  return -1;
}

test.skipIf(!existsSync(SAMPLE))('a real 45-layer file comes back identical, and so does it after an edit', { timeout: 60000 }, () => {
  const file = buffer(SAMPLE), before = read(file), { doc } = docFromPsd(file);
  const composite = new Uint8ClampedArray(doc.width * doc.height * 4).fill(255);
  const after = read(psdFromDoc(doc, { composite }));
  expect(describe(after.children!)).toEqual(describe(before.children!));
  flat(before.children!).forEach((l, i) => expect(firstDiff(getLayerImageData(l)!.data, getLayerImageData(flat(after.children!)[i])!.data), l.name).toBe(-1));
  expect(after.imageResources!.iccProfile).toEqual(before.imageResources!.iccProfile);

  // Forget the file's own bytes, so every layer is really encoded from our pixels.
  walk(doc.layers, l => { delete l.psd!.raw.rawData; });
  const again = docFromPsd(psdFromDoc(doc, { composite })).doc;
  doc.layers.forEach((l, i) => {
    const m = again.layers[i];
    if (l.kind !== 'raster' || m.kind !== 'raster') throw new Error('kind changed');
    expect(m.image.bounds(), l.name).toEqual(l.image.bounds());
    const b = l.image.bounds()!;
    expect(firstDiff(l.image.read(b), m.image.read(b)), l.name).toBe(-1);
  });
});

function noisy(w: number, h: number, x: number, y: number): TileImage {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < d.length; i++) d[i] = (i * 2654435761) >>> 24;
  for (let i = 3; i < d.length; i += 4) d[i] = d[i] || 1;
  return TileImage.from(4, { x, y, w, h }, d);
}
function synthetic(): Doc {
  const d = newDoc(400, 300, { r: 10, g: 200, b: 30 }, 144);
  const a = { ...rasterLayer('Off canvas \u00e9\u4e2d', noisy(120, 90, -40, -25)), opacity: 128 / 255, fill: 51 / 255, blend: 'multiply' as const, label: 'violet' as const, lockPixels: true };
  const hidden = { ...rasterLayer('Clipped', noisy(300, 20, 200, 150)), clip: true, visible: false };
  const cut = { ...rasterLayer('Mask hides', noisy(100, 100, 50, 50)), mask: { image: TileImage.solidMask({ x: 60, y: 60, w: 30, h: 40 }, 200, 0), enabled: true, linked: true } };
  const show = { ...rasterLayer('Mask reveals', noisy(100, 100, 150, 50)), mask: { image: TileImage.solidMask({ x: 160, y: 60, w: 30, h: 40 }, 7, 255), enabled: false, linked: false } };
  const styled = { ...rasterLayer('Styled', noisy(50, 50, 10, 200)), effects: { dropShadow: [{ enabled: true, present: true, showInDialog: true, size: { units: 'Pixels' as const, value: 9 }, distance: { units: 'Pixels' as const, value: 4 }, angle: 30, opacity: 0.6, color: { r: 200, g: 0, b: 0 }, blendMode: 'multiply' as const }] } };
  const levels = { ...adjustLayer('Levels 1', { type: 'levels', channels: [0, 1, 2, 3].map(i => ({ shadowInput: 10 + i, highlightInput: 240, shadowOutput: 0, highlightOutput: 255, midtoneInput: 1.2 })) }), clip: true };
  const text: TextLayer = { ...layerBase('Hello'), kind: 'text', image: noisy(80, 20, 20, 30), text: { text: 'Hello\nworld', transform: [1, 0, 0, 1, 20, 50], style: { font: { name: 'ArialMT' }, fontSize: 24, fillColor: { r: 255, g: 0, b: 0 } }, paragraphStyle: { justification: 'center' } } };
  const inner = { ...groupLayer('Inner', [styled, levels]), blend: 'screen' as const, opacity: 0.4, open: false, mask: { image: TileImage.empty(1, 0), enabled: true, linked: true } };
  return { ...d, layers: [...d.layers, a, hidden, groupLayer('Outer', [cut, show, inner]), text], active: [styled.id, text.id], guides: { x: [12.5, 100], y: [40] } };
}
/** Everything about a document except ids and pass-through data. Pixels become a readable buffer. */
function facts(d: Doc) {
  const names: string[] = [];
  walk(d.layers, l => { if (d.active.includes(l.id)) names.push(l.name); });
  const layer = (l: Doc['layers'][number]): unknown => {
    const { id: _, psd: _p, ...r } = l, im = 'image' in l ? l.image : null, b = im?.bounds() ?? null, m = l.mask, mb = m?.image.bounds() ?? null;
    return {
      ...r, opacity: Math.round(l.opacity * 255), fill: Math.round(l.fill * 255), image: b && [b, im!.read(b)], mask: m && [m.enabled, m.linked, m.image.fill, mb, mb && m.image.read(mb)],
      ...(l.kind === 'text' ? { text: [l.text.text, l.text.transform, l.text.style?.font?.name, l.text.style?.fontSize, l.text.paragraphStyle?.justification] } : {}),
      ...(l.kind === 'group' ? { children: l.children.map(layer) } : {}),
      effects: l.effects?.dropShadow?.map(s => [s.size?.value, s.distance?.value, s.angle, s.opacity, s.color, s.blendMode, s.enabled]),
    };
  };
  return { size: [d.width, d.height, d.ppi], guides: d.guides, names, layers: d.layers.map(layer) };
}

test('groups, masks, clipping, adjustments, effects and text survive saving twice', () => {
  const d = synthetic(), once = docFromPsd(psdFromDoc(d));
  expect(facts(once.doc)).toEqual(facts(d));
  expect([once.warnings, once.lost]).toEqual([[], []]);
  expect(facts(docFromPsd(psdFromDoc(once.doc)).doc)).toEqual(facts(d));
});

test('changed layer settings are saved, not the ones the file came with', () => {
  const doc = docFromPsd(psdFromDoc(synthetic())).doc;
  const change = (ls: Doc['layers']): Doc['layers'] => ls.map(l => ({ ...l, name: l.name + '!', opacity: 0.2, visible: !l.visible, blend: 'darken' as const, effects: null, lockPixels: true, mask: l.mask && { ...l.mask, enabled: !l.mask.enabled, linked: !l.mask.linked }, ...(l.kind === 'group' ? { children: change(l.children) } : {}) }) as typeof l);
  const edited = { ...doc, layers: change(doc.layers) };
  expect(facts(docFromPsd(psdFromDoc(edited)).doc)).toEqual(facts(edited));
});

test('a stale text or outline never overrides pixels that moved or changed', () => {
  const doc = docFromPsd(psdFromDoc(synthetic())).doc, text = doc.layers.find(l => l.kind === 'text') as TextLayer;
  const moved = docFromPsd(psdFromDoc(setImage(doc, text.id, text.image.translate(7, -3)))).doc.layers.at(-1) as TextLayer;
  expect(moved.text.transform).toEqual([1, 0, 0, 1, 27, 47]);
  expect(moved.image.bounds()).toEqual({ x: 27, y: 27, w: 80, h: 20 });
  const painted = { ...doc, layers: doc.layers.map(l => (l === text ? { ...text, kind: 'raster' as const, image: text.image.write({ x: 25, y: 35, w: 1, h: 1 }, [1, 2, 3, 255]) } : l)) };
  const back = docFromPsd(psdFromDoc(painted)).doc.layers.at(-1)!;
  expect(back.kind).toBe('raster');
  expect('image' in back && [0, 1, 2, 3].map(c => back.image.at(25, 35, c))).toEqual([1, 2, 3, 255]);
});

test('whatever a save would drop is reported before it is dropped', () => {
  const uid = '20953ddb-9391-11ec-b4f1-c15674f50bc4', box = [10, 10, 60, 10, 60, 50, 10, 50];
  const raw: PsdLayer = { name: 'Smart', placedLayer: { id: uid, placed: uid, type: 'raster', transform: box, width: 50, height: 40, resolution: { units: 'Density', value: 72 } } };
  const image = noisy(50, 40, 10, 10), smart = { ...rasterLayer('Smart', image), psd: { raw, image, smartObject: true } };
  const { doc } = docFromPsd(psdFromDoc({ ...synthetic(), layers: [smart] })), id = doc.layers[0].id, px = (doc.layers[0] as RasterLayer).image;
  const kept = (d: Doc) => !!read(psdFromDoc(d)).children![0].placedLayer;
  const moved = setImage(doc, id, px.translate(3, 4)), painted = setImage(doc, id, px.write({ x: 20, y: 20, w: 1, h: 1 }, [1, 2, 3, 255]));
  expect([kept(doc), lossesIn(doc).size]).toEqual([true, 0]);
  expect([kept(moved), lossesIn(moved).size]).toEqual([true, 0]);
  expect([kept(painted), [...lossesIn(painted).values()]]).toEqual([false, ['the smart object in "Smart" (it becomes a plain layer)']]);
});

test("effects follow the file's shared light, and the file's own numbers are written back", () => {
  const size = { units: 'Pixels' as const, value: 9 }, shadow = (angle: number, useGlobalLight: boolean) => ({ enabled: true, present: true, showInDialog: true, size, distance: size, angle, useGlobalLight, opacity: 0.6, color: { r: 0, g: 0, b: 0 }, blendMode: 'multiply' as const });
  const l = { ...rasterLayer('Lit', noisy(20, 20, 5, 5)), effects: { dropShadow: [shadow(30, true), shadow(45, false)] } };
  const { doc } = docFromPsd(psdFromDoc({ ...synthetic(), layers: [l], psd: { imageResources: { globalAngle: 90, globalAltitude: 30 } } }));
  expect(doc.layers[0].effects!.dropShadow!.map(s => s.angle)).toEqual([90, 45]);
  expect(read(psdFromDoc(doc)).children![0].effects!.dropShadow!.map(s => s.angle)).toEqual([30, 45]);
});
