import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { fallbackKeys, MENUS, TABLE, type MenuItem } from '../src/app/commandTable';

const files = (d: string): string[] => readdirSync(d).flatMap(f => (statSync(join(d, f)).isDirectory() ? files(join(d, f)) : [join(d, f)]));

/** Rule: every command in the menu table really exists, and no two commands fight over a hotkey. */
test('every command is implemented, reachable and has its own hotkeys', () => {
  const src = files('src').filter(f => /\.tsx?$/.test(f) && !f.endsWith('commandTable.ts')).map(f => readFileSync(f, 'utf8')).join('\n');
  expect(Object.keys(TABLE).filter(id => !src.includes(`'${id}'`))).toEqual([]);
  const seen = new Map<string, string>(), clashes: string[] = [];
  for (const [id, d] of Object.entries(TABLE) as [keyof typeof TABLE, { keys?: string[] }][]) for (const k of [...(d.keys ?? []), ...(fallbackKeys[id] ?? [])]) {
    if (seen.has(k)) clashes.push(`${k}: ${seen.get(k)} / ${id}`);
    seen.set(k, id);
  }
  expect(clashes).toEqual([]);
  const inMenu = new Set<string>();
  const go = (items: readonly MenuItem[]) => { for (const i of items) if (Array.isArray(i)) go(i[1] as readonly MenuItem[]); else if (i) { expect(TABLE).toHaveProperty([i as string]); inMenu.add(i as string); } };
  for (const [, items] of MENUS) go(items);
  expect(Object.keys(TABLE).filter(id => !inMenu.has(id) && !(TABLE[id as keyof typeof TABLE] as { keys?: string[] }).keys?.length)).toEqual([]);
});
