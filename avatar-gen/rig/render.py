"""Render views of a GLB with Blender (Cycles, CPU, headless).

  blender -b -P render.py -- --glb in.glb --out prefix [--views front,side,back] [--res 640x960]
        [--action writing --frame 0.5] [--ortho-json cam.json] [--light flat|studio]

Views (character faces glTF +Z = Blender -Y): front, back, side (its left, +X), rside, three (3/4).
--action plays that imported clip at --frame (0..1 of its range) before rendering.
--ortho-json writes the front camera's ortho mapping (pixel -> world X/Z) for MediaPipe.
"""
import json
import math
import sys

import bpy
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:]


def arg(name, default=None):
    return argv[argv.index(name) + 1] if name in argv else default


glb, out = arg("--glb"), arg("--out")
views = arg("--views", "front,side,back").split(",")
W, H = (int(x) for x in arg("--res", "640x960").split("x"))
action, frame = arg("--action"), float(arg("--frame", "0.5"))
light = arg("--light", "studio")

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=glb)
scene = bpy.context.scene

if action:
    arm = next(o for o in scene.objects if o.type == "ARMATURE")
    act = next(a for a in bpy.data.actions if a.name == action or a.name.startswith(action + "_") or a.name.split("|")[-1] == action)
    arm.animation_data_create()
    arm.animation_data.action = act
    f0, f1 = act.frame_range
    scene.frame_set(int(round(f0 + (f1 - f0) * frame)))

bpy.context.view_layer.update()
shapes = {pb.custom_shape for a in scene.objects if a.type == "ARMATURE" for pb in a.pose.bones if pb.custom_shape}
for o in shapes:
    o.hide_render = True
meshes = [o for o in scene.objects if o.type == "MESH" and o not in shapes]
pts = []
for o in meshes:
    dg = bpy.context.evaluated_depsgraph_get()
    ev = o.evaluated_get(dg)
    me = ev.to_mesh()
    pts += [ev.matrix_world @ v.co for v in me.vertices]
    ev.to_mesh_clear()
lo = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
hi = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
c = (lo + hi) / 2
size = max(hi.z - lo.z, (hi.x - lo.x) * H / W, (hi.y - lo.y) * H / W) * 1.08

scene.render.engine = "CYCLES"
scene.cycles.device = "CPU"
scene.cycles.samples = 24
scene.cycles.use_denoising = True
scene.render.resolution_x, scene.render.resolution_y = W, H
scene.render.film_transparent = False
scene.view_settings.view_transform = "Standard"
world = bpy.data.worlds.new("w")
scene.world = world
world.use_nodes = True
bg = world.node_tree.nodes["Background"]
bg.inputs[0].default_value = (0.78, 0.78, 0.8, 1)
bg.inputs[1].default_value = 1.0 if light == "flat" else 0.55
if light != "flat":
    for rot, e in (((50, 0, -30), 2.2), ((60, 0, 150), 1.0)):
        s = bpy.data.objects.new("sun", bpy.data.lights.new("sun", "SUN"))
        s.data.energy = e
        s.rotation_euler = [math.radians(a) for a in rot]
        scene.collection.objects.link(s)

cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
scene.collection.objects.link(cam)
scene.camera = cam
cam.data.type = "ORTHO"
cam.data.ortho_scale = size * max(W, H) / H if W > H else size
D = 10.0
dirs = {"front": (0, -1), "back": (0, 1), "side": (1, 0), "rside": (-1, 0), "three": (0.6, -0.8)}
for v in views:
    dx, dy = dirs[v]
    cam.location = (c.x + dx * D, c.y + dy * D, c.z)
    cam.rotation_euler = (math.radians(90), 0, math.atan2(dx, -dy))
    scene.render.filepath = f"{out}_{v}.png"
    bpy.ops.render.render(write_still=True)
    print("wrote", scene.render.filepath)

oj = arg("--ortho-json")
if oj:
    # front view: image x -> world X, image y (down) -> world Z
    scale = cam.data.ortho_scale
    px = scale / max(W, H)
    json.dump({"W": W, "H": H, "cx": c.x, "cz": c.z, "m_per_px": px, "bbox_lo": list(lo), "bbox_hi": list(hi)},
              open(oj, "w"), indent=1)
