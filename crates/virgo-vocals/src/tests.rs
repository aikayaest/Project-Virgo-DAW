//! Unit tests and live CHiAKi DiffSinger ONNX integration tests.
//!
//! Zero `.unwrap()`, `.expect()`, `panic!()`, `unimplemented!()`, or `unreachable!()` calls.

use std::collections::BTreeMap;
use std::error::Error;
use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

use serde::Deserialize;
use virgo_model::{Clip, MidiNote, new_id};

use crate::{
    DiffSingerEngine, HarmonyPreset, PhraseCache, SingingNoteEvent, VoiceSynthesisOptions,
    build_vowel_anchored_word_div, detect_language, generate_harmony_clips, generate_harmony_stack,
    is_in_scale, is_vowel_phoneme, list_voicebanks, load_voicebank_meta, phonemize_lyric,
    split_japanese_morae, split_turkish_syllables, synthesize_formant_singing, transpose_diatonic,
    write_stereo_wav_f32,
};

#[test]
fn test_g2p_multilingual_en_ja_tr() {
    // Auto language detection
    assert_eq!(detect_language("starlight falls tonight"), "en");
    assert_eq!(detect_language("ほしのよるに"), "ja");
    assert_eq!(detect_language("星の夜に"), "ja");
    assert_eq!(detect_language("gece yıldızlar parlar"), "tr");

    // English built-in singing lexicon + rule-based fallback
    assert_eq!(
        phonemize_lyric("star", "en", None),
        vec!["en/s", "en/t", "en/aa", "en/r"]
    );
    assert_eq!(
        phonemize_lyric("light", "en", None),
        vec!["en/l", "en/ay", "en/t"]
    );
    assert_eq!(
        phonemize_lyric("falls", "en", None),
        vec!["en/f", "en/ao", "en/l", "en/z"]
    );
    assert_eq!(phonemize_lyric("to", "en", None), vec!["en/t", "en/uw"]);
    assert_eq!(
        phonemize_lyric("night", "en", None),
        vec!["en/n", "en/ay", "en/t"]
    );
    // Out-of-vocabulary English rule-based fallback must still emit at least one vowel
    let oov = phonemize_lyric("zephyrblade", "en", None);
    assert!(oov.len() >= 4);
    assert!(oov.iter().any(|p| is_vowel_phoneme(p, None)));

    // Japanese Hiragana, Katakana, Kanji, and Romaji
    assert_eq!(phonemize_lyric("ほ", "ja", None), vec!["ja/h", "ja/o"]);
    assert_eq!(phonemize_lyric("シ", "ja", None), vec!["ja/sh", "ja/i"]);
    assert_eq!(
        phonemize_lyric("星", "ja", None),
        vec!["ja/h", "ja/o", "ja/sh", "ja/i"]
    );
    assert_eq!(phonemize_lyric("shi", "ja", None), vec!["ja/sh", "ja/i"]);
    assert_eq!(phonemize_lyric("ru", "ja", None), vec!["ja/r", "ja/u"]);
    assert_eq!(
        phonemize_lyric("motto", "ja", None),
        vec!["ja/m", "ja/o", "cl", "ja/t", "ja/o"]
    );
    assert_eq!(split_japanese_morae("ほしの"), vec!["ほ", "し", "の"]);
    assert_eq!(split_japanese_morae("hoshi"), vec!["ho", "shi"]);

    // Turkish diacritics, dotted/dotless I, ğ lengthening, and syllabifier
    assert_eq!(
        phonemize_lyric("yıldız", "tr", None),
        vec!["de/j", "ru/y", "de/l", "de/d", "ru/y", "de/z"]
    );
    assert_eq!(
        phonemize_lyric("İğne", "tr", None),
        vec!["de/i", "de/n", "de/e"]
    );
    assert_eq!(
        phonemize_lyric("çöşü", "tr", None),
        vec!["en/ch", "de/oe", "de/sh", "de/ue"]
    );
    assert_eq!(
        split_turkish_syllables("yıldızlar"),
        vec!["yıl", "dız", "lar"]
    );
    assert_eq!(split_turkish_syllables("yağmur"), vec!["yağ", "mur"]);

    // OpenUtau vowel-anchored word_div
    let tokens: Vec<String> = ["SP", "en/s", "en/t", "en/aa", "en/r", "en/l", "en/ay", "en/t", "SP"]
        .into_iter()
        .map(String::from)
        .collect();
    let word_div = build_vowel_anchored_word_div(&tokens, None);
    // Word 0: [SP, en/s, en/t] (3)
    // Word 1: [en/aa, en/r, en/l] (3)
    // Word 2: [en/ay, en/t] (2)
    // Word 3: [SP] (1)
    assert_eq!(word_div, vec![3, 3, 2, 1]);
    assert_eq!(word_div.iter().sum::<i64>() as usize, tokens.len());
}

#[test]
fn test_voicebank_discovery_and_config_parsing() -> Result<(), Box<dyn Error>> {
    let tmp = tempfile::tempdir()?;
    let assets_dir = tmp.path().join("assets");
    let vb_dir = assets_dir.join("voicebanks").join("TestSinger");
    let cache_dir = assets_dir.join("voicebanks").join(".phrase_cache");

    fs::create_dir_all(vb_dir.join("files"))?;
    fs::create_dir_all(vb_dir.join("dsdur"))?;
    fs::create_dir_all(vb_dir.join("dspitch"))?;
    fs::create_dir_all(vb_dir.join("dsvariance"))?;
    fs::create_dir_all(vb_dir.join("dsvocoder"))?;
    fs::create_dir_all(vb_dir.join("embeds"))?;
    fs::create_dir_all(&cache_dir)?;

    fs::write(vb_dir.join("character.txt"), "name=Legacy Singer\nimage=icon.png\n")?;
    fs::write(
        vb_dir.join("character.yaml"),
        "name: Test Singer v2\nimage: icon.png\nportrait: portrait.png\nsinger_type: diffsinger\n",
    )?;
    fs::write(vb_dir.join("icon.png"), b"png")?;
    fs::write(vb_dir.join("portrait.png"), b"png")?;
    fs::write(
        vb_dir.join("dsconfig.yaml"),
        r#"acoustic: files/acoustic.onnx
phonemes: files/phonemes.json
languages: files/languages.json
vocoder: dsvocoder
hidden_size: 256
max_depth: 0.35
sample_rate: 44100
hop_size: 512
augmentation_args:
  random_pitch_shifting:
    range: [-4.0, 4.0]
speakers:
- embeds/test_voice
"#,
    )?;
    fs::write(
        vb_dir.join("dsdur").join("dsconfig.yaml"),
        "dur: ../files/dur.onnx\nlinguistic: ../files/linguistic-dur.onnx\nphonemes: ../files/phonemes.json\n",
    )?;
    fs::write(
        vb_dir.join("dspitch").join("dsdict.yaml"),
        "symbols:\n- {symbol: en/aa, type: vowel}\n- {symbol: en/s, type: stop}\n",
    )?;
    fs::write(
        vb_dir.join("dsvocoder").join("vocoder.yaml"),
        "name: test_hifigan\nmodel: test_hifigan.onnx\nsample_rate: 44100\nhop_size: 512\npitch_controllable: true\n",
    )?;
    fs::write(
        vb_dir.join("files").join("languages.json"),
        r#"{"en": 1, "ja": 2}"#,
    )?;
    fs::write(
        vb_dir.join("files").join("phonemes.json"),
        r#"{"AP": 1, "SP": 2, "en/aa": 3, "en/s": 4}"#,
    )?;
    fs::write(vb_dir.join("files").join("acoustic.onnx"), b"onnx")?;
    fs::write(vb_dir.join("files").join("dur.onnx"), b"onnx")?;
    fs::write(vb_dir.join("files").join("linguistic-dur.onnx"), b"onnx")?;
    fs::write(vb_dir.join("dsvocoder").join("test_hifigan.onnx"), b"onnx")?;

    // Write 4 little-endian f32 speaker embedding values
    let mut emb_bytes = Vec::new();
    for v in [0.25_f32, -0.5, 0.75, 1.0] {
        emb_bytes.extend_from_slice(&v.to_le_bytes());
    }
    fs::write(vb_dir.join("embeds").join("test_voice.emb"), &emb_bytes)?;

    let vbs = list_voicebanks(&assets_dir);
    assert_eq!(vbs.len(), 1);
    let vb = &vbs[0];
    assert_eq!(vb.id, "TestSinger");
    assert_eq!(vb.name, "Test Singer v2");
    assert_eq!(vb.languages, vec!["en", "ja"]);
    assert_eq!(vb.speakers, vec!["embeds/test_voice"]);
    assert!(vb.valid);
    assert!(vb.has_dur);
    assert!(vb.has_acoustic);
    assert!(vb.has_vocoder);
    assert!(vb.icon_path.is_some());
    assert!(vb.portrait_path.is_some());

    let meta = load_voicebank_meta(&vb.root_dir)?;
    assert_eq!(meta.sample_rate(), 44100);
    assert_eq!(meta.hop_size(), 512);
    assert!((meta.max_depth() - 0.35).abs() < 1e-6);
    assert_eq!(meta.key_shift_range(), (-4.0, 4.0));
    assert_eq!(meta.token_id("en/aa"), 3);
    assert_eq!(meta.lang_id("en/aa"), 1);
    assert!(meta.vowel_symbols.contains("en/aa"));
    assert!(!meta.vowel_symbols.contains("en/s"));
    assert_eq!(meta.spk_embed, vec![0.25_f32, -0.5, 0.75, 1.0]);
    Ok(())
}

#[test]
fn test_sha256_phrase_cache_hit_and_lru_eviction() -> Result<(), Box<dyn Error>> {
    let tmp = tempfile::tempdir()?;
    let cache_dir = tmp.path().join(".phrase_cache");

    // 1. Key determinism & shift invariance
    let ev1 = vec![
        SingingNoteEvent::new(62, 0.0, 1.0, "star"),
        SingingNoteEvent::new(65, 1.0, 1.0, "light"),
    ];
    let ev1_shifted = vec![
        SingingNoteEvent::new(62, 8.0, 1.0, "star"),
        SingingNoteEvent::new(65, 9.0, 1.0, "light"),
    ];
    let ev2 = vec![
        SingingNoteEvent::new(62, 0.0, 1.0, "moon"),
        SingingNoteEvent::new(65, 1.0, 1.0, "light"),
    ];
    let opts = VoiceSynthesisOptions::default();

    let k1 = PhraseCache::compute_key("Chiaki:100:1", &ev1, &opts, "en");
    let k1_shifted = PhraseCache::compute_key("Chiaki:100:1", &ev1_shifted, &opts, "en");
    let k2 = PhraseCache::compute_key("Chiaki:100:1", &ev2, &opts, "en");
    assert_eq!(k1, k1_shifted);
    assert_ne!(k1, k2);
    assert_eq!(k1.len(), 64);

    // 2. Zero-loss f32 WAV roundtrip + breath lead alignment
    let cache = PhraseCache::with_dir_and_limit(cache_dir.clone(), 4096);
    let signal: Vec<f32> = (0..256).map(|i| ((i as f32) * 0.07).sin() * 0.5).collect();
    cache.save_phrase(&k1, &signal, 0.185, 44100)?;
    let loaded = cache
        .load_phrase(&k1, 2.0)
        .ok_or("expected phrase cache hit")?;
    assert_eq!(loaded.sample_rate, 44100);
    assert!((loaded.adjusted_start_s - 1.815).abs() < 1e-6);
    assert_eq!(loaded.mono, signal);

    // 3. LRU eviction under tight byte budget
    // Each 600-sample float WAV is ~2444 bytes; with 4096 byte cap, saving 3 distinct phrases
    // must evict the oldest entry so disk usage stays within budget.
    let big_a = vec![0.1_f32; 600];
    let big_b = vec![0.2_f32; 600];
    let big_c = vec![0.3_f32; 600];

    cache.save_phrase("aaa_old", &big_a, 0.0, 44100)?;
    // Set oldest mtime explicitly so eviction order is 100% deterministic
    let old_wav = cache_dir.join("aaa_old.wav");
    if let Ok(f) = File::options().write(true).open(&old_wav) {
        let past = SystemTime::now()
            .checked_sub(Duration::from_secs(120))
            .unwrap_or(SystemTime::UNIX_EPOCH);
        let _ = f.set_modified(past);
    }

    cache.save_phrase("bbb_mid", &big_b, 0.0, 44100)?;
    let mid_wav = cache_dir.join("bbb_mid.wav");
    if let Ok(f) = File::options().write(true).open(&mid_wav) {
        let past = SystemTime::now()
            .checked_sub(Duration::from_secs(60))
            .unwrap_or(SystemTime::UNIX_EPOCH);
        let _ = f.set_modified(past);
    }

    cache.save_phrase("ccc_new", &big_c, 0.0, 44100)?;

    assert!(!old_wav.exists(), "oldest cache file must be evicted by LRU");
    assert!(cache_dir.join("ccc_new.wav").exists(), "newest cache file must survive LRU");
    Ok(())
}

#[test]
fn test_formant_fallback_synthesis() -> Result<(), Box<dyn Error>> {
    let events = vec![
        SingingNoteEvent::new(62, 0.0, 1.0, "star"),
        SingingNoteEvent::new(65, 1.0, 1.0, "light"),
        SingingNoteEvent::new(69, 2.0, 1.5, "falls"),
    ];
    let opts = VoiceSynthesisOptions {
        backend: "formant_synth".to_string(),
        ..VoiceSynthesisOptions::default()
    };

    let direct = synthesize_formant_singing(&events, &opts, 44100);
    assert_eq!(direct.backend_used, "formant_synth");
    assert_eq!(direct.active_provider, "FormantDSP");
    assert_eq!(direct.channels, 2);
    assert!(direct.frame_count > 44100);
    assert!(direct.samples.iter().all(|s| s.is_finite()));
    assert!(direct.rms > 0.01);
    assert!(direct.peak < 0.999);

    // DiffSingerEngine with nonexistent voicebank must gracefully fall back to formant DSP
    let tmp = tempfile::tempdir()?;
    let engine = DiffSingerEngine::new(None, tmp.path().to_path_buf());
    let fallback = engine.synthesize_singing(
        &events,
        &VoiceSynthesisOptions {
            voicebank_name: "NonExistentSinger".to_string(),
            ..VoiceSynthesisOptions::default()
        },
        44100,
    )?;
    assert_eq!(fallback.backend_used, "formant_synth");
    assert!(fallback.rms > 0.01);
    assert!(fallback.samples.iter().all(|s| s.is_finite()));
    Ok(())
}

#[test]
fn test_diatonic_harmony_stack_generator() {
    // Verify scale-locked diatonic transpositions in C major & C natural minor
    // C major: C(60), D(62), E(64), F(65), G(67), A(69), B(71), C(72)
    assert_eq!(transpose_diatonic(60, 2, "C", "major"), 64); // C -> E (major 3rd)
    assert_eq!(transpose_diatonic(62, 2, "C", "major"), 65); // D -> F (minor 3rd)
    assert_eq!(transpose_diatonic(60, 4, "C", "major"), 67); // C -> G (perfect 5th)

    // C minor: C(60), D(62), Eb(63), F(65), G(67), Ab(68), Bb(70)
    assert_eq!(transpose_diatonic(60, 2, "C", "minor"), 63); // C -> Eb (minor 3rd)
    assert_eq!(transpose_diatonic(63, -2, "C", "minor"), 60); // Eb -> C

    let lead_notes = vec![
        MidiNote {
            id: new_id("note"),
            pitch: 60,
            start_beat: 0.0,
            duration_beat: 1.0,
            velocity: 100,
            lyric: Some("star".to_string()),
        },
        MidiNote {
            id: new_id("note"),
            pitch: 63,
            start_beat: 1.0,
            duration_beat: 1.0,
            velocity: 104,
            lyric: Some("light".to_string()),
        },
        MidiNote {
            id: new_id("note"),
            pitch: 67,
            start_beat: 2.0,
            duration_beat: 1.5,
            velocity: 108,
            lyric: Some("falls".to_string()),
        },
    ];

    let presets_and_counts = [
        (HarmonyPreset::ThirdAbove, 1),
        (HarmonyPreset::ThirdBelow, 1),
        (HarmonyPreset::FifthAbove, 1),
        (HarmonyPreset::OctaveUp, 1),
        (HarmonyPreset::OctaveDown, 1),
        (HarmonyPreset::PopDuo, 2),
        (HarmonyPreset::ChoirSatb, 4),
    ];

    for (preset, expected_voices) in presets_and_counts {
        let stack = generate_harmony_stack(&lead_notes, None, "C", "minor", preset);
        assert_eq!(stack.voices.len(), expected_voices);
        for voice in &stack.voices {
            assert_eq!(voice.notes.len(), lead_notes.len());
            assert!(voice.pan >= -1.0 && voice.pan <= 1.0);
            assert!(voice.gain > 0.0 && voice.gain <= 1.5);
            for (h_note, l_note) in voice.notes.iter().zip(lead_notes.iter()) {
                assert!(is_in_scale(h_note.pitch, "C", "minor"));
                assert_eq!(h_note.lyric, l_note.lyric);
                assert!((h_note.start_beat - l_note.start_beat).abs() <= 0.03);
            }
        }
    }

    // Choir SATB must spread stereo pan and formant shift across all 4 parts
    let satb = generate_harmony_stack(&lead_notes, None, "C", "minor", HarmonyPreset::ChoirSatb);
    assert!(satb.voices[0].pan < 0.0 && satb.voices[3].pan > 0.0);
    assert!(satb.voices[0].formant_shift_st > 0.0 && satb.voices[3].formant_shift_st < 0.0);

    // Clip convenience helper
    let lead_clip = Clip {
        name: "Lead Chorus".to_string(),
        notes: lead_notes,
        vocaloid_lyrics: Some("star light falls".to_string()),
        voicebank: Some("Chiaki".to_string()),
        ..Clip::default()
    };
    let clips = generate_harmony_clips(&lead_clip, "C", "minor", HarmonyPreset::PopDuo);
    assert_eq!(clips.len(), 2);
    assert!(clips[0].0.name.contains("Lead Chorus"));
    assert_eq!(clips[0].0.voicebank.as_deref(), Some("Chiaki"));
}

#[derive(Debug, Deserialize)]
struct GoldenEventJson {
    pitch: i32,
    start_beat: f64,
    duration_beat: f64,
    lyric: String,
    velocity: i32,
}

#[derive(Debug, Deserialize)]
struct GoldenEntryJson {
    lang: String,
    events: Vec<GoldenEventJson>,
    samples: usize,
    rms: f32,
    peak: f32,
}

#[test]
fn test_live_chiaki_en_ja_tr_against_golden_baseline() -> Result<(), Box<dyn Error>> {
    let chiaki_dir = PathBuf::from(r"C:\Users\aikay\Documents\Virgo DAW\assets\voicebanks\Chiaki");
    if !chiaki_dir.join("dsconfig.yaml").is_file() {
        eprintln!(
            "[SKIP] CHiAKi voicebank not installed at {}",
            chiaki_dir.display()
        );
        return Ok(());
    }

    let golden_dir = PathBuf::from(
        r"C:\Users\aikay\.gemini\antigravity\brain\bd081c71-f95a-491d-9262-5b6c3501b13d\scratch\golden_vocals",
    );
    let golden_meta_path = golden_dir.join("golden_meta.json");
    if !golden_meta_path.is_file() {
        eprintln!(
            "[SKIP] golden_meta.json not found at {}",
            golden_meta_path.display()
        );
        return Ok(());
    }

    let raw_json = fs::read_to_string(&golden_meta_path)?;
    let golden_map: BTreeMap<String, GoldenEntryJson> = serde_json::from_str(&raw_json)?;

    let assets_dir = PathBuf::from(r"C:\Users\aikay\Documents\Virgo DAW\assets");
    let workspace_root = Path::new(r"C:\Users\aikay\Documents\Project-Virgo-DAW-wt-v2");
    let tmp_cache = tempfile::tempdir()?;
    let engine = DiffSingerEngine::new(Some(workspace_root.to_path_buf()), assets_dir)
        .with_cache(PhraseCache::with_dir_and_limit(
            tmp_cache.path().to_path_buf(),
            256 * 1024 * 1024,
        ));

    let vbs = engine.list_voicebanks();
    assert!(
        vbs.iter().any(|v| v.id.eq_ignore_ascii_case("Chiaki") && v.valid),
        "CHiAKi voicebank must be discovered and valid"
    );

    println!("\n=== LIVE CHiAKi DiffSinger ONNX (Rust vs Python Golden Baseline) ===");
    println!(
        "{:<14} | {:<22} | {:>9} | {:>9} | {:>8} | {:>8} | {:>8} | {:>8} | {:>8} | {:>8}",
        "Phrase",
        "Provider",
        "Rust(s)",
        "Py(s)",
        "RustRMS",
        "PyRMS",
        "RustPk",
        "PyPk",
        "Cold(ms)",
        "Hit(ms)"
    );
    println!("{}", "-".repeat(122));

    for phrase_name in ["en_starlight", "ja_hoshi", "tr_gece"] {
        let entry = golden_map
            .get(phrase_name)
            .ok_or_else(|| format!("missing golden entry {phrase_name}"))?;

        let events: Vec<SingingNoteEvent> = entry
            .events
            .iter()
            .map(|e| SingingNoteEvent {
                pitch: e.pitch,
                start_beat: e.start_beat,
                duration_beat: e.duration_beat,
                lyric: e.lyric.clone(),
                velocity: e.velocity,
                phoneme_override: None,
            })
            .collect();

        let opts = VoiceSynthesisOptions {
            bpm: 120.0,
            language: entry.lang.clone(),
            voicebank_name: "Chiaki".to_string(),
            backend: "diffsinger_onnx".to_string(),
            ..VoiceSynthesisOptions::default()
        };

        // 1. Cold neural ONNX inference call (cache miss)
        let t0 = Instant::now();
        let res = engine.synthesize_singing(&events, &opts, 44100)?;
        let cold_ms = t0.elapsed().as_secs_f64() * 1000.0;

        // 2. Warm SHA-256 disk phrase cache hit call
        let t1 = Instant::now();
        let res_cached = engine.synthesize_singing(&events, &opts, 44100)?;
        let hit_ms = t1.elapsed().as_secs_f64() * 1000.0;

        let py_dur_s = entry.samples as f64 / 44100.0;
        let rust_dur_s = res.duration_secs();

        println!(
            "{:<14} | {:<22} | {:>9.3} | {:>9.3} | {:>8.5} | {:>8.5} | {:>8.5} | {:>8.5} | {:>8.1} | {:>8.2}",
            phrase_name,
            res.active_provider,
            rust_dur_s,
            py_dur_s,
            res.rms,
            entry.rms,
            res.peak,
            entry.peak,
            cold_ms,
            hit_ms
        );

        // Save Rust WAV side-by-side in golden_vocals scratch folder
        let out_wav = golden_dir.join(format!("rust_{phrase_name}.wav"));
        write_stereo_wav_f32(&out_wav, &res.samples, res.sample_rate)?;
        assert!(out_wav.is_file());

        // Strict assertions required by verification spec
        assert_eq!(res.backend_used, "diffsinger_onnx");
        assert_ne!(
            res.active_provider, "FormantDSP",
            "must run real ONNX Runtime, not formant fallback"
        );
        assert!(
            res.active_provider == "CUDAExecutionProvider"
                || res.active_provider == "DmlExecutionProvider"
                || res.active_provider == "CPUExecutionProvider",
            "unexpected active provider: {}",
            res.active_provider
        );
        assert!(
            res.samples.iter().all(|s| s.is_finite()),
            "output must contain zero NaN/Inf samples"
        );
        assert!(res.rms > 0.03, "output RMS {} must exceed 0.03", res.rms);
        assert!(
            res.peak < 0.999,
            "output peak {} must stay below 0.999",
            res.peak
        );

        let dur_diff_ratio = (rust_dur_s - py_dur_s).abs() / py_dur_s.max(0.01);
        assert!(
            dur_diff_ratio <= 0.15,
            "duration mismatch too large: rust={rust_dur_s:.3}s vs py={py_dur_s:.3}s"
        );

        // Verify SHA-256 disk phrase cache hit speed (< 20 ms) and sample identity
        assert_eq!(res.cache_misses, 1);
        assert_eq!(res_cached.cache_hits, 1);
        assert_eq!(res_cached.cache_misses, 0);
        assert_eq!(res.samples, res_cached.samples);
        assert!(
            hit_ms < 20.0,
            "SHA-256 cache hit took {hit_ms:.2} ms (expected < 20 ms)"
        );
    }

    Ok(())
}
