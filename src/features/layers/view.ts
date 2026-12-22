import type { CommandId } from '../../app/commandTable';
import { implement } from '../../app/commands';
import { openDialog } from '../../app/dialogs';
import { computed, effect } from '@preact/signals';
import { bg, fg, notice, notify, screenMode, session, sessions, showExtras, showGrid, showGuides, showPanels, showRulers, snapping } from '../../app/state';
import { fit, zoomAt, zoomStep } from '../../app/view';
import { activeLayer, type RGB } from '../../core/model';
import { panelOpen, togglePanel, type PanelId } from '../../ui/panels';
import { switchTo } from '../../ui/documents';
import { AboutDialog, InstallDialog, KeysDialog } from '../../ui/Help';
import { askGuide } from './dialogs';

/** View, window, colour and help commands. */
implement('view.zoomIn', s => zoomStep(s, 1));
implement('view.zoomOut', s => zoomStep(s, -1));
implement('view.fit', fit);
implement('view.actual', s => zoomAt(s, 1));
implement('view.resetRotation', { run: s => { s.view.value = { ...s.view.peek(), rot: 0 }; }, enabled: s => s.view.value.rot !== 0 });
const toggle = (id: CommandId, sig: { value: boolean; peek(): boolean }) => implement(id, { run: () => { sig.value = !sig.peek(); }, checked: () => sig.value });
toggle('view.rulers', showRulers); toggle('view.grid', showGrid); toggle('view.guides', showGuides); toggle('view.extras', showExtras); toggle('view.snap', snapping);
implement('view.panels', { run: () => { showPanels.value = !showPanels.peek(); }, checked: () => !showPanels.value });
implement('view.screenMode', () => { screenMode.value = ((screenMode.peek() + 1) % 3) as 0 | 1 | 2; if (screenMode.peek() === 2) notify('Full screen mode. Press F or Esc to leave.'); else notice.value = null; });
implement('view.clearGuides', { run: s => { const d = s.committed.peek(); s.commit('Clear Guides', { ...d, guides: { x: [], y: [] } }); }, enabled: s => { const g = s.doc.value.guides; return g.x.length + g.y.length > 0; } });
implement('view.newGuide', async s => {
  const d = s.committed.peek(), g = await askGuide(d.width, d.height);
  if (!g) return;
  s.commit('New Guide', { ...s.committed.peek(), guides: { ...d.guides, [g.axis]: [...d.guides[g.axis], g.at] } });
  showGuides.value = true;
});
/** Real full screen. Locking the keyboard hands Ctrl+N, Ctrl+T, Ctrl+W and Esc to the page. */
implement('view.fullscreen', {
  run: async () => {
    if (document.fullscreenElement) return document.exitFullscreen();
    await document.documentElement.requestFullscreen();
    await (navigator as Navigator & { keyboard?: { lock?(): Promise<void> } }).keyboard?.lock?.();
  },
  checked: () => !!document.fullscreenElement,
});

implement('window.nextDoc', { run: s => { const l = sessions.peek(); switchTo(l[(l.indexOf(s) + 1) % l.length]); }, enabled: () => sessions.value.length > 1 });
const panel = (cmd: CommandId, id: PanelId) => implement(cmd, { run: () => togglePanel(id), checked: () => panelOpen(id) });
panel('window.color', 'color'); panel('window.layers', 'layers'); panel('window.properties', 'properties'); panel('window.history', 'history'); panel('window.navigator', 'navigator');

implement('color.swap', () => { const a = fg.peek(); fg.value = bg.peek(); bg.value = a; });
const BLACK: RGB = { r: 0, g: 0, b: 0 }, WHITE: RGB = { r: 255, g: 255, b: 255 };
/** What painting changes besides pixels, if anything. Adjustment and fill layers only have their mask. */
const maskTarget = computed(() => {
  const s = session.value, l = s && activeLayer(s.doc.value);
  return s?.quickMask.value ? 'quick' : l?.mask && (s!.editMask.value || l.kind === 'adjustment' || l.kind === 'fill') ? 'layer' : null;
});
/** The colours the picture had before D made them black and white for a mask. They come back with the picture, unless others were picked since. */
let kept: [RGB, RGB] | null = null;
effect(() => {
  if (maskTarget.value || !kept) return;
  if ([fg, bg].every(c => c.peek() === BLACK || c.peek() === WHITE)) [fg.value, bg.value] = kept;
  kept = null;
});
/** Black on white; on a layer mask it is the other way round, so X toggles hide and reveal. */
implement('color.reset', () => {
  const on = maskTarget.peek();
  if (on) kept ??= [fg.peek(), bg.peek()];
  fg.value = on === 'layer' ? WHITE : BLACK; bg.value = on === 'layer' ? BLACK : WHITE;
});

implement('help.keys', async () => { await openDialog(KeysDialog); });
implement('help.about', async () => { await openDialog(AboutDialog); });
implement('help.install', async () => { await openDialog(InstallDialog); });
