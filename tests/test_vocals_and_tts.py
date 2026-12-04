from __future__ import annotations

import hashlib
import sys
from pathlib import Path

import numpy as np
import soundfile as sf

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "python"))

from config import SAMPLE_RATE
from dsp.pitch_engine import apply_autotune_audio, detect_pitch_yin
from dsp.vocal_studio import apply_vocal_chain, apply_voice_changer, process_vocal_clip_file
from dsp.voice_backends import SingingNoteEvent, VoiceSynthesisOptions, get_voice_backend
from models import AutoTuneConfig, VocalChainConfig, VoiceChangerConfig
from music_theory import hz_to_midi, midi_to_hz, snap_midi_to_scale


def _make_offkey_vocal_tone(midi_float: float, dur_s: float = 1.2) -> np.ndarray:
    """Harmonic vocal-like test tone at exact fractional MIDI pitch."""
    n = int(dur_s * SAMPLE_RATE)
    t = np.arange(n, dtype=np.float64) / SAMPLE_RATE
    f0 = midi_to_hz(midi_float)
    sig = (
        0.55 * np.sin(2 * np.pi * f0 * t)
        + 0.30 * np.sin(2 * np.pi * 2 * f0 * t)
        + 0.16 * np.sin(2 * np.pi * 3 * f0 * t)
        + 0.08 * np.sin(2 * np.pi * 4 * f0 * t)
    )
    env = np.minimum(1.0, t / 0.03) * np.minimum(1.0, (dur_s - t) / 0.03)
    mono = (sig * env * 0.65).astype(np.float32)
    return np.stack([mono, mono], axis=-1)


def test_autotune_shifts_offkey_vocal_onto_target_scale_and_preserves_raw(tmp_path: Path):
    # Deliberately flat/sharp off-key notes: MIDI 60.42 (42 cents sharp of C4) & 66.55 (between F#4 & G4)
    # In C major, 60.42 must snap to 60.0 (C4) and 66.55 must snap to 67.0 (G4)!
    part1 = _make_offkey_vocal_tone(60.42, 1.0)
    part2 = _make_offkey_vocal_tone(66.55, 1.0)
    raw_audio = np.vstack([part1, part2])

    raw_path = tmp_path / "take_raw.wav"
    proc_path = tmp_path / "take_processed.wav"
    sf.write(str(raw_path), raw_audio, SAMPLE_RATE, subtype="PCM_24")
    raw_hash_before = hashlib.sha256(raw_path.read_bytes()).hexdigest()

    at_cfg = AutoTuneConfig(
        enabled=True,
        mode="hard_tune",
        key="C",
        scale="major",
        retune_speed_ms=4.0,
        humanize=0.0,
        formant_shift_st=0.0,
        mix=1.0,
    )
    vc_cfg = VoiceChangerConfig(enabled=False, mode="off")
    chain_cfg = VocalChainConfig(enabled=False)

    out_path, curve, peaks, dur_s = process_vocal_clip_file(
        raw_path, proc_path, at_cfg, vc_cfg, chain_cfg, "C", "major", 120.0
    )

    # 1. Raw original file must remain 100% untouched (non-destructive)
    raw_hash_after = hashlib.sha256(raw_path.read_bytes()).hexdigest()
    assert raw_hash_before == raw_hash_after
    assert out_path.exists()
    assert len(curve) > 10 and len(peaks) > 10 and dur_s >= 1.9

    # 2. Measure pitch of processed audio and verify both halves locked tightly onto C4 (60) and G4 (67)
    tuned, sr = sf.read(str(out_path), dtype="float32")
    mono = np.mean(tuned, axis=1)
    times, f0, voiced = detect_pitch_yin(mono, sr=sr)

    seg1 = [hz_to_midi(f) for t, f, v in zip(times, f0, voiced) if v and 0.25 <= t <= 0.75]
    seg2 = [hz_to_midi(f) for t, f, v in zip(times, f0, voiced) if v and 1.25 <= t <= 1.75]
    assert len(seg1) >= 5 and len(seg2) >= 5

    med1 = float(np.median(seg1))
    med2 = float(np.median(seg2))
    assert abs(med1 - 60.0) < 0.25, f"Expected ~60.0 (C4), got {med1:.2f}"
    assert abs(med2 - 67.0) < 0.25, f"Expected ~67.0 (G4), got {med2:.2f}"


def test_vocal_chain_harmony_and_voice_changer():
    raw = _make_offkey_vocal_tone(64.0, 1.0)
    chain = VocalChainConfig(
        enabled=True,
        preset_name="Pop Glossy Present",
        harmony_enabled=True,
        harmony_mode="third_up",
        harmony_mix=0.35,
    )
    polished = apply_vocal_chain(raw, chain, project_key="C", project_scale="major", bpm=120.0)
    assert np.all(np.isfinite(polished))
    assert float(np.sqrt(np.mean(polished ** 2))) > 0.02

    for mode in ("deep", "vocoder", "robotic"):
        vc = VoiceChangerConfig(enabled=True, mode=mode)  # type: ignore[arg-type]
        transformed = apply_voice_changer(raw, vc)
        assert np.all(np.isfinite(transformed))
        assert float(np.sqrt(np.mean(transformed ** 2))) > 0.01


def test_text_to_singing_vocaloid_generates_pitched_melody():
    events = [
        SingingNoteEvent(pitch=60, start_beat=0.0, duration_beat=1.0, lyric="Neon", velocity=110),
        SingingNoteEvent(pitch=64, start_beat=1.0, duration_beat=1.0, lyric="lights", velocity=108),
        SingingNoteEvent(pitch=67, start_beat=2.0, duration_beat=1.0, lyric="shine", velocity=112),
        SingingNoteEvent(pitch=72, start_beat=3.0, duration_beat=1.2, lyric="bright", velocity=115),
    ]
    opts = VoiceSynthesisOptions(bpm=120.0, vibrato_rate_hz=5.5, vibrato_depth_cents=25.0)

    for backend_id in ("formant_synth", "hybrid_vocaloid"):
        vb = get_voice_backend(backend_id)
        audio = vb.synthesize_singing(events, opts, sample_rate=SAMPLE_RATE)
        assert audio.ndim == 2 and audio.shape[1] == 2
        assert np.all(np.isfinite(audio))
        rms = float(np.sqrt(np.mean(audio ** 2)))
        assert rms > 0.015, f"{backend_id} produced too quiet audio: {rms}"

        # Confirm pitch rises from note 1 (C4) to note 4 (C5)
        times, f0, voiced = detect_pitch_yin(np.mean(audio, axis=1), sr=SAMPLE_RATE)
        early = [hz_to_midi(f) for t, f, v in zip(times, f0, voiced) if v and 0.1 <= t <= 0.48]
        late = [hz_to_midi(f) for t, f, v in zip(times, f0, voiced) if v and 1.55 <= t <= 2.05]
        assert len(early) >= 2 and len(late) >= 2
        assert float(np.median(late)) > float(np.median(early)) + 4.0, (
            f"Expected rising melody pitch for {backend_id}, got early={np.median(early):.1f}, late={np.median(late):.1f}"
        )


def test_diffsinger_onnx_multilingual_en_ja_tr():
    from dsp.voice_backends.diffsinger_onnx import phonemize_lyric, split_turkish_syllables

    vb = get_voice_backend("diffsinger_onnx")
    if vb.backend_id != "diffsinger_onnx" or not vb.is_available():
        import pytest
        pytest.skip("CHiAKi DiffSinger voicebank not installed yet (run scripts/download_extras.py)")

    assert vb.backend_id == "diffsinger_onnx"
    # Verify EN / JA / TR phonemizers produce valid CHiAKi phonemes
    assert "en/ey" in phonemize_lyric("Stay", "en")
    assert phonemize_lyric("そら", "ja") == ["ja/s", "ja/o", "ja/r", "ja/a"]
    assert "de/oe" in phonemize_lyric("göz", "tr")
    assert "ru/y" in phonemize_lyric("yıl", "tr")
    assert split_turkish_syllables("gözlerinde") == ["göz", "le", "rin", "de"]

    cases = [
        ("en", [
            SingingNoteEvent(pitch=64, start_beat=0.0, duration_beat=0.95, lyric="Stay", velocity=108),
            SingingNoteEvent(pitch=69, start_beat=1.0, duration_beat=1.2, lyric="night", velocity=110),
        ]),
        ("ja", [
            SingingNoteEvent(pitch=64, start_beat=0.0, duration_beat=0.95, lyric="そら", velocity=108),
            SingingNoteEvent(pitch=69, start_beat=1.0, duration_beat=1.2, lyric="ほし", velocity=110),
        ]),
        ("tr", [
            SingingNoteEvent(pitch=64, start_beat=0.0, duration_beat=0.95, lyric="ge", velocity=108),
            SingingNoteEvent(pitch=69, start_beat=1.0, duration_beat=1.2, lyric="ce", velocity=110),
        ]),
    ]
    for lang, events in cases:
        opts = VoiceSynthesisOptions(bpm=112.0, vibrato_rate_hz=5.5, vibrato_depth_cents=18.0, language=lang)
        audio = vb.synthesize_singing(events, opts, sample_rate=SAMPLE_RATE)
        assert audio.ndim == 2 and audio.shape[1] == 2
        assert np.all(np.isfinite(audio))
        rms = float(np.sqrt(np.mean(audio ** 2)))
        assert rms > 0.04, f"DiffSinger {lang} audio too quiet: {rms}"
        _, f0, voiced = detect_pitch_yin(np.mean(audio, axis=1), sr=SAMPLE_RATE, fmin=120.0, fmax=800.0)
        assert np.sum(voiced) >= 10, f"DiffSinger {lang} produced too few voiced frames"


def test_diffsinger_phrase_cache_key_invariance_and_roundtrip(tmp_path: Path, monkeypatch):
    from dsp.voice_backends.diffsinger_onnx import (
        DiffSingerONNXBackend,
        _DiffSingerModelBundle,
        _compute_phrase_cache_key,
    )

    monkeypatch.setenv("VIRGO_DIFFSINGER_CACHE", "1")
    monkeypatch.setenv("VIRGO_DIFFSINGER_CACHE_DIR", str(tmp_path / "phrase_cache"))

    vb_dir = tmp_path / "mock_vb"
    vb_dir.mkdir(parents=True, exist_ok=True)
    (vb_dir / "dsconfig.yaml").write_text("sample_rate: 44100\nhop_size: 512\n", encoding="utf-8")
    bundle = _DiffSingerModelBundle(vb_dir)

    ev_bar1 = [
        SingingNoteEvent(pitch=64, start_beat=0.0, duration_beat=1.0, lyric="Stay", velocity=108),
        SingingNoteEvent(pitch=69, start_beat=1.0, duration_beat=1.2, lyric="night", velocity=110),
    ]
    # Identical phrase shifted +16 beats (e.g. Chorus 2 repeat) MUST map to the exact same cache key
    ev_bar5 = [
        SingingNoteEvent(pitch=64, start_beat=16.0, duration_beat=1.0, lyric="Stay", velocity=108),
        SingingNoteEvent(pitch=69, start_beat=17.0, duration_beat=1.2, lyric="night", velocity=110),
    ]
    ev_diff_pitch = [
        SingingNoteEvent(pitch=65, start_beat=0.0, duration_beat=1.0, lyric="Stay", velocity=108),
        SingingNoteEvent(pitch=69, start_beat=1.0, duration_beat=1.2, lyric="night", velocity=110),
    ]

    opts = VoiceSynthesisOptions(bpm=120.0, breathiness=0.14, brightness=0.65, language="en")
    opts_formant = VoiceSynthesisOptions(bpm=120.0, breathiness=0.14, brightness=0.65, formant_shift_st=-2.0, language="en")

    k1 = _compute_phrase_cache_key(bundle, ev_bar1, opts, language="en")
    k2 = _compute_phrase_cache_key(bundle, ev_bar5, opts, language="en")
    k3 = _compute_phrase_cache_key(bundle, ev_diff_pitch, opts, language="en")
    k4 = _compute_phrase_cache_key(bundle, ev_bar1, opts_formant, language="en")

    assert k1 == k2, "Time-shifted identical phrase must share cache key"
    assert k1 != k3, "Pitch change must invalidate cache key"
    assert k1 != k4, "Formant shift change must invalidate cache key"

    backend = DiffSingerONNXBackend(voicebank_dir=vb_dir)
    dummy_mono = np.linspace(-0.5, 0.5, 1024, dtype=np.float32)
    backend._save_cached_phrase(k1, dummy_mono, breath_lead_s=0.15, sample_rate=44100)

    loaded = backend._load_cached_phrase(k2, phrase_start_s=8.0)
    assert loaded is not None
    mono_out, adj_start_s, sr_out = loaded
    assert sr_out == 44100
    assert abs(adj_start_s - 7.85) < 1e-6
    assert np.array_equal(mono_out, dummy_mono)

    # Confirm custom_assets.list_custom_assets() skips dot-prefixed cache directories like .phrase_cache
    import custom_assets
    vb_root = tmp_path / "voicebanks_root"
    (vb_root / ".phrase_cache").mkdir(parents=True, exist_ok=True)
    (vb_root / "MySinger").mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(custom_assets, "VOICEBANKS_DIR", vb_root)
    listed = custom_assets.list_custom_assets()
    vb_names = [v["name"] for v in listed["voicebanks"]]
    assert ".phrase_cache" not in vb_names
    assert "MySinger" in vb_names


def test_diffsinger_onnx_phrase_cache_hit_identical_audio(tmp_path: Path, monkeypatch):
    from dsp.voice_backends.diffsinger_onnx import DiffSingerONNXBackend

    vb = get_voice_backend("diffsinger_onnx")
    if not isinstance(vb, DiffSingerONNXBackend) or not vb.is_available():
        import pytest
        pytest.skip("CHiAKi DiffSinger voicebank not installed yet")

    monkeypatch.setenv("VIRGO_DIFFSINGER_CACHE", "1")
    monkeypatch.setenv("VIRGO_DIFFSINGER_CACHE_DIR", str(tmp_path / "ds_live_cache"))

    events = [
        SingingNoteEvent(pitch=64, start_beat=0.0, duration_beat=0.95, lyric="Star", velocity=108),
        SingingNoteEvent(pitch=69, start_beat=1.0, duration_beat=1.1, lyric="light", velocity=110),
    ]
    opts = VoiceSynthesisOptions(bpm=116.0, vibrato_rate_hz=5.4, vibrato_depth_cents=18.0, language="en")

    hits0, misses0 = vb.cache_hits, vb.cache_misses
    a1 = vb.synthesize_singing(events, opts, sample_rate=SAMPLE_RATE)
    assert vb.cache_misses == misses0 + 1
    assert vb.cache_hits == hits0

    a2 = vb.synthesize_singing(events, opts, sample_rate=SAMPLE_RATE)
    assert vb.cache_hits == hits0 + 1
    assert vb.cache_misses == misses0 + 1
    assert np.allclose(a1, a2, atol=1e-6), "Cached DiffSinger render must match uncached output identically"
