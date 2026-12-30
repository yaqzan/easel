import { promptFill } from '../app/state';
import { takesSaves } from '../app/gateway';
import { signal } from '@preact/signals';
import { useState } from 'preact/hooks';
import { fallbackKeys, MENUS, TABLE, type CommandId, type MenuItem } from '../app/commandTable';
import { implemented } from '../app/commands';
import type { DialogProps } from '../app/dialogs';
import { toolSlots, toolsIn } from '../app/tools';
import { Btn, Dialog } from './kit';

/** Everything on the keyboard, from the same tables the app runs on. */
const EXTRA: readonly (readonly [string, string])[] = [
  ['Next tool in the group', 'Shift+tool letter'], ['Hand tool while held', 'Space'], ['Zoom tool while held', 'Ctrl+Space'], ['Move tool while held', 'Ctrl'], ['Eyedropper while held (painting tools)', 'Alt'],
  ['Brush smaller / larger', '[  ]'], ['Brush softer / harder', 'Shift+[  Shift+]'], ['Tool or layer opacity 10% to 100%', '1 ... 9, 0'], ['Layer fill opacity', 'Shift+1 ... 0'],
  ['Next / previous blend mode', 'Shift+=  Shift+-'], ['Blend mode of the layer or brush (N Normal, M Multiply, S Screen, O Overlay...)', 'Alt+Shift+letter'], ['Zoom at the pointer', 'Wheel'], ['Scroll up and down', 'Alt+wheel'], ['Scroll sideways', 'Shift+wheel'], ['Pan', 'Middle button drag'], ['Free Transform: width and height separately', 'Ctrl+drag a handle'], ['Free Transform: from the centre', 'Alt+drag a handle'], ['Free Transform: bend', 'Ctrl+Shift+drag a handle'], ['Commit / cancel', 'Enter  Esc'],
];
type Line = readonly [string, string];
const commandLines = (items: readonly MenuItem[]): Line[] => items.flatMap(i => (i === null ? [] : typeof i === 'string' ? line(i) : commandLines(i[1])));
const line = (id: CommandId): Line[] => { if (!implemented(id)) return []; const k = [...((TABLE[id] as { keys?: string[] }).keys ?? []), ...(fallbackKeys[id] ?? [])]; return k.length ? [[TABLE[id].label.replace(/\.\.\.$/, ''), k.join('  ')]] : []; };

export function KeysDialog({ close }: DialogProps<void>) {
  const [q, setQ] = useState('');
  const inMenus = new Set<string>(), scan = (items: readonly MenuItem[]): void => items.forEach(i => (i === null ? 0 : typeof i === 'string' ? inMenus.add(i) : scan(i[1])));
  MENUS.forEach(m => scan(m[1]));
  const groups: [string, Line[]][] = [
    ['Tools', toolSlots.filter(s => s.key).flatMap(s => toolsIn(s.group).map(t => [t.name, s.key] as const))],
    ['While working', [...EXTRA]],
    ...MENUS.map(([name, items]) => [name, commandLines(items)] as [string, Line[]]),
    ['Other', (Object.keys(TABLE) as CommandId[]).filter(id => !inMenus.has(id)).flatMap(line)],
  ];
  const words = q.toLowerCase().split(/\s+/).filter(Boolean), hit = (g: string, l: Line) => words.every(w => `${g} ${l[0]} ${l[1]}`.toLowerCase().includes(w));
  const shown = groups.map(([g, ls]) => [g, ls.filter(l => hit(g, l))] as const).filter(g => g[1].length);
  return (
    <Dialog title="Keyboard Shortcuts" width={760} onCancel={() => close(null)}>
      <input type="search" class="keys-find" autofocus placeholder="Search shortcuts" value={q} onInput={e => setQ(e.currentTarget.value)} />
      <div class="keys">
        <div class="cols">{shown.map(([g, ls]) => <section key={g}><h3>{g}</h3>{ls.map((l, i) => <div key={i}><span>{l[0]}</span><kbd>{l[1]}</kbd></div>)}</section>)}</div>
        {!shown.length && <p class="dlg-text">Nothing matches "{q}".</p>}
      </div>
    </Dialog>
  );
}

export const AboutDialog = ({ close }: DialogProps<void>) => (
  <Dialog title="About Easel" width={420} onCancel={() => close(null)}>
    <p class="dlg-text"><b>Easel</b> is a layered photo editor that runs in the browser. It opens and saves PSD files, and all the work happens on this computer. {takesSaves() ? 'What you save goes to the app this editor belongs to.' : 'Files are never uploaded.'}{promptFill.value && ' Fill with a Prompt hands the area around your selection, and a reference photo if you pick one, to the image model running beside Easel.'}</p>
    <p class="dlg-text dim">Press F1 for every keyboard shortcut. <a href="licenses.txt" target="_blank" rel="noreferrer">Open source licences</a></p>
  </Dialog>
);

interface InstallPrompt extends Event { prompt(): Promise<{ outcome: string }> }
const offer = signal<InstallPrompt | null>(null);
addEventListener('beforeinstallprompt', e => { e.preventDefault(); offer.value = e as InstallPrompt; });
addEventListener('appinstalled', () => { offer.value = null; });
export function InstallDialog({ close }: DialogProps<void>) {
  const p = offer.value, standalone = matchMedia('(display-mode: standalone), (display-mode: window-controls-overlay)').matches;
  return (
    <Dialog title="Install as App" width={460} onCancel={() => close(null)}
      side={p && <Btn primary onClick={async () => { await p.prompt(); offer.value = null; close(null); }}>Install</Btn>}>
      {standalone ? <p class="dlg-text">Easel is already running in its own window, so all the shortcuts work.</p> : <>
        <p class="dlg-text">A browser tab keeps Ctrl+N, Ctrl+T, Ctrl+W and Ctrl+Tab for itself. In its own window Easel gets them too, opens full size without the address bar and has its own icon.</p>
        <p class="dlg-text">{p ? 'Click Install to add it.' : 'In Chrome or Edge, open the browser menu and choose Install Easel (it may be under "Save and share" or "Apps").'}</p>
        <p class="dlg-text dim">Until then use Alt+N, Alt+T, Alt+W and Ctrl+` instead, or press F11 for full screen, which has all the shortcuts as well.</p>
      </>}
    </Dialog>
  );
}
