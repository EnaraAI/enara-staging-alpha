"""Scene and teacher configuration (same board and coordinates as the avatar-pathb prototype).

World: metres, y up. The board is a 16:9 plane on the wall at z = BOARD.center z, facing +z (towards the student).
Board coordinates (u, v) in [0,1], origin at the TOP-LEFT corner, v downwards (the Lesson Stream `at`).
"""
from dataclasses import dataclass, field

import numpy as np

FPS = 30


@dataclass
class Board:
    center: tuple = (-0.5, 1.42, 0.03)  # 2.4 m wide, bottom edge ~0.75 m, top edge ~2.1 m
    width: float = 2.4
    height: float = 1.35

    def to_world(self, uv):
        uv = np.asarray(uv, dtype=np.float64)
        c = self.center
        return np.stack([c[0] - self.width / 2 + uv[..., 0] * self.width,
                         c[1] + self.height / 2 - uv[..., 1] * self.height,
                         np.full(uv.shape[:-1], c[2])], -1)

    def to_uv(self, p):
        p = np.asarray(p, dtype=np.float64)
        c = self.center
        return np.stack([(p[..., 0] - (c[0] - self.width / 2)) / self.width,
                         (c[1] + self.height / 2 - p[..., 1]) / self.height], -1)

    @property
    def normal(self):
        return np.array([0.0, 0.0, 1.0])


@dataclass
class Teacher:
    """Per-teacher settings (prototype config/characters.json, adapted to SMPL-X)."""
    name: str = "m2"
    height: float = 1.78          # metres; used to pick betas when none are given
    betas: list = None            # SMPL-X betas (10) from the body fit; None = fit beta[0] to `height`
    home: tuple = (1.05, 0.55)    # [x, z] stand point beside the board (board right edge is x = 0.7)
    stand_offset: tuple = (0.40, 0.34)  # body relative to the pen tip while writing ([x right of it, z out])
    write_yaw: float = -1.3       # body turn while writing (rad, negative = towards the board)
    elbow_pole: tuple = (1.0, 0.7, 0.3)  # [down, out, back] weights of the elbow direction
    pen_lift: float = 0.015       # pen-up height off the board between strokes (m)
    seed: int = 0


TEACHERS = {
    "f": Teacher(name="f", height=1.66, home=(1.05, 0.55), stand_offset=(0.30, 0.26), seed=1),
    "m2": Teacher(name="m2", height=1.78, home=(1.05, 0.55), stand_offset=(0.40, 0.34), seed=2),
}


@dataclass
class Scene:
    board: Board = field(default_factory=Board)
    student: tuple = (0.0, 1.2, 5.0)  # the student's eyes (the prototype camera position)
    fps: int = FPS


def yaw_to(p_from, p_to):
    return float(np.arctan2(p_to[0] - p_from[0], p_to[2] - p_from[2]))


def yaw_to_student(p_xz, scene: Scene):
    """Face the class, but never turn the back to the board entirely (prototype rule)."""
    s = scene.student
    return float(np.clip(np.arctan2(s[0] - p_xz[0], s[2] - p_xz[1]), -0.6, 0.35))
