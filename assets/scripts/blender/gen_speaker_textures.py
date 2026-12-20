"""Generate production 2K PBR texture maps for Sony SRS-XP500 and Bose SoundLink Flex SE.

All maps are saved to public/textures/speakers/ so both Blender Cycles and Three.js
use identical, glTF-compliant, mipmap-safe PBR inputs (Albedo, Normal, Roughness).
"""
from __future__ import annotations

import math
import os
import struct
import zlib
import numpy as np

ROOT = r"c:\Users\Loc\Downloads\ketnoi-loa"
OUT_DIR = os.path.join(ROOT, "assets", "textures", "speakers")
os.makedirs(OUT_DIR, exist_ok=True)


def write_png(path: str, img_u8: np.ndarray) -> None:
    """Fast pure-Python + zlib PNG writer supporting HxW (L), HxWx3 (RGB), HxWx4 (RGBA)."""
    if img_u8.ndim == 2:
        h, w = img_u8.shape
        color_type = 0
        raw = img_u8
    elif img_u8.ndim == 3 and img_u8.shape[2] == 3:
        h, w, _ = img_u8.shape
        color_type = 2
        raw = img_u8
    elif img_u8.ndim == 3 and img_u8.shape[2] == 4:
        h, w, _ = img_u8.shape
        color_type = 6
        raw = img_u8
    else:
        raise ValueError(f"Unsupported image shape: {img_u8.shape}")

    raw = np.ascontiguousarray(raw, dtype=np.uint8)
    # Prepend filter byte 0 to each scanline
    stride = raw.shape[1] * (1 if raw.ndim == 2 else raw.shape[2])
    flat = raw.reshape(h, stride)
    filtered = np.empty((h, stride + 1), dtype=np.uint8)
    filtered[:, 0] = 0
    filtered[:, 1:] = flat

    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", w, h, 8, color_type, 0, 0, 0)
    idat = zlib.compress(filtered.tobytes(), level=6)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")
    with open(path, "wb") as f:
        f.write(png)


def height_to_normal(height: np.ndarray, strength: float = 3.0) -> np.ndarray:
    """Convert tileable scalar height map [0..1] to OpenGL tangent-space normal RGB uint8."""
    # Central differences with wrap-around for seamless tiling
    dx = (np.roll(height, -1, axis=1) - np.roll(height, 1, axis=1)) * 0.5 * strength
    dy = (np.roll(height, -1, axis=0) - np.roll(height, 1, axis=0)) * 0.5 * strength
    nx = -dx
    ny = dy  # OpenGL +Y up (glTF standard)
    nz = np.ones_like(height)
    inv_len = 1.0 / np.sqrt(nx * nx + ny * ny + nz * nz + 1e-12)
    rgb = np.stack([
        (nx * inv_len * 0.5 + 0.5),
        (ny * inv_len * 0.5 + 0.5),
        (nz * inv_len * 0.5 + 0.5),
    ], axis=-1)
    return np.clip(rgb * 255.0 + 0.5, 0, 255).astype(np.uint8)


def fbm_tileable(size: int, octaves: list[tuple[int, float]], seed: int = 42) -> np.ndarray:
    """Fast tileable multi-octave value noise via FFT/bilinear interpolation."""
    rng = np.random.default_rng(seed)
    acc = np.zeros((size, size), dtype=np.float32)
    weight_sum = 0.0
    coords = np.arange(size, dtype=np.float32)
    for freq, amp in octaves:
        grid = rng.random((freq, freq), dtype=np.float32)
        u = (coords / size) * freq
        i0 = np.floor(u).astype(np.int32) % freq
        i1 = (i0 + 1) % freq
        t = u - np.floor(u)
        # Smoothstep
        s = t * t * (3.0 - 2.0 * t)
        # Separable 2D interpolation
        g00 = grid[i0[:, None], i0[None, :]]
        g01 = grid[i0[:, None], i1[None, :]]
        g10 = grid[i1[:, None], i0[None, :]]
        g11 = grid[i1[:, None], i1[None, :]]
        sy = s[:, None]
        sx = s[None, :]
        val = (g00 * (1 - sx) + g01 * sx) * (1 - sy) + (g10 * (1 - sx) + g11 * sx) * sy
        acc += val * amp
        weight_sum += amp
    acc /= max(weight_sum, 1e-6)
    return acc


def generate_perforated_grille(
    prefix: str,
    size: int,
    cols: int,
    hole_radius_ratio: float,
    metal_rgb: tuple[float, float, float],
    hole_rgb: tuple[float, float, float],
    metal_rough: float,
    hole_rough: float,
    normal_strength: float,
    with_alpha_holes: bool = False,
) -> None:
    """Generate equilateral-hex, anti-aliased, chamfered perforated metal grille PBR maps."""
    # Exact equilateral hex ratio: dy_cell / dx_cell = sqrt(3) -> rows = round(cols / sqrt(3))
    rows = max(8, int(round(cols / math.sqrt(3.0))))
    aspect = float(cols) / float(rows)  # ~1.732 -> equilateral hex packing!

    y = np.linspace(0.0, 1.0, size, endpoint=False, dtype=np.float32)[:, None]
    x = np.linspace(0.0, 1.0, size, endpoint=False, dtype=np.float32)[None, :]
    gx = x * cols
    gy = y * rows

    def lattice_dist(ox: float, oy: float) -> np.ndarray:
        fx = (gx - ox) - np.floor(gx - ox) - 0.5
        fy = (gy - oy) - np.floor(gy - oy) - 0.5
        return np.sqrt(fx * fx + (fy * aspect) * (fy * aspect))

    d = np.minimum(lattice_dist(0.0, 0.0), lattice_dist(0.5, 0.5))

    r_hole = hole_radius_ratio
    r_bevel = r_hole * 1.28
    aa = 1.35 / (size / float(cols))

    t_bevel = np.clip((d - r_hole) / max(r_bevel - r_hole, 1e-4), 0.0, 1.0)
    bevel_profile = t_bevel * t_bevel * (3.0 - 2.0 * t_bevel)
    hole_inside = 1.0 - np.clip((d - (r_hole - aa)) / (2.0 * aa), 0.0, 1.0)
    land_mask = 1.0 - hole_inside

    grain = fbm_tileable(size, [(32, 0.45), (96, 0.35), (256, 0.20)], seed=101 if "sony" in prefix else 202)
    height = bevel_profile * 0.90 + land_mask * (grain - 0.5) * 0.05
    height = np.clip(height, 0.0, 1.0)

    # Subtle specular catch on punched metal chamfer rim
    rim_highlight = np.clip(1.0 - np.abs(t_bevel - 0.50) * 2.1, 0.0, 1.0) * land_mask * 0.038

    channels = 4 if with_alpha_holes else 3
    albedo = np.empty((size, size, channels), dtype=np.float32)
    for c in range(3):
        albedo[..., c] = (
            hole_rgb[c] * hole_inside
            + (metal_rgb[c] + (grain - 0.5) * 0.014 + rim_highlight) * land_mask
        )
    if with_alpha_holes:
        # Open perforated holes let real 3D X-Balanced drivers subtly show through with zero sorting bugs
        # Average alpha ~ 0.65 > 0.45 cutoff so distant mipmaps remain solid dark metallic grille!
        albedo[..., 3] = np.clip(land_mask, 0.0, 1.0)
    albedo_u8 = np.clip(albedo * 255.0 + 0.5, 0, 255).astype(np.uint8)

    rough = hole_rough * hole_inside + (metal_rough + (grain - 0.5) * 0.06) * land_mask
    rough_u8 = np.clip(rough * 255.0 + 0.5, 0, 255).astype(np.uint8)
    normal_u8 = height_to_normal(height, strength=normal_strength)

    write_png(os.path.join(OUT_DIR, f"{prefix}_albedo.png"), albedo_u8)
    write_png(os.path.join(OUT_DIR, f"{prefix}_normal.png"), normal_u8)
    write_png(os.path.join(OUT_DIR, f"{prefix}_roughness.png"), rough_u8)
    open_pct = float(hole_inside.mean() * 100.0)
    print(f"[TEX] Wrote {prefix}_albedo/normal/roughness.png ({size}x{size}, hex {cols}x{rows}, open={open_pct:.1f}%)")


def generate_plastic_and_silicone() -> None:
    """Generate micro-grain fine ABS polymer (Sony) and soft-touch silicone (Bose) maps."""
    # Sony fine-grain injection-molded polymer (1024x1024 tileable)
    size = 1024
    grain = fbm_tileable(size, [(16, 0.2), (64, 0.35), (192, 0.45)], seed=303)
    normal_u8 = height_to_normal(grain, strength=1.15)
    rough = np.clip(0.42 + (grain - 0.5) * 0.14, 0.28, 0.62)
    rough_u8 = np.clip(rough * 255.0 + 0.5, 0, 255).astype(np.uint8)
    write_png(os.path.join(OUT_DIR, "sony_plastic_normal.png"), normal_u8)
    write_png(os.path.join(OUT_DIR, "sony_plastic_roughness.png"), rough_u8)
    print("[TEX] Wrote sony_plastic_normal/roughness.png (1024x1024)")

    # Bose soft-touch matte charcoal silicone (1024x1024 tileable)
    sil = fbm_tileable(size, [(12, 0.25), (48, 0.35), (160, 0.40)], seed=404)
    sil_norm = height_to_normal(sil, strength=0.75)
    sil_rough = np.clip(0.72 + (sil - 0.5) * 0.12, 0.58, 0.86)
    write_png(os.path.join(OUT_DIR, "bose_silicone_normal.png"), sil_norm)
    write_png(os.path.join(OUT_DIR, "bose_silicone_roughness.png"), np.clip(sil_rough * 255.0 + 0.5, 0, 255).astype(np.uint8))
    print("[TEX] Wrote bose_silicone_normal/roughness.png (1024x1024)")


def generate_woven_fabric_strap() -> None:
    """Generate hyper-detailed 1024x1024 diagonal/herringbone ballistic nylon weave for Bose utility loop."""
    size = 1024
    y = np.linspace(0.0, 1.0, size, endpoint=False, dtype=np.float32)[:, None]
    x = np.linspace(0.0, 1.0, size, endpoint=False, dtype=np.float32)[None, :]

    # Twill / ballistic basket weave matching refs/02-models.png bottom-right macro closeup!
    u_freq = 44.0
    v_freq = 44.0
    # Diagonal twill ridges + orthogonal yarn strands
    warp = 0.5 + 0.5 * np.cos(2.0 * math.pi * x * u_freq)
    weft = 0.5 + 0.5 * np.cos(2.0 * math.pi * y * v_freq)
    twill_phase = (x * u_freq * 0.5 + y * v_freq * 0.5)
    twill_sel = 0.5 + 0.5 * np.sin(2.0 * math.pi * twill_phase)
    # Fine multi-filament micro-rib along each strand
    micro_u = 0.5 + 0.5 * np.cos(2.0 * math.pi * x * u_freq * 4.0)
    micro_v = 0.5 + 0.5 * np.cos(2.0 * math.pi * y * v_freq * 4.0)

    strand_a = warp * (0.82 + 0.18 * micro_v)
    strand_b = weft * (0.82 + 0.18 * micro_u)
    weave_h = twill_sel * strand_a + (1.0 - twill_sel) * strand_b
    fuzz = fbm_tileable(size, [(32, 0.3), (128, 0.7)], seed=505)
    height = np.clip(weave_h * 0.88 + fuzz * 0.12, 0.0, 1.0)

    # Dark charcoal ballistic nylon with subtle silver-grey specular crown on raised fibers
    base_val = 0.055 + height * 0.095 + (fuzz - 0.5) * 0.015
    albedo = np.stack([base_val * 0.96, base_val * 0.98, base_val * 1.03], axis=-1)
    albedo_u8 = np.clip(albedo * 255.0 + 0.5, 0, 255).astype(np.uint8)
    normal_u8 = height_to_normal(height, strength=4.2)
    rough = np.clip(0.88 - height * 0.22 + (fuzz - 0.5) * 0.08, 0.55, 0.95)
    rough_u8 = np.clip(rough * 255.0 + 0.5, 0, 255).astype(np.uint8)

    write_png(os.path.join(OUT_DIR, "bose_fabric_albedo.png"), albedo_u8)
    write_png(os.path.join(OUT_DIR, "bose_fabric_normal.png"), normal_u8)
    write_png(os.path.join(OUT_DIR, "bose_fabric_roughness.png"), rough_u8)
    print("[TEX] Wrote bose_fabric_albedo/normal/roughness.png (1024x1024)")


def generate_studio_and_room_textures() -> None:
    """Generate 2K studio dark stone floor, walnut acoustic wood slats, and warm oak room floor."""
    studio_dir = os.path.join(ROOT, "assets", "textures", "studio")
    room_dir = os.path.join(ROOT, "assets", "textures", "room")
    os.makedirs(studio_dir, exist_ok=True)
    os.makedirs(room_dir, exist_ok=True)

    # 1. Studio Dark Honed Slate/Concrete Floor (1024x1024 tileable)
    s = 1024
    macro = fbm_tileable(s, [(4, 0.40), (12, 0.30), (32, 0.18), (96, 0.12)], seed=606)
    micro = fbm_tileable(s, [(64, 0.5), (192, 0.5)], seed=607)
    h_stone = np.clip(macro * 0.72 + micro * 0.28, 0.0, 1.0)
    # Subtle warm charcoal slate matching refs/01-stage.png floor reflection!
    base = 0.042 + h_stone * 0.052
    stone_rgb = np.stack([base * 1.05, base * 0.99, base * 0.95], axis=-1)
    stone_rough = np.clip(0.24 + macro * 0.30 + (micro - 0.5) * 0.08, 0.16, 0.62)
    write_png(os.path.join(studio_dir, "studio_stone_albedo.png"), np.clip(stone_rgb * 255 + 0.5, 0, 255).astype(np.uint8))
    write_png(os.path.join(studio_dir, "studio_stone_normal.png"), height_to_normal(h_stone, strength=1.4))
    write_png(os.path.join(studio_dir, "studio_stone_roughness.png"), np.clip(stone_rough * 255 + 0.5, 0, 255).astype(np.uint8))
    print("[TEX] Wrote studio_stone_albedo/normal/roughness.png (1024x1024)")

    # 2. Studio Rich Dark Walnut Wood Slats (1024x1024 anisotropic grain)
    y = np.linspace(0.0, 1.0, s, endpoint=False, dtype=np.float32)[:, None]
    x = np.linspace(0.0, 1.0, s, endpoint=False, dtype=np.float32)[None, :]
    warp = fbm_tileable(s, [(4, 0.55), (12, 0.30), (32, 0.15)], seed=707)
    rings = 0.5 + 0.5 * np.sin((x * 26.0 + warp * 4.5 + np.sin(y * math.pi * 2.0) * 0.25) * math.pi * 2.0)
    fine_fiber = fbm_tileable(s, [(32, 0.4), (128, 0.6)], seed=708)
    wood_h = np.clip(rings * 0.65 + fine_fiber * 0.35, 0.0, 1.0)
    # Rich espresso/walnut matching refs/01-stage.png left & right slats!
    r = 0.085 + wood_h * 0.145
    g = 0.048 + wood_h * 0.088
    b = 0.025 + wood_h * 0.045
    walnut_rgb = np.stack([r, g, b], axis=-1)
    walnut_rough = np.clip(0.38 + (1.0 - wood_h) * 0.24, 0.28, 0.68)
    write_png(os.path.join(studio_dir, "studio_walnut_albedo.png"), np.clip(walnut_rgb * 255 + 0.5, 0, 255).astype(np.uint8))
    write_png(os.path.join(studio_dir, "studio_walnut_normal.png"), height_to_normal(wood_h, strength=1.8))
    write_png(os.path.join(studio_dir, "studio_walnut_roughness.png"), np.clip(walnut_rough * 255 + 0.5, 0, 255).astype(np.uint8))
    print("[TEX] Wrote studio_walnut_albedo/normal/roughness.png (1024x1024)")

    # 3. Room Warm Honey Oak Planks (1024x1024 matching refs/03-room.png)
    plank_rows = 8
    plank_id = np.floor(y * plank_rows).astype(np.int32)
    rng = np.random.default_rng(808)
    plank_tint = rng.uniform(-0.045, 0.045, size=(plank_rows,)).astype(np.float32)
    plank_shift = rng.uniform(0.0, 1.0, size=(plank_rows,)).astype(np.float32)
    row_f = (y * plank_rows) - plank_id
    seam_y = np.minimum(row_f, 1.0 - row_f)
    col_x = (x * 2.0 + plank_shift[plank_id]) % 1.0
    seam_x = np.minimum(col_x, 1.0 - col_x)
    seam_mask = np.clip(np.minimum(seam_y * 65.0, seam_x * 90.0), 0.0, 1.0)

    oak_grain = 0.5 + 0.5 * np.sin((y * 42.0 + warp * 3.8) * math.pi * 2.0)
    oak_h = np.clip((oak_grain * 0.6 + fine_fiber * 0.4) * seam_mask, 0.0, 1.0)
    tint = plank_tint[plank_id]
    oak_r = np.clip((0.36 + oak_h * 0.18 + tint) * (0.35 + 0.65 * seam_mask), 0.04, 0.85)
    oak_g = np.clip((0.23 + oak_h * 0.13 + tint * 0.7) * (0.35 + 0.65 * seam_mask), 0.03, 0.70)
    oak_b = np.clip((0.12 + oak_h * 0.07 + tint * 0.4) * (0.35 + 0.65 * seam_mask), 0.02, 0.50)
    oak_rgb = np.stack([oak_r, oak_g, oak_b], axis=-1)
    oak_rough = np.clip(0.32 + (1.0 - oak_h) * 0.22 + (1.0 - seam_mask) * 0.35, 0.25, 0.88)
    write_png(os.path.join(room_dir, "room_oak_albedo.png"), np.clip(oak_rgb * 255 + 0.5, 0, 255).astype(np.uint8))
    write_png(os.path.join(room_dir, "room_oak_normal.png"), height_to_normal(oak_h, strength=2.2))
    write_png(os.path.join(room_dir, "room_oak_roughness.png"), np.clip(oak_rough * 255 + 0.5, 0, 255).astype(np.uint8))
    print("[TEX] Wrote room_oak_albedo/normal/roughness.png (1024x1024)")


def main() -> None:
    # Sony SRS-XP500 wrap-around perforated metal grille (2048x2048 equilateral hex + alpha mask)
    generate_perforated_grille(
        prefix="sony_grille",
        size=2048,
        cols=88,
        hole_radius_ratio=0.315,
        metal_rgb=(0.095, 0.098, 0.106),
        hole_rgb=(0.010, 0.011, 0.013),
        metal_rough=0.34,
        hole_rough=0.92,
        normal_strength=4.8,
        with_alpha_holes=True,
    )
    # Bose SoundLink Flex SE powder-coated micro-perforated steel grille (2048x2048 equilateral hex)
    generate_perforated_grille(
        prefix="bose_grille",
        size=2048,
        cols=76,
        hole_radius_ratio=0.30,
        metal_rgb=(0.102, 0.106, 0.114),
        hole_rgb=(0.012, 0.013, 0.016),
        metal_rough=0.38,
        hole_rough=0.94,
        normal_strength=4.4,
        with_alpha_holes=False,
    )
    generate_plastic_and_silicone()
    generate_woven_fabric_strap()
    generate_studio_and_room_textures()
    print("[TEX] All speaker, studio & room PBR textures generated cleanly.")


if __name__ == "__main__":
    main()
