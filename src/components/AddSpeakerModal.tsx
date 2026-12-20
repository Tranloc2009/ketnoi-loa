import { useEffect, useState } from 'react';
import { Bluetooth, Headphones, Monitor, Plus, RefreshCw, Speaker, Usb, X } from 'lucide-react';
import type { DiscoveredEndpoint } from '../types/syncbeat';
import { DEMO_SPEAKER_SEEDS } from '../audio/speakerRegistry';

interface AddSpeakerModalProps {
  open: boolean;
  onClose: () => void;
  existingEndpointIds: Set<string>;
  onDiscover: () => Promise<{ devices: DiscoveredEndpoint[]; permissionNote: string | null }>;
  onAddEndpoint: (endpoint: DiscoveredEndpoint) => void;
  onAddDemoSet: () => void;
}

function getEndpointIcon(type: DiscoveredEndpoint['connectionType']) {
  switch (type) {
    case 'bluetooth':
      return <Bluetooth className="w-4 h-4 text-[#E89A3C]" />;
    case 'usb':
      return <Usb className="w-4 h-4 text-[#E89A3C]" />;
    case 'hdmi':
      return <Monitor className="w-4 h-4 text-[#E89A3C]" />;
    case 'aux':
      return <Headphones className="w-4 h-4 text-[#E89A3C]" />;
    default:
      return <Speaker className="w-4 h-4 text-[#A1A6B0]" />;
  }
}

export function AddSpeakerModal({
  open,
  onClose,
  existingEndpointIds,
  onDiscover,
  onAddEndpoint,
  onAddDemoSet,
}: AddSpeakerModalProps) {
  const [loading, setLoading] = useState(false);
  const [devices, setDevices] = useState<DiscoveredEndpoint[]>([]);
  const [note, setNote] = useState<string | null>(null);

  const runScan = async () => {
    setLoading(true);
    const res = await onDiscover();
    setDevices(res.devices);
    setNote(res.permissionNote);
    setLoading(false);
  };

  useEffect(() => {
    if (open) {
      void runScan();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-speaker-title"
    >
      <div className="w-full max-w-lg rounded-2xl bg-[#13161C] border border-white/10 shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/8">
          <div>
            <h2
              id="add-speaker-title"
              className="text-lg font-semibold text-[#F4F4F6]"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              Thêm loa vào sân khấu
            </h2>
            <p className="text-xs text-[#A1A6B0] mt-0.5">
              Chỉ hiển thị thiết bị đầu ra thực tế từ hệ thống hoặc trình duyệt.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng hộp thoại thêm loa"
            className="w-9 h-9 rounded-lg flex items-center justify-center text-[#A1A6B0] hover:text-white hover:bg-white/8 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-6 py-5 space-y-5 max-h-[68vh] overflow-y-auto studio-scroll">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[#D2D6DC]">
              Thiết bị đầu ra phát hiện được ({devices.length})
            </span>
            <button
              type="button"
              onClick={runScan}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-[#D2D6DC] hover:text-white bg-white/6 hover:bg-white/10 transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Quét lại
            </button>
          </div>

          {note && (
            <p className="text-xs leading-relaxed text-[#D8B480] border border-[#E89A3C]/25 bg-[#E89A3C]/8 rounded-xl px-4 py-3">
              {note}
            </p>
          )}

          {loading ? (
            <div className="py-8 text-center text-sm text-[#A1A6B0]">
              Đang kiểm tra các đầu ra âm thanh...
            </div>
          ) : devices.length === 0 ? (
            <div className="py-6 text-center space-y-1">
              <p className="text-sm text-[#D2D6DC]">Chưa tìm thấy thiết bị đầu ra khả dụng.</p>
              <p className="text-xs text-[#8C929E]">
                Hãy ghép đôi loa Bluetooth trong Windows Settings hoặc khởi chạy Windows Native Engine.
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-white/8 border-t border-b border-white/8">
              {devices.map((ep) => {
                const alreadyAdded = existingEndpointIds.has(ep.endpointId);
                return (
                  <li
                    key={ep.endpointId}
                    className="flex items-center justify-between gap-4 py-3"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-9 h-9 rounded-lg bg-white/5 flex items-center justify-center shrink-0">
                        {getEndpointIcon(ep.connectionType)}
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-[#F4F4F6] truncate">
                          {ep.label}
                        </p>
                        <p className="text-xs text-[#8C929E]">
                          {ep.connectionType.toUpperCase()}
                          {ep.isDefault ? ' · Mặc định' : ''}
                          {ep.supportsSinkRouting ? ' · Định tuyến riêng' : ' · Đầu ra chung'}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={alreadyAdded}
                      onClick={() => onAddEndpoint(ep)}
                      className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                        alreadyAdded
                          ? 'bg-white/5 text-[#6F7682] cursor-default'
                          : 'bg-[#E89A3C] text-[#0B0D10] hover:bg-[#F0A94F]'
                      }`}
                    >
                      <Plus className="w-3.5 h-3.5" />
                      {alreadyAdded ? 'Đã thêm' : 'Thêm'}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          {/* Explicit, clearly labeled Preview 3D option — never fakes real connection or calibration */}
          <div className="pt-2 border-t border-white/8 space-y-3">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-sm font-medium text-[#F5F2EB]">
                  Chế độ xem trước 3D (Sony &amp; Bose)
                </p>
                <p className="text-xs text-[#A1A6B0] mt-0.5 leading-relaxed">
                  Hiển thị mô hình 3D {DEMO_SPEAKER_SEEDS.map((d) => `${d.brand} ${d.model}`).join(' & ')} khi chưa kết nối loa thật. Được đánh dấu rõ là Xem trước 3D, không giả mạo kết nối hay số đo âm thanh.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  onAddDemoSet();
                  onClose();
                }}
                className="px-3.5 py-2 rounded-lg text-xs font-medium bg-white/8 text-[#F5F2EB] hover:bg-white/14 transition-colors whitespace-nowrap shrink-0"
              >
                Bật Xem trước 3D
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
