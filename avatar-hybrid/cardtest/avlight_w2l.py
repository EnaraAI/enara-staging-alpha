# Wav2Lip 256 (mouth and lower face, 256 px face crop) as LiveTalking ships it (models/wav2lip_v2.py + conv.py,
# https://github.com/lipku/LiveTalking, Apache-2.0, (C) 2024 LiveTalking@lipku). Copied for the light avatar scout
# (claude/lms-avatar-light-scout). Licence note: the original Wav2Lip is research / non-commercial only and these 256
# weights carry no stated licence, so this is for measuring only.
import torch
from torch import nn


class Conv2d(nn.Module):
    def __init__(self, cin, cout, kernel_size, stride, padding, residual=False):
        super().__init__()
        self.conv_block = nn.Sequential(nn.Conv2d(cin, cout, kernel_size, stride, padding), nn.BatchNorm2d(cout))
        self.act = nn.ReLU()
        self.residual = residual

    def forward(self, x):
        out = self.conv_block(x)
        if self.residual:
            out = out + x
        return self.act(out)


class Conv2dTranspose(nn.Module):
    def __init__(self, cin, cout, kernel_size, stride, padding, output_padding=0):
        super().__init__()
        self.conv_block = nn.Sequential(nn.ConvTranspose2d(cin, cout, kernel_size, stride, padding, output_padding),
                                        nn.BatchNorm2d(cout))
        self.act = nn.ReLU()

    def forward(self, x):
        return self.act(self.conv_block(x))


def _c(cin, cout, k, s, p, r=False):
    return Conv2d(cin, cout, kernel_size=k, stride=s, padding=p, residual=r)


def _t(cin, cout, k, s, p, op=0):
    return Conv2dTranspose(cin, cout, kernel_size=k, stride=s, padding=p, output_padding=op)


class Wav2Lip(nn.Module):
    """Input: mel (B, 1, 80, 16), face (B, 6, 256, 256) = [lower half zeroed, reference] in BGR 0..1. Output (B, 3, 256, 256)."""

    def __init__(self):
        super().__init__()
        self.face_encoder_blocks = nn.ModuleList([
            nn.Sequential(_c(6, 16, 7, 1, 3)),
            nn.Sequential(_c(16, 32, 3, 2, 1), _c(32, 32, 3, 1, 1, True), _c(32, 32, 3, 1, 1, True)),
            nn.Sequential(_c(32, 64, 3, 2, 1), _c(64, 64, 3, 1, 1, True), _c(64, 64, 3, 1, 1, True), _c(64, 64, 3, 1, 1, True)),
            nn.Sequential(_c(64, 128, 3, 2, 1), _c(128, 128, 3, 1, 1, True), _c(128, 128, 3, 1, 1, True)),
            nn.Sequential(_c(128, 256, 3, 2, 1), _c(256, 256, 3, 1, 1, True), _c(256, 256, 3, 1, 1, True)),
            nn.Sequential(_c(256, 512, 3, 2, 1), _c(512, 512, 3, 1, 1, True)),
            nn.Sequential(_c(512, 512, 3, 2, 1), _c(512, 512, 3, 1, 1, True)),
            nn.Sequential(_c(512, 512, 4, 1, 0), _c(512, 512, 1, 1, 0))])
        self.audio_encoder = nn.Sequential(
            _c(1, 32, 3, 1, 1), _c(32, 32, 3, 1, 1, True), _c(32, 32, 3, 1, 1, True),
            _c(32, 64, 3, (3, 1), 1), _c(64, 64, 3, 1, 1, True), _c(64, 64, 3, 1, 1, True),
            _c(64, 128, 3, 3, 1), _c(128, 128, 3, 1, 1, True), _c(128, 128, 3, 1, 1, True),
            _c(128, 256, 3, (3, 2), 1), _c(256, 256, 3, 1, 1, True),
            _c(256, 512, 3, 1, 0), _c(512, 512, 1, 1, 0))
        self.face_decoder_blocks = nn.ModuleList([
            nn.Sequential(_c(512, 512, 1, 1, 0)),
            nn.Sequential(_t(1024, 512, 4, 1, 0), _c(512, 512, 3, 1, 1, True)),
            nn.Sequential(_t(1024, 512, 3, 2, 1, 1), _c(512, 512, 3, 1, 1, True)),
            nn.Sequential(_t(1024, 512, 3, 2, 1, 1), _c(512, 512, 3, 1, 1, True), _c(512, 512, 3, 1, 1, True)),
            nn.Sequential(_t(768, 384, 3, 2, 1, 1), _c(384, 384, 3, 1, 1, True), _c(384, 384, 3, 1, 1, True)),
            nn.Sequential(_t(512, 256, 3, 2, 1, 1), _c(256, 256, 3, 1, 1, True), _c(256, 256, 3, 1, 1, True)),
            nn.Sequential(_t(320, 128, 3, 2, 1, 1), _c(128, 128, 3, 1, 1, True), _c(128, 128, 3, 1, 1, True)),
            nn.Sequential(_t(160, 64, 3, 2, 1, 1), _c(64, 64, 3, 1, 1, True), _c(64, 64, 3, 1, 1, True))])
        self.output_block = nn.Sequential(_c(80, 32, 3, 1, 1), nn.Conv2d(32, 3, kernel_size=1, stride=1, padding=0),
                                          nn.Sigmoid())

    def forward(self, mel, face, a_alpha=1.0):
        feats = []
        x = face
        for f in self.face_encoder_blocks:
            x = f(x)
            feats.append(x)
        x = self.audio_encoder(mel)
        if a_alpha != 1.0:  # LiveTalking's audio strength (larger = wider mouth movement)
            x = x * a_alpha
        for f in self.face_decoder_blocks:
            x = torch.cat((f(x), feats.pop()), dim=1)
        return self.output_block(x)


def load(path, device="cpu", dtype=torch.float32):
    ck = torch.load(path, map_location="cpu", weights_only=True)  # plain tensors only (no pickled code)
    sd = ck.get("state_dict", ck)
    m = Wav2Lip()
    m.load_state_dict({k.replace("module.", ""): v for k, v in sd.items()})
    return m.to(device=device, dtype=dtype).eval().requires_grad_(False)
