//! Real-time audio device enumeration and output stream management.
//!
//! 100% MIT clean-room backend:
//! - Windows: Native WASAPI Exclusive (`ShareMode::Exclusive`, event-driven on a dedicated thread)
//!   with automatic graceful fallback to WASAPI Shared (`ShareMode::Shared`, low-latency
//!   `IAudioClient3` or auto-convert `EventsShared`) whenever hardware rejects Exclusive mode.
//! - Cross-platform / fallback: `cpal` output stream backend so non-Windows targets compile cleanly.

use crate::error::{EngineError, EngineResult};
use crate::processor::{AudioGraphProcessor, TransportSnapshot};
use crate::rt_bridge::RtRenderCore;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;

/// Standard audio sample rates probed during device capability discovery.
const STANDARD_SAMPLE_RATES: &[u32] = &[44_100, 48_000, 88_200, 96_000, 192_000];

/// Audio driver mode (100% MIT — strictly WASAPI Shared / Exclusive, never ASIO).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DriverMode {
    #[default]
    WasapiShared,
    WasapiExclusive,
}

/// Capabilities and identity metadata of a host audio input or output endpoint.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AudioDeviceInfo {
    pub id: String,
    pub name: String,
    pub is_default: bool,
    pub is_input: bool,
    pub supported_sample_rates: Vec<u32>,
    pub min_buffer_frames: u32,
    pub max_buffer_frames: u32,
}

/// Desired audio engine configuration passed to [`crate::AudioEngine::configure`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AudioEngineConfig {
    pub driver_mode: DriverMode,
    pub output_device_id: Option<String>,
    pub input_device_id: Option<String>,
    pub sample_rate: u32,
    pub buffer_frames: u32,
}

impl Default for AudioEngineConfig {
    fn default() -> Self {
        Self {
            driver_mode: DriverMode::WasapiShared,
            output_device_id: None,
            input_device_id: None,
            sample_rate: 48_000,
            buffer_frames: 256,
        }
    }
}

/// Negotiated runtime properties of an active audio output stream.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ActiveStreamInfo {
    pub backend: String,
    pub actual_driver_mode: DriverMode,
    pub fell_back_to_shared: bool,
    pub device_id: String,
    pub device_name: String,
    pub sample_rate: u32,
    pub buffer_frames: u32,
    pub channels: u16,
}

type RecoveredCoreState = (Box<dyn AudioGraphProcessor>, TransportSnapshot);

enum StreamHandleInner {
    #[cfg(target_os = "windows")]
    WasapiThread {
        stop_flag: Arc<AtomicBool>,
        join_handle: Option<JoinHandle<RecoveredCoreState>>,
    },
    Cpal {
        stream: Option<cpal::Stream>,
        recovered: Arc<Mutex<Option<RecoveredCoreState>>>,
    },
}

/// Owning handle to a running real-time audio output stream.
///
/// Dropping this handle cleanly signals shutdown and joins the audio thread without hanging.
pub struct RunningAudioStream {
    info: ActiveStreamInfo,
    alive: Arc<AtomicBool>,
    inner: StreamHandleInner,
}

impl RunningAudioStream {
    /// Inspect negotiated device, sample rate, driver mode, and buffer size.
    #[must_use]
    pub fn info(&self) -> &ActiveStreamInfo {
        &self.info
    }

    /// Returns `true` if the underlying audio thread / stream is still running.
    #[must_use]
    pub fn is_alive(&self) -> bool {
        self.alive.load(Ordering::Acquire)
    }

    /// Gracefully stop the audio stream and recover its owned [`AudioGraphProcessor`] and
    /// latest [`TransportSnapshot`] so device reconfiguration preserves the active project graph.
    pub fn stop(mut self) -> Option<RecoveredCoreState> {
        self.stop_inner()
    }

    fn stop_inner(&mut self) -> Option<RecoveredCoreState> {
        self.alive.store(false, Ordering::Release);
        match &mut self.inner {
            #[cfg(target_os = "windows")]
            StreamHandleInner::WasapiThread {
                stop_flag,
                join_handle,
            } => {
                stop_flag.store(true, Ordering::Release);
                if let Some(handle) = join_handle.take() {
                    handle.join().ok()
                } else {
                    None
                }
            }
            StreamHandleInner::Cpal { stream, recovered } => {
                // Dropping the cpal::Stream stops the audio callback thread and runs our drop guard.
                drop(stream.take());
                recovered
                    .lock()
                    .ok()
                    .and_then(|mut guard| guard.take())
            }
        }
    }
}

impl Drop for RunningAudioStream {
    fn drop(&mut self) {
        let _ = self.stop_inner();
    }
}

/// Enumerate all active host audio output and input endpoints.
///
/// On Windows, uses native WASAPI (`wasapi = "0.28"`) with automatic fallback to `cpal`.
pub fn list_audio_devices() -> EngineResult<Vec<AudioDeviceInfo>> {
    #[cfg(target_os = "windows")]
    {
        if let Ok(devices) = list_wasapi_devices()
            && !devices.is_empty()
        {
            return Ok(devices);
        }
    }

    list_cpal_devices()
}

/// Start a real-time output audio stream driving `core` with the requested `config`.
///
/// On Windows, uses native WASAPI Exclusive or Shared (automatically falling back to Shared if
/// hardware rejects Exclusive), with `cpal` fallback if WASAPI initialization fails.
pub fn start_output_stream(
    config: &AudioEngineConfig,
    core: RtRenderCore,
) -> EngineResult<RunningAudioStream> {
    #[cfg(target_os = "windows")]
    {
        match start_wasapi_output_stream(config, core) {
            Ok(stream) => Ok(stream),
            Err(boxed) => {
                let (err, recovered_core) = *boxed;
                // Fallback to cpal if native WASAPI setup fails for an unexpected reason.
                start_cpal_output_stream(config, recovered_core).map_err(|_| err)
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        start_cpal_output_stream(config, core)
    }
}

// ============================================================================
// Native Windows WASAPI Backend (Shared + Exclusive with automatic fallback)
// ============================================================================

#[cfg(target_os = "windows")]
mod wasapi_backend {
    use super::*;
    use std::sync::mpsc;
    use std::time::Duration;
    use wasapi::{
        AudioClient, Device, DeviceEnumerator, Direction, SampleType, ShareMode, StreamMode,
        TimingMode, WasapiError, WaveFormat,
    };

    #[derive(Debug, Clone, Copy)]
    enum OutputFormatKind {
        Float32,
        Int32,
        Int24In32,
        Int24Packed,
        Int16,
    }

    #[derive(Debug, Clone, Copy)]
    struct PackedFormat {
        kind: OutputFormatKind,
        channels: usize,
        bytes_per_frame: usize,
    }

    impl PackedFormat {
        fn from_wave_format(fmt: &WaveFormat) -> Option<Self> {
            let channels = usize::from(fmt.get_nchannels());
            if channels == 0 {
                return None;
            }
            let bits = fmt.get_bitspersample();
            let valid_bits = fmt.get_validbitspersample();
            let subformat = fmt.get_subformat().ok()?;
            let kind = match (subformat, bits, valid_bits) {
                (SampleType::Float, 32, _) => OutputFormatKind::Float32,
                (SampleType::Int, 32, 24) => OutputFormatKind::Int24In32,
                (SampleType::Int, 32, _) => OutputFormatKind::Int32,
                (SampleType::Int, 24, _) => OutputFormatKind::Int24Packed,
                (SampleType::Int, 16, _) => OutputFormatKind::Int16,
                _ => return None,
            };
            let bytes_per_frame = fmt.get_blockalign() as usize;
            if bytes_per_frame == 0 {
                return None;
            }
            Some(Self {
                kind,
                channels,
                bytes_per_frame,
            })
        }

        fn pack_stereo(&self, left: &[f32], right: &[f32], out_bytes: &mut [u8]) -> usize {
            let frames = left.len().min(right.len());
            let total_bytes = frames * self.bytes_per_frame;
            if total_bytes > out_bytes.len() {
                return 0;
            }

            let mut cursor = 0usize;
            for i in 0..frames {
                let l = left[i].clamp(-1.0, 1.0);
                let r = right[i].clamp(-1.0, 1.0);
                let mono = ((l + r) * 0.5).clamp(-1.0, 1.0);

                for ch in 0..self.channels {
                    let sample = if self.channels == 1 {
                        mono
                    } else if ch == 0 {
                        l
                    } else if ch == 1 {
                        r
                    } else {
                        0.0
                    };

                    match self.kind {
                        OutputFormatKind::Float32 => {
                            let bytes = sample.to_le_bytes();
                            out_bytes[cursor..cursor + 4].copy_from_slice(&bytes);
                            cursor += 4;
                        }
                        OutputFormatKind::Int32 => {
                            let val = (f64::from(sample) * 2_147_483_647.0)
                                .round()
                                .clamp(f64::from(i32::MIN), f64::from(i32::MAX))
                                as i32;
                            let bytes = val.to_le_bytes();
                            out_bytes[cursor..cursor + 4].copy_from_slice(&bytes);
                            cursor += 4;
                        }
                        OutputFormatKind::Int24In32 => {
                            let val24 = (f64::from(sample) * 8_388_607.0)
                                .round()
                                .clamp(-8_388_608.0, 8_388_607.0)
                                as i32;
                            let val32 = val24 << 8;
                            let bytes = val32.to_le_bytes();
                            out_bytes[cursor..cursor + 4].copy_from_slice(&bytes);
                            cursor += 4;
                        }
                        OutputFormatKind::Int24Packed => {
                            let val24 = (f64::from(sample) * 8_388_607.0)
                                .round()
                                .clamp(-8_388_608.0, 8_388_607.0)
                                as i32;
                            let bytes = val24.to_le_bytes();
                            out_bytes[cursor..cursor + 3].copy_from_slice(&bytes[0..3]);
                            cursor += 3;
                        }
                        OutputFormatKind::Int16 => {
                            let val16 = (sample * 32_767.0)
                                .round()
                                .clamp(f32::from(i16::MIN), f32::from(i16::MAX))
                                as i16;
                            let bytes = val16.to_le_bytes();
                            out_bytes[cursor..cursor + 2].copy_from_slice(&bytes);
                            cursor += 2;
                        }
                    }
                }
            }

            cursor
        }
    }

    #[cfg(test)]
    pub(super) fn pack_test_helper(
        fmt: &WaveFormat,
        left: &[f32],
        right: &[f32],
        out: &mut [u8],
    ) -> Option<usize> {
        let packed = PackedFormat::from_wave_format(fmt)?;
        Some(packed.pack_stereo(left, right, out))
    }

    pub(super) fn list_wasapi_devices() -> EngineResult<Vec<AudioDeviceInfo>> {
        // Initialize MTA if COM is not already initialized on this thread (STA callers keep STA).
        let _ = wasapi::initialize_mta();

        let enumerator =
            DeviceEnumerator::new().map_err(|e| EngineError::Device(format!("WASAPI enum: {e}")))?;

        let default_render_id = enumerator
            .get_default_device(Direction::Render)
            .ok()
            .and_then(|d| d.get_id().ok());
        let default_capture_id = enumerator
            .get_default_device(Direction::Capture)
            .ok()
            .and_then(|d| d.get_id().ok());

        let mut out = Vec::new();
        collect_direction(
            &enumerator,
            Direction::Render,
            default_render_id.as_deref(),
            &mut out,
        );
        collect_direction(
            &enumerator,
            Direction::Capture,
            default_capture_id.as_deref(),
            &mut out,
        );

        Ok(out)
    }

    fn collect_direction(
        enumerator: &DeviceEnumerator,
        direction: Direction,
        default_id: Option<&str>,
        out: &mut Vec<AudioDeviceInfo>,
    ) {
        let Ok(collection) = enumerator.get_device_collection(direction) else {
            return;
        };

        for dev_res in &collection {
            let Ok(device) = dev_res else {
                continue;
            };
            let Ok(id) = device.get_id() else {
                continue;
            };
            let name = device
                .get_friendlyname()
                .or_else(|_| device.get_description())
                .unwrap_or_else(|_| id.clone());

            let (supported_sample_rates, min_buffer_frames, max_buffer_frames) =
                probe_device_capabilities(&device);

            out.push(AudioDeviceInfo {
                is_default: default_id == Some(id.as_str()),
                is_input: direction == Direction::Capture,
                id,
                name,
                supported_sample_rates,
                min_buffer_frames,
                max_buffer_frames,
            });
        }
    }

    fn probe_device_capabilities(device: &Device) -> (Vec<u32>, u32, u32) {
        let mut rates = BTreeSet::new();
        let mut min_frames = 128u32;
        let mut max_frames = 2048u32;

        if let Ok(client) = device.get_iaudioclient() {
            let mix_fmt = client.get_mixformat().ok();
            let mix_sr = mix_fmt
                .as_ref()
                .map_or(48_000, WaveFormat::get_samplespersec);
            rates.insert(mix_sr);

            for &sr in STANDARD_SAMPLE_RATES {
                let fmt_f32 = WaveFormat::new(32, 32, SampleType::Float, sr as usize, 2, None);
                if matches!(client.is_supported(&fmt_f32, ShareMode::Shared), Ok(None)) {
                    rates.insert(sr);
                    continue;
                }
                let fmt_i16 = WaveFormat::new(16, 16, SampleType::Int, sr as usize, 2, None);
                if client.is_supported(&fmt_f32, ShareMode::Exclusive).is_ok()
                    || client.is_supported(&fmt_i16, ShareMode::Exclusive).is_ok()
                {
                    rates.insert(sr);
                }
            }

            if let Some(ref mf) = mix_fmt
                && let Ok(shared_period) = client.get_shared_mode_engine_period(mf)
            {
                min_frames = shared_period.min.max(32);
                max_frames = shared_period
                    .max
                    .max(shared_period.default)
                    .max(min_frames);
            } else if let Ok((def_hns, min_hns)) = client.get_device_period() {
                let min_f = hns_to_frames(min_hns, mix_sr).max(32);
                let def_f = hns_to_frames(def_hns, mix_sr).max(min_f);
                min_frames = min_f;
                max_frames = def_f.saturating_mul(4).max(2048);
            }
        }

        if rates.is_empty() {
            rates.insert(48_000);
        }

        (rates.into_iter().collect(), min_frames, max_frames)
    }

    #[inline]
    fn hns_to_frames(hns: i64, sample_rate: u32) -> u32 {
        if hns <= 0 || sample_rate == 0 {
            return 256;
        }
        let frames = ((hns as f64) * f64::from(sample_rate) / 10_000_000.0).ceil();
        frames.clamp(1.0, f64::from(u32::MAX)) as u32
    }

    struct InitializedWasapi {
        client: AudioClient,
        wave_format: WaveFormat,
        packed: PackedFormat,
        actual_mode: DriverMode,
        fell_back_to_shared: bool,
        event_driven: bool,
        buffer_frames: u32,
        period_ms: u64,
        device_id: String,
        device_name: String,
    }

    fn try_init_exclusive(
        device: &Device,
        requested_sr: u32,
        requested_buffer_frames: u32,
    ) -> Option<(AudioClient, WaveFormat, PackedFormat, u32, bool)> {
        let probe_client = device.get_iaudioclient().ok()?;
        let mix_sr = probe_client
            .get_mixformat()
            .ok()
            .map_or(requested_sr, |f| f.get_samplespersec());

        let mut candidate_rates = Vec::with_capacity(2);
        candidate_rates.push(requested_sr.max(8_000));
        if mix_sr != requested_sr {
            candidate_rates.push(mix_sr);
        }

        let sample_candidates = [
            (32usize, 32usize, SampleType::Float),
            (32, 24, SampleType::Int),
            (24, 24, SampleType::Int),
            (16, 16, SampleType::Int),
        ];

        let mut chosen_fmt: Option<WaveFormat> = None;
        'rate_loop: for sr in candidate_rates {
            for &(store_bits, valid_bits, stype) in &sample_candidates {
                let candidate =
                    WaveFormat::new(store_bits, valid_bits, stype, sr as usize, 2, None);
                if let Ok(accepted) = probe_client.is_supported_exclusive_with_quirks(&candidate)
                    && PackedFormat::from_wave_format(&accepted).is_some()
                {
                    chosen_fmt = Some(accepted);
                    break 'rate_loop;
                }
            }
        }

        let fmt = chosen_fmt?;
        let packed = PackedFormat::from_wave_format(&fmt)?;
        let sr = fmt.get_samplespersec();
        let desired_hns = wasapi::calculate_period_100ns(
            i64::from(requested_buffer_frames.max(32)),
            i64::from(sr),
        );
        let aligned_hns = probe_client
            .calculate_aligned_period_near(desired_hns, Some(128), &fmt)
            .unwrap_or(desired_hns);

        // Attempt 1: Event-driven WASAPI Exclusive.
        let mut client = probe_client;
        match client.initialize_client(
            &fmt,
            Direction::Render,
            StreamMode::EventsExclusive {
                period_hns: aligned_hns,
            },
            None,
        ) {
            Ok(()) => {
                let buf_frames = client.get_buffer_size().ok()?;
                return Some((client, fmt, packed, buf_frames, true));
            }
            Err(_) => {
                // Retry once with hardware-reported aligned buffer size if available
                // (handles AUDCLNT_E_BUFFER_SIZE_NOT_ALIGNED on Intel HDA / USB DACs).
                if let Ok(hw_frames) = client.get_buffer_size()
                    && hw_frames > 0
                {
                    let hw_hns =
                        wasapi::calculate_period_100ns(i64::from(hw_frames), i64::from(sr));
                    if let Ok(mut retry_client) = device.get_iaudioclient()
                        && retry_client
                            .initialize_client(
                                &fmt,
                                Direction::Render,
                                StreamMode::EventsExclusive { period_hns: hw_hns },
                                None,
                            )
                            .is_ok()
                        && let Ok(buf_frames) = retry_client.get_buffer_size()
                    {
                        return Some((retry_client, fmt, packed, buf_frames, true));
                    }
                }
            }
        }

        // Attempt 2: Polling Exclusive on devices that reject event-driven exclusive callbacks.
        if let Ok(mut poll_client) = device.get_iaudioclient() {
            let buf_hns = aligned_hns.saturating_mul(2);
            if poll_client
                .initialize_client(
                    &fmt,
                    Direction::Render,
                    StreamMode::PollingExclusive {
                        buffer_duration_hns: buf_hns,
                        period_hns: aligned_hns,
                    },
                    None,
                )
                .is_ok()
                && let Ok(buf_frames) = poll_client.get_buffer_size()
            {
                return Some((poll_client, fmt, packed, buf_frames, false));
            }
        }

        None
    }

    fn init_shared(
        device: &Device,
        requested_sr: u32,
        requested_buffer_frames: u32,
    ) -> EngineResult<(AudioClient, WaveFormat, PackedFormat, u32)> {
        let mut client = device
            .get_iaudioclient()
            .map_err(|e| EngineError::Device(format!("WASAPI Activate failed: {e}")))?;

        let mix_fmt = client
            .get_mixformat()
            .map_err(|e| EngineError::Device(format!("WASAPI GetMixFormat failed: {e}")))?;

        // Attempt 1: Low-latency IAudioClient3 shared stream when mix format matches requested SR.
        if mix_fmt.get_samplespersec() == requested_sr
            && let Some(packed) = PackedFormat::from_wave_format(&mix_fmt)
            && let Ok(engine_period) = client.get_shared_mode_engine_period(&mix_fmt)
        {
            let fund = engine_period.fundamental.max(1);
            let clamped = requested_buffer_frames.clamp(engine_period.min, engine_period.max);
            let snapped = ((clamped + fund / 2) / fund).saturating_mul(fund);
            let chosen = snapped.clamp(engine_period.min, engine_period.max);

            if client
                .initialize_shared_audio_stream(&mix_fmt, TimingMode::Events, chosen)
                .is_ok()
            {
                let buf_frames = client.get_buffer_size().unwrap_or(chosen);
                return Ok((client, mix_fmt, packed, buf_frames));
            }

            // Acquire a fresh IAudioClient after a failed Initialize call.
            client = device
                .get_iaudioclient()
                .map_err(|e| EngineError::Device(format!("WASAPI Activate retry failed: {e}")))?;
        }

        // Attempt 2: EventsShared with autoconvert at requested sample rate (32-bit float stereo).
        let (def_period_hns, _min_period_hns) = client.get_device_period().unwrap_or((100_000, 30_000));
        let desired_hns = wasapi::calculate_period_100ns(
            i64::from(requested_buffer_frames.max(64)),
            i64::from(requested_sr.max(8_000)),
        );
        let buffer_duration_hns = desired_hns.max(def_period_hns);

        let desired_fmt = WaveFormat::new(
            32,
            32,
            SampleType::Float,
            requested_sr.max(8_000) as usize,
            2,
            None,
        );
        if let Some(packed) = PackedFormat::from_wave_format(&desired_fmt)
            && client
                .initialize_client(
                    &desired_fmt,
                    Direction::Render,
                    StreamMode::EventsShared {
                        autoconvert: true,
                        buffer_duration_hns,
                    },
                    None,
                )
                .is_ok()
        {
            let buf_frames = client
                .get_buffer_size()
                .unwrap_or(requested_buffer_frames.max(256));
            return Ok((client, desired_fmt, packed, buf_frames));
        }

        // Attempt 3: Native mix format in EventsShared without conversion.
        let mut fallback_client = device
            .get_iaudioclient()
            .map_err(|e| EngineError::Device(format!("WASAPI fallback Activate failed: {e}")))?;
        let packed = PackedFormat::from_wave_format(&mix_fmt).ok_or_else(|| {
            EngineError::Device(format!("Unsupported WASAPI mix format: {mix_fmt}"))
        })?;
        fallback_client
            .initialize_client(
                &mix_fmt,
                Direction::Render,
                StreamMode::EventsShared {
                    autoconvert: false,
                    buffer_duration_hns: def_period_hns,
                },
                None,
            )
            .map_err(|e| EngineError::Stream(format!("WASAPI Shared init failed: {e}")))?;
        let buf_frames = fallback_client
            .get_buffer_size()
            .unwrap_or(requested_buffer_frames.max(256));
        Ok((fallback_client, mix_fmt, packed, buf_frames))
    }

    fn open_wasapi_client(config: &AudioEngineConfig) -> EngineResult<InitializedWasapi> {
        let enumerator = DeviceEnumerator::new()
            .map_err(|e| EngineError::Device(format!("WASAPI enumerator failed: {e}")))?;

        let device = if let Some(ref dev_id) = config.output_device_id {
            enumerator
                .get_device(dev_id)
                .or_else(|_| enumerator.get_default_device(Direction::Render))
                .map_err(|_| EngineError::NoOutputDevice)?
        } else {
            enumerator
                .get_default_device(Direction::Render)
                .map_err(|_| EngineError::NoOutputDevice)?
        };

        let device_id = device.get_id().unwrap_or_default();
        let device_name = device
            .get_friendlyname()
            .or_else(|_| device.get_description())
            .unwrap_or_else(|_| "Default WASAPI Output".to_string());

        let requested_sr = if config.sample_rate >= 8_000 {
            config.sample_rate
        } else {
            48_000
        };
        let requested_buf = config.buffer_frames.clamp(32, 8192);

        if config.driver_mode == DriverMode::WasapiExclusive
            && let Some((client, wave_format, packed, buffer_frames, event_driven)) =
                try_init_exclusive(&device, requested_sr, requested_buf)
        {
            let sr = wave_format.get_samplespersec().max(1);
            let period_ms = ((u64::from(buffer_frames) * 1000) / u64::from(sr)).max(1);
            return Ok(InitializedWasapi {
                client,
                wave_format,
                packed,
                actual_mode: DriverMode::WasapiExclusive,
                fell_back_to_shared: false,
                event_driven,
                buffer_frames,
                period_ms,
                device_id,
                device_name,
            });
        }

        let (client, wave_format, packed, buffer_frames) =
            init_shared(&device, requested_sr, requested_buf)?;
        let sr = wave_format.get_samplespersec().max(1);
        let period_ms = ((u64::from(buffer_frames) * 1000) / u64::from(sr)).max(1);

        Ok(InitializedWasapi {
            client,
            wave_format,
            packed,
            actual_mode: DriverMode::WasapiShared,
            fell_back_to_shared: config.driver_mode == DriverMode::WasapiExclusive,
            event_driven: true,
            buffer_frames,
            period_ms,
            device_id,
            device_name,
        })
    }

    pub(super) fn start_wasapi_output_stream(
        config: &AudioEngineConfig,
        core: RtRenderCore,
    ) -> Result<RunningAudioStream, Box<(EngineError, RtRenderCore)>> {
        let stop_flag = Arc::new(AtomicBool::new(false));
        let alive = Arc::new(AtomicBool::new(true));
        let stop_flag_thread = Arc::clone(&stop_flag);
        let alive_thread = Arc::clone(&alive);
        let cfg = config.clone();

        let (core_tx, core_rx) = mpsc::sync_channel::<RtRenderCore>(1);
        let (init_tx, init_rx) =
            mpsc::sync_channel::<Result<ActiveStreamInfo, Box<(EngineError, RtRenderCore)>>>(1);

        let spawn_res = std::thread::Builder::new()
            .name("virgo-wasapi-rt".to_string())
            .spawn(move || -> RecoveredCoreState {
                let _ = wasapi::initialize_mta();

                let Ok(mut core) = core_rx.recv() else {
                    alive_thread.store(false, Ordering::Release);
                    return (
                        Box::new(crate::processor::SilentProcessor::pure_silence()),
                        TransportSnapshot::default(),
                    );
                };

                let init = match open_wasapi_client(&cfg) {
                    Ok(init) => init,
                    Err(err) => {
                        alive_thread.store(false, Ordering::Release);
                        let _ = init_tx.send(Err(Box::new((err, core))));
                        return (
                            Box::new(crate::processor::SilentProcessor::pure_silence()),
                            TransportSnapshot::default(),
                        );
                    }
                };

                let event_handle = if init.event_driven {
                    match init.client.set_get_eventhandle() {
                        Ok(h) => Some(h),
                        Err(e) => {
                            alive_thread.store(false, Ordering::Release);
                            let _ = init_tx.send(Err(Box::new((
                                EngineError::Stream(format!("WASAPI SetEventHandle failed: {e}")),
                                core,
                            ))));
                            return (
                                Box::new(crate::processor::SilentProcessor::pure_silence()),
                                TransportSnapshot::default(),
                            );
                        }
                    }
                } else {
                    None
                };

                let render_client = match init.client.get_audiorenderclient() {
                    Ok(rc) => rc,
                    Err(e) => {
                        alive_thread.store(false, Ordering::Release);
                        let _ = init_tx.send(Err(Box::new((
                            EngineError::Stream(format!("WASAPI GetRenderClient failed: {e}")),
                            core,
                        ))));
                        return (
                            Box::new(crate::processor::SilentProcessor::pure_silence()),
                            TransportSnapshot::default(),
                        );
                    }
                };

                let sample_rate = init.wave_format.get_samplespersec().max(1);
                let channels = init.wave_format.get_nchannels();
                let buffer_frames = init.buffer_frames.max(1);
                let max_frames = (buffer_frames as usize).max(4096);

                // Pre-allocate all audio-thread buffers BEFORE starting the stream (zero RT allocs).
                let mut left = vec![0.0_f32; max_frames];
                let mut right = vec![0.0_f32; max_frames];
                let mut out_bytes = vec![0_u8; max_frames * init.packed.bytes_per_frame];

                core.set_stream_format(sample_rate, buffer_frames);

                // Pre-fill initial buffer with silence per WASAPI spec before calling Start().
                if let Ok(initial_frames) = init.client.get_available_space_in_frames() {
                    let count = (initial_frames as usize).min(max_frames);
                    let byte_len = count * init.packed.bytes_per_frame;
                    if byte_len > 0 {
                        out_bytes[..byte_len].fill(0);
                        let _ = render_client.write_to_device(&out_bytes[..byte_len], None);
                    }
                }

                if let Err(e) = init.client.start_stream() {
                    alive_thread.store(false, Ordering::Release);
                    let _ = init_tx.send(Err(Box::new((
                        EngineError::Stream(format!("WASAPI Start failed: {e}")),
                        core,
                    ))));
                    return (
                        Box::new(crate::processor::SilentProcessor::pure_silence()),
                        TransportSnapshot::default(),
                    );
                }

                let backend_label = match init.actual_mode {
                    DriverMode::WasapiExclusive => "wasapi_exclusive",
                    DriverMode::WasapiShared => "wasapi_shared",
                };
                let stream_info = ActiveStreamInfo {
                    backend: backend_label.to_string(),
                    actual_driver_mode: init.actual_mode,
                    fell_back_to_shared: init.fell_back_to_shared,
                    device_id: init.device_id,
                    device_name: init.device_name,
                    sample_rate,
                    buffer_frames,
                    channels,
                };
                let _ = init_tx.send(Ok(stream_info));

                let poll_sleep = Duration::from_millis((init.period_ms / 2).max(1));

                while !stop_flag_thread.load(Ordering::Acquire) {
                    if let Some(ref handle) = event_handle {
                        match handle.wait_for_event(50) {
                            Ok(()) => {}
                            Err(WasapiError::EventTimeout) => continue,
                            Err(_) => break,
                        }
                    } else {
                        std::thread::sleep(poll_sleep);
                    }

                    if stop_flag_thread.load(Ordering::Acquire) {
                        break;
                    }

                    let available = match init.client.get_available_space_in_frames() {
                        Ok(frames) => frames as usize,
                        Err(_) => break,
                    };
                    if available == 0 {
                        continue;
                    }

                    let mut remaining = available;
                    let mut write_failed = false;
                    while remaining > 0 {
                        let chunk = remaining.min(max_frames);
                        core.render_block(&mut left[..chunk], &mut right[..chunk]);
                        let written_bytes = init.packed.pack_stereo(
                            &left[..chunk],
                            &right[..chunk],
                            &mut out_bytes,
                        );
                        if written_bytes == 0
                            || render_client
                                .write_to_device(&out_bytes[..written_bytes], None)
                                .is_err()
                        {
                            write_failed = true;
                            break;
                        }
                        remaining -= chunk;
                    }
                    if write_failed {
                        break;
                    }
                }

                let _ = init.client.stop_stream();
                let _ = init.client.reset_stream();
                alive_thread.store(false, Ordering::Release);
                core.into_parts()
            });

        let join_handle = match spawn_res {
            Ok(h) => h,
            Err(e) => {
                return Err(Box::new((
                    EngineError::Stream(format!("Failed to spawn WASAPI audio thread: {e}")),
                    core,
                )));
            }
        };

        if let Err(mpsc::SendError(recovered_core)) = core_tx.send(core) {
            let _ = join_handle.join();
            return Err(Box::new((
                EngineError::Stream("WASAPI audio thread exited before receiving core".to_string()),
                recovered_core,
            )));
        }

        match init_rx.recv() {
            Ok(Ok(info)) => Ok(RunningAudioStream {
                info,
                alive,
                inner: StreamHandleInner::WasapiThread {
                    stop_flag,
                    join_handle: Some(join_handle),
                },
            }),
            Ok(Err(boxed)) => {
                let _ = join_handle.join();
                Err(boxed)
            }
            Err(_) => {
                let (proc, transport) = join_handle.join().unwrap_or_else(|_| {
                    (
                        Box::new(crate::processor::SilentProcessor::pure_silence()),
                        TransportSnapshot::default(),
                    )
                });
                let (_, dummy_rx) = crate::rt_bridge::create_rt_bridge(8, 4);
                let fallback_core = RtRenderCore::with_processor(
                    dummy_rx,
                    Arc::new(crate::meters::MeterBank::new()),
                    config.sample_rate.max(1),
                    config.buffer_frames.max(1),
                    proc,
                    transport,
                );
                Err(Box::new((
                    EngineError::Stream("WASAPI audio thread terminated during init".to_string()),
                    fallback_core,
                )))
            }
        }
    }
}

#[cfg(target_os = "windows")]
use wasapi_backend::{list_wasapi_devices, start_wasapi_output_stream};

// ============================================================================
// Cross-Platform CPAL Backend & Fallback
// ============================================================================

struct CoreDropGuard {
    core: Option<RtRenderCore>,
    recovered: Arc<Mutex<Option<RecoveredCoreState>>>,
    alive: Arc<AtomicBool>,
}

impl Drop for CoreDropGuard {
    fn drop(&mut self) {
        self.alive.store(false, Ordering::Release);
        if let Some(core) = self.core.take()
            && let Ok(mut guard) = self.recovered.lock()
        {
            *guard = Some(core.into_parts());
        }
    }
}

fn list_cpal_devices() -> EngineResult<Vec<AudioDeviceInfo>> {
    let host = cpal::default_host();
    let default_out_id = host
        .default_output_device()
        .and_then(|d| d.id().ok())
        .map(|id| id.to_string());
    let default_in_id = host
        .default_input_device()
        .and_then(|d| d.id().ok())
        .map(|id| id.to_string());

    let mut result = Vec::new();

    if let Ok(outputs) = host.output_devices() {
        for dev in outputs {
            if let Some(info) = build_cpal_device_info(&dev, false, default_out_id.as_deref()) {
                result.push(info);
            }
        }
    }

    if let Ok(inputs) = host.input_devices() {
        for dev in inputs {
            if let Some(info) = build_cpal_device_info(&dev, true, default_in_id.as_deref()) {
                result.push(info);
            }
        }
    }

    Ok(result)
}

fn build_cpal_device_info(
    dev: &cpal::Device,
    is_input: bool,
    default_id: Option<&str>,
) -> Option<AudioDeviceInfo> {
    let id_str = dev.id().ok().map(|id| id.to_string())?;
    let name = dev.to_string();

    let mut rates = BTreeSet::new();
    let mut min_buf = u32::MAX;
    let mut max_buf = 0u32;

    let ranges: Vec<cpal::SupportedStreamConfigRange> = if is_input {
        dev.supported_input_configs()
            .map(Iterator::collect)
            .unwrap_or_default()
    } else {
        dev.supported_output_configs()
            .map(Iterator::collect)
            .unwrap_or_default()
    };

    for range in &ranges {
        for &sr in STANDARD_SAMPLE_RATES {
            if range.contains_rate(sr) {
                rates.insert(sr);
            }
        }
        rates.insert(range.max_sample_rate());
        if let cpal::SupportedBufferSize::Range { min, max } = *range.buffer_size() {
            min_buf = min_buf.min(min);
            max_buf = max_buf.max(max);
        }
    }

    if rates.is_empty() {
        let default_sr = if is_input {
            dev.default_input_config()
                .ok()
                .map_or(48_000, |c| c.sample_rate())
        } else {
            dev.default_output_config()
                .ok()
                .map_or(48_000, |c| c.sample_rate())
        };
        rates.insert(default_sr);
    }

    if min_buf == u32::MAX {
        min_buf = 128;
    }
    if max_buf == 0 {
        max_buf = 2048;
    }

    Some(AudioDeviceInfo {
        is_default: default_id == Some(id_str.as_str()),
        is_input,
        id: id_str,
        name,
        supported_sample_rates: rates.into_iter().collect(),
        min_buffer_frames: min_buf.max(32),
        max_buffer_frames: max_buf.max(min_buf),
    })
}

fn find_cpal_output_device(host: &cpal::Host, requested_id: Option<&str>) -> Option<cpal::Device> {
    if let Some(req) = requested_id
        && let Ok(outputs) = host.output_devices()
    {
        for dev in outputs {
            let matches_id = dev
                .id()
                .ok()
                .is_some_and(|id| id.id() == req || id.to_string() == req);
            if matches_id || dev.to_string() == req {
                return Some(dev);
            }
        }
    }
    host.default_output_device()
}

fn start_cpal_output_stream(
    config: &AudioEngineConfig,
    mut core: RtRenderCore,
) -> EngineResult<RunningAudioStream> {
    let host = cpal::default_host();
    let device = find_cpal_output_device(&host, config.output_device_id.as_deref())
        .ok_or(EngineError::NoOutputDevice)?;

    let device_id = device
        .id()
        .map(|id| id.to_string())
        .unwrap_or_else(|_| "default".to_string());
    let device_name = device.to_string();

    let default_cfg = device
        .default_output_config()
        .map_err(|e| EngineError::Device(format!("cpal default_output_config failed: {e}")))?;

    let mut stream_cfg = default_cfg.config();
    let requested_sr = if config.sample_rate >= 8_000 {
        config.sample_rate
    } else {
        default_cfg.sample_rate()
    };

    if let Ok(mut ranges) = device.supported_output_configs()
        && let Some(matched) = ranges.find(|r| {
            r.channels() >= 2
                && r.sample_format() == cpal::SampleFormat::F32
                && r.contains_rate(requested_sr)
        })
    {
        stream_cfg.channels = matched.channels();
        stream_cfg.sample_rate = requested_sr;
        if let cpal::SupportedBufferSize::Range { min, max } = *matched.buffer_size() {
            stream_cfg.buffer_size =
                cpal::BufferSize::Fixed(config.buffer_frames.clamp(min, max));
        }
    }

    let channels = usize::from(stream_cfg.channels.max(1));
    let actual_sr = stream_cfg.sample_rate;
    let nominal_frames = match stream_cfg.buffer_size {
        cpal::BufferSize::Fixed(n) => n,
        cpal::BufferSize::Default => config.buffer_frames.max(256),
    };

    core.set_stream_format(actual_sr, nominal_frames);

    let alive = Arc::new(AtomicBool::new(true));
    let recovered = Arc::new(Mutex::new(None));
    let mut guard = CoreDropGuard {
        core: Some(core),
        recovered: Arc::clone(&recovered),
        alive: Arc::clone(&alive),
    };

    const CHUNK_CAP: usize = 4096;
    let mut left_buf = vec![0.0_f32; CHUNK_CAP];
    let mut right_buf = vec![0.0_f32; CHUNK_CAP];

    let alive_err = Arc::clone(&alive);
    let stream = device
        .build_output_stream(
            stream_cfg,
            move |data: &mut [f32], _: &cpal::OutputCallbackInfo| {
                let Some(ref mut render_core) = guard.core else {
                    data.fill(0.0);
                    return;
                };
                let total_frames = data.len() / channels;
                let mut frame_offset = 0usize;
                while frame_offset < total_frames {
                    let chunk = (total_frames - frame_offset).min(CHUNK_CAP);
                    render_core.render_block(&mut left_buf[..chunk], &mut right_buf[..chunk]);

                    for i in 0..chunk {
                        let base = (frame_offset + i) * channels;
                        let l = left_buf[i];
                        let r = right_buf[i];
                        if channels == 1 {
                            data[base] = (l + r) * 0.5;
                        } else {
                            data[base] = l;
                            data[base + 1] = r;
                            for extra in 2..channels {
                                data[base + extra] = 0.0;
                            }
                        }
                    }

                    frame_offset += chunk;
                }
            },
            move |_err| {
                alive_err.store(false, Ordering::Release);
            },
            None,
        )
        .map_err(|e| EngineError::Stream(format!("cpal build_output_stream failed: {e}")))?;

    let actual_buf_frames = stream.buffer_size().unwrap_or(nominal_frames);
    stream
        .play()
        .map_err(|e| EngineError::Stream(format!("cpal stream.play failed: {e}")))?;

    let info = ActiveStreamInfo {
        backend: "cpal".to_string(),
        actual_driver_mode: DriverMode::WasapiShared,
        fell_back_to_shared: config.driver_mode == DriverMode::WasapiExclusive,
        device_id,
        device_name,
        sample_rate: actual_sr,
        buffer_frames: actual_buf_frames,
        channels: stream_cfg.channels,
    };

    Ok(RunningAudioStream {
        info,
        alive,
        inner: StreamHandleInner::Cpal {
            stream: Some(stream),
            recovered,
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enumerate_real_host_audio_devices_succeeds() -> Result<(), Box<dyn std::error::Error>> {
        let devices = list_audio_devices()?;
        for dev in &devices {
            assert!(!dev.id.is_empty(), "device id should not be empty");
            assert!(!dev.name.is_empty(), "device name should not be empty");
            assert!(
                !dev.supported_sample_rates.is_empty(),
                "device {} should report >= 1 sample rate",
                dev.name
            );
            assert!(
                dev.min_buffer_frames <= dev.max_buffer_frames,
                "min_buffer_frames ({}) > max_buffer_frames ({}) for {}",
                dev.min_buffer_frames,
                dev.max_buffer_frames,
                dev.name
            );
        }
        Ok(())
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn wasapi_sample_packer_handles_float_int16_int24_int32() -> Result<(), Box<dyn std::error::Error>>
    {
        use wasapi::{SampleType, WaveFormat};

        let left = [0.5_f32, -1.0_f32];
        let right = [-0.5_f32, 1.0_f32];
        let mut out = vec![0_u8; 64];

        // 32-bit float stereo
        let fmt_f32 = WaveFormat::new(32, 32, SampleType::Float, 48_000, 2, None);
        let packed_f32 = wasapi_backend::pack_test_helper(&fmt_f32, &left, &right, &mut out)
            .ok_or("f32 format rejected")?;
        assert_eq!(packed_f32, 16);
        let s0_l = f32::from_le_bytes([out[0], out[1], out[2], out[3]]);
        let s0_r = f32::from_le_bytes([out[4], out[5], out[6], out[7]]);
        assert!((s0_l - 0.5).abs() < 1e-6);
        assert!((s0_r + 0.5).abs() < 1e-6);

        // 16-bit int stereo
        let fmt_i16 = WaveFormat::new(16, 16, SampleType::Int, 48_000, 2, None);
        let packed_i16 = wasapi_backend::pack_test_helper(&fmt_i16, &left, &right, &mut out)
            .ok_or("i16 format rejected")?;
        assert_eq!(packed_i16, 8);
        let i0_l = i16::from_le_bytes([out[0], out[1]]);
        assert!((i32::from(i0_l) - 16_384).abs() <= 1);

        // 24-bit packed int stereo (3 bytes/sample = 6 bytes/frame)
        let fmt_i24 = WaveFormat::new(24, 24, SampleType::Int, 48_000, 2, None);
        let packed_i24 = wasapi_backend::pack_test_helper(&fmt_i24, &left, &right, &mut out)
            .ok_or("i24 format rejected")?;
        assert_eq!(packed_i24, 12);

        // 24-in-32 container int stereo (MSB aligned)
        let fmt_i24_32 = WaveFormat::new(32, 24, SampleType::Int, 48_000, 2, None);
        let packed_i24_32 = wasapi_backend::pack_test_helper(&fmt_i24_32, &left, &right, &mut out)
            .ok_or("i24-in-32 format rejected")?;
        assert_eq!(packed_i24_32, 16);
        assert_eq!(out[0], 0); // Lowest byte zeroed for MSB-aligned 24-in-32
        Ok(())
    }
}
