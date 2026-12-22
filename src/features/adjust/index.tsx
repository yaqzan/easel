import type { CommandId } from '../../app/commandTable';
import { implement } from '../../app/commands';
import type { Session } from '../../app/session';
import { notify } from '../../app/state';
import type { EditTarget } from '../../app/target';
import { defaultAdjustment } from '../../core/adjust';
import { type Adjustment, adjustLayer, nextName } from '../../core/model';
import { showPanel } from '../../ui/panels';
import { initial, openAdjust, openShadows } from './AdjustDialog';
import { TITLES } from './AdjustEditor';
import './adjust.css';
import { autoColor, autoContrast, autoTone } from './auto';
import { newFillLayer } from './fill';
import { computeHistogram } from './histogram';
import { applyNow } from './live';
import { placed } from './place';

export { AdjustEditor, TITLES as ADJUSTMENT_TITLES } from './AdjustEditor';
export { AdjustmentProperties } from './Properties';
export { editFillLayer, FillProperties } from './fill';
export { computeHistogram, Histogram, type HistogramData } from './histogram';

/** Layer command, dialog command, adjustment. */
const TYPES: readonly (readonly [CommandId, CommandId | null, Adjustment['type']])[] = [
  ['adjlayer.levels', 'adjust.levels', 'levels'], ['adjlayer.curves', 'adjust.curves', 'curves'], ['adjlayer.hueSat', 'adjust.hueSat', 'hue/saturation'],
  ['adjlayer.colorBalance', 'adjust.colorBalance', 'color balance'], ['adjlayer.blackWhite', 'adjust.blackWhite', 'black & white'], ['adjlayer.brightness', 'adjust.brightness', 'brightness/contrast'],
  ['adjlayer.exposure', 'adjust.exposure', 'exposure'], ['adjlayer.vibrance', 'adjust.vibrance', 'vibrance'], ['adjlayer.photoFilter', 'adjust.photoFilter', 'photo filter'],
  ['adjlayer.channelMixer', 'adjust.channelMixer', 'channel mixer'], ['adjlayer.selectiveColor', 'adjust.selectiveColor', 'selective color'], ['adjlayer.posterize', 'adjust.posterize', 'posterize'],
  ['adjlayer.threshold', 'adjust.threshold', 'threshold'], ['adjlayer.gradientMap', 'adjust.gradientMap', 'gradient map'], ['adjlayer.invert', null, 'invert'],
];

export function newAdjustmentLayer(s: Session, type: Adjustment['type']): void {
  const d = s.committed.peek(), title = TITLES[type];
  s.commit(`New ${title} Layer`, placed(d, adjustLayer(nextName(d, title), initial(type))));
  s.editMask.value = false;
  showPanel('properties');
}
for (const [layer, dialog, type] of TYPES) {
  implement(layer, s => newAdjustmentLayer(s, type));
  if (dialog) implement(dialog, s => openAdjust(s, type));
}

const now = (id: CommandId, label: string, pick: (t: EditTarget) => Adjustment | string) => implement(id, s => { const why = applyNow(s, label, pick); if (why) notify(why); });
now('adjust.invert', 'Invert', () => ({ type: 'invert' }));
now('adjust.desaturate', 'Desaturate', () => ({ ...defaultAdjustment('hue/saturation'), master: { hue: 0, saturation: -100, lightness: 0 } }));
now('adjust.autoTone', 'Auto Tone', t => autoTone(computeHistogram(t.image, t.selection)));
now('adjust.autoContrast', 'Auto Contrast', t => autoContrast(computeHistogram(t.image, t.selection)));
now('adjust.autoColor', 'Auto Color', t => autoColor(t.image, t.selection));

implement('adjust.shadowsHighlights', openShadows);
implement('filllayer.solid', s => newFillLayer(s, 'color'));
implement('filllayer.gradient', s => newFillLayer(s, 'gradient'));
