"""SoulX-FlashHead (1.3B, Lite / Pro) runner: one condition image (a 512x512 face crop) + 16 kHz audio -> 512x512 head
video at 25 fps, streamed chunk by chunk as in its streaming demo (Lite: 24 new frames per call, Pro: 28)."""
import os
import sys
import time
from collections import deque

import numpy as np

FH_ROOT = "/opt/flashhead"
FH_CK = "/work/flashhead/SoulX-FlashHead-1_3B"
W2V = "/work/flashhead/wav2vec2-base-960h"


class FlashHead:
    def __init__(self, model_type="lite"):
        os.chdir(FH_ROOT)
        sys.path.insert(0, FH_ROOT)
        from flash_head.inference import get_base_data, get_infer_params, get_pipeline

        self.model_type = model_type
        t0 = time.time()
        self.pipe = get_pipeline(world_size=1, ckpt_dir=FH_CK, model_type=model_type, wav2vec_dir=W2V)
        self.load_s = time.time() - t0
        self._get_base_data, self._get_infer_params = get_base_data, get_infer_params

    def run(self, cond_png, audio, seed=42):
        """Streaming generation over the whole audio. Returns (frames uint8 (N,512,512,3), per-chunk ms)."""
        import torch

        from flash_head.inference import get_audio_embedding, run_pipeline

        self._get_base_data(self.pipe, cond_image_path_or_dir=cond_png, base_seed=seed, use_face_crop=False)
        p = self._get_infer_params()
        sr, fps, cached = p["sample_rate"], p["tgt_fps"], p["cached_audio_duration"]
        frame_num, motion = p["frame_num"], p["motion_frames_num"]
        slice_len = frame_num - motion
        slice_samples = slice_len * sr // fps
        a = np.asarray(audio, np.float32)
        rem = len(a) % slice_samples
        if rem:
            a = np.concatenate([a, np.zeros(slice_samples - rem, np.float32)])
        dq = deque([0.0] * (sr * cached), maxlen=sr * cached)
        end_idx = cached * fps
        start_idx = end_idx - frame_num
        out, ms = [], []
        for sl in a.reshape(-1, slice_samples):
            torch.cuda.synchronize()
            t = time.time()
            dq.extend(sl.tolist())
            emb = get_audio_embedding(self.pipe, np.array(dq), start_idx, end_idx)
            video = run_pipeline(self.pipe, emb)
            video = video[motion:]
            torch.cuda.synchronize()
            ms.append((time.time() - t) * 1000)
            out.append(video.cpu().numpy().astype(np.uint8))
        frames = np.concatenate(out, 0)
        return frames, ms, slice_len
