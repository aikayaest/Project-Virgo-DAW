//! Built-in synth presets, drum kit descriptors, FX defaults, and vocal personas.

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
    DrumLaneDef { name: "Clap", sample_key: "clap", midi_note: 39 },
    DrumLaneDef { name: "Closed Hat", sample_key: "chh", midi_note: 42 },
    DrumLaneDef { name: "Open Hat", sample_key: "ohh", midi_note: 46 },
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
            "makeup_db": 0.0
        }),
        "saturation" => json!({
            "drive": 0.25,
            "mode": "warm_tape",
            "tone": 0.65,
            "mix": 0.75
        }),
        "chorus" => json!({
            "rate_hz": 1.1,
            "depth_ms": 4.5,
            "mix": 0.35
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
            "threshold_db": -2.5,
            "release_ms": 80.0
        }),
        _ => json!({}),
    };
    v.as_object().cloned().unwrap_or_default()
}

pub fn synth_preset_params(name: &str) -> Option<SynthParams> {
    let mut p = SynthParams::default();
    match name {
        "Synthpop Poly Saw" => {
            p.osc1_wave = "sawtooth".into();
            p.osc2_wave = "square".into();
            p.unison_voices = 3;
            p.filter_cutoff = 4200.0;
        }
        "Neon Juno Bass" => {
            p.osc1_wave = "sawtooth".into();
            p.osc2_wave = "square".into();
            p.osc2_semitones = -12;
            p.sub_osc_level = 0.55;
            p.filter_cutoff = 1100.0;
            p.filter_env_amount = 1600.0;
            p.decay = 0.22;
            p.sustain = 0.5;
        }
        "Lo-Fi Dusty Rhodes" => {
            p.mode = "fm".into();
            p.osc1_wave = "sine".into();
            p.fm_ratio = 2.0;
            p.fm_index = 1.1;
            p.filter_cutoff = 2400.0;
            p.release = 0.55;
        }
        "Deep Sub Cushion" => {
            p.osc1_wave = "sine".into();
            p.osc2_wave = "triangle".into();
            p.osc2_mix = 0.2;
            p.sub_osc_level = 0.7;
            p.filter_cutoff = 480.0;
        }
        "Warm Folk Harmonium" => {
            p.osc1_wave = "organ".into();
            p.osc2_wave = "warm_saw".into();
            p.attack = 0.08;
            p.filter_cutoff = 2800.0;
        }
        "Upright Warmth Bass" => {
            p.osc1_wave = "triangle".into();
            p.osc2_wave = "sine".into();
            p.decay = 0.35;
            p.sustain = 0.35;
            p.filter_cutoff = 880.0;
        }
        "Abyssal Hans Drone" => {
            p.osc1_wave = "warm_saw".into();
            p.osc2_wave = "sawtooth".into();
            p.osc2_semitones = -12;
            p.unison_voices = 5;
            p.unison_detune_cents = 22.0;
            p.attack = 0.45;
            p.release = 1.4;
            p.filter_cutoff = 1400.0;
        }
        "Cinematic Brass Swell" => {
            p.osc1_wave = "sawtooth".into();
            p.osc2_wave = "warm_saw".into();
            p.unison_voices = 4;
            p.attack = 0.18;
            p.filter_cutoff = 2200.0;
            p.filter_env_amount = 2400.0;
        }
        "Arena Grit Power Synth" => {
            p.osc1_wave = "sawtooth".into();
            p.osc2_wave = "square".into();
            p.osc2_semitones = 7;
            p.unison_voices = 4;
            p.filter_cutoff = 5400.0;
        }
        "Picked Punk Bass" => {
            p.osc1_wave = "sawtooth".into();
            p.osc2_wave = "square".into();
            p.attack = 0.004;
            p.decay = 0.16;
            p.sustain = 0.45;
            p.filter_cutoff = 1800.0;
        }
        "Crystal Glass Pluck" => {
            p.mode = "fm".into();
            p.osc1_wave = "glass".into();
            p.fm_ratio = 3.0;
            p.fm_index = 2.4;
            p.attack = 0.003;
            p.decay = 0.28;
            p.sustain = 0.12;
            p.filter_cutoff = 6200.0;
        }
        "Ethereal Choir Pad" => {
            p.osc1_wave = "choir".into();
            p.osc2_wave = "sine".into();
            p.unison_voices = 4;
            p.attack = 0.35;
            p.release = 1.1;
            p.filter_cutoff = 3200.0;
        }
        _ => return None,
    }
    Some(p)
}

pub fn catalog_synth_presets_json() -> Value {
    let entries = [
        ("Synthpop Poly Saw", "Synthpop", "Keys"),
        ("Neon Juno Bass", "Synthpop", "Bass"),
        ("Lo-Fi Dusty Rhodes", "Chill", "Keys"),
        ("Deep Sub Cushion", "Chill", "Bass"),
        ("Warm Folk Harmonium", "Folk", "Keys"),
        ("Upright Warmth Bass", "Folk", "Bass"),
        ("Abyssal Hans Drone", "Cinematic", "Pad"),
        ("Cinematic Brass Swell", "Cinematic", "Brass"),
        ("Arena Grit Power Synth", "Rock", "Lead"),
        ("Picked Punk Bass", "Rock", "Bass"),
        ("Crystal Glass Pluck", "Synthpop", "Pluck"),
        ("Ethereal Choir Pad", "Cinematic", "Pad"),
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
        "synthpop_80s": { "name": "Synthpop 80s", "genre": "Synthpop", "description": "Punchy gated snare & analog 80s drum machine" },
        "folk_acoustic": { "name": "Folk Acoustic", "genre": "Folk", "description": "Warm brushed wood percussion & organic kick" },
        "chill_lofi": { "name": "Chill Lo-Fi", "genre": "Chill", "description": "Dusty vinyl boom-bap drums" },
        "cinematic_impacts": { "name": "Cinematic Impacts", "genre": "Cinematic", "description": "Deep taiko booms & metallic hits" },
        "rock_studio": { "name": "Rock Studio", "genre": "Rock", "description": "Crisp live acoustic studio kit" },
        "trap_808": { "name": "Trap 808", "genre": "Trap", "description": "Sub 808 booms & tight hi-hats" },
        "house_909": { "name": "House 909", "genre": "Electronic", "description": "Classic 909 four-on-the-floor club kit" },
        "anime_jpop": { "name": "Anime J-Pop", "genre": "J-Pop", "description": "Bright snappy J-Pop & Nightcore kit" }
    })
}

pub fn catalog_vocal_chain_presets_json() -> Value {
    json!({
        "Pop Glossy Present": { "enabled": true, "eq_hpf_hz": 90.0, "eq_presence_db": 3.2, "eq_air_db": 2.4, "comp_threshold_db": -18.0, "comp_ratio": 4.0, "reverb_send": 0.22, "delay_send": 0.14 },
        "Intimate Warm Folk": { "enabled": true, "eq_hpf_hz": 75.0, "eq_warmth_db": 2.2, "eq_presence_db": 1.2, "comp_threshold_db": -20.0, "comp_ratio": 3.0, "reverb_send": 0.16, "delay_send": 0.06 },
        "Ethereal Wide Choir": { "enabled": true, "eq_hpf_hz": 110.0, "eq_air_db": 3.5, "reverb_send": 0.45, "delay_send": 0.22, "harmony_enabled": true, "harmony_mode": "unison_double", "harmony_mix": 0.4 }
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
