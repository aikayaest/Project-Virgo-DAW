param(
  [ValidateSet("all", "nsis", "msi")]
  [string]$Target = "all",
  [string]$SigningKeyPath = (Join-Path $env:USERPROFILE ".tauri\virgo-studio.key")
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

Write-Host "[1/3] Building frontend renderer (Vite)..." -ForegroundColor Cyan
& npm.cmd run build:renderer
if ($LASTEXITCODE -ne 0) {
  throw "Vite renderer build failed with exit code $LASTEXITCODE"
}

Write-Host "[2/3] Building pure-Rust sidecar binaries (virgo-cli & virgo-plugin-host)..." -ForegroundColor Cyan
& cargo build --release -p virgo-cli -p virgo-plugin-host
if ($LASTEXITCODE -ne 0) {
  throw "Sidecar release build failed with exit code $LASTEXITCODE"
}

# Automatically load local Ed25519 updater private key (stored outside Git repo) if not already in env
$UsingSignedUpdater = $false
if (-not [string]::IsNullOrWhiteSpace($env:TAURI_SIGNING_PRIVATE_KEY)) {
  $UsingSignedUpdater = $true
  Write-Host "Using TAURI_SIGNING_PRIVATE_KEY from environment for Ed25519 updater signatures." -ForegroundColor Green
} elseif (Test-Path $SigningKeyPath) {
  $env:TAURI_SIGNING_PRIVATE_KEY = (Get-Content $SigningKeyPath -Raw).Trim()
  $UsingSignedUpdater = $true
  Write-Host "Loaded local Ed25519 signing key from $SigningKeyPath" -ForegroundColor Green
} else {
  Write-Host "No Ed25519 updater key found at $SigningKeyPath - building unsigned updater artifacts." -ForegroundColor Yellow
}

$BundleArgs = @("--ci", "--config", "apps/virgo-desktop/tauri.bundle.conf.json")
if ($Target -ne "all") {
  $BundleArgs += @("--bundles", $Target)
}

Write-Host "[3/3] Packaging native Windows installer(s) via Tauri v2 bundler ($Target)..." -ForegroundColor Cyan
& npx.cmd --yes @tauri-apps/cli@2 build @BundleArgs
if ($LASTEXITCODE -ne 0) {
  throw "Tauri installer build failed with exit code $LASTEXITCODE"
}

$BundleDir = Join-Path $Root "target\release\bundle"
Write-Host ""
if ($UsingSignedUpdater) {
  Write-Host "Built Ed25519-signed installers & updater signatures under: $BundleDir" -ForegroundColor Green
} else {
  Write-Host "Built installers under: $BundleDir" -ForegroundColor Green
}
Get-ChildItem $BundleDir -Recurse -Include "*.exe","*.msi","*.sig" -ErrorAction SilentlyContinue | ForEach-Object {
  $mb = [math]::Round(($_.Length / 1MB), 2)
  Write-Output ("  - {0} ({1} MB)" -f $_.FullName, $mb)
}
