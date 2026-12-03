from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import soundfile as sf

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "python"))

from asset_generator import ensure_all_assets
from config import SAMPLE_RATE
from dsp.mix_analyzer import analyze_mix
from dsp.renderer import export_project_audio
from project_manager import build_starter_project


def test_mix_analyzer_calibrated_lufs_and_bands():
    # In ITU-R BS.1770-4 stereo, L and R powers sum (2 * (A/sqrt(2))^2 = A^2),
    # so peak amplitude A = 10^(-14/20) on both channels produces exactly ~-14.0 LUFS!
    t = np.arange(SAMPLE_RATE * 2, dtype=np.float64) / SAMPLE_RATE
    amp = 10.0 ** (-14.0 / 20.0)
    sine = (amp * np.sin(2 * np.pi * 1000.0 * t)).astype(np.float32)
    stereo = np.stack([sine, sine], axis=-1)

    report = analyze_mix(stereo, sr=SAMPLE_RATE)
    assert not report["is_silent"]
    assert -15.0 <= report["integrated_lufs"] <= -13.0, f"Unexpected LUFS: {report['integrated_lufs']}"
    assert report["clipping_events"] == 0
    assert report["stereo_correlation"] > 0.98
    assert report["bands"]["high_mid"]["pct"] > 80.0
    assert len(report["diagnostics"]) >= 1


def test_export_wav_flac_mp3_and_stems(tmp_path: Path):
    ensure_all_assets(force=False)
    proj = build_starter_project(name="Export Test Track", genre="Synthpop")

    # 1. 24-bit WAV + Both Bus and Individual Track Stems normalized to -14 LUFS
    res_wav = export_project_audio(
        proj,
        output_dir=tmp_path / "wav_out",
        fmt="wav",
        target_lufs=-14.0,
        export_stems="both",
        start_beat=0.0,
        end_beat=8.0,
    )
    master_wav = Path(res_wav["master_path"])
    assert master_wav.exists() and master_wav.stat().st_size > 100_000
    info = sf.info(str(master_wav))
    assert info.subtype == "PCM_24" and info.channels == 2
    assert len(res_wav["stems"]) >= 5  # 3 active tracks + 3 active buses
    for sp in res_wav["stems"]:
        assert Path(sp).exists() and Path(sp).stat().st_size > 10_000

    analysis = res_wav["analysis"]
    assert not analysis["is_silent"]
    assert analysis["clipping_events"] == 0
    assert analysis["true_peak_dbtp"] <= -0.3
    assert -16.5 <= analysis["integrated_lufs"] <= -11.5

    # 2. FLAC Export
    res_flac = export_project_audio(
        proj, output_dir=tmp_path / "flac_out", fmt="flac", target_lufs=-14.0, export_stems="none", start_beat=0.0, end_beat=4.0
    )
    assert Path(res_flac["master_path"]).exists() and Path(res_flac["master_path"]).suffix == ".flac"

    # 3. MP3 320kbps Export via FFmpeg
    res_mp3 = export_project_audio(
        proj, output_dir=tmp_path / "mp3_out", fmt="mp3", target_lufs=-14.0, export_stems="none", start_beat=0.0, end_beat=4.0
    )
    mp3_file = Path(res_mp3["master_path"])
    assert mp3_file.exists() and mp3_file.suffix == ".mp3" and mp3_file.stat().st_size > 30_000


def test_export_daw_project_formats(tmp_path: Path):
    import json
    import xml.etree.ElementTree as ET
    import zipfile

    from dsp.daw_exporter import export_daw_package

    ensure_all_assets(force=False)
    proj = build_starter_project(name="DAW Verification Session", genre="Synthpop")

    res = export_daw_package(proj, output_dir=tmp_path / "daw_out", fmt="all", include_stems=True)
    mid_p = Path(res["midi_path"])
    dp_p = Path(res["dawproject_path"])
    virgodaw_p = Path(res["virgodaw_path"])

    assert mid_p.exists() and mid_p.read_bytes()[:4] == b"MThd"
    assert dp_p.exists() and zipfile.is_zipfile(dp_p)
    assert virgodaw_p.exists() and zipfile.is_zipfile(virgodaw_p)

    # Verify .dawproject XML schema contents
    with zipfile.ZipFile(dp_p) as zf:
        names = set(zf.namelist())
        assert "metadata.xml" in names and "project.xml" in names
        root = ET.fromstring(zf.read("project.xml"))
        assert root.tag == "Project" and root.attrib.get("version") == "1.0"
        assert len(root.findall(".//Note")) > 0
        assert any(n.startswith("audio/") and n.endswith(".wav") for n in names)

    # Verify .virgodaw self-contained verification archive
    with zipfile.ZipFile(virgodaw_p) as zf:
        names = set(zf.namelist())
        assert "manifest.json" in names and "project.json" in names
        manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
        assert manifest["format"] == "virgo-daw-bundle"
        assert manifest["extension"] == ".virgodaw"
        assert "project.json" in manifest["sha256"]
        assert any(n.startswith("stems/") and n.endswith(".wav") for n in names)


def test_mix_doctor_auto_fix_and_single_ctrl_z_undo():
    from dsp.mix_fixer import compute_and_apply_mix_fixes
    from project_manager import ProjectManager

    ensure_all_assets(force=False)
    pm = ProjectManager()
    orig = build_starter_project(name="Mix Doctor Test", genre="Synthpop")
    pm.replace_project_state(orig.model_dump(), push_undo=False)
    before_master_eq = next(m for m in pm.project.master_fx if m.type == "eq").params.copy()

    # Simulate a muddy + dark + clipping diagnostic report
    synthetic_analysis = {
        "is_silent": False,
        "clipping_events": 4,
        "true_peak_dbtp": 0.4,
        "integrated_lufs": -14.2,
        "stereo_correlation": 0.85,
        "stereo_width": 0.35,
        "bands": {
            "sub": {"pct": 5.0},
            "bass": {"pct": 20.0},
            "low_mid": {"pct": 48.0},
            "high_mid": {"pct": 24.0},
            "presence": {"pct": 2.5},
            "air": {"pct": 0.5},
        },
        "diagnostics": [
            "True peak reaches 0.4 dBTP (4 clipping events)",
            "Low-mid buildup around 250-500 Hz (48% energy)",
            "Top-end air (6-18 kHz) is dark",
        ],
    }

    fixed_proj, fixes = compute_and_apply_mix_fixes(pm.project, synthetic_analysis)
    fix_ids = {f["id"] for f in fixes}
    assert {"true_peak", "low_mid_mud", "top_end_air"}.issubset(fix_ids)

    # Apply atomically with push_undo=True
    pm.replace_project_state(fixed_proj.model_dump(), push_undo=True)
    fixed_eq = next(m for m in pm.project.master_fx if m.type == "eq").params
    assert fixed_eq["low_mid_gain_db"] < before_master_eq["low_mid_gain_db"]
    assert fixed_eq["high_gain_db"] > before_master_eq["high_gain_db"]

    # Single Ctrl+Z undo restores exact original Master EQ & project state!
    ok, restored = pm.undo()
    assert ok
    restored_eq = next(m for m in restored.master_fx if m.type == "eq").params
    assert restored_eq == before_master_eq


def test_capcut_voice_changer_bounce_speed_and_sfx(tmp_path):
    from dsp.renderer import render_project
    from dsp.voice_changer_presets import VOICE_CHANGER_PRESETS, apply_capcut_voice_changer
    from models import VoiceChangerConfig
    from project_manager import ProjectManager
    from sfx_library import ensure_sfx_dirs, list_sfx_library

    # 1. Verify CapCut Voice Changer preset catalog & DSP modes
    assert len(VOICE_CHANGER_PRESETS) >= 35
    sr = 44100
    t = np.arange(sr // 2, dtype=np.float32) / sr
    tone = (0.3 * np.sin(2.0 * np.pi * 220.0 * t)).astype(np.float32)
    stereo = np.stack([tone, tone], axis=-1)

    for mode in ("sweet", "deep", "cyber_singer", "radio", "cave", "glitchy", "vocoder", "underwater"):
        cfg = VoiceChangerConfig(enabled=True, mode=mode, strength=0.85, intensity=0.7)
        out = apply_capcut_voice_changer(stereo, cfg, sr=sr, bpm=120.0)
        assert out.shape == stereo.shape
        assert np.all(np.isfinite(out))
        assert float(np.max(np.abs(out))) > 0.01

    # 2. Verify MIDI clip bounce to editable waveform + speed/reverse rendering
    pm = ProjectManager()
    pm.create_project(name="CapCut Feature Test", genre="Synthpop", bpm=120.0)
    midi_trk = next(t for t in pm.project.tracks if t.type == "midi")
    pm.write_midi_notes(
        midi_trk.id,
        [{"pitch": 60, "start_beat": 0.0, "duration_beat": 2.0, "velocity": 100}],
    )
    clip_id = midi_trk.clips[0].id
    bounced_trk, bounced_clip = pm.bounce_midi_clip_to_audio(midi_trk.id, clip_id)
    assert bounced_trk.type == "audio"
    assert bounced_clip.type == "audio"
    assert len(bounced_clip.waveform_peaks) > 20
    assert Path(bounced_clip.raw_audio_path).exists()

    # Apply Voice Changer + reverse + speed, then render
    pm.reprocess_vocal_clip(
        bounced_trk.id,
        bounced_clip.id,
        voice_changer_updates={"enabled": True, "mode": "cyber_singer", "strength": 0.9, "intensity": 0.75},
    )
    bounced_clip.reversed = True
    bounced_clip.playback_rate = 1.5
    rendered = render_project(pm.project, start_beat=0.0, end_beat=4.0)
    assert not rendered["analysis"]["is_silent"]

    # 3. Verify SFX library folders exist and scan cleanly
    sfx_dir = ensure_sfx_dirs()
    assert sfx_dir.exists()
    lib = list_sfx_library()
    assert "Foley" in lib["categories"]
    assert "Impacts" in lib["categories"]
    assert isinstance(lib["items"], list)
