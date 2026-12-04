<#
.SYNOPSIS
  Fast, incremental updater for Virgo Studio (preserves projects, secrets, voicebanks, and SoundFonts).
.DESCRIPTION
  Pulls the latest code from GitHub, only reinstalls npm/Python deps if lockfiles changed,
  rebuilds Virgo Studio.exe, and relaunches the app.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\update.ps1
#>
param(
  [switch]$NoLaunch,
  [switch]$Force
)

$ErrorActionPreference = "Stop"
$Root = $PSScriptRoot
Set-Location $Root

Write-Host "`n============================================================" -ForegroundColor DarkCyan
Write-Host "  Virgo Studio - Fast Incremental Updater" -ForegroundColor Cyan
Write-Host "============================================================`n" -ForegroundColor DarkCyan

if (-not (Test-Path (Join-Path $Root ".git"))) {
  Write-Host "ERROR: This folder is not a Git repository. Clone Project-Virgo-DAW first." -ForegroundColor Red
  exit 1
}

if (-not $Force) {
  $Dirty = & git status --porcelain
  if ($Dirty) {
    Write-Host "WARNING: You have local uncommitted changes in this repo:" -ForegroundColor Yellow
    $Dirty | ForEach-Object { Write-Host "  $_" -ForegroundColor Gray }
    Write-Host "`nCommit/stash them first, or re-run with -Force to continue." -ForegroundColor Yellow
    exit 1
  }
}

$OldHead = (& git rev-parse HEAD).Trim()
Write-Host "[1/5] Closing running Virgo Studio (if open)..." -ForegroundColor Cyan
Get-Process "Virgo Studio","virgo-studio" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 400

Write-Host "[2/5] Pulling latest updates from GitHub..." -ForegroundColor Cyan
& git -c http.version=HTTP/1.1 fetch --tags origin
& git -c http.version=HTTP/1.1 pull --ff-only origin main
if ($LASTEXITCODE -ne 0) {
  Write-Host "ERROR: git pull failed. Check your internet connection or local branch state." -ForegroundColor Red
  exit 1
}
$NewHead = (& git rev-parse HEAD).Trim()
$ChangedFiles = if ($OldHead -ne $NewHead) { & git diff --name-only $OldHead $NewHead } else { @() }

Write-Host "[3/5] Checking if dependencies changed..." -ForegroundColor Cyan
if ($ChangedFiles -contains "package-lock.json" -or $ChangedFiles -contains "package.json") {
  Write-Host "  package.json changed - running npm install..." -ForegroundColor Yellow
  & npm.cmd install
  if ($LASTEXITCODE -ne 0) { throw "npm install failed." }
} else {
  Write-Host "  Node dependencies unchanged (skipped)." -ForegroundColor Gray
}

if ($ChangedFiles -contains "python/requirements.txt" -or $ChangedFiles -contains "python/requirements-cuda.txt") {
  $VenvPy = Join-Path $Root ".venv\Scripts\python.exe"
  if (Test-Path $VenvPy) {
    Write-Host "  Python requirements changed - updating Python packages..." -ForegroundColor Yellow
    $HasCudaReq = Test-Path (Join-Path $Root "python\requirements-cuda.txt")
    $HasNvidia = $false
    try {
      $SmiOut = & nvidia-smi --query-gpu=name --format=csv,noheader 2>$null
      if ($LASTEXITCODE -eq 0 -and $SmiOut) { $HasNvidia = $true }
    } catch {}
    if ($HasNvidia -and $HasCudaReq) {
      $TempBaseReq = Join-Path $env:TEMP "virgo-update-req-base.txt"
      (Get-Content (Join-Path $Root "python\requirements.txt")) | Where-Object { $_ -notmatch "^onnxruntime" } | Set-Content -Encoding ASCII $TempBaseReq
      & $VenvPy -m pip install -r $TempBaseReq -r (Join-Path $Root "python\requirements-cuda.txt")
    } else {
      & $VenvPy -m pip install -r (Join-Path $Root "python\requirements.txt")
    }
  }
} else {
  Write-Host "  Python dependencies unchanged (skipped)." -ForegroundColor Gray
}

Write-Host "[4/5] Building Virgo Studio frontend & Rust/Tauri v2 binaries..." -ForegroundColor Cyan
& powershell -ExecutionPolicy Bypass -File (Join-Path $Root "scripts\build-exe.ps1")
if ($LASTEXITCODE -ne 0) { throw "build-exe.ps1 failed." }

Write-Host "[5/5] Verifying release binaries..." -ForegroundColor Cyan
if (-not (Test-Path (Join-Path $Root "app\Virgo Studio.exe"))) {
  throw "Expected app\Virgo Studio.exe after build-exe.ps1"
}

$PkgVer = (Get-Content (Join-Path $Root "package.json") -Raw | ConvertFrom-Json).version
Write-Host "`n============================================================" -ForegroundColor Green
Write-Host "  Virgo Studio updated to v$PkgVer!" -ForegroundColor Green
Write-Host "============================================================`n" -ForegroundColor Green

if (-not $NoLaunch) {
  $AppExe = Join-Path $Root "app\Virgo Studio.exe"
  if (Test-Path $AppExe) {
    Write-Host "Relaunching Virgo Studio..." -ForegroundColor Cyan
    Start-Process -FilePath $AppExe -WorkingDirectory $Root
  }
}
