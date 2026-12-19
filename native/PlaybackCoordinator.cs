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
    public const string EngineVersion = "2.1.1";
    private readonly object _outputGate = new();
    private readonly Dictionary<string, SpeakerBranchSettings> _desiredOutputs = new(StringComparer.OrdinalIgnoreCase);
    private readonly Timer _recoveryTimer;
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

        // Never stop or initialize WASAPI on an IMMNotificationClient callback.
        // Reconcile the actual live endpoint states on a serialized worker instead.
        _notifications = new EndpointNotificationService(
            onDeviceStateChanged: (_, _) => { },
            onDeviceRemoved: _ => { },
            onDefaultChanged: _ => { });
        _devices.RegisterNotifications(_notifications);
        _recoveryTimer = new Timer(_ => ReconcileOutputs(), null, 1500, 1500);
    }

    private void ReconcileOutputs()
    {
        if (!Monitor.TryEnter(_outputGate)) return;
        try
        {
            if (_disposed) return;
            foreach (var settings in _desiredOutputs.Values.ToArray())
            {
                try { OpenOrRecoverOutput(settings); }
                catch (Exception ex)
                {
                    if (_fanOut.TryGetBranch(settings.EndpointId, out var branch) && branch != null)
                        branch.MarkError(ex.Message);
                }
            }
        }
        finally { Monitor.Exit(_outputGate); }
    }

    private (bool Ok, SpeakerBranchDiagnostics? Branch, string? Error) OpenOrRecoverOutput(SpeakerBranchSettings settings)
    {
        var dev = _devices.TryGetDevice(settings.EndpointId);
        if (dev == null)
        {
            if (_fanOut.TryGetBranch(settings.EndpointId, out var missing) && missing != null &&
                missing.State != SpeakerBranchState.DISCONNECTED)
                missing.MarkDisconnected("Endpoint Windows không còn tồn tại.");
            return (false, null, "Không tìm thấy endpoint âm thanh này trên Windows.");
        }

        try
        {
            if (dev.State != NAudio.CoreAudioApi.DeviceState.Active)
            {
                if (_fanOut.TryGetBranch(settings.EndpointId, out var offline) && offline != null &&
                    offline.State != SpeakerBranchState.DISCONNECTED)
                    offline.MarkDisconnected($"Thiết bị chuyển sang trạng thái {dev.State}.");
                return (false, null, $"Endpoint hiện {dev.State}; tự thử lại khi Active.");
            }

            if (_fanOut.TryGetBranch(settings.EndpointId, out var current) &&
                current != null && current.Sink.IsRunning &&
                current.State != SpeakerBranchState.ERROR && current.State != SpeakerBranchState.DISCONNECTED)
            {
                var existing = current.GetDiagnostics();
                return (true, existing, null);
            }

            var branch = _fanOut.RecoverBranch(settings, () =>
            {
                var sink = new WasapiSpeakerSink(dev!);
                dev = null; // ownership transfers to sink
                return sink;
            });
            var diag = branch.GetDiagnostics();
            return (diag.RendererReady, diag, diag.LastError);
        }
        finally { dev?.Dispose(); }
    }

    public DeviceManager Devices => _devices;
    public AudioFanOutEngine FanOut => _fanOut;

    public (bool Ok, SpeakerBranchDiagnostics? Branch, string? Error) AttachOutput(SpeakerBranchSettings settings)
    {
        lock (_outputGate)
        {
            if (_disposed) return (false, null, "Engine đã đóng.");
            _desiredOutputs[settings.EndpointId] = settings;
            if (_fanOut.TryGetBranch(settings.EndpointId, out var branch) && branch != null)
                branch.UpdateSettings(settings);
            return OpenOrRecoverOutput(settings);
        }
    }

    public bool DetachOutput(string endpointId)
    {
        lock (_outputGate)
        {
            bool removed = _desiredOutputs.Remove(endpointId);
            return _fanOut.DetachBranch(endpointId) || removed;
        }
    }

    public bool UpdateOutput(string endpointId, float? volume, bool? muted, string? channelRole, double? manualDelayMs, double? compensationDelayMs)
    {
        lock (_outputGate)
        {
            if (!_desiredOutputs.TryGetValue(endpointId, out var old)) return false;
            var settings = old with {
                Volume = volume ?? old.Volume,
                Muted = muted ?? old.Muted,
                ChannelRole = channelRole ?? old.ChannelRole,
                ManualDelayMs = manualDelayMs ?? old.ManualDelayMs,
                CompensationDelayMs = compensationDelayMs ?? old.CompensationDelayMs
            };
            _desiredOutputs[endpointId] = settings;
            if (_fanOut.TryGetBranch(endpointId, out var branch) && branch != null)
                branch.UpdateSettings(settings);
            return true;
        }
    }

    public bool UpdateManualDelay(string endpointId, double manualDelayMs, double? compensationDelayMs = null)
        => UpdateOutput(endpointId, null, null, null, manualDelayMs, compensationDelayMs);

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
        _recoveryTimer.Dispose();
        StopAllSources();
        _loopback.Dispose();
        _flacSource.Dispose();
        _testSource.Dispose();
        lock (_outputGate)
        {
            _desiredOutputs.Clear();
            _fanOut.Dispose();
            _devices.Dispose();
        }
    }
}


