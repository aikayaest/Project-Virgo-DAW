//! Complete OpenUtau DiffSinger ONNX 4-stage inference pipeline (Duration -> Pitch -> Variance -> Acoustic -> NSF-HiFiGAN).
//!
//! Matches `python/dsp/voice_backends/diffsinger_onnx.py` with dynamic ONNX tensor inspection,
//! warm session caching, zero-loss SHA-256 disk WAV phrase caching, multi-voicebank selection,
//! per-note phoneme overrides, and automatic fallback to pure-Rust Klatt formant DSP.

use std::borrow::Cow;
use std::collections::HashSet;
use std::f64::consts::PI;
use std::path::{Path, PathBuf};

use ort::session::{Session, SessionInputValue};
use ort::value::{Tensor, ValueType};
use virgo_model::Clip;

use crate::VocalError;
use crate::cache::PhraseCache;
use crate::dsp::{
    BiquadCoeffs, apply_biquad_mono, apply_plate_reverb, midi_to_hz, resample_mono,
};
use crate::formant::synthesize_formant_singing;
use crate::g2p::{
    build_vowel_anchored_word_div, detect_language, is_vowel_phoneme, phonemize_lyric,
};
use crate::runtime::{
    RuntimeStatus, VoicebankSessions, current_runtime_status, get_or_load_voicebank_sessions,
    init_ort_runtime,
};
use crate::types::{
    SingingNoteEvent, VocalRenderResult, VoiceSynthesisOptions, events_from_clip, measure_rms_peak,
};
use crate::voicebank::{
    VoicebankInfo, list_voicebanks as scan_voicebanks, load_voicebank_meta_cached,
    resolve_voicebank_dir,
};

/// Main entry point for neural DiffSinger singing synthesis in Virgo Studio v2.0.
#[derive(Debug, Clone)]
pub struct DiffSingerEngine {
    workspace_root: Option<PathBuf>,
    assets_dir: PathBuf,
    cache: PhraseCache,
}

impl DiffSingerEngine {
    /// Create an engine configured with an explicit workspace root and assets directory.
    pub fn new(workspace_root: Option<PathBuf>, assets_dir: PathBuf) -> Self {
        let cache = PhraseCache::from_assets_dir(&assets_dir);
        Self {
            workspace_root,
            assets_dir,
            cache,
        }
    }

    /// Create an engine rooted at `workspace_root` (always prefers `<workspace>/assets` so newly
    /// imported voicebanks are discovered immediately, with optional `VIRGO_ASSETS_DIR` override).
    pub fn from_workspace(workspace_root: &Path) -> Self {
        let local_assets = workspace_root.join("assets");
        let assets_dir = if let Ok(env_assets) = std::env::var("VIRGO_ASSETS_DIR") {
            let p = PathBuf::from(env_assets.trim());
            if p.join("voicebanks").is_dir() && scan_voicebanks(&local_assets).is_empty() {
                p
            } else {
                local_assets
            }
        } else {
            local_assets
        };
        Self::new(Some(workspace_root.to_path_buf()), assets_dir)
    }

    /// Override the disk phrase cache (useful for custom cache directories or isolated tests).
    #[must_use]
    pub fn with_cache(mut self, cache: PhraseCache) -> Self {
        self.cache = cache;
        self
    }

    /// Initialize / query the dynamic ONNX Runtime status.
    pub fn runtime_status(&self) -> RuntimeStatus {
        init_ort_runtime(self.workspace_root.as_deref())
    }

    /// List all discovered voicebanks in the engine's assets directory.
    pub fn list_voicebanks(&self) -> Vec<VoicebankInfo> {
        scan_voicebanks(&self.assets_dir)
    }

    /// Access the configured phrase cache.
    pub fn cache(&self) -> &PhraseCache {
        &self.cache
    }

    /// Synthesize a `virgo_model::Clip` directly using its notes, lyrics, voicebank, and backend.
    pub fn synthesize_clip(
        &self,
        clip: &Clip,
        base_opts: &VoiceSynthesisOptions,
        sample_rate: u32,
    ) -> Result<VocalRenderResult, VocalError> {
        let mut opts = base_opts.clone();
        if let Some(ref vb) = clip.voicebank
            && !vb.trim().is_empty()
            && opts.voicebank_name.trim().is_empty()
        {
            opts.voicebank_name = vb.clone();
        }
        if !clip.vocaloid_backend.trim().is_empty() && opts.backend == "auto" {
            opts.backend = clip.vocaloid_backend.clone();
        }
        let events = events_from_clip(clip, &opts.language);
        self.synthesize_singing(&events, &opts, sample_rate)
    }

    /// Synthesize singing audio from note events using DiffSinger ONNX (with automatic fallback
    /// to pure-Rust Klatt formant DSP when `backend == "formant_synth"` or ORT/voicebank is absent).
    pub fn synthesize_singing(
        &self,
        events: &[SingingNoteEvent],
        opts: &VoiceSynthesisOptions,
        sample_rate: u32,
    ) -> Result<VocalRenderResult, VocalError> {
        let sr = sample_rate.max(8000);
        if events.is_empty() {
            let frame_count = sr as usize;
            return Ok(VocalRenderResult {
                samples: vec![0.0_f32; frame_count * 2],
                frame_count,
                sample_rate: sr,
                channels: 2,
                backend_used: opts.backend.clone(),
                active_provider: "Idle".to_string(),
                voicebank_used: opts.voicebank_name.clone(),
                language_used: opts.language.clone(),
                cache_hits: 0,
                cache_misses: 0,
                rms: 0.0,
                peak: 0.0,
            });
        }

        // Explicit formant DSP backend request
        if opts.backend.trim().eq_ignore_ascii_case("formant_synth") {
            return Ok(synthesize_formant_singing(events, opts, sr));
        }

        // Locate requested (or default) DiffSinger voicebank
        let requested_vb = if opts.voicebank_name.trim().is_empty() {
            None
        } else {
            Some(opts.voicebank_name.as_str())
        };
        let Some(vb_dir) = resolve_voicebank_dir(Some(&self.assets_dir), requested_vb) else {
            return Ok(synthesize_formant_singing(events, opts, sr));
        };

        let Ok(vb_meta) = load_voicebank_meta_cached(&vb_dir) else {
            return Ok(synthesize_formant_singing(events, opts, sr));
        };
        if !vb_meta.info.valid {
            return Ok(synthesize_formant_singing(events, opts, sr));
        }

        // Sort events chronologically
        let mut sorted_ev: Vec<SingingNoteEvent> = events.to_vec();
        sorted_ev.sort_by(|a, b| a.start_beat.total_cmp(&b.start_beat));
        let sec_per_beat = 60.0 / opts.bpm.max(20.0);

        // Auto-detect language across the whole sequence unless explicitly specified
        let req_lang = opts.language.trim().to_ascii_lowercase();
        let lang = if req_lang.is_empty() || req_lang == "auto" {
            let full_text: String = sorted_ev
                .iter()
                .map(|e| e.lyric.as_str())
                .collect::<Vec<_>>()
                .join(" ");
            detect_language(&full_text).to_string()
        } else {
            req_lang
        };

        // Split into musical phrases wherever a pause exceeds 1.4 seconds
        let mut phrases: Vec<Vec<SingingNoteEvent>> = Vec::new();
        let mut cur_phrase: Vec<SingingNoteEvent> = Vec::new();
        for ev in &sorted_ev {
            if let Some(prev) = cur_phrase.last() {
                let gap_s = (ev.start_beat - (prev.start_beat + prev.duration_beat)) * sec_per_beat;
                if gap_s > 1.4 {
                    phrases.push(std::mem::take(&mut cur_phrase));
                }
            }
            cur_phrase.push(ev.clone());
        }
        if !cur_phrase.is_empty() {
            phrases.push(cur_phrase);
        }

        // Fast path: full mastered stereo render SHA-256 disk WAV cache hit (< 5 ms!)
        let render_key =
            PhraseCache::compute_render_key(&vb_meta.signature, &sorted_ev, opts, &lang, sr);
        if let Some(cached_render) = self.cache.load_stereo_render(&render_key) {
            let (rms, peak) = measure_rms_peak(&cached_render.samples);
            let active_provider = {
                let st = current_runtime_status();
                if st.available {
                    st.active_provider
                } else {
                    "CachedDiffSinger".to_string()
                }
            };
            return Ok(VocalRenderResult {
                samples: cached_render.samples,
                frame_count: cached_render.frame_count,
                sample_rate: cached_render.sample_rate,
                channels: 2,
                backend_used: "diffsinger_onnx".to_string(),
                active_provider,
                voicebank_used: vb_meta.info.name.clone(),
                language_used: lang,
                cache_hits: phrases.len(),
                cache_misses: 0,
                rms,
                peak,
            });
        }

        // Resolve phrases via SHA-256 disk cache first (skips ONNX session load on 100% hit!)
        let mut phrase_outputs: Vec<(Vec<f32>, f64)> = Vec::with_capacity(phrases.len());
        let mut native_sr = vb_meta.sample_rate();
        let mut cache_hits = 0usize;
        let mut cache_misses = 0usize;
        let mut active_provider = {
            let st = current_runtime_status();
            if st.available {
                st.active_provider
            } else {
                "CachedDiffSinger".to_string()
            }
        };

        let mut loaded_bundle: Option<std::sync::Arc<std::sync::Mutex<VoicebankSessions>>> = None;

        for ph_evs in &phrases {
            let phrase_start_s = ph_evs[0].start_beat * sec_per_beat;
            let cache_key = PhraseCache::compute_key(&vb_meta.signature, ph_evs, opts, &lang);

            if let Some(cached) = self.cache.load_phrase(&cache_key, phrase_start_s) {
                native_sr = cached.sample_rate;
                phrase_outputs.push((cached.mono, cached.adjusted_start_s));
                cache_hits += 1;
                continue;
            }

            // Cache miss -> ensure ONNX Runtime & voicebank sessions are loaded
            if loaded_bundle.is_none() {
                match get_or_load_voicebank_sessions(&vb_dir, self.workspace_root.as_deref()) {
                    Ok(bundle) => {
                        loaded_bundle = Some(bundle);
                    }
                    Err(VocalError::RuntimeUnavailable(_)) => {
                        return Ok(synthesize_formant_singing(events, opts, sr));
                    }
                    Err(e) => return Err(e),
                }
            }

            let Some(ref bundle_arc) = loaded_bundle else {
                return Ok(synthesize_formant_singing(events, opts, sr));
            };

            let (seg_mono, start_s, prov, vb_sr) = {
                let mut sessions = bundle_arc.lock().map_err(|_| {
                    VocalError::RuntimeUnavailable("Voicebank session mutex poisoned".to_string())
                })?;
                let vb_sr = sessions.meta.sample_rate();
                let prov = sessions.active_provider.clone();
                let (mono, adj_start) =
                    synthesize_phrase_onnx(&mut sessions, ph_evs, opts, &lang)?;
                (mono, adj_start, prov, vb_sr)
            };

            native_sr = vb_sr;
            active_provider = prov;
            let breath_lead_s = (phrase_start_s - start_s).max(0.0);
            let _ = self
                .cache
                .save_phrase(&cache_key, &seg_mono, breath_lead_s, native_sr);
            phrase_outputs.push((seg_mono, start_s));
            cache_misses += 1;
        }

        // Mix phrases onto a single mono timeline with generous 1.45s headroom (matches Python baseline)
        let max_end_s = sorted_ev
            .iter()
            .map(|e| (e.start_beat + e.duration_beat) * sec_per_beat)
            .fold(0.0_f64, f64::max)
            + 1.45;
        let native_sr_f = f64::from(native_sr);
        let mut mono_out = vec![0.0_f32; ((max_end_s * native_sr_f).round() as usize).max(1)];

        for (mut seg, start_s) in phrase_outputs {
            let n = seg.len();
            if n == 0 {
                continue;
            }
            // Gentle 10ms fade-in & smooth 95ms cosine tail fade-out (zero abrupt cutoffs)
            let fi = (n / 8).min((0.010 * native_sr_f) as usize);
            let fo = (n / 5).min((0.095 * native_sr_f) as usize);
            if fi > 2 {
                for (i, sample) in seg.iter_mut().take(fi).enumerate() {
                    *sample *= i as f32 / (fi - 1) as f32;
                }
            }
            if fo > 2 {
                let start_fade = n - fo;
                for (i, sample) in seg.iter_mut().skip(start_fade).enumerate() {
                    let phase = PI * (i as f64) / ((fo - 1) as f64);
                    *sample *= (0.5 * (1.0 + phase.cos())) as f32;
                }
            }

            let s_idx = ((start_s * native_sr_f).round() as isize).max(0) as usize;
            if s_idx + n > mono_out.len() {
                let new_len = s_idx + n + (0.8 * native_sr_f) as usize;
                mono_out.resize(new_len, 0.0_f32);
            }
            for (i, &val) in seg.iter().enumerate() {
                mono_out[s_idx + i] += val;
            }
        }

        // Resample if caller requested a sample rate other than the voicebank's native rate
        if sr != native_sr && mono_out.len() > 16 {
            mono_out = resample_mono(&mono_out, native_sr, sr);
        }

        let sr_f = f64::from(sr);

        // Clean neutral studio vocal polish:
        // 1. 90 Hz 2nd-order Butterworth HPF
        apply_biquad_mono(
            &mut mono_out,
            BiquadCoeffs::highpass(90.0, sr_f, std::f64::consts::FRAC_1_SQRT_2),
        );
        // 2. Configurable 3 kHz vocal presence EQ bell
        if opts.presence_db.abs() > 0.05 {
            apply_biquad_mono(
                &mut mono_out,
                BiquadCoeffs::peaking(3000.0, sr_f, 1.2, opts.presence_db.clamp(-6.0, 6.0)),
            );
        }
        // 3. Mildly warm -1.2 dB 7.5 kHz high-shelf matching diffsinger_onnx.py
        apply_biquad_mono(
            &mut mono_out,
            BiquadCoeffs::highshelf(7500.0, sr_f, 0.707, -1.2),
        );

        // Active-sample RMS normalization (ignores tail silence)
        let mut active_sq = 0.0_f64;
        let mut active_cnt = 0usize;
        let mut all_sq = 0.0_f64;
        for &s in &mono_out {
            let v = f64::from(s);
            all_sq += v * v;
            if s.abs() > 0.008 {
                active_sq += v * v;
                active_cnt += 1;
            }
        }
        let active_rms = if active_cnt > 256 {
            (active_sq / active_cnt as f64).sqrt()
        } else {
            (all_sq / mono_out.len().max(1) as f64).sqrt() + 1e-8
        };
        if active_rms > 1e-4 {
            let gain = (0.17 / active_rms).min(4.5) as f32;
            for s in &mut mono_out {
                *s *= gain;
            }
        }
        let (_, pk) = measure_rms_peak(&mono_out);
        if pk > 0.86 {
            let scale = 0.86 / (pk + 1e-6);
            for s in &mut mono_out {
                *s *= scale;
            }
        }

        // Interleave mono -> stereo and apply subtle silky plate reverb
        let frame_count = mono_out.len();
        let mut stereo = Vec::with_capacity(frame_count * 2);
        for &s in &mono_out {
            stereo.push(s);
            stereo.push(s);
        }
        stereo = apply_plate_reverb(&stereo, 1.65, 24.0, 0.52, 0.14, sr_f);

        // Smooth 80ms cosine fade-out on the stereo tail so reverb decays into pure silence
        let tail_f = (frame_count / 8).min((0.080 * sr_f) as usize);
        if tail_f > 4 {
            let start = frame_count - tail_f;
            for i in 0..tail_f {
                let phase = PI * (i as f64) / ((tail_f - 1) as f64);
                let g = (0.5 * (1.0 + phase.cos())) as f32;
                let idx = (start + i) * 2;
                stereo[idx] *= g;
                stereo[idx + 1] *= g;
            }
        }

        // Final peak ceiling at 0.90 + non-finite scrub
        for s in &mut stereo {
            if !s.is_finite() {
                *s = 0.0;
            }
        }
        let (_, pk2) = measure_rms_peak(&stereo);
        if pk2 > 0.90 {
            let scale = 0.90 / (pk2 + 1e-6);
            for s in &mut stereo {
                *s *= scale;
            }
        }

        let (rms, peak) = measure_rms_peak(&stereo);
        let _ = self.cache.save_stereo_render(&render_key, &stereo, sr);
        Ok(VocalRenderResult {
            samples: stereo,
            frame_count,
            sample_rate: sr,
            channels: 2,
            backend_used: "diffsinger_onnx".to_string(),
            active_provider,
            voicebank_used: vb_meta.info.name.clone(),
            language_used: lang,
            cache_hits,
            cache_misses,
            rms,
            peak,
        })
    }
}

/// Scale positive float durations so integer frame counts sum cleanly to `target_sum`.
pub(crate) fn fit_int_durations(raw: &[f64], target_sum: i64, min_val: i64) -> Vec<i64> {
    let n = raw.len();
    if n == 0 {
        return Vec::new();
    }
    let target = target_sum.max((n as i64) * min_val);
    let weights: Vec<f64> = raw.iter().map(|&v| v.max(1e-3)).collect();
    let w_sum: f64 = weights.iter().sum();
    let scaled: Vec<f64> = weights
        .iter()
        .map(|&w| (w / w_sum) * (target as f64))
        .collect();
    let mut ints: Vec<i64> = scaled
        .iter()
        .map(|&s| (s.round() as i64).max(min_val))
        .collect();

    let mut diff = target - ints.iter().sum::<i64>();
    if diff != 0 {
        let mut order: Vec<usize> = (0..n).collect();
        order.sort_by(|&a, &b| scaled[b].total_cmp(&scaled[a]));
        for idx in order {
            if diff == 0 {
                break;
            }
            if diff > 0 {
                ints[idx] += diff;
                diff = 0;
            } else {
                let can_sub = ints[idx] - min_val;
                if can_sub > 0 {
                    let take = can_sub.min(-diff);
                    ints[idx] -= take;
                    diff += take;
                }
            }
        }
    }
    ints
}

fn session_input_names(session: &Session) -> HashSet<String> {
    session
        .inputs()
        .iter()
        .map(|o| o.name().to_string())
        .collect()
}

fn input_tensor_shape(session: &Session, name: &str) -> Option<Vec<i64>> {
    session.inputs().iter().find(|o| o.name() == name).and_then(|o| {
        if let ValueType::Tensor { shape, .. } = o.dtype() {
            Some(shape.iter().copied().collect())
        } else {
            None
        }
    })
}

fn make_scalar_i64_for_session(
    session: &Session,
    name: &str,
    val: i64,
) -> Result<Tensor<i64>, VocalError> {
    let rank = input_tensor_shape(session, name).map_or(0, |s| s.len());
    if rank == 1 {
        Ok(Tensor::from_array(([1usize], vec![val]))?)
    } else {
        Ok(Tensor::from_array(((), vec![val]))?)
    }
}

fn make_scalar_f32_for_session(
    session: &Session,
    name: &str,
    val: f32,
) -> Result<Tensor<f32>, VocalError> {
    let rank = input_tensor_shape(session, name).map_or(0, |s| s.len());
    if rank == 1 {
        Ok(Tensor::from_array(([1usize], vec![val]))?)
    } else {
        Ok(Tensor::from_array(((), vec![val]))?)
    }
}

fn make_spk_embed_tensor(embed: &[f32], seq_len: usize) -> Result<Tensor<f32>, VocalError> {
    let dim = embed.len().max(1);
    let mut data = Vec::with_capacity(seq_len * dim);
    for _ in 0..seq_len {
        data.extend_from_slice(embed);
    }
    Ok(Tensor::from_array(([1usize, seq_len, dim], data))?)
}

fn synthesize_phrase_onnx(
    sessions: &mut VoicebankSessions,
    phrase_events: &[SingingNoteEvent],
    opts: &VoiceSynthesisOptions,
    language: &str,
) -> Result<(Vec<f32>, f64), VocalError> {
    let sr = sessions.meta.sample_rate();
    let hop = sessions.meta.hop_size();
    let frame_s = hop as f64 / f64::from(sr);
    let sec_per_beat = 60.0 / opts.bpm.max(20.0);

    let vowels_set: Option<&HashSet<String>> = if !sessions.meta.vowel_symbols.is_empty() {
        Some(&sessions.meta.vowel_symbols)
    } else if !sessions.lexicon.vowel_symbols.is_empty() {
        Some(&sessions.lexicon.vowel_symbols)
    } else {
        None
    };

    let head_frames: i64 = 10;
    // Generous 36-frame (~418ms) tail padding so the final vowel releases cleanly without cutoff
    let tail_frames: i64 = 36;

    let phrase_start_s = phrase_events[0].start_beat * sec_per_beat;
    let use_lead_breath = opts.lead_breath && sessions.meta.phoneme_to_id.contains_key("AP");
    let lead_ap_frames: i64 = if use_lead_breath { 16 } else { 0 };

    // 1. Build flat phoneme sequence + per-vowel target frame budgets
    let mut tokens_str: Vec<String> = vec!["SP".to_string()];
    let mut ph_midi_list: Vec<i64> = vec![0];
    let mut vowel_target_frames: Vec<i64> = vec![head_frames];
    let mut vowel_note_midi: Vec<f32> = vec![phrase_events[0].pitch as f32];
    let mut word_is_rest: Vec<bool> = vec![true];

    if use_lead_breath {
        tokens_str.push("AP".to_string());
        ph_midi_list.push(0);
        vowel_target_frames.push(lead_ap_frames);
        vowel_note_midi.push(phrase_events[0].pitch as f32);
        word_is_rest.push(true);
    }

    let fallback_vowel = if sessions.meta.phoneme_to_id.contains_key("en/aa") {
        "en/aa".to_string()
    } else if sessions.meta.phoneme_to_id.contains_key("ja/a") {
        "ja/a".to_string()
    } else {
        "SP".to_string()
    };
    let fallback_schwa = if sessions.meta.phoneme_to_id.contains_key("en/ax") {
        "en/ax".to_string()
    } else {
        fallback_vowel.clone()
    };

    let mut prev_end_s = phrase_start_s;

    for (idx, ev) in phrase_events.iter().enumerate() {
        let ev_start_s = ev.start_beat * sec_per_beat;
        let ev_dur_s = (ev.duration_beat * sec_per_beat).max(0.09);
        let gap_s = ev_start_s - prev_end_s;

        // Connect short pauses (< 0.35s) smoothly legato; longer pauses insert SP / SP+AP breath
        if idx > 0 && gap_s > 0.0 && gap_s < 0.35 {
            let extra_f = (gap_s / frame_s).round() as i64;
            if extra_f > 0 && vowel_target_frames.len() > 1
                && let Some(last) = vowel_target_frames.last_mut()
            {
                *last += extra_f;
            }
        } else if idx > 0 && gap_s >= 0.35 {
            let gap_frames = ((gap_s / frame_s).round() as i64).max(6);
            if gap_s >= 0.55
                && gap_frames >= 20
                && sessions.meta.phoneme_to_id.contains_key("AP")
            {
                let ap_f = (gap_frames / 4).clamp(6, 12);
                let sp_f = gap_frames - ap_f;
                if sp_f > 0 {
                    tokens_str.push("SP".to_string());
                    ph_midi_list.push(0);
                    vowel_target_frames.push(sp_f);
                    vowel_note_midi.push(ev.pitch as f32);
                    word_is_rest.push(true);
                }
                tokens_str.push("AP".to_string());
                ph_midi_list.push(0);
                vowel_target_frames.push(ap_f);
                vowel_note_midi.push(ev.pitch as f32);
                word_is_rest.push(true);
            } else {
                tokens_str.push("SP".to_string());
                ph_midi_list.push(0);
                vowel_target_frames.push(gap_frames);
                vowel_note_midi.push(ev.pitch as f32);
                word_is_rest.push(true);
            }
        }

        let raw_phs: Vec<String> = if let Some(ref ov) = ev.phoneme_override
            && !ov.trim().is_empty()
        {
            ov.split_whitespace().map(String::from).collect()
        } else {
            phonemize_lyric(&ev.lyric, language, Some(&sessions.lexicon))
        };

        let mut phs: Vec<String> = raw_phs
            .into_iter()
            .filter(|p| sessions.meta.phoneme_to_id.contains_key(p))
            .collect();
        if phs.is_empty() {
            phs.push(fallback_vowel.clone());
        }

        let mut pitch_midi = ev.pitch;
        while pitch_midi < 50 {
            pitch_midi += 12;
        }
        while pitch_midi > 83 {
            pitch_midi -= 12;
        }

        let note_frames = ((ev_dur_s / frame_s).round() as i64).max((phs.len() as i64) * 2);
        let mut n_vowels = phs
            .iter()
            .filter(|p| is_vowel_phoneme(p, vowels_set))
            .count();
        if n_vowels == 0 {
            phs.push(fallback_schwa.clone());
            n_vowels = 1;
        }

        let is_rest_note = phs.iter().all(|p| p == "SP" || p == "AP");
        for p in &phs {
            let m = if p == "SP" || p == "AP" {
                0
            } else {
                i64::from(pitch_midi)
            };
            ph_midi_list.push(m);
        }
        tokens_str.extend(phs);

        if n_vowels == 1 {
            vowel_target_frames.push(note_frames);
            vowel_note_midi.push(pitch_midi as f32);
            word_is_rest.push(is_rest_note);
        } else {
            let ones = vec![1.0_f64; n_vowels];
            let v_alloc = fit_int_durations(&ones, note_frames, 4);
            for vf in v_alloc {
                vowel_target_frames.push(vf);
                vowel_note_midi.push(pitch_midi as f32);
                word_is_rest.push(is_rest_note);
            }
        }

        prev_end_s = ev_start_s + ev_dur_s;
    }

    // Tail SP silence (36 frames smooth release)
    let last_midi = vowel_note_midi.last().copied().unwrap_or(60.0);
    tokens_str.push("SP".to_string());
    ph_midi_list.push(0);
    vowel_target_frames.push(tail_frames);
    vowel_note_midi.push(last_midi);
    word_is_rest.push(true);

    let n_tokens = tokens_str.len();
    let word_div_list = build_vowel_anchored_word_div(&tokens_str, vowels_set);
    let n_words = word_div_list.len();

    let mut word_dur_list: Vec<i64> = if vowel_target_frames.len() != n_words {
        let total_t: i64 = vowel_target_frames.iter().sum();
        let inner_n = n_words.saturating_sub(2).max(1);
        let inner_budget = (total_t - head_frames - tail_frames).max((inner_n as i64) * 4);
        let mut wd = Vec::with_capacity(n_words);
        wd.push(head_frames);
        wd.extend(fit_int_durations(&vec![1.0_f64; inner_n], inner_budget, 4));
        wd.push(tail_frames);
        wd
    } else {
        vowel_target_frames
    };

    // Give head word room for initial onset consonants before the first vowel
    let onset_cons_count = (word_div_list[0] - 1).max(0);
    if onset_cons_count > 0 {
        word_dur_list[0] = head_frames + onset_cons_count * 5;
    }

    let var_token_ids: Vec<i64> = tokens_str
        .iter()
        .map(|p| sessions.meta.variance_token_id(p))
        .collect();
    let ac_token_ids: Vec<i64> = tokens_str
        .iter()
        .map(|p| sessions.meta.token_id(p))
        .collect();
    let lang_ids: Vec<i64> = tokens_str
        .iter()
        .map(|p| sessions.meta.lang_id(p))
        .collect();

    // ------------------------------------------------------------------
    // Stage 1: Neural Duration Predictor (linguistic-dur.onnx -> dur.onnx)
    // ------------------------------------------------------------------
    let mut ph_dur: Vec<i64> = vec![1; n_tokens];

    if let (Some(ling_dur), Some(dur_sess)) =
        (sessions.ling_dur.as_mut(), sessions.dur.as_mut())
    {
        let ling_names = session_input_names(ling_dur);
        let tokens_t = Tensor::from_array(([1usize, n_tokens], var_token_ids.clone()))?;
        let langs_t = Tensor::from_array(([1usize, n_tokens], lang_ids.clone()))?;
        let word_div_t = Tensor::from_array(([1usize, n_words], word_div_list.clone()))?;
        let word_dur_t = Tensor::from_array(([1usize, n_words], word_dur_list.clone()))?;

        let mut ling_inputs: Vec<(Cow<'_, str>, SessionInputValue<'_>)> = Vec::with_capacity(4);
        ling_inputs.push((Cow::Borrowed("tokens"), SessionInputValue::from(&tokens_t)));
        if ling_names.contains("languages") {
            ling_inputs.push((Cow::Borrowed("languages"), SessionInputValue::from(&langs_t)));
        }
        ling_inputs.push((
            Cow::Borrowed("word_div"),
            SessionInputValue::from(&word_div_t),
        ));
        ling_inputs.push((
            Cow::Borrowed("word_dur"),
            SessionInputValue::from(&word_dur_t),
        ));

        let ling_out = ling_dur.run(ling_inputs)?;
        if ling_out.len() < 2 {
            return Err(VocalError::Tensor(
                "linguistic-dur returned fewer than 2 outputs".to_string(),
            ));
        }

        let dur_names = session_input_names(dur_sess);
        let ph_midi_t = Tensor::from_array(([1usize, n_tokens], ph_midi_list.clone()))?;
        let spk_tok_t = make_spk_embed_tensor(&sessions.meta.spk_embed, n_tokens)?;

        let mut dur_inputs: Vec<(Cow<'_, str>, SessionInputValue<'_>)> = Vec::with_capacity(4);
        dur_inputs.push((
            Cow::Borrowed("encoder_out"),
            SessionInputValue::from(&ling_out[0]),
        ));
        dur_inputs.push((
            Cow::Borrowed("x_masks"),
            SessionInputValue::from(&ling_out[1]),
        ));
        dur_inputs.push((
            Cow::Borrowed("ph_midi"),
            SessionInputValue::from(&ph_midi_t),
        ));
        if dur_names.contains("spk_embed") {
            dur_inputs.push((
                Cow::Borrowed("spk_embed"),
                SessionInputValue::from(&spk_tok_t),
            ));
        }

        let dur_out = dur_sess.run(dur_inputs)?;
        let (_, dur_pred_slice) = dur_out[0].try_extract_tensor::<f32>()?;
        if dur_pred_slice.len() < n_tokens {
            return Err(VocalError::Tensor(format!(
                "dur.onnx output length {} < n_tokens {}",
                dur_pred_slice.len(),
                n_tokens
            )));
        }

        // Fit predicted durations into each word_dur budget, capping consonants <= 9 frames
        let mut pos = 0usize;
        for (&w_len_i64, &w_frames) in word_div_list.iter().zip(word_dur_list.iter()) {
            let w_len = (w_len_i64.max(0)) as usize;
            if pos + w_len > n_tokens {
                break;
            }
            if w_len == 1 {
                ph_dur[pos] = w_frames.max(1);
            } else if w_len > 1 {
                let seg: Vec<f64> = dur_pred_slice[pos..pos + w_len]
                    .iter()
                    .map(|&v| f64::from(v).max(0.5))
                    .collect();
                let mut fitted = fit_int_durations(&seg, w_frames, 2);
                let mut surplus: i64 = 0;
                let mut vowel_local_idx: Option<usize> = None;
                for j in 0..w_len {
                    let tok_j = &tokens_str[pos + j];
                    if is_vowel_phoneme(tok_j, vowels_set) && tok_j != "SP" && tok_j != "AP" {
                        vowel_local_idx = Some(j);
                    } else if tok_j != "SP" && tok_j != "AP" {
                        let max_cons = if w_frames >= 28 { 9 } else { 7 };
                        if fitted[j] > max_cons {
                            surplus += fitted[j] - max_cons;
                            fitted[j] = max_cons;
                        }
                    }
                }
                if surplus > 0 {
                    let target_j = vowel_local_idx.unwrap_or(0);
                    fitted[target_j] += surplus;
                }
                ph_dur[pos..pos + w_len].copy_from_slice(&fitted);
            }
            pos += w_len;
        }
    } else {
        let mut pos = 0usize;
        for (&w_len_i64, &w_frames) in word_div_list.iter().zip(word_dur_list.iter()) {
            let w_len = (w_len_i64.max(0)) as usize;
            if pos + w_len > n_tokens {
                break;
            }
            let weights: Vec<f64> = (0..w_len)
                .map(|k| {
                    if is_vowel_phoneme(&tokens_str[pos + k], vowels_set) {
                        5.0
                    } else {
                        1.0
                    }
                })
                .collect();
            let fitted = fit_int_durations(&weights, w_frames, 2);
            ph_dur[pos..pos + w_len].copy_from_slice(&fitted);
            pos += w_len;
        }
    }

    let total_frames: usize = ph_dur.iter().sum::<i64>().max(1) as usize;

    // Build exact note timeline matching each vowel-anchored word's actual frames
    let mut note_dur_raw: Vec<f64> = Vec::with_capacity(n_words);
    let mut note_midi_list: Vec<f32> = Vec::with_capacity(n_words);
    let mut note_rest_list: Vec<bool> = Vec::with_capacity(n_words);
    let mut pos = 0usize;
    for (w_idx, &w_len_i64) in word_div_list.iter().enumerate() {
        let w_len = (w_len_i64.max(0)) as usize;
        let end = (pos + w_len).min(n_tokens);
        let w_sum: i64 = ph_dur[pos..end].iter().sum();
        note_dur_raw.push(w_sum.max(1) as f64);
        let m_val = vowel_note_midi[w_idx.min(vowel_note_midi.len().saturating_sub(1))];
        note_midi_list.push(m_val);
        let is_rest = word_is_rest
            .get(w_idx)
            .copied()
            .unwrap_or(w_idx == 0 || w_idx + 1 == n_words);
        note_rest_list.push(is_rest);
        pos = end;
    }
    let note_dur_list = fit_int_durations(&note_dur_raw, total_frames as i64, 1);

    let spk_frame_t = make_spk_embed_tensor(&sessions.meta.spk_embed, total_frames)?;
    let ph_dur_t = Tensor::from_array(([1usize, n_tokens], ph_dur.clone()))?;
    let var_tokens_t = Tensor::from_array(([1usize, n_tokens], var_token_ids))?;
    let langs_t = Tensor::from_array(([1usize, n_tokens], lang_ids))?;

    // ------------------------------------------------------------------
    // Stage 2: Neural Pitch Predictor (linguistic-pitch.onnx -> pitch.onnx)
    // ------------------------------------------------------------------
    let mut pitch_midi_curve: Vec<f32> = if let (Some(ling_pitch), Some(pitch_sess)) =
        (sessions.ling_pitch.as_mut(), sessions.pitch.as_mut())
    {
        let lp_names = session_input_names(ling_pitch);
        let mut lp_inputs: Vec<(Cow<'_, str>, SessionInputValue<'_>)> = Vec::with_capacity(3);
        lp_inputs.push((
            Cow::Borrowed("tokens"),
            SessionInputValue::from(&var_tokens_t),
        ));
        if lp_names.contains("languages") {
            lp_inputs.push((Cow::Borrowed("languages"), SessionInputValue::from(&langs_t)));
        }
        lp_inputs.push((Cow::Borrowed("ph_dur"), SessionInputValue::from(&ph_dur_t)));
        let lp_out = ling_pitch.run(lp_inputs)?;

        let p_names = session_input_names(pitch_sess);
        let note_midi_t = Tensor::from_array(([1usize, n_words], note_midi_list.clone()))?;
        let note_dur_t = Tensor::from_array(([1usize, n_words], note_dur_list.clone()))?;
        let note_rest_t = Tensor::from_array(([1usize, n_words], note_rest_list))?;
        let base_pitch_t =
            Tensor::from_array(([1usize, total_frames], vec![60.0_f32; total_frames]))?;
        let expr_t = Tensor::from_array(([1usize, total_frames], vec![0.72_f32; total_frames]))?;
        let retake_p_t =
            Tensor::from_array(([1usize, total_frames], vec![true; total_frames]))?;
        let steps_p_t = make_scalar_i64_for_session(pitch_sess, "steps", 10)?;
        let speedup_p_t = make_scalar_i64_for_session(pitch_sess, "speedup", 10)?;

        let mut p_inputs: Vec<(Cow<'_, str>, SessionInputValue<'_>)> = Vec::with_capacity(10);
        p_inputs.push((
            Cow::Borrowed("encoder_out"),
            SessionInputValue::from(&lp_out[0]),
        ));
        p_inputs.push((Cow::Borrowed("ph_dur"), SessionInputValue::from(&ph_dur_t)));
        p_inputs.push((
            Cow::Borrowed("note_midi"),
            SessionInputValue::from(&note_midi_t),
        ));
        p_inputs.push((
            Cow::Borrowed("note_dur"),
            SessionInputValue::from(&note_dur_t),
        ));
        if p_names.contains("note_rest") {
            p_inputs.push((
                Cow::Borrowed("note_rest"),
                SessionInputValue::from(&note_rest_t),
            ));
        }
        if p_names.contains("pitch") {
            p_inputs.push((
                Cow::Borrowed("pitch"),
                SessionInputValue::from(&base_pitch_t),
            ));
        }
        if p_names.contains("expr") {
            p_inputs.push((Cow::Borrowed("expr"), SessionInputValue::from(&expr_t)));
        }
        if p_names.contains("retake") {
            p_inputs.push((
                Cow::Borrowed("retake"),
                SessionInputValue::from(&retake_p_t),
            ));
        }
        if p_names.contains("spk_embed") {
            p_inputs.push((
                Cow::Borrowed("spk_embed"),
                SessionInputValue::from(&spk_frame_t),
            ));
        }
        if p_names.contains("steps") {
            p_inputs.push((
                Cow::Borrowed("steps"),
                SessionInputValue::from(&steps_p_t),
            ));
        } else if p_names.contains("speedup") {
            p_inputs.push((
                Cow::Borrowed("speedup"),
                SessionInputValue::from(&speedup_p_t),
            ));
        }

        let pitch_out = pitch_sess.run(p_inputs)?;
        let (_, p_slice) = pitch_out[0].try_extract_tensor::<f32>()?;
        if p_slice.len() < total_frames {
            return Err(VocalError::Tensor(format!(
                "pitch.onnx output length {} < total_frames {}",
                p_slice.len(),
                total_frames
            )));
        }
        p_slice[..total_frames].to_vec()
    } else {
        // Fallback portamento pitch curve when no pitch.onnx exists
        let mut curve = Vec::with_capacity(total_frames);
        let mut prev_midi: Option<f32> = None;
        for (&m, &nd) in note_midi_list.iter().zip(note_dur_list.iter()) {
            let nd_u = nd.max(1) as usize;
            let pm = prev_midi.unwrap_or(m);
            for k in 0..nd_u {
                let local_t = k as f64 * frame_s;
                let glide = (-local_t / 0.038).exp() as f32;
                curve.push(m + (pm - m) * glide);
            }
            prev_midi = Some(m);
        }
        curve.resize(total_frames, last_midi);
        curve
    };

    // Optional subtle musical vibrato overlay on sustained notes (> 0.35s)
    let vib_depth_st = (opts.vibrato_depth_cents / 100.0).clamp(0.0, 0.55);
    if vib_depth_st > 0.03 {
        let mut f_cursor = 0usize;
        for &nd in &note_dur_list {
            let nd_u = nd.max(0) as usize;
            let note_s = nd_u as f64 * frame_s;
            if note_s > 0.35 {
                for local_i in 0..nd_u {
                    let idx = f_cursor + local_i;
                    if idx >= total_frames {
                        break;
                    }
                    let local_t = local_i as f64 * frame_s;
                    let vib_env = ((local_t - 0.20) / 0.28).clamp(0.0, 1.0);
                    let global_t = idx as f64 * frame_s;
                    let vib_mod = (vib_depth_st * 0.35)
                        * vib_env
                        * (2.0 * PI * opts.vibrato_rate_hz * global_t).sin();
                    pitch_midi_curve[idx] += vib_mod as f32;
                }
            }
            f_cursor += nd_u;
        }
    }

    let f0_hz_vec: Vec<f32> = pitch_midi_curve
        .iter()
        .map(|&m| midi_to_hz(f64::from(m)) as f32)
        .collect();

    // ------------------------------------------------------------------
    // Stage 3: Neural Variance Predictor (linguistic-variance.onnx -> variance.onnx)
    // ------------------------------------------------------------------
    let mut breathiness_vec = vec![-32.0_f32; total_frames];
    let mut tension_vec = vec![0.0_f32; total_frames];
    let mut energy_vec = vec![0.0_f32; total_frames];
    let mut voicing_vec = vec![0.0_f32; total_frames];

    if let (Some(ling_var), Some(var_sess)) = (
        sessions.ling_variance.as_mut(),
        sessions.variance.as_mut(),
    ) {
        let lv_names = session_input_names(ling_var);
        let mut lv_inputs: Vec<(Cow<'_, str>, SessionInputValue<'_>)> = Vec::with_capacity(3);
        lv_inputs.push((
            Cow::Borrowed("tokens"),
            SessionInputValue::from(&var_tokens_t),
        ));
        if lv_names.contains("languages") {
            lv_inputs.push((Cow::Borrowed("languages"), SessionInputValue::from(&langs_t)));
        }
        lv_inputs.push((Cow::Borrowed("ph_dur"), SessionInputValue::from(&ph_dur_t)));
        let lv_out = ling_var.run(lv_inputs)?;

        let v_names = session_input_names(var_sess);
        let pitch_t = Tensor::from_array(([1usize, total_frames], pitch_midi_curve))?;
        let zeros_t = Tensor::from_array(([1usize, total_frames], vec![0.0_f32; total_frames]))?;

        // Determine last dimension of `retake` dynamically (e.g. 2 for CHiAKi: breathiness + tension)
        let retake_dim = input_tensor_shape(var_sess, "retake")
            .and_then(|s| s.last().copied())
            .filter(|&d| d > 0)
            .unwrap_or(2) as usize;
        let retake_v_t = Tensor::from_array((
            [1usize, total_frames, retake_dim],
            vec![true; total_frames * retake_dim],
        ))?;
        let var_steps = i64::from(opts.variance_steps.clamp(4, 100));
        let steps_v_t = make_scalar_i64_for_session(var_sess, "steps", var_steps)?;
        let speedup_v_t = make_scalar_i64_for_session(var_sess, "speedup", 10)?;

        let mut v_inputs: Vec<(Cow<'_, str>, SessionInputValue<'_>)> = Vec::with_capacity(10);
        v_inputs.push((
            Cow::Borrowed("encoder_out"),
            SessionInputValue::from(&lv_out[0]),
        ));
        v_inputs.push((Cow::Borrowed("ph_dur"), SessionInputValue::from(&ph_dur_t)));
        v_inputs.push((Cow::Borrowed("pitch"), SessionInputValue::from(&pitch_t)));
        for opt_var in ["energy", "breathiness", "voicing", "tension"] {
            if v_names.contains(opt_var) {
                v_inputs.push((Cow::Borrowed(opt_var), SessionInputValue::from(&zeros_t)));
            }
        }
        if v_names.contains("retake") {
            v_inputs.push((
                Cow::Borrowed("retake"),
                SessionInputValue::from(&retake_v_t),
            ));
        }
        if v_names.contains("spk_embed") {
            v_inputs.push((
                Cow::Borrowed("spk_embed"),
                SessionInputValue::from(&spk_frame_t),
            ));
        }
        if v_names.contains("steps") {
            v_inputs.push((
                Cow::Borrowed("steps"),
                SessionInputValue::from(&steps_v_t),
            ));
        } else if v_names.contains("speedup") {
            v_inputs.push((
                Cow::Borrowed("speedup"),
                SessionInputValue::from(&speedup_v_t),
            ));
        }

        let var_out = var_sess.run(v_inputs)?;

        // Extract predicted variance curves by name (with positional fallback for CHiAKi)
        let mut got_bre = false;
        let mut got_tens = false;
        for (out_name, val) in var_out.iter() {
            if let Ok((_, slice)) = val.try_extract_tensor::<f32>()
                && slice.len() >= total_frames
            {
                let low = out_name.to_ascii_lowercase();
                if low.contains("breath") {
                    breathiness_vec.copy_from_slice(&slice[..total_frames]);
                    got_bre = true;
                } else if low.contains("tension") {
                    tension_vec.copy_from_slice(&slice[..total_frames]);
                    got_tens = true;
                } else if low.contains("energy") {
                    energy_vec.copy_from_slice(&slice[..total_frames]);
                } else if low.contains("voic") {
                    voicing_vec.copy_from_slice(&slice[..total_frames]);
                }
            }
        }
        if !got_bre
            && var_out.len() >= 1
            && let Ok((_, s0)) = var_out[0].try_extract_tensor::<f32>()
            && s0.len() >= total_frames
        {
            breathiness_vec.copy_from_slice(&s0[..total_frames]);
        }
        if !got_tens
            && var_out.len() >= 2
            && let Ok((_, s1)) = var_out[1].try_extract_tensor::<f32>()
            && s1.len() >= total_frames
        {
            tension_vec.copy_from_slice(&s1[..total_frames]);
        }

        // Apply breathiness & tension/brightness offsets ONLY to non-AP frames (preserves natural inhale)
        let bre_delta_db = ((opts.breathiness - 0.16) * 24.0) as f32;
        let tens_delta = ((opts.brightness - 0.65) * 5.0 + opts.tension) as f32;
        let mut bre_mask = vec![1.0_f32; total_frames];
        let mut f_pos = 0usize;
        for (tok_s, &pd) in tokens_str.iter().zip(ph_dur.iter()) {
            let pd_u = pd.max(0) as usize;
            let end = (f_pos + pd_u).min(total_frames);
            if tok_s == "AP" {
                for m in &mut bre_mask[f_pos..end] {
                    *m = 0.0;
                }
            }
            f_pos = end;
        }
        for i in 0..total_frames {
            breathiness_vec[i] = (breathiness_vec[i] + bre_delta_db * bre_mask[i]).clamp(-96.0, 0.0);
            tension_vec[i] = (tension_vec[i] + tens_delta * bre_mask[i]).clamp(-10.0, 10.0);
        }
    }

    // ------------------------------------------------------------------
    // Stage 4: Neural Acoustic Model + NSF-HiFiGAN Vocoder
    // ------------------------------------------------------------------
    let (r_lo, r_hi) = sessions.meta.key_shift_range();
    let f_st = opts.formant_shift_st;
    let g_norm = if f_st >= 0.0 {
        f_st / r_hi.abs().max(1.0)
    } else {
        f_st / r_lo.abs().max(1.0)
    }
    .clamp(-1.0, 1.0) as f32;

    let ac_names = session_input_names(&sessions.acoustic);
    let ac_tokens_t = Tensor::from_array(([1usize, n_tokens], ac_token_ids))?;
    let f0_t = Tensor::from_array(([1usize, total_frames], f0_hz_vec))?;
    let tension_t = Tensor::from_array(([1usize, total_frames], tension_vec))?;
    let breath_t = Tensor::from_array(([1usize, total_frames], breathiness_vec))?;
    let energy_t = Tensor::from_array(([1usize, total_frames], energy_vec))?;
    let voicing_t = Tensor::from_array(([1usize, total_frames], voicing_vec))?;
    let gender_t = Tensor::from_array(([1usize, total_frames], vec![g_norm; total_frames]))?;
    let velocity_t = Tensor::from_array(([1usize, total_frames], vec![1.0_f32; total_frames]))?;
    let depth_t =
        make_scalar_f32_for_session(&sessions.acoustic, "depth", sessions.meta.max_depth())?;
    let ac_steps = i64::from(opts.acoustic_steps.clamp(4, 100));
    let steps_ac_t = make_scalar_i64_for_session(&sessions.acoustic, "steps", ac_steps)?;
    let speedup_ac_t = make_scalar_i64_for_session(&sessions.acoustic, "speedup", 10)?;

    let mut ac_inputs: Vec<(Cow<'_, str>, SessionInputValue<'_>)> = Vec::with_capacity(14);
    ac_inputs.push((
        Cow::Borrowed("tokens"),
        SessionInputValue::from(&ac_tokens_t),
    ));
    if ac_names.contains("languages") {
        ac_inputs.push((Cow::Borrowed("languages"), SessionInputValue::from(&langs_t)));
    }
    if ac_names.contains("durations") {
        ac_inputs.push((
            Cow::Borrowed("durations"),
            SessionInputValue::from(&ph_dur_t),
        ));
    } else if ac_names.contains("ph_dur") {
        ac_inputs.push((Cow::Borrowed("ph_dur"), SessionInputValue::from(&ph_dur_t)));
    }
    ac_inputs.push((Cow::Borrowed("f0"), SessionInputValue::from(&f0_t)));
    if ac_names.contains("tension") {
        ac_inputs.push((
            Cow::Borrowed("tension"),
            SessionInputValue::from(&tension_t),
        ));
    }
    if ac_names.contains("breathiness") {
        ac_inputs.push((
            Cow::Borrowed("breathiness"),
            SessionInputValue::from(&breath_t),
        ));
    }
    if ac_names.contains("energy") {
        ac_inputs.push((Cow::Borrowed("energy"), SessionInputValue::from(&energy_t)));
    }
    if ac_names.contains("voicing") {
        ac_inputs.push((
            Cow::Borrowed("voicing"),
            SessionInputValue::from(&voicing_t),
        ));
    }
    if ac_names.contains("gender") {
        ac_inputs.push((Cow::Borrowed("gender"), SessionInputValue::from(&gender_t)));
    }
    if ac_names.contains("velocity") {
        ac_inputs.push((
            Cow::Borrowed("velocity"),
            SessionInputValue::from(&velocity_t),
        ));
    }
    if ac_names.contains("spk_embed") {
        ac_inputs.push((
            Cow::Borrowed("spk_embed"),
            SessionInputValue::from(&spk_frame_t),
        ));
    }
    if ac_names.contains("depth") {
        ac_inputs.push((Cow::Borrowed("depth"), SessionInputValue::from(&depth_t)));
    }
    if ac_names.contains("steps") {
        ac_inputs.push((
            Cow::Borrowed("steps"),
            SessionInputValue::from(&steps_ac_t),
        ));
    } else if ac_names.contains("speedup") {
        ac_inputs.push((
            Cow::Borrowed("speedup"),
            SessionInputValue::from(&speedup_ac_t),
        ));
    }

    let ac_out = sessions.acoustic.run(ac_inputs)?;
    let voc_names = session_input_names(&sessions.vocoder);
    let mut voc_inputs: Vec<(Cow<'_, str>, SessionInputValue<'_>)> = Vec::with_capacity(2);
    voc_inputs.push((Cow::Borrowed("mel"), SessionInputValue::from(&ac_out[0])));
    if voc_names.contains("f0") {
        voc_inputs.push((Cow::Borrowed("f0"), SessionInputValue::from(&f0_t)));
    }

    let voc_out = sessions.vocoder.run(voc_inputs)?;
    let (_, wave_slice) = voc_out[0].try_extract_tensor::<f32>()?;
    let mut mono: Vec<f32> = wave_slice
        .iter()
        .map(|&s| if s.is_finite() { s } else { 0.0 })
        .collect();

    // Trim ONLY the silent head SP frames (preserving lead AP inhale + onset consonants)
    let sp0_samples = (ph_dur[0].max(0) as usize) * hop;
    let trim_samples = sp0_samples.saturating_sub((0.015 * f64::from(sr)) as usize);
    if mono.len() > trim_samples + hop {
        mono.drain(..trim_samples);
    }

    let breath_lead_s = if use_lead_breath && ph_dur.len() > 1 {
        ph_dur[1].max(0) as f64 * frame_s
    } else {
        0.0
    };
    let adjusted_start_s = (phrase_start_s - breath_lead_s).max(0.0);

    Ok((mono, adjusted_start_s))
}
