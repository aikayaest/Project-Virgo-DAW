from __future__ import annotations

import math
from typing import List, Optional, Tuple

import numpy as np
from scipy import signal

from config import SAMPLE_RATE
from models import AutoTuneConfig, PitchCurvePoint
from music_theory import hz_to_midi, midi_to_hz, snap_midi_to_scale


def detect_pitch_yin(
    mono: np.ndarray,
    sr: int = SAMPLE_RATE,
    frame_size: int = 2048,
    hop_size: int = 256,
    fmin: float = 75.0,
    fmax: float = 950.0,
    threshold: float = 0.16,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """
    Fast vectorized YIN F0 estimator with parabolic interpolation.
    Returns (times_s, f0_hz, voiced_mask).
    """
    x = mono.astype(np.float64)
    n = len(x)
    if n < frame_size:
        x = np.pad(x, (0, frame_size - n))
        n = len(x)

    tau_min = max(2, int(sr / fmax))
    tau_max = min(frame_size // 2 - 2, int(sr / fmin))
    n_frames = max(1, 1 + (n - frame_size) // hop_size)

    times = np.zeros(n_frames, dtype=np.float64)
    f0 = np.zeros(n_frames, dtype=np.float64)
    voiced = np.zeros(n_frames, dtype=bool)

    fft_len = 1 << (frame_size * 2 - 1).bit_length()
    rms_floor = 0.008 * (np.max(np.abs(x)) + 1e-8)

    for fi in range(n_frames):
        s = fi * hop_size
        frame = x[s : s + frame_size]
        times[fi] = (s + frame_size * 0.5) / sr

        rms = math.sqrt(float(np.mean(frame * frame)))
        if rms < max(1e-4, rms_floor):
            continue

        # Autocorrelation via FFT for O(N log N) YIN difference function
        W = frame_size // 2
        f1 = frame[:W]
        # Difference function d(tau) = sum_{j=0}^{W-1} (x[j] - x[j+tau])^2
        sq = frame * frame
        csq = np.concatenate(([0.0], np.cumsum(sq)))
        e0 = csq[W]
        et = csq[W : W + tau_max + 1] - csq[: tau_max + 1]

        F_full = np.fft.rfft(frame, n=fft_len)
        F_win = np.fft.rfft(f1, n=fft_len)
        acf = np.fft.irfft(F_full * np.conj(F_win), n=fft_len)[: tau_max + 1]

        d = np.maximum(0.0, e0 + et - 2.0 * acf)
        cmnd = np.ones(tau_max + 1, dtype=np.float64)
        running = np.cumsum(d[1:])
        taus = np.arange(1, tau_max + 1, dtype=np.float64)
        np.divide(d[1:] * taus, running, out=cmnd[1:], where=running > 1e-12)

        # Find first dip below threshold in [tau_min, tau_max]
        sub = cmnd[tau_min : tau_max + 1]
        below = np.where(sub < threshold)[0]
        if len(below) > 0:
            tau = tau_min + int(below[0])
            while tau + 1 <= tau_max and cmnd[tau + 1] < cmnd[tau]:
                tau += 1
        else:
            min_idx = int(np.argmin(sub))
            if sub[min_idx] < 0.35:
                tau = tau_min + min_idx
            else:
                continue

        # Parabolic interpolation around tau
        if 1 <= tau < tau_max:
            y0, y1, y2 = cmnd[tau - 1], cmnd[tau], cmnd[tau + 1]
            denom = 2.0 * (2.0 * y1 - y0 - y2)
            delta = (y2 - y0) / denom if abs(denom) > 1e-12 else 0.0
            tau_exact = tau + max(-0.5, min(0.5, delta))
        else:
            tau_exact = float(tau)

        freq = sr / max(1.0, tau_exact)
        if fmin <= freq <= fmax:
            f0[fi] = freq
            voiced[fi] = True

    # Median smooth voiced F0 over 3 frames to remove octave glitches
    if np.sum(voiced) >= 5:
        v_idx = np.where(voiced)[0]
        med = signal.medfilt(f0[v_idx], kernel_size=3)
        f0[v_idx] = med

    return times, f0, voiced


def _find_pitch_marks(
    mono: np.ndarray,
    f0_per_sample: np.ndarray,
    voiced_per_sample: np.ndarray,
    sr: int,
) -> List[Tuple[int, float, bool]]:
    """Locate pitch-synchronous analysis epochs (peaks) across the signal."""
    n = len(mono)
    marks: List[Tuple[int, float, bool]] = []
    pos = 0
    default_period = max(40, int(0.008 * sr))

    while pos < n:
        if voiced_per_sample[pos] and f0_per_sample[pos] > 50.0:
            period = sr / float(f0_per_sample[pos])
            p_int = max(20, int(round(period)))
            # Snap mark to local maximum within +/- 20% of period around pos
            lo = max(0, pos - p_int // 5)
            hi = min(n, pos + p_int // 5 + 1)
            if hi > lo:
                peak_off = int(np.argmax(mono[lo:hi]))
                epoch = lo + peak_off
            else:
                epoch = pos
            marks.append((epoch, period, True))
            pos = max(pos + max(16, p_int // 2), epoch + p_int)
        else:
            marks.append((pos, float(default_period), False))
            pos += default_period
    return marks


def psola_pitch_formant_shift(
    mono: np.ndarray,
    f0_src_frames: np.ndarray,
    f0_tgt_frames: np.ndarray,
    voiced_frames: np.ndarray,
    times_frames: np.ndarray,
    sr: int = SAMPLE_RATE,
    formant_shift_st: float = 0.0,
) -> np.ndarray:
    """
    TD-PSOLA pitch shifting with optional independent formant shifting!
    - Preserves original formants cleanly when formant_shift_st == 0.
    - Shifts formants independently by scaling the grain sampling rate by alpha = 2^(formant_st/12)
      while placing grains at exact target pitch periods 1/f0_tgt!
    - Passes unvoiced consonants cleanly so articulation remains crisp.
    """
    n = len(mono)
    if n < 64 or len(times_frames) == 0:
        return mono.astype(np.float32)

    sample_t = np.arange(n, dtype=np.float64) / sr
    f0_src = np.interp(sample_t, times_frames, f0_src_frames)
    f0_tgt = np.interp(sample_t, times_frames, f0_tgt_frames)
    v_interp = np.interp(sample_t, times_frames, voiced_frames.astype(np.float64)) > 0.5

    marks = _find_pitch_marks(mono, f0_src, v_interp, sr)
    if len(marks) < 3:
        return mono.astype(np.float32)

    mark_pos = np.array([m[0] for m in marks], dtype=np.float64)
    formant_alpha = 2.0 ** (formant_shift_st / 12.0)

    out = np.zeros(n, dtype=np.float64)
    norm = np.zeros(n, dtype=np.float64)

    synth_pos = 0.0
    while synth_pos < n - 1:
        si = int(round(synth_pos))
        # Find nearest analysis mark
        idx = int(np.searchsorted(mark_pos, synth_pos))
        if idx >= len(marks):
            idx = len(marks) - 1
        elif idx > 0 and abs(mark_pos[idx - 1] - synth_pos) < abs(mark_pos[idx] - synth_pos):
            idx -= 1

        a_pos, a_period, is_voiced = marks[idx]
        if is_voiced and v_interp[si] and f0_tgt[si] > 50.0:
            t_period = sr / float(f0_tgt[si])
            half_w = max(16, int(round(a_period)))
            # Extract Hann-windowed pitch grain centered at analysis epoch
            # Apply formant scaling by resampling the grain internally by formant_alpha
            grain_half_out = max(12, int(round(half_w / formant_alpha)))
            rel = np.arange(-grain_half_out, grain_half_out + 1, dtype=np.float64)
            src_coords = a_pos + rel * formant_alpha
            valid = (src_coords >= 0) & (src_coords < n - 1)
            src_clipped = np.clip(src_coords, 0.0, n - 1.0001)
            i0 = src_clipped.astype(np.int64)
            frac = src_clipped - i0
            grain = (mono[i0] * (1.0 - frac) + mono[i0 + 1] * frac) * valid

            win = np.hanning(len(grain))
            dst_start = si - grain_half_out
            dst_end = dst_start + len(grain)
            g_lo = max(0, -dst_start)
            g_hi = len(grain) - max(0, dst_end - n)
            d_lo = max(0, dst_start)
            d_hi = min(n, dst_end)
            if d_hi > d_lo and g_hi > g_lo:
                out[d_lo:d_hi] += grain[g_lo:g_hi] * win[g_lo:g_hi]
                norm[d_lo:d_hi] += win[g_lo:g_hi]

            synth_pos += max(16.0, t_period)
        else:
            # Unvoiced segment: copy smoothly via standard OLA grain with zero pitch distortion
            hop_u = max(32, int(round(a_period)))
            half_w = hop_u
            rel = np.arange(-half_w, half_w + 1, dtype=np.int64)
            src_idx = np.clip(si + rel, 0, n - 1)
            win = np.hanning(len(rel))
            dst_start = si - half_w
            dst_end = dst_start + len(rel)
            g_lo = max(0, -dst_start)
            g_hi = len(rel) - max(0, dst_end - n)
            d_lo = max(0, dst_start)
            d_hi = min(n, dst_end)
            if d_hi > d_lo and g_hi > g_lo:
                out[d_lo:d_hi] += mono[src_idx[g_lo:g_hi]] * win[g_lo:g_hi]
                norm[d_lo:d_hi] += win[g_lo:g_hi]
            synth_pos += float(hop_u)

    # Normalize overlap-add envelope cleanly
    safe = norm > 1e-4
    out[safe] /= norm[safe]
    out[~safe] = mono[~safe]
    return np.clip(out, -1.5, 1.5).astype(np.float32)


def compute_autotune_curves(
    times: np.ndarray,
    f0_raw: np.ndarray,
    voiced: np.ndarray,
    cfg: AutoTuneConfig,
    project_key: str,
    project_scale: str,
) -> Tuple[np.ndarray, List[PitchCurvePoint]]:
    """Compute target F0 array and compact UI visualization curve."""
    key = cfg.key or project_key
    scale = cfg.scale or project_scale
    custom = cfg.custom_notes if (cfg.mode == "manual_snap" and cfg.custom_notes) else None

    # Mode presets adjust effective speed & humanize if user picked a mode
    eff_speed_ms = cfg.retune_speed_ms
    eff_humanize = cfg.humanize
    if cfg.mode == "hard_tune":
        eff_speed_ms = min(eff_speed_ms, 8.0)
        eff_humanize = min(eff_humanize, 0.08)
    elif cfg.mode == "folk_gentle":
        eff_speed_ms = max(eff_speed_ms, 65.0)
        eff_humanize = max(eff_humanize, 0.55)

    n = len(f0_raw)
    f0_tgt = f0_raw.copy()
    raw_midi = np.array([hz_to_midi(f) if v and f > 0 else 0.0 for f, v in zip(f0_raw, voiced)])

    # Extract natural vibrato / micro-inflection (deviation from local ~180ms moving median)
    dt_ms = (times[1] - times[0]) * 1000.0 if n > 1 else 6.0
    vib_win = max(5, int(round(180.0 / max(1.0, dt_ms))) | 1)
    vib_offset = np.zeros(n, dtype=np.float64)
    if np.sum(voiced) >= vib_win:
        v_indices = np.where(voiced)[0]
        smooth_m = signal.medfilt(raw_midi[v_indices], kernel_size=min(vib_win, len(v_indices) | 1))
        # Clamp vibrato preservation to +/- 0.45 semitones so true off-key notes still snap
        vib_offset[v_indices] = np.clip(raw_midi[v_indices] - smooth_m, -0.45, 0.45)

    # First compute snapped MIDI per frame
    snapped_midi = np.zeros(n, dtype=np.float64)
    for i in range(n):
        if voiced[i] and raw_midi[i] > 0:
            target_m = snap_midi_to_scale(raw_midi[i], key, scale, custom)
            snapped_midi[i] = target_m + vib_offset[i] * eff_humanize

    # Smooth correction envelope according to retune_speed_ms
    corrected_midi = raw_midi.copy()
    if eff_speed_ms <= 2.0:
        corrected_midi = np.where(voiced, snapped_midi, 0.0)
    else:
        alpha = math.exp(-dt_ms / max(1.0, eff_speed_ms))
        cur_shift = 0.0
        for i in range(n):
            if voiced[i] and raw_midi[i] > 0:
                desired_shift = snapped_midi[i] - raw_midi[i]
                cur_shift = alpha * cur_shift + (1.0 - alpha) * desired_shift
                corrected_midi[i] = raw_midi[i] + cur_shift
            else:
                cur_shift = 0.0
                corrected_midi[i] = 0.0

    for i in range(n):
        if voiced[i] and corrected_midi[i] > 10.0:
            f0_tgt[i] = midi_to_hz(corrected_midi[i])

    # Build downsampled UI curve (~250 points max)
    step = max(1, n // 240)
    points: List[PitchCurvePoint] = []
    for i in range(0, n, step):
        if voiced[i] and raw_midi[i] > 10.0:
            points.append(
                PitchCurvePoint(
                    time_s=round(float(times[i]), 3),
                    raw_midi=round(float(raw_midi[i]), 3),
                    corrected_midi=round(float(corrected_midi[i]), 3),
                )
            )
        else:
            points.append(
                PitchCurvePoint(
                    time_s=round(float(times[i]), 3),
                    raw_midi=None,
                    corrected_midi=None,
                )
            )
    return f0_tgt, points


def apply_autotune_audio(
    stereo: np.ndarray,
    cfg: AutoTuneConfig,
    project_key: str,
    project_scale: str,
    sr: int = SAMPLE_RATE,
) -> Tuple[np.ndarray, List[PitchCurvePoint]]:
    """
    Post-record customizable Auto-Tune!
    Returns (processed_stereo, pitch_curve_points).
    """
    if stereo.ndim == 1:
        stereo = np.stack([stereo, stereo], axis=-1)
    mono = np.mean(stereo, axis=1).astype(np.float32)

    times, f0_raw, voiced = detect_pitch_yin(mono, sr=sr)
    f0_tgt, curve = compute_autotune_curves(
        times, f0_raw, voiced, cfg, project_key, project_scale
    )

    if not cfg.enabled or cfg.mix <= 0.005:
        return stereo.astype(np.float32), curve

    tuned_mono = psola_pitch_formant_shift(
        mono,
        f0_src_frames=f0_raw,
        f0_tgt_frames=f0_tgt,
        voiced_frames=voiced,
        times_frames=times,
        sr=sr,
        formant_shift_st=cfg.formant_shift_st,
    )
    mix = max(0.0, min(1.0, cfg.mix))
    blended = mono * (1.0 - mix) + tuned_mono * mix
    out = np.stack([blended, blended], axis=-1).astype(np.float32)
    return out, curve
