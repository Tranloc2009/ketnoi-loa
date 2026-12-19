# SYNCBEAT 3D — AUDIT BASELINE & ENVIRONMENT REPORT

- **Thời điểm kiểm toán:** 2026-12-18 (UTC-8) / 2026-12-19 (UTC+7)
- **Môi trường thực thi kiểm toán:** `Linux localhost 4.19.0-gvisor #1 SMP x86_64 GNU/Linux` (AI Studio sandbox container — không phải máy Windows, không có Bluetooth adapter, không có WASAPI/loa vật lý/micro).
- **Toolchain đo được:**
  - `node -v`: `v22.24.0`
  - `npm -v`: `10.9.9`
  - `dotnet --info`: **Không có `.NET SDK`** (`dotnet: not found`)
  - `git status`: **Không có thư mục `.git`** trong workspace hiện tại (không có quyền thao tác branch/push trực tiếp từ container).
  - Lockfile hiện có: `bun.lock` (cùng `package.json` chạy script npm). Không tự ý xóa `bun.lock`; chuẩn hóa thêm lệnh `npm test` và `npm run dev:local`.

## Bảng kiểm toán thành phần trước khi sửa

| Thành phần | File | Hiện có trong code baseline | Chạy được thực tế chưa? | Bằng chứng | Ưu tiên | Blocking Issue |
| --- | --- | --- | --- | --- | --- | --- |
| Windows Native Engine HTTP & Audio Pipeline | `native/Program.cs` | Chỉ có `GET /api/health`, `GET /api/devices`, `POST /api/eq/*` | **CHƯA** | Chưa có vòng capture PCM, fan-out hay WASAPI render output; `/api/sessions` trả 404; `SpeakerRingBuffer` đứng riêng, không thread-safe; CORS cố định thiếu xác thực `X-SyncBeat-Token` | P0 | Chưa phát được âm thanh thật qua 1–2 loa WASAPI |
| Windows Native Biquad EQ DSP | `native/ParametricEqDsp.cs` | Có `StereoBiquadFilter` & `ParametricEqProcessor` 24 dải | **CHƯA NỐI PIPELINE** | Chưa gọi `ProcessInterleavedStereo` trong luồng output; `SoftLimit` đạt ~0.995 thay vì -0.5 dBFS (~0.944); lấy sample rate từ default endpoint thay vì từng loa | P0 | EQ native chưa xử lý PCM thật & sai trần limiter |
| Windows Process Loopback (YouTube) | `native/` (chưa có file riêng) | Chỉ có cờ `processLoopbackSupported` trong `/api/health` | **CHƯA** | Chưa triển khai `ActivateAudioInterfaceAsync` + `VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK` + phát hiện session Chrome/Edge | P0 | Chưa có thu âm native tiến trình trình duyệt |
| Native FLAC Decoder | `native/` (chưa có file riêng) | Chưa có decoder C# | **CHƯA** | Chưa có streaming decoder `MediaFoundationReader` / `WaveFileReader` | P1 | Chỉ dựa vào Web `decodeAudioData` (nạp toàn bộ file vào RAM) |
| Frontend Native Bridge | `src/audio/nativeBridge.ts` | Chỉ có `probeWindowsNativeEngine` và `pushEqToNativeEngine` | **PARTIAL** | Chưa có session token, devices/sessions/diagnostics, attach/detach output, playback/source control, SSE events | P0 | UI chưa điều khiển được Native Audio Engine |
| Web Audio Engine (Fallback) | `src/audio/webAudioEngine.ts` | Fan-out `AudioContext`, `setSinkId`, `getDisplayMedia`, 24-band EQ, mic chirp | **PARTIAL** | (1) `attachSinkOutput` nuốt lỗi `.play().catch(() => {})` rồi vẫn gán `routedToOwnSink=true`; (2) `WebAudioEqChain.rebuildChain` disconnect đột ngột gây nguy cơ click/pop; (3) Auto Calibration fallback `src.connect(ctx.destination)` đo nhầm loa mặc định; (4) `getDisplayMedia` chưa yêu cầu `suppressLocalAudioPlayback`; (5) `createScriptProcessor` legacy | P0 | Sai trạng thái định tuyến loa & rủi ro đo nhầm loa khi calibrate |
| Trạng thái loa & UI App | `src/App.tsx` | Sân khấu 3D, dock 3 nút, FLAC library, EQ Pro | **PARTIAL** | Gán `STREAMING` theo `isPlaying || captureState.active` không dựa trên trạng thái renderer/tín hiệu thật; lưu EQ theo session `speaker.id` thay vì stable endpoint ID; chưa cảnh báo khi phát với 0 loa | P1 | Báo `STREAMING` giả khi loa chưa thực sự nhận stream |
| Bảng Chẩn đoán & Kiểm thử | `src/components/SettingsDrawer.tsx` | Có tab Chẩn đoán & Kiểm thử | **SAI CHÍNH SÁCH** | Khởi tạo cứng `T01: PASS` và `T03: PASS` không có evidence/timestamp thực tế | P1 | Vi phạm nguyên tắc không có `PASS` giả |
| FLAC Parser | `src/audio/flacParser.ts` | Đọc binary `STREAMINFO`, `VORBIS_COMMENT`, `PICTURE` | **PASS (Parser)** | 3/3 unit test `flacParser.test.ts` pass; chỉ là metadata parser, không phải decoder | P2 | Cần ghi nhãn rõ là metadata parser |
| Parametric EQ UI & Math | `src/audio/parametricEq.ts`, `ParametricEqCanvas.tsx`, `ParametricEqModal.tsx` | 24 dải Biquad, log 20Hz–20kHz, ±24dB, multi-drag, undo/redo, FFT | **PASS (Web)** | 7/7 unit test `parametricEq.test.ts` pass; giữ nguyên UI và mở rộng test 44.1/48/96kHz + Nyquist | P2 | Giữ nguyên và tăng cường kiểm thử DSP |
| Windows Launcher | `START_SYNCBEAT.bat` | Mở `dotnet run` + `npm run dev` + `timeout /t 3` | **FRAGILE** | Không kiểm tra sẵn sàng port/health, không chống chạy trùng, không bắt lỗi `dotnet build`, bind `0.0.0.0` qua `npm run dev` | P1 | Dễ race/mở trình duyệt khi server chưa sẵn sàng |
| Test Script & CI | `package.json` | Chưa có `"test"` script, chưa có GitHub Actions | **CHƯA** | Test chỉ chạy tay qua `npx tsx --test`; chưa có CI kiểm tra build `.NET 8` trên `windows-latest` | P1 | Thiếu tự động kiểm chứng cross-platform |
