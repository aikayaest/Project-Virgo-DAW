<#
.SYNOPSIS
  Upgrades an existing Virgo Studio .venv to NVIDIA CUDA 12 GPU acceleration for DiffSinger ONNX.
.DESCRIPTION
  Detects an NVIDIA GPU, cleanly replaces onnxruntime-directml / onnxruntime with onnxruntime-gpu
  and self-contained CUDA 12 / cuDNN pip wheels (no system CUDA Toolkit install required), and
  verifies that CUDAExecutionProvider is available.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\scripts\upgrade_gpu_runtime.ps1
#>
param(
  [switch]$Force
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$VenvPy = Join-Path $Root ".venv\Scripts\python.exe"
$CudaReq = Join-Path $Root "python\requirements-cuda.txt"

if (-not (Test-Path $VenvPy)) {
  Write-Host "ERROR: .venv not found at $VenvPy. Run setup.ps1 first." -ForegroundColor Red
  exit 1
}

$HasNvidia = $false
$GpuName = ""
try {
  $SmiOut = & nvidia-smi --query-gpu=name --format=csv,noheader 2>$null
  if ($LASTEXITCODE -eq 0 -and $SmiOut) {
    $HasNvidia = $true
    $GpuName = ($SmiOut | Select-Object -First 1).Trim()
  }
} catch {}

if (-not $HasNvidia -and -not $Force) {
  Write-Host "No NVIDIA GPU detected via nvidia-smi. Skipping CUDA upgrade (pass -Force to override)." -ForegroundColor Yellow
  exit 0
}

Write-Host "Upgrading Virgo Studio .venv for NVIDIA CUDA acceleration ($GpuName)..." -ForegroundColor Cyan

# Remove conflicting onnxruntime packages cleanly before installing onnxruntime-gpu
$PrevEAP = $ErrorActionPreference
$ErrorActionPreference = "Continue"
& $VenvPy -m pip uninstall -y onnxruntime-directml onnxruntime 2>&1 | Out-Null
& $VenvPy -m pip install --upgrade pip --quiet 2>&1 | Out-Null
& $VenvPy -m pip install -r $CudaReq
$InstallExit = $LASTEXITCODE
$ErrorActionPreference = $PrevEAP
if ($InstallExit -ne 0) {
  Write-Host "ERROR: Failed to install CUDA runtime wheels." -ForegroundColor Red
  exit 1
}

$VerifyCode = @"
import ctypes, sys
from pathlib import Path
sys.path.insert(0, str(Path(r'$Root') / 'python'))
from dsp.voice_backends.diffsinger_onnx import _preload_cuda_dlls
_preload_cuda_dlls()
import onnxruntime as ort
provs = ort.get_available_providers()
print('onnxruntime:', ort.__version__, 'providers:', provs)
assert 'CUDAExecutionProvider' in provs, 'CUDAExecutionProvider not available'
for dll in ('cudart64_12.dll', 'cublas64_12.dll', 'cublasLt64_12.dll', 'cudnn64_9.dll'):
    ctypes.CDLL(dll)
print('CUDA 12 + cuDNN 9 DLL check passed!')
"@
& $VenvPy -c $VerifyCode
if ($LASTEXITCODE -ne 0) {
  Write-Host "WARNING: onnxruntime-gpu installed, but CUDAExecutionProvider verification failed. DiffSinger will fall back to CPU automatically." -ForegroundColor Yellow
  exit 1
}

Write-Host "SUCCESS: Virgo Studio DiffSinger CUDA GPU acceleration is ready!" -ForegroundColor Green
