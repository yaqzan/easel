import type { ComponentChildren, CSSProperties, TargetedPointerEvent } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { css } from '../core/color';
import { clamp } from '../core/geom';
import type { RGB } from '../core/model';
import { pickColor } from '../app/dialogs';

/** Shared controls. Every number/slider reports live through onInput; onCommit fires once at the end of an edit. */
type Kids = { children?: ComponentChildren };

export interface NumProps { value: number; onInput(v: number): void; onCommit?(v: number): void; /** Esc; without it the old value is put back through onInput and onCommit. */ onCancel?(): void; min?: number; max?: number; step?: number; unit?: string; label?: ComponentChildren; width?: number; disabled?: boolean; title?: string }
/** Number field. Arrow keys step (Shift = x10), Enter commits, drag the label to scrub like Photoshop. */
export function Num({ value, onInput, onCommit, onCancel, min = -Infinity, max = Infinity, step = 1, unit = '', label, width = 46, disabled, title }: NumProps) {
  const [text, setText] = useState<string | null>(null), old = useRef(value), escaped = useRef(false);
  const digits = step >= 1 ? 0 : Math.min(3, Math.ceil(-Math.log10(step)));
  const show = Number.isFinite(value) ? String(+value.toFixed(digits)) : '';
  const set = (v: number) => { const c = clamp(+(Math.round(v / step) * step).toFixed(digits), min, max); onInput(c); return c; };
  const scrub = (e: TargetedPointerEvent<HTMLElement>) => {
    if (disabled) return;
    e.preventDefault();
    const el = e.currentTarget, x0 = e.clientX, v0 = value; let v = v0;
    el.setPointerCapture(e.pointerId);
    el.onpointermove = m => { v = set(v0 + (m.clientX - x0) * step * (m.shiftKey ? 10 : 1)); };
    el.onpointerup = () => { el.onpointermove = el.onpointerup = null; if (v !== v0) onCommit?.(v); };
  };
  return (
    <span class="k-num" title={title}>
      {label != null && <span class="k-label k-scrub" onPointerDown={scrub}>{label}</span>}
      <input class="k-input" style={{ width }} disabled={disabled} inputMode="decimal" value={text ?? show + unit}
        onFocus={e => { setText(show); old.current = value; escaped.current = false; const t = e.currentTarget; requestAnimationFrame(() => { if (document.activeElement === t) t.select(); }); }}
        onInput={e => { const s = e.currentTarget.value; setText(s); const v = parseFloat(s); if (Number.isFinite(v)) onInput(clamp(v, min, max)); }}
        onBlur={() => {
          setText(null);
          if (!escaped.current) onCommit?.(clamp(value, min, max)); else if (onCancel) onCancel(); else { onInput(old.current); onCommit?.(old.current); }
        }}
        onKeyDown={e => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); setText(String(set(value + (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1)))); }
          else if (e.key === 'Enter') e.currentTarget.blur();
          // In a dialog Esc cancels the whole thing.
          else if (e.key === 'Escape' && !e.currentTarget.closest('[role=dialog]')) { escaped.current = true; e.currentTarget.blur(); }
        }} />
    </span>
  );
}
/** Label + slider + number, the row used in dialogs and the Properties panel. `track` styles the slider background (CSS). */
export function Slider(p: NumProps & { min: number; max: number; track?: string }) {
  const { value, onInput, onCommit, min, max, step = 1, disabled, track } = p;
  return (
    <div class="k-slider">
      <div class="k-slider-top"><span class="k-label">{p.label}</span><Num {...p} label={undefined} /></div>
      <input type="range" class={track ? 'k-range tracked' : 'k-range'} style={track ? { '--track': track } as CSSProperties : undefined} disabled={disabled} min={min} max={max} step={step} value={value}
        onInput={e => onInput(+e.currentTarget.value)} onChange={e => onCommit?.(+e.currentTarget.value)} />
    </div>
  );
}
export const Check = ({ checked, onChange, children, disabled, title }: Kids & { checked: boolean; onChange(v: boolean): void; disabled?: boolean; title?: string }) => (
  <label class="k-check" title={title}><input type="checkbox" checked={checked} disabled={disabled} onChange={e => onChange(e.currentTarget.checked)} />{children}</label>
);
export type Option<T extends string> = readonly [T, string] | null;
/** options: [value, label] pairs; null = separator. */
export function Sel<T extends string>({ value, options, onChange, label, width, disabled, title }: { value: T; options: readonly Option<T>[]; onChange(v: T): void; label?: string; width?: number; disabled?: boolean; title?: string }) {
  return (
    <label class="k-sel" title={title}>{label && <span class="k-label">{label}</span>}
      <select style={{ width }} value={value} disabled={disabled} onChange={e => { onChange(e.currentTarget.value as T); e.currentTarget.blur(); }}>
        {options.map((o, i) => (o ? <option key={o[0]} value={o[0]}>{o[1]}</option> : <option key={i} disabled>{'\u2500'.repeat(8)}</option>))}
      </select>
    </label>
  );
}
export const Btn = ({ children, onClick, primary, active, disabled, title, icon }: Kids & { onClick(e: MouseEvent): void; primary?: boolean; active?: boolean; disabled?: boolean; title?: string; icon?: string }) => (
  <button type="button" class={`k-btn${primary ? ' primary' : ''}${active ? ' active' : ''}${icon && !children ? ' icon' : ''}`} disabled={disabled} title={title} aria-label={title} onClick={e => { onClick(e); e.currentTarget.blur(); }}>
    {icon && <Icon svg={icon} />}{children}
  </button>
);
export const Icon = ({ svg, size = 16 }: { svg: string; size?: number }) => <span class="k-icon" style={{ width: size, height: size }} dangerouslySetInnerHTML={{ __html: svg }} />;
export const Row = ({ children, gap }: Kids & { gap?: number }) => <div class="k-row" style={gap != null ? { gap } : undefined}>{children}</div>;
export const Group = ({ title, children }: Kids & { title?: string }) => <fieldset class="k-group">{title && <legend>{title}</legend>}{children}</fieldset>;
/** Colour chip that opens the picker. onInput is live; onCommit gets the final colour (the original one if cancelled). */
export const Swatch = ({ color, onInput, onCommit, title, size = 22 }: { color: RGB; onInput(c: RGB): void; onCommit?(c: RGB): void; title?: string; size?: number }) => (
  <button type="button" class="k-swatch" title={title} style={{ background: css(color), width: size * 1.4, height: size }}
    onClick={async () => { const c = await pickColor(color, title, onInput); onInput(c ?? color); onCommit?.(c ?? color); }} />
);

/** Movable dialog frame. Enter = OK, Esc = Cancel. Leave out onOk for an info box. */
export function Dialog({ title, onOk, onCancel, okLabel = 'OK', okDisabled, children, width, side, modeless }: Kids & { title: string; onOk?(): void; onCancel(): void; okLabel?: string; okDisabled?: boolean; width?: number; /** Extra buttons under OK/Cancel. */ side?: ComponentChildren; /** No dimmer, so the canvas preview stays readable. */ modeless?: boolean }) {
  const ref = useRef<HTMLDivElement>(null), [pos, setPos] = useState({ x: 0, y: 0 });
  useEffect(() => {
    const el = ref.current!, was = document.activeElement as HTMLElement | null;
    (el.querySelector<HTMLElement>('[autofocus]') ?? el.querySelector<HTMLElement>('.k-dlg-body input:not([type=range]):not([type=checkbox])') ?? el).focus();
    // Back to the field that opened it (a dialog's, say); a panel button must not keep the keyboard.
    return () => { if (was?.closest('[role=dialog]') || was?.matches('textarea,[contenteditable]')) was.focus(); };
  }, []);
  const keys = (e: KeyboardEvent) => {
    const at = e.target as HTMLElement;
    if (e.key === 'Escape') { e.stopPropagation(); onCancel(); }
    else if (e.key === 'Tab') {
      // Tab goes round inside the dialog instead of wandering into the panels behind it.
      const all = [...ref.current!.querySelectorAll<HTMLElement>('input,select,textarea,button:not(.k-x),[tabindex="0"]')].filter(x => !(x as HTMLInputElement).disabled && x.offsetParent), i = all.indexOf(document.activeElement as HTMLElement);
      if (all.length && (i < 0 || (e.shiftKey ? i === 0 : i === all.length - 1))) { e.preventDefault(); all[e.shiftKey ? all.length - 1 : 0].focus(); }
    } else if (e.key === 'Enter' && onOk && !okDisabled && !at.matches('textarea,select') && !at.closest('.k-dlg-side,.k-x')) { e.preventDefault(); e.stopPropagation(); at.blur?.(); onOk(); }
  };
  // Clicking the canvas takes focus off the dialog; its keys keep working for the topmost one.
  const live = useRef(keys);
  live.current = keys;
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if (e.target === document.body && [...document.querySelectorAll('.k-dlg')].at(-1) === ref.current) live.current(e); };
    document.addEventListener('keydown', on);
    return () => document.removeEventListener('keydown', on);
  }, []);
  const drag = (e: TargetedPointerEvent<HTMLElement>) => {
    const t = e.currentTarget, x = e.clientX - pos.x, y = e.clientY - pos.y, r = t.getBoundingClientRect(), left = r.left - pos.x, top = r.top - pos.y;
    if ((e.target as HTMLElement).closest('button')) return;
    t.setPointerCapture(e.pointerId);
    t.onpointermove = m => setPos({ x: clamp(m.clientX - x, 80 - r.width - left, innerWidth - 80 - left), y: clamp(m.clientY - y, -top, innerHeight - r.height - top) });
    t.onpointerup = () => { t.onpointermove = t.onpointerup = null; };
  };
  return (
    <div class={`k-dlg-wrap${modeless ? ' modeless' : ''}`}>
      <div class="k-dlg" ref={ref} tabIndex={-1} role="dialog" aria-label={title} style={{ width, transform: `translate(${pos.x}px,${pos.y}px)` }} onKeyDown={keys}>
        <header onPointerDown={drag}><span>{title}</span><button type="button" class="k-x" aria-label="Close" onClick={onCancel}>&times;</button></header>
        <div class="k-dlg-main">
          <div class="k-dlg-body">{children}</div>
          <div class="k-dlg-side">{onOk && <Btn primary disabled={okDisabled} onClick={onOk}>{okLabel}</Btn>}<Btn onClick={onCancel}>{onOk ? 'Cancel' : 'Close'}</Btn>{side}</div>
        </div>
      </div>
    </div>
  );
}
