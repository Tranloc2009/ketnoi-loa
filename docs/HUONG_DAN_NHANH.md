# Hướng Dẫn Nhanh — SYNCBEAT 3D (Windows)

## 1. Chuẩn bị 1 lần duy nhất trên máy Windows
- Cài **Node.js LTS** (phiên bản 20 hoặc 22): https://nodejs.org/
- Cài **.NET 8 SDK** (để chạy Windows Native Audio Engine phát nhiều loa WASAPI thật): https://dotnet.microsoft.com/download/dotnet/8.0
- Kết nối sẵn các loa Bluetooth / USB / AUX của bạn vào Windows như bình thường.

## 2. Mở ứng dụng bằng 1 cú nhấp đúp
1. Nhấp đúp vào file **`START_SYNCBEAT.bat`** ở thư mục gốc dự án.
2. Trình khởi chạy sẽ tự kiểm tra môi trường, bật **Windows Native Audio Engine (`127.0.0.1:48731`)**, bật giao diện **`http://127.0.0.1:3000/?native=1`** và tự mở trình duyệt.
3. Nhìn thanh trạng thái phía trên giữa màn hình:
   - Thấy **`WINDOWS NATIVE`**: đã sẵn sàng phát nhiều loa WASAPI độc lập.
   - Thấy **`WEB FALLBACK`**: chưa bật được Native Engine (xem cửa sổ dòng lệnh để biết thiếu `.NET 8 SDK` hay lỗi build).

## 3. Nghe YouTube qua 2 loa khác hãng & chỉnh Delay + EQ riêng
1. Bấm **Thêm loa** → chọn 2 loa thật của bạn (ví dụ: JBL + Marshall hoặc Bluetooth + USB/AUX).
2. Chọn nguồn **YouTube** trên thanh điều khiển phía dưới.
3. Mở **YouTube** bằng Chrome hoặc Edge và phát bài nhạc bất kỳ.
4. Quay lại SYNCBEAT bấm **Thu âm trình duyệt** (trên Win 11 / Win 10 Build 20348+ sẽ dùng Windows Process Loopback; nếu hiện cảnh báo vang kép, hãy không gắn loa mặc định Windows hoặc tắt tiếng tab YouTube gốc).
5. Bấm **Đồng bộ** (hoặc click trực tiếp từng chiếc loa trên sân khấu 3D) để kéo thanh độ trễ `0–1000 ms` cho hai loa khớp nhịp hoàn toàn.
6. Bấm **EQ Pro** → chọn từng loa ở thanh mục tiêu phía trên để tinh chỉnh Parametric EQ 24 dải độc lập (nhấp đúp tạo điểm, kéo di chuyển, cuộn chuột chỉnh Q, chuột phải đổi loại bộ lọc, `Ctrl+Z` hoàn tác).

## 4. Nghe nhạc FLAC từ máy tính
1. Chuyển sang nguồn **FLAC Library**.
2. Bấm **Import** hoặc kéo thả trực tiếp file `.flac` / `.wav` / `.mp3` vào sân khấu 3D.
3. Bấm **Phát** — âm thanh được phân phối đồng bộ đến toàn bộ loa đã chọn.

## 5. Dừng ứng dụng
- Đóng hai cửa sổ dòng lệnh **`SYNCBEAT Native Engine`** và **`SYNCBEAT 3D Frontend`** để tắt hoàn toàn tiến trình chạy nền.
