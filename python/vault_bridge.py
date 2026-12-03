from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional

from config import PARTHENOS_SCRIPT, PARTHENOS_VAULT
from models import ProjectState


def _run_parthenos(args: List[str], timeout: int = 20) -> Dict[str, Any]:
    """Run Parthenos Brain CLI strictly without ever requesting private notes."""
    if "--include-private" in args:
        raise ValueError("Privacy violation blocked: private notes are never accessed.")
    if PARTHENOS_VAULT is None or PARTHENOS_SCRIPT is None:
        return {
            "ok": False,
            "error": "Parthenos Brain integration is optional and not configured (set PARTHENOS_VAULT env var to enable).",
        }
    if not PARTHENOS_SCRIPT.exists():
        return {"ok": False, "error": f"Parthenos Brain not found at {PARTHENOS_SCRIPT}"}

    cmd = [
        sys.executable,
        str(PARTHENOS_SCRIPT),
        "--vault",
        str(PARTHENOS_VAULT),
        *args,
    ]
    try:
        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            check=False,
        )
    except Exception as exc:
        return {"ok": False, "error": str(exc)}

    stdout = (proc.stdout or "").strip()
    stderr = (proc.stderr or "").strip()
    if proc.returncode != 0:
        return {"ok": False, "error": stderr or stdout or f"Exit code {proc.returncode}"}

    if "--json" in args:
        try:
            return {"ok": True, "data": json.loads(stdout)}
        except json.JSONDecodeError:
            return {"ok": True, "raw": stdout}
    return {"ok": True, "raw": stdout}


def _extract_json_recipe(text: str) -> Optional[Dict[str, Any]]:
    m = re.search(r"```json\s*(\{.*?\})\s*```", text, flags=re.DOTALL)
    if not m:
        return None
    try:
        obj = json.loads(m.group(1))
        return obj if isinstance(obj, dict) else None
    except json.JSONDecodeError:
        return None


def _read_non_private_note_body(path_str: str) -> Optional[str]:
    """Safely read a vault note ONLY after confirming its frontmatter is NOT visibility: private."""
    p = Path(path_str)
    if not p.exists():
        return None
    try:
        text = p.read_text(encoding="utf-8", errors="replace")
    except Exception:
        return None
    # Strictly inspect YAML frontmatter before returning anything
    fm_match = re.match(r"^---\s*\n(.*?)\n---", text, flags=re.DOTALL)
    if fm_match:
        fm = fm_match.group(1)
        if re.search(r"^\s*visibility\s*:\s*private\b", fm, flags=re.IGNORECASE | re.MULTILINE):
            return None
    return text


def search_music_memory(query: str = "aether-daw", limit: int = 8) -> Dict[str, Any]:
    """Search non-private musical presets, recipes, and song hubs in Parthenos Brain."""
    q = (query or "aether-daw").strip()
    res = _run_parthenos(["search", q, "--limit", str(max(1, min(25, limit))), "--json"])
    if not res.get("ok"):
        return {"ok": False, "error": res.get("error", "Search failed"), "results": []}

    raw_data = res.get("data", {})
    items = raw_data if isinstance(raw_data, list) else raw_data.get("results", raw_data.get("matches", []))

    safe_results: List[Dict[str, Any]] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        if str(item.get("visibility", "public")).lower() == "private":
            continue
        note_path = item.get("path") or ""
        recipe = None
        if note_path:
            full_text = _read_non_private_note_body(note_path)
            if full_text is None:
                continue  # private or unreadable -> skip strictly
            recipe = _extract_json_recipe(full_text)
        safe_results.append(
            {
                "title": item.get("title", "Untitled"),
                "rel_path": item.get("rel_path", ""),
                "domain": item.get("domain", "content"),
                "note_type": item.get("note_type", "note"),
                "tags": item.get("tags", []),
                "snippet": item.get("snippet", "")[:320],
                "recipe": recipe,
            }
        )
    return {"ok": True, "query": q, "count": len(safe_results), "results": safe_results}


def save_preset_or_recipe(
    title: str,
    recipe_type: str,
    genre: str,
    payload: Dict[str, Any],
    notes: str = "",
    domain: str = "content",
    tags: Optional[List[str]] = None,
) -> Dict[str, Any]:
    """Save a reusable synth patch, drum kit, vocal/Auto-Tune chain, or song recipe to Parthenos Brain."""
    valid_domain = domain if domain in ("content", "software-ai", "general") else "content"
    tag_list = ["aether-daw", "music-recipe", recipe_type.lower().replace(" ", "-")]
    if genre:
        tag_list.append(genre.lower().replace(" ", "-"))
    if tags:
        tag_list.extend(t.strip() for t in tags if t.strip())
    dedup_tags = ",".join(dict.fromkeys(tag_list))

    recipe_envelope = {
        "schema": "aether-daw-recipe-v1",
        "recipe_type": recipe_type,
        "genre": genre,
        "title": title,
        "payload": payload,
    }

    body_lines = [
        f"# {title}",
        "",
        f"- **Recipe Type:** `{recipe_type}`",
        f"- **Genre:** `{genre}`",
        f"- **Source:** Aether DAW (`Digital Audio Workspace`)",
        "",
    ]
    if notes:
        body_lines.extend(["## Producer Notes", "", notes.strip(), ""])
    body_lines.extend(
        [
            "## Machine-Readable Recipe",
            "",
            "```json",
            json.dumps(recipe_envelope, indent=2),
            "```",
        ]
    )
    body = "\n".join(body_lines)

    res = _run_parthenos(
        [
            "note",
            "add",
            "--title",
            title,
            "--type",
            "reference",
            "--domain",
            valid_domain,
            "--tags",
            dedup_tags,
            "--visibility",
            "public",
            "--folder",
            "knowledge/content/daw-recipes",
            "--body",
            body,
            "--json",
        ]
    )
    return res


def save_song_project_hub(project: ProjectState, extra_notes: str = "") -> Dict[str, Any]:
    """Record a Song Project Hub note in Parthenos Brain with arrangement, key, BPM, and mix summary."""
    track_lines = []
    for t in project.tracks:
        fx_names = ", ".join(m.type for m in t.fx if m.enabled) or "None"
        track_lines.append(
            f"- **{t.name}** (`{t.type}` / `{t.instrument.engine}` — preset: `{t.instrument.preset_name}`, bus: `{t.bus}`, FX: {fx_names})"
        )

    hub_payload = {
        "schema": "aether-daw-song-hub-v1",
        "project_id": project.id,
        "name": project.name,
        "genre": project.genre,
        "bpm": project.transport.bpm,
        "key": project.transport.key,
        "scale": project.transport.scale,
        "time_signature": f"{project.transport.time_signature_num}/{project.transport.time_signature_den}",
        "file_path": project.file_path,
        "track_count": len(project.tracks),
    }

    body = "\n".join(
        [
            f"# Song Hub: {project.name}",
            "",
            f"- **Genre:** `{project.genre}`",
            f"- **Tempo / Key:** `{project.transport.bpm} BPM` | `{project.transport.key} {project.transport.scale}` | `{project.transport.time_signature_num}/{project.transport.time_signature_den}`",
            f"- **Project File:** `{project.file_path or 'Unsaved session'}`",
            "",
            "## Tracks & Sound Design",
            *(track_lines or ["- *(No tracks yet)*"]),
            "",
            "## Creative & Mix Notes",
            (project.notes or extra_notes or "Captured from Aether DAW.").strip(),
            "",
            "```json",
            json.dumps(hub_payload, indent=2),
            "```",
        ]
    )

    tags = f"aether-daw,song-hub,{project.genre.lower().replace(' ', '-')}"
    return _run_parthenos(
        [
            "note",
            "add",
            "--title",
            f"Song Hub - {project.name}",
            "--type",
            "project",
            "--domain",
            "content",
            "--tags",
            tags,
            "--visibility",
            "public",
            "--folder",
            "knowledge/content/daw-songs",
            "--body",
            body,
            "--json",
        ]
    )


def log_song_session(
    summary: str,
    domain: str = "content",
    client: str = "aether-daw",
    end_session: bool = False,
) -> Dict[str, Any]:
    """Log an idempotent work receipt (and optional session-end) in Parthenos Brain."""
    valid_domain = domain if domain in ("content", "software-ai", "general") else "content"
    r1 = _run_parthenos(
        [
            "receipt",
            "--summary",
            summary,
            "--domain",
            valid_domain,
            "--client",
            client,
            "--json",
        ]
    )
    out: Dict[str, Any] = {"ok": bool(r1.get("ok")), "receipt": r1}
    if end_session:
        r2 = _run_parthenos(
            [
                "session-end",
                "--summary",
                summary,
                "--client",
                client,
            ]
        )
        out["session_end"] = r2
    return out
