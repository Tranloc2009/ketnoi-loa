# SYNCBEAT 3D — Windows Robust Launcher (v2.0)
# Kiem tra Node.js, .NET 8 SDK / file build san, tranh chiem cong trung, poll /api/health thay vi sleep mu.

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $RepoRoot

Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "  SYNCBEAT 3D — Different Speakers. One Stage. One Sound." -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan
Write-Host ""

function Test-HttpReady {
  param([string]$Url)
  try {
    $resp = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 2 -ErrorAction Stop
    return ($resp.StatusCode -ge 200 -and $resp.StatusCode -lt 400)
  } catch {
    return $false
  }
}

function Test-PortInUse {
  param([int]$Port)
  try {
    $client = New-Object System.Net.Sockets.TcpClient
    $async = $client.BeginConnect("127.0.0.1", $Port, $null, $null)
    $ok = $async.AsyncWaitHandle.WaitOne(250, $false)
    if ($ok) {
      $client.EndConnect($async)
      $client.Close()
      return $true
    }
    $client.Close()
    return $false
  } catch {
    return $false
  }
}

# 1. Kiem tra Node.js / npm
$npmCmd = Get-Command npm -ErrorAction SilentlyContinue
if (-not $npmCmd) {
  Write-Host "[LOI] Khong tim thay Node.js / npm trong PATH." -ForegroundColor Red
  Write-Host "      Hay cai dat Node.js LTS (https://nodejs.org/) roi mo lai START_SYNCBEAT.bat." -ForegroundColor Yellow
  exit 1
}

if (-not (Test-Path (Join-Path $RepoRoot "node_modules"))) {
  Write-Host "[*] Lan chay dau tien: dang cai dat goi frontend (npm install)..." -ForegroundColor Yellow
  & npm install
  if ($LASTEXITCODE -ne 0) {
    Write-Host "[LOI] npm install that bai (ma loi $LASTEXITCODE)." -ForegroundColor Red
    exit 1
  }
}

# 2. Khoi chay Windows Native Audio Engine (127.0.0.1:48731)
$NativeReady = $false
$NativeHealthUrl = "http://127.0.0.1:48731/api/health"

if (Test-HttpReady $NativeHealthUrl) {
  Write-Host "[1/3] Windows Native Audio Engine da chay san tai 127.0.0.1:48731." -ForegroundColor Green
  $NativeReady = $true
} elseif (Test-PortInUse 48731) {
  Write-Host "[CANH BAO] Cong 48731 dang bi ung dung khac su dung (khong phai SYNCBEAT Native)." -ForegroundColor Yellow
  Write-Host "           Ung dung se chay che do WEB FALLBACK." -ForegroundColor Yellow
} else {
  $PublishedExe = Join-Path $RepoRoot "native\bin\Release\net8.0-windows10.0.19041.0\SyncBeat.Native.exe"
  $CsprojPath = Join-Path $RepoRoot "native\SyncBeat.Native.csproj"
  $dotnetCmd = Get-Command dotnet -ErrorAction SilentlyContinue

  if (Test-Path $PublishedExe) {
    Write-Host "[1/3] Dang khoi chay SyncBeat.Native.exe (ban build san)..." -ForegroundColor Cyan
    Start-Process -FilePath $PublishedExe -WorkingDirectory (Split-Path $PublishedExe) -WindowStyle Minimized
  } elseif ($dotnetCmd -and (Test-Path $CsprojPath)) {
    Write-Host "[1/3] Dang khoi chay Windows Native Audio Engine bang .NET 8..." -ForegroundColor Cyan
    Start-Process -FilePath "cmd.exe" `
      -ArgumentList "/k", "title SYNCBEAT Native Engine && dotnet run --project `"$CsprojPath`"" `
      -WorkingDirectory $RepoRoot
  } else {
    Write-Host "[!] Khong tim thay .NET 8 SDK va chua co SyncBeat.Native.exe." -ForegroundColor Yellow
    Write-Host "    -> Ung dung se chay o che do WEB FALLBACK (chi phat duoc qua trinh duyet)." -ForegroundColor Yellow
    Write-Host "    -> De phat da loa Bluetooth/USB doc lap qua WASAPI, hay cai .NET 8 SDK." -ForegroundColor Yellow
  }

  # Poll /api/health toi da 15 giay (neu co khoi chay)
  if ((Test-Path $PublishedExe) -or ($dotnetCmd -and (Test-Path $CsprojPath))) {
    Write-Host "      Dang cho Native Engine san sang..." -NoNewline
    for ($i = 0; $i -lt 30; $i++) {
      Start-Sleep -Milliseconds 500
      if (Test-HttpReady $NativeHealthUrl) {
        $NativeReady = $true
        Write-Host " OK!" -ForegroundColor Green
        break
      }
      Write-Host "." -NoNewline
    }
    if (-not $NativeReady) {
      Write-Host ""
      Write-Host "[CANH BAO] Native Engine chua phan hoi sau 15 giay. Se mo giao dien o che do WEB FALLBACK." -ForegroundColor Yellow
      Write-Host "           Kiem tra cua so 'SYNCBEAT Native Engine' de xem chi tiet loi build/chay." -ForegroundColor Yellow
    }
  }
}

# 3. Khoi chay giao dien Web (chi bind 127.0.0.1:3000)
$FrontendUrl = "http://127.0.0.1:3000"
$FrontendReady = Test-HttpReady $FrontendUrl

if ($FrontendReady) {
  Write-Host "[2/3] Giao dien SYNCBEAT 3D da chay san tai $FrontendUrl." -ForegroundColor Green
} elseif (Test-PortInUse 3000) {
  Write-Host "[LOI] Cong 3000 dang bi ung dung khac chiem dung. Hay dong ung dung do roi thu lai." -ForegroundColor Red
  exit 1
} else {
  Write-Host "[2/3] Dang khoi chay giao dien SYNCBEAT 3D (loopback 127.0.0.1:3000)..." -ForegroundColor Cyan
  Start-Process -FilePath "cmd.exe" `
    -ArgumentList "/k", "title SYNCBEAT 3D Frontend && npm run dev:local" `
    -WorkingDirectory $RepoRoot

  Write-Host "      Dang cho giao dien san sang..." -NoNewline
  for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Milliseconds 500
    if (Test-HttpReady $FrontendUrl) {
      $FrontendReady = $true
      Write-Host " OK!" -ForegroundColor Green
      break
    }
    Write-Host "." -NoNewline
  }
  if (-not $FrontendReady) {
    Write-Host ""
    Write-Host "[LOI] Giao dien Vite khong phan hoi tai $FrontendUrl sau 15 giay." -ForegroundColor Red
    exit 1
  }
}

# 4. Mo trinh duyet
$LaunchUrl = if ($NativeReady) { "$FrontendUrl/?native=1" } else { $FrontendUrl }
Write-Host ""
if ($NativeReady) {
  Write-Host "[3/3] Che do hoat dong: WINDOWS NATIVE (WASAPI da loa)" -ForegroundColor Green
} else {
  Write-Host "[3/3] Che do hoat dong: WEB FALLBACK (trinh duyet)" -ForegroundColor Yellow
}
Write-Host "      Dang mo trinh duyet tai $LaunchUrl ..." -ForegroundColor Cyan
Start-Process $LaunchUrl

Write-Host ""
Write-Host "Hoan tat! De tat hoan toan SYNCBEAT 3D, dong cua so Native Engine va Frontend." -ForegroundColor Gray
exit 0
