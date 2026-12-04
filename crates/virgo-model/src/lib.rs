//! Virgo Studio v2 core serializable DAW data model.
//!
//! 100% backward-compatible with v1 `.virgodaw` / `project.json` files while adding
//! v2 fields (`schema_version`, `permissions`, per-clip `voicebank`, and `plugin_slots`).

pub mod presets;
pub mod starter;
pub mod theory;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashSet;
use uuid::Uuid;

pub const CURRENT_SCHEMA_VERSION: u32 = 2;

pub fn new_id(prefix: &str) -> String {
    let raw = Uuid::new_v4().simple().to_string();
    let short = raw.get(..8).unwrap_or("00000000");
    format!("{prefix}_{short}")
}

pub fn utc_now() -> String {
    Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

fn default_schema_version() -> u32 {
    CURRENT_SCHEMA_VERSION
}

fn default_true() -> bool {
    true
}

fn default_one_f64() -> f64 {
    1.0
}

fn default_bpm() -> f64 {
    118.0
}

fn default_ts_num() -> u32 {
    4
}

fn default_ts_den() -> u32 {
    4
}

fn default_key() -> String {
    "C".to_string()
}

fn default_scale() -> String {
    "minor".to_string()
}

fn default_loop_end() -> f64 {
    16.0
}

fn default_count_in() -> u32 {
    1
}

fn default_master_vol() -> f64 {
    0.85
}

fn default_song_bars() -> u32 {
    16
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum AgentPermissionMode {
    ReadOnly,
    MixOnly,
    SelectedTrack,
    #[default]
    FullArrangement,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AgentPermissions {
    #[serde(default)]
    pub mode: AgentPermissionMode,
    #[serde(default)]
    pub allowed_track_ids: Vec<String>,
}

impl Default for AgentPermissions {
    fn default() -> Self {
        Self {
            mode: AgentPermissionMode::FullArrangement,
            allowed_track_ids: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum TempoCurve {
    #[default]
    Step,
    Ramp,
}

/// Tempo change breakpoint at a musical beat (`960 TPQ` precision).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TempoChange {
    pub beat: f64,
    pub bpm: f64,
    #[serde(default)]
    pub curve: TempoCurve,
}

/// Time-signature change at a musical bar/beat boundary.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TimeSignatureChange {
    pub bar: u32,
    pub numerator: u32,
    pub denominator: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TransportState {
    #[serde(default = "default_bpm")]
    pub bpm: f64,
    #[serde(default = "default_ts_num")]
    pub time_signature_num: u32,
    #[serde(default = "default_ts_den")]
    pub time_signature_den: u32,
    #[serde(default = "default_key")]
    pub key: String,
    #[serde(default = "default_scale")]
    pub scale: String,
    #[serde(default = "default_true")]
    pub loop_enabled: bool,
    #[serde(default)]
    pub loop_start_beat: f64,
    #[serde(default = "default_loop_end")]
    pub loop_end_beat: f64,
    #[serde(default)]
    pub metronome_enabled: bool,
    #[serde(default = "default_count_in")]
    pub count_in_bars: u32,
    #[serde(default = "default_master_vol")]
    pub master_volume: f64,
    #[serde(default = "default_song_bars")]
    pub song_length_bars: u32,
    /// Optional dynamic tempo changes (empty = constant `bpm`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tempo_map: Vec<TempoChange>,
    /// Optional time-signature changes (empty = constant `time_signature_num/den`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub time_sig_map: Vec<TimeSignatureChange>,
}

impl Default for TransportState {
    fn default() -> Self {
        Self {
            bpm: default_bpm(),
            time_signature_num: default_ts_num(),
            time_signature_den: default_ts_den(),
            key: default_key(),
            scale: default_scale(),
            loop_enabled: true,
            loop_start_beat: 0.0,
            loop_end_beat: default_loop_end(),
            metronome_enabled: false,
            count_in_bars: default_count_in(),
            master_volume: default_master_vol(),
            song_length_bars: default_song_bars(),
            tempo_map: Vec::new(),
            time_sig_map: Vec::new(),
        }
    }
}

impl TransportState {
    /// Evaluate instantaneous BPM at `beat`, honoring step and linear-ramp `tempo_map` entries.
    #[must_use]
    pub fn bpm_at_beat(&self, beat: f64) -> f64 {
        let base = self.bpm.clamp(20.0, 300.0);
        if self.tempo_map.is_empty() {
            return base;
        }
        let mut pts = self.tempo_map.clone();
        pts.sort_by(|a, b| a.beat.total_cmp(&b.beat));
        if beat <= pts[0].beat {
            return if pts[0].beat <= 0.0 {
                pts[0].bpm.clamp(20.0, 300.0)
            } else {
                base
            };
        }
        let mut prev_beat = 0.0_f64;
        let mut prev_bpm = base;
        for pt in &pts {
            let pt_bpm = pt.bpm.clamp(20.0, 300.0);
            if beat < pt.beat {
                if pt.curve == TempoCurve::Ramp && pt.beat > prev_beat {
                    let t = ((beat - prev_beat) / (pt.beat - prev_beat)).clamp(0.0, 1.0);
                    return prev_bpm + (pt_bpm - prev_bpm) * t;
                }
                return prev_bpm;
            }
            prev_beat = pt.beat;
            prev_bpm = pt_bpm;
        }
        prev_bpm
    }

    /// Exact integral converting a beat offset into elapsed seconds under `tempo_map`.
    #[must_use]
    pub fn beat_to_seconds(&self, target_beat: f64) -> f64 {
        let b_end = target_beat.max(0.0);
        let base = self.bpm.clamp(20.0, 300.0);
        if self.tempo_map.is_empty() {
            return b_end * 60.0 / base;
        }
        let mut pts = self.tempo_map.clone();
        pts.sort_by(|a, b| a.beat.total_cmp(&b.beat));

        let mut sec = 0.0_f64;
        let mut cur_b = 0.0_f64;
        let mut cur_bpm = base;
        for pt in &pts {
            let next_b = pt.beat.max(cur_b);
            let next_bpm = pt.bpm.clamp(20.0, 300.0);
            if next_b <= 0.0 {
                cur_bpm = next_bpm;
                continue;
            }
            let seg_end = b_end.min(next_b);
            let db = seg_end - cur_b;
            if db > 0.0 {
                if pt.curve == TempoCurve::Ramp && (next_bpm - cur_bpm).abs() > 1e-6 && next_b > cur_b {
                    let frac = (seg_end - cur_b) / (next_b - cur_b);
                    let end_bpm = cur_bpm + (next_bpm - cur_bpm) * frac;
                    // Integral of 60 / (b0 + k*x) dx = 60 * db / (end_bpm - cur_bpm) * ln(end_bpm / cur_bpm)
                    sec += 60.0 * db * (end_bpm / cur_bpm).ln() / (end_bpm - cur_bpm);
                } else {
                    sec += db * 60.0 / cur_bpm;
                }
            }
            cur_b = seg_end;
            if cur_b >= b_end {
                return sec;
            }
            cur_bpm = next_bpm;
        }
        if b_end > cur_b {
            sec += (b_end - cur_b) * 60.0 / cur_bpm;
        }
        sec
    }

    /// Build a pre-sorted, allocation-free [`CompiledTempoMap`] for real-time and offline engines.
    #[must_use]
    pub fn compile_tempo_map(&self) -> CompiledTempoMap {
        CompiledTempoMap::from_transport(self)
    }

    /// Exact analytical inverse of [`TransportState::beat_to_seconds`].
    #[must_use]
    pub fn seconds_to_beat(&self, target_sec: f64) -> f64 {
        self.compile_tempo_map().seconds_to_beat(target_sec)
    }

    /// Convert a musical beat offset into an absolute audio sample index under `tempo_map`.
    #[must_use]
    pub fn beat_to_sample(&self, beat: f64, sample_rate: u32) -> u64 {
        self.compile_tempo_map().beat_to_sample(beat, sample_rate)
    }

    /// Convert an absolute audio sample index into a musical beat offset under `tempo_map`.
    #[must_use]
    pub fn sample_to_beat(&self, sample: u64, sample_rate: u32) -> f64 {
        self.compile_tempo_map().sample_to_beat(sample, sample_rate)
    }

    /// Active `(numerator, denominator)` time signature at `beat` under `time_sig_map`.
    #[must_use]
    pub fn time_sig_at_beat(&self, beat: f64) -> (u32, u32) {
        self.compile_tempo_map().time_sig_at_beat(beat)
    }

    /// Quarter-note beat offset at the start of 1-based `bar` under `time_sig_map`.
    #[must_use]
    pub fn bar_to_beat(&self, bar_1based: u32) -> f64 {
        self.compile_tempo_map().bar_to_beat(bar_1based)
    }

    /// Total quarter-note beats spanning `bars` full bars starting at bar 1.
    #[must_use]
    pub fn total_beats_for_bars(&self, bars: u32) -> f64 {
        self.compile_tempo_map().total_beats_for_bars(bars)
    }
}

fn sanitize_ts_den(den: u32) -> u32 {
    match den {
        1 | 2 | 4 | 8 | 16 | 32 => den,
        _ => 4,
    }
}

/// Pre-sorted, allocation-free tempo & time-signature map shared by live RT transport
/// and `GraphRenderer` so step changes, linear BPM ramps, and mid-song meter changes stay
/// sample-accurate with zero floating-point drift.
#[derive(Debug, Clone, PartialEq)]
pub struct CompiledTempoMap {
    base_bpm: f64,
    base_num: u32,
    base_den: u32,
    tempo_points: Vec<TempoChange>,
    /// Sorted `(start_beat, bar_1based, numerator, denominator)` segments.
    meter_segments: Vec<(f64, u32, u32, u32)>,
}

impl Default for CompiledTempoMap {
    fn default() -> Self {
        Self::constant(default_bpm(), default_ts_num(), default_ts_den())
    }
}

impl CompiledTempoMap {
    /// Construct a constant-tempo, constant-meter map (zero heap allocations).
    #[must_use]
    pub fn constant(bpm: f64, num: u32, den: u32) -> Self {
        Self {
            base_bpm: if bpm.is_finite() {
                bpm.clamp(20.0, 300.0)
            } else {
                default_bpm()
            },
            base_num: num.clamp(1, 32),
            base_den: sanitize_ts_den(den),
            tempo_points: Vec::new(),
            meter_segments: Vec::new(),
        }
    }

    /// Compile and sort a [`TransportState`]'s `tempo_map` and `time_sig_map`.
    #[must_use]
    pub fn from_transport(state: &TransportState) -> Self {
        let base_bpm = if state.bpm.is_finite() {
            state.bpm.clamp(20.0, 300.0)
        } else {
            default_bpm()
        };
        let base_num = state.time_signature_num.clamp(1, 32);
        let base_den = sanitize_ts_den(state.time_signature_den);

        let mut tempo_points: Vec<TempoChange> = state
            .tempo_map
            .iter()
            .filter(|pt| pt.beat.is_finite() && pt.bpm.is_finite())
            .map(|pt| TempoChange {
                beat: pt.beat.max(0.0),
                bpm: pt.bpm.clamp(20.0, 300.0),
                curve: pt.curve,
            })
            .collect();
        tempo_points.sort_by(|a, b| a.beat.total_cmp(&b.beat));
        // Deduplicate identical beat breakpoints, keeping the latest point.
        let mut dedup_tempo: Vec<TempoChange> = Vec::with_capacity(tempo_points.len());
        for pt in tempo_points {
            if let Some(last) = dedup_tempo.last_mut()
                && (last.beat - pt.beat).abs() < 1e-9
            {
                *last = pt;
            } else {
                dedup_tempo.push(pt);
            }
        }

        let mut meter_segments: Vec<(f64, u32, u32, u32)> = Vec::new();
        if !state.time_sig_map.is_empty() {
            let mut raw: Vec<TimeSignatureChange> = state
                .time_sig_map
                .iter()
                .map(|m| TimeSignatureChange {
                    bar: m.bar.max(1),
                    numerator: m.numerator.clamp(1, 32),
                    denominator: sanitize_ts_den(m.denominator),
                })
                .collect();
            raw.sort_by_key(|m| m.bar);
            let mut dedup_ts: Vec<TimeSignatureChange> = Vec::with_capacity(raw.len());
            for m in raw {
                if let Some(last) = dedup_ts.last_mut()
                    && last.bar == m.bar
                {
                    *last = m;
                } else {
                    dedup_ts.push(m);
                }
            }

            let mut cur_bar = 1_u32;
            let mut cur_beat = 0.0_f64;
            let mut cur_num = base_num;
            let mut cur_den = base_den;
            for m in dedup_ts {
                if m.bar <= 1 {
                    cur_num = m.numerator;
                    cur_den = m.denominator;
                    if meter_segments.is_empty() {
                        meter_segments.push((0.0, 1, cur_num, cur_den));
                    } else if let Some(first) = meter_segments.first_mut() {
                        *first = (0.0, 1, cur_num, cur_den);
                    }
                    continue;
                }
                if meter_segments.is_empty() {
                    meter_segments.push((0.0, 1, cur_num, cur_den));
                }
                let bpb = f64::from(cur_num) * (4.0 / f64::from(cur_den));
                cur_beat += f64::from(m.bar - cur_bar) * bpb;
                cur_bar = m.bar;
                cur_num = m.numerator;
                cur_den = m.denominator;
                meter_segments.push((cur_beat, cur_bar, cur_num, cur_den));
            }
        }

        Self {
            base_bpm,
            base_num,
            base_den,
            tempo_points: dedup_tempo,
            meter_segments,
        }
    }

    /// Update base scalar BPM and meter (used when scalar `SetTransport` arrives without a new map).
    pub fn set_base(&mut self, bpm: f64, num: u32, den: u32) {
        if bpm.is_finite() {
            self.base_bpm = bpm.clamp(20.0, 300.0);
        }
        self.base_num = num.clamp(1, 32);
        self.base_den = sanitize_ts_den(den);
    }

    /// True when no dynamic tempo breakpoints are active.
    #[must_use]
    pub fn is_constant_tempo(&self) -> bool {
        self.tempo_points.is_empty()
    }

    /// Sorted, sanitized tempo breakpoints.
    #[must_use]
    pub fn tempo_points(&self) -> &[TempoChange] {
        &self.tempo_points
    }

    /// Sorted `(start_beat, bar_1based, numerator, denominator)` meter segments.
    #[must_use]
    pub fn meter_segments(&self) -> &[(f64, u32, u32, u32)] {
        &self.meter_segments
    }

    /// Base fallback BPM.
    #[must_use]
    pub fn base_bpm(&self) -> f64 {
        self.base_bpm
    }

    /// Allocation-free instantaneous BPM at `beat`.
    #[must_use]
    pub fn bpm_at_beat(&self, beat: f64) -> f64 {
        let b = if beat.is_finite() { beat.max(0.0) } else { 0.0 };
        if self.tempo_points.is_empty() {
            return self.base_bpm;
        }
        let first = &self.tempo_points[0];
        if b <= first.beat {
            return if first.beat <= 0.0 {
                first.bpm
            } else {
                self.base_bpm
            };
        }
        let mut prev_beat = 0.0_f64;
        let mut prev_bpm = self.base_bpm;
        for pt in &self.tempo_points {
            if b < pt.beat {
                if pt.curve == TempoCurve::Ramp && pt.beat > prev_beat {
                    let t = ((b - prev_beat) / (pt.beat - prev_beat)).clamp(0.0, 1.0);
                    return prev_bpm + (pt.bpm - prev_bpm) * t;
                }
                return prev_bpm;
            }
            prev_beat = pt.beat;
            prev_bpm = pt.bpm;
        }
        prev_bpm
    }

    /// Exact allocation-free beat -> seconds integral (step + linear ramp BPM).
    #[must_use]
    pub fn beat_to_seconds(&self, target_beat: f64) -> f64 {
        let b_end = if target_beat.is_finite() {
            target_beat.max(0.0)
        } else {
            0.0
        };
        if self.tempo_points.is_empty() {
            return b_end * 60.0 / self.base_bpm;
        }
        let mut sec = 0.0_f64;
        let mut cur_b = 0.0_f64;
        let mut cur_bpm = self.base_bpm;
        for pt in &self.tempo_points {
            let next_b = pt.beat.max(cur_b);
            let next_bpm = pt.bpm;
            if next_b <= 0.0 {
                cur_bpm = next_bpm;
                continue;
            }
            let seg_end = b_end.min(next_b);
            let db = seg_end - cur_b;
            if db > 0.0 {
                if pt.curve == TempoCurve::Ramp
                    && (next_bpm - cur_bpm).abs() > 1e-6
                    && next_b > cur_b
                {
                    let frac = (seg_end - cur_b) / (next_b - cur_b);
                    let end_bpm = cur_bpm + (next_bpm - cur_bpm) * frac;
                    sec += 60.0 * db * (end_bpm / cur_bpm).ln() / (end_bpm - cur_bpm);
                } else {
                    sec += db * 60.0 / cur_bpm;
                }
            }
            cur_b = seg_end;
            if cur_b >= b_end {
                return sec;
            }
            cur_bpm = next_bpm;
        }
        if b_end > cur_b {
            sec += (b_end - cur_b) * 60.0 / cur_bpm;
        }
        sec
    }

    /// Exact allocation-free analytical inverse (`seconds -> beat`) for step & linear ramp BPM.
    #[must_use]
    pub fn seconds_to_beat(&self, target_sec: f64) -> f64 {
        let s_end = if target_sec.is_finite() {
            target_sec.max(0.0)
        } else {
            0.0
        };
        if self.tempo_points.is_empty() {
            return s_end * self.base_bpm / 60.0;
        }
        let mut rem_sec = s_end;
        let mut cur_b = 0.0_f64;
        let mut cur_bpm = self.base_bpm;
        for pt in &self.tempo_points {
            let next_b = pt.beat.max(cur_b);
            let next_bpm = pt.bpm;
            if next_b <= 0.0 {
                cur_bpm = next_bpm;
                continue;
            }
            let span_b = next_b - cur_b;
            if span_b > 0.0 {
                let is_ramp = pt.curve == TempoCurve::Ramp && (next_bpm - cur_bpm).abs() > 1e-6;
                let seg_sec = if is_ramp {
                    60.0 * span_b * (next_bpm / cur_bpm).ln() / (next_bpm - cur_bpm)
                } else {
                    span_b * 60.0 / cur_bpm
                };
                if rem_sec < seg_sec {
                    if is_ramp {
                        let k = (next_bpm - cur_bpm) / span_b;
                        let dx = (cur_bpm / k) * (k * rem_sec / 60.0).exp_m1();
                        return cur_b + dx.clamp(0.0, span_b);
                    }
                    return cur_b + rem_sec * cur_bpm / 60.0;
                }
                rem_sec -= seg_sec;
            }
            cur_b = next_b;
            cur_bpm = next_bpm;
        }
        cur_b + rem_sec * cur_bpm / 60.0
    }

    /// Allocation-free beat -> absolute sample index conversion.
    #[must_use]
    pub fn beat_to_sample(&self, beat: f64, sample_rate: u32) -> u64 {
        let sr = f64::from(sample_rate.max(1));
        let samples = self.beat_to_seconds(beat) * sr;
        if samples.is_finite() && samples > 0.0 {
            samples.round() as u64
        } else {
            0
        }
    }

    /// Allocation-free absolute sample index -> beat conversion.
    #[must_use]
    pub fn sample_to_beat(&self, sample: u64, sample_rate: u32) -> f64 {
        let sr = f64::from(sample_rate.max(1));
        self.seconds_to_beat(sample as f64 / sr)
    }

    /// Active `(numerator, denominator)` time signature at `beat`.
    #[must_use]
    pub fn time_sig_at_beat(&self, beat: f64) -> (u32, u32) {
        if self.meter_segments.is_empty() {
            return (self.base_num, self.base_den);
        }
        let b = if beat.is_finite() { beat.max(0.0) } else { 0.0 };
        let mut active = (self.base_num, self.base_den);
        for &(seg_beat, _bar, num, den) in &self.meter_segments {
            if b + 1e-9 >= seg_beat {
                active = (num, den);
            } else {
                break;
            }
        }
        active
    }

    /// Quarter-note beat at the start of 1-based `bar_1based`.
    #[must_use]
    pub fn bar_to_beat(&self, bar_1based: u32) -> f64 {
        let target = bar_1based.max(1);
        if self.meter_segments.is_empty() {
            let bpb = f64::from(self.base_num) * (4.0 / f64::from(self.base_den));
            return f64::from(target - 1) * bpb;
        }
        let mut last_beat = 0.0_f64;
        let mut last_bar = 1_u32;
        let mut last_num = self.base_num;
        let mut last_den = self.base_den;
        for &(seg_beat, seg_bar, num, den) in &self.meter_segments {
            if seg_bar > target {
                break;
            }
            last_beat = seg_beat;
            last_bar = seg_bar;
            last_num = num;
            last_den = den;
        }
        let bpb = f64::from(last_num) * (4.0 / f64::from(last_den));
        last_beat + f64::from(target - last_bar) * bpb
    }

    /// Total quarter-note beats spanning `bars` complete bars starting from bar 1.
    #[must_use]
    pub fn total_beats_for_bars(&self, bars: u32) -> f64 {
        self.bar_to_beat(bars.saturating_add(1))
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SynthParams {
    pub mode: String,
    pub osc1_wave: String,
    pub osc2_wave: String,
    pub osc2_mix: f64,
    pub osc2_semitones: i32,
    pub osc2_detune_cents: f64,
    pub unison_voices: u32,
    pub unison_detune_cents: f64,
    pub fm_ratio: f64,
    pub fm_index: f64,
    pub wavetable_pos: f64,
    pub sub_osc_level: f64,
    pub noise_level: f64,
    pub attack: f64,
    pub decay: f64,
    pub sustain: f64,
    pub release: f64,
    pub filter_type: String,
    pub filter_cutoff: f64,
    pub filter_resonance: f64,
    pub filter_env_amount: f64,
    pub filter_attack: f64,
    pub filter_decay: f64,
    pub filter_sustain: f64,
    pub filter_release: f64,
    pub lfo_rate: f64,
    pub lfo_depth: f64,
    pub lfo_shape: String,
    pub lfo_target: String,
    pub gain: f64,
}

impl Default for SynthParams {
    fn default() -> Self {
        Self {
            mode: "subtractive".to_string(),
            osc1_wave: "sawtooth".to_string(),
            osc2_wave: "square".to_string(),
            osc2_mix: 0.35,
            osc2_semitones: 0,
            osc2_detune_cents: 8.0,
            unison_voices: 2,
            unison_detune_cents: 12.0,
            fm_ratio: 2.0,
            fm_index: 1.5,
            wavetable_pos: 0.35,
            sub_osc_level: 0.2,
            noise_level: 0.0,
            attack: 0.015,
            decay: 0.25,
            sustain: 0.65,
            release: 0.35,
            filter_type: "lowpass".to_string(),
            filter_cutoff: 3600.0,
            filter_resonance: 1.5,
            filter_env_amount: 1800.0,
            filter_attack: 0.02,
            filter_decay: 0.3,
            filter_sustain: 0.4,
            filter_release: 0.3,
            lfo_rate: 2.5,
            lfo_depth: 0.0,
            lfo_shape: "sine".to_string(),
            lfo_target: "filter".to_string(),
            gain: 0.72,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct InstrumentConfig {
    pub engine: String,
    pub preset_name: String,
    pub synth: SynthParams,
    pub drum_kit: String,
    pub sample_path: Option<String>,
    pub sample_root_note: i32,
    pub sf2_path: Option<String>,
    pub sf2_bank: i32,
    pub sf2_program: i32,
}

impl Default for InstrumentConfig {
    fn default() -> Self {
        Self {
            engine: "synth".to_string(),
            preset_name: "Synthpop Poly Saw".to_string(),
            synth: SynthParams::default(),
            drum_kit: "synthpop_80s".to_string(),
            sample_path: None,
            sample_root_note: 60,
            sf2_path: Some("assets/soundfonts/AetherStudio_GM_Starter.sf2".to_string()),
            sf2_bank: 0,
            sf2_program: 0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FXModule {
    #[serde(default = "default_fx_id")]
    pub id: String,
    #[serde(rename = "type")]
    pub fx_type: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub params: Map<String, Value>,
}

fn default_fx_id() -> String {
    new_id("fx")
}

/// External 64-bit CLAP / VST3 plugin slot descriptor (wired in Phase 4).
/// Binary opaque state is stored content-addressed in `assets/blobs/<sha256>.bin`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct PluginSlot {
    pub id: String,
    pub format: String,
    pub plugin_id: String,
    pub name: String,
    pub vendor: String,
    pub enabled: bool,
    pub bypass: bool,
    pub state_blob_sha256: Option<String>,
    pub pinned_params: Map<String, Value>,
}

impl Default for PluginSlot {
    fn default() -> Self {
        Self {
            id: new_id("plg"),
            format: "clap".to_string(),
            plugin_id: String::new(),
            name: String::new(),
            vendor: String::new(),
            enabled: true,
            bypass: false,
            state_blob_sha256: None,
            pinned_params: Map::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MidiNote {
    #[serde(default = "default_note_id")]
    pub id: String,
    pub pitch: i32,
    pub start_beat: f64,
    pub duration_beat: f64,
    #[serde(default = "default_velocity")]
    pub velocity: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lyric: Option<String>,
}

fn default_note_id() -> String {
    new_id("note")
}

fn default_velocity() -> i32 {
    100
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AutoTuneConfig {
    pub enabled: bool,
    pub mode: String,
    pub key: Option<String>,
    pub scale: Option<String>,
    pub custom_notes: Vec<i32>,
    pub retune_speed_ms: f64,
    pub humanize: f64,
    pub formant_shift_st: f64,
    pub mix: f64,
}

impl Default for AutoTuneConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            mode: "transparent".to_string(),
            key: None,
            scale: None,
            custom_notes: Vec::new(),
            retune_speed_ms: 35.0,
            humanize: 0.35,
            formant_shift_st: 0.0,
            mix: 1.0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct VocalChainConfig {
    pub enabled: bool,
    pub preset_name: String,
    pub denoise_amount: f64,
    pub noise_gate_db: f64,
    pub de_esser_amount: f64,
    pub eq_hpf_hz: f64,
    pub eq_warmth_db: f64,
    pub eq_presence_db: f64,
    pub eq_air_db: f64,
    pub comp_threshold_db: f64,
    pub comp_ratio: f64,
    pub warmth_drive: f64,
    pub reverb_send: f64,
    pub delay_send: f64,
    pub harmony_enabled: bool,
    pub harmony_mode: String,
    pub harmony_mix: f64,
    pub harmony_spread: f64,
}

impl Default for VocalChainConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            preset_name: "Pop Glossy Present".to_string(),
            denoise_amount: 0.0,
            noise_gate_db: -48.0,
            de_esser_amount: 0.35,
            eq_hpf_hz: 85.0,
            eq_warmth_db: 1.5,
            eq_presence_db: 3.0,
            eq_air_db: 2.0,
            comp_threshold_db: -18.0,
            comp_ratio: 4.0,
            warmth_drive: 0.15,
            reverb_send: 0.22,
            delay_send: 0.12,
            harmony_enabled: false,
            harmony_mode: "unison_double".to_string(),
            harmony_mix: 0.3,
            harmony_spread: 0.8,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct VoiceChangerConfig {
    pub enabled: bool,
    pub mode: String,
    pub strength: f64,
    pub pitch_shift_st: f64,
    pub formant_shift_st: f64,
    pub intensity: f64,
    pub robot_mix: f64,
    pub drive: f64,
}

impl Default for VoiceChangerConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            mode: "off".to_string(),
            strength: 0.85,
            pitch_shift_st: 0.0,
            formant_shift_st: 0.0,
            intensity: 0.6,
            robot_mix: 0.0,
            drive: 0.0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PitchCurvePoint {
    pub time_s: f64,
    pub raw_midi: Option<f64>,
    pub corrected_midi: Option<f64>,
}

/// Individual recorded vocal/instrument take stored inside a multi-take audio clip.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct TakeLane {
    pub id: String,
    pub name: String,
    pub raw_audio_path: String,
    pub duration_beats: f64,
    pub offset_beats: f64,
    pub waveform_peaks: Vec<f64>,
    pub muted: bool,
}

impl Default for TakeLane {
    fn default() -> Self {
        Self {
            id: new_id("take"),
            name: "Take 1".to_string(),
            raw_audio_path: String::new(),
            duration_beats: 4.0,
            offset_beats: 0.0,
            waveform_peaks: Vec::new(),
            muted: false,
        }
    }
}

/// Active swipe-comping region selecting a slice of a specific [`TakeLane`] with equal-power crossfade.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct CompRegion {
    pub id: String,
    pub take_id: String,
    /// Relative start beat inside the parent clip.
    pub start_beat: f64,
    /// Relative end beat inside the parent clip.
    pub end_beat: f64,
    /// Equal-power crossfade duration at splice boundaries in milliseconds (default `10.0`).
    pub crossfade_ms: f64,
}

impl Default for CompRegion {
    fn default() -> Self {
        Self {
            id: new_id("comp"),
            take_id: String::new(),
            start_beat: 0.0,
            end_beat: 4.0,
            crossfade_ms: 10.0,
        }
    }
}

/// MIDI Control Change event attached to a MIDI clip (e.g. CC1 Mod Wheel, CC11 Expression, CC64 Sustain).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MidiCcEvent {
    #[serde(default = "default_cc_id")]
    pub id: String,
    pub cc: u8,
    pub beat: f64,
    pub value: u8,
}

fn default_cc_id() -> String {
    new_id("cc")
}

/// Named timeline arrangement section marker (e.g. `Intro`, `Verse 1`, `Chorus`, `Bridge`, `Outro`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SectionMarker {
    #[serde(default = "default_marker_id")]
    pub id: String,
    pub name: String,
    pub beat: f64,
    #[serde(default = "default_marker_color")]
    pub color: String,
}

fn default_marker_id() -> String {
    new_id("mrk")
}

fn default_marker_color() -> String {
    "#facc15".to_string()
}

/// Evaluate a curved automation segment factor in `[0.0, 1.0]` given linear progress `t` in `[0.0, 1.0]`
/// and tension `curve` in `[-1.0, 1.0]` (`0.0` = linear, `> 0.0` = exponential ease-in, `< 0.0` = logarithmic ease-out).
#[must_use]
pub fn evaluate_automation_curve(t: f64, curve: f64) -> f64 {
    let tc = if t.is_finite() { t.clamp(0.0, 1.0) } else { 0.0 };
    let cc = if curve.is_finite() {
        curve.clamp(-1.0, 1.0)
    } else {
        0.0
    };
    if cc.abs() < 1e-4 {
        tc
    } else if cc > 0.0 {
        tc.powf(1.0 + 3.0 * cc)
    } else {
        1.0 - (1.0 - tc).powf(1.0 + 3.0 * (-cc))
    }
}

/// One child clip nested inside a reversible Compound Clip.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CompoundChildClip {
    /// Original track id where this clip lived (used both for cross-track playback routing and lossless Unpack).
    pub track_id: String,
    /// Original track name at pack time (display cue inside the Compound Clip editor).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub track_name: String,
    /// Child clip whose `start_beat` is relative to the parent Compound Clip's `start_beat`.
    pub clip: Clip,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Clip {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub clip_type: String,
    pub start_beat: f64,
    pub duration_beats: f64,
    pub offset_beats: f64,
    pub fade_in_beats: f64,
    pub fade_out_beats: f64,
    #[serde(default = "default_one_f64")]
    pub gain: f64,
    #[serde(default = "default_one_f64")]
    pub playback_rate: f64,
    pub keep_pitch: bool,
    pub reversed: bool,
    pub muted: bool,
    pub color: Option<String>,
    pub pattern_id: Option<String>,
    pub notes: Vec<MidiNote>,
    /// MIDI Control Change events (CC1 Mod Wheel, CC11 Expression, CC64 Sustain Pedal, etc.).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub cc_events: Vec<MidiCcEvent>,
    pub raw_audio_path: Option<String>,
    pub processed_audio_path: Option<String>,
    #[serde(default = "default_true")]
    pub use_processed: bool,
    pub waveform_peaks: Vec<f64>,
    pub pitch_curve: Vec<PitchCurvePoint>,
    pub autotune: AutoTuneConfig,
    pub vocal_chain: VocalChainConfig,
    pub voice_changer: VoiceChangerConfig,
    pub vocaloid_lyrics: Option<String>,
    pub vocaloid_backend: String,
    pub voicebank: Option<String>,
    /// Optional clip-group identifier so grouped clips move & edit together without flattening.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clip_group_id: Option<String>,
    /// True when this clip acts as a non-destructive Compound Clip container wrapping [`Self::compound_children`].
    #[serde(default)]
    pub is_compound: bool,
    /// Nested child clips inside a Compound Clip (their `start_beat` is relative to this clip's `start_beat`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub compound_children: Vec<CompoundChildClip>,
    /// Multi-take audio lanes for non-destructive vocal/instrument comping.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub takes: Vec<TakeLane>,
    /// Swipe-to-comp splice regions across [`Self::takes`] (10 ms default auto-crossfade).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub comp_regions: Vec<CompRegion>,
}

impl Default for Clip {
    fn default() -> Self {
        Self {
            id: new_id("clip"),
            name: "Clip".to_string(),
            clip_type: "midi".to_string(),
            start_beat: 0.0,
            duration_beats: 16.0,
            offset_beats: 0.0,
            fade_in_beats: 0.0,
            fade_out_beats: 0.0,
            gain: 1.0,
            playback_rate: 1.0,
            keep_pitch: false,
            reversed: false,
            muted: false,
            color: None,
            pattern_id: None,
            notes: Vec::new(),
            cc_events: Vec::new(),
            raw_audio_path: None,
            processed_audio_path: None,
            use_processed: true,
            waveform_peaks: Vec::new(),
            pitch_curve: Vec::new(),
            autotune: AutoTuneConfig::default(),
            vocal_chain: VocalChainConfig::default(),
            voice_changer: VoiceChangerConfig::default(),
            vocaloid_lyrics: None,
            vocaloid_backend: "diffsinger_onnx".to_string(),
            voicebank: None,
            clip_group_id: None,
            is_compound: false,
            compound_children: Vec::new(),
            takes: Vec::new(),
            comp_regions: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StepSequencerLane {
    #[serde(default = "default_lane_id")]
    pub id: String,
    pub name: String,
    pub sample_key: String,
    pub midi_note: i32,
    #[serde(default)]
    pub steps: Vec<bool>,
    #[serde(default)]
    pub velocities: Vec<i32>,
    #[serde(default)]
    pub probabilities: Vec<f64>,
}

fn default_lane_id() -> String {
    new_id("lane")
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StepSequencerData {
    #[serde(default = "default_step_len")]
    pub length: usize,
    #[serde(default)]
    pub swing: f64,
    #[serde(default)]
    pub lanes: Vec<StepSequencerLane>,
}

fn default_step_len() -> usize {
    16
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AutomationPoint {
    pub beat: f64,
    pub value: f64,
    /// Segment curve tension into the NEXT point (`-1.0` logarithmic .. `0.0` linear .. `+1.0` exponential).
    #[serde(default)]
    pub curve: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AutomationLane {
    #[serde(default = "default_auto_id")]
    pub id: String,
    pub target: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub points: Vec<AutomationPoint>,
}

fn default_auto_id() -> String {
    new_id("auto")
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TrackGroup {
    #[serde(default = "default_group_id")]
    pub id: String,
    pub name: String,
    #[serde(default = "default_group_color")]
    pub color: String,
    #[serde(default)]
    pub collapsed: bool,
}

fn default_group_id() -> String {
    new_id("grp")
}

fn default_group_color() -> String {
    "#38bdf8".to_string()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Track {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub track_type: String,
    pub bus: String,
    pub color: String,
    pub group_id: Option<String>,
    pub volume: f64,
    pub pan: f64,
    pub mute: bool,
    pub solo: bool,
    pub armed: bool,
    pub send_reverb: f64,
    pub send_delay: f64,
    pub instrument: InstrumentConfig,
    pub fx: Vec<FXModule>,
    #[serde(default)]
    pub plugin_slots: Vec<PluginSlot>,
    pub clips: Vec<Clip>,
    pub step_sequencer: Option<StepSequencerData>,
    pub automation: Vec<AutomationLane>,
    /// When `true`, `GraphRenderer` streams `frozen_audio_path` directly instead of running heavy synths/SF2/plugins/FX.
    #[serde(default)]
    pub frozen: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frozen_audio_path: Option<String>,
}

impl Default for Track {
    fn default() -> Self {
        Self {
            id: new_id("trk"),
            name: "Track".to_string(),
            track_type: "midi".to_string(),
            bus: "instruments".to_string(),
            color: "#38bdf8".to_string(),
            group_id: None,
            volume: 0.8,
            pan: 0.0,
            mute: false,
            solo: false,
            armed: false,
            send_reverb: 0.15,
            send_delay: 0.05,
            instrument: InstrumentConfig::default(),
            fx: Vec::new(),
            plugin_slots: Vec::new(),
            clips: Vec::new(),
            step_sequencer: None,
            automation: Vec::new(),
            frozen: false,
            frozen_audio_path: None,
        }
    }
}

pub fn default_master_fx() -> Vec<FXModule> {
    let mut eq_params = Map::new();
    eq_params.insert("hpf_freq".into(), Value::from(28.0));
    eq_params.insert("low_gain_db".into(), Value::from(0.5));
    eq_params.insert("low_mid_freq".into(), Value::from(300.0));
    eq_params.insert("low_mid_gain_db".into(), Value::from(-0.5));
    eq_params.insert("high_mid_freq".into(), Value::from(2800.0));
    eq_params.insert("high_mid_gain_db".into(), Value::from(0.5));
    eq_params.insert("high_gain_db".into(), Value::from(1.0));

    let mut lim_params = Map::new();
    lim_params.insert("ceiling_db".into(), Value::from(-1.0));
    lim_params.insert("threshold_db".into(), Value::from(-2.5));
    lim_params.insert("release_ms".into(), Value::from(80.0));

    vec![
        FXModule {
            id: "fx_master_eq".to_string(),
            fx_type: "eq".to_string(),
            enabled: true,
            params: eq_params,
        },
        FXModule {
            id: "fx_master_lim".to_string(),
            fx_type: "limiter".to_string(),
            enabled: true,
            params: lim_params,
        },
    ]
}

pub fn default_send_reverb_params() -> Map<String, Value> {
    let mut m = Map::new();
    m.insert("style".into(), Value::from("hall"));
    m.insert("decay_s".into(), Value::from(2.4));
    m.insert("predelay_ms".into(), Value::from(22.0));
    m.insert("damping".into(), Value::from(0.45));
    m.insert("mix".into(), Value::from(1.0));
    m
}

pub fn default_send_delay_params() -> Map<String, Value> {
    let mut m = Map::new();
    m.insert("division".into(), Value::from("1/8D"));
    m.insert("feedback".into(), Value::from(0.36));
    m.insert("ping_pong".into(), Value::from(true));
    m.insert("filter_hz".into(), Value::from(3800.0));
    m.insert("mix".into(), Value::from(1.0));
    m
}

fn default_visualizer_scene() -> String {
    "neon_rain".to_string()
}

fn default_visualizer_aspect() -> String {
    "16:9".to_string()
}

fn default_visualizer_palette() -> String {
    "neon_rain".to_string()
}

fn default_bloom_intensity() -> f64 {
    0.85
}

/// Optional per-section-marker visual cue override (scene/palette/intensity shift).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VisualizerSectionCue {
    pub marker_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scene_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub palette: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub intensity: Option<f64>,
}

/// Pure-JSON music-video visualizer configuration stored in `project.json`
/// (zero executable scripts inside project folders; custom render scripts live in workspace `visualizers/`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct VisualizerSettings {
    #[serde(default = "default_visualizer_scene")]
    pub scene_id: String,
    #[serde(default = "default_visualizer_aspect")]
    pub aspect_ratio: String,
    #[serde(default = "default_visualizer_palette")]
    pub palette: String,
    #[serde(default = "default_true")]
    pub show_cover_art: bool,
    #[serde(default = "default_true")]
    pub show_lyrics: bool,
    #[serde(default = "default_true")]
    pub show_track_hud: bool,
    #[serde(default = "default_bloom_intensity")]
    pub bloom_intensity: f64,
    #[serde(default = "default_one_f64")]
    pub reactivity: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title_override: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subtitle_override: Option<String>,
    #[serde(default)]
    pub params: Map<String, Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub section_cues: Vec<VisualizerSectionCue>,
}

impl Default for VisualizerSettings {
    fn default() -> Self {
        Self {
            scene_id: default_visualizer_scene(),
            aspect_ratio: default_visualizer_aspect(),
            palette: default_visualizer_palette(),
            show_cover_art: true,
            show_lyrics: true,
            show_track_hud: true,
            bloom_intensity: default_bloom_intensity(),
            reactivity: 1.0,
            title_override: None,
            subtitle_override: None,
            params: Map::new(),
            section_cues: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ProjectState {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    pub genre: String,
    pub created_at: String,
    pub updated_at: String,
    pub version: u64,
    pub file_path: Option<String>,
    pub transport: TransportState,
    pub tracks: Vec<Track>,
    pub track_groups: Vec<TrackGroup>,
    /// Named arrangement section markers (`Intro`, `Verse`, `Chorus`, `Bridge`, `Outro`, etc.).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub markers: Vec<SectionMarker>,
    pub master_fx: Vec<FXModule>,
    pub send_reverb_params: Map<String, Value>,
    pub send_delay_params: Map<String, Value>,
    pub notes: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cover_art_path: Option<String>,
    #[serde(default)]
    pub visualizer: VisualizerSettings,
    pub permissions: AgentPermissions,
}

impl Default for ProjectState {
    fn default() -> Self {
        let now = utc_now();
        Self {
            schema_version: CURRENT_SCHEMA_VERSION,
            id: new_id("proj"),
            name: "Neon Horizon Session".to_string(),
            genre: "Synthpop".to_string(),
            created_at: now.clone(),
            updated_at: now,
            version: 1,
            file_path: None,
            transport: TransportState::default(),
            tracks: Vec::new(),
            track_groups: Vec::new(),
            markers: Vec::new(),
            master_fx: default_master_fx(),
            send_reverb_params: default_send_reverb_params(),
            send_delay_params: default_send_delay_params(),
            notes: String::new(),
            cover_art_path: None,
            visualizer: VisualizerSettings::default(),
            permissions: AgentPermissions::default(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ValidationIssue {
    pub path: String,
    pub message: String,
}

impl ProjectState {
    /// Validate invariants before committing any UI, CLI, MCP, or external file mutation.
    pub fn validate(&self) -> Result<(), Vec<ValidationIssue>> {
        let mut issues = Vec::new();
        if self.name.trim().is_empty() {
            issues.push(ValidationIssue {
                path: "name".into(),
                message: "Project name cannot be empty".into(),
            });
        }
        if !(20.0..=300.0).contains(&self.transport.bpm) || !self.transport.bpm.is_finite() {
            issues.push(ValidationIssue {
                path: "transport.bpm".into(),
                message: format!("BPM {} out of valid range [20, 300]", self.transport.bpm),
            });
        }
        if !(1..=16).contains(&self.transport.time_signature_num) {
            issues.push(ValidationIssue {
                path: "transport.time_signature_num".into(),
                message: "time_signature_num must be in 1..=16".into(),
            });
        }
        if !matches!(self.transport.time_signature_den, 1 | 2 | 4 | 8 | 16) {
            issues.push(ValidationIssue {
                path: "transport.time_signature_den".into(),
                message: "time_signature_den must be 1, 2, 4, 8, or 16".into(),
            });
        }
        if self.transport.loop_end_beat < self.transport.loop_start_beat {
            issues.push(ValidationIssue {
                path: "transport.loop_end_beat".into(),
                message: "loop_end_beat cannot be less than loop_start_beat".into(),
            });
        }

        let group_ids: HashSet<&str> = self.track_groups.iter().map(|g| g.id.as_str()).collect();
        let mut track_ids = HashSet::new();
        for (ti, trk) in self.tracks.iter().enumerate() {
            if trk.id.trim().is_empty() {
                issues.push(ValidationIssue {
                    path: format!("tracks[{ti}].id"),
                    message: "Track id cannot be empty".into(),
                });
            } else if !track_ids.insert(trk.id.as_str()) {
                issues.push(ValidationIssue {
                    path: format!("tracks[{ti}].id"),
                    message: format!("Duplicate track id '{}'", trk.id),
                });
            }
            if let Some(ref gid) = trk.group_id
                && !group_ids.contains(gid.as_str()) {
                    issues.push(ValidationIssue {
                        path: format!("tracks[{ti}].group_id"),
                        message: format!("References unknown track group '{gid}'"),
                    });
                }
            if !(0.0..=2.0).contains(&trk.volume) || !trk.volume.is_finite() {
                issues.push(ValidationIssue {
                    path: format!("tracks[{ti}].volume"),
                    message: format!("Track volume {} out of range [0.0, 2.0]", trk.volume),
                });
            }
            if !(-1.0..=1.0).contains(&trk.pan) || !trk.pan.is_finite() {
                issues.push(ValidationIssue {
                    path: format!("tracks[{ti}].pan"),
                    message: format!("Track pan {} out of range [-1.0, 1.0]", trk.pan),
                });
            }
            let mut clip_ids = HashSet::new();
            for (ci, clip) in trk.clips.iter().enumerate() {
                if clip.id.trim().is_empty() {
                    issues.push(ValidationIssue {
                        path: format!("tracks[{ti}].clips[{ci}].id"),
                        message: "Clip id cannot be empty".into(),
                    });
                } else if !clip_ids.insert(clip.id.as_str()) {
                    issues.push(ValidationIssue {
                        path: format!("tracks[{ti}].clips[{ci}].id"),
                        message: format!("Duplicate clip id '{}' on track '{}'", clip.id, trk.id),
                    });
                }
                if clip.start_beat < 0.0 || !clip.start_beat.is_finite() {
                    issues.push(ValidationIssue {
                        path: format!("tracks[{ti}].clips[{ci}].start_beat"),
                        message: "start_beat must be >= 0".into(),
                    });
                }
                if clip.duration_beats <= 0.0 || !clip.duration_beats.is_finite() {
                    issues.push(ValidationIssue {
                        path: format!("tracks[{ti}].clips[{ci}].duration_beats"),
                        message: "duration_beats must be > 0".into(),
                    });
                }
                for (ni, note) in clip.notes.iter().enumerate() {
                    if !(0..=127).contains(&note.pitch) {
                        issues.push(ValidationIssue {
                            path: format!("tracks[{ti}].clips[{ci}].notes[{ni}].pitch"),
                            message: format!("MIDI pitch {} out of range 0..=127", note.pitch),
                        });
                    }
                    if note.duration_beat <= 0.0 || !note.duration_beat.is_finite() {
                        issues.push(ValidationIssue {
                            path: format!("tracks[{ti}].clips[{ci}].notes[{ni}].duration_beat"),
                            message: "Note duration_beat must be > 0".into(),
                        });
                    }
                    if !(1..=127).contains(&note.velocity) {
                        issues.push(ValidationIssue {
                            path: format!("tracks[{ti}].clips[{ci}].notes[{ni}].velocity"),
                            message: format!("MIDI velocity {} out of range 1..=127", note.velocity),
                        });
                    }
                }
            }
        }

        for (mi, mrk) in self.markers.iter().enumerate() {
            if mrk.beat < 0.0 || !mrk.beat.is_finite() {
                issues.push(ValidationIssue {
                    path: format!("markers[{mi}].beat"),
                    message: "Marker beat must be finite and >= 0".into(),
                });
            }
        }

        if issues.is_empty() {
            Ok(())
        } else {
            Err(issues)
        }
    }

    /// Return a compact JSON summary omitting heavy waveform_peaks and pitch_curve arrays
    /// for token-efficient AI agent inspection.
    pub fn to_compact_value(&self) -> Result<Value, serde_json::Error> {
        let mut val = serde_json::to_value(self)?;
        if let Some(tracks) = val.get_mut("tracks").and_then(Value::as_array_mut) {
            for t in tracks {
                if let Some(clips) = t.get_mut("clips").and_then(Value::as_array_mut) {
                    for c in clips {
                        if let Some(peaks) = c.get("waveform_peaks").and_then(Value::as_array) {
                            let len = peaks.len();
                            if len > 16 {
                                c["waveform_peaks"] = Value::String(format!("<{len} peaks>"));
                            }
                        }
                        if let Some(pc) = c.get("pitch_curve").and_then(Value::as_array) {
                            let len = pc.len();
                            if len > 16 {
                                c["pitch_curve"] = Value::String(format!("<{len} points>"));
                            }
                        }
                    }
                }
            }
        }
        Ok(val)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn starter_project_validates_cleanly() {
        let p = starter::build_starter_project("Test Song", "Synthpop", None, None, None, true);
        assert!(p.validate().is_ok());
        assert_eq!(p.schema_version, CURRENT_SCHEMA_VERSION);
        assert_eq!(p.tracks.len(), 4);
    }

    #[test]
    fn v1_project_json_deserializes_backward_compatibly() {
        let raw = r#"{
            "id": "proj_12345678",
            "name": "Legacy V1",
            "genre": "Folk",
            "version": 7,
            "transport": { "bpm": 96.0, "key": "G", "scale": "major" },
            "tracks": []
        }"#;
        let p: ProjectState = serde_json::from_str(raw).unwrap_or_default();
        assert_eq!(p.name, "Legacy V1");
        assert_eq!(p.version, 7);
        assert_eq!(p.schema_version, CURRENT_SCHEMA_VERSION);
        assert!(p.validate().is_ok());
    }

    #[test]
    fn invalid_bpm_and_pitch_are_caught() {
        let mut p = ProjectState::default();
        p.transport.bpm = 999.0;
        let mut trk = Track::default();
        let mut clip = Clip::default();
        clip.notes.push(MidiNote {
            id: "n1".into(),
            pitch: 140,
            start_beat: 0.0,
            duration_beat: 1.0,
            velocity: 100,
            lyric: None,
        });
        trk.clips.push(clip);
        p.tracks.push(trk);
        let err = p.validate().err().unwrap_or_default();
        assert!(err.len() >= 2);
    }

    #[test]
    fn tempo_map_step_and_ramp_integral_is_exact() {
        let mut tr = TransportState {
            bpm: 120.0, // 0.5 s/beat
            ..TransportState::default()
        };
        tr.tempo_map = vec![
            TempoChange {
                beat: 4.0,
                bpm: 60.0, // Step to 1.0 s/beat at beat 4
                curve: TempoCurve::Step,
            },
            TempoChange {
                beat: 8.0,
                bpm: 120.0, // Linear ramp 60 -> 120 over beats 4..8
                curve: TempoCurve::Ramp,
            },
        ];
        // Beats 0..4 at 120 BPM = 2.0 s
        assert!((tr.beat_to_seconds(4.0) - 2.0).abs() < 1e-6);
        assert!((tr.bpm_at_beat(6.0) - 90.0).abs() < 1e-6);
        // Beats 4..8 ramp 60 -> 120: integral = 60 * 4 * ln(2) / 60 = 4 * ln(2) ≈ 2.7725887 s
        let expected_8 = 2.0 + 4.0 * 2.0_f64.ln();
        assert!((tr.beat_to_seconds(8.0) - expected_8).abs() < 1e-5);
        // Beats 8..10 at 120 BPM = +1.0 s
        assert!((tr.beat_to_seconds(10.0) - (expected_8 + 1.0)).abs() < 1e-5);

        // Inverse `seconds_to_beat` matches across constant, step, accelerando & ritardando ramps!
        tr.tempo_map.push(TempoChange {
            beat: 14.0,
            bpm: 75.0,
            curve: TempoCurve::Ramp,
        });
        let compiled = tr.compile_tempo_map();
        for &b in &[0.0, 1.5, 4.0, 5.25, 6.0, 7.99, 8.0, 9.5, 11.75, 14.0, 18.25] {
            let s = compiled.beat_to_seconds(b);
            let roundtrip = compiled.seconds_to_beat(s);
            assert!(
                (roundtrip - b).abs() < 1e-9,
                "seconds_to_beat roundtrip failed at beat {b}: s={s}, got={roundtrip}"
            );
        }
    }

    #[test]
    fn compiled_time_sig_map_bar_offsets_are_exact() {
        let tr = TransportState {
            time_signature_num: 4,
            time_signature_den: 4,
            time_sig_map: vec![
                TimeSignatureChange {
                    bar: 2,
                    numerator: 3,
                    denominator: 4,
                },
                TimeSignatureChange {
                    bar: 4,
                    numerator: 6,
                    denominator: 8,
                },
            ],
            ..TransportState::default()
        };
        let map = tr.compile_tempo_map();
        // Bar 1 (4/4): beats 0..4; Bar 2 (3/4): 4..7; Bar 3 (3/4): 7..10; Bar 4 (6/8 = 3 qtr beats): 10..13
        assert!((map.bar_to_beat(1) - 0.0).abs() < 1e-9);
        assert!((map.bar_to_beat(2) - 4.0).abs() < 1e-9);
        assert!((map.bar_to_beat(3) - 7.0).abs() < 1e-9);
        assert!((map.bar_to_beat(4) - 10.0).abs() < 1e-9);
        assert!((map.total_beats_for_bars(4) - 13.0).abs() < 1e-9);
        assert_eq!(map.time_sig_at_beat(0.5), (4, 4));
        assert_eq!(map.time_sig_at_beat(4.0), (3, 4));
        assert_eq!(map.time_sig_at_beat(10.0), (6, 8));
    }

    #[test]
    fn automation_curve_and_new_fields_roundtrip() {
        assert!((evaluate_automation_curve(0.5, 0.0) - 0.5).abs() < 1e-9);
        assert!(evaluate_automation_curve(0.5, 0.8) < 0.2);
        assert!(evaluate_automation_curve(0.5, -0.8) > 0.8);

        let mut p = ProjectState::default();
        p.markers.push(SectionMarker {
            id: "mrk_1".into(),
            name: "Chorus".into(),
            beat: 16.0,
            color: "#4ade80".into(),
        });
        let mut t = Track {
            frozen: true,
            frozen_audio_path: Some("assets/frozen/trk_1.wav".into()),
            ..Track::default()
        };
        let mut c = Clip::default();
        c.cc_events.push(MidiCcEvent {
            id: "cc_1".into(),
            cc: 64,
            beat: 0.0,
            value: 127,
        });
        t.clips.push(c);
        p.tracks.push(t);
        assert!(p.validate().is_ok());
        let json = serde_json::to_string(&p).unwrap_or_default();
        let back: ProjectState = serde_json::from_str(&json).unwrap_or_default();
        assert_eq!(back.markers.len(), 1);
        assert!(back.tracks[0].frozen);
        assert_eq!(back.tracks[0].clips[0].cc_events[0].cc, 64);
    }
}
