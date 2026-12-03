from __future__ import annotations

import math
from pathlib import Path
from typing import List, Optional, Tuple

import numpy as np
import soundfile as sf
from scipy import signal

from config import SAMPLE_RATE
from dsp.fx_engine import (
    _apply_biquad,
    _rbj_biquad,
    fx_compressor,
    fx_delay,
    fx_reverb,
    fx_saturation,
)
from dsp.pitch_engine import (
    apply_autotune_audio,
    detect_pitch_yin,
    psola_pitch_formant_shift,
)
from dsp.voice_changer_presets import apply_capcut_voice_changer
from models import AutoTuneConfig, PitchCurvePoint, VocalChainConfig, VoiceChangerConfig
from music_theory import diatonic_shift_midi, hz_to_midi, midi_to_hz


def apply_voice_changer(
    stereo: np.ndarray,
    cfg: VoiceChangerConfig,
    sr: int = SAMPLE_RATE,
    bpm: float = 120.0,
) -> np.ndarray:
    """CapCut-style multi-preset DSP Voice Changer."""
    return apply_capcut_voice_changer(stereo, cfg, sr=sr, bpm=bpm)


def _noise_gate(stereo: np.ndarray, thresh_db: float, sr: int) -> np.ndarray:
    thresh = 10.0 ** (thresh_db / 20.0)
    hop = 64
    n = len(stereo)
    if n == 0:
        return stereo
    nb = (n + hop - 1) // hop
    pad = nb * hop - n
    rms_mono = np.sqrt(np.mean(stereo ** 2, axis=1))
    if pad > 0:
        rms_mono = np.pad(rms_mono, (0, pad))
    blk = np.mean(rms_mono.reshape(nb, hop), axis=1)

    att_c = math.exp(-((hop / sr) * 1000.0) / 5.0)
    rel_c = math.exp(-((hop / sr) * 1000.0) / 110.0)
    g = np.ones(nb, dtype=np.float64)
    cur = 1.0
    for i in range(nb):
        tgt = 1.0 if blk[i] >= thresh else 0.06
        c = att_c if tgt > cur else rel_c
        cur = c * cur + (1.0 - c) * tgt
        g[i] = cur
    g_full = np.interp(
        np.arange(n, dtype=np.float64) / hop, np.arange(nb, dtype=np.float64), g
    ).astype(np.float32)
    return (stereo * g_full[:, None]).astype(np.float32)


def _de_esser(stereo: np.ndarray, amount: float, sr: int) -> np.ndarray:
    if amount <= 0.01 or len(stereo) < 64:
        return stereo
    nyq = sr * 0.5
    sos = signal.butter(2, [4800.0 / nyq, min(0.92, 9500.0 / nyq)], btype="band", output="sos")
    sib = signal.sosfilt(sos, stereo, axis=0).astype(np.float32)
    env = np.max(np.abs(sib), axis=1)
    # Smooth envelope
    b_l, a_l = signal.butter(1, 30.0 / nyq, btype="low")
    env = np.maximum(0.0, signal.lfilter(b_l, a_l, env))
    thresh = 0.06 * (1.1 - 0.7 * amount)
    red = np.where(env > thresh, (thresh / np.maximum(env, 1e-6)) ** (0.4 + 0.5 * amount), 1.0)
    # Subtract excess sibilance cleanly
    return (stereo - sib * (1.0 - red)[:, None] * (0.85 * amount)).astype(np.float32)


def _generate_harmony_layer(
    stereo: np.ndarray,
    mode: str,
    spread: float,
    project_key: str,
    project_scale: str,
    sr: int,
) -> np.ndarray:
    mono = np.mean(stereo, axis=1).astype(np.float32)
    n = len(mono)
    if n < 128:
        return np.zeros_like(stereo)

    if mode == "unison_double":
        # Classic studio micro-pitch + Haas stereo double
        times, f0, voiced = detect_pitch_yin(mono, sr=sr)
        left = psola_pitch_formant_shift(mono, f0, f0 * (2.0 ** (9.0 / 1200.0)), voiced, times, sr, 0.3)
        right = psola_pitch_formant_shift(mono, f0, f0 * (2.0 ** (-9.0 / 1200.0)), voiced, times, sr, -0.3)
        d1 = int(0.014 * sr)
        d2 = int(0.023 * sr)
        left = np.roll(left, d1)
        left[:d1] = 0.0
        right = np.roll(right, d2)
        right[:d2] = 0.0
    else:
        times, f0, voiced = detect_pitch_yin(mono, sr=sr)
        f0_harm = f0.copy()
        for i in range(len(f0)):
            if voiced[i] and f0[i] > 50.0:
                m = int(round(hz_to_midi(f0[i])))
                if mode == "third_up":
                    hm = diatonic_shift_midi(m, 2, project_key, project_scale)
                elif mode == "third_down":
                    hm = diatonic_shift_midi(m, -2, project_key, project_scale)
                elif mode == "fifth_up":
                    hm = m + 7
                else:  # octave_up
                    hm = m + 12
                f0_harm[i] = midi_to_hz(float(hm))
        harm = psola_pitch_formant_shift(mono, f0, f0_harm, voiced, times, sr, formant_shift_st=0.5)
        d_r = int(0.018 * sr)
        left = harm
        right = np.roll(harm, d_r)
        right[:d_r] = 0.0

    mid = 0.5 * (left + right)
    side = 0.5 * (left - right) * max(0.2, min(1.5, spread * 1.25))
    return np.stack([mid + side, mid - side], axis=-1).astype(np.float32)


def apply_vocal_chain(
    stereo: np.ndarray,
    cfg: VocalChainConfig,
    project_key: str = "C",
    project_scale: str = "minor",
    bpm: float = 120.0,
    sr: int = SAMPLE_RATE,
) -> np.ndarray:
    """Full Studio Vocal Mastering Chain: Gate -> De-Ess -> Vocal EQ -> Comp -> Warmth -> Harmony -> Space."""
    if stereo.ndim == 1:
        stereo = np.stack([stereo, stereo], axis=-1)
    if not cfg.enabled:
        return stereo.astype(np.float32)

    x = stereo.astype(np.float32)
    # 1. Noise Gate
    x = _noise_gate(x, cfg.noise_gate_db, sr)
    # 2. De-Esser
    x = _de_esser(x, cfg.de_esser_amount, sr)
    # 3. Sculpted Vocal EQ
    b, a = _rbj_biquad("hpf", cfg.eq_hpf_hz, sr, q=0.707)
    x = _apply_biquad(x, b, a)
    if abs(cfg.eq_warmth_db) > 0.05:
        b, a = _rbj_biquad("peak", 210.0, sr, q=1.0, gain_db=cfg.eq_warmth_db)
        x = _apply_biquad(x, b, a)
    if abs(cfg.eq_presence_db) > 0.05:
        b, a = _rbj_biquad("peak", 3200.0, sr, q=1.1, gain_db=cfg.eq_presence_db)
        x = _apply_biquad(x, b, a)
    if abs(cfg.eq_air_db) > 0.05:
        b, a = _rbj_biquad("highshelf", 10500.0, sr, q=0.707, gain_db=cfg.eq_air_db)
        x = _apply_biquad(x, b, a)

    # 4. Vocal Optical/FET Compressor
    x = fx_compressor(
        x,
        {
            "threshold_db": cfg.comp_threshold_db,
            "ratio": cfg.comp_ratio,
            "attack_ms": 8.0,
            "release_ms": 95.0,
            "makeup_db": 2.5,
        },
        sr,
    )
    # 5. Tape/Tube Warmth
    if cfg.warmth_drive > 0.02:
        x = fx_saturation(
            x,
            {"drive": cfg.warmth_drive, "tone": 0.72, "mode": "tube_amp", "mix": 0.55},
            sr,
        )
    # 6. Double-Track / Diatonic Harmony Layer
    if cfg.harmony_enabled and cfg.harmony_mix > 0.02:
        harm = _generate_harmony_layer(
            x, cfg.harmony_mode, cfg.harmony_spread, project_key, project_scale, sr
        )
        x = x + harm * float(cfg.harmony_mix)

    # 7. Vocal Delay & Reverb Sends
    if cfg.delay_send > 0.01:
        x = fx_delay(
            x,
            {
                "division": "1/8D",
                "feedback": 0.28,
                "ping_pong": True,
                "filter_hz": 3200.0,
                "mix": min(0.45, cfg.delay_send * 0.65),
            },
            bpm=bpm,
            sr=sr,
        )
    if cfg.reverb_send > 0.01:
        x = fx_reverb(
            x,
            {
                "style": "plate",
                "decay_s": 1.85,
                "predelay_ms": 26.0,
                "damping": 0.42,
                "mix": min(0.55, cfg.reverb_send * 0.65),
            },
            sr=sr,
        )

    return np.clip(x, -0.98, 0.98).astype(np.float32)


def compute_waveform_peaks(audio: np.ndarray, num_bins: int = 240) -> List[float]:
    if len(audio) == 0:
        return []
    mono = np.mean(audio, axis=1) if audio.ndim == 2 else audio
    n = len(mono)
    bin_size = max(1, n // num_bins)
    peaks: List[float] = []
    for i in range(0, n, bin_size):
        seg = mono[i : i + bin_size]
        if len(seg) > 0:
            peaks.append(round(float(np.max(np.abs(seg))), 4))
    return peaks[:num_bins]


def _spectral_denoise(stereo: np.ndarray, amount: float, sr: int) -> np.ndarray:
    """Studio STFT Wiener background noise suppressor + rumble HPF (zero artifacts, works offline)."""
    amt = max(0.0, min(1.0, float(amount)))
    if amt <= 0.01 or len(stereo) < 512:
        return stereo.astype(np.float32)

    # 1. Remove sub-85 Hz AC hum, desk thumps & mic rumble
    b, a = _rbj_biquad("hpf", 85.0, sr, q=0.707)
    x = _apply_biquad(stereo.astype(np.float32), b, a)

    # 2. Adaptive STFT Wiener spectral subtraction per channel
    nperseg = 1024
    noverlap = 768
    alpha = 1.2 + amt * 2.8       # Over-subtraction factor
    floor = max(0.02, 0.28 * (1.0 - amt * 0.92))  # Residual spectral floor (avoids metallic musical noise)

    out_ch = []
    for ch in range(x.shape[1]):
        _, _, Z = signal.stft(x[:, ch], fs=sr, nperseg=nperseg, noverlap=noverlap, window="hann")
        mag = np.abs(Z)
        power = mag ** 2
        # Estimate noise spectrum from the quietest 25% of frames
        frame_e = np.mean(power, axis=0)
        q_cnt = max(2, int(len(frame_e) * 0.25))
        quiet_idx = np.argsort(frame_e)[:q_cnt]
        noise_psd = np.median(power[:, quiet_idx], axis=1, keepdims=True) + 1e-12

        # Smooth gain mask across time to eliminate watery artifacts
        gain = np.maximum(floor, 1.0 - alpha * (noise_psd / (power + 1e-12)))
        if gain.shape[1] >= 3:
            gain = signal.medfilt(gain, kernel_size=(1, 3))
        _, rec = signal.istft(Z * gain, fs=sr, nperseg=nperseg, noverlap=noverlap, window="hann")
        out_ch.append(rec[: len(x)].astype(np.float32))

    cleaned = np.stack(out_ch, axis=-1)
    # 3. Gentle breathing-gap gate scaled to noise floor
    return _noise_gate(cleaned, -52.0 + amt * 14.0, sr)


def process_vocal_clip_file(
    raw_path: Path,
    processed_path: Path,
    autotune: AutoTuneConfig,
    voice_changer: VoiceChangerConfig,
    vocal_chain: VocalChainConfig,
    project_key: str,
    project_scale: str,
    bpm: float,
) -> Tuple[Path, List[PitchCurvePoint], List[float], float]:
    """
    Non-destructive full post-record vocal pipeline:
    Always reads untouched `raw_path` -> Denoise -> Auto-Tune -> Voice Changer -> Vocal Chain -> writes `processed_path`.
    Returns (processed_path, pitch_curve, waveform_peaks, duration_seconds).
    """
    audio, sr = sf.read(str(raw_path), dtype="float32", always_2d=True)
    if audio.shape[1] == 1:
        audio = np.repeat(audio, 2, axis=1)
    elif audio.shape[1] > 2:
        audio = audio[:, :2]
    if sr != SAMPLE_RATE and len(audio) > 0:
        n_new = max(1, int(round(len(audio) * SAMPLE_RATE / sr)))
        audio = signal.resample(audio, n_new, axis=0).astype(np.float32)
        sr = SAMPLE_RATE

    # Step 0: Studio Spectral Denoise (clean room hum/fan/hiss BEFORE pitch detection!)
    denoise_amt = float(getattr(vocal_chain, "denoise_amount", 0.0) or 0.0)
    if denoise_amt > 0.01:
        audio = _spectral_denoise(audio, denoise_amt, sr=sr)

    # Step 1: Auto-Tune + Pitch Curve extraction
    x, curve = apply_autotune_audio(audio, autotune, project_key, project_scale, sr=sr)

    # Step 2: Voice Changer
    x = apply_voice_changer(x, voice_changer, sr=sr, bpm=bpm)

    # Step 3: Vocal Mastering Chain
    x = apply_vocal_chain(
        x,
        vocal_chain,
        project_key=project_key,
        project_scale=project_scale,
        bpm=bpm,
        sr=sr,
    )

    processed_path.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(processed_path), x, sr, subtype="PCM_24")
    peaks = compute_waveform_peaks(x, 240)
    dur_s = len(x) / float(sr)
    return processed_path, curve, peaks, dur_s
