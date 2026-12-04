from __future__ import annotations

import datetime
import json
import re
from pathlib import Path
from typing import Any, Dict, List, Optional

from config import get_vault_dir, save_vault_dir
from models import ProjectState


def _utc_now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _slugify(name: str) -> str:
    slug = re.sub(r"[^a-zA-Z0-9]+", "-", (name or "note").strip().lower()).strip("-")
    return slug[:64] or "note"


def _extract_json_recipe(text: str) -> Optional[Dict[str, Any]]:
    m = re.search(r"```json\s*(\{.*?\})\s*```", text, flags=re.DOTALL)
    if not m:
        return None
    try:
        obj = json.loads(m.group(1))
        return obj if isinstance(obj, dict) else None
    except json.JSONDecodeError:
        return None


def _parse_frontmatter(text: str) -> Dict[str, Any]:
    fm_match = re.match(r"^---\s*\n(.*?)\n---", text, flags=re.DOTALL)
    if not fm_match:
        return {}
    fm = fm_match.group(1)
    meta: Dict[str, Any] = {}
    for line in fm.splitlines():
        if ":" in line and not line.startswith(" ") and not line.startswith("-"):
            k, v = line.split(":", 1)
            meta[k.strip().lower()] = v.strip().strip('"').strip("'")
    if re.search(r"^\s*visibility\s*:\s*private\b", fm, flags=re.IGNORECASE | re.MULTILINE):
        meta["visibility"] = "private"
    return meta


def _read_non_private_note(path: Path) -> Optional[tuple[Dict[str, Any], str]]:
    """Safely read a Markdown vault note ONLY after confirming it is NOT visibility: private."""
    if not path.exists() or not path.is_file():
        return None
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except Exception:
        return None
    meta = _parse_frontmatter(text)
    if str(meta.get("visibility", "public")).lower() == "private":
        return None
    return meta, text


def get_vault_status() -> Dict[str, Any]:
    vault = get_vault_dir()
    if vault is None:
        return {
            "connected": False,
            "vault_path": "",
            "message": "No Vault connected. Connect any local Markdown or Obsidian folder in the Vault panel or set VIRGO_VAULT.",
        }
    return {
        "connected": vault.exists(),
        "vault_path": str(vault),
        "message": f"Connected to Vault at {vault}" if vault.exists() else f"Vault folder not found: {vault}",
    }


def connect_vault(vault_path: Optional[str]) -> Dict[str, Any]:
    try:
        saved = save_vault_dir(vault_path)
        if saved is None:
            return {"ok": True, "connected": False, "vault_path": "", "message": "Vault disconnected."}
        (saved / "virgo-studio" / "recipes").mkdir(parents=True, exist_ok=True)
        (saved / "virgo-studio" / "songs").mkdir(parents=True, exist_ok=True)
        return {"ok": True, "connected": True, "vault_path": str(saved), "message": f"Connected Vault: {saved}"}
    except Exception as exc:
        return {"ok": False, "connected": False, "error": str(exc)}


def search_music_memory(query: str = "virgo-studio", limit: int = 8) -> Dict[str, Any]:
    """Search non-private musical presets, recipes, and song hubs in the connected Markdown Vault."""
    vault = get_vault_dir()
    if vault is None or not vault.exists():
        return {
            "ok": False,
            "error": "Vault not connected. Set VIRGO_VAULT or connect a folder in the Vault drawer.",
            "results": [],
        }

    q = (query or "").strip().lower()
    terms = [t for t in re.split(r"\s+", q) if t]
    scored: List[tuple[int, Dict[str, Any]]] = []

    for md_path in vault.rglob("*.md"):
        # Skip hidden folders (.git, .obsidian, .trash, etc.)
        if any(part.startswith(".") for part in md_path.relative_to(vault).parts):
            continue
        parsed = _read_non_private_note(md_path)
        if parsed is None:
            continue
        meta, full_text = parsed
        rel = str(md_path.relative_to(vault)).replace("\\", "/")
        title = meta.get("title") or md_path.stem.replace("-", " ").title()
        haystack = f"{title}\n{rel}\n{full_text}".lower()

        score = 0
        if not terms or q in ("virgo-studio", "virgo", "music-recipe"):
            if "virgo-studio" in rel.lower() or "virgo-studio" in haystack or "daw-recipes" in rel.lower():
                score += 5
        for term in terms:
            if term in title.lower():
                score += 6
            elif term in rel.lower():
                score += 4
            elif term in haystack:
                score += 2
        if terms and score == 0:
            continue

        recipe = _extract_json_recipe(full_text)
        body_no_fm = re.sub(r"^---\s*\n.*?\n---\s*\n?", "", full_text, flags=re.DOTALL).strip()
        snippet = re.sub(r"\s+", " ", body_no_fm)[:280]
        raw_tags = meta.get("tags", "")
        tags = [t.strip() for t in re.split(r"[,\s]+", raw_tags) if t.strip()] if raw_tags else []
        scored.append(
            (
                score,
                {
                    "title": title,
                    "rel_path": rel,
                    "domain": meta.get("domain", "music"),
                    "note_type": meta.get("type", "note"),
                    "tags": tags,
                    "snippet": snippet,
                    "recipe": recipe,
                },
            )
        )

    scored.sort(key=lambda pair: (-pair[0], pair[1]["title"].lower()))
    results = [item for _, item in scored[: max(1, min(25, limit))]]
    return {"ok": True, "query": query, "count": len(results), "results": results, "vault_path": str(vault)}


def save_preset_or_recipe(
    title: str,
    recipe_type: str,
    genre: str,
    payload: Dict[str, Any],
    notes: str = "",
    domain: str = "music",
    tags: Optional[List[str]] = None,
) -> Dict[str, Any]:
    """Save a reusable synth patch, drum kit, vocal/Auto-Tune chain, or song recipe into the connected Vault."""
    vault = get_vault_dir()
    if vault is None:
        return {
            "ok": False,
            "error": "Vault not connected. Connect any local Markdown/Obsidian folder in the Vault panel or set VIRGO_VAULT.",
        }

    tag_list = ["virgo-studio", "music-recipe", recipe_type.lower().replace(" ", "-")]
    if genre:
        tag_list.append(genre.lower().replace(" ", "-"))
    if tags:
        tag_list.extend(t.strip() for t in tags if t.strip())
    dedup_tags = list(dict.fromkeys(tag_list))

    recipe_envelope = {
        "schema": "virgo-studio-recipe-v1",
        "recipe_type": recipe_type,
        "genre": genre,
        "title": title,
        "payload": payload,
    }

    now = _utc_now()
    recipes_dir = vault / "virgo-studio" / "recipes"
    recipes_dir.mkdir(parents=True, exist_ok=True)
    note_path = recipes_dir / f"{_slugify(title)}.md"

    lines = [
        "---",
        f"title: \"{title.replace('\"', '')}\"",
        "type: recipe",
        f"domain: {domain}",
        "visibility: public",
        f"tags: [{', '.join(dedup_tags)}]",
        f"updated_at: {now}",
        "---",
        "",
        f"# {title}",
        "",
        f"- **Recipe Type:** `{recipe_type}`",
        f"- **Genre:** `{genre}`",
        "- **Source:** Virgo Studio",
        "",
    ]
    if notes:
        lines.extend(["## Producer Notes", "", notes.strip(), ""])
    lines.extend(
        [
            "## Machine-Readable Recipe",
            "",
            "```json",
            json.dumps(recipe_envelope, indent=2),
            "```",
            "",
        ]
    )
    note_path.write_text("\n".join(lines), encoding="utf-8")
    return {"ok": True, "path": str(note_path), "rel_path": str(note_path.relative_to(vault)).replace("\\", "/")}


def save_song_project_hub(project: ProjectState, extra_notes: str = "") -> Dict[str, Any]:
    """Record a Song Hub Markdown note in the connected Vault with arrangement, key, BPM, and mix summary."""
    vault = get_vault_dir()
    if vault is None:
        return {
            "ok": False,
            "error": "Vault not connected. Connect any local Markdown/Obsidian folder in the Vault panel or set VIRGO_VAULT.",
        }

    track_lines = []
    for t in project.tracks:
        fx_names = ", ".join(m.type for m in t.fx if m.enabled) or "None"
        track_lines.append(
            f"- **{t.name}** (`{t.type}` / `{t.instrument.engine}` - preset: `{t.instrument.preset_name}`, bus: `{t.bus}`, FX: {fx_names})"
        )

    hub_payload = {
        "schema": "virgo-studio-song-hub-v1",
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

    now = _utc_now()
    songs_dir = vault / "virgo-studio" / "songs"
    songs_dir.mkdir(parents=True, exist_ok=True)
    note_path = songs_dir / f"{_slugify(project.name)}.md"
    tags = ["virgo-studio", "song-hub", _slugify(project.genre or "music")]

    body = "\n".join(
        [
            "---",
            f"title: \"Song Hub - {project.name.replace('\"', '')}\"",
            "type: project",
            "domain: music",
            "visibility: public",
            f"tags: [{', '.join(tags)}]",
            f"updated_at: {now}",
            "---",
            "",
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
            (project.notes or extra_notes or "Captured from Virgo Studio.").strip(),
            "",
            "```json",
            json.dumps(hub_payload, indent=2),
            "```",
            "",
        ]
    )
    note_path.write_text(body, encoding="utf-8")
    return {"ok": True, "path": str(note_path), "rel_path": str(note_path.relative_to(vault)).replace("\\", "/")}


def log_song_session(
    summary: str,
    domain: str = "music",
    client: str = "virgo-studio",
    end_session: bool = False,
) -> Dict[str, Any]:
    """Append a timestamped session log entry into <VAULT>/virgo-studio/session-log.md."""
    vault = get_vault_dir()
    if vault is None:
        return {
            "ok": False,
            "error": "Vault not connected. Connect any local Markdown/Obsidian folder in the Vault panel or set VIRGO_VAULT.",
        }

    log_dir = vault / "virgo-studio"
    log_dir.mkdir(parents=True, exist_ok=True)
    log_path = log_dir / "session-log.md"
    now = _utc_now()
    header = "# Virgo Studio — Session Log\n\n"
    existing = log_path.read_text(encoding="utf-8") if log_path.exists() else header
    tag = "session-end" if end_session else "log"
    entry = f"- **[{now}]** (`{tag}`, `{domain}`, `{client}`) {summary.strip()}\n"
    log_path.write_text(existing + entry, encoding="utf-8")
    return {"ok": True, "path": str(log_path), "entry": entry.strip()}
