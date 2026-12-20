using System.Diagnostics;
using System.Runtime.InteropServices;
using NAudio.CoreAudioApi;
using NAudio.CoreAudioApi.Interfaces;
using NAudio.Wave;

namespace SyncBeat.Native;

public enum NativeSourceState
{
    NOT_SELECTED,
    CAPTURE_INITIALIZING,
    CAPTURING_WITH_SIGNAL,
    CAPTURING_SILENCE,
    CAPTURE_STOPPED,
    CAPTURE_ERROR,
    UNSUPPORTED_OS,
    FILE_PLAYING,
    FILE_PAUSED,
    FILE_STOPPED
}

public sealed record AudioSessionInfoDto(
    uint ProcessId,
    string ProcessName,
    string DisplayName,
    bool IsBrowser,
    string SessionState,
    float PeakLevel
);

public sealed record SourceStatusDto(
    string Kind,
    string State,
    string? Label,
    uint? TargetProcessId,
    int? SourceSampleRateHz,
    int? SourceBitDepth,
    int? SourceChannels,
    double PositionSec,
    double DurationSec,
    bool HasSignal,
    bool EchoWarning,
    string? EchoWarningDetail,
    string? LastError
);

/// <summary>
/// Inspects real Windows Audio Sessions on the default multimedia render endpoint
/// so SYNCBEAT can accurately discover Chrome/Edge/Firefox audio processes and PIDs.
/// </summary>
public static class BrowserSessionDetector
{
    private static readonly HashSet<string> BrowserProcessNames = new(StringComparer.OrdinalIgnoreCase)
    {
        "chrome", "msedge", "firefox", "brave", "opera", "vivaldi", "arc"
    };

    public static AudioSessionInfoDto[] EnumerateActiveSessions()
    {
        var sessions = new List<AudioSessionInfoDto>();
        try
        {
            using var enumerator = new MMDeviceEnumerator();
            using var def = enumerator.GetDefaultAudioEndpoint(DataFlow.Render, Role.Multimedia);
            var manager = def.AudioSessionManager;
            var list = manager.Sessions;

            for (int i = 0; i < list.Count; i++)
            {
                var s = list[i];
                uint pid = s.GetProcessID;
                if (pid == 0 || pid == (uint)Environment.ProcessId) continue;

                string procName = $"PID {pid}";
                try
                {
                    using var proc = Process.GetProcessById((int)pid);
                    procName = proc.ProcessName;
                }
                catch
                {
                    // Process may have exited or require elevation
                }

                float peak = 0f;
                try { peak = s.AudioMeterInformation.MasterPeakValue; } catch { /* ignore */ }

                sessions.Add(new AudioSessionInfoDto(
                    ProcessId: pid,
                    ProcessName: procName,
                    DisplayName: string.IsNullOrWhiteSpace(s.DisplayName) ? procName : s.DisplayName,
                    IsBrowser: BrowserProcessNames.Contains(procName),
                    SessionState: s.State.ToString(),
                    PeakLevel: MathF.Round(peak, 4)
                ));
            }
        }
        catch
        {
            // No default endpoint or session manager unavailable
        }

        // Prioritize active browser sessions with real audio activity
        return sessions
            .OrderByDescending(s => s.IsBrowser)
            .ThenByDescending(s => s.PeakLevel)
            .ThenBy(s => s.ProcessName)
            .ToArray();
    }

    public static AudioSessionInfoDto? FindBestBrowserSession(uint? preferredPid = null)
    {
        var all = EnumerateActiveSessions();
        if (preferredPid.HasValue)
        {
            var exact = all.FirstOrDefault(s => s.ProcessId == preferredPid.Value);
            if (exact != null) return exact;
        }
        return all.FirstOrDefault(s => s.IsBrowser && s.PeakLevel > 0.001f)
            ?? all.FirstOrDefault(s => s.IsBrowser && s.SessionState == nameof(AudioSessionState.AudioSessionStateActive))
            ?? all.FirstOrDefault(s => s.IsBrowser);
    }
}

/// <summary>
/// Real Windows 10 Build 20348+ / Windows 11 Process Loopback Capture using
/// ActivateAudioInterfaceAsync + VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK ("VAD\\Process_Loopback")
/// + AUDIOCLIENT_ACTIVATION_PARAMS (PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE).
/// Never falls back silently to system-wide loopback that would cause feedback loops.
/// </summary>
public sealed class ProcessLoopbackSource : IDisposable
{
    private const string VirtualAudioDeviceProcessLoopback = "VAD\\Process_Loopback";
    private const ushort VtBlob = 65;
    private const int AudClntStreamFlagsLoopback = 0x00020000;
    private const int AudClntStreamFlagsAutoConvertPcm = unchecked((int)0x80000000);
    private const int AudClntStreamFlagsSrcDefaultQuality = 0x08000000;
    private const int AudClntBufferFlagsSilent = 0x2;

    private static readonly Guid IidIAudioClient = new("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2");
    private static readonly Guid IidIAudioCaptureClient = new("C8ADBD64-E71E-48a0-A4DE-185C395CD317");

    private readonly AudioFanOutEngine _fanOut;
    private CancellationTokenSource? _cts;
    private Task? _captureTask;

    private volatile NativeSourceState _state = NativeSourceState.NOT_SELECTED;
    private volatile string? _label;
    private volatile string? _lastError;
    private uint? _targetPid;

    public ProcessLoopbackSource(AudioFanOutEngine fanOut)
    {
        _fanOut = fanOut;
    }

    public static bool IsOsSupported => OperatingSystem.IsWindowsVersionAtLeast(10, 0, 20348);

    public NativeSourceState State => _state;
    public string? Label => _label;
    public uint? TargetProcessId => _targetPid;
    public string? LastError => _lastError;

    public async Task<(bool Ok, string? Error)> StartAsync(uint targetProcessId, string? displayLabel = null)
    {
        Stop();

        if (!IsOsSupported)
        {
            _state = NativeSourceState.UNSUPPORTED_OS;
            _lastError = "Windows Process Loopback yêu cầu Windows 10 Build 20348 trở lên hoặc Windows 11 (Windows 10 22H2 build 19045 không hỗ trợ). Hãy dùng Web Fallback Tab Capture.";
            return (false, _lastError);
        }

        if (targetProcessId == 0 || targetProcessId == (uint)Environment.ProcessId)
        {
            _state = NativeSourceState.CAPTURE_ERROR;
            _lastError = "PID mục tiêu không hợp lệ (không thể thu chính tiến trình SYNCBEAT).";
            return (false, _lastError);
        }

        _state = NativeSourceState.CAPTURE_INITIALIZING;
        _targetPid = targetProcessId;
        _label = displayLabel ?? $"Process PID {targetProcessId}";
        _lastError = null;

        try
        {
            var audioClientObj = await ActivateProcessLoopbackClientAsync(targetProcessId);
            var audioClient = (IProcessLoopbackAudioClient)audioClientObj;

            // Request 48 kHz 32-bit IEEE float stereo with Windows AUTOCONVERTPCM via blittable WAVEFORMATEX
            var wf = new WaveFormatExStruct
            {
                FormatTag = 3, // WAVE_FORMAT_IEEE_FLOAT
                Channels = 2,
                SamplesPerSec = MasterTimeline.MasterSampleRate,
                BitsPerSample = 32,
                BlockAlign = 8,
                AvgBytesPerSec = MasterTimeline.MasterSampleRate * 8,
                ExtraSize = 0
            };
            IntPtr pWaveFormat = Marshal.AllocHGlobal(Marshal.SizeOf<WaveFormatExStruct>());
            Marshal.StructureToPtr(wf, pWaveFormat, false);

            try
            {
                const long hnsBufferDuration = 400_000; // 40 ms in 100-ns units
                int flags = AudClntStreamFlagsLoopback | AudClntStreamFlagsAutoConvertPcm | AudClntStreamFlagsSrcDefaultQuality;
                Guid sessionGuid = Guid.Empty;
                int hrInit = audioClient.Initialize(
                    0, // AUDCLNT_SHAREMODE_SHARED
                    flags,
                    hnsBufferDuration,
                    0,
                    pWaveFormat,
                    ref sessionGuid);
                Marshal.ThrowExceptionForHR(hrInit);
            }
            finally
            {
                Marshal.FreeHGlobal(pWaveFormat);
            }

            Guid captureIid = IidIAudioCaptureClient;
            int hrSvc = audioClient.GetService(ref captureIid, out object captureObj);
            Marshal.ThrowExceptionForHR(hrSvc);
            var captureClient = (IProcessLoopbackCaptureClient)captureObj;

            int hrStart = audioClient.Start();
            Marshal.ThrowExceptionForHR(hrStart);

            _cts = new CancellationTokenSource();
            var token = _cts.Token;
            _state = NativeSourceState.CAPTURING_SILENCE;

            _captureTask = Task.Factory.StartNew(
                () => CaptureLoop(audioClient, captureClient, token),
                token,
                TaskCreationOptions.LongRunning,
                TaskScheduler.Default);

            return (true, null);
        }
        catch (Exception ex)
        {
            _state = NativeSourceState.CAPTURE_ERROR;
            _lastError = $"Process Loopback activation failed: {ex.Message}";
            return (false, _lastError);
        }
    }

    private void CaptureLoop(
        IProcessLoopbackAudioClient audioClient,
        IProcessLoopbackCaptureClient captureClient,
        CancellationToken token)
    {
        var scratch = new float[8192];
        var silenceBuf = new float[960]; // 10 ms at 48 kHz stereo

        try
        {
            while (!token.IsCancellationRequested)
            {
                int hrNext = captureClient.GetNextPacketSize(out int packetFrames);
                if (hrNext < 0)
                {
                    _lastError = $"Process loopback packet error (0x{hrNext:X8})";
                    _state = NativeSourceState.CAPTURE_ERROR;
                    break;
                }

                if (packetFrames == 0)
                {
                    Thread.Sleep(5);
                    continue;
                }

                while (packetFrames > 0 && !token.IsCancellationRequested)
                {
                    int hrGet = captureClient.GetBuffer(
                        out IntPtr dataPtr,
                        out int numFrames,
                        out int flags,
                        out _,
                        out _);

                    if (hrGet < 0)
                    {
                        _lastError = $"Process loopback GetBuffer failed (0x{hrGet:X8})";
                        _state = NativeSourceState.CAPTURE_ERROR;
                        return;
                    }

                    try
                    {
                        int sampleCount = numFrames * 2;
                        if (sampleCount > 0)
                        {
                            if ((flags & AudClntBufferFlagsSilent) != 0 || dataPtr == IntPtr.Zero)
                            {
                                _state = NativeSourceState.CAPTURING_SILENCE;
                                _fanOut.Timeline.MarkSilent();
                                if (silenceBuf.Length < sampleCount) silenceBuf = new float[sampleCount];
                                _fanOut.PushMasterPcm(silenceBuf.AsSpan(0, sampleCount), MasterTimeline.MasterSampleRate);
                            }
                            else
                            {
                                if (scratch.Length < sampleCount)
                                    scratch = new float[sampleCount];

                                Marshal.Copy(dataPtr, scratch, 0, sampleCount);
                                _fanOut.PushMasterPcm(scratch.AsSpan(0, sampleCount), MasterTimeline.MasterSampleRate);
                                _state = _fanOut.Timeline.HasSignal
                                    ? NativeSourceState.CAPTURING_WITH_SIGNAL
                                    : NativeSourceState.CAPTURING_SILENCE;
                            }
                        }
                    }
                    finally
                    {
                        captureClient.ReleaseBuffer(numFrames);
                    }

                    hrNext = captureClient.GetNextPacketSize(out packetFrames);
                    if (hrNext < 0) break;
                }
            }
        }
        catch (Exception ex)
        {
            _lastError = $"Process loopback loop interrupted: {ex.Message}";
            _state = NativeSourceState.CAPTURE_ERROR;
        }
        finally
        {
            try { audioClient.Stop(); } catch { /* ignore */ }
            try { Marshal.ReleaseComObject(captureClient); } catch { /* ignore */ }
            try { Marshal.ReleaseComObject(audioClient); } catch { /* ignore */ }
            if (_state != NativeSourceState.CAPTURE_ERROR)
            {
                _state = NativeSourceState.CAPTURE_STOPPED;
            }
        }
    }

    public void Stop()
    {
        if (_cts != null)
        {
            try { _cts.Cancel(); } catch { /* ignore */ }
            try { _captureTask?.Wait(600); } catch { /* ignore */ }
            _cts.Dispose();
            _cts = null;
            _captureTask = null;
        }
        if (_state != NativeSourceState.UNSUPPORTED_OS && _state != NativeSourceState.NOT_SELECTED)
        {
            _state = NativeSourceState.CAPTURE_STOPPED;
        }
    }

    public void Dispose() => Stop();

    private static async Task<object> ActivateProcessLoopbackClientAsync(uint targetPid)
    {
        var actParams = new AudioClientActivationParams
        {
            ActivationType = 1, // AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK
            TargetProcessId = targetPid,
            ProcessLoopbackMode = 0 // PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE
        };

        int paramsSize = Marshal.SizeOf<AudioClientActivationParams>();
        IntPtr pParams = Marshal.AllocHGlobal(paramsSize);
        Marshal.StructureToPtr(actParams, pParams, false);

        var propVar = new PropVariantBlob
        {
            Vt = VtBlob,
            CbSize = (uint)paramsSize,
            PBlobData = pParams
        };

        IntPtr pPropVar = Marshal.AllocHGlobal(Marshal.SizeOf<PropVariantBlob>());
        Marshal.StructureToPtr(propVar, pPropVar, false);

        try
        {
            var handler = new ActivationCompletionHandler();
            Guid iid = IidIAudioClient;
            int hr = ActivateAudioInterfaceAsync(
                VirtualAudioDeviceProcessLoopback,
                ref iid,
                pPropVar,
                handler,
                out var asyncOp);

            if (hr < 0)
            {
                if (asyncOp != null) Marshal.ReleaseComObject(asyncOp);
                Marshal.ThrowExceptionForHR(hr);
            }

            return await handler.Task.WaitAsync(TimeSpan.FromSeconds(5));
        }
        finally
        {
            Marshal.FreeHGlobal(pParams);
            Marshal.FreeHGlobal(pPropVar);
        }
    }

    [StructLayout(LayoutKind.Sequential, Pack = 1)]
    private struct WaveFormatExStruct
    {
        public ushort FormatTag;
        public ushort Channels;
        public uint SamplesPerSec;
        public uint AvgBytesPerSec;
        public ushort BlockAlign;
        public ushort BitsPerSample;
        public ushort ExtraSize;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct AudioClientActivationParams
    {
        public int ActivationType;
        public uint TargetProcessId;
        public int ProcessLoopbackMode;
    }

    [StructLayout(LayoutKind.Explicit)]
    private struct PropVariantBlob
    {
        [FieldOffset(0)] public ushort Vt;
        [FieldOffset(2)] public ushort Reserved1;
        [FieldOffset(4)] public ushort Reserved2;
        [FieldOffset(6)] public ushort Reserved3;
        [FieldOffset(8)] public uint CbSize;
        [FieldOffset(16)] public IntPtr PBlobData;
    }

    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("94EA2B94-E9CC-49E0-C0FF-EE64CA8F5B90")]
    private interface IAgileObject { }

    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("72A22D78-CDE4-431D-B8CC-843A71109B6D")]
    private interface IActivateAudioInterfaceAsyncOperation
    {
        [PreserveSig]
        int GetActivateResult(out int activateResult, [MarshalAs(UnmanagedType.IUnknown)] out object activatedInterface);
    }

    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("41D949AB-9862-444A-80F6-C261334DA888")]
    private interface IActivateAudioInterfaceCompletionHandler
    {
        [PreserveSig]
        int ActivateCompleted([MarshalAs(UnmanagedType.Interface)] IActivateAudioInterfaceAsyncOperation activateOperation);
    }

    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2")]
    private interface IProcessLoopbackAudioClient
    {
        [PreserveSig]
        int Initialize(int shareMode, int streamFlags, long hnsBufferDuration, long hnsPeriodicity, IntPtr pFormat, [In] ref Guid audioSessionGuid);
        [PreserveSig] int GetBufferSize(out uint numBufferFrames);
        [PreserveSig] int GetStreamLatency(out long hnsLatency);
        [PreserveSig] int GetCurrentPadding(out int numPaddingFrames);
        [PreserveSig] int IsFormatSupported(int shareMode, IntPtr pFormat, out IntPtr ppClosestMatch);
        [PreserveSig] int GetMixFormat(out IntPtr ppDeviceFormat);
        [PreserveSig] int GetDevicePeriod(out long phnsDefaultDevicePeriod, out long phnsMinimumDevicePeriod);
        [PreserveSig] int Start();
        [PreserveSig] int Stop();
        [PreserveSig] int Reset();
        [PreserveSig] int SetEventHandle(IntPtr eventHandle);
        [PreserveSig] int GetService([In] ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object ppv);
    }

    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317")]
    private interface IProcessLoopbackCaptureClient
    {
        [PreserveSig]
        int GetBuffer(out IntPtr ppData, out int pNumFramesToRead, out int pdwFlags, out long pu64DevicePosition, out long pu64QPCPosition);
        [PreserveSig] int ReleaseBuffer(int numFramesRead);
        [PreserveSig] int GetNextPacketSize(out int pNumFramesInNextPacket);
    }

    [DllImport("mmdevapi.dll", PreserveSig = true, CharSet = CharSet.Unicode)]
    private static extern int ActivateAudioInterfaceAsync(
        [MarshalAs(UnmanagedType.LPWStr)] string deviceInterfacePath,
        [In] ref Guid riid,
        IntPtr activationParams,
        [MarshalAs(UnmanagedType.Interface)] IActivateAudioInterfaceCompletionHandler completionHandler,
        [MarshalAs(UnmanagedType.Interface)] out IActivateAudioInterfaceAsyncOperation activationOperation);

    private sealed class ActivationCompletionHandler : IActivateAudioInterfaceCompletionHandler, IAgileObject
    {
        private readonly TaskCompletionSource<object> _tcs = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public Task<object> Task => _tcs.Task;

        public int ActivateCompleted(IActivateAudioInterfaceAsyncOperation activateOperation)
        {
            try
            {
                int hr = activateOperation.GetActivateResult(out int activateResult, out object iface);
                if (hr >= 0 && activateResult >= 0 && iface != null)
                    _tcs.TrySetResult(iface);
                else
                    _tcs.TrySetException(Marshal.GetExceptionForHR(activateResult < 0 ? activateResult : hr)
                                         ?? new COMException("ActivateAudioInterfaceAsync failed."));
            }
            catch (Exception ex)
            {
                _tcs.TrySetException(ex);
            }
            finally
            {
                try { Marshal.ReleaseComObject(activateOperation); } catch { /* ignore */ }
            }
            return 0;
        }
    }
}

/// <summary>
/// Chunk-streaming local FLAC / WAV / MP3 source using WaveFileReader (for WAV) and
/// NAudio MediaFoundationReader (for FLAC/MP3/M4A). Streams small ~20 ms chunks into
/// AudioFanOutEngine without decoding gigabyte files into RAM.
/// </summary>
public sealed class FlacFileSource : IDisposable
{
    private readonly AudioFanOutEngine _fanOut;
    private readonly object _gate = new();
    private WaveStream? _reader;
    private ISampleProvider? _sampleProvider;
    private CancellationTokenSource? _cts;
    private Task? _pumpTask;

    private volatile NativeSourceState _state = NativeSourceState.NOT_SELECTED;
    private volatile bool _paused;
    private volatile string? _filePath;
    private volatile string? _lastError;
    private int _sourceSampleRate;
    private int _sourceBitDepth;
    private int _sourceChannels;

    public FlacFileSource(AudioFanOutEngine fanOut)
    {
        _fanOut = fanOut;
    }

    public NativeSourceState State => _state;
    public string? FilePath => _filePath;
    public string? LastError => _lastError;
    public int SourceSampleRate => _sourceSampleRate;
    public int SourceBitDepth => _sourceBitDepth;
    public int SourceChannels => _sourceChannels;

    public double PositionSec
    {
        get { lock (_gate) return _reader?.CurrentTime.TotalSeconds ?? 0.0; }
    }

    public double DurationSec
    {
        get { lock (_gate) return _reader?.TotalTime.TotalSeconds ?? 0.0; }
    }

    public (bool Ok, string? Error) LoadAndPlay(string filePath)
    {
        Stop();

        if (string.IsNullOrWhiteSpace(filePath) || !File.Exists(filePath))
        {
            _state = NativeSourceState.CAPTURE_ERROR;
            _lastError = "Không tìm thấy tệp âm thanh trên máy tính.";
            return (false, _lastError);
        }

        string ext = Path.GetExtension(filePath).ToLowerInvariant();
        if (ext is not (".flac" or ".wav" or ".mp3" or ".m4a" or ".aac" or ".wma"))
        {
            _state = NativeSourceState.CAPTURE_ERROR;
            _lastError = $"Định dạng '{ext}' chưa được hỗ trợ bởi Native Decoder.";
            return (false, _lastError);
        }

        try
        {
            WaveStream reader = ext == ".wav"
                ? new WaveFileReader(filePath)
                : new MediaFoundationReader(filePath);

            lock (_gate)
            {
                _reader = reader;
                _sampleProvider = reader.ToSampleProvider();
                _filePath = filePath;
                _sourceSampleRate = reader.WaveFormat.SampleRate;
                _sourceBitDepth = reader.WaveFormat.BitsPerSample;
                _sourceChannels = reader.WaveFormat.Channels;
                _paused = false;
                _lastError = null;
            }

            _fanOut.ResetForNewSource();
            _cts = new CancellationTokenSource();
            var token = _cts.Token;
            _state = NativeSourceState.FILE_PLAYING;

            _pumpTask = Task.Factory.StartNew(
                () => PumpLoop(token),
                token,
                TaskCreationOptions.LongRunning,
                TaskScheduler.Default);

            return (true, null);
        }
        catch (Exception ex)
        {
            _state = NativeSourceState.CAPTURE_ERROR;
            _lastError = $"Không giải mã được tệp bằng Media Foundation ({ex.Message}). Kiểm tra codec FLAC của Windows.";
            return (false, _lastError);
        }
    }

    public void Pause()
    {
        _paused = true;
        if (_state == NativeSourceState.FILE_PLAYING) _state = NativeSourceState.FILE_PAUSED;
    }

    public void Resume()
    {
        if (_reader == null) return;
        _paused = false;
        _state = NativeSourceState.FILE_PLAYING;
    }

    public void Seek(double positionSec)
    {
        lock (_gate)
        {
            if (_reader == null) return;
            double clamped = Math.Clamp(positionSec, 0.0, Math.Max(0.0, _reader.TotalTime.TotalSeconds - 0.05));
            _reader.CurrentTime = TimeSpan.FromSeconds(clamped);
        }
    }

    private void PumpLoop(CancellationToken token)
    {
        const int chunkFrames = 960; // ~20 ms at 48 kHz
        var rawBuf = new float[chunkFrames * 8];
        var stereoBuf = new float[chunkFrames * 2];
        var sw = Stopwatch.StartNew();
        long pushedFrames = 0;

        try
        {
            while (!token.IsCancellationRequested)
            {
                if (_paused)
                {
                    sw.Restart();
                    pushedFrames = 0;
                    Thread.Sleep(15);
                    continue;
                }

                int read;
                int srcSr;
                int srcCh;
                lock (_gate)
                {
                    if (_sampleProvider == null || _reader == null) break;
                    srcSr = _reader.WaveFormat.SampleRate;
                    srcCh = _reader.WaveFormat.Channels;
                    int wantSamples = chunkFrames * srcCh;
                    if (rawBuf.Length < wantSamples) rawBuf = new float[wantSamples];
                    read = _sampleProvider.Read(rawBuf, 0, wantSamples);
                }

                if (read <= 0)
                {
                    _state = NativeSourceState.FILE_STOPPED;
                    _fanOut.Timeline.MarkSilent();
                    break;
                }

                int stereoSamples = AudioFormatAdapter.ConvertToInterleavedStereo(
                    rawBuf.AsSpan(0, read), srcCh, stereoBuf);
                if (stereoSamples >= 2)
                {
                    _fanOut.PushMasterPcm(stereoBuf.AsSpan(0, stereoSamples), srcSr);
                    pushedFrames += stereoSamples / 2;
                }

                // Real-time pacing so we don't overflow per-speaker ring buffers
                double expectedMs = (pushedFrames * 1000.0) / Math.Max(8000, srcSr);
                double aheadMs = expectedMs - sw.Elapsed.TotalMilliseconds;
                if (aheadMs > 40.0)
                {
                    Thread.Sleep(Math.Min(30, (int)(aheadMs - 20.0)));
                }
            }
        }
        catch (Exception ex)
        {
            _lastError = $"Lỗi khi phát tệp FLAC/WAV: {ex.Message}";
            _state = NativeSourceState.CAPTURE_ERROR;
        }
    }

    public void Stop()
    {
        if (_cts != null)
        {
            try { _cts.Cancel(); } catch { /* ignore */ }
            try { _pumpTask?.Wait(600); } catch { /* ignore */ }
            _cts.Dispose();
            _cts = null;
            _pumpTask = null;
        }
        lock (_gate)
        {
            if (_reader != null)
            {
                try { _reader.Dispose(); } catch { /* ignore */ }
                _reader = null;
                _sampleProvider = null;
            }
        }
        _paused = false;
        if (_state != NativeSourceState.NOT_SELECTED)
            _state = NativeSourceState.FILE_STOPPED;
    }

    public void Dispose() => Stop();
}

public enum ProbeSignalKind
{
    Sine,
    EarClick,
    PhoneDelay,
    PhoneRoomV3
}

/// <summary>
/// Deterministic PCM test-tone / ear-click / dual-chirp / syncbeat-plan-v3 generator
/// without relying on external media files. Preserves legacy frequencyHz=0/1 aliases.
/// </summary>
public sealed class TestSignalSource : IDisposable
{
    private readonly AudioFanOutEngine _fanOut;
    private CancellationTokenSource? _cts;
    private Task? _task;
    private volatile NativeSourceState _state = NativeSourceState.NOT_SELECTED;
    private volatile string? _label;

    public TestSignalSource(AudioFanOutEngine fanOut)
    {
        _fanOut = fanOut;
    }

    public NativeSourceState State => _state;
    public string? Label => _label;

    private static readonly double[] LevelFreqsHz = [440, 622, 880, 1175, 1568, 2093, 2400];
    private static readonly int[] LevelOrder = [0, 1, 1, 0]; // A, B, B, A

    public void StartSine(double frequencyHz = 440.0, double durationSec = 5.0, float amplitude = 0.25f, string? endpointId = null)
    {
        var kind = frequencyHz == 1 && endpointId != null
            ? ProbeSignalKind.PhoneDelay
            : frequencyHz == 0
                ? ProbeSignalKind.EarClick
                : ProbeSignalKind.Sine;
        StartProbe(kind, frequencyHz, durationSec, amplitude, endpointId, null);
    }

    public void StartProbe(
        ProbeSignalKind kind,
        double frequencyHz = 440.0,
        double durationSec = 5.0,
        float amplitude = 0.22f,
        string? endpointA = null,
        string? endpointB = null,
        ProbeFilterMode filterMode = ProbeFilterMode.Baseline)
    {
        Stop();
        _fanOut.ResetForNewSource();
        bool phone = kind is ProbeSignalKind.PhoneDelay or ProbeSignalKind.PhoneRoomV3;
        _fanOut.SetProbeFilterMode(phone ? filterMode : ProbeFilterMode.Music);
        _cts = new CancellationTokenSource();
        var token = _cts.Token;

        if (kind == ProbeSignalKind.PhoneRoomV3)
            durationSec = 17.8; // Exact syncbeat-plan-v3 length (48 kHz integer-exact)

        _label = kind switch
        {
            ProbeSignalKind.PhoneRoomV3 => filterMode == ProbeFilterMode.Verify
                ? "Room verification v3 (DSP active)"
                : "Room baseline v3 (syncbeat-plan-v3)",
            ProbeSignalKind.PhoneDelay => "Phone delay chirp",
            ProbeSignalKind.EarClick => "Ear calibration",
            _ => $"Sine {frequencyHz:F0} Hz (48 kHz PCM)"
        };
        _state = NativeSourceState.FILE_PLAYING;

        _task = Task.Factory.StartNew(() =>
        {
            const int sr = MasterTimeline.MasterSampleRate;
            const int blockFrames = 960; // 20 ms
            var buf = new float[blockFrames * 2];
            long totalFrames = (long)Math.Round(sr * Math.Clamp(durationSec, 0.5, 60.0));
            long sent = 0;
            double phase = 0.0;
            double phaseInc = 2.0 * Math.PI * Math.Clamp(frequencyHz, 20.0, 20000.0) / sr;
            double levelNorm = 0.18 / Math.Sqrt(LevelFreqsHz.Length);
            double sweepK = Math.Log(12000.0 / 45.0);
            var sw = Stopwatch.StartNew();

            while (!token.IsCancellationRequested && sent < totalFrames)
            {
                int frames = (int)Math.Min(blockFrames, totalFrames - sent);
                for (int i = 0; i < frames; i++)
                {
                    long idx = sent + i;
                    float outL = 0f, outR = 0f;

                    if (kind == ProbeSignalKind.PhoneRoomV3)
                    {
                        double tSec = idx / (double)sr;
                        // 0.0-1.2 s: pre-silence floor
                        // 1.2-1.6 s: Start Marker (1000->3800 Hz, 0.12 s, Speaker A ONLY)
                        if (tSec >= 1.2 && tSec < 1.32)
                        {
                            outL = LinearChirp(tSec - 1.2, 0.12, 1000.0, 3800.0, 0.20f);
                        }
                        // 1.6-7.6 s: 5 x 1.2 s timing pairs (A up @ +0, B down @ +0.6 s)
                        else if (tSec >= 1.6 && tSec < 7.6)
                        {
                            double inPeriod = (tSec - 1.6) % 1.2;
                            if (inPeriod < 0.04)
                                outL = LinearChirp(inPeriod, 0.04, 800.0, 3000.0, 0.18f);
                            else if (inPeriod >= 0.6 && inPeriod < 0.64)
                                outR = LinearChirp(inPeriod - 0.6, 0.04, 3000.0, 800.0, 0.18f);
                        }
                        // 7.6-10.8 s: A-B-B-A reference bursts (4 x 0.8 s slot: 0.55 s burst + 0.25 s gap)
                        else if (tSec >= 7.6 && tSec < 10.8)
                        {
                            double rel = tSec - 7.6;
                            int slot = Math.Clamp((int)(rel / 0.8), 0, 3);
                            double inSlot = rel - slot * 0.8;
                            if (inSlot < 0.55)
                            {
                                double fade = Math.Min(1.0, Math.Min(inSlot / 0.03, (0.55 - inSlot) / 0.03));
                                double sum = 0.0;
                                for (int f = 0; f < LevelFreqsHz.Length; f++)
                                    sum += Math.Sin(2.0 * Math.PI * LevelFreqsHz[f] * inSlot + f * 0.73);
                                float v = (float)(sum * levelNorm * fade);
                                if (LevelOrder[slot] == 0) outL = v;
                                else outR = v;
                            }
                        }
                        // 10.8-13.0 s: Sweep A (45 Hz -> 12 kHz, 1.8 s)
                        else if (tSec >= 10.8 && tSec < 12.6)
                        {
                            outL = ExpSweep(tSec - 10.8, 1.8, 45.0, sweepK, 0.16f);
                        }
                        // 13.0-15.2 s: Sweep B (45 Hz -> 12 kHz, 1.8 s)
                        else if (tSec >= 13.0 && tSec < 14.8)
                        {
                            outR = ExpSweep(tSec - 13.0, 1.8, 45.0, sweepK, 0.16f);
                        }
                        // 15.2-17.4 s: Sweep A+B Sum (-3 dB each)
                        else if (tSec >= 15.2 && tSec < 17.0)
                        {
                            float v = ExpSweep(tSec - 15.2, 1.8, 45.0, sweepK, (float)(0.16 * 0.70710678));
                            outL = v;
                            outR = v;
                        }
                        // 17.4-17.8 s: End Marker (+16.200 s from Start Marker, Speaker A ONLY)
                        else if (tSec >= 17.4 && tSec < 17.52)
                        {
                            outL = LinearChirp(tSec - 17.4, 0.12, 1000.0, 3800.0, 0.20f);
                        }
                    }
                    else if (kind == ProbeSignalKind.PhoneDelay)
                    {
                        long n = idx % 57600;
                        bool up = n < 28800;
                        double t = (n % 28800) / (double)sr;
                        float y = t < 0.04 ? LinearChirp(t, 0.04, up ? 800.0 : 3000.0, up ? 3000.0 : 800.0, 0.16f) : 0f;
                        outL = up ? y : 0f;
                        outR = up ? 0f : y;
                    }
                    else if (kind == ProbeSignalKind.EarClick)
                    {
                        long n = idx % 38400;
                        float s = n < 1440 ? (float)(0.18 * Math.Sin(2 * Math.PI * 960 * n / sr)
                            * Math.Exp(-n / 260.0) * Math.Min(1, n / 24.0)) : 0f;
                        outL = s;
                        outR = s;
                    }
                    else
                    {
                        float s = (float)(Math.Sin(phase) * amplitude);
                        // Gentle 15 ms fade-in / fade-out avoids clicks
                        double fadeIn = Math.Min(1.0, idx / (sr * 0.015));
                        double fadeOut = Math.Min(1.0, (totalFrames - 1 - idx) / (sr * 0.015));
                        s = (float)(s * fadeIn * fadeOut);
                        outL = s;
                        outR = s;
                        phase += phaseInc;
                    }

                    buf[2 * i] = outL;
                    buf[2 * i + 1] = outR;
                }

                _fanOut.PushMasterPcm(buf.AsSpan(0, frames * 2), sr, endpointA, phone, endpointB);
                sent += frames;

                double targetMs = sent * 1000.0 / sr;
                double ahead = targetMs - sw.Elapsed.TotalMilliseconds;
                if (ahead > 0) token.WaitHandle.WaitOne((int)Math.Ceiling(ahead));
            }
            _state = NativeSourceState.FILE_STOPPED;
            _fanOut.SetProbeFilterMode(ProbeFilterMode.Music);
            _fanOut.Timeline.MarkSilent();
        }, token, TaskCreationOptions.LongRunning, TaskScheduler.Default);
    }

    private static float LinearChirp(double t, double dur, double f0, double f1, float amp)
    {
        if (t < 0 || t >= dur) return 0f;
        double w = Math.Sin(Math.PI * t / dur);
        double k = (f1 - f0) / (2.0 * dur);
        return (float)(amp * w * w * Math.Sin(2.0 * Math.PI * (f0 * t + k * t * t)));
    }

    private static float ExpSweep(double t, double dur, double f0, double k, float amp)
    {
        if (t < 0 || t >= dur) return 0f;
        double fade = Math.Min(1.0, Math.Min(t / 0.02, (dur - t) / 0.02));
        double phase = 2.0 * Math.PI * f0 * dur * (Math.Exp(k * t / dur) - 1.0) / k;
        return (float)(amp * fade * Math.Sin(phase));
    }

    public void Stop()
    {
        if (_cts != null)
        {
            try { _cts.Cancel(); } catch { /* ignore */ }
            try { _task?.Wait(500); } catch { /* ignore */ }
            _cts.Dispose();
            _cts = null;
            _task = null;
        }
        if (_state != NativeSourceState.NOT_SELECTED) _state = NativeSourceState.FILE_STOPPED;
        _fanOut.SetProbeFilterMode(ProbeFilterMode.Music);
    }

    public void Dispose() => Stop();
}

