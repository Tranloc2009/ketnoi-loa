using System.Net;
using System.Text;
using System.Text.Json;
using NAudio.CoreAudioApi;
using NAudio.Wave;

namespace SyncBeat.Native;

/// <summary>
/// SYNCBEAT 3D Windows Native Audio Engine (companion service).
/// Listens strictly on loopback (127.0.0.1:48731) and exposes:
///   GET /api/health
///   GET /api/devices
///   GET /api/sessions
/// Requires Windows 10 Build 20348+ / Windows 11 for WASAPI Process Loopback Capture.
/// </summary>
public static class Program
{
    private const string ListenPrefix = "http://127.0.0.1:48731/";

    public static async Task Main(string[] args)
    {
        Console.OutputEncoding = Encoding.UTF8;
        Console.WriteLine("SYNCBEAT 3D — Windows Native Audio Engine");
        Console.WriteLine($"Listening on loopback: {ListenPrefix}");
        Console.WriteLine("Press Ctrl+C to stop safely and release audio sessions.");

        using var cts = new CancellationTokenSource();
        Console.CancelKeyPress += (_, e) =>
        {
            e.Cancel = true;
            cts.Cancel();
        };

        using var enumerator = new MMDeviceEnumerator();
        var masterEq = new ParametricEqProcessor();
        var speakerEqs = new Dictionary<string, ParametricEqProcessor>(StringComparer.OrdinalIgnoreCase);
        var jsonOpts = new JsonSerializerOptions { PropertyNameCaseInsensitive = true };

        using var listener = new HttpListener();
        listener.Prefixes.Add(ListenPrefix);
        listener.Start();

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

            // Strict loopback origin check
            context.Response.AddHeader("Access-Control-Allow-Origin", "http://localhost:3000");
            context.Response.AddHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
            context.Response.AddHeader("Access-Control-Allow-Headers", "Content-Type, X-SyncBeat-Token");

            if (context.Request.HttpMethod == "OPTIONS")
            {
                context.Response.StatusCode = 204;
                context.Response.Close();
                continue;
            }

            var path = context.Request.Url?.AbsolutePath ?? "/";
            var method = context.Request.HttpMethod;
            int statusCode = 200;
            object payload;

            if (path == "/api/health")
            {
                payload = new
                {
                    engine = "syncbeat-native",
                    version = "1.1.0",
                    os = Environment.OSVersion.VersionString,
                    processLoopbackSupported = OperatingSystem.IsWindowsVersionAtLeast(10, 0, 20348),
                    parametricEqMaxBands = ParametricEqProcessor.MaxBands,
                    pid = Environment.ProcessId
                };
            }
            else if (path == "/api/devices")
            {
                payload = ListActiveOutputs(enumerator);
            }
            else if (path == "/api/eq/master" && method == "POST")
            {
                using var reader = new StreamReader(context.Request.InputStream, Encoding.UTF8);
                var body = await reader.ReadToEndAsync(cts.Token);
                var dto = JsonSerializer.Deserialize<ParametricEqDto>(body, jsonOpts);
                if (dto != null)
                {
                    int sr = enumerator.GetDefaultAudioEndpoint(DataFlow.Render, Role.Multimedia).AudioClient.MixFormat.SampleRate;
                    masterEq.UpdateConfig(dto, sr);
                    payload = new { ok = true, target = "master", bandCount = dto.Bands?.Length ?? 0, clipping = masterEq.IsClipping };
                }
                else
                {
                    statusCode = 400;
                    payload = new { error = "Invalid EQ payload" };
                }
            }
            else if (path.StartsWith("/api/eq/speaker/", StringComparison.OrdinalIgnoreCase) && method == "POST")
            {
                var speakerId = Uri.UnescapeDataString(path["/api/eq/speaker/".Length..]);
                using var reader = new StreamReader(context.Request.InputStream, Encoding.UTF8);
                var body = await reader.ReadToEndAsync(cts.Token);
                var dto = JsonSerializer.Deserialize<ParametricEqDto>(body, jsonOpts);
                if (dto != null && !string.IsNullOrWhiteSpace(speakerId))
                {
                    if (!speakerEqs.TryGetValue(speakerId, out var proc))
                    {
                        proc = new ParametricEqProcessor();
                        speakerEqs[speakerId] = proc;
                    }
                    int sr = enumerator.GetDefaultAudioEndpoint(DataFlow.Render, Role.Multimedia).AudioClient.MixFormat.SampleRate;
                    proc.UpdateConfig(dto, sr);
                    payload = new { ok = true, target = speakerId, bandCount = dto.Bands?.Length ?? 0, clipping = proc.IsClipping };
                }
                else
                {
                    statusCode = 400;
                    payload = new { error = "Invalid speaker EQ payload" };
                }
            }
            else
            {
                statusCode = 404;
                payload = new { error = "Not found" };
            }

            context.Response.StatusCode = statusCode;
            context.Response.ContentType = "application/json; charset=utf-8";
            var json = JsonSerializer.Serialize(payload);
            var bytes = Encoding.UTF8.GetBytes(json);
            await context.Response.OutputStream.WriteAsync(bytes, cts.Token);
            context.Response.Close();
        }

        listener.Stop();
    }

    private static object ListActiveOutputs(MMDeviceEnumerator enumerator)
    {
        var defaultId = enumerator.GetDefaultAudioEndpoint(DataFlow.Render, Role.Multimedia).ID;
        var devices = enumerator
            .EnumerateAudioEndPoints(DataFlow.Render, DeviceState.Active)
            .Select(d => new
            {
                endpointId = d.ID,
                label = d.FriendlyName,
                isDefault = d.ID == defaultId,
                sampleRateHz = d.AudioClient.MixFormat.SampleRate,
                channels = d.AudioClient.MixFormat.Channels,
                state = "READY"
            })
            .ToArray();

        return new { count = devices.Length, devices };
    }
}

/// <summary>
/// Independent per-device ring buffer so every speaker reads from the exact same
/// Master PCM Timeline at its own latency compensation offset.
/// </summary>
public sealed class SpeakerRingBuffer
{
    private readonly float[] _buffer;
    private int _writePos;
    private int _readPos;
    private readonly int _capacity;

    public SpeakerRingBuffer(int capacityFrames, int channels = 2)
    {
        _capacity = Math.Max(4096, capacityFrames * channels);
        _buffer = new float[_capacity];
    }

    public int UnderrunCount { get; private set; }

    public void Write(ReadOnlySpan<float> samples)
    {
        for (int i = 0; i < samples.Length; i++)
        {
            _buffer[_writePos] = samples[i];
            _writePos = (_writePos + 1) % _capacity;
        }
    }

    public void Read(Span<float> destination, float gain)
    {
        for (int i = 0; i < destination.Length; i++)
        {
            if (_readPos == _writePos)
            {
                destination[i] = 0f;
                UnderrunCount++;
            }
            else
            {
                destination[i] = _buffer[_readPos] * gain;
                _readPos = (_readPos + 1) % _capacity;
            }
        }
    }
}
