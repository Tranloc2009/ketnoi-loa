@echo off
chcp 65001 >nul
title SYNCBEAT 3D Launcher
echo ======================================================
echo   SYNCBEAT 3D — Different Speakers. One Stage. One Sound.
echo ======================================================
echo.

where dotnet >nul 2>nul
if %errorlevel%==0 (
  if exist "native\SyncBeat.Native.csproj" (
    echo [1/3] Khoi chay Windows Native Audio Engine (loopback 127.0.0.1:48731)...
    start "SYNCBEAT Native Engine" cmd /k "dotnet run --project native\SyncBeat.Native.csproj"
  )
) else (
  echo [!] Khong tim thay .NET 8 SDK. Ung dung se chay che do Web Audio Engine tren trinh duyet.
)

echo [2/3] Khoi chay giao dien SYNCBEAT 3D...
start "SYNCBEAT Frontend" cmd /k "npm run dev"

timeout /t 3 /nobreak >nul
echo [3/3] Mo ung dung tai http://localhost:3000 ...
start "" "http://localhost:3000"
echo.
echo Dong cua so nay khong tat SYNCBEAT. De dung hoan toan, dong 2 cua so Native Engine / Frontend.
exit /b 0
