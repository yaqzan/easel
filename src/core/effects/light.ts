import type { LayerEffectsInfo } from 'ag-psd';
import { mapLayers, walk, type Doc, type Layer } from '../model';

/** The light shared by every effect with "Use Global Light". */
export const globalLight = (d: Doc) => ({ angle: d.psd?.imageResources?.globalAngle ?? 120, altitude: d.psd?.imageResources?.globalAltitude ?? 30 });

/**
 * Point every effect that uses the global light at it. Effects carry their own copy of the angle, so
 * rendering never needs the document; run this after import (old files can disagree) and when it changes.
 */
export function withGlobalLight(d: Doc, light = globalLight(d)): Doc {
  let layers = d.layers;
  walk(d.layers, l => { const e = lit(l.effects, light); if (e !== l.effects) layers = mapLayers(layers, l.id, x => ({ ...x, effects: e }) as Layer); });
  const now = globalLight(d), res = d.psd?.imageResources;
  if (now.angle === light.angle && now.altitude === light.altitude) return layers === d.layers ? d : { ...d, layers };
  return { ...d, layers, psd: { ...d.psd, imageResources: { ...res, globalAngle: light.angle, globalAltitude: light.altitude } } };
}
/** One style with the global light applied; the same object when nothing changes. */
export function lit(e: LayerEffectsInfo | null, light: { angle: number; altitude: number }): LayerEffectsInfo | null {
  if (!e) return e;
  let out = e;
  type Lit = { useGlobalLight?: boolean; angle?: number; altitude?: number };
  const one = <T extends Lit>(x: T, tall: boolean): T => (!x.useGlobalLight || (x.angle === light.angle && (!tall || x.altitude === light.altitude)) ? x : { ...x, angle: light.angle, ...(tall && { altitude: light.altitude }) });
  for (const k of ['dropShadow', 'innerShadow'] as const) { const v = e[k], n = v?.map(x => one(x, false)); if (v && n!.some((x, i) => x !== v[i])) out = { ...out, [k]: n }; }
  if (e.bevel) { const b = one(e.bevel, true); if (b !== e.bevel) out = { ...out, bevel: b }; }
  return out;
}
