using System.Net;
using System.Net.WebSockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace SyncBeat.Native;

/// <summary>
/// SYNCBEAT 3D Windows Native Audio Engine (v2.0.0).
/// Binds strictly to loopback 127.0.0.1:48731 with Origin allowlist, per-launch
/// 256-bit in-memory session token verification, payload size limits, and real
/// WASAPI multi-endpoint PCM fan-out + Process Loopback + streaming FLAC + 24-band EQ.
/// </summary>
public static class Program
{
    private const string ListenPrefix = "http://127.0.0.1:48731/";
    private const int MaxBodyBytes = 256 * 1024;
    private const int MaxAdviseBodyBytes = 640 * 1024; // Fits sanitized metrics + optional EXIF-stripped room photo
    private const int MaxConcurrentSseClients = 4;

    private static readonly HashSet<string> AllowedOrigins = new(StringComparer.OrdinalIgnoreCase)
    {
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "http://localhost:4173",
        "http://127.0.0.1:4173"
    };

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNameCaseInsensitive = true,
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase
    };

    private static int _activeSseClients;
    private static readonly SemaphoreSlim PcmSocketGate = new(1, 1);

    public static async Task Main(string[] args)
    {
        Console.OutputEncoding = Encoding.UTF8;
        Console.WriteLine($"SYNCBEAT 3D — Windows Native Audio Engine v{PlaybackCoordinator.EngineVersion}");
        Console.WriteLine($"Loopback endpoint: {ListenPrefix}");
        Console.WriteLine($"Process Loopback (Win10 20348+ / Win11): {(ProcessLoopbackSource.IsOsSupported ? "SUPPORTED" : "UNSUPPORTED_OS (use Web Fallback)")}");
        Console.WriteLine("Press Ctrl+C to stop safely and release WASAPI render sessions.");

        // Cryptographically random per-launch token (held strictly in RAM, never printed to logs)
        byte[] sessionTokenBytes = RandomNumberGenerator.GetBytes(32);
        string sessionToken = Convert.ToBase64String(sessionTokenBytes);
        byte[] sessionTokenUtf8 = Encoding.UTF8.GetBytes(sessionToken);

        using var cts = new CancellationTokenSource();
        Console.CancelKeyPress += (_, e) =>
        {
            e.Cancel = true;
            cts.Cancel();
        };

        using var coordinator = new PlaybackCoordinator();
        using var listener = new HttpListener();
        listener.Prefixes.Add(ListenPrefix);

        try
        {
            listener.Start();
        }
        catch (HttpListenerException ex)
        {
            Console.Error.WriteLine($"Failed to bind {ListenPrefix} (code {ex.ErrorCode}). Is another SYNCBEAT Native Engine already running?");
            Environment.ExitCode = 1;
            return;
        }

        while (!cts.Token.IsCancellationRequested)
        {
            HttpListenerContext context;
            try
            {
                context = await listener.GetContextAsync().WaitAsync(cts.Token);
            }
            catch (OperationCanceledException)
            {
                break;
            }
            catch
            {
                continue;
            }

            _ = Task.Run(() => HandleRequestAsync(context, coordinator, sessionToken, sessionTokenUtf8, cts.Token), cts.Token);
        }

        listener.Stop();
    }

    private static async Task HandleRequestAsync(
        HttpListenerContext context,
        PlaybackCoordinator coordinator,
        string sessionToken,
        byte[] sessionTokenUtf8,
        CancellationToken ct)
    {
        var req = context.Request;
        var res = context.Response;
        string path = req.Url?.AbsolutePath ?? "/";
        string method = req.HttpMethod.ToUpperInvariant();

        try
        {
            // 1. Strict Origin allowlist enforcement (prevents drive-by localhost CSRF)
            string? origin = req.Headers["Origin"];
            if (!string.IsNullOrEmpty(origin))
            {
                if (!AllowedOrigins.Contains(origin))
                {
                    await WriteJsonAsync(res, 403, new { error = "Origin not allowed", code = "ORIGIN_FORBIDDEN" }, ct);
                    return;
                }
                res.AddHeader("Access-Control-Allow-Origin", origin);
                res.AddHeader("Vary", "Origin");
                res.AddHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
                res.AddHeader("Access-Control-Allow-Headers", "Content-Type, X-SyncBeat-Token");
            }

            if (method == "OPTIONS")
            {
                res.StatusCode = 204;
                res.Close();
                return;
            }

            // 2. Public minimal health endpoint
            if (path == "/api/health" && method == "GET")
            {
                await WriteJsonAsync(res, 200, new
                {
                    engine = "syncbeat-native",
                    version = PlaybackCoordinator.EngineVersion,
                    os = Environment.OSVersion.VersionString,
                    processLoopbackSupported = ProcessLoopbackSource.IsOsSupported,
                    parametricEqMaxBands = ParametricEqProcessor.MaxBands,
                    tokenRequired = true
                }, ct);
                return;
            }

            // 3. Session token bootstrap (requires allowlisted localhost Origin header)
            if (path == "/api/session/bootstrap" && method == "POST")
            {
                if (string.IsNullOrEmpty(origin) || !AllowedOrigins.Contains(origin))
                {
                    await WriteJsonAsync(res, 403, new { error = "Loopback frontend origin required", code = "ORIGIN_REQUIRED" }, ct);
                    return;
                }
                await WriteJsonAsync(res, 200, new
                {
                    ok = true,
                    token = sessionToken,
                    header = "X-SyncBeat-Token"
                }, ct);
                return;
            }

            // 4. Capabilities & Read-only telemetry endpoints
            if (path == "/api/capabilities" && method == "GET")
            {
                await WriteJsonAsync(res, 200, new
                {
                    apiVersion = "2.0",
                    osVersion = Environment.OSVersion.VersionString,
                    wasapiSharedEventDriven = true,
                    processLoopbackSupported = ProcessLoopbackSource.IsOsSupported,
                    mediaFoundationFlac = true,
                    maxParametricEqBands = ParametricEqProcessor.MaxBands,
                    limiterCeilingDbfs = -0.5,
                    loopbackOnly = true
                }, ct);
                return;
            }

            if (path == "/api/devices" && method == "GET")
            {
                var devices = coordinator.Devices.ListRenderEndpoints(includeUnplugged: true);
                await WriteJsonAsync(res, 200, new { count = devices.Length, devices }, ct);
                return;
            }

            if (path == "/api/sessions" && method == "GET")
            {
                var sessions = BrowserSessionDetector.EnumerateActiveSessions();
                await WriteJsonAsync(res, 200, new { count = sessions.Length, sessions }, ct);
                return;
            }

            if (path == "/api/diagnostics" && method == "GET")
            {
                await WriteJsonAsync(res, 200, coordinator.GetDiagnostics(), ct);
                return;
            }

            if (path == "/api/dsp/v3" && method == "GET")
            {
                await WriteJsonAsync(res, 200, coordinator.FanOut.CaptureV3Snapshot(), ct);
                return;
            }

            if (path == "/api/ckey/status" && method == "GET")
            {
                await WriteJsonAsync(res, 200, coordinator.Ckey.GetStatus(), ct);
                return;
            }

            if (path == "/api/ckey/models" && method == "GET")
            {
                if (!VerifyToken(req.Headers["X-SyncBeat-Token"], sessionTokenUtf8))
                {
                    await WriteJsonAsync(res, 401, new { error = "Missing or invalid session token", code = "UNAUTHORIZED" }, ct);
                    return;
                }
                var (ok, models, err) = await coordinator.Ckey.ListModelsAsync(ct);
                await WriteJsonAsync(res, ok ? 200 : 422, new { ok, models, error = err }, ct);
                return;
            }

            if (path == "/api/pcm" && method == "GET" && req.IsWebSocketRequest)
            {
                if (origin == null || !AllowedOrigins.Contains(origin))
                {
                    await WriteJsonAsync(res, 403, new { error = "Origin required" }, ct);
                    return;
                }
                await HandlePcmSocketAsync(context, coordinator, sessionTokenUtf8, ct);
                return;
            }

            // 5. Bounded Server-Sent Events stream for real-time telemetry (no polling flood)
            if (path == "/api/events" && method == "GET")
            {
                await HandleSseAsync(res, coordinator, ct);
                return;
            }

            // 6. All mutating routes MUST authenticate via X-SyncBeat-Token + JSON Content-Type + size cap
            if (method == "POST")
            {
                if (!VerifyToken(req.Headers["X-SyncBeat-Token"], sessionTokenUtf8))
                {
                    await WriteJsonAsync(res, 401, new { error = "Missing or invalid session token", code = "UNAUTHORIZED" }, ct);
                    return;
                }

                int maxBytes = path == "/api/ckey/advise" ? MaxAdviseBodyBytes : MaxBodyBytes;
                string? body = await ReadBoundedJsonBodyAsync(req, ct, maxBytes);
                if (body == null)
                {
                    await WriteJsonAsync(res, 413, new { error = "Payload too large or invalid Content-Type", code = "INVALID_BODY" }, ct);
                    return;
                }

                await DispatchPostAsync(path, body, coordinator, res, ct);
                return;
            }

            await WriteJsonAsync(res, 404, new { error = "Endpoint not found", code = "NOT_FOUND" }, ct);
        }
        catch (JsonException)
        {
            await WriteJsonAsync(res, 400, new { error = "Malformed JSON payload", code = "BAD_JSON" }, ct);
        }
        catch
        {
            // Never leak stack traces or internal file paths
            await WriteJsonAsync(res, 500, new { error = "Internal engine error", code = "INTERNAL_ERROR" }, ct);
        }
    }

    private static async Task HandlePcmSocketAsync(HttpListenerContext context, PlaybackCoordinator coordinator, byte[] token, CancellationToken ct)
    {
        using var socket = (await context.AcceptWebSocketAsync(null)).WebSocket;
        var data = new byte[32768];
        Guid session = Guid.Empty;
        bool ownsGate = false;
        try
        {
            using var authTimeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
            authTimeout.CancelAfter(TimeSpan.FromSeconds(5));
            var auth = await socket.ReceiveAsync(new ArraySegment<byte>(data), authTimeout.Token);
            if (auth.MessageType != WebSocketMessageType.Text || !auth.EndOfMessage ||
                !VerifyToken(Encoding.UTF8.GetString(data, 0, auth.Count), token))
                return;
            ownsGate = await PcmSocketGate.WaitAsync(TimeSpan.FromSeconds(3), ct);
            if (!ownsGate) return;
            session = coordinator.BeginWebPcm();
            await socket.SendAsync(new ArraySegment<byte>(Encoding.UTF8.GetBytes("ready")), WebSocketMessageType.Text, true, ct);
            while (socket.State == WebSocketState.Open && !ct.IsCancellationRequested)
            {
                int count = 0;
                WebSocketReceiveResult packet;
                using var idleTimeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
                idleTimeout.CancelAfter(TimeSpan.FromSeconds(8));
                do
                {
                    if (count == data.Length) return;
                    packet = await socket.ReceiveAsync(new ArraySegment<byte>(data, count, data.Length - count), idleTimeout.Token);
                    if (packet.MessageType != WebSocketMessageType.Binary) return;
                    count += packet.Count;
                } while (!packet.EndOfMessage);
                if (count == 0 || count % 8 != 0) return;
                if (!PushPcmBytes(coordinator, session, data, count)) return;
            }
        }
        catch (OperationCanceledException) { }
        catch (WebSocketException) { }
        finally
        {
            if (session != Guid.Empty) coordinator.EndWebPcm(session);
            if (ownsGate) PcmSocketGate.Release();
            socket.Abort();
        }
    }

    private static bool PushPcmBytes(PlaybackCoordinator coordinator, Guid session, byte[] data, int count)
    {
        var samples = MemoryMarshal.Cast<byte, float>(data.AsSpan(0, count));
        for (int i = 0; i < samples.Length; i++)
            samples[i] = float.IsFinite(samples[i]) ? Math.Clamp(samples[i], -1f, 1f) : 0f;
        return coordinator.PushWebPcm(session, samples);
    }

    private static async Task DispatchPostAsync(
        string path,
        string body,
        PlaybackCoordinator coordinator,
        HttpListenerResponse res,
        CancellationToken ct)
    {
        if (path == "/api/outputs/attach")
        {
            var req = JsonSerializer.Deserialize<AttachOutputRequest>(body, JsonOptions);
            if (req == null || string.IsNullOrWhiteSpace(req.EndpointId))
            {
                await WriteJsonAsync(res, 400, new { error = "endpointId is required", code = "INVALID_INPUT" }, ct);
                return;
            }
            var (ok, branch, err) = coordinator.AttachOutput(new SpeakerBranchSettings(
                EndpointId: req.EndpointId,
                FriendlyName: req.FriendlyName ?? string.Empty,
                Volume: req.Volume ?? 0.85f,
                Muted: req.Muted ?? false,
                ChannelRole: req.ChannelRole ?? "stereo",
                ManualDelayMs: req.ManualDelayMs ?? 0.0,
                CompensationDelayMs: req.CompensationDelayMs ?? 0.0
            ));
            await WriteJsonAsync(res, ok ? 200 : 422, new { ok, branch, error = err }, ct);
            return;
        }

        if (path == "/api/outputs/detach")
        {
            var req = JsonSerializer.Deserialize<EndpointIdRequest>(body, JsonOptions);
            if (req == null || string.IsNullOrWhiteSpace(req.EndpointId))
            {
                await WriteJsonAsync(res, 400, new { error = "endpointId is required", code = "INVALID_INPUT" }, ct);
                return;
            }
            bool removed = coordinator.DetachOutput(req.EndpointId);
            await WriteJsonAsync(res, 200, new { ok = true, removed }, ct);
            return;
        }

        if (path == "/api/outputs/update")
        {
            var req = JsonSerializer.Deserialize<AttachOutputRequest>(body, JsonOptions);
            if (req == null || string.IsNullOrWhiteSpace(req.EndpointId))
            {
                await WriteJsonAsync(res, 400, new { error = "endpointId is required", code = "INVALID_INPUT" }, ct);
                return;
            }
            bool updated = coordinator.UpdateOutput(
                req.EndpointId,
                req.Volume,
                req.Muted,
                req.ChannelRole,
                req.ManualDelayMs,
                req.CompensationDelayMs);
            await WriteJsonAsync(res, updated ? 200 : 404, new { ok = updated }, ct);
            return;
        }

        if (path == "/api/master/volume")
        {
            var req = JsonSerializer.Deserialize<MasterVolumeRequest>(body, JsonOptions);
            if (req == null)
            {
                await WriteJsonAsync(res, 400, new { error = "Invalid volume payload", code = "INVALID_INPUT" }, ct);
                return;
            }
            coordinator.FanOut.SetMasterVolume(req.Volume, req.Muted);
            await WriteJsonAsync(res, 200, new { ok = true }, ct);
            return;
        }

        if (path == "/api/sources/select")
        {
            var req = JsonSerializer.Deserialize<SelectSourceRequest>(body, JsonOptions);
            if (req == null || string.IsNullOrWhiteSpace(req.Kind))
            {
                await WriteJsonAsync(res, 400, new { error = "source kind is required", code = "INVALID_INPUT" }, ct);
                return;
            }

            switch (req.Kind.ToLowerInvariant())
            {
                case "youtube-process":
                {
                    var (ok, err) = await coordinator.SelectProcessLoopbackAsync(req.ProcessId);
                    await WriteJsonAsync(res, ok ? 200 : 422, new { ok, error = err, source = coordinator.GetSourceStatus() }, ct);
                    return;
                }
                case "flac-file":
                {
                    var (ok, err) = coordinator.SelectFlacFile(req.FilePath ?? string.Empty);
                    await WriteJsonAsync(res, ok ? 200 : 422, new { ok, error = err, source = coordinator.GetSourceStatus() }, ct);
                    return;
                }
                case "test-tone":
                {
                    string? epA = req.EndpointA ?? req.EndpointId;
                    string? epB = req.EndpointB;
                    if (epA != null && (!coordinator.FanOut.TryGetBranch(epA, out var testBranch) || testBranch == null || !testBranch.Sink.IsRunning))
                    {
                        await WriteJsonAsync(res, 422, new { ok = false, error = "Loa A chưa mở được WASAPI." }, ct);
                        return;
                    }
                    if (epB != null && (!coordinator.FanOut.TryGetBranch(epB, out var testBranchB) || testBranchB == null || !testBranchB.Sink.IsRunning))
                    {
                        await WriteJsonAsync(res, 422, new { ok = false, error = "Loa B chưa mở được WASAPI." }, ct);
                        return;
                    }
                    if (!string.IsNullOrWhiteSpace(req.SignalKind))
                    {
                        var kind = req.SignalKind.ToLowerInvariant() switch
                        {
                            "phone-room-v3" => ProbeSignalKind.PhoneRoomV3,
                            "phone-delay" => ProbeSignalKind.PhoneDelay,
                            "ear-click" => ProbeSignalKind.EarClick,
                            _ => ProbeSignalKind.Sine
                        };
                        var filterMode = string.Equals(req.FilterMode, "verify", StringComparison.OrdinalIgnoreCase)
                            ? ProbeFilterMode.Verify
                            : ProbeFilterMode.Baseline;
                        coordinator.StartProbe(kind, req.FrequencyHz ?? 440.0, req.DurationSec ?? 5.0, epA, epB, filterMode);
                    }
                    else
                    {
                        coordinator.StartTestTone(req.FrequencyHz ?? 440.0, req.DurationSec ?? 5.0, epA);
                    }
                    await WriteJsonAsync(res, 200, new { ok = true, source = coordinator.GetSourceStatus() }, ct);
                    return;
                }
                default:
                    await WriteJsonAsync(res, 400, new { error = "Unsupported source kind", code = "INVALID_SOURCE" }, ct);
                    return;
            }
        }

        if (path == "/api/playback/play")
        {
            coordinator.ResumeActiveSource();
            await WriteJsonAsync(res, 200, new { ok = true, source = coordinator.GetSourceStatus() }, ct);
            return;
        }

        if (path == "/api/playback/pause")
        {
            coordinator.PauseActiveSource();
            await WriteJsonAsync(res, 200, new { ok = true, source = coordinator.GetSourceStatus() }, ct);
            return;
        }

        if (path == "/api/playback/stop")
        {
            coordinator.StopAllSources();
            await WriteJsonAsync(res, 200, new { ok = true, source = coordinator.GetSourceStatus() }, ct);
            return;
        }

        if (path == "/api/playback/seek")
        {
            var req = JsonSerializer.Deserialize<SeekRequest>(body, JsonOptions);
            if (req != null) coordinator.SeekActiveSource(req.PositionSec);
            await WriteJsonAsync(res, 200, new { ok = true, source = coordinator.GetSourceStatus() }, ct);
            return;
        }

        if (path == "/api/sync/manual")
        {
            var req = JsonSerializer.Deserialize<ManualSyncRequest>(body, JsonOptions);
            if (req == null || string.IsNullOrWhiteSpace(req.EndpointId))
            {
                await WriteJsonAsync(res, 400, new { error = "endpointId is required", code = "INVALID_INPUT" }, ct);
                return;
            }
            bool ok = coordinator.UpdateManualDelay(req.EndpointId, req.ManualDelayMs, req.CompensationDelayMs);
            await WriteJsonAsync(res, ok ? 200 : 404, new { ok }, ct);
            return;
        }

        if (path == "/api/eq/master")
        {
            var dto = JsonSerializer.Deserialize<ParametricEqDto>(body, JsonOptions);
            if (dto == null)
            {
                await WriteJsonAsync(res, 400, new { error = "Invalid EQ payload", code = "INVALID_INPUT" }, ct);
                return;
            }
            coordinator.FanOut.UpdateMasterEq(dto);
            await WriteJsonAsync(res, 200, new
            {
                ok = true,
                target = "master",
                sampleRateHz = MasterTimeline.MasterSampleRate,
                bandCount = dto.Bands?.Length ?? 0,
                clipping = coordinator.FanOut.MasterEq.IsClipping
            }, ct);
            return;
        }

        if (path.StartsWith("/api/eq/speaker/", StringComparison.OrdinalIgnoreCase))
        {
            string speakerId = Uri.UnescapeDataString(path["/api/eq/speaker/".Length..]);
            var dto = JsonSerializer.Deserialize<ParametricEqDto>(body, JsonOptions);
            if (dto == null || string.IsNullOrWhiteSpace(speakerId))
            {
                await WriteJsonAsync(res, 400, new { error = "Invalid speaker EQ payload", code = "INVALID_INPUT" }, ct);
                return;
            }
            coordinator.FanOut.UpdateSpeakerEq(speakerId, dto);
            int branchSr = coordinator.FanOut.TryGetBranch(speakerId, out var br) && br != null
                ? br.SampleRate
                : MasterTimeline.MasterSampleRate;
            await WriteJsonAsync(res, 200, new
            {
                ok = true,
                target = speakerId,
                sampleRateHz = branchSr,
                bandCount = dto.Bands?.Length ?? 0
            }, ct);
            return;
        }

        if (path == "/api/calibration/snapshot")
        {
            var snap = coordinator.CaptureCalibrationSnapshot();
            await WriteJsonAsync(res, 200, new { ok = true, snapshot = snap }, ct);
            return;
        }

        if (path == "/api/calibration/restore")
        {
            bool restored = coordinator.RestoreCalibrationSnapshot();
            await WriteJsonAsync(res, 200, new { ok = restored }, ct);
            return;
        }

        if (path == "/api/dsp/v3")
        {
            var req = JsonSerializer.Deserialize<ApplyV3DspRequest>(body, JsonOptions);
            if (req == null)
            {
                await WriteJsonAsync(res, 400, new { error = "Invalid DSP v3 payload", code = "INVALID_INPUT" }, ct);
                return;
            }
            var snapshot = coordinator.ApplyV3Dsp(req.Master ?? new MasterV3LayerDto(), req.Speakers);
            await WriteJsonAsync(res, 200, new { ok = true, snapshot }, ct);
            return;
        }

        if (path == "/api/dsp/v3/reset")
        {
            coordinator.ResetV3Dsp();
            await WriteJsonAsync(res, 200, new { ok = true, snapshot = coordinator.FanOut.CaptureV3Snapshot() }, ct);
            return;
        }

        if (path == "/api/ckey/config")
        {
            var req = JsonSerializer.Deserialize<CkeyConfigRequest>(body, JsonOptions);
            if (req == null)
            {
                await WriteJsonAsync(res, 400, new { error = "Invalid CKEY config payload", code = "INVALID_INPUT" }, ct);
                return;
            }
            var (ok, status, message) = await coordinator.Ckey.ConfigureAsync(req, ct);
            await WriteJsonAsync(res, ok ? 200 : 422, new { ok, status, message }, ct);
            return;
        }

        if (path == "/api/ckey/advise")
        {
            var req = JsonSerializer.Deserialize<PlacementAdviseRequest>(body, JsonOptions);
            if (req == null)
            {
                await WriteJsonAsync(res, 400, new { error = "Invalid advise payload", code = "INVALID_INPUT" }, ct);
                return;
            }
            var advice = await coordinator.Ckey.AdvisePlacementAsync(req, ct);
            await WriteJsonAsync(res, 200, new { ok = true, advice }, ct);
            return;
        }

        await WriteJsonAsync(res, 404, new { error = "Endpoint not found", code = "NOT_FOUND" }, ct);
    }

    private static async Task HandleSseAsync(HttpListenerResponse res, PlaybackCoordinator coordinator, CancellationToken ct)
    {
        if (Interlocked.Increment(ref _activeSseClients) > MaxConcurrentSseClients)
        {
            Interlocked.Decrement(ref _activeSseClients);
            await WriteJsonAsync(res, 429, new { error = "Too many event streams", code = "TOO_MANY_STREAMS" }, ct);
            return;
        }

        try
        {
            res.StatusCode = 200;
            res.ContentType = "text/event-stream; charset=utf-8";
            res.AddHeader("Cache-Control", "no-cache");

            while (!ct.IsCancellationRequested)
            {
                string json = JsonSerializer.Serialize(coordinator.GetDiagnostics(), JsonOptions);
                byte[] chunk = Encoding.UTF8.GetBytes($"event: diagnostics\ndata: {json}\n\n");
                await res.OutputStream.WriteAsync(chunk, ct);
                await res.OutputStream.FlushAsync(ct);
                await Task.Delay(250, ct);
            }
        }
        catch
        {
            // Client disconnected cleanly
        }
        finally
        {
            Interlocked.Decrement(ref _activeSseClients);
            try { res.Close(); } catch { /* ignore */ }
        }
    }

    private static bool VerifyToken(string? provided, byte[] expectedUtf8)
    {
        if (string.IsNullOrEmpty(provided)) return false;
        byte[] providedUtf8 = Encoding.UTF8.GetBytes(provided);
        if (providedUtf8.Length != expectedUtf8.Length) return false;
        return CryptographicOperations.FixedTimeEquals(providedUtf8, expectedUtf8);
    }

    private static async Task<string?> ReadBoundedJsonBodyAsync(HttpListenerRequest req, CancellationToken ct, int maxBytes = MaxBodyBytes)
    {
        if (req.ContentLength64 > maxBytes) return null;
        string ctHeader = req.ContentType ?? string.Empty;
        if (req.HasEntityBody && !ctHeader.Contains("application/json", StringComparison.OrdinalIgnoreCase))
            return null;

        using var ms = new MemoryStream();
        var buffer = new byte[8192];
        int total = 0;
        while (true)
        {
            int read = await req.InputStream.ReadAsync(buffer, ct);
            if (read <= 0) break;
            total += read;
            if (total > maxBytes) return null;
            ms.Write(buffer, 0, read);
        }
        return total == 0 ? "{}" : Encoding.UTF8.GetString(ms.ToArray());
    }

    private static async Task WriteJsonAsync(HttpListenerResponse res, int statusCode, object payload, CancellationToken ct)
    {
        try
        {
            res.StatusCode = statusCode;
            res.ContentType = "application/json; charset=utf-8";
            byte[] bytes = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(payload, JsonOptions));
            await res.OutputStream.WriteAsync(bytes, ct);
        }
        catch
        {
            // Client closed early
        }
        finally
        {
            try { res.Close(); } catch { /* ignore */ }
        }
    }

    private sealed record AttachOutputRequest(
        string EndpointId,
        string? FriendlyName,
        float? Volume,
        bool? Muted,
        string? ChannelRole,
        double? ManualDelayMs,
        double? CompensationDelayMs);

    private sealed record EndpointIdRequest(string EndpointId);
    private sealed record MasterVolumeRequest(float Volume, bool Muted);
    private sealed record SelectSourceRequest(string Kind, uint? ProcessId, string? FilePath, double? FrequencyHz, double? DurationSec, string? EndpointId, string? SignalKind = null, string? EndpointA = null, string? EndpointB = null, string? FilterMode = null);
    private sealed record ApplyV3DspRequest(MasterV3LayerDto? Master, Dictionary<string, SpeakerV3LayerDto>? Speakers);
    private sealed record SeekRequest(double PositionSec);
    private sealed record ManualSyncRequest(string EndpointId, double ManualDelayMs, double? CompensationDelayMs);
}

