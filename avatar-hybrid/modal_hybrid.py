"""ENARA hybrid LIVE full-body avatar, test 1 (m2): a per-teacher library of real-looking Wan 2.2 clips that all
start and end in one neutral pose, chained live by state, MuseTalk 1.5 redraws the mouth, our board on top.

    modal run avatar-hybrid/modal_hybrid.py --stage <stage> --arg <arg> --out out

Stages (run.json "jobs" lists "stage" or "stage:arg"):
  frame     H100  start frame: BiRefNet cut-out of m2 placed at v4's spot in the plate, Qwen-Image-Edit-2511 harmonise
  wantest   H100  dry run: one clip plain I2V vs last-frame-anchored, at the window size
  clips     H100  the clip library (run.json "clips": {name: [seeds]})
  prep      L4    per clip: person matte, pose distance to the start frame, pointing apex, face track
  chain     CPU   clip graph from the demo event json -> 30 s window video, joins blended (RAFT flow morph)
  lips      L40S  MuseTalk 1.5 on the chained video + demo wav; Arabic lip-sync scores
  final     CPU   1080p composite: plate + window + self-drawing board (occluded by the person) + audio; side-by-side
  bench     T4/L4/A10G/L40S  MuseTalk streaming throughput, batch 1 and batched
Volumes: ours `avatar-hybrid-work` (/work). Read only: avatar-wan-cache (/wancache, Wan TI2V-5B weights),
avatar-sync-work (/sync, Arabic SyncNet), avatar-assembly-work (/asm, v4 video).
Every function prints `SPEND <stage> <usd>` from Modal list prices. No secret is read or printed here.
"""
import io
import json
import os
import sys
import time
from pathlib import Path

import modal

HERE = Path(__file__).parent
EXT = HERE.parent / "ext"
APP = os.environ.get("HYB_APP", "avatar-hybrid")
STAGE = os.environ.get("HYB_STAGE", "all")
CPU_CORE_S, MEM_GIB_S = 0.0000131, 0.00000222
GPU_S = {"B200": 0.001736, "H200": 0.001261, "H100": 0.001097, "L40S": 0.000542, "A10G": 0.000306, "L4": 0.000222, "T4": 0.000164}
IGN = ["**/__pycache__/**", "**/*.pyc"]

app = modal.App(APP)
work = modal.Volume.from_name("avatar-hybrid-work", create_if_missing=True)
wancache = modal.Volume.from_name("avatar-wan-cache").read_only()
syncvol = modal.Volume.from_name("avatar-sync-work").read_only()
asmvol = modal.Volume.from_name("avatar-assembly-work").read_only()
hwvol = modal.Volume.from_name("avatar-head-work").read_only()

GROUPS = {"gen": {"pvfinish", "frame", "pick", "prep", "chain", "pipeline", "bigtest", "big", "mframe", "mclips", "neckfix",
                  "avbody", "avbody2", "gest", "factory", "facsmoke", "lbprep"}, "wan": {"wantest", "clips"},
          "lips": {"lips", "final", "bench", "lipstest", "pipeline", "big", "mframe", "bake", "bakebench", "fhcost",
                   "fhcost8", "neckhead"},
          "flash": {"bake", "bakebench", "fhcost"}, "flashs": {"fhcost"}, "flash8": {"fhcost8"},
          "lp": {"pvfinish", "realism", "whole", "longcat", "kandinsky", "aura", "autrain", "auscore", "avtr", "avbody", "avbody2", "gest", "factory", "facsmoke", "fixhands"}, "la": {"whole"}, "lc": {"longcat"},
          "ks": {"kandinsky"}, "au": {"aura", "auinspect", "auteacher", "autrain", "dsfetch"}, "post": {"lbfeat", "pvfinish", "post", "gest", "factory", "fixhands", "galias"}, "tts": {"aura", "gest", "factory", "tutorproof"}, "av": {"lbfeat", "pvfinish", "avtr", "avbody", "avbody2", "gest", "factory", "facsmoke", "lbprep"},
          "silma": {"silma"}, "llm": {"llm", "gest", "tutorproof"}, "cmp": {"cmp"}}


def _want(group):
    return modal.is_local() and (STAGE == "all" or STAGE in GROUPS[group])


gen_image = wan_image = lips_image = flash_image = modal.Image.debian_slim()  # placeholders (remote / not run)
flashs_image = flash8_image = lp_image = la_image = lc_image = ks_image = au_image = post_image = tts_image = av_image = flash_image
silma_image = llm_image = flash_image
if (_want("gen") or _want("wan") or _want("lips") or _want("flash") or _want("lp") or _want("la")
        or _want("lc") or _want("ks") or _want("au") or _want("post") or _want("tts") or _want("av")
        or _want("silma") or _want("llm") or _want("cmp")):
    _gen = (
        modal.Image.debian_slim(python_version="3.11")
        .apt_install("ffmpeg", "libgl1", "libglib2.0-0")
        .pip_install(
            "torch==2.8.0", "torchvision==0.23.0", "diffusers==0.36.0", "transformers==4.57.1", "accelerate==1.10.1",
            "huggingface_hub==0.35.3", "hf_transfer==0.1.9", "ftfy==6.3.1", "sentencepiece==0.2.1",
            "safetensors==0.6.2", "Pillow==11.3.0", "numpy==2.2.6", "timm==1.0.20", "kornia==0.8.1", "einops==0.8.1",
            "opencv-python-headless==4.12.0.88", "scipy==1.16.2",
        )
        .pip_install("peft==0.17.1")
        .pip_install("spandrel==0.4.2")  # v2 face detail restore (span2, the owner's upscaler)
        .env({"HF_HOME": "/work/hf", "HF_HUB_ENABLE_HF_TRANSFER": "1", "TOKENIZERS_PARALLELISM": "false",
              "PYTHONUNBUFFERED": "1"})
        .add_local_dir(HERE / "hyb", "/root/hyb", ignore=IGN)
        .add_local_dir(HERE / "inputs", "/root/inputs", ignore=IGN)
    )
    # avatar-wan / avatar-motion's image step for step (cached layers), + opencv
    _wan = (
        modal.Image.debian_slim(python_version="3.11")
        .apt_install("ffmpeg")
        .pip_install(
            "torch==2.8.0", "torchvision==0.23.0", "diffusers==0.35.2", "transformers==4.56.2", "accelerate==1.10.1",
            "huggingface_hub==0.34.4", "hf_transfer==0.1.9", "ftfy==6.3.1", "sentencepiece==0.2.1",
            "safetensors==0.6.2", "Pillow==11.3.0", "numpy==2.2.6",
        )
        .env({"HF_HOME": "/wancache/hf", "HF_HUB_ENABLE_HF_TRANSFER": "1", "TOKENIZERS_PARALLELISM": "false",
              "PYTHONUNBUFFERED": "1"})
        .add_local_dir(HERE / "hyb", "/root/hyb", ignore=IGN)
        .add_local_dir(HERE / "inputs", "/root/inputs", ignore=IGN)
    )

    # MuseTalk 1.5 (pinned commit) + MediaPipe face track + the Arabic SyncNet scorer (avatar-sync, pinned) + compositor
    MUSETALK_REV = "c7513c27150a86d8c11222a5058940269fd06196"
    _lips_base = (
        modal.Image.debian_slim(python_version="3.11")
        .apt_install("git", "ffmpeg", "libgl1", "libglib2.0-0", "fonts-dejavu-core")
        .pip_install("torch==2.4.1", "torchvision==0.19.1", index_url="https://download.pytorch.org/whl/cu121")
        .pip_install(
            "diffusers==0.30.2", "transformers==4.39.2", "accelerate==0.28.0", "huggingface_hub==0.30.2",
            "hf_transfer==0.1.9", "numpy==1.26.4", "opencv-python-headless==4.10.0.84", "librosa==0.11.0",
            "soundfile==0.12.1", "einops==0.8.1", "omegaconf==2.3.0", "mediapipe==0.10.14", "scipy==1.13.1",
            "matplotlib==3.9.2", "Pillow==10.4.0",
        )
        .run_commands(f"git clone -q https://github.com/TMElyralab/MuseTalk /opt/MuseTalk && cd /opt/MuseTalk && "
                      f"git checkout -q {MUSETALK_REV}")
        # + Ditto (antgroup/ditto-talkinghead, pinned; PyTorch models + onnxruntime aux models)
        .apt_install("build-essential")
        .pip_install("onnxruntime-gpu==1.20.2", "filetype==1.2.0", "cython==3.0.11", "scikit-image==0.24.0",
                     "colored==2.2.4", "imageio==2.36.1", "imageio-ffmpeg==0.5.1")
        .run_commands("git clone -q https://github.com/antgroup/ditto-talkinghead /opt/ditto && cd /opt/ditto && "
                      "git checkout -q c3e47eee2e626500017a0556b470d6d4182f85e8")
        .env({"HF_HOME": "/work/hf", "HF_HUB_ENABLE_HF_TRANSFER": "1", "PYTHONUNBUFFERED": "1",
              "TOKENIZERS_PARALLELISM": "false", "LD_LIBRARY_PATH": "/usr/local/lib/python3.11/site-packages/nvidia/cudnn/lib:/usr/local/lib/python3.11/site-packages/nvidia/cublas/lib:/usr/local/lib/python3.11/site-packages/nvidia/cuda_runtime/lib:/usr/local/lib/python3.11/site-packages/nvidia/cufft/lib:/usr/local/lib/python3.11/site-packages/nvidia/curand/lib:/usr/local/lib/python3.11/site-packages/nvidia/cuda_nvrtc/lib:/usr/local/lib/python3.11/site-packages/nvidia/cusparse/lib:/usr/local/lib/python3.11/site-packages/nvidia/cusolver/lib"})
    )
    _lips = _lips_base.add_local_dir(HERE / "hyb", "/root/hyb", ignore=IGN).add_local_dir(
        HERE / "inputs", "/root/inputs", ignore=IGN)
    # + LivePortrait (KlingTeam, pinned) for lip-only retargeting onto the clip's own face (realism test, 3 Dec)
    LP_REV = "9b294b3d0536135442ea73cb01e6cb3ca7029dd3"
    _lp = (_lips_base
           .pip_install("tyro==0.8.5", "pykalman==0.9.7", "rich==13.7.1", "lmdb==1.4.1", "ffmpeg-python==0.2.0",
                        "onnx==1.16.1")
           .run_commands(f"git clone -q https://github.com/KlingTeam/LivePortrait /opt/LivePortrait && "
                         f"cd /opt/LivePortrait && git checkout -q {LP_REV}")
           .add_local_dir(HERE / "hyb", "/root/hyb", ignore=IGN)
           .add_local_dir(HERE / "inputs", "/root/inputs", ignore=IGN))
    # Live Avatar (Alibaba-Quark, pinned): LoRA on Wan2.2-S2V-14B, whole person from one image + audio (B test, 3 Dec)
    LA_REV = "c3c47d031d8bf3247428333c1fe610579c71a551"
    _la = (
        modal.Image.debian_slim(python_version="3.11")
        .apt_install("git", "ffmpeg", "libgl1", "libglib2.0-0")
        .pip_install("torch==2.8.0", "torchvision==0.23.0", "torchaudio==2.8.0",
                     index_url="https://download.pytorch.org/whl/cu128")
        .pip_install("flash_attn_3", find_links="https://windreamer.github.io/flash-attention3-wheels/cu128_torch280",
                     extra_index_url="https://download.pytorch.org/whl/cu128")
        .pip_install("diffusers==0.35.2", "transformers==4.51.3", "accelerate==1.10.1", "peft==0.17.1",
                     "numpy==1.26.4", "opencv-python-headless==4.10.0.84", "librosa==0.10.2.post1",
                     "soundfile==0.12.1", "decord==0.6.0", "imageio==2.36.1", "imageio-ffmpeg==0.5.1", "easydict==1.13",
                     "ftfy==6.3.1", "einops==0.8.1", "safetensors==0.6.2", "huggingface_hub==0.35.3",
                     "hf_transfer==0.1.9", "omegaconf==2.3.0", "pyyaml==6.0.2", "scipy==1.13.1", "dashscope",
                     "GitPython", "regex", "tqdm", "sentencepiece==0.2.1")
        .run_commands(f"git clone -q https://github.com/Alibaba-Quark/LiveAvatar /opt/LiveAvatar && "
                      f"cd /opt/LiveAvatar && git checkout -q {LA_REV}")
        .env({"HF_HOME": "/work/hf", "HF_HUB_ENABLE_HF_TRANSFER": "1", "PYTHONUNBUFFERED": "1",
              "TOKENIZERS_PARALLELISM": "false"})
        .add_local_dir(HERE / "inputs", "/root/inputs", ignore=IGN)
    )
    # LongCat-Video-Avatar 1.6 (Meituan, pinned): same torch / FA3 stack as Live Avatar (Hopper)
    LC_REV = "58eb336edc5c8c63389838727e40b8c18434e54e"
    _lc = (
        modal.Image.debian_slim(python_version="3.11")
        .apt_install("git", "ffmpeg", "libgl1", "libglib2.0-0", "libsndfile1")
        .pip_install("torch==2.8.0", "torchvision==0.23.0", "torchaudio==2.8.0",
                     index_url="https://download.pytorch.org/whl/cu128")
        # FA2 (official prebuilt wheel): the community FA3 wheel's torch op signature does not match LongCat's call
        .pip_install("https://github.com/Dao-AILab/flash-attention/releases/download/v2.8.3/"
                     "flash_attn-2.8.3+cu12torch2.8cxx11abiTRUE-cp311-cp311-linux_x86_64.whl")
        .pip_install("numpy==1.26.4", "transformers==4.41.0", "loguru==0.7.2", "diffusers==0.35.1", "einops==0.8.0",
                     "ftfy==6.2.0", "psutil==6.0.0", "av==12.0.0", "opencv-python-headless==4.9.0.80",
                     "imageio==2.37.0", "imageio-ffmpeg==0.6.0", "scikit-learn==1.6.1", "scikit-image==0.25.2",
                     "scipy==1.15.3", "soundfile==0.13.1", "soxr==0.5.0.post1", "librosa==0.11.0",
                     "audio-separator==0.30.2", "pyloudnorm==0.1.1", "nvidia-ml-py==13.580.65", "onnx==1.18.0",
                     "onnxruntime-gpu==1.20.2", "safetensors", "accelerate==1.10.1", "huggingface_hub==0.35.3",
                     "hf_transfer==0.1.9", "sentencepiece", "protobuf", "pyarrow==20.0.0", "packaging", "ninja")
        .run_commands(f"git clone -q https://github.com/meituan-longcat/LongCat-Video /opt/LongCat-Video && "
                      f"cd /opt/LongCat-Video && git checkout -q {LC_REV}")
        .env({"HF_HOME": "/work/hf", "HF_HUB_ENABLE_HF_TRANSFER": "1", "PYTHONUNBUFFERED": "1",
              "TOKENIZERS_PARALLELISM": "false"})
        .add_local_dir(HERE / "inputs", "/root/inputs", ignore=IGN)
    )
    # Kandinsky S2V 1.0 (kandinskylab, pinned): its own uv.lock, as the authors ship it (Python 3.13, torch 2.13
    # cu130, flash-attn-3 3.0.0 from the PyTorch index). cu130 needs an NVIDIA driver >= 580; ks_run checks first.
    KS_REV = "6d319f0ca20d69bfaf750d98d8d600ee4d39e8ca"
    _ks = (
        modal.Image.debian_slim(python_version="3.13")
        .apt_install("git", "ffmpeg", "libsndfile1")
        .pip_install("uv==0.9.5")
        .run_commands(f"git clone -q https://github.com/kandinskylab/kandinsky-s2v /opt/ks && cd /opt/ks && "
                      f"git checkout -q {KS_REV} && UV_PYTHON=/usr/local/bin/python3.13 uv sync --frozen --no-dev "
                      f"&& /opt/ks/.venv/bin/python -c 'import kandinsky_s2v, torch; print(torch.__version__)'")
        .run_commands("cd /opt/ks && uv pip install --python /opt/ks/.venv/bin/python hf_transfer==0.1.9")
        .env({"HF_HOME": "/work/hf", "HF_HUB_ENABLE_HF_TRANSFER": "1", "PYTHONUNBUFFERED": "1",
              "TOKENIZERS_PARALLELISM": "false"})
        .add_local_dir(HERE / "inputs", "/root/inputs", ignore=IGN)
    )
    # AURA (Kyutai, pinned): live-capable causal 4-step students (1.3B 576p 16 fps, 5B 720p 25 fps); the authors' uv.lock
    AU_REV = "10c885c8e4c51629d119a8b0345657b0eff4e866"
    AV_REV = "eb1e5a89ed7bec3debe712b090efd676b3a420bd"
    _au = (
        modal.Image.debian_slim(python_version="3.11")
        .apt_install("git", "ffmpeg", "libsndfile1")
        .pip_install("uv==0.9.5")
        .run_commands(f"git clone -q https://github.com/kyutai-labs/aura /opt/aura && cd /opt/aura && "
                      f"git checkout -q {AU_REV} && UV_PYTHON=/usr/local/bin/python3.11 uv sync --frozen && "
                      f"/opt/aura/.venv/bin/python -c 'import aura, torch; print(torch.__version__)'")
        .run_commands("cd /opt/aura && uv pip install --python /opt/aura/.venv/bin/python hf_transfer==0.1.9")
        .env({"HF_HOME": "/work/hf", "HF_HUB_ENABLE_HF_TRANSFER": "1", "PYTHONUNBUFFERED": "1",
              "TOKENIZERS_PARALLELISM": "false"})
        .add_local_dir(HERE / "inputs", "/root/inputs", ignore=IGN)
    )
    # AVTR-1 (Avaturn): audio -> motion (flow matching, autoregressive) -> LivePortrait-type renderer, TensorRT.
    # Their own pixi lock file fixes every library version (torch 2.7.1+cu128, tensorrt 10.11, onnxruntime-gpu 1.26).
    _av = (
        modal.Image.debian_slim(python_version="3.12")
        .apt_install("git", "ffmpeg", "curl", "ca-certificates", "libsndfile1", "libgl1", "libglib2.0-0")
        .run_commands("curl -fsSL https://pixi.sh/install.sh | PIXI_HOME=/opt/pixi PIXI_NO_PATH_UPDATE=1 bash && "
                      "/opt/pixi/bin/pixi --version")
        .run_commands(f"git clone -q https://github.com/avaturn-live/avtr-1 /opt/avtr1 && cd /opt/avtr1 && "
                      f"git checkout -q {AV_REV} && CONDA_OVERRIDE_CUDA=12.8 /opt/pixi/bin/pixi install --frozen "
                      f"-e renderer && CONDA_OVERRIDE_CUDA=12.8 /opt/pixi/bin/pixi run --frozen -e renderer python -c "
                      f"'import torch, tensorrt, onnxruntime; print(torch.__version__, tensorrt.__version__, "
                      f"onnxruntime.__version__)'")
        .env({"HF_HOME": "/work/hf", "PYTHONUNBUFFERED": "1", "CONDA_OVERRIDE_CUDA": "12.8"})
        .add_local_dir(HERE / "inputs", "/root/inputs", ignore=IGN)
    )
    # live post-processing test: RIFE frame interpolation (ccvfi) + Real-ESRGAN compact upscaler (spandrel)
    _post = (
        modal.Image.debian_slim(python_version="3.11")
        .apt_install("ffmpeg", "libgl1", "libglib2.0-0")
        .pip_install("torch==2.7.1", "torchvision==0.22.1", index_url="https://download.pytorch.org/whl/cu128")
        .pip_install("numpy==1.26.4", "spandrel==0.4.2", "ccvfi==0.0.3", "opencv-python==4.10.0.84")
        .env({"PYTHONUNBUFFERED": "1"})
        .add_local_dir(HERE / "hyb", "/root/hyb", ignore=IGN)
    )
    # emotional speech for the "expression follows the voice" test: Chatterbox multilingual (voice cloned from a clip)
    _tts = (
        modal.Image.debian_slim(python_version="3.11")
        .apt_install("ffmpeg")
        .pip_install("chatterbox-tts==0.1.7", "soundfile==0.13.1")
        .env({"PYTHONUNBUFFERED": "1", "HF_HOME": "/work/hf_tts"})
        .add_local_dir(HERE / "inputs", "/root/inputs", ignore=IGN)
    )
    # SILMA TTS v1 (150M, F5-TTS family; fusha + English; voice cloned from a clip + its text)
    _silma = (
        modal.Image.debian_slim(python_version="3.11")
        .apt_install("ffmpeg")
        .pip_install("silma-tts==1.0.5")
        .run_commands("python -c \"import silma_tts.api, torch, torchaudio; print(torch.__version__, torchaudio.__version__)\"",
                      "pip freeze | grep -i -E 'torch|numpy|onnx|transformers|pynini|nemo|catt|vocos'")
        .env({"PYTHONUNBUFFERED": "1", "HF_HOME": "/work/hf_silma"})
        .add_local_dir(HERE / "inputs", "/root/inputs", ignore=IGN)
    )
    # vLLM for the self-hosted LLM test (base image as in the vLLM Gemma 4 Modal recipe)
    _llm = (
        modal.Image.from_registry("nvidia/cuda:12.9.0-devel-ubuntu22.04", add_python="3.12")
        .entrypoint([])
        .pip_install("vllm==0.34.0", "hf_transfer==0.1.9")
        .run_commands("pip freeze | grep -i -E '^(torch|transformers|vllm|numpy)='")
        .env({"PYTHONUNBUFFERED": "1", "HF_HOME": "/work/hf_llm", "HF_HUB_ENABLE_HF_TRANSFER": "1"})
    )
    # SoulX-FlashHead (pinned) on its own torch; xfuser is only used for multi-GPU, so a stub module stands in
    FH_REV = "95eb6daa3fef29601cd72ac57b5dbc25dbc59f8b"
    _flash_base = (
        modal.Image.debian_slim(python_version="3.11")
        .apt_install("git", "ffmpeg", "libgl1", "libglib2.0-0")
        .pip_install("torch==2.7.1", "torchvision==0.22.1", index_url="https://download.pytorch.org/whl/cu128")
        .pip_install("transformers==4.57.3", "diffusers==0.35.2", "accelerate==1.10.1", "huggingface_hub==0.35.3",
                     "hf_transfer==0.1.9", "safetensors==0.6.2", "einops==0.8.1", "easydict==1.13", "ftfy==6.3.1",
                     "imageio==2.36.1", "imageio-ffmpeg==0.5.1", "scikit-image==0.24.0", "loguru==0.7.3",
                     "pyloudnorm==0.1.1", "librosa==0.10.2.post1", "mediapipe==0.10.14", "numpy==1.26.4",
                     "opencv-python-headless==4.10.0.84", "pyyaml==6.0.2", "sentencepiece==0.2.1", "Pillow==10.4.0")
        .run_commands(
            f"git clone -q https://github.com/Soul-AILab/SoulX-FlashHead /opt/flashhead && cd /opt/flashhead && "
            f"git checkout -q {FH_REV}",
        )
        .env({"HF_HOME": "/work/hf", "HF_HUB_ENABLE_HF_TRANSFER": "1", "PYTHONUNBUFFERED": "1",
              "PYTHONPATH": "/opt/stub"})
    )

    def _fh_local(img):
        return (img.add_local_dir(HERE / "stub", "/opt/stub", ignore=IGN)
                .add_local_dir(HERE / "hyb", "/root/hyb", ignore=IGN)
                .add_local_dir(HERE / "inputs", "/root/inputs", ignore=IGN))

    _flash = _fh_local(_flash_base)
    # cost bench variants: + SageAttention (Triton kernels), and + vLLM for FlashHead's own FP8 GEMM path
    _flashs = _fh_local(_flash_base.pip_install("sageattention==1.0.6"))
    _flash8 = _fh_local(_flash_base.pip_install("sageattention==1.0.6", "vllm==0.10.1.1"))
    if (EXT / "avatar-sync" / "syncscore").exists():
        _lips = _lips.add_local_dir(EXT / "avatar-sync" / "syncscore", "/opt/sync/syncscore", ignore=IGN)
        _lp = _lp.add_local_dir(EXT / "avatar-sync" / "syncscore", "/opt/sync/syncscore", ignore=IGN)

    gen_image = _gen if _want("gen") else gen_image
    wan_image = _wan if _want("wan") else wan_image
    lips_image = _lips if _want("lips") else lips_image
    lp_image = _lp if _want("lp") else lp_image
    la_image = _la if _want("la") else la_image
    lc_image = _lc if _want("lc") else lc_image
    ks_image = _ks if _want("ks") else ks_image
    au_image = _au if _want("au") else au_image
    post_image = _post if _want("post") else post_image
    av_image = _av if _want("av") else av_image
    tts_image = _tts if _want("tts") else tts_image
    silma_image = _silma if _want("silma") else silma_image
    llm_image = _llm if (_want("llm") or _want("cmp")) else llm_image
    flash_image = _flash if _want("flash") else flash_image
    flashs_image = _flashs if _want("flashs") else flashs_image
    flash8_image = _flash8 if _want("flash8") else flash8_image

class Meter:
    def __init__(self, stage, cores, mem_gib, gpu=None):
        self.stage, self.t0 = stage, time.time()
        self.rate = cores * CPU_CORE_S + mem_gib * MEM_GIB_S + (GPU_S[gpu] if gpu else 0.0)

    def done(self, extra=None):
        s = time.time() - self.t0
        print(f"SPEND {self.stage} {s * self.rate:.4f} ({s:.0f}s)", flush=True)
        files = (extra or {}).pop("files", None) if extra else None
        out = _plain({"stage": self.stage, "s": round(s, 1), "usd": round(s * self.rate, 4), **(extra or {})})
        if files is not None:
            out["files"] = files
        return out


def _plain(x):
    """JSON-safe copy (numpy scalars -> python), so results unpickle on the runner without numpy."""
    def conv(o):
        try:
            return o.item()
        except Exception:  # noqa: BLE001
            return str(o)
    return json.loads(json.dumps(x, default=conv))


def _png(im):
    b = io.BytesIO()
    im.save(b, format="PNG")
    return b.getvalue()


def _jpg(im, q=90):
    b = io.BytesIO()
    im.convert("RGB").save(b, format="JPEG", quality=q)
    return b.getvalue()


def write_mp4(path, frames, fps, crf=16, audio=None, preset="medium"):
    """frames: (N, H, W, 3) uint8 RGB (or an iterable of them, then size must be known from the first)."""
    import subprocess

    import numpy as np

    frames = np.asarray(frames)
    n, h, w = frames.shape[:3]
    cmd = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s",
           f"{w}x{h}", "-r", str(fps), "-i", "-"]
    if audio:
        cmd += ["-i", str(audio), "-c:a", "aac", "-b:a", "160k", "-shortest"]
    cmd += ["-c:v", "libx264", "-preset", preset, "-crf", str(crf), "-pix_fmt", "yuv420p", "-movflags", "+faststart",
            str(path)]
    subprocess.run(cmd, input=frames.tobytes(), check=True)


def read_mp4(path):
    import subprocess

    import numpy as np

    pr = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height",
                         "-of", "csv=p=0", str(path)], capture_output=True, text=True, check=True)
    w, h = map(int, pr.stdout.strip().split(",")[:2])
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, h, w, 3)


# ------------------------------------------------------------------------------------------------ frame
QWEN_EDIT = ("Qwen/Qwen-Image-Edit-2511", "6f3ccc0b56e431dc6a0c2b2039706d7d26f22cb9")


@app.function(image=gen_image, volumes={"/work": work}, cpu=8, memory=16384, timeout=3600)
def fetch_fn(what: str) -> dict:
    from huggingface_hub import snapshot_download

    m = Meter(f"fetch_{what}", 8, 16)
    repo, rev = {"qwen": QWEN_EDIT, "birefnet": ("ZhengPeng7/BiRefNet", "e2bf8e4460fc8fa32bba5ea4d94b3233d367b0e4")}[what]
    p = snapshot_download(repo, revision=rev)
    work.commit()
    gb = sum(f.stat().st_size for f in Path(p).rglob("*") if f.is_file()) / 1e9
    return m.done({"path": p, "gb": round(gb, 1)})


@app.function(image=gen_image, gpu="H100", volumes={"/work": work}, cpu=8, memory=65536, timeout=3600,
              scaledown_window=2)
def frame_fn(cfg: dict) -> dict:
    import numpy as np
    import torch
    from PIL import Image

    sys.path.insert(0, "/root")
    from hyb import frame as fr
    from hyb import geo
    from hyb.matte import Matter

    m = Meter("frame", 8, 64, "H100")
    files, log = {}, {}
    bg = geo.plate_window("/root/inputs/plate_classroom.png")
    plate = geo.plate_frame("/root/inputs/plate_classroom.png")
    src = np.asarray(Image.open("/root/inputs/teacher_m2_front.jpg").convert("RGB"))
    matter = Matter()
    a_src = matter(src)[0]
    comp, a_comp, place = fr.place_person(bg, src, a_src)
    log["place"] = place
    files["frame_composite_raw.png"] = _png(comp)
    files["frame_composite_raw_1080.jpg"] = _jpg(fr.to_frame(plate, comp))

    from diffusers import QwenImageEditPlusPipeline

    t0 = time.time()
    pipe = QwenImageEditPlusPipeline.from_pretrained(QWEN_EDIT[0], revision=QWEN_EDIT[1],
                                                     torch_dtype=torch.bfloat16).to("cuda")
    log["load_s"] = round(time.time() - t0, 1)
    face_src = Image.open("/root/inputs/teacher_m2_portrait.jpg").convert("RGB")
    results = []
    for j in cfg["edits"]:
        imgs = [comp] if j.get("inputs", "comp") == "comp" else [comp, face_src]
        for seed in j["seeds"]:
            t = time.time()
            out = pipe(image=imgs, prompt=j["prompt"], negative_prompt=j.get("negative", " "),
                       true_cfg_scale=j.get("cfg", 4.0), num_inference_steps=j.get("steps", 40),
                       height=geo.GEN_H, width=geo.GEN_W, generator=torch.Generator("cuda").manual_seed(seed)).images[0]
            out = out.resize((geo.GEN_W, geo.GEN_H), Image.LANCZOS)
            a = matter(np.asarray(out))[0].astype(np.float32) / 255
            dil = np.maximum(a, a_comp)
            from scipy.ndimage import maximum_filter
            dil = maximum_filter(dil, size=41)
            st = fr.bg_shift(bg, out, dil)
            name = f"frame_{j['name']}_s{seed}"
            files[f"{name}.png"] = _png(out)
            files[f"{name}_1080.jpg"] = _jpg(fr.to_frame(plate, out))
            ys_ = np.nonzero(a > 0.5)[0]
            hr = {}
            if j.get("head") == "restore":
                out, hr = fr.head_restore(comp, out, a_comp)
                files[f"{name}.png"] = _png(out)
            rp, gain = fr.replate(bg, out, a, place["feet"], place["cx"], float(np.ptp(ys_)) if len(ys_) else 900.0)
            files[f"{name}_replate.png"] = _png(rp)
            files[f"{name}_replate_1080.jpg"] = _jpg(fr.to_frame(plate, rp))
            Path("/work/frame").mkdir(parents=True, exist_ok=True)
            Path(f"/work/frame/{name}_replate.png").write_bytes(files[f"{name}_replate.png"])
            results.append({"name": name, "s": round(time.time() - t, 1), **st, **hr, "tone_gain": round(gain, 3),
                            "person_h_px": int(np.ptp(np.nonzero(a > 0.5)[0])) if (a > 0.5).any() else 0})
            print(json.dumps(results[-1]), flush=True)
            Path("/work/frame").mkdir(parents=True, exist_ok=True)
            Path(f"/work/frame/{name}.png").write_bytes(files[f"{name}.png"])
    Path("/work/frame/composite_raw.png").write_bytes(files["frame_composite_raw.png"])
    work.commit()
    # contact sheet: raw composite + every edit (window crops, side by side)
    tiles = [comp] + [Image.open(io.BytesIO(files[f"{r['name']}.png"])) for r in results]
    tw, th = geo.GEN_W // 2, geo.GEN_H // 2
    sheet = Image.new("RGB", (tw * len(tiles), th), "white")
    for i, t in enumerate(tiles):
        sheet.paste(t.resize((tw, th), Image.LANCZOS), (i * tw, 0))
    files["frame_sheet.jpg"] = _jpg(sheet)
    log["edits"] = results
    return m.done({"files": files, "log": log})


@app.function(image=gen_image, volumes={"/work": work}, cpu=2, memory=4096, timeout=600)
def copy_fn(src: str, dst: str) -> dict:
    Path(dst).parent.mkdir(parents=True, exist_ok=True)
    Path(dst).write_bytes(Path(src).read_bytes())
    work.commit()
    return {"copied": dst}


@app.function(image=gen_image, volumes={"/work": work}, cpu=2, memory=4096, timeout=600)
def pick_frame(name: str) -> dict:
    """Copies the chosen start frame to /work/frame/start.png."""
    p = Path(f"/work/frame/{name}.png")
    Path("/work/frame/start.png").write_bytes(p.read_bytes())
    work.commit()
    return {"start": name}


# ------------------------------------------------------------------------------------------------ MEDIUM frame
@app.function(image=gen_image, gpu="H100", volumes={"/work": work}, cpu=8, memory=65536, timeout=1800,
              scaledown_window=2, retries=0)
def mframe_fn(cfg: dict) -> dict:
    """MEDIUM start window: the wide start frame zoomed 2.4x (soft), sharpened by Qwen-Image-Edit-2511 (same
    framing), + BiRefNet mattes of each edit and of the portrait (for the head paste on CPU)."""
    import numpy as np
    import torch
    from PIL import Image

    sys.path.insert(0, "/root")
    from hyb import frame as fr
    from hyb import geo
    from hyb.matte import Matter

    m = Meter("mframe", 8, 64, "H100")
    plate = geo.plate_frame("/root/inputs/plate_classroom.png")
    wide = fr.to_frame(plate, Image.open("/work/frame/start.png").convert("RGB"))
    med = geo.medium_from_wide(wide)
    x0, y0, w, h = geo.MWIN
    raw = med.crop((x0, y0, x0 + w, y0 + h)).resize((geo.GEN_W, geo.GEN_H), Image.LANCZOS)
    d = Path("/work/mframe")
    d.mkdir(parents=True, exist_ok=True)
    raw.save(d / "raw.png")
    files = {"mframe/raw.png": _png(raw)}
    matter = Matter()
    portrait = Image.open("/root/inputs/teacher_m2_portrait.jpg").convert("RGB")
    np.save(d / "portrait_matte.npy", matter(np.asarray(portrait))[0])
    from diffusers import QwenImageEditPlusPipeline

    _log("loading Qwen-Image-Edit-2511")
    pipe = QwenImageEditPlusPipeline.from_pretrained(QWEN_EDIT[0], revision=QWEN_EDIT[1],
                                                     torch_dtype=torch.bfloat16).to("cuda")
    names = []
    for j in cfg["edits"]:
        imgs = [raw] if j.get("inputs", "comp") == "comp" else [raw, portrait]
        for seed in j["seeds"]:
            out = pipe(image=imgs, prompt=j["prompt"], negative_prompt=j.get("negative", " "),
                       true_cfg_scale=j.get("cfg", 4.0), num_inference_steps=j.get("steps", 40),
                       height=geo.GEN_H, width=geo.GEN_W,
                       generator=torch.Generator("cuda").manual_seed(seed)).images[0]
            out = out.resize((geo.GEN_W, geo.GEN_H), Image.LANCZOS)
            name = f"m_{j['name']}_s{seed}"
            out.save(d / f"{name}.png")
            np.save(d / f"{name}_matte.npy", matter(np.asarray(out))[0])
            files[f"mframe/{name}_edit.png"] = _png(out)
            names.append(name)
            _log(f"edit {name}")
    work.commit()
    return m.done({"files": files, "names": names})


@app.function(image=gen_image, gpu="H100", volumes={"/work": work}, cpu=8, memory=65536, timeout=1800,
              scaledown_window=2, retries=0)
def neckfix_fn(cfg: dict) -> dict:
    """Owner, 3 Dec ~7:15 PM: a new start frame with a natural neck (LongCat copies the start frame's look).
    Qwen-Image-Edit-2511 edits only the neck of cfg['src']; everything else is asked to stay. Outputs: each edit,
    a side-by-side sheet and neck close-ups (original first)."""
    import torch
    from PIL import Image, ImageDraw

    m = Meter("neckfix", 8, 64, "H100")
    src = Image.open(cfg["src"]).convert("RGB")
    W, H = src.size
    d = Path("/work/neckfix")
    d.mkdir(parents=True, exist_ok=True)
    from diffusers import QwenImageEditPlusPipeline

    _log("loading Qwen-Image-Edit-2511")
    pipe = QwenImageEditPlusPipeline.from_pretrained(QWEN_EDIT[0], revision=QWEN_EDIT[1],
                                                     torch_dtype=torch.bfloat16).to("cuda")
    files, outs = {"neckfix/original.png": _png(src)}, [("original", src)]
    for j in cfg["edits"]:
        for seed in j["seeds"]:
            t = time.time()
            out = pipe(image=[src], prompt=j["prompt"], negative_prompt=j.get("negative", " "),
                       true_cfg_scale=j.get("cfg", 4.0), num_inference_steps=j.get("steps", 40), height=H, width=W,
                       generator=torch.Generator("cuda").manual_seed(seed)).images[0]
            out = out.resize((W, H), Image.LANCZOS)
            name = f"{j['name']}_s{seed}"
            out.save(d / f"{name}.png")
            files[f"neckfix/{name}.png"] = _png(out)
            outs.append((name, out))
            _log(f"neckfix {name} {time.time() - t:.0f}s")
    bx = cfg.get("neck_box", [int(W * 0.30), int(H * 0.22), int(W * 0.70), int(H * 0.55)])
    tw = 360
    sheet = Image.new("RGB", (tw * len(outs), int(tw * H / W) + int(tw * (bx[3] - bx[1]) / (bx[2] - bx[0]))), "white")
    for k, (name, im) in enumerate(outs):
        full = im.resize((tw, int(tw * H / W)), Image.LANCZOS)
        crop = im.crop(bx).resize((tw, int(tw * (bx[3] - bx[1]) / (bx[2] - bx[0]))), Image.LANCZOS)
        sheet.paste(full, (k * tw, 0))
        sheet.paste(crop, (k * tw, full.height))
        ImageDraw.Draw(sheet).text((k * tw + 4, 4), name, fill=(255, 0, 0))
    files["neckfix/sheet.jpg"] = _jpg(sheet, 90)
    work.commit()
    return m.done({"files": files, "names": [n for n, _ in outs[1:]], "size": [W, H]})


@app.function(image=lips_image, volumes={"/work": work}, cpu=4, memory=16384, timeout=1200)
def neckhead_fn(names: list) -> dict:
    """CPU: the true portrait head pasted back (hyb.frame.paste_head, same as the original start frame) onto each
    neck edit, so the face stays exactly his and only the neck / collar come from the edit. Sheet with neck crops."""
    import numpy as np
    from PIL import Image, ImageDraw

    sys.path.insert(0, "/root")
    from hyb import frame as fr

    m = Meter("neckhead", 4, 16)
    d = Path("/work/neckfix")
    portrait = Image.open("/root/inputs/teacher_m2_portrait.jpg").convert("RGB")
    a_p = np.load("/work/mframe/portrait_matte.npy").astype(np.float32) / 255
    outs, info, files = [("original", Image.open("/work/mframe/start.png").convert("RGB"))], {}, {}
    for n in names:
        out, inf = fr.paste_head(Image.open(d / f"{n}.png").convert("RGB"), portrait, a_p)
        out.save(d / f"{n}_head.png")
        files[f"neckfix/{n}_head.png"] = _png(out)
        info[n] = inf
        outs.append((f"{n}_head", out))
    W, H = outs[0][1].size
    bx = [int(W * 0.30), int(H * 0.12), int(W * 0.70), int(H * 0.50)]
    tw = 360
    ch = int(tw * (bx[3] - bx[1]) / (bx[2] - bx[0]))
    sheet = Image.new("RGB", (tw * len(outs), int(tw * H / W) + ch), "white")
    for k, (name, im) in enumerate(outs):
        sheet.paste(im.resize((tw, int(tw * H / W)), Image.LANCZOS), (k * tw, 0))
        sheet.paste(im.crop(bx).resize((tw, ch), Image.LANCZOS), (k * tw, int(tw * H / W)))
        ImageDraw.Draw(sheet).text((k * tw + 4, 4), name, fill=(255, 0, 0))
    files["neckfix/sheet_head.jpg"] = _jpg(sheet, 90)
    work.commit()
    return m.done({"files": files, "info": info})


@app.function(image=lips_image, volumes={"/work": work}, cpu=4, memory=16384, timeout=1200)
def mhead_fn(names: list) -> dict:
    """Per edit: person (matte) on the exact MEDIUM plate window + the portrait's head pasted by landmarks;
    the MEDIUM 1080p frame and a sheet."""
    import numpy as np
    from PIL import Image

    sys.path.insert(0, "/root")
    from hyb import frame as fr
    from hyb import geo

    m = Meter("mhead", 4, 16)
    d = Path("/work/mframe")
    plate_m = geo.medium_from_wide(geo.plate_frame("/root/inputs/plate_classroom.png"))
    x0, y0, w, h = geo.MWIN
    bgw = np.asarray(plate_m.crop((x0, y0, x0 + w, y0 + h)).resize((geo.GEN_W, geo.GEN_H), Image.LANCZOS),
                     np.float32)
    portrait = Image.open("/root/inputs/teacher_m2_portrait.jpg").convert("RGB")
    a_p = np.load(d / "portrait_matte.npy").astype(np.float32) / 255
    files, info, tiles = {}, {}, []
    for name in ["raw"] + names:
        ed = Image.open(d / f"{name}.png").convert("RGB")
        if name == "raw":
            rp = ed
        else:
            a = np.load(d / f"{name}_matte.npy").astype(np.float32)[..., None] / 255
            rp = Image.fromarray((bgw * (1 - a) + np.asarray(ed, np.float32) * a).clip(0, 255).astype(np.uint8))
        out, inf = fr.paste_head(rp, portrait, a_p)
        info[name] = inf
        out.save(d / f"{name}_head.png")
        full = plate_m.copy()
        full.paste(out.resize((w, h), Image.LANCZOS), (x0, y0))
        files[f"mframe/{name}_medium_1080.png"] = _png(full)
        files[f"mframe/{name}_head.png"] = _png(out)
        tiles.append(out.resize((416, 544), Image.LANCZOS))
        _log(f"{name} {inf}")
    sheet = Image.new("RGB", (416 * len(tiles), 544), "white")
    for k, t in enumerate(tiles):
        sheet.paste(t, (416 * k, 0))
    files["mframe/sheet.jpg"] = _jpg(sheet)
    work.commit()
    return m.done({"files": files, "info": info})


# ------------------------------------------------------------------------------------------------ wan
@app.cls(image=wan_image, gpu="H100", volumes={"/wancache": wancache, "/work": work}, timeout=3600,
         scaledown_window=2, max_containers=2, memory=65536)
class Wan:
    @modal.enter()
    def load(self):
        sys.path.insert(0, "/root")
        from hyb.wan import WanGen

        self.t0 = time.time()
        self.g = WanGen()
        self.load_s = round(time.time() - self.t0, 1)
        print(f"wan loaded in {self.load_s}s", flush=True)

    @modal.method()
    def gen(self, name: str, clip: str, seed: int, last: bool, frames: int, steps: int, start: str) -> dict:
        import numpy as np
        from PIL import Image

        sys.path.insert(0, "/root")
        from hyb import geo
        from hyb.wan import FPS, prompt_for

        img = Image.open(start).convert("RGB").resize((geo.GEN_W, geo.GEN_H), Image.LANCZOS)
        t = time.time()
        arr = self.g.gen(img, prompt_for(clip), seed, geo.GEN_W, geo.GEN_H, frames=frames, steps=steps, last=last)
        gen_s = round(time.time() - t, 1)
        d = Path("/work/clips")
        d.mkdir(parents=True, exist_ok=True)
        write_mp4(d / f"{name}.mp4", arr, FPS, crf=12, preset="slow")
        s0 = np.asarray(img, np.float32)
        end_mad = float(np.abs(arr[-1].astype(np.float32) - s0).mean())
        start_mad = float(np.abs(arr[0].astype(np.float32) - s0).mean())
        work.commit()
        prev = Path("/tmp/prev.mp4")
        write_mp4(prev, arr[:, ::2, ::2], FPS, crf=26)
        idx = np.linspace(0, len(arr) - 1, 6).round().astype(int)
        strip = np.concatenate([arr[i, ::4, ::4] for i in idx], 1)
        return {"name": name, "gen_s": gen_s, "frames": int(len(arr)), "start_mad": round(start_mad, 2),
                "end_mad": round(end_mad, 2), "mp4_small": prev.read_bytes(), "strip": _jpg(Image.fromarray(strip)),
                "usd": round(gen_s * GPU_S["H100"], 3)}


@app.function(image=gen_image, volumes={"/work": work}, cpu=8, memory=16384, timeout=3600)
def fetch_a14b() -> dict:
    from huggingface_hub import snapshot_download

    sys.path.insert(0, "/root")
    from hyb.wan import A14B_ID, A14B_REV, LIGHT_DIR, LIGHT_ID, LIGHT_REV

    m = Meter("fetch_a14b", 8, 16)
    p = snapshot_download(A14B_ID, revision=A14B_REV, allow_patterns=["model_index.json", "scheduler/*", "text_encoder/*",
                                                                       "tokenizer/*", "transformer/*", "transformer_2/*",
                                                                       "vae/*"])
    snapshot_download(LIGHT_ID, revision=LIGHT_REV, allow_patterns=[f"{LIGHT_DIR}/*.safetensors"])
    work.commit()
    gb = sum(f.stat().st_size for f in Path(p).rglob("*") if f.is_file()) / 1e9
    return m.done({"gb": round(gb, 1)})


A14B_PREP = "/work/a14b_light_bf16"


def _log(msg):
    print(time.strftime("%H:%M:%S", time.gmtime()), msg, flush=True)


@app.function(image=gen_image, volumes={"/work": work, "/wancache": wancache,
                                        "/hw": modal.Volume.from_name("avatar-head-work").read_only()},
              cpu=8, memory=180224, timeout=5400)
def prep_a14b() -> dict:
    """CPU only: find or download Wan2.2-I2V-A14B (Diffusers, fp32 experts), load it in bf16, fuse the Lightning
    4-step LoRAs into both experts, save one bf16 pipeline folder for the GPU function."""
    import torch

    m = Meter("prep_a14b", 8, 176)
    if Path(A14B_PREP, "done.json").exists():
        _log("prepared weights already there")
        return m.done({"cached": True, **json.loads(Path(A14B_PREP, "done.json").read_text())})
    for root in ("/wancache", "/hw"):  # other volumes: any A14B / I2V weights already there?
        hits = [str(p) for p in Path(root).glob("**/*I2V-A14B*")][:5] if Path(root).exists() else []
        _log(f"probe {root}: {hits or 'no A14B'}")
    from diffusers import WanImageToVideoPipeline
    from huggingface_hub import snapshot_download

    sys.path.insert(0, "/root")
    from hyb.wan import A14B_ID, A14B_REV, LIGHT_DIR, LIGHT_ID, LIGHT_REV

    _log("download (resumes a partial cache)")
    p = snapshot_download(A14B_ID, revision=A14B_REV, max_workers=16,
                          allow_patterns=["model_index.json", "scheduler/*", "text_encoder/*", "tokenizer/*",
                                          "transformer/*", "transformer_2/*", "vae/*"])
    lp = snapshot_download(LIGHT_ID, revision=LIGHT_REV, allow_patterns=[f"{LIGHT_DIR}/*.safetensors"])
    work.commit()
    gb = sum(f.stat().st_size for f in Path(p).rglob("*") if f.is_file()) / 1e9
    _log(f"downloaded {gb:.1f} GB; loading in bf16 on CPU")
    pipe = WanImageToVideoPipeline.from_pretrained(p, torch_dtype=torch.bfloat16)
    _log("loaded; fusing Lightning LoRAs")
    fused = False
    try:
        pipe.load_lora_weights(f"{lp}/{LIGHT_DIR}", weight_name="high_noise_model.safetensors", adapter_name="light")
        pipe.load_lora_weights(f"{lp}/{LIGHT_DIR}", weight_name="low_noise_model.safetensors", adapter_name="light_2",
                               load_into_transformer_2=True)
        pipe.set_adapters(["light", "light_2"], adapter_weights=[1.0, 1.0])
        pipe.fuse_lora(components=["transformer", "transformer_2"], lora_scale=1.0)
        pipe.unload_lora_weights()
        fused = True
        _log("fused")
    except Exception as e:  # noqa: BLE001
        _log(f"LoRA fuse failed, saving the base model: {e!r}"[:600])
    _log("saving bf16 pipeline")
    pipe.save_pretrained(A14B_PREP, safe_serialization=True, max_shard_size="10GB")
    info = {"fused_lightning": fused, "src_gb": round(gb, 1),
            "out_gb": round(sum(f.stat().st_size for f in Path(A14B_PREP).rglob("*") if f.is_file()) / 1e9, 1)}
    Path(A14B_PREP, "done.json").write_text(json.dumps(info))
    work.commit()
    _log(f"done {info}")
    return m.done(info)


@app.cls(image=gen_image, gpu="H100", volumes={"/work": work}, timeout=1800, scaledown_window=2, max_containers=2,
         memory=65536, cpu=8, retries=0)  # a request, not a limit: billed for what the load really uses
class WanA14B:
    @modal.enter()
    def load(self):
        sys.path.insert(0, "/root")
        from hyb.wan import WanBig

        self.t0 = time.time()
        self.err = None
        try:  # never crash-loop the GPU container on a load error: fail the call instead
            info = json.loads(Path(A14B_PREP, "done.json").read_text())
            _log(f"GPU container up; loading prepared bf16 weights {info}")
            self.g = WanBig(path=A14B_PREP, fused=info["fused_lightning"], lightning=True)
        except Exception as e:  # noqa: BLE001
            self.err = repr(e)[:800]
            _log(f"LOAD FAILED {self.err}")
        self.load_s = round(time.time() - self.t0, 1)
        print(f"A14B loaded in {self.load_s}s", flush=True)

    @modal.method()
    def gen(self, name: str, clip: str, seed: int, frames: int, steps: int, start: str) -> dict:
        return _a14b_gen(self, name, clip, seed, frames, steps, start)

    @modal.method()
    def gen_b(self, name: str, clip: str, seed: int, start: str, flf: bool = True, frames: int = 81) -> dict:
        return _ab_gen(self, name, clip, seed, start, flf, frames)

    @modal.method()
    def gen_b2(self, jobs: list, start: str) -> list:
        """v2: several clips in ONE container (one model load), at the start frame's own size (1280x1088)."""
        out = []
        for j in jobs:
            try:
                out.append(_ab_gen(self, j["name"], j["clip"], j["seed"], start, True, 81, root="/work/avbody2"))
            except Exception as e:  # noqa: BLE001
                out.append({"name": j["name"], "error": repr(e)[:600]})
        return out

    @modal.method()
    def gen_b3(self, jobs: list, start: str, frames: int = 65) -> list:
        """6 Dec gesture library: several clips in one container; keeps the 16 fps originals (no retime here)."""
        out = []
        for j in jobs:
            try:
                out.append(_ab_gen3(self, j["name"], j["clip"], j["seed"], start, frames, "/work/avbody3"))
            except Exception as e:  # noqa: BLE001
                out.append({"name": j["name"], "error": repr(e)[:600]})
        return out

    @modal.method()
    def gen_f(self, jobs: list, start: str, root: str, she: bool = False) -> list:
        """Character factory: gesture clips for a new character (prompts follow its gender), <root>/clips16."""
        out = []
        for j in jobs:
            try:
                out.append(_ab_gen3(self, j["name"], j["clip"], j["seed"], start, int(j.get("frames", 49)), root,
                                    she=she))
            except Exception as e:  # noqa: BLE001
                out.append({"name": j["name"], "error": repr(e)[:600]})
        return out


def _ab_gen3(self, name, clip, seed, start, frames, root, she=None):
    """Gesture clip at the start frame's size, FLF back to the start frame, 16 fps original saved as is
    (<root>/clips16/<name>.mp4, crf 10); the 25 fps version is made later by ab_rife (RIFE, not the RAFT morph)."""
    import numpy as np
    import torch
    from PIL import Image

    if self.err:
        raise RuntimeError(f"A14B load failed: {self.err}")
    sys.path.insert(0, "/root")
    from hyb.wan import A14B_FPS, NEGATIVE_B, prompt_for, prompt_for_char

    img = Image.open(start).convert("RGB")
    _log(f"generate {name} ({clip}, seed {seed}, {frames} frames) at {img.size}")
    t = time.time()
    torch.cuda.reset_peak_memory_stats()
    arr = self.g.gen(img, prompt_for(clip) if she is None else prompt_for_char(clip, she), seed, img.size[0], img.size[1], frames=frames, steps=4,
                     negative=NEGATIVE_B, last=img)
    gen_s = round(time.time() - t, 1)
    d = Path(root) / "clips16"
    d.mkdir(parents=True, exist_ok=True)
    write_mp4(d / f"{name}.mp4", arr, A14B_FPS, crf=10, preset="slow")
    work.commit()
    _log(f"generated {name} in {gen_s}s")
    s0 = np.asarray(img, np.float32)
    idx = np.linspace(0, len(arr) - 1, 8).round().astype(int)
    strip = np.concatenate([arr[i, ::4, ::4] for i in idx], 1)
    g = arr[:, ::4, ::4].astype(np.float32)
    return {"name": name, "clip": clip, "seed": seed, "gen_s": gen_s, "frames16": int(len(arr)),
            "start_mad": round(float(np.abs(arr[0] - s0).mean()), 2),
            "end_mad": round(float(np.abs(arr[-1] - s0).mean()), 2),
            "max_mad_from_start": round(float(np.abs(g - s0[::4, ::4]).mean((1, 2, 3)).max()), 2),
            "peak_mem_gb": round(torch.cuda.max_memory_allocated() / 1e9, 1), "load_s": self.load_s,
            "strip": _jpg(Image.fromarray(strip)), "usd": round(gen_s * GPU_S["H100"], 3)}


def _ab_gen(self, name, clip, seed, start, flf, frames, root="/work/avbody"):
    """Waist-up body clip (5 Dec): the start frame's window (v1 1088x1088, v2 1280x1088), Lightning 4 steps, ends on
    the start frame when flf."""
    import numpy as np
    import torch
    from PIL import Image

    if self.err:
        raise RuntimeError(f"A14B load failed: {self.err}")
    sys.path.insert(0, "/root")
    from hyb import avbody as ab
    from hyb.wan import A14B_FPS, NEGATIVE_B, prompt_for, retime

    img = Image.open(start).convert("RGB")
    _log(f"generate {name} ({clip}, seed {seed}, flf {flf}) at {img.size}")
    t = time.time()
    torch.cuda.reset_peak_memory_stats()
    arr = self.g.gen(img, prompt_for(clip), seed, img.size[0], img.size[1], frames=frames, steps=4,
                     negative=NEGATIVE_B, last=img if flf else None)
    gen_s = round(time.time() - t, 1)
    _log(f"generated {name} in {gen_s}s; retime 16->25 fps")
    t = time.time()
    arr25 = retime(arr, A14B_FPS, 25)
    retime_s = round(time.time() - t, 1)
    d = Path(root) / "clips"
    d.mkdir(parents=True, exist_ok=True)
    write_mp4(d / f"{name}.mp4", arr25, 25, crf=12, preset="slow")
    work.commit()
    s0 = np.asarray(img, np.float32)
    prev = Path("/tmp/prev.mp4")
    write_mp4(prev, arr25[:, ::2, ::2], 25, crf=24)
    idx = np.linspace(0, len(arr25) - 1, 6).round().astype(int)
    strip = np.concatenate([arr25[i, ::4, ::4] for i in idx], 1)
    g = arr25[:, ::4, ::4].astype(np.float32)
    return {"name": name, "clip": clip, "seed": seed, "flf": flf, "gen_s": gen_s, "retime_s": retime_s,
            "frames": int(len(arr25)), "start_mad": round(float(np.abs(arr25[0] - s0).mean()), 2),
            "end_mad": round(float(np.abs(arr25[-1] - s0).mean()), 2),
            "max_mad_from_start": round(float(np.abs(g - s0[::4, ::4]).mean((1, 2, 3)).max()), 2),
            "peak_mem_gb": round(torch.cuda.max_memory_allocated() / 1e9, 1), "load_s": self.load_s,
            "mp4_small": prev.read_bytes(), "strip": _jpg(Image.fromarray(strip)),
            "usd": round((gen_s + retime_s) * GPU_S["H100"], 3)}


def _a14b_gen(self, name: str, clip: str, seed: int, frames: int, steps: int, start: str) -> dict:
        import numpy as np
        import torch

        if self.err:
            raise RuntimeError(f"A14B load failed: {self.err}")
        from PIL import Image

        sys.path.insert(0, "/root")
        from hyb import geo
        from hyb.wan import A14B_FPS, prompt_for, retime

        img = Image.open(start).convert("RGB").resize((geo.GEN_W, geo.GEN_H), Image.LANCZOS)
        _log(f"generate {name}")
        t = time.time()
        torch.cuda.reset_peak_memory_stats()
        arr = self.g.gen(img, prompt_for(clip), seed, geo.GEN_W, geo.GEN_H, frames=frames, steps=steps)
        gen_s = round(time.time() - t, 1)
        _log(f"generated {name} in {gen_s}s; retime 16->25 fps")
        t = time.time()
        arr25 = retime(arr, A14B_FPS, 25)
        retime_s = round(time.time() - t, 1)
        d = Path("/work/clips")
        d.mkdir(parents=True, exist_ok=True)
        write_mp4(d / f"{name}.mp4", arr25, 25, crf=12, preset="slow")
        write_mp4(d / f"{name}_16fps.mp4", arr, A14B_FPS, crf=12, preset="slow")
        s0 = np.asarray(img, np.float32)
        work.commit()
        prev = Path("/tmp/prev.mp4")
        write_mp4(prev, arr25[:, ::2, ::2], 25, crf=26)
        idx = np.linspace(0, len(arr25) - 1, 6).round().astype(int)
        strip = np.concatenate([arr25[i, ::4, ::4] for i in idx], 1)
        return {"name": name, "gen_s": gen_s, "retime_s": retime_s, "frames": int(len(arr25)),
                "end_mad": round(float(np.abs(arr25[-1].astype(np.float32) - s0).mean()), 2),
                "peak_mem_gb": round(torch.cuda.max_memory_allocated() / 1e9, 1), "load_s": self.load_s,
                "container_s": round(time.time() - self.t0, 1), "mp4_small": prev.read_bytes(),
                "strip": _jpg(Image.fromarray(strip)), "usd": round((gen_s + retime_s) * GPU_S["H100"], 3)}


@app.cls(image=gen_image, gpu="H100", volumes={"/work": work}, timeout=3000, scaledown_window=2, max_containers=1,
         memory=131072, cpu=8, retries=0)
class WanA14BFull:
    """The full A14B (no Lightning): 40 steps, CFG 3.5 on both experts. For the quality-vs-cost comparison only."""

    @modal.enter()
    def load(self):
        sys.path.insert(0, "/root")
        from hyb.wan import WanBig

        self.t0, self.err = time.time(), None
        try:
            _log("full A14B container up")
            self.g = WanBig(path=A14B_PREP, fused=True, lightning=False)
        except Exception as e:  # noqa: BLE001
            self.err = repr(e)[:800]
            _log(f"LOAD FAILED {self.err}")
        self.load_s = round(time.time() - self.t0, 1)

    @modal.method()
    def gen(self, name: str, clip: str, seed: int, frames: int, steps: int, start: str) -> dict:
        return _a14b_gen(self, name, clip, seed, frames, steps, start)


@app.function(image=gen_image, volumes={"/work": work}, cpu=4, memory=16384, timeout=1800)
def face_compare(pairs: list, box: tuple = (440, 20, 700, 300), full: bool = False) -> dict:
    """Face close-up strips (2.2x head crop around the start-frame head, every 6th frame) of clip pairs."""
    import numpy as np
    from PIL import Image, ImageDraw

    rows = []
    for a, b in pairs:
        for name in (a, b):
            fr = read_mp4(f"/work/clips/{name}.mp4")
            tiles = []
            for i in range(0, min(len(fr), 126), 9):
                im = Image.fromarray(fr[i]).crop(box).resize((180, 194), Image.BICUBIC)
                ImageDraw.Draw(im).text((3, 3), f"{name[:14]} f{i}", fill=(255, 0, 0))
                tiles.append(im)
            row = Image.new("RGB", (180 * len(tiles), 194), "white")
            for k, t in enumerate(tiles):
                row.paste(t, (180 * k, 0))
            rows.append(row)
    W = max(r.width for r in rows)
    sheet = Image.new("RGB", (W, 194 * len(rows)), "white")
    for k, r in enumerate(rows):
        sheet.paste(r, (0, 194 * k))
    files = {"face_5b_vs_a14b.jpg" if not full else "face_compare.jpg": _jpg(sheet, 90)}
    if full:  # full frames side by side at 3 times
        for a, b in pairs:
            fa, fb = read_mp4(f"/work/clips/{a}.mp4"), read_mp4(f"/work/clips/{b}.mp4")
            tiles = []
            for i in (20, 60, 100):
                tiles += [Image.fromarray(fa[min(i, len(fa) - 1)]).resize((416, 544)),
                          Image.fromarray(fb[min(i, len(fb) - 1)]).resize((416, 544))]
            sh = Image.new("RGB", (416 * len(tiles), 544), "white")
            for k, t in enumerate(tiles):
                sh.paste(t, (416 * k, 0))
            files[f"full_{a}_vs_{b}.jpg"] = _jpg(sh, 88)
    return {"files": files}


def run_clips(jobs, start="/work/frame/start.png"):
    """jobs: [(name, clip, seed, last, frames, steps)] -> results, files."""
    w = Wan()
    files, res = {}, []
    calls = [(n, c, s, l, f, st, start) for n, c, s, l, f, st in jobs]
    for args, r in zip(calls, w.gen.starmap(calls, return_exceptions=True)):
        if isinstance(r, Exception):
            print("clip failed", args[0], repr(r)[:400], flush=True)
            res.append({"name": args[0], "error": repr(r)[:400]})
            continue
        files[f"clips/{r['name']}_small.mp4"] = r.pop("mp4_small")
        files[f"clips/{r['name']}_strip.jpg"] = r.pop("strip")
        res.append(r)
        print(json.dumps(r), flush=True)
    return res, files


# ------------------------------------------------------------------------------------------------ prep
def _activity_apex(cat, dist, ext):
    import numpy as np

    sig = np.asarray(ext if cat in ("point_left", "point_mid", "point_right", "handover") else dist, float)
    if sig.max() <= 0:
        return 0, sig
    k = np.convolve(sig, np.ones(3) / 3, mode="same")
    return int(np.argmax(k >= 0.85 * k.max())), sig


@app.function(image=gen_image, gpu="L4", volumes={"/work": work}, cpu=4, memory=32768, timeout=3600,
              scaledown_window=2)
def prep_fn(names: list) -> dict:
    """Per clip: BiRefNet matte per frame, pose distance to the start frame (1 - IoU of the mattes), arm extension
    toward the board (left edge of the upper-body matte), apex frame, outfit colour drift; contact strip."""
    import numpy as np
    from PIL import Image, ImageDraw

    sys.path.insert(0, "/root")
    from hyb.chain import category
    from hyb.matte import Matter

    m = Meter("prep", 4, 32, "L4")
    matter = Matter()
    start = np.asarray(Image.open("/work/frame/start.png").convert("RGB"))
    m0 = matter(start)[0] > 127
    ys, xs = np.nonzero(m0)
    top, bot = ys.min(), ys.max()
    upper = (np.arange(start.shape[0]) < top + 0.55 * (bot - top))[:, None]
    left0 = xs[ys < top + 0.55 * (bot - top)].min()
    torso = slice(int(top + 0.22 * (bot - top)), int(top + 0.45 * (bot - top)))
    legs = slice(int(top + 0.6 * (bot - top)), int(top + 0.9 * (bot - top)))

    def colors(f, mk):
        return [f[torso][mk[torso]].mean(0), f[legs][mk[legs]].mean(0)]

    c0 = colors(start.astype(np.float32), m0)
    out, files = {}, {}
    for name in names:
        fr = read_mp4(f"/work/clips/{name}.mp4")
        mt = matter(fr)
        mk = mt > 127
        inter = (mk & m0).sum((1, 2))
        union = (mk | m0).sum((1, 2))
        dist = 1 - inter / np.maximum(union, 1)
        ext = []
        for k in range(len(mk)):
            u = mk[k] & upper
            cols = np.nonzero(u.any(0))[0]
            ext.append(max(0, int(left0 - cols.min())) if len(cols) else 0)
        apex, sig = _activity_apex(category(name), dist, ext)
        drift = []
        for k in range(0, len(fr), 10):
            ck = colors(fr[k].astype(np.float32), mk[k])
            drift.append(float(max(np.abs(ck[0] - c0[0]).max(), np.abs(ck[1] - c0[1]).max())))
        np.savez_compressed(f"/tmp/{name}_matte.npz", matte=mt)
        Path("/work/prep").mkdir(parents=True, exist_ok=True)
        Path(f"/work/prep/{name}_matte.npz").write_bytes(Path(f"/tmp/{name}_matte.npz").read_bytes())
        info = {"n": int(len(fr)), "dist": [round(float(x), 4) for x in dist], "ext_px": ext, "apex": apex,
                "end_dist": round(float(dist[-1]), 4), "max_dist": round(float(dist.max()), 4),
                "max_ext_px": int(max(ext)), "color_drift_max": round(max(drift), 1),
                "start_mad": round(float(np.abs(fr[0].astype(np.float32) - start).mean()), 2),
                "end_mad": round(float(np.abs(fr[-1].astype(np.float32) - start).mean()), 2)}
        Path(f"/work/prep/{name}.json").write_text(json.dumps(info))
        out[name] = info
        idx = sorted(set([0, apex, len(fr) - 1] + list(np.linspace(0, len(fr) - 1, 6).round().astype(int))))
        tiles = [Image.fromarray(fr[i]).resize((208, 272)) for i in idx]
        strip = Image.new("RGB", (208 * len(tiles), 290), "white")
        d = ImageDraw.Draw(strip)
        for j, (i, t) in enumerate(zip(idx, tiles)):
            strip.paste(t, (208 * j, 18))
            d.text((208 * j + 4, 2), f"{name} f{i}{' apex' if i == apex else ''}", fill=(200, 0, 0))
        files[f"prep/{name}_strip.jpg"] = _jpg(strip, 85)
        print(name, json.dumps({k: v for k, v in info.items() if k not in ("dist", "ext_px")}), flush=True)
    work.commit()
    return m.done({"clips": out, "files": files})


# ------------------------------------------------------------------------------------------------ chain
@app.function(image=gen_image, gpu="L4", volumes={"/work": work}, cpu=8, memory=65536, timeout=3600,
              scaledown_window=2)
def chain_fn(use: list, n_total: int, hard: bool = False) -> dict:
    """The clip graph on the demo events -> the 25 fps window video + matte; joins crossfaded with a RAFT morph.
    Reports the frame-difference jump at every join vs inside clips (and what a hard cut would have been)."""
    import numpy as np
    import torch
    import torch.nn.functional as F
    from PIL import Image
    from torchvision.models.optical_flow import Raft_Large_Weights, raft_large

    sys.path.insert(0, "/root")
    from hyb import chain

    m = Meter("chain", 8, 64, "L4")
    motion = json.loads(Path("/root/inputs/motion_m2_v2.json").read_text())
    lib = {}
    for i, name in enumerate(use):
        lib[name] = json.loads(Path(f"/work/prep/{name}.json").read_text())
        lib[name]["rank"] = i
    segs, report = chain.plan(motion, lib, n_total)
    src = chain.timeline_sources(segs, n_total)
    clips = {s["clip"] for s in segs}
    frames = {c: read_mp4(f"/work/clips/{c}.mp4") for c in clips}
    mattes = {c: np.load(f"/work/prep/{c}_matte.npz")["matte"] for c in clips}
    raft = raft_large(weights=Raft_Large_Weights.DEFAULT).eval().cuda()

    def T(a):
        return torch.from_numpy(a).cuda().permute(2, 0, 1)[None].float() / 127.5 - 1

    def flow(a, b):
        with torch.no_grad():
            return raft(a, b, num_flow_updates=12)[-1]

    H, W = next(iter(frames.values())).shape[1:3]
    gy, gx = torch.meshgrid(torch.arange(H, device="cuda"), torch.arange(W, device="cuda"), indexing="ij")

    def warp(img, f):
        x = (gx + f[0, 0]) / (W - 1) * 2 - 1
        y = (gy + f[0, 1]) / (H - 1) * 2 - 1
        return F.grid_sample(img, torch.stack([x, y], -1)[None], mode="bilinear", padding_mode="border",
                             align_corners=True)

    def get(c, fi):
        a, b = int(np.floor(fi)), min(int(np.floor(fi)) + 1, len(frames[c]) - 1)
        w = fi - a
        if w < 1e-3:
            return frames[c][a].astype(np.float32), mattes[c][a].astype(np.float32)
        return (frames[c][a] * (1 - w) + frames[c][b] * w), (mattes[c][a] * (1 - w) + mattes[c][b] * w)

    out = np.zeros((n_total, H, W, 3), np.uint8)
    mat = np.zeros((n_total, H, W), np.uint8)
    for t, s in enumerate(src):
        if len(s) == 1 or hard:
            j, fi, _ = s[-1] if (hard and len(s) == 2 and s[1][2] >= 0.5) else s[0]
            f, mm = get(segs[j]["clip"], fi)
        else:
            (ja, fa, wa), (jb, fb, wb) = s
            A, ma = get(segs[ja]["clip"], fa)
            B, mb = get(segs[jb]["clip"], fb)
            ta, tb = T(A.astype(np.uint8)), T(B.astype(np.uint8))
            fab, fba = flow(ta, tb), flow(tb, ta)
            # backward warps to the intermediate time wb: A(x - wb*F_ab), B(x - wa*F_ba)
            Aw = warp(ta, -wb * fab)
            Bw = warp(tb, -wa * fba)
            I = (wa * Aw + wb * Bw)
            f = ((I[0].permute(1, 2, 0).clamp(-1, 1) + 1) * 127.5).cpu().numpy()
            mat_a = warp(torch.from_numpy(np.asarray(ma, np.float32)).cuda()[None, None], -wb * fab)
            mat_b = warp(torch.from_numpy(np.asarray(mb, np.float32)).cuda()[None, None], -wa * fba)
            mm = (wa * mat_a + wb * mat_b)[0, 0].cpu().numpy()
        out[t] = np.clip(f, 0, 255).round().astype(np.uint8)
        mat[t] = np.clip(mm, 0, 255).round().astype(np.uint8)
    # frame-to-frame change on the person (downscaled gray), joins vs inside clips
    g = out[:, ::4, ::4].astype(np.float32).mean(3)
    pm = (mat[:, ::4, ::4] > 60)
    D = np.array([0.0] + [float(np.abs(g[t] - g[t - 1])[pm[t] | pm[t - 1]].mean()) for t in range(1, n_total)])
    join_t = sorted({t for t, s in enumerate(src) if len(s) == 2})
    in_clip = np.array([len(s) == 1 for s in src])
    in_clip[0] = False
    base = float(np.median(D[in_clip]))
    joins = []
    for s0 in [s for s in segs[1:]]:
        rng = list(range(max(1, s0["t0"] - 1), min(n_total, s0["t0"] + chain.M + 2)))
        prev = [p for p in segs if p["t0"] < s0["t0"]][-1]
        A = frames[prev["clip"]][int(min(chain.frame_index(prev, s0["t0"] - prev["t0"] + chain.M - 1),
                                         len(frames[prev["clip"]]) - 1))]
        B = frames[s0["clip"]][int(s0["a"])]
        cut = float(np.abs(A[::4, ::4].astype(np.float32).mean(2) - B[::4, ::4].astype(np.float32).mean(2))
                    [pm[min(s0["t0"], n_total - 1)]].mean())
        jmax = float(D[rng].max())
        joins.append({"t": round(s0["t0"] / chain.FPS, 2), "from": prev["clip"], "to": s0["clip"],
                      "max_step": round(jmax, 2), "ratio_vs_median": round(jmax / base, 2),
                      "hard_cut_step": round(cut, 2), "hard_cut_ratio": round(cut / base, 2)})
    p95 = float(np.percentile(D[in_clip], 95))
    d = Path("/work/chain")
    d.mkdir(parents=True, exist_ok=True)
    tag = "hard" if hard else "blend"
    write_mp4(d / f"window_{tag}.mp4", out, 25, crf=12, audio="/root/inputs/demo_m2_v2.wav", preset="slow")
    np.savez_compressed(f"/tmp/matte_{tag}.npz", matte=mat)
    (d / f"matte_{tag}.npz").write_bytes(Path(f"/tmp/matte_{tag}.npz").read_bytes())
    plan = {"segments": segs, "report": report, "joins": joins, "step_median": round(base, 2),
            "step_p95_in_clip": round(p95, 2), "D": [round(x, 2) for x in D]}
    (d / f"plan_{tag}.json").write_text(json.dumps(plan))
    work.commit()
    small = Path("/tmp/small.mp4")
    write_mp4(small, out[:, ::2, ::2], 25, crf=24, audio="/root/inputs/demo_m2_v2.wav")
    print(json.dumps({k: v for k, v in plan.items() if k != "D"}, default=str)[:6000], flush=True)
    return m.done({"plan": {k: v for k, v in plan.items()}, "files": {f"chain/window_{tag}_small.mp4":
                                                                     small.read_bytes()}})


# ------------------------------------------------------------------------------------------------ lips
def _closeup(frames, boxes, size=256, k=2.2):
    """Face close-up video frames (square crop around the MuseTalk box centre)."""
    import cv2
    import numpy as np

    out = []
    for f, b in zip(frames, boxes):
        cx, cy = (b[0] + b[2]) / 2, (b[1] + b[3]) / 2 - 0.15 * (b[3] - b[1])
        s = k * max(b[2] - b[0], b[3] - b[1])
        x0, y0 = int(round(cx - s / 2)), int(round(cy - s / 2))
        x1, y1 = x0 + int(round(s)), y0 + int(round(s))
        pad = np.pad(f, ((200, 200), (200, 200), (0, 0)), mode="edge")
        c = pad[max(0, y0 + 200):y1 + 200, max(0, x0 + 200):x1 + 200]
        if c.size == 0:  # face box ran past the padded frame: keep the clip length, show the full frame
            c = f
        out.append(cv2.resize(c, (size, size), interpolation=cv2.INTER_CUBIC))
    return np.stack(out)


def _score(paths):
    sys.path[:0] = ["/opt/sync", "/sync"]
    try:
        from syncscore import score
    except ImportError:  # 6 Dec: the scorer's code is not in this image (factory GPU app): sync "not scored"
        return {name: {"error": "not scored (no sync scorer in this image)"} for name in paths}

    res = {}
    for name, p in paths.items():
        try:
            r = score(str(p), ckpt="/sync/syncscore/ckpt/syncnet_ar.pt")
        except Exception as e:  # noqa: BLE001
            r = {"error": repr(e)[:300]}
        res[name] = {k: r.get(k) for k in ("conf_at0_seg", "conf_seg", "conf_at0", "confidence", "offset",
                                            "seg_offset_ok", "segments", "frames", "face_frac", "error")}
        print("SCORE", name, json.dumps(res[name]), flush=True)
    return res


@app.function(image=lips_image, volumes={"/work": work}, cpu=4, memory=8192, timeout=1800)
def musetalk_fetch() -> dict:
    sys.path.insert(0, "/root")
    from hyb import lips

    m = Meter("musetalk_fetch", 4, 8)
    lips.fetch_weights()
    work.commit()
    return m.done()


@app.function(image=lips_image, gpu="L40S", volumes={"/work": work, "/sync": syncvol}, cpu=8, memory=65536,
              timeout=3600, scaledown_window=2)
def lips_fn(tag: str = "blend", variants: list = None) -> dict:
    """MuseTalk 1.5 on the chained window video with the demo wav (offline whisper features, and streaming
    features computed chunk by chunk as live), face close-ups, Arabic lip-sync scores (base = no MuseTalk)."""
    import cv2
    import librosa
    import numpy as np

    sys.path.insert(0, "/root")
    from hyb import lips

    m = Meter("lips", 8, 64, "L40S")
    wav = "/root/inputs/demo_m2_v2.wav"
    fr = read_mp4(f"/work/chain/window_{tag}.mp4")
    t0 = time.time()
    boxes, ok = lips.track_boxes(fr)
    alpha = lips.mouth_alpha(ok, lips.track_boxes.yaw)
    log = {"track_s": round(time.time() - t0, 1), "face_found": round(float(ok.mean()), 3),
           "mouth_on_frac": round(float((alpha > 0.5).mean()), 3),
           "box_h_px": round(float(np.median(boxes[:, 3] - boxes[:, 1])), 1)}
    d = Path("/work/lips")
    d.mkdir(parents=True, exist_ok=True)
    np.save(d / f"boxes_{tag}.npy", boxes)
    mt = lips.MuseTalk()
    bgr = [f[..., ::-1].copy() for f in fr]
    t0 = time.time()
    mats = mt.materials(bgr, boxes)
    log["materials_ms_per_frame"] = round((time.time() - t0) / len(bgr) * 1000, 1)
    vids, files = {}, {}
    # base close-up (the chained video's own mouth) for reference
    tmp = Path("/tmp/lips")
    tmp.mkdir(exist_ok=True)
    write_mp4(tmp / "close_base.mp4", _closeup(fr, boxes), 25, crf=14, audio=wav)
    vids["close_base.mp4"] = tmp / "close_base.mp4"
    audio = librosa.load(wav, sr=16000)[0]
    mt.load_tiny()
    for var in variants or ["offline", "stream", "stream_taesd"]:
        t0 = time.time()
        if var == "offline":
            ch = mt.whisper_chunks(wav)
        else:  # live: features chunk by chunk (5 frames = 200 ms), whisper window = last <= 30 s + 120 ms look-ahead
            parts = []
            for e in range(5, len(fr) + 5, 5):
                e = min(e, len(fr))
                parts.append(mt.stream_features(audio, e, e - (len(parts) * 5), look=3))
            import torch
            ch = torch.cat(parts, 0)
        res = mt.render(bgr, mats, ch, batch=16, tiny=var.endswith("taesd"), alpha=alpha)
        n = len(res)
        log[f"{var}_render_s"] = round(time.time() - t0, 1)
        rgb = np.stack([r[..., ::-1] for r in res])
        write_mp4(d / f"window_{tag}_lips_{var}.mp4", rgb, 25, crf=12, audio=wav, preset="slow")
        write_mp4(tmp / f"close_{var}.mp4", _closeup(rgb, boxes[:n]), 25, crf=14, audio=wav)
        vids[f"close_{var}.mp4"] = tmp / f"close_{var}.mp4"
        files[f"lips/close_{var}.mp4"] = (tmp / f"close_{var}.mp4").read_bytes()
        # face patch stream size (what a browser-side compositor would receive): 256x256 crop of the box area
        patches = np.stack([cv2.resize(r[mats[i]["box"][1]:mats[i]["box"][3], mats[i]["box"][0]:mats[i]["box"][2]],
                                       (160, 160)) for i, r in enumerate(rgb)])
        write_mp4(tmp / f"patch_{var}.mp4", patches, 25, crf=23)
        log[f"{var}_patch_kbps"] = round((tmp / f"patch_{var}.mp4").stat().st_size * 8 / (n / 25) / 1000, 1)
    files["lips/close_base.mp4"] = (tmp / "close_base.mp4").read_bytes()
    work.commit()
    log["scores"] = _score(vids)
    # a few stills: base vs MuseTalk close-ups
    idx = np.linspace(40, len(fr) - 40, 6).round().astype(int)
    cb = read_mp4(tmp / "close_base.mp4")
    co = read_mp4(tmp / "close_offline.mp4") if (tmp / "close_offline.mp4").exists() else cb
    from PIL import Image
    sheet = np.concatenate([np.concatenate([cb[i], co[i]], 0) for i in idx], 1)
    files["lips/closeup_sheet.jpg"] = _jpg(Image.fromarray(sheet))
    print(json.dumps(log), flush=True)
    return m.done({"log": log, "files": files})


# ------------------------------------------------------------------------------------------------ final
@app.function(image=lips_image, volumes={"/work": work, "/asm": asmvol}, cpu=8, memory=32768, timeout=3600)
def final_fn(src: str, tag: str = "blend", v4: str = "") -> dict:
    """1080p: plate + lip-synced window + board ink under the person + light grain + audio; side-by-side with v4."""
    import subprocess

    import numpy as np
    from PIL import Image

    sys.path.insert(0, "/root")
    from hyb.comp import Compositor

    m = Meter("final", 8, 32)
    wav = "/root/inputs/demo_m2_v2.wav"
    win = read_mp4(src)
    mat = np.load(f"/work/chain/matte_{tag}.npz")["matte"]
    n = min(len(win), len(mat))
    comp = Compositor("/root/inputs/plate_classroom.png", "/root/inputs/board_v2_m2/board_spec.json",
                      "/root/inputs/board_v2_m2")
    d = Path("/work/final")
    d.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    frames = np.stack([comp.frame(i / 25, win[i], mat[i]) for i in range(n)])
    ms = (time.time() - t0) / n * 1000
    out = d / "teacher_m2_hybrid_v1.mp4"
    write_mp4(out, frames, 25, crf=20, audio=wav, preset="slow")
    files = {"teacher_m2_hybrid_v1.mp4": out.read_bytes()}
    picks = [int(t * 25) for t in (1.5, 5.8, 10.5, 13.7, 19.5, 24.2, 28.0) if int(t * 25) < n]
    sheet = Image.new("RGB", (640 * 4, 360 * 2), "white")
    for k, i in enumerate(picks):
        sheet.paste(Image.fromarray(frames[i]).resize((640, 360), Image.LANCZOS), ((k % 4) * 640, (k // 4) * 360))
    files["hybrid_v1_sheet.jpg"] = _jpg(sheet, 88)
    files["hybrid_v1_frame_pointing.png"] = _png(Image.fromarray(frames[picks[3]]))
    log = {"compose_ms_per_frame_1core_numpy": round(ms, 1), "frames": n,
           "mp4_mbps": round(out.stat().st_size * 8 / (n / 25) / 1e6, 2)}
    # side by side with v4 (v4 at 30 fps; both scaled to 960x540)
    v4p = v4 or "/asm/m2/out_v4/teacher_m2_board_v4.mp4"
    if not Path(v4p).exists():
        v4p = next((str(p) for p in Path("/asm/m2").rglob("teacher_m2_board_v4.mp4")), "")
    log["v4"] = v4p
    if v4p:
        sbs = d / "side_by_side_v4_hybrid_v1.mp4"
        font = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
        lab = (f"drawtext=fontfile={font}:fontsize=28:fontcolor=white:box=1:boxcolor=black@0.5:x=16:y=16:text=")
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", v4p, "-i", str(out), "-filter_complex",
                        f"[0:v]fps=25,scale=960:540,{lab}'v4 (3D)'[a];[1:v]scale=960:540,{lab}'hybrid v1'[b];"
                        "[a][b]hstack=inputs=2[v]", "-map", "[v]", "-map", "1:a", "-c:v", "libx264", "-crf", "22",
                        "-preset", "medium", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(sbs)], check=True)
        files["side_by_side_v4_hybrid_v1.mp4"] = sbs.read_bytes()
    # bandwidth of a server-composited stream at the window size and at 1080p (x264 veryfast, CRF 23)
    t0 = time.time()
    write_mp4("/tmp/win_stream.mp4", win[:250], 25, crf=23, preset="veryfast")
    log["enc_window_ms_per_frame_x264_veryfast"] = round((time.time() - t0) / 250 * 1000, 1)
    log["window_stream_kbps_crf23"] = round(Path("/tmp/win_stream.mp4").stat().st_size * 8 / 10 / 1000, 0)
    t0 = time.time()
    write_mp4("/tmp/full_stream.mp4", frames[:250], 25, crf=23, preset="veryfast")
    log["enc_1080p_ms_per_frame_x264_veryfast"] = round((time.time() - t0) / 250 * 1000, 1)
    log["full_stream_kbps_crf23"] = round(Path("/tmp/full_stream.mp4").stat().st_size * 8 / 10 / 1000, 0)
    t0 = time.time()
    _ = read_mp4("/tmp/win_stream.mp4")
    log["dec_window_ms_per_frame"] = round((time.time() - t0) / 250 * 1000, 2)
    work.commit()
    print(json.dumps(log), flush=True)
    return m.done({"log": log, "files": files})


# ------------------------------------------------------------------------------------------------ bench
def _bench(gpu: str, tag: str, secs: int, streams: list) -> dict:
    """Live MuseTalk loop on one GPU: audio arrives in 200 ms chunks (5 frames at 25 fps, 120 ms look-ahead);
    per chunk and stream: log-mel of the last <= 30 s (GPU), whisper-tiny encoder, UNet + VAE decode of the 5 mouth
    crops, paste-back into the window frames (CPU threads). Library materials (face box, latents, blend masks) are
    precomputed per clip frame, offline. Modes: b1 = one stream, frame by frame (batch 1); chunk = one stream, the
    chunk's 5 frames in one batch; S streams = all streams' chunks batched together."""
    import concurrent.futures as cf

    import librosa
    import numpy as np
    import torch

    sys.path.insert(0, "/root")
    from hyb import lips

    m = Meter(f"bench_{gpu}", 8, 32, gpu)
    fr = read_mp4(f"/work/chain/window_{tag}.mp4")[:125]
    boxes = np.load(f"/work/lips/boxes_{tag}.npy")[:125]
    bgr = [f[..., ::-1].copy() for f in fr]
    t0 = time.time()
    mt = lips.MuseTalk()
    load_s = time.time() - t0
    t0 = time.time()
    mats = mt.materials(bgr, boxes)
    mat_ms = (time.time() - t0) / len(bgr) * 1000
    audio = librosa.load("/root/inputs/demo_m2_v2.wav", sr=16000)[0]
    CH = 5
    sync = torch.cuda.synchronize
    for _ in range(3):
        mt.infer(mats[0]["lat"], mt.stream_features(audio, 50, 1))
    sync()
    res = {"gpu": gpu, "name": torch.cuda.get_device_name(0), "load_s": round(load_s, 1),
           "materials_ms_per_frame": round(mat_ms, 1), "chunk_frames": CH, "lookahead_ms": 120}
    face = mt.infer(mats[0]["lat"], mt.stream_features(audio, 50, 1))[0]
    t0 = time.time()
    for i in range(50):
        mt.paste(bgr[i], face, mats[i])
    res["paste_ms_per_frame_cpu_1thread"] = round((time.time() - t0) / 50 * 1000, 2)
    import cv2
    from musetalk.utils.blending import get_image_blending
    x1, y1, x2, y2 = mats[3]["box"]
    ref = get_image_blending(bgr[3], cv2.resize(face, (x2 - x1, y2 - y1)), [x1, y1, x2, y2], mats[3]["mask"],
                             mats[3]["cbox"])
    res["paste_vs_musetalk_maxdiff"] = int(np.abs(ref.astype(int) - mt.paste(bgr[3], face, mats[3]).astype(int)).max())
    pool = cf.ThreadPoolExecutor(8)
    n_chunks = secs * 25 // CH

    def run(S, mode, tiny=False):
        lat, parts = [], {"mel": [], "enc": [], "net": [], "paste": []}
        t_all = time.time()
        for c in range(n_chunks):
            e = 250 + (c + 1) * CH
            ta = time.time()
            wins = [mt.window(audio, e) for _ in range(S)]
            mel = mt.log_mel([w[0] for w in wins])
            sync(); tb = time.time()
            feat = mt.encode(mel)
            ch = torch.cat([mt.slice_frames(feat[i], wins[i][1], e, CH) for i in range(S)], 0)
            sync(); tc = time.time()
            idx = [(c * CH + k) % len(mats) for _ in range(S) for k in range(CH)]
            lats = torch.cat([mats[i]["lat"] for i in idx], 0)
            if mode == "b1":
                faces = np.concatenate([mt.infer(lats[k:k + 1], ch[k:k + 1], tiny) for k in range(len(idx))], 0)
            else:
                faces = mt.infer(lats, ch, tiny)
            sync(); td = time.time()
            list(pool.map(lambda kf: mt.paste(bgr[idx[kf[0]]], kf[1], mats[idx[kf[0]]]), enumerate(faces)))
            te = time.time()
            lat.append((te - ta) * 1000)
            for k, v in zip(parts, (tb - ta, tc - tb, td - tc, te - td)):
                parts[k].append(v * 1000)
        wall = time.time() - t_all
        lat = np.array(lat)
        return {"streams": S, "mode": mode, "decoder": "taesd" if tiny else "sd-vae", "fps_total": round(S * n_chunks * CH / wall, 1),
                "fps_per_stream": round(n_chunks * CH / wall, 1),
                "chunk_ms_p50": round(float(np.median(lat)), 1), "chunk_ms_p95": round(float(np.percentile(lat, 95)), 1),
                **{f"{k}_ms_p50": round(float(np.median(v)), 1) for k, v in parts.items()},
                "realtime": bool(np.percentile(lat, 95) < CH * 40 * 0.9)}

    for B in (1, 5, 10, 20):
        lb = torch.cat([mats[k % len(mats)]["lat"] for k in range(B)], 0)
        cb = torch.cat([mt.stream_features(audio, 60, 1)] * B, 0)
        mt.infer_parts(lb, cb)
        u, v = zip(*[mt.infer_parts(lb, cb) for _ in range(5)])
        res[f"net_B{B}"] = {"unet_ms": round(float(np.median(u)), 1), "vae_ms": round(float(np.median(v)), 1),
                            "ms_per_frame": round(float(np.median(u) + np.median(v)) / B, 1)}
    print(gpu, "eager", json.dumps({k: v for k, v in res.items() if k.startswith("net_")}), flush=True)
    mt.load_tiny()
    for B in (1, 5, 20):
        lb = torch.cat([mats[k % len(mats)]["lat"] for k in range(B)], 0)
        cb = torch.cat([mt.stream_features(audio, 60, 1)] * B, 0)
        mt.infer_parts(lb, cb, True)
        u, v = zip(*[mt.infer_parts(lb, cb, True) for _ in range(5)])
        res[f"tiny_B{B}"] = {"unet_ms": round(float(np.median(u)), 1), "vae_ms": round(float(np.median(v)), 1),
                             "ms_per_frame": round(float(np.median(u) + np.median(v)) / B, 1)}
    print(gpu, "tiny", json.dumps({k: v for k, v in res.items() if k.startswith("tiny_")}), flush=True)
    for tiny in (False, True):
        sfx = "_taesd" if tiny else ""
        for S, mode in [(1, "b1"), (1, "chunk")] + [(S, "batch") for S in streams if S > 1]:
            r = run(S, mode, tiny)
            res[f"S{S}_{mode}{sfx}"] = r
            print(gpu, json.dumps(r), flush=True)
            if mode == "batch" and not r["realtime"]:
                break
    if os.environ.get("HYB_COMPILE", "1") == "1":  # CUDA graphs for the launch-bound UNet (fixed batch shapes)
        try:
            t0 = time.time()
            mt.compile_unet()
            for S, mode in [(1, "b1"), (1, "chunk")] + [(S, "batch") for S in streams if S > 1]:
                run(S, mode, True)  # warm-up: compiles / captures this batch shape
                r = run(S, mode, True)
                r["compiled_unet"] = True
                res[f"S{S}_{mode}_taesd_compiled"] = r
                print(gpu, "compiled", json.dumps(r), flush=True)
                if mode == "batch" and not r["realtime"]:
                    break
            res["compile_s_total"] = round(time.time() - t0, 1)
        except Exception as e:  # noqa: BLE001
            res["compile_error"] = repr(e)[:300]
    res["peak_mem_gb"] = round(torch.cuda.max_memory_allocated() / 1e9, 2)
    return m.done(res)


@app.function(image=lips_image, gpu="T4", volumes={"/work": work}, cpu=8, memory=32768, timeout=1800, scaledown_window=2)
def bench_t4(tag: str, secs: int, streams: list) -> dict:
    return _bench("T4", tag, secs, streams)


@app.function(image=lips_image, gpu="L4", volumes={"/work": work}, cpu=8, memory=32768, timeout=1800, scaledown_window=2)
def bench_l4(tag: str, secs: int, streams: list) -> dict:
    return _bench("L4", tag, secs, streams)


@app.function(image=lips_image, gpu="A10G", volumes={"/work": work}, cpu=8, memory=32768, timeout=1800,
              scaledown_window=2)
def bench_a10(tag: str, secs: int, streams: list) -> dict:
    return _bench("A10G", tag, secs, streams)


@app.function(image=lips_image, gpu="L40S", volumes={"/work": work}, cpu=8, memory=32768, timeout=1800,
              scaledown_window=2)
def bench_l40s(tag: str, secs: int, streams: list) -> dict:
    return _bench("L40S", tag, secs, streams)


# ------------------------------------------------------------------------------------------------ head bake-off
BAKE = Path("/work/bake")


class _Skip(Exception):
    pass


@app.function(image=lips_image, volumes={"/work": work}, cpu=8, memory=32768, timeout=1800)
def bake_prep(clips: dict, t0: float, secs: float) -> dict:
    """Test inputs: each clip ping-ponged to the audio length (25 fps), the demo audio slice, the first frame's
    face crop (FlashHead-style square, 2.0x face width) as a 512x512 condition image, Ditto weights."""
    import json as _j

    import librosa
    import numpy as np
    import soundfile as sf
    from huggingface_hub import snapshot_download
    from PIL import Image

    sys.path.insert(0, "/root")
    from hyb import frame as fr
    from hyb import heads

    m = Meter("bake_prep", 8, 32)
    BAKE.mkdir(parents=True, exist_ok=True)
    a, _ = librosa.load("/root/inputs/demo_m2_v2.wav", sr=16000, offset=t0, duration=secs)
    sf.write(BAKE / "audio.wav", a, 16000)
    n = int(round(secs * 25))
    info = {}
    for name, src in clips.items():
        f = heads.pingpong(read_mp4(src), n)
        write_mp4(BAKE / f"{name}_src.mp4", f, 25, crf=12, preset="slow")
        lm = heads.landmarks_video([f[0]])[0]
        if lm is None:
            lm = fr.landmarks_mp(f[0])
        fw = lm[454, 0] - lm[234, 0]
        cx, cy = (lm[454, 0] + lm[234, 0]) / 2, (lm[10, 1] + lm[152, 1]) / 2
        side = 2.0 * fw * 1.25
        box = [cx - side / 2, cy - 0.55 * side, cx + side / 2, cy + 0.45 * side]
        Image.fromarray(f[0]).crop([int(round(v)) for v in box]).resize((512, 512), Image.LANCZOS).save(
            BAKE / f"{name}_crop.png")
        Image.fromarray(f[0]).save(BAKE / f"{name}_first.png")
        info[name] = {"frames": int(len(f)), "crop_box": [round(v, 1) for v in box], "face_w": round(float(fw), 1)}
    (BAKE / "info.json").write_text(_j.dumps(info))
    snapshot_download("digital-avatar/ditto-talkinghead", revision="e4a2f60328ee7c32af585ac4b3cce299e4c8e254",
                      local_dir="/work/ditto/checkpoints", allow_patterns=["ditto_cfg/*", "ditto_pytorch/*"])
    work.commit()
    return m.done({"info": info})


@app.function(image=flash_image, volumes={"/work": work}, cpu=8, memory=16384, timeout=1800)
def fh_fetch() -> dict:
    from huggingface_hub import snapshot_download

    m = Meter("fh_fetch", 8, 16)
    snapshot_download("Soul-AILab/SoulX-FlashHead-1_3B", revision="74d81686a7bd750b276ec1ade295bc4077c5868a",
                      local_dir="/work/flashhead/SoulX-FlashHead-1_3B", allow_patterns=[
                          "Model_Lite/*", "Model_Pro/*", "VAE_LTX/*", "VAE_Wan/*", "*.json"])
    snapshot_download("facebook/wav2vec2-base-960h", revision="22aad52d435eb6dbaf354bdad9b0da84ce7d6156",
                      local_dir="/work/flashhead/wav2vec2-base-960h",
                      allow_patterns=["*.json", "*.txt", "pytorch_model.bin"])
    work.commit()
    return m.done()


def _fh(gpu, names, types, save_out=True):
    import librosa
    import numpy as np

    sys.path.insert(0, "/root")
    from hyb.flash import FlashHead

    m = Meter(f"flashhead_{gpu}", 8, 32, gpu)
    audio = librosa.load(str(BAKE / "audio.wav"), sr=16000)[0]
    res = {}
    for t in types:
        try:
            fh = FlashHead(t)
            r = {"load_s": round(fh.load_s, 1)}
            for name in names:
                frames, ms, sl = fh.run(str(BAKE / f"{name}_crop.png"), audio)
                if save_out:
                    write_mp4(BAKE / f"{name}_fh_{t}.mp4", frames[:int(len(audio) / 16000 * 25)], 25, crf=14)
                ms = ms[1:] if len(ms) > 2 else ms  # first chunk includes warm-up
                r[name] = {"chunk_frames": sl, "chunk_ms_p50": round(float(np.median(ms)), 1),
                           "chunk_ms_p95": round(float(np.percentile(ms, 95)), 1),
                           "fps": round(sl / (np.median(ms) / 1000), 1)}
                _log(f"FlashHead {t} {gpu} {name} {r[name]}")
            res[t] = r
            del fh
            import torch
            torch.cuda.empty_cache()
        except Exception as e:  # noqa: BLE001
            res[t] = {"error": repr(e)[:600]}
            _log(f"FlashHead {t} failed: {e!r}"[:800])
    if save_out:
        work.commit()
    return m.done({"flashhead": res})


@app.function(image=flash_image, gpu="L40S", volumes={"/work": work}, cpu=8, memory=32768, timeout=1800, retries=0)
def fh_l40s(names: list, types: list, save_out: bool = True) -> dict:
    return _fh("L40S", names, types, save_out)


@app.function(image=flash_image, gpu="L4", volumes={"/work": work}, cpu=8, memory=32768, timeout=1200, retries=0)
def fh_l4(names: list, types: list, save_out: bool = False) -> dict:
    return _fh("L4", names, types, save_out)


@app.function(image=flash_image, gpu="A10G", volumes={"/work": work}, cpu=8, memory=32768, timeout=1200, retries=0)
def fh_a10(names: list, types: list, save_out: bool = False) -> dict:
    return _fh("A10G", names, types, save_out)


# ---- FlashHead Lite cost bench (owner's go, 3 Dec): small container, 1..3 students per GPU, Sage / FP8 variants
FHC_CPU, FHC_MEM = 4, 24  # one container size for every variant (rss/gpu peaks are reported, to size it later)
FHC_TAG = {"bf16": "lite", "sage": "lites", "fp8": "lite8"}  # quality outputs: BAKE/<clip>_fh_<tag>.mp4


def _fhc(gpu, variant, streams, secs, save_names):
    import librosa
    import numpy as np

    sys.path.insert(0, "/root")
    from hyb import fhcost

    m = Meter(f"fhcost_{gpu}_{variant}", FHC_CPU, FHC_MEM, gpu)
    a = librosa.load(str(BAKE / "audio.wav"), sr=16000)[0]
    audio = np.tile(a, int(np.ceil(secs * 16000 / len(a))))[:int(secs * 16000)]
    cond = str(BAKE / "m_still_crop.png")
    save = [str(BAKE / f"{n}_crop.png") for n in save_names] if variant != "bf16" else []
    out, saved = fhcost.bench(variant, streams, cond, audio, a[:2 * 16000], save, log=_log, save_audio=a)
    files = []
    for png, frames in saved.items():
        name = Path(png).name.replace("_crop.png", "")
        write_mp4(BAKE / f"{name}_fh_{FHC_TAG[variant]}.mp4", frames[:int(len(a) / 16000 * 25)], 25, crf=14)
        files.append(name)
    if files:
        work.commit()
    out.update(gpu=gpu, container={"cpu": FHC_CPU, "mem_gib": FHC_MEM}, saved=files)
    return m.done(out)


_FHC_KW = dict(volumes={"/work": work}, cpu=FHC_CPU, memory=FHC_MEM * 1024, timeout=2400, retries=0)


@app.function(image=flash_image, gpu="L4", **_FHC_KW)
def fhc_l4_bf16(streams: int, secs: float, save_names: list) -> dict:
    return _fhc("L4", "bf16", streams, secs, save_names)


@app.function(image=flashs_image, gpu="L4", **_FHC_KW)
def fhc_l4_sage(streams: int, secs: float, save_names: list) -> dict:
    return _fhc("L4", "sage", streams, secs, save_names)


@app.function(image=flash8_image, gpu="L4", **_FHC_KW)
def fhc_l4_fp8(streams: int, secs: float, save_names: list) -> dict:
    return _fhc("L4", "fp8", streams, secs, save_names)


@app.function(image=flash_image, gpu="T4", **_FHC_KW)
def fhc_t4_bf16(streams: int, secs: float, save_names: list) -> dict:
    return _fhc("T4", "bf16", streams, secs, save_names)


def _ditto_speed(gpu, name):
    import librosa

    sys.path.insert(0, "/root")
    from hyb import heads

    m = Meter(f"ditto_{gpu}", 8, 32, gpu)
    audio = librosa.load(str(BAKE / "audio.wav"), sr=16000)[0]
    res = {}
    for mode in ("online",):
        try:
            d = heads.Ditto(online=True)
            _, t = d.run(str(BAKE / f"{name}_src.mp4"), audio, f"/tmp/ditto_{mode}.mp4")
            res[mode] = t
            _log(f"Ditto {gpu} {mode} {t}")
        except Exception as e:  # noqa: BLE001
            res[mode] = {"error": repr(e)[:600]}
            _log(f"Ditto {gpu} failed {e!r}"[:800])
    return m.done({"ditto": res})


@app.function(image=lips_image, gpu="L4", volumes={"/work": work}, cpu=8, memory=32768, timeout=1200, retries=0)
def ditto_l4(name: str) -> dict:
    return _ditto_speed("L4", name)


@app.function(image=lips_image, gpu="A10G", volumes={"/work": work}, cpu=8, memory=32768, timeout=1200, retries=0)
def ditto_a10(name: str) -> dict:
    return _ditto_speed("A10G", name)


@app.function(image=lips_image, gpu="L40S", volumes={"/work": work}, cpu=8, memory=32768, timeout=1200, retries=0)
def ditto_l40s(name: str) -> dict:
    return _ditto_speed("L40S", name)


@app.function(image=lips_image, gpu="L40S", volumes={"/work": work, "/sync": syncvol}, cpu=8, memory=65536,
              timeout=3000, retries=0)
def bake_run(names: list, starts: dict, fh_types: list, fh_only: bool = False) -> dict:
    """Every method on every test clip -> output video, close-up, Arabic sync score, % frames handled, identity
    (AuraFace cosine to the start frame), and a close-up strip."""
    import cv2
    import librosa
    import numpy as np
    from PIL import Image, ImageDraw

    sys.path.insert(0, "/root")
    from hyb import heads, lips

    m = Meter("bake_run", 8, 64, "L40S")
    wav = str(BAKE / "audio.wav")
    audio = librosa.load(wav, sr=16000)[0]
    ident = heads.Identity()
    if not fh_only:
        mt = lips.MuseTalk()
        mt.load_tiny()
    results, strips, files = {}, [], {}
    for name in names:
        src = read_mp4(BAKE / f"{name}_src.mp4")
        n = min(len(src), int(len(audio) / 16000 * 25))
        src = src[:n]
        start = np.asarray(Image.open(starts[name]).convert("RGB").resize((src.shape[2], src.shape[1])))
        lm0 = heads.landmarks_video([start])[0]
        e0 = ident.embed(start, lm0)
        lm_src = heads.landmarks_video(src)
        outs, extra = {"base": src}, {}
        # --- MuseTalk (mouth only, on the clip's own face)
        try:
            if fh_only:
                raise _Skip()
            boxes, ok = lips.track_boxes(src)
            alpha = lips.mouth_alpha(ok, lips.track_boxes.yaw)
            mats = mt.materials([f[..., ::-1].copy() for f in src], boxes)
            ch = mt.whisper_chunks(wav)
            r = mt.render([f[..., ::-1].copy() for f in src], mats, ch, batch=16, tiny=True, alpha=alpha)
            outs["musetalk"] = np.stack([x[..., ::-1] for x in r])
            extra["musetalk"] = {"handled": round(float((alpha > 0.5).mean()), 3)}
        except _Skip:
            pass
        except Exception as e:  # noqa: BLE001
            extra["musetalk"] = {"error": repr(e)[:300]}
        # --- Ditto (b): the clip itself is the source video: audio motion added to each frame's own face
        for mode, srcp in (() if fh_only else
                           (("ditto_b", str(BAKE / f"{name}_src.mp4")), ("ditto_a", str(BAKE / f"{name}_first.png")))):
            try:
                d = heads.Ditto(online=False)
                p, t = d.run(srcp, audio, f"/tmp/{name}_{mode}.mp4")
                o = read_mp4(p)[:n]
                if mode == "ditto_a":  # generated head (still image source) pasted onto the moving body
                    lm_o = heads.landmarks_video(o)
                    pasted, okk = [], []
                    for k in range(len(o)):
                        x, ok1 = heads.paste_generated(src[k], o[k], lm_src[k], lm_o[k])
                        pasted.append(x)
                        okk.append(ok1)
                    o = np.stack(pasted)
                    t["handled"] = round(float(np.mean(okk)), 3)
                outs[mode] = o
                extra[mode] = t
            except Exception as e:  # noqa: BLE001
                extra[mode] = {"error": repr(e)[:400]}
                _log(f"{mode} {name} failed {e!r}"[:600])
        # --- FlashHead (a): 512 head video from the first-frame crop, pasted onto the moving body
        info = json.loads((BAKE / "info.json").read_text())[name]
        x0, y0, x1, y1 = info["crop_box"]
        for t in fh_types:
            p = BAKE / f"{name}_fh_{t}.mp4"
            if not p.exists():
                continue
            g = read_mp4(p)[:n]
            H, W = src.shape[1:3]
            gen_full = []
            for k in range(len(g)):  # place the crop back at its box in a copy of the first frame
                canvas = src[0].copy()
                gx = cv2.resize(g[k], (int(round(x1 - x0)), int(round(y1 - y0))))
                ax, ay = int(round(x0)), int(round(y0))
                hh, ww = gx.shape[:2]
                cx0, cy0, cx1, cy1 = max(0, ax), max(0, ay), min(W, ax + ww), min(H, ay + hh)
                canvas[cy0:cy1, cx0:cx1] = gx[cy0 - ay:cy1 - ay, cx0 - ax:cx1 - ax]
                gen_full.append(canvas)
            lm_g = heads.landmarks_video(gen_full)
            pasted, okk = [], []
            for k in range(len(g)):
                x, ok1 = heads.paste_generated(src[k], gen_full[k], lm_src[k], lm_g[k])
                pasted.append(x)
                okk.append(ok1)
            outs[f"flashhead_{t}"] = np.stack(pasted)
            extra[f"flashhead_{t}"] = {"handled": round(float(np.mean(okk)), 3)}
        # --- metrics
        res = {}
        boxes_src, _ = lips.track_boxes(src)
        for meth, o in outs.items():
            vp = Path(f"/tmp/{name}_{meth}.mp4")
            write_mp4(vp, o, 25, crf=16, audio=wav)
            cp = Path(f"/tmp/{name}_{meth}_close.mp4")
            write_mp4(cp, _closeup(o, boxes_src[:len(o)]), 25, crf=14, audio=wav)
            sc = _score({cp.name: cp})[cp.name]
            lmo = heads.landmarks_video(o[::10])
            sims = [float(ident.embed(o[::10][i], l) @ e0) for i, l in enumerate(lmo) if l is not None]
            changed = float(np.mean([np.abs(o[k].astype(np.int16) - src[k].astype(np.int16)).mean() > 0.4
                                     for k in range(0, len(o), 5)]))
            res[meth] = {"sync": sc.get("conf_at0_seg"), "offset": sc.get("offset"),
                         "id_cos_mean": round(float(np.mean(sims)), 3) if sims else None,
                         "id_cos_min": round(float(np.min(sims)), 3) if sims else None,
                         "frames_changed": round(changed, 3), **{k: v for k, v in extra.get(meth, {}).items()}}
            files[f"bake/{name}_{meth}_close.mp4"] = cp.read_bytes()
            if meth != "base":
                (BAKE / f"{name}_{meth}.mp4").write_bytes(vp.read_bytes())
            _log(f"{name} {meth} {res[meth]}")
        results[name] = res
        # strip: rows = methods, 6 close-ups each
        idx = np.linspace(10, n - 10, 6).round().astype(int)
        rows = []
        for meth, o in outs.items():
            cl = _closeup(o[idx], boxes_src[idx], size=200)
            row = Image.fromarray(np.concatenate(list(cl), 1))
            ImageDraw.Draw(row).text((4, 4), meth, fill=(255, 0, 0))
            rows.append(row)
        sh = Image.new("RGB", (rows[0].width, 200 * len(rows)), "white")
        for k, r in enumerate(rows):
            sh.paste(r, (0, 200 * k))
        files[f"bake/strip_{name}.jpg"] = _jpg(sh, 88)
    work.commit()
    return m.done({"results": results, "files": files})


# ---- realism test (owner's go, 3 Dec): the head stays the clip's own; only the mouth comes from FlashHead
REAL = Path("/work/realism")


@app.function(image=lp_image, gpu="L4", volumes={"/work": work, "/sync": syncvol}, cpu=8, memory=32768,
              timeout=3000, retries=0)
def realism_run(names: list, starts: dict, lp_variants: dict = None, skip_m1: bool = False) -> dict:
    """Per clip: base (Wan clip), current (FlashHead head pasted, mode a), m1 (lower-face paste: lips / jaw from
    FlashHead warped onto the clip's own face) and m2 (LivePortrait lip-only retarget of the clip's own face, driven by
    the FlashHead video). Metrics: Arabic sync, identity, head pose vs the clip's own head (deviation, jitter)."""
    import shutil
    import subprocess
    from concurrent.futures import ProcessPoolExecutor

    import cv2
    import librosa
    import numpy as np
    from huggingface_hub import snapshot_download
    from PIL import Image, ImageDraw

    sys.path.insert(0, "/root")
    from hyb import heads, lips, lp_damp
    from hyb import realism as rz

    m = Meter("realism", 8, 32, "L4")
    _log(f"lp_damp patch: {lp_damp.apply('/opt/LivePortrait')}")
    # m2 = lip-only with the clip's own head; m3* = the same with a calmer head (LP_DAMP / LP_SMOOTH_S, see lp_damp)
    lp_variants = {"m2_liveportrait": {}, **(lp_variants or {})}
    REAL.mkdir(parents=True, exist_ok=True)
    lpw = Path("/work/liveportrait")
    if not (lpw / "liveportrait/base_models/spade_generator.pth").exists():
        p = snapshot_download("KlingTeam/LivePortrait", local_dir=str(lpw),
                              allow_patterns=["liveportrait/*", "insightface/*"])
        _log(f"LivePortrait weights at {p}")
        work.commit()
    pw = Path("/opt/LivePortrait/pretrained_weights")
    if pw.exists() and not pw.is_symlink():
        shutil.rmtree(pw)
    if not pw.exists():
        pw.symlink_to(lpw)
    wav = str(BAKE / "audio.wav")
    audio = librosa.load(wav, sr=16000)[0]
    ident = heads.Identity()
    results, files = {}, {}
    for name in names:
        src = read_mp4(BAKE / f"{name}_src.mp4")
        n = min(len(src), int(len(audio) / 16000 * 25))
        src = src[:n]
        H, W = src.shape[1:3]
        g = read_mp4(BAKE / f"{name}_fh_lite.mp4")[:n]
        info = json.loads((BAKE / "info.json").read_text())[name]
        x0, y0, x1, y1 = info["crop_box"]
        gen_full = []
        for k in range(len(g)):  # the FlashHead crop placed back at its box (same as the bake-off)
            canvas = src[0].copy()
            gx = cv2.resize(g[k], (int(round(x1 - x0)), int(round(y1 - y0))))
            ax, ay = int(round(x0)), int(round(y0))
            hh, ww = gx.shape[:2]
            cx0, cy0, cx1, cy1 = max(0, ax), max(0, ay), min(W, ax + ww), min(H, ay + hh)
            canvas[cy0:cy1, cx0:cx1] = gx[cy0 - ay:cy1 - ay, cx0 - ax:cx1 - ax]
            gen_full.append(canvas)
        t = time.time()
        lm_src = heads.landmarks_video(src)
        lm_g = heads.landmarks_video(gen_full)
        ls_s, lg_s = rz.smooth_tracks(lm_src), rz.smooth_tracks(lm_g)
        _log(f"{name}: landmarks {time.time() - t:.0f}s")
        outs, extra = {"base": src}, {}
        cur = BAKE / f"{name}_flashhead_lite.mp4"
        if cur.exists():
            outs["current_a"] = read_mp4(cur)[:n]
        # m1: lower-face paste
        t = time.time()
        if not skip_m1:
            with ProcessPoolExecutor(8) as ex:
                r1 = list(ex.map(rz.mouth_paste_args, [(src[k], gen_full[k], ls_s[k], lg_s[k]) for k in range(n)],
                                 chunksize=4))
            outs["m1_mouthpaste"] = np.stack([x for x, _ in r1])
            extra["m1_mouthpaste"] = {"handled": round(float(np.mean([ok for _, ok in r1])), 3),
                                      "s": round(time.time() - t, 1)}
            _log(f"{name}: m1 {extra['m1_mouthpaste']}")
        # m2 / m3*: LivePortrait, lip region only, absolute lip expression from the FlashHead video
        sp, dp = Path(f"/tmp/{name}_srcn.mp4"), BAKE / f"{name}_fh_lite.mp4"
        write_mp4(sp, src, 25, crf=12)
        for meth, venv in lp_variants.items():
            t = time.time()
            od = REAL / f"lp_{name}_{meth}"
            shutil.rmtree(od, ignore_errors=True)
            cmd = ["python", "inference.py", "-s", str(sp), "-d", str(dp), "-o", str(od), "--animation_region", "lip",
                   "--no_flag_relative_motion", "--flag_crop_driving_video", "--source_max_dim", str(max(H, W))]
            env = {k: v for k, v in os.environ.items() if k not in ("LP_DAMP", "LP_SMOOTH_S")}
            env.update({k: str(v) for k, v in venv.items()})
            pr = subprocess.run(cmd, cwd="/opt/LivePortrait", capture_output=True, text=True, env=env)
            outp = [p for p in od.glob("*.mp4") if "concat" not in p.name] if od.exists() else []
            if pr.returncode == 0 and outp:
                o2 = read_mp4(outp[0])[:n]
                if o2.shape[1:3] != (H, W):
                    o2 = np.stack([cv2.resize(f, (W, H), interpolation=cv2.INTER_CUBIC) for f in o2])
                if len(o2) < n:
                    o2 = np.concatenate([o2, src[len(o2):n]])
                outs[meth] = o2
                extra[meth] = {"s": round(time.time() - t, 1), **venv}
            else:
                extra[meth] = {"error": (pr.stderr or pr.stdout)[-1500:]}
            _log(f"{name}: {meth} {str(extra[meth])[:1500]}")
        # metrics
        start = np.asarray(Image.open(starts[name]).convert("RGB").resize((W, H)))
        e0 = ident.embed(start, heads.landmarks_video([start])[0])
        boxes_src, _ = lips.track_boxes(src)
        p_src = rz.poses(lm_src, W, H)
        res, tracks = {}, {}
        for meth, o in outs.items():
            lm_o = lm_src if meth == "base" else heads.landmarks_video(o)
            p_o = rz.poses(lm_o, W, H)
            tracks[meth] = p_o
            cp = Path(f"/tmp/{name}_{meth}_close.mp4")
            write_mp4(cp, _closeup(o, boxes_src[:len(o)]), 25, crf=14, audio=wav)
            sc = _score({cp.name: cp})[cp.name] if meth != "base" else {}
            sims = [float(ident.embed(o[i], lm_o[i]) @ e0) for i in range(0, len(o), 10) if lm_o[i] is not None]
            res[meth] = {"sync": sc.get("conf_at0_seg"), "offset": sc.get("offset"),
                         "id_cos_mean": round(float(np.mean(sims)), 3) if sims else None,
                         "pose": rz.pose_report(p_o, None if meth == "base" else p_src),
                         **extra.get(meth, {})}
            files[f"realism/{name}_{meth}_close.mp4"] = cp.read_bytes()
            fp = Path(f"/tmp/{name}_{meth}_full.mp4")
            small = np.stack([cv2.resize(f, (960, int(round(960 * H / W / 2)) * 2), interpolation=cv2.INTER_AREA)
                              for f in o])
            write_mp4(fp, small, 25, crf=18, audio=wav)
            files[f"realism/{name}_{meth}_full.mp4"] = fp.read_bytes()
            _log(f"{name} {meth} {json.dumps(res[meth])}")
        results[name] = res
        # strip (rows = methods, 6 face close-ups) and the head-turn (yaw / roll) plot
        idx = np.linspace(10, n - 10, 6).round().astype(int)
        rows = []
        for meth, o in outs.items():
            cl = _closeup(o[idx], boxes_src[idx], size=200)
            row = Image.fromarray(np.concatenate(list(cl), 1))
            ImageDraw.Draw(row).text((4, 4), meth, fill=(255, 0, 0))
            rows.append(row)
        sh = Image.new("RGB", (rows[0].width, 200 * len(rows)), "white")
        for k, r in enumerate(rows):
            sh.paste(r, (0, 200 * k))
        files[f"realism/strip_{name}.jpg"] = _jpg(sh, 88)
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
        fig, ax = plt.subplots(2, 1, figsize=(9, 5), sharex=True)
        for meth, p_o in tracks.items():
            tt = np.arange(len(p_o)) / 25
            ax[0].plot(tt, p_o[:, 0], label=meth, lw=1.5 if meth != "base" else 2.5)
            ax[1].plot(tt, p_o[:, 2], label=meth, lw=1.5 if meth != "base" else 2.5)
        ax[0].set_ylabel("yaw (left/right) deg")
        ax[1].set_ylabel("roll (tilt) deg")
        ax[1].set_xlabel("seconds")
        ax[0].legend(fontsize=8)
        ax[0].set_title(f"{name}: head turn per method (base = the clip's own head)")
        fig.tight_layout()
        b = io.BytesIO()
        fig.savefig(b, format="png", dpi=110)
        plt.close(fig)
        files[f"realism/pose_{name}.png"] = b.getvalue()
    work.commit()
    return m.done({"results": results, "files": files})


# ---- B: whole-person generator (one model makes head + body + mouth together), offline quality test, 3 Dec
WHOLE = Path("/work/whole")
S2V_DIR = "/hw/wan/Wan2.2-S2V-14B"  # avatar-head-work volume (read only)
LA_PROMPT = ("A male teacher in a navy blazer and a white t-shirt stands in a bright classroom in front of a "
             "whiteboard and explains something calmly to the camera. Natural, subtle head movement, relaxed "
             "shoulders, small natural hand gestures, realistic skin, steady camera, photorealistic.")


@app.function(image=la_image, volumes={"/work": work}, cpu=4, memory=16384, timeout=1800)
def la_fetch() -> dict:
    from huggingface_hub import hf_hub_download

    m = Meter("la_fetch", 4, 16)
    p = Path(hf_hub_download("Quark-Vision/Live-Avatar", "liveavatar.safetensors", local_dir="/work/liveavatar"))
    work.commit()
    return m.done({"lora": str(p), "mb": round(p.stat().st_size / 1e6, 1)})


@app.function(image=la_image, gpu="H100", volumes={"/work": work, "/hw": hwvol}, cpu=8, memory=131072,
              timeout=3600, retries=0)
def la_run(tag: str, image: str, t0: float, secs: float, size: str = "720*400", fp8: bool = False) -> dict:
    """Live Avatar offline on one H100 (single-GPU script settings, compile off). Retries once with --fp8 on OOM."""
    import subprocess

    import librosa
    import soundfile as sf

    m = Meter(f"la_{tag}", 8, 128, "H100")
    WHOLE.mkdir(parents=True, exist_ok=True)
    a, _ = librosa.load("/root/inputs/demo_m2_v2.wav", sr=16000, offset=t0, duration=secs)
    wav = f"/tmp/{tag}.wav"
    sf.write(wav, a, 16000)
    out = WHOLE / f"la_{tag}.mp4"
    if out.exists() and out.stat().st_size > 10000:  # an earlier run already generated it: reuse, no H100 time
        return m.done({"tag": tag, "reused": True, "secs": secs, "video": str(out),
                       "files": {f"whole/la_{tag}.mp4": out.read_bytes()}})
    env = dict(os.environ, ENABLE_COMPILE="false", CUDA_VISIBLE_DEVICES="0", NCCL_DEBUG="WARN")
    tries, tail = [fp8] if fp8 else [False, True], []
    for use_fp8 in tries:
        cmd = ["torchrun", "--nproc_per_node=1", "--master_port=29101", "minimal_inference/s2v_streaming_interact.py",
               "--ulysses_size", "1", "--task", "s2v-14B", "--size", size, "--base_seed", "420",
               "--training_config", "liveavatar/configs/s2v_causal_sft.yaml", "--offload_model", "True",
               "--convert_model_dtype", "--prompt", LA_PROMPT, "--image", image, "--audio", wav,
               "--infer_frames", "48", "--load_lora", "--lora_path_dmd", "/work/liveavatar/liveavatar.safetensors",
               "--sample_steps", "4", "--sample_guide_scale", "0", "--num_clip", "10000", "--num_gpus_dit", "1",
               "--sample_solver", "euler", "--single_gpu", "--ckpt_dir", S2V_DIR, "--save_file", str(out)]
        if use_fp8:
            cmd.append("--fp8")
        t = time.time()
        _log(f"la {tag}: start (fp8={use_fp8})")
        pr = subprocess.Popen(cmd, cwd="/opt/LiveAvatar", env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                              text=True)
        tail = []
        for line in pr.stdout:
            if any(k in line for k in ("parameters are loaded", "Error", "error", "Saving", "clip", "OOM",
                                       "out of memory", "Traceback")) or len(tail) < 40:
                print(line.rstrip()[:400], flush=True)
            tail = (tail + [line.rstrip()[:400]])[-60:]
        rc = pr.wait()
        gen_s = round(time.time() - t, 1)
        if rc == 0 and out.exists():
            work.commit()
            return m.done({"tag": tag, "fp8": use_fp8, "gen_s": gen_s, "secs": secs, "video": str(out),
                           "files": {f"whole/la_{tag}.mp4": out.read_bytes()}})
        _log(f"la {tag}: failed rc={rc} (fp8={use_fp8})")
        if not any("out of memory" in x.lower() for x in tail):
            break
    return m.done({"tag": tag, "error": "\n".join(tail[-40:])})


# ---- LongCat-Video-Avatar 1.6 (owner, 3 Dec evening: "search for a very strong video model"; ranked 2nd in Meituan's
# human-vote arena behind closed OmniHuman 2.0). Offline quality test, same start frames / audio / metrics as B.
LC = Path("/work/longcat")
LC_PROMPT = ("A realistic young Arab male teacher with short dark hair, wearing a navy blazer over a plain white "
             "t-shirt, is speaking to the camera in Arabic in a bright, quiet classroom with a whiteboard behind him. "
             "He talks calmly and clearly, with small, slow, natural head movements and relaxed shoulders; his arms "
             "rest naturally and he makes only occasional small hand gestures. Steady camera, soft natural daylight, "
             "realistic skin texture, photorealistic, consistent face.")


@app.function(image=lc_image, volumes={"/work": work}, cpu=8, memory=32768, timeout=3600)
def lc_fetch() -> dict:
    """Weights: Avatar-1.6 (base DiT + LoRAs + whisper + vocal separator) and LongCat-Video's tokenizer / umT5 /
    VAE / scheduler (the script reads them from checkpoint_dir/../LongCat-Video). FA2 is switched on in the config."""
    from huggingface_hub import snapshot_download

    m = Meter("lc_fetch", 8, 32)
    a = snapshot_download("meituan-longcat/LongCat-Video-Avatar-1.6", local_dir=str(LC / "LongCat-Video-Avatar-1.6"),
                          ignore_patterns=["base_model_int8/*", "*.md", "assets/*"])
    b = snapshot_download("meituan-longcat/LongCat-Video", local_dir=str(LC / "LongCat-Video"),
                          allow_patterns=["tokenizer/*", "text_encoder/*", "vae/*", "scheduler/*", "*.json"])
    tree = {}
    for root in (Path(a), Path(b)):
        for d in sorted(x for x in root.iterdir() if not x.name.startswith(".")):
            sz = sum(f.stat().st_size for f in d.rglob("*") if f.is_file()) if d.is_dir() else d.stat().st_size
            tree[f"{root.name}/{d.name}"] = round(sz / 1e9, 2)
    fa = []
    for cfg in (LC / "LongCat-Video-Avatar-1.6").rglob("config.json"):
        try:
            c = json.loads(cfg.read_text())
        except Exception:  # noqa: BLE001
            continue
        if "enable_flashattn3" in c or "enable_flashattn2" in c:
            c["enable_flashattn3"], c["enable_flashattn2"] = False, True
            cfg.write_text(json.dumps(c, indent=2))
            fa.append(str(cfg.relative_to(LC)))
    work.commit()
    return m.done({"tree_gb": tree, "fa2_on": fa})


@app.function(image=lc_image, gpu="H100", volumes={"/work": work}, cpu=8, memory=131072, timeout=5400, retries=0)
def lc_run(tag: str, image: str, t0: float, secs: float, resolution: str = "480p", extra: list = None,
           prompt: str = None, seg_prompts: list = None, text_cfg: float = None) -> dict:
    """LongCat-Video-Avatar 1.6, audio + image to video, single H100, the README's 1.6 settings (8-step distill,
    OPSD LoRA). 93 frames per segment, 80 new frames per continuation (25 fps), so segments cover secs."""
    import math
    import shutil
    import subprocess

    import librosa
    import soundfile as sf

    gpu_name = subprocess.run(["nvidia-smi", "--query-gpu=name", "--format=csv,noheader"], capture_output=True,
                              text=True).stdout.strip()
    m = Meter(f"lc_{tag}", 8, 128, "H200" if "H200" in gpu_name else "H100")
    out_dir = LC / "out" / tag
    final = WHOLE / f"lc_{tag}.mp4"
    WHOLE.mkdir(parents=True, exist_ok=True)
    if final.exists() and final.stat().st_size > 10000:
        return m.done({"tag": tag, "reused": True, "video": str(final),
                       "files": {f"whole/lc_{tag}.mp4": final.read_bytes()}})
    nseg = 1 + max(0, math.ceil((secs * 25 - 93) / 80))
    dur = (93 + (nseg - 1) * 80) / 25 + 0.5
    a, _ = librosa.load("/root/inputs/demo_m2_v2.wav", sr=16000, offset=t0, duration=dur)
    wav = f"/tmp/lc_{tag}.wav"
    sf.write(wav, a, 16000)
    js = f"/tmp/lc_{tag}.json"
    spec = {"prompt": prompt or LC_PROMPT, "cond_image": image, "cond_audio": {"person1": wav}}
    script = "run_demo_avatar_single_audio_to_video.py"
    if seg_prompts:  # expression timeline: one prompt per segment (segment 1 = 3.72 s, then 3.2 s each)
        spec["prompt"] = seg_prompts[0]
        spec["prompts"] = {str(i): p for i, p in enumerate(seg_prompts) if i > 0}
        src = Path("/opt/LongCat-Video") / script
        txt = src.read_text()
        old = "            video_latent=latent,\n            prompt=prompt,\n"
        assert txt.count(old) == 1, "lc expr patch: anchor not found once"
        script = "run_demo_avatar_expr.py"
        (src.parent / script).write_text(txt.replace(old, "            video_latent=latent,\n            prompt=input_data"
                                                          ".get('prompts', {}).get(str(segment_idx), prompt),\n"))
    if text_cfg:  # distill mode forces text guidance to 1.0 (prompt has little pull); allow a text-only push.
        # With audio guidance 1.0 the update is cond + (text_cfg - 1) * (cond - uncond_text): ~3 DiT passes per step.
        src = Path("/opt/LongCat-Video") / script
        txt = src.read_text()
        old = "        num_inference_steps = 8\n        text_guidance_scale = 1.0\n"
        assert txt.count(old) == 1, "lc text_cfg patch: anchor not found once"
        script = script.replace(".py", "_tcfg.py")
        (src.parent / script).write_text(txt.replace(old, f"        num_inference_steps = 8\n        text_guidance_scale = {float(text_cfg)}\n"))
    Path(js).write_text(json.dumps(spec))
    shutil.rmtree(out_dir, ignore_errors=True)
    cmd = ["torchrun", "--nproc_per_node=1", "--master_port=29111", script,
           "--context_parallel_size=1", f"--checkpoint_dir={LC}/LongCat-Video-Avatar-1.6", "--stage_1=ai2v",
           f"--input_json={js}", f"--output_dir={out_dir}", f"--resolution={resolution}", f"--num_segments={nseg}",
           "--ref_img_index=10", "--mask_frame_range=0", "--use_distill", "--lora_path", "loraB/lora.safetensors",
           "--model_type", "avatar-v1.6", "--mix_steps=4", "--mix_alpha=1.0", *(extra or [])]
    _log(f"lc {tag}: {nseg} segments, {dur:.1f}s audio, {resolution}")
    t = time.time()
    pr = subprocess.Popen(cmd, cwd="/opt/LongCat-Video", stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    tail = []
    for line in pr.stdout:
        if any(k in line for k in ("segment", "Error", "error", "Traceback", "out of memory", "Saving", "save")) \
                or len(tail) < 30:
            print(line.rstrip()[:400], flush=True)
        tail = (tail + [line.rstrip()[:400]])[-60:]
    rc = pr.wait()
    gen_s = round(time.time() - t, 1)
    vids = sorted(out_dir.rglob("*.mp4"), key=lambda p: p.stat().st_mtime) if out_dir.exists() else []
    if rc == 0 and vids:
        shutil.copy(vids[-1], final)
        work.commit()
        return m.done({"tag": tag, "gen_s": gen_s, "secs": secs, "segments": nseg, "resolution": resolution,
                       "video": str(final), "src_name": vids[-1].name,
                       "files": {f"whole/lc_{tag}.mp4": final.read_bytes()}})
    return m.done({"tag": tag, "rc": rc, "gen_s": gen_s, "error": "\n".join(tail[-40:])})


# ---- Kandinsky S2V 1.0 Pro distilled (owner, 3 Dec night: "try Kandinsky"). 21B, pi-Flow 16 steps, 5 s chunks,
# SD buckets (512x768 portrait). Offline quality test against LongCat on the same real photo / audio.
KS = Path("/work/kandinsky")
KS_PY = "/opt/ks/.venv/bin/python"


@app.function(image=ks_image, volumes={"/work": work}, cpu=8, memory=32768, timeout=3600)
def ks_fetch(config: str = "s2v_pro_distill") -> dict:
    """Pre-downloads every weight the config names into the HF cache on the volume (CPU, cheap), with the repo's own
    resolver, so the GPU never waits on a download."""
    import subprocess

    m = Meter("ks_fetch", 8, 32)
    code = ("import sys; from kandinsky_s2v.pipeline.config import load_config; "
            "from kandinsky_s2v.pipeline.weights import resolve; c = load_config(sys.argv[1]); "
            "[print(k, resolve(v)) for k, v in c.paths.model_dump().items()]")
    cfg = f"/opt/ks/src/kandinsky_s2v/configs/{config}.yaml"
    r = subprocess.run([KS_PY, "-c", code, cfg], capture_output=True, text=True, cwd="/opt/ks")
    out = (r.stdout + r.stderr)[-3000:]
    work.commit()
    sizes = {}
    hub = Path("/work/hf/hub")
    if hub.exists():
        for d in hub.iterdir():
            if any(k in d.name.lower() for k in ("kandinsky", "hunyuan", "qwen2.5-omni", "clip-vit-large")):
                sizes[d.name] = round(sum(f.stat().st_size for f in d.rglob("*") if f.is_file()) / 1e9, 2)
    return m.done({"rc": r.returncode, "log": out, "gb": sizes})


@app.function(image=ks_image, gpu="H100", volumes={"/work": work}, cpu=8, memory=131072, timeout=3600, retries=0)
def ks_run(tag: str, image: str, t0: float, secs: float, config: str = "s2v_pro_distill", prompt: str = None,
           chunks: int = None, offload: str = None) -> dict:
    import shutil
    import subprocess

    gpu_name = subprocess.run(["nvidia-smi", "--query-gpu=name", "--format=csv,noheader"], capture_output=True,
                              text=True).stdout.strip()
    m = Meter(f"ks_{tag}", 8, 128, "H200" if "H200" in gpu_name else "B200" if "B200" in gpu_name else "H100")
    final = WHOLE / f"ks_{tag}.mp4"
    WHOLE.mkdir(parents=True, exist_ok=True)
    if final.exists() and final.stat().st_size > 10000:
        return m.done({"tag": tag, "reused": True, "video": str(final),
                       "files": {f"whole/ks_{tag}.mp4": final.read_bytes()}})
    smi = subprocess.run(["nvidia-smi", "--query-gpu=driver_version,name", "--format=csv,noheader"],
                         capture_output=True, text=True).stdout.strip()
    chk = subprocess.run([KS_PY, "-c", "import torch; print(torch.__version__, torch.version.cuda, "
                          "torch.cuda.is_available())"], capture_output=True, text=True)
    _log(f"ks {tag}: driver {smi} | torch {chk.stdout.strip()} {chk.stderr[-300:]}")
    if "True" not in chk.stdout:  # wrong driver for cu130: stop now, before loading 65 GB
        return m.done({"tag": tag, "error": "cuda not available", "driver": smi, "torch": chk.stdout + chk.stderr[-800:]})
    wav = f"/tmp/ks_{tag}.wav"
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-ss", str(t0), "-t", str(secs), "-i",
                    "/root/inputs/demo_m2_v2.wav", "-ac", "1", wav], check=True)
    out = KS / f"{tag}.mp4"
    KS.mkdir(parents=True, exist_ok=True)
    cfg = f"/opt/ks/src/kandinsky_s2v/configs/{config}.yaml"
    if offload:  # e.g. "none" on an H200 (141 GB): every component stays on the GPU, no per-module CPU round trips
        txt = Path(cfg).read_text()
        assert txt.count("strategy: module") <= 1
        cfg = f"/tmp/{config}_{offload}.yaml"
        Path(cfg).write_text(txt.replace("strategy: module", f"strategy: {offload}"))
    cmd = [KS_PY, "-m", "kandinsky_s2v.cli", "generate", "--config", cfg, "--audio", wav, "--image", image, "--out", str(out),
           "--no-progress"]
    if prompt:
        cmd += ["--prompt", prompt]
    if chunks:
        cmd += ["--chunks", str(chunks)]
    t = time.time()
    pr = subprocess.Popen(cmd, cwd="/opt/ks", stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    tail = []
    for line in pr.stdout:
        print(line.rstrip()[:400], flush=True)
        tail = (tail + [line.rstrip()[:400]])[-60:]
    rc = pr.wait()
    gen_s = round(time.time() - t, 1)
    if rc == 0 and out.exists():
        shutil.copy(out, final)
        work.commit()
        return m.done({"tag": tag, "gen_s": gen_s, "secs": secs, "config": config, "driver": smi,
                       "video": str(final), "files": {f"whole/ks_{tag}.mp4": final.read_bytes()}})
    return m.done({"tag": tag, "rc": rc, "gen_s": gen_s, "driver": smi, "error": "\n".join(tail[-40:])})


# ---- AURA (owner, 3 Dec night: "we need this quality LIVE ... let's start experiments on AURA"). Streaming test on the
# REAL photo: per-chunk timing (is it live on one GPU?) + the same sync / identity / pose numbers as LongCat.
AU_PY = "/opt/aura/.venv/bin/python"


def _expr_prompts(au, r):
    """One prompt per chunk from an expression timeline (first segment 3.72 s, then 3.2 s each)."""
    if not r.get("expr"):
        return None
    ex, fpc, fps, cp = au["expressions"][r["expr"]], 16, (25 if "5b" in r["model"] else 16), []
    for c in range(120):
        t = 0.0 if c == 0 else (fpc - 3 + (c - 1) * fpc) / fps + 0.5 * fpc / fps
        i = 0 if t < 3.72 else min(len(ex) - 1, 1 + int((t - 3.72) / 3.2))
        cp.append(f"{au.get('expr_base', '')} {ex[i]}".strip())
    return cp


def _lora_sched(au, r):
    """Per-chunk LoRA weights from a segment timeline (first segment 3.72 s, then 3.2 s each), 2-chunk smoothing."""
    mx = r.get("lora_mix")
    if not mx:
        return None
    names = list(au["loras"])
    segs = au["lora_timelines"][mx]  # one {name: weight} per segment
    fps, fpc, per = (25 if "5b" in r["model"] else 16), 16, []
    for c in range(120):
        t = 0.0 if c == 0 else (fpc - 3 + (c - 1) * fpc) / fps + 0.5 * fpc / fps
        i = 0 if t < 3.72 else min(len(segs) - 1, 1 + int((t - 3.72) / 3.2))
        per.append([float(segs[i].get(n, 0.0)) for n in names])
    sm = [per[0]] + [[(a + b) / 2 for a, b in zip(per[c - 1], per[c])] for c in range(1, len(per))]
    return {"loras": [au["loras"][n] for n in names], "weights": sm}
AU_RUNNER = r"""
import json, sys, time, torch
sys.path.insert(0, "/opt/aura")
from aura.pipeline import DEFAULT_PROMPT, Aura
from generate import save_video
model, image, audio, out, prompt, comp = sys.argv[1:7]
t = time.time(); aura = Aura(model, compile=comp == "1"); load_s = time.time() - t
opts = json.loads(sys.argv[12]) if len(sys.argv) > 12 and sys.argv[12] else {}
if opts:  # speed tests: another landscape size and / or fewer denoising steps
    import dataclasses
    kw = {}
    if opts.get("bucket"):
        h_, w_ = opts["bucket"]
        kw["buckets"] = {round(h_ / w_, 2): (h_, w_), 1.0: (576, 576)}
    if opts.get("steps"):
        kw["denoising_steps"] = tuple(opts["steps"])
    aura.cfg = dataclasses.replace(aura.cfg, **kw)
    print("opts", kw, flush=True)
if opts.get("ctx_amp"):  # push a prompt's embedding away from the average of the expression prompts (free at run time)
    import torch.nn.functional as F_
    _enc, _k = aura.text_encoder, float(opts["ctx_amp"])
    _b = [_enc([q], aura.device)[0] for q in opts["ctx_base"]]
    _L = max(x.shape[0] for x in _b)
    _pad = lambda x, n: F_.pad(x, (0, 0, 0, n - x.shape[0]))
    _mean = torch.stack([_pad(x, _L) for x in _b]).float().mean(0)
    _base_set = set(opts["ctx_base"])
    def _amp(qs, dev):
        out_ = []
        for q in qs:
            e = _enc([q], dev)[0]
            if q in _base_set:
                n = max(_L, e.shape[0]); m_ = _pad(_mean, n); e = (m_ + _k * (_pad(e, n).float() - m_)).to(e.dtype)
            out_.append(e)
        return out_
    aura.text_encoder = _amp
if opts.get("taehv"):  # tiny streaming decoder for Wan 2.1 latents instead of the full VAE decoder (speed test)
    import os, urllib.request
    os.makedirs("/work/taehv", exist_ok=True)  # code is vendored in inputs/taehv; only the weights are fetched (pinned commit)
    if not os.path.exists("/work/taehv/taew2_1.pth"):
        urllib.request.urlretrieve("https://github.com/madebyollin/taehv/raw/9055eee0391548d1787938d040a161cbe396bf98/taew2_1.pth", "/work/taehv/taew2_1.pth")
    sys.path.insert(0, "/root/inputs/taehv")
    from taehv import TAEHV, StreamingTAEHV
    _tae = TAEHV("/work/taehv/taew2_1.pth").to(aura.device).half().eval()
    _st = StreamingTAEHV(_tae)
    def _tdec(latents, first):  # [C, F, h, w] model-space latents -> [3, frames, H, W] in [-1, 1]
        if first:
            _st.reset()
        with torch.autocast("cuda", dtype=torch.float16):
            fr, f = [], _st.decode(latents.permute(1, 0, 2, 3)[None].half())
            while f is not None:
                fr.append(f if f.ndim == 5 else f[:, None]); f = _st.decode()
        return (torch.cat(fr, 1)[0].permute(1, 0, 2, 3).float() * 2 - 1).clamp_(-1, 1)
    aura.decode = _tdec
plist = json.load(open(sys.argv[7])) if len(sys.argv) > 7 and sys.argv[7] else None
tcfg = float(sys.argv[8]) if len(sys.argv) > 8 and sys.argv[8] else 1.0
lora, lscale = (sys.argv[9] if len(sys.argv) > 9 else ""), float(sys.argv[10]) if len(sys.argv) > 10 and sys.argv[10] else 1.0
if lora:  # a LoRA trained on the teacher, added to the student's own weights (same layout)
    from safetensors.torch import load_file
    sd = load_file(lora)
    names = sorted({k[:-2] for k in sd if k.endswith(".A")})
    params = {n.replace("._orig_mod", ""): p for n, p in aura.model.named_parameters()}
    for n in names:
        a, b = sd[n + ".A"].to(aura.device).float(), sd[n + ".B"].to(aura.device).float()
        w = params[n + ".weight"]
        w.data.add_((lscale * float(sd[n + ".scale"]) * (b @ a)).to(w.dtype))
    print("lora added", len(names), lscale, flush=True)
sched = json.load(open(sys.argv[11])) if len(sys.argv) > 11 and sys.argv[11] else None
mix_ms = []
if sched:  # several LoRAs whose weights change per 1 s chunk (expression control without text)
    from safetensors.torch import load_file
    L = [{k: v.to(aura.device).float() for k, v in load_file(p).items()} for p in sched["loras"]]
    lnames = sorted({k[:-2] for k in L[0] if k.endswith(".A")})
    lparams = {n.replace("._orig_mod", ""): p for n, p in aura.model.named_parameters()}
    cur = [0.0] * len(L)
    def set_mix(target):
        global cur
        if all(abs(a - b) < 1e-6 for a, b in zip(cur, target)):
            return
        t1 = time.time()
        with torch.no_grad():
            for n in lnames:
                w = lparams[n + ".weight"]
                for sd_, c0, c1 in zip(L, cur, target):
                    if abs(c1 - c0) > 1e-6:
                        w.data.addmm_(sd_[n + ".B"], sd_[n + ".A"], alpha=(c1 - c0) * float(sd_[n + ".scale"]))
        torch.cuda.synchronize(); mix_ms.append(round((time.time() - t1) * 1000)); cur = list(target)
    class Mix:
        def __init__(self, m): self.m, self.i = m, -1
        def __getattr__(self, k): return getattr(self.m, k)
        def encode_audio(self, a):
            self.i += 1
            set_mix(sched["weights"][min(self.i, len(sched["weights"]) - 1)])
            return self.m.encode_audio(a)
        def __call__(self, *a, **k): return self.m(*a, **k)
    aura.model = Mix(aura.model)
if plist:  # one prompt per 1 s chunk: swap the text context as the stream goes (the live expression timeline)
    uniq = sorted(set(plist))
    ctx = {p: aura.text_encoder([p], aura.device)[0] for p in uniq}
    class Swap:
        def __init__(self, m): self.m, self.i = m, -1
        def __getattr__(self, k): return getattr(self.m, k)
        def encode_audio(self, a):
            self.i += 1
            return self.m.encode_audio(a)
        def __call__(self, x, t, context, *a, **k):
            c = ctx[plist[min(self.i, len(plist) - 1)]].to(context.dtype)
            if tcfg == 1.0:
                return self.m(x, t, c, *a, **k)
            # text guidance: the neutral default prompt first, the expression prompt last (its keys stay in the cache)
            vu = self.m(x, t, context, *a, **k)
            vc = self.m(x, t, c, *a, **k)
            return vu + tcfg * (vc - vu)
    aura.model = Swap(aura.model)
prof = None
if opts.get("profile"):  # where the time and the memory go: DiT steps, VAE decode, audio, text encoder
    def _gb(m):
        return round(sum(p.numel() * p.element_size() for p in m.parameters()) / 2**30, 2)
    import torch.nn as nn
    prof = {"dit_ms": [], "vae_ms": [], "aud_ms": [], "gb": {"dit": _gb(aura.model), "vae": _gb(aura.vae.model),
            "t5": _gb(aura.text_encoder.model)}, "alloc_after_load_gb": round(torch.cuda.memory_allocated() / 2**30, 2)}
    for k, v in vars(aura.audio_features).items():
        if isinstance(v, nn.Module):
            prof["gb"]["audio_" + k] = _gb(v)
    def _timed(fn, key):
        def w(*a, **kw):
            torch.cuda.synchronize(); t_ = time.perf_counter(); r = fn(*a, **kw); torch.cuda.synchronize()
            prof[key].append((time.perf_counter() - t_) * 1000); return r
        return w
    aura.model.forward = _timed(aura.model.forward, "dit_ms")
    aura.model.encode_audio = _timed(aura.model.encode_audio, "aud_ms")
    aura.decode = _timed(aura.decode, "vae_ms")
    _af = aura.audio_features
    def _af_t(a):
        torch.cuda.synchronize(); t_ = time.perf_counter(); r = _af(a); torch.cuda.synchronize()
        prof["audio_features_whole_ms"] = round((time.perf_counter() - t_) * 1000); return r
    aura.audio_features = _af_t
if opts.get("t5_cpu"):  # prompts encoded once, then the text encoder leaves the card
    _p = prompt or DEFAULT_PROMPT
    t_ = time.perf_counter(); _ctx = {q: aura.text_encoder([q], aura.device)[0] for q in set([_p] + (plist or []))}
    if prof is not None:
        prof["t5_encode_ms"] = round((time.perf_counter() - t_) * 1000)
    aura.text_encoder.model.to("cpu"); _te = aura.text_encoder
    aura.text_encoder = lambda qs, dev: [_ctx[q] for q in qs]
    import gc; gc.collect(); torch.cuda.empty_cache(); torch.cuda.reset_peak_memory_stats()
    if prof is not None:
        prof["alloc_without_t5_gb"] = round(torch.cuda.memory_allocated() / 2**30, 2)
ms, chunks, frames = [], [], []
t = time.time()
for c in aura.generate(image, audio, prompt or DEFAULT_PROMPT):
    torch.cuda.synchronize(); ms.append((time.time() - t) * 1000); frames.append(c.shape[1]); chunks.append(c.cpu())
    t = time.time()
save_video(out, chunks, aura.fps, audio)
print("AU_JSON " + json.dumps({"load_s": round(load_s, 1), "fps_play": aura.fps, "chunk_ms": [round(x) for x in ms],
      "chunk_frames": frames, "size": list(chunks[0].shape[2:]), "gpu_gb": round(torch.cuda.max_memory_allocated() / 1e9, 1),
      "mix_ms": mix_ms, "gpu_reserved_gb": round(torch.cuda.max_memory_reserved() / 2**30, 1),
      "profile": prof and {"gb": prof["gb"], "alloc_after_load_gb": prof["alloc_after_load_gb"],
                           "alloc_without_t5_gb": prof.get("alloc_without_t5_gb"), "t5_encode_ms": prof.get("t5_encode_ms"),
                           "audio_features_whole_ms": prof.get("audio_features_whole_ms"),
                           "steps": len(aura.cfg.denoising_steps), "dit_calls": len(prof["dit_ms"]),
                           "dit_ms_per_call_warm": round(sum(prof["dit_ms"][len(prof["dit_ms"]) // 2:]) / max(1, len(prof["dit_ms"]) - len(prof["dit_ms"]) // 2), 1),
                           "vae_ms_per_chunk_warm": round(sum(prof["vae_ms"][len(prof["vae_ms"]) // 2:]) / max(1, len(prof["vae_ms"]) - len(prof["vae_ms"]) // 2), 1),
                           "aud_ms_per_chunk_warm": round(sum(prof["aud_ms"][len(prof["aud_ms"]) // 2:]) / max(1, len(prof["aud_ms"]) - len(prof["aud_ms"]) // 2), 1)}}))
"""


AU_INSPECT = r"""
import json, sys
from huggingface_hub import HfApi, hf_hub_download
from safetensors import safe_open
api, out = HfApi(), {}
for repo in sys.argv[1:]:
    try:
        files = [(f.path, getattr(f, "size", None)) for f in api.list_repo_tree(repo, recursive=True) if hasattr(f, "size")]
    except Exception as e:
        out[repo] = {"error": repr(e)[:300]}; continue
    info = {"files": files, "ckpt": {}}
    try:
        info["readme"] = open(hf_hub_download(repo, "README.md")).read()[:6000]
    except Exception as e:
        info["readme"] = repr(e)[:200]
    for path, size in files:
        if path.endswith((".json", ".yaml", ".yml", ".txt", ".toml")) and (size or 0) < 200000:
            try:
                info.setdefault("text", {})[path] = open(hf_hub_download(repo, path)).read()[:4000]
            except Exception as e:
                pass
        if path.endswith(".safetensors") and (size or 0) < 12e9:
            with safe_open(hf_hub_download(repo, path), "pt") as f:
                keys = list(f.keys())
                sl = {k: list(f.get_slice(k).get_shape()) for k in keys}
            info["ckpt"][path] = {"n": len(keys), "params_m": round(sum(__import__("math").prod(v) for v in sl.values()) / 1e6, 1),
                                  "lora_keys": sum("lora" in k.lower() for k in keys), "sample": sorted(keys)[:12],
                                  "tops": sorted({k.split(".")[0] for k in keys}), "shapes": sl}
    out[repo] = info
print("AUI_JSON " + json.dumps(out))
"""


DS_SCRIPT = r"""
import fnmatch, json, os, sys
from huggingface_hub import HfApi, hf_hub_download
api, out = HfApi(), {}
for j in json.load(open(sys.argv[1])):
    r = {}
    if j.get("search"):  # look for dataset repos by name
        try:
            out["search:" + j["search"]] = [[d.id, d.downloads, str(getattr(d, "gated", None))]
                                            for d in api.list_datasets(search=j["search"], limit=int(j.get("limit", 40)))]
        except Exception as e:
            out["search:" + j["search"]] = repr(e)[:300]
        continue
    try:
        info = api.dataset_info(j["repo"], files_metadata=True)
        files = [(f.rfilename, f.size or 0) for f in info.siblings]
        r["n_files"], r["gb"] = len(files), round(sum(z for _, z in files) / 2**30, 2)
        r["gated"] = str(getattr(info, "gated", None))
        ext = {}
        for n, z in files:
            e = os.path.splitext(n)[1] or "-"
            ext[e] = [ext.get(e, [0, 0])[0] + 1, round(ext.get(e, [0, 0])[1] + z / 2**20, 1)]
        r["by_ext_n_mb"] = ext
        r["sample"] = [[n, round(z / 2**20, 2)] for n, z in files[:int(j.get("show", 25))]]
        try:
            rd = open(hf_hub_download(j["repo"], "README.md", repo_type="dataset")).read()
            r["readme"] = rd[:int(j.get("readme", 1500))]
        except Exception as e:
            r["readme"] = repr(e)[:200]
        got = []
        for n, z in files:
            if any(fnmatch.fnmatch(n, p) for p in j.get("get", [])) and len(got) < int(j.get("max", 400)):
                hf_hub_download(j["repo"], n, repo_type="dataset", local_dir=j["dest"])
                got.append(n)
        r["downloaded"] = len(got)
        if j.get("untar"):  # keep only the members that match (e.g. the front camera), then drop the archive
            import tarfile, collections
            r["tar"] = {}
            for n in got:
                if not n.endswith(".tar"):
                    continue
                src = os.path.join(j["dest"], n); dst = os.path.join(j["dest"], os.path.splitext(os.path.basename(n))[0])
                kept, tops, samp, tot = 0, collections.Counter(), [], 0
                with tarfile.open(src) as tf:
                    for m in tf:
                        if not m.isfile():
                            continue
                        tot += 1
                        tops["/".join(m.name.split("/")[:-1])[:80]] += 1
                        if any(fnmatch.fnmatch(m.name, p) for p in j["untar"]):
                            tf.extract(m, dst, filter="data"); kept += 1
                            if len(samp) < 6:
                                samp.append([m.name, round(m.size / 2**20, 2)])
                os.remove(src)
                r["tar"][n] = {"members": tot, "kept": kept, "sample": samp, "dirs": tops.most_common(int(j.get("dirs", 40)))}
        r["dest"] = j.get("dest")
    except Exception as e:
        r["error"] = repr(e)[:500]
    out[j["repo"]] = r
print("DS_JSON " + json.dumps(out))
"""


@app.function(image=au_image, volumes={"/work": work}, cpu=4, memory=8192, timeout=3600)
def ds_fetch(jobs: list) -> dict:
    """CPU only: list public dataset repos on the Hub (files, sizes, card) and download the files a job names
    (glob patterns in "get") to its "dest" on the volume."""
    import subprocess

    m = Meter("ds_fetch", 4, 8, None)
    probes = [j for j in jobs if j.get("probe")]
    jobs = [j for j in jobs if not j.get("probe")]
    if probes:  # facts about videos already on the volume: durations per folder, format, a small contact sheet
        import base64
        import statistics
        pr_out = {}
        for j in probes:
            files = sorted(str(x) for x in Path(j["probe"]).rglob("*.mp4"))
            dur, per = {}, {}
            for f in files:
                o = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f],
                                   capture_output=True, text=True).stdout.strip()
                dur[f] = float(o or 0)
                per.setdefault("/".join(f.split("/")[-3:-1]), []).append(dur[f])
            fmt = subprocess.run(["ffprobe", "-v", "error", "-show_entries",
                                  "stream=codec_type,width,height,r_frame_rate,sample_rate", "-of", "json", files[0]],
                                 capture_output=True, text=True).stdout if files else ""
            ds_ = sorted(dur.values())
            picks = [next((f for f in files if k in f and dur[f] > 2.5), None) for k in j.get("sheet", [])]
            picks = [f for f in picks if f]
            sheet = ""
            if picks:
                cmd = ["ffmpeg", "-loglevel", "error", "-y"]
                for f in picks:
                    cmd += ["-ss", str(dur[f] / 2), "-i", f]
                cmd += ["-filter_complex", "".join(f"[{i}:v]scale=480:-2[v{i}];" for i in range(len(picks))) +
                        "".join(f"[v{i}]" for i in range(len(picks))) + f"hstack=inputs={len(picks)}[o]",
                        "-map", "[o]", "-frames:v", "1", "-q:v", "6", "/tmp/sheet.jpg"]
                subprocess.run(cmd)
                if Path("/tmp/sheet.jpg").exists():
                    sheet = base64.b64encode(Path("/tmp/sheet.jpg").read_bytes()).decode()
            pr_out[j["probe"]] = {
                "n": len(files), "format": fmt[:900], "picks": picks,
                "dur": {"min": ds_[0], "median": statistics.median(ds_), "max": ds_[-1],
                        "ge_3.0": sum(d >= 3.0 for d in ds_), "ge_4.0": sum(d >= 4.0 for d in ds_),
                        "ge_4.9": sum(d >= 4.9 for d in ds_), "total_min": round(sum(ds_) / 60, 1)} if ds_ else {},
                "per_dir": {k: [len(v), round(statistics.median(v), 2), round(max(v), 2), sum(d >= 4.9 for d in v)]
                            for k, v in sorted(per.items())}, "sheet_jpg_b64": sheet}
        if not jobs:
            return m.done({"probe": pr_out})
    Path("/tmp/ds_jobs.json").write_text(json.dumps(jobs))
    Path("/tmp/ds.py").write_text(DS_SCRIPT)
    pr = subprocess.run([AU_PY, "/tmp/ds.py", "/tmp/ds_jobs.json"], capture_output=True, text=True,
                        env={**os.environ, "HF_HUB_ENABLE_HF_TRANSFER": "0"})
    line = next((x for x in pr.stdout.splitlines() if x.startswith("DS_JSON ")), None)
    work.commit()
    if not line:
        return m.done({"error": (pr.stdout + pr.stderr)[-1500:]})
    return m.done({"repos": json.loads(line[8:])})


@app.function(image=au_image, volumes={"/work": work}, cpu=4, memory=16384, timeout=3600)
def au_inspect(repos: list) -> dict:
    """CPU only: what is in the AURA repos (files, model cards, checkpoint keys), to plan a fine-tune."""
    import subprocess

    m = Meter("au_inspect", 4, 16)
    r = subprocess.run([AU_PY, "-c", AU_INSPECT, *repos], capture_output=True, text=True, cwd="/opt/aura")
    work.commit()
    info = next((json.loads(line[9:]) for line in r.stdout.splitlines() if line.startswith("AUI_JSON ")), None)
    if info is None:
        return m.done({"rc": r.returncode, "error": (r.stdout + r.stderr)[-3000:]})
    # compare every checkpoint with the first student checkpoint: same keys / shapes?
    return m.done({"info": info, "files": {"whole/au_inspect.json": json.dumps(info).encode()}})


AU_TEACHER = r"""
# The bidirectional 1.3B teacher run through AURA's own model class: one 20-latent-frame block (full attention),
# 50 Euler steps, guidance against (negative prompt, silent audio) as in TalkVerse. Checks our forward before training.
import json, sys, time, torch
sys.path.insert(0, "/opt/aura")
from huggingface_hub import hf_hub_download
from safetensors.torch import load_file
from aura.audio import to_video_rate
from aura.kv_cache import KVCache
from aura.pipeline import DEFAULT_PROMPT, Aura
from generate import save_video
image, audio, out_dir, steps, guide = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4]), float(sys.argv[5])
jobs = json.load(open(sys.argv[6]))  # [{"name":..., "prompt":...}]
NEG = "画面模糊，最差质量，画面模糊，细节模糊不清，情绪激动剧烈，手快速抖动，字幕，丑陋的，残缺的，多余的手指，画得不好的手部，画得不好的脸部，畸形的，毁容的，形态畸形的肢体，手指融合，静止不动的画面，杂乱的背景，三条腿，背景人很多，倒着走"
aura = Aura("aura-1.3b")
state = load_file(hf_hub_download("kyutai/AURA-1.3B-Teacher-TalkVerse", "step-60000_merged.safetensors"))
state = {k: v for k, v in state.items() if not k.startswith("frame_packer.")}
state["trainable_cond_mask.weight"] = state["trainable_cond_mask.weight"][:2]
print("load", aura.model.load_state_dict(state, strict=False), flush=True)
aura.model.to(aura.device)
cfg, dev, F_LAT = aura.cfg, aura.device, 20
ref = aura.load_image(image)
ref_latent = torch.stack(aura.vae.encode(list(ref.to(cfg.vae_dtype))))
lat_h, lat_w = ref.shape[3] // 8, ref.shape[4] // 8
sig = aura.schedule.sigmas.double().tolist() + [0.0]
if steps != 50:
    s0 = torch.linspace(1.0, 0.003 / 1.002, steps); sig = (5.0 * s0 / (1 + 4.0 * s0)).double().tolist() + [0.0]
res = {}
merged = False
for job in jobs:
    t0 = time.time()
    audio = job.get("wav") or audio
    guide = float(job.get("guide", guide))
    if job.get("lora") and not merged:  # a trained LoRA added to the teacher's own weights (jobs without it go first)
        sd = load_file(job["lora"])
        params = dict(aura.model.named_parameters())
        for n in sorted({k[:-2] for k in sd if k.endswith(".A")}):
            a_, b_ = sd[n + ".A"].to(dev).float(), sd[n + ".B"].to(dev).float()
            w = params[n + ".weight"]; w.data.add_((float(sd[n + ".scale"]) * (b_ @ a_)).to(w.dtype))
        merged = True
        print("lora merged", job["lora"], flush=True)
    feat, _ = to_video_rate(aura.audio_features(audio), cfg.fps, 80)
    feat = feat[..., :80].to(dev, torch.bfloat16)
    ctx = aura.text_encoder([job.get("prompt") or DEFAULT_PROMPT], dev)[0]
    ctx_n = aura.text_encoder([NEG], dev)[0]
    kv = KVCache(num_layers=cfg.num_layers, num_heads=cfg.num_heads, head_dim=cfg.dim // cfg.num_heads,
                 tokens_per_frame=(lat_h // 2) * (lat_w // 2), frames_per_block=F_LAT, window=0,
                 segment_frames=cfg.segment_frames, ref_rope_offset=cfg.ref_rope_offset, rope_max_block=None, device=dev)
    g = torch.Generator(dev).manual_seed(int(job.get("seed", 42)))
    x = torch.randn((cfg.in_dim, F_LAT, lat_h, lat_w), dtype=torch.bfloat16, device=dev, generator=g)
    with torch.no_grad(), torch.autocast("cuda", dtype=torch.bfloat16):
        a_c, a_u = aura.model.encode_audio(feat), aura.model.encode_audio(feat * 0.0)
        for i in range(len(sig) - 1):
            t = torch.full((1,), sig[i] * 1000, device=dev)
            vu = aura.model(x, t, ctx_n, ref_latent, a_u, kv)
            vc = aura.model(x, t, ctx, ref_latent, a_c, kv)
            v = vu + guide * (vc - vu) if guide != 1.0 else vc
            x = (x.double() + (sig[i + 1] - sig[i]) * v.double()).to(torch.bfloat16)
        aura.vae.model.clear_cache()
        video = aura.decode(x.float(), first=True)
        aura.vae.model.clear_cache()
    torch.cuda.synchronize()
    out = f"{out_dir}/aut_{job['name']}.mp4"
    save_video(out, [video.cpu()], cfg.fps, audio)
    res[job["name"]] = {"s": round(time.time() - t0, 1), "frames": int(video.shape[1]), "size": list(video.shape[2:]), "out": out}
    print("done", job["name"], res[job["name"]], flush=True)
print("AUT_JSON " + json.dumps({"runs": res, "gpu_gb": round(torch.cuda.max_memory_allocated() / 1e9, 1)}))
"""


@app.function(image=au_image, gpu="H100", volumes={"/work": work}, cpu=8, memory=65536, timeout=3000, retries=0)
def au_teacher(image: str, t0: float, jobs: list, steps: int = 50, guide: float = 4.5) -> dict:
    import subprocess

    m = Meter("au_teacher", 8, 64, "H100")
    WHOLE.mkdir(parents=True, exist_ok=True)
    wav = "/tmp/aut.wav"
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-ss", str(t0), "-t", "5.0", "-i",
                    "/root/inputs/demo_m2_v2.wav", "-ac", "1", wav], check=True)
    for j in jobs:  # a job may use its own 5 s audio window
        if "t0" in j:
            j["wav"] = f"/tmp/aut_{j['name']}.wav"
            subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-ss", str(j["t0"]), "-t", "5.0", "-i",
                            "/root/inputs/demo_m2_v2.wav", "-ac", "1", j["wav"]], check=True)
    Path("/tmp/aut.py").write_text(AU_TEACHER)
    Path("/tmp/aut_jobs.json").write_text(json.dumps(jobs))
    pr = subprocess.Popen([AU_PY, "/tmp/aut.py", image, wav, str(WHOLE), str(steps), str(guide), "/tmp/aut_jobs.json"],
                          cwd="/opt/aura", stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    tail, info = [], None
    for line in pr.stdout:
        if line.startswith("AUT_JSON "):
            info = json.loads(line[9:])
        else:
            tail = (tail + [line.rstrip()[:400]])[-40:]
            if line.startswith(("load", "done")):
                print(line.rstrip()[:600], flush=True)
    rc = pr.wait()
    if rc != 0 or info is None:
        return m.done({"rc": rc, "error": "\n".join(tail[-30:])})
    work.commit()
    info["log"] = [t for t in tail if t.startswith("load")]
    info["files"] = {f"whole/aut_{j['name']}.mp4": (WHOLE / f"aut_{j['name']}.mp4").read_bytes() for j in jobs[:6]}
    return m.done(info)


AU_TRAIN = r"""
# LoRA flow-matching fine-tune of the bidirectional 1.3B teacher (TalkVerse recipe: v = noise - x0, shift 5,
# 10% text / audio dropout), run through AURA's own model class with one 20-latent-frame block.
import json, math, random, subprocess, sys, time
import numpy as np, torch, torch.nn as nn, torch.nn.functional as F
import torch.utils.checkpoint as cp
sys.path.insert(0, "/opt/aura")
from huggingface_hub import hf_hub_download
from safetensors.torch import load_file, save_file
from aura.audio import to_video_rate
from aura.kv_cache import KVCache
from aura.pipeline import DEFAULT_PROMPT, Aura
job = json.load(open(sys.argv[1]))
NEG = job["neg"]
torch.manual_seed(0); random.seed(0)
aura = Aura("aura-1.3b")
state = load_file(hf_hub_download("kyutai/AURA-1.3B-Teacher-TalkVerse", "step-60000_merged.safetensors"))
state = {k: v for k, v in state.items() if not k.startswith("frame_packer.")}
state["trainable_cond_mask.weight"] = state["trainable_cond_mask.weight"][:2]
print("load", aura.model.load_state_dict(state, strict=False), flush=True)
del state
model, cfg, dev, F_LAT = aura.model.to(aura.device), aura.cfg, aura.device, 20
model.requires_grad_(False)

class LoRA(nn.Module):
    def __init__(self, base, r, alpha):
        super().__init__()
        self.base, self.scale = base, alpha / r
        self.A = nn.Linear(base.in_features, r, bias=False)
        self.B = nn.Linear(r, base.out_features, bias=False)
        nn.init.kaiming_uniform_(self.A.weight, a=math.sqrt(5)); nn.init.zeros_(self.B.weight)
    def forward(self, x):
        return self.base(x) + self.scale * self.B(self.A(x)).to(x.dtype)

loras = {}
for i, blk in enumerate(model.blocks):
    for att in ("self_attn", "cross_attn"):
        for nme in "qkvo":
            m = LoRA(getattr(getattr(blk, att), nme), job["rank"], job["alpha"]).to(dev)
            setattr(getattr(blk, att), nme, m); loras[f"blocks.{i}.{att}.{nme}"] = m
    for j in (0, 2):
        m = LoRA(blk.ffn[j], job["rank"], job["alpha"]).to(dev)
        blk.ffn[j] = m; loras[f"blocks.{i}.ffn.{j}"] = m
    if job.get("ckpt", True):  # gradient checkpointing saves memory but recomputes every block; off = faster
        f0 = blk.forward
        blk.forward = (lambda f: (lambda *a: cp.checkpoint(f, *a, use_reentrant=False)))(f0)
params = [p for m in loras.values() for p in (m.A.weight, m.B.weight)]
print("lora layers", len(loras), "params M", round(sum(p.numel() for p in params) / 1e6, 1), flush=True)

# ---- data: every clip -> video latent [16, 20, h, w], audio features [1, 1, 512, 80]
ref = aura.load_image(job["image"])
H, W = ref.shape[3], ref.shape[4]
with torch.no_grad():
    ref_latent = torch.stack(aura.vae.encode(list(ref.to(cfg.vae_dtype))))
    ctx_n = aura.text_encoder([NEG], dev)[0]
    ctxs = {}
    data = []
    refs = {None: ref_latent}  # a clip of another person brings its own neutral reference image
    for c in job["clips"]:
        rk = c.get("ref") or None
        if rk not in refs:
            refs[rk] = torch.stack(aura.vae.encode(list(aura.load_image(rk).to(cfg.vae_dtype))))
        raw = subprocess.run(["ffmpeg", "-v", "error", "-i", c["video"], "-frames:v", "77", "-f", "rawvideo", "-pix_fmt",
                              "rgb24", "-"], capture_output=True, check=True).stdout
        fr = torch.from_numpy(np.frombuffer(raw, np.uint8).reshape(-1, H, W, 3).copy())
        assert fr.shape[0] == 77, fr.shape
        vid = (fr.permute(3, 0, 1, 2).float() / 127.5 - 1).to(dev)
        lat = aura.vae.encode([vid.to(cfg.vae_dtype)])[0].float()
        feat, _ = to_video_rate(aura.audio_features(c["wav"]), cfg.fps, 80)
        p = c.get("prompt") or DEFAULT_PROMPT
        if p not in ctxs:
            ctxs[p] = aura.text_encoder([p], dev)[0]
        data.append((lat, feat[..., :80].to(dev, torch.bfloat16), p, refs[rk]))
    aura.vae.model.clear_cache()
print("clips", len(data), "latent", list(data[0][0].shape), flush=True)
del aura.text_encoder
torch.cuda.empty_cache()
lat_h, lat_w = H // 8, W // 8
kv = KVCache(num_layers=cfg.num_layers, num_heads=cfg.num_heads, head_dim=cfg.dim // cfg.num_heads,
             tokens_per_frame=(lat_h // 2) * (lat_w // 2), frames_per_block=F_LAT, window=0,
             segment_frames=cfg.segment_frames, ref_rope_offset=cfg.ref_rope_offset, rope_max_block=None, device=dev)

def loss_on(lat, feat, ctx, sigma, noise, rl=None):
    kv.k, kv.v = [t.detach() for t in kv.k], [t.detach() for t in kv.v]
    xt = ((1 - sigma) * lat + sigma * noise).to(torch.bfloat16)
    with torch.autocast("cuda", dtype=torch.bfloat16):
        with torch.no_grad():
            aud = model.encode_audio(feat)
        v = model(xt, torch.full((1,), sigma * 1000, device=dev), ctx, ref_latent if rl is None else rl, aud, kv)
    return F.mse_loss(v.float(), (noise - lat).float())

def sig(u, shift=5.0):
    return shift * u / (1 + (shift - 1) * u)

g = torch.Generator(dev).manual_seed(123)
val = [(i, sig(u), torch.randn(data[i][0].shape, device=dev, generator=g)) for i in range(min(2, len(data))) for u in (0.2, 0.5, 0.8, 0.95)]
def val_loss():
    with torch.no_grad():
        return round(sum(float(loss_on(data[i][0], data[i][1], ctxs[data[i][2]], s, n, data[i][3])) for i, s, n in val) / len(val), 5)

def lora_sd():
    sd = {}
    for n, m in loras.items():
        sd[n + ".A"], sd[n + ".B"] = m.A.weight.detach().float().cpu(), m.B.weight.detach().float().cpu()
        sd[n + ".scale"] = torch.tensor(m.scale)
    return sd

opt = torch.optim.AdamW(params, lr=job["lr"], weight_decay=0.01)
log = {"val0": val_loss(), "train": []}
print("val0", log["val0"], flush=True)
t0, acc = time.time(), []
for step in range(1, job["steps"] + 1):
    lat, feat, p, rl = random.choice(data)
    ctx = ctx_n if random.random() < 0.1 else ctxs[p]
    if random.random() < 0.1:
        feat = feat * 0.0
    for gr in opt.param_groups:
        gr["lr"] = job["lr"] * min(1.0, step / 20)
    loss = loss_on(lat, feat, ctx, sig(random.random() * 0.999 + 0.001), torch.randn_like(lat), rl)
    opt.zero_grad(set_to_none=True)
    loss.backward()
    torch.nn.utils.clip_grad_norm_(params, 1.0)
    opt.step()
    acc.append(float(loss))
    if step % 20 == 0:
        log["train"].append([step, round(sum(acc) / len(acc), 5)]); acc = []
        print("step", step, log["train"][-1][1], "s/step", round((time.time() - t0) / step, 2), flush=True)
    if step == 3:
        print("vram GB", round(torch.cuda.max_memory_allocated() / 1e9, 1), flush=True)
    if job.get("save_every") and step % job["save_every"] == 0 and step < job["steps"]:
        mid = job["out"].replace(".safetensors", f"_{step}.safetensors")
        save_file(lora_sd(), mid)
        print("saved", step, mid, "val", val_loss(), flush=True)
log["val1"] = val_loss()
sd = lora_sd()
save_file(sd, job["out"])
log.update(s_per_step=round((time.time() - t0) / job["steps"], 2), gpu_gb=round(torch.cuda.max_memory_allocated() / 1e9, 1),
           clips=len(data), lora_mb=round(sum(v.numel() for v in sd.values()) * 4 / 1e6))
print("AUR_JSON " + json.dumps(log))
"""
AU_NEG = ("画面模糊，最差质量，画面模糊，细节模糊不清，情绪激动剧烈，手快速抖动，字幕，丑陋的，残缺的，多余的手指，画得不好的手部，"
          "画得不好的脸部，畸形的，毁容的，形态畸形的肢体，手指融合，静止不动的画面，杂乱的背景，三条腿，背景人很多，倒着走")


@app.function(image=au_image, gpu="H100", volumes={"/work": work}, cpu=8, memory=65536, timeout=5400, retries=0)
def au_train(tag: str, image: str, sources: list, steps: int = 300, rank: int = 32, lr: float = 1e-4,
             extra: dict = None) -> dict:
    """Cut 77-frame 16 fps clips (+ 5 s audio) from the sources, then train a teacher LoRA on them."""
    import subprocess

    gpu_name = subprocess.run(["nvidia-smi", "--query-gpu=name", "--format=csv,noheader"], capture_output=True,
                              text=True).stdout.strip()
    gk = next((k for k in ("B200", "H200", "H100", "L40S") if k in gpu_name), "H100")
    m = Meter(f"au_train_{tag}", 8, 64, gk)
    out = Path("/work/aura_ft") / tag
    out.mkdir(parents=True, exist_ok=True)
    w, h = map(int, subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                                    "stream=width,height", "-of", "csv=p=0", image], capture_output=True, text=True,
                                   check=True).stdout.strip().split(",")[:2])
    side = {True: (576, 576), False: (768, 512)}[abs(w - h) < 8]
    clips, exp, mead_n = [], [], {}
    lvl_word = {1: "slightly", 2: "clearly", 3: "extremely"}
    for s in sources:  # {"mead": actor dir, "crop", "base", "emotions": {name: {"levels", "max", "text"}}} -> one source per clip
        if not s.get("mead"):
            exp.append(s)
            continue
        root = Path(s["mead"]) / "video" / "front"
        refp = f"/tmp/meadref_{len(exp)}.png"  # neutral face of the same actor, before the first word
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-ss", "0.15", "-i",
                        str(sorted((root / "neutral" / "level_1").glob("*.mp4"))[0]), "-vf",
                        f"crop={s['crop']},scale={side[0]}:{side[1]}:flags=lanczos", "-frames:v", "1", refp], check=True)
        for emo, spec in s["emotions"].items():
            for lv in spec.get("levels", [1]):
                kept = 0
                for f in sorted((root / emo / f"level_{lv}").glob("*.mp4")):
                    d = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of",
                                              "csv=p=0", str(f)], capture_output=True, text=True).stdout.strip() or 0)
                    if d < s.get("min_s", 5.0) or kept >= spec.get("max", 99):
                        continue
                    kept += 1
                    exp.append({"video": str(f), "crop": s["crop"], "audio": str(f), "audio_t0": 0.0,
                                "t": [round(max(0.0, (d - 5.0) / 2 - 0.05), 2)], "ref": refp,
                                "prompt": s.get("base", "") + spec["text"].format(lvl=lvl_word[lv])})
                mead_n[f"{emo}/{lv}"] = kept
    sources = exp
    for si, s in enumerate(sources):  # {"video", "crop" (w:h:x:y in source pixels), "audio", "audio_t0", "t": [starts]}
        for t in s["t"]:
            v, a = f"/tmp/ft_{si}_{t}.mp4", f"/tmp/ft_{si}_{t}.wav"
            vf = (f"crop={s['crop']}," if s.get("crop") else "") + f"fps=16,scale={side[0]}:{side[1]}:flags=lanczos"
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-ss", str(t), "-i", s["video"], "-t", "5.2", "-vf", vf,
                            "-frames:v", "77", "-an", "-c:v", "libx264", "-crf", "8", "-pix_fmt", "yuv444p", v], check=True)
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-ss", str(s.get("audio_t0", 0.0) + t), "-t", "5.0", "-i",
                            s["audio"], "-ac", "1", a], check=True)
            clips.append({"video": v, "wav": a, "prompt": s.get("prompt"), "ref": s.get("ref")})
    job = {"image": image, "clips": clips, "steps": steps, "rank": rank, "alpha": rank, "lr": lr, "neg": AU_NEG,
           "out": str(out / "lora.safetensors")}
    extra = extra or {}  # {"ckpt": false, "save_every": 500, "previews": [{"tag", "prompt", "secs"}]}
    job.update({k: extra[k] for k in ("ckpt", "save_every") if k in extra})
    pv = []
    Path("/tmp/aur_job.json").write_text(json.dumps(job))
    Path("/tmp/aur.py").write_text(AU_TRAIN)
    pr = subprocess.Popen([AU_PY, "/tmp/aur.py", "/tmp/aur_job.json"], cwd="/opt/aura", stdout=subprocess.PIPE,
                          stderr=subprocess.STDOUT, text=True)
    tail, info = [], None
    for line in pr.stdout:
        if line.startswith("AUR_JSON "):
            info = json.loads(line[9:])
        else:
            tail = (tail + [line.rstrip()[:400]])[-40:]
            if line.startswith(("load", "lora", "clips", "val", "step", "vram", "saved")):
                print(line.rstrip()[:300], flush=True)
            if line.startswith("saved "):  # a mid-run LoRA: short preview clips on another GPU while training goes on
                _, n, mid = line.split()[:3]
                work.commit()
                for q in extra.get("previews", []):
                    pv.append((f"{tag}_s{n}_{q['tag']}", au_run.spawn(
                        f"{tag}_s{n}_{q['tag']}", "aura-1.3b", image, 0.5, q.get("secs", 8.0), q.get("prompt"), True,
                        None, None, mid)))
    rc = pr.wait()
    if rc != 0 or info is None:
        return m.done({"tag": tag, "rc": rc, "gpu": gpu_name, "error": "\n".join(tail[-30:])})
    work.commit()
    info["previews"] = {}
    for name, h in pv:
        try:
            o = h.get(timeout=900)
            o.pop("files", None)
            info["previews"][name] = o.get("video") or o
        except Exception as e:  # noqa: BLE001
            info["previews"][name] = repr(e)[:200]
    info.update(tag=tag, gpu=gpu_name, lora=job["out"], steps=steps, rank=rank, lr=lr, n_clips=len(clips), mead=mead_n)
    return m.done(info)


@app.function(image=au_image, volumes={"/work": work}, cpu=2, memory=4096, timeout=1200, retries=0)
def emo_audio(name: str, url: str, picks: list) -> dict:
    """Acted emotional speech (one actor) from a public archive, joined with 0.4 s gaps into one 16 kHz file.
    Used to check whether the avatar's face follows real emotion in the voice."""
    import io
    import subprocess
    import urllib.request
    import zipfile

    m = Meter(f"emo_{name}", 2, 4, None)
    out = Path("/work/tts")
    out.mkdir(parents=True, exist_ok=True)
    work.reload()
    src = Path(url)  # a folder on the volume (downloaded by ds_fetch)
    names, tl, pos, lst = [str(x) for x in src.rglob("*.wav")], [], 0.4, []
    for i, (label, suffix) in enumerate(picks):
        n = next(x for x in names if x.endswith(suffix))
        Path(f"/tmp/e{i}.wav").write_bytes(Path(n).read_bytes())
        # trim the silence the recordings start and end with
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", f"/tmp/e{i}.wav", "-af",
                        "silenceremove=start_periods=1:start_threshold=-45dB,areverse,"
                        "silenceremove=start_periods=1:start_threshold=-45dB,areverse,apad=pad_dur=0.4",
                        "-ar", "16000", "-ac", "1", f"/tmp/t{i}.wav"], check=True)
        d = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0",
                                  f"/tmp/t{i}.wav"], capture_output=True, text=True).stdout)
        tl.append([label, round(pos, 2), round(pos + d - 0.4, 2)])
        pos += d
        lst.append(f"file '/tmp/t{i}.wav'")
    Path("/tmp/l.txt").write_text("\n".join(lst))
    dst = out / f"{name}.wav"
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", "/tmp/l.txt", "-af",
                    "adelay=400,loudnorm=I=-18", "-ar", "16000", "-ac", "1", str(dst)], check=True)
    work.commit()
    return m.done({"path": str(dst), "secs": round(pos, 2), "timeline": tl})


@app.function(image=au_image, volumes={"/work": work}, cpu=8, memory=32768, timeout=3600)
def au_fetch(models: list) -> dict:
    """Weights into the HF cache on the volume (CPU): AURA checkpoint, the Wan VAE + umT5, the audio encoder."""
    import subprocess

    m = Meter("au_fetch", 8, 32)
    code = ("import sys; sys.path.insert(0, '/opt/aura'); from aura.configs import CONFIGS; "
            "from huggingface_hub import hf_hub_download, snapshot_download\n"
            "for n in sys.argv[1:]:\n"
            "    c = CONFIGS[n]\n"
            "    snapshot_download(c.wan_repo, allow_patterns=[c.vae, 'models_t5_umt5-xxl-enc-bf16.pth', 'google/*'])\n"
            "    hf_hub_download(c.repo, c.checkpoint)\n"
            "    if c.audio_backend == 'mimi':\n"
            "        from moshi.models import loaders; hf_hub_download('kyutai/moshiko-pytorch-bf16', loaders.MIMI_NAME)\n"
            "    else:\n"
            "        snapshot_download('jonatasgrosman/wav2vec2-large-xlsr-53-english', ignore_patterns=['*.msgpack', '*.h5', 'language_model/*'])\n"
            "    print('ok', n)\n")
    r = subprocess.run([AU_PY, "-c", code, *models], capture_output=True, text=True, cwd="/opt/aura")
    work.commit()
    return m.done({"rc": r.returncode, "log": (r.stdout + r.stderr)[-2500:]})


@app.function(image=au_image, gpu="H100", volumes={"/work": work}, cpu=8, memory=65536, timeout=2400, retries=0)
def au_run(tag: str, model: str, image: str, t0: float, secs: float, prompt: str = None, comp: bool = True,
           chunk_prompts: list = None, text_cfg: float = None, lora: str = None, lora_scale: float = 1.0,
           lora_sched: dict = None, opts: dict = None, audio: str = None) -> dict:
    import statistics
    import subprocess

    gpu_name = subprocess.run(["nvidia-smi", "--query-gpu=name", "--format=csv,noheader"], capture_output=True,
                              text=True).stdout.strip()
    gk = next((k for k in ("H200", "H100", "L40S", "A10G", "L4") if k in gpu_name), "H100")
    m = Meter(f"au_{tag}", 8, 64, gk)
    final = WHOLE / f"au_{tag}.mp4"
    WHOLE.mkdir(parents=True, exist_ok=True)
    wav = f"/tmp/au_{tag}.wav"
    if audio in ("silence", "room"):  # idle clip: digital silence, or faint pink noise like a quiet room
        src = "anullsrc=r=16000:cl=mono" if audio == "silence" else "anoisesrc=r=16000:a=0.003:c=pink"
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-t", str(secs), "-i", src, "-ac", "1",
                        wav], check=True)
    else:
        # opts.tail = seconds of silence appended after the speech, so the model itself closes the mouth and settles
        # before the cut back to the idle loop
        opts = dict(opts or {})
        tail_s = float(opts.pop("tail", 0) or 0)
        opts = opts or None
        cmd = ["ffmpeg", "-loglevel", "error", "-y", "-ss", str(t0), "-t", str(secs), "-i",
               audio or "/root/inputs/demo_m2_v2.wav", "-ac", "1"]
        if tail_s:
            cmd += ["-af", f"apad=pad_dur={tail_s}"]
        subprocess.run(cmd + [wav], check=True)
    Path("/tmp/au_runner.py").write_text(AU_RUNNER)
    ls = ""
    if lora_sched:
        ls = "/tmp/au_sched.json"
        Path(ls).write_text(json.dumps(lora_sched))
    pl = ""
    if chunk_prompts:
        pl = "/tmp/au_prompts.json"
        Path(pl).write_text(json.dumps(chunk_prompts))
    pr = subprocess.Popen([AU_PY, "/tmp/au_runner.py", model, image, wav, str(final), prompt or "",
                           "1" if comp else "0", pl, str(text_cfg or ""), lora or "", str(lora_scale), ls,
                           json.dumps(opts) if opts else ""],
                          cwd="/opt/aura", stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    tail, info = [], None
    for line in pr.stdout:
        if line.startswith("AU_JSON "):
            info = json.loads(line[8:])
        else:
            tail = (tail + [line.rstrip()[:300]])[-40:]
    rc = pr.wait()
    if rc != 0 or info is None or not final.exists():
        return m.done({"tag": tag, "rc": rc, "gpu": gpu_name, "error": "\n".join(tail[-30:])})
    work.commit()
    h = len(info["chunk_ms"]) // 2  # the second half: compile and caches are warm
    ms, fr = info["chunk_ms"][h:], info["chunk_frames"][h:]
    gen_fps = sum(fr) / (sum(ms) / 1000)
    info.update(tag=tag, model=model, gpu=gpu_name, compile=comp, video=str(final),
                gen_fps_warm=round(gen_fps, 1), realtime_x=round(gen_fps / info["fps_play"], 2),
                chunk_ms_p50_warm=round(statistics.median(ms)), chunk_ms_max_warm=round(max(ms)),
                first_chunk_ms=round(info["chunk_ms"][0]), files={f"whole/au_{tag}.mp4": final.read_bytes()})
    return m.done(info)


AV_PIXI = ["/opt/pixi/bin/pixi", "run", "--frozen", "-e", "renderer", "python"]
# avaturn-live/avtr-1 is a gated repo: the owner accepts its terms on his HF account and adds HF_TOKEN as a GitHub
# Actions secret; it reaches only the two AVTR functions and is never printed.
AV_HF = [modal.Secret.from_dict({"HF_TOKEN": os.environ.get("HF_TOKEN", "")})]
AV_RUNNER = r"""
# AVTR-1 on our own portrait: one pipeline load, then every job (speech or silence), chunk by chunk like live
import json, sys, time
from pathlib import Path
import cv2, imageio_ffmpeg, numpy as np, soundfile as sf, soxr, torch
from avtr1_renderer.pipeline import Pipeline
from avtr1_renderer.types import Chunk, RenderOptions

portrait, outdir, jobs = Path(sys.argv[1]), Path(sys.argv[2]), json.loads(Path(sys.argv[3]).read_text())
SR, FPS = 16000, 25
im = cv2.imread(str(portrait), cv2.IMREAD_COLOR)
h, w = im.shape[0] // 2 * 2, im.shape[1] // 2 * 2
pd = Path("/tmp/av_portraits"); pd.mkdir(exist_ok=True)
cv2.imwrite(str(pd / "teacher.png"), im[:h, :w])
t0 = time.perf_counter()
pipe, reg = Pipeline.from_artifacts(avatar_ids=["teacher"], portraits_dir=pd, background_paths={}, out_size=(h, w))
av = reg["teacher"]
mg = pipe._motion_generator
win = (mg.chunk_size + mg.future_size) * mg.frame_len + mg.audio_shift
step = mg.chunk_size * mg.frame_len
info = {"load_s": round(time.perf_counter() - t0, 1), "size": [w, h], "fps_play": FPS, "chunk_frames": mg.chunk_size,
        "future_frames": mg.future_size, "audio_shift_ms": round(mg.audio_shift / SR * 1000), "jobs": {}}

# ---- expression: an offset added to the 21x3 expression keypoints AFTER the model's own mouth motion is spliced in.
# Two sources: LivePortrait's hand-made sliders (smile, brow), and directions measured on MEAD actors
# (mean expression of an emotion minus the same actor's neutral, averaged over actors).
import avtr1_renderer.components.liveportrait.motion_stitch as MS
# EX: tl = [(start frame, 21x3 target offset)], cur = the smoothed offset (moves 30% of the way per frame, so a change
# settles in about 0.3 s), gate = how much of the MOUTH part of the offset is kept when the model wants the lips closed
# (kp 19 y = jaw opening, calibrated lo/hi from a plain run), no19 = never offset the jaw-opening keypoint.
EX = {"tl": None, "cur": None, "n": 0, "gate": 1.0, "no19": False, "lo": None, "hi": None, "log": None}
MOUTH = [6, 12, 14, 17, 19, 20]
_orig_delta = MS._build_x_d_delta


def _delta_plus(motion, kp_info):
    d = _orig_delta(motion, kp_info)
    opening = d[:, 19, 1]
    if EX["log"] is not None:
        EX["log"].extend(opening.float().cpu().tolist())
    if EX["tl"] is None:
        EX["n"] += d.shape[0]
        return d
    offs = []
    for i in range(d.shape[0]):
        tgt = [x for f0, x in EX["tl"] if f0 <= EX["n"]][-1]
        EX["cur"] = tgt.clone() if EX["cur"] is None else EX["cur"] + (tgt - EX["cur"]) * 0.3
        offs.append(EX["cur"])
        EX["n"] += 1
    off = torch.stack(offs)  # (N, 21, 3)
    if EX["no19"]:
        off[:, 19, :] = 0
    if EX["gate"] < 1.0 and EX["lo"] is not None:
        g = ((opening - EX["lo"]) / (EX["hi"] - EX["lo"])).clamp(0.0, 1.0)
        g = EX["gate"] + (1.0 - EX["gate"]) * g
        off[:, MOUTH, :] = off[:, MOUTH, :] * g[:, None, None]
    return d + off


MS._build_x_d_delta = _delta_plus


def slider(smile=0.0, brow=0.0):
    d = torch.zeros((21, 3), dtype=torch.float32, device="cuda")
    for i, c, k in ((20, 1, -0.01), (14, 1, -0.02), (17, 1, 0.0065), (17, 2, 0.003), (13, 1, -0.00275),
                    (16, 1, -0.00275), (3, 1, -0.0035), (7, 1, -0.0035)):
        d[i, c] += smile * k
    if brow > 0:
        d[1, 1] += brow * 0.001
        d[2, 1] += brow * -0.001
    elif brow < 0:
        d[1, 0] += brow * -0.001
        d[2, 0] += brow * 0.001
        d[1, 1] += brow * 0.0003
        d[2, 1] += brow * -0.0003
    return d


def mead_dirs(want, cache):
    import glob
    from avtr1_renderer.avatar_loader import AvatarLoader, _img_crop_to_bchw256
    from avtr1_renderer.avtr1_artifact_manager import get_artifact_manager
    from avtr1_renderer.components.liveportrait.motion_extractor import extract_motion
    have = json.loads(cache.read_text()) if cache.exists() else {}
    need = [e for e in want if e not in have]
    if not need:
        return have
    mgr = get_artifact_manager()
    ld = AvatarLoader(engine_files={k: mgr.get_artifact_path(k) for k in (
        "insightface_det", "landmark106", "landmark203", "appearance_extractor", "motion_extractor")})

    def exp_of(frame_bgr):
        rgb = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2RGB).astype(np.float64)
        crop, _, _ = ld._crop_512(rgb)
        k = extract_motion(torch.from_numpy(_img_crop_to_bchw256(crop)).cuda(), motion=ld.motion)
        return (k.exp @ k.R.transpose(-1, -2)).reshape(63).float().cpu().numpy()

    def mean_of(actor, emo, nclips=3, nfr=6):
        out = []
        for f in sorted(glob.glob(f"{actor}/video/front/{emo}/*.mp4"))[:nclips]:
            cap = cv2.VideoCapture(f)
            n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
            for i in np.linspace(n * 0.25, n * 0.75, nfr).astype(int):
                cap.set(cv2.CAP_PROP_POS_FRAMES, int(i))
                ok, fr = cap.read()
                if ok:
                    try:
                        out.append(exp_of(fr))
                    except Exception as e:  # no face found in this frame
                        print("skip", f, repr(e)[:80], flush=True)
            cap.release()
        return np.mean(out, axis=0) if out else None

    actors = sorted(glob.glob("/work/datasets/mead/video_*"))
    neut = {a: mean_of(a, "neutral/level_1") for a in actors}
    for e in need:
        ds = []
        for a in actors:
            m = mean_of(a, e)
            if m is not None and neut[a] is not None:
                ds.append(m - neut[a])
        if ds:
            have[e] = {"n_actors": len(ds), "d": np.mean(ds, axis=0).round(6).tolist(),
                       "norm": round(float(np.linalg.norm(np.mean(ds, axis=0))), 4),
                       "actor_norms": [round(float(np.linalg.norm(x)), 4) for x in ds]}
        print("dir", e, have.get(e, {}).get("n_actors"), have.get(e, {}).get("norm"), flush=True)
    cache.write_text(json.dumps(have))
    return have


want = sorted({e for j in jobs for x in [j.get("expr")] + [t[1] for t in (j.get("tl") or [])]
               for e in ((x or {}).get("mead") or {})})
DIRS = mead_dirs(want, Path(sys.argv[4])) if want else {}
info["dirs"] = {e: {k: v for k, v in DIRS[e].items() if k != "d"} for e in want if e in DIRS}
info["src_exp_norm"] = round(float(av.kp_info.exp.norm()), 4)


def expr_delta(ex):
    ex = ex or {}
    d = slider(ex.get("smile", 0.0), ex.get("brow", 0.0))
    for e, k in (ex.get("mead") or {}).items():
        d = d + k * torch.tensor(DIRS[e]["d"], dtype=torch.float32, device="cuda").view(21, 3)
    return d


def cut(a):
    n = max(1, (len(a) + step - 1) // step)
    out = []
    for i in range(n):
        x = a[i * step:i * step + win]
        out.append(np.pad(x, (0, win - len(x))) if len(x) < win else x)
    return out


for j in jobs:
    if j.get("wav"):
        a, sr = sf.read(j["wav"], dtype="float32", always_2d=True)
        a = a.mean(axis=1)
        a = soxr.resample(a, sr, SR, quality="HQ").astype(np.float32) if sr != SR else a
    else:
        a = np.zeros(int(j["secs"] * SR), np.float32)
    sp = cut(a)
    ls = cut(np.zeros_like(a))
    if j.get("listen"):  # the teacher listens: the audio goes to the "other speaker" input, his own speech is silence
        sp, ls = ls, sp
    out = outdir / f"av_{j['name']}.mp4"
    wr = imageio_ffmpeg.write_frames(str(out), size=(w, h), fps=FPS, codec="libx264", pix_fmt_in="yuv420p",
                                     pix_fmt_out="yuv420p", quality=8, macro_block_size=1,
                                     audio_path=j.get("wav"), audio_codec="aac" if j.get("wav") else None)
    wr.send(None)
    opt = RenderOptions(pixel_format="yuv_i420", bg_id="transparent", stream_frames=True, **(j.get("opts") or {}))
    state, ms, n = None, [], 0
    tl = j.get("tl") or ([[0.0, j["expr"]]] if j.get("expr") else None)
    EX.update(tl=[(int(round(t * FPS)), expr_delta(x)) for t, x in tl] if tl else None, cur=None, n=0,
              gate=float(j.get("gate", 1.0)), no19=bool(j.get("no19")), log=[] if j.get("calib") else None)
    for a1, a2 in zip(sp, ls):
        torch.cuda.synchronize()
        t = time.perf_counter()
        state, it = pipe.process_chunk(av, Chunk(audio_speech=a1, audio_listen=a2), state, opt)
        for fr in it:
            wr.send(fr.data.tobytes())
            n += 1
        torch.cuda.synchronize()
        ms.append((time.perf_counter() - t) * 1000)
    wr.close()
    info["jobs"][j["name"]] = {"frames": n, "chunk_ms": [round(x, 1) for x in ms], "video": str(out)}
    if j.get("calib"):  # jaw-opening range of this voice, and its sign against the loudness of the audio
        o = np.array(EX["log"][:n])
        fl = SR // FPS
        rms = np.array([np.sqrt(np.mean(a[i * fl:(i + 1) * fl] ** 2) + 1e-12) for i in range(len(o))])
        c = float(np.corrcoef(o, rms)[0, 1])
        lo, hi = np.percentile(o, [10, 90])
        if c < 0:
            lo, hi = hi, lo
        EX["lo"], EX["hi"] = float(lo), float(hi)
        info["calib"] = {"corr_open_vs_loudness": round(c, 3), "closed": round(float(lo), 5),
                         "open": round(float(hi), 5), "src": round(float(av.kp_info.exp[0, 19, 1]), 5)}
        print("calib", info["calib"], flush=True)
    print("done", j["name"], n, flush=True)
info["gpu_gb"] = round(torch.cuda.max_memory_allocated() / 2**30, 2)
print("AV_JSON " + json.dumps(info), flush=True)
"""


@app.function(image=av_image, volumes={"/work": work}, cpu=4, memory=16384, timeout=3600, secrets=AV_HF)
def av_fetch() -> dict:
    """AVTR-1 weights and the renderer ONNX files into the HF cache on the volume (CPU)."""
    import subprocess

    m = Meter("av_fetch", 4, 16)
    if not os.environ.get("HF_TOKEN"):
        return m.done({"rc": 2, "log": "HF_TOKEN secret is not set (gated repo avaturn-live/avtr-1)"})
    r = subprocess.run(AV_PIXI + ["scripts/download_artifacts.py"], capture_output=True, text=True, cwd="/opt/avtr1",
                       env={**os.environ, "AVTR1_LOCAL_STORAGE": "/work/avtr1/dl"})
    du = subprocess.run("du -sh /work/avtr1/dl; ls /work/avtr1/dl/main/avatars_artifacts/reference_frames | head -30",
                        shell=True, capture_output=True, text=True).stdout
    work.commit()
    return m.done({"rc": r.returncode, "log": (r.stdout + r.stderr)[-2500:], "du": du})


@app.function(image=av_image, gpu="L40S", volumes={"/work": work}, cpu=8, memory=32768, timeout=3600, retries=0,
              secrets=AV_HF)
def av_run(image: str, jobs: list, rebuild: bool = False) -> dict:
    """TensorRT engines are built once per GPU type (kept on the volume), then every job runs in one process."""
    import shutil
    import statistics
    import subprocess

    gpu_name = subprocess.run(["nvidia-smi", "--query-gpu=name", "--format=csv,noheader"], capture_output=True,
                              text=True).stdout.strip()
    gk = next((k for k in ("H200", "H100", "L40S", "A10G", "L4", "T4") if k in gpu_name), "L40S")
    m = Meter("av_run", 8, 32, gk)
    store = Path(f"/work/avtr1/{gk}")
    if not store.exists() and Path("/work/avtr1/dl").exists():  # downloaded files are the same for every GPU
        shutil.copytree("/work/avtr1/dl", store)
    env = {**os.environ, "AVTR1_LOCAL_STORAGE": str(store)}
    out = {"gpu": gpu_name}
    mark = store / "engines_ok.txt"
    if rebuild or not mark.exists():
        t = time.time()
        r = subprocess.run(AV_PIXI + ["scripts/build_engines.py"], capture_output=True, text=True, cwd="/opt/avtr1",
                           env=env)
        out["build_s"] = round(time.time() - t)
        if r.returncode != 0:
            return m.done({**out, "rc": r.returncode, "error": (r.stdout + r.stderr)[-4000:]})
        mark.write_text(gpu_name)
        work.commit()
    WHOLE.mkdir(parents=True, exist_ok=True)
    js = []
    for j in jobs:
        j = dict(j)
        if j.get("audio") != "silence":
            j["wav"] = f"/tmp/av_{j['name']}.wav"
            subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-ss", str(j.get("t0", 0.5)), "-t", str(j["secs"]),
                            "-i", j.get("audio") or "/root/inputs/demo_m2_v2.wav", "-ac", "1", "-ar", "16000",
                            j["wav"]], check=True)
        if j.get("tl_auto"):  # one expression per sentence: split at the longest pauses
            import re as _re
            er = subprocess.run(["ffmpeg", "-hide_banner", "-i", j["wav"], "-af", "silencedetect=noise=-35dB:d=0.25",
                                 "-f", "null", "-"], capture_output=True, text=True).stderr
            st = [float(x) for x in _re.findall(r"silence_start: ([0-9.]+)", er)]
            en = [float(x) for x in _re.findall(r"silence_end: ([0-9.]+)", er)]
            gaps = sorted([(e - a, (a + e) / 2) for a, e in zip(st, en) if a > 0.3 and e < j["secs"] - 0.3],
                          reverse=True)[:len(j["tl_auto"]) - 1]
            cuts = [0.0] + sorted(max(0.0, m - 0.15) for _, m in gaps)
            j["tl"] = [[t, x] for t, x in zip(cuts, j.pop("tl_auto"))]
            out.setdefault("timelines", {})[j["name"]] = [round(t, 2) for t in cuts]
        js.append(j)
    Path("/tmp/av_runner.py").write_text(AV_RUNNER)
    Path("/tmp/av_jobs.json").write_text(json.dumps(js))
    pr = subprocess.Popen(AV_PIXI + ["/tmp/av_runner.py", image, str(WHOLE), "/tmp/av_jobs.json",
                                     "/work/avtr1/expr_dirs.json"], cwd="/opt/avtr1",
                          env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    tail, info = [], None
    for line in pr.stdout:
        if line.startswith("AV_JSON "):
            info = json.loads(line[8:])
        else:
            tail = (tail + [line.rstrip()[:300]])[-40:]
    rc = pr.wait()
    if rc != 0 or info is None:
        return m.done({**out, "rc": rc, "error": "\n".join(tail[-30:])})
    work.commit()
    files = {}
    budget = info["chunk_frames"] / info["fps_play"] * 1000  # ms of video per chunk
    for name, r in info["jobs"].items():
        ms = r.pop("chunk_ms")
        warm = ms[len(ms) // 4:] or ms
        r.update(first_chunk_ms=round(ms[0]), chunk_ms_p50=round(statistics.median(warm), 1),
                 chunk_ms_max=round(max(warm), 1), realtime_x=round(budget / statistics.median(warm), 2),
                 chunks=len(ms))
        files[f"whole/av_{name}.mp4"] = Path(r["video"]).read_bytes()
    return m.done({**out, **info, "chunk_budget_ms": budget, "files": files})


@app.function(image=silma_image, gpu="L40S", volumes={"/work": work}, cpu=4, memory=16384, timeout=1800, retries=0,
              secrets=AV_HF)
def silma_run(ref: str, ref_t: list, ref_text: str, jobs: list, asr: bool = True) -> dict:
    """SILMA TTS v1 in the teacher's voice: one wav per job, with generation time, real-time factor and (optionally)
    what Whisper hears in the result, so wrong words show up as text."""
    import subprocess
    import time

    import torch
    from silma_tts.api import SilmaTTS

    m = Meter("silma", 4, 16, "L40S")
    out = Path("/work/silma")
    out.mkdir(parents=True, exist_ok=True)
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-ss", str(ref_t[0]), "-t", str(ref_t[1]), "-i", ref,
                    "-ac", "1", "-ar", "24000", "/tmp/ref.wav"], check=True)
    t = time.time()
    tts = SilmaTTS(hf_cache_dir="/work/hf_silma/cp")
    load_s = round(time.time() - t, 1)
    t = time.time()
    tts.infer(ref_file="/tmp/ref.wav", ref_text=ref_text, gen_text="مرحبا بكم.", seed=0)  # warm-up, not counted
    warm_s, info, files = round(time.time() - t, 2), {}, {"silma/ref.wav": Path("/tmp/ref.wav").read_bytes()}
    for j in jobs:
        dst = out / f"{j['name']}.wav"
        torch.cuda.synchronize()
        t = time.time()
        wav, sr, _ = tts.infer(ref_file="/tmp/ref.wav", ref_text=ref_text, gen_text=j["text"], file_wave=str(dst),
                               seed=j.get("seed", 0), speed=j.get("speed", 1.0), nfe_step=j.get("nfe", 16),
                               force_tashkeel=j.get("tashkeel", True))
        torch.cuda.synchronize()
        g, secs = time.time() - t, len(wav) / sr
        info[j["name"]] = {"secs": round(secs, 2), "gen_s": round(g, 3), "rtf": round(g / max(secs, 1e-6), 3),
                           "nfe": j.get("nfe", 16), "text": j["text"]}
        files[f"silma/{j['name']}.wav"] = dst.read_bytes()
        print("silma", j["name"], info[j["name"]], flush=True)
    vram = round(torch.cuda.max_memory_allocated() / 2**30, 2)
    if asr:
        for j in jobs:
            try:
                info[j["name"]]["heard"] = tts.transcribe(str(out / f"{j['name']}.wav"), j.get("lang"))
            except Exception as e:  # noqa: BLE001
                info[j["name"]]["heard"] = "ERR " + repr(e)[:200]
            print("heard", j["name"], info[j["name"]]["heard"], flush=True)
    work.commit()
    return m.done({"load_s": load_s, "warm_s": warm_s, "jobs": info, "vram_gb": vram, "files": files})


@app.function(image=llm_image, volumes={"/work": work}, cpu=8, memory=16384, timeout=3600, secrets=AV_HF)
def llm_fetch(repo: str) -> dict:
    """Model weights into the HF cache on the volume (CPU)."""
    import subprocess

    from huggingface_hub import snapshot_download

    m = Meter("llm_fetch", 8, 16)
    try:
        d = snapshot_download(repo, token=os.environ.get("HF_TOKEN") or None)
    except Exception as e:  # noqa: BLE001
        return m.done({"rc": 1, "log": repr(e)[:1500]})
    du = subprocess.run(f"du -shL {d}; ls {d}", shell=True, capture_output=True, text=True).stdout
    work.commit()
    return m.done({"rc": 0, "dir": d, "du": du[-1500:]})


@app.function(image=llm_image, gpu="L40S", volumes={"/work": work}, cpu=8, memory=32768, timeout=1800, retries=0,
              secrets=AV_HF)
def gest_label(repo: str, serve_args: list, asks: list, json_mode: bool = True) -> dict:
    """6 Dec gesture labels from OUR tutor model (Gemma 4 31B 4-bit, the weights cached on this volume, the same vLLM
    and args as modal_llm.py's tutor-gemma app, which is not touched): one container, one batch, then it stops.
    Returns the raw JSON answer for each ask {msgs, max_tokens} (greedy, JSON mode)."""
    import subprocess
    import urllib.request

    m = Meter("gest_label", 8, 32, "L40S")
    log = open("/tmp/vllm.log", "w")
    t0 = time.time()
    srv = subprocess.Popen(["vllm", "serve", repo, "--served-model-name", "llm", "--host", "127.0.0.1", "--port",
                            "8000", *serve_args], stdout=log, stderr=subprocess.STDOUT,
                           env={**os.environ, "HF_HUB_OFFLINE": "1"})
    while True:
        if srv.poll() is not None:
            return m.done({"error": "vllm exited", "log": Path("/tmp/vllm.log").read_text(errors="replace")[-4000:]})
        try:
            urllib.request.urlopen("http://127.0.0.1:8000/health", timeout=2)
            break
        except Exception:  # noqa: BLE001
            if time.time() - t0 > 900:
                srv.kill()
                return m.done({"error": "vllm start timeout", "log": Path("/tmp/vllm.log").read_text(errors="replace")[-4000:]})
            time.sleep(3)
    load_s = round(time.time() - t0, 1)
    texts, secs = [], []
    for a in asks:
        t = time.time()
        body = {"model": "llm", "messages": a["msgs"], "max_tokens": a["max_tokens"], "temperature": a.get("temperature", 0.0),
                **({"response_format": {"type": "json_object"}} if json_mode else {})}
        try:
            texts.append(_sse_chat("http://127.0.0.1:8000/v1/chat/completions", {}, body)[0])
        except Exception as e:  # noqa: BLE001
            texts.append(f"ERROR {e!r}"[:300])
        secs.append(round(time.time() - t, 2))
    srv.terminate()
    return m.done({"repo": repo, "load_s": load_s, "texts": texts, "secs": secs})


@app.function(image=llm_image, gpu="L40S", volumes={"/work": work}, cpu=8, memory=32768, timeout=3600, retries=0,
              secrets=AV_HF)
def llm_run(repo: str, serve_args: list, system: str, cases: list, schema: dict = None, max_tokens: int = 1500,
            temperature: float = 0.4, visual: dict = None) -> dict:
    """Serves one model with vLLM on this GPU and plays the teacher-brain cases against it one at a time (streamed),
    measuring time to first token, tokens per second and whether the answer is valid (JSON, expression, SVG)."""
    import subprocess
    import time
    import urllib.request
    import xml.dom.minidom

    m = Meter("llm", 8, 32, "L40S")
    log = open("/tmp/vllm.log", "w")
    t0 = time.time()
    srv = subprocess.Popen(["vllm", "serve", repo, "--served-model-name", "llm", "--host", "127.0.0.1", "--port",
                            "8000", *serve_args], stdout=log, stderr=subprocess.STDOUT,
                           env={**os.environ, "HF_HUB_OFFLINE": "1"})

    def tail(n=3000):
        return Path("/tmp/vllm.log").read_text(errors="replace")[-n:]

    while True:
        if srv.poll() is not None:
            return m.done({"error": "vllm exited", "log": tail(6000)})
        try:
            urllib.request.urlopen("http://127.0.0.1:8000/health", timeout=2)
            break
        except Exception:  # noqa: BLE001
            if time.time() - t0 > 1500:
                srv.kill()
                return m.done({"error": "vllm start timeout", "log": tail(6000)})
            time.sleep(3)
    load_s = round(time.time() - t0, 1)
    print("vllm ready", load_s, flush=True)

    def chat(msgs, schema=schema):
        body = {"model": "llm", "messages": msgs, "max_tokens": max_tokens, "temperature": temperature,
                "stream": True, "stream_options": {"include_usage": True}}
        if schema == "json":
            body["response_format"] = {"type": "json_object"}
        elif schema:
            body["response_format"] = {"type": "json_schema", "json_schema": {"name": "turn", "schema": schema}}
        rq = urllib.request.Request("http://127.0.0.1:8000/v1/chat/completions", json.dumps(body).encode(),
                                    {"Content-Type": "application/json"})
        t, first, say_done, txt, usage = time.time(), None, None, "", {}
        with urllib.request.urlopen(rq, timeout=600) as r:
            for line in r:
                line = line.decode().strip()
                if not line.startswith("data:") or line.endswith("[DONE]"):
                    continue
                d = json.loads(line[5:])
                usage = d.get("usage") or usage
                for c in d.get("choices", []):
                    piece = (c.get("delta") or {}).get("content") or ""
                    if piece and first is None:
                        first = time.time() - t
                    txt += piece
                    if say_done is None and '"visual"' in txt:  # the spoken part is complete here
                        say_done = time.time() - t
        return txt, first, say_done, time.time() - t, usage

    chat([{"role": "user", "content": "hi"}])  # warm-up
    out, files, exprs = [], {}, {"neutral", "enc", "praise", "curious", "focus", "empathy"}
    for c in cases:
        msgs = [{"role": "system", "content": system}] + c["messages"]
        try:
            txt, first, say_done, total, usage = chat(msgs)
        except Exception as e:  # noqa: BLE001
            out.append({"name": c["name"], "error": repr(e)[:500]})
            continue
        n = usage.get("completion_tokens", 0)
        r = {"name": c["name"], "ttft_s": round(first or -1, 3), "say_done_s": round(say_done or -1, 2),
             "total_s": round(total, 2), "tokens": n, "prompt_tokens": usage.get("prompt_tokens", 0),
             "tok_s": round(n / max(total - (first or 0), 1e-6), 1), "raw": txt}
        try:
            j = json.loads(txt)
            r["json_ok"], r["expr_ok"] = True, j.get("expr") in exprs
            svg = (j.get("visual") or {}).get("svg") if isinstance(j.get("visual"), dict) else None
            r["has_visual"] = bool(svg)
            if svg:
                try:
                    xml.dom.minidom.parseString(svg.encode())
                    r["svg_ok"] = True
                except Exception as e:  # noqa: BLE001
                    r["svg_ok"], r["svg_err"] = False, repr(e)[:200]
                files[f"llm/{c['name']}.svg"] = svg.encode()
        except Exception as e:  # noqa: BLE001
            r["json_ok"], r["json_err"] = False, repr(e)[:200]
        if visual and r.get("json_ok"):
            # the repo's method (lms-test-live avatarVisuals.ts): a second call describes the visual as a small JSON
            # shape after the answer; the page is built by code from that description
            import re
            q = re.sub(r"^\[lang=\w+\]\s*", "", c["messages"][-1]["content"])
            req = bool(re.search(visual["request_re"], q, re.I))
            pr = ("You make visual aids for an AI tutor talking with a school student.\n\n"
                  f"<student_message>{q}</student_message>\n<tutor_answer>{j.get('say', '')}</tutor_answer>\n\n"
                  + (visual["ask_requested"] if req else visual["ask_decide"])
                  + "Write it in the language of the student message.\n" + visual["format"] + "\n" + visual["rules"]
                  + ("" if req else '\nIf it does not help, reply with exactly {"kind":"none"}'))
            try:
                vt, vf, _, vtot, vu = chat([{"role": "user", "content": pr}], "json")
                r.update(question=q, requested=req, visual_raw=vt, visual_s=round(vtot, 2),
                         visual_tokens=vu.get("completion_tokens", 0), visual_prompt_tokens=vu.get("prompt_tokens", 0),
                         conversation=q + "\n" + j.get("say", ""))
            except Exception as e:  # noqa: BLE001
                r["visual_err"] = repr(e)[:300]
        out.append(r)
        print("llm", json.dumps({k: v for k, v in r.items() if k not in ("raw", "visual_raw", "conversation")}), flush=True)
    gpu = subprocess.run(["nvidia-smi", "--query-gpu=memory.used,memory.total", "--format=csv,noheader"],
                         capture_output=True, text=True).stdout.strip()
    srv.terminate()
    files["llm/answers.json"] = json.dumps(out, ensure_ascii=False, indent=1).encode()
    files["llm/vllm_tail.txt"] = tail(8000).encode()
    return m.done({"repo": repo, "load_s": load_s, "gpu_mem": gpu,
                   "cases": [{k: v for k, v in r.items() if k not in ("raw", "visual_raw", "conversation")} for r in out],
                   "files": files})


# ---- teacher-brain comparison (stage cmp): the same scripted lessons played by two models with the repo's method ----
# Python port of the pieces of lms-test-live that shape a tutor turn: grade first as JSON (deepseekTutor.ts
# GRADE_INSTRUCTION_SHORT / readGrade / answerCheck / decisionNote / replyProblems + one regeneration), the expression
# chosen by code from the verdict (liveExpressive.ts cuesForTurn), plus this branch's fusha / Egyptian / English detection.
_EG = ("مش|عايز|عايزة|عاوز|عاوزة|ازاي|إزاي|ليه|ده|دي|دول|كده|كدا|بتاع|بتاعت|ايه|إيه|عشان|علشان|دلوقتي|لسه|طب|أوي|اوي|بص|مفيش|"
       "فين|امتى|إمتى|برضه|برضو|اللي|كويس|يلا|تاني|معلش|شوية|احنا|إحنا|هنا ده|بقى كده|ممكن ت")
_EG_RE = None
_SAD = r"غبي|غبية|مش هفهم|لن أفهم|مش هعرف|زهقت|تعبت|فاشل|مستحيل|stupid|give up|i can'?t do|hopeless|dumb"
_RIGHT = {"CORRECT", "CORRECT_WITH_EQUIVALENT_FORMULATION"}
_FAIL = {"INCORRECT", "PARTIALLY_CORRECT"}
_GRADE_SHORT = (
    "GRADING ONLY - do not reply to the student. Grade the STUDENT's message above (the hidden grading line rules) and "
    "return ONLY this JSON:\n"
    '{"verdict":"CORRECT|CORRECT_WITH_EQUIVALENT_FORMULATION|PARTIALLY_CORRECT|INCORRECT|AMBIGUOUS|NOT_EVALUATED",'
    '"relevance":"ACTIVE_ITEM|OTHER_ITEM|UNRELATED|NO_ACTIVE_ITEM","next":"NEW_ITEM|SAME_ITEM|NONE",'
    '"expected":"correct answer, short","answer":"their answer","mistake":"the one exact mistake, few words"}\n'
    "Spelling, letter, unit or step errors are mistakes. Not an answer (question, greeting, new topic) = NOT_EVALUATED + "
    "NO_ACTIVE_ITEM. Leave unknown fields empty.")
# no grading call for a greeting or a clear question (lms-test-live deepseekTutor.ts nothingToGrade)
_GREETING = r"^\s*(hi|hello|hey|good (morning|afternoon|evening)|thanks|thank you|ok(ay)?|سلام|السلام عليكم|مرحبا|أهلا|اهلا|شكرا)\b[\s!.,؟?]*$"
_QSTART = (r"^\s*(what|why|how|when|where|who|which|whose|explain|define|describe|tell me|can you|could you|wait|ok give|give me)\b|"
           r"^\s*(ما|ماذا|لماذا|ليه|ازاي|إزاي|كيف|متى|امتى|أين|فين|مين|اشرح|عرف|عرّف|وضح|يعني|هو|هي|هل|طب|ممكن)\s")


def _nothing_to_grade(said, task):
    import re
    t = said.strip()
    if not task.strip() or re.search(_GREETING, t, re.I):
        return True
    if re.search(r"\bask\b|اسأل", task, re.I):
        return False
    return bool(re.search(_QSTART, t, re.I)) and len(t.split()) >= 3
_NOTE_MARK = "[NOTE FOR THE TUTOR - added by the system, not written by the student]"
_LANG_LINE = {
    "fusha": "LANGUAGE: the student speaks formal Arabic. Reply in clear Modern Standard Arabic (fusha).",
    "egyptian": "LANGUAGE: the student speaks Egyptian Arabic. Reply in natural spoken Egyptian Arabic, the way a friendly "
                "teacher in Cairo talks (مش، ده، كده، عشان، إزاي). Do not reply in formal Arabic.",
    "english": "LANGUAGE: the student speaks English. Reply in English.",
    "lesson_en": "LANGUAGE: this is an English-language lesson. Reply in simple English, whatever language the student uses. "
                 "No grammar terms (say 'with he, she or it', not 'third person'). Never say which letters or ending to add. "
                 "A task is a sentence with a gap (say 'blank') or a wrong sentence to fix: never say the finished correct "
                 "sentence as the task.",
}


def _eg_hits(text):
    import re
    global _EG_RE
    if _EG_RE is None:
        _EG_RE = re.compile(r"(?<![ء-ي])(" + _EG + r")(?![ء-ي])")
    return len(_EG_RE.findall(text))


def detect_lang(text, prev):
    """fusha / egyptian / english from the student's words; a short answer (a number, one word) keeps the last one."""
    import re
    ar = re.findall(r"[ء-ي]{2,}", text)
    la = re.findall(r"[A-Za-z]{2,}", text)
    if _eg_hits(text):
        return "egyptian"
    if len(ar) >= 3 and len(ar) >= len(la):
        return "fusha"
    if len(la) >= 2 and len(la) > len(ar):
        return "english"
    return prev


def _num(raw):
    """A number out of '7', 'س = 7', 'x=4', '5/6', '٢٤ سم'; (value, unit) or None."""
    import re
    s = raw.translate(str.maketrans("٠١٢٣٤٥٦٧٨٩", "0123456789")).strip().lower()
    s = re.sub(r"^(the answer is|answer:|it is|it's|الإجابة|الاجابة|الناتج)\s*", "", s)
    s = re.sub(r"^[a-zء-ي]\s*=\s*", "", s).rstrip(".")
    m = re.fullmatch(r"(-?\d+(?:\.\d+)?)(?:\s*/\s*(\d+(?:\.\d+)?))?\s*(%|[a-zء-ي°²³ ]+)?", s)
    if not m:
        return None
    v = float(m.group(1))
    if m.group(2):
        if float(m.group(2)) == 0:
            return None
        v /= float(m.group(2))
    unit = (m.group(3) or "").strip()
    if unit == "%":
        v, unit = v / 100, ""
    return v, unit


def _read_grade(text):
    import re
    m = re.search(r"\{[\s\S]*\}", text)
    if not m:
        return None
    try:
        j = json.loads(m.group(0))
    except Exception:  # noqa: BLE001
        return None

    def pick(allowed, v, d):
        u = str(v or "").strip().upper()
        return u if u in allowed else d

    def st(v):
        return v.strip()[:200] if isinstance(v, str) and v.strip() else ""
    return {"verdict": pick(_RIGHT | _FAIL | {"AMBIGUOUS", "NOT_EVALUATED"}, j.get("verdict"), "NOT_EVALUATED"),
            "relevance": pick({"ACTIVE_ITEM", "OTHER_ITEM", "UNRELATED", "NO_ACTIVE_ITEM"}, j.get("relevance"), "NO_ACTIVE_ITEM"),
            "next": pick({"NEW_ITEM", "SAME_ITEM", "NONE"}, j.get("next"), "NONE"),
            "expected": st(j.get("expected")), "answer": st(j.get("answer")), "mistake": st(j.get("mistake"))}


def _norm(s):
    import re
    s = s.translate(str.maketrans("٠١٢٣٤٥٦٧٨٩أإآىة", "0123456789اااية")).lower()
    s = re.sub(r"(?<!\d)[./]|[./](?!\d)", " ", s)  # a dot or slash counts only inside a number
    return " ".join(re.sub(r"[^\w./ ]+", " ", s).split())


def _reply_problems(reply, g, lang, learner, task):
    import re
    out = []
    exp = _norm(g["expected"]) if g and g.get("expected") else ""
    if g and g["next"] == "SAME_ITEM" and len(exp) >= 2 and not re.fullmatch(r"yes|no|true|false|[a-d]|in|on|at", exp):
        there = f" {exp} " in f" {_norm(learner)} " or f" {exp} " in f" {_norm(task)} "
        num = re.match(r"-?\d+(?:[./]\d+)?", exp)  # the bare number of "70 square centimetres" gives it away too
        num = num.group(0) if num and f" {num.group(0)} " not in f" {_norm(learner)} {_norm(task)} " else None
        if (f" {exp} " in f" {_norm(reply)} " and not there) or (num and f" {num} " in f" {_norm(reply)} "):
            out.append("You gave the correct answer away, but they must try again: give a hint that points at the mistake, "
                       "never the answer.")
    if g and g["next"] == "SAME_ITEM" and exp and " " not in exp:
        a = _norm(g.get("answer") or learner)
        if a and exp.startswith(a) and 1 <= len(exp) - len(a) <= 3 and f" {exp[len(a):]} " in f" {_norm(reply)} ":
            out.append("You said the missing letters. Do not name them: point to where the word changes and let them find it.")
    if g and g["next"] in ("NEW_ITEM", "SAME_ITEM"):
        tail = " ".join([x for x in reply.strip().split("\n") if x.strip()][-2:])
        if not re.search(r"[?؟]|_{2,}|…|\.\.\.|:\s*$|\b(write|try|complete|correct|answer|choose|find|work out|calculate|solve|"
                         r"say|tell me|read|fill|name|draw|explain|use|fix)\b|اكتب|حاول|أجب|اجب|اختر|احسب|أكمل|اكمل|اذكر|جرب|جرّب|قل|قول|هل",
                         tail, re.I):
            out.append("End with ONE clear task for them (a question or an instruction).")
    if len(reply.split()) > 80:
        out.append("Too long for a spoken reply: at most 60 words.")
    if re.search(r"\bI (just )?gave (you )?the answer|\bwait,|\boops\b|أعطيتك الإجابة|قلت لك الإجابة|قلتلك الإجابة", reply, re.I):
        out.append("You corrected yourself aloud. Write the reply again cleanly, with a task that does not contain its answer.")
    if lang == "lesson_en":
        if g and g["next"] == "SAME_ITEM" and re.search(
                r"\b(add|adds|adding|missing|need|needs|put|use)\b[^.?!]{0,40}\b(an? |the )?(third person |letter )?(s|es|ed|ing)\b",
                reply, re.I):
            out.append("You named the ending. Do not say which letters to add: compare with another verb (I play, he ...) and "
                       "let them find it.")
        if g and g["next"] == "NEW_ITEM" and not re.search(r"\.\.\.|…|_{2,}|\bblank\b|\bfix\b|\bcorrect (this|the)\b", reply, re.I):
            out.append("The new task must be a sentence with a gap (say 'blank') or a wrong sentence to fix.")
    letters = re.findall(r"[^\W\d_]", reply)
    ar = sum(1 for c in letters if "ء" <= c <= "ي") / max(len(letters), 1)
    if lang in ("english", "lesson_en") and ar > 0.5:
        out.append("Reply in English.")
    elif lang in ("fusha", "egyptian") and ar < 0.4:
        out.append("The student speaks Arabic: reply in Arabic.")
    elif lang == "egyptian" and _eg_hits(reply) == 0:
        out.append("Reply in spoken Egyptian Arabic, not formal Arabic.")
    elif lang == "fusha" and _eg_hits(reply) >= 2:
        out.append("Reply in Modern Standard Arabic (fusha), not in dialect.")
    if re.search(r"[*#`]|\\\(|\\frac|\$", reply):
        out.append("No Markdown or LaTeX: this is spoken aloud. Say formulas in words.")
    return out


def _tutor_cmp(chat, lc, tag):
    """Plays every script (fixed student lines) against one model. chat(msgs, max_tokens, temperature, json_mode) ->
    (text, first_token_s, total_s, usage). Returns the turns with timings, the grade, the expression and the checks."""
    import re
    import time
    out = []
    for sc in lc["scripts"]:
        hist, prev, fails, same = list(sc.get("history", [])), sc.get("lang0", "fusha"), 0, 0
        for i, tu in enumerate(sc["turns"]):
            said = tu["say"]
            lang = "lesson_en" if sc.get("lesson") == "english" else detect_lang(said, prev)
            prev = lang if lang != "lesson_en" else prev
            task = next((m["content"] for m in reversed(hist) if m["role"] == "assistant"), "")
            msgs = [{"role": "system", "content": lc["system"]}] + hist
            r = {"script": sc["name"], "turn": i, "student": said, "lang": lang, "want": tu.get("want")}
            t0 = time.time()
            try:
                g, gs = None, 0.0
                if _nothing_to_grade(said, task):
                    r["skipped_grade"] = True
                    g = {"verdict": "NOT_EVALUATED", "relevance": "NO_ACTIVE_ITEM", "next": "NONE", "expected": "",
                         "answer": "", "mistake": ""}
                else:
                    gt, _, gs, gu = chat(msgs + [{"role": "user", "content": f"{said}\n\n{_NOTE_MARK}\n{_GRADE_SHORT}"}],
                                         120, 0.0, True)
                    g = _read_grade(gt)
                    r.update(grade_raw=gt, grade_s=round(gs, 2), grade_tokens=gu.get("completion_tokens", 0))
                if g is None:
                    g = {"verdict": "NOT_EVALUATED", "relevance": "NO_ACTIVE_ITEM", "next": "NONE", "expected": "",
                         "answer": "", "mistake": ""}
                    r["grade_missing"] = True
                note_c = ""
                if g["relevance"] == "ACTIVE_ITEM" and g["verdict"] != "NOT_EVALUATED" and g["expected"]:
                    a, e = _num(g["answer"] or said), _num(g["expected"])
                    if a and e:  # numbers are compared by code, which overrides the model
                        if abs(a[0] - e[0]) > 1e-6 * max(1, abs(e[0])):
                            v, note_c = "INCORRECT", "the value they gave is wrong. Do not guess how they got it: have them redo the first step and say what they get"
                        elif e[1] and not a[1]:
                            v, note_c = "PARTIALLY_CORRECT", f"the number is right but the unit ({e[1]}) is missing"
                        else:
                            v = "CORRECT"
                        if v != g["verdict"] and not (v == "CORRECT" and g["verdict"] in _RIGHT):
                            r["code_override"] = f"{g['verdict']}->{v}"
                            g["verdict"] = v
                            g["next"] = ("NEW_ITEM" if g["next"] == "SAME_ITEM" else g["next"]) if v == "CORRECT" else \
                                ("SAME_ITEM" if g["next"] == "NEW_ITEM" else g["next"])
                graded = g["verdict"] != "NOT_EVALUATED" and g["relevance"] != "NO_ACTIVE_ITEM"
                real = not re.search(r"[?؟]|مش عارف|لا أعرف|لا اعرف|مش فاهم|don'?t (know|get|understand)", said, re.I)
                asked = graded and g["verdict"] in _FAIL and not real
                if asked:  # a question or "I don't understand" is never told "wrong": answer it, then back to the task
                    graded, r["asked"] = False, True
                    g["verdict"], g["next"] = "NOT_EVALUATED", "SAME_ITEM"
                elif graded and g["verdict"] in _FAIL:
                    fails += 1
                elif graded:
                    fails = 0
                stuck = fails >= 2 and graded
                if stuck and g["verdict"] == "INCORRECT" and g["next"] == "SAME_ITEM":
                    g["next"], r["released"], fails = "NEW_ITEM", True, 0  # research: release the answer after two misses
                lines = ["THE GRADING IS ALREADY DONE (follow it; do NOT write the hidden [[assess]] line, write only the "
                         "visible reply). These notes are for you only: never repeat their wording, speak naturally as a "
                         "teacher:"]
                if not graded:
                    lines.append("- Their last message is not an answer to a task: respond to what they said.")
                else:
                    lines.append("- Their answer is " + ("RIGHT" if g["verdict"] in _RIGHT else "PARTLY RIGHT" if
                                 g["verdict"] == "PARTIALLY_CORRECT" else "WRONG" if g["verdict"] == "INCORRECT" else
                                 "UNCLEAR") + ".")
                mistake = note_c or g["mistake"]
                if mistake and graded and g["verdict"] not in _RIGHT:
                    lines.append(f"- The exact mistake (name THIS one, nothing else): {mistake}.")
                if same >= 1 and g["next"] == "SAME_ITEM":
                    lines.append("- They are still on the same task. Do not repeat your last hint: give a new, smaller hint "
                                 "about its first step. An answer to the whole task still counts.")
                if asked:
                    lines.append("- They asked about the task instead of answering. Do not call anything wrong: answer their "
                                 "question simply and kindly first, then invite them to try the task again.")
                same = same + 1 if g["next"] == "SAME_ITEM" else 0
                if not graded and g["next"] != "SAME_ITEM":
                    lines.append("- If you explain an idea, close the explanation with one short sentence that sums it up, then "
                                 "ask one check question that makes them apply the idea or say why (not yes/no). Its answer "
                                 "must not appear anywhere in your reply.")
                if g["expected"]:
                    if r.get("released"):
                        lines.append(f"- They missed twice. The correct answer is \"{g['expected']}\": now show how to reach it "
                                     "in two or three short steps, then say the rule in one sentence.")
                    elif g["next"] == "SAME_ITEM":
                        lines.append(f"- The correct answer is \"{g['expected']}\". Do NOT say it or spell it out: they must "
                                     "try again. Give a hint that points at the mistake, without the missing word, letters or number.")
                    else:
                        lines.append(f"- The correct answer is \"{g['expected']}\".")
                if graded and g["verdict"] in _RIGHT:
                    lines.append("- After the praise, say in one short sentence the rule or idea they just used.")
                lines.append("- End with ONE new task. Its wording must not contain its own answer." if g["next"] == "NEW_ITEM" else
                             "- End by asking them to try the same task again." if g["next"] == "SAME_ITEM" else
                             "- End with one short question or task only if it fits.")
                sad = bool(re.search(_SAD, said, re.I))
                if sad:
                    lines.append("- The student sounds discouraged: first one warm sentence that shows you understand, then one "
                                 "very small easy step.")
                if graded and g["verdict"] in _FAIL:
                    lines.append("- Open with a short warm phrase (say 'close' only if it really is close), then say plainly, "
                                 "once, that it is not right yet.")
                lines.append("- At most 60 words.")
                note = _LANG_LINE[lang] + "\n\n" + "\n".join(lines)

                def write(extra=""):
                    n = note + (f"\n\nYOUR LAST DRAFT WAS REJECTED. Fix this and change nothing else:\n{extra}" if extra else "")
                    return chat(msgs + [{"role": "user", "content": f"{said}\n\n{_NOTE_MARK}\n{n}"}],
                                lc.get("max_tokens", 400), lc.get("temperature", 0.3), False)
                txt, first, tot, u = write()
                txt = re.sub(r"^\s*\[\[assess\b[^\]]*\]\]\s*", "", txt).strip()
                probs = _reply_problems(txt, g if graded else None, lang, said, task)
                r.update(first_s=round(first or -1, 2), reply_s=round(tot, 2), reply_tokens=u.get("completion_tokens", 0),
                         prompt_tokens=u.get("prompt_tokens", 0),
                         tok_s=round(u.get("completion_tokens", 0) / max(tot - (first or 0), 1e-6), 1),
                         to_first_word_s=round(gs + (first or 0), 2), draft_problems=probs)
                if probs:
                    r["draft"] = txt
                    txt2, _, tot2, _ = write("\n".join("- " + p for p in probs))
                    txt2 = re.sub(r"^\s*\[\[assess\b[^\]]*\]\]\s*", "", txt2).strip()
                    r.update(regen_s=round(tot2, 2), final_problems=_reply_problems(txt2, g if graded else None, lang, said, task))
                    txt = txt2
                asks = bool(re.search(r"[?؟]", txt))
                expr = (["empathy", "enc"] if sad or stuck else
                        ["praise"] + (["curious"] if g["next"] == "NEW_ITEM" else []) if graded and g["verdict"] in _RIGHT else
                        ["enc"] if graded and g["verdict"] in _FAIL else ["curious"] if g["next"] == "NEW_ITEM" or asks
                        else ["neutral"])
                r.update(grade=g, expr=expr, reply=txt, words=len(txt.split()), turn_s=round(time.time() - t0, 2),
                         verdict_ok=(None if not tu.get("want") else g["verdict"] in tu["want"].split("|")))
            except Exception as e:  # noqa: BLE001
                r["error"] = repr(e)[:600]
                txt = ""
            out.append(r)
            print("cmp", tag, json.dumps({k: v for k, v in r.items() if k not in ("grade_raw", "draft")},
                                         ensure_ascii=False)[:1500], flush=True)
            hist += [{"role": "user", "content": said}, {"role": "assistant", "content": txt or "..."}]
    return out


def _sse_chat(url, headers, body, timeout=900):
    """One streamed chat completion: (text, first-token seconds, total seconds, usage)."""
    import time
    import urllib.request
    rq = urllib.request.Request(url, json.dumps({**body, "stream": True, "stream_options": {"include_usage": True}}).encode(),
                                {"Content-Type": "application/json", **headers})
    t, first, txt, usage = time.time(), None, "", {}
    with urllib.request.urlopen(rq, timeout=timeout) as r:
        for line in r:
            line = line.decode().strip()
            if not line.startswith("data:") or line.endswith("[DONE]"):
                continue
            d = json.loads(line[5:])
            usage = d.get("usage") or usage
            for c in d.get("choices", []):
                piece = (c.get("delta") or {}).get("content") or ""
                if piece and first is None:
                    first = time.time() - t
                txt += piece
    return txt, first, time.time() - t, usage


def ext_chat_maker(base, model, key):
    """Chat with an outside OpenAI-compatible server the way lms-test-live's llmProvider.ts does: Bearer key (or the key
    split into Modal-Key / Modal-Secret when refused), reasoning switched off in the spelling the server accepts."""
    import urllib.error
    st = {"auth": 0, "mode": 0}
    modes = [{"reasoning_effort": "none"}, {"chat_template_kwargs": {"thinking": False, "enable_thinking": False}}, {}]

    def chat(msgs, max_tokens, temperature, json_mode):
        while True:
            dot = key.find(".")
            hd = {"Authorization": f"Bearer {key}"} if st["auth"] == 0 or dot <= 0 else \
                {"Modal-Key": key[:dot], "Modal-Secret": key[dot + 1:]}
            body = {"model": model, "messages": msgs, "max_tokens": max_tokens, "temperature": temperature, **modes[st["mode"]]}
            if json_mode:
                body["response_format"] = {"type": "json_object"}
            try:
                return _sse_chat(base.rstrip("/") + "/chat/completions", hd, body)
            except urllib.error.HTTPError as e:
                if e.code in (401, 403) and st["auth"] == 0 and dot > 0:
                    st["auth"] = 1
                elif e.code == 400 and st["mode"] < len(modes) - 1:
                    st["mode"] += 1
                else:
                    raise RuntimeError(f"HTTP {e.code}: {e.read()[:300]!r}") from None
    chat.state = st
    return chat


@app.function(image=llm_image, gpu="L40S", volumes={"/work": work}, cpu=8, memory=32768, timeout=3600, retries=0,
              secrets=AV_HF)
def cmp_run(repo: str, serve_args: list, lc: dict, tag: str) -> dict:
    """Serves one model with vLLM on this GPU and plays the comparison scripts against it."""
    import subprocess
    import time
    import urllib.request

    m = Meter("cmp", 8, 32, "L40S")
    log = open("/tmp/vllm.log", "w")
    t0 = time.time()
    srv = subprocess.Popen(["vllm", "serve", repo, "--served-model-name", "llm", "--host", "127.0.0.1", "--port",
                            "8000", *serve_args], stdout=log, stderr=subprocess.STDOUT,
                           env={**os.environ, "HF_HUB_OFFLINE": "1"})
    while True:
        if srv.poll() is not None:
            return m.done({"error": "vllm exited", "log": Path("/tmp/vllm.log").read_text(errors="replace")[-6000:]})
        try:
            urllib.request.urlopen("http://127.0.0.1:8000/health", timeout=2)
            break
        except Exception:  # noqa: BLE001
            if time.time() - t0 > 1500:
                srv.kill()
                return m.done({"error": "vllm start timeout"})
            time.sleep(3)
    load_s = round(time.time() - t0, 1)

    def chat(msgs, max_tokens, temperature, json_mode):
        body = {"model": "llm", "messages": msgs, "max_tokens": max_tokens, "temperature": temperature}
        if json_mode:
            body["response_format"] = {"type": "json_object"}
        return _sse_chat("http://127.0.0.1:8000/v1/chat/completions", {}, body)

    chat([{"role": "user", "content": "hi"}], 8, 0.0, False)  # warm-up
    turns = _tutor_cmp(chat, lc, tag)
    srv.terminate()
    return m.done({"repo": repo, "load_s": load_s, "turns": turns})


@app.function(image=tts_image, gpu="L4", volumes={"/work": work}, cpu=4, memory=16384, timeout=1800, retries=0)
def tts_run(ref: str, ref_t: list, jobs: list, sets: dict) -> dict:
    """Speech in the teacher's voice (cloned from a few seconds of ref) with different delivery per job, then joined
    into one 16 kHz file per set with 0.4 s gaps. Returns where each segment sits in its set."""
    import subprocess
    import time

    import numpy as np
    import soundfile as sf
    import torch
    from chatterbox.mtl_tts import ChatterboxMultilingualTTS

    m = Meter("tts", 4, 16, "L4")
    out = Path("/work/tts")
    out.mkdir(parents=True, exist_ok=True)
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-ss", str(ref_t[0]), "-t", str(ref_t[1]), "-i", ref,
                    "-ac", "1", "/tmp/ref.wav"], check=True)
    t = time.time()
    model = ChatterboxMultilingualTTS.from_pretrained(device="cuda")
    load_s, segs, info = round(time.time() - t, 1), {}, {}
    for j in jobs:
        torch.manual_seed(j.get("seed", 0))
        t = time.time()
        w = model.generate(j["text"], language_id=j["lang"], audio_prompt_path="/tmp/ref.wav",
                           exaggeration=j.get("exag", 0.5), cfg_weight=j.get("cfg", 0.5),
                           temperature=j.get("temp", 0.8))
        w = w.squeeze().detach().cpu().numpy().astype(np.float32)
        segs[j["name"]] = w
        info[j["name"]] = {"secs": round(len(w) / model.sr, 2), "gen_s": round(time.time() - t, 1)}
        print("tts", j["name"], info[j["name"]], flush=True)
    files, res = {}, {}
    gap = np.zeros(int(0.4 * model.sr), np.float32)
    for name, names in sets.items():
        parts, tl, pos = [gap], [], 0.4
        for n in names:
            parts += [segs[n], gap]
            tl.append([n, round(pos, 2), round(pos + len(segs[n]) / model.sr, 2)])
            pos += len(segs[n]) / model.sr + 0.4
        sf.write(f"/tmp/{name}.wav", np.concatenate(parts), model.sr)
        dst = out / f"{name}.wav"
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", f"/tmp/{name}.wav", "-ar", "16000", "-ac", "1",
                        str(dst)], check=True)
        files[f"tts/{name}.wav"] = dst.read_bytes()
        res[name] = {"path": str(dst), "secs": round(pos, 2), "timeline": tl}
    work.commit()
    return m.done({"load_s": load_s, "segments": info, "sets": res, "sr": model.sr,
                   "vram_gb": round(torch.cuda.max_memory_allocated() / 2**30, 2), "files": files})


@app.function(image=post_image, gpu="L4", volumes={"/work": work}, cpu=8, memory=32768, timeout=1800, retries=0)
def post_run(tag: str, src: str, scale_to: int = 1152, sr_kind: str = "general", grain: float = 0.0,
             interp: bool = True) -> dict:
    """Live post-processing test on a finished video: RIFE x2 frames, then Real-ESRGAN compact x4 scaled to scale_to.
    Times each step on the GPU alone (frames already on the card), which is what a live pipeline would pay."""
    import statistics
    import subprocess
    import urllib.request

    import numpy as np
    import torch
    import torch.nn.functional as F
    from ccvfi import AutoModel, ConfigType
    from spandrel import ModelLoader

    gpu_name = subprocess.run(["nvidia-smi", "--query-gpu=name", "--format=csv,noheader"], capture_output=True,
                              text=True).stdout.strip()
    gk = next((k for k in ("H200", "H100", "L40S", "A10G", "L4", "T4") if k in gpu_name), "L4")
    m = Meter(f"post_{tag}", 8, 32, gk)
    wd = Path("/work/post")
    wd.mkdir(parents=True, exist_ok=True)
    urls = {"general": "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-general-x4v3.pth",
            "wdn": "https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-general-wdn-x4v3.pth",
            "span2": "https://github.com/Phhofm/models/releases/download/2xNomosUni_span_multijpg/"
                     "2xNomosUni_span_multijpg.pth"}

    def weight(k):
        f = wd / urls[k].rsplit("/", 1)[1]
        if not f.exists():
            urllib.request.urlretrieve(urls[k], f)
        return f
    pr = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=r_frame_rate",
                         "-of", "csv=p=0", src], capture_output=True, text=True, check=True)
    a, b = pr.stdout.strip().split("/")
    fps = float(a) / float(b)
    frames = read_mp4(src)
    n, h, w = frames.shape[:3]
    dev = torch.device("cuda")
    rife = AutoModel.from_pretrained(pretrained_model_name=ConfigType.RIFE_IFNet_v426_heavy, device=dev, fp16=True,
                                     model_dir=str(wd))
    if sr_kind == "dni":  # the authors' texture control: half general, half "wdn" (weak denoise) weights
        a_, b_ = (torch.load(weight(k), map_location="cpu")["params"] for k in ("general", "wdn"))
        sr = ModelLoader().load_from_state_dict({k: 0.5 * a_[k] + 0.5 * b_[k] for k in a_})
    else:
        sr = ModelLoader().load_from_file(str(weight(sr_kind)))
    sr.model.half().to(dev).eval()

    def gpu(f):  # uint8 HWC RGB -> 1x3xHxW half in [0, 1]
        return torch.from_numpy(f).to(dev).permute(2, 0, 1).unsqueeze(0).half() / 255.0

    def cpu(t):
        return (t[0].float().clamp(0, 1) * 255).round().byte().permute(1, 2, 0).cpu().numpy()

    def timed(fn, *a):
        torch.cuda.synchronize()
        t = time.time()
        o = fn(*a)
        torch.cuda.synchronize()
        return o, (time.time() - t) * 1000

    def mid(x0, x1):
        return rife.inference(torch.stack([x0, x1], dim=1), timestep=0.5, scale=1.0).clamp(0, 1)

    def up(x):
        y = sr.model(x)
        y = F.interpolate(y.float(), size=(scale_to * h // w, scale_to), mode="area") if y.shape[-1] != scale_to else y.float()
        if grain:  # fine luminance grain, new every frame (like camera noise)
            y = y + torch.randn(1, 1, *y.shape[-2:], device=y.device) * grain
        return y

    up16, up32, t_rife, t_sr = [], [], [], []
    with torch.inference_mode():
        prev = None
        for i in range(n):
            x = gpu(frames[i])
            if prev is not None and interp:
                mi, ms = timed(mid, prev, x)
                t_rife.append(ms)
                y, ms = timed(up, mi)
                t_sr.append(ms)
                up32.append(cpu(y))
            y, ms = timed(up, x)
            t_sr.append(ms)
            f = cpu(y)
            up16.append(f)
            up32.append(f)
            prev = x
    up32.append(up16[-1])  # keep the length exactly 2n

    def st(v):
        v = v[10:] if len(v) > 20 else v  # skip the cold start
        return {"p50": round(statistics.median(v), 1), "p95": round(sorted(v)[int(len(v) * 0.95)], 1),
                "max": round(max(v), 1)}

    WHOLE.mkdir(parents=True, exist_ok=True)
    files, outs = {}, {}
    for name, fr, r in ((f"post_{tag}_up16", up16, fps), (f"post_{tag}_up32", up32, fps * 2))[:2 if interp else 1]:
        silent, final = f"/tmp/{name}.mp4", WHOLE / f"{name}.mp4"
        write_mp4(silent, fr, r, crf=14)
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", silent, "-i", src, "-map", "0:v", "-map", "1:a?",
                        "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-shortest", str(final)], check=True)
        files[f"whole/{name}.mp4"] = final.read_bytes()
        outs[name] = str(final)
    work.commit()
    rs, ss = st(t_rife or [0.0]), st(t_sr)
    per_s = fps * rs["p50"] + 2 * fps * ss["p50"]  # GPU ms spent per 1 s of live video (x2 frames, all upscaled)
    return m.done({"tag": tag, "gpu": gpu_name, "src": src, "in": [w, h, round(fps, 2), int(n)],
                   "out": [scale_to, scale_to * h // w, round(fps * 2, 2)], "rife_ms": rs, "sr_ms": ss,
                   "gpu_ms_per_video_s": round(per_s), "gpu_load": round(per_s / 1000, 2),
                   "vram_gb": round(torch.cuda.max_memory_allocated() / 1e9, 2), "sr": sr_kind, "grain": grain,
                   "videos": outs, "files": files})


@app.function(image=lp_image, volumes={"/work": work}, cpu=2, memory=4096, timeout=600)
def vol_get(paths: dict, max_mb: float = 40) -> dict:
    """CPU: small files from the volume as bytes {artifact name: volume path} (skips missing / too big)."""
    out = {}
    for name, p in paths.items():
        f = Path(p)
        if f.exists() and f.stat().st_size <= max_mb * 1e6:
            out[name] = f.read_bytes()
    return out


@app.function(image=lp_image, volumes={"/work": work}, cpu=4, memory=8192, timeout=900)
def vol_cut(cuts: list) -> dict:
    """CPU: cut pieces of videos on the volume (re-encoded, with audio) to /work/whole/cut_<name>.mp4."""
    import subprocess

    out = {}
    for c in cuts:
        dst = WHOLE / f"cut_{c['name']}.mp4"
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-ss", str(c["t0"]), "-i", c["src"], "-t", str(c["secs"]),
                        "-c:v", "libx264", "-crf", "12", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", str(dst)],
                       check=True)
        out[f"cut_{c['name']}"] = str(dst)
    work.commit()
    return out


@app.function(image=lp_image, gpu="L4", volumes={"/work": work, "/sync": syncvol}, cpu=8, memory=32768,
              timeout=1800, retries=0, scaledown_window=2)
def whole_score(videos: dict, start: str) -> dict:
    """Same numbers as the realism test, for a generated whole-person video (no source clip: head-turn range and
    jitter only), plus a strip of full frames and face close-ups."""
    import numpy as np
    from PIL import Image, ImageDraw

    sys.path.insert(0, "/root")
    from hyb import heads, lips
    from hyb import realism as rz

    m = Meter("whole_score", 8, 32, "L4")
    ident = heads.Identity()
    st = np.asarray(Image.open(start).convert("RGB"))
    e0 = ident.embed(st, heads.landmarks_video([st])[0])
    res, files = {}, {}
    for tag, vp in videos.items():
        o = read_mp4(vp)
        H, W = o.shape[1:3]
        boxes, _ = lips.track_boxes(o)
        lm = heads.landmarks_video(o)
        p = rz.poses(lm, W, H)
        cp = Path(f"/tmp/{tag}_close.mp4")
        # the sync scorer needs 25 fps: write at the video's own rate, then resample (16 fps AURA 1.3B videos were
        # being written as 25 fps before 4 Dec, i.e. sped up against the audio, so their sync numbers were wrong)
        import subprocess
        fr = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=r_frame_rate",
                             "-of", "csv=p=0", str(vp)], capture_output=True, text=True).stdout.strip().split("/")
        fps = float(fr[0]) / float(fr[1]) if len(fr) == 2 and float(fr[1]) else 25.0
        if abs(fps - 25) < 0.01:
            write_mp4(cp, _closeup(o, boxes), 25, crf=14, audio=vp)
        else:
            raw = Path(f"/tmp/{tag}_close_raw.mp4")
            write_mp4(raw, _closeup(o, boxes), fps, crf=12, audio=vp)
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(raw), "-vf", "fps=25", "-c:v", "libx264",
                            "-crf", "14", "-pix_fmt", "yuv420p", "-c:a", "copy", str(cp)], check=True)
        sc = _score({cp.name: cp})[cp.name]
        sims = [float(ident.embed(o[i], lm[i]) @ e0) for i in range(0, len(o), 10) if lm[i] is not None]
        res[tag] = {"sync": sc.get("conf_at0_seg"), "offset": sc.get("offset"), "frames": int(len(o)), "fps": round(fps, 2),
                    "size": [W, H], "id_cos_mean": round(float(np.mean(sims)), 3) if sims else None,
                    "face_found": round(sum(1 for x in lm if x is not None) / max(1, len(lm)), 3),
                    **({"sync_error": sc["error"]} if sc.get("error") else {}), "pose": rz.pose_report(p)}
        files[f"whole/{tag}_close.mp4"] = cp.read_bytes()
        idx = np.linspace(5, len(o) - 5, 6).round().astype(int)
        full = np.concatenate([np.asarray(Image.fromarray(o[i]).resize((320, int(320 * H / W)))) for i in idx], 1)
        cl = np.concatenate(list(_closeup(o[idx], boxes[idx], size=200)), 1)
        sh = Image.new("RGB", (max(full.shape[1], cl.shape[1]), full.shape[0] + 200), "white")
        sh.paste(Image.fromarray(full), (0, 0))
        sh.paste(Image.fromarray(cl), (0, full.shape[0]))
        ImageDraw.Draw(sh).text((4, 4), tag, fill=(255, 0, 0))
        files[f"whole/strip_{tag}.jpg"] = _jpg(sh, 88)
        _log(f"whole {tag}: {json.dumps(res[tag])}")
    return m.done({"results": res, "files": files})


# ------------------------------------------------------------------------------------------------ waist-up + AVTR-1
# 5 Dec (owner: "do it and show me a demo, not live"): the AVTR-1 face on a waist-up teacher whose hands and body move.
# Start frame from the REAL photo (head / neck / shoulders kept, the rest inpainted, sharpness matched), Wan A14B
# Lightning body clips that start and end on it (FLF), AVTR-1 retargeted onto each clip frame's own face.
AB = Path("/work/avbody")


@app.function(image=gen_image, gpu="H100", volumes={"/work": work}, cpu=8, memory=65536, timeout=1800,
              scaledown_window=2, retries=0)
def ab_frame_fn(cfg: dict) -> dict:
    import numpy as np
    import torch
    from PIL import Image, ImageDraw
    from scipy.ndimage import binary_erosion

    sys.path.insert(0, "/root")
    from hyb import avbody as ab
    from hyb.matte import Matter

    m = Meter("ab_frame", 8, 64, "H100")
    d = AB / "frame"
    d.mkdir(parents=True, exist_ok=True)
    por = np.asarray(Image.open("/root/inputs/teacher_m2_portrait.jpg").convert("RGB"))
    matter = Matter()
    pre, known, alpha, wc, rect, sig = ab.place(por, matter(por)[0])
    inp, keep = ab.masks(rect)
    if cfg.get("prefill") == "ext":  # an empty wall area stays empty in Qwen's hands: give it a crude body to redraw
        pre = ab.extend_body(pre, alpha, rect)
    log = {"rect": rect, "grain_sigma": round(sig, 2), "scale": ab.S, "window_x0": ab.X0,
           "photo_native": ab.sharp_report(por)}
    _log(f"placed: {log}")
    pre_img = Image.fromarray(pre.round().clip(0, 255).astype(np.uint8))
    files = {"avbody/frame/prefill.png": _png(pre_img),
             "avbody/frame/inpaint_mask.png": _png(Image.fromarray((inp * 255).astype(np.uint8)))}
    from diffusers import QwenImageEditInpaintPipeline, QwenImageEditPlusPipeline

    _log("loading Qwen-Image-Edit-2511")
    pipe = QwenImageEditPlusPipeline.from_pretrained(QWEN_EDIT[0], revision=QWEN_EDIT[1],
                                                     torch_dtype=torch.bfloat16).to("cuda")
    inpaint = None
    try:
        inpaint = QwenImageEditInpaintPipeline(**pipe.components)
    except Exception as e:  # noqa: BLE001
        log["inpaint_error"] = repr(e)[:400]
    mask_img = Image.fromarray((inp * 255).astype(np.uint8))
    cands, raws, finals = [], [], []
    for j in cfg["edits"]:
        for seed in j["seeds"]:
            name = f"{j['name']}_s{seed}"
            t = time.time()
            g = torch.Generator("cuda").manual_seed(seed)
            kw = dict(prompt=j["prompt"], negative_prompt=j.get("negative", " "), true_cfg_scale=j.get("cfg", 4.0),
                      num_inference_steps=j.get("steps", 40), height=ab.WS, width=ab.WS, generator=g)
            try:
                if j["mode"] == "inpaint":
                    if inpaint is None:
                        raise RuntimeError("no inpaint pipeline")
                    out = inpaint(image=pre_img, mask_image=mask_img, strength=j.get("strength", 1.0), **kw).images[0]
                else:
                    out = pipe(image=[pre_img], **kw).images[0]
            except Exception as e:  # noqa: BLE001
                log.setdefault("errors", {})[name] = repr(e)[:600]
                _log(f"edit {name} failed: {e!r}"[:600])
                continue
            out = out.convert("RGB").resize((ab.WS, ab.WS), Image.LANCZOS)
            raw = np.asarray(out, np.float32)
            known_mad = float(np.abs(raw - pre)[keep > 0.99].mean())
            comb = pre * keep[..., None] + raw * (1 - keep[..., None])
            gen = 1 - keep
            before = ab.sharp_report(comb.astype(np.uint8), gen)
            final, steps = ab.match_sharp(comb, gen, sig, cfg.get("target_ratio", 2.0))
            after = ab.sharp_report(final, gen)
            fa = matter(final)[0]
            wall = binary_erosion(fa < 5, iterations=16)
            c2 = ab.wall_fit(final.astype(np.float32), wall)
            pl = ab.plate(c2, sig)
            f1080 = ab.Composer(pl)(final)
            Image.fromarray(final).save(d / f"{name}.png")
            (d / f"{name}_plate.json").write_text(json.dumps({"c": c2.tolist(), "sigma": sig}))
            files[f"avbody/frame/{name}_1080.png"] = _png(Image.fromarray(f1080))
            files[f"avbody/frame/{name}_raw.jpg"] = _jpg(out, 92)
            r = {"name": name, "mode": j["mode"], "s": round(time.time() - t, 1), "known_mad": round(known_mad, 2),
                 "before": before, "after": after, "steps": steps}
            cands.append(r)
            raws.append((name, out))
            finals.append((name, Image.fromarray(f1080)))
            _log(f"edit {json.dumps(r)}")
    # sheet: prefill + raw edits (top), the 1080p frames (middle), seam close-ups (bottom)
    tw = 360
    cols = [("prefill", pre_img)] + raws
    sheet = Image.new("RGB", (tw * max(len(cols), 1), tw + 203 + 260), "white")
    for k, (n, im) in enumerate(cols):
        sheet.paste(im.resize((tw, tw), Image.LANCZOS), (k * tw, 0))
        ImageDraw.Draw(sheet).text((k * tw + 4, 4), n, fill=(255, 0, 0))
    for k, (n, im) in enumerate(finals):
        sheet.paste(im.resize((tw, 203), Image.LANCZOS), ((k + 1) * tw, tw))
        x0 = ab.X0 + rect[0] - 60
        y0 = rect[3] - 160
        sheet.paste(im.crop((x0, y0, x0 + 700, y0 + 500)).resize((tw, 260), Image.LANCZOS), ((k + 1) * tw, tw + 203))
    files["avbody/frame/sheet.jpg"] = _jpg(sheet, 90)
    (d / "frame.json").write_text(json.dumps({"log": log, "cands": cands}, default=str))
    work.commit()
    return m.done({"files": files, "log": log, "cands": cands})


@app.function(image=gen_image, volumes={"/work": work}, cpu=4, memory=16384, timeout=900)
def ab_prep(cfg: dict, root: str = "/work/avbody") -> dict:
    """CPU: the chosen start frame + its wall plate, and the demo audio (16 kHz mono) with the per-sentence expression
    timeline taken from the TTS / word timings (no silence detection)."""
    import subprocess

    import numpy as np
    from PIL import Image

    sys.path.insert(0, "/root")
    from hyb import avbody as ab

    m = Meter("ab_prep", 4, 16)
    R = Path(root)
    pick = cfg["pick"]
    R.mkdir(parents=True, exist_ok=True)
    if pick in ("inputs", "inputs_v2"):  # made on CPU by tools/avbody_start(_v2).py
        sfx = "_v2" if pick == "inputs_v2" else ""
        Image.open(f"/root/inputs/avbody_start{sfx}.png").convert("RGB").save(R / "start.png")
        pj = json.loads(Path(f"/root/inputs/avbody_start{sfx}_plate.json").read_text())
    else:
        Image.open(R / "frame" / f"{pick}.png").save(R / "start.png")
        pj = json.loads((R / "frame" / f"{pick}_plate.json").read_text())
    Image.fromarray(ab.plate(np.array(pj["c"]), pj["sigma"]).round().astype(np.uint8)).save(R / "plate.png")

    def pcm(src, t0, t1):
        cmd = ["ffmpeg", "-v", "error", "-ss", str(t0)] + (["-to", str(t1)] if t1 else []) + [
            "-i", src, "-ac", "1", "-ar", "16000", "-f", "f32le", "-"]
        return np.frombuffer(subprocess.run(cmd, capture_output=True, check=True).stdout, np.float32)

    parts, sents, pos, srcs = [], [], 0.0, []
    gap = np.zeros(int(cfg.get("gap", 0.3) * 16000), np.float32)
    for k, p in enumerate(cfg["audio"]):
        a = pcm(p["src"], p.get("t0", 0.0), p.get("t1"))
        full = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0",
                                     p["src"]], capture_output=True, text=True).stdout.strip() or 0)
        srcs.append({"src": p["src"], "src_secs": round(full, 2), "used": [p.get("t0", 0.0), p.get("t1")],
                     "at": round(pos, 2)})
        if k:
            parts.append(gap)
            pos += len(gap) / 16000
        for s0, s1, pre in p["sentences"]:
            sents.append([round(pos + s0 - p.get("t0", 0.0), 2), round(pos + s1 - p.get("t0", 0.0), 2), pre])
        parts.append(a)
        pos += len(a) / 16000
    a = np.concatenate(parts)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", "16000", "-ac", "1", "-i", "-",
                    str(R / "demo.wav")], input=a.tobytes(), check=True)
    tl = [[0.0 if i == 0 else round(max(0.0, s[0] - 0.15), 2), s[2]] for i, s in enumerate(sents)]
    info = {"secs": round(len(a) / 16000, 2), "n_frames": int(np.ceil(len(a) / 16000 * 25)), "sentences": sents,
            "tl": tl, "sources": srcs, "start": pick,
            "have_clips": sorted(p.stem for p in (R / "clips").glob("*.mp4")) if (R / "clips").exists() else []}
    (R / "demo.json").write_text(json.dumps(info))
    work.commit()
    return m.done({**info, "files": {"avbody/demo.wav": (R / "demo.wav").read_bytes()}})


@app.function(image=gen_image, gpu="L4", volumes={"/work": work}, cpu=8, memory=65536, timeout=2400,
              scaledown_window=2, retries=0)
def ab_chain(seq: list, n_total: int, root: str = "/work/avbody") -> dict:
    """Clip chain on the window: speed 0.9-1.1 (RAFT retime), hold-frame morph joins; + the clip contact sheet."""
    import numpy as np
    from PIL import Image, ImageDraw

    sys.path.insert(0, "/root")
    from hyb import avbody as ab
    from hyb.wan import retime

    m = Meter("ab_chain", 8, 64, "L4")
    R = Path(root)
    names = sorted({c for c, _ in seq} | {p.stem for p in (R / "clips").glob("*.mp4")})
    clips = {n: read_mp4(R / "clips" / f"{n}.mp4") for n in names}
    out, segs, rep = ab.chain({n: clips[n] for n in {c for c, _ in seq}}, [tuple(x) for x in seq], n_total, retime)
    write_mp4(R / "body_win.mp4", out, 25, crf=12, audio=str(R / "demo.wav"), preset="slow")
    work.commit()
    tw = 272
    th = int(round(tw * out.shape[1] / out.shape[2]))
    sheet = Image.new("RGB", (tw * 6 + 150, th * len(names)), "white")
    for r, n in enumerate(names):
        idx = np.linspace(0, len(clips[n]) - 1, 6).round().astype(int)
        ImageDraw.Draw(sheet).text((6, r * th + th // 2), f"{n}\n{len(clips[n])} fr", fill=(0, 0, 0))
        for k, i in enumerate(idx):
            sheet.paste(Image.fromarray(clips[n][i]).resize((tw, th), Image.LANCZOS), (150 + k * tw, r * th))
    small = Path("/tmp/body_small.mp4")
    write_mp4(small, out[:, ::2, ::2], 25, crf=24, audio=str(R / "demo.wav"))
    info = {"segments": segs, **rep, "repetition": ab.repetition(segs), "frames": int(len(out))}
    (R / "chain.json").write_text(json.dumps(info))
    work.commit()
    return m.done({**info, "files": {"avbody/contact_sheet.jpg": _jpg(sheet, 88),
                                     "avbody/body_chain_small.mp4": small.read_bytes()}})


AVB_RUNNER = r"""
# AVTR-1 retargeted onto the body clip's OWN face, frame by frame. Every clip frame is the LivePortrait source (its
# own keypoints, head rotation, appearance features and crop); AVTR-1 (driven by the audio, conditioned on the start
# frame) gives the 39 expression coordinates it predicts (LIPSYNC_COORDS: lips, jaw, eyes, brows); their change
# against AVTR-1's own silent neutral is added to the frame's own expression, plus the expression preset offset of
# the sentence. Rotation, translation and scale stay the frame's, so the head keeps the clip's motion.
import json, sys, time
from pathlib import Path
import cv2, imageio_ffmpeg, numpy as np, soundfile as sf, soxr, torch
from kornia.geometry.conversions import convert_affinematrix_to_homography
from kornia.geometry.transform.imgwarp import normalize_homography
from avtr1_renderer.pipeline import Pipeline
from avtr1_renderer.types import Chunk, RenderOptions
from avtr1_renderer.avatar_loader import Avatar, AvatarLoader, _img_crop_to_bchw256, _kornia_warp_affine
from avtr1_renderer.avtr1_artifact_manager import get_artifact_manager
from avtr1_renderer.components.liveportrait.motion_extractor import extract_motion
from avtr1_renderer.components.liveportrait.motion_stitch import _transform_source
from avtr1_renderer.components.putback import putback_chunk
from avtr1_renderer.constants import LIPSYNC_COORDS
from avtr1_renderer.models.appearance_extractor import AEInput
from avtr1_renderer.models.decoder import DecoderInput, DecoderOutput
from avtr1_renderer.models.stitch import StitchInput
from avtr1_renderer.models.warp import WarpInput

cfg = json.loads(Path(sys.argv[1]).read_text())
SR, FPS = 16000, 25
start = cv2.cvtColor(cv2.imread(cfg["start"]), cv2.COLOR_BGR2RGB)
H, W = start.shape[:2]
pd = Path("/tmp/avb_portraits"); pd.mkdir(exist_ok=True)
cv2.imwrite(str(pd / "teacher.png"), cv2.cvtColor(start, cv2.COLOR_RGB2BGR))
t0 = time.perf_counter()
pipe, reg = Pipeline.from_artifacts(avatar_ids=["teacher"], portraits_dir=pd, background_paths={}, out_size=(H, W))
av0 = reg["teacher"]
mg = pipe._motion_generator
win = (mg.chunk_size + mg.future_size) * mg.frame_len + mg.audio_shift
step = mg.chunk_size * mg.frame_len
mgr = get_artifact_manager()
LD = AvatarLoader(engine_files={k: mgr.get_artifact_path(k) for k in (
    "insightface_det", "landmark106", "landmark203", "appearance_extractor", "motion_extractor")},
    mask_template_path=mgr.get_artifact_path("pasteback_mask") if "pasteback_mask" in mgr._artifacts else None,
    out_h=H, out_w=W, max_dim=max(H, W))
MASK = torch.from_numpy(LD._default_mask_hw).float().cuda()[None, None]
info = {"load_s": round(time.perf_counter() - t0, 1), "size": [W, H]}
LIP = list(LIPSYNC_COORDS)
CROPS = []
BG = pipe._backgrounds["transparent"]


def load_arr(rgb):
    crop, M_c2o, _ = LD._crop_512(rgb.astype(np.float64))
    t = torch.from_numpy(_img_crop_to_bchw256(crop)).cuda()
    f_s = LD.appearance(AEInput(image=t.contiguous())).pred
    kp = extract_motion(t, motion=LD.motion)
    Mt = torch.from_numpy(M_c2o).cuda().float()
    mask = _kornia_warp_affine(MASK, Mt, H, W).clamp(0.0, 1.0).contiguous()
    M3 = convert_affinematrix_to_homography(Mt[:2, :].unsqueeze(0))
    Mg = torch.linalg.inv(normalize_homography(M3, (512, 512), (H, W)))[:, :2, :].squeeze(0).contiguous()
    src = torch.from_numpy(np.ascontiguousarray(rgb)).cuda().float().div(255.0).permute(2, 0, 1).contiguous()
    c = M_c2o[:2] @ np.array([256.0, 256.0, 1.0])  # the 512 crop's centre and side in the frame (face restore, v2)
    CROPS.append([round(float(c[0]), 1), round(float(c[1]), 1), round(float(np.hypot(*M_c2o[:2, 0]) * 512), 1)])
    return Avatar(id="f", kp_info=kp, f_s=f_s, M_grid=Mg, mask=mask, source=src, no_matting=True)


cache = Path("/work/avtr1/expr_dirs.json")
DIRS = json.loads(cache.read_text()) if cache.exists() else {}


def slider(smile=0.0, brow=0.0):
    d = torch.zeros((21, 3), dtype=torch.float32, device="cuda")
    for i, c, k in ((20, 1, -0.01), (14, 1, -0.02), (17, 1, 0.0065), (17, 2, 0.003), (13, 1, -0.00275),
                    (16, 1, -0.00275), (3, 1, -0.0035), (7, 1, -0.0035)):
        d[i, c] += smile * k
    if brow > 0:
        d[1, 1] += brow * 0.001
        d[2, 1] += brow * -0.001
    elif brow < 0:
        d[1, 0] += brow * -0.001
        d[2, 0] += brow * 0.001
        d[1, 1] += brow * 0.0003
        d[2, 1] += brow * -0.0003
    return d


def expr_delta(ex):
    ex = ex or {}
    d = slider(ex.get("smile", 0.0), ex.get("brow", 0.0))
    for e, k in (ex.get("mead") or {}).items():
        if e in DIRS:
            d = d + k * torch.tensor(DIRS[e]["d"], dtype=torch.float32, device="cuda").view(21, 3)
        else:
            print("missing expression direction", e, flush=True)
    return d


def cut(a):
    n = max(1, (len(a) + step - 1) // step)
    return [np.pad(a[i * step:i * step + win], (0, max(0, win - len(a[i * step:i * step + win]))))
            for i in range(n)]


a, sr = sf.read(cfg["wav"], dtype="float32", always_2d=True)
a = a.mean(axis=1)
a = soxr.resample(a, sr, SR, quality="HQ").astype(np.float32) if sr != SR else a
opt = RenderOptions(pixel_format="yuv_i420", bg_id="transparent", stream_frames=True, **(cfg.get("opts") or {}))
# AVTR-1's own neutral for this face: its expression coordinates on 3 s of silence (median, after 0.4 s settling)
state, neu = mg.initial_state(av0), []
for c in cut(np.zeros(3 * SR, np.float32)):
    mo, state = mg.generate_chunk(Chunk(audio_speech=c, audio_listen=np.zeros_like(c)), av0, state, opt)
    neu.append(mo.exp)
neutral = torch.cat(neu)[10:].median(0).values
# AVTR-1's expression coordinates are in the head's canonical frame (exp @ R^T), as the MEAD directions and sliders
info["neutral_vs_start_exp"] = round(float((neutral - (av0.kp_info.exp @ av0.kp_info.R.transpose(-1, -2))
                                             .reshape(-1)[LIP]).abs().mean()), 5)

rd = imageio_ffmpeg.read_frames(cfg["body"], pix_fmt="rgb24")
meta = next(rd)
wr = imageio_ffmpeg.write_frames(cfg["out"], size=(W, H), fps=FPS, codec="libx264", pix_fmt_in="rgb24",
                                 pix_fmt_out="yuv420p", quality=None, macro_block_size=1,
                                 output_params=["-crf", "13", "-preset", "medium"], audio_path=cfg["wav"],
                                 audio_codec="aac")
wr.send(None)
tl = [(int(round(t * FPS)), expr_delta(x)) for t, x in (cfg.get("tl") or [[0.0, {}]])]
gain, no19, nmax = float(cfg.get("gain", 1.0)), bool(cfg.get("no19", True)), int(cfg["frames"])
LIPB = cfg.get("lip_base", "frame")
E0 = (av0.kp_info.exp.view(1, 21, 3) @ av0.kp_info.R.transpose(-1, -2)).reshape(1, 63).clone()
info["lip_base"] = LIPB
# 6 Dec: head clamp. The driving rotation is the clip frame's, pulled toward the start frame's so the total head turn
# from the start pose stays under HCL degrees (soft: HCL * tanh(angle / HCL)); the eyes come from the start frame's
# expression, so the face keeps looking at the camera while the hands move. 0 = off (the clip's own rotation).
HCL = float(cfg.get("head_clamp_deg", 0) or 0)
R0 = av0.kp_info.R.reshape(3, 3).float()
HANG = []


def clamp_rot(R):
    Rm = R.reshape(3, 3).float()
    D = R0.T @ Rm  # row vectors: x @ R = (x @ R0) @ D
    c = ((torch.trace(D) - 1) / 2).clamp(-1.0, 1.0)
    th = torch.arccos(c)
    deg = float(th) * 57.29578
    HANG.append(round(deg, 2))
    if deg < 1e-3:
        return R
    w = torch.stack([D[2, 1] - D[1, 2], D[0, 2] - D[2, 0], D[1, 0] - D[0, 1]]) / (2 * torch.sin(th))
    th2 = HCL * np.tanh(deg / HCL) / 57.29578
    K = torch.tensor([[0.0, -float(w[2]), float(w[1])], [float(w[2]), 0.0, -float(w[0])],
                      [-float(w[1]), float(w[0]), 0.0]], device=Rm.device)
    D2 = torch.eye(3, device=Rm.device) + np.sin(th2) * K + (1 - np.cos(th2)) * (K @ K)
    return (R0 @ D2).reshape(R.shape).to(R.dtype)


cur, n, fails, ms, lipd, last = None, 0, 0, [], [], start
state = mg.initial_state(av0)
for c in cut(a):
    if n >= nmax:
        break
    mo, state = mg.generate_chunk(Chunk(audio_speech=c, audio_listen=np.zeros_like(c)), av0, state, opt)
    for j in range(mo.exp.shape[0]):
        if n >= nmax:
            break
        try:
            rgb = np.frombuffer(next(rd), np.uint8).reshape(H, W, 3)
        except StopIteration:
            rgb = last
        last = rgb
        tgt = [x for f0, x in tl if f0 <= n][-1]
        cur = tgt.clone() if cur is None else cur + (tgt - cur) * 0.3
        torch.cuda.synchronize()
        tt = time.perf_counter()
        try:
            nc = len(CROPS)
            avk = load_arr(rgb)
            kp = avk.kp_info
            off = cur.clone()
            if no19:
                off[19, :] = 0
            dl = (mo.exp[j] - neutral) * gain
            lipd.append(float(dl.abs().mean()))
            # the frame's own expression in the canonical frame; (kp + e) @ R reproduces the source exactly
            e = (kp.exp.view(1, 21, 3) @ kp.R.transpose(-1, -2)).reshape(1, 63).clone()
            # lip_base "start": the 39 coordinates come from the start frame (+ AVTR-1's change), so any mouth or eye
            # motion the video model drew on the clip is replaced; "frame" adds the change to the clip's own
            e[:, LIP] = (E0[:, LIP] if LIPB == "start" else e[:, LIP]) + dl
            e = e.view(1, 21, 3) + off[None]
            x_s = _transform_source(kp).contiguous()
            Rd = kp.R if HCL <= 0 else clamp_rot(kp.R)
            x_d = ((kp.kp.view(1, 21, 3) + e) @ Rd) * kp.scale[..., None]
            x_d[:, :, 0:2] = x_d[:, :, 0:2] + kp.t[:, None, 0:2]
            x_d = pipe._stitch(StitchInput(kp_source=x_s, kp_driving=x_d.contiguous())).out
            wp = pipe._warp(WarpInput(feature_3d=avk.f_s.contiguous(), kp_source=x_s,
                                      kp_driving=x_d.contiguous())).out
            face = torch.empty((1, 3, 512, 512), dtype=torch.float32, device="cuda")
            pipe._decoder(DecoderInput(feature=wp[0:1]), out=DecoderOutput(output=face))
            face.clamp_(0.0, 1.0)
            rgbt, _ = putback_chunk(face, avk, BG, matting=pipe._matting)
            fr = (rgbt[0].permute(1, 2, 0).clamp(0, 1) * 255).round().byte().cpu().numpy()
        except Exception as e:  # no face found etc.: the body frame as it is
            fails += 1
            fr = rgb
            if len(CROPS) == nc:
                CROPS.append(None)
            if fails <= 5:
                print("frame", n, repr(e)[:300], flush=True)
        torch.cuda.synchronize()
        ms.append((time.perf_counter() - tt) * 1000)
        wr.send(np.ascontiguousarray(fr).tobytes())
        n += 1
wr.close()
Path(cfg["out"] + ".crops.json").write_text(json.dumps(CROPS))
info.update(frames=n, failed_frames=fails, ms_per_frame_p50=round(float(np.median(ms)), 1),
            ms_per_frame_max=round(float(np.max(ms)), 1), lip_delta_mean=round(float(np.mean(lipd)), 5) if lipd else None,
            head_clamp_deg=HCL, head_turn_from_start_max=max(HANG) if HANG else None,
            head_turn_from_start_p90=round(float(np.percentile(HANG, 90)), 2) if HANG else None,
            gpu_gb=round(torch.cuda.max_memory_allocated() / 2**30, 2))
print("AVB_JSON " + json.dumps(info), flush=True)
"""


@app.function(image=av_image, gpu="L40S", volumes={"/work": work}, cpu=8, memory=32768, timeout=2400, retries=0,
              secrets=AV_HF, scaledown_window=2)
def ab_face(job: dict) -> dict:
    """AVTR-1 on the body clip's own face (see AVB_RUNNER). job: body, wav (+ t0 / secs to cut it), tl, out, frames."""
    import subprocess

    m = Meter("ab_face", 8, 32, "L40S")
    store = Path("/work/avtr1/L40S")
    if not (store / "engines_ok.txt").exists():
        return m.done({"error": "no L40S engines on the volume"})
    env = {**os.environ, "AVTR1_LOCAL_STORAGE": str(store)}
    j = dict(job)
    if j.get("secs"):
        cut = "/tmp/ab_cut.wav"
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-ss", str(j.get("t0", 0)), "-t", str(j["secs"]), "-i",
                        j["wav"], "-ac", "1", "-ar", "16000", cut], check=True)
        j["wav"] = cut
    j.setdefault("start", str(AB / "start.png"))
    Path("/tmp/avb_cfg.json").write_text(json.dumps(j))
    Path("/tmp/avb_runner.py").write_text(AVB_RUNNER)
    pr = subprocess.Popen(AV_PIXI + ["/tmp/avb_runner.py", "/tmp/avb_cfg.json"], cwd="/opt/avtr1", env=env,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    tail, info = [], None
    for line in pr.stdout:
        if line.startswith("AVB_JSON "):
            info = json.loads(line[9:])
        else:
            print(line.rstrip()[:300], flush=True)
            tail = (tail + [line.rstrip()[:300]])[-40:]
    rc = pr.wait()
    if rc != 0 or info is None:
        return m.done({"rc": rc, "error": "\n".join(tail[-30:])})
    work.commit()
    return m.done({**info, "out": j["out"]})


@app.function(image=gen_image, volumes={"/work": work}, cpu=8, memory=32768, timeout=2400)
def ab_compose(face: str, headonly: str, tag: str = "demo") -> dict:
    """Window video (AVTR-1 face) onto the wall plate -> 1920x1080 demo; side-by-side with AVTR-1 head-only;
    sharpness (face vs body) on sampled frames of the start frame, the body chain and the demo."""
    import subprocess

    import cv2
    import numpy as np
    from PIL import Image

    sys.path.insert(0, "/root")
    from hyb import avbody as ab

    m = Meter("ab_compose", 8, 32)
    plate = np.asarray(Image.open(AB / "plate.png").convert("RGB"))
    comp = ab.Composer(plate)
    wav = str(AB / "demo.wav")

    def reader(path, w, h):
        p = subprocess.Popen(["ffmpeg", "-v", "error", "-i", str(path), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                             stdout=subprocess.PIPE)
        while True:
            b = p.stdout.read(w * h * 3)
            if len(b) < w * h * 3:
                break
            yield np.frombuffer(b, np.uint8).reshape(h, w, 3)

    def writer(path, w, h, crf):
        return subprocess.Popen(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s",
                                 f"{w}x{h}", "-r", "25", "-i", "-", "-i", wav, "-c:v", "libx264", "-crf", str(crf),
                                 "-preset", "medium", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k",
                                 "-shortest", "-movflags", "+faststart", str(path)], stdin=subprocess.PIPE)

    demo = AB / f"{tag}_1080.mp4"
    wp = writer(demo, 1920, 1080, 17)
    samples, stills, n = {}, {}, 0
    times = [1.0, 6.0, 12.0, 18.0, 24.0, 30.0]
    for fr in reader(face, ab.WS, ab.WS):
        o = comp(fr)
        wp.stdin.write(o.tobytes())
        t = n / 25
        for ts in times:
            if abs(t - ts) < 0.02:
                samples[ts] = o
        n += 1
    wp.stdin.close()
    wp.wait()
    body = {}
    for k, fr in enumerate(reader(AB / "body_win.mp4", ab.WS, ab.WS)):
        for ts in times:
            if abs(k / 25 - ts) < 0.02:
                body[ts] = fr
    start = np.asarray(Image.open(AB / "start.png").convert("RGB"))
    sharp = {"start_frame": ab.sharp_report(start),
             "body_chain": {str(ts): ab.sharp_report(f) for ts, f in body.items()},
             "demo": {str(ts): ab.sharp_report(f) for ts, f in samples.items()}}
    for ts, f in samples.items():
        stills[f"avbody/still_{tag}_{int(ts):02d}s.jpg"] = _jpg(Image.fromarray(f), 92)
    # side by side: AVTR-1 head-only (left) | waist-up demo (right), both 720 tall
    sbs = AB / f"sbs_{tag}.mp4"
    sp = writer(sbs, 2000, 720, 20)
    ho = reader(headonly, 848, 848)
    for k, fr in enumerate(reader(demo, 1920, 1080)):
        try:
            h = next(ho)
        except StopIteration:
            h = np.zeros((848, 848, 3), np.uint8)
        L = cv2.resize(h, (720, 720), interpolation=cv2.INTER_AREA)
        R = cv2.resize(fr, (1280, 720), interpolation=cv2.INTER_AREA)
        cv2.putText(L, "AVTR-1 head only (now)", (14, 34), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (255, 255, 255), 2)
        cv2.putText(R, "AVTR-1 face on the moving body (new)", (14, 34), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (40, 40, 40), 2)
        sp.stdin.write(np.concatenate([L, R], 1).tobytes())
    sp.stdin.close()
    sp.wait()
    work.commit()
    files = {f"avbody/teacher_avtr_body_{tag}.mp4": demo.read_bytes(), f"avbody/sbs_headonly_vs_body_{tag}.mp4":
             sbs.read_bytes(), **stills}
    return m.done({"frames": n, "sharpness": sharp, "demo": str(demo), "sbs": str(sbs), "files": files})


# ------------------------------------------------------------------------------------------------ v2 (owner fix list)
def _flood_person(img):
    """Not-wall mask: flood fill of the plain wall from the picture's top / side border points (follows gradients)."""
    import cv2
    import numpy as np
    from scipy.ndimage import binary_fill_holes

    sm = cv2.GaussianBlur(img, (0, 0), 1.5)
    H, W = sm.shape[:2]
    ff = np.zeros((H + 2, W + 2), np.uint8)
    for sx, sy in ((2, 2), (W - 3, 2), (2, H // 2), (W - 3, H // 2), (W // 2, 2), (W // 4, 2), (3 * W // 4, 2)):
        if ff[sy + 1, sx + 1] == 0:
            cv2.floodFill(sm.copy(), ff, (sx, sy), 0, (2, 2, 2), (2, 2, 2), 4 | cv2.FLOODFILL_MASK_ONLY | (255 << 8))
    return binary_fill_holes(ff[1:-1, 1:-1] == 0)


@app.function(image=lp_image, volumes={"/work": work}, cpu=8, memory=16384, timeout=1200, retries=0)
def ab_check(path: str, start: str, kind: str = "", pref: str = "avbody2") -> dict:
    """v2 per-frame checks of one body clip. Hard (regenerate once): more than two hands (MediaPipe Hands) in 2+
    frames in a row (ghosted / extra hands), a hand touching the left / right / top picture edge, eyes closed or
    squinting for 8+ frames in a row (FaceMesh eye opening < 0.6 of the start frame's), head yaw more than 16 deg
    from the start (point-left only), frame-difference spikes (> 4x median and > 2x both neighbours). Soft (the v2
    compose replaces the wall with the plate anyway): dark / light patches on the wall vs the start frame."""
    import cv2
    import mediapipe as mp
    import numpy as np
    from PIL import Image, ImageDraw
    from scipy.ndimage import binary_dilation

    sys.path.insert(0, "/root")
    from hyb import heads
    from hyb import realism as rz

    m = Meter("ab_check", 8, 16)
    fr = read_mp4(path)
    n, H, W = fr.shape[:3]
    st = np.asarray(Image.open(start).convert("RGB"))
    hands = mp.solutions.hands.Hands(static_image_mode=True, max_num_hands=4, min_detection_confidence=0.6)

    def hand_info(f):
        r = hands.process(np.ascontiguousarray(f))
        lms = r.multi_hand_landmarks or []
        e = any(min(p.x for p in h.landmark) < 0.01 or max(p.x for p in h.landmark) > 0.99
                or min(p.y for p in h.landmark) < 0.01 for h in lms)
        return len(lms), e

    nh0 = hand_info(st)[0]
    hi = [hand_info(f) for f in fr]
    nh = np.array([h[0] for h in hi])
    edge = [i for i, h in enumerate(hi) if h[1]]
    extra = [i for i in range(n - 1) if nh[i] > 2 and nh[i + 1] > 2]
    lm = heads.landmarks_video(fr)
    lm0 = heads.landmarks_video([st])[0]
    pose = rz.poses(lm, W, H)
    p0 = rz.head_pose(lm0, W, H)
    dyaw = np.abs(pose[:, 0] - p0[0]) if p0 is not None else np.full(n, np.nan)

    def ear(L):
        if L is None:
            return np.nan
        a = np.linalg.norm(L[159] - L[145]) / max(np.linalg.norm(L[33] - L[133]), 1e-3)
        b = np.linalg.norm(L[386] - L[374]) / max(np.linalg.norm(L[263] - L[362]), 1e-3)
        return (a + b) / 2

    def mouth(L):
        return np.nan if L is None else np.linalg.norm(L[13] - L[14]) / max(np.linalg.norm(L[10] - L[152]), 1e-3)

    er = np.array([ear(L) for L in lm]) / ear(lm0)
    low = np.nan_to_num(er, nan=1.0) < 0.6
    run = best = 0
    for v in low:
        run = run + 1 if v else 0
        best = max(best, run)
    mo = np.array([mouth(L) for L in lm]) - mouth(lm0)
    g = fr[:, ::4, ::4].astype(np.float32).mean(3)
    D = np.abs(np.diff(g, axis=0)).mean((1, 2))
    med = float(np.median(D))
    spikes = [i + 1 for i in range(1, len(D) - 1) if D[i] > 4 * med and D[i] > 2 * max(D[i - 1], D[i + 1])]
    wall0 = ~binary_dilation(_flood_person(st), iterations=8)
    b0 = cv2.GaussianBlur(st.astype(np.float32), (0, 0), 4).mean(2)
    patch = []
    for i in range(0, n, 3):
        w = wall0 & ~binary_dilation(_flood_person(fr[i]), iterations=8)
        d = cv2.GaussianBlur(fr[i].astype(np.float32), (0, 0), 4).mean(2) - b0
        patch.append(int(((np.abs(d) > 8) & w).sum()))
    hard = []
    if extra:
        hard.append(f"more than 2 hands in frames {extra[:10]}")
    if edge:
        hard.append(f"hand at the picture edge in {len(edge)} frames (first {edge[0]})")
    if best >= 8:
        hard.append(f"eyes closed / squinting for {best} frames in a row")
    ylim = 15 if kind == "frontal" else 16  # 6 Dec: every gesture clip keeps the head near-frontal
    if kind in ("point_left", "frontal") and np.isfinite(dyaw).any() and np.nanmax(dyaw) > ylim:
        hard.append(f"head yaw {np.nanmax(dyaw):.1f} deg from the start")
    if spikes:
        hard.append(f"frame jumps at {spikes[:10]}")
    soft = [f"wall patch {max(patch)} px"] if patch and max(patch) > 2500 else []
    flag = sorted(set(extra[:2] + edge[:2] + spikes[:2] + ([int(np.nanargmax(dyaw))] if np.isfinite(dyaw).any() else [])
                      + ([int(np.argmin(np.nan_to_num(er, nan=9)))] if best else [])))[:6] or [n // 2]
    tw = 300
    th = int(tw * H / W)
    sh = Image.new("RGB", (tw * len(flag), th), "white")
    for k, i in enumerate(flag):
        sh.paste(Image.fromarray(fr[i]).resize((tw, th)), (k * tw, 0))
        ImageDraw.Draw(sh).text((k * tw + 4, 4), f"f{i} hands {nh[i]} yaw {dyaw[i]:.0f} eye {er[i]:.2f}", fill=(255, 0, 0))
    name = Path(path).stem
    return m.done({"name": name, "ok": not hard, "hard": hard, "soft": soft, "hands_start": int(nh0),
                   "hands_max": int(nh.max()), "frames_3plus_hands": int((nh > 2).sum()),
                   "yaw_max_dev": round(float(np.nanmax(dyaw)), 1) if np.isfinite(dyaw).any() else None,
                   "eye_min": round(float(np.nanmin(er)), 2), "eye_low_run": int(best),
                   "mouth_open_max": round(float(np.nanmax(mo)), 3), "diff_median": round(med, 3),
                   "spikes": spikes[:10], "wall_patch_px_max": max(patch) if patch else 0,
                   "files": {f"{pref}/check/{name}_flags.jpg": _jpg(sh, 88)}})


@app.function(image=post_image, volumes={"/work": work}, cpu=8, memory=32768, timeout=1200, retries=0)
def ghost_scan(lib: dict) -> dict:
    """lib: {tag, clips (dir of <name>.mp4), start (png), names}. The resting-hands ghost check per clip (half size),
    plus a sheet of the worst hands-up frame of each clip that has any (lower half)."""
    import numpy as np
    from PIL import Image, ImageDraw

    sys.path.insert(0, "/root")
    from hyb import handcheck as hc

    m = Meter("ghost_scan", 8, 32)
    st = np.asarray(Image.open(lib["start"]).convert("RGB"))
    out, tiles = {}, []
    for nm in lib["names"]:
        p = Path(lib["clips"]) / f"{nm}.mp4"
        if not p.exists():
            out[nm] = {"missing": True}
            continue
        fr = read_mp4(p)
        g = hc.rest_ghost(fr[:, ::2, ::2], st[::2, ::2])
        out[nm] = g
        if g.get("bad"):
            k = g["bad"][len(g["bad"]) // 2]
            H = fr.shape[1]
            im = Image.fromarray(fr[k, H // 2:]).resize((fr.shape[2] // 3, (H - H // 2) // 3), Image.LANCZOS)
            ImageDraw.Draw(im).text((4, 4), f"{lib['tag']} {nm} f{k} ghost {g['score_max']}", fill=(255, 0, 0))
            tiles.append(im)
    files = {}
    if tiles:
        sh = Image.new("RGB", (sum(t.width for t in tiles), tiles[0].height), "white")
        x = 0
        for t in tiles:
            sh.paste(t, (x, 0))
            x += t.width
        files[f"ghost/{lib['tag']}_ghost.jpg"] = _jpg(sh, 88)
    return m.done({"clips": out, "hits": [n for n, g in out.items() if g.get("bad")], "files": files})


@app.function(image=post_image, gpu="L4", volumes={"/work": work}, cpu=8, memory=32768, timeout=900, retries=0)
def fix_hands(root: str, start: str, fixes: dict) -> dict:
    """6 Dec owner: repair only the broken hand frames of a factory character's 16 fps gesture clips, with RIFE
    in-betweens from the good frames on each side (no clip is regenerated). The original is kept as
    clips16/<name>_orig.mp4. Then the same 25 fps retime + hand / ghost check as the factory (ab_rife). fixes:
    {name: [bad 16 fps frame indices]}."""
    import shutil

    import numpy as np
    import torch
    from ccvfi import AutoModel, ConfigType
    from PIL import Image, ImageDraw

    sys.path.insert(0, "/root")
    from hyb import handcheck as hc

    m = Meter("fix_hands", 8, 32, "L4")
    dev = torch.device("cuda")
    rife = AutoModel.from_pretrained(pretrained_model_name=ConfigType.RIFE_IFNet_v426_heavy, device=dev, fp16=True,
                                     model_dir="/work/post")
    st = np.asarray(Image.open(start).convert("RGB"))
    R = Path(root)

    def gpu(f):
        return torch.from_numpy(f).to(dev).permute(2, 0, 1).unsqueeze(0).half() / 255.0

    out, files = {}, {}
    for name, spec in fixes.items():
        spec = spec if isinstance(spec, dict) else {"bad": spec}  # {bad, mode: rife | hold, crf}
        mode, crf = spec.get("mode", "rife"), int(spec.get("crf", 12))
        p, bak = R / "clips16" / f"{name}.mp4", R / "clips16" / f"{name}_orig.mp4"
        if not bak.exists():
            shutil.copy(p, bak)
        src = read_mp4(bak)  # always from the generated original (no second generation loss)
        n, H, W = src.shape[:3]
        before = hc.check(src, st)
        bad = sorted(int(b) for b in spec["bad"])
        i0, i1 = bad[0] - 1, bad[-1] + 1
        while i0 > 0 and i0 in before["bad"]:  # the anchors must be good frames
            i0 -= 1
        while i1 < n - 1 and i1 in before["bad"]:
            i1 += 1
        mid = list(range(i0 + 1, i1))
        variants = {}
        if mode == "rife":
            fr = src.copy()
            with torch.no_grad():
                for k in mid:
                    y = rife.inference(torch.stack([gpu(src[i0]), gpu(src[i1])], dim=1), timestep=(k - i0) / (i1 - i0),
                                       scale=1.0)
                    fr[k] = (y[0].float().clamp(0, 1) * 255).round().byte().permute(1, 2, 0).cpu().numpy()
            variants["rife"] = fr
        else:  # hold good frames: the first half holds the frame before, the second half the frame after; or one of them
            for vn, pick in (("hold split", lambda k: i0 if k - i0 <= i1 - k else i1), (f"hold f{i1}", lambda k: i1),
                             (f"hold f{i0}", lambda k: i0)):
                fr = src.copy()
                for k in mid:
                    fr[k] = src[pick(k)]
                variants[vn] = fr
        checks = {vn: hc.check(fr, st) for vn, fr in variants.items()}
        ok = [vn for vn in variants if not checks[vn]["bad"]]
        chosen = ok[0] if ok else max(variants, key=lambda vn: (-len(checks[vn]["bad"]), checks[vn]["dip_min"]))
        fr, after = variants[chosen], checks[chosen]
        write_mp4(p, fr, 16, crf=crf, preset="slow")
        # before / after zoom of the hands: the lower part of the body, frames i0..i1 (every variant tried)
        ks = list(range(i0, i1 + 1))
        y0, x0, x1 = int(H * 0.45), int(W * 0.22), int(W * 0.78)
        tw = 260
        th = int(tw * (H - y0) / (x1 - x0))
        rows_ = [("before", src, before)] + [((vn + (" (chosen)" if vn == chosen else "")), variants[vn], checks[vn])
                                             for vn in variants]
        sh = Image.new("RGB", (tw * len(ks), len(rows_) * (th + 20)), "white")
        d = ImageDraw.Draw(sh)
        for q, k in enumerate(ks):
            for row, (lab0, f_, chk) in enumerate(rows_):
                sh.paste(Image.fromarray(f_[k, y0:, x0:x1]).resize((tw, th), Image.LANCZOS), (q * tw, 20 + row * (th + 20)))
                lab = f"{lab0} f{k}" + (" BAD" if k in chk["bad"] else "")
                d.text((q * tw + 4, 4 + row * (th + 20)), lab, fill=(200, 0, 0) if k in chk["bad"] else (0, 110, 0))
        files[f"fixhands/{name}_hands_before_after.jpg"] = _jpg(sh, 90)
        out[name] = {"bad_before": before["bad"], "bad_after": after["bad"], "anchors": [i0, i1], "replaced": mid,
                     "mode": mode, "chosen": chosen, "variants": {vn: c["bad"] for vn, c in checks.items()},
                     "dip_min": after["dip_min"], "crf": crf, "frames16": n}
    del rife
    torch.cuda.empty_cache()
    work.commit()
    r = ab_rife.local([{"name": nm} for nm in fixes], root, start)[0]
    files.update(r.pop("files", {}))
    allc = {}  # the hand check on all 8 clips as they are now (16 fps and 25 fps files, ghost of the resting hands)
    for f16 in sorted((R / "clips16").glob("g_*.mp4")):
        nm = f16.stem
        if nm.endswith("_orig") or not (R / "clips" / f"{nm}.mp4").exists():
            continue
        o25 = read_mp4(R / "clips" / f"{nm}.mp4")
        c16_, c25_ = hc.check(read_mp4(f16), st), hc.check(o25, st)
        gh_ = hc.rest_ghost(o25[:, ::2, ::2], st[::2, ::2])
        allc[nm] = {"bad16": c16_["bad"], "bad25": c25_["bad"], "dip16": c16_["dip_min"], "ghost_bad": gh_["bad"][:6],
                    "ok": not c16_["bad"] and not c25_["bad"] and not gh_["bad"]}
    for nm in sorted(p.stem for p in (R / "clips").glob("g_*.mp4")):  # strips of all 8 for the sheet
        import subprocess
        files[f"fixhands/strip_{nm}.jpg"] = subprocess.run(
            ["ffmpeg", "-v", "error", "-i", str(R / "clips" / f"{nm}.mp4"), "-vf",
             "select='not(mod(n\\,10))',scale=160:-2,tile=8x1", "-frames:v", "1", "-f", "image2", "-c:v", "mjpeg",
             "-"], capture_output=True).stdout
    return m.done({"fix": out, "rife": r["jobs"], "all8": allc, "files": files})


@app.function(image=post_image, cpu=1, memory=2048, timeout=300, retries=0)
def fix_sheet(strips: dict, labels: dict, order: list) -> bytes:
    """The factory's gestures sheet layout (one 8-frame strip per clip, its label green / red)."""
    from PIL import Image, ImageDraw
    tiles = []
    for n in order:
        lab, ok = labels.get(n, (n, False))
        b = strips.get(n) or b""
        st_ = Image.open(io.BytesIO(b)).convert("RGB") if b else Image.new("RGB", (1280, 136), "grey")
        st_ = st_.resize((1280, int(st_.height * 1280 / st_.width)))
        t_ = Image.new("RGB", (1280, st_.height + 20), "white")
        t_.paste(st_, (0, 20))
        ImageDraw.Draw(t_).text((4, 4), f"{n}  {lab}", fill=(0, 120, 0) if ok else (200, 0, 0))
        tiles.append(t_)
    sh = Image.new("RGB", (1280, sum(t_.height for t_ in tiles)), "white")
    y_ = 0
    for t_ in tiles:
        sh.paste(t_, (0, y_))
        y_ += t_.height
    return _jpg(sh, 88)


@app.function(image=post_image, volumes={"/work": work}, cpu=1, memory=2048, timeout=300, retries=0)
def fix_hands_record(cid: str, rows: dict, sheet: bytes, note: str, usd: float) -> dict:
    """After a repair that passed: the 3 clips' check rows, the gestures step ok (so /retry starts at the logo),
    the new gestures sheet, the repair's cost in the ledger. Only for a build that is not running."""
    sys.path.insert(0, "/root")
    from hyb import factory as fx

    work.reload()
    m = fx.read_meta(cid)
    if m is None or m["state"] in ("queued", "running"):
        return {"error": "unknown or running build"}
    g = m.setdefault("checks", {}).setdefault("gestures", {})
    for n, r in rows.items():
        g[n] = {**g.get(n, {}), **r}
    if not all((g.get(n) or {}).get("ok") for n in fx.CLIPS):
        return {"error": "not all 8 clips ok", "rows": g}
    (fx.cdir(cid) / "public" / "gestures.jpg").write_bytes(sheet)
    s = next(x for x in m["steps"] if x["key"] == "gestures")
    s.update(state="ok", image="gestures.jpg", message_ar=fx.MSG["ok"][0] + f" ({note})",
             message_en=fx.MSG["ok"][1] + f" ({note})", ended_at=fx.now())
    s.pop("detail", None)
    m["cost_usd"] = round(m.get("cost_usd", 0.0) + usd * fx.REAL_X, 4)
    m.setdefault("spend", []).append({"what": "gestures repair (RIFE frames)", "usd": round(usd * fx.REAL_X, 4)})
    fx.write_json(fx.cdir(cid) / "meta.json", m)
    fx.rebuild_index()
    work.commit()
    return {"ok": True, "cost_usd": m["cost_usd"], "steps": [[x["key"], x["state"]] for x in m["steps"]]}


@app.function(image=post_image, volumes={"/work": work}, cpu=1, memory=1024, timeout=120, retries=0)
def live_body_record(cid: str, out: str, clips, usd: float) -> dict:
    """6 Dec (Salma): the live half-body data is complete (compose + per-frame features): live.body (+ the gesture
    alias) in the record, the spend in the ledger. Nothing else changes (not published)."""
    sys.path.insert(0, "/root")
    from hyb import factory as fx

    work.reload()
    m = fx.read_meta(cid)
    if m is None or m["state"] in ("queued", "running"):
        return {"error": "unknown or running build"}
    m["cost_usd"] = round(m.get("cost_usd", 0.0) + usd * fx.REAL_X, 4)
    m.setdefault("spend", []).append({"what": "live body features", "usd": round(usd * fx.REAL_X, 4)})
    built = fx.built_clips(m)
    have = [n for n in built if Path(out, f"{n}.feat.pt").exists() and Path(out, f"{n}.mp4").exists()]
    if have == built and Path(out, "start720.png").exists():
        m.setdefault("live", {})["body"] = out
        if fx.gesture_alias(m):
            m["live"]["gesture_alias"] = fx.gesture_alias(m)
    m.setdefault("checks", {})["live_body"] = clips
    fx.write_json(fx.cdir(cid) / "meta.json", m)
    fx.rebuild_index()
    work.commit()
    return {"live": m.get("live"), "have": have, "built": built, "cost_usd": m["cost_usd"], "state": m["state"],
            "published": m.get("published")}


@app.function(image=post_image, volumes={"/work": work}, cpu=1, memory=1024, timeout=120, retries=0)
def vol_json(path: str):
    work.reload()
    return json.loads(Path(path).read_text())


@app.function(image=post_image, volumes={"/work": work}, cpu=1, memory=2048, timeout=300, retries=0)
def preview_finish_record(cid: str, score: dict, live: dict, usd: float, note: str) -> dict:
    """6 Dec (Salma): finish the factory's preview step from the files already made (the step failed only at its
    score call): the same gates as Build.preview (identity >= 0.6, face found in >= 95% of frames), the same sheet,
    the live body data, the step state, the spend in the ledger. Only for a build that is not running."""
    import subprocess

    from PIL import Image, ImageDraw

    sys.path.insert(0, "/root")
    from hyb import factory as fx

    work.reload()
    m = fx.read_meta(cid)
    if m is None or m["state"] in ("queued", "running"):
        return {"error": "unknown or running build"}
    D = fx.cdir(cid)
    P = D / "public"
    mp4 = P / "preview.mp4"
    secs = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0",
                                 str(mp4)], capture_output=True, text=True).stdout.strip() or 0)
    res = score or {}
    tiles = []
    for i in range(4):
        png = subprocess.run(["ffmpeg", "-v", "error", "-ss", f"{secs * (i + 0.5) / 4:.2f}", "-i", str(mp4), "-frames:v",
                              "1", "-f", "image2", "-c:v", "png", "-"], capture_output=True).stdout
        if png:
            im = Image.open(io.BytesIO(png)).convert("RGB")
            tiles.append(im.resize((int(im.width * 300 / im.height), 300), Image.LANCZOS))
    sync = res.get("sync") if res.get("sync") is not None else "not scored"
    if tiles:
        sh = Image.new("RGB", (sum(t.width for t in tiles), 322), "white")
        x = 0
        for t in tiles:
            sh.paste(t, (x, 22))
            x += t.width
        ImageDraw.Draw(sh).text((6, 5), f"preview {secs:.1f} s, identity {res.get('id_cos_mean')}, sync {sync}, face found "
                                         f"{res.get('face_found')}"[:200], fill=(0, 0, 0))
        sh.save(P / "preview.jpg", quality=90)
    chk = {"secs": round(secs, 2), "identity": res.get("id_cos_mean"), "sync": sync, "face_found": res.get("face_found"),
           "frames": res.get("frames"), "finished_from_files": True}
    m.setdefault("checks", {})["preview"] = chk
    bad = []
    if (res.get("id_cos_mean") or 0) < 0.6:
        bad.append(f"identity {res.get('id_cos_mean')}")
    if (res.get("face_found") or 0) < 0.95:
        bad.append(f"face found in only {res.get('face_found')} of frames")
    s = next(x for x in m["steps"] if x["key"] == "preview")
    m["cost_usd"] = round(m.get("cost_usd", 0.0) + usd * fx.REAL_X, 4)
    m.setdefault("spend", []).append({"what": "preview finish (score + live body)", "usd": round(usd * fx.REAL_X, 4)})
    if bad:
        s.update(state="failed", detail="; ".join(bad), ended_at=fx.now())
    else:
        m["preview"] = "preview.mp4"
        if live.get("body"):
            m.setdefault("live", {})["body"] = live["body"]
            if fx.gesture_alias(m):
                m["live"]["gesture_alias"] = fx.gesture_alias(m)
        m["checks"]["live_body"] = live.get("clips") or live.get("error")
        s.update(state="ok", image="preview.jpg", message_ar=fx.MSG["ok"][0] + f" ({note})",
                 message_en=fx.MSG["ok"][1] + f" ({note})", ended_at=fx.now())
        s.pop("detail", None)
        if all(x["state"] == "ok" for x in m["steps"]):
            m["state"] = "ready"
    fx.write_json(D / "meta.json", m)
    fx.rebuild_index()
    work.commit()
    return {"ok": not bad, "bad": bad, "state": m["state"], "cost_usd": m["cost_usd"], "checks": chk,
            "live_body": bool(live.get("body")), "steps": [[x["key"], x["state"]] for x in m["steps"]],
            "sheet": (P / "preview.jpg").read_bytes() if (P / "preview.jpg").exists() else b""}


@app.function(image=post_image, volumes={"/work": work}, cpu=1, memory=2048, timeout=300, retries=0)
def gesture_alias_record(cid: str, alias: dict, rows: dict, note: str, usd: float) -> dict:
    """6 Dec owner (Salma, option A): ship with the clips that pass and a per-character gesture alias (e.g. encourage
    plays the praise clip). The aliased gesture's clip leaves the build (kept under excluded/), the check rows of the
    built clips are updated, the gestures step is ok only if every BUILT clip passed, the gestures sheet shows the
    built clips + the alias, the repair's cost goes into the ledger. Only for a build that is not running."""
    import shutil
    import subprocess

    sys.path.insert(0, "/root")
    from hyb import factory as fx

    work.reload()
    m = fx.read_meta(cid)
    if m is None or m["state"] in ("queued", "running"):
        return {"error": "unknown or running build"}
    m["gesture_alias"] = alias
    al = fx.gesture_alias(m)
    if al != alias:
        return {"error": f"bad alias {alias}"}
    D = fx.cdir(cid)
    g = m.setdefault("checks", {}).setdefault("gestures", {})
    for n, r in rows.items():
        g[n] = {**g.get(n, {}), **r}
    built = fx.built_clips(m)
    bad = [n for n in built if not (g.get(n) or {}).get("ok") or not (D / "clips" / f"{n}.mp4").exists()]
    if bad:
        return {"error": f"built clips not ok: {bad}", "rows": g}
    moved = {}
    (D / "excluded").mkdir(exist_ok=True)
    for ga, gt in al.items():
        n = f"g_{ga}"
        src16 = D / "clips16" / f"{n}_orig.mp4"
        if src16.exists():  # the original generated clip (16 fps), untouched
            shutil.copy2(src16, D / "excluded" / f"{n}_orig.mp4")
            moved[str(src16)] = str(D / "excluded" / f"{n}_orig.mp4")
        if (D / "clips" / f"{n}.mp4").exists():  # the last repair attempt (25 fps): out of the build
            shutil.move(str(D / "clips" / f"{n}.mp4"), str(D / "excluded" / f"{n}_repair_try.mp4"))
            moved[str(D / "clips" / f"{n}.mp4")] = str(D / "excluded" / f"{n}_repair_try.mp4")
        g[n] = {**g.get(n, {}), "ok": False, "excluded": True, "alias": f"g_{gt}",
                "kept_as": str(D / "excluded" / f"{n}_orig.mp4")}
    strips, labels = {}, {}
    for n in built:
        strips[n] = subprocess.run(["ffmpeg", "-v", "error", "-i", str(D / "clips" / f"{n}.mp4"), "-vf",
                                    "select='not(mod(n\\,10))',scale=160:-2,tile=8x1", "-frames:v", "1", "-f",
                                    "image2", "-c:v", "mjpeg", "-"], capture_output=True).stdout
        r = g[n]
        labels[n] = ("OK" + (f"  (repaired frames {r['repaired']})" if r.get("repaired") else ""), True)
    for ga, gt in al.items():
        labels[f"g_{ga}"] = (f"not built: plays g_{gt} (alias); original kept as excluded/g_{ga}_orig.mp4", True)
    sheet = fix_sheet.local(strips, labels, built + [f"g_{ga}" for ga in al])
    (D / "public" / "gestures.jpg").write_bytes(sheet)
    if m.get("live"):
        m["live"]["gesture_alias"] = al
    s = next(x for x in m["steps"] if x["key"] == "gestures")
    s.update(state="ok", image="gestures.jpg", message_ar=fx.MSG["ok"][0] + f" ({note})",
             message_en=fx.MSG["ok"][1] + f" ({note})", ended_at=fx.now())
    s.pop("detail", None)
    m["cost_usd"] = round(m.get("cost_usd", 0.0) + usd * fx.REAL_X, 4)
    m.setdefault("spend", []).append({"what": "gestures repair (hand frames, 2 runs)", "usd": round(usd * fx.REAL_X, 4)})
    fx.write_json(D / "meta.json", m)
    fx.rebuild_index()
    work.commit()
    return {"ok": True, "cost_usd": m["cost_usd"], "moved": moved, "built": built, "alias": al, "sheet": sheet,
            "steps": [[x["key"], x["state"]] for x in m["steps"]]}


@app.function(image=post_image, gpu="L4", volumes={"/work": work}, cpu=8, memory=32768, timeout=1800, retries=0)
def ab_rife(jobs: list, root: str, start: str) -> list:
    """6 Dec: 16 fps originals (<root>/clips16) -> 25 fps (x speed) with RIFE v4.26 at the exact in-between times
    (no RAFT morph: that tore fast hands into grey holes in v2). Hand integrity check (hyb/handcheck.py) on the 16 fps
    original AND on the 25 fps result; an in-between frame that fails is replaced by the nearer original. jobs:
    [{name, speed (default 1), out (default name)}] -> <root>/clips/<out>.mp4."""
    import numpy as np
    import torch
    from ccvfi import AutoModel, ConfigType
    from PIL import Image, ImageDraw

    sys.path.insert(0, "/root")
    from hyb import handcheck as hc

    m = Meter("ab_rife", 8, 32, "L4")
    dev = torch.device("cuda")
    rife = AutoModel.from_pretrained(pretrained_model_name=ConfigType.RIFE_IFNet_v426_heavy, device=dev, fp16=True,
                                     model_dir="/work/post")
    st = np.asarray(Image.open(start).convert("RGB"))
    R = Path(root)
    (R / "clips").mkdir(parents=True, exist_ok=True)

    def gpu(f):
        return torch.from_numpy(f).to(dev).permute(2, 0, 1).unsqueeze(0).half() / 255.0

    res, files = [], {}
    for j in jobs:
        name, sp = j["name"], float(j.get("speed", 1.0))
        dst = j.get("out", name)
        t = time.time()
        src = read_mp4(R / "clips16" / f"{name}.mp4")
        n, H, W = src.shape[:3]
        c16 = hc.check(src, st)
        fsrc = 16.0 * sp
        n_out = int(np.floor((n - 1) / fsrc * 25 + 1e-6)) + 1
        o = np.zeros((n_out, H, W, 3), np.uint8)
        kind = []
        with torch.no_grad():
            for k in range(n_out):
                pos = k * fsrc / 25
                i = int(np.floor(pos + 1e-6))
                w = pos - i
                if i >= n - 1 or w < 0.03 or w > 0.97:
                    i2 = min(n - 1, i + (1 if w > 0.97 else 0))
                    o[k] = src[i2]
                    kind.append(("o", i2, 0.0))
                    continue
                y = rife.inference(torch.stack([gpu(src[i]), gpu(src[i + 1])], dim=1), timestep=float(w), scale=1.0)
                o[k] = (y[0].float().clamp(0, 1) * 255).round().byte().permute(1, 2, 0).cpu().numpy()
                kind.append(("i", i, w))
        rife_s = round(time.time() - t, 1)
        c25 = hc.check(o, st)
        fixed = []  # a failing in-between frame and its in-between neighbours (a tear lasts a few frames; the
        for k in sorted({q for b in c25["bad"] for q in (b - 1, b, b + 1) if 0 <= q < n_out}):  # check sees its peak)
            if kind[k][0] == "i":
                o[k] = src[kind[k][1] + (1 if kind[k][2] >= 0.5 else 0)]
                fixed.append(k)
        c25b = hc.check(o, st) if fixed else c25
        write_mp4(R / "clips" / f"{dst}.mp4", o, 25, crf=12, preset="slow")
        # check image: the 8 frames with the most hand change (where a break would show), lower 2/3 of the window
        A, miss, dip = hc.series(o, st)
        score = miss + np.clip(1 - dip, 0, None)
        top = sorted(np.argsort(-score)[:8].tolist())
        y0 = int(H * 0.3)
        tw = 300
        th = int(tw * (H - y0) / W)
        sh = Image.new("RGB", (tw * len(top), th + 18), "white")
        for q, k in enumerate(top):
            sh.paste(Image.fromarray(o[k, y0:]).resize((tw, th), Image.LANCZOS), (q * tw, 18))
            ImageDraw.Draw(sh).text((q * tw + 4, 3), f"f{k} {kind[k][0]} miss {miss[k]:.2f} dip {dip[k]:.2f}",
                                    fill=(200, 0, 0) if k in c25b["bad"] else (0, 0, 0))
        idx = np.linspace(0, n_out - 1, 8).round().astype(int)
        strip = np.concatenate([o[i, ::4, ::4] for i in idx], 1)
        prev = Path(f"/tmp/{dst}_small.mp4")
        write_mp4(prev, o[:, ::2, ::2], 25, crf=23)
        files[f"avbody3/clips/{dst}_strip.jpg"] = _jpg(Image.fromarray(strip), 88)
        files[f"avbody3/check/{dst}_hands.jpg"] = _jpg(sh, 88)
        files[f"avbody3/clips/{dst}_small.mp4"] = prev.read_bytes()
        gh = hc.rest_ghost(o[:, ::2, ::2], st[::2, ::2])  # ghost of the resting hands (5 Dec, g_praise)
        r = {"name": name, "out": dst, "speed": sp, "frames16": n, "frames25": n_out, "rife_s": rife_s,
             "hands16": c16, "hands25_raw": c25, "hands25": c25b, "fixed_with_original": fixed,
             "ok16": not c16["bad"], "ok25": not c25b["bad"], "ghost": gh, "ok_ghost": not gh["bad"]}
        _log(f"rife {json.dumps(r)}")
        res.append(r)
    work.commit()
    return [m.done({"jobs": res, "files": files})]


@app.function(image=gen_image, gpu="L4", volumes={"/work": work}, cpu=8, memory=65536, timeout=2400,
              scaledown_window=2, retries=0)
def ab_chain3(plan: list, n_total: int, root: str, clipdir: str, wav: str, out: str) -> dict:
    """6 Dec: body chain from a per-sentence gesture plan (hyb/avbody.chain_plan), no deglitch, no speed retime."""
    import numpy as np

    sys.path.insert(0, "/root")
    from hyb import avbody as ab

    m = Meter("ab_chain3", 8, 64, "L4")
    R = Path(root)
    names = sorted({p["clip"] for p in plan})
    clips = {nm: read_mp4(Path(clipdir) / f"{nm}.mp4") for nm in names}
    fr, segs, rep = ab.chain_plan(clips, plan, n_total)
    write_mp4(Path(out), fr, 25, crf=12, audio=wav, preset="slow")
    small = Path("/tmp/chain_small.mp4")
    write_mp4(small, fr[:, ::2, ::2], 25, crf=24, audio=wav)
    g = fr[:, ::4, ::4].astype(np.float32).mean(3)
    D = np.r_[0.0, np.abs(np.diff(g, axis=0)).mean((1, 2))]
    work.commit()
    return m.done({"segments": segs, **rep, "frames": int(len(fr)), "step_median": round(float(np.median(D[1:])), 3),
                   "step_max_ratio": round(float(D.max() / max(np.median(D[1:]), 1e-3)), 2),
                   "files": {f"avbody3/{Path(out).stem}_small.mp4": small.read_bytes()}})


@app.function(image=gen_image, volumes={"/work": work}, cpu=8, memory=16384, timeout=1800, retries=0)
def ab_sbs2(a: str, b: str, la: str, lb: str, out: str, wav: str, caps: list = None) -> dict:
    """Side by side of two 1080p demos (960x540 each), labels on top, one audio; caps [[t0, t1, text]] are written
    at the bottom of the right side (the planned gesture of the sentence being spoken)."""
    import subprocess

    import cv2
    import numpy as np

    m = Meter("ab_sbs2", 8, 16)

    def reader(p):
        return subprocess.Popen(["ffmpeg", "-v", "error", "-i", p, "-vf", "scale=960:540:flags=area", "-f", "rawvideo",
                                 "-pix_fmt", "rgb24", "-"], stdout=subprocess.PIPE)
    ra, rb = reader(a), reader(b)
    w = subprocess.Popen(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "1920x540", "-r",
                          "25", "-i", "-", "-i", wav, "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-crf", "20",
                          "-preset", "medium", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-shortest",
                          "-movflags", "+faststart", out], stdin=subprocess.PIPE)
    fs = 960 * 540 * 3
    n = 0
    while True:
        xa, xb = ra.stdout.read(fs), rb.stdout.read(fs)
        if len(xa) < fs or len(xb) < fs:
            break
        A = np.frombuffer(xa, np.uint8).reshape(540, 960, 3).copy()
        B = np.frombuffer(xb, np.uint8).reshape(540, 960, 3).copy()
        for im, t in ((A, la), (B, lb)):
            cv2.putText(im, t, (16, 36), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (30, 30, 30), 2, cv2.LINE_AA)
        cap = next((c[2] for c in (caps or []) if c[0] <= n / 25 < c[1]), None)
        if cap:
            cv2.putText(B, cap, (16, 520), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (0, 0, 160), 2, cv2.LINE_AA)
        w.stdin.write(np.concatenate([A, B], 1).tobytes())
        n += 1
    w.stdin.close()
    w.wait()
    work.commit()
    return m.done({"frames": n, "out": out, "files": {f"avbody3/{Path(out).name}": Path(out).read_bytes()}})


@app.function(image=gen_image, gpu="L40S", volumes={"/work": work}, cpu=8, memory=65536, timeout=2400, retries=0,
              scaledown_window=2)
def ab_compose2(job: dict) -> dict:
    """v2 compose. Every window frame is matted (BiRefNet) and put on ONE clean plate with edge decontamination
    (out = I + (1 - a)(plate - local wall)): no wall patches, no halo, no window edges. Face detail restore after
    AVTR-1, on a soft ellipse inside the AVTR-1 crop: span2 (2xNomosUni SPAN, the owner's upscaler) from a 2x
    downscale, + an unsharp amount calibrated on sampled frames so face / body sharpness lands in 1.0-1.3, + fine
    grain. Writes the demo, a 'plain' version (matte only, no face restore) for the A/B score, stills, side-by-side.
    job: root, face (window mp4 with audio; <face>.crops.json beside it), x0, plate {c, sigma}, tag, frames,
    headonly, body (window mp4 for the body sharpness numbers), start (window png), target [lo, hi]."""
    import subprocess

    import numpy as np
    import torch
    import torch.nn.functional as F
    from PIL import Image
    from spandrel import ModelLoader
    from torchvision.transforms.functional import gaussian_blur

    sys.path.insert(0, "/root")
    from hyb import avbody as ab
    from hyb.matte import Matter

    m = Meter("ab_compose2", 8, 64, "L40S")
    R = Path(job["root"])
    tag = job.get("tag", "demo")
    x0 = int(job["x0"])
    face = read_mp4(job["face"])
    if job.get("frames"):
        face = face[:int(job["frames"])]
    n, H, W = face.shape[:3]
    crops = json.loads(Path(job["face"] + ".crops.json").read_text())
    plate_np = ab.plate(np.array(job["plate"]["c"]), job["plate"]["sigma"]).astype(np.float32)
    plate = torch.from_numpy(plate_np).cuda().permute(2, 0, 1)[None]
    PW = plate[:, :, :, x0:x0 + W]
    t0 = time.time()
    alpha = Matter()(face, batch=8)
    matte_s = round(time.time() - t0, 1)
    wf = Path("/work/post/2xNomosUni_span_multijpg.pth")
    if not wf.exists():
        import urllib.request
        wf.parent.mkdir(parents=True, exist_ok=True)
        urllib.request.urlretrieve("https://github.com/Phhofm/models/releases/download/2xNomosUni_span_multijpg/"
                                   "2xNomosUni_span_multijpg.pth", wf)
    sr = ModelLoader().load_from_file(str(wf))
    sr.model.half().cuda().eval()
    yy, xx = torch.meshgrid(torch.arange(H, device="cuda", dtype=torch.float32),
                            torch.arange(W, device="cuda", dtype=torch.float32), indexing="ij")
    gen = torch.Generator("cuda").manual_seed(0)

    def gb(x, s):
        k = int(4 * s) * 2 + 1
        return gaussian_blur(x, [k, k], [s, s])

    def comp(i, a_prev):
        I = torch.from_numpy(face[i]).cuda().permute(2, 0, 1)[None].float()
        a = torch.from_numpy(alpha[i]).cuda()[None, None].float() / 255
        if a_prev is not None:  # light temporal smoothing where the matte barely changes (edge shimmer)
            a = torch.where((a - a_prev).abs() < 0.2, 0.5 * (a + a_prev), a)
        bg = (a < 0.03).float()
        ws = gb(bg, 6)
        B = torch.where(ws > 0.02, gb(I * bg, 6) / ws.clamp_min(1e-3), PW)
        out = torch.where(a < 0.03, PW, I + (1 - a) * (PW - B))
        return out, a

    def restore(O, i, u, grain=1.0, k=1.0):
        c = crops[i] if i < len(crops) else None
        if c is None or (u is None):
            return O
        cx, cy, side = c
        fs = side / 2.4
        fy = cy + 0.1 * fs
        half = int(0.8 * fs) // 2 * 2
        xa, ya = max(0, int(cx) - half), max(0, int(fy) - half)
        xb, yb = min(W, int(cx) + half), min(H, int(fy) + half)
        xb, yb = xa + (xb - xa) // 2 * 2, ya + (yb - ya) // 2 * 2
        if xb - xa < 32 or yb - ya < 32:
            return O
        X = O[:, :, ya:yb, xa:xb] / 255
        with torch.no_grad():
            Rr = sr.model(F.interpolate(X, scale_factor=0.5, mode="area").half()).float().clamp(0, 1)
        if Rr.shape[-2:] != X.shape[-2:]:
            Rr = F.interpolate(Rr, size=X.shape[-2:], mode="bilinear", align_corners=False)
        Y = X + k * (Rr - X)
        Y = Y + u * (Y - gb(Y, 1.0))
        Y = Y + grain / 255 * torch.randn((1, 1, *Y.shape[-2:]), device="cuda", generator=gen)
        e = ((xx[ya:yb, xa:xb] - cx) / (0.46 * fs)) ** 2 + ((yy[ya:yb, xa:xb] - fy) / (0.62 * fs)) ** 2
        mk = ((1.15 - e.sqrt()) / 0.3).clamp(0, 1)[None, None]
        out = O.clone()
        out[:, :, ya:yb, xa:xb] = (X * (1 - mk) + Y.clamp(0, 1) * mk) * 255
        return out

    def canvas(O):
        out = plate.clone()
        out[:, :, :, x0:x0 + W] = O
        return out[0, :, 4:1084].permute(1, 2, 0).clamp(0, 255).round().byte().cpu().numpy()

    # calibration of the unsharp amount on sampled frames (face / body sharpness on the 1080 frame, as reported)
    lo, hi = job.get("target", [1.0, 1.3])
    samp = list(range(5, n, max(1, n // 16)))[:16]
    base = {}
    for i in samp:
        base[i], _ = comp(i, None)
    cal = []
    for u in (None, 0.0, 0.15, 0.3, 0.45, 0.6, 0.8, 1.0, 1.5):
        rs = []
        for i in samp:
            r = ab.sharp_report(canvas(restore(base[i], i, u)))
            if r.get("face_over_body"):
                rs.append(r["face_over_body"])
        cal.append({"u": u, "ratio_median": round(float(np.median(rs)), 2) if rs else None, "n": len(rs)})
    ok = [c for c in cal if c["u"] is not None and c["ratio_median"] and lo <= c["ratio_median"] <= hi]
    pick = (min(ok, key=lambda c: abs(c["ratio_median"] - (lo + hi) / 2)) if ok else
            min([c for c in cal if c["u"] is not None and c["ratio_median"]],
                key=lambda c: abs(c["ratio_median"] - (lo + hi) / 2)))
    u = pick["u"]
    _log(f"face restore calibration {cal} -> u {u}")
    audio = job.get("wav") or job["face"]

    def writer(path, w, h, crf):
        return subprocess.Popen(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{w}x{h}",
                                 "-r", "25", "-i", "-", "-i", str(audio), "-map", "0:v", "-map", "1:a", "-c:v",
                                 "libx264", "-crf", str(crf), "-preset", "medium", "-pix_fmt", "yuv420p", "-c:a", "aac",
                                 "-b:a", "160k", "-shortest", "-movflags", "+faststart", str(path)],
                                stdin=subprocess.PIPE)

    demo, plain = R / f"{tag}_1080.mp4", R / f"{tag}_plain_1080.mp4"
    wd, wpl = writer(demo, 1920, 1080, 17), writer(plain, 1920, 1080, 17)
    times = [t for t in (1.0, 6.0, 12.0, 18.0, 24.0, 30.0) if t * 25 < n]
    samples, psamples, a_prev = {}, {}, None
    t0 = time.time()
    for i in range(n):
        O, a_prev = comp(i, a_prev)
        P_ = canvas(O)
        D_ = canvas(restore(O, i, u))
        wd.stdin.write(D_.tobytes())
        wpl.stdin.write(P_.tobytes())
        for ts in times:
            if abs(i / 25 - ts) < 0.02:
                samples[ts], psamples[ts] = D_, P_
    for w in (wd, wpl):
        w.stdin.close()
        w.wait()
    loop_s = round(time.time() - t0, 1)
    body = read_mp4(job["body"]) if job.get("body") else None
    sharp = {"start_frame": ab.sharp_report(np.asarray(Image.open(job["start"]).convert("RGB"))),
             "body_chain": {str(t): ab.sharp_report(body[int(t * 25)]) for t in times} if body is not None else {},
             "plain": {str(t): ab.sharp_report(f) for t, f in psamples.items()},
             "demo": {str(t): ab.sharp_report(f) for t, f in samples.items()}}
    files = {f"avbody2/still_{tag}_{int(t):02d}s.jpg": _jpg(Image.fromarray(f), 92) for t, f in samples.items()}
    if samples:
        k = sorted(samples)
        strip = np.concatenate([np.asarray(Image.fromarray(samples[t]).resize((480, 270))) for t in k], 1)
        files[f"avbody2/strip_{tag}.jpg"] = _jpg(Image.fromarray(strip), 90)
        fcl = []
        for t in k:  # face close-ups, plain (top) vs restored (bottom)
            fb = (sharp["demo"][str(t)] or {}).get("face_box")
            if fb:
                x, y, w_, h_ = fb
                cx_, cy_, s_ = x + w_ // 2, y + h_ // 2, int(w_ * 0.8)
                a_ = psamples[t][max(0, cy_ - s_):cy_ + s_, max(0, cx_ - s_):cx_ + s_]
                b_ = samples[t][max(0, cy_ - s_):cy_ + s_, max(0, cx_ - s_):cx_ + s_]
                if a_.shape == b_.shape and a_.size:
                    fcl.append(np.concatenate([np.asarray(Image.fromarray(a_).resize((300, 300))),
                                               np.asarray(Image.fromarray(b_).resize((300, 300)))], 0))
        if fcl:
            files[f"avbody2/face_plain_top_restored_bottom_{tag}.jpg"] = _jpg(Image.fromarray(np.concatenate(fcl, 1)), 92)
    sbs = None
    if job.get("headonly"):
        import cv2
        sbs = R / f"sbs_{tag}.mp4"
        sp = writer(sbs, 2000, 720, 20)
        ho = read_mp4(job["headonly"])
        dm = read_mp4(demo)
        for i in range(len(dm)):
            h = ho[min(i, len(ho) - 1)]
            L = cv2.resize(h, (720, 720), interpolation=cv2.INTER_AREA)
            Rr = cv2.resize(dm[i], (1280, 720), interpolation=cv2.INTER_AREA)
            cv2.putText(L, "AVTR-1 head only (now)", (14, 34), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (255, 255, 255), 2)
            cv2.putText(Rr, "AVTR-1 face on the moving body (v2)", (14, 34), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (40, 40, 40), 2)
            sp.stdin.write(np.concatenate([L, Rr], 1).tobytes())
        sp.stdin.close()
        sp.wait()
        files[f"avbody2/sbs_headonly_vs_body_{tag}.mp4"] = sbs.read_bytes()
    work.commit()
    files[f"avbody2/teacher_avtr_body_{tag}.mp4"] = demo.read_bytes()
    return m.done({"frames": n, "size": [W, H], "matte_s": matte_s, "loop_s": loop_s, "calibration": cal, "u": u,
                   "sharpness": sharp, "demo": str(demo), "plain": str(plain), "sbs": str(sbs) if sbs else None,
                   "files": files})


# ------------------------------------------------------------------------------------------------ character factory
# 5 Dec (owner GO): a new character from one photo, automatically (modal_factory.py runs the steps; these are the GPU /
# MediaPipe parts that need this file's images). Deployed as the app "avatar-factory-gpu" (HYB_STAGE=factory).
M2_PORTRAIT = "/root/inputs/teacher_m2_portrait.jpg"
SQ_Y0 = 40  # teacher_m2_portrait_sq.png = teacher_m2_portrait.jpg[40:888, :] (the live AVTR-1 portrait)


@app.function(image=lp_image, volumes={"/work": work}, cpu=4, memory=8192, timeout=600, retries=0)
def fac_photo(path: str, out_dir: str) -> dict:
    """Photo check: exactly one face, frontal, sharp, not small. Writes <out_dir>/photo_check.jpg."""
    import cv2
    import mediapipe as mp
    import numpy as np
    from PIL import Image, ImageDraw, ImageOps

    sys.path.insert(0, "/root")
    from hyb import realism as rz
    from hyb.lips import FaceTrack

    m = Meter("fac_photo", 4, 8)
    od = Path(out_dir)
    od.mkdir(parents=True, exist_ok=True)
    try:
        im = ImageOps.exif_transpose(Image.open(path)).convert("RGB")
    except Exception as e:  # noqa: BLE001
        return m.done({"ok": False, "why": "not_image", "detail": repr(e)[:200]})
    rgb = np.asarray(im)
    H, W = rgb.shape[:2]
    det = mp.solutions.face_detection.FaceDetection(model_selection=1, min_detection_confidence=0.5)
    r = det.process(rgb)
    faces = []
    for d in r.detections or []:
        b = d.location_data.relative_bounding_box
        faces.append({"box": [int(b.xmin * W), int(b.ymin * H), int(b.width * W), int(b.height * H)],
                      "score": round(float(d.score[0]), 3)})
    faces = [f for f in faces if f["box"][2] * f["box"][3] > 0.002 * W * H or f["score"] > 0.8]
    res = {"size": [W, H], "faces": len(faces), "boxes": [f["box"] for f in faces]}
    why = None
    if min(W, H) < 400:
        why = "image_small"
    elif not faces:
        why = "no_face"
    elif len(faces) > 1:
        why = "many_faces"
    yaw = pitch = sharp = None
    if faces:
        x, y, w, h = max(faces, key=lambda f: f["box"][2] * f["box"][3])["box"]
        res["face_px"] = int(w)
        lm = FaceTrack().landmarks(rgb)
        p = rz.head_pose(lm, W, H) if lm is not None else None
        if p is not None:
            yaw, pitch = round(float(p[0]), 1), round(float(p[1]), 1)
        g = cv2.cvtColor(rgb[max(0, y):y + h, max(0, x):x + w], cv2.COLOR_RGB2GRAY)
        if g.size:
            g = cv2.resize(g, (256, int(256 * g.shape[0] / max(g.shape[1], 1))), interpolation=cv2.INTER_AREA)
            sharp = round(float(cv2.Laplacian(g.astype(np.float64), cv2.CV_64F).var()), 1)
        res.update(yaw=yaw, pitch=pitch, face_sharpness=sharp)
        if why is None:
            if w < 56:
                why = "face_small"
            elif yaw is None or abs(yaw) > 15 or abs(pitch) > 28:  # pitch reads ~15 on level studio portraits
                why = "not_frontal"
            elif sharp is not None and sharp < 25:
                why = "blurry"
    res["ok"], res["why"] = why is None, why
    sh = im.copy()
    sh.thumbnail((720, 720))
    k = sh.width / W
    dr = ImageDraw.Draw(sh)
    for f in faces:
        x, y, w, h = f["box"]
        dr.rectangle([x * k, y * k, (x + w) * k, (y + h) * k], outline=(0, 200, 0) if why is None else (220, 0, 0),
                     width=3)
    txt = (f"faces {len(faces)}  face {res.get('face_px')} px  yaw {yaw}  pitch {pitch}  sharp {sharp}  -> "
           f"{'OK' if why is None else why}")
    canvas = Image.new("RGB", (sh.width, sh.height + 26), "white")
    canvas.paste(sh, (0, 26))
    ImageDraw.Draw(canvas).text((6, 6), txt, fill=(0, 0, 0))
    canvas.save(od / "photo_check.jpg", quality=90)
    work.commit()
    return m.done(res)


def _paste_edge(keep, chin):
    """Per column: the first row below the chin where the kept photo falls under half (the paste's lower edge on
    the neck), -1 where the column has no paste below the chin."""
    import numpy as np
    sub = keep[chin:] < 0.5
    has = (keep[chin:] >= 0.9).any(0) & sub.any(0)
    return np.where(has, chin + sub.argmax(0), -1)


def neck_band(final, raw, keep, chin, d=14):
    """5 Dec (Salma's neck line): a horizontal tone step across the neck where the pasted photo ends. Per neck
    column, the brightness step from d px above to d px below the paste edge in the final frame minus the edit's own
    step there (light falling off down a neck is not a seam); skin on both sides in photo-ish and edit. Median |step|
    in grey levels (0 when under 10 columns). Salma s13/s14 19.5/18.4, the male test 13.0 (both visible lines);
    tone-matched 3.0-4.7."""
    import cv2
    import numpy as np
    from hyb import handcheck as hc
    lum = lambda x: (0.299 * x[..., 0] + 0.587 * x[..., 1] + 0.114 * x[..., 2]).astype(np.float32)  # noqa: E731
    u8 = lambda x: np.asarray(x).clip(0, 255).astype(np.uint8)  # noqa: E731
    H = keep.shape[0]
    Lf, Le = cv2.GaussianBlur(lum(final), (0, 0), 2), cv2.GaussianBlur(lum(raw), (0, 0), 2)
    sk = hc.skin(u8(raw)) & hc.skin(u8(final))
    ye = _paste_edge(keep, chin)
    xs = np.nonzero((ye - d >= 0) & (ye + d < H))[0]
    xs = xs[sk[ye[xs] - d, xs] & sk[ye[xs] + d, xs]]
    if len(xs) < 10:
        return 0.0
    st = (Lf[ye[xs] + d, xs] - Lf[ye[xs] - d, xs]) - (Le[ye[xs] + d, xs] - Le[ye[xs] - d, xs])
    return round(float(np.median(np.abs(st))), 1)


def neck_tone_match(pre, raw, keep, chin):
    """5 Dec (Salma's neck line): the photo's neck was ~25 grey levels darker than the edit's, and the paste fades
    out over ~20 px, so a band showed across the neck. Below the chin, the kept photo's low frequencies (blur 10 px,
    skin in both only) are shifted onto the edit's, fading in from 0 at the chin to full at the paste edge; the
    face and the skin texture (high frequencies) stay the photo's."""
    import cv2
    import numpy as np
    from hyb import handcheck as hc
    u8 = lambda x: np.asarray(x).clip(0, 255).astype(np.uint8)  # noqa: E731
    H, W = keep.shape
    sk = (hc.skin(u8(pre)) & hc.skin(u8(raw))).astype(np.float32)
    num = cv2.GaussianBlur((raw - pre) * sk[..., None], (0, 0), 10)
    den = cv2.GaussianBlur(sk, (0, 0), 10)[..., None]
    corr = num / np.maximum(den, 1e-3) * (den > 0.05)
    ye = _paste_edge(keep, chin)
    yy = np.arange(H, dtype=np.float32)[:, None]
    w = np.where(ye[None] > chin, np.clip((yy - chin) / np.maximum(ye[None] - chin, 1), 0, 1), 0).astype(np.float32)
    w = cv2.GaussianBlur(w, (0, 0), 3)
    return pre + corr * w[..., None]


def straight_edge(img, alpha, thr=40.0):
    """6 Dec (Salma's sleeve): the longest run, in px, of a body/wall edge that stays in exactly one column (vertical)
    or one row (horizontal): a paste or canvas boundary. Edge = a local maximum of the brightness step (over thr grey
    levels, within 3 px) inside the matte's soft band. Real contours wander off a column within 46 px (male default
    teacher 46, test frames 29-44); Salma's sleeve 71 (x=888), her s13 121 (x=398): the ends of extend_body's 70 px
    column copy."""
    import cv2
    import numpy as np
    img = np.asarray(img, np.float32)
    lum = cv2.GaussianBlur(0.299 * img[..., 0] + 0.587 * img[..., 1] + 0.114 * img[..., 2], (0, 0), 1)
    band = (alpha > 0.05) & (alpha < 0.95)
    band = cv2.dilate(band.astype(np.uint8), np.ones((7, 7), np.uint8)) > 0
    band[:4] = band[-4:] = False
    band[:, :4] = band[:, -4:] = False
    out = {}
    for name, ax in (("vertical_px", 1), ("horizontal_px", 0)):
        g = np.abs(np.roll(lum, -1, ax) - np.roll(lum, 1, ax))
        loc = (g >= cv2.dilate(g, np.ones((1, 7) if ax == 1 else (7, 1), np.float32))) & (g > thr) & band
        m = loc if ax == 1 else loc.T
        run, best = np.zeros(m.shape[1], np.int32), 0
        for row in m:
            run = np.where(row, run + 1, 0)
            best = max(best, int(run.max()))
        out[name] = best
    return out


def seam_check(pre, raw, keep, a_raw, a_pre, a_fin, chin, final=None):
    """Where the kept photo meets the edit, what the final frame shows: a ghost (inside the person, in the feather
    band, a double image: 2 min(k, 1-k) |photo - edit| over SEAM_GHOST_STEP grey levels), and a chunk (kept pixels
    where photo and edit disagree on person vs wall: a pasted piece of collar or lapel, or photo wall over the
    edited jacket). Pixel counts at the 1088 window + ok. Calibrated 5 Dec on 7 start frames (2 photos x head+neck
    / inner face / the old rectangle, with and without the edit lined up): the visibly bad ones have chunk >= 1787
    or ghost >= 1822, the clean ones chunk <= 388 and ghost <= 1192. With final: also the neck band (a tone step
    across the neck at the paste's lower edge, see neck_band), under SEAM_NECK_MAX."""
    import numpy as np
    lum = lambda x: (0.299 * x[..., 0] + 0.587 * x[..., 1] + 0.114 * x[..., 2]).astype(np.float32)  # noqa: E731
    band = (keep > 0.05) & (keep < 0.95)
    person = (a_fin > 0.3) & (a_pre > 0.5) & (a_raw > 0.5)
    vis = 2 * np.minimum(keep, 1 - keep) * np.abs(lum(pre) - lum(raw))
    ghost = band & person & (vis > SEAM_GHOST_STEP)
    chunk = (keep > 0.3) & (a_fin > 0.3) & (((a_pre > 0.5) & (a_raw < 0.2)) | ((a_pre < 0.2) & (a_raw > 0.5)))
    g, c = int(ghost.sum()), int(chunk.sum())
    r = {"ghost_px": g, "chunk_px": c, "ok": bool(g < SEAM_GHOST_MAX and c < SEAM_CHUNK_MAX)}
    if final is not None:
        r["neck_band"] = neck_band(final, raw, keep, chin)
        se = straight_edge(final, a_fin)
        r["straight_px"] = max(se.values())
        r["ok"] = r["ok"] and r["neck_band"] < SEAM_NECK_MAX and r["straight_px"] < SEAM_STRAIGHT_MAX
    return r


SEAM_GHOST_STEP, SEAM_GHOST_MAX, SEAM_CHUNK_MAX, SEAM_NECK_MAX = 18.0, 1500, 600, 8.0  # see seam_check
SEAM_STRAIGHT_MAX = 60  # px, see straight_edge


def register_edit(pre, raw, keep):
    """5 Dec: Qwen's edit comes back slightly zoomed or shifted (Salma: 0.90x, or 28 px), so the kept photo head sat
    on a neck and collar that did not line up (the shoulder seam). Affine fit (OpenCV ECC) of the edit onto the
    photo on the kept face area at half size; the edit is warped onto the photo. Skipped (edit unchanged) when ECC
    fails or the fit is implausible (scale outside 0.8-1.25, shift over 80 px)."""
    import cv2
    import numpy as np
    lum = lambda x: (0.299 * x[..., 0] + 0.587 * x[..., 1] + 0.114 * x[..., 2]).astype(np.float32)  # noqa: E731
    a = cv2.GaussianBlur(lum(pre), (0, 0), 2)[::2, ::2]
    b = cv2.GaussianBlur(lum(raw), (0, 0), 2)[::2, ::2]
    m = (keep > 0.6).astype(np.uint8)[::2, ::2]
    W = np.eye(2, 3, dtype=np.float32)
    try:
        _, W = cv2.findTransformECC(a, b, W, cv2.MOTION_AFFINE,
                                    (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 200, 1e-6), m, 5)
    except cv2.error as e:
        return raw, {"skipped": repr(e)[:120]}
    W[:, 2] *= 2
    sc = float(np.sqrt(abs(np.linalg.det(W[:, :2]))))
    info = {"scale": round(sc, 3), "shift": [round(float(W[0, 2]), 1), round(float(W[1, 2]), 1)]}
    if not (0.8 < sc < 1.25) or np.abs(W[:, 2]).max() > 80:
        return raw, {**info, "skipped": "implausible fit"}
    d0 = float(np.abs(lum(pre) - lum(raw))[keep > 0.6].mean())
    out = cv2.warpAffine(raw, W, (raw.shape[1], raw.shape[0]), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP,
                         borderMode=cv2.BORDER_REPLICATE)
    d1 = float(np.abs(lum(pre) - lum(out))[keep > 0.6].mean())
    if d1 >= d0:
        return raw, {**info, "skipped": "no better", "face_diff": [round(d0, 1), round(d1, 1)]}
    return out, {**info, "face_diff": [round(d0, 1), round(d1, 1)]}


def halo_check(win, plate, a_fin, o):
    """Ring just outside the person's matte edge vs the clean plate: a light or dark halo shows as a difference."""
    import numpy as np
    from scipy.ndimage import binary_dilation
    m = a_fin > 0.5
    ring = binary_dilation(m, iterations=6) & ~binary_dilation(m, iterations=2)
    if ring.sum() < 50:
        return 0.0
    w = win[:, o:o + m.shape[1]].astype(np.float32)
    p = plate[:, o:o + m.shape[1]].astype(np.float32)
    return round(float(np.abs(w - p).mean(axis=-1)[ring].mean()), 2)


_FAC_PIPE = None


@app.function(image=gen_image, gpu="H100", volumes={"/work": work}, cpu=8, memory=65536, timeout=1800,
              scaledown_window=2, retries=0)
def fac_start(cfg: dict) -> dict:
    """Start frame for a new character, the v1 + v2 steps on any photo: the photo is aligned to the current
    teacher's portrait (face size and place), small faces are upscaled 2x first (span2), the real pixels are kept and
    the rest painted by Qwen-Image-Edit-2511 (waist up, hands together at the waist), sharpness matched, then the
    person is cut out (BiRefNet) and put on ONE clean wall plate in the 1280x1088 window (x0 388) with edge
    decontamination. Also the 848x848 live portrait (the current teacher's crop). cfg: photo, dir, she, seeds."""
    import cv2
    import numpy as np
    import torch
    from PIL import Image, ImageOps
    from scipy.ndimage import binary_erosion

    sys.path.insert(0, "/root")
    from hyb import avbody as ab
    from hyb.matte import Matter

    m = Meter("fac_start", 8, 64, "H100")
    D = Path(cfg["dir"])
    D.mkdir(parents=True, exist_ok=True)
    photo = np.asarray(ImageOps.exif_transpose(Image.open(cfg["photo"])).convert("RGB"))
    ref = np.asarray(Image.open(M2_PORTRAIT).convert("RGB"))
    RH, RW = ref.shape[:2]
    fr = ab.face_box(ref)
    fp = ab.face_box(photo)
    if fp is None:
        return m.done({"error": "no face found for alignment"})
    log = {"ref_face": list(fr), "photo_face": list(fp)}
    s = fr[2] / fp[2]
    if s > 1.6:  # small face: crop to what lands in the canvas, 2x super-resolution (span2), then align
        from spandrel import ModelLoader
        cx, cy = fp[0] + fp[2] / 2, fp[1] + fp[3] / 2
        rcx, rcy = fr[0] + fr[2] / 2, fr[1] + fr[3] / 2
        x0 = int(max(0, cx - rcx / s - 8))
        y0 = int(max(0, cy - rcy / s - 8))
        x1 = int(min(photo.shape[1], cx + (RW - rcx) / s + 8))
        y1 = int(min(photo.shape[0], cy + (RH - rcy) / s + 8))
        crop = photo[y0:y1, x0:x1]
        wf = Path("/work/post/2xNomosUni_span_multijpg.pth")
        if not wf.exists():
            import urllib.request
            wf.parent.mkdir(parents=True, exist_ok=True)
            urllib.request.urlretrieve("https://github.com/Phhofm/models/releases/download/2xNomosUni_span_multijpg/"
                                       "2xNomosUni_span_multijpg.pth", wf)
        sr = ModelLoader().load_from_file(str(wf))
        sr.model.half().cuda().eval()
        with torch.no_grad():
            x = torch.from_numpy(crop).cuda().permute(2, 0, 1)[None].half() / 255
            y = sr.model(x).float().clamp(0, 1)
        photo = (y[0].permute(1, 2, 0) * 255).round().byte().cpu().numpy()
        del sr
        torch.cuda.empty_cache()
        fp = ab.face_box(photo) or (int((fp[0] - x0) * 2), int((fp[1] - y0) * 2), fp[2] * 2, fp[3] * 2)
        s = fr[2] / fp[2]
        log["upscaled_2x"] = {"crop": [x0, y0, x1, y1], "face_after": list(fp)}
    # similarity transform: the photo's face box onto the reference face box (848x1264 portrait coordinates)
    tx = fr[0] + fr[2] / 2 - s * (fp[0] + fp[2] / 2)
    ty = fr[1] + fr[3] / 2 - s * (fp[1] + fp[3] / 2)
    A = np.float32([[s, 0, tx], [0, s, ty]])
    por = cv2.warpAffine(photo, A, (RW, RH), flags=cv2.INTER_LANCZOS4 if s >= 1 else cv2.INTER_AREA,
                         borderMode=cv2.BORDER_REPLICATE)
    cov = cv2.warpAffine(np.ones(photo.shape[:2], np.uint8), A, (RW, RH), flags=cv2.INTER_NEAREST,
                         borderMode=cv2.BORDER_CONSTANT, borderValue=0)
    rows = np.nonzero(cov.mean(1) > 0.98)[0]
    bottom = int(rows.max()) + 1 if len(rows) else RH
    por = por[:max(bottom, int(fr[1] + 2.2 * fr[3]))]  # rows the photo does not cover are painted, not replicated
    log.update(scale=round(float(s), 3), canvas_rows=int(por.shape[0]))
    Image.fromarray(por).save(D / "aligned.png")
    sq = np.asarray(Image.fromarray(np.pad(por, ((0, max(0, SQ_Y0 + RW - por.shape[0])), (0, 0), (0, 0)),
                                           mode="edge")[SQ_Y0:SQ_Y0 + RW]))
    Image.fromarray(sq).save(D / "portrait_sq.png")  # the live AVTR-1 portrait, framed like the current teacher's
    matter = Matter()
    pre, known, alpha, wc, rect, sig = ab.place(por, matter(por)[0])
    inp, keep = ab.masks(rect)
    # keep the REAL pixels of the head, neck and collar only (any photo's arms may cross the portrait's edges, which
    # left a hard seam on the shoulders); the edit redraws the rest and its unedited parts stay close to the photo
    fxw, fyw = ab.PX + ab.S * (fr[0] + fr[2] / 2), ab.PY + ab.S * fr[1]
    fww, fhw = ab.S * fr[2], ab.S * fr[3]
    # 5 Dec (Salma): a rectangle down to the collar still took the photo's shoulders, which never line up with the
    # edited body (ghost shoulder edges, a pasted jacket chunk). Keep only the head, hair and the neck: an ellipse
    # over the head + a neck column narrower than the shoulders, ending above the collar; the edit draws the rest.
    yy_, xx_ = np.mgrid[0:keep.shape[0], 0:keep.shape[1]].astype(np.float32)
    fcy = fyw + 0.5 * fhw
    CHIN = fyw + 1.05 * fhw
    head = (((xx_ - fxw) / (0.72 * fww)) ** 2 + ((yy_ - fcy) / (0.62 * fhw)) ** 2) <= 1.0
    head |= (yy_ < fcy) & (np.abs(xx_ - fxw) <= 0.72 * fww)  # hair up to the window top
    neck = (np.abs(xx_ - fxw) <= 0.30 * fww) & (yy_ >= fcy) & (yy_ <= CHIN + 0.22 * fhw)
    k2 = cv2.GaussianBlur((head | neck).astype(np.float32), (0, 0), 6)
    if cfg.get("keep_mode") == "face":  # variant B: only the inner face (brows to chin, cheek to cheek), wide feather
        inner = (((xx_ - fxw) / (0.36 * fww)) ** 2 + ((yy_ - (fyw + 0.58 * fhw)) / (0.44 * fhw)) ** 2) <= 1.0
        k2 = cv2.GaussianBlur(inner.astype(np.float32), (0, 0), 8)
    if cfg.get("keep_mode") == "rect":  # the old (pre 5 Dec) rectangle, kept only to prove the seam check
        k2 = np.zeros_like(keep)
        k2[:int(min(rect[3] - ab.BAND, fyw + 1.45 * fhw)),
           int(max(rect[0], fxw - 1.0 * fww)):int(min(rect[2], fxw + 1.0 * fww))] = 1
        k2 = cv2.GaussianBlur(k2, (0, 0), 10)
        keep = np.minimum(keep, k2)
        keep[:int(fyw)] = np.maximum(keep[:int(fyw)], k2[:int(fyw)])
        k2 = keep
    keep = np.minimum(keep, k2)
    pre = ab.extend_body(pre, alpha, rect, soft=cfg.get("keep_mode") != "rect")  # soft: no straight sleeve edge
    pre_img = Image.fromarray(pre.round().clip(0, 255).astype(np.uint8))
    from diffusers import QwenImageEditPlusPipeline
    t = time.time()
    global _FAC_PIPE  # one copy per warm container: a second load on a reused container ran out of GPU memory
    if _FAC_PIPE is None:
        import gc
        gc.collect()
        torch.cuda.empty_cache()
        _FAC_PIPE = QwenImageEditPlusPipeline.from_pretrained(QWEN_EDIT[0], revision=QWEN_EDIT[1],
                                                              torch_dtype=torch.bfloat16).to("cuda")
    pipe = _FAC_PIPE
    log["qwen_load_s"] = round(time.time() - t, 1)
    who, pos = ("woman", "her") if cfg.get("she") else ("man", "his")
    prompt = (f"Make the lower part of this photo natural and photorealistic: the same {who} seen from the waist up, "
              f"standing straight and relaxed, facing the camera, {pos} arms hanging naturally close to {pos} body, "
              f"both hands visible at the bottom of the picture, resting loosely together in front of {pos} waist. "
              f"The same clothes with the same colours and the same fabric texture. Plain light grey studio wall, "
              f"the same soft even studio light and colours, sharp natural detail, real photograph. Keep the "
              f"framing, the camera distance, {pos} size and position, and everything above {pos} chest exactly "
              f"the same; do not zoom out.")
    neg = ("blurry, soft focus, smooth plastic texture, painting, illustration, CGI, 3d render, extra hands, extra "
           "fingers, missing fingers, deformed hands, fused fingers, extra arms, crossed arms, hands in pockets, "
           "holding objects, text, watermark, logo, frame border, vignette, dark shadow on the wall, different "
           "clothes, different person, zoomed out, full body, legs, trousers, smaller person, wide shot")
    cands = []
    for seed in cfg.get("seeds", [13, 14]):
        t = time.time()
        g = torch.Generator("cuda").manual_seed(seed)
        out = pipe(image=[pre_img], prompt=prompt, negative_prompt=neg, true_cfg_scale=4.0, num_inference_steps=40,
                   height=ab.WS, width=ab.WS, generator=g).images[0]
        raw = np.asarray(out.convert("RGB").resize((ab.WS, ab.WS), Image.LANCZOS), np.float32)
        reg = {"skipped": "old rectangle"}
        if cfg.get("keep_mode") != "rect":  # the edit drifts a little (size, place): line it up on the face
            raw, reg = register_edit(pre, raw, keep)
        a_raw = matter(raw)[0].astype(np.float32) / 255
        a_pre = matter(pre.round().clip(0, 255).astype(np.uint8))[0].astype(np.float32) / 255
        kk = keep.copy()
        if cfg.get("keep_mode") in (None, "", "neck"):  # below the chin: photo only where photo AND edit show the person
            below = cv2.GaussianBlur((yy_ > CHIN).astype(np.float32), (0, 0), 4)
            both = cv2.GaussianBlur(np.minimum(a_raw, a_pre), (0, 0), 2)
            kk = keep * (1 - below) + keep * below * both
        pk = pre if cfg.get("keep_mode") == "rect" else neck_tone_match(pre, raw, kk, int(CHIN))  # the neck line
        comb = pk * kk[..., None] + raw * (1 - kk[..., None])
        final, steps = ab.match_sharp(comb, 1 - kk, sig, 2.0)
        fa = matter(final)[0].astype(np.float32) / 255
        seam = seam_check(pk, raw, kk, a_raw, a_pre, fa, int(CHIN), final=final)
        np.savez_compressed(D / f"start_s{seed}_dbg.npz", pre=pk.round().clip(0, 255).astype(np.uint8),
                            pre0=pre.round().clip(0, 255).astype(np.uint8),
                            raw=raw.round().clip(0, 255).astype(np.uint8), keep=kk.astype(np.float16),
                            a_raw=(a_raw * 255).astype(np.uint8), a_pre=(a_pre * 255).astype(np.uint8),
                            fa=(fa * 255).astype(np.uint8), chin=np.array([int(CHIN)]))
        wall = binary_erosion(fa < 0.02, iterations=16)
        c2 = ab.wall_fit(final.astype(np.float32), wall)  # canvas coordinates (window at X0 580)
        X0V2, WW = 388, 1280
        plate = ab.plate(c2, sig)[:, X0V2:X0V2 + WW]
        B = ab.wall_render(c2, ab.WS, ab.WS, ox=ab.X0)
        win = plate.copy()
        o = ab.X0 - X0V2
        a3 = fa[..., None]
        win[:, o:o + ab.WS] = np.where(a3 < 0.02, plate[:, o:o + ab.WS],
                                       final + (1 - a3) * (plate[:, o:o + ab.WS] - B))
        start = win.clip(0, 255).round().astype(np.uint8)
        name = f"start_s{seed}"
        Image.fromarray(start).save(D / f"{name}.png")
        (D / f"{name}_plate.json").write_text(json.dumps({"c": c2.tolist(), "sigma": sig, "x0": X0V2, "ww": WW,
                                                           "wh": ab.WS}))
        rep = ab.sharp_report(start)
        seam.update(halo_ring_diff=halo_check(start, plate, fa, o))
        seam["ok"] = seam["ok"] and seam["halo_ring_diff"] < 8.0
        cands.append({"name": name, "seed": seed, "s": round(time.time() - t, 1), "seam": seam, "register": reg,
                      "face_over_body": rep.get("face_over_body"), "sharp": rep, "match_steps": steps[-1:]})
        _log(f"fac_start {name}: {json.dumps(cands[-1])[:600]}")
    import gc
    gc.collect()
    torch.cuda.empty_cache()
    work.commit()
    return m.done({"log": log, "cands": cands})


@app.function(image=lp_image, gpu="L4", volumes={"/work": work}, cpu=8, memory=16384, timeout=900, retries=0,
              scaledown_window=2)
def fac_judge(photo: str, cands: list, out_jpg: str) -> dict:
    """Start-frame candidates against the photo: likeness (face embedding cosine), one face, yaw, hands visible.
    Writes a check image: photo | candidates (chosen one marked)."""
    import mediapipe as mp
    import numpy as np
    from PIL import Image, ImageDraw, ImageOps

    sys.path.insert(0, "/root")
    from hyb import heads
    from hyb import realism as rz

    m = Meter("fac_judge", 8, 16)
    ident = heads.Identity()
    ph = np.asarray(ImageOps.exif_transpose(Image.open(photo)).convert("RGB"))
    lp = heads.landmarks_video([ph])[0]
    e0 = ident.embed(ph, lp) if lp is not None else None
    hands = mp.solutions.hands.Hands(static_image_mode=True, max_num_hands=4, min_detection_confidence=0.5)
    det = mp.solutions.face_detection.FaceDetection(model_selection=1, min_detection_confidence=0.5)
    out = []
    for c in cands:
        im = np.asarray(Image.open(c["path"]).convert("RGB"))
        H, W = im.shape[:2]
        lm = heads.landmarks_video([im])[0]
        cos = float(ident.embed(im, lm) @ e0) if (lm is not None and e0 is not None) else None
        p = rz.head_pose(lm, W, H) if lm is not None else None
        nh = len(hands.process(im).multi_hand_landmarks or [])
        nf = len(det.process(im).detections or [])
        out.append({**c, "likeness": round(cos, 3) if cos is not None else None, "hands": nh, "faces": nf,
                    "yaw": round(float(p[0]), 1) if p is not None else None})
    th = 300
    tiles = [("photo", Image.fromarray(ph))] + [(c["name"], Image.open(c["path"]).convert("RGB")) for c in out]
    ws = [int(th * t.width / t.height) for _, t in tiles]
    sheet = Image.new("RGB", (sum(ws), th + 40), "white")
    x = 0
    for (n, t), w, c in zip(tiles, ws, [None] + out):
        sheet.paste(t.resize((w, th)), (x, 40))
        txt = n if c is None else (f"{n}: likeness {c['likeness']}  face/body {c.get('face_over_body')}  "
                                   f"hands {c['hands']}")
        ImageDraw.Draw(sheet).text((x + 4, 4), txt[:60], fill=(0, 0, 0))
        if c is not None:
            ImageDraw.Draw(sheet).text((x + 4, 20), txt[60:120], fill=(0, 0, 0))
        x += w
    Path(out_jpg).parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out_jpg, quality=90)
    work.commit()
    return m.done({"cands": out})


# ------------------------------------------------------------------------------------------------ live body data
# 5 Dec live half-body plan: every gesture clip is composed ONCE (matte + clean plate, the preview framing scaled to
# the 1280x720 stream) and its per-frame LivePortrait source features (crop, keypoints, appearance volume) are stored,
# so the live server only retargets the face (AVTR-1) onto ready frames.
LB_W, LB_H = 1280, 720
LB_CLIPS = ["g_listen", "g_explain", "g_emphasis", "g_count", "g_point", "g_ask", "g_praise", "g_encourage"]


@app.function(image=gen_image, gpu="L40S", volumes={"/work": work}, cpu=8, memory=65536, timeout=2400, retries=0,
              scaledown_window=2)
def lb_compose(job: dict) -> dict:
    """job: clips (dir with g_*.mp4, 1280x1088 window at 25 fps), start (window png), plate {c, sigma, x0}, out."""
    import subprocess

    import cv2
    import numpy as np
    import torch

    sys.path.insert(0, "/root")
    from hyb import avbody as ab
    from hyb.matte import Matter

    m = Meter("lb_compose", 8, 64, "L40S")
    out = Path(job["out"])
    out.mkdir(parents=True, exist_ok=True)
    x0 = int(job["plate"]["x0"])
    plate = torch.from_numpy(ab.plate(np.array(job["plate"]["c"]), job["plate"]["sigma"]).astype(np.float32)).cuda()
    plate = plate.permute(2, 0, 1)[None]
    matter = Matter()

    def compose(frames):
        n, H, W = frames.shape[:3]
        alpha = matter(frames, batch=8)
        PW = plate[:, :, :, x0:x0 + W]
        res, a_prev = np.empty((n, LB_H, LB_W, 3), np.uint8), None
        for i in range(n):
            I = torch.from_numpy(frames[i]).cuda().permute(2, 0, 1)[None].float()
            a = torch.from_numpy(alpha[i]).cuda()[None, None].float() / 255
            if a_prev is not None:
                a = torch.where((a - a_prev).abs() < 0.2, 0.5 * (a + a_prev), a)
            a_prev = a
            bg = (a < 0.03).float()
            k = 49
            blur = lambda x: torch.nn.functional.avg_pool2d(x, k, 1, k // 2, count_include_pad=False)  # noqa: E731
            ws = blur(bg)
            B = torch.where(ws > 0.02, blur(I * bg) / ws.clamp_min(1e-3), PW)
            O = torch.where(a < 0.03, PW, I + (1 - a) * (PW - B))
            c = plate.clone()
            c[:, :, :, x0:x0 + W] = O
            c = c[0, :, 4:1084].permute(1, 2, 0).clamp(0, 255).round().byte().cpu().numpy()
            res[i] = cv2.resize(c, (LB_W, LB_H), interpolation=cv2.INTER_AREA)
        return res

    def write(frames, path):
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{LB_W}x{LB_H}",
                        "-r", "25", "-i", "-", "-c:v", "libx264", "-crf", "8", "-preset", "medium", "-pix_fmt",
                        "yuv444p", str(path)], input=frames.tobytes(), check=True)

    from PIL import Image
    st = np.asarray(Image.open(job["start"]).convert("RGB"))[None]
    s0 = compose(st)[0]
    Image.fromarray(s0).save(out / "start720.png")
    info = json.loads((out / "clips.json").read_text()) if (out / "clips.json").exists() else {}
    for nm in job.get("names", LB_CLIPS):  # src_of: a replacement clip under another name (g_praise <- g_praise_v2)
        fr = read_mp4(Path(job["clips"]) / f"{(job.get('src_of') or {}).get(nm, nm)}.mp4")
        c = compose(fr)
        write(c, out / f"{nm}.mp4")
        d0 = float(np.abs(c[0].astype(np.int16) - s0).mean())
        d1 = float(np.abs(c[-1].astype(np.int16) - s0).mean())
        info[nm] = {"frames": len(c), "first_vs_start": round(d0, 2), "last_vs_start": round(d1, 2)}
        _log(f"lb_compose {nm}: {info[nm]}")
    (out / "clips.json").write_text(json.dumps(info))
    work.commit()
    return m.done({"clips": info, "out": str(out)})


LB_RUNNER = r"""
# Per-frame LivePortrait source features of the composed 1280x720 clips (det, landmarks, 512 crop, appearance volume,
# keypoints): exactly what the live renderer would otherwise compute per frame.
import json, sys, time
from pathlib import Path
import cv2, imageio_ffmpeg, numpy as np, torch
from avtr1_renderer.avatar_loader import AvatarLoader, _img_crop_to_bchw256
from avtr1_renderer.avtr1_artifact_manager import get_artifact_manager
from avtr1_renderer.components.liveportrait.motion_extractor import extract_motion
from avtr1_renderer.models.appearance_extractor import AEInput

cfg = json.loads(Path(sys.argv[1]).read_text())
D = Path(cfg["dir"])
mgr = get_artifact_manager()
mgr.ensure_all_artifacts(workers=4)
LD = AvatarLoader(engine_files={k: mgr.get_artifact_path(k) for k in (
    "insightface_det", "landmark106", "landmark203", "appearance_extractor", "motion_extractor")},
    out_h=720, out_w=1280, max_dim=1280)
KP = ("kp", "exp", "scale", "t", "pitch", "yaw", "roll", "R")


def feats(rgb):
    crop, M, _ = LD._crop_512(rgb.astype(np.float64))
    t = torch.from_numpy(_img_crop_to_bchw256(crop)).cuda()
    f_s = LD.appearance(AEInput(image=t.contiguous())).pred
    kp = extract_motion(t, motion=LD.motion)
    return f_s, kp, M


info = {}
for nm in ["start720"] + cfg["names"]:
    t0 = time.perf_counter()
    if nm == "start720":
        frames = [cv2.cvtColor(cv2.imread(str(D / "start720.png")), cv2.COLOR_BGR2RGB)]
    else:
        rd = imageio_ffmpeg.read_frames(str(D / f"{nm}.mp4"), pix_fmt="rgb24")
        meta = next(rd)
        frames = [np.frombuffer(b, np.uint8).reshape(720, 1280, 3) for b in rd]
    F, K, M, bad, last = [], {k: [] for k in KP}, [], [], None
    for i, rgb in enumerate(frames):
        try:
            f_s, kp, Mc = feats(rgb)
            last = (f_s, kp, Mc)
        except Exception as e:  # no face: reuse the previous frame's features (counted)
            bad.append(i)
            if last is None:
                raise
            f_s, kp, Mc = last
        F.append(f_s.half().cpu())
        for k in KP:
            K[k].append(getattr(kp, k).float().cpu())
        M.append(torch.from_numpy(np.asarray(Mc, np.float32)))
    torch.save({"f_s": torch.cat(F), "kp": {k: torch.cat(v) for k, v in K.items()}, "M": torch.stack(M),
                "bad": bad, "n": len(frames)}, D / f"{nm}.feat.pt")
    info[nm] = {"frames": len(frames), "bad": len(bad), "s": round(time.perf_counter() - t0, 1)}
    print(nm, info[nm], flush=True)
print("LB_JSON " + json.dumps(info), flush=True)
"""


@app.function(image=av_image, gpu="L40S", volumes={"/work": work}, cpu=8, memory=32768, timeout=2400, retries=0,
              secrets=AV_HF, scaledown_window=2)
def lb_feat(job: dict) -> dict:
    """job: dir (from lb_compose), names. Writes <name>.feat.pt beside each clip."""
    import subprocess

    m = Meter("lb_feat", 8, 32, "L40S")
    store = Path("/work/avtr1/L40S")
    env = {**os.environ, "AVTR1_LOCAL_STORAGE": str(store)}
    Path("/tmp/lb_cfg.json").write_text(json.dumps({"dir": job["dir"], "names": job.get("names", LB_CLIPS)}))
    Path("/tmp/lb_runner.py").write_text(LB_RUNNER)
    pr = subprocess.Popen(AV_PIXI + ["/tmp/lb_runner.py", "/tmp/lb_cfg.json"], cwd="/opt/avtr1", env=env,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    tail, info = [], None
    for line in pr.stdout:
        if line.startswith("LB_JSON "):
            info = json.loads(line[8:])
        else:
            print(line.rstrip()[:300], flush=True)
            tail = (tail + [line.rstrip()[:300]])[-30:]
    rc = pr.wait()
    if rc != 0 or info is None:
        return m.done({"rc": rc, "error": "\n".join(tail)})
    work.commit()
    return m.done({"clips": info, "dir": job["dir"]})


# ------------------------------------------------------------------------------------------------ main
@app.function(image=modal.Image.debian_slim(python_version="3.11"), cpu=2, memory=4096, timeout=1800,
              volumes={"/v/avatar-hybrid-work": work, "/v/avatar-wan-cache": wancache, "/v/avatar-sync-work": syncvol,
                       "/v/avatar-assembly-work": asmvol, "/v/avatar-head-work": hwvol})
def vol_usage(depth: int = 3, min_gb: float = 0.05) -> dict:
    """Read-only size report of the avatar volumes: every directory down to `depth` that holds >= min_gb, with its
    newest file time (UTC), so stale data can be told from data in use."""
    import datetime

    m = Meter("vol_usage", 2, 4)
    rows = []
    for vol in sorted(Path("/v").iterdir()):
        sizes, newest = {}, {}
        for f in vol.rglob("*"):
            try:
                if not f.is_file():
                    continue
                st = f.stat()
            except OSError:
                continue
            parts = f.relative_to(vol).parts
            for d in range(0, min(depth, len(parts) - 1) + 1):
                k = "/".join(parts[:d]) or "."
                sizes[k] = sizes.get(k, 0) + st.st_size
                newest[k] = max(newest.get(k, 0), st.st_mtime)
        for k in sorted(sizes):
            if sizes[k] / 1e9 >= min_gb or k == ".":
                rows.append({"vol": vol.name, "path": k, "gb": round(sizes[k] / 1e9, 2),
                             "newest": datetime.datetime.utcfromtimestamp(newest[k]).strftime("%Y-%m-%d %H:%M")})
    return m.done({"rows": rows})


@app.function(image=modal.Image.debian_slim(python_version="3.11"), cpu=2, memory=4096, timeout=1800,
              volumes={"/work": work})
def work_clean(paths: list) -> dict:
    """Deletes the listed paths (relative to the avatar-hybrid-work volume) and commits. Only this volume is writable."""
    import shutil

    m = Meter("work_clean", 2, 4)
    done = {}
    for rel in paths:
        p = Path(os.path.normpath(Path("/work") / rel))  # /work is itself a mount symlink: no resolve()
        if ".." in Path(rel).parts or not str(p).startswith("/work/") or p == Path("/work"):
            done[rel] = "refused"
            continue
        if not p.exists():
            done[rel] = "missing"
            continue
        gb = (sum(f.stat().st_size for f in p.rglob("*") if f.is_file()) if p.is_dir() else p.stat().st_size) / 1e9
        shutil.rmtree(p) if p.is_dir() else p.unlink()
        done[rel] = f"deleted {gb:.2f} GB"
    work.commit()
    return m.done({"deleted": done})


@app.local_entrypoint()
def main(stage: str = "frame", arg: str = "", cfg: str = "avatar-hybrid/run.json", out: str = "out"):
    conf = json.loads(Path(cfg).read_text())
    dst = Path(out)
    dst.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    res = {"stage": stage, "arg": arg}

    def save(files):
        for n, b in files.items():
            p = dst / n
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(b)

    def run_pipeline():
        ch = conf["chain"]
        r = chain_fn.remote(ch["use"], ch["n_total"], False)
        save(r.pop("files"))
        res["chain"] = r
        res["fetch"] = musetalk_fetch.remote()
        r = lips_fn.remote("blend")
        save(r.pop("files"))
        res["lips"] = r
        tag = conf["final"].get("tag", "blend")
        fc = final_fn.spawn(conf["final"]["src"].replace("{tag}", tag), tag)
        b = conf["bench"]
        fns = {"T4": bench_t4, "L4": bench_l4, "A10G": bench_a10, "L40S": bench_l40s}
        calls = [(g, fns[g].spawn(b.get("tag", "blend"), b["secs"], b["streams"])) for g in fns] if b.get("on") else []
        r = fc.get()
        save(r.pop("files"))
        res["final"] = r
        res["bench"] = {}
        for g, c in calls:
            try:
                res["bench"][g] = c.get()
            except Exception as e:  # noqa: BLE001
                res["bench"][g] = {"error": repr(e)[:400]}

    if stage == "frame":
        res["fetch"] = [fetch_fn.remote("birefnet"), fetch_fn.remote("qwen")]
        r = frame_fn.remote(conf["frame"])
        save(r.pop("files"))
        res["frame"] = r
    elif stage == "pick":
        res["pick"] = pick_frame.remote(arg or conf["start_frame"])
    elif stage in ("wantest", "clips") and conf.get("start_frame"):
        res["pick"] = pick_frame.remote(conf["start_frame"])
    if stage == "wantest":
        tc = conf["wantest"]
        jobs = [(f"test_{c}_{'flf' if last else 'i2v'}_s{seed}", c, seed, last, tc["frames"], tc["steps"])
                for c, seed in tc["clips"].items() for last in (False, True)]
        r, files = run_clips(jobs)
        save(files)
        res["clips"] = r
    if stage == "clips":
        cc = conf["clips"]
        only = set(arg.split(",")) if arg else None
        jobs = [(f"{c}_s{seed}", c, seed, cc["last"], cc["frames"], cc["steps"])
                for c, seeds in cc["library"].items() for seed in seeds if not only or c in only]
        r, files = run_clips(jobs)
        save(files)
        res["clips"] = r
    elif stage in ("wantest", "clips", "frame", "pick"):
        pass
    elif stage == "prep":
        names = arg.split(",") if arg else conf["prep"]
        k = max(1, len(names) // 3 + (len(names) % 3 > 0))
        calls = [prep_fn.spawn(names[i:i + k]) for i in range(0, len(names), k)]
        res["prep"] = []
        for c in calls:
            r = c.get()
            save(r.pop("files"))
            res["prep"].append(r)
    elif stage == "chain":
        ch = conf["chain"]
        res["chain"] = []
        for hard in ([False, True] if arg == "both" else [arg == "hard"]):
            r = chain_fn.remote(ch["use"], ch["n_total"], hard)
            save(r.pop("files"))
            res["chain"].append(r)
    elif stage == "lips":
        res["fetch"] = musetalk_fetch.remote()
        r = lips_fn.remote(arg or "blend")
        save(r.pop("files"))
        res["lips"] = r
    elif stage == "lipstest":  # dry run of the mouth path + one bench on the Wan dry-run clip
        res["copy"] = copy_fn.remote("/work/clips/test_point_mid_i2v_s501.mp4", "/work/chain/window_test.mp4")
        res["fetch"] = musetalk_fetch.remote()
        r = lips_fn.remote("test")
        save(r.pop("files"))
        res["lips"] = r
        res["bench"] = bench_l4.remote("test", 4, [2, 4, 8])
    elif stage in ("bigtest", "big"):
        bc = conf["big"]
        _log("stage 1: CPU weight prep (returns at once if /work/a14b_light_bf16/done.json exists)")
        res["prep"] = prep_a14b.remote()
        _log(f"prep: {res['prep']}")
        w = WanA14B()
        lib = bc["test"] if stage == "bigtest" else bc["library"]
        jobs = [(f"{c}_A14B_s{seed}", c, seed, bc["frames"], bc["steps"], "/work/frame/start.png")
                for c, seeds in lib.items() for seed in seeds]
        res["clips"] = []
        for args, r in zip(jobs, w.gen.starmap(jobs, return_exceptions=True)):
            if isinstance(r, Exception):
                print("clip failed", args[0], repr(r)[:600], flush=True)
                res["clips"].append({"name": args[0], "error": repr(r)[:600]})
                continue
            save({f"clips/{r['name']}_small.mp4": r.pop("mp4_small"), f"clips/{r['name']}_strip.jpg": r.pop("strip")})
            res["clips"].append(r)
            print(json.dumps(r), flush=True)
        pairs = [(p[0], p[1]) for p in bc.get("compare", [])]
        if pairs:
            save(face_compare.remote(pairs)["files"])
        if stage == "big" and bc.get("then"):  # prep the new clips, then chain -> lips -> final with conf["chain"]
            names = [c["name"] for c in res["clips"] if "error" not in c] + bc.get("prep_extra", [])
            _log(f"prep {names}")
            r = prep_fn.remote(names)
            save(r.pop("files"))
            res["prep"] = r
            run_pipeline()
    elif stage == "mclips":  # MEDIUM test clips: A14B Lightning + the same clip at full A14B (40 steps)
        mc = conf["mclips"]
        res["copy"] = copy_fn.remote(f"/work/mframe/{mc['start']}.png", "/work/mframe/start.png")
        st = "/work/mframe/start.png"
        jobs = [(f"{c}_L_s{seed}", c, seed, 81, 4, st) for c, seed in mc["light"].items()]
        fjobs = [(f"{c}_F_s{seed}", c, seed, 81, 40, st) for c, seed in mc["full"].items()]
        full_calls = [WanA14BFull().gen.spawn(*j) for j in fjobs]
        res["clips"] = []
        for args, r in zip(jobs, WanA14B().gen.starmap(jobs, return_exceptions=True)):
            if isinstance(r, Exception):
                res["clips"].append({"name": args[0], "error": repr(r)[:600]})
                continue
            save({f"clips/{r['name']}_small.mp4": r.pop("mp4_small"), f"clips/{r['name']}_strip.jpg": r.pop("strip")})
            res["clips"].append(r)
            _log(json.dumps(r))
        for j, c in zip(fjobs, full_calls):
            try:
                r = c.get()
                save({f"clips/{r['name']}_small.mp4": r.pop("mp4_small"), f"clips/{r['name']}_strip.jpg": r.pop("strip")})
                res["clips"].append(r)
                _log(json.dumps(r))
            except Exception as e:  # noqa: BLE001
                res["clips"].append({"name": j[0], "error": repr(e)[:600]})
        pairs = [(f"{c}_L_s{seed}", f"{c}_F_s{seed}") for c, seed in mc["full"].items()]
        save(face_compare.remote(pairs, (280, 60, 560, 420), True)["files"])
    elif stage == "bake":
        bc = conf["bake"]
        res["prep"] = bake_prep.remote(bc["clips"], bc["t0"], bc["secs"])
        res["fh_fetch"] = fh_fetch.remote()
        names = list(bc["clips"])
        res["fh"] = fh_l40s.remote(names, bc["fh_types"], True)
        r = bake_run.remote(names, bc["starts"], bc["fh_types"])
        save(r.pop("files"))
        res["bake"] = r
    elif stage == "bakebench":  # live speed of Ditto (online) and FlashHead on L4 / A10G / L40S
        bc = conf["bake"]
        nm = list(bc["clips"])[0]
        calls = {"ditto_L4": ditto_l4.spawn(nm), "ditto_A10G": ditto_a10.spawn(nm), "ditto_L40S": ditto_l40s.spawn(nm),
                 "fh_L4": fh_l4.spawn([nm], ["lite"]), "fh_A10G": fh_a10.spawn([nm], ["lite"])}
        res["bench"] = {}
        for k, c in calls.items():
            try:
                res["bench"][k] = c.get()
            except Exception as e:  # noqa: BLE001
                res["bench"][k] = {"error": repr(e)[:400]}
    elif stage in ("fhcost", "fhcost8"):  # FlashHead Lite cost: students per L4 / T4, Sage / FP8, then their sync
        fc = conf["fhcost"]  # fhcost8 = the FP8 runs only (own job and image: a vLLM install problem stays there)
        fns = {"L4_bf16": fhc_l4_bf16, "L4_sage": fhc_l4_sage, "L4_fp8": fhc_l4_fp8, "T4_bf16": fhc_t4_bf16}
        calls = {k: fns[k].spawn(v, fc["secs"], fc["save"]) for k, v in fc["runs"].items()
                 if k.endswith("_fp8") == (stage == "fhcost8")}
        res["cost"] = {}
        for k, c in calls.items():
            try:
                res["cost"][k] = c.get()
            except Exception as e:  # noqa: BLE001
                res["cost"][k] = {"error": repr(e)[:600]}
            _log(f"fhcost {k}: {json.dumps(res['cost'][k])[:3000]}")
        tags = sorted({FHC_TAG[k.split('_')[1]] for k, v in res["cost"].items()
                       if v.get("saved")} - {"lite"})
        if tags:
            bc = conf["bake"]
            r = bake_run.remote(fc["save"], {n: bc["starts"][n] for n in fc["save"]}, ["lite"] + tags, True)
            save(r.pop("files"))
            res["quality"] = r
    elif stage == "realism":  # the head stays the clip's own (m1 paste / m2 LivePortrait) vs the current paste
        rc, bc = conf["realism"], conf["bake"]
        r = realism_run.remote(rc["clips"], {k: bc["starts"][k] for k in rc["clips"]}, rc.get("lp_variants"),
                               rc.get("skip_m1", False))
        save(r.pop("files"))
        res["realism"] = r
    elif stage == "whole":  # B: Live Avatar (whole person from one image + audio) offline, then the same metrics
        wc = conf["whole"]
        res["fetch"] = la_fetch.remote()
        calls = {r["tag"]: la_run.spawn(r["tag"], r["image"], wc["t0"], wc["secs"], r.get("size", "720*400"))
                 for r in wc["runs"]}
        res["la"], vids = {}, {}
        for tag, c in calls.items():
            try:
                r = c.get()
            except Exception as e:  # noqa: BLE001
                r = {"error": repr(e)[:600]}
            f = r.pop("files", None)  # bytes must travel in "files": Meter.done stringifies everything else
            if f:
                save(f)
                vids[f"la_{tag}"] = r["video"]
            res["la"][tag] = r
            _log(f"la {tag}: {json.dumps(r)[:3000]}")
        if vids:
            r = whole_score.remote(vids, wc["start"])
            save(r.pop("files"))
            res["score"] = r
    elif stage == "longcat":  # LongCat-Video-Avatar 1.6 offline, scored like B
        lc = conf["longcat"]
        res["fetch"] = lc_fetch.remote()
        _log(f"lc fetch: {json.dumps(res['fetch'])[:3000]}")
        calls = {r["tag"]: lc_run.with_options(gpu=r.get("gpu", "H100"), timeout=r.get("timeout", 5400)).spawn(r["tag"], r["image"], lc["t0"], r.get("secs", lc["secs"]), r.get("resolution", "480p"),
                                        r.get("extra"), lc.get("prompts", {}).get(r.get("prompt", "")),
                                        [f"{lc['expr_base']} {e}" for e in lc["expressions"][r["expr"]]]
                                        if r.get("expr") else None, r.get("text_cfg")) for r in lc["runs"]}
        res["lc"], vids = {}, {}
        for tag, c in calls.items():
            try:
                r = c.get()
            except Exception as e:  # noqa: BLE001
                r = {"error": repr(e)[:600]}
            f = r.pop("files", None)
            if f:
                save(f)
                vids[f"lc_{tag}"] = r["video"]
            res["lc"][tag] = r
            _log(f"lc {tag}: {json.dumps(r)[:3000]}")
        if vids:
            r = whole_score.remote(vids, lc["start"])
            save(r.pop("files"))
            res["score"] = r
    elif stage == "aura":  # AURA streaming test: live speed + the LongCat metrics
        au = conf["aura"]
        res["fetch"] = au_fetch.remote(sorted({r["model"] for r in au["runs"]}))
        _log(f"au fetch: {json.dumps(res['fetch'])[:2000]}")
        res["au"], vids, tsets = {}, {}, {}
        if au.get("tts"):  # speech made first; runs name a set with "tts"
            tc = au["tts"]
            try:
                o = tts_run.remote(tc["ref"], tc["ref_t"], tc["jobs"], tc["sets"])
            except Exception as e:  # noqa: BLE001
                o = {"error": repr(e)[:1500]}
            f = o.pop("files", None)
            if f:
                save(f)
            res["tts"], tsets = o, o.get("sets", {})
            _log(f"tts: {json.dumps(o, ensure_ascii=False)[:3000]}")
        if au.get("ds"):  # datasets needed by this run, fetched to the volume first
            res["ds"] = ds_fetch.remote(au["ds"])
            _log(f"ds: {json.dumps(res['ds'], ensure_ascii=False)[:1500]}")
        for k, e in au.get("emo", {}).items():  # acted emotional speech, joined from files on the volume
            try:
                tsets[k] = emo_audio.remote(k, e["url"], e["picks"])
            except Exception as ex:  # noqa: BLE001
                tsets[k] = {"error": repr(ex)[:800]}
            res.setdefault("emo", {})[k] = tsets[k]
            _log(f"emo {k}: {json.dumps(tsets[k])[:2000]}")
        for r in au["runs"]:  # one after another (spending rule)
            if r.get("tts"):
                if "path" not in tsets.get(r["tts"], {}):
                    res["au"][r["tag"]] = {"error": "no speech"}
                    continue
                r = dict(r, audio=tsets[r["tts"]]["path"], t0=0.0, secs=tsets[r["tts"]]["secs"])
            try:
                cp = None
                if r.get("expr"):  # expression timeline (first 3.72 s, then every 3.2 s) -> one prompt per chunk
                    ex, fpc = au["expressions"][r["expr"]], 16
                    fps = 25 if "5b" in r["model"] else 16
                    cp = []
                    for c in range(120):
                        t = 0.0 if c == 0 else (fpc - 3 + (c - 1) * fpc) / fps + 0.5 * fpc / fps
                        i = 0 if t < 3.72 else min(len(ex) - 1, 1 + int((t - 3.72) / 3.2))
                        cp.append(f"{au['expr_base']} {ex[i]}")
                o = au_run.with_options(gpu=r.get("gpu", "H100")).remote(
                    r["tag"], r["model"], r["image"], r.get("t0", au["t0"]), r.get("secs", au["secs"]), r.get("prompt"),
                    r.get("compile", True), cp, r.get("text_cfg"), r.get("lora"), r.get("lora_scale", 1.0),
                    _lora_sched(au, r), r.get("opts"), r.get("audio"))
            except Exception as e:  # noqa: BLE001
                o = {"error": repr(e)[:600]}
            f = o.pop("files", None)
            if f:
                save(f)
                vids[f"au_{r['tag']}"] = o["video"]
            res["au"][r["tag"]] = o
            _log(f"au {r['tag']}: {json.dumps(o)[:3000]}")
        if vids:
            try:
                o = whole_score.remote(vids, au["start"])
                save(o.pop("files"))
                res["score"] = o
            except Exception as e:  # noqa: BLE001
                res["score"] = {"error": repr(e)[:600]}
    elif stage == "avtr":  # AVTR-1 on our portrait: live speed + the same metrics as AURA
        av = conf["avtr"]
        res["fetch"] = av_fetch.remote()
        _log(f"av fetch: {json.dumps(res['fetch'])[:3000]}")
        if res["fetch"].get("rc") == 0:
            try:
                pre = av.get("presets", {})
                jl = []
                for j in av["jobs"]:  # preset names -> expression dicts
                    j = dict(j)
                    if j.get("preset"):
                        j["expr"] = pre[j.pop("preset")]
                    if j.get("tl_auto"):
                        j["tl_auto"] = [pre[x] for x in j["tl_auto"]]
                    jl.append(j)
                o = av_run.with_options(gpu=av.get("gpu", "L40S")).remote(av["image"], jl, av.get("rebuild", False))
            except Exception as e:  # noqa: BLE001
                o = {"error": repr(e)[:1500]}
            f = o.pop("files", None)
            res["av"] = o
            _log(f"av: {json.dumps(o)[:4000]}")
            if f:
                save(f)
                vids = {f"av_{n}": r["video"] for n, r in o["jobs"].items()
                        if not any(j["name"] == n and j.get("audio") == "silence" for j in av["jobs"])}
                try:
                    o = whole_score.remote(vids, av["start"])
                    save(o.pop("files"))
                    res["score"] = o
                except Exception as e:  # noqa: BLE001
                    res["score"] = {"error": repr(e)[:600]}
    elif stage == "avbody":  # 5 Dec: AVTR-1 face on a waist-up moving teacher (offline demo); arg = frame|smoke|demo
        abc = conf["avbody"]
        pre = conf["avtr"]["presets"]
        portrait = "/root/inputs/teacher_m2_portrait.jpg"
        if arg == "frame":
            r = ab_frame_fn.remote(abc["frame"])
            save(r.pop("files"))
            res["frame"] = r
        else:
            r = ab_prep.remote(abc)
            save(r.pop("files"))
            res["prep"] = r
            _log(f"prep: {json.dumps(r)[:3000]}")
            tl = [[t, pre[x]] for t, x in r["tl"]]
            want = {abc["smoke"]["clip"]: abc["smoke"]["seed"]} if arg == "smoke" else abc["clips"]
            jobs = [(n, n, sd, str(AB / "start.png"), True, 81) for n, sd in want.items() if n not in r["have_clips"]]
            res["clips"] = []
            if jobs:
                for args, c in zip(jobs, WanA14B().gen_b.starmap(jobs, return_exceptions=True)):
                    if isinstance(c, Exception):
                        res["clips"].append({"name": args[0], "error": repr(c)[:800]})
                        _log(f"clip {args[0]} FAILED {c!r}"[:800])
                        continue
                    save({f"avbody/clips/{c['name']}_small.mp4": c.pop("mp4_small"),
                          f"avbody/clips/{c['name']}_strip.jpg": c.pop("strip")})
                    res["clips"].append(c)
                    _log(json.dumps(c))
            if arg == "smoke":
                sm = abc["smoke"]
                f = ab_face.remote({"body": str(AB / "clips" / f"{sm['clip']}.mp4"), "wav": str(AB / "demo.wav"),
                                    "t0": 0.0, "secs": sm["secs"], "tl": tl, "out": str(AB / "smoke_face.mp4"),
                                    "frames": int(sm["secs"] * 25), "lip_base": abc.get("lip_base", "frame")})
                res["face"] = f
                _log(f"face: {json.dumps(f)[:3000]}")
                if f.get("out"):
                    sc = whole_score.remote({"ab_smoke_face": f["out"]}, portrait)
                    save(sc.pop("files"))
                    res["score"] = sc
            else:
                import random
                rng = random.Random(abc.get("speed_seed", 5))
                seq = [[c, round(rng.uniform(0.9, 1.1), 3)] for c in abc["seq"]]
                ch = ab_chain.remote(seq, r["n_frames"])
                save(ch.pop("files"))
                res["chain"] = ch
                _log(f"chain: {json.dumps(ch)[:3000]}")
                fc = ab_face.spawn({"body": str(AB / "body_win.mp4"), "wav": str(AB / "demo.wav"), "tl": tl,
                                    "out": str(AB / "face_win.mp4"), "frames": r["n_frames"],
                                    "lip_base": abc.get("lip_base", "frame")})
                ho = av_run.with_options(gpu="L40S").spawn(
                    "/root/inputs/teacher_m2_portrait_sq.png",
                    [{"name": "ab_headonly", "audio": str(AB / "demo.wav"), "t0": 0.0, "secs": r["secs"], "tl": tl,
                      "no19": True}], False)
                f = fc.get()
                res["face"] = f
                _log(f"face: {json.dumps(f)[:3000]}")
                h = ho.get()
                hf = h.pop("files", None) or {}
                save(hf)
                res["headonly"] = h
                if f.get("out"):
                    cp = ab_compose.remote(f["out"], str(WHOLE / "av_ab_headonly.mp4"))
                    save(cp.pop("files"))
                    res["compose"] = cp
                    _log(f"compose: {json.dumps(cp)[:3000]}")
                    sc = whole_score.remote({"ab_demo": cp["demo"], "ab_headonly": str(WHOLE / "av_ab_headonly.mp4"),
                                             "ab_body_only": str(AB / "body_win.mp4")}, portrait)
                    save(sc.pop("files"))
                    res["score"] = sc
    elif stage == "avbody2":  # 5 Dec, v2 of the waist-up demo (owner fix list); arg = smoke|demo
        abc = {**conf["avbody"], **conf["avbody2"]}
        pre = conf["avtr"]["presets"]
        portrait = "/root/inputs/teacher_m2_portrait.jpg"
        R2 = Path("/work/avbody2")
        pj = json.loads((HERE / "inputs" / "avbody_start_v2_plate.json").read_text())
        r = ab_prep.remote(abc, str(R2))
        save({"avbody2/demo.wav": r.pop("files")["avbody/demo.wav"]})
        res["prep"] = r
        _log(f"prep: {json.dumps(r)[:3000]}")
        tl = [[t, pre[x]] for t, x in r["tl"]]
        res["clips"], res["checks"] = [], {}

        def gen_clips(want):  # {name: seed}; H100 containers (abc gen_containers), each loads the model once
            names = list(want)
            nc = max(1, int(abc.get("gen_containers", 1)))
            parts = [p for p in (names[k::nc] for k in range(nc)) if p]
            calls = [WanA14B().gen_b2.spawn([{"name": nm, "clip": nm, "seed": want[nm]} for nm in p],
                                            str(R2 / "start.png")) for p in parts]
            for call in calls:
                try:
                    outs = call.get()
                except Exception as e:  # noqa: BLE001
                    outs = [{"error": repr(e)[:800]}]
                for c in outs:
                    if c.get("mp4_small"):
                        save({f"avbody2/clips/{c['name']}_small.mp4": c.pop("mp4_small"),
                              f"avbody2/clips/{c['name']}_strip.jpg": c.pop("strip")})
                    res["clips"].append(c)
                    _log(f"clip {json.dumps(c)}"[:2000])

        def check(names):
            jobs = [(str(R2 / "clips" / f"{nm}.mp4"), str(R2 / "start.png"), "point_left" if "point_left" in nm else "")
                    for nm in names]
            out = {}
            for nm, c in zip(names, ab_check.starmap(jobs, return_exceptions=True)):
                if isinstance(c, Exception):
                    c = {"ok": True, "check_error": repr(c)[:400]}  # a broken check is no reason to regenerate
                else:
                    save(c.pop("files", None) or {})
                out[nm] = c
                _log(f"check {nm}: {json.dumps(c)[:1500]}")
            return out

        want = ({abc["smoke"]["clip"]: abc["clips"][abc["smoke"]["clip"]]} if arg == "smoke" else abc["clips"])
        missing = {k: v for k, v in want.items() if k not in r["have_clips"]}
        if missing:
            gen_clips(missing)
        ck = check(list(want))
        res["checks"]["first"] = ck
        retried = set(abc.get("retried", []))
        redo = {k: abc["clips"][k] + abc.get("retry_seed_add", 100) for k, c in ck.items()
                if not c.get("ok") and k not in retried}
        redo = dict(list(redo.items())[:int(abc.get("max_retries", 3))])
        if redo:
            _log(f"regenerating once: {redo}")
            res["retried"] = redo
            gen_clips(redo)
            ck2 = check(list(redo))
            res["checks"]["retry"] = ck2
        if arg == "smoke":
            sm = abc["smoke"]
            f = ab_face.remote({"body": str(AB / "body_win.mp4"), "wav": str(AB / "demo.wav"), "t0": 0.0,
                                "secs": sm["secs"], "tl": tl, "out": str(R2 / "smoke_face_v1body.mp4"),
                                "frames": int(sm["secs"] * 25), "lip_base": abc.get("lip_base", "start"),
                                "start": str(AB / "start.png")})
            res["face"] = f
            _log(f"face: {json.dumps(f)[:3000]}")
            if f.get("out"):
                cp = ab_compose2.remote({"root": str(R2), "face": f["out"], "x0": 580, "plate": pj, "tag": "smoke",
                                         "frames": int(sm["secs"] * 25), "body": str(AB / "body_win.mp4"),
                                         "start": str(AB / "start.png"), "target": abc.get("target", [1.0, 1.3])})
                save(cp.pop("files"))
                res["compose"] = cp
                _log(f"compose: {json.dumps(cp)[:3000]}")
                sc = whole_score.remote({"ab2_smoke_restored": cp["demo"], "ab2_smoke_plain": cp["plain"]}, portrait)
                save(sc.pop("files"))
                res["score"] = sc
        else:
            import random
            rng = random.Random(abc.get("speed_seed", 5))
            sp = abc.get("speeds") or [round(rng.uniform(0.9, 1.1), 3) for _ in abc["seq"]]
            seq = [[c, v] for c, v in zip(abc["seq"], sp)]
            ch = ab_chain.remote(seq, r["n_frames"], str(R2))
            save({k.replace("avbody/", "avbody2/"): v for k, v in ch.pop("files").items()})
            res["chain"] = ch
            _log(f"chain: {json.dumps(ch)[:3000]}")
            f = ab_face.remote({"body": str(R2 / "body_win.mp4"), "wav": str(R2 / "demo.wav"), "tl": tl,
                                "out": str(R2 / "face_win.mp4"), "frames": r["n_frames"],
                                "lip_base": abc.get("lip_base", "start"), "start": str(R2 / "start.png")})
            res["face"] = f
            _log(f"face: {json.dumps(f)[:3000]}")
            if f.get("out"):
                cp = ab_compose2.remote({"root": str(R2), "face": f["out"], "x0": pj["x0"], "plate": pj, "tag": "demo",
                                         "headonly": abc["headonly"], "body": str(R2 / "body_win.mp4"),
                                         "start": str(R2 / "start.png"), "wav": str(R2 / "demo.wav"),
                                         "target": abc.get("target", [1.0, 1.3])})
                save(cp.pop("files"))
                res["compose"] = cp
                _log(f"compose: {json.dumps(cp)[:3000]}")
                sc = whole_score.remote({"ab2_demo": cp["demo"], "ab2_plain": cp["plain"],
                                         "ab2_body_only": str(R2 / "body_win.mp4")}, portrait)
                save(sc.pop("files"))
                res["score"] = sc
    elif stage == "facsmoke":  # 5 Dec factory smoke: photo checks (both), start frame (1 seed) + live face on one
        fc = conf["factory"]["smoke"]
        with work.batch_upload(force=True) as up:
            for k, p in fc["photos"].items():
                up.put_file(str(HERE.parent / p), f"/chars/_smoke/{k}/photo{Path(p).suffix}")
        res["photo"] = {}
        for k, p in fc["photos"].items():
            r = fac_photo.remote(f"/work/chars/_smoke/{k}/photo{Path(p).suffix}", f"/work/chars/_smoke/{k}")
            res["photo"][k] = r
            _log(f"photo {k}: {json.dumps(r)}")
        ks = fc["start"] if isinstance(fc["start"], list) else [fc["start"]]
        she = fc.get("she_of") or {k: fc.get("she", False) for k in ks}
        hs = {k: fac_start.remote({"photo": f"/work/chars/_smoke/{k}/photo{Path(fc['photos'][k]).suffix}",
                                   "dir": f"/work/chars/_smoke/{k}", "she": bool(she.get(k)),
                                   "seeds": (fc.get("seeds_of") or {}).get(k, fc.get("seeds", [13])),
                                   "keep_mode": (fc.get("keep_of") or {}).get(k)}) for k in ks}
        names = {f"_smoke/{kk}/photo_check.jpg" for kk in fc["photos"]}
        res["start"], res["judge"] = {}, {}
        for k, h in hs.items():
            D = f"/work/chars/_smoke/{k}"
            ph = f"{D}/photo{Path(fc['photos'][k]).suffix}"
            r = h
            res["start"][k] = r
            _log(f"start {k}: {json.dumps([{kk: c.get(kk) for kk in ('name', 'seam', 'face_over_body')} for c in r.get('cands', [])])}")
            if r.get("cands"):
                j = fac_judge.remote(ph, [{**c, "path": f"{D}/{c['name']}.png"} for c in r["cands"]],
                                     f"{D}/start_frame.jpg")
                res["judge"][k] = j
                _log(f"judge {k}: {json.dumps(j)[:1500]}")
            names |= {f"_smoke/{k}/start_frame.jpg"} | {f"_smoke/{k}/{c['name']}.png" for c in r.get("cands", [])} \
                | {f"_smoke/{k}/{c['name']}_dbg.npz" for c in r.get("cands", [])}
        names |= set(fc.get("also_fetch") or [])  # arrays of an earlier run of this smoke (same volume paths)
        save(vol_get.remote({f"factory/{n}": f"/work/chars/{n}" for n in names}))
    elif stage == "fixhands":  # 6 Dec owner: repair only the broken hand frames of a factory character's clips
        fh = conf["fixhands"]
        cid = fh["cid"]
        root = f"/work/chars/{cid}"
        start = f"{root}/start.png"
        r = fix_hands.remote(root, start, fh["fixes"])
        files = r.pop("files")
        save(files)
        names = list(fh["fixes"]) + [n for n in fh.get("recheck", []) if n not in fh["fixes"]]
        jobs = [(f"{root}/clips/{n}.mp4", start, "frontal", "chars") for n in names]
        cks = list(ab_check.starmap(jobs, return_exceptions=True))
        a8 = r.get("all8", {})
        rows = {}
        for n, c in zip(names, cks):
            c = {"hard": [], "check_error": repr(c)[:300]} if isinstance(c, Exception) else c
            h8 = a8.get(n) or {}
            hard = [h for h in c.get("hard", []) if not h.startswith("head yaw")]
            if h8.get("bad16"):
                hard.append(f"hands break (16 fps) at {h8['bad16'][:6]}")
            if h8.get("bad25"):
                hard.append(f"hands break (25 fps) at {h8['bad25'][:6]}")
            if h8.get("ghost_bad"):
                hard.append(f"ghost of the resting hands at {h8['ghost_bad'][:6]}")
            if not h8:
                hard.append("not checked")
            rows[n] = {"ok": not hard, "hard": hard, "yaw_max_dev": c.get("yaw_max_dev"),
                       **({"repaired": r["fix"][n]["replaced"]} if n in r["fix"] else {}),
                       **({"repaired": fh["repaired_before"][n]} if n in fh.get("repaired_before", {}) else {})}
        res["fix"], res["rows"] = r["fix"], rows
        prev = fh.get("rows", {})
        a8 = r.get("all8", {})
        res["all8"] = a8
        labels = {}
        for n in fh["clips"]:
            rr = {**prev.get(n, {}), **rows.get(n, {})}
            ok8 = bool(rr.get("ok")) and bool((a8.get(n) or {}).get("ok"))
            rr["ok"] = ok8
            if n in rows:
                rows[n]["ok"] = ok8
            labels[n] = (("OK" if ok8 else "FAIL: " + "; ".join(rr.get("hard", []) or [str(a8.get(n))])[:90])
                         + (f"  (repaired frames {rr['repaired']})" if rr.get("repaired") else ""), ok8)
        sheet = fix_sheet.remote({n: files.get(f"fixhands/strip_{n}.jpg") or b"" for n in fh["clips"]}, labels,
                                 fh["clips"])
        save({"fixhands/gestures_all8.jpg": sheet})
        all_ok = all(({**prev.get(n, {}), **rows.get(n, {})}).get("ok") for n in fh["clips"])
        res["all_ok"] = all_ok
        if all_ok and fh.get("record", True):
            note = "8/8 ok; broken hand frames repaired, no clip regenerated: " + ", ".join(
                f"{n} {rows[n]['repaired']}" for n in rows if rows[n].get("repaired"))
            res["record"] = fix_hands_record.remote(cid, rows, sheet, note, r["usd"])
        _log(f"fixhands: {json.dumps(res, ensure_ascii=False)[:3000]}")
    elif stage == "pvfinish":  # 6 Dec (Salma): finish the preview step from the files made; no re-render
        pf = conf["pvfinish"]
        cid = pf["cid"]
        D = f"/work/chars/{cid}"
        rate = {"L4": 0.000222 + 8 * 0.0000131 + 64 * 0.00000222, "L40S": 0.000542 + 8 * 0.0000131 + 64 * 0.00000222}
        led, lim, spent = float(pf["ledger_now"]), float(pf["ledger_limit"]), 0.0
        res = {"stage": "pvfinish"}
        t = time.time()
        sc = whole_score.remote({"preview": f"{D}/public/preview.mp4"}, f"{D}/start.png")
        spent += (time.time() - t) * rate["L4"]
        for k_, v_ in (sc.pop("files", None) or {}).items():
            save({f"pvfinish/{k_}": v_})
        score = (sc.get("results") or {}).get("preview", {})
        res["score"] = score
        live = {}
        if (score.get("id_cos_mean") or 0) >= 0.6 and (score.get("face_found") or 0) >= 0.95:
            if led + (spent + 0.02) * 1.2 > lim:  # no room left under the owner's repair cap
                live = {"error": f"skipped: ledger {led} + {spent * 1.2:.3f} + live body would pass {lim}"}
            else:
                pj = vol_json.remote(f"{D}/plate.json")
                names = ["g_listen", "g_explain", "g_emphasis", "g_count", "g_point", "g_ask", "g_praise", "g_encourage"]
                names = [n for n in names if n[2:] not in (pf.get("alias") or {})]
                lb = {"clips": f"{D}/clips", "start": f"{D}/start.png", "out": f"{D}/live720", "plate": pj, "names": names}
                def guarded(fn, arg):  # the owner's cap: cancel the call once the ledger would reach the limit
                    nonlocal_spent = spent
                    t_ = time.time()
                    h_ = fn.spawn(arg)
                    fte = getattr(modal.exception, "FunctionTimeoutError", ())
                    while True:
                        try:
                            return h_.get(timeout=5), nonlocal_spent + (time.time() - t_) * rate["L40S"]
                        except Exception as e_:  # noqa: BLE001  (a poll timeout: still running)
                            if (fte and isinstance(e_, fte)) or "Timeout" not in type(e_).__name__:
                                return {"error": repr(e_)[:300]}, nonlocal_spent + (time.time() - t_) * rate["L40S"]
                        if led + (nonlocal_spent + (time.time() - t_) * rate["L40S"]) * 1.2 >= lim:
                            h_.cancel()
                            return {"error": f"cancelled at the cap {lim}"}, nonlocal_spent + (time.time() - t_) * rate["L40S"]
                lc, spent = guarded(lb_compose, lb)
                lf = {"error": "not run"}
                if not lc.get("error"):
                    lf, spent = guarded(lb_feat, {"dir": lb["out"], "names": names})
                res["lb_compose"], res["lb_feat"] = lc.get("clips") or lc.get("error"), lf.get("clips") or lf.get("error")
                live = {"clips": lf.get("clips") or lf.get("error") or lc.get("error")}
                if not lf.get("error") and not lc.get("error"):
                    live["body"] = lb["out"]
        r = preview_finish_record.remote(cid, score, live, spent, pf["note"])
        if r.get("sheet"):
            save({"pvfinish/preview.jpg": r.pop("sheet")})
        res.update(record=r, spent_list=round(spent, 4))
        _log(f"pvfinish: {json.dumps(res, ensure_ascii=False)[:4000]}")
    elif stage == "lbfeat":  # 6 Dec (Salma, owner yes): only the live body features, guarded by the repair cap
        lf_ = conf["lbfeat"]
        cid = lf_["cid"]
        D = f"/work/chars/{cid}"
        rate = 0.000542 + 8 * 0.0000131 + 32 * 0.00000222
        led, lim = float(lf_["ledger_now"]), float(lf_["ledger_limit"])
        fte = getattr(modal.exception, "FunctionTimeoutError", ())
        names = [n for n in ["g_listen", "g_explain", "g_emphasis", "g_count", "g_point", "g_ask", "g_praise",
                             "g_encourage"] if n[2:] not in (lf_.get("alias") or {})]
        t_ = time.time()
        h_ = lb_feat.spawn({"dir": f"{D}/live720", "names": names})
        while True:
            try:
                lf = h_.get(timeout=5)
                break
            except Exception as e_:  # noqa: BLE001
                if (fte and isinstance(e_, fte)) or "Timeout" not in type(e_).__name__:
                    lf = {"error": repr(e_)[:300]}
                    break
            if led + (time.time() - t_) * rate * 1.2 >= lim:
                h_.cancel()
                lf = {"error": f"cancelled at the cap {lim}"}
                break
        spent = (time.time() - t_) * rate
        r = live_body_record.remote(cid, f"{D}/live720", lf.get("clips") or lf.get("error"),
                                    spent) if not lf.get("error") else {"error": lf["error"]}
        _log(f"lbfeat: {json.dumps({'lb_feat': lf.get('clips') or lf.get('error'), 'record': r, 'spent_list': round(spent, 4)}, ensure_ascii=False)[:3000]}")
    elif stage == "galias":  # 6 Dec owner option A: a per-character gesture alias, no clip regenerated (CPU only)
        ga = conf["galias"]
        r = gesture_alias_record.remote(ga["cid"], ga["alias"], ga.get("rows", {}), ga["note"], float(ga["usd"]))
        if r.get("sheet"):
            save({"galias/gestures.jpg": r.pop("sheet")})
        _log(f"galias: {json.dumps(r, ensure_ascii=False)[:3000]}")
    elif stage == "tutorproof":  # 6 Dec live tutor proof, step 1: real tutor replies (our Gemma 4 31B, the tutor's
        # gesture prompt from lms-test-live liveGestures.ts) + real TTS (Chatterbox, the teacher's cloned voice) per
        # sentence as 16 kHz mono 16-bit WAV (what the LMS posts); step 2 is modal_live.py::tutor_proof
        import re
        import wave
        tc = conf["tutorproof"]
        sm = tc["llm"]
        sysmsg = tc["system"] + "\n\n" + tc["gesture_prompt"]
        lo = gest_label.remote(sm["repo"], sm.get("serve_args", []),
                                [{"msgs": [{"role": "system", "content": sysmsg}, {"role": "user", "content": u}],
                                  "max_tokens": 400, "temperature": 0.3} for u in tc["students"]], False)
        res["llm"] = {k: v for k, v in lo.items() if k != "texts"}
        G8 = {"listen", "explain", "emphasis", "count", "point", "ask", "praise", "encourage"}
        sents = []
        for r_, txt in enumerate(lo.get("texts") or []):
            _log(f"reply {r_}: {txt[:600]}")
            parts = re.split(r"\[\s*[gG]\s*:\s*([A-Za-z_-]{0,20})\s*\]", txt)
            pairs = [("explain", parts[0])] + [(parts[i].lower(), parts[i + 1]) for i in range(1, len(parts) - 1, 2)]
            got = []
            for g, t_ in pairs:
                t_ = re.sub(r"\s+", " ", t_.replace("*", "")).strip()
                if len(t_.split()) < 2:
                    continue
                tag = g
                g = "ask" if re.search(r"[?\u061f][\"')\]\u00bb]*$", t_) else (g if g in G8 else "explain")
                got.append({"reply": r_, "gesture": g, "text": t_, "model_tag": tag})
            sents += got[:tc.get("per_reply", 2)]
        res["sentences"] = sents
        if not sents:
            res["error"] = "no sentences"
        else:
            tq = conf["aura"]["tts_done"]
            tts = tts_run.remote(tq["ref"], tq["ref_t"], [{"name": f"s{k}", "lang": tc.get("lang", "ar"), "exag": 0.5,
                                                          "cfg": 0.5, "text": x["text"]} for k, x in enumerate(sents)],
                                 {f"tp{k}": [f"s{k}"] for k in range(len(sents))})
            files = tts.pop("files", {})
            res["tts"] = {k: v for k, v in tts.items() if k != "sets"}
            od = dst / "tutorproof"
            od.mkdir(parents=True, exist_ok=True)
            for k, x in enumerate(sents):  # the TTS set has 0.4 s of silence at each end: keep 0.05 s
                (od / "raw.wav").write_bytes(files[f"tts/tp{k}.wav"])
                with wave.open(str(od / "raw.wav")) as w:
                    fr, sw, nf = w.getframerate(), w.getsampwidth(), w.getnframes()
                    pcm = w.readframes(nf)
                cut = int(0.35 * fr) * sw
                with wave.open(str(od / f"s{k}.wav"), "wb") as w:
                    w.setnchannels(1); w.setsampwidth(sw); w.setframerate(fr)
                    w.writeframes(pcm[cut:len(pcm) - cut])
                x.update(file=f"s{k}.wav", secs=round((len(pcm) - 2 * cut) / sw / fr, 2), lead_s=0.05, rate=fr)
            (od / "raw.wav").unlink()
            (od / "sentences.json").write_text(json.dumps(sents, ensure_ascii=False, indent=1))
            with work.batch_upload(force=True) as up:
                for f_ in od.iterdir():
                    up.put_file(str(f_), f"/tutorproof/{f_.name}")
            _log(f"tutorproof: {json.dumps(sents, ensure_ascii=False)[:3000]}")
    elif stage == "lbprep":  # 5 Dec live half-body: compose the gesture clips at 1280x720 + per-frame face features
        lc = conf["livebody"]
        for tgt in lc["targets"]:
            if tgt == "default":  # the current teacher: today's library
                job = {"clips": "/work/avbody3/clips", "start": "/work/avbody3/start.png",
                       "plate": json.loads((HERE / "inputs" / "avbody_start_v2_plate.json").read_text()),
                       "out": "/work/livebody/default"}
            else:
                C = f"/work/chars/{tgt}"
                job = {"clips": f"{C}/clips", "start": f"{C}/start.png", "out": f"{C}/live720",
                       "plate": json.loads(Path(f"{C}/plate.json").read_text())}
            if lc.get("names"):
                job["names"] = lc["names"]
            if lc.get("src_of"):
                job["src_of"] = lc["src_of"]
            if not lc.get("feat_only"):
                r = lb_compose.remote(job)
                res[f"compose_{tgt}"] = r
                _log(f"compose {tgt}: {json.dumps(r)[:1500]}")
            f = lb_feat.remote({"dir": job["out"], **({"names": lc["names"]} if lc.get("names") else {})})
            res[f"feat_{tgt}"] = f
            _log(f"feat {tgt}: {json.dumps(f)[:1500]}")
            save(vol_get.remote({f"livebody/{tgt}_start720.png": f"{job['out']}/start720.png"}))
    elif stage == "gest":  # 6 Dec: meaningful, text-driven gestures; arg = plan | smoke | lib | demo
        sys.path.insert(0, str(HERE))
        from hyb import gestures as gp
        gc = conf["gest"]
        R3 = Path("/work/avbody3")
        start = gc.get("start", "/work/avbody2/start.png")  # the v2 start frame (1280x1088) already on the volume
        pre = conf["avtr"]["presets"]
        portrait = "/root/inputs/teacher_m2_portrait.jpg"

        def tutor_chat():
            ext, key = conf["cmp"]["ext"], os.environ.get("TUTOR_LLM_API_KEY", "")
            pid, psec = os.environ.get("MODAL_PROXY_TOKEN_ID", ""), os.environ.get("MODAL_PROXY_TOKEN_SECRET", "")
            if not key and pid and psec:
                key = f"{pid}.{psec}"
            if not key:
                raise RuntimeError("no key for the tutor endpoint")
            return ext_chat_maker(ext["base"], ext["model"], key)  # called here: the key never leaves the runner

        def label(chat, sents, context):
            if chat is None:
                return [None] * len(sents), "no key for the tutor endpoint", 0.0
            t = time.time()
            raw = chat(gp.llm_messages(sents, context), 80 + 90 * len(sents), 0.0, True)[0]
            return gp.parse_llm(raw, len(sents)), raw, round(time.time() - t, 2)

        if arg == "plan":
            try:
                if gc.get("label_with") != "deepseek":
                    raise RuntimeError("labels from our tutor model (label_with != deepseek)")
                chat = tutor_chat()
                t = time.time()
                chat([{"role": "user", "content": "hi"}], 8, 0.0, False)
                res["wake_s"] = round(time.time() - t, 1)
            except Exception as e:  # noqa: BLE001  (no key: the table is made with the code rules only)
                chat, res["llm_error"] = None, repr(e)[:300]
            replies = [dict(x, sents=gp.split_sentences(x["text"])) for x in gc.get("replies", [])]
            scripts = {x["name"]: x for x in conf["cmp"]["scripts"]}
            for src in ([] if replies else gc["sources"]):  # real tutor replies: cmp system prompt + student lines
                sc = scripts[src]
                hist = list(sc.get("history", []))
                for tu in sc["turns"]:
                    msgs = [{"role": "system", "content": conf["cmp"]["system"]}] + hist + [
                        {"role": "user", "content": tu["say"]}]
                    text = chat(msgs, 400, 0.3, False)[0]
                    hist += [{"role": "user", "content": tu["say"]}, {"role": "assistant", "content": text}]
                    replies.append({"script": src, "lang": "en" if sc["lang0"] == "english" else "ar",
                                    "student": tu["say"], "text": text, "sents": gp.split_sentences(text)})
            quota = dict(gc["quota"])  # {"ar": 18, "en": 12}
            for rp in replies:
                k = min(len(rp["sents"]), quota[rp["lang"]], int(gc.get("per_reply", 99)))
                rp["use"] = rp["sents"][:k]
                quota[rp["lang"]] -= k
            replies = [rp for rp in replies if rp["use"]]
            demo_sents = gc["demo_text"]
            jobs, sets = [], {}
            for r_, rp in enumerate(replies):
                sets[f"g3_r{r_}"] = []
                for k, s_ in enumerate(rp["use"]):
                    jobs.append({"name": f"r{r_}_{k}", "lang": rp["lang"], "exag": 0.5, "cfg": 0.5, "text": s_})
                    sets[f"g3_r{r_}"].append(f"r{r_}_{k}")
            sets["g3_demo"] = []
            for k, s_ in enumerate(demo_sents):
                jobs.append({"name": f"d{k}", "lang": "ar", "exag": 0.5, "cfg": 0.5, "text": s_})
                sets["g3_demo"].append(f"d{k}")
            tc = conf["aura"]["tts_done"]
            if gc.get("tts_sets"):  # timings of an earlier plan run (the wavs are on the volume): no TTS again
                tts = {"sets": gc["tts_sets"]}
            else:
                tts = tts_run.remote(tc["ref"], tc["ref_t"], jobs, sets)
                tfiles = tts.pop("files", {})
                save({"gestures/g3_demo.wav": tfiles.get("tts/g3_demo.wav", b""),
                      "gestures/tts_sets.json": json.dumps(tts["sets"]).encode()})
                res["tts"] = {k: v for k, v in tts.items() if k != "sets"}
            groups, raw_all = [], []
            asks = [(rp["use"], f"The student just said: {rp['student']}") for rp in replies] + [
                (demo_sents, "A short lesson: solving a first-degree equation.")]
            if chat is not None and gc.get("label_with") == "deepseek":  # the old tutor endpoint, if keyed
                lab_out = [label(chat, se, cx) for se, cx in asks]
                src_llm = f"DeepSeek ({conf['cmp']['ext']['model']}, the tutor endpoint)"
            else:  # our tutor model (Gemma 4 31B) in this job's own container: same prompt, JSON, 8 labels
                sm = gc["standin"]
                out = gest_label.remote(sm["repo"], sm.get("serve_args", []),
                                        [{"msgs": gp.llm_messages(se, cx), "max_tokens": 80 + 90 * len(se)}
                                         for se, cx in asks])
                res["standin"] = {k: v for k, v in out.items() if k != "texts"}
                lab_out = [(gp.parse_llm(t_, len(se)), t_, out.get("secs", [0] * len(asks))[k])
                           for k, ((se, _), t_) in enumerate(zip(asks, out.get("texts") or [""] * len(asks)))]
                src_llm = sm.get("label", sm["repo"])
            for r_, rp in enumerate(replies):
                tl = [[a, b] for _, a, b in tts["sets"][f"g3_r{r_}"]["timeline"]]
                labs, raw, ls = lab_out[r_]
                rows = gp.plan(rp["use"], labs, tl, rp["student"])
                groups.append((f"Reply {r_ + 1} ({rp['script']}, {rp['lang']}): student said \"{rp['student']}\"", rows))
                raw_all.append({"reply": r_, "llm_raw": raw, "llm_s": ls})
            tl = [[a, b] for _, a, b in tts["sets"]["g3_demo"]["timeline"]]
            labs, raw, ls = lab_out[-1]
            demo_rows = gp.plan(demo_sents, labs, tl)
            raw_all.append({"reply": "demo", "llm_raw": raw, "llm_s": ls})
            n30 = sum(len(r) for _, r in groups)
            md = (f"# Gesture planner: {n30} real tutor sentences\n\n**LLM = {src_llm}** (vLLM 0.34 on one L40S in this job, weights from the volume; the live tutor app is not called).\n\n"
                  f"Replies come from the tutor endpoint "
                  f"({conf['cmp']['ext']['model']}, cmp system prompt, fixed student lines); start = where the "
                  f"sentence's first word starts in that reply's TTS audio (Chatterbox, 0.4 s gap before each "
                  f"sentence).\n\n" + gp.table_md(groups) + "\n## Demo text (fusha)\n\n" +
                  gp.table_md([("Demo", demo_rows)]))
            save({"gestures/planner_table.md": md.encode(),
                  "gestures/planner.json": json.dumps({"groups": [{"title": t_, "rows": r_} for t_, r_ in groups],
                                                       "demo": demo_rows, "replies": replies, "llm": raw_all,
                                                       "llm_source": src_llm,
                                                       "demo_secs": tts["sets"]["g3_demo"]["secs"]},
                                                      ensure_ascii=False, indent=1).encode()})
            res["n_sentences"] = n30
            res["demo_rows"] = demo_rows
            res["llm"] = raw_all
            _log(f"plan: {n30} sentences; demo {json.dumps(demo_rows, ensure_ascii=False)[:3000]}")
        elif arg in ("smoke", "lib"):
            res["clips"], res["rife"], res["checks"] = [], [], {}

            def gen(want):
                names = list(want)
                js = [{"name": nm, "clip": nm, "seed": want[nm]} if not isinstance(want[nm], dict) else
                      {"name": nm, "clip": want[nm]["clip"], "seed": want[nm]["seed"]} for nm in names]
                outs = WanA14B().gen_b3.remote(js, start, int(gc.get("frames", 65)))
                for c in outs:
                    if c.get("strip"):
                        save({f"avbody3/clips16/{c['name']}_strip16.jpg": c.pop("strip")})
                    res["clips"].append(c)
                    _log(f"clip {json.dumps(c)}"[:1500])
                return [c["name"] for c in outs if not c.get("error")]

            def rife_check(names):
                rr = ab_rife.remote([{"name": nm} for nm in names], str(R3), start)[0]
                save(rr.pop("files"))
                res["rife"].append(rr)
                ok = {j["name"]: j for j in rr["jobs"]}
                jobs = [(str(R3 / "clips" / f"{nm}.mp4"), start, "frontal", "avbody3") for nm in names]
                out = {}
                for nm, c in zip(names, ab_check.starmap(jobs, return_exceptions=True)):
                    if isinstance(c, Exception):
                        c = {"ok": True, "check_error": repr(c)[:400]}
                    else:
                        save(c.pop("files", None) or {})
                    j = ok.get(nm, {})
                    hard = [h for h in c.get("hard", []) if gc.get("yaw_hard", True) or not h.startswith("head yaw")]
                    if j and not j.get("ok16"):
                        hard.append(f"hands break in the 16 fps original at {j['hands16']['bad'][:8]}")
                    if j and not j.get("ok25"):
                        hard.append(f"hands break after RIFE at {j['hands25']['bad'][:8]}")
                    if j and j.get("ghost", {}).get("bad"):
                        hard.append(f"ghost of the resting hands at {j['ghost']['bad'][:8]} (max {j['ghost']['score_max']})")
                    out[nm] = {"ok": not hard, "hard": hard, "yaw_max_dev": c.get("yaw_max_dev"),
                               "hands_max": c.get("hands_max"), "eye_low_run": c.get("eye_low_run"),
                               "spikes": c.get("spikes"), "hands16": j.get("hands16"), "hands25": j.get("hands25"),
                               "fixed_with_original": j.get("fixed_with_original")}
                    _log(f"check {nm}: {json.dumps(out[nm])[:1500]}")
                return out

            want = {gc["smoke"]: gc["clips"][gc["smoke"]]} if arg == "smoke" else {
                k: v for k, v in gc["clips"].items() if k not in gc.get("have", [])}
            got = gen(want)
            ck = rife_check(got) if got else {}
            res["checks"]["first"] = ck
            retried = set(gc.get("retried", []))
            bump = lambda v: {**v, "seed": v["seed"] + 100} if isinstance(v, dict) else v + 100  # noqa: E731
            redo = {k: bump(gc["clips"][k]) for k, c in ck.items() if not c["ok"] and k not in retried}
            redo = dict(list(redo.items())[:int(gc.get("max_retries", 2))])
            if redo:
                _log(f"regenerating once: {redo}")
                res["retried"] = redo
                got = gen(redo)
                res["checks"]["retry"] = rife_check(got) if got else {}
        elif arg == "ghost":  # 5 Dec: the resting-hands ghost check over finished clip libraries (CPU)
            res["ghost"] = {}
            for lib in gc["ghost_libs"]:
                r = ghost_scan.remote(lib)
                save(r.pop("files", None) or {})
                res["ghost"][lib["tag"]] = r
                _log(f"ghost {lib['tag']}: {json.dumps(r)[:2500]}")
        elif arg == "clamp":  # smoke of the AVTR-1 head clamp on the g_point clip (one L40S, 4 s)
            out = {}
            for hcl in (0, gc.get("head_clamp_deg", 12)):
                o = str(R3 / f"clamp{hcl}_g_point.mp4")
                f = ab_face.remote({"body": str(R3 / "clips" / "g_point.mp4"), "wav": "/work/avbody2/demo.wav", "t0": 0.0,
                                    "secs": 4.04, "tl": [[0.0, pre["focus"]]], "out": o, "frames": 101,
                                    "lip_base": "start", "start": start, "head_clamp_deg": hcl})
                out[hcl] = f
                _log(f"clamp {hcl}: {json.dumps(f)[:1500]}")
            res["faces"] = out
            jobs = [(f["out"], start, "frontal", "avbody3") for f in out.values() if f.get("out")]
            for c in ab_check.starmap(jobs, return_exceptions=True):
                if not isinstance(c, Exception):
                    save(c.pop("files", None) or {})
                    res.setdefault("checks", []).append(c)
                    _log(f"check: {json.dumps(c)[:800]}")
            save(vol_get.remote({f"avbody3/{Path(f['out']).name}": f["out"] for f in out.values() if f.get("out")}))
        elif arg == "demo":
            dp = gc["demo_plan"]  # the plan stage's demo rows (copied into run.json after the owner saw the table)
            wav = "/work/tts/g3_demo.wav"
            r = ab_prep.remote({"pick": "inputs_v2", "gap": 0.3, "audio": [
                {"src": wav, "t0": 0.0, "t1": None, "sentences": [[x["start"], x["end"], gp.PRESET[x["final"]]]
                                                                   for x in dp]}]}, str(R3))
            save({"avbody3/demo.wav": r.pop("files")["avbody/demo.wav"]})
            res["prep"] = r
            n_total = r["n_frames"]
            tl = [[t_, pre[x]] for t_, x in r["tl"]]
            cf = gc.get("clip_frames25", 101)

            def Lc(nm):
                return int(cf.get(nm, cf.get("_default", 76))) if isinstance(cf, dict) else int(cf)
            plan, t_ = [], 0
            starts = [int(round(x["start"] * 25)) for x in dp] + [n_total]
            gname = gc["clip_of"]  # gesture label -> clip name

            def fill(upto):
                nonlocal t_
                while upto - t_ > 2:
                    k = min(Lc(gname["listen"]), upto - t_ + (0 if not plan else 1))
                    plan.append({"clip": gname["listen"], "n": k, "label": "listen (gap)", "sentence": None})
                    t_ += k - (1 if len(plan) > 1 else 0)
            for i, x in enumerate(dp):
                fill(starts[i])
                L = Lc(gname[x["final"]])
                k = min(L, starts[i + 1] - t_ + (0 if not plan else 1))
                if k < 3:
                    continue
                plan.append({"clip": gname[x["final"]], "n": k, "label": x["final"], "sentence": i + 1,
                             "cut": k < L})
                t_ += k - (1 if len(plan) > 1 else 0)
            fill(n_total)
            res["plan"] = plan
            _log(f"plan: {json.dumps(plan)[:3000]}")
            # v2 random order on the SAME audio (the v2 clips as they were: RAFT retime, random order)
            v2 = conf["avbody2"]
            rnd, k_ = [], 0
            while sum(p["n"] - (1 if j else 0) for j, p in enumerate(rnd)) < n_total:
                rnd.append({"clip": v2["seq"][k_ % len(v2["seq"])], "n": 126})
                k_ += 1
            ca = ab_chain3.spawn(plan, n_total, str(R3), str(R3 / "clips"), str(R3 / "demo.wav"),
                                 str(R3 / "body_planned.mp4"))
            cb = ab_chain3.spawn(rnd, n_total, str(R3), "/work/avbody2/clips", str(R3 / "demo.wav"),
                                 str(R3 / "body_random.mp4"))
            for nm, c in (("planned", ca), ("random", cb)):
                ch = c.get()
                save(ch.pop("files"))
                res[f"chain_{nm}"] = ch
                _log(f"chain {nm}: {json.dumps(ch)[:2500]}")
            pj = json.loads((HERE / "inputs" / "avbody_start_v2_plate.json").read_text())
            fh = {nm: ab_face.spawn({"body": str(R3 / f"body_{nm}.mp4"), "wav": str(R3 / "demo.wav"), "tl": tl,
                                     "out": str(R3 / f"face_{nm}.mp4"), "frames": n_total,
                                     "lip_base": "start", "start": str(R3 / "start.png"),
                                     "head_clamp_deg": gc.get("head_clamp_deg", 0) if nm == "planned" else 0})
                  for nm in ("planned", "random")}
            cps = {}
            for nm, h in fh.items():
                f = h.get()
                res[f"face_{nm}"] = f
                _log(f"face {nm}: {json.dumps(f)[:2000]}")
                if f.get("out"):
                    cps[nm] = ab_compose2.spawn({"root": str(R3), "face": f["out"], "x0": pj["x0"], "plate": pj,
                                                 "tag": nm, "body": str(R3 / f"body_{nm}.mp4"),
                                                 "start": str(R3 / "start.png"), "wav": str(R3 / "demo.wav"),
                                                 "target": [1.0, 1.3]})
            for nm, h in cps.items():
                cp = h.get()
                save({k.replace("avbody2/", "avbody3/"): v for k, v in cp.pop("files").items()})
                res[f"compose_{nm}"] = cp
                _log(f"compose {nm}: {json.dumps(cp)[:2500]}")
            if len(cps) == 2:
                caps = [[x["start"], (dp[i + 1]["start"] if i + 1 < len(dp) else 99.0), f"gesture: {x['final']}"]
                        for i, x in enumerate(dp)]
                sb = ab_sbs2.remote(res["compose_random"]["demo"], res["compose_planned"]["demo"],
                                    "v2: random clip order", "new: gesture picked from the sentence",
                                    str(R3 / "sbs_random_vs_planned.mp4"), str(R3 / "demo.wav"), caps)
                save(sb.pop("files"))
                res["sbs"] = sb
                sc = whole_score.remote({"g3_planned": res["compose_planned"]["demo"],
                                         "g3_random": res["compose_random"]["demo"]}, portrait)
                save(sc.pop("files"))
                res["score"] = sc
                _log(f"score: {json.dumps(sc)[:3000]}")
    elif stage == "silma":  # SILMA TTS v1 in the teacher's voice: speed + what Whisper hears back
        sc = conf["silma"]
        try:
            o = silma_run.with_options(gpu=sc.get("gpu", "L40S")).remote(sc["ref"], sc["ref_t"], sc["ref_text"],
                                                                        sc["jobs"], sc.get("asr", True))
        except Exception as e:  # noqa: BLE001
            o = {"error": repr(e)[:1500]}
        f = o.pop("files", None)
        if f:
            save(f)
        res["silma"] = o
        _log(f"silma: {json.dumps(o, ensure_ascii=False)[:6000]}")
    elif stage == "llm":  # self-hosted LLM as the teacher brain: speed + valid answers
        lc = conf["llm"]
        runs = lc.get("runs") or [{"repo": lc["repo"], "serve_args": lc.get("serve_args", [])}]
        res["fetch"], res["llm"], hs = {}, {}, []
        for r in runs:  # CPU downloads first, then one GPU per model side by side
            tag = r.get("tag", r["repo"].split("/")[-1])
            res["fetch"][tag] = llm_fetch.remote(r["repo"])
            _log(f"llm fetch {tag}: {json.dumps(res['fetch'][tag])[:1500]}")
            if res["fetch"][tag].get("rc") == 0:
                hs.append((tag, llm_run.with_options(gpu=r.get("gpu", lc.get("gpu", "L40S"))).spawn(
                    r["repo"], r.get("serve_args", []), lc["system"], lc["cases"], lc.get("schema"),
                    lc.get("max_tokens", 1500), lc.get("temperature", 0.4), lc.get("visual"))))
        for tag, h in hs:
            try:
                o = h.get()
            except Exception as e:  # noqa: BLE001
                o = {"error": repr(e)[:1500]}
            f = o.pop("files", None)
            if f:
                save({n.replace("llm/", f"llm/{tag}/", 1): b for n, b in f.items()})
            res["llm"][tag] = o
            _log(f"llm {tag}: {json.dumps(o, ensure_ascii=False)[:6000]}")
    elif stage == "cmp":  # the same scripted lessons on our own model and on the project's current tutor endpoint
        lc = conf["cmp"]
        res["cmp"], own, h = {}, lc["own"], None
        if not lc.get("skip_own"):
            res["fetch"] = llm_fetch.remote(own["repo"])
            if res["fetch"].get("rc") == 0:
                h = cmp_run.spawn(own["repo"], own.get("serve_args", []), lc, own["tag"])
        ext, key = lc.get("ext"), os.environ.get("TUTOR_LLM_API_KEY", "")
        pid, psec = os.environ.get("MODAL_PROXY_TOKEN_ID", ""), os.environ.get("MODAL_PROXY_TOKEN_SECRET", "")
        if not key and pid and psec:  # the endpoint's own key: "<proxy token id>.<proxy token secret>"
            key = f"{pid}.{psec}"
        if lc.get("skip_ext"):
            ext = None
        if ext and not key:
            res["cmp"][ext["tag"]] = {"error": "no key for the tutor endpoint: set TUTOR_LLM_API_KEY, or MODAL_PROXY_TOKEN_ID "
                                               f"and MODAL_PROXY_TOKEN_SECRET (id set: {bool(pid)}, secret set: {bool(psec)})"}
        elif ext:  # called from here (the runner), so the key never leaves this machine
            chat, t0 = ext_chat_maker(ext["base"], ext["model"], key), time.time()
            try:
                chat([{"role": "user", "content": "hi"}], 8, 0.0, False)  # wakes the server if it sleeps
                o = {"wake_s": round(time.time() - t0, 1), "model": ext["model"]}
                o["turns"] = _tutor_cmp(chat, lc, ext["tag"])
                o["state"] = dict(chat.state)
            except Exception as e:  # noqa: BLE001
                o = {"error": repr(e)[:800]}
            res["cmp"][ext["tag"]] = o
        if h is not None:
            try:
                res["cmp"][own["tag"]] = h.get()
            except Exception as e:  # noqa: BLE001
                res["cmp"][own["tag"]] = {"error": repr(e)[:1500]}
        save({"cmp/turns.json": json.dumps(res["cmp"], ensure_ascii=False, indent=1).encode()})
        _log(f"cmp: {json.dumps({k: {x: y for x, y in v.items() if x != 'turns'} for k, v in res['cmp'].items()})[:3000]}")
    elif stage == "dsfetch":  # CPU: list / download public dataset repos
        res["ds"] = ds_fetch.remote(conf["dsfetch"]["jobs"])
        _log(f"dsfetch: {json.dumps(res['ds'], ensure_ascii=False)[:6000]}")
    elif stage == "auinspect":  # CPU: list the AURA repos and checkpoint layouts
        o = au_inspect.remote(conf["auinspect"]["repos"])
        f = o.pop("files", None)
        if f:
            save(f)
        o.pop("info", None)
        res["auinspect"] = o
    elif stage == "autrain":  # teacher LoRA fine-tune, then the live student with the LoRA added
        tr = conf["autrain"]
        trains = tr.get("trains") or [tr]  # several LoRAs train side by side, one H100 each
        hs = [(t_["tag"], au_train.with_options(gpu=tr.get("gpu", "H100"), timeout=tr.get("timeout", 5400)).spawn(
            t_["tag"], tr["image"], t_["sources"], t_.get("steps", tr.get("steps", 300)), tr.get("rank", 32),
            tr.get("lr", 1e-4), t_.get("extra", tr.get("extra")))) for t_ in trains]
        res["train"], o = {}, {}
        for tg, h in hs:
            try:
                o = h.get()
            except Exception as e:  # noqa: BLE001
                o = {"error": repr(e)[:800]}
            res["train"][tg] = o
            _log(f"autrain {tg}: {json.dumps(o)[:3000]}")
        ok = all("error" not in v for v in res["train"].values())
        res["au"], vids = {}, {}
        if ok:
            for r in tr["eval"]:  # one after another; "lora" = a path, "lora_mix" = a timeline over aura.loras
                try:
                    r = dict(r, model="aura-1.3b")
                    sch = _lora_sched(conf["aura"], r)
                    e = au_run.with_options(gpu=r.get("gpu", "H100")).remote(
                        r["tag"], "aura-1.3b", r.get("image", tr["image"]), r.get("t0", 0.5), r.get("secs", 22.9),
                        r.get("prompt"), True, _expr_prompts(tr, r), None,
                        None if sch else r.get("lora", o.get("lora")),
                        r.get("lora_scale", 1.0), sch, r.get("opts"))
                except Exception as ex:  # noqa: BLE001
                    e = {"error": repr(ex)[:600]}
                f = e.pop("files", None)
                if f:
                    save(f)
                    vids[f"au_{r['tag']}"] = e["video"]
                res["au"][r["tag"]] = e
                _log(f"au {r['tag']}: {json.dumps(e)[:2000]}")
            if vids:
                try:
                    sc = whole_score.remote(vids, tr["start"])
                    save(sc.pop("files"))
                    res["score"] = sc
                except Exception as ex:  # noqa: BLE001
                    res["score"] = {"error": repr(ex)[:600]}
    elif stage == "auscore":  # score finished videos on the volume (sync, identity, pose)
        sc = conf["auscore"]
        vids = dict(sc.get("videos", {}))
        if sc.get("cuts"):
            vids.update(vol_cut.remote(sc["cuts"]))
        o = whole_score.remote(vids, sc["start"])
        f = o.pop("files", None)
        if f and sc.get("keep_files"):  # bring the close-up clips and strips back (mid-training previews)
            save(f)
        res["score"] = o
    elif stage == "auteacher":  # smoke: the bidirectional teacher through our own forward
        at = conf["auteacher"]
        jobs = list(at.get("jobs", []))
        for i in range(at.get("grid", {}).get("n", 0)):  # training set: prompts x audio windows x seeds
            gcf = at["grid"]
            jobs.append({"name": f"{gcf['tag']}{i:02d}", "prompt": gcf["prompts"][i % len(gcf["prompts"])],
                         "t0": gcf["t0s"][(i * 7) % len(gcf["t0s"])], "seed": 1000 + i})
        o = au_teacher.with_options(timeout=at.get("timeout", 3000)).remote(
            at["image"], at["t0"], jobs, at.get("steps", 50), at.get("guide", 4.5))
        o["jobs"] = [{k: j.get(k) for k in ("name", "t0", "seed")} for j in jobs]
        f = o.pop("files", None)
        if f:
            save(f)
        res["auteacher"] = o
        _log(f"auteacher: {json.dumps(o)[:3000]}")
    elif stage == "post":  # live post-processing test (upscale + frame interpolation) on finished videos
        res["post"] = {}
        for r in conf["post"]["runs"]:
            try:
                o = post_run.with_options(gpu=r.get("gpu", "L4")).remote(
                    r["tag"], r["src"], r.get("scale_to", 1152), r.get("sr", "general"), r.get("grain", 0.0),
                    r.get("interp", True))
            except Exception as e:  # noqa: BLE001
                o = {"error": repr(e)[:800]}
            f = o.pop("files", None)
            if f:
                save(f)
            res["post"][r["tag"]] = o
            _log(f"post {r['tag']}: {json.dumps(o)[:3000]}")
    elif stage == "kandinsky":  # Kandinsky S2V 1.0 offline, scored like LongCat
        ks = conf["kandinsky"]
        res["fetch"] = ks_fetch.remote(ks.get("config", "s2v_pro_distill"))
        _log(f"ks fetch: {json.dumps(res['fetch'])[:3000]}")
        res["ks"], vids = {}, {}
        for r in ks["runs"]:  # one after another (spending rule: no parallel GPUs for an untested pipeline)
            try:
                fn = ks_run.with_options(gpu=r.get("gpu", ks.get("gpu", "H100")))
                o = fn.remote(r["tag"], r["image"], ks["t0"], r.get("secs", ks["secs"]),
                              r.get("config", ks.get("config", "s2v_pro_distill")),
                              ks.get("prompts", {}).get(r.get("prompt", "")), r.get("chunks"),
                              r.get("offload", ks.get("offload")))
            except Exception as e:  # noqa: BLE001
                o = {"error": repr(e)[:600]}
            f = o.pop("files", None)
            if f:
                save(f)
                vids[f"ks_{r['tag']}"] = o["video"]
            res["ks"][r["tag"]] = o
            _log(f"ks {r['tag']}: {json.dumps(o)[:3000]}")
            if "error" in o:
                break
        if vids:
            o = whole_score.remote(vids, ks["start"])
            save(o.pop("files"))
            res["score"] = o
    elif stage == "neckfix":  # CPU download first (cheap), then the GPU edit
        res["fetch"] = fetch_fn.remote("qwen")
        _log(f"qwen fetch: {res['fetch']}")
        r = neckfix_fn.remote(conf["neckfix"])
        save(r.pop("files"))
        res["neckfix"] = r
    elif stage == "neckhead":  # CPU only: paste the true head back onto the neck edits
        r = neckhead_fn.remote(conf["neckhead"]["names"])
        save(r.pop("files"))
        res["neckhead"] = r
    elif stage == "vols":  # read-only report of every Modal volume (names) and the avatar volumes' sizes
        import subprocess
        pr = subprocess.run(["modal", "volume", "list", "--json"], capture_output=True, text=True)
        res["all_volumes"] = pr.stdout[-20000:] if pr.returncode == 0 else pr.stderr[-2000:]
        print(res["all_volumes"])
        r = vol_usage.remote(int(arg or 3))
        res["usage"] = r
        for row in r["rows"]:
            print(f"{row['gb']:8.2f} GB  {row['newest']}  {row['vol']}/{row['path']}")
    elif stage == "clean":  # deletes conf["clean"]["paths"] on avatar-hybrid-work only
        r = work_clean.remote(conf["clean"]["paths"])
        res["clean"] = r
        _log(f"clean: {json.dumps(r)}")
    elif stage == "mframe":
        r = mframe_fn.remote(conf["mframe"])
        save(r.pop("files"))
        res["mframe"] = r
        r = mhead_fn.remote(r["names"])
        save(r.pop("files"))
        res["mhead"] = r
    elif stage == "pipeline":  # chain -> lips -> (final + bench on every GPU)
        run_pipeline()
    elif stage == "final":
        tag = conf["final"].get("tag", "blend")
        r = final_fn.remote(conf["final"]["src"].replace("{tag}", tag), tag)
        save(r.pop("files"))
        res["final"] = r
    elif stage == "bench":
        b = conf["bench"]
        fns = {"T4": bench_t4, "L4": bench_l4, "A10G": bench_a10, "L40S": bench_l40s}
        gpus = arg.split(",") if arg else list(fns)
        calls = [(g, fns[g].spawn(b.get("tag", "blend"), b["secs"], b["streams"])) for g in gpus]
        res["bench"] = {}
        for g, c in calls:
            try:
                res["bench"][g] = c.get()
            except Exception as e:  # noqa: BLE001
                res["bench"][g] = {"error": repr(e)[:400]}
    else:
        raise SystemExit(f"unknown stage {stage}")
    res["wall_s"] = round(time.time() - t0, 1)
    usd = 0.0

    def walk(x):
        nonlocal usd
        if isinstance(x, dict):
            if isinstance(x.get("usd"), (int, float)):
                usd += x["usd"]
            for v in x.values():
                walk(v)
        elif isinstance(x, list):
            for v in x:
                walk(v)
    walk(res)
    res["est_usd_list_prices"] = round(usd, 3)
    (dst / f"{stage}.json").write_text(json.dumps(res, indent=1, default=str, ensure_ascii=False))
    print(json.dumps(res, indent=1, default=str, ensure_ascii=False)[:20000])
