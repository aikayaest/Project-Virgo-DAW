//! Pure-Rust SoundFont 2 (`.sf2`) synthesizer wrapping `rustysynth`.
//!
//! Provides:
//! - [`Sf2Cache`]: thread-safe cached `Arc<SoundFont>` loader by canonical/normalized path
//! - [`Sf2Synth`]: real-time zero-allocation block renderer with bank/program select,
//!   note on/off, all-notes-off, CC64 sustain pedal, pitch bend, and offline MIDI rendering
//! - [`build_minimal_sf2_bytes`]: pure-Rust SF2 2.01 binary writer for procedural instruments and tests.

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufReader, Cursor};
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};

use rustysynth::{SoundFont, Synthesizer, SynthesizerSettings};
use serde::{Deserialize, Serialize};
use virgo_model::MidiNote;

use crate::DspError;

/// Metadata for a single SoundFont preset.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Sf2PresetInfo {
    pub bank: i32,
    pub program: i32,
    pub name: String,
}

/// List all presets in a loaded `SoundFont`, sorted by `(bank, program)`.
#[must_use]
pub fn list_sf2_presets(sf: &SoundFont) -> Vec<Sf2PresetInfo> {
    let mut presets: Vec<Sf2PresetInfo> = sf
        .get_presets()
        .iter()
        .map(|p| Sf2PresetInfo {
            bank: p.get_bank_number(),
            program: p.get_patch_number(),
            name: p.get_name().to_string(),
        })
        .collect();
    presets.sort_by_key(|p| (p.bank, p.program));
    presets
}

/// Load a `SoundFont` directly from an in-memory `.sf2` byte slice.
pub fn load_sf2_from_bytes(bytes: &[u8]) -> Result<Arc<SoundFont>, DspError> {
    let mut cursor = Cursor::new(bytes);
    let sf = SoundFont::new(&mut cursor).map_err(|e| DspError::SoundFont(e.to_string()))?;
    Ok(Arc::new(sf))
}

/// Thread-safe cache of loaded `Arc<SoundFont>` instances keyed by file path.
#[derive(Debug, Default)]
pub struct Sf2Cache {
    entries: RwLock<HashMap<PathBuf, Arc<SoundFont>>>,
}

impl Sf2Cache {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Return a cached `Arc<SoundFont>` for `path`, or load & parse it from disk once.
    pub fn get_or_load(&self, path: impl AsRef<Path>) -> Result<Arc<SoundFont>, DspError> {
        let p = path.as_ref();
        let key = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());

        {
            let guard = self
                .entries
                .read()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(found) = guard.get(&key) {
                return Ok(Arc::clone(found));
            }
        }

        let file = File::open(p).map_err(|e| {
            DspError::Io(format!("Failed to open SoundFont '{}': {e}", p.display()))
        })?;
        let mut reader = BufReader::new(file);
        let sf = SoundFont::new(&mut reader).map_err(|e| DspError::SoundFont(e.to_string()))?;
        let arc = Arc::new(sf);

        let mut guard = self
            .entries
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.insert(key, Arc::clone(&arc));
        Ok(arc)
    }

    /// Insert a pre-loaded `Arc<SoundFont>` under a logical path key.
    pub fn insert(&self, path: impl Into<PathBuf>, soundfont: Arc<SoundFont>) {
        let mut guard = self
            .entries
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.insert(path.into(), soundfont);
    }

    /// Check how many SoundFonts are currently cached.
    #[must_use]
    pub fn len(&self) -> usize {
        self.entries
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .len()
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Remove all cached SoundFonts.
    pub fn clear(&self) {
        let mut guard = self
            .entries
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.clear();
    }
}

/// Real-time polyphonic SoundFont 2 synthesizer wrapping `rustysynth::Synthesizer`.
pub struct Sf2Synth {
    synth: Synthesizer,
    sample_rate: u32,
    default_channel: i32,
}

impl Sf2Synth {
    /// Create a new SF2 synthesizer at `sample_rate` Hz (reverb & chorus enabled by default).
    pub fn new(soundfont: Arc<SoundFont>, sample_rate: u32) -> Result<Self, DspError> {
        Self::with_options(soundfont, sample_rate, 64, true)
    }

    /// Create an SF2 synthesizer with custom polyphony and built-in FX settings.
    pub fn with_options(
        soundfont: Arc<SoundFont>,
        sample_rate: u32,
        max_polyphony: usize,
        enable_reverb_and_chorus: bool,
    ) -> Result<Self, DspError> {
        let sr = sample_rate.clamp(16_000, 192_000);
        let mut settings = SynthesizerSettings::new(sr as i32);
        settings.maximum_polyphony = max_polyphony.clamp(8, 256);
        settings.enable_reverb_and_chorus = enable_reverb_and_chorus;
        let synth = Synthesizer::new(&soundfont, &settings)
            .map_err(|e| DspError::SoundFont(e.to_string()))?;
        Ok(Self {
            synth,
            sample_rate: sr,
            default_channel: 0,
        })
    }

    #[must_use]
    pub fn sample_rate(&self) -> u32 {
        self.sample_rate
    }

    /// List all presets available in the attached SoundFont.
    #[must_use]
    pub fn list_presets(&self) -> Vec<Sf2PresetInfo> {
        list_sf2_presets(self.synth.get_sound_font())
    }

    /// Set master volume scalar on the underlying synthesizer.
    pub fn set_master_volume(&mut self, volume: f32) {
        self.synth.set_master_volume(volume.clamp(0.0, 2.0));
    }

    /// Select SoundFont bank and program on the specified MIDI channel (`0..=15`).
    pub fn select_preset(&mut self, channel: i32, bank: i32, program: i32) {
        let ch = channel.clamp(0, 15);
        // Channel 9 in GM auto-adds 128 inside rustysynth::Channel::set_bank
        let bank_val = if ch == 9 && bank >= 128 {
            bank - 128
        } else {
            bank.max(0)
        };
        let prog_val = program.clamp(0, 127);
        self.synth.process_midi_message(ch, 0xB0, 0x00, bank_val);
        self.synth.process_midi_message(ch, 0xC0, prog_val, 0);
    }

    /// Select SoundFont bank and program on the default channel (`0`).
    pub fn select_bank_program(&mut self, bank: i32, program: i32) {
        self.select_preset(self.default_channel, bank, program);
    }

    /// Trigger a MIDI Note On on `channel` (`0..=15`).
    pub fn note_on(&mut self, channel: i32, key: i32, velocity: i32) {
        let ch = channel.clamp(0, 15);
        let k = key.clamp(0, 127);
        let v = velocity.clamp(0, 127);
        self.synth.note_on(ch, k, v);
    }

    /// Trigger a MIDI Note Off on `channel` (`0..=15`).
    pub fn note_off(&mut self, channel: i32, key: i32) {
        let ch = channel.clamp(0, 15);
        let k = key.clamp(0, 127);
        self.synth.note_off(ch, k);
    }

    /// Release or immediately stop all active voices across all channels.
    pub fn all_notes_off(&mut self, immediate: bool) {
        self.synth.note_off_all(immediate);
    }

    /// Set MIDI Sustain Pedal (CC64) on `channel`.
    pub fn set_sustain_cc64(&mut self, channel: i32, down: bool) {
        let ch = channel.clamp(0, 15);
        let val = if down { 127 } else { 0 };
        self.synth.process_midi_message(ch, 0xB0, 0x40, val);
    }

    /// Set MIDI Pitch Bend on `channel` from normalized `[-1.0, 1.0]`.
    pub fn set_pitch_bend(&mut self, channel: i32, normalized: f32) {
        let norm = normalized.clamp(-1.0, 1.0);
        let raw = ((norm * 8192.0) + 8192.0).round().clamp(0.0, 16_383.0) as i32;
        self.set_pitch_bend_raw(channel, raw as u16);
    }

    /// Set MIDI Pitch Bend on `channel` from 14-bit value `0..=16383` (center `8192`).
    pub fn set_pitch_bend_raw(&mut self, channel: i32, value_14bit: u16) {
        let ch = channel.clamp(0, 15);
        let clamped = i32::from(value_14bit.min(16_383));
        let lsb = clamped & 0x7F;
        let msb = (clamped >> 7) & 0x7F;
        self.synth.process_midi_message(ch, 0xE0, lsb, msb);
    }

    /// Forward an arbitrary raw MIDI channel message to `rustysynth`.
    pub fn process_midi_message(&mut self, channel: i32, command: i32, data1: i32, data2: i32) {
        self.synth
            .process_midi_message(channel.clamp(0, 15), command, data1, data2);
    }

    /// Reset all voices and controllers cleanly.
    pub fn reset(&mut self) {
        self.synth.reset();
    }

    /// Zero-allocation stereo block render into `left` and `right`.
    pub fn process_block(&mut self, left: &mut [f32], right: &mut [f32]) {
        let n = left.len().min(right.len());
        if n == 0 {
            return;
        }
        self.synth.render(&mut left[..n], &mut right[..n]);
    }

    /// Offline render a list of `MidiNote`s using the given `(bank, program)` at `bpm`.
    #[must_use]
    pub fn render_notes(
        &mut self,
        notes: &[MidiNote],
        bank: i32,
        program: i32,
        bpm: f64,
        total_samples: usize,
    ) -> (Vec<f32>, Vec<f32>) {
        let mut left = vec![0.0_f32; total_samples];
        let mut right = vec![0.0_f32; total_samples];
        if notes.is_empty() || total_samples == 0 {
            return (left, right);
        }

        self.reset();
        let channel = if bank >= 128 { 9 } else { 0 };
        self.select_preset(channel, bank, program);

        let sr = f64::from(self.sample_rate);
        let sec_per_beat = 60.0 / bpm.max(20.0);

        let mut events: Vec<(usize, bool, i32, i32)> = Vec::with_capacity(notes.len() * 2);
        for n in notes {
            let start_s = (n.start_beat * sec_per_beat).max(0.0);
            let dur_s = (n.duration_beat * sec_per_beat).max(0.03);
            let s_idx = (start_s * sr).round() as usize;
            if s_idx >= total_samples {
                continue;
            }
            let e_idx = ((start_s + dur_s) * sr).round().min(total_samples as f64) as usize;
            events.push((s_idx, true, n.pitch, n.velocity));
            if e_idx < total_samples {
                events.push((e_idx, false, n.pitch, 0));
            }
        }
        events.sort_by_key(|&(sample, is_on, _, _)| (sample, is_on));

        let mut cursor = 0_usize;
        let mut ev_idx = 0_usize;
        while cursor < total_samples {
            while ev_idx < events.len() && events[ev_idx].0 <= cursor {
                let (_, is_on, pitch, vel) = events[ev_idx];
                if is_on {
                    self.note_on(channel, pitch, vel);
                } else {
                    self.note_off(channel, pitch);
                }
                ev_idx += 1;
            }
            let next_ev = if ev_idx < events.len() {
                events[ev_idx].0.min(total_samples)
            } else {
                total_samples
            };
            let chunk_end = next_ev.min(cursor + 256).max(cursor + 1).min(total_samples);
            self.process_block(&mut left[cursor..chunk_end], &mut right[cursor..chunk_end]);
            cursor = chunk_end;
        }

        (left, right)
    }
}

// ---------------------------------------------------------------------------
// Spec-compliant SoundFont 2.01 (.sf2) minimal binary builder (pure Rust)
// ---------------------------------------------------------------------------

fn sf2_chunk(tag: &[u8; 4], payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(8 + payload.len() + (payload.len() & 1));
    out.extend_from_slice(tag);
    out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    out.extend_from_slice(payload);
    if (payload.len() & 1) == 1 {
        out.push(0);
    }
    out
}

fn sf2_list(list_type: &[u8; 4], subchunks: &[Vec<u8>]) -> Vec<u8> {
    let body_len: usize = 4 + subchunks.iter().map(Vec::len).sum::<usize>();
    let mut body = Vec::with_capacity(body_len);
    body.extend_from_slice(list_type);
    for sc in subchunks {
        body.extend_from_slice(sc);
    }
    sf2_chunk(b"LIST", &body)
}

fn sf2_pad20(text: &str) -> [u8; 20] {
    let mut buf = [0_u8; 20];
    let bytes = text.as_bytes();
    let copy_len = bytes.len().min(19);
    buf[..copy_len].copy_from_slice(&bytes[..copy_len]);
    buf
}

fn seconds_to_timecents(sec: f64) -> i16 {
    let s = sec.max(0.001);
    (1200.0 * s.log2()).round().clamp(-12_000.0, 8_000.0) as i16
}

/// Build a valid single-preset SoundFont 2.01 (`.sf2`) binary blob in memory from a mono f32
/// sample buffer. Loops cleanly across the sample when `loop_mode == 1`.
#[allow(clippy::too_many_arguments)]
#[must_use]
pub fn build_minimal_sf2_bytes(
    soundfont_name: &str,
    preset_name: &str,
    sample_rate: u32,
    root_key: u8,
    pcm_f32: &[f32],
    loop_start: usize,
    loop_end: usize,
    loop_mode: u16,
) -> Vec<u8> {
    let n = pcm_f32.len();
    let mut smpl = Vec::with_capacity((n + 46) * 2);
    for &s in pcm_f32 {
        let v = (s.clamp(-1.0, 1.0) * 32_767.0).round() as i16;
        smpl.extend_from_slice(&v.to_le_bytes());
    }
    // SF2 spec mandates 46 zero samples trailing every sample entry
    smpl.resize((n + 46) * 2, 0);

    let s_start = 0_u32;
    let s_end = n as u32;
    let (l_start, l_end) = if (loop_mode & 1) != 0 && n > 4 {
        let ls = loop_start.min(n.saturating_sub(2)) as u32;
        let le = loop_end.clamp((ls as usize) + 1, n.saturating_sub(1)) as u32;
        (ls, le)
    } else {
        (0, 0)
    };

    // phdr: preset + EOP (38 bytes each)
    let mut phdr = Vec::with_capacity(76);
    phdr.extend_from_slice(&sf2_pad20(preset_name));
    phdr.extend_from_slice(&0_u16.to_le_bytes()); // program 0
    phdr.extend_from_slice(&0_u16.to_le_bytes()); // bank 0
    phdr.extend_from_slice(&0_u16.to_le_bytes()); // pbag 0
    phdr.extend_from_slice(&0_u32.to_le_bytes());
    phdr.extend_from_slice(&0_u32.to_le_bytes());
    phdr.extend_from_slice(&0_u32.to_le_bytes());
    phdr.extend_from_slice(&sf2_pad20("EOP"));
    phdr.extend_from_slice(&0_u16.to_le_bytes());
    phdr.extend_from_slice(&0_u16.to_le_bytes());
    phdr.extend_from_slice(&1_u16.to_le_bytes());
    phdr.extend_from_slice(&0_u32.to_le_bytes());
    phdr.extend_from_slice(&0_u32.to_le_bytes());
    phdr.extend_from_slice(&0_u32.to_le_bytes());

    // pbag: 2 records (4 bytes each)
    let mut pbag = Vec::with_capacity(8);
    pbag.extend_from_slice(&0_u16.to_le_bytes());
    pbag.extend_from_slice(&0_u16.to_le_bytes());
    pbag.extend_from_slice(&1_u16.to_le_bytes());
    pbag.extend_from_slice(&0_u16.to_le_bytes());

    // pmod: 1 terminal record (10 bytes)
    let pmod = vec![0_u8; 10];

    // pgen: GEN_INSTRUMENT (41) -> 0, plus terminal
    let mut pgen = Vec::with_capacity(8);
    pgen.extend_from_slice(&41_u16.to_le_bytes());
    pgen.extend_from_slice(&0_u16.to_le_bytes());
    pgen.extend_from_slice(&0_u16.to_le_bytes());
    pgen.extend_from_slice(&0_u16.to_le_bytes());

    // inst: instrument + EOI (22 bytes each)
    let mut inst = Vec::with_capacity(44);
    inst.extend_from_slice(&sf2_pad20(preset_name));
    inst.extend_from_slice(&0_u16.to_le_bytes());
    inst.extend_from_slice(&sf2_pad20("EOI"));
    inst.extend_from_slice(&1_u16.to_le_bytes());

    // igen: key range, vel range, attack, release, sample modes, root key, sample_id
    let gens: &[(u16, u16)] = &[
        (43, 0x7F00),                                            // keyRange 0..127
        (44, 0x7F00),                                            // velRange 0..127
        (34, seconds_to_timecents(0.005) as u16),                // attackVolEnv
        (38, seconds_to_timecents(0.25) as u16),                 // releaseVolEnv
        (54, loop_mode),                                         // sampleModes
        (58, u16::from(root_key.min(127))),                      // overridingRootKey
        (53, 0),                                                 // sampleID = 0
    ];
    let mut igen = Vec::with_capacity((gens.len() + 1) * 4);
    for &(op, amt) in gens {
        igen.extend_from_slice(&op.to_le_bytes());
        igen.extend_from_slice(&amt.to_le_bytes());
    }
    igen.extend_from_slice(&0_u16.to_le_bytes());
    igen.extend_from_slice(&0_u16.to_le_bytes());

    // ibag: 2 records (4 bytes each)
    let mut ibag = Vec::with_capacity(8);
    ibag.extend_from_slice(&0_u16.to_le_bytes());
    ibag.extend_from_slice(&0_u16.to_le_bytes());
    ibag.extend_from_slice(&(gens.len() as u16).to_le_bytes());
    ibag.extend_from_slice(&0_u16.to_le_bytes());

    let imod = vec![0_u8; 10];

    // shdr: sample + EOS (46 bytes each)
    let mut shdr = Vec::with_capacity(92);
    shdr.extend_from_slice(&sf2_pad20("tone"));
    shdr.extend_from_slice(&s_start.to_le_bytes());
    shdr.extend_from_slice(&s_end.to_le_bytes());
    shdr.extend_from_slice(&l_start.to_le_bytes());
    shdr.extend_from_slice(&l_end.to_le_bytes());
    shdr.extend_from_slice(&sample_rate.max(8000).to_le_bytes());
    shdr.push(root_key.min(127));
    shdr.push(0); // pitchCorrection
    shdr.extend_from_slice(&0_u16.to_le_bytes()); // sampleLink
    shdr.extend_from_slice(&1_u16.to_le_bytes()); // monoSample
    // Terminal EOS
    shdr.extend_from_slice(&sf2_pad20("EOS"));
    shdr.resize(92, 0);

    // SF2 2.01 spec: INFO text sub-chunks must be null-terminated AND even-sized (size includes pad)
    let even_cstr = |s: &str| -> Vec<u8> {
        let mut b = s.as_bytes().to_vec();
        b.push(0);
        if (b.len() & 1) == 1 {
            b.push(0);
        }
        b
    };

    let inam = even_cstr(soundfont_name);
    let isng = even_cstr("EMU8000");
    let isft = even_cstr("Virgo Studio DSP SF2");
    let mut ifil = Vec::with_capacity(4);
    ifil.extend_from_slice(&2_u16.to_le_bytes());
    ifil.extend_from_slice(&1_u16.to_le_bytes());

    let info = sf2_list(
        b"INFO",
        &[
            sf2_chunk(b"ifil", &ifil),
            sf2_chunk(b"isng", &isng),
            sf2_chunk(b"INAM", &inam),
            sf2_chunk(b"ISFT", &isft),
        ],
    );
    let sdta = sf2_list(b"sdta", &[sf2_chunk(b"smpl", &smpl)]);
    let pdta = sf2_list(
        b"pdta",
        &[
            sf2_chunk(b"phdr", &phdr),
            sf2_chunk(b"pbag", &pbag),
            sf2_chunk(b"pmod", &pmod),
            sf2_chunk(b"pgen", &pgen),
            sf2_chunk(b"inst", &inst),
            sf2_chunk(b"ibag", &ibag),
            sf2_chunk(b"imod", &imod),
            sf2_chunk(b"igen", &igen),
            sf2_chunk(b"shdr", &shdr),
        ],
    );

    let mut riff_body = Vec::with_capacity(4 + info.len() + sdta.len() + pdta.len());
    riff_body.extend_from_slice(b"sfbk");
    riff_body.extend_from_slice(&info);
    riff_body.extend_from_slice(&sdta);
    riff_body.extend_from_slice(&pdta);

    let mut out = Vec::with_capacity(8 + riff_body.len());
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(riff_body.len() as u32).to_le_bytes());
    out.extend_from_slice(&riff_body);
    out
}
