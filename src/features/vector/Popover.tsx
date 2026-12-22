import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { dialogs } from '../../app/dialogs';

/** A button with a floating panel under it. The panel stays open until a click elsewhere or Esc. */
export function Popover({ label, title, class: cls = '', width, children, onOpen }: { label: ComponentChildren; title?: string; class?: string; width?: number; children(close: () => void): ComponentChildren; onOpen?(): void }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null), box = useRef<HTMLSpanElement>(null), panel = useRef<HTMLDivElement>(null);
  const open = !!at, close = () => setAt(null);
  useEffect(() => {
    if (!open) return;
    // Dialogs opened from inside (the colour picker) don't count as elsewhere.
    const away = (e: PointerEvent) => { const t = e.target as Element; if (!box.current?.contains(t) && !t.closest('[role=dialog]')) close(); };
    // Heard before everything else, or Esc would also end what is going on underneath. A dialog or a panel opened from inside closes first.
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !dialogs.peek().length && !panel.current?.querySelector('.v-panel')) { e.preventDefault(); e.stopImmediatePropagation(); close(); } };
    addEventListener('pointerdown', away, true); addEventListener('keydown', esc, true);
    return () => { removeEventListener('pointerdown', away, true); removeEventListener('keydown', esc, true); };
  }, [open]);
  useLayoutEffect(() => {
    if (!at || !panel.current) return;
    const r = panel.current.getBoundingClientRect(), x = Math.max(4, Math.min(at.x, innerWidth - r.width - 4)), y = Math.max(4, Math.min(at.y, innerHeight - r.height - 4));
    if (x !== at.x || y !== at.y) setAt({ x, y });
  }, [at]);
  return (
    <span class="v-pop" ref={box}>
      <button type="button" class={`k-btn ${cls}${open ? ' active' : ''}`} title={title} aria-label={title} aria-expanded={open}
        onClick={() => { if (open) { close(); return; } const b = box.current!.getBoundingClientRect(); onOpen?.(); setAt({ x: b.left, y: b.bottom + 3 }); }}>{label}</button>
      {at && <div class="v-panel" ref={panel} style={{ left: at.x, top: at.y, width }}>{children(close)}</div>}
    </span>
  );
}
