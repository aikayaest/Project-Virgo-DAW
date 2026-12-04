/**
 * Typed Tauri v2 IPC bridge for Virgo Studio v2.
 * Replaces both `window.aetherDesktop` (Electron) and the unauthenticated
 * `http://127.0.0.1:8765` / `ws://127.0.0.1:8765/ws` localhost server completely.
 */

import { invoke } from '@tauri-apps/api/core';
import { listen, UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { CatalogData, ProjectState } from '../types/daw';

export interface VirgoCommandRequest {
  id: string;
  params?: Record<string, any>;
  expected_revision?: number | null;
  request_id?: string | null;
}

export interface VirgoCommandResponse {
  ok: boolean;
  revision: number;
  can_undo: boolean;
  can_redo: boolean;
  in_transaction: boolean;
  summary: string;
  data: any;
}

export interface ProjectProblem {
  file: string;
  field: string;
  message: string;
}

export interface VirgoDesktopStateSnapshot {
  project: ProjectState;
  revision: number;
  can_undo: boolean;
  can_redo: boolean;
  in_transaction: boolean;
  autosave_enabled: boolean;
  dirty?: boolean;
  project_dir: string;
  problems: ProjectProblem[];
  pipe_id: string;
  audio_warning?: string | null;
  logs_dir?: string;
}

export interface DiagnosticLogEntry {
  ts: string;
  level: 'INFO' | 'WARN' | 'ERROR' | 'CRASH' | string;
  target: string;
  message: string;
}

export interface CrashReportInfo {
  filename: string;
  path: string;
  bytes: number;
  modified_utc: string;
}

export interface LogsTailResponse {
  logs_dir: string;
  log_file: string;
  plugin_log_file: string;
  entries: DiagnosticLogEntry[];
  crash_reports: CrashReportInfo[];
}

export interface StateSyncEvent {
  type: 'state_sync';
  source: string;
  summary: string;
  revision: number;
  can_undo: boolean;
  can_redo: boolean;
  in_transaction: boolean;
  autosave_enabled: boolean;
  dirty?: boolean;
  project_dir: string;
  problems: ProjectProblem[];
  project: ProjectState;
}

export interface McpConsentRequestEvent {
  client_name: string;
  command_id: string;
}

export interface NativeAudioDeviceInfo {
  id: string;
  name: string;
  is_default: boolean;
  is_input: boolean;
  supported_sample_rates: number[];
  min_buffer_frames: number;
  max_buffer_frames: number;
}

export interface NativeMidiPortInfo {
  index: number;
  name: string;
}

export interface NativeAudioStatus {
  driver_mode: 'wasapi_shared' | 'wasapi_exclusive';
  output_device_id: string | null;
  input_device_id: string | null;
  midi_input_port: string | null;
  sample_rate: number;
  buffer_frames: number;
  playing: boolean;
  recording: boolean;
  cpu_load_pct: number;
  underruns: number;
  backend_label: string;
}

export interface NativeAudioDevicesResponse {
  outputs: NativeAudioDeviceInfo[];
  inputs: NativeAudioDeviceInfo[];
  midi_inputs: NativeMidiPortInfo[];
  status: NativeAudioStatus;
}

export interface NativeMeterEvent {
  playing: boolean;
  recording: boolean;
  beat_pos: number;
  count_in_beats: number;
  master_peak_l: number;
  master_peak_r: number;
  track_peaks: Record<string, number>;
  cpu_load_pct: number;
  underruns: number;
  sample_rate: number;
  buffer_frames: number;
}

export interface VoicebankInfo {
  id: string;
  name: string;
  path: string;
  languages: string[];
  speakers: string[];
  diffsinger_ready: boolean;
  portrait_path?: string | null;
}

export interface VocalsRuntimeStatus {
  available: boolean;
  active_provider: string;
  gpu_accelerated: boolean;
  dll_path: string | null;
  voicebanks_count: number;
}

export interface ScannedPluginInfo {
  id: string;
  name: string;
  vendor: string;
  version: string;
  format: 'clap' | 'vst3' | 'synthetic';
  path: string;
  is_instrument: boolean;
  has_gui: boolean;
  features: string[];
  description: string;
}

export interface PluginParamInfo {
  id: number;
  name: string;
  min: number;
  max: number;
  default_value: number;
  value: number;
  unit: string;
  automatable: boolean;
}

export interface PluginHostStats {
  isolation_mode: 'by_binary' | 'by_vendor' | 'per_instance';
  active_workers: number;
  loaded_slots: number;
  total_crashes_recovered: number;
  quarantined_count: number;
  registry_count: number;
}

export interface ExternalImportWarning {
  severity: string;
  source_track?: string | null;
  device_name?: string | null;
  message: string;
}

export interface ExternalImportResult {
  ok: boolean;
  source_format: string;
  imported_tracks: number;
  imported_clips: number;
  imported_notes: number;
  warnings: ExternalImportWarning[];
  summary: string;
}

export interface AiProducerProposal {
  ok: boolean;
  branch_active: boolean;
  provider: string;
  title: string;
  rationale: string;
  commands_applied: string[];
  tracks_delta: number;
  notes_delta: number;
  dry_lufs: number;
  wet_lufs: number;
  dry_peak_dbtp: number;
  wet_peak_dbtp: number;
  dry_preview_path: string | null;
  wet_preview_path: string | null;
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

async function fileToByteArray(file: File | Blob): Promise<number[]> {
  const buf = await file.arrayBuffer();
  return Array.from(new Uint8Array(buf));
}

export async function fileToBase64(file: File | Blob): Promise<string> {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export const virgoBridge = {
  isDesktop: isTauriRuntime,

  async getState(): Promise<VirgoDesktopStateSnapshot> {
    return invoke<VirgoDesktopStateSnapshot>('virgo_get_state');
  },

  async execute(
    id: string,
    params: Record<string, any> = {},
    expectedRevision?: number | null,
    requestId?: string | null
  ): Promise<VirgoCommandResponse> {
    return invoke<VirgoCommandResponse>('virgo_execute', {
      request: {
        id,
        params,
        expected_revision: expectedRevision ?? null,
        request_id: requestId ?? null,
      },
    });
  },

  async setAutosave(enabled: boolean): Promise<{ autosave_enabled: boolean }> {
    return invoke('virgo_set_autosave', { enabled });
  },

  async getCatalog(): Promise<CatalogData> {
    return invoke<CatalogData>('virgo_get_catalog');
  },

  async readAudioAsset(path: string): Promise<ArrayBuffer> {
    const raw = await invoke<ArrayBuffer | Uint8Array | number[]>('virgo_read_audio_asset', { path });
    if (raw instanceof ArrayBuffer) return raw;
    if (raw instanceof Uint8Array) {
      return raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
    }
    return new Uint8Array(raw).buffer;
  },

  async vaultStatus(): Promise<{ connected: boolean; vault_path: string; message: string }> {
    return invoke('virgo_vault_status');
  },

  async vaultConnect(vaultPath: string | null): Promise<{ ok?: boolean; connected: boolean; vault_path: string; message: string; error?: string }> {
    try {
      const res = await invoke<any>('virgo_vault_connect', { vaultPath });
      return { ok: true, ...res };
    } catch (err: any) {
      return { ok: false, connected: false, vault_path: '', message: '', error: String(err) };
    }
  },

  async sfxList(): Promise<{ sfx_dir: string; categories: string[]; items: any[] }> {
    return invoke('virgo_sfx_list');
  },

  async sfxUpload(file: File, category: string): Promise<any> {
    const bytes = await fileToByteArray(file);
    return invoke('virgo_sfx_upload', { filename: file.name, category, bytes });
  },

  async importSoundfont(file: File): Promise<any> {
    const bytes = await fileToByteArray(file);
    return invoke('virgo_import_soundfont', { filename: file.name, bytes });
  },

  async importDrumKit(kitName: string, files: File[]): Promise<any> {
    const entries = await Promise.all(
      files.map(async (f) => ({ filename: f.name, bytes: await fileToByteArray(f) }))
    );
    return invoke('virgo_import_drum_kit', { kitName, files: entries });
  },

  async importVoicebank(file: File, name?: string | null): Promise<any> {
    const bytes = await fileToByteArray(file);
    return invoke('virgo_import_voicebank', { filename: file.name, name: name ?? null, bytes });
  },

  // Session Management (Trashcan / Cover Art / Duplicate / Metadata), Custom Templates, Track Presets & Floating Vocal Studio
  async setSessionEntered(entered: boolean): Promise<boolean> {
    if (!isTauriRuntime()) return entered;
    return invoke<boolean>('virgo_set_session_entered', { entered });
  },

  async getSessionEntered(): Promise<{ entered: boolean; active_name: string; active_path: string }> {
    if (!isTauriRuntime()) return { entered: false, active_name: '', active_path: '' };
    return invoke('virgo_get_session_entered');
  },

  async projectTrash(projectPath: string): Promise<{ ok: boolean; name: string; trash_path: string; expires_at_epoch: number }> {
    return invoke('virgo_project_trash', { projectPath });
  },

  async projectTrashList(): Promise<{ items: any[] }> {
    return invoke('virgo_project_trash_list');
  },

  async projectRestore(trashPath: string): Promise<{ ok: boolean; name: string; file_path: string }> {
    return invoke('virgo_project_restore', { trashPath });
  },

  async projectDeletePermanent(trashPath: string): Promise<{ ok: boolean }> {
    return invoke('virgo_project_delete_permanent', { trashPath });
  },

  async projectEmptyTrash(): Promise<{ ok: boolean; deleted: number }> {
    return invoke('virgo_project_empty_trash');
  },

  async projectDuplicate(projectPath: string, newName?: string | null): Promise<{ ok: boolean; id: string; name: string; file_path: string }> {
    return invoke('virgo_project_duplicate', { projectPath, newName: newName ?? null });
  },

  async projectUpdateMeta(
    projectPath: string,
    patch: { name?: string; genre?: string; bpm?: number; key?: string; scale?: string; notes?: string }
  ): Promise<any> {
    return invoke('virgo_project_update_meta', { projectPath, patch });
  },

  async projectSetCoverArt(projectPath: string, file: File): Promise<{ ok: boolean; cover_art_path: string }> {
    const bytes = await fileToByteArray(file);
    return invoke('virgo_project_set_cover_art', { projectPath, filename: file.name, bytes });
  },

  async projectReadCover(projectPath: string, relCover: string): Promise<string> {
    return invoke<string>('virgo_project_read_cover', { projectPath, relCover });
  },

  async templatesList(): Promise<{ templates: any[] }> {
    return invoke('virgo_templates_list');
  },

  async templateSave(payload: {
    projectPath?: string | null;
    name: string;
    genre: string;
    description: string;
  }): Promise<any> {
    return invoke('virgo_template_save', {
      projectPath: payload.projectPath ?? null,
      name: payload.name,
      genre: payload.genre,
      description: payload.description,
    });
  },

  async templateCreateProject(templateId: string, projectName: string): Promise<{ ok: boolean; project: ProjectState }> {
    return invoke('virgo_template_create_project', { templateId, projectName });
  },

  async templateDelete(templateId: string): Promise<{ ok: boolean }> {
    return invoke('virgo_template_delete', { templateId });
  },

  async presetsList(): Promise<{ presets: any[] }> {
    return invoke('virgo_presets_list');
  },

  async presetSave(payload: {
    name: string;
    category: string;
    description: string;
    trackIds: string[];
  }): Promise<{ ok: boolean; id: string; name: string; tracks_count: number }> {
    return invoke('virgo_preset_save', {
      name: payload.name,
      category: payload.category,
      description: payload.description,
      trackIds: payload.trackIds,
    });
  },

  async presetApply(presetId: string): Promise<{ ok: boolean; name: string; added_tracks: number; first_track_id?: string }> {
    return invoke('virgo_preset_apply', { presetId });
  },

  async presetDelete(presetId: string): Promise<{ ok: boolean }> {
    return invoke('virgo_preset_delete', { presetId });
  },

  async vocalStudioSynthesize(payload: Record<string, any>): Promise<any> {
    return invoke('virgo_vocal_studio_synthesize', { payload });
  },

  async vocalStudioSend(payload: Record<string, any>): Promise<any> {
    return invoke('virgo_vocal_studio_send', { payload });
  },

  async vocalStudioSaveToLibrary(audioPath: string, name: string, category?: string): Promise<any> {
    return invoke('virgo_vocal_studio_save_to_library', {
      audioPath,
      name,
      category: category ?? 'Vocals',
    });
  },

  async mcpConsentState(): Promise<{ pipe_id: string; approved: string[]; pending: string[] }> {
    return invoke('virgo_mcp_consent_state');
  },

  async mcpRespondConsent(clientName: string, allow: boolean): Promise<{ ok: boolean }> {
    return invoke('virgo_mcp_respond_consent', { clientName, allow });
  },

  async openExportsFolder(folderPath?: string): Promise<boolean> {
    return invoke<boolean>('virgo_open_folder', { folderPath: folderPath ?? null });
  },

  async openUrl(url: string): Promise<boolean> {
    if (!isTauriRuntime()) {
      window.open(url, '_blank', 'noopener,noreferrer');
      return true;
    }
    return invoke<boolean>('virgo_open_url', { url });
  },

  async logFrontendEvent(payload: {
    level: string;
    target: string;
    message: string;
    details?: string;
    write_crash_report?: boolean;
  }): Promise<{ ok: boolean; crash_report_path?: string | null }> {
    if (!isTauriRuntime()) return { ok: false, crash_report_path: null };
    return invoke('virgo_log_frontend_event', { payload });
  },

  async logsTail(limit = 200, level?: string | null): Promise<LogsTailResponse> {
    return invoke<LogsTailResponse>('virgo_logs_tail', { limit, level: level ?? null });
  },

  async logsClear(): Promise<{ ok: boolean }> {
    return invoke('virgo_logs_clear');
  },

  async logsExportBundle(note?: string | null): Promise<{ ok: boolean; path: string; content: string }> {
    return invoke('virgo_logs_export_bundle', { note: note ?? null });
  },

  async audioTestTone(): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    return invoke<boolean>('virgo_audio_test_tone');
  },

  async getAppVersion(): Promise<string> {
    if (!isTauriRuntime()) return '2.0.1';
    return invoke<string>('virgo_get_app_version');
  },

  async getChangelog(): Promise<{ currentVersion: string; changelog: string }> {
    return invoke('virgo_get_changelog');
  },

  async checkForUpdates(): Promise<any> {
    return invoke('virgo_check_update');
  },

  async installSignedUpdate(): Promise<{ ok: boolean; installed: boolean; message?: string }> {
    return invoke('virgo_install_signed_update');
  },

  async dspBridge(action: string, payload: Record<string, any> = {}): Promise<any> {
    return invoke('virgo_dsp_bridge', { action, payload });
  },

  // Phase 2: Pure-Rust Real-Time WASAPI Audio Engine & Native WinMM MIDI
  async audioListDevices(): Promise<NativeAudioDevicesResponse> {
    return invoke<NativeAudioDevicesResponse>('virgo_audio_list_devices');
  },

  async audioConfigure(config: {
    driver_mode?: 'wasapi_shared' | 'wasapi_exclusive';
    output_device_id?: string | null;
    input_device_id?: string | null;
    midi_input_port?: string | null;
    sample_rate?: number;
    buffer_frames?: number;
  }): Promise<NativeAudioStatus> {
    return invoke<NativeAudioStatus>('virgo_audio_configure', { config });
  },

  async audioPlay(startBeat?: number): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('virgo_audio_play', { startBeat: startBeat ?? null });
  },

  async audioPause(): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('virgo_audio_pause');
  },

  async audioStop(): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('virgo_audio_stop');
  },

  async audioSeek(beat: number): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('virgo_audio_seek', { beat });
  },

  async audioLiveMidi(event: {
    kind: 'note_on' | 'note_off' | 'all_notes_off';
    track_id?: string | null;
    pitch?: number;
    velocity?: number;
  }): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('virgo_audio_live_midi', { event });
  },

  async audioStartRecording(trackId: string, countInBars = 1, latencyMs = 12): Promise<any> {
    return invoke('virgo_audio_start_recording', { trackId, countInBars, latencyMs });
  },

  async audioStopRecording(): Promise<any> {
    return invoke('virgo_audio_stop_recording');
  },

  // Phase 3: Pure-Rust DiffSinger ONNX Vocals & Harmony Stack
  async vocalsRuntimeStatus(): Promise<VocalsRuntimeStatus> {
    return invoke<VocalsRuntimeStatus>('virgo_vocals_runtime_status');
  },

  async vocalsListVoicebanks(): Promise<VoicebankInfo[]> {
    return invoke<VoicebankInfo[]>('virgo_vocals_list_voicebanks');
  },

  async vocalsGenerateHarmony(payload: {
    track_id: string;
    clip_id?: string | null;
    preset: string;
    lyrics?: string;
    notes?: any[];
    language?: string;
    voicebank?: string | null;
    synthesize_audio?: boolean;
  }): Promise<any> {
    return invoke('virgo_vocals_generate_harmony', { payload });
  },

  // Phase 4: Isolated 64-Bit CLAP & VST3 Plugin Hosting
  async pluginsList(): Promise<{ plugins: ScannedPluginInfo[]; stats: PluginHostStats; quarantined: any[] }> {
    return invoke('virgo_plugins_list');
  },

  async pluginsScan(extraDirs: string[] = []): Promise<{ plugins: ScannedPluginInfo[]; stats: PluginHostStats; quarantined: any[] }> {
    return invoke('virgo_plugins_scan', { extraDirs });
  },

  async pluginsSetIsolation(mode: 'by_binary' | 'by_vendor' | 'per_instance'): Promise<PluginHostStats> {
    return invoke('virgo_plugins_set_isolation', { mode });
  },

  async pluginsLoadSlot(payload: {
    track_id: string;
    format: string;
    path: string;
    plugin_id: string;
    name: string;
    vendor: string;
  }): Promise<{ ok: boolean; slot_id: string; params: PluginParamInfo[]; latency_samples: number }> {
    return invoke('virgo_plugins_load_slot', { payload });
  },

  async pluginsGetParams(slotId: string): Promise<PluginParamInfo[]> {
    return invoke('virgo_plugins_get_params', { slotId });
  },

  async pluginsSetParam(slotId: string, paramId: number, value: number): Promise<void> {
    await invoke('virgo_plugins_set_param', { slotId, paramId, value });
  },

  async pluginsSaveState(trackId: string, slotId: string): Promise<{ ok: boolean; sha256: string }> {
    return invoke('virgo_plugins_save_state', { trackId, slotId });
  },

  async pluginsOpenEditor(slotId: string, title: string): Promise<any> {
    return invoke('virgo_plugins_open_editor', { slotId, title });
  },

  async pluginsCloseEditor(slotId: string): Promise<void> {
    await invoke('virgo_plugins_close_editor', { slotId });
  },

  async pluginsRemoveSlot(trackId: string, slotId: string): Promise<void> {
    await invoke('virgo_plugins_remove_slot', { trackId, slotId });
  },

  // Phase 5: Take Comping Flattener & DAW Project Importer (.dawproject / .mid / .als / .flp)
  async compFlatten(trackId: string, clipId: string): Promise<any> {
    return invoke('virgo_comp_flatten', { trackId, clipId });
  },

  async importExternalProject(file: File): Promise<ExternalImportResult> {
    const bytes = await fileToByteArray(file);
    return invoke<ExternalImportResult>('virgo_import_external_project', { filename: file.name, bytes });
  },

  // Phase 6: In-App AI Producer Workspace (Transactional Dry/Wet Preview + Diff Cards)
  async aiProducerPropose(payload: {
    prompt: string;
    action_preset?: string | null;
    provider: 'builtin' | 'ollama' | 'openai';
    endpoint?: string | null;
    model?: string | null;
  }): Promise<AiProducerProposal> {
    return invoke<AiProducerProposal>('virgo_ai_producer_propose', { payload });
  },

  async aiProducerApply(): Promise<{ ok: boolean; summary: string }> {
    return invoke('virgo_ai_producer_apply');
  },

  async aiProducerDiscard(): Promise<{ ok: boolean; summary: string }> {
    return invoke('virgo_ai_producer_discard');
  },

  async aiProducerKeyStatus(): Promise<{ configured: boolean; key_preview: string }> {
    return invoke('virgo_ai_producer_key_status');
  },

  async aiProducerSetKey(apiKey: string | null): Promise<{ configured: boolean; key_preview: string }> {
    return invoke('virgo_ai_producer_set_key', { apiKey });
  },

  // Native Tauri v2 window controls (replacing Electron preload bridge)
  async windowMinimize(): Promise<void> {
    if (!isTauriRuntime()) return;
    await getCurrentWindow().minimize();
  },

  async windowMaximizeToggle(): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    const win = getCurrentWindow();
    await win.toggleMaximize();
    return win.isMaximized();
  },

  async windowClose(): Promise<void> {
    if (!isTauriRuntime()) return;
    await getCurrentWindow().close();
  },

  async windowIsMaximized(): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    return getCurrentWindow().isMaximized();
  },

  async setZoomFactor(factor: number): Promise<number> {
    const clamped = Math.max(0.75, Math.min(1.5, Number(factor) || 1));
    if (isTauriRuntime()) {
      await getCurrentWebview().setZoom(clamped);
    }
    return clamped;
  },

  onWindowMaximizedChange(cb: (maximized: boolean) => void): () => void {
    if (!isTauriRuntime()) return () => {};
    let disposed = false;
    let unlisten: UnlistenFn | null = null;
    const win = getCurrentWindow();
    void win
      .onResized(async () => {
        try {
          if (!disposed) cb(await win.isMaximized());
        } catch {
          // ignore
        }
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  },

  onStateSync(cb: (evt: StateSyncEvent) => void): () => void {
    if (!isTauriRuntime()) return () => {};
    let disposed = false;
    let unlisten: UnlistenFn | null = null;
    void listen<StateSyncEvent>('virgo:state-sync', (ev) => {
      if (!disposed) cb(ev.payload);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  },

  onProblems(cb: (problems: ProjectProblem[]) => void): () => void {
    if (!isTauriRuntime()) return () => {};
    let disposed = false;
    let unlisten: UnlistenFn | null = null;
    void listen<{ problems: ProjectProblem[] }>('virgo:problems', (ev) => {
      if (!disposed) cb(ev.payload?.problems || []);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  },

  onMcpConsentRequest(cb: (req: McpConsentRequestEvent) => void): () => void {
    if (!isTauriRuntime()) return () => {};
    let disposed = false;
    let unlisten: UnlistenFn | null = null;
    void listen<McpConsentRequestEvent>('virgo:mcp-consent-request', (ev) => {
      if (!disposed) cb(ev.payload);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  },

  onNativeMeters(cb: (evt: NativeMeterEvent) => void): () => void {
    if (!isTauriRuntime()) return () => {};
    let disposed = false;
    let unlisten: UnlistenFn | null = null;
    void listen<NativeMeterEvent>('virgo:meters', (ev) => {
      if (!disposed) cb(ev.payload);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  },

  onAutosaveStatus(cb: (evt: { dirty: boolean; autosave_enabled: boolean }) => void): () => void {
    if (!isTauriRuntime()) return () => {};
    let disposed = false;
    let unlisten: UnlistenFn | null = null;
    void listen<{ dirty: boolean; autosave_enabled: boolean }>('virgo:autosave-status', (ev) => {
      if (!disposed) cb(ev.payload);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  },

  onFocusProStudio(cb: (evt: { track_id?: string; clip_id?: string; project_name?: string }) => void): () => void {
    if (!isTauriRuntime()) return () => {};
    let disposed = false;
    let unlisten: UnlistenFn | null = null;
    void listen<{ track_id?: string; clip_id?: string; project_name?: string }>('virgo:focus-pro-studio', (ev) => {
      if (!disposed) cb(ev.payload);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  },

  onProjectsUpdated(cb: (evt: { action?: string }) => void): () => void {
    if (!isTauriRuntime()) return () => {};
    let disposed = false;
    let unlisten: UnlistenFn | null = null;
    void listen<{ action?: string }>('virgo:projects-updated', (ev) => {
      if (!disposed) cb(ev.payload);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  },

  onPresetsUpdated(cb: (evt: { action?: string }) => void): () => void {
    if (!isTauriRuntime()) return () => {};
    let disposed = false;
    let unlisten: UnlistenFn | null = null;
    void listen<{ action?: string }>('virgo:presets-updated', (ev) => {
      if (!disposed) cb(ev.payload);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  },

  async visualizerExportBegin(opts: {
    width: number;
    height: number;
    fps: number;
    filename?: string;
    start_beat?: number;
    end_beat?: number;
  }): Promise<{
    ok: boolean;
    job_id: string;
    duration_s: number;
    total_frames: number;
    fps: number;
    width: number;
    height: number;
    ffmpeg_available: boolean;
    frame_energies: number[];
    frame_bass: number[];
  }> {
    if (!isTauriRuntime()) {
      throw new Error('Offline MP4 video export requires Virgo Studio desktop runtime');
    }
    return invoke('virgo_visualizer_export_begin', {
      width: opts.width,
      height: opts.height,
      fps: opts.fps,
      filename: opts.filename ?? null,
      startBeat: opts.start_beat ?? null,
      endBeat: opts.end_beat ?? null,
    });
  },

  async visualizerExportFrames(
    jobId: string,
    startIndex: number,
    framesBase64: string[],
  ): Promise<{ ok: boolean; written: number }> {
    return invoke('virgo_visualizer_export_frames', {
      jobId,
      startIndex,
      framesBase64,
    });
  },

  async visualizerExportFinish(jobId: string): Promise<{
    ok: boolean;
    output_path: string;
    exports_dir: string;
    size_bytes: number;
  }> {
    return invoke('virgo_visualizer_export_finish', { jobId });
  },

  async visualizerExportCancel(jobId: string): Promise<{ ok: boolean; cancelled: boolean }> {
    return invoke('virgo_visualizer_export_cancel', { jobId });
  },

  onLibraryUpdated(cb: (evt: { category?: string }) => void): () => void {
    if (!isTauriRuntime()) return () => {};
    let disposed = false;
    let unlisten: UnlistenFn | null = null;
    void listen<{ category?: string }>('virgo:library-updated', (ev) => {
      if (!disposed) cb(ev.payload);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  },
};
