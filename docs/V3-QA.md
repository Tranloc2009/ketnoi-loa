# SYNCBEAT 3D v3.0 — Ma Trận Kiểm Thử & QA

> Phân biệt trung thực giữa **Đã triển khai**, **Đã kiểm thử mô phỏng (PASS)** và **Chưa thử trên phần cứng thật (HARDWARE REQUIRED)**.

## 1. Kết quả chạy kiểm thử cục bộ (Windows 11, Node v26.15.0, chưa có .NET 8 SDK)

| Lệnh | Kết quả | Chi tiết |
| :--- | :---: | :--- |
| `node scripts/check-phone.mjs` | **PASS** | v2.3 chirp (44.1/48 kHz, `-285..+298 ms`, anti-alias `6.2 kHz`, stereo anti-phase) + v3 markers, A–B–B–A level (`+4.2` / `−6.0 dB`, sai số `≤ 0.5 dB`), `+5 dB @ 160 Hz` peak, `−15 dB @ 95 Hz` null, từ chối AGC / clipping / truncate / silence |
| `npm.cmd run lint` (`tsc --noEmit`) | **PASS** | 0 lỗi TypeScript |
| `npm.cmd test` (`tsx --test src/audio/*.test.ts`) | **PASS** | **33/33 tests pass** (gồm level trim, bass allocation, mono-fold phase check, Auto EQ, Room Correction 3 điểm, backup/migration v2.3→v3, model 3D Sony/Bose, và end-to-end synthetic pipeline) |
| `npm.cmd run build` (`vite build`) | **PASS** | Build production thành công (~580 ms, `dist/assets/index-*.js` ~1.09 MB) |
| `dotnet test` / `dotnet publish` | **CI ONLY** | Máy cục bộ chưa có `.NET 8 SDK`; kiểm chứng tự động qua `.github/workflows/windows-preview.yml` (`windows-latest`) |
| `python -X utf8 scripts/smart-sync-edge.py` | **CI ONLY** | Chạy tự động trên GitHub Actions `windows-latest` kèm chụp ảnh `1920×1080`, `1366×768`, `1280×720`, `900×660`, `390×844`, `375×667` |

## 2. Trạng thái theo nhóm nghiệm thu

| Nhóm | Mô phỏng / Tự động | Phần cứng thật | Ghi chú |
| :--- | :---: | :---: | :--- |
| Timing (44.1/48 kHz, cả hai dấu) | PASS (`check-phone.mjs`, `v3DspPlanner.test.ts`) | HARDWARE REQUIRED | Cần xác nhận trên Sony + Bose + Safari iPhone |
| Chất lượng thu (clip, AGC, silence, truncate, anti-alias) | PASS (`check-phone.mjs`) | HARDWARE REQUIRED | Chưa thử file M4A thực tế từ Voice Memos iOS |
| Cân mức (400–2500 Hz, trần −9 dB) | PASS (`v3DspPlanner.test.ts`) | HARDWARE REQUIRED | Sai số fixture sạch ≤ 0.5 dB |
| Phân bổ bass + fallback khi rớt Sony | Đã viết xUnit C# (`AudioEngineTests.cs`) + TS test | HARDWARE REQUIRED | Kiểm chứng C# trên GitHub Actions |
| Auto EQ (≤ 6 band, Q 0.5–3, không boost hố) | PASS (`v3DspPlanner.test.ts`) | HARDWARE REQUIRED | Đáp tuyến thực tế trong phòng cần đo lại |
| Room Correction (3 điểm, đỉnh chung, giới hạn 1 điểm −3 dB) | PASS (`v3DspPlanner.test.ts`) | HARDWARE REQUIRED | — |
| Migration `syncbeat:ear:v1` → backup + v3 | PASS (`roomProfileStore.test.ts`) | — | Sao lưu an toàn không xóa key cũ |
| Bảo mật QR (`FixedTimeEquals`, `4096 B`, rate limit, TTL, shutdown) | Đã triển khai + CI LAN smoke test | HARDWARE REQUIRED | Cần thử trên Wi-Fi nhà riêng với iPhone |
| CKEY AI tùy chọn | Đã triển khai (metrics-only, zero key storage) | NOT TESTED LIVE | Không tự gọi API thật khi chưa được phép |
| Soak-test 30–60 phút (CPU, RAM, GPU, underrun thực tế) | `SmartSync_TracksClockOverThirtyMinutes` (C# xUnit mô phỏng) | HARDWARE REQUIRED | Cần chạy thực tế trên PC + 2 loa Bluetooth |

## 3. Kịch bản tự xác nhận trên phần cứng thật của Lộc
1. Mở bản ZIP Windows v3.0.0, kết nối Sony SRS-XP500 (48 kHz) và Bose Flex SE SoundLink (44.1 kHz).
2. Phát nhạc FLAC 15–30 phút, mở **Cài đặt → Chẩn đoán** ghi nhận `bufferFillMs`, `driftPpm`, `underrunSamples`, `limiterHitCount`.
3. Chạy **Cân phòng bằng iPhone** (3 điểm) bằng Safari iPhone (nếu video lỗi, dùng *Ghi âm → Chia sẻ → Lưu vào Tệp* chọn M4A).
4. Tắt nguồn Sony trong lúc phát để xác nhận Bose tự trả về **Toàn dải (tự động)** mà không mất tiếng.
5. Bật lại Sony, bấm **Kiểm tra nhanh** để xác nhận bù trễ mới mà không mất EQ.
