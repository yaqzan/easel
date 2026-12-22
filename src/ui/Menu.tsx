import { signal } from '@preact/signals';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { isChecked, isEnabled, run, shortcutLabel } from '../app/commands';
import { TABLE, type MenuItem } from '../app/commandTable';
import { Icon } from './kit';

/** Menus: the menu bar's, context menus and tool flyouts share this list. */
export interface MenuEntry { label: string; keys?: string; icon?: string; /** Colour dot. */ dot?: string; checked?: boolean; disabled?: boolean; run?(): void; sub?(): Entries }
export type Entries = readonly (MenuEntry | null)[];

export const popup = signal<{ items: Entries; x: number; y: number; n: number } | null>(null);
let n = 0;
/** Open a menu at a point, or hanging from an element (above it when there is no room below). */
export function openMenu(items: Entries, at: Element | { x: number; y: number }): void {
  const b = at instanceof Element ? at.getBoundingClientRect() : null;
  popup.value = { items, n: ++n, x: b ? b.left : (at as { x: number }).x, y: b ? b.bottom : (at as { y: number }).y };
}
export const closeMenu = () => { popup.value = null; };

export const commandEntries = (items: readonly MenuItem[]): Entries => items.map(i => {
  if (i === null) return null;
  if (typeof i !== 'string') return { label: i[0], sub: () => commandEntries(i[1]), disabled: !anyEnabled(i[1]) };
  return { label: TABLE[i].label, keys: shortcutLabel(i), checked: isChecked(i), disabled: !isEnabled(i), run: () => void run(i) };
});
const anyEnabled = (items: readonly MenuItem[]): boolean => items.some(i => i !== null && (typeof i === 'string' ? isEnabled(i) : anyEnabled(i[1])));

/** Keys go to the innermost open menu; a menu that doesn't want one passes it outwards. */
const stack: { depth: number; fn(e: KeyboardEvent): boolean }[] = [];
addEventListener('keydown', e => {
  if (!stack.length) return;
  for (let i = stack.length - 1; i >= 0; i--) if (stack[i].fn(e)) break;
  e.preventDefault(); e.stopImmediatePropagation();
}, true);
export function useMenuKeys(depth: number, fn: ((e: KeyboardEvent) => boolean) | null): void {
  const ref = useRef(fn); ref.current = fn;
  const on = !!fn;
  useLayoutEffect(() => {
    if (!on) return;
    const h = { depth, fn: (e: KeyboardEvent) => ref.current?.(e) ?? false };
    stack.push(h); stack.sort((a, b) => a.depth - b.depth);
    return () => { stack.splice(stack.indexOf(h), 1); };
  }, [on]);
}

export function MenuList({ items, x, y, onClose, onEnter, parent, first, depth = 1 }: { items: Entries; x: number; y: number; onClose(): void; onEnter?(): void; /** Rect of the row this submenu hangs from. */ parent?: DOMRect; /** Highlight the first row (opened by keyboard). */ first?: boolean; depth?: number }) {
  const ref = useRef<HTMLDivElement>(null), timer = useRef(0);
  const usable = (i: number) => !!items[i] && !items[i]!.disabled;
  const next = (from: number, dir: number) => { for (let k = 1; k <= items.length; k++) { const i = (from + dir * k + items.length * k) % items.length; if (usable(i)) return i; } return -1; };
  const [sel, setSel] = useState(first ? next(-1, 1) : -1), [open, setOpen] = useState<{ i: number; key: boolean } | null>(null), [pos, setPos] = useState({ x, y });
  useLayoutEffect(() => {
    const r = ref.current!.getBoundingClientRect(), w = innerWidth, h = innerHeight;
    setPos({ x: x + r.width > w - 4 ? Math.max(4, parent ? parent.left - r.width + 2 : w - r.width - 4) : x, y: Math.max(4, Math.min(y, h - r.height - 4)) });
  }, [x, y]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const go = (i: number, key = false) => {
    const it = items[i];
    if (!it || it.disabled) return;
    if (it.sub) { setSel(i); setOpen({ i, key }); return; }
    onClose(); it.run?.();
  };
  useMenuKeys(depth, e => {
    if (e.key === 'ArrowDown') { setOpen(null); setSel(next(sel, 1)); }
    else if (e.key === 'ArrowUp') { setOpen(null); setSel(next(sel < 0 ? 0 : sel, -1)); }
    else if (e.key === 'ArrowRight') { if (open || !items[sel]?.sub) return false; setOpen({ i: sel, key: true }); }
    else if (e.key === 'ArrowLeft') return false;
    else if (e.key === 'Enter' || e.key === ' ') go(sel, true);
    else if (e.key === 'Escape' || e.key === 'F10') onClose();
    else if (e.key.length === 1 && !e.ctrlKey) {
      const k = e.key.toLowerCase(), hits = items.map((it, i) => (it && !it.disabled && it.label.toLowerCase().startsWith(k) ? i : -1)).filter(i => i >= 0);
      if (hits.length === 1) go(hits[0], true); else if (hits.length) setSel(hits.find(i => i > sel) ?? hits[0]);
    }
    return true;
  });
  const row = (i: number) => ref.current!.children[i].getBoundingClientRect();
  return (
    <>
      <div class="menu" role="menu" ref={ref} style={{ left: pos.x, top: pos.y }} onPointerEnter={onEnter} onContextMenu={e => e.preventDefault()}>
        {items.map((it, i) => (it === null ? <hr key={i} /> : (
          <div key={i} role="menuitem" aria-disabled={it.disabled} class={`menu-item${sel === i ? ' sel' : ''}${it.disabled ? ' off' : ''}`}
            onPointerEnter={() => { setSel(i); clearTimeout(timer.current); timer.current = setTimeout(() => setOpen(it.sub && !it.disabled ? { i, key: false } : null), open ? 300 : 60) as unknown as number; }}
            onClick={() => go(i)}>
            <span class="menu-tick">{it.checked ? '\u2713' : ''}</span>
            {it.icon && <Icon svg={it.icon} />}{it.dot != null && <i class="menu-dot" style={{ background: it.dot }} />}
            <span class="menu-label">{it.label}</span><span class="menu-keys">{it.keys}</span>{it.sub && <span class="menu-arrow">{'\u25b8'}</span>}
          </div>
        )))}
      </div>
      {open && items[open.i]?.sub && <Sub key={open.i} items={items[open.i]!.sub!()} rect={row(open.i)} first={open.key} depth={depth + 1} onClose={onClose} onBack={() => setOpen(null)}
        // The way there may cross other rows; arriving settles it.
        onEnter={() => { clearTimeout(timer.current); setSel(open.i); }} />}
    </>
  );
}
function Sub({ items, rect, first, depth, onClose, onEnter, onBack }: { depth: number; onEnter(): void; items: Entries; rect: DOMRect; first: boolean; onClose(): void; onBack(): void }) {
  useMenuKeys(depth, e => { if (e.key !== 'ArrowLeft') return false; onBack(); return true; });
  return <MenuList items={items} x={rect.right - 2} y={rect.top - 5} parent={rect} first={first} depth={depth + 1} onClose={onClose} onEnter={onEnter} />;
}
export function Popup() {
  const p = popup.value;
  return p && <><div class="menu-back" onPointerDown={closeMenu} onContextMenu={e => { e.preventDefault(); closeMenu(); }} /><MenuList key={p.n} items={p.items} x={p.x} y={p.y} onClose={closeMenu} /></>;
}
