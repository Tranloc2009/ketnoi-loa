# SYNCBEAT 3D — Windows Audio Routing & Compatibility Notes

## Kiến trúc thực tế

1. **Web Audio Engine (Hoạt động trực tiếp trên trình duyệt)**:
   - Giải mã **FLAC / WAV / MP3** trực tiếp thành PCM bằng `AudioContext.decodeAudioData()` (chỉ giải mã 1 lần rồi fan-out đến tất cả nhánh loa).
   - Phân tích metadata binary FLAC thật: `STREAMINFO` (bit depth 16/24-bit, sample rate 44.1/48/96/192 kHz, duration), `VORBIS_COMMENT` (title, artist, album), `PICTURE` (ảnh bìa nhúng).
   - Thu âm **YouTube / thẻ Chrome hoặc Edge** trực tiếp qua `navigator.mediaDevices.getDisplayMedia({ audio: true, video: true })` (dừng track video ngay sau khi lấy audio track).
   - Định tuyến đầu ra riêng từng loa khi trình duyệt hỗ trợ `HTMLMediaElement.setSinkId()`.
   - `DelayNode` bù trễ mượt 0–1000 ms, ma trận DSP kênh Trái/Phải/Stereo, EQ theo chế độ và `DynamicsCompressorNode` limiter chống clipping.
   - Auto Calibration sử dụng tín hiệu log-chirp, cross-correlation (matched filtering), tính SNR và loại outlier.

2. **Windows Native Audio Engine (`native/SyncBeat.Native.csproj`)**:
   - Companion service C# .NET 8 + NAudio/WASAPI chạy ở loopback `http://127.0.0.1:48731`.
   - Khám phá thiết bị thật qua `MMDeviceEnumerator` và đọc MixFormat thực tế.
   - Dành cho máy Windows khi cần **WASAPI Process Loopback Capture** (Windows 10 Build 20348+ / Windows 11) để thu riêng Chrome/Edge mà không cần extension trình duyệt và không thu ngược âm thanh của SYNCBEAT.

## Giới hạn trung thực

- Trong môi trường Linux / Web preview, **không thể** chạy trực tiếp Windows WASAPI hoặc xác nhận phần cứng loa Bluetooth thật.
- **Không** cam kết Bluetooth Lossless / Bit-perfect trên Windows khi qua shared mixer hoặc codec A2DP Bluetooth nén.
- **Không** sử dụng virtual audio device hoặc tự ý thay đổi thiết bị mặc định Windows mà không có sự đồng ý rõ ràng của người dùng.
- Các bài kiểm thử phần cứng (2–3 loa Bluetooth khác hãng đồng thời, soak-test 60 phút, đo micro phòng thật) được đánh dấu trung thực là `HARDWARE REQUIRED` / `NOT TESTED` trong bảng **Cài đặt → Chẩn đoán & Kiểm thử**.

## Cách chạy trên Windows

1. Nhấp đúp `START_SYNCBEAT.bat` (cần Node.js; khuyến nghị cài thêm .NET 8 SDK để kích hoạt Native Audio Engine).
2. Trình duyệt tự mở tại `http://localhost:3000`.
3. Với YouTube trên Chrome/Edge: bấm **Mở YouTube**, mở bài nhạc rồi bấm **Thu âm trình duyệt** và tích **Chia sẻ âm thanh thẻ**.
4. Với FLAC: kéo thả file `.flac` (16-bit hoặc 24-bit) trực tiếp vào sân khấu 3D hoặc bấm **Import**.
