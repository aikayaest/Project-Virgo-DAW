from __future__ import annotations

import math
from typing import Any, Dict, List

import numpy as np
from scipy import signal

from config import SAMPLE_RATE
from dsp.fx_engine import (
    _apply_biquad,
    _rbj_biquad,
    fx_chorus,
    fx_compressor,
    fx_delay,
    fx_reverb,
    fx_saturation,
)
from dsp.pitch_engine import detect_pitch_yin, psola_pitch_formant_shift
from models import VoiceChangerConfig

VOICE_CHANGER_PRESETS: List[Dict[str, Any]] = [
    # --- Voice Filters ---
    {"id": "off", "name": "Original", "category": "voice_filters", "pitch": 0.0, "formant": 0.0, "strength": 1.0, "intensity": 0.0, "desc": "Unprocessed dry audio"},
    {"id": "sweet", "name": "Sweet", "category": "voice_filters", "pitch": 1.5, "formant": 2.4, "strength": 0.85, "intensity": 0.55, "desc": "Warm airy shimmer & gentle lift"},
    {"id": "bass_boost", "name": "Bass Boost", "category": "voice_filters", "pitch": -0.5, "formant": -1.5, "strength": 0.9, "intensity": 0.7, "desc": "Rich chest resonance & sub punch"},
    {"id": "echo", "name": "Echo", "category": "voice_filters", "pitch": 0.0, "formant": 0.0, "strength": 0.85, "intensity": 0.55, "desc": "Clean rhythmic stereo echo"},
    {"id": "infinite_echoes", "name": "Infinite Echoes", "category": "voice_filters", "pitch": 0.0, "formant": 0.0, "strength": 0.9, "intensity": 0.8, "desc": "Long cascading psychedelic feedback"},
    {"id": "radiant_echo", "name": "Radiant Echo", "category": "voice_filters", "pitch": 0.0, "formant": 1.0, "strength": 0.85, "intensity": 0.65, "desc": "Bright ping-pong shimmer delay"},
    {"id": "studio_mic", "name": "Studio Mic", "category": "voice_filters", "pitch": 0.0, "formant": 0.0, "strength": 0.9, "intensity": 0.6, "desc": "Broadcast condenser clarity & warmth"},
    {"id": "crystal_clear", "name": "Crystal Clear", "category": "voice_filters", "pitch": 0.0, "formant": 0.6, "strength": 0.9, "intensity": 0.65, "desc": "Crisp top-end air & tight dynamics"},
    {"id": "telephone", "name": "Telephone", "category": "voice_filters", "pitch": 0.0, "formant": 0.0, "strength": 0.95, "intensity": 0.7, "desc": "Narrow 350Hz-3.2kHz landline filter"},
    {"id": "radio", "name": "Military Radio", "category": "voice_filters", "pitch": 0.0, "formant": 0.0, "strength": 0.95, "intensity": 0.75, "desc": "Bandlimited comms + grit & squelch"},
    {"id": "pa_announcer", "name": "PA Announcer", "category": "voice_filters", "pitch": 0.0, "formant": -0.5, "strength": 0.9, "intensity": 0.7, "desc": "Stadium loudspeaker horn + slapback"},
    {"id": "1950s_announcer", "name": "1950s Radio", "category": "voice_filters", "pitch": 0.0, "formant": -0.8, "strength": 0.95, "intensity": 0.65, "desc": "Vintage tube broadcast tone"},
    {"id": "lofi", "name": "Lo-Fi", "category": "voice_filters", "pitch": 0.0, "formant": -0.5, "strength": 0.9, "intensity": 0.65, "desc": "Warm tape roll-off & subtle bitcrush"},
    {"id": "distorted_mic", "name": "Distorted Mic", "category": "voice_filters", "pitch": 0.0, "formant": 0.0, "strength": 0.9, "intensity": 0.8, "desc": "Overdriven clipped mic crunch"},
    {"id": "broken_mic", "name": "Broken Mic", "category": "voice_filters", "pitch": 0.0, "formant": 0.0, "strength": 0.95, "intensity": 0.8, "desc": "Crushed lo-bit static & dropouts"},
    {"id": "cave", "name": "Cave", "category": "voice_filters", "pitch": -0.5, "formant": -0.5, "strength": 0.9, "intensity": 0.75, "desc": "Deep cavernous stone reflections"},
    {"id": "church", "name": "Church", "category": "voice_filters", "pitch": 0.0, "formant": 0.0, "strength": 0.9, "intensity": 0.7, "desc": "Tall cathedral hall sustain"},
    {"id": "room", "name": "Room", "category": "voice_filters", "pitch": 0.0, "formant": 0.0, "strength": 0.8, "intensity": 0.5, "desc": "Intimate natural studio ambience"},
    {"id": "underwater", "name": "Underwater", "category": "voice_filters", "pitch": -1.0, "formant": -2.0, "strength": 0.95, "intensity": 0.75, "desc": "Submerged 650Hz lowpass + liquid sway"},
    {"id": "whisper", "name": "Wispy Whisper", "category": "voice_filters", "pitch": 0.0, "formant": 1.2, "strength": 0.85, "intensity": 0.7, "desc": "Ethereal airy breath texture"},

    # --- Voice Characters ---
    {"id": "deep", "name": "Deep", "category": "voice_characters", "pitch": -4.0, "formant": -4.2, "strength": 0.95, "intensity": 0.65, "desc": "Low resonant baritone"},
    {"id": "booming", "name": "Booming Giant", "category": "voice_characters", "pitch": -7.0, "formant": -6.0, "strength": 0.95, "intensity": 0.75, "desc": "Colossal sub-heavy voice + hall"},
    {"id": "helium", "name": "Helium", "category": "voice_characters", "pitch": 6.5, "formant": 6.0, "strength": 0.95, "intensity": 0.7, "desc": "High bright chipmunk lift"},
    {"id": "bright", "name": "Teenager / Bright", "category": "voice_characters", "pitch": 3.0, "formant": 3.8, "strength": 0.9, "intensity": 0.55, "desc": "Youthful lighter timbre"},
    {"id": "octave_down", "name": "Octave Down", "category": "voice_characters", "pitch": -12.0, "formant": -3.5, "strength": 0.95, "intensity": 0.7, "desc": "Full octave pitch drop"},
    {"id": "octave_up", "name": "Octave Up", "category": "voice_characters", "pitch": 12.0, "formant": 3.5, "strength": 0.95, "intensity": 0.7, "desc": "Full octave pitch lift"},
    {"id": "robotic", "name": "Flat Bot", "category": "voice_characters", "pitch": 0.0, "formant": -1.0, "strength": 0.9, "intensity": 0.75, "desc": "Metallic comb-filter android"},
    {"id": "cute_droid", "name": "Cute Droid", "category": "voice_characters", "pitch": 4.5, "formant": 4.5, "strength": 0.9, "intensity": 0.7, "desc": "Playful high-pitched synth droid"},
    {"id": "alien_radio", "name": "Alien Radio", "category": "voice_characters", "pitch": -2.0, "formant": 5.0, "strength": 0.95, "intensity": 0.8, "desc": "Ring-modulated extraterrestrial comms"},
    {"id": "dark_dragon", "name": "Dark Dragon", "category": "voice_characters", "pitch": -8.0, "formant": -7.5, "strength": 0.95, "intensity": 0.85, "desc": "Growling demonic sub-bass + cavern"},
    {"id": "phantom", "name": "Phantom", "category": "voice_characters", "pitch": -2.0, "formant": -3.0, "strength": 0.9, "intensity": 0.8, "desc": "Ghostly wide chorus + haunting hall"},
    {"id": "glitchy", "name": "Glitchy", "category": "voice_characters", "pitch": 0.0, "formant": 1.0, "strength": 0.9, "intensity": 0.8, "desc": "Rhythmic micro-stutter & bit-crush"},
    {"id": "skipping", "name": "Skipping", "category": "voice_characters", "pitch": 0.0, "formant": 0.0, "strength": 0.9, "intensity": 0.75, "desc": "Choppy gated tremolo pulse"},

    # --- Speech to Song / Musical ---
    {"id": "cyber_singer", "name": "Cyber Singer", "category": "speech_to_song", "pitch": 0.0, "formant": 1.5, "strength": 0.9, "intensity": 0.75, "desc": "Futuristic shiny vocoder + stereo glow"},
    {"id": "vocoder", "name": "Magic Chords", "category": "speech_to_song", "pitch": 0.0, "formant": 0.0, "strength": 0.92, "intensity": 0.85, "desc": "14-band rich chordal vocoder"},
    {"id": "harmony_bot", "name": "Harmony Bot", "category": "speech_to_song", "pitch": 0.0, "formant": 0.5, "strength": 0.88, "intensity": 0.7, "desc": "Stacked 3rd + 5th synthetic harmony"},
    {"id": "ethereal_choir", "name": "Ethereal Choir", "category": "speech_to_song", "pitch": 0.0, "formant": 2.0, "strength": 0.9, "intensity": 0.8, "desc": "Lush angelic choir spread + hall"},
    {"id": "cyber_pulse", "name": "Cyber Pulse", "category": "speech_to_song", "pitch": 0.0, "formant": 0.0, "strength": 0.9, "intensity": 0.8, "desc": "Tempo-pulsed synth trance gate"},
]

PRESET_BY_ID: Dict[str, Dict[str, Any]] = {p["id"]: p for p in VOICE_CHANGER_PRESETS}


def _bitcrush(x: np.ndarray, bits: float = 6.0, downsample: int = 4) -> np.ndarray:
    step = 2.0 / max(2.0, (2.0 ** bits))
    crushed = np.round(x / step) * step
    if downsample > 1 and len(crushed) > downsample:
        idx = (np.arange(len(crushed)) // downsample) * downsample
        crushed = crushed[idx]
    return crushed.astype(np.float32)


def _vocoder_mono(mono: np.ndarray, sr: int, freqs: tuple[float, ...], intensity: float) -> np.ndarray:
    n = len(mono)
    t = np.arange(n, dtype=np.float32) / sr
    carrier = np.zeros(n, dtype=np.float32)
    scale = 1.0 / max(1, len(freqs))
    for f0 in freqs:
        p = (f0 * t) % 1.0
        carrier += (2.0 * p - 1.0) * scale
    band_edges = np.geomspace(120.0, 6800.0, 15)
    voc = np.zeros(n, dtype=np.float32)
    nyq = sr * 0.5
    b_env, a_env = signal.butter(2, min(0.45, 35.0 / nyq), btype="low")
    for bi in range(14):
        lo = max(0.002, band_edges[bi] / nyq)
        hi = min(0.95, band_edges[bi + 1] / nyq)
        if hi <= lo + 0.001:
            continue
        sos = signal.butter(2, [lo, hi], btype="band", output="sos")
        mod_band = signal.sosfilt(sos, mono)
        env = np.maximum(0.0, signal.lfilter(b_env, a_env, np.abs(mod_band)))
        car_band = signal.sosfilt(sos, carrier)
        voc += car_band * env * (4.0 + 1.5 * intensity)
    return np.tanh(voc * 1.4).astype(np.float32)


def apply_capcut_voice_changer(
    stereo: np.ndarray,
    cfg: VoiceChangerConfig,
    sr: int = SAMPLE_RATE,
    bpm: float = 120.0,
) -> np.ndarray:
    """CapCut-style multi-preset Voice Changer with Strength, Pitch, Timbre/Formant & Intensity."""
    if stereo.ndim == 1:
        stereo = np.stack([stereo, stereo], axis=-1)
    dry = stereo.astype(np.float32)
    if not cfg.enabled or cfg.mode in ("off", "original", ""):
        return dry

    preset = PRESET_BY_ID.get(cfg.mode, PRESET_BY_ID["off"])
    strength = float(max(0.0, min(1.0, cfg.strength)))
    intensity = float(max(0.0, min(1.0, cfg.intensity)))
    if strength <= 0.005:
        return dry

    # Use user slider if tweaked, otherwise preset default
    pitch_st = float(cfg.pitch_shift_st)
    formant_st = float(cfg.formant_shift_st)
    if abs(pitch_st) < 0.05 and abs(preset["pitch"]) >= 0.05:
        pitch_st = float(preset["pitch"])
    if abs(formant_st) < 0.05 and abs(preset["formant"]) >= 0.05:
        formant_st = float(preset["formant"])

    mono = np.mean(dry, axis=1).astype(np.float32)
    out_mono = mono.copy()
    n = len(out_mono)
    t = np.arange(n, dtype=np.float32) / sr
    nyq = sr * 0.5
    mode = cfg.mode

    # 1. Pitch & Formant (Timbre) Shifting via TD-PSOLA
    if abs(pitch_st) > 0.05 or abs(formant_st) > 0.05:
        times, f0_raw, voiced = detect_pitch_yin(mono, sr=sr)
        ratio = 2.0 ** (pitch_st / 12.0)
        f0_tgt = f0_raw * ratio
        out_mono = psola_pitch_formant_shift(
            mono,
            f0_src_frames=f0_raw,
            f0_tgt_frames=f0_tgt,
            voiced_frames=voiced,
            times_frames=times,
            sr=sr,
            formant_shift_st=formant_st,
        )

    # 2. Mode-specific mono shaping
    if mode in ("robotic", "cute_droid") or (cfg.robot_mix > 0.05 and mode not in ("vocoder", "cyber_singer")):
        car_hz = 220.0 if mode == "cute_droid" else 130.81
        carrier = np.sin(2.0 * np.pi * car_hz * t) + 0.45 * np.sin(2.0 * np.pi * car_hz * 2.0 * t)
        d_n = max(16, int(sr / (car_hz * 1.12)))
        comb = out_mono.copy()
        if n > d_n:
            comb[d_n:] += (0.45 + 0.35 * intensity) * out_mono[:-d_n]
        robot = 0.6 * (out_mono * carrier) + 0.4 * comb
        rm = max(cfg.robot_mix, 0.5 + 0.4 * intensity)
        out_mono = out_mono * (1.0 - rm) + robot * rm

    elif mode == "alien_radio":
        wobble = 65.0 + 45.0 * np.sin(2.0 * np.pi * (3.5 + 4.0 * intensity) * t)
        phase = 2.0 * np.pi * np.cumsum(wobble) / sr
        ring = out_mono * np.sin(phase)
        sos = signal.butter(3, [350.0 / nyq, 3400.0 / nyq], btype="band", output="sos")
        out_mono = signal.sosfilt(sos, 0.35 * out_mono + 0.85 * ring).astype(np.float32)

    elif mode in ("vocoder", "cyber_singer"):
        freqs = (130.81, 196.0, 261.63, 329.63) if mode == "vocoder" else (146.83, 220.0, 293.66)
        voc = _vocoder_mono(out_mono, sr, freqs, intensity)
        mix_v = 0.55 + 0.4 * intensity if mode == "cyber_singer" else 0.7 + 0.25 * intensity
        out_mono = out_mono * (1.0 - mix_v) + voc * mix_v

    elif mode == "harmony_bot":
        times, f0_raw, voiced = detect_pitch_yin(out_mono, sr=sr)
        third = psola_pitch_formant_shift(out_mono, f0_raw, f0_raw * (2.0 ** (4.0 / 12.0)), voiced, times, sr, 0.5)
        fifth = psola_pitch_formant_shift(out_mono, f0_raw, f0_raw * (2.0 ** (7.0 / 12.0)), voiced, times, sr, 1.0)
        w = 0.32 + 0.28 * intensity
        out_mono = (out_mono + third * w + fifth * (w * 0.85)) / (1.0 + 1.2 * w)

    elif mode in ("telephone", "radio", "1950s_announcer", "pa_announcer"):
        lo_hz, hi_hz = (
            (360.0, 3100.0) if mode == "telephone"
            else (450.0, 2900.0) if mode == "radio"
            else (260.0, 3900.0) if mode == "1950s_announcer"
            else (320.0, 4400.0)
        )
        sos = signal.butter(3, [lo_hz / nyq, hi_hz / nyq], btype="band", output="sos")
        out_mono = signal.sosfilt(sos, out_mono).astype(np.float32)
        if mode == "radio":
            rng = np.random.default_rng(42)
            static = rng.standard_normal(n).astype(np.float32) * (0.008 + 0.015 * intensity)
            out_mono = np.tanh((out_mono + static) * (1.8 + 1.5 * intensity)).astype(np.float32)

    elif mode == "underwater":
        cutoff = max(280.0, 760.0 - 320.0 * intensity)
        sos = signal.butter(4, cutoff / nyq, btype="low", output="sos")
        lfo = 0.72 + 0.28 * np.sin(2.0 * np.pi * (1.8 + 1.5 * intensity) * t)
        out_mono = (signal.sosfilt(sos, out_mono) * lfo).astype(np.float32)

    elif mode == "whisper":
        rng = np.random.default_rng(77)
        noise = rng.standard_normal(n).astype(np.float32)
        b_env, a_env = signal.butter(2, 45.0 / nyq, btype="low")
        env = np.maximum(0.0, signal.lfilter(b_env, a_env, np.abs(out_mono)))
        sos_bp = signal.butter(2, [650.0 / nyq, 6500.0 / nyq], btype="band", output="sos")
        breath = signal.sosfilt(sos_bp, noise) * env * (2.6 + 1.8 * intensity)
        out_mono = ((1.0 - 0.7 * intensity) * out_mono + (0.4 + 0.55 * intensity) * breath).astype(np.float32)

    elif mode in ("lofi", "broken_mic"):
        bits = 8.0 - 3.5 * intensity if mode == "lofi" else 4.5 - 1.8 * intensity
        ds = max(2, int(3 + 4 * intensity)) if mode == "lofi" else max(3, int(5 + 7 * intensity))
        out_mono = _bitcrush(out_mono, bits=bits, downsample=ds)
        sos = signal.butter(2, [180.0 / nyq, (3800.0 if mode == "lofi" else 2800.0) / nyq], btype="band", output="sos")
        out_mono = signal.sosfilt(sos, out_mono).astype(np.float32)
        if mode == "broken_mic":
            rng = np.random.default_rng(99)
            gate_len = max(256, int(0.04 * sr))
            mask = np.repeat((rng.random(n // gate_len + 1) > (0.12 + 0.22 * intensity)).astype(np.float32), gate_len)[:n]
            out_mono = out_mono * mask

    elif mode in ("glitchy", "skipping", "cyber_pulse"):
        rate_hz = (bpm / 60.0) * (4.0 if mode == "cyber_pulse" else 6.0 if mode == "skipping" else 10.0)
        sq = (np.sin(2.0 * np.pi * rate_hz * t) >= 0).astype(np.float32)
        b_sm, a_sm = signal.butter(1, 140.0 / nyq, btype="low")
        env = np.clip(signal.lfilter(b_sm, a_sm, sq), 0.08, 1.0).astype(np.float32)
        if mode == "glitchy":
            out_mono = _bitcrush(out_mono, bits=7.0, downsample=3) * env
        else:
            out_mono = out_mono * (1.0 - intensity + intensity * env)

    # Convert to stereo for spatial & tonal FX
    wet = np.stack([out_mono, out_mono], axis=-1).astype(np.float32)

    # 3. EQ, Compression, Saturation, Chorus, Delay, Reverb per preset
    if mode in ("bass_boost", "booming", "dark_dragon"):
        b, a = _rbj_biquad("lowshelf", 130.0, sr, q=0.707, gain_db=4.5 + 5.0 * intensity)
        wet = _apply_biquad(wet, b, a)
    if mode in ("studio_mic", "crystal_clear", "sweet"):
        b, a = _rbj_biquad("hpf", 85.0, sr, q=0.707)
        wet = _apply_biquad(wet, b, a)
        b, a = _rbj_biquad("peak", 3200.0, sr, q=1.1, gain_db=2.5 + 2.5 * intensity)
        wet = _apply_biquad(wet, b, a)
        b, a = _rbj_biquad("highshelf", 9500.0, sr, q=0.707, gain_db=2.0 + 3.0 * intensity)
        wet = _apply_biquad(wet, b, a)
        wet = fx_compressor(wet, {"threshold_db": -18.0, "ratio": 3.5, "attack_ms": 8.0, "release_ms": 90.0, "makeup_db": 2.5}, sr)

    drive_amt = max(float(cfg.drive), 0.72 * intensity if mode in ("distorted_mic", "dark_dragon") else 0.35 * intensity if mode in ("radio", "pa_announcer", "1950s_announcer") else 0.0)
    if drive_amt > 0.05:
        wet = fx_saturation(wet, {"drive": drive_amt, "tone": 0.62, "mode": "crunch", "mix": 0.85}, sr)

    if mode in ("sweet", "phantom", "ethereal_choir", "cyber_singer", "harmony_bot"):
        wet = fx_chorus(wet, {"rate_hz": 1.1 + 1.0 * intensity, "depth_ms": 4.0 + 5.0 * intensity, "voices": 3, "mix": 0.35 + 0.3 * intensity}, sr)

    if mode in ("echo", "infinite_echoes", "radiant_echo", "pa_announcer"):
        fb = 0.72 if mode == "infinite_echoes" else 0.48 if mode == "radiant_echo" else 0.18 if mode == "pa_announcer" else 0.38
        div = "1/16" if mode == "pa_announcer" else "1/8D" if mode == "radiant_echo" else "1/4"
        wet = fx_delay(
            wet,
            {"division": div, "feedback": min(0.85, fb * (0.6 + 0.5 * intensity)), "ping_pong": mode != "pa_announcer", "filter_hz": 4200.0, "mix": 0.25 + 0.38 * intensity},
            bpm=bpm,
            sr=sr,
        )

    if mode in ("cave", "church", "room", "phantom", "ethereal_choir", "booming", "dark_dragon"):
        style = "cathedral" if mode in ("church", "ethereal_choir") else "hall" if mode in ("cave", "phantom", "dark_dragon", "booming") else "room"
        decay = 3.8 if mode in ("cave", "church", "ethereal_choir") else 2.6 if mode in ("phantom", "dark_dragon", "booming") else 1.05
        wet = fx_reverb(
            wet,
            {"style": style, "decay_s": decay, "predelay_ms": 28.0 if mode != "room" else 10.0, "damping": 0.35, "mix": 0.28 + 0.45 * intensity},
            sr=sr,
        )

    # Loudness-safe wet/dry blend via Strength slider
    out = dry * (1.0 - strength) + wet * strength
    pk = float(np.max(np.abs(out))) if len(out) else 0.0
    if pk > 0.96:
        out = out * (0.96 / pk)
    return out.astype(np.float32)
