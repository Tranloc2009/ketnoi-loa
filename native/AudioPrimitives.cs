using System.Runtime.CompilerServices;

namespace SyncBeat.Native;

/// <summary>
/// Lock-free Single-Producer Single-Consumer (SPSC) ring buffer for interleaved
/// float32 PCM samples. Uses monotonic 64-bit read/write counters so full vs empty
/// states are always unambiguous and thread-safe without locking on the audio thread.
/// Never silently overwrites unread audio; excess writes increment OverrunSamples.
/// </summary>
public sealed class SpscRingBuffer
{
    private readonly float[] _buffer;
    private readonly int _capacitySamples;
    private readonly int _channels;
    private long _writeSamplePos;
    private long _readSamplePos;
    private long _overrunSamples;
    private long _underrunSamples;

    public SpscRingBuffer(int capacityFrames, int channels = 2)
    {
        if (channels < 1 || channels > 8)
            throw new ArgumentOutOfRangeException(nameof(channels));
        _channels = channels;
        _capacitySamples = Math.Max(4096, capacityFrames * channels);
        _buffer = new float[_capacitySamples];
    }

    public int Channels => _channels;
    public int CapacityFrames => _capacitySamples / _channels;
    public long OverrunSamples => Volatile.Read(ref _overrunSamples);
    public long UnderrunSamples => Volatile.Read(ref _underrunSamples);

    public int AvailableSamples
    {
        get
        {
            long w = Volatile.Read(ref _writeSamplePos);
            long r = Volatile.Read(ref _readSamplePos);
            return (int)Math.Clamp(w - r, 0, _capacitySamples);
        }
    }

    public int AvailableFrames => AvailableSamples / _channels;

    public double FillRatio => _capacitySamples > 0 ? (double)AvailableSamples / _capacitySamples : 0.0;

    public double FillMs(int sampleRate) =>
        sampleRate > 0 ? (AvailableFrames * 1000.0) / sampleRate : 0.0;

    /// <summary>
    /// Writes as many samples as fit without overwriting unread audio.
    /// Returns the number of samples actually written.
    /// </summary>
    public int Write(ReadOnlySpan<float> source)
    {
        long w = Volatile.Read(ref _writeSamplePos);
        long r = Volatile.Read(ref _readSamplePos);
        int free = _capacitySamples - (int)Math.Clamp(w - r, 0, _capacitySamples);
        int toWrite = Math.Min(source.Length, free);
        int dropped = source.Length - toWrite;

        if (dropped > 0)
        {
            Interlocked.Add(ref _overrunSamples, dropped);
        }

        if (toWrite <= 0) return 0;

        int start = (int)(w % _capacitySamples);
        int firstPart = Math.Min(toWrite, _capacitySamples - start);
        source.Slice(0, firstPart).CopyTo(_buffer.AsSpan(start, firstPart));

        int remaining = toWrite - firstPart;
        if (remaining > 0)
        {
            source.Slice(firstPart, remaining).CopyTo(_buffer.AsSpan(0, remaining));
        }

        Volatile.Write(ref _writeSamplePos, w + toWrite);
        return toWrite;
    }

    /// <summary>
    /// Reads into destination; if insufficient audio is queued, zero-fills the tail
    /// and increments UnderrunSamples truthfully.
    /// </summary>
    public int Read(Span<float> destination)
    {
        long w = Volatile.Read(ref _writeSamplePos);
        long r = Volatile.Read(ref _readSamplePos);
        int avail = (int)Math.Clamp(w - r, 0, _capacitySamples);
        int toRead = Math.Min(destination.Length, avail);

        if (toRead > 0)
        {
            int start = (int)(r % _capacitySamples);
            int firstPart = Math.Min(toRead, _capacitySamples - start);
            _buffer.AsSpan(start, firstPart).CopyTo(destination.Slice(0, firstPart));

            int remaining = toRead - firstPart;
            if (remaining > 0)
            {
                _buffer.AsSpan(0, remaining).CopyTo(destination.Slice(firstPart, remaining));
            }

            Volatile.Write(ref _readSamplePos, r + toRead);
        }

        int missing = destination.Length - toRead;
        if (missing > 0)
        {
            destination.Slice(toRead, missing).Clear();
            Interlocked.Add(ref _underrunSamples, missing);
        }

        return toRead;
    }

    // Consumer-only lookahead for fractional resampling; unused samples remain queued.
    public int Peek(Span<float> destination)
    {
        long r = Volatile.Read(ref _readSamplePos);
        long w = Volatile.Read(ref _writeSamplePos);
        int count = Math.Min(destination.Length, (int)Math.Clamp(w - r, 0, _capacitySamples));
        int start = (int)(r % _capacitySamples);
        int first = Math.Min(count, _capacitySamples - start);
        _buffer.AsSpan(start, first).CopyTo(destination);
        if (count > first) _buffer.AsSpan(0, count - first).CopyTo(destination.Slice(first));
        destination.Slice(count).Clear();
        return count;
    }

    public void Consume(int samples)
    {
        long r = Volatile.Read(ref _readSamplePos);
        long w = Volatile.Read(ref _writeSamplePos);
        int count = Math.Clamp(samples, 0, (int)Math.Clamp(w - r, 0, _capacitySamples));
        Interlocked.CompareExchange(ref _readSamplePos, r + count, r);
    }

    public void Reset()
    {
        long w = Volatile.Read(ref _writeSamplePos);
        Volatile.Write(ref _readSamplePos, w);
    }

    public void ResetCounters()
    {
        Interlocked.Exchange(ref _overrunSamples, 0);
        Interlocked.Exchange(ref _underrunSamples, 0);
    }
}

/// <summary>
/// Monotonic Master PCM Timeline shared by all attached speaker branches.
/// </summary>
public sealed class MasterTimeline
{
    private long _streamId = 1;
    private long _sequenceNumber;
    private long _totalFrames;
    private double _lastRms;
    private double _lastPeak;
    private bool _hasSignal;

    public const int MasterSampleRate = 48000;
    public const int MasterChannels = 2;

    public long StreamId => Volatile.Read(ref _streamId);
    public long SequenceNumber => Volatile.Read(ref _sequenceNumber);
    public long TotalFrames => Volatile.Read(ref _totalFrames);
    public double LastRms => Volatile.Read(ref _lastRms);
    public double LastPeak => Volatile.Read(ref _lastPeak);
    public bool HasSignal => Volatile.Read(ref _hasSignal);

    public long StartNewStream()
    {
        long next = Interlocked.Increment(ref _streamId);
        Interlocked.Exchange(ref _sequenceNumber, 0);
        Interlocked.Exchange(ref _totalFrames, 0);
        Volatile.Write(ref _lastRms, 0.0);
        Volatile.Write(ref _lastPeak, 0.0);
        Volatile.Write(ref _hasSignal, false);
        return next;
    }

    public (long StreamId, long Sequence, long FrameStart) Advance(ReadOnlySpan<float> interleavedStereo)
    {
        int frames = interleavedStereo.Length / MasterChannels;
        long seq = Interlocked.Increment(ref _sequenceNumber);
        long start = Interlocked.Add(ref _totalFrames, frames) - frames;

        double sumSq = 0.0;
        double peak = 0.0;
        for (int i = 0; i < interleavedStereo.Length; i++)
        {
            float s = interleavedStereo[i];
            if (!float.IsFinite(s)) continue;
            double abs = Math.Abs(s);
            sumSq += abs * abs;
            if (abs > peak) peak = abs;
        }

        double rms = interleavedStereo.Length > 0 ? Math.Sqrt(sumSq / interleavedStereo.Length) : 0.0;
        Volatile.Write(ref _lastRms, rms);
        Volatile.Write(ref _lastPeak, peak);
        Volatile.Write(ref _hasSignal, rms > 0.002 || peak > 0.008);

        return (StreamId, seq, start);
    }

    public void MarkSilent()
    {
        Volatile.Write(ref _lastRms, 0.0);
        Volatile.Write(ref _lastPeak, 0.0);
        Volatile.Write(ref _hasSignal, false);
    }
}

/// <summary>
/// Allocation-free stereo circular delay line supporting 0..1000 ms manual +
/// auto sync compensation with smooth per-sample delay slewing (zero clicks/pops).
/// </summary>
public sealed class SmoothDelayLine
{
    private readonly float[] _ringL;
    private readonly float[] _ringR;
    private readonly int _maxSamples;
    private readonly int _sampleRate;
    private int _writeIndex;
    private double _currentDelaySamples;
    private double _targetDelaySamples;

    public const double MaxDelayMs = 1000.0;

    public SmoothDelayLine(int sampleRate)
    {
        _sampleRate = Math.Max(8000, sampleRate);
        _maxSamples = (int)Math.Ceiling(_sampleRate * (MaxDelayMs / 1000.0)) + 16;
        _ringL = new float[_maxSamples];
        _ringR = new float[_maxSamples];
    }

    public int SampleRate => _sampleRate;

    public void SetDelayMs(double delayMs)
    {
        double clamped = Math.Clamp(delayMs, 0.0, MaxDelayMs);
        Volatile.Write(ref _targetDelaySamples, clamped * _sampleRate / 1000.0);
    }

    public double TargetDelayMs => Volatile.Read(ref _targetDelaySamples) * 1000.0 / _sampleRate;

    public void Clear()
    {
        Array.Clear(_ringL);
        Array.Clear(_ringR);
        _writeIndex = 0;
        _currentDelaySamples = Volatile.Read(ref _targetDelaySamples);
    }

    public void ProcessInPlace(Span<float> interleavedStereo)
    {
        double target = Volatile.Read(ref _targetDelaySamples);
        // Slew speed: ~2 ms per second of delay change is smooth, max ~0.15 samples/sample prevents pitch pops
        const double maxStepPerSample = 0.08;

        for (int i = 0; i + 1 < interleavedStereo.Length; i += 2)
        {
            float inL = interleavedStereo[i];
            float inR = interleavedStereo[i + 1];

            _ringL[_writeIndex] = float.IsFinite(inL) ? inL : 0f;
            _ringR[_writeIndex] = float.IsFinite(inR) ? inR : 0f;

            double diff = target - _currentDelaySamples;
            if (Math.Abs(diff) > 1e-4)
            {
                _currentDelaySamples += Math.Clamp(diff * 0.0025, -maxStepPerSample, maxStepPerSample);
            }
            else
            {
                _currentDelaySamples = target;
            }

            if (_currentDelaySamples < 0.001)
            {
                interleavedStereo[i] = _ringL[_writeIndex];
                interleavedStereo[i + 1] = _ringR[_writeIndex];
            }
            else
            {
                double readPos = _writeIndex - _currentDelaySamples;
                while (readPos < 0) readPos += _maxSamples;
                int idx0 = (int)readPos % _maxSamples;
                int idx1 = (idx0 + 1) % _maxSamples;
                float frac = (float)(readPos - Math.Floor(readPos));

                interleavedStereo[i] = _ringL[idx0] + (_ringL[idx1] - _ringL[idx0]) * frac;
                interleavedStereo[i + 1] = _ringR[idx0] + (_ringR[idx1] - _ringR[idx0]) * frac;
            }

            _writeIndex++;
            if (_writeIndex >= _maxSamples) _writeIndex = 0;
        }
    }
}

/// <summary>
/// Allocation-free stereo linear resampler supporting arbitrary rate ratios
/// (44.1 / 48 / 96 / 192 kHz) plus bounded adaptive clock drift correction (±500 ppm).
/// </summary>
public sealed class StereoResampler
{
    private float _prevL;
    private float _prevR;
    private double _phase;

    public void Reset()
    {
        _prevL = 0f;
        _prevR = 0f;
        _phase = 0.0;
    }

    /// <summary>
    /// Resamples interleaved stereo float32 from srcRate to dstRate (with optional driftPpm in [-500, +500]).
    /// Returns number of output samples written (always even).
    /// </summary>
    public int Resample(
        ReadOnlySpan<float> input,
        int srcRate,
        int dstRate,
        Span<float> output,
        double driftPpm = 0.0)
    {
        int inFrames = input.Length / 2;
        if (inFrames == 0 || output.Length < 2) return 0;

        double clampedPpm = Math.Clamp(driftPpm, -500.0, 500.0);
        double ratio = ((double)srcRate / Math.Max(8000, dstRate)) * (1.0 + clampedPpm * 1e-6);

        // Fast exact copy when ratio == 1.0 and phase == 0
        if (Math.Abs(ratio - 1.0) < 1e-9 && Math.Abs(_phase) < 1e-9)
        {
            int count = Math.Min(inFrames * 2, output.Length & ~1);
            input.Slice(0, count).CopyTo(output);
            if (count >= 2)
            {
                _prevL = input[count - 2];
                _prevR = input[count - 1];
            }
            return count;
        }

        int outMaxFrames = output.Length / 2;
        int outFrames = 0;

        while (outFrames < outMaxFrames)
        {
            int idx = (int)Math.Floor(_phase);
            if (idx >= inFrames - 1) break;

            float frac = (float)(_phase - idx);
            float l0, r0, l1, r1;
            if (idx < 0)
            {
                l0 = _prevL;
                r0 = _prevR;
                l1 = input[0];
                r1 = input[1];
            }
            else
            {
                l0 = input[idx * 2];
                r0 = input[idx * 2 + 1];
                l1 = input[(idx + 1) * 2];
                r1 = input[(idx + 1) * 2 + 1];
            }

            float outL = l0 + (l1 - l0) * frac;
            float outR = r0 + (r1 - r0) * frac;
            output[outFrames * 2] = float.IsFinite(outL) ? outL : 0f;
            output[outFrames * 2 + 1] = float.IsFinite(outR) ? outR : 0f;

            outFrames++;
            _phase += ratio;
        }

        _prevL = input[(inFrames - 1) * 2];
        _prevR = input[(inFrames - 1) * 2 + 1];
        _phase -= inFrames;
        if (_phase < -1.0) _phase = -1.0;

        return outFrames * 2;
    }
}

public static class AudioFormatAdapter
{
    /// <summary>
    /// Converts mono, stereo, or multi-channel float32 samples into interleaved stereo float32.
    /// </summary>
    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    public static int ConvertToInterleavedStereo(
        ReadOnlySpan<float> input,
        int srcChannels,
        Span<float> dstStereo)
    {
        if (srcChannels <= 0 || input.Length == 0) return 0;
        int frames = Math.Min(input.Length / srcChannels, dstStereo.Length / 2);

        if (srcChannels == 2)
        {
            input.Slice(0, frames * 2).CopyTo(dstStereo);
            return frames * 2;
        }

        if (srcChannels == 1)
        {
            for (int f = 0; f < frames; f++)
            {
                float s = float.IsFinite(input[f]) ? input[f] : 0f;
                dstStereo[f * 2] = s;
                dstStereo[f * 2 + 1] = s;
            }
            return frames * 2;
        }

        // Downmix >2 channels (take Front Left / Front Right + optional Center fold)
        for (int f = 0; f < frames; f++)
        {
            int o = f * srcChannels;
            float l = input[o];
            float r = input[o + 1];
            if (srcChannels >= 3)
            {
                float c = input[o + 2] * 0.7071f;
                l = Math.Clamp(l + c, -1.5f, 1.5f);
                r = Math.Clamp(r + c, -1.5f, 1.5f);
            }
            dstStereo[f * 2] = float.IsFinite(l) ? l : 0f;
            dstStereo[f * 2 + 1] = float.IsFinite(r) ? r : 0f;
        }
        return frames * 2;
    }

    /// <summary>
    /// Converts 16-bit signed PCM bytes (little-endian) to interleaved float32.
    /// </summary>
    public static int ConvertPcm16ToFloat(ReadOnlySpan<byte> bytes, Span<float> dstFloat)
    {
        int samples = Math.Min(bytes.Length / 2, dstFloat.Length);
        const float inv = 1f / 32768f;
        for (int i = 0; i < samples; i++)
        {
            short s = (short)(bytes[i * 2] | (bytes[i * 2 + 1] << 8));
            dstFloat[i] = s * inv;
        }
        return samples;
    }

    /// <summary>
    /// Converts 24-bit signed PCM bytes (little-endian) to interleaved float32.
    /// </summary>
    public static int ConvertPcm24ToFloat(ReadOnlySpan<byte> bytes, Span<float> dstFloat)
    {
        int samples = Math.Min(bytes.Length / 3, dstFloat.Length);
        const float inv = 1f / 8388608f;
        for (int i = 0; i < samples; i++)
        {
            int o = i * 3;
            int raw = bytes[o] | (bytes[o + 1] << 8) | (bytes[o + 2] << 16);
            if ((raw & 0x800000) != 0) raw |= unchecked((int)0xFF000000);
            dstFloat[i] = raw * inv;
        }
        return samples;
    }
}

public static class PcmHashHelper
{
    /// <summary>
    /// Quantized FNV-1a 64-bit hash of PCM buffer for deterministic fan-out equality tests.
    /// </summary>
    public static ulong ComputePcmHash(ReadOnlySpan<float> samples)
    {
        ulong hash = 14695981039346656037UL;
        for (int i = 0; i < samples.Length; i++)
        {
            int q = (int)Math.Round(Math.Clamp(samples[i], -2f, 2f) * 32768.0);
            hash ^= (uint)q;
            hash *= 1099511628211UL;
        }
        return hash;
    }
}

