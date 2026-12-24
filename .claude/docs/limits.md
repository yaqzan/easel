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
- Z-Image can ignore the words and just carry the surroundings on: a small plant on an empty table never appeared in
  4 of 4 tries, long or short prompt. Qwen drew it on the first (2026-12-23).
- The graphics driver can reset mid-fill (nvlddmkm 153; seen once, with two browsers also drawing). The fill fails with
  "The image engine stopped unexpectedly"; trying again worked.
- `seam.ts` takes back drift in tone. A change of tone that was asked for and is as small as drift (under about 20 of
  255, more when the model shifted the whole picture) looks the same to it and is mostly taken back too.
  A new object that faint, touching the edge, can tint what is right next to it a little.
- It can't mend what is cut in half at the edge: objects, shadows, wood grain.
- Windows' Smart App Control can refuse a PyTorch file, and then the image engine can't start; the fill says so. It
  trusts an unsigned file for 24 hours, then asks Microsoft again. On 2026-12-23 it refused `torch_python.dll` from
  17:52 to at least 18:38 and accepted the same file by 21:53, nothing changed here. There is no exemption for one
  file. Event 3118 in the CodeIntegrity log shows whether Microsoft was asked.
- The picture is drawn at about 1 megapixel whatever the size of the selection, so big areas look soft.
