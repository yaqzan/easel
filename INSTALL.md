# Installing Easel

Written so that a coding agent can follow it from top to bottom, and a person can too. Each step ends with a check. Don't
go on until it passes.

**If you are an agent, first:**

- Work in the folder you cloned. The files with a user's own settings are `ops/easel.caddy`, `ops/cloudflared-config.yml`
  and `gen/config.json`. They are gitignored; don't put the user's details in tracked files.
- `AGENTS.md` is for changing the code. Parts of it describe the author's own computer (the deploy command, the
  watchdog task), so don't run those here.
- **Ask user** marks a step that needs their choice, their login, their money or a big download. Do the rest without
  asking.
- Never put the job server for prompt fills (`gen/`, port 5010) or ComfyUI behind a proxy or tunnel, and never loosen
  the security policy in `ops/easel.example.caddy` beyond what a step here says.
- Don't run `npm audit fix --force`. The warnings `npm install` prints are about build tools, and
  `npm audit --omit=dev` finds nothing in what the page itself uses.

Steps 1 and 2 give a working editor on this computer. The rest are optional.

## 1. Check what's there

| need | check | if it's missing |
|---|---|---|
| Node.js 22.12 or newer (22, 24 or 26 and up) | `node --version` | https://nodejs.org, the LTS version |
| Git | `git --version` | https://git-scm.com/downloads |
| Chrome or Edge | | Easel is built and tested in these two |

Easel itself runs anywhere Node does. It has been built and tested on Windows. Prompt fills (step 5) are Windows only.

## 2. Install and start

```bash
git clone https://github.com/yaqzan/easel
cd easel
npm install
npm test
npm run build
npx vite preview --host 127.0.0.1 --port 4173
```

`npm run build` checks the types and writes the finished app to `dist/`. The last command serves it and keeps running:
leave it open, or start it in the background.

**Check:** the tests end with `40 passed | 2 skipped` (the skipped ones need a sample PSD that isn't in the repo), the
build ends with `built in`, and this prints `200`:

```bash
curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:4173/
```

In PowerShell that is `(Invoke-WebRequest -UseBasicParsing http://127.0.0.1:4173/).StatusCode`. The user can now open
http://127.0.0.1:4173 and drop a picture on the window. Port taken? Change `--port`.

To use Easel on this computer now and then, this is all you need. To change its code, run `npm run dev` instead, which
serves the source at http://127.0.0.1:5179 (another port: `npm run dev -- --port <n>`). The first time, it reloads the
page a few seconds after you open a picture, and the picture closes. Open it again.

## 3. Optional: host it

`dist/` works on any web server or static host, at any address or in a subfolder. **Ask user** where they want it.

Two things matter wherever it goes:

- **HTTPS.** On plain `http`, browsers switch off features Easel needs, except at `127.0.0.1` and `localhost`.
- **A security policy.** The `Content-Security-Policy` header in [`ops/easel.example.caddy`](ops/easel.example.caddy)
  keeps the page from sending anything to another server, and keeps other sites from putting Easel in a frame. Send the
  same header from another web server.

With [Caddy](https://caddyserver.com/docs/install), on this computer:

1. Copy `ops/easel.example.caddy` to `ops/easel.caddy`.
2. In the copy, replace `<path-to-easel>` with the full path of the repo folder, written with forward slashes. On
   Windows it starts with the drive letter, even in Git Bash: `C:/path/to/easel/dist`. Put the whole path in double
   quotes if it has a space in it.
3. Start it. The command keeps running:

   ```bash
   caddy run --config ops/easel.caddy --adapter caddyfile
   ```

**Check:** the answer is `200` and has the policy in it:

```bash
curl -s -D - -o /dev/null http://127.0.0.1:5009/
```

Look for `HTTP/1.1 200 OK` and a `Content-Security-Policy` line. In PowerShell, write `curl.exe` and `-o NUL`. Port 5009
taken? Change `:5009` in `ops/easel.caddy`.

This listens on 127.0.0.1 only. To put it on the internet, either serve `dist/` from a host you already have, or use a
Cloudflare tunnel, which needs a domain on Cloudflare and `cloudflared`. **Ask user** first: anyone can then open the
editor. Their pictures stay on their own computer, because Easel has no uploads.

1. **Ask user** to run `cloudflared tunnel login` and pick their domain. Then run `cloudflared tunnel create easel`.
2. Copy `ops/cloudflared-config.example.yml` to `ops/cloudflared-config.yml`, and fill in the tunnel id, the path to its
   credentials file and the name you want, such as `easel.example.com`. If you changed the port, change it here too.
3. `cloudflared tunnel --config ops/cloudflared-config.yml route dns <tunnel-id> easel.example.com`
4. `cloudflared tunnel --config ops/cloudflared-config.yml run easel` (keeps running)

**Check:** `curl -s -o /dev/null -w "%{http_code}" https://easel.example.com/` prints `200`.

## 4. Optional: keep it running on Windows

`ops/windows/install-tasks.ps1` registers a scheduled task, "Easel Watchdog". Every 5 minutes and at logon it checks the
Caddy server, the tunnel if `ops/cloudflared-config.yml` exists, and the fill server if `gen/config.json` exists, and
starts what is down. It needs `ops/easel.caddy` from step 3 and `caddy` on the PATH. The folder's path must not have a
space in it.

**Ask user** first, since this changes their computer outside the folder:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File ops\windows\install-tasks.ps1
```

If you changed the port in step 3, add `-Port <n>`.

**Check:** `Get-ScheduledTask -TaskName 'Easel Watchdog'` lists it, and within 6 minutes the last line of
`ops\windows\logs\watchdog.log` says `all up`.

## 5. Optional: fill with a prompt

Easel can fill a selection from a few words, drawn by an image model on this PC. **Ask user** before starting. It needs:

- Windows and an NVIDIA card. I use one with 11 GB of memory.
- About 25 GB of free memory (RAM and page file together) while it draws.
- ComfyUI, plus about 14 GB of model files for one model or 29 GB for both.
- Python 3.11 with the `py` launcher: `py -3.11 --version`. https://www.python.org/downloads/ if it's missing.

1. Try it without a model first. Run `py -3.11 -m gen serve --fake 5` (keeps running) and open http://127.0.0.1:5010.
   Open a picture, select an area, press Alt+G and type `colour`: after about 5 seconds there is a flat colour to add.
   Stop the server afterwards.

   **Check:** `(Invoke-RestMethod http://127.0.0.1:5010/gen/status).models` lists Z-Image and Qwen.
2. **Ask user** which model they want. Z-Image adds new things and is free for any use. Qwen changes what is there, and
   its licence allows non-commercial use only.
3. Install [ComfyUI](https://github.com/Comfy-Org/ComfyUI#installing), version 0.37 or newer, if it isn't there. Start it
   once by itself to see that it works, then close it.
4. **Ask user** before downloading: the files, folders and sizes are in the table in
   [`gen/README.md`](gen/README.md#models).
5. Copy `gen/config.example.json` to `gen/config.json`. Set `folder` to the folder with ComfyUI's `main.py`, and `start`
   to the full path of the Python that runs ComfyUI, followed by `main.py`. Use forward slashes.

   **Check:** `py -3.11 -m gen check` starts nothing and lists what it finds. The chosen model says `ready`, and the
   last line doesn't end in `fills would wait for memory`.
6. `py -3.11 -m gen serve` (keeps running). It starts ComfyUI by itself when there is something to draw.

   **Check:** `(Invoke-RestMethod http://127.0.0.1:5010/gen/status).models` shows `ready` as `True` for the chosen model.

Use Easel at http://127.0.0.1:5010 for fills: the copies from steps 2 and 3 don't have the feature. Type the address or
use a bookmark, because the server refuses links from other websites. Don't host this one for others.

## 6. Optional: put it inside another app

[docs/embedding.md](docs/embedding.md) is the manual. To see it work first, run `npm run dev` and open
http://localhost:5179/examples/host.html. Use `localhost` here, so that the example app and Easel count as two different
sites. It shows a small picture library beside the editor, and Save puts the picture back in the library. On a fresh copy
the page reloads once, a few seconds after you open the first picture. Open it again.

If the app and Easel have different addresses, Easel's server has to allow it. In `ops/easel.caddy`, add the app's address
after `frame-ancestors 'self'`, like `frame-ancestors 'self' https://app.example.com`, and restart Caddy. **Ask user** for
the address: whoever is on that list can show Easel in a page of theirs.

**Check:** the header names the app, and `embed.js` can be loaded from other sites:

```bash
curl -s -D - -o /dev/null http://127.0.0.1:5009/embed.js
```

The answer has `Access-Control-Allow-Origin: *`, and the app's address after `frame-ancestors`. If the frame stays empty,
the browser's console says which address was refused.

## Updating

```bash
git pull
npm install
npm run build
```

A new build is live at once, and Caddy doesn't need a restart. Restart `gen serve` if you use it. A build replaces
everything in `dist/`, so keep changes to `easel.config.js` in `public/`, where the build copies them from. That file is
tracked, so `git pull` stops if both sides changed it.

## Removing it

1. Stop the servers you started. If you registered the task, remove it before that:
   `Unregister-ScheduledTask -TaskName 'Easel Watchdog'`.
2. For a tunnel, `cloudflared tunnel delete easel`, and remove its DNS record at Cloudflare.
3. Delete the folder. Saved pictures aren't in it, but `gen/state/` holds the prompt fills of the last 30 days.
4. The list of recent files and the settings are in the browser: clear the site data for the address you used.

ComfyUI and its model files are separate and stay where they are.
