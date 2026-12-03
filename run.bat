@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"
title VocalRemover Offline

if not exist ".venv\Scripts\python.exe" (
  echo The local environment is missing.
  echo Run install.bat first.
  pause
  exit /b 1
)

if not exist "bin\ffmpeg.exe" (
  echo WARNING: FFmpeg is missing. MP3/M4A/WMA files and MP3 export need it.
  echo Run install.bat to install FFmpeg, or use WAV/FLAC only.
  echo.
)

set "VOCALREMOVER_PORT=5000"
set "VOCALREMOVER_NO_BROWSER="
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$p=5000; if (Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue) { Write-Host 'Port 5000 is already in use. Close the other copy or set VOCALREMOVER_PORT.'; exit 1 }" >nul 2>nul
if errorlevel 1 (
  echo.
  echo ERROR: Port 5000 is already in use.
  echo Close the other VocalRemover window or run with a different VOCALREMOVER_PORT.
  pause
  exit /b 1
)

echo Starting VocalRemover Offline at http://127.0.0.1:5000
echo Keep this window open while you work. Press Ctrl+C to stop.
echo.
".venv\Scripts\python.exe" app.py
set "EXIT_CODE=%ERRORLEVEL%"
echo.
echo VocalRemover Offline stopped.
if not "%EXIT_CODE%"=="0" echo Exit code: %EXIT_CODE%
pause
exit /b %EXIT_CODE%
