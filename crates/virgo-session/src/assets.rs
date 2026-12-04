//! Safe workspace asset catalog, SFX library, and hardened custom asset importers
//! (SF2, drum kits, and zip-bomb / symlink / traversal-safe DiffSinger voicebanks).

use serde_json::{Value, json};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use virgo_model::presets;
use virgo_project::{confine_path, sha256_hex, write_atomic};

pub const AUDIO_EXTS: &[&str] = &["wav", "mp3", "flac", "ogg", "m4a", "aiff"];
pub const ALLOWED_ASSET_READ_EXTS: &[&str] = &["wav", "mp3", "flac", "ogg", "m4a", "aiff", "sf2"];
pub const SFX_CATEGORIES: &[&str] = &[
    "Vocals",
    "Foley",
    "Impacts",
    "Transitions",
    "Ambience",
    "UI_Glitch",
    "Custom",
];

const MAX_UPLOAD_SF2_BYTES: usize = 512 * 1024 * 1024;
const MAX_UPLOAD_AUDIO_BYTES: usize = 128 * 1024 * 1024;
const MAX_VOICEBANK_UNCOMPRESSED_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const MAX_VOICEBANK_ENTRIES: usize = 20_000;

fn safe_stem(name: &str, fallback: &str) -> String {
    let clean: String = name
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = clean.trim_matches(|c| c == '.' || c == '_' || c == '-');
    let clipped: String = trimmed.chars().take(64).collect();
    if clipped.is_empty() {
        fallback.to_string()
    } else {
        clipped
    }
}

fn has_audio_ext(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| AUDIO_EXTS.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

/// Strictly validate and read an audio or `.sf2` asset inside `workspace_root` (or `projects_dir`).
/// Completely blocks dotfiles (`.virgo-secrets.json`, `.virgo-vault.json`, `.env`) and non-audio files!
pub fn read_allowed_audio_asset(workspace_root: &Path, rel_or_abs: &str) -> Result<Vec<u8>, String> {
    let raw_path = PathBuf::from(rel_or_abs);
    let resolved = confine_path(workspace_root, &raw_path).map_err(|e| e.to_string())?;
    if !resolved.is_file() {
        return Err(format!("Asset not found: {rel_or_abs}"));
    }
    // Block all dotfiles or dot-directories (e.g. .virgo-secrets.json, .env, .git).
    if let Ok(rel) = resolved.strip_prefix(
        fs::canonicalize(workspace_root).unwrap_or_else(|_| workspace_root.to_path_buf()),
    ) {
        for comp in rel.components() {
            if let Some(s) = comp.as_os_str().to_str()
                && s.starts_with('.') {
                    return Err("Access to hidden files is denied".into());
                }
        }
    }
    let ext = resolved
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    if !ALLOWED_ASSET_READ_EXTS.contains(&ext.as_str()) {
        return Err(format!("File type '.{ext}' is not an allowed audio/SoundFont asset"));
    }
    fs::read(&resolved).map_err(|e| format!("Failed reading asset: {e}"))
}

pub fn list_custom_assets(workspace_root: &Path) -> Value {
    let sf2_dir = workspace_root.join("assets").join("soundfonts");
    let kits_dir = workspace_root.join("assets").join("samples").join("kits");
    let vb_dir = workspace_root.join("assets").join("voicebanks");

    let mut soundfonts = Vec::new();
    if let Ok(entries) = fs::read_dir(&sf2_dir) {
        let mut paths: Vec<PathBuf> = entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                p.is_file()
                    && p.extension()
                        .and_then(|e| e.to_str())
                        .is_some_and(|e| e.eq_ignore_ascii_case("sf2"))
            })
            .collect();
        paths.sort();
        for p in paths {
            let size_mb = fs::metadata(&p)
                .map(|m| ((m.len() as f64) / (1024.0 * 1024.0) * 100.0).round() / 100.0)
                .unwrap_or(0.0);
            let rel = p
                .strip_prefix(workspace_root)
                .unwrap_or(&p)
                .to_string_lossy()
                .replace('\\', "/");
            soundfonts.push(json!({
                "name": p.file_stem().and_then(|s| s.to_str()).unwrap_or("soundfont"),
                "filename": p.file_name().and_then(|s| s.to_str()).unwrap_or(""),
                "path": rel,
                "size_mb": size_mb
            }));
        }
    }

    let mut drum_kits = Vec::new();
    if let Ok(entries) = fs::read_dir(&kits_dir) {
        let mut dirs: Vec<PathBuf> = entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                p.is_dir()
                    && !p
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or(".")
                        .starts_with('.')
            })
            .collect();
        dirs.sort();
        for d in dirs {
            let samples: Vec<String> = fs::read_dir(&d)
                .ok()
                .map(|rd| {
                    let mut s: Vec<String> = rd
                        .flatten()
                        .map(|e| e.path())
                        .filter(|p| p.is_file() && has_audio_ext(p))
                        .filter_map(|p| p.file_name().and_then(|n| n.to_str()).map(String::from))
                        .collect();
                    s.sort();
                    s
                })
                .unwrap_or_default();
            if !samples.is_empty() {
                drum_kits.push(json!({
                    "name": d.file_name().and_then(|n| n.to_str()).unwrap_or("kit"),
                    "path": d.to_string_lossy(),
                    "sample_count": samples.len(),
                    "samples": samples.into_iter().take(16).collect::<Vec<_>>()
                }));
            }
        }
    }

    let mut voicebanks = Vec::new();
    if let Ok(entries) = fs::read_dir(&vb_dir) {
        let mut dirs: Vec<PathBuf> = entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                p.is_dir()
                    && !p
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or(".")
                        .starts_with('.')
            })
            .collect();
        dirs.sort();
        for d in dirs {
            let has_ds = d.join("dsconfig.yaml").is_file()
                || fs::read_dir(&d)
                    .ok()
                    .into_iter()
                    .flatten()
                    .flatten()
                    .any(|e| e.path().join("dsconfig.yaml").is_file());
            voicebanks.push(json!({
                "name": d.file_name().and_then(|n| n.to_str()).unwrap_or("voicebank"),
                "path": d.to_string_lossy(),
                "type": if has_ds { "diffsinger_onnx" } else { "custom_voicebank" },
                "ready": has_ds
            }));
        }
    }

    json!({
        "ok": true,
        "folders": {
            "soundfonts": sf2_dir.to_string_lossy(),
            "drum_kits": kits_dir.to_string_lossy(),
            "voicebanks": vb_dir.to_string_lossy()
        },
        "soundfonts": soundfonts,
        "drum_kits": drum_kits,
        "voicebanks": voicebanks
    })
}

pub fn build_catalog(workspace_root: &Path) -> Value {
    let assets = list_custom_assets(workspace_root);
    let sf2_entries: Vec<Value> = assets["soundfonts"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .map(|sf| {
            json!({
                "name": sf["filename"].as_str().unwrap_or("soundfont.sf2"),
                "path": sf["path"].as_str().unwrap_or(""),
                "presets": [
                    { "bank": 0, "program": 0, "name": "Acoustic Grand Piano" },
                    { "bank": 0, "program": 4, "name": "Electric Piano 1" },
                    { "bank": 0, "program": 25, "name": "Acoustic Guitar (Steel)" },
                    { "bank": 0, "program": 30, "name": "Distortion Guitar" },
                    { "bank": 0, "program": 40, "name": "Violin" },
                    { "bank": 0, "program": 48, "name": "String Ensemble 1" },
                    { "bank": 0, "program": 52, "name": "Choir Aahs" },
                    { "bank": 0, "program": 73, "name": "Flute" }
                ]
            })
        })
        .collect();

    let user_samples_dir = workspace_root.join("assets").join("samples").join("user");
    let mut user_samples = Vec::new();
    let mut user_kits = Vec::new();
    if let Ok(entries) = fs::read_dir(&user_samples_dir) {
        for e in entries.flatten() {
            let p = e.path();
            if p.is_file() && has_audio_ext(&p) {
                let rel = p
                    .strip_prefix(workspace_root)
                    .unwrap_or(&p)
                    .to_string_lossy()
                    .replace('\\', "/");
                user_samples.push(rel);
            } else if p.is_dir()
                && let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                    user_kits.push(name.to_string());
                }
        }
    }

    let has_vb = assets["voicebanks"]
        .as_array()
        .is_some_and(|arr| arr.iter().any(|v| v["ready"].as_bool() == Some(true)));

    json!({
        "synth_presets": presets::catalog_synth_presets_json(),
        "drum_kits": presets::catalog_drum_kits_json(),
        "user_kits": user_kits,
        "user_samples": user_samples,
        "soundfonts": sf2_entries,
        "vocal_chain_presets": presets::catalog_vocal_chain_presets_json(),
        "voice_backends": [
            { "id": "diffsinger_onnx", "name": "DiffSinger Local Neural AI", "kind": "neural", "available": has_vb },
            { "id": "formant_synth", "name": "Formant Synth Fallback", "kind": "dsp", "available": true }
        ],
        "voice_changer_presets": presets::catalog_voice_changer_presets_json(),
        "vocaloid_personas": presets::catalog_vocaloid_personas_json(),
        "voicebanks": assets["voicebanks"]
    })
}

pub fn list_sfx_library(workspace_root: &Path) -> Value {
    let sfx_dir = workspace_root.join("assets").join("sfx");
    let _ = fs::create_dir_all(&sfx_dir);
    for cat in SFX_CATEGORIES {
        let _ = fs::create_dir_all(sfx_dir.join(cat));
    }

    let mut items = Vec::new();
    for cat in SFX_CATEGORIES {
        let cdir = sfx_dir.join(cat);
        if let Ok(entries) = fs::read_dir(&cdir) {
            let mut paths: Vec<PathBuf> = entries
                .flatten()
                .map(|e| e.path())
                .filter(|p| p.is_file() && has_audio_ext(p))
                .collect();
            paths.sort();
            for p in paths {
                let rel = p
                    .strip_prefix(workspace_root)
                    .unwrap_or(&p)
                    .to_string_lossy()
                    .replace('\\', "/");
                let id_hash = sha256_hex(rel.as_bytes());
                let size_bytes = fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
                let name = p
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("sfx")
                    .replace(['_', '-'], " ");
                items.push(json!({
                    "id": id_hash.get(..10).unwrap_or("sfx0000000"),
                    "name": name,
                    "category": cat,
                    "rel_path": rel,
                    "abs_path": p.to_string_lossy(),
                    "duration_s": 0.0,
                    "size_bytes": size_bytes
                }));
            }
        }
    }

    json!({
        "sfx_dir": sfx_dir.to_string_lossy(),
        "categories": SFX_CATEGORIES,
        "items": items
    })
}

pub fn import_sfx_bytes(
    workspace_root: &Path,
    filename: &str,
    category: &str,
    bytes: &[u8],
) -> Result<Value, String> {
    if bytes.len() > MAX_UPLOAD_AUDIO_BYTES {
        return Err("SFX upload exceeds 128 MiB limit".into());
    }
    let cat = if SFX_CATEGORIES.contains(&category) {
        category
    } else {
        "Custom"
    };
    let ext = Path::new(filename)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .filter(|e| AUDIO_EXTS.contains(&e.as_str()))
        .unwrap_or_else(|| "wav".to_string());
    let stem = safe_stem(
        Path::new(filename)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("sfx"),
        "sfx",
    );
    let dir = workspace_root.join("assets").join("sfx").join(cat);
    let mut dest = dir.join(format!("{stem}.{ext}"));
    let mut idx = 2u32;
    while dest.exists() {
        dest = dir.join(format!("{stem}_{idx}.{ext}"));
        idx += 1;
    }
    write_atomic(&dest, bytes).map_err(|e| e.to_string())?;
    let rel = dest
        .strip_prefix(workspace_root)
        .unwrap_or(&dest)
        .to_string_lossy()
        .replace('\\', "/");
    Ok(json!({
        "ok": true,
        "item": {
            "id": sha256_hex(rel.as_bytes()).get(..10).unwrap_or("sfx0"),
            "name": stem,
            "category": cat,
            "rel_path": rel,
            "abs_path": dest.to_string_lossy(),
            "duration_s": 0.0,
            "size_bytes": bytes.len()
        },
        "library": list_sfx_library(workspace_root)
    }))
}

pub fn import_soundfont_bytes(
    workspace_root: &Path,
    filename: &str,
    bytes: &[u8],
) -> Result<Value, String> {
    if bytes.len() > MAX_UPLOAD_SF2_BYTES {
        return Err("SoundFont exceeds 512 MiB limit".into());
    }
    if !filename.to_ascii_lowercase().ends_with(".sf2") {
        return Err("Only SoundFont 2 (.sf2) files are supported.".into());
    }
    let stem = safe_stem(
        Path::new(filename)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("custom_instrument"),
        "custom_instrument",
    );
    let dst = workspace_root
        .join("assets")
        .join("soundfonts")
        .join(format!("{stem}.sf2"));
    write_atomic(&dst, bytes).map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true, "name": stem, "path": dst.to_string_lossy() }))
}

pub fn import_drum_kit_files(
    workspace_root: &Path,
    kit_name: &str,
    files: &[(String, Vec<u8>)],
) -> Result<Value, String> {
    let safe_kit = safe_stem(kit_name, "custom_kit");
    let dst_dir = workspace_root
        .join("assets")
        .join("samples")
        .join("kits")
        .join(&safe_kit);
    fs::create_dir_all(&dst_dir).map_err(|e| e.to_string())?;
    let mut saved = Vec::new();
    for (fname, raw) in files {
        if raw.len() > MAX_UPLOAD_AUDIO_BYTES {
            return Err(format!("Sample '{fname}' exceeds 128 MiB limit"));
        }
        let ext = Path::new(fname)
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_default();
        if !AUDIO_EXTS.contains(&ext.as_str()) {
            continue;
        }
        let stem = safe_stem(
            Path::new(fname)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("hit"),
            "hit",
        );
        let clean_name = format!("{stem}.{ext}");
        write_atomic(&dst_dir.join(&clean_name), raw).map_err(|e| e.to_string())?;
        saved.push(clean_name);
    }
    if saved.is_empty() {
        return Err("No valid audio files (.wav/.mp3/.flac/.ogg) uploaded.".into());
    }
    Ok(json!({
        "ok": true,
        "kit_name": safe_kit,
        "path": dst_dir.to_string_lossy(),
        "samples_imported": saved.len(),
        "files": saved
    }))
}

/// Hardened voicebank zip extraction (rejects Zip Slip, drive-relative paths, symlinks, and zip bombs).
pub fn import_voicebank_zip_bytes(
    workspace_root: &Path,
    filename: &str,
    bytes: &[u8],
    name_override: Option<&str>,
) -> Result<Value, String> {
    if !filename.to_ascii_lowercase().ends_with(".zip") {
        return Err("Voicebank must be a .zip archive.".into());
    }
    let vb_name = safe_stem(
        name_override.unwrap_or_else(|| {
            Path::new(filename)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("custom_voicebank")
        }),
        "custom_voicebank",
    );
    let dst_dir = workspace_root
        .join("assets")
        .join("voicebanks")
        .join(&vb_name);
    let cursor = std::io::Cursor::new(bytes);
    let mut zip = zip::ZipArchive::new(cursor).map_err(|e| format!("Invalid zip archive: {e}"))?;
    if zip.len() > MAX_VOICEBANK_ENTRIES {
        return Err(format!("Zip exceeds entry cap ({MAX_VOICEBANK_ENTRIES})"));
    }

    // Pre-scan uncompressed sizes to defeat zip bombs before touching disk.
    let mut total_uncompressed: u64 = 0;
    for i in 0..zip.len() {
        let entry = zip.by_index(i).map_err(|e| e.to_string())?;
        if entry.is_symlink() {
            return Err("Zip contains disallowed symbolic links".into());
        }
        total_uncompressed = total_uncompressed.saturating_add(entry.size());
        if total_uncompressed > MAX_VOICEBANK_UNCOMPRESSED_BYTES {
            return Err("Voicebank archive exceeds 2 GiB uncompressed safety cap".into());
        }
    }

    if dst_dir.exists() {
        let _ = fs::remove_dir_all(&dst_dir);
    }
    fs::create_dir_all(&dst_dir).map_err(|e| e.to_string())?;

    let mut total_written: u64 = 0;
    for i in 0..zip.len() {
        let entry = zip.by_index(i).map_err(|e| e.to_string())?;
        let Some(enclosed) = entry.enclosed_name() else {
            continue;
        };
        if enclosed
            .components()
            .any(|c| c.as_os_str().to_str() == Some("__MACOSX"))
        {
            continue;
        }
        let target = confine_path(&dst_dir, &enclosed).map_err(|e| e.to_string())?;
        if entry.is_dir() {
            fs::create_dir_all(&target).map_err(|e| e.to_string())?;
        } else {
            let remaining = MAX_VOICEBANK_UNCOMPRESSED_BYTES.saturating_sub(total_written);
            let cap = remaining.saturating_add(1);
            let mut buf = Vec::with_capacity(entry.size().min(16 * 1024 * 1024) as usize);
            entry
                .take(cap)
                .read_to_end(&mut buf)
                .map_err(|e| e.to_string())?;
            total_written = total_written.saturating_add(buf.len() as u64);
            if total_written > MAX_VOICEBANK_UNCOMPRESSED_BYTES {
                let _ = fs::remove_dir_all(&dst_dir);
                return Err("Voicebank archive exceeded 2 GiB decompressed safety cap".into());
            }
            write_atomic(&target, &buf).map_err(|e| e.to_string())?;
        }
    }

    let has_ds = dst_dir.join("dsconfig.yaml").is_file()
        || fs::read_dir(&dst_dir)
            .ok()
            .into_iter()
            .flatten()
            .flatten()
            .any(|e| e.path().join("dsconfig.yaml").is_file());
    Ok(json!({
        "ok": true,
        "name": vb_name,
        "path": dst_dir.to_string_lossy(),
        "diffsinger_detected": has_ds
    }))
}
