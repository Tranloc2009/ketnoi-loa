import { Disc3, FolderPlus, Music, Play, Trash2, Upload, X } from 'lucide-react';
import type { AudioOutputFormatInfo, FlacTrackMetadata } from '../types/syncbeat';
import { formatQualityBadge } from '../audio/flacParser';
import { formatDuration } from '../audio/syncEngine';

interface FlacLibraryDrawerProps {
  open: boolean;
  onClose: () => void;
  tracks: FlacTrackMetadata[];
  currentTrackId: string | null;
  isPlaying: boolean;
  outputFormat: AudioOutputFormatInfo;
  onSelectTrack: (trackId: string) => void;
  onRemoveTrack: (trackId: string) => void;
  onImportFiles: () => void;
  onImportFolder: () => void;
  onLoadReferenceTrack: () => void;
}

export function AlbumArtThumb({
  coverUrl,
  title,
  size = 'md',
}: {
  coverUrl: string | null;
  title: string;
  size?: 'sm' | 'md';
}) {
  const dim = size === 'sm' ? 'w-10 h-10' : 'w-11 h-11';
  if (coverUrl) {
    return (
      <img
        src={coverUrl}
        alt={`Ảnh bìa ${title}`}
        referrerPolicy="no-referrer"
        className={`${dim} rounded-lg object-cover shrink-0 bg-[#1D2129] border border-white/10`}
      />
    );
  }
  return (
    <div
      className={`${dim} rounded-lg shrink-0 bg-gradient-to-br from-[#232833] to-[#13161C] border border-white/10 flex items-center justify-center text-[#E89A3C]`}
      aria-hidden="true"
    >
      <Disc3 className="w-5 h-5 opacity-85" />
    </div>
  );
}

export function FlacLibraryDrawer({
  open,
  onClose,
  tracks,
  currentTrackId,
  isPlaying,
  outputFormat,
  onSelectTrack,
  onRemoveTrack,
  onImportFiles,
  onImportFolder,
  onLoadReferenceTrack,
}: FlacLibraryDrawerProps) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="flac-drawer-title"
    >
      <div className="w-full max-w-2xl rounded-t-2xl sm:rounded-2xl bg-[#13161C] border border-white/10 shadow-2xl overflow-hidden max-h-[82vh] flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/8 shrink-0">
          <div>
            <h2
              id="flac-drawer-title"
              className="text-lg font-semibold text-[#F4F4F6]"
              style={{ fontFamily: 'var(--font-display)' }}
            >
              Thư viện FLAC cục bộ
            </h2>
            <p className="text-xs text-[#A1A6B0] mt-0.5 font-mono tabular-nums">
              {tracks.length} bài · Đầu ra thực tế: {outputFormat.label}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng thư viện FLAC"
            className="w-9 h-9 rounded-lg flex items-center justify-center text-[#A1A6B0] hover:text-white hover:bg-white/8 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 px-6 py-3 border-b border-white/8 bg-[#0E1116] shrink-0">
          <button
            type="button"
            onClick={onImportFiles}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-[#E89A3C] text-[#0B0D10] hover:bg-[#F0A94F] transition-colors whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5" />
            Import FLAC / WAV / MP3
          </button>
          <button
            type="button"
            onClick={onImportFolder}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-white/8 text-[#F4F4F6] hover:bg-white/14 transition-colors whitespace-nowrap"
          >
            <FolderPlus className="w-3.5 h-3.5" />
            Import thư mục
          </button>
          <button
            type="button"
            onClick={onLoadReferenceTrack}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-white/5 text-[#D2D6DC] hover:bg-white/10 transition-colors whitespace-nowrap"
          >
            <Music className="w-3.5 h-3.5" />
            Tạo bản thử PCM
          </button>
        </div>

        <div className="flex-1 overflow-y-auto studio-scroll px-6 py-3">
          {tracks.length === 0 ? (
            <div className="py-12 text-center space-y-2">
              <p className="text-sm font-medium text-[#E4E6EB]">
                Kéo thả file FLAC, WAV hoặc MP3 trực tiếp vào màn hình
              </p>
              <p className="text-xs text-[#8C929E] max-w-md mx-auto leading-relaxed">
                Hệ thống đọc trực tiếp metadata 16-bit / 24-bit (lên đến 192 kHz), ảnh bìa nhúng và giải mã PCM một lần duy nhất rồi phân phối đến mọi loa.
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-white/8">
              {tracks.map((track) => {
                const isActive = track.id === currentTrackId;
                return (
                  <li
                    key={track.id}
                    className={`flex items-center gap-3 py-3 group ${
                      isActive ? 'text-[#E89A3C]' : 'text-[#F4F4F6]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectTrack(track.id)}
                      className="flex items-center gap-3 flex-1 min-w-0 text-left"
                    >
                      <AlbumArtThumb coverUrl={track.coverDataUrl} title={track.title} size="sm" />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium truncate">
                          {track.title}
                        </p>
                        <p className="text-xs text-[#9AA0AC] truncate mt-0.5">
                          {track.artist}
                          {track.album ? ` · ${track.album}` : ''}
                          {' · '}
                          <span className="font-mono tabular-nums">
                            {formatQualityBadge(track.codec, track.bitDepth, track.sampleRateHz)}
                          </span>
                        </p>
                      </div>
                      <span className="font-mono tabular-nums text-xs text-[#8C929E] shrink-0 hidden sm:inline">
                        {formatDuration(track.durationSec)}
                      </span>
                      {isActive && isPlaying ? (
                        <span className="text-xs font-medium text-[#E89A3C] shrink-0">
                          Đang phát
                        </span>
                      ) : (
                        <Play className="w-4 h-4 text-[#6F7682] group-hover:text-white shrink-0" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemoveTrack(track.id)}
                      aria-label={`Xóa bài ${track.title}`}
                      className="w-8 h-8 rounded-lg flex items-center justify-center text-[#6F7682] hover:text-red-400 hover:bg-red-500/10 transition-colors shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="px-6 py-3 border-t border-white/8 bg-[#0E1116] text-[11px] text-[#8C929E] leading-relaxed shrink-0">
          Lưu ý trung thực: Định dạng Bluetooth không truyền Lossless/Bit-perfect gốc trên hầu hết adapter Windows; ứng dụng luôn hiển thị tách biệt chất lượng file nguồn và định dạng đầu ra thực tế của thiết bị.
        </div>
      </div>
    </div>
  );
}
