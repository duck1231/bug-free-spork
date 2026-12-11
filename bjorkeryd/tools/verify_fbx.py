import sys
import bpy
src = sys.argv[sys.argv.index("--") + 1]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=src)
arms = [o for o in bpy.data.objects if o.type == "ARMATURE"]
meshes = [o for o in bpy.data.objects if o.type == "MESH"]
a = arms[0]
print("armature:", a.name, "scale", tuple(round(v, 3) for v in a.scale), "bones", len(a.data.bones), "roots", [b.name for b in a.data.bones if not b.parent])
m = meshes[0]
bpy.context.view_layer.update()
zs = [(m.matrix_world @ v.co).z for v in m.data.vertices]
print("mesh:", m.name, "verts", len(m.data.vertices), "height_m", round(max(zs) - min(zs), 3), "groups", len(m.vertex_groups))
print("images:", [(i.name, i.size[0], i.size[1], i.packed_file is not None) for i in bpy.data.images])
print("actions:", sorted(x.name for x in bpy.data.actions))
# evaluate the sit action: hips world height should drop to ~0.5 m
act = [x for x in bpy.data.actions if x.name.endswith("sit")][0]
a.animation_data.action = act
bpy.context.scene.frame_set(int(act.frame_range[0]) + 5)
pb = a.pose.bones["hips"]
print("sit hips z:", round((a.matrix_world @ pb.head).z, 3), "range", tuple(act.frame_range))
act = [x for x in bpy.data.actions if x.name.endswith("idle")][0]
a.animation_data.action = act
bpy.context.scene.frame_set(1)
print("idle hips z:", round((a.matrix_world @ a.pose.bones["hips"].head).z, 3))
