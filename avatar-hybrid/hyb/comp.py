"""1080p composite: the plate, the generation window (soft edges), the self-drawing board (the tutor's own visual code,
pre-rendered parts from avatar-assembly v4) under the person (ink hidden where the person matte is), light grain."""
import json

import numpy as np
from PIL import Image

from . import geo
from .board import BoardTimeline


class Compositor:
    def __init__(self, plate_path, spec_path, base_dir, ink_opacity=0.92, grain=0.006, feather=28):
        self.plate = np.asarray(geo.plate_frame(plate_path), np.float32)
        bw, bh = geo.BOARD["width"], geo.BOARD["height"]
        self.board = BoardTimeline(json.loads(open(spec_path).read()), base_dir, aspect=bw / bh)
        x0, y0, x1, y1 = geo.board_rect_px()
        self.brect = (int(round(x0)), int(round(y0)), int(round(x1)), int(round(y1)))
        self.ink_opacity, self.grain = ink_opacity, grain
        from .frame import feather_window
        self.win_a = feather_window(feather)[..., None]
        self.key, self.ink = None, None
        self.rng = np.random.default_rng(7)

    def _ink(self, t):
        key = tuple(self.board._progress(e, t) for e in self.board.els)
        if key != self.key:
            self.key = key
            rgba = self.board.draw(key)
            x0, y0, x1, y1 = self.brect
            im = Image.fromarray(rgba).resize((x1 - x0, y1 - y0), Image.LANCZOS)
            a = np.asarray(im, np.float32) / 255
            self.ink = a
        return self.ink

    def frame(self, t, win_rgb, win_matte):
        """t seconds; win_rgb (GEN_H, GEN_W, 3) uint8; win_matte (GEN_H, GEN_W) uint8 -> (1080, 1920, 3) uint8."""
        x0, y0, w, h = geo.WIN
        out = self.plate.copy()
        win = np.asarray(Image.fromarray(win_rgb).resize((w, h), Image.LANCZOS), np.float32)
        out[y0:y0 + h, x0:x0 + w] = out[y0:y0 + h, x0:x0 + w] * (1 - self.win_a) + win * self.win_a
        person = np.zeros(out.shape[:2], np.float32)
        person[y0:y0 + h, x0:x0 + w] = np.asarray(Image.fromarray(win_matte).resize((w, h), Image.BILINEAR),
                                                  np.float32) / 255
        ink = self._ink(t)
        bx0, by0, bx1, by1 = self.brect
        a = ink[..., 3:4] * self.ink_opacity * (1 - person[by0:by1, bx0:bx1, None])
        col = ink[..., :3]
        reg = out[by0:by1, bx0:bx1]
        out[by0:by1, bx0:bx1] = reg * (1 - a * (1 - col))  # multiply blend: ink takes the board's light
        if self.grain:
            n = self.rng.standard_normal(out.shape[:2]).astype(np.float32)[..., None] * (255 * self.grain)
            out += n
        return out.clip(0, 255).astype(np.uint8)
