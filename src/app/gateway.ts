import { signal } from '@preact/signals';
import type { DocumentInfo, FileFormat, Hooks, Receipt, SaveRequest, Verdict } from '../../public/embed';

/**
 * The gates between Easel and whatever it is plugged into. Hooks come from easel.config.js (the host's rules)
 * and from an app that embeds Easel (app/embed.ts), plugged in in that order. Every file that leaves goes through
 * judge() and then offer(); features/io is the only caller.
 */
export type { DocumentInfo, FileFormat, Hooks, SaveRequest };
const FORMATS: readonly FileFormat[] = ['psd', 'psb', 'png', 'jpg', 'webp'];
const plugged = signal<readonly Hooks[]>([]);
export const plug = (h: Hooks): void => { plugged.value = [...plugged.peek(), h]; };
/** Somebody takes finished files, so there may be no need for a place on disk. */
export const takesSaves = (): boolean => plugged.value.some(h => h.save);
export const tellChange = (docs: DocumentInfo[]): void => { for (const h of plugged.peek()) try { h.onChange?.(docs); } catch (e) { console.error('onChange', e); } };

/** Hooks that haven't answered yet. While there are any, a call back into Easel would wait for itself. */
let asking = 0;
export const isAsking = (): boolean => asking > 0;
async function ask<T>(seconds: number, fn: () => T | Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  asking++;
  try { return await Promise.race([Promise.resolve().then(fn), new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error(`No answer after ${seconds} seconds.`)), seconds * 1000); })]); }
  finally { asking--; clearTimeout(timer); }
}

export interface Approved extends SaveRequest { quality?: number }
/** A name always ends the way its format does. */
export const named = (name: string, format: FileFormat): string => (format === 'jpg' && /\.jpe?g$/i.test(name) ? name : `${name.replace(/\.(psd|psb|png|jpe?g|jfif|webp|avif|gif|bmp|svg|ico)$/i, '') || 'Untitled'}.${format}`);

const known = (f: string) => { if (!FORMATS.includes(f as FileFormat)) throw new Error(`"${f}" is not a format Easel writes.`); };
/** Put a save past every rule. A string when one refused: the reason, for people. The host's own rules come last, so nobody can change what they approved. */
export async function judge(request: SaveRequest): Promise<Approved | string> {
  known(request.format);
  let r: Approved = request;
  for (const h of [...plugged.peek()].reverse()) {
    if (!h.beforeSave) continue;
    let v: Verdict;
    try {
      v = await ask(30, () => h.beforeSave!({ ...r }));
      if (v && typeof v === 'object' && v.format) known(v.format);
    } catch (e) { console.error('beforeSave', e); return `Nothing was saved, because it could not be checked. ${(e as Error).message}`; }
    if (v === false || typeof v === 'string' || (v && typeof v === 'object' && v.allow === false)) return (typeof v === 'string' ? v : v && v.message) || 'Saving this is not allowed here.';
    if (v && typeof v === 'object') { const format = v.format ?? r.format; r = { ...r, format, name: named(v.name ?? r.name, format), quality: v.quality ?? r.quality }; }
  }
  return r;
}
/** Offer a finished file to whoever takes them. False: nobody did. A string: stored, and what to tell the user. Throws when storing failed. */
export async function offer({ quality: _, ...r }: Approved, data: Blob): Promise<false | string> {
  for (const h of plugged.peek()) {
    if (!h.save) continue;
    const v: Receipt = await ask(600, () => h.save!({ ...r, data }));
    if (v !== false) return typeof v === 'string' && v ? v : `Saved ${r.name}.`;
  }
  return false;
}
