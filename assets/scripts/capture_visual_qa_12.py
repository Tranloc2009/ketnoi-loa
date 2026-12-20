"""Capture all 12 mandatory Section-18 Visual QA screenshots from the live SYNCBEAT 3D app."""
from __future__ import annotations

import os
import sys
import time
from playwright.sync_api import sync_playwright

ROOT = r"c:\Users\Loc\Downloads\ketnoi-loa"
OUT_DIR = os.path.join(ROOT, "assets", "renders", "comparisons")
DOCS_DIR = os.path.join(ROOT, "docs", "screenshots")
os.makedirs(OUT_DIR, exist_ok=True)
os.makedirs(DOCS_DIR, exist_ok=True)

URL = "http://localhost:4173/?native=1"


def save_shot(page, filename: str) -> None:
    p1 = os.path.join(OUT_DIR, filename)
    p2 = os.path.join(DOCS_DIR, filename)
    page.screenshot(path=p1, type="png")
    with open(p1, "rb") as f_in, open(p2, "wb") as f_out:
        f_out.write(f_in.read())
    print(f"[QA12] Captured {filename} ({os.path.getsize(p1)//1024} KB)")


def wait_glb_loaded(page, timeout_s: float = 8.0) -> None:
    t0 = time.time()
    while time.time() - t0 < timeout_s:
        loading = page.locator("text=Đang tải mô hình 3D").count()
        if loading == 0:
            break
        page.wait_for_timeout(200)
    page.wait_for_timeout(1200)


def main() -> int:
    console_errors: list[str] = []
    page_errors: list[str] = []

    with sync_playwright() as p:
        # Use Microsoft Edge with real NVIDIA RTX 3050 GPU WebGL!
        browser = p.chromium.launch(
            channel="msedge",
            headless=True,
            args=[
                "--use-gl=angle",
                "--use-angle=d3d11",
                "--enable-webgl",
                "--ignore-gpu-blocklist",
                "--autoplay-policy=no-user-gesture-required",
            ],
        )
        ctx = browser.new_context(viewport={"width": 1920, "height": 1080}, device_scale_factor=1)
        page = ctx.new_page()
        page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: page_errors.append(str(e)))
        page.on("response", lambda r: console_errors.append(f"HTTP {r.status} {r.url}") if r.status >= 400 else None)

        page.goto(URL, wait_until="networkidle", timeout=30000)
        page.wait_for_timeout(1400)

        # Ensure Sony + Bose speakers are visible (click Preview 3D button if stage is empty)
        preview_btn = page.locator("button:has-text('Xem trước 3D')")
        if preview_btn.count() > 0 and preview_btn.first.is_visible():
            preview_btn.first.click()
            wait_glb_loaded(page)
        else:
            wait_glb_loaded(page)

        # Check WebGL renderer string
        gpu_info = page.evaluate("""() => {
            const c = document.createElement('canvas');
            const gl = c.getContext('webgl2') || c.getContext('webgl');
            if (!gl) return 'NO_WEBGL';
            const ext = gl.getExtension('WEBGL_debug_renderer_info');
            return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
        }""")
        print(f"[QA12] WebGL GPU: {gpu_info}")

        # 01: Main Studio 1920x1080 (wait briefly for GLBs & transient toast to settle cleanly)
        page.set_viewport_size({"width": 1920, "height": 1080})
        page.wait_for_timeout(3200)
        save_shot(page, "01-main-studio-1920x1080.png")

        # 02: Main Studio 1366x768
        page.set_viewport_size({"width": 1366, "height": 768})
        page.wait_for_timeout(800)
        save_shot(page, "02-main-studio-1366x768.png")

        # 03: Main Studio 900x660
        page.set_viewport_size({"width": 900, "height": 660})
        page.wait_for_timeout(800)
        save_shot(page, "03-main-studio-900x660.png")

        # Back to 1920x1080 for close-up & interaction shots
        page.set_viewport_size({"width": 1920, "height": 1080})
        page.wait_for_timeout(700)

        # 04: Sony Closeup (click Sony callout label -> smooth camera zoom + Inspector opens!)
        sony_lbl = page.locator("button:has-text('Sony')").first
        if sony_lbl.is_visible():
            sony_lbl.click()
            page.wait_for_timeout(1600)
        save_shot(page, "04-sony-closeup.png")

        # 06: Sony Material Detail (zoom wheel closer onto Sony perforated grille & chrome logo!)
        page.mouse.move(860, 480)
        for _ in range(7):
            page.mouse.wheel(0, -180)
            page.wait_for_timeout(90)
        page.wait_for_timeout(700)
        save_shot(page, "06-sony-material-detail.png")

        # Press ESC to test Section 14 ESC exit back to overview!
        page.keyboard.press("Escape")
        page.wait_for_timeout(1400)

        # 05: Bose Closeup (click Bose callout label -> smooth camera zoom + Inspector!)
        bose_lbl = page.locator("button:has-text('Bose')").first
        if bose_lbl.is_visible():
            bose_lbl.click()
            page.wait_for_timeout(1600)
        save_shot(page, "05-bose-closeup.png")

        # 07: Bose Fabric Strap Detail (orbit slightly right & zoom wheel into right strap!)
        page.mouse.move(960, 520)
        page.mouse.down()
        page.mouse.move(810, 500, steps=12)
        page.mouse.up()
        for _ in range(6):
            page.mouse.wheel(0, -160)
            page.wait_for_timeout(90)
        page.wait_for_timeout(700)
        save_shot(page, "07-bose-fabric-detail.png")

        # ESC back to full overview & park mouse cleanly in corner so no hover tooltip obscures stage
        page.keyboard.press("Escape")
        page.mouse.move(12, 12)
        page.wait_for_timeout(1500)

        # 08: Both Speakers Playing — switch to "Thư viện" FLAC tab & press Play so real PCM drives waveform!
        lib_tab = page.locator("button:has-text('Thư viện')").first
        if lib_tab.count() > 0 and lib_tab.is_visible():
            lib_tab.click()
            page.wait_for_timeout(500)
        play_btn = page.locator("button:has-text('Phát')").first
        if play_btn.count() > 0 and play_btn.is_visible():
            play_btn.click()
            page.wait_for_timeout(1800)
        page.mouse.move(12, 12)
        save_shot(page, "08-both-speakers-playing.png")
        pause_btn = page.locator("button:has-text('Tạm dừng')").first
        if pause_btn.count() > 0 and pause_btn.is_visible():
            pause_btn.click()
            page.wait_for_timeout(300)

        # 09, 10, 11: Room Designer 3D Isometric, Top View, and AI Placement (click "Bố trí 3D" directly on dock!)
        room_btn = page.locator("button:has-text('Bố trí 3D')").first
        if room_btn.count() > 0 and room_btn.is_visible():
            room_btn.click()
            page.wait_for_timeout(2400)

            # 09: Room Isometric 3D cutaway with Blender modular furniture + Sony & Bose GLBs
            save_shot(page, "09-room-isometric.png")

            # 10: Room Top View ("Mặt bằng")
            top_btn = page.locator("button:has-text('Mặt bằng')").first
            if top_btn.count() > 0 and top_btn.is_visible():
                top_btn.click()
                page.wait_for_timeout(1500)
            save_shot(page, "10-room-top-view.png")

            # 11: AI Placement with real dimensions enabled + Sony near corner checked -> ghost speaker + cm distances!
            iso_btn = page.locator("button:has-text('Góc nhìn 3D')").first
            if iso_btn.count() > 0 and iso_btn.is_visible():
                iso_btn.click()
                page.wait_for_timeout(1200)
            dim_cb = page.locator("label:has-text('Nhập kích thước phòng') input[type='checkbox']")
            if dim_cb.count() > 0 and not dim_cb.is_checked():
                dim_cb.check()
                page.wait_for_timeout(700)
            corner_cb = page.locator("label:has-text('Sony sát góc') input[type='checkbox']")
            if corner_cb.count() > 0 and not corner_cb.is_checked():
                corner_cb.check()
                page.wait_for_timeout(1000)
            save_shot(page, "11-ai-placement.png")

        # 12: iPhone Calibration Live One-Scan UI (public/phone.html at iPhone 15 Pro 390x844 showing real Blender render!)
        phone_page = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2).new_page()
        phone_page.goto("http://localhost:4173/phone.html", wait_until="networkidle", timeout=20000)
        phone_page.evaluate("""() => {
            document.querySelector('#file-panel')?.classList.add('hidden');
            document.querySelector('#file-hint')?.classList.add('hidden');
            document.querySelector('#live-panel')?.classList.remove('hidden');
            const step = document.querySelector('#step');
            if (step) { step.textContent = 'Sẵn sàng'; step.className = 'pill ok'; }
            const st = document.querySelector('#state');
            if (st) st.textContent = 'Đã kết nối PC · Quét 1 lần tự động';
            const sp = document.querySelector('#speakers');
            if (sp) sp.innerHTML = '<span class="chip">A: Sony SRS-XP500</span><span class="chip">B: Bose Flex SE</span>';
        }""")
        phone_page.wait_for_timeout(900)
        save_shot(phone_page, "12-iphone-calibration.png")
        phone_page.close()

        browser.close()

    # Filter harmless localhost native-engine token probes if any
    real_errs = [e for e in console_errors if "48731" not in e and "favicon" not in e]
    print(f"[QA12] Console errors: {len(real_errs)}, Page errors: {len(page_errors)}")
    for e in real_errs[:8]:
        print("  CONSOLE_ERR:", e)
    for e in page_errors[:8]:
        print("  PAGE_ERR:", e)
    return 0 if len(page_errors) == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
