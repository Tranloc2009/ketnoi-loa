using Microsoft.Extensions.Hosting;
using System.Net;
using System.Net.NetworkInformation;
using System.Security.Cryptography;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;

namespace SyncBeat.Desktop;

// A temporary, separate listener. No native API, static directories, audio or keys on LAN.
internal static class PhoneLink
{
    internal record Reading(int Delta, double[] Delays, int Quality);
    private sealed class Session
    {
        public string Token = Convert.ToHexString(RandomNumberGenerator.GetBytes(24));
        public WebApplication? Host;
        public Reading? Report;
        public bool Seen;
        public int Round;
    }
    private static readonly SemaphoreSlim Gate = new(1);
    private static Session? active;
    private static bool Private(IPAddress ip)
    {
        var b = ip.GetAddressBytes();
        return b.Length == 4 && (b[0]==10 || b[0]==192 && b[1]==168 || b[0]==172 && b[1]>=16 && b[1]<=31);
    }
    private static bool Local(HttpContext ctx) =>
        ctx.Request.Host.Value == "127.0.0.1:3000" &&
        ctx.Request.Headers["Origin"] == "http://127.0.0.1:3000" &&
        ctx.Request.Headers["X-Syncbeat"] == "phone";
    internal static void Map(WebApplication ui)
    {
        ui.MapPost("/phone/{action}", async (HttpContext ctx, string action) =>
        {
            if (!Local(ctx)) return Results.StatusCode(403);
            await Gate.WaitAsync();
            try {
                if (action=="open") return await Open();
                var s=active;
                if(s==null || ctx.Request.Headers["X-Pair"]!=s.Token) return Results.NotFound();
                if(action=="close") { await Close(s); return Results.Ok(); }
                lock(s) {
                    if(action=="arm"){s.Round++; s.Report=null;}
                    return Results.Json(new {seen=s.Seen, round=s.Round, report=s.Report});
                }
            } finally { Gate.Release(); }
        });
    }
    private static async Task Close(Session s)
    {
        if (active==s) active=null;
        if (s.Host!=null) { await s.Host.StopAsync(TimeSpan.FromSeconds(2)); await s.Host.DisposeAsync(); }
    }
    private static async Task<IResult> Open()
    {
        if(active!=null) await Close(active);
        var ips=NetworkInterface.GetAllNetworkInterfaces()
            .Where(n=>n.OperationalStatus==OperationalStatus.Up &&
                (n.NetworkInterfaceType==NetworkInterfaceType.Wireless80211 || n.NetworkInterfaceType==NetworkInterfaceType.Ethernet))
            .OrderByDescending(n=>n.GetIPProperties().GatewayAddresses.Count>0)
            .SelectMany(n=>n.GetIPProperties().UnicastAddresses).Select(u=>u.Address)
            .Where(Private).Distinct().ToArray();
        if(ips.Length==0) return Results.BadRequest();
        var s=new Session();
        var builder=WebApplication.CreateBuilder(Array.Empty<string>());
        builder.Logging.ClearProviders();
        builder.WebHost.ConfigureKestrel(o=>{
            o.Limits.MaxRequestBodySize=2048;
            o.Limits.MaxConcurrentConnections=12;
            foreach(var ip in ips) o.Listen(ip,48732);
        });
        var web=builder.Build();
        var root="/"+s.Token+"/";
        var folder=Path.Combine(AppContext.BaseDirectory,"wwwroot");
        web.Use(async (ctx,next)=>{
            ctx.Response.Headers["Cache-Control"]="no-store";
            ctx.Response.Headers["Referrer-Policy"]="no-referrer";
            ctx.Response.Headers["Content-Security-Policy"]="default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'";
            if(ctx.Connection.RemoteIpAddress is not IPAddress ip || !Private(ip) ||
              ctx.Request.Host.Value!=$"{ctx.Connection.LocalIpAddress}:48732") {ctx.Response.StatusCode=403;return;}
            await next();
        });
        web.MapGet(root,()=>Results.File(Path.Combine(folder,"phone.html"),"text/html; charset=utf-8"));
        foreach(var file in new[]{"phone-signal.js","phone-page.js"})
            web.MapGet(root+file,()=>Results.File(Path.Combine(folder,file),"text/javascript"));
        web.MapGet(root+"state",()=>{
            lock(s){ s.Seen=true;return Results.Json(new {round=s.Round,done=s.Report!=null}); }
        });
        web.MapPost(root+"report/{round:int}", (HttpContext ctx,int round,Reading reading)=>{
            if(ctx.Request.Headers["Origin"]!="http://"+ctx.Request.Host.Value ||
               reading.Delays is not {Length:>=3 and <=40} || reading.Quality is <14 or >100 ||
               reading.Delta is <-300 or >300 || reading.Delays.Any(v=>!double.IsFinite(v)||Math.Abs(v-reading.Delta)>5))
                return Results.BadRequest();
            lock(s){
                if(round<=0 || round!=s.Round || s.Report!=null)return Results.Conflict();
                s.Report=reading;
                return Results.Ok();
            }
        });
        try { await web.StartAsync(); } catch { await web.DisposeAsync(); return Results.StatusCode(503); }
        s.Host=web; active=s;
        _=Task.Run(async ()=>{
            await Task.Delay(TimeSpan.FromMinutes(5));
            await Gate.WaitAsync();
            try { if(active==s) await Close(s); } finally { Gate.Release(); }
        });
        return Results.Json(new {token=s.Token,urls=ips.Select(ip=>$"http://{ip}:48732{root}")});
    }
}
