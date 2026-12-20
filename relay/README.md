# SYNCBEAT 3D v3.1 — HTTPS / WSS Phone Relay

Dịch vụ ghép phiên siêu nhẹ giúp **iPhone Safari** mở microphone trực tiếp qua `https://` (`isSecureContext === true`) và trao đổi tín hiệu điều phối + đặc trưng âm học (`<= 6 KB`) qua `wss://`, trong khi PC Windows giữ toàn bộ điều khiển WASAPI tại `127.0.0.1:48731`.

## Bảo mật
- **Không truyền audio PCM, video, giọng nói hay API key CKEY** — mọi khung WebSocket nhị phân (`opcode 0x2`) bị ngắt ngay lập tức (`1003`).
- Bí mật điện thoại nằm trong URL fragment (`#s=<hex>`) nên không bao giờ lọt vào log HTTP hay header `Referer`.
- Mỗi phiên chỉ chấp nhận **1 PC + 1 iPhone**, hết hạn tự động (10 phút, tối đa 20 phút), chống replay theo `sequence` đơn điệu và `roundId`.

## Chạy cục bộ & kiểm thử
```powershell
cd relay
npm test        # Chạy test đơn vị + bảo mật + nối lại phiên
npm run dev     # Chạy relay tại http://127.0.0.1:8787 (hoặc đặt TLS_CERT/TLS_KEY cho HTTPS)
```

## Triển khai HTTPS thực cho iPhone Safari (Cloudflare Workers — miễn phí / chi phí rất thấp)
```powershell
cd relay
npx wrangler login
npm run deploy
```
Sau khi triển khai, sao chép URL `https://syncbeat-relay.<account>.workers.dev` vào **Cài đặt → Kết nối iPhone (HTTPS Relay)** trong SYNCBEAT 3.1 (hoặc biến môi trường `SYNCBEAT_RELAY_URL`).

> Nếu chưa triển khai HTTPS host công khai, SYNCBEAT 3.1 vẫn hoạt động đầy đủ qua **Chế độ nhập bản thu** (QR LAN HTTP M4A/WAV), **Nhập bản thu trên PC** và **Cân loa A/B**.
