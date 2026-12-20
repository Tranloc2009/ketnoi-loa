"""SYNCBEAT 3D — Modular Isometric Listening Room & Furniture Library (Blender 5.3 + Cycles OptiX).

Builds & exports individual modular furniture GLBs (public/models/furniture/*.glb)
plus the complete isometric cutaway living room (public/models/environment/listening-room.glb)
and saves assets/blender/Listening_Room_Master.blend with Cycles verification render!

Modular Furniture Library (Section 15):
  - sofa.glb (3-seat cream linen sofa + cushions + draped throw blanket)
  - tv-credenza.glb (mid-century walnut media console + framed OLED TV)
  - floor-lamp.glb (brushed dark bronze standing lamp + warm linen drum shade)
  - side-table.glb (round turned walnut side table + amber glass)
  - plant.glb (ceramic pot + layered architectural foliage leaves)
  - curtains.glb (pleated floor-to-ceiling sheer linen drapes)
  - rug.glb (woven cream area rug with subtle stitched border)
  - bed.glb (low-profile upholstered bed with headboard & pillows)
  - desk.glb (walnut studio desk)
  - chair.glb (sculpted acoustic studio lounge/desk chair)
  - cabinet.glb (tall walnut storage cabinet)
  - acoustic-panel.glb (slatted walnut & dark felt broadband absorber panel)
"""
from __future__ import annotations

import math
import os
import bpy
import bmesh
from mathutils import Vector, Matrix, Euler

ROOT = r"c:\Users\Loc\Downloads\ketnoi-loa"
TEX_ROOM = os.path.join(ROOT, "assets", "textures", "room")
TEX_STUDIO = os.path.join(ROOT, "assets", "textures", "studio")
BLEND_DIR = os.path.join(ROOT, "assets", "blender")
ROOM_BLEND = os.path.join(BLEND_DIR, "Listening_Room_Master.blend")
SONY_BLEND = os.path.join(BLEND_DIR, "Sony_XP500_Master.blend")
BOSE_BLEND = os.path.join(BLEND_DIR, "Bose_Flex_SE_Master.blend")
ENV_GLB_DIR = os.path.join(ROOT, "public", "models", "environment")
FURN_GLB_DIR = os.path.join(ROOT, "public", "models", "furniture")
RENDER_DIR = os.path.join(ROOT, "assets", "renders", "room")

for d in (ENV_GLB_DIR, FURN_GLB_DIR, RENDER_DIR):
    os.makedirs(d, exist_ok=True)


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


def make_room_materials() -> dict[str, bpy.types.Material]:
    mats: dict[str, bpy.types.Material] = {}

    def new_mat(name: str):
        mat = bpy.data.materials.new(name=name)
        mat.use_nodes = True
        return mat

    # 1. Honey Oak Hardwood Plank Floor (matching refs/03-room.png)
    m_oak = new_mat("MAT_ROOM_OAK_FLOOR")
    nt = m_oak.node_tree
    bsdf = get_bsdf(m_oak)
    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (2.6, 2.6, 1.0)
    nt.links.new(tc.outputs["UV"], mp.inputs["Vector"])
    ta = nt.nodes.new("ShaderNodeTexImage")
    ta.image = load_img(TEX_ROOM, "room_oak_albedo.png", "sRGB")
    nt.links.new(mp.outputs["Vector"], ta.inputs["Vector"])
    nt.links.new(ta.outputs["Color"], bsdf.inputs["Base Color"])
    tr = nt.nodes.new("ShaderNodeTexImage")
    tr.image = load_img(TEX_ROOM, "room_oak_roughness.png", "Non-Color")
    nt.links.new(mp.outputs["Vector"], tr.inputs["Vector"])
    nt.links.new(tr.outputs["Color"], bsdf.inputs["Roughness"])
    tn = nt.nodes.new("ShaderNodeTexImage")
    tn.image = load_img(TEX_ROOM, "room_oak_normal.png", "Non-Color")
    nm = nt.nodes.new("ShaderNodeNormalMap")
    nm.inputs["Strength"].default_value = 0.65
    nt.links.new(mp.outputs["Vector"], tn.inputs["Vector"])
    nt.links.new(tn.outputs["Color"], nm.inputs["Color"])
    nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
    mats["oak"] = m_oak

    # 2. Rich Warm Walnut (Credenza, Back Wall Slats, Side Table, Desk, Cabinet)
    m_wal = new_mat("MAT_ROOM_WALNUT")
    nt = m_wal.node_tree
    bsdf = get_bsdf(m_wal)
    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (1.5, 1.5, 1.0)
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
    nm.inputs["Strength"].default_value = 0.50
    nt.links.new(mp.outputs["Vector"], tn.inputs["Vector"])
    nt.links.new(tn.outputs["Color"], nm.inputs["Color"])
    nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
    mats["walnut"] = m_wal

    def simple(name, rgb, rough=0.82, metal=0.0, emit_rgb=None, emit_str=0.0):
        m = new_mat(name)
        b = get_bsdf(m)
        b.inputs["Base Color"].default_value = (*rgb, 1.0)
        b.inputs["Roughness"].default_value = rough
        b.inputs["Metallic"].default_value = metal
        if emit_rgb and "Emission Color" in b.inputs:
            b.inputs["Emission Color"].default_value = (*emit_rgb, 1.0)
            b.inputs["Emission Strength"].default_value = emit_str
        return m

    mats["plaster"] = simple("MAT_ROOM_PLASTER", (0.28, 0.25, 0.22), 0.88)
    mats["cutaway"] = simple("MAT_ROOM_CUTAWAY", (0.19, 0.18, 0.17), 0.84)
    mats["linen_cream"] = simple("MAT_ROOM_LINEN_CREAM", (0.64, 0.56, 0.45), 0.90)
    mats["throw_knit"] = simple("MAT_ROOM_THROW_KNIT", (0.50, 0.42, 0.32), 0.94)
    mats["rug"] = simple("MAT_ROOM_RUG", (0.55, 0.47, 0.37), 0.96)
    mats["curtain"] = simple("MAT_ROOM_CURTAIN", (0.68, 0.58, 0.44), 0.86)
    mats["dark_metal"] = simple("MAT_ROOM_DARK_METAL", (0.04, 0.042, 0.046), 0.34, 0.85)
    mats["brass"] = simple("MAT_ROOM_BRASS", (0.72, 0.50, 0.24), 0.26, 0.90)
    mats["ceramic"] = simple("MAT_ROOM_CERAMIC", (0.62, 0.58, 0.52), 0.58)
    mats["foliage"] = simple("MAT_ROOM_FOLIAGE", (0.09, 0.22, 0.07), 0.68)
    mats["lamp_shade"] = simple("MAT_ROOM_LAMP_SHADE", (0.95, 0.82, 0.62), 0.82, 0.0, (1.0, 0.68, 0.30), 2.8)
    mats["cove_led"] = simple("MAT_ROOM_COVE_LED", (1.0, 0.72, 0.32), 0.3, 0.0, (1.0, 0.60, 0.20), 6.0)
    mats["tv_screen"] = simple("MAT_ROOM_TV_SCREEN", (0.28, 0.16, 0.09), 0.15, 0.05, (0.95, 0.52, 0.18), 1.35)
    mats["felt_dark"] = simple("MAT_ROOM_FELT_DARK", (0.03, 0.03, 0.035), 0.95)
    mats["bed_sheet"] = simple("MAT_ROOM_BED_SHEET", (0.72, 0.68, 0.62), 0.88)
    mats["bed_duvet"] = simple("MAT_ROOM_BED_DUVET", (0.34, 0.32, 0.29), 0.92)
    mats["amber_glass"] = simple("MAT_ROOM_AMBER_GLASS", (0.58, 0.30, 0.08), 0.12, 0.10)
    return mats


def add_bevel_box(bm, center: tuple, dims: tuple, bevel: float = 0.015, mat_idx: int = 0, rot_euler=(0, 0, 0)):
    mat_x = (
        Matrix.Translation(center)
        @ Euler(rot_euler, "XYZ").to_matrix().to_4x4()
        @ Matrix.Diagonal((*dims, 1.0))
    )
    prev_f = set(bm.faces)
    res = bmesh.ops.create_cube(bm, size=1.0, matrix=mat_x)
    if bevel > 0:
        edges = list({e for v in res["verts"] for e in v.link_edges})
        bmesh.ops.bevel(bm, geom=edges, offset=bevel, segments=3, affect="EDGES", clamp_overlap=True)
    uv = bm.loops.layers.uv.verify()
    for f in bm.faces:
        if f not in prev_f:
            f.material_index = mat_idx
            for lp in f.loops:
                lp[uv].uv = (lp.vert.co.x + lp.vert.co.y, lp.vert.co.z + lp.vert.co.x * 0.5)


def finish_mesh(bm, name: str, mats_list: list, col) -> bpy.types.Object:
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    set_smooth(me)
    obj = bpy.data.objects.new(name, me)
    for m in mats_list:
        obj.data.materials.append(m)
    link_to_col(obj, col)
    return obj


def export_single_obj_glb(obj: bpy.types.Object, filepath: str) -> None:
    saved_loc = obj.location.copy()
    saved_rot = obj.rotation_euler.copy()
    obj.location = (0.0, 0.0, 0.0)
    obj.rotation_euler = (0.0, 0.0, 0.0)
    bpy.context.view_layer.update()

    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=filepath,
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
        export_image_format="WEBP",
        export_image_quality=82,
        export_yup=True,
    )
    obj.location = saved_loc
    obj.rotation_euler = saved_rot
    bpy.context.view_layer.update()
    print(f"[FURN] Exported {os.path.basename(filepath)} ({os.path.getsize(filepath)//1024} KB)")


def build_modular_furniture(col, mats) -> dict[str, bpy.types.Object]:
    """Build all modular furniture pieces at local origin (pivot bottom-center z=0),
    export each to public/models/furniture/*.glb, then place living-room set cleanly!
    """
    assets: dict[str, bpy.types.Object] = {}

    # 1. SOFA (modern 3-seat cream linen sofa with plump cushions + draped throw blanket, refs/03-room.png!)
    bm = bmesh.new()
    # Low solid upholstered frame base
    add_bevel_box(bm, (0.0, 0.0, 0.18), (2.06, 0.86, 0.24), 0.025, 0)
    # 4 recessed walnut feet
    for sx in (-0.92, 0.92):
        for sy in (-0.34, 0.34):
            bmesh.ops.create_cone(bm, cap_ends=True, segments=14, radius1=0.022, radius2=0.028, depth=0.06,
                                  matrix=Matrix.Translation((sx, sy, 0.03)))
    # Wide sculpted left & right armrests
    add_bevel_box(bm, (-0.94, 0.0, 0.42), (0.19, 0.86, 0.48), 0.032, 0)
    add_bevel_box(bm, ( 0.94, 0.0, 0.42), (0.19, 0.86, 0.48), 0.032, 0)
    # Solid backrest frame
    add_bevel_box(bm, (0.0, -0.34, 0.48), (2.04, 0.19, 0.56), 0.030, 0)
    # 3 plump rounded seat cushions
    for cx in (-0.56, 0.0, 0.56):
        add_bevel_box(bm, (cx, 0.06, 0.36), (0.55, 0.68, 0.15), 0.042, 0)
        # 3 angled plump back cushions
        add_bevel_box(bm, (cx, -0.19, 0.58), (0.54, 0.20, 0.38), 0.048, 0, (math.radians(-12), 0, 0))
    # Soft textured knit throw blanket draped casually over right armrest/seat (matches refs/03-room.png!)
    add_bevel_box(bm, (0.64, 0.12, 0.45), (0.36, 0.64, 0.045), 0.018, 1, (0.04, 0.06, -0.08))
    add_bevel_box(bm, (0.66, 0.42, 0.24), (0.34, 0.055, 0.40), 0.018, 1, (-0.08, 0.04, -0.05))
    sofa = finish_mesh(bm, "FURN_SOFA", [mats["linen_cream"], mats["throw_knit"]], col)
    export_single_obj_glb(sofa, os.path.join(FURN_GLB_DIR, "sofa.glb"))
    assets["sofa"] = sofa

    # 2. TV CREDENZA (sleek walnut media console with 4 bevelled panel fronts + thin legs)
    bm = bmesh.new()
    add_bevel_box(bm, (0.0, 0.0, 0.29), (2.28, 0.44, 0.38), 0.012, 0)
    # 4 recessed door/drawer fronts on -Y face
    for idx in range(4):
        dx = -0.825 + idx * 0.55
        add_bevel_box(bm, (dx, -0.222, 0.29), (0.525, 0.014, 0.34), 0.004, 0)
    # 4 tapered dark metal legs
    for sx in (-1.02, 1.02):
        for sy in (-0.16, 0.16):
            res = bmesh.ops.create_cone(bm, cap_ends=True, segments=14, radius1=0.012, radius2=0.018, depth=0.10,
                                        matrix=Matrix.Translation((sx, sy, 0.05)))
            for v in res["verts"]:
                for f in v.link_faces:
                    f.material_index = 1
    cred = finish_mesh(bm, "FURN_TV_CREDENZA", [mats["walnut"], mats["dark_metal"]], col)
    export_single_obj_glb(cred, os.path.join(FURN_GLB_DIR, "tv-credenza.glb"))
    assets["credenza"] = cred

    # 3. WALL-MOUNTED OLED TV
    bm = bmesh.new()
    add_bevel_box(bm, (0.0, 0.0, 0.43), (1.50, 0.036, 0.85), 0.008, 0)
    add_bevel_box(bm, (0.0, -0.020, 0.43), (1.45, 0.004, 0.80), 0.001, 1)
    tv = finish_mesh(bm, "FURN_OLED_TV", [mats["dark_metal"], mats["tv_screen"]], col)
    export_single_obj_glb(tv, os.path.join(FURN_GLB_DIR, "tv-oled.glb"))
    assets["tv"] = tv

    # 4. FLOOR LAMP (architectural minimalist bronze stem + glowing warm linen shade)
    bm = bmesh.new()
    res_b = bmesh.ops.create_cone(bm, cap_ends=True, segments=32, radius1=0.165, radius2=0.155, depth=0.022,
                                  matrix=Matrix.Translation((0, 0, 0.011)))
    res_s = bmesh.ops.create_cone(bm, cap_ends=True, segments=16, radius1=0.013, radius2=0.012, depth=1.18,
                                  matrix=Matrix.Translation((0, 0, 0.60)))
    for res in (res_b, res_s):
        for v in res["verts"]:
            for f in v.link_faces:
                f.material_index = 0
    # Open hollow glowing drum shade
    res_sh = bmesh.ops.create_cone(bm, cap_ends=False, segments=36, radius1=0.185, radius2=0.165, depth=0.30,
                                   matrix=Matrix.Translation((0, 0, 1.24)))
    for v in res_sh["verts"]:
        for f in v.link_faces:
            f.material_index = 1
    lamp = finish_mesh(bm, "FURN_FLOOR_LAMP", [mats["dark_metal"], mats["lamp_shade"]], col)
    export_single_obj_glb(lamp, os.path.join(FURN_GLB_DIR, "floor-lamp.glb"))
    assets["lamp"] = lamp

    # 5. ROUND WALNUT SIDE TABLE + AMBER TUMBLER (refs/03-room.png right of sofa!)
    bm = bmesh.new()
    res_t = bmesh.ops.create_cone(bm, cap_ends=True, segments=36, radius1=0.24, radius2=0.24, depth=0.028,
                                  matrix=Matrix.Translation((0, 0, 0.46)))
    for v in res_t["verts"]:
        for f in v.link_faces:
            f.material_index = 0
    # 3 splayed tripod Scandinavian walnut legs
    for i in range(3):
        a = math.radians(i * 120.0 + 30.0)
        mat_l = (
            Matrix.Translation((0.12 * math.cos(a), 0.12 * math.sin(a), 0.225))
            @ Matrix.Rotation(a, 4, "Z")
            @ Matrix.Rotation(math.radians(-11.0), 4, "Y")
        )
        res_l = bmesh.ops.create_cone(bm, cap_ends=True, segments=14, radius1=0.014, radius2=0.020, depth=0.46, matrix=mat_l)
        for v in res_l["verts"]:
            for f in v.link_faces:
                f.material_index = 0
    res_g = bmesh.ops.create_cone(bm, cap_ends=True, segments=20, radius1=0.036, radius2=0.040, depth=0.09,
                                  matrix=Matrix.Translation((-0.03, 0.02, 0.52)))
    for v in res_g["verts"]:
        for f in v.link_faces:
            f.material_index = 1
    stbl = finish_mesh(bm, "FURN_SIDE_TABLE", [mats["walnut"], mats["amber_glass"]], col)
    export_single_obj_glb(stbl, os.path.join(FURN_GLB_DIR, "side-table.glb"))
    assets["side_table"] = stbl

    # 6. POTTED PLANT (sculpted ceramic planter + fanned organic foliage leaves)
    bm = bmesh.new()
    res_p = bmesh.ops.create_cone(bm, cap_ends=True, segments=28, radius1=0.088, radius2=0.118, depth=0.18,
                                  matrix=Matrix.Translation((0, 0, 0.09)))
    for v in res_p["verts"]:
        for f in v.link_faces:
            f.material_index = 0
    for i in range(14):
        ang = i * 2.39996  # golden angle phyllotaxis!
        elev = 0.20 + (i % 4) * 0.045
        rad = 0.04 + (i % 3) * 0.045
        lx = math.cos(ang) * rad
        ly = math.sin(ang) * rad
        rot_m = Matrix.Translation((lx, ly, elev)) @ Matrix.Rotation(ang, 4, "Z") @ Matrix.Rotation(math.radians(38 + (i % 3) * 14), 4, "Y")
        res_lf = bmesh.ops.create_uvsphere(bm, u_segments=10, v_segments=6, radius=0.068,
                                           matrix=rot_m @ Matrix.Diagonal((1.4, 0.72, 0.16, 1.0)))
        for v in res_lf["verts"]:
            for f in v.link_faces:
                f.material_index = 1
    plant = finish_mesh(bm, "FURN_PLANT", [mats["ceramic"], mats["foliage"]], col)
    export_single_obj_glb(plant, os.path.join(FURN_GLB_DIR, "plant.glb"))
    assets["plant"] = plant

    # 7. PLEATED LINEN CURTAINS (left sunlit window framing drapes, refs/03-room.png!)
    bm = bmesh.new()
    uv = bm.loops.layers.uv.verify()
    # Two soft pleated curtain panels at y = ±1.42 (local width along Y when hung on left X wall)
    for y_ctr in (-1.36, 1.36):
        n_u, n_v = 28, 12
        grid = []
        for iv in range(n_v):
            tv = iv / (n_v - 1)
            z = 0.02 + tv * 2.34
            row = []
            for iu in range(n_u):
                tu = iu / (n_u - 1)
                y = y_ctr + (tu - 0.5) * 0.62
                pleat = math.sin(tu * math.pi * 9.0) * (0.042 + (1.0 - tv) * 0.015)
                row.append(bm.verts.new((pleat, y, z)))
            grid.append(row)
        for iv in range(n_v - 1):
            for iu in range(n_u - 1):
                f = bm.faces.new((grid[iv][iu], grid[iv][iu + 1], grid[iv + 1][iu + 1], grid[iv + 1][iu]))
                for lp in f.loops:
                    lp[uv].uv = (iu / n_u, iv / n_v)
    curt = finish_mesh(bm, "FURN_CURTAINS", [mats["curtain"]], col)
    export_single_obj_glb(curt, os.path.join(FURN_GLB_DIR, "curtains.glb"))
    assets["curtains"] = curt

    # 8. WOVEN AREA RUG (soft bevelled edge cream rug)
    bm = bmesh.new()
    add_bevel_box(bm, (0.0, 0.0, 0.008), (2.72, 1.88, 0.016), 0.006, 0)
    rug = finish_mesh(bm, "FURN_RUG", [mats["rug"]], col)
    export_single_obj_glb(rug, os.path.join(FURN_GLB_DIR, "rug.glb"))
    assets["rug"] = rug

    # 9. ADDITIONAL MODULAR ASSETS (Section 15: Bed, Desk, Chair, Cabinet, Acoustic Panel)
    # Exported cleanly to public/models/furniture/ so users can customize bedroom/studio layouts!
    tmp_col = get_col("_Temp_Modular_Catalog")

    # Bed (Queen modern platform bed)
    bm = bmesh.new()
    add_bevel_box(bm, (0, 0, 0.14), (1.72, 2.10, 0.22), 0.015, 0)           # walnut frame
    add_bevel_box(bm, (0, 0.98, 0.54), (1.78, 0.12, 0.96), 0.025, 1)        # upholstered headboard
    add_bevel_box(bm, (0, -0.02, 0.34), (1.60, 1.96, 0.22), 0.04, 2)        # mattress
    add_bevel_box(bm, (0, -0.26, 0.38), (1.64, 1.38, 0.22), 0.05, 3)        # folded duvet
    for px in (-0.38, 0.38):
        add_bevel_box(bm, (px, 0.72, 0.50), (0.64, 0.38, 0.14), 0.055, 2, (0.2, 0, 0))
    bed = finish_mesh(bm, "FURN_BED", [mats["walnut"], mats["linen_cream"], mats["bed_sheet"], mats["bed_duvet"]], tmp_col)
    export_single_obj_glb(bed, os.path.join(FURN_GLB_DIR, "bed.glb"))

    # Studio Desk
    bm = bmesh.new()
    add_bevel_box(bm, (0, 0, 0.74), (1.45, 0.72, 0.04), 0.008, 0)
    for sx in (-0.64, 0.64):
        add_bevel_box(bm, (sx, 0, 0.365), (0.04, 0.64, 0.73), 0.005, 1)
    desk = finish_mesh(bm, "FURN_DESK", [mats["walnut"], mats["dark_metal"]], tmp_col)
    export_single_obj_glb(desk, os.path.join(FURN_GLB_DIR, "desk.glb"))

    # Sculpted Chair
    bm = bmesh.new()
    add_bevel_box(bm, (0, 0, 0.45), (0.50, 0.48, 0.07), 0.025, 0)
    add_bevel_box(bm, (0, -0.21, 0.68), (0.48, 0.07, 0.38), 0.025, 0, (-0.12, 0, 0))
    for sx in (-0.20, 0.20):
        for sy in (-0.19, 0.19):
            res_l = bmesh.ops.create_cone(bm, cap_ends=True, segments=12, radius1=0.012, radius2=0.016, depth=0.44,
                                          matrix=Matrix.Translation((sx, sy, 0.22)))
            for v in res_l["verts"]:
                for f in v.link_faces:
                    f.material_index = 1
    chair = finish_mesh(bm, "FURN_CHAIR", [mats["linen_cream"], mats["walnut"]], tmp_col)
    export_single_obj_glb(chair, os.path.join(FURN_GLB_DIR, "chair.glb"))

    # Storage Cabinet
    bm = bmesh.new()
    add_bevel_box(bm, (0, 0, 0.78), (0.86, 0.42, 1.42), 0.012, 0)
    for sx in (-0.36, 0.36):
        for sy in (-0.16, 0.16):
            res_l = bmesh.ops.create_cone(bm, cap_ends=True, segments=12, radius1=0.014, radius2=0.018, depth=0.08,
                                          matrix=Matrix.Translation((sx, sy, 0.04)))
            for v in res_l["verts"]:
                for f in v.link_faces:
                    f.material_index = 1
    cab = finish_mesh(bm, "FURN_CABINET", [mats["walnut"], mats["dark_metal"]], tmp_col)
    export_single_obj_glb(cab, os.path.join(FURN_GLB_DIR, "cabinet.glb"))

    # Wall Broadband Acoustic Slatted Absorber Panel
    bm = bmesh.new()
    add_bevel_box(bm, (0, 0, 0.60), (0.60, 0.032, 1.20), 0.004, 1)
    for i in range(9):
        sx = -0.26 + i * 0.065
        add_bevel_box(bm, (sx, -0.022, 0.60), (0.036, 0.022, 1.18), 0.003, 0)
    apanel = finish_mesh(bm, "FURN_ACOUSTIC_PANEL", [mats["walnut"], mats["felt_dark"]], tmp_col)
    export_single_obj_glb(apanel, os.path.join(FURN_GLB_DIR, "acoustic-panel.glb"))

    # Hide catalog-only extras from living room render (they live cleanly in furniture/*.glb!)
    for extra in (bed, desk, chair, cab, apanel):
        extra.hide_viewport = True
        extra.hide_render = True

    return assets


def build_cutaway_room_shell(col, mats) -> list[bpy.types.Object]:
    """Build isometric architectural cutaway living room shell matching refs/03-room.png:
    - Width 4.2m (X: -2.1..+2.1), Depth 3.8m (Y: -1.9..+1.9, back wall at +1.9, camera at -Y!)
    - Height 2.45m, thick 0.14m cutaway walls, warm walnut slatted rear accent wall + hidden top LED cove,
      left sunlit floor-to-ceiling window with dark mullions, right gallery art wall!
    """
    objs = []
    rw, rd, rh, wt = 4.2, 3.8, 2.45, 0.14

    # 1. Hardwood floor slab (top strictly at z = 0.000!)
    bm = bmesh.new()
    uv = bm.loops.layers.uv.verify()
    res = bmesh.ops.create_cube(bm, size=1.0, matrix=Matrix.Translation((0, 0, -0.06)) @ Matrix.Diagonal((rw + wt * 2, rd + wt * 2, 0.12, 1.0)))
    for f in bm.faces:
        if f.normal.z > 0.5:
            f.material_index = 0  # oak hardwood top
            for lp in f.loops:
                lp[uv].uv = (lp.vert.co.x / 2.4 + 0.5, lp.vert.co.y / 2.4 + 0.5)
        else:
            f.material_index = 1  # dark architectural cutaway border
    objs.append(finish_mesh(bm, "ROOM_FLOOR", [mats["oak"], mats["cutaway"]], col))

    # 2. Cutaway Architectural Walls (Back +Y, Left -X with big window opening, Right +X with gallery frame)
    bm = bmesh.new()
    # Back wall (+Y)
    add_bevel_box(bm, (0, rd * 0.5 + wt * 0.5, rh * 0.5), (rw + wt * 2, wt, rh), 0.004, 0)
    # Right wall (+X)
    add_bevel_box(bm, (rw * 0.5 + wt * 0.5, 0, rh * 0.5), (wt, rd + wt, rh), 0.004, 0)
    # Left wall (-X) around tall sunlit window (sill 0.28m, lintel 2.22m, pillars front & back)
    add_bevel_box(bm, (-rw * 0.5 - wt * 0.5, 0, 0.14), (wt, rd + wt, 0.28), 0.003, 0)
    add_bevel_box(bm, (-rw * 0.5 - wt * 0.5, 0, rh - 0.115), (wt, rd + wt, 0.23), 0.003, 0)
    add_bevel_box(bm, (-rw * 0.5 - wt * 0.5,  1.62, rh * 0.5), (wt, 0.65, rh), 0.003, 0)
    add_bevel_box(bm, (-rw * 0.5 - wt * 0.5, -1.62, rh * 0.5), (wt, 0.65, rh), 0.003, 0)
    # Window dark steel mullions
    for my in (-1.28, -0.42, 0.42, 1.28):
        add_bevel_box(bm, (-rw * 0.5 - 0.04, my, 1.25), (0.04, 0.045, 1.98), 0.002, 1)
    add_bevel_box(bm, (-rw * 0.5 - 0.04, 0.0, 1.25), (0.04, 2.60, 0.04), 0.002, 1)
    # Right wall minimal framed artwork
    add_bevel_box(bm, (rw * 0.5 - 0.025, 0.10, 1.38), (0.035, 1.15, 0.86), 0.005, 1)
    add_bevel_box(bm, (rw * 0.5 - 0.044, 0.10, 1.38), (0.006, 1.06, 0.77), 0.001, 2)
    objs.append(finish_mesh(bm, "ROOM_WALLS", [mats["plaster"], mats["dark_metal"], mats["linen_cream"]], col))

    # 3. Back Wall Warm Walnut Acoustic Slats + Top Architectural Cove LED Strip (refs/03-room.png!)
    bm = bmesh.new()
    # Dark acoustic felt backing
    add_bevel_box(bm, (0, rd * 0.5 - 0.01, rh * 0.5), (rw - 0.06, 0.02, rh - 0.04), 0.0, 1)
    n_slats = 42
    for i in range(n_slats):
        u = i / (n_slats - 1) - 0.5
        sx = u * (rw - 0.14)
        add_bevel_box(bm, (sx, rd * 0.5 - 0.034, rh * 0.5), (0.048, 0.032, rh - 0.08), 0.002, 0)
    # Warm indirect ceiling wash strip at top of slats
    add_bevel_box(bm, (0, rd * 0.5 - 0.048, rh - 0.04), (rw - 0.16, 0.025, 0.022), 0.0, 2)
    objs.append(finish_mesh(bm, "ROOM_BACK_SLATS", [mats["walnut"], mats["felt_dark"], mats["cove_led"]], col))

    return objs


def append_speaker(blend_path: str, col_name: str, root_name: str, loc: Vector, rot_z: float, target_col):
    with bpy.data.libraries.load(blend_path, link=False) as (df, dt):
        if col_name in df.collections:
            dt.collections = [col_name]
    app = bpy.data.collections.get(col_name)
    root = bpy.data.objects.new(root_name, None)
    root.location = loc
    root.rotation_euler = (0.0, 0.0, rot_z)
    link_to_col(root, target_col)
    if app:
        for o in list(app.objects):
            if o.type == "MESH":
                link_to_col(o, target_col)
                o.parent = root
        bpy.data.collections.remove(app)
    return root


def main():
    clear_scene()
    bpy.ops.wm.save_as_mainfile(filepath=ROOM_BLEND)
    mats = make_room_materials()

    shell_col = get_col("Room_Architecture")
    furn_col = get_col("Room_Furniture")
    spk_col = get_col("Room_Speakers")
    light_col = get_col("Room_Lighting")

    build_cutaway_room_shell(shell_col, mats)
    assets = build_modular_furniture(furn_col, mats)

    # Arrange living room matching refs/03-room.png!
    # Back wall is at +Y (+1.90), front camera looks from -Y toward +Y!
    assets["credenza"].location = Vector((0.20, 1.58, 0.0))
    assets["tv"].location = Vector((0.02, 1.82, 0.96))
    assets["plant"].location = Vector((-0.78, 1.56, 0.48))
    assets["rug"].location = Vector((0.0, -0.18, 0.0))
    assets["sofa"].location = Vector((0.0, -1.10, 0.0))
    assets["sofa"].rotation_euler = (0.0, 0.0, 0.0)  # faces +Y toward TV!
    assets["side_table"].location = Vector((1.28, -1.06, 0.0))
    assets["lamp"].location = Vector((-1.52, -0.78, 0.0))
    assets["curtains"].location = Vector((-2.02, 0.0, 0.0))

    # Export complete cutaway listening-room.glb (shell + arranged living room furniture, excluding speakers)
    bpy.ops.object.select_all(action="DESELECT")
    for c in (shell_col, furn_col):
        for o in c.objects:
            if o.type == "MESH" and not o.hide_render:
                o.select_set(True)
    room_glb = os.path.join(ENV_GLB_DIR, "listening-room.glb")
    bpy.ops.export_scene.gltf(
        filepath=room_glb,
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
        export_image_format="WEBP",
        export_image_quality=84,
        export_yup=True,
    )
    print(f"[EXPORT] listening-room.glb: {os.path.getsize(room_glb)//1024} KB")

    # Place real Sony SRS-XP500 & Bose SoundLink Flex SE facing -Y toward the sofa (refs/03-room.png!)
    append_speaker(SONY_BLEND, "Sony_XP500", "ROOM_SONY_XP500", Vector((-1.48, 1.44, 0.0)), math.radians(24.0), spk_col)
    append_speaker(BOSE_BLEND, "Bose_Flex_SE", "ROOM_BOSE_FLEX_SE", Vector((1.06, 1.54, 0.48)), math.radians(-18.0), spk_col)

    # Warm sunlit isometric lighting & camera matching refs/03-room.png!
    scene = bpy.context.scene
    world = bpy.data.worlds.new("SYNCBEAT_Room_World")
    scene.world = world
    world.use_nodes = True
    bg = next(n for n in world.node_tree.nodes if n.type == "BACKGROUND")
    bg.inputs["Color"].default_value = (0.015, 0.015, 0.017, 1.0)
    bg.inputs["Strength"].default_value = 0.45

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
        link_to_col(lo, light_col)

    # Golden late-afternoon sun streaming through left window!
    add_area("Sun_Window_Left", (-3.8, -0.3, 2.2), (0.4, 0.2, 0.2), 360.0, 1.8, 1.6, (1.0, 0.80, 0.52))
    # Warm top cove wash grazing the rear walnut slats
    add_area("Back_Cove_Wash", (0.0, 1.55, 2.34), (0.0, 1.85, 0.80), 95.0, 3.6, 0.16, (1.0, 0.62, 0.22))
    # Soft overhead cutaway ambient fill
    add_area("Overhead_Soft", (0.2, -0.4, 4.2), (0.0, 0.0, 0.3), 75.0, 3.2, 2.6, (0.95, 0.92, 0.88))

    # Floor lamp warm point light
    pl = bpy.data.lights.new("Floor_Lamp_Glow", type="POINT")
    pl.energy = 38.0
    pl.shadow_soft_size = 0.18
    pl.color = (1.0, 0.66, 0.28)
    po = bpy.data.objects.new("Floor_Lamp_Glow", pl)
    po.location = (-1.52, -0.78, 1.24)
    link_to_col(po, light_col)

    cd = bpy.data.cameras.new("CAM_ROOM_ISOMETRIC")
    cd.lens = 35.0
    co = bpy.data.objects.new("CAM_ROOM_ISOMETRIC", cd)
    co.location = (-0.28, -5.85, 4.75)
    co.rotation_euler = (Vector((0.0, 0.05, 0.65)) - co.location).to_track_quat("-Z", "Y").to_euler()
    link_to_col(co, light_col)
    scene.camera = co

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
        scene.cycles.samples = 48
    except Exception:
        pass

    scene.render.resolution_x = 1280
    scene.render.resolution_y = 720
    scene.render.image_settings.file_format = "PNG"
    try:
        scene.view_settings.view_transform = "AgX"
        scene.view_settings.look = "AgX - Medium High Contrast"
    except Exception:
        pass
    scene.view_settings.exposure = 0.15

    # Show isometric cutaway room in live Blender viewport!
    for win in bpy.context.window_manager.windows:
        for area in win.screen.areas:
            if area.type == "VIEW_3D":
                for space in area.spaces:
                    if space.type == "VIEW_3D":
                        space.shading.type = "MATERIAL"
                        space.shading.use_scene_lights = True
                        space.region_3d.view_perspective = "CAMERA"

    bpy.ops.wm.save_as_mainfile(filepath=ROOM_BLEND)
    out_png = os.path.join(RENDER_DIR, "room_isometric_cycles.png")
    scene.render.filepath = out_png
    bpy.ops.render.render(write_still=True)
    bpy.ops.wm.save_as_mainfile(filepath=ROOM_BLEND)
    print(f"[ROOM] Saved {ROOM_BLEND} & rendered {out_png}!")


if __name__ == "__main__":
    main()
