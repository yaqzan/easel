import type { ComponentType } from 'preact';
import { useRef } from 'preact/hooks';
import type { Adjustment, RGB } from '../../core/model';
import { CurvesEditor } from './CurvesEditor';
import { BalanceEditor, BlackWhiteEditor, BrightnessEditor, ExposureEditor, GradientMapEditor, HueEditor, InvertEditor, LookupEditor, MixerEditor, PhotoFilterEditor, PosterizeEditor, SelectiveEditor, ThresholdEditor, VibranceEditor } from './editors';
import type { HistogramData } from './histogram';
import { LevelsEditor } from './LevelsEditor';
import type { EditorProps } from './parts';

const EDITORS: { [T in Adjustment['type']]: ComponentType<EditorProps<Extract<Adjustment, { type: T }>>> } = {
  'brightness/contrast': BrightnessEditor, levels: LevelsEditor, curves: CurvesEditor, exposure: ExposureEditor, vibrance: VibranceEditor, 'hue/saturation': HueEditor, 'color balance': BalanceEditor, 'black & white': BlackWhiteEditor,
  'photo filter': PhotoFilterEditor, 'channel mixer': MixerEditor, 'color lookup': LookupEditor, invert: InvertEditor, posterize: PosterizeEditor, threshold: ThresholdEditor, 'gradient map': GradientMapEditor, 'selective color': SelectiveEditor,
};
export const TITLES: Record<Adjustment['type'], string> = {
  'brightness/contrast': 'Brightness/Contrast', levels: 'Levels', curves: 'Curves', exposure: 'Exposure', vibrance: 'Vibrance', 'hue/saturation': 'Hue/Saturation', 'color balance': 'Color Balance', 'black & white': 'Black & White',
  'photo filter': 'Photo Filter', 'channel mixer': 'Channel Mixer', 'color lookup': 'Color Lookup', invert: 'Invert', posterize: 'Posterize', threshold: 'Threshold', 'gradient map': 'Gradient Map', 'selective color': 'Selective Color',
};
export interface AdjustEditorProps {
  adj: Adjustment;
  /** Live, on every change. */
  onInput(a: Adjustment): void;
  /** Once at the end of each edit, with the final settings. */
  onCommit(a: Adjustment): void;
  histogram: HistogramData | null;
  /** The colour under a document point before the adjustment; without it the eyedroppers are hidden. */
  sample?(x: number, y: number): RGB | null;
}
/** Settings for any adjustment. Used by the Properties panel and by the dialogs. */
export function AdjustEditor({ adj, onInput, onCommit, histogram, sample }: AdjustEditorProps) {
  // Several changes can arrive before the next render, so edits build on the latest value, not the rendered one.
  const last = useRef(adj), seen = useRef(adj);
  if (seen.current !== adj) seen.current = last.current = adj;
  const E = EDITORS[adj.type] as ComponentType<EditorProps<Adjustment>>;
  return <div class="adj"><E adj={adj} hist={histogram} sample={sample} set={p => onInput((last.current = { ...last.current, ...p } as Adjustment))} commit={() => onCommit(last.current)} /></div>;
}
