using Microsoft.Extensions.Hosting;
using System.Collections.Concurrent;
using System.Net;
using System.Net.NetworkInformation;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;

namespace SyncBeat.Desktop;

// A temporary, separate LAN listener for QR iPhone calibration (v3.0).
// No native audio API, static web root, audio files, or API keys are exposed on LAN.
internal static class PhoneLink
{
    internal record Reading(int Delta, double[] Delays, int Quality);

    internal record RoomReadingV3(
        string Mode,
        string PlanVersion,
        int PositionIndex,
        int SampleRateHz,
        double DurationSec,
        int ClockDriftPpm,
        int ClipSamples,
        double NoiseFloorDbfs,
        int Delta,
        double[] Delays,
        int Quality,
        double RelativeLevelDb,
        bool LevelReliable,
        bool AgcWarning,
        double ARepeatDiffDb,
        double BRepeatDiffDb,
        double[] BandsHz,
        double[] MagA,
        double[] MagB,
        double[] MagSum,
        double[] SnrA,
        double[] SnrB,
        double[] SnrSum
    );

    private sealed class ArmRequest
    {
        public string Mode { get; set; } = "delay";
        public int PositionIndex { get; set; }
        public int TotalPositions { get; set; } = 1;
        public string? SpeakerA { get; set; }
        public string? SpeakerB { get; set; }
        public int RecordSec { get; set; } = 9;
        public string? SelectedIp { get; set; }
    }

    private sealed class Session
    {
        public string Token = Convert.ToHexString(RandomNumberGenerator.GetBytes(24));
        public byte[] TokenBytes = Array.Empty<byte>();
        public WebApplication? Host;
        public Reading? Report;
        public RoomReadingV3? ReportV3;
        public bool Seen;
        public int Round;
        public string Mode = "delay";
        public int PositionIndex;
        public int TotalPositions = 1;
        public string SpeakerA = "Loa A";
        public string SpeakerB = "Loa B";
        public int RecordSec = 9;
        public DateTimeOffset OpenedAt = DateTimeOffset.UtcNow;
        public DateTimeOffset ExpiresAt = DateTimeOffset.UtcNow.AddMinutes(5);
        public ConcurrentDictionary<string, List<DateTimeOffset>> RateBuckets = new();
    }

    private static readonly SemaphoreSlim Gate = new(1);
    private static readonly JsonSerializerOptions JsonOptions = new() { PropertyNameCaseInsensitive = true };
    private static Session? _active;

    private static bool IsPrivateIpv4(IPAddress ip)
    {
        var b = ip.GetAddressBytes();
        return b.Length == 4 && (b[0] == 10 || (b[0] == 192 && b[1] == 168) || (b[0] == 172 && b[1] >= 16 && b[1] <= 31));
    }

    private static bool FixedEquals(string? provided, byte[] expectedBytes)
    {
        if (string.IsNullOrEmpty(provided) || expectedBytes.Length == 0) return false;
        var a = Encoding.UTF8.GetBytes(provided);
        return a.Length == expectedBytes.Length && CryptographicOperations.FixedTimeEquals(a, expectedBytes);
    }

    private static bool IsLocalControl(HttpContext ctx) =>
        ctx.Request.Host.Value == "127.0.0.1:3000" &&
        ctx.Request.Headers["Origin"] == "http://127.0.0.1:3000" &&
        ctx.Request.Headers["X-Syncbeat"] == "phone";

    private static bool AllowRate(Session s, string ip)
    {
        var now = DateTimeOffset.UtcNow;
        var bucket = s.RateBuckets.GetOrAdd(ip, _ => new List<DateTimeOffset>());
        lock (bucket)
        {
            bucket.RemoveAll(t => (now - t).TotalSeconds > 60);
            if (bucket.Count >= 24) return false;
            bucket.Add(now);
            return true;
        }
    }

    internal static void Shutdown()
    {
        Gate.Wait();
        try
        {
            if (_active != null)
            {
                Close(_active).GetAwaiter().GetResult();
            }
        }
        catch { /* best effort shutdown */ }
        finally { Gate.Release(); }
    }

    private const string OfficialDefaultRelayUrl = "https://syncbeat-relay.tranhuuloc9a42009.workers.dev";

    internal static void Map(WebApplication ui)
    {
        ui.MapGet("/phone/config", (HttpContext ctx) =>
        {
            if (ctx.Request.Host.Value != "127.0.0.1:3000") return Results.StatusCode(403);
            string envRelayUrl = (Environment.GetEnvironmentVariable("SYNCBEAT_RELAY_URL") ?? "").Trim();
            return Results.Json(new
            {
                relayUrl = envRelayUrl,
                defaultRelayUrl = OfficialDefaultRelayUrl,
                source = string.IsNullOrEmpty(envRelayUrl) ? "official-default" : "env",
            });
        });

        ui.MapPost("/phone/{action}", async (HttpContext ctx, string action) =>
        {
            if (!IsLocalControl(ctx)) return Results.StatusCode(403);
            await Gate.WaitAsync();
            try
            {
                if (action == "open")
                {
                    ArmRequest? req = null;
                    if (ctx.Request.ContentLength is > 0 and <= 1024)
                    {
                        try { req = await JsonSerializer.DeserializeAsync<ArmRequest>(ctx.Request.Body, JsonOptions); } catch { }
                    }
                    return await Open(req?.SelectedIp);
                }

                var s = _active;
                if (s == null || DateTimeOffset.UtcNow > s.ExpiresAt || !FixedEquals(ctx.Request.Headers["X-Pair"], s.TokenBytes))
                    return Results.NotFound();

                if (action == "close")
                {
                    await Close(s);
                    return Results.Ok();
                }

                if (action == "renew")
                {
                    lock (s)
                    {
                        var hardMax = s.OpenedAt.AddMinutes(15);
                        var candidate = DateTimeOffset.UtcNow.AddMinutes(5);
                        s.ExpiresAt = candidate < hardMax ? candidate : hardMax;
                        return Results.Json(new { ok = true, expiresAtMs = s.ExpiresAt.ToUnixTimeMilliseconds() });
                    }
                }

                if (action == "arm")
                {
                    ArmRequest? req = null;
                    if (ctx.Request.ContentLength is > 0 and <= 2048)
                    {
                        try { req = await JsonSerializer.DeserializeAsync<ArmRequest>(ctx.Request.Body, JsonOptions); } catch { }
                    }
                    lock (s)
                    {
                        s.Round++;
                        s.Report = null;
                        s.ReportV3 = null;
                        s.Mode = req?.Mode == "v3-room" ? "v3-room" : "delay";
                        s.PositionIndex = Math.Clamp(req?.PositionIndex ?? 0, 0, 4);
                        s.TotalPositions = Math.Clamp(req?.TotalPositions ?? 1, 1, 5);
                        s.SpeakerA = string.IsNullOrWhiteSpace(req?.SpeakerA) ? "Loa A" : req!.SpeakerA![..Math.Min(48, req.SpeakerA!.Length)];
                        s.SpeakerB = string.IsNullOrWhiteSpace(req?.SpeakerB) ? "Loa B" : req!.SpeakerB![..Math.Min(48, req.SpeakerB!.Length)];
                        s.RecordSec = Math.Clamp(req?.RecordSec ?? (s.Mode == "v3-room" ? 20 : 9), 5, 35);
                        return Results.Json(new
                        {
                            seen = s.Seen,
                            round = s.Round,
                            mode = s.Mode,
                            recordSec = s.RecordSec,
                            expiresAtMs = s.ExpiresAt.ToUnixTimeMilliseconds()
                        });
                    }
                }

                lock (s)
                {
                    return Results.Json(new
                    {
                        seen = s.Seen,
                        round = s.Round,
                        mode = s.Mode,
                        report = s.Report,
                        reportV3 = s.ReportV3,
                        expiresAtMs = s.ExpiresAt.ToUnixTimeMilliseconds()
                    });
                }
            }
            finally { Gate.Release(); }
        });
    }

    private static async Task Close(Session s)
    {
        if (_active == s) _active = null;
        if (s.Host != null)
        {
            try { await s.Host.StopAsync(TimeSpan.FromSeconds(2)); } catch { }
            try { await s.Host.DisposeAsync(); } catch { }
            s.Host = null;
        }
    }

    private static async Task<IResult> Open(string? requestedIp)
    {
        if (_active != null) await Close(_active);

        var adapterIps = NetworkInterface.GetAllNetworkInterfaces()
            .Where(n => n.OperationalStatus == OperationalStatus.Up &&
                (n.NetworkInterfaceType == NetworkInterfaceType.Wireless80211 || n.NetworkInterfaceType == NetworkInterfaceType.Ethernet))
            .OrderByDescending(n => n.GetIPProperties().GatewayAddresses.Count > 0)
            .SelectMany(n => n.GetIPProperties().UnicastAddresses
                .Where(u => IsPrivateIpv4(u.Address))
                .Select(u => new { Ip = u.Address, Name = n.Name }))
            .DistinctBy(x => x.Ip)
            .ToArray();

        if (adapterIps.Length == 0)
            return Results.BadRequest(new { error = "Không tìm thấy địa chỉ IPv4 mạng riêng (Wi-Fi/Ethernet)." });

        var bindIps = adapterIps.Select(x => x.Ip).ToArray();
        if (!string.IsNullOrWhiteSpace(requestedIp) && IPAddress.TryParse(requestedIp, out var chosen) && bindIps.Any(ip => ip.Equals(chosen)))
        {
            bindIps = [chosen];
        }

        var s = new Session();
        s.TokenBytes = Encoding.UTF8.GetBytes(s.Token);

        var builder = WebApplication.CreateBuilder(Array.Empty<string>());
        builder.Logging.ClearProviders();
        builder.WebHost.ConfigureKestrel(o =>
        {
            // Strict request size cap: 4096 bytes fits worst-case RoomReadingV3 (~1350 bytes) with margin.
            o.Limits.MaxRequestBodySize = 4096;
            o.Limits.MaxConcurrentConnections = 12;
            foreach (var ip in bindIps) o.Listen(ip, 48732);
        });

        var web = builder.Build();
        var root = "/" + s.Token + "/";
        var folder = Path.Combine(AppContext.BaseDirectory, "wwwroot");

        web.Use(async (ctx, next) =>
        {
            ctx.Response.Headers["Cache-Control"] = "no-store";
            ctx.Response.Headers["Referrer-Policy"] = "no-referrer";
            ctx.Response.Headers["Content-Security-Policy"] = "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'";
            if (DateTimeOffset.UtcNow > s.ExpiresAt ||
                ctx.Connection.RemoteIpAddress is not IPAddress ip || !IsPrivateIpv4(ip) ||
                ctx.Request.Host.Value != $"{ctx.Connection.LocalIpAddress}:48732")
            {
                ctx.Response.StatusCode = 403;
                return;
            }
            await next();
        });

        web.MapGet(root, () => Results.File(Path.Combine(folder, "phone.html"), "text/html; charset=utf-8"));
        foreach (var file in new[] { "phone-signal.js", "phone-page.js", "phone-worker.js", "phone-live-worklet.js" })
        {
            var fileName = file;
            web.MapGet(root + fileName, () => Results.File(Path.Combine(folder, fileName), "text/javascript; charset=utf-8"));
        }

        web.MapGet(root + "state", () =>
        {
            lock (s)
            {
                s.Seen = true;
                return Results.Json(new
                {
                    round = s.Round,
                    done = s.Report != null || s.ReportV3 != null,
                    mode = s.Mode,
                    positionIndex = s.PositionIndex,
                    totalPositions = s.TotalPositions,
                    speakerA = s.SpeakerA,
                    speakerB = s.SpeakerB,
                    recordSec = s.RecordSec,
                    expiresAtMs = s.ExpiresAt.ToUnixTimeMilliseconds()
                });
            }
        });

        // Legacy v2.3 delay-only report endpoint (strictly <= 2048 bytes)
        web.MapPost(root + "report/{round:int}", (HttpContext ctx, int round, Reading reading) =>
        {
            var remoteIp = ctx.Connection.RemoteIpAddress?.ToString() ?? "unknown";
            if (!AllowRate(s, remoteIp)) return Results.StatusCode(429);
            if ((ctx.Request.ContentLength ?? 0) > 2048 ||
                ctx.Request.Headers["Origin"] != "http://" + ctx.Request.Host.Value ||
                reading.Delays is not { Length: >= 3 and <= 40 } ||
                reading.Quality is < 14 or > 100 ||
                reading.Delta is < -300 or > 300 ||
                reading.Delays.Any(v => !double.IsFinite(v) || Math.Abs(v - reading.Delta) > 5))
                return Results.BadRequest();

            lock (s)
            {
                if (round <= 0 || round != s.Round || s.Report != null || s.ReportV3 != null)
                    return Results.Conflict();
                s.Report = reading;
                return Results.Ok();
            }
        });

        // v3.0 full room measurement report endpoint (strictly <= 4096 bytes)
        web.MapPost(root + "report-v3/{round:int}", (HttpContext ctx, int round, RoomReadingV3 reading) =>
        {
            var remoteIp = ctx.Connection.RemoteIpAddress?.ToString() ?? "unknown";
            if (!AllowRate(s, remoteIp)) return Results.StatusCode(429);
            if (ctx.Request.Headers["Origin"] != "http://" + ctx.Request.Host.Value ||
                reading.Mode != "v3-room" ||
                reading.Delays is not { Length: >= 3 and <= 40 } ||
                reading.Quality is < 14 or > 100 ||
                reading.Delta is < -300 or > 300 ||
                reading.Delays.Any(v => !double.IsFinite(v) || Math.Abs(v - reading.Delta) > 5) ||
                !double.IsFinite(reading.RelativeLevelDb) || Math.Abs(reading.RelativeLevelDb) > 30 ||
                !double.IsFinite(reading.NoiseFloorDbfs) || reading.NoiseFloorDbfs is < -130 or > 0 ||
                reading.BandsHz is not { Length: >= 10 and <= 32 } ||
                reading.MagA?.Length != reading.BandsHz.Length ||
                reading.MagB?.Length != reading.BandsHz.Length ||
                reading.MagSum?.Length != reading.BandsHz.Length ||
                reading.SnrA?.Length != reading.BandsHz.Length ||
                reading.SnrB?.Length != reading.BandsHz.Length ||
                reading.SnrSum?.Length != reading.BandsHz.Length ||
                reading.MagA.Any(v => !double.IsFinite(v) || v is < -120 or > 24) ||
                reading.MagB.Any(v => !double.IsFinite(v) || v is < -120 or > 24) ||
                reading.MagSum.Any(v => !double.IsFinite(v) || v is < -120 or > 24))
                return Results.BadRequest();

            lock (s)
            {
                if (round <= 0 || round != s.Round || s.Report != null || s.ReportV3 != null)
                    return Results.Conflict();
                s.ReportV3 = reading;
                return Results.Ok();
            }
        });

        try { await web.StartAsync(); }
        catch { await web.DisposeAsync(); return Results.StatusCode(503); }

        s.Host = web;
        _active = s;

        _ = Task.Run(async () =>
        {
            while (true)
            {
                await Task.Delay(TimeSpan.FromSeconds(15));
                await Gate.WaitAsync();
                try
                {
                    if (_active != s) return;
                    if (DateTimeOffset.UtcNow >= s.ExpiresAt)
                    {
                        await Close(s);
                        return;
                    }
                }
                finally { Gate.Release(); }
            }
        });

        return Results.Json(new
        {
            token = s.Token,
            expiresAtMs = s.ExpiresAt.ToUnixTimeMilliseconds(),
            urls = bindIps.Select(ip => $"http://{ip}:48732{root}"),
            adapters = adapterIps.Select(a => new { ip = a.Ip.ToString(), name = a.Name })
        });
    }
}
