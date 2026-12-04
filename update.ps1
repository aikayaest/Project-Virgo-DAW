<#
.SYNOPSIS
  Fast, incremental updater for Virgo Studio v2 (preserves projects, voicebanks, SoundFonts, and runtime DLLs).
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
Write-Host "  Virgo Studio v2 - Fast Incremental Updater (Zero Python)" -ForegroundColor Cyan
Write-Host "============================================================`n" -ForegroundColor DarkCyan

if (-not (Test-Path (Join-Path $Root ".git"))) {
  Write-Host "ERROR: This folder is not a Git repository." -ForegroundColor Red
  exit 1
}

if (-not $Force) {
  $Dirty = & git status --porcelain
  if ($Dirty) {
    Write-Host "WARNING: You have local uncommitted changes. Commit/stash first or pass -Force." -ForegroundColor Yellow
    exit 1
  }
}

$OldHead = (& git rev-parse HEAD).Trim()
Write-Host "[1/4] Closing running Virgo Studio (if open)..." -ForegroundColor Cyan
Get-Process "Virgo Studio","virgo-studio","virgo-plugin-host" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 400

Write-Host "[2/4] Pulling latest updates from GitHub..." -ForegroundColor Cyan
& git -c http.version=HTTP/1.1 fetch --tags origin
& git -c http.version=HTTP/1.1 pull --ff-only origin main
if ($LASTEXITCODE -ne 0) {
  Write-Host "ERROR: git pull failed." -ForegroundColor Red
  exit 1
}
$NewHead = (& git rev-parse HEAD).Trim()
$ChangedFiles = if ($OldHead -ne $NewHead) { & git diff --name-only $OldHead $NewHead } else { @() }

Write-Host "[3/4] Checking frontend dependencies..." -ForegroundColor Cyan
if ($ChangedFiles -contains "package-lock.json" -or $ChangedFiles -contains "package.json") {
  & npm.cmd install
  if ($LASTEXITCODE -ne 0) { throw "npm install failed." }
} else {
  Write-Host "  Frontend dependencies unchanged (skipped)." -ForegroundColor Gray
}

Write-Host "[4/4] Rebuilding pure-Rust Virgo Studio.exe, virgo-cli.exe & virgo-plugin-host.exe..." -ForegroundColor Cyan
& powershell -ExecutionPolicy Bypass -File (Join-Path $Root "scripts\build-exe.ps1")
if ($LASTEXITCODE -ne 0) { throw "build-exe.ps1 failed." }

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
