from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import soundfile as sf

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "python"))

from asset_generator import ensure_all_assets
from config import DEFAULT_SF2_PATH, KITS_DIR, SAMPLE_RATE
from dsp.fx_engine import apply_fx_chain
from dsp.sampler_engine import render_chromatic_sampler, render_drum_track
from dsp.sf2_engine import SF2SoundFont
from dsp.synth_engine import render_synth_notes
from models import FXModule, SynthParams
from presets import DEFAULT_FX_PARAMS, SYNTH_PRESETS
from project_manager import _make_default_step_seq


def _assert_clean_audio(audio: np.ndarray, min_rms: float = 0.005, max_peak: float = 1.05) -> None:
    assert audio.ndim == 2 and audio.shape[1] == 2
    assert len(audio) > 1000
    assert np.all(np.isfinite(audio)), "Audio contains NaN or Inf"
    rms = float(np.sqrt(np.mean(audio.astype(np.float64) ** 2)))
    peak = float(np.max(np.abs(audio)))
    assert rms >= min_rms, f"Audio too quiet/silent: RMS={rms}"
    assert peak <= max_peak, f"Audio clipped/excessive: peak={peak}"


def test_multimode_synth_renders_all_modes(tmp_path: Path):
    notes = [
        {"pitch": 60, "start_beat": 0.0, "duration_beat": 1.0, "velocity": 108},
        {"pitch": 64, "start_beat": 1.0, "duration_beat": 1.0, "velocity": 100},
        {"pitch": 67, "start_beat": 2.0, "duration_beat": 1.5, "velocity": 112},
    ]
    for preset_name in ("Synthpop Poly Saw", "80s FM Electric Lead", "Velvet Chill Pad"):
        params = SynthParams(**SYNTH_PRESETS[preset_name]["params"])
        audio = render_synth_notes(notes, params, total_samples=SAMPLE_RATE * 3, bpm=120.0)
        _assert_clean_audio(audio)
        out = tmp_path / f"{preset_name.replace(' ', '_')}.wav"
        sf.write(str(out), np.clip(audio, -0.99, 0.99), SAMPLE_RATE, subtype="PCM_24")
        assert out.exists() and out.stat().st_size > 10000


def test_drum_kits_and_chromatic_sampler(tmp_path: Path):
    ensure_all_assets(force=False)
    for kit in ("folk_acoustic", "chill_lofi", "synthpop_80s", "cinematic_impacts", "rock_studio"):
        seq = _make_default_step_seq(16, "Synthpop")
        audio = render_drum_track(
            kit_name=kit,
            notes=[],
            step_seq=seq,
            total_samples=SAMPLE_RATE * 2,
            bpm=120.0,
            total_beats=4.0,
        )
        _assert_clean_audio(audio, min_rms=0.01)

    sample_wav = KITS_DIR / "folk_acoustic" / "tom.wav"
    chrom = render_chromatic_sampler(
        sample_path=str(sample_wav),
        root_note=60,
        notes=[
            {"pitch": 55, "start_beat": 0.0, "duration_beat": 0.8, "velocity": 110},
            {"pitch": 67, "start_beat": 1.0, "duration_beat": 0.8, "velocity": 110},
        ],
        total_samples=SAMPLE_RATE * 2,
        bpm=120.0,
    )
    _assert_clean_audio(chrom, min_rms=0.01)


def test_soundfont_sf2_loader_and_playback():
    ensure_all_assets(force=False)
    sf2 = SF2SoundFont(DEFAULT_SF2_PATH)
    presets = sf2.list_presets()
    assert len(presets) >= 10

    notes = [
        {"pitch": 60, "start_beat": 0.0, "duration_beat": 1.5, "velocity": 105},
        {"pitch": 64, "start_beat": 0.25, "duration_beat": 1.5, "velocity": 100},
        {"pitch": 67, "start_beat": 0.5, "duration_beat": 1.5, "velocity": 102},
    ]
    # Test Acoustic Piano (0), Steel Guitar (25), and looped Warm Strings (48)
    for prog in (0, 25, 48):
        audio = sf2.render_notes(notes, bank=0, program=prog, total_samples=SAMPLE_RATE * 2, bpm=120.0)
        _assert_clean_audio(audio, min_rms=0.01)


def test_full_fx_chain_non_clipping():
    notes = [{"pitch": 57, "start_beat": 0.0, "duration_beat": 2.0, "velocity": 118}]
    raw = render_synth_notes(
        notes, SynthParams(**SYNTH_PRESETS["Arena Grit Power Synth"]["params"]), SAMPLE_RATE * 2, 120.0
    )
    chain = [
        FXModule(type=fx_t, enabled=True, params=dict(DEFAULT_FX_PARAMS[fx_t]))  # type: ignore[arg-type]
        for fx_t in ("eq", "compressor", "saturation", "chorus", "delay", "reverb", "limiter")
    ]
    processed = apply_fx_chain(raw, chain, bpm=120.0)
    _assert_clean_audio(processed, min_rms=0.01, max_peak=0.98)
