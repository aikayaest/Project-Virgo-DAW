<#
.SYNOPSIS
  One-command Windows installer for Virgo Studio.
.DESCRIPTION
  Sets up transitional Python .venv, installs frontend dependencies, automatically
  downloads/builds all extras (8 WAV drum kits, CHiAKi Neural DiffSinger voicebank,
  CC0 orchestral SoundFonts), compiles the Vite frontend & pure-Rust Tauri v2 binaries,
  and creates app\Virgo Studio.exe + app\virgo-cli.exe + Desktop shortcut.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\setup.ps1
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\setup.ps1 -SkipVoicebank -NoLaunch
#>
param(
  [switch]$SkipVoicebank,
  [switch]$SkipOrchestra,
  [switch]$SkipExtras,
  [switch]$NoExe,
  [switch]$NoLaunch,
  [switch]$RegisterFileType,
  [switch]$ForceExtras,
  [switch]$CpuOnly
)

$ErrorActionPreference = "Stop"
$Root = $PSScriptRoot
Set-Location $Root

function Write-Step([string]$Msg) {
  Write-Host "`n============================================================" -ForegroundColor DarkCyan
  Write-Host "  $Msg" -ForegroundColor Cyan
  Write-Host "============================================================" -ForegroundColor DarkCyan
}

Write-Host @"
 __     ___                   ____  _             _ _
 \ \   / (_)_ __ __ _  ___   / ___|| |_ _   _  __| (_) ___
  \ \ / /| | '__/ _` |/ _ \  \___ \| __| | | |/ _` | |/ _ \
   \ V / | | | | (_| | (_) |  ___) | |_| |_| | (_| | | (_) |
    \_/  |_|_|  \__, |\___/  |____/ \__|\__,_|\__,_|_|\___/
                |___/        Open-Source One-Command Setup
"@ -ForegroundColor Green

# 1. Check Node.js, Rust (cargo) & Python
Write-Step "1/6 Checking Prerequisites (Node.js, Rust & Python)"

$NodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $NodeCmd) {
  Write-Host "ERROR: Node.js (v18+) is required but was not found in PATH." -ForegroundColor Red
  Write-Host "Install it with:  winget install OpenJS.NodeJS.LTS" -ForegroundColor Yellow
  exit 1
}
$NodeVer = (& node -v).Trim()
Write-Host "  Found Node.js: $NodeVer" -ForegroundColor Green

$CargoCmd = Get-Command cargo -ErrorAction SilentlyContinue
if (-not $CargoCmd) {
  Write-Host "ERROR: Rust toolchain (cargo) is required to build Virgo Studio v2." -ForegroundColor Red
  Write-Host "Install it with:  winget install Rustlang.Rustup" -ForegroundColor Yellow
  exit 1
}
$CargoVer = (& cargo --version).Trim()
Write-Host "  Found Rust:    $CargoVer" -ForegroundColor Green

$PyExe = $null
$PyArgs = @()
if (Get-Command py -ErrorAction SilentlyContinue) {
  $PyExe = "py"
  $PyArgs = @("-3")
} elseif (Get-Command python -ErrorAction SilentlyContinue) {
  $PyExe = "python"
} else {
  Write-Host "ERROR: Python 3.11+ is required but was not found in PATH." -ForegroundColor Red
  Write-Host "Install it with:  winget install Python.Python.3.12" -ForegroundColor Yellow
  exit 1
}
$PyVer = (& $PyExe @PyArgs --version 2>&1).Trim()
Write-Host "  Found Python:  $PyVer" -ForegroundColor Green

# 2. Create Python virtual environment & install requirements
Write-Step "2/6 Setting up Python Virtual Environment (.venv)"

$VenvDir = Join-Path $Root ".venv"
$VenvPy = Join-Path $VenvDir "Scripts\python.exe"
if (-not (Test-Path $VenvPy)) {
  Write-Host "  Creating .venv..."
  & $PyExe @PyArgs -m venv $VenvDir
  if ($LASTEXITCODE -ne 0) { throw "Failed to create Python virtual environment." }
} else {
  Write-Host "  Using existing .venv"
}

Write-Host "  Upgrading pip and installing Python dependencies..."
& $VenvPy -m pip install --upgrade pip --quiet

$HasNvidiaGpu = $false
if (-not $CpuOnly) {
  try {
    $SmiOut = & nvidia-smi --query-gpu=name --format=csv,noheader 2>$null
    if ($LASTEXITCODE -eq 0 -and $SmiOut) {
      $HasNvidiaGpu = $true
      $GpuLabel = ($SmiOut | Select-Object -First 1).Trim()
      Write-Host "  Detected NVIDIA GPU ($GpuLabel) -> enabling CUDA 12 GPU acceleration for DiffSinger" -ForegroundColor Green
    }
  } catch {}
}

$DepsInstalled = $false
if ($HasNvidiaGpu -and (Test-Path (Join-Path $Root "python\requirements-cuda.txt"))) {
  $TempBaseReq = Join-Path $env:TEMP "virgo-requirements-base.txt"
  (Get-Content (Join-Path $Root "python\requirements.txt")) | Where-Object { $_ -notmatch "^onnxruntime" } | Set-Content -Encoding ASCII $TempBaseReq
  & $VenvPy -m pip install -r $TempBaseReq -r (Join-Path $Root "python\requirements-cuda.txt")
  if ($LASTEXITCODE -eq 0) {
    $DepsInstalled = $true
  } else {
    Write-Host "  CUDA wheel install failed; falling back to standard requirements.txt..." -ForegroundColor Yellow
  }
}

if (-not $DepsInstalled) {
  if ($CpuOnly) {
    $TempReq = Join-Path $env:TEMP "virgo-requirements-cpu.txt"
    (Get-Content (Join-Path $Root "python\requirements.txt")) -replace "^onnxruntime-directml.*$", "onnxruntime>=1.20.0" | Set-Content -Encoding ASCII $TempReq
    & $VenvPy -m pip install -r $TempReq
    if ($LASTEXITCODE -ne 0) { throw "Failed to install Python dependencies." }
  } else {
    & $VenvPy -m pip install -r (Join-Path $Root "python\requirements.txt")
    if ($LASTEXITCODE -ne 0) {
      Write-Host "  Retrying without onnxruntime-directml (using CPU onnxruntime fallback)..." -ForegroundColor Yellow
      $TempReq = Join-Path $env:TEMP "virgo-requirements-cpu.txt"
      (Get-Content (Join-Path $Root "python\requirements.txt")) -replace "^onnxruntime-directml.*$", "onnxruntime>=1.20.0" | Set-Content -Encoding ASCII $TempReq
      & $VenvPy -m pip install -r $TempReq
      if ($LASTEXITCODE -ne 0) { throw "Failed to install Python dependencies." }
    }
  }
}

# 3. Install Node.js frontend dependencies
Write-Step "3/6 Installing Frontend Dependencies (React + Tauri API)"
& npm.cmd install
if ($LASTEXITCODE -ne 0) { throw "npm install failed." }

# 4. Download & build extras (Drum kits, CHiAKi DiffSinger, SoundFonts)
if (-not $SkipExtras) {
  Write-Step "4/6 Downloading & Building Extras (Drum Kits, CHiAKi Vocaloid, SoundFonts)"
  $ExtraArgs = @((Join-Path $Root "scripts\download_extras.py"))
  if ($SkipVoicebank) { $ExtraArgs += "--skip-voicebank" }
  if ($SkipOrchestra) { $ExtraArgs += "--skip-orchestra" }
  if ($ForceExtras)   { $ExtraArgs += "--force" }
  & $VenvPy @ExtraArgs
  if ($LASTEXITCODE -ne 0) {
    Write-Host "  WARNING: Extras setup returned exit code $LASTEXITCODE. You can re-run it anytime with: npm run setup:extras" -ForegroundColor Yellow
  }
} else {
  Write-Step "4/6 Skipping Extras (-SkipExtras)"
}

# 5. Build Vite renderer
Write-Step "5/6 Building Virgo Studio Frontend (Vite)"
& npm.cmd run build:renderer
if ($LASTEXITCODE -ne 0) { throw "npm run build:renderer failed." }

# 6. Build native Rust/Tauri v2 Virgo Studio.exe + virgo-cli.exe + Desktop Shortcut
if (-not $NoExe) {
  Write-Step "6/6 Building Native Rust/Tauri v2 Virgo Studio.exe & virgo-cli.exe"
  & powershell -ExecutionPolicy Bypass -File (Join-Path $Root "scripts\build-exe.ps1")
  if ($LASTEXITCODE -ne 0) { throw "build-exe.ps1 failed." }
} else {
  Write-Step "6/6 Skipping .exe Build (-NoExe)"
}

if ($RegisterFileType) {
  Write-Host "`nRegistering .virgodaw file association..." -ForegroundColor Cyan
  & powershell -ExecutionPolicy Bypass -File (Join-Path $Root "scripts\register-virgodaw-filetype.ps1")
}

Write-Host "`n============================================================" -ForegroundColor Green
Write-Host "  Virgo Studio is installed and ready!" -ForegroundColor Green
Write-Host "============================================================" -ForegroundColor Green
Write-Host "  Launch via Desktop shortcut 'Virgo Studio', or run:  .\app\Virgo Studio.exe" -ForegroundColor White
Write-Host "  Dev mode:  npm run dev" -ForegroundColor Gray

if (-not $NoLaunch -and -not $NoExe) {
  $AppExe = Join-Path $Root "app\Virgo Studio.exe"
  if (Test-Path $AppExe) {
    Write-Host "`nLaunching Virgo Studio..." -ForegroundColor Cyan
    Start-Process -FilePath $AppExe -WorkingDirectory $Root
  }
}
