import type { LayerEffectsInfo } from '../../core/model';

/** The effects a layer has, as the panel lists them. */
const NAMES: readonly (readonly [keyof LayerEffectsInfo, string])[] = [
  ['bevel', 'Bevel & Emboss'], ['stroke', 'Stroke'], ['innerShadow', 'Inner Shadow'], ['innerGlow', 'Inner Glow'], ['satin', 'Satin'], ['solidFill', 'Color Overlay'],
  ['gradientOverlay', 'Gradient Overlay'], ['patternOverlay', 'Pattern Overlay'], ['outerGlow', 'Outer Glow'], ['dropShadow', 'Drop Shadow'],
];
export interface EffectItem { key: string; name: string; on: boolean }
type One = { enabled?: boolean; present?: boolean };
export function effectItems(e: LayerEffectsInfo | null): EffectItem[] {
  if (!e) return [];
  return NAMES.flatMap(([k, name]) => {
    const v = e[k] as One | One[] | undefined, list = Array.isArray(v) ? v : v ? [v] : [];
    return list.flatMap((x, i) => (x.present === false ? [] : [{ key: `${k}.${i}`, name, on: x.enabled !== false }]));
  });
}
/** Flip one effect's eye. */
export function toggleEffect(e: LayerEffectsInfo, key: string): LayerEffectsInfo {
  if (key === 'all') return { ...e, disabled: !e.disabled };
  const [k, i] = key.split('.') as [keyof LayerEffectsInfo, string], v = e[k] as One | One[], flip = (x: One) => ({ ...x, enabled: x.enabled === false });
  return { ...e, [k]: Array.isArray(v) ? v.map((x, n) => (n === +i ? flip(x) : x)) : flip(v) };
}
