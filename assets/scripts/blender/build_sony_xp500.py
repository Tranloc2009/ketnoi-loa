"""SYNCBEAT 3D — Industrial Hard-Surface Sony SRS-XP500 Builder (Blender 5.3 + Cycles OptiX).

Dimensions (real Sony SRS-XP500 specs):
  Width  (X): 275 mm (0.275 m)
  Height (Z): 572 mm (0.572 m)
  Depth  (Y): 295 mm (0.295 m)
  Pivot: Bottom-center (0, 0, 0) in meters. Front faces -Y (exports to +Z in glTF).

Outputs:
  - assets/blender/Sony_XP500_Master.blend
  - public/models/speakers/sony-xp500/sony-xp500-lod0.glb (40k-80k tris)
  - public/models/speakers/sony-xp500/sony-xp500-lod1.glb (15k-35k tris)
  - public/models/speakers/sony-xp500/sony-xp500-lod2.glb (<10k tris)
  - assets/renders/sony/sony_{front,45deg,handle_closeup,grille_closeup,rear,top}.png
"""
from __future__ import annotations

import math
import os
import bpy
import bmesh
from mathutils import Vector, Matrix, Euler

ROOT = r"c:\Users\Loc\Downloads\ketnoi-loa"
TEX_DIR = os.path.join(ROOT, "assets", "textures", "speakers")
BLEND_PATH = os.path.join(ROOT, "assets", "blender", "Sony_XP500_Master.blend")
GLB_DIR = os.path.join(ROOT, "public", "models", "speakers", "sony-xp500")
RENDER_DIR = os.path.join(ROOT, "assets", "renders", "sony")

os.makedirs(os.path.dirname(BLEND_PATH), exist_ok=True)
os.makedirs(GLB_DIR, exist_ok=True)
os.makedirs(RENDER_DIR, exist_ok=True)

# Real physical dimensions in meters
W = 0.275
H = 0.572
D = 0.295
RX = W * 0.5  # 0.1375
RY = D * 0.5  # 0.1475


def squircle_xy(theta: float, rx: float, ry: float, p: float = 4.5) -> tuple[float, float]:
    """Smooth superellipse contour matching Sony SRS-XP500 rounded-square monobody."""
    c = math.cos(theta)
    s = math.sin(theta)
    exp = 2.0 / p
    x = math.copysign(abs(c) ** exp, c) * rx
    y = math.copysign(abs(s) ** exp, s) * ry
    return x, y


def clear_scene() -> None:
    """Clear current scene objects & orphan data WITHOUT resetting Blender addons/MCP server."""
    scene = bpy.context.scene
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    for col in list(bpy.data.collections):
        bpy.data.collections.remove(col)
    try:
        bpy.data.orphans_purge(do_local_ids=True, do_linked_ids=True, do_recursive=True)
    except Exception:
        for datablock in (bpy.data.meshes, bpy.data.curves, bpy.data.materials, bpy.data.lights, bpy.data.cameras, bpy.data.worlds):
            for item in list(datablock):
                if item.users == 0:
                    datablock.remove(item)
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0


def get_or_create_collection(name: str, parent=None):
    col = bpy.data.collections.get(name)
    if col is None:
        col = bpy.data.collections.new(name)
        if parent is None:
            bpy.context.scene.collection.children.link(col)
        else:
            parent.children.link(col)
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

    # 1. MAT_SONY_BLACK_PLASTIC — Rich deep obsidian-charcoal matte ABS polymer (matches refs/02-models.png)
    m_plastic = new_mat("MAT_SONY_BLACK_PLASTIC")
    nt = m_plastic.node_tree
    bsdf = get_bsdf(m_plastic)
    bsdf.inputs["Base Color"].default_value = (0.015, 0.016, 0.018, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.06
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.42
    if "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = 0.04
        bsdf.inputs["Coat Roughness"].default_value = 0.40

    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (6.0, 6.0, 6.0)
    nt.links.new(tc.outputs["UV"], mp.inputs["Vector"])

    tex_r = nt.nodes.new("ShaderNodeTexImage")
    tex_r.image = load_img("sony_plastic_roughness.png", "Non-Color")
    map_r = nt.nodes.new("ShaderNodeMapRange")
    map_r.inputs["From Min"].default_value = 0.0
    map_r.inputs["From Max"].default_value = 1.0
    map_r.inputs["To Min"].default_value = 0.42
    map_r.inputs["To Max"].default_value = 0.62
    nt.links.new(mp.outputs["Vector"], tex_r.inputs["Vector"])
    nt.links.new(tex_r.outputs["Color"], map_r.inputs["Value"])
    nt.links.new(map_r.outputs["Result"], bsdf.inputs["Roughness"])

    tex_n = nt.nodes.new("ShaderNodeTexImage")
    tex_n.image = load_img("sony_plastic_normal.png", "Non-Color")
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nmap.inputs["Strength"].default_value = 0.24
    nt.links.new(mp.outputs["Vector"], tex_n.inputs["Vector"])
    nt.links.new(tex_n.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    mats["plastic"] = m_plastic

    # 2. MAT_SONY_FINE_GRAIN — Darker slightly rougher polymer for bezel frames, seams & handle inner shell
    m_grain = new_mat("MAT_SONY_FINE_GRAIN")
    nt = m_grain.node_tree
    bsdf = get_bsdf(m_grain)
    bsdf.inputs["Base Color"].default_value = (0.011, 0.012, 0.014, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.08
    bsdf.inputs["Roughness"].default_value = 0.56
    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (6.5, 6.5, 6.5)
    nt.links.new(tc.outputs["UV"], mp.inputs["Vector"])
    tex_n = nt.nodes.new("ShaderNodeTexImage")
    tex_n.image = load_img("sony_plastic_normal.png", "Non-Color")
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nmap.inputs["Strength"].default_value = 0.48
    nt.links.new(mp.outputs["Vector"], tex_n.inputs["Vector"])
    nt.links.new(tex_n.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    mats["fine_grain"] = m_grain

    # 3. MAT_SONY_METAL_GRILLE — Wrap-around micro-perforated anodized dark steel (2K RGBA alpha-clip + normal + rough)
    m_grille = new_mat("MAT_SONY_METAL_GRILLE")
    nt = m_grille.node_tree
    bsdf = get_bsdf(m_grille)
    bsdf.inputs["Metallic"].default_value = 0.72
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.65

    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (1.15, 1.15, 1.0)
    nt.links.new(tc.outputs["UV"], mp.inputs["Vector"])

    tex_a = nt.nodes.new("ShaderNodeTexImage")
    tex_a.image = load_img("sony_grille_albedo.png", "sRGB")
    nt.links.new(mp.outputs["Vector"], tex_a.inputs["Vector"])
    nt.links.new(tex_a.outputs["Color"], bsdf.inputs["Base Color"])
    nt.links.new(tex_a.outputs["Alpha"], bsdf.inputs["Alpha"])

    tex_r = nt.nodes.new("ShaderNodeTexImage")
    tex_r.image = load_img("sony_grille_roughness.png", "Non-Color")
    nt.links.new(mp.outputs["Vector"], tex_r.inputs["Vector"])
    nt.links.new(tex_r.outputs["Color"], bsdf.inputs["Roughness"])

    tex_n = nt.nodes.new("ShaderNodeTexImage")
    tex_n.image = load_img("sony_grille_normal.png", "Non-Color")
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nmap.inputs["Strength"].default_value = 1.15
    nt.links.new(mp.outputs["Vector"], tex_n.inputs["Vector"])
    nt.links.new(tex_n.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    # Configure glTF-compliant MASK (alpha clip) without sorting issues
    if hasattr(m_grille, "blend_method"):
        try:
            m_grille.blend_method = "CLIP"
        except Exception:
            pass
    if hasattr(m_grille, "alpha_threshold"):
        m_grille.alpha_threshold = 0.45
    mats["grille"] = m_grille

    # 4. MAT_SONY_RUBBER — Deep matte soft-touch rubber (top control deck, rear IPX4 hatch, base feet)
    m_rubber = new_mat("MAT_SONY_RUBBER")
    nt = m_rubber.node_tree
    bsdf = get_bsdf(m_rubber)
    bsdf.inputs["Base Color"].default_value = (0.013, 0.014, 0.016, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.02
    bsdf.inputs["Roughness"].default_value = 0.80
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.30
    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (7.0, 7.0, 7.0)
    nt.links.new(tc.outputs["UV"], mp.inputs["Vector"])
    tex_n = nt.nodes.new("ShaderNodeTexImage")
    tex_n.image = load_img("bose_silicone_normal.png", "Non-Color")
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nmap.inputs["Strength"].default_value = 0.28
    nt.links.new(mp.outputs["Vector"], tex_n.inputs["Vector"])
    nt.links.new(tex_n.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    mats["rubber"] = m_rubber

    # 5. MAT_SONY_BAFFLE — Deep light-absorbing matte acoustic chamber behind grille
    m_baffle = new_mat("MAT_SONY_BAFFLE")
    bsdf = get_bsdf(m_baffle)
    bsdf.inputs["Base Color"].default_value = (0.010, 0.011, 0.013, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.05
    bsdf.inputs["Roughness"].default_value = 0.88
    mats["baffle"] = m_baffle

    # 6. MAT_SONY_DRIVER_CONE — Satin charcoal mica-reinforced X-Balanced diaphragm + tweeters
    m_cone = new_mat("MAT_SONY_DRIVER_CONE")
    bsdf = get_bsdf(m_cone)
    bsdf.inputs["Base Color"].default_value = (0.045, 0.048, 0.054, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.28
    bsdf.inputs["Roughness"].default_value = 0.42
    mats["driver_cone"] = m_cone

    # 7. MAT_SONY_DRIVER_SURROUND — Matte butyl rubber roll surround
    m_sur = new_mat("MAT_SONY_DRIVER_SURROUND")
    bsdf = get_bsdf(m_sur)
    bsdf.inputs["Base Color"].default_value = (0.020, 0.021, 0.024, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.04
    bsdf.inputs["Roughness"].default_value = 0.68
    mats["driver_surround"] = m_sur

    # 8. MAT_SONY_LOGO — Precision brushed silver chrome emblem
    m_logo = new_mat("MAT_SONY_LOGO")
    bsdf = get_bsdf(m_logo)
    bsdf.inputs["Base Color"].default_value = (0.86, 0.87, 0.90, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.96
    bsdf.inputs["Roughness"].default_value = 0.18
    mats["logo"] = m_logo

    # 9. MAT_SONY_ICON — Crisp satin silver-grey laser-etched button glyphs
    m_icon = new_mat("MAT_SONY_ICON")
    bsdf = get_bsdf(m_icon)
    bsdf.inputs["Base Color"].default_value = (0.62, 0.64, 0.68, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.15
    bsdf.inputs["Roughness"].default_value = 0.45
    mats["icon"] = m_icon

    # 10. MAT_SONY_LED_DIFFUSER — Rich molten amber-gold frosted polycarbonate indirect diffuser (matches refs/02-models.png)
    m_led = new_mat("MAT_SONY_LED_DIFFUSER")
    bsdf = get_bsdf(m_led)
    bsdf.inputs["Base Color"].default_value = (1.0, 0.45, 0.06, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.36
    bsdf.inputs["Metallic"].default_value = 0.0
    if "Emission Color" in bsdf.inputs:
        bsdf.inputs["Emission Color"].default_value = (1.0, 0.34, 0.025, 1.0)
        bsdf.inputs["Emission Strength"].default_value = 4.2
    mats["led_diffuser"] = m_led

    # 11. MAT_SONY_STATUS_LIGHT — Subtle warm white/amber power pinhole LED
    m_stat = new_mat("MAT_SONY_STATUS_LIGHT")
    bsdf = get_bsdf(m_stat)
    bsdf.inputs["Base Color"].default_value = (1.0, 0.85, 0.55, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.25
    if "Emission Color" in bsdf.inputs:
        bsdf.inputs["Emission Color"].default_value = (1.0, 0.72, 0.28, 1.0)
        bsdf.inputs["Emission Strength"].default_value = 3.2
    mats["status_led"] = m_stat

    # 12. MAT_SONY_SCREW — Dark anodized stainless hardware
    m_screw = new_mat("MAT_SONY_SCREW")
    bsdf = get_bsdf(m_screw)
    bsdf.inputs["Base Color"].default_value = (0.18, 0.19, 0.21, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.88
    bsdf.inputs["Roughness"].default_value = 0.34
    mats["screw"] = m_screw

    return mats


def create_loft_shell(
    name: str,
    rings_spec: list[tuple[float, float, float, float, float]],
    n_seg: int,
    col,
    mat,
    cap_bottom: bool = True,
    cap_top: bool = True,
    uv_scale: float = 2.0,
) -> bpy.types.Object:
    """Build a clean all-quad lofted squircle mesh with arc-length cylindrical UVs.
    Each ring_spec: (z, rx, ry, p_exp, y_offset).
    """
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    rings = []
    for z, rx, ry, p, y_off in rings_spec:
        ring = []
        for i in range(n_seg):
            theta = (2.0 * math.pi * i) / n_seg
            x, y = squircle_xy(theta, rx, ry, p)
            ring.append(bm.verts.new((x, y + y_off, z)))
        rings.append(ring)

    bm.verts.ensure_lookup_table()
    # Connect consecutive rings
    for r_idx in range(len(rings) - 1):
        r0 = rings[r_idx]
        r1 = rings[r_idx + 1]
        z0 = rings_spec[r_idx][0]
        z1 = rings_spec[r_idx + 1][0]
        for i in range(n_seg):
            j = (i + 1) % n_seg
            f = bm.faces.new((r0[i], r0[j], r1[j], r1[i]))
            u0 = (i / n_seg) * uv_scale
            u1 = ((i + 1) / n_seg) * uv_scale
            v0 = z0 * uv_scale
            v1 = z1 * uv_scale
            uvs = [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]
            for loop, uv in zip(f.loops, uvs):
                loop[uv_layer].uv = uv

    # Clean radial inset caps (avoid giant ngons so subdivision & shading stay spotless!)
    if cap_bottom and len(rings) > 0:
        r0 = rings[0]
        z0, rx0, ry0, p0, y_off0 = rings_spec[0]
        inner = [bm.verts.new((v.co.x * 0.55, (v.co.y - y_off0) * 0.55 + y_off0, z0)) for v in r0]
        center = bm.verts.new((0.0, y_off0, z0))
        for i in range(n_seg):
            j = (i + 1) % n_seg
            f1 = bm.faces.new((r0[j], r0[i], inner[i], inner[j]))
            f2 = bm.faces.new((inner[j], inner[i], center))
            for f in (f1, f2):
                for loop in f.loops:
                    loop[uv_layer].uv = (loop.vert.co.x * 3.0 + 0.5, loop.vert.co.y * 3.0 + 0.5)

    if cap_top and len(rings) > 0:
        rt = rings[-1]
        zt, rxt, ryt, pt, y_offt = rings_spec[-1]
        inner = [bm.verts.new((v.co.x * 0.55, (v.co.y - y_offt) * 0.55 + y_offt, zt)) for v in rt]
        center = bm.verts.new((0.0, y_offt, zt))
        for i in range(n_seg):
            j = (i + 1) % n_seg
            f1 = bm.faces.new((rt[i], rt[j], inner[j], inner[i]))
            f2 = bm.faces.new((inner[i], inner[j], center))
            for f in (f1, f2):
                for loop in f.loops:
                    loop[uv_layer].uv = (loop.vert.co.x * 3.0 + 0.5, loop.vert.co.y * 3.0 + 0.5)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    set_smooth(mesh)
    obj = bpy.data.objects.new(name, mesh)
    obj.data.materials.append(mat)
    link_to_col(obj, col)
    return obj


def build_sculpted_handle_arch(
    name: str,
    col,
    mat,
    is_top: bool,
    n_arc: int = 44,
    n_prof: int = 20,
) -> bpy.types.Object:
    """Build a TRUE seamless hollow sculpted arch bar flowing continuously from left side
    up/down across the perimeter to the right side, forming a clean open handle/cove cavity!

    Matches refs/02-models.png top-left, top-center & top-right:
    - Top handle rises seamlessly from the upper side shoulders (z=0.478) up to z=0.572,
      wrapping gracefully around the perimeter with a real open window in front (z=0.506..0.546)
      and a recessed rear/top grip arch over the top control deck!
    - Bottom arch forms the seamless perimeter base loop (z=0.008..0.036) with a recessed
      glowing open cove beneath the front grille!
    """
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")

    # Build a continuous closed perimeter collar ring around the outer squircle,
    # then sculpt the front arch opening cleanly by varying the arch thickness & vertical elevation!
    # Even cleaner: Build the left-to-right front-perimeter arch bridge PLUS rear perimeter arch
    # as a smooth swept tube along the true squircle path so there is ZERO boolean glitch!
    # Let's sweep an ergonomic rounded-stadium cross-section along the squircle perimeter
    # from front-left shoulder -> up over front/side -> across top -> down right shoulder!

    if is_top:
        # 1) Main continuous closed rim hoop at z = 0.544..0.572 spanning FULL squircle perimeter
        #    (gives the unmistakable continuous monobody top bezel seen in 02-models.png!)
        # 2) Two sculpted wide side shoulders bridging z = 0.466..0.556 smoothly on left & right sides
        #    forming BOTH the front illuminated cove opening AND the rear-top ergonomic carry handle!
        n_seg = 96
        z_bot = 0.542
        z_top = 0.572
        # Cross-section around the closed top hoop (ergonomic chamfered D-profile, 18 points)
        # Local (dr_out, dz) relative to outer squircle contour (RX, RY) at z_mid
        prof = []
        r_thk = 0.025  # radial wall thickness of top handle rail
        h_half = (z_top - z_bot) * 0.5  # 0.015
        z_mid = (z_top + z_bot) * 0.5   # 0.557
        for k in range(n_prof):
            ang = (2.0 * math.pi * k) / n_prof
            # Rounded stadium cross-section (flat smooth outer wall, ergonomic rounded inner grip!)
            ca = math.cos(ang)
            sa = math.sin(ang)
            # Squircle cross-section p=3.4 for crisp industrial bevel catch-light!
            dr = (math.copysign(abs(ca) ** (2.0 / 3.4), ca) - 1.0) * 0.5 * r_thk
            dz = math.copysign(abs(sa) ** (2.0 / 3.4), sa) * h_half
            prof.append((dr, dz))

        rings = []
        for i in range(n_seg):
            theta = (2.0 * math.pi * i) / n_seg
            ox, oy = squircle_xy(theta, RX * 0.992, RY * 0.992, 4.5)
            # Outward unit normal in XY
            eps = 0.002
            ox2, oy2 = squircle_xy(theta + eps, RX * 0.992, RY * 0.992, 4.5)
            tx, ty = ox2 - ox, oy2 - oy
            tlen = math.hypot(tx, ty) + 1e-12
            nx, ny = ty / tlen, -tx / tlen  # outward normal (CCW theta -> right normal is outward)
            # Subtle crown arch: front handle center slightly higher by +2.5 mm for sculptural grace
            front_factor = max(0.0, -math.sin(theta))
            z_lift = 0.0022 * (front_factor ** 1.6)
            # Slightly thicker rear grip bar (+8 mm radial depth at rear y > 0)
            rear_factor = max(0.0, math.sin(theta))
            thick_mul = 1.0 + 0.35 * (rear_factor ** 2.0)

            ring = []
            for dr, dz in prof:
                px = ox + nx * (dr * thick_mul)
                py = oy + ny * (dr * thick_mul)
                pz = z_mid + dz + z_lift
                ring.append(bm.verts.new((px, py, pz)))
            rings.append(ring)

        for i in range(n_seg):
            j = (i + 1) % n_seg
            for k in range(n_prof):
                k2 = (k + 1) % n_prof
                f = bm.faces.new((rings[i][k], rings[j][k], rings[j][k2], rings[i][k2]))
                for loop in f.loops:
                    loop[uv_layer].uv = (i / n_seg * 3.0, k / n_prof)

        # Build the two sculpted monolithic side shoulder pillars seamlessly connecting
        # main body (z = 0.460) up into the top handle hoop (z = 0.557), leaving:
        #   - Wide open glowing front arch window (front x in [-0.098, +0.098], z in [0.504, 0.543])
        #   - Wide open rear carry handle pass-through (rear x in [-0.095, +0.095], z in [0.504, 0.543])
        for side_sign in (-1.0, 1.0):
            # Sweep 9 vertical slices from z=0.456 to z=0.558 covering the side sector
            # Side angle: right side centered at theta = 0, left side centered at theta = pi
            th_center = 0.0 if side_sign > 0 else math.pi
            z_levels = [0.460, 0.476, 0.492, 0.506, 0.520, 0.534, 0.546, 0.554]
            # Half-angular width tapers gracefully around the arch cutout to form silky organic arch fillets!
            half_spans = [0.54, 0.50, 0.44, 0.37, 0.34, 0.37, 0.45, 0.52]
            n_w = 24
            wall_t = 0.024

            slice_rings = []
            for z_cur, hspan in zip(z_levels, half_spans):
                pts = []
                # Outer arc flush with hoop radius (RX * 0.992, RY * 0.992) -> zero seam step!
                for a_i in range(n_w):
                    u = -1.0 + 2.0 * a_i / (n_w - 1)
                    th = th_center + u * hspan
                    ox, oy = squircle_xy(th, RX * 0.992, RY * 0.992, 4.5)
                    pts.append((ox, oy, z_cur))
                # Clean rounded rear/front cap transition into smooth inner arc
                for a_i in range(n_w - 1, -1, -1):
                    u = -1.0 + 2.0 * a_i / (n_w - 1)
                    th = th_center + u * (hspan * 0.94)
                    ox, oy = squircle_xy(th, RX * 0.992 - wall_t, RY * 0.992 - wall_t * 0.60, 4.3)
                    pts.append((ox, oy, z_cur))
                slice_rings.append([bm.verts.new(p) for p in pts])

            ring_len = len(slice_rings[0])
            for s_i in range(len(slice_rings) - 1):
                r0 = slice_rings[s_i]
                r1 = slice_rings[s_i + 1]
                for k in range(ring_len):
                    k2 = (k + 1) % ring_len
                    f = bm.faces.new((r0[k], r0[k2], r1[k2], r1[k]))
                    for loop in f.loops:
                        loop[uv_layer].uv = (k / ring_len * 2.0, s_i / len(slice_rings))
            # Keep top/bottom ends open inside merged shell to prevent Catmull-Clark ngon pinching!
            pass
    else:
        # BOTTOM FOOT ARCH & ILLUMINATED LOWER COVE (z = 0.006 .. 0.078)
        # Continuous rounded base perimeter ring (z = 0.006 .. 0.032) + seamless left/right side
        # foot pillars (z = 0.022 .. 0.088) framing the iconic recessed front amber light cove!
        n_seg = 96
        z_bot = 0.006
        z_top = 0.033
        r_thk = 0.032
        h_half = (z_top - z_bot) * 0.5
        z_mid = (z_top + z_bot) * 0.5

        prof = []
        for k in range(n_prof):
            ang = (2.0 * math.pi * k) / n_prof
            ca = math.cos(ang)
            sa = math.sin(ang)
            dr = (math.copysign(abs(ca) ** (2.0 / 3.4), ca) - 1.0) * 0.5 * r_thk
            dz = math.copysign(abs(sa) ** (2.0 / 3.4), sa) * h_half
            prof.append((dr, dz))

        rings = []
        for i in range(n_seg):
            theta = (2.0 * math.pi * i) / n_seg
            ox, oy = squircle_xy(theta, RX * 0.990, RY * 0.990, 4.5)
            eps = 0.002
            ox2, oy2 = squircle_xy(theta + eps, RX * 0.990, RY * 0.990, 4.5)
            tx, ty = ox2 - ox, oy2 - oy
            tlen = math.hypot(tx, ty) + 1e-12
            nx, ny = ty / tlen, -tx / tlen
            ring = []
            for dr, dz in prof:
                ring.append(bm.verts.new((ox + nx * dr, oy + ny * dr, z_mid + dz)))
            rings.append(ring)

        for i in range(n_seg):
            j = (i + 1) % n_seg
            for k in range(n_prof):
                k2 = (k + 1) % n_prof
                f = bm.faces.new((rings[i][k], rings[j][k], rings[j][k2], rings[i][k2]))
                for loop in f.loops:
                    loop[uv_layer].uv = (i / n_seg * 3.0, k / n_prof)

        # Solid recessed base floor plate closing the bottom of the lower light cove (z = 0.008..0.031)
        # so the warm amber lower LED reflects beautifully across the curved dark inner floor!
        floor_specs = [
            (0.008, RX * 0.93, RY * 0.93, 4.4, 0.0),
            (0.022, RX * 0.95, RY * 0.95, 4.4, 0.0),
            (0.031, RX * 0.90, RY * 0.90, 4.3, 0.006),
        ]
        f_rings = []
        for z, rx, ry, p, yo in floor_specs:
            f_rings.append([bm.verts.new((squircle_xy(2 * math.pi * i / 64, rx, ry, p)[0],
                                          squircle_xy(2 * math.pi * i / 64, rx, ry, p)[1] + yo, z))
                            for i in range(64)])
        for r_i in range(len(f_rings) - 1):
            for i in range(64):
                j = (i + 1) % 64
                f = bm.faces.new((f_rings[r_i][i], f_rings[r_i][j], f_rings[r_i + 1][j], f_rings[r_i + 1][i]))
                for loop in f.loops:
                    loop[uv_layer].uv = (i / 64.0 * 2.0, r_i * 0.5)
        # Cap top surface of lower cove floor cleanly
        ctr = bm.verts.new((0.0, 0.006, 0.031))
        top_r = f_rings[-1]
        for i in range(64):
            j = (i + 1) % 64
            f = bm.faces.new((top_r[i], top_r[j], ctr))
            for loop in f.loops:
                loop[uv_layer].uv = (loop.vert.co.x * 3.0 + 0.5, loop.vert.co.y * 3.0 + 0.5)
        ctr_b = bm.verts.new((0.0, 0.0, 0.008))
        bot_r = f_rings[0]
        for i in range(64):
            j = (i + 1) % 64
            bm.faces.new((bot_r[j], bot_r[i], ctr_b))

        # Side + Rear lower skirt connecting z = 0.020 up to main body z = 0.084, leaving ONLY
        # the sleek recessed front light opening (theta around -pi/2, x in [-0.098, +0.098]) open!
        z_levels = [0.020, 0.030, 0.044, 0.056, 0.068, 0.078, 0.088]
        # Arc spans around back & sides: theta from -0.22*pi through +pi/2 to +1.22*pi
        # Front gap tapers wider in the middle z=0.048 to create smooth rounded corner cutouts!
        gap_halfs = [0.16, 0.25, 0.34, 0.35, 0.30, 0.20, 0.10]
        n_arc_pts = 44
        wall_t = 0.030
        s_rings = []
        for z_cur, g_half in zip(z_levels, gap_halfs):
            th_start = -math.pi * 0.5 + g_half
            th_end = math.pi * 1.5 - g_half
            pts = []
            for a_i in range(n_arc_pts):
                t = a_i / (n_arc_pts - 1)
                th = th_start + (th_end - th_start) * t
                ox, oy = squircle_xy(th, RX * 0.996, RY * 0.996, 4.5)
                pts.append((ox, oy, z_cur))
            for a_i in range(n_arc_pts - 1, -1, -1):
                t = a_i / (n_arc_pts - 1)
                th = th_start + (th_end - th_start) * t
                ox, oy = squircle_xy(th, RX * 0.996 - wall_t, RY * 0.996 - wall_t, 4.2)
                pts.append((ox, oy, z_cur))
            s_rings.append([bm.verts.new(p) for p in pts])

        rlen = len(s_rings[0])
        for s_i in range(len(s_rings) - 1):
            r0, r1 = s_rings[s_i], s_rings[s_i + 1]
            for k in range(rlen):
                k2 = (k + 1) % rlen
                f = bm.faces.new((r0[k], r0[k2], r1[k2], r1[k]))
                for loop in f.loops:
                    loop[uv_layer].uv = (k / rlen * 3.0, s_i / len(s_rings))
        bm.faces.new(list(reversed(s_rings[0])))
        bm.faces.new(s_rings[-1])

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    set_smooth(mesh)
    obj = bpy.data.objects.new(name, mesh)
    obj.data.materials.append(mat)
    link_to_col(obj, col)
    return obj


def build_front_grille_and_bezel(col, mats) -> tuple[bpy.types.Object, bpy.types.Object]:
    """Build curved wrap-around micro-perforated metal grille (SONY_GRILLE) and
    recessed shadow-gap bezel frame (SONY_GRILLE_FRAME) with isotropic arc-length UVs.
    """
    # Front wrap sector: centered at -pi/2 (-Y front), spanning +-54 deg around front corners!
    th_half = math.radians(53.0)
    z_bot = 0.080
    z_top = 0.456
    n_u = 64
    n_v = 48

    # Precompute arc length along squircle front sector for ZERO UV stretching
    thetas = [-math.pi * 0.5 - th_half + (2.0 * th_half * i) / (n_u - 1) for i in range(n_u)]
    arc_pts = [squircle_xy(th, RX * 1.003, RY * 1.003, 4.5) for th in thetas]
    cum_u = [0.0]
    for i in range(1, n_u):
        cum_u.append(cum_u[-1] + math.hypot(arc_pts[i][0] - arc_pts[i - 1][0], arc_pts[i][1] - arc_pts[i - 1][1]))
    total_arc = cum_u[-1]  # ~0.34 m
    grille_h = z_top - z_bot  # 0.376 m

    # Build curved front perforated metal grille with smooth superellipse-rounded corners & edge tuck
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    grid = []
    for vi in range(n_v):
        tv = vi / (n_v - 1)
        sv = tv * 2.0 - 1.0  # -1..+1
        # Gentle vertical barrel crown (+1.8 mm at middle)
        crown = math.sin(tv * math.pi) * 0.0018

        row = []
        for ui in range(n_u):
            tu = ui / (n_u - 1)
            su = tu * 2.0 - 1.0  # -1..+1
            # Map square (su, sv) smoothly inside a rounded rectangle contour (corner radius ~0.12 in normalized UV)
            r_c = 0.12
            dx_c = max(0.0, abs(su) - (1.0 - r_c))
            dy_c = max(0.0, abs(sv) - (1.0 - r_c))
            dist_c = math.hypot(dx_c, dy_c)
            if dist_c > r_c:
                # Pull corner vertices cleanly onto the smooth rounded corner arc!
                scale_c = r_c / dist_c
                su_r = math.copysign((1.0 - r_c) + dx_c * scale_c, su)
                sv_r = math.copysign((1.0 - r_c) + dy_c * scale_c, sv)
            else:
                su_r, sv_r = su, sv

            # Evaluate squircle position at rounded angular parameter su_r
            th_r = -math.pi * 0.5 + su_r * th_half
            x, y = squircle_xy(th_r, RX * 1.001, RY * 1.001, 4.5)
            z = z_bot + grille_h * (sv_r * 0.5 + 0.5)

            # Smooth perimeter edge tuck into recessed dark bezel channel
            edge_d = min(1.0 - abs(su), 1.0 - abs(sv))
            tuck = ((1.0 - min(1.0, edge_d / 0.045)) ** 2) * 0.0065
            scale = 1.0 + (crown - tuck) / max(RX, 0.01)
            row.append((bm.verts.new((x * scale, y * scale, z)), su_r, sv_r))
        grid.append(row)

    # Isotropic UV tiling: 1.0 UV tile covers ~0.34 m x 0.34 m -> zero distortion even at rounded corners!
    tile_m = 0.34
    for vi in range(n_v - 1):
        for ui in range(n_u - 1):
            c00 = grid[vi][ui]
            c10 = grid[vi][ui + 1]
            c11 = grid[vi + 1][ui + 1]
            c01 = grid[vi + 1][ui]
            f = bm.faces.new((c00[0], c10[0], c11[0], c01[0]))
            for loop, cell in zip(f.loops, (c00, c10, c11, c01)):
                u_val = (cell[1] * 0.5 + 0.5) * total_arc / tile_m
                v_val = (cell[2] * 0.5 + 0.5) * grille_h / tile_m
                loop[uv_layer].uv = (u_val, v_val)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new("SONY_GRILLE")
    bm.to_mesh(mesh)
    bm.free()
    set_smooth(mesh)
    grille_obj = bpy.data.objects.new("SONY_GRILLE", mesh)
    grille_obj.data.materials.append(mats["grille"])
    link_to_col(grille_obj, col)

    # Recessed dark bezel perimeter channel framing the grille (creates crisp 2.5 mm shadow line!)
    bm_f = bmesh.new()
    uv_f = bm_f.loops.layers.uv.new("UVMap")
    # Build continuous thin curved trim strips at top, bottom, left, right edges of grille opening
    frame_depth = 0.009
    # Top & bottom horizontal curved bezel lips
    for z_edge, dz in [(z_top + 0.003, 0.007), (z_bot - 0.003, -0.007)]:
        outer_r, inner_r = [], []
        for ui in range(n_u):
            x, y = arc_pts[ui]
            outer_r.append(bm_f.verts.new((x * 0.999, y * 0.999, z_edge + dz)))
            inner_r.append(bm_f.verts.new((x * 0.945, y * 0.945, z_edge)))
        for ui in range(n_u - 1):
            f = bm_f.faces.new((outer_r[ui], outer_r[ui + 1], inner_r[ui + 1], inner_r[ui]))
            for loop in f.loops:
                loop[uv_f].uv = (ui / n_u, 0.5)
    # Left & right vertical recessed seam channels
    for th_edge in (-math.pi * 0.5 - th_half - 0.015, -math.pi * 0.5 + th_half + 0.015):
        ox, oy = squircle_xy(th_edge, RX * 1.001, RY * 1.001, 4.5)
        ix, iy = squircle_xy(th_edge, RX * 0.960, RY * 0.960, 4.5)
        v_out = [bm_f.verts.new((ox, oy, z_bot + grille_h * i / 16.0)) for i in range(17)]
        v_in = [bm_f.verts.new((ix, iy, z_bot + grille_h * i / 16.0)) for i in range(17)]
        for i in range(16):
            f = bm_f.faces.new((v_out[i], v_out[i + 1], v_in[i + 1], v_in[i]))
            for loop in f.loops:
                loop[uv_f].uv = (0.5, i / 16.0)

    bmesh.ops.recalc_face_normals(bm_f, faces=bm_f.faces)
    mesh_f = bpy.data.meshes.new("SONY_GRILLE_FRAME")
    bm_f.to_mesh(mesh_f)
    bm_f.free()
    set_smooth(mesh_f)
    frame_obj = bpy.data.objects.new("SONY_GRILLE_FRAME", mesh_f)
    frame_obj.data.materials.append(mats["fine_grain"])
    link_to_col(frame_obj, col)
    return grille_obj, frame_obj


def build_internal_drivers(col, mats) -> list[bpy.types.Object]:
    """Build dark recessed acoustic baffle + dual 140x140mm X-Balanced woofers + dual 50mm tweeters
    mounted cleanly 12mm behind the perforated metal front grille!
    """
    objs = []

    # 1. Dark recessed acoustic baffle plate behind grille (y = -0.130)
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new("UVMap")
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=(0.228, 0.018, 0.382), verts=bm.verts)
    bmesh.ops.translate(bm, vec=(0.0, -0.118, 0.268), verts=bm.verts)
    for f in bm.faces:
        for l in f.loops:
            l[uv].uv = (l.vert.co.x * 3.0 + 0.5, l.vert.co.z * 2.0)
    mesh = bpy.data.meshes.new("SONY_BAFFLE")
    bm.to_mesh(mesh)
    bm.free()
    baffle = bpy.data.objects.new("SONY_BAFFLE", mesh)
    baffle.data.materials.append(mats["baffle"])
    link_to_col(baffle, col)
    objs.append(baffle)

    # 2. Dual 140mm x 140mm X-Balanced Woofers (non-circular rounded-square Sony diaphragms!)
    for idx, (wname, z_ctr) in enumerate([("SONY_WOOFER_TOP", 0.335), ("SONY_WOOFER_BOTTOM", 0.178)]):
        # Rubber rolled surround + rounded-square X-Balanced cone diaphragm
        bm_s = bmesh.new()
        uv_s = bm_s.loops.layers.uv.new("UVMap")
        n_seg = 56
        # Radial profile from outer mount flange -> rolled rubber surround -> depressed cone -> center dust cap
        # (radius_scale, y_offset_from_baffle, is_cone)
        profile = [
            (0.072, 0.000),  # flange outer
            (0.068, -0.002), # surround outer edge
            (0.062, -0.007), # surround roll peak
            (0.056, -0.002), # surround inner valley
            (0.044, 0.007),  # recessed cone mid
            (0.024, 0.014),  # cone throat
            (0.014, 0.011),  # dust-cap shoulder
            (0.004, 0.008),  # dust-cap dome
        ]
        rings = []
        for r_rad, dy in profile:
            ring = []
            for i in range(n_seg):
                th = 2.0 * math.pi * i / n_seg
                # X-Balanced rounded-square exponent p=3.8 (wider surface area than circle!)
                x, dz = squircle_xy(th, r_rad, r_rad * 0.96, 3.8)
                ring.append(bm_s.verts.new((x, -0.128 + dy, z_ctr + dz)))
            rings.append(ring)

        for r_i in range(len(rings) - 1):
            for i in range(n_seg):
                j = (i + 1) % n_seg
                f = bm_s.faces.new((rings[r_i][i], rings[r_i][j], rings[r_i + 1][j], rings[r_i + 1][i]))
                f.material_index = 0 if r_i < 3 else 1  # 0=rubber surround, 1=mica cone
                for loop in f.loops:
                    loop[uv_s].uv = (i / n_seg, r_i / len(rings))
        ctr_v = bm_s.verts.new((0.0, -0.128 + 0.007, z_ctr))
        for i in range(n_seg):
            j = (i + 1) % n_seg
            f = bm_s.faces.new((rings[-1][i], rings[-1][j], ctr_v))
            f.material_index = 1
            for loop in f.loops:
                loop[uv_s].uv = (0.5, 0.5)

        bmesh.ops.recalc_face_normals(bm_s, faces=bm_s.faces)
        m_w = bpy.data.meshes.new(wname)
        bm_s.to_mesh(m_w)
        bm_s.free()
        set_smooth(m_w)
        w_obj = bpy.data.objects.new(wname, m_w)
        w_obj.data.materials.append(mats["driver_surround"])
        w_obj.data.materials.append(mats["driver_cone"])
        link_to_col(w_obj, col)
        objs.append(w_obj)

    # 3. Dual 50mm Front High-Efficiency Tweeters (symmetrical upper front waveguide + dome)
    for tname, x_ctr in [("SONY_TWEETER_LEFT", -0.064), ("SONY_TWEETER_RIGHT", 0.064)]:
        z_ctr = 0.422
        bm_t = bmesh.new()
        uv_t = bm_t.loops.layers.uv.new("UVMap")
        n_seg = 36
        t_prof = [
            (0.025, 0.000),
            (0.021, -0.003),
            (0.015, 0.003),
            (0.010, -0.001),
            (0.005, -0.004),
        ]
        rings = []
        for rad, dy in t_prof:
            rings.append([
                bm_t.verts.new((x_ctr + rad * math.cos(2 * math.pi * i / n_seg),
                                -0.128 + dy,
                                z_ctr + rad * math.sin(2 * math.pi * i / n_seg)))
                for i in range(n_seg)
            ])
        for r_i in range(len(rings) - 1):
            for i in range(n_seg):
                j = (i + 1) % n_seg
                f = bm_t.faces.new((rings[r_i][i], rings[r_i][j], rings[r_i + 1][j], rings[r_i + 1][i]))
                for loop in f.loops:
                    loop[uv_t].uv = (i / n_seg, r_i / len(rings))
        ctr = bm_t.verts.new((x_ctr, -0.128 - 0.005, z_ctr))
        for i in range(n_seg):
            j = (i + 1) % n_seg
            bm_t.faces.new((rings[-1][i], rings[-1][j], ctr))
        bmesh.ops.recalc_face_normals(bm_t, faces=bm_t.faces)
        m_t = bpy.data.meshes.new(tname)
        bm_t.to_mesh(m_t)
        bm_t.free()
        set_smooth(m_t)
        t_obj = bpy.data.objects.new(tname, m_t)
        t_obj.data.materials.append(mats["driver_cone"])
        link_to_col(t_obj, col)
        objs.append(t_obj)

    return objs


def build_sony_logo(col, mats) -> bpy.types.Object:
    """Crisp 3D serif 'SONY' brushed chrome wordmark curving slightly on the upper front forehead bezel."""
    font_curve = bpy.data.curves.new(type="FONT", name="SONY_LOGO_Curve")
    font_curve.body = "SONY"
    font_curve.size = 0.0175
    font_curve.resolution_u = 4
    font_curve.space_character = 1.18
    font_curve.align_x = "CENTER"
    font_curve.align_y = "CENTER"
    font_curve.extrude = 0.0010
    font_curve.bevel_depth = 0.00028
    font_curve.bevel_resolution = 1

    # Try loading Georgia Bold / Times New Roman Bold on Windows for authentic Sony serif typography!
    for font_path in (
        r"C:\Windows\Fonts\georgiab.ttf",
        r"C:\Windows\Fonts\timesbd.ttf",
        r"C:\Windows\Fonts\cambriab.ttf",
    ):
        if os.path.exists(font_path):
            try:
                font_curve.font = bpy.data.fonts.load(font_path)
                break
            except Exception:
                pass

    txt_obj = bpy.data.objects.new("SONY_LOGO", font_curve)
    link_to_col(txt_obj, col)
    # Orient facing -Y (front) at forehead bezel z = 0.483
    txt_obj.rotation_euler = (math.pi * 0.5, 0.0, 0.0)
    txt_obj.location = (0.0, -RY * 0.996 - 0.0005, 0.482)

    # Convert to clean real mesh so glTF exports crisp 3D chrome letters directly!
    bpy.ops.object.select_all(action="DESELECT")
    txt_obj.select_set(True)
    bpy.context.view_layer.objects.active = txt_obj
    bpy.ops.object.convert(target="MESH")
    logo_obj = bpy.context.active_object
    logo_obj.name = "SONY_LOGO"

    # Gently conform logo vertices to front forehead curvature so outer letters never float!
    mesh = logo_obj.data
    mat_w = logo_obj.matrix_world
    mat_inv = mat_w.inverted()
    for v in mesh.vertices:
        wp = mat_w @ v.co
        # Front squircle surface Y at wp.x
        u_x = max(-0.95, min(0.95, wp.x / RX))
        surf_y = -RY * (max(0.0, 1.0 - abs(u_x) ** 4.5) ** (1.0 / 4.5))
        # Preserve original extrusion offset relative to -RY
        depth_delta = wp.y - (-RY * 0.996)
        wp.y = surf_y + depth_delta
        v.co = mat_inv @ wp
    mesh.update()
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    logo_obj.data.materials.clear()
    logo_obj.data.materials.append(mats["logo"])
    return logo_obj


def build_top_controls(col, mats) -> list[bpy.types.Object]:
    """Recessed soft-touch rubber top control deck cleanly visible on the upper plateau (z=0.502),
    matching refs/02-models.png top-center with tactile buttons (Power, BT, Play/Pause, Vol-, Vol+,
    MEGA BASS, LIGHT, PARTY) + crisp silver icon glyphs + SONY_STATUS_LIGHT indicator LED!
    """
    objs = []
    z_deck = 0.5015

    # 1. Flush stadium rubber control island with subtle raised perimeter lip (SONY_TOP_CONTROLS)
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new("UVMap")
    n_seg = 56
    pad_specs = [
        (z_deck - 0.004, 0.092, 0.058, 3.8, -0.010),
        (z_deck + 0.0025, 0.090, 0.056, 3.8, -0.010),
        (z_deck + 0.0042, 0.086, 0.052, 3.8, -0.010),
    ]
    rings = []
    for z, rx, ry, p, yo in pad_specs:
        rings.append([bm.verts.new((squircle_xy(2 * math.pi * i / n_seg, rx, ry, p)[0],
                                    squircle_xy(2 * math.pi * i / n_seg, rx, ry, p)[1] + yo, z))
                      for i in range(n_seg)])
    for r_i in range(len(rings) - 1):
        for i in range(n_seg):
            j = (i + 1) % n_seg
            f = bm.faces.new((rings[r_i][i], rings[r_i][j], rings[r_i + 1][j], rings[r_i + 1][i]))
            for loop in f.loops:
                loop[uv].uv = (i / n_seg, r_i * 0.5)
    ctr = bm.verts.new((0.0, -0.012, z_deck + 0.005))
    for i in range(n_seg):
        j = (i + 1) % n_seg
        f = bm.faces.new((rings[-1][i], rings[-1][j], ctr))
        for loop in f.loops:
            loop[uv].uv = (loop.vert.co.x * 5.0 + 0.5, loop.vert.co.y * 5.0 + 0.5)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    m_deck = bpy.data.meshes.new("SONY_TOP_CONTROLS")
    bm.to_mesh(m_deck)
    bm.free()
    set_smooth(m_deck)
    deck_obj = bpy.data.objects.new("SONY_TOP_CONTROLS", m_deck)
    deck_obj.data.materials.append(mats["rubber"])
    link_to_col(deck_obj, col)
    objs.append(deck_obj)

    # 2. Individual tactile raised rubber keycaps with crisp recessed gaps + silver icon caps
    # Main front row matching Sony XP500 & 02-models.png: Power, BT, Play/Pause, Vol-, Vol+
    main_buttons = [
        ("PWR",  -0.058, -0.024, 0.0115),
        ("BT",   -0.029, -0.024, 0.0115),
        ("PLAY",  0.000, -0.024, 0.0125),
        ("VOLDN", 0.029, -0.024, 0.0115),
        ("VOLUP", 0.058, -0.024, 0.0115),
    ]
    # Secondary rear row: MEGA BASS, LIGHT/STAMINA, PARTY CONNECT
    sub_buttons = [
        ("MBASS", -0.038, 0.010, 0.0105),
        ("LIGHT",  0.000, 0.010, 0.0105),
        ("PARTY",  0.038, 0.010, 0.0105),
    ]

    bm_b = bmesh.new()
    uv_b = bm_b.loops.layers.uv.new("UVMap")
    for bname, bx, by, brad in main_buttons + sub_buttons:
        # Chamfered cylindrical tactile rubber keycap cleanly visible above z_deck+0.0042
        res = bmesh.ops.create_cone(
            bm_b,
            cap_ends=True,
            cap_tris=False,
            segments=24,
            radius1=brad,
            radius2=brad * 0.88,
            depth=0.0032,
            matrix=Matrix.Translation((bx, by, z_deck + 0.0056)),
        )
        for v in res["verts"]:
            for f in v.link_faces:
                f.material_index = 0
                for loop in f.loops:
                    loop[uv_b].uv = (0.5, 0.5)

        # Crisp raised silver tactile glyph geometry on top of each keycap!
        gz = z_deck + 0.0074
        if bname == "PWR":
            # Authentic open Power arc + top vertical stem (⏻)
            arc_n = 14
            r_in, r_out = 0.0029, 0.0041
            for k in range(arc_n):
                a0 = math.radians(125.0 + (290.0 * k) / arc_n)
                a1 = math.radians(125.0 + (290.0 * (k + 1)) / arc_n)
                v0 = bm_b.verts.new((bx + r_in * math.cos(a0), by + r_in * math.sin(a0), gz + 0.0003))
                v1 = bm_b.verts.new((bx + r_out * math.cos(a0), by + r_out * math.sin(a0), gz + 0.0003))
                v2 = bm_b.verts.new((bx + r_out * math.cos(a1), by + r_out * math.sin(a1), gz + 0.0003))
                v3 = bm_b.verts.new((bx + r_in * math.cos(a1), by + r_in * math.sin(a1), gz + 0.0003))
                f = bm_b.faces.new((v0, v1, v2, v3))
                f.material_index = 1
            g = bmesh.ops.create_cube(bm_b, size=1.0,
                                      matrix=Matrix.Translation((bx, by + 0.0024, gz)) @ Matrix.Diagonal((0.0012, 0.0042, 0.0006, 1.0)))
            for v in g["verts"]:
                for f in v.link_faces:
                    f.material_index = 1
        elif bname == "VOLDN":
            g = bmesh.ops.create_cube(bm_b, size=1.0,
                                      matrix=Matrix.Translation((bx, by, gz)) @ Matrix.Diagonal((0.0075, 0.0014, 0.0006, 1.0)))
            for v in g["verts"]:
                for f in v.link_faces:
                    f.material_index = 1
        elif bname == "VOLUP":
            for sx, sy in [(0.0075, 0.0014), (0.0014, 0.0075)]:
                g = bmesh.ops.create_cube(bm_b, size=1.0,
                                          matrix=Matrix.Translation((bx, by, gz)) @ Matrix.Diagonal((sx, sy, 0.0006, 1.0)))
                for v in g["verts"]:
                    for f in v.link_faces:
                        f.material_index = 1
        elif bname == "PLAY":
            # Play triangle pointing RIGHT (▶) + twin pause bars (||)
            g1 = bmesh.ops.create_cone(bm_b, cap_ends=True, segments=3, radius1=0.0034, radius2=0.0034, depth=0.0006,
                                       matrix=Matrix.Translation((bx - 0.0024, by, gz)) @ Matrix.Rotation(-math.pi * 0.5, 4, "Z"))
            g2 = bmesh.ops.create_cube(bm_b, size=1.0,
                                       matrix=Matrix.Translation((bx + 0.0018, by, gz)) @ Matrix.Diagonal((0.0011, 0.0052, 0.0006, 1.0)))
            g3 = bmesh.ops.create_cube(bm_b, size=1.0,
                                       matrix=Matrix.Translation((bx + 0.0040, by, gz)) @ Matrix.Diagonal((0.0011, 0.0052, 0.0006, 1.0)))
            for g in (g1, g2, g3):
                for v in g["verts"]:
                    for f in v.link_faces:
                        f.material_index = 1
        elif bname == "BT":
            # Crisp Bluetooth rune silhouette (vertical spine + twin chevrons)
            g1 = bmesh.ops.create_cube(bm_b, size=1.0,
                                       matrix=Matrix.Translation((bx, by, gz)) @ Matrix.Diagonal((0.0011, 0.0072, 0.0006, 1.0)))
            g2 = bmesh.ops.create_cube(bm_b, size=1.0,
                                       matrix=Matrix.Translation((bx + 0.0004, by + 0.0014, gz)) @ Matrix.Rotation(math.radians(42), 4, "Z") @ Matrix.Diagonal((0.0048, 0.0010, 0.0006, 1.0)))
            g3 = bmesh.ops.create_cube(bm_b, size=1.0,
                                       matrix=Matrix.Translation((bx + 0.0004, by - 0.0014, gz)) @ Matrix.Rotation(math.radians(-42), 4, "Z") @ Matrix.Diagonal((0.0048, 0.0010, 0.0006, 1.0)))
            for g in (g1, g2, g3):
                for v in g["verts"]:
                    for f in v.link_faces:
                        f.material_index = 1
        else:
            # Crisp pill tactile emblem for MEGA BASS, LIGHT, PARTY
            sx = 0.0068 if bname in ("MBASS", "PARTY") else 0.0042
            sy = 0.0018 if bname in ("MBASS", "PARTY") else 0.0042
            g = bmesh.ops.create_cube(bm_b, size=1.0,
                                      matrix=Matrix.Translation((bx, by, gz)) @ Matrix.Diagonal((sx, sy, 0.0006, 1.0)))
            for v in g["verts"]:
                for f in v.link_faces:
                    f.material_index = 1

    bmesh.ops.recalc_face_normals(bm_b, faces=bm_b.faces)
    m_btns = bpy.data.meshes.new("SONY_TOP_BUTTONS")
    bm_b.to_mesh(m_btns)
    bm_b.free()
    set_smooth(m_btns)
    btns_obj = bpy.data.objects.new("SONY_TOP_BUTTONS", m_btns)
    btns_obj.data.materials.append(mats["fine_grain"])
    btns_obj.data.materials.append(mats["icon"])
    link_to_col(btns_obj, col)
    objs.append(btns_obj)

    # 3. SONY_STATUS_LIGHT — Subtle pinhole indicator LED right next to Power button
    bm_st = bmesh.new()
    bmesh.ops.create_uvsphere(bm_st, u_segments=16, v_segments=10, radius=0.0024,
                              matrix=Matrix.Translation((-0.058, -0.040, z_deck + 0.0056)) @ Matrix.Diagonal((1.0, 1.0, 0.45, 1.0)))
    m_st = bpy.data.meshes.new("SONY_STATUS_LIGHT")
    bm_st.to_mesh(m_st)
    bm_st.free()
    set_smooth(m_st)
    st_obj = bpy.data.objects.new("SONY_STATUS_LIGHT", m_st)
    st_obj.data.materials.append(mats["status_led"])
    link_to_col(st_obj, col)
    objs.append(st_obj)

    return objs


def build_rear_panel_and_feet(col, mats) -> list[bpy.types.Object]:
    """Build authentic Sony SRS-XP500 rear panel (IPX4 rubber terminal hatch, recessed port bay,
    rear vent louvers, stainless fastener bosses, rear spec plate) + bottom non-slip rubber feet!
    """
    objs = []

    # 1. SONY_REAR_PANEL — Thick IPX4 rubber port hatch + recessed perimeter gasket + pull-tab
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new("UVMap")
    # Hatch spans x in [-0.052, +0.052], z in [0.095, 0.278] on rear face y ≈ +RY
    n_seg = 40
    # Outer bezel groove + proud rubber hatch lid with smooth bevel
    hatch_specs = [
        (RY * 0.965, 0.058, 0.098, 4.2),  # recessed frame wall
        (RY * 0.996, 0.055, 0.095, 4.2),  # gasket perimeter
        (RY * 1.007, 0.050, 0.090, 4.0),  # rubber cap face
    ]
    z_mid_h = 0.186
    rings = []
    for y_val, rx_h, rz_h, p in hatch_specs:
        ring = []
        for i in range(n_seg):
            th = 2.0 * math.pi * i / n_seg
            hx, hz = squircle_xy(th, rx_h, rz_h, p)
            # Conform subtly to rear squircle curvature
            u_x = max(-0.9, min(0.9, hx / RX))
            curve_y = RY * (max(0.0, 1.0 - abs(u_x) ** 4.5) ** (1.0 / 4.5))
            dy_off = y_val - RY
            ring.append(bm.verts.new((hx, curve_y + dy_off, z_mid_h + hz)))
        rings.append(ring)

    for r_i in range(len(rings) - 1):
        for i in range(n_seg):
            j = (i + 1) % n_seg
            f = bm.faces.new((rings[r_i][i], rings[r_i][j], rings[r_i + 1][j], rings[r_i + 1][i]))
            f.material_index = 0 if r_i == 0 else 1  # 0=fine_grain recess, 1=rubber cap
            for loop in f.loops:
                loop[uv].uv = (i / n_seg, r_i * 0.5)
    ctr = bm.verts.new((0.0, RY * 1.008, z_mid_h))
    for i in range(n_seg):
        j = (i + 1) % n_seg
        f = bm.faces.new((rings[-1][i], rings[-1][j], ctr))
        f.material_index = 1
        for loop in f.loops:
            loop[uv].uv = (loop.vert.co.x * 6.0 + 0.5, loop.vert.co.z * 4.0)

    # Molded rubber pull-tab on upper right corner of IPX4 hatch
    tab = bmesh.ops.create_cube(bm, size=1.0,
                                matrix=Matrix.Translation((0.032, RY * 1.008, 0.258)) @ Matrix.Diagonal((0.022, 0.008, 0.012, 1.0)))
    for v in tab["verts"]:
        for f in v.link_faces:
            f.material_index = 1

    # Upper rear subtle horizontal acoustic/thermal vent louvers (z = 0.37..0.43)
    for k in range(5):
        zv = 0.376 + k * 0.012
        g = bmesh.ops.create_cube(bm, size=1.0,
                                  matrix=Matrix.Translation((0.0, RY * 0.996, zv)) @ Matrix.Diagonal((0.120, 0.005, 0.0045, 1.0)))
        for v in g["verts"]:
            for f in v.link_faces:
                f.material_index = 0

    # 6 countersunk stainless fastener screws along rear housing perimeter
    for sx in (-0.095, 0.095):
        for sz in (0.105, 0.285, 0.445):
            u_x = sx / RX
            sy = RY * (max(0.0, 1.0 - abs(u_x) ** 4.5) ** (1.0 / 4.5))
            sc = bmesh.ops.create_cone(
                bm, cap_ends=True, segments=16, radius1=0.0038, radius2=0.0032, depth=0.003,
                matrix=Matrix.Translation((sx, sy + 0.0005, sz)) @ Matrix.Rotation(-math.pi * 0.5, 4, "X"),
            )
            for v in sc["verts"]:
                for f in v.link_faces:
                    f.material_index = 2

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    m_rear = bpy.data.meshes.new("SONY_REAR_PANEL")
    bm.to_mesh(m_rear)
    bm.free()
    set_smooth(m_rear)
    rear_obj = bpy.data.objects.new("SONY_REAR_PANEL", m_rear)
    rear_obj.data.materials.append(mats["fine_grain"])
    rear_obj.data.materials.append(mats["rubber"])
    rear_obj.data.materials.append(mats["screw"])
    link_to_col(rear_obj, col)
    objs.append(rear_obj)

    # 2. SONY_PANEL_SEAMS — Razor-thin flush hairline parting grooves on left/right flanks
    bm_sm = bmesh.new()
    for side_sign in (-1.0, 1.0):
        for y_seam in (-0.032, 0.068):
            u_y = max(-0.92, min(0.92, y_seam / RY))
            x_surf = side_sign * RX * (max(0.0, 1.0 - abs(u_y) ** 4.5) ** (1.0 / 4.5))
            bmesh.ops.create_cube(
                bm_sm, size=1.0,
                matrix=Matrix.Translation((x_surf * 0.9992, y_seam, 0.282)) @ Matrix.Diagonal((0.0014, 0.0012, 0.410, 1.0)),
            )
    bmesh.ops.recalc_face_normals(bm_sm, faces=bm_sm.faces)
    m_sm = bpy.data.meshes.new("SONY_PANEL_SEAMS")
    bm_sm.to_mesh(m_sm)
    bm_sm.free()
    sm_obj = bpy.data.objects.new("SONY_PANEL_SEAMS", m_sm)
    sm_obj.data.materials.append(mats["baffle"])
    link_to_col(sm_obj, col)
    objs.append(sm_obj)

    # 3. SONY_FEET — 4 molded anti-vibration dark rubber feet sitting strictly at z = 0.000
    bm_ft = bmesh.new()
    for fx in (-0.088, 0.088):
        for fy in (-0.095, 0.095):
            bmesh.ops.create_cone(
                bm_ft, cap_ends=True, segments=24, radius1=0.020, radius2=0.023, depth=0.008,
                matrix=Matrix.Translation((fx, fy, 0.004)),
            )
    bmesh.ops.recalc_face_normals(bm_ft, faces=bm_ft.faces)
    m_ft = bpy.data.meshes.new("SONY_FEET")
    bm_ft.to_mesh(m_ft)
    bm_ft.free()
    set_smooth(m_ft)
    ft_obj = bpy.data.objects.new("SONY_FEET", m_ft)
    ft_obj.data.materials.append(mats["rubber"])
    link_to_col(ft_obj, col)
    objs.append(ft_obj)

    return objs


def build_indirect_led_system(col, mats) -> list[bpy.types.Object]:
    """Build separate named indirect lighting meshes per Section 06:
      - SONY_LED_TOP (upper handle arch ceiling light bar)
      - SONY_LED_BOTTOM (lower foot cove indirect light bar)
      - SONY_LED_DIFFUSER (curved frosted polycarbonate diffuser lenses)
    """
    objs = []

    def make_curved_bar(name: str, z_pos: float, radius_xy: tuple[float, float], z_thick: float, y_shift: float, span_deg: float):
        bm = bmesh.new()
        uv = bm.loops.layers.uv.new("UVMap")
        n_arc = 36
        n_prof = 12
        th_half = math.radians(span_deg)
        rings = []
        for i in range(n_arc):
            t = i / (n_arc - 1)
            th = -math.pi * 0.5 - th_half + 2.0 * th_half * t
            cx, cy = squircle_xy(th, radius_xy[0], radius_xy[1], 4.4)
            cy += y_shift
            # Taper softly at ends so glow fades organically into the dark cove corners!
            taper = math.sin(t * math.pi) ** 0.45
            ring = []
            for k in range(n_prof):
                ang = 2.0 * math.pi * k / n_prof
                dy = math.cos(ang) * 0.0048 * taper
                dz = math.sin(ang) * z_thick * taper
                ring.append(bm.verts.new((cx, cy + dy, z_pos + dz)))
            rings.append(ring)

        for i in range(n_arc - 1):
            for k in range(n_prof):
                k2 = (k + 1) % n_prof
                f = bm.faces.new((rings[i][k], rings[i + 1][k], rings[i + 1][k2], rings[i][k2]))
                for loop in f.loops:
                    loop[uv].uv = (i / n_arc, k / n_prof)
        bm.faces.new(list(reversed(rings[0])))
        bm.faces.new(rings[-1])
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        mesh = bpy.data.meshes.new(name)
        bm.to_mesh(mesh)
        bm.free()
        set_smooth(mesh)
        obj = bpy.data.objects.new(name, mesh)
        obj.data.materials.append(mats["led_diffuser"])
        link_to_col(obj, col)
        return obj

    # SONY_LED_TOP — cleanly tucked into the ceiling channel under the upper front handle arch (invisible from above!)
    objs.append(make_curved_bar("SONY_LED_TOP", 0.5455, (RX * 0.89, RY * 0.89), 0.0028, 0.004, 31.0))
    # SONY_LED_BOTTOM — cleanly tucked under the lower grille chin, washing the base cove in warm amber!
    objs.append(make_curved_bar("SONY_LED_BOTTOM", 0.0665, (RX * 0.88, RY * 0.88), 0.0032, 0.008, 34.0))

    # SONY_LED_DIFFUSER — tight flush frosted diffuser strips tucked inside top ceiling & bottom floor cove
    bm_d = bmesh.new()
    uv_d = bm_d.loops.layers.uv.new("UVMap")
    for z_pos, r_scale, z_th in [(0.544, 0.885, 0.0016), (0.0325, 0.855, 0.0018)]:
        n_arc = 36
        th_half = math.radians(29.0)
        v_front, v_back = [], []
        for i in range(n_arc):
            t = i / (n_arc - 1)
            th = -math.pi * 0.5 - th_half + 2.0 * th_half * t
            cx, cy = squircle_xy(th, RX * r_scale, RY * r_scale, 4.4)
            v_front.append(bm_d.verts.new((cx, cy + 0.004, z_pos)))
            v_back.append(bm_d.verts.new((cx * 0.93, cy + 0.015, z_pos + z_th)))
        for i in range(n_arc - 1):
            f = bm_d.faces.new((v_front[i], v_front[i + 1], v_back[i + 1], v_back[i]))
            for loop in f.loops:
                loop[uv_d].uv = (i / n_arc, 0.5)
    bmesh.ops.recalc_face_normals(bm_d, faces=bm_d.faces)
    m_d = bpy.data.meshes.new("SONY_LED_DIFFUSER")
    bm_d.to_mesh(m_d)
    bm_d.free()
    set_smooth(m_d)
    diff_obj = bpy.data.objects.new("SONY_LED_DIFFUSER", m_d)
    diff_obj.data.materials.append(mats["led_diffuser"])
    link_to_col(diff_obj, col)
    objs.append(diff_obj)

    return objs


def build_sony_xp500() -> bpy.types.Collection:
    clear_scene()
    mats = make_materials()
    col = get_or_create_collection("Sony_XP500")

    # 1. SONY_BODY — Sculpted main chassis enclosure (z = 0.068 .. 0.504) with upper forehead bezel
    #    and lower bevelled chin transition into the front illuminated coves!
    body_rings = [
        (0.068, RX * 0.940, RY * 0.940, 4.4, 0.008),  # lower chin inner bevel
        (0.072, RX * 0.985, RY * 0.985, 4.5, 0.002),  # lower chin edge
        (0.080, RX * 0.996, RY * 0.996, 4.5, 0.000),  # grille bottom line
        (0.140, RX * 0.999, RY * 0.999, 4.5, 0.000),
        (0.280, RX * 1.000, RY * 1.000, 4.5, 0.000),  # mid waist (subtle sculptural crown)
        (0.420, RX * 0.999, RY * 0.999, 4.5, 0.000),
        (0.460, RX * 0.996, RY * 0.996, 4.5, 0.000),  # grille top line
        (0.468, RX * 0.998, RY * 0.998, 4.5, 0.000),  # forehead bezel bottom
        (0.494, RX * 0.996, RY * 0.996, 4.5, 0.000),  # forehead bezel crown (SONY logo zone)
        (0.500, RX * 0.984, RY * 0.984, 4.4, 0.002),  # top deck bevel shoulder
        (0.5015, RX * 0.945, RY * 0.945, 4.3, 0.004), # top deck plateau (SONY_TOP_CONTROLS sits cleanly on top!)
    ]
    body_obj = create_loft_shell("SONY_BODY", body_rings, 96, col, mats["plastic"], cap_bottom=True, cap_top=True, uv_scale=2.5)

    # Recess the front grille cavity smoothly into SONY_BODY so real 3D drivers sit cleanly behind the open mesh!
    # Push front vertices inside the grille window (z in [0.084, 0.452], front sector) inward by 22mm!
    mesh = body_obj.data
    for v in mesh.vertices:
        if 0.082 <= v.co.z <= 0.454 and v.co.y < -0.055:
            th = math.atan2(v.co.y, v.co.x)
            if abs(th + math.pi * 0.5) < math.radians(50.5):
                # Smooth inset ramp near edges
                u = abs(th + math.pi * 0.5) / math.radians(50.5)
                wz = min(1.0, (v.co.z - 0.082) / 0.015, (0.454 - v.co.z) / 0.015)
                wt = min(1.0, (1.0 - u) / 0.08)
                inset = 0.026 * wz * wt
                v.co.y += inset
                v.co.x *= (1.0 - 0.08 * wz * wt)
    mesh.update()

    # Add WeightedNormal modifier for razor-sharp industrial bevel shading!
    wn = body_obj.modifiers.new("WeightedNormal", "WEIGHTED_NORMAL")
    wn.keep_sharp = False

    # 2. Seamless hollow top carry arch & lower illuminated foot arch
    handle_top = build_sculpted_handle_arch("SONY_HANDLE_TOP", col, mats["plastic"], is_top=True)
    handle_bot = build_sculpted_handle_arch("SONY_HANDLE_BOTTOM", col, mats["plastic"], is_top=False)

    # 3. Curved perforated front grille + recessed shadow bezel frame
    build_front_grille_and_bezel(col, mats)

    # 4. Internal recessed acoustic baffle + dual X-Balanced woofers + dual 50mm tweeters
    build_internal_drivers(col, mats)

    # 5. Precision 3D brushed silver 'SONY' logo
    build_sony_logo(col, mats)

    # 6. Recessed top control deck + tactile rubber buttons + status LED
    build_top_controls(col, mats)

    # 7. Detailed rear IPX4 port hatch, vents, screws, side seams & anti-vibration feet
    build_rear_panel_and_feet(col, mats)

    # 8. Indirect amber LED system (SONY_LED_TOP, SONY_LED_BOTTOM, SONY_LED_DIFFUSER)
    build_indirect_led_system(col, mats)

    # Smooth Subdivision level 1 on main sculpted shells for buttery silhouettes (~55k tris total LOD0!)
    for obj in (body_obj, handle_top, handle_bot):
        sub = obj.modifiers.new("Subsurf", "SUBSURF")
        sub.levels = 1
        sub.render_levels = 1

    # Verify exact bounding box & pivot at z = 0
    bpy.context.view_layer.update()
    min_z = min((obj.matrix_world @ Vector(b)).z for obj in col.objects if obj.type == "MESH" for b in obj.bound_box)
    max_z = max((obj.matrix_world @ Vector(b)).z for obj in col.objects if obj.type == "MESH" for b in obj.bound_box)
    min_x = min((obj.matrix_world @ Vector(b)).x for obj in col.objects if obj.type == "MESH" for b in obj.bound_box)
    max_x = max((obj.matrix_world @ Vector(b)).x for obj in col.objects if obj.type == "MESH" for b in obj.bound_box)
    min_y = min((obj.matrix_world @ Vector(b)).y for obj in col.objects if obj.type == "MESH" for b in obj.bound_box)
    max_y = max((obj.matrix_world @ Vector(b)).y for obj in col.objects if obj.type == "MESH" for b in obj.bound_box)
    print(f"[SONY] Dimensions (m): W={max_x-min_x:.4f} H={max_z-min_z:.4f} D={max_y-min_y:.4f} min_z={min_z:.4f}")
    return col


def setup_inspection_studio() -> dict[str, bpy.types.Object]:
    """Configure dark luxury studio backdrop, 3-point + rim lighting, Cycles OptiX RTX 3050,
    and official inspection cameras in a separate Inspect_Studio collection.
    """
    col = get_or_create_collection("Inspect_Studio")
    scene = bpy.context.scene

    # Dark studio world
    world = bpy.data.worlds.new("SYNCBEAT_Inspect_World")
    scene.world = world
    world.use_nodes = True
    bg = next(n for n in world.node_tree.nodes if n.type == "BACKGROUND")
    bg.inputs["Color"].default_value = (0.015, 0.016, 0.019, 1.0)
    bg.inputs["Strength"].default_value = 0.65

    # Matte charcoal studio cyclorama floor
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=4, y_segments=4, size=3.0)
    m_fl = bpy.data.meshes.new("Inspect_Floor")
    bm.to_mesh(m_fl)
    bm.free()
    floor = bpy.data.objects.new("Inspect_Floor", m_fl)
    mat_fl = bpy.data.materials.new("MAT_INSPECT_FLOOR")
    mat_fl.use_nodes = True
    bsdf = get_bsdf(mat_fl)
    bsdf.inputs["Base Color"].default_value = (0.025, 0.026, 0.030, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.42
    bsdf.inputs["Metallic"].default_value = 0.08
    floor.data.materials.append(mat_fl)
    link_to_col(floor, col)

    # Studio product photography lighting (matching Section 10 & refs/02-models.png!)
    def add_area(name, loc, target, energy, size_x, size_y, color):
        ldata = bpy.data.lights.new(name, type="AREA")
        ldata.energy = energy
        ldata.shape = "RECTANGLE"
        ldata.size = size_x
        ldata.size_y = size_y
        ldata.color = color
        lobj = bpy.data.objects.new(name, ldata)
        lobj.location = loc
        direction = Vector(target) - Vector(loc)
        lobj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
        link_to_col(lobj, col)
        return lobj

    # Key light upper-left (warm-neutral softbox carving obsidian silhouette & crisp bevels!)
    add_area("Key_UpperLeft", (-1.15, -1.15, 1.30), (0.0, 0.0, 0.30), 34.0, 1.1, 1.2, (1.0, 0.96, 0.92))
    # Subtle cool-neutral fill light front-right
    add_area("Fill_FrontRight", (1.25, -1.30, 0.55), (0.0, 0.0, 0.28), 11.0, 1.4, 1.0, (0.90, 0.94, 1.0))
    # Warm amber-gold rim light rear-right (separates obsidian speaker from dark studio like refs/02-models.png!)
    add_area("Rim_RearRight", (0.85, 0.95, 0.72), (0.0, 0.0, 0.30), 32.0, 0.55, 1.1, (1.0, 0.74, 0.44))
    # Subtle rear-left cool rim for rear inspection & handle edge definition
    add_area("Rim_RearLeft", (-0.85, 0.95, 0.65), (0.0, 0.0, 0.30), 16.0, 0.65, 1.0, (0.90, 0.94, 1.0))

    # Real indirect amber point lights inside top & bottom coves for Cycles photographic realism
    for cname, cloc, cpow in [("Cove_Top", (0.0, -0.075, 0.526), 0.55), ("Cove_Bottom", (0.0, -0.08, 0.050), 0.85)]:
        pd = bpy.data.lights.new(cname, type="POINT")
        pd.energy = cpow
        pd.shadow_soft_size = 0.030
        pd.color = (1.0, 0.40, 0.04)
        po = bpy.data.objects.new(cname, pd)
        po.location = cloc
        link_to_col(po, col)

    # Inspection cameras (Section 10 — cleanly framed full speaker + macro details!)
    def add_cam(name, loc, target, lens=62.0):
        cd = bpy.data.cameras.new(name)
        cd.lens = lens
        cd.clip_start = 0.01
        cd.clip_end = 50.0
        co = bpy.data.objects.new(name, cd)
        co.location = loc
        direction = Vector(target) - Vector(loc)
        co.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
        link_to_col(co, col)
        return co

    cams = {
        "front": add_cam("CAM_02_SONY_CLOSEUP", (0.0, -1.92, 0.30), (0.0, 0.0, 0.285), 62.0),
        "45deg": add_cam("CAM_04_SONY_45_DEG", (-1.18, -1.35, 0.72), (0.0, 0.0, 0.295), 60.0),
        "handle": add_cam("CAM_08_MATERIAL_DETAIL", (-0.30, -0.46, 0.56), (0.0, -0.06, 0.495), 78.0),
        "grille": add_cam("CAM_SONY_GRILLE", (-0.18, -0.46, 0.33), (0.0, -0.11, 0.31), 85.0),
        "top": add_cam("CAM_06_TOP_VIEW", (-0.14, -0.46, 0.94), (0.0, -0.01, 0.49), 62.0),
        "rear": add_cam("CAM_07_REAR_VIEW", (1.05, 1.50, 0.44), (0.0, 0.02, 0.28), 60.0),
    }
    scene.camera = cams["45deg"]

    # Configure Cycles on NVIDIA RTX 3050 OptiX (with Denoising & AgX color management!)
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
        print(f"[CYCLES] Fallback note: {exc}")

    scene.render.resolution_x = 1280
    scene.render.resolution_y = 720
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    try:
        scene.view_settings.view_transform = "AgX"
        scene.view_settings.look = "AgX - Medium High Contrast"
    except Exception:
        pass
    scene.view_settings.exposure = 0.05

    # Focus user's visible 3D Viewport nicely on Sony XP500 in Material Preview!
    for win in bpy.context.window_manager.windows:
        for area in win.screen.areas:
            if area.type == "VIEW_3D":
                for space in area.spaces:
                    if space.type == "VIEW_3D":
                        space.shading.type = "MATERIAL"
                        space.shading.use_scene_lights = True
                        space.shading.use_scene_world = False
                        rv = space.region_3d
                        rv.view_location = Vector((0.0, 0.0, 0.29))
                        rv.view_distance = 1.05
                        rv.view_rotation = Euler((math.radians(68), 0.0, math.radians(-32)), "XYZ").to_quaternion()

    return cams


def count_collection_tris(col) -> int:
    depsgraph = bpy.context.evaluated_depsgraph_get()
    total = 0
    for obj in col.objects:
        if obj.type != "MESH":
            continue
        eval_obj = obj.evaluated_get(depsgraph)
        me = eval_obj.to_mesh()
        me.calc_loop_triangles()
        total += len(me.loop_triangles)
        eval_obj.to_mesh_clear()
    return total


def export_lods(col) -> dict[str, tuple[int, int]]:
    """Export LOD0 (40k-80k tris), LOD1 (15k-35k tris), and LOD2 (<10k tris) cleanly."""
    results = {}
    body_objs = [col.objects[n] for n in ("SONY_BODY", "SONY_HANDLE_TOP", "SONY_HANDLE_BOTTOM") if n in col.objects]

    # LOD configurations hitting exact Section 12 budgets:
    # LOD0: 40k-80k tris, LOD1: 15k-35k tris, LOD2: <10k tris
    lod_specs = [
        ("sony-xp500-lod0.glb", 1, None, 88),
        ("sony-xp500-lod1.glb", 0, None, 82),
        ("sony-xp500-lod2.glb", 0, 0.17, 72),
    ]

    for fname, sub_lvl, dec_ratio, webp_q in lod_specs:
        # Adjust modifiers cleanly per LOD
        temp_mods = []
        for obj in body_objs:
            if "Subsurf" in obj.modifiers:
                obj.modifiers["Subsurf"].levels = sub_lvl
                obj.modifiers["Subsurf"].render_levels = sub_lvl
        if dec_ratio is not None:
            for obj in col.objects:
                if obj.type == "MESH" and obj.name not in ("SONY_STATUS_LIGHT", "SONY_LED_TOP", "SONY_LED_BOTTOM", "SONY_LED_DIFFUSER"):
                    dm = obj.modifiers.new("_LOD_Decimate", "DECIMATE")
                    dm.ratio = 0.45 if obj.name == "SONY_LOGO" else dec_ratio
                    temp_mods.append((obj, dm))

        bpy.context.view_layer.update()
        tris = count_collection_tris(col)

        # Select ONLY Sony_XP500 collection meshes for glTF 2.0 export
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

        # Cleanup temporary decimate modifiers
        for obj, dm in temp_mods:
            obj.modifiers.remove(dm)

    # Restore LOD0 subdivision level 1 in master scene
    for obj in body_objs:
        if "Subsurf" in obj.modifiers:
            obj.modifiers["Subsurf"].levels = 1
            obj.modifiers["Subsurf"].render_levels = 1
    bpy.context.view_layer.update()
    return results


def render_verification_shots(cams: dict[str, bpy.types.Object]) -> None:
    scene = bpy.context.scene
    for key in ("front", "45deg", "handle", "grille", "top", "rear"):
        scene.camera = cams[key]
        out_png = os.path.join(RENDER_DIR, f"sony_{key}.png")
        scene.render.filepath = out_png
        bpy.ops.render.render(write_still=True)
        print(f"[RENDER] Saved {out_png}")
    scene.camera = cams["45deg"]


def main():
    col = build_sony_xp500()
    cams = setup_inspection_studio()
    bpy.ops.wm.save_as_mainfile(filepath=BLEND_PATH)
    print(f"[SAVE] {BLEND_PATH}")
    export_lods(col)
    render_verification_shots(cams)
    # Re-save final clean state
    bpy.ops.wm.save_as_mainfile(filepath=BLEND_PATH)
    print("[SONY] Phase 2 build + LOD export + Cycles RTX 3050 renders complete!")


if __name__ == "__main__":
    main()
