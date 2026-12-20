using System.Runtime.CompilerServices;

namespace SyncBeat.Native;

public enum EqFilterKind
{
    Bell,
    LowShelf,
    HighShelf,
    LowCut,
    HighCut,
    Notch,
    BandPass
}

public sealed record EqBandDto(
    string Id,
    string Type,
    double Frequency,
    double GainDb,
    double Q,
    bool Enabled
);

public sealed record ParametricEqDto(
    EqBandDto[] Bands,
    double PreampDb,
    bool Bypass,
    string PresetId
);

public readonly record struct BiquadCoefficients(
    double B0,
    double B1,
    double B2,
    double A1,
    double A2
);

/// <summary>
/// Allocation-free stereo Direct Form II Transposed Biquad IIR Filter with
/// per-sample coefficient smoothing, denormal suppression, and NaN/Inf recovery.
/// Implements W3C / Robert Bristow-Johnson Audio EQ Cookbook equations.
/// </summary>
public sealed class StereoBiquadFilter
{
    // Active smoothed coefficients
    private double _b0 = 1, _b1, _b2, _a1, _a2;
    // Target coefficients
    private double _tb0 = 1, _tb1, _tb2, _ta1, _ta2;
    // Delay states (Left / Right)
    private double _z1L, _z2L, _z1R, _z2R;

    private const double SmoothCoeff = 0.008;
    private const double DenormalFloor = 1e-24;

    public bool Enabled { get; set; }

    public static BiquadCoefficients ComputeCoefficients(
        EqFilterKind kind,
        double frequency,
        double gainDb,
        double q,
        int sampleRate)
    {
        int sr = Math.Max(8000, sampleRate);
        double nyquist = Math.Max(1000.0, sr * 0.495);
        double f0 = Math.Clamp(frequency, 10.0, nyquist);
        double clampedQ = Math.Clamp(q, 0.1, 18.0);
        double w0 = 2.0 * Math.PI * f0 / sr;
        double cosW0 = Math.Cos(w0);
        double sinW0 = Math.Sin(w0);
        double A = Math.Pow(10.0, Math.Clamp(gainDb, -24.0, 24.0) / 40.0);

        double b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;

        switch (kind)
        {
            case EqFilterKind.Bell:
            {
                double alpha = sinW0 / (2.0 * clampedQ);
                b0 = 1.0 + alpha * A;
                b1 = -2.0 * cosW0;
                b2 = 1.0 - alpha * A;
                a0 = 1.0 + alpha / A;
                a1 = -2.0 * cosW0;
                a2 = 1.0 - alpha / A;
                break;
            }
            case EqFilterKind.LowShelf:
            {
                // Standard S = 1 shelf slope matching Web Audio BiquadFilterNode lowshelf
                double alpha = (sinW0 / 2.0) * Math.Sqrt(2.0);
                double twoSqrtAAlpha = 2.0 * Math.Sqrt(A) * alpha;
                b0 = A * ((A + 1.0) - (A - 1.0) * cosW0 + twoSqrtAAlpha);
                b1 = 2.0 * A * ((A - 1.0) - (A + 1.0) * cosW0);
                b2 = A * ((A + 1.0) - (A - 1.0) * cosW0 - twoSqrtAAlpha);
                a0 = (A + 1.0) + (A - 1.0) * cosW0 + twoSqrtAAlpha;
                a1 = -2.0 * ((A - 1.0) + (A + 1.0) * cosW0);
                a2 = (A + 1.0) + (A - 1.0) * cosW0 - twoSqrtAAlpha;
                break;
            }
            case EqFilterKind.HighShelf:
            {
                double alpha = (sinW0 / 2.0) * Math.Sqrt(2.0);
                double twoSqrtAAlpha = 2.0 * Math.Sqrt(A) * alpha;
                b0 = A * ((A + 1.0) + (A - 1.0) * cosW0 + twoSqrtAAlpha);
                b1 = -2.0 * A * ((A - 1.0) + (A + 1.0) * cosW0);
                b2 = A * ((A + 1.0) + (A - 1.0) * cosW0 - twoSqrtAAlpha);
                a0 = (A + 1.0) - (A - 1.0) * cosW0 + twoSqrtAAlpha;
                a1 = 2.0 * ((A - 1.0) - (A + 1.0) * cosW0);
                a2 = (A + 1.0) - (A - 1.0) * cosW0 - twoSqrtAAlpha;
                break;
            }
            case EqFilterKind.LowCut:
            {
                // LowCut == High-Pass Filter (cuts frequencies below f0)
                double alpha = sinW0 / (2.0 * clampedQ);
                b0 = (1.0 + cosW0) / 2.0;
                b1 = -(1.0 + cosW0);
                b2 = (1.0 + cosW0) / 2.0;
                a0 = 1.0 + alpha;
                a1 = -2.0 * cosW0;
                a2 = 1.0 - alpha;
                break;
            }
            case EqFilterKind.HighCut:
            {
                // HighCut == Low-Pass Filter (cuts frequencies above f0)
                double alpha = sinW0 / (2.0 * clampedQ);
                b0 = (1.0 - cosW0) / 2.0;
                b1 = 1.0 - cosW0;
                b2 = (1.0 - cosW0) / 2.0;
                a0 = 1.0 + alpha;
                a1 = -2.0 * cosW0;
                a2 = 1.0 - alpha;
                break;
            }
            case EqFilterKind.Notch:
            {
                double alpha = sinW0 / (2.0 * clampedQ);
                b0 = 1.0;
                b1 = -2.0 * cosW0;
                b2 = 1.0;
                a0 = 1.0 + alpha;
                a1 = -2.0 * cosW0;
                a2 = 1.0 - alpha;
                break;
            }
            case EqFilterKind.BandPass:
            {
                double alpha = sinW0 / (2.0 * clampedQ);
                b0 = alpha;
                b1 = 0.0;
                b2 = -alpha;
                a0 = 1.0 + alpha;
                a1 = -2.0 * cosW0;
                a2 = 1.0 - alpha;
                break;
            }
        }

        if (Math.Abs(a0) < 1e-12 || !double.IsFinite(a0))
        {
            return new BiquadCoefficients(1, 0, 0, 0, 0);
        }

        return new BiquadCoefficients(b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0);
    }

    /// <summary>
    /// Exact digital magnitude response (dB) at freqHz using half-angle formulation.
    /// Matches src/audio/parametricEq.ts and Web Audio BiquadFilterNode.getFrequencyResponse.
    /// </summary>
    public static double EvaluateMagnitudeDb(BiquadCoefficients c, double freqHz, int sampleRate)
    {
        double omega = 2.0 * Math.PI * freqHz / Math.Max(8000, sampleRate);
        double sinHalf = Math.Sin(omega / 2.0);
        double phi = sinHalf * sinHalf;

        double numSum = c.B0 + c.B1 + c.B2;
        double denSum = 1.0 + c.A1 + c.A2;

        double numSq =
            numSum * numSum -
            4.0 * (c.B0 * c.B1 + 4.0 * c.B0 * c.B2 + c.B1 * c.B2) * phi +
            16.0 * c.B0 * c.B2 * phi * phi;
        double denSq =
            denSum * denSum -
            4.0 * (c.A1 + 4.0 * c.A2 + c.A1 * c.A2) * phi +
            16.0 * c.A2 * phi * phi;

        double magSq = Math.Max(1e-12, numSq) / Math.Max(1e-12, denSq);
        return Math.Clamp(10.0 * Math.Log10(magSq), -60.0, 36.0);
    }

    public void Configure(
        EqFilterKind kind,
        double frequency,
        double gainDb,
        double q,
        int sampleRate,
        bool snapImmediate = false)
    {
        var c = ComputeCoefficients(kind, frequency, gainDb, q, sampleRate);
        _tb0 = c.B0;
        _tb1 = c.B1;
        _tb2 = c.B2;
        _ta1 = c.A1;
        _ta2 = c.A2;

        if (snapImmediate || !Enabled)
        {
            _b0 = _tb0;
            _b1 = _tb1;
            _b2 = _tb2;
            _a1 = _ta1;
            _a2 = _ta2;
            _z1L = _z2L = _z1R = _z2R = 0.0;
        }
        Enabled = true;
    }

    public void SetPassThrough()
    {
        _tb0 = 1.0;
        _tb1 = 0.0;
        _tb2 = 0.0;
        _ta1 = 0.0;
        _ta2 = 0.0;
    }

    public void DisableImmediate()
    {
        Enabled = false;
        _b0 = _tb0 = 1.0;
        _b1 = _tb1 = 0.0;
        _b2 = _tb2 = 0.0;
        _a1 = _ta1 = 0.0;
        _a2 = _ta2 = 0.0;
        _z1L = _z2L = _z1R = _z2R = 0.0;
    }

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public void ProcessStereo(ref double left, ref double right)
    {
        if (!Enabled) return;

        // Per-sample coefficient smoothing (zero allocation, click-free)
        _b0 += (_tb0 - _b0) * SmoothCoeff;
        _b1 += (_tb1 - _b1) * SmoothCoeff;
        _b2 += (_tb2 - _b2) * SmoothCoeff;
        _a1 += (_ta1 - _a1) * SmoothCoeff;
        _a2 += (_ta2 - _a2) * SmoothCoeff;

        double outL = _b0 * left + _z1L;
        _z1L = _b1 * left - _a1 * outL + _z2L;
        _z2L = _b2 * left - _a2 * outL;

        double outR = _b0 * right + _z1R;
        _z1R = _b1 * right - _a1 * outR + _z2R;
        _z2R = _b2 * right - _a2 * outR;

        // Denormal & NaN/Inf protection so unstable extreme Q never poisons the audio stream
        if (!double.IsFinite(outL) || !double.IsFinite(_z1L) || !double.IsFinite(_z2L))
        {
            outL = left;
            _z1L = 0.0;
            _z2L = 0.0;
        }
        else
        {
            if (Math.Abs(_z1L) < DenormalFloor) _z1L = 0.0;
            if (Math.Abs(_z2L) < DenormalFloor) _z2L = 0.0;
        }

        if (!double.IsFinite(outR) || !double.IsFinite(_z1R) || !double.IsFinite(_z2R))
        {
            outR = right;
            _z1R = 0.0;
            _z2R = 0.0;
        }
        else
        {
            if (Math.Abs(_z1R) < DenormalFloor) _z1R = 0.0;
            if (Math.Abs(_z2R) < DenormalFloor) _z2R = 0.0;
        }

        left = outL;
        right = outR;
    }
}

/// <summary>
/// Pre-allocated 24-band Cascaded Parametric EQ Processor with Preamp,
/// true -0.5 dBFS Soft Output Limiter, Clipping flag, and click-free Bypass.
/// Thread-safe parameter updates via lock-free pending config swap so HTTP threads
/// never race with the real-time audio thread.
/// </summary>
public sealed class ParametricEqProcessor
{
    public const int MaxBands = 24;

    /// <summary>
    /// True -0.5 dBFS ceiling: 10^(-0.5 / 20) ≈ 0.944060876.
    /// Knee starts at 0.86 (-1.31 dBFS), asymptotic ceiling strictly <= 0.94406.
    /// </summary>
    public const double LimiterCeilingLinear = 0.9440608762859234;
    private const double LimiterKneeLinear = 0.86;
    private const double LimiterHeadroom = LimiterCeilingLinear - LimiterKneeLinear;

    private readonly StereoBiquadFilter[] _filters = new StereoBiquadFilter[MaxBands];
    private int _activeBandCount;
    private int _sampleRate = 48000;
    private double _targetPreampGain = 1.0;
    private double _currentPreampGain = 1.0;
    private double _targetWet = 1.0;
    private double _currentWet = 1.0;

    private PendingUpdate? _pendingUpdate;
    private volatile bool _isClipping;
    private long _limiterHitCount;
    private double _lastSamplePeakLinear;
    private ParametricEqDto _currentConfig = new([], 0, false, "flat");

    private sealed record PendingUpdate(ParametricEqDto Dto, int SampleRate, bool SnapImmediate);

    public bool IsClipping => _isClipping;
    public long LimiterHitCount => Interlocked.Read(ref _limiterHitCount);
    public double SamplePeakDbfs
    {
        get
        {
            double peak = Volatile.Read(ref _lastSamplePeakLinear);
            return peak > 1e-6 ? Math.Round(20.0 * Math.Log10(peak), 1) : -120.0;
        }
    }
    public void ResetTelemetry()
    {
        Interlocked.Exchange(ref _limiterHitCount, 0);
        Volatile.Write(ref _lastSamplePeakLinear, 0.0);
        _isClipping = false;
    }
    public int SampleRate => Volatile.Read(ref _sampleRate);
    public ParametricEqDto CurrentConfig => Volatile.Read(ref _currentConfig);

    public ParametricEqProcessor(int initialSampleRate = 48000)
    {
        _sampleRate = Math.Max(8000, initialSampleRate);
        for (int i = 0; i < MaxBands; i++)
        {
            _filters[i] = new StereoBiquadFilter();
        }
    }

    /// <summary>
    /// Schedules a thread-safe EQ update for the given branch sample rate.
    /// Applied cleanly at the start of the next audio block (or immediately if snapImmediate=true in tests).
    /// </summary>
    public void UpdateConfig(ParametricEqDto dto, int sampleRate, bool snapImmediate = false)
    {
        int sr = Math.Max(8000, sampleRate);
        Volatile.Write(ref _currentConfig, dto);
        Volatile.Write(ref _sampleRate, sr);

        if (snapImmediate)
        {
            ApplyUpdateInternal(dto, sr, snapImmediate: true);
            Interlocked.Exchange(ref _pendingUpdate, null);
        }
        else
        {
            Interlocked.Exchange(ref _pendingUpdate, new PendingUpdate(dto, sr, false));
        }
    }

    public void UpdateSampleRate(int sampleRate)
    {
        int sr = Math.Max(8000, sampleRate);
        if (sr == Volatile.Read(ref _sampleRate)) return;
        UpdateConfig(CurrentConfig, sr, snapImmediate: false);
    }

    private void ApplyUpdateInternal(ParametricEqDto dto, int sampleRate, bool snapImmediate)
    {
        _targetPreampGain = Math.Pow(10.0, Math.Clamp(dto.PreampDb, -18.0, 18.0) / 20.0);
        _targetWet = dto.Bypass ? 0.0 : 1.0;
        if (snapImmediate)
        {
            _currentPreampGain = _targetPreampGain;
            _currentWet = _targetWet;
        }

        int count = 0;
        if (dto.Bands != null)
        {
            for (int i = 0; i < dto.Bands.Length && count < MaxBands; i++)
            {
                var b = dto.Bands[i];
                if (!b.Enabled) continue;
                _filters[count].Configure(
                    ParseKind(b.Type),
                    b.Frequency,
                    b.GainDb,
                    b.Q,
                    sampleRate,
                    snapImmediate);
                count++;
            }
        }

        for (int i = count; i < MaxBands; i++)
        {
            if (snapImmediate)
                _filters[i].DisableImmediate();
            else
                _filters[i].SetPassThrough();
        }

        // Keep smoothing old slots toward unity when count shrinks, then clamp activeBandCount
        _activeBandCount = snapImmediate ? count : Math.Max(count, _activeBandCount);
        if (!snapImmediate && count < _activeBandCount)
        {
            // Keep pass-through slots active only while smoothing down; clean immediately if unused
            for (int i = count; i < MaxBands; i++)
            {
                _filters[i].SetPassThrough();
            }
        }
        _activeBandCount = count;
    }

    public void ProcessInterleavedStereo(Span<float> interleavedSamples)
    {
        var pending = Interlocked.Exchange(ref _pendingUpdate, null);
        if (pending != null)
        {
            ApplyUpdateInternal(pending.Dto, pending.SampleRate, pending.SnapImmediate);
        }

        bool clipped = false;
        long hits = 0;
        double peak = 0.0;
        for (int i = 0; i + 1 < interleavedSamples.Length; i += 2)
        {
            _currentPreampGain += (_targetPreampGain - _currentPreampGain) * 0.005;
            _currentWet += (_targetWet - _currentWet) * 0.005;

            double dryL = float.IsFinite(interleavedSamples[i]) ? interleavedSamples[i] : 0.0;
            double dryR = float.IsFinite(interleavedSamples[i + 1]) ? interleavedSamples[i + 1] : 0.0;

            double wetL = dryL * _currentPreampGain;
            double wetR = dryR * _currentPreampGain;

            for (int f = 0; f < _activeBandCount; f++)
            {
                _filters[f].ProcessStereo(ref wetL, ref wetR);
            }

            double outL = dryL * (1.0 - _currentWet) + wetL * _currentWet;
            double outR = dryR * (1.0 - _currentWet) + wetR * _currentWet;

            double absL = Math.Abs(outL);
            double absR = Math.Abs(outR);
            if (absL > peak) peak = absL;
            if (absR > peak) peak = absR;
            if (absL > LimiterKneeLinear || absR > LimiterKneeLinear) hits++;
            if (absL >= LimiterCeilingLinear || absR >= LimiterCeilingLinear)
            {
                clipped = true;
            }

            interleavedSamples[i] = (float)SoftLimit(outL);
            interleavedSamples[i + 1] = (float)SoftLimit(outR);
        }
        if (hits > 0) Interlocked.Add(ref _limiterHitCount, hits);
        Volatile.Write(ref _lastSamplePeakLinear, peak);
        _isClipping = clipped;
    }

    /// <summary>
    /// True -0.5 dBFS soft ceiling limiter: linear up to 0.86, smoothly compresses
    /// via tanh to an asymptotic ceiling of exactly 0.94406 (-0.5 dBFS).
    /// </summary>
    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public static double SoftLimit(double x)
    {
        if (!double.IsFinite(x)) return 0.0;
        double abs = Math.Abs(x);
        if (abs <= LimiterKneeLinear) return x;
        double limited = LimiterKneeLinear + LimiterHeadroom * Math.Tanh((abs - LimiterKneeLinear) / LimiterHeadroom);
        return Math.Sign(x) * Math.Min(LimiterCeilingLinear, limited);
    }

    public static EqFilterKind ParseKind(string type) => (type ?? "bell").ToLowerInvariant() switch
    {
        "lowshelf" => EqFilterKind.LowShelf,
        "highshelf" => EqFilterKind.HighShelf,
        "lowcut" => EqFilterKind.LowCut,
        "highcut" => EqFilterKind.HighCut,
        "notch" => EqFilterKind.Notch,
        "bandpass" => EqFilterKind.BandPass,
        _ => EqFilterKind.Bell
    };
}
