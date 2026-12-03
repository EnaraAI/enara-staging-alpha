"""Preview renders: plain grey SMPL-X mesh, a simple board plane with the ink drawn as it is written, the pen,
and a head close-up inset (to see gaze and nods). CPU only (pyrender + OSMesa)."""
import numpy as np

from . import rot as R
from .body import Body, quats_from_smplx

W_, H_ = 1280, 720
INSET = 300


def _look_at(eye, target, up=(0, 1, 0)):
    eye, target, up = map(lambda v: np.asarray(v, float), (eye, target, up))
    f = target - eye
    f /= np.linalg.norm(f)
    r = np.cross(f, up)
    r /= np.linalg.norm(r)
    u = np.cross(r, f)
    m = np.eye(4)
    m[:3, 0], m[:3, 1], m[:3, 2], m[:3, 3] = r, u, -f, eye
    return m


class Previewer:
    def __init__(self, body: Body, board, cam_eye=(-0.15, 1.35, 5.4), cam_target=(-0.25, 1.15, 0.0), yfov=30.0):
        import pyrender
        import trimesh

        self.pr, self.tm = pyrender, trimesh
        self.body, self.board = body, board
        self.r = pyrender.OffscreenRenderer(W_, H_)
        self.ri = pyrender.OffscreenRenderer(INSET, INSET)
        self.cam_pose = _look_at(cam_eye, cam_target)
        self.cam = pyrender.PerspectiveCamera(yfov=np.radians(yfov), aspectRatio=W_ / H_)
        self.icam = pyrender.PerspectiveCamera(yfov=np.radians(22), aspectRatio=1.0)
        self.mat = pyrender.MetallicRoughnessMaterial(baseColorFactor=(0.62, 0.62, 0.64, 1), metallicFactor=0.0,
                                                      roughnessFactor=0.75)
        self.pen_mat = pyrender.MetallicRoughnessMaterial(baseColorFactor=(0.1, 0.16, 0.35, 1), metallicFactor=0.1,
                                                          roughnessFactor=0.4)
        self.static = self._static()     # one set per renderer: pyrender binds a mesh to one GL context
        self.static_i = self._static()
        self.board_px = (1024, 576)

    def _static(self):
        pr, tm = self.pr, self.tm
        c, bw, bh = self.board.center, self.board.width, self.board.height
        floor = tm.creation.box(extents=(8, 0.02, 7))
        floor.apply_translation((0, -0.01, 3))
        wall = tm.creation.box(extents=(8, 4, 0.02))
        wall.apply_translation((0, 2, -0.02))
        frame = tm.creation.box(extents=(bw + 0.08, bh + 0.08, 0.03))
        frame.apply_translation((c[0], c[1], c[2] - 0.016))
        M = pr.MetallicRoughnessMaterial
        return [pr.Mesh.from_trimesh(floor, material=M(baseColorFactor=(0.80, 0.78, 0.74, 1))),
                pr.Mesh.from_trimesh(wall, material=M(baseColorFactor=(0.90, 0.89, 0.86, 1))),
                pr.Mesh.from_trimesh(frame, material=M(baseColorFactor=(0.70, 0.72, 0.75, 1)))]

    def board_mesh(self, ink_img):
        import PIL.Image
        pr, tm = self.pr, self.tm
        c, bw, bh = self.board.center, self.board.width, self.board.height
        x0, x1, y0, y1 = c[0] - bw / 2, c[0] + bw / 2, c[1] - bh / 2, c[1] + bh / 2
        z = c[2] + 0.001
        v = np.array([[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]])
        uv = np.array([[0, 0], [1, 0], [1, 1], [0, 1]], float)
        f = np.array([[0, 1, 2], [0, 2, 3]])
        img = PIL.Image.fromarray(ink_img)
        mesh = tm.Trimesh(v, f, visual=tm.visual.TextureVisuals(uv=uv, image=img), process=False)
        tex = pr.Texture(source=img, source_channels="RGB")
        mat = pr.MetallicRoughnessMaterial(baseColorTexture=tex, metallicFactor=0.0, roughnessFactor=0.9)
        return pr.Mesh.from_trimesh(mesh, material=mat)

    def draw_ink(self, ink, t, zone=None, highlight=None):
        from PIL import Image, ImageDraw
        Wp, Hp = self.board_px
        im = Image.new("RGB", (Wp, Hp), (250, 250, 248))
        d = ImageDraw.Draw(im)
        if zone is not None:
            u0, v0, u1, v1 = zone
            for k in range(0, 40):
                a = k / 40
                if k % 2 == 0:
                    for (pa, pb) in (((u0 + (u1 - u0) * a, v0), (u0 + (u1 - u0) * (a + 1 / 40), v0)),
                                     ((u0 + (u1 - u0) * a, v1), (u0 + (u1 - u0) * (a + 1 / 40), v1)),
                                     ((u0, v0 + (v1 - v0) * a), (u0, v0 + (v1 - v0) * (a + 1 / 40))),
                                     ((u1, v0 + (v1 - v0) * a), (u1, v0 + (v1 - v0) * (a + 1 / 40)))):
                        d.line([(pa[0] * Wp, pa[1] * Hp), (pb[0] * Wp, pb[1] * Hp)], fill=(60, 110, 200), width=3)
        if highlight is not None:
            u, v, r = highlight
            d.ellipse([(u - r * 0.6) * Wp, (v - r) * Hp, (u + r * 0.6) * Wp, (v + r) * Hp], outline=(230, 120, 0), width=4)
        for item in ink:
            for s in item["strokes"]:
                pts = [(p[0] * Wp, p[1] * Hp) for p, tt in zip(s["uv"], s["t"]) if tt <= t]
                if len(pts) >= 2:
                    d.line(pts, fill=(20, 30, 70), width=5, joint="curve")
                elif len(pts) == 1:
                    d.ellipse([pts[0][0] - 2, pts[0][1] - 2, pts[0][0] + 2, pts[0][1] + 2], fill=(20, 30, 70))
        return np.asarray(im).copy()  # image row 0 = top of the board (checked on the first preview)

    def _scene(self, static, verts, pen, ink_img):
        pr, tm = self.pr, self.tm
        sc = pr.Scene(bg_color=(0.86, 0.88, 0.9, 1), ambient_light=(0.35, 0.35, 0.35))
        for m in static:
            sc.add(m)
        if ink_img is not None:
            sc.add(self.board_mesh(ink_img))
        body = tm.Trimesh(verts, getattr(self, "faces", None) if getattr(self, "faces", None) is not None
                          else self.body.faces, process=False)
        sc.add(pr.Mesh.from_trimesh(body, material=self.mat, smooth=True))
        if pen is not None:
            tip, axis = pen
            cyl = tm.creation.cylinder(radius=0.008, height=0.13, sections=12)
            Rm = R.to_mat(R.between(np.array([0, 0, 1.0]), -np.asarray(axis, float)))
            M = np.eye(4)
            M[:3, :3] = Rm
            M[:3, 3] = np.asarray(tip) - np.asarray(axis) * 0.065
            cyl.apply_transform(M)
            sc.add(pr.Mesh.from_trimesh(cyl, material=self.pen_mat))
        sc.add(pr.DirectionalLight(color=np.ones(3), intensity=3.2), pose=_look_at((2.5, 4.5, 4.0), (0, 1, 0)))
        sc.add(pr.DirectionalLight(color=np.ones(3), intensity=1.4), pose=_look_at((-3, 2.5, 3.0), (0, 1, 0)))
        return sc

    def frame(self, verts, pen=None, ink_img=None, head=None, face_dir=None):
        sc = self._scene(self.static, verts, pen, ink_img)
        sc.add(self.cam, pose=self.cam_pose)
        img, _ = self.r.render(sc)
        img = img.copy()
        if head is not None:
            sc = self._scene(self.static_i, verts, pen, None)
            eye = np.asarray(head) + np.array([0.0, 0.03, 1.1]) if face_dir is None else \
                np.asarray(head) + np.asarray(face_dir) * 1.1 + np.array([0, 0.03, 0])
            sc.add(self.icam, pose=_look_at(eye, np.asarray(head) + np.array([0, -0.02, 0])))
            ins, _ = self.ri.render(sc)
            img[10:10 + INSET, W_ - INSET - 10:W_ - 10] = ins
            img[8:10, W_ - INSET - 12:W_ - 8] = 40
            img[10 + INSET:12 + INSET, W_ - INSET - 12:W_ - 8] = 40
            img[8:12 + INSET, W_ - INSET - 12:W_ - INSET - 10] = 40
            img[8:12 + INSET, W_ - 10:W_ - 8] = 40
        return img


def label(img, text, sub=None):
    from PIL import Image, ImageDraw, ImageFont
    im = Image.fromarray(img)
    d = ImageDraw.Draw(im)
    try:
        f = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 26)
        f2 = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 20)
    except Exception:
        f = f2 = ImageFont.load_default()
    d.rectangle([0, H_ - 44, W_, H_], fill=(30, 30, 34))
    d.text((14, H_ - 38), text, fill=(240, 240, 240), font=f)
    if sub:
        d.text((W_ - 14 - d.textlength(sub, font=f2), H_ - 35), sub, fill=(190, 190, 190), font=f2)
    return np.asarray(im)


def sequence_quats(seq):
    T = len(seq["transl"])
    q = quats_from_smplx(seq["global_orient"], seq["body_pose"], seq["left_hand_pose"], seq["right_hand_pose"],
                         seq.get("jaw_pose"), seq.get("leye_pose"), seq.get("reye_pose"))
    return q.reshape(T, 55, 4)


class LbsMesh:
    """The teacher body's own surface (avatar-body-work body_lbs.npz: Gaussian centres + faces_upsampled), skinned
    exactly as BODY_V1.md says, for grey previews that show the real body proportions."""

    def __init__(self, path, body):
        z = np.load(path)
        self.x = z["mean_neutral"].astype(np.float32)
        self.w = z["skin_weights"].astype(np.float32)
        self.Tn = z["T_neutral_to_zero"].astype(np.float32)
        self.faces = z["faces_upsampled"].astype(np.int64)
        self.body = body

    def verts(self, q, transl):
        G, P = self.body.fk(q[None], transl[None])
        Rm = R.to_mat(G[0])  # (55,3,3)
        A2 = np.zeros((55, 4, 4), np.float32)
        A2[:, :3, :3] = Rm
        A2[:, :3, 3] = P[0] - np.einsum("jab,jb->ja", Rm, self.body.J)
        A2[:, 3, 3] = 1
        A = A2 @ self.Tn
        M = np.einsum("nj,jab->nab", self.w, A[:, :3, :])  # (N,3,4)
        return np.einsum("nab,nb->na", M[:, :, :3], self.x) + M[:, :, 3]
