from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Set

import uvicorn
from fastapi import FastAPI, File, Form, HTTPException, Query, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel

# Ensure `python/` directory is importable regardless of cwd
_PY_DIR = Path(__file__).resolve().parent
if str(_PY_DIR) not in sys.path:
    sys.path.insert(0, str(_PY_DIR))

from asset_generator import ensure_all_assets
from config import (
    DEFAULT_SF2_PATH,
    KITS_DIR,
    SOUNDFONTS_DIR,
    STATE_SERVER_HOST,
    STATE_SERVER_PORT,
    USER_SAMPLES_DIR,
    WORKSPACE_ROOT,
)
from dsp.daw_exporter import export_daw_package
from dsp.elevenlabs_client import (
    VOCALOID_PERSONAS,
    get_elevenlabs_status,
    list_elevenlabs_voices,
    set_elevenlabs_api_key,
    synthesize_elevenlabs_tts,
)
from dsp.mix_fixer import compute_and_apply_mix_fixes
from dsp.renderer import export_project_audio, render_project
from dsp.sf2_engine import SF2SoundFont
from dsp.voice_backends import list_voice_backends
from dsp.voice_changer_presets import VOICE_CHANGER_PRESETS
from presets import DRUM_KITS, SYNTH_PRESETS, VOCAL_CHAIN_PRESETS
from project_manager import ProjectManager
from sfx_library import ensure_sfx_dirs, list_sfx_library, save_sfx_bytes
from custom_assets import (
    import_drum_kit_files,
    import_drum_kit_from_dir,
    import_soundfont_bytes,
    import_soundfont_from_path,
    import_voicebank_from_path,
    import_voicebank_zip_bytes,
    list_custom_assets,
)
from vault_bridge import (
    connect_vault,
    get_vault_status,
    log_song_session,
    save_preset_or_recipe,
    save_song_project_hub,
    search_music_memory,
)

from contextlib import asynccontextmanager


@asynccontextmanager
async def _lifespan(_app: FastAPI):
    ensure_all_assets(force=False)
    yield


app = FastAPI(
    title="Aether DAW Live Sync & Audio Lab Server",
    version="1.0.0",
    lifespan=_lifespan,
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

pm = ProjectManager()
_ws_clients: Set[WebSocket] = set()
_sf2_catalog_cache: Dict[str, List[Dict[str, Any]]] = {}


async def broadcast_state(source: str = "ui", summary: str = "Project updated") -> None:
    payload = json.dumps(
        {
            "type": "state_sync",
            "source": source,
            "summary": summary,
            "can_undo": pm.can_undo(),
            "can_redo": pm.can_redo(),
            "project": pm.get_project_dict(),
        }
    )
    dead: List[WebSocket] = []
    for ws in list(_ws_clients):
        try:
            await ws.send_text(payload)
        except Exception:
            dead.append(ws)
    for ws in dead:
        _ws_clients.discard(ws)


@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket) -> None:
    await ws.accept()
    _ws_clients.add(ws)
    try:
        await ws.send_text(
            json.dumps(
                {
                    "type": "state_sync",
                    "source": "server",
                    "summary": "Connected to Aether Live Sync",
                    "can_undo": pm.can_undo(),
                    "can_redo": pm.can_redo(),
                    "project": pm.get_project_dict(),
                }
            )
        )
        while True:
            raw = await ws.receive_text()
            msg = json.loads(raw)
            if msg.get("type") == "ping":
                await ws.send_text(json.dumps({"type": "pong"}))
            elif msg.get("type") == "state_update" and "project" in msg:
                pm.replace_project_state(msg["project"], push_undo=bool(msg.get("push_undo", True)))
                await broadcast_state(
                    source=msg.get("source", "ui"),
                    summary=msg.get("summary", "Updated project"),
                )
    except WebSocketDisconnect:
        _ws_clients.discard(ws)
    except Exception:
        _ws_clients.discard(ws)


# --- Health & Asset Catalog ---

@app.get("/api/health")
def health() -> Dict[str, Any]:
    ds_meta: Dict[str, Any] = {}
    try:
        for b in list_voice_backends():
            if b.get("id") == "diffsinger_onnx":
                ds_meta = {
                    "available": b.get("available", False),
                    "active_provider": b.get("active_provider", "not_loaded"),
                    "cache_enabled": b.get("cache_enabled", True),
                    "cache_hits": b.get("cache_hits", 0),
                    "cache_misses": b.get("cache_misses", 0),
                }
                break
    except Exception:
        pass
    return {
        "status": "ok",
        "api_version": 3,
        "ws_clients": len(_ws_clients),
        "project_name": pm.project.name,
        "version": pm.project.version,
        "diffsinger": ds_meta,
    }


@app.get("/api/catalog")
def get_catalog() -> Dict[str, Any]:
    sf2_list = []
    for sf_path in sorted(SOUNDFONTS_DIR.glob("*.sf2")):
        key = str(sf_path.resolve())
        if key not in _sf2_catalog_cache:
            try:
                sf_obj = SF2SoundFont(sf_path)
                _sf2_catalog_cache[key] = sf_obj.list_presets()
            except Exception:
                _sf2_catalog_cache[key] = []
        rel = str(sf_path.relative_to(WORKSPACE_ROOT)).replace("\\", "/")
        sf2_list.append({"name": sf_path.name, "path": rel, "presets": _sf2_catalog_cache[key]})

    user_samples = [
        str(p.relative_to(WORKSPACE_ROOT)).replace("\\", "/")
        for p in sorted(USER_SAMPLES_DIR.rglob("*.wav"))
    ]
    user_kits = [
        d.name for d in sorted(USER_SAMPLES_DIR.iterdir()) if d.is_dir() and any(d.glob("*.wav"))
    ]

    ensure_sfx_dirs()
    return {
        "synth_presets": SYNTH_PRESETS,
        "drum_kits": DRUM_KITS,
        "user_kits": user_kits,
        "user_samples": user_samples,
        "soundfonts": sf2_list,
        "vocal_chain_presets": VOCAL_CHAIN_PRESETS,
        "voice_backends": list_voice_backends(),
        "voice_changer_presets": VOICE_CHANGER_PRESETS,
        "vocaloid_personas": VOCALOID_PERSONAS,
    }


@app.get("/api/audio-file")
def serve_audio_file(path: str = Query(...)) -> FileResponse:
    p = Path(path)
    if not p.is_absolute():
        p = WORKSPACE_ROOT / p
    resolved = p.resolve()
    if not resolved.exists() or not resolved.is_file():
        raise HTTPException(status_code=404, detail=f"Audio asset not found: {path}")
    # Ensure path stays inside workspace for security
    if WORKSPACE_ROOT.resolve() not in resolved.parents and resolved != WORKSPACE_ROOT.resolve():
        raise HTTPException(status_code=403, detail="Access outside workspace denied")
    media = (
        "audio/wav"
        if resolved.suffix.lower() == ".wav"
        else "audio/mpeg"
        if resolved.suffix.lower() == ".mp3"
        else "audio/flac"
        if resolved.suffix.lower() == ".flac"
        else "audio/ogg"
        if resolved.suffix.lower() == ".ogg"
        else "audio/mp4"
        if resolved.suffix.lower() == ".m4a"
        else "application/octet-stream"
    )
    return FileResponse(str(resolved), media_type=media)


# --- Project Lifecycle ---

@app.get("/api/project")
def get_project() -> Dict[str, Any]:
    return {
        "project": pm.get_project_dict(),
        "can_undo": pm.can_undo(),
        "can_redo": pm.can_redo(),
    }


@app.get("/api/projects")
def list_projects() -> Dict[str, Any]:
    return {"projects": pm.list_saved_projects()}


class NewProjectReq(BaseModel):
    name: str = "New Session"
    genre: str = "Synthpop"
    bpm: Optional[float] = None
    key: Optional[str] = None
    scale: Optional[str] = None
    with_starter_tracks: bool = True
    source: str = "ui"


@app.post("/api/project/new")
async def create_project(req: NewProjectReq) -> Dict[str, Any]:
    proj = pm.create_project(
        name=req.name,
        genre=req.genre,
        bpm=req.bpm,
        key=req.key,
        scale=req.scale,
        with_starter_tracks=req.with_starter_tracks,
    )
    await broadcast_state(req.source, f"Created {req.genre} project '{req.name}'")
    return {"project": proj.model_dump()}


class PathReq(BaseModel):
    path: Optional[str] = None
    source: str = "ui"


@app.post("/api/project/save")
async def save_project(req: PathReq) -> Dict[str, Any]:
    p = pm.save_project(req.path)
    await broadcast_state(req.source, f"Saved project to {p.name}")
    return {"file_path": str(p), "project": pm.get_project_dict()}


@app.post("/api/project/load")
async def load_project(req: PathReq) -> Dict[str, Any]:
    if not req.path:
        raise HTTPException(status_code=400, detail="path required")
    try:
        proj = pm.load_project(req.path)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    await broadcast_state(req.source, f"Loaded project '{proj.name}'")
    return {"project": proj.model_dump()}


class ReplaceStateReq(BaseModel):
    project: Dict[str, Any]
    push_undo: bool = True
    source: str = "ui"
    summary: str = "Updated project"


@app.post("/api/project/replace")
async def replace_project(req: ReplaceStateReq) -> Dict[str, Any]:
    proj = pm.replace_project_state(req.project, push_undo=req.push_undo)
    await broadcast_state(req.source, req.summary)
    return {"project": proj.model_dump()}


@app.post("/api/project/undo")
async def undo_project(source: str = "ui") -> Dict[str, Any]:
    ok, proj = pm.undo()
    if ok:
        await broadcast_state(source, "Undo")
    return {"ok": ok, "can_undo": pm.can_undo(), "can_redo": pm.can_redo(), "project": proj.model_dump()}


@app.post("/api/project/redo")
async def redo_project(source: str = "ui") -> Dict[str, Any]:
    ok, proj = pm.redo()
    if ok:
        await broadcast_state(source, "Redo")
    return {"ok": ok, "can_undo": pm.can_undo(), "can_redo": pm.can_redo(), "project": proj.model_dump()}


# --- Transport & Tracks ---

class DictUpdateReq(BaseModel):
    updates: Dict[str, Any]
    source: str = "ui"


@app.post("/api/transport")
async def set_transport(req: DictUpdateReq) -> Dict[str, Any]:
    proj = pm.set_transport(req.updates)
    await broadcast_state(req.source, "Updated transport settings")
    return {"transport": proj.transport.model_dump()}


class AddTrackReq(BaseModel):
    name: str
    track_type: str = "midi"
    bus: Optional[str] = None
    preset_name: Optional[str] = None
    drum_kit: Optional[str] = None
    sf2_program: int = 0
    color: Optional[str] = None
    source: str = "ui"


@app.post("/api/tracks")
async def add_track(req: AddTrackReq) -> Dict[str, Any]:
    trk = pm.add_track(
        name=req.name,
        track_type=req.track_type,
        bus=req.bus,
        preset_name=req.preset_name,
        drum_kit=req.drum_kit,
        sf2_program=req.sf2_program,
        color=req.color,
    )
    await broadcast_state(req.source, f"Added {req.track_type} track '{trk.name}'")
    return {"track": trk.model_dump()}


@app.delete("/api/tracks/{track_id}")
async def delete_track(track_id: str, source: str = "ui") -> Dict[str, Any]:
    try:
        removed_id = pm.delete_track(track_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    await broadcast_state(source, f"Deleted track {removed_id}")
    return {"deleted_track_id": removed_id}


@app.patch("/api/tracks/{track_id}")
async def update_mixer(track_id: str, req: DictUpdateReq) -> Dict[str, Any]:
    try:
        trk = pm.set_mixer_channel(track_id, req.updates)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    await broadcast_state(req.source, f"Updated mixer channel '{trk.name}'")
    return {"track": trk.model_dump()}


class InstrumentReq(BaseModel):
    engine: Optional[str] = None
    preset_name: Optional[str] = None
    drum_kit: Optional[str] = None
    sf2_path: Optional[str] = None
    sf2_bank: Optional[int] = None
    sf2_program: Optional[int] = None
    sample_path: Optional[str] = None
    sample_root_note: Optional[int] = None
    source: str = "ui"


@app.post("/api/tracks/{track_id}/instrument")
async def set_instrument(track_id: str, req: InstrumentReq) -> Dict[str, Any]:
    try:
        trk = pm.set_track_instrument(
            track_id,
            engine=req.engine,
            preset_name=req.preset_name,
            drum_kit=req.drum_kit,
            sf2_path=req.sf2_path,
            sf2_bank=req.sf2_bank,
            sf2_program=req.sf2_program,
            sample_path=req.sample_path,
            sample_root_note=req.sample_root_note,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    await broadcast_state(req.source, f"Changed instrument on '{trk.name}' to {trk.instrument.preset_name}")
    return {"track": trk.model_dump()}


@app.post("/api/tracks/{track_id}/synth")
async def set_synth(track_id: str, req: DictUpdateReq) -> Dict[str, Any]:
    try:
        trk = pm.set_synth_params(track_id, req.updates)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    await broadcast_state(req.source, f"Updated synth parameters on '{trk.name}'")
    return {"synth": trk.instrument.synth.model_dump()}


class FXReq(BaseModel):
    fx_type: str
    params: Optional[Dict[str, Any]] = None
    enabled: bool = True
    fx_id: Optional[str] = None
    remove: bool = False
    source: str = "ui"


@app.post("/api/tracks/{track_id}/fx")
async def set_fx(track_id: str, req: FXReq) -> Dict[str, Any]:
    try:
        fx = pm.add_or_update_fx(
            track_id, req.fx_type, req.params, req.enabled, req.fx_id, req.remove
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    await broadcast_state(req.source, f"Updated {req.fx_type} FX on {track_id}")
    return {"fx": [m.model_dump() for m in fx]}


class AutomationReq(BaseModel):
    target: str
    points: List[Dict[str, float]]
    enabled: bool = True
    source: str = "ui"


@app.post("/api/tracks/{track_id}/automation")
async def set_automation(track_id: str, req: AutomationReq) -> Dict[str, Any]:
    try:
        trk = pm.set_automation_curve(track_id, req.target, req.points, req.enabled)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    await broadcast_state(req.source, f"Updated {req.target} automation on '{trk.name}'")
    return {"automation": [a.model_dump() for a in trk.automation]}


# --- MIDI & Step Sequencer ---

class WriteMidiReq(BaseModel):
    notes: List[Dict[str, Any]]
    clip_id: Optional[str] = None
    clip_start_beat: float = 0.0
    replace: bool = False
    source: str = "ui"


@app.post("/api/tracks/{track_id}/midi/write")
async def write_midi(track_id: str, req: WriteMidiReq) -> Dict[str, Any]:
    try:
        clip = pm.write_midi_notes(
            track_id, req.notes, req.clip_id, req.clip_start_beat, req.replace
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    await broadcast_state(req.source, f"Wrote {len(req.notes)} MIDI notes")
    return {"clip": clip.model_dump()}


class EditMidiReq(BaseModel):
    clip_id: Optional[str] = None
    updates: List[Dict[str, Any]] = []
    delete_ids: List[str] = []
    source: str = "ui"


@app.post("/api/tracks/{track_id}/midi/edit")
async def edit_midi(track_id: str, req: EditMidiReq) -> Dict[str, Any]:
    try:
        clip = pm.edit_midi_notes(track_id, req.clip_id, req.updates, req.delete_ids)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    await broadcast_state(req.source, "Edited MIDI notes")
    return {"clip": clip.model_dump()}


class ClearMidiReq(BaseModel):
    start_beat: float = 0.0
    end_beat: Optional[float] = None
    source: str = "ui"


@app.post("/api/tracks/{track_id}/midi/clear")
async def clear_midi(track_id: str, req: ClearMidiReq) -> Dict[str, Any]:
    try:
        trk = pm.clear_midi_region(track_id, req.start_beat, req.end_beat)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    await broadcast_state(req.source, f"Cleared MIDI region on '{trk.name}'")
    return {"track": trk.model_dump()}


class ChordReq(BaseModel):
    progression: Optional[List[str]] = None
    genre: Optional[str] = None
    octave: int = 4
    bars_per_chord: float = 1.0
    voicing: str = "block"
    velocity: int = 92
    start_beat: float = 0.0
    replace: bool = True
    source: str = "ui"


@app.post("/api/tracks/{track_id}/midi/chords")
async def gen_chords(track_id: str, req: ChordReq) -> Dict[str, Any]:
    try:
        clip = pm.generate_chord_progression(
            track_id,
            req.progression,
            req.genre,
            req.octave,
            req.bars_per_chord,
            req.voicing,
            req.velocity,
            req.start_beat,
            req.replace,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    await broadcast_state(req.source, f"Generated {req.voicing} chord progression")
    return {"clip": clip.model_dump()}


class HumanizeReq(BaseModel):
    clip_id: Optional[str] = None
    timing_jitter_beats: float = 0.03
    velocity_jitter: int = 10
    source: str = "ui"


@app.post("/api/tracks/{track_id}/midi/humanize")
async def humanize(track_id: str, req: HumanizeReq) -> Dict[str, Any]:
    try:
        trk = pm.humanize_midi(
            track_id, req.clip_id, req.timing_jitter_beats, req.velocity_jitter
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    await broadcast_state(req.source, f"Humanized MIDI on '{trk.name}'")
    return {"track": trk.model_dump()}


class StepPatternReq(BaseModel):
    length: Optional[int] = None
    swing: Optional[float] = None
    lanes: Optional[Dict[str, Any]] = None
    source: str = "ui"


@app.post("/api/tracks/{track_id}/step-pattern")
async def set_steps(track_id: str, req: StepPatternReq) -> Dict[str, Any]:
    try:
        trk = pm.set_step_pattern(track_id, req.length, req.swing, req.lanes)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    await broadcast_state(req.source, f"Updated step pattern on '{trk.name}'")
    return {"step_sequencer": trk.step_sequencer.model_dump() if trk.step_sequencer else None}


# --- Vocals, Audio Upload/Import, Auto-Tune, Voice Changer, Vocaloid ---

@app.post("/api/tracks/{track_id}/audio/upload")
async def upload_audio_clip(
    track_id: str,
    file: UploadFile = File(...),
    start_beat: float = Form(0.0),
    clip_name: str = Form("Vocal Take"),
    source: str = Form("ui"),
) -> Dict[str, Any]:
    pdir = pm.project_dir()
    tmp_dir = pdir / "audio"
    tmp_dir.mkdir(parents=True, exist_ok=True)
    suffix = Path(file.filename or "take.wav").suffix or ".wav"
    tmp_path = tmp_dir / f"upload_{id(file)}{suffix}"
    tmp_path.write_bytes(await file.read())
    try:
        clip = pm.import_audio_clip(track_id, str(tmp_path), start_beat=start_beat, clip_name=clip_name)
    finally:
        tmp_path.unlink(missing_ok=True)
    await broadcast_state(source, f"Recorded/imported audio clip '{clip.name}'")
    return {"clip": clip.model_dump()}


class ImportAudioReq(BaseModel):
    source_path: str
    start_beat: float = 0.0
    clip_name: Optional[str] = None
    source: str = "ui"


@app.post("/api/tracks/{track_id}/audio/import")
async def import_audio(track_id: str, req: ImportAudioReq) -> Dict[str, Any]:
    try:
        clip = pm.import_audio_clip(track_id, req.source_path, req.start_beat, req.clip_name)
    except (KeyError, FileNotFoundError) as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    await broadcast_state(req.source, f"Imported audio '{clip.name}'")
    return {"clip": clip.model_dump()}


class VocalProcessReq(BaseModel):
    clip_id: Optional[str] = None
    autotune: Optional[Dict[str, Any]] = None
    voice_changer: Optional[Dict[str, Any]] = None
    vocal_chain: Optional[Dict[str, Any]] = None
    apply_to_all: bool = False
    source: str = "ui"


@app.post("/api/tracks/{track_id}/vocal/process")
async def process_vocal(track_id: str, req: VocalProcessReq) -> Dict[str, Any]:
    try:
        clip = pm.reprocess_vocal_clip(
            track_id,
            clip_id=req.clip_id,
            autotune_updates=req.autotune,
            voice_changer_updates=req.voice_changer,
            vocal_chain_updates=req.vocal_chain,
            apply_to_all=req.apply_to_all,
        )
    except (KeyError, FileNotFoundError) as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    label = "all audio clips" if req.apply_to_all else f"'{clip.name}'"
    await broadcast_state(req.source, f"Processed voice/FX on {label}")
    return {"clip": clip.model_dump()}


@app.post("/api/tracks/{track_id}/clips/{clip_id}/bounce")
async def bounce_midi_clip(track_id: str, clip_id: str, source: str = "ui") -> Dict[str, Any]:
    try:
        new_trk, new_clip = pm.bounce_midi_clip_to_audio(track_id, clip_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    await broadcast_state(source, f"Bounced '{new_clip.name}' to editable waveform")
    return {"track": new_trk.model_dump(), "clip": new_clip.model_dump()}


# --- Sound Effects (SFX) Library ---

@app.get("/api/sfx/list")
def api_list_sfx() -> Dict[str, Any]:
    return list_sfx_library()


@app.post("/api/sfx/upload")
async def api_upload_sfx(
    file: UploadFile = File(...),
    category: str = Form("Custom"),
) -> Dict[str, Any]:
    content = await file.read()
    item = save_sfx_bytes(file.filename or "sfx.wav", content, category=category)
    return {"item": item, "library": list_sfx_library()}


class AddSfxTimelineReq(BaseModel):
    sfx_path: str
    track_id: Optional[str] = None
    start_beat: float = 0.0
    clip_name: Optional[str] = None
    source: str = "ui"


@app.post("/api/sfx/add-to-timeline")
async def api_add_sfx_to_timeline(req: AddSfxTimelineReq) -> Dict[str, Any]:
    tid = req.track_id
    if not tid:
        sfx_trk = next((t for t in pm.project.tracks if t.type == "audio" and "sfx" in t.name.lower()), None)
        if sfx_trk is None:
            sfx_trk = pm.add_track(name="SFX", track_type="audio", bus="instruments", color="#f59e0b")
        tid = sfx_trk.id
    try:
        clip = pm.import_audio_clip(tid, req.sfx_path, start_beat=req.start_beat, clip_name=req.clip_name)
    except (KeyError, FileNotFoundError) as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    await broadcast_state(req.source, f"Added SFX '{clip.name}' to timeline")
    return {"track_id": tid, "clip": clip.model_dump()}


# --- ElevenLabs BYOK API Integration ---

@app.get("/api/integrations/elevenlabs/status")
def api_elevenlabs_status() -> Dict[str, Any]:
    return get_elevenlabs_status()


class ElevenLabsConfigReq(BaseModel):
    api_key: Optional[str] = None
    test_connection: bool = False


@app.post("/api/integrations/elevenlabs/config")
def api_elevenlabs_config(req: ElevenLabsConfigReq) -> Dict[str, Any]:
    status = set_elevenlabs_api_key(req.api_key)
    voices: List[Dict[str, Any]] = []
    if req.test_connection and status["configured"]:
        try:
            voices = list_elevenlabs_voices()
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))
    return {**status, "voices": voices}


@app.get("/api/integrations/elevenlabs/voices")
def api_elevenlabs_voices() -> Dict[str, Any]:
    try:
        return {"voices": list_elevenlabs_voices()}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"ElevenLabs request failed: {exc}")


class ElevenLabsTTSReq(BaseModel):
    text: str
    voice_id: str
    track_id: Optional[str] = None
    start_beat: float = 0.0
    model_id: str = "eleven_v3"
    stability: float = 0.5
    similarity_boost: float = 0.75
    style: float = 0.15
    speed: float = 1.0
    clip_name: Optional[str] = None
    source: str = "ui"


@app.post("/api/integrations/elevenlabs/tts")
async def api_elevenlabs_tts(req: ElevenLabsTTSReq) -> Dict[str, Any]:
    tid = req.track_id
    if not tid:
        vox = next((t for t in pm.project.tracks if t.type == "audio"), None)
        if vox is None:
            vox = pm.add_track(name="AI Vocals", track_type="audio", bus="vocals", color="#ec4899")
        tid = vox.id
    pdir = pm.project_dir()
    tmp_wav = pdir / "audio" / f"eleven_{abs(hash(req.text)) % 1000000}.wav"
    try:
        synthesize_elevenlabs_tts(
            text=req.text,
            voice_id=req.voice_id,
            dest_wav=tmp_wav,
            model_id=req.model_id,
            stability=req.stability,
            similarity_boost=req.similarity_boost,
            style=req.style,
            speed=req.speed,
        )
        clip = pm.import_audio_clip(
            tid,
            str(tmp_wav),
            start_beat=req.start_beat,
            clip_name=req.clip_name or f"TTS: {req.text.strip()[:26]}",
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc))
    finally:
        tmp_wav.unlink(missing_ok=True)
    await broadcast_state(req.source, f"Generated ElevenLabs TTS '{clip.name}'")
    return {"track_id": tid, "clip": clip.model_dump()}


class VocaloidReq(BaseModel):
    lyrics: str
    notes: List[Dict[str, Any]]
    backend: str = "diffsinger_onnx"
    language: str = "auto"
    start_beat: float = 0.0
    vibrato_rate_hz: float = 5.4
    vibrato_depth_cents: float = 20.0
    breathiness: float = 0.14
    formant_shift_st: float = 0.0
    brightness: float = 0.68
    clip_name: Optional[str] = None
    source: str = "ui"


@app.post("/api/tracks/{track_id}/vocaloid")
async def generate_vocaloid(track_id: str, req: VocaloidReq) -> Dict[str, Any]:
    try:
        clip = pm.create_vocaloid_line(
            track_id=track_id,
            lyrics=req.lyrics,
            notes=req.notes,
            backend=req.backend,
            start_beat=req.start_beat,
            vibrato_rate_hz=req.vibrato_rate_hz,
            vibrato_depth_cents=req.vibrato_depth_cents,
            breathiness=req.breathiness,
            formant_shift_st=req.formant_shift_st,
            brightness=req.brightness,
            clip_name=req.clip_name,
            language=req.language,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    await broadcast_state(req.source, f"Generated Vocaloid line '{clip.name}'")
    return {"clip": clip.model_dump()}


class VocaloidBatchItemReq(BaseModel):
    track_id: str
    lyrics: str
    notes: List[Dict[str, Any]]
    backend: str = "diffsinger_onnx"
    language: str = "auto"
    start_beat: float = 0.0
    vibrato_rate_hz: float = 5.4
    vibrato_depth_cents: float = 20.0
    breathiness: float = 0.14
    formant_shift_st: float = 0.0
    brightness: float = 0.68
    clip_name: Optional[str] = None
    replace_clip_name: bool = False


class VocaloidBatchReq(BaseModel):
    items: List[VocaloidBatchItemReq]
    clear_tracks: bool = False
    render_preview: bool = False
    preview_start_beat: float = 0.0
    preview_end_beat: Optional[float] = None
    target_lufs: Optional[float] = None
    source: str = "mcp"


@app.post("/api/vocaloid/batch")
async def generate_vocaloid_batch(req: VocaloidBatchReq) -> Dict[str, Any]:
    try:
        batch_res = pm.create_vocaloid_batch(
            items=[it.model_dump() for it in req.items],
            clear_tracks=req.clear_tracks,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))

    await broadcast_state(req.source, f"Batch-generated {batch_res['count']} Vocaloid clip(s)")

    if req.render_preview:
        import soundfile as sf

        out_dir = pm.project_dir() / "exports"
        out_dir.mkdir(parents=True, exist_ok=True)
        res = render_project(
            pm.project,
            start_beat=req.preview_start_beat,
            end_beat=req.preview_end_beat,
            target_lufs=req.target_lufs,
        )
        preview_path = out_dir / "preview_mix.wav"
        sf.write(str(preview_path), res["master"], res["sample_rate"], subtype="PCM_24")
        batch_res["preview_path"] = str(preview_path)
        batch_res["analysis"] = res["analysis"]

    return batch_res


class OpenFolderReq(BaseModel):
    path: Optional[str] = None


@app.post("/api/project/open-exports")
def open_exports_folder(req: OpenFolderReq) -> Dict[str, Any]:
    import os
    import platform
    import subprocess

    exports_dir = pm.project_dir() / "exports"
    exports_dir.mkdir(parents=True, exist_ok=True)
    target = Path(req.path) if req.path else exports_dir
    if not target.exists():
        target = exports_dir
    try:
        if platform.system() == "Windows":
            if target.is_file():
                subprocess.Popen(["explorer", "/select,", str(target.resolve())])
            else:
                os.startfile(str(target.resolve()))
        elif platform.system() == "Darwin":
            subprocess.Popen(["open", "-R", str(target.resolve())] if target.is_file() else ["open", str(target.resolve())])
        else:
            subprocess.Popen(["xdg-open", str((target.parent if target.is_file() else target).resolve())])
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Could not open folder: {exc}")
    return {"opened": str(target.resolve())}


# --- Render, Mix Analyzer & Export ---

class RenderPreviewReq(BaseModel):
    start_beat: float = 0.0
    end_beat: Optional[float] = None
    target_lufs: Optional[float] = None


@app.post("/api/render/preview")
def render_preview(req: RenderPreviewReq) -> Dict[str, Any]:
    out_dir = pm.project_dir() / "exports"
    out_dir.mkdir(parents=True, exist_ok=True)
    res = render_project(
        pm.project,
        start_beat=req.start_beat,
        end_beat=req.end_beat,
        target_lufs=req.target_lufs,
    )
    import soundfile as sf

    preview_path = out_dir / "preview_mix.wav"
    sf.write(str(preview_path), res["master"], res["sample_rate"], subtype="PCM_24")
    return {
        "preview_path": str(preview_path),
        "analysis": res["analysis"],
    }


class ExportReq(BaseModel):
    format: str = "wav"
    target_lufs: Optional[float] = -14.0
    export_stems: str = "none"  # none | tracks | buses | both
    output_dir: Optional[str] = None
    start_beat: float = 0.0
    end_beat: Optional[float] = None
    export_name: Optional[str] = None


@app.post("/api/export")
def export_song(req: ExportReq) -> Dict[str, Any]:
    out_dir = Path(req.output_dir) if req.output_dir else (pm.project_dir() / "exports")
    return export_project_audio(
        pm.project,
        output_dir=out_dir,
        fmt=req.format,
        target_lufs=req.target_lufs,
        export_stems=req.export_stems,
        start_beat=req.start_beat,
        end_beat=req.end_beat,
        export_name=req.export_name,
    )


class DawExportReq(BaseModel):
    format: str = "all"  # dawproject | mid | virgodaw | all
    include_stems: bool = True
    output_dir: Optional[str] = None
    export_name: Optional[str] = None


@app.post("/api/export/daw")
def export_daw_project_endpoint(req: DawExportReq) -> Dict[str, Any]:
    out_dir = Path(req.output_dir) if req.output_dir else (pm.project_dir() / "exports")
    return export_daw_package(
        pm.project,
        output_dir=out_dir,
        fmt=req.format,
        include_stems=req.include_stems,
        export_name=req.export_name,
    )


class AutoFixReq(BaseModel):
    source: str = "ui"
    start_beat: float = 0.0
    end_beat: Optional[float] = None


@app.post("/api/mix/auto-fix")
async def auto_fix_mix_endpoint(req: AutoFixReq) -> Dict[str, Any]:
    """
    Analyze the active mix, apply Mix Doctor surgical fixes atomically as ONE undo step
    (so Ctrl+Z reverts every fix at once), broadcast live to the UI, and return Before/After metrics.
    """
    before_res = render_project(pm.project, start_beat=req.start_beat, end_beat=req.end_beat)
    before_analysis = before_res["analysis"]
    fixed_proj, applied_fixes = compute_and_apply_mix_fixes(pm.project, before_analysis)

    if not applied_fixes:
        return {
            "applied_fixes": [],
            "before_analysis": before_analysis,
            "after_analysis": before_analysis,
            "project": pm.get_project_dict(),
            "can_undo": pm.can_undo(),
            "can_redo": pm.can_redo(),
        }

    # Commit atomically with push_undo=True so one Ctrl+Z brings the original mix right back!
    committed = pm.replace_project_state(fixed_proj.model_dump(), push_undo=True)
    after_res = render_project(committed, start_beat=req.start_beat, end_beat=req.end_beat)
    after_analysis = after_res["analysis"]
    await broadcast_state(req.source, f"Mix Doctor applied {len(applied_fixes)} fix(es) — press Ctrl+Z to revert")

    return {
        "applied_fixes": applied_fixes,
        "before_analysis": before_analysis,
        "after_analysis": after_analysis,
        "project": committed.model_dump(),
        "can_undo": pm.can_undo(),
        "can_redo": pm.can_redo(),
    }


# --- Custom User Assets (SoundFonts, Drum Kits, Vocaloid/DiffSinger Voicebanks) ---

@app.get("/api/assets/custom")
def api_list_custom_assets() -> Dict[str, Any]:
    return list_custom_assets()


class ImportPathReq(BaseModel):
    source_path: str
    name: Optional[str] = None


class ImportDrumKitPathReq(BaseModel):
    kit_name: str
    source_dir: str


@app.post("/api/assets/import-soundfont")
async def api_import_soundfont(file: UploadFile = File(...)) -> Dict[str, Any]:
    raw = await file.read()
    res = import_soundfont_bytes(file.filename or "custom.sf2", raw)
    if not res.get("ok"):
        raise HTTPException(status_code=400, detail=res.get("error", "Import failed"))
    return res


@app.post("/api/assets/import-soundfont-path")
def api_import_soundfont_path(req: ImportPathReq) -> Dict[str, Any]:
    res = import_soundfont_from_path(req.source_path)
    if not res.get("ok"):
        raise HTTPException(status_code=400, detail=res.get("error", "Import failed"))
    return res


@app.post("/api/assets/import-drum-kit")
async def api_import_drum_kit(
    kit_name: str = Form("Custom Kit"),
    files: List[UploadFile] = File(...),
) -> Dict[str, Any]:
    blobs = [(f.filename or "hit.wav", await f.read()) for f in files]
    res = import_drum_kit_files(kit_name, blobs)
    if not res.get("ok"):
        raise HTTPException(status_code=400, detail=res.get("error", "Import failed"))
    return res


@app.post("/api/assets/import-drum-kit-path")
def api_import_drum_kit_path(req: ImportDrumKitPathReq) -> Dict[str, Any]:
    res = import_drum_kit_from_dir(req.kit_name, req.source_dir)
    if not res.get("ok"):
        raise HTTPException(status_code=400, detail=res.get("error", "Import failed"))
    return res


@app.post("/api/assets/import-voicebank")
async def api_import_voicebank(
    file: UploadFile = File(...),
    name: Optional[str] = Form(None),
) -> Dict[str, Any]:
    raw = await file.read()
    res = import_voicebank_zip_bytes(file.filename or "voicebank.zip", raw, name=name)
    if not res.get("ok"):
        raise HTTPException(status_code=400, detail=res.get("error", "Import failed"))
    return res


@app.post("/api/assets/import-voicebank-path")
def api_import_voicebank_path(req: ImportPathReq) -> Dict[str, Any]:
    res = import_voicebank_from_path(req.source_path, name=req.name)
    if not res.get("ok"):
        raise HTTPException(status_code=400, detail=res.get("error", "Import failed"))
    return res


# --- Markdown Vault Bridge ---

@app.get("/api/vault/status")
def vault_status() -> Dict[str, Any]:
    return get_vault_status()


class VaultConnectReq(BaseModel):
    vault_path: Optional[str] = None


@app.post("/api/vault/connect")
def vault_connect(req: VaultConnectReq) -> Dict[str, Any]:
    return connect_vault(req.vault_path)


@app.get("/api/vault/search")
def vault_search(q: str = "virgo-studio", limit: int = 8) -> Dict[str, Any]:
    return search_music_memory(q, limit)


class VaultSaveReq(BaseModel):
    title: str
    recipe_type: str = "synth_patch"
    genre: str = "Synthpop"
    payload: Dict[str, Any] = {}
    notes: str = ""
    save_song_hub: bool = False


@app.post("/api/vault/save-recipe")
def vault_save(req: VaultSaveReq) -> Dict[str, Any]:
    if req.save_song_hub:
        return save_song_project_hub(pm.project, extra_notes=req.notes)
    return save_preset_or_recipe(
        title=req.title,
        recipe_type=req.recipe_type,
        genre=req.genre,
        payload=req.payload,
        notes=req.notes,
    )


class VaultLogReq(BaseModel):
    summary: str
    domain: str = "music"
    client: str = "virgo-studio"
    end_session: bool = False


@app.post("/api/vault/log-session")
def vault_log(req: VaultLogReq) -> Dict[str, Any]:
    return log_song_session(req.summary, req.domain, req.client, req.end_session)


def main() -> None:
    uvicorn.run(app, host=STATE_SERVER_HOST, port=STATE_SERVER_PORT, log_level="info")


if __name__ == "__main__":
    main()
