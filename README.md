# Easel

A layered photo editor that runs entirely in your browser: layers, masks, clipping, blend modes, adjustment
layers, layer styles, selections, brushes, text and shapes, with the hotkeys you already know. It opens and
saves PSD files. Nothing is uploaded.

```
npm install
npm run dev      # http://127.0.0.1:5179
npm run build    # static files in dist/
```

Browser tabs keep Ctrl+N, Ctrl+T and Ctrl+W for themselves. Install Easel as an app (Help > Install as App) or
use F11 and those work too; in a plain tab the menus show the Alt versions.

To host it, serve `dist/` as static files. `ops/` has an example Caddy config with a strict security policy, an
example Cloudflare tunnel config and a Windows watchdog.

PSD parsing by [ag-psd](https://github.com/Agamnentzar/ag-psd), adjustment maths adapted from
[PhotoCraft](https://github.com/storytold/photocraft), icons by [Lucide](https://lucide.dev). Notices are in
`public/licenses.txt`. MIT licensed.
