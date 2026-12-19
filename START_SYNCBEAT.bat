@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
title SYNCBEAT 3D Launcher

where powershell >nul 2>nul
if %errorlevel%==0 (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-syncbeat.ps1"
  set EXIT_CODE=%errorlevel%
  if not "%EXIT_CODE%"=="0" (
    echo.
    echo [LOI] Khong the khoi dong SYNCBEAT 3D. Xem chi tiet o tren.
    pause
  )
  exit /b %EXIT_CODE%
)

echo [LOI] Khong tim thay PowerShell tren Windows.
echo Vui long chay thu cong:
echo   1) dotnet run --project native\SyncBeat.Native.csproj
echo   2) npm run dev:local
echo   3) Mo http://127.0.0.1:3000/?native=1
pause
exit /b 1
