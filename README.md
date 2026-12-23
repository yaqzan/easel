# Easel

A layered photo editor that runs entirely in your browser: layers, masks, clipping, blend modes, adjustment
layers, layer styles, selections, brushes, text and shapes, with the hotkeys you already know. It opens and
saves PSD files, and nothing is uploaded. With an image model on your own PC it can also fill a selection from a few
words.

It works on its own, or as the editor inside another app: the app feeds files in, gets the results back, and
can put rules on everything that leaves.

- [Run it](#run-it)
- [Fill with a prompt](#fill-with-a-prompt): draw into a selection with a model on your PC
- [Use Easel in your own app](#use-easel-in-your-own-app): a working editor on one page
  - [Feeding files in](#feeding-files-in)
  - [Getting files back](#getting-files-back)
  - [Rules on saving](#rules-on-saving)
  - [Following along](#following-along)
- [Rules for your own copy](#rules-for-your-own-copy): the same hooks without a second app
- [Reference](#reference)
- [Who may embed it, and what the hooks don't cover](#who-may-embed-it-and-what-the-hooks-dont-cover)

## Run it

```
npm install
npm run dev      # http://127.0.0.1:5179
npm run build    # static files in dist/
```

To host it, serve `dist/` as static files, at any address or in a subfolder of your site. `ops/` has an example Caddy config with a strict security policy, an
example Cloudflare tunnel config and a Windows watchdog.

The mouse wheel zooms where the pointer is. With the Move tool, clicking any part of the picture selects its
layer. Free Transform (Ctrl+T) resizes evenly from any handle; hold Ctrl to change width and height separately, and drag
outside the box to rotate. F1 lists every shortcut. Browser tabs keep Ctrl+N, Ctrl+T and Ctrl+W for themselves: install Easel as an
app (Help > Install as App) or use F11 and those work too; in a plain tab the menus show the Alt versions.

## Fill with a prompt

Select an area, press Alt+G, say what should be there, and carry on editing. The fill is made in the background by an
image model on your own PC, which can take minutes on an older card. When it is ready, "Add as layer" puts it above your
picture as a normal layer with your selection as its mask. With nothing typed it removes what is there instead.

This needs three things besides Easel: an NVIDIA card, [ComfyUI](https://github.com/comfyanonymous/ComfyUI) with the
files of at least one model, and Easel's small job server:

```
npm run build
py -3.11 -m gen check     # what is found and what is missing
py -3.11 -m gen serve     # Easel with fills: http://127.0.0.1:5010
```

There is a choice of two models in the bar. **Z-Image** draws what you describe ("a glass vase with yellow tulips") and
is free for any use. **Qwen** follows orders about what is already there ("make the spacebar teal"); its licence allows
non-commercial use only. Files, settings and safety are in [`gen/README.md`](gen/README.md).

Only the area around your selection is handed over, only to that server on your own PC, and only when you press the
button. Without the server, or on a copy of Easel hosted elsewhere, the feature isn't there at all.

## Use Easel in your own app

Easel runs in a frame on your page, and one small script connects the two. There is no server part, no build step
and nothing to install.

```
 your app ──── open(), place() ────▶  Easel  ──▶ beforeSave: your rules ──▶ save: your storage
     ▲                                                                            │
     └───────────────── the finished file, with your id and meta ◀────────────────┘
```

```html
<div id="editor" style="height: 100vh"></div>

<script type="module">
  import { mountEasel } from 'https://your-easel.example/embed.js';

  const easel = await mountEasel(document.querySelector('#editor'), {
    beforeSave: file => (file.width > 4000 ? 'Keep it under 4000 px wide.' : true),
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

That is a complete integration: file 42 opens in the editor, Ctrl+S checks the rule and puts the result back, and
if the server turns it down the user is told and the document stays unsaved.

Two things to know first:

- **Load `embed.js` from the same place as Easel**, so the two always match. It finds Easel next to itself; `src`
  in the options points somewhere else.
- **If Easel is on another address than your app, its server has to send two headers.** `Access-Control-Allow-Origin: *`
  on `embed.js`, so your page can load it; and a `frame-ancestors` policy that lists your app, so the browser lets it
  be embedded. `ops/easel.example.caddy` has both. Putting `dist/` in a folder next to your app avoids this.

[`examples/host.html`](examples/host.html) is a small picture library built this way, with rules you can switch on
and off. Run `npm run dev` and open http://localhost:5179/examples/host.html.

### Feeding files in

`open()` takes bytes, not addresses: your app fetches the file with its own login and hands it over, so Easel never
needs access to your storage.

```js
await easel.open({
  data: blob,                       // Blob, File, ArrayBuffer or typed array
  name: 'poster.psd',               // the extension matters: Save keeps the format when it can
  id: '42',                         // yours; comes back on every save
  meta: { album: 'Summer' },        // yours; comes back on every save
});

await easel.place({ data: logo, name: 'logo.png' });   // adds a layer to the open document
```

- Reads PSD, PSB, PNG, JPG, WebP, GIF, AVIF, BMP, SVG and ICO.
- Several documents can be open at once. Opening an `id` that is already open just brings it forward, with its
  edits. To load a newer version from your side, `close()` it first.
- A file that can't be read makes `open()` reject, with the reason in the error message.

### Getting files back

Give Easel a `save` hook and finished files go to your app instead of the user's disk.

```js
save: async file => {
  if (file.reason !== 'save') return false;              // copies and exports: let Easel give them to the user

  const r = await fetch(`/files/${file.documentId}`, { method: 'PUT', body: file.data });
  if (!r.ok) throw new Error(`the server answered ${r.status}`);   // stays unsaved, the user sees this
  return 'Saved to the Summer album.';                   // optional: what to tell the user
}
```

| You return | What happens |
| --- | --- |
| nothing, `true`, or anything else not listed here | It is stored. The document counts as saved. |
| a string | The same, and the user sees that sentence. |
| `false` | Not yours. Easel saves it the normal way: over the file the user opened, or wherever they pick. |
| throw an error | It was not stored. The document stays unsaved and the user sees the message. No answer in 10 minutes counts as this. |

**Look at `reason` before you overwrite anything.** Save As and exports carry the same `documentId` as the original,
but they are copies: an export of a layered PSD is a flat picture.

**Which file you get:** a PNG, JPG or WebP comes back in its own format while it is still a plain picture. Once it has
layers, masks or styles it comes back as a PSD, because anything else would lose them. Everything else Easel opens
(GIF, AVIF, BMP, SVG, ICO) also comes back as a PSD. So store `file.name` with the bytes: its ending can change.

Your app can also fetch the result whenever it likes, without the user saving:

```js
const { name, data } = await easel.read({ format: 'jpg', quality: 85 });   // a preview, a "Publish" button...
```

### Rules on saving

`beforeSave` runs before any file is made, for **every way a file can leave**: Save, Save As, Export As, Quick
Export, and your own `read()`. It can refuse, or change what gets written.

```js
beforeSave: async file => {
  if (file.reason === 'export') return 'Exporting is off for this project.';       // refuse, and say why
  if (file.lost.length) return { allow: false, message: 'This would damage the original.' };
  if (!(await userMayEdit(file.documentId))) return false;                         // refuse
  if (file.meta?.album === 'Web') return { format: 'webp', quality: 80 };          // allow, but as WebP
  if (file.meta?.album) return { name: `${file.meta.album}-${file.documentId}` };  // allow, under another name
}
```

| You return | What happens |
| --- | --- |
| nothing, or `true` | Go ahead. |
| `false` | Refused, with a standard message. |
| a string | Refused, and the user sees that sentence. |
| `{ name, format, quality }` | Go ahead with these changes; leave out what should stay. The name's ending follows the format. |
| `{ allow: false, message }` | Refused, with your message. |
| throw an error, or no answer in 30 seconds | Refused. A rule that can't be checked never lets a file through. |

A new name or format never replaces the file the user opened: Easel asks where the new one should go. Build names from
things that stay the same, as above; adding to `file.name` would add again on every save.

**Asking for `png`, `jpg` or `webp` makes a flat copy.** If the document has layers, they stay in the editor and the
document still counts as unsaved, so nobody closes it thinking the layers are stored.

What a rule can look at:

| Field | |
| --- | --- |
| `documentId`, `meta` | What you passed to `open()`. A document the user opened inside Easel has a made-up, unique id and no `meta`. |
| `reason` | `'save'`, `'saveAs'` (a copy), `'export'` (Export As, Quick Export) or `'read'` (your own call) |
| `name`, `format` | What Easel is about to write: `psd`, `psb`, `png`, `jpg` or `webp` |
| `width`, `height` | Pixels of the file being written |
| `layers` | How many layers the document has |
| `lost` | Sentences about things the opened file had that this save can't keep (say, 16-bit colour) |

### Following along

```js
onChange: docs => { publishButton.disabled = docs.some(d => d.dirty); }
```

`onChange` gets the list of open documents after every edit, and whenever one is opened, saved, closed or brought
forward. The rest is there when you need it:

```js
await easel.save('42');                      // as if the user pressed Ctrl+S
await easel.close('42');                     // asks about unsaved changes; false if the user kept it open
await easel.close('42', { force: true });    // doesn't ask
await easel.documents();                     // the same list onChange gets
easel.destroy();                             // takes Easel out of the page; unsaved work is gone
```

`save()` resolves to false if it was refused or cancelled. With nothing to save it resolves to true and your hooks
aren't asked; use `read()` to get the file anyway.

Calls run one at a time, in order. They wait while the user is in a dialog or in the middle of a brush stroke, and
apply text or a transform in progress first. The one thing that can't work is waiting for such a call **inside a
hook**: the call waits for the hook, and the hook for the call, until time runs out. (`documents()` is fine.)

If the frame reloads, or your page moves it to another place, Easel starts empty but keeps your hooks. Calls that were
still waiting reject.

## Rules for your own copy

No second app needed: if you host Easel, `easel.config.js` next to its `index.html` takes the same hooks, for
everyone who uses that copy. It is read when Easel starts, so there is nothing to rebuild; edit it in `dist/`, or
in `public/` to have `npm run build` include it.

```js
export default {
  beforeSave: file => (file.width * file.height > 50e6 ? 'Keep pictures under 50 megapixels.' : true),

  // Store on this server instead of the user's disk.
  save: async file => {
    if (file.reason !== 'save') return false;
    const r = await fetch(`/files/${encodeURIComponent(file.documentId)}`, { method: 'PUT', body: file.data });
    if (!r.ok) throw new Error(`the server answered ${r.status}`);
  },

  // Open something as soon as Easel is up. `easel` has the same calls as above.
  start: async easel => {
    const id = new URLSearchParams(location.search).get('file');
    if (id) await easel.open({ id, name: `${id}.psd`, data: await (await fetch(`/files/${id}`)).blob() });
  },
};
```

- If the file is missing, broken, or has a setting Easel doesn't know (`beforesave`), Easel shows the problem and does
  not start, so a typo can't switch your rules off.
- When Easel is also embedded, both sets of hooks apply and either can refuse. For `beforeSave` the rules here come
  last, so an embedding app can't undo them. For `save` the one here is asked first, and the first that doesn't return
  `false` gets the file.
- The example security policy only lets Easel talk to its own server. For another one, add it to `connect-src`.

## Reference

The exact contract, with a comment on every field, is [`public/embed.d.ts`](public/embed.d.ts). It is served next to
`embed.js`, and Easel itself is compiled against it. In TypeScript, copy it next to your code and load the script like
this (`meta` is `unknown`, so cast it in your hooks):

```ts
const url = 'https://your-easel.example/embed.js';
const { mountEasel } = await import(/* @vite-ignore */ url) as typeof import('./embed');
```

| `mountEasel(element, options)` | |
| --- | --- |
| `beforeSave(request)` | The rules. See [Rules on saving](#rules-on-saving). |
| `save(output)` | Gets the file: everything in the request, plus `data`, a Blob. |
| `onChange(documents)` | The open documents changed. |
| `src` | Address of Easel. Default: where `embed.js` came from. |
| `timeout` | Milliseconds to wait for Easel to load. Default 20000. |

| Returned object | |
| --- | --- |
| `open({ data, name, id?, meta? })` | Open a document. Resolves to its description. |
| `place({ data, name }, documentId?)` | Add a picture as a layer, centred and shrunk to fit. |
| `read({ documentId?, format?, quality? })` | The document as `{ name, format, data }`. PSD unless you say otherwise. |
| `save(documentId?)` | Start a save, as Ctrl+S would. Resolves to false if it was refused or cancelled. |
| `close(documentId?, { force? })` | Close a document. Resolves to false if the user kept it open. |
| `documents()` | `[{ id, name, width, height, dirty, active, meta }]` |
| `iframe`, `destroy()` | The frame itself, and taking it away. |

Without a `documentId`, a call goes to the document on screen. Every call returns a promise, and rejects with a
readable message when something is wrong; a refused `read()` rejects with the rule's own sentence.

## Who may embed it, and what the hooks don't cover

- **Embedding is allowed by the server that hosts Easel**, not by Easel. The example config allows only its own
  origin. If you serve `dist/` without a `frame-ancestors` policy, any site can put it in a frame.
- An embedding page gets a private channel to the frame it created, and only to that. It can't see documents open in
  other tabs. It does get whatever the user saves in its frame when it has a `save` hook.
- **Rules are for keeping work tidy, not for keeping secrets.** They cover every way Easel writes a file. They don't
  cover copying pixels to the clipboard, taking a screenshot, or a user with the browser's developer tools. Check
  anything that matters again on your server.
- Inside a page from another site, browsers don't offer their "save to this file" picker. Files your `save` hook
  leaves to Easel become downloads there.
- Built and tested in Chromium browsers (Chrome, Edge).

## Credits

PSD parsing by [ag-psd](https://github.com/Agamnentzar/ag-psd), adjustment maths adapted from
[PhotoCraft](https://github.com/storytold/photocraft), icons by [Lucide](https://lucide.dev). Notices are in
`public/licenses.txt`. MIT licensed.
