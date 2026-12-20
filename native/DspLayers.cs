namespace SyncBeat.Native;

/// <summary>
/// SYNCBEAT 3D v3.0 immutable DSP layer configuration records.
/// Keeps manual user EQ completely separate from calibration trim, bass allocation,
/// per-speaker Auto EQ, and shared Room Correction so every layer can be bypassed,
/// rolled back, and recomputed at the exact branch sample rate without overwriting user EQ.
/// </summary>
public sealed record BassAllocationDto(
    string Mode = "full-range",            // "full-range" | "sony-bass" | "custom"
    string? BassOwnerEndpointId = null,    // Immutable Windows endpoint ID holding bass role
    double CutoffHz = 110.0,               // 60..220 Hz candidate cutoff
    double ShelfCutDb = -4.0,              // -12..0 dB reduction on non-bass partner speaker
    string FilterType = "lowshelf",        // "lowshelf" | "lowcut" (HPF)
    bool MonoBassFold = false,             // Fold opposite-channel bass to owner when L/R split
    bool Bypass = false
);

public sealed record SpeakerV3LayerDto(
    double TrimDb = 0.0,                   // -12..0 dB attenuation-only relative level trim
    bool TrimBypass = false,
    ParametricEqDto? AutoEq = null,        // Max 6 bands computed at branch sample rate
    bool AutoEqBypass = false
);

public sealed record MasterV3LayerDto(
    ParametricEqDto? RoomEq = null,        // Max 4 shared room-correction bands @ 48 kHz
    bool RoomEqBypass = false,
    BassAllocationDto? BassPlan = null,
    long Revision = 0
);

public sealed record DspV3SnapshotDto(
    long Revision,
    MasterV3LayerDto Master,
    Dictionary<string, SpeakerV3LayerDto> Speakers,
    bool BassFallbackActive
);

/// <summary>
/// Allocation-free per-branch v3 DSP processor:
///   Trim Gain (smoothed linear) -> Optional Bass Allocation Shelf/HPF -> Auto EQ (<= 6 bands)
/// Runs on the render thread with zero locks and zero heap allocations per block.
/// </summary>
public sealed class BranchV3DspProcessor
{
    public const int MaxAutoEqBands = 6;
    private readonly int _sampleRate;
    private readonly ParametricEqProcessor _autoEq;
    private readonly StereoBiquadFilter _bassCutFilter = new();
    private readonly StereoBiquadFilter _monoBassLpf = new();

    private double _targetTrimGain = 1.0;
    private double _currentTrimGain = 1.0;
    private double _targetTrimDb;
    private bool _trimBypass;
    private bool _autoEqBypass;
    private double _targetBassWet;
    private double _currentBassWet;
    private volatile bool _bassFallbackActive;
    private volatile string _bassRole = "full-range";

    private sealed record PendingBassUpdate(bool Active, bool Fallback, string Role, double CutoffHz, double ShelfCutDb, string FilterType, bool Snap);
    private PendingBassUpdate? _pendingBass;
    private double _monoFoldCutoffHz = 110.0;
    private double _lastMonoFoldCutoffHz = -1.0;
    private volatile bool _monoFoldActive;

    public BranchV3DspProcessor(int sampleRate)
    {
        _sampleRate = Math.Max(8000, sampleRate);
        _autoEq = new ParametricEqProcessor(_sampleRate);
    }

    public int SampleRate => _sampleRate;
    public double AppliedTrimDb => _trimBypass ? 0.0 : Volatile.Read(ref _targetTrimDb);
    public string BassRole => _bassRole;
    public bool BassFallbackActive => _bassFallbackActive;
    public int ActiveAutoEqBands
    {
        get
        {
            if (_autoEqBypass) return 0;
            var cfg = _autoEq.CurrentConfig;
            return cfg.Bypass ? 0 : (cfg.Bands?.Count(b => b.Enabled) ?? 0);
        }
    }
    public long LimiterHitCount => _autoEq.LimiterHitCount;
    public double SamplePeakDbfs => _autoEq.SamplePeakDbfs;

    public void UpdateSpeakerLayers(SpeakerV3LayerDto dto, bool snapImmediate = false)
    {
        double clampedDb = Math.Clamp(dto.TrimDb, -12.0, 0.0);
        _trimBypass = dto.TrimBypass;
        Volatile.Write(ref _targetTrimDb, clampedDb);
        double gain = dto.TrimBypass ? 1.0 : Math.Pow(10.0, clampedDb / 20.0);
        Volatile.Write(ref _targetTrimGain, gain);
        if (snapImmediate) _currentTrimGain = gain;

        _autoEqBypass = dto.AutoEqBypass;
        var autoDto = dto.AutoEq ?? new ParametricEqDto([], 0, true, "flat");
        // Strictly cap Auto EQ to 6 bands and enforce bypass flag
        var cappedBands = (autoDto.Bands ?? []).Take(MaxAutoEqBands).ToArray();
        var finalDto = autoDto with { Bands = cappedBands, Bypass = dto.AutoEqBypass || autoDto.Bypass };
        _autoEq.UpdateConfig(finalDto, _sampleRate, snapImmediate);
    }

    public void UpdateBassRole(string endpointId, BassAllocationDto? plan, bool ownerOnline, bool channelSplit, bool snapImmediate = false)
    {
        if (plan == null || plan.Bypass || string.Equals(plan.Mode, "full-range", StringComparison.OrdinalIgnoreCase) || string.IsNullOrWhiteSpace(plan.BassOwnerEndpointId))
        {
            _monoFoldActive = false;
            Interlocked.Exchange(ref _pendingBass, new PendingBassUpdate(false, false, "full-range", 110.0, 0.0, "lowshelf", snapImmediate));
            return;
        }

        bool isOwner = string.Equals(endpointId, plan.BassOwnerEndpointId, StringComparison.OrdinalIgnoreCase);
        if (isOwner)
        {
            double fc = Math.Clamp(plan.CutoffHz, 60.0, 220.0);
            _monoFoldCutoffHz = fc;
            _monoFoldActive = plan.MonoBassFold && channelSplit;
            Interlocked.Exchange(ref _pendingBass, new PendingBassUpdate(false, false, "owner", fc, 0.0, "lowshelf", snapImmediate));
        }
        else if (!ownerOnline)
        {
            // Hot-unplug fallback: bass owner dropped, smoothly restore partner speaker to full-range!
            _monoFoldActive = false;
            Interlocked.Exchange(ref _pendingBass, new PendingBassUpdate(false, true, "fallback", 110.0, 0.0, "lowshelf", snapImmediate));
        }
        else
        {
            _monoFoldActive = false;
            double fc = Math.Clamp(plan.CutoffHz, 60.0, 220.0);
            double cutDb = Math.Clamp(plan.ShelfCutDb, -12.0, 0.0);
            string filterType = string.Equals(plan.FilterType, "lowcut", StringComparison.OrdinalIgnoreCase) ? "lowcut" : "lowshelf";
            Interlocked.Exchange(ref _pendingBass, new PendingBassUpdate(true, false, "cut", fc, cutDb, filterType, snapImmediate));
        }
    }

    /// <summary>
    /// Optional mono bass fold when L/R channel roles are split: extracts bass below CutoffHz from the
    /// opposite channel and sums with safe 0.5 headroom scaling (never double-boosts existing channel bass).
    /// </summary>
    public void ApplyChannelRoleWithOptionalBassFold(Span<float> interleavedStereo, string role)
    {
        if (!_monoFoldActive || (role != "left" && role != "right"))
        {
            if (role == "left")
            {
                for (int i = 0; i + 1 < interleavedStereo.Length; i += 2)
                    interleavedStereo[i + 1] = interleavedStereo[i];
            }
            else if (role == "right")
            {
                for (int i = 0; i + 1 < interleavedStereo.Length; i += 2)
                    interleavedStereo[i] = interleavedStereo[i + 1];
            }
            return;
        }

        double cutoff = Volatile.Read(ref _monoFoldCutoffHz);
        if (Math.Abs(cutoff - _lastMonoFoldCutoffHz) > 0.01)
        {
            _monoBassLpf.Configure(EqFilterKind.HighCut, cutoff, 0.0, 0.7071, _sampleRate, snapImmediate: _lastMonoFoldCutoffHz < 0);
            _lastMonoFoldCutoffHz = cutoff;
        }
        for (int i = 0; i + 1 < interleavedStereo.Length; i += 2)
        {
            double l = float.IsFinite(interleavedStereo[i]) ? interleavedStereo[i] : 0.0;
            double r = float.IsFinite(interleavedStereo[i + 1]) ? interleavedStereo[i + 1] : 0.0;
            double oppL = role == "left" ? r : l;
            double oppR = oppL;
            _monoBassLpf.ProcessStereo(ref oppL, ref oppR);
            // Headroom-safe fold: keep primary channel + 0.5x opposite bass only when below cutoff
            double primary = role == "left" ? l : r;
            double folded = Math.Clamp(primary + oppL * 0.5, -1.0, 1.0);
            interleavedStereo[i] = (float)folded;
            interleavedStereo[i + 1] = (float)folded;
        }
    }

    public void ProcessInPlace(Span<float> interleavedStereo)
    {
        var pending = Interlocked.Exchange(ref _pendingBass, null);
        if (pending != null)
        {
            _bassFallbackActive = pending.Fallback;
            _bassRole = pending.Role;
            if (pending.Active)
            {
                var kind = pending.FilterType == "lowcut" ? EqFilterKind.LowCut : EqFilterKind.LowShelf;
                _bassCutFilter.Configure(kind, pending.CutoffHz, pending.ShelfCutDb, 0.7071, _sampleRate, pending.Snap);
                _targetBassWet = 1.0;
            }
            else
            {
                _targetBassWet = 0.0;
            }
            if (pending.Snap) _currentBassWet = _targetBassWet;
        }

        double targetGain = Volatile.Read(ref _targetTrimGain);
        for (int i = 0; i + 1 < interleavedStereo.Length; i += 2)
        {
            // Smooth relative level trim (independent of user volume slider)
            _currentTrimGain += (targetGain - _currentTrimGain) * 0.006;
            _currentBassWet += (_targetBassWet - _currentBassWet) * 0.004;

            double dryL = interleavedStereo[i] * _currentTrimGain;
            double dryR = interleavedStereo[i + 1] * _currentTrimGain;

            if (_currentBassWet > 1e-4 && _bassCutFilter.Enabled)
            {
                double wetL = dryL;
                double wetR = dryR;
                _bassCutFilter.ProcessStereo(ref wetL, ref wetR);
                dryL = dryL * (1.0 - _currentBassWet) + wetL * _currentBassWet;
                dryR = dryR * (1.0 - _currentBassWet) + wetR * _currentBassWet;
            }

            interleavedStereo[i] = (float)dryL;
            interleavedStereo[i + 1] = (float)dryR;
        }

        // Per-speaker Auto EQ (<= 6 bands, already respects bypass + soft limit)
        _autoEq.ProcessInterleavedStereo(interleavedStereo);
    }

    public void ResetTelemetry() => _autoEq.ResetTelemetry();
}
