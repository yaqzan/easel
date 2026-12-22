import { signal } from '@preact/signals';
import type { ComponentType } from 'preact';
import type { Session } from './session';
import { notify, session } from './state';

/** A pointer sample in document space. x,y are fractional pixels; sx,sy are CSS px inside the stage. */
export interface ToolEvent { x: number; y: number; sx: number; sy: number; pressure: number; shift: boolean; alt: boolean; ctrl: boolean; button: number; clicks: number; raw: PointerEvent }

/** Maps document space to CSS pixels of the stage. `scale` = CSS px per document px. */
export interface ViewXform { scale: number; rot: number; w: number; h: number; toScreen(x: number, y: number): { x: number; y: number }; toDoc(sx: number, sy: number): { x: number; y: number } }

export interface Tool {
  id: string;
  name: string;
  /** Raw SVG markup: import x from 'lucide-static/icons/x.svg?raw'. */
  icon: string;
  /** Toolbar slot; tools with the same group share a button (flyout) and a hotkey letter (Shift+letter cycles). See toolSlots. */
  group: string;
  cursor?: string | ((s: Session) => string);
  /** Contents of the options bar. */
  Options?: ComponentType;
  activate?(s: Session): void;
  /** Called before switching tool or document. Must finish or cancel anything in progress. */
  deactivate?(s: Session): void;
  down?(e: ToolEvent, s: Session): void;
  /** While the button is held; called once per coalesced sample. */
  move?(e: ToolEvent, s: Session): void;
  up?(e: ToolEvent, s: Session): void;
  /** Pointer moved with no button down. */
  hover?(e: ToolEvent, s: Session): void;
  leave?(s: Session): void;
  /** Pointer capture lost or Esc during a drag. */
  cancel?(s: Session): void;
  /** Gets keys before global hotkeys. Return true when handled. */
  key?(e: KeyboardEvent, s: Session): boolean;
  /** Draw on the overlay canvas, in CSS px. */
  overlay?(g: CanvasRenderingContext2D, v: ViewXform, s: Session): void;
}

/** Toolbar order, top to bottom, with Photoshop's letters. A tool registers into a slot through `group`. */
export const toolSlots: readonly { group: string; key: string; gapAfter?: boolean }[] = [
  { group: 'move', key: 'V' }, { group: 'marquee', key: 'M' }, { group: 'lasso', key: 'L' }, { group: 'wand', key: 'W' }, { group: 'crop', key: 'C' }, { group: 'eyedropper', key: 'I', gapAfter: true },
  { group: 'heal', key: 'J' }, { group: 'brush', key: 'B' }, { group: 'stamp', key: 'S' }, { group: 'historybrush', key: 'Y' }, { group: 'eraser', key: 'E' }, { group: 'gradient', key: 'G' }, { group: 'blur', key: '' }, { group: 'dodge', key: 'O', gapAfter: true },
  { group: 'pen', key: 'P' }, { group: 'type', key: 'T' }, { group: 'pathselect', key: 'A' }, { group: 'shape', key: 'U', gapAfter: true },
  { group: 'hand', key: 'H' }, { group: 'rotate', key: 'R' }, { group: 'zoom', key: 'Z' },
];

const registry = new Map<string, Tool>();
export const registerTool = (t: Tool) => { registry.set(t.id, t); };
export const toolsIn = (group: string) => [...registry.values()].filter(t => t.group === group);
export const getTool = (id: string) => registry.get(id);

export const toolId = signal('move');
/** Last tool used in each slot. */
export const slotTool = signal<Record<string, string>>({});
/** Set while a key temporarily borrows another tool (Space = hand, Ctrl = move, Alt = eyedropper). */
export const borrowed = signal<string | null>(null);
export const currentTool = (): Tool | undefined => registry.get(borrowed.value ?? toolId.value);

export function selectTool(id: string): void {
  const t = registry.get(id);
  if (!t) return;
  const s = session.peek(), old = registry.get(toolId.peek());
  slotTool.value = { ...slotTool.peek(), [t.group]: id };
  if (old === t) return;
  if (s) old?.deactivate?.(s);
  toolId.value = id;
  if (s) t.activate?.(s);
}

/**
 * Something modal owns the canvas (free transform, crop box, text caret). While set, commands are
 * blocked unless `autoCommit`, in which case they commit first. Enter/Esc go to commit/cancel.
 */
export interface Modal { name: string; /** May take a while; the edit is in the document once it resolves. */ commit(): void | Promise<void>; cancel(): void; undo?(): void; autoCommit?: boolean; /** Replaces the options bar. */ Options?: ComponentType }
export const modal = signal<Modal | null>(null);
/** Ask before anything that can't happen during a modal: finishes one that auto-commits, otherwise says what has to be finished first. */
export function ready(): boolean {
  const m = modal.peek();
  if (!m) return true;
  if (m.autoCommit) { void m.commit(); return modal.peek() !== m; }
  notify(`Finish or cancel ${m.name} first (Enter or Esc).`);
  return false;
}

/** Bump to redraw the overlay canvas. */
export const overlayTick = signal(0);
export const redrawOverlay = () => { overlayTick.value = overlayTick.peek() + 1; };
type OverlayFn = (g: CanvasRenderingContext2D, v: ViewXform, s: Session) => void;
export const overlays: { order: number; draw: OverlayFn }[] = [];
/** Always-on overlay painter (marching ants, guides). Lower order draws first; tools draw at 50. */
export const registerOverlay = (order: number, draw: OverlayFn) => { overlays.push({ order, draw }); overlays.sort((a, b) => a.order - b.order); };
