namespace SyncBeat.Native;

public sealed record DiagnosticsSnapshotDto(
    string Engine,
    string Version,
    string OsVersion,
    bool ProcessLoopbackSupported,
    long MasterStreamId,
    long MasterSequence,
    long MasterFrames,
    double MasterRms,
    double MasterPeak,
    bool MasterClipping,
    int ActiveMasterEqBands,
    int AttachedBranchCount,
    bool NoOutputWarning,
    SourceStatusDto Source,
    SpeakerBranchDiagnostics[] Branches
);

/// <summary>
/// Single-source coordinator owning DeviceManager, IMMNotificationClient recovery,
/// AudioFanOutEngine, ProcessLoopbackSource, FlacFileSource, and TestSignalSource.
/// Enforces that only ONE source pushes into the Master PCM timeline at any time.
/// </summary>
public sealed class PlaybackCoordinator : IDisposable
{
    public const string EngineVersion = "2.1.0";
    private readonly object _webPcmGate = new();
    private Guid _webPcmSession;

    private readonly DeviceManager _devices;
    private readonly AudioFanOutEngine _fanOut;
    private readonly ProcessLoopbackSource _loopback;
    private readonly FlacFileSource _flacSource;
    private readonly TestSignalSource _testSource;
    private readonly EndpointNotificationService _notifications;

    private string _activeSourceKind = "none";
    private volatile bool _disposed;

    public PlaybackCoordinator()
    {
        _devices = new DeviceManager();
        _fanOut = new AudioFanOutEngine();
        _loopback = new ProcessLoopbackSource(_fanOut);
        _flacSource = new FlacFileSource(_fanOut);
        _testSource = new TestSignalSource(_fanOut);

        _notifications = new EndpointNotificationService(
            onDeviceStateChanged: (deviceId, newState) =>
            {
                if (_fanOut.TryGetBranch(deviceId, out var branch) && branch != null)
                {
                    if (!string.Equals(newState, "Active", StringComparison.OrdinalIgnoreCase) &&
                        !string.Equals(newState, "Added", StringComparison.OrdinalIgnoreCase))
                    {
                        branch.MarkDisconnected($"Thiết bị chuyển sang trạng thái {newState}.");
                    }
                }
            },
            onDeviceRemoved: deviceId =>
            {
                if (_fanOut.TryGetBranch(deviceId, out var branch) && branch != null)
                {
                    branch.MarkDisconnected("Thiết bị âm thanh đã bị rút/ngắt kết nối.");
                }
            },
            onDefaultChanged: _ =>
            {
                // Intentionally never override or hijack attached per-speaker endpoints when OS default changes
            });

        _devices.RegisterNotifications(_notifications);
    }

    public DeviceManager Devices => _devices;
    public AudioFanOutEngine FanOut => _fanOut;

    public (bool Ok, SpeakerBranchDiagnostics? Branch, string? Error) AttachOutput(SpeakerBranchSettings settings)
    {
        var dev = _devices.TryGetDevice(settings.EndpointId);
        if (dev == null)
        {
            return (false, null, "Không tìm thấy endpoint âm thanh này trên Windows.");
        }

        string label = string.IsNullOrWhiteSpace(settings.FriendlyName)
            ? dev.FriendlyName
            : settings.FriendlyName;
        var resolvedSettings = settings with { FriendlyName = label };

        var sink = new WasapiSpeakerSink(dev);
        var branch = _fanOut.AttachBranch(resolvedSettings, sink);
        var diag = branch.GetDiagnostics();
        return (diag.RendererReady, diag, diag.LastError);
    }

    public bool DetachOutput(string endpointId) => _fanOut.DetachBranch(endpointId);

    public bool UpdateOutput(string endpointId, float? volume, bool? muted, string? channelRole, double? manualDelayMs, double? compensationDelayMs)
    {
        if (!_fanOut.TryGetBranch(endpointId, out var branch) || branch == null) return false;
        var diag = branch.GetDiagnostics();
        branch.UpdateSettings(new SpeakerBranchSettings(
            EndpointId: endpointId,
            FriendlyName: diag.FriendlyName,
            Volume: volume ?? 0.85f,
            Muted: muted ?? (diag.State == "MUTED"),
            ChannelRole: channelRole ?? "stereo",
            ManualDelayMs: manualDelayMs ?? diag.AppliedDelayMs,
            CompensationDelayMs: compensationDelayMs ?? 0.0
        ));
        return true;
    }

    public bool UpdateManualDelay(string endpointId, double manualDelayMs, double? compensationDelayMs = null)
    {
        if (!_fanOut.TryGetBranch(endpointId, out var branch) || branch == null) return false;
        branch.UpdateDelay(manualDelayMs, compensationDelayMs);
        return true;
    }

    public Guid BeginWebPcm()
    {
        lock (_webPcmGate)
        {
            StopAllSources();
            _fanOut.ResetForNewSource();
            _activeSourceKind = "web-pcm";
            return _webPcmSession = Guid.NewGuid();
        }
    }

    public bool PushWebPcm(Guid session, ReadOnlySpan<float> samples)
    {
        lock (_webPcmGate)
        {
            if (session == Guid.Empty || session != _webPcmSession) return false;
            _fanOut.PushMasterPcm(samples, MasterTimeline.MasterSampleRate);
            return true;
        }
    }

    public void EndWebPcm(Guid session)
    {
        lock (_webPcmGate)
        {
            if (session != _webPcmSession) return;
            _webPcmSession = Guid.Empty;
            _activeSourceKind = "none";
            _fanOut.Timeline.MarkSilent();
        }
    }

    public void StopAllSources()
    {
        lock (_webPcmGate) { _webPcmSession = Guid.Empty; }
        _loopback.Stop();
        _flacSource.Stop();
        _testSource.Stop();
        _fanOut.Timeline.MarkSilent();
    }

    public async Task<(bool Ok, string? Error)> SelectProcessLoopbackAsync(uint? requestedPid)
    {
        StopAllSources();
        _activeSourceKind = "youtube-process";

        if (!ProcessLoopbackSource.IsOsSupported)
        {
            return (false, "Hệ điều hành chưa đạt Windows 10 Build 20348+ / Windows 11. Hãy dùng chế độ Web Fallback (getDisplayMedia).");
        }

        var session = BrowserSessionDetector.FindBestBrowserSession(requestedPid);
        uint pid = requestedPid ?? session?.ProcessId ?? 0;
        if (pid == 0)
        {
            return (false, "Chưa phát hiện Chrome hoặc Edge đang phát âm thanh. Hãy mở YouTube và phát một bài nhạc rồi thử lại.");
        }

        _fanOut.ResetForNewSource();
        return await _loopback.StartAsync(pid, session != null ? $"{session.ProcessName} (PID {pid})" : $"PID {pid}");
    }

    public (bool Ok, string? Error) SelectFlacFile(string filePath)
    {
        StopAllSources();
        _activeSourceKind = "flac-file";
        return _flacSource.LoadAndPlay(filePath);
    }

    public void StartTestTone(double freqHz = 440.0, double durationSec = 4.0, string? endpointId = null)
    {
        StopAllSources();
        _activeSourceKind = "test-tone";
        _testSource.StartSine(freqHz, durationSec, endpointId: endpointId);
    }

    public void PauseActiveSource()
    {
        if (_activeSourceKind == "flac-file") _flacSource.Pause();
    }

    public void ResumeActiveSource()
    {
        if (_activeSourceKind == "flac-file") _flacSource.Resume();
    }

    public void SeekActiveSource(double sec)
    {
        if (_activeSourceKind == "flac-file") _flacSource.Seek(sec);
    }

    public SourceStatusDto GetSourceStatus()
    {
        string? defaultEndpointId = _devices.TryGetDefaultRenderEndpointId();
        bool defaultAttached = !string.IsNullOrEmpty(defaultEndpointId) &&
                               _fanOut.Branches.Any(b => string.Equals(b.EndpointId, defaultEndpointId, StringComparison.OrdinalIgnoreCase));

        return _activeSourceKind switch
        {
            "web-pcm" => new SourceStatusDto(
                Kind: "web-pcm", State: _fanOut.Timeline.HasSignal ? "CAPTURING_WITH_SIGNAL" : "CAPTURING_SILENCE",
                Label: "Browser PCM → WASAPI", TargetProcessId: null,
                SourceSampleRateHz: 48000, SourceBitDepth: 32, SourceChannels: 2,
                PositionSec: 0, DurationSec: 0, HasSignal: _fanOut.Timeline.HasSignal,
                EchoWarning: false, EchoWarningDetail: null, LastError: null),
            "youtube-process" => new SourceStatusDto(
                Kind: "youtube-process",
                State: _loopback.State.ToString(),
                Label: _loopback.Label,
                TargetProcessId: _loopback.TargetProcessId,
                SourceSampleRateHz: MasterTimeline.MasterSampleRate,
                SourceBitDepth: 32,
                SourceChannels: 2,
                PositionSec: 0,
                DurationSec: 0,
                HasSignal: _fanOut.Timeline.HasSignal,
                EchoWarning: defaultAttached && (_loopback.State == NativeSourceState.CAPTURING_WITH_SIGNAL || _loopback.State == NativeSourceState.CAPTURING_SILENCE),
                EchoWarningDetail: defaultAttached
                    ? "Loa mặc định của Windows đang đồng thời nhận âm thanh gốc từ Chrome/Edge và âm thanh SYNCBEAT. Hãy gỡ loa mặc định khỏi SYNCBEAT hoặc chỉnh App Volume & Device Preferences của Windows."
                    : null,
                LastError: _loopback.LastError
            ),
            "flac-file" => new SourceStatusDto(
                Kind: "flac-file",
                State: _flacSource.State.ToString(),
                Label: _flacSource.FilePath != null ? Path.GetFileName(_flacSource.FilePath) : null,
                TargetProcessId: null,
                SourceSampleRateHz: _flacSource.SourceSampleRate > 0 ? _flacSource.SourceSampleRate : null,
                SourceBitDepth: _flacSource.SourceBitDepth > 0 ? _flacSource.SourceBitDepth : null,
                SourceChannels: _flacSource.SourceChannels > 0 ? _flacSource.SourceChannels : null,
                PositionSec: Math.Round(_flacSource.PositionSec, 2),
                DurationSec: Math.Round(_flacSource.DurationSec, 2),
                HasSignal: _fanOut.Timeline.HasSignal,
                EchoWarning: false,
                EchoWarningDetail: null,
                LastError: _flacSource.LastError
            ),
            "test-tone" => new SourceStatusDto(
                Kind: "test-tone",
                State: _testSource.State.ToString(),
                Label: _testSource.Label,
                TargetProcessId: null,
                SourceSampleRateHz: MasterTimeline.MasterSampleRate,
                SourceBitDepth: 32,
                SourceChannels: 2,
                PositionSec: 0,
                DurationSec: 0,
                HasSignal: _fanOut.Timeline.HasSignal,
                EchoWarning: false,
                EchoWarningDetail: null,
                LastError: null
            ),
            _ => new SourceStatusDto(
                Kind: "none",
                State: NativeSourceState.NOT_SELECTED.ToString(),
                Label: null,
                TargetProcessId: null,
                SourceSampleRateHz: null,
                SourceBitDepth: null,
                SourceChannels: null,
                PositionSec: 0,
                DurationSec: 0,
                HasSignal: false,
                EchoWarning: false,
                EchoWarningDetail: null,
                LastError: null
            )
        };
    }

    public DiagnosticsSnapshotDto GetDiagnostics()
    {
        var branches = _fanOut.GetBranchDiagnostics();
        var source = GetSourceStatus();
        var masterCfg = _fanOut.MasterEq.CurrentConfig;
        int activeMasterBands = masterCfg.Bypass ? 0 : (masterCfg.Bands?.Count(b => b.Enabled) ?? 0);
        bool sourceRunning = source.State is "CAPTURING_WITH_SIGNAL" or "CAPTURING_SILENCE" or "FILE_PLAYING";

        return new DiagnosticsSnapshotDto(
            Engine: "syncbeat-native",
            Version: EngineVersion,
            OsVersion: Environment.OSVersion.VersionString,
            ProcessLoopbackSupported: ProcessLoopbackSource.IsOsSupported,
            MasterStreamId: _fanOut.Timeline.StreamId,
            MasterSequence: _fanOut.Timeline.SequenceNumber,
            MasterFrames: _fanOut.Timeline.TotalFrames,
            MasterRms: Math.Round(_fanOut.Timeline.LastRms, 4),
            MasterPeak: Math.Round(_fanOut.Timeline.LastPeak, 4),
            MasterClipping: _fanOut.MasterEq.IsClipping,
            ActiveMasterEqBands: activeMasterBands,
            AttachedBranchCount: branches.Length,
            NoOutputWarning: sourceRunning && branches.Count(b => b.RendererReady) == 0,
            Source: source,
            Branches: branches
        );
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        StopAllSources();
        _loopback.Dispose();
        _flacSource.Dispose();
        _testSource.Dispose();
        _fanOut.Dispose();
        _devices.Dispose();
    }
}

