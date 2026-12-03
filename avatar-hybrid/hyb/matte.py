"""Person matte with BiRefNet (ZhengPeng7/BiRefNet, MIT), batched, fp16 on GPU."""
import numpy as np

BIREFNET = ("ZhengPeng7/BiRefNet", "e2bf8e4460fc8fa32bba5ea4d94b3233d367b0e4")


class Matter:
    def __init__(self, size=1024):
        import torch
        from transformers import AutoModelForImageSegmentation

        self.torch = torch
        self.size = size
        self.net = AutoModelForImageSegmentation.from_pretrained(BIREFNET[0], revision=BIREFNET[1],
                                                                 trust_remote_code=True)
        self.net = self.net.to("cuda").eval().half()
        self.mean = torch.tensor([0.485, 0.456, 0.406], device="cuda").view(1, 3, 1, 1)
        self.std = torch.tensor([0.229, 0.224, 0.225], device="cuda").view(1, 3, 1, 1)

    def __call__(self, frames, batch=8):
        """frames: (N, H, W, 3) uint8 RGB -> (N, H, W) uint8 alpha."""
        torch = self.torch
        import torch.nn.functional as F

        frames = np.asarray(frames)
        if frames.ndim == 3:
            frames = frames[None]
        n, h, w = frames.shape[:3]
        out = np.zeros((n, h, w), np.uint8)
        with torch.no_grad():
            for i in range(0, n, batch):
                x = torch.from_numpy(frames[i:i + batch]).to("cuda").permute(0, 3, 1, 2).float() / 255
                x = F.interpolate(x, (self.size, self.size), mode="bilinear", align_corners=False)
                x = ((x - self.mean) / self.std).half()
                y = self.net(x)[-1].float().sigmoid()
                y = F.interpolate(y, (h, w), mode="bilinear", align_corners=False)[:, 0]
                out[i:i + batch] = (y.clamp(0, 1) * 255).round().byte().cpu().numpy()
        return out
