//! Phase 6: In-App Virgo AI Producer Workspace (Transactional Dry/Wet Sandbox).
//!
//! Supports three providers with zero script execution:
//! - `builtin`: 100% offline deterministic musical + mix producer (zero API keys)
//! - `ollama`: Local private LLM over HTTP (`http://127.0.0.1:11434/api/chat`)
//! - `openai`: BYOK OpenAI-compatible API with key stored in Windows Credential Manager (DPAPI)
//!
//! Every proposal runs inside an atomic `virgo-session` transaction (`tx.begin`), renders real
//! Dry (before) and Wet (after) preview WAVs with BS.1770 LUFS / True Peak diffs, and lets the
//! producer commit as a single `Ctrl+Z` Undo step (`tx.commit`) or discard cleanly (`tx.rollback`).

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use virgo_dsp::{Sf2Cache, compute_and_apply_mix_fixes};
use virgo_media::{
    AudioAssetCache, OfflineRenderOptions, WavBitDepth, mask_api_key,
    render_project_offline_cached, write_wav,
};
use virgo_model::{ProjectState, theory};
use virgo_session::{CommandRequest, CommandSource, Session};
use virgo_vocals::{DiffSingerEngine, HarmonyPreset, generate_harmony_stack};

const KEYRING_SERVICE: &str = "com.virgostudio.app";
const KEYRING_OPENAI_USER: &str = "openai_api_key";

#[derive(Debug, Clone, Deserialize)]
pub struct AiProducerRequest {
    #[serde(default)]
    pub prompt: String,
    #[serde(default)]
    pub action_preset: Option<String>,
    #[serde(default = "default_provider")]
    pub provider: String,
    #[serde(default)]
    pub endpoint: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
}

fn default_provider() -> String {
    "builtin".to_string()
}

#[derive(Debug, Clone, Serialize)]
pub struct AiProducerProposal {
    pub ok: bool,
    pub branch_active: bool,
    pub provider: String,
    pub title: String,
    pub rationale: string_alias::Str,
    pub commands_applied: Vec<String>,
    pub tracks_delta: i64,
    pub notes_delta: i64,
    pub dry_lufs: f64,
    pub wet_lufs: f64,
    pub dry_peak_dbtp: f64,
    pub wet_peak_dbtp: f64,
    pub dry_preview_path: Option<String>,
    pub wet_preview_path: Option<String>,
}

mod string_alias {
    pub type Str = String;
}

#[derive(Debug, Clone)]
pub struct AiProducerBranchState {
    pub title: String,
}

#[derive(Debug, Clone, Deserialize)]
struct StructuredProducerPlan {
    #[serde(default)]
    title: String,
    #[serde(default)]
    rationale: String,
    #[serde(default)]
    actions: Vec<String>,
}

pub fn read_openai_key() -> Option<String> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_OPENAI_USER).ok()?;
    let val = entry.get_password().ok()?;
    let trimmed = val.trim().to_string();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

pub fn save_openai_key(api_key: Option<&str>) -> Result<(bool, String), String> {
    let entry = keyring::Entry::new(KEYRING_SERVICE, KEYRING_OPENAI_USER)
        .map_err(|e| format!("Windows Credential Manager error: {e}"))?;
    match api_key.map(str::trim).filter(|s| !s.is_empty()) {
        Some(k) => {
            entry
                .set_password(k)
                .map_err(|e| format!("Failed storing API key: {e}"))?;
            Ok((true, mask_api_key(k)))
        }
        None => {
            let _ = entry.delete_credential();
            Ok((false, String::new()))
        }
    }
}

pub fn openai_key_status() -> (bool, String) {
    match read_openai_key() {
        Some(k) => (true, mask_api_key(&k)),
        None => (false, String::new()),
    }
}

fn count_total_notes(proj: &ProjectState) -> i64 {
    proj.tracks
        .iter()
        .flat_map(|t| t.clips.iter())
        .map(|c| c.notes.len() as i64)
        .sum()
}

fn infer_builtin_plan(req: &AiProducerRequest, proj: &ProjectState) -> StructuredProducerPlan {
    let lower = req.prompt.to_lowercase();
    let preset = req.action_preset.as_deref().unwrap_or("");

    if preset == "polish_mix" || lower.contains("mix") || lower.contains("lufs") || lower.contains("loud") || lower.contains("master") || lower.contains("low end") {
        return StructuredProducerPlan {
            title: "Surgical Mix Polish & Loudness Balance".into(),
            rationale: format!(
                "Analyzes the full {} BPM mix via BS.1770-4, trims mud/harshness, and applies transparent master loudness limiting.",
                proj.transport.bpm.round()
            ),
            actions: vec!["polish_mix".into()],
        };
    }
    if preset == "add_vocal_harmony" || lower.contains("harmony") || lower.contains("choir") || lower.contains("vocal") {
        return StructuredProducerPlan {
            title: format!("Stereo Pop Duo Vocal Harmony ({} {})", proj.transport.key, proj.transport.scale),
            rationale: "Builds a diatonic stereo harmony support layer locked to the session key and scale.".into(),
            actions: vec!["add_vocal_harmony".into()],
        };
    }
    if preset == "tighten_groove" || lower.contains("groove") || lower.contains("human") || lower.contains("feel") || lower.contains("tight") {
        return StructuredProducerPlan {
            title: "Humanize & Tighten Melodic Groove".into(),
            rationale: "Applies musical micro-timing and velocity dynamics across MIDI tracks without disturbing drum grid punch.".into(),
            actions: vec!["tighten_groove".into()],
        };
    }
    StructuredProducerPlan {
        title: format!("Lush Pad & Harmonic Countermelody ({} {})", proj.transport.key, proj.transport.scale),
        rationale: format!(
            "Adds a wide atmospheric pad and scale-locked countermelody in {} {} with subtle stereo polish.",
            proj.transport.key, proj.transport.scale
        ),
        actions: vec!["add_pad_countermelody".into()],
    }
}

fn extract_json_object(raw: &str) -> Option<String> {
    let start = raw.find('{')?;
    let end = raw.rfind('}')?;
    if end > start {
        Some(raw[start..=end].to_string())
    } else {
        None
    }
}

fn plan_via_ollama(
    req: &AiProducerRequest,
    proj: &ProjectState,
) -> Result<StructuredProducerPlan, String> {
    let base = req
        .endpoint
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("http://127.0.0.1:11434")
        .trim_end_matches('/');
    let model = req
        .model
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("qwen2.5:7b");

    let system = "You are Virgo Studio's in-app AI Music Producer. Respond ONLY with JSON: {\"title\": string, \"rationale\": string, \"actions\": [string]}. Allowed actions: \"polish_mix\", \"add_pad_countermelody\", \"tighten_groove\", \"add_vocal_harmony\". Pick 1 or 2 actions matching the user request.";
    let user = format!(
        "Project: '{}' ({} BPM, {} {}, {} tracks). Request: {}",
        proj.name,
        proj.transport.bpm,
        proj.transport.key,
        proj.transport.scale,
        proj.tracks.len(),
        req.prompt
    );

    let body = json!({
        "model": model,
        "stream": false,
        "format": "json",
        "messages": [
            { "role": "system", "content": system },
            { "role": "user", "content": user }
        ]
    });

    let url = format!("{base}/api/chat");
    let agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(30)))
        .build()
        .new_agent();
    let mut resp = agent
        .post(&url)
        .send_json(body)
        .map_err(|e| format!("Ollama request to {url} failed: {e}"))?;
    let val: Value = resp
        .body_mut()
        .read_json()
        .map_err(|e| format!("Invalid Ollama JSON response: {e}"))?;
    let content = val
        .pointer("/message/content")
        .and_then(Value::as_str)
        .unwrap_or("");
    let json_str = extract_json_object(content)
        .ok_or_else(|| "Ollama did not return a JSON producer plan".to_string())?;
    let mut plan: StructuredProducerPlan = serde_json::from_str(&json_str)
        .map_err(|e| format!("Could not parse Ollama producer plan: {e}"))?;
    if plan.actions.is_empty() {
        plan = infer_builtin_plan(req, proj);
    }
    Ok(plan)
}

fn plan_via_openai(
    req: &AiProducerRequest,
    proj: &ProjectState,
) -> Result<StructuredProducerPlan, String> {
    let key = read_openai_key()
        .ok_or_else(|| "OpenAI API key is not configured — save your key first.".to_string())?;
    let model = req
        .model
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("gpt-4o-mini");

    let system = "You are Virgo Studio's in-app AI Music Producer. Respond ONLY with JSON: {\"title\": string, \"rationale\": string, \"actions\": [string]}. Allowed actions: \"polish_mix\", \"add_pad_countermelody\", \"tighten_groove\", \"add_vocal_harmony\". Pick 1 or 2 actions matching the user request.";
    let user = format!(
        "Project: '{}' ({} BPM, {} {}, {} tracks). Request: {}",
        proj.name,
        proj.transport.bpm,
        proj.transport.key,
        proj.transport.scale,
        proj.tracks.len(),
        req.prompt
    );

    let body = json!({
        "model": model,
        "response_format": { "type": "json_object" },
        "messages": [
            { "role": "system", "content": system },
            { "role": "user", "content": user }
        ]
    });

    let agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(30)))
        .build()
        .new_agent();
    let mut resp = agent
        .post("https://api.openai.com/v1/chat/completions")
        .header("Authorization", &format!("Bearer {key}"))
        .send_json(body)
        .map_err(|e| format!("OpenAI API request failed: {e}"))?;
    let val: Value = resp
        .body_mut()
        .read_json()
        .map_err(|e| format!("Invalid OpenAI JSON response: {e}"))?;
    let content = val
        .pointer("/choices/0/message/content")
        .and_then(Value::as_str)
        .unwrap_or("");
    let json_str = extract_json_object(content)
        .ok_or_else(|| "OpenAI did not return a JSON producer plan".to_string())?;
    let mut plan: StructuredProducerPlan = serde_json::from_str(&json_str)
        .map_err(|e| format!("Could not parse OpenAI producer plan: {e}"))?;
    if plan.actions.is_empty() {
        plan = infer_builtin_plan(req, proj);
    }
    Ok(plan)
}

fn render_preview_slice(
    proj: &ProjectState,
    proj_dir: &Path,
    workspace_root: &Path,
    sf2_cache: &Sf2Cache,
    asset_cache: Option<&AudioAssetCache>,
    dest_rel: &str,
) -> Result<(f64, f64, String), String> {
    let end_beat = proj
        .tracks
        .iter()
        .flat_map(|t| t.clips.iter())
        .map(|c| c.start_beat + c.duration_beats)
        .fold(8.0_f64, f64::max)
        .min(16.0);
    let opts = OfflineRenderOptions {
        sample_rate: 44_100,
        start_beat: 0.0,
        end_beat: Some(end_beat),
        collect_stems: false,
        ..OfflineRenderOptions::default()
    };
    let rendered = render_project_offline_cached(
        proj,
        proj_dir,
        workspace_root,
        &opts,
        Some(sf2_cache),
        asset_cache,
    );
    let abs_out = workspace_root.join(dest_rel);
    if let Some(parent) = abs_out.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    write_wav(
        &abs_out,
        &rendered.master_left,
        &rendered.master_right,
        rendered.sample_rate,
        WavBitDepth::Pcm16,
    )
    .map_err(|e| e.to_string())?;
    Ok((
        rendered.analysis.integrated_lufs,
        rendered.analysis.true_peak_dbtp,
        dest_rel.to_string(),
    ))
}

fn exec_cmd(sess: &mut Session, id: &str, params: Value) -> Result<Value, String> {
    let map = params
        .as_object()
        .cloned()
        .unwrap_or_else(Map::new);
    let resp = sess
        .execute(
            CommandRequest {
                id: id.to_string(),
                params: map,
                expected_revision: None,
                request_id: None,
            },
            CommandSource::Ui,
        )
        .map_err(|e| e.message)?;
    Ok(resp.data)
}

pub fn propose_branch(
    session: &Arc<Mutex<Session>>,
    workspace_root: &Path,
    sf2_cache: &Sf2Cache,
    asset_cache: &AudioAssetCache,
    vocals_engine: &DiffSingerEngine,
    req: &AiProducerRequest,
) -> Result<(AiProducerProposal, AiProducerBranchState), String> {
    // 1. Snapshot baseline under a short lock (never hold Session mutex across HTTP or renders!).
    let (before_proj, proj_dir) = {
        let mut sess = session
            .lock()
            .map_err(|_| "Session lock poisoned".to_string())?;
        if sess.in_transaction() {
            let _ = exec_cmd(&mut sess, "tx.rollback", json!({}));
        }
        (sess.project().clone(), sess.project_dir().to_path_buf())
    };
    let before_tracks = before_proj.tracks.len() as i64;
    let before_notes = count_total_notes(&before_proj);

    // 2. Choose structured producer plan OFF LOCK (HTTP timeout = 30s).
    let (plan, used_provider) = match req.provider.as_str() {
        "ollama" => (plan_via_ollama(req, &before_proj)?, "ollama".to_string()),
        "openai" => (plan_via_openai(req, &before_proj)?, "openai".to_string()),
        _ => (infer_builtin_plan(req, &before_proj), "builtin".to_string()),
    };

    // 3. Render Dry (before) preview + baseline BS.1770 metrics OFF LOCK.
    let (dry_lufs, dry_peak_dbtp, dry_preview_path) = render_preview_slice(
        &before_proj,
        &proj_dir,
        workspace_root,
        sf2_cache,
        Some(asset_cache),
        "exports/ai_dry_preview.wav",
    )?;

    // Optional pre-render for polish_mix OFF LOCK so mutex stays responsive.
    let pre_mix_render = if plan.actions.iter().any(|a| a.as_str() == "polish_mix") {
        let opts = OfflineRenderOptions {
            sample_rate: 44_100,
            start_beat: 0.0,
            end_beat: Some(16.0),
            collect_stems: false,
            ..OfflineRenderOptions::default()
        };
        Some(render_project_offline_cached(
            &before_proj,
            &proj_dir,
            workspace_root,
            &opts,
            Some(sf2_cache),
            Some(asset_cache),
        ))
    } else {
        None
    };

    // 4. Open atomic transaction and apply staged edits under a short lock.
    let (applied_cmds, after_proj) = {
        let mut sess = session
            .lock()
            .map_err(|_| "Session lock poisoned".to_string())?;
        exec_cmd(
            &mut sess,
            "tx.begin",
            json!({ "label": format!("AI Producer: {}", plan.title) }),
        )?;

        let mut applied_cmds: Vec<String> = Vec::new();
        let apply_res: Result<(), String> = (|| {
            for action in &plan.actions {
                match action.as_str() {
                    "polish_mix" => {
                        let proj = sess.working_project().clone();
                        let (fixed_proj, fixes) = if let Some(rendered) = pre_mix_render.as_ref() {
                            compute_and_apply_mix_fixes(&proj, &rendered.analysis)
                        } else {
                            (proj, Vec::new())
                        };
                        exec_cmd(
                            &mut sess,
                            "project.replace",
                            json!({
                                "project": fixed_proj,
                                "push_undo": false,
                                "summary": "AI Producer Mix Doctor Polish"
                            }),
                        )?;
                        applied_cmds.push(format!("mix.doctor ({} adjustment(s))", fixes.len().max(1)));
                    }
                    "tighten_groove" => {
                        let targets: Vec<(String, String)> = sess
                            .working_project()
                            .tracks
                            .iter()
                            .filter(|t| t.track_type == "midi" || t.track_type == "sf2")
                            .filter_map(|t| {
                                t.clips
                                    .first()
                                    .filter(|c| !c.notes.is_empty())
                                    .map(|c| (t.id.clone(), c.id.clone()))
                            })
                            .take(3)
                            .collect();
                        if targets.is_empty() {
                            applied_cmds.push("midi.humanize (no MIDI clips to adjust)".into());
                        } else {
                            for (tid, cid) in targets {
                                exec_cmd(
                                    &mut sess,
                                    "midi.humanize",
                                    json!({
                                        "track_id": tid,
                                        "clip_id": cid,
                                        "timing_jitter_beats": 0.02,
                                        "velocity_jitter": 9
                                    }),
                                )?;
                                applied_cmds.push(format!("midi.humanize ({tid})"));
                            }
                        }
                    }
                    "add_vocal_harmony" => {
                        let _ = vocals_engine;
                        let lead_notes = sess.working_project().tracks.iter().find_map(|t| {
                            t.clips
                                .iter()
                                .find(|c| !c.notes.is_empty())
                                .map(|c| (c.start_beat, c.duration_beats, c.notes.clone()))
                        });
                        if let Some((start_beat, dur_beats, notes)) = lead_notes {
                            let key = sess.working_project().transport.key.clone();
                            let scale = sess.working_project().transport.scale.clone();
                            let stack = generate_harmony_stack(
                                &notes,
                                None,
                                &key,
                                &scale,
                                HarmonyPreset::PopDuo,
                            );
                            let mut proj = sess.working_project().clone();
                            for voice in stack.voices {
                                let cid = virgo_model::new_id("clip");
                                let mut trk = virgo_model::Track {
                                    id: virgo_model::new_id("trk"),
                                    name: format!("AI {}", voice.name),
                                    track_type: "midi".into(),
                                    bus: "vocals".into(),
                                    color: "#a855f7".into(),
                                    volume: (0.65 * voice.gain).clamp(0.15, 1.0),
                                    pan: voice.pan.clamp(-1.0, 1.0),
                                    send_reverb: 0.28,
                                    clips: vec![virgo_model::Clip {
                                        id: cid,
                                        name: voice.name,
                                        clip_type: "midi".into(),
                                        start_beat,
                                        duration_beats: dur_beats,
                                        notes: voice.notes,
                                        ..virgo_model::Clip::default()
                                    }],
                                    ..virgo_model::Track::default()
                                };
                                trk.instrument.preset_name = "Ethereal Pad".into();
                                proj.tracks.push(trk);
                            }
                            exec_cmd(
                                &mut sess,
                                "project.replace",
                                json!({ "project": proj, "push_undo": false, "summary": "AI Producer Pop Duo Harmony" }),
                            )?;
                            applied_cmds.push("harmony.layer (PopDuo MIDI Pad)".into());
                            continue;
                        }
                        let _ = exec_cmd(
                            &mut sess,
                            "track.add",
                            json!({
                                "name": "AI Harmony Choir Pad",
                                "track_type": "midi",
                                "bus": "vocals",
                                "color": "#a855f7",
                                "preset_name": "Ethereal Pad"
                            }),
                        )?;
                        let tid = sess
                            .working_project()
                            .tracks
                            .last()
                            .map(|t| t.id.clone())
                            .ok_or_else(|| "Failed to locate newly added harmony track".to_string())?;
                        let key = sess.working_project().transport.key.clone();
                        let scale = sess.working_project().transport.scale.clone();
                        let genre = sess.working_project().genre.clone();
                        let chords = theory::build_chord_progression(
                            &key, &scale, &genre, None, 4, 1.0, "block", 82, 0.0,
                        );
                        exec_cmd(
                            &mut sess,
                            "midi.write",
                            json!({
                                "track_id": tid,
                                "notes": chords,
                                "clip_start_beat": 0.0,
                                "replace": true
                            }),
                        )?;
                        applied_cmds.push("track.add + midi.write (Harmony Choir Pad)".into());
                    }
                    _ => {
                        let _ = exec_cmd(
                            &mut sess,
                            "track.add",
                            json!({
                                "name": "AI Lush Counter-Pad",
                                "track_type": "midi",
                                "bus": "instruments",
                                "color": "#38bdf8",
                                "preset_name": "Dreamwave Pad"
                            }),
                        )?;
                        let tid = sess
                            .working_project()
                            .tracks
                            .last()
                            .map(|t| t.id.clone())
                            .ok_or_else(|| "Failed to locate newly added pad track".to_string())?;
                        let key = sess.working_project().transport.key.clone();
                        let scale = sess.working_project().transport.scale.clone();
                        let genre = sess.working_project().genre.clone();
                        let mut notes = theory::build_chord_progression(
                            &key, &scale, &genre, None, 3, 1.0, "block", 76, 0.0,
                        );
                        let arp = theory::build_chord_progression(
                            &key, &scale, &genre, None, 5, 1.0, "arp", 68, 0.0,
                        );
                        notes.extend(arp.into_iter().step_by(2));
                        exec_cmd(
                            &mut sess,
                            "midi.write",
                            json!({
                                "track_id": tid,
                                "notes": notes,
                                "clip_start_beat": 0.0,
                                "replace": true
                            }),
                        )?;
                        exec_cmd(
                            &mut sess,
                            "track.mixer",
                            json!({
                                "track_id": tid,
                                "updates": { "volume": 0.62, "send_reverb": 0.38 }
                            }),
                        )?;
                        applied_cmds.push("track.add (AI Lush Counter-Pad)".into());
                        applied_cmds.push("midi.write (scale-locked chords + countermelody)".into());
                        applied_cmds.push("track.mixer (volume=0.62, reverb=0.38)".into());
                    }
                }
            }
            Ok(())
        })();

        if let Err(err) = apply_res {
            let _ = exec_cmd(&mut sess, "tx.rollback", json!({}));
            return Err(err);
        }
        (applied_cmds, sess.working_project().clone())
    };

    // 5. Render Wet (after) preview OFF LOCK; roll back cleanly if writing the preview fails!
    let after_tracks = after_proj.tracks.len() as i64;
    let after_notes = count_total_notes(&after_proj);
    let (wet_lufs, wet_peak_dbtp, wet_preview_path) = match render_preview_slice(
        &after_proj,
        &proj_dir,
        workspace_root,
        sf2_cache,
        Some(asset_cache),
        "exports/ai_wet_preview.wav",
    ) {
        Ok(res) => res,
        Err(err) => {
            if let Ok(mut sess) = session.lock()
                && sess.in_transaction()
            {
                let _ = exec_cmd(&mut sess, "tx.rollback", json!({}));
            }
            return Err(err);
        }
    };

    let title = if plan.title.trim().is_empty() {
        "AI Producer Enhancement".to_string()
    } else {
        plan.title
    };
    let rationale = if plan.rationale.trim().is_empty() {
        "Staged inside an atomic transaction. Audition Dry vs Wet before committing.".to_string()
    } else {
        plan.rationale
    };

    let branch = AiProducerBranchState {
        title: title.clone(),
    };
    let proposal = AiProducerProposal {
        ok: true,
        branch_active: true,
        provider: used_provider,
        title,
        rationale,
        commands_applied: applied_cmds,
        tracks_delta: after_tracks - before_tracks,
        notes_delta: after_notes - before_notes,
        dry_lufs,
        wet_lufs,
        dry_peak_dbtp,
        wet_peak_dbtp,
        dry_preview_path: Some(dry_preview_path),
        wet_preview_path: Some(wet_preview_path),
    };
    Ok((proposal, branch))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn builtin_ai_producer_stages_dry_wet_and_rolls_back_cleanly()
    -> Result<(), Box<dyn std::error::Error>> {
        let tmp = tempdir()?;
        let sess_raw = Session::open(tmp.path().to_path_buf())?;
        let before_tracks = sess_raw.project().tracks.len();
        let sess_arc = Arc::new(Mutex::new(sess_raw));
        let sf2 = Sf2Cache::new();
        let assets = AudioAssetCache::new();
        let vocals = DiffSingerEngine::from_workspace(tmp.path());

        let req = AiProducerRequest {
            prompt: "Add a lush counter-pad in key".into(),
            action_preset: Some("add_pad_countermelody".into()),
            provider: "builtin".into(),
            endpoint: None,
            model: None,
        };

        let (prop, _branch) = propose_branch(&sess_arc, tmp.path(), &sf2, &assets, &vocals, &req)
            .map_err(|e| format!("propose failed: {e}"))?;
        assert!(prop.ok);
        assert!(prop.branch_active);
        assert_eq!(prop.tracks_delta, 1);
        assert!(prop.notes_delta > 0);
        assert!(tmp.path().join("exports/ai_dry_preview.wav").is_file());
        assert!(tmp.path().join("exports/ai_wet_preview.wav").is_file());

        // Discard (rollback) restores exact original track count!
        let mut sess = sess_arc.lock().map_err(|_| "lock poisoned")?;
        assert!(sess.in_transaction());
        exec_cmd(&mut sess, "tx.rollback", json!({}))
            .map_err(|e| format!("rollback failed: {e}"))?;
        assert!(!sess.in_transaction());
        assert_eq!(sess.project().tracks.len(), before_tracks);
        Ok(())
    }
}
