interface RoomResponseChartProps {
  bandsHz: number[];
  measuredA: number[];
  measuredB: number[];
  measuredSum: number[];
  predictedSum: number[];
  remeasuredSum?: number[] | null;
  nameA: string;
  nameB: string;
}

const CHART_W = 640;
const CHART_H = 220;
const PAD_L = 40;
const PAD_R = 14;
const PAD_T = 16;
const PAD_B = 28;
const PLOT_W = CHART_W - PAD_L - PAD_R;
const PLOT_H = CHART_H - PAD_T - PAD_B;
const LOG_MIN = Math.log10(40);
const LOG_MAX = Math.log10(16000);
const GRID_FREQS = [50, 100, 200, 500, 1000, 2000, 5000, 10000];
const GRID_DBS = [-12, -6, 0, 6, 12];

function xOf(freq: number): number {
  const t = (Math.log10(Math.max(40, Math.min(16000, freq))) - LOG_MIN) / (LOG_MAX - LOG_MIN);
  return PAD_L + t * PLOT_W;
}

function yOf(relDb: number): number {
  const clamped = Math.max(-15, Math.min(15, relDb));
  return PAD_T + (0.5 - clamped / 30) * PLOT_H;
}

function anchorMid(vals: number[], freqs: number[]): number {
  const mid = vals.filter((_, i) => freqs[i] >= 400 && freqs[i] <= 2500 && vals[i] > -85);
  if (!mid.length) return -20;
  const s = [...mid].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function buildPath(freqs: number[], vals: number[], anchor: number): string {
  if (freqs.length === 0 || vals.length === 0) return '';
  return freqs
    .map((f, i) => `${i === 0 ? 'M' : 'L'}${xOf(f).toFixed(1)} ${yOf((vals[i] ?? anchor) - anchor).toFixed(1)}`)
    .join(' ');
}

export function RoomResponseChart({
  bandsHz,
  measuredA,
  measuredB,
  measuredSum,
  predictedSum,
  remeasuredSum,
  nameA,
  nameB,
}: RoomResponseChartProps) {
  const anchorA = anchorMid(measuredA, bandsHz);
  const anchorB = anchorMid(measuredB, bandsHz);
  const anchorSum = anchorMid(measuredSum, bandsHz);

  const pathA = buildPath(bandsHz, measuredA, anchorA);
  const pathB = buildPath(bandsHz, measuredB, anchorB);
  const pathSum = buildPath(bandsHz, measuredSum, anchorSum);
  const pathPred = buildPath(bandsHz, predictedSum, anchorSum);
  const pathVer = remeasuredSum ? buildPath(bandsHz, remeasuredSum, anchorMid(remeasuredSum, bandsHz)) : '';

  return (
    <div className="rounded-xl bg-[#0B0E12] border border-white/10 p-3 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#AEB6C2]">
        <span className="font-semibold text-[#F4F4F6]">Đáp tuyến tương đối (dB theo Hz log)</span>
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1"><i className="w-2.5 h-0.5 bg-[#5CC8E0] inline-block" />{nameA} (Đã đo)</span>
          <span className="inline-flex items-center gap-1"><i className="w-2.5 h-0.5 bg-[#A1A6B0] inline-block" />{nameB} (Đã đo)</span>
          <span className="inline-flex items-center gap-1"><i className="w-2.5 h-0.5 bg-[#E89A3C] inline-block" />Tổng (Đã đo)</span>
          <span className="inline-flex items-center gap-1"><i className="w-2.5 border-t-2 border-dashed border-[#FFD08D] inline-block" />Dự kiến</span>
          {remeasuredSum && (
            <span className="inline-flex items-center gap-1"><i className="w-2.5 h-0.5 bg-[#34D399] inline-block" />Đo lại</span>
          )}
        </div>
      </div>

      <svg
        viewBox={`0 0 ${CHART_W} ${CHART_H}`}
        className="w-full h-[180px] sm:h-[210px] block"
        role="img"
        aria-label="Biểu đồ đáp tuyến tần số logarit từ 50 Hz đến 12.5 kHz"
      >
        {GRID_DBS.map((db) => (
          <g key={db}>
            <line
              x1={PAD_L}
              y1={yOf(db)}
              x2={CHART_W - PAD_R}
              y2={yOf(db)}
              stroke={db === 0 ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.08)'}
              strokeDasharray={db === 0 ? undefined : '3 4'}
            />
            <text
              x={PAD_L - 6}
              y={yOf(db) + 3.5}
              textAnchor="end"
              fill="#7E8796"
              fontSize="10"
              fontFamily="monospace"
            >
              {db > 0 ? `+${db}` : db}
            </text>
          </g>
        ))}

        {GRID_FREQS.map((f) => (
          <g key={f}>
            <line
              x1={xOf(f)}
              y1={PAD_T}
              x2={xOf(f)}
              y2={CHART_H - PAD_B}
              stroke="rgba(255,255,255,0.07)"
            />
            <text
              x={xOf(f)}
              y={CHART_H - 9}
              textAnchor="middle"
              fill="#7E8796"
              fontSize="10"
              fontFamily="monospace"
            >
              {f >= 1000 ? `${f / 1000}k` : f}
            </text>
          </g>
        ))}

        <path d={pathA} fill="none" stroke="#5CC8E0" strokeWidth="1.6" strokeOpacity="0.72" />
        <path d={pathB} fill="none" stroke="#AEB6C2" strokeWidth="1.6" strokeOpacity="0.68" />
        <path d={pathSum} fill="none" stroke="#E89A3C" strokeWidth="2.1" />
        <path d={pathPred} fill="none" stroke="#FFD08D" strokeWidth="1.8" strokeDasharray="5 4" />
        {pathVer && <path d={pathVer} fill="none" stroke="#34D399" strokeWidth="2.2" />}
      </svg>

      <p className="text-[11px] text-[#8D96A5]">
        Hiển thị theo dB tương đối (căn tại dải trung 400–2500 Hz), không phải dB SPL tuyệt đối. Đường nét đứt là dự kiến tính toán; chỉ hiển thị “Đo lại” sau khi bạn thực sự thu kiểm chứng.
      </p>
    </div>
  );
}
