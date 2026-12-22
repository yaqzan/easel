import { batch, computed, signal, type ReadonlySignal } from '@preact/signals';
import type { Doc, Layer } from '../core/model';
import { hasPixels, newId } from '../core/model';
import type { TileImage } from '../core/tiles';
import { sessions } from './state';

export interface HistoryEntry { id: number; label: string; doc: Doc; /** New pixels compared with the step before. */ bytes: number; /** The layer's mask was the paint target when this state was left. */ mask?: boolean }
/** cx,cy = document point at the centre of the stage. zoom 1 = one document pixel per DEVICE pixel. rot in radians. */
export interface View { zoom: number; cx: number; cy: number; rot: number }

const MAX_STEPS = 60;
/** Undo memory shared by every open document. */
const MAX_BYTES = 1.2e9;
/** Commits sharing a key only merge while they follow each other this closely. */
const COALESCE_MS = 1000;

/** One open document: its undo history, view and file link. */
export class Session {
  readonly id = newId();
  readonly name = signal('Untitled-1');
  readonly history = signal<readonly HistoryEntry[]>([]);
  readonly index = signal(0);
  private readonly transient = signal<{ doc: Doc; panels: Doc } | null>(null);
  /** What to show and edit: the in-progress preview if there is one, else the current history state. */
  readonly doc: ReadonlySignal<Doc> = computed(() => this.transient.value?.doc ?? this.history.value[this.index.value].doc);
  /** What the panels list: the same, unless a preview is built from stand-in layers. */
  readonly panels: ReadonlySignal<Doc> = computed(() => this.transient.value?.panels ?? this.doc.value);
  /** The last committed state, ignoring previews. */
  readonly committed: ReadonlySignal<Doc> = computed(() => this.history.value[this.index.value].doc);
  readonly view = signal<View>({ zoom: 1, cx: 0, cy: 0, rot: 0 });
  /** Painting edits the selection, shown as a red overlay. */
  readonly quickMask = signal(false);
  /** Painting edits the active layer's mask (its mask thumbnail is selected). */
  readonly editMask = signal(false);
  /** Layer id whose mask is shown alone on the canvas (Alt-click a mask thumbnail). */
  readonly soloMask = signal<number | null>(null);
  /** The active layer's mask is shown as a red overlay. */
  readonly redMask = signal(false);
  readonly saved = signal<Doc | null>(null);
  readonly dirty = computed(() => {
    const s = this.saved.value, d = this.committed.value;
    return !s || s.layers !== d.layers || s.width !== d.width || s.height !== d.height || s.guides !== d.guides || s.ppi !== d.ppi || s.path !== d.path;
  });
  /** Where Ctrl+S writes, once known. */
  file: FileSystemFileHandle | null = null;
  /** History state the History Brush paints from. */
  readonly brushSource = signal<Doc>(null!);
  /** For Select > Reselect. */
  lastSelection: TileImage | null = null;

  constructor(name: string, doc: Doc, openLabel = 'Open', clean = true) {
    this.name.value = name;
    this.history.value = [{ id: newId(), label: openLabel, doc, bytes: 0 }];
    this.brushSource.value = doc;
    if (clean) this.saved.value = doc;
    this.view.value = { zoom: 1, cx: doc.width / 2, cy: doc.height / 2, rot: 0 };
  }

  /** Add an undo step. With `coalesce`, commits sharing the key in quick succession replace each other. */
  commit(label: string, doc: Doc, coalesce?: string): void {
    this.transient.value = null;
    const cur = this.committed.value;
    if (doc === cur) return;
    if (cur.selection && !doc.selection) this.lastSelection = cur.selection;
    const h = this.left().slice(0, this.index.value + 1), now = performance.now();
    const tag = coalesce ? `${label}\u0000${coalesce}` : '';
    if (tag && h.length > 1 && this.last.tag === tag && now - this.last.at < COALESCE_MS) h.pop();
    this.last = { tag, at: now };
    h.push({ id: newId(), label, doc, bytes: addedBytes(h[h.length - 1].doc, doc) });
    // One batch: nothing may look up a step by an index that belongs to the list before or after.
    batch(() => { this.history.value = h; this.index.value = h.length - 1; });
    trim(this);
  }
  private last = { tag: '', at: 0 };
  /** The history with the paint target noted on the state being left, so coming back targets it again. */
  private left(): HistoryEntry[] { const h = this.history.value.slice(), i = this.index.value; h[i] = { ...h[i], mask: this.editMask.value }; return h; }
  /** Make the last two steps one. */
  join(): void {
    const h = this.history.value.slice(), i = this.index.value;
    h[i] = { ...h[i], bytes: h[i].bytes + h[i - 1].bytes };
    batch(() => { this.history.value = [...h.slice(0, i - 1), ...h.slice(i)]; this.index.value = i - 1; });
  }
  /** Drop the oldest step, or the last redo when only one undo is left. Needs more than two states. Returns the bytes it held. */
  forget(): number {
    const h = this.history.value, i = this.index.value, old = i > 1;
    // The state after the oldest one becomes the new start, so its pixels are what undo no longer has to keep.
    batch(() => { this.history.value = old ? h.slice(1) : h.slice(0, -1); if (old) this.index.value = i - 1; });
    return old ? h[1].bytes : h[h.length - 1].bytes;
  }

  /** Show a document state without adding history. Pass null to drop it. */
  preview(doc: Doc | null, panels = doc): void { this.transient.value = doc && { doc, panels: panels! }; }
  get previewing(): boolean { return this.transient.peek() !== null; }

  /** Change the current state in place: layer selection, group open/closed, visibility. No undo step. */
  amend(doc: Doc): void {
    const h = this.history.value.slice(), i = this.index.value;
    h[i] = { ...h[i], doc };
    this.history.value = h;
  }
  setActive(ids: readonly number[]): void {
    if (ids.length !== 1 || ids[0] !== this.committed.value.active[0]) this.editMask.value = this.redMask.value = false;
    this.amend({ ...this.committed.value, active: ids });
  }

  undo(): void { this.jump(this.index.value - 1); }
  redo(): void { this.jump(this.index.value + 1); }
  jump(i: number): void {
    this.last.tag = '';
    batch(() => {
      this.transient.value = null;
      if (i < 0 || i >= this.history.value.length) return;
      const h = this.history.value = this.left();
      this.index.value = i;
      this.editMask.value = h[i].mask ?? this.editMask.value;
    });
  }
  markSaved(): void { this.saved.value = this.committed.value; }
}

/** Keep undo within its limits. Documents in the background give up their oldest steps first; everyone keeps one undo. */
function trim(front: Session): void {
  const all = [...sessions.peek().filter(s => s !== front), front];
  let total = all.reduce((n, s) => n + s.history.peek().slice(1).reduce((m, e) => m + e.bytes, 0), 0);
  for (const s of all) for (let n = s.history.peek().length; n > 2 && (n > MAX_STEPS || total > MAX_BYTES); n--) total -= s.forget();
}
function addedBytes(prev: Doc, next: Doc): number {
  const seen = new Set<unknown>();
  const visit = (d: Doc, f: (im: TileImage) => void) => {
    if (d.selection) f(d.selection);
    const go = (ls: readonly Layer[]) => { for (const l of ls) { if (l.mask) f(l.mask.image); if (l.kind === 'group') go(l.children); else if (hasPixels(l)) f(l.image); } };
    go(d.layers);
  };
  visit(prev, im => { for (const t of im.tiles.values()) seen.add(t); });
  let n = 0;
  visit(next, im => { for (const t of im.tiles.values()) if (!seen.has(t)) { seen.add(t); n += t.length; } });
  return n;
}
