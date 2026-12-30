/**
 * What Easel and the job server (gen/) say to each other. Same origin, JSON, everything under gen/.
 * A fill is a job on the server: the page hands it over, forgets about it, and asks how it is going.
 *
 *   GET    gen/status                    Status
 *   GET    gen/jobs                      { jobs: Job[] }, newest first
 *   PUT    gen/jobs/<uuid>               NewJob -> Job. The page makes the id, so sending twice makes one job.
 *   POST   gen/jobs/<uuid>/cancel        {} -> Job
 *   POST   gen/jobs/<uuid>/again         { id: <new uuid>, model?: string } -> Job: same picture and words, another go
 *   DELETE gen/jobs/<uuid>               {} (its pictures too; a running one is cancelled first)
 *   GET    gen/jobs/<uuid>/<file>.png    file = result | paste | picture
 *
 * Writes carry the header X-Easel: 1. Errors are { error: "a sentence for people" } with a 4xx or 5xx status.
 */
export interface Model {
  id: string;
  name: string;
  /** One line on when to pick it. */
  note: string;
  /** Shown in the empty prompt field: some models want a description, some an order. */
  ask: string;
  /** It can take a reference photo. */
  reference: boolean;
  /** False when its files are missing. */
  ready: boolean;
  /** Typical seconds from start to result, measured here: with the model loaded, and from nothing. */
  warm: number | null;
  cold: number | null;
}
export interface Status {
  models: Model[];
  /** The model that is loaded now, so the next fill with it is a warm one. */
  loaded: string | null;
  /** Largest working picture, in pixels, and what its sides have to divide by. */
  maxPixels: number;
  multiple: number;
}
export interface Rect { x: number; y: number; w: number; h: number }
export interface NewJob {
  /** What should be there. Empty: remove what is there and carry on the surroundings. */
  prompt: string;
  model: string;
  /** PNG, base64: the visible picture inside `rect`, scaled to the working size. Opaque. */
  picture: string;
  /** PNG, base64: the selection at the working size, grey, white = fill. */
  mask: string;
  /** PNG, base64: the selection at document size (rect.w x rect.h), grey. Kept for the layer mask; the model never sees it. */
  paste: string;
  /** PNG, base64: another picture that shows what the missing part looks like, at most Status.maxPixels. Only for a model with `reference`. */
  reference?: string;
  /** Everything in the picture is selected. */
  whole?: boolean;
  /** Document pixels `picture` covers. */
  rect: Rect;
  document: { name: string; width: number; height: number };
}
export interface Job {
  id: string;
  state: 'waiting' | 'working' | 'done' | 'failed' | 'cancelled';
  /** Plain words for right now: "Waiting for the graphics card", "Loading the model", "Drawing 3 of 8". */
  phase: string;
  prompt: string;
  model: string;
  /** It was sent with a reference photo. */
  reference: boolean;
  rect: Rect;
  document: { name: string; width: number; height: number };
  /** Jobs in front of this one. */
  ahead: number;
  /** Unix seconds. */
  created: number;
  started: number | null;
  finished: number | null;
  /** Expected seconds from start to result, or null when there is nothing to go by yet. */
  estimate: number | null;
  error: string | null;
}
