from __future__ import annotations

import math
from pathlib import Path
from typing import Dict, List

import numpy as np
import soundfile as sf
from scipy import signal

from config import (
    DEFAULT_SF2_PATH,
    KITS_DIR,
    SAMPLE_RATE,
    SOUNDFONTS_DIR,
    USER_SAMPLES_DIR,
    ensure_workspace_dirs,
)
from dsp.sf2_engine import SF2BuildPreset, SF2BuildZone, write_sf2_file
from music_theory import midi_to_hz


def _butter(audio: np.ndarray, btype: str, cutoff: float | list[float], order: int = 2) -> np.ndarray:
    nyq = SAMPLE_RATE * 0.5
    if isinstance(cutoff, list):
        wn = [max(0.001, min(0.98, c / nyq)) for c in cutoff]
    else:
        wn = max(0.001, min(0.98, cutoff / nyq))
    sos = signal.butter(order, wn, btype=btype, output="sos")
    return signal.sosfilt(sos, audio).astype(np.float32)


def _normalize(x: np.ndarray, peak: float = 0.9) -> np.ndarray:
    mx = float(np.max(np.abs(x))) + 1e-8
    return (x * (peak / mx)).astype(np.float32)


def _stereoize(mono: np.ndarray, spread_ms: float = 0.4, width: float = 0.15) -> np.ndarray:
    delay = max(1, int(spread_ms * 0.001 * SAMPLE_RATE))
    right = np.roll(mono, delay)
    right[:delay] = 0.0
    left = mono
    out = np.stack([left, left * (1.0 - width) + right * width], axis=-1)
    return out.astype(np.float32)


# ---------------------------------------------------------------------------
# Drum Sample Synthesis (5 Distinct Genre Kits)
# ---------------------------------------------------------------------------

def _synth_kick(style: str, rng: np.random.Generator) -> np.ndarray:
    dur = 0.55 if style != "cinematic_impacts" else 1.4
    n = int(dur * SAMPLE_RATE)
    t = np.arange(n, dtype=np.float32) / SAMPLE_RATE

    if style == "folk_acoustic":
        f_start, f_end, decay_p, decay_a, drive = 135.0, 56.0, 0.045, 0.18, 1.3
    elif style == "chill_lofi":
        f_start, f_end, decay_p, decay_a, drive = 115.0, 46.0, 0.055, 0.24, 1.5
    elif style == "synthpop_80s":
        f_start, f_end, decay_p, decay_a, drive = 195.0, 48.0, 0.035, 0.28, 2.2
    elif style == "cinematic_impacts":
        f_start, f_end, decay_p, decay_a, drive = 140.0, 32.0, 0.14, 0.65, 2.5
    elif style == "trap_808":
        f_start, f_end, decay_p, decay_a, drive = 165.0, 38.0, 0.042, 0.52, 2.4
    elif style == "jazz_brush":
        f_start, f_end, decay_p, decay_a, drive = 118.0, 58.0, 0.04, 0.15, 1.15
    elif style == "house_electronic":
        f_start, f_end, decay_p, decay_a, drive = 215.0, 50.0, 0.028, 0.25, 2.1
    else:  # rock_studio
        f_start, f_end, decay_p, decay_a, drive = 175.0, 54.0, 0.032, 0.22, 1.9

    freq = f_end + (f_start - f_end) * np.exp(-t / decay_p)
    phase = 2.0 * np.pi * np.cumsum(freq) / SAMPLE_RATE
    body = np.sin(phase) * np.exp(-t / decay_a)

    # Beater click transient
    click = rng.standard_normal(n).astype(np.float32) * np.exp(-t / 0.006)
    click = _butter(click, "bandpass", [1800.0, 5500.0], order=2) * (
        0.55 if style in ("rock_studio", "synthpop_80s") else 0.25
    )

    sig = np.tanh((body + click) * drive)
    if style == "chill_lofi":
        sig = _butter(sig, "lowpass", 1800.0, order=2)
    return _stereoize(_normalize(sig, 0.92), spread_ms=0.2, width=0.05)


def _synth_snare(style: str, rng: np.random.Generator) -> np.ndarray:
    dur = 0.48 if style != "synthpop_80s" else 0.58
    n = int(dur * SAMPLE_RATE)
    t = np.arange(n, dtype=np.float32) / SAMPLE_RATE
    noise = rng.standard_normal(n).astype(np.float32)

    if style == "folk_acoustic":
        # Brushed acoustic snare
        tone = np.sin(2.0 * np.pi * 175.0 * t) * np.exp(-t / 0.05) * 0.45
        sn = _butter(noise, "bandpass", [1200.0, 7500.0], 2) * np.exp(-t / 0.13) * 0.85
        sig = tone + sn
    elif style == "chill_lofi":
        tone = np.sin(2.0 * np.pi * 165.0 * t) * np.exp(-t / 0.055) * 0.65
        sn = _butter(noise, "bandpass", [700.0, 4200.0], 2) * np.exp(-t / 0.095) * 0.7
        sig = np.tanh((tone + sn) * 1.4)
    elif style == "synthpop_80s":
        # Punchy 80s gated snare
        f = 155.0 + 95.0 * np.exp(-t / 0.025)
        tone = np.sin(2.0 * np.pi * np.cumsum(f) / SAMPLE_RATE) * np.exp(-t / 0.07) * 0.75
        gate_env = np.where(t < 0.21, 1.0, np.exp(-(t - 0.21) / 0.025))
        sn = _butter(noise, "highpass", 1400.0, 2) * gate_env * 0.65
        sig = np.tanh((tone + sn) * 1.7)
    elif style == "cinematic_impacts":
        f = 120.0 + 70.0 * np.exp(-t / 0.04)
        tone = np.sin(2.0 * np.pi * np.cumsum(f) / SAMPLE_RATE) * np.exp(-t / 0.14) * 0.9
        sn = _butter(noise, "bandpass", [450.0, 5000.0], 2) * np.exp(-t / 0.24) * 0.7
        sig = np.tanh((tone + sn) * 1.9)
    else:  # rock_studio
        f = 195.0 + 85.0 * np.exp(-t / 0.02)
        tone = np.sin(2.0 * np.pi * np.cumsum(f) / SAMPLE_RATE) * np.exp(-t / 0.06) * 0.8
        sn = _butter(noise, "bandpass", [1500.0, 9500.0], 2) * np.exp(-t / 0.14) * 0.85
        sig = np.tanh((tone + sn) * 1.65)

    return _stereoize(_normalize(sig, 0.88), spread_ms=1.2, width=0.3)


def _synth_hat(style: str, is_open: bool, rng: np.random.Generator) -> np.ndarray:
    dur = 0.42 if is_open else 0.11
    n = int(dur * SAMPLE_RATE)
    t = np.arange(n, dtype=np.float32) / SAMPLE_RATE
    # Metallic square-wave cluster + noise
    freqs = [317.0, 419.0, 541.0, 677.0, 823.0, 1187.0]
    metal = np.zeros(n, dtype=np.float32)
    for f in freqs:
        metal += np.sign(np.sin(2.0 * np.pi * f * t))
    metal /= len(freqs)
    noise = rng.standard_normal(n).astype(np.float32)
    mix = 0.55 * noise + 0.45 * metal

    hp = 5200.0 if style != "chill_lofi" else 3400.0
    sig = _butter(mix, "highpass", hp, order=3)
    if style == "chill_lofi":
        sig = _butter(sig, "lowpass", 9500.0, order=2)

    decay = (0.19 if style != "folk_acoustic" else 0.24) if is_open else (
        0.028 if style != "folk_acoustic" else 0.045
    )
    sig *= np.exp(-t / decay)
    if style == "folk_acoustic" and not is_open:
        # Tambourine jingle envelope
        sig *= 0.65 + 0.35 * np.sin(2.0 * np.pi * 24.0 * t)
    return _stereoize(_normalize(sig, 0.72), spread_ms=0.9, width=0.35)


def _synth_clap(style: str, rng: np.random.Generator) -> np.ndarray:
    dur = 0.32
    n = int(dur * SAMPLE_RATE)
    t = np.arange(n, dtype=np.float32) / SAMPLE_RATE
    noise = rng.standard_normal(n).astype(np.float32)

    if style == "folk_acoustic":
        # Wooden rim click
        sig = np.sin(2.0 * np.pi * 880.0 * t) * np.exp(-t / 0.015) + _butter(noise, "bandpass", [1800.0, 4500.0], 2) * np.exp(-t / 0.01) * 0.5
    else:
        env = np.zeros(n, dtype=np.float32)
        for ms in (0.0, 11.0, 22.0, 34.0):
            s = int(ms * 0.001 * SAMPLE_RATE)
            sub_t = np.maximum(0.0, t - ms * 0.001)
            mask = (np.arange(n) >= s).astype(np.float32)
            env += mask * np.exp(-sub_t / (0.012 if ms < 30 else 0.065))
        bp = [900.0, 4200.0] if style == "chill_lofi" else [1100.0, 6200.0]
        sig = _butter(noise, "bandpass", bp, 2) * env
    return _stereoize(_normalize(sig, 0.82), spread_ms=2.2, width=0.45)


def _synth_tom(style: str, rng: np.random.Generator) -> np.ndarray:
    dur = 0.55 if style != "cinematic_impacts" else 0.85
    n = int(dur * SAMPLE_RATE)
    t = np.arange(n, dtype=np.float32) / SAMPLE_RATE
    f0 = 105.0 if style != "cinematic_impacts" else 74.0
    freq = f0 + (f0 * 0.9) * np.exp(-t / 0.045)
    sig = np.sin(2.0 * np.pi * np.cumsum(freq) / SAMPLE_RATE) * np.exp(-t / (0.2 if style != "cinematic_impacts" else 0.38))
    hit = _butter(rng.standard_normal(n).astype(np.float32), "bandpass", [600.0, 3000.0], 2) * np.exp(-t / 0.012) * 0.35
    sig = np.tanh((sig + hit) * 1.4)
    return _stereoize(_normalize(sig, 0.85), spread_ms=1.0, width=0.25)


def _synth_perc(style: str, rng: np.random.Generator) -> np.ndarray:
    dur = 0.28
    n = int(dur * SAMPLE_RATE)
    t = np.arange(n, dtype=np.float32) / SAMPLE_RATE
    if style == "synthpop_80s":
        # 808 cowbell
        sig = (np.sign(np.sin(2 * np.pi * 545.0 * t)) + np.sign(np.sin(2 * np.pi * 815.0 * t))) * 0.5
        sig = _butter(sig, "bandpass", [450.0, 2600.0], 2) * np.exp(-t / 0.08)
    elif style == "cinematic_impacts":
        # Metallic anvil
        sig = sum(np.sin(2 * np.pi * f * t) for f in (620.0, 1140.0, 1785.0, 2690.0)) * np.exp(-t / 0.14)
    else:
        # Woodblock / shaker perc
        sig = np.sin(2 * np.pi * 740.0 * t) * np.exp(-t / 0.028) + _butter(rng.standard_normal(n).astype(np.float32), "bandpass", [2200.0, 5200.0], 2) * np.exp(-t / 0.03) * 0.4
    return _stereoize(_normalize(sig, 0.78), spread_ms=1.4, width=0.35)


def _synth_crash(style: str, rng: np.random.Generator) -> np.ndarray:
    dur = 1.65
    n = int(dur * SAMPLE_RATE)
    t = np.arange(n, dtype=np.float32) / SAMPLE_RATE
    noise = rng.standard_normal(n).astype(np.float32)
    freqs = [389.0, 523.0, 719.0, 991.0, 1361.0, 1847.0]
    metal = sum(np.sin(2 * np.pi * f * t + 0.8 * np.sin(2 * np.pi * (f * 1.41) * t)) for f in freqs) / len(freqs)
    sig = _butter(0.65 * noise + 0.35 * metal, "highpass", 2800.0, 2)
    attack = np.minimum(1.0, t / 0.015)
    sig *= attack * np.exp(-t / (0.68 if style != "chill_lofi" else 0.42))
    return _stereoize(_normalize(sig, 0.72), spread_ms=2.8, width=0.55)


def generate_drum_kits(force: bool = False) -> Dict[str, List[str]]:
    ensure_workspace_dirs()
    rng = np.random.default_rng(42)
    kit_styles = [
        "folk_acoustic",
        "chill_lofi",
        "synthpop_80s",
        "cinematic_impacts",
        "rock_studio",
        "trap_808",
        "jazz_brush",
        "house_electronic",
    ]
    created: Dict[str, List[str]] = {}
    for style in kit_styles:
        kit_dir = KITS_DIR / style
        kit_dir.mkdir(parents=True, exist_ok=True)
        files = {
            "kick.wav": lambda s=style: _synth_kick(s, rng),
            "snare.wav": lambda s=style: _synth_snare(s, rng),
            "chh.wav": lambda s=style: _synth_hat(s, False, rng),
            "ohh.wav": lambda s=style: _synth_hat(s, True, rng),
            "clap.wav": lambda s=style: _synth_clap(s, rng),
            "tom.wav": lambda s=style: _synth_tom(s, rng),
            "perc.wav": lambda s=style: _synth_perc(s, rng),
            "crash.wav": lambda s=style: _synth_crash(s, rng),
        }
        kit_files: List[str] = []
        for fname, fn in files.items():
            fpath = kit_dir / fname
            if force or not fpath.exists():
                sf.write(str(fpath), fn(), SAMPLE_RATE, subtype="PCM_16")
            kit_files.append(str(fpath))
        created[style] = kit_files

    user_readme = USER_SAMPLES_DIR / "README.txt"
    if not user_readme.exists():
        user_readme.write_text(
            "Drop custom .wav drum samples or instrument one-shots in this folder (or subfolders).\n"
            "To create a custom drum kit, add a subfolder with kick.wav, snare.wav, chh.wav, ohh.wav, clap.wav, tom.wav, perc.wav, crash.wav.\n"
            "Refresh or select them inside Aether DAW's Instrument Inspector or via MCP `load_sample_or_sf2`.\n",
            encoding="utf-8",
        )
    return created


# ---------------------------------------------------------------------------
# Multi-Sampled Starter SoundFont (.sf2) Synthesis
# ---------------------------------------------------------------------------

def _karplus_strong(freq: float, dur_s: float, brightness: float, damping: float, rng: np.random.Generator) -> np.ndarray:
    n = int(dur_s * SAMPLE_RATE)
    exact_period = SAMPLE_RATE / freq
    period = max(2, int(math.floor(exact_period)))
    frac = max(0.0, min(0.99, exact_period - period))

    buf = rng.uniform(-1.0, 1.0, period).astype(np.float64)
    # Shape initial pluck brightness
    if brightness < 0.95:
        b, a = signal.butter(1, max(0.04, min(0.95, brightness)), btype="low")
        buf = signal.lfilter(b, a, buf)
    buf -= np.mean(buf)

    out = np.zeros(n, dtype=np.float64)
    out[:period] = buf
    # First-order Thiran allpass fractional delay: guaranteed stable since frac in [0, 0.99] -> c in (0, 1]
    prev = buf[-1]
    c = (1.0 - frac) / (1.0 + frac)
    ap_state = 0.0
    for i in range(period, n):
        s_curr = out[i - period]
        s_prev = out[i - period - 1] if i > period else prev
        lp = damping * (0.5 * (s_curr + s_prev))
        y = c * lp + ap_state
        ap_state = lp - c * y
        out[i] = y

    t = np.arange(n, dtype=np.float64) / SAMPLE_RATE
    env = np.minimum(1.0, t / 0.004) * np.exp(-t / (dur_s * 0.55))
    return _normalize((out * env).astype(np.float32), 0.85)


def _piano_sample(midi: int, rng: np.random.Generator) -> np.ndarray:
    freq = midi_to_hz(midi)
    dur_s = 1.8 if midi < 72 else 1.2
    n = int(dur_s * SAMPLE_RATE)
    t = np.arange(n, dtype=np.float32) / SAMPLE_RATE
    sig = np.zeros(n, dtype=np.float32)
    inharm = 0.00028 * (2.0 ** ((midi - 60) / 24.0))
    for h in range(1, 12):
        hf = freq * h * math.sqrt(1.0 + inharm * h * h)
        if hf >= SAMPLE_RATE * 0.45:
            break
        amp = (1.0 / (h ** 1.25)) * (1.0 if h <= 3 else 0.75)
        dec = (1.15 / (h ** 0.72)) * (1.3 if midi < 55 else 0.85)
        # Dual-string slight detune for piano chorus warmth
        sig += amp * (
            np.sin(2.0 * np.pi * hf * t)
            + 0.55 * np.sin(2.0 * np.pi * (hf * 1.0007) * t + 0.3)
        ) * np.exp(-t / max(0.04, dec))
    hammer = _butter(rng.standard_normal(n).astype(np.float32), "bandpass", [800.0, 3500.0], 2) * np.exp(-t / 0.008) * 0.14
    attack = np.minimum(1.0, t / 0.003)
    return _normalize((sig + hammer) * attack, 0.86)


def _rhodes_sample(midi: int) -> np.ndarray:
    freq = midi_to_hz(midi)
    dur_s = 1.6
    n = int(dur_s * SAMPLE_RATE)
    t = np.arange(n, dtype=np.float32) / SAMPLE_RATE
    # Fundamental + soft FM bell tine
    tine = np.sin(2.0 * np.pi * freq * 7.0 * t) * np.exp(-t / 0.09) * 0.22
    mod = np.sin(2.0 * np.pi * freq * 1.0 * t) * np.exp(-t / 0.45) * 1.1
    body = np.sin(2.0 * np.pi * freq * t + mod) * np.exp(-t / 0.95)
    body += 0.18 * np.sin(2.0 * np.pi * freq * 2.0 * t) * np.exp(-t / 0.5)
    attack = np.minimum(1.0, t / 0.004)
    return _normalize((body + tine) * attack, 0.85)


def _sustained_looped_sample(
    midi: int, kind: str, rng: np.random.Generator
) -> tuple[np.ndarray, int, int]:
    """Generate a seamlessly phase-aligned looped sample for strings, choir, or brass."""
    freq = midi_to_hz(midi)
    # Pick loop length that is an exact integer number of fundamental cycles (~0.75s)
    cycles_loop = max(12, int(round(0.75 * freq)))
    loop_len = int(round(cycles_loop * SAMPLE_RATE / freq))
    pre_len = int(0.35 * SAMPLE_RATE)
    total_len = pre_len + loop_len + 256
    t = np.arange(total_len, dtype=np.float64) / SAMPLE_RATE

    # Exact quantized frequency so loop boundary has zero phase jump
    q_freq = cycles_loop * SAMPLE_RATE / float(loop_len)
    sig = np.zeros(total_len, dtype=np.float64)

    if kind == "strings":
        # Multi-harmonic warm bowed string ensemble
        for h in range(1, 14):
            hf = q_freq * h
            if hf >= SAMPLE_RATE * 0.44:
                break
            amp = 1.0 / (h ** 1.15)
            sig += amp * np.sin(2.0 * np.pi * hf * t + (h * 0.7))
        # Add lush slow chorusing using integer cycle beat inside loop
        sig += 0.45 * np.sin(2.0 * np.pi * (q_freq + SAMPLE_RATE / loop_len) * t)
        sig += 0.45 * np.sin(2.0 * np.pi * (q_freq - SAMPLE_RATE / loop_len) * t)
        sig = _butter(sig.astype(np.float32), "lowpass", min(5500.0, q_freq * 8.0), 2).astype(np.float64)
    elif kind == "choir":
        # Vowel "Ah" formant synthesis (F1=730Hz, F2=1090Hz, F3=2440Hz)
        formants = [(730.0, 90.0, 1.0), (1090.0, 120.0, 0.72), (2440.0, 180.0, 0.35)]
        for h in range(1, 28):
            hf = q_freq * h
            if hf >= 4800.0:
                break
            gain = 0.0
            for fc, bw, fg in formants:
                gain += fg * math.exp(-0.5 * ((hf - fc) / bw) ** 2)
            sig += (gain / (h ** 0.35)) * np.sin(2.0 * np.pi * hf * t + h * 0.4)
        # Subtle breath
        sig += 0.02 * _butter(rng.standard_normal(total_len).astype(np.float32), "bandpass", [1400.0, 4200.0], 2)
    else:  # brass
        for h in range(1, 16):
            hf = q_freq * h
            if hf >= SAMPLE_RATE * 0.44:
                break
            # Brass spectral hump around harmonics 2..6
            amp = (1.2 if 2 <= h <= 5 else 1.0 / (h ** 0.9)) / (1.0 + 0.12 * h)
            sig += amp * np.sin(2.0 * np.pi * hf * t)
        sig = np.tanh(sig * 0.9)
        sig = _butter(sig.astype(np.float32), "lowpass", min(6500.0, q_freq * 9.5), 2).astype(np.float64)

    # Crossfade the loop seam cleanly so zero click occurs at loop wrap
    loop_start = pre_len
    loop_end = pre_len + loop_len
    xfade = min(512, loop_len // 8)
    fade = np.linspace(0.0, 1.0, xfade, dtype=np.float64)
    sig[loop_end - xfade : loop_end] = (
        sig[loop_end - xfade : loop_end] * (1.0 - fade)
        + sig[loop_start - xfade : loop_start] * fade
    )

    # Gentle attack ramp at start
    att = min(int(0.08 * SAMPLE_RATE), pre_len)
    sig[:att] *= np.linspace(0.0, 1.0, att, dtype=np.float64)
    return _normalize(sig.astype(np.float32), 0.82), loop_start, loop_end


def _bass_sample(midi: int, rng: np.random.Generator) -> np.ndarray:
    freq = midi_to_hz(midi)
    ks = _karplus_strong(freq, 1.5, brightness=0.35, damping=0.996, rng=rng)
    t = np.arange(len(ks), dtype=np.float32) / SAMPLE_RATE
    sub = np.sin(2.0 * np.pi * freq * t) * np.exp(-t / 0.85) * 0.65
    return _normalize(_butter(ks * 0.65 + sub, "lowpass", 1600.0, 2), 0.9)


def _rock_guitar_sample(midi: int, rng: np.random.Generator) -> np.ndarray:
    freq = midi_to_hz(midi)
    ks = _karplus_strong(freq, 1.35, brightness=0.88, damping=0.995, rng=rng)
    driven = np.tanh(ks * 4.2)
    # Guitar speaker cabinet EQ (100Hz-4.5kHz)
    cab = _butter(driven, "bandpass", [100.0, 4400.0], 2)
    return _normalize(cab, 0.84)


def generate_starter_sf2(force: bool = False) -> Path:
    ensure_workspace_dirs()
    sf2_readme = SOUNDFONTS_DIR / "README.txt"
    if not sf2_readme.exists():
        sf2_readme.write_text(
            "Drop any standard SoundFont 2 (.sf2) files here (e.g., FluidR3_GM.sf2, GeneralUser GS, TimGM6mb.sf2).\n"
            "Aether DAW includes a native pure-Python & Web Audio SF2 parser, so any .sf2 you drop in this folder\n"
            "immediately appears in the Instrument Inspector and MCP `load_sample_or_sf2` without extra drivers.\n",
            encoding="utf-8",
        )

    if DEFAULT_SF2_PATH.exists() and not force:
        return DEFAULT_SF2_PATH

    rng = np.random.default_rng(1337)
    presets: List[SF2BuildPreset] = []

    def make_zones(prefix: str, roots: List[int], fn, loop: bool = False, att: float = 0.005, dec: float = 1.4, sus: float = 0.7, rel: float = 0.35) -> List[SF2BuildZone]:
        zones: List[SF2BuildZone] = []
        for idx, rk in enumerate(roots):
            klo = 0 if idx == 0 else (roots[idx - 1] + rk) // 2 + 1
            khi = 127 if idx == len(roots) - 1 else (rk + roots[idx + 1]) // 2
            if loop:
                samp, ls, le = fn(rk)
                zones.append(
                    SF2BuildZone(
                        name=f"{prefix}_{rk}",
                        samples_f32=samp,
                        sample_rate=SAMPLE_RATE,
                        root_key=rk,
                        key_low=klo,
                        key_high=khi,
                        loop_start=ls,
                        loop_end=le,
                        loop_mode=1,
                        attack_s=att,
                        decay_s=dec,
                        sustain_level=sus,
                        release_s=rel,
                    )
                )
            else:
                samp = fn(rk)
                zones.append(
                    SF2BuildZone(
                        name=f"{prefix}_{rk}",
                        samples_f32=samp,
                        sample_rate=SAMPLE_RATE,
                        root_key=rk,
                        key_low=klo,
                        key_high=khi,
                        loop_mode=0,
                        attack_s=att,
                        decay_s=dec,
                        sustain_level=sus,
                        release_s=rel,
                    )
                )
        return zones

    presets.append(
        SF2BuildPreset(
            name="Acoustic Piano",
            bank=0,
            program=0,
            zones=make_zones("Pno", [36, 48, 60, 72, 84], lambda m: _piano_sample(m, rng), att=0.003, dec=1.5, sus=0.35, rel=0.45),
        )
    )
    presets.append(
        SF2BuildPreset(
            name="Electric Rhodes",
            bank=0,
            program=4,
            zones=make_zones("Rho", [40, 52, 64, 76], lambda m: _rhodes_sample(m), att=0.004, dec=1.2, sus=0.45, rel=0.4),
        )
    )
    presets.append(
        SF2BuildPreset(
            name="Nylon Guitar",
            bank=0,
            program=24,
            zones=make_zones("Nyl", [45, 55, 64, 74], lambda m: _karplus_strong(midi_to_hz(m), 1.35, 0.42, 0.994, rng), att=0.004, dec=1.1, sus=0.2, rel=0.3),
        )
    )
    presets.append(
        SF2BuildPreset(
            name="Steel Guitar",
            bank=0,
            program=25,
            zones=make_zones("Stl", [45, 55, 64, 74], lambda m: _karplus_strong(midi_to_hz(m), 1.4, 0.82, 0.995, rng), att=0.003, dec=1.2, sus=0.22, rel=0.35),
        )
    )
    presets.append(
        SF2BuildPreset(
            name="Clean Elec Guitar",
            bank=0,
            program=27,
            zones=make_zones("Cln", [45, 55, 64, 74], lambda m: _karplus_strong(midi_to_hz(m), 1.35, 0.65, 0.996, rng), att=0.004, dec=1.3, sus=0.3, rel=0.32),
        )
    )
    presets.append(
        SF2BuildPreset(
            name="Rock Drive Guitar",
            bank=0,
            program=30,
            zones=make_zones("Rck", [40, 50, 60, 72], lambda m: _rock_guitar_sample(m, rng), att=0.004, dec=1.3, sus=0.65, rel=0.22),
        )
    )
    presets.append(
        SF2BuildPreset(
            name="Electric Bass",
            bank=0,
            program=33,
            zones=make_zones("Bas", [31, 41, 52], lambda m: _bass_sample(m, rng), att=0.005, dec=1.1, sus=0.45, rel=0.22),
        )
    )
    presets.append(
        SF2BuildPreset(
            name="Warm Strings",
            bank=0,
            program=48,
            zones=make_zones("Str", [45, 57, 69, 81], lambda m: _sustained_looped_sample(m, "strings", rng), loop=True, att=0.22, dec=0.8, sus=0.92, rel=0.75),
        )
    )
    presets.append(
        SF2BuildPreset(
            name="Ethereal Choir",
            bank=0,
            program=52,
            zones=make_zones("Chr", [48, 60, 72], lambda m: _sustained_looped_sample(m, "choir", rng), loop=True, att=0.32, dec=0.8, sus=0.9, rel=0.9),
        )
    )
    presets.append(
        SF2BuildPreset(
            name="Cinematic Brass",
            bank=0,
            program=61,
            zones=make_zones("Brs", [41, 53, 65, 77], lambda m: _sustained_looped_sample(m, "brass", rng), loop=True, att=0.14, dec=0.6, sus=0.88, rel=0.5),
        )
    )

    return write_sf2_file(DEFAULT_SF2_PATH, "Aether Studio GM Starter", presets)


def ensure_all_assets(force: bool = False) -> None:
    generate_drum_kits(force=force)
    generate_starter_sf2(force=force)


if __name__ == "__main__":
    ensure_all_assets(force=True)
    print(f"Generated 5 drum kits in {KITS_DIR} and starter SoundFont at {DEFAULT_SF2_PATH}")
