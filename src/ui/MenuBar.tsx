import { useState } from 'preact/hooks';
import { implemented } from '../app/commands';
import { MENUS } from '../app/commandTable';
import { session, sessions } from '../app/state';
import { switchTo } from './documents';
import { commandEntries, MenuList, useMenuKeys, type Entries } from './Menu';

/** File, Edit, Image... Click opens, hovering switches, arrows walk. */
export function MenuBar() {
  const [open, setOpen] = useState<{ i: number; x: number; y: number; key: boolean } | null>(null);
  const show = (i: number, key = false) => {
    const b = document.querySelectorAll('.menubar-item')[i].getBoundingClientRect();
    setOpen({ i, x: b.left, y: b.bottom, key });
  };
  useMenuKeys(0, open && (e => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return false;
    show((open.i + (e.key === 'ArrowRight' ? 1 : -1) + MENUS.length) % MENUS.length, true);
    return true;
  }));
  const items = (i: number): Entries => {
    const base = commandEntries(MENUS[i][1].filter(x => typeof x !== 'string' || implemented(x)));
    return MENUS[i][0] === 'Window' && sessions.value.length ? [...base, null, ...sessions.value.map(s => ({ label: s.name.value, checked: s === session.value, run: () => { switchTo(s); } }))] : base;
  };
  return (
    <div class="menubar" role="menubar">
      <span class="logo" aria-hidden="true"><i /><i /><i /></span>
      {MENUS.map(([name], i) => (
        <button key={name} type="button" class={`menubar-item${open?.i === i ? ' open' : ''}`} onPointerDown={e => { if (e.button === 0) { if (open) setOpen(null); else show(i); } }} onPointerEnter={() => open && open.i !== i && show(i)}>{name}</button>
      ))}
      {open && <><div class="menu-back" onPointerDown={() => setOpen(null)} /><MenuList key={open.i} items={items(open.i)} x={open.x} y={open.y} first={open.key} onClose={() => setOpen(null)} /></>}
    </div>
  );
}
