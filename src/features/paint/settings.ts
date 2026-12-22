import type { Signal } from '@preact/signals';
import { persisted } from '../../app/state';
import type { BrushTip } from '../../core/brush';
import type { BlendMode } from '../../core/model';
import type { ToneRange } from '../../core/paint/shaders';

export type SampleFrom = 'current' | 'below' | 'all';
/** One brush, remembered separately for every tool. Percentages are 0..100, as shown. */
export interface BrushSettings {
  size: number; hardness: number; roundness: number; angle: number; spacing: number;
  /** Also "Strength" and "Exposure": whatever the number keys control. */ opacity: number;
  flow: number; smoothing: number; mode: BlendMode;
  pressureSize: boolean; pressureOpacity: boolean;
  sample: SampleFrom; aligned: boolean;
  range: ToneRange; saturate: boolean; vibrance: boolean;
  /** Smudge starts with the foreground colour. */ finger: boolean;
  /** Eraser: hard pixel tip. */ pencil: boolean; /** Eraser: bring back the history state. */ toHistory: boolean;
  /** Pencil: paint the background colour when starting on the foreground colour. */ autoErase: boolean;
}
const BASE: BrushSettings = {
  size: 30, hardness: 0, roundness: 100, angle: 0, spacing: 25, opacity: 100, flow: 100, smoothing: 10, mode: 'normal', pressureSize: false, pressureOpacity: false,
  sample: 'current', aligned: true, range: 'midtones', saturate: false, vibrance: true, finger: false, pencil: false, toHistory: false, autoErase: false,
};
const make = (id: string, over: Partial<BrushSettings> = {}): Signal<BrushSettings> => {
  const initial = { ...BASE, ...over }, sig = persisted('brush.' + id, initial);
  // Settings saved by an older version may lack newer fields.
  sig.value = { ...initial, ...sig.peek() };
  return sig;
};
export const brushes = {
  brush: make('brush'),
  pencil: make('pencil', { size: 1, hardness: 100 }),
  clone: make('clone', { size: 60 }),
  'spot-heal': make('spot-heal', { size: 40, hardness: 80 }),
  heal: make('heal', { size: 40, hardness: 60 }),
  'history-brush': make('history-brush', { size: 60 }),
  eraser: make('eraser', { size: 60, hardness: 100 }),
  'blur-tool': make('blur-tool', { size: 60, opacity: 50, spacing: 15 }),
  'sharpen-tool': make('sharpen-tool', { size: 60, opacity: 50, spacing: 15 }),
  smudge: make('smudge', { size: 40, opacity: 50, spacing: 5 }),
  dodge: make('dodge', { size: 80, opacity: 50 }),
  burn: make('burn', { size: 80, opacity: 50 }),
  sponge: make('sponge', { size: 80, opacity: 50 }),
};
export type BrushToolId = keyof typeof brushes;
export const isBrushTool = (id: string): id is BrushToolId => id in brushes;
export const setBrush = (id: BrushToolId, patch: Partial<BrushSettings>) => { brushes[id].value = { ...brushes[id].peek(), ...patch }; };

export const tipOf = (id: BrushToolId, b: BrushSettings): BrushTip => ({
  size: b.size, hardness: b.hardness / 100, roundness: b.roundness / 100, angle: b.angle, spacing: b.spacing / 100, aliased: id === 'pencil' || (id === 'eraser' && b.pencil),
});

/** Bracket-key size steps: fine for small brushes, coarse for big ones. */
export function stepSize(size: number, dir: 1 | -1): number {
  const at = dir > 0 ? size : size - 0.001, step = at < 10 ? 1 : at < 50 ? 5 : at < 100 ? 10 : at < 200 ? 25 : at < 300 ? 50 : at < 1000 ? 100 : 500;
  return Math.min(5000, Math.max(1, dir > 0 ? (Math.floor(size / step) + 1) * step : (Math.ceil(size / step) - 1) * step));
}

/** Number keys: "4" = 40%, "0" = 100%, "4" then "5" quickly = 45%. */
let digit = { value: -1, at: 0, slot: '' };
export function digitPercent(d: number, slot: string, now: number): number {
  const second = digit.slot === slot && digit.value >= 0 && now - digit.at < 700, v = second ? digit.value * 10 + d : d === 0 ? 100 : d * 10;
  digit = { value: second ? -1 : d, at: now, slot };
  return Math.max(1, v);
}
/** The digit on a plain or shifted number key; null for anything else. */
export const digitOf = (e: KeyboardEvent) => { const m = !e.ctrlKey && !e.metaKey && !e.altKey && /^(?:Digit|Numpad)(\d)$/.exec(e.code); return m ? +m[1] : null; };
