from __future__ import annotations

import random
from pathlib import Path
from typing import Dict, List, Optional

import numpy as np
import soundfile as sf
from scipy import signal

from config import KITS_DIR, SAMPLE_RATE, USER_SAMPLES_DIR, WORKSPACE_ROOT
from models import StepSequencerData


def load_wav_stereo(path: Path | str, target_sr: int = SAMPLE_RATE) -> np.ndarray:
    p = Path(path)
    if not p.is_absolute():
        p = WORKSPACE_ROOT / p
    if not p.exists():
        return np.zeros((0, 2), dtype=np.float32)
    audio, sr = sf.read(str(p), dtype="float32", always_2d=True)
    if audio.shape[1] == 1:
        audio = np.repeat(audio, 2, axis=1)
    elif audio.shape[1] > 2:
        audio = audio[:, :2]
    if sr != target_sr and len(audio) > 0:
        n_new = max(1, int(round(len(audio) * target_sr / sr)))
        audio = signal.resample(audio, n_new, axis=0).astype(np.float32)
    return audio.astype(np.float32)


def resolve_kit_sample(kit_name: str, sample_key: str) -> Optional[Path]:
    for base in (USER_SAMPLES_DIR / kit_name, KITS_DIR / kit_name, KITS_DIR / "synthpop_80s"):
        cand = base / f"{sample_key}.wav"
        if cand.exists():
            return cand
    return None


MIDI_NOTE_TO_DRUM_KEY: Dict[int, str] = {
    35: "kick",
    36: "kick",
    37: "clap",
    38: "snare",
    39: "clap",
    40: "snare",
    41: "tom",
    42: "chh",
    43: "tom",
    44: "chh",
    45: "tom",
    46: "ohh",
    47: "tom",
    48: "perc",
    49: "crash",
    50: "perc",
    51: "crash",
    56: "perc",
}


def render_drum_track(
    kit_name: str,
    notes: List[Dict[str, object]],
    step_seq: Optional[StepSequencerData],
    total_samples: int,
    bpm: float,
    total_beats: float,
    sample_rate: int = SAMPLE_RATE,
) -> np.ndarray:
    """Render Drum Machine notes and/or Step Sequencer grid into stereo float32 (N, 2)."""
    out = np.zeros((total_samples, 2), dtype=np.float32)
    cache: Dict[str, np.ndarray] = {}

    def get_sample(key: str) -> np.ndarray:
        if key not in cache:
            p = resolve_kit_sample(kit_name, key)
            cache[key] = load_wav_stereo(p, sample_rate) if p else np.zeros((0, 2), dtype=np.float32)
        return cache[key]

    sec_per_beat = 60.0 / max(20.0, bpm)
    events: List[tuple[float, str, float]] = []

    # 1. Explicit MIDI drum notes
    for n in notes:
        pitch = int(n["pitch"])
        key = MIDI_NOTE_TO_DRUM_KEY.get(pitch, "perc")
        vel = int(n.get("velocity", 105)) / 127.0
        events.append((float(n["start_beat"]), key, vel))

    # 2. Step Sequencer pattern (repeats across the song if clips don't replace it, or loops cleanly)
    if step_seq and step_seq.lanes:
        step_beats = 0.25  # 16th-note step
        pat_len = max(1, step_seq.length)
        pat_beats = pat_len * step_beats
        rng = random.Random(2026)  # deterministic per render for consistent probability
        rep = 0
        while rep * pat_beats < total_beats - 1e-6:
            base_b = rep * pat_beats
            for lane in step_seq.lanes:
                for idx in range(min(pat_len, len(lane.steps))):
                    if not lane.steps[idx]:
                        continue
                    prob = lane.probabilities[idx] if idx < len(lane.probabilities) else 1.0
                    if prob < 0.999 and rng.random() > prob:
                        continue
                    swing_off = (step_seq.swing * 0.5 * step_beats) if (idx % 2 == 1) else 0.0
                    b = base_b + idx * step_beats + swing_off
                    if b < total_beats:
                        vel = (lane.velocities[idx] if idx < len(lane.velocities) else 105) / 127.0
                        events.append((b, lane.sample_key, vel))
            rep += 1

    # Mix samples onto timeline with clean multi-hit headroom
    for beat, key, vel in events:
        wav = get_sample(key)
        if len(wav) == 0:
            continue
        start_idx = int(round(beat * sec_per_beat * sample_rate))
        if start_idx < 0 or start_idx >= total_samples:
            continue
        end_idx = min(total_samples, start_idx + len(wav))
        seg = wav[: end_idx - start_idx] * float(vel ** 1.15) * 0.52
        out[start_idx:end_idx] += seg

    # Transparent drum-bus soft ceiling so layered hits never digitally clip
    pk = float(np.max(np.abs(out)))
    if pk > 0.92:
        out = (np.tanh(out * 1.15) * 0.92).astype(np.float32)

    return out


def render_chromatic_sampler(
    sample_path: Optional[str],
    root_note: int,
    notes: List[Dict[str, object]],
    total_samples: int,
    bpm: float,
    sample_rate: int = SAMPLE_RATE,
) -> np.ndarray:
    """Chromatic WAV sampler: plays a user .wav pitched across MIDI notes."""
    out = np.zeros((total_samples, 2), dtype=np.float32)
    if not sample_path or not notes:
        return out
    wav = load_wav_stereo(sample_path, sample_rate)
    if len(wav) < 8:
        return out

    sec_per_beat = 60.0 / max(20.0, bpm)
    for n in notes:
        pitch = int(n["pitch"])
        vel = int(n.get("velocity", 100)) / 127.0
        start_s = float(n["start_beat"]) * sec_per_beat
        dur_s = max(0.04, float(n["duration_beat"]) * sec_per_beat)
        start_idx = int(round(start_s * sample_rate))
        if start_idx >= total_samples:
            continue

        ratio = 2.0 ** ((pitch - root_note) / 12.0)
        hold_n = int(round(dur_s * sample_rate))
        rel_n = int(round(0.18 * sample_rate))
        note_len = min(total_samples - start_idx, hold_n + rel_n)
        pos = np.arange(note_len, dtype=np.float64) * ratio
        valid = pos < (len(wav) - 1)
        pos = np.clip(pos, 0.0, len(wav) - 1.0001)
        i0 = pos.astype(np.int64)
        frac = (pos - i0).astype(np.float32)[:, None]
        i1 = np.minimum(i0 + 1, len(wav) - 1)
        seg = (wav[i0] * (1.0 - frac) + wav[i1] * frac) * valid[:, None].astype(np.float32)

        # Fade release
        env = np.ones(note_len, dtype=np.float32)
        if hold_n < note_len:
            env[hold_n:] = np.linspace(1.0, 0.0, note_len - hold_n, dtype=np.float32)
        out[start_idx : start_idx + note_len] += seg * env[:, None] * float(vel * 0.85)
    return out
