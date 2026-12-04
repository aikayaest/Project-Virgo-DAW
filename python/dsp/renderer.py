from __future__ import annotations

import math
import shutil
import subprocess
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import pyloudnorm as pyln
import soundfile as sf

from config import DEFAULT_SF2_PATH, SAMPLE_RATE, WORKSPACE_ROOT
from dsp.fx_engine import apply_fx_chain, fx_delay, fx_limiter, fx_reverb
from dsp.mix_analyzer import analyze_mix
from dsp.sampler_engine import load_wav_stereo, render_chromatic_sampler, render_drum_track
from dsp.sf2_engine import SF2SoundFont
from dsp.synth_engine import render_synth_notes
from models import AutomationLane, ProjectState, Track

_SF2_CACHE: Dict[str, SF2SoundFont] = {}


def _get_sf2(sf2_path: Optional[str]) -> Optional[SF2SoundFont]:
    p = Path(sf2_path) if sf2_path else DEFAULT_SF2_PATH
    if not p.is_absolute():
        p = WORKSPACE_ROOT / p
    if not p.exists():
        p = DEFAULT_SF2_PATH
    if not p.exists():
        return None
    key = str(p.resolve())
    if key not in _SF2_CACHE:
        _SF2_CACHE[key] = SF2SoundFont(p)
    return _SF2_CACHE[key]


def _eval_automation(
    lanes: List[AutomationLane],
    target: str,
    total_samples: int,
    bpm: float,
    default_val: float,
    sample_rate: int = SAMPLE_RATE,
) -> Optional[np.ndarray]:
    lane = next((l for l in lanes if l.target == target and l.enabled and len(l.points) > 0), None)
    if lane is None:
        return None
    pts = sorted(lane.points, key=lambda p: p.beat)
    sec_per_beat = 60.0 / max(20.0, bpm)
    xs = np.array([p.beat * sec_per_beat * sample_rate for p in pts], dtype=np.float64)
    ys = np.array([p.value for p in pts], dtype=np.float64)
    sample_x = np.arange(total_samples, dtype=np.float64)
    return np.interp(sample_x, xs, ys, left=ys[0], right=ys[-1]).astype(np.float32)


def _render_audio_clips(
    track: Track,
    total_samples: int,
    bpm: float,
    sample_rate: int = SAMPLE_RATE,
) -> np.ndarray:
    out = np.zeros((total_samples, 2), dtype=np.float32)
    sec_per_beat = 60.0 / max(20.0, bpm)

    for clip in track.clips:
        if clip.type != "audio" or getattr(clip, "muted", False):
            continue
        chosen = (
            clip.processed_audio_path
            if (clip.use_processed and clip.processed_audio_path)
            else clip.raw_audio_path
        )
        if not chosen:
            continue
        wav = load_wav_stereo(chosen, sample_rate)
        if len(wav) == 0:
            continue

        # Reverse audio if toggled
        if getattr(clip, "reversed", False):
            wav = wav[::-1].copy()

        # Playback speed (0.25x - 4.0x)
        rate = float(getattr(clip, "playback_rate", 1.0) or 1.0)
        if abs(rate - 1.0) > 0.01:
            rate = max(0.25, min(4.0, rate))
            new_n = max(16, int(round(len(wav) / rate)))
            idx = np.linspace(0, len(wav) - 1, new_n, dtype=np.float64)
            i0 = np.floor(idx).astype(np.int64)
            i1 = np.minimum(len(wav) - 1, i0 + 1)
            frac = (idx - i0)[:, None].astype(np.float32)
            wav = (wav[i0] * (1.0 - frac) + wav[i1] * frac).astype(np.float32)

        offset_n = int(round(clip.offset_beats * sec_per_beat * sample_rate))
        if offset_n < len(wav):
            wav = wav[offset_n:]
        else:
            continue

        max_clip_n = int(round(clip.duration_beats * sec_per_beat * sample_rate))
        wav = wav[: min(len(wav), max(1, max_clip_n))]

        # Clip fade-in / fade-out
        fi = min(len(wav) // 2, int(round(clip.fade_in_beats * sec_per_beat * sample_rate)))
        fo = min(len(wav) // 2, int(round(clip.fade_out_beats * sec_per_beat * sample_rate)))
        if fi > 1:
            wav[:fi] *= np.linspace(0.0, 1.0, fi, dtype=np.float32)[:, None]
        if fo > 1:
            wav[-fo:] *= np.linspace(1.0, 0.0, fo, dtype=np.float32)[:, None]

        start_idx = int(round(clip.start_beat * sec_per_beat * sample_rate))
        if start_idx >= total_samples:
            continue
        end_idx = min(total_samples, start_idx + len(wav))
        out[start_idx:end_idx] += wav[: end_idx - start_idx] * float(clip.gain)

    return out


def _collect_track_midi_notes(track: Track) -> List[Dict[str, object]]:
    all_notes: List[Dict[str, object]] = []
    for clip in track.clips:
        if clip.type != "midi" or getattr(clip, "muted", False):
            continue
        clip_gain = max(0.0, min(2.0, float(getattr(clip, "gain", 1.0) or 1.0)))
        fade_in = max(0.0, float(getattr(clip, "fade_in_beats", 0.0) or 0.0))
        fade_out = max(0.0, float(getattr(clip, "fade_out_beats", 0.0) or 0.0))
        for n in clip.notes:
            abs_start = clip.start_beat + n.start_beat
            if n.start_beat < clip.duration_beats:
                dur = min(n.duration_beat, max(0.05, clip.duration_beats - n.start_beat))
                scale = clip_gain
                if fade_in > 0.01 and n.start_beat < fade_in:
                    scale *= max(0.12, n.start_beat / fade_in)
                if fade_out > 0.01 and n.start_beat > clip.duration_beats - fade_out:
                    scale *= max(0.12, (clip.duration_beats - n.start_beat) / fade_out)
                vel = max(1, min(127, int(round(n.velocity * scale))))
                all_notes.append(
                    {
                        "pitch": n.pitch,
                        "start_beat": abs_start,
                        "duration_beat": dur,
                        "velocity": vel,
                    }
                )
    return all_notes


def render_track_audio(
    track: Track,
    bpm: float,
    total_samples: int,
    total_beats: float,
    sample_rate: int = SAMPLE_RATE,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """
    Render a single track post-insert-FX and post-fader/pan, plus its Reverb & Delay send taps.
    Returns (track_post_fader, rev_send_tap, del_send_tap).
    """
    notes = _collect_track_midi_notes(track)
    inst = track.instrument

    if track.type == "audio" or inst.engine == "audio":
        raw = _render_audio_clips(track, total_samples, bpm, sample_rate)
    elif track.type == "drums" or inst.engine == "drums":
        raw = render_drum_track(
            inst.drum_kit,
            notes,
            track.step_sequencer,
            total_samples,
            bpm,
            total_beats,
            sample_rate,
        )
    elif inst.engine == "sampler":
        raw = render_chromatic_sampler(
            inst.sample_path,
            inst.sample_root_note,
            notes,
            total_samples,
            bpm,
            sample_rate,
        )
    elif track.type == "sf2" or inst.engine == "sf2":
        sf2 = _get_sf2(inst.sf2_path)
        if sf2 is not None:
            raw = sf2.render_notes(
                notes, inst.sf2_bank, inst.sf2_program, total_samples, bpm, sample_rate
            )
        else:
            raw = render_synth_notes(notes, inst.synth, total_samples, bpm, sample_rate)
    else:
        cutoff_auto = _eval_automation(
            track.automation, "filter_cutoff", total_samples, bpm, 0.5, sample_rate
        )
        raw = render_synth_notes(
            notes, inst.synth, total_samples, bpm, sample_rate, cutoff_automation=cutoff_auto
        )

    # Apply track Insert FX chain
    if track.fx:
        raw = apply_fx_chain(raw, track.fx, bpm=bpm, sr=sample_rate)

    # Apply volume & pan (static or automated)
    vol_auto = _eval_automation(
        track.automation, "volume", total_samples, bpm, track.volume, sample_rate
    )
    if vol_auto is not None:
        gain = (vol_auto * 1.5)[:, None]
    else:
        gain = np.full((total_samples, 1), track.volume, dtype=np.float32)

    pan_auto = _eval_automation(
        track.automation, "pan", total_samples, bpm, (track.pan + 1.0) * 0.5, sample_rate
    )
    if pan_auto is not None:
        pan_rad = (np.clip(pan_auto, 0.0, 1.0) * 0.5 * math.pi).astype(np.float32)
        gl = np.cos(pan_rad) * math.sqrt(2.0)
        gr = np.sin(pan_rad) * math.sqrt(2.0)
    else:
        pan_rad = (max(-1.0, min(1.0, track.pan)) + 1.0) * 0.25 * math.pi
        gl = math.cos(pan_rad) * math.sqrt(2.0)
        gr = math.sin(pan_rad) * math.sqrt(2.0)

    post = np.empty_like(raw)
    post[:, 0] = raw[:, 0] * gain[:, 0] * gl
    post[:, 1] = raw[:, 1] * gain[:, 0] * gr

    # Send taps
    rev_auto = _eval_automation(
        track.automation, "reverb_send", total_samples, bpm, track.send_reverb, sample_rate
    )
    del_auto = _eval_automation(
        track.automation, "delay_send", total_samples, bpm, track.send_delay, sample_rate
    )
    rev_tap = post * (rev_auto[:, None] if rev_auto is not None else track.send_reverb)
    del_tap = post * (del_auto[:, None] if del_auto is not None else track.send_delay)
    return post.astype(np.float32), rev_tap.astype(np.float32), del_tap.astype(np.float32)


def compute_project_total_beats(project: ProjectState) -> float:
    bpb = float(project.transport.time_signature_num)
    max_beat = 0.0
    for t in project.tracks:
        for c in t.clips:
            max_beat = max(max_beat, c.start_beat + c.duration_beats)
        if t.step_sequencer and any(any(l.steps) for l in t.step_sequencer.lanes):
            max_beat = max(max_beat, max(16.0, project.transport.loop_end_beat))
    if max_beat < 4.0:
        max_beat = max(16.0, project.transport.loop_end_beat, bpb * 4.0)
    return float(max_beat)


def render_project(
    project: ProjectState,
    start_beat: float = 0.0,
    end_beat: Optional[float] = None,
    tail_seconds: float = 1.6,
    target_lufs: Optional[float] = None,
    sample_rate: int = SAMPLE_RATE,
) -> Dict[str, Any]:
    """
    Render complete multi-track project offline.
    Returns dict with `master`, `track_stems`, `bus_stems`, `analysis`, `sample_rate`.
    """
    bpm = project.transport.bpm
    sec_per_beat = 60.0 / max(20.0, bpm)
    song_beats = compute_project_total_beats(project)
    eff_end_beat = end_beat if (end_beat is not None and end_beat > start_beat) else song_beats

    total_seconds = eff_end_beat * sec_per_beat + tail_seconds
    total_samples = max(sample_rate // 2, int(round(total_seconds * sample_rate)))

    any_solo = any(t.solo for t in project.tracks)

    master = np.zeros((total_samples, 2), dtype=np.float32)
    rev_bus_in = np.zeros((total_samples, 2), dtype=np.float32)
    del_bus_in = np.zeros((total_samples, 2), dtype=np.float32)

    track_stems: Dict[str, np.ndarray] = {}
    bus_stems: Dict[str, np.ndarray] = {
        "drums": np.zeros((total_samples, 2), dtype=np.float32),
        "bass": np.zeros((total_samples, 2), dtype=np.float32),
        "instruments": np.zeros((total_samples, 2), dtype=np.float32),
        "vocals": np.zeros((total_samples, 2), dtype=np.float32),
    }

    for trk in project.tracks:
        is_audible = (not trk.mute) and ((not any_solo) or trk.solo)
        if not is_audible:
            continue
        post, r_tap, d_tap = render_track_audio(
            trk, bpm, total_samples, eff_end_beat, sample_rate
        )
        master += post
        rev_bus_in += r_tap
        del_bus_in += d_tap
        track_stems[f"{trk.name}_{trk.id}"] = post
        bus_key = trk.bus if trk.bus in bus_stems else "instruments"
        bus_stems[bus_key] += post

    # Return FX Buses (100% wet returns summed into master)
    if float(np.max(np.abs(rev_bus_in))) > 1e-6:
        rev_params = dict(project.send_reverb_params)
        rev_params["mix"] = 1.0
        master += fx_reverb(rev_bus_in, rev_params, sample_rate) * 0.65

    if float(np.max(np.abs(del_bus_in))) > 1e-6:
        del_params = dict(project.send_delay_params)
        del_params["mix"] = 1.0
        master += fx_delay(del_bus_in, del_params, bpm=bpm, sr=sample_rate) * 0.6

    # Master Volume + Master FX Chain
    master *= float(project.transport.master_volume)
    if project.master_fx:
        master = apply_fx_chain(master, project.master_fx, bpm=bpm, sr=sample_rate)

    # Slice to requested start_beat..end_beat + tail
    start_idx = max(0, int(round(start_beat * sec_per_beat * sample_rate)))
    if start_idx > 0 and start_idx < len(master):
        master = master[start_idx:]
        track_stems = {k: v[start_idx:] for k, v in track_stems.items()}
        bus_stems = {k: v[start_idx:] for k, v in bus_stems.items()}

    # Optional Target Loudness Normalization (e.g., -14 LUFS or -10 LUFS)
    if target_lufs is not None and float(np.max(np.abs(master))) > 1e-6:
        meter = pyln.Meter(sample_rate)
        try:
            cur_lufs = float(meter.integrated_loudness(master.astype(np.float64)))
            if math.isfinite(cur_lufs) and cur_lufs > -60.0:
                delta_db = max(-18.0, min(18.0, float(target_lufs) - cur_lufs))
                master = master * float(10.0 ** (delta_db / 20.0))
                # Always follow loudness normalization with true-peak safe brickwall limiter
                master = fx_limiter(
                    master, {"ceiling_db": -1.0, "threshold_db": -1.5, "release_ms": 75.0}, sample_rate
                )
        except Exception:
            pass

    # Final safety clamp
    master = np.clip(master, -0.995, 0.995).astype(np.float32)

    analysis = analyze_mix(master, sr=sample_rate, bus_stems=bus_stems)
    return {
        "master": master,
        "track_stems": track_stems,
        "bus_stems": bus_stems,
        "analysis": analysis,
        "sample_rate": sample_rate,
    }


def _safe_filename(name: str) -> str:
    keep = "".join(c if (c.isalnum() or c in "-_ ") else "_" for c in name).strip()
    return keep.replace(" ", "_") or "export"


def export_project_audio(
    project: ProjectState,
    output_dir: Path,
    fmt: str = "wav",
    target_lufs: Optional[float] = -14.0,
    export_stems: str = "none",  # none | tracks | buses | both
    start_beat: float = 0.0,
    end_beat: Optional[float] = None,
    export_name: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Export Master in 24-bit WAV, FLAC, or MP3 (320kbps) + optional synchronized stems.
    """
    output_dir.mkdir(parents=True, exist_ok=True)
    res = render_project(
        project,
        start_beat=start_beat,
        end_beat=end_beat,
        target_lufs=target_lufs,
    )
    master = res["master"]
    sr = res["sample_rate"]
    has_custom_name = bool(export_name and export_name.strip())
    base = _safe_filename(export_name.strip() if has_custom_name else project.name)
    master_stem = base if has_custom_name else f"{base}_master"
    fmt_clean = fmt.lower().strip().lstrip(".")

    wav_master_path = output_dir / f"{master_stem}.wav"
    if fmt_clean == "wav":
        sf.write(str(wav_master_path), master, sr, subtype="PCM_24")
        master_path = wav_master_path
    elif fmt_clean == "flac":
        flac_path = output_dir / f"{master_stem}.flac"
        sf.write(str(flac_path), master, sr, subtype="PCM_24", format="FLAC")
        master_path = flac_path
    elif fmt_clean == "mp3":
        # Write lossless intermediate WAV then encode 320kbps MP3 via FFmpeg
        tmp_wav = output_dir / f"._{base}_tmp.wav"
        mp3_path = output_dir / f"{master_stem}.mp3"
        sf.write(str(tmp_wav), master, sr, subtype="PCM_24")
        ffmpeg = shutil.which("ffmpeg")
        if not ffmpeg:
            raise RuntimeError("FFmpeg not found on PATH; cannot encode 320kbps MP3.")
        cmd = [
            ffmpeg,
            "-y",
            "-i",
            str(tmp_wav),
            "-codec:a",
            "libmp3lame",
            "-b:a",
            "320k",
            "-ar",
            str(sr),
            str(mp3_path),
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
        tmp_wav.unlink(missing_ok=True)
        if proc.returncode != 0:
            raise RuntimeError(f"FFmpeg MP3 export failed: {proc.stderr[:400]}")
        master_path = mp3_path
    else:
        raise ValueError(f"Unsupported export format: {fmt}")

    stem_files: List[str] = []
    if export_stems in ("tracks", "both"):
        stems_dir = output_dir / f"{base}_stems_tracks"
        stems_dir.mkdir(parents=True, exist_ok=True)
        for label, audio in res["track_stems"].items():
            if float(np.max(np.abs(audio))) < 1e-6:
                continue
            sp = stems_dir / f"{_safe_filename(label)}.wav"
            sf.write(str(sp), np.clip(audio, -0.995, 0.995), sr, subtype="PCM_24")
            stem_files.append(str(sp))

    if export_stems in ("buses", "both"):
        bus_dir = output_dir / f"{base}_stems_buses"
        bus_dir.mkdir(parents=True, exist_ok=True)
        for bus_name, audio in res["bus_stems"].items():
            if float(np.max(np.abs(audio))) < 1e-6:
                continue
            sp = bus_dir / f"{base}_{bus_name}_bus.wav"
            sf.write(str(sp), np.clip(audio, -0.995, 0.995), sr, subtype="PCM_24")
            stem_files.append(str(sp))

    return {
        "master_path": str(master_path),
        "format": fmt_clean,
        "stems": stem_files,
        "analysis": res["analysis"],
    }
