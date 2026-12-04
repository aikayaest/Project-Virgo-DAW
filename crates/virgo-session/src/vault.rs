//! Local Markdown / Obsidian Vault bridge with strict `visibility: private` enforcement.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};
use virgo_model::{ProjectState, utc_now};
use virgo_project::{slugify_project_name, write_atomic};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultConfig {
    pub vault_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultStatus {
    pub connected: bool,
    pub vault_path: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultSearchItem {
    pub title: String,
    pub rel_path: String,
    pub domain: String,
    pub note_type: String,
    pub tags: Vec<String>,
    pub snippet: String,
    pub recipe: Option<Value>,
}

pub fn vault_config_path(workspace_root: &Path) -> PathBuf {
    workspace_root.join(".virgo-vault.json")
}

pub fn get_vault_dir(workspace_root: &Path) -> Option<PathBuf> {
    let cfg_path = vault_config_path(workspace_root);
    if let Ok(raw) = fs::read_to_string(&cfg_path)
        && let Ok(cfg) = serde_json::from_str::<VaultConfig>(&raw) {
            let trimmed = cfg.vault_path.trim();
            if !trimmed.is_empty() {
                return Some(PathBuf::from(trimmed));
            }
        }
    for env_key in ["VIRGO_VAULT", "PARTHENOS_VAULT"] {
        if let Ok(val) = std::env::var(env_key) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                return Some(PathBuf::from(trimmed));
            }
        }
    }
    None
}

pub fn get_vault_status(workspace_root: &Path) -> VaultStatus {
    match get_vault_dir(workspace_root) {
        None => VaultStatus {
            connected: false,
            vault_path: String::new(),
            message: "No Vault connected. Connect any local Markdown or Obsidian folder in the Vault panel or set VIRGO_VAULT.".into(),
        },
        Some(dir) => {
            let exists = dir.is_dir();
            VaultStatus {
                connected: exists,
                vault_path: dir.to_string_lossy().to_string(),
                message: if exists {
                    format!("Connected to Vault at {}", dir.display())
                } else {
                    format!("Vault folder not found: {}", dir.display())
                },
            }
        }
    }
}

/// Connect an *already-existing* directory as the user's Markdown Vault (UI-only; never auto-creates arbitrary OS paths).
pub fn connect_vault(workspace_root: &Path, vault_path: Option<&str>) -> Result<VaultStatus, String> {
    let cfg_path = vault_config_path(workspace_root);
    let clean = vault_path.unwrap_or("").trim();
    if clean.is_empty() {
        let _ = fs::remove_file(&cfg_path);
        return Ok(VaultStatus {
            connected: false,
            vault_path: String::new(),
            message: "Vault disconnected.".into(),
        });
    }
    let dir = PathBuf::from(clean);
    if !dir.is_dir() {
        return Err(format!(
            "Vault directory does not exist (refusing to create arbitrary folder): {}",
            dir.display()
        ));
    }
    let canon = fs::canonicalize(&dir).map_err(|e| e.to_string())?;
    fs::create_dir_all(canon.join("virgo-studio").join("recipes")).map_err(|e| e.to_string())?;
    fs::create_dir_all(canon.join("virgo-studio").join("songs")).map_err(|e| e.to_string())?;
    let cfg = VaultConfig {
        vault_path: canon.to_string_lossy().to_string(),
    };
    let bytes = serde_json::to_vec_pretty(&cfg).map_err(|e| e.to_string())?;
    write_atomic(&cfg_path, &bytes).map_err(|e| e.to_string())?;
    Ok(VaultStatus {
        connected: true,
        vault_path: cfg.vault_path.clone(),
        message: format!("Connected Vault: {}", cfg.vault_path),
    })
}

fn is_private_frontmatter(text: &str) -> bool {
    let clean = text.strip_prefix('\u{feff}').unwrap_or(text);
    let Some(rest) = clean.strip_prefix("---") else {
        return false;
    };
    let Some(end) = rest.find("\n---") else {
        return false;
    };
    let fm = &rest[..end];
    for line in fm.lines() {
        let lower = line.trim().to_ascii_lowercase();
        if let Some(val) = lower.strip_prefix("visibility:") {
            let v = val.trim().trim_matches('"').trim_matches('\'');
            if v == "private" {
                return true;
            }
        }
    }
    false
}

fn parse_frontmatter_field(text: &str, field: &str) -> Option<String> {
    let clean = text.strip_prefix('\u{feff}').unwrap_or(text);
    let rest = clean.strip_prefix("---")?;
    let end = rest.find("\n---")?;
    let fm = &rest[..end];
    let prefix = format!("{}:", field.to_ascii_lowercase());
    for line in fm.lines() {
        if line.starts_with(' ') || line.starts_with('-') {
            continue;
        }
        let lower = line.to_ascii_lowercase();
        if lower.starts_with(&prefix)
            && let Some((_, val)) = line.split_once(':') {
                let clean = val.trim().trim_matches('"').trim_matches('\'');
                if !clean.is_empty() {
                    return Some(clean.to_string());
                }
            }
    }
    None
}

fn extract_json_recipe(text: &str) -> Option<Value> {
    let start_marker = "```json";
    let start = text.find(start_marker)? + start_marker.len();
    let tail = &text[start..];
    let end = tail.find("```")?;
    let body = tail[..end].trim();
    let parsed: Value = serde_json::from_str(body).ok()?;
    if parsed.is_object() {
        Some(parsed)
    } else {
        None
    }
}

fn collect_md_files(dir: &Path, out: &mut Vec<PathBuf>, depth: usize) {
    if depth > 8 || out.len() >= 2000 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if let Some(name) = p.file_name().and_then(|n| n.to_str())
            && name.starts_with('.')
        {
            continue;
        }
        // Skip symlinks to prevent escaping the Vault root.
        if entry.file_type().map(|ft| ft.is_symlink()).unwrap_or(true) {
            continue;
        }
        if p.is_dir() {
            collect_md_files(&p, out, depth + 1);
        } else if p.extension().and_then(|e| e.to_str()) == Some("md") {
            out.push(p);
        }
    }
}

pub fn search_music_memory(workspace_root: &Path, query: &str, limit: usize) -> Value {
    let Some(vault) = get_vault_dir(workspace_root) else {
        return json!({
            "ok": false,
            "error": "Vault not connected. Connect a folder in the Vault drawer or set VIRGO_VAULT.",
            "results": []
        });
    };
    if !vault.is_dir() {
        return json!({
            "ok": false,
            "error": format!("Vault folder not found: {}", vault.display()),
            "results": []
        });
    }

    let q = query.trim().to_ascii_lowercase();
    let terms: Vec<&str> = q.split_whitespace().collect();
    let mut files = Vec::new();
    collect_md_files(&vault, &mut files, 0);

    let mut scored: Vec<(i32, VaultSearchItem)> = Vec::new();
    for md in files {
        let Ok(text) = fs::read_to_string(&md) else {
            continue;
        };
        if is_private_frontmatter(&text) {
            continue;
        }
        let rel = md
            .strip_prefix(&vault)
            .unwrap_or(&md)
            .to_string_lossy()
            .replace('\\', "/");
        let title = parse_frontmatter_field(&text, "title").unwrap_or_else(|| {
            md.file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("Note")
                .replace('-', " ")
        });
        let lower_title = title.to_ascii_lowercase();
        let lower_rel = rel.to_ascii_lowercase();
        let haystack = format!("{lower_title}\n{lower_rel}\n{}", text.to_ascii_lowercase());

        let mut score = 0;
        if (terms.is_empty() || matches!(q.as_str(), "virgo-studio" | "virgo" | "music-recipe"))
            && (lower_rel.contains("virgo-studio") || haystack.contains("virgo-studio")) {
                score += 5;
            }
        for term in &terms {
            if lower_title.contains(term) {
                score += 6;
            } else if lower_rel.contains(term) {
                score += 4;
            } else if haystack.contains(term) {
                score += 2;
            }
        }
        if !terms.is_empty() && score == 0 {
            continue;
        }

        let recipe = extract_json_recipe(&text);
        let body = if let Some(rest) = text.strip_prefix("---") {
            rest.find("\n---")
                .map(|i| rest[i + 4..].trim())
                .unwrap_or(&text)
        } else {
            text.as_str()
        };
        let snippet: String = body
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(280)
            .collect();
        let domain = parse_frontmatter_field(&text, "domain").unwrap_or_else(|| "music".into());
        let note_type = parse_frontmatter_field(&text, "type").unwrap_or_else(|| "note".into());
        let raw_tags = parse_frontmatter_field(&text, "tags").unwrap_or_default();
        let tags: Vec<String> = raw_tags
            .trim_matches(['[', ']'])
            .split([',', ' '])
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
            .collect();

        scored.push((
            score,
            VaultSearchItem {
                title,
                rel_path: rel,
                domain,
                note_type,
                tags,
                snippet,
                recipe,
            },
        ));
    }

    scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.title.cmp(&b.1.title)));
    let max_n = limit.clamp(1, 25);
    let results: Vec<VaultSearchItem> = scored.into_iter().take(max_n).map(|(_, i)| i).collect();
    json!({
        "ok": true,
        "query": query,
        "count": results.len(),
        "results": results,
        "vault_path": vault.to_string_lossy()
    })
}

pub fn save_preset_or_recipe(
    workspace_root: &Path,
    title: &str,
    recipe_type: &str,
    genre: &str,
    payload: &Value,
    notes: &str,
) -> Value {
    let Some(vault) = get_vault_dir(workspace_root) else {
        return json!({ "ok": false, "error": "Vault not connected." });
    };
    let recipes_dir = vault.join("virgo-studio").join("recipes");
    let note_path = recipes_dir.join(format!("{}.md", slugify_project_name(title)));
    let envelope = json!({
        "schema": "virgo-studio-recipe-v2",
        "recipe_type": recipe_type,
        "genre": genre,
        "title": title,
        "payload": payload
    });
    let safe_title = title.replace('"', "");
    let now = utc_now();
    let json_pretty = serde_json::to_string_pretty(&envelope).unwrap_or_else(|_| "{}".into());
    let mut md = format!(
        "---\ntitle: \"{safe_title}\"\ntype: recipe\ndomain: music\nvisibility: public\ntags: [virgo-studio, music-recipe, {}]\nupdated_at: {now}\n---\n\n# {safe_title}\n\n- **Recipe Type:** `{recipe_type}`\n- **Genre:** `{genre}`\n- **Source:** Virgo Studio v2\n\n",
        slugify_project_name(recipe_type)
    );
    if !notes.trim().is_empty() {
        md.push_str(&format!("## Producer Notes\n\n{}\n\n", notes.trim()));
    }
    md.push_str(&format!("## Machine-Readable Recipe\n\n```json\n{json_pretty}\n```\n"));
    match write_atomic(&note_path, md.as_bytes()) {
        Ok(()) => {
            let rel = note_path
                .strip_prefix(&vault)
                .unwrap_or(&note_path)
                .to_string_lossy()
                .replace('\\', "/");
            json!({ "ok": true, "path": note_path.to_string_lossy(), "rel_path": rel })
        }
        Err(e) => json!({ "ok": false, "error": e.to_string() }),
    }
}

pub fn save_song_project_hub(workspace_root: &Path, project: &ProjectState, extra_notes: &str) -> Value {
    let Some(vault) = get_vault_dir(workspace_root) else {
        return json!({ "ok": false, "error": "Vault not connected." });
    };
    let songs_dir = vault.join("virgo-studio").join("songs");
    let note_path = songs_dir.join(format!("{}.md", slugify_project_name(&project.name)));
    let now = utc_now();
    let safe_name = project.name.replace('"', "");
    let mut track_lines = String::new();
    for t in &project.tracks {
        let fx: Vec<&str> = t
            .fx
            .iter()
            .filter(|m| m.enabled)
            .map(|m| m.fx_type.as_str())
            .collect();
        let fx_str = if fx.is_empty() {
            "None".to_string()
        } else {
            fx.join(", ")
        };
        track_lines.push_str(&format!(
            "- **{}** (`{}` / `{}` - preset: `{}`, bus: `{}`, FX: {fx_str})\n",
            t.name, t.track_type, t.instrument.engine, t.instrument.preset_name, t.bus
        ));
    }
    if track_lines.is_empty() {
        track_lines.push_str("- *(No tracks yet)*\n");
    }
    let hub = json!({
        "schema": "virgo-studio-song-hub-v2",
        "project_id": project.id,
        "name": project.name,
        "genre": project.genre,
        "bpm": project.transport.bpm,
        "key": project.transport.key,
        "scale": project.transport.scale,
        "track_count": project.tracks.len(),
        "file_path": project.file_path
    });
    let notes_text = if !extra_notes.trim().is_empty() {
        extra_notes.trim()
    } else if !project.notes.trim().is_empty() {
        project.notes.trim()
    } else {
        "Captured from Virgo Studio v2."
    };
    let hub_pretty = serde_json::to_string_pretty(&hub).unwrap_or_else(|_| "{}".into());
    let body = format!(
        "---\ntitle: \"Song Hub - {safe_name}\"\ntype: project\ndomain: music\nvisibility: public\ntags: [virgo-studio, song-hub, {}]\nupdated_at: {now}\n---\n\n# Song Hub: {safe_name}\n\n- **Genre:** `{}`\n- **Tempo / Key:** `{} BPM` | `{} {}` | `{}/{}`\n\n## Tracks & Sound Design\n{track_lines}\n## Creative & Mix Notes\n{notes_text}\n\n```json\n{hub_pretty}\n```\n",
        slugify_project_name(&project.genre),
        project.genre,
        project.transport.bpm,
        project.transport.key,
        project.transport.scale,
        project.transport.time_signature_num,
        project.transport.time_signature_den
    );
    match write_atomic(&note_path, body.as_bytes()) {
        Ok(()) => {
            let rel = note_path
                .strip_prefix(&vault)
                .unwrap_or(&note_path)
                .to_string_lossy()
                .replace('\\', "/");
            json!({ "ok": true, "path": note_path.to_string_lossy(), "rel_path": rel })
        }
        Err(e) => json!({ "ok": false, "error": e.to_string() }),
    }
}

pub fn log_song_session(
    workspace_root: &Path,
    summary: &str,
    domain: &str,
    client: &str,
    end_session: bool,
) -> Value {
    let Some(vault) = get_vault_dir(workspace_root) else {
        return json!({ "ok": false, "error": "Vault not connected." });
    };
    let log_path = vault.join("virgo-studio").join("session-log.md");
    let existing = fs::read_to_string(&log_path)
        .unwrap_or_else(|_| "# Virgo Studio — Session Log\n\n".to_string());
    let tag = if end_session { "session-end" } else { "log" };
    let now = utc_now();
    let entry = format!("- **[{now}]** (`{tag}`, `{domain}`, `{client}`) {}\n", summary.trim());
    match write_atomic(&log_path, format!("{existing}{entry}").as_bytes()) {
        Ok(()) => json!({ "ok": true, "path": log_path.to_string_lossy(), "entry": entry.trim() }),
        Err(e) => json!({ "ok": false, "error": e.to_string() }),
    }
}
