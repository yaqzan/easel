# The job server behind "Fill with a prompt"

Easel stays a static page. This optional server lets it fill a selection from a few words, using an image model on
your own PC. It serves the built app and keeps the list of fills; [ComfyUI](https://github.com/comfyanonymous/ComfyUI)
does the drawing. Nothing leaves the PC. Windows, Python 3.11, no packages to install.

```
npm run build
py -3.11 -m gen check            # what is found: engine, model files, memory. Starts nothing.
py -3.11 -m gen serve            # http://127.0.0.1:5010
py -3.11 -m gen serve --fake 20  # no model: a fill takes 20 seconds and gives the picture back unchanged
py -3.11 -m unittest discover -s gen/tests -t .
```

Open that address by typing it or from a bookmark. A link on another website is refused, like everything else other sites send.

With `--fake`, "colour" in the prompt gives a flat colour and "fail" makes the fill fail.

## Settings

Copy `config.example.json` to `config.json` (not tracked) and restart the server.

| key | |
|---|---|
| `comfy` | ComfyUI's address. |
| `folder` | The folder with ComfyUI's `main.py`. Model files are looked for in `models/` there. |
| `start` | The command that starts ComfyUI, one list item per word, run in `folder`. Give Python's full path: that is how a copy that is still starting is recognised. |
| `idleMinutes` | ComfyUI is ended after this long without work, but only if this server started it and its queue is empty. |
| `files` | Other model file names, like `{"zimage": {"clip": "qwen_3_4b_fp4_mixed.safetensors"}}`. The names and roles are at the end of `graphs.py`. |
| `notify` | A command that tells you when the queue is through, or `null`. It gets a title and a message as its last two arguments ("Fill ready", "beach.psd, took 14m") and runs only after a fill of more than 2 minutes. Your prompt is never in it. |

## Models

Both run in ComfyUI 0.37 or newer with stock nodes. A model whose files are missing is listed but can't be picked.

- **Z-Image**: `z_image_turbo_int8_convrot`, `qwen_3_4b_fp8_mixed`, `ae` and `Z-Image-Turbo-Fun-Controlnet-Union-2.1-lite-2602-8steps`.
- **Qwen**: `qwen_image_2.1_turbo_int8_convrot`, `qwen3vl_8b_w4a8` and `qwen_image_2.1_vae_bf16`. Its licence allows
  non-commercial use only.

## Keep it on this PC

A request here costs minutes of graphics card time and the answers hold your pictures. The server listens on 127.0.0.1,
refuses anything that came through a tunnel or proxy, and refuses other websites. Don't put a proxy in front of it, and
never expose ComfyUI's own port: whoever reaches that can run anything it can.

## Where things are

- `state/jobs/<id>/`: one folder per fill with its pictures, removed 30 days after it finished or when you remove it
  in Easel. ComfyUI keeps copies in its temp folder until it starts again.
- `state/gen.log`: what went wrong, without prompts. `state/comfyui.log`: ComfyUI's own output, when started from here.
- `state/times.json`: the last 10 durations per model, which the time estimates come from.

`jobs.py` keeps the list and works through it, `comfy.py` talks to ComfyUI, `graphs.py` has one recipe per model with
its knobs at the top, `server.py` is the web side, `system.py` asks Windows. What the page and the server say to each
other is in `src/features/fill/contract.ts`.
