"""Combine the four rigged Johan outfits into one Blender scene, side by side, each playing its own looping animation.

usage: blender_python make_scene.py -- OUT.blend PREVIEW.png DIR_WITH_OUTFIT_BLENDS
"""
import math
import os
import sys

import bpy
from mathutils import Euler

out, preview, src_dir = sys.argv[sys.argv.index("--") + 1:][:3]
ITEMS = [("Vardag", "vardag", "idle"), ("Arbete", "arbete", "chop"), ("Jacka", "jacka", "walk"), ("Flanell", "flanell", "dance")]

def fcurves_of(act):
    """F-curves of an action, for layered (Blender 4.4+) and legacy actions."""
    found = []
    for layer in getattr(act, "layers", []):
        for strip in layer.strips:
            for bag in getattr(strip, "channelbags", []):
                found += list(bag.fcurves)
    if not found and hasattr(act, "fcurves"):
        found = list(act.fcurves)
    return found

def mat(name, color, rough=0.7, emit=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*color, 1)
    b.inputs["Roughness"].default_value = rough
    if emit:
        b.inputs["Emission Color"].default_value = (*color, 1)
        b.inputs["Emission Strength"].default_value = emit
    return m

bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
sc.name = "Björkeryd – Johan"
sc.render.fps, sc.render.fps_base = 30, 1.0
sc.frame_start, sc.frame_end = 1, 120
label_mat = mat("Namnskylt", (0.06, 0.06, 0.07), 0.5)

for i, (label, key, act_name) in enumerate(ITEMS):
    with bpy.data.libraries.load(os.path.join(src_dir, f"Johan_{key}.blend"), link=False) as (src, dst):
        dst.objects = list(src.objects)
        dst.actions = list(src.actions)
    coll = bpy.data.collections.new(f"Johan {label}")
    sc.collection.children.link(coll)
    rig = mesh = None
    for ob in dst.objects:
        coll.objects.link(ob)
        if ob.type == "ARMATURE":
            rig = ob
        elif ob.type == "MESH":
            mesh = ob
    rig.name = rig.data.name = f"Rig_{label}"
    mesh.name = mesh.data.name = f"Johan_{label}"
    acts = {}
    for a in dst.actions:
        base = a.name.split(".")[0]
        a.name = f"{label}_{base}"
        a.use_fake_user = True  # every action stays in the file, also the ones not playing
        acts[base] = a
    rig.location.x = (i - 1.5) * 1.15
    ad = rig.animation_data or rig.animation_data_create()
    act = acts[act_name]
    ad.action = act
    if hasattr(ad, "action_slot") and ad.action_slot is None and len(getattr(act, "slots", [])):
        ad.action_slot = act.slots[0]
    for fc in fcurves_of(act):  # loop the playing animation
        if not any(m.type == "CYCLES" for m in fc.modifiers):
            fc.modifiers.new("CYCLES")
    cu = bpy.data.curves.new(f"Namn_{label}", "FONT")
    cu.body = f"{label}\n{act_name}"
    cu.align_x = "CENTER"
    cu.size = 0.16
    cu.space_line = 0.9
    cu.materials.append(label_mat)
    t = bpy.data.objects.new(f"Namn_{label}", cu)
    t.location = (rig.location.x, 0, 2.12)
    t.rotation_euler = (math.pi / 2, 0, 0)
    coll.objects.link(t)

# floor, light, world, camera
me = bpy.data.meshes.new("Golv")
me.from_pydata([(-3.4, -2.2, 0), (3.4, -2.2, 0), (3.4, 2.2, 0), (-3.4, 2.2, 0)], [], [(0, 1, 2, 3)])
me.materials.append(mat("Golv", (0.55, 0.52, 0.47), 0.85))
floor = bpy.data.objects.new("Golv", me)
sc.collection.objects.link(floor)
sun = bpy.data.objects.new("Sol", bpy.data.lights.new("Sol", "SUN"))
sun.data.energy = 3.2
sun.data.angle = math.radians(6)
sun.rotation_euler = Euler((math.radians(52), 0, math.radians(-28)))
sc.collection.objects.link(sun)
w = bpy.data.worlds.new("Himmel")
w.use_nodes = True
bg = w.node_tree.nodes["Background"]
bg.inputs["Color"].default_value = (0.62, 0.72, 0.84, 1)
bg.inputs["Strength"].default_value = 0.9
sc.world = w
cam = bpy.data.objects.new("Kamera", bpy.data.cameras.new("Kamera"))
cam.data.lens = 50
cam.location = (0, -7.0, 1.2)
cam.rotation_euler = (math.radians(88), 0, 0)
sc.collection.objects.link(cam)
sc.camera = cam

# open the file in Material Preview, looking at the four from the front
for screen in bpy.data.screens:
    for area in screen.areas:
        for space in area.spaces:
            if space.type == "VIEW_3D":
                space.shading.type = "MATERIAL"
                r3 = space.region_3d
                r3.view_perspective = "PERSP"
                r3.view_location = (0, 0, 1.0)
                r3.view_distance = 7.2
                r3.view_rotation = Euler((math.radians(80), 0, 0)).to_quaternion()
for ob in bpy.data.objects:
    ob.select_set(False)
sc.frame_set(1)

missing = [im.name for im in bpy.data.images if im.packed_file is None and im.source == "FILE"]
print("images not packed:", missing)
bpy.ops.wm.save_as_mainfile(filepath=out, compress=True)
print("saved", out, "objects", len(bpy.data.objects), "actions", len(bpy.data.actions))

# preview render (Cycles CPU)
sc.render.engine = "CYCLES"
sc.cycles.device = "CPU"
sc.cycles.samples = 40
sc.cycles.use_denoising = True
sc.render.resolution_x, sc.render.resolution_y = 1600, 900
sc.frame_set(9)
sc.render.filepath = preview
bpy.ops.render.render(write_still=True)
print("rendered", preview)
