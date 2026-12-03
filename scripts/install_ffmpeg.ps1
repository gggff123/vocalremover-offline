# Downloads the Windows FFmpeg essentials build into .\bin.
# This is a setup-time download only. The app never fetches FFmpeg at runtime.
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$appDir = Split-Path -Parent $PSScriptRoot
$binDir = Join-Path $appDir "bin"
$ffmpeg = Join-Path $binDir "ffmpeg.exe"
$ffprobe = Join-Path $binDir "ffprobe.exe"

if ((Test-Path $ffmpeg) -and (Test-Path $ffprobe)) {
  Write-Host "FFmpeg binaries already exist in bin."
  exit 0
}

New-Item -ItemType Directory -Force -Path $binDir | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $appDir "temp") | Out-Null
$zip = Join-Path $appDir "temp\ffmpeg-release-essentials.zip"
$extract = Join-Path $appDir "temp\ffmpeg-extract"
if (Test-Path $extract) { Remove-Item -Recurse -Force $extract }
New-Item -ItemType Directory -Force -Path $extract | Out-Null

$urls = @(
  "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip",
  "https://github.com/GyanD/codexffmpeg/releases/latest/download/ffmpeg-release-essentials.zip"
)
$downloaded = $false
foreach ($url in $urls) {
  try {
    Write-Host "Downloading $url"
    Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing -TimeoutSec 300
    if ((Get-Item $zip).Length -gt 10MB) {
      $downloaded = $true
      break
    }
  } catch {
    Write-Host "Download failed: $($_.Exception.Message)"
  }
}
if (-not $downloaded) {
  Write-Host "ERROR: Could not download FFmpeg."
  exit 1
}

Write-Host "Extracting FFmpeg..."
Expand-Archive -Path $zip -DestinationPath $extract -Force
$ffmpegSource = Get-ChildItem -Path $extract -Recurse -Filter "ffmpeg.exe" | Select-Object -First 1
$ffprobeSource = Get-ChildItem -Path $extract -Recurse -Filter "ffprobe.exe" | Select-Object -First 1
if (-not $ffmpegSource -or -not $ffprobeSource) {
  Write-Host "ERROR: The FFmpeg archive did not contain the expected executables."
  exit 1
}
Copy-Item -Force $ffmpegSource.FullName $ffmpeg
Copy-Item -Force $ffprobeSource.FullName $ffprobe
& $ffmpeg -version *> $null
$ffmpegOk = $LASTEXITCODE -eq 0
& $ffprobe -version *> $null
$ffprobeOk = $LASTEXITCODE -eq 0
if (-not $ffmpegOk -or -not $ffprobeOk) {
  Write-Host "ERROR: The downloaded FFmpeg cannot run on this computer."
  exit 1
}
Write-Host (& $ffmpeg -version | Select-Object -First 1)
Write-Host (& $ffprobe -version | Select-Object -First 1)

Remove-Item -Recurse -Force $extract -ErrorAction SilentlyContinue
Remove-Item -Force $zip -ErrorAction SilentlyContinue
Write-Host "FFmpeg installed in bin."
exit 0
