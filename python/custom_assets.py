from __future__ import annotations

import re
import shutil
import zipfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from config import KITS_DIR, SOUNDFONTS_DIR, VOICEBANKS_DIR, ensure_workspace_dirs

AUDIO_EXTS = {".wav", ".mp3", ".flac", ".ogg", ".m4a", ".aiff"}


def _safe_name(name: str, fallback: str = "custom") -> str:
    clean = re.sub(r"[^a-zA-Z0-9._-]+", "_", (name or "").strip()).strip("._-")
    return clean[:64] or fallback


def list_custom_assets() -> Dict[str, Any]:
    """List installed SoundFont (.sf2) instruments, WAV Drum Kits, and local Vocaloid/DiffSinger voicebanks."""
    ensure_workspace_dirs()
    soundfonts = sorted(
        [
            {
                "name": p.stem,
                "filename": p.name,
                "path": str(p),
                "size_mb": round(p.stat().st_size / (1024 * 1024), 2),
            }
            for p in SOUNDFONTS_DIR.glob("*.sf2")
            if p.is_file()
        ],
        key=lambda x: x["name"].lower(),
    )

    drum_kits = []
    if KITS_DIR.exists():
        for d in sorted(KITS_DIR.iterdir(), key=lambda p: p.name.lower()):
            if not d.is_dir() or d.name.startswith("."):
                continue
            samples = sorted([f.name for f in d.iterdir() if f.is_file() and f.suffix.lower() in AUDIO_EXTS])
            if samples:
                drum_kits.append({"name": d.name, "path": str(d), "sample_count": len(samples), "samples": samples[:16]})

    voicebanks = []
    if VOICEBANKS_DIR.exists():
        for d in sorted(VOICEBANKS_DIR.iterdir(), key=lambda p: p.name.lower()):
            if not d.is_dir() or d.name.startswith("."):
                continue
            has_ds = (d / "dsconfig.yaml").exists() or any(d.rglob("dsconfig.yaml"))
            has_onnx = any(d.rglob("*.onnx"))
            voicebanks.append(
                {
                    "name": d.name,
                    "path": str(d),
                    "type": "diffsinger_onnx" if (has_ds or has_onnx) else "custom_voicebank",
                    "ready": bool(has_ds or has_onnx),
                }
            )

    return {
        "ok": True,
        "folders": {
            "soundfonts": str(SOUNDFONTS_DIR),
            "drum_kits": str(KITS_DIR),
            "voicebanks": str(VOICEBANKS_DIR),
        },
        "soundfonts": soundfonts,
        "drum_kits": drum_kits,
        "voicebanks": voicebanks,
    }


def import_soundfont_from_path(source_path: str) -> Dict[str, Any]:
    ensure_workspace_dirs()
    src = Path(source_path).expanduser().resolve()
    if not src.exists() or not src.is_file():
        return {"ok": False, "error": f"SoundFont file not found: {src}"}
    if src.suffix.lower() != ".sf2":
        return {"ok": False, "error": "Only SoundFont 2 (.sf2) files are supported."}
    dst = SOUNDFONTS_DIR / f"{_safe_name(src.stem, 'custom_instrument')}.sf2"
    if src != dst:
        shutil.copy2(src, dst)
    return {"ok": True, "name": dst.stem, "path": str(dst)}


def import_soundfont_bytes(filename: str, data: bytes) -> Dict[str, Any]:
    ensure_workspace_dirs()
    stem = Path(filename or "custom.sf2").stem
    if not filename.lower().endswith(".sf2"):
        return {"ok": False, "error": "Only SoundFont 2 (.sf2) files are supported."}
    dst = SOUNDFONTS_DIR / f"{_safe_name(stem, 'custom_instrument')}.sf2"
    dst.write_bytes(data)
    return {"ok": True, "name": dst.stem, "path": str(dst)}


def import_drum_kit_from_dir(kit_name: str, source_dir: str) -> Dict[str, Any]:
    ensure_workspace_dirs()
    src = Path(source_dir).expanduser().resolve()
    if not src.exists() or not src.is_dir():
        return {"ok": False, "error": f"Drum kit folder not found: {src}"}
    safe_kit = _safe_name(kit_name or src.name, "custom_kit")
    dst_dir = KITS_DIR / safe_kit
    dst_dir.mkdir(parents=True, exist_ok=True)
    copied: List[str] = []
    for f in src.iterdir():
        if f.is_file() and f.suffix.lower() in AUDIO_EXTS:
            shutil.copy2(f, dst_dir / f.name)
            copied.append(f.name)
    if not copied:
        return {"ok": False, "error": f"No audio files ({', '.join(sorted(AUDIO_EXTS))}) found in {src}"}
    return {"ok": True, "kit_name": safe_kit, "path": str(dst_dir), "samples_imported": len(copied), "files": copied}


def import_drum_kit_files(kit_name: str, files: List[Tuple[str, bytes]]) -> Dict[str, Any]:
    ensure_workspace_dirs()
    safe_kit = _safe_name(kit_name, "custom_kit")
    dst_dir = KITS_DIR / safe_kit
    dst_dir.mkdir(parents=True, exist_ok=True)
    saved: List[str] = []
    for fname, raw in files:
        ext = Path(fname).suffix.lower()
        if ext not in AUDIO_EXTS:
            continue
        clean_file = f"{_safe_name(Path(fname).stem, 'hit')}{ext}"
        (dst_dir / clean_file).write_bytes(raw)
        saved.append(clean_file)
    if not saved:
        return {"ok": False, "error": "No valid audio files (.wav/.mp3/.flac/.ogg) uploaded."}
    return {"ok": True, "kit_name": safe_kit, "path": str(dst_dir), "samples_imported": len(saved), "files": saved}


def _extract_voicebank_zip(zip_path: Path, target_dir: Path) -> None:
    target_dir.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(zip_path, "r") as zf:
        for member in zf.infolist():
            member_path = Path(member.filename)
            if member_path.is_absolute() or ".." in member_path.parts:
                continue
            zf.extract(member, target_dir)
    # Flatten if zip contained a single nested root folder
    entries = [p for p in target_dir.iterdir() if p.name != "__MACOSX"]
    if len(entries) == 1 and entries[0].is_dir():
        nested = entries[0]
        for child in list(nested.iterdir()):
            shutil.move(str(child), str(target_dir / child.name))
        shutil.rmtree(nested, ignore_errors=True)


def import_voicebank_from_path(source_path: str, name: Optional[str] = None) -> Dict[str, Any]:
    ensure_workspace_dirs()
    src = Path(source_path).expanduser().resolve()
    if not src.exists():
        return {"ok": False, "error": f"Voicebank source not found: {src}"}
    vb_name = _safe_name(name or src.stem, "custom_voicebank")
    dst_dir = VOICEBANKS_DIR / vb_name
    if src.is_dir():
        if src != dst_dir:
            if dst_dir.exists():
                shutil.rmtree(dst_dir)
            shutil.copytree(src, dst_dir)
    elif src.is_file() and src.suffix.lower() == ".zip":
        if dst_dir.exists():
            shutil.rmtree(dst_dir)
        _extract_voicebank_zip(src, dst_dir)
    else:
        return {"ok": False, "error": "Voicebank must be a folder or a .zip archive containing a DiffSinger/OpenUtau voicebank."}
    has_ds = (dst_dir / "dsconfig.yaml").exists() or any(dst_dir.rglob("dsconfig.yaml"))
    return {"ok": True, "name": vb_name, "path": str(dst_dir), "diffsinger_detected": has_ds}


def import_voicebank_zip_bytes(filename: str, data: bytes, name: Optional[str] = None) -> Dict[str, Any]:
    ensure_workspace_dirs()
    if not (filename or "").lower().endswith(".zip"):
        return {"ok": False, "error": "Please upload a .zip archive containing your DiffSinger/OpenUtau voicebank."}
    vb_name = _safe_name(name or Path(filename).stem, "custom_voicebank")
    dst_dir = VOICEBANKS_DIR / vb_name
    tmp_zip = VOICEBANKS_DIR / f".tmp_{vb_name}.zip"
    try:
        tmp_zip.write_bytes(data)
        if dst_dir.exists():
            shutil.rmtree(dst_dir)
        _extract_voicebank_zip(tmp_zip, dst_dir)
    finally:
        if tmp_zip.exists():
            tmp_zip.unlink(missing_ok=True)
    has_ds = (dst_dir / "dsconfig.yaml").exists() or any(dst_dir.rglob("dsconfig.yaml"))
    return {"ok": True, "name": vb_name, "path": str(dst_dir), "diffsinger_detected": has_ds}
