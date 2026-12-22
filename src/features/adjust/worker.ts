import { editTile, pixelOp, type PixelOp } from '../../core/adjust/ops';
import type { Pixels } from '../../core/tiles';

/** Holds its share of a layer's tiles while an adjustment dialog is open, so a slider move only sends the settings. */
export interface TileJob { id: number; tile: Pixels; sel: Pixels | null; x: number; y: number }
export type ToWorker = { load: TileJob[] } | { op: PixelOp; ids: number[]; run: number };
export interface FromWorker { run: number; out: [number, Pixels][] }

let jobs = new Map<number, TileJob>();
self.onmessage = (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  if ('load' in m) { jobs = new Map(m.load.map(j => [j.id, j])); return; }
  const fn = pixelOp(m.op), out = m.ids.map((id): [number, Pixels] => { const j = jobs.get(id)!; return [id, editTile(j.tile, j.x, j.y, j.sel, fn)]; });
  (self as unknown as { postMessage(m: FromWorker, t: Transferable[]): void }).postMessage({ run: m.run, out }, out.map(o => o[1].buffer));
};
