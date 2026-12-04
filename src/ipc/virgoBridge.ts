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
  project_dir: string;
  problems: ProjectProblem[];
  pipe_id: string;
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

  async secretsStatus(): Promise<{ configured: boolean; key_preview: string; secrets_path: string }> {
    return invoke('virgo_secrets_status');
  },

  async secretsSetElevenLabs(apiKey: string | null): Promise<{ configured: boolean; key_preview: string; secrets_path: string }> {
    return invoke('virgo_secrets_set_elevenlabs', { apiKey });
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

  async getAppVersion(): Promise<string> {
    if (!isTauriRuntime()) return '2.0.0-alpha.3';
    return invoke<string>('virgo_get_app_version');
  },

  async getChangelog(): Promise<{ currentVersion: string; changelog: string }> {
    return invoke('virgo_get_changelog');
  },

  async checkForUpdates(): Promise<any> {
    return invoke('virgo_check_update');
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
    let unlisten: UnlistenFn | null = null;
    const win = getCurrentWindow();
    void win.onResized(async () => {
      try {
        cb(await win.isMaximized());
      } catch {
        // ignore
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  },

  onStateSync(cb: (evt: StateSyncEvent) => void): () => void {
    if (!isTauriRuntime()) return () => {};
    let unlisten: UnlistenFn | null = null;
    void listen<StateSyncEvent>('virgo:state-sync', (ev) => cb(ev.payload)).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  },

  onProblems(cb: (problems: ProjectProblem[]) => void): () => void {
    if (!isTauriRuntime()) return () => {};
    let unlisten: UnlistenFn | null = null;
    void listen<{ problems: ProjectProblem[] }>('virgo:problems', (ev) => {
      cb(ev.payload?.problems || []);
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  },

  onMcpConsentRequest(cb: (req: McpConsentRequestEvent) => void): () => void {
    if (!isTauriRuntime()) return () => {};
    let unlisten: UnlistenFn | null = null;
    void listen<McpConsentRequestEvent>('virgo:mcp-consent-request', (ev) => cb(ev.payload)).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  },

  onNativeMeters(cb: (evt: NativeMeterEvent) => void): () => void {
    if (!isTauriRuntime()) return () => {};
    let unlisten: UnlistenFn | null = null;
    void listen<NativeMeterEvent>('virgo:meters', (ev) => cb(ev.payload)).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  },
};
