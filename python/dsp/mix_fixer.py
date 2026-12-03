"""
Virgo DAW — Mix Doctor (Automatic Non-Destructive Mix Fixer)
============================================================
Translates Mix Analyzer diagnostics into surgical, musical, tasteful mixer & EQ/limiter
adjustments applied as a single atomic state snapshot (so one Ctrl+Z reverts everything cleanly).
"""
from __future__ import annotations

from typing import Any, Dict, List, Tuple

from models import FXModule, ProjectState


def _ensure_master_fx(project: ProjectState, fx_type: str, default_id: str, default_params: Dict[str, Any]) -> FXModule:
    existing = next((m for m in project.master_fx if m.type == fx_type), None)
    if existing is not None:
        existing.enabled = True
        return existing
    mod = FXModule(id=default_id, type=fx_type, enabled=True, params=dict(default_params))
    project.master_fx.append(mod)
    return mod


def _ensure_track_eq(track) -> FXModule:
    existing = next((m for m in track.fx if m.type == "eq"), None)
    if existing is not None:
        existing.enabled = True
        return existing
    mod = FXModule(
        type="eq",
        enabled=True,
        params={
            "hpf_freq": 30.0,
            "low_gain_db": 0.0,
            "low_mid_freq": 310.0,
            "low_mid_gain_db": 0.0,
            "high_mid_freq": 2800.0,
            "high_mid_gain_db": 0.0,
            "high_gain_db": 0.0,
        },
    )
    track.fx.insert(0, mod)
    return mod


def compute_and_apply_mix_fixes(
    project: ProjectState,
    analysis: Dict[str, Any],
) -> Tuple[ProjectState, List[Dict[str, str]]]:
    """
    Return `(fixed_project_copy, applied_fixes)` based on the Mix Analyzer report.
    Never mutates `project` in place.
    """
    fixed = ProjectState(**project.model_dump())
    applied: List[Dict[str, str]] = []

    if analysis.get("is_silent"):
        return fixed, applied

    bands = analysis.get("bands", {})
    diags = [str(d) for d in analysis.get("diagnostics", [])]
    diags_lower = " | ".join(d.lower() for d in diags)

    clip_events = int(analysis.get("clipping_events", 0))
    true_peak = float(analysis.get("true_peak_dbtp", -1.0))
    int_lufs = float(analysis.get("integrated_lufs", -14.0))
    corr = float(analysis.get("stereo_correlation", 1.0))
    width = float(analysis.get("stereo_width", 0.3))

    low_mid_pct = float(bands.get("low_mid", {}).get("pct", 0.0))
    sub_pct = float(bands.get("sub", {}).get("pct", 0.0))
    presence_pct = float(bands.get("presence", {}).get("pct", 0.0))
    air_pct = float(bands.get("air", {}).get("pct", 0.0))

    # 1. Clipping / True Peak Safety
    if clip_events > 0 or true_peak > -0.25:
        lim = _ensure_master_fx(
            fixed,
            "limiter",
            "fx_master_lim",
            {"ceiling_db": -1.0, "threshold_db": -2.0, "release_ms": 85.0},
        )
        lim.params["ceiling_db"] = -1.0
        lim.params["threshold_db"] = min(-1.5, float(lim.params.get("threshold_db", -2.0)))
        if fixed.transport.master_volume > 0.94:
            fixed.transport.master_volume = round(max(0.82, fixed.transport.master_volume * 0.88), 3)
        applied.append({
            "id": "true_peak",
            "title": "Eliminated Clipping / True Peak Overs",
            "detail": "Engaged Master Brickwall Limiter at -1.0 dBTP ceiling and trimmed excess master gain.",
        })

    # 2. Loudness Headroom (Too Quiet or Too Hot)
    if int_lufs < -20.0:
        fixed.transport.master_volume = round(min(1.30, fixed.transport.master_volume * 1.28), 3)
        lim = _ensure_master_fx(
            fixed,
            "limiter",
            "fx_master_lim",
            {"ceiling_db": -1.0, "threshold_db": -3.0, "release_ms": 85.0},
        )
        lim.params["threshold_db"] = min(float(lim.params.get("threshold_db", -2.5)), -3.5)
        applied.append({
            "id": "loudness_lift",
            "title": "Lifted Quiet Mix Headroom",
            "detail": f"Raised master gain toward studio loudness (was {int_lufs:.1f} LUFS) with true-peak limiter protection.",
        })
    elif int_lufs > -7.5:
        fixed.transport.master_volume = round(max(0.55, fixed.transport.master_volume * 0.80), 3)
        lim = _ensure_master_fx(
            fixed,
            "limiter",
            "fx_master_lim",
            {"ceiling_db": -1.0, "threshold_db": -1.5, "release_ms": 95.0},
        )
        lim.params["threshold_db"] = -1.5
        applied.append({
            "id": "loudness_tame",
            "title": "Restored Dynamic Headroom",
            "detail": f"Backed off hot master level (was {int_lufs:.1f} LUFS) and relaxed limiter threshold.",
        })

    # 3. Low-Mid Mud Cleanup (250-500 Hz)
    if low_mid_pct > 30.0:
        eq = _ensure_master_fx(
            fixed,
            "eq",
            "fx_master_eq",
            {
                "hpf_freq": 30.0,
                "low_gain_db": 0.0,
                "low_mid_freq": 310.0,
                "low_mid_gain_db": 0.0,
                "high_mid_freq": 2800.0,
                "high_mid_gain_db": 0.0,
                "high_gain_db": 0.0,
            },
        )
        cur_lm = float(eq.params.get("low_mid_gain_db", 0.0))
        eq.params["low_mid_freq"] = 310.0
        eq.params["low_mid_gain_db"] = round(max(-6.0, cur_lm - 2.8), 2)

        touched = 0
        for trk in fixed.tracks:
            if not trk.mute and trk.bus == "instruments":
                teq = _ensure_track_eq(trk)
                c_t = float(teq.params.get("low_mid_gain_db", 0.0))
                if c_t > -4.5:
                    teq.params["low_mid_freq"] = float(teq.params.get("low_mid_freq", 310.0))
                    teq.params["low_mid_gain_db"] = round(max(-4.8, c_t - 1.8), 2)
                    touched += 1
        applied.append({
            "id": "low_mid_mud",
            "title": "Cleared Low-Mid Mud (250–500 Hz)",
            "detail": f"Cut 2.8 dB at 310 Hz on Master EQ and cleaned low-mids on {touched} instrument track(s) (was {low_mid_pct:.0f}%).",
        })

    # 4. Heavy Sub Rumble (< 60 Hz)
    if sub_pct > 28.0:
        eq = _ensure_master_fx(fixed, "eq", "fx_master_eq", {"hpf_freq": 34.0})
        eq.params["hpf_freq"] = max(34.0, float(eq.params.get("hpf_freq", 28.0)))
        for trk in fixed.tracks:
            if not trk.mute and trk.bus not in ("bass", "drums"):
                teq = _ensure_track_eq(trk)
                teq.params["hpf_freq"] = max(95.0, float(teq.params.get("hpf_freq", 30.0)))
        applied.append({
            "id": "sub_cleanup",
            "title": "Tightened Sub-Bass (< 60 Hz)",
            "detail": f"High-passed non-bass tracks at 95 Hz and tightened Master HPF to 34 Hz (sub was {sub_pct:.0f}%).",
        })

    # 5. Harsh Presence (2-6 kHz)
    if presence_pct > 26.0:
        eq = _ensure_master_fx(fixed, "eq", "fx_master_eq", {"high_mid_freq": 3200.0, "high_mid_gain_db": 0.0})
        cur_hm = float(eq.params.get("high_mid_gain_db", 0.0))
        eq.params["high_mid_freq"] = 3200.0
        eq.params["high_mid_gain_db"] = round(max(-5.0, cur_hm - 2.2), 2)
        applied.append({
            "id": "presence_tame",
            "title": "Smoothed Harsh Upper-Mids (2–6 kHz)",
            "detail": f"Dipped 2.2 dB around 3.2 kHz on Master EQ to ease listener fatigue (was {presence_pct:.0f}%).",
        })

    # 6. Dark Top-End Air (6-18 kHz)
    if air_pct < 1.2 and presence_pct < 4.5:
        eq = _ensure_master_fx(
            fixed,
            "eq",
            "fx_master_eq",
            {"hpf_freq": 28.0, "high_mid_freq": 2800.0, "high_mid_gain_db": 0.0, "high_gain_db": 0.0},
        )
        cur_hi = float(eq.params.get("high_gain_db", 0.0))
        cur_hm = float(eq.params.get("high_mid_gain_db", 0.0))
        eq.params["high_gain_db"] = round(min(5.5, cur_hi + 2.4), 2)
        eq.params["high_mid_freq"] = float(eq.params.get("high_mid_freq", 2800.0))
        eq.params["high_mid_gain_db"] = round(min(4.5, cur_hm + 1.5), 2)
        applied.append({
            "id": "top_end_air",
            "title": "Opened Silky Top-End Clarity & Air",
            "detail": "Added +2.4 dB high-shelf air and +1.5 dB upper-mid presence on Master EQ.",
        })

    # 7. Stereo Phase Correlation / Mono Compatibility
    if corr < 0.15:
        for trk in fixed.tracks:
            for fx in trk.fx:
                if fx.type == "chorus" and fx.enabled:
                    fx.params["mix"] = min(0.16, float(fx.params.get("mix", 0.3)))
            if trk.send_reverb > 0.28:
                trk.send_reverb = round(trk.send_reverb * 0.72, 3)
        applied.append({
            "id": "stereo_phase",
            "title": "Fixed Stereo Phase Correlation",
            "detail": f"Tamed heavy chorus/reverb width to protect mono compatibility (correlation was {corr:.2f}).",
        })
    elif width < 0.08:
        melodic = [t for t in fixed.tracks if not t.mute and t.bus not in ("bass", "drums")]
        for idx, trk in enumerate(melodic):
            if abs(trk.pan) < 0.05 and len(melodic) > 1:
                trk.pan = -0.24 if (idx % 2 == 0) else 0.24
            if trk.send_reverb < 0.14:
                trk.send_reverb = 0.16
        applied.append({
            "id": "stereo_width",
            "title": "Widened Narrow Stereo Stage",
            "detail": "Gently panned melodic tracks symmetrically and added subtle room reverb depth.",
        })

    # 8. Bus Balance Diagnostics (Bass vs Drums, Vocals vs Drums)
    if "bass bus is" in diags_lower and "louder than drums" in diags_lower:
        for trk in fixed.tracks:
            if not trk.mute and trk.bus == "bass":
                trk.volume = round(max(0.25, trk.volume * 0.85), 3)
            elif not trk.mute and trk.bus == "drums":
                trk.volume = round(min(1.35, trk.volume * 1.14), 3)
        applied.append({
            "id": "bass_drum_balance",
            "title": "Balanced Bass & Drums Low-End",
            "detail": "Tightened bass bus tracks (-15%) and gently lifted drums (+14%) for cleaner punch.",
        })

    if "vocals sit" in diags_lower and "below drums" in diags_lower:
        for trk in fixed.tracks:
            if not trk.mute and trk.bus == "vocals":
                trk.volume = round(min(1.40, trk.volume * 1.18), 3)
                teq = _ensure_track_eq(trk)
                teq.params["high_mid_freq"] = 3000.0
                teq.params["high_mid_gain_db"] = round(min(5.0, float(teq.params.get("high_mid_gain_db", 0.0)) + 2.0), 2)
        applied.append({
            "id": "vocal_lift",
            "title": "Brought Vocals Forward Over Drums",
            "detail": "Lifted vocal bus volume (+18%) and added +2.0 dB presence clarity at 3 kHz.",
        })

    return fixed, applied
