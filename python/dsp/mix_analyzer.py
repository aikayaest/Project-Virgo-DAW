from __future__ import annotations

import math
from typing import Any, Dict, List, Optional

import numpy as np
import pyloudnorm as pyln
from scipy import signal

from config import SAMPLE_RATE

SIX_BANDS = [
    ("sub", "Sub (20-60 Hz)", 20.0, 60.0),
    ("bass", "Bass (60-250 Hz)", 60.0, 250.0),
    ("low_mid", "Low-Mid (250-500 Hz)", 250.0, 500.0),
    ("high_mid", "High-Mid (500-2k Hz)", 500.0, 2000.0),
    ("presence", "Presence (2k-6k Hz)", 2000.0, 6000.0),
    ("air", "Air (6k-18k Hz)", 6000.0, 18000.0),
]


def _db(val: float, floor: float = -90.0) -> float:
    if val <= 1e-9:
        return floor
    return max(floor, 20.0 * math.log10(val))


def analyze_mix(
    stereo: np.ndarray,
    sr: int = SAMPLE_RATE,
    bus_stems: Optional[Dict[str, np.ndarray]] = None,
) -> Dict[str, Any]:
    """
    Studio Mix Analyzer returning LUFS, True Peak (4x oversampled), Clipping,
    Stereo Width/Correlation, Dynamic Range, 6-Band Frequency Balance, and Diagnostics.
    """
    if stereo.ndim == 1:
        stereo = np.stack([stereo, stereo], axis=-1)
    x = stereo.astype(np.float64)
    n = len(x)
    dur_s = n / float(sr)

    if n < 16 or float(np.max(np.abs(x))) < 1e-7:
        return {
            "duration_s": round(dur_s, 3),
            "is_silent": True,
            "integrated_lufs": -70.0,
            "short_term_max_lufs": -70.0,
            "true_peak_dbtp": -90.0,
            "sample_peak_dbfs": -90.0,
            "clipping_events": 0,
            "stereo_width": 0.0,
            "stereo_correlation": 1.0,
            "dynamic_range_db": 0.0,
            "bands": {k: {"label": lbl, "db": -90.0, "pct": 0.0} for k, lbl, _, _ in SIX_BANDS},
            "diagnostics": ["Render is silent — check that tracks are unmuted and contain notes or audio clips."],
        }

    # 1. Sample peak & clipping
    abs_x = np.abs(x)
    sample_peak = float(np.max(abs_x))
    sample_peak_dbfs = round(_db(sample_peak), 2)
    clip_mask = np.any(abs_x >= 0.999, axis=1)
    # Count contiguous clipping bursts
    clip_events = int(np.sum(np.diff(np.concatenate(([0], clip_mask.astype(np.int8)))) == 1))

    # 2. True Peak (4x oversampled dBTP)
    up_l = signal.resample_poly(x[:, 0], 4, 1)
    up_r = signal.resample_poly(x[:, 1], 4, 1)
    true_peak = max(float(np.max(np.abs(up_l))), float(np.max(np.abs(up_r))))
    true_peak_dbtp = round(_db(true_peak), 2)

    # 3. Integrated & Short-Term Max LUFS (ITU-R BS.1770-4)
    meter = pyln.Meter(sr)
    if dur_s >= 0.45:
        try:
            int_lufs = float(meter.integrated_loudness(x))
            if not math.isfinite(int_lufs):
                int_lufs = -70.0
        except Exception:
            int_lufs = _db(math.sqrt(float(np.mean(x ** 2)))) - 0.69
    else:
        int_lufs = _db(math.sqrt(float(np.mean(x ** 2)))) - 0.69
    int_lufs = round(max(-70.0, int_lufs), 2)

    win_st = min(n, int(3.0 * sr))
    hop_st = max(1, int(0.5 * sr))
    st_vals: List[float] = []
    if win_st >= int(0.45 * sr):
        for s in range(0, n - win_st + 1, hop_st):
            try:
                v = float(meter.integrated_loudness(x[s : s + win_st]))
                if math.isfinite(v) and v > -65.0:
                    st_vals.append(v)
            except Exception:
                pass
    short_term_max = round(max(st_vals) if st_vals else int_lufs, 2)

    # 4. Stereo Width & Phase Correlation
    left, right = x[:, 0], x[:, 1]
    mid = 0.5 * (left + right)
    side = 0.5 * (left - right)
    mid_rms = math.sqrt(float(np.mean(mid ** 2))) + 1e-12
    side_rms = math.sqrt(float(np.mean(side ** 2)))
    stereo_width = round(min(1.5, side_rms / (mid_rms + side_rms + 1e-12) * 2.0), 3)

    denom = math.sqrt(float(np.mean(left ** 2)) * float(np.mean(right ** 2))) + 1e-12
    corr = float(np.mean(left * right)) / denom
    stereo_correlation = round(max(-1.0, min(1.0, corr)), 3)

    # 5. Dynamic Range (Crest Factor / PLR = True Peak - Integrated LUFS)
    plr_db = round(max(0.0, true_peak_dbtp - int_lufs), 2)

    # 6. 6-Band Frequency Energy Balance (Welch PSD)
    mono = mid
    nperseg = min(len(mono), 8192)
    freqs, psd = signal.welch(mono, fs=sr, nperseg=nperseg)
    df = freqs[1] - freqs[0] if len(freqs) > 1 else 1.0
    band_energies: Dict[str, float] = {}
    total_energy = 1e-12
    for key, _lbl, f_lo, f_hi in SIX_BANDS:
        mask = (freqs >= f_lo) & (freqs < f_hi)
        e = float(np.sum(psd[mask]) * df) if np.any(mask) else 0.0
        band_energies[key] = e
        total_energy += e

    bands_out: Dict[str, Dict[str, Any]] = {}
    for key, lbl, _lo, _hi in SIX_BANDS:
        e = band_energies[key]
        rms_band = math.sqrt(max(0.0, e))
        bands_out[key] = {
            "label": lbl,
            "db": round(_db(rms_band), 2),
            "pct": round(100.0 * e / total_energy, 1),
        }

    # 7. Actionable Human-Readable Mix Diagnostics
    diagnostics: List[str] = []
    if clip_events > 0 or true_peak_dbtp > -0.2:
        diagnostics.append(
            f"True peak reaches {true_peak_dbtp:.1f} dBTP ({clip_events} clipping events) — engage Master Limiter at -1.0 dBTP ceiling."
        )
    if int_lufs < -20.0:
        diagnostics.append(
            f"Mix is quiet at {int_lufs:.1f} LUFS — consider +{( -14.0 - int_lufs ):.1f} dB master gain or -14 LUFS normalization."
        )
    elif int_lufs > -7.5:
        diagnostics.append(
            f"Mix is very hot ({int_lufs:.1f} LUFS, dynamic range {plr_db:.1f} dB) — back off limiter threshold to preserve punch."
        )

    if stereo_correlation < 0.15:
        diagnostics.append(
            f"Low stereo phase correlation ({stereo_correlation:.2f}) — check stereo wideners or chorus for mono phase cancellation."
        )
    elif stereo_width < 0.08:
        diagnostics.append(
            "Mix is nearly mono — try panning instruments or adding subtle stereo chorus/reverb sends for width."
        )

    if bands_out["low_mid"]["pct"] > 30.0:
        diagnostics.append(
            f"Low-mid buildup around 250-500 Hz ({bands_out['low_mid']['pct']:.0f}% energy) — cut 2-3 dB around 300 Hz on pads/guitars for clarity."
        )
    if bands_out["sub"]["pct"] > 28.0:
        diagnostics.append(
            f"Heavy sub energy below 60 Hz ({bands_out['sub']['pct']:.0f}%) — high-pass non-bass tracks at 80-120 Hz."
        )
    if bands_out["presence"]["pct"] > 26.0:
        diagnostics.append(
            f"Bright/harsh upper-mids in 2-6 kHz ({bands_out['presence']['pct']:.0f}%) — tame 3-4 kHz or apply de-esser."
        )
    if bands_out["air"]["pct"] < 1.2 and bands_out["presence"]["pct"] < 4.0:
        diagnostics.append(
            "Top-end air (6-18 kHz) is dark — add a gentle +1.5 to +2.5 dB high shelf on vocals or master bus."
        )

    # Per-bus relative balance diagnostics (e.g., vocal vs drums)
    if bus_stems:
        bus_rms_db: Dict[str, float] = {}
        for bname, bst in bus_stems.items():
            if len(bst) > 0:
                r = math.sqrt(float(np.mean(bst.astype(np.float64) ** 2)))
                if r > 1e-5:
                    bus_rms_db[bname] = _db(r)
        if "vocals" in bus_rms_db and "drums" in bus_rms_db:
            diff = bus_rms_db["vocals"] - bus_rms_db["drums"]
            if diff < -3.5:
                diagnostics.append(
                    f"Vocals sit {abs(diff):.1f} dB below drums — boost vocal track or carve 2-3 kHz in instruments."
                )
            elif diff > 5.5:
                diagnostics.append(
                    f"Vocals sit {diff:.1f} dB above drums — lower vocal fader slightly so rhythm punches through."
                )
        if "bass" in bus_rms_db and "drums" in bus_rms_db:
            diff_bd = bus_rms_db["bass"] - bus_rms_db["drums"]
            if diff_bd > 5.0:
                diagnostics.append(
                    f"Bass bus is {diff_bd:.1f} dB louder than drums — tighten bass level for balanced low-end."
                )

    if not diagnostics:
        diagnostics.append(
            f"Balanced stereo studio mix ({int_lufs:.1f} LUFS, {true_peak_dbtp:.1f} dBTP true peak, {plr_db:.1f} dB dynamic range)."
        )

    return {
        "duration_s": round(dur_s, 3),
        "is_silent": False,
        "integrated_lufs": int_lufs,
        "short_term_max_lufs": short_term_max,
        "true_peak_dbtp": true_peak_dbtp,
        "sample_peak_dbfs": sample_peak_dbfs,
        "clipping_events": clip_events,
        "stereo_width": stereo_width,
        "stereo_correlation": stereo_correlation,
        "dynamic_range_db": plr_db,
        "bands": bands_out,
        "diagnostics": diagnostics,
    }
