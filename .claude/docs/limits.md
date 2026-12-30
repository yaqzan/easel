# Known limits (2026-12-22)

## Kept in the file but not drawn
Color Lookup layers, pattern overlays and pattern strokes, noise gradients (approximated), Blend If, knockout,
bevel textures. Easel says so where the user would notice, and saving writes them back.

## Lost on save, after a warning
Saved selections (alpha channels), 16/32-bit depth, CMYK/Lab/indexed colour, smart objects whose pixels were
edited, warp on re-edited text. The first overwrite lists what goes (`core/psd/losses.ts`, `features/io/save.tsx`).

## Approximations, not measured against the original program
Vibrance (positive), Shadows/Highlights, Auto Color, soft brush falloff, wand antialiasing, Smooth, Color Range
falloff, layer style looks. `samples/sample.psd` has only normal-blend raster layers, so it proves the reader and
basic compositing, not the other blend modes, groups, styles or adjustments. A PSD that uses those, with its
stored composite, would be the way to check (`tests/composite.test.ts` shows how).

## Browser
- A tab never receives Ctrl+N, Ctrl+T, Ctrl+W; menus show Alt fallbacks (`fallbackKeys`). The installed app and
  F11 (keyboard lock) do.
- Saving in place needs the File System Access API (Chrome, Edge). Elsewhere Save downloads a copy.
- Built and tested on Chromium only.

## Slow spots
Merge and full-canvas gradients on a 24 MP document take 1.5 to 2.6 s on the main thread. Oil Paint about 3 s at 11 MP.

## Embedding
Inside another site's page there are no file pickers (browser rule): opening uses the plain upload dialog, saving to
disk becomes a download. Hooks cover files only, not the clipboard. Chromium can't write AVIF, so Easel doesn't offer it.

## Fill with a Prompt (measured 2026-12-22 on a GTX 1080 Ti)
- Alone on the card, about 1 minute with Z-Image and 1.5 to 2 with Qwen. With another job on the card 2 to 5 times that;
  the first fill after a start adds 30 s to a few minutes for loading.
- Z-Image adds new things well and never sees what was there, so it can't recolour. Qwen changes what is there well, but
  doesn't stay inside the selection: a new object can be cut off at its edge. A generous selection helps.
- Z-Image reads a prompt as a description of the whole picture it gets. In a wide crop "a small plant" next to a mug
  doesn't fit, and it draws the empty table again (0 of 6 tries). So with a prompt the selection takes up two thirds of
  the crop (`crop.ts`): 3 of 3, and nothing left out on any of the 13 spots tried at 60 to 75%. At half it still
  failed. Weaker control, words before control, and a general hint in the prompt were worse or no help. The crop is
  never under 128 px, so below about 64 px an object may still be left out (smallest tried: 80). Removing keeps the wide crop.
  ComfyUI's fill control never gets the prompt, unlike its authors' code; an add-on that passed it on didn't help (one try).
- Qwen gets the same close crop: as good as the wide one in 6 comparisons (adding, recolouring, removing).
- The graphics driver can reset mid-fill (nvlddmkm 153; 3 times in an evening of about 100 drawings) and can take
  the image engine with it. The fill is then made again from the start, once (`_lost` in `gen/comfy.py`).
- Another app that shares the ComfyUI can start one at the same moment as Easel: the check for a running copy takes about
  2 s. From its source, the second copy ends itself when the port is taken; never seen happen.
- `seam.ts` takes back drift in tone. A change of tone that was asked for and is as small as drift (under about 20 of
  255, more when the model shifted the whole picture) looks the same to it and is mostly taken back too.
  A new object that faint, touching the edge, can tint what is right next to it a little.
- It can't mend what is cut in half at the edge: objects, shadows, wood grain.
- Windows' Smart App Control can refuse a PyTorch file, and then the image engine can't start; the fill says so. It
  trusts an unsigned file for 24 hours, then asks Microsoft again. On 2026-12-23 it refused `torch_python.dll` from
  17:52 to at least 18:38 and accepted the same file by 21:53, nothing changed here. There is no exemption for one
  file. Event 3118 in the CodeIntegrity log shows whether Microsoft was asked.
- With a reference photo the selection goes to Qwen as flat green, not inside a red line (2026-12-29, one picture: a person
  half behind a wall along the picture's edge). With the line it gave the wall back unchanged; with green it drew the rest
  of the person and the room, and the join held up at full size. About 2 minutes with the engine running. It gets the wide
  crop. Not tried: a prompt typed along with the reference, a selection in the middle of a picture, everything selected.
  Without a reference Qwen still gets the line, so a selection along the picture's edge can come back unchanged there.
- The picture is drawn at about 1 megapixel whatever the size of the selection, so big areas look soft.
