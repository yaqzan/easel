import { signal } from '@preact/signals';
import type { ComponentType } from 'preact';
import type { RGB } from '../core/model';

/**
 * Dialogs are plain components rendered over the workspace. open() resolves with whatever the
 * dialog passes to close(); Esc and the X resolve null. While any dialog is open, commands, panels
 * and canvas tools are off: the dialog works on the state it opened with. Panning and zooming still
 * work so previews can be inspected.
 */
export interface DialogProps<T> { close(result: T | null): void }
interface Entry { key: number; C: ComponentType<DialogProps<never>>; close(v: unknown): void }
export const dialogs = signal<readonly Entry[]>([]);
let n = 0;
export function openDialog<T>(C: ComponentType<DialogProps<T>>): Promise<T | null> {
  return new Promise(resolve => {
    const key = ++n;
    const close = (v: unknown) => { if (!dialogs.peek().some(d => d.key === key)) return; dialogs.value = dialogs.peek().filter(d => d.key !== key); resolve(v as T | null); };
    dialogs.value = [...dialogs.peek(), { key, C: C as unknown as Entry['C'], close }];
  });
}

type Picker = (initial: RGB, title?: string, onChange?: (c: RGB) => void) => Promise<RGB | null>;
let picker: Picker = async () => null;
export const providePicker = (p: Picker) => { picker = p; };
/** Full colour picker dialog. onChange fires live while the user drags. */
export const pickColor: Picker = (...a) => picker(...a);

/**
 * While a dialog like Levels is open, clicking the canvas can sample a colour instead of using the
 * current tool. Set to receive document coordinates; clear it on unmount.
 */
export const canvasPick = signal<((x: number, y: number, e: PointerEvent) => void) | null>(null);
