//! Pure-Rust Klatt formant singing synthesizer (zero external dependencies, 100% offline fallback).
//!
//! Faithful port of `python/dsp/voice_backends/formant_synth.py`.

use std::f64::consts::PI;

use crate::dsp::{
    BiquadCoeffs, FastRng, apply_biquad_mono, apply_klatt_resonator, apply_plate_reverb,
    apply_stereo_chorus, midi_to_hz,
};
use crate::types::{SingingNoteEvent, VocalRenderResult, VoiceSynthesisOptions, measure_rms_peak};

/// Vowel formant preset `(center_hz, bandwidth_hz, gain)`.
const FORMANT_A: [(f64, f64, f32); 4] = [
    (730.0, 85.0, 1.0),
    (1120.0, 110.0, 0.78),
    (2550.0, 160.0, 0.35),
    (3500.0, 220.0, 0.15),
];
const FORMANT_E: [(f64, f64, f32); 4] = [
    (520.0, 75.0, 1.0),
    (1900.0, 120.0, 0.72),
    (2650.0, 165.0, 0.35),
    (3600.0, 220.0, 0.15),
];
const FORMANT_I: [(f64, f64, f32); 4] = [
    (310.0, 65.0, 0.95),
    (2350.0, 115.0, 0.8),
    (3050.0, 175.0, 0.42),
    (3850.0, 230.0, 0.18),
];
const FORMANT_O: [(f64, f64, f32); 4] = [
    (480.0, 75.0, 1.0),
    (880.0, 95.0, 0.72),
    (2480.0, 160.0, 0.28),
    (3400.0, 210.0, 0.12),
];
const FORMANT_U: [(f64, f64, f32); 4] = [
    (340.0, 70.0, 0.95),
    (760.0, 95.0, 0.65),
    (2380.0, 165.0, 0.25),
    (3350.0, 210.0, 0.12),
];
const FORMANT_UH: [(f64, f64, f32); 4] = [
    (600.0, 85.0, 1.0),
    (1250.0, 115.0, 0.72),
    (2500.0, 160.0, 0.3),
    (3500.0, 220.0, 0.14),
];

/// Consonant articulation class for Klatt onset/coda synthesis.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConsonantClass {
    None,
    Fricative,
    Plosive,
    Nasal,
}

/// Core vowel formant target.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FormantVowel {
    A,
    E,
    I,
    O,
    U,
    Uh,
}

impl FormantVowel {
    fn formants(self) -> &'static [(f64, f64, f32); 4] {
        match self {
            Self::A => &FORMANT_A,
            Self::E => &FORMANT_E,
            Self::I => &FORMANT_I,
            Self::O => &FORMANT_O,
            Self::U => &FORMANT_U,
            Self::Uh => &FORMANT_UH,
        }
    }
}

/// Extract `(onset_consonant, core_vowel, coda_consonant)` from a lyric syllable.
pub fn parse_syllable_phonemes(word: &str) -> (ConsonantClass, FormantVowel, ConsonantClass) {
    // Support basic ASCII + Turkish/Japanese vowels cleanly
    let lowered = word.to_lowercase();
    let clean: String = lowered
        .chars()
        .filter_map(|c| match c {
            'a'..='z' => Some(c),
            'â' => Some('a'),
            'î' | 'ı' => Some('i'),
            'ö' => Some('o'),
            'ü' | 'û' => Some('u'),
            'ç' | 'ş' => Some('s'),
            'ğ' => None,
            _ => None,
        })
        .collect();

    if clean.is_empty() {
        return (ConsonantClass::None, FormantVowel::A, ConsonantClass::None);
    }

    let vowel = if clean.contains("ee") || clean.contains("ea") {
        FormantVowel::I
    } else if clean.contains("oo") || clean.contains("ou") {
        FormantVowel::U
    } else if clean.contains("ai") || clean.contains("ay") || clean.contains("ey") {
        FormantVowel::E
    } else if clean.contains("oh") || clean.contains("oa") || clean.contains("ow") {
        FormantVowel::O
    } else {
        let mut found = FormantVowel::A;
        for ch in clean.chars() {
            match ch {
                'a' => {
                    found = FormantVowel::A;
                    break;
                }
                'e' => {
                    found = FormantVowel::E;
                    break;
                }
                'i' | 'y' => {
                    found = FormantVowel::I;
                    break;
                }
                'o' => {
                    found = FormantVowel::O;
                    break;
                }
                'u' => {
                    found = FormantVowel::U;
                    break;
                }
                _ => {}
            }
        }
        found
    };

    let first = clean.chars().next();
    let onset = match first {
        Some('s' | 'f' | 'h' | 'z' | 'v' | 'c' | 'x') => ConsonantClass::Fricative,
        Some('p' | 't' | 'k' | 'b' | 'd' | 'g') => ConsonantClass::Plosive,
        Some('m' | 'n' | 'l' | 'r' | 'w') => ConsonantClass::Nasal,
        _ => ConsonantClass::None,
    };

    let last = clean.chars().next_back();
    let coda = match last {
        Some('s' | 'z' | 'f' | 'x') => ConsonantClass::Fricative,
        Some('t' | 'k' | 'p' | 'd') => ConsonantClass::Plosive,
        Some('m' | 'n' | 'l' | 'r') => ConsonantClass::Nasal,
        _ => ConsonantClass::None,
    };

    (onset, vowel, coda)
}

/// Synthesize singing notes using pure-DSP Klatt formant synthesis + chorus + plate reverb.
pub fn synthesize_formant_singing(
    events: &[SingingNoteEvent],
    options: &VoiceSynthesisOptions,
    sample_rate: u32,
) -> VocalRenderResult {
    let sr = sample_rate.max(8000);
    let sr_f = f64::from(sr);

    if events.is_empty() {
        let frame_count = sr as usize;
        return VocalRenderResult {
            samples: vec![0.0_f32; frame_count * 2],
            frame_count,
            sample_rate: sr,
            channels: 2,
            backend_used: "formant_synth".to_string(),
            active_provider: "FormantDSP".to_string(),
            voicebank_used: String::new(),
            language_used: options.language.clone(),
            cache_hits: 0,
            cache_misses: 0,
            rms: 0.0,
            peak: 0.0,
        };
    }

    let sec_per_beat = 60.0 / options.bpm.max(20.0);
    let max_end_s = events
        .iter()
        .map(|e| (e.start_beat + e.duration_beat) * sec_per_beat)
        .fold(0.0_f64, f64::max)
        + 0.4;
    let total_n = ((max_end_s * sr_f).round() as usize).max(sr as usize / 4);
    let mut mono = vec![0.0_f32; total_n];
    let mut rng = FastRng::new(512);
    let f_scale = 2.0_f64.powf(options.formant_shift_st / 12.0);

    let mut sorted: Vec<&SingingNoteEvent> = events.iter().collect();
    sorted.sort_by(|a, b| a.start_beat.total_cmp(&b.start_beat));

    let mut prev_freq: Option<f64> = None;

    for ev in sorted {
        let start_idx = ((ev.start_beat * sec_per_beat * sr_f).round() as isize).max(0) as usize;
        if start_idx >= total_n {
            continue;
        }
        let dur_s = (ev.duration_beat * sec_per_beat).max(0.06);
        let n = (total_n - start_idx).min(((dur_s + 0.14) * sr_f).round() as usize);
        if n <= 16 {
            continue;
        }

        let (onset, vowel, coda) = parse_syllable_phonemes(&ev.lyric);
        let target_f0 = midi_to_hz(f64::from(ev.pitch));

        // Pitch curve with portamento + delayed vibrato
        let mut f_curve = Vec::with_capacity(n);
        let do_glide = prev_freq.is_some_and(|pf| (target_f0 - pf).abs() < target_f0 * 1.2);
        let prev_f = prev_freq.unwrap_or(target_f0);
        prev_freq = Some(target_f0);

        let vib_depth = options.vibrato_depth_cents / 1200.0;
        for i in 0..n {
            let t = i as f64 / sr_f;
            let base = if do_glide {
                target_f0 + (prev_f - target_f0) * (-t / 0.038).exp()
            } else {
                target_f0
            };
            let vib_env = ((t - 0.12) / 0.25).clamp(0.0, 1.0);
            let vib_ratio =
                2.0_f64.powf(vib_depth * vib_env * (2.0 * PI * options.vibrato_rate_hz * t).sin());
            f_curve.push(base * vib_ratio);
        }

        // Bandlimited Rosenberg-style glottal pulse train
        let max_h = (((sr_f * 0.42) / target_f0.max(60.0)) as usize).clamp(1, 26);
        let bright_exp = 1.45 - 0.55 * options.brightness.clamp(0.0, 1.0);
        let harm_amps: Vec<f64> = (1..=max_h)
            .map(|h| 1.0 / (h as f64).powf(bright_exp))
            .collect();

        let mut glottal = vec![0.0_f32; n];
        let mut phase = 0.0_f64;
        for (i, &f0) in f_curve.iter().enumerate() {
            phase += 2.0 * PI * f0 / sr_f;
            let mut sum = 0.0_f64;
            for (h_idx, &amp) in harm_amps.iter().enumerate() {
                sum += amp * ((h_idx + 1) as f64 * phase).sin();
            }
            glottal[i] = sum as f32;
        }

        // Bandpassed breath aspiration
        let mut breath: Vec<f32> = (0..n).map(|_| rng.next_normal()).collect();
        let bp_breath = BiquadCoeffs::bandpass(1200.0, 5500.0, sr_f);
        apply_biquad_mono(&mut breath, bp_breath);

        let bre_gain = (options.breathiness.clamp(0.0, 1.0) * 0.35) as f32;
        let mut src = vec![0.0_f32; n];
        for i in 0..n {
            src[i] = glottal[i] * 0.55 + breath[i] * bre_gain;
        }

        // Pass through 4 parallel vowel formants
        let mut voiced = vec![0.0_f32; n];
        for &(fc, bw, gain) in vowel.formants() {
            let res = apply_klatt_resonator(&src, fc * f_scale, bw, sr_f);
            for i in 0..n {
                voiced[i] += res[i] * gain;
            }
        }

        // Consonant articulation (onset + coda)
        let mut cons = vec![0.0_f32; n];
        match onset {
            ConsonantClass::Fricative => {
                let c_len = n.min((0.055 * sr_f) as usize);
                if c_len > 2 {
                    let mut cn: Vec<f32> = (0..c_len).map(|_| rng.next_normal()).collect();
                    apply_biquad_mono(&mut cn, BiquadCoeffs::bandpass(3400.0, 8800.0, sr_f));
                    for i in 0..c_len {
                        let win = 0.5 * (1.0 - (2.0 * PI * i as f64 / (c_len - 1) as f64).cos());
                        cons[i] = cn[i] * (win as f32) * 0.24;
                    }
                }
            }
            ConsonantClass::Plosive => {
                let c_len = n.min((0.025 * sr_f) as usize);
                if c_len > 2 {
                    let mut cn: Vec<f32> = (0..c_len).map(|_| rng.next_normal()).collect();
                    apply_biquad_mono(&mut cn, BiquadCoeffs::bandpass(900.0, 4200.0, sr_f));
                    for i in 0..c_len {
                        let decay = (-5.0 * i as f64 / (c_len - 1) as f64).exp() as f32;
                        cons[i] = cn[i] * decay * 0.32;
                    }
                }
            }
            ConsonantClass::Nasal => {
                let c_len = n.min((0.045 * sr_f) as usize);
                if c_len > 2 {
                    let nasal = apply_klatt_resonator(&src[..c_len], 280.0 * f_scale, 70.0, sr_f);
                    for i in 0..c_len {
                        cons[i] = nasal[i] * 0.45;
                    }
                }
            }
            ConsonantClass::None => {}
        }

        if coda == ConsonantClass::Fricative {
            let c_len = (n / 2).min((0.05 * sr_f) as usize);
            if c_len > 2 {
                let c_start = ((dur_s * sr_f) as usize).saturating_sub(c_len);
                let mut cn: Vec<f32> = (0..c_len).map(|_| rng.next_normal()).collect();
                apply_biquad_mono(&mut cn, BiquadCoeffs::bandpass(4000.0, 9200.0, sr_f));
                for i in 0..c_len {
                    if c_start + i < n {
                        let win = 0.5 * (1.0 - (2.0 * PI * i as f64 / (c_len - 1) as f64).cos());
                        cons[c_start + i] += cn[i] * (win as f32) * 0.18;
                    }
                }
            }
        }

        // Syllable envelope
        let hold_n = n.min((dur_s * sr_f).round() as usize);
        let att_s = if onset != ConsonantClass::None {
            0.045
        } else {
            0.028
        };
        let att_n = hold_n.min((att_s * sr_f) as usize);
        let vel_gain = (ev.velocity.clamp(1, 127) as f32 / 127.0) * 0.65;

        for i in 0..n {
            let env = if i < att_n && att_n > 1 {
                i as f32 / (att_n - 1) as f32
            } else if i >= hold_n && n > hold_n {
                let rel_len = (n - hold_n).max(1) as f64;
                (-5.5 * (i - hold_n) as f64 / rel_len).exp() as f32
            } else {
                1.0_f32
            };
            mono[start_idx + i] += (voiced[i] * env + cons[i]) * vel_gain;
        }
    }

    // Gentle pre-FX normalize
    let (_, pk) = measure_rms_peak(&mono);
    if pk > 0.78 {
        let g = 0.78 / (pk + 1e-6);
        for s in &mut mono {
            *s *= g;
        }
    }

    let mut stereo = Vec::with_capacity(total_n * 2);
    for &s in &mono {
        stereo.push(s);
        stereo.push(s);
    }

    stereo = apply_stereo_chorus(&stereo, 1.2, 3.5, 1.25, 0.24, sr_f);
    stereo = apply_plate_reverb(&stereo, 1.65, 18.0, 0.42, 0.22, sr_f);

    let (_, pk2) = measure_rms_peak(&stereo);
    if pk2 > 0.88 {
        let g = 0.88 / (pk2 + 1e-6);
        for s in &mut stereo {
            *s *= g;
        }
    }

    let (rms, peak) = measure_rms_peak(&stereo);
    VocalRenderResult {
        frame_count: total_n,
        samples: stereo,
        sample_rate: sr,
        channels: 2,
        backend_used: "formant_synth".to_string(),
        active_provider: "FormantDSP".to_string(),
        voicebank_used: String::new(),
        language_used: options.language.clone(),
        cache_hits: 0,
        cache_misses: 0,
        rms,
        peak,
    }
}
