//! Pure-Rust ElevenLabs Voice Listing & Text-to-Speech client using `ureq`,
//! decoding returned MP3 audio via `symphonia` and writing clean 24-bit WAV output.

use std::collections::BTreeMap;
use std::path::Path;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::decode::{DecodedAudio, decode_audio_bytes, resample_stereo};
use crate::encode::{WavBitDepth, write_wav};
use crate::error::MediaError;

/// Default ElevenLabs REST API v1 base URL.
pub const ELEVENLABS_BASE_URL: &str = "https://api.elevenlabs.io/v1";

/// Maximum audio response size allowed from ElevenLabs TTS (50 MiB).
const MAX_TTS_RESPONSE_BYTES: u64 = 50 * 1024 * 1024;

/// ElevenLabs voice descriptor returned by `GET /v1/voices`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ElevenLabsVoice {
    pub voice_id: String,
    pub name: String,
    pub category: String,
    #[serde(default)]
    pub labels: BTreeMap<String, String>,
    #[serde(default)]
    pub preview_url: Option<String>,
}

impl ElevenLabsVoice {
    /// Convenience accessor matching Virgo Studio v1's flat voice summary (`accent`).
    #[must_use]
    pub fn accent(&self) -> &str {
        self.labels.get("accent").map(String::as_str).unwrap_or("")
    }

    /// Convenience accessor matching Virgo Studio v1's flat voice summary (`gender`).
    #[must_use]
    pub fn gender(&self) -> &str {
        self.labels.get("gender").map(String::as_str).unwrap_or("")
    }

    /// Convenience accessor matching Virgo Studio v1's flat voice summary (`description`).
    #[must_use]
    pub fn description(&self) -> &str {
        self.labels
            .get("description")
            .or_else(|| self.labels.get("use_case"))
            .map(String::as_str)
            .unwrap_or("")
    }
}

fn default_model_id() -> String {
    "eleven_v3".to_string()
}

fn default_stability() -> f32 {
    0.5
}

fn default_similarity_boost() -> f32 {
    0.75
}

fn default_style() -> f32 {
    0.15
}

fn default_speed() -> f32 {
    1.0
}

fn default_target_sample_rate() -> u32 {
    44_100
}

/// Request payload for `synthesize_elevenlabs_tts`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ElevenLabsTtsRequest {
    pub text: String,
    pub voice_id: String,
    #[serde(default = "default_model_id")]
    pub model_id: String,
    #[serde(default = "default_stability")]
    pub stability: f32,
    #[serde(default = "default_similarity_boost")]
    pub similarity_boost: f32,
    #[serde(default = "default_style")]
    pub style: f32,
    #[serde(default = "default_speed")]
    pub speed: f32,
    /// Target output sample rate in Hz for the saved 24-bit WAV (default `44100`; `0` keeps native rate).
    #[serde(default = "default_target_sample_rate")]
    pub target_sample_rate: u32,
}

impl Default for ElevenLabsTtsRequest {
    fn default() -> Self {
        Self {
            text: String::new(),
            voice_id: String::new(),
            model_id: default_model_id(),
            stability: default_stability(),
            similarity_boost: default_similarity_boost(),
            style: default_style(),
            speed: default_speed(),
            target_sample_rate: default_target_sample_rate(),
        }
    }
}

/// Mask an API key for safe display in UI/status payloads (matches `elevenlabs_client.py`).
#[must_use]
pub fn mask_api_key(key: &str) -> String {
    let trimmed = key.trim();
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.is_empty() {
        return String::new();
    }
    if chars.len() <= 8 {
        return "*".repeat(chars.len());
    }
    let head: String = chars.iter().take(4).collect();
    let tail: String = chars.iter().skip(chars.len() - 4).collect();
    format!("{head}...{tail}")
}

/// Fetch all available ElevenLabs voices using the provided API key.
pub fn list_elevenlabs_voices(api_key: &str) -> Result<Vec<ElevenLabsVoice>, MediaError> {
    list_elevenlabs_voices_with_base(ELEVENLABS_BASE_URL, api_key)
}

/// Fetch ElevenLabs voices against an explicit API base URL (useful for proxies & tests).
pub fn list_elevenlabs_voices_with_base(
    base_url: &str,
    api_key: &str,
) -> Result<Vec<ElevenLabsVoice>, MediaError> {
    let key = api_key.trim();
    if key.is_empty() {
        return Err(MediaError::Unauthorized(
            "ElevenLabs API key is not configured.".into(),
        ));
    }

    let agent = build_agent(Duration::from_secs(20));
    let url = format!("{}/voices", base_url.trim_end_matches('/'));

    let mut resp = agent
        .get(&url)
        .header("xi-api-key", key)
        .header("Accept", "application/json")
        .call()
        .map_err(|e| MediaError::Http(e.to_string()))?;

    let status = resp.status().as_u16();
    if status == 401 {
        return Err(MediaError::Unauthorized(
            "ElevenLabs rejected this API key (401 Unauthorized).".into(),
        ));
    }
    if status >= 400 {
        let body_text = resp.body_mut().read_to_string().unwrap_or_default();
        return Err(MediaError::Api {
            status,
            message: truncate_str(&body_text, 240),
        });
    }

    let payload: RawVoicesResponse = resp
        .body_mut()
        .read_json()
        .map_err(|e| MediaError::Http(format!("Failed to parse ElevenLabs voices JSON: {e}")))?;

    let voices = payload
        .voices
        .into_iter()
        .map(|raw| {
            let mut labels = BTreeMap::new();
            if let Some(raw_labels) = raw.labels {
                for (k, v) in raw_labels {
                    if let Some(s) = v.as_str() {
                        labels.insert(k, s.to_string());
                    }
                }
            }
            ElevenLabsVoice {
                voice_id: raw.voice_id.unwrap_or_default(),
                name: raw
                    .name
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "Unnamed Voice".to_string()),
                category: raw
                    .category
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "premade".to_string()),
                labels,
                preview_url: raw.preview_url,
            }
        })
        .collect();

    Ok(voices)
}

/// Synthesize speech via ElevenLabs TTS, decode the returned MP3 bytes in pure Rust,
/// optionally resample to `req.target_sample_rate`, write a clean 24-bit stereo WAV to
/// `dest_wav`, and return the decoded stereo audio.
pub fn synthesize_elevenlabs_tts(
    api_key: &str,
    req: &ElevenLabsTtsRequest,
    dest_wav: &Path,
) -> Result<DecodedAudio, MediaError> {
    synthesize_elevenlabs_tts_with_base(ELEVENLABS_BASE_URL, api_key, req, dest_wav)
}

/// Synthesize ElevenLabs TTS against an explicit API base URL (useful for proxies & tests).
pub fn synthesize_elevenlabs_tts_with_base(
    base_url: &str,
    api_key: &str,
    req: &ElevenLabsTtsRequest,
    dest_wav: &Path,
) -> Result<DecodedAudio, MediaError> {
    let key = api_key.trim();
    if key.is_empty() {
        return Err(MediaError::Unauthorized(
            "ElevenLabs API key is not configured. Add it in Vocaloid & AI Voices or Settings."
                .into(),
        ));
    }
    let text = req.text.trim();
    if text.is_empty() {
        return Err(MediaError::InvalidInput(
            "Text prompt cannot be empty.".into(),
        ));
    }
    let voice_id = req.voice_id.trim();
    if voice_id.is_empty() {
        return Err(MediaError::InvalidInput(
            "ElevenLabs voice_id cannot be empty.".into(),
        ));
    }

    let body = build_tts_request_body(req);
    let agent = build_agent(Duration::from_secs(60));
    let url = format!(
        "{}/text-to-speech/{}",
        base_url.trim_end_matches('/'),
        voice_id
    );

    let mut resp = agent
        .post(&url)
        .header("xi-api-key", key)
        .header("Content-Type", "application/json")
        .header("Accept", "audio/mpeg")
        .send_json(&body)
        .map_err(|e| MediaError::Http(e.to_string()))?;

    let status = resp.status().as_u16();
    if status == 401 {
        return Err(MediaError::Unauthorized(
            "ElevenLabs API key unauthorized (401).".into(),
        ));
    }
    if status >= 400 {
        let body_text = resp.body_mut().read_to_string().unwrap_or_default();
        return Err(MediaError::Api {
            status,
            message: truncate_str(&body_text, 240),
        });
    }

    let mp3_bytes = resp
        .body_mut()
        .with_config()
        .limit(MAX_TTS_RESPONSE_BYTES)
        .read_to_vec()
        .map_err(|e| MediaError::Http(format!("Failed reading ElevenLabs audio bytes: {e}")))?;

    let decoded = decode_audio_bytes(&mp3_bytes, Some("mp3"))?;
    let audio = if req.target_sample_rate > 0 && decoded.sample_rate != req.target_sample_rate {
        resample_stereo(&decoded, req.target_sample_rate)
    } else {
        decoded
    };

    write_wav(
        dest_wav,
        &audio.left,
        &audio.right,
        audio.sample_rate,
        WavBitDepth::Pcm24,
    )?;

    Ok(audio)
}

/// Build the ElevenLabs JSON payload, matching `elevenlabs_client.py`'s Eleven v3
/// discrete TTD stability snapping (`0.0`, `0.5`, `1.0`).
pub(crate) fn build_tts_request_body(req: &ElevenLabsTtsRequest) -> Value {
    let model_id = if req.model_id.trim().is_empty() {
        default_model_id()
    } else {
        req.model_id.trim().to_string()
    };

    let raw_stab = if req.stability.is_finite() {
        req.stability.clamp(0.0, 1.0)
    } else {
        0.5
    };
    let similarity = if req.similarity_boost.is_finite() {
        req.similarity_boost.clamp(0.0, 1.0)
    } else {
        0.75
    };
    let style = if req.style.is_finite() {
        req.style.clamp(0.0, 1.0)
    } else {
        0.15
    };
    let speed = if req.speed.is_finite() {
        req.speed.clamp(0.7, 1.2)
    } else {
        1.0
    };

    let mut voice_settings = Map::new();
    if model_id.starts_with("eleven_v3") {
        // Eleven v3 requires discrete TTD stability: 0.0 (Creative), 0.5 (Natural), or 1.0 (Robust).
        let snapped = [0.0_f32, 0.5_f32, 1.0_f32]
            .into_iter()
            .min_by(|a, b| (a - raw_stab).abs().total_cmp(&(b - raw_stab).abs()))
            .unwrap_or(0.5);
        voice_settings.insert("stability".into(), json!(snapped));
        voice_settings.insert("similarity_boost".into(), json!(similarity));
        voice_settings.insert("speed".into(), json!(speed));
    } else {
        voice_settings.insert("stability".into(), json!(raw_stab));
        voice_settings.insert("similarity_boost".into(), json!(similarity));
        voice_settings.insert("style".into(), json!(style));
        voice_settings.insert("speed".into(), json!(speed));
        voice_settings.insert("use_speaker_boost".into(), json!(true));
    }

    json!({
        "text": req.text.trim(),
        "model_id": model_id,
        "voice_settings": Value::Object(voice_settings),
    })
}

fn build_agent(timeout: Duration) -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(timeout))
        .http_status_as_error(false)
        .build()
        .into()
}

fn truncate_str(s: &str, max_chars: usize) -> String {
    s.chars().take(max_chars).collect()
}

#[derive(Debug, Deserialize)]
struct RawVoicesResponse {
    #[serde(default)]
    voices: Vec<RawVoice>,
}

#[derive(Debug, Deserialize)]
struct RawVoice {
    #[serde(default)]
    voice_id: Option<String>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    category: Option<String>,
    #[serde(default)]
    labels: Option<BTreeMap<String, Value>>,
    #[serde(default)]
    preview_url: Option<String>,
}
