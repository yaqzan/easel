import { effect } from '@preact/signals';
import { expect, test } from 'vitest';
import { Session } from '../src/app/session';
import { addSession, sessions } from '../src/app/state';
import { newDoc, setImage, type Doc } from '../src/core/model';
import { TileImage, type Pixels } from '../src/core/tiles';

/** A new state holding `mb` megabytes no other state has (only the length of a tile is counted). */
const step = (d: Doc, mb: number) => setImage(d, d.layers[0].id, new TileImage(4, 0, new Map([[0, { length: mb * 1e6 } as Pixels]])));
const held = () => sessions.value.reduce((n, s) => n + s.history.value.slice(1).reduce((m, e) => m + e.bytes, 0), 0);

/**
 * Rule: running out of undo memory only ever forgets the oldest steps. It once left the current step
 * pointing past the end of the history, which made every command throw and lost all unsaved work.
 */
test('undo stays within its memory, across documents, without losing the current state', () => {
  const blank = newDoc(10, 10, null), [a, b] = ['a', 'b'].map(n => new Session(n, blank));
  addSession(a); addSession(b);
  // The screen reads the document the moment anything changes.
  for (const s of [a, b]) effect(() => { void s.doc.value; });
  for (const s of [a, b, a]) for (const mb of [90, 400, 10, 500, 300, 90, 700, 90]) {
    const d = step(s.committed.value, mb), before = s.doc.value;
    s.commit('Edit', d);
    expect(s.doc.value).toBe(d);
    expect(held()).toBeLessThanOrEqual(1.2e9);
    s.undo(); expect(s.doc.value).toBe(before);
    s.redo(); expect(s.doc.value).toBe(d);
    for (const x of [a, b]) expect(x.index.value).toBeLessThan(x.history.value.length);
  }
});
