# The job server behind "Fill with a prompt"

Easel is a static page. This optional server lets it fill a selection from a few words, using an image model on your
own PC. It serves the built app and keeps the list of fills, and [ComfyUI](https://github.com/Comfy-Org/ComfyUI) does the
drawing. Nothing leaves the PC. It needs Windows and Python 3.11, and has no packages to install.

The steps to set it up are in [INSTALL.md](../INSTALL.md#5-optional-fill-with-a-prompt). Run everything from the repo
folder:

```powershell
npm run build
py -3.11 -m gen check            # what is found: engine, model files, memory. Starts nothing.
py -3.11 -m gen serve            # http://127.0.0.1:5010
py -3.11 -m gen serve --fake 20  # no model: a fill takes 20 seconds and gives the picture back unchanged
py -3.11 -m unittest discover -s gen/tests -t .
```

Open that address by typing it or from a bookmark. A link on another website is refused, like everything else other
sites send. `--port` picks another port.

With `--fake`, "colour" in the prompt gives a flat colour and "fail" makes the fill fail.

## Models

Both run in ComfyUI 0.37 or newer with stock nodes. One is enough. A model whose files are missing is listed in Easel
but can't be picked.

- **Z-Image** draws what you describe ("a glass vase with yellow tulips"). It's best for adding something new. Its
  licence, Apache 2.0, allows any use.
- **Qwen** follows orders about what is already there ("make the spacebar teal"). It's the only one that can also look at
  a reference photo. Its
  [licence](https://huggingface.co/Qwen/Qwen-Image-2.1/blob/main/LICENSE) allows non-commercial use only.

Put each file in the folder shown, under ComfyUI's `models/`:

| model | file | folder | size | from |
|---|---|---|---|---|
| Z-Image | `z_image_turbo_int8_convrot.safetensors` | `diffusion_models` | 6.2 GB | [Comfy-Org/Z-Image-Turbo][z] |
| Z-Image | `qwen_3_4b_fp8_mixed.safetensors` | `text_encoders` | 5.6 GB | [Comfy-Org/Z-Image-Turbo][z] |
| Z-Image | `ae.safetensors` | `vae` | 0.3 GB | [Comfy-Org/Z-Image-Turbo][z] |
| Z-Image | `Z-Image-Turbo-Fun-Controlnet-Union-2.1-lite-2602-8steps.safetensors` | `model_patches` | 2.0 GB | [alibaba-pai][zc] |
| Qwen | `qwen_image_2.1_turbo_int8_convrot.safetensors` | `diffusion_models` | 7.3 GB | [Comfy-Org/Qwen-Image-2.1][q] |
| Qwen | `qwen3vl_8b_w4a8.safetensors` | `text_encoders` | 6.3 GB | [Comfy-Org/Qwen-Image-2.1][q] |
| Qwen | `qwen_image_2.1_vae_bf16.safetensors` | `vae` | 0.7 GB | [Comfy-Org/Qwen-Image-2.1][q] |

[z]: https://huggingface.co/Comfy-Org/Z-Image-Turbo/tree/main/split_files
[zc]: https://huggingface.co/alibaba-pai/Z-Image-Turbo-Fun-Controlnet-Union-2.1/tree/main
[q]: https://huggingface.co/Comfy-Org/Qwen-Image-2.1/tree/main

## Settings

Copy `gen/config.example.json` to `gen/config.json` (gitignored) and restart the server after a change.

| key | what it does |
|---|---|
| `comfy` | ComfyUI's address. |
| `folder` | The folder with ComfyUI's `main.py`. Model files are looked for in `models/` there. |
| `start` | The command that starts ComfyUI, one list item per word, run in `folder`. Give Python's full path: that is how a copy that is still starting is recognised. |
| `idleMinutes` | ComfyUI is ended after this long without work, but only if this server started it and its queue is empty. |
| `files` | Other model file names, like `{"zimage": {"clip": "qwen_3_4b_fp4_mixed.safetensors"}}`. The names and roles are at the end of `graphs.py`. |
| `notify` | A command that tells you when the queue is through, or `null`. It gets a title and a message as its last two arguments ("Fill ready", "beach.psd, took 14m") and runs only after a fill of more than 2 minutes. Your prompt is never in it. |

## Keep it on this PC

A request here costs minutes of graphics card time, and the answers hold your pictures. The server listens on 127.0.0.1,
refuses anything that came through a tunnel or proxy, and refuses other websites. Don't put a proxy in front of it, and
never expose ComfyUI's own port: whoever reaches that can run anything it can.

## Where things are

- `gen/state/jobs/<id>/`: one folder per fill with its pictures, removed 30 days after it finished or when you remove it
  in Easel. ComfyUI keeps copies in its temp folder until it starts again.
- `gen/state/gen.log`: what went wrong, without prompts. `gen/state/comfyui.log`: ComfyUI's own output, when started
  from here.
- `gen/state/times.json`: the last 10 durations per model, with and without a reference photo, which the time estimates come from.

`jobs.py` keeps the list and works through it, `comfy.py` talks to ComfyUI, `graphs.py` has one recipe per model with
its knobs at the top, `server.py` is the web side, and `system.py` asks Windows. What the page and the server say to each
other is in `src/features/fill/contract.ts`.
