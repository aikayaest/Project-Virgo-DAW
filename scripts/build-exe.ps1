param(
  [ValidateSet("virgo-constellation-medallion", "virgo-constellation-lyre", "virgo-glyph-starlight")]
  [string]$IconName = "virgo-constellation-medallion",
  [switch]$Force
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$IconsDir = Join-Path $Root "assets\icons"
$SelectedIco = Join-Path $IconsDir "$IconName.ico"
$ActiveIco = Join-Path $IconsDir "virgo-daw.ico"

if (-not (Test-Path $SelectedIco)) {
  throw "Icon not found: $SelectedIco"
}
Copy-Item $SelectedIco $ActiveIco -Force

$ElectronDist = Join-Path $Root "node_modules\electron\dist"
if (-not (Test-Path (Join-Path $ElectronDist "electron.exe"))) {
  throw "Electron binary not found at $ElectronDist"
}

$AppDir = Join-Path $Root "app"
$AppExe = Join-Path $AppDir "Virgo Studio.exe"

# Stop running Virgo Studio / legacy Virgo DAW before updating binary
Get-Process "Virgo Studio","Virgo DAW" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Milliseconds 300

if ($Force -or -not (Test-Path $AppDir)) {
  if (Test-Path $AppDir) { Remove-Item -Recurse -Force $AppDir }
  Copy-Item -Recurse -Force $ElectronDist $AppDir
}

# Replace electron.exe or legacy Virgo DAW.exe with Virgo Studio.exe so Windows Taskbar pins Virgo Studio natively!
$OrigElectron = Join-Path $AppDir "electron.exe"
$LegacyExe = Join-Path $AppDir "Virgo DAW.exe"
if (Test-Path $OrigElectron) {
  if (Test-Path $AppExe) { Remove-Item -Force $AppExe }
  Rename-Item $OrigElectron "Virgo Studio.exe"
}
if (Test-Path $LegacyExe) {
  if (Test-Path $AppExe) { Remove-Item -Force $LegacyExe } else { Rename-Item $LegacyExe "Virgo Studio.exe" }
}

# Remove Electron's default welcome app and wire resources/app directly to workspace dist-electron/main.js
$DefaultAsar = Join-Path $AppDir "resources\default_app.asar"
if (Test-Path $DefaultAsar) { Remove-Item -Force $DefaultAsar }

$ResApp = Join-Path $AppDir "resources\app"
New-Item -ItemType Directory -Force $ResApp | Out-Null
@'
{
  "name": "virgo-daw",
  "productName": "Virgo Studio",
  "version": "1.0.0",
  "main": "main.js"
}
'@ | Set-Content -Encoding UTF8 (Join-Path $ResApp "package.json")

@'
const path = require('path');
const workspaceMain = path.resolve(__dirname, '..', '..', '..', 'dist-electron', 'main.js');
require(workspaceMain);
'@ | Set-Content -Encoding UTF8 (Join-Path $ResApp "main.js")

# Stamp custom Virgo Constellation icon & Windows ProductName/Description directly into Virgo Studio.exe
$Rcedit = Join-Path $Root "node_modules\rcedit\bin\rcedit-x64.exe"
if (-not (Test-Path $Rcedit)) {
  throw "rcedit-x64.exe not found at $Rcedit"
}

& $Rcedit $AppExe `
  --set-icon $ActiveIco `
  --set-version-string "ProductName" "Virgo Studio" `
  --set-version-string "FileDescription" "Virgo Studio - Parthenos Studio" `
  --set-version-string "InternalName" "Virgo Studio" `
  --set-version-string "OriginalFilename" "Virgo Studio.exe" `
  --set-version-string "CompanyName" "Parthenos Studio" `
  --set-file-version "1.0.0.0" `
  --set-product-version "1.0.0.0"
if ($LASTEXITCODE -ne 0) {
  throw "rcedit failed with exit code $LASTEXITCODE"
}

# Remove old C# wrapper exe & legacy Virgo DAW shortcuts if present
foreach ($OldPath in @(
  (Join-Path $Root "Virgo Studio.exe"),
  (Join-Path $Root "Virgo DAW.exe"),
  (Join-Path $Root "Virgo DAW.lnk"),
  (Join-Path ([Environment]::GetFolderPath('Desktop')) "Virgo DAW.lnk")
)) {
  if (Test-Path $OldPath) { Remove-Item -Force $OldPath -ErrorAction SilentlyContinue }
}

# Create clean shortcuts (Desktop + Workspace Root) pointing directly to app\Virgo Studio.exe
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
  $Shortcut.Description = "Virgo Studio - Agent-Native Parthenos Studio"
  $Shortcut.Save()
}

Write-Output "Built Taskbar-Pinnable App: $AppExe (icon: $IconName)"
Write-Output "Desktop shortcut: $(Join-Path $Desktop 'Virgo Studio.lnk')"
Write-Output "Workspace shortcut: $(Join-Path $Root 'Virgo Studio.lnk')"
