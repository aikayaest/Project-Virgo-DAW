from __future__ import annotations

import os
from pathlib import Path
from typing import Optional

WORKSPACE_ROOT = Path(__file__).resolve().parent.parent
PYTHON_DIR = WORKSPACE_ROOT / "python"
ASSETS_DIR = WORKSPACE_ROOT / "assets"
SAMPLES_DIR = ASSETS_DIR / "samples"
KITS_DIR = SAMPLES_DIR / "kits"
USER_SAMPLES_DIR = SAMPLES_DIR / "user"
SOUNDFONTS_DIR = ASSETS_DIR / "soundfonts"
PROJECTS_DIR = Path(os.environ.get("VIRGO_PROJECTS_DIR", str(WORKSPACE_ROOT / "projects")))

DEFAULT_SF2_PATH = SOUNDFONTS_DIR / "AetherStudio_GM_Starter.sf2"

_parthenos_env = os.environ.get("PARTHENOS_VAULT", "").strip()
PARTHENOS_VAULT: Optional[Path] = Path(_parthenos_env) if _parthenos_env else None
PARTHENOS_SCRIPT: Optional[Path] = (PARTHENOS_VAULT / "parthenos.py") if PARTHENOS_VAULT else None

STATE_SERVER_HOST = os.environ.get("AETHER_HOST", "127.0.0.1")
STATE_SERVER_PORT = int(os.environ.get("AETHER_PORT", "8765"))
STATE_SERVER_URL = f"http://{STATE_SERVER_HOST}:{STATE_SERVER_PORT}"

SAMPLE_RATE = 44100


def ensure_workspace_dirs() -> None:
    for d in (
        ASSETS_DIR,
        SAMPLES_DIR,
        KITS_DIR,
        USER_SAMPLES_DIR,
        SOUNDFONTS_DIR,
        PROJECTS_DIR,
    ):
        d.mkdir(parents=True, exist_ok=True)
