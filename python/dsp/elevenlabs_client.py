from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path
from typing import Any, Dict, List, Optional

import httpx

from config import SAMPLE_RATE, WORKSPACE_ROOT

SECRETS_FILE = WORKSPACE_ROOT / ".virgo-secrets.json"
ELEVENLABS_BASE = "https://api.elevenlabs.io/v1"

VOCALOID_PERSONAS: List[Dict[str, Any]] = [
    {
        "id": "mirai",
        "name": "CHiAKi Bright",
        "subtitle": "Clear Anime Pop (DiffSinger AI)",
        "backend": "diffsinger_onnx",
        "formant_shift_st": 0.8,
        "vibrato_rate_hz": 5.5,
        "vibrato_depth_cents": 20.0,
        "breathiness": 0.13,
        "brightness": 0.74,
        "pitch_offset": 2,
        "color": "#38bdf8",
    },
    {
        "id": "sora",
        "name": "CHiAKi Soft",
        "subtitle": "Dreamy Ballad / Lo-Fi (DiffSinger AI)",
        "backend": "diffsinger_onnx",
        "formant_shift_st": 0.0,
        "vibrato_rate_hz": 5.0,
        "vibrato_depth_cents": 18.0,
        "breathiness": 0.24,
        "brightness": 0.56,
        "pitch_offset": 0,
        "color": "#2dd4bf",
    },
    {
        "id": "neko",
        "name": "CHiAKi Kawaii",
        "subtitle": "Cute High Anime (DiffSinger AI)",
        "backend": "diffsinger_onnx",
        "formant_shift_st": 2.8,
        "vibrato_rate_hz": 5.8,
        "vibrato_depth_cents": 18.0,
        "breathiness": 0.14,
        "brightness": 0.82,
        "pitch_offset": 4,
        "color": "#f472b6",
    },
    {
        "id": "astra",
        "name": "CHiAKi Power",
        "subtitle": "Rock / Chorus Belt (DiffSinger AI)",
        "backend": "diffsinger_onnx",
        "formant_shift_st": -0.4,
        "vibrato_rate_hz": 5.6,
        "vibrato_depth_cents": 24.0,
        "breathiness": 0.08,
        "brightness": 0.88,
        "pitch_offset": 3,
        "color": "#34d399",
    },
    {
        "id": "kuro",
        "name": "CHiAKi Deep",
        "subtitle": "Low Moody / Androgynous (DiffSinger AI)",
        "backend": "diffsinger_onnx",
        "formant_shift_st": -4.2,
        "vibrato_rate_hz": 4.8,
        "vibrato_depth_cents": 18.0,
        "breathiness": 0.15,
        "brightness": 0.50,
        "pitch_offset": -5,
        "color": "#a855f7",
    },
    {
        "id": "vesper",
        "name": "CHiAKi Ethereal",
        "subtitle": "Airy Emotional Choir (DiffSinger AI)",
        "backend": "diffsinger_onnx",
        "formant_shift_st": 0.5,
        "vibrato_rate_hz": 4.6,
        "vibrato_depth_cents": 26.0,
        "breathiness": 0.30,
        "brightness": 0.62,
        "pitch_offset": 2,
        "color": "#facc15",
    },
]


def _read_secrets() -> Dict[str, Any]:
    if not SECRETS_FILE.exists():
        return {}
    try:
        return json.loads(SECRETS_FILE.read_text(encoding="utf-8"))
    except Exception:
        return {}


def _write_secrets(data: Dict[str, Any]) -> None:
    SECRETS_FILE.write_text(json.dumps(data, indent=2), encoding="utf-8")


def get_elevenlabs_api_key() -> Optional[str]:
    env_key = os.environ.get("ELEVENLABS_API_KEY", "").strip()
    if env_key:
        return env_key
    key = str(_read_secrets().get("elevenlabs_api_key", "")).strip()
    return key or None


def set_elevenlabs_api_key(api_key: Optional[str]) -> Dict[str, Any]:
    secrets = _read_secrets()
    cleaned = (api_key or "").strip()
    if cleaned:
        secrets["elevenlabs_api_key"] = cleaned
    else:
        secrets.pop("elevenlabs_api_key", None)
    _write_secrets(secrets)
    return get_elevenlabs_status()


def mask_key(key: Optional[str]) -> str:
    if not key:
        return ""
    if len(key) <= 8:
        return "*" * len(key)
    return f"{key[:4]}...{key[-4:]}"


def get_elevenlabs_status() -> Dict[str, Any]:
    key = get_elevenlabs_api_key()
    return {
        "configured": bool(key),
        "key_preview": mask_key(key),
        "secrets_path": str(SECRETS_FILE),
    }


def list_elevenlabs_voices(api_key: Optional[str] = None) -> List[Dict[str, Any]]:
    key = (api_key or get_elevenlabs_api_key() or "").strip()
    if not key:
        raise ValueError("ElevenLabs API key is not configured.")
    headers = {"xi-api-key": key, "Accept": "application/json"}
    with httpx.Client(timeout=20.0) as client:
        resp = client.get(f"{ELEVENLABS_BASE}/voices", headers=headers)
        if resp.status_code == 401:
            raise ValueError("ElevenLabs rejected this API key (401 Unauthorized).")
        resp.raise_for_status()
        payload = resp.json()
    voices = []
    for v in payload.get("voices", []):
        labels = v.get("labels") or {}
        voices.append(
            {
                "voice_id": v.get("voice_id", ""),
                "name": v.get("name", "Unnamed Voice"),
                "category": v.get("category", "premade"),
                "preview_url": v.get("preview_url"),
                "accent": labels.get("accent", ""),
                "gender": labels.get("gender", ""),
                "description": labels.get("description") or labels.get("use_case") or "",
            }
        )
    return voices


def synthesize_elevenlabs_tts(
    text: str,
    voice_id: str,
    dest_wav: Path,
    model_id: str = "eleven_v3",
    stability: float = 0.5,
    similarity_boost: float = 0.75,
    style: float = 0.15,
    speed: float = 1.0,
    api_key: Optional[str] = None,
) -> Path:
    key = (api_key or get_elevenlabs_api_key() or "").strip()
    if not key:
        raise ValueError("ElevenLabs API key is not configured. Add it in Vocaloid & AI Voices or Settings.")
    if not text.strip():
        raise ValueError("Text prompt cannot be empty.")

    headers = {
        "xi-api-key": key,
        "Content-Type": "application/json",
        "Accept": "audio/mpeg",
    }
    stab = max(0.0, min(1.0, float(stability)))
    # Eleven v3 requires discrete TTD stability values: 0.0 (Creative), 0.5 (Natural), or 1.0 (Robust)
    if model_id.startswith("eleven_v3"):
        stab = min((0.0, 0.5, 1.0), key=lambda x: abs(x - stab))
        voice_settings: Dict[str, Any] = {
            "stability": stab,
            "similarity_boost": max(0.0, min(1.0, float(similarity_boost))),
            "speed": max(0.7, min(1.2, float(speed))),
        }
    else:
        voice_settings = {
            "stability": stab,
            "similarity_boost": max(0.0, min(1.0, float(similarity_boost))),
            "style": max(0.0, min(1.0, float(style))),
            "speed": max(0.7, min(1.2, float(speed))),
            "use_speaker_boost": True,
        }
    body = {
        "text": text.strip(),
        "model_id": model_id,
        "voice_settings": voice_settings,
    }
    with httpx.Client(timeout=60.0) as client:
        resp = client.post(
            f"{ELEVENLABS_BASE}/text-to-speech/{voice_id}",
            headers=headers,
            json=body,
        )
        if resp.status_code == 401:
            raise ValueError("ElevenLabs API key unauthorized (401).")
        if resp.status_code >= 400:
            raise RuntimeError(f"ElevenLabs error ({resp.status_code}): {resp.text[:240]}")
        mp3_bytes = resp.content

    dest_wav.parent.mkdir(parents=True, exist_ok=True)
    tmp_mp3 = dest_wav.with_suffix(".mp3")
    tmp_mp3.write_bytes(mp3_bytes)
    try:
        ffmpeg = shutil.which("ffmpeg")
        if not ffmpeg:
            raise RuntimeError("FFmpeg is required to convert ElevenLabs MP3 output to 24-bit WAV.")
        subprocess.run(
            [ffmpeg, "-y", "-i", str(tmp_mp3), "-ar", str(SAMPLE_RATE), "-ac", "2", "-c:a", "pcm_s24le", str(dest_wav)],
            capture_output=True,
            check=True,
        )
    finally:
        tmp_mp3.unlink(missing_ok=True)
    return dest_wav
