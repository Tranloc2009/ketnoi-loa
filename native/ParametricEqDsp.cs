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

/// <summary>
/// Allocation-free stereo Direct Form II Transposed Biquad IIR Filter with
/// per-sample coefficient smoothing to eliminate zipper noise, clicks, and pops
/// during real-time interactive EQ dragging.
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

    public bool Enabled { get; set; }

    public void Configure(EqFilterKind kind, double frequency, double gainDb, double q, int sampleRate)
    {
        double nyquist = Math.Max(1000.0, sampleRate * 0.495);
        double f0 = Math.Clamp(frequency, 10.0, nyquist);
        double clampedQ = Math.Clamp(q, 0.1, 18.0);
        double w0 = 2.0 * Math.PI * f0 / sampleRate;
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

        _tb0 = b0 / a0;
        _tb1 = b1 / a0;
        _tb2 = b2 / a0;
        _ta1 = a1 / a0;
        _ta2 = a2 / a0;
        Enabled = true;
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
        left = outL;

        double outR = _b0 * right + _z1R;
        _z1R = _b1 * right - _a1 * outR + _z2R;
        _z2R = _b2 * right - _a2 * outR;
        right = outR;
    }
}

/// <summary>
/// Pre-allocated 24-band Cascaded Parametric EQ Processor with Preamp,
/// Soft Output Limiter, Clipping flag, and click-free Bypass.
/// Zero heap allocations in ProcessInterleavedStereo().
/// </summary>
public sealed class ParametricEqProcessor
{
    public const int MaxBands = 24;
    private readonly StereoBiquadFilter[] _filters = new StereoBiquadFilter[MaxBands];
    private int _activeBandCount;
    private double _targetPreampGain = 1.0;
    private double _currentPreampGain = 1.0;
    private double _targetWet = 1.0;
    private double _currentWet = 1.0;

    public bool IsClipping { get; private set; }
    public ParametricEqDto CurrentConfig { get; private set; } = new([], 0, false, "flat");

    public ParametricEqProcessor()
    {
        for (int i = 0; i < MaxBands; i++)
        {
            _filters[i] = new StereoBiquadFilter();
        }
    }

    public void UpdateConfig(ParametricEqDto dto, int sampleRate)
    {
        CurrentConfig = dto;
        _targetPreampGain = Math.Pow(10.0, Math.Clamp(dto.PreampDb, -18.0, 18.0) / 20.0);
        _targetWet = dto.Bypass ? 0.0 : 1.0;

        int count = 0;
        if (dto.Bands != null)
        {
            for (int i = 0; i < dto.Bands.Length && count < MaxBands; i++)
            {
                var b = dto.Bands[i];
                if (!b.Enabled) continue;
                _filters[count].Configure(ParseKind(b.Type), b.Frequency, b.GainDb, b.Q, sampleRate);
                count++;
            }
        }
        for (int i = count; i < MaxBands; i++)
        {
            _filters[i].Enabled = false;
        }
        _activeBandCount = count;
    }

    public void ProcessInterleavedStereo(Span<float> interleavedSamples)
    {
        bool clipped = false;
        for (int i = 0; i + 1 < interleavedSamples.Length; i += 2)
        {
            _currentPreampGain += (_targetPreampGain - _currentPreampGain) * 0.005;
            _currentWet += (_targetWet - _currentWet) * 0.005;

            double dryL = interleavedSamples[i];
            double dryR = interleavedSamples[i + 1];

            double wetL = dryL * _currentPreampGain;
            double wetR = dryR * _currentPreampGain;

            for (int f = 0; f < _activeBandCount; f++)
            {
                _filters[f].ProcessStereo(ref wetL, ref wetR);
            }

            // Soft ceiling limiter (-0.5 dBFS soft knee via tanh above 0.92)
            double outL = dryL * (1.0 - _currentWet) + wetL * _currentWet;
            double outR = dryR * (1.0 - _currentWet) + wetR * _currentWet;

            if (Math.Abs(outL) > 0.985 || Math.Abs(outR) > 0.985)
            {
                clipped = true;
            }

            interleavedSamples[i] = (float)SoftLimit(outL);
            interleavedSamples[i + 1] = (float)SoftLimit(outR);
        }
        IsClipping = clipped;
    }

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    private static double SoftLimit(double x)
    {
        double abs = Math.Abs(x);
        if (abs <= 0.92) return x;
        return Math.Sign(x) * (0.92 + 0.075 * Math.Tanh((abs - 0.92) / 0.075));
    }

    private static EqFilterKind ParseKind(string type) => type.ToLowerInvariant() switch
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
