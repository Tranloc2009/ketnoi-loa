"""SYNCBEAT 3D — Luxury Studio Showroom Master Builder (Blender 5.3 + Cycles OptiX).

Assembles:
  - Architectural dark honed stone floor (MAT_STUDIO_DARK_STONE)
  - Matte graphite rear acoustic wall & shadow reveal framing
  - Architectural vertical dark walnut wood slats (left/right wings + side returns, MAT_STUDIO_WOOD)
  - Turned matte-black brushed-metal speaker pedestals with champagne-gold bevel rim & rubber contact pad
  - Linked/appended real Sony SRS-XP500 & Bose SoundLink Flex SE masters for true-scale hero studio lighting
  - All 8 Section-10 inspection cameras (CAM_01_MAIN_STAGE .. CAM_08_MATERIAL_DETAIL)

Outputs:
  - assets/blender/SYNCBEAT_Studio_Master.blend
  - public/models/studio/syncbeat-studio.glb
  - public/models/studio/speaker-pedestal.glb
  - assets/renders/studio/studio_main_1920x1080.png
  - public/assets/iphone-pair.png, iphone-sony.png, iphone-bose.png
"""
from __future__ import annotations

import math
import os
import bpy
import bmesh
from mathutils import Vector, Matrix, Euler

ROOT = r"c:\Users\Loc\Downloads\ketnoi-loa"
TEX_STUDIO = os.path.join(ROOT, "assets", "textures", "studio")
TEX_SPEAKER = os.path.join(ROOT, "assets", "textures", "speakers")
BLEND_DIR = os.path.join(ROOT, "assets", "blender")
STUDIO_BLEND = os.path.join(BLEND_DIR, "SYNCBEAT_Studio_Master.blend")
SONY_BLEND = os.path.join(BLEND_DIR, "Sony_XP500_Master.blend")
BOSE_BLEND = os.path.join(BLEND_DIR, "Bose_Flex_SE_Master.blend")
GLB_STUDIO_DIR = os.path.join(ROOT, "public", "models", "studio")
RENDER_DIR = os.path.join(ROOT, "assets", "renders", "studio")
IPHONE_ASSET_DIR = os.path.join(ROOT, "public", "assets")

os.makedirs(GLB_STUDIO_DIR, exist_ok=True)
os.makedirs(RENDER_DIR, exist_ok=True)
os.makedirs(IPHONE_ASSET_DIR, exist_ok=True)


def clear_scene() -> None:
    scene = bpy.context.scene
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    for col in list(bpy.data.collections):
        bpy.data.collections.remove(col)
    try:
        bpy.data.orphans_purge(do_local_ids=True, do_linked_ids=True, do_recursive=True)
    except Exception:
        pass
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0


def get_col(name: str):
    col = bpy.data.collections.get(name)
    if col is None:
        col = bpy.data.collections.new(name)
        bpy.context.scene.collection.children.link(col)
    return col


def link_to_col(obj, col) -> None:
    for c in list(obj.users_collection):
        c.objects.unlink(obj)
    col.objects.link(obj)


def set_smooth(mesh) -> None:
    mesh.polygons.foreach_set("use_smooth", [True] * len(mesh.polygons))
    mesh.update()


def get_bsdf(mat):
    return next(n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")


def load_img(folder: str, filename: str, colorspace: str = "sRGB"):
    path = os.path.join(folder, filename)
    img = bpy.data.images.load(path, check_existing=True)
    try:
        img.colorspace_settings.name = colorspace
    except Exception:
        pass
    try:
        img.pack()
    except Exception:
        pass
    return img


def make_studio_materials() -> dict[str, bpy.types.Material]:
    mats: dict[str, bpy.types.Material] = {}

    def new_mat(name: str):
        mat = bpy.data.materials.new(name=name)
        mat.use_nodes = True
        return mat

    # 1. MAT_STUDIO_DARK_STONE — Honed dark slate/concrete showroom floor with subtle grazing reflection
    m_stone = new_mat("MAT_STUDIO_DARK_STONE")
    nt = m_stone.node_tree
    bsdf = get_bsdf(m_stone)
    bsdf.inputs["Metallic"].default_value = 0.06
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.52

    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (4.5, 4.5, 1.0)
    nt.links.new(tc.outputs["UV"], mp.inputs["Vector"])

    ta = nt.nodes.new("ShaderNodeTexImage")
    ta.image = load_img(TEX_STUDIO, "studio_stone_albedo.png", "sRGB")
    nt.links.new(mp.outputs["Vector"], ta.inputs["Vector"])
    nt.links.new(ta.outputs["Color"], bsdf.inputs["Base Color"])

    tr = nt.nodes.new("ShaderNodeTexImage")
    tr.image = load_img(TEX_STUDIO, "studio_stone_roughness.png", "Non-Color")
    nt.links.new(mp.outputs["Vector"], tr.inputs["Vector"])
    nt.links.new(tr.outputs["Color"], bsdf.inputs["Roughness"])

    tn = nt.nodes.new("ShaderNodeTexImage")
    tn.image = load_img(TEX_STUDIO, "studio_stone_normal.png", "Non-Color")
    nm = nt.nodes.new("ShaderNodeNormalMap")
    nm.inputs["Strength"].default_value = 0.45
    nt.links.new(mp.outputs["Vector"], tn.inputs["Vector"])
    nt.links.new(tn.outputs["Color"], nm.inputs["Color"])
    nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
    mats["stone"] = m_stone

    # 2. MAT_STUDIO_WOOD — Architectural vertical dark walnut acoustic slats
    m_wood = new_mat("MAT_STUDIO_WOOD")
    nt = m_wood.node_tree
    bsdf = get_bsdf(m_wood)
    bsdf.inputs["Metallic"].default_value = 0.02
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.46

    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (1.2, 2.2, 1.0)
    nt.links.new(tc.outputs["UV"], mp.inputs["Vector"])

    ta = nt.nodes.new("ShaderNodeTexImage")
    ta.image = load_img(TEX_STUDIO, "studio_walnut_albedo.png", "sRGB")
    nt.links.new(mp.outputs["Vector"], ta.inputs["Vector"])
    nt.links.new(ta.outputs["Color"], bsdf.inputs["Base Color"])

    tr = nt.nodes.new("ShaderNodeTexImage")
    tr.image = load_img(TEX_STUDIO, "studio_walnut_roughness.png", "Non-Color")
    nt.links.new(mp.outputs["Vector"], tr.inputs["Vector"])
    nt.links.new(tr.outputs["Color"], bsdf.inputs["Roughness"])

    tn = nt.nodes.new("ShaderNodeTexImage")
    tn.image = load_img(TEX_STUDIO, "studio_walnut_normal.png", "Non-Color")
    nm = nt.nodes.new("ShaderNodeNormalMap")
    nm.inputs["Strength"].default_value = 0.55
    nt.links.new(mp.outputs["Vector"], tn.inputs["Vector"])
    nt.links.new(tn.outputs["Color"], nm.inputs["Color"])
    nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
    mats["wood"] = m_wood

    # 3. MAT_STUDIO_GRAPHITE_WALL — Matte charcoal acoustic backdrop wall
    m_wall = new_mat("MAT_STUDIO_GRAPHITE_WALL")
    bsdf = get_bsdf(m_wall)
    bsdf.inputs["Base Color"].default_value = (0.017, 0.017, 0.019, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.04
    bsdf.inputs["Roughness"].default_value = 0.78
    mats["wall"] = m_wall

    # 4. MAT_STUDIO_FELT_BACKING — Deep light-trapping dark acoustic felt behind wood slats
    m_felt = new_mat("MAT_STUDIO_FELT_BACKING")
    bsdf = get_bsdf(m_felt)
    bsdf.inputs["Base Color"].default_value = (0.008, 0.008, 0.009, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.94
    mats["felt"] = m_felt

    # 5. MAT_STUDIO_BRUSHED_METAL — Turned dark anodized aluminum/steel pedestal drum
    m_met = new_mat("MAT_STUDIO_BRUSHED_METAL")
    bsdf = get_bsdf(m_met)
    bsdf.inputs["Base Color"].default_value = (0.022, 0.023, 0.026, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.78
    bsdf.inputs["Roughness"].default_value = 0.30
    mats["brushed_metal"] = m_met

    # 6. MAT_STUDIO_AMBER_TRIM — Precision champagne-gold brushed bevel ring on pedestals
    m_gold = new_mat("MAT_STUDIO_AMBER_TRIM")
    bsdf = get_bsdf(m_gold)
    bsdf.inputs["Base Color"].default_value = (0.85, 0.58, 0.24, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.96
    bsdf.inputs["Roughness"].default_value = 0.20
    mats["amber_trim"] = m_gold

    # 7. MAT_PEDESTAL_RUBBER — Non-slip matte rubber top contact cushion
    m_rub = new_mat("MAT_PEDESTAL_RUBBER")
    bsdf = get_bsdf(m_rub)
    bsdf.inputs["Base Color"].default_value = (0.014, 0.015, 0.017, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.02
    bsdf.inputs["Roughness"].default_value = 0.82
    mats["ped_rubber"] = m_rub

    # 8. MAT_STUDIO_WAVE_AMBER — Subtle glowing amber visualizer bars for studio Cycles hero preview
    m_wav = new_mat("MAT_STUDIO_WAVE_AMBER")
    bsdf = get_bsdf(m_wav)
    bsdf.inputs["Base Color"].default_value = (1.0, 0.55, 0.14, 1.0)
    if "Emission Color" in bsdf.inputs:
        bsdf.inputs["Emission Color"].default_value = (1.0, 0.48, 0.08, 1.0)
        bsdf.inputs["Emission Strength"].default_value = 4.5
    mats["wave_amber"] = m_wav

    return mats


def build_pedestal_mesh(name: str, radius: float, height: float, col, mats) -> bpy.types.Object:
    """Build a luxury turned matte-black cylindrical speaker pedestal with:
    - 4 mm recessed floor shadow toe-kick for authentic grounded contact shadow
    - Smoothly chamfered brushed dark metal body
    - Precision champagne-gold anodized top bevel ring
    - Flush matte non-slip rubber top contact pad strictly finishing at z = height!
    """
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new("UVMap")
    n_seg = 96

    # Lathe profile (r, z, mat_idx): 0=brushed_metal, 1=amber_trim, 2=ped_rubber
    profile = [
        (radius * 0.94, 0.000, 0),            # bottom recessed contact base
        (radius * 0.955, 0.004, 0),           # shadow reveal undercut
        (radius * 1.008, 0.007, 0),           # lower skirt flare bevel
        (radius * 1.004, height - 0.007, 0),  # turned cylindrical drum wall
        (radius * 1.000, height - 0.0045, 1), # gold trim lower seam
        (radius * 1.002, height - 0.0018, 1), # gold champagne chamfer peak!
        (radius * 0.992, height + 0.0002, 1), # gold trim upper bevel lip
        (radius * 0.985, height - 0.0004, 0), # recessed inner channel
        (radius * 0.960, height - 0.0002, 2), # non-slip rubber deck outer edge
        (radius * 0.450, height,          2), # rubber deck inner ring
    ]
    rings = []
    for r_val, z_val, _ in profile:
        rings.append([
            bm.verts.new((r_val * math.cos(2 * math.pi * i / n_seg),
                          r_val * math.sin(2 * math.pi * i / n_seg),
                          z_val))
            for i in range(n_seg)
        ])

    for r_i in range(len(rings) - 1):
        mat_id = profile[r_i + 1][2] if profile[r_i][2] != profile[r_i + 1][2] else profile[r_i][2]
        if r_i in (4, 5):
            mat_id = 1
        elif r_i >= 8:
            mat_id = 2
        elif r_i <= 3:
            mat_id = 0
        for i in range(n_seg):
            j = (i + 1) % n_seg
            f = bm.faces.new((rings[r_i][i], rings[r_i][j], rings[r_i + 1][j], rings[r_i + 1][i]))
            f.material_index = mat_id
            for loop in f.loops:
                loop[uv].uv = (i / n_seg * 2.0, r_i / len(rings))

    # Cap top rubber center & bottom base cleanly
    ctr_top = bm.verts.new((0.0, 0.0, height))
    for i in range(n_seg):
        j = (i + 1) % n_seg
        f = bm.faces.new((rings[-1][i], rings[-1][j], ctr_top))
        f.material_index = 2
        for loop in f.loops:
            loop[uv].uv = (0.5, 0.5)
    ctr_bot = bm.verts.new((0.0, 0.0, 0.0))
    for i in range(n_seg):
        j = (i + 1) % n_seg
        f = bm.faces.new((rings[0][j], rings[0][i], ctr_bot))
        f.material_index = 0
        for loop in f.loops:
            loop[uv].uv = (0.5, 0.5)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    set_smooth(mesh)

    obj = bpy.data.objects.new(name, mesh)
    obj.data.materials.append(mats["brushed_metal"])
    obj.data.materials.append(mats["amber_trim"])
    obj.data.materials.append(mats["ped_rubber"])
    link_to_col(obj, col)
    return obj


def build_studio_environment(col, mats) -> list[bpy.types.Object]:
    """Build luxury audio showroom architecture matching refs/01-stage.png:
    - Honed dark stone floor
    - Graphite rear acoustic feature wall with subtle recessed center panel
    - Left & right vertical dark walnut slatted acoustic wing walls + rear-edge wood fins
    """
    objs = []

    # 1. STUDIO_FLOOR (6.0 m wide x 4.5 m deep, centered around stage)
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new("UVMap")
    v0 = bm.verts.new((-3.2, -2.4, 0.0))
    v1 = bm.verts.new(( 3.2, -2.4, 0.0))
    v2 = bm.verts.new(( 3.2,  1.2, 0.0))
    v3 = bm.verts.new((-3.2,  1.2, 0.0))
    f = bm.faces.new((v0, v1, v2, v3))
    for loop, uv_c in zip(f.loops, [(0, 0), (1, 0), (1, 1), (0, 1)]):
        loop[uv].uv = uv_c
    m_fl = bpy.data.meshes.new("STUDIO_FLOOR")
    bm.to_mesh(m_fl)
    bm.free()
    fl_obj = bpy.data.objects.new("STUDIO_FLOOR", m_fl)
    fl_obj.data.materials.append(mats["stone"])
    link_to_col(fl_obj, col)
    objs.append(fl_obj)

    # 2. STUDIO_BACK_WALL — Matte graphite acoustic rear wall with subtle shadow baseboard reveal
    bm_w = bmesh.new()
    uv_w = bm_w.loops.layers.uv.new("UVMap")
    bmesh.ops.create_cube(
        bm_w, size=1.0,
        matrix=Matrix.Translation((0.0, 0.88, 1.15)) @ Matrix.Diagonal((5.6, 0.08, 2.30, 1.0)),
    )
    # Recessed dark felt acoustic backing panels on left & right wings (behind wood slats!)
    for side in (-1.0, 1.0):
        # Rear flanking felt strips
        g = bmesh.ops.create_cube(
            bm_w, size=1.0,
            matrix=Matrix.Translation((side * 1.48, 0.83, 1.15)) @ Matrix.Diagonal((1.65, 0.02, 2.30, 1.0)),
        )
        for v in g["verts"]:
            for fc in v.link_faces:
                fc.material_index = 1
        # Angled architectural side wing felt panels strictly BEHIND the wood slats
        g2 = bmesh.ops.create_cube(
            bm_w, size=1.0,
            matrix=Matrix.Translation((side * 1.02, 0.02, 1.15))
            @ Matrix.Rotation(math.radians(-side * 10.0), 4, "Z")
            @ Matrix.Diagonal((0.04, 2.10, 2.30, 1.0)),
        )
        for v in g2["verts"]:
            for fc in v.link_faces:
                fc.material_index = 1

    for fc in bm_w.faces:
        for lp in fc.loops:
            lp[uv_w].uv = (lp.vert.co.x * 0.5 + 0.5, lp.vert.co.z * 0.5)
    bmesh.ops.recalc_face_normals(bm_w, faces=bm_w.faces)
    m_w = bpy.data.meshes.new("STUDIO_BACK_WALL")
    bm_w.to_mesh(m_w)
    bm_w.free()
    w_obj = bpy.data.objects.new("STUDIO_BACK_WALL", m_w)
    w_obj.data.materials.append(mats["wall"])
    w_obj.data.materials.append(mats["felt"])
    link_to_col(w_obj, col)
    objs.append(w_obj)

    # 3. STUDIO_WOOD_SLATS — Architectural bevelled vertical walnut timber slats flanking BOTH sides
    #    (single clean batched mesh with per-slat UV offset for organic wood grain variation & 1 draw call!)
    bm_s = bmesh.new()
    uv_s = bm_s.loops.layers.uv.new("UVMap")
    slat_w = 0.036
    slat_d = 0.052
    slat_h = 2.25
    pitch = 0.064

    def add_slat(pos: Vector, rot_z: float, seed_u: float):
        prev_faces = set(bm_s.faces)
        mat_x = Matrix.Translation(pos) @ Matrix.Rotation(rot_z, 4, "Z") @ Matrix.Diagonal((slat_w, slat_d, slat_h, 1.0))
        res = bmesh.ops.create_cube(bm_s, size=1.0, matrix=mat_x)
        edges = list({e for v in res["verts"] for e in v.link_edges})
        bmesh.ops.bevel(bm_s, geom=edges, offset=0.0028, segments=2, affect="EDGES", clamp_overlap=True)
        for f in bm_s.faces:
            if f not in prev_faces:
                for lp in f.loops:
                    lp[uv_s].uv = ((lp.vert.co.x + lp.vert.co.y) * 2.5 + seed_u, lp.vert.co.z * 0.65 + seed_u * 0.3)

    # Left & Right architectural wood slat colonnades framing the 16:9 showroom edges like refs/01-stage.png!
    for side in (-1.0, 1.0):
        # 18 slats along angled wing wall (tucked slightly closer to frame both 16:9 edges richly!)
        rot_z = math.radians(-side * 10.0)
        base_x = side * 0.96
        for idx in range(18):
            y_pos = 0.80 - idx * pitch * 1.15
            x_pos = base_x + math.sin(rot_z) * (y_pos - 0.02)
            add_slat(Vector((x_pos, y_pos, slat_h * 0.5)), rot_z + math.pi * 0.5, (idx * 0.173) % 1.0)
        # 6 transition slats along rear wall corners framing the graphite center backdrop
        for idx in range(6):
            x_pos = side * (0.64 + idx * pitch)
            add_slat(Vector((x_pos, 0.805, slat_h * 0.5)), 0.0, ((idx + 11) * 0.211) % 1.0)

    bmesh.ops.recalc_face_normals(bm_s, faces=bm_s.faces)
    m_sl = bpy.data.meshes.new("STUDIO_WOOD_SLATS")
    bm_s.to_mesh(m_sl)
    bm_s.free()
    set_smooth(m_sl)
    sl_obj = bpy.data.objects.new("STUDIO_WOOD_SLATS", m_sl)
    sl_obj.data.materials.append(mats["wood"])
    link_to_col(sl_obj, col)
    objs.append(sl_obj)

    return objs


def append_speaker_collection(blend_path: str, col_name: str, target_parent_name: str, loc: Vector, rot_z: float) -> bpy.types.Object:
    """Append clean speaker meshes from its master .blend into an Empty transform root for hero studio shots."""
    with bpy.data.libraries.load(blend_path, link=False) as (data_from, data_to):
        if col_name in data_from.collections:
            data_to.collections = [col_name]
    appended_col = bpy.data.collections.get(col_name)
    root = bpy.data.objects.new(target_parent_name, None)
    root.location = loc
    root.rotation_euler = (0.0, 0.0, rot_z)
    hero_col = get_col("Hero_Speakers")
    link_to_col(root, hero_col)
    if appended_col:
        for obj in list(appended_col.objects):
            if obj.type == "MESH":
                link_to_col(obj, hero_col)
                obj.parent = root
        bpy.data.collections.remove(appended_col)
    return root


def build_preview_waveform(col, mats) -> bpy.types.Object:
    """Subtle glowing vertical amber acoustic waveform bars strictly for the Cycles hero studio preview
    (in Three.js realtime, this is driven by real PCM/FFT audio data!).
    """
    bm = bmesh.new()
    n_bars = 96
    span_x = 1.65
    for i in range(n_bars):
        u = i / (n_bars - 1)  # 0..1
        x = (u - 0.5) * span_x
        # Natural musical spectral envelope matching refs/01-stage.png!
        env = (
            0.12
            + 0.72 * math.exp(-((u - 0.56) / 0.085) ** 2)
            + 0.34 * math.exp(-((u - 0.74) / 0.095) ** 2)
            + 0.28 * math.exp(-((u - 0.16) / 0.110) ** 2)
            + 0.14 * abs(math.sin(i * 0.73)) * math.exp(-((u - 0.55) / 0.38) ** 2)
        )
        bar_h = 0.012 + env * 0.19
        bmesh.ops.create_cube(
            bm, size=1.0,
            matrix=Matrix.Translation((x, 0.68, 0.365)) @ Matrix.Diagonal((0.0038, 0.0025, bar_h, 1.0)),
        )
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    m = bpy.data.meshes.new("STUDIO_PREVIEW_WAVEFORM")
    bm.to_mesh(m)
    bm.free()
    obj = bpy.data.objects.new("STUDIO_PREVIEW_WAVEFORM", m)
    obj.data.materials.append(mats["wave_amber"])
    link_to_col(obj, col)
    return obj


def setup_studio_lighting_and_cameras() -> dict[str, bpy.types.Object]:
    col = get_col("Studio_Lighting_Cameras")
    scene = bpy.context.scene

    world = bpy.data.worlds.new("SYNCBEAT_Showroom_World")
    scene.world = world
    world.use_nodes = True
    bg = next(n for n in world.node_tree.nodes if n.type == "BACKGROUND")
    bg.inputs["Color"].default_value = (0.012, 0.011, 0.012, 1.0)
    bg.inputs["Strength"].default_value = 0.35

    def add_area(name, loc, target, energy, sx, sy, color):
        ld = bpy.data.lights.new(name, type="AREA")
        ld.energy = energy
        ld.shape = "RECTANGLE"
        ld.size = sx
        ld.size_y = sy
        ld.color = color
        lo = bpy.data.objects.new(name, ld)
        lo.location = loc
        lo.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
        link_to_col(lo, col)
        return lo

    # Hero commercial lighting matching refs/01-stage.png!
    # 1. Large soft warm-neutral key light upper-left (creates dramatic soft diagonal glow on rear wall & Sony silhouette!)
    add_area("Key_Studio_UpperLeft", (-0.95, -0.85, 1.35), (-0.10, 0.0, 0.30), 42.0, 0.95, 1.10, (1.0, 0.94, 0.87))
    # 2. Gentle front fill to reveal grille texture & Bose silicone cleanly
    add_area("Fill_Studio_Front", (0.20, -1.65, 0.55), (0.05, 0.0, 0.26), 14.0, 1.80, 0.85, (0.94, 0.96, 1.0))
    # 3. Warm golden rim light rear-right separating Bose & right edge of Sony
    add_area("Rim_Studio_RearRight", (0.72, 0.55, 0.88), (0.05, -0.05, 0.25), 26.0, 0.50, 0.95, (1.0, 0.72, 0.38))
    # 4. Warm architectural grazing cove uplights on Left & Right walnut wood slats!
    add_area("Accent_Wood_Left", (-0.82, -0.10, 0.86), (-0.98, 0.08, 0.42), 34.0, 0.18, 1.40, (1.0, 0.60, 0.20))
    add_area("Accent_Wood_Right", (0.82, -0.10, 0.86), (0.98, 0.08, 0.42), 34.0, 0.18, 1.40, (1.0, 0.60, 0.20))
    # 5. Subtle floor sheen bounce under Sony/Bose pedestals
    for cname, cloc, cpow in [
        ("Sony_TopCove_Pt", (-0.23, -0.08, 0.578), 0.55),
        ("Sony_BotCove_Pt", (-0.23, -0.08, 0.100), 0.95),
    ]:
        pd = bpy.data.lights.new(cname, type="POINT")
        pd.energy = cpow
        pd.shadow_soft_size = 0.032
        pd.color = (1.0, 0.42, 0.05)
        po = bpy.data.objects.new(cname, pd)
        po.location = cloc
        link_to_col(po, col)

    # All 8 Section-10 Master Cameras!
    def add_cam(name, loc, target, lens=65.0):
        cd = bpy.data.cameras.new(name)
        cd.lens = lens
        cd.clip_start = 0.01
        cd.clip_end = 50.0
        co = bpy.data.objects.new(name, cd)
        co.location = loc
        co.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
        link_to_col(co, col)
        return co

    cams = {
        "main": add_cam("CAM_01_MAIN_STAGE", (0.02, -2.02, 0.38), (0.02, 0.0, 0.305), 48.0),
        "sony_close": add_cam("CAM_02_SONY_CLOSEUP", (-0.23, -1.35, 0.36), (-0.23, 0.0, 0.335), 72.0),
        "bose_close": add_cam("CAM_03_BOSE_CLOSEUP", (0.28, -0.58, 0.19), (0.28, 0.02, 0.155), 72.0),
        "sony_45": add_cam("CAM_04_SONY_45_DEG", (-0.92, -0.98, 0.62), (-0.23, 0.0, 0.33), 62.0),
        "bose_45": add_cam("CAM_05_BOSE_45_DEG", (0.04, -0.45, 0.32), (0.28, 0.02, 0.155), 68.0),
        "top": add_cam("CAM_06_TOP_VIEW", (0.02, -0.50, 1.38), (0.02, 0.0, 0.24), 48.0),
        "rear": add_cam("CAM_07_REAR_VIEW", (0.15, 0.72, 0.45), (-0.05, 0.0, 0.28), 42.0),
        "mat_detail": add_cam("CAM_08_MATERIAL_DETAIL", (-0.42, -0.46, 0.61), (-0.23, -0.08, 0.54), 80.0),
    }
    scene.camera = cams["main"]

    try:
        scene.render.engine = "CYCLES"
        cprefs = bpy.context.preferences.addons["cycles"].preferences
        cprefs.compute_device_type = "OPTIX"
        cprefs.get_devices()
        for dev in cprefs.devices:
            dev.use = (dev.type == "OPTIX")
        scene.cycles.device = "GPU"
        scene.cycles.use_denoising = True
        try:
            scene.cycles.denoiser = "OPTIX"
        except Exception:
            pass
        scene.cycles.use_adaptive_sampling = True
        scene.cycles.samples = 64
    except Exception as exc:
        print(f"[CYCLES] Note: {exc}")

    scene.render.resolution_x = 1920
    scene.render.resolution_y = 1080
    scene.render.image_settings.file_format = "PNG"
    try:
        scene.view_settings.view_transform = "AgX"
        scene.view_settings.look = "AgX - Medium High Contrast"
    except Exception:
        pass
    scene.view_settings.exposure = 0.08

    # Set visible Blender viewport to look through CAM_01_MAIN_STAGE in Material Preview!
    for win in bpy.context.window_manager.windows:
        for area in win.screen.areas:
            if area.type == "VIEW_3D":
                for space in area.spaces:
                    if space.type == "VIEW_3D":
                        space.shading.type = "MATERIAL"
                        space.shading.use_scene_lights = True
                        space.shading.use_scene_world = False
                        space.region_3d.view_perspective = "CAMERA"

    return cams


def export_studio_glbs(env_col, ped_col) -> None:
    # 1. Export syncbeat-studio.glb (architectural floor, graphite wall, dark felt, walnut wood slats)
    bpy.ops.object.select_all(action="DESELECT")
    for obj in env_col.objects:
        if obj.type == "MESH":
            obj.select_set(True)
    studio_glb = os.path.join(GLB_STUDIO_DIR, "syncbeat-studio.glb")
    bpy.ops.export_scene.gltf(
        filepath=studio_glb,
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
        export_image_format="WEBP",
        export_image_quality=86,
        export_yup=True,
    )
    print(f"[EXPORT] syncbeat-studio.glb: {os.path.getsize(studio_glb)//1024} KB")

    # 2. Export clean standalone unit speaker-pedestal.glb (radius=0.25m, height=0.10m centered at origin!)
    unit_col = get_col("_Temp_Unit_Pedestal")
    mats = {
        "brushed_metal": bpy.data.materials["MAT_STUDIO_BRUSHED_METAL"],
        "amber_trim": bpy.data.materials["MAT_STUDIO_AMBER_TRIM"],
        "ped_rubber": bpy.data.materials["MAT_PEDESTAL_RUBBER"],
    }
    unit_ped = build_pedestal_mesh("SPEAKER_PEDESTAL", 0.25, 0.10, unit_col, mats)
    bpy.ops.object.select_all(action="DESELECT")
    unit_ped.select_set(True)
    ped_glb = os.path.join(GLB_STUDIO_DIR, "speaker-pedestal.glb")
    bpy.ops.export_scene.gltf(
        filepath=ped_glb,
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
        export_yup=True,
    )
    print(f"[EXPORT] speaker-pedestal.glb: {os.path.getsize(ped_glb)//1024} KB")
    # Clean temporary unit pedestal
    me = unit_ped.data
    bpy.data.objects.remove(unit_ped, do_unlink=True)
    bpy.data.meshes.remove(me)
    bpy.data.collections.remove(unit_col)


def render_studio_and_iphone_assets(cams: dict[str, bpy.types.Object], sony_root, bose_root, sony_ped, bose_ped) -> None:
    scene = bpy.context.scene

    # 1. Hero 1920x1080 Cycles OptiX studio render (64 samples) for direct comparison vs refs/01-stage.png!
    scene.render.resolution_x = 1920
    scene.render.resolution_y = 1080
    scene.cycles.samples = 64
    scene.camera = cams["main"]
    hero_png = os.path.join(RENDER_DIR, "studio_main_1920x1080.png")
    scene.render.filepath = hero_png
    bpy.ops.render.render(write_still=True)
    print(f"[RENDER] Hero 1080p Studio -> {hero_png}")

    # 2. High-detail portrait renders for iPhone PhoneSync UI (public/assets/iphone-{pair,sony,bose}.png)
    scene.render.resolution_x = 640
    scene.render.resolution_y = 640
    scene.cycles.samples = 32

    # Pair portrait
    cd_p = bpy.data.cameras.new("_Cam_iPhone")
    cd_p.lens = 58.0
    cam_ip = bpy.data.objects.new("_Cam_iPhone", cd_p)
    bpy.context.scene.collection.objects.link(cam_ip)

    def shoot_iphone(fname: str, loc: tuple, target: tuple):
        cam_ip.location = loc
        cam_ip.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
        scene.camera = cam_ip
        out_p = os.path.join(IPHONE_ASSET_DIR, fname)
        scene.render.filepath = out_p
        bpy.ops.render.render(write_still=True)
        print(f"[RENDER] iPhone asset -> {out_p}")

    shoot_iphone("iphone-pair.png", (0.04, -1.42, 0.34), (0.03, 0.0, 0.30))

    # Sony solo
    bose_root.hide_render = True
    for ch in bose_root.children:
        ch.hide_render = True
    bose_ped.hide_render = True
    shoot_iphone("iphone-sony.png", (-0.23, -1.32, 0.34), (-0.23, 0.0, 0.32))

    # Bose solo
    bose_root.hide_render = False
    for ch in bose_root.children:
        ch.hide_render = False
    bose_ped.hide_render = False
    sony_root.hide_render = True
    for ch in sony_root.children:
        ch.hide_render = True
    sony_ped.hide_render = True
    shoot_iphone("iphone-bose.png", (0.28, -0.62, 0.19), (0.28, 0.02, 0.16))

    # Restore visibility & clean temp camera
    sony_root.hide_render = False
    for ch in sony_root.children:
        ch.hide_render = False
    sony_ped.hide_render = False
    bpy.data.objects.remove(cam_ip, do_unlink=True)
    bpy.data.cameras.remove(cd_p)
    scene.camera = cams["main"]
    scene.render.resolution_x = 1920
    scene.render.resolution_y = 1080


def main():
    clear_scene()
    # Save immediately as SYNCBEAT_Studio_Master.blend so Blender can append from Sony & Bose .blend files!
    bpy.ops.wm.save_as_mainfile(filepath=STUDIO_BLEND)
    mats = make_studio_materials()
    env_col = get_col("Studio_Architecture")
    ped_col = get_col("Studio_Pedestals")
    vis_col = get_col("Studio_Preview_Visualizer")

    build_studio_environment(env_col, mats)

    # Pedestals matching refs/01-stage.png:
    # Sony on lower wide plinth (r=0.225m, h=0.052m), Bose on taller refined plinth (r=0.175m, h=0.108m)
    # Physical speaker dimensions are 100% real-world meters (Sony 572mm, Bose 201x90mm)!
    sony_ped = build_pedestal_mesh("PEDESTAL_SONY", 0.225, 0.052, ped_col, mats)
    sony_ped.location = Vector((-0.23, 0.0, 0.0))

    bose_ped = build_pedestal_mesh("PEDESTAL_BOSE", 0.175, 0.108, ped_col, mats)
    bose_ped.location = Vector((0.28, 0.02, 0.0))

    # Append real master Sony & Bose models sitting strictly flush on each pedestal's rubber contact pad!
    sony_root = append_speaker_collection(SONY_BLEND, "Sony_XP500", "HERO_SONY_XP500", Vector((-0.23, 0.0, 0.052)), math.radians(5.0))
    bose_root = append_speaker_collection(BOSE_BLEND, "Bose_Flex_SE", "HERO_BOSE_FLEX_SE", Vector((0.28, 0.02, 0.108)), math.radians(-8.0))

    build_preview_waveform(vis_col, mats)
    cams = setup_studio_lighting_and_cameras()

    bpy.ops.wm.save_as_mainfile(filepath=STUDIO_BLEND)
    print(f"[SAVE] {STUDIO_BLEND}")
    export_studio_glbs(env_col, ped_col)
    render_studio_and_iphone_assets(cams, sony_root, bose_root, sony_ped, bose_ped)
    bpy.ops.wm.save_as_mainfile(filepath=STUDIO_BLEND)
    print("[STUDIO] Phase 4 Studio Master + GLBs + Hero 1080p & iPhone Cycles renders complete!")


if __name__ == "__main__":
    main()
