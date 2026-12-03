from __future__ import annotations

import math
import re
from typing import Dict, List, Tuple

import numpy as np
from scipy import signal

from dsp.voice_backends.base import (
    BaseVoiceBackend,
    SingingNoteEvent,
    VoiceSynthesisOptions,
)
from music_theory import midi_to_hz

# Vocal tract formant presets (F1, F2, F3 Hz) + bandwidths (Hz)
VOWEL_FORMANTS: Dict[str, List[Tuple[float, float, float]]] = {
    "a": [(730.0, 85.0, 1.0), (1120.0, 110.0, 0.78), (2550.0, 160.0, 0.35), (3500.0, 220.0, 0.15)],
    "e": [(520.0, 75.0, 1.0), (1900.0, 120.0, 0.72), (2650.0, 165.0, 0.35), (3600.0, 220.0, 0.15)],
    "i": [(310.0, 65.0, 0.95), (2350.0, 115.0, 0.8), (3050.0, 175.0, 0.42), (3850.0, 230.0, 0.18)],
    "o": [(480.0, 75.0, 1.0), (880.0, 95.0, 0.72), (2480.0, 160.0, 0.28), (3400.0, 210.0, 0.12)],
    "u": [(340.0, 70.0, 0.95), (760.0, 95.0, 0.65), (2380.0, 165.0, 0.25), (3350.0, 210.0, 0.12)],
    "uh": [(600.0, 85.0, 1.0), (1250.0, 115.0, 0.72), (2500.0, 160.0, 0.3), (3500.0, 220.0, 0.14)],
}


def parse_syllable_phonemes(word: str) -> Tuple[str, str, str]:
    """Extract (onset_consonant_class, core_vowel, coda_consonant_class) from an English syllable."""
    w = re.sub(r"[^a-z]", "", word.lower())
    if not w:
        return ("", "a", "")

    # Simple orthographic vowel mapping
    if "ee" in w or "ea" in w:
        vowel = "i"
    elif "oo" in w or "ou" in w:
        vowel = "u"
    elif "ai" in w or "ay" in w or "ey" in w:
        vowel = "e"
    elif "oh" in w or "oa" in w or "ow" in w:
        vowel = "o"
    else:
        vowel = "a"
        for ch in w:
            if ch in ("a", "e", "i", "o", "u"):
                vowel = ch
                break
            if ch == "y":
                vowel = "i"
                break

    onset = ""
    if w[0] in ("s", "f", "h", "z", "v", "c", "x"):
        onset = "fricative"
    elif w[0] in ("p", "t", "k", "b", "d", "g"):
        onset = "plosive"
    elif w[0] in ("m", "n", "l", "r", "w"):
        onset = "nasal"

    coda = ""
    if w[-1] in ("s", "z", "f", "x"):
        coda = "fricative"
    elif w[-1] in ("t", "k", "p", "d"):
        coda = "plosive"
    elif w[-1] in ("m", "n", "l", "r"):
        coda = "nasal"

    return (onset, vowel, coda)


def _resonator(x: np.ndarray, freq: float, bw: float, sr: int) -> np.ndarray:
    """Two-pole Klatt vocal formant resonator."""
    freq = max(80.0, min(sr * 0.44, freq))
    r = math.exp(-math.pi * bw / sr)
    a1 = -2.0 * r * math.cos(2.0 * math.pi * freq / sr)
    a2 = r * r
    b0 = 1.0 - r
    return signal.lfilter([b0], [1.0, a1, a2], x.astype(np.float64)).astype(np.float32)


class FormantSynthBackend(BaseVoiceBackend):
    """Pure-DSP Klatt/Vocaloid phonetic singing synthesizer (zero external deps, 100% offline)."""

    backend_id = "formant_synth"
    display_name = "Formant Vocaloid Synth (Pure DSP)"
    kind = "singing"

    def is_available(self) -> bool:
        return True

    def synthesize_singing(
        self,
        events: List[SingingNoteEvent],
        options: VoiceSynthesisOptions,
        sample_rate: int = 44100,
    ) -> np.ndarray:
        if not events:
            return np.zeros((sample_rate, 2), dtype=np.float32)

        sec_per_beat = 60.0 / max(20.0, options.bpm)
        max_end_s = max(
            (e.start_beat + e.duration_beat) * sec_per_beat for e in events
        ) + 0.4
        total_n = int(round(max_end_s * sample_rate))
        mono = np.zeros(total_n, dtype=np.float32)
        rng = np.random.default_rng(512)
        f_scale = 2.0 ** (options.formant_shift_st / 12.0)

        sorted_ev = sorted(events, key=lambda e: e.start_beat)
        prev_freq: float | None = None

        for ev in sorted_ev:
            start_idx = int(round(ev.start_beat * sec_per_beat * sample_rate))
            dur_s = max(0.06, ev.duration_beat * sec_per_beat)
            n = min(total_n - start_idx, int(round((dur_s + 0.14) * sample_rate)))
            if n <= 16:
                continue

            onset, vowel, coda = parse_syllable_phonemes(ev.lyric)
            t = np.arange(n, dtype=np.float64) / sample_rate
            target_f0 = midi_to_hz(ev.pitch)

            # Expressive vocal portamento from previous note + delayed vibrato onset
            if prev_freq is not None and abs(target_f0 - prev_freq) < target_f0 * 1.2:
                glide = np.exp(-t / 0.038)
                f_curve = target_f0 + (prev_freq - target_f0) * glide
            else:
                f_curve = np.full(n, target_f0, dtype=np.float64)
            prev_freq = target_f0

            vib_env = np.clip((t - 0.12) / 0.25, 0.0, 1.0)
            vib_ratio = 2.0 ** (
                (options.vibrato_depth_cents / 1200.0)
                * vib_env
                * np.sin(2.0 * np.pi * options.vibrato_rate_hz * t)
            )
            f_curve = f_curve * vib_ratio

            # Rich glottal pulse train (bandlimited Rosenberg/saw approximation)
            phase = 2.0 * np.pi * np.cumsum(f_curve) / sample_rate
            glottal = np.zeros(n, dtype=np.float64)
            max_h = min(26, int((sample_rate * 0.42) / max(60.0, target_f0)))
            bright_exp = 1.45 - 0.55 * max(0.0, min(1.0, options.brightness))
            for h in range(1, max_h + 1):
                glottal += (1.0 / (h ** bright_exp)) * np.sin(h * phase)

            # Add vocal breath aspiration
            breath = rng.standard_normal(n).astype(np.float32)
            sos_b = signal.butter(2, [1200.0 / (sample_rate * 0.5), 5500.0 / (sample_rate * 0.5)], btype="band", output="sos")
            breath = signal.sosfilt(sos_b, breath)
            src = (glottal * 0.55 + breath * options.breathiness * 0.35).astype(np.float32)

            # Pass through 4 vowel formants
            formants = VOWEL_FORMANTS.get(vowel, VOWEL_FORMANTS["a"])
            voiced = np.zeros(n, dtype=np.float32)
            for fc, bw, gain in formants:
                voiced += _resonator(src, fc * f_scale, bw, sample_rate) * gain

            # Add consonant articulation (onset + coda)
            cons = np.zeros(n, dtype=np.float32)
            if onset == "fricative":
                c_len = min(n, int(0.055 * sample_rate))
                cn = rng.standard_normal(c_len).astype(np.float32)
                sos_f = signal.butter(2, [3400.0 / (sample_rate * 0.5), 8800.0 / (sample_rate * 0.5)], btype="band", output="sos")
                cons[:c_len] = signal.sosfilt(sos_f, cn) * np.hanning(c_len) * 0.24
            elif onset == "plosive":
                c_len = min(n, int(0.025 * sample_rate))
                cn = rng.standard_normal(c_len).astype(np.float32)
                sos_p = signal.butter(2, [900.0 / (sample_rate * 0.5), 4200.0 / (sample_rate * 0.5)], btype="band", output="sos")
                cons[:c_len] = signal.sosfilt(sos_p, cn) * np.exp(-np.linspace(0, 5, c_len)) * 0.32
            elif onset == "nasal":
                c_len = min(n, int(0.045 * sample_rate))
                cons[:c_len] = _resonator(src[:c_len], 280.0 * f_scale, 70.0, sample_rate) * 0.45

            if coda == "fricative":
                c_len = min(n // 2, int(0.05 * sample_rate))
                c_start = max(0, int(dur_s * sample_rate) - c_len)
                cn = rng.standard_normal(c_len).astype(np.float32)
                sos_f = signal.butter(2, [4000.0 / (sample_rate * 0.5), 9200.0 / (sample_rate * 0.5)], btype="band", output="sos")
                cons[c_start : c_start + c_len] += signal.sosfilt(sos_f, cn) * np.hanning(c_len) * 0.18

            # Natural vocal syllable envelope
            hold_n = min(n, int(round(dur_s * sample_rate)))
            env = np.ones(n, dtype=np.float32)
            att_n = min(hold_n, int((0.045 if onset else 0.028) * sample_rate))
            if att_n > 1:
                env[:att_n] = np.linspace(0.0, 1.0, att_n, dtype=np.float32)
            if hold_n < n:
                env[hold_n:] = np.exp(-np.linspace(0.0, 5.5, n - hold_n, dtype=np.float32))

            vel_gain = (ev.velocity / 127.0) * 0.65
            seg = (voiced * env + cons) * vel_gain
            mono[start_idx : start_idx + n] += seg

        # Normalize gently and add silky stereo chorus + light vocal room sheen
        from dsp.fx_engine import fx_chorus, fx_reverb

        pk = float(np.max(np.abs(mono))) + 1e-6
        if pk > 0.78:
            mono *= 0.78 / pk
        stereo = np.stack([mono, mono], axis=-1).astype(np.float32)
        stereo = fx_chorus(
            stereo,
            {"rate_hz": 1.2, "depth_ms": 3.5, "stereo_width": 1.25, "mix": 0.24},
            sr=sample_rate,
        )
        stereo = fx_reverb(
            stereo,
            {"style": "plate", "decay_s": 1.65, "predelay_ms": 18.0, "damping": 0.42, "mix": 0.22},
            sr=sample_rate,
        )
        pk2 = float(np.max(np.abs(stereo))) + 1e-6
        if pk2 > 0.88:
            stereo *= 0.88 / pk2
        return stereo.astype(np.float32)
