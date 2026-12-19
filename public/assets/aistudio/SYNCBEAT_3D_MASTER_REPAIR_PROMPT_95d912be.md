# SYNCBEAT 3D — MASTER REPAIR & REAL-AUDIO IMPLEMENTATION PROMPT

> Ngôn ngữ làm việc và báo cáo: TIẾNG VIỆT.  
> Repository: https://github.com/Tranloc2009/ketnoi-loa  
> Baseline được kiểm tra: `main` tại `9f4902c9bf409aa9654ac703e6d8a8a379e9c856` (19/12/2026).  
> Chế độ thực thi: SỬA MÃ NGUỒN THẬT, BUILD THẬT, KIỂM THỬ THẬT; không chỉ viết kế hoạch.

## 0. VAI TRÒ VÀ NGUYÊN TẮC

Bạn là Principal Windows Audio Engineer + Senior C#/.NET/NAudio Engineer + Audio DSP Engineer + React/Three.js Engineer + QA Lead. Hãy trực tiếp sửa, tích hợp, kiểm thử SYNCBEAT 3D trên repository hiện có. Mục tiêu sử dụng: máy Windows có các loa USB/AUX/Bluetooth; người dùng bật YouTube Chrome/Edge hoặc import FLAC, chọn 2–3 loa, căn chỉnh độ trễ, dùng EQ nhiều điểm như FabFilter Pro-Q, nghe cùng một nguồn với ít tiếng vọng nhất có thể.

**KHÔNG được làm những việc sau:** tạo lại repository, thay toàn bộ UI khi không cần, xóa chức năng đang chạy, tự động cài driver âm thanh/virtual cable, đổi default speaker toàn hệ thống, thêm API AI/đăng nhập/hosting trả phí, tự tuyên bố Bluetooth đa loa không giới hạn, giả mạo tiếng nhạc/danh sách thiết bị/số liệu latency, hiển thị `STREAMING` chỉ vì người dùng ấn Play, hoặc ghi `PASS` nếu chưa chạy bài kiểm thử tương ứng. Không tự động force-push, không ghi đè lịch sử Git. Không vượt qua DRM.

**Ưu tiên theo thứ tự:** (1) native audio pipeline phát thật 1 rồi 2 loa; (2) YouTube capture an toàn; (3) FLAC playback thật; (4) đồng bộ; (5) EQ và đo đạc; (6) UI hiện có; (7) Windows packaging. Không dành thời gian thay đổi đồ họa 3D khi audio chưa vượt mốc nghiệm thu.

Nếu môi trường Antigravity không có Windows, .NET SDK, mic hoặc loa thật: vẫn phải kiểm tra, chạy được những gì có thể, tạo Windows test harness và script; đánh dấu `HARDWARE REQUIRED`, `NOT TESTED`, `UNSUPPORTED` đúng nghĩa. Không được suy diễn kết quả.

## 1. KIỂM TOÁN REPO VÀ KHÓA BASELINE (KHÔNG BỎ QUA)

Trước khi sửa, đọc `AGENTS.md` nếu có, `README.md` nếu có, `docs/WINDOWS_COMPATIBILITY.md`, `package.json`, `vite.config.ts`, `START_SYNCBEAT.bat`, `native/SyncBeat.Native.csproj`, `native/Program.cs`, `native/ParametricEqDsp.cs`, toàn bộ `src/audio/*`, `src/components/*`, `src/stage/*`, `src/App.tsx`, `src/types/*`. Không giả định repo trùng baseline; chạy `git status`, `git branch -a`, `git log -5 --oneline`, ghi hash thực tế trước sửa. Tạo nhánh `fix/native-audio-end-to-end` từ đầu nhánh phù hợp, không mất thay đổi chưa commit.

Kiểm tra `node -v`, `npm -v`, `dotnet --info`, phiên bản Windows bằng `winver` hoặc API, kiến trúc x64, Bluetooth adapter, 2–3 endpoint thật. Đọc các script build/test hiện có, chạy baseline `npm ci` nếu tương thích với lockfile thực tế; `npm run lint`, `npm run build`, các test TypeScript qua runner phù hợp (ví dụ `tsx --test` sau khi cấu hình). Chạy `dotnet restore/build` nếu có SDK Windows. Ghi rõ mọi lệnh và exit code. `bun.lock` đang có nhưng `package.json` chỉ định npm; chọn và chuẩn hóa một package manager sau khi xác minh, không tự ý xóa lockfile hoặc phá môi trường.

Tạo `docs/AUDIT_BASELINE.md` với bảng: thành phần, file, hoạt động trong code, chạy được thực tế chưa, bằng chứng, mức ưu tiên, blocking issue. Đối chiếu tài liệu hiện có với mã nguồn, không xem mô tả README là bằng chứng chức năng thật.

### Lỗi/điểm nghi vấn tìm được trên baseline, PHẢI kiểm chứng và xử lý

- `native/Program.cs`: có `/api/health`, `/api/devices`, POST cấu hình EQ nhưng **chưa thấy** vòng capture PCM / fan-out / WASAPI render output thực sự; comment nhắc `/api/sessions` nhưng handler 404. `SpeakerRingBuffer` hiện chỉ là class đơn lẻ, chưa chứng minh nằm trong pipeline và chưa phân biệt trạng thái full/empty rõ ràng; kiểm tra an toàn đa luồng.
- `native/ParametricEqDsp.cs`: có biquad 24 band và hàm `ProcessInterleavedStereo`, nhưng **chưa thấy** được gọi trong audio output pipeline. `SoftLimit` giới hạn toán học không đúng với comment “-0.5 dBFS”; phải xác định lại ngưỡng và kiểm thử. Sample rate per-speaker không thể lấy mặc định từ default endpoint cho tất cả loa.
- `src/audio/nativeBridge.ts`: mới có health probe và push EQ JSON; chưa có giao thức điều khiển capture, FLAC, attach renderer, telemetry, lỗi streaming thật.
- `src/audio/webAudioEngine.ts`: fallback thu tab bằng `getDisplayMedia` là có thật nhưng **không phải** Process Loopback native. `attachSinkOutput()` đang `.play().catch(() => {})` rồi có thể đặt trạng thái routed mặc dù playback fail; phải kiểm tra thực và báo lỗi. `rebalanceDefaultDestination()` có logic fallback sang default: không được xem fallback này là bằng chứng mọi loa đã nhận âm thanh riêng. Đảm bảo không có nguồn phát kép do Chrome vẫn tự phát loa mặc định.
- `src/audio/webAudioEngine.ts` Auto Calibration: nhánh `src.connect(ctx.destination)` khi endpoint không route được có thể đo **loa mặc định thay vì loa được chọn**; nghiêm cấm gán kết quả đó cho loa khác. `createScriptProcessor` là legacy; đánh giá thay bằng AudioWorklet/native capture, tránh chặn UI bằng tương quan thô quá tốn CPU.
- `src/App.tsx`: có chỗ suy ra `STREAMING` từ `isPlaying || captureState.active` mà không kiểm tra renderer, audio signal hay lỗi `play`; phải tách `SOURCE_ACTIVE`, `RENDERER_ACTIVE`, `SIGNAL_DETECTED`, `ACOUSTIC_VERIFIED`.
- `src/components/SettingsDrawer.tsx`: một số `PASS` được khởi tạo cứng; thay bằng kết quả kiểm thử thực sự với timestamp/evidence. Đặc biệt parser FLAC PASS không chứng minh mọi file FLAC giải mã/phát được.
- `START_SYNCBEAT.bat`: dùng `timeout /t 3` cố định, không kiểm tra health/readiness của từng tiến trình, không tự chẩn đoán `dotnet build` lỗi; cần launcher bền vững và hướng dẫn lỗi rõ ràng.
- `package.json`: `dev` chạy Vite `--host=0.0.0.0`; mặc định chỉ bind loopback để bảo vệ Local API; mở LAN chỉ khi bật có chủ đích. Không có test script rõ ràng dù có `*.test.ts`; thêm test command và CI.
- `src/audio/parametricEq.ts`, `ParametricEqCanvas.tsx`, `ParametricEqModal.tsx`: giữ lại tối đa 24 band, đa chọn/kéo, undo/redo, preset, per-speaker EQ; kiểm thử cả DSP phản hồi thật, không chỉ UI test.
- `src/audio/flacParser.ts`: đọc binary metadata (STREAMINFO, VORBIS_COMMENT, PICTURE), **không phải decoder FLAC**. Web `decodeAudioData` phụ thuộc trình duyệt và giải mã nguyên file vào memory; bổ sung decoder native/streaming hoặc báo giới hạn đúng.
- Native CORS đang cố định Origin `http://localhost:3000` và có header `X-SyncBeat-Token` nhưng chưa có xác thực token thực sự. Kiểm tra `Origin`, CORS, loopback-only, token, độ lớn payload và giới hạn API.

## 2. NGHIÊN CỨU BẮT BUỘC — ĐỌC TÀI LIỆU GỐC TRƯỚC KHI CODE

Ưu tiên Microsoft Learn, Microsoft official sample, NAudio official repo/docs, MDN, W3C. Đọc kỹ tương thích phiên bản và giấy phép; không copy cả repo mẫu hoặc trộn API của NAudio 2.x với 3.x mà chưa kiểm tra.

1. **Microsoft official Application Loopback Sample:** https://github.com/microsoft/Windows-classic-samples/tree/main/Samples/ApplicationLoopback  
   Cụ thể `README.md`, `cpp/LoopbackCapture.cpp`, `cpp/LoopbackCapture.h`. Tìm `ActivateAudioInterfaceAsync`, `VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK`, `AUDIOCLIENT_ACTIVATION_PARAMS`, `PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE` và `EXCLUDE_TARGET_PROCESS_TREE`. Đây là **mẫu C++**, không có nghĩa NAudio 2.2.1 tự hỗ trợ tính năng process-specific capture. Cẩn trọng luồng COM, callback, stop/dispose.
2. **Microsoft AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS:** https://learn.microsoft.com/en-us/windows/win32/api/audioclientactivationparams/ns-audioclientactivationparams-audioclient_process_loopback_params. API yêu cầu Windows 10 build **20348 trở lên** hoặc Windows 11 phù hợp. Không lầm Windows 10 22H2 phổ biến build **19045** là đủ; luôn runtime detect và fallback đúng.
3. **Microsoft WASAPI Rendering a Stream:** https://learn.microsoft.com/en-us/windows/win32/coreaudio/rendering-a-stream. Học `IAudioRenderClient::GetBuffer/ReleaseBuffer`, `IAudioClient::GetCurrentPadding`, `IAudioClient::GetBufferSize`, shared-mode.
4. **Microsoft IAudioClient3 shared-mode:** https://learn.microsoft.com/en-us/windows/win32/api/audioclient/nf-audioclient-iaudioclient3-initializesharedaudiostream. Chỉ yêu cầu period thiết bị hỗ trợ; không hardcode 1ms và không mặc định exclusive.
5. **Microsoft device events/recovery:** https://learn.microsoft.com/en-us/windows/win32/coreaudio/device-events và https://learn.microsoft.com/en-us/windows/win32/coreaudio/recovering-from-an-invalid-device-error. Theo dõi `IMMNotificationClient`, `AUDCLNT_E_DEVICE_INVALIDATED`, dispose/reinit có kiểm soát.
6. **Microsoft IAudioClock:** https://learn.microsoft.com/en-us/windows/win32/api/audioclient/nf-audioclient-iaudioclock-getposition. Phân biệt stream clock và acoustic output latency, dùng QPC/timestamp đúng đơn vị.
7. **NAudio source & docs:** https://github.com/naudio/NAudio ; https://github.com/naudio/NAudio/blob/main/Docs/WasapiOut.md ; https://github.com/naudio/NAudio/blob/main/Docs/EnumerateOutputDevices.md ; https://github.com/naudio/NAudio/blob/main/RELEASE_NOTES.md. Repo đang dùng **.NET 8 + NAudio 2.2.1**; docs hiện tại của **NAudio 3.x** dùng `WasapiPlayerBuilder` và yêu cầu .NET 9+, KHÔNG nâng cấp mù quáng. Chọn giữ 2.x để sửa trước hoặc có migration spike với build/tests, ghi rõ lý do.
8. **FLAC native:** https://github.com/naudio/NAudio/discussions/1130 ; https://github.com/naudio/NAudio/blob/main/Docs/ConvertMp3ToWav.md ; https://github.com/naudio/NAudio/blob/main/Docs/CrossPlatformAudioFilesWithSoundFile.md. Thử `MediaFoundationReader` với FLAC trên máy thật, kiểm tra codec availability, rồi mới cân nhắc libsndfile có giấy phép/phân phối đúng.
9. **MDN getDisplayMedia:** https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getDisplayMedia. Tab share cần hành động người dùng/permission từng lần; không thiết kế tự động âm thầm. `suppressLocalAudioPlayback` tùy browser, không chắc luôn có: https://developer.mozilla.org/en-US/docs/Web/API/MediaTrackConstraints/suppressLocalAudioPlayback .
10. **MDN setSinkId/selectAudioOutput:** https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/setSinkId và https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/selectAudioOutput. Phải xử lý permission, browser support, rejected Promise, secure context, device removal.
11. **MDN decodeAudioData:** https://developer.mozilla.org/en-US/docs/Web/API/BaseAudioContext/decodeAudioData. Decode nguyên file, có resampling theo `AudioContext.sampleRate`; không phải đảm bảo bit-perfect hoặc memory-efficient streaming.
12. **W3C Audio EQ Cookbook:** https://www.w3.org/TR/audio-eq-cookbook/ cùng https://developer.mozilla.org/en-US/docs/Web/API/BiquadFilterNode/getFrequencyResponse. Dùng làm oracle đáp tuyến để kiểm thử biquad JS vs C# và sai số.

Sau khi đọc, tạo `docs/RESEARCH_DECISIONS.md`: mỗi quyết định kỹ thuật có nguồn đọc, URL, API/phiên bản, vì sao chọn, hạn chế, phương án fallback. Nếu tài liệu không truy cập được thì ghi rõ, không đoán cú pháp hoặc chữ ký API.

## 3. KIẾN TRÚC ĐÍCH — CHỈ MỘT NGUỒN MASTER PCM

Windows Native Mode (chế độ chính):

```text
[FLAC/WAV decoder] OR [Chrome/Edge Process Loopback Capture]
                 -> SourceAdapter (PCM + format + timestamps + status)
                 -> Master PCM Timeline / Ring Buffer / Clock
                 -> Master Parametric EQ (max 24 bands) + Preamp
                 -> Fan-out (không đọc phá hủy cùng một queue)
                 -> Branch 1/2/3:
                    Channel mapping -> Speaker EQ -> gain/limiter
                    -> resampling/format conversion
                    -> timestamp alignment / delay compensation
                    -> independent WASAPI render endpoint
                 -> device status / underrun / actual submitted frames / clock telemetry
                 -> local control API + bounded WebSocket events
```

Web Fallback Mode (khi Native không khả dụng): giữ Web Audio hiện có, `getDisplayMedia` thủ công và `setSinkId` nếu được cấp quyền; dán nhãn **WEB FALLBACK**. Không tuyên bố fallback là Windows Process Loopback; không dùng browser `deviceId` như Windows `IMMDevice` endpoint ID; hai namespace phải khác nhau. Không chạy Native render và Web render **cùng một nguồn tới cùng một loa** khi chưa được người dùng chọn, tránh double playback.

Mục tiêu là **một nguồn PCM duy nhất** cho mỗi session, có timeline frame và streamId nhất quán. Không decode một FLAC 3 lần hoặc cho từng loa đọc queue tiêu thụ chung.

## 4. MILESTONE A — RENDER HAI ĐẦU RA THẬT

**Trước YouTube, phải chứng minh hai thiết bị nhận cùng mẫu PCM.** Dùng WAV/sine/chirp và một file FLAC hợp lệ làm tín hiệu kiểm thử.

- Tạo/hoàn thiện `DeviceManager`, `MasterTimeline`, `AudioFanOut`, `SpeakerOutputWorker`, `AudioFormatAdapter`, `PlaybackCoordinator`, `AudioDiagnostics`, `EndpointNotificationService` trong `native/` (tên có thể điều chỉnh cho phù hợp repo).
- Liệt kê endpoint `DataFlow.Render`, lấy ID, friendly name, channel count, mix format, trạng thái active/unplugged/disabled (không gán `READY` khi chưa mở renderer). Khi không có default endpoint, trả lỗi có kiểm soát thay vì crash.
- Mỗi endpoint có renderer WASAPI riêng; ưu tiên **shared + event-driven**. `GetBuffer/ReleaseBuffer`, `GetCurrentPadding`, format negotiation đúng; trường hợp một endpoint từ chối `WaveFormat`, thử resample có chủ đích và báo cấu hình.
- Mỗi speaker branch nhận cùng các frame/timeline sequence, có **SPSC ring buffer** hoặc giải pháp tương đương với `readIndex`, `writeIndex`, `availableFrames`, xử lý đầy/rỗng và concurrency đúng. Không overwrite dữ liệu chưa tiêu thụ âm thầm; thống kê overrun/underrun.
- Tách luồng thời gian thực khỏi network/UI/IO. Tránh khóa dài, allocation, `Console.WriteLine`, file IO, HTTP trên audio callback. Cân nhắc buffer pooling, disposal không race.
- Sample format: internal stereo float32 (hoặc định dạng hợp lý được giải trình). Hỗ trợ mono/stereo, endian, planar/interleaved, 16/24/32 bit nguồn và output format riêng; resample chất lượng tốt khi cần. Không ghi “lossless/bitperfect” nếu có DSP, resampling hoặc Bluetooth codec nén.
- Endpoint nào không mở được stream: `ERROR` kèm mã lỗi, không làm chết cả dàn. Bật một loa phải nghe được chính loa đó; bật hai loa phải phát cùng bài, cùng vị trí nội dung, dù phần cứng có thể lệch trễ.
- Viết test bằng `FakeEndpoint`/`InMemorySink` cho fan-out. So sánh hash nội dung PCM theo timeline từng nhánh, phát hiện duplicate/drop, xác nhận không bị đọc lệch. Có phép đo peak/RMS thật, không tạo fake telemetry trong production.

**Gate A:** WAV/FLAC PCM -> một endpoint WASAPI chạy thật; sau đó hai endpoint thật nếu phần cứng cho phép. Có chứng cứ device IDs, renderer start, submitted frame counts, buffer counters, latency ước lượng; `HARDWARE REQUIRED` nếu không có máy Windows/2 loa.

## 5. MILESTONE B — YOUTUBE/CHROME/EDGE PROCESS LOOPBACK THẬT

- Nghiên cứu mẫu Microsoft ApplicationLoopback chính xác như phần 2. NAudio `WasapiLoopbackCapture` truyền thống chỉ thu **system mix của endpoint**; không được đánh đồng với include/exclude process tree.
- Trên Windows hỗ trợ API, triển khai native capture tiến trình thông qua C# COM interop đã được xác thực **hoặc** C++/Win32 helper nhỏ dựa trên official sample; chỉ thêm helper nếu đơn giản hóa đáng kể và build/package được. Không tạo driver, không đưa binary không rõ giấy phép.
- Xác định Chrome/Edge đang phát và PID/process tree. Chrome nhiều tiến trình: phân biệt browser root vs audio renderer child; phát hiện và cho chọn đúng session. Không giả định một cửa sổ = một PID độc lập. Nếu target không có audio stream thì hiển thị `NO_SIGNAL` thay vì `STREAMING`.
- Trạng thái nguồn: `NOT_SELECTED`, `CAPTURE_INITIALIZING`, `CAPTURING_WITH_SIGNAL`, `CAPTURING_SILENCE`, `CAPTURE_STOPPED`, `CAPTURE_ERROR`, `UNSUPPORTED_OS`. Cho thấy nguồn thực tế đang được chọn (Chrome/Edge, PID được kiểm chứng nếu được).
- Ưu tiên capture **chỉ process tree được chọn** để không thu tín hiệu do SYNCBEAT render. **Không đủ** để xử lý tiếng kép từ âm thanh Chrome nguyên bản vẫn ra loa mặc định: xác định rõ sound routing của source, không âm thầm mute Chrome nếu làm mất luôn capture; đánh giá cách route an toàn, cảnh báo/cho chọn output không trùng, hoặc hướng dẫn Windows App Volume & Device Preferences khi cần. Phải có kiểm thử vòng lặp/echo thực tế.
- Với Windows không hỗ trợ process-loopback, dùng **Browser Tab Capture** có người dùng cấp quyền, yêu cầu tích “Chia sẻ âm thanh thẻ”, kiểm tra khả năng `suppressLocalAudioPlayback` bằng feature detect và xác minh; không hứa tự capture không cần người dùng trên mọi Windows 10.
- Xử lý đổi bài, đổi tab, pause, Chrome restart, tab đóng, nguồn im lặng và lỗi protection/DRM; không bypass DRM. Khi source stop, dừng capture/renderer an toàn hoặc giữ silent ổn định theo session policy.

**Gate B:** phát nhạc YouTube qua Chrome/Edge, capture xuất được PCM có RMS > ngưỡng đo phù hợp, renderer thực sự submit frames. Hai loa nhận cùng nội dung nếu hardware hỗ trợ. Test tiếng kép/vòng lặp có bằng chứng. Không tuyên bố hoàn thành native capture khi chỉ chạy được `getDisplayMedia`.

## 6. MILESTONE C — FLAC HI-FI (GIỮ ĐÚNG NGỮ NGHĨA)

- Giữ `flacParser.ts` để đọc metadata và ảnh bìa, nhưng không gọi đây là decoder.
- Native decode ưu tiên `NAudio.MediaFoundationReader` hoặc Media Foundation Source Reader theo phiên bản thư viện đang khóa. Kiểm tra thật file FLAC 16/24-bit ở 44.1/48/96/192 kHz tùy máy và decoder; codec không được hỗ trợ thì báo rõ, không phát silence giả. Chỉ bổ sung libsndfile nếu có lý do, kiểm tra giấy phép và đóng gói đúng.
- Với file dài, stream PCM theo chunk/đọc có giới hạn, không decode toàn bộ 1GB file ra RAM. Nếu Web Fallback dùng `decodeAudioData`, cảnh báo file dài và memory, catch lỗi định dạng. Lưu file metadata tách với file content trong IndexedDB hoặc lưu native path khi người dùng chọn, không làm mất dữ liệu cũ.
- Phát, tạm dừng, next/previous, seek, shuffle/repeat, playlist, mất file, file hỏng, cover art lớn, nhiều track. Khi đổi nguồn YouTube↔FLAC không reset loa hoặc EQ; stop nguồn cũ trước khi mở nguồn mới, tránh double PCM.
- Mỗi nguồn cần hiển thị **source format** (file 24-bit/96 kHz) khác **rendered output format** (ví dụ shared Windows 48 kHz). Không ghi Bluetooth Lossless/Hi-Res Output nếu chưa đo chain thật.

**Gate C:** nghe được tối thiểu 3 file FLAC kiểm thử với metadata chính xác; PCM phát qua ít nhất 1 endpoint native, không chỉ parse header. Bộ kiểm thử tự động cho metadata; kiểm thử integration có fixture FLAC được cấp phép.

## 7. MILESTONE D — SMART SYNC VÀ CHỐNG VỌNG

- Master reference clock + timeline monotonic. Theo dõi `IAudioClock::GetPosition` (QPC timestamp đúng đơn vị), output padding và media frame timeline, không đánh đồng submitted frames với âm thanh thực tế vừa nghe được.
- Bù trễ mỗi loa: `target = max(measuredLatency)` và `compensation[i] = target - measuredLatency[i]`, cộng manual delay một cách được định nghĩa rõ. Tài liệu hóa thứ tự phép tính và tránh bù hai lần.
- Manual sync điều chỉnh 0–1000 ms, bước 1/10 ms, fade/crossfade/slew mượt, không click/pop, không làm chậm/gián đoạn loa khác.
- Adaptive drift correction: chỉ bật sau khi có telemetry đáng tin; sử dụng resampling tỷ lệ nhỏ và giới hạn ppm, không đổi sample rate giật cục, điều chỉnh dựa vào buffer fill và clock deviation với hysteresis; chỉ công bố drift estimate khi có đo. Tắt fallback an toàn nếu unsupported.
- Auto calibration: phát chirp riêng qua **đúng renderer của từng loa**; nếu một loa chưa route được thì báo `CALIBRATION_UNAVAILABLE` cho loa đó, **không được** thay bằng default output. Thu từ mic có consent rõ, đo SNR, reject outlier, kiểm chứng lại; không ghi/lưu bản thu âm, không đổi loa Bluetooth sang hands-free nếu không bắt buộc.
- Soak-test 60 phút, bao gồm thêm/bớt loa; đo underrun, timing deviations, CPU/RAM, chênh lệch acoustic **khi có mic phù hợp**. Không đưa chỉ tiêu “đồng bộ hoàn hảo 0ms” không đo được. Nếu latency drift thất thường, báo hạn chế Bluetooth codec/firmware.

**Gate D:** Manual delay thay đổi âm thanh thật; các phép đo auto calibration gắn đúng endpoint; có số liệu và confidence; đổi delay không gây pop đo được hoặc nghe rõ bất thường.

## 8. MILESTONE E — PARAMETRIC EQ 24 DẢI THẬT

Giữ UI hiện tại: `ParametricEqCanvas.tsx` / `ParametricEqModal.tsx` / `parametricEq.ts`, tối đa 24 band, kéo điểm theo tần số logarithmic 20 Hz–20 kHz, gain ±24dB, scroll chỉnh Q, Ctrl+chọn nhiều điểm và kéo cả nhóm, undo/redo, Preset, EQ master và mỗi speaker, copy EQ từ loa này sang loa khác. Kiểm tra với sampleRate/Nyquist thực tế (ví dụ sampleRate 32k thì không được coi 20k là tần số hợp lệ).

- Nối Native `ParametricEqProcessor.ProcessInterleavedStereo()` vào Master PCM và per-speaker branch đúng thứ tự. Đảm bảo C# DSP dùng sample rate/channels phù hợp **mỗi branch**, không lấy sample rate default endpoint cho mọi loa. Dù Native API trả `{ok:true}`, chỉ có nghĩa config accepted; cần test tín hiệu PCM sau filter mới khẳng định hiệu quả EQ.
- Bypass phải cho output gần bằng dry reference với tolerance rõ; phát hiện audio mode tone controls cộng dồn vô ý với Parametric EQ. A/B có mức âm lượng hợp lý để không bị đánh lừa do loudness khác nhau.
- Fix click/pop khi **thêm/xóa/đổi loại** band vì JS `WebAudioEqChain.rebuildChain()` hiện disconnect graph rồi nối lại. Cân nhắc double-buffered chain và short crossfade; thay đổi gain/frequency/Q dùng smoothing an toàn, không truyền hàng trăm POST mỗi giây vô kiểm soát.
- Biquad dùng W3C Audio EQ Cookbook; so sánh JS numerical response, WebAudio `getFrequencyResponse`, native DSP FFT response tại 44.1/48/96 kHz cho bell/shelf/cut/notch. Test 1/12/24 band; kiểm soát biquad stability, NaN/Inf, denormal, clipping/soft limiter ceiling thật (-0.5dBFS nếu quảng cáo). Kiểm chứng chiều filter “lowcut = highpass”, “highcut = lowpass”.
- Đồ thị tổng cộng dB phải phản ánh cascaded filters chứ không vẽ đường nối điểm đơn thuần; spectrum trước/sau EQ phải thu từ luồng PCM thật, có label rõ. Preamp/headroom/limiter bảo vệ tránh tăng bass 24 dB làm méo.
- Speaker EQ lưu theo stable endpoint ID và scope native/browser, không lưu theo ID session dễ thay đổi; khi reboot kiểm tra endpoint còn tồn tại. Không thay đổi sound profile của loa khác.

**Gate E:** tone 100Hz, 1kHz, 10kHz khi chỉnh EQ tại center frequency có mức thay đổi phù hợp với đáp tuyến kỳ vọng; 24 band chạy thật, output finite; kéo nhiều điểm khi playback không glitch nghiêm trọng; Master vs per-speaker không lẫn.

## 9. MILESTONE F — STATES, WEB UI, LOCAL API, BẢO MẬT

**Tách 3 khái niệm:** `paired/available` (Windows endpoint), `rendererReady` (đã mở được stream), `streaming` (có frames/tiến độ render), `acousticVerified` (chỉ khi đo bằng micro hoặc người dùng xác nhận). Không có acoustic mic measurement thì để `UNKNOWN`, không báo `SYNCED 100%`. Dữ liệu telemetry phải trích từ nguồn/renderer thật; demo mode tách biệt hoàn toàn.

Giao diện **giữ lại** 3D stage/3 nút chính/FLAC library/Parametric EQ. Giữ nút YouTube, chọn nguồn, kết nối loa. Chỉ sửa UX cần thiết:
- Hiển thị rõ `NATIVE AUDIO / WEB FALLBACK / DEMO`.
- Mỗi loa hiển thị `READY`, `STREAMING`, `MUTED`, `DISCONNECTED`, `ERROR` dựa trên bằng chứng renderer, không theo global isPlaying.
- Nếu Browser Output `setSinkId()` reject, không set `routedToOwnSink=true`; không nuốt lỗi `play()`. Không tự fallback sang loa mặc định mà vẫn ghi tên loa ban đầu; nếu fallback thực sự, báo `ROUTED_TO_DEFAULT` và đề nghị sửa permission.
- Không tạo loa duplicate cùng endpoint, không đếm hai browser device IDs/default aliases như hai loa vật lý.
- Khi source đang chạy nhưng không có speaker output, thông báo `Không có đầu ra đang phát` và hướng dẫn thêm loa.

Thiết kế contract API có version/schema/typed errors: `GET /api/health`, `GET /api/capabilities`, `GET /api/devices`, `GET /api/sessions`, `GET /api/diagnostics`; `POST /api/outputs/attach|detach`, `POST /api/sources/select`, `/api/playback/play|pause|stop`, `POST /api/eq/master`, `POST /api/eq/speaker/{id}`, `POST /api/sync/manual`, `POST /api/sync/calibrate`; WebSocket events cho trạng thái/counters/analyzer. Tên endpoint thực tế có thể điều chỉnh nhưng phải ổn định và tài liệu hóa OpenAPI/contract/types. Không nhồi file PCM qua JSON/WebSocket; không upload file FLAC lên server công cộng.

**Local API security:** mặc định bind `127.0.0.1`, frontend dev cũng chỉ bind loopback, allowlist đúng Origin, token phiên ngẫu nhiên bắt buộc cho thao tác thay đổi, kiểm soát method, content-type, body size, CORS preflight, logs không lộ token, không trả stack trace chứa đường dẫn nhạy cảm. Ngăn site ngoài lợi dụng localhost để điều khiển âm thanh. `GET /api/health` có thể công khai thông tin tối thiểu; tắt remote LAN nếu chưa có Party Remote thực sự.

Sửa Diagnostics để test rows lấy từ test runner/artifacts (status, runAt, environment, evidence, measured numbers). `PASS` mặc định không hợp lệ. Định nghĩa status: `PASS`, `FAIL`, `PARTIAL`, `NOT TESTED`, `HARDWARE REQUIRED`, `UNSUPPORTED`.

## 10. MILESTONE G — RELIABLE WINDOWS LAUNCHER & PACKAGING

- Giữ `START_SYNCBEAT.bat`, thêm script PowerShell hỗ trợ nếu cần, nhưng batch phải nhấp đúp chạy được: xác định đúng working directory, check Node/npm, .NET SDK hoặc published executable, không chạy duplicate engine khi port đã dùng, không race, không trông vào sleep 3s rồi mở browser.
- Kiểm tra health Native và Vite theo retry có giới hạn; log lỗi rõ, dẫn tới `http://localhost:3000` khi ready. Không che lỗi Native bằng cách mở frontend có vẻ hoạt động mà không báo rõ `WEB FALLBACK`.
- Development và production mode tách biệt. Sản phẩm release cuối dùng WebView2/.NET desktop shell hoặc local web UI với một launcher ổn định, có system tray **thực sự** nếu làm: minimize vẫn phát audio, close/exit dừng hoặc tiếp tục theo lựa chọn người dùng. Khi cửa sổ ẩn, tắt/giảm render 3D, KHÔNG stop native engine.
- Tạo artifact build Windows x64 (portable/self-contained installer khi khả thi); không tuyên bố đã test installer nếu chưa mở trên Windows. Không auto-install .NET/driver bằng quyền admin không được người dùng cho phép.

## 11. TEST MATRIX — CÁC ĐIỀU KIỆN PASS KHÔNG ĐƯỢC GIAN LẬN

### Unit/DSP (không cần loa thật)
T01: master timeline phát sinh frame có sequence timestamp monotonic; 2–3 FakeOutput cùng PCM theo timeline.  
T02: Ringbuffer không lẫn dữ liệu, không race, kiểm tra underflow/overflow và dropout accounting.  
T03: format convert 44.1→48k, mono/stereo, 16/24/32-bit, không NaN/clipping bất thường.  
T04: 1/12/24 band EQ response tại 100/1k/10k, 44.1/48/96k, shelf/cut/bell/notch, bypass, limiter ceiling.  
T05: multi-drag 3–5 EQ nodes giữ tỉ lệ tần số và delta gain; undo/redo, đổi preset không mất data.  
T06: click/pop khi insert/remove band, thay nguồn, đổi sample rate, kết nối lại.  
T07: FLAC metadata fixtures, corrupt header, embedded picture, file lớn; decode test riêng, không đánh đồng parser.

### Windows Integration (cần Windows và ít nhất một endpoint)
T08: Native boot `/api/health` + `devices`; 1 WASAPI output phát sine/chirp/WAV và thống kê thực.  
T09: mở 2 endpoint USB/HDMI/laptop -> cùng timeline PCM, âm lượng riêng, mute riêng.  
T10: YouTube Chrome/Edge capture native trên OS hỗ trợ, hoặc fallback tab với user permission, telemetry có tín hiệu thật.  
T11: không thu lại SYNCBEAT output; không nhân đôi âm thanh từ Chrome default; nếu không làm được phải `PARTIAL` với hướng dẫn.  
T12: FLAC 16-bit 44.1k / 24-bit 48k / 24-bit 96k; 192k khi decoder và thiết bị hỗ trợ; xóa file trong lúc phát, seek, next.  
T13: ngắt loa lúc phát, endpoint invalidated, reconnect, default endpoint changed; loa khác không crash.  
T14: 60 phút liên tục: error count, underrun, CPU/memory samples, eventual drift, không có memory growth vô hạn.  
T15: đóng/minimize giao diện, 3D pause và audio tiếp tục khi tính năng tray thực sự có.

### Bluetooth + Acoustic (bắt buộc phần cứng)
T16: 2 loa Bluetooth khác hãng có thể cùng stream trên máy đang thử hay không, tên endpoint và driver; không suy từ chỉ ghép đôi.  
T17: 3 loa (nếu adapter/hệ điều hành hỗ trợ), manual delay, mic calibration đúng endpoint, kiểm tra thời gian đến microphone và confidence.  
T18: thay đổi vị trí mic/loa, nhiều lần đo, error condition, người dùng có thể nghe có tiếng vọng hay không.

**Bài test nào không chạy thì không bao giờ PASS.** Trong bảng Diagnostics phải link tới log, timestamp, commit SHA, loại thiết bị và mức độ tin cậy. `build PASS` không thay thế `hardware PASS`.

Các lệnh tối thiểu cần thực hiện khi môi trường hỗ trợ: `npm ci` hoặc command khớp lockfile, `npm run lint`, `npm run test`, `npm run build`, `dotnet restore native/SyncBeat.Native.csproj`, `dotnet build native/SyncBeat.Native.csproj -c Release`, chạy test .NET bổ sung, khởi động dịch vụ, gọi health/devices/capabilities, chạy smoke test, phát tín hiệu real. Tạo GitHub Actions chạy lint/unit/build frontend và .NET trên `windows-latest` (CI không đồng nghĩa có Bluetooth thật).

## 12. GIT, CHECKPOINT, BÁO CÁO, VÀ TIÊU CHÍ KẾT THÚC

- Mỗi milestone có commit rõ ràng, ví dụ `fix(native): real multi-endpoint PCM fanout`, `feat(capture): Windows process loopback`, `fix(eq): wire DSP into native audio path`, `fix(ui): renderer-backed statuses`.
- Không thay đổi `main` trực tiếp khi chưa có approval/kiểm thử; push nhánh làm việc nếu quyền GitHub hợp lệ, không yêu cầu người dùng cung cấp token lên chat/log. Nếu thiếu quyền, ghi lý do thay vì nói đã push.
- Khi cần quyết định sản phẩm không rõ, chọn mặc định an toàn và ghi `DECISION.md`; chỉ hỏi người dùng khi cần cấp quyền thiết bị/micro/driver hoặc có tác động hệ thống thực sự.
- Khi kết thúc, phải có: `docs/AUDIT_BASELINE.md`, `docs/RESEARCH_DECISIONS.md`, `docs/ARCHITECTURE.md` (sơ đồ audio flow), `docs/TEST_REPORT.md` (ma trận với evidence), `docs/WINDOWS_COMPATIBILITY.md` cập nhật, `docs/KNOWN_LIMITATIONS.md`, `START_SYNCBEAT.bat` hoạt động theo khả năng môi trường, và hướng dẫn thao tác 1 trang bằng tiếng Việt.
- Báo cáo tổng kết: commit SHA trước/sau, branch, file thay đổi, screenshots UI nếu có, build/test exit code, thiết bị dùng thử, nguồn nhạc đã phát, CPU/RAM/underrun/sync, khả năng còn thiếu, cách chạy. Đính kèm log/ảnh/chứng cứ nếu công cụ cho phép.

### DEFINITION OF DONE THỰC TẾ

**MVP DONE chỉ khi:** (a) Native Windows Audio Engine phát được tín hiệu PCM thật tới ít nhất 1 endpoint; (b) fan-out tới 2 endpoint thật trên máy có khả năng; (c) YouTube hoặc FLAC chạy end-to-end qua cùng pipeline; (d) EQ thay đổi PCM thật; (e) mất 1 loa không crash; (f) trạng thái UI đúng; (g) không có test PASS giả. Đo đồng bộ acoustic là mốc nâng cao riêng có micro; không đánh tráo kết quả.

**NHIỆM VỤ CẦN LÀM NGAY:** Bắt đầu từ `git status` và baseline audit, đọc tất cả tài liệu trong phần 2, viết proof-of-concept Native WAV/FLAC -> TWO independent WASAPI outputs, chạy tests/build, sau đó tiếp tục từng milestone. Không dừng ở việc chỉ trả lời một kế hoạch. Không xóa hoặc xây lại phần sân khấu 3D/EQ đã có. Hãy để người dùng mở YouTube hoặc import FLAC, chọn loa thật và nghe được âm thanh thật, ổn định nhất mà Windows và phần cứng cho phép.
