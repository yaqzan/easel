import { beforeEach, expect, test, vi } from 'vitest';
import type { Hooks, SaveRequest } from '../public/embed';

/** Rule: a save hook that says no, breaks or never answers stops the file; what it changes is what gets written. */
let g: typeof import('../src/app/gateway');
beforeEach(async () => { vi.resetModules(); vi.useFakeTimers(); g = await import('../src/app/gateway'); });
const request: SaveRequest = { documentId: 'a', name: 'cat.psd', format: 'psd', reason: 'save', width: 10, height: 10, layers: 2, lost: [], meta: 7 };
const judged = async (...hooks: Hooks[]) => { hooks.forEach(g.plug); const p = g.judge(request); await vi.advanceTimersByTimeAsync(60_000); return p; };

test.each<[string, Hooks['beforeSave']]>([
  ['false', () => false], ['a sentence', () => 'No.'], ['allow: false', () => ({ allow: false })], ['a throw', () => { throw new Error('x'); }],
  ['a rejection', () => Promise.reject(new Error('x'))], ['silence', () => new Promise(() => {})], ['an unknown format', () => ({ format: 'tiff' as never })],
])('%s refuses, even when other hooks agree', async (_, beforeSave) => {
  expect(await judged({ beforeSave: () => true }, { beforeSave }, { beforeSave: () => true })).toBeTypeOf('string');
});
test('changes add up, the first one plugged in has the last word, and the name follows the format', async () => {
  const seen: string[] = [];
  const r = await judged({ beforeSave: () => undefined }, { beforeSave: x => { seen.push(x.name); return { name: 'dog' }; } }, { beforeSave: () => ({ format: 'jpg', quality: 60 }) });
  expect(seen).toEqual(['cat.jpg']);
  expect(r).toMatchObject({ name: 'dog.jpg', format: 'jpg', quality: 60, meta: 7 });
});
test('the first hook that takes the file gets it; a failure is an error, not a save', async () => {
  const got: string[] = [];
  g.plug({ save: () => { got.push('first'); return false; } });
  g.plug({ save: () => { got.push('second'); } });
  g.plug({ save: () => { got.push('third'); } });
  expect(await g.offer(request, new Blob())).toBe('Saved cat.psd.');
  expect(got).toEqual(['first', 'second']);
});
test('a failing save hook throws', async () => { g.plug({ save: () => { throw new Error('disk full'); } }); await expect(g.offer(request, new Blob())).rejects.toThrow('disk full'); });
