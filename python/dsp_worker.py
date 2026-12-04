"""Transitional Phase-1 one-shot DSP worker (stdin/stdout JSON, zero TCP server).

Invoked on demand by `virgo-desktop` for heavy Phase 2/3 operations (render_preview,
export_song, export_daw, auto_fix_mix, process_vocal, generate_vocaloid, upload_audio,
bounce_midi, elevenlabs_tts) until Phases 2 & 3 replace them completely in pure Rust.
"""
from __future__ import annotations

import base64
import json
import os
import sys
from pathlib import Path
from typing import Any, Dict

_PY_DIR = Path(__file__).resolve().parent
if str(_PY_DIR) not in sys.path:
    sys.path.insert(0, str(_PY_DIR))


def _run(req: Dict[str, Any]) -> Dict[str, Any]:
    action = str(req.get("action") or "")
    proj_dict = req.get("project") or {}
    proj_dir = Path(str(req.get("project_dir") or "."))
    payload = req.get("payload") or {}
    el_key = req.get("elevenlabs_api_key")
    if el_key:
        os.environ["ELEVENLABS_API_KEY"] = str(el_key)

    from models import ProjectState
    from project_manager import ProjectManager

    pm = ProjectManager.__new__(ProjectManager)
    import threading
    pm._lock = threading.RLock()
    pm._project = ProjectState(**proj_dict)
    pm._project.file_path = str(proj_dir / "project.json")
    pm._undo_stack = []
    pm._redo_stack = []
    pm._max_history = 4

    if action == "render_preview":
        import soundfile as sf
        from dsp.renderer import render_project

        out_dir = proj_dir / "exports"
        out_dir.mkdir(parents=True, exist_ok=True)
        res = render_project(
            pm.project,
            start_beat=float(payload.get("start_beat", 0.0)),
            end_beat=payload.get("end_beat"),
            target_lufs=payload.get("target_lufs"),
        )
        preview_path = out_dir / "preview_mix.wav"
        sf.write(str(preview_path), res["master"], res["sample_rate"], subtype="PCM_24")
        return {"ok": True, "preview_path": str(preview_path), "analysis": res["analysis"]}

    if action == "export_song":
        from dsp.renderer import export_project_audio

        out_dir = proj_dir / "exports"
        res = export_project_audio(
            pm.project,
            output_dir=out_dir,
            fmt=str(payload.get("format", "wav")),
            target_lufs=payload.get("target_lufs", -14.0),
            export_stems=str(payload.get("export_stems", "none")),
            start_beat=float(payload.get("start_beat", 0.0)),
            end_beat=payload.get("end_beat"),
            export_name=payload.get("export_name"),
        )
        return {"ok": True, **res}

    if action == "export_daw":
        from dsp.daw_exporter import export_daw_package

        out_dir = proj_dir / "exports"
        res = export_daw_package(
            pm.project,
            output_dir=out_dir,
            fmt=str(payload.get("format", "all")),
            include_stems=bool(payload.get("include_stems", True)),
            export_name=payload.get("export_name"),
        )
        return {"ok": True, **res}

    if action == "auto_fix_mix":
        from dsp.mix_fixer import compute_and_apply_mix_fixes
        from dsp.renderer import render_project

        before = render_project(pm.project)["analysis"]
        fixed_proj, applied = compute_and_apply_mix_fixes(pm.project, before)
        if not applied:
            return {
                "ok": True,
                "applied_fixes": [],
                "before_analysis": before,
                "after_analysis": before,
            }
        after = render_project(fixed_proj)["analysis"]
        return {
            "ok": True,
            "applied_fixes": applied,
            "before_analysis": before,
            "after_analysis": after,
            "updated_project": fixed_proj.model_dump(),
            "summary": f"Mix Doctor applied {len(applied)} fix(es)",
        }

    if action == "upload_audio":
        tid = str(payload["track_id"])
        raw_b64 = str(payload["bytes_b64"])
        filename = str(payload.get("filename") or "take.wav")
        start_beat = float(payload.get("start_beat", 0.0))
        clip_name = str(payload.get("clip_name") or "Vocal Take")
        tmp_dir = proj_dir / "assets" / "audio"
        tmp_dir.mkdir(parents=True, exist_ok=True)
        suffix = Path(filename).suffix or ".wav"
        tmp_path = tmp_dir / f"upload_{os.getpid()}{suffix}"
        tmp_path.write_bytes(base64.b64decode(raw_b64))
        try:
            clip = pm.import_audio_clip(tid, str(tmp_path), start_beat=start_beat, clip_name=clip_name)
        finally:
            tmp_path.unlink(missing_ok=True)
        return {
            "ok": True,
            "clip": clip.model_dump(),
            "updated_project": pm.get_project_dict(),
            "summary": f"Recorded/imported audio clip '{clip.name}'",
        }

    if action == "process_vocal":
        clip = pm.reprocess_vocal_clip(
            str(payload["track_id"]),
            clip_id=payload.get("clip_id"),
            autotune_updates=payload.get("autotune"),
            voice_changer_updates=payload.get("voice_changer"),
            vocal_chain_updates=payload.get("vocal_chain"),
            apply_to_all=bool(payload.get("apply_to_all", False)),
        )
        return {
            "ok": True,
            "clip": clip.model_dump(),
            "updated_project": pm.get_project_dict(),
            "summary": f"Processed vocal FX on '{clip.name}'",
        }

    if action == "generate_vocaloid":
        clip = pm.create_vocaloid_line(
            track_id=str(payload["track_id"]),
            lyrics=str(payload["lyrics"]),
            notes=list(payload.get("notes") or []),
            backend=str(payload.get("backend", "diffsinger_onnx")),
            start_beat=float(payload.get("start_beat", 0.0)),
            vibrato_rate_hz=float(payload.get("vibrato_rate_hz", 5.4)),
            vibrato_depth_cents=float(payload.get("vibrato_depth_cents", 20.0)),
            breathiness=float(payload.get("breathiness", 0.14)),
            formant_shift_st=float(payload.get("formant_shift_st", 0.0)),
            brightness=float(payload.get("brightness", 0.68)),
            clip_name=payload.get("clip_name"),
            language=str(payload.get("language", "auto")),
        )
        return {
            "ok": True,
            "clip": clip.model_dump(),
            "updated_project": pm.get_project_dict(),
            "summary": f"Generated Vocaloid line '{clip.name}'",
        }

    if action == "bounce_midi":
        new_trk, new_clip = pm.bounce_midi_clip_to_audio(
            str(payload["track_id"]), str(payload["clip_id"])
        )
        return {
            "ok": True,
            "track": new_trk.model_dump(),
            "clip": new_clip.model_dump(),
            "updated_project": pm.get_project_dict(),
            "summary": f"Bounced '{new_clip.name}' to editable waveform",
        }

    if action == "elevenlabs_voices":
        from dsp.elevenlabs_client import list_elevenlabs_voices

        return {"ok": True, "voices": list_elevenlabs_voices()}

    if action == "elevenlabs_tts":
        from dsp.elevenlabs_client import synthesize_elevenlabs_tts

        tid = payload.get("track_id")
        if not tid:
            vox = next((t for t in pm.project.tracks if t.type == "audio"), None)
            if vox is None:
                vox = pm.add_track(name="AI Vocals", track_type="audio", bus="vocals", color="#ec4899")
            tid = vox.id
        tmp_wav = proj_dir / "assets" / "audio" / f"eleven_{os.getpid()}.wav"
        tmp_wav.parent.mkdir(parents=True, exist_ok=True)
        try:
            synthesize_elevenlabs_tts(
                text=str(payload["text"]),
                voice_id=str(payload["voice_id"]),
                dest_wav=tmp_wav,
                model_id=str(payload.get("model_id", "eleven_v3")),
                stability=float(payload.get("stability", 0.5)),
                similarity_boost=float(payload.get("similarity_boost", 0.75)),
                style=float(payload.get("style", 0.15)),
                speed=float(payload.get("speed", 1.0)),
            )
            clip = pm.import_audio_clip(
                str(tid),
                str(tmp_wav),
                start_beat=float(payload.get("start_beat", 0.0)),
                clip_name=payload.get("clip_name") or f"TTS: {str(payload['text']).strip()[:26]}",
            )
        finally:
            tmp_wav.unlink(missing_ok=True)
        return {
            "ok": True,
            "track_id": str(tid),
            "clip": clip.model_dump(),
            "updated_project": pm.get_project_dict(),
            "summary": f"Generated ElevenLabs TTS '{clip.name}'",
        }

    return {"ok": False, "error": f"Unknown dsp_worker action: {action}"}


def main() -> None:
    try:
        raw = sys.stdin.read()
        req = json.loads(raw) if raw.strip() else {}
        res = _run(req)
        sys.stdout.write(json.dumps(res))
        sys.stdout.flush()
    except Exception as exc:
        sys.stdout.write(json.dumps({"ok": False, "error": str(exc)}))
        sys.stdout.flush()
        sys.exit(0)


if __name__ == "__main__":
    main()
