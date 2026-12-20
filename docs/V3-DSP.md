# SYNCBEAT 3D v3.0 — Kiến trúc DSP & Chuỗi Đo Âm Học

## 1. Thứ tự chuỗi DSP thực tế (C# Native Engine)

```
Nguồn duy nhất (Browser PCM / FLAC / Process Loopback / Test Probe)
  └─> Resample về Master 48 kHz stereo (nếu khác 48 kHz)
  └─> [Bỏ qua khi phát probe đo] Master Manual EQ (24-band) -> Master Room Correction (≤ 4 band, 48 kHz)
  └─> Master Volume (smooth)
  └─> SpscRingBuffer (2.0 s @ 48 kHz) riêng cho từng nhánh loa
        └─> BufferClockController (PI, mục tiêu 4800 frames = 100 ms, ±500 ppm, slew 150 ppm/s)
        └─> Resampler phân số -> MixFormat.SampleRate thực tế của từng loa (Sony 48 kHz / Bose 44.1 kHz)
        └─> Channel Role (Left / Stereo / Right) + Mono Bass Fold tùy chọn (an toàn 0.5x khi tách L/R)
        └─> Per-Speaker Manual EQ (24-band, tại sample rate nhánh)
        └─> Per-Speaker v3 Layers (BranchV3DspProcessor):
              1) Trim tương đối (-12..0 dB, làm mượt, độc lập với thanh âm lượng)
              2) Bass Allocation Shelf/HPF (bypass tự động nếu loa giữ bass mất kết nối!)
              3) Auto EQ (≤ 6 band, Q 0.5–3.0, tại sample rate nhánh)
        └─> SmoothDelayLine (0–1000 ms, slew ≤ 0.08 sample/sample chống click/pop)
        └─> User Volume / Mute (smooth)
        └─> Soft Limiter (-0.5 dBFS ceiling, knee 0.86, đếm `LimiterHitCount`, đo sample peak dBFS)
        └─> WasapiSpeakerSink (Shared, Event-driven, latency 40 ms)
```

## 2. Giao thức tín hiệu `syncbeat-plan-v3` (48 kHz)

- **0.0 – 1.2 s**: Nền yên tĩnh (đo `noiseFloorDbfs` và phổ nhiễu nền theo 25 dải 1/3 octave).
- **1.2 – 1.6 s**: Start Marker (`1000→3800 Hz`, 120 ms, phát chỉ trên Loa A).
- **1.6 – 7.6 s**: 5 cặp chirp trễ (`800→3000 Hz` Loa A, `3000→800 Hz` Loa B sau 600 ms, chu kỳ 1200 ms).
- **7.6 – 10.8 s**: 4 xung chuẩn mức **A–B–B–A** (multi-sine 440–2400 Hz, năng lượng bằng nhau, kiểm tra `|A1−A2| ≤ 2 dB` và `|B1−B2| ≤ 2 dB` để phát hiện AGC).
- **10.8 – 13.0 s**: Log sweep Loa A (`45 Hz → 12 kHz`, 1.8 s + 0.4 s tail).
- **13.0 – 15.2 s**: Log sweep Loa B (`45 Hz → 12 kHz`, 1.8 s + 0.4 s tail).
- **15.2 – 17.4 s**: Log sweep tổng A+B (mỗi loa giảm `−3 dB` để giữ headroom).
- **17.4 – 17.8 s**: End Marker (đúng `+16.200 s` sau Start Marker → đo `clockDriftPpm` của thiết bị thu và phát hiện mất đuôi).
- **Tổng thời lượng phát**: `17.8 s` (khuyến nghị thu `20 s`).

## 3. Giới hạn an toàn & tính trung thực
- Mức `samplePeakDbfs` là sample peak, **không** gọi là true peak khi chưa có bộ lọc oversampling.
- Đường **Dự kiến** (`computed`) là dự đoán tính toán từ đáp tuyến biquad lý thuyết; chỉ khi người dùng thu lại mới gắn nhãn **Đã đo lại** (`verified`).
- Không nâng hố sâu (`< −8 dB`), không tự boost `Auto EQ` mặc định, không boost trên `8 kHz` khi micro chưa hiệu chuẩn.
- Không lấy `BufferFillMs` làm độ trễ Bluetooth âm học (chỉ là độ đầy hàng đợi render).
- Mọi bước DSP chạy offline cục bộ; Safari iPhone chỉ xử lý phân tích bằng Web Worker và gửi payload JSON tối đa `< 1.4 KB` (giới hạn Kestrel `4096 byte` cho `report-v3`, `2048 byte` cho `report` cũ).
