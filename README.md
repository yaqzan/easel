# Easel

Easel is a photo editor with layers that runs in your browser. It opens and saves PSD files, has the hotkeys you
already know, and never uploads your pictures: all the work happens on your own computer.

- **Edit in layers.** Masks, clipping, groups, blend modes, adjustment layers and layer styles, with undo history.
- **Select, paint and retouch.** Lasso, wand and quick selection, brushes, healing, gradients, text, shapes and paths,
  and 27 filters.
- **Open and save PSD.** Also reads PNG, JPG, WebP, GIF, AVIF, BMP, SVG and ICO. It warns you before a save would lose
  something the original file had.
- **Put it inside your own app.** [One small script](#use-easel-in-your-own-app) turns it into the editor for pictures
  your app stores, with your rules on what may be saved.
- **Fill a selection from a few words**, if you have an NVIDIA card. An image model on your own PC draws it, and the
  result comes back as a layer.

You need Node.js 22.12 or newer to build it, and Chrome or Edge to use it. It's free, with no account.

## Install

**Have an agent do it.** Give this to Claude Code, or any coding agent that can run commands on your computer:

```text
Install Easel from https://github.com/yaqzan/easel on this computer. Clone it, then follow
INSTALL.md from the top. Run the check at the end of each step, and stop to ask me where it says to.
```

**Or do it yourself.**

```bash
git clone https://github.com/yaqzan/easel
cd easel
npm install
npm run build
npx vite preview --host 127.0.0.1 --port 4173   # http://127.0.0.1:4173
```

Open http://127.0.0.1:4173 and drop a picture on the window. [INSTALL.md](INSTALL.md) has the rest: hosting it,
embedding it and setting up prompt fills.

## Using it

- **F1** lists every shortcut.
- The mouse wheel zooms where the pointer is. Alt and the wheel scrolls up and down, Shift and the wheel sideways.
- With the Move tool, clicking any part of the picture selects its layer.
- Free Transform (Ctrl+T) resizes evenly from any handle. Hold Ctrl to change width and height separately, and drag
  outside the box to rotate.
- A browser tab keeps Ctrl+N, Ctrl+T and Ctrl+W for itself, so the menus show Alt versions there. Install Easel as an
  app (Help > Install as App) or press F11, and the usual ones work too.
- In Chrome and Edge, Save writes to the file you opened. In other browsers it downloads a copy.

What Easel can't do yet, or only roughly, is in [`.claude/docs/limits.md`](.claude/docs/limits.md).

## Host it

`npm run build` puts the whole app in `dist/` as static files. Serve that folder from any web server, at any address or
in a subfolder of your site. Nothing runs on the server. `ops/` has an example [Caddy](https://caddyserver.com) config
with a strict security policy, an example Cloudflare tunnel config and a Windows task that keeps both running. The steps
are in [INSTALL.md](INSTALL.md#3-optional-host-it).

## Use Easel in your own app

Easel runs in a frame on your page. Your app hands it a file and gets the finished one back:

```html
<div id="editor" style="height: 100vh"></div>

<script type="module">
  import { mountEasel } from 'https://your-easel.example/embed.js';

  const easel = await mountEasel(document.querySelector('#editor'), {
    save: async file => {
      if (file.reason !== 'save') return false;          // copies and exports are the user's own
      const r = await fetch(`/files/${file.documentId}`, { method: 'PUT', body: file.data });
      if (!r.ok) throw new Error(`the server answered ${r.status}`);
    },
  });

  const r = await fetch('/files/42');
  await easel.open({ id: '42', name: 'poster.psd', data: await r.blob() });
</script>
```

[docs/embedding.md](docs/embedding.md) is the manual: opening and placing files, rules on saving, every call and option,
and the headers your server has to send. [`examples/host.html`](examples/host.html) is a small app built this way.

If you host Easel without a second app, `easel.config.js` takes the same hooks. See
[Rules for your own copy](docs/embedding.md#rules-for-your-own-copy).

## Fill with a prompt

Select an area, click "Fill with a Prompt" under it (or press Alt+G), say what should be there, and carry on editing.
The fill is made in the background by an image model on your own PC, which can take minutes on an older card.
Meanwhile the area shimmers, and a note on it says what is happening. When it's ready, "Add as layer" puts it above
your picture as a normal layer with your selection as its mask. With nothing typed, it removes what is there.

To bring back something that is hidden, like the part of a person behind a wall, select everything that is in the way and
click "Reference photo" in the bar. Pick another photo that shows what the missing part looks like, then press Fill, with
or without words. This needs the Qwen model.

It needs Windows, an NVIDIA card, [ComfyUI](https://github.com/Comfy-Org/ComfyUI) with about 14 GB of model files, and
Easel's small job server. Only the area around your selection and the reference photo you pick are handed over, only to that server on your own PC, and
only when you press the button. Without the server, the feature isn't there at all.
[`gen/README.md`](gen/README.md) has the models, settings and safety.

## Your data

| what | where it is |
|---|---|
| Your pictures | Wherever you save them. Easel keeps only small previews of recent files, in your browser. |
| The list of recent files with previews, panel layout and tool settings | In your browser, for the address you open Easel at |
| Prompt fills, with their pictures | `gen/state/`, removed after 30 days (gitignored) |
| Your server, tunnel and fill settings | `ops/easel.caddy`, `ops/cloudflared-config.yml`, `gen/config.json` (all gitignored) |

## Layout

```text
src/core/       pixels, blending, selections, PSD reading and writing
src/render/     the WebGL renderer
src/ui/         the window: menus, panels, toolbar
src/features/   tools, commands and dialogs, one folder per area
public/         copied into dist/ as is: embed.js, easel.config.js, icons
gen/            the optional job server for prompt fills (Python)
examples/       an app with Easel inside it
ops/            Caddy and Cloudflare tunnel examples, the Windows task
tests/          npm test
```

I build this with coding agents. [AGENTS.md](AGENTS.md) is where they start.

## Credits

PSD parsing by [ag-psd](https://github.com/Agamnentzar/ag-psd), adjustment maths adapted from
[PhotoCraft](https://github.com/storytold/photocraft), icons by [Lucide](https://lucide.dev). Their notices are in
[`public/licenses.txt`](public/licenses.txt).

## License

MIT
