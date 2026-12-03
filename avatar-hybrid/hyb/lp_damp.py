"""Head-calm patch for LivePortrait (pinned 9b294b3), video-to-video mode (owner, 3 Dec: the head must look natural).

The Wan clips turn the head left-right by about +-20-30 deg roughly once a second. LivePortrait's lip-only mode keeps the
source frame's own head rotation R_s. With LP_DAMP set, R_s is replaced by a CALMER rotation:
    angle' = mean + LP_DAMP * (gaussian_smooth(angle, LP_SMOOTH_S seconds) - mean)
for pitch / yaw / roll, so the head keeps the clip's general direction but turns less and more slowly. Translation,
scale and the body (outside the paste-back mask) stay the clip's. apply() edits the installed file in place (idempotent).
"""
from pathlib import Path

MARK = "# [enara lp_damp]"

HELPER = '''
# [enara lp_damp] calmer source head rotation (see avatar-hybrid/hyb/lp_damp.py)
_LP_DAMP_CACHE = {}


def _lp_damped_R(tpl, i, device):
    import os
    damp = os.environ.get("LP_DAMP")
    if not damp or "pyr" not in tpl["motion"][0]:
        return None
    key = id(tpl)
    if key not in _LP_DAMP_CACHE:
        a = np.array([np.asarray(m["pyr"], np.float64).reshape(3) for m in tpl["motion"]])  # (T, 3) degrees
        fps = float(tpl.get("output_fps", 25) or 25)
        sig = max(0.5, float(os.environ.get("LP_SMOOTH_S", "0.4")) * fps)
        r = int(3 * sig)
        k = np.exp(-0.5 * (np.arange(-r, r + 1) / sig) ** 2)
        k /= k.sum()
        pad = np.pad(a, ((r, r), (0, 0)), mode="edge")
        sm = np.stack([np.convolve(pad[:, j], k, mode="valid") for j in range(3)], 1)
        mu = a.mean(0)
        _LP_DAMP_CACHE.clear()
        _LP_DAMP_CACHE[key] = mu + float(damp) * (sm - mu)
    p = torch.tensor(_LP_DAMP_CACHE[key][i], dtype=torch.float32, device=device)
    return get_rotation_matrix(p[0:1], p[1:2], p[2:3])
'''


def apply(root="/opt/LivePortrait"):
    f = Path(root) / "src/live_portrait_pipeline.py"
    s = f.read_text()
    if MARK in s:
        return "already"
    a = "from .utils.rprint import rlog as log\n"
    b = """                'x_s': x_s.cpu().numpy().astype(np.float32),
            }"""
    c = "                R_s = x_s_info['R']\n"
    for x in (a, b, c):
        assert s.count(x) == 1, f"lp_damp: anchor not found once: {x!r}"
    s = s.replace(a, a + HELPER)
    s = s.replace(b, """                'x_s': x_s.cpu().numpy().astype(np.float32),
                'pyr': np.array([float(x_i_info['pitch'].reshape(-1)[0]), float(x_i_info['yaw'].reshape(-1)[0]),
                                 float(x_i_info['roll'].reshape(-1)[0])], np.float32),  """ + MARK + """
            }""")
    s = s.replace(c, """                R_s = x_s_info['R']
                _Rd = _lp_damped_R(source_template_dct, i, device)  """ + MARK + """
                if _Rd is not None:
                    R_s = _Rd
""")
    f.write_text(s)
    return "patched"
