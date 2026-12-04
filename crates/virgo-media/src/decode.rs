//! Pure-Rust audio decoding (fast `hound` WAV + full `symphonia` universal decoder),
//! windowed-sinc stereo resampling, waveform peak envelopes, and base64 asset import.

use std::f64::consts::PI;
use std::fs::{self, File};
use std::io::{BufReader, Cursor, ErrorKind};
use std::path::{Path, PathBuf};

use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD as BASE64_STANDARD, STANDARD_NO_PAD};
use serde::{Deserialize, Serialize};
use symphonia::core::codecs::audio::AudioDecoderOptions;
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::probe::Hint;
use symphonia::core::formats::{FormatOptions, TrackType};
use symphonia::core::io::{MediaSource, MediaSourceStream};
use symphonia::core::meta::MetadataOptions;
use uuid::Uuid;

use crate::encode::{WavBitDepth, write_wav};
use crate::error::MediaError;

/// Decoded planar stereo f32 audio buffer in `[-1.0, 1.0]`.
#[derive(Debug, Clone, PartialEq)]
pub struct DecodedAudio {
    /// Sample rate in Hz (e.g., 44100 or 48000).
    pub sample_rate: u32,
    /// Left channel samples.
    pub left: Vec<f32>,
    /// Right channel samples.
    pub right: Vec<f32>,
}

impl DecodedAudio {
    /// Construct a new planar stereo buffer.
    #[must_use]
    pub fn new(sample_rate: u32, left: Vec<f32>, right: Vec<f32>) -> Self {
        Self {
            sample_rate,
            left,
            right,
        }
    }

    /// Number of stereo frames.
    #[must_use]
    pub fn len(&self) -> usize {
        self.left.len().min(self.right.len())
    }

    /// Returns `true` when the buffer contains zero frames.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Duration in seconds.
    #[must_use]
    pub fn duration_sec(&self) -> f64 {
        if self.sample_rate == 0 {
            0.0
        } else {
            self.len() as f64 / f64::from(self.sample_rate)
        }
    }
}

/// Metadata returned after importing base64-encoded audio into a Virgo project.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ImportedAudioAsset {
    /// Project-relative path using forward slashes (e.g. `assets/audio/vocal_a1b2c3d4.wav`).
    pub relative_path: String,
    /// Absolute path of the written 24-bit stereo WAV file.
    pub absolute_path: PathBuf,
    /// Sample rate in Hz of the written WAV asset.
    pub sample_rate: u32,
    /// Duration of the asset in seconds.
    pub duration_sec: f64,
    /// Number of stereo frames written.
    pub num_frames: usize,
    /// Normalized `[0.0, 1.0]` peak envelope for waveform display.
    pub waveform_peaks: Vec<f32>,
}

/// Decode an audio file on disk into planar stereo `f32` audio.
///
/// Uses a fast `hound` path for standard uncompressed PCM/float WAV files, and falls back
/// seamlessly to `symphonia` for all other WAV variants, FLAC, MP3, OGG Vorbis, AAC/M4A,
/// AIFF, CAF, MKV/WebM, ALAC, and ADPCM.
pub fn decode_audio_file(path: &Path) -> Result<DecodedAudio, MediaError> {
    if !path.is_file() {
        return Err(MediaError::Io(std::io::Error::new(
            ErrorKind::NotFound,
            format!("Audio file not found: {}", path.display()),
        )));
    }

    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase);

    if ext.as_deref() == Some("wav") {
        let file = File::open(path)?;
        let reader = BufReader::with_capacity(256 * 1024, file);
        if let Ok(decoded) = try_decode_wav_hound(reader) {
            return Ok(decoded);
        }
    }

    let file = File::open(path)?;
    decode_with_symphonia(Box::new(file), ext.as_deref())
}

/// Decode in-memory audio bytes into planar stereo `f32` audio.
///
/// `hint_ext` is an optional file extension hint (e.g. `Some("mp3")`, `Some("flac")`).
pub fn decode_audio_bytes(bytes: &[u8], hint_ext: Option<&str>) -> Result<DecodedAudio, MediaError> {
    if bytes.is_empty() {
        return Err(MediaError::InvalidInput(
            "Audio byte buffer is empty".into(),
        ));
    }

    let cleaned_ext = hint_ext
        .map(|s| s.trim().trim_start_matches('.').to_ascii_lowercase())
        .filter(|s| !s.is_empty());

    let looks_like_wav = cleaned_ext.as_deref() == Some("wav")
        || (bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WAVE");

    if looks_like_wav && let Ok(decoded) = try_decode_wav_hound(Cursor::new(bytes)) {
        return Ok(decoded);
    }

    decode_with_symphonia(Box::new(Cursor::new(bytes)), cleaned_ext.as_deref())
}

/// Fast-path WAV decoder via `hound` supporting 8/16/24/32-bit PCM int and 32-bit float.
fn try_decode_wav_hound<R: std::io::Read>(reader: R) -> Result<DecodedAudio, MediaError> {
    let mut wav = hound::WavReader::new(reader).map_err(|e| MediaError::Decode(e.to_string()))?;
    let spec = wav.spec();
    let channels = usize::from(spec.channels);
    if channels == 0 || spec.sample_rate == 0 {
        return Err(MediaError::Decode(
            "Invalid WAV header: zero channels or sample rate".into(),
        ));
    }

    let interleaved: Vec<f32> = match spec.sample_format {
        hound::SampleFormat::Float => {
            if spec.bits_per_sample != 32 {
                return Err(MediaError::UnsupportedFormat(format!(
                    "Unsupported WAV float bit depth: {}",
                    spec.bits_per_sample
                )));
            }
            let mut out = Vec::with_capacity(wav.len() as usize);
            for sample in wav.samples::<f32>() {
                let s = sample.map_err(|e| MediaError::Decode(e.to_string()))?;
                out.push(if s.is_finite() { s } else { 0.0 });
            }
            out
        }
        hound::SampleFormat::Int => {
            let bits = spec.bits_per_sample;
            if bits == 0 || bits > 32 {
                return Err(MediaError::UnsupportedFormat(format!(
                    "Unsupported WAV integer bit depth: {bits}"
                )));
            }
            let scale = (1_u64 << (bits - 1)) as f64;
            let mut out = Vec::with_capacity(wav.len() as usize);
            for sample in wav.samples::<i32>() {
                let s = sample.map_err(|e| MediaError::Decode(e.to_string()))?;
                out.push((f64::from(s) / scale) as f32);
            }
            out
        }
    };

    let frames = interleaved.len() / channels;
    let mut left = Vec::with_capacity(frames);
    let mut right = Vec::with_capacity(frames);
    downmix_interleaved_to_stereo(&interleaved, channels, &mut left, &mut right);

    Ok(DecodedAudio {
        sample_rate: spec.sample_rate,
        left,
        right,
    })
}

/// Full universal audio decoder via `symphonia` 0.6.
fn decode_with_symphonia<'s>(
    source: Box<dyn MediaSource + 's>,
    hint_ext: Option<&str>,
) -> Result<DecodedAudio, MediaError> {
    let mss = MediaSourceStream::new(source, Default::default());
    let mut hint = Hint::new();
    if let Some(ext) = hint_ext {
        let cleaned = ext.trim().trim_start_matches('.');
        if !cleaned.is_empty() {
            hint.with_extension(cleaned);
        }
    }

    let mut format = symphonia::default::get_probe()
        .probe(
            &hint,
            mss,
            FormatOptions::default(),
            MetadataOptions::default(),
        )
        .map_err(|e| MediaError::Decode(format!("Failed to probe audio container: {e}")))?;

    let (track_id, audio_params) = {
        let track = format
            .default_track(TrackType::Audio)
            .or_else(|| format.first_track(TrackType::Audio))
            .ok_or_else(|| MediaError::Decode("No audio track found in media stream".into()))?;
        let params = track
            .codec_params
            .as_ref()
            .and_then(|cp| cp.audio())
            .cloned()
            .ok_or_else(|| {
                MediaError::Decode("Audio track missing codec parameters".into())
            })?;
        (track.id, params)
    };

    let mut sample_rate = audio_params.sample_rate.unwrap_or(0);
    let mut decoder = symphonia::default::get_codecs()
        .make_audio_decoder(&audio_params, &AudioDecoderOptions::default())
        .map_err(|e| MediaError::UnsupportedFormat(format!("Audio codec unsupported: {e}")))?;

    let mut left = Vec::new();
    let mut right = Vec::new();
    let mut planes: Vec<Vec<f32>> = Vec::new();

    loop {
        let packet = match format.next_packet() {
            Ok(Some(pkt)) => pkt,
            Ok(None) => break,
            Err(SymphoniaError::IoError(err)) if err.kind() == ErrorKind::UnexpectedEof => break,
            Err(SymphoniaError::ResetRequired) => {
                decoder.reset();
                continue;
            }
            Err(err) => {
                return Err(MediaError::Decode(format!(
                    "Demux error while reading packet: {err}"
                )));
            }
        };

        if packet.track_id != track_id {
            continue;
        }

        match decoder.decode(&packet) {
            Ok(decoded) => {
                let spec_rate = decoded.spec().rate();
                if sample_rate == 0 && spec_rate > 0 {
                    sample_rate = spec_rate;
                }
                if decoded.is_empty() {
                    continue;
                }
                decoded.copy_to_vecs_planar::<f32>(&mut planes);
                downmix_planar_to_stereo(&planes, &mut left, &mut right);
            }
            Err(SymphoniaError::DecodeError(_)) => {
                // Resiliently skip corrupt frames (e.g., partial MP3/AAC frames).
                continue;
            }
            Err(SymphoniaError::ResetRequired) => {
                decoder.reset();
            }
            Err(SymphoniaError::IoError(err)) if err.kind() == ErrorKind::UnexpectedEof => break,
            Err(err) => {
                return Err(MediaError::Decode(format!(
                    "Codec decode error: {err}"
                )));
            }
        }
    }

    if sample_rate == 0 {
        return Err(MediaError::Decode(
            "Unable to determine audio sample rate from stream".into(),
        ));
    }

    Ok(DecodedAudio {
        sample_rate,
        left,
        right,
    })
}

/// Convert interleaved N-channel f32 samples into planar stereo (upmix mono, downmix multi-channel).
fn downmix_interleaved_to_stereo(
    interleaved: &[f32],
    channels: usize,
    left: &mut Vec<f32>,
    right: &mut Vec<f32>,
) {
    match channels {
        0 => {}
        1 => {
            left.extend_from_slice(interleaved);
            right.extend_from_slice(interleaved);
        }
        2 => {
            for frame in interleaved.as_chunks::<2>().0 {
                left.push(frame[0]);
                right.push(frame[1]);
            }
        }
        3 => {
            // L, R, C
            const C_GAIN: f32 = 0.707_106_77;
            const NORM: f32 = 1.0 / (1.0 + C_GAIN);
            for frame in interleaved.as_chunks::<3>().0 {
                let c = frame[2] * C_GAIN;
                left.push((frame[0] + c) * NORM);
                right.push((frame[1] + c) * NORM);
            }
        }
        6 => {
            // 5.1 ITU-R BS.775 (L, R, C, LFE, Ls, Rs)
            const MIX: f32 = 0.707_106_77;
            const NORM: f32 = 1.0 / (1.0 + 2.0 * MIX);
            for frame in interleaved.as_chunks::<6>().0 {
                let l = frame[0] + frame[2] * MIX + frame[4] * MIX;
                let r = frame[1] + frame[2] * MIX + frame[5] * MIX;
                left.push(l * NORM);
                right.push(r * NORM);
            }
        }
        n => {
            let mut l_cnt = 0.0_f32;
            let mut r_cnt = 0.0_f32;
            for ch in 0..n {
                if ch % 2 == 0 {
                    l_cnt += 1.0;
                } else {
                    r_cnt += 1.0;
                }
            }
            let l_inv = if l_cnt > 0.0 { 1.0 / l_cnt } else { 1.0 };
            let r_inv = if r_cnt > 0.0 { 1.0 / r_cnt } else { 1.0 };
            for frame in interleaved.chunks_exact(n) {
                let mut l_sum = 0.0_f32;
                let mut r_sum = 0.0_f32;
                for (ch, &s) in frame.iter().enumerate() {
                    if ch % 2 == 0 {
                        l_sum += s;
                    } else {
                        r_sum += s;
                    }
                }
                left.push(l_sum * l_inv);
                right.push(r_sum * r_inv);
            }
        }
    }
}

/// Convert planar N-channel f32 slices into planar stereo (upmix mono, downmix multi-channel).
fn downmix_planar_to_stereo(planes: &[Vec<f32>], left: &mut Vec<f32>, right: &mut Vec<f32>) {
    let ch_count = planes.len();
    if ch_count == 0 {
        return;
    }
    let frames = planes.iter().map(Vec::len).min().unwrap_or(0);
    if frames == 0 {
        return;
    }

    left.reserve(frames);
    right.reserve(frames);

    match ch_count {
        1 => {
            for &s in &planes[0][..frames] {
                let clean = if s.is_finite() { s } else { 0.0 };
                left.push(clean);
                right.push(clean);
            }
        }
        2 => {
            let (p0, p1) = (&planes[0][..frames], &planes[1][..frames]);
            for (&l, &r) in p0.iter().zip(p1.iter()) {
                left.push(sanitize_f32(l));
                right.push(sanitize_f32(r));
            }
        }
        3 => {
            const C_GAIN: f32 = 0.707_106_77;
            const NORM: f32 = 1.0 / (1.0 + C_GAIN);
            let (p0, p1, p2) = (&planes[0][..frames], &planes[1][..frames], &planes[2][..frames]);
            for ((&s0, &s1), &s2) in p0.iter().zip(p1.iter()).zip(p2.iter()) {
                let c = sanitize_f32(s2) * C_GAIN;
                left.push((sanitize_f32(s0) + c) * NORM);
                right.push((sanitize_f32(s1) + c) * NORM);
            }
        }
        6 => {
            const MIX: f32 = 0.707_106_77;
            const NORM: f32 = 1.0 / (1.0 + 2.0 * MIX);
            let p0 = &planes[0][..frames];
            let p1 = &planes[1][..frames];
            let p2 = &planes[2][..frames];
            let p4 = &planes[4][..frames];
            let p5 = &planes[5][..frames];
            for ((((s0, s1), s2), s4), s5) in p0
                .iter()
                .zip(p1.iter())
                .zip(p2.iter())
                .zip(p4.iter())
                .zip(p5.iter())
            {
                let c = sanitize_f32(*s2) * MIX;
                let l = sanitize_f32(*s0) + c + sanitize_f32(*s4) * MIX;
                let r = sanitize_f32(*s1) + c + sanitize_f32(*s5) * MIX;
                left.push(l * NORM);
                right.push(r * NORM);
            }
        }
        n => {
            let l_count = n.div_ceil(2) as f32;
            let r_count = (n / 2).max(1) as f32;
            for i in 0..frames {
                let mut l_sum = 0.0_f32;
                let mut r_sum = 0.0_f32;
                for (ch, plane) in planes.iter().enumerate() {
                    let s = sanitize_f32(plane[i]);
                    if ch % 2 == 0 {
                        l_sum += s;
                    } else {
                        r_sum += s;
                    }
                }
                left.push(l_sum / l_count);
                right.push(r_sum / r_count);
            }
        }
    }
}

#[inline]
fn sanitize_f32(v: f32) -> f32 {
    if v.is_finite() { v } else { 0.0 }
}

/// High-quality Blackman-windowed polyphase sinc stereo resampler.
///
/// Automatically scales the anti-aliasing filter cutoff when downsampling and preserves
/// exact DC unity gain across every fractional phase.
#[must_use]
pub fn resample_stereo(audio: &DecodedAudio, target_sample_rate: u32) -> DecodedAudio {
    if target_sample_rate == 0
        || audio.sample_rate == 0
        || audio.sample_rate == target_sample_rate
    {
        return audio.clone();
    }

    let in_len = audio.len();
    if in_len == 0 {
        return DecodedAudio {
            sample_rate: target_sample_rate,
            left: Vec::new(),
            right: Vec::new(),
        };
    }

    let ratio = f64::from(target_sample_rate) / f64::from(audio.sample_rate);
    let out_len = ((in_len as f64) * ratio).round().max(1.0) as usize;
    let step = f64::from(audio.sample_rate) / f64::from(target_sample_rate);

    // Anti-aliasing cutoff (normalized to Nyquist = 1.0 of the input rate).
    let cutoff = ratio.min(1.0) * 0.94;

    // 16-tap Blackman-windowed polyphase sinc table (256 fractional phases).
    const HALF_TAPS: usize = 8;
    const TAPS: usize = HALF_TAPS * 2;
    const NUM_PHASES: usize = 256;

    let mut table = vec![0.0_f32; (NUM_PHASES + 1) * TAPS];
    for p in 0..=NUM_PHASES {
        let frac = (p as f64) / (NUM_PHASES as f64);
        let row_offset = p * TAPS;
        let mut sum = 0.0_f64;

        for k in 0..TAPS {
            let tap_pos = (k as isize - HALF_TAPS as isize + 1) as f64;
            let x = tap_pos - frac;
            // Normalized position in [-1, 1] across the window span.
            let win_arg = (x + HALF_TAPS as f64) / (TAPS as f64);
            let w = if (0.0..=1.0).contains(&win_arg) {
                0.42 - 0.5 * (2.0 * PI * win_arg).cos() + 0.08 * (4.0 * PI * win_arg).cos()
            } else {
                0.0
            };
            let sx = PI * cutoff * x;
            let sinc = if sx.abs() < 1e-12 {
                cutoff
            } else {
                cutoff * sx.sin() / sx
            };
            let coeff = sinc * w;
            table[row_offset + k] = coeff as f32;
            sum += coeff;
        }

        if sum.abs() > 1e-12 {
            let inv = (1.0 / sum) as f32;
            for k in 0..TAPS {
                table[row_offset + k] *= inv;
            }
        }
    }

    let mut out_l = Vec::with_capacity(out_len);
    let mut out_r = Vec::with_capacity(out_len);
    let max_idx = (in_len - 1) as isize;

    for i in 0..out_len {
        let src_pos = (i as f64) * step;
        let base_idx = src_pos.floor() as isize;
        let frac = src_pos - (base_idx as f64);

        let phase_f = frac * (NUM_PHASES as f64);
        let phase_i = (phase_f.floor() as usize).min(NUM_PHASES - 1);
        let phase_t = (phase_f - phase_i as f64) as f32;

        let row0 = &table[phase_i * TAPS..(phase_i + 1) * TAPS];
        let row1 = &table[(phase_i + 1) * TAPS..(phase_i + 2) * TAPS];

        let mut acc_l = 0.0_f32;
        let mut acc_r = 0.0_f32;

        for k in 0..TAPS {
            let sample_idx = (base_idx + k as isize - HALF_TAPS as isize + 1)
                .clamp(0, max_idx) as usize;
            let coeff = row0[k] + (row1[k] - row0[k]) * phase_t;
            acc_l += audio.left[sample_idx] * coeff;
            acc_r += audio.right[sample_idx] * coeff;
        }

        out_l.push(acc_l);
        out_r.push(acc_r);
    }

    DecodedAudio {
        sample_rate: target_sample_rate,
        left: out_l,
        right: out_r,
    }
}

/// Compute a normalized `[0.0, 1.0]` peak waveform envelope for Virgo's Arrangement &
/// Vocal Studio UI displays.
#[must_use]
pub fn compute_waveform_peaks(left: &[f32], right: &[f32], num_bins: usize) -> Vec<f32> {
    let n = left.len().min(right.len());
    if n == 0 || num_bins == 0 {
        return Vec::new();
    }

    let out_bins = num_bins.min(n);
    let mut peaks = Vec::with_capacity(out_bins);
    let mut global_max = 0.0_f32;

    for b in 0..out_bins {
        let start = (b * n) / out_bins;
        let end = (((b + 1) * n) / out_bins).max(start + 1).min(n);
        let mut bin_peak = 0.0_f32;
        for i in start..end {
            let l = sanitize_f32(left[i]).abs();
            let r = sanitize_f32(right[i]).abs();
            let mag = l.max(r);
            if mag > bin_peak {
                bin_peak = mag;
            }
        }
        if bin_peak > global_max {
            global_max = bin_peak;
        }
        peaks.push(bin_peak);
    }

    if global_max > 1.0 {
        let inv = 1.0 / global_max;
        for p in &mut peaks {
            *p = (*p * inv).clamp(0.0, 1.0);
        }
    } else {
        for p in &mut peaks {
            *p = p.clamp(0.0, 1.0);
        }
    }

    peaks
}

/// Decode uploaded base64 audio bytes (any format supported by `decode_audio_bytes`),
/// optionally resample to `target_sr` (if non-zero), write a clean 24-bit stereo WAV
/// into `project_dir/assets/audio/`, and return its metadata + 240-bin waveform peaks.
pub fn import_audio_bytes_to_project(
    project_dir: &Path,
    bytes_b64: &str,
    filename: &str,
    target_sr: u32,
) -> Result<ImportedAudioAsset, MediaError> {
    let trimmed = bytes_b64.trim();
    if trimmed.is_empty() {
        return Err(MediaError::InvalidInput(
            "Uploaded audio base64 payload is empty".into(),
        ));
    }

    // Support optional RFC 2397 `data:audio/...;base64,...` prefix.
    let raw_b64 = if trimmed.starts_with("data:") {
        trimmed
            .split_once(',')
            .map(|(_, payload)| payload)
            .unwrap_or(trimmed)
    } else {
        trimmed
    };

    // Strip embedded ASCII whitespace/newlines before decoding.
    let compact: String = raw_b64
        .chars()
        .filter(|c| !c.is_ascii_whitespace())
        .collect();

    let raw_bytes = BASE64_STANDARD
        .decode(&compact)
        .or_else(|_| STANDARD_NO_PAD.decode(&compact))?;

    let hint_ext = Path::new(filename)
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase);

    let decoded = decode_audio_bytes(&raw_bytes, hint_ext.as_deref())?;
    let audio = if target_sr > 0 && decoded.sample_rate != target_sr {
        resample_stereo(&decoded, target_sr)
    } else {
        decoded
    };

    // Strip directory traversal components and sanitize stem.
    let base_stem = Path::new(filename)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("audio");
    let safe_stem = sanitize_asset_stem(base_stem);
    let uid_raw = Uuid::new_v4().simple().to_string();
    let uid_short = uid_raw.get(..8).unwrap_or("00000000");
    let out_name = format!("{safe_stem}_{uid_short}.wav");

    let audio_dir = project_dir.join("assets").join("audio");
    fs::create_dir_all(&audio_dir)?;
    let abs_path = audio_dir.join(&out_name);

    write_wav(
        &abs_path,
        &audio.left,
        &audio.right,
        audio.sample_rate,
        WavBitDepth::Pcm24,
    )?;

    let waveform_peaks = compute_waveform_peaks(&audio.left, &audio.right, 240);
    let duration_sec = audio.duration_sec();
    let num_frames = audio.len();

    Ok(ImportedAudioAsset {
        relative_path: format!("assets/audio/{out_name}"),
        absolute_path: abs_path,
        sample_rate: audio.sample_rate,
        duration_sec,
        num_frames,
        waveform_peaks,
    })
}

fn sanitize_asset_stem(stem: &str) -> String {
    let cleaned: String = stem
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('_');
    if trimmed.is_empty() {
        "audio".to_string()
    } else {
        trimmed.chars().take(64).collect()
    }
}
