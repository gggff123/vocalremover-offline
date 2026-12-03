@echo off
setlocal EnableExtensions EnableDelayedExpansion
chcp 65001 >nul
cd /d "%~dp0"
title VocalRemover Offline - Install
set "APP_DIR=%~dp0"
set "VENV_PY=%APP_DIR%.venv\Scripts\python.exe"

echo.
echo ============================================================
echo   VocalRemover Offline - first-time setup
echo ============================================================
echo   This creates a local Python environment with uv.
echo   The app itself runs entirely on this computer.
echo.

if exist "%VENV_PY%" (
  echo A local environment already exists.
  choice /C YN /M "Reinstall/update it now"
  if errorlevel 2 goto :check_ffmpeg
)

rem ---- Python 3.11 or 3.12 ------------------------------------------------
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
  echo Install 64-bit Python from https://www.python.org/downloads/windows/
  echo and enable "Add python.exe to PATH", then run install.bat again.
  goto :fail
)

echo Using Python: %PYTHON_CMD%
%PYTHON_CMD% --version

rem ---- uv ----------------------------------------------------------------
set "UV_CMD=uv"
where uv >nul 2>nul
if errorlevel 1 (
  echo uv was not found. Installing the uv package manager for this user...
  %PYTHON_CMD% -m pip install --user --upgrade uv
  if errorlevel 1 (
    echo ERROR: Could not install uv. Install it from https://docs.astral.sh/uv/
    goto :fail
  )
  where uv >nul 2>nul
  if errorlevel 1 (
    for /f "delims=" %%U in ('%PYTHON_CMD% -c "import sysconfig; print(sysconfig.get_path('scripts', scheme='nt_user'))"') do set "USER_SCRIPTS=%%U"
    if exist "!USER_SCRIPTS!\uv.exe" (
      set "UV_CMD=!USER_SCRIPTS!\uv.exe"
    ) else (
      echo ERROR: uv was installed but uv.exe could not be found.
      echo Open a new terminal and run install.bat again.
      goto :fail
    )
  )
)
echo Using uv: %UV_CMD%
"%UV_CMD%" --version
if errorlevel 1 goto :fail

rem ---- Python packages ---------------------------------------------------
echo.
echo Installing pinned packages (CPU-only PyTorch)...
call "%UV_CMD%" sync --frozen
if errorlevel 1 (
  echo uv sync failed. Trying a fresh environment...
  if exist ".venv" rmdir /s /q ".venv"
  call "%UV_CMD%" sync --frozen
  if errorlevel 1 goto :fail
)

if not exist "%VENV_PY%" (
  echo ERROR: The environment was created but python.exe is missing.
  goto :fail
)
echo Verifying imports...
"%VENV_PY%" -c "import flask, numpy, scipy, soundfile, librosa, torch, demucs; print('Python packages OK')"
if errorlevel 1 goto :fail

rem ---- FFmpeg ------------------------------------------------------------
:check_ffmpeg
call :install_ffmpeg
if errorlevel 1 goto :fail

echo.
echo ============================================================
echo   Setup complete.
echo ============================================================
echo   Start the app with: run.bat
echo.
echo   AI models are never downloaded silently. Open the app,
echo   go to Model Manager, and download a model explicitly.
echo   Everything works offline after that download is verified.
echo.
echo   Optional checks:
echo     .venv\Scripts\python.exe -m pytest
echo.
pause
exit /b 0

:install_ffmpeg
if exist "bin\ffmpeg.exe" if exist "bin\ffprobe.exe" (
  "bin\ffmpeg.exe" -version >nul 2>nul
  if not errorlevel 1 (
    echo FFmpeg is already available in bin.
    exit /b 0
  )
)
if /I "%VOCALREMOVER_SKIP_FFMPEG%"=="1" (
  echo FFmpeg download skipped by VOCALREMOVER_SKIP_FFMPEG.
  exit /b 0
)
echo.
echo FFmpeg is missing. Downloading the local Windows build...
powershell -NoProfile -ExecutionPolicy Bypass -File "%APP_DIR%scripts\install_ffmpeg.ps1"
if errorlevel 1 (
  echo.
  echo WARNING: FFmpeg could not be installed automatically.
  echo Place ffmpeg.exe and ffprobe.exe in the bin folder, or set
  echo VOCALREMOVER_FFMPEG and VOCALREMOVER_FFPROBE to their full paths.
  echo WAV and FLAC editing work without FFmpeg; MP3/M4A support needs it.
  exit /b 1
)
exit /b 0

:fail
echo.
echo Setup failed. Read the message above, then run install.bat again.
pause
exit /b 1
