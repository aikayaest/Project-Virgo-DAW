param(
  [ValidateSet("all", "nsis", "msi")]
  [string]$Target = "all"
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

$BundleArgs = @("--config", "apps/virgo-desktop/tauri.bundle.conf.json")
if ($Target -ne "all") {
  $BundleArgs += @("--bundles", $Target)
}

Write-Host "[3/3] Packaging native Windows installer(s) via Tauri v2 bundler ($Target)..." -ForegroundColor Cyan
& npx.cmd --yes @tauri-apps/cli@^2.9.0 build @BundleArgs
if ($LASTEXITCODE -ne 0) {
  throw "Tauri installer build failed with exit code $LASTEXITCODE"
}

$BundleDir = Join-Path $Root "target\release\bundle"
Write-Host ""
Write-Host "Built installers under: $BundleDir" -ForegroundColor Green
Get-ChildItem $BundleDir -Recurse -Include "*.exe","*.msi" -ErrorAction SilentlyContinue | ForEach-Object {
  $mb = [math]::Round(($_.Length / 1MB), 2)
  Write-Output ("  - {0} ({1} MB)" -f $_.FullName, $mb)
}
