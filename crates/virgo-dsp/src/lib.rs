//! Pure-Rust DSP, PolyBLEP Synthesizer, SoundFont 2, Sampler, FX Chain, Vocal FX & Mix Analyzer
//! for Virgo Studio v2.0 (100% MIT, safe Rust, zero `unsafe`).

pub mod analyzer;
pub mod biquad;
pub mod fx;
pub mod sampler;
pub mod sf2;
pub mod synth;
pub mod vocal_fx;

use thiserror::Error;
use virgo_model::theory::note_name_to_semitone;

pub use analyzer::{
    BandEnergy, BusStemSlice, LoudnessMetrics, MixAnalysis, MixBands, MixFixRecord, analyze_mix,
    analyze_mix_with_stems, compute_and_apply_mix_fixes, measure_lufs_bs1770,
    measure_true_peak_4x,
};
pub use biquad::{Biquad, BiquadCoeffs, CytomicSvf, StereoBiquad, StereoSvf, SvfMode};
pub use fx::{FxChain, FxProcessor, apply_fx_chain};
pub use sampler::{
    ClipPlaybackSpec, MAX_SAMPLER_VOICES, SamplePlayer, StereoSampleBuffer, hermite_sample,
    midi_note_to_drum_key, render_clip, resample_hermite, resample_hermite_stereo,
    wsola_time_stretch, wsola_time_stretch_stereo,
};
pub use sf2::{
    Sf2Cache, Sf2PresetInfo, Sf2Synth, build_minimal_sf2_bytes, list_sf2_presets,
    load_sf2_from_bytes,
};
pub use synth::{
    MAX_SYNTH_VOICES, MAX_UNISON_VOICES, PolySynth, SYNTH_ARCHETYPES, synth_params_for_archetype,
};
pub use vocal_fx::{
    VOICE_CHANGER_PRESETS, VocalProcessOutput, VoiceChangerPresetMeta, YinPitchResult,
    apply_autotune, apply_vocal_fx_chain, apply_voice_changer, compute_waveform_peaks,
    detect_pitch_yin, detect_pitch_yin_with_params, process_vocal_audio,
    psola_pitch_formant_shift, spectral_denoise,
};

/// Default studio sample rate (44.1 kHz).
pub const DEFAULT_SAMPLE_RATE: u32 = 44_100;

/// Errors returned by fallible DSP operations (SoundFont loading, I/O, invalid configs).
#[derive(Debug, Error)]
pub enum DspError {
    #[error("I/O error: {0}")]
    Io(String),
    #[error("SoundFont error: {0}")]
    SoundFont(String),
    #[error("Invalid parameter: {0}")]
    InvalidParam(String),
}

/// Convert a MIDI note number (fractional allowed) to frequency in Hz (`A4 = 69 -> 440.0 Hz`).
#[inline]
#[must_use]
pub fn midi_to_hz(midi_note: f64) -> f64 {
    440.0 * 2.0_f64.powf((midi_note - 69.0) / 12.0)
}

/// Convert a frequency in Hz to a fractional MIDI note number (`440.0 Hz -> 69.0`).
#[inline]
#[must_use]
pub fn hz_to_midi(hz: f64) -> f64 {
    if hz <= 1e-6 {
        0.0
    } else {
        69.0 + 12.0 * (hz / 440.0).log2()
    }
}

/// Convert decibels to linear amplitude ratio.
#[inline]
#[must_use]
pub fn db_to_linear(db: f64) -> f64 {
    10.0_f64.powf(db / 20.0)
}

/// Convert linear amplitude ratio to decibels (clamped at `-120.0 dB` floor).
#[inline]
#[must_use]
pub fn linear_to_db(lin: f64) -> f64 {
    if lin <= 1e-6 {
        -120.0
    } else {
        (20.0 * lin.log10()).max(-120.0)
    }
}

/// Return sorted pitch classes (`0..12`) for a key and scale name, or from `custom_notes`.
#[must_use]
pub fn scale_pitch_classes(key: &str, scale: &str, custom_notes: Option<&[i32]>) -> Vec<i32> {
    if let Some(custom) = custom_notes
        && !custom.is_empty()
    {
        let mut pcs: Vec<i32> = custom.iter().map(|&n| n.rem_euclid(12)).collect();
        pcs.sort_unstable();
        pcs.dedup();
        return pcs;
    }

    let cleaned_key = key
        .trim()
        .to_ascii_uppercase()
        .replace("MAJOR", "")
        .replace("MINOR", "");
    let root = note_name_to_semitone(cleaned_key.trim());
    let norm_scale = scale.trim().to_ascii_lowercase().replace(' ', "_");
    let intervals: &[i32] = match norm_scale.as_str() {
        "major" | "ionian" => &[0, 2, 4, 5, 7, 9, 11],
        "minor" | "natural_minor" | "aeolian" => &[0, 2, 3, 5, 7, 8, 10],
        "dorian" => &[0, 2, 3, 5, 7, 9, 10],
        "phrygian" => &[0, 1, 3, 5, 7, 8, 10],
        "lydian" => &[0, 2, 4, 6, 7, 9, 11],
        "mixolydian" => &[0, 2, 4, 5, 7, 9, 10],
        "harmonic_minor" => &[0, 2, 3, 5, 7, 8, 11],
        "melodic_minor" => &[0, 2, 3, 5, 7, 9, 11],
        "pentatonic_major" => &[0, 2, 4, 7, 9],
        "pentatonic_minor" => &[0, 3, 5, 7, 10],
        "blues" => &[0, 3, 5, 6, 7, 10],
        "hirajoshi" => &[0, 2, 3, 7, 8],
        "whole_tone" => &[0, 2, 4, 6, 8, 10],
        "chromatic" => &[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
        _ => &[0, 2, 4, 5, 7, 9, 11],
    };

    let mut pcs: Vec<i32> = intervals
        .iter()
        .map(|&iv| (root + iv).rem_euclid(12))
        .collect();
    pcs.sort_unstable();
    pcs.dedup();
    pcs
}

/// Snap a fractional MIDI pitch to the nearest pitch in the requested key & scale.
#[must_use]
pub fn snap_midi_to_scale(
    midi_pitch: f64,
    key: &str,
    scale: &str,
    custom_notes: Option<&[i32]>,
) -> f64 {
    let allowed = scale_pitch_classes(key, scale, custom_notes);
    let base_oct = (midi_pitch / 12.0).floor() as i32;
    let mut best = midi_pitch.round();
    let mut best_dist = f64::INFINITY;
    for oct_shift in -1..=1 {
        for &pc in &allowed {
            let cand = f64::from((base_oct + oct_shift) * 12 + pc);
            let dist = (cand - midi_pitch).abs();
            if dist < best_dist {
                best_dist = dist;
                best = cand;
            }
        }
    }
    best
}

/// Shift a MIDI pitch by `degree_delta` diatonic scale steps within `(key, scale)`.
#[must_use]
pub fn diatonic_shift_midi(midi_note: i32, degree_delta: i32, key: &str, scale: &str) -> i32 {
    let allowed = scale_pitch_classes(key, scale, None);
    let snapped = snap_midi_to_scale(f64::from(midi_note), key, scale, None).round() as i32;
    let mut ladder = Vec::with_capacity(allowed.len() * 11);
    for octv in 0..11 {
        for &pc in &allowed {
            ladder.push(octv * 12 + pc);
        }
    }
    if ladder.is_empty() {
        return midi_note;
    }
    let mut best_idx = 0_usize;
    let mut best_dist = i32::MAX;
    for (i, &note) in ladder.iter().enumerate() {
        let d = (note - snapped).abs();
        if d < best_dist {
            best_dist = d;
            best_idx = i;
        }
    }
    let new_idx = (best_idx as isize + degree_delta as isize)
        .clamp(0, (ladder.len() - 1) as isize) as usize;
    ladder[new_idx]
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Map, Value, json};
    use std::f64::consts::PI;
    use std::sync::Arc;
    use virgo_model::{
        AutoTuneConfig, FXModule, ProjectState, Track, VocalChainConfig, VoiceChangerConfig,
    };

    fn rms(buf: &[f32]) -> f64 {
        if buf.is_empty() {
            return 0.0;
        }
        let sq: f64 = buf.iter().map(|&s| f64::from(s) * f64::from(s)).sum();
        (sq / (buf.len() as f64)).sqrt()
    }

    fn gen_sine(freq_hz: f64, amp: f32, sr: u32, len: usize) -> Vec<f32> {
        let sr_f = f64::from(sr);
        (0..len)
            .map(|i| ((2.0 * PI * freq_hz * (i as f64) / sr_f).sin() as f32) * amp)
            .collect()
    }

    #[test]
    fn test_polyblep_all_archetypes_produce_finite_audio() {
        let sr = 44_100;
        let block = 1024;
        let mut left = vec![0.0_f32; block];
        let mut right = vec![0.0_f32; block];

        for &archetype in SYNTH_ARCHETYPES {
            let mut synth = PolySynth::from_archetype(archetype, sr);
            synth.note_on(60, 110);
            synth.note_on(64, 100);
            synth.note_on(67, 100);

            let mut total_energy = 0.0_f64;
            for _ in 0..8 {
                synth.process_block(&mut left, &mut right);
                for i in 0..block {
                    assert!(
                        left[i].is_finite() && right[i].is_finite(),
                        "non-finite sample in archetype {archetype}"
                    );
                    total_energy += f64::from(left[i]) * f64::from(left[i])
                        + f64::from(right[i]) * f64::from(right[i]);
                }
            }
            assert!(
                total_energy > 1e-4,
                "archetype '{archetype}' produced near-zero energy ({total_energy})"
            );
        }
    }

    #[test]
    fn test_synth_sustain_pitch_bend_and_voice_stealing() {
        let sr = 44_100;
        let mut synth = PolySynth::from_archetype("saw", sr);
        synth.set_sustain_pedal(true);
        synth.note_on(60, 110);
        synth.note_off(60);

        // Must stay sustained while CC64 is down
        let mut l = vec![0.0_f32; 2048];
        let mut r = vec![0.0_f32; 2048];
        for _ in 0..10 {
            synth.process_block(&mut l, &mut r);
        }
        assert!(rms(&l) > 0.01, "note should remain held while CC64 is down");
        assert_eq!(synth.active_voice_count(), 1);

        // Pitch bend +2 semitones without crashing or NaN
        synth.set_pitch_bend(1.0);
        synth.process_block(&mut l, &mut r);
        assert!(l.iter().all(|s| s.is_finite()));

        // Release pedal and ensure voice steals smoothly past MAX_SYNTH_VOICES
        synth.set_sustain_pedal(false);
        for n in 36..(36 + (MAX_SYNTH_VOICES as i32) + 8) {
            synth.note_on(n, 95);
        }
        assert_eq!(synth.active_voice_count(), MAX_SYNTH_VOICES);
        synth.process_block(&mut l, &mut r);
        assert!(l.iter().all(|s| s.is_finite()) && rms(&l) > 0.01);
    }

    #[test]
    fn test_sf2_synth_and_cache() -> Result<(), Box<dyn std::error::Error>> {
        let sr = 44_100_u32;
        // Generate a single looped 261.63 Hz (MIDI 60 C4) wave in a spec-compliant SF2 blob
        let period = (f64::from(sr) / midi_to_hz(60.0)).round() as usize;
        let pcm = gen_sine(midi_to_hz(60.0), 0.75, sr, period * 20);
        let sf2_bytes = build_minimal_sf2_bytes(
            "Virgo Test SF2",
            "Test Sine Piano",
            sr,
            60,
            &pcm,
            period * 2,
            period * 18,
            1,
        );

        let sf = load_sf2_from_bytes(&sf2_bytes)?;
        let cache = Sf2Cache::new();
        cache.insert("virtual/test.sf2", Arc::clone(&sf));
        assert_eq!(cache.len(), 1);

        let presets = list_sf2_presets(&sf);
        assert!(!presets.is_empty());
        assert_eq!(presets[0].bank, 0);
        assert_eq!(presets[0].program, 0);

        let mut synth = Sf2Synth::new(sf, sr)?;
        synth.select_bank_program(0, 0);
        synth.set_sustain_cc64(0, true);
        synth.note_on(0, 60, 110);
        synth.note_on(0, 67, 100);
        synth.set_pitch_bend(0, 0.25);

        let mut left = vec![0.0_f32; 4096];
        let mut right = vec![0.0_f32; 4096];
        synth.process_block(&mut left, &mut right);

        assert!(left.iter().all(|s| s.is_finite()));
        assert!(right.iter().all(|s| s.is_finite()));
        assert!(rms(&left) > 0.01 && rms(&right) > 0.01);

        synth.all_notes_off(true);
        Ok(())
    }

    #[test]
    fn test_wsola_keep_pitch_preserves_duration_energy_and_pitch() {
        let sr = 44_100_u32;
        let len = sr as usize; // 1.0 s of 440 Hz sine
        let sine = gen_sine(440.0, 0.6, sr, len);
        let in_rms = rms(&sine);

        // 1.5x faster (output ~0.667 s) while preserving 440 Hz pitch
        let fast = wsola_time_stretch(&sine, 1.5, sr);
        let expected_fast = ((len as f64) / 1.5).round() as usize;
        assert!(
            fast.len().abs_diff(expected_fast) <= 2,
            "expected len ~{expected_fast}, got {}",
            fast.len()
        );
        let fast_rms = rms(&fast);
        assert!(
            (fast_rms - in_rms).abs() < 0.12,
            "WSOLA energy drifted: in={in_rms:.3}, out={fast_rms:.3}"
        );

        let yin = detect_pitch_yin(&fast, sr);
        let voiced_f0: Vec<f64> = yin
            .f0_hz
            .iter()
            .zip(&yin.voiced)
            .filter_map(|(&f, &v)| if v { Some(f) } else { None })
            .collect();
        assert!(!voiced_f0.is_empty(), "WSOLA output should have voiced pitch");
        let mean_f0 = voiced_f0.iter().sum::<f64>() / (voiced_f0.len() as f64);
        assert!(
            (mean_f0 - 440.0).abs() < 15.0,
            "WSOLA keep_pitch drifted from 440 Hz to {mean_f0:.1} Hz"
        );

        // Hermite resample at 2.0x halves length cleanly
        let half = resample_hermite(&sine, 2.0);
        assert_eq!(half.len(), len / 2);
    }

    #[test]
    fn test_fx_chain_pdc_and_sidechain_ducking() -> Result<(), Box<dyn std::error::Error>> {
        let sr = 44_100_u32;
        let n = 8192_usize;

        // 1. Sidechain compressor ducks steady bass signal when loud kick sidechain fires
        let mut bass_l = gen_sine(110.0, 0.5, sr, n);
        let mut bass_r = bass_l.clone();
        let dry_rms = rms(&bass_l[2048..6144]);

        let mut sc_l = vec![0.0_f32; n];
        let mut sc_r = vec![0.0_f32; n];
        for i in 1024..6144 {
            let v = ((2.0 * PI * 60.0 * (i as f64) / f64::from(sr)).sin() as f32) * 0.95;
            sc_l[i] = v;
            sc_r[i] = v;
        }

        let mut comp_params = Map::new();
        comp_params.insert("threshold_db".into(), Value::from(-24.0));
        comp_params.insert("ratio".into(), Value::from(10.0));
        comp_params.insert("attack_ms".into(), Value::from(2.0));
        comp_params.insert("release_ms".into(), Value::from(120.0));
        comp_params.insert("makeup_db".into(), Value::from(0.0));

        let comp_mod = FXModule {
            id: "fx_sc".into(),
            fx_type: "compressor".into(),
            enabled: true,
            params: comp_params,
        };
        let mut chain = FxChain::from_modules(&[comp_mod], 120.0, sr);
        chain.process_block_with_sidechain(&mut bass_l, &mut bass_r, Some((&sc_l, &sc_r)));
        let ducked_rms = rms(&bass_l[2048..6144]);
        assert!(
            ducked_rms < dry_rms * 0.55,
            "sidechain should duck bass significantly (dry={dry_rms:.3}, ducked={ducked_rms:.3})"
        );

        // 2. Full 10-FX chain including lookahead limiter PDC latency & ceiling enforcement
        let types = [
            "eq",
            "compressor",
            "saturation",
            "chorus",
            "delay",
            "reverb",
            "filter",
            "deesser",
            "stereo_widener",
            "limiter",
        ];
        let modules: Vec<FXModule> = types
            .iter()
            .enumerate()
            .map(|(i, &t)| FXModule {
                id: format!("fx_{i}"),
                fx_type: t.to_string(),
                enabled: true,
                params: Map::new(),
            })
            .collect();
        let mut full_chain = FxChain::from_modules(&modules, 120.0, sr);
        assert!(
            full_chain.latency_samples() > 0,
            "lookahead limiter must report non-zero PDC latency"
        );

        // Drive hot signal (> 1.0) through full chain and verify brickwall ceiling <= -1.0 dBTP
        let mut hot_l = gen_sine(440.0, 1.4, sr, n);
        let mut hot_r = gen_sine(440.0, 1.4, sr, n);
        full_chain.process_block(&mut hot_l, &mut hot_r);
        let max_pk = hot_l
            .iter()
            .chain(hot_r.iter())
            .fold(0.0_f32, |a, &b| a.max(b.abs()));
        let ceiling_lin = db_to_linear(-1.0) as f32 + 0.005;
        assert!(
            max_pk <= ceiling_lin,
            "limiter exceeded ceiling: peak={max_pk:.4} > {ceiling_lin:.4}"
        );
        Ok(())
    }

    #[test]
    fn test_autotune_snaps_off_key_sine_toward_scale_note() {
        let sr = 44_100_u32;
        // MIDI 69.42 (~450.8 Hz) is off-key between A4 (69, 440 Hz, in C major) and A#4 (70, out of scale)
        let off_midi = 69.42_f64;
        let off_hz = midi_to_hz(off_midi);
        let sig = gen_sine(off_hz, 0.5, sr, sr as usize);

        let cfg = AutoTuneConfig {
            enabled: true,
            mode: "hard_tune".to_string(),
            key: Some("C".to_string()),
            scale: Some("major".to_string()),
            custom_notes: Vec::new(),
            retune_speed_ms: 4.0,
            humanize: 0.0,
            formant_shift_st: 0.0,
            mix: 1.0,
        };

        let (out_l, _out_r, curve) = apply_autotune(&sig, &sig, &cfg, "C", "major", sr);
        assert!(!curve.is_empty());

        // Measure output pitch in the steady middle section
        let mid_slice = &out_l[(sr as usize / 4)..(sr as usize * 3 / 4)];
        let yin_out = detect_pitch_yin(mid_slice, sr);
        let voiced_midi: Vec<f64> = yin_out
            .f0_hz
            .iter()
            .zip(&yin_out.voiced)
            .filter_map(|(&f, &v)| if v && f > 50.0 { Some(hz_to_midi(f)) } else { None })
            .collect();
        assert!(!voiced_midi.is_empty(), "tuned output must be voiced");
        let avg_midi = voiced_midi.iter().sum::<f64>() / (voiced_midi.len() as f64);
        let target_a4 = 69.0_f64;
        assert!(
            (avg_midi - target_a4).abs() < (off_midi - target_a4).abs() * 0.45,
            "Auto-Tune failed to snap toward A4 (69.0): raw={off_midi:.2}, tuned={avg_midi:.2}"
        );
    }

    #[test]
    fn test_voice_changer_presets_and_vocal_pipeline() {
        let sr = 44_100_u32;
        let sig = gen_sine(220.0, 0.45, sr, sr as usize / 2);

        for mode in [
            "robotic",
            "telephone",
            "radio",
            "dark_dragon",
            "demon",
            "anime",
            "ethereal_choir",
            "lofi",
            "vocoder",
            "pa_announcer",
            "underwater",
        ] {
            let cfg = VoiceChangerConfig {
                enabled: true,
                mode: mode.to_string(),
                strength: 0.9,
                pitch_shift_st: 0.0,
                formant_shift_st: 0.0,
                intensity: 0.7,
                robot_mix: 0.0,
                drive: 0.0,
            };
            let (wl, wr) = apply_voice_changer(&sig, &sig, &cfg, sr, 120.0);
            assert_eq!(wl.len(), sig.len());
            assert!(wl.iter().all(|s| s.is_finite()) && wr.iter().all(|s| s.is_finite()));
            assert!(
                rms(&wl) > 0.005,
                "voice changer preset '{mode}' produced silence"
            );
        }

        // Full non-destructive vocal studio pipeline (with STFT Wiener denoise + vocal FX chain)
        let vc = VocalChainConfig {
            enabled: true,
            denoise_amount: 0.4,
            ..Default::default()
        };
        let out = process_vocal_audio(
            &sig,
            &sig,
            &AutoTuneConfig::default(),
            &VoiceChangerConfig::default(),
            &vc,
            "C",
            "minor",
            120.0,
            sr,
        );
        assert_eq!(out.left.len(), sig.len());
        assert!(!out.waveform_peaks.is_empty());
        assert!(rms(&out.left) > 0.01);
    }

    #[test]
    fn test_bs1770_lufs_calibration_and_mix_analyzer() {
        // Stereo 1 kHz sine at -14.0 dBFS peak must measure within +/- 0.6 dB of -14.0 LUFS
        let amp = db_to_linear(-14.0) as f32;
        for sr in [44_100_u32, 48_000_u32] {
            let len = (sr as usize) * 2;
            let tone = gen_sine(1000.0, amp, sr, len);
            let analysis = analyze_mix(&tone, &tone, sr);
            assert!(!analysis.is_silent);
            assert!(
                (analysis.integrated_lufs - (-14.0)).abs() <= 0.6,
                "BS.1770 calibration failed at {sr} Hz: got {:.2} LUFS (expected -14.0 +/- 0.6)",
                analysis.integrated_lufs
            );
            assert!(
                (analysis.true_peak_dbtp - (-14.0)).abs() <= 0.3,
                "True peak failed at {sr} Hz: got {:.2} dBTP",
                analysis.true_peak_dbtp
            );
            assert!((analysis.stereo_correlation - 1.0).abs() < 0.01);
            // 1 kHz tone should dominate the 500-2k Hz band (`high_mid`)
            assert!(
                analysis.bands.high_mid.pct > 85.0,
                "1 kHz sine should dominate high_mid band, got {:.1}%",
                analysis.bands.high_mid.pct
            );
        }

        // Verify JSON keys match Virgo MixAnalysis schema
        let tone = gen_sine(350.0, 0.2, 44_100, 44_100);
        let analysis = analyze_mix(&tone, &tone, 44_100);
        let v = serde_json::to_value(&analysis).unwrap_or(json!({}));
        assert!(v.get("integrated_lufs").is_some());
        assert!(v.get("short_term_max_lufs").is_some());
        assert!(v.get("momentary_max_lufs").is_some());
        assert!(v.get("true_peak_dbtp").is_some());
        assert!(v.get("bands").and_then(|b| b.get("low_mid")).is_some());
        assert!(v.get("bands").and_then(|b| b.get("presence")).is_some());
        assert!(analysis.bands.low_mid.pct > 80.0);
    }

    #[test]
    fn test_auto_fix_mix_doctor() {
        let mut project = ProjectState::default();
        project.transport.master_volume = 1.05;
        project.master_fx.clear();

        let pad = Track {
            name: "Warm Pad".into(),
            bus: "instruments".into(),
            pan: 0.0,
            send_reverb: 0.05,
            ..Default::default()
        };

        let lead = Track {
            name: "Lead Synth".into(),
            bus: "instruments".into(),
            pan: 0.0,
            send_reverb: 0.05,
            ..Default::default()
        };

        let bass = Track {
            name: "Sub Bass".into(),
            bus: "bass".into(),
            volume: 0.9,
            ..Default::default()
        };

        let drums = Track {
            name: "Drums".into(),
            bus: "drums".into(),
            volume: 0.7,
            ..Default::default()
        };

        project.tracks = vec![pad, lead, bass, drums];

        // Construct a problematic analysis: clipping, hot LUFS, muddy low-mid, mono width, loud bass
        let mut bands = MixBands::silent();
        bands.low_mid.pct = 42.0;
        bands.sub.pct = 31.0;
        bands.air.pct = 0.5;
        bands.presence.pct = 2.0;

        let analysis = MixAnalysis {
            duration_s: 4.0,
            is_silent: false,
            integrated_lufs: -5.5,
            short_term_max_lufs: -4.8,
            momentary_max_lufs: -4.2,
            true_peak_dbtp: 0.8,
            sample_peak_dbfs: 0.0,
            clipping_events: 14,
            stereo_width: 0.02,
            stereo_correlation: 0.98,
            dynamic_range_db: 6.3,
            crest_factor_db: 5.5,
            bands,
            diagnostics: vec![
                "Bass bus is 6.2 dB louder than drums — tighten bass level for balanced low-end."
                    .to_string(),
            ],
        };

        let (fixed, records) = compute_and_apply_mix_fixes(&project, &analysis);
        // Must not mutate original project
        assert!(project.master_fx.is_empty());

        let ids: Vec<&str> = records.iter().map(|r| r.id.as_str()).collect();
        assert!(ids.contains(&"true_peak"));
        assert!(ids.contains(&"loudness_tame"));
        assert!(ids.contains(&"low_mid_mud"));
        assert!(ids.contains(&"sub_cleanup"));
        assert!(ids.contains(&"top_end_air"));
        assert!(ids.contains(&"stereo_width"));
        assert!(ids.contains(&"bass_drum_balance"));

        // Master limiter must be engaged at -1.0 dBTP
        let lim = fixed.master_fx.iter().find(|m| m.fx_type == "limiter");
        assert!(lim.is_some());
        if let Some(l) = lim {
            assert_eq!(l.params.get("ceiling_db").and_then(Value::as_f64), Some(-1.0));
        }

        // Melodic tracks should be symmetrically panned
        assert!(fixed.tracks[0].pan < -0.1);
        assert!(fixed.tracks[1].pan > 0.1);
        // Bass lowered, drums lifted
        assert!(fixed.tracks[2].volume < project.tracks[2].volume);
        assert!(fixed.tracks[3].volume > project.tracks[3].volume);
    }

    #[test]
    fn test_render_clip_reverse_fades_and_sample_player() {
        let sr = 44_100_u32;
        let len = sr as usize / 2;
        // Ramp-up tone so reversing turns it into a ramp-down tone
        let mut src_l = gen_sine(330.0, 0.7, sr, len);
        for (i, s) in src_l.iter_mut().enumerate() {
            *s *= (i as f32) / (len as f32);
        }
        let src_r = src_l.clone();

        let spec = ClipPlaybackSpec {
            start_sample: 0,
            offset_samples: 0,
            duration_samples: None,
            gain: 0.9,
            playback_rate: 0.8,
            keep_pitch: true,
            reversed: true,
            fade_in_samples: 400,
            fade_out_samples: 400,
            declick_samples: 96,
            pan: 0.0,
        };
        let (out_l, out_r) = render_clip(&src_l, &src_r, &spec, sr);
        let expected_len = ((len as f64) / 0.8).round() as usize;
        assert!(out_l.len().abs_diff(expected_len) <= 4);
        assert_eq!(out_l.len(), out_r.len());
        // Reversed ramp should have higher energy in first quarter (after fade-in) than last quarter
        let q1_rms = rms(&out_l[1000..(out_l.len() / 4)]);
        let q4_rms = rms(&out_l[(out_l.len() * 3 / 4)..(out_l.len() - 1000)]);
        assert!(q1_rms > q4_rms * 1.5, "reversed clip envelope did not flip");
        assert!(out_l[0].abs() < 1e-4 && out_l[out_l.len() - 1].abs() < 1e-4);

        // Real-time SamplePlayer one-shot + pitched voices
        let buf = Arc::new(StereoSampleBuffer::from_mono(&gen_sine(440.0, 0.6, sr, 4096), sr));
        let mut player = SamplePlayer::new(sr);
        player.trigger_oneshot(Arc::clone(&buf), 115, -0.3, 0.9);
        player.trigger_pitched(Arc::clone(&buf), 67, 60, 100, 0.3, 0.8);
        let mut pl = vec![0.0_f32; 2048];
        let mut pr = vec![0.0_f32; 2048];
        player.process_block(&mut pl, &mut pr);
        assert!(rms(&pl) > 0.05 && rms(&pr) > 0.05);
        assert_eq!(midi_note_to_drum_key(36), "kick");
        assert_eq!(midi_note_to_drum_key(38), "snare");
    }

    #[test]
    fn test_spectral_denoise_reduces_noise_floor() {
        let sr = 44_100_u32;
        let n = sr as usize;
        // Deterministic broadband hiss + 440 Hz tone in the middle third only
        let mut rng: u64 = 0x1234_5678_9ABC_DEF0;
        let mut noisy = vec![0.0_f32; n];
        for (i, slot) in noisy.iter_mut().enumerate() {
            rng ^= rng << 13;
            rng ^= rng >> 7;
            rng ^= rng << 17;
            let u = (((rng >> 11) as f64) / ((1_u64 << 53) as f64)) * 2.0 - 1.0;
            let hiss = (u * 0.04) as f32;
            let tone = if i > n / 3 && i < (2 * n) / 3 {
                ((2.0 * PI * 440.0 * (i as f64) / f64::from(sr)).sin() as f32) * 0.45
            } else {
                0.0
            };
            *slot = tone + hiss;
        }
        let before_gap_rms = rms(&noisy[2000..(n / 3 - 2000)]);
        let (clean_l, _clean_r) = spectral_denoise(&noisy, &noisy, 0.85, sr);
        let after_gap_rms = rms(&clean_l[2000..(n / 3 - 2000)]);
        let tone_rms = rms(&clean_l[(n / 3 + 2000)..((2 * n) / 3 - 2000)]);
        assert!(
            after_gap_rms < before_gap_rms * 0.35,
            "denoiser failed to suppress noise floor (before={before_gap_rms:.4}, after={after_gap_rms:.4})"
        );
        assert!(tone_rms > 0.15, "denoiser crushed the desired tone ({tone_rms:.4})");
    }

    #[test]
    fn test_true_peak_4x_catches_intersample_overs() {
        // Nyquist/4 sine shifted by pi/4: samples are +/-0.7071 (-3.01 dBFS), true analog peak is 1.0 (0 dBTP)
        let n = 4096_usize;
        let sig: Vec<f32> = (0..n)
            .map(|i| (0.5 * PI * (i as f64) + 0.25 * PI).sin() as f32)
            .collect();
        let sample_pk = sig.iter().fold(0.0_f32, |a, &b| a.max(b.abs()));
        let tp = measure_true_peak_4x(&sig, &sig);
        assert!(sample_pk < 0.72, "expected sample peak ~0.707, got {sample_pk}");
        assert!(
            tp > 0.96,
            "4x true-peak detector missed inter-sample peak: got {tp:.4} (expected ~1.0)"
        );
    }

    #[test]
    fn test_offline_render_notes_and_fx_hot_sync_and_bus_stems() -> Result<(), Box<dyn std::error::Error>> {
        let sr = 44_100_u32;
        let notes = vec![
            virgo_model::MidiNote {
                id: "n1".into(),
                pitch: 60,
                start_beat: 0.0,
                duration_beat: 1.0,
                velocity: 110,
                lyric: None,
            },
            virgo_model::MidiNote {
                id: "n2".into(),
                pitch: 64,
                start_beat: 0.5,
                duration_beat: 1.0,
                velocity: 105,
                lyric: None,
            },
        ];

        // PolySynth offline render_notes with filter cutoff automation
        let mut synth = PolySynth::from_archetype("supersaw", sr);
        let auto = vec![0.65_f32; sr as usize];
        let (sl, sr_buf) = synth.render_notes(&notes, 120.0, sr as usize, Some(&auto));
        assert!(rms(&sl) > 0.02 && rms(&sr_buf) > 0.02);

        // Sf2Synth offline render_notes
        let period = (f64::from(sr) / midi_to_hz(60.0)).round() as usize;
        let pcm = gen_sine(midi_to_hz(60.0), 0.7, sr, period * 16);
        let sf2_bytes = build_minimal_sf2_bytes("Test", "Tone", sr, 60, &pcm, period * 2, period * 14, 1);
        let sf = load_sf2_from_bytes(&sf2_bytes)?;
        let mut sf2 = Sf2Synth::new(sf, sr)?;
        let (fl, fr) = sf2.render_notes(&notes, 0, 0, 120.0, sr as usize);
        assert!(rms(&fl) > 0.01 && rms(&fr) > 0.01);

        // FxChain hot sync updates parameters without dropping modules
        let mut m1 = FXModule {
            id: "fx_rev".into(),
            fx_type: "reverb".into(),
            enabled: true,
            params: Map::new(),
        };
        let mut chain = FxChain::from_modules(&[m1.clone()], 120.0, sr);
        let mut l = gen_sine(440.0, 0.3, sr, 2048);
        let mut r = l.clone();
        chain.process_block(&mut l, &mut r);
        m1.params.insert("decay_s".into(), Value::from(3.5));
        chain.sync_from_modules(&[m1], 128.0);
        assert_eq!(chain.processors().len(), 1);
        chain.process_block(&mut l, &mut r);
        assert!(l.iter().all(|s| s.is_finite()));

        // Bus stem relative balance diagnostics
        let drums = gen_sine(120.0, 0.35, sr, sr as usize);
        let quiet_vocals = gen_sine(880.0, 0.08, sr, sr as usize);
        let loud_bass = gen_sine(75.0, 0.75, sr, sr as usize);
        let master: Vec<f32> = (0..sr as usize)
            .map(|i| (drums[i] + quiet_vocals[i] + loud_bass[i]) * 0.4)
            .collect();
        let stems: [BusStemSlice<'_>; 3] = [
            ("drums", &drums, &drums),
            ("vocals", &quiet_vocals, &quiet_vocals),
            ("bass", &loud_bass, &loud_bass),
        ];
        let analysis = analyze_mix_with_stems(&master, &master, sr, Some(&stems));
        let joined = analysis.diagnostics.join(" | ").to_ascii_lowercase();
        assert!(joined.contains("vocals sit") && joined.contains("below drums"));
        assert!(joined.contains("bass bus is") && joined.contains("louder than drums"));
        Ok(())
    }

    #[test]
    fn test_sf2_normalizer_handles_odd_info_chunks_and_preset_fallback()
    -> Result<(), Box<dyn std::error::Error>> {
        let sr = 44_100_u32;
        let period = (f64::from(sr) / midi_to_hz(60.0)).round() as usize;
        let pcm = gen_sine(midi_to_hz(60.0), 0.7, sr, period * 16);
        let valid = build_minimal_sf2_bytes("ValidEven", "Tone", sr, 60, &pcm, period * 2, period * 14, 1);

        // Extract `sdta` and `pdta` LIST chunks from `valid`, then rebuild with odd-sized RIFF INFO
        // sub-chunks (matching Virgo v1's Python SF2 writer: INAM=25, ISFT=27 + unknown IGNR=5).
        let mut pos = 12usize;
        let mut sdta_chunk = Vec::new();
        let mut pdta_chunk = Vec::new();
        while pos + 8 <= valid.len() {
            let sz = u32::from_le_bytes(valid[pos + 4..pos + 8].try_into()?) as usize;
            let end = pos + 8 + sz + (sz & 1);
            if &valid[pos..pos + 4] == b"LIST" && pos + 12 <= valid.len() {
                let lt = &valid[pos + 8..pos + 12];
                if lt == b"sdta" {
                    sdta_chunk = valid[pos..end].to_vec();
                } else if lt == b"pdta" {
                    pdta_chunk = valid[pos..end].to_vec();
                }
            }
            pos = end;
        }
        let make_riff_chunk = |tag: &[u8; 4], body: &[u8]| -> Vec<u8> {
            let mut c = Vec::new();
            c.extend_from_slice(tag);
            c.extend_from_slice(&(body.len() as u32).to_le_bytes());
            c.extend_from_slice(body);
            if body.len() & 1 == 1 {
                c.push(0); // RIFF word-alignment pad byte NOT counted in header size
            }
            c
        };
        let mut info_body = b"INFO".to_vec();
        info_body.extend_from_slice(&make_riff_chunk(b"ifil", &[2, 0, 1, 0]));
        info_body.extend_from_slice(&make_riff_chunk(b"isng", b"EMU8000\0"));
        info_body.extend_from_slice(&make_riff_chunk(b"INAM", b"Virgo Odd Length Name!\0")); // 23 bytes (odd!)
        info_body.extend_from_slice(&make_riff_chunk(b"IGNR", b"Orch\0")); // 5 bytes unknown tag!
        info_body.extend_from_slice(&make_riff_chunk(b"ISFT", b"Virgo Python SF2 Writer!\0")); // 25 bytes (odd!)
        let info_list = make_riff_chunk(b"LIST", &info_body);

        let mut riff_body = b"sfbk".to_vec();
        riff_body.extend_from_slice(&info_list);
        riff_body.extend_from_slice(&sdta_chunk);
        riff_body.extend_from_slice(&pdta_chunk);
        let mut odd_sf2 = Vec::new();
        odd_sf2.extend_from_slice(b"RIFF");
        odd_sf2.extend_from_slice(&(riff_body.len() as u32).to_le_bytes());
        odd_sf2.extend_from_slice(&riff_body);

        // Raw `rustysynth` fails on odd INFO chunks; our loader MUST normalize and load cleanly.
        assert!(rustysynth::SoundFont::new(&mut std::io::Cursor::new(&odd_sf2)).is_err());
        let sf = load_sf2_from_bytes(&odd_sf2)?;
        let mut synth = Sf2Synth::new(sf, sr)?;
        // Non-existent (bank=7, program=99) MUST fall back to preset (0, 0) instead of silence.
        synth.select_preset(0, 7, 99);
        synth.note_on(0, 60, 100);
        let mut l = vec![0.0_f32; 2048];
        let mut r = vec![0.0_f32; 2048];
        synth.process_block(&mut l, &mut r);
        assert!(rms(&l) > 0.02 && rms(&r) > 0.02, "expected audible SF2 fallback output");
        Ok(())
    }

    #[test]
    fn test_limiter_monotonic_deque_enforces_exact_ceiling()
    -> Result<(), Box<dyn std::error::Error>> {
        let sr = 44_100_u32;
        let mut params = Map::new();
        params.insert("ceiling_db".into(), Value::from(-1.0));
        params.insert("threshold_db".into(), Value::from(-6.0));
        params.insert("release_ms".into(), Value::from(50.0));
        let mod_lim = FXModule {
            id: "lim".into(),
            fx_type: "limiter".into(),
            enabled: true,
            params,
        };
        let mut proc = FxProcessor::from_module(&mod_lim, 120.0, sr).ok_or("missing limiter")?;
        let mut l = gen_sine(440.0, 0.9, sr, 8192);
        let mut r = l.clone();
        // Inject sharp impulses inside the signal
        for idx in [500, 1234, 4096, 6500] {
            l[idx] = 2.4;
            r[idx] = -2.4;
        }
        proc.process_block(&mut l, &mut r, None);
        let ceil = db_to_linear(-1.0) as f32 + 1e-4;
        for (&sl, &sr_s) in l.iter().zip(r.iter()) {
            assert!(sl.is_finite() && sr_s.is_finite());
            assert!(sl.abs() <= ceil && sr_s.abs() <= ceil, "exceeded ceiling: {sl}, {sr_s}");
        }
        assert!(rms(&l[512..]) > 0.25);
        Ok(())
    }
}
