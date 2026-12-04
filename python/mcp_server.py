from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional

import httpx

_PY_DIR = Path(__file__).resolve().parent
if str(_PY_DIR) not in sys.path:
    sys.path.insert(0, str(_PY_DIR))

from mcp.server import MCPServer

from asset_generator import ensure_all_assets
from config import SOUNDFONTS_DIR, STATE_SERVER_URL, USER_SAMPLES_DIR, WORKSPACE_ROOT
from dsp.daw_exporter import export_daw_package
from dsp.mix_fixer import compute_and_apply_mix_fixes
from dsp.renderer import export_project_audio, render_project
from dsp.sf2_engine import SF2SoundFont
from dsp.voice_backends import list_voice_backends
from presets import DRUM_KITS, SYNTH_PRESETS, VOCAL_CHAIN_PRESETS
from project_manager import ProjectManager
from vault_bridge import (
    log_song_session,
    save_preset_or_recipe,
    save_song_project_hub,
    search_music_memory,
)

mcp = MCPServer(
    name="virgo-daw",
    instructions=(
        "Virgo DAW — Agent-Native Desktop DAW control server (Parthenos Studio). Compose multi-track "
        "songs across Folk, Chill, Cinematic, Synthpop, and Rock; tweak synthesizers, drum patterns, "
        "SoundFonts, FX racks, automation curves, post-record Auto-Tune, Vocaloid singing, mix analysis, "
        "exports, and Parthenos Brain musical memory. Live-syncs over WebSocket whenever Virgo DAW UI is open."
    ),
)

_local_pm = ProjectManager()


def _call_live_or_local(
    method: str,
    endpoint: str,
    payload: Optional[Dict[str, Any]] = None,
    params: Optional[Dict[str, Any]] = None,
    local_fn=None,
    timeout: float = 60.0,
) -> Dict[str, Any]:
    """
    Prefer the live Desktop DAW State Server (so UI updates in real time via WebSocket).
    If the Desktop DAW isn't running, seamlessly fall back to local ProjectManager so MCP
    still works cleanly headlessly!
    """
    try:
        with httpx.Client(base_url=STATE_SERVER_URL, timeout=timeout) as client:
            if method == "GET":
                r = client.get(endpoint, params=params)
            elif method == "POST":
                body = dict(payload or {})
                body.setdefault("source", "mcp")
                r = client.post(endpoint, json=body)
            elif method == "PATCH":
                body = dict(payload or {})
                body.setdefault("source", "mcp")
                r = client.patch(endpoint, json=body)
            elif method == "DELETE":
                r = client.delete(endpoint, params={**(params or {}), "source": "mcp"})
            else:
                raise ValueError(f"Unknown method {method}")
            if r.status_code < 400:
                res = r.json()
                if isinstance(res, dict):
                    res.setdefault("_live_synced", True)
                return res
            raise RuntimeError(f"State server error {r.status_code}: {r.text}")
    except (httpx.ConnectError, httpx.ConnectTimeout):
        if local_fn is None:
            raise
        ensure_all_assets(force=False)
        res = local_fn()
        if isinstance(res, dict):
            res.setdefault("_live_synced", False)
        return res


# ===========================================================================
# 1. PROJECT & TRANSPORT
# ===========================================================================

@mcp.tool()
def create_project(
    name: str,
    genre: str = "Synthpop",
    bpm: Optional[float] = None,
    key: Optional[str] = None,
    scale: Optional[str] = None,
    with_starter_tracks: bool = True,
) -> str:
    """Create a new DAW project (Folk, Chill, Cinematic, Synthpop, or Rock) and sync live to the UI."""
    res = _call_live_or_local(
        "POST",
        "/api/project/new",
        {
            "name": name,
            "genre": genre,
            "bpm": bpm,
            "key": key,
            "scale": scale,
            "with_starter_tracks": with_starter_tracks,
        },
        local_fn=lambda: {
            "project": _local_pm.create_project(
                name, genre, bpm, key, scale, with_starter_tracks
            ).model_dump()
        },
    )
    return json.dumps(res, indent=2)


@mcp.tool()
def load_project(path: str) -> str:
    """Load an existing DAW project.json from disk and live-sync it to the Desktop UI."""
    res = _call_live_or_local(
        "POST",
        "/api/project/load",
        {"path": path},
        local_fn=lambda: {"project": _local_pm.load_project(path).model_dump()},
    )
    return json.dumps(res, indent=2)


@mcp.tool()
def save_project(path: Optional[str] = None) -> str:
    """Save the active DAW project to project.json."""
    res = _call_live_or_local(
        "POST",
        "/api/project/save",
        {"path": path},
        local_fn=lambda: {
            "file_path": str(_local_pm.save_project(path)),
            "project": _local_pm.get_project_dict(),
        },
    )
    return json.dumps(res, indent=2)


@mcp.tool()
def get_project_state(compact: bool = True) -> str:
    """Inspect the active DAW project state (transport, tracks, instruments, clips, FX, vocals)."""
    res = _call_live_or_local(
        "GET",
        "/api/project",
        local_fn=lambda: {"project": _local_pm.get_project_dict()},
    )
    if compact and "project" in res:
        proj = dict(res["project"])
        # Omit large waveform peak arrays in compact mode so agent context stays clean
        for t in proj.get("tracks", []):
            for c in t.get("clips", []):
                if len(c.get("waveform_peaks", [])) > 16:
                    c["waveform_peaks"] = f"<{len(c['waveform_peaks'])} peaks>"
                if len(c.get("pitch_curve", [])) > 16:
                    c["pitch_curve"] = f"<{len(c['pitch_curve'])} points>"
        res["project"] = proj
    return json.dumps(res, indent=2)


@mcp.tool()
def set_transport(
    bpm: Optional[float] = None,
    key: Optional[str] = None,
    scale: Optional[str] = None,
    time_signature_num: Optional[int] = None,
    time_signature_den: Optional[int] = None,
    loop_enabled: Optional[bool] = None,
    loop_start_beat: Optional[float] = None,
    loop_end_beat: Optional[float] = None,
    metronome_enabled: Optional[bool] = None,
    master_volume: Optional[float] = None,
) -> str:
    """Update global transport settings (BPM, musical key/scale, time signature, loop region, master volume)."""
    updates = {
        "bpm": bpm,
        "key": key,
        "scale": scale,
        "time_signature_num": time_signature_num,
        "time_signature_den": time_signature_den,
        "loop_enabled": loop_enabled,
        "loop_start_beat": loop_start_beat,
        "loop_end_beat": loop_end_beat,
        "metronome_enabled": metronome_enabled,
        "master_volume": master_volume,
    }
    res = _call_live_or_local(
        "POST",
        "/api/transport",
        {"updates": updates},
        local_fn=lambda: {"transport": _local_pm.set_transport(updates).transport.model_dump()},
    )
    return json.dumps(res, indent=2)


# ===========================================================================
# 2. TRACKS & INSTRUMENTS
# ===========================================================================

@mcp.tool()
def add_track(
    name: str,
    track_type: str = "midi",
    bus: Optional[str] = None,
    preset_name: Optional[str] = None,
    drum_kit: Optional[str] = None,
    sf2_program: int = 0,
    color: Optional[str] = None,
) -> str:
    """Add a new track (`midi`, `drums`, `sf2`, or `audio`) to the project."""
    res = _call_live_or_local(
        "POST",
        "/api/tracks",
        {
            "name": name,
            "track_type": track_type,
            "bus": bus,
            "preset_name": preset_name,
            "drum_kit": drum_kit,
            "sf2_program": sf2_program,
            "color": color,
        },
        local_fn=lambda: {
            "track": _local_pm.add_track(
                name, track_type, bus, preset_name, drum_kit, sf2_program, color
            ).model_dump()
        },
    )
    return json.dumps(res, indent=2)


@mcp.tool()
def delete_track(track_id: str) -> str:
    """Delete a track by ID or track name."""
    res = _call_live_or_local(
        "DELETE",
        f"/api/tracks/{track_id}",
        local_fn=lambda: {"deleted_track_id": _local_pm.delete_track(track_id)},
    )
    return json.dumps(res, indent=2)


@mcp.tool()
def set_track_instrument(
    track_id: str,
    engine: Optional[str] = None,
    preset_name: Optional[str] = None,
    drum_kit: Optional[str] = None,
    sf2_bank: Optional[int] = None,
    sf2_program: Optional[int] = None,
) -> str:
    """Switch a track's instrument engine (`synth`, `drums`, `sf2`, `sampler`, `audio`) or preset."""
    payload = {
        "engine": engine,
        "preset_name": preset_name,
        "drum_kit": drum_kit,
        "sf2_bank": sf2_bank,
        "sf2_program": sf2_program,
    }
    res = _call_live_or_local(
        "POST",
        f"/api/tracks/{track_id}/instrument",
        payload,
        local_fn=lambda: {
            "track": _local_pm.set_track_instrument(
                track_id, engine, preset_name, drum_kit, None, sf2_bank, sf2_program
            ).model_dump()
        },
    )
    return json.dumps(res, indent=2)


@mcp.tool()
def list_presets() -> str:
    """List all curated synth presets, starter drum kits, SoundFont (.sf2) instruments, vocal chains, and voice backends."""
    def _local_catalog() -> Dict[str, Any]:
        sf2s = []
        for p in sorted(SOUNDFONTS_DIR.glob("*.sf2")):
            try:
                sf2s.append({
                    "name": p.name,
                    "path": str(p.relative_to(WORKSPACE_ROOT)).replace("\\", "/"),
                    "presets": SF2SoundFont(p).list_presets(),
                })
            except Exception:
                pass
        return {
            "synth_presets": {k: {"genre": v["genre"], "category": v["category"]} for k, v in SYNTH_PRESETS.items()},
            "drum_kits": DRUM_KITS,
            "soundfonts": sf2s,
            "user_samples": [str(p.relative_to(WORKSPACE_ROOT)).replace("\\", "/") for p in sorted(USER_SAMPLES_DIR.rglob("*.wav"))],
            "vocal_chain_presets": list(VOCAL_CHAIN_PRESETS.keys()),
            "voice_backends": list_voice_backends(),
        }

    res = _call_live_or_local("GET", "/api/catalog", local_fn=_local_catalog)
    return json.dumps(res, indent=2)


@mcp.tool()
def set_synth_params(track_id: str, params: Dict[str, Any]) -> str:
    """Customize any Multi-Mode Synthesizer parameters (mode, osc waves, unison, fm_ratio, filter_cutoff, ADSR, LFO)."""
    res = _call_live_or_local(
        "POST",
        f"/api/tracks/{track_id}/synth",
        {"updates": params},
        local_fn=lambda: {"synth": _local_pm.set_synth_params(track_id, params).instrument.synth.model_dump()},
    )
    return json.dumps(res, indent=2)


@mcp.tool()
def load_sample_or_sf2(
    track_id: str,
    file_path: str,
    sf2_bank: int = 0,
    sf2_program: int = 0,
    sample_root_note: int = 60,
) -> str:
    """Load a SoundFont (.sf2) instrument or a chromatic `.wav` sample onto a track."""
    is_sf2 = file_path.lower().endswith(".sf2")
    payload = (
        {"engine": "sf2", "sf2_path": file_path, "sf2_bank": sf2_bank, "sf2_program": sf2_program}
        if is_sf2
        else {"engine": "sampler", "sample_path": file_path, "sample_root_note": sample_root_note}
    )
    res = _call_live_or_local(
        "POST",
        f"/api/tracks/{track_id}/instrument",
        payload,
        local_fn=lambda: {
            "track": _local_pm.set_track_instrument(
                track_id,
                engine="sf2" if is_sf2 else "sampler",
                sf2_path=file_path if is_sf2 else None,
                sf2_bank=sf2_bank,
                sf2_program=sf2_program,
                sample_path=None if is_sf2 else file_path,
                sample_root_note=sample_root_note,
            ).model_dump()
        },
    )
    return json.dumps(res, indent=2)


# ===========================================================================
# 3. COMPOSITION & MIDI
# ===========================================================================

@mcp.tool()
def write_midi_notes(
    track_id: str,
    notes: List[Dict[str, Any]],
    clip_id: Optional[str] = None,
    clip_start_beat: float = 0.0,
    replace: bool = False,
) -> str:
    """Write MIDI notes (`[{pitch, start_beat, duration_beat, velocity, lyric?}]`) onto a track clip."""
    res = _call_live_or_local(
        "POST",
        f"/api/tracks/{track_id}/midi/write",
        {
            "notes": notes,
            "clip_id": clip_id,
            "clip_start_beat": clip_start_beat,
            "replace": replace,
        },
        local_fn=lambda: {
            "clip": _local_pm.write_midi_notes(
                track_id, notes, clip_id, clip_start_beat, replace
            ).model_dump()
        },
    )
    return json.dumps(res, indent=2)


@mcp.tool()
def edit_midi_notes(
    track_id: str,
    updates: List[Dict[str, Any]] = [],
    delete_ids: List[str] = [],
    clip_id: Optional[str] = None,
) -> str:
    """Modify existing MIDI notes by ID or delete specific note IDs from a track clip."""
    res = _call_live_or_local(
        "POST",
        f"/api/tracks/{track_id}/midi/edit",
        {"clip_id": clip_id, "updates": updates, "delete_ids": delete_ids},
        local_fn=lambda: {
            "clip": _local_pm.edit_midi_notes(
                track_id, clip_id, updates, delete_ids
            ).model_dump()
        },
    )
    return json.dumps(res, indent=2)


@mcp.tool()
def clear_midi_region(
    track_id: str,
    start_beat: float = 0.0,
    end_beat: Optional[float] = None,
) -> str:
    """Clear MIDI notes within `[start_beat, end_beat)` on a track."""
    res = _call_live_or_local(
        "POST",
        f"/api/tracks/{track_id}/midi/clear",
        {"start_beat": start_beat, "end_beat": end_beat},
        local_fn=lambda: {
            "track": _local_pm.clear_midi_region(track_id, start_beat, end_beat).model_dump()
        },
    )
    return json.dumps(res, indent=2)


@mcp.tool()
def generate_chord_progression(
    track_id: str,
    progression: Optional[List[str]] = None,
    genre: Optional[str] = None,
    octave: int = 4,
    bars_per_chord: float = 1.0,
    voicing: str = "block",
    velocity: int = 92,
    start_beat: float = 0.0,
    replace: bool = True,
) -> str:
    """Generate a chord progression (Roman numerals like `['vi','IV','I','V']` or chord symbols) in `block`, `arpeggio`, `strum`, or `pulse` voicing."""
    res = _call_live_or_local(
        "POST",
        f"/api/tracks/{track_id}/midi/chords",
        {
            "progression": progression,
            "genre": genre,
            "octave": octave,
            "bars_per_chord": bars_per_chord,
            "voicing": voicing,
            "velocity": velocity,
            "start_beat": start_beat,
            "replace": replace,
        },
        local_fn=lambda: {
            "clip": _local_pm.generate_chord_progression(
                track_id, progression, genre, octave, bars_per_chord, voicing, velocity, start_beat, replace
            ).model_dump()
        },
    )
    return json.dumps(res, indent=2)


@mcp.tool()
def humanize_midi(
    track_id: str,
    timing_jitter_beats: float = 0.03,
    velocity_jitter: int = 10,
    clip_id: Optional[str] = None,
) -> str:
    """Apply subtle natural timing and velocity humanization to a track's MIDI notes."""
    res = _call_live_or_local(
        "POST",
        f"/api/tracks/{track_id}/midi/humanize",
        {
            "clip_id": clip_id,
            "timing_jitter_beats": timing_jitter_beats,
            "velocity_jitter": velocity_jitter,
        },
        local_fn=lambda: {
            "track": _local_pm.humanize_midi(
                track_id, clip_id, timing_jitter_beats, velocity_jitter
            ).model_dump()
        },
    )
    return json.dumps(res, indent=2)


@mcp.tool()
def set_step_pattern(
    track_id: str,
    lanes: Optional[Dict[str, Any]] = None,
    length: Optional[int] = None,
    swing: Optional[float] = None,
) -> str:
    """Program the 16/32/64-step drum sequencer (`lanes`: map of `kick`/`snare`/`chh`/`ohh`/`clap`/`tom`/`perc`/`crash` to active step indices or `{steps, velocities, probabilities}`)."""
    res = _call_live_or_local(
        "POST",
        f"/api/tracks/{track_id}/step-pattern",
        {"length": length, "swing": swing, "lanes": lanes},
        local_fn=lambda: {
            "step_sequencer": _local_pm.set_step_pattern(
                track_id, length, swing, lanes
            ).step_sequencer.model_dump()  # type: ignore[union-attr]
        },
    )
    return json.dumps(res, indent=2)


# ===========================================================================
# 4. MIXER, AUTOMATION & FX
# ===========================================================================

@mcp.tool()
def set_mixer_channel(
    track_id: str,
    volume: Optional[float] = None,
    pan: Optional[float] = None,
    mute: Optional[bool] = None,
    solo: Optional[bool] = None,
    send_reverb: Optional[float] = None,
    send_delay: Optional[float] = None,
    bus: Optional[str] = None,
) -> str:
    """Adjust mixer volume (0..1.5), pan (-1..1), mute, solo, reverb/delay sends, or bus routing."""
    updates = {
        "volume": volume,
        "pan": pan,
        "mute": mute,
        "solo": solo,
        "send_reverb": send_reverb,
        "send_delay": send_delay,
        "bus": bus,
    }
    res = _call_live_or_local(
        "PATCH",
        f"/api/tracks/{track_id}",
        {"updates": updates},
        local_fn=lambda: {"track": _local_pm.set_mixer_channel(track_id, updates).model_dump()},
    )
    return json.dumps(res, indent=2)


@mcp.tool()
def add_or_update_fx(
    track_id: str,
    fx_type: str,
    params: Optional[Dict[str, Any]] = None,
    enabled: bool = True,
    fx_id: Optional[str] = None,
    remove: bool = False,
) -> str:
    """Add, update, bypass, or remove an Insert FX module (`eq`, `compressor`, `saturation`, `chorus`, `delay`, `reverb`, `limiter`) on a track or `'master'`."""
    res = _call_live_or_local(
        "POST",
        f"/api/tracks/{track_id}/fx",
        {
            "fx_type": fx_type,
            "params": params,
            "enabled": enabled,
            "fx_id": fx_id,
            "remove": remove,
        },
        local_fn=lambda: {
            "fx": [
                m.model_dump()
                for m in _local_pm.add_or_update_fx(
                    track_id, fx_type, params, enabled, fx_id, remove
                )
            ]
        },
    )
    return json.dumps(res, indent=2)


@mcp.tool()
def set_automation_curve(
    track_id: str,
    target: str,
    points: List[Dict[str, float]],
    enabled: bool = True,
) -> str:
    """Set an automation curve (`volume`, `pan`, `filter_cutoff`, `reverb_send`, `delay_send`) with `[{beat, value}]` where value is 0..1."""
    res = _call_live_or_local(
        "POST",
        f"/api/tracks/{track_id}/automation",
        {"target": target, "points": points, "enabled": enabled},
        local_fn=lambda: {
            "automation": [
                a.model_dump()
                for a in _local_pm.set_automation_curve(track_id, target, points, enabled).automation
            ]
        },
    )
    return json.dumps(res, indent=2)


# ===========================================================================
# 5. VOCALS, TTS & AUDIO CLIPS
# ===========================================================================

@mcp.tool()
def import_audio(
    track_id: str,
    source_path: str,
    start_beat: float = 0.0,
    clip_name: Optional[str] = None,
) -> str:
    """Import an external `.wav`, `.mp3`, or `.flac` vocal/TTS/audio file non-destructively onto an audio track."""
    res = _call_live_or_local(
        "POST",
        f"/api/tracks/{track_id}/audio/import",
        {"source_path": source_path, "start_beat": start_beat, "clip_name": clip_name},
        local_fn=lambda: {
            "clip": _local_pm.import_audio_clip(
                track_id, source_path, start_beat, clip_name
            ).model_dump()
        },
    )
    return json.dumps(res, indent=2)


@mcp.tool()
def apply_autotune(
    track_id: str,
    mode: str = "transparent",
    key: Optional[str] = None,
    scale: Optional[str] = None,
    retune_speed_ms: float = 30.0,
    humanize: float = 0.35,
    formant_shift_st: float = 0.0,
    mix: float = 1.0,
    clip_id: Optional[str] = None,
) -> str:
    """Apply non-destructive post-record Auto-Tune (`transparent`, `hard_tune`, `folk_gentle`, `manual_snap`) while preserving the raw original vocal take."""
    cfg = {
        "enabled": True,
        "mode": mode,
        "key": key,
        "scale": scale,
        "retune_speed_ms": retune_speed_ms,
        "humanize": humanize,
        "formant_shift_st": formant_shift_st,
        "mix": mix,
    }
    res = _call_live_or_local(
        "POST",
        f"/api/tracks/{track_id}/vocal/process",
        {"clip_id": clip_id, "autotune": cfg},
        local_fn=lambda: {
            "clip": _local_pm.reprocess_vocal_clip(
                track_id, clip_id=clip_id, autotune_updates=cfg
            ).model_dump()
        },
    )
    return json.dumps(res, indent=2)


@mcp.tool()
def apply_voice_changer(
    track_id: str,
    mode: str = "deep",
    pitch_shift_st: float = 0.0,
    formant_shift_st: float = 0.0,
    robot_mix: float = 0.0,
    drive: float = 0.0,
    clip_id: Optional[str] = None,
) -> str:
    """Apply DSP Voice Changer (`deep`, `bright`, `octave_down`, `octave_up`, `robotic`, `vocoder`, `radio`, `whisper`, or `off`) non-destructively."""
    cfg = {
        "enabled": mode != "off",
        "mode": mode,
        "pitch_shift_st": pitch_shift_st,
        "formant_shift_st": formant_shift_st,
        "robot_mix": robot_mix,
        "drive": drive,
    }
    res = _call_live_or_local(
        "POST",
        f"/api/tracks/{track_id}/vocal/process",
        {"clip_id": clip_id, "voice_changer": cfg},
        local_fn=lambda: {
            "clip": _local_pm.reprocess_vocal_clip(
                track_id, clip_id=clip_id, voice_changer_updates=cfg
            ).model_dump()
        },
    )
    return json.dumps(res, indent=2)


@mcp.tool()
def create_vocaloid_line(
    track_id: str,
    lyrics: str,
    notes: List[Dict[str, Any]],
    backend: str = "diffsinger_onnx",
    language: str = "auto",
    start_beat: float = 0.0,
    vibrato_rate_hz: float = 5.4,
    vibrato_depth_cents: float = 20.0,
    formant_shift_st: float = 0.0,
    clip_name: Optional[str] = None,
) -> str:
    """Generate a Neural DiffSinger / Vocaloid singing track (English, Japanese, or Turkish) aligned to MIDI notes."""
    payload = {
        "lyrics": lyrics,
        "notes": notes,
        "backend": backend,
        "language": language,
        "start_beat": start_beat,
        "vibrato_rate_hz": vibrato_rate_hz,
        "vibrato_depth_cents": vibrato_depth_cents,
        "formant_shift_st": formant_shift_st,
        "clip_name": clip_name,
    }
    res = _call_live_or_local(
        "POST",
        f"/api/tracks/{track_id}/vocaloid",
        payload,
        local_fn=lambda: {
            "clip": _local_pm.create_vocaloid_line(
                track_id,
                lyrics,
                notes,
                backend,
                start_beat,
                vibrato_rate_hz,
                vibrato_depth_cents,
                0.14,
                formant_shift_st,
                0.68,
                clip_name,
                language,
            ).model_dump()
        },
    )
    return json.dumps(res, indent=2)


@mcp.tool()
def create_vocaloid_batch(
    items: List[Dict[str, Any]],
    clear_tracks: bool = False,
    render_preview: bool = False,
    preview_start_beat: float = 0.0,
    preview_end_beat: Optional[float] = None,
    target_lufs: Optional[float] = None,
) -> str:
    """Batch-synthesize multiple DiffSinger/Vocaloid clips inside the warm live server (reusing SHA-256 cached phrases + running automatic silence/clipping sanity checks) with optional single-turn mix preview render."""
    payload = {
        "items": items,
        "clear_tracks": clear_tracks,
        "render_preview": render_preview,
        "preview_start_beat": preview_start_beat,
        "preview_end_beat": preview_end_beat,
        "target_lufs": target_lufs,
    }

    def _local_batch() -> Dict[str, Any]:
        batch_res = _local_pm.create_vocaloid_batch(items=items, clear_tracks=clear_tracks)
        if render_preview:
            import soundfile as sf

            out_dir = _local_pm.project_dir() / "exports"
            out_dir.mkdir(parents=True, exist_ok=True)
            r = render_project(
                _local_pm.project,
                start_beat=preview_start_beat,
                end_beat=preview_end_beat,
                target_lufs=target_lufs,
            )
            p = out_dir / "preview_mix.wav"
            sf.write(str(p), r["master"], r["sample_rate"], subtype="PCM_24")
            batch_res["preview_path"] = str(p)
            batch_res["analysis"] = r["analysis"]
        return batch_res

    res = _call_live_or_local(
        "POST",
        "/api/vocaloid/batch",
        payload,
        local_fn=_local_batch,
        timeout=300.0,
    )
    return json.dumps(res, indent=2)


@mcp.tool()
def set_vocal_fx_chain(
    track_id: str,
    preset_name: Optional[str] = None,
    enabled: bool = True,
    de_esser_amount: Optional[float] = None,
    eq_presence_db: Optional[float] = None,
    eq_air_db: Optional[float] = None,
    comp_threshold_db: Optional[float] = None,
    warmth_drive: Optional[float] = None,
    reverb_send: Optional[float] = None,
    delay_send: Optional[float] = None,
    harmony_enabled: Optional[bool] = None,
    harmony_mode: Optional[str] = None,
    harmony_mix: Optional[float] = None,
    clip_id: Optional[str] = None,
) -> str:
    """Apply or tweak the Post-Record Vocal Mastering Chain (Noise Gate, De-Esser, Vocal EQ, Comp, Warmth, Harmony/Double, Reverb/Delay)."""
    cfg = {
        "enabled": enabled,
        "preset_name": preset_name,
        "de_esser_amount": de_esser_amount,
        "eq_presence_db": eq_presence_db,
        "eq_air_db": eq_air_db,
        "comp_threshold_db": comp_threshold_db,
        "warmth_drive": warmth_drive,
        "reverb_send": reverb_send,
        "delay_send": delay_send,
        "harmony_enabled": harmony_enabled,
        "harmony_mode": harmony_mode,
        "harmony_mix": harmony_mix,
    }
    res = _call_live_or_local(
        "POST",
        f"/api/tracks/{track_id}/vocal/process",
        {"clip_id": clip_id, "vocal_chain": cfg},
        local_fn=lambda: {
            "clip": _local_pm.reprocess_vocal_clip(
                track_id, clip_id=clip_id, vocal_chain_updates=cfg
            ).model_dump()
        },
    )
    return json.dumps(res, indent=2)


# ===========================================================================
# 6. RENDER, LISTEN/ANALYZE & EXPORT
# ===========================================================================

@mcp.tool()
def render_preview(
    start_beat: float = 0.0,
    end_beat: Optional[float] = None,
    target_lufs: Optional[float] = None,
) -> str:
    """Render an offline WAV preview and return the file path + full Audio Mix Analyzer report (LUFS, True Peak, 6-band balance, stereo correlation, mix diagnostics)."""
    def _local_render() -> Dict[str, Any]:
        import soundfile as sf

        out_dir = _local_pm.project_dir() / "exports"
        out_dir.mkdir(parents=True, exist_ok=True)
        r = render_project(_local_pm.project, start_beat, end_beat, target_lufs=target_lufs)
        p = out_dir / "preview_mix.wav"
        sf.write(str(p), r["master"], r["sample_rate"], subtype="PCM_24")
        return {"preview_path": str(p), "analysis": r["analysis"]}

    res = _call_live_or_local(
        "POST",
        "/api/render/preview",
        {"start_beat": start_beat, "end_beat": end_beat, "target_lufs": target_lufs},
        local_fn=_local_render,
    )
    return json.dumps(res, indent=2)


@mcp.tool()
def export_song(
    format: str = "wav",
    target_lufs: Optional[float] = -14.0,
    export_stems: str = "none",
    output_dir: Optional[str] = None,
    start_beat: float = 0.0,
    end_beat: Optional[float] = None,
) -> str:
    """Export studio master (`wav` 24-bit, `flac`, or `mp3` 320kbps) with optional loudness normalization and synchronized stems (`none`, `tracks`, `buses`, or `both`)."""
    res = _call_live_or_local(
        "POST",
        "/api/export",
        {
            "format": format,
            "target_lufs": target_lufs,
            "export_stems": export_stems,
            "output_dir": output_dir,
            "start_beat": start_beat,
            "end_beat": end_beat,
        },
        local_fn=lambda: export_project_audio(
            _local_pm.project,
            Path(output_dir) if output_dir else (_local_pm.project_dir() / "exports"),
            fmt=format,
            target_lufs=target_lufs,
            export_stems=export_stems,
            start_beat=start_beat,
            end_beat=end_beat,
        ),
    )
    return json.dumps(res, indent=2)


@mcp.tool()
def export_daw_project(
    format: str = "all",
    include_stems: bool = True,
    output_dir: Optional[str] = None,
) -> str:
    """Export raw verifiable DAW project files: `.dawproject` (Cubase/Studio One/Bitwig/REAPER), multi-track `.mid` (FL Studio/Ableton/Logic/Pro Tools), `.virgodaw` (self-contained Virgo DAW bundle with SHA-256 manifest), or `all`."""
    res = _call_live_or_local(
        "POST",
        "/api/export/daw",
        {
            "format": format,
            "include_stems": include_stems,
            "output_dir": output_dir,
        },
        local_fn=lambda: export_daw_package(
            _local_pm.project,
            Path(output_dir) if output_dir else (_local_pm.project_dir() / "exports"),
            fmt=format,
            include_stems=include_stems,
        ),
    )
    return json.dumps(res, indent=2)


@mcp.tool()
def auto_fix_mix(
    start_beat: float = 0.0,
    end_beat: Optional[float] = None,
) -> str:
    """Run Mix Doctor: analyze the current mix, automatically apply surgical EQ/limiter/balance fixes in ONE undoable step (Ctrl+Z reverts all), and return Before/After metrics."""
    def _local_fix() -> Dict[str, Any]:
        before_a = render_project(_local_pm.project, start_beat, end_beat)["analysis"]
        fixed_p, fixes = compute_and_apply_mix_fixes(_local_pm.project, before_a)
        if not fixes:
            return {"applied_fixes": [], "before_analysis": before_a, "after_analysis": before_a}
        committed = _local_pm.replace_project_state(fixed_p.model_dump(), push_undo=True)
        after_a = render_project(committed, start_beat, end_beat)["analysis"]
        return {"applied_fixes": fixes, "before_analysis": before_a, "after_analysis": after_a}

    res = _call_live_or_local(
        "POST",
        "/api/mix/auto-fix",
        {"start_beat": start_beat, "end_beat": end_beat},
        local_fn=_local_fix,
    )
    return json.dumps(res, indent=2)


# ===========================================================================
# 7. PARTHENOS BRAIN VAULT MEMORY TOOLS
# ===========================================================================

@mcp.tool()
def vault_save_preset_or_recipe(
    title: str,
    recipe_type: str = "synth_patch",
    genre: str = "Synthpop",
    payload: Dict[str, Any] = {},
    notes: str = "",
    save_song_hub: bool = False,
) -> str:
    """Save a favorite synth patch, drum kit, vocal/Auto-Tune chain, or Song Project Hub into the user's Parthenos Brain vault."""
    res = _call_live_or_local(
        "POST",
        "/api/vault/save-recipe",
        {
            "title": title,
            "recipe_type": recipe_type,
            "genre": genre,
            "payload": payload,
            "notes": notes,
            "save_song_hub": save_song_hub,
        },
        local_fn=lambda: (
            save_song_project_hub(_local_pm.project, notes)
            if save_song_hub
            else save_preset_or_recipe(title, recipe_type, genre, payload, notes)
        ),
    )
    return json.dumps(res, indent=2)


@mcp.tool()
def vault_search_music_memory(query: str = "aether-daw", limit: int = 8) -> str:
    """Search non-private musical memory (past songs, vocal chains, synth patches, genre notes) in Parthenos Brain."""
    res = _call_live_or_local(
        "GET",
        "/api/vault/search",
        params={"q": query, "limit": limit},
        local_fn=lambda: search_music_memory(query, limit),
    )
    return json.dumps(res, indent=2)


@mcp.tool()
def vault_log_song_session(
    summary: str,
    domain: str = "content",
    client: str = "aether-daw-mcp",
    end_session: bool = False,
) -> str:
    """Record a hash-linked session receipt (and optional session-end summary) in Parthenos Brain."""
    res = _call_live_or_local(
        "POST",
        "/api/vault/log-session",
        {
            "summary": summary,
            "domain": domain,
            "client": client,
            "end_session": end_session,
        },
        local_fn=lambda: log_song_session(summary, domain, client, end_session),
    )
    return json.dumps(res, indent=2)


@mcp.tool()
def list_sfx_library() -> str:
    """List all sound effect files in Virgo DAW's local CC0 SFX library (`assets/sfx/<category>/`). Agents can drop CC0 audio files into that folder and place them on the timeline."""
    from sfx_library import list_sfx_library as _list_sfx

    res = _call_live_or_local("GET", "/api/sfx/list", local_fn=_list_sfx)
    return json.dumps(res, indent=2)


@mcp.tool()
def add_sfx_to_timeline(
    sfx_path: str,
    start_beat: float = 0.0,
    track_id: Optional[str] = None,
    clip_name: Optional[str] = None,
) -> str:
    """Place a sound effect file from the SFX library (or any workspace audio path) onto an audio/SFX track at `start_beat`."""
    def _local() -> Dict[str, Any]:
        tid = track_id
        if not tid:
            sfx_trk = next((t for t in _local_pm.project.tracks if t.type == "audio" and "sfx" in t.name.lower()), None)
            if sfx_trk is None:
                sfx_trk = _local_pm.add_track(name="SFX", track_type="audio", bus="instruments", color="#f59e0b")
            tid = sfx_trk.id
        clip = _local_pm.import_audio_clip(tid, sfx_path, start_beat=start_beat, clip_name=clip_name)
        return {"track_id": tid, "clip": clip.model_dump()}

    res = _call_live_or_local(
        "POST",
        "/api/sfx/add-to-timeline",
        {"sfx_path": sfx_path, "track_id": track_id, "start_beat": start_beat, "clip_name": clip_name},
        local_fn=_local,
    )
    return json.dumps(res, indent=2)


@mcp.tool()
def bounce_midi_clip_to_audio(track_id: str, clip_id: str) -> str:
    """Render a MIDI clip through its instrument into a new Audio Waveform stem track so Voice Changer, Reverse, Speed, and waveform slicing can be applied."""
    def _local() -> Dict[str, Any]:
        trk, cl = _local_pm.bounce_midi_clip_to_audio(track_id, clip_id)
        return {"track": trk.model_dump(), "clip": cl.model_dump()}

    res = _call_live_or_local(
        "POST",
        f"/api/tracks/{track_id}/clips/{clip_id}/bounce",
        local_fn=_local,
    )
    return json.dumps(res, indent=2)


@mcp.tool()
def connect_vault(vault_path: Optional[str] = None) -> str:
    """Connect any local Markdown or Obsidian Vault folder to Virgo Studio (or pass None/empty to disconnect). Notes with `visibility: private` are never read."""
    from vault_bridge import connect_vault as _connect_vault

    res = _call_live_or_local(
        "POST",
        "/api/vault/connect",
        {"vault_path": vault_path},
        local_fn=lambda: _connect_vault(vault_path),
    )
    return json.dumps(res, indent=2)


@mcp.tool()
def list_custom_assets() -> str:
    """List all installed custom instruments (SoundFont .sf2), WAV Drum Kits, and local Vocaloid/DiffSinger voicebanks, along with their exact workspace folders."""
    from custom_assets import list_custom_assets as _list_assets

    res = _call_live_or_local("GET", "/api/assets/custom", local_fn=_list_assets)
    return json.dumps(res, indent=2)


@mcp.tool()
def import_custom_instrument(source_path: str) -> str:
    """Import a custom SoundFont 2 (.sf2) instrument file into Virgo Studio's `assets/soundfonts/` library so it can be loaded on any SF2 track."""
    from custom_assets import import_soundfont_from_path

    res = _call_live_or_local(
        "POST",
        "/api/assets/import-soundfont-path",
        {"source_path": source_path},
        local_fn=lambda: import_soundfont_from_path(source_path),
    )
    return json.dumps(res, indent=2)


@mcp.tool()
def import_custom_drum_kit(kit_name: str, source_dir: str) -> str:
    """Import a folder of WAV/MP3/FLAC/OGG drum one-shots into Virgo Studio's `assets/samples/kits/<kit_name>/` library."""
    from custom_assets import import_drum_kit_from_dir

    res = _call_live_or_local(
        "POST",
        "/api/assets/import-drum-kit-path",
        {"kit_name": kit_name, "source_dir": source_dir},
        local_fn=lambda: import_drum_kit_from_dir(kit_name, source_dir),
    )
    return json.dumps(res, indent=2)


@mcp.tool()
def import_custom_voicebank(source_path: str, name: Optional[str] = None) -> str:
    """Import a custom local Vocaloid / DiffSinger / OpenUtau voicebank (folder or .zip archive) into Virgo Studio's `assets/voicebanks/` directory."""
    from custom_assets import import_voicebank_from_path

    res = _call_live_or_local(
        "POST",
        "/api/assets/import-voicebank-path",
        {"source_path": source_path, "name": name},
        local_fn=lambda: import_voicebank_from_path(source_path, name=name),
    )
    return json.dumps(res, indent=2)


def main() -> None:
    parser = argparse.ArgumentParser(description="Virgo Studio MCP Server")
    parser.add_argument(
        "--transport",
        choices=["stdio", "sse", "streamable-http"],
        default="stdio",
        help="MCP transport protocol (default: stdio)",
    )
    args = parser.parse_args()
    mcp.run(transport=args.transport)


if __name__ == "__main__":
    main()
