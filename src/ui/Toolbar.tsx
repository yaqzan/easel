import arrows from 'lucide-static/icons/arrow-left-right.svg?raw';
import chevrons from 'lucide-static/icons/chevrons-left-right.svg?raw';
import monitor from 'lucide-static/icons/monitor.svg?raw';
import { useRef } from 'preact/hooks';
import { isChecked, run, shortcutLabel } from '../app/commands';
import type { CommandId } from '../app/commandTable';
import { dialogs, pickColor } from '../app/dialogs';
import { bg, fg, persisted, screenMode } from '../app/state';
import { getTool, ready, selectTool, slotTool, toolId, toolSlots, toolsIn } from '../app/tools';
import { css } from '../core/color';
import { Icon } from './kit';
import { openMenu } from './Menu';

export const twoColumns = persisted('toolbar2', false);

/** Pick a tool the way a click on its button does. A transform in progress has to be finished first. */
export function chooseTool(id: string): void {
  if (ready()) selectTool(id);
}

/** Hold a button, drag onto a tool in its flyout, let go: that picks it too. */
const dropOn = (e: PointerEvent) => document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('.menu-item')?.click();
/** Double-clicking these tools does something to the view straight away. */
const TWICE: Partial<Record<string, CommandId>> = { zoom: 'view.actual', hand: 'view.fit' };

function Slot({ group, letter }: { group: string; letter: string }) {
  const timer = useRef(0), held = useRef(false);
  const list = toolsIn(group), t = getTool(slotTool.value[group] ?? '') ?? list[0];
  if (!t) return null;
  const on = getTool(toolId.value)?.group === group;
  const flyout = (el: Element) => {
    const b = el.getBoundingClientRect();
    openMenu(list.map(x => ({ label: x.name, icon: x.icon, keys: letter, checked: x.id === toolId.peek(), run: () => chooseTool(x.id) })), { x: b.right + 2, y: b.top });
  };
  return (
    <button type="button" class={`tool${on ? ' active' : ''}`} title={letter ? `${t.name} (${letter})` : t.name} aria-label={t.name} data-group={group}
      onPointerDown={e => { if (e.button) return; held.current = false; const el = e.currentTarget; if (list.length > 1) timer.current = setTimeout(() => { held.current = true; flyout(el); addEventListener('pointerup', dropOn, { once: true, capture: true }); }, 300) as unknown as number; }}
      onPointerUp={e => { clearTimeout(timer.current); if (!e.button && !held.current) chooseTool(t.id); }} onPointerLeave={() => clearTimeout(timer.current)} onDblClick={() => { const id = TWICE[group]; if (id) void run(id); }}
      onContextMenu={e => { e.preventDefault(); if (list.length > 1) flyout(e.currentTarget); }}>
      <Icon svg={t.icon} size={18} />{list.length > 1 && <i class="corner" />}
    </button>
  );
}

const pick = async (which: typeof fg, title: string) => { const was = which.peek(); which.value = await pickColor(was, title) ?? was; };
export function Colors() {
  return (
    <div class="colors">
      <button type="button" class="mini reset" title="Default Colors (D)" aria-label="Default Colors" onClick={() => void run('color.reset')}><i /><i /></button>
      <button type="button" class="mini swap" title="Swap Colors (X)" aria-label="Swap Colors" onClick={() => void run('color.swap')}><Icon svg={arrows} size={12} /></button>
      <button type="button" class="chip bg" title="Background color" aria-label="Background color" style={{ background: css(bg.value) }} onClick={() => void pick(bg, 'Color Picker (Background Color)')} />
      <button type="button" class="chip fg" title="Foreground color" aria-label="Foreground color" style={{ background: css(fg.value) }} onClick={() => void pick(fg, 'Color Picker (Foreground Color)')} />
    </div>
  );
}
export function Toolbar() {
  const mask = isChecked('select.quickMask'), modes = ['Standard Screen Mode', 'Full Screen with Panels', 'Full Screen'];
  return (
    <div class={`toolbar${twoColumns.value ? ' two' : ''}`} role="toolbar" aria-label="Tools" inert={dialogs.value.length > 0}>
      <button type="button" class="expand" title="One or two columns" aria-label="One or two columns" onClick={() => { twoColumns.value = !twoColumns.peek(); }}><Icon svg={chevrons} size={11} /></button>
      <div class="tools">
        {toolSlots.map(s => [<Slot key={s.group} group={s.group} letter={s.key} />, s.gapAfter && <hr key={`${s.group}-gap`} />])}
      </div>
      <Colors />
      <div class="modes">
        <button type="button" class={`tool qm${mask ? ' active' : ''}`} title="Edit in Quick Mask Mode (Q)" aria-label="Edit in Quick Mask Mode" onClick={() => void run('select.quickMask')}><i class="qm-icon" /></button>
        <button type="button" class="tool" title={`Screen Mode (${shortcutLabel('view.screenMode')})`} aria-label="Screen Mode"
          onClick={() => void run('view.screenMode')} onContextMenu={e => { e.preventDefault(); openMenu(modes.map((label, i) => ({ label, keys: 'F', checked: screenMode.peek() === i, run: () => { screenMode.value = i as 0 | 1 | 2; } })), e.currentTarget); }}><Icon svg={monitor} size={17} /></button>
      </div>
    </div>
  );
}
