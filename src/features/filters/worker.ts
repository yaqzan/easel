import { FILTERS, type Env, type FilterId, type Src, type Values } from '../../core/filters';
import type { Rect } from '../../core/geom';

/** Runs filters off the main thread. The source stays here between runs, so moving a slider sends only numbers. */
export type ToWorker = { src: Src | null; env: Env } | { id: FilterId; out: Rect; p: Values; seed: number };
export type FromWorker = { data: Uint8ClampedArray<ArrayBuffer> } | { error: string };

let src: Src | null = null, env: Env | null = null;
const reply = (m: FromWorker, t: Transferable[] = []) => (self as unknown as { postMessage(m: FromWorker, t: Transferable[]): void }).postMessage(m, t);
self.onmessage = (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  if ('src' in m) { src = m.src; env = m.env; return; }
  try {
    const data = FILTERS[m.id].run(src!, m.out, m.p, { ...env!, seed: m.seed });
    reply({ data }, [data.buffer]);
  } catch (err) { reply({ error: (err as Error).message }); }
};
