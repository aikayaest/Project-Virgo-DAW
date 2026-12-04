//! Studio Library, Session Management (Trashcan / Cover Art / Duplicate / Metadata),
//! Custom Templates, and Portable Single/Multi-Track Preset Library for Virgo Studio.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use virgo_model::{ProjectState, Track, new_id, utc_now};
use virgo_project::{
    confine_path, is_split_project_dir, load_split_project, slugify_project_name, write_atomic,
    write_split_project,
};

pub const TRASH_RETENTION_SECS: u64 = 30 * 24 * 60 * 60; // 30 days
const MAX_COVER_IMAGE_BYTES: usize = 12 * 1024 * 1024; // 12 MiB

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrashMeta {
    pub id: String,
    pub original_folder_name: String,
    pub name: String,
    pub genre: String,
    pub bpm: f64,
    pub key: String,
    pub scale: String,
    pub notes: String,
    pub cover_art_path: Option<String>,
    pub tracks_count: usize,
    pub deleted_at_epoch: u64,
    pub expires_at_epoch: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ProjectMetaPatch {
    pub name: Option<String>,
    pub genre: Option<String>,
    pub bpm: Option<f64>,
    pub key: Option<String>,
    pub scale: Option<String>,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustomTemplateMeta {
    pub id: String,
    pub name: String,
    pub genre: String,
    pub description: String,
    pub bpm: f64,
    pub key: String,
    pub scale: String,
    pub tracks_count: usize,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrackPresetFile {
    pub id: String,
    pub name: String,
    pub category: String,
    pub description: String,
    pub created_at: String,
    pub bpm: f64,
    pub key: String,
    pub scale: String,
    pub tracks: Vec<Track>,
}

pub fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    let mut i = 0;
    while i < input.len() {
        let b0 = input[i];
        let b1 = if i + 1 < input.len() { input[i + 1] } else { 0 };
        let b2 = if i + 2 < input.len() { input[i + 2] } else { 0 };
        let n = (u32::from(b0) << 16) | (u32::from(b1) << 8) | u32::from(b2);
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        if i + 1 < input.len() {
            out.push(TABLE[((n >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if i + 2 < input.len() {
            out.push(TABLE[(n & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        i += 3;
    }
    out
}

pub fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    if !src.is_dir() {
        return Err(format!("Source directory does not exist: {}", src.display()));
    }
    fs::create_dir_all(dst).map_err(|e| format!("Failed to create {}: {e}", dst.display()))?;
    for entry in fs::read_dir(src).map_err(|e| format!("read_dir {}: {e}", src.display()))? {
        let entry = entry.map_err(|e| e.to_string())?;
        let s_path = entry.path();
        let d_path = dst.join(entry.file_name());
        if s_path.is_dir() {
            copy_dir_recursive(&s_path, &d_path)?;
        } else if s_path.is_file() {
            fs::copy(&s_path, &d_path)
                .map_err(|e| format!("Failed to copy {} -> {}: {e}", s_path.display(), d_path.display()))?;
        }
    }
    Ok(())
}

/// Move a directory safely across same or different filesystems (rename with copy+remove fallback).
fn move_dir(src: &Path, dst: &Path) -> Result<(), String> {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    if fs::rename(src, dst).is_ok() {
        return Ok(());
    }
    copy_dir_recursive(src, dst)?;
    fs::remove_dir_all(src).map_err(|e| format!("Cleanup after move failed: {e}"))?;
    Ok(())
}

pub fn load_any_project(project_dir: &Path) -> Result<ProjectState, String> {
    if is_split_project_dir(project_dir) {
        let (maybe_proj, _problems) =
            load_split_project(project_dir, false).map_err(|e| e.to_string())?;
        maybe_proj.ok_or_else(|| format!("Failed to parse split project at {}", project_dir.display()))
    } else {
        let raw = fs::read_to_string(project_dir.join("project.json"))
            .map_err(|e| format!("Failed to read project.json: {e}"))?;
        let clean = raw.strip_prefix('\u{feff}').unwrap_or(&raw);
        let mut proj: ProjectState =
            serde_json::from_str(clean).map_err(|e| format!("Invalid project.json: {e}"))?;
        proj.file_path = Some(project_dir.to_string_lossy().to_string());
        Ok(proj)
    }
}

pub fn save_any_project(project_dir: &Path, project: &ProjectState) -> Result<(), String> {
    if is_split_project_dir(project_dir)
        || project_dir
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("virgo"))
    {
        write_split_project(project_dir, project).map_err(|e| e.to_string())
    } else {
        let bytes = serde_json::to_vec_pretty(project).map_err(|e| e.to_string())?;
        write_atomic(&project_dir.join("project.json"), &bytes).map_err(|e| e.to_string())
    }
}

pub fn trash_root(projects_dir: &Path) -> PathBuf {
    projects_dir.join(".trash")
}

/// Automatically permanently deletes any trashed sessions older than 30 days.
pub fn purge_expired_trash(projects_dir: &Path) -> usize {
    let troot = trash_root(projects_dir);
    let Ok(entries) = fs::read_dir(&troot) else {
        return 0;
    };
    let now = now_unix_secs();
    let mut purged = 0usize;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let meta_path = path.join("trash_meta.json");
        let expired = if let Ok(raw) = fs::read_to_string(&meta_path)
            && let Ok(meta) = serde_json::from_str::<TrashMeta>(&raw)
        {
            meta.expires_at_epoch <= now
                || meta.deleted_at_epoch.saturating_add(TRASH_RETENTION_SECS) <= now
        } else {
            // Fallback to folder mtime if metadata missing
            fs::metadata(&path)
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .is_some_and(|d| d.as_secs().saturating_add(TRASH_RETENTION_SECS) <= now)
        };
        if expired && fs::remove_dir_all(&path).is_ok() {
            purged += 1;
        }
    }
    purged
}

pub fn list_trash(projects_dir: &Path) -> Vec<Value> {
    let _ = purge_expired_trash(projects_dir);
    let troot = trash_root(projects_dir);
    let Ok(entries) = fs::read_dir(&troot) else {
        return Vec::new();
    };
    let now = now_unix_secs();
    let mut rows: Vec<(u64, Value)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let meta_path = path.join("trash_meta.json");
        let Ok(raw) = fs::read_to_string(&meta_path) else {
            continue;
        };
        let Ok(meta) = serde_json::from_str::<TrashMeta>(&raw) else {
            continue;
        };
        let remaining_secs = meta.expires_at_epoch.saturating_sub(now);
        let days_remaining = remaining_secs.div_ceil(86_400).max(1);
        let project_data_dir = path.join("project_data");
        rows.push((
            meta.deleted_at_epoch,
            json!({
                "id": meta.id,
                "trash_path": path.to_string_lossy(),
                "project_data_path": project_data_dir.to_string_lossy(),
                "original_folder_name": meta.original_folder_name,
                "name": meta.name,
                "genre": meta.genre,
                "bpm": meta.bpm,
                "key": meta.key,
                "scale": meta.scale,
                "notes": meta.notes,
                "cover_art_path": meta.cover_art_path,
                "tracks_count": meta.tracks_count,
                "deleted_at_epoch": meta.deleted_at_epoch,
                "expires_at_epoch": meta.expires_at_epoch,
                "days_remaining": days_remaining,
            }),
        ));
    }
    rows.sort_by_key(|a| std::cmp::Reverse(a.0));
    rows.into_iter().map(|(_, v)| v).collect()
}

pub fn move_project_to_trash(projects_dir: &Path, project_path: &Path) -> Result<Value, String> {
    let target = confine_path(projects_dir, project_path).map_err(|e| e.to_string())?;
    if !target.is_dir() || !target.join("project.json").is_file() {
        return Err("Selected path is not a valid Virgo Studio project folder".to_string());
    }
    let folder_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "Invalid project folder name".to_string())?
        .to_string();
    if folder_name.starts_with('.') {
        return Err("Cannot trash system folder".to_string());
    }

    let proj = load_any_project(&target)?;
    let now = now_unix_secs();
    let trash_id = format!("{}_{}", slugify_project_name(&proj.name), now);
    let troot = trash_root(projects_dir);
    fs::create_dir_all(&troot).map_err(|e| e.to_string())?;

    let mut entry_dir = troot.join(&trash_id);
    let mut seq = 2u32;
    while entry_dir.exists() {
        entry_dir = troot.join(format!("{trash_id}_{seq}"));
        seq += 1;
    }
    fs::create_dir_all(&entry_dir).map_err(|e| e.to_string())?;

    let dest_data = entry_dir.join("project_data");
    move_dir(&target, &dest_data)?;

    // If a legacy sibling folder with the exact same `project.id` exists (e.g. `foo` alongside `foo.virgo`),
    // tuck it into `legacy_sibling/` so it doesn't reappear as a phantom duplicate after trashing!
    if let Some(base_slug) = folder_name.strip_suffix(".virgo") {
        let sibling = projects_dir.join(base_slug);
        if sibling.is_dir()
            && sibling.join("project.json").is_file()
            && let Ok(sib_proj) = load_any_project(&sibling)
            && sib_proj.id == proj.id
        {
            let _ = move_dir(&sibling, &entry_dir.join("legacy_sibling"));
        }
    }

    let meta = TrashMeta {
        id: proj.id.clone(),
        original_folder_name: folder_name,
        name: proj.name.clone(),
        genre: proj.genre.clone(),
        bpm: proj.transport.bpm,
        key: proj.transport.key.clone(),
        scale: proj.transport.scale.clone(),
        notes: proj.notes.clone(),
        cover_art_path: proj.cover_art_path.clone(),
        tracks_count: proj.tracks.len(),
        deleted_at_epoch: now,
        expires_at_epoch: now.saturating_add(TRASH_RETENTION_SECS),
    };
    let meta_bytes = serde_json::to_vec_pretty(&meta).map_err(|e| e.to_string())?;
    write_atomic(&entry_dir.join("trash_meta.json"), &meta_bytes).map_err(|e| e.to_string())?;

    Ok(json!({
        "ok": true,
        "name": meta.name,
        "trash_path": entry_dir.to_string_lossy(),
        "expires_at_epoch": meta.expires_at_epoch,
    }))
}

pub fn restore_project_from_trash(projects_dir: &Path, trash_entry_path: &Path) -> Result<Value, String> {
    let troot = trash_root(projects_dir);
    let entry_dir = confine_path(&troot, trash_entry_path).map_err(|e| e.to_string())?;
    if !entry_dir.is_dir() || entry_dir == troot {
        return Err("Invalid trash entry".to_string());
    }
    let meta_raw = fs::read_to_string(entry_dir.join("trash_meta.json"))
        .map_err(|e| format!("Missing trash metadata: {e}"))?;
    let meta: TrashMeta = serde_json::from_str(&meta_raw).map_err(|e| e.to_string())?;
    let src_data = entry_dir.join("project_data");
    if !src_data.is_dir() {
        return Err("Trashed project data folder is missing".to_string());
    }

    let mut dest = projects_dir.join(&meta.original_folder_name);
    if dest.exists() {
        let stem = meta
            .original_folder_name
            .strip_suffix(".virgo")
            .unwrap_or(&meta.original_folder_name);
        let mut idx = 2u32;
        loop {
            let cand = projects_dir.join(format!("{stem}_restored_{idx}.virgo"));
            if !cand.exists() {
                dest = cand;
                break;
            }
            idx += 1;
        }
    }
    move_dir(&src_data, &dest)?;
    let _ = fs::remove_dir_all(&entry_dir);
    Ok(json!({
        "ok": true,
        "name": meta.name,
        "file_path": dest.to_string_lossy(),
    }))
}

pub fn delete_trash_entry_permanently(
    projects_dir: &Path,
    trash_entry_path: &Path,
) -> Result<Value, String> {
    let troot = trash_root(projects_dir);
    let entry_dir = confine_path(&troot, trash_entry_path).map_err(|e| e.to_string())?;
    if !entry_dir.is_dir() || entry_dir == troot {
        return Err("Invalid trash entry".to_string());
    }
    fs::remove_dir_all(&entry_dir).map_err(|e| format!("Permanent delete failed: {e}"))?;
    Ok(json!({ "ok": true }))
}

pub fn empty_trash(projects_dir: &Path) -> Result<Value, String> {
    let troot = trash_root(projects_dir);
    if !troot.is_dir() {
        return Ok(json!({ "ok": true, "deleted": 0 }));
    }
    let mut deleted = 0usize;
    for entry in fs::read_dir(&troot).map_err(|e| e.to_string())?.flatten() {
        let p = entry.path();
        if p.is_dir() && fs::remove_dir_all(&p).is_ok() {
            deleted += 1;
        }
    }
    Ok(json!({ "ok": true, "deleted": deleted }))
}

pub fn duplicate_project(
    projects_dir: &Path,
    project_path: &Path,
    new_name: Option<&str>,
) -> Result<Value, String> {
    let src = confine_path(projects_dir, project_path).map_err(|e| e.to_string())?;
    if !src.is_dir() || !src.join("project.json").is_file() {
        return Err("Source project not found".to_string());
    }
    let mut proj = load_any_project(&src)?;
    let copy_name = new_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| format!("{} (Copy)", proj.name));

    let base_slug = slugify_project_name(&copy_name);
    let mut dst = projects_dir.join(format!("{base_slug}.virgo"));
    let mut idx = 2u32;
    while dst.exists() {
        dst = projects_dir.join(format!("{base_slug}_{idx}.virgo"));
        idx += 1;
    }

    copy_dir_recursive(&src, &dst)?;
    let now = utc_now();
    proj.id = new_id("proj");
    proj.name = copy_name;
    proj.created_at = now.clone();
    proj.updated_at = now;
    proj.version = 1;
    proj.file_path = Some(dst.to_string_lossy().to_string());
    write_split_project(&dst, &proj).map_err(|e| e.to_string())?;

    Ok(json!({
        "ok": true,
        "id": proj.id,
        "name": proj.name,
        "file_path": dst.to_string_lossy(),
    }))
}

pub fn update_project_metadata(
    projects_dir: &Path,
    project_path: &Path,
    patch: ProjectMetaPatch,
) -> Result<ProjectState, String> {
    let dir = confine_path(projects_dir, project_path).map_err(|e| e.to_string())?;
    let mut proj = load_any_project(&dir)?;
    if let Some(n) = patch.name.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        proj.name = n;
    }
    if let Some(g) = patch.genre {
        proj.genre = g.trim().to_string();
    }
    if let Some(b) = patch.bpm
        && b.is_finite()
    {
        proj.transport.bpm = b.clamp(20.0, 300.0);
    }
    if let Some(k) = patch.key.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        proj.transport.key = k;
    }
    if let Some(sc) = patch.scale.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        proj.transport.scale = sc;
    }
    if let Some(notes) = patch.notes {
        proj.notes = notes;
    }
    proj.updated_at = utc_now();
    proj.version = proj.version.saturating_add(1);
    save_any_project(&dir, &proj)?;
    Ok(proj)
}

pub fn set_project_cover_art(
    projects_dir: &Path,
    project_path: &Path,
    filename: &str,
    bytes: &[u8],
) -> Result<String, String> {
    if bytes.is_empty() {
        return Err("Cover image is empty".to_string());
    }
    if bytes.len() > MAX_COVER_IMAGE_BYTES {
        return Err("Cover image exceeds 12 MB limit".to_string());
    }
    let ext = Path::new(filename)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .filter(|e| matches!(e.as_str(), "png" | "jpg" | "jpeg" | "webp" | "gif"))
        .ok_or_else(|| "Unsupported cover image format (use PNG, JPG, WebP, or GIF)".to_string())?;

    let dir = confine_path(projects_dir, project_path).map_err(|e| e.to_string())?;
    let mut proj = load_any_project(&dir)?;

    // Clean any old cover.* files inside project dir
    for old_ext in ["png", "jpg", "jpeg", "webp", "gif"] {
        let old_p = dir.join(format!("cover.{old_ext}"));
        if old_p.is_file() {
            let _ = fs::remove_file(&old_p);
        }
    }

    let rel_name = format!("cover.{ext}");
    write_atomic(&dir.join(&rel_name), bytes).map_err(|e| e.to_string())?;
    proj.cover_art_path = Some(rel_name.clone());
    proj.updated_at = utc_now();
    proj.version = proj.version.saturating_add(1);
    save_any_project(&dir, &proj)?;
    Ok(rel_name)
}

pub fn read_project_cover_data_url(
    projects_dir: &Path,
    project_path: &Path,
    rel_cover: &str,
) -> Result<String, String> {
    let dir = confine_path(projects_dir, project_path).map_err(|e| e.to_string())?;
    let cover_file = confine_path(&dir, Path::new(rel_cover)).map_err(|e| e.to_string())?;
    if !cover_file.is_file() {
        return Err("Cover art file not found".to_string());
    }
    let ext = cover_file
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("png")
        .to_ascii_lowercase();
    let mime = match ext.as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        _ => "image/png",
    };
    let bytes = fs::read(&cover_file).map_err(|e| e.to_string())?;
    Ok(format!("data:{mime};base64,{}", encode_base64(&bytes)))
}

// ============================================================================
// Custom Templates (<workspace>/templates/<id>/)
// ============================================================================

fn templates_root(workspace_root: &Path) -> PathBuf {
    workspace_root.join("templates")
}

pub fn list_custom_templates(workspace_root: &Path) -> Vec<Value> {
    let root = templates_root(workspace_root);
    let Ok(entries) = fs::read_dir(&root) else {
        return Vec::new();
    };
    let mut rows: Vec<(String, Value)> = Vec::new();
    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let Ok(raw) = fs::read_to_string(dir.join("template_meta.json")) else {
            continue;
        };
        let Ok(meta) = serde_json::from_str::<CustomTemplateMeta>(&raw) else {
            continue;
        };
        rows.push((
            meta.created_at.clone(),
            serde_json::to_value(meta).unwrap_or(Value::Null),
        ));
    }
    rows.sort_by_key(|a| std::cmp::Reverse(a.0.clone()));
    rows.into_iter().map(|(_, v)| v).collect()
}

pub fn save_custom_template(
    workspace_root: &Path,
    project: &ProjectState,
    source_dir: &Path,
    name: &str,
    genre: &str,
    description: &str,
) -> Result<Value, String> {
    let clean_name = name.trim();
    if clean_name.is_empty() {
        return Err("Template name cannot be empty".to_string());
    }
    let root = templates_root(workspace_root);
    fs::create_dir_all(&root).map_err(|e| e.to_string())?;

    let tpl_id = new_id("tpl");
    let tpl_dir = root.join(&tpl_id);
    let proj_sub = tpl_dir.join("project_data");
    fs::create_dir_all(&proj_sub).map_err(|e| e.to_string())?;

    // Copy audio assets if present so template is 100% self-contained
    let src_assets = source_dir.join("assets");
    if src_assets.is_dir() {
        let _ = copy_dir_recursive(&src_assets, &proj_sub.join("assets"));
    }
    let mut clean_proj = project.clone();
    clean_proj.name = clean_name.to_string();
    clean_proj.genre = if genre.trim().is_empty() {
        project.genre.clone()
    } else {
        genre.trim().to_string()
    };
    write_split_project(&proj_sub, &clean_proj).map_err(|e| e.to_string())?;

    let meta = CustomTemplateMeta {
        id: tpl_id.clone(),
        name: clean_name.to_string(),
        genre: clean_proj.genre.clone(),
        description: if description.trim().is_empty() {
            format!(
                "Custom template ({} track{}, {} BPM · {} {})",
                clean_proj.tracks.len(),
                if clean_proj.tracks.len() == 1 { "" } else { "s" },
                clean_proj.transport.bpm.round() as i64,
                clean_proj.transport.key,
                clean_proj.transport.scale
            )
        } else {
            description.trim().to_string()
        },
        bpm: clean_proj.transport.bpm,
        key: clean_proj.transport.key.clone(),
        scale: clean_proj.transport.scale.clone(),
        tracks_count: clean_proj.tracks.len(),
        created_at: utc_now(),
    };
    let meta_bytes = serde_json::to_vec_pretty(&meta).map_err(|e| e.to_string())?;
    write_atomic(&tpl_dir.join("template_meta.json"), &meta_bytes).map_err(|e| e.to_string())?;
    serde_json::to_value(meta).map_err(|e| e.to_string())
}

pub fn create_project_from_template(
    workspace_root: &Path,
    projects_dir: &Path,
    template_id: &str,
    new_name: &str,
) -> Result<(ProjectState, PathBuf), String> {
    let root = templates_root(workspace_root);
    let tpl_dir = confine_path(&root, Path::new(template_id)).map_err(|e| e.to_string())?;
    let src_data = tpl_dir.join("project_data");
    if !src_data.is_dir() {
        return Err("Custom template not found".to_string());
    }
    let mut proj = load_any_project(&src_data)?;
    let title = if new_name.trim().is_empty() {
        proj.name.clone()
    } else {
        new_name.trim().to_string()
    };
    let base_slug = slugify_project_name(&title);
    let mut dest = projects_dir.join(format!("{base_slug}.virgo"));
    let mut idx = 2u32;
    while dest.exists() {
        dest = projects_dir.join(format!("{base_slug}_{idx}.virgo"));
        idx += 1;
    }

    copy_dir_recursive(&src_data, &dest)?;
    let now = utc_now();
    proj.id = new_id("proj");
    proj.name = title;
    proj.created_at = now.clone();
    proj.updated_at = now;
    proj.version = 1;
    proj.file_path = Some(dest.to_string_lossy().to_string());
    write_split_project(&dest, &proj).map_err(|e| e.to_string())?;
    Ok((proj, dest))
}

pub fn delete_custom_template(workspace_root: &Path, template_id: &str) -> Result<Value, String> {
    let root = templates_root(workspace_root);
    let tpl_dir = confine_path(&root, Path::new(template_id)).map_err(|e| e.to_string())?;
    if !tpl_dir.is_dir() || tpl_dir == root {
        return Err("Template not found".to_string());
    }
    fs::remove_dir_all(&tpl_dir).map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true }))
}

// ============================================================================
// Portable Track & Multi-Track Preset Library (<workspace>/presets/<id>/)
// Always saves full tracks: instruments, synth params, FX chain, plugins,
// mixer settings, MIDI notes, step sequencer, and copied audio clips!
// ============================================================================

fn presets_root(workspace_root: &Path) -> PathBuf {
    workspace_root.join("presets")
}

pub fn list_track_presets(workspace_root: &Path) -> Vec<Value> {
    let root = presets_root(workspace_root);
    let Ok(entries) = fs::read_dir(&root) else {
        return Vec::new();
    };
    let mut rows: Vec<(String, Value)> = Vec::new();
    for entry in entries.flatten() {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let Ok(raw) = fs::read_to_string(dir.join("preset.json")) else {
            continue;
        };
        let Ok(pf) = serde_json::from_str::<TrackPresetFile>(&raw) else {
            continue;
        };
        let track_summaries: Vec<Value> = pf
            .tracks
            .iter()
            .map(|t| {
                json!({
                    "name": t.name,
                    "type": t.track_type,
                    "color": t.color,
                    "engine": t.instrument.engine,
                    "preset_name": t.instrument.preset_name,
                    "clips_count": t.clips.len(),
                    "fx_count": t.fx.len(),
                })
            })
            .collect();
        rows.push((
            pf.created_at.clone(),
            json!({
                "id": pf.id,
                "name": pf.name,
                "category": pf.category,
                "description": pf.description,
                "created_at": pf.created_at,
                "bpm": pf.bpm,
                "key": pf.key,
                "scale": pf.scale,
                "tracks_count": pf.tracks.len(),
                "tracks": track_summaries,
            }),
        ));
    }
    rows.sort_by_key(|a| std::cmp::Reverse(a.0.clone()));
    rows.into_iter().map(|(_, v)| v).collect()
}

fn bundle_clip_audio(
    src_path: Option<&String>,
    project_dir: &Path,
    workspace_root: &Path,
    preset_audio_dir: &Path,
) -> Option<String> {
    let raw = src_path?.trim();
    if raw.is_empty() {
        return None;
    }
    let candidate = Path::new(raw);
    let resolved = if candidate.is_absolute() && candidate.is_file() {
        candidate.to_path_buf()
    } else if project_dir.join(raw).is_file() {
        project_dir.join(raw)
    } else if workspace_root.join(raw).is_file() {
        workspace_root.join(raw)
    } else {
        return Some(raw.to_string());
    };
    let ext = resolved.extension().and_then(|e| e.to_str()).unwrap_or("wav");
    let dest_name = format!("{}.{ext}", new_id("paud"));
    let _ = fs::create_dir_all(preset_audio_dir);
    if fs::copy(&resolved, preset_audio_dir.join(&dest_name)).is_ok() {
        Some(format!("audio/{dest_name}"))
    } else {
        Some(raw.to_string())
    }
}

pub fn save_track_preset(
    workspace_root: &Path,
    project: &ProjectState,
    project_dir: &Path,
    name: &str,
    category: &str,
    description: &str,
    track_ids: &[String],
) -> Result<Value, String> {
    let clean_name = name.trim();
    if clean_name.is_empty() {
        return Err("Preset name cannot be empty".to_string());
    }
    let selected: Vec<Track> = project
        .tracks
        .iter()
        .filter(|t| track_ids.iter().any(|id| id == &t.id))
        .cloned()
        .collect();
    if selected.is_empty() {
        return Err("Select at least one track to save as a preset".to_string());
    }

    let root = presets_root(workspace_root);
    fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let preset_id = new_id("preset");
    let preset_dir = root.join(&preset_id);
    let audio_dir = preset_dir.join("audio");
    fs::create_dir_all(&preset_dir).map_err(|e| e.to_string())?;

    let mut bundled_tracks = Vec::with_capacity(selected.len());
    for mut trk in selected {
        trk.group_id = None; // Clear session-specific group ID
        trk.frozen = false;
        trk.frozen_audio_path = None;
        for clip in &mut trk.clips {
            clip.raw_audio_path =
                bundle_clip_audio(clip.raw_audio_path.as_ref(), project_dir, workspace_root, &audio_dir);
            clip.processed_audio_path = bundle_clip_audio(
                clip.processed_audio_path.as_ref(),
                project_dir,
                workspace_root,
                &audio_dir,
            );
        }
        bundled_tracks.push(trk);
    }

    let pf = TrackPresetFile {
        id: preset_id.clone(),
        name: clean_name.to_string(),
        category: if category.trim().is_empty() {
            if bundled_tracks.len() > 1 {
                "Multi-Track Stack".to_string()
            } else {
                "Track Patch".to_string()
            }
        } else {
            category.trim().to_string()
        },
        description: description.trim().to_string(),
        created_at: utc_now(),
        bpm: project.transport.bpm,
        key: project.transport.key.clone(),
        scale: project.transport.scale.clone(),
        tracks: bundled_tracks,
    };

    let bytes = serde_json::to_vec_pretty(&pf).map_err(|e| e.to_string())?;
    write_atomic(&preset_dir.join("preset.json"), &bytes).map_err(|e| e.to_string())?;
    Ok(json!({
        "ok": true,
        "id": pf.id,
        "name": pf.name,
        "tracks_count": pf.tracks.len(),
    }))
}

fn unpack_preset_audio(
    rel_path: Option<&String>,
    preset_dir: &Path,
    dest_project_dir: &Path,
) -> Option<String> {
    let raw = rel_path?.trim();
    if raw.is_empty() {
        return None;
    }
    if let Some(sub) = raw.strip_prefix("audio/") {
        let src = preset_dir.join("audio").join(sub);
        if src.is_file() {
            let dest_audio_dir = dest_project_dir.join("assets").join("audio");
            let _ = fs::create_dir_all(&dest_audio_dir);
            let ext = src.extension().and_then(|e| e.to_str()).unwrap_or("wav");
            let new_name = format!("{}.{ext}", new_id("clip_aud"));
            if fs::copy(&src, dest_audio_dir.join(&new_name)).is_ok() {
                return Some(format!("assets/audio/{new_name}"));
            }
        }
    }
    Some(raw.to_string())
}

pub fn materialize_preset_tracks(
    workspace_root: &Path,
    preset_id: &str,
    dest_project_dir: &Path,
) -> Result<(String, Vec<Track>), String> {
    let root = presets_root(workspace_root);
    let preset_dir = confine_path(&root, Path::new(preset_id)).map_err(|e| e.to_string())?;
    let raw = fs::read_to_string(preset_dir.join("preset.json"))
        .map_err(|e| format!("Preset not found: {e}"))?;
    let pf: TrackPresetFile = serde_json::from_str(&raw).map_err(|e| e.to_string())?;

    let mut ready = Vec::with_capacity(pf.tracks.len());
    for mut trk in pf.tracks {
        trk.id = new_id("trk");
        trk.group_id = None;
        for fx in &mut trk.fx {
            fx.id = new_id("fx");
        }
        for lane in &mut trk.automation {
            lane.id = new_id("auto");
        }
        for clip in &mut trk.clips {
            clip.id = new_id("clip");
            clip.clip_group_id = None;
            clip.pattern_id = None;
            for n in &mut clip.notes {
                n.id = new_id("note");
            }
            clip.raw_audio_path =
                unpack_preset_audio(clip.raw_audio_path.as_ref(), &preset_dir, dest_project_dir);
            clip.processed_audio_path = unpack_preset_audio(
                clip.processed_audio_path.as_ref(),
                &preset_dir,
                dest_project_dir,
            );
        }
        ready.push(trk);
    }
    Ok((pf.name, ready))
}

pub fn delete_track_preset(workspace_root: &Path, preset_id: &str) -> Result<Value, String> {
    let root = presets_root(workspace_root);
    let preset_dir = confine_path(&root, Path::new(preset_id)).map_err(|e| e.to_string())?;
    if !preset_dir.is_dir() || preset_dir == root {
        return Err("Preset not found".to_string());
    }
    fs::remove_dir_all(&preset_dir).map_err(|e| e.to_string())?;
    Ok(json!({ "ok": true }))
}
