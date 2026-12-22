import type { CommandId } from '../../app/commandTable';
import { inflate, intersect, outset, union, type Rect } from '../geom';
import { average, box, boxReach, gaussian, gaussReach, gaussSpread, motion, radial, shift, surface } from './blur';
import { dust, highPass, medianFilter, noise, rank, sharpen, unsharp } from './detail';
import { pinch, polar, twirl, wave } from './distort';
import { crystallize, halftone, mosaic } from './pixelate';
import { clouds, emboss, findEdges, oil, oilReach, vignette } from './render';
import type { Env, Out, Src, Values } from './work';

export type { Env, Out, Src, Values } from './work';
export type FilterId = Exclude<Extract<CommandId, `filter.${string}`>, 'filter.last'>;

/** One control. curve > 1 gives the low end of a wide slider more travel. */
export type Param = { key: string; label: string } & (
  | { kind: 'slider'; min: number; max: number; step?: number; def: number; unit?: string; curve?: number }
  | { kind: 'angle'; def: number }
  | { kind: 'select'; options: readonly (readonly [string, string])[]; def: string }
  | { kind: 'check'; def: boolean }
  | { kind: 'seed' });

export interface FilterDef {
  /** Dialog title and history label. */
  label: string;
  /** Empty = runs at once, no dialog. */
  params: readonly Param[];
  /** Pixels computed for content box b and frame f; default b. */
  area?(p: Values, b: Rect, f: Rect): Rect;
  /** How far a pixel's result looks around itself: sizes the work tiles. */
  reach?(p: Values): number;
  /** Spreads into the transparent surroundings, so canvas edges must not repeat. */
  spreads?: true;
  /** Paints without needing existing pixels. */
  makes?: true;
  /** Wants env.sel. */
  measures?: true;
  run(s: Src, out: Rect, p: Values, e: Env): Out;
}
const num = (key: string, label: string, min: number, max: number, def: number, unit = '', o: { step?: number; curve?: number } = {}): Param => ({ kind: 'slider', key, label, min, max, def, unit, ...o });
const px = (key: string, label: string, min: number, max: number, def: number, o: { step?: number; curve?: number } = {}) => num(key, label, min, max, def, ' px', { curve: max > 200 ? 3 : 1, ...o });
const angle = (def: number): Param => ({ kind: 'angle', key: 'angle', label: 'Angle', def });
const sel = (key: string, label: string, def: string, ...options: (readonly [string, string])[]): Param => ({ kind: 'select', key, label, def, options });
const n = (p: Values, k: string) => p[k] as number;
const grow = (f: (p: Values) => number) => ({ reach: f, area: (p: Values, b: Rect) => inflate(b, f(p)) });
const whole = { area: (_p: Values, _b: Rect, f: Rect) => f };
const EDGES = [['wrap', 'Wrap around'], ['repeat', 'Repeat edge pixels']] as const;

export const FILTERS: Record<FilterId, FilterDef> = {
  'filter.gaussian': { label: 'Gaussian Blur', params: [px('radius', 'Radius', 0.1, 1000, 5, { step: 0.1, curve: 4 })], run: gaussian, spreads: true, reach: p => gaussReach(n(p, 'radius')), area: (p, b) => inflate(b, gaussSpread(n(p, 'radius'))) },
  'filter.box': { label: 'Box Blur', params: [px('radius', 'Radius', 1, 2000, 10, { curve: 4 })], run: box, spreads: true, reach: p => boxReach(n(p, 'radius')), area: (p, b) => inflate(b, n(p, 'radius') + 1) },
  'filter.motion': { label: 'Motion Blur', params: [angle(0), px('distance', 'Distance', 1, 2000, 10, { curve: 4 })], run: motion, spreads: true, ...grow(p => Math.ceil(n(p, 'distance') / 2) + 2) },
  'filter.radial': {
    label: 'Radial Blur', run: radial, area: (_p, b, f) => union(b, f)!,
    params: [num('amount', 'Amount', 1, 100, 10), sel('method', 'Blur Method', 'spin', ['spin', 'Spin'], ['zoom', 'Zoom']), sel('quality', 'Quality', 'good', ['draft', 'Draft'], ['good', 'Good'], ['best', 'Best']), num('cx', 'Center X', 0, 100, 50, '%'), num('cy', 'Center Y', 0, 100, 50, '%')],
  },
  'filter.surface': { label: 'Surface Blur', params: [px('radius', 'Radius', 1, 100, 5), num('threshold', 'Threshold', 2, 255, 15, ' levels')], run: surface, reach: p => 2 * n(p, 'radius') + 2 },
  'filter.average': { label: 'Average', params: [], run: average, measures: true },
  'filter.sharpen': { label: 'Sharpen', params: [], run: sharpen },
  'filter.unsharp': { label: 'Unsharp Mask', params: [num('amount', 'Amount', 1, 500, 100, '%'), px('radius', 'Radius', 0.1, 1000, 1, { step: 0.1, curve: 4 }), num('threshold', 'Threshold', 0, 255, 0, ' levels')], run: unsharp, reach: p => gaussReach(n(p, 'radius')) },
  'filter.highPass': { label: 'High Pass', params: [px('radius', 'Radius', 0.1, 1000, 10, { step: 0.1, curve: 4 })], run: highPass, reach: p => gaussReach(n(p, 'radius')) },
  'filter.noise': { label: 'Add Noise', params: [num('amount', 'Amount', 0.1, 400, 12.5, '%', { step: 0.1, curve: 3 }), sel('dist', 'Distribution', 'uniform', ['uniform', 'Uniform'], ['gaussian', 'Gaussian']), { kind: 'check', key: 'mono', label: 'Monochromatic', def: false }], run: noise },
  'filter.median': { label: 'Median', params: [px('radius', 'Radius', 1, 500, 1)], run: medianFilter, reach: p => n(p, 'radius') },
  'filter.dust': { label: 'Dust & Scratches', params: [px('radius', 'Radius', 1, 500, 1), num('threshold', 'Threshold', 0, 255, 0, ' levels')], run: dust, reach: p => n(p, 'radius') },
  'filter.maximum': { label: 'Maximum', params: [px('radius', 'Radius', 1, 500, 1), sel('shape', 'Preserve', 'square', ['square', 'Squareness'], ['round', 'Roundness'])], run: rank(true), ...grow(p => n(p, 'radius')) },
  'filter.minimum': { label: 'Minimum', params: [px('radius', 'Radius', 1, 500, 1), sel('shape', 'Preserve', 'square', ['square', 'Squareness'], ['round', 'Roundness'])], run: rank(false), reach: p => n(p, 'radius') },
  'filter.mosaic': { label: 'Mosaic', params: [px('cell', 'Cell Size', 2, 200, 10)], run: mosaic, ...grow(p => n(p, 'cell')) },
  'filter.crystallize': { label: 'Crystallize', params: [px('cell', 'Cell Size', 3, 300, 10, { curve: 2 })], run: crystallize, reach: p => 3 * n(p, 'cell'), area: (p, b) => inflate(b, 2 * n(p, 'cell')) },
  'filter.halftone': { label: 'Color Halftone', params: [px('radius', 'Max. Radius', 4, 127, 8), num('a1', 'Channel 1 Angle', -360, 360, 108, '\u00b0'), num('a2', 'Channel 2 Angle', -360, 360, 162, '\u00b0'), num('a3', 'Channel 3 Angle', -360, 360, 90, '\u00b0')], run: halftone, reach: p => 3 * n(p, 'radius') },
  'filter.clouds': { label: 'Clouds', params: [], run: clouds, makes: true, ...whole },
  'filter.vignette': { label: 'Vignette', params: [num('amount', 'Amount', -100, 100, -50), num('midpoint', 'Midpoint', 0, 100, 50), num('roundness', 'Roundness', -100, 100, 0), num('feather', 'Feather', 0, 100, 50)], run: vignette },
  'filter.twirl': { label: 'Twirl', params: [num('angle', 'Angle', -999, 999, 50, '\u00b0')], run: twirl, ...whole },
  'filter.pinch': { label: 'Pinch', params: [num('amount', 'Amount', -100, 100, 50, '%')], run: pinch, ...whole },
  'filter.wave': {
    label: 'Wave', run: wave, ...whole,
    params: [num('generators', 'Number of Generators', 1, 999, 5, '', { curve: 3 }), px('lmin', 'Wavelength Min.', 1, 999, 10), px('lmax', 'Wavelength Max.', 1, 999, 120), px('amin', 'Amplitude Min.', 1, 999, 5), px('amax', 'Amplitude Max.', 1, 999, 35),
      num('sx', 'Horizontal Scale', 1, 100, 100, '%'), num('sy', 'Vertical Scale', 1, 100, 100, '%'), sel('type', 'Type', 'sine', ['sine', 'Sine'], ['triangle', 'Triangle'], ['square', 'Square']), sel('edges', 'Undefined Areas', 'repeat', ...EDGES), { kind: 'seed', key: 'seed', label: 'Randomize' }],
  },
  'filter.offset': {
    label: 'Offset', run: shift, spreads: true,
    // With transparent edges the whole layer moves, off-canvas parts included; the other modes work within the frame.
    area: (p, b, f) => (p.edges === 'clear' ? union(b, { ...b, x: b.x + n(p, 'x'), y: b.y + n(p, 'y') })! : f),
    params: [px('x', 'Horizontal', -30000, 30000, 0, { curve: 1 }), px('y', 'Vertical', -30000, 30000, 0, { curve: 1 }), sel('edges', 'Undefined Areas', 'wrap', ['clear', 'Set to transparent'], ['repeat', 'Repeat edge pixels'], ['wrap', 'Wrap around'])],
  },
  'filter.polar': { label: 'Polar Coordinates', params: [sel('mode', 'Convert', 'toPolar', ['toPolar', 'Rectangular to polar'], ['toRect', 'Polar to rectangular'])], run: polar, ...whole },
  'filter.emboss': { label: 'Emboss', params: [angle(135), px('height', 'Height', 1, 100, 3), num('amount', 'Amount', 1, 500, 100, '%')], run: emboss, reach: p => n(p, 'height') },
  'filter.findEdges': { label: 'Find Edges', params: [], run: findEdges },
  'filter.oil': {
    label: 'Oil Paint', run: oil, reach: oilReach,
    params: [num('stylization', 'Stylization', 0.1, 10, 4, '', { step: 0.1 }), num('cleanliness', 'Cleanliness', 0, 10, 5, '', { step: 0.1 }), num('scale', 'Scale', 0.1, 10, 1, '', { step: 0.1 }), num('bristle', 'Bristle Detail', 0, 10, 5, '', { step: 0.1 }), angle(-60), num('shine', 'Shine', 0, 10, 1.3, '', { step: 0.1 })],
  },
};
export const defaults = (d: FilterDef): Values => Object.fromEntries(d.params.map(p => [p.key, p.kind === 'seed' ? 1 : p.def]));

/** Nothing sensible needs more than this many pixels at once; huge blurs give up spread far outside the canvas instead. */
const MAX_AREA = 5e7;
/** The region a filter changes. b = the layer's content box (or the mask's whole area), sel = the selection's box. */
export function outputRect(d: FilterDef, p: Values, b: Rect, frame: Rect, limits: { sel: Rect | null; clip: Rect | null; canvas: Rect }): Rect {
  let r = outset(d.area ? d.area(p, b, frame) : b);
  if (limits.sel) r = intersect(r, limits.sel);
  if (limits.clip) r = intersect(r, limits.clip);
  if (r.w * r.h > MAX_AREA) {
    const core = union(b, limits.canvas)!;
    let g = Math.max(core.x - r.x, core.y - r.y, r.x + r.w - core.x - core.w, r.y + r.h - core.y - core.h), q = r;
    while (g > 8 && q.w * q.h > MAX_AREA) q = intersect(r, inflate(core, (g = Math.floor(g * 0.8))));
    r = q;
  }
  return r;
}
