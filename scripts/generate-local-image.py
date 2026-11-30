"""Offline SDXL adapter for Novel Studio. Reads one validated request from stdin."""
import argparse
import ctypes
import json
import os
import sys
import threading
import time
from pathlib import Path


def event(**value):
    print('NOVEL_IMAGE_EVENT ' + json.dumps(value, ensure_ascii=False), flush=True)


def watch_parent(pid):
    # Windows service can be terminated externally. Do not leave its GPU worker orphaned.
    if os.name != 'nt':
        return
    from ctypes import wintypes
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    kernel.WaitForSingleObject.restype = wintypes.DWORD
    handle = kernel.OpenProcess(0x00100000, False, pid)
    if not handle:
        os._exit(99)
    while True:
        if kernel.WaitForSingleObject(handle, 2000) != 0x102:
            os._exit(99)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--model-root', type=Path, required=True)
    parser.add_argument('--checkpoint', choices=['1200', '1600'], required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--parent-pid', type=int, required=True)
    args = parser.parse_args()
    threading.Thread(target=watch_parent, args=(args.parent_pid,), daemon=True).start()
    p = json.load(sys.stdin)
    p['qualityTags'] = True
    root = args.model_root.resolve()
    os.environ['HF_HOME'] = str(root / 'models/hf-cache')
    os.environ['TOKENIZERS_PARALLELISM'] = 'false'
    event(progress='正在加载本地生图环境')
    import torch
    from diffusers import StableDiffusionXLPipeline, EulerAncestralDiscreteScheduler, EulerDiscreteScheduler, DPMSolverMultistepScheduler
    from transformers import CLIPTokenizer
    from PIL.PngImagePlugin import PngInfo
    from safetensors import safe_open

    if not torch.cuda.is_available():
        raise ValueError('没有找到可用的 CUDA 显卡')
    checkpoint = root / 'models/merged' / f'ponyRealism_v22_yaya_{args.checkpoint}_w1.safetensors'
    if not checkpoint.is_file():
        raise ValueError(f'{args.checkpoint} 合并模型不存在')
    with safe_open(str(checkpoint), framework='pt', device='cpu') as weights:
        recipe = json.loads((weights.metadata() or {}).get('yaya_merge', 'null'))
    if not recipe or recipe.get('training_steps') != int(args.checkpoint) or recipe.get('baked_lora_strength') != 1.0:
        raise ValueError('模型合并记录不匹配，需要对应训练步数、强度 1.0 的独立合并模型')
    checkpoint_info = {'id': args.checkpoint, 'filename': checkpoint.name,
                       'trainingSteps': recipe['training_steps'], 'bakedLoraStrength': recipe['baked_lora_strength']}
    sidecar = checkpoint.with_suffix('.json')
    if sidecar.is_file():
        record = json.loads(sidecar.read_text(encoding='utf-8'))
        if record.get('file') == checkpoint.name and record.get('bytes') == checkpoint.stat().st_size:
            checkpoint_info['manifestSha256'] = record.get('sha256')
    prompt = ', '.join(v for v in ['score_9, score_8_up, score_7_up', p['trigger'], p['prompt']] if v)
    negative = p['negative']
    # SDXL's two CLIP encoders truncate independently. Reject before loading 7 GB of weights.
    for folder in ['tokenizer', 'tokenizer_2']:
        tokenizer = CLIPTokenizer.from_pretrained(str(root / 'models/sdxl_config' / folder), local_files_only=True)
        for label, text in [('提示词（含触发词和质量标签）', prompt), ('负面提示词', negative)]:
            tokens = len(tokenizer(text, truncation=False)['input_ids'])
            if tokens > tokenizer.model_max_length:
                raise ValueError(f'{label}过长：{tokens}/{tokenizer.model_max_length} tokens，请缩短后重试。没有截断或开始出图。')
    started = time.perf_counter()
    torch.set_num_threads(8)
    torch.cuda.reset_peak_memory_stats()
    event(progress=f'正在加载丫丫 {args.checkpoint} 合并模型')
    pipe = StableDiffusionXLPipeline.from_single_file(
        str(checkpoint),
        config=str(root / 'models/sdxl_config'), local_files_only=True,
        dtype=torch.float16, add_watermarker=False,
    )
    if p['sampler'] == 'dpmpp-2m-karras':
        pipe.scheduler = DPMSolverMultistepScheduler.from_config(pipe.scheduler.config, algorithm_type='dpmsolver++', solver_order=2, use_karras_sigmas=True)
    else:
        scheduler = {'euler-a': EulerAncestralDiscreteScheduler, 'euler': EulerDiscreteScheduler}[p['sampler']]
        pipe.scheduler = scheduler.from_config(pipe.scheduler.config)
    # These checkpoints already contain the LoRA at strength 1.0. Never apply it twice.
    pipe.vae.enable_tiling()
    if p['offload'] == 'sequential':
        pipe.enable_sequential_cpu_offload()
    else:
        pipe.enable_model_cpu_offload()
    pipe.set_progress_bar_config(disable=True)

    def progress(_pipe, step, _timestep, callback_kwargs):
        event(progress=f"本地绘制 · {step + 1}/{p['steps']} 步" if step + 1 < p['steps'] else '正在解码并保存图片')
        return callback_kwargs

    image = pipe(prompt=prompt, negative_prompt=negative,
                 num_inference_steps=p['steps'], guidance_scale=p['cfg'],
                 width=p['width'], height=p['height'],
                 generator=torch.Generator(device='cpu').manual_seed(p['seed']),
                 callback_on_step_end=progress).images[0]
    metadata = {'prompt': prompt, 'negative_prompt': negative, 'parameters': p,
                'checkpoint': checkpoint_info, 'merged_checkpoint': recipe, 'extra_lora_loaded': False,
                'gpu': torch.cuda.get_device_name(),
                'peak_allocated_gib': torch.cuda.max_memory_allocated() / 1024 ** 3,
                'elapsed_seconds': time.perf_counter() - started,
                'origin': 'AI-generated image, Novel Studio local SDXL'}
    pnginfo = PngInfo()
    pnginfo.add_text('generation', json.dumps(metadata, ensure_ascii=False))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    temporary = args.output.with_suffix('.png.tmp')
    image.save(temporary, format='PNG', pnginfo=pnginfo)
    temporary.replace(args.output)
    args.output.with_suffix('.json').write_text(json.dumps(metadata, ensure_ascii=False, indent=2), encoding='utf-8')
    event(progress='图片已保存')


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        message = str(exc)
        if 'out of memory' in message.lower():
            message = '显存不足，请结束其他 GPU 任务，或选择“更省显存”后重试。'
        event(error=message[:2000])
        sys.exit(1)
