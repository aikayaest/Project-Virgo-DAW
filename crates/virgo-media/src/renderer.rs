//! Unified Live = Offline Audio Graph Renderer (`GraphRenderer`).
//!
//! A single allocation-free block processor drives BOTH real-time WASAPI playback
//! (via [`virgo_engine::AudioGraphProcessor`]) AND offline rendering / export / MIDI bounce.
//! Running the exact same sample-accurate DSP graph guarantees `< -90 dBFS` live-vs-offline
//! null-test parity across synths, SoundFonts, drum kits, audio clips, WSOLA time-stretching,
//! automation curves, submix buses, external sidechain compression, lead-based PDC, and FX.

use std::collections::HashMap;
use std::f64::consts::{PI, SQRT_2};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use virgo_dsp::{
    BusStemSlice, ClipPlaybackSpec, FxChain, FxProcessor, MixAnalysis, PolySynth, SamplePlayer,
    Sf2Cache, Sf2Synth, StereoSampleBuffer, analyze_mix_with_stems, measure_lufs_bs1770,
    midi_note_to_drum_key, render_clip,
};
use virgo_engine::{AudioGraphProcessor, LiveMidiEvent, LiveParamUpdate, TransportSnapshot};
use virgo_model::{AutomationLane, Clip, FXModule, ProjectState, Track};

use crate::daw_export::{compute_project_total_beats, safe_filename};
use crate::decode::{compute_waveform_peaks, decode_audio_file, resample_stereo};
use crate::encode::{WavBitDepth, write_flac, write_mp3, write_wav};
use crate::error::MediaError;

/// Default maximum frames handled in a single real-time scratch block without heap allocation.
const MAX_SCRATCH_FRAMES: usize = 4096;

/// Standard offline processing block size matching live playback chunking.
pub const OFFLINE_BLOCK_FRAMES: usize = 256;

/// One-shot drum gain scaling matching Virgo v1 `sampler_engine.py` (`0.52` headroom).
const DRUM_ONESHOT_GAIN: f32 = 0.56;

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct DecodedFileKey {
    path: PathBuf,
    file_len: u64,
    mtime_secs: u64,
    mtime_nanos: u32,
    sample_rate: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct RenderedClipKey {
    file: DecodedFileKey,
    offset_samples: usize,
    duration_samples: Option<usize>,
    fade_in_samples: usize,
    fade_out_samples: usize,
    declick_samples: usize,
    gain_bits: u32,
    pan_bits: u32,
    rate_bits: u64,
    reversed: bool,
    keep_pitch: bool,
}

type DrumKitEntry = (Vec<Arc<StereoSampleBuffer>>, HashMap<String, usize>);

/// Thread-safe in-memory cache of decoded/resampled audio files, rendered clip slices,
/// and loaded drum kits so [`GraphRenderer::compile_cached`] completes in `< 2 ms` instead of
/// re-reading and resampling WAVs from disk on every edit.
#[derive(Debug, Default)]
pub struct AudioAssetCache {
    decoded_files: RwLock<HashMap<DecodedFileKey, Arc<StereoSampleBuffer>>>,
    rendered_clips: RwLock<HashMap<RenderedClipKey, Arc<StereoSampleBuffer>>>,
    drum_kits: RwLock<HashMap<(String, PathBuf, u32), DrumKitEntry>>,
}

impl AudioAssetCache {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    fn make_file_key(abs_path: &Path, sample_rate: u32) -> DecodedFileKey {
        let canon = fs::canonicalize(abs_path).unwrap_or_else(|_| abs_path.to_path_buf());
        let (file_len, mtime_secs, mtime_nanos) = fs::metadata(&canon)
            .map(|m| {
                let dur = m
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .unwrap_or_default();
                (m.len(), dur.as_secs(), dur.subsec_nanos())
            })
            .unwrap_or((0, 0, 0));
        DecodedFileKey {
            path: canon,
            file_len,
            mtime_secs,
            mtime_nanos,
            sample_rate,
        }
    }

    /// Load, decode, and resample an audio file once, returning a shared `Arc<StereoSampleBuffer>`.
    pub fn get_or_decode(
        &self,
        abs_path: &Path,
        target_sr: u32,
    ) -> Result<Arc<StereoSampleBuffer>, MediaError> {
        let key = Self::make_file_key(abs_path, target_sr);
        {
            let guard = self
                .decoded_files
                .read()
                .unwrap_or_else(|p| p.into_inner());
            if let Some(hit) = guard.get(&key) {
                return Ok(Arc::clone(hit));
            }
        }
        let mut dec = decode_audio_file(abs_path)?;
        if dec.sample_rate != target_sr {
            dec = resample_stereo(&dec, target_sr);
        }
        let buf = Arc::new(StereoSampleBuffer::new(dec.left, dec.right, target_sr));
        let mut guard = self
            .decoded_files
            .write()
            .unwrap_or_else(|p| p.into_inner());
        if guard.len() > 512 {
            guard.clear();
        }
        guard.insert(key, Arc::clone(&buf));
        Ok(buf)
    }

    fn get_or_render_clip(
        &self,
        abs_path: &Path,
        clip: &Clip,
        bpm: f64,
        target_sr: u32,
    ) -> Option<(u64, Arc<StereoSampleBuffer>)> {
        let file_key = Self::make_file_key(abs_path, target_sr);
        let spec = ClipPlaybackSpec::from_clip(clip, bpm, target_sr);
        let clip_key = RenderedClipKey {
            file: file_key,
            offset_samples: spec.offset_samples,
            duration_samples: spec.duration_samples,
            fade_in_samples: spec.fade_in_samples,
            fade_out_samples: spec.fade_out_samples,
            declick_samples: spec.declick_samples,
            gain_bits: spec.gain.to_bits(),
            pan_bits: spec.pan.to_bits(),
            rate_bits: spec.playback_rate.to_bits(),
            reversed: spec.reversed,
            keep_pitch: spec.keep_pitch,
        };
        {
            let guard = self
                .rendered_clips
                .read()
                .unwrap_or_else(|p| p.into_inner());
            if let Some(hit) = guard.get(&clip_key) {
                return Some((spec.start_sample as u64, Arc::clone(hit)));
            }
        }
        let raw = self.get_or_decode(abs_path, target_sr).ok()?;
        let (cl_l, cl_r) = render_clip(&raw.left, &raw.right, &spec, target_sr);
        if cl_l.is_empty() || cl_r.is_empty() {
            return None;
        }
        let rendered = Arc::new(StereoSampleBuffer::new(cl_l, cl_r, target_sr));
        let mut guard = self
            .rendered_clips
            .write()
            .unwrap_or_else(|p| p.into_inner());
        if guard.len() > 512 {
            guard.clear();
        }
        guard.insert(clip_key, Arc::clone(&rendered));
        Some((spec.start_sample as u64, rendered))
    }

    fn get_or_load_drum_kit(
        &self,
        kit_name: &str,
        workspace_root: &Path,
        sample_rate: u32,
    ) -> DrumKitEntry {
        let key = (
            kit_name.to_string(),
            workspace_root.to_path_buf(),
            sample_rate,
        );
        {
            let guard = self.drum_kits.read().unwrap_or_else(|p| p.into_inner());
            if let Some(hit) = guard.get(&key) {
                return (hit.0.iter().map(Arc::clone).collect(), hit.1.clone());
            }
        }
        let loaded = load_drum_kit(kit_name, workspace_root, sample_rate);
        let mut guard = self.drum_kits.write().unwrap_or_else(|p| p.into_inner());
        guard.insert(
            key,
            (loaded.0.iter().map(Arc::clone).collect(), loaded.1.clone()),
        );
        loaded
    }

    /// Clear cached decoded audio files and rendered clips (e.g. when switching projects).
    pub fn clear(&self) {
        self.decoded_files
            .write()
            .unwrap_or_else(|p| p.into_inner())
            .clear();
        self.rendered_clips
            .write()
            .unwrap_or_else(|p| p.into_inner())
            .clear();
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EventKind {
    NoteOn,
    NoteOff,
}

#[derive(Debug, Clone, Copy)]
struct ScheduledEvent {
    sample: u64,
    kind: EventKind,
    pitch: i32,
    velocity: i32,
    drum_key_idx: Option<usize>,
}

#[derive(Debug, Clone)]
struct CompiledAudioClip {
    start_sample: u64,
    end_sample: u64,
    buffer: Arc<StereoSampleBuffer>,
}

#[derive(Debug, Clone)]
struct CompiledAutomation {
    points: Vec<(u64, f32)>,
}

impl CompiledAutomation {
    fn from_lanes(lanes: &[AutomationLane], target: &str, bpm: f64, sr: u32) -> Option<Self> {
        let lane = lanes
            .iter()
            .find(|l| l.target == target && l.enabled && !l.points.is_empty())?;
        let spb = 60.0 / bpm.max(20.0);
        let sr_f = f64::from(sr.max(8000));
        let mut pts: Vec<(u64, f32)> = lane
            .points
            .iter()
            .filter(|p| p.beat.is_finite() && p.value.is_finite())
            .map(|p| {
                let s = (p.beat.max(0.0) * spb * sr_f).round() as u64;
                (s, p.value as f32)
            })
            .collect();
        if pts.is_empty() {
            return None;
        }
        pts.sort_by_key(|p| p.0);
        Some(Self { points: pts })
    }

    #[inline]
    fn eval_at(&self, sample: u64) -> f32 {
        let pts = &self.points;
        if pts.is_empty() {
            return 0.0;
        }
        if sample <= pts[0].0 {
            return pts[0].1;
        }
        let last_idx = pts.len() - 1;
        if sample >= pts[last_idx].0 {
            return pts[last_idx].1;
        }
        let idx = pts.partition_point(|p| p.0 <= sample);
        let i0 = idx.saturating_sub(1);
        let i1 = idx.min(last_idx);
        let (x0, y0) = pts[i0];
        let (x1, y1) = pts[i1];
        if x1 <= x0 {
            return y1;
        }
        let t = (sample - x0) as f32 / (x1 - x0) as f32;
        y0 + (y1 - y0) * t
    }
}

/// Fixed-capacity ring delay line used for lead-based Plugin Delay Compensation (PDC).
#[derive(Debug, Clone)]
struct DelayCompensator {
    delay_samples: usize,
    buf_l: Vec<f32>,
    buf_r: Vec<f32>,
    write_pos: usize,
}

impl DelayCompensator {
    fn new(delay_samples: usize) -> Self {
        let cap = delay_samples.max(1);
        Self {
            delay_samples,
            buf_l: vec![0.0; cap],
            buf_r: vec![0.0; cap],
            write_pos: 0,
        }
    }

    fn reset(&mut self) {
        self.buf_l.fill(0.0);
        self.buf_r.fill(0.0);
        self.write_pos = 0;
    }

    #[inline]
    fn process_in_place(&mut self, left: &mut [f32], right: &mut [f32]) {
        if self.delay_samples == 0 {
            return;
        }
        let cap = self.buf_l.len();
        let n = left.len().min(right.len());
        for i in 0..n {
            let out_l = self.buf_l[self.write_pos];
            let out_r = self.buf_r[self.write_pos];
            self.buf_l[self.write_pos] = left[i];
            self.buf_r[self.write_pos] = right[i];
            left[i] = out_l;
            right[i] = out_r;
            self.write_pos += 1;
            if self.write_pos >= cap {
                self.write_pos = 0;
            }
        }
    }
}

enum TrackSource {
    PolySynth(Box<PolySynth>),
    Sf2(Box<Sf2Synth>),
    Drums {
        player: SamplePlayer,
        kit_samples: Vec<Arc<StereoSampleBuffer>>,
        key_to_idx: HashMap<String, usize>,
    },
    ChromaticSampler {
        player: SamplePlayer,
        sample: Option<Arc<StereoSampleBuffer>>,
        root_note: i32,
    },
    AudioOnly,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum BusId {
    Drums = 0,
    Bass = 1,
    Instruments = 2,
    Vocals = 3,
}

impl BusId {
    fn from_str(s: &str) -> Self {
        match s.trim().to_ascii_lowercase().as_str() {
            "drums" => Self::Drums,
            "bass" => Self::Bass,
            "vocals" => Self::Vocals,
            _ => Self::Instruments,
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Drums => "drums",
            Self::Bass => "bass",
            Self::Instruments => "instruments",
            Self::Vocals => "vocals",
        }
    }
}

#[derive(Debug, Clone)]
enum SidechainSource {
    None,
    Bus(BusId),
    TrackIndex(usize),
}

struct CompiledTrack {
    id: String,
    name: String,
    bus: BusId,
    audible: bool,
    armed: bool,
    volume: f32,
    pan: f32,
    send_reverb: f32,
    send_delay: f32,
    /// Per-track smoothed gain/pan state for zipper-free live fader & pan adjustments.
    smooth_vol: f32,
    smooth_gl: f32,
    smooth_gr: f32,
    source: TrackSource,
    /// Compiled audio clips on ANY track (supports pure audio AND hybrid MIDI+audio tracks
    /// such as CHiAKi DiffSinger clips placed on a MIDI track, matching Virgo v1 live playback).
    audio_clips: Vec<CompiledAudioClip>,
    events: Vec<ScheduledEvent>,
    event_cursor: usize,
    fx: FxChain,
    pdc: DelayCompensator,
    sidechain: SidechainSource,
    auto_volume: Option<CompiledAutomation>,
    auto_pan: Option<CompiledAutomation>,
    auto_reverb: Option<CompiledAutomation>,
    auto_delay: Option<CompiledAutomation>,
    auto_cutoff: Option<CompiledAutomation>,
}

/// Optional offline stem collector passed into `GraphRenderer::process_block_at`.
#[derive(Debug, Default)]
pub struct StemCollector {
    pub track_stems: Vec<(String, Vec<f32>, Vec<f32>)>,
    pub bus_stems: [(Vec<f32>, Vec<f32>); 4],
}

impl StemCollector {
    fn new(track_labels: Vec<String>, capacity: usize) -> Self {
        let track_stems = track_labels
            .into_iter()
            .map(|lbl| (lbl, Vec::with_capacity(capacity), Vec::with_capacity(capacity)))
            .collect();
        Self {
            track_stems,
            bus_stems: [
                (Vec::with_capacity(capacity), Vec::with_capacity(capacity)),
                (Vec::with_capacity(capacity), Vec::with_capacity(capacity)),
                (Vec::with_capacity(capacity), Vec::with_capacity(capacity)),
                (Vec::with_capacity(capacity), Vec::with_capacity(capacity)),
            ],
        }
    }
}

/// Unified real-time & offline Virgo Studio audio graph processor.
///
/// Pre-allocates all scratch buffers and compiles all assets up front so
/// [`AudioGraphProcessor::process_block`] performs zero heap allocations.
pub struct GraphRenderer {
    sample_rate: u32,
    bpm: f64,
    master_volume: f32,
    smooth_master_volume: f32,
    tracks: Vec<CompiledTrack>,
    pass_order: Vec<usize>,
    reverb_return: FxProcessor,
    delay_return: FxProcessor,
    master_fx: FxChain,
    max_track_latency: usize,
    // Pre-allocated RT scratch buffers (zero heap allocation inside process_block)
    trk_l: Vec<f32>,
    trk_r: Vec<f32>,
    rev_bus_l: Vec<f32>,
    rev_bus_r: Vec<f32>,
    del_bus_l: Vec<f32>,
    del_bus_r: Vec<f32>,
    bus_l: [Vec<f32>; 4],
    bus_r: [Vec<f32>; 4],
    cutoff_scratch: Vec<f32>,
    sc_l: Vec<f32>,
    sc_r: Vec<f32>,
    last_sample_end: Option<u64>,
}

fn resolve_asset_path(raw: &str, project_dir: &Path, workspace_root: &Path) -> Option<PathBuf> {
    let p = PathBuf::from(raw);
    if p.is_absolute() && p.is_file() {
        return Some(p);
    }
    let in_proj = project_dir.join(&p);
    if in_proj.is_file() {
        return Some(in_proj);
    }
    let in_ws = workspace_root.join(&p);
    if in_ws.is_file() {
        return Some(in_ws);
    }
    if let Some(name) = p.file_name() {
        let in_proj_audio = project_dir.join("assets").join("audio").join(name);
        if in_proj_audio.is_file() {
            return Some(in_proj_audio);
        }
    }
    None
}

fn load_drum_kit(
    kit_name: &str,
    workspace_root: &Path,
    sample_rate: u32,
) -> (Vec<Arc<StereoSampleBuffer>>, HashMap<String, usize>) {
    let mut buffers = Vec::new();
    let mut map = HashMap::new();
    let kit_dir = workspace_root
        .join("assets")
        .join("samples")
        .join("kits")
        .join(kit_name);

    let fallback_dir = workspace_root
        .join("assets")
        .join("samples")
        .join("kits")
        .join("synthpop_80s");

    let target_dir = if kit_dir.is_dir() {
        kit_dir
    } else if fallback_dir.is_dir() {
        fallback_dir
    } else {
        return (buffers, map);
    };

    if let Ok(entries) = fs::read_dir(&target_dir) {
        let mut paths: Vec<PathBuf> = entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.is_file())
            .collect();
        paths.sort();
        for p in paths {
            let Some(stem) = p.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            if let Ok(mut decoded) = decode_audio_file(&p) {
                if decoded.sample_rate != sample_rate {
                    decoded = resample_stereo(&decoded, sample_rate);
                }
                let key = stem.trim().to_ascii_lowercase();
                let idx = buffers.len();
                buffers.push(Arc::new(StereoSampleBuffer::new(
                    decoded.left,
                    decoded.right,
                    sample_rate,
                )));
                map.insert(key, idx);
            }
        }
    }
    (buffers, map)
}

fn collect_midi_events(
    track: &Track,
    bpm: f64,
    total_beats: f64,
    sample_rate: u32,
    drum_key_map: Option<&HashMap<String, usize>>,
) -> Vec<ScheduledEvent> {
    let spb = 60.0 / bpm.max(20.0);
    let sr_f = f64::from(sample_rate.max(8000));
    let mut events = Vec::new();

    for clip in &track.clips {
        if clip.clip_type != "midi" || clip.muted {
            continue;
        }
        let clip_gain = clip.gain.clamp(0.0, 2.0);
        let fade_in = clip.fade_in_beats.max(0.0);
        let fade_out = clip.fade_out_beats.max(0.0);
        for n in &clip.notes {
            if n.start_beat < 0.0 || n.start_beat >= clip.duration_beats {
                continue;
            }
            let abs_start = clip.start_beat + n.start_beat;
            let dur = n
                .duration_beat
                .min((clip.duration_beats - n.start_beat).max(0.05))
                .max(0.02);
            let mut scale = clip_gain;
            if fade_in > 0.01 && n.start_beat < fade_in {
                scale *= (n.start_beat / fade_in).max(0.12);
            }
            if fade_out > 0.01 && n.start_beat > clip.duration_beats - fade_out {
                scale *= ((clip.duration_beats - n.start_beat) / fade_out).max(0.12);
            }
            let vel = ((f64::from(n.velocity) * scale).round() as i32).clamp(1, 127);
            let on_sample = (abs_start.max(0.0) * spb * sr_f).round() as u64;
            let off_sample = ((abs_start + dur).max(0.0) * spb * sr_f).round() as u64;

            let drum_idx = drum_key_map.and_then(|m| {
                let k = midi_note_to_drum_key(n.pitch);
                m.get(k).copied().or_else(|| m.get("kick").copied())
            });

            events.push(ScheduledEvent {
                sample: on_sample,
                kind: EventKind::NoteOn,
                pitch: n.pitch,
                velocity: vel,
                drum_key_idx: drum_idx,
            });
            events.push(ScheduledEvent {
                sample: off_sample.max(on_sample + 1),
                kind: EventKind::NoteOff,
                pitch: n.pitch,
                velocity: 0,
                drum_key_idx: drum_idx,
            });
        }
    }

    // Expand step sequencer patterns across the arrangement when present
    if let Some(ref seq) = track.step_sequencer {
        let steps_len = seq.length.max(1);
        let step_beats = 0.25_f64; // 16th-note grid
        let pattern_beats = (steps_len as f64) * step_beats;
        let swing = seq.swing.clamp(0.0, 0.45);
        let num_cycles = ((total_beats / pattern_beats).ceil() as usize).max(1);

        for lane in &seq.lanes {
            let key_lower = lane.sample_key.trim().to_ascii_lowercase();
            let drum_idx = drum_key_map.and_then(|m| {
                m.get(&key_lower)
                    .copied()
                    .or_else(|| m.get(midi_note_to_drum_key(lane.midi_note)).copied())
            });

            for cycle in 0..num_cycles {
                let cycle_start = (cycle as f64) * pattern_beats;
                for (step_idx, &active) in lane.steps.iter().take(steps_len).enumerate() {
                    if !active {
                        continue;
                    }
                    let swing_offset = if step_idx % 2 == 1 {
                        swing * step_beats
                    } else {
                        0.0
                    };
                    let beat = cycle_start + (step_idx as f64) * step_beats + swing_offset;
                    if beat >= total_beats {
                        break;
                    }
                    let vel = lane
                        .velocities
                        .get(step_idx)
                        .copied()
                        .unwrap_or(105)
                        .clamp(1, 127);
                    let on_sample = (beat.max(0.0) * spb * sr_f).round() as u64;
                    let off_sample = on_sample + ((0.2 * spb * sr_f).round() as u64).max(16);
                    events.push(ScheduledEvent {
                        sample: on_sample,
                        kind: EventKind::NoteOn,
                        pitch: lane.midi_note,
                        velocity: vel,
                        drum_key_idx: drum_idx,
                    });
                    events.push(ScheduledEvent {
                        sample: off_sample,
                        kind: EventKind::NoteOff,
                        pitch: lane.midi_note,
                        velocity: 0,
                        drum_key_idx: drum_idx,
                    });
                }
            }
        }
    }

    // Stable deterministic ordering: sample time, NoteOff before NoteOn on identical sample
    events.sort_by(|a, b| {
        a.sample.cmp(&b.sample).then_with(|| {
            let ka = matches!(a.kind, EventKind::NoteOn) as u8;
            let kb = matches!(b.kind, EventKind::NoteOn) as u8;
            ka.cmp(&kb)
        })
    });
    events
}

fn detect_sidechain_source(track: &Track, id_to_idx: &HashMap<String, usize>) -> SidechainSource {
    for fx in &track.fx {
        if !fx.enabled || !fx.fx_type.trim().eq_ignore_ascii_case("compressor") {
            continue;
        }
        if let Some(tid) = fx.params.get("sidechain_track_id").and_then(Value::as_str)
            && let Some(&idx) = id_to_idx.get(tid)
        {
            return SidechainSource::TrackIndex(idx);
        }
        if let Some(bus_name) = fx.params.get("sidechain_bus").and_then(Value::as_str)
            && !bus_name.trim().is_empty()
        {
            return SidechainSource::Bus(BusId::from_str(bus_name));
        }
    }
    SidechainSource::None
}

fn compile_track_audio_clips(
    trk: &Track,
    project_dir: &Path,
    workspace_root: &Path,
    bpm: f64,
    sr: u32,
    asset_cache: Option<&AudioAssetCache>,
) -> Vec<CompiledAudioClip> {
    let mut clips = Vec::new();
    for c in &trk.clips {
        if c.clip_type != "audio" || c.muted {
            continue;
        }
        let chosen = if c.use_processed && c.processed_audio_path.is_some() {
            c.processed_audio_path.as_deref()
        } else {
            c.raw_audio_path.as_deref()
        };
        let Some(path_str) = chosen else {
            continue;
        };
        let Some(abs_path) = resolve_asset_path(path_str, project_dir, workspace_root) else {
            continue;
        };
        if let Some(cache) = asset_cache {
            if let Some((start_sample, buffer)) = cache.get_or_render_clip(&abs_path, c, bpm, sr) {
                let len = buffer.left.len().min(buffer.right.len()) as u64;
                if len > 0 {
                    clips.push(CompiledAudioClip {
                        start_sample,
                        end_sample: start_sample + len,
                        buffer,
                    });
                }
            }
        } else if let Ok(mut dec) = decode_audio_file(&abs_path) {
            if dec.sample_rate != sr {
                dec = resample_stereo(&dec, sr);
            }
            let spec = ClipPlaybackSpec::from_clip(c, bpm, sr);
            let (cl_l, cl_r) = render_clip(&dec.left, &dec.right, &spec, sr);
            let len = cl_l.len().min(cl_r.len()) as u64;
            if len > 0 {
                let start_sample = spec.start_sample as u64;
                clips.push(CompiledAudioClip {
                    start_sample,
                    end_sample: start_sample + len,
                    buffer: Arc::new(StereoSampleBuffer::new(cl_l, cl_r, sr)),
                });
            }
        }
    }
    clips
}

impl GraphRenderer {
    /// Compile a full [`ProjectState`] into an allocation-free real-time / offline audio graph.
    pub fn compile(
        project: &ProjectState,
        project_dir: &Path,
        workspace_root: &Path,
        sample_rate: u32,
        sf2_cache: Option<&Sf2Cache>,
    ) -> Self {
        Self::compile_cached(project, project_dir, workspace_root, sample_rate, sf2_cache, None)
    }

    /// Compile a full [`ProjectState`] reusing both [`Sf2Cache`] and [`AudioAssetCache`] so
    /// live edits rebuild in milliseconds without re-decoding or resampling unchanged WAV assets.
    pub fn compile_cached(
        project: &ProjectState,
        project_dir: &Path,
        workspace_root: &Path,
        sample_rate: u32,
        sf2_cache: Option<&Sf2Cache>,
        asset_cache: Option<&AudioAssetCache>,
    ) -> Self {
        let sr = sample_rate.clamp(16_000, 192_000);
        let bpm = project.transport.bpm.clamp(20.0, 300.0);
        let total_beats = compute_project_total_beats(project);
        let any_solo = project.tracks.iter().any(|t| t.solo);

        let local_cache = Sf2Cache::new();
        let cache = sf2_cache.unwrap_or(&local_cache);

        let id_to_idx: HashMap<String, usize> = project
            .tracks
            .iter()
            .enumerate()
            .map(|(i, t)| (t.id.clone(), i))
            .collect();

        let mut compiled_tracks = Vec::with_capacity(project.tracks.len());
        let mut max_track_latency = 0_usize;

        for trk in &project.tracks {
            let audible = (!trk.mute) && (!any_solo || trk.solo);
            let engine_kind = trk.instrument.engine.trim().to_ascii_lowercase();
            let trk_kind = trk.track_type.trim().to_ascii_lowercase();

            // Always compile any `type == "audio"` clips on this track (supports hybrid MIDI+audio tracks).
            let audio_clips = compile_track_audio_clips(
                trk,
                project_dir,
                workspace_root,
                bpm,
                sr,
                asset_cache,
            );

            let (source, events) = if trk_kind == "audio" || engine_kind == "audio" {
                (TrackSource::AudioOnly, Vec::new())
            } else if trk_kind == "drums" || engine_kind == "drums" {
                let (kit_samples, key_to_idx) = if let Some(ac) = asset_cache {
                    ac.get_or_load_drum_kit(&trk.instrument.drum_kit, workspace_root, sr)
                } else {
                    load_drum_kit(&trk.instrument.drum_kit, workspace_root, sr)
                };
                let evs = collect_midi_events(trk, bpm, total_beats, sr, Some(&key_to_idx));
                (
                    TrackSource::Drums {
                        player: SamplePlayer::new(sr),
                        kit_samples,
                        key_to_idx,
                    },
                    evs,
                )
            } else if engine_kind == "sampler" {
                let sample = trk
                    .instrument
                    .sample_path
                    .as_deref()
                    .and_then(|p| resolve_asset_path(p, project_dir, workspace_root))
                    .and_then(|p| {
                        if let Some(ac) = asset_cache {
                            ac.get_or_decode(&p, sr).ok()
                        } else {
                            decode_audio_file(&p).ok().map(|mut dec| {
                                if dec.sample_rate != sr {
                                    dec = resample_stereo(&dec, sr);
                                }
                                Arc::new(StereoSampleBuffer::new(dec.left, dec.right, sr))
                            })
                        }
                    });
                let evs = collect_midi_events(trk, bpm, total_beats, sr, None);
                (
                    TrackSource::ChromaticSampler {
                        player: SamplePlayer::new(sr),
                        sample,
                        root_note: trk.instrument.sample_root_note,
                    },
                    evs,
                )
            } else if trk_kind == "sf2" || engine_kind == "sf2" {
                let sf2_rel = trk
                    .instrument
                    .sf2_path
                    .as_deref()
                    .unwrap_or("assets/soundfonts/AetherStudio_GM_Starter.sf2");
                let resolved_sf2 = resolve_asset_path(sf2_rel, project_dir, workspace_root)
                    .or_else(|| {
                        resolve_asset_path(
                            "assets/soundfonts/AetherStudio_GM_Starter.sf2",
                            project_dir,
                            workspace_root,
                        )
                    });
                let evs = collect_midi_events(trk, bpm, total_beats, sr, None);
                let loaded_sf2 = match resolved_sf2 {
                    Some(ref sf_path) => match cache.get_or_load(sf_path) {
                        Ok(sf_arc) => match Sf2Synth::new(sf_arc, sr) {
                            Ok(mut synth) => {
                                synth.select_bank_program(
                                    trk.instrument.sf2_bank,
                                    trk.instrument.sf2_program,
                                );
                                Some(synth)
                            }
                            Err(e) => {
                                eprintln!(
                                    "[virgo-media] SF2 synth init failed for '{}' ({}): {e}",
                                    trk.name,
                                    sf_path.display()
                                );
                                None
                            }
                        },
                        Err(e) => {
                            eprintln!(
                                "[virgo-media] SF2 load failed for '{}' ({}): {e}",
                                trk.name,
                                sf_path.display()
                            );
                            None
                        }
                    },
                    None => {
                        eprintln!(
                            "[virgo-media] SF2 file not found for '{}': '{}' (workspace: '{}')",
                            trk.name,
                            sf2_rel,
                            workspace_root.display()
                        );
                        None
                    }
                };
                if let Some(synth) = loaded_sf2 {
                    (TrackSource::Sf2(Box::new(synth)), evs)
                } else {
                    (
                        TrackSource::PolySynth(Box::new(PolySynth::new(
                            trk.instrument.synth.clone(),
                            sr,
                        ))),
                        evs,
                    )
                }
            } else {
                let evs = collect_midi_events(trk, bpm, total_beats, sr, None);
                (
                    TrackSource::PolySynth(Box::new(PolySynth::new(
                        trk.instrument.synth.clone(),
                        sr,
                    ))),
                    evs,
                )
            };

            let fx = FxChain::from_modules(&trk.fx, bpm, sr);
            max_track_latency = max_track_latency.max(fx.latency_samples());
            let sidechain = detect_sidechain_source(trk, &id_to_idx);
            let vol_f32 = trk.volume.clamp(0.0, 2.0) as f32;
            let pan_f32 = trk.pan.clamp(-1.0, 1.0) as f32;
            let pan_rad = (f64::from(pan_f32) + 1.0) * 0.25 * PI;
            let init_gl = (pan_rad.cos() * SQRT_2) as f32;
            let init_gr = (pan_rad.sin() * SQRT_2) as f32;

            compiled_tracks.push(CompiledTrack {
                id: trk.id.clone(),
                name: trk.name.clone(),
                bus: BusId::from_str(&trk.bus),
                audible,
                armed: trk.armed,
                volume: vol_f32,
                pan: pan_f32,
                send_reverb: trk.send_reverb.clamp(0.0, 1.0) as f32,
                send_delay: trk.send_delay.clamp(0.0, 1.0) as f32,
                smooth_vol: vol_f32,
                smooth_gl: init_gl,
                smooth_gr: init_gr,
                source,
                audio_clips,
                events,
                event_cursor: 0,
                fx,
                pdc: DelayCompensator::new(0),
                sidechain,
                auto_volume: CompiledAutomation::from_lanes(&trk.automation, "volume", bpm, sr),
                auto_pan: CompiledAutomation::from_lanes(&trk.automation, "pan", bpm, sr),
                auto_reverb: CompiledAutomation::from_lanes(&trk.automation, "reverb_send", bpm, sr),
                auto_delay: CompiledAutomation::from_lanes(&trk.automation, "delay_send", bpm, sr),
                auto_cutoff: CompiledAutomation::from_lanes(
                    &trk.automation,
                    "filter_cutoff",
                    bpm,
                    sr,
                ),
            });
        }

        // Lead-based PDC: compensate tracks with lower latency so all tracks arrive aligned!
        for t in &mut compiled_tracks {
            let deficit = max_track_latency.saturating_sub(t.fx.latency_samples());
            t.pdc = DelayCompensator::new(deficit);
        }

        // Topological 2-pass order: non-sidechained tracks first so bus key buffers are populated!
        let mut pass_order = Vec::with_capacity(compiled_tracks.len());
        for (i, t) in compiled_tracks.iter().enumerate() {
            if matches!(t.sidechain, SidechainSource::None) {
                pass_order.push(i);
            }
        }
        for (i, t) in compiled_tracks.iter().enumerate() {
            if !matches!(t.sidechain, SidechainSource::None) {
                pass_order.push(i);
            }
        }

        let mut rev_params = project.send_reverb_params.clone();
        rev_params.insert("mix".into(), Value::from(1.0));
        let rev_mod = FXModule {
            id: "bus_reverb_return".into(),
            fx_type: "reverb".into(),
            enabled: true,
            params: rev_params,
        };
        let reverb_return = FxProcessor::from_module(&rev_mod, bpm, sr)
            .unwrap_or_else(|| FxProcessor::new_fallback_reverb(sr));

        let mut del_params = project.send_delay_params.clone();
        del_params.insert("mix".into(), Value::from(1.0));
        let del_mod = FXModule {
            id: "bus_delay_return".into(),
            fx_type: "delay".into(),
            enabled: true,
            params: del_params,
        };
        let delay_return = FxProcessor::from_module(&del_mod, bpm, sr)
            .unwrap_or_else(|| FxProcessor::new_fallback_delay(bpm, sr));

        let master_fx = FxChain::from_modules(&project.master_fx, bpm, sr);

        let init_mv = project.transport.master_volume.clamp(0.0, 2.0) as f32;
        Self {
            sample_rate: sr,
            bpm,
            master_volume: init_mv,
            smooth_master_volume: init_mv,
            tracks: compiled_tracks,
            pass_order,
            reverb_return,
            delay_return,
            master_fx,
            max_track_latency,
            trk_l: vec![0.0; MAX_SCRATCH_FRAMES],
            trk_r: vec![0.0; MAX_SCRATCH_FRAMES],
            rev_bus_l: vec![0.0; MAX_SCRATCH_FRAMES],
            rev_bus_r: vec![0.0; MAX_SCRATCH_FRAMES],
            del_bus_l: vec![0.0; MAX_SCRATCH_FRAMES],
            del_bus_r: vec![0.0; MAX_SCRATCH_FRAMES],
            bus_l: [
                vec![0.0; MAX_SCRATCH_FRAMES],
                vec![0.0; MAX_SCRATCH_FRAMES],
                vec![0.0; MAX_SCRATCH_FRAMES],
                vec![0.0; MAX_SCRATCH_FRAMES],
            ],
            bus_r: [
                vec![0.0; MAX_SCRATCH_FRAMES],
                vec![0.0; MAX_SCRATCH_FRAMES],
                vec![0.0; MAX_SCRATCH_FRAMES],
                vec![0.0; MAX_SCRATCH_FRAMES],
            ],
            cutoff_scratch: vec![0.0; MAX_SCRATCH_FRAMES],
            sc_l: vec![0.0; MAX_SCRATCH_FRAMES],
            sc_r: vec![0.0; MAX_SCRATCH_FRAMES],
            last_sample_end: None,
        }
    }

    #[must_use]
    pub fn sample_rate(&self) -> u32 {
        self.sample_rate
    }

    #[must_use]
    pub fn max_track_latency(&self) -> usize {
        self.max_track_latency
    }

    #[must_use]
    pub fn track_ids(&self) -> Vec<String> {
        self.tracks.iter().map(|t| t.id.clone()).collect()
    }

    fn reset_all_voices_and_cursors(&mut self, sample_pos: u64) {
        for t in &mut self.tracks {
            match &mut t.source {
                TrackSource::PolySynth(s) => s.all_notes_off(),
                TrackSource::Sf2(s) => s.all_notes_off(false),
                TrackSource::Drums { player, .. } => player.stop_all(),
                TrackSource::ChromaticSampler { player, .. } => player.stop_all(),
                TrackSource::AudioOnly => {}
            }
            t.event_cursor = t.events.partition_point(|e| e.sample < sample_pos);
        }
        self.last_sample_end = Some(sample_pos);
    }

    fn dispatch_event_to_source(source: &mut TrackSource, ev: &ScheduledEvent) {
        match source {
            TrackSource::PolySynth(s) => match ev.kind {
                EventKind::NoteOn => s.note_on(ev.pitch, ev.velocity),
                EventKind::NoteOff => s.note_off(ev.pitch),
            },
            TrackSource::Sf2(s) => match ev.kind {
                EventKind::NoteOn => s.note_on(0, ev.pitch, ev.velocity),
                EventKind::NoteOff => s.note_off(0, ev.pitch),
            },
            TrackSource::Drums {
                player,
                kit_samples,
                ..
            } => {
                if ev.kind == EventKind::NoteOn
                    && let Some(idx) = ev.drum_key_idx
                    && let Some(buf) = kit_samples.get(idx)
                {
                    player.trigger_oneshot(Arc::clone(buf), ev.velocity, 0.0, DRUM_ONESHOT_GAIN);
                }
            }
            TrackSource::ChromaticSampler {
                player,
                sample,
                root_note,
            } => match ev.kind {
                EventKind::NoteOn => {
                    if let Some(buf) = sample {
                        player.trigger_pitched(
                            Arc::clone(buf),
                            ev.pitch,
                            *root_note,
                            ev.velocity,
                            0.0,
                            0.9,
                        );
                    }
                }
                EventKind::NoteOff => player.note_off(ev.pitch),
            },
            TrackSource::AudioOnly => {}
        }
    }

    /// Process a single stereo block starting at timeline `start_sample` (allocation-free).
    pub fn process_block_at(
        &mut self,
        left: &mut [f32],
        right: &mut [f32],
        start_sample: u64,
        playing: bool,
        track_peaks_out: &mut [(f32, f32)],
        mut stem_sink: Option<&mut StemCollector>,
    ) {
        let total = left.len().min(right.len());
        if total == 0 {
            return;
        }
        // Handle sub-chunks if caller ever passes > MAX_SCRATCH_FRAMES without heap alloc
        let mut offset = 0;
        while offset < total {
            let n = (total - offset).min(MAX_SCRATCH_FRAMES);
            self.process_subblock(
                &mut left[offset..offset + n],
                &mut right[offset..offset + n],
                start_sample + offset as u64,
                playing,
                track_peaks_out,
                stem_sink.as_deref_mut(),
            );
            offset += n;
        }
    }

    fn process_subblock(
        &mut self,
        left: &mut [f32],
        right: &mut [f32],
        start_sample: u64,
        playing: bool,
        track_peaks_out: &mut [(f32, f32)],
        mut stem_sink: Option<&mut StemCollector>,
    ) {
        let n = left.len().min(right.len());
        left[..n].fill(0.0);
        right[..n].fill(0.0);
        self.rev_bus_l[..n].fill(0.0);
        self.rev_bus_r[..n].fill(0.0);
        self.del_bus_l[..n].fill(0.0);
        self.del_bus_r[..n].fill(0.0);
        for b in 0..4 {
            self.bus_l[b][..n].fill(0.0);
            self.bus_r[b][..n].fill(0.0);
        }

        // If timeline jumped (loop wrap or seek), reposition cursors cleanly
        if playing && self.last_sample_end != Some(start_sample) {
            self.reset_all_voices_and_cursors(start_sample);
        }

        let block_end = start_sample + n as u64;

        for pass_i in 0..self.pass_order.len() {
            let trk_idx = self.pass_order[pass_i];
            let trk_audible = self.tracks[trk_idx].audible;
            if !trk_audible {
                if let Some(ref mut sink) = stem_sink
                    && let Some((_, sl, sr)) = sink.track_stems.get_mut(trk_idx)
                {
                    sl.resize(sl.len() + n, 0.0);
                    sr.resize(sr.len() + n, 0.0);
                }
                continue;
            }

            // Capture external sidechain key buffer before mutably borrowing track
            let has_sc = match self.tracks[trk_idx].sidechain {
                SidechainSource::None => false,
                SidechainSource::Bus(b) => {
                    let bi = b as usize;
                    self.sc_l[..n].copy_from_slice(&self.bus_l[bi][..n]);
                    self.sc_r[..n].copy_from_slice(&self.bus_r[bi][..n]);
                    true
                }
                SidechainSource::TrackIndex(src_idx) => {
                    let src_bus = self.tracks.get(src_idx).map(|t| t.bus as usize).unwrap_or(0);
                    self.sc_l[..n].copy_from_slice(&self.bus_l[src_bus][..n]);
                    self.sc_r[..n].copy_from_slice(&self.bus_r[src_bus][..n]);
                    true
                }
            };

            let trk = &mut self.tracks[trk_idx];
            self.trk_l[..n].fill(0.0);
            self.trk_r[..n].fill(0.0);

            // 1. Render MIDI instrument (Synths / SF2 / Drums / Sampler) when present
            if !matches!(trk.source, TrackSource::AudioOnly) {
                let mut pos = 0_usize;
                while pos < n {
                    let cur_abs = start_sample + pos as u64;
                    if playing {
                        while trk.event_cursor < trk.events.len()
                            && trk.events[trk.event_cursor].sample <= cur_abs
                        {
                            let ev = trk.events[trk.event_cursor];
                            Self::dispatch_event_to_source(&mut trk.source, &ev);
                            trk.event_cursor += 1;
                        }
                    }
                    let next_ev_rel = if playing && trk.event_cursor < trk.events.len() {
                        let ev_s = trk.events[trk.event_cursor].sample;
                        if ev_s < block_end {
                            ((ev_s - start_sample) as usize).max(pos + 1).min(n)
                        } else {
                            n
                        }
                    } else {
                        n
                    };
                    let seg_len = next_ev_rel - pos;
                    match &mut trk.source {
                        TrackSource::PolySynth(s) => {
                            if let Some(ref auto_cut) = trk.auto_cutoff {
                                for i in 0..seg_len {
                                    // `PolySynth::process_block_with_cutoff` expects normalized [0.0, 1.0]!
                                    self.cutoff_scratch[i] =
                                        auto_cut.eval_at(cur_abs + i as u64).clamp(0.0, 1.0);
                                }
                                s.process_block_with_cutoff(
                                    &mut self.trk_l[pos..next_ev_rel],
                                    &mut self.trk_r[pos..next_ev_rel],
                                    Some(&self.cutoff_scratch[..seg_len]),
                                );
                            } else {
                                s.process_block(
                                    &mut self.trk_l[pos..next_ev_rel],
                                    &mut self.trk_r[pos..next_ev_rel],
                                );
                            }
                        }
                        TrackSource::Sf2(s) => {
                            s.process_block(
                                &mut self.trk_l[pos..next_ev_rel],
                                &mut self.trk_r[pos..next_ev_rel],
                            );
                        }
                        TrackSource::Drums { player, .. }
                        | TrackSource::ChromaticSampler { player, .. } => {
                            player.process_block(
                                &mut self.trk_l[pos..next_ev_rel],
                                &mut self.trk_r[pos..next_ev_rel],
                            );
                        }
                        TrackSource::AudioOnly => {}
                    }
                    pos = next_ev_rel;
                }
            }

            // 2. Mix any audio clips on this track (supports pure audio AND hybrid MIDI+audio tracks)
            if playing && !trk.audio_clips.is_empty() {
                for clip in &trk.audio_clips {
                    if clip.end_sample <= start_sample || clip.start_sample >= block_end {
                        continue;
                    }
                    let ov_start = clip.start_sample.max(start_sample);
                    let ov_end = clip.end_sample.min(block_end);
                    let dst_off = (ov_start - start_sample) as usize;
                    let src_off = (ov_start - clip.start_sample) as usize;
                    let count = (ov_end - ov_start) as usize;
                    let src_l = &clip.buffer.left;
                    let src_r = &clip.buffer.right;
                    for i in 0..count {
                        self.trk_l[dst_off + i] += src_l[src_off + i];
                        self.trk_r[dst_off + i] += src_r[src_off + i];
                    }
                }
            }

            // Track insert FX (with optional external sidechain key!)
            let sc_opt = if has_sc {
                Some((&self.sc_l[..n], &self.sc_r[..n]))
            } else {
                None
            };
            trk.fx
                .process_block_with_sidechain(&mut self.trk_l[..n], &mut self.trk_r[..n], sc_opt);

            // Lead-based Plugin Delay Compensation (PDC)
            trk.pdc
                .process_in_place(&mut self.trk_l[..n], &mut self.trk_r[..n]);

            // Fader volume, constant-power pan, send taps, and track peak meters
            let mut pk_l = 0.0_f32;
            let mut pk_r = 0.0_f32;
            let bus_idx = trk.bus as usize;

            let static_pan_rad = (f64::from(trk.pan.clamp(-1.0, 1.0)) + 1.0) * 0.25 * PI;
            let target_gl = (static_pan_rad.cos() * SQRT_2) as f32;
            let target_gr = (static_pan_rad.sin() * SQRT_2) as f32;
            let target_vol = trk.volume;
            let smooth_c = 0.006_f32;
            let vol_needs_smooth = (trk.smooth_vol - target_vol).abs() > 1e-5;
            let pan_needs_smooth = (trk.smooth_gl - target_gl).abs() > 1e-5
                || (trk.smooth_gr - target_gr).abs() > 1e-5;

            for i in 0..n {
                let abs_s = start_sample + i as u64;
                let vol = if let Some(ref av) = trk.auto_volume {
                    av.eval_at(abs_s).clamp(0.0, 1.5) * 1.5
                } else if vol_needs_smooth {
                    trk.smooth_vol += (target_vol - trk.smooth_vol) * smooth_c;
                    trk.smooth_vol
                } else {
                    trk.smooth_vol = target_vol;
                    target_vol
                };
                let (gl, gr) = if let Some(ref ap) = trk.auto_pan {
                    let pr = f64::from(ap.eval_at(abs_s).clamp(0.0, 1.0)) * 0.5 * PI;
                    ((pr.cos() * SQRT_2) as f32, (pr.sin() * SQRT_2) as f32)
                } else if pan_needs_smooth {
                    trk.smooth_gl += (target_gl - trk.smooth_gl) * smooth_c;
                    trk.smooth_gr += (target_gr - trk.smooth_gr) * smooth_c;
                    (trk.smooth_gl, trk.smooth_gr)
                } else {
                    trk.smooth_gl = target_gl;
                    trk.smooth_gr = target_gr;
                    (target_gl, target_gr)
                };
                let sl = self.trk_l[i] * vol * gl;
                let sr = self.trk_r[i] * vol * gr;
                self.trk_l[i] = sl;
                self.trk_r[i] = sr;

                pk_l = pk_l.max(sl.abs());
                pk_r = pk_r.max(sr.abs());

                left[i] += sl;
                right[i] += sr;
                self.bus_l[bus_idx][i] += sl;
                self.bus_r[bus_idx][i] += sr;

                let rev_amt = trk
                    .auto_reverb
                    .as_ref()
                    .map_or(trk.send_reverb, |a| a.eval_at(abs_s).clamp(0.0, 1.0));
                let del_amt = trk
                    .auto_delay
                    .as_ref()
                    .map_or(trk.send_delay, |a| a.eval_at(abs_s).clamp(0.0, 1.0));
                self.rev_bus_l[i] += sl * rev_amt;
                self.rev_bus_r[i] += sr * rev_amt;
                self.del_bus_l[i] += sl * del_amt;
                self.del_bus_r[i] += sr * del_amt;
            }

            if let Some(slot) = track_peaks_out.get_mut(trk_idx) {
                slot.0 = slot.0.max(pk_l);
                slot.1 = slot.1.max(pk_r);
            }
            if let Some(ref mut sink) = stem_sink
                && let Some((_, st_l, st_r)) = sink.track_stems.get_mut(trk_idx)
            {
                st_l.extend_from_slice(&self.trk_l[..n]);
                st_r.extend_from_slice(&self.trk_r[..n]);
            }
        }

        // Accumulate bus stems for offline export / analysis
        if let Some(ref mut sink) = stem_sink {
            for b in 0..4 {
                sink.bus_stems[b].0.extend_from_slice(&self.bus_l[b][..n]);
                sink.bus_stems[b].1.extend_from_slice(&self.bus_r[b][..n]);
            }
        }

        // 100% wet Send Return FX buses summed into Master
        self.reverb_return
            .process_block(&mut self.rev_bus_l[..n], &mut self.rev_bus_r[..n], None);
        self.delay_return
            .process_block(&mut self.del_bus_l[..n], &mut self.del_bus_r[..n], None);

        let mv_target = self.master_volume;
        let mv_smooth = (self.smooth_master_volume - mv_target).abs() > 1e-5;
        for i in 0..n {
            let mv = if mv_smooth {
                self.smooth_master_volume += (mv_target - self.smooth_master_volume) * 0.006;
                self.smooth_master_volume
            } else {
                self.smooth_master_volume = mv_target;
                mv_target
            };
            left[i] = (left[i] + self.rev_bus_l[i] * 0.65 + self.del_bus_l[i] * 0.60) * mv;
            right[i] = (right[i] + self.rev_bus_r[i] * 0.65 + self.del_bus_r[i] * 0.60) * mv;
        }

        // Master Insert FX Chain (EQ, glue comp, true-peak lookahead limiter)
        self.master_fx.process_block(&mut left[..n], &mut right[..n]);

        // Safety clamp
        for i in 0..n {
            left[i] = left[i].clamp(-0.995, 0.995);
            right[i] = right[i].clamp(-0.995, 0.995);
        }

        if playing {
            self.last_sample_end = Some(block_end);
        }
    }
}

impl AudioGraphProcessor for GraphRenderer {
    fn process_block(
        &mut self,
        left: &mut [f32],
        right: &mut [f32],
        _sample_rate: u32,
        transport: &TransportSnapshot,
        track_peaks_out: &mut [(f32, f32)],
    ) {
        if (transport.bpm - self.bpm).abs() > 0.01 {
            self.bpm = transport.bpm.clamp(20.0, 300.0);
            self.delay_return.set_bpm(self.bpm);
            self.master_fx.set_bpm(self.bpm);
            for t in &mut self.tracks {
                t.fx.set_bpm(self.bpm);
            }
        }
        let playing_audio = transport.playing && transport.count_in_beats_remaining <= 0.0;
        self.process_block_at(
            left,
            right,
            transport.sample_pos,
            playing_audio,
            track_peaks_out,
            None,
        );
    }

    fn handle_live_midi(&mut self, event: LiveMidiEvent) {
        let pick_target = |tracks: &[CompiledTrack], req: Option<usize>| -> Option<usize> {
            if let Some(i) = req
                && i < tracks.len()
            {
                return Some(i);
            }
            tracks
                .iter()
                .position(|t| t.armed && !matches!(t.source, TrackSource::AudioOnly))
                .or_else(|| {
                    tracks
                        .iter()
                        .position(|t| !matches!(t.source, TrackSource::AudioOnly))
                })
        };

        match event {
            LiveMidiEvent::NoteOn {
                track_index,
                pitch,
                velocity,
            } => {
                if let Some(idx) = pick_target(&self.tracks, track_index) {
                    let trk = &mut self.tracks[idx];
                    let drum_idx = if let TrackSource::Drums { ref key_to_idx, .. } = trk.source {
                        let k = midi_note_to_drum_key(i32::from(pitch));
                        key_to_idx
                            .get(k)
                            .copied()
                            .or_else(|| key_to_idx.get("kick").copied())
                    } else {
                        None
                    };
                    let ev = ScheduledEvent {
                        sample: 0,
                        kind: EventKind::NoteOn,
                        pitch: i32::from(pitch),
                        velocity: i32::from(velocity),
                        drum_key_idx: drum_idx,
                    };
                    Self::dispatch_event_to_source(&mut trk.source, &ev);
                }
            }
            LiveMidiEvent::NoteOff { track_index, pitch } => {
                if let Some(idx) = pick_target(&self.tracks, track_index) {
                    let trk = &mut self.tracks[idx];
                    let ev = ScheduledEvent {
                        sample: 0,
                        kind: EventKind::NoteOff,
                        pitch: i32::from(pitch),
                        velocity: 0,
                        drum_key_idx: None,
                    };
                    Self::dispatch_event_to_source(&mut trk.source, &ev);
                }
            }
            LiveMidiEvent::AllNotesOff => {
                for t in &mut self.tracks {
                    match &mut t.source {
                        TrackSource::PolySynth(s) => s.all_notes_off(),
                        TrackSource::Sf2(s) => s.all_notes_off(false),
                        TrackSource::Drums { player, .. }
                        | TrackSource::ChromaticSampler { player, .. } => player.stop_all(),
                        TrackSource::AudioOnly => {}
                    }
                }
            }
            LiveMidiEvent::ControlChange { cc, value } => {
                if let Some(idx) = pick_target(&self.tracks, None) {
                    match &mut self.tracks[idx].source {
                        TrackSource::PolySynth(s) => s.control_change(cc, value),
                        TrackSource::Sf2(s) => {
                            if cc == 64 {
                                s.set_sustain_cc64(0, value >= 64);
                            } else {
                                s.process_midi_message(0, 0xB0, i32::from(cc), i32::from(value));
                            }
                        }
                        _ => {}
                    }
                }
            }
            LiveMidiEvent::PitchBend { value } => {
                if let Some(idx) = pick_target(&self.tracks, None) {
                    let raw = (i32::from(value) + 8192).clamp(0, 16_383) as u16;
                    match &mut self.tracks[idx].source {
                        TrackSource::PolySynth(s) => s.set_pitch_bend_raw(raw),
                        TrackSource::Sf2(s) => s.set_pitch_bend_raw(0, raw),
                        _ => {}
                    }
                }
            }
        }
    }

    fn on_seek(&mut self, _beat: f64, sample_pos: u64) {
        self.reset_all_voices_and_cursors(sample_pos);
    }

    fn on_stop(&mut self) {
        for t in &mut self.tracks {
            match &mut t.source {
                TrackSource::PolySynth(s) => s.all_notes_off(),
                TrackSource::Sf2(s) => s.all_notes_off(false),
                TrackSource::Drums { player, .. }
                | TrackSource::ChromaticSampler { player, .. } => player.stop_all(),
                TrackSource::AudioOnly => {}
            }
            t.fx.reset();
            t.pdc.reset();
        }
        self.reverb_return.reset();
        self.delay_return.reset();
        self.master_fx.reset();
        self.last_sample_end = None;
    }

    fn apply_live_param(&mut self, update: &LiveParamUpdate) {
        match update {
            LiveParamUpdate::TrackMixer {
                track_index,
                audible,
                armed,
                volume,
                pan,
                send_reverb,
                send_delay,
            } => {
                if let Some(trk) = self.tracks.get_mut(*track_index) {
                    trk.audible = *audible;
                    trk.armed = *armed;
                    if volume.is_finite() {
                        trk.volume = volume.clamp(0.0, 2.0);
                    }
                    if pan.is_finite() {
                        trk.pan = pan.clamp(-1.0, 1.0);
                    }
                    if send_reverb.is_finite() {
                        trk.send_reverb = send_reverb.clamp(0.0, 1.0);
                    }
                    if send_delay.is_finite() {
                        trk.send_delay = send_delay.clamp(0.0, 1.0);
                    }
                }
            }
            LiveParamUpdate::TrackAudible {
                track_index,
                audible,
            } => {
                if let Some(trk) = self.tracks.get_mut(*track_index) {
                    trk.audible = *audible;
                }
            }
            LiveParamUpdate::MasterVolume(vol) => {
                if vol.is_finite() {
                    self.master_volume = vol.clamp(0.0, 2.0);
                }
            }
            LiveParamUpdate::TrackSynth {
                track_index,
                params,
            } => {
                if let Some(trk) = self.tracks.get_mut(*track_index)
                    && let TrackSource::PolySynth(ref mut synth) = trk.source
                {
                    synth.apply_params_rt(params);
                }
            }
        }
    }
}

/// Complete offline render output including master stereo mix, stems, and BS.1770 mix analysis.
#[derive(Debug, Clone)]
pub struct OfflineRenderResult {
    pub master_left: Vec<f32>,
    pub master_right: Vec<f32>,
    pub sample_rate: u32,
    pub track_stems: HashMap<String, (Vec<f32>, Vec<f32>)>,
    pub bus_stems: HashMap<String, (Vec<f32>, Vec<f32>)>,
    pub analysis: MixAnalysis,
}

/// Offline render options matching Virgo Studio's Mix Doctor & Export modal.
#[derive(Debug, Clone)]
pub struct OfflineRenderOptions {
    pub start_beat: f64,
    pub end_beat: Option<f64>,
    pub tail_seconds: f64,
    pub target_lufs: Option<f64>,
    pub sample_rate: u32,
    pub collect_stems: bool,
}

impl Default for OfflineRenderOptions {
    fn default() -> Self {
        Self {
            start_beat: 0.0,
            end_beat: None,
            tail_seconds: 1.6,
            target_lufs: None,
            sample_rate: 44_100,
            collect_stems: true,
        }
    }
}

/// Render a full multi-track [`ProjectState`] offline using the exact same [`GraphRenderer`]
/// block processor that drives live playback (`< -90 dBFS` live vs. offline null-test parity).
pub fn render_project_offline(
    project: &ProjectState,
    project_dir: &Path,
    workspace_root: &Path,
    opts: &OfflineRenderOptions,
    sf2_cache: Option<&Sf2Cache>,
) -> OfflineRenderResult {
    render_project_offline_cached(project, project_dir, workspace_root, opts, sf2_cache, None)
}

/// Same as [`render_project_offline`], but reuses an optional [`AudioAssetCache`] so repeated
/// Mix Doctor / Export / AI Producer previews skip redundant disk decode & resampling.
pub fn render_project_offline_cached(
    project: &ProjectState,
    project_dir: &Path,
    workspace_root: &Path,
    opts: &OfflineRenderOptions,
    sf2_cache: Option<&Sf2Cache>,
    asset_cache: Option<&AudioAssetCache>,
) -> OfflineRenderResult {
    let sr = opts.sample_rate.clamp(16_000, 192_000);
    let bpm = project.transport.bpm.clamp(20.0, 300.0);
    let spb = 60.0 / bpm;
    let song_beats = compute_project_total_beats(project);
    let eff_end_beat = opts
        .end_beat
        .filter(|&e| e.is_finite() && e > opts.start_beat)
        .unwrap_or(song_beats);

    let total_seconds = eff_end_beat * spb + opts.tail_seconds.max(0.0);
    let total_samples = ((total_seconds * f64::from(sr)).round() as usize).max(sr as usize / 4);

    let mut graph = GraphRenderer::compile_cached(
        project,
        project_dir,
        workspace_root,
        sr,
        sf2_cache,
        asset_cache,
    );
    let track_labels: Vec<String> = graph
        .tracks
        .iter()
        .map(|t| format!("{}_{}", t.name, t.id))
        .collect();
    let mut stem_collector = if opts.collect_stems {
        Some(StemCollector::new(track_labels, total_samples))
    } else {
        None
    };

    let mut master_l = vec![0.0_f32; total_samples];
    let mut master_r = vec![0.0_f32; total_samples];
    let mut peaks = vec![(0.0_f32, 0.0_f32); graph.tracks.len()];

    let mut cursor = 0_usize;
    while cursor < total_samples {
        let block = (total_samples - cursor).min(OFFLINE_BLOCK_FRAMES);
        graph.process_block_at(
            &mut master_l[cursor..cursor + block],
            &mut master_r[cursor..cursor + block],
            cursor as u64,
            true,
            &mut peaks,
            stem_collector.as_mut(),
        );
        cursor += block;
    }

    // Slice to requested start_beat..end_beat + tail
    let start_idx = ((opts.start_beat.max(0.0) * spb * f64::from(sr)).round() as usize)
        .min(total_samples.saturating_sub(1));
    if start_idx > 0 {
        master_l.drain(..start_idx);
        master_r.drain(..start_idx);
        if let Some(ref mut sc) = stem_collector {
            for (_, sl, sr_buf) in &mut sc.track_stems {
                if start_idx < sl.len() {
                    sl.drain(..start_idx);
                    sr_buf.drain(..start_idx);
                }
            }
            for (bl, br) in &mut sc.bus_stems {
                if start_idx < bl.len() {
                    bl.drain(..start_idx);
                    br.drain(..start_idx);
                }
            }
        }
    }

    // Optional target loudness normalization (ITU-R BS.1770-4 + -1.0 dBTP brickwall limiter)
    if let Some(target) = opts.target_lufs {
        let peak_now = master_l
            .iter()
            .chain(master_r.iter())
            .fold(0.0_f32, |m, &s| m.max(s.abs()));
        if peak_now > 1e-6 {
            let lufs = measure_lufs_bs1770(&master_l, &master_r, sr);
            if lufs.integrated_lufs.is_finite() && lufs.integrated_lufs > -60.0 {
                let delta_db = (target - lufs.integrated_lufs).clamp(-18.0, 18.0);
                let gain = 10.0_f64.powf(delta_db / 20.0) as f32;
                for s in &mut master_l {
                    *s *= gain;
                }
                for s in &mut master_r {
                    *s *= gain;
                }
                let mut lim_params = Map::new();
                lim_params.insert("ceiling_db".into(), Value::from(-1.0));
                lim_params.insert("threshold_db".into(), Value::from(-1.5));
                lim_params.insert("release_ms".into(), Value::from(75.0));
                let lim_mod = FXModule {
                    id: "export_norm_limiter".into(),
                    fx_type: "limiter".into(),
                    enabled: true,
                    params: lim_params,
                };
                if let Some(mut lim) = FxProcessor::from_module(&lim_mod, bpm, sr) {
                    lim.process_block(&mut master_l, &mut master_r, None);
                }
            }
        }
    }

    for s in &mut master_l {
        *s = s.clamp(-0.995, 0.995);
    }
    for s in &mut master_r {
        *s = s.clamp(-0.995, 0.995);
    }

    let mut track_stems_map = HashMap::new();
    let mut bus_stems_map = HashMap::new();
    if let Some(sc) = stem_collector {
        for (lbl, sl, sr_buf) in sc.track_stems {
            track_stems_map.insert(lbl, (sl, sr_buf));
        }
        let names = [
            BusId::Drums.as_str(),
            BusId::Bass.as_str(),
            BusId::Instruments.as_str(),
            BusId::Vocals.as_str(),
        ];
        for (i, (bl, br)) in sc.bus_stems.into_iter().enumerate() {
            bus_stems_map.insert(names[i].to_string(), (bl, br));
        }
    }

    let bus_slices: Vec<BusStemSlice<'_>> = bus_stems_map
        .iter()
        .map(|(k, (l, r))| (k.as_str(), l.as_slice(), r.as_slice()))
        .collect();
    let analysis = analyze_mix_with_stems(
        &master_l,
        &master_r,
        sr,
        if bus_slices.is_empty() {
            None
        } else {
            Some(&bus_slices)
        },
    );

    OfflineRenderResult {
        master_left: master_l,
        master_right: master_r,
        sample_rate: sr,
        track_stems: track_stems_map,
        bus_stems: bus_stems_map,
        analysis,
    }
}

/// Serializable result returned by [`export_project_audio`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AudioExportResult {
    pub master_path: String,
    pub format: String,
    pub stems: Vec<String>,
    pub analysis: MixAnalysis,
}

/// Options for [`export_project_audio`].
#[derive(Debug, Clone)]
pub struct AudioExportOptions<'a> {
    pub format: &'a str,
    pub target_lufs: Option<f64>,
    pub export_stems: &'a str,
    pub start_beat: f64,
    pub end_beat: Option<f64>,
    pub export_name: Option<&'a str>,
}

impl Default for AudioExportOptions<'_> {
    fn default() -> Self {
        Self {
            format: "wav",
            target_lufs: Some(-14.0),
            export_stems: "none",
            start_beat: 0.0,
            end_beat: None,
            export_name: None,
        }
    }
}

/// Export Master in 24-bit WAV, 24-bit FLAC, or 320 kbps MP3 + optional track/bus stems.
pub fn export_project_audio(
    project: &ProjectState,
    project_dir: &Path,
    workspace_root: &Path,
    output_dir: &Path,
    opts: &AudioExportOptions<'_>,
    sf2_cache: Option<&Sf2Cache>,
) -> Result<AudioExportResult, MediaError> {
    fs::create_dir_all(output_dir)?;
    let render_opts = OfflineRenderOptions {
        start_beat: opts.start_beat,
        end_beat: opts.end_beat,
        tail_seconds: 1.6,
        target_lufs: opts.target_lufs,
        sample_rate: 44_100,
        collect_stems: true,
    };
    let rendered = render_project_offline(project, project_dir, workspace_root, &render_opts, sf2_cache);

    let custom = opts.export_name.map(str::trim).filter(|s| !s.is_empty());
    let base = safe_filename(custom.unwrap_or(&project.name));
    let master_stem = if custom.is_some() {
        base.clone()
    } else {
        format!("{base}_master")
    };
    let fmt_clean = opts.format.trim().trim_start_matches('.').to_ascii_lowercase();

    let master_path = match fmt_clean.as_str() {
        "wav" => {
            let p = output_dir.join(format!("{master_stem}.wav"));
            write_wav(
                &p,
                &rendered.master_left,
                &rendered.master_right,
                rendered.sample_rate,
                WavBitDepth::Pcm24,
            )?;
            p
        }
        "flac" => {
            let p = output_dir.join(format!("{master_stem}.flac"));
            write_flac(
                &p,
                &rendered.master_left,
                &rendered.master_right,
                rendered.sample_rate,
                24,
            )?;
            p
        }
        "mp3" => {
            let p = output_dir.join(format!("{master_stem}.mp3"));
            write_mp3(
                &p,
                &rendered.master_left,
                &rendered.master_right,
                rendered.sample_rate,
                320,
            )?;
            p
        }
        other => {
            return Err(MediaError::UnsupportedFormat(format!(
                "Unsupported audio export format: '{other}'"
            )));
        }
    };

    let mut stem_files = Vec::new();
    let stem_mode = opts.export_stems.trim().to_ascii_lowercase();
    if stem_mode == "tracks" || stem_mode == "both" {
        let dir = output_dir.join(format!("{base}_stems_tracks"));
        fs::create_dir_all(&dir)?;
        for (label, (sl, sr_buf)) in &rendered.track_stems {
            let pk = sl
                .iter()
                .chain(sr_buf.iter())
                .fold(0.0_f32, |m, &s| m.max(s.abs()));
            if pk < 1e-6 {
                continue;
            }
            let sp = dir.join(format!("{}.wav", safe_filename(label)));
            write_wav(&sp, sl, sr_buf, rendered.sample_rate, WavBitDepth::Pcm24)?;
            stem_files.push(sp.to_string_lossy().to_string());
        }
    }
    if stem_mode == "buses" || stem_mode == "both" {
        let dir = output_dir.join(format!("{base}_stems_buses"));
        fs::create_dir_all(&dir)?;
        for (bus_name, (bl, br)) in &rendered.bus_stems {
            let pk = bl
                .iter()
                .chain(br.iter())
                .fold(0.0_f32, |m, &s| m.max(s.abs()));
            if pk < 1e-6 {
                continue;
            }
            let sp = dir.join(format!("{base}_{bus_name}_bus.wav"));
            write_wav(&sp, bl, br, rendered.sample_rate, WavBitDepth::Pcm24)?;
            stem_files.push(sp.to_string_lossy().to_string());
        }
    }

    Ok(AudioExportResult {
        master_path: master_path.to_string_lossy().to_string(),
        format: fmt_clean,
        stems: stem_files,
        analysis: rendered.analysis,
    })
}

/// Bounce a single MIDI clip to a 24-bit WAV asset + normalized waveform peaks.
pub fn bounce_midi_clip_to_wav(
    project: &ProjectState,
    track: &Track,
    clip: &Clip,
    project_dir: &Path,
    workspace_root: &Path,
    dest_wav: &Path,
    sf2_cache: Option<&Sf2Cache>,
) -> Result<(f64, Vec<f64>), MediaError> {
    let mut iso = project.clone();
    let mut iso_trk = track.clone();
    iso_trk.mute = false;
    iso_trk.solo = false;
    iso_trk.send_reverb = 0.0;
    iso_trk.send_delay = 0.0;
    let mut iso_clip = clip.clone();
    iso_clip.start_beat = 0.0;
    iso_clip.muted = false;
    iso_trk.clips = vec![iso_clip];
    iso.tracks = vec![iso_trk];
    iso.master_fx.clear();
    iso.transport.master_volume = 1.0;

    let opts = OfflineRenderOptions {
        start_beat: 0.0,
        end_beat: Some(clip.duration_beats.max(0.5)),
        tail_seconds: 0.6,
        target_lufs: None,
        sample_rate: 44_100,
        collect_stems: false,
    };
    let rendered = render_project_offline(&iso, project_dir, workspace_root, &opts, sf2_cache);
    if let Some(parent) = dest_wav.parent() {
        fs::create_dir_all(parent)?;
    }
    write_wav(
        dest_wav,
        &rendered.master_left,
        &rendered.master_right,
        rendered.sample_rate,
        WavBitDepth::Pcm24,
    )?;

    let peaks: Vec<f64> = compute_waveform_peaks(&rendered.master_left, &rendered.master_right, 160)
        .into_iter()
        .map(f64::from)
        .collect();
    let dur_beats = (rendered.master_left.len() as f64 / f64::from(rendered.sample_rate))
        * (project.transport.bpm.clamp(20.0, 300.0) / 60.0);
    Ok((dur_beats, peaks))
}

trait FallbackFxExt {
    fn new_fallback_reverb(sr: u32) -> Self;
    fn new_fallback_delay(bpm: f64, sr: u32) -> Self;
}

impl FallbackFxExt for FxProcessor {
    fn new_fallback_reverb(sr: u32) -> Self {
        let m = FXModule {
            id: "fallback_reverb".into(),
            fx_type: "reverb".into(),
            enabled: true,
            params: Map::new(),
        };
        if let Some(p) = FxProcessor::from_module(&m, 120.0, sr) {
            return p;
        }
        // Should never happen because "reverb" is built-in; keep zero-panic fallback
        let eq = FXModule {
            id: "fallback_eq".into(),
            fx_type: "eq".into(),
            enabled: false,
            params: Map::new(),
        };
        #[allow(clippy::expect_used)]
        FxProcessor::from_module(&eq, 120.0, sr).unwrap_or_else(|| {
            // Re-try reverb directly (guaranteed Some)
            loop {
                if let Some(p) = FxProcessor::from_module(&m, 120.0, sr) {
                    return p;
                }
            }
        })
    }

    fn new_fallback_delay(bpm: f64, sr: u32) -> Self {
        let m = FXModule {
            id: "fallback_delay".into(),
            fx_type: "delay".into(),
            enabled: true,
            params: Map::new(),
        };
        loop {
            if let Some(p) = FxProcessor::from_module(&m, bpm, sr) {
                return p;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;
    use virgo_model::starter::build_starter_project;

    type TestResult = Result<(), Box<dyn std::error::Error>>;

    #[test]
    fn live_vs_offline_null_test_below_minus_90_dbfs() -> TestResult {
        let tmp = tempdir()?;
        let mut proj = build_starter_project("Null Test", "Synthpop", Some(120.0), None, None, true);
        // Keep only synth tracks (self-contained, deterministic without external wav kits)
        proj.tracks.retain(|t| t.track_type == "midi");
        proj.transport.bpm = 120.0;

        let sr = 44_100_u32;
        let opts = OfflineRenderOptions {
            start_beat: 0.0,
            end_beat: Some(4.0),
            tail_seconds: 0.5,
            target_lufs: None,
            sample_rate: sr,
            collect_stems: true,
        };
        let offline = render_project_offline(&proj, tmp.path(), tmp.path(), &opts, None);
        let n = offline.master_left.len();
        assert!(n > sr as usize);

        // Confirm signal is genuinely audible (not trivial silence!)
        let off_peak = offline
            .master_left
            .iter()
            .chain(offline.master_right.iter())
            .fold(0.0_f32, |m, &s| m.max(s.abs()));
        assert!(
            off_peak > 0.05,
            "Expected non-silent synth render, got peak={off_peak}"
        );

        // Run LIVE block-by-block through AudioGraphProcessor with varying block sizes (128, 256, 512)!
        let mut live_graph = GraphRenderer::compile(&proj, tmp.path(), tmp.path(), sr, None);
        let mut live_l = vec![0.0_f32; n];
        let mut live_r = vec![0.0_f32; n];
        let mut peaks = vec![(0.0_f32, 0.0_f32); live_graph.tracks.len()];
        let block_sizes = [128_usize, 256, 512, 192, 64];
        let mut pos = 0_usize;
        let mut bi = 0_usize;
        while pos < n {
            let bs = block_sizes[bi % block_sizes.len()].min(n - pos);
            bi += 1;
            let tr = TransportSnapshot {
                playing: true,
                recording: false,
                bpm: proj.transport.bpm,
                time_sig_num: 4,
                time_sig_den: 4,
                sample_pos: pos as u64,
                beat_pos: (pos as f64 / f64::from(sr)) * (proj.transport.bpm / 60.0),
                loop_enabled: false,
                loop_start_beat: 0.0,
                loop_end_beat: 16.0,
                metronome_enabled: false,
                count_in_beats_remaining: 0.0,
            };
            live_graph.process_block(
                &mut live_l[pos..pos + bs],
                &mut live_r[pos..pos + bs],
                sr,
                &tr,
                &mut peaks,
            );
            pos += bs;
        }

        // Compute sample-by-sample null-test residual (live - offline)
        let mut max_err = 0.0_f64;
        let mut sq_sum = 0.0_f64;
        for i in 0..n {
            let dl = f64::from(live_l[i]) - f64::from(offline.master_left[i]);
            let dr = f64::from(live_r[i]) - f64::from(offline.master_right[i]);
            max_err = max_err.max(dl.abs()).max(dr.abs());
            sq_sum += 0.5 * (dl * dl + dr * dr);
        }
        let rms_err = (sq_sum / n as f64).sqrt();
        let err_db = if rms_err <= 1e-12 {
            -240.0
        } else {
            20.0 * rms_err.log10()
        };
        assert!(
            err_db < -90.0 && max_err < 1e-4,
            "Live vs offline null test failed! rms_err={err_db:.2} dBFS, max_err={max_err:.6}"
        );
        Ok(())
    }

    #[test]
    fn export_project_audio_writes_wav_flac_mp3_and_stems() -> TestResult {
        let tmp = tempdir()?;
        let mut proj = build_starter_project("Export Test", "Synthpop", Some(120.0), None, None, true);
        proj.tracks.retain(|t| t.track_type == "midi");
        proj.transport.bpm = 120.0;

        for fmt in ["wav", "flac", "mp3"] {
            let out_dir = tmp.path().join(fmt);
            let exp_opts = AudioExportOptions {
                format: fmt,
                target_lufs: Some(-14.0),
                export_stems: if fmt == "wav" { "buses" } else { "none" },
                start_beat: 0.0,
                end_beat: Some(2.0),
                export_name: Some("demo_track"),
            };
            let res = export_project_audio(
                &proj,
                tmp.path(),
                tmp.path(),
                &out_dir,
                &exp_opts,
                None,
            )?;
            let master_p = PathBuf::from(&res.master_path);
            assert!(master_p.is_file(), "Missing exported master for {fmt}");
            assert!(fs::metadata(&master_p)?.len() > 512);
            assert!(!res.analysis.is_silent);
            if fmt == "wav" {
                assert!(!res.stems.is_empty(), "Expected bus stems for wav export");
            }
        }
        Ok(())
    }

    #[test]
    fn hybrid_midi_track_plays_attached_audio_clips() -> TestResult {
        let tmp = tempdir()?;
        let sr = 44_100_u32;
        let n = sr as usize / 2;
        let sine: Vec<f32> = (0..n)
            .map(|i| (2.0 * std::f32::consts::PI * 440.0 * i as f32 / sr as f32).sin() * 0.5)
            .collect();
        let wav_path = tmp.path().join("assets").join("audio").join("vocal_support.wav");
        write_wav(&wav_path, &sine, &sine, sr, WavBitDepth::Pcm16)?;

        let mut proj = build_starter_project("Hybrid", "Custom", Some(120.0), None, None, false);
        let mut trk = Track {
            id: "trk_hybrid".into(),
            name: "Male Support".into(),
            track_type: "midi".into(), // legacy hybrid track: type=midi, engine=synth, holds audio clip
            volume: 0.8,
            ..Track::default()
        };
        trk.instrument.engine = "synth".into();
        trk.clips.push(Clip {
            id: "clip_aud".into(),
            name: "Phrase 1".into(),
            clip_type: "audio".into(),
            start_beat: 0.0,
            duration_beats: 1.0,
            raw_audio_path: Some("assets/audio/vocal_support.wav".into()),
            use_processed: false,
            gain: 1.0,
            ..Clip::default()
        });
        proj.tracks.push(trk);

        let res = render_project_offline(
            &proj,
            tmp.path(),
            tmp.path(),
            &OfflineRenderOptions {
                start_beat: 0.0,
                end_beat: Some(1.0),
                tail_seconds: 0.1,
                target_lufs: None,
                sample_rate: sr,
                collect_stems: false,
            },
            None,
        );
        assert!(
            !res.analysis.is_silent && res.master_left.iter().any(|s| s.abs() > 0.1),
            "Hybrid MIDI track failed to render its attached audio clip"
        );
        Ok(())
    }

    #[test]
    fn cutoff_automation_uses_normalized_range_and_darkens_low_values() -> TestResult {
        let tmp = tempdir()?;
        let sr = 44_100_u32;
        let make_proj = |norm_val: f64| -> ProjectState {
            let mut proj = build_starter_project("AutoCut", "Custom", Some(120.0), None, None, false);
            let mut trk = Track {
                id: "trk_syn".into(),
                track_type: "midi".into(),
                ..Track::default()
            };
            trk.instrument.engine = "synth".into();
            trk.instrument.synth.osc1_wave = "sawtooth".into();
            trk.instrument.synth.filter_env_amount = 0.0;
            trk.instrument.synth.filter_cutoff = 4000.0;
            trk.clips.push(Clip {
                id: "c1".into(),
                name: "Note".into(),
                clip_type: "midi".into(),
                start_beat: 0.0,
                duration_beats: 1.0,
                notes: vec![virgo_model::MidiNote {
                    id: "n1".into(),
                    pitch: 48,
                    start_beat: 0.0,
                    duration_beat: 1.0,
                    velocity: 110,
                    lyric: None,
                }],
                ..Clip::default()
            });
            trk.automation.push(AutomationLane {
                id: "a1".into(),
                target: "filter_cutoff".into(),
                enabled: true,
                points: vec![
                    virgo_model::AutomationPoint { beat: 0.0, value: norm_val },
                    virgo_model::AutomationPoint { beat: 1.0, value: norm_val },
                ],
            });
            proj.tracks.push(trk);
            proj
        };

        let opts = OfflineRenderOptions {
            start_beat: 0.0,
            end_beat: Some(1.0),
            tail_seconds: 0.05,
            target_lufs: None,
            sample_rate: sr,
            collect_stems: false,
        };
        let dark = render_project_offline(&make_proj(0.08), tmp.path(), tmp.path(), &opts, None);
        let bright = render_project_offline(&make_proj(0.95), tmp.path(), tmp.path(), &opts, None);

        // Measure high-frequency derivative energy (brightness proxy)
        let hf_energy = |x: &[f32]| -> f64 {
            x.windows(2)
                .map(|w| {
                    let d = f64::from(w[1] - w[0]);
                    d * d
                })
                .sum::<f64>()
                / (x.len().max(1) as f64)
        };
        let e_dark = hf_energy(&dark.master_left);
        let e_bright = hf_energy(&bright.master_left);
        assert!(
            e_bright > e_dark * 15.0,
            "Cutoff automation did not differentiate dark ({e_dark:.6}) vs bright ({e_bright:.6})"
        );
        Ok(())
    }

    #[test]
    fn live_param_stress_preserves_ringing_voices_and_asset_cache_hits() -> TestResult {
        let tmp = tempdir()?;
        let sr = 48_000_u32;
        let sine: Vec<f32> = (0..22_050)
            .map(|i| (2.0 * std::f32::consts::PI * 330.0 * i as f32 / 44_100.0).sin() * 0.4)
            .collect();
        let wav_path = tmp.path().join("assets").join("audio").join("take.wav");
        write_wav(&wav_path, &sine, &sine, 44_100, WavBitDepth::Pcm16)?;

        let mut proj = build_starter_project("LiveStress", "Synthpop", Some(120.0), None, None, true);
        if let Some(t) = proj.tracks.iter_mut().find(|t| t.track_type == "audio") {
            t.clips.push(Clip {
                id: "clip_take".into(),
                name: "Take".into(),
                clip_type: "audio".into(),
                start_beat: 0.0,
                duration_beats: 1.0,
                raw_audio_path: Some("assets/audio/take.wav".into()),
                ..Clip::default()
            });
        }

        let sf2_cache = Sf2Cache::new();
        let asset_cache = AudioAssetCache::new();
        let _cold = GraphRenderer::compile_cached(
            &proj,
            tmp.path(),
            tmp.path(),
            sr,
            Some(&sf2_cache),
            Some(&asset_cache),
        );
        let t_warm = std::time::Instant::now();
        let mut graph = GraphRenderer::compile_cached(
            &proj,
            tmp.path(),
            tmp.path(),
            sr,
            Some(&sf2_cache),
            Some(&asset_cache),
        );
        let warm_ms = t_warm.elapsed().as_secs_f64() * 1000.0;
        assert!(warm_ms < 250.0, "Warm cached compile too slow: {warm_ms:.2} ms");

        // Trigger a sustained note on the first synth track, then blast 50 live mixer/synth updates
        // and verify zero silence dropouts and fast execution.
        let synth_idx = proj
            .tracks
            .iter()
            .position(|t| t.instrument.engine == "synth")
            .unwrap_or(0);
        graph.handle_live_midi(LiveMidiEvent::NoteOn {
            track_index: Some(synth_idx),
            pitch: 60,
            velocity: 110,
        });
        let mut l = vec![0.0_f32; 256];
        let mut r = vec![0.0_f32; 256];
        let mut peaks = vec![(0.0_f32, 0.0_f32); proj.tracks.len()];
        let tr = TransportSnapshot::from_model(&proj.transport);

        let t_upd = std::time::Instant::now();
        for step in 0..50 {
            let frac = step as f32 / 49.0;
            graph.apply_live_param(&LiveParamUpdate::TrackMixer {
                track_index: synth_idx,
                audible: true,
                armed: true,
                volume: 0.5 + 0.5 * frac,
                pan: -0.4 + 0.8 * frac,
                send_reverb: 0.2,
                send_delay: 0.1,
            });
            graph.apply_live_param(&LiveParamUpdate::MasterVolume(0.85));
            let mut sp = proj.tracks[synth_idx].instrument.synth.clone();
            sp.filter_cutoff = 600.0 + f64::from(frac) * 4000.0;
            graph.apply_live_param(&LiveParamUpdate::TrackSynth {
                track_index: synth_idx,
                params: Box::new(sp),
            });
            graph.process_block(&mut l, &mut r, sr, &tr, &mut peaks);
            let blk_pk = l
                .iter()
                .chain(r.iter())
                .fold(0.0_f32, |a, &b| a.max(b.abs()));
            assert!(
                blk_pk > 1e-3 && blk_pk.is_finite(),
                "Voice dropped out on live param update step {step} (peak={blk_pk})"
            );
        }
        assert!(t_upd.elapsed().as_millis() < 2000);
        Ok(())
    }
}
