from __future__ import annotations

import hashlib
import shutil
import subprocess
from pathlib import Path
from typing import Any, Dict, List

import soundfile as sf

from config import ASSETS_DIR, WORKSPACE_ROOT

SFX_DIR = ASSETS_DIR / "sfx"
SFX_CATEGORIES = [
    "Foley",
    "Impacts",
    "Transitions",
    "Ambience",
    "UI_Glitch",
    "Custom",
]
AUDIO_EXTS = {".wav", ".mp3", ".ogg", ".flac", ".m4a"}


def ensure_sfx_dirs() -> Path:
    SFX_DIR.mkdir(parents=True, exist_ok=True)
    for cat in SFX_CATEGORIES:
        (SFX_DIR / cat).mkdir(parents=True, exist_ok=True)
    readme = SFX_DIR / "README.txt"
    if not readme.exists():
        readme.write_text(
            "Virgo DAW — Sound Effects (SFX) Library\n"
            "=======================================\n"
            "Drop any CC0 / royalty-free .wav, .mp3, .ogg, .flac, or .m4a files into\n"
            "any category subfolder (Foley, Impacts, Transitions, Ambience, UI_Glitch, Custom).\n"
            "Virgo DAW (and your AI agents via MCP) will automatically index them for instant\n"
            "preview and drag-and-drop placement onto the timeline.\n",
            encoding="utf-8",
        )
    return SFX_DIR


def _probe_duration(path: Path) -> float:
    try:
        if path.suffix.lower() in (".wav", ".flac", ".ogg"):
            info = sf.info(str(path))
            return round(float(info.frames) / max(1, info.samplerate), 2)
    except Exception:
        pass
    try:
        ffprobe = shutil.which("ffprobe")
        if ffprobe:
            res = subprocess.run(
                [
                    ffprobe,
                    "-v",
                    "error",
                    "-show_entries",
                    "format=duration",
                    "-of",
                    "default=noprint_wrappers=1:nokey=1",
                    str(path),
                ],
                capture_output=True,
                text=True,
                timeout=3,
            )
            if res.returncode == 0 and res.stdout.strip():
                return round(float(res.stdout.strip()), 2)
    except Exception:
        pass
    return 0.0


def list_sfx_library() -> Dict[str, Any]:
    ensure_sfx_dirs()
    items: List[Dict[str, Any]] = []
    for p in sorted(SFX_DIR.rglob("*")):
        if not p.is_file() or p.suffix.lower() not in AUDIO_EXTS:
            continue
        rel_to_sfx = p.relative_to(SFX_DIR)
        category = rel_to_sfx.parts[0] if len(rel_to_sfx.parts) > 1 else "Custom"
        rel_workspace = p.relative_to(WORKSPACE_ROOT).as_posix()
        item_id = hashlib.md5(rel_workspace.encode("utf-8")).hexdigest()[:10]
        items.append(
            {
                "id": item_id,
                "name": p.stem.replace("_", " ").replace("-", " ").strip() or p.stem,
                "category": category,
                "rel_path": rel_workspace,
                "abs_path": str(p.resolve()),
                "duration_s": _probe_duration(p),
                "size_bytes": p.stat().st_size,
            }
        )
    return {
        "sfx_dir": str(SFX_DIR.resolve()),
        "categories": SFX_CATEGORIES,
        "items": items,
    }


def save_sfx_bytes(filename: str, content: bytes, category: str = "Custom") -> Dict[str, Any]:
    ensure_sfx_dirs()
    cat = category if category in SFX_CATEGORIES else "Custom"
    safe_name = Path(filename).name.replace("..", "_")
    if Path(safe_name).suffix.lower() not in AUDIO_EXTS:
        safe_name = f"{Path(safe_name).stem}.wav"
    dest = SFX_DIR / cat / safe_name
    if dest.exists():
        stem = dest.stem
        suf = dest.suffix
        i = 2
        while dest.exists():
            dest = SFX_DIR / cat / f"{stem}_{i}{suf}"
            i += 1
    dest.write_bytes(content)
    rel_workspace = dest.relative_to(WORKSPACE_ROOT).as_posix()
    return {
        "id": hashlib.md5(rel_workspace.encode("utf-8")).hexdigest()[:10],
        "name": dest.stem.replace("_", " ").replace("-", " ").strip() or dest.stem,
        "category": cat,
        "rel_path": rel_workspace,
        "abs_path": str(dest.resolve()),
        "duration_s": _probe_duration(dest),
        "size_bytes": dest.stat().st_size,
    }
