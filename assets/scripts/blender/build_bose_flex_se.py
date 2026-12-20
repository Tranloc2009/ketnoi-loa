"""SYNCBEAT 3D — Industrial Hard-Surface Bose SoundLink Flex SE Builder (Blender 5.3 + Cycles OptiX).

Official Bose SoundLink Flex SE dimensions:
  Width  (X): 201.4 mm (0.2014 m)
  Height (Z):  90.4 mm (0.0904 m)
  Depth  (Y):  52.3 mm (0.0523 m)
  Pivot: Bottom-center (0, 0, 0) in meters. Front faces -Y (exports to +Z in glTF).

Outputs:
  - assets/blender/Bose_Flex_SE_Master.blend
  - public/models/speakers/bose-flex-se/bose-flex-se-lod0.glb (20k-45k tris)
  - public/models/speakers/bose-flex-se/bose-flex-se-lod1.glb (8k-20k tris)
  - public/models/speakers/bose-flex-se/bose-flex-se-lod2.glb (<6k tris)
  - assets/renders/bose/bose_{front,45deg,strap_closeup,top,rear_usbc}.png
"""
from __future__ import annotations

import math
import os
import bpy
import bmesh
from mathutils import Vector, Matrix, Euler

ROOT = r"c:\Users\Loc\Downloads\ketnoi-loa"
TEX_DIR = os.path.join(ROOT, "assets", "textures", "speakers")
BLEND_PATH = os.path.join(ROOT, "assets", "blender", "Bose_Flex_SE_Master.blend")
GLB_DIR = os.path.join(ROOT, "public", "models", "speakers", "bose-flex-se")
RENDER_DIR = os.path.join(ROOT, "assets", "renders", "bose")

os.makedirs(os.path.dirname(BLEND_PATH), exist_ok=True)
os.makedirs(GLB_DIR, exist_ok=True)
os.makedirs(RENDER_DIR, exist_ok=True)

# Real physical dimensions in meters (official Bose specs)
W = 0.2014
H = 0.0904
D = 0.0523
HX = W * 0.5   # 0.1007
HY = D * 0.5   # 0.02615
HZ = H * 0.5   # 0.0452
Z_CTR = HZ     # bottom sits strictly at z = 0.000


def rounded_rect_xz(angle: float, hw: float, hh: float, r: float) -> tuple[float, float]:
    """Exact rounded-stadium / pill-rectangle perimeter point (half-width hw, half-height hh, corner radius r)."""
    r = min(r, hw * 0.98, hh * 0.98)
    # Parameterize smoothly around the 4 straight sides + 4 quarter-circle arcs
    # Even smoother & cleaner for quad meshing: stadium projection from unit circle with exact corner arcs!
    ca = math.cos(angle)
    sa = math.sin(angle)
    # Use high-order rounded box SDF mapping for uniform vertex spacing around corners
    # Straight inner core half-extents:
    cx = hw - r
    cz = hh - r
    # Map angle uniformly by perimeter arc length
    seg_top = 2.0 * cx
    seg_side = 2.0 * cz
    seg_arc = 0.5 * math.pi * r
    perim = 2.0 * seg_top + 2.0 * seg_side + 4.0 * seg_arc
    s = ((angle % (2.0 * math.pi)) / (2.0 * math.pi)) * perim

    # Start at right side midpoint (+hw, 0) going CCW
    # 1) Right-upper vertical (0 .. cz)
    if s < cz:
        return hw, s
    s -= cz
    # 2) Top-right arc
    if s < seg_arc:
        a = s / r
        return cx + r * math.cos(a), cz + r * math.sin(a)
    s -= seg_arc
    # 3) Top horizontal (+cx .. -cx)
    if s < seg_top:
        return cx - s, hh
    s -= seg_top
    # 4) Top-left arc
    if s < seg_arc:
        a = 0.5 * math.pi + s / r
        return -cx + r * math.cos(a), cz + r * math.sin(a)
    s -= seg_arc
    # 5) Left vertical (+cz .. -cz)
    if s < seg_side:
        return -hw, cz - s
    s -= seg_side
    # 6) Bottom-left arc
    if s < seg_arc:
        a = math.pi + s / r
        return -cx + r * math.cos(a), -cz + r * math.sin(a)
    s -= seg_arc
    # 7) Bottom horizontal (-cx .. +cx)
    if s < seg_top:
        return -cx + s, -hh
    s -= seg_top
    # 8) Bottom-right arc
    if s < seg_arc:
        a = 1.5 * math.pi + s / r
        return cx + r * math.cos(a), -cz + r * math.sin(a)
    s -= seg_arc
    # 9) Right-lower vertical (-cz .. 0)
    return hw, -cz + s


def clear_scene() -> None:
    """Clear scene objects & orphan data cleanly WITHOUT touching Blender MCP addon."""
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


def get_or_create_collection(name: str):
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


def load_img(filename: str, colorspace: str = "sRGB"):
    path = os.path.join(TEX_DIR, filename)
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


def get_bsdf(mat):
    return next(n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")


def make_materials() -> dict[str, bpy.types.Material]:
    mats: dict[str, bpy.types.Material] = {}

    def new_mat(name: str):
        mat = bpy.data.materials.new(name=name)
        mat.use_nodes = True
        return mat

    # 1. MAT_BOSE_SILICONE — Deep graphite-black soft-touch elastomer (zero white sheen so Three.js matches Cycles!)
    m_sil = new_mat("MAT_BOSE_SILICONE")
    nt = m_sil.node_tree
    bsdf = get_bsdf(m_sil)
    bsdf.inputs["Base Color"].default_value = (0.012, 0.013, 0.015, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.03
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.25
    if "Sheen Weight" in bsdf.inputs:
        bsdf.inputs["Sheen Weight"].default_value = 0.0

    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (4.5, 4.5, 4.5)
    nt.links.new(tc.outputs["UV"], mp.inputs["Vector"])

    tex_r = nt.nodes.new("ShaderNodeTexImage")
    tex_r.image = load_img("bose_silicone_roughness.png", "Non-Color")
    nt.links.new(mp.outputs["Vector"], tex_r.inputs["Vector"])
    nt.links.new(tex_r.outputs["Color"], bsdf.inputs["Roughness"])

    tex_n = nt.nodes.new("ShaderNodeTexImage")
    tex_n.image = load_img("bose_silicone_normal.png", "Non-Color")
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nmap.inputs["Strength"].default_value = 0.28
    nt.links.new(mp.outputs["Vector"], tex_n.inputs["Vector"])
    nt.links.new(tex_n.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    mats["silicone"] = m_sil

    # 2. MAT_BOSE_METAL_GRILLE — Powder-coated dark steel micro-perforated front grille (2K hex map)
    m_gr = new_mat("MAT_BOSE_METAL_GRILLE")
    nt = m_gr.node_tree
    bsdf = get_bsdf(m_gr)
    bsdf.inputs["Metallic"].default_value = 0.62
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.58

    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (1.0, 1.0, 1.0)
    nt.links.new(tc.outputs["UV"], mp.inputs["Vector"])

    tex_a = nt.nodes.new("ShaderNodeTexImage")
    tex_a.image = load_img("bose_grille_albedo.png", "sRGB")
    nt.links.new(mp.outputs["Vector"], tex_a.inputs["Vector"])
    nt.links.new(tex_a.outputs["Color"], bsdf.inputs["Base Color"])

    tex_r = nt.nodes.new("ShaderNodeTexImage")
    tex_r.image = load_img("bose_grille_roughness.png", "Non-Color")
    nt.links.new(mp.outputs["Vector"], tex_r.inputs["Vector"])
    nt.links.new(tex_r.outputs["Color"], bsdf.inputs["Roughness"])

    tex_n = nt.nodes.new("ShaderNodeTexImage")
    tex_n.image = load_img("bose_grille_normal.png", "Non-Color")
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nmap.inputs["Strength"].default_value = 1.25
    nt.links.new(mp.outputs["Vector"], tex_n.inputs["Vector"])
    nt.links.new(tex_n.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    mats["grille"] = m_gr

    # 3. MAT_BOSE_GRILLE_SOLID — Matching powder-coated solid metal (central logo island & bezel recess)
    m_gs = new_mat("MAT_BOSE_GRILLE_SOLID")
    bsdf = get_bsdf(m_gs)
    bsdf.inputs["Base Color"].default_value = (0.024, 0.025, 0.028, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.58
    bsdf.inputs["Roughness"].default_value = 0.42
    mats["grille_solid"] = m_gs

    # 4. MAT_BOSE_WOVEN_FABRIC — Ballistic woven charcoal nylon strap (1K twill/basket weave PBR)
    m_fab = new_mat("MAT_BOSE_WOVEN_FABRIC")
    nt = m_fab.node_tree
    bsdf = get_bsdf(m_fab)
    bsdf.inputs["Metallic"].default_value = 0.04
    if "Sheen Weight" in bsdf.inputs:
        bsdf.inputs["Sheen Weight"].default_value = 0.35
        bsdf.inputs["Sheen Roughness"].default_value = 0.55

    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (2.8, 0.95, 1.0)
    nt.links.new(tc.outputs["UV"], mp.inputs["Vector"])

    tex_a = nt.nodes.new("ShaderNodeTexImage")
    tex_a.image = load_img("bose_fabric_albedo.png", "sRGB")
    nt.links.new(mp.outputs["Vector"], tex_a.inputs["Vector"])
    nt.links.new(tex_a.outputs["Color"], bsdf.inputs["Base Color"])

    tex_r = nt.nodes.new("ShaderNodeTexImage")
    tex_r.image = load_img("bose_fabric_roughness.png", "Non-Color")
    nt.links.new(mp.outputs["Vector"], tex_r.inputs["Vector"])
    nt.links.new(tex_r.outputs["Color"], bsdf.inputs["Roughness"])

    tex_n = nt.nodes.new("ShaderNodeTexImage")
    tex_n.image = load_img("bose_fabric_normal.png", "Non-Color")
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nmap.inputs["Strength"].default_value = 1.45
    nt.links.new(mp.outputs["Vector"], tex_n.inputs["Vector"])
    nt.links.new(tex_n.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    mats["fabric"] = m_fab

    # 5. MAT_BOSE_ANCHOR — Matte stitched hypalon/leather anchor tab & stitch threads
    m_anc = new_mat("MAT_BOSE_ANCHOR")
    bsdf = get_bsdf(m_anc)
    bsdf.inputs["Base Color"].default_value = (0.015, 0.016, 0.018, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.03
    bsdf.inputs["Roughness"].default_value = 0.64
    mats["anchor"] = m_anc

    m_st = new_mat("MAT_BOSE_STITCH")
    bsdf = get_bsdf(m_st)
    bsdf.inputs["Base Color"].default_value = (0.075, 0.078, 0.084, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.02
    bsdf.inputs["Roughness"].default_value = 0.76
    mats["stitch"] = m_st

    # 6. MAT_BOSE_LOGO — Precision satin brushed silver Bose wordmark
    m_logo = new_mat("MAT_BOSE_LOGO")
    bsdf = get_bsdf(m_logo)
    bsdf.inputs["Base Color"].default_value = (0.86, 0.88, 0.91, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.94
    bsdf.inputs["Roughness"].default_value = 0.22
    mats["logo"] = m_logo

    # 7. MAT_BOSE_BUTTON_ICON — Embossed satin light-grey tactile glyphs
    m_ic = new_mat("MAT_BOSE_BUTTON_ICON")
    bsdf = get_bsdf(m_ic)
    bsdf.inputs["Base Color"].default_value = (0.58, 0.60, 0.65, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.10
    bsdf.inputs["Roughness"].default_value = 0.48
    mats["icon"] = m_ic

    # 8. MAT_BOSE_STATUS_LED — Crisp warm-white / soft amber status dot
    m_led = new_mat("MAT_BOSE_STATUS_LED")
    bsdf = get_bsdf(m_led)
    bsdf.inputs["Base Color"].default_value = (1.0, 0.88, 0.66, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.20
    if "Emission Color" in bsdf.inputs:
        bsdf.inputs["Emission Color"].default_value = (1.0, 0.82, 0.50, 1.0)
        bsdf.inputs["Emission Strength"].default_value = 3.6
    mats["status_led"] = m_led

    # 9. MAT_BOSE_USBC_METAL — Stainless brushed USB-C receptacle collar
    m_usb = new_mat("MAT_BOSE_USBC_METAL")
    bsdf = get_bsdf(m_usb)
    bsdf.inputs["Base Color"].default_value = (0.28, 0.30, 0.33, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.90
    bsdf.inputs["Roughness"].default_value = 0.30
    mats["usbc_metal"] = m_usb

    m_dark = new_mat("MAT_BOSE_CAVITY")
    bsdf = get_bsdf(m_dark)
    bsdf.inputs["Base Color"].default_value = (0.008, 0.009, 0.011, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.92
    mats["cavity"] = m_dark

    return mats


def build_silicone_body(col, mats) -> bpy.types.Object:
    """Build Bose SoundLink Flex SE sculpted soft-touch silicone pillow housing with:
    - Front recessed bezel channel around the steel grille
    - Smoothly pillowed edges & rear enclosure
    - Flat non-slip bottom resting plane at z = 0.000
    """
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new("UVMap")
    n_seg = 96
    corner_r = 0.0255  # signature Bose pill-rounded silhouette!

    # Loft front-to-back along Y from front inner recess (-HY+0.004) -> front lip (-HY) ->
    # full pillow mid-body (0.0) -> rounded back (+HY)
    # Each spec: (y_pos, inset_xz, corner_r_scale)
    y_slices = [
        (-HY + 0.0045, 0.0068, 0.92),  # inner front grille recess floor edge
        (-HY + 0.0042, 0.0046, 0.95),  # inner wall of front silicone bumper
        (-HY + 0.0008, 0.0038, 0.97),  # front silicone lip inner bevel
        (-HY + 0.0000, 0.0022, 0.99),  # front silicone lip crown
        (-HY + 0.0025, 0.0006, 1.00),  # front outer shoulder curve
        (-HY + 0.0085, 0.0000, 1.00),  # front body blend
        ( 0.0000,      0.0000, 1.00),  # center waist
        ( HY - 0.0095, 0.0000, 1.00),  # rear body blend
        ( HY - 0.0035, 0.0018, 0.98),  # rear shoulder curve
        ( HY - 0.0008, 0.0055, 0.94),  # rear pillow bevel
        ( HY + 0.0000, 0.0110, 0.88),  # rear crown transition
        ( HY + 0.0004, 0.0240, 0.72),  # rear flat pad perimeter
    ]

    rings = []
    for y_pos, inset, cr_s in y_slices:
        hw = HX - inset
        hh = HZ - inset
        cr = corner_r * cr_s
        ring = []
        for i in range(n_seg):
            ang = 2.0 * math.pi * i / n_seg
            x, dz = rounded_rect_xz(ang, hw, hh, cr)
            z = Z_CTR + dz
            # Gently flatten bottom 1.2 mm resting strip so speaker rests stably on pedestal at z = 0.000!
            if z < 0.0005:
                z = 0.0
            ring.append(bm.verts.new((x, y_pos, z)))
        rings.append(ring)

    # Connect all loft rings
    for r_i in range(len(rings) - 1):
        r0, r1 = rings[r_i], rings[r_i + 1]
        for i in range(n_seg):
            j = (i + 1) % n_seg
            f = bm.faces.new((r0[i], r0[j], r1[j], r1[i]))
            f.material_index = 1 if r_i == 0 else 0  # 1=dark cavity seam inside bezel, 0=silicone
            for loop in f.loops:
                loop[uv].uv = (i / n_seg * 3.0, r_i / len(rings) * 1.5)

    # Cap front recessed baffle behind steel grille
    r_front = rings[0]
    ctr_f = bm.verts.new((0.0, -HY + 0.0045, Z_CTR))
    for i in range(n_seg):
        j = (i + 1) % n_seg
        f = bm.faces.new((r_front[j], r_front[i], ctr_f))
        f.material_index = 1
        for loop in f.loops:
            loop[uv].uv = (loop.vert.co.x * 5.0 + 0.5, loop.vert.co.z * 5.0 + 0.5)

    # Cap rear sculpted silicone back with clean multi-ring pole
    r_back = rings[-1]
    ctr_b = bm.verts.new((0.0, HY + 0.0008, Z_CTR))
    for i in range(n_seg):
        j = (i + 1) % n_seg
        f = bm.faces.new((r_back[i], r_back[j], ctr_b))
        f.material_index = 0
        for loop in f.loops:
            loop[uv].uv = (loop.vert.co.x * 5.0 + 0.5, loop.vert.co.z * 5.0 + 0.5)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new("BOSE_SILICONE_BODY")
    bm.to_mesh(mesh)
    bm.free()
    set_smooth(mesh)

    obj = bpy.data.objects.new("BOSE_SILICONE_BODY", mesh)
    obj.data.materials.append(mats["silicone"])
    obj.data.materials.append(mats["cavity"])
    link_to_col(obj, col)
    sub = obj.modifiers.new("Subsurf", "SUBSURF")
    sub.levels = 1
    sub.render_levels = 1
    return obj


def build_front_metal_grille(col, mats) -> list[bpy.types.Object]:
    """Build curved flush powder-coated micro-perforated steel front grille (BOSE_METAL_GRILLE)
    with isotropic planar-curved UVs (zero distortion at pill corners!) + solid central logo island.
    """
    objs = []
    # Grille nests cleanly inside front silicone bumper lip (margin ~4.5 mm all around)
    g_hw = HX - 0.0048
    g_hh = HZ - 0.0048
    g_r = 0.0215

    bm = bmesh.new()
    uv = bm.loops.layers.uv.new("UVMap")

    # Build clean quad-grid mapped smoothly into the rounded-stadium grille silhouette!
    nx, nz = 64, 32
    grid = []
    for iz in range(nz):
        tz = iz / (nz - 1)
        sz = tz * 2.0 - 1.0  # -1..+1
        row = []
        for ix in range(nx):
            tx = ix / (nx - 1)
            sx = tx * 2.0 - 1.0  # -1..+1
            # Map unit square (sx, sz) cleanly inside exact rounded rectangle (g_hw, g_hh, g_r)
            px = sx * g_hw
            pz = sz * g_hh
            cx = g_hw - g_r
            cz = g_hh - g_r
            dx = max(0.0, abs(px) - cx)
            dz = max(0.0, abs(pz) - cz)
            dist = math.hypot(dx, dz)
            if dist > g_r:
                s_pull = g_r / dist
                px = math.copysign(cx + dx * s_pull, px)
                pz = math.copysign(cz + dz * s_pull, pz)

            # Subtle forward pillow crown (+1.8 mm at center) & crisp perimeter tuck into shadow channel
            edge_dist = g_r - dist if dist > 0 else min(g_hw - abs(px), g_hh - abs(pz))
            tuck = ((1.0 - min(1.0, max(0.0, edge_dist) / 0.0045)) ** 2) * 0.0036
            crown = (1.0 - (px / g_hw) ** 2 * 0.65) * (1.0 - (pz / g_hh) ** 2 * 0.65) * 0.0018
            py = -HY + 0.0012 - crown + tuck
            row.append((bm.verts.new((px, py, Z_CTR + pz)), px, pz))
        grid.append(row)

    # Isotropic UV scaling (tile_m = 0.21m -> crisp uniform micro-holes across entire steel face!)
    tile_m = 0.205
    for iz in range(nz - 1):
        for ix in range(nx - 1):
            c00 = grid[iz][ix]
            c10 = grid[iz][ix + 1]
            c11 = grid[iz + 1][ix + 1]
            c01 = grid[iz + 1][ix]
            f = bm.faces.new((c00[0], c10[0], c11[0], c01[0]))
            for loop, cell in zip(f.loops, (c00, c10, c11, c01)):
                loop[uv].uv = (cell[1] / tile_m + 0.5, cell[2] / tile_m + 0.5)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    m_gr = bpy.data.meshes.new("BOSE_METAL_GRILLE")
    bm.to_mesh(m_gr)
    bm.free()
    set_smooth(m_gr)
    gr_obj = bpy.data.objects.new("BOSE_METAL_GRILLE", m_gr)
    gr_obj.data.materials.append(mats["grille"])
    link_to_col(gr_obj, col)
    objs.append(gr_obj)

    # Subtle flush solid metal emblem plate right behind the BOSE wordmark (matching real Bose grille!)
    bm_p = bmesh.new()
    bmesh.ops.create_cube(
        bm_p, size=1.0,
        matrix=Matrix.Translation((0.0, -HY - 0.0001, Z_CTR)) @ Matrix.Diagonal((0.044, 0.0008, 0.0092, 1.0)),
    )
    bmesh.ops.recalc_face_normals(bm_p, faces=bm_p.faces)
    m_p = bpy.data.meshes.new("BOSE_LOGO_BACKPLATE")
    bm_p.to_mesh(m_p)
    bm_p.free()
    p_obj = bpy.data.objects.new("BOSE_LOGO_BACKPLATE", m_p)
    p_obj.data.materials.append(mats["grille_solid"])
    link_to_col(p_obj, col)
    objs.append(p_obj)

    return objs


def build_bose_logo(col, mats) -> bpy.types.Object:
    """Precision 3D bold italic brushed-silver 'BOSE' emblem centered on front steel grille."""
    fc = bpy.data.curves.new(type="FONT", name="BOSE_LOGO_Curve")
    fc.body = "BOSE"
    fc.size = 0.0112
    fc.resolution_u = 4
    fc.space_character = 1.06
    fc.shear = 0.24  # Iconic Bose dynamic forward italic slant!
    fc.align_x = "CENTER"
    fc.align_y = "CENTER"
    fc.extrude = 0.00075
    fc.bevel_depth = 0.00020
    fc.bevel_resolution = 1

    for font_path in (
        r"C:\Windows\Fonts\arialbd.ttf",
        r"C:\Windows\Fonts\segoeuib.ttf",
        r"C:\Windows\Fonts\calibrib.ttf",
    ):
        if os.path.exists(font_path):
            try:
                fc.font = bpy.data.fonts.load(font_path)
                break
            except Exception:
                pass

    txt_obj = bpy.data.objects.new("BOSE_LOGO", fc)
    link_to_col(txt_obj, col)
    txt_obj.rotation_euler = (math.pi * 0.5, 0.0, 0.0)
    txt_obj.location = (-0.001, -HY - 0.0012, Z_CTR)

    bpy.ops.object.select_all(action="DESELECT")
    txt_obj.select_set(True)
    bpy.context.view_layer.objects.active = txt_obj
    bpy.ops.object.convert(target="MESH")
    logo_obj = bpy.context.active_object
    logo_obj.name = "BOSE_LOGO"
    # Apply location + rotation + scale so local coordinates == world coordinates!
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    # Add iconic Bose left & right horizontal speed-line accents flanking the letters cleanly in world coords!
    bm = bmesh.new()
    bm.from_mesh(logo_obj.data)
    bmesh.ops.create_cube(
        bm, size=1.0,
        matrix=Matrix.Translation((-0.0174, -HY - 0.0010, Z_CTR - 0.0034)) @ Matrix.Diagonal((0.0068, 0.0010, 0.0010, 1.0)),
    )
    bmesh.ops.create_cube(
        bm, size=1.0,
        matrix=Matrix.Translation((0.0170, -HY - 0.0010, Z_CTR + 0.0034)) @ Matrix.Diagonal((0.0068, 0.0010, 0.0010, 1.0)),
    )
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(logo_obj.data)
    bm.free()
    logo_obj.data.materials.clear()
    logo_obj.data.materials.append(mats["logo"])
    return logo_obj


def build_top_rubber_controls(col, mats) -> list[bpy.types.Object]:
    """Build Bose SoundLink Flex SE authentic top silicone button strip in exact real order:
    Left-to-Right: Power (⏻) | Vol - | Multifunction (•••) | Vol + | Bluetooth + Status LEDs!
    """
    objs = []
    z_top = H  # 0.0904 m

    bm = bmesh.new()
    uv = bm.loops.layers.uv.new("UVMap")

    # Seamless molded silicone top surface (no sharp rectangular sticker! Matches real Bose Flex SE & refs/02-models.png!)
    # 5 buttons spaced cleanly along top strip matching official Bose SoundLink Flex SE order!
    buttons = [
        ("PWR",   -0.048),
        ("VOLDN", -0.024),
        ("MULTI",  0.000),
        ("VOLUP",  0.024),
        ("BT",     0.048),
    ]
    gz = z_top + 0.0008
    for bname, bx in buttons:
        # Subtle seamless molded silicone tactile bump blended flush into top body
        bump = bmesh.ops.create_cone(
            bm, cap_ends=True, segments=24, radius1=0.0076, radius2=0.0062, depth=0.0007,
            matrix=Matrix.Translation((bx, 0.0, z_top + 0.0002)),
        )
        for v in bump["verts"]:
            for f in v.link_faces:
                f.material_index = 0

        if bname == "PWR":
            # Open power circle + stem (⏻)
            arc_n = 14
            r_in, r_out = 0.0022, 0.0031
            for k in range(arc_n):
                a0 = math.radians(125.0 + (290.0 * k) / arc_n)
                a1 = math.radians(125.0 + (290.0 * (k + 1)) / arc_n)
                v0 = bm.verts.new((bx + r_in * math.cos(a0), r_in * math.sin(a0), gz + 0.0002))
                v1 = bm.verts.new((bx + r_out * math.cos(a0), r_out * math.sin(a0), gz + 0.0002))
                v2 = bm.verts.new((bx + r_out * math.cos(a1), r_out * math.sin(a1), gz + 0.0002))
                v3 = bm.verts.new((bx + r_in * math.cos(a1), r_in * math.sin(a1), gz + 0.0002))
                f = bm.faces.new((v0, v1, v2, v3))
                f.material_index = 1
            g = bmesh.ops.create_cube(bm, size=1.0,
                                      matrix=Matrix.Translation((bx, 0.0019, gz)) @ Matrix.Diagonal((0.0009, 0.0032, 0.0004, 1.0)))
            for v in g["verts"]:
                for f in v.link_faces:
                    f.material_index = 1
        elif bname == "VOLDN":
            g = bmesh.ops.create_cube(bm, size=1.0,
                                      matrix=Matrix.Translation((bx, 0.0, gz)) @ Matrix.Diagonal((0.0058, 0.0011, 0.0004, 1.0)))
            for v in g["verts"]:
                for f in v.link_faces:
                    f.material_index = 1
        elif bname == "MULTI":
            # Bose signature three horizontal embossed dots (• • •)
            for dx in (-0.0032, 0.0, 0.0032):
                g = bmesh.ops.create_cone(bm, cap_ends=True, segments=14, radius1=0.0010, radius2=0.0009, depth=0.0005,
                                          matrix=Matrix.Translation((bx + dx, 0.0, gz)))
                for v in g["verts"]:
                    for f in v.link_faces:
                        f.material_index = 1
        elif bname == "VOLUP":
            for sx, sy in [(0.0058, 0.0011), (0.0011, 0.0058)]:
                g = bmesh.ops.create_cube(bm, size=1.0,
                                          matrix=Matrix.Translation((bx, 0.0, gz)) @ Matrix.Diagonal((sx, sy, 0.0004, 1.0)))
                for v in g["verts"]:
                    for f in v.link_faces:
                        f.material_index = 1
        elif bname == "BT":
            g1 = bmesh.ops.create_cube(bm, size=1.0,
                                       matrix=Matrix.Translation((bx, 0.0, gz)) @ Matrix.Diagonal((0.0009, 0.0056, 0.0004, 1.0)))
            g2 = bmesh.ops.create_cube(bm, size=1.0,
                                       matrix=Matrix.Translation((bx + 0.0003, 0.0011, gz)) @ Matrix.Rotation(math.radians(42), 4, "Z") @ Matrix.Diagonal((0.0038, 0.0008, 0.0004, 1.0)))
            g3 = bmesh.ops.create_cube(bm, size=1.0,
                                       matrix=Matrix.Translation((bx + 0.0003, -0.0011, gz)) @ Matrix.Rotation(math.radians(-42), 4, "Z") @ Matrix.Diagonal((0.0038, 0.0008, 0.0004, 1.0)))
            for g in (g1, g2, g3):
                for v in g["verts"]:
                    for f in v.link_faces:
                        f.material_index = 1

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    m_btn = bpy.data.meshes.new("BOSE_TOP_BUTTONS")
    bm.to_mesh(m_btn)
    bm.free()
    set_smooth(m_btn)
    btn_obj = bpy.data.objects.new("BOSE_TOP_BUTTONS", m_btn)
    btn_obj.data.materials.append(mats["silicone"])
    btn_obj.data.materials.append(mats["icon"])
    link_to_col(btn_obj, col)
    objs.append(btn_obj)

    # BOSE_STATUS_LED — crisp tiny status pinhole beside Power & Bluetooth
    bm_l = bmesh.new()
    for lx in (-0.058, 0.058):
        bmesh.ops.create_uvsphere(
            bm_l, u_segments=14, v_segments=10, radius=0.0014,
            matrix=Matrix.Translation((lx, -0.001, z_top + 0.0005)) @ Matrix.Diagonal((1.0, 1.0, 0.4, 1.0)),
        )
    m_l = bpy.data.meshes.new("BOSE_STATUS_LED")
    bm_l.to_mesh(m_l)
    bm_l.free()
    set_smooth(m_l)
    led_obj = bpy.data.objects.new("BOSE_STATUS_LED", m_l)
    led_obj.data.materials.append(mats["status_led"])
    link_to_col(led_obj, col)
    objs.append(led_obj)

    return objs


def build_woven_fabric_utility_loop(col, mats) -> list[bpy.types.Object]:
    """Build Bose SoundLink Flex SE signature 3D woven ballistic nylon utility loop on the right (+X) end:
    - Recessed housing anchor pocket
    - Stitched leather/hypalon square anchor cuff with raised X-box stitch threads (refs/02-models.png!)
    - Real 3D thick swept woven nylon fabric ribbon loop with natural tear-drop drape & clean UVs!
    """
    objs = []

    # 1. BOSE_FABRIC_STRAP — True 3D swept flat-ovoid thick fabric webbing loop (NOT a torus!)
    # Sweeps smoothly from upper anchor -> loops gracefully outward to x = HX + 0.032 -> returns to lower anchor
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new("UVMap")

    n_path = 64
    n_prof = 16
    ribbon_w = 0.0195   # 19.5 mm wide webbing (measured vertically along Z -> wait: on Bose Flex, loop lies horizontal/slightly vertical!)
    # Check refs/02-models.png bottom-right macro: webbing width spans along Z (vertical height ~17mm),
    # thickness ~2.6mm, looping horizontally along X & Y! That matches the real Bose SoundLink Flex SE 100%!
    ribbon_h = 0.0175   # 17.5 mm vertical strap width
    ribbon_t = 0.0024   # 2.4 mm realistic double-weave webbing thickness

    # Compute smooth closed teardrop/D-loop centerline curve in XY plane (anchored at x = HX - 0.003)
    path_pts = []
    for i in range(n_path):
        t = i / (n_path - 1)  # 0..1 along loop from front-side anchor out around tip back to rear-side anchor
        ang = -math.pi * 0.5 + math.pi * t  # -90 deg -> 0 (tip) -> +90 deg
        # Organic teardrop profile: tighter neck emerging from stitched cuff, fuller graceful outer loop!
        loop_len = 0.0315
        loop_y_half = 0.0092
        # Smooth cubic flare from clamped cuff (y = ±0.0032 at x = HX) to open loop belly (y = ±0.0092)
        s_out = math.sin(t * math.pi)  # 0 at ends, 1 at outer tip
        px = (HX - 0.002) + loop_len * (s_out ** 0.85)
        py = -math.cos(t * math.pi) * (0.0030 + (loop_y_half - 0.0030) * (s_out ** 0.70))
        # Subtle natural 1.5 mm gravity sag in Z at outer tip for organic fabric realism!
        pz = Z_CTR - 0.0012 * (s_out ** 1.4)
        path_pts.append(Vector((px, py, pz)))

    # Arc-length cumulative distance for ZERO UV stretching on weave!
    cum_len = [0.0]
    for i in range(1, n_path):
        cum_len.append(cum_len[-1] + (path_pts[i] - path_pts[i - 1]).length)
    total_len = cum_len[-1]

    # Rounded rectangular ribbon cross-section (selvedge-hemmed edges!)
    prof = []
    for k in range(n_prof):
        a = 2.0 * math.pi * k / n_prof
        ca, sa = math.cos(a), math.sin(a)
        # Superellipse p=5.0 -> flat woven strap faces + softly rolled selvedge borders!
        dn = math.copysign(abs(ca) ** (2.0 / 5.0), ca) * (ribbon_t * 0.5)
        dz = math.copysign(abs(sa) ** (2.0 / 5.0), sa) * (ribbon_h * 0.5)
        prof.append((dn, dz))

    rings = []
    for i in range(n_path):
        p = path_pts[i]
        if i == 0:
            tang = (path_pts[1] - path_pts[0]).normalized()
        elif i == n_path - 1:
            tang = (path_pts[-1] - path_pts[-2]).normalized()
        else:
            tang = (path_pts[i + 1] - path_pts[i - 1]).normalized()
        up = Vector((0.0, 0.0, 1.0))
        normal_xy = tang.cross(up).normalized()  # perpendicular outward in XY plane

        ring = []
        for dn, dz in prof:
            v_pos = p + normal_xy * dn + up * dz
            ring.append(bm.verts.new(v_pos))
        rings.append(ring)

    for i in range(n_path - 1):
        u0 = cum_len[i] / total_len
        u1 = cum_len[i + 1] / total_len
        for k in range(n_prof):
            k2 = (k + 1) % n_prof
            v0 = k / n_prof
            v1 = (k + 1) / n_prof
            f = bm.faces.new((rings[i][k], rings[i + 1][k], rings[i + 1][k2], rings[i][k2]))
            for loop, uv_c in zip(f.loops, [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]):
                loop[uv].uv = uv_c

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    m_str = bpy.data.meshes.new("BOSE_FABRIC_STRAP")
    bm.to_mesh(m_str)
    bm.free()
    set_smooth(m_str)
    str_obj = bpy.data.objects.new("BOSE_FABRIC_STRAP", m_str)
    str_obj.data.materials.append(mats["fabric"])
    link_to_col(str_obj, col)
    sub_s = str_obj.modifiers.new("Subsurf", "SUBSURF")
    sub_s.levels = 1
    sub_s.render_levels = 1
    objs.append(str_obj)

    # 2. BOSE_STRAP_ANCHOR — Matte stitched hypalon/leather anchor cuff WRAPPING AROUND the strap neck
    # with crisp raised X-box stitching clearly visible on the outer cuff faces (refs/02-models.png bottom-right!)
    bm_a = bmesh.new()
    cuff = bmesh.ops.create_cube(
        bm_a, size=1.0,
        matrix=Matrix.Translation((HX + 0.0052, 0.0, Z_CTR)) @ Matrix.Diagonal((0.0112, 0.0138, 0.0196, 1.0)),
    )
    bmesh.ops.bevel(bm_a, geom=list(bm_a.edges), offset=0.0014, segments=3, affect="EDGES", clamp_overlap=True)
    for f in bm_a.faces:
        f.material_index = 0

    # Crisp raised X-box perimeter + diagonal stitch threads sitting cleanly proud on outer cuff faces (±0.0070)
    for y_sign in (-1.0, 1.0):
        y_st = y_sign * 0.0070
        cx_st = HX + 0.0056
        for sx, sz, dx, dz in [
            (0.0072, 0.00055, 0.0,  0.0068),
            (0.0072, 0.00055, 0.0, -0.0068),
            (0.00055, 0.0140, -0.0036, 0.0),
            (0.00055, 0.0140,  0.0036, 0.0),
        ]:
            g = bmesh.ops.create_cube(
                bm_a, size=1.0,
                matrix=Matrix.Translation((cx_st + dx, y_st, Z_CTR + dz)) @ Matrix.Diagonal((sx, 0.0005, sz, 1.0)),
            )
            for v in g["verts"]:
                for f in v.link_faces:
                    f.material_index = 1
        for rot_deg in (62.0, -62.0):
            g = bmesh.ops.create_cube(
                bm_a, size=1.0,
                matrix=Matrix.Translation((cx_st, y_st, Z_CTR))
                @ Matrix.Rotation(math.radians(rot_deg), 4, "Y")
                @ Matrix.Diagonal((0.0148, 0.0005, 0.00055, 1.0)),
            )
            for v in g["verts"]:
                for f in v.link_faces:
                    f.material_index = 1

    bmesh.ops.recalc_face_normals(bm_a, faces=bm_a.faces)
    m_anc = bpy.data.meshes.new("BOSE_STRAP_ANCHOR")
    bm_a.to_mesh(m_anc)
    bm_a.free()
    set_smooth(m_anc)
    anc_obj = bpy.data.objects.new("BOSE_STRAP_ANCHOR", m_anc)
    anc_obj.data.materials.append(mats["anchor"])
    anc_obj.data.materials.append(mats["stitch"])
    link_to_col(anc_obj, col)
    objs.append(anc_obj)

    return objs


def build_usbc_and_rear_details(col, mats) -> list[bpy.types.Object]:
    """Build authentic left-side (-X) USB-C charging port + subtle rear silicone acoustic relief details."""
    objs = []

    # BOSE_USBC_PORT recessed flush into left end (-X, strictly opposite right utility loop!)
    bm = bmesh.new()
    # Flush dark rubber port surround
    bmesh.ops.create_cube(
        bm, size=1.0,
        matrix=Matrix.Translation((-HX + 0.0012, 0.0, Z_CTR)) @ Matrix.Diagonal((0.0026, 0.0056, 0.0112, 1.0)),
    )
    bmesh.ops.bevel(bm, geom=list(bm.edges), offset=0.0012, segments=3, affect="EDGES", clamp_overlap=True)
    for f in bm.faces:
        f.material_index = 0

    # Flush recessed metallic USB-C collar & inner dark slot + tongue
    g_met = bmesh.ops.create_cube(
        bm, size=1.0,
        matrix=Matrix.Translation((-HX + 0.0005, 0.0, Z_CTR)) @ Matrix.Diagonal((0.0014, 0.0034, 0.0086, 1.0)),
    )
    for v in g_met["verts"]:
        for f in v.link_faces:
            f.material_index = 1

    g_in = bmesh.ops.create_cube(
        bm, size=1.0,
        matrix=Matrix.Translation((-HX + 0.0002, 0.0, Z_CTR)) @ Matrix.Diagonal((0.0012, 0.0024, 0.0074, 1.0)),
    )
    for v in g_in["verts"]:
        for f in v.link_faces:
            f.material_index = 0
    g_tng = bmesh.ops.create_cube(
        bm, size=1.0,
        matrix=Matrix.Translation((-HX + 0.0001, 0.0, Z_CTR)) @ Matrix.Diagonal((0.0010, 0.0006, 0.0052, 1.0)),
    )
    for v in g_tng["verts"]:
        for f in v.link_faces:
            f.material_index = 1

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    m_u = bpy.data.meshes.new("BOSE_USBC_PORT")
    bm.to_mesh(m_u)
    bm.free()
    set_smooth(m_u)
    u_obj = bpy.data.objects.new("BOSE_USBC_PORT", m_u)
    u_obj.data.materials.append(mats["cavity"])
    u_obj.data.materials.append(mats["usbc_metal"])
    link_to_col(u_obj, col)
    objs.append(u_obj)

    return objs


def build_bose_flex_se() -> bpy.types.Collection:
    clear_scene()
    mats = make_materials()
    col = get_or_create_collection("Bose_Flex_SE")

    build_silicone_body(col, mats)
    build_front_metal_grille(col, mats)
    build_bose_logo(col, mats)
    build_top_rubber_controls(col, mats)
    build_woven_fabric_utility_loop(col, mats)
    build_usbc_and_rear_details(col, mats)

    bpy.context.view_layer.update()
    min_z = min((obj.matrix_world @ Vector(b)).z for obj in col.objects if obj.type == "MESH" for b in obj.bound_box)
    max_z = max((obj.matrix_world @ Vector(b)).z for obj in col.objects if obj.type == "MESH" for b in obj.bound_box)
    min_x = min((obj.matrix_world @ Vector(b)).x for obj in col.objects if obj.type == "MESH" for b in obj.bound_box)
    max_x = max((obj.matrix_world @ Vector(b)).x for obj in col.objects if obj.type == "MESH" for b in obj.bound_box)
    min_y = min((obj.matrix_world @ Vector(b)).y for obj in col.objects if obj.type == "MESH" for b in obj.bound_box)
    max_y = max((obj.matrix_world @ Vector(b)).y for obj in col.objects if obj.type == "MESH" for b in obj.bound_box)
    print(f"[BOSE] Dimensions (m): W(incl.strap)={max_x-min_x:.4f} H={max_z-min_z:.4f} D={max_y-min_y:.4f} min_z={min_z:.4f}")
    return col


def setup_inspection_studio() -> dict[str, bpy.types.Object]:
    col = get_or_create_collection("Inspect_Studio")
    scene = bpy.context.scene

    world = bpy.data.worlds.new("SYNCBEAT_Bose_World")
    scene.world = world
    world.use_nodes = True
    bg = next(n for n in world.node_tree.nodes if n.type == "BACKGROUND")
    bg.inputs["Color"].default_value = (0.016, 0.017, 0.020, 1.0)
    bg.inputs["Strength"].default_value = 0.70

    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=4, y_segments=4, size=2.0)
    m_fl = bpy.data.meshes.new("Inspect_Floor")
    bm.to_mesh(m_fl)
    bm.free()
    floor = bpy.data.objects.new("Inspect_Floor", m_fl)
    mat_fl = bpy.data.materials.new("MAT_INSPECT_FLOOR")
    mat_fl.use_nodes = True
    bsdf = get_bsdf(mat_fl)
    bsdf.inputs["Base Color"].default_value = (0.024, 0.025, 0.029, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.44
    bsdf.inputs["Metallic"].default_value = 0.08
    floor.data.materials.append(mat_fl)
    link_to_col(floor, col)

    def add_area(name, loc, target, energy, sx, sy, color):
        ldata = bpy.data.lights.new(name, type="AREA")
        ldata.energy = energy
        ldata.shape = "RECTANGLE"
        ldata.size = sx
        ldata.size_y = sy
        ldata.color = color
        lobj = bpy.data.objects.new(name, ldata)
        lobj.location = loc
        lobj.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
        link_to_col(lobj, col)
        return lobj

    add_area("Key_UpperLeft", (-0.55, -0.55, 0.65), (0.0, 0.0, 0.045), 8.5, 0.6, 0.6, (1.0, 0.97, 0.94))
    add_area("Fill_FrontRight", (0.65, -0.58, 0.30), (0.0, 0.0, 0.045), 3.4, 0.7, 0.5, (0.92, 0.95, 1.0))
    add_area("Rim_RearRight", (0.42, 0.45, 0.32), (0.02, 0.0, 0.045), 9.5, 0.35, 0.55, (1.0, 0.76, 0.46))
    add_area("Rim_RearLeft", (-0.42, 0.45, 0.28), (-0.02, 0.0, 0.045), 5.5, 0.4, 0.5, (0.92, 0.95, 1.0))

    def add_cam(name, loc, target, lens=72.0):
        cd = bpy.data.cameras.new(name)
        cd.lens = lens
        cd.clip_start = 0.005
        cd.clip_end = 20.0
        co = bpy.data.objects.new(name, cd)
        co.location = loc
        co.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
        link_to_col(co, col)
        return co

    cams = {
        "front": add_cam("CAM_03_BOSE_CLOSEUP", (0.012, -0.52, 0.050), (0.012, 0.0, 0.046), 72.0),
        "45deg": add_cam("CAM_05_BOSE_45_DEG", (-0.34, -0.38, 0.23), (0.010, 0.0, 0.045), 70.0),
        "strap": add_cam("CAM_BOSE_STRAP", (0.115, -0.145, 0.068), (0.105, 0.0, 0.045), 88.0),
        "top": add_cam("CAM_BOSE_TOP", (0.0, -0.22, 0.34), (0.0, 0.0, 0.075), 68.0),
        "rear_usbc": add_cam("CAM_BOSE_REAR_USBC", (-0.32, 0.34, 0.16), (-0.02, 0.0, 0.045), 70.0),
    }
    scene.camera = cams["45deg"]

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
        scene.cycles.samples = 32
    except Exception as exc:
        print(f"[CYCLES] Note: {exc}")

    scene.render.resolution_x = 1280
    scene.render.resolution_y = 720
    scene.render.image_settings.file_format = "PNG"
    try:
        scene.view_settings.view_transform = "AgX"
        scene.view_settings.look = "AgX - Medium High Contrast"
    except Exception:
        pass
    scene.view_settings.exposure = 0.10

    # Frame Bose nicely in live Blender viewport so user watches directly!
    for win in bpy.context.window_manager.windows:
        for area in win.screen.areas:
            if area.type == "VIEW_3D":
                for space in area.spaces:
                    if space.type == "VIEW_3D":
                        space.shading.type = "MATERIAL"
                        space.shading.use_scene_lights = True
                        space.shading.use_scene_world = False
                        rv = space.region_3d
                        rv.view_location = Vector((0.01, 0.0, 0.046))
                        rv.view_distance = 0.42
                        rv.view_rotation = Euler((math.radians(66), 0.0, math.radians(-30)), "XYZ").to_quaternion()

    return cams


def count_collection_tris(col) -> int:
    depsgraph = bpy.context.evaluated_depsgraph_get()
    total = 0
    for obj in col.objects:
        if obj.type != "MESH":
            continue
        me = obj.evaluated_get(depsgraph).to_mesh()
        me.calc_loop_triangles()
        total += len(me.loop_triangles)
        obj.evaluated_get(depsgraph).to_mesh_clear()
    return total


def export_lods(col) -> dict[str, tuple[int, int]]:
    """Export Bose SoundLink Flex SE hitting Section 12 budgets:
    LOD0: 20k-45k tris, LOD1: 8k-20k tris, LOD2: <6k tris!
    """
    results = {}
    sub_objs = [col.objects[n] for n in ("BOSE_SILICONE_BODY", "BOSE_FABRIC_STRAP") if n in col.objects]
    lod_specs = [
        ("bose-flex-se-lod0.glb", 1, None, 88),
        ("bose-flex-se-lod1.glb", 0, None, 82),
        ("bose-flex-se-lod2.glb", 0, 0.24, 72),
    ]

    for fname, sub_lvl, dec_ratio, webp_q in lod_specs:
        temp_mods = []
        for obj in sub_objs:
            if "Subsurf" in obj.modifiers:
                obj.modifiers["Subsurf"].levels = sub_lvl
                obj.modifiers["Subsurf"].render_levels = sub_lvl
        if dec_ratio is not None:
            for obj in col.objects:
                if obj.type == "MESH" and obj.name not in ("BOSE_STATUS_LED", "BOSE_LOGO_BACKPLATE"):
                    dm = obj.modifiers.new("_LOD_Decimate", "DECIMATE")
                    dm.ratio = 0.45 if obj.name == "BOSE_LOGO" else dec_ratio
                    temp_mods.append((obj, dm))

        bpy.context.view_layer.update()
        tris = count_collection_tris(col)

        bpy.ops.object.select_all(action="DESELECT")
        for obj in col.objects:
            if obj.type == "MESH":
                obj.select_set(True)

        out_path = os.path.join(GLB_DIR, fname)
        bpy.ops.export_scene.gltf(
            filepath=out_path,
            export_format="GLB",
            use_selection=True,
            export_apply=True,
            export_texcoords=True,
            export_normals=True,
            export_materials="EXPORT",
            export_image_format="WEBP",
            export_image_quality=webp_q,
            export_yup=True,
        )
        size_kb = os.path.getsize(out_path) // 1024
        results[fname] = (tris, size_kb)
        print(f"[EXPORT] {fname}: {tris:,} tris, {size_kb:,} KB")

        for obj, dm in temp_mods:
            obj.modifiers.remove(dm)

    for obj in sub_objs:
        if "Subsurf" in obj.modifiers:
            obj.modifiers["Subsurf"].levels = 1
            obj.modifiers["Subsurf"].render_levels = 1
    bpy.context.view_layer.update()
    return results


def render_verification_shots(cams: dict[str, bpy.types.Object]) -> None:
    scene = bpy.context.scene
    for key in ("front", "45deg", "strap", "top", "rear_usbc"):
        scene.camera = cams[key]
        out_png = os.path.join(RENDER_DIR, f"bose_{key}.png")
        scene.render.filepath = out_png
        bpy.ops.render.render(write_still=True)
        print(f"[RENDER] Saved {out_png}")
    scene.camera = cams["45deg"]


def main():
    col = build_bose_flex_se()
    cams = setup_inspection_studio()
    bpy.ops.wm.save_as_mainfile(filepath=BLEND_PATH)
    res = export_lods(col)
    print("[BOSE_LOD_SUMMARY]", res)
    render_verification_shots(cams)
    bpy.ops.wm.save_as_mainfile(filepath=BLEND_PATH)
    print("[BOSE] Phase 3 build + LOD export + Cycles RTX 3050 renders complete!")


if __name__ == "__main__":
    main()
