//! Zero-loss SHA-256 disk phrase cache (`assets/voicebanks/.phrase_cache/<sha256>.wav`) with LRU eviction.

use std::fs::File;
use std::io::BufWriter;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::VocalError;
use crate::types::{SingingNoteEvent, VoiceSynthesisOptions};

const PHRASE_CACHE_VERSION: &str = "ds_rust_v1";

/// Cached mono phrase waveform plus its beat-aligned lead offset.
#[derive(Debug, Clone)]
pub struct CachedPhrase {
    pub mono: Vec<f32>,
    pub adjusted_start_s: f64,
    pub sample_rate: u32,
}

/// Cached full stereo render loaded directly from a 32-bit IEEE float WAV.
#[derive(Debug, Clone)]
pub struct CachedStereoRender {
    pub samples: Vec<f32>,
    pub frame_count: usize,
    pub sample_rate: u32,
}

#[derive(Debug, Serialize, Deserialize)]
struct CachedPhraseSidecar {
    breath_lead_s: f64,
    sample_rate: u32,
}

/// SHA-256 content-addressed disk phrase cache with LRU size cap.
#[derive(Debug, Clone)]
pub struct PhraseCache {
    cache_dir: PathBuf,
    enabled: bool,
    max_bytes: u64,
}

impl PhraseCache {
    /// Construct a phrase cache under `<assets_dir>/voicebanks/.phrase_cache`
    /// (respecting `VIRGO_DIFFSINGER_CACHE`, `VIRGO_DIFFSINGER_CACHE_DIR`, and `VIRGO_DIFFSINGER_CACHE_MAX_MB`).
    pub fn from_assets_dir(assets_dir: &Path) -> Self {
        let dir = std::env::var("VIRGO_DIFFSINGER_CACHE_DIR")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| {
                if assets_dir.ends_with("voicebanks") {
                    assets_dir.join(".phrase_cache")
                } else {
                    assets_dir.join("voicebanks").join(".phrase_cache")
                }
            });

        Self {
            cache_dir: dir,
            enabled: env_cache_enabled(),
            max_bytes: env_cache_max_bytes(),
        }
    }

    /// Construct a phrase cache targeting an explicit directory and byte budget (ideal for tests).
    pub fn with_dir_and_limit(cache_dir: PathBuf, max_bytes: u64) -> Self {
        Self {
            cache_dir,
            enabled: true,
            max_bytes: max_bytes.max(1024),
        }
    }

    /// Return whether caching is enabled.
    pub fn is_enabled(&self) -> bool {
        self.enabled
    }

    /// Return the directory where `<sha256>.wav` entries are stored.
    pub fn dir(&self) -> &Path {
        &self.cache_dir
    }

    /// Compute the canonical SHA-256 cache key for a vocal phrase.
    pub fn compute_key(
        voicebank_signature: &str,
        phrase_events: &[SingingNoteEvent],
        options: &VoiceSynthesisOptions,
        language: &str,
    ) -> String {
        let base_beat = phrase_events.first().map_or(0.0, |e| e.start_beat);

        #[derive(Serialize)]
        struct RelEvent<'a> {
            pitch: i32,
            start: i64,
            dur: i64,
            lyric: &'a str,
            vel: i32,
            ph: Option<&'a str>,
        }

        #[derive(Serialize)]
        struct KeyPayload<'a> {
            v: &'static str,
            vb: &'a str,
            lang: &'a str,
            bpm: i64,
            vib_rate: i64,
            vib_depth: i64,
            bre: i64,
            formant: i64,
            bright: i64,
            tension: i64,
            lead_breath: bool,
            var_steps: u32,
            ac_steps: u32,
            events: Vec<RelEvent<'a>>,
        }

        let events: Vec<RelEvent<'_>> = phrase_events
            .iter()
            .map(|ev| RelEvent {
                pitch: ev.pitch,
                start: ((ev.start_beat - base_beat) * 1_000_000.0).round() as i64,
                dur: (ev.duration_beat * 1_000_000.0).round() as i64,
                lyric: ev.lyric.as_str(),
                vel: ev.velocity,
                ph: ev.phoneme_override.as_deref(),
            })
            .collect();

        let payload = KeyPayload {
            v: PHRASE_CACHE_VERSION,
            vb: voicebank_signature,
            lang: language,
            bpm: (options.bpm * 10_000.0).round() as i64,
            vib_rate: (options.vibrato_rate_hz * 10_000.0).round() as i64,
            vib_depth: (options.vibrato_depth_cents * 10_000.0).round() as i64,
            bre: (options.breathiness * 10_000.0).round() as i64,
            formant: (options.formant_shift_st * 10_000.0).round() as i64,
            bright: (options.brightness * 10_000.0).round() as i64,
            tension: (options.tension * 10_000.0).round() as i64,
            lead_breath: options.lead_breath,
            var_steps: options.variance_steps,
            ac_steps: options.acoustic_steps,
            events,
        };

        let json_bytes = serde_json::to_vec(&payload).unwrap_or_default();
        let digest = Sha256::digest(&json_bytes);
        hex::encode(digest)
    }

    /// Compute the canonical SHA-256 cache key for a complete mastered stereo vocal render.
    pub fn compute_render_key(
        voicebank_signature: &str,
        events: &[SingingNoteEvent],
        options: &VoiceSynthesisOptions,
        language: &str,
        sample_rate: u32,
    ) -> String {
        #[derive(Serialize)]
        struct AbsEvent<'a> {
            pitch: i32,
            start: i64,
            dur: i64,
            lyric: &'a str,
            vel: i32,
            ph: Option<&'a str>,
        }

        #[derive(Serialize)]
        struct RenderKeyPayload<'a> {
            v: &'static str,
            kind: &'static str,
            vb: &'a str,
            lang: &'a str,
            sr: u32,
            bpm: i64,
            vib_rate: i64,
            vib_depth: i64,
            bre: i64,
            formant: i64,
            bright: i64,
            tension: i64,
            presence: i64,
            lead_breath: bool,
            var_steps: u32,
            ac_steps: u32,
            events: Vec<AbsEvent<'a>>,
        }

        let rel: Vec<AbsEvent<'_>> = events
            .iter()
            .map(|ev| AbsEvent {
                pitch: ev.pitch,
                start: (ev.start_beat * 1_000_000.0).round() as i64,
                dur: (ev.duration_beat * 1_000_000.0).round() as i64,
                lyric: ev.lyric.as_str(),
                vel: ev.velocity,
                ph: ev.phoneme_override.as_deref(),
            })
            .collect();

        let payload = RenderKeyPayload {
            v: PHRASE_CACHE_VERSION,
            kind: "stereo_render",
            vb: voicebank_signature,
            lang: language,
            sr: sample_rate,
            bpm: (options.bpm * 10_000.0).round() as i64,
            vib_rate: (options.vibrato_rate_hz * 10_000.0).round() as i64,
            vib_depth: (options.vibrato_depth_cents * 10_000.0).round() as i64,
            bre: (options.breathiness * 10_000.0).round() as i64,
            formant: (options.formant_shift_st * 10_000.0).round() as i64,
            bright: (options.brightness * 10_000.0).round() as i64,
            tension: (options.tension * 10_000.0).round() as i64,
            presence: (options.presence_db * 10_000.0).round() as i64,
            lead_breath: options.lead_breath,
            var_steps: options.variance_steps,
            ac_steps: options.acoustic_steps,
            events: rel,
        };

        let json_bytes = serde_json::to_vec(&payload).unwrap_or_default();
        let digest = Sha256::digest(&json_bytes);
        hex::encode(digest)
    }

    /// Load a cached 32-bit IEEE float WAV phrase if present and valid.
    pub fn load_phrase(&self, cache_key: &str, phrase_start_s: f64) -> Option<CachedPhrase> {
        if !self.enabled {
            return None;
        }
        let wav_path = self.cache_dir.join(format!("{cache_key}.wav"));
        if !wav_path.is_file() {
            return None;
        }
        let meta_path = self.cache_dir.join(format!("{cache_key}.json"));

        let Some((mono, channels, sr)) = read_wav_f32_fast(&wav_path) else {
            let _ = std::fs::remove_file(&wav_path);
            let _ = std::fs::remove_file(&meta_path);
            return None;
        };
        if channels != 1 || mono.is_empty() {
            return None;
        }

        let breath_lead_s = std::fs::read_to_string(&meta_path)
            .ok()
            .and_then(|s| serde_json::from_str::<CachedPhraseSidecar>(&s).ok())
            .map_or(0.0, |m| m.breath_lead_s.max(0.0));

        touch_lru_if_stale(&wav_path);

        Some(CachedPhrase {
            mono,
            adjusted_start_s: (phrase_start_s - breath_lead_s).max(0.0),
            sample_rate: sr,
        })
    }

    /// Load a cached full mastered stereo render directly from `<sha256>.wav`.
    pub fn load_stereo_render(&self, cache_key: &str) -> Option<CachedStereoRender> {
        if !self.enabled {
            return None;
        }
        let wav_path = self.cache_dir.join(format!("{cache_key}.wav"));
        if !wav_path.is_file() {
            return None;
        }
        let Some((samples, channels, sr)) = read_wav_f32_fast(&wav_path) else {
            let _ = std::fs::remove_file(&wav_path);
            return None;
        };
        if channels != 2 || samples.len() < 2 || !samples.len().is_multiple_of(2) {
            return None;
        }
        touch_lru_if_stale(&wav_path);
        let frame_count = samples.len() / 2;
        Some(CachedStereoRender {
            samples,
            frame_count,
            sample_rate: sr,
        })
    }

    /// Save a complete mastered stereo render losslessly as a 32-bit IEEE float WAV.
    pub fn save_stereo_render(
        &self,
        cache_key: &str,
        samples: &[f32],
        sample_rate: u32,
    ) -> Result<(), VocalError> {
        if !self.enabled
            || samples.len() < 2
            || !samples.len().is_multiple_of(2)
            || !samples.iter().all(|s| s.is_finite())
        {
            return Ok(());
        }
        std::fs::create_dir_all(&self.cache_dir)?;

        let target_wav = self.cache_dir.join(format!("{cache_key}.wav"));
        let nonce = uuid::Uuid::new_v4().simple().to_string();
        let tmp_wav = self
            .cache_dir
            .join(format!(".{cache_key}.{nonce}.tmp.wav"));

        let spec = hound::WavSpec {
            channels: 2,
            sample_rate,
            bits_per_sample: 32,
            sample_format: hound::SampleFormat::Float,
        };
        {
            let file = File::create(&tmp_wav)?;
            let mut writer = hound::WavWriter::new(BufWriter::new(file), spec)?;
            for &s in samples {
                writer.write_sample(s)?;
            }
            writer.finalize()?;
        }

        replace_file(&tmp_wav, &target_wav)?;
        self.evict_lru();
        Ok(())
    }

    /// Save a mono `f32` phrase losslessly as a 32-bit IEEE float WAV + sidecar metadata and enforce LRU budget.
    pub fn save_phrase(
        &self,
        cache_key: &str,
        mono: &[f32],
        breath_lead_s: f64,
        sample_rate: u32,
    ) -> Result<(), VocalError> {
        if !self.enabled || mono.is_empty() || !mono.iter().all(|s| s.is_finite()) {
            return Ok(());
        }
        std::fs::create_dir_all(&self.cache_dir)?;

        let target_wav = self.cache_dir.join(format!("{cache_key}.wav"));
        let target_meta = self.cache_dir.join(format!("{cache_key}.json"));
        let nonce = uuid::Uuid::new_v4().simple().to_string();
        let tmp_wav = self
            .cache_dir
            .join(format!(".{cache_key}.{nonce}.tmp.wav"));
        let tmp_meta = self
            .cache_dir
            .join(format!(".{cache_key}.{nonce}.tmp.json"));

        let spec = hound::WavSpec {
            channels: 1,
            sample_rate,
            bits_per_sample: 32,
            sample_format: hound::SampleFormat::Float,
        };
        {
            let file = File::create(&tmp_wav)?;
            let mut writer = hound::WavWriter::new(BufWriter::new(file), spec)?;
            for &s in mono {
                writer.write_sample(s)?;
            }
            writer.finalize()?;
        }

        let sidecar = CachedPhraseSidecar {
            breath_lead_s: breath_lead_s.max(0.0),
            sample_rate,
        };
        if let Ok(json_str) = serde_json::to_string(&sidecar) {
            let _ = std::fs::write(&tmp_meta, json_str);
            let _ = replace_file(&tmp_meta, &target_meta);
        }

        replace_file(&tmp_wav, &target_wav)?;
        self.evict_lru();
        Ok(())
    }

    /// Evict oldest `.wav` (and paired `.json`) entries until disk usage falls within 85% of `max_bytes`.
    pub fn evict_lru(&self) {
        let Ok(entries) = std::fs::read_dir(&self.cache_dir) else {
            return;
        };

        let mut files: Vec<(PathBuf, u64, SystemTime)> = Vec::new();
        let mut total_bytes: u64 = 0;

        for entry in entries.filter_map(Result::ok) {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let is_wav = path
                .extension()
                .and_then(|s| s.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("wav"));
            let is_tmp = path
                .file_name()
                .and_then(|s| s.to_str())
                .is_some_and(|n| n.starts_with('.'));
            if !is_wav || is_tmp {
                continue;
            }
            if let Ok(meta) = entry.metadata() {
                let sz = meta.len();
                let mtime = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
                total_bytes = total_bytes.saturating_add(sz);
                files.push((path, sz, mtime));
            }
        }

        if total_bytes <= self.max_bytes {
            return;
        }

        // Oldest modified time first
        files.sort_by_key(|(_, _, mtime)| *mtime);
        let target_bytes = (self.max_bytes as f64 * 0.85) as u64;

        for (wav_path, sz, _) in files {
            if total_bytes <= target_bytes {
                break;
            }
            if std::fs::remove_file(&wav_path).is_ok() {
                total_bytes = total_bytes.saturating_sub(sz);
                let meta_path = wav_path.with_extension("json");
                let _ = std::fs::remove_file(&meta_path);
            }
        }
    }
}

fn read_wav_f32_fast(path: &Path) -> Option<(Vec<f32>, u16, u32)> {
    let bytes = std::fs::read(path).ok()?;
    if bytes.len() < 44 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return None;
    }
    let mut pos = 12usize;
    let mut format_tag = 0u16;
    let mut channels = 0u16;
    let mut sample_rate = 0u32;
    let mut bits_per_sample = 0u16;

    while pos + 8 <= bytes.len() {
        let chunk_id = &bytes[pos..pos + 4];
        let chunk_size = u32::from_le_bytes([
            bytes[pos + 4],
            bytes[pos + 5],
            bytes[pos + 6],
            bytes[pos + 7],
        ]) as usize;
        pos += 8;
        let end = pos.checked_add(chunk_size)?;
        if end > bytes.len() {
            return None;
        }
        if chunk_id == b"fmt " && chunk_size >= 16 {
            format_tag = u16::from_le_bytes([bytes[pos], bytes[pos + 1]]);
            channels = u16::from_le_bytes([bytes[pos + 2], bytes[pos + 3]]);
            sample_rate = u32::from_le_bytes([
                bytes[pos + 4],
                bytes[pos + 5],
                bytes[pos + 6],
                bytes[pos + 7],
            ]);
            bits_per_sample = u16::from_le_bytes([bytes[pos + 14], bytes[pos + 15]]);
        } else if chunk_id == b"data" {
            // IEEE float format tag = 3 (or WAVE_FORMAT_EXTENSIBLE = 0xFFFE with 32-bit float)
            if (format_tag != 3 && format_tag != 0xFFFE) || bits_per_sample != 32 || channels == 0 {
                return None;
            }
            let payload = &bytes[pos..end];
            if !payload.len().is_multiple_of(4) {
                return None;
            }
            let samples: Vec<f32> = payload
                .as_chunks::<4>()
                .0
                .iter()
                .map(|&b| f32::from_le_bytes(b))
                .collect();
            if samples.is_empty() || !samples.iter().all(|s| s.is_finite()) {
                return None;
            }
            return Some((samples, channels, sample_rate));
        }
        // RIFF chunks are padded to even byte boundaries
        pos = end + (chunk_size & 1);
    }
    None
}

fn touch_lru_if_stale(path: &Path) {
    let should_touch = std::fs::metadata(path)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| SystemTime::now().duration_since(t).ok())
        .is_some_and(|age| age.as_secs() >= 60);
    if should_touch
        && let Ok(file) = File::options().write(true).open(path)
    {
        let _ = file.set_modified(SystemTime::now());
    }
}

fn replace_file(tmp: &Path, target: &Path) -> Result<(), std::io::Error> {
    if std::fs::rename(tmp, target).is_ok() {
        return Ok(());
    }
    // On Windows rename over an existing file can fail; remove target first then rename.
    let _ = std::fs::remove_file(target);
    std::fs::rename(tmp, target)
}

fn env_cache_enabled() -> bool {
    let raw = std::env::var("VIRGO_DIFFSINGER_CACHE").unwrap_or_else(|_| "1".to_string());
    !matches!(
        raw.trim().to_ascii_lowercase().as_str(),
        "0" | "false" | "no" | "off"
    )
}

fn env_cache_max_bytes() -> u64 {
    let mb = std::env::var("VIRGO_DIFFSINGER_CACHE_MAX_MB")
        .ok()
        .and_then(|s| s.trim().parse::<f64>().ok())
        .unwrap_or(512.0);
    let clamped = (mb.round() as u64).max(32);
    clamped.saturating_mul(1024 * 1024)
}
