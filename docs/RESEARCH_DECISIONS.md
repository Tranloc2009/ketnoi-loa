# SYNCBEAT 3D — RESEARCH & TECHNICAL DECISIONS

Mọi quyết định kỹ thuật dưới đây được đối chiếu từ tài liệu gốc của Microsoft Learn, NAudio, MDN và W3C trước khi triển khai.

## 1. Windows Process Loopback Capture (YouTube / Chrome / Edge)
- **Nguồn:**
  - Microsoft ApplicationLoopback Sample: https://github.com/microsoft/Windows-classic-samples/tree/main/Samples/ApplicationLoopback
  - `AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS`: https://learn.microsoft.com/en-us/windows/win32/api/audioclientactivationparams/ns-audioclientactivationparams-audioclient_process_loopback_params
- **API & Yêu cầu OS:** `ActivateAudioInterfaceAsync` với chuỗi pseudo-device `VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK` (`"VAD\\Process_Loopback"`), cấu trúc `AUDIOCLIENT_ACTIVATION_PARAMS` gói trong `PROPVARIANT` (`VT_BLOB`), chế độ `PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE`, callback `IActivateAudioInterfaceCompletionHandler` kèm marker `IAgileObject`.
- **Giới hạn OS:** Chỉ hỗ trợ **Windows 10 Build 20348 trở lên** hoặc Windows 11. Windows 10 22H2 (Build 19045) **KHÔNG** hỗ trợ.
- **Quyết định:** Triển khai COM interop C# chuẩn trong `native/AudioSources.cs` kết hợp kiểm tra runtime `OperatingSystem.IsWindowsVersionAtLeast(10, 0, 20348)`. Nếu OS cũ hơn, trả về trạng thái `UNSUPPORTED_OS` và chuyển sang **Web Fallback** (`getDisplayMedia`) một cách minh bạch; tuyệt đối không đánh đồng `WasapiLoopbackCapture` (system mix) với process loopback.
- **Chống tiếng vang kép:** Thu riêng process tree giúp không thu ngược âm thanh SYNCBEAT phát ra, nhưng bản thân Chrome/Edge vẫn phát ra loa mặc định của Windows. Hệ thống phát hiện thiết bị mặc định, cảnh báo nếu loa mặc định cũng nằm trong danh sách phát SYNCBEAT, và hướng dẫn người dùng chọn đầu ra hoặc chỉnh *App Volume & Device Preferences* trên Windows (không tự ý mute Chrome làm mất capture, không tự cài virtual cable).

## 2. WASAPI Multi-Endpoint Rendering & Device Recovery
- **Nguồn:**
  - WASAPI Rendering a Stream: https://learn.microsoft.com/en-us/windows/win32/coreaudio/rendering-a-stream
  - `IAudioClient3::InitializeSharedAudioStream`: https://learn.microsoft.com/en-us/windows/win32/api/audioclient/nf-audioclient-iaudioclient3-initializesharedaudiostream
  - Device Events & Recovery: https://learn.microsoft.com/en-us/windows/win32/coreaudio/device-events ; https://learn.microsoft.com/en-us/windows/win32/coreaudio/recovering-from-an-invalid-device-error
  - `IAudioClock::GetPosition`: https://learn.microsoft.com/en-us/windows/win32/api/audioclient/nf-audioclient-iaudioclock-getposition
- **Quyết định:** Mỗi endpoint loa sở hữu một `WasapiOut` độc lập ở **shared mode + event-driven** (`AudioClientShareMode.Shared`, `useEventSync: true`), không hardcode exclusive mode hay period 1 ms. Đăng ký `IMMNotificationClient` qua `EndpointNotificationService` để bắt rút/cắm loa, đổi trạng thái hoặc `AUDCLNT_E_DEVICE_INVALIDATED` (`0x88890004`) và chỉ đưa nhánh loa lỗi về `DISCONNECTED`/`ERROR` mà không làm sập các loa còn lại.

## 3. Khóa phiên bản NAudio 2.2.1 trên .NET 8
- **Nguồn:** https://github.com/naudio/NAudio ; https://github.com/naudio/NAudio/blob/main/Docs/WasapiOut.md ; https://github.com/naudio/NAudio/blob/main/RELEASE_NOTES.md
- **Quyết định:** Giữ `NAudio 2.2.1` + `NAudio.Wasapi 2.2.1` trên `net8.0-windows10.0.19041.0` thay vì nâng cấp mù quáng lên NAudio 3.x (`WasapiPlayerBuilder` yêu cầu .NET 9+). Tất cả lời gọi API trong `native/` tuân thủ đúng chữ ký NAudio 2.2.1.

## 4. Giải mã FLAC Native (Streaming) vs Web Fallback
- **Nguồn:** https://github.com/naudio/NAudio/discussions/1130 ; https://developer.mozilla.org/en-US/docs/Web/API/BaseAudioContext/decodeAudioData
- **Quyết định:**
  - `src/audio/flacParser.ts` được ghi nhãn rõ là **Binary Metadata Parser** (không phải decoder).
  - Trên Windows Native: dùng `MediaFoundationReader` (và `WaveFileReader` cho WAV) đọc theo từng chunk PCM để không nạp toàn bộ file lớn (ví dụ >100 MB) vào RAM; kiểm tra lỗi codec rõ ràng thay vì phát silence giả.
  - Trên Web Fallback: `AudioContext.decodeAudioData()` giải mã nguyên file vào bộ nhớ và resample theo `AudioContext.sampleRate`; cảnh báo file lớn (>80 MB) và hiển thị tách biệt **Source Format** (ví dụ `FLAC 24-bit / 96 kHz`) với **Output Format** (`Shared OS Mixer 48 kHz`). Không quảng cáo Bluetooth Lossless hay Bit-perfect.

## 5. Browser Tab Capture & `setSinkId` (Web Fallback)
- **Nguồn:**
  - `getDisplayMedia`: https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getDisplayMedia
  - `suppressLocalAudioPlayback`: https://developer.mozilla.org/en-US/docs/Web/API/MediaTrackConstraints/suppressLocalAudioPlayback
  - `setSinkId` / `selectAudioOutput`: https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/setSinkId ; https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/selectAudioOutput
- **Quyết định:** Luôn yêu cầu thao tác cấp quyền rõ ràng từ người dùng khi dùng `getDisplayMedia`, feature-detect và truyền `suppressLocalAudioPlayback: true` (kèm fallback nếu trình duyệt không hỗ trợ), đồng thời kiểm chứng thật cả `setSinkId()` lẫn `audioEl.play()`. Nếu thất bại, báo lỗi thật và tuyệt đối không gắn cờ `routedToOwnSink = true`.

## 6. Biquad IIR Parametric EQ & Limiter Ceiling
- **Nguồn:** W3C Audio EQ Cookbook https://www.w3.org/TR/audio-eq-cookbook/ ; `BiquadFilterNode.getFrequencyResponse`: https://developer.mozilla.org/en-US/docs/Web/API/BiquadFilterNode/getFrequencyResponse
- **Quyết định:** Dùng công thức RBJ Audio EQ Cookbook thống nhất giữa JS (`src/audio/parametricEq.ts`) và C# (`native/ParametricEqDsp.cs`), xác minh Low Cut = High-pass, High Cut = Low-pass, kiểm soát Nyquist theo `sampleRate` thực của từng nhánh. Chỉnh `SoftLimit` trong C# về đúng trần `-0.5 dBFS` (`0.94406`), chặn NaN/Inf/denormal. Trên Web Audio, thay `rebuildChain()` ngắt kết nối đột ngột bằng **double-buffered A/B crossfade 20 ms** để loại bỏ click/pop khi thêm/xóa/đổi loại điểm EQ.

## 7. Bảo mật Local Control API
- **Quyết định:** Native Engine chỉ lắng nghe `127.0.0.1:48731`. Mọi yêu cầu phải đến từ Origin allowlist (`http://localhost:3000`, `http://127.0.0.1:3000`), không dùng wildcard `*`. Sinh token phiên ngẫu nhiên 256-bit bằng `RandomNumberGenerator` trong bộ nhớ (không in ra log, không lưu file, client chỉ giữ trong RAM), bắt buộc header `X-SyncBeat-Token` cho mọi thao tác thay đổi trạng thái (`POST`/`DELETE`), giới hạn kích thước payload `256 KB` và không trả stack trace ra ngoài.
