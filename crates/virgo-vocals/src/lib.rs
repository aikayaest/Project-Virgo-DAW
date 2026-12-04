//! Pure-Rust DiffSinger ONNX Neural Singing Engine (`ort` v2), Multi-Voicebank Manager & Harmony Stack Generator.
//!
//! 100% MIT, clean-room, zero `unsafe`, zero panics.

pub mod cache;
pub mod dsp;
pub mod error;
pub mod formant;
pub mod g2p;
pub mod harmony;
pub mod pipeline;
pub mod runtime;
pub mod types;
pub mod voicebank;

#[cfg(test)]
mod tests;

pub use crate::cache::{CachedPhrase, CachedStereoRender, PhraseCache};
pub use crate::error::VocalError;
pub use crate::formant::{
    ConsonantClass, FormantVowel, parse_syllable_phonemes, synthesize_formant_singing,
};
pub use crate::g2p::{
    VoicebankLexicon, build_vowel_anchored_word_div, detect_language, english_fallback_g2p,
    is_vowel_phoneme, phoneme_lang_key, phonemize_english_word, phonemize_japanese_word,
    phonemize_lyric, phonemize_turkish_word, split_japanese_morae, split_phonemes_into_word_groups,
    split_text_to_singable_syllables, split_turkish_syllables, turkish_lower,
};
pub use crate::harmony::{
    HarmonyPreset, HarmonyStack, HarmonyVoiceLine, generate_harmony_clips, generate_harmony_stack,
    is_in_scale, transpose_diatonic,
};
pub use crate::pipeline::DiffSingerEngine;
pub use crate::runtime::{
    DevicePreference, RuntimeStatus, VoicebankSessions, candidate_ort_dylib_paths,
    clear_session_cache, current_runtime_status, get_or_load_voicebank_sessions, init_ort_runtime,
};
pub use crate::types::{
    SingingNoteEvent, VocalRenderResult, VoiceSynthesisOptions, events_from_clip,
    events_from_notes, measure_rms_peak, write_stereo_wav_f32,
};
pub use crate::voicebank::{
    AugmentationArgs, CharacterMeta, CharacterSubbank, DsConfig, LoadedVoicebankMeta,
    RandomPitchShifting, VocoderConfig, VoicebankInfo, VoicebankModels, inspect_voicebank,
    list_voicebanks, load_voicebank_meta, load_voicebank_meta_cached, parse_character_meta,
    parse_dsconfig, parse_vocoder_config, resolve_voicebank_dir,
};
