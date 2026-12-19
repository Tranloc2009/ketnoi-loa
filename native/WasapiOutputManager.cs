using System.Runtime.InteropServices;
using NAudio.CoreAudioApi;
using NAudio.CoreAudioApi.Interfaces;
using NAudio.Wave;

namespace SyncBeat.Native;

public sealed record WindowsAudioEndpointDto(
    string EndpointId,
    string Label,
    string ConnectionHint,
    bool IsDefault,
    int SampleRateHz,
    int Channels,
    string DeviceState,
    string State
);

/// <summary>
/// Receives real Windows Core Audio IMMNotificationClient events when speakers are
/// plugged/unplugged, disabled, or default audio output changes.
/// </summary>
public sealed class EndpointNotificationService : IMMNotificationClient
{
    private readonly Action<string, string> _onDeviceStateChanged;
    private readonly Action<string> _onDeviceRemoved;
    private readonly Action<string> _onDefaultChanged;

    public EndpointNotificationService(
        Action<string, string> onDeviceStateChanged,
        Action<string> onDeviceRemoved,
        Action<string> onDefaultChanged)
    {
        _onDeviceStateChanged = onDeviceStateChanged;
        _onDeviceRemoved = onDeviceRemoved;
        _onDefaultChanged = onDefaultChanged;
    }

    public void OnDeviceStateChanged(string deviceId, DeviceState newState) =>
        _onDeviceStateChanged(deviceId, newState.ToString());

    public void OnDeviceAdded(string pwstrDeviceId) =>
        _onDeviceStateChanged(pwstrDeviceId, "Added");

    public void OnDeviceRemoved(string deviceId) =>
        _onDeviceRemoved(deviceId);

    public void OnDefaultDeviceChanged(DataFlow flow, Role role, string defaultDeviceId)
    {
        if (flow == DataFlow.Render && role == Role.Multimedia)
        {
            _onDefaultChanged(defaultDeviceId ?? string.Empty);
        }
    }

    public void OnPropertyValueChanged(string pwstrDeviceId, PropertyKey key)
    {
        // Ignored to avoid noisy property spam
    }
}

/// <summary>
/// Safe wrapper around MMDeviceEnumerator: enumerates Windows render endpoints across
/// Active/Unplugged/Disabled states without crashing if no default device exists.
/// Reports AVAILABLE (never READY) until a WASAPI stream is actually opened.
/// </summary>
public sealed class DeviceManager : IDisposable
{
    private readonly MMDeviceEnumerator _enumerator;
    private EndpointNotificationService? _notificationClient;
    private volatile bool _disposed;

    public DeviceManager()
    {
        _enumerator = new MMDeviceEnumerator();
    }

    public void RegisterNotifications(EndpointNotificationService client)
    {
        _notificationClient = client;
        _enumerator.RegisterEndpointNotificationCallback(client);
    }

    public string? TryGetDefaultRenderEndpointId()
    {
        try
        {
            using var def = _enumerator.GetDefaultAudioEndpoint(DataFlow.Render, Role.Multimedia);
            return def.ID;
        }
        catch
        {
            return null;
        }
    }

    public MMDevice? TryGetDevice(string endpointId)
    {
        try
        {
            return _enumerator.GetDevice(endpointId);
        }
        catch
        {
            return null;
        }
    }

    public WindowsAudioEndpointDto[] ListRenderEndpoints(bool includeUnplugged = true)
    {
        var defaultId = TryGetDefaultRenderEndpointId();
        var mask = includeUnplugged
            ? DeviceState.Active | DeviceState.Unplugged | DeviceState.Disabled
            : DeviceState.Active;

        var results = new List<WindowsAudioEndpointDto>();
        try
        {
            var collection = _enumerator.EnumerateAudioEndPoints(DataFlow.Render, mask);
            foreach (var dev in collection)
            {
                using (dev)
                {
                    int sr = 48000;
                    int ch = 2;
                    string label = dev.ID;
                    try { label = dev.FriendlyName; } catch { /* fallback to ID */ }

                    if (dev.State == DeviceState.Active)
                    {
                        try
                        {
                            var fmt = dev.AudioClient.MixFormat;
                            sr = fmt.SampleRate;
                            ch = fmt.Channels;
                        }
                        catch
                        {
                            // Keep safe defaults if AudioClient query fails
                        }
                    }

                    string logicalState = dev.State switch
                    {
                        DeviceState.Active => "AVAILABLE",
                        DeviceState.Unplugged => "DISCONNECTED",
                        _ => "DISCONNECTED"
                    };

                    results.Add(new WindowsAudioEndpointDto(
                        EndpointId: dev.ID,
                        Label: label,
                        ConnectionHint: InferConnectionHint(label),
                        IsDefault: string.Equals(dev.ID, defaultId, StringComparison.OrdinalIgnoreCase),
                        SampleRateHz: sr,
                        Channels: ch,
                        DeviceState: dev.State.ToString(),
                        State: logicalState
                    ));
                }
            }
        }
        catch
        {
            // Return empty list cleanly rather than crashing HTTP server
        }

        return results.ToArray();
    }

    private static string InferConnectionHint(string label)
    {
        string lower = label.ToLowerInvariant();
        if (lower.Contains("bluetooth") || lower.Contains("jbl") || lower.Contains("marshall") ||
            lower.Contains("sony") || lower.Contains("srs-") || lower.Contains("bose") || lower.Contains("harman") ||
            lower.Contains("anker") || lower.Contains("soundcore") || lower.Contains("airpods") ||
            lower.Contains("stereo") || lower.Contains("hands-free"))
            return "bluetooth";
        if (lower.Contains("usb") || lower.Contains("dac")) return "usb";
        if (lower.Contains("hdmi") || lower.Contains("display") || lower.Contains("nvidia") || lower.Contains("amd"))
            return "hdmi";
        if (lower.Contains("line") || lower.Contains("aux") || lower.Contains("3.5") || lower.Contains("headphone"))
            return "aux";
        return "internal";
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        if (_notificationClient != null)
        {
            try { _enumerator.UnregisterEndpointNotificationCallback(_notificationClient); } catch { /* ignore */ }
        }
        _enumerator.Dispose();
    }
}

/// <summary>
/// Independent shared-mode, event-driven WASAPI render output for a single Windows speaker.
/// Pulls float32 stereo PCM from its SpeakerBranchProcessor at this endpoint's native
/// shared MixFormat sample rate and tracks actual submitted frames + AUDCLNT_E_DEVICE_INVALIDATED.
/// </summary>
public sealed class WasapiSpeakerSink : IAudioOutputSink
{
    private const int AUDCLNT_E_DEVICE_INVALIDATED = unchecked((int)0x88890004);

    private readonly MMDevice _device;
    private readonly int _sampleRate;
    private readonly int _channels;
    private WasapiOut? _wasapiOut;
    private BranchWaveProvider? _provider;
    private long _submittedFrames;
    private volatile bool _isRunning;
    private volatile bool _disposed;
    private volatile string? _lastError;

    public WasapiSpeakerSink(MMDevice device)
    {
        _device = device ?? throw new ArgumentNullException(nameof(device));
        EndpointId = device.ID;
        try
        {
            var mix = device.AudioClient.MixFormat;
            _sampleRate = Math.Clamp(mix.SampleRate, 8000, 192000);
            _channels = Math.Max(2, mix.Channels);
        }
        catch
        {
            _sampleRate = 48000;
            _channels = 2;
        }
    }

    public string EndpointId { get; }
    public int SampleRate => _sampleRate;
    public int Channels => 2; // Branch delivers stereo float32; WASAPI shared mixer handles multichannel upmix
    public bool IsRunning => _isRunning;
    public long SubmittedFrames => Volatile.Read(ref _submittedFrames);
    public string? LastError => _lastError;

    public void Start(SpeakerBranchProcessor branch)
    {
        if (_disposed) return;
        Stop();

        try
        {
            if (_device.State != DeviceState.Active)
            {
                _lastError = $"Endpoint is not Active (state={_device.State})";
                _isRunning = false;
                return;
            }

            _provider = new BranchWaveProvider(
                branch,
                WaveFormat.CreateIeeeFloatWaveFormat(_sampleRate, 2),
                frames => Interlocked.Add(ref _submittedFrames, frames));

            // Shared mode + Event-driven WASAPI (40 ms safe shared buffer for Bluetooth/USB stability)
            _wasapiOut = new WasapiOut(_device, AudioClientShareMode.Shared, useEventSync: true, latency: 40);
            _wasapiOut.PlaybackStopped += (_, e) =>
            {
                _isRunning = false;
                if (e.Exception != null)
                {
                    if (e.Exception is COMException comEx && comEx.HResult == AUDCLNT_E_DEVICE_INVALIDATED)
                    {
                        _lastError = "AUDCLNT_E_DEVICE_INVALIDATED: Thiết bị đã ngắt kết nối hoặc thay đổi định dạng.";
                        branch.MarkDisconnected(_lastError, stopSink: false);
                    }
                    else
                    {
                        _lastError = $"WASAPI render stopped: {e.Exception.Message}";
                        branch.MarkError(_lastError);
                    }
                }
            };

            _wasapiOut.Init(_provider);
            _wasapiOut.Play();
            _lastError = null;
            _isRunning = true;
        }
        catch (COMException comEx)
        {
            _lastError = $"WASAPI init failed (0x{comEx.HResult:X8}): {comEx.Message}";
            _isRunning = false;
            branch.MarkError(_lastError);
        }
        catch (Exception ex)
        {
            _lastError = $"WASAPI init failed: {ex.Message}";
            _isRunning = false;
            branch.MarkError(_lastError);
        }
    }

    public void Stop()
    {
        _isRunning = false;
        if (_wasapiOut != null)
        {
            try { _wasapiOut.Stop(); } catch { /* ignore */ }
            try { _wasapiOut.Dispose(); } catch { /* ignore */ }
            _wasapiOut = null;
        }
        _provider = null;
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        Stop();
        try { _device.Dispose(); } catch { /* ignore */ }
    }

    private sealed class BranchWaveProvider : IWaveProvider
    {
        private readonly SpeakerBranchProcessor _branch;
        private readonly Action<int> _onFramesSubmitted;
        private float[] _floatScratch = new float[4096];

        public BranchWaveProvider(
            SpeakerBranchProcessor branch,
            WaveFormat waveFormat,
            Action<int> onFramesSubmitted)
        {
            _branch = branch;
            WaveFormat = waveFormat;
            _onFramesSubmitted = onFramesSubmitted;
        }

        public WaveFormat WaveFormat { get; }

        public int Read(byte[] buffer, int offset, int count)
        {
            int floatCount = (count / 4) & ~1;
            if (floatCount <= 0) return 0;

            if (_floatScratch.Length < floatCount)
            {
                _floatScratch = new float[floatCount];
            }

            var span = _floatScratch.AsSpan(0, floatCount);
            _branch.ReadOutputBlock(span);

            var byteSpan = MemoryMarshal.AsBytes(span);
            byteSpan.CopyTo(buffer.AsSpan(offset, floatCount * 4));
            _onFramesSubmitted(floatCount / 2);
            return floatCount * 4;
        }
    }
}

