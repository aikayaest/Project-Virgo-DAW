from __future__ import annotations

import random
from typing import Dict, List, Optional, Tuple

NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
FLAT_TO_SHARP = {
    "DB": "C#",
    "EB": "D#",
    "GB": "F#",
    "AB": "G#",
    "BB": "A#",
}

SCALES: Dict[str, List[int]] = {
    "major": [0, 2, 4, 5, 7, 9, 11],
    "minor": [0, 2, 3, 5, 7, 8, 10],
    "dorian": [0, 2, 3, 5, 7, 9, 10],
    "mixolydian": [0, 2, 4, 5, 7, 9, 10],
    "pentatonic_major": [0, 2, 4, 7, 9],
    "pentatonic_minor": [0, 3, 5, 7, 10],
    "harmonic_minor": [0, 2, 3, 5, 7, 8, 11],
    "melodic_minor": [0, 2, 3, 5, 7, 9, 11],
    "phrygian": [0, 1, 3, 5, 7, 8, 10],
    "lydian": [0, 2, 4, 6, 7, 9, 11],
    "blues": [0, 3, 5, 6, 7, 10],
    "hirajoshi": [0, 2, 3, 7, 8],
    "whole_tone": [0, 2, 4, 6, 8, 10],
    "chromatic": list(range(12)),
}

CHORD_INTERVALS: Dict[str, List[int]] = {
    "maj": [0, 4, 7],
    "min": [0, 3, 7],
    "dim": [0, 3, 6],
    "aug": [0, 4, 8],
    "sus2": [0, 2, 7],
    "sus4": [0, 5, 7],
    "maj7": [0, 4, 7, 11],
    "min7": [0, 3, 7, 10],
    "7": [0, 4, 7, 10],
    "add9": [0, 4, 7, 14],
    "madd9": [0, 3, 7, 14],
    "power": [0, 7, 12],
}

GENRE_PROGRESSIONS: Dict[str, List[str]] = {
    "Folk": ["I", "V", "vi", "IV"],
    "Chill": ["ii7", "V7", "Imaj7", "vi7"],
    "Cinematic": ["i", "VI", "III", "VII"],
    "Synthpop": ["vi", "IV", "I", "V"],
    "Rock": ["I", "bVII", "IV", "I"],
}

ROMAN_MAP: Dict[str, Tuple[int, str]] = {
    "I": (0, "maj"),
    "Imaj7": (0, "maj7"),
    "i": (0, "min"),
    "i7": (0, "min7"),
    "ii": (1, "min"),
    "ii7": (1, "min7"),
    "II": (1, "maj"),
    "III": (2, "maj"),
    "iii": (2, "min"),
    "iii7": (2, "min7"),
    "IV": (3, "maj"),
    "IVmaj7": (3, "maj7"),
    "iv": (3, "min"),
    "V": (4, "maj"),
    "V7": (4, "7"),
    "v": (4, "min"),
    "VI": (5, "maj"),
    "vi": (5, "min"),
    "vi7": (5, "min7"),
    "VII": (6, "maj"),
    "vii": (6, "dim"),
    "bVII": (-2, "maj"),  # special semitone offset
}


def key_to_pitch_class(key: str) -> int:
    k = key.strip().upper().replace("MAJOR", "").replace("MINOR", "").strip()
    if k in FLAT_TO_SHARP:
        k = FLAT_TO_SHARP[k]
    if k in NOTE_NAMES:
        return NOTE_NAMES.index(k)
    return 0


def scale_pitch_classes(key: str, scale: str, custom_notes: Optional[List[int]] = None) -> List[int]:
    if custom_notes:
        return sorted({n % 12 for n in custom_notes})
    root = key_to_pitch_class(key)
    intervals = SCALES.get(scale.lower().replace(" ", "_"), SCALES["major"])
    return sorted({(root + iv) % 12 for iv in intervals})


def snap_midi_to_scale(
    midi_pitch: float,
    key: str,
    scale: str,
    custom_notes: Optional[List[int]] = None,
) -> float:
    allowed = scale_pitch_classes(key, scale, custom_notes)
    base_oct = int(midi_pitch // 12)
    candidates: List[float] = []
    for oct_shift in (-1, 0, 1):
        for pc in allowed:
            candidates.append(float((base_oct + oct_shift) * 12 + pc))
    return min(candidates, key=lambda c: abs(c - midi_pitch))


def midi_to_hz(midi_note: float) -> float:
    return 440.0 * (2.0 ** ((midi_note - 69.0) / 12.0))


def hz_to_midi(hz: float) -> float:
    import math
    if hz <= 1e-6:
        return 0.0
    return 69.0 + 12.0 * math.log2(hz / 440.0)


def diatonic_shift_midi(midi_note: int, degree_delta: int, key: str, scale: str) -> int:
    allowed = scale_pitch_classes(key, scale)
    snapped = int(round(snap_midi_to_scale(float(midi_note), key, scale)))
    # Build sorted scale ladder
    ladder = [octv * 12 + pc for octv in range(0, 11) for pc in allowed]
    idx = min(range(len(ladder)), key=lambda i: abs(ladder[i] - snapped))
    new_idx = max(0, min(len(ladder) - 1, idx + degree_delta))
    return ladder[new_idx]


def build_chord_progression(
    key: str = "C",
    scale: str = "minor",
    progression: Optional[List[str]] = None,
    genre: Optional[str] = None,
    octave: int = 4,
    bars_per_chord: float = 1.0,
    beats_per_bar: float = 4.0,
    voicing: str = "block",
    velocity: int = 92,
) -> List[Dict[str, object]]:
    """Generate MIDI note dicts for a chord progression in block, arpeggio, or strum voicing."""
    if not progression:
        if genre and genre in GENRE_PROGRESSIONS:
            progression = GENRE_PROGRESSIONS[genre]
        else:
            progression = ["i", "VI", "III", "VII"] if "minor" in scale else ["I", "V", "vi", "IV"]

    root_pc = key_to_pitch_class(key)
    scale_intervals = SCALES.get(scale.lower(), SCALES["major"])
    base_midi = (octave + 1) * 12 + root_pc

    notes: List[Dict[str, object]] = []
    chord_dur = bars_per_chord * beats_per_bar

    for idx, symbol in enumerate(progression):
        start = idx * chord_dur
        sym = symbol.strip()
        if sym in ROMAN_MAP:
            deg, quality = ROMAN_MAP[sym]
            if sym == "bVII":
                chord_root = base_midi + 10
            else:
                iv = scale_intervals[deg % len(scale_intervals)]
                chord_root = base_midi + iv
            intervals = CHORD_INTERVALS.get(quality, [0, 4, 7])
        else:
            # Parse letter chord like "Am7", "Fmaj7", "G", "Dm"
            letter = sym[0].upper()
            rest = sym[1:]
            if rest.startswith("#") or rest.startswith("b"):
                letter += rest[0]
                rest = rest[1:]
            chord_root = (octave + 1) * 12 + key_to_pitch_class(letter)
            if rest in ("m", "min"):
                intervals = CHORD_INTERVALS["min"]
            elif rest in ("m7", "min7"):
                intervals = CHORD_INTERVALS["min7"]
            elif rest == "maj7":
                intervals = CHORD_INTERVALS["maj7"]
            elif rest == "7":
                intervals = CHORD_INTERVALS["7"]
            elif rest == "sus2":
                intervals = CHORD_INTERVALS["sus2"]
            elif rest == "sus4":
                intervals = CHORD_INTERVALS["sus4"]
            elif rest == "5":
                intervals = CHORD_INTERVALS["power"]
            else:
                intervals = CHORD_INTERVALS["maj"]

        # Voice lead cleanly into octave range
        pitches = [chord_root + iv for iv in intervals]
        pitches = [p - 12 if p > base_midi + 16 else p for p in pitches]

        if voicing == "arpeggio":
            step = 0.5
            steps = max(1, int(chord_dur / step))
            arp_seq = pitches + list(reversed(pitches[1:-1])) if len(pitches) > 2 else pitches
            for s in range(steps):
                p = arp_seq[s % len(arp_seq)]
                notes.append({
                    "pitch": max(24, min(108, p)),
                    "start_beat": start + s * step,
                    "duration_beat": step * 0.9,
                    "velocity": max(45, min(120, velocity - (s % 2) * 8)),
                })
        elif voicing == "strum":
            for i, p in enumerate(sorted(pitches)):
                offset = i * 0.045
                notes.append({
                    "pitch": max(24, min(108, p)),
                    "start_beat": start + offset,
                    "duration_beat": max(0.25, chord_dur - offset - 0.05),
                    "velocity": max(50, min(122, velocity - i * 3)),
                })
        elif voicing == "pulse":
            step = 0.5
            steps = max(1, int(chord_dur / step))
            for s in range(steps):
                for p in pitches:
                    notes.append({
                        "pitch": max(24, min(108, p)),
                        "start_beat": start + s * step,
                        "duration_beat": 0.35,
                        "velocity": velocity if s % 2 == 0 else max(45, velocity - 18),
                    })
        else:  # block
            for p in pitches:
                notes.append({
                    "pitch": max(24, min(108, p)),
                    "start_beat": start,
                    "duration_beat": max(0.25, chord_dur - 0.05),
                    "velocity": velocity,
                })
    return notes


def humanize_note_dicts(
    notes: List[Dict[str, object]],
    timing_jitter_beats: float = 0.03,
    velocity_jitter: int = 10,
    seed: Optional[int] = None,
) -> List[Dict[str, object]]:
    rng = random.Random(seed)
    out = []
    for n in notes:
        item = dict(n)
        dt = rng.uniform(-timing_jitter_beats, timing_jitter_beats)
        dv = rng.randint(-velocity_jitter, velocity_jitter)
        item["start_beat"] = max(0.0, round(float(item["start_beat"]) + dt, 4))
        item["velocity"] = max(1, min(127, int(item["velocity"]) + dv))
        out.append(item)
    return out
