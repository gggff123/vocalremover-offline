@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"
title VocalRemover Offline - Update

echo.
echo ============================================================
echo   VocalRemover Offline - update
echo ============================================================
echo   This refreshes the local Python environment from pyproject.toml
echo   and uv.lock. New packages require a network connection.
echo   Your library, outputs, settings and installed models are kept.
echo.

set "PYTHON_CMD="
where py >nul 2>nul
if not errorlevel 1 (
  py -3.12 -c "import sys; raise SystemExit(0 if sys.version_info[:2]==(3,12) else 1)" >nul 2>nul
  if not errorlevel 1 set "PYTHON_CMD=py -3.12"
  if not defined PYTHON_CMD (
    py -3.11 -c "import sys; raise SystemExit(0 if sys.version_info[:2]==(3,11) else 1)" >nul 2>nul
    if not errorlevel 1 set "PYTHON_CMD=py -3.11"
  )
)
if not defined PYTHON_CMD (
  for %%P in (python3.12 python3.11 python) do (
    if not defined PYTHON_CMD (
      %%P -c "import sys; raise SystemExit(0 if sys.version_info[:2] in ((3,11),(3,12)) else 1)" >nul 2>nul
      if not errorlevel 1 set "PYTHON_CMD=%%P"
    )
  )
)
if not defined PYTHON_CMD (
  echo ERROR: Python 3.11 or 3.12 was not found.
  exit /b 1
)

set "UV_CMD=uv"
where uv >nul 2>nul
if errorlevel 1 (
  echo uv was not found. Running install.bat instead...
  call install.bat
  exit /b %ERRORLEVEL%
)

echo Syncing the environment...
call "%UV_CMD%" sync
if errorlevel 1 (
  echo ERROR: uv sync failed. Check the network connection or run install.bat.
  pause
  exit /b 1
)

if not exist "bin\ffmpeg.exe" (
  echo FFmpeg is missing. Installing it now...
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\install_ffmpeg.ps1"
)

echo.
echo Update complete. Your local library and installed models were not touched.
echo Start the app with run.bat.
echo.
pause
exit /b 0
