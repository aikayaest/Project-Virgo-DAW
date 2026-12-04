# Register .virgodaw file association and custom Virgo Studio document icon in Windows Explorer (HKCU)
$ErrorActionPreference = "Stop"
$root    = Split-Path -Parent $PSScriptRoot
$icoPath = Join-Path $root "assets\icons\virgodaw-file.ico"
$exePath = Join-Path $root "app\Virgo Studio.exe"
$extKey  = "HKCU:\Software\Classes\.virgodaw"
$progKey = "HKCU:\Software\Classes\VirgoDAW.Project"

New-Item -Path $extKey -Force | Out-Null
Set-ItemProperty -Path $extKey -Name "(default)" -Value "VirgoDAW.Project"
Set-ItemProperty -Path $extKey -Name "Content Type" -Value "application/x-virgo-daw-project"
Set-ItemProperty -Path $extKey -Name "PerceivedType" -Value "audio"

New-Item -Path $progKey -Force | Out-Null
Set-ItemProperty -Path $progKey -Name "(default)" -Value "Virgo Studio Project File"

New-Item -Path "$progKey\DefaultIcon" -Force | Out-Null
Set-ItemProperty -Path "$progKey\DefaultIcon" -Name "(default)" -Value "`"$icoPath`",0"

New-Item -Path "$progKey\shell\open\command" -Force | Out-Null
Set-ItemProperty -Path "$progKey\shell\open\command" -Name "(default)" -Value "`"$exePath`" `"%1`""

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class ShellNotifyVirgoDawFile {
    [DllImport("shell32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    public static extern void SHChangeNotify(uint wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2);
}
"@
[ShellNotifyVirgoDawFile]::SHChangeNotify(0x08000000, 0x0000, [IntPtr]::Zero, [IntPtr]::Zero)
Write-Host "Registered .virgodaw file icon -> $icoPath"
