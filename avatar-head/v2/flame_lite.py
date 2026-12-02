"""Minimal FLAME (2023, same file as VHAP/RGBAvatar use) in plain PyTorch, from a plain npz made by the `assets` stage
(no chumpy needed). Standard linear blend skinning with 5 joints (global, neck, jaw, eye L, eye R).

    fl = FlameLite("/work/assets/flame_plain.npz")
    v = fl(shape=[B,300|k], expr=[B,100], rot=[B,3], jaw=[B,3], neck=None, vidx=None)  # -> [B, V|len(vidx), 3]

`vidx` evaluates only those vertices (joints still come from the full shaped mesh through the regressor), which
makes landmark fitting of thousands of frames cheap on CPU.
"""
import numpy as np
import torch


def rodrigues(r):
    """axis-angle [B,3] -> rotation matrices [B,3,3]"""
    th = r.norm(dim=-1, keepdim=True).clamp_min(1e-8)
    k = r / th
    K = torch.zeros(r.shape[0], 3, 3, dtype=r.dtype, device=r.device)
    K[:, 0, 1], K[:, 0, 2] = -k[:, 2], k[:, 1]
    K[:, 1, 0], K[:, 1, 2] = k[:, 2], -k[:, 0]
    K[:, 2, 0], K[:, 2, 1] = -k[:, 1], k[:, 0]
    s, c = torch.sin(th)[..., None], torch.cos(th)[..., None]
    I = torch.eye(3, dtype=r.dtype, device=r.device)[None]
    return I + s * K + (1 - c) * (K @ K)


class FlameLite:
    def __init__(self, path, device="cpu", dtype=torch.float32):
        d = np.load(path)
        t = lambda a: torch.as_tensor(np.asarray(a), dtype=dtype, device=device)  # noqa: E731
        self.v_template = t(d["v_template"])                  # [V,3]
        self.shapedirs = t(d["shapedirs"])                    # [V,3,400] (300 shape + 100 expression)
        self.posedirs = t(d["posedirs"])                      # [V,3,36]
        self.J_regressor = t(d["J_regressor"])                # [5,V]
        self.weights = t(d["weights"])                        # [V,5]
        self.parents = [int(x) for x in d["parents"]]          # [-1,0,1,1,1]
        self.faces = torch.as_tensor(d["faces"].astype(np.int64), device=device)
        self.J_template = self.J_regressor @ self.v_template   # [5,3]
        self.J_dirs = torch.einsum("jv,vcp->jcp", self.J_regressor, self.shapedirs)  # [5,3,400]
        self.V = self.v_template.shape[0]
        self.device, self.dtype = device, dtype
        self.extra = {k: d[k] for k in d.files if k not in ("v_template", "shapedirs", "posedirs", "J_regressor",
                                                            "weights", "parents", "faces")}

    def __call__(self, shape=None, expr=None, rot=None, jaw=None, neck=None, eyes=None, vidx=None):
        B = next(x for x in (expr, jaw, rot, shape) if x is not None).shape[0]
        z = lambda n: torch.zeros(B, n, dtype=self.dtype, device=self.device)  # noqa: E731
        shape = z(300) if shape is None else shape
        expr = z(100) if expr is None else expr
        betas = torch.cat([torch.nn.functional.pad(shape, (0, 300 - shape.shape[1])), expr], 1)  # [B,400]
        rot = z(3) if rot is None else rot
        jaw = z(3) if jaw is None else jaw
        neck = z(3) if neck is None else neck
        eyes = z(6) if eyes is None else eyes
        sel = slice(None) if vidx is None else torch.as_tensor(vidx, device=self.device)
        vt = self.v_template[sel]
        v_shaped = vt[None] + torch.einsum("bp,vcp->bvc", betas, self.shapedirs[sel])
        J = self.J_template[None] + torch.einsum("bp,jcp->bjc", betas, self.J_dirs)  # [B,5,3]
        pose = torch.stack([rot, neck, jaw, eyes[:, :3], eyes[:, 3:]], 1).reshape(-1, 3)
        Rm = rodrigues(pose).reshape(B, 5, 3, 3)
        I = torch.eye(3, dtype=self.dtype, device=self.device)
        feat = (Rm[:, 1:] - I).reshape(B, 36)
        v_posed = v_shaped + torch.einsum("bp,vcp->bvc", feat, self.posedirs[sel])
        # kinematic chain
        G = [None] * 5
        for k in range(5):
            p = self.parents[k]
            Tk = torch.zeros(B, 4, 4, dtype=self.dtype, device=self.device)
            Tk[:, :3, :3] = Rm[:, k]
            Tk[:, :3, 3] = J[:, k] - (J[:, p] if p >= 0 else 0)
            Tk[:, 3, 3] = 1
            G[k] = Tk if p < 0 else G[p] @ Tk
        G = torch.stack(G, 1)  # [B,5,4,4]
        Jh = torch.cat([J, torch.zeros(B, 5, 1, dtype=self.dtype, device=self.device)], 2)[..., None]
        A = G - torch.nn.functional.pad(G @ Jh, (3, 0))  # remove rest joint location
        T = torch.einsum("vk,bkij->bvij", self.weights[sel], A)  # [B,v,4,4]
        vh = torch.cat([v_posed, torch.ones_like(v_posed[..., :1])], -1)
        return (T @ vh[..., None])[..., :3, 0]
