//! Deterministic offline music-video exporter for Virgo Studio Visualizer Mode.
//!
//! Pipeline:
//! 1. `begin_export`: renders exact master 24-bit WAV via `virgo-media`, computes per-frame
//!    RMS + low-band bass envelopes from the real stereo audio, and prepares a temp frame dir.
//! 2. `write_frame_batch`: writes batched JPEG frames (`frame_000000.jpg`, ...) into the temp dir.
//! 3. `finish_export`: invokes `ffmpeg` (with `CREATE_NO_WINDOW` on Windows) to mux the
//!    frame sequence + master WAV into H.264 + AAC `.mp4` under `<workspace>/exports/`.

use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use virgo_model::new_id;
use virgo_project::slugify_project_name;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone)]
pub struct ExportJob {
    pub id: String,
    pub temp_dir: PathBuf,
    pub wav_path: PathBuf,
    pub output_path: PathBuf,
    pub exports_dir: PathBuf,
    pub fps: u32,
}

#[derive(Default)]
pub struct VisualizerExportRegistry {
    jobs: Mutex<HashMap<String, ExportJob>>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ExportBeginResult {
    pub ok: bool,
    pub job_id: String,
    pub duration_s: f64,
    pub total_frames: u32,
    pub fps: u32,
    pub width: u32,
    pub height: u32,
    pub ffmpeg_available: bool,
    pub frame_energies: Vec<f32>,
    pub frame_bass: Vec<f32>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ExportFinishResult {
    pub ok: bool,
    pub output_path: String,
    pub exports_dir: String,
    pub size_bytes: u64,
}

pub fn is_ffmpeg_available() -> bool {
    let mut cmd = Command::new("ffmpeg");
    cmd.arg("-version");
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd.output().map(|o| o.status.success()).unwrap_or(false)
}

/// Compute per-frame overall energy (0..1) and low-passed bass energy (0..1) directly from
/// the rendered stereo master buffer so offline video matches the exact audio waveform.
pub fn compute_frame_envelopes(
    left: &[f32],
    right: &[f32],
    sample_rate: u32,
    fps: u32,
) -> (Vec<f32>, Vec<f32>) {
    let len = left.len().min(right.len());
    if len == 0 || sample_rate == 0 || fps == 0 {
        return (Vec::new(), Vec::new());
    }
    let samples_per_frame = (sample_rate as f64 / fps as f64).max(1.0);
    let total_frames = ((len as f64) / samples_per_frame).ceil() as usize;
    let mut energies = Vec::with_capacity(total_frames);
    let mut bass = Vec::with_capacity(total_frames);

    // Simple 1-pole lowpass (~160 Hz) for bass/kick extraction
    let rc = 1.0 / (2.0 * std::f32::consts::PI * 160.0);
    let dt = 1.0 / (sample_rate as f32);
    let alpha = dt / (rc + dt);
    let mut lp = 0.0_f32;

    for frame_idx in 0..total_frames {
        let start = ((frame_idx as f64) * samples_per_frame) as usize;
        let end = (((frame_idx + 1) as f64) * samples_per_frame).ceil() as usize;
        let end = end.min(len);
        if start >= end {
            energies.push(0.0);
            bass.push(0.0);
            continue;
        }
        let mut sum_sq = 0.0_f32;
        let mut bass_sq = 0.0_f32;
        let count = (end - start) as f32;
        for i in start..end {
            let mono = 0.5 * (left[i] + right[i]);
            sum_sq += mono * mono;
            lp += alpha * (mono - lp);
            bass_sq += lp * lp;
        }
        let rms = (sum_sq / count).sqrt();
        let bass_rms = (bass_sq / count).sqrt();
        // Gentle perceptual curve into 0..1
        energies.push((rms * 2.4).min(1.0));
        bass.push((bass_rms * 3.1).min(1.0));
    }
    (energies, bass)
}

pub fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let stripped = input
        .split_once(',')
        .map(|(_, b)| b)
        .unwrap_or(input)
        .trim();
    let mut out = Vec::with_capacity(stripped.len() * 3 / 4);
    let mut buf: u32 = 0;
    let mut bits: u32 = 0;
    for byte in stripped.bytes() {
        let val = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' => break,
            b' ' | b'\n' | b'\r' | b'\t' => continue,
            _ => return Err("Invalid base64 character in frame payload".to_string()),
        };
        buf = (buf << 6) | u32::from(val);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xff) as u8);
        }
    }
    Ok(out)
}

impl VisualizerExportRegistry {
    pub fn register_job(
        &self,
        workspace_root: &Path,
        filename: &str,
        fps: u32,
    ) -> Result<ExportJob, String> {
        let exports_dir = workspace_root.join("exports");
        fs::create_dir_all(&exports_dir)
            .map_err(|e| format!("Failed to create exports dir: {e}"))?;
        let job_id = new_id("visexp");
        let temp_dir = exports_dir.join(format!(".tmp_{job_id}"));
        fs::create_dir_all(&temp_dir)
            .map_err(|e| format!("Failed to create temp frame dir: {e}"))?;
        let slug = slugify_project_name(filename);
        let safe_name = if slug.is_empty() {
            "virgo-visualizer".to_string()
        } else {
            slug
        };
        let output_path = exports_dir.join(format!("{safe_name}.mp4"));
        let wav_path = temp_dir.join("master.wav");

        let job = ExportJob {
            id: job_id.clone(),
            temp_dir,
            wav_path,
            output_path,
            exports_dir,
            fps,
        };
        self.jobs
            .lock()
            .map_err(|_| "Export registry lock poisoned".to_string())?
            .insert(job_id, job.clone());
        Ok(job)
    }

    pub fn write_frame_batch(
        &self,
        job_id: &str,
        start_index: u32,
        frames_base64: &[String],
    ) -> Result<u32, String> {
        let temp_dir = {
            let guard = self
                .jobs
                .lock()
                .map_err(|_| "Export registry lock poisoned".to_string())?;
            let job = guard
                .get(job_id)
                .ok_or_else(|| format!("Unknown export job '{job_id}'"))?;
            job.temp_dir.clone()
        };
        let mut written = 0u32;
        for (offset, b64) in frames_base64.iter().enumerate() {
            let idx = start_index + offset as u32;
            let bytes = decode_base64(b64)?;
            let frame_path = temp_dir.join(format!("frame_{idx:06}.jpg"));
            fs::write(&frame_path, bytes)
                .map_err(|e| format!("Failed writing frame {idx}: {e}"))?;
            written += 1;
        }
        Ok(written)
    }

    pub fn finish_job(&self, job_id: &str) -> Result<ExportFinishResult, String> {
        let job = {
            let mut guard = self
                .jobs
                .lock()
                .map_err(|_| "Export registry lock poisoned".to_string())?;
            guard
                .remove(job_id)
                .ok_or_else(|| format!("Unknown export job '{job_id}'"))?
        };

        let frame_pattern = job.temp_dir.join("frame_%06d.jpg");
        let mut cmd = Command::new("ffmpeg");
        cmd.arg("-y")
            .arg("-framerate")
            .arg(job.fps.to_string())
            .arg("-i")
            .arg(&frame_pattern)
            .arg("-i")
            .arg(&job.wav_path)
            .arg("-c:v")
            .arg("libx264")
            .arg("-pix_fmt")
            .arg("yuv420p")
            .arg("-crf")
            .arg("18")
            .arg("-preset")
            .arg("fast")
            .arg("-c:a")
            .arg("aac")
            .arg("-b:a")
            .arg("256k")
            .arg("-shortest")
            .arg("-movflags")
            .arg("+faststart")
            .arg(&job.output_path);

        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let output = cmd.output().map_err(|e| {
            let _ = fs::remove_dir_all(&job.temp_dir);
            format!("Failed to launch ffmpeg (is ffmpeg on PATH?): {e}")
        })?;

        let _ = fs::remove_dir_all(&job.temp_dir);

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!(
                "ffmpeg encoding failed: {}",
                stderr.lines().rev().take(4).collect::<Vec<_>>().join(" | ")
            ));
        }

        let size_bytes = fs::metadata(&job.output_path)
            .map(|m| m.len())
            .unwrap_or(0);
        Ok(ExportFinishResult {
            ok: true,
            output_path: job.output_path.to_string_lossy().to_string(),
            exports_dir: job.exports_dir.to_string_lossy().to_string(),
            size_bytes,
        })
    }

    pub fn cancel_job(&self, job_id: &str) -> Result<bool, String> {
        let removed = self
            .jobs
            .lock()
            .map_err(|_| "Export registry lock poisoned".to_string())?
            .remove(job_id);
        if let Some(job) = removed {
            let _ = fs::remove_dir_all(&job.temp_dir);
            return Ok(true);
        }
        Ok(false)
    }
}
