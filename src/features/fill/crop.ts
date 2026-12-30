import type { Mat3, Rect } from '../../core/geom';
import { clamp } from '../../core/geom';

/** Which part of the picture a fill sees, and at what size the model draws it. */
export interface Plan { /** Whole document pixels, inside the canvas. */ rect: Rect; width: number; height: number }
export interface Limits { maxPixels: number; multiple: number }

/** Smallest crop worth sending, in document pixels, and what the models draw best. */
const SMALLEST = 512, SMALLEST_CLOSE = 128, BEST_PIXELS = 1024 * 1024;
/** How much of the crop's side the selection takes when something is asked for. Z-Image reads a prompt as a description
 *  of the whole picture: "a small plant" in a corner of a room doesn't fit it, and it draws the empty table again. */
const CLOSE = 2 / 3;

/** The selection's bounds with enough around them to match light and texture: a close look when the prompt asks for
 *  something, a wide one to carry on what is around it (also with a reference photo: how a person goes on shows in the rest of them). `sel` has to lie inside the canvas. */
export function planFill(canvas: { width: number; height: number }, sel: Rect, asked: boolean, { maxPixels, multiple }: Limits): Plan {
  const pad = Math.max(Math.max(canvas.width, canvas.height) / 16, (sel.w + sel.h) / 4);
  // Models like squares: the longer side gives up what it takes, but keeps half of its surroundings.
  const even = Math.min(Math.abs(sel.w - sel.h), pad);
  const close = asked ? Math.max(SMALLEST_CLOSE, Math.ceil(Math.max(sel.w, sel.h) / CLOSE)) : Infinity;
  const side = (len: number, other: number, most: number) => Math.min(most, close, Math.max(SMALLEST, Math.ceil(len + 2 * pad - (len > other ? even : 0))));
  const w = side(sel.w, sel.h, canvas.width), h = side(sel.h, sel.w, canvas.height);
  // At an edge of the canvas the crop moves inwards rather than losing surroundings.
  const start = (at: number, len: number, size: number, most: number) => clamp(Math.floor(at + (len - size) / 2), 0, most - size);
  const rect = { x: start(sel.x, sel.w, w, canvas.width), y: start(sel.y, sel.h, h, canvas.height), w, h };
  return { rect, ...workingSize(w, h, Math.min(BEST_PIXELS, maxPixels), multiple) };
}

/** Both sides multiples, at most `most` pixels: the shape comes first, then the size. */
function workingSize(w: number, h: number, most: number, multiple: number): { width: number; height: number } {
  let best = { width: multiple, height: multiple }, low = Infinity;
  for (let width = multiple; width * multiple <= most; width += multiple) {
    const near = width * h / w / multiple;
    for (const n of [Math.floor(near), Math.ceil(near)]) {
      const height = n * multiple, area = width * height;
      if (!n || area > most) continue;
      const cost = Math.abs(Math.log(width / height * h / w)) + 0.1 * Math.log(most / area);
      if (cost < low) { low = cost; best = { width, height }; }
    }
  }
  return best;
}

/** Document pixels to working pixels: one exact scale per axis, so the way back is exact too. */
export function toWorking({ rect: r, width, height }: Plan): Mat3 {
  const sx = width / r.w, sy = height / r.h;
  return [sx, 0, -r.x * sx, 0, sy, -r.y * sy, 0, 0, 1];
}
/** The result will be enlarged enough to see. */
export const isSoft = ({ rect: r, width, height }: Plan): boolean => r.w * r.h > 1.5 ** 2 * width * height;
