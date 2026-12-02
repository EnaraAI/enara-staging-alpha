"""Face fix: graft a separately generated high-detail TRELLIS head onto the full-body TRELLIS model.

  blender -b -P graft.py -- --body body.glb --head head.glb --bj body_joints2d.json --hj head_joints2d.json
        --out grafted.glb [--cut 0.3] [--head-tris 16000] [--body-tris 42000]

The joints JSONs are MediaPipe Pose landmarks on front orthographic renders (render.py + joints.py).
1. Align: scale + translation of the head from 7 face landmarks (nose, eyes, ears, mouth corners), least
   squares in the front plane; depth from the front-surface depth at those landmarks (median).
2. Cut at the neck: --cut is the body's cut, as a fraction from the chin down towards the shoulder
   line (the body loses everything above it, head column only); --head-cut is the head piece's cut
   (negative = above the chin), so the bust's own collar goes and only its neck remains.
3. Bridge the two neck rings (a short band; its UVs come from the body's neck ring), cap any other
   opening, keep the two textures as two materials (body, head).
"""
import json
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from mathutils.kdtree import KDTree

argv = sys.argv[sys.argv.index("--") + 1:]


def arg(name, default=None):
    return argv[argv.index(name) + 1] if name in argv else default


cut_f = float(arg("--cut", "0.1"))
head_cut_f = float(arg("--head-cut", str(cut_f)))  # a higher head cut made the bridge twist (tested)
FACE = ["nose", "left_eye", "right_eye", "left_ear", "right_ear", "mouth_left", "mouth_right"]
bpy.ops.wm.read_factory_settings(use_empty=True)


def load(path, name):
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path, merge_vertices=True)
    new = [o for o in bpy.data.objects if o not in before]
    meshes = [o for o in new if o.type == "MESH"]
    bpy.ops.object.select_all(action="DESELECT")
    for o in meshes:
        o.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    bpy.ops.object.parent_clear(type="CLEAR_KEEP_TRANSFORM")
    if len(meshes) > 1:
        bpy.ops.object.join()
    ob = bpy.context.view_layer.objects.active
    for o in new:
        if o is not ob and o.name in bpy.data.objects:
            bpy.data.objects.remove(o)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    ob.name = name
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
    bm.to_mesh(ob.data)
    bm.free()
    for p in ob.data.polygons:
        p.use_smooth = True
    return ob


def decimate(ob, target):
    tris = sum(len(p.vertices) - 2 for p in ob.data.polygons)
    if tris > target:
        bpy.context.view_layer.objects.active = ob
        m = ob.modifiers.new("dec", "DECIMATE")
        m.ratio = target / tris
        m.use_collapse_triangulate = True
        bpy.ops.object.modifier_apply(modifier=m.name)
    return sum(len(p.vertices) - 2 for p in ob.data.polygons)


body = load(arg("--body"), "body")
head = load(arg("--head"), "head")
bj, hj = json.load(open(arg("--bj"))), json.load(open(arg("--hj")))
info = {}


def front_y(ob, x, z):
    bvh = BVHTree.FromObject(ob, bpy.context.evaluated_depsgraph_get())
    hit = bvh.ray_cast(Vector((x, -10, z)), Vector((0, 1, 0)))[0]
    return None if hit is None else hit.y


B = np.array([[bj[n]["x"], bj[n]["z"]] for n in FACE])
H = np.array([[hj[n]["x"], hj[n]["z"]] for n in FACE])
bm_, hm_ = B.mean(0), H.mean(0)
s = float(((H - hm_) * (B - bm_)).sum() / ((H - hm_) ** 2).sum())
t = bm_ - s * hm_
resid = np.linalg.norm(s * H + t - B, axis=1)
dy = [front_y(body, *b) - s * front_y(head, *h) for b, h in zip(B, H)
      if front_y(body, *b) is not None and front_y(head, *h) is not None]
ty = float(np.median(dy))
head.scale = (s, s, s)
head.location = (t[0], ty, t[1])
bpy.context.view_layer.objects.active = head
bpy.ops.object.select_all(action="DESELECT")
head.select_set(True)
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
info["align"] = {"scale": round(s, 4), "landmark_rms": round(float(np.sqrt((resid ** 2).mean())), 4),
                 "landmark_rms_rel_face": round(float(np.sqrt((resid ** 2).mean()) / np.ptp(B[:, 0])), 3)}

mouth_z = (bj["mouth_left"]["z"] + bj["mouth_right"]["z"]) / 2
eye_z = (bj["left_eye"]["z"] + bj["right_eye"]["z"]) / 2
chin_z = mouth_z - 0.9 * (eye_z - mouth_z)
sh_z = (bj["left_shoulder"]["z"] + bj["right_shoulder"]["z"]) / 2
cut_z = chin_z - cut_f * (chin_z - sh_z)
head_cut_z = chin_z - head_cut_f * (chin_z - sh_z)  # the head piece is cut higher (its own collar goes)
hx = (bj["left_ear"]["x"] + bj["right_ear"]["x"]) / 2
col = abs(bj["left_ear"]["x"] - bj["right_ear"]["x"]) * 1.1
gap = 0.012 * (chin_z - sh_z) / 0.25
info["cut_z"] = round(cut_z, 4)


def cut(ob, keep_above, z):
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    if keep_above:
        dead = [f for f in bm.faces if any(v.co.z < z for v in f.verts)]
    else:
        dead = [f for f in bm.faces if any(v.co.z > z for v in f.verts) and all(abs(v.co.x - hx) < col for v in f.verts)]
    bmesh.ops.delete(bm, geom=dead, context="FACES")
    bm.to_mesh(ob.data)
    bm.free()


cut(body, False, cut_z + gap / 2)
cut(head, True, max(head_cut_z, cut_z + gap / 2))
info["tris_body"] = decimate(body, int(arg("--body-tris", "42000")))
info["tris_head"] = decimate(head, int(arg("--head-tris", "16000")))

# join (two materials) and bridge the neck rings
bpy.ops.object.select_all(action="DESELECT")
body.select_set(True)
head.select_set(True)
bpy.context.view_layer.objects.active = body
nb = len(body.data.vertices)
bpy.ops.object.join()
ob = bpy.context.view_layer.objects.active
bm = bmesh.new()
bm.from_mesh(ob.data)
bm.verts.ensure_lookup_table()
bm.edges.ensure_lookup_table()
uv = bm.loops.layers.uv.active


def loops_of(edges):
    edges = set(edges)
    out = []
    while edges:
        e = edges.pop()
        comp, stack = {e}, [e]
        while stack:
            a = stack.pop()
            for v in a.verts:
                for e2 in v.link_edges:
                    if e2 in edges:
                        edges.discard(e2)
                        comp.add(e2)
                        stack.append(e2)
        out.append(comp)
    return out


bnd = [e for e in bm.edges if e.is_boundary]
zlo, zhi = cut_z - gap * 2.5, max(head_cut_z, cut_z) + gap * 2.5
near = [e for e in bnd if all(zlo < v.co.z < zhi and abs(v.co.x - hx) < col for v in e.verts)]
rings = loops_of(near)
body_rings = sorted([r for r in rings if all(v.index < nb for e in r for v in e.verts)], key=len, reverse=True)
head_rings = sorted([r for r in rings if all(v.index >= nb for e in r for v in e.verts)], key=len, reverse=True)
info["rings"] = {"body": [len(r) for r in body_rings[:3]], "head": [len(r) for r in head_rings[:3]]}
br, hr = body_rings[0], head_rings[0]
res = bmesh.ops.bridge_loops(bm, edges=list(br | hr))
band = res["faces"]
ring_verts = list({v for e in br for v in e.verts})
kd = KDTree(len(ring_verts))
for i, v in enumerate(ring_verts):
    kd.insert(v.co, i)
kd.balance()


def body_uv(v):
    for lp in v.link_loops:
        if lp.face not in band and lp.face.material_index == 0:
            return lp[uv].uv.copy()
    return None


for f in band:
    f.material_index = 0
    f.smooth = True
    for lp in f.loops:
        u = body_uv(lp.vert) if lp.vert in ring_verts else None
        if u is None:
            u = body_uv(ring_verts[kd.find(lp.vert.co)[1]])
        if u is not None:
            lp[uv].uv = u
# cap what is left open (the bust's cut, small cut-off strands)
left = [e for e in bm.edges if e.is_boundary]
capped = bmesh.ops.holes_fill(bm, edges=left, sides=10000)["faces"]
for f in capped:
    f.smooth = True
info["band_faces"], info["capped_faces"] = len(band), len(capped)
bm.to_mesh(ob.data)
bm.free()
ob.name = ob.data.name = "body"
info["materials"] = [m.name for m in ob.data.materials]
bpy.ops.export_scene.gltf(filepath=arg("--out"), export_format="GLB", export_yup=True, export_apply=True,
                          export_image_format="JPEG", export_jpeg_quality=92)
if arg("--info"):
    json.dump(info, open(arg("--info"), "w"), indent=1)
print(json.dumps(info))
