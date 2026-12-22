import { openDialog } from '../../app/dialogs';
import { named, type FileFormat, type SaveRequest } from '../../app/gateway';
import type { Session } from '../../app/session';
import { walk, type Doc } from '../../core/model';
import { Dialog } from '../../ui/kit';
import { idOf } from './api';
import { ask, lean } from './client';
import { KIND } from './files';
import { keepJpegMetadata } from './metadata';

/** What saving, exporting and an app's read() share: describing a file, and making it. */
export function requestFor(s: Session, d: Doc, r: Pick<SaveRequest, 'reason' | 'format'> & Partial<Pick<SaveRequest, 'width' | 'height' | 'lost'>>): SaveRequest {
  let layers = 0;
  walk(d.layers, () => { layers++; });
  const { id, meta } = idOf(s);
  return { documentId: id, name: named(s.name.peek(), r.format), format: r.format, reason: r.reason, width: r.width ?? d.width, height: r.height ?? d.height, layers, lost: r.lost ?? [], meta };
}

export interface Made { blob: Blob; thumb: Blob | null }
/** A document as a file. `source` is the JPG it came from, whose camera data goes along. */
export async function render(d: Doc, format: FileFormat, quality = 90, name = '', source?: Blob): Promise<Made> {
  if (format === 'psd' || format === 'psb') {
    const { bytes, thumb } = await ask('savePsd', { doc: lean(d), psb: format === 'psb', name });
    return { blob: new Blob([bytes], { type: KIND[format][1] }), thumb };
  }
  await ask('flatten', { doc: lean(d) });
  try {
    const { blob } = await ask('encode', { format, quality, width: d.width, height: d.height, matte: format === 'jpg' ? { r: 255, g: 255, b: 255 } : null, ppi: d.ppi });
    checked(blob, format);
    if (format !== 'jpg' || !source) return { blob, thumb: null };
    // The original can have been moved or deleted since; the picture matters more than its camera data.
    const old = await source.arrayBuffer().catch(() => null);
    return { blob: old ? await keepJpegMetadata(blob, new Uint8Array(old), d.ppi) : blob, thumb: null };
  } finally { void ask('release', {}); }
}
/** Browsers quietly write a PNG when they don't know a format. */
export function checked(blob: Blob, format: FileFormat): Blob {
  if (blob.type !== KIND[format][1]) throw new Error(`This browser can't write ${KIND[format][0]} files.`);
  return blob;
}

/**
 * Browsers only show a file picker right after a click or key press. When rules or another app took too long
 * to answer for that, ask for a fresh one. False when the user gives up.
 */
export async function pressed(name: string): Promise<boolean> {
  if (!navigator.userActivation || navigator.userActivation.isActive) return true;
  return !!(await openDialog<true>(({ close }) => (
    <Dialog title="Ready to save" width={380} okLabel="Continue" onOk={() => close(true)} onCancel={() => close(null)}><p class="io-ask">"{name}" is ready.</p></Dialog>
  )));
}
