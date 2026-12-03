from __future__ import annotations

import math
import sys
from pathlib import Path
from typing import List, Tuple

import numpy as np
from scipy import signal

_PY_DIR = Path(__file__).resolve().parent
if str(_PY_DIR) not in sys.path:
    sys.path.insert(0, str(_PY_DIR))

from config import SAMPLE_RATE, SOUNDFONTS_DIR, ensure_workspace_dirs
from dsp.sf2_engine import SF2BuildPreset, SF2BuildZone, SF2SoundFont, write_sf2_file
from music_theory import midi_to_hz

MEDIEVAL_SF2_PATH = SOUNDFONTS_DIR / "Virgo_Medieval_Orchestra.sf2"


def _normalize(x: np.ndarray, peak: float = 0.85) -> np.ndarray:
    mx = float(np.max(np.abs(x))) + 1e-8
    return (x * (peak / mx)).astype(np.float32)


def _bp_formant(x: np.ndarray, fc: float, q: float, sr: int = SAMPLE_RATE) -> np.ndarray:
    fc = max(40.0, min(sr * 0.44, fc))
    w0 = 2.0 * math.pi * fc / sr
    alpha = math.sin(w0) / (2.0 * max(0.3, q))
    b = np.array([alpha, 0.0, -alpha], dtype=np.float64)
    a = np.array([1.0 + alpha, -2.0 * math.cos(w0), 1.0 - alpha], dtype=np.float64)
    return signal.lfilter(b, a, x.astype(np.float64)).astype(np.float32)


def _lp(x: np.ndarray, cutoff: float, order: int = 2, sr: int = SAMPLE_RATE) -> np.ndarray:
    wn = max(0.005, min(0.95, cutoff / (sr * 0.5)))
    sos = signal.butter(order, wn, btype="low", output="sos")
    return signal.sosfilt(sos, x.astype(np.float64)).astype(np.float32)


def _hp(x: np.ndarray, cutoff: float, order: int = 2, sr: int = SAMPLE_RATE) -> np.ndarray:
    wn = max(0.002, min(0.9, cutoff / (sr * 0.5)))
    sos = signal.butter(order, wn, btype="high", output="sos")
    return signal.sosfilt(sos, x.astype(np.float64)).astype(np.float32)


def _bowed_string_sample(
    midi: int,
    kind: str,
    rng: np.random.Generator,
) -> Tuple[np.ndarray, int, int]:
    """
    Physical-formant modeled bowed string with expressive vibrato & click-free loop!
    kind: 'violin' | 'cello' | 'chamber'
    """
    freq = midi_to_hz(midi)
    # Choose loop length equal to an exact integer number of vibrato cycles AND fundamental cycles!
    vib_hz = 5.3 if kind == "violin" else (4.6 if kind == "cello" else 4.2)
    vib_cycles = 5 if kind != "chamber" else 4
    approx_loop_s = vib_cycles / vib_hz  # ~0.94s
    fund_cycles = max(16, int(round(approx_loop_s * freq)))
    loop_len = int(round(fund_cycles * SAMPLE_RATE / freq))
    pre_len = int(0.42 * SAMPLE_RATE)
    total_len = pre_len + loop_len + 512

    t = np.arange(total_len, dtype=np.float64) / SAMPLE_RATE
    q_freq = fund_cycles * SAMPLE_RATE / float(loop_len)
    exact_vib_hz = vib_cycles * SAMPLE_RATE / float(loop_len)

    # Smooth delayed vibrato onset (enters gracefully as the bow sustains!)
    vib_onset = np.clip((t - 0.16) / 0.28, 0.0, 1.0)
    vib_cents = 16.0 if kind == "violin" else (12.0 if kind == "cello" else 7.0)
    inst_freq = q_freq * (
        2.0 ** ((vib_cents / 1200.0) * vib_onset * np.sin(2.0 * np.pi * exact_vib_hz * t))
    )
    phase = 2.0 * np.pi * np.cumsum(inst_freq) / SAMPLE_RATE

    # Helmholtz bowed string harmonic spectrum (rich saw-like bow slip-stick)
    raw = np.zeros(total_len, dtype=np.float64)
    max_h = 22 if kind == "violin" else 18
    for h in range(1, max_h + 1):
        if q_freq * h >= SAMPLE_RATE * 0.42:
            break
        # Violin bows excite slight bridge-contact spectral tilt
        roll = 1.05 if kind == "violin" else 1.25
        amp = (1.0 / (h ** roll)) * (1.0 if h != 5 else 0.72)
        raw += amp * np.sin(h * phase + (0.25 * h))

    if kind == "chamber":
        # Add 3 gentle ensemble players with integer-cycle beat frequencies inside loop
        df = SAMPLE_RATE / float(loop_len)
        for mult in (-2.0, -1.0, 1.0, 2.0):
            p_ens = 2.0 * np.pi * (q_freq + mult * df) * t + mult * 1.1
            for h in range(1, 10):
                if (q_freq * h) >= SAMPLE_RATE * 0.4:
                    break
                raw += (0.24 / (h ** 1.2)) * np.sin(h * p_ens)

    raw_f = raw.astype(np.float32)

    # Shape through authentic wooden instrument body resonances!
    if kind == "violin":
        body = (
            0.35 * raw_f
            + 0.45 * _bp_formant(raw_f, 285.0, 3.2)   # A0 air cavity
            + 0.55 * _bp_formant(raw_f, 470.0, 3.5)   # B1- wood resonance
            + 0.42 * _bp_formant(raw_f, 920.0, 2.8)   # warm body
            + 0.62 * _bp_formant(raw_f, 2350.0, 2.4)  # singing Stradivarius bridge hill
            + 0.25 * _bp_formant(raw_f, 3600.0, 2.6)  # silky bow presence
        )
        body = _lp(body, 5600.0, order=2)
        body = _hp(body, 165.0, order=1)
        # Subtle bow rosin breath on initial bow contact
        rosin = rng.standard_normal(total_len).astype(np.float32)
        rosin = _bp_formant(rosin, 2600.0, 1.4) * (0.045 * np.exp(-t / 0.085) + 0.008).astype(np.float32)
        sig = body + rosin
    elif kind == "cello":
        body = (
            0.40 * raw_f
            + 0.58 * _bp_formant(raw_f, 110.0, 2.8)   # A0 deep cello body
            + 0.52 * _bp_formant(raw_f, 215.0, 3.0)   # B1 wood warmth
            + 0.48 * _bp_formant(raw_f, 520.0, 2.6)   # woody mid
            + 0.38 * _bp_formant(raw_f, 1250.0, 2.4)  # singing tenor chest
        )
        body = _lp(body, 3200.0, order=2)
        body = _hp(body, 58.0, order=1)
        rosin = _bp_formant(rng.standard_normal(total_len).astype(np.float32), 1400.0, 1.5)
        sig = body + rosin * (0.03 * np.exp(-t / 0.1) + 0.005).astype(np.float32)
    else:  # chamber ensemble
        body = (
            0.45 * raw_f
            + 0.42 * _bp_formant(raw_f, 320.0, 2.0)
            + 0.40 * _bp_formant(raw_f, 1650.0, 1.8)
        )
        sig = _lp(_hp(body, 85.0, order=1), 4400.0, order=2)

    # Seamless crossfade at loop seam so sustained notes never click
    loop_start = pre_len
    loop_end = pre_len + loop_len
    xfade = min(1024, loop_len // 6)
    fade = np.linspace(0.0, 1.0, xfade, dtype=np.float32)
    sig[loop_end - xfade : loop_end] = (
        sig[loop_end - xfade : loop_end] * (1.0 - fade)
        + sig[loop_start - xfade : loop_start] * fade
    )

    # Gentle bow swell at note onset
    att_n = int((0.085 if kind == "violin" else 0.11 if kind == "cello" else 0.18) * SAMPLE_RATE)
    sig[:att_n] *= np.linspace(0.0, 1.0, att_n, dtype=np.float32) ** 1.3
    return _normalize(sig, 0.84), loop_start, loop_end


def _plucked_medieval_sample(midi: int, kind: str, rng: np.random.Generator) -> np.ndarray:
    """Medieval Lute or Celtic Harp physical Karplus-Strong waveguide."""
    freq = midi_to_hz(midi)
    dur_s = 1.6 if kind == "lute" else 2.4
    n = int(dur_s * SAMPLE_RATE)
    exact_period = SAMPLE_RATE / freq
    period = max(2, int(math.floor(exact_period)))
    frac = max(0.0, min(0.99, exact_period - period))

    buf = rng.uniform(-1.0, 1.0, period).astype(np.float64)
    # Soft gut/nylon initial pluck shaping
    b_p, a_p = signal.butter(1, 0.28 if kind == "lute" else 0.42, btype="low")
    buf = signal.lfilter(b_p, a_p, buf)
    buf -= np.mean(buf)

    out = np.zeros(n, dtype=np.float64)
    out[:period] = buf
    damping = 0.9945 if kind == "lute" else 0.9972
    c = (1.0 - frac) / (1.0 + frac)
    ap_state = 0.0
    prev = buf[-1]
    for i in range(period, n):
        s_curr = out[i - period]
        s_prev = out[i - period - 1] if i > period else prev
        lp = damping * (0.5 * (s_curr + s_prev))
        y = c * lp + ap_state
        ap_state = lp - c * y
        out[i] = y

    t = np.arange(n, dtype=np.float64) / SAMPLE_RATE
    env = np.minimum(1.0, t / 0.005) * np.exp(-t / (0.85 if kind == "lute" else 1.45))
    sig = (out * env).astype(np.float32)

    if kind == "lute":
        # Rounded pear-shaped wooden lute resonance
        sig = 0.65 * sig + 0.45 * _bp_formant(sig, 260.0, 2.2) + 0.35 * _bp_formant(sig, 680.0, 2.0)
        sig = _lp(sig, 4200.0, 2)
    else:
        # Shimmering harp fundamental bloom
        bloom = 0.28 * np.sin(2.0 * np.pi * freq * t) * np.exp(-t / 1.3)
        sig = _lp(sig + bloom.astype(np.float32), 6200.0, 2)
    return _normalize(sig, 0.84)


def _wooden_flute_sample(midi: int, rng: np.random.Generator) -> Tuple[np.ndarray, int, int]:
    """Medieval wooden recorder / flute with airy chiff attack and gentle vibrato."""
    freq = midi_to_hz(midi)
    vib_cycles = 4
    approx_loop_s = vib_cycles / 4.8
    fund_cycles = max(18, int(round(approx_loop_s * freq)))
    loop_len = int(round(fund_cycles * SAMPLE_RATE / freq))
    pre_len = int(0.32 * SAMPLE_RATE)
    total_len = pre_len + loop_len + 512

    t = np.arange(total_len, dtype=np.float64) / SAMPLE_RATE
    q_freq = fund_cycles * SAMPLE_RATE / float(loop_len)
    exact_vib = vib_cycles * SAMPLE_RATE / float(loop_len)

    vib_on = np.clip((t - 0.14) / 0.24, 0.0, 1.0)
    inst_f = q_freq * (2.0 ** ((9.0 / 1200.0) * vib_on * np.sin(2.0 * np.pi * exact_vib * t)))
    phase = 2.0 * np.pi * np.cumsum(inst_f) / SAMPLE_RATE

    # Wooden flute: pure warm fundamental + soft 2nd & hollow 3rd harmonic
    sig = (
        1.0 * np.sin(phase)
        + 0.24 * np.sin(2.0 * phase + 0.3)
        + 0.14 * np.sin(3.0 * phase + 0.6)
        + 0.05 * np.sin(4.0 * phase)
    ).astype(np.float32)

    # Airy wooden chiff transient + subtle breath
    breath = rng.standard_normal(total_len).astype(np.float32)
    chiff = _bp_formant(breath, min(3800.0, q_freq * 2.5), 1.8) * (
        0.18 * np.exp(-t / 0.055) + 0.018
    ).astype(np.float32)
    sig = _lp(sig + chiff, 5200.0, 2)

    loop_start = pre_len
    loop_end = pre_len + loop_len
    xfade = min(768, loop_len // 6)
    fade = np.linspace(0.0, 1.0, xfade, dtype=np.float32)
    sig[loop_end - xfade : loop_end] = (
        sig[loop_end - xfade : loop_end] * (1.0 - fade)
        + sig[loop_start - xfade : loop_start] * fade
    )
    att = int(0.06 * SAMPLE_RATE)
    sig[:att] *= np.linspace(0.0, 1.0, att, dtype=np.float32)
    return _normalize(sig, 0.80), loop_start, loop_end


def build_medieval_orchestra_sf2(force: bool = True) -> Path:
    ensure_workspace_dirs()
    if MEDIEVAL_SF2_PATH.exists() and not force:
        return MEDIEVAL_SF2_PATH

    rng = np.random.default_rng(1453)

    def mk_zones(prefix: str, roots: List[int], fn, loop: bool, att: float, dec: float, sus: float, rel: float) -> List[SF2BuildZone]:
        zones: List[SF2BuildZone] = []
        for idx, rk in enumerate(roots):
            klo = 0 if idx == 0 else (roots[idx - 1] + rk) // 2 + 1
            khi = 127 if idx == len(roots) - 1 else (rk + roots[idx + 1]) // 2
            if loop:
                samp, ls, le = fn(rk)
                zones.append(SF2BuildZone(f"{prefix}_{rk}", samp, SAMPLE_RATE, rk, klo, khi, ls, le, 1, att, dec, sus, rel))
            else:
                samp = fn(rk)
                zones.append(SF2BuildZone(f"{prefix}_{rk}", samp, SAMPLE_RATE, rk, klo, khi, 0, 0, 0, att, dec, sus, rel))
        return zones

    presets = [
        SF2BuildPreset(
            name="Solo Emotional Vln",
            bank=0,
            program=40,
            zones=mk_zones("Vln", [55, 62, 69, 76], lambda m: _bowed_string_sample(m, "violin", rng), True, 0.09, 0.7, 0.94, 0.55),
        ),
        SF2BuildPreset(
            name="Warm Solo Cello",
            bank=0,
            program=42,
            zones=mk_zones("Clo", [36, 43, 50, 57], lambda m: _bowed_string_sample(m, "cello", rng), True, 0.12, 0.8, 0.92, 0.65),
        ),
        SF2BuildPreset(
            name="Medieval Lute",
            bank=0,
            program=24,
            zones=mk_zones("Lut", [48, 55, 62, 69], lambda m: _plucked_medieval_sample(m, "lute", rng), False, 0.004, 1.3, 0.15, 0.42),
        ),
        SF2BuildPreset(
            name="Celtic Harp",
            bank=0,
            program=46,
            zones=mk_zones("Hrp", [48, 60, 69, 76], lambda m: _plucked_medieval_sample(m, "harp", rng), False, 0.004, 2.0, 0.12, 0.85),
        ),
        SF2BuildPreset(
            name="Chamber Strings",
            bank=0,
            program=48,
            zones=mk_zones("Chm", [45, 55, 64, 74], lambda m: _bowed_string_sample(m, "chamber", rng), True, 0.28, 0.9, 0.92, 0.95),
        ),
        SF2BuildPreset(
            name="Wooden Recorder",
            bank=0,
            program=74,
            zones=mk_zones("Flt", [62, 69, 76], lambda m: _wooden_flute_sample(m, rng), True, 0.06, 0.6, 0.9, 0.42),
        ),
    ]

    path = write_sf2_file(MEDIEVAL_SF2_PATH, "Virgo Medieval Orchestra", presets)
    sf = SF2SoundFont(path)
    print(f"Built {path.name}: {len(sf.presets)} presets -> {[p['name'] for p in sf.list_presets()]}")
    return path


if __name__ == "__main__":
    build_medieval_orchestra_sf2(force=True)
