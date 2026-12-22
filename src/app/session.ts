import { computed, signal, type ReadonlySignal } from '@preact/signals';
import type { Doc, Layer } from '../core/model';
import { hasPixels, newId } from '../core/model';
import type { TileImage } from '../core/tiles';

export interface HistoryEntry { id: number; label: string; doc: Doc; bytes: number }
/** cx,cy = document point at the centre of the stage. zoom 1 = one document pixel per DEVICE pixel. rot in radians. */
export interface View { zoom: number; cx: number; cy: number; rot: number }

const MAX_STEPS = 60;
const MAX_BYTES = 1.2e9;

/** One open document: its undo history, view and file link. */
export class Session {
  readonly id = newId();
  readonly name = signal('Untitled-1');
  readonly history = signal<readonly HistoryEntry[]>([]);
  readonly index = signal(0);
  private readonly transient = signal<Doc | null>(null);
  /** What to show and edit: the in-progress preview if there is one, else the current history state. */
  readonly doc: ReadonlySignal<Doc> = computed(() => this.transient.value ?? this.history.value[this.index.value].doc);
  /** The last committed state, ignoring previews. */
  readonly committed: ReadonlySignal<Doc> = computed(() => this.history.value[this.index.value].doc);
  readonly view = signal<View>({ zoom: 1, cx: 0, cy: 0, rot: 0 });
  /** Painting edits the selection, shown as a red overlay. */
  readonly quickMask = signal(false);
  /** Painting edits the active layer's mask (its mask thumbnail is selected). */
  readonly editMask = signal(false);
  /** Layer id whose mask is shown alone on the canvas (Alt-click a mask thumbnail). */
  readonly soloMask = signal<number | null>(null);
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

  /** Add an undo step. With `coalesce`, consecutive commits sharing the key replace each other. */
  commit(label: string, doc: Doc, coalesce?: string): void {
    this.transient.value = null;
    const cur = this.committed.value;
    if (doc === cur) return;
    if (cur.selection && !doc.selection) this.lastSelection = cur.selection;
    let h = this.history.value.slice(0, this.index.value + 1);
    const tag = coalesce ? `${label}\u0000${coalesce}` : '';
    if (tag && h.length > 1 && this.lastTag === tag) h = h.slice(0, -1);
    this.lastTag = tag;
    const prev = h[h.length - 1].doc;
    h.push({ id: newId(), label, doc, bytes: addedBytes(prev, doc) });
    let total = h.reduce((s, e) => s + e.bytes, 0);
    while (h.length > 2 && (h.length > MAX_STEPS || total > MAX_BYTES)) { total -= h[1].bytes; h = h.slice(1); }
    this.history.value = h;
    this.index.value = h.length - 1;
  }
  private lastTag = '';

  /** Show a document state without adding history. Pass null to drop it. */
  preview(doc: Doc | null): void { this.transient.value = doc; }
  get previewing(): boolean { return this.transient.peek() !== null; }

  /** Change the current state in place: layer selection, group open/closed, visibility. No undo step. */
  amend(doc: Doc): void {
    const h = this.history.value.slice(), i = this.index.value;
    h[i] = { ...h[i], doc };
    this.history.value = h;
  }
  setActive(ids: readonly number[]): void {
    if (ids.length !== 1 || ids[0] !== this.committed.value.active[0]) this.editMask.value = false;
    this.amend({ ...this.committed.value, active: ids });
  }

  undo(): void { this.jump(this.index.value - 1); }
  redo(): void { this.jump(this.index.value + 1); }
  jump(i: number): void {
    this.transient.value = null;
    this.lastTag = '';
    if (i >= 0 && i < this.history.value.length) this.index.value = i;
  }
  markSaved(): void { this.saved.value = this.committed.value; }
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
