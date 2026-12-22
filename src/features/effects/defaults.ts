import type { EffectContour, LayerEffectsInfo, UnitsValue } from 'ag-psd';
import { solidGradient } from '../../core/gradient';
import type { Doc } from '../../core/model';
import { globalLight } from '../../core/effects/light';

export type EffectKey = Exclude<keyof LayerEffectsInfo, 'disabled' | 'scale' | 'patternOverlay'>;
/** List order, top to bottom: also the stacking order. */
export const KINDS: readonly { key: EffectKey; name: string; many?: true }[] = [
  { key: 'bevel', name: 'Bevel & Emboss' }, { key: 'stroke', name: 'Stroke', many: true }, { key: 'innerShadow', name: 'Inner Shadow', many: true }, { key: 'innerGlow', name: 'Inner Glow' }, { key: 'satin', name: 'Satin' },
  { key: 'solidFill', name: 'Color Overlay', many: true }, { key: 'gradientOverlay', name: 'Gradient Overlay', many: true }, { key: 'outerGlow', name: 'Outer Glow' }, { key: 'dropShadow', name: 'Drop Shadow', many: true },
];
export const px = (value: number): UnitsValue => ({ units: 'Pixels', value });

const curve = (name: string, ...pts: [number, number, boolean?][]): EffectContour => ({ name, curve: pts.map(([x, y, corner]) => ({ x, y, curved: !corner })) });
export const CONTOURS: readonly EffectContour[] = [
  curve('Linear', [0, 0], [255, 255]), curve('Gaussian', [0, 0], [64, 30], [128, 128], [191, 225], [255, 255]), curve('Half Round', [0, 0], [16, 89], [48, 149], [96, 199], [160, 237], [255, 255]), curve('Cove', [0, 0], [96, 18], [160, 56], [208, 107], [240, 167], [255, 255]),
  curve('Cone', [0, 0, true], [128, 255, true], [255, 0, true]), curve('Cone - Inverted', [0, 255, true], [128, 0, true], [255, 255, true]), curve('Ring', [0, 0], [96, 30], [150, 255], [204, 30], [255, 0]), curve('Steps', [0, 0], [40, 0], [60, 90], [110, 90], [130, 175], [180, 175], [200, 255], [255, 255]),
];

/** A freshly ticked effect. */
export function fresh(key: EffectKey, d: Doc): object {
  const { angle, altitude } = globalLight(d), black = { r: 0, g: 0, b: 0 }, white = { r: 255, g: 255, b: 255 }, base = { enabled: true, present: true, showInDialog: true }, linear = CONTOURS[0];
  switch (key) {
    case 'dropShadow': return { ...base, blendMode: 'multiply', color: black, opacity: 0.75, useGlobalLight: true, angle, distance: px(5), choke: px(0), size: px(5), antialiased: false, contour: linear, layerConceals: true };
    case 'innerShadow': return { ...base, blendMode: 'multiply', color: black, opacity: 0.75, useGlobalLight: true, angle, distance: px(5), choke: px(0), size: px(5), antialiased: false, contour: linear };
    case 'outerGlow': return { ...base, blendMode: 'screen', color: { r: 255, g: 255, b: 190 }, opacity: 0.75, technique: 'softer', choke: px(0), size: px(10), noise: 0, jitter: 0, range: 0.5, antialiased: false, contour: linear };
    case 'innerGlow': return { ...base, blendMode: 'screen', color: { r: 255, g: 255, b: 190 }, opacity: 0.75, technique: 'softer', source: 'edge', choke: px(0), size: px(10), noise: 0, jitter: 0, range: 0.5, antialiased: false, contour: linear };
    case 'bevel': return { ...base, style: 'inner bevel', technique: 'smooth', strength: 1, direction: 'up', size: px(7), soften: px(0), useGlobalLight: true, angle, altitude, highlightBlendMode: 'screen', highlightColor: white, highlightOpacity: 0.75, shadowBlendMode: 'multiply', shadowColor: black, shadowOpacity: 0.75, contour: linear, antialiasGloss: false, useShape: false, useTexture: false };
    case 'solidFill': return { ...base, blendMode: 'normal', color: { r: 255, g: 0, b: 0 }, opacity: 1 };
    case 'gradientOverlay': return { ...base, blendMode: 'normal', opacity: 1, gradient: solidGradient('Black, White', black, white), type: 'linear', angle: 90, scale: 1, reverse: false, dither: false, align: true, offset: { x: 0, y: 0 } };
    case 'satin': return { ...base, blendMode: 'multiply', color: black, opacity: 0.5, angle: 19, distance: px(11), size: px(14), antialiased: true, invert: true, contour: CONTOURS[1] };
    case 'stroke': return { ...base, size: px(3), position: 'outside', fillType: 'color', blendMode: 'normal', opacity: 1, color: black, overprint: false };
  }
}
