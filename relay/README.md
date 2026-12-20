# SYNCBEAT 3D v3.1.1 — HTTPS / WSS Phone Relay

Dịch vụ ghép phiên siêu nhẹ chạy trên **Cloudflare Workers + SQLite Durable Objects** giúp **iPhone Safari** mở microphone trực tiếp qua `https://` (`isSecureContext === true`) và trao đổi tín hiệu điều phối + đặc trưng âm học (`<= 6 KB`) qua `wss://`, trong khi PC Windows giữ toàn bộ điều khiển WASAPI tại `127.0.0.1:48731`.

## Địa chỉ triển khai chính thức (Cloudflare Workers — Free Tier)
- `https://syncbeat-relay.tranhuuloc9a42009.workers.dev`
- Worker name: `syncbeat-relay`
- Durable Object: `CalibrationSessionDO` (binding `SESSIONS`, SQLite-backed migration `v1`)
- Static assets: `relay/public-phone/` (chỉ đóng gói đúng 8 tệp phục vụ trang iPhone — không đưa model 3D `.glb`, tài liệu nội bộ hay secret lên Cloudflare)

## Bảo mật
- **Không truyền audio PCM, video, giọng nói hay API key CKEY** — mọi khung WebSocket nhị phân (`opcode 0x2`) bị ngắt ngay lập tức (`1003`).
- Bí mật điện thoại nằm trong URL fragment (`#s=<hex>`) và được xóa khỏi thanh địa chỉ ngay khi mở trang, không lọt vào log HTTP hay header `Referer`.
- Mỗi phiên chỉ chấp nhận **1 PC + 1 iPhone**, hết hạn tự động (10 phút, tối đa 20 phút), chống replay theo `sequence` đơn điệu và `roundId`, giới hạn tốc độ gửi và tự dọn Durable Object bằng alarm/close.
- Chỉ cấp quyền `Permissions-Policy: microphone=(self), camera=()` và CSP chặt trên `/p/<sessionId>/`.

## Chạy cục bộ & kiểm thử
```powershell
cd relay
npm test              # Chạy test đơn vị + bảo mật + nối lại phiên
npm run prepare-assets # Chuẩn bị 8 tệp tối thiểu trong relay/public-phone
npm run dev           # Chạy relay cục bộ tại http://127.0.0.1:8787
```

## Triển khai lại lên Cloudflare Workers
```powershell
cd relay
npx wrangler login
npm run deploy        # Tự chạy predeploy (prepare-assets) rồi wrangler deploy
```

Thứ tự ưu tiên trong SYNCBEAT 3D v3.1.1:
1. URL Relay tùy chỉnh hợp lệ của người dùng (trong **Cài đặt → AI & Kết nối**).
2. Biến môi trường `SYNCBEAT_RELAY_URL`.
3. URL Cloudflare chính thức mặc định (`https://syncbeat-relay.tranhuuloc9a42009.workers.dev`).
4. Tự dự phòng sang **Chế độ nhập bản thu** (LAN HTTP) khi không có Internet.
