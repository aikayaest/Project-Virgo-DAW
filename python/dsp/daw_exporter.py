"""
Virgo DAW — Raw DAW Project Exporter
====================================
Exports any Virgo DAW session to industry-standard verifiable raw DAW project files:
  1. `.mid`        — Standard MIDI File Type 1 (480 PPQ, tempo/time-sig/key conductor + per-track MIDI)
                     Opens in FL Studio, Ableton Live, Logic Pro, Pro Tools, Cubase, GarageBand.
  2. `.dawproject` — Open Universal DAWproject 1.0 ZIP+XML format (Bitwig / PreSonus / Steinberg standard)
                     Opens natively in Cubase 14, Studio One 6/7, Bitwig Studio 5, REAPER.
  3. `.virgodaw`   — Self-contained Virgo DAW verification archive (distinct format, custom Windows icon):
                     bundles raw `project.json`, `.dawproject`, `.mid`, audio clips, optional 24-bit stems,
                     and a SHA-256 `manifest.json`.
"""
from __future__ import annotations

import copy
import hashlib
import json
import math
import shutil
import struct
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import soundfile as sf

from config import SAMPLE_RATE, WORKSPACE_ROOT
from dsp.renderer import _safe_filename, compute_project_total_beats, render_project
from models import ProjectState, Track, utc_now

PPQ = 480

KEY_TO_FIFTHS = {
    "C": 0, "G": 1, "D": 2, "A": 3, "E": 4, "B": 5, "F#": 6, "Gb": -6,
    "Db": -5, "C#": 7, "Ab": -4, "Eb": -3, "Bb": -2, "F": -1,
    "G#": -4, "D#": -3, "A#": -2,
}


def _vlq(val: int) -> bytes:
    """Encode non-negative integer as MIDI Variable-Length Quantity."""
    val = max(0, int(val))
    out = [val & 0x7F]
    val >>= 7
    while val:
        out.append((val & 0x7F) | 0x80)
        val >>= 7
    out.reverse()
    return bytes(out)


def _midi_track_chunk(events: List[Tuple[int, int, bytes]]) -> bytes:
    """
    Build an MTrk chunk from a list of `(abs_tick, sort_order, raw_bytes)` tuples.
    Automatically appends End-of-Track meta event (`FF 2F 00`).
    """
    events_sorted = sorted(events, key=lambda e: (e[0], e[1]))
    body = bytearray()
    prev_tick = 0
    for tick, _, raw in events_sorted:
        delta = max(0, tick - prev_tick)
        prev_tick = tick
        body.extend(_vlq(delta))
        body.extend(raw)
    body.extend(b"\x00\xff\x2f\x00")
    return b"MTrk" + struct.pack(">I", len(body)) + bytes(body)


def _collect_track_midi_events(track: Track, total_beats: float) -> List[Dict[str, Any]]:
    """Collect all MIDI clip notes AND expanded step-sequencer hits for a track."""
    notes: List[Dict[str, Any]] = []
    for clip in track.clips:
        if clip.type != "midi":
            continue
        for n in clip.notes:
            if n.start_beat < clip.duration_beats:
                dur = min(n.duration_beat, max(0.05, clip.duration_beats - n.start_beat))
                notes.append({
                    "pitch": int(n.pitch),
                    "start_beat": float(clip.start_beat + n.start_beat),
                    "duration_beat": float(dur),
                    "velocity": int(n.velocity),
                })

    # Expand step sequencer if drum track has active steps
    if (track.type == "drums" or track.instrument.engine == "drums") and track.step_sequencer:
        seq = track.step_sequencer
        if any(any(l.steps) for l in seq.lanes):
            step_beats = 0.25
            pat_len = max(1, int(seq.length))
            total_steps = int(math.ceil(total_beats / step_beats))
            for gi in range(total_steps):
                s_idx = gi % pat_len
                swing_off = seq.swing * 0.5 * step_beats if (s_idx % 2 == 1) else 0.0
                b = gi * step_beats + swing_off
                if b >= total_beats:
                    break
                for lane in seq.lanes:
                    if s_idx < len(lane.steps) and lane.steps[s_idx]:
                        vel = lane.velocities[s_idx] if s_idx < len(lane.velocities) else 105
                        notes.append({
                            "pitch": int(lane.midi_note),
                            "start_beat": float(b),
                            "duration_beat": 0.20,
                            "velocity": int(vel),
                        })
    return notes


# ===========================================================================
# 1. STANDARD MULTI-TRACK MIDI (.mid SMF Type 1)
# ===========================================================================

def export_midi_file(project: ProjectState, output_path: Path | str) -> Path:
    """Export project as a spec-compliant Multi-Track Standard MIDI File (Type 1, 480 PPQ)."""
    out_path = Path(output_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    tr = project.transport
    total_beats = compute_project_total_beats(project)

    # Track 0: Conductor track (Name, Tempo, Time Signature, Key Signature)
    us_per_quarter = max(100000, min(16777215, int(round(60_000_000.0 / max(20.0, tr.bpm)))))
    den_pow = max(0, int(round(math.log2(max(1, tr.time_signature_den)))))
    sf_val = KEY_TO_FIFTHS.get(tr.key, 0) & 0xFF
    is_minor = 1 if any(k in tr.scale.lower() for k in ("minor", "dorian", "phrygian", "locrian", "aeolian")) else 0

    name_bytes = project.name.encode("utf-8", errors="ignore")[:120]
    conductor_events: List[Tuple[int, int, bytes]] = [
        (0, 0, b"\xff\x03" + _vlq(len(name_bytes)) + name_bytes),
        (0, 1, b"\xff\x51\x03" + struct.pack(">I", us_per_quarter)[1:]),
        (0, 2, b"\xff\x58\x04" + bytes([tr.time_signature_num & 0xFF, den_pow & 0xFF, 24, 8])),
        (0, 3, b"\xff\x59\x02" + bytes([sf_val, is_minor])),
    ]
    tracks_chunks: List[bytes] = [_midi_track_chunk(conductor_events)]

    # Assign MIDI channels 0..15 (reserve channel 9 for drums)
    next_ch = 0
    for trk in project.tracks:
        if trk.type == "audio" or trk.instrument.engine == "audio":
            continue
        notes = _collect_track_midi_events(trk, total_beats)
        is_drums = (trk.type == "drums" or trk.instrument.engine == "drums")
        if is_drums:
            ch = 9
        else:
            if next_ch == 9:
                next_ch = 10
            ch = next_ch % 16
            next_ch += 1

        tname = trk.name.encode("utf-8", errors="ignore")[:120]
        inst_name = trk.instrument.preset_name.encode("utf-8", errors="ignore")[:120]
        vol_cc = max(0, min(127, int(round(min(1.0, trk.volume / 1.25) * 127))))
        pan_cc = max(0, min(127, int(round((trk.pan + 1.0) * 0.5 * 127))))
        prog = int(trk.instrument.sf2_program) & 0x7F if trk.instrument.engine == "sf2" else 0

        evs: List[Tuple[int, int, bytes]] = [
            (0, 0, b"\xff\x03" + _vlq(len(tname)) + tname),
            (0, 1, b"\xff\x04" + _vlq(len(inst_name)) + inst_name),
            (0, 2, bytes([0xB0 | ch, 7, vol_cc])),
            (0, 3, bytes([0xB0 | ch, 10, pan_cc])),
        ]
        if not is_drums:
            evs.append((0, 4, bytes([0xC0 | ch, prog])))

        for n in notes:
            st_tick = max(0, int(round(n["start_beat"] * PPQ)))
            en_tick = max(st_tick + 12, int(round((n["start_beat"] + n["duration_beat"]) * PPQ)))
            pitch = max(0, min(127, n["pitch"]))
            vel = max(1, min(127, n["velocity"]))
            # Sort note-off slightly before note-on at identical tick
            evs.append((st_tick, 20, bytes([0x90 | ch, pitch, vel])))
            evs.append((en_tick, 10, bytes([0x80 | ch, pitch, 0])))

        tracks_chunks.append(_midi_track_chunk(evs))

    header = b"MThd" + struct.pack(">IHHH", 6, 1, len(tracks_chunks), PPQ)
    out_path.write_bytes(header + b"".join(tracks_chunks))
    return out_path


# ===========================================================================
# 2. OPEN UNIVERSAL .DAWPROJECT (Bitwig / PreSonus / Steinberg 1.0 Spec)
# ===========================================================================

def _xml_bytes(root: ET.Element) -> bytes:
    ET.indent(root, space="  ")
    return b'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + ET.tostring(root, encoding="utf-8")


def _resolve_audio_file(raw_path: Optional[str]) -> Optional[Path]:
    if not raw_path:
        return None
    p = Path(raw_path)
    if not p.is_absolute():
        p = WORKSPACE_ROOT / p
    return p if p.exists() and p.is_file() else None


def export_dawproject(
    project: ProjectState,
    output_path: Path | str,
    rendered_track_stems: Optional[Dict[str, Path]] = None,
) -> Path:
    """
    Export project as an open-standard `.dawproject` v1.0 archive
    readable by Cubase 14, Studio One 6/7, Bitwig Studio 5, and REAPER.
    """
    out_path = Path(output_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tr = project.transport
    total_beats = compute_project_total_beats(project)

    # --- metadata.xml ---
    meta = ET.Element("MetaData")
    ET.SubElement(meta, "Title").text = project.name
    ET.SubElement(meta, "Artist").text = "Virgo DAW Producer"
    ET.SubElement(meta, "Genre").text = project.genre
    ET.SubElement(meta, "Comment").text = (
        f"Created in Virgo DAW · {tr.bpm} BPM · {tr.time_signature_num}/{tr.time_signature_den} · "
        f"{tr.key} {tr.scale} · Exported {utc_now()}"
    )

    # --- project.xml ---
    proj_el = ET.Element("Project", {"version": "1.0"})
    ET.SubElement(proj_el, "Application", {"name": "Virgo DAW", "version": "1.0.0"})

    transport_el = ET.SubElement(proj_el, "Transport")
    ET.SubElement(transport_el, "Tempo", {"id": "tempo_main", "value": f"{tr.bpm:.3f}", "unit": "bpm"})
    ET.SubElement(
        transport_el,
        "TimeSignature",
        {
            "id": "ts_main",
            "numerator": str(tr.time_signature_num),
            "denominator": str(tr.time_signature_den),
        },
    )

    structure_el = ET.SubElement(proj_el, "Structure")
    master_ch_id = "ch_master"
    master_trk = ET.SubElement(
        structure_el,
        "Track",
        {"id": "trk_master", "name": "Master", "contentType": "audio", "loaded": "true"},
    )
    m_ch = ET.SubElement(
        master_trk,
        "Channel",
        {"id": master_ch_id, "role": "master", "audioChannels": "2", "solo": "false"},
    )
    ET.SubElement(m_ch, "Volume", {"id": "vol_master", "value": f"{tr.master_volume:.4f}", "unit": "linear"})
    ET.SubElement(m_ch, "Pan", {"id": "pan_master", "value": "0.5000", "unit": "normalized"})
    ET.SubElement(m_ch, "Mute", {"id": "mute_master", "value": "false"})

    arrangement_el = ET.SubElement(proj_el, "Arrangement", {"id": "arr_main"})
    arr_lanes_el = ET.SubElement(arrangement_el, "Lanes", {"timeUnit": "beats"})

    embedded_audio: List[Tuple[str, Path]] = []

    for idx, trk in enumerate(project.tracks):
        is_audio = trk.type == "audio" or trk.instrument.engine == "audio"
        stem_path = rendered_track_stems.get(trk.id) if rendered_track_stems else None
        content_type = "audio" if is_audio else ("notes audio" if stem_path else "notes")
        ch_id = f"ch_{trk.id}"
        t_el = ET.SubElement(
            structure_el,
            "Track",
            {
                "id": trk.id,
                "name": trk.name,
                "color": trk.color,
                "contentType": content_type,
                "loaded": "true",
            },
        )
        ch_el = ET.SubElement(
            t_el,
            "Channel",
            {
                "id": ch_id,
                "role": "regular",
                "audioChannels": "2",
                "destination": master_ch_id,
                "solo": "true" if trk.solo else "false",
            },
        )
        vol_param_id = f"vol_{trk.id}"
        pan_param_id = f"pan_{trk.id}"
        ET.SubElement(ch_el, "Volume", {"id": vol_param_id, "value": f"{trk.volume:.4f}", "unit": "linear"})
        ET.SubElement(
            ch_el,
            "Pan",
            {"id": pan_param_id, "value": f"{(trk.pan + 1.0) * 0.5:.4f}", "unit": "normalized"},
        )
        ET.SubElement(ch_el, "Mute", {"id": f"mute_{trk.id}", "value": "true" if trk.mute else "false"})

        # Track Lanes in Arrangement
        lane_el = ET.SubElement(arr_lanes_el, "Lanes", {"track": trk.id})
        clips_el = ET.SubElement(lane_el, "Clips")

        if is_audio:
            for c_i, clip in enumerate(trk.clips):
                src_p = _resolve_audio_file(
                    clip.processed_audio_path if (clip.use_processed and clip.processed_audio_path) else clip.raw_audio_path
                )
                if src_p is None:
                    continue
                arc_name = f"audio/{idx+1:02d}_{_safe_filename(trk.name)}_{c_i+1}{src_p.suffix.lower()}"
                embedded_audio.append((arc_name, src_p))
                info = sf.info(str(src_p))
                clip_el = ET.SubElement(
                    clips_el,
                    "Clip",
                    {
                        "name": clip.name,
                        "time": f"{clip.start_beat:.4f}",
                        "duration": f"{clip.duration_beats:.4f}",
                        "playStart": f"{clip.offset_beats:.4f}",
                    },
                )
                aud_el = ET.SubElement(
                    clip_el,
                    "Audio",
                    {
                        "sampleRate": str(info.samplerate),
                        "channels": str(info.channels),
                        "duration": f"{info.duration:.4f}",
                    },
                )
                ET.SubElement(aud_el, "File", {"path": arc_name})
        else:
            # Export MIDI clips (plus expanded drum step sequencer if no clips)
            midi_clips = [c for c in trk.clips if c.type == "midi"]
            if midi_clips:
                for clip in midi_clips:
                    clip_el = ET.SubElement(
                        clips_el,
                        "Clip",
                        {
                            "name": clip.name,
                            "time": f"{clip.start_beat:.4f}",
                            "duration": f"{clip.duration_beats:.4f}",
                        },
                    )
                    notes_el = ET.SubElement(clip_el, "Notes")
                    for n in clip.notes:
                        ET.SubElement(
                            notes_el,
                            "Note",
                            {
                                "time": f"{n.start_beat:.4f}",
                                "duration": f"{n.duration_beat:.4f}",
                                "channel": "9" if trk.type == "drums" else "0",
                                "key": str(n.pitch),
                                "vel": f"{n.velocity / 127.0:.4f}",
                                "rel": "0.5000",
                            },
                        )
            else:
                step_notes = _collect_track_midi_events(trk, total_beats)
                if step_notes:
                    clip_el = ET.SubElement(
                        clips_el,
                        "Clip",
                        {
                            "name": f"{trk.name} Pattern",
                            "time": "0.0000",
                            "duration": f"{total_beats:.4f}",
                        },
                    )
                    notes_el = ET.SubElement(clip_el, "Notes")
                    for n in step_notes:
                        ET.SubElement(
                            notes_el,
                            "Note",
                            {
                                "time": f"{n['start_beat']:.4f}",
                                "duration": f"{n['duration_beat']:.4f}",
                                "channel": "9",
                                "key": str(n["pitch"]),
                                "vel": f"{n['velocity'] / 127.0:.4f}",
                                "rel": "0.5000",
                            },
                        )

            # Optionally embed rendered 24-bit reference audio stem alongside MIDI inside .dawproject!
            if stem_path and stem_path.exists():
                arc_name = f"audio/{idx+1:02d}_{_safe_filename(trk.name)}_stem.wav"
                embedded_audio.append((arc_name, stem_path))

        # Export Volume & Pan Automation curves
        for lane in trk.automation:
            if not lane.enabled or not lane.points or lane.target not in ("volume", "pan"):
                continue
            target_param = vol_param_id if lane.target == "volume" else pan_param_id
            pts_el = ET.SubElement(lane_el, "Points", {"unit": "linear" if lane.target == "volume" else "normalized"})
            ET.SubElement(pts_el, "Target", {"parameter": target_param})
            for pt in sorted(lane.points, key=lambda x: x.beat):
                val = pt.value * 1.5 if lane.target == "volume" else pt.value
                ET.SubElement(pts_el, "RealPoint", {"time": f"{pt.beat:.4f}", "value": f"{val:.4f}"})

    with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("metadata.xml", _xml_bytes(meta))
        zf.writestr("project.xml", _xml_bytes(proj_el))
        for arc_name, src_file in embedded_audio:
            zf.write(src_file, arcname=arc_name)

    return out_path


# ===========================================================================
# 3. SELF-CONTAINED .VIRGODAW VERIFICATION ARCHIVE (Distinct Virgo DAW Format!)
# ===========================================================================

def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def export_daw_package(
    project: ProjectState,
    output_dir: Path,
    fmt: str = "all",  # "dawproject" | "mid" | "virgodaw" | "all"
    include_stems: bool = True,
    export_name: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Export raw verifiable DAW project files:
      - `.dawproject` (open universal Cubase / Studio One / Bitwig / REAPER format)
      - `.mid`        (Standard Multi-Track MIDI Type 1 for FL Studio / Ableton / Logic / Pro Tools)
      - `.virgodaw`   (self-contained Virgo DAW bundle with raw project.json, .dawproject, .mid,
                       embedded audio clips, optional 24-bit stems & master, and SHA-256 manifest)
    """
    output_dir.mkdir(parents=True, exist_ok=True)
    slug = _safe_filename(export_name.strip() if (export_name and export_name.strip()) else project.name)
    fmt = fmt.lower().strip()
    if fmt in ("vdaw", "vrgo", "virdaw"):
        fmt = "virgodaw"

    files_written: Dict[str, str] = {}
    temp_stems_dir = output_dir / f"_{slug}_tmp_stems"
    track_stem_paths: Dict[str, Path] = {}
    master_wav_path: Optional[Path] = None

    try:
        # Render 24-bit synchronized track stems & master once if requested for dawproject / virgodaw
        if include_stems and fmt in ("dawproject", "virgodaw", "all"):
            temp_stems_dir.mkdir(parents=True, exist_ok=True)
            rendered = render_project(project, start_beat=0.0, end_beat=None, target_lufs=-15.0)
            sr = rendered["sample_rate"]
            master_wav_path = temp_stems_dir / f"{slug}_master_24bit.wav"
            sf.write(str(master_wav_path), rendered["master"], sr, subtype="PCM_24")

            for trk in project.tracks:
                stem_key = f"{trk.name}_{trk.id}"
                buf = rendered["track_stems"].get(stem_key)
                if buf is not None and float(abs(buf).max()) > 1e-6:
                    sp = temp_stems_dir / f"{_safe_filename(trk.name)}_{trk.id}.wav"
                    sf.write(str(sp), buf, sr, subtype="PCM_24")
                    track_stem_paths[trk.id] = sp

        # 1. Multi-track MIDI (.mid) — stage inside temp dir if user only requested `.virgodaw`
        stage_dir = temp_stems_dir if fmt == "virgodaw" else output_dir
        stage_dir.mkdir(parents=True, exist_ok=True)
        mid_path = stage_dir / f"{slug}.mid"
        if fmt in ("mid", "virgodaw", "all"):
            export_midi_file(project, mid_path)
            if fmt in ("mid", "all"):
                files_written["midi_path"] = str(mid_path)

        # 2. Universal .dawproject
        dp_path = stage_dir / f"{slug}.dawproject"
        if fmt in ("dawproject", "virgodaw", "all"):
            export_dawproject(project, dp_path, rendered_track_stems=track_stem_paths if include_stems else None)
            if fmt in ("dawproject", "all"):
                files_written["dawproject_path"] = str(dp_path)

        # 3. Self-contained .virgodaw bundle (distinct Virgo DAW extension with custom icon!)
        if fmt in ("virgodaw", "all"):
            virgodaw_path = output_dir / f"{slug}.virgodaw"
            portable_proj = copy.deepcopy(project.model_dump())
            bundle_audio: List[Tuple[str, Path]] = []

            # Rewrite clip audio paths inside portable project.json to archive-relative `audio/...`
            for trk_d in portable_proj.get("tracks", []):
                for c_d in trk_d.get("clips", []):
                    for field in ("raw_audio_path", "processed_audio_path"):
                        src_p = _resolve_audio_file(c_d.get(field))
                        if src_p is not None:
                            arc = f"audio/{trk_d['id']}_{src_p.name}"
                            c_d[field] = arc
                            bundle_audio.append((arc, src_p))

            proj_json_bytes = json.dumps(portable_proj, indent=2).encode("utf-8")
            checksums: Dict[str, str] = {
                "project.json": _sha256_bytes(proj_json_bytes),
                f"{slug}.mid": _sha256_file(mid_path),
                f"{slug}.dawproject": _sha256_file(dp_path),
            }

            with zipfile.ZipFile(virgodaw_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
                zf.writestr("project.json", proj_json_bytes)
                zf.write(mid_path, arcname=f"{slug}.mid")
                zf.write(dp_path, arcname=f"{slug}.dawproject")

                seen_arc = set()
                for arc, src_p in bundle_audio:
                    if arc not in seen_arc:
                        seen_arc.add(arc)
                        zf.write(src_p, arcname=arc)
                        checksums[arc] = _sha256_file(src_p)

                if include_stems:
                    if master_wav_path and master_wav_path.exists():
                        arc_m = f"stems/{master_wav_path.name}"
                        zf.write(master_wav_path, arcname=arc_m)
                        checksums[arc_m] = _sha256_file(master_wav_path)
                    for idx, trk in enumerate(project.tracks):
                        sp = track_stem_paths.get(trk.id)
                        if sp and sp.exists():
                            arc_s = f"stems/{idx+1:02d}_{_safe_filename(trk.name)}.wav"
                            zf.write(sp, arcname=arc_s)
                            checksums[arc_s] = _sha256_file(sp)

                manifest = {
                    "format": "virgo-daw-bundle",
                    "extension": ".virgodaw",
                    "schema_version": "1.0",
                    "exported_at": utc_now(),
                    "application": "Virgo DAW 1.0",
                    "project_name": project.name,
                    "genre": project.genre,
                    "bpm": project.transport.bpm,
                    "time_signature": f"{project.transport.time_signature_num}/{project.transport.time_signature_den}",
                    "key": f"{project.transport.key} {project.transport.scale}",
                    "track_count": len(project.tracks),
                    "total_midi_notes": sum(len(c.notes) for t in project.tracks for c in t.clips),
                    "includes_stems": include_stems,
                    "sha256": checksums,
                }
                zf.writestr("manifest.json", json.dumps(manifest, indent=2).encode("utf-8"))

            files_written["virgodaw_path"] = str(virgodaw_path)

    finally:
        if temp_stems_dir.exists():
            shutil.rmtree(temp_stems_dir, ignore_errors=True)

    return {
        "format": fmt,
        "include_stems": include_stems,
        "output_dir": str(output_dir),
        **files_written,
    }
