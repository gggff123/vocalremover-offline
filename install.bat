
@echo off
setlocal EnableExtensions EnableDelayedExpansion
chcp 65001 >nul

cd /d "%~dp0"
title VocalRemover Offline - Installer

set "APP_DIR=%~dp0"
set "VENV_PY=%APP_DIR%.venv\Scripts\python.exe"
set "PYTHON_CMD="
set "UV_CMD="
set "PYTHON_VERSION=3.12"

echo.
echo ============================================================
echo       VocalRemover Offline - First Time Setup
echo ============================================================
echo.
echo This installer will automatically install:
echo   - Python 3.12 (64-bit), if missing
echo   - uv package manager, if missing
echo   - Project dependencies
echo   - FFmpeg
echo.
echo ============================================================
echo.

rem ============================================================
rem 1. CHECK EXISTING VIRTUAL ENVIRONMENT
rem ============================================================

if exist "%VENV_PY%" (
    echo Existing Python environment detected.
    choice /C YN /M "Reinstall/update environment"

    if errorlevel 2 goto :check_ffmpeg
)

rem ============================================================
rem 2. DETECT PYTHON 3.12 (64-BIT)
rem ============================================================

echo.
echo [1/6] Checking Python...

where py >nul 2>nul

if not errorlevel 1 (
    py -3.12 -c "import sys,struct; raise SystemExit(0 if sys.version_info[:2]==(3,12) and struct.calcsize('P')==8 else 1)" >nul 2>nul

    if not errorlevel 1 set "PYTHON_CMD=py -3.12"
)

if not defined PYTHON_CMD (
    for %%P in (python3.12 python) do (
        if not defined PYTHON_CMD (
            %%P -c "import sys,struct; raise SystemExit(0 if sys.version_info[:2]==(3,12) and struct.calcsize('P')==8 else 1)" >nul 2>nul
            if not errorlevel 1 set "PYTHON_CMD=%%P"
        )
    )
)

rem ============================================================
rem 3. INSTALL PYTHON IF MISSING
rem ============================================================

if defined PYTHON_CMD goto :python_ready

echo Python 3.12 (64-bit) was not found.
echo Installing Python automatically...

set "PYTHON_INSTALLER=%TEMP%\python-3.12-installer.exe"

rem Try winget first
where winget >nul 2>nul

if not errorlevel 1 (
    echo Installing through Windows Package Manager...

    winget install --id Python.Python.3.12 -e --scope user --silent --accept-package-agreements --accept-source-agreements

    rem Refresh command discovery
    py -3.12 -c "import sys,struct; raise SystemExit(0 if sys.version_info[:2]==(3,12) and struct.calcsize('P')==8 else 1)" >nul 2>nul

    if not errorlevel 1 (
        set "PYTHON_CMD=py -3.12"
        goto :python_ready
    )
)

rem Official Python installer fallback
echo.
echo Downloading official Python installer...

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
 "$ProgressPreference='SilentlyContinue'; Invoke-WebRequest 'https://www.python.org/ftp/python/3.12.12/python-3.12.12-amd64.exe' -OutFile '%PYTHON_INSTALLER%'"

if errorlevel 1 (
    echo ERROR: Could not download Python.
    goto :fail
)

if not exist "%PYTHON_INSTALLER%" (
    echo ERROR: Python installer was not downloaded.
    goto :fail
)

echo Installing Python 3.12...

"%PYTHON_INSTALLER%" /quiet InstallAllUsers=0 PrependPath=0 Include_launcher=1 Include_pip=1 Include_test=0

if errorlevel 1 (
    echo ERROR: Python installation failed.
    goto :fail
)

del "%PYTHON_INSTALLER%" >nul 2>nul

rem Locate newly installed Python through launcher
where py >nul 2>nul

if not errorlevel 1 (
    py -3.12 -c "import sys,struct; raise SystemExit(0 if sys.version_info[:2]==(3,12) and struct.calcsize('P')==8 else 1)" >nul 2>nul

    if not errorlevel 1 set "PYTHON_CMD=py -3.12"
)

if not defined PYTHON_CMD (
    echo ERROR: Python installed but could not be detected.
    goto :fail
)

:python_ready

echo.
echo Python detected:
%PYTHON_CMD% --version

%PYTHON_CMD% -c "import struct; print('Architecture: ' + str(struct.calcsize('P')*8) + '-bit)"
if errorlevel 1 goto :fail

rem ============================================================
rem 4. INSTALL UV IF MISSING
rem ============================================================

echo.
echo [2/6] Checking uv...

set "UV_CMD=uv"

where uv >nul 2>nul

if not errorlevel 1 goto :uv_ready

echo uv was not found.
echo Installing uv automatically...

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
 "$ProgressPreference='SilentlyContinue'; irm https://astral.sh/uv/install.ps1 | iex"

if errorlevel 1 (
    echo ERROR: Automatic uv installation failed.
    goto :fail
)

rem Find uv in standard installation locations
where uv >nul 2>nul

if not errorlevel 1 goto :uv_ready

if exist "%USERPROFILE%\.local\bin\uv.exe" (
    set "UV_CMD=%USERPROFILE%\.local\bin\uv.exe"
    goto :uv_ready
)

if exist "%LOCALAPPDATA%\Programs\uv\uv.exe" (
    set "UV_CMD=%LOCALAPPDATA%\Programs\uv\uv.exe"
    goto :uv_ready
)

echo ERROR: uv.exe could not be located.
goto :fail

:uv_ready

echo Using uv:
"%UV_CMD%" --version

if errorlevel 1 goto :fail

rem ============================================================
rem 5. INSTALL PROJECT DEPENDENCIES
rem ============================================================

echo.
echo [3/6] Installing project dependencies...
echo.

if not exist "%APP_DIR%pyproject.toml" (
    echo ERROR: pyproject.toml was not found.
    goto :fail
)

rem Remove old environment only when reinstalling
if exist "%APP_DIR%.venv" (
    echo Removing old virtual environment...
    rmdir /s /q "%APP_DIR%.venv"

    if exist "%APP_DIR%.venv" (
        echo ERROR: Could not remove old environment.
        goto :fail
    )
)

echo Creating environment and syncing locked dependencies...

"%UV_CMD%" sync --frozen --python "%PYTHON_CMD%"
if errorlevel 1 (
    echo.
    echo ERROR: uv sync failed.
    goto :fail
)

if not exist "%VENV_PY%" (
    echo ERROR: Virtual environment Python was not created.
    goto :fail
)

rem ============================================================
rem 6. VERIFY PYTHON PACKAGES
rem ============================================================

echo.
echo [4/6] Verifying Python packages...

"%VENV_PY%" -c "import flask,numpy,scipy,soundfile,librosa,torch,demucs; print('All Python packages imported successfully.')"

if errorlevel 1 (
    echo ERROR: One or more package imports failed.
    goto :fail
)

"%VENV_PY%" -c "import torch; print('PyTorch:',torch.__version__); print('CUDA available:',torch.cuda.is_available())"

rem ============================================================
rem 7. INSTALL FFMPEG
rem ============================================================

:check_ffmpeg

echo.
echo [5/6] Checking FFmpeg...

call :install_ffmpeg
if errorlevel 1 goto :fail

rem ============================================================
rem 8. COMPLETE
rem ============================================================

echo.
echo ============================================================
echo                 SETUP COMPLETE!
echo ============================================================
echo.
echo Python, uv, dependencies and FFmpeg are ready.
echo.
echo Start the application using:
echo.
echo     run.bat
echo.
echo AI models are not downloaded automatically.
echo Download models explicitly through Model Manager.
echo.
echo Everything works offline after dependencies and models
echo have been downloaded and verified.
echo.
echo Optional tests:
echo     .venv\Scripts\python.exe -m pytest
echo.
pause
exit /b 0


rem ============================================================
rem FFMPEG INSTALLATION
rem ============================================================

:install_ffmpeg

if exist "%APP_DIR%bin\ffmpeg.exe" if exist "%APP_DIR%bin\ffprobe.exe" (
    "%APP_DIR%bin\ffmpeg.exe" -version >nul 2>nul

    if not errorlevel 1 (
        echo FFmpeg is already installed.
        exit /b 0
    )
)

if /I "%VOCALREMOVER_SKIP_FFMPEG%"=="1" (
    echo FFmpeg installation skipped.
    exit /b 0
)

echo FFmpeg is missing.
echo Installing local FFmpeg...

if not exist "%APP_DIR%scripts\install_ffmpeg.ps1" (
    echo ERROR: scripts\install_ffmpeg.ps1 was not found.
    exit /b 1
)

powershell -NoProfile -ExecutionPolicy Bypass -File "%APP_DIR%scripts\install_ffmpeg.ps1"

if errorlevel 1 (
    echo.
    echo ERROR: FFmpeg installation failed.
    echo Install ffmpeg.exe and ffprobe.exe manually into bin.
    exit /b 1
)

if not exist "%APP_DIR%bin\ffmpeg.exe" exit /b 1
if not exist "%APP_DIR%bin\ffprobe.exe" exit /b 1

echo FFmpeg installation successful.
exit /b 0


rem ============================================================
rem FAILURE
rem ============================================================

:fail

echo.
echo ============================================================
echo                  SETUP FAILED
echo ============================================================
echo.
echo Check the error above.
echo Make sure you have an internet connection.
echo Then run install.bat again.
echo.
pause
exit /b 1
