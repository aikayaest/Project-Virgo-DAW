from __future__ import annotations

import math
from typing import Any, Dict, List, Tuple

import numpy as np
from scipy import signal

from config import SAMPLE_RATE
from models import FXModule


def _rbj_biquad(
    kind: str, freq: float, sr: int, q: float = 0.707, gain_db: float = 0.0
) -> Tuple[np.ndarray, np.ndarray]:
    freq = max(18.0, min(sr * 0.46, freq))
    w0 = 2.0 * math.pi * freq / sr
    cos_w0 = math.cos(w0)
    sin_w0 = math.sin(w0)
    alpha = sin_w0 / (2.0 * max(0.1, q))
    A = 10.0 ** (gain_db / 40.0)

    if kind == "hpf":
        b0 = (1.0 + cos_w0) * 0.5
        b1 = -(1.0 + cos_w0)
        b2 = (1.0 + cos_w0) * 0.5
        a0 = 1.0 + alpha
        a1 = -2.0 * cos_w0
        a2 = 1.0 - alpha
    elif kind == "lpf":
        b0 = (1.0 - cos_w0) * 0.5
        b1 = 1.0 - cos_w0
        b2 = (1.0 - cos_w0) * 0.5
        a0 = 1.0 + alpha
        a1 = -2.0 * cos_w0
        a2 = 1.0 - alpha
    elif kind == "lowshelf":
        sq = 2.0 * math.sqrt(A) * alpha
        b0 = A * ((A + 1.0) - (A - 1.0) * cos_w0 + sq)
        b1 = 2.0 * A * ((A - 1.0) - (A + 1.0) * cos_w0)
        b2 = A * ((A + 1.0) - (A - 1.0) * cos_w0 - sq)
        a0 = (A + 1.0) + (A - 1.0) * cos_w0 + sq
        a1 = -2.0 * ((A - 1.0) + (A + 1.0) * cos_w0)
        a2 = (A + 1.0) + (A - 1.0) * cos_w0 - sq
    elif kind == "highshelf":
        sq = 2.0 * math.sqrt(A) * alpha
        b0 = A * ((A + 1.0) + (A - 1.0) * cos_w0 + sq)
        b1 = -2.0 * A * ((A - 1.0) + (A + 1.0) * cos_w0)
        b2 = A * ((A + 1.0) + (A - 1.0) * cos_w0 - sq)
        a0 = (A + 1.0) - (A - 1.0) * cos_w0 + sq
        a1 = 2.0 * ((A - 1.0) - (A + 1.0) * cos_w0)
        a2 = (A + 1.0) - (A - 1.0) * cos_w0 - sq
    else:  # peaking bell
        b0 = 1.0 + alpha * A
        b1 = -2.0 * cos_w0
        b2 = 1.0 - alpha * A
        a0 = 1.0 + alpha / A
        a1 = -2.0 * cos_w0
        a2 = 1.0 - alpha / A

    return np.array([b0 / a0, b1 / a0, b2 / a0], dtype=np.float64), np.array(
        [1.0, a1 / a0, a2 / a0], dtype=np.float64
    )


def _apply_biquad(stereo: np.ndarray, b: np.ndarray, a: np.ndarray) -> np.ndarray:
    return signal.lfilter(b, a, stereo.astype(np.float64), axis=0).astype(np.float32)


def fx_eq(stereo: np.ndarray, params: Dict[str, Any], sr: int = SAMPLE_RATE) -> np.ndarray:
    x = stereo.copy()
    hpf = float(params.get("hpf_freq", 28.0))
    if hpf > 22.0:
        b, a = _rbj_biquad("hpf", hpf, sr, q=0.707)
        x = _apply_biquad(x, b, a)
    low_db = float(params.get("low_gain_db", 0.0))
    if abs(low_db) > 0.05:
        b, a = _rbj_biquad("lowshelf", 110.0, sr, q=0.707, gain_db=low_db)
        x = _apply_biquad(x, b, a)
    lm_db = float(params.get("low_mid_gain_db", 0.0))
    if abs(lm_db) > 0.05:
        b, a = _rbj_biquad("peak", float(params.get("low_mid_freq", 320.0)), sr, q=1.1, gain_db=lm_db)
        x = _apply_biquad(x, b, a)
    hm_db = float(params.get("high_mid_gain_db", 0.0))
    if abs(hm_db) > 0.05:
        b, a = _rbj_biquad("peak", float(params.get("high_mid_freq", 2600.0)), sr, q=1.1, gain_db=hm_db)
        x = _apply_biquad(x, b, a)
    hi_db = float(params.get("high_gain_db", 0.0))
    if abs(hi_db) > 0.05:
        b, a = _rbj_biquad("highshelf", 8200.0, sr, q=0.707, gain_db=hi_db)
        x = _apply_biquad(x, b, a)
    return x


def fx_compressor(
    stereo: np.ndarray, params: Dict[str, Any], sr: int = SAMPLE_RATE
) -> np.ndarray:
    thresh_db = float(params.get("threshold_db", -16.0))
    ratio = max(1.0, float(params.get("ratio", 3.5)))
    attack_ms = max(0.5, float(params.get("attack_ms", 12.0)))
    release_ms = max(10.0, float(params.get("release_ms", 140.0)))
    makeup_db = float(params.get("makeup_db", 0.0))

    # Block-level fast stereo-linked envelope follower (64-sample hop ~1.4ms resolution)
    hop = 64
    n = len(stereo)
    if n == 0:
        return stereo
    n_blocks = (n + hop - 1) // hop
    pad = n_blocks * hop - n
    peak_mono = np.max(np.abs(stereo), axis=1)
    if pad > 0:
        peak_mono = np.pad(peak_mono, (0, pad))
    blk_env = np.max(peak_mono.reshape(n_blocks, hop), axis=1).astype(np.float64)
    blk_db = 20.0 * np.log10(np.maximum(blk_env, 1e-7))

    # Soft knee 4 dB
    knee = 4.0
    over = blk_db - thresh_db
    gr_target = np.zeros_like(blk_db)
    full_mask = over > (knee * 0.5)
    knee_mask = (over > -knee * 0.5) & (~full_mask)
    gr_target[full_mask] = over[full_mask] * (1.0 - 1.0 / ratio)
    gr_target[knee_mask] = (
        (1.0 - 1.0 / ratio) * ((over[knee_mask] + knee * 0.5) ** 2) / (2.0 * knee)
    )

    dt_ms = (hop / sr) * 1000.0
    att_c = math.exp(-dt_ms / attack_ms)
    rel_c = math.exp(-dt_ms / release_ms)

    gr_smooth = np.zeros(n_blocks, dtype=np.float64)
    cur = 0.0
    for i in range(n_blocks):
        tgt = gr_target[i]
        c = att_c if tgt > cur else rel_c
        cur = c * cur + (1.0 - c) * tgt
        gr_smooth[i] = cur

    # Interpolate gain to sample rate
    gain_blk = (10.0 ** ((makeup_db - gr_smooth) / 20.0)).astype(np.float32)
    gain_full = np.interp(
        np.arange(n, dtype=np.float64) / hop,
        np.arange(n_blocks, dtype=np.float64),
        gain_blk,
    ).astype(np.float32)
    return (stereo * gain_full[:, None]).astype(np.float32)


def fx_saturation(
    stereo: np.ndarray, params: Dict[str, Any], sr: int = SAMPLE_RATE
) -> np.ndarray:
    drive = max(0.0, min(1.0, float(params.get("drive", 0.25))))
    tone = max(0.0, min(1.0, float(params.get("tone", 0.65))))
    mode = str(params.get("mode", "warm_tape"))
    mix = max(0.0, min(1.0, float(params.get("mix", 0.75))))
    if drive < 0.01 or mix < 0.01:
        return stereo

    pre = 1.0 + drive * (5.5 if mode == "crunch" else 3.2)
    x = stereo * pre
    if mode == "tube_amp":
        # Asymmetric even-harmonic tube warmth
        wet = np.tanh(x + 0.18 * x * x) - 0.06 * np.tanh(x)
        wet = wet / (1.0 + 0.35 * drive)
    elif mode == "crunch":
        wet = np.arctan(x * 1.4) * (2.0 / math.pi)
    elif mode == "soft_clip":
        wet = np.clip(x, -1.0, 1.0)
        wet = wet - (wet ** 3) / 3.0
    else:  # warm_tape
        wet = np.tanh(x) / max(0.6, math.tanh(pre * 0.65))

    lp_freq = 1600.0 + tone * 14500.0
    b, a = _rbj_biquad("lpf", lp_freq, sr, q=0.707)
    wet = _apply_biquad(wet, b, a)
    return (stereo * (1.0 - mix) + wet * mix).astype(np.float32)


def fx_chorus(
    stereo: np.ndarray, params: Dict[str, Any], sr: int = SAMPLE_RATE
) -> np.ndarray:
    rate = float(params.get("rate_hz", 1.1))
    depth_ms = float(params.get("depth_ms", 4.5))
    width = max(0.0, min(2.0, float(params.get("stereo_width", 1.3))))
    mix = max(0.0, min(1.0, float(params.get("mix", 0.38))))

    n = len(stereo)
    if n < 32:
        return stereo
    t = np.arange(n, dtype=np.float64) / sr
    base_delay = 0.012 * sr
    mod_amp = depth_ms * 0.001 * sr

    idx = np.arange(n, dtype=np.float64)
    d_l = np.clip(idx - (base_delay + mod_amp * np.sin(2.0 * np.pi * rate * t)), 0, n - 1.001)
    d_r = np.clip(
        idx - (base_delay + mod_amp * np.sin(2.0 * np.pi * rate * t + math.pi * 0.6)),
        0,
        n - 1.001,
    )

    i0_l = d_l.astype(np.int64)
    f_l = (d_l - i0_l).astype(np.float32)
    wet_l = stereo[i0_l, 0] * (1.0 - f_l) + stereo[i0_l + 1, 0] * f_l

    i0_r = d_r.astype(np.int64)
    f_r = (d_r - i0_r).astype(np.float32)
    wet_r = stereo[i0_r, 1] * (1.0 - f_r) + stereo[i0_r + 1, 1] * f_r

    out = np.stack(
        [
            stereo[:, 0] * (1.0 - mix) + wet_l * mix,
            stereo[:, 1] * (1.0 - mix) + wet_r * mix,
        ],
        axis=-1,
    )

    # Mid/Side stereo widener
    mid = 0.5 * (out[:, 0] + out[:, 1])
    side = 0.5 * (out[:, 0] - out[:, 1]) * width
    return np.stack([mid + side, mid - side], axis=-1).astype(np.float32)


def fx_delay(
    stereo: np.ndarray, params: Dict[str, Any], bpm: float = 120.0, sr: int = SAMPLE_RATE
) -> np.ndarray:
    div_map = {"1/4": 1.0, "1/8": 0.5, "1/8D": 0.75, "1/16": 0.25, "1/4T": 2.0 / 3.0}
    beats = div_map.get(str(params.get("division", "1/8D")), 0.75)
    delay_s = beats * (60.0 / max(20.0, bpm))
    delay_n = max(1, int(round(delay_s * sr)))
    feedback = max(0.0, min(0.88, float(params.get("feedback", 0.35))))
    ping_pong = bool(params.get("ping_pong", True))
    filter_hz = float(params.get("filter_hz", 4200.0))
    mix = max(0.0, min(1.0, float(params.get("mix", 0.25))))
    if mix < 0.005:
        return stereo

    n = len(stereo)
    b, a = _rbj_biquad("lpf", filter_hz, sr, q=0.707)
    tap = _apply_biquad(stereo, b, a)
    wet = np.zeros_like(stereo)
    cur = tap.copy()
    gain = 1.0
    max_taps = 10
    for k in range(1, max_taps + 1):
        gain *= feedback
        if gain < 0.008:
            break
        shift = k * delay_n
        if shift >= n:
            break
        if ping_pong and (k % 2 == 1):
            wet[shift:, 0] += cur[: n - shift, 1] * gain
            wet[shift:, 1] += cur[: n - shift, 0] * gain
        else:
            wet[shift:] += cur[: n - shift] * gain
        cur = _apply_biquad(cur, b, a)

    return (stereo * (1.0 - mix) + wet * mix).astype(np.float32)


def _generate_reverb_ir(
    style: str, decay_s: float, predelay_ms: float, damping: float, sr: int
) -> np.ndarray:
    ir_len = int(min(6.0, max(0.4, decay_s * 1.45)) * sr)
    pre_n = int(max(0.0, min(150.0, predelay_ms)) * 0.001 * sr)
    rng = np.random.default_rng(777 if style == "hall" else 888)

    t = np.arange(ir_len, dtype=np.float32) / sr
    tau = max(0.12, decay_s / 6.9)
    env = np.exp(-t / tau)
    # Smooth onset diffusion
    env *= np.minimum(1.0, t / (0.018 if style != "room" else 0.006))

    noise_l = rng.standard_normal(ir_len).astype(np.float32) * env
    noise_r = rng.standard_normal(ir_len).astype(np.float32) * env

    # Early reflections for room realism
    er_times = [0.011, 0.019, 0.029, 0.041, 0.057] if style != "plate" else [0.004, 0.009, 0.015]
    for i, et in enumerate(er_times):
        idx = int(et * sr)
        if idx < ir_len:
            amp = 0.55 * (0.72 ** i)
            noise_l[idx] += amp * (1.0 if i % 2 == 0 else 0.5)
            noise_r[idx] += amp * (0.5 if i % 2 == 0 else 1.0)

    ir = np.stack([noise_l, noise_r], axis=-1)
    # Damping lowpass
    damp_fc = max(1400.0, 12500.0 * (1.0 - 0.78 * damping))
    if style == "plate":
        damp_fc = min(14000.0, damp_fc * 1.35)
    b, a = _rbj_biquad("lpf", damp_fc, sr, q=0.707)
    ir = _apply_biquad(ir, b, a)

    # Shimmer adds subtle octave-up harmonic tail
    if style == "shimmer":
        half = ir[::2]
        shimmer_tail = np.tile(half, (2, 1))[:ir_len]
        b_hp, a_hp = _rbj_biquad("hpf", 1200.0, sr, q=0.707)
        shimmer_tail = _apply_biquad(shimmer_tail, b_hp, a_hp)
        ir = ir + 0.35 * shimmer_tail * env[:, None]

    # Highpass low mud
    b_hp, a_hp = _rbj_biquad("hpf", 140.0, sr, q=0.707)
    ir = _apply_biquad(ir, b_hp, a_hp)

    if pre_n > 0:
        ir = np.vstack([np.zeros((pre_n, 2), dtype=np.float32), ir])

    # Normalize impulse response by true discrete L2 energy (matches Web Audio ConvolverNode unity gain)
    energy = math.sqrt(float(np.sum(ir.astype(np.float64) ** 2)) * 0.5) + 1e-6
    ir /= energy * 1.15
    return ir.astype(np.float32)


def fx_reverb(
    stereo: np.ndarray, params: Dict[str, Any], sr: int = SAMPLE_RATE
) -> np.ndarray:
    mix = max(0.0, min(1.0, float(params.get("mix", 0.24))))
    if mix < 0.005 or len(stereo) == 0:
        return stereo
    style = str(params.get("style", "hall"))
    decay_s = float(params.get("decay_s", 2.2))
    predelay_ms = float(params.get("predelay_ms", 18.0))
    damping = float(params.get("damping", 0.45))

    ir = _generate_reverb_ir(style, decay_s, predelay_ms, damping, sr)
    n = len(stereo)
    wet_l = signal.fftconvolve(stereo[:, 0], ir[:, 0], mode="full")[:n]
    wet_r = signal.fftconvolve(stereo[:, 1], ir[:, 1], mode="full")[:n]
    wet = np.stack([wet_l, wet_r], axis=-1).astype(np.float32)
    return (stereo * (1.0 - mix) + wet * mix).astype(np.float32)


def fx_limiter(
    stereo: np.ndarray, params: Dict[str, Any], sr: int = SAMPLE_RATE
) -> np.ndarray:
    """Lookahead stereo brickwall limiter preventing clipping."""
    ceiling_db = min(-0.05, float(params.get("ceiling_db", -1.0)))
    thresh_db = float(params.get("threshold_db", -2.5))
    release_ms = max(15.0, float(params.get("release_ms", 80.0)))

    ceiling = 10.0 ** (ceiling_db / 20.0)
    thresh = 10.0 ** (thresh_db / 20.0)
    boost = ceiling / max(1e-5, thresh)
    x = stereo * min(3.5, boost)

    n = len(x)
    if n == 0:
        return x
    lookahead = max(1, int(0.003 * sr))
    peak = np.max(np.abs(x), axis=1).astype(np.float64)
    # Sliding max over lookahead window
    from scipy.ndimage import maximum_filter1d

    env = maximum_filter1d(peak, size=lookahead * 2 + 1, mode="nearest")
    desired_gain = np.where(env > ceiling, ceiling / np.maximum(env, 1e-8), 1.0)

    # Smooth release in 32-sample blocks
    hop = 32
    nb = (n + hop - 1) // hop
    pad = nb * hop - n
    g_pad = np.pad(desired_gain, (0, pad), mode="edge")
    g_blk = np.min(g_pad.reshape(nb, hop), axis=1)
    rel_c = math.exp(-((hop / sr) * 1000.0) / release_ms)

    g_smooth = np.ones(nb, dtype=np.float64)
    cur = 1.0
    for i in range(nb):
        tgt = g_blk[i]
        if tgt < cur:
            cur = tgt
        else:
            cur = rel_c * cur + (1.0 - rel_c) * tgt
        g_smooth[i] = cur

    g_full = np.interp(
        np.arange(n, dtype=np.float64) / hop,
        np.arange(nb, dtype=np.float64),
        g_smooth,
    ).astype(np.float32)
    out = (x * g_full[:, None]).astype(np.float32)
    # Soft-catch sample peaks and verify 4x oversampled true-peak ceiling (prevents inter-sample overs)
    out = np.clip(out, -ceiling, ceiling).astype(np.float32)
    up_l = signal.resample_poly(out[:, 0].astype(np.float64), 4, 1)
    up_r = signal.resample_poly(out[:, 1].astype(np.float64), 4, 1)
    tp = max(float(np.max(np.abs(up_l))), float(np.max(np.abs(up_r))))
    if tp > ceiling and tp > 1e-8:
        out = (out * float(ceiling / tp)).astype(np.float32)
    return out


def apply_fx_chain(
    stereo: np.ndarray,
    fx_list: List[FXModule],
    bpm: float = 120.0,
    sr: int = SAMPLE_RATE,
) -> np.ndarray:
    x = stereo.astype(np.float32)
    for mod in fx_list:
        if not mod.enabled:
            continue
        t = mod.type
        p = mod.params or {}
        if t == "eq":
            x = fx_eq(x, p, sr)
        elif t == "compressor":
            x = fx_compressor(x, p, sr)
        elif t == "saturation":
            x = fx_saturation(x, p, sr)
        elif t == "chorus":
            x = fx_chorus(x, p, sr)
        elif t == "delay":
            x = fx_delay(x, p, bpm, sr)
        elif t == "reverb":
            x = fx_reverb(x, p, sr)
        elif t == "limiter":
            x = fx_limiter(x, p, sr)
    return x
