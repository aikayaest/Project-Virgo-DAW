from __future__ import annotations

import math
from typing import Dict, List, Optional

import numpy as np
from scipy import signal

from config import SAMPLE_RATE
from models import SynthParams
from music_theory import midi_to_hz


def _osc_wave(phase: np.ndarray, wave: str, wt_pos: float = 0.35) -> np.ndarray:
    """Generate clean normalized waveform from phase in radians."""
    p_norm = (phase / (2.0 * np.pi)) % 1.0
    if wave == "sine":
        return np.sin(phase)
    if wave == "triangle":
        return 2.0 * np.abs(2.0 * p_norm - 1.0) - 1.0
    if wave == "sawtooth":
        # Soft-bandlimited sawtooth blend
        return (2.0 * p_norm - 1.0) * 0.85 + 0.15 * np.sin(phase)
    if wave == "square":
        return np.tanh(np.sin(phase) * 5.0)
    if wave == "warm_saw":
        return (
            0.55 * np.sin(phase)
            + 0.28 * np.sin(2.0 * phase)
            + 0.16 * np.sin(3.0 * phase)
            + 0.09 * np.sin(4.0 * phase)
            + 0.05 * np.sin(5.0 * phase)
        )
    if wave == "glass":
        return (
            0.6 * np.sin(phase)
            + 0.25 * np.sin(3.0 * phase + wt_pos * 2.0)
            + 0.18 * np.sin(5.0 * phase)
            + 0.12 * np.sin(7.0 * phase)
        )
    if wave == "organ":
        return (
            0.55 * np.sin(phase)
            + 0.45 * np.sin(2.0 * phase)
            + 0.3 * np.sin(3.0 * phase)
            + 0.22 * np.sin(4.0 * phase)
            + 0.12 * np.sin(6.0 * phase)
        ) * 0.65
    if wave == "choir":
        return (
            0.5 * np.sin(phase)
            + 0.35 * np.sin(2.0 * phase + 0.4)
            + 0.28 * np.sin(3.0 * phase + 0.9)
            + 0.15 * np.sin(5.0 * phase)
        ) * 0.72
    return np.sin(phase)


def _adsr(
    n_samples: int,
    hold_samples: int,
    attack: float,
    decay: float,
    sustain: float,
    release: float,
    sr: int,
) -> np.ndarray:
    env = np.zeros(n_samples, dtype=np.float32)
    att_n = max(1, int(round(attack * sr)))
    dec_n = max(1, int(round(decay * sr)))
    hold_end = min(n_samples, max(1, hold_samples))

    a_end = min(att_n, hold_end)
    if a_end > 0:
        env[:a_end] = np.linspace(0.0, 1.0, a_end, dtype=np.float32)

    if a_end < hold_end:
        d_end = min(a_end + dec_n, hold_end)
        if d_end > a_end:
            env[a_end:d_end] = np.linspace(1.0, sustain, d_end - a_end, dtype=np.float32)
        if d_end < hold_end:
            env[d_end:hold_end] = sustain

    if hold_end < n_samples:
        rel_n = n_samples - hold_end
        start_val = float(env[hold_end - 1]) if hold_end > 0 else sustain
        t_rel = np.arange(rel_n, dtype=np.float32) / max(1.0, release * sr)
        env[hold_end:] = start_val * np.exp(-4.5 * t_rel)
    return env


def _lfo_wave(t: np.ndarray, rate: float, shape: str) -> np.ndarray:
    ph = 2.0 * np.pi * rate * t
    if shape == "triangle":
        p = (rate * t) % 1.0
        return 2.0 * np.abs(2.0 * p - 1.0) - 1.0
    if shape == "square":
        return np.where(np.sin(ph) >= 0.0, 1.0, -1.0)
    if shape == "sawtooth":
        return 2.0 * ((rate * t) % 1.0) - 1.0
    return np.sin(ph)


def _apply_tv_filter(
    audio: np.ndarray,
    cutoff_curve: np.ndarray,
    resonance: float,
    filter_type: str,
    sr: int,
) -> np.ndarray:
    """Block-processed time-varying state-variable / biquad filter (clean & fast)."""
    n = len(audio)
    out = np.zeros_like(audio)
    block = 256
    q = max(0.35, min(14.0, resonance))
    zi = None
    btype = {"lowpass": "low", "highpass": "high", "bandpass": "band"}.get(
        filter_type, "low"
    )
    nyq = sr * 0.5

    for i in range(0, n, block):
        j = min(n, i + block)
        fc = float(np.mean(cutoff_curve[i:j]))
        fc = max(35.0, min(nyq * 0.92, fc))
        w0 = 2.0 * math.pi * fc / sr
        alpha = math.sin(w0) / (2.0 * q)
        cos_w0 = math.cos(w0)

        if btype == "low":
            b0 = (1.0 - cos_w0) * 0.5
            b1 = 1.0 - cos_w0
            b2 = (1.0 - cos_w0) * 0.5
        elif btype == "high":
            b0 = (1.0 + cos_w0) * 0.5
            b1 = -(1.0 + cos_w0)
            b2 = (1.0 + cos_w0) * 0.5
        else:
            b0 = alpha
            b1 = 0.0
            b2 = -alpha

        a0 = 1.0 + alpha
        a1 = -2.0 * cos_w0
        a2 = 1.0 - alpha

        b = np.array([b0 / a0, b1 / a0, b2 / a0], dtype=np.float64)
        a = np.array([1.0, a1 / a0, a2 / a0], dtype=np.float64)

        if zi is None:
            zi = signal.lfilter_zi(b, a) * float(audio[i])
        y, zi = signal.lfilter(b, a, audio[i:j].astype(np.float64), zi=zi)
        out[i:j] = y.astype(np.float32)
    return out


def render_synth_notes(
    notes: List[Dict[str, object]],
    params: SynthParams,
    total_samples: int,
    bpm: float,
    sample_rate: int = SAMPLE_RATE,
    cutoff_automation: Optional[np.ndarray] = None,
) -> np.ndarray:
    """Render polyphonic Multi-Mode Synthesizer notes into stereo float32 (N, 2)."""
    out = np.zeros((total_samples, 2), dtype=np.float32)
    if not notes:
        return out

    sec_per_beat = 60.0 / max(20.0, bpm)
    rng = np.random.default_rng(101)
    unison = max(1, min(5, params.unison_voices))
    if unison == 1:
        detune_offsets = [0.0]
        voice_pans = [0.0]
    else:
        detune_offsets = np.linspace(
            -params.unison_detune_cents, params.unison_detune_cents, unison
        ).tolist()
        voice_pans = np.linspace(-0.75, 0.75, unison).tolist()

    for n in notes:
        pitch = int(n["pitch"])
        vel = int(n.get("velocity", 100))
        start_s = float(n["start_beat"]) * sec_per_beat
        dur_s = max(0.03, float(n["duration_beat"]) * sec_per_beat)
        start_idx = int(round(start_s * sample_rate))
        if start_idx >= total_samples:
            continue

        hold_samples = int(round(dur_s * sample_rate))
        rel_samples = int(round(params.release * sample_rate))
        note_len = min(total_samples - start_idx, hold_samples + rel_samples)
        if note_len <= 4:
            continue

        t = np.arange(note_len, dtype=np.float32) / sample_rate
        base_freq = midi_to_hz(pitch)
        vel_gain = (vel / 127.0) ** 1.3

        lfo = _lfo_wave(t, params.lfo_rate, params.lfo_shape) * params.lfo_depth
        pitch_mod = (
            (2.0 ** (lfo * 0.5 / 12.0)) if params.lfo_target == "pitch" else np.ones_like(t)
        )

        stereo_note = np.zeros((note_len, 2), dtype=np.float32)

        for u_idx in range(unison):
            cents = detune_offsets[u_idx]
            u_ratio = 2.0 ** (cents / 1200.0)
            freq1 = base_freq * u_ratio * pitch_mod
            phase1 = 2.0 * np.pi * np.cumsum(freq1) / sample_rate

            if params.mode == "fm":
                mod_freq = freq1 * params.fm_ratio
                mod_phase = 2.0 * np.pi * np.cumsum(mod_freq) / sample_rate
                idx_mod = params.fm_index * (
                    1.0 + (0.6 * lfo if params.lfo_target == "fm" else 0.0)
                )
                # Decay FM index slightly over note for musical clarity
                fm_env = 0.45 + 0.55 * np.exp(-t / max(0.05, params.decay))
                voice_sig = np.sin(phase1 + idx_mod * fm_env * np.sin(mod_phase))
                if params.osc2_mix > 0.01:
                    f2 = (
                        freq1
                        * (2.0 ** (params.osc2_semitones / 12.0))
                        * (2.0 ** (params.osc2_detune_cents / 1200.0))
                    )
                    p2 = 2.0 * np.pi * np.cumsum(f2) / sample_rate
                    voice_sig = (1.0 - params.osc2_mix) * voice_sig + params.osc2_mix * _osc_wave(
                        p2, params.osc2_wave, params.wavetable_pos
                    )
            elif params.mode == "wavetable":
                w1 = _osc_wave(phase1, params.osc1_wave, params.wavetable_pos)
                w2 = _osc_wave(phase1, params.osc2_wave, params.wavetable_pos)
                morph = np.clip(
                    params.wavetable_pos + (0.3 * lfo if params.lfo_target == "fm" else 0.0),
                    0.0,
                    1.0,
                )
                voice_sig = (1.0 - morph) * w1 + morph * w2
                if params.osc2_mix > 0.01 and params.osc2_semitones != 0:
                    f2 = (
                        freq1
                        * (2.0 ** (params.osc2_semitones / 12.0))
                        * (2.0 ** (params.osc2_detune_cents / 1200.0))
                    )
                    p2 = 2.0 * np.pi * np.cumsum(f2) / sample_rate
                    voice_sig = (1.0 - params.osc2_mix * 0.6) * voice_sig + (
                        params.osc2_mix * 0.6
                    ) * _osc_wave(p2, params.osc2_wave, params.wavetable_pos)
            else:  # subtractive
                v1 = _osc_wave(phase1, params.osc1_wave)
                f2 = (
                    freq1
                    * (2.0 ** (params.osc2_semitones / 12.0))
                    * (2.0 ** (params.osc2_detune_cents / 1200.0))
                )
                p2 = 2.0 * np.pi * np.cumsum(f2) / sample_rate
                v2 = _osc_wave(p2, params.osc2_wave)
                voice_sig = (1.0 - params.osc2_mix) * v1 + params.osc2_mix * v2

            # Sub-oscillator & noise
            if params.sub_osc_level > 0.005:
                sub_p = phase1 * 0.5
                voice_sig = voice_sig + params.sub_osc_level * np.sin(sub_p)
            if params.noise_level > 0.005:
                voice_sig = voice_sig + params.noise_level * rng.standard_normal(note_len).astype(
                    np.float32
                )

            pan = voice_pans[u_idx]
            pan_rad = (pan + 1.0) * 0.25 * math.pi
            stereo_note[:, 0] += voice_sig.astype(np.float32) * math.cos(pan_rad)
            stereo_note[:, 1] += voice_sig.astype(np.float32) * math.sin(pan_rad)

        stereo_note /= math.sqrt(unison)

        # Filter envelope + LFO + automation
        f_env = _adsr(
            note_len,
            hold_samples,
            params.filter_attack,
            params.filter_decay,
            params.filter_sustain,
            params.filter_release,
            sample_rate,
        )
        base_cut = np.full(note_len, params.filter_cutoff, dtype=np.float32)
        if cutoff_automation is not None:
            auto_slice = cutoff_automation[start_idx : start_idx + note_len]
            # Automation value 0..1 maps exponentially from 80Hz to 16000Hz
            base_cut = 80.0 * (200.0 ** auto_slice)
        cutoff_curve = base_cut + params.filter_env_amount * f_env
        if params.lfo_target == "filter":
            cutoff_curve = cutoff_curve * (1.0 + 0.65 * lfo)
        cutoff_curve = np.clip(cutoff_curve, 40.0, 18000.0)

        stereo_note[:, 0] = _apply_tv_filter(
            stereo_note[:, 0], cutoff_curve, params.filter_resonance, params.filter_type, sample_rate
        )
        stereo_note[:, 1] = _apply_tv_filter(
            stereo_note[:, 1], cutoff_curve, params.filter_resonance, params.filter_type, sample_rate
        )

        # Amp ADSR + LFO tremolo/auto-pan
        amp_env = _adsr(
            note_len,
            hold_samples,
            params.attack,
            params.decay,
            params.sustain,
            params.release,
            sample_rate,
        )
        if params.lfo_target == "amp":
            amp_env = amp_env * np.clip(1.0 - 0.5 * params.lfo_depth + 0.5 * lfo, 0.1, 1.2)

        gain_total = float(vel_gain * params.gain * 0.48)
        if params.lfo_target == "pan":
            p_ang = (np.clip(lfo, -1.0, 1.0) + 1.0) * 0.25 * np.pi
            stereo_note[:, 0] *= amp_env * np.cos(p_ang) * gain_total * 1.35
            stereo_note[:, 1] *= amp_env * np.sin(p_ang) * gain_total * 1.35
        else:
            stereo_note[:, 0] *= amp_env * gain_total
            stereo_note[:, 1] *= amp_env * gain_total

        out[start_idx : start_idx + note_len] += stereo_note

    return out
