using System.Collections.Concurrent;

namespace SyncBeat.Native;

public enum ProbeFilterMode
{
    Music,
    Baseline,
    Verify
}

public enum SpeakerBranchState
{
    INITIALIZING,
    READY,
    STREAMING,
    MUTED,
    DISCONNECTED,
    ERROR
}

public sealed record SpeakerBranchSettings(
    string EndpointId,
    string FriendlyName,
    float Volume = 0.85f,
    bool Muted = false,
    string ChannelRole = "stereo",
    double ManualDelayMs = 0.0,
    double CompensationDelayMs = 0.0
);

public sealed record SpeakerBranchDiagnostics(
    string EndpointId,
    string FriendlyName,
    string State,
    int SampleRateHz,
    int Channels,
    bool RendererReady,
    bool HasSignal,
    long SubmittedFrames,
    long UnderrunSamples,
    long OverrunSamples,
    double BufferFillMs,
    double AppliedDelayMs,
    double DriftPpm,
    double PeakLevel,
    bool IsClipping,
    int ActiveEqBands,
    string? LastError,
    double SamplePeakDbfs = -120.0,
    long LimiterHitCount = 0,
    double TrimDb = 0.0,
    string BassRole = "full-range",
    bool BassFallbackActive = false,
    int ActiveAutoEqBands = 0
);

/// <summary>
/// Abstraction over an audio render endpoint so the exact same Master PCM Fan-Out
/// pipeline drives both real WASAPI hardware endpoints and deterministic in-memory test sinks.
/// </summary>
public interface IAudioOutputSink : IDisposable
{
    string EndpointId { get; }
    int SampleRate { get; }
    int Channels { get; }
    bool IsRunning { get; }
    long SubmittedFrames { get; }
    string? LastError { get; }
    void Start(SpeakerBranchProcessor branch);
    void Stop();
}

/// <summary>
/// Deterministic in-memory audio sink for unit & integration tests (T01, T02, T03, T04, T06).
/// Pulls real frames from its assigned SpeakerBranchProcessor and records exact PCM output.
/// </summary>
public sealed class InMemoryAudioSink : IAudioOutputSink
{
    private readonly List<float> _captured = new();
    private SpeakerBranchProcessor? _branch;

    public InMemoryAudioSink(string endpointId, int sampleRate = 48000, int channels = 2)
    {
        EndpointId = endpointId;
        SampleRate = sampleRate;
        Channels = channels;
    }

    public string EndpointId { get; }
    public int SampleRate { get; }
    public int Channels { get; }
    public bool IsRunning { get; private set; }
    public long SubmittedFrames { get; private set; }
    public string? LastError { get; private set; }

    public IReadOnlyList<float> CapturedSamples => _captured;

    public void Start(SpeakerBranchProcessor branch)
    {
        _branch = branch;
        IsRunning = true;
        LastError = null;
    }

    public int PullFrames(int frameCount)
    {
        if (!IsRunning || _branch == null || frameCount <= 0) return 0;
        var buf = new float[frameCount * 2];
        int readSamples = _branch.ReadOutputBlock(buf);
        int frames = readSamples / 2;
        for (int i = 0; i < readSamples; i++) _captured.Add(buf[i]);
        SubmittedFrames += frames;
        return frames;
    }

    public void Stop() => IsRunning = false;
    public void Dispose() => Stop();
}

// Estimate clock mismatch from frame consumption versus the shared 48 kHz
// producer. Average over packet jitter, then correct slowly without pitch jumps.
public sealed class BufferClockController
{
    public const int Target = 4800;
    private double _smoothed, _integral, _ppm;
    public void Reset() { _smoothed = _integral = _ppm = 0; }
    public double Step(double queuedFrames, double seconds)
    {
        double dt = Math.Clamp(seconds, 0.001, 0.15);
        double error = Math.Clamp(queuedFrames - Target, -2400, 2400);
        _smoothed += (error - _smoothed) * (1 - Math.Exp(-dt / 0.8));
        _integral = Math.Clamp(_integral + _smoothed * dt * 0.18, -450, 450);
        double demand = Math.Clamp(3.5 * _smoothed + _integral, -500, 500);
        _ppm += Math.Clamp(demand - _ppm, -dt * 150, dt * 150);
        return _ppm;
    }
}

/// <summary>
/// Independent per-speaker DSP + buffering branch:
///   Master PCM (48 kHz) -> SPSC RingBuffer -> Resample to branch SR (with optional drift ppm)
///   -> Channel Role matrix -> Per-Speaker 24-band EQ (at branch SR!) -> Smooth Delay (0..1000 ms)
///   -> Smooth Gain/Mute -> True -0.5 dBFS Soft Limiter -> WASAPI Render Endpoint.
/// </summary>
public sealed class SpeakerBranchProcessor : IDisposable
{
    private readonly SpscRingBuffer _ring;
    private double _readPhase;
    private bool _primed;
    private readonly BufferClockController _clock = new();
    private long _starvedSamples;
    private int _resetRequested;
    private readonly ParametricEqProcessor _speakerEq;
    private readonly BranchV3DspProcessor _v3Dsp;
    private readonly SmoothDelayLine _delayLine;
    private readonly IAudioOutputSink _sink;
    private long _outputLimiterHits;

    // Pre-allocated scratch buffer used exclusively by the audio render thread
    private float[] _pullScratch = new float[8192];

    private float _targetVolume = 0.85f;
    private float _currentVolume = 0.85f;
    private volatile bool _muted;
    private volatile string _channelRole = "stereo";
    private double _manualDelayMs;
    private double _compensationDelayMs;
    private double _driftPpm;
    private double _lastPeak;
    private volatile bool _hasSignal;
    private volatile bool _disposed;
    private volatile bool _bypassAutoLayers;
    private volatile bool _suppressMonoFold;
    private volatile string? _runtimeError;
    private volatile SpeakerBranchState _state = SpeakerBranchState.INITIALIZING;

    public SpeakerBranchProcessor(SpeakerBranchSettings settings, IAudioOutputSink sink)
    {
        EndpointId = settings.EndpointId;
        FriendlyName = settings.FriendlyName;
        _sink = sink;
        SampleRate = Math.Max(8000, sink.SampleRate);
        Channels = 2;

        // 2.0 seconds ring buffer at Master 48 kHz so even heavy jitter never drops frames
        _ring = new SpscRingBuffer(MasterTimeline.MasterSampleRate * 2, 2);
        _speakerEq = new ParametricEqProcessor(SampleRate);
        _v3Dsp = new BranchV3DspProcessor(SampleRate);
        _delayLine = new SmoothDelayLine(SampleRate);

        UpdateSettings(settings);
    }

    public string EndpointId { get; }
    public string FriendlyName { get; }
    public int SampleRate { get; }
    public int Channels { get; }
    public IAudioOutputSink Sink => _sink;
    public ParametricEqProcessor Eq => _speakerEq;
    public BranchV3DspProcessor V3Dsp => _v3Dsp;
    public SpscRingBuffer RingBuffer => _ring;
    public SpeakerBranchState State => _state;
    public string ChannelRole => _channelRole;

    public void Start()
    {
        if (_disposed) return;
        try
        {
            _sink.Start(this);
            _runtimeError = _sink.LastError;
            _state = _sink.IsRunning
                ? (_muted ? SpeakerBranchState.MUTED : SpeakerBranchState.READY)
                : SpeakerBranchState.ERROR;
        }
        catch (Exception ex)
        {
            _runtimeError = ex.Message;
            _state = SpeakerBranchState.ERROR;
        }
    }

    public void Stop()
    {
        try
        {
            _sink.Stop();
        }
        catch
        {
            // ignore on shutdown
        }
        _hasSignal = false;
        _lastPeak = 0.0;
        if (_state != SpeakerBranchState.ERROR && _state != SpeakerBranchState.DISCONNECTED)
        {
            _state = SpeakerBranchState.READY;
        }
    }

    public void MarkDisconnected(string reason, bool stopSink = true)
    {
        _runtimeError = reason;
        _state = SpeakerBranchState.DISCONNECTED;
        _hasSignal = false;
        if (stopSink) { try { _sink.Stop(); } catch { /* ignore */ } }
    }

    public void MarkError(string reason)
    {
        _runtimeError = reason;
        _state = SpeakerBranchState.ERROR;
        _hasSignal = false;
    }

    public void UpdateSettings(SpeakerBranchSettings settings)
    {
        Volatile.Write(ref _targetVolume, Math.Clamp(settings.Volume, 0f, 1.5f));
        _muted = settings.Muted;
        _channelRole = (settings.ChannelRole ?? "stereo").ToLowerInvariant();
        Volatile.Write(ref _manualDelayMs, Math.Clamp(settings.ManualDelayMs, 0.0, SmoothDelayLine.MaxDelayMs));
        Volatile.Write(ref _compensationDelayMs, Math.Clamp(settings.CompensationDelayMs, 0.0, SmoothDelayLine.MaxDelayMs));
        _delayLine.SetDelayMs(Volatile.Read(ref _compensationDelayMs) + Volatile.Read(ref _manualDelayMs));

        if (_sink.IsRunning && _state != SpeakerBranchState.ERROR && _state != SpeakerBranchState.DISCONNECTED)
        {
            _state = _muted
                ? SpeakerBranchState.MUTED
                : (_hasSignal ? SpeakerBranchState.STREAMING : SpeakerBranchState.READY);
        }
    }

    public void UpdateDelay(double manualDelayMs, double? compensationDelayMs = null)
    {
        Volatile.Write(ref _manualDelayMs, Math.Clamp(manualDelayMs, 0.0, SmoothDelayLine.MaxDelayMs));
        if (compensationDelayMs.HasValue)
        {
            Volatile.Write(ref _compensationDelayMs, Math.Clamp(compensationDelayMs.Value, 0.0, SmoothDelayLine.MaxDelayMs));
        }
        _delayLine.SetDelayMs(Volatile.Read(ref _compensationDelayMs) + Volatile.Read(ref _manualDelayMs));
    }

    public void ResetStream()
    {
        _ring.Reset();
        Interlocked.Exchange(ref _resetRequested, 1);
    }

    public void SetDriftCorrectionPpm(double ppm)
    {
        Volatile.Write(ref _driftPpm, Math.Clamp(ppm, -500.0, 500.0));
    }

    public void SetProbeBypassState(bool bypassAutoLayers, bool suppressMonoFold)
    {
        _bypassAutoLayers = bypassAutoLayers;
        _suppressMonoFold = suppressMonoFold;
    }

    public void UpdateEq(ParametricEqDto dto, bool snapImmediate = false)
    {
        _speakerEq.UpdateConfig(dto, SampleRate, snapImmediate);
    }

    /// <summary>
    /// Producer side: called by AudioFanOutEngine to push identical Master 48 kHz PCM frames.
    /// Non-blocking, never locks against other speakers.
    /// </summary>
    public void EnqueueMasterPcm(ReadOnlySpan<float> master48kStereo)
    {
        if (_disposed || !_sink.IsRunning) return;
        _ring.Write(master48kStereo);
    }

    /// <summary>
    /// Consumer side: called exclusively by the endpoint's WASAPI render thread (or InMemoryAudioSink).
    /// Zero allocations on steady-state audio callbacks.
    /// </summary>
    public int ReadOutputBlock(Span<float> destinationInterleavedStereo)
    {
        if (_disposed || destinationInterleavedStereo.Length < 2)
        {
            destinationInterleavedStereo.Clear();
            return 0;
        }

        int outFrames = destinationInterleavedStereo.Length / 2;
        double driftPpm = Volatile.Read(ref _driftPpm);

        if (Interlocked.Exchange(ref _resetRequested, 0) != 0)
        {
            _readPhase = 0;
            _primed = false;
            _clock.Reset();
            _delayLine.Clear();
        }

        bool hardware = _sink is WasapiSpeakerSink;
        if (hardware)
        {
            int queued = _ring.AvailableFrames;
            double dt = (double)outFrames / SampleRate;
            // Hard re-anchor only after a stall, never chase a single packet.
            if (queued > BufferClockController.Target + 4800 && outFrames * 48000.0 / SampleRate < 4700)
            {
                _ring.Consume((queued - BufferClockController.Target) * 2);
                _readPhase = 0;
                _clock.Reset();
                queued = _ring.AvailableFrames;
            }
            driftPpm = _primed ? _clock.Step(queued - dt * 24000.0, dt) : 0;
            Volatile.Write(ref _driftPpm, driftPpm);
        }
        double ratio = ((double)MasterTimeline.MasterSampleRate / SampleRate) * (1.0 + driftPpm * 1e-6);
        int neededFrames = Math.Max((int)Math.Floor(_readPhase + (outFrames - 1) * ratio) + 2,
                                    (int)Math.Floor(_readPhase + outFrames * ratio));
        if (hardware && (!_primed || _ring.AvailableFrames < neededFrames))
        {
            if (_primed) Interlocked.Add(ref _starvedSamples, destinationInterleavedStereo.Length);
            _clock.Reset();
            _primed = _ring.AvailableFrames >= Math.Max(neededFrames, BufferClockController.Target);
        }

        if (hardware && !_primed)
        {
            destinationInterleavedStereo.Clear();
        }
        else if (SampleRate == MasterTimeline.MasterSampleRate && Math.Abs(driftPpm) < 1e-6 && _readPhase == 0)
        {
            _ring.Read(destinationInterleavedStereo);
        }
        else
        {
            int need = neededFrames * 2;
            if (_pullScratch.Length < need) _pullScratch = new float[need];
            var input = _pullScratch.AsSpan(0, need);
            int available = _ring.Peek(input) / 2;
            if (available < neededFrames)
            {
                destinationInterleavedStereo.Clear();
            }
            else
            {
                double phase = _readPhase;
                for (int i = 0; i < outFrames; i++)
                {
                    phase = _readPhase + i * ratio;
                    int frame = (int)phase;
                    float frac = (float)(phase - frame);
                    int j = frame * 2;
                    destinationInterleavedStereo[i * 2] = input[j] + (input[j + 2] - input[j]) * frac;
                    destinationInterleavedStereo[i * 2 + 1] = input[j + 1] + (input[j + 3] - input[j + 1]) * frac;

                }
                phase = _readPhase + outFrames * ratio;
                int consumed = (int)phase;
                _ring.Consume(consumed * 2);
                _readPhase = phase - consumed;
            }
        }

        // 1. Channel role routing (Left / Right / Stereo) + optional headroom-safe mono bass fold (suppressed on dual-mono calibration probes)
        if (_suppressMonoFold)
        {
            if (_channelRole == "left")
            {
                for (int i = 0; i + 1 < destinationInterleavedStereo.Length; i += 2)
                    destinationInterleavedStereo[i + 1] = destinationInterleavedStereo[i];
            }
            else if (_channelRole == "right")
            {
                for (int i = 0; i + 1 < destinationInterleavedStereo.Length; i += 2)
                    destinationInterleavedStereo[i] = destinationInterleavedStereo[i + 1];
            }
        }
        else
        {
            _v3Dsp.ApplyChannelRoleWithOptionalBassFold(destinationInterleavedStereo, _channelRole);
        }

        // 2. Per-speaker manual 24-band Parametric EQ (at this speaker's exact sample rate!)
        _speakerEq.ProcessInterleavedStereo(destinationInterleavedStereo);

        // 3. Per-speaker v3 DSP layers (Relative Trim dB -> Bass Cut Shelf/HPF -> Auto EQ <= 6 bands)
        // Strictly bypassed during Baseline probe so calibration never stacks prior automatic filters;
        // strictly ACTIVE during Verify probe and Music so verification genuinely audits the new DSP!
        if (!_bypassAutoLayers)
        {
            _v3Dsp.ProcessInPlace(destinationInterleavedStereo);
        }

        // 4. Smooth per-speaker delay line (0..1000 ms, click-free slewing)
        _delayLine.ProcessInPlace(destinationInterleavedStereo);

        // 5. Smooth volume + mute + real peak/signal detection + -0.5 dBFS soft limiter
        float targetGain = _muted ? 0f : Volatile.Read(ref _targetVolume);
        double peak = 0.0;
        long hits = 0;
        for (int i = 0; i + 1 < destinationInterleavedStereo.Length; i += 2)
        {
            _currentVolume += (targetGain - _currentVolume) * 0.008f;
            double preL = destinationInterleavedStereo[i] * _currentVolume;
            double preR = destinationInterleavedStereo[i + 1] * _currentVolume;
            if (Math.Abs(preL) > 0.86 || Math.Abs(preR) > 0.86) hits++;
            double l = ParametricEqProcessor.SoftLimit(preL);
            double r = ParametricEqProcessor.SoftLimit(preR);
            destinationInterleavedStereo[i] = (float)l;
            destinationInterleavedStereo[i + 1] = (float)r;

            double absL = Math.Abs(l);
            double absR = Math.Abs(r);
            if (absL > peak) peak = absL;
            if (absR > peak) peak = absR;
        }
        if (hits > 0) Interlocked.Add(ref _outputLimiterHits, hits);

        Volatile.Write(ref _lastPeak, peak);
        bool signalNow = peak > 0.003;
        _hasSignal = signalNow;

        if (_state != SpeakerBranchState.ERROR && _state != SpeakerBranchState.DISCONNECTED)
        {
            _state = _muted
                ? SpeakerBranchState.MUTED
                : (signalNow && _sink.IsRunning ? SpeakerBranchState.STREAMING : SpeakerBranchState.READY);
        }

        return destinationInterleavedStereo.Length;
    }

    public SpeakerBranchDiagnostics GetDiagnostics()
    {
        var cfg = _speakerEq.CurrentConfig;
        int activeBands = cfg.Bypass ? 0 : (cfg.Bands?.Count(b => b.Enabled) ?? 0);
        double peak = Volatile.Read(ref _lastPeak);
        double peakDbfs = peak > 1e-6 ? Math.Round(20.0 * Math.Log10(peak), 1) : -120.0;
        return new SpeakerBranchDiagnostics(
            EndpointId: EndpointId,
            FriendlyName: FriendlyName,
            State: _state.ToString(),
            SampleRateHz: SampleRate,
            Channels: Channels,
            RendererReady: _sink.IsRunning,
            HasSignal: _hasSignal,
            SubmittedFrames: _sink.SubmittedFrames,
            UnderrunSamples: _ring.UnderrunSamples + Interlocked.Read(ref _starvedSamples),
            OverrunSamples: _ring.OverrunSamples,
            BufferFillMs: Math.Round(_ring.FillMs(MasterTimeline.MasterSampleRate), 1),
            AppliedDelayMs: Math.Round(_delayLine.TargetDelayMs, 1),
            DriftPpm: Math.Round(Volatile.Read(ref _driftPpm), 1),
            PeakLevel: Math.Round(peak, 4),
            IsClipping: _speakerEq.IsClipping,
            ActiveEqBands: activeBands,
            LastError: _runtimeError ?? _sink.LastError,
            SamplePeakDbfs: peakDbfs,
            LimiterHitCount: Interlocked.Read(ref _outputLimiterHits) + _speakerEq.LimiterHitCount + _v3Dsp.LimiterHitCount,
            TrimDb: Math.Round(_v3Dsp.AppliedTrimDb, 2),
            BassRole: _v3Dsp.BassRole,
            BassFallbackActive: _v3Dsp.BassFallbackActive,
            ActiveAutoEqBands: _v3Dsp.ActiveAutoEqBands
        );
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        Stop();
        _sink.Dispose();
    }
}

/// <summary>
/// Single-Source Master PCM Fan-Out Engine:
/// Accepts PCM from ONE active source at a time, converts once to Master 48 kHz stereo float32,
/// runs Master 24-band Parametric EQ + Master Volume, and fans out identical timestamped frames
/// non-destructively to all attached SpeakerBranchProcessors.
/// </summary>
public sealed class AudioFanOutEngine : IDisposable
{
    private readonly ConcurrentDictionary<string, SpeakerBranchProcessor> _branches = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, ParametricEqDto> _savedSpeakerEqs = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, SpeakerV3LayerDto> _savedSpeakerV3 = new(StringComparer.OrdinalIgnoreCase);
    private readonly StereoResampler _inputResampler = new();
    private float[] _probe = new float[8192];
    private float[] _masterScratch = new float[16384];
    private float _masterVolume = 0.85f;
    private float _currentMasterVolume = 0.85f;
    private volatile bool _masterMuted;
    private MasterV3LayerDto _masterV3 = new();
    private long _v3Revision;
    private volatile ProbeFilterMode _probeFilterMode = ProbeFilterMode.Music;

    public MasterTimeline Timeline { get; } = new();
    public ParametricEqProcessor MasterEq { get; } = new(MasterTimeline.MasterSampleRate);
    public ParametricEqProcessor RoomEq { get; } = new(MasterTimeline.MasterSampleRate);
    public long ActiveV3Revision => Interlocked.Read(ref _v3Revision);
    public ProbeFilterMode CurrentProbeFilterMode => _probeFilterMode;
    public bool BassFallbackActive => _branches.Values.Any(b => b.V3Dsp.BassFallbackActive);

    public void SetProbeFilterMode(ProbeFilterMode mode)
    {
        _probeFilterMode = mode;
        bool bypassAuto = mode == ProbeFilterMode.Baseline;
        bool suppressFold = mode != ProbeFilterMode.Music;
        foreach (var branch in _branches.Values)
        {
            branch.SetProbeBypassState(bypassAuto, suppressFold);
        }
    }

    public IReadOnlyCollection<SpeakerBranchProcessor> Branches => _branches.Values.ToArray();

    public void ApplyV3Snapshot(MasterV3LayerDto master, IReadOnlyDictionary<string, SpeakerV3LayerDto>? speakers, bool snapImmediate = false, bool preserveRevision = false)
    {
        long nextRev = preserveRevision
            ? master.Revision
            : (master.Revision > 0 ? master.Revision : Interlocked.Increment(ref _v3Revision));
        Interlocked.Exchange(ref _v3Revision, nextRev);
        var updatedMaster = master with { Revision = nextRev };
        Volatile.Write(ref _masterV3, updatedMaster);

        var roomDto = updatedMaster.RoomEq ?? new ParametricEqDto([], 0, true, "flat");
        var cappedRoom = roomDto with {
            Bands = (roomDto.Bands ?? []).Take(4).ToArray(),
            Bypass = updatedMaster.RoomEqBypass || roomDto.Bypass
        };
        RoomEq.UpdateConfig(cappedRoom, MasterTimeline.MasterSampleRate, snapImmediate);

        if (preserveRevision)
        {
            _savedSpeakerV3.Clear();
            foreach (var br in _branches.Values)
            {
                if (speakers != null && speakers.TryGetValue(br.EndpointId, out var restored))
                {
                    _savedSpeakerV3[br.EndpointId] = restored;
                    br.V3Dsp.UpdateSpeakerLayers(restored, snapImmediate);
                }
                else
                {
                    br.V3Dsp.UpdateSpeakerLayers(new SpeakerV3LayerDto(), snapImmediate);
                }
            }
        }
        else if (speakers != null)
        {
            foreach (var kv in speakers)
            {
                _savedSpeakerV3[kv.Key] = kv.Value;
                if (_branches.TryGetValue(kv.Key, out var br))
                    br.V3Dsp.UpdateSpeakerLayers(kv.Value, snapImmediate);
            }
        }
        ReconcileBassRoles(snapImmediate);
    }

    public void ResetV3Dsp(bool snapImmediate = false)
    {
        _savedSpeakerV3.Clear();
        ApplyV3Snapshot(new MasterV3LayerDto(null, true, new BassAllocationDto("full-range"), 0), new Dictionary<string, SpeakerV3LayerDto>(), snapImmediate);
        foreach (var br in _branches.Values)
            br.V3Dsp.UpdateSpeakerLayers(new SpeakerV3LayerDto(), snapImmediate);
    }

    public DspV3SnapshotDto CaptureV3Snapshot()
    {
        return new DspV3SnapshotDto(
            Revision: ActiveV3Revision,
            Master: Volatile.Read(ref _masterV3),
            Speakers: new Dictionary<string, SpeakerV3LayerDto>(_savedSpeakerV3, StringComparer.OrdinalIgnoreCase),
            BassFallbackActive: BassFallbackActive
        );
    }

    /// <summary>
    /// Ensures bass allocation stays safe during hot-unplug/reconnect: if the designated
    /// bass owner goes offline, all remaining speakers smoothly fall back to full-range.
    /// </summary>
    public void ReconcileBassRoles(bool snapImmediate = false)
    {
        var plan = Volatile.Read(ref _masterV3).BassPlan;
        bool ownerOnline = false;
        if (plan != null && !string.IsNullOrWhiteSpace(plan.BassOwnerEndpointId) &&
            _branches.TryGetValue(plan.BassOwnerEndpointId, out var owner))
        {
            ownerOnline = owner.Sink.IsRunning &&
                          owner.State != SpeakerBranchState.DISCONNECTED &&
                          owner.State != SpeakerBranchState.ERROR;
        }
        bool channelSplit = _branches.Values.Any(b => b.ChannelRole == "left" || b.ChannelRole == "right");
        foreach (var branch in _branches.Values)
        {
            branch.V3Dsp.UpdateBassRole(branch.EndpointId, plan, ownerOnline, channelSplit, snapImmediate);
        }
    }

    public void SetMasterVolume(float volume, bool muted)
    {
        Volatile.Write(ref _masterVolume, Math.Clamp(volume, 0f, 1.25f));
        _masterMuted = muted;
    }

    public void UpdateMasterEq(ParametricEqDto dto, bool snapImmediate = false)
    {
        MasterEq.UpdateConfig(dto, MasterTimeline.MasterSampleRate, snapImmediate);
    }

    public void UpdateSpeakerEq(string endpointId, ParametricEqDto dto, bool snapImmediate = false)
    {
        _savedSpeakerEqs[endpointId] = dto;
        if (_branches.TryGetValue(endpointId, out var branch))
        {
            branch.UpdateEq(dto, snapImmediate);
        }
    }

    // Called by the serialized output lifecycle worker. Healthy outputs are never
    // restarted; a failed output alone is replaced, retaining its saved EQ.
    public SpeakerBranchProcessor RecoverBranch(SpeakerBranchSettings settings, Func<IAudioOutputSink> createSink)
    {
        if (_branches.TryGetValue(settings.EndpointId, out var existing) &&
            existing.Sink.IsRunning && existing.State != SpeakerBranchState.DISCONNECTED &&
            existing.State != SpeakerBranchState.ERROR)
            return existing;
        return AttachBranch(settings, createSink());
    }

    public SpeakerBranchProcessor AttachBranch(SpeakerBranchSettings settings, IAudioOutputSink sink)
    {
        DetachBranch(settings.EndpointId);
        var branch = new SpeakerBranchProcessor(settings, sink);
        if (_savedSpeakerEqs.TryGetValue(settings.EndpointId, out var savedEq))
        {
            branch.UpdateEq(savedEq);
        }
        if (_savedSpeakerV3.TryGetValue(settings.EndpointId, out var savedV3))
        {
            branch.V3Dsp.UpdateSpeakerLayers(savedV3);
        }
        branch.SetProbeBypassState(_probeFilterMode == ProbeFilterMode.Baseline, _probeFilterMode != ProbeFilterMode.Music);
        _branches[settings.EndpointId] = branch;
        branch.Start();
        ReconcileBassRoles();
        return branch;
    }

    public bool DetachBranch(string endpointId)
    {
        if (_branches.TryRemove(endpointId, out var existing))
        {
            existing.Dispose();
            ReconcileBassRoles();
            return true;
        }
        return false;
    }

    public bool TryGetBranch(string endpointId, out SpeakerBranchProcessor? branch) =>
        _branches.TryGetValue(endpointId, out branch);

    public void ResetForNewSource()
    {
        Timeline.StartNewStream();
        _inputResampler.Reset();
        foreach (var branch in _branches.Values)
        {
            branch.ResetStream();
        }
    }

    /// <summary>
    /// Single entry point for Master PCM from the active source (FLAC / WAV / Process Loopback / Test Tone).
    /// Converts to 48 kHz stereo float32 once, applies Master EQ + Master Gain, and fans out
    /// identical samples to every independent speaker ring buffer.
    /// </summary>
    public void PushMasterPcm(ReadOnlySpan<float> interleavedStereo, int sourceSampleRate, string? onlyEndpointId = null, bool phone = false, string? partnerEndpointId = null)
    {
        if (interleavedStereo.Length < 2) return;

        Span<float> working;
        if (sourceSampleRate == MasterTimeline.MasterSampleRate)
        {
            if (_masterScratch.Length < interleavedStereo.Length)
            {
                _masterScratch = new float[interleavedStereo.Length];
            }
            working = _masterScratch.AsSpan(0, interleavedStereo.Length);
            interleavedStereo.CopyTo(working);
        }
        else
        {
            int estOutSamples = (int)Math.Ceiling(interleavedStereo.Length * ((double)MasterTimeline.MasterSampleRate / Math.Max(8000, sourceSampleRate))) + 16;
            if (_masterScratch.Length < estOutSamples)
            {
                _masterScratch = new float[estOutSamples];
            }
            int produced = _inputResampler.Resample(
                interleavedStereo,
                sourceSampleRate,
                MasterTimeline.MasterSampleRate,
                _masterScratch.AsSpan(0, estOutSamples));
            if (produced < 2) return;
            working = _masterScratch.AsSpan(0, produced);
        }

        // v3.1 Probe Filter Routing:
        // - Baseline probe: runs user MasterEq only, strictly skips RoomEq (and branch skips Trim/Bass/AutoEQ).
        // - Verify probe & Music: runs BOTH MasterEq AND RoomEq (and branch runs Trim/Bass/AutoEQ/Delay) so
        //   verification acoustically validates the exact new room configuration in real PCM!
        if (!phone)
        {
            MasterEq.ProcessInterleavedStereo(working);
            RoomEq.ProcessInterleavedStereo(working);
        }
        else if (_probeFilterMode == ProbeFilterMode.Verify)
        {
            MasterEq.ProcessInterleavedStereo(working);
            RoomEq.ProcessInterleavedStereo(working);
        }
        else if (_probeFilterMode == ProbeFilterMode.Baseline)
        {
            MasterEq.ProcessInterleavedStereo(working);
        }

        // Apply smooth Master Volume / Mute
        float targetVol = _masterMuted ? 0f : Volatile.Read(ref _masterVolume);
        for (int i = 0; i + 1 < working.Length; i += 2)
        {
            _currentMasterVolume += (targetVol - _currentMasterVolume) * 0.008f;
            working[i] *= _currentMasterVolume;
            working[i + 1] *= _currentMasterVolume;
        }

        // Advance monotonic Master Timeline and measure real RMS/Peak
        Timeline.Advance(working);

        // Ensure probe scratch buffer can hold arbitrary block lengths safely (fixes v2.3 1920-float overflow bug).
        if (phone && _probe.Length < working.Length)
        {
            _probe = new float[working.Length];
        }

        // Fan-out identical PCM block to every speaker branch independently
        foreach (var branch in _branches.Values)
        {
            if (phone)
            {
                if (_branches.Count != 2 || string.IsNullOrWhiteSpace(onlyEndpointId) || !_branches.ContainsKey(onlyEndpointId)) continue;
                bool isA = string.Equals(branch.EndpointId, onlyEndpointId, StringComparison.OrdinalIgnoreCase);
                bool isB = !string.IsNullOrWhiteSpace(partnerEndpointId)
                    ? string.Equals(branch.EndpointId, partnerEndpointId, StringComparison.OrdinalIgnoreCase)
                    : !isA;
                if (!isA && !isB) continue;
                int side = isA ? 0 : 1;
                for (int i = 0; i + 1 < working.Length; i += 2)
                {
                    float v = working[i + side];
                    _probe[i] = v;
                    _probe[i + 1] = v;
                }
                branch.EnqueueMasterPcm(_probe.AsSpan(0, working.Length));
            }
            else if (onlyEndpointId == null || string.Equals(branch.EndpointId, onlyEndpointId, StringComparison.OrdinalIgnoreCase))
            {
                branch.EnqueueMasterPcm(working);
            }
        }
    }

    public SpeakerBranchDiagnostics[] GetBranchDiagnostics() =>
        _branches.Values.Select(b => b.GetDiagnostics()).ToArray();

    public void Dispose()
    {
        foreach (var id in _branches.Keys.ToArray())
        {
            DetachBranch(id);
        }
    }
}


