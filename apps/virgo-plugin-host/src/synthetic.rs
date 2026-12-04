//! Built-in deterministic synthetic plugins hosted over the exact same IPC + SHM pipeline
//! as external 64-bit CLAP and VST3 plugins.
//!
//! Enables zero-dependency CI/automated verification of stereo DSP, sidechain ducking,
//! polyphonic MIDI synthesis, latency reporting, binary preset state serialization, and
//! genuine out-of-process crash isolation (`virgo.synthetic.crash_test`).

use std::f64::consts::TAU;
use virgo_ipc::{
    ParamChangeEvent, PluginFormat, PluginMidiEvent, PluginParamInfo, ScannedPluginInfo,
    ShmAudioBuffer,
};

pub const SYNTH_GAIN_ID: &str = "virgo.synthetic.gain";
pub const SYNTH_SINE_ID: &str = "virgo.synthetic.sine_synth";
pub const SYNTH_CRASH_ID: &str = "virgo.synthetic.crash_test";

const GAIN_STATE_MAGIC: [u8; 4] = *b"VSYN";
const SINE_STATE_MAGIC: [u8; 4] = *b"VSIN";
const STATE_VERSION: u32 = 1;
const GAIN_LATENCY_SAMPLES: u32 = 64;

/// Catalog descriptors for all built-in synthetic plugins.
#[must_use]
pub fn synthetic_catalog() -> Vec<ScannedPluginInfo> {
    vec![
        ScannedPluginInfo {
            id: SYNTH_GAIN_ID.to_string(),
            name: "Virgo Synthetic Gain".to_string(),
            vendor: "Virgo Studio".to_string(),
            version: "2.0.0".to_string(),
            format: PluginFormat::Synthetic,
            path: "builtin://virgo.synthetic.gain".to_string(),
            is_instrument: false,
            has_gui: false,
            features: vec!["audio-effect".to_string(), "utility".to_string(), "stereo".to_string()],
            description: "Deterministic stereo gain, pan, sidechain ducking, and soft-clip processor".to_string(),
        },
        ScannedPluginInfo {
            id: SYNTH_SINE_ID.to_string(),
            name: "Virgo Synthetic Sine Synth".to_string(),
            vendor: "Virgo Studio".to_string(),
            version: "2.0.0".to_string(),
            format: PluginFormat::Synthetic,
            path: "builtin://virgo.synthetic.sine_synth".to_string(),
            is_instrument: true,
            has_gui: false,
            features: vec!["instrument".to_string(), "synthesizer".to_string(), "stereo".to_string()],
            description: "Deterministic polyphonic MIDI sine synthesizer".to_string(),
        },
        ScannedPluginInfo {
            id: SYNTH_CRASH_ID.to_string(),
            name: "Virgo Synthetic Crash Test".to_string(),
            vendor: "Virgo Studio".to_string(),
            version: "2.0.0".to_string(),
            format: PluginFormat::Synthetic,
            path: "builtin://virgo.synthetic.crash_test".to_string(),
            is_instrument: false,
            has_gui: false,
            features: vec!["audio-effect".to_string(), "diagnostic".to_string(), "stereo".to_string()],
            description: "Gain processor supporting TriggerSyntheticCrash for crash-recovery testing".to_string(),
        },
    ]
}

#[derive(Debug, Clone)]
struct SineVoice {
    note: u8,
    phase: f64,
    phase_inc: f64,
    amp: f32,
    active: bool,
}

#[derive(Debug, Clone)]
enum SyntheticKind {
    Gain {
        gain: f64,
        pan: f64,
        sidechain_duck: f64,
        allow_crash: bool,
    },
    SineSynth {
        level: f64,
        sample_rate: f64,
        voices: Vec<SineVoice>,
    },
}

/// Live synthetic plugin instance hosted inside `virgo-plugin-host`.
#[derive(Debug)]
pub struct SyntheticInstance {
    kind: SyntheticKind,
}

impl SyntheticInstance {
    pub fn new(plugin_id: &str, sample_rate: f64) -> Result<Self, String> {
        let sr = if sample_rate.is_finite() && sample_rate > 1000.0 {
            sample_rate
        } else {
            48_000.0
        };
        let kind = match plugin_id {
            SYNTH_GAIN_ID => SyntheticKind::Gain {
                gain: 1.0,
                pan: 0.0,
                sidechain_duck: 0.0,
                allow_crash: false,
            },
            SYNTH_CRASH_ID => SyntheticKind::Gain {
                gain: 1.0,
                pan: 0.0,
                sidechain_duck: 0.0,
                allow_crash: true,
            },
            SYNTH_SINE_ID => SyntheticKind::SineSynth {
                level: 0.5,
                sample_rate: sr,
                voices: Vec::with_capacity(16),
            },
            other => {
                return Err(format!("Unknown synthetic plugin id: '{other}'"));
            }
        };
        Ok(Self { kind })
    }

    #[must_use]
    pub const fn latency_samples(&self) -> u32 {
        match &self.kind {
            SyntheticKind::Gain { .. } => GAIN_LATENCY_SAMPLES,
            SyntheticKind::SineSynth { .. } => 0,
        }
    }

    #[must_use]
    pub const fn can_trigger_crash(&self) -> bool {
        matches!(
            &self.kind,
            SyntheticKind::Gain {
                allow_crash: true,
                ..
            }
        )
    }

    #[must_use]
    pub fn get_params(&self) -> Vec<PluginParamInfo> {
        match &self.kind {
            SyntheticKind::Gain {
                gain,
                pan,
                sidechain_duck,
                ..
            } => vec![
                PluginParamInfo {
                    id: 0,
                    name: "Gain".to_string(),
                    min: 0.0,
                    max: 2.0,
                    default_value: 1.0,
                    value: *gain,
                    unit: "x".to_string(),
                    automatable: true,
                },
                PluginParamInfo {
                    id: 1,
                    name: "Pan".to_string(),
                    min: -1.0,
                    max: 1.0,
                    default_value: 0.0,
                    value: *pan,
                    unit: String::new(),
                    automatable: true,
                },
                PluginParamInfo {
                    id: 2,
                    name: "Sidechain Duck".to_string(),
                    min: 0.0,
                    max: 1.0,
                    default_value: 0.0,
                    value: *sidechain_duck,
                    unit: String::new(),
                    automatable: true,
                },
            ],
            SyntheticKind::SineSynth { level, .. } => vec![PluginParamInfo {
                id: 0,
                name: "Level".to_string(),
                min: 0.0,
                max: 1.0,
                default_value: 0.5,
                value: *level,
                unit: String::new(),
                automatable: true,
            }],
        }
    }

    pub fn set_param(&mut self, param_id: u32, value: f64) -> Result<(), String> {
        if !value.is_finite() {
            return Err("Parameter value must be finite".to_string());
        }
        match &mut self.kind {
            SyntheticKind::Gain {
                gain,
                pan,
                sidechain_duck,
                ..
            } => match param_id {
                0 => {
                    *gain = value.clamp(0.0, 2.0);
                    Ok(())
                }
                1 => {
                    *pan = value.clamp(-1.0, 1.0);
                    Ok(())
                }
                2 => {
                    *sidechain_duck = value.clamp(0.0, 1.0);
                    Ok(())
                }
                _ => Err(format!("Unknown parameter id {param_id}")),
            },
            SyntheticKind::SineSynth { level, .. } => match param_id {
                0 => {
                    *level = value.clamp(0.0, 1.0);
                    Ok(())
                }
                _ => Err(format!("Unknown parameter id {param_id}")),
            },
        }
    }

    #[must_use]
    pub fn save_state(&self) -> Vec<u8> {
        match &self.kind {
            SyntheticKind::Gain {
                gain,
                pan,
                sidechain_duck,
                ..
            } => {
                let mut out = Vec::with_capacity(32);
                out.extend_from_slice(&GAIN_STATE_MAGIC);
                out.extend_from_slice(&STATE_VERSION.to_le_bytes());
                out.extend_from_slice(&gain.to_le_bytes());
                out.extend_from_slice(&pan.to_le_bytes());
                out.extend_from_slice(&sidechain_duck.to_le_bytes());
                out
            }
            SyntheticKind::SineSynth { level, .. } => {
                let mut out = Vec::with_capacity(16);
                out.extend_from_slice(&SINE_STATE_MAGIC);
                out.extend_from_slice(&STATE_VERSION.to_le_bytes());
                out.extend_from_slice(&level.to_le_bytes());
                out
            }
        }
    }

    pub fn load_state(&mut self, bytes: &[u8]) -> Result<(), String> {
        match &mut self.kind {
            SyntheticKind::Gain {
                gain,
                pan,
                sidechain_duck,
                ..
            } => {
                if bytes.len() < 32 || bytes[0..4] != GAIN_STATE_MAGIC {
                    return Err("Invalid synthetic gain state header".to_string());
                }
                let version = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
                if version != STATE_VERSION {
                    return Err(format!("Unsupported synthetic gain state version {version}"));
                }
                let g = f64::from_le_bytes([
                    bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14],
                    bytes[15],
                ]);
                let p = f64::from_le_bytes([
                    bytes[16], bytes[17], bytes[18], bytes[19], bytes[20], bytes[21], bytes[22],
                    bytes[23],
                ]);
                let d = f64::from_le_bytes([
                    bytes[24], bytes[25], bytes[26], bytes[27], bytes[28], bytes[29], bytes[30],
                    bytes[31],
                ]);
                if !g.is_finite() || !p.is_finite() || !d.is_finite() {
                    return Err("Non-finite parameter in synthetic gain state".to_string());
                }
                *gain = g.clamp(0.0, 2.0);
                *pan = p.clamp(-1.0, 1.0);
                *sidechain_duck = d.clamp(0.0, 1.0);
                Ok(())
            }
            SyntheticKind::SineSynth { level, .. } => {
                if bytes.len() < 16 || bytes[0..4] != SINE_STATE_MAGIC {
                    return Err("Invalid synthetic sine state header".to_string());
                }
                let version = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
                if version != STATE_VERSION {
                    return Err(format!("Unsupported synthetic sine state version {version}"));
                }
                let lv = f64::from_le_bytes([
                    bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14],
                    bytes[15],
                ]);
                if !lv.is_finite() {
                    return Err("Non-finite level in synthetic sine state".to_string());
                }
                *level = lv.clamp(0.0, 1.0);
                Ok(())
            }
        }
    }

    pub fn process_block(
        &mut self,
        shm: &mut ShmAudioBuffer,
        midi_events: &[PluginMidiEvent],
        param_changes: &[ParamChangeEvent],
    ) -> Result<u32, String> {
        for change in param_changes {
            let _ = self.set_param(change.param_id, change.value);
        }

        let slices = shm.host_slices_mut().map_err(|e| e.to_string())?;
        let n = slices.num_frames;

        match &mut self.kind {
            SyntheticKind::Gain {
                gain,
                pan,
                sidechain_duck,
                ..
            } => {
                let g = *gain as f32;
                let p = *pan as f32;
                let duck = *sidechain_duck as f32;
                let left_gain = g * (1.0 - p).min(1.0);
                let right_gain = g * (1.0 + p).min(1.0);

                for i in 0..n {
                    let duck_scale = if slices.has_sidechain && duck > 0.0 {
                        let sc_env = slices.sc_l[i].abs().max(slices.sc_r[i].abs()).clamp(0.0, 1.0);
                        (1.0 - duck * sc_env).clamp(0.0, 1.0)
                    } else {
                        1.0
                    };
                    slices.out_l[i] = soft_clip(slices.in_l[i] * left_gain * duck_scale);
                    slices.out_r[i] = soft_clip(slices.in_r[i] * right_gain * duck_scale);
                }
                Ok(GAIN_LATENCY_SAMPLES)
            }
            SyntheticKind::SineSynth {
                level,
                sample_rate,
                voices,
            } => {
                let mut sorted: Vec<PluginMidiEvent> = midi_events.to_vec();
                sorted.sort_by_key(|ev| ev.sample_offset);
                let mut ev_idx = 0usize;
                let master = *level as f32;
                let sr = *sample_rate;

                for i in 0..n {
                    while ev_idx < sorted.len() && (sorted[ev_idx].sample_offset as usize) <= i {
                        apply_midi_event(voices, sorted[ev_idx], sr);
                        ev_idx += 1;
                    }

                    let mut sum = 0.0_f32;
                    for voice in voices.iter_mut() {
                        if voice.active {
                            sum += (voice.phase.sin() as f32) * voice.amp;
                            voice.phase = (voice.phase + voice.phase_inc) % TAU;
                        }
                    }
                    let sample = soft_clip(sum * master);
                    slices.out_l[i] = sample;
                    slices.out_r[i] = sample;
                }
                while ev_idx < sorted.len() {
                    apply_midi_event(voices, sorted[ev_idx], sr);
                    ev_idx += 1;
                }
                voices.retain(|v| v.active);
                Ok(0)
            }
        }
    }
}

fn apply_midi_event(voices: &mut Vec<SineVoice>, ev: PluginMidiEvent, sample_rate: f64) {
    let kind = ev.status & 0xF0;
    let note = ev.data1 & 0x7F;
    let vel = ev.data2 & 0x7F;

    if kind == 0x90 && vel > 0 {
        let freq = 440.0 * 2.0_f64.powf((f64::from(note) - 69.0) / 12.0);
        let phase_inc = TAU * freq / sample_rate;
        let amp = (f32::from(vel) / 127.0) * 0.25;
        if let Some(existing) = voices.iter_mut().find(|v| v.note == note) {
            existing.amp = amp;
            existing.phase_inc = phase_inc;
            existing.active = true;
            return;
        }
        if voices.len() >= 16 {
            voices.remove(0);
        }
        voices.push(SineVoice {
            note,
            phase: 0.0,
            phase_inc,
            amp,
            active: true,
        });
    } else if kind == 0x80 || (kind == 0x90 && vel == 0) {
        for voice in voices.iter_mut() {
            if voice.note == note {
                voice.active = false;
            }
        }
    }
}

/// Linear for signals inside `[-1.0, 1.0]` and smooth soft saturation beyond unity.
#[inline]
fn soft_clip(x: f32) -> f32 {
    if x.abs() <= 1.0 {
        x
    } else {
        let over = x.abs() - 1.0;
        x.signum() * (1.0 + over.tanh() * 0.25)
    }
}
