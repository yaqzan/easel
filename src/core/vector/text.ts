import type { LayerTextData, ParagraphStyle, TextStyle } from 'ag-psd';
import { psdColor } from '../color';
import { apply, boundsOfTransformed, inflate, intersect, isEmpty, outset, rect, union, type Mat3, type Point, type Rect } from '../geom';
import type { RGB } from '../model';
import { TileImage, type Pixels } from '../tiles';
import { cssFont, fontFace } from './fonts';
import { cover, tint, touch, type Ctx } from './raster';

/**
 * Text layout and rendering. Everything is laid out in the text's own space (before `transform`), where
 * point text has its first baseline on the origin and box text fills boxBounds [left, top, right, bottom].
 * Internally a line runs along u and lines stack along v: (u, v) = (x, y), or (y, -x) for vertical type.
 */
const DEFAULT: TextStyle = { font: { name: 'MyriadPro-Regular' }, fontSize: 12, autoLeading: true, autoKerning: true, horizontalScale: 1, verticalScale: 1, tracking: 0, baselineShift: 0, fillColor: { r: 0, g: 0, b: 0 } };

// ---- runs -------------------------------------------------------------------------------------

/** One style object per character (shared within a run). */
function spread<T extends object>(n: number, base: T, runs: readonly { length: number; style: T }[] | undefined): T[] {
  const out: T[] = [];
  let last = base;
  for (const r of runs ?? []) { last = { ...base, ...r.style }; for (let i = 0; i < r.length && out.length < n; i++) out.push(last); }
  while (out.length < n) out.push(last);
  return out;
}
const styles = (t: LayerTextData) => spread<TextStyle>(t.text.length, { ...DEFAULT, ...t.style }, t.styleRuns);
const paras = (t: LayerTextData) => spread<ParagraphStyle>(t.text.length, { ...t.paragraphStyle }, t.paragraphStyleRuns);
function gather<T extends object>(list: readonly T[], empty: T): { style: T; runs?: { length: number; style: T }[] } {
  const runs: { length: number; style: T }[] = [];
  for (const s of list) { const l = runs[runs.length - 1]; if (l && (l.style === s || JSON.stringify(l.style) === JSON.stringify(s))) l.length++; else runs.push({ length: 1, style: s }); }
  return { style: runs[0]?.style ?? empty, runs: runs.length > 1 ? runs : undefined };
}
function rebuild(t: LayerTextData, text: string, st: readonly TextStyle[], ps: readonly ParagraphStyle[], emptyStyle = styleAt(t, 0)): LayerTextData {
  const a = gather(st, emptyStyle), b = gather(ps, paraAt(t, 0)), { styleRuns: _s, paragraphStyleRuns: _p, bounds: _b, boundingBox: _x, ...rest } = t;
  return { ...rest, text, style: a.style, paragraphStyle: b.style, ...(a.runs && { styleRuns: a.runs }), ...(b.runs && { paragraphStyleRuns: b.runs }) };
}
export const styleAt = (t: LayerTextData, i: number): TextStyle => { const s = styles(t); return s[Math.max(0, Math.min(i, s.length - 1))] ?? { ...DEFAULT, ...t.style }; };
export const paraAt = (t: LayerTextData, i: number): ParagraphStyle => { const s = paras(t); return s[Math.max(0, Math.min(i, s.length - 1))] ?? { ...t.paragraphStyle }; };
/** Style properties shared by a whole range; anything that varies is left out. */
export function commonStyle(t: LayerTextData, a: number, b: number): TextStyle {
  if (b <= a) return styleAt(t, a);
  const all = [...new Set(styles(t).slice(a, b))], out = { ...all[0] } as Record<string, unknown>;
  for (const s of all.slice(1)) for (const k of Object.keys(out)) if (JSON.stringify(out[k]) !== JSON.stringify((s as Record<string, unknown>)[k])) delete out[k];
  return out as TextStyle;
}
/** Replace characters a..b. New text takes `style`, else the style of the character before it. */
export function replaceText(t: LayerTextData, a: number, b: number, str: string, style?: TextStyle): LayerTextData {
  const st = styles(t), ps = paras(t), s = style ?? styleAt(t, b > a ? a : Math.max(0, a - 1)), p = paraAt(t, a);
  return rebuild(t, t.text.slice(0, a) + str + t.text.slice(b), [...st.slice(0, a), ...Array<TextStyle>(str.length).fill(s), ...st.slice(b)], [...ps.slice(0, a), ...Array<ParagraphStyle>(str.length).fill(p), ...ps.slice(b)], s);
}
export function styleRange(t: LayerTextData, a: number, b: number, patch: Partial<TextStyle> | ((s: TextStyle) => TextStyle)): LayerTextData {
  const done = new Map<TextStyle, TextStyle>(), f = (s: TextStyle) => { let r = done.get(s); if (!r) done.set(s, (r = typeof patch === 'function' ? patch(s) : { ...s, ...patch })); return r; };
  if (!t.text) return rebuild(t, '', [], [], f(styleAt(t, 0)));
  return rebuild(t, t.text, styles(t).map((s, i) => (i >= a && i < b ? f(s) : s)), paras(t));
}
/** Paragraph settings for every paragraph touching a..b. */
export function paraRange(t: LayerTextData, a: number, b: number, patch: Partial<ParagraphStyle>): LayerTextData {
  if (!t.text) return { ...t, paragraphStyle: { ...t.paragraphStyle, ...patch } };
  const from = t.text.lastIndexOf('\n', a - 1) + 1, nl = t.text.indexOf('\n', Math.max(a, b > a ? b - 1 : b)), to = nl < 0 ? t.text.length : nl + 1;
  const done = new Map<ParagraphStyle, ParagraphStyle>(), f = (s: ParagraphStyle) => { let r = done.get(s); if (!r) done.set(s, (r = { ...s, ...patch })); return r; };
  // A caret on an empty last line belongs to the paragraph above as far as stored runs go.
  return rebuild(t, t.text, styles(t), paras(t).map((s, i) => (i >= Math.min(from, t.text.length - 1) && i < to ? f(s) : s)));
}

// ---- measuring --------------------------------------------------------------------------------

let mctx: Ctx | null = null;
const measurer = () => (mctx ??= new OffscreenCanvas(1, 1).getContext('2d')!);
interface Metrics { w: number; l: number; r: number; a: number; d: number }
const cache = new Map<string, Metrics>();
function setFont(g: Ctx, style: TextStyle, size: number): void {
  const f = fontFace(style.font?.name ?? DEFAULT.font!.name);
  g.font = cssFont(f, size);
  g.fontStretch = f.stretch as CanvasFontStretch;
  g.textRendering = 'geometricPrecision';
  g.fontKerning = style.autoKerning === false ? 'none' : 'normal';
  // Manual kerning sits between this character and the next, so it is just more letter spacing.
  g.letterSpacing = `${(((style.tracking ?? 0) + (style.autoKerning === false ? style.kerning ?? 0 : 0)) / 1000) * size}px`;
}
function measure(style: TextStyle, size: number, str: string): Metrics {
  const key = `${style.font?.name}|${size}|${style.tracking}|${style.autoKerning}|${style.kerning}|${str}`;
  let m = cache.get(key);
  if (!m) {
    if (cache.size > 20000) cache.clear();
    const g = measurer();
    setFont(g, style, size);
    const k = g.measureText(str);
    cache.set(key, (m = { w: k.width, l: k.actualBoundingBoxLeft, r: k.actualBoundingBoxRight, a: k.actualBoundingBoxAscent, d: k.actualBoundingBoxDescent }));
  }
  return m;
}
const boxes = new Map<string, { a: number; d: number }>();
/** Font ascent/descent as a fraction of the size: how tall carets and highlights are. */
function fontBox(style: TextStyle): { a: number; d: number } {
  const n = style.font?.name ?? '';
  let b = boxes.get(n);
  if (!b) { const g = measurer(); setFont(g, style, 100); const m = g.measureText('d'); boxes.set(n, (b = { a: m.fontBoundingBoxAscent / 100, d: m.fontBoundingBoxDescent / 100 })); }
  return b;
}
/** Call after the set of known fonts changes. */
export function clearTextCaches(): void { cache.clear(); boxes.clear(); layouts = new WeakMap(); }

// ---- layout -----------------------------------------------------------------------------------

interface Seg { start: number; end: number; str: string; style: TextStyle; size: number; hs: number; vs: number; /** Up from the baseline. */ shift: number; x: number; w: number }
export interface Line { start: number; /** Before the line break; wrapped lines end where the next begins. */ end: number; u: number; w: number; base: number; asc: number; desc: number; wrapped: boolean; hidden: boolean; segs: Seg[]; /** Extra width per space when justified. */ gap: number; carets?: number[] }
export interface Layout { lines: Line[]; vertical: boolean; box: Rect | null }
let layouts = new WeakMap<LayerTextData, Layout>();
const SPACE = /[ \u00a0]/g, spaces = (s: string) => s.match(SPACE)?.length ?? 0;
const CJK = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/;
const graphemes = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
/** Offsets where a caret may sit, including 0 and the length. */
export function stops(s: string): number[] {
  if (/^[\x20-\x7e]*$/.test(s) || !graphemes) return Array.from({ length: s.length + 1 }, (_, i) => i);
  return [...[...graphemes.segment(s)].map(g => g.index), s.length];
}
const upper = (s: string) => [...s].map(c => { const u = c.toUpperCase(); return u.length === c.length ? u : c; }).join('');

export function layoutText(t: LayerTextData): Layout {
  let L = layouts.get(t);
  if (!L) layouts.set(t, (L = build(t)));
  return L;
}
function build(t: LayerTextData): Layout {
  const { text } = t, st = styles(t), ps = paras(t), vertical = t.orientation === 'vertical';
  const bb = t.shapeType === 'box' && t.boxBounds?.length === 4 ? t.boxBounds : null, box = bb && rect(bb[0], bb[1], bb[2] - bb[0], bb[3] - bb[1]);
  const width = (s: Seg) => (vertical ? stops(s.str).slice(1).length * s.size * s.vs * (1 + (s.style.tracking ?? 0) / 1000) : measure(s.style, s.size, s.str).w * s.hs);
  /** Characters a..b split wherever style (or small-cap size) changes. */
  const segs = (a: number, b: number): Seg[] => {
    const out: Seg[] = [];
    for (let i = a, j; i < b; i = j) {
      const style = st[i], small = (k: number) => style.fontCaps === 1 && text[k] !== text[k].toUpperCase();
      for (j = i + 1; j < b && st[j] === style && small(j) === small(i); j++);
      const base = style.fontSize ?? 12, raised = style.fontBaseline === 1 ? t.superscriptSize ?? 0.583 : style.fontBaseline === 2 ? t.subscriptSize ?? 0.583 : 1;
      const raw = text.slice(i, j).replace(/\s/g, c => (c === '\u00a0' ? c : ' ')), str = style.fontCaps ? upper(raw) : raw;
      const s: Seg = {
        start: i, end: j, str, style, size: base * raised * (small(i) ? t.smallCapSize ?? 0.7 : 1), hs: style.horizontalScale ?? 1, vs: style.verticalScale ?? 1, x: 0, w: 0,
        shift: (style.baselineShift ?? 0) + (style.fontBaseline === 1 ? (t.superscriptPosition ?? 0.333) * base : style.fontBaseline === 2 ? -(t.subscriptPosition ?? 0.333) * base : 0),
      };
      s.w = width(s);
      out.push(s);
    }
    return out;
  };
  const wide = (a: number, b: number) => segs(a, b).reduce((n, s) => n + s.w, 0);
  const trimEnd = (a: number, b: number) => { while (b > a && /\s/.test(text[b - 1])) b--; return b; };
  /** Where to break a..b so each line fits; `room` gets the line number. */
  const wrap = (a: number, b: number, room: (n: number) => number): number[] => {
    const cuts: number[] = [];
    let line = a, at = a, w = 0;
    while (at < b) {
      let next = at + 1;
      while (next < b && !((/[ \t-]/.test(text[next - 1]) && !/[ \t]/.test(text[next])) || CJK.test(text[next]) || CJK.test(text[next - 1]))) next++;
      const max = room(cuts.length);
      if (w + wide(at, trimEnd(at, next)) <= max + 0.01) { w += wide(at, next); at = next; continue; }
      if (at > line) { cuts.push(at); line = at; w = 0; continue; }
      // One word wider than the box: cut it where it stops fitting.
      const off = stops(text.slice(at, next)).slice(1);
      let n = 1;
      while (n < off.length && wide(at, at + off[n]) <= max) n++;
      if (off[n - 1] >= next - at) { at = next; w = max; continue; }
      at += off[n - 1]; cuts.push(at); line = at; w = 0;
    }
    return cuts;
  };
  const lines: Line[] = [], u0 = box ? (vertical ? box.y : box.x) : 0, room = box ? (vertical ? box.h : box.w) : 0;
  let v = 0, after = 0;
  for (let a = 0; a <= text.length;) {
    const nl = text.indexOf('\n', a), end = nl < 0 ? text.length : nl, p = ps[a] ?? ps[a - 1] ?? t.paragraphStyle ?? {}, just = p.justification ?? 'left';
    const start = p.startIndent ?? 0, first = p.firstLineIndent ?? 0, avail = (n: number) => Math.max(1, room - start - (p.endIndent ?? 0) - (n ? 0 : first));
    // \u0003 is a line break inside a paragraph (Shift+Enter).
    const cuts: { at: number; soft: boolean }[] = [];
    for (let s = a; ;) {
      const br = text.indexOf('\u0003', s), e = br < 0 || br >= end ? end : br;
      if (box) for (const at of wrap(s, e, n => avail(n + cuts.length))) cuts.push({ at, soft: true });
      cuts.push({ at: e, soft: false });
      if (e === end) break;
      s = e + 1;
    }
    let from = a;
    cuts.forEach((c, n) => {
      const g = segs(from, c.at), here = st[Math.min(from, text.length - 1)] ?? styleAt(t, 0), all = g.length ? g : [{ style: here, size: here.fontSize ?? 12, vs: here.verticalScale ?? 1, shift: 0 }];
      const lead = Math.max(...all.map(s => (s.style.autoLeading !== false || !s.style.leading ? (s.style.fontSize ?? 12) * (p.autoLeading ?? 1.2) : s.style.leading)));
      const fb = all.map(s => { const b = vertical ? { a: 0.5, d: 0.5 } : fontBox(s.style); return { a: b.a * s.size * s.vs + s.shift, d: b.d * s.size * s.vs - s.shift }; });
      // The first line of a box hangs from its top edge by the height of a "d".
      if (!lines.length) v = !box ? 0 : vertical ? -(box.x + box.w) + Math.max(...all.map(s => s.size)) / 2 : box.y + Math.max(...all.map(s => measure({ ...s.style, tracking: 0 }, s.size, 'd').a * s.vs));
      else v += lead + (n ? 0 : after + (p.spaceBefore ?? 0));
      const last = n === cuts.length - 1, seen = box ? trimEnd(from, c.at) : c.at, w = seen === c.at ? g.reduce((q, s) => q + s.w, 0) : wide(from, seen);
      const ind = start + (n ? 0 : first), free = box ? avail(n) - w : -w, full = just.startsWith('justify') && !!box && (just === 'justify-all' || (!last && c.soft));
      const gaps = full ? spaces(text.slice(from, seen)) : 0, gap = gaps ? Math.max(0, free / gaps) : 0, side = just.replace('justify-', '');
      let u = u0 + ind + (gaps ? 0 : side === 'center' ? free / 2 : side === 'right' ? free : 0);
      const line: Line = { start: from, end: c.at, u, w: w + gap * gaps, base: v, asc: Math.max(...fb.map(q => q.a)), desc: Math.max(...fb.map(q => q.d)), wrapped: c.soft, hidden: false, segs: g, gap };
      line.hidden = !!box && (vertical ? v > -box.x + 0.01 : v > box.y + box.h + 0.01);
      for (const s of g) { s.x = u; s.w += gap * spaces(s.str); u += s.w; }
      lines.push(line);
      from = c.soft ? c.at : c.at + 1;
    });
    after = p.spaceAfter ?? 0;
    a = end + 1;
  }
  return { lines, vertical, box };
}

// ---- positions --------------------------------------------------------------------------------

const xy = (L: Layout, u: number, v: number): Point => (L.vertical ? { x: -v, y: u } : { x: u, y: v });
const uv = (L: Layout, x: number, y: number) => (L.vertical ? { u: y, v: -x } : { u: x, v: y });
const box2 = (L: Layout, u: number, v: number, w: number, h: number): Rect => (L.vertical ? rect(-v - h, u, h, w) : rect(u, v, w, h));
/** u of every caret position start..end of a line. */
function carets(L: Layout, l: Line): number[] {
  if (l.carets) return l.carets;
  const out = [l.u];
  for (const s of l.segs) {
    const at = new Set(stops(s.str)), k = s.w / Math.max(1, at.size - 1);
    for (let i = 1; i <= s.str.length; i++) {
      const pre = s.str.slice(0, i);
      out.push(!at.has(i) ? out[out.length - 1] : i === s.str.length ? s.x + s.w : L.vertical ? s.x + k * [...at].indexOf(i) : s.x + measure(s.style, s.size, pre).w * s.hs + l.gap * spaces(pre));
    }
  }
  return (l.carets = out);
}
const lineAt = (L: Layout, i: number) => { let n = 0; L.lines.forEach((l, k) => { if (l.start <= i) n = k; }); return n; };
/** The caret before character i as a line in text space, top to bottom. */
export function caretAt(t: LayerTextData, i: number): [Point, Point] {
  const L = layoutText(t), l = L.lines[lineAt(L, i)], u = carets(L, l)[Math.min(i, l.end) - l.start];
  return [xy(L, u, l.base - l.asc), xy(L, u, l.base + l.desc)];
}
const nearest = (L: Layout, l: Line, u: number) => {
  const c = carets(L, l);
  let b = 0;
  for (let i = 1; i < c.length; i++) if (Math.abs(c[i] - u) < Math.abs(c[b] - u)) b = i;
  // The end of a wrapped line is the start of the next one; stay on the line that was clicked.
  return l.start + (l.wrapped && b === c.length - 1 && b > 0 ? b - 1 : b);
};
/** Caret position closest to a point in text space. */
export function hitText(t: LayerTextData, x: number, y: number): number {
  const L = layoutText(t), p = uv(L, x, y);
  let best = L.lines[0], d = Infinity;
  for (const l of L.lines) { if (l.hidden) continue; const k = p.v < l.base - l.asc ? l.base - l.asc - p.v : p.v > l.base + l.desc ? p.v - l.base - l.desc : 0; if (k < d) { d = k; best = l; } }
  return nearest(L, best, p.u);
}
/** One line up or down from i. goal keeps the column while moving through shorter lines. */
export function moveLine(t: LayerTextData, i: number, dir: 1 | -1, goal?: number): { index: number; goal: number } {
  const L = layoutText(t), n = lineAt(L, i), l = L.lines[n], g = goal ?? carets(L, l)[i - l.start], to = L.lines[n + dir];
  return { index: to ? nearest(L, to, g) : dir < 0 ? 0 : t.text.length, goal: g };
}
export function lineEnds(t: LayerTextData, i: number): [number, number] {
  const L = layoutText(t), l = L.lines[lineAt(L, i)];
  return [l.start, l.wrapped ? Math.max(l.start, l.end - 1) : l.end];
}
/** Highlight boxes for a range, in text space. */
export function selectionRects(t: LayerTextData, a: number, b: number): Rect[] {
  const L = layoutText(t), out: Rect[] = [];
  for (const l of L.lines) {
    if (l.hidden || b < l.start || a > l.end || (b === l.start && l.start > a)) continue;
    const c = carets(L, l), s = c[Math.max(a, l.start) - l.start], e = c[Math.min(b, l.end) - l.start];
    // A selected line break shows as a small tail.
    const tail = !l.wrapped && b > l.end && a <= l.end ? (l.asc + l.desc) * 0.2 : 0;
    if (e - s + tail > 0) out.push(box2(L, s, l.base - l.asc, e - s + tail, l.asc + l.desc));
  }
  return out;
}
/** The text's box before `transform`: the frame of box text, else what the lines take up. */
export function textBounds(t: LayerTextData): Rect {
  const L = layoutText(t);
  if (L.box) return L.box;
  let r: Rect | null = null;
  for (const l of L.lines) r = union(r, box2(L, l.u, l.base - l.asc, Math.max(l.w, 0.01), l.asc + l.desc));
  return r ?? rect(0, 0, 0, 0);
}
/** PSD order is [xx, xy, yx, yy, tx, ty], the same as a canvas matrix. */
export const textMatrix = (t: LayerTextData): Mat3 => { const [a, b, c, d, e, f] = t.transform ?? [1, 0, 0, 1, 0, 0]; return [a, c, e, b, d, f, 0, 0, 1]; };
export const textScale = (t: LayerTextData) => { const m = textMatrix(t); return Math.hypot(m[1], m[4]) || 1; };

// ---- drawing ----------------------------------------------------------------------------------

const SLANT = Math.tan((12 * Math.PI) / 180), BOLD = 0.028;
/** Everything a segment can put ink on, in text space. */
function ink(L: Layout, l: Line, s: Seg): Rect {
  if (L.vertical) return rect(-l.base - s.size * s.hs, s.x - s.size * 0.3, s.size * s.hs * 2, s.w + s.size * 0.6);
  const m = measure(s.style, s.size, s.str), y = l.base - s.shift, bold = s.style.fauxBold ? s.size * BOLD : 0;
  let r = rect(s.x - (m.l + bold) * s.hs, y - (m.a + bold) * s.vs, (m.l + m.r + 2 * bold) * s.hs + l.gap * spaces(s.str), (m.a + m.d + 2 * bold) * s.vs);
  if (s.style.fauxItalic) { const lo = Math.min(0, -m.d) * SLANT * s.vs, hi = m.a * SLANT * s.vs; r = rect(r.x + Math.min(lo, 0), r.y, r.w + hi - lo, r.h); }
  if (s.style.underline || s.style.strikethrough) r = union(isEmpty(r) ? null : r, rect(s.x, y - s.size * 0.4 * s.vs, s.w, s.size * 0.65 * s.vs))!;
  return r;
}
function drawSeg(g: Ctx, L: Layout, l: Line, s: Seg, t: LayerTextData): void {
  const [a, b, c, d, e, f] = t.transform ?? [1, 0, 0, 1, 0, 0], { style } = s;
  g.save();
  g.transform(a, b, c, d, e, f);
  setFont(g, style, s.size);
  g.lineJoin = 'round'; g.lineWidth = s.size * BOLD * 2;
  const put = (str: string, x: number, y: number) => {
    g.save();
    g.translate(x, y); g.transform(s.hs, 0, style.fauxItalic ? -SLANT * s.vs : 0, s.vs, 0, 0);
    if (l.gap) g.wordSpacing = `${l.gap / s.hs}px`;
    g.fillText(str, 0, 0);
    if (style.fauxBold) g.strokeText(str, 0, 0);
    g.restore();
  };
  if (L.vertical) {
    const at = stops(s.str), step = s.w / Math.max(1, at.length - 1);
    g.letterSpacing = '0px';
    for (let i = 1; i < at.length; i++) { const ch = s.str.slice(at[i - 1], at[i]); put(ch, -l.base - (g.measureText(ch).width * s.hs) / 2 + s.shift, s.x + (i - 1) * step + s.size * s.vs * 0.86); }
  } else {
    const y = l.base - s.shift;
    put(s.str, s.x, y);
    if (style.underline) g.fillRect(s.x, y + s.size * 0.1 * s.vs, s.w, s.size * 0.06 * s.vs);
    if (style.strikethrough) g.fillRect(s.x, y - s.size * 0.29 * s.vs, s.w, s.size * 0.06 * s.vs);
  }
  g.restore();
}
/** How each antialias setting treats edge coverage. */
const EDGE: Record<string, (a: number) => number> = {
  none: a => (a >= 0.5 ? 1 : 0), sharp: a => (a - 0.5) * 1.5 + 0.5, crisp: a => (a - 0.5) * 1.2 + 0.5, strong: a => a ** 0.7,
};
/** Pixels for a text layer. */
export function renderText(t: LayerTextData): TileImage {
  const L = layoutText(t), m = textMatrix(t), items: { l: Line; s: Seg; r: Rect; color: RGB }[] = [];
  let all: Rect | null = null;
  for (const l of L.lines) if (!l.hidden) for (const s of l.segs) {
    const b = ink(L, l, s);
    if (isEmpty(b) || s.style.fillFlag === false) continue;
    const r = inflate(boundsOfTransformed(m, b), 1);
    all = union(all, r); items.push({ l, s, r, color: psdColor(s.style.fillColor) });
  }
  if (!all || !Number.isFinite(all.w + all.h)) return TileImage.empty(4);
  const r = outset(all), colors = new Map<string, RGB>(), edge = EDGE[t.antiAlias ?? ''];
  for (const i of items) colors.set(`${i.color.r},${i.color.g},${i.color.b}`, i.color);
  let out: TileImage | null = null;
  // One pass per colour, coverage only, so edges keep the exact colour.
  for (const c of colors.values()) {
    const mine = items.filter(i => i.color.r === c.r && i.color.g === c.g && i.color.b === c.b), set = new Set<number>();
    for (const i of mine) touch(set, r, i.r);
    const cov = cover(r, set, (g, chunk) => { for (const i of mine) if (!isEmpty(intersect(i.r, chunk))) drawSeg(g, L, i.l, i.s, t); }), tiles = new Map<number, Pixels>();
    for (const [k, a] of cov) if (a !== 255) { if (edge) for (let i = 0; i < a.length; i++) if (a[i]) a[i] = edge(a[i] / 255) * 255; tiles.set(k, a); }
    const img = tint(new TileImage(1, 0, tiles, r.x, r.y), c);
    out = out ? over(out, img) : img;
  }
  return out ?? TileImage.empty(4);
}
/** b on top of a; both on the same tile grid. */
function over(a: TileImage, b: TileImage): TileImage {
  const tiles = new Map(a.tiles);
  for (const [k, t] of b.tiles) {
    const u = tiles.get(k);
    if (!u) { tiles.set(k, t); continue; }
    const o = new Uint8ClampedArray(u);
    for (let i = 0; i < o.length; i += 4) {
      const s = t[i + 3] / 255, d = (u[i + 3] / 255) * (1 - s), n = s + d;
      if (s > 0) { for (let c = 0; c < 3; c++) o[i + c] = (t[i + c] * s + u[i + c] * d) / n; o[i + 3] = n * 255; }
    }
    tiles.set(k, o);
  }
  return new TileImage(4, 0, tiles, a.ox, a.oy);
}
/** Text space point to document space. */
export const textToDoc = (t: LayerTextData, p: Point): Point => apply(textMatrix(t), p.x, p.y);
