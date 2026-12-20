# SYNCBEAT 3D v3.1.1 — Unified One Scan · Tự cân loa, AI hướng dẫn đặt loa

Ứng dụng Windows Desktop phát nhạc đồng thời ra nhiều loa Bluetooth khác hãng (**Sony SRS-XP500** 48 kHz và **Bose SoundLink Flex SE** 44.1 kHz) qua **WASAPI**, kết hợp **Quét QR một lần mở micro trực tiếp trên iPhone (HTTPS + WSS)**, tự cân loa & tự đo kiểm chứng, **AI CKEY (Windows DPAPI)** tư vấn vị trí đặt loa trong **Phòng 3D cắt lớp tương tác**, và sân khấu 3D PBR dựng trực tiếp từ **Blender 5.3**.

## Tính năng chính trong v3.1.1 (Unified One Scan)
- **Quét một lần · Không bấm tiếp (`OneScanCalibrationModal`)**:
  - Bấm một nút duy nhất **“Cân loa bằng iPhone”** → quét QR một lần → chạm **“Bắt đầu cân loa”** trên iPhone (cấp quyền micro) → đặt điện thoại xuống.
  - Ứng dụng tự đếm ngược 3 giây → **Lượt 1 đo gốc (`filterMode: baseline`, bypass các lớp tự động v3)** → tự tính delay, cân mức, Sony giữ bass, Auto EQ & Room Correction → áp tạm cấu hình → **Lượt 2 đo kiểm chứng (`filterMode: verify`, đi qua toàn bộ lớp DSP mới)** trên chính phiên micro đang mở → tự so sánh & chọn cấu hình tốt nhất (hoặc tự hoàn tác nếu clipping/kém đi) → tự tắt mọi `MediaStreamTrack` micro → lưu kèm snapshot hoàn tác 1 chạm → trở về màn hình nhạc (giữ vị trí FLAC hoặc hiện nút **“Chia sẻ lại tab”** cho YouTube).
- **Relay HTTPS + WSS Cloudflare tích hợp mặc định (`relay/`)**:
  - Đã triển khai sẵn trên Cloudflare Workers + SQLite Durable Objects tại `https://syncbeat-relay.tranhuuloc9a42009.workers.dev` (không cần nhập URL thủ công), cung cấp origin HTTPS hợp lệ để Safari iPhone mở `getUserMedia` + `AudioWorklet` trực tiếp, trong khi WASAPI vẫn khóa chặt tại loopback Windows `127.0.0.1:48731`.
  - Chỉ truyền trạng thái và đặc trưng đo gọn (`<= 6 KB`); chặn tuyệt đối khung nhị phân PCM, video, giọng nói hay khóa API.
  - Khi không có Internet hoặc người dùng chuyển thủ công, hỗ trợ **“Chế độ dự phòng nhập bản thu (LAN HTTP)”** (đã đồng bộ lệnh `POST /phone/arm`, đọc `reportV3`, đếm ngược 7 giây và kiểm thử hồi quy từ `round = 0`) cùng nút thử kết nối lại HTTPS Relay.
- **CKEY AI tích hợp sẵn · Thiết lập một lần (Windows DPAPI)**:
  - Endpoint cố định `https://api.xah.io/v1` (chặn redirect mang credential), khóa API mã hóa cục bộ bằng **Windows DPAPI (`CurrentUser`)** tại `%LOCALAPPDATA%\SYNCBEAT3D\ckey.dpapi` (hoặc đọc biến môi trường `SYNCBEAT_CKEY_API_KEY`). Không bao giờ lưu khóa trong trình duyệt, `localStorage`, bundle, log, EXE hay gửi lên iPhone.
  - Gợi ý bố trí loa theo schema JSON nghiêm ngặt (`keep` / `try_move` / `try_rotate` / `ask_layout` / `remeasure`) + tư vấn cục bộ offline khi AI không khả dụng + tùy chọn gửi ảnh phòng đã xóa EXIF nếu model được xác nhận hỗ trợ vision.
- **Đồ họa 3D Studio & Phòng 3D tương tác (Blender 5.3 + Three.js)**:
  - Mô hình PBR dựng đúng kích thước thực bằng **Blender 5.3** (`scripts/build_speaker_glbs.py`): **Sony SRS-XP500** (`275 × 572 × 295 mm`, tay xách khoét rỗng thật, đèn hốc vàng ấm, lưới dập lỗ normal/roughness map) và **Bose SoundLink Flex SE** (`201,4 × 90,4 × 52,3 mm`, viền silicone bo cong, lưới thép mịn, quai vải 3D).
  - Sân khấu tối giản `#101216` / `#1A1E24` / `#F5F2EB` / `#FFB55C`, ống kính 30° ít méo, lam gỗ óc chó hai bên, bệ đen viền đồng, sóng âm hổ phách thực trên tường sau, nhãn chiếu 3D kèm leader line chỉnh âm lượng trực tiếp từng loa.
  - **Phòng 3D cắt lớp (`Bố trí 3D`)**: kéo thả Sony, Bose, ghế nghe trong cả **Góc nhìn 3D** và **Mặt bằng**, dùng chung vector dịch chuyển & mũi tên vị trí thử (chỉ vẽ khi có kích thước phòng; ghi rõ *“Phòng minh họa”* khi chưa nhập kích thước).
  - Chế độ **“Xem trước 3D (Sony & Bose)”** tách bạch rõ ràng khi chưa kết nối loa vật lý.
- **Bảo toàn 100% tính năng v2.3 & v3.0**: Windows WASAPI Fan-Out đa sample rate (48 kHz + 44.1 kHz), Continuous Drift Correction, YouTube Tab Capture, FLAC/WAV/MP3 Library, Parametric EQ Pro 24-band, Cân loa A/B bằng tai, chuyển nhanh 3 chất âm (**Tự nhiên / Bass sâu / Rõ lời**).

## Hướng dẫn nhanh
1. Giải nén **toàn bộ** gói **`SYNCBEAT-3D-Windows-3.1.1-Unified.zip`** ra một thư mục bình thường (thoát bản SYNCBEAT cũ ở khay hệ thống nếu có).
2. Nhấp đúp **`SYNCBEAT-3D-Test.exe`** (bản build chưa ký số — SmartScreen có thể hỏi xác nhận).
3. Kết nối Bluetooth **Sony SRS-XP500** và **Bose SoundLink Flex SE** trên Windows, rồi thêm cả hai trong SYNCBEAT.
4. *(Tùy chọn một lần)* Vào **Cài đặt → AI & Kết nối**:
   - **CKEY AI**: nhập API key một lần → **Kiểm tra & Lưu** (mã hóa bằng Windows DPAPI), chọn model và tùy chọn tự tư vấn.
   - **iPhone HTTPS Relay**: đã kết nối mặc định tới `https://syncbeat-relay.tranhuuloc9a42009.workers.dev` (hiển thị trạng thái máy chủ, độ trễ đo được, nút **Kiểm tra lại** và **Khôi phục URL mặc định**). Có thể ghi đè bằng URL tùy chỉnh hoặc biến môi trường `SYNCBEAT_RELAY_URL`.
5. Bấm **“Cân loa bằng iPhone”**, quét QR một lần, chạm **“Bắt đầu cân loa”** và đặt máy xuống.
6. Xem kết quả **“Đã cân tại chỗ ngồi”**, gợi ý trong **Phòng 3D**, chọn nhanh **Tự nhiên / Bass sâu / Rõ lời** rồi bấm **“Xong — Về nghe nhạc”**.

## Khôi phục phiên bản trước (Rollback)
- Khôi phục cấu hình âm thanh 1 chạm ngay trong ứng dụng: nút **Hoàn tác** trên màn hình kết quả hoặc thanh trạng thái (tự giữ bản trước ngay cả sau khi khởi động lại).
- Quay về mốc v3.0.0 ổn định: commit `4766123fa153ed7ccae07cba2241f49e3fb6b8ca` trên `preview/antigravity-phonesync`.
- Quay về mốc v2.3.0 baseline: commit `97c7a6a5f26cce19d78530c5093630af68909862` (khóa `syncbeat:ear:v1:*` luôn được sao lưu sang `syncbeat:ear:v1:backup:*`).

## Tài liệu kỹ thuật
- [docs/V3.1-AUDIT.md](docs/V3.1-AUDIT.md) — audit kiến trúc v3.0 → v3.1.
- [docs/V3.1-QA.md](docs/V3.1-QA.md) — ma trận nghiệm thu trung thực, ảnh đối chiếu và checklist vật lý 5 phút.
- [relay/README.md](relay/README.md) — hướng dẫn chạy local, kiểm thử và deploy HTTPS/WSS Relay.
