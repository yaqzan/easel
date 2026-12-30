# Easel

A layered photo editor in the browser: Photoshop's layout, tools and hotkeys, opens and saves PSD.
Everything runs client-side; files never leave the machine. TypeScript + Vite + Preact (signals), no
backend, except the optional job server for prompt fills (`gen/`). The owner's instance: https://easel.yaqzan.dev.

**Public repo.** `samples/` (personal PSDs), `ops/cloudflared-config.yml` and `ops/easel.caddy` are
gitignored. No machine paths or personal data in tracked files.

## Commands

- `npm run dev`: http://127.0.0.1:5179. `npm run check` (types), `npm test`, `npm run build` (to `dist/`).
- `node tests/smoke.mjs <url> <out.png|-> [js or file.js]`: drive the running app headless (WebGL works).
  This project's docs call for it: canvas code can't be checked any other way. `window.easel` exposes
  the whole app (`state`, `commands.run(id)`, `tools`, `view`, `model`, `composite`, `TileImage`).

- `node tests/parity.mjs [url]`: GL against CPU compositor; run it after touching compositing, adjustments or styles.
- **Deploy = `npm run build`**: Caddy serves `dist/` on 127.0.0.1:5009, the change is live at once.
  `server.ps1 start|status|logs -Service easel` (web + tunnel). This machine's shared "Sites Watchdog"
  task (`C:\Development\Spore\ops\sites_watchdog.ps1`) restarts them; don't register `ops/windows/watchdog.ps1` here.

## How it fits together

- `src/core/`: pure logic, no DOM (except `vector.ts`, which needs a canvas). `src/app/`: state,
  sessions/undo, command table, tool registry, dialogs. `src/render/`: WebGL2 compositor. `src/ui/`:
  shell. `src/features/<x>/`: tools, commands and dialogs for one area, registered from its `index.ts(x)`.
- **Documents are immutable.** An edit builds a new `Doc` and calls `session.commit(label, doc)`;
  live feedback is `session.preview(doc)`. Layer selection, visibility and group folding use
  `session.amend` / `setActive` (no undo step).
- **`TileImage` is the only pixel store**: sparse 256px copy-on-write tiles, straight RGBA (ch 4) or
  coverage (ch 1). Never mutate a tile in place: undo, the GPU cache and other layers share it, and
  array identity is how the renderer knows what changed.
- **PSD-native settings**: effects, adjustments, text and vectors use ag-psd's own types.
- **`src/app/commandTable.ts` is the single list** of commands, hotkeys and menus. Implement with
  `implement(id, ...)`. `tests/commands.test.ts` enforces it.
- Panels and buttons that edit without a command call `ready()` (`app/tools.ts`) first: it applies a
  transform, crop or text in progress. While a dialog is open, commands and panels are off; only the
  view moves (`viewOnly` in `app/commands.ts`).
- What an edit acts on (pixels / layer mask / quick mask) comes from `editTarget(session)`; respect the
  selection and transparency lock with `writeThrough` (`core/pixels.ts`).

- **Two gates to the outside world.** In: `features/io/api.ts` (open, place, read...). Out: every file that leaves goes
  through `judge()` then `offer()` in `app/gateway.ts`; never write a file around them. A flat copy a rule asked for never replaces the opened file or marks layers as saved. Hooks come from
  `easel.config.js` (host) and `app/embed.ts` (the app around the frame, client in `public/embed.js`).
  `public/embed.d.ts` is the public contract and `docs/embedding.md` documents it: change all three together, and raise `VERSION`
  in `embed.js` and `app/embed.ts` when old and new can't talk.

## Rules

- The CPU compositor (`core/composite.ts`) and the GL renderer must agree within 2/255; the CPU one must
  match Photoshop's own composite. Change both together.
- On screen, layer styles are rendered in a worker (`render/styles.ts`): a layer keeps its last style until
  the new one is ready (`renderer.settled()`). Export and merge call `effectPasses` and get them at once.
- Speed: the stage is mounted from the start so GPU programs are compiled before a file opens; add new everyday
  programs to the warm-up list in `GLBackend`. Adjustment dialogs show a transient clipped adjustment layer
  (`features/adjust/live.ts`) and work out real pixels once the settings rest; both must match within 2/255.
  Pass `panels` to `session.preview` when a preview holds stand-in layers.
- No em-dashes in UI text. Plain words. Don't use Adobe names or marks in the UI.
- The page must never send image data anywhere: the CSP in `ops/easel.example.caddy` enforces it. The one exception
  is Fill with a Prompt (`src/features/fill/`), off unless `fill: true`: it hands the area around the selection, and a reference photo if picked, to
  `gen/` on its own address. The public site has no `gen/` route and must never get one. Keep the
  gitignored `ops/easel.caddy` in step with the example.
- Code adapted from elsewhere is credited in `public/licenses.txt` in the same commit.

## Fill with a Prompt

- `src/features/fill/contract.ts` is what the page and `gen/` say to each other: change both sides together.
- A fill is a job on the server. Nothing in Easel waits for it or is locked by it, and no request is held open.
- Pixels outside the selection never change: the result is a new layer behind the selection as its mask.
- A reference photo is an optional second picture, only for models with `reference` in `graphs.py` (Qwen, as `<image2>`), at most 1024 px a side.
- `seam.ts` hides the edge when a fill is added: it takes back the model's own drift in tone and leaves new content alone.
  Doing nothing beats doing harm there. Its constants fit Z-Image's 16 px of redraw and Qwen's 4 px red line (`graphs.py`).
- `gen/graphs.py` holds one recipe per model, `gen/README.md` everything else. Test with `py -3.11 -m gen serve --fake 5`
  (no model) and `py -3.11 -m unittest discover -s gen/tests -t .`.
- ComfyUI is shared with another app on the owner's PC: never stop it or interrupt a prompt that isn't ours.

## Docs

Known limits and what was never checked against the real thing: `.claude/docs/limits.md`.
Kanban: vault `Engineering Wiki/Projects/Easel/`.
