# Tương Thích Hệ Điều Hành Windows & Phần Cứng — SYNCBEAT 3D (v2.0)

## 1. Bảng ma trận tương thích theo phiên bản Windows

| Phiên bản Windows | Phát đa loa WASAPI (`WasapiOut`) | FLAC Streaming (`MediaFoundation`) | YouTube Process Loopback (`VAD\Process_Loopback`) | Ghi chú |
| :--- | :---: | :---: | :---: | :--- |
| **Windows 11 (22H2 / 23H2 / 24H2)** | Hỗ trợ đầy đủ | Hỗ trợ đầy đủ | **Hỗ trợ đầy đủ** (Build ≥ 22000) | Khuyến nghị tối ưu |
| **Windows 10 Build 20348 trở lên** | Hỗ trợ đầy đủ | Hỗ trợ đầy đủ | **Hỗ trợ đầy đủ** | Hỗ trợ `ActivateAudioInterfaceAsync` Process Loopback |
| **Windows 10 22H2 (Build 19045)** | Hỗ trợ đầy đủ | Hỗ trợ đầy đủ | **Không hỗ trợ bởi OS** (`UNSUPPORTED_OS`) | Tự chuyển sang hướng dẫn Web Fallback (`getDisplayMedia` chọn tab YouTube) |
| **macOS / Linux / Trình duyệt đơn thuần** | Không có Native Engine | Web Audio `decodeAudioData` | Web Fallback (`getDisplayMedia`) | Giao diện hiển thị rõ nhãn `WEB FALLBACK` |

## 2. Khả năng phát 2 loa Bluetooth khác hãng cùng lúc trên Windows

- **Kiến trúc phần mềm**: SYNCBEAT Windows Native Engine mở **hai phiên `WasapiOut` Shared-Mode độc lập** theo đúng `IMMDevice.ID` của từng loa Bluetooth (hoặc 1 Bluetooth + 1 USB/AUX/HDMI). Hai loa nhận bản sao PCM độc lập từ Master Timeline và có bộ trễ + Parametric EQ 24 dải riêng.
- **Điều kiện phần cứng thực tế trên Windows**:
  - Windows + driver Bluetooth adapter (Intel AX200/AX210/AX211, Realtek, USB Bluetooth 5.0–5.3...) phải hỗ trợ giữ **2 kết nối A2DP sink đồng thời**.
  - Một số máy tính có chip Bluetooth cũ chỉ cho phép 1 luồng A2DP active tại một thời điểm (khi mở luồng thứ 2, Windows/driver sẽ tự ngắt hoặc báo lỗi thiết bị bận). Khi đó SYNCBEAT sẽ báo trạng thái `ERROR` hoặc `DISCONNECTED` chính xác cho loa bị từ chối, **không làm sập loa còn lại**.
  - **Giải pháp phần cứng khuyến nghị nếu Bluetooth tích hợp bị giới hạn 1 luồng A2DP**: dùng 1 loa Bluetooth + 1 loa USB/AUX, hoặc gắn thêm 1 USB Bluetooth dongle phụ (nếu hệ thống hỗ trợ) — SYNCBEAT không tự cài driver hay virtual audio cable.

## 3. Không can thiệp hệ thống

- SYNCBEAT **không thay đổi** thiết bị phát mặc định của Windows (`Default Audio Endpoint`).
- SYNCBEAT **không tự cài đặt** VB-Cable, Voicemeeter hay bất kỳ driver ảo nào.
- Mọi lưu trữ EQ per-speaker được gắn theo khóa định danh ổn định (`win:<IMMDeviceID>`, `web:<deviceId>`, `demo:<id>`) để không đụng độ giữa Native và Web Fallback.

## 4. Sự thật về chất lượng âm thanh

- **Không tuyên bố "Bluetooth Lossless" hoặc "Bit-perfect"**: Giao thức Bluetooth A2DP trên Windows luôn nén lại qua codec SBC/AAC/aptX (tùy thiết bị), và WASAPI Shared Mode hòa âm qua Windows Audio Engine ở `MixFormat` (thường 48 kHz / 32-bit float).
- Chất lượng đầu ra thực tế (Sample Rate, kênh, chế độ Native hay Web Fallback) luôn được hiển thị minh bạch trong giao diện và bảng Chẩn đoán.
