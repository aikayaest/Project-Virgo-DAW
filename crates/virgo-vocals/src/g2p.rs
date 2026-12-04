//! Multilingual Grapheme-to-Phoneme (G2P) engine for OpenUtau DiffSinger (CHiAKi / OpenVPI v2).
//!
//! Supports English (voicebank dictionary + built-in singing lexicon + rule-based fallback),
//! Japanese (Hiragana, Katakana, Romaji, and common Kanji morae), and Turkish (full phonetic
//! mapping with vowel harmony and `(C)V(C)(C)` syllabification), plus vowel-anchored `word_div`.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use serde::Deserialize;

use crate::voicebank::DsConfig;

const EN_VOWELS: &[&str] = &[
    "en/aa", "en/ae", "en/ah", "en/ao", "en/aw", "en/ax", "en/ay", "en/eh", "en/er", "en/ey",
    "en/ih", "en/iy", "en/ow", "en/oy", "en/uh", "en/uw",
];

const JA_VOWELS: &[&str] = &["ja/a", "ja/i", "ja/u", "ja/e", "ja/o", "ja/N"];

const TR_VOWELS: &[&str] = &[
    "es/a", "es/e", "es/i", "es/o", "es/u", "de/oe", "de/ue", "ja/u", "ru/y",
];

const ALL_VOWEL_SUFFIXES: &[&str] = &[
    "a", "e", "i", "o", "u", "N", "aa", "ae", "ah", "ao", "aw", "ax", "ay", "eh", "er", "ey", "ih",
    "iy", "ow", "oy", "uh", "uw", "oe", "oeh", "ue", "ueh", "au", "ei", "eu", "ex", "oh", "A", "E",
    "Y", "M", "AP", "SP",
];

/// Return `true` if `ph` is a vowel (or silence/breath anchor `SP`/`AP`).
pub fn is_vowel_phoneme(ph: &str, exact_vowels: Option<&HashSet<String>>) -> bool {
    if ph == "SP" || ph == "AP" {
        return true;
    }
    if let Some(vs) = exact_vowels {
        return vs.contains(ph);
    }
    if EN_VOWELS.contains(&ph) || JA_VOWELS.contains(&ph) || TR_VOWELS.contains(&ph) {
        return true;
    }
    // Exclude glide consonants like en/y, ja/y, es/y, fr/y (only ru/y is vowel /ɨ/)
    if ph.ends_with("/y") {
        return ph == "ru/y";
    }
    let base = ph.split_once('/').map_or(ph, |(_, rhs)| rhs);
    ALL_VOWEL_SUFFIXES.contains(&base)
}

/// Extract language prefix from a voicebank phoneme (e.g. `"en/aa"` -> `"en"`, `"SP"` -> `""`).
pub fn phoneme_lang_key(ph: &str) -> &str {
    ph.split_once('/').map_or("", |(lhs, _)| lhs)
}

/// Auto-detect Japanese (Kana/Kanji), Turkish (distinctive diacritics), or English.
pub fn detect_language(text: &str) -> &'static str {
    if text.is_empty() {
        return "en";
    }
    for ch in text.chars() {
        if ('\u{3040}'..='\u{30FF}').contains(&ch) || ('\u{4E00}'..='\u{9FFF}').contains(&ch) {
            return "ja";
        }
    }
    for ch in text.chars() {
        if matches!(
            ch,
            'ç' | 'ğ' | 'ı' | 'İ' | 'ö' | 'ş' | 'ü' | 'Ç' | 'Ğ' | 'Ö' | 'Ş' | 'Ü'
        ) {
            return "tr";
        }
    }
    "en"
}

/// Voicebank-local dictionaries loaded from `files/dictionary-*.txt` and `dsdur/dsdict*.yaml`.
#[derive(Debug, Clone, Default)]
pub struct VoicebankLexicon {
    /// Per-language word/grapheme -> phoneme list loaded from voicebank dictionaries.
    pub per_lang: HashMap<String, HashMap<String, Vec<String>>>,
    /// Global grapheme entries (e.g. from `dsdur/dsdict-ja.yaml` / `dsdur/dsdict.yaml`).
    pub global_entries: HashMap<String, Vec<String>>,
    /// Vowel symbol set loaded from `dsdict*.yaml`.
    pub vowel_symbols: HashSet<String>,
    /// Consonant symbol set loaded from `dsdict*.yaml`.
    pub consonant_symbols: HashSet<String>,
}

#[derive(Debug, Deserialize)]
struct DsDictYaml {
    #[serde(default)]
    entries: Vec<DsDictEntry>,
    #[serde(default)]
    symbols: Vec<DsDictSymbol>,
}

#[derive(Debug, Deserialize)]
struct DsDictEntry {
    grapheme: Option<String>,
    #[serde(default)]
    phonemes: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct DsDictSymbol {
    symbol: Option<String>,
    #[serde(rename = "type")]
    kind: Option<String>,
}

impl VoicebankLexicon {
    /// Load dictionaries and symbol tables from a DiffSinger voicebank directory.
    pub fn load_from_voicebank(root: &Path, config: &DsConfig) -> Self {
        let mut lex = Self::default();

        // 1. Load files/dictionary-*.txt (both declared in dsconfig.yaml and discovered in files/)
        let mut dict_files: Vec<(String, std::path::PathBuf)> = Vec::new();
        for (lang, rel) in &config.dictionaries {
            // dsconfig.yaml in CHiAKi has "../files/dictionary-en.txt" (OpenUtau quirk) or "files/dictionary-en.txt"
            let p1 = root.join(rel);
            let p2 = root.join("files").join(format!("dictionary-{lang}.txt"));
            if p1.is_file() {
                dict_files.push((lang.clone(), p1));
            } else if p2.is_file() {
                dict_files.push((lang.clone(), p2));
            }
        }
        if let Ok(entries) = std::fs::read_dir(root.join("files")) {
            for entry in entries.filter_map(Result::ok) {
                let p = entry.path();
                if let Some(fname) = p.file_name().and_then(|s| s.to_str())
                    && let Some(rest) = fname.strip_prefix("dictionary-")
                    && let Some(lang) = rest.strip_suffix(".txt")
                    && !dict_files.iter().any(|(l, _)| l == lang)
                {
                    dict_files.push((lang.to_string(), p));
                }
            }
        }

        for (lang, path) in dict_files {
            if let Ok(raw) = std::fs::read_to_string(&path) {
                let map = lex.per_lang.entry(lang.clone()).or_default();
                for line in raw.lines() {
                    let trimmed = line.trim();
                    if trimmed.is_empty() || trimmed.starts_with('#') {
                        continue;
                    }
                    let Some((word_raw, ph_raw)) = trimmed
                        .split_once('\t')
                        .or_else(|| trimmed.split_once(' '))
                    else {
                        continue;
                    };
                    let word = word_raw.trim().to_lowercase();
                    let phones: Vec<String> = ph_raw
                        .split_whitespace()
                        .map(|p| {
                            if p.contains('/') || matches!(p, "SP" | "AP" | "cl" | "vf" | "hh" | "wh") {
                                p.to_string()
                            } else {
                                format!("{lang}/{p}")
                            }
                        })
                        .collect();
                    if word.is_empty() || phones.is_empty() {
                        continue;
                    }
                    // Skip trivial single-phoneme self-identity lines (e.g. "ah\tah") so they
                    // don't mask real words like English "a" or "i" unless explicitly multi-phone.
                    if phones.len() == 1 {
                        let suffix = phones[0].split_once('/').map_or(phones[0].as_str(), |(_, r)| r);
                        if suffix.eq_ignore_ascii_case(&word) {
                            continue;
                        }
                    }
                    map.insert(word, phones);
                }
            }
        }

        // 2. Load vowel/consonant symbols + grapheme entries from lightweight dsdict.yaml files
        let symbol_cands = [
            root.join("dspitch").join("dsdict.yaml"),
            root.join("dsvariance").join("dsdict.yaml"),
            root.join("dsdur").join("dsdict.yaml"),
            root.join("dsdur").join("dsdict-ja.yaml"),
        ];
        for cand in &symbol_cands {
            if let Ok(raw) = std::fs::read_to_string(cand)
                && let Ok(parsed) = serde_yaml_ng::from_str::<DsDictYaml>(&raw)
            {
                for sym in parsed.symbols {
                    if let Some(s) = sym.symbol {
                        if sym.kind.as_deref() == Some("vowel") {
                            lex.vowel_symbols.insert(s);
                        } else {
                            lex.consonant_symbols.insert(s);
                        }
                    }
                }
                for entry in parsed.entries {
                    if let Some(g) = entry.grapheme
                        && !entry.phonemes.is_empty()
                    {
                        lex.global_entries.entry(g).or_insert(entry.phonemes);
                    }
                }
                if !lex.vowel_symbols.is_empty() && !lex.global_entries.is_empty() {
                    break;
                }
            }
        }
        if !lex.vowel_symbols.is_empty() {
            lex.vowel_symbols.insert("SP".to_string());
            lex.vowel_symbols.insert("AP".to_string());
        }

        lex
    }

    /// Look up a word in the voicebank's loaded dictionary for `lang` or global entries.
    pub fn lookup(&self, lang: &str, word: &str) -> Option<Vec<String>> {
        if let Some(lang_map) = self.per_lang.get(lang)
            && let Some(phs) = lang_map.get(&word.to_lowercase())
        {
            return Some(phs.clone());
        }
        if let Some(phs) = self.global_entries.get(word) {
            return Some(phs.clone());
        }
        None
    }
}

// ---------------------------------------------------------------------------
// English G2P (Voicebank dict -> Built-in singing lexicon -> Rule-based fallback)
// ---------------------------------------------------------------------------

/// High-frequency English singing pronunciation lexicon (CMUdict ARPABET mapped to CHiAKi `en/*`).
fn lookup_builtin_english(word: &str) -> Option<&'static [&'static str]> {
    match word {
        // Golden phrase & core lyric vocabulary
        "star" => Some(&["en/s", "en/t", "en/aa", "en/r"]),
        "stars" => Some(&["en/s", "en/t", "en/aa", "en/r", "en/z"]),
        "light" => Some(&["en/l", "en/ay", "en/t"]),
        "lights" => Some(&["en/l", "en/ay", "en/t", "en/s"]),
        "starlight" => Some(&["en/s", "en/t", "en/aa", "en/r", "en/l", "en/ay", "en/t"]),
        "fall" => Some(&["en/f", "en/ao", "en/l"]),
        "falls" => Some(&["en/f", "en/ao", "en/l", "en/z"]),
        "falling" => Some(&["en/f", "en/ao", "en/l", "en/ih", "en/ng"]),
        "to" => Some(&["en/t", "en/uw"]),
        "too" | "two" => Some(&["en/t", "en/uw"]),
        "night" => Some(&["en/n", "en/ay", "en/t"]),
        "nights" => Some(&["en/n", "en/ay", "en/t", "en/s"]),
        "tonight" => Some(&["en/t", "en/ax", "en/n", "en/ay", "en/t"]),
        "midnight" => Some(&["en/m", "en/ih", "en/d", "en/n", "en/ay", "en/t"]),
        "twilight" => Some(&["en/t", "en/w", "en/ay", "en/l", "en/ay", "en/t"]),
        "sunlight" => Some(&["en/s", "en/ah", "en/n", "en/l", "en/ay", "en/t"]),
        "moonlight" => Some(&["en/m", "en/uw", "en/n", "en/l", "en/ay", "en/t"]),

        // Function words & pronouns
        "a" => Some(&["en/ax"]),
        "an" => Some(&["en/ae", "en/n"]),
        "the" => Some(&["en/dh", "en/ax"]),
        "and" => Some(&["en/ae", "en/n", "en/d"]),
        "of" => Some(&["en/ah", "en/v"]),
        "in" => Some(&["en/ih", "en/n"]),
        "on" => Some(&["en/aa", "en/n"]),
        "at" => Some(&["en/ae", "en/t"]),
        "for" => Some(&["en/f", "en/ao", "en/r"]),
        "from" => Some(&["en/f", "en/r", "en/ah", "en/m"]),
        "with" => Some(&["en/w", "en/ih", "en/dh"]),
        "into" => Some(&["en/ih", "en/n", "en/t", "en/uw"]),
        "through" => Some(&["en/th", "en/r", "en/uw"]),
        "without" => Some(&["en/w", "en/ih", "en/dh", "en/aw", "en/t"]),
        "within" => Some(&["en/w", "en/ih", "en/dh", "en/ih", "en/n"]),
        "i" => Some(&["en/ay"]),
        "me" => Some(&["en/m", "en/iy"]),
        "my" => Some(&["en/m", "en/ay"]),
        "mine" => Some(&["en/m", "en/ay", "en/n"]),
        "you" => Some(&["en/y", "en/uw"]),
        "your" | "youre" => Some(&["en/y", "en/ao", "en/r"]),
        "we" => Some(&["en/w", "en/iy"]),
        "us" => Some(&["en/ah", "en/s"]),
        "our" => Some(&["en/aw", "en/er"]),
        "he" => Some(&["hh", "en/iy"]),
        "she" => Some(&["en/sh", "en/iy"]),
        "her" => Some(&["hh", "en/er"]),
        "his" => Some(&["hh", "en/ih", "en/z"]),
        "they" => Some(&["en/dh", "en/ey"]),
        "them" => Some(&["en/dh", "en/eh", "en/m"]),
        "their" | "there" => Some(&["en/dh", "en/eh", "en/r"]),
        "this" => Some(&["en/dh", "en/ih", "en/s"]),
        "that" => Some(&["en/dh", "en/ae", "en/t"]),
        "these" => Some(&["en/dh", "en/iy", "en/z"]),
        "those" => Some(&["en/dh", "en/ow", "en/z"]),
        "it" => Some(&["en/ih", "en/t"]),
        "is" => Some(&["en/ih", "en/z"]),
        "are" => Some(&["en/aa", "en/r"]),
        "was" => Some(&["en/w", "en/aa", "en/z"]),
        "were" => Some(&["en/w", "en/er"]),
        "be" => Some(&["en/b", "en/iy"]),
        "been" => Some(&["en/b", "en/ih", "en/n"]),
        "have" => Some(&["hh", "en/ae", "en/v"]),
        "has" => Some(&["hh", "en/ae", "en/z"]),
        "do" => Some(&["en/d", "en/uw"]),
        "does" => Some(&["en/d", "en/ah", "en/z"]),
        "done" => Some(&["en/d", "en/ah", "en/n"]),
        "will" => Some(&["en/w", "en/ih", "en/l"]),
        "would" => Some(&["en/w", "en/uh", "en/d"]),
        "could" => Some(&["en/k", "en/uh", "en/d"]),
        "should" => Some(&["en/sh", "en/uh", "en/d"]),
        "can" => Some(&["en/k", "en/ae", "en/n"]),
        "cant" => Some(&["en/k", "en/ae", "en/n", "en/t"]),
        "dont" => Some(&["en/d", "en/ow", "en/n", "en/t"]),
        "wont" => Some(&["en/w", "en/ow", "en/n", "en/t"]),
        "not" => Some(&["en/n", "en/aa", "en/t"]),
        "no" => Some(&["en/n", "en/ow"]),
        "so" => Some(&["en/s", "en/ow"]),
        "go" => Some(&["en/g", "en/ow"]),
        "going" => Some(&["en/g", "en/ow", "en/ih", "en/ng"]),
        "all" => Some(&["en/ao", "en/l"]),
        "one" => Some(&["en/w", "en/ah", "en/n"]),
        "once" => Some(&["en/w", "en/ah", "en/n", "en/s"]),
        "only" => Some(&["en/ow", "en/n", "en/l", "en/iy"]),
        "what" => Some(&["en/w", "en/ah", "en/t"]),
        "when" => Some(&["en/w", "en/eh", "en/n"]),
        "where" => Some(&["en/w", "en/eh", "en/r"]),
        "why" => Some(&["en/w", "en/ay"]),
        "who" => Some(&["hh", "en/uw"]),
        "how" => Some(&["hh", "en/aw"]),
        "now" => Some(&["en/n", "en/aw"]),
        "here" => Some(&["hh", "en/ih", "en/r"]),

        // Common song & vocal lyric words
        "love" => Some(&["en/l", "en/ah", "en/v"]),
        "heart" => Some(&["hh", "en/aa", "en/r", "en/t"]),
        "soul" => Some(&["en/s", "en/ow", "en/l"]),
        "sky" => Some(&["en/s", "en/k", "en/ay"]),
        "fly" => Some(&["en/f", "en/l", "en/ay"]),
        "high" => Some(&["hh", "en/ay"]),
        "cry" => Some(&["en/k", "en/r", "en/ay"]),
        "eye" => Some(&["en/ay"]),
        "eyes" => Some(&["en/ay", "en/z"]),
        "fire" => Some(&["en/f", "en/ay", "en/er"]),
        "time" => Some(&["en/t", "en/ay", "en/m"]),
        "life" => Some(&["en/l", "en/ay", "en/f"]),
        "dream" => Some(&["en/d", "en/r", "en/iy", "en/m"]),
        "dreams" => Some(&["en/d", "en/r", "en/iy", "en/m", "en/z"]),
        "dreaming" => Some(&["en/d", "en/r", "en/iy", "en/m", "en/ih", "en/ng"]),
        "world" => Some(&["en/w", "en/er", "en/l", "en/d"]),
        "away" => Some(&["en/ax", "en/w", "en/ey"]),
        "stay" => Some(&["en/s", "en/t", "en/ey"]),
        "day" => Some(&["en/d", "en/ey"]),
        "days" => Some(&["en/d", "en/ey", "en/z"]),
        "way" => Some(&["en/w", "en/ey"]),
        "say" => Some(&["en/s", "en/ey"]),
        "said" => Some(&["en/s", "en/eh", "en/d"]),
        "rain" => Some(&["en/r", "en/ey", "en/n"]),
        "pain" => Some(&["en/p", "en/ey", "en/n"]),
        "fade" => Some(&["en/f", "en/ey", "en/d"]),
        "fading" => Some(&["en/f", "en/ey", "en/d", "en/ih", "en/ng"]),
        "shade" => Some(&["en/sh", "en/ey", "en/d"]),
        "shadow" => Some(&["en/sh", "en/ae", "en/d", "en/ow"]),
        "shine" => Some(&["en/sh", "en/ay", "en/n"]),
        "shining" => Some(&["en/sh", "en/ay", "en/n", "en/ih", "en/ng"]),
        "glow" => Some(&["en/g", "en/l", "en/ow"]),
        "know" => Some(&["en/n", "en/ow"]),
        "slow" => Some(&["en/s", "en/l", "en/ow"]),
        "snow" => Some(&["en/s", "en/n", "en/ow"]),
        "flow" => Some(&["en/f", "en/l", "en/ow"]),
        "show" => Some(&["en/sh", "en/ow"]),
        "hold" => Some(&["hh", "en/ow", "en/l", "en/d"]),
        "cold" => Some(&["en/k", "en/ow", "en/l", "en/d"]),
        "gold" => Some(&["en/g", "en/ow", "en/l", "en/d"]),
        "home" => Some(&["hh", "en/ow", "en/m"]),
        "alone" => Some(&["en/ax", "en/l", "en/ow", "en/n"]),
        "lonely" => Some(&["en/l", "en/ow", "en/n", "en/l", "en/iy"]),
        "moon" => Some(&["en/m", "en/uw", "en/n"]),
        "soon" => Some(&["en/s", "en/uw", "en/n"]),
        "blue" => Some(&["en/b", "en/l", "en/uw"]),
        "true" => Some(&["en/t", "en/r", "en/uw"]),
        "new" => Some(&["en/n", "en/uw"]),
        "come" => Some(&["en/k", "en/ah", "en/m"]),
        "some" => Some(&["en/s", "en/ah", "en/m"]),
        "sun" => Some(&["en/s", "en/ah", "en/n"]),
        "run" => Some(&["en/r", "en/ah", "en/n"]),
        "touch" => Some(&["en/t", "en/ah", "en/ch"]),
        "young" => Some(&["en/y", "en/ah", "en/ng"]),
        "feel" => Some(&["en/f", "en/iy", "en/l"]),
        "real" => Some(&["en/r", "en/iy", "en/l"]),
        "heal" => Some(&["hh", "en/iy", "en/l"]),
        "hear" => Some(&["hh", "en/ih", "en/r"]),
        "near" => Some(&["en/n", "en/ih", "en/r"]),
        "clear" => Some(&["en/k", "en/l", "en/ih", "en/r"]),
        "tear" | "tears" => Some(&["en/t", "en/ih", "en/r", "en/z"]),
        "fear" => Some(&["en/f", "en/ih", "en/r"]),
        "fears" => Some(&["en/f", "en/ih", "en/r", "en/z"]),
        "breathe" => Some(&["en/b", "en/r", "en/iy", "en/dh"]),
        "breath" => Some(&["en/b", "en/r", "en/eh", "en/th"]),
        "sing" => Some(&["en/s", "en/ih", "en/ng"]),
        "song" => Some(&["en/s", "en/ao", "en/ng"]),
        "voice" => Some(&["en/v", "en/oy", "en/s"]),
        "silence" => Some(&["en/s", "en/ay", "en/l", "en/ax", "en/n", "en/s"]),
        "broken" => Some(&["en/b", "en/r", "en/ow", "en/k", "en/ax", "en/n"]),
        "open" => Some(&["en/ow", "en/p", "en/ax", "en/n"]),
        "ocean" => Some(&["en/ow", "en/sh", "en/ax", "en/n"]),
        "heaven" => Some(&["hh", "en/eh", "en/v", "en/ax", "en/n"]),
        "angel" => Some(&["en/ey", "en/n", "en/jh", "en/ax", "en/l"]),
        "echo" => Some(&["en/eh", "en/k", "en/ow"]),
        "neon" => Some(&["en/n", "en/iy", "en/aa", "en/n"]),
        "dark" => Some(&["en/d", "en/aa", "en/r", "en/k"]),
        "spark" => Some(&["en/s", "en/p", "en/aa", "en/r", "en/k"]),
        "bright" => Some(&["en/b", "en/r", "en/ay", "en/t"]),
        "wind" => Some(&["en/w", "en/ih", "en/n", "en/d"]),
        "mind" => Some(&["en/m", "en/ay", "en/n", "en/d"]),
        "find" => Some(&["en/f", "en/ay", "en/n", "en/d"]),
        "behind" => Some(&["en/b", "en/ih", "hh", "en/ay", "en/n", "en/d"]),
        "always" => Some(&["en/ao", "en/l", "en/w", "en/ey", "en/z"]),
        "never" => Some(&["en/n", "en/eh", "en/v", "en/er"]),
        "ever" => Some(&["en/eh", "en/v", "en/er"]),
        "forever" => Some(&["en/f", "en/ao", "en/r", "en/eh", "en/v", "en/er"]),
        "again" => Some(&["en/ax", "en/g", "en/eh", "en/n"]),
        "call" => Some(&["en/k", "en/ao", "en/l"]),
        "calling" => Some(&["en/k", "en/ao", "en/l", "en/ih", "en/ng"]),
        "down" => Some(&["en/d", "en/aw", "en/n"]),
        "out" => Some(&["en/aw", "en/t"]),
        "sound" => Some(&["en/s", "en/aw", "en/n", "en/d"]),
        "ground" => Some(&["en/g", "en/r", "en/aw", "en/n", "en/d"]),
        "cloud" => Some(&["en/k", "en/l", "en/aw", "en/d"]),
        "water" => Some(&["en/w", "en/ao", "en/t", "en/er"]),
        "burn" => Some(&["en/b", "en/er", "en/n"]),
        "turn" => Some(&["en/t", "en/er", "en/n"]),
        "sweet" => Some(&["en/s", "en/w", "en/iy", "en/t"]),
        "deep" => Some(&["en/d", "en/iy", "en/p"]),
        "sleep" => Some(&["en/s", "en/l", "en/iy", "en/p"]),
        "free" => Some(&["en/f", "en/r", "en/iy"]),
        "see" | "sea" => Some(&["en/s", "en/iy"]),
        "worldwide" => Some(&["en/w", "en/er", "en/l", "en/d", "en/w", "en/ay", "en/d"]),
        "la" => Some(&["en/l", "en/aa"]),
        "oh" => Some(&["en/ow"]),
        "ooh" => Some(&["en/uw"]),
        "ah" | "aah" => Some(&["en/aa"]),
        "yeah" => Some(&["en/y", "en/ae"]),
        "hey" => Some(&["hh", "en/ey"]),
        _ => None,
    }
}

fn is_ascii_vowel(b: u8) -> bool {
    matches!(b, b'a' | b'e' | b'i' | b'o' | b'u' | b'y')
}

/// Rule-based English G2P fallback for arbitrary out-of-vocabulary English words.
pub fn english_fallback_g2p(word: &str) -> Vec<String> {
    let w: String = word
        .chars()
        .filter(|c| c.is_ascii_alphabetic())
        .map(|c| c.to_ascii_lowercase())
        .collect();
    if w.is_empty() {
        return vec!["en/aa".to_string()];
    }

    let bytes = w.as_bytes();
    let n = bytes.len();
    let mut out: Vec<String> = Vec::new();
    let mut i = 0usize;

    // Detect silent trailing 'e' that lengthens the preceding single vowel (e.g. "make", "time", "hope")
    let has_magic_e = n >= 3
        && bytes[n - 1] == b'e'
        && !is_ascii_vowel(bytes[n - 2])
        && bytes[n - 2] != b'l'
        && bytes[..n - 1].iter().any(|&b| is_ascii_vowel(b));

    while i < n {
        let rem = &w[i..];

        // 4-letter suffixes & clusters
        if rem.starts_with("tion") {
            out.extend(["en/sh", "en/ax", "en/n"].into_iter().map(String::from));
            i += 4;
            continue;
        }
        if rem.starts_with("sion") {
            out.extend(["en/zh", "en/ax", "en/n"].into_iter().map(String::from));
            i += 4;
            continue;
        }
        if rem.starts_with("eigh") {
            out.push("en/ey".to_string());
            i += 4;
            continue;
        }
        if rem.starts_with("ough") {
            out.push("en/ow".to_string());
            i += 4;
            continue;
        }
        if rem.starts_with("augh") {
            out.push("en/ao".to_string());
            i += 4;
            continue;
        }

        // 3-letter patterns
        if rem.starts_with("igh") {
            out.push("en/ay".to_string());
            i += 3;
            continue;
        }
        if rem.starts_with("all") {
            out.push("en/ao".to_string());
            out.push("en/l".to_string());
            i += 3;
            continue;
        }
        if rem.starts_with("air") || rem.starts_with("are") {
            out.push("en/eh".to_string());
            out.push("en/r".to_string());
            i += 3;
            continue;
        }
        if rem.starts_with("ear") || rem.starts_with("eer") {
            out.push("en/ih".to_string());
            out.push("en/r".to_string());
            i += 3;
            continue;
        }
        if rem == "ing" {
            out.push("en/ih".to_string());
            out.push("en/ng".to_string());
            i += 3;
            continue;
        }

        // 2-letter digraphs
        if i + 2 <= n {
            let dg = &w[i..i + 2];
            match dg {
                "sh" => {
                    out.push("en/sh".to_string());
                    i += 2;
                    continue;
                }
                "ch" => {
                    out.push("en/ch".to_string());
                    i += 2;
                    continue;
                }
                "th" => {
                    out.push("en/th".to_string());
                    i += 2;
                    continue;
                }
                "ph" => {
                    out.push("en/f".to_string());
                    i += 2;
                    continue;
                }
                "wh" => {
                    out.push("en/w".to_string());
                    i += 2;
                    continue;
                }
                "ng" => {
                    out.push("en/ng".to_string());
                    i += 2;
                    continue;
                }
                "ck" => {
                    out.push("en/k".to_string());
                    i += 2;
                    continue;
                }
                "kn" if i == 0 => {
                    out.push("en/n".to_string());
                    i += 2;
                    continue;
                }
                "wr" if i == 0 => {
                    out.push("en/r".to_string());
                    i += 2;
                    continue;
                }
                "qu" => {
                    out.push("en/k".to_string());
                    out.push("en/w".to_string());
                    i += 2;
                    continue;
                }
                "ee" | "ea" | "ie" => {
                    out.push("en/iy".to_string());
                    i += 2;
                    continue;
                }
                "oo" | "ew" | "ue" => {
                    out.push("en/uw".to_string());
                    i += 2;
                    continue;
                }
                "ou" => {
                    out.push("en/aw".to_string());
                    i += 2;
                    continue;
                }
                "ow" | "oa" | "oe" => {
                    out.push("en/ow".to_string());
                    i += 2;
                    continue;
                }
                "ai" | "ay" | "ey" => {
                    out.push("en/ey".to_string());
                    i += 2;
                    continue;
                }
                "oi" | "oy" => {
                    out.push("en/oy".to_string());
                    i += 2;
                    continue;
                }
                "ar" => {
                    out.push("en/aa".to_string());
                    out.push("en/r".to_string());
                    i += 2;
                    continue;
                }
                "er" | "ir" | "ur" => {
                    out.push("en/er".to_string());
                    i += 2;
                    continue;
                }
                "or" => {
                    out.push("en/ao".to_string());
                    out.push("en/r".to_string());
                    i += 2;
                    continue;
                }
                "au" | "aw" => {
                    out.push("en/ao".to_string());
                    i += 2;
                    continue;
                }
                "gh" => {
                    // Silent medial/final gh
                    i += 2;
                    continue;
                }
                _ => {}
            }

            // Deduplicate identical double consonants (e.g. "ll", "ss", "tt")
            if bytes[i] == bytes[i + 1] && !is_ascii_vowel(bytes[i]) {
                i += 1;
                continue;
            }
        }

        // Single letters
        let ch = bytes[i];
        // Silent trailing 'e'
        if ch == b'e' && i == n - 1 && out.iter().any(|p| is_vowel_phoneme(p, None)) {
            i += 1;
            continue;
        }
        // Magic-e vowel lengthening when `i == n - 3` (pattern V C e)
        let is_magic_vowel = has_magic_e && i + 2 == n - 1;
        let next_b = bytes.get(i + 1).copied();

        match ch {
            b'a' => out.push(if is_magic_vowel { "en/ey" } else { "en/ae" }.to_string()),
            b'e' => out.push(if is_magic_vowel { "en/iy" } else { "en/eh" }.to_string()),
            b'i' => out.push(if is_magic_vowel { "en/ay" } else { "en/ih" }.to_string()),
            b'o' => out.push(if is_magic_vowel { "en/ow" } else { "en/aa" }.to_string()),
            b'u' => out.push(if is_magic_vowel { "en/uw" } else { "en/ah" }.to_string()),
            b'y' => {
                if i == 0 {
                    out.push("en/y".to_string());
                } else if i == n - 1 && n <= 3 {
                    out.push("en/ay".to_string());
                } else {
                    out.push("en/iy".to_string());
                }
            }
            b'b' => out.push("en/b".to_string()),
            b'c' => {
                if matches!(next_b, Some(b'e' | b'i' | b'y')) {
                    out.push("en/s".to_string());
                } else {
                    out.push("en/k".to_string());
                }
            }
            b'd' => out.push("en/d".to_string()),
            b'f' => out.push("en/f".to_string()),
            b'g' => {
                if matches!(next_b, Some(b'e' | b'i' | b'y')) && i + 1 < n {
                    out.push("en/jh".to_string());
                } else {
                    out.push("en/g".to_string());
                }
            }
            b'h' => out.push("hh".to_string()),
            b'j' => out.push("en/jh".to_string()),
            b'k' => out.push("en/k".to_string()),
            b'l' => out.push("en/l".to_string()),
            b'm' => out.push("en/m".to_string()),
            b'n' => out.push("en/n".to_string()),
            b'p' => out.push("en/p".to_string()),
            b'q' => out.push("en/k".to_string()),
            b'r' => out.push("en/r".to_string()),
            b's' => {
                // Voiced trailing 's' after voiced consonant/vowel -> en/z
                let voiced_prev = i == n - 1
                    && out.last().is_some_and(|p| {
                        is_vowel_phoneme(p, None)
                            || matches!(
                                p.as_str(),
                                "en/b" | "en/d" | "en/g" | "en/l" | "en/m" | "en/n" | "en/ng"
                                    | "en/r" | "en/v" | "en/dh"
                            )
                    });
                out.push(if voiced_prev { "en/z" } else { "en/s" }.to_string());
            }
            b't' => out.push("en/t".to_string()),
            b'v' => out.push("en/v".to_string()),
            b'w' => out.push("en/w".to_string()),
            b'x' => {
                out.push("en/k".to_string());
                out.push("en/s".to_string());
            }
            b'z' => out.push("en/z".to_string()),
            _ => out.push("en/ah".to_string()),
        }
        i += 1;
    }

    if !out.iter().any(|p| is_vowel_phoneme(p, None)) {
        out.push("en/ah".to_string());
    }
    out
}

/// Phonemize an English word to CHiAKi `en/*` phonemes.
pub fn phonemize_english_word(word: &str, lexicon: Option<&VoicebankLexicon>) -> Vec<String> {
    let clean: String = word
        .chars()
        .filter(|c| c.is_ascii_alphabetic() || *c == '\'')
        .map(|c| c.to_ascii_lowercase())
        .collect();
    let trimmed = clean.trim_matches('\'');
    if trimmed.is_empty() {
        return vec!["SP".to_string()];
    }

    if let Some(lex) = lexicon {
        if let Some(phs) = lex.lookup("en", trimmed) {
            return phs;
        }
        let no_apos = trimmed.replace('\'', "");
        if no_apos != trimmed
            && let Some(phs) = lex.lookup("en", &no_apos)
        {
            return phs;
        }
    }

    if let Some(phs) = lookup_builtin_english(trimmed) {
        return phs.iter().map(|s| (*s).to_string()).collect();
    }
    let no_apos = trimmed.replace('\'', "");
    if no_apos != trimmed
        && let Some(phs) = lookup_builtin_english(&no_apos)
    {
        return phs.iter().map(|s| (*s).to_string()).collect();
    }

    english_fallback_g2p(trimmed)
}

// ---------------------------------------------------------------------------
// Japanese G2P (Kanji lexicon + Katakana -> Hiragana + Romaji)
// ---------------------------------------------------------------------------

/// Common Japanese vocal/lyric Kanji compounds & characters -> Hiragana readings.
fn kanji_to_hiragana(input: &str) -> String {
    const KANJI_MAP: &[(&str, &str)] = &[
        ("星空", "ほしぞら"),
        ("世界", "せかい"),
        ("未来", "みらい"),
        ("記憶", "きおく"),
        ("永遠", "えいえん"),
        ("奇跡", "きせき"),
        ("笑顔", "えがお"),
        ("季節", "きせつ"),
        ("鼓動", "こどう"),
        ("運命", "うんめい"),
        ("希望", "きぼう"),
        ("明日", "あした"),
        ("昨日", "きのう"),
        ("祈り", "いのり"),
        ("願い", "ねがい"),
        ("思い", "おもい"),
        ("想い", "おもい"),
        ("輝き", "かがやき"),
        ("響き", "ひびき"),
        ("星", "ほし"),
        ("夜", "よる"),
        ("光", "ひかり"),
        ("空", "そら"),
        ("夢", "ゆめ"),
        ("愛", "あい"),
        ("心", "こころ"),
        ("風", "かぜ"),
        ("雨", "あめ"),
        ("花", "はな"),
        ("月", "つき"),
        ("海", "うみ"),
        ("涙", "なみだ"),
        ("声", "こえ"),
        ("歌", "うた"),
        ("時", "とき"),
        ("君", "きみ"),
        ("僕", "ぼく"),
        ("私", "わたし"),
        ("今", "いま"),
        ("朝", "あさ"),
        ("夕", "ゆう"),
        ("雪", "ゆき"),
        ("桜", "さくら"),
        ("雲", "くも"),
        ("虹", "にじ"),
        ("翼", "つばさ"),
        ("瞳", "ひとみ"),
        ("手", "て"),
        ("道", "みち"),
        ("旅", "たび"),
        ("闇", "やみ"),
        ("影", "かげ"),
        ("炎", "ほのお"),
        ("蒼", "あお"),
        ("青", "あお"),
        ("白", "しろ"),
        ("黒", "くろ"),
        ("赤", "あか"),
        ("金", "きん"),
        ("銀", "ぎん"),
    ];

    let mut text = input.to_string();
    for &(kanji, reading) in KANJI_MAP {
        if text.contains(kanji) {
            text = text.replace(kanji, reading);
        }
    }
    // Convert Katakana (U+30A1..=U+30F6) to Hiragana
    text.chars()
        .map(|c| {
            let cp = c as u32;
            if (0x30A1..=0x30F6).contains(&cp) {
                char::from_u32(cp - 0x60).unwrap_or(c)
            } else {
                c
            }
        })
        .collect()
}

fn hira_to_phonemes(mora: &str) -> Option<&'static [&'static str]> {
    match mora {
        "あ" => Some(&["ja/a"]),
        "い" => Some(&["ja/i"]),
        "う" => Some(&["ja/u"]),
        "え" => Some(&["ja/e"]),
        "お" | "を" => Some(&["ja/o"]),
        "ん" => Some(&["ja/N"]),
        "か" => Some(&["ja/k", "ja/a"]),
        "き" => Some(&["ja/k", "ja/i"]),
        "く" => Some(&["ja/k", "ja/u"]),
        "け" => Some(&["ja/k", "ja/e"]),
        "こ" => Some(&["ja/k", "ja/o"]),
        "が" => Some(&["ja/g", "ja/a"]),
        "ぎ" => Some(&["ja/g", "ja/i"]),
        "ぐ" => Some(&["ja/g", "ja/u"]),
        "げ" => Some(&["ja/g", "ja/e"]),
        "ご" => Some(&["ja/g", "ja/o"]),
        "さ" => Some(&["ja/s", "ja/a"]),
        "し" => Some(&["ja/sh", "ja/i"]),
        "す" => Some(&["ja/s", "ja/u"]),
        "せ" => Some(&["ja/s", "ja/e"]),
        "そ" => Some(&["ja/s", "ja/o"]),
        "ざ" => Some(&["ja/z", "ja/a"]),
        "じ" | "ぢ" => Some(&["ja/j", "ja/i"]),
        "ず" | "づ" => Some(&["ja/z", "ja/u"]),
        "ぜ" => Some(&["ja/z", "ja/e"]),
        "ぞ" => Some(&["ja/z", "ja/o"]),
        "た" => Some(&["ja/t", "ja/a"]),
        "ち" => Some(&["ja/ch", "ja/i"]),
        "つ" => Some(&["ja/ts", "ja/u"]),
        "て" => Some(&["ja/t", "ja/e"]),
        "と" => Some(&["ja/t", "ja/o"]),
        "だ" => Some(&["ja/d", "ja/a"]),
        "で" => Some(&["ja/d", "ja/e"]),
        "ど" => Some(&["ja/d", "ja/o"]),
        "な" => Some(&["ja/n", "ja/a"]),
        "に" => Some(&["ja/n", "ja/i"]),
        "ぬ" => Some(&["ja/n", "ja/u"]),
        "ね" => Some(&["ja/n", "ja/e"]),
        "の" => Some(&["ja/n", "ja/o"]),
        "は" => Some(&["ja/h", "ja/a"]),
        "ひ" => Some(&["ja/hy", "ja/i"]),
        "ふ" => Some(&["ja/f", "ja/u"]),
        "へ" => Some(&["ja/h", "ja/e"]),
        "ほ" => Some(&["ja/h", "ja/o"]),
        "ば" => Some(&["ja/b", "ja/a"]),
        "び" => Some(&["ja/b", "ja/i"]),
        "ぶ" => Some(&["ja/b", "ja/u"]),
        "べ" => Some(&["ja/b", "ja/e"]),
        "ぼ" => Some(&["ja/b", "ja/o"]),
        "ぱ" => Some(&["ja/p", "ja/a"]),
        "ぴ" => Some(&["ja/p", "ja/i"]),
        "ぷ" => Some(&["ja/p", "ja/u"]),
        "ぺ" => Some(&["ja/p", "ja/e"]),
        "ぽ" => Some(&["ja/p", "ja/o"]),
        "ま" => Some(&["ja/m", "ja/a"]),
        "み" => Some(&["ja/m", "ja/i"]),
        "む" => Some(&["ja/m", "ja/u"]),
        "め" => Some(&["ja/m", "ja/e"]),
        "も" => Some(&["ja/m", "ja/o"]),
        "や" => Some(&["ja/y", "ja/a"]),
        "ゆ" => Some(&["ja/y", "ja/u"]),
        "よ" => Some(&["ja/y", "ja/o"]),
        "ら" => Some(&["ja/r", "ja/a"]),
        "り" => Some(&["ja/r", "ja/i"]),
        "る" => Some(&["ja/r", "ja/u"]),
        "れ" => Some(&["ja/r", "ja/e"]),
        "ろ" => Some(&["ja/r", "ja/o"]),
        "わ" => Some(&["ja/w", "ja/a"]),
        "ゔ" => Some(&["ja/v", "ja/u"]),
        "きゃ" => Some(&["ja/ky", "ja/a"]),
        "きゅ" => Some(&["ja/ky", "ja/u"]),
        "きょ" => Some(&["ja/ky", "ja/o"]),
        "ぎゃ" => Some(&["ja/gy", "ja/a"]),
        "ぎゅ" => Some(&["ja/gy", "ja/u"]),
        "ぎょ" => Some(&["ja/gy", "ja/o"]),
        "しゃ" => Some(&["ja/sh", "ja/a"]),
        "しゅ" => Some(&["ja/sh", "ja/u"]),
        "しぇ" => Some(&["ja/sh", "ja/e"]),
        "しょ" => Some(&["ja/sh", "ja/o"]),
        "じゃ" => Some(&["ja/j", "ja/a"]),
        "じゅ" => Some(&["ja/j", "ja/u"]),
        "じぇ" => Some(&["ja/j", "ja/e"]),
        "じょ" => Some(&["ja/j", "ja/o"]),
        "ちゃ" => Some(&["ja/ch", "ja/a"]),
        "ちゅ" => Some(&["ja/ch", "ja/u"]),
        "ちぇ" => Some(&["ja/ch", "ja/e"]),
        "ちょ" => Some(&["ja/ch", "ja/o"]),
        "にゃ" => Some(&["ja/ny", "ja/a"]),
        "にゅ" => Some(&["ja/ny", "ja/u"]),
        "にょ" => Some(&["ja/ny", "ja/o"]),
        "ひゃ" => Some(&["ja/hy", "ja/a"]),
        "ひゅ" => Some(&["ja/hy", "ja/u"]),
        "ひょ" => Some(&["ja/hy", "ja/o"]),
        "びゃ" => Some(&["ja/by", "ja/a"]),
        "びゅ" => Some(&["ja/by", "ja/u"]),
        "びょ" => Some(&["ja/by", "ja/o"]),
        "ぴゃ" => Some(&["ja/py", "ja/a"]),
        "ぴゅ" => Some(&["ja/py", "ja/u"]),
        "ぴょ" => Some(&["ja/py", "ja/o"]),
        "みゃ" => Some(&["ja/my", "ja/a"]),
        "みゅ" => Some(&["ja/my", "ja/u"]),
        "みょ" => Some(&["ja/my", "ja/o"]),
        "りゃ" => Some(&["ja/r", "ja/y", "ja/a"]),
        "りゅ" => Some(&["ja/r", "ja/y", "ja/u"]),
        "りょ" => Some(&["ja/r", "ja/y", "ja/o"]),
        "ふぁ" => Some(&["ja/f", "ja/a"]),
        "ふぃ" => Some(&["ja/f", "ja/i"]),
        "ふぇ" => Some(&["ja/f", "ja/e"]),
        "ふぉ" => Some(&["ja/f", "ja/o"]),
        "てぃ" => Some(&["ja/ty", "ja/i"]),
        "でぃ" => Some(&["ja/dy", "ja/i"]),
        "っ" => Some(&["cl"]),
        _ => None,
    }
}

fn romaji_to_phonemes(mora: &str) -> Option<&'static [&'static str]> {
    match mora {
        "kya" => Some(&["ja/ky", "ja/a"]),
        "kyu" => Some(&["ja/ky", "ja/u"]),
        "kyo" => Some(&["ja/ky", "ja/o"]),
        "gya" => Some(&["ja/gy", "ja/a"]),
        "gyu" => Some(&["ja/gy", "ja/u"]),
        "gyo" => Some(&["ja/gy", "ja/o"]),
        "sha" => Some(&["ja/sh", "ja/a"]),
        "shi" | "si" => Some(&["ja/sh", "ja/i"]),
        "shu" => Some(&["ja/sh", "ja/u"]),
        "she" => Some(&["ja/sh", "ja/e"]),
        "sho" => Some(&["ja/sh", "ja/o"]),
        "cha" => Some(&["ja/ch", "ja/a"]),
        "chi" | "ti" => Some(&["ja/ch", "ja/i"]),
        "chu" => Some(&["ja/ch", "ja/u"]),
        "che" => Some(&["ja/ch", "ja/e"]),
        "cho" => Some(&["ja/ch", "ja/o"]),
        "tsu" | "tu" => Some(&["ja/ts", "ja/u"]),
        "nya" => Some(&["ja/ny", "ja/a"]),
        "nyu" => Some(&["ja/ny", "ja/u"]),
        "nyo" => Some(&["ja/ny", "ja/o"]),
        "hya" => Some(&["ja/hy", "ja/a"]),
        "hyu" => Some(&["ja/hy", "ja/u"]),
        "hyo" => Some(&["ja/hy", "ja/o"]),
        "bya" => Some(&["ja/by", "ja/a"]),
        "byu" => Some(&["ja/by", "ja/u"]),
        "byo" => Some(&["ja/by", "ja/o"]),
        "pya" => Some(&["ja/py", "ja/a"]),
        "pyu" => Some(&["ja/py", "ja/u"]),
        "pyo" => Some(&["ja/py", "ja/o"]),
        "mya" => Some(&["ja/my", "ja/a"]),
        "myu" => Some(&["ja/my", "ja/u"]),
        "myo" => Some(&["ja/my", "ja/o"]),
        "rya" => Some(&["ja/r", "ja/y", "ja/a"]),
        "ryu" => Some(&["ja/r", "ja/y", "ja/u"]),
        "ryo" => Some(&["ja/r", "ja/y", "ja/o"]),
        "ja" => Some(&["ja/j", "ja/a"]),
        "ji" | "zi" => Some(&["ja/j", "ja/i"]),
        "ju" => Some(&["ja/j", "ja/u"]),
        "je" => Some(&["ja/j", "ja/e"]),
        "jo" => Some(&["ja/j", "ja/o"]),
        "fa" => Some(&["ja/f", "ja/a"]),
        "fi" => Some(&["ja/f", "ja/i"]),
        "fu" | "hu" => Some(&["ja/f", "ja/u"]),
        "fe" => Some(&["ja/f", "ja/e"]),
        "fo" => Some(&["ja/f", "ja/o"]),
        "ka" => Some(&["ja/k", "ja/a"]),
        "ki" => Some(&["ja/k", "ja/i"]),
        "ku" => Some(&["ja/k", "ja/u"]),
        "ke" => Some(&["ja/k", "ja/e"]),
        "ko" => Some(&["ja/k", "ja/o"]),
        "ga" => Some(&["ja/g", "ja/a"]),
        "gi" => Some(&["ja/g", "ja/i"]),
        "gu" => Some(&["ja/g", "ja/u"]),
        "ge" => Some(&["ja/g", "ja/e"]),
        "go" => Some(&["ja/g", "ja/o"]),
        "sa" => Some(&["ja/s", "ja/a"]),
        "su" => Some(&["ja/s", "ja/u"]),
        "se" => Some(&["ja/s", "ja/e"]),
        "so" => Some(&["ja/s", "ja/o"]),
        "za" => Some(&["ja/z", "ja/a"]),
        "zu" | "du" => Some(&["ja/z", "ja/u"]),
        "ze" => Some(&["ja/z", "ja/e"]),
        "zo" => Some(&["ja/z", "ja/o"]),
        "ta" => Some(&["ja/t", "ja/a"]),
        "te" => Some(&["ja/t", "ja/e"]),
        "to" => Some(&["ja/t", "ja/o"]),
        "da" => Some(&["ja/d", "ja/a"]),
        "di" => Some(&["ja/dy", "ja/i"]),
        "de" => Some(&["ja/d", "ja/e"]),
        "do" => Some(&["ja/d", "ja/o"]),
        "na" => Some(&["ja/n", "ja/a"]),
        "ni" => Some(&["ja/n", "ja/i"]),
        "nu" => Some(&["ja/n", "ja/u"]),
        "ne" => Some(&["ja/n", "ja/e"]),
        "no" => Some(&["ja/n", "ja/o"]),
        "ha" => Some(&["ja/h", "ja/a"]),
        "hi" => Some(&["ja/hy", "ja/i"]),
        "he" => Some(&["ja/h", "ja/e"]),
        "ho" => Some(&["ja/h", "ja/o"]),
        "ba" => Some(&["ja/b", "ja/a"]),
        "bi" => Some(&["ja/b", "ja/i"]),
        "bu" => Some(&["ja/b", "ja/u"]),
        "be" => Some(&["ja/b", "ja/e"]),
        "bo" => Some(&["ja/b", "ja/o"]),
        "pa" => Some(&["ja/p", "ja/a"]),
        "pi" => Some(&["ja/p", "ja/i"]),
        "pu" => Some(&["ja/p", "ja/u"]),
        "pe" => Some(&["ja/p", "ja/e"]),
        "po" => Some(&["ja/p", "ja/o"]),
        "ma" => Some(&["ja/m", "ja/a"]),
        "mi" => Some(&["ja/m", "ja/i"]),
        "mu" => Some(&["ja/m", "ja/u"]),
        "me" => Some(&["ja/m", "ja/e"]),
        "mo" => Some(&["ja/m", "ja/o"]),
        "ya" => Some(&["ja/y", "ja/a"]),
        "yu" => Some(&["ja/y", "ja/u"]),
        "yo" => Some(&["ja/y", "ja/o"]),
        "ra" | "la" => Some(&["ja/r", "ja/a"]),
        "ri" | "li" => Some(&["ja/r", "ja/i"]),
        "ru" | "lu" => Some(&["ja/r", "ja/u"]),
        "re" | "le" => Some(&["ja/r", "ja/e"]),
        "ro" | "lo" => Some(&["ja/r", "ja/o"]),
        "wa" => Some(&["ja/w", "ja/a"]),
        "wo" => Some(&["ja/o"]),
        "va" => Some(&["ja/v", "ja/a"]),
        "vi" => Some(&["ja/v", "ja/i"]),
        "vu" => Some(&["ja/v", "ja/u"]),
        "ve" => Some(&["ja/v", "ja/e"]),
        "vo" => Some(&["ja/v", "ja/o"]),
        "a" => Some(&["ja/a"]),
        "i" => Some(&["ja/i"]),
        "u" => Some(&["ja/u"]),
        "e" => Some(&["ja/e"]),
        "o" => Some(&["ja/o"]),
        "n" => Some(&["ja/N"]),
        _ => None,
    }
}

fn contains_cjk_or_kana(text: &str) -> bool {
    text.chars().any(|c| {
        ('\u{3040}'..='\u{30FF}').contains(&c) || ('\u{4E00}'..='\u{9FFF}').contains(&c)
    })
}

/// Phonemize a Japanese word (Hiragana, Katakana, common Kanji, or Romaji) to CHiAKi `ja/*`.
pub fn phonemize_japanese_word(word: &str, lexicon: Option<&VoicebankLexicon>) -> Vec<String> {
    let text = word.trim();
    if text.is_empty() {
        return vec!["SP".to_string()];
    }

    if let Some(lex) = lexicon
        && let Some(phs) = lex.lookup("ja", text)
    {
        return phs;
    }

    if contains_cjk_or_kana(text) {
        let hira = kanji_to_hiragana(text);
        let chars: Vec<char> = hira.chars().collect();
        let mut out: Vec<String> = Vec::new();
        let mut i = 0usize;
        while i < chars.len() {
            if chars[i] == 'ー' && !out.is_empty() {
                i += 1;
                continue;
            }
            if i + 2 <= chars.len() {
                let two: String = chars[i..i + 2].iter().collect();
                if let Some(phs) = hira_to_phonemes(&two) {
                    out.extend(phs.iter().map(|s| (*s).to_string()));
                    i += 2;
                    continue;
                }
            }
            let one: String = std::iter::once(chars[i]).collect();
            if let Some(phs) = hira_to_phonemes(&one) {
                out.extend(phs.iter().map(|s| (*s).to_string()));
            }
            i += 1;
        }
        return if out.is_empty() {
            vec!["ja/a".to_string()]
        } else {
            out
        };
    }

    // Romaji input
    let w: String = text
        .chars()
        .filter(|c| c.is_ascii_alphabetic())
        .map(|c| c.to_ascii_lowercase())
        .collect();
    let bytes = w.as_bytes();
    let n = bytes.len();
    let mut out: Vec<String> = Vec::new();
    let mut i = 0usize;
    while i < n {
        if i + 1 < n
            && bytes[i] == bytes[i + 1]
            && !matches!(bytes[i], b'a' | b'e' | b'i' | b'o' | b'u' | b'n')
        {
            out.push("cl".to_string());
            i += 1;
            continue;
        }
        if i + 3 <= n
            && let Some(phs) = romaji_to_phonemes(&w[i..i + 3])
        {
            out.extend(phs.iter().map(|s| (*s).to_string()));
            i += 3;
            continue;
        }
        if i + 2 <= n
            && let Some(phs) = romaji_to_phonemes(&w[i..i + 2])
        {
            out.extend(phs.iter().map(|s| (*s).to_string()));
            i += 2;
            continue;
        }
        if let Some(phs) = romaji_to_phonemes(&w[i..i + 1]) {
            out.extend(phs.iter().map(|s| (*s).to_string()));
        }
        i += 1;
    }

    if out.is_empty() {
        vec!["ja/a".to_string()]
    } else {
        out
    }
}

/// Split a Japanese Kana/Kanji or Romaji word into singable morae.
pub fn split_japanese_morae(word: &str) -> Vec<String> {
    let text = word.trim();
    if text.is_empty() {
        return Vec::new();
    }
    if contains_cjk_or_kana(text) {
        let hira = kanji_to_hiragana(text);
        let chars: Vec<char> = hira.chars().collect();
        let mut morae = Vec::new();
        let mut i = 0usize;
        while i < chars.len() {
            if i + 2 <= chars.len() {
                let two: String = chars[i..i + 2].iter().collect();
                if hira_to_phonemes(&two).is_some() {
                    morae.push(two);
                    i += 2;
                    continue;
                }
            }
            let one: String = std::iter::once(chars[i]).collect();
            if hira_to_phonemes(&one).is_some() {
                morae.push(one);
            }
            i += 1;
        }
        return if morae.is_empty() {
            vec![text.to_string()]
        } else {
            morae
        };
    }

    let w: String = text
        .chars()
        .filter(|c| c.is_ascii_alphabetic())
        .map(|c| c.to_ascii_lowercase())
        .collect();
    let n = w.len();
    let mut morae = Vec::new();
    let mut i = 0usize;
    while i < n {
        if i + 3 <= n && romaji_to_phonemes(&w[i..i + 3]).is_some() {
            morae.push(w[i..i + 3].to_string());
            i += 3;
        } else if i + 2 <= n && romaji_to_phonemes(&w[i..i + 2]).is_some() {
            morae.push(w[i..i + 2].to_string());
            i += 2;
        } else if romaji_to_phonemes(&w[i..i + 1]).is_some() {
            morae.push(w[i..i + 1].to_string());
            i += 1;
        } else {
            i += 1;
        }
    }
    if morae.is_empty() {
        vec![text.to_string()]
    } else {
        morae
    }
}

// ---------------------------------------------------------------------------
// Turkish G2P (unified de/* + ru/y + en/jh + en/ch + ja/r matching diffsinger_onnx.py)
// ---------------------------------------------------------------------------

/// Turkish-aware lowercasing (`İ -> i`, `I -> ı`).
pub fn turkish_lower(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            'İ' => out.push('i'),
            'I' => out.push('ı'),
            'Ç' => out.push('ç'),
            'Ğ' => out.push('ğ'),
            'Ö' => out.push('ö'),
            'Ş' => out.push('ş'),
            'Ü' => out.push('ü'),
            'Â' => out.push('â'),
            'Î' => out.push('î'),
            'Û' => out.push('û'),
            _ => {
                for lc in ch.to_lowercase() {
                    out.push(lc);
                }
            }
        }
    }
    out
}

fn is_turkish_vowel(c: char) -> bool {
    matches!(
        c,
        'a' | 'e' | 'i' | 'ı' | 'o' | 'ö' | 'u' | 'ü' | 'â' | 'î' | 'û'
    )
}

fn turkish_char_to_phoneme(ch: char) -> Option<&'static str> {
    match ch {
        'a' | 'â' => Some("de/a"),
        'e' => Some("de/e"),
        'i' | 'î' => Some("de/i"),
        'ı' => Some("ru/y"),  // unrounded high central/back /ɨ/~/ɯ/
        'o' => Some("de/o"),
        'ö' => Some("de/oe"), // close-mid front rounded /ø/
        'u' | 'û' => Some("de/u"),
        'ü' => Some("de/ue"), // close front rounded /y/
        'b' => Some("de/b"),
        'c' => Some("en/jh"), // voiced affricate /dʒ/
        'ç' => Some("en/ch"), // voiceless affricate /tʃ/
        'd' => Some("de/d"),
        'f' => Some("de/f"),
        'g' => Some("de/g"),
        'ğ' => None,          // yumuşak g lengthens preceding vowel smoothly
        'h' => Some("de/h"),
        'j' => Some("de/zh"), // /ʒ/
        'k' => Some("de/k"),
        'l' => Some("de/l"),
        'm' => Some("de/m"),
        'n' => Some("de/n"),
        'p' => Some("de/p"),
        'r' => Some("ja/r"),  // clean singing alveolar tap /ɾ/
        's' => Some("de/s"),
        'ş' => Some("de/sh"), // /ʃ/
        't' => Some("de/t"),
        'v' => Some("de/v"),
        'y' => Some("de/j"),  // palatal glide /j/
        'z' => Some("de/z"),
        _ => None,
    }
}

/// Deterministic Turkish `(C)V(C)(C)` syllabifier matching `diffsinger_onnx.py`.
pub fn split_turkish_syllables(word: &str) -> Vec<String> {
    let clean: String = turkish_lower(word)
        .chars()
        .filter(|&c| {
            c.is_ascii_lowercase()
                || matches!(c, 'ç' | 'ğ' | 'ı' | 'ö' | 'ş' | 'ü' | 'â' | 'î' | 'û')
        })
        .collect();
    let chars: Vec<char> = clean.chars().collect();
    if chars.is_empty() {
        return Vec::new();
    }
    let v_idx: Vec<usize> = chars
        .iter()
        .enumerate()
        .filter_map(|(i, &c)| is_turkish_vowel(c).then_some(i))
        .collect();
    if v_idx.len() <= 1 {
        return vec![clean];
    }

    let mut syls = Vec::with_capacity(v_idx.len());
    let mut start = 0usize;
    for k in 0..v_idx.len() - 1 {
        let v1 = v_idx[k];
        let v2 = v_idx[k + 1];
        let between = v2 - v1 - 1;
        let cut = if between == 0 {
            v1 + 1
        } else if between == 1 {
            if chars[v1 + 1] == 'ğ' { v1 + 2 } else { v1 + 1 }
        } else {
            v2 - 1
        };
        let s: String = chars[start..cut].iter().collect();
        if !s.is_empty() {
            syls.push(s);
        }
        start = cut;
    }
    let tail: String = chars[start..].iter().collect();
    if !tail.is_empty() {
        syls.push(tail);
    }
    syls
}

/// Phonemize a Turkish word onto CHiAKi's unified phoneme table.
pub fn phonemize_turkish_word(word: &str) -> Vec<String> {
    let w = turkish_lower(word.trim());
    let mut out = Vec::new();
    for ch in w.chars() {
        if let Some(ph) = turkish_char_to_phoneme(ch) {
            out.push(ph.to_string());
        }
    }
    if out.is_empty() {
        return vec!["de/a".to_string()];
    }
    if !out.iter().any(|p| is_vowel_phoneme(p, None)) {
        out.push("de/eh".to_string());
    }
    out
}

/// Unified multilingual lyric phonemizer (`"auto"`, `"en"`, `"ja"`, `"tr"`).
pub fn phonemize_lyric(
    word: &str,
    language: &str,
    lexicon: Option<&VoicebankLexicon>,
) -> Vec<String> {
    let w = word.trim();
    if w.is_empty() || matches!(w, "-" | "R" | "SP" | "sp" | "sil" | ".sil") {
        return vec!["SP".to_string()];
    }
    if matches!(w, "AP" | "ap" | "br" | ".br") {
        return vec!["AP".to_string()];
    }
    let lang_norm = language.trim().to_ascii_lowercase();
    let lang = if lang_norm.is_empty() || lang_norm == "auto" {
        detect_language(w)
    } else {
        lang_norm.as_str()
    };

    match lang {
        "ja" | "jp" | "japanese" => phonemize_japanese_word(w, lexicon),
        "tr" | "turkish" => phonemize_turkish_word(w),
        _ => phonemize_english_word(w, lexicon),
    }
}

/// Split lyrics into natural singable syllables (1 syllable per note) for EN / JA / TR.
pub fn split_text_to_singable_syllables(text: &str, language: &str) -> Vec<String> {
    let lang_norm = language.trim().to_ascii_lowercase();
    let lang = if lang_norm.is_empty() || lang_norm == "auto" {
        detect_language(text)
    } else {
        lang_norm.as_str()
    };

    let mut out = Vec::new();
    for tok in text.split_whitespace() {
        if matches!(tok, "-" | "R" | "SP" | "AP" | "br") {
            out.push(tok.to_string());
            continue;
        }
        if tok.contains('-') && tok.len() > 1 {
            for part in tok.split('-').filter(|p| !p.is_empty()) {
                out.push(part.to_string());
            }
            continue;
        }
        match lang {
            "tr" | "turkish" => {
                let syls = split_turkish_syllables(tok);
                if syls.is_empty() {
                    out.push(tok.to_string());
                } else {
                    out.extend(syls);
                }
            }
            "ja" | "jp" | "japanese" => {
                let morae = split_japanese_morae(tok);
                if morae.is_empty() {
                    out.push(tok.to_string());
                } else {
                    out.extend(morae);
                }
            }
            _ => out.push(tok.to_string()),
        }
    }
    out
}

/// Split a flat phoneme sequence into vowel-centered syllable groups matching OpenUtau's convention.
pub fn split_phonemes_into_word_groups(
    phonemes: &[String],
    exact_vowels: Option<&HashSet<String>>,
) -> Vec<Vec<String>> {
    let vowel_indices: Vec<usize> = phonemes
        .iter()
        .enumerate()
        .filter_map(|(i, ph)| is_vowel_phoneme(ph, exact_vowels).then_some(i))
        .collect();
    if vowel_indices.is_empty() {
        return if phonemes.is_empty() {
            Vec::new()
        } else {
            vec![phonemes.to_vec()]
        };
    }
    if vowel_indices.len() == 1 {
        return vec![phonemes.to_vec()];
    }

    let mut groups = Vec::with_capacity(vowel_indices.len());
    let mut start = 0usize;
    for (idx_pos, &v_idx) in vowel_indices.iter().enumerate() {
        if idx_pos == vowel_indices.len() - 1 {
            groups.push(phonemes[start..].to_vec());
        } else {
            let next_v = vowel_indices[idx_pos + 1];
            let between = next_v - v_idx - 1;
            let split_at = v_idx + 1 + usize::from(between >= 2);
            groups.push(phonemes[start..split_at].to_vec());
            start = split_at;
        }
    }
    groups
}

/// Compute OpenUtau's exact vowel-anchored `word_div` partition for a flat token list
/// starting with head `"SP"` and ending with tail `"SP"`.
pub fn build_vowel_anchored_word_div(
    tokens: &[String],
    exact_vowels: Option<&HashSet<String>>,
) -> Vec<i64> {
    let n_tokens = tokens.len();
    if n_tokens < 2 {
        return vec![n_tokens as i64];
    }

    let mut real_vowel_ids: Vec<usize> = (1..n_tokens - 1)
        .filter(|&i| is_vowel_phoneme(&tokens[i], exact_vowels))
        .collect();
    if real_vowel_ids.is_empty() {
        real_vowel_ids.push((n_tokens - 2).max(1));
    }

    let tail_idx = n_tokens - 1;
    let mut word_div = Vec::with_capacity(real_vowel_ids.len() + 2);
    word_div.push(real_vowel_ids[0] as i64);
    for k in 0..real_vowel_ids.len() - 1 {
        word_div.push((real_vowel_ids[k + 1] - real_vowel_ids[k]) as i64);
    }
    word_div.push((tail_idx - real_vowel_ids[real_vowel_ids.len() - 1]) as i64);
    word_div.push(1);
    word_div
}
