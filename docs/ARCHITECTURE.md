# Kiến Trúc Kỹ Thuật SYNCBEAT 3D (v2.0)

## 1. Luồng dữ liệu âm thanh Master PCM thống nhất

```
[Nguồn duy nhất đang hoạt động]
  ├── YouTube / Trình duyệt (Windows Process Loopback - Win 10 Build 20348+ / Win 11)
  ├── File FLAC / WAV / MP3 cục bộ (Streaming MediaFoundationReader / WaveFileReader)
  └── Test Signal Generator (Tạo xung/sine kiểm thử)
                    │
                    ▼  Float32 Stereo 48 kHz (hoặc SampleRate nguồn)
         ┌──────────────────────┐
         │   Master Timeline    │  streamId, sequence, sampleCount, RMS/Peak thật
         └──────────┬───────────┘
                    ▼
         ┌──────────────────────┐
         │ Master Parametric EQ │  Tối đa 24 dải Biquad W3C Cookbook + Preamp + SoftLimit -0.5 dBFS
         └──────────┬───────────┘
                    ▼  Fan-out không phá hủy (copy độc lập từng nhánh, cô lập lỗi)
      ┌─────────────┼─────────────┐
      ▼             ▼             ▼
[Nhánh Loa A]  [Nhánh Loa B]  [Nhánh Loa C]
 SPSC RingBuf   SPSC RingBuf   SPSC RingBuf   (Lock-free monotonic indices, đếm overrun/underrun)
      │             │             │
 StereoResampler (Rate đổi sang MixFormat loa + ±500 ppm drift bounded)
      │             │             │
 ChannelRole (Stereo / Left / Right)
      │             │             │
 Per-Speaker Parametric EQ (24 dải tính đúng theo sampleRate thực của loa)
      │             │             │
 SmoothDelayLine (0–1000 ms, slew không click/pop)
      │             │             │
 Gain / Mute + SoftLimiter (-0.5 dBFS) + Peak/Signal Telemetry thật
      │             │             │
 WASAPI Shared  WASAPI Shared  WASAPI Shared  (Event-driven WasapiOut mở độc lập theo IMMDevice ID)
```

## 2. Phân tách hai chế độ vận hành

| Đặc điểm | WINDOWS NATIVE (`127.0.0.1:48731`) | WEB FALLBACK (Trình duyệt) |
| :--- | :--- | :--- |
| **Phát nhiều loa thật cùng lúc** | **Có** — mỗi loa mở `WasapiOut` độc lập theo `IMMDevice.ID` | **Hạn chế** — `setSinkId` phụ thuộc trình duyệt Chromium; loa không định tuyến được rơi về đầu ra mặc định và ghi rõ `routed-to-default` |
| **Thu âm YouTube** | Windows Process Loopback (`ActivateAudioInterfaceAsync` + `VAD\Process_Loopback` trên Win 10 Build 20348+ / Win 11) | `getDisplayMedia({ audio: true, suppressLocalAudioPlayback: true })` |
| **Giải mã FLAC** | Streaming đọc theo block (`MediaFoundationReader` / `WaveFileReader`), không nạp toàn bộ file lớn vào RAM | `decodeAudioData` (cảnh báo RAM nếu file > 80 MB) |
| **Parametric EQ 24 dải** | Native C# Direct Form II Transposed + atomic snapshot swap | Web Audio `BiquadFilterNode` nối tiếp + **Double-buffered A/B 20 ms crossfade** chống click/pop khi thêm/xóa/đổi loại filter |
| **Nhãn hiển thị trên UI** | `WINDOWS NATIVE` | `WEB FALLBACK` (hoặc `DEMO` khi chỉ có loa mô phỏng) |

## 3. Hợp đồng Local API (`http://127.0.0.1:48731`) & Bảo mật

- **Chỉ nghe trên loopback**: `http://127.0.0.1:48731/` (không mở ra LAN).
- **Origin Allowlist nghiêm ngặt**: Chỉ chấp nhận `http://localhost:3000`, `http://127.0.0.1:3000`, `http://localhost:4173`, `http://127.0.0.1:4173`. Tuyệt đối không trả `Access-Control-Allow-Origin: *`. Request có `Origin` lạ trả `403`.
- **Xác thực Session Token theo phiên**: Mỗi lần khởi chạy Native Engine tạo 1 token ngẫu nhiên 256-bit bằng `RandomNumberGenerator`, lưu thuần trong RAM (không ghi log, không lưu vào `localStorage`). Frontend lấy token qua `POST /api/session/bootstrap` (chỉ được phép với Origin allowlist) và gửi header `X-SyncBeat-Token` (so sánh hằng thời gian `CryptographicOperations.FixedTimeEquals`) trên mọi lệnh thay đổi trạng thái `POST`.
- **Giới hạn payload & an toàn lỗi**: Chỉ chấp nhận `application/json`, tối đa `256 KB`, không trả stack trace thô.

### Danh sách Endpoint
- `GET /api/health` — Kiểm tra tình trạng engine, phiên bản, hỗ trợ Process Loopback (`processLoopbackSupported`).
- `GET /api/capabilities` — Chi tiết năng lực Windows Build và tính năng.
- `POST /api/session/bootstrap` — Cấp session token vào RAM cho giao diện cục bộ hợp lệ.
- `GET /api/devices` — Liệt kê thiết bị phát WASAPI (`Active`), kèm `MixFormat` và cờ mặc định.
- `GET /api/sessions` — Liệt kê các phiên âm thanh đang phát trên trình duyệt (Chrome/Edge/Firefox) với PID & mức đỉnh thực.
- `GET /api/diagnostics` — Snapshot đầy đủ nguồn đang phát, số khung đã gửi (`submittedFrames`), `underrunCount`, `overrunCount`, `lastError`, `echoRiskWarning`.
- `GET /api/events` — Luồng Server-Sent Events (SSE) đẩy chẩn đoán ~4 Hz (giới hạn tối đa 4 client đồng thời).
- `POST /api/outputs/attach` / `detach` / `update` — Gắn, tháo, cập nhật âm lượng, tắt tiếng, kênh L/R/Stereo, độ trễ cho từng `endpointId`.
- `POST /api/master/volume` — Cập nhật âm lượng tổng và mute tổng.
- `POST /api/sources/select` — Chọn nguồn duy nhất (`youtube-process`, `flac-file`, `test-tone`); tự động dừng nguồn cũ trước khi mở nguồn mới.
- `POST /api/playback/play` / `pause` / `stop` / `seek` — Điều khiển phát nhạc.
- `POST /api/sync/manual` — Đặt độ trễ thủ công (0–1000 ms) cho một loa.
- `POST /api/eq/master` & `POST /api/eq/speaker/{endpointId}` — Cập nhật cấu hình Parametric EQ 24 dải nguyên tử không nghẽn luồng audio.

## 4. Nguyên tắc Trạng thái Trung thực

Hệ thống tách biệt ba tín hiệu độc lập:
1. `sourceActive`: Nguồn nhạc/capture đang chạy.
2. `rendererReady`: Luồng phát WASAPI hoặc sink âm thanh thực sự mở thành công không lỗi.
3. `signalDetected`: Có tín hiệu thực tế (RMS/Peak > ngưỡng tĩnh và `submittedFrames > 0` trên Native).

Chỉ khi **cả ba** đều đúng và loa không bị mute/ngắt kết nối, trạng thái loa mới là `STREAMING`. Nhấn nút Play khi chưa mở được luồng loa hoặc chưa có tín hiệu sẽ giữ `AVAILABLE` hoặc `READY` (hoặc `ERROR` kèm lý do lỗi).
