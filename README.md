# SYNCBEAT 3D v3.0 — Hướng dẫn sử dụng (Windows + iPhone)

Ứng dụng Windows Desktop phát nhạc đồng thời ra nhiều loa Bluetooth khác hãng (ví dụ **Sony SRS-XP500** 48 kHz và **Bose Flex SE SoundLink** 44.1 kHz) qua **WASAPI**, kết hợp cân phòng âm học bằng **iPhone** qua mạng Wi-Fi riêng (không cần cài app iOS, không cần API key, xử lý offline).

## Tính năng chính v3.0
- **Windows Native WASAPI Fan-Out**: một timeline Master 48 kHz chung, mỗi loa có resampler, vòng bù trôi (`BufferClockController`), EQ và bộ đệm độc lập.
- **Cân phòng bằng iPhone (`syncbeat-plan-v3`)**:
  - **Đo nhanh (Tại chỗ ngồi)** hoặc **Cân phòng 3–5 điểm** (giữa, trái, phải 30–50 cm).
  - **Kiểm tra nhanh (Giữ EQ)** khi Bluetooth kết nối lại bị đổi độ trễ.
  - **Nhập bản thu trên PC** khi Wi-Fi khách / client isolation chặn kết nối LAN.
- **4 lớp DSP độc lập có bypass & hoàn tác** (không ghi đè EQ 24-band thủ công của bạn):
  1. **Khớp nhịp**: đo hai chirp 800–3000 Hz, bù loa đến sớm theo đúng `endpointId`.
  2. **Cân âm lượng**: đo A–B–B–A vùng 400–2500 Hz, chỉ giảm loa lớn (tối đa −9 dB), cảnh báo AGC.
  3. **Bass Sony**: mặc định giữ mid/treble hai loa, giảm nhẹ low-shelf trên Bose (`80–160 Hz`), tự trả Bose về toàn dải nếu Sony rớt kết nối.
  4. **Cân phòng**: cắt tối đa 4 đỉnh trầm chung (50–300/500 Hz), không nâng hố sâu.
- **Bảo toàn toàn bộ tính năng v2.3.0**: Cân loa A/B bằng tai, Parametric EQ Pro 24-band, FLAC/WAV/MP3 Library, YouTube Tab Capture, 3D Audio Stage (mô hình thùng đứng Sony & loa ngang Bose), CKEY AI tùy chọn.

## Hướng dẫn nhanh cho Lộc
1. Tải artifact ZIP **`SYNCBEAT-3D-Windows-v3.0.0`** từ GitHub Actions (branch `preview/antigravity-phonesync`).
2. Giải nén **toàn bộ** thư mục, thoát bản SYNCBEAT cũ ở khay hệ thống (nếu có).
3. Nhấp đúp **`SYNCBEAT-3D-Test.exe`** (bản chưa ký số — Windows SmartScreen có thể yêu cầu xác nhận).
4. Bật và kết nối Bluetooth **Sony SRS-XP500** và **Bose Flex SE SoundLink** trong Windows, sau đó thêm cả hai trong SYNCBEAT.
5. Bấm **“Cân phòng bằng iPhone”** (hoặc **“QR cân phòng”** trên cửa sổ nhỏ):
   - Giảm nhỏ âm lượng vật lý trước khi đo.
   - Quét QR bằng Camera iPhone (cùng Wi-Fi riêng).
   - Chọn **Đo nhanh** hoặc **Cân phòng 3 điểm**, bấm **Phát nhịp đo**, thu trọn **20 giây** (hoặc 9 giây với Kiểm tra nhanh).
   - Xem 4 thẻ kết quả & biểu đồ **Đã đo / Dự kiến**, bấm **Nghe A/B** rồi **Giữ cấu hình**.
6. Chọn **YouTube** (bấm *Chia sẻ tab*, tích *Chia sẻ âm thanh thẻ*) hoặc **FLAC Library** (kéo thả file FLAC/WAV/MP3) để nghe nhạc với cấu hình phòng đã lưu.

## Khôi phục về v2.3.0 (Rollback)
- Mốc baseline v2.3.0 đã kiểm tra: commit `97c7a6a5f26cce19d78530c5093630af68909862` trên nhánh `preview/antigravity-phonesync`.
- Khóa lưu trữ cũ `syncbeat:ear:v1:*` luôn được tự động sao lưu sang `syncbeat:ear:v1:backup:*` trước khi migration, không bị xóa.
- Để quay về tạm thời: `git checkout 97c7a6a5f26cce19d78530c5093630af68909862` (tạo nhánh riêng, không force-push `main`).

## Tài liệu kỹ thuật
- [docs/V3-AUDIT.md](docs/V3-AUDIT.md) — audit baseline v2.3.0 và các lỗi thực tế đã sửa.
- [docs/V3-DSP.md](docs/V3-DSP.md) — kiến trúc chuỗi DSP, công thức và giới hạn an toàn.
- [docs/V3-QA.md](docs/V3-QA.md) — ma trận kiểm thử trung thực (mô phỏng vs phần cứng thật).
