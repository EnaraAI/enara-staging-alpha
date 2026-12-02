"""Step 3: cleanup of a raw TRELLIS GLB in Blender (headless).

  blender -b -P clean.py -- --in raw.glb --out clean.glb --height 1.66 [--yaw 0] [--tris 50000] [--tex 2048]

One mesh, merged doubles, floaters removed, <= --tris triangles, texture <= --tex px,
real height in metres, Y-up on export, facing glTF +Z (Blender -Y), feet on y = 0,
centred on x/z. --yaw rotates about the vertical axis first if the raw model faces elsewhere.
"""
import math
import sys

import bmesh
import bpy

argv = sys.argv[sys.argv.index("--") + 1:]


def arg(name, default=None):
    return argv[argv.index(name) + 1] if name in argv else default


src, dst = arg("--in"), arg("--out")
height = float(arg("--height", "1.7"))
yaw = float(arg("--yaw", "0"))
target = int(arg("--tris", "50000"))
tex = int(arg("--tex", "2048"))

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
scene = bpy.context.scene
meshes = [o for o in scene.objects if o.type == "MESH"]
bpy.ops.object.select_all(action="DESELECT")
for o in meshes:
    o.select_set(True)
bpy.context.view_layer.objects.active = meshes[0]
bpy.ops.object.parent_clear(type="CLEAR_KEEP_TRANSFORM")
if len(meshes) > 1:
    bpy.ops.object.join()
obj = bpy.context.view_layer.objects.active
for o in list(scene.objects):
    if o is not obj:
        bpy.data.objects.remove(o)
obj.name = obj.data.name = "body"
obj.rotation_euler[2] += math.radians(yaw)
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

# merge doubles + drop small floating islands (< 0.2 % of the vertices and < 4 % of the height)
bm = bmesh.new()
bm.from_mesh(obj.data)
n0 = (len(bm.verts), len(bm.faces))
bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
bm.verts.ensure_lookup_table()
seen, islands = set(), []
for v in bm.verts:
    if v.index in seen:
        continue
    stack, isl = [v], []
    seen.add(v.index)
    while stack:
        a = stack.pop()
        isl.append(a)
        for e in a.link_edges:
            b = e.other_vert(a)
            if b.index not in seen:
                seen.add(b.index)
                stack.append(b)
    islands.append(isl)
def extent(isl):
    zs_ = [v.co.z for v in isl]
    xs_ = [v.co.x for v in isl]
    ys_ = [v.co.y for v in isl]
    return max(max(xs_) - min(xs_), max(ys_) - min(ys_), max(zs_) - min(zs_))


span = max(v.co.z for v in bm.verts) - min(v.co.z for v in bm.verts)
small = [v for isl in islands if len(isl) < 0.002 * len(bm.verts) and extent(isl) < 0.04 * span for v in isl]
bmesh.ops.delete(bm, geom=small, context="VERTS")
bm.to_mesh(obj.data)
bm.free()
tris = sum(len(p.vertices) - 2 for p in obj.data.polygons)
print(f"raw: {n0[0]} verts {n0[1]} faces; {len(islands)} islands, removed {len(small)} verts in small ones; {tris} tris")

if tris > target:
    m = obj.modifiers.new("dec", "DECIMATE")
    m.ratio = target / tris
    m.use_collapse_triangulate = True
    bpy.ops.object.modifier_apply(modifier=m.name)
tris = sum(len(p.vertices) - 2 for p in obj.data.polygons)

xs = [v.co.x for v in obj.data.vertices]
ys = [v.co.y for v in obj.data.vertices]
zs = [v.co.z for v in obj.data.vertices]
s = height / (max(zs) - min(zs))
obj.scale = (s, s, s)
obj.location = (-(max(xs) + min(xs)) / 2 * s, -(max(ys) + min(ys)) / 2 * s, -min(zs) * s)
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

# smooth shading: flat faces would be exported as a triangle soup (vertices split per face)
for p in obj.data.polygons:
    p.use_smooth = True
for img in bpy.data.images:
    if img.size[0] > tex or img.size[1] > tex:
        print(f"texture {img.name} {img.size[0]}x{img.size[1]} -> {tex}")
        img.scale(tex, tex)
for mat in bpy.data.materials:
    if mat.use_nodes:
        for n in mat.node_tree.nodes:
            if n.type == "BSDF_PRINCIPLED":
                n.inputs["Metallic"].default_value = 0.0
                n.inputs["Roughness"].default_value = 0.85
bpy.ops.export_scene.gltf(filepath=dst, export_format="GLB", export_yup=True, export_apply=True, export_image_format="JPEG",
                          export_jpeg_quality=92)
print(f"clean: {len(obj.data.vertices)} verts, {tris} tris, scale x{s:.3f}, height {height} m -> {dst}")
