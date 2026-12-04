//! Built-in synth presets, drum kit descriptors, FX defaults, and vocal personas.
//!
//! Full parity with Virgo Studio v1.11.2 (`python/presets.py`) plus compatibility aliases
//! for all v2 starter names.

use crate::SynthParams;
use serde_json::{Map, Value, json};

pub struct DrumLaneDef {
    pub name: &'static str,
    pub sample_key: &'static str,
    pub midi_note: i32,
}

pub const DEFAULT_DRUM_LANES: &[DrumLaneDef] = &[
    DrumLaneDef { name: "Kick", sample_key: "kick", midi_note: 36 },
    DrumLaneDef { name: "Snare", sample_key: "snare", midi_note: 38 },
    DrumLaneDef { name: "Closed Hat", sample_key: "chh", midi_note: 42 },
    DrumLaneDef { name: "Open Hat", sample_key: "ohh", midi_note: 46 },
    DrumLaneDef { name: "Clap / Rim", sample_key: "clap", midi_note: 39 },
    DrumLaneDef { name: "Tom", sample_key: "tom", midi_note: 45 },
    DrumLaneDef { name: "Perc", sample_key: "perc", midi_note: 48 },
    DrumLaneDef { name: "Crash", sample_key: "crash", midi_note: 49 },
];

pub fn default_fx_params(fx_type: &str) -> Map<String, Value> {
    let v = match fx_type {
        "eq" => json!({
            "hpf_freq": 30.0,
            "low_gain_db": 0.0,
            "low_mid_freq": 320.0,
            "low_mid_gain_db": 0.0,
            "high_mid_freq": 2600.0,
            "high_mid_gain_db": 0.0,
            "high_gain_db": 0.0
        }),
        "compressor" => json!({
            "threshold_db": -16.0,
            "ratio": 3.5,
            "attack_ms": 12.0,
            "release_ms": 140.0,
            "makeup_db": 2.0
        }),
        "saturation" => json!({
            "drive": 0.28,
            "mode": "warm_tape",
            "tone": 0.65,
            "mix": 0.75
        }),
        "chorus" => json!({
            "rate_hz": 1.1,
            "depth_ms": 4.5,
            "stereo_width": 1.35,
            "mix": 0.4
        }),
        "delay" => json!({
            "division": "1/8D",
            "feedback": 0.35,
            "ping_pong": true,
            "filter_hz": 4200.0,
            "mix": 0.25
        }),
        "reverb" => json!({
            "style": "hall",
            "decay_s": 2.2,
            "predelay_ms": 18.0,
            "damping": 0.45,
            "mix": 0.24
        }),
        "limiter" => json!({
            "ceiling_db": -1.0,
            "threshold_db": -3.0,
            "release_ms": 80.0
        }),
        _ => json!({}),
    };
    v.as_object().cloned().unwrap_or_default()
}

pub fn synth_preset_params(name: &str) -> Option<SynthParams> {
    let mut p = SynthParams::default();
    match name {
        // --- Synthpop ---
        "Synthpop Poly Saw" => {
            p.mode = "subtractive".into();
            p.osc1_wave = "sawtooth".into();
            p.osc2_wave = "warm_saw".into();
            p.osc2_mix = 0.45;
            p.osc2_semitones = 0;
            p.osc2_detune_cents = 10.0;
            p.unison_voices = 3;
            p.unison_detune_cents = 14.0;
            p.sub_osc_level = 0.15;
            p.attack = 0.012;
            p.decay = 0.35;
            p.sustain = 0.65;
            p.release = 0.42;
            p.filter_type = "lowpass".into();
            p.filter_cutoff = 2600.0;
            p.filter_resonance = 2.2;
            p.filter_env_amount = 3200.0;
            p.filter_decay = 0.32;
            p.lfo_rate = 4.2;
            p.lfo_depth = 0.08;
            p.lfo_target = "pitch".into();
            p.gain = 0.68;
        }
        "Neon Juno Bass" => {
            p.mode = "subtractive".into();
            p.osc1_wave = "sawtooth".into();
            p.osc2_wave = "square".into();
            p.osc2_mix = 0.4;
            p.osc2_semitones = -12;
            p.osc2_detune_cents = 5.0;
            p.unison_voices = 2;
            p.unison_detune_cents = 7.0;
            p.sub_osc_level = 0.48;
            p.attack = 0.005;
            p.decay = 0.18;
            p.sustain = 0.52;
            p.release = 0.14;
            p.filter_type = "lowpass".into();
            p.filter_cutoff = 680.0;
            p.filter_resonance = 2.8;
            p.filter_env_amount = 2200.0;
            p.filter_decay = 0.16;
            p.lfo_depth = 0.0;
            p.gain = 0.78;
        }
        "80s FM Electric Lead" => {
            p.mode = "fm".into();
            p.osc1_wave = "sine".into();
            p.osc2_wave = "sine".into();
            p.fm_ratio = 2.0;
            p.fm_index = 3.4;
            p.unison_voices = 2;
            p.unison_detune_cents = 9.0;
            p.attack = 0.008;
            p.decay = 0.28;
            p.sustain = 0.68;
            p.release = 0.25;
            p.filter_type = "lowpass".into();
            p.filter_cutoff = 5800.0;
            p.filter_resonance = 1.6;
            p.filter_env_amount = 1800.0;
            p.lfo_rate = 5.2;
            p.lfo_depth = 0.12;
            p.lfo_target = "pitch".into();
            p.gain = 0.66;
        }
        "Crystal Arpeggio Pluck" | "Crystal Glass Pluck" => {
            p.mode = "fm".into();
            p.osc1_wave = "sine".into();
            p.fm_ratio = 3.0;
            p.fm_index = 4.2;
            p.unison_voices = 2;
            p.unison_detune_cents = 6.0;
            p.attack = 0.004;
            p.decay = 0.22;
            p.sustain = 0.12;
            p.release = 0.3;
            p.filter_type = "lowpass".into();
            p.filter_cutoff = 1400.0;
            p.filter_resonance = 1.8;
            p.filter_env_amount = 4800.0;
            p.filter_decay = 0.18;
            p.gain = 0.68;
        }
        // --- Chill / Lo-Fi ---
        "Velvet Chill Pad" => {
            p.mode = "wavetable".into();
            p.osc1_wave = "warm_saw".into();
            p.osc2_wave = "choir".into();
            p.osc2_mix = 0.5;
            p.osc2_semitones = 12;
            p.osc2_detune_cents = 11.0;
            p.unison_voices = 4;
            p.unison_detune_cents = 18.0;
            p.wavetable_pos = 0.55;
            p.noise_level = 0.03;
            p.attack = 0.45;
            p.decay = 0.8;
            p.sustain = 0.78;
            p.release = 1.3;
            p.filter_type = "lowpass".into();
            p.filter_cutoff = 1500.0;
            p.filter_resonance = 1.2;
            p.filter_env_amount = 900.0;
            p.filter_attack = 0.6;
            p.lfo_rate = 0.45;
            p.lfo_depth = 0.25;
            p.lfo_target = "filter".into();
            p.gain = 0.58;
        }
        "Lo-Fi Dusty Rhodes" => {
            p.mode = "fm".into();
            p.osc1_wave = "sine".into();
            p.fm_ratio = 1.0;
            p.fm_index = 1.4;
            p.unison_voices = 2;
            p.unison_detune_cents = 6.0;
            p.noise_level = 0.015;
            p.attack = 0.008;
            p.decay = 0.65;
            p.sustain = 0.28;
            p.release = 0.55;
            p.filter_type = "lowpass".into();
            p.filter_cutoff = 2200.0;
            p.filter_resonance = 1.1;
            p.filter_env_amount = 1600.0;
            p.lfo_rate = 3.2;
            p.lfo_depth = 0.14;
            p.lfo_target = "amp".into();
            p.gain = 0.72;
        }
        "Deep Sub Cushion" => {
            p.mode = "subtractive".into();
            p.osc1_wave = "sine".into();
            p.osc2_wave = "triangle".into();
            p.osc2_mix = 0.3;
            p.sub_osc_level = 0.55;
            p.attack = 0.015;
            p.decay = 0.25;
            p.sustain = 0.8;
            p.release = 0.25;
            p.filter_type = "lowpass".into();
            p.filter_cutoff = 420.0;
            p.filter_resonance = 1.0;
            p.filter_env_amount = 250.0;
            p.gain = 0.85;
        }
        // --- Folk / Acoustic ---
        "Warm Folk Harmonium" => {
            p.mode = "wavetable".into();
            p.osc1_wave = "organ".into();
            p.osc2_wave = "triangle".into();
            p.osc2_mix = 0.4;
            p.unison_voices = 2;
            p.unison_detune_cents = 8.0;
            p.wavetable_pos = 0.35;
            p.noise_level = 0.02;
            p.attack = 0.09;
            p.decay = 0.4;
            p.sustain = 0.78;
            p.release = 0.48;
            p.filter_type = "lowpass".into();
            p.filter_cutoff = 1950.0;
            p.filter_resonance = 1.0;
            p.filter_env_amount = 450.0;
            p.lfo_rate = 1.8;
            p.lfo_depth = 0.08;
            p.lfo_target = "amp".into();
            p.gain = 0.68;
        }
        "Acoustic Pluck Harp" => {
            p.mode = "subtractive".into();
            p.osc1_wave = "triangle".into();
            p.osc2_wave = "warm_saw".into();
            p.osc2_mix = 0.28;
            p.osc2_semitones = 12;
            p.attack = 0.004;
            p.decay = 0.48;
            p.sustain = 0.08;
            p.release = 0.65;
            p.filter_type = "lowpass".into();
            p.filter_cutoff = 1350.0;
            p.filter_resonance = 1.3;
            p.filter_env_amount = 2900.0;
            p.filter_decay = 0.25;
            p.gain = 0.74;
        }
        "Upright Warmth Bass" => {
            p.mode = "subtractive".into();
            p.osc1_wave = "triangle".into();
            p.osc2_wave = "sine".into();
            p.osc2_mix = 0.45;
            p.sub_osc_level = 0.35;
            p.attack = 0.015;
            p.decay = 0.45;
            p.sustain = 0.35;
            p.release = 0.32;
            p.filter_type = "lowpass".into();
            p.filter_cutoff = 580.0;
            p.filter_resonance = 1.2;
            p.filter_env_amount = 600.0;
            p.gain = 0.82;
        }
        // --- Cinematic ---
        "Abyssal Hans Drone" => {
            p.mode = "wavetable".into();
            p.osc1_wave = "sawtooth".into();
            p.osc2_wave = "choir".into();
            p.osc2_mix = 0.55;
            p.osc2_semitones = -12;
            p.osc2_detune_cents = 15.0;
            p.unison_voices = 5;
            p.unison_detune_cents = 24.0;
            p.wavetable_pos = 0.72;
            p.sub_osc_level = 0.5;
            p.attack = 0.85;
            p.decay = 1.2;
            p.sustain = 0.85;
            p.release = 2.1;
            p.filter_type = "lowpass".into();
            p.filter_cutoff = 900.0;
            p.filter_resonance = 2.4;
            p.filter_env_amount = 1600.0;
            p.filter_attack = 1.0;
            p.lfo_rate = 0.25;
            p.lfo_depth = 0.35;
            p.lfo_target = "filter".into();
            p.gain = 0.62;
        }
        "Cinematic Brass Swell" => {
            p.mode = "subtractive".into();
            p.osc1_wave = "sawtooth".into();
            p.osc2_wave = "sawtooth".into();
            p.osc2_mix = 0.5;
            p.osc2_detune_cents = 12.0;
            p.unison_voices = 4;
            p.unison_detune_cents = 16.0;
            p.sub_osc_level = 0.25;
            p.attack = 0.32;
            p.decay = 0.5;
            p.sustain = 0.82;
            p.release = 0.85;
            p.filter_type = "lowpass".into();
            p.filter_cutoff = 1100.0;
            p.filter_resonance = 1.8;
            p.filter_env_amount = 3600.0;
            p.filter_attack = 0.38;
            p.gain = 0.65;
        }
        "Ethereal Glass Shimmer" => {
            p.mode = "wavetable".into();
            p.osc1_wave = "glass".into();
            p.osc2_wave = "choir".into();
            p.osc2_mix = 0.45;
            p.osc2_semitones = 12;
            p.unison_voices = 3;
            p.unison_detune_cents = 15.0;
            p.wavetable_pos = 0.6;
            p.attack = 0.55;
            p.decay = 0.9;
            p.sustain = 0.75;
            p.release = 1.8;
            p.filter_type = "lowpass".into();
            p.filter_cutoff = 4200.0;
            p.filter_resonance = 1.4;
            p.lfo_rate = 0.6;
            p.lfo_depth = 0.22;
            p.lfo_target = "pan".into();
            p.gain = 0.58;
        }
        // --- Rock ---
        "Arena Grit Power Synth" => {
            p.mode = "subtractive".into();
            p.osc1_wave = "sawtooth".into();
            p.osc2_wave = "square".into();
            p.osc2_mix = 0.55;
            p.osc2_semitones = 7;
            p.osc2_detune_cents = 9.0;
            p.unison_voices = 3;
            p.unison_detune_cents = 14.0;
            p.attack = 0.006;
            p.decay = 0.25;
            p.sustain = 0.78;
            p.release = 0.18;
            p.filter_type = "lowpass".into();
            p.filter_cutoff = 3400.0;
            p.filter_resonance = 2.6;
            p.filter_env_amount = 2600.0;
            p.gain = 0.72;
        }
        "Classic Hammond Crunch" => {
            p.mode = "wavetable".into();
            p.osc1_wave = "organ".into();
            p.osc2_wave = "organ".into();
            p.osc2_mix = 0.45;
            p.osc2_semitones = 12;
            p.osc2_detune_cents = 6.0;
            p.unison_voices = 2;
            p.unison_detune_cents = 10.0;
            p.wavetable_pos = 0.65;
            p.attack = 0.008;
            p.decay = 0.15;
            p.sustain = 0.92;
            p.release = 0.12;
            p.filter_type = "lowpass".into();
            p.filter_cutoff = 4600.0;
            p.filter_resonance = 1.4;
            p.lfo_rate = 6.2;
            p.lfo_depth = 0.15;
            p.lfo_target = "amp".into();
            p.gain = 0.7;
        }
        "Picked Punk Bass" => {
            p.mode = "fm".into();
            p.osc1_wave = "sawtooth".into();
            p.fm_ratio = 1.5;
            p.fm_index = 2.2;
            p.sub_osc_level = 0.4;
            p.attack = 0.004;
            p.decay = 0.22;
            p.sustain = 0.6;
            p.release = 0.14;
            p.filter_type = "lowpass".into();
            p.filter_cutoff = 1400.0;
            p.filter_resonance = 2.2;
            p.filter_env_amount = 2400.0;
            p.gain = 0.8;
        }
        // --- Versatile / Any-Style Building Blocks ---
        "Init Clean Saw (Blank)" => {
            p.mode = "subtractive".into();
            p.osc1_wave = "sawtooth".into();
            p.osc2_wave = "sine".into();
            p.osc2_mix = 0.0;
            p.unison_voices = 1;
            p.attack = 0.008;
            p.decay = 0.2;
            p.sustain = 0.8;
            p.release = 0.2;
            p.filter_cutoff = 8000.0;
            p.filter_resonance = 1.0;
            p.filter_env_amount = 0.0;
            p.gain = 0.72;
        }
        "Sub 808 Glide Bass" => {
            p.mode = "subtractive".into();
            p.osc1_wave = "sine".into();
            p.osc2_wave = "triangle".into();
            p.osc2_mix = 0.22;
            p.sub_osc_level = 0.65;
            p.attack = 0.004;
            p.decay = 0.45;
            p.sustain = 0.55;
            p.release = 0.35;
            p.filter_cutoff = 380.0;
            p.filter_resonance = 1.4;
            p.filter_env_amount = 420.0;
            p.gain = 0.88;
        }
        "Acid 303 Squelch" => {
            p.mode = "subtractive".into();
            p.osc1_wave = "sawtooth".into();
            p.osc2_wave = "square".into();
            p.osc2_mix = 0.3;
            p.unison_voices = 1;
            p.attack = 0.003;
            p.decay = 0.16;
            p.sustain = 0.25;
            p.release = 0.12;
            p.filter_cutoff = 420.0;
            p.filter_resonance = 6.5;
            p.filter_env_amount = 3600.0;
            p.filter_decay = 0.15;
            p.gain = 0.76;
        }
        "Hyperpop SuperSaw" => {
            p.mode = "subtractive".into();
            p.osc1_wave = "sawtooth".into();
            p.osc2_wave = "sawtooth".into();
            p.osc2_mix = 0.5;
            p.osc2_semitones = 12;
            p.unison_voices = 5;
            p.unison_detune_cents = 24.0;
            p.attack = 0.006;
            p.decay = 0.28;
            p.sustain = 0.78;
            p.release = 0.35;
            p.filter_cutoff = 6800.0;
            p.filter_resonance = 1.6;
            p.filter_env_amount = 2200.0;
            p.gain = 0.68;
        }
        "Glass FM Bell Chime" => {
            p.mode = "fm".into();
            p.osc1_wave = "sine".into();
            p.fm_ratio = 3.5;
            p.fm_index = 4.8;
            p.unison_voices = 2;
            p.unison_detune_cents = 8.0;
            p.attack = 0.003;
            p.decay = 0.85;
            p.sustain = 0.06;
            p.release = 1.1;
            p.filter_cutoff = 9200.0;
            p.filter_resonance = 1.1;
            p.gain = 0.64;
        }
        "Funky Clavinet Keys" => {
            p.mode = "fm".into();
            p.osc1_wave = "sawtooth".into();
            p.fm_ratio = 2.0;
            p.fm_index = 2.8;
            p.attack = 0.002;
            p.decay = 0.24;
            p.sustain = 0.14;
            p.release = 0.16;
            p.filter_cutoff = 2100.0;
            p.filter_resonance = 2.4;
            p.filter_env_amount = 3200.0;
            p.filter_decay = 0.14;
            p.gain = 0.74;
        }
        "Dreamwave Cloud Pad" | "Ethereal Choir Pad" => {
            p.mode = "wavetable".into();
            p.osc1_wave = "choir".into();
            p.osc2_wave = "glass".into();
            p.osc2_mix = 0.55;
            p.unison_voices = 4;
            p.unison_detune_cents = 20.0;
            p.wavetable_pos = 0.5;
            p.attack = 0.65;
            p.decay = 1.0;
            p.sustain = 0.82;
            p.release = 2.0;
            p.filter_cutoff = 2400.0;
            p.filter_resonance = 1.2;
            p.lfo_rate = 0.35;
            p.lfo_depth = 0.28;
            p.lfo_target = "filter".into();
            p.gain = 0.58;
        }
        _ => return None,
    }
    Some(p)
}

pub fn catalog_synth_presets_json() -> Value {
    let entries = [
        ("Synthpop Poly Saw", "Synthpop", "Keys / Chords"),
        ("Neon Juno Bass", "Synthpop", "Bass"),
        ("80s FM Electric Lead", "Synthpop", "Lead"),
        ("Crystal Arpeggio Pluck", "Synthpop", "Pluck"),
        ("Velvet Chill Pad", "Chill", "Pad"),
        ("Lo-Fi Dusty Rhodes", "Chill", "Keys / Chords"),
        ("Deep Sub Cushion", "Chill", "Bass"),
        ("Warm Folk Harmonium", "Folk", "Keys / Chords"),
        ("Acoustic Pluck Harp", "Folk", "Pluck"),
        ("Upright Warmth Bass", "Folk", "Bass"),
        ("Abyssal Hans Drone", "Cinematic", "Drone / Pad"),
        ("Cinematic Brass Swell", "Cinematic", "Brass"),
        ("Ethereal Glass Shimmer", "Cinematic", "Pad"),
        ("Arena Grit Power Synth", "Rock", "Lead / Guitar-Synth"),
        ("Classic Hammond Crunch", "Rock", "Organ"),
        ("Picked Punk Bass", "Rock", "Bass"),
        ("Init Clean Saw (Blank)", "Custom", "Init / Starter"),
        ("Sub 808 Glide Bass", "Trap / Electronic", "Bass"),
        ("Acid 303 Squelch", "House / Electronic", "Bass / Lead"),
        ("Hyperpop SuperSaw", "EDM / Hyperpop", "Lead / Chords"),
        ("Glass FM Bell Chime", "Ambient / Pop", "Bell / Pluck"),
        ("Funky Clavinet Keys", "Funk / Jazz", "Keys / Pluck"),
        ("Dreamwave Cloud Pad", "Ambient / Indie", "Pad"),
    ];
    let mut map = Map::new();
    for (name, genre, cat) in entries {
        let params = synth_preset_params(name).unwrap_or_default();
        let val = serde_json::to_value(params).unwrap_or(Value::Object(Map::new()));
        map.insert(
            name.to_string(),
            json!({ "genre": genre, "category": cat, "params": val }),
        );
    }
    Value::Object(map)
}

pub fn catalog_drum_kits_json() -> Value {
    json!({
        "folk_acoustic": {
            "name": "Acoustic / Folk Percussion",
            "genre": "Acoustic",
            "description": "Warm cajon/kick, brushed snare, tambourine shaker, rim click, floor tom, wooden perc."
        },
        "chill_lofi": {
            "name": "Dusty Lo-Fi Kit",
            "genre": "Lo-Fi / Chill",
            "description": "Soft punchy dusty kick, vinyl snare, mellow closed/open hats, finger snap, warm rim."
        },
        "synthpop_80s": {
            "name": "Retro 80s Electronic",
            "genre": "80s / Pop",
            "description": "Punchy Linn-style kick, gated reverb snare, crisp 808 hats, handclap, synth tom, cowbell."
        },
        "cinematic_impacts": {
            "name": "Taiko & Orchestral Impacts",
            "genre": "Cinematic",
            "description": "Sub boom impact, taiko hit, orchestral snare, metallic anvil, dark riser hit, cymbal swell."
        },
        "rock_studio": {
            "name": "Live Studio Rock Kit",
            "genre": "Live / Rock",
            "description": "Tight acoustic rock kick, cracking studio snare, bright hats, crash cymbal, punchy rack/floor toms."
        },
        "trap_808": {
            "name": "808 Trap / Hip-Hop Kit",
            "genre": "Trap / Hip-Hop",
            "description": "Booming sub-808 kick, tight snap snare, sharp hi-hat rolls, punchy clap and rim."
        },
        "jazz_brush": {
            "name": "Jazz & Neo-Soul Brush Kit",
            "genre": "Jazz / Soul",
            "description": "Warm round acoustic kick, soft brush snare, nimble jazz hats, subtle rim click."
        },
        "house_electronic": {
            "name": "Club 909 Electronic Kit",
            "genre": "House / EDM",
            "description": "Punchy four-on-the-floor 909 kick, crisp club clap/snare, shimmering offbeat hats."
        }
    })
}

pub fn catalog_vocal_chain_presets_json() -> Value {
    json!({
        "Pop Glossy Present": {
            "enabled": true,
            "noise_gate_db": -48.0,
            "de_esser_amount": 0.42,
            "eq_hpf_hz": 95.0,
            "eq_warmth_db": 1.0,
            "eq_presence_db": 3.8,
            "eq_air_db": 3.2,
            "comp_threshold_db": -19.0,
            "comp_ratio": 4.5,
            "warmth_drive": 0.14,
            "reverb_send": 0.24,
            "delay_send": 0.16,
            "harmony_enabled": false,
            "harmony_mode": "unison_double",
            "harmony_mix": 0.28,
            "harmony_spread": 0.85
        },
        "Folk Warm Intimate": {
            "enabled": true,
            "noise_gate_db": -54.0,
            "de_esser_amount": 0.25,
            "eq_hpf_hz": 75.0,
            "eq_warmth_db": 2.8,
            "eq_presence_db": 1.6,
            "eq_air_db": 1.2,
            "comp_threshold_db": -16.0,
            "comp_ratio": 2.8,
            "warmth_drive": 0.2,
            "reverb_send": 0.18,
            "delay_send": 0.05,
            "harmony_enabled": false,
            "harmony_mode": "third_up",
            "harmony_mix": 0.25,
            "harmony_spread": 0.6
        },
        "Chill Ethereal": {
            "enabled": true,
            "noise_gate_db": -50.0,
            "de_esser_amount": 0.35,
            "eq_hpf_hz": 100.0,
            "eq_warmth_db": 1.5,
            "eq_presence_db": 1.5,
            "eq_air_db": 2.8,
            "comp_threshold_db": -20.0,
            "comp_ratio": 3.5,
            "warmth_drive": 0.12,
            "reverb_send": 0.45,
            "delay_send": 0.28,
            "harmony_enabled": true,
            "harmony_mode": "unison_double",
            "harmony_mix": 0.35,
            "harmony_spread": 0.95
        },
        "Rock Grit Aggressive": {
            "enabled": true,
            "noise_gate_db": -44.0,
            "de_esser_amount": 0.35,
            "eq_hpf_hz": 110.0,
            "eq_warmth_db": 1.2,
            "eq_presence_db": 4.2,
            "eq_air_db": 1.8,
            "comp_threshold_db": -22.0,
            "comp_ratio": 6.0,
            "warmth_drive": 0.42,
            "reverb_send": 0.16,
            "delay_send": 0.14,
            "harmony_enabled": true,
            "harmony_mode": "unison_double",
            "harmony_mix": 0.32,
            "harmony_spread": 0.75
        },
        "Cinematic Wide Choir": {
            "enabled": true,
            "noise_gate_db": -52.0,
            "de_esser_amount": 0.3,
            "eq_hpf_hz": 90.0,
            "eq_warmth_db": 2.0,
            "eq_presence_db": 2.0,
            "eq_air_db": 3.5,
            "comp_threshold_db": -18.0,
            "comp_ratio": 3.2,
            "warmth_drive": 0.1,
            "reverb_send": 0.58,
            "delay_send": 0.22,
            "harmony_enabled": true,
            "harmony_mode": "fifth_up",
            "harmony_mix": 0.38,
            "harmony_spread": 1.0
        },
        "Clean Podcast / TTS": {
            "enabled": true,
            "noise_gate_db": -46.0,
            "de_esser_amount": 0.4,
            "eq_hpf_hz": 80.0,
            "eq_warmth_db": 2.0,
            "eq_presence_db": 2.5,
            "eq_air_db": 1.5,
            "comp_threshold_db": -17.0,
            "comp_ratio": 3.8,
            "warmth_drive": 0.08,
            "reverb_send": 0.04,
            "delay_send": 0.0,
            "harmony_enabled": false,
            "harmony_mode": "unison_double",
            "harmony_mix": 0.0,
            "harmony_spread": 0.5
        }
    })
}

pub fn catalog_vocaloid_personas_json() -> Value {
    json!([
        { "id": "mirai", "name": "CHiAKi Bright", "subtitle": "Clear Anime Pop (DiffSinger AI)", "backend": "diffsinger_onnx", "formant_shift_st": 0.8, "vibrato_rate_hz": 5.5, "vibrato_depth_cents": 20.0, "breathiness": 0.13, "brightness": 0.74, "pitch_offset": 2, "color": "#38bdf8" },
        { "id": "sora", "name": "CHiAKi Soft", "subtitle": "Dreamy Ballad / Lo-Fi (DiffSinger AI)", "backend": "diffsinger_onnx", "formant_shift_st": 0.0, "vibrato_rate_hz": 5.0, "vibrato_depth_cents": 18.0, "breathiness": 0.24, "brightness": 0.56, "pitch_offset": 0, "color": "#2dd4bf" },
        { "id": "neko", "name": "CHiAKi Kawaii", "subtitle": "Cute High Anime (DiffSinger AI)", "backend": "diffsinger_onnx", "formant_shift_st": 2.8, "vibrato_rate_hz": 5.8, "vibrato_depth_cents": 18.0, "breathiness": 0.14, "brightness": 0.82, "pitch_offset": 4, "color": "#f472b6" },
        { "id": "astra", "name": "CHiAKi Power", "subtitle": "Rock / Chorus Belt (DiffSinger AI)", "backend": "diffsinger_onnx", "formant_shift_st": -0.4, "vibrato_rate_hz": 5.6, "vibrato_depth_cents": 24.0, "breathiness": 0.08, "brightness": 0.88, "pitch_offset": 3, "color": "#34d399" },
        { "id": "kuro", "name": "CHiAKi Deep", "subtitle": "Low Moody / Androgynous (DiffSinger AI)", "backend": "diffsinger_onnx", "formant_shift_st": -4.2, "vibrato_rate_hz": 4.8, "vibrato_depth_cents": 18.0, "breathiness": 0.15, "brightness": 0.50, "pitch_offset": -5, "color": "#a855f7" },
        { "id": "vesper", "name": "CHiAKi Ethereal", "subtitle": "Airy Emotional Choir (DiffSinger AI)", "backend": "diffsinger_onnx", "formant_shift_st": 0.5, "vibrato_rate_hz": 4.6, "vibrato_depth_cents": 26.0, "breathiness": 0.30, "brightness": 0.62, "pitch_offset": 2, "color": "#facc15" }
    ])
}

pub fn catalog_voice_changer_presets_json() -> Value {
    json!([
        { "id": "off", "name": "Natural (Off)", "category": "voice_filters", "pitch": 0, "formant": 0, "strength": 0.0, "intensity": 0.0, "desc": "Original clean vocal" },
        { "id": "nightcore", "name": "Nightcore", "category": "voice_characters", "pitch": 3.0, "formant": 2.2, "strength": 0.9, "intensity": 0.7, "desc": "Bright anime Nightcore lift" },
        { "id": "deep_cinematic", "name": "Deep Cinematic", "category": "voice_characters", "pitch": -4.0, "formant": -3.5, "strength": 0.85, "intensity": 0.65, "desc": "Low dramatic resonance" },
        { "id": "radio_lofi", "name": "Lo-Fi Radio", "category": "voice_filters", "pitch": 0.0, "formant": 0.0, "strength": 0.8, "intensity": 0.75, "desc": "Band-limited vintage telephone warmth" },
        { "id": "synth_vocoder", "name": "Cyber Vocoder", "category": "speech_to_song", "pitch": 0.0, "formant": 1.0, "strength": 0.9, "intensity": 0.85, "desc": "Robotic harmonic shimmer" }
    ])
}
