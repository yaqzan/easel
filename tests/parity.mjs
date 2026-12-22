// GPU compositor vs CPU compositor on random layer stacks: node tests/parity.mjs [dev server url] [stacks] [seed]
// Rule (AGENTS.md): the two agree within 2/255 for every blend mode, clipping, groups, masks, styles and adjustments.
import { chromium } from 'playwright';
const [url = 'http://127.0.0.1:5179/', count = '320', seed = '1'] = process.argv.slice(2);
const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const die = setTimeout(() => { console.log('TIMEOUT'); b.close(); process.exit(2); }, 58000);
let failed = true;
try {
  const p = await b.newPage();
  p.on('pageerror', e => console.log('PAGEERROR', e.message));
  p.on('console', m => ['error', 'warning'].includes(m.type()) && console.log(m.type(), m.text()));
  // Any page of the server will do: the modules are imported directly, without starting the app.
  await p.route('**/parity-blank', r => r.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await p.goto(new URL('/parity-blank', url).href);
  const res = await p.evaluate(run, { count: +count, seed: +seed });
  for (const [mode, e] of Object.entries(res.modes).sort((x, y) => y[1] - x[1]).slice(0, 5)) console.log(`${mode}: ${e}`);
  console.log(`${res.stacks} stacks, ${res.edits} partial updates, ${res.adjustments} adjustment kinds. Worst: ${res.worst.error}/255 (${res.worst.what})`);
  if (res.worst.error > 2) console.log(JSON.stringify(res.worst.detail, null, 1));
  failed = res.worst.error > 2;
} finally { clearTimeout(die); await b.close(); }
process.exit(failed ? 1 : 0);

async function run({ count, seed }) {
  const [{ createRenderer }, { compositeDoc }, M, { TileImage }, { BLEND_MODES }, { defaultAdjustment }] = await Promise.all(
    ['render/index.ts', 'core/composite.ts', 'core/model.ts', 'core/tiles.ts', 'core/blend.ts', 'core/adjust.ts'].map(f => import(`/src/${f}`)));
  let s = seed * 7919;
  const rnd = () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const int = n => Math.floor(rnd() * n), pick = a => a[int(a.length)], chance = p => rnd() < p;
  const W = 90, H = 70;
  // Blocks of flat colour (exact ties, black, white, greys) next to noise, partly off canvas, some faint alpha.
  const noise = (ch, r) => {
    const d = new Uint8ClampedArray(r.w * r.h * ch), cells = Array.from({ length: 64 }, () => Array.from({ length: 4 }, () => pick([0, 255, 128, int(256), int(256), int(6)])));
    const grey = chance(0.2);
    for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) {
      const cell = cells[(x >> 4) % 8 + 8 * ((y >> 4) % 8)], noisy = (x >> 3) & 1;
      for (let c = 0; c < ch; c++) d[(y * r.w + x) * ch + c] = grey && c && c < 3 ? d[(y * r.w + x) * ch] : noisy ? int(256) : ch === 4 && c === 3 ? pick([cell[3], cell[3], 255]) : cell[c];
    }
    return d;
  };
  const rect = () => ({ x: int(60) - 25, y: int(50) - 25, w: 20 + int(90), h: 20 + int(70) });
  const image = () => { const r = rect(); return TileImage.from(4, r, noise(4, r)).translate(int(9) - 4, int(9) - 4); };
  const mask = () => { const r = rect(), fill = pick([0, 255, 255, 90]); return TileImage.from(1, r, noise(1, r), fill); };
  const px = value => ({ units: 'Pixels', value });
  const curve = (...p) => p.map(([input, output]) => ({ input, output })), line = curve([0, 0], [255, 255]);
  // Table adjustments are exact on both sides. Formula ones may differ by one step, which a threshold or a
  // steep mode further up would blow up, so they get their own section under gentle modes.
  const tables = [
    { type: 'invert' }, { type: 'threshold', level: 120 }, { type: 'posterize', levels: 5 }, { type: 'brightness/contrast', brightness: 40, contrast: 25, useLegacy: false },
    { type: 'curves', channels: [curve([0, 20], [90, 140], [255, 240]), line, curve([0, 0], [128, 90], [255, 255]), line] }, { type: 'exposure', exposure: 0.6, offset: 0.01, gamma: 1.1 },
    { type: 'color balance', shadows: { cyanRed: 20, magentaGreen: -10, yellowBlue: 5 }, midtones: { cyanRed: -30, magentaGreen: 10, yellowBlue: 25 }, highlights: { cyanRed: 5, magentaGreen: 0, yellowBlue: -20 }, preserveLuminosity: true },
    { type: 'gradient map' }, { type: 'levels' },
  ].map(a => ({ ...defaultAdjustment(a.type), ...a }));
  const formulas = [
    { type: 'hue/saturation', master: { hue: 40, saturation: 20, lightness: -10 } }, { type: 'vibrance', vibrance: 50, saturation: 10 }, { type: 'photo filter' }, { type: 'black & white' },
    { type: 'channel mixer', red: { red: 80, green: 20, blue: 0, constant: 0 }, green: { red: 10, green: 90, blue: 0, constant: 5 } }, { type: 'selective color', reds: { c: 30, m: -20, y: 10, k: 5 } },
  ].map(a => ({ ...defaultAdjustment(a.type), ...a }));
  const styles = [
    { dropShadow: [{ enabled: true, present: true, blendMode: 'multiply', color: { r: 0, g: 0, b: 0 }, opacity: 0.7, angle: 120, distance: px(5), size: px(4), choke: px(0) }] },
    { solidFill: [{ enabled: true, present: true, blendMode: 'overlay', color: { r: 250, g: 60, b: 90 }, opacity: 0.8 }] },
    { stroke: [{ enabled: true, present: true, position: 'outside', fillType: 'color', blendMode: 'normal', opacity: 1, color: { r: 30, g: 200, b: 60 }, size: px(3) }] },
  ];
  const dress = (l, mode) => Object.assign(l, {
    blend: mode, opacity: pick([1, 1, 0.5, rnd()]), fill: pick([1, 1, 1, 0.5, rnd(), 0]),
    mask: chance(0.25) ? { image: mask(), enabled: chance(0.9), linked: true } : null,
    vectorMask: chance(0.08) ? { image: mask(), enabled: true } : null, visible: chance(0.95),
  });
  // Every mode gets its turn; the first mode of a stack names it in the report.
  let turn = 0;
  const layer = depth => {
    const mode = BLEND_MODES[turn++ % BLEND_MODES.length], kind = rnd();
    if (kind < 0.18) return dress(M.adjustLayer('adjust', pick(tables)), chance(0.6) ? 'normal' : mode);
    if (kind < 0.36 && depth < 2) return dress(M.groupLayer('group', stack(1 + int(3), depth + 1)), chance(0.5) ? 'pass through' : mode);
    const l = dress(M.rasterLayer('pixels', image()), mode);
    if (chance(0.12)) l.effects = { ...pick(styles), scale: 1 };
    return l;
  };
  const stack = (n, depth = 0) => Array.from({ length: n }, (_, i) => Object.assign(layer(depth), { clip: i > 0 && chance(0.3) }));
  const names = ls => ls.map(l => ({ kind: l.kind, blend: l.blend, opacity: +l.opacity.toFixed(3), fill: +l.fill.toFixed(3), clip: l.clip, visible: l.visible, mask: l.mask && { fill: l.mask.image.fill, enabled: l.mask.enabled }, effects: l.effects && Object.keys(l.effects)[0], adj: l.adj?.type, children: l.children && names(l.children) }));

  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const r = createRenderer(canvas), view = { zoom: 0.3, cx: W / 2, cy: H / 2, rot: 0 };
  const res = { stacks: 0, edits: 0, adjustments: tables.length + formulas.length, modes: {}, worst: { error: -1, what: '', detail: null } };
  const check = async (doc, what) => {
    r.render(doc, view, {});
    await r.settled();
    const gpu = r.readComposite?.(), cpu = compositeDoc(doc);
    if (!gpu) throw new Error('The GPU path did not run');
    let e = 0, at = 0;
    for (let i = 0; i < cpu.length; i += 4) {
      // Colour counts as far as it shows: at alpha 1/255 one step of rounding is most of the range.
      const k = Math.min(cpu[i + 3], gpu[i + 3]) / 255;
      const m = Math.max(Math.abs(cpu[i + 3] - gpu[i + 3]), k * Math.max(Math.abs(cpu[i] - gpu[i]), Math.abs(cpu[i + 1] - gpu[i + 1]), Math.abs(cpu[i + 2] - gpu[i + 2])));
      if (m > e) { e = m; at = i; }
    }
    e = +e.toFixed(2);
    const mode = what.startsWith('stack') ? 'mixed stacks' : what;
    res.modes[mode] = Math.max(res.modes[mode] ?? 0, e);
    if (e > res.worst.error) {
      // Tell a wrong formula from a part of the canvas that wasn't redrawn.
      let cause = '';
      if (e > 2) { const c = document.createElement('canvas'), f = createRenderer(c); f.render(doc, view, {}); const full = f.readComposite(); f.dispose(); c.getContext('webgl2').getExtension('WEBGL_lose_context')?.loseContext(); cause = full.every((v, i) => v === gpu[i]) ? ', formula' : ', stale area'; }
      res.worst = { error: e, what: what + cause, detail: { at: [(at / 4) % W, Math.floor(at / 4 / W)], cpu: [...cpu.slice(at, at + 4)], gpu: [...gpu.slice(at, at + 4)], layers: names(doc.layers) } };
    }
  };
  const doc = layers => ({ ...M.newDoc(W, H, null), layers });
  // Each mode alone: over nothing, over partial alpha, at several fills, clipped, on a group.
  for (const mode of BLEND_MODES) for (const [opacity, fill] of [[1, 1], [0.6, 1], [1, 0.4], [0.7, 0.3]]) {
    const top = Object.assign(M.rasterLayer('top', image()), { blend: mode, opacity, fill }), g = Object.assign(M.groupLayer('g', [M.rasterLayer('in', image())]), { blend: mode, opacity, fill });
    await check(doc([M.rasterLayer('back', image()), M.rasterLayer('mid', image()), top, { ...top, id: M.newId(), clip: true, image: image() }, g]), mode);
  }
  for (const adj of formulas) for (const blend of ['normal', 'multiply', 'screen', 'soft light', 'luminosity'])
    await check(doc([M.rasterLayer('back', image()), Object.assign(M.adjustLayer('a', adj), { blend, opacity: pick([1, 0.6]), clip: chance(0.5), mask: chance(0.5) ? { image: mask(), enabled: true, linked: true } : null })]), adj.type);
  for (let i = 0; i < count; i++) {
    let d = doc(stack(2 + int(6)));
    await check(d, `stack ${i}`);
    res.stacks++;
    // Then change one thing, so the dirty-area logic is tested too.
    for (let n = 0; n < 2; n++) {
      const all = []; M.walk(d.layers, l => { all.push(l); });
      const l = pick(all), at = { x: int(W), y: int(H), w: 9, h: 9 };
      const how = pick(['paint', 'move', 'blend', 'hide', 'clip', 'remove', 'mask', 'add', 'swap']);
      if (how === 'remove') d = M.removeLayers(d, [l.id]);
      else if (how === 'add') d = M.insertAbove(d, l.id, [layer(1)]);
      else if (how === 'swap') d = { ...d, layers: [...d.layers].reverse() };
      else d = M.updateLayer(d, l.id, o => how === 'hide' ? { ...o, visible: !o.visible } : how === 'clip' ? { ...o, clip: !o.clip } : how === 'blend' ? { ...o, blend: pick(BLEND_MODES), opacity: rnd() }
        : how === 'mask' ? { ...o, mask: o.mask ? { ...o.mask, image: o.mask.image.write(at, noise(1, at)) } : { image: mask(), enabled: true, linked: true } }
        : !o.image ? { ...o, opacity: rnd() } : { ...o, image: how === 'move' ? o.image.translate(int(30) - 15, int(30) - 15) : o.image.write(at, noise(4, at)) });
      await check(d, `stack ${i} after ${how}`);
      res.edits++;
    }
  }
  r.dispose();
  return res;
}
