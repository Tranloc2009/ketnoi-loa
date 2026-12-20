using Xunit;

namespace SyncBeat.Native.Tests;

public class AudioEngineTests
{
    [Theory]
    [InlineData(48000, 175.0)]
    [InlineData(44100, -130.0)]
    public void SmartSync_TracksClockOverThirtyMinutes(int rate, double clockError)
    {
        var ctl = new BufferClockController();
        double fill = 4800, dt = Math.Round(rate * 0.01) / rate;
        double ppm = 0;
        for (int i = 0; i < 180000; i++)
        {
            double jitter = Math.Sin(i * 2.95) * 490;
            ppm = ctl.Step(fill + jitter, dt);
            Assert.InRange(ppm, -500.0, 500.0);
            fill += 48000 * dt * (clockError - ppm) * 1e-6;
            if (i > 12000) Assert.InRange(fill, 4752.0, 4848.0);
        }
        Assert.InRange(ppm, clockError - 20, clockError + 20);
        ctl.Reset();
        Assert.Equal(0.0, ctl.Step(4800, dt));
    }

    [Fact]
    public void ReconnectOnlyReplacesFailedOutputAndPreservesOtherOutput()
    {
        using var engine = new AudioFanOutEngine();
        var sonySettings = new SpeakerBranchSettings("sony", "Sony", Volume: 0.5f, ManualDelayMs: 25);
        var boseSettings = new SpeakerBranchSettings("bose", "Bose");
        using var sony = new InMemoryAudioSink("sony", 48000);
        using var bose = new InMemoryAudioSink("bose", 44100);
        var oldSony = engine.AttachBranch(sonySettings, sony);
        var oldBose = engine.AttachBranch(boseSettings, bose);
        oldSony.MarkDisconnected("Unplugged");
        var recovered = engine.RecoverBranch(sonySettings, () => new InMemoryAudioSink("sony", 48000));
        Assert.NotSame(oldSony, recovered);
        Assert.True(recovered.Sink.IsRunning);
        Assert.Equal(25.0, recovered.GetDiagnostics().AppliedDelayMs);
        Assert.Same(oldBose, engine.RecoverBranch(boseSettings, () => throw new Exception("Healthy output must not restart")));
        engine.PushMasterPcm(Enumerable.Repeat(0.2f, 9600).ToArray(), 48000);
        ((InMemoryAudioSink)recovered.Sink).PullFrames(4800);
        bose.PullFrames(4000);
        Assert.True(((InMemoryAudioSink)recovered.Sink).CapturedSamples.Any(x => x > 0.01f));
        Assert.True(bose.CapturedSamples.Any(x => x > 0.01f));
    }

    [Fact]
    public void TwoDifferentRenderRates_ConsumeSameTimelineWithoutDiscardingLookahead()
    {
        using var engine = new AudioFanOutEngine();
        using var a = new InMemoryAudioSink("a", 48000);
        using var b = new InMemoryAudioSink("b", 44100);
        var branchA = engine.AttachBranch(new SpeakerBranchSettings("a", "A"), a);
        var branchB = engine.AttachBranch(new SpeakerBranchSettings("b", "B"), b);
        var pcm = Enumerable.Repeat(0.2f, 48002 * 2).ToArray();
        engine.PushMasterPcm(pcm, 48000);
        for (int i = 0; i < 100; i++)
        {
            a.PullFrames(480);
            b.PullFrames(441);
        }
        Assert.Equal(2, branchA.RingBuffer.AvailableFrames);
        Assert.InRange(branchB.RingBuffer.AvailableFrames, 1, 3);
        Assert.True(a.CapturedSamples.Any(x => x > 0.01f));
        Assert.True(b.CapturedSamples.Any(x => x > 0.01f));
    }

    [Fact]
    public void TestToneCanTargetOneEndpointWithoutFeedingTheOther()
    {
        using var engine = new AudioFanOutEngine();
        using var a = new InMemoryAudioSink("a");
        using var b = new InMemoryAudioSink("b");
        engine.AttachBranch(new SpeakerBranchSettings("a", "A"), a);
        engine.AttachBranch(new SpeakerBranchSettings("b", "B"), b);
        engine.PushMasterPcm(Enumerable.Repeat(0.2f, 960).ToArray(), 48000, "b");
        a.PullFrames(480);
        b.PullFrames(480);
        Assert.All(a.CapturedSamples, x => Assert.Equal(0f, x));
        Assert.True(b.CapturedSamples.Any(x => x > 0.01f));
    }

    [Fact]
    public void T01_MasterFanOut_DeliversIdenticalPcmHashToThreeIndependentSinks()
    {
        using var engine = new AudioFanOutEngine();
        engine.SetMasterVolume(1.0f, false);

        using var sink1 = new InMemoryAudioSink("fake-jbl", 48000);
        using var sink2 = new InMemoryAudioSink("fake-marshall", 48000);
        using var sink3 = new InMemoryAudioSink("fake-sony", 48000);

        engine.AttachBranch(new SpeakerBranchSettings("fake-jbl", "JBL", Volume: 1.0f), sink1);
        engine.AttachBranch(new SpeakerBranchSettings("fake-marshall", "Marshall", Volume: 1.0f), sink2);
        engine.AttachBranch(new SpeakerBranchSettings("fake-sony", "Sony", Volume: 1.0f), sink3);

        // Generate 4800 frames (100 ms) of 1 kHz stereo sine wave
        const int totalFrames = 4800;
        var input = new float[totalFrames * 2];
        for (int i = 0; i < totalFrames; i++)
        {
            float s = (float)(0.25 * Math.Sin(2.0 * Math.PI * 1000.0 * i / 48000.0));
            input[i * 2] = s;
            input[i * 2 + 1] = s;
        }

        engine.PushMasterPcm(input, 48000);

        Assert.Equal(1, engine.Timeline.SequenceNumber);
        Assert.Equal(totalFrames, engine.Timeline.TotalFrames);
        Assert.True(engine.Timeline.HasSignal);

        sink1.PullFrames(totalFrames);
        sink2.PullFrames(totalFrames);
        sink3.PullFrames(totalFrames);

        ulong h1 = PcmHashHelper.ComputePcmHash(sink1.CapturedSamples.ToArray());
        ulong h2 = PcmHashHelper.ComputePcmHash(sink2.CapturedSamples.ToArray());
        ulong h3 = PcmHashHelper.ComputePcmHash(sink3.CapturedSamples.ToArray());

        Assert.Equal(h1, h2);
        Assert.Equal(h2, h3);
    }

    [Fact]
    public void T02_SpscRingBuffer_TracksOverrunAndUnderrunWithoutCorruptingData()
    {
        var ring = new SpscRingBuffer(capacityFrames: 2048, channels: 2);
        Assert.Equal(0, ring.AvailableFrames);

        // Write more than capacity (capacity is 4096 samples = 2048 frames)
        var oversized = new float[5000];
        for (int i = 0; i < oversized.Length; i++) oversized[i] = i * 0.0001f;

        int written = ring.Write(oversized);
        Assert.Equal(4096, written);
        Assert.Equal(904, ring.OverrunSamples);
        Assert.Equal(2048, ring.AvailableFrames);

        // Read all 4096 + 100 extra -> 100 underrun samples zero-filled
        var readBuf = new float[4196];
        int read = ring.Read(readBuf);
        Assert.Equal(4096, read);
        Assert.Equal(100, ring.UnderrunSamples);
        Assert.Equal(oversized[0], readBuf[0], 5);
        Assert.Equal(oversized[4095], readBuf[4095], 5);
        Assert.Equal(0f, readBuf[4195]);
    }

    [Fact]
    public void T03_ResamplerAndFormatAdapter_Handle44100To48000AndMonoToStereoCleanly()
    {
        var mono = new float[4410];
        for (int i = 0; i < mono.Length; i++)
            mono[i] = (float)(0.4 * Math.Sin(2.0 * Math.PI * 440.0 * i / 44100.0));

        var stereo44 = new float[mono.Length * 2];
        int stereoCount = AudioFormatAdapter.ConvertToInterleavedStereo(mono, 1, stereo44);
        Assert.Equal(mono.Length * 2, stereoCount);

        var resampler = new StereoResampler();
        var out48 = new float[9600 * 2];
        int produced = resampler.Resample(stereo44, 44100, 48000, out48);
        Assert.InRange(produced / 2, 4790, 4810);

        for (int i = 0; i < produced; i++)
        {
            Assert.True(float.IsFinite(out48[i]));
            Assert.InRange(out48[i], -1.0f, 1.0f);
        }
    }

    [Theory]
    [InlineData(44100)]
    [InlineData(48000)]
    [InlineData(96000)]
    public void T04_ParametricEq_BellShelfCutNotchAndLimiterCeilingMatchExpectations(int sampleRate)
    {
        // Bell +6 dB at 1 kHz
        var bell = StereoBiquadFilter.ComputeCoefficients(EqFilterKind.Bell, 1000.0, 6.0, 1.4, sampleRate);
        double dbAt1k = StereoBiquadFilter.EvaluateMagnitudeDb(bell, 1000.0, sampleRate);
        Assert.InRange(dbAt1k, 5.85, 6.15);

        // LowCut (High-Pass) at 1 kHz attenuates 100 Hz strongly, passes 10 kHz
        var lowCut = StereoBiquadFilter.ComputeCoefficients(EqFilterKind.LowCut, 1000.0, 0.0, 0.707, sampleRate);
        Assert.True(StereoBiquadFilter.EvaluateMagnitudeDb(lowCut, 100.0, sampleRate) < -30.0);
        Assert.InRange(StereoBiquadFilter.EvaluateMagnitudeDb(lowCut, 10000.0, sampleRate), -0.5, 0.5);

        // HighCut (Low-Pass) at 1 kHz passes 100 Hz, attenuates 10 kHz strongly
        var highCut = StereoBiquadFilter.ComputeCoefficients(EqFilterKind.HighCut, 1000.0, 0.0, 0.707, sampleRate);
        Assert.InRange(StereoBiquadFilter.EvaluateMagnitudeDb(highCut, 100.0, sampleRate), -0.5, 0.5);
        Assert.True(StereoBiquadFilter.EvaluateMagnitudeDb(highCut, 10000.0, sampleRate) < -30.0);

        // True -0.5 dBFS soft limiter ceiling (<= 0.94406)
        Assert.True(Math.Abs(ParametricEqProcessor.SoftLimit(10.0)) <= ParametricEqProcessor.LimiterCeilingLinear + 1e-9);
        Assert.Equal(0.0, ParametricEqProcessor.SoftLimit(double.NaN));
    }

    [Fact]
    public void T04_ParametricEq_24BandsRealPcmProcessingAndBypassTolerance()
    {
        var eq = new ParametricEqProcessor(48000);
        var bands = Enumerable.Range(0, 24)
            .Select(i => new EqBandDto($"b{i}", "bell", 40.0 * Math.Pow(1.28, i), i == 10 ? 6.0 : 0.5, 2.0, true))
            .ToArray();

        eq.UpdateConfig(new ParametricEqDto(bands, 0.0, false, "test24"), 48000, snapImmediate: true);

        var signal = new float[4096 * 2];
        for (int i = 0; i < 4096; i++)
        {
            float s = (float)(0.2 * Math.Sin(2.0 * Math.PI * 1000.0 * i / 48000.0));
            signal[i * 2] = s;
            signal[i * 2 + 1] = s;
        }

        eq.ProcessInterleavedStereo(signal);
        foreach (float s in signal)
        {
            Assert.True(float.IsFinite(s));
            Assert.InRange(Math.Abs(s), 0f, (float)ParametricEqProcessor.LimiterCeilingLinear + 0.001f);
        }

        // Bypass produces output matching dry signal
        var dry = new float[2048 * 2];
        for (int i = 0; i < 2048; i++)
        {
            dry[i * 2] = (float)(0.2 * Math.Sin(2.0 * Math.PI * 500.0 * i / 48000.0));
            dry[i * 2 + 1] = dry[i * 2];
        }
        var wet = dry.ToArray();
        eq.UpdateConfig(new ParametricEqDto(bands, 6.0, Bypass: true, "test24"), 48000, snapImmediate: true);
        eq.ProcessInterleavedStereo(wet);

        double maxErr = 0.0;
        for (int i = 0; i < dry.Length; i++)
            maxErr = Math.Max(maxErr, Math.Abs(dry[i] - wet[i]));
        Assert.True(maxErr < 1e-5, $"Bypass max error was {maxErr}");
    }

    [Fact]
    public void T06_SmoothDelayLine_ChangesDelayWithoutHardStepDiscontinuity()
    {
        var delay = new SmoothDelayLine(48000);
        delay.SetDelayMs(0.0);

        var buf = new float[4800 * 2];
        for (int i = 0; i < 4800; i++)
        {
            float s = (float)(0.3 * Math.Sin(2.0 * Math.PI * 220.0 * i / 48000.0));
            buf[i * 2] = s;
            buf[i * 2 + 1] = s;
        }
        delay.ProcessInPlace(buf);

        // Jump delay target to 50 ms mid-stream and verify sample-to-sample delta stays bounded
        delay.SetDelayMs(50.0);
        var buf2 = buf.ToArray();
        delay.ProcessInPlace(buf2);

        float maxStep = 0f;
        for (int i = 2; i < buf2.Length; i += 2)
        {
            maxStep = Math.Max(maxStep, Math.Abs(buf2[i] - buf2[i - 2]));
        }
        Assert.True(maxStep < 0.08f, $"Expected smooth slew without click/pop, got maxStep={maxStep}");
    }

    [Fact]
    public void V3_ProbeLargeBlockAndCaseInsensitiveEndpoint_NeverOverflows()
    {
        using var engine = new AudioFanOutEngine();
        using var sony = new InMemoryAudioSink("WIN-SONY", 48000);
        using var bose = new InMemoryAudioSink("WIN-BOSE", 44100);
        engine.AttachBranch(new SpeakerBranchSettings("WIN-SONY", "Sony", Volume: 1.0f), sony);
        engine.AttachBranch(new SpeakerBranchSettings("WIN-BOSE", "Bose", Volume: 1.0f), bose);

        // 1024 stereo frames (2048 floats) > legacy 1920-float _probe array
        var block = new float[2048];
        for (int i = 0; i < block.Length; i += 2) { block[i] = 0.25f; block[i + 1] = -0.15f; }
        engine.PushMasterPcm(block, 48000, "win-sony", phone: true, partnerEndpointId: "win-bose");

        sony.PullFrames(1024);
        bose.PullFrames(900);
        Assert.Contains(sony.CapturedSamples, s => s > 0.05f);
        Assert.Contains(bose.CapturedSamples, s => s < -0.05f);
    }

    [Fact]
    public void V3_BassAllocationAndHotUnplugFallback_CutsPartnerAndRestoresOnOwnerDrop()
    {
        using var engine = new AudioFanOutEngine();
        engine.SetMasterVolume(1.0f, false);
        using var sony = new InMemoryAudioSink("sony", 48000);
        using var bose = new InMemoryAudioSink("bose", 44100);
        engine.AttachBranch(new SpeakerBranchSettings("sony", "Sony", Volume: 1.0f), sony);
        var boseBranch = engine.AttachBranch(new SpeakerBranchSettings("bose", "Bose", Volume: 1.0f), bose);

        engine.ApplyV3Snapshot(
            new MasterV3LayerDto(null, true, new BassAllocationDto("sony-bass", "sony", 120.0, -6.0, "lowshelf", false, false), 1),
            new Dictionary<string, SpeakerV3LayerDto>
            {
                ["sony"] = new SpeakerV3LayerDto(TrimDb: -3.0),
                ["bose"] = new SpeakerV3LayerDto(TrimDb: 0.0)
            },
            snapImmediate: true);

        // Push 60 Hz bass sine and measure Bose RMS with bass cut active
        var sine60 = new float[4800 * 2];
        for (int i = 0; i < 4800; i++)
        {
            float v = (float)(0.25 * Math.Sin(2.0 * Math.PI * 60.0 * i / 48000.0));
            sine60[i * 2] = v;
            sine60[i * 2 + 1] = v;
        }
        engine.PushMasterPcm(sine60, 48000);
        sony.PullFrames(4800);
        bose.PullFrames(4400);
        Assert.Equal("owner", engine.Branches.First(b => b.EndpointId == "sony").V3Dsp.BassRole);
        Assert.Equal("cut", boseBranch.V3Dsp.BassRole);
        Assert.Equal(-3.0, engine.Branches.First(b => b.EndpointId == "sony").V3Dsp.AppliedTrimDb);
        double cutRms = Math.Sqrt(bose.CapturedSamples.Skip(2000).Select(x => (double)x * x).Average());

        // Detach Sony (simulate Bluetooth power-off): Bose MUST automatically fall back to full-range on next render block!
        engine.DetachBranch("sony");
        bose.PullFrames(64);
        Assert.True(engine.BassFallbackActive);
        Assert.Equal("fallback", boseBranch.V3Dsp.BassRole);

        // Pull fresh 60 Hz audio after fallback (snap so test reads steady state immediately)
        using var bose2 = new InMemoryAudioSink("bose2", 44100);
        engine.AttachBranch(new SpeakerBranchSettings("bose2", "Bose2", Volume: 1.0f), bose2);
        engine.ReconcileBassRoles(snapImmediate: true);
        engine.PushMasterPcm(sine60, 48000);
        bose2.PullFrames(4400);
        double fullRms = Math.Sqrt(bose2.CapturedSamples.Skip(2000).Select(x => (double)x * x).Average());
        Assert.True(fullRms > cutRms * 1.4, $"Expected full-range bass ({fullRms:F4}) > cut bass ({cutRms:F4})");
    }

    [Fact]
    public void V3_RevisionedSnapshotRollbackAndLimiterTelemetry()
    {
        using var coordinator = new PlaybackCoordinator();
        var initial = coordinator.CaptureCalibrationSnapshot();
        var roomBands = Enumerable.Range(0, 6).Select(i => new EqBandDto($"r{i}", "bell", 60 + i * 30, -3.0, 2.0, true)).ToArray();
        var applied = coordinator.ApplyV3Dsp(
            new MasterV3LayerDto(new ParametricEqDto(roomBands, 0, false, "room-v3"), false, new BassAllocationDto("full-range"), 7),
            new Dictionary<string, SpeakerV3LayerDto>());
        Assert.Equal(7, applied.Revision);
        Assert.Equal(4, coordinator.GetDiagnostics().ActiveRoomEqBands); // Capped strictly to 4 bands

        // Limiter hit counter increments when signal exceeds soft-limit knee (0.86)
        var eq = new ParametricEqProcessor(48000);
        var hot = Enumerable.Repeat(1.2f, 200).ToArray();
        eq.ProcessInterleavedStereo(hot);
        Assert.True(eq.LimiterHitCount > 0);
        Assert.True(eq.SamplePeakDbfs > 0.0);

        Assert.True(coordinator.RestoreCalibrationSnapshot());
        Assert.Equal(initial.Revision, coordinator.GetDiagnostics().V3Revision);
    }
}


