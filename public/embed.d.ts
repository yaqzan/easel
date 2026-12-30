/** Easel's public contract: what goes in, what comes out, and the rules in between. Used by the app itself too. */

export type FileFormat = 'psd' | 'psb' | 'png' | 'jpg' | 'webp';

export interface OpenInput {
  /** The file's bytes: PSD, PSB, PNG, JPG, WebP, GIF, AVIF, BMP, SVG or ICO. */
  data: Blob | ArrayBuffer | ArrayBufferView;
  /** File name with its extension. Shown on the tab, and Save keeps the format when it can. */
  name: string;
  /** Your own id for this document. Comes back on every save. A made-up, unique one if left out. */
  id?: string;
  /** Anything of yours that structured clone can copy. Comes back on every save. */
  meta?: unknown;
}
export interface DocumentInfo {
  id: string;
  name: string;
  width: number;
  height: number;
  /** Has changes that haven't been saved. */
  dirty: boolean;
  /** The one on screen. */
  active: boolean;
  meta: unknown;
}

/** What is about to leave Easel. */
export interface SaveRequest {
  documentId: string;
  /** Suggested file name, with extension. */
  name: string;
  format: FileFormat;
  /** save: Ctrl+S. saveAs: Save As, a copy. export: Export As and Quick Export. read: your own call to read(). All carry the same documentId. */
  reason: 'save' | 'saveAs' | 'export' | 'read';
  /** Pixels of the file being written (an export may be scaled). */
  width: number;
  height: number;
  /** Layers in the document, groups included. */
  layers: number;
  /** Things the opened file had that this save can't keep, as sentences. Usually empty. */
  lost: string[];
  meta: unknown;
}
/** Quality is 1 to 100, for jpg and webp. */
export interface Changes { name?: string; format?: FileFormat; quality?: number }
/**
 * Answer of beforeSave. Nothing or true: go ahead. false: refuse. A string: refuse, and show that sentence.
 * An object: go ahead with these changes, or refuse with { allow: false, message }.
 */
export type Verdict = void | null | boolean | string | (Changes & { allow?: boolean; message?: string });
/** Answer of save. Nothing or true: it is stored. false: not mine, Easel saves as usual. A string: stored, and show that sentence. */
export type Receipt = void | null | boolean | string;

export interface Hooks {
  /** Runs before any file is made. Throwing, or no answer in 30 seconds, refuses the save. */
  beforeSave?(request: SaveRequest): Verdict | Promise<Verdict>;
  /** Gets the finished file instead of the user's disk. Throwing keeps the document unsaved and shows the error. */
  save?(output: SaveRequest & { data: Blob }): Receipt | Promise<Receipt>;
  /** After every change to an open document, and when one is opened, saved, closed or brought forward. */
  onChange?(documents: DocumentInfo[]): void;
}

export interface EaselApi {
  /** Open a file as a document and show it. An id that is already open is only brought forward. */
  open(input: OpenInput): Promise<DocumentInfo>;
  /** Add a picture as a new layer, centred and shrunk to fit. Goes to the document on screen unless told otherwise. */
  place(input: Pick<OpenInput, 'data' | 'name'>, documentId?: string): Promise<DocumentInfo>;
  /** The document as a file, without saving it. PSD unless told otherwise. beforeSave still applies. */
  read(options?: { documentId?: string; format?: FileFormat; quality?: number }): Promise<{ name: string; format: FileFormat; data: Blob }>;
  /** Same as the user pressing Ctrl+S. False if it was refused or cancelled; true without asking any hook if there was nothing to save. */
  save(documentId?: string): Promise<boolean>;
  /** Close a document. Asks about unsaved changes unless `force`. False if the user kept it open. */
  close(documentId?: string, options?: { force?: boolean }): Promise<boolean>;
  documents(): Promise<DocumentInfo[]>;
}

/** Shape of easel.config.js, for whoever hosts Easel. Its rules have the last word over an embedding app's. */
export interface Config extends Hooks {
  /** Runs once Easel is up. The place to fetch and open something. */
  start?(easel: EaselApi): void | Promise<void>;
  /** Fill with a Prompt. Needs a job server that answers at gen/ next to Easel; the selected area is sent there, and a reference photo if one is picked. Off unless true. */
  fill?: boolean;
}

export interface MountOptions extends Hooks {
  /** Where Easel is hosted. Default: next to embed.js. */
  src?: string;
  /** Milliseconds to wait for Easel to load. Default 20000. */
  timeout?: number;
}
export interface MountedEasel extends EaselApi {
  iframe: HTMLIFrameElement;
  /** Take Easel out of the page. Unsaved work is gone: check documents() first. */
  destroy(): void;
}
/** Put Easel inside an element of your page and connect to it. */
export function mountEasel(container: Element, options?: MountOptions): Promise<MountedEasel>;
