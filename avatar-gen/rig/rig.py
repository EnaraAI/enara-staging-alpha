"""Step 4: Mixamo-named skeleton from MediaPipe joints, heat weights, A-pose -> T-pose rest.

  blender -b -P rig.py -- --in clean.glb --joints joints2d.json --out rigged.glb [--info info.json]
        [--fingers rigid|deform] [--smooth 2] [--arm-clamp 1]

* Joints: MediaPipe landmarks (x, z) from the front render, lifted to 3D with the mesh depth
  (ray cast front->back, middle of the first solid; fallback median depth of nearby vertices).
  Spine/neck/head/clavicles/toes are placed between landmarks with Mixamo proportions.
* Skeleton: mixamorig:Hips, Spine, Spine1, Spine2, Neck, Head, HeadTop_End, both
  Shoulder/Arm/ForeArm/Hand, HandIndex1-4, UpLeg/Leg/Foot/ToeBase/Toe_End. Same names as the
  Mixamo clips. --fingers rigid: the index chain exists (pointing/fingertip for the app) but does
  not deform the mesh (fused fingers); deform: it takes weights.
* Bind: Blender automatic (bone heat) weights; unweighted vertices -> nearest bone; optional
  Laplacian smoothing; optional arm clamp (removes arm weights from torso vertices); max 4
  influences, normalised.
* T-pose: upper arm, forearm and hand swung to horizontal (+-X), forearm+hand twisted so the
  palm faces down like the Mixamo T-pose, then applied as the rest pose (mesh baked).
"""
import json
import math
import statistics
import sys

import bpy
import numpy as np
from mathutils import Matrix, Quaternion, Vector
from mathutils.bvhtree import BVHTree

argv = sys.argv[sys.argv.index("--") + 1:]


def arg(name, default=None):
    return argv[argv.index(name) + 1] if name in argv else default


src, jpath, dst = arg("--in"), arg("--joints"), arg("--out")
fingers = arg("--fingers", "rigid")
smooth_iters = int(arg("--smooth", "2"))
arm_clamp = arg("--arm-clamp", "1") == "1"
info = {"fingers": fingers}

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src, merge_vertices=True)  # one connected surface for bone heat
scene = bpy.context.scene
obj = next(o for o in scene.objects if o.type == "MESH")
import bmesh  # noqa: E402

_bm = bmesh.new()
_bm.from_mesh(obj.data)
bmesh.ops.remove_doubles(_bm, verts=_bm.verts, dist=1e-6)  # bone heat needs a connected surface
_bm.to_mesh(obj.data)
_bm.free()
for _p in obj.data.polygons:
    _p.use_smooth = True
dg = bpy.context.evaluated_depsgraph_get()
bvh = BVHTree.FromObject(obj, dg)
V = np.array([obj.matrix_world @ v.co for v in obj.data.vertices])
top = V[:, 2].max()
s = top / 1.754  # Mixamo reference skeleton is 1.754 m to HeadTop_End
lm = json.load(open(jpath))
if lm["left_shoulder"]["x"] < lm["right_shoulder"]["x"]:
    sys.exit("left/right swapped: the model does not face the front camera")


def L(n):
    return lm[n]["x"], lm[n]["z"]


def depth(x, z, bias=0.0):
    o, d, hits = Vector((x, -5.0, z)), Vector((0, 1, 0)), []
    loc = bvh.ray_cast(o, d)[0]
    while loc is not None and len(hits) < 8:
        hits.append(loc.y)
        loc = bvh.ray_cast(loc + d * 1e-4, d)[0]
    if len(hits) >= 2:  # first entry .. last exit (layered clothes give inner hits)
        return hits[0] + (hits[-1] - hits[0]) * (0.5 + bias)
    near = V[(np.abs(V[:, 0] - x) < 0.03 * s) & (np.abs(V[:, 2] - z) < 0.03 * s)]
    return float(np.median(near[:, 1])) if len(near) else 0.0


def P(x, z, bias=0.0):
    return Vector((x, depth(x, z, bias), z))


def mid(a, b):
    return ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)


J = {}
shL, shR = L("left_shoulder"), L("right_shoulder")
hpL, hpR = L("left_hip"), L("right_hip")
sh_mid, hp_mid = mid(shL, shR), mid(hpL, hpR)
mouth = mid(L("mouth_left"), L("mouth_right"))
J["Hips"] = P(hp_mid[0], hp_mid[1] + 0.053 * s)
J["Neck"] = P(sh_mid[0], max(sh_mid[1] + 0.035 * s, sh_mid[1] + 0.3 * (mouth[1] - sh_mid[1]) - 0.03 * s))
J["Head"] = P(sh_mid[0], min(mouth[1] - 0.035 * s, J["Neck"].z + 0.10 * s))
if J["Head"].z < J["Neck"].z + 0.04 * s:
    J["Head"] = P(sh_mid[0], J["Neck"].z + 0.06 * s)
J["HeadTop_End"] = Vector((J["Head"].x, J["Head"].y - 0.3 * (top - J["Head"].z), top))  # Mixamo: tilted ~17 deg forward
for name, f in (("Spine", 0.2), ("Spine1", 0.433), ("Spine2", 0.70)):
    x = J["Hips"].x + (J["Neck"].x - J["Hips"].x) * f
    z = J["Hips"].z + (J["Neck"].z - J["Hips"].z) * f
    y = J["Hips"].y + (J["Neck"].y - J["Hips"].y) * f + 0.01 * s  # straight line, a little behind the middle
    J[name] = Vector((x, y, z))
hand_ref = {}
for side, S in (("left", "Left"), ("right", "Right")):
    sh, el, wr = L(f"{side}_shoulder"), L(f"{side}_elbow"), L(f"{side}_wrist")
    J[f"{S}Arm"] = P(sh[0], sh[1] - 0.015 * s)
    J[f"{S}Shoulder"] = P(sh_mid[0] + (sh[0] - sh_mid[0]) * 0.34, J["Neck"].z - 0.02 * s)
    J[f"{S}ForeArm"] = P(*el)
    J[f"{S}Hand"] = P(*wr)
    ix, pk = P(*L(f"{side}_index")), P(*L(f"{side}_pinky"))
    hend = (ix + pk) / 2
    W = J[f"{S}Hand"]
    dirv = (hend - W).normalized()
    rel = V - np.array(W)
    t = rel @ np.array(dirv)
    perp = np.linalg.norm(rel - np.outer(t, np.array(dirv)), axis=1)
    sel = (t > 0) & (t < 0.30 * s) & (perp < 0.06 * s)
    tmax = float(t[sel].max()) if sel.any() else float((hend - W).length * 2.2)
    tip_pts = V[sel & (t > tmax - 0.01 * s)] if sel.any() else np.array([np.array(W + dirv * tmax)])
    tip = Vector(tip_pts.mean(axis=0))
    i1 = ix
    i4 = i1 + dirv * max((tip - W).dot(dirv) - (i1 - W).dot(dirv), 0.04 * s)
    J[f"{S}HandIndex1"] = i1
    J[f"{S}HandIndex2"] = i1 + (i4 - i1) * 0.368
    J[f"{S}HandIndex3"] = i1 + (i4 - i1) * 0.701
    J[f"{S}HandIndex4"] = i4
    hand_ref[S] = {"end": hend, "index": ix, "pinky": pk, "thumb": P(*L(f"{side}_thumb"))}
    hp, kn, an = L(f"{side}_hip"), L(f"{side}_knee"), L(f"{side}_ankle")
    J[f"{S}UpLeg"] = P(*hp)
    J[f"{S}Leg"] = P(*kn)
    J[f"{S}Foot"] = P(*an)
    foot = V[(V[:, 2] < an[1]) & (np.abs(V[:, 0] - an[0]) < 0.07 * s)]
    toe_y, heel_y = float(foot[:, 1].min()), float(foot[:, 1].max())
    fx = float(np.median(foot[foot[:, 1] < toe_y + 0.05 * s][:, 0]))
    J[f"{S}ToeBase"] = Vector((fx, toe_y + 0.055 * s, 0.025 * s))
    J[f"{S}Toe_End"] = Vector((fx, toe_y + 0.005 * s, 0.025 * s))
    info[f"{S}_foot_len_m"] = round(heel_y - toe_y, 3)

PARENT = {
    "Hips": None, "Spine": "Hips", "Spine1": "Spine", "Spine2": "Spine1", "Neck": "Spine2", "Head": "Neck",
    "HeadTop_End": "Head",
}
CHILD = {"Hips": "Spine", "Spine": "Spine1", "Spine1": "Spine2", "Spine2": "Neck", "Neck": "Head", "Head": "HeadTop_End"}
for S in ("Left", "Right"):
    chain = ["Shoulder", "Arm", "ForeArm", "Hand", "HandIndex1", "HandIndex2", "HandIndex3", "HandIndex4"]
    PARENT[f"{S}Shoulder"] = "Spine2"
    for a, b in zip(chain, chain[1:]):
        PARENT[f"{S}{b}"] = f"{S}{a}"
        CHILD[f"{S}{a}"] = f"{S}{b}"
    legs = ["UpLeg", "Leg", "Foot", "ToeBase", "Toe_End"]
    PARENT[f"{S}UpLeg"] = "Hips"
    for a, b in zip(legs, legs[1:]):
        PARENT[f"{S}{b}"] = f"{S}{a}"
        CHILD[f"{S}{a}"] = f"{S}{b}"
LEAF = {"HeadTop_End", "LeftHandIndex4", "RightHandIndex4", "LeftToe_End", "RightToe_End"}
NODEFORM = set(LEAF)
if fingers == "rigid":
    NODEFORM |= {f"{S}HandIndex{i}" for S in ("Left", "Right") for i in (1, 2, 3)}

arm_data = bpy.data.armatures.new("Armature")
arm = bpy.data.objects.new("Armature", arm_data)
scene.collection.objects.link(arm)
bpy.context.view_layer.objects.active = arm
bpy.ops.object.mode_set(mode="EDIT")
eb = {}
for name in PARENT:  # parents come before children in this dict
    b = arm_data.edit_bones.new("mixamorig:" + name)
    b.head = J[name]
    if name == "LeftHand" or name == "RightHand":
        tail = hand_ref[name[:-4]]["end"]
    elif name in CHILD:
        tail = J[CHILD[name]]
    else:
        par = J[PARENT[name]]
        tail = J[name] + (J[name] - par).normalized() * 0.03 * s
    if (tail - b.head).length < 0.01 * s:
        tail = b.head + Vector((0, 0, 0.02 * s))
    b.tail = tail
    b.use_deform = name not in NODEFORM
    if PARENT[name]:
        b.parent = eb[PARENT[name]]
    eb[name] = b
bpy.ops.object.mode_set(mode="OBJECT")

# --- bind with heat weights
bpy.ops.object.select_all(action="DESELECT")
obj.select_set(True)
arm.select_set(True)
bpy.context.view_layer.objects.active = arm
bpy.ops.object.parent_set(type="ARMATURE_AUTO")

groups = {vg.index: vg.name for vg in obj.vertex_groups}
deform = [n for n in PARENT if n not in NODEFORM]
gi = {("mixamorig:" + n): i for i, n in enumerate(deform)}
nV = len(obj.data.vertices)
Wm = np.zeros((nV, len(deform)))
for v in obj.data.vertices:
    for g in v.groups:
        nm = groups[g.group]
        if nm in gi:
            Wm[v.index, gi[nm]] = g.weight
unweighted = int((Wm.sum(1) < 1e-6).sum())
info["heat_unweighted_verts"] = unweighted


def seg_dist(p, a, b):
    ab = b - a
    t = np.clip(((p - a) @ ab) / max(ab @ ab, 1e-12), 0, 1)
    return np.linalg.norm(p - (a + np.outer(t, ab)), axis=1)


pb_tails = {b.name[len("mixamorig:"):]: (np.array(b.head_local), np.array(b.tail_local)) for b in arm_data.bones}
D = np.stack([seg_dist(V, *pb_tails[n]) for n in deform], axis=1)
if unweighted:
    rows = np.where(Wm.sum(1) < 1e-6)[0]
    Wm[rows, D[rows].argmin(1)] = 1.0

if arm_clamp:
    # Arm bones must not pull torso vertices: a vertex keeps arm weights only if it is
    # nearer to that arm's segments than to the spine segments (by a 15 % margin).
    spine = [n for n in ("Hips", "Spine", "Spine1", "Spine2", "Neck") if n in deform]
    sidx = [deform.index(n) for n in spine]
    moved = 0
    for S in ("Left", "Right"):
        armb = [n for n in deform if n.startswith(S) and any(k in n for k in ("Arm", "Hand"))]
        aidx = [deform.index(n) for n in armb]
        da = D[:, aidx].min(1)
        ds = D[:, sidx].min(1)
        bad = (Wm[:, aidx].sum(1) > 0) & (ds * 1.15 < da)
        w = Wm[bad][:, aidx].sum(1)
        Wm[np.ix_(bad, aidx)] = 0
        near_s = np.array(sidx)[D[bad][:, sidx].argmin(1)]
        Wm[np.where(bad)[0], near_s] += w
        moved += int(bad.sum())
    info["arm_clamp_moved_verts"] = moved

    # Flank clamp (arms that hang close to the body): below the armpit, a vertex on the body side
    # of the arm axis whose normal faces outwards belongs to the torso/hip flank, not to the arm's
    # inner surface (which faces the body). Its arm weights go to the nearest non-arm bone.
    Nrm = np.array([v.normal for v in obj.data.vertices])
    armset = [i for i, n in enumerate(deform) if any(k in n for k in ("Arm", "Hand"))]
    other = [i for i in range(len(deform)) if i not in armset]
    flank = 0
    for S, sx in (("Left", 1.0), ("Right", -1.0)):
        pts = [J[S + "Arm"], J[S + "ForeArm"], J[S + "Hand"], hand_ref[S]["end"]]
        zs_ = np.array([p.z for p in pts])
        xs_ = np.array([p.x for p in pts])
        order_ = np.argsort(zs_)
        axis_x = np.interp(V[:, 2], zs_[order_], xs_[order_])
        top_z = J[S + "Arm"].z - 0.08 * s
        # never the hand itself, and never close to the arm axis (inside the arm's own radius)
        ua = deform.index(S + "Arm")
        core = Wm[:, ua] > 0.8
        r_arm = float(np.median(D[core, ua])) if core.any() else 0.05 * s
        d_axis = D[:, [deform.index(S + "Arm"), deform.index(S + "ForeArm")]].min(1)
        cand = (V[:, 2] < top_z) & (V[:, 2] > J[S + "Hand"].z + 0.02 * s) \
            & ((V[:, 0] - axis_x) * sx < 0) & (Nrm[:, 0] * sx > 0.35) & (d_axis > 0.8 * r_arm)
        aidx = [deform.index(n) for n in deform if n.startswith(S) and any(k in n for k in ("Arm", "Hand"))]
        bad = cand & (Wm[:, aidx].sum(1) > 0)
        w = Wm[bad][:, aidx].sum(1)
        Wm[np.ix_(bad, aidx)] = 0
        tgt_ = np.array(other)[D[bad][:, other].argmin(1)]
        Wm[np.where(bad)[0], tgt_] += w
        flank += int(bad.sum())
    info["flank_clamp_moved_verts"] = flank

if smooth_iters:
    nb = [[] for _ in range(nV)]
    for e in obj.data.edges:
        a, b = e.vertices
        nb[a].append(b)
        nb[b].append(a)
    for _ in range(smooth_iters):
        avg = np.array([Wm[n].mean(0) if n else Wm[i] for i, n in enumerate(nb)])
        Wm = 0.5 * Wm + 0.5 * avg

# Below the armpit an arm and the body must not share vertices: binarise (arm side vs body side),
# else body vertices with a little arm weight follow a raised arm and stretch into a web.
binz = 0
for S in ("Left", "Right"):
    aidx = [deform.index(n) for n in deform if n.startswith(S) and any(t in n for t in ("Arm", "Hand"))]
    oidx = [i for i in range(len(deform)) if i not in aidx]
    zone = (V[:, 2] < J[S + "Arm"].z - 0.07 * s) & (V[:, 2] > hand_ref[S]["end"].z - 0.10 * s)
    armw = Wm[:, aidx].sum(1)
    tot = Wm.sum(1)
    body = zone & (armw > 0) & (armw < 0.5 * tot)
    arms = zone & (armw >= 0.5 * tot) & (armw < tot)
    for rows, src, dstb in ((body, aidx, oidx), (arms, oidx, aidx)):
        r = np.where(rows)[0]
        w = Wm[np.ix_(r, src)].sum(1)
        Wm[np.ix_(r, src)] = 0
        Wm[r, np.array(dstb)[D[np.ix_(r, dstb)].argmin(1)]] += w
        binz += len(r)
info["armpit_binarised_verts"] = binz

# max 4 influences, normalised
order = np.argsort(-Wm, axis=1)
mask = np.zeros_like(Wm, dtype=bool)
np.put_along_axis(mask, order[:, :4], True, axis=1)
Wm = np.where(mask, Wm, 0)
Wm[Wm < 0.01] = 0
Wm /= np.maximum(Wm.sum(1, keepdims=True), 1e-9)
for vg in list(obj.vertex_groups):
    obj.vertex_groups.remove(vg)
for j, n in enumerate(deform):
    vg = obj.vertex_groups.new(name="mixamorig:" + n)
    for i in np.nonzero(Wm[:, j])[0]:
        vg.add([int(i)], float(Wm[i, j]), "REPLACE")
info["verts_per_bone"] = {n: int((Wm[:, j] > 0.01).sum()) for j, n in enumerate(deform)}

# Where an arm is fused to the torso below the armpit (arms close to the body), cut the surface
# along the arm/body weight boundary, so raising the arm opens a gap instead of stretching a web of
# triangles. The holes are capped after the T-pose (below).
import bmesh  # noqa: E402

cls = np.zeros(nV, dtype=int)
zlim = {}
for k, S in ((1, "Left"), (2, "Right")):
    aidx = [deform.index(n) for n in deform if n.startswith(S) and any(t in n for t in ("Arm", "Hand"))]
    cls[Wm[:, aidx].sum(1) > 0.5] = k
    zlim[k] = (J[S + "Hand"].z, J[S + "Arm"].z - 0.07 * s)
bm = bmesh.new()
bm.from_mesh(obj.data)
seam = []
for f in bm.faces:
    cs = {cls[v.index] for v in f.verts}
    k = max(cs)
    if len(cs) > 1 and k > 0 and zlim[k][0] < min(v.co.z for v in f.verts) and max(v.co.z for v in f.verts) < zlim[k][1]:
        seam.append(f)
info["fused_arm_seam_faces"] = len(seam)
if seam:  # faces bridging an arm and the body: remove (the holes are capped after the T-pose)
    bmesh.ops.delete(bm, geom=seam, context="FACES_ONLY")
bm.to_mesh(obj.data)
bm.free()

# --- A-pose -> T-pose rest
bpy.context.view_layer.objects.active = arm
bpy.ops.object.mode_set(mode="POSE")
pose = arm.pose.bones


def rotate_about(pb, q, pivot):
    M = Matrix.Translation(pivot) @ q.to_matrix().to_4x4() @ Matrix.Translation(-pivot)
    pb.matrix = M @ pb.matrix
    bpy.context.view_layer.update()


def deform_of(pb):
    return pb.matrix @ pb.bone.matrix_local.inverted()


tpose = {}
for S, sx in (("Left", 1.0), ("Right", -1.0)):
    tgt = Vector((sx, 0, 0))
    for b in ("Arm", "ForeArm", "Hand"):
        pb = pose["mixamorig:" + S + b]
        cur = (pb.tail - pb.head).normalized()
        rotate_about(pb, cur.rotation_difference(tgt), pb.head.copy())
    hand = pose["mixamorig:" + S + "Hand"]
    Dm = deform_of(hand)
    # Palm normal = least-variance axis of the hand vertices (PCA), posed. Twist so it is vertical
    # (Mixamo T-pose: palm down, thumb to the front); the thumb picks between palm down/up,
    # else the smaller twist wins.
    hv = V[Wm[:, deform.index(S + "Hand")] > 0.5]
    hv = np.array([Dm @ Vector(p) for p in hv])
    ev, evec = np.linalg.eigh(np.cov((hv - hv.mean(0)).T))
    n = Vector(evec[:, 0])
    n.x = 0
    up = Vector((0, 0, 1))
    base = math.atan2(n.cross(up).dot(tgt), n.dot(up))
    cands = [((base + k * math.pi + math.pi) % (2 * math.pi)) - math.pi for k in (0, 1)]
    th = Dm @ hand_ref[S]["thumb"] - Dm @ hand_ref[S]["end"]
    th.x = 0
    if th.length > 0.012 * s:
        ang = min(cands, key=lambda a: (Quaternion(tgt, a) @ th).y)
        how = "thumb"
    else:
        ang = min(cands, key=abs)
        how = "smallest"
    tpose[S] = {"palm_twist_deg": round(math.degrees(ang), 1), "picked_by": how,
                "hand_flatness": round(float(ev[0] / max(ev[1], 1e-12)), 3)}
    for b in ("ForeArm", "Hand"):
        pb = pose["mixamorig:" + S + b]
        axis = (pb.tail - pb.head).normalized()
        rotate_about(pb, Quaternion(axis, ang / 2), pb.head.copy())
info["tpose"] = tpose

bpy.ops.object.mode_set(mode="OBJECT")
bpy.ops.object.select_all(action="DESELECT")
obj.select_set(True)
bpy.context.view_layer.objects.active = obj
mod = next(m for m in obj.modifiers if m.type == "ARMATURE")
bpy.ops.object.modifier_apply(modifier=mod.name)
bpy.context.view_layer.objects.active = arm
bpy.ops.object.mode_set(mode="POSE")
bpy.ops.pose.select_all(action="SELECT")
bpy.ops.pose.armature_apply(selected=False)
bpy.ops.object.mode_set(mode="OBJECT")
if info["fused_arm_seam_faces"]:
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bnd = [e for e in bm.edges if e.is_boundary]
    res = bmesh.ops.holes_fill(bm, edges=bnd, sides=10000)
    new = set(res["faces"])
    uv = bm.loops.layers.uv.active
    for f in new:
        for lp in f.loops:
            for l2 in lp.vert.link_loops:
                if l2.face not in new:
                    lp[uv].uv = l2[uv].uv
                    break
    bmesh.ops.triangulate(bm, faces=list(new))
    info["capped_holes"] = len(new)
    bm.to_mesh(obj.data)
    bm.free()
m2 = obj.modifiers.new("Armature", "ARMATURE")
m2.object = arm

info["joints_tpose"] = {b.name: [round(c, 4) for c in b.head_local] for b in arm_data.bones}
bpy.ops.export_scene.gltf(filepath=dst, export_format="GLB", export_yup=True, export_skins=True, export_animations=False,
                          export_apply=False, export_image_format="JPEG", export_jpeg_quality=92)
if arg("--info"):
    json.dump(info, open(arg("--info"), "w"), indent=1)
print(json.dumps({k: v for k, v in info.items() if k != "joints_tpose"}, indent=1))
