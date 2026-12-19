# Các Giới Hạn Đã Biết (Known Limitations) — SYNCBEAT 3D

Tài liệu này liệt kê trung thực các giới hạn kỹ thuật của Windows, trình duyệt web và phần cứng âm thanh để người dùng nắm rõ trước khi sử dụng:

1. **Windows 10 Build 19045 (22H2) không hỗ trợ Process Loopback theo tiến trình**:
   - Microsoft chỉ bổ sung `VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK` (`"VAD\Process_Loopback"`) từ Windows 10 Build 20348 và Windows 11 trở lên.
   - Trên Windows 10 19045, Native Engine sẽ báo rõ `UNSUPPORTED_OS` cho chế độ thu YouTube theo tiến trình; người dùng vẫn dùng được toàn bộ FLAC multi-speaker WASAPI và có thể thu tab YouTube bằng chế độ Web Fallback (`getDisplayMedia`).

2. **Chống tiếng vang kép khi thu âm YouTube**:
   - Khi thu YouTube qua **Windows Process Loopback**, trình duyệt (Chrome/Edge) vẫn tự phát âm thanh ra thiết bị mặc định của Windows. Nếu bạn đồng thời gắn chính thiết bị mặc định đó vào SYNCBEAT, âm thanh sẽ phát hai lần gây vang. Native Engine sẽ hiển thị cảnh báo `echoRiskWarning` để bạn gỡ loa mặc định khỏi danh sách hoặc đặt đầu ra mặc định khác.
   - Khi thu YouTube qua **Web Fallback (`getDisplayMedia`)**, SYNCBEAT tự yêu cầu `suppressLocalAudioPlayback: true`. Nếu trình duyệt không hỗ trợ cờ này, bạn cần tắt tiếng (Mute) tab YouTube gốc bằng tay.

3. **Giới hạn phần cứng Bluetooth A2DP trên Windows**:
   - Khả năng giữ 2 loa Bluetooth A2DP hoạt động song song phụ thuộc vào bộ điều khiển Bluetooth và trình điều khiển trên máy Windows của bạn.
   - Độ trễ Bluetooth giữa hai hãng loa thường chênh lệch từ `40 ms` đến `250 ms` và có thể trôi nhẹ theo thời gian. Hãy dùng bảng **Đồng bộ** (chỉnh tay ±1 ms / ±5 ms hoặc thanh trượt 0–1000 ms) để cân khớp bằng tai hoặc đo bằng micro.

4. **Chế độ Web Fallback (không chạy Windows Native Engine)**:
   - Trình duyệt có thể không hỗ trợ `HTMLMediaElement.setSinkId()` hoặc chỉ cấp 1 đầu ra mặc định. Những loa không thể định tuyến sang sink riêng sẽ ghi rõ **`Loa mặc định (Web Fallback)`** và không thể tách tiếng vật lý riêng để đo micro (`CALIBRATION_UNAVAILABLE`).
   - File FLAC rất lớn (> 80 MB) ở Web Fallback phải giải mã toàn bộ vào RAM qua `decodeAudioData`. Để phát FLAC dài hoặc Hi-Res 24-bit/96 kHz ổn định, hãy chạy qua **Windows Native Engine** (streaming từng chunk).

5. **Tôn trọng DRM và bản quyền**:
   - SYNCBEAT không tải video YouTube, không chuyển đổi YouTube sang MP3, không yêu cầu API key và không vượt qua cơ chế bảo vệ nội dung (DRM).
