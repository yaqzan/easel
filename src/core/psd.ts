import type { Doc } from './model';
/** PSD <-> Doc. STUB. warnings = things the file has that Easel can't fully show or keep. */
export function docFromPsd(_buf: ArrayBuffer): { doc: Doc; warnings: string[] } { throw new Error('PSD import is not built yet'); }
export function psdFromDoc(_d: Doc): ArrayBuffer { throw new Error('PSD export is not built yet'); }
