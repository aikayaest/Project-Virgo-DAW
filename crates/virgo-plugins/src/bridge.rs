//! Bridge connecting [`PluginHostManager`] (isolated out-of-process 64-bit CLAP & VST3 workers)
//! to `virgo-media`'s [`PluginSlotProcessor`] trait for both live real-time WASAPI playback
//! and deterministic offline rendering/export.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use virgo_ipc::{PluginFormat, PluginMidiEvent, ScannedPluginInfo};
use virgo_media::{PluginBlockMidiEvent, PluginSlotProcessor};
use virgo_model::ProjectState;

use crate::scanner::{PluginRegistry, REGISTRY_FILENAME, builtin_synthetic_plugins};
use crate::supervisor::PluginHostManager;

/// Stack-allocated MIDI event buffer cap inside real-time block calls (zero heap allocation).
const RT_STACK_MIDI_CAP: usize = 64;

/// Adapter exposing a shared `Arc<Mutex<PluginHostManager>>` to [`virgo_media::GraphRenderer`].
///
/// - When `realtime == true`, uses non-blocking `try_lock()` so the OS audio thread never stalls
///   behind UI plugin scans, editor opening, or preset saves (cleanly passing dry audio through).
/// - When `realtime == false` (offline export / analysis), uses blocking `lock()` for deterministic
///   frame-accurate rendering and crash auto-recovery via `assets/blobs/<sha256>.bin`.
#[derive(Clone)]
pub struct ManagedPluginProcessor {
    manager: Arc<Mutex<PluginHostManager>>,
    project_dir: PathBuf,
}

impl ManagedPluginProcessor {
    /// Wrap a supervisor handle scoped to `project_dir` (used for content-addressed preset blobs).
    #[must_use]
    pub fn new(manager: Arc<Mutex<PluginHostManager>>, project_dir: PathBuf) -> Self {
        Self {
            manager,
            project_dir,
        }
    }
}

impl PluginSlotProcessor for ManagedPluginProcessor {
    fn slot_latency_samples(&self, slot_id: &str) -> usize {
        self.manager
            .lock()
            .ok()
            .and_then(|mgr| mgr.slot_info(slot_id))
            .map_or(0, |info| info.latency_samples as usize)
    }

    fn set_slot_param(&self, slot_id: &str, param_id: u32, value: f64, realtime: bool) {
        let mut guard = if realtime {
            let Ok(g) = self.manager.try_lock() else {
                return;
            };
            g
        } else {
            let Ok(g) = self.manager.lock() else {
                return;
            };
            g
        };
        if guard.slot_info(slot_id).is_some() {
            let _ = guard.set_param(slot_id, param_id, value);
        }
    }

    fn process_slot_block(
        &self,
        slot_id: &str,
        in_l: &[f32],
        in_r: &[f32],
        sidechain: Option<(&[f32], &[f32])>,
        out_l: &mut [f32],
        out_r: &mut [f32],
        bpm: f64,
        sample_pos: u64,
        midi: &[PluginBlockMidiEvent],
        realtime: bool,
    ) -> bool {
        let mut guard = if realtime {
            let Ok(g) = self.manager.try_lock() else {
                return false;
            };
            g
        } else {
            let Ok(g) = self.manager.lock() else {
                return false;
            };
            g
        };

        if guard.slot_info(slot_id).is_none() {
            return false;
        }

        let mut stack_midi = [PluginMidiEvent {
            sample_offset: 0,
            status: 0,
            data1: 0,
            data2: 0,
        }; RT_STACK_MIDI_CAP];
        let count = midi.len().min(RT_STACK_MIDI_CAP);
        for (dst, src) in stack_midi.iter_mut().take(count).zip(midi.iter().take(count)) {
            *dst = PluginMidiEvent {
                sample_offset: src.sample_offset,
                status: src.status,
                data1: src.data1,
                data2: src.data2,
            };
        }

        match guard.process_slot(
            slot_id,
            in_l,
            in_r,
            sidechain,
            out_l,
            out_r,
            bpm,
            sample_pos,
            &stack_midi[..count],
            &self.project_dir,
        ) {
            Ok(outcome) => !outcome.bypassed,
            Err(_) => false,
        }
    }
}

/// Returns `true` if `project` declares at least one enabled, non-bypassed external plugin slot.
#[must_use]
pub fn project_has_active_plugins(project: &ProjectState) -> bool {
    project.tracks.iter().any(|t| {
        t.plugin_slots
            .iter()
            .any(|s| s.enabled && !s.bypass && !s.id.trim().is_empty())
    })
}

/// Ensure every enabled `PluginSlot` in `project` that is not yet loaded in `mgr` is spawned
/// from the workspace plugin registry (plus built-in synthetic test plugins), restoring its
/// saved content-addressed `state_blob_sha256` preset blob (or numeric `pinned_params` fallback).
///
/// Missing third-party binaries log a diagnostic to `stderr` without failing project load/render.
/// Returns the number of slots newly loaded during this call.
pub fn hydrate_project_plugin_slots(
    mgr: &mut PluginHostManager,
    workspace_root: &Path,
    project: &ProjectState,
    project_dir: &Path,
    sample_rate: f64,
) -> usize {
    if !project_has_active_plugins(project) {
        return 0;
    }

    let reg_path = workspace_root.join(".virgo-cache").join(REGISTRY_FILENAME);
    let mut catalog: Vec<ScannedPluginInfo> = PluginRegistry::load(&reg_path).plugins;
    catalog.extend(builtin_synthetic_plugins());

    let mut newly_loaded = 0_usize;
    for trk in &project.tracks {
        for slot in &trk.plugin_slots {
            if !slot.enabled || slot.bypass || slot.id.trim().is_empty() {
                continue;
            }
            if mgr.slot_info(&slot.id).is_some() {
                continue;
            }
            let Some(fmt) = PluginFormat::from_format_str(&slot.format) else {
                eprintln!(
                    "[virgo-plugins] Unknown plugin format '{}' on track '{}' slot '{}'",
                    slot.format, trk.name, slot.id
                );
                continue;
            };
            let matched = catalog
                .iter()
                .find(|info| info.id == slot.plugin_id && info.format == fmt)
                .or_else(|| catalog.iter().find(|info| info.id == slot.plugin_id));
            let Some(info) = matched else {
                eprintln!(
                    "[virgo-plugins] Plugin '{}' ({}) on track '{}' not found in registry (scan plugins to restore)",
                    slot.name, slot.plugin_id, trk.name
                );
                continue;
            };
            match mgr.load_slot(
                slot.id.clone(),
                fmt,
                info.path.clone(),
                slot.plugin_id.clone(),
                sample_rate,
                project_dir,
                slot.state_blob_sha256.clone(),
            ) {
                Ok(_) => {
                    if slot.state_blob_sha256.is_none() {
                        for (k, v) in &slot.pinned_params {
                            if let (Ok(pid), Some(val)) = (k.parse::<u32>(), v.as_f64()) {
                                let _ = mgr.set_param(&slot.id, pid, val);
                            }
                        }
                    }
                    newly_loaded += 1;
                }
                Err(e) => {
                    eprintln!(
                        "[virgo-plugins] Failed to hydrate plugin '{}' ({}) on track '{}': {e}",
                        slot.name, slot.plugin_id, trk.name
                    );
                }
            }
        }
    }
    newly_loaded
}
