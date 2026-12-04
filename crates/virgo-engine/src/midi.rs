//! Native Windows WinMM / cross-platform MIDI input manager (`midir = "0.11"`) with
//! live routing into the real-time audio engine and latency-compensated MIDI recording.

use crate::error::{EngineError, EngineResult};
use crate::meters::MeterBank;
use crate::processor::LiveMidiEvent;
use midir::{Ignore, MidiInput, MidiInputConnection};
use serde::{Deserialize, Serialize};
use std::fmt;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

const NO_TRACK_TARGET: usize = usize::MAX;

/// Metadata describing an available host MIDI input port.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MidiPortInfo {
    pub index: usize,
    pub id: String,
    pub name: String,
}

/// A live MIDI event stamped with its latency-compensated musical beat position.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct RecordedMidiEvent {
    pub beat: f64,
    pub event: LiveMidiEvent,
}

/// Parse raw MIDI 1.0 channel voice bytes into a [`LiveMidiEvent`].
///
/// Supports Note On (with velocity 0 mapped to Note Off), Note Off, Control Change (including
/// CC 64 sustain and CC 120/123 mapped to `AllNotesOff`), and 14-bit Pitch Bend.
#[must_use]
pub fn parse_midi_message(bytes: &[u8], track_index: Option<usize>) -> Option<LiveMidiEvent> {
    let status = *bytes.first()?;
    let msg_type = status & 0xF0;

    match msg_type {
        0x90 => {
            let pitch = (*bytes.get(1)?) & 0x7F;
            let velocity = (*bytes.get(2)?) & 0x7F;
            if velocity == 0 {
                Some(LiveMidiEvent::NoteOff { track_index, pitch })
            } else {
                Some(LiveMidiEvent::NoteOn {
                    track_index,
                    pitch,
                    velocity,
                })
            }
        }
        0x80 => {
            let pitch = (*bytes.get(1)?) & 0x7F;
            Some(LiveMidiEvent::NoteOff { track_index, pitch })
        }
        0xB0 => {
            let cc = (*bytes.get(1)?) & 0x7F;
            let value = (*bytes.get(2)?) & 0x7F;
            if cc == 120 || cc == 123 {
                Some(LiveMidiEvent::AllNotesOff)
            } else {
                Some(LiveMidiEvent::ControlChange { cc, value })
            }
        }
        0xE0 => {
            let lsb = i16::from((*bytes.get(1)?) & 0x7F);
            let msb = i16::from((*bytes.get(2)?) & 0x7F);
            let raw_14bit = (msb << 7) | lsb;
            Some(LiveMidiEvent::PitchBend {
                value: raw_14bit - 8192,
            })
        }
        _ => None,
    }
}

/// Compute a latency-compensated musical beat position given the live playhead beat,
/// tempo in BPM, and input latency compensation in milliseconds.
#[must_use]
pub fn compensate_midi_beat(beat_pos: f64, bpm: f64, latency_ms: f64) -> f64 {
    if !beat_pos.is_finite() {
        return 0.0;
    }
    let valid_bpm = if bpm.is_finite() {
        bpm.clamp(20.0, 300.0)
    } else {
        118.0
    };
    let valid_latency = if latency_ms.is_finite() {
        latency_ms.max(0.0)
    } else {
        0.0
    };
    let latency_beats = (valid_latency / 1000.0) * (valid_bpm / 60.0);
    (beat_pos - latency_beats).max(0.0)
}

/// Thread-safe native MIDI input connection and optional latency-compensated event recorder.
pub struct MidiInputManager {
    connection: Option<MidiInputConnection<()>>,
    connected_port: Option<MidiPortInfo>,
    recorded_events: Arc<Mutex<Vec<RecordedMidiEvent>>>,
    recording_enabled: Arc<AtomicBool>,
    latency_comp_ms_bits: Arc<AtomicU32>,
    target_track: Arc<AtomicUsize>,
}

impl fmt::Debug for MidiInputManager {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("MidiInputManager")
            .field("connected_port", &self.connected_port)
            .field(
                "recording_enabled",
                &self.recording_enabled.load(Ordering::Relaxed),
            )
            .finish()
    }
}

impl Default for MidiInputManager {
    fn default() -> Self {
        Self::new()
    }
}

impl MidiInputManager {
    /// Create a disconnected [`MidiInputManager`].
    #[must_use]
    pub fn new() -> Self {
        Self {
            connection: None,
            connected_port: None,
            recorded_events: Arc::new(Mutex::new(Vec::new())),
            recording_enabled: Arc::new(AtomicBool::new(false)),
            latency_comp_ms_bits: Arc::new(AtomicU32::new(0.0_f32.to_bits())),
            target_track: Arc::new(AtomicUsize::new(NO_TRACK_TARGET)),
        }
    }

    /// Enumerate all available native host MIDI input ports (WinMM on Windows).
    pub fn list_midi_inputs() -> EngineResult<Vec<MidiPortInfo>> {
        let mut midi_in = MidiInput::new("Virgo Studio MIDI Enum")
            .map_err(|e| EngineError::Midi(format!("MIDI init failed: {e}")))?;
        midi_in.ignore(Ignore::SysexAndActiveSense);

        let ports = midi_in.ports();
        let mut out = Vec::with_capacity(ports.len());
        for (index, port) in ports.iter().enumerate() {
            let name = midi_in
                .port_name(port)
                .unwrap_or_else(|_| format!("MIDI Input {index}"));
            out.push(MidiPortInfo {
                index,
                id: port.id(),
                name,
            });
        }
        Ok(out)
    }

    /// Connect to the specified MIDI input port (or the first available port when `port_name` is
    /// `None`), forwarding parsed events to `on_event` and optionally capturing them into the
    /// latency-compensated recording buffer when MIDI recording is engaged.
    pub fn connect<F>(
        &mut self,
        port_name: Option<&str>,
        meters: Arc<MeterBank>,
        mut on_event: F,
    ) -> EngineResult<MidiPortInfo>
    where
        F: FnMut(LiveMidiEvent) + Send + 'static,
    {
        self.disconnect();

        let mut midi_in = MidiInput::new("Virgo Studio MIDI Input")
            .map_err(|e| EngineError::Midi(format!("MIDI init failed: {e}")))?;
        midi_in.ignore(Ignore::SysexAndActiveSense);

        let ports = midi_in.ports();
        if ports.is_empty() {
            return Err(EngineError::Midi(
                "No MIDI input ports available".to_string(),
            ));
        }

        let mut selected: Option<(usize, midir::MidiInputPort, String)> = None;
        if let Some(requested) = port_name {
            let req_lower = requested.to_ascii_lowercase();
            // Prefer exact match first, then case-insensitive substring match.
            for (idx, port) in ports.iter().enumerate() {
                let name = midi_in
                    .port_name(port)
                    .unwrap_or_else(|_| format!("MIDI Input {idx}"));
                if name == requested || port.id() == requested {
                    selected = Some((idx, port.clone(), name));
                    break;
                }
            }
            if selected.is_none() {
                for (idx, port) in ports.iter().enumerate() {
                    let name = midi_in
                        .port_name(port)
                        .unwrap_or_else(|_| format!("MIDI Input {idx}"));
                    if name.to_ascii_lowercase().contains(&req_lower) {
                        selected = Some((idx, port.clone(), name));
                        break;
                    }
                }
            }
            if selected.is_none() {
                return Err(EngineError::Midi(format!(
                    "MIDI input port '{requested}' not found"
                )));
            }
        } else if let Some(first_port) = ports.first() {
            let name = midi_in
                .port_name(first_port)
                .unwrap_or_else(|_| "MIDI Input 0".to_string());
            selected = Some((0, first_port.clone(), name));
        }

        let (index, port, name) = selected
            .ok_or_else(|| EngineError::Midi("No matching MIDI input port".to_string()))?;

        let port_info = MidiPortInfo {
            index,
            id: port.id(),
            name: name.clone(),
        };

        let recorded_events = Arc::clone(&self.recorded_events);
        let recording_enabled = Arc::clone(&self.recording_enabled);
        let latency_comp_ms_bits = Arc::clone(&self.latency_comp_ms_bits);
        let target_track = Arc::clone(&self.target_track);

        let connection = midi_in
            .connect(
                &port,
                "virgo-live-midi-in",
                move |_timestamp_us, message, _| {
                    let raw_target = target_track.load(Ordering::Relaxed);
                    let track_index = if raw_target == NO_TRACK_TARGET {
                        None
                    } else {
                        Some(raw_target)
                    };

                    let Some(event) = parse_midi_message(message, track_index) else {
                        return;
                    };

                    on_event(event);

                    if recording_enabled.load(Ordering::Acquire)
                        && meters.is_recording()
                        && meters.count_in_beats_remaining() <= 0.0
                    {
                        let latency_ms =
                            f64::from(f32::from_bits(latency_comp_ms_bits.load(Ordering::Relaxed)));
                        let beat = compensate_midi_beat(meters.beat_pos(), meters.bpm(), latency_ms);
                        if let Ok(mut buf) = recorded_events.lock() {
                            buf.push(RecordedMidiEvent { beat, event });
                        }
                    }
                },
                (),
            )
            .map_err(|e| EngineError::Midi(format!("Failed to connect MIDI port '{name}': {e}")))?;

        self.connection = Some(connection);
        self.connected_port = Some(port_info.clone());
        Ok(port_info)
    }

    /// Close any active MIDI input connection.
    pub fn disconnect(&mut self) {
        if let Some(conn) = self.connection.take() {
            let _ = conn.close();
        }
        self.connected_port = None;
    }

    /// Returns metadata for the currently connected MIDI input port, if any.
    #[must_use]
    pub fn connected_port(&self) -> Option<MidiPortInfo> {
        self.connected_port.clone()
    }

    /// Returns `true` when actively connected to a MIDI input port.
    #[must_use]
    pub fn is_connected(&self) -> bool {
        self.connection.is_some()
    }

    /// Set the target track index stamped on incoming MIDI note events (`None` = armed track).
    pub fn set_target_track(&self, track_index: Option<usize>) {
        let encoded = track_index.unwrap_or(NO_TRACK_TARGET);
        self.target_track.store(encoded, Ordering::Relaxed);
    }

    /// Set input latency compensation in milliseconds applied to recorded MIDI beat timestamps.
    pub fn set_latency_compensation_ms(&self, latency_ms: f32) {
        let clamped = if latency_ms.is_finite() {
            latency_ms.max(0.0)
        } else {
            0.0
        };
        self.latency_comp_ms_bits
            .store(clamped.to_bits(), Ordering::Relaxed);
    }

    /// Clear previous recorded MIDI events and arm MIDI recording capture.
    pub fn start_recording(&self) {
        if let Ok(mut buf) = self.recorded_events.lock() {
            buf.clear();
        }
        self.recording_enabled.store(true, Ordering::Release);
    }

    /// Disarm MIDI recording capture and return all recorded events in chronological order.
    #[must_use]
    pub fn stop_recording(&self) -> Vec<RecordedMidiEvent> {
        self.recording_enabled.store(false, Ordering::Release);
        self.take_recorded_events()
    }

    /// Drain and return all buffered recorded MIDI events.
    #[must_use]
    pub fn take_recorded_events(&self) -> Vec<RecordedMidiEvent> {
        self.recorded_events
            .lock()
            .map(|mut buf| std::mem::take(&mut *buf))
            .unwrap_or_default()
    }

    /// Direct handle to the shared thread-safe recorded MIDI buffer.
    #[must_use]
    pub fn recorded_buffer(&self) -> Arc<Mutex<Vec<RecordedMidiEvent>>> {
        Arc::clone(&self.recorded_events)
    }

    /// Record a MIDI event directly (useful for virtual piano-roll recording or deterministic tests).
    pub fn record_manual_event(&self, event: LiveMidiEvent, meters: &MeterBank) {
        if !self.recording_enabled.load(Ordering::Acquire) {
            return;
        }
        let latency_ms =
            f64::from(f32::from_bits(self.latency_comp_ms_bits.load(Ordering::Relaxed)));
        let beat = compensate_midi_beat(meters.beat_pos(), meters.bpm(), latency_ms);
        if let Ok(mut buf) = self.recorded_events.lock() {
            buf.push(RecordedMidiEvent { beat, event });
        }
    }
}

impl Drop for MidiInputManager {
    fn drop(&mut self) {
        self.disconnect();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enumerate_native_midi_input_ports_succeeds() -> Result<(), Box<dyn std::error::Error>> {
        let ports = MidiInputManager::list_midi_inputs()?;
        for (i, port) in ports.iter().enumerate() {
            assert_eq!(port.index, i);
            assert!(!port.name.is_empty());
        }
        Ok(())
    }

    #[test]
    fn parse_midi_channel_voice_messages_and_latency_compensation() {
        assert_eq!(
            parse_midi_message(&[0x90, 60, 100], Some(2)),
            Some(LiveMidiEvent::NoteOn {
                track_index: Some(2),
                pitch: 60,
                velocity: 100,
            })
        );
        // NoteOn with velocity 0 must normalize to NoteOff.
        assert_eq!(
            parse_midi_message(&[0x93, 60, 0], None),
            Some(LiveMidiEvent::NoteOff {
                track_index: None,
                pitch: 60,
            })
        );
        assert_eq!(
            parse_midi_message(&[0x80, 64, 64], Some(0)),
            Some(LiveMidiEvent::NoteOff {
                track_index: Some(0),
                pitch: 64,
            })
        );
        // CC64 sustain pedal
        assert_eq!(
            parse_midi_message(&[0xB0, 64, 127], None),
            Some(LiveMidiEvent::ControlChange { cc: 64, value: 127 })
        );
        // CC123 All Notes Off
        assert_eq!(
            parse_midi_message(&[0xB0, 123, 0], None),
            Some(LiveMidiEvent::AllNotesOff)
        );
        // Pitch bend center (0x00, 0x40 => 8192 - 8192 = 0) and max (0x7F, 0x7F => 8191)
        assert_eq!(
            parse_midi_message(&[0xE0, 0x00, 0x40], None),
            Some(LiveMidiEvent::PitchBend { value: 0 })
        );
        assert_eq!(
            parse_midi_message(&[0xE0, 0x7F, 0x7F], None),
            Some(LiveMidiEvent::PitchBend { value: 8191 })
        );
        assert_eq!(
            parse_midi_message(&[0xE0, 0x00, 0x00], None),
            Some(LiveMidiEvent::PitchBend { value: -8192 })
        );

        // At 120 BPM (2 beats/sec), 50ms latency = 0.1 beats compensation.
        let comp = compensate_midi_beat(4.5, 120.0, 50.0);
        assert!((comp - 4.4).abs() < 1e-9);
        assert_eq!(compensate_midi_beat(0.02, 120.0, 50.0), 0.0);
    }

    #[test]
    fn manual_midi_recording_applies_latency_compensation() {
        let mgr = MidiInputManager::new();
        let meters = MeterBank::new();
        meters.publish_transport(true, true, 120.0, 8.25, 0, 0.0);

        mgr.set_latency_compensation_ms(25.0); // 25ms @ 120 BPM = 0.05 beats
        mgr.start_recording();
        mgr.record_manual_event(
            LiveMidiEvent::NoteOn {
                track_index: Some(0),
                pitch: 69,
                velocity: 120,
            },
            &meters,
        );

        let recorded = mgr.stop_recording();
        assert_eq!(recorded.len(), 1);
        assert!((recorded[0].beat - 8.20).abs() < 1e-6);
    }
}
