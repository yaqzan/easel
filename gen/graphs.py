"""One ComfyUI graph per model, stock nodes only. comfy.py reads progress by node name: 'ks' draws, 'dec' and
'out' finish, everything else counts as loading. `files` says which model files a graph needs and where they live."""


def node(kind: str, **inputs) -> dict:
    return {'class_type': kind, 'inputs': inputs}


def zimage(files: dict, picture: str, mask: str, prompt: str, w: int, h: int, seed: int, whole: bool = False) -> dict:
    """Z-Image Turbo with its fill control file. It draws a scene, so the words describe what should be there."""
    strength, steps = 1.0, 8
    grow = 16  # pixels past the selection it may redraw, so edges can blend
    remove = 'empty plain background, the surroundings carry on without a break, nothing there, photograph'
    return {
        'unet': node('UNETLoader', unet_name=files['unet'], weight_dtype='default'),
        'clip': node('CLIPLoader', clip_name=files['clip'], type='lumina2', device='default'),
        'vae': node('VAELoader', vae_name=files['vae']),
        'patch': node('ModelPatchLoader', name=files['patch']),
        'img': node('LoadImage', image=picture),
        'msk': node('LoadImageMask', image=mask, channel='red'),
        'pos': node('CLIPTextEncode', clip=['clip', 0], text=prompt or remove),
        'neg': node('ConditioningZeroOut', conditioning=['pos', 0]),
        'cn': node('ZImageFunControlnet', model=['unet', 0], model_patch=['patch', 0], vae=['vae', 0], strength=strength,
                   inpaint_image=['img', 0], mask=['msk', 0]),
        'ms': node('ModelSamplingAuraFlow', model=['cn', 0], shift=3),
        # Start from the real picture and hold everything outside the mask at every step.
        'enc': node('VAEEncode', pixels=['img', 0], vae=['vae', 0]),
        'big': node('GrowMask', mask=['msk', 0], expand=grow, tapered_corners=True),
        'nm': node('SetLatentNoiseMask', samples=['enc', 0], mask=['big', 0]),
        'ks': node('KSampler', model=['ms', 0], positive=['pos', 0], negative=['neg', 0], latent_image=['nm', 0], seed=seed,
                   steps=steps, cfg=1, sampler_name='res_multistep', scheduler='simple', denoise=1),
        'dec': node('VAEDecode', samples=['ks', 0], vae=['vae', 0]),
        'out': node('PreviewImage', images=['dec', 0]),
    }


def qwen(files: dict, picture: str, mask: str, prompt: str, w: int, h: int, seed: int, whole: bool = False,
         reference: str | None = None) -> dict:
    """Qwen-Image 2.1 Turbo. It follows orders and has no mask input, so a red line just outside the selection shows
    it where; the line lies outside what Easel pastes back. With everything selected (whole) there is no outside, so no line.
    The model knows its pictures as <image1>, the one it changes and whose size it keeps, and <image2>, the reference."""
    line = 4  # pixels
    sigmas = '1.0, 0.978453, 0.95418, 0.926626, 0.89508, 0.845148, 0.704534, 0.414568, 0'  # Turbo's own 8 steps
    words = 'Inside the area outlined in red, {}. Remove the red outline. Keep everything else exactly the same.'
    remove = 'remove what is there together with its shadow, and carry on the surrounding background'
    what = prompt.rstrip(' .')
    if reference:
        what = what or 'take away what is in the way and show the rest of the person or thing behind it, joined without a break to the part that can be seen'
        order = (f'In <image1>, {"" if whole else "inside the area outlined in red, "}{what}. Use <image2> only as a reference for what the person or thing '
                 'looks like: the same body, clothes, colours and details. Do not copy its pose, framing or background. Keep the pose, viewpoint, scale and light of <image1>. '
                 + ('' if whole else 'Remove the red outline. ') + 'Keep everything else in <image1> exactly the same.')
    else:
        order = prompt or remove if whole else words.format(what or remove)
    return {
        'unet': node('UNETLoader', unet_name=files['unet'], weight_dtype='default'),
        'clip': node('CLIPLoader', clip_name=files['clip'], type='qwen_image', device='default'),
        'vae': node('VAELoader', vae_name=files['vae']),
        'img': node('LoadImage', image=picture),
        'msk': node('LoadImageMask', image=mask, channel='red'),
        # Anything selected at all counts as inside, or a soft edge would get red ink on it.
        'all': node('ThresholdMask', mask=['msk', 0], value=0.0),
        'big': node('GrowMask', mask=['all', 0], expand=line, tapered_corners=False),
        'ring': node('MaskComposite', destination=['big', 0], source=['all', 0], x=0, y=0, operation='subtract'),
        'red': node('EmptyImage', width=w, height=h, batch_size=1, color=0xFF0000),
        'lined': node('ImageCompositeMasked', destination=['img', 0], source=['red', 0], x=0, y=0, resize_source=False,
                      mask=['ring', 0]),
        'cache': node('QwenImage21Cache', model=['unet', 0], device='auto', dtype='default'),
        # resolution 0 keeps the picture at its own size. Safe only because the server refuses big ones.
        'enc': node('TextEncodeQwenImage21', clip=['clip', 0], vae=['vae', 0], prompt=order, negative_prompt='', resolution=0,
                    **{'images.image_1': ['lined', 0]}, **({'images.image_2': ['ref', 0]} if reference else {})),
        **({'ref': node('LoadImage', image=reference)} if reference else {}),
        'noise': node('RandomNoise', noise_seed=seed),
        'smp': node('KSamplerSelect', sampler_name='euler'),
        'sig': node('ManualSigmas', sigmas=sigmas),
        'gd': node('CFGGuider', model=['cache', 0], positive=['enc', 0], negative=['enc', 1], cfg=1),
        'ks': node('SamplerCustomAdvanced', noise=['noise', 0], guider=['gd', 0], sampler=['smp', 0], sigmas=['sig', 0],
                   latent_image=['enc', 2]),
        'dec': node('VAEDecode', samples=['ks', 0], vae=['vae', 0]),
        'out': node('PreviewImage', images=['dec', 0]),
    }


# In the order the page lists them. reference: its graph takes a second picture to go by.
# files: what for -> (folders under ComfyUI's models/ it can be in, name).
MODELS = {
    'zimage': {
        'name': 'Z-Image', 'graph': zimage,
        'note': 'Best for adding something new. Describe it, like "a glass vase with yellow tulips".',
        'ask': 'What should be there? Empty removes it',
        'files': {
            'unet': (('diffusion_models', 'unet'), 'z_image_turbo_int8_convrot.safetensors'),
            'clip': (('text_encoders', 'clip'), 'qwen_3_4b_fp8_mixed.safetensors'),
            'vae': (('vae',), 'ae.safetensors'),
            'patch': (('model_patches',), 'Z-Image-Turbo-Fun-Controlnet-Union-2.1-lite-2602-8steps.safetensors'),
        },
    },
    'qwen': {
        'name': 'Qwen', 'graph': qwen, 'reference': True,
        'note': 'Best for changing what is there. Say what to do, like "make the shirt red".',
        'ask': 'What should change? Empty removes it',
        'files': {
            'unet': (('diffusion_models', 'unet'), 'qwen_image_2.1_turbo_int8_convrot.safetensors'),
            'clip': (('text_encoders', 'clip'), 'qwen3vl_8b_w4a8.safetensors'),
            'vae': (('vae',), 'qwen_image_2.1_vae_bf16.safetensors'),
        },
    },
}
