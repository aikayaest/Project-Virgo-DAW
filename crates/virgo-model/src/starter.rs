//! Starter project templates (Synthpop, Folk, Chill, Cinematic, Rock).

use crate::{
    Clip, FXModule, InstrumentConfig, MidiNote, ProjectState, StepSequencerData, StepSequencerLane,
    Track, new_id, presets, theory,
};
use serde_json::{Map, Value};

pub fn make_default_step_seq(length: usize, genre: &str) -> StepSequencerData {
    let len = length.max(4);
    let mut lanes = Vec::new();
    for def in presets::DEFAULT_DRUM_LANES {
        let mut steps = vec![false; len];
        let mut vels = vec![104; len];
        let probs = vec![1.0; len];
        let key = def.sample_key;
        match genre {
            "Folk" => match key {
                "kick" => {
                    for i in (0..len).step_by(8) {
                        steps[i] = true;
                    }
                    if len > 10 {
                        steps[10] = true;
                    }
                }
                "snare" => {
                    for i in (4..len).step_by(8) {
                        steps[i] = true;
                        vels[i] = 92;
                    }
                }
                "chh" => {
                    for i in (0..len).step_by(2) {
                        steps[i] = true;
                        vels[i] = 74;
                    }
                }
                _ => {}
            },
            "Chill" => match key {
                "kick" => {
                    for i in [0, 6, 10] {
                        if i < len {
                            steps[i] = true;
                        }
                    }
                }
                "snare" => {
                    for i in (4..len).step_by(8) {
                        steps[i] = true;
                    }
                }
                "chh" => {
                    for i in (0..len).step_by(2) {
                        steps[i] = true;
                        vels[i] = 68;
                    }
                }
                _ => {}
            },
            "Rock" => match key {
                "kick" => {
                    for i in [0, 6, 8, 10] {
                        if i < len {
                            steps[i] = true;
                            vels[i] = 120;
                        }
                    }
                }
                "snare" => {
                    for i in (4..len).step_by(8) {
                        steps[i] = true;
                        vels[i] = 122;
                    }
                }
                "chh" => {
                    for i in (0..len).step_by(2) {
                        steps[i] = true;
                        vels[i] = 96;
                    }
                }
                _ => {}
            },
            "Cinematic" => match key {
                "kick" => {
                    for i in (0..len).step_by(8) {
                        steps[i] = true;
                        vels[i] = 124;
                    }
                }
                "tom" => {
                    for i in [0, 3, 6, 12, 14] {
                        if i < len {
                            steps[i] = true;
                            vels[i] = 104;
                        }
                    }
                }
                _ => {}
            },
            _ => match key {
                "kick" => {
                    for i in (0..len).step_by(4) {
                        steps[i] = true;
                        vels[i] = 118;
                    }
                }
                "snare" => {
                    for i in (4..len).step_by(8) {
                        steps[i] = true;
                        vels[i] = 112;
                    }
                }
                "chh" => {
                    for i in (0..len).step_by(2) {
                        steps[i] = true;
                        vels[i] = if i % 4 == 0 { 88 } else { 70 };
                    }
                }
                "clap" => {
                    for i in (4..len).step_by(8) {
                        steps[i] = true;
                        vels[i] = 86;
                    }
                }
                _ => {}
            },
        }
        lanes.push(StepSequencerLane {
            id: new_id("lane"),
            name: def.name.to_string(),
            sample_key: key.to_string(),
            midi_note: def.midi_note,
            steps,
            velocities: vels,
            probabilities: probs,
        });
    }
    StepSequencerData {
        length: len,
        swing: if genre == "Chill" { 0.08 } else { 0.0 },
        lanes,
    }
}

pub fn build_starter_project(
    name: &str,
    genre: &str,
    bpm: Option<f64>,
    key: Option<&str>,
    scale: Option<&str>,
    with_starter_tracks: bool,
) -> ProjectState {
    let (d_bpm, d_key, d_scale, kit, keys_preset, bass_preset, sf2_prog) = match genre {
        "Folk" => (96.0, "G", "major", "folk_acoustic", "Warm Folk Harmonium", "Upright Warmth Bass", 25),
        "Chill" => (84.0, "D", "dorian", "chill_lofi", "Lo-Fi Dusty Rhodes", "Deep Sub Cushion", 4),
        "Cinematic" => (76.0, "A", "minor", "cinematic_impacts", "Abyssal Hans Drone", "Cinematic Brass Swell", 48),
        "Rock" => (128.0, "E", "minor", "rock_studio", "Arena Grit Power Synth", "Picked Punk Bass", 30),
        _ => (118.0, "C", "minor", "synthpop_80s", "Synthpop Poly Saw", "Neon Juno Bass", 4),
    };

    let mut proj = ProjectState {
        name: if name.trim().is_empty() {
            "Neon Horizon Session".to_string()
        } else {
            name.to_string()
        },
        genre: genre.to_string(),
        notes: format!("Created in Virgo Studio v2 ({genre} starter template)."),
        ..ProjectState::default()
    };
    proj.transport.bpm = bpm.unwrap_or(d_bpm).clamp(20.0, 300.0);
    proj.transport.key = key.unwrap_or(d_key).to_string();
    proj.transport.scale = scale.unwrap_or(d_scale).to_string();
    proj.transport.loop_enabled = true;
    proj.transport.loop_start_beat = 0.0;
    proj.transport.loop_end_beat = 16.0;

    if !with_starter_tracks {
        return proj;
    }

    // 1. Drums
    let mut comp_params = Map::new();
    comp_params.insert("threshold_db".into(), Value::from(-14.0));
    comp_params.insert("ratio".into(), Value::from(3.5));
    comp_params.insert("attack_ms".into(), Value::from(8.0));
    comp_params.insert("release_ms".into(), Value::from(110.0));
    comp_params.insert("makeup_db".into(), Value::from(1.5));

    let drums = Track {
        id: new_id("trk"),
        name: format!("{genre} Drums"),
        track_type: "drums".into(),
        bus: "drums".into(),
        color: "#f59e0b".into(),
        volume: 0.82,
        send_reverb: 0.12,
        send_delay: 0.0,
        instrument: InstrumentConfig {
            engine: "drums".into(),
            preset_name: kit.into(),
            drum_kit: kit.into(),
            ..InstrumentConfig::default()
        },
        step_sequencer: Some(make_default_step_seq(16, genre)),
        fx: vec![FXModule {
            id: new_id("fx"),
            fx_type: "compressor".into(),
            enabled: true,
            params: comp_params,
        }],
        ..Track::default()
    };

    // 2. Chords / Acoustic
    let chord_notes = theory::build_chord_progression(
        &proj.transport.key,
        &proj.transport.scale,
        genre,
        None,
        4,
        1.0,
        if genre == "Folk" { "strum" } else { "block" },
        90,
        0.0,
    );
    let use_sf2 = matches!(genre, "Folk" | "Cinematic" | "Rock");
    let chords_inst = if use_sf2 {
        InstrumentConfig {
            engine: "sf2".into(),
            preset_name: "SF2 Acoustic / Orchestral".into(),
            sf2_program: sf2_prog,
            ..InstrumentConfig::default()
        }
    } else {
        InstrumentConfig {
            engine: "synth".into(),
            preset_name: keys_preset.into(),
            synth: presets::synth_preset_params(keys_preset).unwrap_or_default(),
            ..InstrumentConfig::default()
        }
    };
    let mut eq_params = presets::default_fx_params("eq");
    eq_params.insert("hpf_freq".into(), Value::from(110.0));
    let chords = Track {
        id: new_id("trk"),
        name: if use_sf2 {
            "Acoustic / Strings".into()
        } else {
            "Chords Synth".into()
        },
        track_type: if use_sf2 { "sf2".into() } else { "midi".into() },
        bus: "instruments".into(),
        color: "#38bdf8".into(),
        volume: 0.74,
        send_reverb: 0.28,
        send_delay: 0.14,
        instrument: chords_inst,
        fx: vec![
            FXModule {
                id: new_id("fx"),
                fx_type: "eq".into(),
                enabled: true,
                params: eq_params,
            },
            FXModule {
                id: new_id("fx"),
                fx_type: "chorus".into(),
                enabled: true,
                params: presets::default_fx_params("chorus"),
            },
        ],
        clips: vec![Clip {
            id: new_id("clip"),
            name: "Main Progression".into(),
            clip_type: "midi".into(),
            start_beat: 0.0,
            duration_beats: 16.0,
            notes: chord_notes.clone(),
            ..Clip::default()
        }],
        ..Track::default()
    };

    // 3. Bass
    let mut bass_notes: Vec<MidiNote> = Vec::new();
    for bar in 0..4 {
        let sb = (bar as f64) * 4.0;
        let lowest = chord_notes
            .iter()
            .filter(|n| (n.start_beat - sb).abs() < 0.08)
            .map(|n| n.pitch)
            .min()
            .unwrap_or(60);
        let mut bp = lowest - 24;
        while bp < 33 {
            bp += 12;
        }
        if matches!(genre, "Synthpop" | "Rock") {
            for k in 0..8 {
                bass_notes.push(MidiNote {
                    id: new_id("note"),
                    pitch: bp,
                    start_beat: sb + (k as f64) * 0.5,
                    duration_beat: 0.4,
                    velocity: if k % 2 == 0 { 104 } else { 86 },
                    lyric: None,
                });
            }
        } else {
            bass_notes.push(MidiNote {
                id: new_id("note"),
                pitch: bp,
                start_beat: sb,
                duration_beat: 3.8,
                velocity: 98,
                lyric: None,
            });
        }
    }
    let bass = Track {
        id: new_id("trk"),
        name: "Bass".into(),
        track_type: "midi".into(),
        bus: "bass".into(),
        color: "#10b981".into(),
        volume: 0.80,
        send_reverb: 0.02,
        send_delay: 0.0,
        instrument: InstrumentConfig {
            engine: "synth".into(),
            preset_name: bass_preset.into(),
            synth: presets::synth_preset_params(bass_preset).unwrap_or_default(),
            ..InstrumentConfig::default()
        },
        clips: vec![Clip {
            id: new_id("clip"),
            name: "Bassline".into(),
            clip_type: "midi".into(),
            start_beat: 0.0,
            duration_beats: 16.0,
            notes: bass_notes,
            ..Clip::default()
        }],
        ..Track::default()
    };

    // 4. Lead Vocal
    let vocal = Track {
        id: new_id("trk"),
        name: "Lead Vocal".into(),
        track_type: "audio".into(),
        bus: "vocals".into(),
        color: "#f43f5e".into(),
        volume: 0.86,
        send_reverb: 0.22,
        send_delay: 0.14,
        armed: true,
        instrument: InstrumentConfig {
            engine: "audio".into(),
            preset_name: "Vocal Studio".into(),
            ..InstrumentConfig::default()
        },
        ..Track::default()
    };

    proj.tracks = vec![drums, chords, bass, vocal];
    proj
}
