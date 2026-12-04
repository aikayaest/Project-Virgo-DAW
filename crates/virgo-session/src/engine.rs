//! Unified Authoritative Session Engine:
//! - Single execution path for UI, CLI, and MCP (`execute`)
//! - Optimistic concurrency (`expected_revision`)
//! - Atomic multi-step transactions (`tx.begin` / `tx.commit` / `tx.rollback`)
//! - Request-level undo squashing (`begin_request` / `end_request`)
//! - Server-side linked-pattern (`pattern_id`) synchronization
//! - Real debounced/atomic autosave + persistent SQLite WAL history

use crate::assets;
use crate::commands::{CommandCategory, CommandSource, ParamType, PathScope, find_spec};
use crate::error::{CommandError, ErrorCode};
use crate::vault;
use crate::visualizers;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::VecDeque;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use virgo_model::{
    AgentPermissionMode, AutomationLane, AutomationPoint, Clip, FXModule, InstrumentConfig,
    MidiNote, ProjectState, SectionMarker, StepSequencerLane, SynthParams, Track, TrackGroup,
    VisualizerSectionCue, new_id, presets, starter, theory, utc_now,
};
use virgo_project::{
    HistoryStore, ProjectLock, ProjectProblem, confine_path, export_virgodaw_archive,
    is_split_project_dir, load_any_project, load_split_project, migrate_v1_to_v2,
    slugify_project_name, write_atomic, write_split_project,
};

const MAX_UNDO: usize = 256;

const TRACK_COLORS: &[&str] = &[
    "#4ade80", "#facc15", "#c084fc", "#f472b6", "#38bdf8", "#f43f5e", "#a3e635", "#e879f9",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommandRequest {
    pub id: String,
    #[serde(default)]
    pub params: Map<String, Value>,
    #[serde(default)]
    pub expected_revision: Option<u64>,
    #[serde(default)]
    pub request_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CommandResponse {
    pub ok: bool,
    pub revision: u64,
    pub can_undo: bool,
    pub can_redo: bool,
    pub in_transaction: bool,
    pub summary: String,
    pub data: Value,
}

struct ActiveTransaction {
    label: String,
    base_revision: u64,
    draft: ProjectState,
    staged_steps: usize,
}

struct ActiveRequest {
    id: String,
    label: String,
    pushed_undo: bool,
}

pub struct Session {
    workspace_root: PathBuf,
    projects_dir: PathBuf,
    project: Arc<ProjectState>,
    project_dir: PathBuf,
    _lock: Option<ProjectLock>,
    history: Option<HistoryStore>,
    undo_stack: VecDeque<Arc<ProjectState>>,
    redo_stack: VecDeque<Arc<ProjectState>>,
    active_tx: Option<ActiveTransaction>,
    active_request: Option<ActiveRequest>,
    autosave_enabled: bool,
    defer_disk_write: bool,
    dirty_on_disk: bool,
    pending_history: Option<(String, String)>,
    last_problems: Vec<ProjectProblem>,
}

impl Session {
    pub fn open(workspace_root: PathBuf) -> Result<Self, CommandError> {
        let projects_dir = std::env::var("VIRGO_PROJECTS_DIR")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| workspace_root.join("projects"));
        fs::create_dir_all(&projects_dir)
            .map_err(|e| CommandError::new(ErrorCode::IoError, e.to_string()))?;

        let (project, project_dir) = Self::load_latest_or_starter(&projects_dir);
        let lock = ProjectLock::acquire(&project_dir).ok();
        let mut history = HistoryStore::open(&project_dir).ok();
        if let Some(ref mut h) = history
            && h.list(1).map(|v| v.is_empty()).unwrap_or(true) {
                let _ = h.record(&project, "system", "Session opened", None);
            }

        Ok(Self {
            workspace_root,
            projects_dir,
            project: Arc::new(project),
            project_dir,
            _lock: lock,
            history,
            undo_stack: VecDeque::new(),
            redo_stack: VecDeque::new(),
            active_tx: None,
            active_request: None,
            autosave_enabled: true,
            defer_disk_write: false,
            dirty_on_disk: false,
            pending_history: None,
            last_problems: Vec::new(),
        })
    }

    fn last_session_meta_path(projects_dir: &Path) -> PathBuf {
        projects_dir.join(".last_session.json")
    }

    fn remember_last_session(&self) {
        let meta = json!({
            "last_project": self.project_dir.to_string_lossy(),
            "schema_version": 2,
            "updated_at": utc_now()
        });
        if let Ok(bytes) = serde_json::to_vec_pretty(&meta) {
            let _ = write_atomic(&Self::last_session_meta_path(&self.projects_dir), &bytes);
        }
    }

    fn load_latest_or_starter(projects_dir: &Path) -> (ProjectState, PathBuf) {
        if let Ok(raw) = fs::read_to_string(Self::last_session_meta_path(projects_dir)) {
            let clean = raw.strip_prefix('\u{feff}').unwrap_or(&raw);
            if let Ok(v) = serde_json::from_str::<Value>(clean)
                && let Some(lp) = v.get("last_project").and_then(Value::as_str) {
                    let p = PathBuf::from(lp);
                    if let Ok(proj) = Self::open_or_migrate_path(&p, projects_dir) {
                        return proj;
                    }
                }
        }

        // Look for most recently modified `.virgo` folder or legacy `*/project.json`.
        let mut candidates: Vec<(std::time::SystemTime, PathBuf)> = Vec::new();
        if let Ok(entries) = fs::read_dir(projects_dir) {
            for e in entries.flatten() {
                let p = e.path();
                if p.is_dir() && p.join("project.json").is_file()
                    && let Ok(mtime) = fs::metadata(p.join("project.json")).and_then(|m| m.modified()) {
                        candidates.push((mtime, p));
                    }
            }
        }
        candidates.sort_by_key(|a| std::cmp::Reverse(a.0));
        for (_, cand) in candidates {
            if let Ok(res) = Self::open_or_migrate_path(&cand, projects_dir) {
                return res;
            }
        }

        let mut starter_proj = starter::build_starter_project(
            "Neon Horizon Session",
            "Synthpop",
            None,
            None,
            None,
            true,
        );
        let dir = projects_dir.join("neon-horizon-session.virgo");
        starter_proj.file_path = Some(dir.to_string_lossy().to_string());
        let _ = write_split_project(&dir, &starter_proj);
        (starter_proj, dir)
    }

    fn open_or_migrate_path(
        path: &Path,
        projects_dir: &Path,
    ) -> Result<(ProjectState, PathBuf), String> {
        if is_split_project_dir(path) {
            let proj = load_any_project(path).map_err(|e| e.to_string())?;
            return Ok((proj, path.to_path_buf()));
        }
        if path.is_file() && path.file_name().and_then(|n| n.to_str()) == Some("project.json") {
            let parent = path.parent().unwrap_or(projects_dir);
            if is_split_project_dir(parent) {
                let proj = load_any_project(parent).map_err(|e| e.to_string())?;
                return Ok((proj, parent.to_path_buf()));
            }
            let slug = parent
                .file_name()
                .and_then(|n| n.to_str())
                .map(slugify_project_name)
                .unwrap_or_else(|| "migrated-session".into());
            let v2_dir = projects_dir.join(format!("{slug}.virgo"));
            if is_split_project_dir(&v2_dir) {
                let proj = load_any_project(&v2_dir).map_err(|e| e.to_string())?;
                return Ok((proj, v2_dir));
            }
            let proj = migrate_v1_to_v2(path, &v2_dir).map_err(|e| e.to_string())?;
            return Ok((proj, v2_dir));
        }
        if path.is_dir() && path.join("project.json").is_file() {
            let slug = path
                .file_name()
                .and_then(|n| n.to_str())
                .map(slugify_project_name)
                .unwrap_or_else(|| "migrated-session".into());
            let v2_dir = projects_dir.join(format!("{slug}.virgo"));
            let proj = migrate_v1_to_v2(path, &v2_dir).map_err(|e| e.to_string())?;
            return Ok((proj, v2_dir));
        }
        if path.is_file() {
            let proj = load_any_project(path).map_err(|e| e.to_string())?;
            let slug = slugify_project_name(&proj.name);
            let v2_dir = projects_dir.join(format!("{slug}.virgo"));
            write_split_project(&v2_dir, &proj).map_err(|e| e.to_string())?;
            return Ok((proj, v2_dir));
        }
        Err(format!("Unsupported project path: {}", path.display()))
    }

    pub fn workspace_root(&self) -> &Path {
        &self.workspace_root
    }

    pub fn projects_dir(&self) -> &Path {
        &self.projects_dir
    }

    pub fn project_dir(&self) -> &Path {
        &self.project_dir
    }

    pub fn project(&self) -> &ProjectState {
        &self.project
    }

    /// Returns the staged draft project while inside an active transaction, or the committed project otherwise.
    pub fn working_project(&self) -> &ProjectState {
        self.active_tx.as_ref().map_or(&self.project, |tx| &tx.draft)
    }

    pub fn can_undo(&self) -> bool {
        !self.undo_stack.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.redo_stack.is_empty()
    }

    pub fn in_transaction(&self) -> bool {
        self.active_tx.is_some()
    }

    pub fn set_autosave_enabled(&mut self, enabled: bool) {
        self.autosave_enabled = enabled;
    }

    pub fn autosave_enabled(&self) -> bool {
        self.autosave_enabled
    }

    /// Returns `true` when in-memory edits have not yet been flushed to split-folder JSON on disk.
    pub fn is_dirty(&self) -> bool {
        self.dirty_on_disk
    }

    /// Execute a command with optional deferred disk persistence (used by desktop live UI drags
    /// so rapid fader/knob moves return in `< 0.2 ms` and coalesce into a single debounced write).
    pub fn execute_deferred(
        &mut self,
        req: CommandRequest,
        source: CommandSource,
    ) -> Result<CommandResponse, CommandError> {
        let prev = self.defer_disk_write;
        self.defer_disk_write = true;
        let res = self.execute(req, source);
        self.defer_disk_write = prev;
        res
    }

    /// Flush any deferred in-memory autosave + SQLite history entry to disk atomically.
    /// Returns `Ok(true)` if a write was actually performed.
    /// When `autosave_enabled` is `false`, `dirty_on_disk` intentionally stays `true` until
    /// manual `project.save` or re-enabling Auto-Save.
    pub fn flush_to_disk(&mut self) -> Result<bool, CommandError> {
        if !self.dirty_on_disk {
            return Ok(false);
        }
        if !self.autosave_enabled {
            return Ok(false);
        }
        if let Some((src, summary)) = self.pending_history.take()
            && let Some(ref mut hist) = self.history
        {
            let _ = hist.record(&self.project, &src, &summary, None);
        }
        write_split_project(&self.project_dir, &self.project)
            .map_err(|e| CommandError::new(ErrorCode::IoError, e.to_string()))?;
        self.remember_last_session();
        self.dirty_on_disk = false;
        Ok(true)
    }

    pub fn last_problems(&self) -> &[ProjectProblem] {
        &self.last_problems
    }

    pub fn begin_request(&mut self, request_id: String, label: String) {
        self.active_request = Some(ActiveRequest {
            id: request_id,
            label,
            pushed_undo: false,
        });
    }

    pub fn end_request(&mut self) {
        self.active_request = None;
    }

    /// Hot-reload external edits from disk (`MySong.virgo/`), writing `problems.txt`
    /// while keeping the last valid live state active if any JSON file has errors.
    pub fn reload_from_disk_if_valid(&mut self) -> Result<bool, CommandError> {
        if !is_split_project_dir(&self.project_dir) {
            return Ok(false);
        }
        let (maybe_proj, problems) = load_split_project(&self.project_dir, true)
            .map_err(|e| CommandError::new(ErrorCode::IoError, e.to_string()))?;
        self.last_problems = problems;
        let Some(mut loaded) = maybe_proj else {
            return Ok(false);
        };
        if loaded == *self.project {
            return Ok(false);
        }
        loaded.version = self.project.version + 1;
        loaded.updated_at = utc_now();
        self.commit_next_state(
            loaded,
            CommandSource::Watcher,
            "Reloaded external file edit(s)",
            true,
            None,
            false, // already on disk
        )?;
        Ok(true)
    }

    fn enforce_permissions(
        &self,
        spec_id: &str,
        category: CommandCategory,
        mutates: bool,
        agent_allowed: bool,
        params: &Map<String, Value>,
        source: CommandSource,
    ) -> Result<(), CommandError> {
        if source != CommandSource::Mcp {
            return Ok(());
        }
        if !agent_allowed {
            return Err(CommandError::new(
                ErrorCode::PermissionDenied,
                format!("Command '{spec_id}' is not permitted for MCP agents"),
            ));
        }
        if !mutates {
            return Ok(());
        }
        match self.project.permissions.mode {
            AgentPermissionMode::ReadOnly => Err(CommandError::new(
                ErrorCode::PermissionDenied,
                "Project agent permission mode is 'read_only'",
            )),
            AgentPermissionMode::MixOnly => {
                if matches!(
                    category,
                    CommandCategory::Mix
                        | CommandCategory::Transport
                        | CommandCategory::History
                        | CommandCategory::Transaction
                        | CommandCategory::Plugins
                ) {
                    Ok(())
                } else {
                    Err(CommandError::new(
                        ErrorCode::PermissionDenied,
                        format!(
                            "Command '{spec_id}' blocked: project agent permission mode is 'mix_only'"
                        ),
                    ))
                }
            }
            AgentPermissionMode::SelectedTrack => {
                if matches!(
                    category,
                    CommandCategory::History | CommandCategory::Transaction | CommandCategory::Transport
                ) {
                    return Ok(());
                }
                let tid = params.get("track_id").and_then(Value::as_str);
                match tid {
                    Some(id)
                        if self
                            .project
                            .permissions
                            .allowed_track_ids
                            .iter()
                            .any(|a| a == id) =>
                    {
                        Ok(())
                    }
                    _ => Err(CommandError::new(
                        ErrorCode::PermissionDenied,
                        "Command blocked: project agent permission mode is 'selected_track' and target track is not allowlisted",
                    )),
                }
            }
            AgentPermissionMode::FullArrangement => Ok(()),
        }
    }

    fn check_path_params(
        &self,
        spec: &crate::commands::CommandSpec,
        params: &Map<String, Value>,
    ) -> Result<(), CommandError> {
        for ps in spec.params {
            if let ParamType::Path(scope) = ps.param_type
                && let Some(raw) = params.get(ps.name).and_then(Value::as_str) {
                    if raw.trim().is_empty() {
                        continue;
                    }
                    let root = match scope {
                        PathScope::Projects => &self.projects_dir,
                        PathScope::Workspace => &self.workspace_root,
                        PathScope::Exports => &self.project_dir,
                        PathScope::ExternalImport => continue,
                    };
                    confine_path(root, Path::new(raw)).map_err(|e| {
                        CommandError::new(ErrorCode::PathOutOfBounds, e.to_string())
                    })?;
                }
        }
        Ok(())
    }

    fn commit_next_state(
        &mut self,
        mut next: ProjectState,
        source: CommandSource,
        summary: &str,
        push_undo: bool,
        request_id: Option<&str>,
        write_to_disk: bool,
    ) -> Result<(), CommandError> {
        if let Err(issues) = next.validate() {
            return Err(CommandError::with_details(
                ErrorCode::ValidationFailed,
                format!("Project validation failed ({} issue(s))", issues.len()),
                serde_json::to_value(issues).unwrap_or(Value::Null),
            ));
        }
        next.version = self.project.version + 1;
        next.updated_at = utc_now();
        next.file_path = Some(self.project_dir.to_string_lossy().to_string());

        let effective_req = request_id
            .map(String::from)
            .or_else(|| self.active_request.as_ref().map(|r| r.id.clone()));

        if push_undo {
            let should_push = match (&mut self.active_request, &effective_req) {
                (Some(req), Some(eid)) if req.id == *eid => {
                    if req.pushed_undo {
                        false
                    } else {
                        req.pushed_undo = true;
                        true
                    }
                }
                _ => true,
            };
            if should_push {
                self.undo_stack.push_back(Arc::clone(&self.project));
                while self.undo_stack.len() > MAX_UNDO {
                    self.undo_stack.pop_front();
                }
                self.redo_stack.clear();
            }
        }

        self.project = Arc::new(next);

        if self.defer_disk_write && write_to_disk {
            // Coalesce high-frequency UI slider edits: defer SQLite snapshot & split-folder write
            // until the background autosave debouncer calls `flush_to_disk()`.
            let hist_summary = self
                .active_request
                .as_ref()
                .map(|r| r.label.clone())
                .unwrap_or_else(|| summary.to_string());
            self.pending_history = Some((source.as_str().to_string(), hist_summary));
            self.dirty_on_disk = true;
            return Ok(());
        }

        if let Some(ref mut hist) = self.history {
            let hist_summary = self
                .active_request
                .as_ref()
                .map(|r| r.label.as_str())
                .unwrap_or(summary);
            let _ = hist.record(
                &self.project,
                source.as_str(),
                hist_summary,
                effective_req.as_deref(),
            );
        }
        self.pending_history = None;

        if write_to_disk {
            if self.autosave_enabled {
                write_split_project(&self.project_dir, &self.project)
                    .map_err(|e| CommandError::new(ErrorCode::IoError, e.to_string()))?;
                self.remember_last_session();
                self.dirty_on_disk = false;
            } else {
                self.dirty_on_disk = true;
            }
        }
        Ok(())
    }

    /// Validate a [`CommandRequest`] against `COMMAND_SPECS`, optimistic revision,
    /// agent permission mode, and `ParamType::Path` confinement without executing it.
    ///
    /// Used both internally by [`Session::execute`] and by host-runtime command dispatchers
    /// (`plugin.*`, `comp.flatten`, `vocal.*`, `ai_producer.*`, `project.import_external`).
    pub fn validate_request(
        &self,
        req: &CommandRequest,
        source: CommandSource,
    ) -> Result<&'static crate::commands::CommandSpec, CommandError> {
        let Some(spec) = find_spec(&req.id) else {
            return Err(CommandError::new(
                ErrorCode::UnknownCommand,
                format!("Unknown command '{}'", req.id),
            ));
        };

        // Check required params & reject unexpected unknown params.
        for ps in spec.params {
            if ps.required && !req.params.contains_key(ps.name) {
                return Err(CommandError::new(
                    ErrorCode::InvalidParams,
                    format!("Missing required parameter '{}' for '{}'", ps.name, req.id),
                ));
            }
        }
        for key in req.params.keys() {
            if !spec.params.iter().any(|p| p.name == key) {
                return Err(CommandError::new(
                    ErrorCode::InvalidParams,
                    format!("Unknown parameter '{key}' for '{}'", req.id),
                ));
            }
        }

        // Optimistic concurrency check.
        if let Some(exp) = req.expected_revision {
            let cur = self
                .active_tx
                .as_ref()
                .map(|tx| tx.draft.version)
                .unwrap_or(self.project.version);
            if exp != cur {
                return Err(CommandError::with_details(
                    ErrorCode::RevisionConflict,
                    format!("Expected revision {exp}, but current revision is {cur}"),
                    json!({ "expected_revision": exp, "current_revision": cur }),
                ));
            }
        }

        self.enforce_permissions(
            spec.id,
            spec.category,
            spec.mutates,
            spec.agent_allowed,
            &req.params,
            source,
        )?;
        self.check_path_params(spec, &req.params)?;
        Ok(spec)
    }

    /// Unified execution entry point for UI, CLI, and MCP.
    pub fn execute(
        &mut self,
        req: CommandRequest,
        source: CommandSource,
    ) -> Result<CommandResponse, CommandError> {
        let _spec = self.validate_request(&req, source)?;

        match req.id.as_str() {
            "project.inspect" => {
                let compact = req
                    .params
                    .get("compact")
                    .and_then(Value::as_bool)
                    .unwrap_or(true);
                let target = self
                    .active_tx
                    .as_ref()
                    .map(|tx| &tx.draft)
                    .unwrap_or(&self.project);
                let val = if compact {
                    target.to_compact_value()
                } else {
                    serde_json::to_value(target)
                }
                .map_err(|e| CommandError::new(ErrorCode::InternalError, e.to_string()))?;
                Ok(self.make_response(
                    "Inspected project",
                    json!({
                        "project": val,
                        "project_dir": self.project_dir.to_string_lossy(),
                        "problems": self.last_problems,
                        "autosave_enabled": self.autosave_enabled
                    }),
                ))
            }
            "project.list" => {
                let projects = self.list_saved_projects();
                Ok(self.make_response("Listed saved projects", json!({ "projects": projects })))
            }
            "project.create" => {
                if self.active_tx.is_some() {
                    return Err(CommandError::new(
                        ErrorCode::TransactionActive,
                        "Cannot create project while a transaction is open",
                    ));
                }
                let name = req
                    .params
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("New Session");
                let genre = req
                    .params
                    .get("genre")
                    .and_then(Value::as_str)
                    .unwrap_or("Synthpop");
                let bpm = req.params.get("bpm").and_then(Value::as_f64);
                let key = req.params.get("key").and_then(Value::as_str);
                let scale = req.params.get("scale").and_then(Value::as_str);
                let with_starter = req
                    .params
                    .get("with_starter_tracks")
                    .and_then(Value::as_bool)
                    .unwrap_or(true);

                let mut proj = starter::build_starter_project(name, genre, bpm, key, scale, with_starter);
                let base_slug = slugify_project_name(&proj.name);
                let mut candidate = self.projects_dir.join(format!("{base_slug}.virgo"));
                let mut idx = 2u32;
                while candidate.exists() {
                    candidate = self.projects_dir.join(format!("{base_slug}_{idx}.virgo"));
                    idx += 1;
                }
                proj.file_path = Some(candidate.to_string_lossy().to_string());
                write_split_project(&candidate, &proj)
                    .map_err(|e| CommandError::new(ErrorCode::IoError, e.to_string()))?;
                self.switch_project_context(proj, candidate, source, &format!("Created {genre} project '{name}'"))?;
                Ok(self.make_response(
                    &format!("Created {genre} project '{name}'"),
                    json!({ "project": *self.project }),
                ))
            }
            "project.save" => {
                if let Some(p_str) = req.params.get("project_path").and_then(Value::as_str)
                    && !p_str.trim().is_empty() {
                        let target = confine_path(&self.projects_dir, Path::new(p_str))
                            .map_err(|e| CommandError::new(ErrorCode::PathOutOfBounds, e.to_string()))?;
                        let dir = if target.extension().and_then(|e| e.to_str()) == Some("json") {
                            target.parent().unwrap_or(&self.projects_dir).to_path_buf()
                        } else {
                            target
                        };
                        self.project_dir = dir;
                    }
                write_split_project(&self.project_dir, &self.project)
                    .map_err(|e| CommandError::new(ErrorCode::IoError, e.to_string()))?;
                if let Some(ref mut hist) = self.history {
                    let (src, label) = self
                        .pending_history
                        .take()
                        .unwrap_or_else(|| (source.as_str().to_string(), "Manual save checkpoint".to_string()));
                    let _ = hist.record(&self.project, &src, &label, None);
                } else {
                    self.pending_history = None;
                }
                self.remember_last_session();
                self.dirty_on_disk = false;
                Ok(self.make_response(
                    &format!("Saved project to {}", self.project_dir.display()),
                    json!({ "file_path": self.project_dir.to_string_lossy(), "project": *self.project }),
                ))
            }
            "project.load" => {
                if self.active_tx.is_some() {
                    return Err(CommandError::new(
                        ErrorCode::TransactionActive,
                        "Commit or rollback active transaction before loading another project",
                    ));
                }
                let raw_path = req
                    .params
                    .get("project_path")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let resolved = confine_path(&self.projects_dir, Path::new(raw_path))
                    .map_err(|e| CommandError::new(ErrorCode::PathOutOfBounds, e.to_string()))?;
                let (proj, dir) = Self::open_or_migrate_path(&resolved, &self.projects_dir)
                    .map_err(|e| CommandError::new(ErrorCode::NotFound, e))?;
                let title = proj.name.clone();
                self.switch_project_context(proj, dir, source, &format!("Loaded project '{title}'"))?;
                Ok(self.make_response(
                    &format!("Loaded project '{title}'"),
                    json!({ "project": *self.project }),
                ))
            }
            "project.export_virgodaw" => {
                let stem = req
                    .params
                    .get("export_name")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                    .map(slugify_project_name)
                    .unwrap_or_else(|| slugify_project_name(&self.project.name));
                let dest = self
                    .project_dir
                    .join("exports")
                    .join(format!("{stem}.virgodaw"));
                let written = export_virgodaw_archive(&self.project_dir, &self.project, &dest)
                    .map_err(|e| CommandError::new(ErrorCode::IoError, e.to_string()))?;
                Ok(self.make_response(
                    &format!("Exported {stem}.virgodaw"),
                    json!({ "virgodaw_path": written.to_string_lossy() }),
                ))
            }
            "project.set_permissions" => {
                let mode_str = req
                    .params
                    .get("mode")
                    .and_then(Value::as_str)
                    .unwrap_or("full_arrangement");
                let mode = match mode_str {
                    "read_only" => AgentPermissionMode::ReadOnly,
                    "mix_only" => AgentPermissionMode::MixOnly,
                    "selected_track" => AgentPermissionMode::SelectedTrack,
                    "full_arrangement" => AgentPermissionMode::FullArrangement,
                    other => {
                        return Err(CommandError::new(
                            ErrorCode::InvalidParams,
                            format!("Unknown permission mode '{other}'"),
                        ));
                    }
                };
                let allowed: Vec<String> = req
                    .params
                    .get("allowed_track_ids")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .map(String::from)
                            .collect()
                    })
                    .unwrap_or_default();
                let mut next = (*self.project).clone();
                next.permissions.mode = mode;
                next.permissions.allowed_track_ids = allowed;
                self.commit_next_state(
                    next,
                    source,
                    &format!("Set agent permissions to {mode_str}"),
                    false,
                    req.request_id.as_deref(),
                    true,
                )?;
                Ok(self.make_response(
                    &format!("Agent permission mode set to {mode_str}"),
                    json!({ "permissions": self.project.permissions }),
                ))
            }
            "tx.begin" => {
                if self.active_tx.is_some() {
                    return Err(CommandError::new(
                        ErrorCode::TransactionActive,
                        "A transaction is already active; commit or rollback first",
                    ));
                }
                let label = req
                    .params
                    .get("label")
                    .and_then(Value::as_str)
                    .unwrap_or("Atomic transaction")
                    .to_string();
                self.active_tx = Some(ActiveTransaction {
                    label: label.clone(),
                    base_revision: self.project.version,
                    draft: (*self.project).clone(),
                    staged_steps: 0,
                });
                Ok(self.make_response(
                    &format!("Transaction started: {label}"),
                    json!({ "base_revision": self.project.version, "label": label }),
                ))
            }
            "tx.commit" => {
                let Some(tx) = self.active_tx.take() else {
                    return Err(CommandError::new(
                        ErrorCode::NoActiveTransaction,
                        "No active transaction to commit",
                    ));
                };
                let summary = req
                    .params
                    .get("summary")
                    .and_then(Value::as_str)
                    .unwrap_or(&tx.label)
                    .to_string();
                if let Err(err) = self.commit_next_state(
                    tx.draft.clone(),
                    source,
                    &summary,
                    true,
                    req.request_id.as_deref(),
                    true,
                ) {
                    // Restore draft on validation failure so caller can fix or rollback.
                    self.active_tx = Some(tx);
                    return Err(err);
                }
                Ok(self.make_response(
                    &summary,
                    json!({
                        "committed_steps": tx.staged_steps,
                        "base_revision": tx.base_revision,
                        "project": *self.project
                    }),
                ))
            }
            "tx.rollback" => {
                let Some(tx) = self.active_tx.take() else {
                    return Err(CommandError::new(
                        ErrorCode::NoActiveTransaction,
                        "No active transaction to rollback",
                    ));
                };
                Ok(self.make_response(
                    &format!("Rolled back transaction '{}'", tx.label),
                    json!({ "discarded_steps": tx.staged_steps, "project": *self.project }),
                ))
            }
            "history.undo" => {
                if self.active_tx.is_some() {
                    return Err(CommandError::new(
                        ErrorCode::TransactionActive,
                        "Cannot undo while a transaction is active; use tx.rollback",
                    ));
                }
                let Some(prev) = self.undo_stack.pop_back() else {
                    return Ok(self.make_response(
                        "Nothing to undo",
                        json!({ "ok": false, "project": *self.project }),
                    ));
                };
                self.redo_stack.push_back(Arc::clone(&self.project));
                let mut restored = (*prev).clone();
                restored.version = self.project.version + 1;
                restored.updated_at = utc_now();
                self.project = Arc::new(restored);
                if self.autosave_enabled {
                    write_split_project(&self.project_dir, &self.project)
                        .map_err(|e| CommandError::new(ErrorCode::IoError, e.to_string()))?;
                    self.remember_last_session();
                    self.dirty_on_disk = false;
                } else {
                    self.dirty_on_disk = true;
                }
                Ok(self.make_response("Undo", json!({ "ok": true, "project": *self.project })))
            }
            "history.redo" => {
                if self.active_tx.is_some() {
                    return Err(CommandError::new(
                        ErrorCode::TransactionActive,
                        "Cannot redo while a transaction is active",
                    ));
                }
                let Some(nxt) = self.redo_stack.pop_back() else {
                    return Ok(self.make_response(
                        "Nothing to redo",
                        json!({ "ok": false, "project": *self.project }),
                    ));
                };
                self.undo_stack.push_back(Arc::clone(&self.project));
                let mut restored = (*nxt).clone();
                restored.version = self.project.version + 1;
                restored.updated_at = utc_now();
                self.project = Arc::new(restored);
                if self.autosave_enabled {
                    write_split_project(&self.project_dir, &self.project)
                        .map_err(|e| CommandError::new(ErrorCode::IoError, e.to_string()))?;
                    self.remember_last_session();
                    self.dirty_on_disk = false;
                } else {
                    self.dirty_on_disk = true;
                }
                Ok(self.make_response("Redo", json!({ "ok": true, "project": *self.project })))
            }
            "history.list" => {
                let limit = req
                    .params
                    .get("limit")
                    .and_then(Value::as_u64)
                    .unwrap_or(40) as usize;
                let entries = self
                    .history
                    .as_ref()
                    .and_then(|h| h.list(limit).ok())
                    .unwrap_or_default();
                Ok(self.make_response("Listed version history", json!({ "entries": entries })))
            }
            "history.restore" => {
                if self.active_tx.is_some() {
                    return Err(CommandError::new(
                        ErrorCode::TransactionActive,
                        "Cannot restore history snapshot while a transaction is open",
                    ));
                }
                let entry_id = req
                    .params
                    .get("entry_id")
                    .and_then(Value::as_i64)
                    .ok_or_else(|| {
                        CommandError::new(ErrorCode::InvalidParams, "entry_id must be integer")
                    })?;
                let loaded = self
                    .history
                    .as_ref()
                    .ok_or_else(|| CommandError::new(ErrorCode::IoError, "History store unavailable"))?
                    .load_entry(entry_id)
                    .map_err(|e| CommandError::new(ErrorCode::NotFound, e.to_string()))?;
                self.commit_next_state(
                    loaded,
                    source,
                    &format!("Restored history snapshot #{entry_id}"),
                    true,
                    req.request_id.as_deref(),
                    true,
                )?;
                Ok(self.make_response(
                    &format!("Restored history snapshot #{entry_id}"),
                    json!({ "project": *self.project }),
                ))
            }
            "vault.search" => {
                let q = req
                    .params
                    .get("query")
                    .and_then(Value::as_str)
                    .unwrap_or("virgo-studio");
                let limit = req
                    .params
                    .get("limit")
                    .and_then(Value::as_u64)
                    .unwrap_or(8) as usize;
                let res = vault::search_music_memory(&self.workspace_root, q, limit);
                Ok(self.make_response("Searched Markdown Vault", res))
            }
            "vault.save_recipe" => {
                let title = req
                    .params
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("Recipe");
                let save_hub = req
                    .params
                    .get("save_song_hub")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let notes = req
                    .params
                    .get("notes")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let res = if save_hub {
                    vault::save_song_project_hub(&self.workspace_root, &self.project, notes)
                } else {
                    let rtype = req
                        .params
                        .get("recipe_type")
                        .and_then(Value::as_str)
                        .unwrap_or("synth_patch");
                    let genre = req
                        .params
                        .get("genre")
                        .and_then(Value::as_str)
                        .unwrap_or(&self.project.genre);
                    let payload = req
                        .params
                        .get("payload")
                        .cloned()
                        .unwrap_or_else(|| json!({}));
                    vault::save_preset_or_recipe(
                        &self.workspace_root,
                        title,
                        rtype,
                        genre,
                        &payload,
                        notes,
                    )
                };
                Ok(self.make_response("Saved Vault note", res))
            }
            "vault.log_session" => {
                let summary = req
                    .params
                    .get("summary")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let domain = req
                    .params
                    .get("domain")
                    .and_then(Value::as_str)
                    .unwrap_or("music");
                let end_session = req
                    .params
                    .get("end_session")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let res = vault::log_song_session(
                    &self.workspace_root,
                    summary,
                    domain,
                    source.as_str(),
                    end_session,
                );
                Ok(self.make_response("Logged Vault session", res))
            }
            "assets.list" => {
                let res = assets::list_custom_assets(&self.workspace_root);
                Ok(self.make_response("Listed custom assets", res))
            }
            "plugin.list"
            | "plugin.scan"
            | "plugin.load"
            | "plugin.remove"
            | "plugin.get_params"
            | "plugin.set_param"
            | "plugin.save_state"
            | "comp.flatten"
            | "project.import_external"
            | "vocal.list_voicebanks"
            | "vocal.generate_harmony"
            | "ai_producer.propose"
            | "ai_producer.apply"
            | "ai_producer.discard" => Err(CommandError::new(
                ErrorCode::ValidationFailed,
                format!(
                    "Command '{}' requires the live Virgo Studio desktop runtime (connect MCP with `--attach`)",
                    req.id
                ),
            )),
            // All project-mutating commands below execute against `tx.draft` when inside a transaction
            // or against a fresh clone committed atomically otherwise.
            _ => self.execute_project_mutation(req, source),
        }
    }

    fn execute_project_mutation(
        &mut self,
        req: CommandRequest,
        source: CommandSource,
    ) -> Result<CommandResponse, CommandError> {
        let mut working = if let Some(ref tx) = self.active_tx {
            tx.draft.clone()
        } else {
            (*self.project).clone()
        };

        let (summary, data, push_undo) = match req.id.as_str() {
            "project.replace" => {
                let raw_proj = req
                    .params
                    .get("project")
                    .cloned()
                    .ok_or_else(|| CommandError::new(ErrorCode::InvalidParams, "Missing project"))?;
                let parsed: ProjectState = serde_json::from_value(raw_proj).map_err(|e| {
                    CommandError::new(ErrorCode::ValidationFailed, format!("Invalid project: {e}"))
                })?;
                let push = req
                    .params
                    .get("push_undo")
                    .and_then(Value::as_bool)
                    .unwrap_or(true);
                let sum = req
                    .params
                    .get("summary")
                    .and_then(Value::as_str)
                    .unwrap_or("Updated project")
                    .to_string();
                working = parsed;
                let data = json!({ "project": working });
                (sum, data, push)
            }
            "transport.update" => {
                let updates = req
                    .params
                    .get("updates")
                    .and_then(Value::as_object)
                    .ok_or_else(|| {
                        CommandError::new(ErrorCode::InvalidParams, "updates must be object")
                    })?;
                let mut cur = serde_json::to_value(&working.transport)
                    .map_err(|e| CommandError::new(ErrorCode::InternalError, e.to_string()))?;
                if let Some(obj) = cur.as_object_mut() {
                    for (k, v) in updates {
                        obj.insert(k.clone(), v.clone());
                    }
                }
                working.transport = serde_json::from_value(cur).map_err(|e| {
                    CommandError::new(ErrorCode::ValidationFailed, format!("Invalid transport: {e}"))
                })?;
                let data = json!({ "transport": working.transport });
                ("Updated transport settings".to_string(), data, true)
            }
            "tempo.set_map" => {
                if let Some(tm_val) = req.params.get("tempo_map").cloned() {
                    let mut parsed: Vec<virgo_model::TempoChange> =
                        serde_json::from_value(tm_val).map_err(|e| {
                            CommandError::new(
                                ErrorCode::ValidationFailed,
                                format!("Invalid tempo_map: {e}"),
                            )
                        })?;
                    for pt in &mut parsed {
                        pt.beat = if pt.beat.is_finite() {
                            pt.beat.max(0.0)
                        } else {
                            0.0
                        };
                        pt.bpm = if pt.bpm.is_finite() {
                            pt.bpm.clamp(20.0, 300.0)
                        } else {
                            working.transport.bpm.clamp(20.0, 300.0)
                        };
                    }
                    parsed.sort_by(|a, b| a.beat.total_cmp(&b.beat));
                    working.transport.tempo_map = parsed;
                }
                if let Some(ts_val) = req.params.get("time_sig_map").cloned() {
                    let mut parsed: Vec<virgo_model::TimeSignatureChange> =
                        serde_json::from_value(ts_val).map_err(|e| {
                            CommandError::new(
                                ErrorCode::ValidationFailed,
                                format!("Invalid time_sig_map: {e}"),
                            )
                        })?;
                    for m in &mut parsed {
                        m.bar = m.bar.max(1);
                        m.numerator = m.numerator.clamp(1, 32);
                        if !matches!(m.denominator, 1 | 2 | 4 | 8 | 16 | 32) {
                            m.denominator = 4;
                        }
                    }
                    parsed.sort_by_key(|m| m.bar);
                    working.transport.time_sig_map = parsed;
                }
                let data = json!({
                    "tempo_map": working.transport.tempo_map,
                    "time_sig_map": working.transport.time_sig_map
                });
                (
                    format!(
                        "Updated tempo/meter map ({} tempo pts, {} meter pts)",
                        working.transport.tempo_map.len(),
                        working.transport.time_sig_map.len()
                    ),
                    data,
                    true,
                )
            }
            "track.add" => {
                let name = req
                    .params
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("Track")
                    .to_string();
                let ttype = req
                    .params
                    .get("track_type")
                    .and_then(Value::as_str)
                    .unwrap_or("midi")
                    .to_string();
                let bus = req
                    .params
                    .get("bus")
                    .and_then(Value::as_str)
                    .map(String::from)
                    .unwrap_or_else(|| match ttype.as_str() {
                        "drums" => "drums".into(),
                        "audio" => "vocals".into(),
                        _ => "instruments".into(),
                    });
                let color = req
                    .params
                    .get("color")
                    .and_then(Value::as_str)
                    .map(String::from)
                    .unwrap_or_else(|| {
                        TRACK_COLORS[working.tracks.len() % TRACK_COLORS.len()].to_string()
                    });
                let preset_name_param = req.params.get("preset_name").and_then(Value::as_str);
                let preset_name = preset_name_param.unwrap_or("Synthpop Poly Saw");
                let drum_kit = req
                    .params
                    .get("drum_kit")
                    .and_then(Value::as_str)
                    .or(if ttype == "drums" { preset_name_param } else { None })
                    .unwrap_or("synthpop_80s");
                let sf2_program = req
                    .params
                    .get("sf2_program")
                    .and_then(Value::as_i64)
                    .unwrap_or(0) as i32;

                let (inst, seq) = match ttype.as_str() {
                    "drums" => (
                        InstrumentConfig {
                            engine: "drums".into(),
                            preset_name: drum_kit.into(),
                            drum_kit: drum_kit.into(),
                            ..InstrumentConfig::default()
                        },
                        Some(starter::make_default_step_seq(16, &working.genre)),
                    ),
                    "sf2" => (
                        InstrumentConfig {
                            engine: "sf2".into(),
                            preset_name: preset_name.into(),
                            sf2_program,
                            ..InstrumentConfig::default()
                        },
                        None,
                    ),
                    "audio" => (
                        InstrumentConfig {
                            engine: "audio".into(),
                            preset_name: "Vocal Studio".into(),
                            ..InstrumentConfig::default()
                        },
                        None,
                    ),
                    _ => (
                        InstrumentConfig {
                            engine: "synth".into(),
                            preset_name: preset_name.into(),
                            synth: presets::synth_preset_params(preset_name).unwrap_or_default(),
                            ..InstrumentConfig::default()
                        },
                        None,
                    ),
                };

                let trk = Track {
                    id: new_id("trk"),
                    name: name.clone(),
                    track_type: ttype.clone(),
                    bus,
                    color,
                    instrument: inst,
                    step_sequencer: seq,
                    ..Track::default()
                };
                let data = json!({ "track": trk });
                working.tracks.push(trk);
                (format!("Added {ttype} track '{name}'"), data, true)
            }
            "track.delete" => {
                let tid = req_str(&req.params, "track_id")?;
                let before = working.tracks.len();
                working.tracks.retain(|t| t.id != tid);
                if working.tracks.len() == before {
                    return Err(CommandError::new(
                        ErrorCode::NotFound,
                        format!("Track '{tid}' not found"),
                    ));
                }
                (
                    format!("Deleted track {tid}"),
                    json!({ "deleted_track_id": tid }),
                    true,
                )
            }
            "track.mixer" => {
                let tid = req_str(&req.params, "track_id")?;
                let updates = req
                    .params
                    .get("updates")
                    .and_then(Value::as_object)
                    .ok_or_else(|| {
                        CommandError::new(ErrorCode::InvalidParams, "updates must be object")
                    })?;
                let trk = find_track_mut(&mut working, tid)?;
                if let Some(v) = updates.get("name").and_then(Value::as_str) {
                    trk.name = v.to_string();
                }
                if let Some(v) = updates.get("color").and_then(Value::as_str) {
                    trk.color = v.to_string();
                }
                if let Some(v) = updates.get("bus").and_then(Value::as_str) {
                    trk.bus = v.to_string();
                }
                if let Some(v) = updates.get("group_id") {
                    trk.group_id = v.as_str().map(String::from);
                }
                if let Some(v) = updates.get("volume").and_then(Value::as_f64) {
                    trk.volume = v.clamp(0.0, 1.5);
                }
                if let Some(v) = updates.get("pan").and_then(Value::as_f64) {
                    trk.pan = v.clamp(-1.0, 1.0);
                }
                if let Some(v) = updates.get("mute").and_then(Value::as_bool) {
                    trk.mute = v;
                }
                if let Some(v) = updates.get("solo").and_then(Value::as_bool) {
                    trk.solo = v;
                }
                if let Some(v) = updates.get("armed").and_then(Value::as_bool) {
                    trk.armed = v;
                }
                if let Some(v) = updates.get("send_reverb").and_then(Value::as_f64) {
                    trk.send_reverb = v.clamp(0.0, 1.0);
                }
                if let Some(v) = updates.get("send_delay").and_then(Value::as_f64) {
                    trk.send_delay = v.clamp(0.0, 1.0);
                }
                let name = trk.name.clone();
                let data = json!({ "track": trk });
                (format!("Updated mixer channel '{name}'"), data, true)
            }
            "track.instrument" => {
                let tid = req_str(&req.params, "track_id")?;
                let trk = find_track_mut(&mut working, tid)?;
                if let Some(e) = req.params.get("engine").and_then(Value::as_str) {
                    trk.instrument.engine = e.to_string();
                }
                if let Some(p) = req.params.get("preset_name").and_then(Value::as_str) {
                    trk.instrument.preset_name = p.to_string();
                    if let Some(sp) = presets::synth_preset_params(p) {
                        trk.instrument.synth = sp;
                    }
                }
                if let Some(k) = req.params.get("drum_kit").and_then(Value::as_str) {
                    trk.instrument.drum_kit = k.to_string();
                }
                if let Some(s) = req.params.get("sf2_path").and_then(Value::as_str) {
                    trk.instrument.sf2_path = Some(s.to_string());
                }
                if let Some(b) = req.params.get("sf2_bank").and_then(Value::as_i64) {
                    trk.instrument.sf2_bank = b as i32;
                }
                if let Some(pr) = req.params.get("sf2_program").and_then(Value::as_i64) {
                    trk.instrument.sf2_program = pr as i32;
                }
                if let Some(sp) = req.params.get("sample_path").and_then(Value::as_str) {
                    trk.instrument.sample_path = Some(sp.to_string());
                }
                if let Some(rn) = req.params.get("sample_root_note").and_then(Value::as_i64) {
                    trk.instrument.sample_root_note = rn as i32;
                }
                let sum = format!(
                    "Changed instrument on '{}' to {}",
                    trk.name, trk.instrument.preset_name
                );
                let data = json!({ "track": trk });
                (sum, data, true)
            }
            "track.synth" => {
                let tid = req_str(&req.params, "track_id")?;
                let updates = req
                    .params
                    .get("updates")
                    .and_then(Value::as_object)
                    .ok_or_else(|| {
                        CommandError::new(ErrorCode::InvalidParams, "updates must be object")
                    })?;
                let trk = find_track_mut(&mut working, tid)?;
                let mut cur = serde_json::to_value(&trk.instrument.synth)
                    .map_err(|e| CommandError::new(ErrorCode::InternalError, e.to_string()))?;
                if let Some(obj) = cur.as_object_mut() {
                    for (k, v) in updates {
                        obj.insert(k.clone(), v.clone());
                    }
                }
                trk.instrument.synth = serde_json::from_value::<SynthParams>(cur).map_err(|e| {
                    CommandError::new(ErrorCode::ValidationFailed, format!("Invalid synth: {e}"))
                })?;
                let sum = format!("Updated synth parameters on '{}'", trk.name);
                let data = json!({ "synth": trk.instrument.synth });
                (sum, data, true)
            }
            "track.fx" => {
                let tid = req_str(&req.params, "track_id")?;
                let fx_type = req_str(&req.params, "fx_type")?.to_string();
                let enabled = req
                    .params
                    .get("enabled")
                    .and_then(Value::as_bool)
                    .unwrap_or(true);
                let fx_id = req.params.get("fx_id").and_then(Value::as_str);
                let remove = req
                    .params
                    .get("remove")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let fx_params = req.params.get("params").and_then(Value::as_object);

                let list = if tid == "master" {
                    &mut working.master_fx
                } else {
                    &mut find_track_mut(&mut working, tid)?.fx
                };

                if remove {
                    list.retain(|m| {
                        if let Some(fid) = fx_id {
                            m.id != fid
                        } else {
                            m.fx_type != fx_type
                        }
                    });
                } else if let Some(existing) = list.iter_mut().find(|m| {
                    if let Some(fid) = fx_id {
                        m.id == fid
                    } else {
                        m.fx_type == fx_type
                    }
                }) {
                    existing.enabled = enabled;
                    if let Some(p) = fx_params {
                        for (k, v) in p {
                            existing.params.insert(k.clone(), v.clone());
                        }
                    }
                } else {
                    let mut defaults = presets::default_fx_params(&fx_type);
                    if let Some(p) = fx_params {
                        for (k, v) in p {
                            defaults.insert(k.clone(), v.clone());
                        }
                    }
                    list.push(FXModule {
                        id: fx_id.map(String::from).unwrap_or_else(|| new_id("fx")),
                        fx_type: fx_type.clone(),
                        enabled,
                        params: defaults,
                    });
                }
                let data = json!({ "fx": list });
                (format!("Updated {fx_type} FX on {tid}"), data, true)
            }
            "track.automation" => {
                let tid = req_str(&req.params, "track_id")?;
                let target = req_str(&req.params, "target")?.to_string();
                let enabled = req
                    .params
                    .get("enabled")
                    .and_then(Value::as_bool)
                    .unwrap_or(true);
                let pts_val = req
                    .params
                    .get("points")
                    .cloned()
                    .unwrap_or_else(|| Value::Array(Vec::new()));
                let mut points: Vec<AutomationPoint> =
                    serde_json::from_value(pts_val).map_err(|e| {
                        CommandError::new(
                            ErrorCode::InvalidParams,
                            format!("Invalid automation points: {e}"),
                        )
                    })?;
                points.sort_by(|a, b| a.beat.total_cmp(&b.beat));

                let trk = find_track_mut(&mut working, tid)?;
                if let Some(lane) = trk.automation.iter_mut().find(|l| l.target == target) {
                    lane.enabled = enabled;
                    lane.points = points;
                } else {
                    trk.automation.push(AutomationLane {
                        id: new_id("auto"),
                        target: target.clone(),
                        enabled,
                        points,
                    });
                }
                let sum = format!("Updated {target} automation on '{}'", trk.name);
                let data = json!({ "automation": trk.automation });
                (sum, data, true)
            }
            "track.step_pattern" => {
                let tid = req_str(&req.params, "track_id")?;
                let genre = working.genre.clone();
                let trk = find_track_mut(&mut working, tid)?;
                let seq = trk
                    .step_sequencer
                    .get_or_insert_with(|| starter::make_default_step_seq(16, &genre));
                if let Some(len) = req.params.get("length").and_then(Value::as_u64) {
                    let n = (len as usize).clamp(4, 64);
                    seq.length = n;
                    for lane in &mut seq.lanes {
                        lane.steps.resize(n, false);
                        lane.velocities.resize(n, 105);
                        lane.probabilities.resize(n, 1.0);
                    }
                }
                if let Some(sw) = req.params.get("swing").and_then(Value::as_f64) {
                    seq.swing = sw.clamp(0.0, 0.75);
                }
                if let Some(lanes_obj) = req.params.get("lanes").and_then(Value::as_object) {
                    for (sample_key, val) in lanes_obj {
                        let step_bools: Vec<bool> = match val.as_array() {
                            Some(arr) => arr
                                .iter()
                                .map(|v| {
                                    v.as_bool()
                                        .unwrap_or_else(|| v.as_i64().unwrap_or(0) != 0)
                                })
                                .collect(),
                            None => continue,
                        };
                        if let Some(lane) =
                            seq.lanes.iter_mut().find(|l| l.sample_key == *sample_key)
                        {
                            for (i, b) in step_bools.into_iter().enumerate() {
                                if i < lane.steps.len() {
                                    lane.steps[i] = b;
                                }
                            }
                        } else {
                            let mut steps = vec![false; seq.length];
                            for (i, b) in step_bools.into_iter().enumerate() {
                                if i < steps.len() {
                                    steps[i] = b;
                                }
                            }
                            seq.lanes.push(StepSequencerLane {
                                id: new_id("lane"),
                                name: sample_key.clone(),
                                sample_key: sample_key.clone(),
                                midi_note: 36,
                                steps,
                                velocities: vec![105; seq.length],
                                probabilities: vec![1.0; seq.length],
                            });
                        }
                    }
                }
                let data = json!({ "step_sequencer": seq });
                let sum = format!("Updated step pattern on '{}'", trk.name);
                (sum, data, true)
            }
            "midi.write" => {
                let tid = req_str(&req.params, "track_id")?;
                let notes_val = req
                    .params
                    .get("notes")
                    .cloned()
                    .unwrap_or_else(|| Value::Array(Vec::new()));
                let new_notes: Vec<MidiNote> = serde_json::from_value(notes_val).map_err(|e| {
                    CommandError::new(ErrorCode::InvalidParams, format!("Invalid notes: {e}"))
                })?;
                let clip_id = req.params.get("clip_id").and_then(Value::as_str);
                let clip_start = req
                    .params
                    .get("clip_start_beat")
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0);
                let replace = req
                    .params
                    .get("replace")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);

                let note_count = new_notes.len();
                let (saved_clip, pattern_sync) = {
                    let trk = find_track_mut(&mut working, tid)?;
                    let clip = find_or_create_midi_clip(trk, clip_id, clip_start);
                    if replace {
                        clip.notes = new_notes;
                    } else {
                        clip.notes.extend(new_notes);
                    }
                    let max_end = clip
                        .notes
                        .iter()
                        .map(|n| n.start_beat + n.duration_beat)
                        .fold(clip.duration_beats, f64::max);
                    clip.duration_beats = max_end.max(4.0);
                    let pat = clip
                        .pattern_id
                        .clone()
                        .map(|pid| (clip.id.clone(), pid, clip.notes.clone()));
                    (clip.clone(), pat)
                };
                if let Some((src_cid, pid, synced_notes)) = pattern_sync {
                    sync_linked_patterns(&mut working, &src_cid, &pid, &synced_notes);
                }
                (
                    format!("Wrote {note_count} MIDI notes"),
                    json!({ "clip": saved_clip }),
                    true,
                )
            }
            "midi.edit" => {
                let tid = req_str(&req.params, "track_id")?;
                let clip_id = req.params.get("clip_id").and_then(Value::as_str);
                let updates = req
                    .params
                    .get("updates")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let delete_ids: Vec<String> = req
                    .params
                    .get("delete_ids")
                    .and_then(Value::as_array)
                    .map(|a| {
                        a.iter()
                            .filter_map(Value::as_str)
                            .map(String::from)
                            .collect()
                    })
                    .unwrap_or_default();

                let (saved_clip, pattern_sync) = {
                    let trk = find_track_mut(&mut working, tid)?;
                    let clip = find_midi_clip_mut(trk, clip_id)?;
                    if !delete_ids.is_empty() {
                        clip.notes.retain(|n| !delete_ids.contains(&n.id));
                    }
                    for u in updates {
                        let Some(nid) = u.get("id").and_then(Value::as_str) else {
                            continue;
                        };
                        if let Some(note) = clip.notes.iter_mut().find(|n| n.id == nid) {
                            if let Some(p) = u.get("pitch").and_then(Value::as_i64) {
                                note.pitch = p as i32;
                            }
                            if let Some(s) = u.get("start_beat").and_then(Value::as_f64) {
                                note.start_beat = s;
                            }
                            if let Some(d) = u.get("duration_beat").and_then(Value::as_f64) {
                                note.duration_beat = d;
                            }
                            if let Some(v) = u.get("velocity").and_then(Value::as_i64) {
                                note.velocity = v as i32;
                            }
                            if let Some(l) = u.get("lyric") {
                                note.lyric = l.as_str().map(String::from);
                            }
                        }
                    }
                    let pat = clip
                        .pattern_id
                        .clone()
                        .map(|pid| (clip.id.clone(), pid, clip.notes.clone()));
                    (clip.clone(), pat)
                };
                if let Some((src_cid, pid, synced_notes)) = pattern_sync {
                    sync_linked_patterns(&mut working, &src_cid, &pid, &synced_notes);
                }
                (
                    "Edited MIDI notes".to_string(),
                    json!({ "clip": saved_clip }),
                    true,
                )
            }
            "midi.clear" => {
                let tid = req_str(&req.params, "track_id")?;
                let start_beat = req
                    .params
                    .get("start_beat")
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0);
                let end_beat = req.params.get("end_beat").and_then(Value::as_f64);
                let trk = find_track_mut(&mut working, tid)?;
                for clip in &mut trk.clips {
                    if clip.clip_type != "midi" {
                        continue;
                    }
                    clip.notes.retain(|n| {
                        let abs = clip.start_beat + n.start_beat;
                        abs < start_beat || end_beat.is_some_and(|e| abs >= e)
                    });
                }
                let sum = format!("Cleared MIDI region on '{}'", trk.name);
                let data = json!({ "track": trk });
                (sum, data, true)
            }
            "midi.chords" => {
                let tid = req_str(&req.params, "track_id")?;
                let prog: Option<Vec<String>> = req
                    .params
                    .get("progression")
                    .and_then(Value::as_array)
                    .map(|a| {
                        a.iter()
                            .filter_map(Value::as_str)
                            .map(String::from)
                            .collect()
                    });
                let genre = req
                    .params
                    .get("genre")
                    .and_then(Value::as_str)
                    .unwrap_or(&working.genre)
                    .to_string();
                let octave = req
                    .params
                    .get("octave")
                    .and_then(Value::as_i64)
                    .unwrap_or(4) as i32;
                let bars_per_chord = req
                    .params
                    .get("bars_per_chord")
                    .and_then(Value::as_f64)
                    .unwrap_or(1.0);
                let voicing = req
                    .params
                    .get("voicing")
                    .and_then(Value::as_str)
                    .unwrap_or("block")
                    .to_string();
                let velocity = req
                    .params
                    .get("velocity")
                    .and_then(Value::as_i64)
                    .unwrap_or(92) as i32;
                let start_beat = req
                    .params
                    .get("start_beat")
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0);
                let replace = req
                    .params
                    .get("replace")
                    .and_then(Value::as_bool)
                    .unwrap_or(true);

                let notes = theory::build_chord_progression(
                    &working.transport.key,
                    &working.transport.scale,
                    &genre,
                    prog.as_deref(),
                    octave,
                    bars_per_chord,
                    &voicing,
                    velocity,
                    0.0,
                );
                let (saved_clip, pattern_sync) = {
                    let trk = find_track_mut(&mut working, tid)?;
                    let clip = find_or_create_midi_clip(trk, None, start_beat);
                    if replace {
                        clip.notes = notes;
                    } else {
                        clip.notes.extend(notes);
                    }
                    let max_end = clip
                        .notes
                        .iter()
                        .map(|n| n.start_beat + n.duration_beat)
                        .fold(16.0, f64::max);
                    clip.duration_beats = max_end;
                    let pat = clip
                        .pattern_id
                        .clone()
                        .map(|pid| (clip.id.clone(), pid, clip.notes.clone()));
                    (clip.clone(), pat)
                };
                if let Some((src_cid, pid, synced_notes)) = pattern_sync {
                    sync_linked_patterns(&mut working, &src_cid, &pid, &synced_notes);
                }
                (
                    format!("Generated {voicing} chord progression"),
                    json!({ "clip": saved_clip }),
                    true,
                )
            }
            "midi.humanize" => {
                let tid = req_str(&req.params, "track_id")?;
                let clip_id = req.params.get("clip_id").and_then(Value::as_str);
                let timing = req
                    .params
                    .get("timing_jitter_beats")
                    .and_then(Value::as_f64)
                    .unwrap_or(0.03);
                let vel = req
                    .params
                    .get("velocity_jitter")
                    .and_then(Value::as_i64)
                    .unwrap_or(10) as i32;
                let trk = find_track_mut(&mut working, tid)?;
                for clip in &mut trk.clips {
                    if clip.clip_type == "midi" && clip_id.is_none_or(|cid| cid == clip.id) {
                        theory::humanize_notes(&mut clip.notes, timing, vel);
                    }
                }
                let sum = format!("Humanized MIDI on '{}'", trk.name);
                let data = json!({ "track": trk });
                (sum, data, true)
            }
            "group.create" => {
                let name = req_str(&req.params, "name")?.to_string();
                let color = req
                    .params
                    .get("color")
                    .and_then(Value::as_str)
                    .unwrap_or("#38bdf8")
                    .to_string();
                let member_ids: Vec<String> = req
                    .params
                    .get("track_ids")
                    .and_then(Value::as_array)
                    .map(|a| {
                        a.iter()
                            .filter_map(Value::as_str)
                            .map(String::from)
                            .collect()
                    })
                    .unwrap_or_default();
                let grp = TrackGroup {
                    id: new_id("grp"),
                    name: name.clone(),
                    color,
                    collapsed: false,
                };
                let gid = grp.id.clone();
                working.track_groups.push(grp.clone());
                for trk in &mut working.tracks {
                    if member_ids.contains(&trk.id) {
                        trk.group_id = Some(gid.clone());
                    }
                }
                (
                    format!("Created track group '{name}'"),
                    json!({ "group": grp }),
                    true,
                )
            }
            "marker.list" => {
                let mut sorted = working.markers.clone();
                sorted.sort_by(|a, b| a.beat.total_cmp(&b.beat));
                return Ok(self.make_response(
                    &format!("Listed {} marker(s)", sorted.len()),
                    json!({ "markers": sorted }),
                ));
            }
            "marker.add" => {
                let name = req
                    .params
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("Section")
                    .trim()
                    .to_string();
                let beat = req
                    .params
                    .get("beat")
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0)
                    .max(0.0);
                let color = req
                    .params
                    .get("color")
                    .and_then(Value::as_str)
                    .unwrap_or("#facc15")
                    .to_string();
                let mrk = SectionMarker {
                    id: new_id("mrk"),
                    name: if name.is_empty() { "Section".to_string() } else { name },
                    beat,
                    color,
                };
                let label = mrk.name.clone();
                working.markers.push(mrk.clone());
                working.markers.sort_by(|a, b| a.beat.total_cmp(&b.beat));
                (
                    format!("Added section marker '{label}' at beat {beat:.2}"),
                    json!({ "marker": mrk, "markers": working.markers }),
                    true,
                )
            }
            "marker.delete" => {
                let mid = req
                    .params
                    .get("marker_id")
                    .and_then(Value::as_str)
                    .ok_or_else(|| CommandError::new(ErrorCode::InvalidParams, "Missing marker_id"))?;
                let before = working.markers.len();
                working.markers.retain(|m| m.id != mid);
                if working.markers.len() == before {
                    return Err(CommandError::new(
                        ErrorCode::NotFound,
                        format!("Marker '{mid}' not found"),
                    ));
                }
                (
                    "Deleted section marker".to_string(),
                    json!({ "deleted": mid, "markers": working.markers }),
                    true,
                )
            }
            "arrangement.time_op" => {
                let op = req
                    .params
                    .get("op")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_ascii_lowercase();
                let start_beat = req
                    .params
                    .get("start_beat")
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0)
                    .max(0.0);
                let end_beat = req
                    .params
                    .get("end_beat")
                    .and_then(Value::as_f64)
                    .unwrap_or(start_beat);
                let span = end_beat - start_beat;
                if !span.is_finite() || span <= 1e-4 {
                    return Err(CommandError::new(
                        ErrorCode::InvalidParams,
                        "end_beat must be strictly greater than start_beat",
                    ));
                }
                match op.as_str() {
                    "insert_silence" => {
                        for trk in &mut working.tracks {
                            for clip in &mut trk.clips {
                                if clip.start_beat >= start_beat - 1e-4 {
                                    clip.start_beat += span;
                                }
                            }
                            for lane in &mut trk.automation {
                                for pt in &mut lane.points {
                                    if pt.beat >= start_beat - 1e-4 {
                                        pt.beat += span;
                                    }
                                }
                            }
                        }
                        for tp in &mut working.transport.tempo_map {
                            if tp.beat >= start_beat - 1e-4 {
                                tp.beat += span;
                            }
                        }
                        for mrk in &mut working.markers {
                            if mrk.beat >= start_beat - 1e-4 {
                                mrk.beat += span;
                            }
                        }
                        (
                            format!("Inserted {span:.1} beats of silence at beat {start_beat:.1}"),
                            json!({ "op": "insert_silence", "start_beat": start_beat, "span": span }),
                            true,
                        )
                    }
                    "duplicate_range" => {
                        for trk in &mut working.tracks {
                            let mut clones = Vec::new();
                            for clip in &mut trk.clips {
                                if clip.start_beat >= end_beat - 1e-4 {
                                    clip.start_beat += span;
                                } else {
                                    let c_end = clip.start_beat + clip.duration_beats;
                                    if c_end > start_beat + 1e-4 && clip.start_beat < end_beat - 1e-4 {
                                        let mut dup = clip.clone();
                                        dup.id = new_id("clip");
                                        dup.start_beat += span;
                                        for n in &mut dup.notes {
                                            n.id = new_id("note");
                                        }
                                        for cc in &mut dup.cc_events {
                                            cc.id = new_id("cc");
                                        }
                                        clones.push(dup);
                                    }
                                }
                            }
                            trk.clips.extend(clones);
                            for lane in &mut trk.automation {
                                let mut dup_pts = Vec::new();
                                for pt in &mut lane.points {
                                    if pt.beat >= end_beat - 1e-4 {
                                        pt.beat += span;
                                    } else if pt.beat >= start_beat - 1e-4 {
                                        let mut dp = pt.clone();
                                        dp.beat += span;
                                        dup_pts.push(dp);
                                    }
                                }
                                lane.points.extend(dup_pts);
                                lane.points.sort_by(|a, b| a.beat.total_cmp(&b.beat));
                            }
                        }
                        let mut dup_markers = Vec::new();
                        for mrk in &mut working.markers {
                            if mrk.beat >= end_beat - 1e-4 {
                                mrk.beat += span;
                            } else if mrk.beat >= start_beat - 1e-4 {
                                dup_markers.push(SectionMarker {
                                    id: new_id("mrk"),
                                    name: format!("{} (2)", mrk.name),
                                    beat: mrk.beat + span,
                                    color: mrk.color.clone(),
                                });
                            }
                        }
                        working.markers.extend(dup_markers);
                        working.markers.sort_by(|a, b| a.beat.total_cmp(&b.beat));
                        working.transport.loop_start_beat = end_beat;
                        working.transport.loop_end_beat = end_beat + span;
                        (
                            format!("Duplicated range {start_beat:.1}..{end_beat:.1} (+{span:.1} beats)"),
                            json!({ "op": "duplicate_range", "start_beat": start_beat, "end_beat": end_beat, "span": span }),
                            true,
                        )
                    }
                    "delete_range" => {
                        for trk in &mut working.tracks {
                            trk.clips.retain(|c| {
                                let c_end = c.start_beat + c.duration_beats;
                                !(c.start_beat >= start_beat - 1e-4 && c_end <= end_beat + 1e-4)
                            });
                            for clip in &mut trk.clips {
                                if clip.start_beat >= end_beat - 1e-4 {
                                    clip.start_beat = (clip.start_beat - span).max(0.0);
                                } else if clip.start_beat + clip.duration_beats > start_beat + 1e-4 {
                                    let trimmed = (start_beat - clip.start_beat).max(0.25);
                                    clip.duration_beats = trimmed;
                                }
                            }
                            for lane in &mut trk.automation {
                                lane.points.retain(|p| !(p.beat >= start_beat - 1e-4 && p.beat < end_beat - 1e-4));
                                for pt in &mut lane.points {
                                    if pt.beat >= end_beat - 1e-4 {
                                        pt.beat = (pt.beat - span).max(0.0);
                                    }
                                }
                            }
                        }
                        working.markers.retain(|m| !(m.beat >= start_beat - 1e-4 && m.beat < end_beat - 1e-4));
                        for mrk in &mut working.markers {
                            if mrk.beat >= end_beat - 1e-4 {
                                mrk.beat = (mrk.beat - span).max(0.0);
                            }
                        }
                        for tp in &mut working.transport.tempo_map {
                            if tp.beat >= end_beat - 1e-4 {
                                tp.beat = (tp.beat - span).max(0.0);
                            }
                        }
                        (
                            format!("Deleted time range {start_beat:.1}..{end_beat:.1} (-{span:.1} beats)"),
                            json!({ "op": "delete_range", "start_beat": start_beat, "end_beat": end_beat, "span": span }),
                            true,
                        )
                    }
                    _ => {
                        return Err(CommandError::new(
                            ErrorCode::InvalidParams,
                            format!("Unknown arrangement.time_op '{op}' (expected duplicate_range | insert_silence | delete_range)"),
                        ));
                    }
                }
            }
            "track.unfreeze" => {
                let tid = req
                    .params
                    .get("track_id")
                    .and_then(Value::as_str)
                    .ok_or_else(|| CommandError::new(ErrorCode::InvalidParams, "Missing track_id"))?;
                let trk = working
                    .tracks
                    .iter_mut()
                    .find(|t| t.id == tid)
                    .ok_or_else(|| CommandError::new(ErrorCode::NotFound, format!("Track '{tid}' not found")))?;
                trk.frozen = false;
                let tname = trk.name.clone();
                (
                    format!("Unfroze track '{tname}' (live synthesis restored)"),
                    json!({ "track_id": tid, "frozen": false }),
                    true,
                )
            }
            "visualizer.get" => {
                let builtins: Vec<Value> = visualizers::BUILTIN_VISUALIZER_SCENES
                    .iter()
                    .map(|(id, name, desc)| json!({ "id": id, "name": name, "description": desc }))
                    .collect();
                let custom = visualizers::list_custom_visualizers(&self.workspace_root);
                return Ok(self.make_response(
                    "Read project visualizer settings and available scenes",
                    json!({
                        "visualizer": working.visualizer,
                        "builtin_scenes": builtins,
                        "custom_visualizers": custom,
                        "code_api": visualizers::VISUALIZER_CODE_API_DOC,
                    }),
                ));
            }
            "visualizer.list_custom" => {
                let custom = visualizers::list_custom_visualizers(&self.workspace_root);
                let msg = format!("Listed {} custom visualizer(s)", custom.len());
                return Ok(self.make_response(&msg, json!({ "visualizers": custom })));
            }
            "visualizer.get_custom" => {
                let id = req
                    .params
                    .get("id")
                    .and_then(Value::as_str)
                    .ok_or_else(|| CommandError::new(ErrorCode::InvalidParams, "Missing id"))?;
                let tpl = visualizers::get_custom_visualizer(&self.workspace_root, id)
                    .map_err(|e| CommandError::new(ErrorCode::NotFound, e))?;
                let msg = format!("Loaded custom visualizer '{}'", tpl.name);
                return Ok(self.make_response(
                    &msg,
                    json!({ "visualizer": tpl, "code_api": visualizers::VISUALIZER_CODE_API_DOC }),
                ));
            }
            "visualizer.configure" => {
                let v = &mut working.visualizer;
                if let Some(s) = req.params.get("scene_id").and_then(Value::as_str)
                    && !s.trim().is_empty()
                {
                    v.scene_id = s.trim().to_string();
                }
                if let Some(ar) = req.params.get("aspect_ratio").and_then(Value::as_str)
                    && matches!(ar, "16:9" | "9:16" | "1:1")
                {
                    v.aspect_ratio = ar.to_string();
                }
                if let Some(pal) = req.params.get("palette").and_then(Value::as_str)
                    && !pal.trim().is_empty()
                {
                    v.palette = pal.trim().to_string();
                }
                if let Some(b) = req.params.get("show_cover_art").and_then(Value::as_bool) {
                    v.show_cover_art = b;
                }
                if let Some(b) = req.params.get("show_lyrics").and_then(Value::as_bool) {
                    v.show_lyrics = b;
                }
                if let Some(b) = req.params.get("show_track_hud").and_then(Value::as_bool) {
                    v.show_track_hud = b;
                }
                if let Some(bloom) = req.params.get("bloom_intensity").and_then(Value::as_f64)
                    && bloom.is_finite()
                {
                    v.bloom_intensity = bloom.clamp(0.0, 1.5);
                }
                if let Some(react) = req.params.get("reactivity").and_then(Value::as_f64)
                    && react.is_finite()
                {
                    v.reactivity = react.clamp(0.2, 2.0);
                }
                if let Some(title) = req.params.get("title_override").and_then(Value::as_str) {
                    v.title_override = if title.trim().is_empty() {
                        None
                    } else {
                        Some(title.trim().to_string())
                    };
                }
                if let Some(sub) = req.params.get("subtitle_override").and_then(Value::as_str) {
                    v.subtitle_override = if sub.trim().is_empty() {
                        None
                    } else {
                        Some(sub.trim().to_string())
                    };
                }
                if let Some(obj) = req.params.get("params").and_then(Value::as_object) {
                    for (k, val) in obj {
                        v.params.insert(k.clone(), val.clone());
                    }
                }
                if let Some(cues_val) = req.params.get("section_cues")
                    && let Ok(cues) = serde_json::from_value::<Vec<VisualizerSectionCue>>(cues_val.clone())
                {
                    v.section_cues = cues;
                }
                let scene_label = v.scene_id.clone();
                let snapshot = serde_json::to_value(v).unwrap_or(Value::Null);
                (
                    format!("Configured visualizer scene '{scene_label}'"),
                    json!({ "visualizer": snapshot }),
                    true,
                )
            }
            "visualizer.save_custom" => {
                let id = req.params.get("id").and_then(Value::as_str);
                let name = req
                    .params
                    .get("name")
                    .and_then(Value::as_str)
                    .ok_or_else(|| CommandError::new(ErrorCode::InvalidParams, "Missing name"))?;
                let description = req
                    .params
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let default_author = if source == CommandSource::Mcp { "agent" } else { "user" };
                let author = req
                    .params
                    .get("author")
                    .and_then(Value::as_str)
                    .unwrap_or(default_author);
                let default_palette = req.params.get("default_palette").and_then(Value::as_str);
                let default_params = req
                    .params
                    .get("default_params")
                    .and_then(Value::as_object)
                    .cloned();
                let code = req
                    .params
                    .get("code")
                    .and_then(Value::as_str)
                    .ok_or_else(|| CommandError::new(ErrorCode::InvalidParams, "Missing code"))?;
                let activate = req
                    .params
                    .get("activate")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);

                let saved = visualizers::save_custom_visualizer(
                    &self.workspace_root,
                    id,
                    name,
                    description,
                    author,
                    default_palette,
                    default_params,
                    code,
                )
                .map_err(|e| CommandError::new(ErrorCode::InvalidParams, e))?;

                if activate {
                    working.visualizer.scene_id = format!("custom:{}", saved.id);
                    if !saved.default_palette.is_empty() {
                        working.visualizer.palette = saved.default_palette.clone();
                    }
                    if !saved.default_params.is_empty() {
                        for (k, val) in &saved.default_params {
                            working.visualizer.params.insert(k.clone(), val.clone());
                        }
                    }
                    (
                        format!("Saved & activated custom visualizer '{}'", saved.name),
                        json!({
                            "visualizer": saved,
                            "active_scene_id": working.visualizer.scene_id,
                        }),
                        true,
                    )
                } else {
                    let msg = format!("Saved custom visualizer '{}'", saved.name);
                    return Ok(self.make_response(&msg, json!({ "visualizer": saved })));
                }
            }
            "visualizer.delete_custom" => {
                let id = req
                    .params
                    .get("id")
                    .and_then(Value::as_str)
                    .ok_or_else(|| CommandError::new(ErrorCode::InvalidParams, "Missing id"))?;
                let deleted = visualizers::delete_custom_visualizer(&self.workspace_root, id)
                    .map_err(|e| CommandError::new(ErrorCode::IoError, e))?;
                let custom_ref = format!("custom:{}", id.strip_prefix("custom:").unwrap_or(id));
                if deleted && working.visualizer.scene_id == custom_ref {
                    working.visualizer.scene_id = "neon_rain".to_string();
                    (
                        format!("Deleted custom visualizer '{id}' and reset scene to neon_rain"),
                        json!({ "deleted": true, "id": id }),
                        true,
                    )
                } else {
                    let msg = if deleted {
                        format!("Deleted custom visualizer '{id}'")
                    } else {
                        format!("Custom visualizer '{id}' not found")
                    };
                    return Ok(self.make_response(&msg, json!({ "deleted": deleted, "id": id })));
                }
            }
            other => {
                return Err(CommandError::new(
                    ErrorCode::UnknownCommand,
                    format!("Unhandled command '{other}'"),
                ));
            }
        };

        if let Err(issues) = working.validate() {
            return Err(CommandError::with_details(
                ErrorCode::ValidationFailed,
                format!("Validation failed ({} issue(s))", issues.len()),
                serde_json::to_value(issues).unwrap_or(Value::Null),
            ));
        }

        if let Some(ref mut tx) = self.active_tx {
            working.version += 1;
            tx.draft = working;
            tx.staged_steps += 1;
            let rev = tx.draft.version;
            return Ok(CommandResponse {
                ok: true,
                revision: rev,
                can_undo: self.can_undo(),
                can_redo: self.can_redo(),
                in_transaction: true,
                summary: format!("[staged] {summary}"),
                data,
            });
        }

        self.commit_next_state(
            working,
            source,
            &summary,
            push_undo,
            req.request_id.as_deref(),
            true,
        )?;
        Ok(self.make_response(&summary, data))
    }

    fn switch_project_context(
        &mut self,
        proj: ProjectState,
        dir: PathBuf,
        source: CommandSource,
        summary: &str,
    ) -> Result<(), CommandError> {
        self.project_dir = dir;
        self._lock = ProjectLock::acquire(&self.project_dir).ok();
        self.history = HistoryStore::open(&self.project_dir).ok();
        self.undo_stack.clear();
        self.redo_stack.clear();
        self.project = Arc::new(proj);
        if let Some(ref mut h) = self.history {
            let _ = h.record(&self.project, source.as_str(), summary, None);
        }
        self.remember_last_session();
        Ok(())
    }

    pub fn list_saved_projects(&self) -> Vec<Value> {
        let Ok(entries) = fs::read_dir(&self.projects_dir) else {
            return Vec::new();
        };
        let mut dirs: Vec<PathBuf> = entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                let is_hidden = p
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|s| s.starts_with('.'));
                !is_hidden && p.is_dir() && p.join("project.json").is_file()
            })
            .collect();
        dirs.sort();

        // Collect all valid project entries and deduplicate legacy `<slug>` vs migrated `<slug>.virgo`
        // AND any folders sharing the exact same `project.id` (preferring split v2 `.virgo` + newest updated_at).
        struct RawProj {
            dedupe_key: String,
            is_split: bool,
            is_virgo_ext: bool,
            updated_at: String,
            val: Value,
        }
        let mut by_key: std::collections::HashMap<String, RawProj> = std::collections::HashMap::new();

        for dir in dirs {
            let pjson = dir.join("project.json");
            let Ok(raw) = fs::read_to_string(&pjson) else {
                continue;
            };
            let clean = raw.strip_prefix('\u{feff}').unwrap_or(&raw);
            let Ok(v) = serde_json::from_str::<Value>(clean) else {
                continue;
            };
            let id = v.get("id").and_then(Value::as_str).unwrap_or("").trim().to_string();
            let folder_name = dir
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_lowercase();
            let base_slug = folder_name.strip_suffix(".virgo").unwrap_or(&folder_name).to_string();
            let dedupe_key = if !id.is_empty() {
                format!("id:{id}")
            } else {
                format!("slug:{base_slug}")
            };
            let is_split = is_split_project_dir(&dir);
            let is_virgo_ext = folder_name.ends_with(".virgo");
            let updated_at = v
                .get("updated_at")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let tracks_count = v
                .get("track_order")
                .and_then(Value::as_array)
                .map(|a| a.len())
                .or_else(|| v.get("tracks").and_then(Value::as_array).map(|a| a.len()))
                .unwrap_or(0);

            let item = json!({
                "id": id,
                "name": v.get("name").and_then(Value::as_str).unwrap_or("Untitled"),
                "genre": v.get("genre").and_then(Value::as_str).unwrap_or(""),
                "bpm": v.pointer("/transport/bpm").and_then(Value::as_f64).unwrap_or(120.0),
                "key": v.pointer("/transport/key").and_then(Value::as_str).unwrap_or("C"),
                "scale": v.pointer("/transport/scale").and_then(Value::as_str).unwrap_or("minor"),
                "notes": v.get("notes").and_then(Value::as_str).unwrap_or(""),
                "cover_art_path": v.get("cover_art_path").and_then(Value::as_str),
                "tracks_count": tracks_count,
                "updated_at": updated_at,
                "schema_version": v.get("schema_version").and_then(Value::as_u64).unwrap_or(1),
                "is_split_v2": is_split,
                "file_path": dir.to_string_lossy()
            });

            let replace = match by_key.get(&dedupe_key) {
                None => true,
                Some(prev) => {
                    // Prefer `.virgo` split format, then newer `updated_at`
                    (is_split, is_virgo_ext, updated_at.as_str())
                        > (prev.is_split, prev.is_virgo_ext, prev.updated_at.as_str())
                }
            };
            if replace {
                by_key.insert(
                    dedupe_key.clone(),
                    RawProj {
                        dedupe_key,
                        is_split,
                        is_virgo_ext,
                        updated_at,
                        val: item,
                    },
                );
            }
        }

        let mut list: Vec<RawProj> = by_key.into_values().collect();
        // Sort newest updated_at first, then alphabetical name
        list.sort_by(|a, b| {
            b.updated_at
                .cmp(&a.updated_at)
                .then_with(|| a.dedupe_key.cmp(&b.dedupe_key))
        });
        list.into_iter().map(|r| r.val).collect()
    }

    fn make_response(&self, summary: &str, data: Value) -> CommandResponse {
        CommandResponse {
            ok: true,
            revision: self.project.version,
            can_undo: self.can_undo(),
            can_redo: self.can_redo(),
            in_transaction: self.in_transaction(),
            summary: summary.to_string(),
            data,
        }
    }
}

fn req_str<'a>(params: &'a Map<String, Value>, key: &str) -> Result<&'a str, CommandError> {
    params
        .get(key)
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| CommandError::new(ErrorCode::InvalidParams, format!("'{key}' must be non-empty string")))
}

fn find_track_mut<'a>(proj: &'a mut ProjectState, tid: &str) -> Result<&'a mut Track, CommandError> {
    proj.tracks
        .iter_mut()
        .find(|t| t.id == tid)
        .ok_or_else(|| CommandError::new(ErrorCode::NotFound, format!("Track '{tid}' not found")))
}

fn find_midi_clip_mut<'a>(
    trk: &'a mut Track,
    clip_id: Option<&str>,
) -> Result<&'a mut Clip, CommandError> {
    if let Some(cid) = clip_id {
        trk.clips
            .iter_mut()
            .find(|c| c.id == cid)
            .ok_or_else(|| CommandError::new(ErrorCode::NotFound, format!("Clip '{cid}' not found")))
    } else {
        trk.clips
            .iter_mut()
            .find(|c| c.clip_type == "midi")
            .ok_or_else(|| CommandError::new(ErrorCode::NotFound, "No MIDI clip on track"))
    }
}

fn find_or_create_midi_clip<'a>(
    trk: &'a mut Track,
    clip_id: Option<&str>,
    start_beat: f64,
) -> &'a mut Clip {
    if let Some(cid) = clip_id {
        if let Some(idx) = trk.clips.iter().position(|c| c.id == cid) {
            return &mut trk.clips[idx];
        }
    } else if let Some(idx) = trk.clips.iter().position(|c| c.clip_type == "midi") {
        return &mut trk.clips[idx];
    }
    trk.clips.push(Clip {
        id: clip_id.map(String::from).unwrap_or_else(|| new_id("clip")),
        name: format!("{} Pattern", trk.name),
        clip_type: "midi".into(),
        start_beat,
        duration_beats: 16.0,
        ..Clip::default()
    });
    let last = trk.clips.len().saturating_sub(1);
    &mut trk.clips[last]
}

/// Mirror note changes to every other clip sharing `pattern_id` across all tracks (server-side!).
fn sync_linked_patterns(
    proj: &mut ProjectState,
    source_clip_id: &str,
    pattern_id: &str,
    notes: &[MidiNote],
) {
    for trk in &mut proj.tracks {
        for clip in &mut trk.clips {
            if clip.id != source_clip_id
                && clip.clip_type == "midi"
                && clip.pattern_id.as_deref() == Some(pattern_id)
            {
                clip.notes = notes
                    .iter()
                    .map(|n| MidiNote {
                        id: new_id("note"),
                        ..n.clone()
                    })
                    .collect();
            }
        }
    }
}

#[cfg(test)]
#[allow(clippy::expect_used)]
mod autosave_and_track_tests {
    use super::*;
    use tempfile::tempdir;
    use virgo_project::load_split_project;

    fn make_req(id: &str, params: Value) -> CommandRequest {
        CommandRequest {
            id: id.to_string(),
            params: params.as_object().cloned().unwrap_or_default(),
            expected_revision: None,
            request_id: None,
        }
    }

    #[test]
    fn autosave_pause_preserves_dirty_flag_and_manual_save_records_checkpoint() {
        let dir = tempdir().expect("tempdir");
        let mut sess = Session::open(dir.path().to_path_buf()).expect("open session");

        // Disable Auto-Save, make an edit, verify disk is NOT overwritten and dirty stays true across flush_to_disk().
        sess.set_autosave_enabled(false);
        let orig_bpm = sess.project().transport.bpm;
        sess.execute_deferred(
            make_req("transport.update", json!({ "updates": { "bpm": orig_bpm + 17.0 } })),
            CommandSource::Ui,
        )
        .expect("deferred bpm edit");
        assert!(sess.is_dirty(), "dirty flag must be true after deferred edit");
        assert!(
            !sess.flush_to_disk().expect("flush while paused"),
            "flush_to_disk must not write while autosave is paused"
        );
        assert!(
            sess.is_dirty(),
            "dirty flag must remain true while autosave is paused"
        );

        let (disk_before, _) =
            load_split_project(sess.project_dir(), false).expect("load disk before");
        assert_eq!(disk_before.expect("proj").transport.bpm, orig_bpm);

        // Manual save must flush to disk, clear dirty_on_disk, and record a SQLite checkpoint!
        let before_hist = sess
            .execute(make_req("history.list", json!({ "limit": 50 })), CommandSource::Ui)
            .expect("history.list before");
        let count_before = before_hist.data["entries"]
            .as_array()
            .map(|a| a.len())
            .unwrap_or(0);

        sess.execute(make_req("project.save", json!({})), CommandSource::Ui)
            .expect("manual save");
        assert!(!sess.is_dirty(), "dirty flag must clear after manual save");

        let (disk_after, _) =
            load_split_project(sess.project_dir(), false).expect("load disk after");
        assert_eq!(disk_after.expect("proj").transport.bpm, orig_bpm + 17.0);

        let after_hist = sess
            .execute(make_req("history.list", json!({ "limit": 50 })), CommandSource::Ui)
            .expect("history.list after");
        let count_after = after_hist.data["entries"]
            .as_array()
            .map(|a| a.len())
            .unwrap_or(0);
        assert!(
            count_after > count_before,
            "manual project.save must record a SQLite history checkpoint"
        );
    }

    #[test]
    fn track_add_drums_honors_preset_name_as_drum_kit_fallback() {
        let dir = tempdir().expect("tempdir");
        let mut sess = Session::open(dir.path().to_path_buf()).expect("open session");
        let resp = sess
            .execute(
                make_req(
                    "track.add",
                    json!({ "name": "Trap Kit", "track_type": "drums", "preset_name": "trap_808" }),
                ),
                CommandSource::Ui,
            )
            .expect("track.add drums");
        assert_eq!(resp.data["track"]["instrument"]["drum_kit"], "trap_808");
    }

    #[test]
    fn markers_time_ops_and_unfreeze_commands_work_atomically() {
        let dir = tempdir().expect("tempdir");
        let mut sess = Session::open(dir.path().to_path_buf()).expect("open session");

        let add_m = sess
            .execute(
                make_req(
                    "marker.add",
                    json!({ "name": "Chorus", "beat": 8.0, "color": "#4ade80" }),
                ),
                CommandSource::Ui,
            )
            .expect("marker.add");
        let mid = add_m.data["marker"]["id"].as_str().expect("id").to_string();
        assert_eq!(sess.project().markers.len(), 1);

        // Insert 4 beats of silence at beat 4.0 -> marker at beat 8.0 shifts to beat 12.0!
        sess.execute(
            make_req(
                "arrangement.time_op",
                json!({ "op": "insert_silence", "start_beat": 4.0, "end_beat": 8.0 }),
            ),
            CommandSource::Ui,
        )
        .expect("insert_silence");
        assert!((sess.project().markers[0].beat - 12.0).abs() < 1e-6);

        // Duplicate range 8..16 -> creates a second marker at beat 20.0!
        sess.execute(
            make_req(
                "arrangement.time_op",
                json!({ "op": "duplicate_range", "start_beat": 8.0, "end_beat": 16.0 }),
            ),
            CommandSource::Ui,
        )
        .expect("duplicate_range");
        assert_eq!(sess.project().markers.len(), 2);

        // Delete original marker
        sess.execute(
            make_req("marker.delete", json!({ "marker_id": mid })),
            CommandSource::Ui,
        )
        .expect("marker.delete");
        assert_eq!(sess.project().markers.len(), 1);

        // Track unfreeze works cleanly
        let tid = sess.project().tracks[0].id.clone();
        sess.execute(
            make_req("track.unfreeze", json!({ "track_id": tid })),
            CommandSource::Ui,
        )
        .expect("track.unfreeze");
        assert!(!sess.project().tracks[0].frozen);
    }
}
