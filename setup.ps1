<#
.SYNOPSIS
  One-command Windows installer for Virgo Studio v2 (100% Pure Rust + Tauri v2, Zero Python).
.DESCRIPTION
  Checks Git, Node.js, and Rust (cargo), installs frontend packages, compiles the
  pure-Rust Tauri v2 desktop app (Virgo Studio.exe) and headless CLI / named-pipe
  MCP server (virgo-cli.exe), bundles MIT onnxruntime.dll if present, and creates
  a Virgo Studio Desktop shortcut.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\setup.ps1
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\setup.ps1 -NoLaunch
#>
param(
  [switch]$NoExe,
  [switch]$NoLaunch,
  [switch]$RegisterFileType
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
                |___/        v2 Pure-Rust Setup (Zero Python)
"@ -ForegroundColor Green

Write-Step "1/3 Checking Prerequisites (Node.js & Rust)"
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host "ERROR: Node.js (v18+) is required. Install: winget install OpenJS.NodeJS.LTS" -ForegroundColor Red
  exit 1
}
Write-Host ("  Found Node.js: " + (& node -v).Trim()) -ForegroundColor Green

if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
  Write-Host "ERROR: Rust toolchain (cargo) is required. Install: winget install Rustlang.Rustup" -ForegroundColor Red
  exit 1
}
Write-Host ("  Found Rust:    " + (& cargo --version).Trim()) -ForegroundColor Green

Write-Step "2/3 Installing Frontend Packages (React 19 + Tauri v2 API)"
& npm.cmd install
if ($LASTEXITCODE -ne 0) { throw "npm install failed." }

if (-not $NoExe) {
  Write-Step "3/3 Building Pure-Rust Virgo Studio.exe, virgo-cli.exe & virgo-plugin-host.exe"
  & powershell -ExecutionPolicy Bypass -File (Join-Path $Root "scripts\build-exe.ps1")
  if ($LASTEXITCODE -ne 0) { throw "build-exe.ps1 failed." }
} else {
  Write-Step "3/3 Building Vite Frontend Only (-NoExe)"
  & npm.cmd run build:renderer
  if ($LASTEXITCODE -ne 0) { throw "npm run build:renderer failed." }
}

if ($RegisterFileType) {
  Write-Host "`nRegistering .virgodaw file association..." -ForegroundColor Cyan
  & powershell -ExecutionPolicy Bypass -File (Join-Path $Root "scripts\register-virgodaw-filetype.ps1")
}

Write-Host "`n============================================================" -ForegroundColor Green
Write-Host "  Virgo Studio v2 is installed and ready! (Zero Python)" -ForegroundColor Green
Write-Host "============================================================" -ForegroundColor Green
Write-Host "  Launch via Desktop shortcut 'Virgo Studio', or run:  .\app\Virgo Studio.exe" -ForegroundColor White

if (-not $NoLaunch -and -not $NoExe) {
  $AppExe = Join-Path $Root "app\Virgo Studio.exe"
  if (Test-Path $AppExe) {
    Write-Host "`nLaunching Virgo Studio..." -ForegroundColor Cyan
    Start-Process -FilePath $AppExe -WorkingDirectory $Root
  }
}
