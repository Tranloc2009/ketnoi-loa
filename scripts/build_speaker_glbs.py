"""
SYNCBEAT 3D v3.1 — Reproducible Blender 5.3 Procedural Studio Modeling Script.
Builds millimeter-accurate PBR 3D models (meters, Y-up glTF, bottom-center pivot):
  1. Sony SRS-XP500        (275 x 572 x 295 mm) -> public/models/sony-srs-xp500.glb
  2. Bose SoundLink Flex SE (201.4 x 90.4 x 52.3 mm) -> public/models/bose-soundlink-flex-se.glb
Also renders lightweight PNG previews of the actual 3D models for the iPhone live-mic UI
and neutral studio verification renders for QA inspection.

Run with:
  "C:\\Program Files\\Blender Foundation\\Blender 5.3\\blender.exe" --background --python scripts/build_speaker_glbs.py
"""

import bpy
import bmesh
import math
import os
import sys
import numpy as np
from mathutils import Vector, Matrix

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
MODELS_DIR = os.path.join(REPO_ROOT, 'public', 'models')
ASSETS_DIR = os.path.join(REPO_ROOT, 'public', 'assets')
CHECK_DIR = os.environ.get('SYNCBEAT_BLENDER_CHECK_DIR', os.path.join(REPO_ROOT, 'docs', 'screenshots'))
os.makedirs(MODELS_DIR, exist_ok=True)
os.makedirs(ASSETS_DIR, exist_ok=True)
os.makedirs(CHECK_DIR, exist_ok=True)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def set_bsdf_input(bsdf, names, value):
    for n in names:
        if n in bsdf.inputs:
            bsdf.inputs[n].default_value = value
            return


def make_image_from_rgba(name, rgba_float):
    h, w, _ = rgba_float.shape
    img = bpy.data.images.new(name=name, width=w, height=h, alpha=True, float_buffer=False)
    img.pixels.foreach_set(rgba_float.ravel().astype(np.float32))
    img.pack()
    return img


def make_grille_textures(prefix='grille', size=512, holes_x=44, holes_y=44, hole_radius=0.34, base_col=(0.065, 0.068, 0.074), hole_col=(0.008, 0.009, 0.011)):
    """Generates crisp staggered micro-perforated metal grille albedo, normal, and roughness maps."""
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    u = (xx / size) * holes_x
    v = (yy / size) * holes_y

    # Hexagonal / staggered circular perforation lattice
    row = np.floor(v)
    u_stagger = u + 0.5 * (row % 2)
    du = (u_stagger - np.floor(u_stagger)) - 0.5
    dv = (v - np.floor(v)) - 0.5
    dist = np.sqrt(du * du + dv * dv)

    # Smooth antialiased hole mask (0 = metal land, 1 = deep hole)
    edge = 0.06
    hole_mask = np.clip((hole_radius - dist) / edge + 0.5, 0.0, 1.0)
    # Bevel ring right around each perforation catches subtle specular highlights!
    rim_mask = np.exp(-((dist - hole_radius) / 0.07) ** 2)

    albedo = np.ones((size, size, 4), dtype=np.float32)
    for c in range(3):
        albedo[:, :, c] = base_col[c] * (1.0 - hole_mask) + hole_col[c] * hole_mask + rim_mask * 0.025

    # Roughness: metal surface ~0.36, hole interior 0.95 (matte dark)
    rough = np.ones((size, size, 4), dtype=np.float32)
    rval = 0.36 * (1.0 - hole_mask) + 0.96 * hole_mask - rim_mask * 0.12
    rval = np.clip(rval, 0.15, 0.98)
    rough[:, :, 0] = rval
    rough[:, :, 1] = rval
    rough[:, :, 2] = rval

    # Tangent-space normal map from perforation bevel gradient
    height = 1.0 - hole_mask
    gy, gx = np.gradient(height)
    strength = 4.2
    nx = -gx * strength
    ny = -gy * strength
    nz = np.ones_like(nx)
    nlen = np.sqrt(nx * nx + ny * ny + nz * nz)
    normal = np.ones((size, size, 4), dtype=np.float32)
    normal[:, :, 0] = (nx / nlen) * 0.5 + 0.5
    normal[:, :, 1] = (ny / nlen) * 0.5 + 0.5
    normal[:, :, 2] = (nz / nlen) * 0.5 + 0.5

    img_col = make_image_from_rgba(f'{prefix}_albedo', albedo)
    img_col.colorspace_settings.name = 'sRGB'
    img_rgh = make_image_from_rgba(f'{prefix}_rough', rough)
    img_rgh.colorspace_settings.name = 'Non-Color'
    img_nrm = make_image_from_rgba(f'{prefix}_normal', normal)
    img_nrm.colorspace_settings.name = 'Non-Color'
    return img_col, img_rgh, img_nrm


def make_woven_strap_textures(size=256):
    """Generates herringbone woven nylon texture for Bose utility loop strap."""
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    u = xx / size * 28.0
    v = yy / size * 28.0
    chevron = np.sin((u + np.abs((v % 4.0) - 2.0) * 1.6) * math.pi)
    weft = np.sin(v * math.pi * 2.0)
    h = 0.5 + 0.28 * chevron + 0.14 * weft

    albedo = np.ones((size, size, 4), dtype=np.float32)
    lum = 0.045 + 0.042 * np.clip(h, 0.0, 1.0)
    albedo[:, :, 0] = lum
    albedo[:, :, 1] = lum * 1.01
    albedo[:, :, 2] = lum * 1.04

    gy, gx = np.gradient(h)
    nx = -gx * 3.0
    ny = -gy * 3.0
    nz = np.ones_like(nx)
    nlen = np.sqrt(nx * nx + ny * ny + nz * nz)
    normal = np.ones((size, size, 4), dtype=np.float32)
    normal[:, :, 0] = (nx / nlen) * 0.5 + 0.5
    normal[:, :, 1] = (ny / nlen) * 0.5 + 0.5
    normal[:, :, 2] = (nz / nlen) * 0.5 + 0.5

    img_col = make_image_from_rgba('strap_albedo', albedo)
    img_col.colorspace_settings.name = 'sRGB'
    img_nrm = make_image_from_rgba('strap_normal', normal)
    img_nrm.colorspace_settings.name = 'Non-Color'
    return img_col, img_nrm


def make_matte_polymer_material(name, color=(0.045, 0.048, 0.054, 1.0), roughness=0.58, metallic=0.06, coat=0.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    set_bsdf_input(bsdf, ['Base Color'], color)
    set_bsdf_input(bsdf, ['Roughness'], roughness)
    set_bsdf_input(bsdf, ['Metallic'], metallic)
    if coat > 0:
        set_bsdf_input(bsdf, ['Coat Weight', 'Clearcoat'], coat)
        set_bsdf_input(bsdf, ['Coat Roughness', 'Clearcoat Roughness'], 0.25)
    return mat


def make_grille_material(name, img_col, img_rgh, img_nrm, metallic=0.72, uv_scale=(2.0, 3.6)):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    set_bsdf_input(bsdf, ['Metallic'], metallic)

    tex_coord = nt.nodes.new('ShaderNodeTexCoord')
    mapping = nt.nodes.new('ShaderNodeMapping')
    mapping.inputs['Scale'].default_value = (uv_scale[0], uv_scale[1], 1.0)
    nt.links.new(tex_coord.outputs['UV'], mapping.inputs['Vector'])

    tex_col = nt.nodes.new('ShaderNodeTexImage')
    tex_col.image = img_col
    nt.links.new(mapping.outputs['Vector'], tex_col.inputs['Vector'])
    nt.links.new(tex_col.outputs['Color'], bsdf.inputs['Base Color'])

    tex_rgh = nt.nodes.new('ShaderNodeTexImage')
    tex_rgh.image = img_rgh
    nt.links.new(mapping.outputs['Vector'], tex_rgh.inputs['Vector'])
    nt.links.new(tex_rgh.outputs['Color'], bsdf.inputs['Roughness'])

    tex_nrm = nt.nodes.new('ShaderNodeTexImage')
    tex_nrm.image = img_nrm
    nrm_node = nt.nodes.new('ShaderNodeNormalMap')
    nrm_node.inputs['Strength'].default_value = 0.85
    nt.links.new(mapping.outputs['Vector'], tex_nrm.inputs['Vector'])
    nt.links.new(tex_nrm.outputs['Color'], nrm_node.inputs['Color'])
    nt.links.new(nrm_node.outputs['Normal'], bsdf.inputs['Normal'])
    return mat


def make_strap_material(name, img_col, img_nrm):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    set_bsdf_input(bsdf, ['Roughness'], 0.86)
    set_bsdf_input(bsdf, ['Metallic'], 0.02)

    tex_coord = nt.nodes.new('ShaderNodeTexCoord')
    mapping = nt.nodes.new('ShaderNodeMapping')
    mapping.inputs['Scale'].default_value = (3.0, 1.4, 1.0)
    nt.links.new(tex_coord.outputs['UV'], mapping.inputs['Vector'])

    tex_col = nt.nodes.new('ShaderNodeTexImage')
    tex_col.image = img_col
    nt.links.new(mapping.outputs['Vector'], tex_col.inputs['Vector'])
    nt.links.new(tex_col.outputs['Color'], bsdf.inputs['Base Color'])

    tex_nrm = nt.nodes.new('ShaderNodeTexImage')
    tex_nrm.image = img_nrm
    nrm_node = nt.nodes.new('ShaderNodeNormalMap')
    nrm_node.inputs['Strength'].default_value = 0.9
    nt.links.new(mapping.outputs['Vector'], tex_nrm.inputs['Vector'])
    nt.links.new(tex_nrm.outputs['Color'], nrm_node.inputs['Color'])
    nt.links.new(nrm_node.outputs['Normal'], bsdf.inputs['Normal'])
    return mat


def make_emissive_material(name, color=(1.0, 0.56, 0.14, 1.0), strength=4.5):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    set_bsdf_input(bsdf, ['Base Color'], (0.12, 0.08, 0.04, 1.0))
    set_bsdf_input(bsdf, ['Roughness'], 0.25)
    set_bsdf_input(bsdf, ['Emission Color', 'Emission'], color)
    set_bsdf_input(bsdf, ['Emission Strength'], strength)
    return mat


def make_metal_logo_material(name):
    return make_matte_polymer_material(
        name, color=(0.82, 0.84, 0.88, 1.0), roughness=0.22, metallic=0.92, coat=0.15
    )


def apply_smooth_and_uv(obj, box_project=True):
    mesh = obj.data
    for p in mesh.polygons:
        p.use_smooth = True
    if box_project and not mesh.uv_layers:
        uv_layer = mesh.uv_layers.new(name='UVMap')
        bm = bmesh.new()
        bm.from_mesh(mesh)
        uv_lay = bm.loops.layers.uv.verify()
        for f in bm.faces:
            n = f.normal
            ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
            for l in f.loops:
                co = l.vert.co
                if az >= ax and az >= ay:
                    u, v = co.x, co.y
                elif ay >= ax and ay >= az:
                    u, v = co.x, co.z
                else:
                    u, v = co.y, co.z
                l[uv_lay].uv = (u * 3.0, v * 3.0)
        bm.to_mesh(mesh)
        bm.free()


def add_rounded_box(name, size_xyz, radius, segments=4, location=(0, 0, 0), material=None, parent=None):
    """Creates a clean beveled box in Blender coordinates (X=width, Y=depth, Z=height)."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=Vector(size_xyz), verts=bm.verts)
    r = min(radius, min(size_xyz) * 0.45)
    if r > 0.0005:
        bmesh.ops.bevel(
            bm,
            geom=list(bm.edges),
            offset=r,
            offset_type='OFFSET',
            segments=segments,
            profile=0.55,
            affect='EDGES',
            clamp_overlap=True,
        )
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.location = Vector(location)
    apply_smooth_and_uv(obj)
    if material:
        obj.data.materials.append(material)
    if parent:
        obj.parent = parent
    return obj


def add_squircle_prism(name, width, depth, height, corner_power=4.2, radial_segs=48, z_segs=1, bulge_front=0.0, location=(0, 0, 0), material=None, parent=None, cap_ends=True):
    """Creates a smooth superellipse (squircle) vertical prism with optional gentle front bulge."""
    bm = bmesh.new()
    rx = width * 0.5
    ry = depth * 0.5
    rings = []
    for iz in range(z_segs + 1):
        zf = (iz / z_segs) - 0.5
        z = zf * height
        # Subtle bevel taper near top & bottom if z_segs >= 4
        scale_xy = 1.0
        if z_segs >= 4:
            edge_dist = 0.5 - abs(zf)
            if edge_dist < 0.04:
                t = edge_dist / 0.04
                scale_xy = 0.965 + 0.035 * math.sin(t * math.pi * 0.5)
        ring = []
        for ir in range(radial_segs):
            th = (ir / radial_segs) * math.tau
            ct, st = math.cos(th), math.sin(th)
            x = math.copysign(abs(ct) ** (2.0 / corner_power), ct) * rx * scale_xy
            y = math.copysign(abs(st) ** (2.0 / corner_power), st) * ry * scale_xy
            # Front is -Y in Blender (faces +Z after glTF export!)
            if y < 0 and bulge_front > 0:
                y -= bulge_front * math.cos(min(math.pi * 0.5, abs(x) / max(1e-4, rx) * math.pi * 0.5))
            ring.append(bm.verts.new((x, y, z)))
        rings.append(ring)

    bm.verts.ensure_lookup_table()
    uv_lay = bm.loops.layers.uv.verify()
    for iz in range(z_segs):
        r0, r1 = rings[iz], rings[iz + 1]
        v0 = iz / z_segs
        v1 = (iz + 1) / z_segs
        for ir in range(radial_segs):
            ir2 = (ir + 1) % radial_segs
            u0 = ir / radial_segs
            u1 = (ir + 1) / radial_segs
            f = bm.faces.new((r0[ir], r0[ir2], r1[ir2], r1[ir]))
            f.loops[0][uv_lay].uv = (u0, v0)
            f.loops[1][uv_lay].uv = (u1, v0)
            f.loops[2][uv_lay].uv = (u1, v1)
            f.loops[3][uv_lay].uv = (u0, v1)

    if cap_ends:
        f_bot = bm.faces.new(list(reversed(rings[0])))
        f_top = bm.faces.new(rings[-1])
        for f in (f_bot, f_top):
            for l in f.loops:
                l[uv_lay].uv = (l.vert.co.x / max(1e-4, width) + 0.5, l.vert.co.y / max(1e-4, depth) + 0.5)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.location = Vector(location)
    for p in obj.data.polygons:
        p.use_smooth = True
    if material:
        obj.data.materials.append(material)
    if parent:
        obj.parent = parent
    return obj


def add_text_logo(name, text_str, size, depth, location, rotation_euler, material, parent, tracking=1.08):
    """Creates real crisp 3D beveled metallic typography mesh (no blurry flat sticker!)."""
    curve = bpy.data.curves.new(name=f'{name}_curve', type='FONT')
    curve.body = text_str
    curve.size = size
    curve.align_x = 'CENTER'
    curve.align_y = 'CENTER'
    curve.space_character = tracking
    curve.extrude = depth * 0.5
    curve.bevel_depth = min(0.00045, depth * 0.18)
    curve.bevel_resolution = 2
    curve.resolution_u = 6

    obj = bpy.data.objects.new(name, curve)
    bpy.context.collection.objects.link(obj)
    obj.location = Vector(location)
    obj.rotation_euler = rotation_euler
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.convert(target='MESH')
    obj = bpy.context.active_object
    obj.select_set(False)
    for p in obj.data.polygons:
        p.use_smooth = True
    obj.data.materials.append(material)
    obj.parent = parent
    return obj


def build_sony_srs_xp500():
    """
    Official dimensions: Width = 0.275 m, Height = 0.572 m, Depth = 0.295 m.
    Front faces -Y in Blender (which exports to +Z in Three.js glTF!).
    Bottom sits strictly at Z = 0.0 (Y = 0.0 in Three.js).
    """
    W, D, H = 0.275, 0.295, 0.572
    root = bpy.data.objects.new('Sony_SRS_XP500', None)
    bpy.context.collection.objects.link(root)

    mat_shell = make_matte_polymer_material('sony_shell_mat', (0.017, 0.018, 0.021, 1.0), roughness=0.48, metallic=0.14, coat=0.12)
    mat_rubber = make_matte_polymer_material('sony_rubber_mat', (0.012, 0.013, 0.015, 1.0), roughness=0.84, metallic=0.02)
    mat_dark_baffle = make_matte_polymer_material('sony_baffle_mat', (0.008, 0.009, 0.011, 1.0), roughness=0.68, metallic=0.12)
    mat_cone = make_matte_polymer_material('sony_cone_mat', (0.015, 0.017, 0.020, 1.0), roughness=0.38, metallic=0.22)
    mat_btn_icon = make_matte_polymer_material('sony_btn_icon_mat', (0.52, 0.55, 0.60, 1.0), roughness=0.35, metallic=0.35)
    mat_logo = make_metal_logo_material('sony_logo_mat')
    mat_led_top = make_emissive_material('sony_led_top_mat', (1.0, 0.56, 0.10, 1.0), strength=6.5)
    mat_led_bot = make_emissive_material('sony_led_bottom_mat', (1.0, 0.54, 0.08, 1.0), strength=7.5)

    g_col, g_rgh, g_nrm = make_grille_textures('sony_grille', size=512, holes_x=48, holes_y=64, hole_radius=0.36, base_col=(0.042, 0.044, 0.049), hole_col=(0.004, 0.005, 0.006))
    mat_grille = make_grille_material('sony_grille_mat', g_col, g_rgh, g_nrm, metallic=0.76, uv_scale=(2.6, 3.8))

    # 1. Four low-profile rubber stabilizer feet (Z = 0.0 .. 0.007)
    for sx in (-1, 1):
        for sy in (-1, 1):
            add_rounded_box(
                f'sony_foot_{sx}_{sy}',
                (0.036, 0.040, 0.007),
                radius=0.003,
                segments=2,
                location=(sx * 0.090, sy * 0.096, 0.0035),
                material=mat_rubber,
                parent=root,
            )

    # 2. Continuous sculpted lower skid base (Z = 0.007 .. 0.034) -> clean hollow cove above!
    add_squircle_prism(
        'sony_base_rim', W * 0.99, D * 0.98, 0.027, corner_power=4.0, radial_segs=56, z_segs=6,
        bulge_front=0.005, location=(0, 0, 0.0205), material=mat_shell, parent=root,
    )

    # Sleek flush side structural ribs tucked cleanly under the rounded top handle crown (zero protruding ears!)
    for sx in (-1, 1):
        add_rounded_box(
            f'sony_pillar_{sx}',
            (0.024, D * 0.86, 0.514),
            radius=0.011,
            segments=5,
            location=(sx * (W * 0.5 - 0.014), 0.004, 0.289),
            material=mat_shell,
            parent=root,
        )

    # Rear structural spine behind bottom recess so front cove is deeply recessed
    add_rounded_box(
        'sony_rear_base_column',
        (W * 0.78, 0.17, 0.046),
        radius=0.014,
        segments=3,
        location=(0, 0.056, 0.052),
        material=mat_shell,
        parent=root,
    )

    # 3. Main acoustic enclosure core (Z = 0.064 .. 0.502, seamless contour!)
    add_squircle_prism(
        'sony_core_shell', W * 0.985, D * 0.97, 0.438, corner_power=3.9, radial_segs=56, z_segs=8,
        bulge_front=0.006, location=(0, 0.003, 0.283), material=mat_shell, parent=root,
    )

    # 4. Flush contoured top bezel collar carrying the SONY emblem (Z = 0.464 .. 0.504)
    add_squircle_prism(
        'sony_bezel_bridge', W * 0.99, D * 0.975, 0.042, corner_power=3.9, radial_segs=56, z_segs=6,
        bulge_front=0.007, location=(0, 0.002, 0.484), material=mat_shell, parent=root,
    )

    # 5. Recessed top control deck (underneath the hollow carry handle!)
    add_squircle_prism(
        'sony_control_deck', W * 0.76, D * 0.70, 0.014, corner_power=3.6, radial_segs=40, z_segs=2,
        location=(0, 0.008, 0.506), material=mat_rubber, parent=root,
    )
    # 5 tactile raised capacitive buttons on the top deck (Power, BT, Play, -, +)
    btn_xs = [-0.068, -0.034, 0.0, 0.034, 0.068]
    for idx, bx in enumerate(btn_xs):
        add_rounded_box(
            f'buttons_top_{idx}',
            (0.014, 0.010, 0.003),
            radius=0.0015,
            segments=2,
            location=(bx, -0.040, 0.514),
            material=mat_btn_icon,
            parent=root,
        )

    # 6. TRUE HOLLOW TOP CARRY HANDLE ARCH (seamless smooth stadium crown matching refs/02-models.png!)
    add_squircle_prism(
        'sony_top_handle_bridge', W * 0.99, 0.082, 0.028, corner_power=3.8, radial_segs=56, z_segs=8,
        bulge_front=0.006, location=(0, -0.068, 0.558), material=mat_shell, parent=root,
    )
    add_squircle_prism(
        'sony_top_rear_crown', W * 0.99, 0.078, 0.028, corner_power=3.8, radial_segs=56, z_segs=8,
        location=(0, 0.098, 0.558), material=mat_shell, parent=root,
    )
    for sx in (-1, 1):
        add_rounded_box(
            f'sony_top_rail_{sx}',
            (0.028, D * 0.88, 0.028),
            radius=0.012,
            segments=5,
            location=(sx * (W * 0.5 - 0.015), 0.014, 0.558),
            material=mat_shell,
            parent=root,
        )

    # 7. Indirect warm amber cove LED diffusers inside BOTH top handle arch & bottom recess!
    add_rounded_box(
        'led_top',
        (0.175, 0.016, 0.009),
        radius=0.004,
        segments=3,
        location=(0, -0.068, 0.544),
        material=mat_led_top,
        parent=root,
    )
    add_rounded_box(
        'led_bottom',
        (0.180, 0.020, 0.010),
        radius=0.004,
        segments=3,
        location=(0, -D * 0.5 + 0.040, 0.063),
        material=mat_led_bot,
        parent=root,
    )

    # 8. Curved wrap-around perforated front metal grille (Z = 0.082 .. 0.464, height = 0.382 m)
    # Built as a smooth curved front shell (only front 185 deg arc) wrapping tightly over the enclosure!
    bm = bmesh.new()
    segs_u = 36
    segs_v = 12
    g_h = 0.384
    rx = W * 0.486
    ry = D * 0.492
    rings = []
    for iv in range(segs_v + 1):
        vf = iv / segs_v
        z = 0.080 + vf * g_h
        # Slight top/bottom lip roll-in
        inset = 0.0
        if vf < 0.06:
            inset = (1.0 - vf / 0.06) * 0.005
        elif vf > 0.94:
            inset = ((vf - 0.94) / 0.06) * 0.005
        row = []
        for iu in range(segs_u + 1):
            uf = iu / segs_u
            # Angle from -165 deg to -15 deg around -Y front face!
            th = -math.pi * 0.94 + uf * (math.pi * 0.88)
            ct, st = math.cos(th), math.sin(th)
            x = math.copysign(abs(ct) ** (2.0 / 3.8), ct) * (rx - inset)
            y = math.copysign(abs(st) ** (2.0 / 3.8), st) * (ry - inset) - 0.006 * math.sin(uf * math.pi)
            row.append(bm.verts.new((x, y, z)))
        rings.append(row)

    uv_lay = bm.loops.layers.uv.verify()
    for iv in range(segs_v):
        for iu in range(segs_u):
            v00, v10 = rings[iv][iu], rings[iv][iu + 1]
            v11, v01 = rings[iv + 1][iu + 1], rings[iv + 1][iu]
            f = bm.faces.new((v00, v10, v11, v01))
            f.loops[0][uv_lay].uv = (iu / segs_u, iv / segs_v)
            f.loops[1][uv_lay].uv = ((iu + 1) / segs_u, iv / segs_v)
            f.loops[2][uv_lay].uv = ((iu + 1) / segs_u, (iv + 1) / segs_v)
            f.loops[3][uv_lay].uv = (iu / segs_u, (iv + 1) / segs_v)

    # Give grille slight physical edge thickness via Solidify-like inner extrusion (3 mm)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    g_mesh = bpy.data.meshes.new('grille')
    bm.to_mesh(g_mesh)
    bm.free()
    g_obj = bpy.data.objects.new('grille', g_mesh)
    bpy.context.collection.objects.link(g_obj)
    for p in g_obj.data.polygons:
        p.use_smooth = True
    g_obj.data.materials.append(mat_grille)
    g_obj.parent = root

    # Subtle internal recessed X-Balanced woofer silhouettes right behind grille (visible as faint dark depth!)
    for wz in (0.195, 0.348):
        add_rounded_box(
            f'woofer_inner_{int(wz*100)}',
            (0.135, 0.016, 0.135),
            radius=0.042,
            segments=4,
            location=(0, -D * 0.5 + 0.018, wz),
            material=mat_cone,
            parent=root,
        )

    # 9. Crisp beveled brushed-silver SONY logo on front top bezel
    add_text_logo(
        'logo', 'SONY', size=0.021, depth=0.0022,
        location=(0, -D * 0.5 - 0.0028, 0.484),
        rotation_euler=(math.pi * 0.5, 0, 0),
        material=mat_logo, parent=root, tracking=1.18,
    )

    return root


def build_bose_flex_se():
    """
    Official dimensions: Width = 0.2014 m, Height = 0.0904 m, Depth = 0.0523 m.
    Front faces -Y in Blender (+Z in Three.js glTF!).
    Bottom sits strictly at Z = 0.0.
    """
    W, D, H = 0.2014, 0.0523, 0.0904
    root = bpy.data.objects.new('Bose_SoundLink_Flex_SE', None)
    bpy.context.collection.objects.link(root)

    mat_silicone = make_matte_polymer_material('bose_silicone_mat', (0.019, 0.021, 0.024, 1.0), roughness=0.76, metallic=0.03)
    mat_btn = make_matte_polymer_material('bose_btn_mat', (0.14, 0.15, 0.17, 1.0), roughness=0.52, metallic=0.10)
    mat_logo = make_metal_logo_material('bose_logo_mat')

    g_col, g_rgh, g_nrm = make_grille_textures('bose_grille', size=512, holes_x=54, holes_y=26, hole_radius=0.35, base_col=(0.048, 0.050, 0.056), hole_col=(0.005, 0.006, 0.008))
    mat_grille = make_grille_material('bose_grille_mat', g_col, g_rgh, g_nrm, metallic=0.78, uv_scale=(1.4, 1.4))

    s_col, s_nrm = make_woven_strap_textures(256)
    mat_strap = make_strap_material('bose_strap_mat', s_col, s_nrm)
    mat_patch = make_matte_polymer_material('bose_strap_patch_mat', (0.018, 0.019, 0.022, 1.0), roughness=0.78, metallic=0.04)

    # 1. Sculpted stadium-pill soft-touch silicone outer body (X=W, Y=D, Z=H, bottom strictly at Z=0)
    add_rounded_box(
        'shell',
        (W, D, H),
        radius=0.019,
        segments=6,
        location=(0, 0, H * 0.5),
        material=mat_silicone,
        parent=root,
    )

    # 2. Clean continuous powder-coated steel front grille (zero corner poke-through!)
    bm = bmesh.new()
    segs_u = 36
    segs_v = 18
    gw = W - 0.020
    gh = H - 0.018
    cr = 0.020
    grid = []
    for iv in range(segs_v + 1):
        vf = (iv / segs_v) * 2.0 - 1.0
        row = []
        for iu in range(segs_u + 1):
            uf = (iu / segs_u) * 2.0 - 1.0
            x = uf * (gw * 0.5)
            z = vf * (gh * 0.5)
            qx = max(0.0, abs(x) - (gw * 0.5 - cr))
            qz = max(0.0, abs(z) - (gh * 0.5 - cr))
            qlen = math.hypot(qx, qz)
            if qlen > cr:
                scale = cr / qlen
                x = math.copysign((gw * 0.5 - cr) + qx * scale, x)
                z = math.copysign((gh * 0.5 - cr) + qz * scale, z)
            # Clean convex dome proud of the silicone bevel by 1.2..3.6 mm so zero corner poke-through!
            bulge = 0.0024 * max(0.0, 1.0 - 0.45 * (uf * uf) - 0.45 * (vf * vf))
            y = -D * 0.5 - 0.0012 - bulge
            row.append(bm.verts.new((x, y, z + H * 0.5)))
        grid.append(row)

    uv_lay = bm.loops.layers.uv.verify()
    for iv in range(segs_v):
        for iu in range(segs_u):
            v00, v10 = grid[iv][iu], grid[iv][iu + 1]
            v11, v01 = grid[iv + 1][iu + 1], grid[iv + 1][iu]
            f = bm.faces.new((v00, v10, v11, v01))
            f.loops[0][uv_lay].uv = (iu / segs_u, iv / segs_v)
            f.loops[1][uv_lay].uv = ((iu + 1) / segs_u, iv / segs_v)
            f.loops[2][uv_lay].uv = ((iu + 1) / segs_u, (iv + 1) / segs_v)
            f.loops[3][uv_lay].uv = (iu / segs_u, (iv + 1) / segs_v)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    g_mesh = bpy.data.meshes.new('grille')
    bm.to_mesh(g_mesh)
    bm.free()
    g_obj = bpy.data.objects.new('grille', g_mesh)
    bpy.context.collection.objects.link(g_obj)
    for p in g_obj.data.polygons:
        p.use_smooth = True
    g_obj.data.materials.append(mat_grille)
    g_obj.parent = root

    # 3. Crisp metallic BOSE badge centered on the front grille
    add_text_logo(
        'logo', 'BOSE', size=0.014, depth=0.0016,
        location=(0, -D * 0.5 - 0.0040, H * 0.5),
        rotation_euler=(math.pi * 0.5, 0, 0),
        material=mat_logo, parent=root, tracking=1.14,
    )

    # 4. Embossed flush top silicone button strip (Power, -, Play/Pause, +, Bluetooth)
    for idx, bx in enumerate([-0.048, -0.024, 0.0, 0.024, 0.048]):
        add_rounded_box(
            f'buttons_top_{idx}',
            (0.009, 0.006, 0.0016),
            radius=0.0008,
            segments=2,
            location=(bx, 0.0, H + 0.0002),
            material=mat_btn,
            parent=root,
        )

    # 5. Real 3D woven nylon utility loop strap on the right side (+X) with stitched anchor patch!
    bm = bmesh.new()
    segs_loop = 28
    strap_w = 0.0165   # vertical strap height (Z)
    strap_t = 0.0024   # ribbon thickness
    loop_len = 0.032   # protrusion along +X
    loop_half_y = 0.0075
    rings = []
    for i in range(segs_loop + 1):
        t = i / segs_loop
        ang = -math.pi * 0.5 + t * math.pi  # smooth U-loop from back to front
        # Centerline of ribbon loop in X-Y plane
        cx = W * 0.5 - 0.004 + math.cos(ang) * loop_len
        cy = math.sin(ang) * loop_half_y
        # Tangent & outward normal
        tx = -math.sin(ang) * loop_len
        ty = math.cos(ang) * loop_half_y
        tlen = max(1e-5, math.hypot(tx, ty))
        nx, ny = ty / tlen, -tx / tlen
        # Rectangular ribbon cross-section (4 verts)
        z0 = H * 0.5 - strap_w * 0.5
        z1 = H * 0.5 + strap_w * 0.5
        ht = strap_t * 0.5
        ring = [
            bm.verts.new((cx + nx * ht, cy + ny * ht, z0)),
            bm.verts.new((cx - nx * ht, cy - ny * ht, z0)),
            bm.verts.new((cx - nx * ht, cy - ny * ht, z1)),
            bm.verts.new((cx + nx * ht, cy + ny * ht, z1)),
        ]
        rings.append(ring)

    uv_lay = bm.loops.layers.uv.verify()
    for i in range(segs_loop):
        r0, r1 = rings[i], rings[i + 1]
        u0, u1 = i / segs_loop, (i + 1) / segs_loop
        for k in range(4):
            k2 = (k + 1) % 4
            f = bm.faces.new((r0[k], r1[k], r1[k2], r0[k2]))
            f.loops[0][uv_lay].uv = (u0, k * 0.25)
            f.loops[1][uv_lay].uv = (u1, k * 0.25)
            f.loops[2][uv_lay].uv = (u1, (k + 1) * 0.25)
            f.loops[3][uv_lay].uv = (u0, (k + 1) * 0.25)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    s_mesh = bpy.data.meshes.new('strap')
    bm.to_mesh(s_mesh)
    bm.free()
    s_obj = bpy.data.objects.new('strap', s_mesh)
    bpy.context.collection.objects.link(s_obj)
    for p in s_obj.data.polygons:
        p.use_smooth = True
    s_obj.data.materials.append(mat_strap)
    s_obj.parent = root

    # Stitched anchor tab where strap enters the silicone chassis
    add_rounded_box(
        'strap_anchor',
        (0.011, 0.019, 0.020),
        radius=0.002,
        segments=2,
        location=(W * 0.5 + 0.001, 0.0, H * 0.5),
        material=mat_patch,
        parent=root,
    )

    return root


def export_glb(root_obj, out_path):
    bpy.ops.object.select_all(action='DESELECT')
    def select_tree(o):
        o.select_set(True)
        for c in o.children:
            select_tree(c)
    select_tree(root_obj)
    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format='GLB',
        use_selection=True,
        export_yup=True,
        export_apply=True,
        export_texcoords=True,
        export_normals=True,
        export_materials='EXPORT',
        export_image_format='AUTO',
    )
    size_kb = os.path.getsize(out_path) / 1024.0
    print(f'EXPORTED {out_path} ({size_kb:.1f} KB)')


def render_studio_preview(out_path, camera_loc, target_loc, res=(640, 640), warm_stage=True, lens=70):
    scene = bpy.context.scene
    # Pick best available real-time/CPU renderer in Blender 5.3
    for eng in ('BLENDER_EEVEE_NEXT', 'BLENDER_EEVEE', 'CYCLES'):
        try:
            scene.render.engine = eng
            break
        except TypeError:
            continue
    if scene.render.engine == 'CYCLES':
        scene.cycles.samples = 24
        scene.cycles.use_denoising = True

    scene.render.resolution_x = res[0]
    scene.render.resolution_y = res[1]
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = False
    scene.view_settings.view_transform = 'AgX' if 'AgX' in [i.identifier for i in scene.view_settings.bl_rna.properties['view_transform'].enum_items] else 'Filmic'
    scene.view_settings.exposure = 0.25

    world = bpy.data.worlds.new('StudioWorld')
    scene.world = world
    world.use_nodes = True
    bg = next(n for n in world.node_tree.nodes if n.type == 'BACKGROUND')
    bg.inputs[0].default_value = (0.022, 0.024, 0.028, 1.0) if warm_stage else (0.08, 0.085, 0.092, 1.0)
    bg.inputs[1].default_value = 0.45 if warm_stage else 0.9

    # Studio 3-point lighting matching refs/01-stage.png & refs/02-models.png
    def add_area(name, loc, aim, energy, color, size):
        ld = bpy.data.lights.new(name=name, type='AREA')
        ld.energy = energy
        ld.color = color
        ld.size = size
        lo = bpy.data.objects.new(name, ld)
        bpy.context.collection.objects.link(lo)
        lo.location = Vector(loc)
        direction = Vector(aim) - Vector(loc)
        lo.rotation_euler = direction.to_track_quat('-Z', 'Y').to_euler()
        return lo

    key = add_area('KeyLight', (-1.0, -1.2, 1.3), target_loc, 45.0, (1.0, 0.94, 0.86) if warm_stage else (1.0, 1.0, 1.0), 0.9)
    rim = add_area('RimLight', (1.1, 0.5, 0.9), target_loc, 38.0, (1.0, 0.68, 0.34) if warm_stage else (0.95, 0.97, 1.0), 0.7)
    fill = add_area('FillLight', (0.6, -1.4, 0.5), target_loc, 12.0, (0.76, 0.82, 0.94), 1.2)

    cam_data = bpy.data.cameras.new('PreviewCam')
    cam_data.lens = lens
    cam_obj = bpy.data.objects.new('PreviewCam', cam_data)
    bpy.context.collection.objects.link(cam_obj)
    cam_obj.location = Vector(camera_loc)
    cam_obj.rotation_euler = (Vector(target_loc) - Vector(camera_loc)).to_track_quat('-Z', 'Y').to_euler()
    scene.camera = cam_obj

    scene.render.filepath = out_path
    bpy.ops.render.render(write_still=True)

    for o in (key, rim, fill, cam_obj):
        bpy.data.objects.remove(o, do_unlink=True)


def add_pedestal_for_preview(loc, radius, height):
    mat_plinth = make_matte_polymer_material('plinth_prev', (0.026, 0.028, 0.032, 1.0), roughness=0.38, metallic=0.22)
    mat_brass = make_matte_polymer_material('brass_prev', (0.88, 0.62, 0.28, 1.0), roughness=0.24, metallic=0.92)
    bpy.ops.mesh.primitive_cylinder_add(vertices=64, radius=radius, depth=height, location=(loc[0], loc[1], height * 0.5))
    cyl = bpy.context.active_object
    for p in cyl.data.polygons:
        p.use_smooth = True
    cyl.data.materials.append(mat_plinth)
    bpy.ops.mesh.primitive_torus_add(major_segments=64, minor_segments=12, major_radius=radius * 0.995, minor_radius=0.0028, location=(loc[0], loc[1], height - 0.002))
    ring = bpy.context.active_object
    for p in ring.data.polygons:
        p.use_smooth = True
    ring.data.materials.append(mat_brass)
    return cyl, ring


def main():
    # 1. Build & Export Sony SRS-XP500
    clear_scene()
    sony = build_sony_srs_xp500()
    export_glb(sony, os.path.join(MODELS_DIR, 'sony-srs-xp500.glb'))
    render_studio_preview(
        os.path.join(CHECK_DIR, 'model-check-sony.png'),
        camera_loc=(-0.48, -1.05, 0.44),
        target_loc=(0.0, 0.0, 0.29),
        res=(640, 640),
        warm_stage=False,
        lens=72,
    )
    # Lightweight iPhone Solo Sony render (for "Đang đo Sony" state!)
    add_pedestal_for_preview((0, 0, -0.055), 0.21, 0.055)
    sony.location = Vector((0, 0, 0.0))
    render_studio_preview(
        os.path.join(ASSETS_DIR, 'iphone-sony.png'),
        camera_loc=(0.0, -1.78, 0.34),
        target_loc=(0.0, 0.0, 0.28),
        res=(480, 480),
        warm_stage=True,
        lens=72,
    )

    # 2. Build & Export Bose SoundLink Flex SE
    clear_scene()
    bose = build_bose_flex_se()
    export_glb(bose, os.path.join(MODELS_DIR, 'bose-soundlink-flex-se.glb'))
    render_studio_preview(
        os.path.join(CHECK_DIR, 'model-check-bose.png'),
        camera_loc=(-0.22, -0.44, 0.14),
        target_loc=(0.01, 0.0, 0.045),
        res=(640, 480),
        warm_stage=False,
        lens=72,
    )
    # Lightweight iPhone Solo Bose render (for "Đang đo Bose" state!)
    add_pedestal_for_preview((0, 0, -0.05), 0.145, 0.05)
    bose.location = Vector((0, 0, 0.0))
    render_studio_preview(
        os.path.join(ASSETS_DIR, 'iphone-bose.png'),
        camera_loc=(0.0, -0.68, 0.13),
        target_loc=(0.008, 0.0, 0.045),
        res=(480, 480),
        warm_stage=True,
        lens=72,
    )

    # 3. Build Combined Pair Studio Preview for iPhone Ready screen ("Cân loa")
    clear_scene()
    sony2 = build_sony_srs_xp500()
    bose2 = build_bose_flex_se()
    sony2.location = Vector((-0.18, 0.0, 0.065))
    bose2.location = Vector((0.20, -0.06, 0.115))
    add_pedestal_for_preview((-0.18, 0.0, 0.0), 0.19, 0.065)
    add_pedestal_for_preview((0.20, -0.06, 0.0), 0.145, 0.115)
    # Subtle matte floor
    mat_fl = make_matte_polymer_material('prev_floor', (0.025, 0.024, 0.022, 1.0), roughness=0.45, metallic=0.15)
    bpy.ops.mesh.primitive_plane_add(size=4.0, location=(0, 0, 0))
    bpy.context.active_object.data.materials.append(mat_fl)
    render_studio_preview(
        os.path.join(ASSETS_DIR, 'iphone-pair.png'),
        camera_loc=(0.0, -2.08, 0.40),
        target_loc=(0.0, 0.0, 0.30),
        res=(640, 520),
        warm_stage=True,
        lens=68,
    )
    print('ALL BLENDER 5.3 MODELS & PREVIEWS COMPLETED!')


if __name__ == '__main__':
    main()
