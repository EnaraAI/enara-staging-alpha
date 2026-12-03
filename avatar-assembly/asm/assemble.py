"""Assembly renderer: the teacher at the whiteboard in one Gaussian scene.

    python assemble.py --cfg job.json        (cwd /opt/RGBAvatar: RGBAvatar's package names are generic)

* Body: ExAvatar baked body (body_lbs.npz, BODY_V1.md) driven by the motion engine's SMPL-X sequence (re-composed on
  the body's own skeleton). Its head region and everything above the neck cut plane are removed.
* Head: RGBAvatar Gaussians bound to FLAME. FLAME is evaluated in its canonical frame with the head driver's jaw +
  expression and the motion engine's eye poses (no global/neck rotation), mapped into the body's zero pose by one
  similarity fitted on the head/neck/jaw/eye joints, then skinned by the body's own neck (12) and head (15) joint
  transforms with FLAME's root weight. So the head's global pose is exactly the motion engine's head joint and the
  head path adds no rotation.
* Head fit: scale from the head extents, then trimmed ICP (with scale) of the FLAME face/front surface onto the body's
  head-region Gaussians in the zero pose (fallback: extents + joints).
* Seam: the face and the front of the head come from the head model, the back of the head (hair, bun) and the back
  of the neck from the body (the monocular head has no good back). Body Gaussians in front of the split plane are
  dropped in the head region and above `body_up` past the neck cut plane (40 % neck->head); head Gaussians fade in
  over `band` above the cut and fade out over `back_band` behind the split, so the two overlap. Head colour: one
  per-channel gain from a cheek/nose/forehead box (head vs the body's own face colour), at `color_strength`.
* Scene: light wall + floor + baseboard, 16:9 board with frame, ink revealed point by point from the json timings,
  x^2 highlight while pointing, dashed hand-over zone, soft floor shadow, the marker as Gaussians (occluded by the
  hand like any other part). Face close-up camera following the head: inset + a separate face video for scoring.
"""
import argparse
import json
import math
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image
import torch

sys.path[:0] = ["/opt/enara", "/opt/enara/v2", "/opt/RGBAvatar"]
import rgba_tool as RT  # noqa: E402

DEV = "cuda"
C0 = 0.28209479177387814
FPS = 30
HEADJ = [15, 22, 23, 24]


def log(**k):
    print(json.dumps(k, default=lambda o: o.tolist() if hasattr(o, "tolist") else str(o)), flush=True)


# ----------------------------------------------------------------------------------------------- maths
def rodrigues(rv):
    th = rv.norm(dim=-1, keepdim=True).clamp_min(1e-8)
    k = rv / th
    K = torch.zeros(rv.shape[:-1] + (3, 3), device=rv.device, dtype=rv.dtype)
    K[..., 0, 1], K[..., 0, 2] = -k[..., 2], k[..., 1]
    K[..., 1, 0], K[..., 1, 2] = k[..., 2], -k[..., 0]
    K[..., 2, 0], K[..., 2, 1] = -k[..., 1], k[..., 0]
    th = th[..., None]
    eye = torch.eye(3, device=rv.device, dtype=rv.dtype).expand_as(K)
    return eye + torch.sin(th) * K + (1 - torch.cos(th)) * (K @ K)


def rigid_transform(R, J, parents):
    """SMPL batch_rigid_transform. R (T,55,3,3), J (55,3) rest joints -> (T,55,4,4) relative transforms."""
    T, n = R.shape[:2]
    rel = J.clone()
    rel[1:] = J[1:] - J[parents[1:]]
    M = torch.zeros(T, n, 4, 4, device=R.device, dtype=R.dtype)
    M[..., :3, :3] = R
    M[..., :3, 3] = rel[None]
    M[..., 3, 3] = 1
    chain = [M[:, 0]]
    for j in range(1, n):
        chain.append(chain[parents[j]] @ M[:, j])
    G = torch.stack(chain, 1)
    jh = torch.cat([J, torch.zeros(n, 1, device=R.device, dtype=R.dtype)], 1)
    G = G.clone()
    G[..., :3, 3] = G[..., :3, 3] - (G @ jh[None, :, :, None])[..., :3, 0]
    return G


def smoothstep(x):
    x = x.clamp(0, 1)
    return x * x * (3 - 2 * x)


def umeyama(src, dst, rotation=True):
    """dst ~ s R src + t (least squares)."""
    ms, md = src.mean(0), dst.mean(0)
    a, b = src - ms, dst - md
    if rotation:
        U, S, Vt = np.linalg.svd(b.T @ a / len(src))
        D = np.eye(3)
        if np.linalg.det(U) * np.linalg.det(Vt) < 0:
            D[2, 2] = -1
        R = U @ D @ Vt
        s = np.trace(np.diag(S) @ D) / (a ** 2).sum() * len(src)
    else:
        R = np.eye(3)
        s = (a * b).sum() / (a ** 2).sum()
    t = md - s * R @ ms
    return s, R, t


# ----------------------------------------------------------------------------------------------- camera
class Cam:
    def __init__(self, eye, target, yfov_deg, W, H):
        from dataset.nersemble_ga_dataset import proj_mat

        eye, target = np.asarray(eye, float), np.asarray(target, float)
        f = target - eye
        f /= np.linalg.norm(f)
        r = np.cross(f, [0.0, 1.0, 0.0])
        r /= np.linalg.norm(r)
        d = np.cross(f, r)
        self.R = np.stack([r, d, f])  # world -> camera (OpenCV: x right, y down, z forward)
        self.eye = eye
        self.W, self.H = W, H
        self.fy = self.fx = H / 2 / math.tan(math.radians(yfov_deg) / 2)
        self.fov_y = math.radians(yfov_deg)
        self.fov_x = 2 * math.atan(W / 2 / self.fx)
        w2c = np.eye(4)
        w2c[:3, :3] = self.R
        w2c[:3, 3] = -self.R @ eye
        self.view = torch.tensor(w2c, dtype=torch.float32)
        self.proj = proj_mat(self.fx, self.fy, W / 2, H / 2, W, H) @ self.view
        self.pos = torch.tensor(eye, dtype=torch.float32)

    def rays(self, ss=1):
        """World ray directions per (supersampled) pixel centre, (H*ss, W*ss, 3)."""
        H, W = self.H * ss, self.W * ss
        u = (np.arange(W) + 0.5) / ss
        v = (np.arange(H) + 0.5) / ss
        uu, vv = np.meshgrid(u, v)
        dc = np.stack([(uu - self.W / 2) / self.fx, (vv - self.H / 2) / self.fy, np.ones_like(uu)], -1)
        return dc @ self.R  # R^T applied to row vectors

    def project(self, X):
        Xc = (np.asarray(X) - self.eye) @ self.R.T
        return np.stack([Xc[..., 0] / Xc[..., 2] * self.fx + self.W / 2, Xc[..., 1] / Xc[..., 2] * self.fy + self.H / 2], -1)


def render_gs(cam, g):
    from diff_renderer import GaussianAttributes  # noqa: F401
    from model.mv_reconstruction import render_gs_batch

    out = render_gs_batch(cam.fov_x, cam.fov_y, cam.W, cam.H, cam.view.cuda()[None], cam.proj.cuda()[None],
                          cam.pos.cuda()[None], torch.zeros(1, 3, device=DEV), g)
    return out["color"][0].clamp(0, 1), out["alpha"][0].clamp(0, 1)


# ----------------------------------------------------------------------------------------------- room
WALL = np.array([0.915, 0.905, 0.875])
FLOOR = np.array([0.74, 0.70, 0.645])
BASE = np.array([0.80, 0.79, 0.76])
FRAME = np.array([0.70, 0.72, 0.75])
BOARD = np.array([0.978, 0.978, 0.968])


class Room:
    """Static backdrop for one camera (2x supersampled) + the board uv map for the ink."""

    def __init__(self, cam, board, ss=2):
        c, bw, bh = np.asarray(board["center"], float), board["width"], board["height"]
        e = cam.eye
        d = cam.rays(ss)
        big = 1e9
        with np.errstate(divide="ignore", invalid="ignore"):
            t_floor = np.where(d[..., 1] < -1e-6, -e[1] / d[..., 1], big)
            t_wall = np.where(d[..., 2] < -1e-6, (-0.02 - e[2]) / d[..., 2], big)
            t_board = np.where(d[..., 2] < -1e-6, (c[2] - e[2]) / d[..., 2], big)
        pb = e + d * t_board[..., None]
        bu = (pb[..., 0] - (c[0] - bw / 2)) / bw
        bv = (c[1] + bh / 2 - pb[..., 1]) / bh
        fr = 0.035
        in_board = (bu >= 0) & (bu <= 1) & (bv >= 0) & (bv <= 1)
        in_frame = (pb[..., 0] > c[0] - bw / 2 - fr) & (pb[..., 0] < c[0] + bw / 2 + fr) & \
                   (pb[..., 1] > c[1] - bh / 2 - fr) & (pb[..., 1] < c[1] + bh / 2 + fr) & ~in_board
        floor = t_floor < t_wall
        pw = e + d * t_wall[..., None]
        pf = e + d * t_floor[..., None]
        img = np.zeros(d.shape[:2] + (3,))
        # wall: soft corner shading towards the floor, slight vignette at the top
        yw = np.clip(pw[..., 1], 0, 4)
        wall = WALL[None, None] * (1 - 0.07 * np.exp(-yw / 0.18))[..., None] * (1 - 0.03 * np.clip(yw - 2.0, 0, 1))[..., None]
        wall = np.where((yw < 0.09)[..., None], BASE[None, None] * (0.96 + 0.04 * (yw / 0.09))[..., None], wall)
        zf = np.clip(pf[..., 2], 0, 20)
        fl = FLOOR[None, None] * (1 - 0.10 * np.exp(-zf / 0.25))[..., None] * (0.97 + 0.03 * np.clip(zf / 5, 0, 1))[..., None]
        img = np.where(floor[..., None], fl, wall)
        img = np.where(in_frame[..., None], FRAME[None, None], img)
        img = np.where(in_board[..., None], BOARD[None, None], img)
        # a thin shadow under the board frame's lower edge on the wall
        sh = (~in_board) & (~in_frame) & (~floor) & (pw[..., 1] < c[1] - bh / 2 - fr) & \
             (pw[..., 1] > c[1] - bh / 2 - fr - 0.05) & (np.abs(pw[..., 0] - c[0]) < bw / 2 + fr)
        img = np.where(sh[..., None], img * (0.94 + 0.06 * np.clip((c[1] - bh / 2 - fr - pw[..., 1]) / 0.05, 0, 1))[..., None], img)
        H, W = cam.H, cam.W
        ds = lambda a: a.reshape(H, ss, W, ss, *a.shape[2:]).mean((1, 3))  # noqa: E731
        self.bg = torch.tensor(ds(img), dtype=torch.float32, device=DEV).permute(2, 0, 1)  # (3,H,W)
        self.board_cov = torch.tensor(ds(in_board.astype(np.float64)), dtype=torch.float32, device=DEV)[None]
        # ink sampling grid at pixel centres (1x)
        c1 = d.reshape(H, ss, W, ss, 3)[:, ss // 2, :, ss // 2]
        tb = (c[2] - e[2]) / np.minimum(c1[..., 2], -1e-6)
        p1 = e + c1 * tb[..., None]
        u1 = (p1[..., 0] - (c[0] - bw / 2)) / bw
        v1 = (c[1] + bh / 2 - p1[..., 1]) / bh
        self.grid = torch.tensor(np.stack([u1 * 2 - 1, v1 * 2 - 1], -1), dtype=torch.float32, device=DEV)[None]
        self.floor_mask = torch.tensor(ds(floor.astype(np.float64)), dtype=torch.float32, device=DEV)
        pfc = pf.reshape(H, ss, W, ss, 3)[:, ss // 2, :, ss // 2]
        self.floor_xz = torch.tensor(pfc[..., [0, 2]], dtype=torch.float32, device=DEV)

    def compose(self, ink_rgba, color, alpha, feet=None):
        """ink_rgba (4,h,w) on GPU (premultiplied), color/alpha from the rasteriser -> (3,H,W)."""
        bg = self.bg
        if feet is not None:  # soft floor shadow: one wide blob under the body + contact shadows at the feet
            fx = self.floor_xz
            cx, cz = feet[:, [0, 2]].mean(0)
            s = 0.30 * torch.exp(-(((fx[..., 0] - cx) / 0.30) ** 2 + ((fx[..., 1] - cz) / 0.22) ** 2))
            for p in feet:
                k = float(np.clip(1 - p[1] / 0.12, 0, 1))
                s = s + 0.30 * k * torch.exp(-(((fx[..., 0] - p[0]) / 0.085) ** 2 + ((fx[..., 1] - p[2]) / 0.07) ** 2))
            bg = bg * (1 - (s.clamp(0, 0.6) * self.floor_mask)[None])
        ink = torch.nn.functional.grid_sample(ink_rgba[None], self.grid, mode="bilinear", align_corners=False)[0]
        a = ink[3:4] * self.board_cov
        bg = bg * (1 - a) + ink[:3] * self.board_cov
        return color + bg * (1 - alpha)


# ----------------------------------------------------------------------------------------------- plate (v3)
def gblur(x, sigma):
    """Separable Gaussian blur of (C,H,W) on the GPU."""
    if sigma <= 0:
        return x
    r = int(math.ceil(3 * sigma))
    k = torch.exp(-0.5 * (torch.arange(-r, r + 1, device=x.device, dtype=x.dtype) / sigma) ** 2)
    k = k / k.sum()
    C = x.shape[0]
    y = torch.nn.functional.conv2d(torch.nn.functional.pad(x[None], (r, r, 0, 0), mode="replicate"),
                                   k.view(1, 1, 1, -1).repeat(C, 1, 1, 1), groups=C)
    y = torch.nn.functional.conv2d(torch.nn.functional.pad(y, (0, 0, r, r), mode="replicate"),
                                   k.view(1, 1, -1, 1).repeat(C, 1, 1, 1), groups=C)
    return y[0]


class Plate:
    """A photographic background plate whose camera was fitted to our world: the front wall (with the whiteboard)
    is the plane z = wall_z, the floor is y = 0. Gives the receiver points for shadows and the board uv per pixel."""

    def __init__(self, cam, board, pc):
        H, W = cam.H, cam.W
        im = Image.open(pc["image"]).convert("RGB")
        if pc.get("crop"):
            im = im.crop(tuple(pc["crop"]))
        im = im.resize((W, H), Image.BICUBIC)
        self.img = torch.tensor(np.asarray(im), dtype=torch.float32, device=DEV).permute(2, 0, 1) / 255
        c, bw, bh = np.asarray(board["center"], float), board["width"], board["height"]
        e = cam.eye
        ss = 2
        d = cam.rays(ss)
        big = 1e9
        wz = pc.get("wall_z", 0.0)
        with np.errstate(divide="ignore", invalid="ignore"):
            t_floor = np.where(d[..., 1] < -1e-6, -e[1] / d[..., 1], big)
            t_wall = np.where(d[..., 2] < -1e-6, (wz - e[2]) / d[..., 2], big)
            t_board = np.where(d[..., 2] < -1e-6, (c[2] - e[2]) / d[..., 2], big)
        pb = e + d * t_board[..., None]
        bu = (pb[..., 0] - (c[0] - bw / 2)) / bw
        bv = (c[1] + bh / 2 - pb[..., 1]) / bh
        in_board = (bu >= 0) & (bu <= 1) & (bv >= 0) & (bv <= 1)
        floor = t_floor < t_wall
        P = np.where(floor[..., None], e + d * t_floor[..., None], e + d * t_wall[..., None])
        ds = lambda a: a.reshape(H, ss, W, ss, *a.shape[2:]).mean((1, 3))  # noqa: E731
        self.board_cov = torch.tensor(ds(in_board.astype(np.float64)), dtype=torch.float32, device=DEV)[None]
        c1 = d.reshape(H, ss, W, ss, 3)[:, ss // 2, :, ss // 2]
        tb = (c[2] - e[2]) / np.minimum(c1[..., 2], -1e-6)
        p1 = e + c1 * tb[..., None]
        u1 = (p1[..., 0] - (c[0] - bw / 2)) / bw
        v1 = (c[1] + bh / 2 - p1[..., 1]) / bh
        self.grid = torch.tensor(np.stack([u1 * 2 - 1, v1 * 2 - 1], -1), dtype=torch.float32, device=DEV)[None]
        Pc = P.reshape(H, ss, W, ss, 3)[:, ss // 2, :, ss // 2]
        self.P = torch.tensor(Pc, dtype=torch.float32, device=DEV)  # receiver points (H,W,3)
        self.floor = torch.tensor(ds(floor.astype(np.float64)), dtype=torch.float32, device=DEV)
        self.floor_xz = self.P[..., [0, 2]]
        m = self.board_cov[0] > 0.99
        er = torch.nn.functional.max_pool2d((~m).float()[None, None], 21, 1, 10)[0, 0] < 0.5  # eroded board
        self.white = self.img[:, er].median(1).values if er.sum() > 100 else torch.ones(3, device=DEV) * 0.95
        self.ink_opacity = pc.get("ink_opacity", 0.9)
        self.dof = pc.get("dof_sigma", 1.0)
        self.soft, self.wrap = pc.get("teacher_soft", 0.6), pc.get("light_wrap", 0.35)

    def compose(self, ink_rgba, color, alpha, shade=None):
        bg = self.img if shade is None else self.img * shade[None]
        ink = torch.nn.functional.grid_sample(ink_rgba[None], self.grid, mode="bilinear", align_corners=False)[0]
        k = self.board_cov * self.ink_opacity
        bg = bg * (1 - ink[3:4] * k) + ink[:3] * k
        bg = gblur(bg, self.dof)
        # the camera is not sharper on the teacher than on the room: soften the layer a little and wrap a bit of the
        # room's light around its edges
        cs, as_ = gblur(color, self.soft), gblur(alpha, self.soft)
        w = (as_ * (1 - gblur(as_, 4.0))).clamp(0, 1) * self.wrap
        cs = cs * (1 - w) + gblur(bg, 8.0) * as_ * w
        return cs + bg * (1 - as_)


class ShadowMap:
    """Soft shadows from the teacher's Gaussians: a depth + alpha map from the light (depth rendered as colour),
    looked up for every receiver point of the plate (floor, wall, whiteboard)."""

    def __init__(self, sc):
        Ld = np.asarray(sc.get("light_dir", [-0.55, 0.9, 0.55]), float)
        self.L = Ld / np.linalg.norm(Ld)
        self.res = sc.get("res", 640)
        self.dist = sc.get("dist", 9.0)
        self.fov = sc.get("fov", 22.0)
        self.strength = sc.get("strength", 0.38)
        self.blur = sc.get("blur", [4.0, 14.0])
        self.bias = sc.get("bias", 0.06)

    def shade(self, g, center, P):
        """g: GaussianAttributes (batch 1) of everything that casts shadows; P (H,W,3) receivers -> shade (H,W)."""
        from diff_renderer import GaussianAttributes

        Lpos = np.asarray(center, float) + self.L * self.dist
        lc = Cam(Lpos, center, self.fov, self.res, self.res)
        lp = torch.tensor(Lpos, dtype=torch.float32, device=DEV)
        dl = (g.xyz[0] - lp).norm(dim=1, keepdim=True) / 20.0
        sh = ((dl.repeat(1, 3) - 0.5) / C0)[:, None, :]
        col, a = render_gs(lc, GaussianAttributes(g.xyz, g.opacity, g.scaling, g.rotation, sh[None]))
        depth = col[0:1] / a.clamp_min(1e-4) * 20.0
        ab = 0.6 * gblur(a, self.blur[0]) + 0.4 * gblur(a, self.blur[1])
        R = torch.tensor(lc.R, dtype=torch.float32, device=DEV)
        Xc = (P - lp) @ R.T
        u = Xc[..., 0] / Xc[..., 2] * lc.fx + lc.W / 2
        v = Xc[..., 1] / Xc[..., 2] * lc.fy + lc.H / 2
        grid = torch.stack([u / lc.W * 2 - 1, v / lc.H * 2 - 1], -1)[None]
        sa = torch.nn.functional.grid_sample(ab[None], grid, align_corners=False)[0, 0]
        sd = torch.nn.functional.grid_sample(gblur(depth * (a > 0.05), 2.0)[None], grid, align_corners=False)[0, 0]
        dP = (P - lp).norm(dim=-1)
        occ = (dP > sd + self.bias).float()
        return 1 - self.strength * sa * occ


class Post:
    """Camera realism: teacher grade to the plate's white, vignette, slow handheld drift, sensor grain."""

    def __init__(self, pc, W, H, plate):
        self.pc = pc
        g = plate.white / plate.white.mean()
        self.teacher_gain = (g ** pc.get("wb_strength", 0.8)) * pc.get("exposure", 1.0)
        yy, xx = torch.meshgrid(torch.linspace(-1, 1, H, device=DEV), torch.linspace(-1, 1, W, device=DEV), indexing="ij")
        r2 = (xx ** 2 + yy ** 2) / 2
        self.vign = (1 - pc.get("vignette", 0.16) * r2 ** 1.3)[None]
        self.base = torch.stack([xx, yy], -1)[None]
        self.W, self.H = W, H
        self.gen = torch.Generator(device=DEV).manual_seed(5)

    def __call__(self, img, t):
        pc = self.pc
        img = img.clamp(0, 1) * self.vign
        c = pc.get("contrast", 0.05)  # gentle S-curve around mid grey
        img = img + c * (img - 0.5) * (1 - (2 * img - 1).abs())
        amp = pc.get("drift_px", 1.4)
        dx = amp * (0.7 * math.sin(2 * math.pi * t / 7.3 + 0.4) + 0.3 * math.sin(2 * math.pi * t / 2.9 + 1.7))
        dy = amp * (0.6 * math.sin(2 * math.pi * t / 6.1 + 2.1) + 0.4 * math.sin(2 * math.pi * t / 3.7))
        grid = self.base + torch.tensor([dx * 2 / self.W, dy * 2 / self.H], device=DEV)
        img = torch.nn.functional.grid_sample(img[None], grid, mode="bilinear", padding_mode="border", align_corners=False)[0]
        gl, gc = pc.get("grain", 0.011), pc.get("grain_chroma", 0.004)
        n = torch.randn(1, self.H, self.W, device=DEV, generator=self.gen) * gl + \
            torch.randn(3, self.H, self.W, device=DEV, generator=self.gen) * gc
        n = gblur(n, 0.6)  # sensor grain is not pixel-white
        return img + n * (0.6 + 0.8 * img.mean(0, keepdim=True).clamp(0, 1))


# ----------------------------------------------------------------------------------------------- ink
class Ink:
    """The board texture: strokes revealed up to time t, the x^2 highlight while pointing, the hand-over zone."""
    TW, TH = 2048, 1152

    def __init__(self, side):
        self.items = side["ink"]
        ev = side["events"]
        self.zone = next(((e["zone"], e["t_start"]) for e in ev if e["type"] == "handover"), None)
        self.point = next(((e["at"], e["t_start"], e["t_end"]) for e in ev if e["type"] == "point"), None)
        self.key = None
        self.tex = None

    def at(self, t):
        n = sum(int(tt <= t) for it in self.items for s in it["strokes"] for tt in s["t"])
        hl = self.point is not None and self.point[1] + 0.5 <= t <= self.point[2] + 1.5
        zn = self.zone is not None and t >= self.zone[1]
        key = (n, hl, zn)
        if key != self.key:
            self.key = key
            self.tex = self._draw(t, hl, zn)
        return self.tex

    def _draw(self, t, hl, zn):
        from PIL import Image, ImageDraw

        W, H = self.TW, self.TH
        im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        d = ImageDraw.Draw(im)
        if zn:
            u0, v0, u1, v1 = self.zone[0]
            col = (40, 90, 205, 255)
            n = 48
            for k in range(0, n, 2):
                a, b = k / n, (k + 1) / n
                for p, q in (((u0 + (u1 - u0) * a, v0), (u0 + (u1 - u0) * b, v0)),
                             ((u0 + (u1 - u0) * a, v1), (u0 + (u1 - u0) * b, v1)),
                             ((u0, v0 + (v1 - v0) * a), (u0, v0 + (v1 - v0) * b)),
                             ((u1, v0 + (v1 - v0) * a), (u1, v0 + (v1 - v0) * b))):
                    d.line([(p[0] * W, p[1] * H), (q[0] * W, q[1] * H)], fill=col, width=9)
        if hl:
            (u, v), r = self.point[0], 0.05
            d.ellipse([(u - r * 0.6) * W, (v - r) * H, (u + r * 0.6) * W, (v + r) * H], outline=(230, 120, 0, 255), width=8)
        ink = (20, 30, 70, 255)
        for it in self.items:
            for s in it["strokes"]:
                pts = [(p[0] * W, p[1] * H) for p, tt in zip(s["uv"], s["t"]) if tt <= t]
                if len(pts) >= 2:
                    d.line(pts, fill=ink, width=10, joint="curve")
                    for x, y in (pts[0], pts[-1]):
                        d.ellipse([x - 4.5, y - 4.5, x + 4.5, y + 4.5], fill=ink)
                elif len(pts) == 1:
                    x, y = pts[0]
                    d.ellipse([x - 5, y - 5, x + 5, y + 5], fill=ink)
        a = torch.tensor(np.asarray(im), dtype=torch.float32, device=DEV).permute(2, 0, 1) / 255
        a[:3] *= a[3:4]  # premultiplied
        return a


# ----------------------------------------------------------------------------------------------- body
class Body:
    def __init__(self, path, cut_frac=0.4):
        z = np.load(path)
        t = lambda k: torch.tensor(np.asarray(z[k], np.float32), device=DEV)  # noqa: E731
        self.mean, self.scale, self.rgb, self.op = t("mean_neutral"), t("scale"), t("rgb"), t("opacity")
        self.W, self.Tn2z, self.J = t("skin_weights"), t("T_neutral_to_zero"), t("joints_zero_pose")
        self.parents = [int(v) for v in z["parents"]]
        self.parents[0] = -1
        M = torch.einsum("nj,jab->nab", self.W, self.Tn2z)
        self.x0 = (M[:, :3, :3] @ self.mean[..., None])[..., 0] + M[:, :3, 3]
        J = self.J
        self.n = (J[15] - J[12]) / (J[15] - J[12]).norm()
        self.p_cut = J[12] + cut_frac * (J[15] - J[12])
        rel = self.x0 - self.p_cut
        self.d = rel @ self.n
        self.radial = (rel - self.d[:, None] * self.n[None]).norm(dim=1)
        self.head_w = self.W[:, HEADJ].sum(1)

    def set_keep(self, keep):
        self.keep = keep
        k = keep
        self.Wk, self.mk = self.W[k], self.mean[k]
        self.sh = ((self.rgb[k] - 0.5) / C0)[:, None, :]
        self.sk = self.scale[k]
        self.ok = self.op[k]
        self.rot = torch.zeros(int(k.sum()), 4, device=DEV)
        self.rot[:, 0] = 1

    def fk(self, rv):
        """rv (T,55,3) axis-angle (root, body, jaw, eyes, hands) -> A2 (T,55,4,4) rest(zero pose) -> posed."""
        return rigid_transform(rodrigues(rv), self.J, self.parents)

    def posed(self, A2, trans):
        A = A2 @ self.Tn2z  # (55,4,4)
        M = (self.Wk @ A.reshape(55, 16)).reshape(-1, 4, 4)
        return (M[:, :3, :3] @ self.mk[..., None])[..., 0] + M[:, :3, 3] + trans

    def joints(self, A2, trans):
        return (A2[..., :3, :3] @ self.J[None, :, :, None])[..., 0] + A2[..., :3, 3] + trans[:, None]


# ----------------------------------------------------------------------------------------------- head
def icp_rigid(S, D, s, R, t, iters=25, keep=0.8):
    """Trimmed point-to-point ICP, rotation + translation at a fixed scale: D ~ s R S + t (torch float64)."""
    for _ in range(iters):
        Y = s * S @ torch.tensor(R, dtype=torch.float64, device=DEV).T + torch.tensor(t, dtype=torch.float64, device=DEV)
        dist, idx = torch.cdist(Y, D).min(1)
        k = dist <= torch.quantile(dist, keep)
        _, R, t_ = umeyama(S[k].cpu().numpy(), D[idx[k]].cpu().numpy(), rotation=True)
        # umeyama re-estimates the scale; keep ours and solve t for it
        t = (D[idx[k]].cpu().numpy() - s * S[k].cpu().numpy() @ R.T).mean(0)
    Y = s * S @ torch.tensor(R, dtype=torch.float64, device=DEV).T + torch.tensor(t, dtype=torch.float64, device=DEV)
    C = torch.cdist(Y, D)
    a, b = C.min(1).values, C.min(0).values
    sym = float(a[a <= torch.quantile(a, keep)].mean() + b[b <= torch.quantile(b, keep)].mean())
    return R, t, sym


def fit_head(src, dst, s0, t0, scales, R_inits):
    """Scale search with a symmetric trimmed chamfer (point-to-point ICP alone shrinks the head); each scale starts
    from every rotation in R_inits (identity, the joints' rotation) and keeps the better fit."""
    S = torch.tensor(src, dtype=torch.float64, device=DEV)
    D = torch.tensor(dst, dtype=torch.float64, device=DEV)
    best = None
    curve = []
    c = src.mean(0)
    for sc in scales:
        cur = None
        for R0 in R_inits:
            t_init = s0 * c + t0 - sc * R0 @ c  # keep the head centre where the joint fit put it
            R, t, sym = icp_rigid(S, D, sc, R0, t_init)
            if cur is None or sym < cur[2]:
                cur = (R, t, sym)
        curve.append((round(float(sc), 3), round(cur[2] * 1000, 2)))
        if best is None or cur[2] < best[3]:
            best = (float(sc), cur[0], cur[1], cur[2])
    return best, curve


class Head:
    def __init__(self, hc, body: Body, seam: dict):
        self.fm = RT.flame_model()
        self.gm = RT.load_model(hc["model"], self.fm)
        if hc.get("ref_npz"):
            z = np.load(hc["ref_npz"])
            base = {"shape": z["shape"], "static_offset": z["static_offset"] if "static_offset" in z.files else None}
        else:
            js = json.loads((Path(hc["data"]) / "transforms.json").read_text())
            ref = [f for f in js["frames"] if f["timestep_index"] == int(hc["ref"])][0]
            base = RT.load_params(hc["data"], [ref])
        self.shape, self.so = base["shape"], base["static_offset"]
        fm = self.fm
        V0 = self.verts(np.zeros((1, 100)), np.zeros((1, 3)), np.zeros((1, 6)))[0]
        Jf = (fm.J_regressor @ V0).double().cpu().numpy()  # (5,3): root, neck, jaw, eye, eye
        Jb = body.J.double().cpu().numpy()
        el, er = (3, 4) if Jf[3, 0] > Jf[4, 0] else (4, 3)  # SMPL-X left eye (23) is at +x
        self.eye_order = (el, er)
        src, dst = Jf[[0, 1, 2, el, er]], Jb[[12, 15, 22, 23, 24]]
        # 1) scale from the head extents (x, y), translation from the joints; 2) trimmed ICP of the FLAME face/front
        #    surface onto the body's head-region Gaussians (same topology family: SMPL-X's head is FLAME)
        w0 = fm.lbs_weights[:, 0].double().cpu().numpy()
        V0n = V0.double().cpu().numpy()[:5023]
        hv = V0n[w0[:5023] < 0.5]
        hmask = body.head_w > 0.5
        bh = body.x0[hmask].double().cpu().numpy()
        ext = lambda a: np.percentile(a, 98, 0) - np.percentile(a, 2, 0)  # noqa: E731
        s_ext = ext(bh) / ext(hv)
        s0 = float(np.mean(s_ext[:2]))
        t0 = (dst - s0 * src).mean(0)
        s_j, R_j, t_j = umeyama(src, dst, rotation=True)
        ang_j = math.degrees(math.acos(np.clip((np.trace(R_j) - 1) / 2, -1, 1)))
        fsrc = hv[hv[:, 2] > Jf[1, 2]]  # front of the head (face, front scalp)
        fdst = bh[bh[:, 2] > Jb[15, 2] - 0.01]
        rng = np.random.default_rng(0)
        fdst = fdst[rng.choice(len(fdst), min(len(fdst), 20000), replace=False)]
        (s, R, t, rms), curve = fit_head(fsrc, fdst, s0, t0, np.arange(0.86, 1.241, 0.02),
                                         [np.eye(3)] + ([R_j] if ang_j < 25 else []))
        ang = math.degrees(math.acos(np.clip((np.trace(R) - 1) / 2, -1, 1)))
        how = "icp+scale search"
        if not (0.8 < s < 1.25 and ang < 20 and rms < 0.03):
            s, R, t, how = s0, np.eye(3), t0, "extent+joints"
        if hc.get("scale_override"):
            s = float(hc["scale_override"])
        res = np.linalg.norm(s * src @ R.T + t - dst, axis=1)
        self.s, self.R, self.t = float(s), R, t
        log(head_align={"method": how, "scale": round(self.s, 4), "rot_deg": round(ang, 1), "chamfer_mm": round(rms * 1000, 1), "scale_curve": curve,
                        "joint_residual_mm(neck,head,jaw,eyeL,eyeR)": np.round(res * 1000, 1),
                        "scale_from_extent_xyz": np.round(s_ext, 3), "joints_umeyama_scale_rot": [round(s_j, 3), round(ang_j, 1)],
                        "eye_order": self.eye_order})
        self.Rt = torch.tensor(R, dtype=torch.float32, device=DEV)
        self.tt = torch.tensor(t, dtype=torch.float32, device=DEV)
        self.w12 = fm.lbs_weights[:, 0].float()[None, :, None]
        # ---- seam (all in the zero pose, neutral head)
        X0 = self.to_zero(V0[None])
        g0 = self.gm.gaussian_deform_batch(X0, torch.zeros(1, 100, device=DEV))
        hx = g0.xyz[0]
        rel = hx - body.p_cut
        d = rel @ body.n
        band, body_up = seam.get("band", 0.03), seam.get("body_up", 0.02)
        zs = float(body.J[15, 2]) + seam.get("split_z", -0.005)  # face from the head in front, body behind
        bband = seam.get("back_band", 0.03)
        back = seam.get("back_from_body", True)
        radial = (rel - d[:, None] * body.n[None]).norm(dim=1)
        neck = radial < seam.get("neck_radius", 0.075)  # the chin and jaw stay fully on the head
        fade = torch.where(neck, smoothstep((d - seam.get("head_start", 0.0)) / band), smoothstep((d + 0.02) / 0.02))
        if back:
            fade = fade * smoothstep((hx[:, 2] - (zs - bband)) / bband)
        # floaters: background-coloured Gaussians off the FLAME surface (matte leftovers at hair/ear edges),
        # anything far from the surface, and very long light streaks; the teeth are never touched
        fl = seam.get("floaters", {})
        if fl.get("on", True):
            Vz = X0[0]
            dist = torch.cat([torch.cdist(hx[i:i + 20000], Vz).min(1).values for i in range(0, len(hx), 20000)])
            rgb0 = (0.5 + C0 * g0.sh[0, :, 0, :]).clamp(0, 1)
            lum, sat = rgb0.mean(1), rgb0.max(1).values - rgb0.min(1).values
            smax = g0.scaling[0].max(1).values * self.s
            teeth = self.gm.template_faces[self.gm.binding_face_id].min(1).values >= 5023
            bgcol = (lum > fl.get("lum", 0.62)) & (sat < fl.get("sat", 0.10))
            bad = ((bgcol & (dist > fl.get("bg_dist", 0.006))) | (dist > fl.get("far", 0.06)) |
                   ((smax > fl.get("long", 0.025)) & (lum > 0.5))) & ~teeth
            fade = torch.where(bad, torch.zeros_like(fade), fade)
            log(floaters={"removed": int(bad.sum()), "bg_coloured_off_surface": int((bgcol & (dist > fl.get("bg_dist", 0.006)) & ~teeth).sum()),
                          "far": int(((dist > fl.get("far", 0.06)) & ~teeth).sum()),
                          "long_light": int(((smax > fl.get("long", 0.025)) & (lum > 0.5) & ~teeth).sum())})
        self.fade = fade[:, None]
        z0 = body.x0[:, 2]
        front = (z0 >= zs) if back else torch.ones_like(hmask)
        drop = (hmask & front) | ((body.d > body_up) & (body.radial < 0.11) & front) | \
            ((body.d > 0) & (body.radial >= seam.get("neck_radius", 0.075)) & (body.radial < 0.11) & front)
        body.set_keep(~drop)
        # colour: cheeks/nose/forehead box of the head vs the same box on the body's own face (front, zero pose)
        ey = float((body.J[23, 1] + body.J[24, 1]) / 2)
        cx = float((body.J[23, 0] + body.J[24, 0]) / 2)

        def box(p):
            y = p[:, 1] - ey
            return ((p[:, 0] - cx).abs() < 0.045) & (((y > -0.055) & (y < -0.015)) | ((y > 0.02) & (y < 0.045))) & \
                (p[:, 2] > float(body.J[15, 2]) + 0.05)
        hb = box(hx) & (g0.opacity[0, :, 0] > 0.5)
        bb = box(body.x0) & hmask
        hrgb = (0.5 + C0 * g0.sh[0, :, 0, :]).clamp(0, 1)
        mh, mb = hrgb[hb].median(0).values, body.rgb[bb].median(0).values
        ok = hb.sum() > 50 and bb.sum() > 50
        gain = (mb / mh.clamp_min(1e-3)).clamp(0.8, 1.25) if ok else torch.ones(3, device=DEV)
        self.gain = 1 + seam.get("color_strength", 0.8) * (gain - 1)
        log(seam={"head_gaussians": int(len(d)), "head_faded_out": int((fade < 1e-3).sum()),
                  "body_kept": int(body.keep.sum()), "body_dropped_front_head": int((hmask & front).sum()),
                  "back_of_head_from_body": back, "color_samples_head_body": [int(hb.sum()), int(bb.sum())],
                  "head_face_rgb": mh, "body_face_rgb": mb, "gain": self.gain})
        self.gate = None
        if hc.get("gate"):
            import nvdiffrast.torch as dr
            from train_v2 import _faces_sets

            fp = np.load(hc["flame_plain"])
            self.glctx = dr.RasterizeCudaContext()
            self.gate, _ = _faces_sets(self.gm.template_faces.cuda(), fp["lips_vidx"])

    def verts(self, expr, jaw, eyes):
        # RGBAvatar's FLAME adds static_offset IN PLACE into v_template when the batch is 1 (expand(1) is already
        # contiguous), so the head drifts a little more with every call: always call it with a batch >= 2.
        T = len(expr)
        pad = lambda a: np.concatenate([a, a[:1]]) if T == 1 else a  # noqa: E731
        z3 = np.zeros((max(T, 2), 3), np.float32)
        p = {"translation": z3, "rotation": z3, "neck_pose": z3, "jaw_pose": pad(jaw), "eyes_pose": pad(eyes),
             "expr": pad(expr), "shape": self.shape, "static_offset": self.so}
        return RT.flame_verts(self.fm, p)[:T]

    def to_zero(self, V):
        return self.s * V @ self.Rt.T + self.tt

    def gaussians(self, V, expr, A2, trans, cam=None):
        """V (1,Vf,3) canonical FLAME verts -> GaussianAttributes posed by the body's neck/head joints."""
        Xz = self.to_zero(V)
        R12, t12, R15, t15 = A2[12, :3, :3], A2[12, :3, 3], A2[15, :3, :3], A2[15, :3, 3]
        X = self.w12 * (Xz @ R12.T + t12) + (1 - self.w12) * (Xz @ R15.T + t15) + trans
        g = self.gm.gaussian_deform_batch(X, torch.as_tensor(expr, dtype=torch.float32, device=DEV))
        op = g.opacity * self.fade[None]
        if self.gate is not None and cam is not None:
            from train_v2 import raster_ids, visible_faces

            ids = raster_ids(self.glctx, X, self.gm.template_faces, cam.proj.cuda()[None], cam.H, cam.W)
            vis = visible_faces(ids, self.gm.template_faces.shape[0])[:, self.gm.binding_face_id]
            on = self.gate[self.gm.binding_face_id]
            op = op * torch.where(on[None], vis.float(), torch.ones_like(vis, dtype=torch.float32))[..., None]
        rgb = (0.5 + C0 * g.sh) * self.gain
        sh = (rgb - 0.5) / C0
        return X, g.xyz, op, g.scaling * self.s, g.rotation, sh


# ----------------------------------------------------------------------------------------------- pen
def pen_gaussians(tip, axis, n=42):
    s = torch.linspace(0.003, 0.13, n, device=DEV)
    xyz = torch.as_tensor(tip, dtype=torch.float32, device=DEV)[None] - s[:, None] * torch.as_tensor(axis, dtype=torch.float32, device=DEV)[None]
    col = torch.tensor([0.12, 0.20, 0.45], device=DEV).repeat(n, 1)
    col[s < 0.012] = torch.tensor([0.06, 0.07, 0.15], device=DEV)
    col[s > 0.105] = torch.tensor([0.90, 0.90, 0.92], device=DEV)
    sc = torch.full((n, 3), 0.0052, device=DEV)
    sc[s < 0.012] = 0.0035
    rot = torch.zeros(n, 4, device=DEV)
    rot[:, 0] = 1
    return xyz, torch.ones(n, 1, device=DEV), sc, rot, ((col - 0.5) / C0)[:, None, :]


# ----------------------------------------------------------------------------------------------- moments
def picks(side):
    if "items" in side:  # motion v2: board items appear by themselves, actions drive the body
        N = side["n_frames"]
        it = {i["id"]: i for i in side["items"]}
        ac = side.get("actions", [])
        pts = [a for a in ac if a["type"] == "point"]
        out = [("greeting (talking)", 1.6)]
        if "eq1" in it:
            out.append(("title + equation appear", it["eq1"]["t_end"] - 0.3))
        if "g1" in it:
            out.append(("graph draws itself", (it["g1"]["t_start"] + it["g1"]["t_end"]) / 2))
        if "h1" in it:
            out.append(("x^2 highlighted, pointing", it["h1"]["t_end"] + 0.6))
        lk = [a for a in ac if a["type"] == "look" and a["t"] > 10]
        if lk:
            out.append(("looking at the student", lk[0]["t"] + 0.8))
        th = [a for a in ac if a["type"] == "think"]
        if th:
            out.append(("thinking", th[0]["t"] + th[0]["dur"] * 0.5))
        if pts:
            out.append(("pointing at the hand-over zone", pts[-1]["t"] + 0.5))
        ls = [a for a in ac if a["type"] == "listen"]
        if ls:
            out.append(("listening", min(N / FPS - 0.4, ls[0]["t"] + 2.0)))
        return [(n, min(N - 1, max(0, int(round(t * FPS))))) for n, t in out[:8]]
    ev = side["events"]
    by = {}
    for e in ev:
        by.setdefault(e["type"], []).append(e)
    w = by.get("write", [])
    N = side["n_frames"]
    out = [("greeting (talking)", 1.6)]
    if w:
        out.append(("writing the title", (w[0]["t_start"] + w[0]["t_end"]) / 2))
    if len(w) > 1:
        out.append(("writing x^2+3x=10", w[1]["t_end"] - 1.0))
    if "point" in by:
        out.append(("pointing at x^2", by["point"][0]["t_start"] + 1.6))
        out.append(("looking at the student", by["point"][0]["t_end"] + 0.4))
    if "think" in by:
        out.append(("thinking", by["think"][0]["t_start"] + by["think"][0]["dur"] * 0.55))
    if "handover" in by:
        out.append(("hand-over zone", by["handover"][0]["t_start"] + 0.9))
    if "listen" in by:
        out.append(("listening", min(N / FPS - 0.4, by["listen"][0]["t_start"] + 2.5)))
    return [(n, min(N - 1, max(0, int(round(t * FPS))))) for n, t in out[:8]]


def sheet(tiles, title, path):
    from PIL import Image, ImageDraw, ImageFont

    tw, th = 960, 540
    cols = 4
    rows = (len(tiles) + cols - 1) // cols
    im = Image.new("RGB", (tw * cols, th * rows + 70), (24, 24, 28))
    d = ImageDraw.Draw(im)
    f = ImageFont.load_default(size=34)
    fs = ImageFont.load_default(size=26)
    d.text((18, 16), title, fill=(240, 240, 240), font=f)
    for k, (lab, img) in enumerate(tiles):
        x, y = (k % cols) * tw, 70 + (k // cols) * th
        im.paste(Image.fromarray(img).resize((tw, th), Image.LANCZOS), (x, y))
        d.rectangle([x, y, x + tw, y + 38], fill=(0, 0, 0))
        d.text((x + 10, y + 5), lab, fill=(255, 225, 120), font=fs)
    im.save(path)


# ----------------------------------------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cfg", required=True)
    a = ap.parse_args()
    cfg = json.loads(Path(a.cfg).read_text())
    t0 = time.time()
    out = Path(cfg["out"])
    out.mkdir(parents=True, exist_ok=True)
    z = dict(np.load(cfg["motion"], allow_pickle=True))
    side = json.loads(Path(cfg["side"]).read_text())
    N = int(side["n_frames"])
    fl = np.load(cfg["flame"])
    expr_all, jaw_all = fl["expr"].astype(np.float32), fl["jaw_pose"].astype(np.float32)
    if len(expr_all) < N:
        pad = N - len(expr_all)
        expr_all = np.concatenate([expr_all, np.repeat(expr_all[-1:], pad, 0)])
        jaw_all = np.concatenate([jaw_all, np.repeat(jaw_all[-1:], pad, 0)])
    k_sh = int(cfg.get("mouth_shift", 0))  # + = mouth later (the scorer's offset convention), 30 fps frames
    if k_sh > 0:
        expr_all = np.concatenate([np.repeat(expr_all[:1], k_sh, 0), expr_all[:-k_sh]])
        jaw_all = np.concatenate([np.repeat(jaw_all[:1], k_sh, 0), jaw_all[:-k_sh]])
    log(frames=N, flame_frames=int(len(fl["expr"])), jaw_max=float(jaw_all[:, 0].max()), mouth_shift=k_sh)

    body = Body(cfg["body"], cut_frac=cfg.get("cut_frac", 0.4))
    head = Head(cfg["head"], body, cfg.get("seam", {}))
    body.sk = body.sk * float(cfg.get("body_scale", 1.0))  # >1 closes the gaps between the isotropic Gaussians
    # SMPL-X pose per frame; the body's own jaw/eyes stay at zero (its face is hidden)
    rv = np.zeros((N, 55, 3), np.float32)
    rv[:, 0] = z["global_orient"]
    rv[:, 1:22] = z["body_pose"].reshape(N, 21, 3)
    rv[:, 25:40] = z["left_hand_pose"].reshape(N, 15, 3)
    rv[:, 40:55] = z["right_hand_pose"].reshape(N, 15, 3)
    trans = torch.tensor(z["transl"], dtype=torch.float32, device=DEV)
    with torch.no_grad():
        A2 = body.fk(torch.tensor(rv, device=DEV))
        PJ = body.joints(A2, trans)  # (N,55,3) world joints
    pj = PJ.cpu().numpy()
    el, er = head.eye_order
    eyes = np.zeros((N, 6), np.float32)
    eyes[:, (el - 3) * 3:(el - 3) * 3 + 3] = z["leye_pose"]
    eyes[:, (er - 3) * 3:(er - 3) * 3 + 3] = z["reye_pose"]

    # checks: our FK vs the motion engine's joints; pen vs ink; planted-foot sliding
    fk_err = np.linalg.norm(pj - z["joints"], axis=2)
    pdn = z["pen_down"].astype(bool) if "pen_down" in z else np.zeros(N, bool)
    hand_err = None
    ink_pts = [(np.asarray(s["uv"]), np.asarray(s["t"])) for it in side["ink"] for s in it["strokes"]]
    if pdn.any():
        bd = side["meta"]["board"]
        c, bw, bh = np.asarray(bd["center"]), bd["width"], bd["height"]
        errs = []
        for i in np.where(pdn)[0]:
            ti = i / FPS
            best = 1e9
            for uv, tt in ink_pts:
                m = np.abs(tt - ti) <= 0.5 / FPS + 1e-6
                if m.any():
                    w = np.stack([c[0] - bw / 2 + uv[m, 0] * bw, c[1] + bh / 2 - uv[m, 1] * bh, np.full(m.sum(), c[2])], 1)
                    best = min(best, np.linalg.norm(w - z["pen_tip"][i], axis=1).min())
            if best < 1e8:
                errs.append(best)
        hand_err = {"pen_down_frames": int(pdn.sum()), "matched": len(errs),
                    "pen_tip_to_ink_mm_mean_p95_max": [round(float(np.mean(errs)) * 1000, 1),
                                                       round(float(np.percentile(errs, 95)) * 1000, 1),
                                                       round(float(np.max(errs)) * 1000, 1)] if errs else None}
    slide = {}
    for nm, j in (("l_foot", 10), ("r_foot", 11)):
        y = pj[:, j, 1]
        planted = y < y.min() + 0.015
        v = np.linalg.norm(np.diff(pj[:, j, [0, 2]], axis=0), axis=1) * FPS
        pv = v[planted[1:] & planted[:-1]]
        slide[nm] = {"planted_s": round(float(planted.sum()) / FPS, 1),
                     "slide_cm_s_p50_p95_max": [round(float(np.percentile(pv, q)) * 100, 1) for q in (50, 95, 100)] if len(pv) else None,
                     "slide_total_cm": round(float(pv.sum() / FPS) * 100, 1) if len(pv) else 0}
    log(checks={"fk_vs_motion_joints_mm_max": round(float(fk_err.max()) * 1000, 2), "pen": hand_err, "feet": slide})

    # cameras
    W, H = cfg.get("size", [1920, 1080])
    cm = cfg["camera"]
    cam = Cam(cm["eye"], cm["target"], cm["yfov"], W, H)
    room = Room(cam, side["meta"]["board"])
    # the board the content is shown on: the full plate whiteboard (v4) or the motion engine's board
    disp = (cfg.get("board") or {}).get("display") or side["meta"]["board"]
    plate = Plate(cam, disp, cfg["plate"]) if cfg.get("plate") else None
    shadow = ShadowMap(cfg.get("shadow_map", {})) if plate is not None else None
    post = Post(cfg.get("post", {}), W, H, plate) if plate is not None else None
    mb = cfg.get("motion_blur", {"on": plate is not None, "speed": 1.0, "sub": [0.5, 0.75]})
    prev_main, prev_i = None, -9
    if plate is not None:
        log(plate={"white": plate.white, "teacher_gain": post.teacher_gain})
    FS = cfg.get("face_size", 512)
    # face cameras follow the head joint (smoothed): the inset looks from where the head points (horizontal, 90 %)
    # and the class (10 %); the scoring close-up looks straight at the face (head direction incl. pitch)
    R15 = A2[:, 15, :3, :3].cpu().numpy()
    k = np.exp(-0.5 * (np.arange(-12, 13) / 5.0) ** 2)
    k /= k.sum()
    smooth = lambda a: np.stack([np.convolve(np.pad(a[:, c], 12, mode="edge"), k, mode="valid") for c in range(3)], 1)  # noqa: E731
    hp_s = smooth(pj[:, 15])

    def face_track(follow, pitch):
        f = R15 @ np.array([0, 0, 1.0])
        if not pitch:
            f[:, 1] = 0
        f /= np.linalg.norm(f, axis=1, keepdims=True) + 1e-9
        f = smooth(follow * f + (1 - follow) * np.array([0, 0, 1.0]))
        f /= np.linalg.norm(f, axis=1, keepdims=True)
        return f, hp_s + np.array([0, 0.07, 0]) + f * 0.05

    sf = cfg.get("score_face", {"follow": 1.0, "pitch": True})
    fwd_i, tgt_i = face_track(cfg.get("face_follow", 0.9), cfg.get("face_pitch", False))
    fwd_s, tgt_s = face_track(sf["follow"], sf["pitch"])
    if cfg.get("board"):  # v4: the board draws itself (no handwriting)
        sys.path.insert(0, "/opt/asm")
        from board import BoardTimeline, load_spec

        spec = load_spec(cfg["board"].get("spec"), side)
        ink = BoardTimeline(spec, cfg["board"].get("base_dir", "/opt/asm_inputs"), aspect=disp["width"] / disp["height"])
        log(board={"elements": [(e["type"], e.get("id"), e.get("t0")) for e in ink.els]})
    else:
        ink = Ink(side)
    show_pen = cfg.get("pen", True)

    full = cfg.get("frames") in (None, "all")
    pk = picks(side)
    frames = list(range(N)) if full else ([i for _, i in pk] if cfg["frames"] == "picks" else [int(f) for f in cfg["frames"]])
    keep = {i for _, i in pk} | set(cfg.get("extra_keep", []))
    keep_imgs, face_imgs = {}, {}
    vid = fvid = None
    face_only = bool(cfg.get("face_only"))
    fyfov = cfg.get("face_yfov", 19.0)
    if full:
        enc = ["-c:v", "libx264", "-preset", "medium", "-crf", str(cfg.get("crf", 18)), "-pix_fmt", "yuv420p",
               "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-shortest", "-movflags", "+faststart"]
        raw = lambda w, h: ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24",  # noqa: E731
                            "-s", f"{w}x{h}", "-r", str(FPS), "-i", "-", "-i", cfg["wav"]]
        if not face_only:
            vid = subprocess.Popen(raw(W, H) + enc + [str(out / cfg["video_name"])], stdin=subprocess.PIPE)
        fvid = subprocess.Popen(raw(FS, FS) + enc + [str(out / cfg["face_name"])], stdin=subprocess.PIPE)
    inset = cfg.get("inset", 360)
    tr = time.time()
    with torch.no_grad():
        for n_i, i in enumerate(frames):
            t = i / FPS
            V = head.verts(expr_all[i:i + 1], jaw_all[i:i + 1], eyes[i:i + 1])
            bx = body.posed(A2[i], trans[i])
            scam = Cam(tgt_s[i] + fwd_s[i] * 0.85, tgt_s[i], fyfov, FS, FS)
            icam = Cam(tgt_i[i] + fwd_i[i] * 0.85, tgt_i[i], fyfov, FS, FS) if (inset and not face_only) else None
            cams = [None if (face_only or plate is not None) else cam, icam, scam]
            parts = []
            for cm_ in cams:
                if cm_ is None:
                    parts.append(None)
                    continue
                X, hx, hop, hsc, hrot, hsh = head.gaussians(V, expr_all[i:i + 1], A2[i], trans[i], cam=cm_)
                xyz = [bx, hx[0]]
                op = [body.ok, hop[0]]
                sc = [body.sk, hsc[0]]
                rot = [body.rot, hrot[0]]
                sh = [body.sh, hsh[0]]
                if show_pen and z["pen_visible"][i]:
                    for L, v in zip((xyz, op, sc, rot, sh), pen_gaussians(z["pen_tip"][i], z["pen_axis"][i])):
                        L.append(v)
                from diff_renderer import GaussianAttributes

                g = GaussianAttributes(torch.cat(xyz)[None], torch.cat(op)[None], torch.cat(sc)[None],
                                       torch.cat(rot)[None], torch.cat(sh)[None])
                parts.append(render_gs(cm_, g))
            tex = ink.at(t)
            feet = PJ[i, [7, 8, 10, 11]] if cfg.get("shadow", True) else None
            if plate is not None and not face_only:
                from diff_renderer import GaussianAttributes

                X, hx, hop, hsc, hrot, hsh = head.gaussians(V, expr_all[i:i + 1], A2[i], trans[i], cam=cam)
                bh_xyz = torch.cat([bx, hx[0]])
                rest = [torch.cat(v) for v in ([body.ok, hop[0]], [body.sk, hsc[0]], [body.rot, hrot[0]], [body.sh, hsh[0]])]
                pen = pen_gaussians(z["pen_tip"][i], z["pen_axis"][i]) if (show_pen and z["pen_visible"][i]) else None
                gcat = lambda xyz: GaussianAttributes(*[  # noqa: E731
                    (torch.cat([a_, b_]) if pen is not None else a_)[None]
                    for a_, b_ in zip([xyz] + rest, (pen if pen is not None else [None] * 5))])
                g = gcat(bh_xyz)
                col, al = render_gs(cam, g)
                # motion blur: fast hands -> average sub-frame renders between the previous and this frame
                spd = float(np.linalg.norm(pj[i, [20, 21]] - pj[max(i - 1, 0), [20, 21]], axis=1).max() * FPS)
                if mb.get("on") and prev_main is not None and prev_i == i - 1 and len(prev_main) == len(bh_xyz) and spd > mb.get("speed", 1.0):
                    cs, as_ = [col], [al]
                    for a_ in mb.get("sub", [0.5, 0.75]):
                        c_, al_ = render_gs(cam, gcat(prev_main + (bh_xyz - prev_main) * a_))
                        cs.append(c_)
                        as_.append(al_)
                    col, al = torch.stack(cs).mean(0), torch.stack(as_).mean(0)
                prev_main, prev_i = bh_xyz, i
                shade = shadow.shade(g, pj[i, 0] * np.array([1, 0, 1]) + np.array([0, 0.9, 0]), plate.P)
                fx = plate.floor_xz
                ao = torch.zeros_like(shade)
                for p_ in PJ[i, [7, 8, 10, 11]].cpu().numpy():
                    k_ = float(np.clip(1 - p_[1] / 0.12, 0, 1))
                    ao = ao + 0.28 * k_ * torch.exp(-(((fx[..., 0] - p_[0]) / 0.09) ** 2 + ((fx[..., 1] - p_[2]) / 0.075) ** 2))
                shade = shade * (1 - ao.clamp(0, 0.5) * plate.floor)
                img = plate.compose(tex, col * post.teacher_gain[:, None, None], al, shade)
                img = post(img, t)
            else:
                img = room.bg if face_only else \
                    room.compose(tex, parts[0][0], parts[0][1], feet=feet.cpu().numpy() if feet is not None else None)
            to8 = lambda a: (a.clamp(0, 1) * 255 + 0.5).byte().permute(1, 2, 0).cpu().numpy()  # noqa: E731
            img8 = to8(img)
            f8 = to8(Room(scam, disp, ss=1).compose(tex, parts[2][0], parts[2][1]))
            if icam is not None:
                i8 = to8(Room(icam, disp, ss=1).compose(tex, parts[1][0], parts[1][1]))
                ins = np.asarray(Image.fromarray(i8).resize((inset, inset), Image.LANCZOS))
                y0, x0 = H - inset - 18, 18
                img8 = img8.copy()
                img8[y0 - 3:y0 + inset + 3, x0 - 3:x0 + inset + 3] = 40
                img8[y0:y0 + inset, x0:x0 + inset] = ins
            if vid is not None:
                vid.stdin.write(img8.tobytes())
            if fvid is not None:
                fvid.stdin.write(f8.tobytes())
            if cfg.get("debug"):  # the same head with an identity body pose (zero pose), head-on camera
                I4 = torch.eye(4, device=DEV)[None].repeat(55, 1, 1)
                X, hx, hop, hsc, hrot, hsh = head.gaussians(V, expr_all[i:i + 1], I4, torch.zeros(3, device=DEV))
                from diff_renderer import GaussianAttributes

                tg = body.J[15].cpu().numpy() + np.array([0, 0.07, 0.05])
                dcam = Cam(tg + np.array([0, 0, 0.85]), tg, 19.0, FS, FS)
                c_, a_ = render_gs(dcam, GaussianAttributes(hx, hop, hsc, hrot, hsh))
                dimg = (c_ + 0.9 * (1 - a_)).clamp(0, 1)
                Image.fromarray((dimg * 255 + 0.5).byte().permute(1, 2, 0).cpu().numpy()).save(
                    out / f"{cfg['teacher']}_debugzero_{n_i:02d}_{i:04d}.png")
                log(debug={"frame": i, "eyes": eyes[i], "expr_absmax": float(np.abs(expr_all[i]).max()),
                           "jaw": jaw_all[i], "R15_angle_deg": float(np.degrees(np.arccos(np.clip(
                               (np.trace(A2[i, 15, :3, :3].cpu().numpy()) - 1) / 2, -1, 1))))})
            if not full or i in keep:
                keep_imgs[i] = img8
                face_imgs[i] = f8
            if n_i % 100 == 0:
                log(frame=i, s=round(time.time() - tr, 1))
    render_s = time.time() - tr
    if fvid is not None:
        for p in [x for x in (vid, fvid) if x is not None]:
            p.stdin.close()
            if p.wait() != 0:
                raise RuntimeError("ffmpeg failed")

    tag = cfg.get("tag", "v1")
    for i, im in keep_imgs.items():
        if not full:
            Image.fromarray(im).save(out / f"{cfg['teacher']}_frame_{i:04d}.png")
            Image.fromarray(face_imgs[i]).save(out / f"{cfg['teacher']}_face_{i:04d}.png")
    tiles = [(f"{lab}  ({i / FPS:.1f} s)", keep_imgs[i]) for lab, i in pk if i in keep_imgs]
    if tiles and not face_only:
        sheet(tiles, f"ENARA teacher {cfg['teacher']} at the board ({tag}): ExAvatar body + RGBAvatar head, "
                     f"motion engine, fusha audio", out / f"teacher_{cfg['teacher']}_board_{tag}_sheet.png")
    log(done={"frames": len(frames), "render_s": round(render_s, 1), "fps": round(len(frames) / max(render_s, 1e-6), 2),
              "total_s": round(time.time() - t0, 1), "picks": pk})


if __name__ == "__main__":
    main()
