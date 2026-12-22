import type { ViewXform } from '../../app/tools';
import { showGrid, showGuides, snapping } from '../../app/state';
import { hasPixels, type Doc, type Layer } from '../../core/model';
import type { Point, Rect } from '../../core/geom';
import { MAGENTA, pill, segment } from './draw';

/** Where things may snap: canvas edges and centre, guides, other layers' edges and centres, the grid. */
interface Line { at: number; from: 'canvas' | 'guide' | 'layer' | 'grid'; box?: Rect }
export interface Targets { x: Line[]; y: Line[]; grid: number }
export interface Hit { axis: 'x' | 'y'; line: Line }
const REACH = 7;

/** The finest grid line on screen at this zoom; must match drawGrid in ui/guides.ts. */
function gridStep(scale: number): number {
  let major = 100; while (major * scale < 24) major *= 2;
  return (major / 4) * scale < 6 ? major : major / 4;
}

export function targets(d: Doc, scale: number, skip: ReadonlySet<number> = new Set()): Targets {
  const t: Targets = { x: [], y: [], grid: snapping.peek() && showGrid.peek() ? gridStep(scale) : 0 };
  if (!snapping.peek()) return t;
  for (const [k, n] of [['x', d.width], ['y', d.height]] as const) for (const at of [0, n, n / 2]) t[k].push({ at, from: 'canvas' });
  if (showGuides.peek()) { for (const at of d.guides.x) t.x.push({ at, from: 'guide' }); for (const at of d.guides.y) t.y.push({ at, from: 'guide' }); }
  const go = (ls: readonly Layer[]) => {
    for (const l of ls) {
      if (!l.visible || skip.has(l.id)) continue;
      if (l.kind === 'group') { go(l.children); continue; }
      const b = hasPixels(l) && l.kind !== 'fill' ? l.image.bounds() : null;
      if (!b) continue;
      for (const at of [b.x, b.x + b.w, b.x + b.w / 2]) t.x.push({ at, from: 'layer', box: b });
      for (const at of [b.y, b.y + b.h, b.y + b.h / 2]) t.y.push({ at, from: 'layer', box: b });
    }
  };
  go(d.layers);
  return t;
}

/** Nearest line to any of `at`, as an offset to add. Ties go to the canvas and guides. */
function closest(at: readonly number[], lines: readonly Line[], grid: number, tol: number): { by: number; line: Line } | null {
  let best: { by: number; line: Line } | null = null;
  const seen = (by: number, line: Line) => { if (Math.abs(by) <= tol && (!best || Math.abs(by) < Math.abs(best.by) - 1e-6)) best = { by, line }; };
  for (const line of lines) for (const a of at) seen(line.at - a, line);
  if (grid) for (const a of at) { const g = Math.round(a / grid) * grid; seen(g - a, { at: g, from: 'grid' }); }
  return best;
}
/** Adjust a move of `box` by (dx, dy). Results stay on whole pixels when the box is. */
export function snapMove(box: Rect, dx: number, dy: number, t: Targets, scale: number): { dx: number; dy: number; hits: Hit[] } {
  const tol = REACH / scale, hits: Hit[] = [];
  const x = closest([box.x + dx, box.x + box.w + dx, box.x + box.w / 2 + dx], t.x, t.grid, tol), y = closest([box.y + dy, box.y + box.h + dy, box.y + box.h / 2 + dy], t.y, t.grid, tol);
  if (x) { dx = Math.round(dx + x.by); hits.push({ axis: 'x', line: x.line }); }
  if (y) { dy = Math.round(dy + y.by); hits.push({ axis: 'y', line: y.line }); }
  return { dx, dy, hits };
}
export function snapPoint(p: Point, t: Targets, scale: number, use: { x: boolean; y: boolean } = { x: true, y: true }): { p: Point; hits: Hit[] } {
  const tol = REACH / scale, x = use.x ? closest([p.x], t.x, t.grid, tol) : null, y = use.y ? closest([p.y], t.y, t.grid, tol) : null;
  return { p: { x: p.x + (x?.by ?? 0), y: p.y + (y?.by ?? 0) }, hits: [...(x ? [{ axis: 'x', line: x.line } as Hit] : []), ...(y ? [{ axis: 'y', line: y.line } as Hit] : [])] };
}

/** Magenta alignment lines, with the gap to the layer we lined up with. */
export function drawHits(g: CanvasRenderingContext2D, v: ViewXform, hits: readonly Hit[], box: Rect, d: Doc): void {
  for (const { axis, line } of hits) {
    if (line.from === 'grid') continue;
    const other = line.box ?? { x: 0, y: 0, w: d.width, h: d.height }, X = axis === 'x';
    const [a0, a1, b0, b1] = X ? [box.y, box.y + box.h, other.y, other.y + other.h] : [box.x, box.x + box.w, other.x, other.x + other.w];
    const at = (n: number) => (X ? v.toScreen(line.at, n) : v.toScreen(n, line.at));
    segment(g, at(Math.min(a0, b0)), at(Math.max(a1, b1)), MAGENTA);
    const gap = line.box ? (b0 > a1 ? [a1, b0] : a0 > b1 ? [b1, a0] : null) : null;
    if (gap) { const m = at((gap[0] + gap[1]) / 2); pill(g, v, m.x + 6, m.y - 10, [`${Math.round(gap[1] - gap[0])} px`], '#c026a3'); }
  }
}
