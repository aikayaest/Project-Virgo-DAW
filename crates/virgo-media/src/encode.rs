//! Pure-Rust audio encoding (WAV 16/24/32f via `hound`, FLAC 16/24-bit via `flacenc`,
//! CBR MP3 up to 320 kbps via `rusty_mp3`) and soft-knee brickwall ceiling limiting.

use std::fs::{self, File};
use std::io::BufWriter;
use std::path::Path;

use flacenc::bitsink::ByteSink;
use flacenc::component::BitRepr;
use flacenc::error::Verify;
use rusty_mp3::{Mp3Encoder, Mp3EncoderConfig};
use serde::{Deserialize, Serialize};

use crate::decode::{DecodedAudio, resample_stereo};
use crate::error::MediaError;

/// Supported WAV sample formats / bit depths.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum WavBitDepth {
    /// 16-bit signed linear PCM (`PCM_16`).
    Pcm16,
    /// 24-bit signed linear PCM (`PCM_24`).
    Pcm24,
    /// 32-bit IEEE 754 floating-point PCM (`FLOAT`).
    Float32,
}

/// Write planar stereo `f32` audio (`[-1.0, 1.0]`) to a WAV file on disk.
pub fn write_wav(
    path: &Path,
    left: &[f32],
    right: &[f32],
    sample_rate: u32,
    depth: WavBitDepth,
) -> Result<(), MediaError> {
    validate_stereo_args(left, right, sample_rate)?;
    ensure_parent_dir(path)?;

    let (bits_per_sample, sample_format) = match depth {
        WavBitDepth::Pcm16 => (16, hound::SampleFormat::Int),
        WavBitDepth::Pcm24 => (24, hound::SampleFormat::Int),
        WavBitDepth::Float32 => (32, hound::SampleFormat::Float),
    };

    let spec = hound::WavSpec {
        channels: 2,
        sample_rate,
        bits_per_sample,
        sample_format,
    };

    let file = File::create(path)?;
    let buffered = BufWriter::with_capacity(256 * 1024, file);
    let mut writer =
        hound::WavWriter::new(buffered, spec).map_err(|e| MediaError::Encode(e.to_string()))?;

    match depth {
        WavBitDepth::Pcm16 => {
            for (&l, &r) in left.iter().zip(right.iter()) {
                writer
                    .write_sample(f32_to_i16(l))
                    .map_err(|e| MediaError::Encode(e.to_string()))?;
                writer
                    .write_sample(f32_to_i16(r))
                    .map_err(|e| MediaError::Encode(e.to_string()))?;
            }
        }
        WavBitDepth::Pcm24 => {
            for (&l, &r) in left.iter().zip(right.iter()) {
                writer
                    .write_sample(f32_to_i24(l))
                    .map_err(|e| MediaError::Encode(e.to_string()))?;
                writer
                    .write_sample(f32_to_i24(r))
                    .map_err(|e| MediaError::Encode(e.to_string()))?;
            }
        }
        WavBitDepth::Float32 => {
            for (&l, &r) in left.iter().zip(right.iter()) {
                writer
                    .write_sample(sanitize_sample(l))
                    .map_err(|e| MediaError::Encode(e.to_string()))?;
                writer
                    .write_sample(sanitize_sample(r))
                    .map_err(|e| MediaError::Encode(e.to_string()))?;
            }
        }
    }

    writer
        .finalize()
        .map_err(|e| MediaError::Encode(e.to_string()))?;
    Ok(())
}

/// Encode planar stereo `f32` audio into a 16-bit or 24-bit lossless FLAC bitstream in memory.
pub fn encode_flac_bytes(
    left: &[f32],
    right: &[f32],
    sample_rate: u32,
    bits_per_sample: u8,
) -> Result<Vec<u8>, MediaError> {
    validate_stereo_args(left, right, sample_rate)?;
    if left.is_empty() {
        return Err(MediaError::InvalidInput(
            "Cannot encode empty audio buffer to FLAC".into(),
        ));
    }
    if bits_per_sample != 16 && bits_per_sample != 24 {
        return Err(MediaError::UnsupportedFormat(format!(
            "FLAC bits_per_sample must be 16 or 24, got {bits_per_sample}"
        )));
    }

    let mut interleaved = Vec::with_capacity(left.len() * 2);
    if bits_per_sample == 16 {
        for (&l, &r) in left.iter().zip(right.iter()) {
            interleaved.push(i32::from(f32_to_i16(l)));
            interleaved.push(i32::from(f32_to_i16(r)));
        }
    } else {
        for (&l, &r) in left.iter().zip(right.iter()) {
            interleaved.push(f32_to_i24(l));
            interleaved.push(f32_to_i24(r));
        }
    }

    let config = flacenc::config::Encoder::default()
        .into_verified()
        .map_err(|(_, err)| MediaError::Encode(format!("FLAC encoder config error: {err:?}")))?;

    let source = flacenc::source::MemSource::from_samples(
        &interleaved,
        2,
        usize::from(bits_per_sample),
        sample_rate as usize,
    );

    let mut flac_stream = flacenc::encode_with_fixed_block_size(&config, source, config.block_size)
        .map_err(|err| MediaError::Encode(format!("FLAC encoding failed: {err:?}")))?;

    // RFC 9639 §8.2: fixed-blocksize streams MUST keep `min_block_size == max_block_size`
    // in STREAMINFO even when the final frame is shorter; `flacenc 0.5.1` shrinks
    // `min_block_size` on partial tail frames, which strict decoders like Symphonia 0.6 reject.
    flac_stream
        .stream_info_mut()
        .set_block_sizes(config.block_size, config.block_size)
        .map_err(|err| MediaError::Encode(format!("FLAC StreamInfo block size error: {err:?}")))?;

    let mut sink = ByteSink::new();
    flac_stream
        .write(&mut sink)
        .map_err(|err| MediaError::Encode(format!("FLAC bitstream serialization failed: {err:?}")))?;

    Ok(sink.as_slice().to_vec())
}

/// Write planar stereo `f32` audio as a 16-bit or 24-bit lossless FLAC file on disk.
pub fn write_flac(
    path: &Path,
    left: &[f32],
    right: &[f32],
    sample_rate: u32,
    bits_per_sample: u8,
) -> Result<(), MediaError> {
    let bytes = encode_flac_bytes(left, right, sample_rate, bits_per_sample)?;
    ensure_parent_dir(path)?;
    fs::write(path, bytes)?;
    Ok(())
}

/// Encode planar stereo `f32` audio into a CBR stereo MP3 bitstream in memory via `rusty_mp3`.
///
/// If `sample_rate` is outside the 9 MPEG Layer III rates (e.g. 96 kHz), audio is
/// transparently resampled to 48 kHz (or 44.1 kHz for multiples of 44.1 kHz) before encoding.
pub fn encode_mp3_bytes(
    left: &[f32],
    right: &[f32],
    sample_rate: u32,
    bitrate_kbps: u32,
) -> Result<Vec<u8>, MediaError> {
    validate_stereo_args(left, right, sample_rate)?;
    if left.is_empty() {
        return Err(MediaError::InvalidInput(
            "Cannot encode empty audio buffer to MP3".into(),
        ));
    }

    let eff_bitrate = if bitrate_kbps == 0 { 320 } else { bitrate_kbps };

    let resampled_storage;
    let (enc_left, enc_right, enc_sr) = if is_mpeg_sample_rate(sample_rate) {
        (left, right, sample_rate)
    } else {
        let target_sr = if sample_rate.is_multiple_of(44_100) {
            44_100
        } else {
            48_000
        };
        let src = DecodedAudio::new(sample_rate, left.to_vec(), right.to_vec());
        resampled_storage = resample_stereo(&src, target_sr);
        (
            resampled_storage.left.as_slice(),
            resampled_storage.right.as_slice(),
            resampled_storage.sample_rate,
        )
    };

    let mut interleaved = Vec::with_capacity(enc_left.len() * 2);
    for (&l, &r) in enc_left.iter().zip(enc_right.iter()) {
        interleaved.push(sanitize_sample(l).clamp(-1.0, 1.0));
        interleaved.push(sanitize_sample(r).clamp(-1.0, 1.0));
    }

    let mut encoder = Mp3Encoder::new(Mp3EncoderConfig {
        bitrate_kbps: eff_bitrate,
        vbr_quality: None,
    });

    encoder
        .push_pcm_f32(&interleaved, 2, enc_sr)
        .map_err(|e| MediaError::Encode(format!("MP3 encoder push failed: {e}")))?;

    // Call `finish()` before draining so the leading LAME Info/Xing tag frame is finalized
    // in-place for gapless playback and accurate seeking.
    encoder.finish();

    let mut out = Vec::with_capacity(interleaved.len() / 2);
    loop {
        match encoder.next_packet() {
            Ok(packet) => out.extend_from_slice(&packet),
            Err(rusty_mp3::Error::Eof | rusty_mp3::Error::Again) => break,
            Err(err) => {
                return Err(MediaError::Encode(format!(
                    "MP3 encoder packet drain failed: {err}"
                )));
            }
        }
    }

    if out.is_empty() {
        return Err(MediaError::Encode(
            "MP3 encoder produced zero bytes".into(),
        ));
    }

    Ok(out)
}

/// Write planar stereo `f32` audio to a CBR stereo MP3 file on disk (e.g. 320 kbps).
pub fn write_mp3(
    path: &Path,
    left: &[f32],
    right: &[f32],
    sample_rate: u32,
    bitrate_kbps: u32,
) -> Result<(), MediaError> {
    let bytes = encode_mp3_bytes(left, right, sample_rate, bitrate_kbps)?;
    ensure_parent_dir(path)?;
    fs::write(path, bytes)?;
    Ok(())
}

/// Apply gain in dB followed by a stereo-linked, C1-continuous soft-knee brickwall
/// ceiling limiter in place.
///
/// Signals below `0.85 * ceiling_linear` pass through transparently with exact linear gain;
/// louder peaks are smoothly compressed via a hyperbolic soft knee and strictly bounded
/// to `[-ceiling_linear, ceiling_linear]`.
pub fn apply_gain_and_ceiling(
    left: &mut [f32],
    right: &mut [f32],
    gain_db: f32,
    ceiling_linear: f32,
) {
    let n = left.len().min(right.len());
    if n == 0 {
        return;
    }

    let gain = if gain_db.is_finite() {
        10.0_f32.powf(gain_db / 20.0)
    } else {
        1.0
    };
    let ceiling = if ceiling_linear.is_finite() {
        ceiling_linear.clamp(1e-4, 1.0)
    } else {
        0.995
    };

    let knee_start = ceiling * 0.85;
    let headroom = (ceiling - knee_start).max(1e-5);
    // Smooth release coefficient (~30 ms at 44.1 kHz).
    const RELEASE_COEFF: f32 = 0.9992;

    let mut env = 0.0_f32;

    for i in 0..n {
        let l_in = sanitize_sample(left[i]) * gain;
        let r_in = sanitize_sample(right[i]) * gain;

        let peak = l_in.abs().max(r_in.abs());
        if peak > env {
            env = peak;
        } else {
            env = peak + RELEASE_COEFF * (env - peak);
        }

        let gr = if env <= knee_start || env <= 1e-9 {
            1.0
        } else {
            let over = env - knee_start;
            let shaped = knee_start + headroom * (over / headroom).tanh();
            (shaped / env).min(1.0)
        };

        left[i] = (l_in * gr).clamp(-ceiling, ceiling);
        right[i] = (r_in * gr).clamp(-ceiling, ceiling);
    }
}

fn validate_stereo_args(left: &[f32], right: &[f32], sample_rate: u32) -> Result<(), MediaError> {
    if sample_rate == 0 {
        return Err(MediaError::InvalidInput(
            "Sample rate must be greater than zero".into(),
        ));
    }
    if left.len() != right.len() {
        return Err(MediaError::InvalidInput(format!(
            "Stereo channel length mismatch: left={} vs right={}",
            left.len(),
            right.len()
        )));
    }
    Ok(())
}

fn ensure_parent_dir(path: &Path) -> Result<(), MediaError> {
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        fs::create_dir_all(parent)?;
    }
    Ok(())
}

#[inline]
fn is_mpeg_sample_rate(sr: u32) -> bool {
    matches!(
        sr,
        8_000 | 11_025 | 12_000 | 16_000 | 22_050 | 24_000 | 32_000 | 44_100 | 48_000
    )
}

#[inline]
fn sanitize_sample(v: f32) -> f32 {
    if v.is_finite() { v } else { 0.0 }
}

#[inline]
fn f32_to_i16(s: f32) -> i16 {
    let clamped = sanitize_sample(s).clamp(-1.0, 1.0);
    (f64::from(clamped) * 32_767.0)
        .round()
        .clamp(-32_768.0, 32_767.0) as i16
}

#[inline]
fn f32_to_i24(s: f32) -> i32 {
    let clamped = sanitize_sample(s).clamp(-1.0, 1.0);
    (f64::from(clamped) * 8_388_607.0)
        .round()
        .clamp(-8_388_608.0, 8_388_607.0) as i32
}
