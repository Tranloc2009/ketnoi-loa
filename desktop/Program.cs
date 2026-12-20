using System.Diagnostics;
using System.Drawing;
using System.Net;
using System.Net.Http;
using System.Text.Json;
using System.Windows.Forms;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace SyncBeat.Desktop;

/// <summary>
/// One-click portable Windows host for the existing SYNCBEAT React 3D UI and
/// the existing .NET native WASAPI engine. No Node.js or .NET installation needed
/// in the published self-contained package.
/// The UI is opened in Edge's app window, without browser tabs or address bar.
/// </summary>
internal static class Program
{
    internal const string UiUrl = "http://127.0.0.1:3000/?native=1&ui=v31";
    internal const string ExpectedNativeVersion = "3.1.1";
    internal const string NativeHealthUrl = "http://127.0.0.1:48731/api/health";

    [STAThread]
    private static void Main()
    {
        using var singleton = new Mutex(true, @"Local\SYNCBEAT3DPortableTest", out var isFirstInstance);
        if (!isFirstInstance)
        {
            MessageBox.Show("SYNCBEAT đang chạy. Nhấp phải biểu tượng SYNCBEAT ở khay hệ thống, chọn Thoát SYNCBEAT rồi mở lại bản này để thấy nút Cân loa A/B.", "SYNCBEAT — Cân loa A/B", MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }

        ApplicationConfiguration.Initialize();
        Application.Run(new SyncBeatTrayContext());
    }
}

internal sealed class SyncBeatTrayContext : ApplicationContext
{
    private readonly NotifyIcon _trayIcon;
    private readonly CancellationTokenSource _shutdown = new();
    private readonly object _logGate = new();
    private readonly string _logPath;
    private WebApplication? _webHost;
    private Process? _nativeProcess;
    private bool _closing;

    internal SyncBeatTrayContext()
    {
        var logDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "SYNCBEAT3D",
            "logs"
        );
        Directory.CreateDirectory(logDir);
        _logPath = Path.Combine(logDir, "portable-launcher.log");

        var menu = new ContextMenuStrip();
        menu.Items.Add(new ToolStripMenuItem("Mở SYNCBEAT 3D", null, (_, _) => BrowserAppWindow.Open(Program.UiUrl)));
        menu.Items.Add(new ToolStripMenuItem("Xem thư mục nhật ký", null, (_, _) =>
        {
            try
            {
                Process.Start(new ProcessStartInfo("explorer.exe", logDir) { UseShellExecute = true });
            }
            catch { /* optional */ }
        }));
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(new ToolStripMenuItem("Thoát SYNCBEAT", null, (_, _) => ExitThread()));

        _trayIcon = new NotifyIcon
        {
            Icon = SystemIcons.Application,
            Text = "SYNCBEAT 3D v3.1.1 — Unified One Scan",
            Visible = true,
            ContextMenuStrip = menu,
        };
        _trayIcon.DoubleClick += (_, _) => BrowserAppWindow.Open(Program.UiUrl);

        _ = Task.Run(BootAsync);
    }

    private async Task BootAsync()
    {
        try
        {
            string wwwroot = Path.Combine(AppContext.BaseDirectory, "wwwroot");
            if (!File.Exists(Path.Combine(wwwroot, "index.html")))
            {
                throw new FileNotFoundException(
                    "Không tìm thấy wwwroot/index.html. Hãy giải nén TOÀN BỘ gói portable trước khi mở.",
                    Path.Combine(wwwroot, "index.html")
                );
            }

            var options = new WebApplicationOptions
            {
                Args = Array.Empty<string>(),
                ContentRootPath = AppContext.BaseDirectory,
                WebRootPath = "wwwroot",
                EnvironmentName = Environments.Production,
            };
            var builder = WebApplication.CreateBuilder(options);
            builder.Logging.ClearProviders();
            builder.WebHost.UseUrls("http://127.0.0.1:3000");

            var host = builder.Build();
            PhoneLink.Map(host);
            host.UseDefaultFiles();
            var contentTypes = new FileExtensionContentTypeProvider();
            contentTypes.Mappings[".glb"] = "model/gltf-binary";
            contentTypes.Mappings[".gltf"] = "model/gltf+json";
            contentTypes.Mappings[".bin"] = "application/octet-stream";
            contentTypes.Mappings[".ktx2"] = "image/ktx2";
            contentTypes.Mappings[".webp"] = "image/webp";
            contentTypes.Mappings[".wasm"] = "application/wasm";
            host.UseStaticFiles(new StaticFileOptions
            {
                ContentTypeProvider = contentTypes,
            });
            host.MapFallbackToFile("index.html");
            _webHost = host;

            await host.StartAsync(_shutdown.Token);
            WriteLog("SYNCBEAT frontend ready at 127.0.0.1:3000.");

            bool nativeReady = await StartNativeIfNeededAsync();
            WriteLog(nativeReady
                ? "Native Windows WASAPI engine available."
                : "Native WASAPI unavailable. Web fallback remains available.");

            BrowserAppWindow.Open(Program.UiUrl);
        }
        catch (OperationCanceledException)
        {
            // Normal app shutdown
        }
        catch (Exception e)
        {
            WriteLog("Launcher startup failed: " + e);
            MessageBox.Show(
                "SYNCBEAT không thể khởi động: " + e.Message +
                "\n\nXem nhật ký tại %LOCALAPPDATA%\\SYNCBEAT3D\\logs\\portable-launcher.log",
                "SYNCBEAT 3D — Lỗi khởi động",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error
            );
        }
    }

    private async Task<bool> StartNativeIfNeededAsync()
    {
        var existingVersion = await GetNativeVersionAsync();
        if (existingVersion == Program.ExpectedNativeVersion) return true;
        if (existingVersion != null)
            throw new InvalidOperationException($"Native Engine cũ ({existingVersion}) còn chạy. Hãy thoát toàn bộ SYNCBEAT cũ rồi mở bản {Program.ExpectedNativeVersion}.");

        var binary = Path.Combine(AppContext.BaseDirectory, "native", "SyncBeat.Native.exe");
        if (!File.Exists(binary))
        {
            WriteLog("Native executable missing: " + binary);
            return false;
        }

        try
        {
            var start = new ProcessStartInfo(binary)
            {
                WorkingDirectory = Path.GetDirectoryName(binary)!,
                CreateNoWindow = true,
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
            };
            var process = new Process { StartInfo = start, EnableRaisingEvents = true };
            process.OutputDataReceived += (_, e) => { if (!string.IsNullOrWhiteSpace(e.Data)) WriteLog("[native] " + e.Data); };
            process.ErrorDataReceived += (_, e) => { if (!string.IsNullOrWhiteSpace(e.Data)) WriteLog("[native ERROR] " + e.Data); };

            if (!process.Start())
            {
                WriteLog("Unable to start Native executable.");
                process.Dispose();
                return false;
            }

            _nativeProcess = process;
            process.BeginOutputReadLine();
            process.BeginErrorReadLine();
            for (var attempt = 0; attempt < 35 && !_shutdown.IsCancellationRequested; attempt++)
            {
                if (await CheckNativeHealthAsync()) return true;
                if (process.HasExited)
                {
                    WriteLog("Native exited early with exit code " + process.ExitCode);
                    return false;
                }
                await Task.Delay(300, _shutdown.Token);
            }
        }
        catch (OperationCanceledException)
        {
            // Shutting down
        }
        catch (Exception e)
        {
            WriteLog("Native startup failed: " + e);
        }
        return false;
    }

    private static async Task<bool> CheckNativeHealthAsync() => await GetNativeVersionAsync() == Program.ExpectedNativeVersion;

    private static async Task<string?> GetNativeVersionAsync()
    {
        try
        {
            using var client = new HttpClient { Timeout = TimeSpan.FromSeconds(1) };
            using var response = await client.GetAsync(Program.NativeHealthUrl);
            if (!response.IsSuccessStatusCode) return null;
            using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
            return json.RootElement.TryGetProperty("engine", out var engine)
                && engine.GetString() == "syncbeat-native"
                && json.RootElement.TryGetProperty("version", out var version)
                ? version.GetString() : null;
        }
        catch { return null; }
    }

    private void WriteLog(string message)
    {
        try
        {
            lock (_logGate)
            {
                File.AppendAllText(_logPath, $"[{DateTimeOffset.Now:O}] {message}{Environment.NewLine}");
            }
        }
        catch { /* never crash audio service due to logging */ }
    }

    protected override void ExitThreadCore()
    {
        if (_closing) return;
        _closing = true;

        _shutdown.Cancel();
        try { PhoneLink.Shutdown(); } catch { /* ignore */ }
        try
        {
            if (_webHost != null)
            {
                using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(3));
                _webHost.StopAsync(timeout.Token).GetAwaiter().GetResult();
                _webHost.DisposeAsync().AsTask().GetAwaiter().GetResult();
            }
        }
        catch { /* ensure exit continues */ }

        try
        {
            if (_nativeProcess is { HasExited: false })
                _nativeProcess.Kill(entireProcessTree: true);
            _nativeProcess?.Dispose();
        }
        catch { /* native already exited */ }

        _trayIcon.Visible = false;
        _trayIcon.Dispose();
        _shutdown.Dispose();
        base.ExitThreadCore();
    }
}

internal static class BrowserAppWindow
{
    internal static void Open(string url)
    {
        var paths = new[]
        {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
                         "Microsoft", "Edge", "Application", "msedge.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
                         "Microsoft", "Edge", "Application", "msedge.exe"),
        };

        try
        {
            var edge = paths.FirstOrDefault(File.Exists);
            if (edge != null)
            {
                Process.Start(new ProcessStartInfo(edge)
                {
                    Arguments = $"--app=\"{url}\"",
                    UseShellExecute = true,
                });
                return;
            }

            Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
        }
        catch
        {
            MessageBox.Show(
                "Ứng dụng đã khởi chạy. Mở địa chỉ sau trong Chrome hoặc Edge:\n" + url,
                "SYNCBEAT 3D",
                MessageBoxButtons.OK,
                MessageBoxIcon.Information
            );
        }
    }
}
