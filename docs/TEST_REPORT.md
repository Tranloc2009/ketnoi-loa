# Báo Cáo Kiểm Thử Kỹ Thuật — SYNCBEAT 3D (v2.0)

> **Nguyên tắc trung thực tuyệt đối**: Mọi dòng có trạng thái `PASS` dưới đây đều có lệnh chạy thực tế, mã thoát (`exit code 0`) và đầu ra kiểm chứng trong môi trường thực thi. Mọi bài kiểm thử yêu cầu hệ điều hành Windows, `.NET 8 SDK`, thiết bị WASAPI hoặc loa Bluetooth/micro vật lý đều được ghi nhận trung thực là `NOT TESTED` hoặc `HARDWARE REQUIRED`.

## 1. Môi trường thực thi phiên kiểm thử này

- **Hệ điều hành**: Linux `4.19.0-gvisor x86_64` (AI Studio Sandbox — **không phải Windows**).
- **Runtime hiện có**: `Node.js v22.24.0`, `npm 10.9.9`, `Chromium` (Playwright CLI).
- **Runtime vắng mặt**: `dotnet` (`.NET 8 SDK` không có trong container Linux), không có thiết bị WASAPI / Bluetooth / USB / Micro vật lý, không có thư mục `.git` để đẩy trực tiếp lên GitHub từ sandbox.
- **Tự động hóa CI cho Windows**: Đã cấu hình `.github/workflows/ci.yml` để chạy tự động `dotnet restore`, `dotnet build -c Release` và `dotnet test` trên runner `windows-latest` của GitHub Actions ngay khi mã được đồng bộ lên GitHub.

## 2. Lệnh đã chạy & kết quả thực tế

| Lệnh kiểm thử | Mã thoát | Kết quả thực tế |
| :--- | :---: | :--- |
| `npm run lint` (`tsc --noEmit`) | `0` | 0 lỗi TypeScript trên toàn bộ frontend & audio DSP |
| `npm test` (`tsx --test src/audio/*.test.ts`) | `0` | **25/25 bài kiểm thử PASS** (`# pass 25, # fail 0`, 783 ms) |
| `npm run build` (`vite build`) | `0` | Build production thành công, không lỗi đóng gói |
| Playwright Chromium (`1440×900`) | `0` | 0 Console Error, 0 Warning; xác nhận nhãn `WEB FALLBACK`/`DEMO`, trạng thái loa trung thực, bảng Chẩn đoán không có `PASS` mặc định và nút `Tự kiểm thử DSP` ra kết quả `PASS` (`0.0000 dB`) |
| `dotnet build` / `dotnet test` (C# Native) | N/A | **Không thể chạy trong sandbox Linux** (thiếu `.NET 8 SDK` + Windows TFM). Đã cấu hình sẵn trong `.github/workflows/ci.yml` (`windows-latest`). |

## 3. Ma trận kiểm thử T01–T18

| Mã | Hạng mục kiểm thử | Kết quả | Môi trường | Bằng chứng & Ghi chú |
| :---: | :--- | :---: | :--- | :--- |
| **T01** | PCM Fan-Out 3 sink nhận dữ liệu giống hệt nhau (FNV-1a hash) | **NOT TESTED** | Cần Windows / .NET 8 | Đã viết đầy đủ unit test xUnit `T01_FanOutThreeSinks_ReceiveIdenticalPcmHash` trong `native/SyncBeat.Native.Tests/AudioEngineTests.cs`. Chưa chạy được vì sandbox không có `dotnet`. |
| **T02** | Ring Buffer SPSC overrun/underrun không ghi đè dữ liệu chưa đọc | **NOT TESTED** | Cần Windows / .NET 8 | Đã viết unit test xUnit `T02_SpscRingBuffer_OverrunAndUnderrunTrackedWithoutSilentOverwrite`. |
| **T03** | Resampler 44.1→48 kHz & Mono→Stereo chuyển đổi chính xác | **NOT TESTED** | Cần Windows / .NET 8 | Đã viết unit test xUnit `T03_Resampler441To48k_AndMonoToStereo_ValidSignal`. |
| **T04** | Parametric EQ 24 dải (W3C Cookbook @ 44.1 / 48 / 96 kHz, LowCut=HPF, HighCut=LPF, Nyquist 32 kHz, SoftLimit -0.5 dBFS) | **PASS** (TS/Web) / **NOT TESTED** (C# Native) | Linux Node 22 + Chromium | `npm test` xác nhận sai số `< 0.08 dB` across 44.1/48/96 kHz tại 100/1k/10k Hz, 24 dải hữu hạn không NaN/Inf, Nyquist 32 kHz hợp lệ; Chromium live DSP self-test đo sai số `0.0000 dB`. Phía C# đã có `T04_*` trong xUnit. |
| **T05** | Multi-select kéo 5 điểm EQ giữ nguyên tỉ lệ log-frequency & độ lệch dB | **PASS** | Linux Node 22 | `npm test` (test #16) kiểm chứng 5 điểm kéo đồng thời giữ đúng tỉ lệ 3:1 và delta `-3.0 dB`. |
| **T06** | SmoothDelayLine đổi độ trễ 0→250 ms không gây click/pop biên độ | **NOT TESTED** | Cần Windows / .NET 8 | Đã viết unit test xUnit `T06_SmoothDelayLine_ChangeDelayDoesNotProduceClickImpulse`; phía Web Audio dùng double-buffered A/B 20 ms crossfade. |
| **T07** | Truthful speaker status & endpoint EQ namespace isolation (`win:`/`web:`/`demo:`) | **PASS** | Linux Node 22 + Chromium | `npm test` (tests #1–#3) + Playwright xác nhận không báo `STREAMING` khi chưa có tín hiệu/renderer. |
| **T08** | Windows Native WASAPI phát PCM thật qua 1 thiết bị vật lý | **HARDWARE REQUIRED** | Windows 10/11 + loa thật | Đã triển khai `WasapiSpeakerSink` (`WasapiOut` event-driven shared-mode) & `EndpointNotificationService`. Cần máy Windows + loa thật để nghiệm thu. |
| **T09** | Fan-out cùng 1 nguồn PCM tới ≥ 2 thiết bị đầu ra vật lý đồng thời | **HARDWARE REQUIRED** | Windows 10/11 + ≥2 loa thật | Đã triển khai `AudioFanOutEngine` mở nhiều `WasapiSpeakerSink` độc lập + cô lập lỗi nhánh. Cần ≥2 loa thật trên Windows để nghiệm thu. |
| **T10** | Thu âm YouTube bằng Windows Process Loopback (`VAD\Process_Loopback`) | **HARDWARE REQUIRED** | Win 10 Build 20348+ / Win 11 | Đã triển khai `ProcessLoopbackSource` (`ActivateAudioInterfaceAsync` + `IAgileObject` + `WaveFormatExStruct` Pack=1) và trả `UNSUPPORTED_OS` trên Win 10 19045. Web Fallback hỗ trợ `suppressLocalAudioPlayback: true`. |
| **T11** | Chuyển bài / tạm dừng YouTube & cảnh báo chống tiếng vang kép | **HARDWARE REQUIRED** | Windows + Chrome/Edge | Đã cài `echoWarning` khi loa mặc định bị gắn trùng lúc Process Loopback và `suppressLocalAudioApplied` ở Web Fallback. |
| **T12** | Giải mã FLAC 16/24-bit streaming (Native) & metadata parser (Web) | **PARTIAL** | Linux Node 22 (parser PASS) / Windows (streaming HARDWARE REQUIRED) | Binary FLAC/WAV parser + ảnh bìa PASS (`npm test` tests #4–#6). Giải mã FLAC streaming bằng `MediaFoundationReader` cần kiểm chứng trên Windows với file `.flac` thật. |
| **T13** | Điều chỉnh độ trễ thủ công 0–1000 ms & công thức bù trễ Smart Sync | **PASS** (thuật toán) / **HARDWARE REQUIRED** (nghe thực tế) | Linux Node 22 | `npm test` (tests #19–#25) xác nhận công thức `Target - Measured`, giới hạn drift, cross-correlation chirp và loại bỏ ngoại lai. |
| **T14** | Bảo mật Local API (loopback `127.0.0.1`, Origin allowlist, 256-bit RAM token `X-SyncBeat-Token`, giới hạn 256 KB) | **NOT TESTED** (runtime) | Cần Windows / .NET 8 | Đã triển khai đầy đủ trong `native/Program.cs` và `src/audio/nativeBridge.ts`; cần chạy trên Windows để kiểm chứng HTTP thực tế. |
| **T15** | Hot-unplug / rút dây hoặc tắt nguồn 1 loa khi đang phát | **HARDWARE REQUIRED** | Windows + ≥2 loa thật | Đã cài `IMMNotificationClient` + bắt `AUDCLNT_E_DEVICE_INVALIDATED` (`0x88890004`) cô lập nhánh lỗi. Cần rút loa thật trên Windows để nghiệm thu. |
| **T16** | **Mục tiêu nghiệm thu chính**: Mở YouTube + 2 loa Bluetooth khác hãng + chỉnh Delay & EQ riêng | **HARDWARE REQUIRED** | Windows 10/11 + 2 loa Bluetooth thật | Mã nguồn hoàn thiện cả Native WASAPI lẫn UI/DSP; phụ thuộc phần cứng Windows Bluetooth adapter hỗ trợ 2 luồng A2DP đồng thời. **Chưa thể xác nhận PASS trong sandbox Linux.** |
| **T17** | Giao diện 3D Living Audio Stage + EQ Pro + Diagnostics UI | **PASS** | Chromium 1440×900 | Xác minh trực tiếp qua Playwright: 0 Console Errors, 0 hardcoded `PASS`, layout gọn, 3D stage & spectrum chạy mượt. |
| **T18** | Trình khởi chạy nhấp đúp `START_SYNCBEAT.bat` trên Windows | **HARDWARE REQUIRED** | Windows 10/11 | Đã viết `START_SYNCBEAT.bat` + `scripts/start-syncbeat.ps1` kiểm tra Node/.NET, chống trùng cổng, poll `/api/health`. Cần chạy thử trên Windows thật. |
