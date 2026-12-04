param(
  [switch]$DebugBuild
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

Write-Host "[1/3] Building Virgo Studio React renderer (Vite)..." -ForegroundColor Cyan
& npm.cmd run build:renderer
if ($LASTEXITCODE -ne 0) {
  throw "Vite renderer build failed with exit code $LASTEXITCODE"
}

$TargetSub = if ($DebugBuild) { "debug" } else { "release" }

Write-Host "[2/3] Building native Rust + Tauri v2 binaries (virgo-studio, virgo-cli & virgo-plugin-host)..." -ForegroundColor Cyan
if ($DebugBuild) {
  & cargo build -p virgo-desktop -p virgo-cli -p virgo-plugin-host
} else {
  & cargo build --release -p virgo-desktop -p virgo-cli -p virgo-plugin-host
}
if ($LASTEXITCODE -ne 0) {
  throw "Cargo build failed with exit code $LASTEXITCODE"
}

$SrcStudio = Join-Path $Root "target\$TargetSub\virgo-studio.exe"
$SrcCli = Join-Path $Root "target\$TargetSub\virgo-cli.exe"
$SrcPluginHost = Join-Path $Root "target\$TargetSub\virgo-plugin-host.exe"
if (-not (Test-Path $SrcStudio)) { throw "Built binary not found: $SrcStudio" }
if (-not (Test-Path $SrcCli)) { throw "Built CLI not found: $SrcCli" }
if (-not (Test-Path $SrcPluginHost)) { throw "Built plugin host not found: $SrcPluginHost" }

Write-Host "[3/3] Deploying native binaries & shortcuts into app/..." -ForegroundColor Cyan
Get-Process "Virgo Studio","Virgo DAW","virgo-studio","virgo-plugin-host" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 300

$AppDir = Join-Path $Root "app"
if (Test-Path $AppDir) { Remove-Item -Recurse -Force $AppDir }
New-Item -ItemType Directory -Force $AppDir | Out-Null

$AppExe = Join-Path $AppDir "Virgo Studio.exe"
$AppCli = Join-Path $AppDir "virgo-cli.exe"
$AppPluginHost = Join-Path $AppDir "virgo-plugin-host.exe"
Copy-Item $SrcStudio $AppExe -Force
Copy-Item $SrcCli $AppCli -Force
Copy-Item $SrcPluginHost $AppPluginHost -Force

# Bundle onnxruntime.dll (MIT) if present in runtime/onnxruntime/ so pure-Rust DiffSinger ONNX runs out of the box with zero Python!
$OrtDir = Join-Path $Root "runtime\onnxruntime"
if (Test-Path (Join-Path $OrtDir "onnxruntime.dll")) {
  Get-ChildItem $OrtDir -Filter "*.dll" | ForEach-Object {
    Copy-Item $_.FullName (Join-Path $AppDir $_.Name) -Force
  }
  Write-Host "Bundled ONNX Runtime DLLs from runtime\onnxruntime\" -ForegroundColor Green
}

$WshShell = New-Object -ComObject WScript.Shell
$Desktop = [Environment]::GetFolderPath('Desktop')
foreach ($ShortcutPath in @(
  (Join-Path $Desktop "Virgo Studio.lnk"),
  (Join-Path $Root "Virgo Studio.lnk")
)) {
  $Shortcut = $WshShell.CreateShortcut($ShortcutPath)
  $Shortcut.TargetPath = $AppExe
  $Shortcut.WorkingDirectory = $Root
  $Shortcut.IconLocation = "$AppExe,0"
  $Shortcut.Description = "Virgo Studio v2 - Pure-Rust & Tauri v2 Agent-Native Desktop DAW"
  $Shortcut.Save()
}

$SizeMb = [math]::Round(((Get-Item $AppExe).Length / 1MB), 2)
Write-Output "Built Native Tauri v2 App: $AppExe ($SizeMb MB)"
Write-Output "Built Headless CLI & Named-Pipe MCP: $AppCli"
Write-Output "Built Isolated 64-bit CLAP/VST3 Worker: $AppPluginHost"
