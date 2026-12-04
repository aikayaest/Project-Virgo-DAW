//! Multi-voicebank discovery, OpenUtau DiffSinger YAML config parsing, and metadata loading.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};

use crate::VocalError;

/// Pitch-shifting augmentation range in `dsconfig.yaml`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct RandomPitchShifting {
    #[serde(default)]
    pub range: Vec<f64>,
}

/// Augmentation section of `dsconfig.yaml`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AugmentationArgs {
    #[serde(default)]
    pub random_pitch_shifting: Option<RandomPitchShifting>,
}

/// OpenUtau DiffSinger `dsconfig.yaml` schema (shared by root, `dsdur/`, `dspitch/`, `dsvariance/`).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct DsConfig {
    pub acoustic: Option<String>,
    pub dur: Option<String>,
    pub pitch: Option<String>,
    pub variance: Option<String>,
    pub linguistic: Option<String>,
    pub phonemes: Option<String>,
    pub languages: Option<String>,
    pub vocoder: Option<String>,
    pub hidden_size: Option<usize>,
    pub max_depth: Option<f32>,
    pub sample_rate: Option<u32>,
    pub hop_size: Option<usize>,
    pub win_size: Option<usize>,
    pub fft_size: Option<usize>,
    pub num_mel_bins: Option<usize>,
    pub mel_fmin: Option<f64>,
    pub mel_fmax: Option<f64>,
    pub mel_base: Option<String>,
    pub mel_scale: Option<String>,
    pub fmin: Option<f64>,
    pub fmax: Option<f64>,
    pub augmentation_args: Option<AugmentationArgs>,
    pub use_lang_id: Option<bool>,
    pub use_key_shift_embed: Option<bool>,
    pub use_speed_embed: Option<bool>,
    pub use_energy_embed: Option<bool>,
    pub use_breathiness_embed: Option<bool>,
    pub use_voicing_embed: Option<bool>,
    pub use_tension_embed: Option<bool>,
    pub use_continuous_acceleration: Option<bool>,
    pub use_variable_depth: Option<bool>,
    pub predict_dur: Option<bool>,
    pub use_expr: Option<bool>,
    pub use_note_rest: Option<bool>,
    pub predict_energy: Option<bool>,
    pub predict_breathiness: Option<bool>,
    pub predict_voicing: Option<bool>,
    pub predict_tension: Option<bool>,
    pub num_lang: Option<usize>,
    pub speakers: Vec<String>,
    pub dictionaries: BTreeMap<String, String>,
}

impl DsConfig {
    /// Extract `key_shift_range` (default `(-5.0, 5.0)`).
    pub fn key_shift_range(&self) -> (f64, f64) {
        if let Some(aug) = &self.augmentation_args
            && let Some(rps) = &aug.random_pitch_shifting
            && rps.range.len() >= 2
        {
            return (rps.range[0], rps.range[1]);
        }
        (-5.0, 5.0)
    }
}

/// Vocoder YAML configuration (`dsvocoder/vocoder.yaml`).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct VocoderConfig {
    pub name: Option<String>,
    pub model: Option<String>,
    pub sample_rate: Option<u32>,
    pub hop_size: Option<usize>,
    pub win_size: Option<usize>,
    pub fft_size: Option<usize>,
    pub num_mel_bins: Option<usize>,
    pub mel_fmin: Option<f64>,
    pub mel_fmax: Option<f64>,
    pub mel_base: Option<String>,
    pub mel_scale: Option<String>,
    pub pitch_controllable: Option<bool>,
}

/// OpenUtau `character.yaml` subbank descriptor.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct CharacterSubbank {
    pub color: Option<String>,
    pub suffix: Option<String>,
}

/// Parsed OpenUtau `character.yaml` / `character.txt` metadata.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct CharacterMeta {
    pub name: Option<String>,
    pub image: Option<String>,
    pub portrait: Option<String>,
    pub portrait_opacity: Option<f64>,
    pub default_phonemizer: Option<String>,
    pub singer_type: Option<String>,
    pub subbanks: Vec<CharacterSubbank>,
}

/// Resolved ONNX model file paths for a voicebank.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoicebankModels {
    pub linguistic_dur: Option<PathBuf>,
    pub dur: Option<PathBuf>,
    pub linguistic_pitch: Option<PathBuf>,
    pub pitch: Option<PathBuf>,
    pub linguistic_variance: Option<PathBuf>,
    pub variance: Option<PathBuf>,
    pub acoustic: PathBuf,
    pub vocoder: PathBuf,
}

/// Public summary of a discovered DiffSinger voicebank.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoicebankInfo {
    /// Directory slug identifier (e.g. `"Chiaki"`).
    pub id: String,
    /// Human-readable display name from `character.yaml` / `character.txt`.
    pub name: String,
    /// Absolute root directory containing `dsconfig.yaml`.
    pub root_dir: PathBuf,
    /// Supported ISO/OpenUtau language codes from `files/languages.json`.
    pub languages: Vec<String>,
    /// Available speaker/color embedding names discovered in config & `embeds/*.emb`.
    pub speakers: Vec<String>,
    /// Optional icon image path (`icon.png`).
    pub icon_path: Option<PathBuf>,
    /// Optional portrait image path (`portrait.png`).
    pub portrait_path: Option<PathBuf>,
    /// Native sample rate in Hz (e.g. `44100`).
    pub sample_rate: u32,
    /// Frame hop size in samples (e.g. `512`).
    pub hop_size: usize,
    /// True when the essential acoustic + vocoder ONNX models are present on disk.
    pub valid: bool,
    pub has_dur: bool,
    pub has_pitch: bool,
    pub has_variance: bool,
    pub has_acoustic: bool,
    pub has_vocoder: bool,
}

/// Full loaded voicebank metadata, phoneme/language ID tables, vowel symbols, and speaker embed.
#[derive(Debug, Clone)]
pub struct LoadedVoicebankMeta {
    pub info: VoicebankInfo,
    pub config: DsConfig,
    pub dur_config: Option<DsConfig>,
    pub pitch_config: Option<DsConfig>,
    pub variance_config: Option<DsConfig>,
    pub vocoder_config: Option<VocoderConfig>,
    pub models: VoicebankModels,
    pub phoneme_to_id: HashMap<String, i64>,
    pub variance_phoneme_to_id: HashMap<String, i64>,
    pub lang_to_id: HashMap<String, i64>,
    pub vowel_symbols: HashSet<String>,
    pub spk_embed: Vec<f32>,
    pub signature: String,
}

impl LoadedVoicebankMeta {
    /// Look up acoustic token ID for a phoneme, falling back to `SP` (or `2`).
    pub fn token_id(&self, ph: &str) -> i64 {
        if let Some(&id) = self.phoneme_to_id.get(ph) {
            return id;
        }
        self.phoneme_to_id.get("SP").copied().unwrap_or(2)
    }

    /// Look up variance/dur/pitch token ID for a phoneme.
    pub fn variance_token_id(&self, ph: &str) -> i64 {
        if let Some(&id) = self.variance_phoneme_to_id.get(ph) {
            return id;
        }
        self.token_id(ph)
    }

    /// Look up OpenUtau language ID for a prefixed phoneme (`"en/aa"` -> `"en"`).
    pub fn lang_id(&self, ph: &str) -> i64 {
        let Some((prefix, _)) = ph.split_once('/') else {
            return 0;
        };
        if prefix.is_empty() {
            return 0;
        }
        self.lang_to_id.get(prefix).copied().unwrap_or(0)
    }

    /// Sample rate in Hz (default `44100`).
    pub fn sample_rate(&self) -> u32 {
        self.vocoder_config
            .as_ref()
            .and_then(|v| v.sample_rate)
            .or(self.config.sample_rate)
            .unwrap_or(44100)
    }

    /// Hop size in samples (default `512`).
    pub fn hop_size(&self) -> usize {
        self.vocoder_config
            .as_ref()
            .and_then(|v| v.hop_size)
            .or(self.config.hop_size)
            .unwrap_or(512)
    }

    /// Acoustic diffusion `max_depth` (default `0.3`).
    pub fn max_depth(&self) -> f32 {
        self.config.max_depth.unwrap_or(0.3)
    }

    /// Acoustic pitch shift range `(low, high)` for gender/formant normalization.
    pub fn key_shift_range(&self) -> (f64, f64) {
        self.config.key_shift_range()
    }
}

/// Parse a YAML file into `DsConfig`.
pub fn parse_dsconfig(path: &Path) -> Result<DsConfig, VocalError> {
    let raw = std::fs::read_to_string(path).map_err(|e| VocalError::InvalidConfig {
        path: path.to_path_buf(),
        reason: e.to_string(),
    })?;
    serde_yaml_ng::from_str::<DsConfig>(&raw).map_err(|e| VocalError::InvalidConfig {
        path: path.to_path_buf(),
        reason: e.to_string(),
    })
}

/// Parse a YAML file into `VocoderConfig`.
pub fn parse_vocoder_config(path: &Path) -> Result<VocoderConfig, VocalError> {
    let raw = std::fs::read_to_string(path).map_err(|e| VocalError::InvalidConfig {
        path: path.to_path_buf(),
        reason: e.to_string(),
    })?;
    serde_yaml_ng::from_str::<VocoderConfig>(&raw).map_err(|e| VocalError::InvalidConfig {
        path: path.to_path_buf(),
        reason: e.to_string(),
    })
}

/// Parse `character.yaml` and/or legacy UTAU `character.txt` (`key=value`).
pub fn parse_character_meta(root: &Path) -> CharacterMeta {
    let mut meta = CharacterMeta::default();

    let txt_path = root.join("character.txt");
    if let Ok(raw) = std::fs::read_to_string(&txt_path) {
        for line in raw.lines() {
            let trimmed = line.trim();
            if let Some((k, v)) = trimmed.split_once('=') {
                let key = k.trim().to_ascii_lowercase();
                let val = v.trim();
                if val.is_empty() {
                    continue;
                }
                match key.as_str() {
                    "name" => meta.name = Some(val.to_string()),
                    "image" => meta.image = Some(val.to_string()),
                    "portrait" => meta.portrait = Some(val.to_string()),
                    _ => {}
                }
            }
        }
    }

    let yaml_path = root.join("character.yaml");
    if let Ok(raw) = std::fs::read_to_string(&yaml_path)
        && let Ok(parsed) = serde_yaml_ng::from_str::<CharacterMeta>(&raw)
    {
        if parsed.name.is_some() {
            meta.name = parsed.name;
        }
        if parsed.image.is_some() {
            meta.image = parsed.image;
        }
        if parsed.portrait.is_some() {
            meta.portrait = parsed.portrait;
        }
        if parsed.portrait_opacity.is_some() {
            meta.portrait_opacity = parsed.portrait_opacity;
        }
        if parsed.default_phonemizer.is_some() {
            meta.default_phonemizer = parsed.default_phonemizer;
        }
        if parsed.singer_type.is_some() {
            meta.singer_type = parsed.singer_type;
        }
        if !parsed.subbanks.is_empty() {
            meta.subbanks = parsed.subbanks;
        }
    }

    meta
}

#[derive(Debug, Deserialize)]
struct DsDictSymbolsOnly {
    #[serde(default)]
    symbols: Vec<DsDictSymbol>,
}

#[derive(Debug, Deserialize)]
struct DsDictSymbol {
    symbol: Option<String>,
    #[serde(rename = "type")]
    kind: Option<String>,
}

fn load_vowel_symbols(root: &Path) -> HashSet<String> {
    let candidates = [
        root.join("dspitch").join("dsdict.yaml"),
        root.join("dsvariance").join("dsdict.yaml"),
        root.join("dsdur").join("dsdict.yaml"),
        root.join("dsdict.yaml"),
    ];
    for cand in &candidates {
        if let Ok(raw) = std::fs::read_to_string(cand)
            && let Ok(parsed) = serde_yaml_ng::from_str::<DsDictSymbolsOnly>(&raw)
        {
            let mut vowels: HashSet<String> = parsed
                .symbols
                .into_iter()
                .filter(|s| s.kind.as_deref() == Some("vowel"))
                .filter_map(|s| s.symbol)
                .collect();
            if !vowels.is_empty() {
                vowels.insert("SP".to_string());
                vowels.insert("AP".to_string());
                return vowels;
            }
        }
    }
    HashSet::new()
}

fn resolve_rel_path(base_dir: &Path, rel: &str) -> PathBuf {
    let p = base_dir.join(rel);
    p.canonicalize().unwrap_or(p)
}

fn resolve_vocoder_onnx(
    root: &Path,
    cfg: &DsConfig,
) -> (Option<VocoderConfig>, Option<PathBuf>) {
    let voc_rel = cfg.vocoder.as_deref().unwrap_or("dsvocoder");
    let voc_dir = root.join(voc_rel);
    if voc_dir.is_file() && voc_dir.extension().and_then(|s| s.to_str()) == Some("onnx") {
        return (None, Some(voc_dir));
    }
    let voc_yaml = voc_dir.join("vocoder.yaml");
    if voc_yaml.is_file()
        && let Ok(vcfg) = parse_vocoder_config(&voc_yaml)
    {
        if let Some(ref model_name) = vcfg.model {
            let candidate = voc_dir.join(model_name);
            if candidate.is_file() {
                return (Some(vcfg), Some(candidate.canonicalize().unwrap_or(candidate)));
            }
        }
        // Fallback: first .onnx in voc_dir
        if let Some(found) = first_onnx_in_dir(&voc_dir) {
            return (Some(vcfg), Some(found));
        }
        return (Some(vcfg), None);
    }
    (None, first_onnx_in_dir(&voc_dir))
}

fn first_onnx_in_dir(dir: &Path) -> Option<PathBuf> {
    let entries = std::fs::read_dir(dir).ok()?;
    let mut onnx_files: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| {
            p.is_file()
                && p.extension()
                    .and_then(|ext| ext.to_str())
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("onnx"))
        })
        .collect();
    onnx_files.sort();
    onnx_files
        .into_iter()
        .next()
        .map(|p| p.canonicalize().unwrap_or(p))
}

fn discover_speakers(root: &Path, cfg: &DsConfig) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    for spk in &cfg.speakers {
        let trimmed = spk.trim();
        if !trimmed.is_empty() && seen.insert(trimmed.to_string()) {
            out.push(trimmed.to_string());
        }
    }

    let embeds_dir = root.join("embeds");
    if let Ok(entries) = std::fs::read_dir(&embeds_dir) {
        let mut emb_names: Vec<String> = entries
            .filter_map(Result::ok)
            .map(|e| e.path())
            .filter(|p| {
                p.is_file()
                    && p.extension()
                        .and_then(|s| s.to_str())
                        .is_some_and(|ext| ext.eq_ignore_ascii_case("emb"))
            })
            .filter_map(|p| p.file_stem().and_then(|s| s.to_str()).map(|s| format!("embeds/{s}")))
            .collect();
        emb_names.sort();
        for name in emb_names {
            if seen.insert(name.clone()) {
                out.push(name);
            }
        }
    }

    out
}

fn load_speaker_embed(root: &Path, speakers: &[String], hidden_size: usize) -> Vec<f32> {
    for spk in speakers {
        let direct = root.join(format!("{spk}.emb"));
        let candidate = if direct.is_file() {
            Some(direct)
        } else {
            let exact = root.join(spk);
            if exact.is_file() { Some(exact) } else { None }
        };
        if let Some(path) = candidate
            && let Ok(bytes) = std::fs::read(&path)
            && bytes.len() >= 4
            && bytes.len().is_multiple_of(4)
        {
            let floats: Vec<f32> = bytes
                .as_chunks::<4>()
                .0
                .iter()
                .map(|&b| f32::from_le_bytes(b))
                .collect();
            if !floats.is_empty() {
                return floats;
            }
        }
    }
    vec![0.0_f32; hidden_size.max(256)]
}

fn compute_voicebank_signature(root: &Path) -> String {
    let dir_name = root
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("voicebank");
    let cfg_path = root.join("dsconfig.yaml");
    if let Ok(meta) = std::fs::metadata(&cfg_path) {
        let size = meta.len();
        let mtime_ns = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_nanos());
        format!("{dir_name}:{size}:{mtime_ns}")
    } else {
        dir_name.to_string()
    }
}

/// Load voicebank metadata with an in-memory signature-validated cache so repeated
/// synthesis / cache-hit lookups avoid re-parsing YAML/JSON dictionaries (~0.05 ms).
pub fn load_voicebank_meta_cached(root_dir: &Path) -> Result<Arc<LoadedVoicebankMeta>, VocalError> {
    static META_CACHE: OnceLock<Mutex<HashMap<PathBuf, Arc<LoadedVoicebankMeta>>>> =
        OnceLock::new();
    let cache_lock = META_CACHE.get_or_init(|| Mutex::new(HashMap::new()));

    let root = if root_dir.join("dsconfig.yaml").is_file() {
        root_dir.to_path_buf()
    } else if let Some(name) = root_dir.file_name()
        && root_dir.join(name).join("dsconfig.yaml").is_file()
    {
        root_dir.join(name)
    } else {
        return Err(VocalError::VoicebankNotFound {
            path: root_dir.to_path_buf(),
            reason: "dsconfig.yaml not found".to_string(),
        });
    };
    let sig = compute_voicebank_signature(&root);

    if let Ok(guard) = cache_lock.lock()
        && let Some(cached) = guard.get(&root)
        && cached.signature == sig
    {
        return Ok(Arc::clone(cached));
    }

    let loaded = Arc::new(load_voicebank_meta(&root)?);
    if let Ok(mut guard) = cache_lock.lock() {
        guard.insert(root, Arc::clone(&loaded));
    }
    Ok(loaded)
}

/// Inspect a single voicebank directory (containing `dsconfig.yaml`) and return its `VoicebankInfo`.
pub fn inspect_voicebank(root_dir: &Path) -> Result<VoicebankInfo, VocalError> {
    let loaded = load_voicebank_meta(root_dir)?;
    Ok(loaded.info)
}

/// Load complete metadata, configs, phoneme/language ID maps, vowels, and speaker embed for a voicebank.
pub fn load_voicebank_meta(root_dir: &Path) -> Result<LoadedVoicebankMeta, VocalError> {
    let root = if root_dir.join("dsconfig.yaml").is_file() {
        root_dir.to_path_buf()
    } else if let Some(name) = root_dir.file_name()
        && root_dir.join(name).join("dsconfig.yaml").is_file()
    {
        root_dir.join(name)
    } else {
        return Err(VocalError::VoicebankNotFound {
            path: root_dir.to_path_buf(),
            reason: "dsconfig.yaml not found".to_string(),
        });
    };
    let root = root.canonicalize().unwrap_or(root);
    let cfg_path = root.join("dsconfig.yaml");
    let config = parse_dsconfig(&cfg_path)?;

    let char_meta = parse_character_meta(&root);
    let dir_slug = root
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("voicebank")
        .to_string();
    let display_name = char_meta
        .name
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| dir_slug.clone());

    // Phonemes & Languages JSON
    let mut phoneme_to_id: HashMap<String, i64> = HashMap::new();
    if let Some(ref ph_rel) = config.phonemes {
        let ph_path = root.join(ph_rel);
        if ph_path.is_file() {
            let raw = std::fs::read_to_string(&ph_path)?;
            phoneme_to_id =
                serde_json::from_str(&raw).map_err(|e| VocalError::InvalidConfig {
                    path: ph_path,
                    reason: e.to_string(),
                })?;
        }
    }

    let mut lang_to_id: HashMap<String, i64> = HashMap::new();
    if let Some(ref lang_rel) = config.languages {
        let lang_path = root.join(lang_rel);
        if lang_path.is_file() {
            let raw = std::fs::read_to_string(&lang_path)?;
            lang_to_id = serde_json::from_str(&raw).map_err(|e| VocalError::InvalidConfig {
                path: lang_path,
                reason: e.to_string(),
            })?;
        }
    }

    // Subfolder configs (OpenUtau layout: dsdur/, dspitch/, dsvariance/) + top-level fallbacks
    let dur_cfg_path = root.join("dsdur").join("dsconfig.yaml");
    let dur_config = if dur_cfg_path.is_file() {
        Some(parse_dsconfig(&dur_cfg_path)?)
    } else {
        None
    };

    let pitch_cfg_path = root.join("dspitch").join("dsconfig.yaml");
    let pitch_config = if pitch_cfg_path.is_file() {
        Some(parse_dsconfig(&pitch_cfg_path)?)
    } else {
        None
    };

    let var_cfg_path = root.join("dsvariance").join("dsconfig.yaml");
    let variance_config = if var_cfg_path.is_file() {
        Some(parse_dsconfig(&var_cfg_path)?)
    } else {
        None
    };

    // Variance phonemes map (falls back to acoustic phonemes map)
    let mut variance_phoneme_to_id = phoneme_to_id.clone();
    for (sub_dir, sub_cfg) in [
        (root.join("dsdur"), dur_config.as_ref()),
        (root.join("dspitch"), pitch_config.as_ref()),
        (root.join("dsvariance"), variance_config.as_ref()),
    ] {
        if let Some(sc) = sub_cfg
            && let Some(ref ph_rel) = sc.phonemes
        {
            let p = sub_dir.join(ph_rel);
            if p.is_file()
                && let Ok(raw) = std::fs::read_to_string(&p)
                && let Ok(map) = serde_json::from_str::<HashMap<String, i64>>(&raw)
                && !map.is_empty()
            {
                variance_phoneme_to_id = map;
                break;
            }
        }
    }

    let linguistic_dur = dur_config
        .as_ref()
        .and_then(|c| c.linguistic.as_deref())
        .map(|rel| resolve_rel_path(&root.join("dsdur"), rel))
        .filter(|p| p.is_file());
    let dur_model = dur_config
        .as_ref()
        .and_then(|c| c.dur.as_deref())
        .map(|rel| resolve_rel_path(&root.join("dsdur"), rel))
        .or_else(|| {
            config
                .dur
                .as_deref()
                .map(|rel| resolve_rel_path(&root, rel))
        })
        .filter(|p| p.is_file());

    let linguistic_pitch = pitch_config
        .as_ref()
        .and_then(|c| c.linguistic.as_deref())
        .map(|rel| resolve_rel_path(&root.join("dspitch"), rel))
        .filter(|p| p.is_file());
    let pitch_model = pitch_config
        .as_ref()
        .and_then(|c| c.pitch.as_deref())
        .map(|rel| resolve_rel_path(&root.join("dspitch"), rel))
        .or_else(|| {
            config
                .pitch
                .as_deref()
                .map(|rel| resolve_rel_path(&root, rel))
        })
        .filter(|p| p.is_file());

    let linguistic_variance = variance_config
        .as_ref()
        .and_then(|c| c.linguistic.as_deref())
        .map(|rel| resolve_rel_path(&root.join("dsvariance"), rel))
        .filter(|p| p.is_file());
    let variance_model = variance_config
        .as_ref()
        .and_then(|c| c.variance.as_deref())
        .map(|rel| resolve_rel_path(&root.join("dsvariance"), rel))
        .or_else(|| {
            config
                .variance
                .as_deref()
                .map(|rel| resolve_rel_path(&root, rel))
        })
        .filter(|p| p.is_file());

    let acoustic_path = config
        .acoustic
        .as_deref()
        .map(|rel| resolve_rel_path(&root, rel))
        .unwrap_or_else(|| root.join("files").join("acoustic.onnx"));
    let has_acoustic = acoustic_path.is_file();

    let (vocoder_config, vocoder_opt) = resolve_vocoder_onnx(&root, &config);
    let has_vocoder = vocoder_opt.as_ref().is_some_and(|p| p.is_file());
    let vocoder_path = vocoder_opt.unwrap_or_else(|| root.join("dsvocoder").join("vocoder.onnx"));

    let models = VoicebankModels {
        linguistic_dur,
        dur: dur_model,
        linguistic_pitch,
        pitch: pitch_model,
        linguistic_variance,
        variance: variance_model,
        acoustic: acoustic_path,
        vocoder: vocoder_path,
    };

    let speakers = discover_speakers(&root, &config);
    let spk_embed = load_speaker_embed(&root, &speakers, config.hidden_size.unwrap_or(384));
    let vowel_symbols = load_vowel_symbols(&root);

    let mut languages: Vec<String> = lang_to_id.keys().cloned().collect();
    languages.sort();

    let icon_path = char_meta
        .image
        .as_deref()
        .map(|rel| root.join(rel))
        .filter(|p| p.is_file())
        .or_else(|| {
            let p = root.join("icon.png");
            p.is_file().then_some(p)
        });
    let portrait_path = char_meta
        .portrait
        .as_deref()
        .map(|rel| root.join(rel))
        .filter(|p| p.is_file())
        .or_else(|| {
            let p = root.join("portrait.png");
            p.is_file().then_some(p)
        });

    let sample_rate = vocoder_config
        .as_ref()
        .and_then(|v| v.sample_rate)
        .or(config.sample_rate)
        .unwrap_or(44100);
    let hop_size = vocoder_config
        .as_ref()
        .and_then(|v| v.hop_size)
        .or(config.hop_size)
        .unwrap_or(512);

    let has_dur = models.linguistic_dur.is_some() && models.dur.is_some();
    let has_pitch = models.linguistic_pitch.is_some() && models.pitch.is_some();
    let has_variance = models.linguistic_variance.is_some() && models.variance.is_some();
    let valid = has_acoustic && has_vocoder && !phoneme_to_id.is_empty();

    let info = VoicebankInfo {
        id: dir_slug,
        name: display_name,
        root_dir: root.clone(),
        languages,
        speakers,
        icon_path,
        portrait_path,
        sample_rate,
        hop_size,
        valid,
        has_dur,
        has_pitch,
        has_variance,
        has_acoustic,
        has_vocoder,
    };

    let signature = compute_voicebank_signature(&root);

    Ok(LoadedVoicebankMeta {
        info,
        config,
        dur_config,
        pitch_config,
        variance_config,
        vocoder_config,
        models,
        phoneme_to_id,
        variance_phoneme_to_id,
        lang_to_id,
        vowel_symbols,
        spk_embed,
        signature,
    })
}

/// Scan `<assets_dir>/voicebanks/*` (or `<assets_dir>/*` if it already is `voicebanks/`)
/// for DiffSinger voicebanks, skipping `.phrase_cache` and hidden folders.
pub fn list_voicebanks(assets_dir: &Path) -> Vec<VoicebankInfo> {
    let vb_root = if assets_dir.join("voicebanks").is_dir() {
        assets_dir.join("voicebanks")
    } else {
        assets_dir.to_path_buf()
    };

    let Ok(entries) = std::fs::read_dir(&vb_root) else {
        return Vec::new();
    };

    let mut found = Vec::new();
    for entry in entries.filter_map(Result::ok) {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if name.starts_with('.') || name.eq_ignore_ascii_case(".phrase_cache") {
            continue;
        }
        if let Ok(info) = inspect_voicebank(&path) {
            found.push(info);
        }
    }

    found.sort_by_key(|a| a.id.to_lowercase());
    found
}

/// Resolve a voicebank root directory by optional name, env var `VIRGO_DIFFSINGER_VOICEBANK`,
/// workspace `assets/voicebanks/`, or installed CHiAKi fallback path.
pub fn resolve_voicebank_dir(
    assets_dir: Option<&Path>,
    voicebank_name: Option<&str>,
) -> Option<PathBuf> {
    let requested = voicebank_name.map(str::trim).filter(|s| !s.is_empty());

    // 1. Direct path check if caller passed an explicit directory path as voicebank_name
    if let Some(req) = requested {
        let direct = Path::new(req);
        if direct.join("dsconfig.yaml").is_file() {
            return Some(direct.to_path_buf());
        }
        // Fast O(1) direct folder match under assets/voicebanks/<req>
        if let Some(assets) = assets_dir {
            let vb_root = if assets.join("voicebanks").is_dir() {
                assets.join("voicebanks")
            } else {
                assets.to_path_buf()
            };
            let fast_cand = vb_root.join(req);
            if fast_cand.join("dsconfig.yaml").is_file() {
                return Some(fast_cand);
            }
        }
    }

    // 2. Search within assets_dir (matching requested name or first valid)
    if let Some(assets) = assets_dir {
        let vbs = list_voicebanks(assets);
        if let Some(req) = requested {
            let req_l = req.to_lowercase();
            if let Some(vb) = vbs.iter().find(|v| {
                v.id.to_lowercase() == req_l
                    || v.name.to_lowercase() == req_l
                    || v.name.to_lowercase().contains(&req_l)
            }) {
                return Some(vb.root_dir.clone());
            }
        } else if let Some(vb) = vbs.iter().find(|v| v.valid) {
            return Some(vb.root_dir.clone());
        }
    }

    // 3. Explicit environment override
    if let Ok(env_dir) = std::env::var("VIRGO_DIFFSINGER_VOICEBANK") {
        let trimmed = env_dir.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.join("dsconfig.yaml").is_file() {
                if let Some(req) = requested {
                    let req_l = req.to_lowercase();
                    let matches = p
                        .file_name()
                        .and_then(|s| s.to_str())
                        .is_some_and(|n| n.to_lowercase().contains(&req_l));
                    if matches {
                        return Some(p);
                    }
                } else {
                    return Some(p);
                }
            }
        }
    }

    // 4. Default installed CHiAKi locations
    let default_assets_dirs = [
        PathBuf::from("assets"),
        PathBuf::from(r"C:\Users\aikay\Documents\Virgo DAW\assets"),
    ];
    for candidate_assets in &default_assets_dirs {
        let vbs = list_voicebanks(candidate_assets);
        if let Some(req) = requested {
            let req_l = req.to_lowercase();
            if let Some(vb) = vbs.iter().find(|v| {
                v.id.to_lowercase() == req_l
                    || v.name.to_lowercase() == req_l
                    || v.name.to_lowercase().contains(&req_l)
            }) {
                return Some(vb.root_dir.clone());
            }
        } else if let Some(vb) = vbs.iter().find(|v| v.valid) {
            return Some(vb.root_dir.clone());
        }
    }

    None
}
