"""Body models, keypoint maps, SMPL-X refinement, SMPL-X -> SMPL transfer and the novel test poses.

All fits live in the camera frame of the one camera used (camera = world, metres, OpenCV axes: x right,
y down, z forward), which is what GART / InstantAvatar, 3DGS-Avatar (PeopleSnapshot format) and ExAvatar
(virtual camera) expect.
"""
import numpy as np
import torch

HMF = "/lhm/lhm/pretrained_models/human_model_files"

# smplx joint outputs: SMPL-X = 55 joints + 21 vertex joints (nose, reye, leye, rear, lear, LBigToe, LSmallToe,
# LHeel, RBigToe, RSmallToe, RHeel, l/r thumb,index,middle,ring,pinky tips) [+ face landmarks];
# SMPL = 24 joints + the same 21 vertex joints.
X_NOSE, X_REYE, X_LEYE, X_REAR, X_LEAR = 55, 56, 57, 58, 59
X_FEET = [60, 61, 62, 63, 64, 65]
X_LTIPS, X_RTIPS = [66, 67, 68, 69, 70], [71, 72, 73, 74, 75]


def hand21(wrist, thumb, index, middle, ring, pinky, tips):
    # COCO-WholeBody / OpenPose hand order: wrist, thumb1-4, index1-4, middle1-4, ring1-4, pinky1-4
    out = [wrist]
    for chain, tip in zip((thumb, index, middle, ring, pinky), tips):
        out += list(chain) + [tip]
    return out


L_HAND21 = hand21(20, (37, 38, 39), (25, 26, 27), (28, 29, 30), (34, 35, 36), (31, 32, 33), X_LTIPS)
R_HAND21 = hand21(21, (52, 53, 54), (40, 41, 42), (43, 44, 45), (49, 50, 51), (46, 47, 48), X_RTIPS)

# COCO-WholeBody-133 index -> SMPL-X joint index, and a per-point weight
WB_MAP = {0: X_NOSE, 1: X_LEYE, 2: X_REYE, 3: X_LEAR, 4: X_REAR, 5: 16, 6: 17, 7: 18, 8: 19, 9: 20, 10: 21,
          11: 1, 12: 2, 13: 4, 14: 5, 15: 7, 16: 8}
WB_MAP.update({17 + i: X_FEET[i] for i in range(6)})
WB_MAP.update({91 + i: L_HAND21[i] for i in range(21)})
WB_MAP.update({112 + i: R_HAND21[i] for i in range(21)})
WB_W = {k: 1.0 for k in WB_MAP}
for k in (11, 12):  # COCO hips sit higher / wider than SMPL hip joints
    WB_W[k] = 0.4
for k in (0, 1, 2, 3, 4):
    WB_W[k] = 0.5
for k in range(91, 133):
    WB_W[k] = 0.7

# CMU Panoptic coco19 -> SMPL-X
PAN19_MAP = {0: 12, 1: X_NOSE, 2: 0, 3: 16, 4: 18, 5: 20, 6: 1, 7: 4, 8: 7, 9: 17, 10: 19, 11: 21, 12: 2, 13: 5,
             14: 8, 15: X_LEYE, 16: X_LEAR, 17: X_REYE, 18: X_REAR}
PAN19_W = {k: 1.0 for k in PAN19_MAP}
PAN19_W.update({0: 0.3, 2: 0.3, 6: 0.5, 12: 0.5, 1: 0.5, 15: 0.3, 16: 0.3, 17: 0.3, 18: 0.3})


def smplx_layer(device, batch):
    import smplx
    return smplx.create(HMF, "smplx", gender="neutral", use_pca=False, flat_hand_mean=True, num_betas=10,
                        num_expression_coeffs=10, use_face_contour=False, batch_size=batch).to(device)


def smpl_layer(device, batch):
    import smplx
    return smplx.create(HMF, "smpl", gender="neutral", batch_size=batch).to(device)


def gmof(x, sigma):
    x2 = x ** 2
    return sigma ** 2 * x2 / (sigma ** 2 + x2)


def project(p, K):
    z = p[..., 2:3].clamp(min=1e-3)
    uv = p[..., :2] / z
    return torch.stack([uv[..., 0] * K[0, 0] + K[0, 2], uv[..., 1] * K[1, 1] + K[1, 2]], -1)


def smplx_forward(layer, P, sl=slice(None)):
    return layer(betas=P["betas"].expand(P["go"][sl].shape[0], -1), global_orient=P["go"][sl],
                 body_pose=P["body"][sl], left_hand_pose=P["lh"][sl], right_hand_pose=P["rh"][sl],
                 jaw_pose=P["jaw"][sl], expression=P["expr"][sl], transl=P["transl"][sl],
                 leye_pose=torch.zeros_like(P["jaw"][sl]), reye_pose=torch.zeros_like(P["jaw"][sl]))


def refine_smplx(init: dict, K: np.ndarray, kp2d: np.ndarray, kp3d=None, hand3d=None, iters=500, mode="ubc",
                 device="cuda", log=print, seg=None):
    """Temporal SMPL-X refinement of per-frame Multi-HMR estimates.

    init: arrays go (T,3), body (T,63), lh (T,45), rh (T,45), jaw (T,3), expr (T,10), betas (T,10), transl (T,3)
    kp2d: (T,133,3) DWPose whole-body keypoints (pixels, score); kp3d: (T,19,4) Panoptic body (m, conf) in camera
    frame; hand3d: (T,2,21,4) Panoptic left/right hands (m, conf). Returns the refined arrays (same keys).
    """
    T = init["go"].shape[0]
    Kt = torch.tensor(K, dtype=torch.float32, device=device)
    f = lambda a: torch.tensor(np.asarray(a), dtype=torch.float32, device=device)
    P0 = {k: f(v) for k, v in init.items()}
    P = {k: v.clone().requires_grad_(True) for k, v in P0.items() if k not in ("betas",)}
    P["betas"] = P0["betas"].median(0).values[None].clone().requires_grad_(True)
    P["expr"] = P0["expr"].detach()
    layer = smplx_layer(device, T)
    wb_idx = torch.tensor(list(WB_MAP.keys()), device=device)
    wb_j = torch.tensor(list(WB_MAP.values()), device=device)
    wb_w = torch.tensor([WB_W[k] for k in WB_MAP], device=device)
    kp = f(kp2d)
    conf = kp[:, wb_idx, 2]
    conf = torch.where(conf > 0.35, conf, torch.zeros_like(conf))
    tgt2 = kp[:, wb_idx, :2]
    scale = float(max(K[0, 2], K[1, 2]) * 2)
    if kp3d is not None:
        p_idx = torch.tensor(list(PAN19_MAP.keys()), device=device)
        p_j = torch.tensor(list(PAN19_MAP.values()), device=device)
        p_w = torch.tensor([PAN19_W[k] for k in PAN19_MAP], device=device)
        k3 = f(kp3d)
        h3 = f(hand3d) if hand3d is not None else None
        hj = torch.tensor([L_HAND21, R_HAND21], device=device)
    w = dict(ubc=dict(k2=1.0, h2=0.3, prior=3e-3, hprior=3e-2, smooth=30.0, tz=1e-2, k3=0.0),
             pan=dict(k2=0.2, h2=0.05, prior=3e-4, hprior=3e-3, smooth=30.0, tz=0.0, k3=300.0))[mode]
    if seg is not None and T > 2:
        sg = np.asarray(seg)
        same = torch.tensor(((sg[2:] == sg[1:-1]) & (sg[1:-1] == sg[:-2])).astype(np.float32), device=device)
    groups = [(["go", "transl"], iters // 4), (["go", "transl", "body", "lh", "rh", "jaw", "betas"], iters)]
    for names, n in groups:
        opt = torch.optim.Adam([P[k] for k in names], lr=0.01)
        for it in range(n):
            out = smplx_forward(layer, P)
            J = out.joints
            uv = project(J[:, wb_j], Kt)
            r2 = gmof((uv - tgt2).norm(dim=-1) / scale, 0.02) * conf * wb_w
            is_hand = (wb_idx >= 91).float()
            L = {}
            L["k2"] = w["k2"] * (r2 * (1 - is_hand)).sum() / T * 1e3
            L["h2"] = w["h2"] * (r2 * is_hand).sum() / T * 1e3
            if kp3d is not None:
                c3 = (k3[:, p_idx, 3] > 0.1).float() * p_w
                L["k3"] = w["k3"] * (((J[:, p_j] - k3[:, p_idx, :3]).norm(dim=-1) ** 2) * c3).sum() / T
                if h3 is not None:
                    ch = (h3[..., 3] > 0.05).float()
                    Jh = J[:, hj.flatten()].view(T, 2, 21, 3)
                    # align hands at the wrist so a body offset does not fight the finger fit
                    rel = (Jh - Jh[:, :, :1]) - (h3[..., :3] - h3[:, :, :1, :3])
                    L["h3"] = 0.3 * w["k3"] * ((rel.norm(dim=-1) ** 2) * ch).sum() / T
                    L["w3"] = w["k3"] * (((Jh[:, :, 0] - h3[:, :, 0, :3]).norm(dim=-1) ** 2) * ch[:, :, 0]).sum() / T
            L["prior"] = w["prior"] * ((P["body"] - P0["body"]) ** 2).sum() / T * 100
            L["hprior"] = w["hprior"] * (((P["lh"] - P0["lh"]) ** 2).sum() + ((P["rh"] - P0["rh"]) ** 2).sum()) / T * 10
            if T > 2:
                acc = J[2:, :76] - 2 * J[1:-1, :76] + J[:-2, :76]
                if seg is not None:  # no smoothing across clip boundaries
                    acc = acc * same[:, None, None]
                L["smooth"] = w["smooth"] * (acc ** 2).sum() / T
            L["tz"] = w["tz"] * ((P["transl"][:, 2] - P0["transl"][:, 2]) ** 2).sum() / T * 100
            L["betas"] = 1e-3 * (P["betas"] ** 2).sum()
            loss = sum(L.values())
            opt.zero_grad()
            loss.backward()
            opt.step()
            if it % 100 == 0 or it == n - 1:
                log(f"  refine[{','.join(names)[:20]}] it {it} " + " ".join(f"{k}={v.item():.4f}" for k, v in L.items()))
    with torch.no_grad():
        out = smplx_forward(layer, P)
        uv = project(out.joints[:, wb_j], Kt)
        err = ((uv - tgt2).norm(dim=-1) * (conf > 0)).sum() / (conf > 0).sum().clamp(min=1)
    res = {k: (v.detach().expand(T, -1) if k == "betas" else v.detach()).cpu().numpy() for k, v in P.items()}
    res["kp2d_err_px"] = float(err)
    return res


def smplx_to_smpl(X: dict, device="cuda", iters=400, log=print):
    """Fit SMPL (neutral) to refined SMPL-X fits: shape from a zero-pose surface match, pose from joints."""
    from pytorch3d.ops import knn_points

    T = X["go"].shape[0]
    f = lambda a: torch.tensor(np.asarray(a), dtype=torch.float32, device=device)
    lx1 = smplx_layer(device, 1)
    with torch.no_grad():
        vx = lx1(betas=f(X["betas"][:1])).vertices  # zero pose
    l1 = smpl_layer(device, 1)
    betas = torch.zeros(1, 10, device=device, requires_grad=True)
    off = (vx.mean(1) - l1().vertices.mean(1)).detach().clone().requires_grad_(True)  # template origins differ
    opt = torch.optim.Adam([betas, off], lr=0.03)
    for it in range(600):
        vs = l1(betas=betas).vertices + off[:, None]
        d1 = knn_points(vs, vx).dists.mean()
        d2 = knn_points(vx, vs).dists.mean()
        loss = d1 + d2 + 1e-5 * (betas ** 2).sum()
        opt.zero_grad()
        loss.backward()
        opt.step()
    log(f"  smpl shape chamfer rms {float((d1 + d2) / 2) ** 0.5 * 1000:.1f} mm")
    lx = smplx_layer(device, T)
    P = {k: f(v) for k, v in X.items() if k in ("go", "body", "lh", "rh", "jaw", "expr", "transl")}
    P["betas"] = f(X["betas"][:1])
    with torch.no_grad():
        Jx = smplx_forward(lx, P).joints
    ls = smpl_layer(device, T)
    src = list(range(22)) + [28, 43] + list(range(55, 76))
    tgt = Jx[:, src]
    body0 = torch.cat([P["body"], torch.zeros(T, 6, device=device)], 1)
    go = P["go"].clone().requires_grad_(True)
    body = body0.clone().requires_grad_(True)
    tr = P["transl"].clone().requires_grad_(True)
    opt = torch.optim.Adam([go, body, tr], lr=0.01)
    for it in range(iters):
        out = ls(betas=betas.detach().expand(T, -1), global_orient=go, body_pose=body, transl=tr)
        loss = ((out.joints - tgt) ** 2).sum(-1).mean() * 1e4 + 1e-2 * ((body - body0) ** 2).mean()
        opt.zero_grad()
        loss.backward()
        opt.step()
    err = ((out.joints - tgt).norm(dim=-1)).mean().item()
    log(f"  smpl joint fit mean err {err * 1000:.1f} mm")
    return {"betas": betas.detach().expand(T, -1).cpu().numpy(), "global_orient": go.detach().cpu().numpy(),
            "body_pose": body.detach().cpu().numpy(), "transl": tr.detach().cpu().numpy(), "joint_err_mm": err * 1000}


# ------------------------------------------------------------------------------------------ novel test poses
def _rot_between(a, b):
    from scipy.spatial.transform import Rotation as R
    a, b = np.asarray(a, float) / np.linalg.norm(a), np.asarray(b, float) / np.linalg.norm(b)
    v = np.cross(a, b)
    s, c = np.linalg.norm(v), float(np.dot(a, b))
    if s < 1e-8:
        return np.zeros(3)
    return R.from_rotvec(v / s * np.arctan2(s, c)).as_rotvec()


def _aa(axis, deg):
    a = np.asarray(axis, float)
    return a / np.linalg.norm(a) * np.radians(deg)


def _fingers(curl_deg, keep_index=False):
    """45-dim SMPL-X (flat_hand_mean) hand pose: curl every finger joint about its bending axis (z)."""
    h = np.zeros((15, 3))
    for f in range(5):  # index, middle, pinky, ring, thumb (3 joints each)
        for j in range(3):
            if f == 4:
                h[f * 3 + j] = _aa([0, 1, 0], -curl_deg * 0.4) if j else _aa([1, 0, 0], curl_deg * 0.3)
            elif not (keep_index and f == 0):
                h[f * 3 + j] = _aa([0, 0, 1], curl_deg)
    return h


def novel_poses(X: dict, train_mask: np.ndarray) -> dict:
    """Four poses the subject never did, built in SMPL-X canonical body axes (x = subject's left, y up, z
    forward), placed at the subject's mean training position, facing like a typical training frame."""
    from scipy.spatial.transform import Rotation as R

    idx = np.where(train_mask)[0]
    tr = X["transl"][idx].mean(0) * np.array([1.0, 1.0, 1.1])  # 10 % further away: raised hands stay in frame
    # most frontal training frame: root facing the camera (camera looks along +z; body forward = R @ [0,0,1])
    fwd = R.from_rotvec(X["go"][idx]).apply([0, 0, 1])
    best = idx[np.argmin(fwd[:, 2])]
    go0 = X["go"][best]
    poses = {}

    def make(name, arm_r, arm_l, fore_r=None, fore_l=None, rh=None, lh=None, yaw=0.0, head=None):
        """arm_* / fore_* are upper-arm / forearm directions in canonical body axes (no elbow bend if None)."""
        body = np.zeros((21, 3))
        for side, rest, arm, fore, si, ei in (("l", [1, 0, 0], arm_l, fore_l, 15, 17),
                                               ("r", [-1, 0, 0], arm_r, fore_r, 16, 18)):
            Rs = R.from_rotvec(_rot_between(rest, arm))  # shoulder: rest direction -> upper-arm direction
            body[si] = Rs.as_rotvec()
            if fore is not None:  # elbow, in the shoulder's frame: upper-arm direction -> forearm direction
                body[ei] = (Rs.inv() * R.from_rotvec(_rot_between(arm, fore)) * Rs).as_rotvec()
        if head is not None:
            body[14] = head
        g = (R.from_rotvec(go0) * R.from_rotvec(_aa([0, 1, 0], yaw))).as_rotvec()
        poses[name] = dict(go=g, body=body.reshape(-1), lh=(lh if lh is not None else _fingers(20)).reshape(-1),
                           rh=(rh if rh is not None else _fingers(20)).reshape(-1), jaw=np.zeros(3), transl=tr.copy())

    down_l, down_r = [0.25, -1, 0.05], [-0.25, -1, 0.05]
    # 1) right arm raised high to point at the top of the board (index finger out)
    make("point_up", arm_r=[-0.75, 0.6, 0.3], arm_l=down_l, rh=_fingers(70, keep_index=True),
         head=_aa([0, 1, 0], -15))
    # 2) writing at shoulder height: upper arm forward-right, forearm up, pen grip, torso turned to the board
    make("write", arm_r=[-0.45, -0.35, 0.8], fore_r=[-0.2, 0.75, 0.6], arm_l=down_l, rh=_fingers(45), yaw=-35,
         head=_aa([0, 1, 0], -20))
    # 3) both arms open wide (stretches cloth at the armpits / jacket)
    make("open_arms", arm_r=[-0.9, 0.25, 0.35], arm_l=[0.9, 0.25, 0.35], fore_r=[-0.8, 0.35, 0.5],
         fore_l=[0.8, 0.35, 0.5], rh=_fingers(5), lh=_fingers(5))
    # 4) turned 70 degrees to the side, explaining with the left hand forward
    make("side_explain", arm_r=down_r, arm_l=[0.3, -0.8, 0.5], fore_l=[0.25, 0.1, 1.0], yaw=70, lh=_fingers(15))
    return poses
