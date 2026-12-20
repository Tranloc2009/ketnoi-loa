# SYNCBEAT 3D v3.0 — Audit Baseline (Mốc 0)

- **Repository**: `https://github.com/Tranloc2009/ketnoi-loa`
- **Branch**: `preview/antigravity-phonesync`
- **Baseline commit (v2.3.0)**: `97c7a6a5f26cce19d78530c5093630af68909862`
- **Môi trường audit cục bộ**: Windows 11, `Node.js v26.15.0`, `npm 11.21.3` (`npm.cmd`), `Python 3.15.3`, `.NET 8 Runtime 8.0.24` (chưa cài `.NET 8 SDK`, chưa cài `gh` CLI).
- **Phần cứng chưa thử nghiệm trong phiên này**: Sony SRS-XP500 (48 kHz Stereo), Bose Flex SE SoundLink (44.1 kHz Stereo), iPhone Safari thực tế.

## 1. Luồng tín hiệu v2.3.0 hiện tại

1. **Nguồn nhạc**:
   - YouTube chia sẻ tab (`getDisplayMedia` với `suppressLocalAudioPlayback: true`) hoặc file FLAC/WAV/MP3 decode trong trình duyệt (`Web Audio AudioContext` 48 kHz).
   - `AudioWorklet` (`public/syncbeat-pcm-worklet.js`) gom từng block `1024` stereo frames (8192 byte float32) và gửi qua WebSocket `ws://127.0.0.1:48731/api/pcm` (xác thực token ở message đầu tiên, không đưa token lên URL).
   - Ngoài ra Native Engine có `ProcessLoopbackSource` (`VAD\Process_Loopback`), `FlacFileSource` (MediaFoundation streaming) và `TestSignalSource`.
2. **Xử lý Master & Fan-Out (`native/AudioFanOut.cs`)**:
   - Đẩy vào `AudioFanOutEngine.PushMasterPcm` → resample về `48000 Hz` nếu cần → `MasterEq` (24-band biquad + soft limit `-0.5 dBFS`) → `MasterVolume` → ghi vào `SpscRingBuffer` (2.0 s @ 48 kHz) của từng nhánh loa độc lập.
3. **Nhánh loa độc lập (`SpeakerBranchProcessor`)**:
   - `BufferClockController` (vòng PI, mục tiêu `4800` frames = 100 ms, giới hạn `±500 ppm`, slew `150 ppm/s`).
   - Resampler phân số (`Peek`/`Consume`) từ 48 kHz sang `MixFormat.SampleRate` thực tế (ví dụ Sony 48 kHz, Bose 44.1 kHz).
   - Channel role (`left` / `right` / `stereo`) → `Per-Speaker 24-band EQ` (tính theo sample rate nhánh) → `SmoothDelayLine` (0–1000 ms) → smooth gain/mute → soft limiter `-0.5 dBFS` → `WasapiSpeakerSink` (Shared, Event-driven, latency 40 ms).
4. **Đo iPhone v2.3.0**:
   - `TestSignalSource` phát hai chirp 800–3000 Hz lệch lịch `600 ms` (up-chirp loa A, down-chirp loa B).
   - `public/phone-signal.js` hạ mẫu về `8 kHz` rồi matched filter; kết quả chỉ phục vụ đồng bộ thời gian, chưa đo mức tương đối hay đáp tuyến phổ.

## 2. Kết quả baseline trước khi sửa

| Hạng mục | Kết quả | Ghi chú |
| :--- | :---: | :--- |
| `node scripts/check-phone.mjs` | PASS | Đạt cả 2 dấu, echo, noise, thiếu loa, im lặng, ngoài ngưỡng |
| `npm.cmd run lint` (`tsc --noEmit`) | PASS | 0 lỗi TypeScript |
| `npm.cmd test` (`tsx --test src/audio/*.test.ts`) | PASS | 26/26 tests pass (404 ms) |
| `npm.cmd run build` (`vite build`) | PASS | 518 ms; chunk JS `1,030.15 kB` (gzip `282.60 kB`) |
| `npm.cmd ci` | FAIL | Repo dùng `bun.lock`, không có `package-lock.json` |
| `dotnet test` / `dotnet build` | NOT TESTED | Thiếu `.NET 8 SDK` cục bộ; sẽ kiểm chứng qua GitHub Actions `windows-latest` |
| CPU / RAM / Underrun thực tế (30–60 phút) | NOT TESTED | Cần máy Windows có 2 loa Bluetooth thật hoặc CI Windows long-run |

## 3. Các lỗi thực tế tái hiện qua đọc mã

1. **Tràn bộ đệm `_probe` & so sánh hoa/thường (`native/AudioFanOut.cs`)**:
   - `_probe` cố định `new float[1920]` (960 frames); nếu nhận block > 960 frames (ví dụ 1024 frames = 2048 float) sẽ lỗi `IndexOutOfRangeException`.
   - `branch.EndpointId == onlyEndpointId` phân biệt chữ hoa/thường trong khi dictionary dùng `StringComparer.OrdinalIgnoreCase`.
2. **Chưa lọc chống aliasing & biên mẫu cuối (`public/phone-signal.js`, `phone-page.js`)**:
   - Hạ mẫu tuyến tính thẳng từ 44.1/48 kHz xuống 8 kHz không qua low-pass filter (< 4 kHz).
   - Truy cập `samples[n + 1]` thiếu chặn biên `samples.length - 1`.
   - Chỉ đọc kênh 0 (`getChannelData(0)`) trên bản thu stereo.
3. **Tốn RAM gấp đôi khi decode FLAC & rò rỉ node EQ nhanh (`src/audio/webAudioEngine.ts`)**:
   - `arrayBuffer.slice(0)` nhân đôi dung lượng file trong RAM trước `decodeAudioData`.
   - `WebAudioEqChain.crossfadeToNewChain` hủy timer dọn slot cũ khi đổi EQ liên tiếp < 45 ms.
   - Chặn cứng `ctx.sampleRate !== 48000` và đóng socket ngay khi `bufferedAmount > 65536`.
4. **Quy ước tín hiệu đo bằng tần số ảo (`native/AudioSources.cs`)**:
   - `frequencyHz == 0` (nhịp A/B) và `frequencyHz == 1` (chirp iPhone) khó mở rộng và dễ nhầm.
5. **Thiếu lớp DSP v3 tách biệt & thống kê limiter (`native/AudioFanOut.cs`, `ParametricEqDsp.cs`)**:
   - Chưa tách `manualEq`, `trimDb`, `bassSplit`, `autoEq`, `roomEq` thành các lớp bypass độc lập có revision snapshot.
   - Chưa đếm số lần limiter hoạt động để loại bỏ phép đo bị nén.
   - Chưa có fallback tự động trả Bose về toàn dải nếu Sony rớt khi đang chia bass.
6. **Bảo mật & cleanup PhoneSync (`desktop/PhoneLink.cs`, `desktop/Program.cs`)**:
   - So sánh `X-Pair` bằng `!=` thường (nên dùng `CryptographicOperations.FixedTimeEquals`).
   - `ExitThreadCore()` chưa chủ động đóng `PhoneLink` listener.
7. **Mô hình 3D & nhận diện thiết bị (`src/audio/speakerRegistry.ts`, `src/stage/speakerModels.ts`)**:
   - `bose` / `soundlink` bị gán nhầm vào `studio-monitor` (thùng gỗ óc chó), `sony` dùng `sony-ult` nằm ngang thay vì thùng đứng dạng SRS-XP500.
8. **CI (`ci.yml`)**:
   - `.github/workflows/ci.yml` chạy `npm ci` nhưng repo không có `package-lock.json`.

## 4. Điểm cần bảo toàn từ v2.3.0

- Engine loopback `127.0.0.1:48731` + Origin allowlist + token 256-bit RAM + WebSocket PCM auth message đầu tiên.
- Listener QR tách biệt `48732` chỉ bind IP RFC1918, CSP chặt, chặn DNS rebinding, TTL có hạn.
- Chế độ **Ear Calibration A/B**, **Parametric EQ Pro 24-band**, **FLAC/WAV/MP3 Library**, **YouTube Tab Capture**, **Continuous Drift Correction**, **CKEY AI tùy chọn** (không hardcode/lưu key).
- Khóa dữ liệu cũ `syncbeat:ear:v1:<sortedIds>` phải được sao lưu trước khi migrate sang v3.
