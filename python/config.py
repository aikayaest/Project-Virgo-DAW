from __future__ import annotations

import json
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
VOICEBANKS_DIR = ASSETS_DIR / "voicebanks"
PROJECTS_DIR = Path(os.environ.get("VIRGO_PROJECTS_DIR", str(WORKSPACE_ROOT / "projects")))
VAULT_CONFIG_PATH = WORKSPACE_ROOT / ".virgo-vault.json"

DEFAULT_SF2_PATH = SOUNDFONTS_DIR / "AetherStudio_GM_Starter.sf2"


def get_vault_dir() -> Optional[Path]:
    """Resolve the user's connected Markdown Vault directory (UI config -> VIRGO_VAULT env -> legacy fallback)."""
    try:
        if VAULT_CONFIG_PATH.exists():
            cfg = json.loads(VAULT_CONFIG_PATH.read_text(encoding="utf-8"))
            raw = str(cfg.get("vault_path") or "").strip()
            if raw:
                return Path(raw).expanduser()
    except Exception:
        pass
    env_val = (os.environ.get("VIRGO_VAULT") or os.environ.get("PARTHENOS_VAULT") or "").strip()
    return Path(env_val).expanduser() if env_val else None


def save_vault_dir(vault_path: Optional[str]) -> Optional[Path]:
    """Persist or clear the connected Markdown Vault path in .virgo-vault.json."""
    clean = (vault_path or "").strip()
    if not clean:
        if VAULT_CONFIG_PATH.exists():
            VAULT_CONFIG_PATH.unlink()
        return None
    p = Path(clean).expanduser().resolve()
    p.mkdir(parents=True, exist_ok=True)
    VAULT_CONFIG_PATH.write_text(
        json.dumps({"vault_path": str(p)}, indent=2),
        encoding="utf-8",
    )
    return p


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
        VOICEBANKS_DIR,
        PROJECTS_DIR,
    ):
        d.mkdir(parents=True, exist_ok=True)
