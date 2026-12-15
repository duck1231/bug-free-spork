"""Rig + animate a T-pose Johan FBX (AI-generated, unrigged) and export a skinned GLB.

usage: python rig_export.py -- IN.fbx OUT.glb [THUMB.png]
Result (glTF, Y up): 1.80 m tall, feet at y=0, facing +Z, animations:
idle, walk, run, sit, dance, spin, pose, lie.
"""
import math
import sys

import bpy
from mathutils import Matrix, Quaternion, Vector

args = sys.argv[sys.argv.index("--") + 1:]
src, dst = args[0], args[1]
thumb = args[2] if len(args) > 2 else None

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=src)
bpy.context.scene.render.fps = 30  # after the import (it sets the file's rate); key_pose() keys at 30 fps
bpy.context.scene.render.fps_base = 1.0
ob = [o for o in bpy.data.objects if o.type == "MESH"][0]
for o in list(bpy.data.objects):
    if o is not ob:
        bpy.data.objects.remove(o)
ob.name = "Johan"
me = ob.data
me.transform(ob.matrix_world)
ob.matrix_world = Matrix.Identity(4)
me.transform(Matrix.Rotation(math.radians(-90), 4, "Z"))  # front -> -Y (glTF +Z)
vs = me.vertices
zmin = min(v.co.z for v in vs)
zmax = max(v.co.z for v in vs)
s = 1.80 / (zmax - zmin)
cx = sum(v.co.x for v in vs) / len(vs)
cy = sum(v.co.y for v in vs) / len(vs)
me.transform(Matrix.Scale(s, 4) @ Matrix.Translation((-cx, -cy, -zmin)))
me.update()

# ---------------------------------------------------------------- material
for m in me.materials:
    if not m or not m.node_tree:
        continue
    for n in m.node_tree.nodes:
        if n.type == "BSDF_PRINCIPLED":
            n.inputs["Roughness"].default_value = 0.78
            n.inputs["Metallic"].default_value = 0.0
            if "Specular IOR Level" in n.inputs:
                n.inputs["Specular IOR Level"].default_value = 0.35
        if n.type == "TEX_IMAGE" and n.image and n.image.size[0] > 1024:
            n.image.scale(1024, 1024)
        if n.type == "NORMAL_MAP":
            n.inputs["Strength"].default_value = 0.8
for im in list(bpy.data.images):  # drop textures nothing uses (e.g. the unused 3rd map)
    if im.users == 0:
        bpy.data.images.remove(im)

# ----------------------------------------------------------------- skeleton
J = {  # joint positions (Blender: X = character's left, -Y = forward, Z up)
    "hips": (0, 0.01, 0.92), "spine": (0, 0.01, 1.05), "chest": (0, 0.01, 1.22), "neck": (0, 0.01, 1.47),
    "head": (0, 0.0, 1.56), "top": (0, 0.0, 1.80),
}
BONES = [  # name, head, tail, parent
    ("hips", J["hips"], J["spine"], None),
    ("spine", J["spine"], J["chest"], "hips"),
    ("chest", J["chest"], J["neck"], "spine"),
    ("neck", J["neck"], J["head"], "chest"),
    ("head", J["head"], J["top"], "neck"),
]
for side, sx in (("L", 1), ("R", -1)):
    X = lambda p: (p[0] * sx, p[1], p[2])
    BONES += [
        (f"shoulder.{side}", X((0.05, 0.02, 1.42)), X((0.19, 0.03, 1.42)), "chest"),
        (f"upperarm.{side}", X((0.19, 0.03, 1.42)), X((0.46, 0.03, 1.42)), f"shoulder.{side}"),
        (f"forearm.{side}", X((0.46, 0.03, 1.42)), X((0.68, 0.0, 1.405)), f"upperarm.{side}"),
        (f"hand.{side}", X((0.68, 0.0, 1.405)), X((0.83, -0.03, 1.395)), f"forearm.{side}"),
        (f"thigh.{side}", X((0.10, 0.01, 0.92)), X((0.11, 0.0, 0.50)), "hips"),
        (f"shin.{side}", X((0.11, 0.0, 0.50)), X((0.115, 0.03, 0.10)), f"thigh.{side}"),
        (f"foot.{side}", X((0.115, 0.03, 0.10)), X((0.115, -0.14, 0.03)), f"shin.{side}"),
    ]

arm_data = bpy.data.armatures.new("JohanRig")
rig = bpy.data.objects.new("JohanRig", arm_data)
bpy.context.scene.collection.objects.link(rig)
bpy.context.scene.collection.objects.link(ob) if ob.name not in bpy.context.scene.collection.objects else None
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode="EDIT")
for name, h, t, parent in BONES:
    b = arm_data.edit_bones.new(name)
    b.head, b.tail = h, t
    b.roll = 0
    if parent:
        b.parent = arm_data.edit_bones[parent]
        b.use_connect = (Vector(h) - arm_data.edit_bones[parent].tail).length < 1e-4
bpy.ops.object.mode_set(mode="OBJECT")


# ------------------------------------------------------------------ weights
def ss(a, b, x):
    t = max(0.0, min(1.0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


def limb(x, cuts, names, blend):
    # weights for a monotonic coordinate: names[0] before cuts[0], names[1] between, ...
    out = {}
    lo = 1.0
    for i, n in enumerate(names):
        hi = ss(cuts[i] - blend, cuts[i] + blend, x) if i < len(cuts) else 0.0
        # amount of "being past joint i-1" minus "being past joint i"
        past_prev = 1.0 if i == 0 else ss(cuts[i - 1] - blend, cuts[i - 1] + blend, x)
        out[n] = max(0.0, past_prev - hi)
    return out


groups = {n: ob.vertex_groups.new(name=n) for n, *_ in BONES}
for v in me.vertices:
    x, y, z = v.co
    side = "L" if x >= 0 else "R"
    ax = abs(x)
    w = {}
    # arms: lateral of the torso, at shoulder height
    arm = ss(0.15, 0.25, ax) * ss(1.24, 1.32, z)
    # legs: below the pelvis
    leg = 1.0 - ss(0.82, 0.98, z)
    if arm > 0:
        for n, k in limb(ax, [0.46, 0.68], [f"upperarm.{side}", f"forearm.{side}", f"hand.{side}"], 0.045).items():
            w[n] = w.get(n, 0) + arm * k
    if leg > 0:
        lw = limb(-z, [-0.50, -0.11], [f"thigh.{side}", f"shin.{side}", f"foot.{side}"], 0.05)
        cross = ss(-0.035, 0.035, x)  # crotch: blend left/right near the centre line
        for n, k in lw.items():
            other = n[:-1] + ("R" if side == "L" else "L")
            mine = cross if side == "L" else 1 - cross
            w[n] = w.get(n, 0) + leg * k * mine
            w[other] = w.get(other, 0) + leg * k * (1 - mine)
    torso = max(0.0, 1 - arm - leg)
    if torso > 0:
        tw = limb(z, [1.06, 1.24, 1.49, 1.58], ["hips", "spine", "chest", "neck", "head"], 0.05)
        # shoulder region rides partly on the clavicle so raised arms don't crush it
        sh = ss(0.08, 0.17, ax) * ss(1.30, 1.40, z) * 0.5
        for n, k in tw.items():
            w[n] = w.get(n, 0) + torso * k * (1 - sh if n == "chest" else 1)
        w[f"shoulder.{side}"] = w.get(f"shoulder.{side}", 0) + torso * tw.get("chest", 0) * sh
    tot = sum(w.values()) or 1
    for n, k in w.items():
        if k / tot > 0.004:
            groups[n].add([v.index], k / tot, "REPLACE")

ob.parent = rig
mod = ob.modifiers.new("Armature", "ARMATURE")
mod.object = rig

# --------------------------------------------------------------- animations
rest = {b.name: b.matrix_local.to_quaternion() for b in arm_data.bones}


def R(axis, deg):
    return Quaternion(Vector({"X": (1, 0, 0), "Y": (0, 1, 0), "Z": (0, 0, 1)}[axis]), math.radians(deg))


def local(bone, delta):
    """delta: rotation in armature-space axes (relative to parent) -> pose-bone local quaternion."""
    r = rest[bone]
    return r.inverted() @ delta @ r


ARMS_DOWN = 72


def base_pose(arms=ARMS_DOWN, elbow=12):
    p = {}
    for side, sx in (("L", 1), ("R", -1)):
        p[f"upperarm.{side}"] = R("Y", sx * arms)
        p[f"forearm.{side}"] = R("Z", -sx * elbow)
    return p


def key_pose(act_name, frames, loop=True, fps=30):
    """frames: list of (time_s, {bone: armature-space delta quat}, hips_offset(x,y,z))"""
    act = bpy.data.actions.new(act_name)
    act.use_fake_user = True
    rig.animation_data_create()
    rig.animation_data.action = act
    pbs = rig.pose.bones
    for pb in pbs:
        pb.rotation_mode = "QUATERNION"
    for t, pose, off in frames:
        f = 1 + round(t * fps)
        for pb in pbs:
            d = pose.get(pb.name, Quaternion())
            pb.rotation_quaternion = local(pb.name, d)
            pb.keyframe_insert("rotation_quaternion", frame=f)
        hb = pbs["hips"]
        # hips location is in bone-local space; hips bone points +Z so local Y = up
        rq = rest["hips"].inverted()
        hb.location = rq @ Vector(off)
        hb.keyframe_insert("location", frame=f)
    for pb in pbs:
        pb.rotation_quaternion = Quaternion()
        pb.location = (0, 0, 0)
    return act


def merge(*ps):
    out = {}
    for p in ps:
        for k, q in p.items():
            out[k] = q @ out[k] if k in out else q
    return out


def walk_pose(phase, amp_leg, amp_arm, knee, bob, lean=0.0):
    c = math.cos(phase * 2 * math.pi)
    sn = math.sin(phase * 2 * math.pi)
    p = {}
    for side, sx, ph in (("L", 1, 0.0), ("R", -1, 0.5)):
        cc = math.cos((phase + ph) * 2 * math.pi)
        sk = math.sin((phase + ph) * 2 * math.pi)
        p[f"thigh.{side}"] = R("X", -amp_leg * cc)
        p[f"shin.{side}"] = R("X", knee * max(0.0, sk) + 4)
        p[f"foot.{side}"] = R("X", -6 * cc)
        p[f"upperarm.{side}"] = R("X", amp_arm * cc) @ R("Y", sx * ARMS_DOWN)
        p[f"forearm.{side}"] = R("Z", -sx * (14 + 10 * max(0.0, -cc)))
    p["spine"] = R("Z", 4 * c) @ R("X", lean)
    p["chest"] = R("Z", -6 * c)
    p["hips"] = R("Z", -5 * c)
    p["head"] = R("Z", 3 * c)
    return p, (0, 0, -bob * abs(math.cos(phase * 2 * math.pi)) + bob * 0.5)


acts = []
# idle: breathing, tiny weight shift
idle = []
for i in range(5):
    t = i * 0.75
    br = math.sin(i / 4 * 2 * math.pi)
    p = merge(base_pose(ARMS_DOWN - 1.5 * br, 12 + 2 * br), {"chest": R("X", -1.5 * br), "head": R("X", 1.0 * br), "spine": R("Z", 1.0 * br)})
    idle.append((t, p, (0.004 * br, 0, 0.003 * br)))
acts.append(key_pose("idle", idle))

walk = []
for i in range(9):
    ph = i / 8
    p, off = walk_pose(ph, 26, 22, 48, 0.035, lean=3)
    walk.append((ph * 1.05, p, off))
acts.append(key_pose("walk", walk))

run = []
for i in range(9):
    ph = i / 8
    p, off = walk_pose(ph, 42, 40, 85, 0.06, lean=12)
    for side, sx in (("L", 1), ("R", -1)):  # bent arms when running
        p[f"forearm.{side}"] = R("Z", -sx * 75)
    run.append((ph * 0.68, p, off))
acts.append(key_pose("run", run))

sit_pose = merge(base_pose(78, 55), {
    "thigh.L": R("X", -88), "thigh.R": R("X", -88), "shin.L": R("X", 88), "shin.R": R("X", 88),
    "foot.L": R("X", -4), "foot.R": R("X", -4), "spine": R("X", -4), "head": R("X", 4),
})
for side, sx in (("L", 1), ("R", -1)):
    sit_pose[f"upperarm.{side}"] = R("X", -25) @ R("Y", sx * 76)
acts.append(key_pose("sit", [(0, sit_pose, (0, 0, 0)), (1.5, merge(sit_pose, {"chest": R("X", -1.5)}), (0, 0, 0)), (3, sit_pose, (0, 0, 0))]))

lie_pose = merge(base_pose(80, 8), {"head": R("X", -8)})
acts.append(key_pose("lie", [(0, lie_pose, (0, 0, 0)), (2, merge(lie_pose, {"chest": R("X", -2)}), (0, 0, 0)), (4, lie_pose, (0, 0, 0))]))

# dance: arm pumps, bounce, head nods (one bar of 4 beats at ~120 bpm = 2 s)
dance = []
for i in range(17):
    t = i / 16 * 2.0
    beat = (t * 2) % 1.0
    b = math.cos(beat * 2 * math.pi)
    side_sw = math.sin(t * math.pi)
    p = {}
    for side, sx, ph in (("L", 1, 0), ("R", -1, math.pi)):
        up = 0.5 + 0.5 * math.sin(t * 2 * math.pi * 2 + ph)
        p[f"upperarm.{side}"] = R("X", -20) @ R("Y", sx * (-55 + 50 * (1 - up)))
        p[f"forearm.{side}"] = R("Z", -sx * (30 + 50 * up))
        p[f"thigh.{side}"] = R("X", -12 * (0.5 - 0.5 * b)) @ R("Y", -sx * 6)
        p[f"shin.{side}"] = R("X", 24 * (0.5 - 0.5 * b))
    p["hips"] = R("Z", 12 * side_sw)
    p["spine"] = R("Y", 6 * side_sw)
    p["chest"] = R("Z", -10 * side_sw)
    p["head"] = R("X", 10 * (0.5 - 0.5 * b)) @ R("Z", 8 * side_sw)
    dance.append((t, p, (0, 0, -0.05 * (0.5 - 0.5 * b))))
acts.append(key_pose("dance", dance))

# spin: arms half out, one knee lifted (body rotation is done in the game)
spin_pose = merge(base_pose(25, 20), {"thigh.R": R("X", -30), "shin.R": R("X", 60), "head": R("X", -6)})
acts.append(key_pose("spin", [(0, spin_pose, (0, 0, 0)), (0.5, merge(spin_pose, {"chest": R("X", -3)}), (0, 0, 0.01)), (1, spin_pose, (0, 0, 0))]))

# pose: "ta-da!" arms up in a V, weight on one leg
pose_p = {}
for side, sx in (("L", 1), ("R", -1)):
    pose_p[f"upperarm.{side}"] = R("X", -10) @ R("Y", -sx * 48)
    pose_p[f"forearm.{side}"] = R("Z", -sx * 8)
pose_p.update({"thigh.L": R("Y", -8) @ R("X", -6), "shin.L": R("X", 14), "hips": R("Y", 5), "chest": R("X", -6), "head": R("X", -10) @ R("Z", 6)})
acts.append(key_pose("pose", [(0, pose_p, (0, 0, 0)), (1, merge(pose_p, {"chest": R("X", -2)}), (0, 0, 0.008)), (2, pose_p, (0, 0, 0))]))

# ---- gameplay actions -------------------------------------------------
def arm(sx, fwd, down=ARMS_DOWN, add=0.0):
    """arm hanging down, swung forward by fwd degrees, adducted toward the midline by add"""
    return R("Z", -sx * add) @ R("X", -fwd) @ R("Y", sx * down)

# chop: two-handed overhead axe swing, impact at 0.62 s, loop 1.2 s
def chop_key(fwd, elbow, chest, spine, knee, head, add):
    p = {}
    for side, sx in (("L", 1), ("R", -1)):
        p[f"upperarm.{side}"] = arm(sx, fwd, 72, add)
        p[f"forearm.{side}"] = R("Z", -sx * elbow)
        p[f"thigh.{side}"] = R("X", -knee * 0.5) @ R("Y", -sx * 7)
        p[f"shin.{side}"] = R("X", knee)
    p["chest"] = R("X", chest); p["spine"] = R("X", spine); p["head"] = R("X", head)
    return p
ready = chop_key(48, 30, 8, 2, 6, 4, 18)
up = chop_key(168, 88, -8, -4, 4, -8, 10)
hit = chop_key(38, 6, 26, 10, 24, 10, 20)
acts.append(key_pose("chop", [(0, ready, (0, 0, 0)), (0.5, up, (0, 0, 0.01)), (0.62, hit, (0, 0, -0.06)),
                              (0.82, hit, (0, 0, -0.06)), (1.2, ready, (0, 0, 0))]))

def carry_arms(p, sway=0.0):
    for side, sx in (("L", 1), ("R", -1)):
        p[f"upperarm.{side}"] = arm(sx, 20 + sway, 72, 8)
        p[f"forearm.{side}"] = R("Z", -sx * 72)
    p["chest"] = R("X", -4)
    return p
ci = []
for i in range(5):
    br = math.sin(i / 4 * 2 * math.pi)
    p = carry_arms({"head": R("X", 1.0 * br)}, 1.0 * br)
    ci.append((i * 0.75, p, (0, 0, 0.003 * br)))
acts.append(key_pose("carry_idle", ci))
cw = []
for i in range(9):
    ph = i / 8
    p, off = walk_pose(ph, 24, 0, 46, 0.03, lean=1)
    p = carry_arms(p, 2 * math.sin(ph * 4 * math.pi))
    cw.append((ph * 1.1, p, off))
acts.append(key_pose("carry_walk", cw))

# reach: bend forward to put wood in the fireplace / warm hands
rp = {"chest": R("X", 30), "spine": R("X", 18), "head": R("X", -10)}
for side, sx in (("L", 1), ("R", -1)):
    rp[f"upperarm.{side}"] = arm(sx, 62, 72, 14)
    rp[f"forearm.{side}"] = R("Z", -sx * 18)
    rp[f"thigh.{side}"] = R("X", -16)
    rp[f"shin.{side}"] = R("X", 30)
acts.append(key_pose("reach", [(0, rp, (0, 0, -0.07)), (1, merge(rp, {"chest": R("X", 3)}), (0, 0, -0.08)), (2, rp, (0, 0, -0.07))]))

# cards: sitting at a table, forearms on the table, right hand moving cards
def cards_key(rh):
    p = dict(sit_pose)
    p["chest"] = R("X", 10); p["head"] = R("X", 16)
    for side, sx in (("L", 1), ("R", -1)):
        p[f"upperarm.{side}"] = arm(sx, 20 + (rh if side == "R" else 0), 72, 16)
        p[f"forearm.{side}"] = R("Z", -sx * (70 - (rh * 0.6 if side == "R" else 0)))
    return p
acts.append(key_pose("cards", [(0, cards_key(0), (0, 0, 0)), (0.8, cards_key(14), (0, 0, 0)), (1.3, cards_key(4), (0, 0, 0)), (2.4, cards_key(0), (0, 0, 0))]))

# drive: sitting, hands on the steering wheel
def drive_key(turn):
    p = dict(sit_pose)
    p["chest"] = R("X", -3) @ R("Z", turn * 0.3)
    p["head"] = R("Z", turn * 0.4)
    for side, sx in (("L", 1), ("R", -1)):
        p[f"upperarm.{side}"] = arm(sx, 50 + sx * turn * 0.5, 70, 14)
        p[f"forearm.{side}"] = R("Z", -sx * 38)
    return p
acts.append(key_pose("drive", [(0, drive_key(0), (0, 0, 0)), (1.5, drive_key(4), (0, 0, 0)), (3, drive_key(0), (0, 0, 0))]))

rig.animation_data.action = bpy.data.actions["idle"]
bpy.context.scene.frame_set(1)

# ------------------------------------------------------------------- export
bpy.ops.object.select_all(action="DESELECT")
ob.select_set(True)
rig.select_set(True)
bpy.context.view_layer.objects.active = rig
if dst.lower().endswith(".blend"):  # native Blender file (rig, mesh, all actions, packed textures)
    bpy.ops.file.pack_all()
    bpy.ops.wm.save_as_mainfile(filepath=dst, compress=True)
    print("exported", dst, [a.name for a in bpy.data.actions])
    sys.exit(0)
if dst.lower().endswith(".fbx"):  # Unreal Engine: cm units, single root bone named "root", every action as its own take
    rig.name = "root"
    rig.data.name = "root"
    bpy.ops.export_scene.fbx(
        filepath=dst, use_selection=True, object_types={"ARMATURE", "MESH"},
        apply_scale_options="FBX_SCALE_ALL", apply_unit_scale=True, global_scale=1.0,
        mesh_smooth_type="FACE", add_leaf_bones=False, armature_nodetype="NULL",
        bake_anim=True, bake_anim_use_all_bones=True, bake_anim_use_nla_strips=False,
        bake_anim_use_all_actions=True, bake_anim_force_startend_keying=True, bake_anim_simplify_factor=0.0,
        path_mode="COPY", embed_textures=True,
    )
    print("exported", dst, [a.name for a in bpy.data.actions])
    sys.exit(0)
bpy.ops.export_scene.gltf(
    filepath=dst, export_format="GLB", use_selection=True,
    export_animations=True, export_animation_mode="ACTIONS", export_force_sampling=True,
    export_frame_range=False, export_skins=True, export_all_influences=False,
    export_image_format="JPEG", export_jpeg_quality=82, export_yup=True, export_apply=False,
)
print("exported", dst, [a.name for a in bpy.data.actions])

if thumb:  # outfit card: idle pose, front view, transparent background
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    sc.cycles.samples = 24
    sc.cycles.use_denoising = True
    sc.render.film_transparent = True
    sc.render.resolution_x, sc.render.resolution_y = 300, 420
    w = bpy.data.worlds.new("w")
    sc.world = w
    w.use_nodes = True
    w.node_tree.nodes["Background"].inputs["Strength"].default_value = 1.2
    for name, loc, e in (("k", (1.5, -3, 2.5), 400), ("f", (-2, -2, 1.5), 150)):
        l = bpy.data.objects.new(name, bpy.data.lights.new(name, "AREA"))
        l.data.energy = e
        l.data.size = 2
        l.location = loc
        l.rotation_euler = (Vector((0, 0, 1)) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
        sc.collection.objects.link(l)
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    cam.data.type = "ORTHO"
    cam.data.ortho_scale = 1.95
    cam.location = (0, -4, 0.93)
    cam.rotation_euler = (math.pi / 2, 0, 0)
    sc.collection.objects.link(cam)
    sc.camera = cam
    sc.frame_set(1)
    sc.render.filepath = thumb
    bpy.ops.render.render(write_still=True)
