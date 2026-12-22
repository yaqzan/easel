// Layer styles: the dialog and its commands. Drawing lives in core/effects.
import type { CommandId } from '../../app/commandTable';
import { implement } from '../../app/commands';
import { openDialog } from '../../app/dialogs';
import type { Session } from '../../app/session';
import { notify, session } from '../../app/state';
import { lit, globalLight } from '../../core/effects/light';
import { activeLayer, activeLayers, findLayer, updateLayer, type Layer } from '../../core/model';
import { isBackground } from '../layers/ops';
import type { EffectKey } from './defaults';
import './effects.css';
import { layerStyleDialog, pageOf, styleOf, type Style } from './LayerStyle';

export { GradientChip, GradientEditor, gradientCss, gradientPresets, openGradientEditor } from './GradientEditor';

const BACKGROUND = 'The Background layer can\'t have a layer style. Use Layer > Layer from Background first.';
let copied: Style | null = null;

/** Open the Layer Style dialog. effectKey ("dropShadow", or "stroke.1" for the second stroke) picks the page and turns that effect on. */
export async function openLayerStyle(layerId: number, effectKey?: string): Promise<void> {
  const s = session.peek(), d = s?.committed.peek(), l = d && findLayer(d, layerId);
  if (!s || !d || !l) return;
  if (isBackground(d, l)) { notify(BACKGROUND); return; }
  const page = pageOf(effectKey);
  if (page && l.kind === 'adjustment') { notify(`"${l.name}" is an adjustment layer. It has no pixels for an effect to work on.`); return; }
  await openDialog(layerStyleDialog(s, layerId, page));
}
const open = (effect?: EffectKey) => (s: Session) => {
  const d = s.committed.peek(), l = activeLayer(d);
  if (!l || d.active.length !== 1) { notify(d.active.length > 1 ? 'Select a single layer first.' : 'Select a layer first.'); return; }
  return openLayerStyle(l.id, effect);
};
const COMMANDS: readonly (readonly [CommandId, EffectKey?])[] = [
  ['layer.style'], ['layer.dropShadow', 'dropShadow'], ['layer.innerShadow', 'innerShadow'], ['layer.outerGlow', 'outerGlow'], ['layer.innerGlow', 'innerGlow'],
  ['layer.stroke', 'stroke'], ['layer.colorOverlay', 'solidFill'], ['layer.gradientOverlay', 'gradientOverlay'], ['layer.bevel', 'bevel'],
];
for (const [id, effect] of COMMANDS) implement(id, open(effect));

implement('layer.copyStyle', s => {
  const l = activeLayer(s.committed.peek());
  if (!l) { notify('Select a layer first.'); return; }
  copied = styleOf(l);
  notify(`Copied the style of "${l.name}".`);
});
/** Change every selected layer that can take a style; one undo step. */
function restyle(s: Session, label: string, fn: (l: Layer) => Layer): void {
  const before = s.committed.peek(), all = activeLayers(before), ls = all.filter(l => !isBackground(before, l));
  if (!ls.length) { notify(all.length ? BACKGROUND : 'Select a layer first.'); return; }
  let d = before;
  for (const l of ls) d = updateLayer(d, l.id, fn);
  s.commit(label, d);
}
implement('layer.pasteStyle', {
  run: s => {
    const c = copied!, light = globalLight(s.committed.peek());
    restyle(s, 'Paste Layer Style', l => ({ ...l, opacity: c.opacity, fill: c.fill, blend: c.blend === 'pass through' && l.kind !== 'group' ? 'normal' : c.blend, effects: l.kind === 'adjustment' ? l.effects : lit(c.effects, light) }) as Layer);
  },
  enabled: () => copied !== null,
});
implement('layer.clearStyle', {
  run: s => restyle(s, 'Clear Layer Style', l => ({ ...l, effects: null, fill: 1 })),
  enabled: s => activeLayers(s.committed.value).some(l => l.effects !== null || l.fill < 1),
});
