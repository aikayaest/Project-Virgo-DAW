//! Latency-compensated 32-bit float disk-streaming audio recorder.
//!
//! Captures live microphone / line-in audio via `cpal` (WASAPI capture on Windows) into a
//! wait-free `rtrb::RingBuffer<f32>` with zero allocations on the capture callback, while a
//! dedicated background writer thread trims `latency_compensation_samples` stereo frames from
//! the head and streams 24-bit stereo WAV audio directly to disk via `hound`.

use crate::error::{EngineError, EngineResult};
use crate::meters::MeterBank;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, Sample, SampleFormat, SizedSample};
use hound::{WavSpec, WavWriter};
use rtrb::{Consumer, Producer, RingBuffer};
use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io::BufWriter;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::thread::JoinHandle;
use std::time::Duration;

/// Summary metadata returned when an audio recording finishes and the WAV file is finalized.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RecordingResult {
    pub wav_path: PathBuf,
    pub sample_rate: u32,
    pub duration_sec: f64,
    pub peak_db: f32,
    pub frames_written: u64,
}

/// Convert a normalized `f32` audio sample (`[-1.0, 1.0]`) to a signed 24-bit integer sample
/// strictly within `[-8_388_608, 8_388_607]` for `hound` 24-bit PCM WAV encoding.
#[inline]
fn f32_to_i24(sample: f32) -> i32 {
    let clamped = if sample.is_finite() {
        sample.clamp(-1.0, 1.0)
    } else {
        0.0
    };
    (f64::from(clamped) * 8_388_607.0)
        .round()
        .clamp(-8_388_608.0, 8_388_607.0) as i32
}

struct DiskWriterHandle {
    stop_flag: Arc<AtomicBool>,
    join_handle: Option<JoinHandle<EngineResult<RecordingResult>>>,
}

impl DiskWriterHandle {
    fn finish(mut self) -> EngineResult<RecordingResult> {
        self.stop_flag.store(true, Ordering::Release);
        let Some(handle) = self.join_handle.take() else {
            return Err(EngineError::Recorder(
                "disk writer thread already joined".to_string(),
            ));
        };
        match handle.join() {
            Ok(res) => res,
            Err(_) => Err(EngineError::Recorder(
                "disk writer thread terminated unexpectedly".to_string(),
            )),
        }
    }
}

impl Drop for DiskWriterHandle {
    fn drop(&mut self) {
        self.stop_flag.store(true, Ordering::Release);
        if let Some(handle) = self.join_handle.take() {
            let _ = handle.join();
        }
    }
}

fn spawn_wav_disk_writer(
    wav_path: PathBuf,
    sample_rate: u32,
    latency_compensation_frames: usize,
    ring_capacity_samples: usize,
) -> EngineResult<(Producer<f32>, DiskWriterHandle)> {
    let sr = sample_rate.max(1);

    if let Some(parent) = wav_path.parent()
        && !parent.as_os_str().is_empty()
    {
        std::fs::create_dir_all(parent)?;
    }

    let spec = WavSpec {
        channels: 2,
        sample_rate: sr,
        bits_per_sample: 24,
        sample_format: hound::SampleFormat::Int,
    };
    let writer = WavWriter::create(&wav_path, spec)?;

    let capacity = ring_capacity_samples.max(16_384);
    let (producer, consumer) = RingBuffer::<f32>::new(capacity);
    let stop_flag = Arc::new(AtomicBool::new(false));
    let stop_flag_thread = Arc::clone(&stop_flag);

    let join_handle = std::thread::Builder::new()
        .name("virgo-disk-recorder".to_string())
        .spawn(move || {
            run_disk_writer_loop(
                consumer,
                writer,
                wav_path,
                sr,
                latency_compensation_frames,
                stop_flag_thread,
            )
        })
        .map_err(|e| EngineError::Recorder(format!("Failed to spawn disk writer thread: {e}")))?;

    Ok((
        producer,
        DiskWriterHandle {
            stop_flag,
            join_handle: Some(join_handle),
        },
    ))
}

fn run_disk_writer_loop(
    mut consumer: Consumer<f32>,
    mut writer: WavWriter<BufWriter<File>>,
    wav_path: PathBuf,
    sample_rate: u32,
    latency_compensation_frames: usize,
    stop_flag: Arc<AtomicBool>,
) -> EngineResult<RecordingResult> {
    let mut scratch = vec![0.0_f32; 4096];
    // Trim frame-aligned stereo interleaved samples (2 samples per stereo frame) from head.
    let mut samples_to_trim = latency_compensation_frames.saturating_mul(2);
    let mut pending_left: Option<f32> = None;
    let mut frames_written: u64 = 0;
    let mut peak_linear: f32 = 0.0;

    loop {
        let (popped, _) = consumer.pop_partial_slice(&mut scratch);
        if popped.is_empty() {
            if stop_flag.load(Ordering::Acquire) && consumer.is_empty() {
                break;
            }
            std::thread::sleep(Duration::from_millis(4));
            continue;
        }

        let slice = if samples_to_trim > 0 {
            let skip = samples_to_trim.min(popped.len());
            samples_to_trim -= skip;
            &popped[skip..]
        } else {
            popped
        };

        for &raw in slice {
            let clean = if raw.is_finite() {
                raw.clamp(-1.0, 1.0)
            } else {
                0.0
            };

            if let Some(left) = pending_left.take() {
                let right = clean;
                peak_linear = peak_linear.max(left.abs()).max(right.abs());
                writer.write_sample(f32_to_i24(left))?;
                writer.write_sample(f32_to_i24(right))?;
                frames_written = frames_written.saturating_add(1);
            } else {
                pending_left = Some(clean);
            }
        }
    }

    writer.finalize()?;

    let duration_sec = (frames_written as f64) / f64::from(sample_rate.max(1));
    let peak_db = if peak_linear > 1e-9 {
        20.0 * peak_linear.log10()
    } else {
        -120.0
    };

    Ok(RecordingResult {
        wav_path,
        sample_rate,
        duration_sec,
        peak_db,
        frames_written,
    })
}

/// Offline disk-streaming recorder session using the exact same lock-free `rtrb` ring,
/// head latency trimmer, and 24-bit stereo WAV writer thread as live capture.
pub struct OfflineRecorderSession {
    producer: Producer<f32>,
    writer_handle: DiskWriterHandle,
}

impl OfflineRecorderSession {
    /// Start an offline disk-streaming stereo WAV writer trimming `latency_compensation_samples`
    /// stereo frames from the head of the stream.
    pub fn start(
        wav_path: impl AsRef<Path>,
        sample_rate: u32,
        latency_compensation_samples: usize,
    ) -> EngineResult<Self> {
        let ring_samples = (sample_rate.max(1) as usize).saturating_mul(2).max(65_536);
        let (producer, writer_handle) = spawn_wav_disk_writer(
            wav_path.as_ref().to_path_buf(),
            sample_rate,
            latency_compensation_samples,
            ring_samples,
        )?;
        Ok(Self {
            producer,
            writer_handle,
        })
    }

    /// Push interleaved stereo `f32` samples (`[L0, R0, L1, R1, ...]`) into the wait-free ring.
    ///
    /// Waits briefly if the ring is momentarily full so offline callers never drop frames.
    pub fn push_interleaved(&mut self, mut interleaved_stereo: &[f32]) -> usize {
        let mut total_pushed = 0usize;
        while !interleaved_stereo.is_empty() {
            let (pushed, remainder) = self.producer.push_partial_slice(interleaved_stereo);
            total_pushed += pushed.len();
            interleaved_stereo = remainder;
            if !interleaved_stereo.is_empty() {
                if self.producer.is_abandoned() {
                    break;
                }
                std::thread::sleep(Duration::from_millis(1));
            }
        }
        total_pushed
    }

    /// Push separate left and right channel slices into the wait-free ring as stereo pairs.
    pub fn push_stereo(&mut self, left: &[f32], right: &[f32]) -> usize {
        let frames = left.len().min(right.len());
        let mut temp = [0.0_f32; 512];
        let mut offset = 0usize;
        let mut total_frames = 0usize;
        while offset < frames {
            let chunk_frames = (frames - offset).min(temp.len() / 2);
            for i in 0..chunk_frames {
                temp[i * 2] = left[offset + i];
                temp[i * 2 + 1] = right[offset + i];
            }
            let samples = chunk_frames * 2;
            let pushed = self.push_interleaved(&temp[..samples]);
            total_frames += pushed / 2;
            offset += chunk_frames;
        }
        total_frames
    }

    /// Signal completion, drain all queued samples to disk, finalize the 24-bit stereo WAV, and
    /// return [`RecordingResult`].
    pub fn finish(self) -> EngineResult<RecordingResult> {
        drop(self.producer);
        self.writer_handle.finish()
    }
}

struct ActiveCaptureSession {
    input_stream: Option<cpal::Stream>,
    writer_handle: Option<DiskWriterHandle>,
    dropped_samples: Arc<AtomicU64>,
}

/// Live latency-compensated microphone / line-in disk-streaming audio recorder.
pub struct AudioRecorder {
    active: Option<ActiveCaptureSession>,
}

impl Default for AudioRecorder {
    fn default() -> Self {
        Self::new()
    }
}

impl AudioRecorder {
    /// Create an idle [`AudioRecorder`].
    #[must_use]
    pub const fn new() -> Self {
        Self { active: None }
    }

    /// Returns `true` if a live recording session is currently active.
    #[must_use]
    pub fn is_recording(&self) -> bool {
        self.active.is_some()
    }

    /// Total interleaved float samples dropped due to ring overflow during the active recording.
    #[must_use]
    pub fn dropped_samples(&self) -> u64 {
        self.active
            .as_ref()
            .map_or(0, |s| s.dropped_samples.load(Ordering::Relaxed))
    }

    /// Start capturing live audio from `input_device_id` (or host default input) into `dest_wav`
    /// as a 24-bit stereo WAV file, trimming `latency_ms` from the head of the recording.
    ///
    /// When `record_gate` is `Some(meters)`, incoming samples are only streamed once
    /// `meters.is_recording()` becomes `true` (automatically waiting out any count-in bars).
    ///
    /// Returns the actual capture sample rate in Hz.
    pub fn start_capture(
        &mut self,
        dest_wav: impl AsRef<Path>,
        input_device_id: Option<&str>,
        preferred_sample_rate: Option<u32>,
        latency_ms: f64,
        record_gate: Option<Arc<MeterBank>>,
    ) -> EngineResult<u32> {
        if self.active.is_some() {
            return Err(EngineError::Recorder(
                "Audio recording is already in progress".to_string(),
            ));
        }

        let host = cpal::default_host();
        let device = find_cpal_input_device(&host, input_device_id)
            .ok_or(EngineError::NoInputDevice)?;

        let default_cfg = device
            .default_input_config()
            .map_err(|e| EngineError::Device(format!("cpal default_input_config failed: {e}")))?;

        let mut stream_cfg = default_cfg.config();
        let mut sample_format = default_cfg.sample_format();

        if let Some(pref_sr) = preferred_sample_rate
            && pref_sr >= 8_000
            && let Ok(mut ranges) = device.supported_input_configs()
            && let Some(matched) = ranges.find(|r| {
                r.contains_rate(pref_sr)
                    && matches!(
                        r.sample_format(),
                        SampleFormat::F32 | SampleFormat::I16 | SampleFormat::U16 | SampleFormat::I32
                    )
            })
        {
            stream_cfg.channels = matched.channels();
            stream_cfg.sample_rate = pref_sr;
            sample_format = matched.sample_format();
        }

        let capture_sr = stream_cfg.sample_rate.max(1);
        let channels = usize::from(stream_cfg.channels.max(1));

        let valid_latency_ms = if latency_ms.is_finite() {
            latency_ms.max(0.0)
        } else {
            0.0
        };
        let latency_compensation_frames =
            ((valid_latency_ms / 1000.0) * f64::from(capture_sr)).round() as usize;

        // 4 seconds of stereo float ring capacity absorbs disk spikes without callback drops.
        let ring_capacity = (capture_sr as usize).saturating_mul(2).saturating_mul(4);
        let (producer, writer_handle) = spawn_wav_disk_writer(
            dest_wav.as_ref().to_path_buf(),
            capture_sr,
            latency_compensation_frames,
            ring_capacity,
        )?;

        let dropped_samples = Arc::new(AtomicU64::new(0));
        let dropped_cb = Arc::clone(&dropped_samples);

        let stream = match sample_format {
            SampleFormat::F32 => {
                build_capture_stream::<f32>(&device, stream_cfg, channels, producer, record_gate, dropped_cb)?
            }
            SampleFormat::I16 => {
                build_capture_stream::<i16>(&device, stream_cfg, channels, producer, record_gate, dropped_cb)?
            }
            SampleFormat::U16 => {
                build_capture_stream::<u16>(&device, stream_cfg, channels, producer, record_gate, dropped_cb)?
            }
            SampleFormat::I32 => {
                build_capture_stream::<i32>(&device, stream_cfg, channels, producer, record_gate, dropped_cb)?
            }
            other => {
                return Err(EngineError::Recorder(format!(
                    "Unsupported input sample format: {other}"
                )));
            }
        };

        stream
            .play()
            .map_err(|e| EngineError::Recorder(format!("Failed to start capture stream: {e}")))?;

        self.active = Some(ActiveCaptureSession {
            input_stream: Some(stream),
            writer_handle: Some(writer_handle),
            dropped_samples,
        });

        Ok(capture_sr)
    }

    /// Stop the active capture stream, flush remaining ring samples, finalize the 24-bit stereo
    /// WAV file, and return [`RecordingResult`].
    pub fn stop_capture(&mut self) -> EngineResult<RecordingResult> {
        let mut session = self
            .active
            .take()
            .ok_or_else(|| EngineError::Recorder("No active audio recording".to_string()))?;

        // Drop the cpal capture stream first so no more callbacks push to the ring buffer.
        drop(session.input_stream.take());

        let writer = session.writer_handle.take().ok_or_else(|| {
            EngineError::Recorder("Disk writer handle already consumed".to_string())
        })?;
        writer.finish()
    }
}

impl Drop for AudioRecorder {
    fn drop(&mut self) {
        if let Some(mut session) = self.active.take() {
            drop(session.input_stream.take());
            if let Some(writer) = session.writer_handle.take() {
                let _ = writer.finish();
            }
        }
    }
}

fn find_cpal_input_device(host: &cpal::Host, requested_id: Option<&str>) -> Option<cpal::Device> {
    if let Some(req) = requested_id
        && let Ok(inputs) = host.input_devices()
    {
        for dev in inputs {
            let matches_id = dev
                .id()
                .ok()
                .is_some_and(|id| id.id() == req || id.to_string() == req);
            if matches_id || dev.to_string() == req {
                return Some(dev);
            }
        }
    }
    host.default_input_device()
}

fn build_capture_stream<T>(
    device: &cpal::Device,
    config: cpal::StreamConfig,
    channels: usize,
    mut producer: Producer<f32>,
    record_gate: Option<Arc<MeterBank>>,
    dropped_samples: Arc<AtomicU64>,
) -> EngineResult<cpal::Stream>
where
    T: SizedSample,
    f32: FromSample<T>,
{
    device
        .build_input_stream(
            config,
            move |data: &[T], _: &cpal::InputCallbackInfo| {
                if let Some(ref gate) = record_gate
                    && !gate.is_recording()
                {
                    return;
                }

                // Fixed stack buffer — ZERO heap allocations on the capture audio callback.
                let mut stereo_buf = [0.0_f32; 512];
                let total_frames = data.len() / channels;
                let mut frame_idx = 0usize;

                while frame_idx < total_frames {
                    let chunk_frames = (total_frames - frame_idx).min(stereo_buf.len() / 2);
                    for i in 0..chunk_frames {
                        let base = (frame_idx + i) * channels;
                        let left = f32::from_sample(data[base]);
                        let right = if channels >= 2 {
                            f32::from_sample(data[base + 1])
                        } else {
                            left
                        };
                        stereo_buf[i * 2] = left;
                        stereo_buf[i * 2 + 1] = right;
                    }
                    let count = chunk_frames * 2;
                    let (_pushed, remainder) = producer.push_partial_slice(&stereo_buf[..count]);
                    if !remainder.is_empty() {
                        dropped_samples.fetch_add(remainder.len() as u64, Ordering::Relaxed);
                    }
                    frame_idx += chunk_frames;
                }
            },
            move |_err| {},
            None,
        )
        .map_err(|e| EngineError::Recorder(format!("Failed to build capture stream: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f32::consts::TAU;
    use tempfile::tempdir;

    #[test]
    fn offline_disk_recorder_writes_24bit_stereo_wav_with_exact_latency_trim()
    -> Result<(), Box<dyn std::error::Error>> {
        let tmp = tempdir()?;
        let wav_path = tmp
            .path()
            .join("assets")
            .join("audio")
            .join("rec_test_take.wav");

        let sample_rate = 48_000u32;
        let latency_trim_frames = 480usize; // 10 ms @ 48 kHz
        let signal_frames = 4_800usize; // 100 ms @ 48 kHz

        let mut session = OfflineRecorderSession::start(&wav_path, sample_rate, latency_trim_frames)?;

        // Prefix: 480 frames of marker amplitude 0.1 that must be completely trimmed away.
        let prefix_l = vec![0.1_f32; latency_trim_frames];
        let prefix_r = vec![-0.1_f32; latency_trim_frames];
        assert_eq!(session.push_stereo(&prefix_l, &prefix_r), latency_trim_frames);

        // Actual signal: 4800 frames of 440 Hz sine (L peak 0.5, R peak 0.25).
        let mut sig_l = Vec::with_capacity(signal_frames);
        let mut sig_r = Vec::with_capacity(signal_frames);
        for i in 0..signal_frames {
            let phase = TAU * 440.0 * (i as f32) / (sample_rate as f32);
            // Offset phase slightly at i=0 so first sample is non-zero and distinct from prefix.
            sig_l.push(0.5 * (phase + 0.5).sin());
            sig_r.push(0.25 * (phase + 0.5).cos());
        }

        // Push in realistic 256-frame audio chunks to exercise multi-chunk ring streaming.
        let mut offset = 0usize;
        while offset < signal_frames {
            let end = (offset + 256).min(signal_frames);
            session.push_stereo(&sig_l[offset..end], &sig_r[offset..end]);
            offset = end;
        }

        let result = session.finish()?;
        assert_eq!(result.wav_path, wav_path);
        assert_eq!(result.sample_rate, sample_rate);
        assert_eq!(result.frames_written, signal_frames as u64);
        assert!((result.duration_sec - 0.1).abs() < 1e-6);
        let expected_peak_db = 20.0 * 0.5_f32.log10(); // ~ -6.02 dBFS
        assert!(
            (result.peak_db - expected_peak_db).abs() < 0.15,
            "expected peak_db ~ {expected_peak_db}, got {}",
            result.peak_db
        );

        // Re-read the finalized WAV via hound to verify header, bit depth, frame count & trim alignment.
        let mut reader = hound::WavReader::open(&wav_path)?;
        let spec = reader.spec();
        assert_eq!(spec.channels, 2);
        assert_eq!(spec.sample_rate, sample_rate);
        assert_eq!(spec.bits_per_sample, 24);
        assert_eq!(spec.sample_format, hound::SampleFormat::Int);

        let mut samples = Vec::with_capacity(signal_frames * 2);
        for s in reader.samples::<i32>() {
            samples.push(s?);
        }
        assert_eq!(samples.len(), signal_frames * 2);

        // Verify the very first written stereo frame matches sig[0] (prefix was cleanly trimmed!).
        let decoded_l0 = (samples[0] as f32) / 8_388_607.0;
        let decoded_r0 = (samples[1] as f32) / 8_388_607.0;
        assert!(
            (decoded_l0 - sig_l[0]).abs() < 1e-4,
            "first L sample mismatch: decoded {decoded_l0} vs expected {}",
            sig_l[0]
        );
        assert!(
            (decoded_r0 - sig_r[0]).abs() < 1e-4,
            "first R sample mismatch: decoded {decoded_r0} vs expected {}",
            sig_r[0]
        );
        Ok(())
    }
}
