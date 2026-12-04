import { create } from 'zustand';
import {
  CatalogData,
  Clip,
  FXType,
  MixAnalysis,
  ProjectState,
  SfxItem,
  Track,
  VaultMemoryItem,
} from '../types/daw';
import { audioEngine } from '../audio/AudioEngine';
import { usePlaybackStore } from './usePlaybackStore';
import {
  fileToBase64,
  McpConsentRequestEvent,
  ProjectProblem,
  virgoBridge,
} from '../ipc/virgoBridge';
import { useWorkspaceStore } from './useWorkspaceStore';
import { virgoLog } from '../utils/logger';

export type BottomTab = 'piano_roll' | 'step_seq' | 'mixer' | 'vocal_studio' | 'sfx_library';
export type InspectorTab = 'basic' | 'fx' | 'voice_changer' | 'speed' | 'instrument';
export type StudioUiMode = 'pro' | 'play';
export type WorkspaceLayout = 'split' | 'arrangement' | 'piano_roll' | 'mixer';
export type ArrangementTool = 'select' | 'paint';
export type VirgoThemeId =
  | 'cosmic-temple'
  | 'botanical-sanctuary'
  | 'neon-mythwave'
  | 'studio-white'
  | 'studio-gray'
  | 'pitch-black';
export type VirgoIconId = 'virgo-constellation-medallion';

function readStored<T extends string>(key: string, fallback: T): T {
  try {
    return (localStorage.getItem(key) as T) || fallback;
  } catch {
    return fallback;
  }
}

interface AgentToast {
  id: number;
  source: string;
  summary: string;
}

interface DawStore {
  project: ProjectState | null;
  catalog: CatalogData | null;
  selectedTrackId: string | null;
  selectedClipId: string | null;
  activeBottomTab: BottomTab;
  workspaceLayout: WorkspaceLayout;
  showChannelRack: boolean;
  arrangementTool: ArrangementTool;
  inspectorTab: InspectorTab;
  showInspector: boolean;
  sfxLibrary: { sfx_dir: string; categories: string[]; items: SfxItem[] } | null;
  uiMode: StudioUiMode;
  theme: VirgoThemeId;
  iconId: VirgoIconId;
  showBrainDrawer: boolean;
  showAnalyzerModal: boolean;
  analyzerModalTab: 'doctor' | 'export';
  showProjectModal: boolean;
  showSettingsModal: boolean;
  showGuideModal: boolean;
  guideInitialTopic: string | null;
  helpTipsEnabled: boolean;
  activeTour: 'play' | 'pro' | null;
  wsConnected: boolean;
  backendOnline: boolean;
  initError: string | null;
  canUndo: boolean;
  canRedo: boolean;
  autosaveEnabled: boolean;
  dirtyOnDisk: boolean;
  projectDir: string;
  pipeId: string;
  projectProblems: ProjectProblem[];
  mcpPendingClient: McpConsentRequestEvent | null;
  isPlaying: boolean;
  isRecording: boolean;
  micNoiseCancel: boolean;
  toast: AgentToast | null;
  lastAnalysis: MixAnalysis | null;
  lastPreviewPath: string | null;
  busyLabel: string | null;
  vaultItems: VaultMemoryItem[];

  // Initialization & Live Sync
  init: () => Promise<void>;
  setAutosaveEnabled: (v: boolean) => Promise<void>;
  respondMcpConsent: (clientName: string, allow: boolean) => Promise<void>;
  setActiveBottomTab: (tab: BottomTab) => void;
  setWorkspaceLayout: (layout: WorkspaceLayout) => void;
  toggleWorkspaceFocus: (target: Exclude<WorkspaceLayout, 'split'>) => void;
  setShowChannelRack: (v: boolean) => void;
  setArrangementTool: (tool: ArrangementTool) => void;
  setInspectorTab: (tab: InspectorTab) => void;
  setShowInspector: (v: boolean) => void;
  setUiMode: (mode: StudioUiMode) => void;
  setTheme: (theme: VirgoThemeId) => void;
  setIconId: (iconId: VirgoIconId) => void;
  selectTrack: (trackId: string, clipId?: string | null) => void;
  setShowBrainDrawer: (v: boolean) => void;
  setShowAnalyzerModal: (v: boolean, tab?: 'doctor' | 'export') => void;
  setAnalyzerModalTab: (tab: 'doctor' | 'export') => void;
  setShowProjectModal: (v: boolean) => void;
  setShowSettingsModal: (v: boolean) => void;
  setShowGuideModal: (v: boolean) => void;
  openGuideTopic: (topicId: string) => void;
  setHelpTipsEnabled: (v: boolean) => void;
  startTour: (tour: 'play' | 'pro') => void;
  stopTour: () => void;
  notify: (summary: string, source?: string) => void;

  // Transport Audio
  play: () => Promise<void>;
  pause: () => void;
  stop: () => void;
  seek: (beat: number) => void;
  toggleRecord: () => Promise<void>;
  setMicNoiseCancel: (v: boolean) => void;

  // Unified Rust Command Mutations
  commitProject: (next: ProjectState, summary: string, pushUndo?: boolean) => Promise<void>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  createProject: (name: string, genre: string, bpm?: number, key?: string, scale?: string, withStarterTracks?: boolean) => Promise<void>;
  saveProject: (path?: string) => Promise<string | null>;
  loadProject: (path: string) => Promise<void>;
  listSavedProjects: () => Promise<any[]>;
  updateTransport: (updates: Partial<ProjectState['transport']>) => Promise<void>;
  addTrack: (name: string, trackType: 'midi' | 'drums' | 'sf2' | 'audio', presetName?: string) => Promise<void>;
  deleteTrack: (trackId: string) => Promise<void>;
  updateTrackMixer: (trackId: string, updates: Partial<Track>) => Promise<void>;
  createTrackGroup: (name: string, color?: string, initialTrackIds?: string[]) => Promise<string | null>;
  assignTrackToGroup: (trackId: string, groupId: string | null) => Promise<void>;
  toggleGroupMute: (groupId: string) => Promise<void>;
  toggleGroupSolo: (groupId: string, exclusive?: boolean) => Promise<void>;
  toggleGroupCollapsed: (groupId: string) => Promise<void>;
  deleteTrackGroup: (groupId: string) => Promise<void>;
  setTrackInstrument: (trackId: string, body: Record<string, any>) => Promise<void>;
  setSynthParams: (trackId: string, updates: Record<string, any>) => Promise<void>;
  addOrUpdateFX: (trackId: string, fxType: FXType, params?: Record<string, any>, enabled?: boolean, fxId?: string, remove?: boolean) => Promise<void>;
  generateChords: (trackId: string, opts: Record<string, any>) => Promise<void>;
  humanizeMidi: (trackId: string, clipId?: string) => Promise<void>;
  addMarker: (name: string, beat: number, color?: string) => Promise<void>;
  deleteMarker: (markerId: string) => Promise<void>;
  runTimeRangeOp: (op: 'duplicate_range' | 'insert_silence' | 'delete_range', startBeat: number, endBeat: number) => Promise<void>;
  toggleTrackFreeze: (trackId: string) => Promise<void>;
  setTempoMap: (tempoMap: Array<{ beat: number; bpm: number; curve: 'step' | 'ramp' }>) => Promise<void>;

  // Vocals, Audio Upload, Vocaloid, Bounce, SFX, ElevenLabs
  uploadAudioFile: (trackId: string, file: File | Blob, clipName: string, startBeat?: number) => Promise<Clip | null>;
  importExternalAudioFile: (file: File, targetTrackId?: string | null, startBeat?: number) => Promise<Clip | null>;
  processVocalClip: (trackId: string, clipId: string, payload: Record<string, any>) => Promise<Clip | null>;
  generateVocaloid: (trackId: string, payload: Record<string, any>) => Promise<Clip | null>;
  bounceMidiClip: (trackId: string, clipId: string) => Promise<{ track: Track; clip: Clip } | null>;
  splitSelectedClipAtPlayhead: () => Promise<void>;
  duplicateSelectedClip: () => Promise<void>;
  deleteSelectedClip: () => Promise<void>;
  fetchSfxLibrary: () => Promise<void>;
  uploadSfxFile: (file: File, category: string) => Promise<SfxItem | null>;
  addSfxToTimeline: (sfxPath: string, startBeat?: number, trackId?: string | null, clipName?: string) => Promise<Clip | null>;
  getElevenLabsStatus: () => Promise<{ configured: boolean; key_preview: string; secrets_path: string }>;
  saveElevenLabsKey: (apiKey: string | null, testConnection?: boolean) => Promise<any>;
  fetchElevenLabsVoices: () => Promise<any[]>;
  generateElevenLabsTts: (payload: Record<string, any>) => Promise<Clip | null>;

  // Render, Mix Analysis & Export
  runMixAnalysis: () => Promise<MixAnalysis | null>;
  applyMixFixes: () => Promise<{
    applied_fixes: Array<{ id: string; title: string; detail: string }>;
    before_analysis: MixAnalysis;
    after_analysis: MixAnalysis;
  } | null>;
  exportSong: (opts: { format: string; target_lufs: number | null; export_stems: string; export_name?: string }) => Promise<any>;
  exportDawProject: (opts: { format: 'dawproject' | 'mid' | 'virgodaw' | 'all'; include_stems: boolean; export_name?: string }) => Promise<any>;

  // Vault Memory
  searchBrain: (query?: string) => Promise<void>;
  saveToBrain: (payload: Record<string, any>) => Promise<any>;
  logBrainSession: (summary: string, endSession?: boolean) => Promise<any>;
}

let toastCounter = 0;
let listenersBound = false;
let latestSyncedRevision = -1;
let lastTransportStartMs = 0;

// Coalescing 25 ms trailing-edge IPC queues for high-frequency slider/knob drags.
// Prevents IPC flooding AND keeps dragged faders/knobs from snapping back on stale echoes.
const pendingMixer = new Map<string, Record<string, any>>();
const mixerTimers = new Map<string, number>();
let inFlightMixer = new Set<string>();

const pendingSynth = new Map<string, Record<string, any>>();
const synthTimers = new Map<string, number>();
let inFlightSynth = new Set<string>();

let pendingTransport: Record<string, any> | null = null;
let transportTimer: number | null = null;
let inFlightTransport = false;

function overlayPendingLocalParams(incoming: ProjectState, current: ProjectState | null): ProjectState {
  if (!current) return incoming;
  const hasMixer = pendingMixer.size > 0 || inFlightMixer.size > 0;
  const hasSynth = pendingSynth.size > 0 || inFlightSynth.size > 0;
  const hasTrans = pendingTransport !== null || inFlightTransport;
  if (!hasMixer && !hasSynth && !hasTrans) return incoming;

  const curById = new Map(current.tracks.map((t) => [t.id, t]));
  const nextTracks = hasMixer || hasSynth
    ? incoming.tracks.map((t) => {
        const cur = curById.get(t.id);
        if (!cur) return t;
        let patched = t;
        if (pendingMixer.has(t.id) || inFlightMixer.has(t.id)) {
          const pend = pendingMixer.get(t.id);
          if (pend) {
            patched = { ...patched, ...pend };
          } else {
            patched = {
              ...patched,
              volume: cur.volume,
              pan: cur.pan,
              send_reverb: cur.send_reverb,
              send_delay: cur.send_delay,
            };
          }
        }
        if (pendingSynth.has(t.id) || inFlightSynth.has(t.id)) {
          const pend = pendingSynth.get(t.id) || {};
          patched = {
            ...patched,
            instrument: {
              ...patched.instrument,
              synth: { ...cur.instrument.synth, ...pend },
            },
          };
        }
        return patched;
      })
    : incoming.tracks;

  const nextTransport = hasTrans
    ? {
        ...incoming.transport,
        ...(pendingTransport || {
          bpm: current.transport.bpm,
          master_volume: current.transport.master_volume,
        }),
      }
    : incoming.transport;

  return {
    ...incoming,
    transport: nextTransport,
    tracks: nextTracks,
  };
}

export const useDawStore = create<DawStore>((set, get) => ({
  project: null,
  catalog: null,
  selectedTrackId: null,
  selectedClipId: null,
  activeBottomTab: readStored<BottomTab>('virgo_daw_bottom_tab', 'piano_roll'),
  workspaceLayout: readStored<WorkspaceLayout>('virgo_daw_workspace_layout', 'split'),
  showChannelRack: false,
  arrangementTool: 'select',
  inspectorTab: readStored<InspectorTab>('virgo_daw_inspector_tab', 'basic'),
  showInspector: readStored<string>('virgo_daw_show_inspector', 'on') !== 'off',
  sfxLibrary: null,
  uiMode: readStored<StudioUiMode>('virgo_daw_ui_mode', 'pro'),
  theme: readStored<VirgoThemeId>('virgo_daw_theme', 'cosmic-temple'),
  iconId: 'virgo-constellation-medallion',
  showBrainDrawer: readStored<string>('virgo_daw_brain_drawer', 'off') === 'on',
  showAnalyzerModal: false,
  analyzerModalTab: 'doctor',
  showProjectModal: false,
  showSettingsModal: false,
  showGuideModal: false,
  guideInitialTopic: null,
  helpTipsEnabled: readStored<string>('virgo_daw_help_tips', 'on') === 'on',
  activeTour: null,
  wsConnected: false,
  backendOnline: false,
  initError: null,
  canUndo: false,
  canRedo: false,
  autosaveEnabled: readStored<string>('virgo_autosave_enabled', 'on') !== 'off',
  dirtyOnDisk: false,
  projectDir: '',
  pipeId: '',
  projectProblems: [],
  mcpPendingClient: null,
  isPlaying: false,
  isRecording: false,
  micNoiseCancel: readStored<string>('virgo_mic_noise_cancel', 'on') !== 'off',
  toast: null,
  lastAnalysis: null,
  lastPreviewPath: null,
  busyLabel: null,
  vaultItems: [],

  notify: (summary, source = 'ui') => {
    const id = ++toastCounter;
    set({ toast: { id, source, summary } });
    window.setTimeout(() => {
      if (get().toast?.id === id) set({ toast: null });
    }, 3800);
  },

  init: async () => {
    // Route high-frequency playhead & meters into dedicated usePlaybackStore (ZERO semantic UI re-renders!)
    audioEngine.onPlayhead = (beat, countIn) => {
      usePlaybackStore.getState().setPlayhead(beat, countIn);
    };
    audioEngine.onMeter = (meters) => {
      usePlaybackStore.getState().setMeters(meters);
    };

    set({ initError: null });
    try {
      const [snap, cat] = await Promise.all([virgoBridge.getState(), virgoBridge.getCatalog()]);
      const prevTrackId = get().selectedTrackId;
      const keptTrack = prevTrackId ? snap.project.tracks.find((t) => t.id === prevTrackId) : null;
      const firstTrack = keptTrack || snap.project.tracks[1] || snap.project.tracks[0] || null;
      const prevClipId = get().selectedClipId;
      const keptClip =
        prevClipId && firstTrack?.clips.some((c) => c.id === prevClipId)
          ? prevClipId
          : firstTrack?.clips[0]?.id || null;

      // Sync stored Auto-Save preference with the authoritative Rust Session engine
      const prefAutosave = get().autosaveEnabled;
      if (prefAutosave !== snap.autosave_enabled) {
        void virgoBridge.setAutosave(prefAutosave).catch((e) => {
          virgoLog.warn('session.autosave', 'Could not sync autosave preference', String(e));
        });
      }

      if (snap.audio_warning) {
        useWorkspaceStore.getState().setAudioStartupWarning(snap.audio_warning);
        get().notify(snap.audio_warning, 'error');
      } else {
        useWorkspaceStore.getState().setAudioStartupWarning(null);
      }

      // Restore persisted native WASAPI audio preferences on desktop startup
      if (virgoBridge.isDesktop()) {
        try {
          const rawAudio = localStorage.getItem('virgo_native_audio_prefs_v2');
          if (rawAudio) {
            const parsed = JSON.parse(rawAudio);
            if (parsed && typeof parsed === 'object') {
              void virgoBridge.audioConfigure(parsed).catch((e) => {
                virgoLog.warn('audio.restore', 'Could not restore saved WASAPI config', String(e));
              });
            }
          }
        } catch {
          // ignore malformed localStorage
        }
      }

      latestSyncedRevision = snap.revision ?? snap.project.version ?? 0;
      set({
        project: snap.project,
        catalog: cat,
        backendOnline: true,
        wsConnected: true,
        initError: null,
        canUndo: snap.can_undo,
        canRedo: snap.can_redo,
        autosaveEnabled: prefAutosave,
        dirtyOnDisk: Boolean(snap.dirty),
        projectDir: snap.project_dir,
        pipeId: snap.pipe_id,
        projectProblems: snap.problems || [],
        selectedTrackId: firstTrack?.id || null,
        selectedClipId: keptClip,
      });
      audioEngine.syncProject(snap.project);
    } catch (err: any) {
      const msg = err?.message || String(err);
      virgoLog.error('session.init', 'Session initialization failed', err);
      set({ initError: msg, backendOnline: false, wsConnected: false });
      get().notify(`Studio engine init failed: ${msg}`, 'error');
    }

    if (!listenersBound) {
      listenersBound = true;
      virgoBridge.onStateSync((msg) => {
        if (!msg?.project) return;
        const rev = typeof msg.revision === 'number' ? msg.revision : msg.project.version ?? 0;
        // Drop strictly older out-of-order UI echoes (always accept project switches, mcp, or watcher).
        const prevProj = get().project;
        const sameProject = prevProj && prevProj.id === msg.project.id;
        if (sameProject && msg.source === 'ui' && rev < latestSyncedRevision) {
          return;
        }
        latestSyncedRevision = rev;

        const incoming =
          sameProject && msg.source === 'ui'
            ? overlayPendingLocalParams(msg.project, prevProj)
            : msg.project;
        const prevSel = get().selectedTrackId;
        const stillExists = incoming.tracks.some((t) => t.id === prevSel);
        const nextTrackId = stillExists ? prevSel : incoming.tracks[0]?.id || null;
        const nextTrack = incoming.tracks.find((t) => t.id === nextTrackId);
        const prevClip = get().selectedClipId;
        const nextClipId = nextTrack?.clips.some((c) => c.id === prevClip)
          ? prevClip
          : nextTrack?.clips[0]?.id || null;

        // Only invalidate processed audio buffers whose path actually changed (fixes v1 cache thrash!)
        const prevProcPaths = new Set<string>();
        if (prevProj) {
          for (const t of prevProj.tracks) {
            for (const c of t.clips) {
              if (c.processed_audio_path) prevProcPaths.add(`${c.id}:${c.processed_audio_path}`);
            }
          }
        }
        for (const t of incoming.tracks) {
          for (const c of t.clips) {
            if (c.processed_audio_path && !prevProcPaths.has(`${c.id}:${c.processed_audio_path}`)) {
              audioEngine.invalidateAudioCache(c.processed_audio_path);
            }
          }
        }

        set({
          project: incoming,
          canUndo: !!msg.can_undo,
          canRedo: !!msg.can_redo,
          autosaveEnabled: typeof msg.autosave_enabled === 'boolean' ? msg.autosave_enabled : get().autosaveEnabled,
          dirtyOnDisk: typeof msg.dirty === 'boolean' ? msg.dirty : get().dirtyOnDisk,
          projectDir: msg.project_dir || get().projectDir,
          projectProblems: msg.problems || [],
          selectedTrackId: nextTrackId,
          selectedClipId: nextClipId,
        });
        audioEngine.syncProject(incoming);

        if ((msg.source === 'mcp' || msg.source === 'watcher') && msg.summary) {
          get().notify(`${msg.source === 'mcp' ? 'MCP Agent' : 'Live Sync'}: ${msg.summary}`, msg.source);
        }
      });

      virgoBridge.onProblems((problems) => {
        set({ projectProblems: problems });
      });

      virgoBridge.onAutosaveStatus((ev) => {
        set({
          dirtyOnDisk: Boolean(ev.dirty),
          autosaveEnabled:
            typeof ev.autosave_enabled === 'boolean'
              ? ev.autosave_enabled
              : get().autosaveEnabled,
        });
      });

      virgoBridge.onMcpConsentRequest((req) => {
        set({ mcpPendingClient: req });
      });

      virgoBridge.onNativeMeters((m) => {
        const pb = usePlaybackStore.getState();
        pb.setNativeTelemetry({
          underruns: m.underruns,
          sampleRate: m.sample_rate,
          bufferFrames: m.buffer_frames,
          nativeEngineActive: true,
        });
        if (m.playing || m.recording || m.count_in_beats > 0) {
          pb.setPlayhead(m.beat_pos, m.count_in_beats);
        }
        // Keep transport Play state in sync if native engine stopped naturally or errored
        const curState = get();
        const graceElapsed = performance.now() - lastTransportStartMs > 450;
        if (graceElapsed && curState.isPlaying && !m.playing && !m.recording && m.count_in_beats <= 0) {
          set({ isPlaying: false });
        }
        const rmsL = m.master_peak_l * 0.707;
        const rmsR = m.master_peak_r * 0.707;
        const rmsAvg = Math.max(1e-5, (rmsL + rmsR) * 0.5);
        pb.setMeters({
          masterPeakL: m.master_peak_l,
          masterPeakR: m.master_peak_r,
          masterRmsL: rmsL,
          masterRmsR: rmsR,
          masterLufs: Math.max(-70, 20 * Math.log10(rmsAvg) - 0.691),
          correlation: 1,
          trackPeaks: m.track_peaks || {},
          cpuLoadPct: m.cpu_load_pct,
        });
      });
    }
  },

  setAutosaveEnabled: async (enabled) => {
    try {
      localStorage.setItem('virgo_autosave_enabled', enabled ? 'on' : 'off');
    } catch {
      // ignore
    }
    set({ autosaveEnabled: enabled });
    try {
      await virgoBridge.setAutosave(enabled);
    } catch {
      // ignore outside Tauri
    }
  },

  respondMcpConsent: async (clientName, allow) => {
    try {
      await virgoBridge.mcpRespondConsent(clientName, allow);
      get().notify(
        allow ? `Approved MCP client '${clientName}' for this session` : `Denied MCP client '${clientName}'`,
        'ui'
      );
    } catch (err: any) {
      virgoLog.error('mcp.consent', 'Failed to respond to MCP consent request', err);
      get().notify(`MCP consent error: ${err?.message || err}`, 'error');
    } finally {
      set({ mcpPendingClient: null });
    }
  },

  setActiveBottomTab: (tab) => {
    try {
      localStorage.setItem('virgo_daw_bottom_tab', tab);
    } catch {
      // ignore
    }
    set({ activeBottomTab: tab });
    if (tab === 'sfx_library') {
      void get().fetchSfxLibrary();
    }
  },
  setWorkspaceLayout: (layout) => {
    try {
      localStorage.setItem('virgo_daw_workspace_layout', layout);
    } catch {
      // ignore
    }
    if (layout === 'piano_roll') {
      set({ workspaceLayout: layout, activeBottomTab: 'piano_roll' });
    } else if (layout === 'mixer') {
      set({ workspaceLayout: layout, activeBottomTab: 'mixer' });
    } else {
      set({ workspaceLayout: layout });
    }
  },
  toggleWorkspaceFocus: (target) => {
    const cur = get().workspaceLayout;
    const next: WorkspaceLayout = cur === target ? 'split' : target;
    get().setWorkspaceLayout(next);
  },
  setShowChannelRack: (v) => set({ showChannelRack: v }),
  setArrangementTool: (tool) => set({ arrangementTool: tool }),
  setInspectorTab: (tab) => {
    try {
      localStorage.setItem('virgo_daw_inspector_tab', tab);
    } catch {
      // ignore
    }
    set({ inspectorTab: tab, showInspector: true });
  },
  setShowInspector: (v) => {
    try {
      localStorage.setItem('virgo_daw_show_inspector', v ? 'on' : 'off');
    } catch {
      // ignore
    }
    set({ showInspector: v });
  },
  setUiMode: (uiMode) => {
    try {
      localStorage.setItem('virgo_daw_ui_mode', uiMode);
    } catch {
      // ignore
    }
    set({ uiMode });
  },
  setTheme: (theme) => {
    try {
      localStorage.setItem('virgo_daw_theme', theme);
    } catch {
      // ignore
    }
    document.documentElement.setAttribute('data-theme', theme);
    set({ theme });
  },
  setIconId: (iconId) => {
    try {
      localStorage.setItem('virgo_daw_icon', iconId);
    } catch {
      // ignore
    }
    set({ iconId });
  },
  setShowBrainDrawer: (v) => {
    try {
      localStorage.setItem('virgo_daw_brain_drawer', v ? 'on' : 'off');
    } catch {
      // ignore
    }
    set({ showBrainDrawer: v });
    if (v) void get().searchBrain();
  },
  setShowAnalyzerModal: (v, tab) =>
    set((state) => ({
      showAnalyzerModal: v,
      analyzerModalTab: tab ?? state.analyzerModalTab,
    })),
  setAnalyzerModalTab: (tab) => set({ analyzerModalTab: tab }),
  setShowProjectModal: (v) => set({ showProjectModal: v }),
  setShowSettingsModal: (v) => set({ showSettingsModal: v }),
  setShowGuideModal: (v) => set({ showGuideModal: v, guideInitialTopic: v ? get().guideInitialTopic : null }),
  openGuideTopic: (topicId) => set({ showGuideModal: true, guideInitialTopic: topicId }),
  setHelpTipsEnabled: (v) => {
    try {
      localStorage.setItem('virgo_daw_help_tips', v ? 'on' : 'off');
    } catch {
      // ignore
    }
    set({ helpTipsEnabled: v });
  },
  startTour: (tour) => set({ activeTour: tour, uiMode: tour === 'play' ? 'play' : 'pro' }),
  stopTour: () => set({ activeTour: null }),
  selectTrack: (trackId, clipId) => {
    const proj = get().project;
    const trk = proj?.tracks.find((t) => t.id === trackId);
    const resolvedClip = clipId !== undefined ? clipId : trk?.clips[0]?.id || null;
    set({ selectedTrackId: trackId, selectedClipId: resolvedClip });
  },

  // --- Transport Audio ---

  play: async () => {
    const proj = get().project;
    if (!proj) return;
    const curBeat = usePlaybackStore.getState().currentBeat;
    lastTransportStartMs = performance.now();
    if (virgoBridge.isDesktop()) {
      try {
        await virgoBridge.audioPlay(curBeat);
        set({ isPlaying: true });
        return;
      } catch (err: any) {
        virgoLog.error('audio.play', 'Native WASAPI playback failed', err);
        get().notify(
          `Native audio playback failed (${err?.message || err}). Check Settings → Audio & MIDI.`,
          'error'
        );
        set({ isPlaying: false });
        return;
      }
    }
    audioEngine.syncProject(proj);
    const res = await audioEngine.play(curBeat);
    set({ isPlaying: true });
    if (res.missingAssets > 0) {
      get().notify(`${res.missingAssets} audio asset(s) missing or still loading`, 'ui');
    } else if (res.audioState !== 'running') {
      get().notify('Audio device suspended — click Play again or check output device', 'ui');
    }
  },

  pause: () => {
    if (virgoBridge.isDesktop()) {
      void virgoBridge.audioPause().catch((err) => {
        virgoLog.warn('audio.pause', 'Native pause failed', String(err));
      });
    }
    audioEngine.pause();
    set({ isPlaying: false });
  },

  stop: () => {
    const proj = get().project;
    const startB = proj?.transport.loop_enabled ? proj.transport.loop_start_beat : 0;
    if (virgoBridge.isDesktop()) {
      void virgoBridge
        .audioStop()
        .then(() => {
          if (startB > 0) {
            void virgoBridge.audioSeek(startB).catch((e) => {
              virgoLog.warn('audio.seek', 'Seek after stop failed', String(e));
            });
          }
        })
        .catch((err) => {
          virgoLog.warn('audio.stop', 'Native stop failed', String(err));
        });
    }
    audioEngine.stop();
    usePlaybackStore.getState().setPlayhead(startB, 0);
    set({ isPlaying: false });
  },

  seek: (beat) => {
    const clamped = Math.max(0, beat);
    if (virgoBridge.isDesktop()) {
      void virgoBridge.audioSeek(clamped).catch((err) => {
        virgoLog.warn('audio.seek', 'Native seek failed', String(err));
      });
    }
    audioEngine.setPlayhead(clamped);
    usePlaybackStore.getState().setPlayhead(clamped, 0);
  },

  setMicNoiseCancel: (v) => {
    try {
      localStorage.setItem('virgo_mic_noise_cancel', v ? 'on' : 'off');
    } catch {
      // ignore
    }
    set({ micNoiseCancel: v });
  },

  toggleRecord: async () => {
    const st = get();
    if (st.isRecording) {
      set({
        isRecording: false,
        isPlaying: false,
        busyLabel: st.micNoiseCancel ? 'Saving & cleaning background noise...' : 'Saving vocal take...',
      });
      try {
        if (virgoBridge.isDesktop()) {
          const res = await virgoBridge.audioStopRecording();
          const clip: Clip | null = res?.clip || null;
          if (res?.ok && clip) {
            const targetTrackId =
              get().project?.tracks.find((t) => t.clips.some((c) => c.id === clip.id))?.id ||
              get().selectedTrackId;
            if (targetTrackId && st.micNoiseCancel) {
              await get().processVocalClip(targetTrackId, clip.id, {
                vocal_chain: { ...clip.vocal_chain, denoise_amount: 0.65 },
              });
            }
            set({
              selectedTrackId: targetTrackId || get().selectedTrackId,
              selectedClipId: clip.id,
              showInspector: true,
              inspectorTab: 'basic',
            });
            st.notify(
              st.micNoiseCancel
                ? `Vocal recorded (${(res.duration_sec || 0).toFixed(1)}s) & denoised`
                : `Recorded vocal take saved (${(res.duration_sec || 0).toFixed(1)}s)`,
              'ui'
            );
          } else {
            const reason = res?.error || 'No microphone audio captured — check Settings → Audio & MIDI.';
            virgoLog.warn('audio.record', reason);
            st.notify(reason, 'error');
          }
          return;
        }

        const rec = await audioEngine.stopRecording();
        if (rec) {
          const clip = await st.uploadAudioFile(
            rec.trackId,
            rec.blob,
            `Vocal Take ${new Date().toLocaleTimeString()}`,
            rec.startBeat
          );
          if (clip && st.micNoiseCancel) {
            await get().processVocalClip(rec.trackId, clip.id, {
              vocal_chain: { ...clip.vocal_chain, denoise_amount: 0.65 },
            });
          }
          set({ showInspector: true, inspectorTab: 'basic' });
          st.notify(
            st.micNoiseCancel
              ? 'Vocal recorded & denoised (raw take preserved)'
              : 'Recorded vocal take saved',
            'ui'
          );
        } else {
          st.notify('No microphone audio captured — check mic permissions/input device', 'error');
        }
      } catch (err: any) {
        virgoLog.error('audio.record', 'Stop recording failed', err);
        st.notify(`Recording save failed: ${err?.message || err}`, 'error');
      } finally {
        set({ busyLabel: null });
      }
      return;
    }

    const proj = st.project;
    if (!proj) return;
    let target =
      proj.tracks.find((t) => t.id === st.selectedTrackId && t.type === 'audio') ||
      [...proj.tracks].reverse().find((t) => t.type === 'audio' && t.armed) ||
      [...proj.tracks].reverse().find((t) => t.type === 'audio');
    if (!target) {
      await st.addTrack('My Vocals', 'audio');
      target = [...(get().project?.tracks || [])].reverse().find((t) => t.type === 'audio');
    }
    if (!target) return;

    try {
      lastTransportStartMs = performance.now();
      set({ selectedTrackId: target.id, activeBottomTab: 'vocal_studio', isRecording: true, isPlaying: true });
      if (virgoBridge.isDesktop()) {
        const countIn = proj.transport.count_in_bars ?? 1;
        await virgoBridge.audioStartRecording(target.id, countIn, 12);
      } else {
        await audioEngine.startRecording(target.id);
      }
      st.notify(`Recording onto '${target.name}'${st.micNoiseCancel ? ' (Auto-Denoise ON)' : ''}`, 'ui');
    } catch (err: any) {
      virgoLog.error('audio.record', 'Start recording failed', err);
      set({ isRecording: false, isPlaying: false });
      st.notify(`Microphone unavailable: ${err?.message || err}`, 'error');
    }
  },

  // --- Unified Rust Command Mutations ---

  commitProject: async (next, summary, pushUndo = true) => {
    set({ project: next });
    audioEngine.syncProject(next);
    try {
      await virgoBridge.execute('project.replace', {
        project: next,
        push_undo: pushUndo,
        summary,
      });
    } catch (err: any) {
      get().notify(`Sync error: ${err?.message || err}`, 'error');
    }
  },

  createTrackGroup: async (name, color, initialTrackIds = []) => {
    const clean = (name || '').trim() || `Group ${(get().project?.track_groups?.length || 0) + 1}`;
    const palette = ['#f472b6', '#38bdf8', '#4ade80', '#facc15', '#a78bfa', '#fb923c'];
    const grpColor = color || palette[(get().project?.track_groups?.length || 0) % palette.length];
    const res = await virgoBridge.execute('group.create', {
      name: clean,
      color: grpColor,
      track_ids: initialTrackIds,
    });
    return res.data?.group?.id || null;
  },

  assignTrackToGroup: async (trackId, groupId) => {
    await virgoBridge.execute('track.mixer', {
      track_id: trackId,
      updates: { group_id: groupId || null },
    });
  },

  toggleGroupMute: async (groupId) => {
    const proj = get().project;
    if (!proj) return;
    const next = structuredClone(proj);
    const members = next.tracks.filter((t) => t.group_id === groupId);
    if (members.length === 0) return;
    const targetMute = !members.every((t) => t.mute);
    for (const t of members) t.mute = targetMute;
    const grpName = next.track_groups?.find((g) => g.id === groupId)?.name || 'Group';
    await get().commitProject(next, `${targetMute ? 'Muted' : 'Unmuted'} group '${grpName}' (${members.length} tracks)`);
  },

  toggleGroupSolo: async (groupId, exclusive = false) => {
    const proj = get().project;
    if (!proj) return;
    const next = structuredClone(proj);
    const members = next.tracks.filter((t) => t.group_id === groupId);
    if (members.length === 0) return;
    const targetSolo = !members.every((t) => t.solo);
    if (exclusive && targetSolo) {
      for (const t of next.tracks) t.solo = t.group_id === groupId;
    } else {
      for (const t of members) t.solo = targetSolo;
    }
    const grpName = next.track_groups?.find((g) => g.id === groupId)?.name || 'Group';
    await get().commitProject(next, `${targetSolo ? 'Soloed' : 'Unsoloed'} group '${grpName}' (${members.length} tracks)`);
  },

  toggleGroupCollapsed: async (groupId) => {
    const proj = get().project;
    if (!proj) return;
    const next = structuredClone(proj);
    const grp = next.track_groups?.find((g) => g.id === groupId);
    if (!grp) return;
    grp.collapsed = !grp.collapsed;
    await get().commitProject(next, `${grp.collapsed ? 'Collapsed' : 'Expanded'} group '${grp.name}'`, false);
  },

  deleteTrackGroup: async (groupId) => {
    const proj = get().project;
    if (!proj) return;
    const next = structuredClone(proj);
    const grp = next.track_groups?.find((g) => g.id === groupId);
    next.track_groups = (next.track_groups || []).filter((g) => g.id !== groupId);
    for (const t of next.tracks) {
      if (t.group_id === groupId) t.group_id = null;
    }
    await get().commitProject(next, `Removed track group '${grp?.name || groupId}'`);
  },

  undo: async () => {
    try {
      const res = await virgoBridge.execute('history.undo');
      if (res.data?.ok) get().notify('Undo', 'ui');
    } catch (err: any) {
      virgoLog.error('history.undo', 'Undo failed', err);
      get().notify(`Undo failed: ${err?.message || err}`, 'error');
    }
  },

  redo: async () => {
    try {
      const res = await virgoBridge.execute('history.redo');
      if (res.data?.ok) get().notify('Redo', 'ui');
    } catch (err: any) {
      virgoLog.error('history.redo', 'Redo failed', err);
      get().notify(`Redo failed: ${err?.message || err}`, 'error');
    }
  },

  createProject: async (name, genre, bpm, key, scale, withStarterTracks = true) => {
    const cleanName = (name || '').trim() || 'Untitled Session';
    const cleanGenre = (genre || '').trim() || 'Custom';
    const cleanBpm = Math.max(20, Math.min(300, Number(bpm) || 115));
    set({ busyLabel: `Creating '${cleanName}'...` });
    try {
      if (virgoBridge.isDesktop()) {
        void virgoBridge.audioStop().catch(() => {});
      }
      audioEngine.pause();
      audioEngine.clearProjectAudioCache();
      const params: Record<string, any> = {
        name: cleanName,
        genre: cleanGenre,
        bpm: cleanBpm,
        with_starter_tracks: withStarterTracks,
      };
      if (key) params.key = key;
      if (scale) params.scale = scale;
      const res = await virgoBridge.execute('project.create', params);
      const created: ProjectState | undefined = res.data?.project;
      if (created) {
        latestSyncedRevision = -1;
        const firstTrack = created.tracks[0] || null;
        usePlaybackStore.getState().setPlayhead(0, 0);
        set({
          project: created,
          isPlaying: false,
          selectedTrackId: firstTrack?.id || null,
          selectedClipId: firstTrack?.clips[0]?.id || null,
        });
        audioEngine.setPlayhead(0);
        audioEngine.syncProject(created);
      }
      get().notify(`Created session '${cleanName}'`, 'ui');
    } catch (err: any) {
      get().notify(`Failed to create session: ${err?.message || err}`, 'error');
      throw err;
    } finally {
      set({ busyLabel: null });
    }
  },

  saveProject: async (path) => {
    try {
      const params: Record<string, any> = {};
      if (path) params.project_path = path;
      const res = await virgoBridge.execute('project.save', params);
      const saved = res.data?.file_path || null;
      get().notify(`Saved ${saved || 'project'}`, 'ui');
      return saved;
    } catch (err: any) {
      virgoLog.error('project.save', 'Save project failed', err);
      get().notify(`Save failed: ${err?.message || err}`, 'error');
      return null;
    }
  },

  loadProject: async (path) => {
    set({ busyLabel: 'Loading session...' });
    try {
      if (virgoBridge.isDesktop()) {
        void virgoBridge.audioStop().catch(() => {});
      }
      audioEngine.pause();
      audioEngine.clearProjectAudioCache();
      const res = await virgoBridge.execute('project.load', { project_path: path });
      const loaded: ProjectState | undefined = res.data?.project;
      if (loaded) {
        latestSyncedRevision = -1;
        const firstTrack = loaded.tracks[0] || null;
        usePlaybackStore.getState().setPlayhead(0, 0);
        set({
          project: loaded,
          isPlaying: false,
          selectedTrackId: firstTrack?.id || null,
          selectedClipId: firstTrack?.clips[0]?.id || null,
        });
        audioEngine.setPlayhead(0);
        audioEngine.syncProject(loaded);
      }
      get().notify('Project loaded', 'ui');
    } catch (err: any) {
      get().notify(`Failed to load project: ${err?.message || err}`, 'error');
      throw err;
    } finally {
      set({ busyLabel: null });
    }
  },

  listSavedProjects: async () => {
    const res = await virgoBridge.execute('project.list');
    return res.data?.projects || [];
  },

  updateTransport: async (updates) => {
    const proj = get().project;
    if (proj) {
      const next = { ...proj, transport: { ...proj.transport, ...updates } };
      set({ project: next });
      audioEngine.syncProject(next);
    }
    const isDiscreteToggle =
      'loop_enabled' in updates ||
      'metronome_enabled' in updates ||
      'time_signature_num' in updates ||
      'time_signature_den' in updates ||
      'key' in updates ||
      'scale' in updates ||
      'count_in_bars' in updates ||
      'song_length_bars' in updates ||
      'tempo_map' in updates ||
      'time_sig_map' in updates;
    pendingTransport = { ...(pendingTransport || {}), ...updates };
    const flush = async () => {
      if (transportTimer !== null) {
        window.clearTimeout(transportTimer);
        transportTimer = null;
      }
      const batch = pendingTransport;
      if (!batch) return;
      pendingTransport = null;
      inFlightTransport = true;
      try {
        await virgoBridge.execute('transport.update', { updates: batch });
      } catch (err: any) {
        virgoLog.error('transport.update', 'Failed updating transport', err);
        get().notify(`Transport update failed: ${err?.message || err}`, 'error');
      } finally {
        inFlightTransport = false;
        if (pendingTransport && transportTimer === null) {
          transportTimer = window.setTimeout(() => void flush(), 24);
        }
      }
    };
    if (isDiscreteToggle) {
      await flush();
    } else if (transportTimer === null) {
      transportTimer = window.setTimeout(() => void flush(), 24);
    }
  },

  addTrack: async (name, trackType, presetName) => {
    try {
      const params: Record<string, any> = { name, track_type: trackType };
      if (presetName) {
        if (trackType === 'drums') {
          params.drum_kit = presetName;
        } else {
          params.preset_name = presetName;
        }
      }
      const res = await virgoBridge.execute('track.add', params);
      if (res.data?.track?.id) get().selectTrack(res.data.track.id, null);
    } catch (err: any) {
      virgoLog.error('track.add', 'Add track failed', err);
      get().notify(`Could not add track: ${err?.message || err}`, 'error');
    }
  },

  deleteTrack: async (trackId) => {
    const prevProj = get().project;
    if (prevProj) {
      const remaining = prevProj.tracks.filter((t) => t.id !== trackId);
      if (remaining.length === prevProj.tracks.length) return;
      const nextProj: ProjectState = { ...prevProj, tracks: remaining };
      const wasSelected = get().selectedTrackId === trackId;
      const nextTrack = wasSelected
        ? remaining[0] || null
        : remaining.find((t) => t.id === get().selectedTrackId) || null;
      const nextClip = wasSelected
        ? nextTrack?.clips[0]?.id || null
        : nextTrack?.clips.some((c) => c.id === get().selectedClipId)
        ? get().selectedClipId
        : nextTrack?.clips[0]?.id || null;
      set({
        project: nextProj,
        selectedTrackId: nextTrack?.id || null,
        selectedClipId: nextClip,
      });
      audioEngine.syncProject(nextProj);
    }
    try {
      await virgoBridge.execute('track.delete', { track_id: trackId });
    } catch (err: any) {
      if (err?.code !== 'NOT_FOUND') {
        get().notify(`Delete track error: ${err?.message || err}`, 'error');
      }
    }
  },

  updateTrackMixer: async (trackId, updates) => {
    const proj = get().project;
    if (proj) {
      const next = {
        ...proj,
        tracks: proj.tracks.map((t) => (t.id === trackId ? { ...t, ...updates } : t)),
      };
      set({ project: next });
      audioEngine.syncProject(next);
    }
    const isDiscrete =
      'mute' in updates ||
      'solo' in updates ||
      'armed' in updates ||
      'name' in updates ||
      'color' in updates ||
      'bus' in updates ||
      'group_id' in updates;
    const prev = pendingMixer.get(trackId) || {};
    pendingMixer.set(trackId, { ...prev, ...updates });

    const flush = async () => {
      const t = mixerTimers.get(trackId);
      if (t !== undefined) {
        window.clearTimeout(t);
        mixerTimers.delete(trackId);
      }
      const batch = pendingMixer.get(trackId);
      if (!batch) return;
      pendingMixer.delete(trackId);
      inFlightMixer.add(trackId);
      try {
        await virgoBridge.execute('track.mixer', { track_id: trackId, updates: batch });
      } catch (err: any) {
        virgoLog.error('track.mixer', 'Mixer update failed', err);
        get().notify(`Mixer sync failed: ${err?.message || err}`, 'error');
      } finally {
        inFlightMixer.delete(trackId);
        if (pendingMixer.has(trackId) && !mixerTimers.has(trackId)) {
          mixerTimers.set(
            trackId,
            window.setTimeout(() => void flush(), 24)
          );
        }
      }
    };

    if (isDiscrete) {
      await flush();
    } else if (!mixerTimers.has(trackId)) {
      mixerTimers.set(
        trackId,
        window.setTimeout(() => void flush(), 24)
      );
    }
  },

  setTrackInstrument: async (trackId, body) => {
    try {
      await virgoBridge.execute('track.instrument', { track_id: trackId, ...body });
    } catch (err: any) {
      virgoLog.error('track.instrument', 'Instrument change failed', err);
      get().notify(`Instrument update failed: ${err?.message || err}`, 'error');
    }
  },

  setSynthParams: async (trackId, updates) => {
    const proj = get().project;
    if (proj) {
      const next = {
        ...proj,
        tracks: proj.tracks.map((t) =>
          t.id === trackId
            ? { ...t, instrument: { ...t.instrument, synth: { ...t.instrument.synth, ...updates } } }
            : t
        ),
      };
      set({ project: next });
      audioEngine.syncProject(next);
    }
    const prev = pendingSynth.get(trackId) || {};
    pendingSynth.set(trackId, { ...prev, ...updates });

    const flush = async () => {
      const t = synthTimers.get(trackId);
      if (t !== undefined) {
        window.clearTimeout(t);
        synthTimers.delete(trackId);
      }
      const batch = pendingSynth.get(trackId);
      if (!batch) return;
      pendingSynth.delete(trackId);
      inFlightSynth.add(trackId);
      try {
        await virgoBridge.execute('track.synth', { track_id: trackId, updates: batch });
      } catch (err: any) {
        virgoLog.error('track.synth', 'Synth param update failed', err);
      } finally {
        inFlightSynth.delete(trackId);
        if (pendingSynth.has(trackId) && !synthTimers.has(trackId)) {
          synthTimers.set(
            trackId,
            window.setTimeout(() => void flush(), 24)
          );
        }
      }
    };

    if (!synthTimers.has(trackId)) {
      synthTimers.set(
        trackId,
        window.setTimeout(() => void flush(), 24)
      );
    }
  },

  addOrUpdateFX: async (trackId, fxType, params, enabled = true, fxId, remove = false) => {
    try {
      const req: Record<string, any> = {
        track_id: trackId,
        fx_type: fxType,
        enabled,
        remove,
      };
      if (params) req.params = params;
      if (fxId) req.fx_id = fxId;
      await virgoBridge.execute('track.fx', req);
    } catch (err: any) {
      virgoLog.error('track.fx', 'FX update failed', err);
      get().notify(`FX update failed: ${err?.message || err}`, 'error');
    }
  },

  generateChords: async (trackId, opts) => {
    try {
      await virgoBridge.execute('midi.chords', { track_id: trackId, ...opts });
    } catch (err: any) {
      virgoLog.error('midi.chords', 'Generate chords failed', err);
      get().notify(`Chord generation failed: ${err?.message || err}`, 'error');
    }
  },

  humanizeMidi: async (trackId, clipId) => {
    try {
      const params: Record<string, any> = {
        track_id: trackId,
        timing_jitter_beats: 0.03,
        velocity_jitter: 10,
      };
      if (clipId) params.clip_id = clipId;
      await virgoBridge.execute('midi.humanize', params);
      get().notify('Humanized timing & velocity', 'ui');
    } catch (err: any) {
      virgoLog.error('midi.humanize', 'Humanize failed', err);
      get().notify(`Humanize failed: ${err?.message || err}`, 'error');
    }
  },

  // --- Transitional Phase 1 Scoped DSP Bridge (replaced in pure Rust in Phases 2 & 3) ---

  uploadAudioFile: async (trackId, file, clipName, startBeat = 0) => {
    const bytes_b64 = await fileToBase64(file);
    const res = await virgoBridge.dspBridge('upload_audio', {
      track_id: trackId,
      bytes_b64,
      filename: file instanceof File ? file.name : 'recording.wav',
      start_beat: startBeat,
      clip_name: clipName,
    });
    const clip: Clip | null = res.clip || null;
    if (clip) {
      set({ selectedTrackId: trackId, selectedClipId: clip.id });
      if (clip.raw_audio_path && !virgoBridge.isDesktop()) {
        await audioEngine.loadAudioBuffer(clip.raw_audio_path, true);
      }
    }
    return clip;
  },

  importExternalAudioFile: async (file, targetTrackId, startBeat) => {
    set({ busyLabel: `Importing '${file.name}'...` });
    try {
      let tid = targetTrackId || null;
      const proj = get().project;
      const chosen = tid ? proj?.tracks.find((t) => t.id === tid) : null;
      if (!chosen || chosen.type !== 'audio') {
        const existingAudio = proj?.tracks.find((t) => t.type === 'audio');
        if (existingAudio && !targetTrackId) {
          tid = existingAudio.id;
        } else {
          const baseName = file.name.replace(/\.[^.]+$/, '').slice(0, 24) || 'Imported Audio';
          const created = await virgoBridge.execute('track.add', { name: baseName, track_type: 'audio' });
          tid = created.data?.track?.id;
        }
      }
      const curBeat = usePlaybackStore.getState().currentBeat;
      const beat = startBeat !== undefined ? startBeat : Math.max(0, Math.round(curBeat * 4) / 4);
      const clipName = file.name.replace(/\.[^.]+$/, '');
      const clip = await get().uploadAudioFile(tid!, file, clipName, beat);
      if (clip) {
        set({ selectedTrackId: tid, selectedClipId: clip.id, showInspector: true, inspectorTab: 'basic' });
        get().notify(`Imported '${clip.name}' onto timeline`, 'ui');
      }
      return clip;
    } catch (err: any) {
      get().notify(`Import failed: ${err?.message || err}`, 'error');
      return null;
    } finally {
      set({ busyLabel: null });
    }
  },

  processVocalClip: async (trackId, clipId, payload) => {
    set({
      busyLabel: payload.apply_to_all
        ? 'Applying Voice Changer to all audio clips...'
        : 'Applying Voice Changer & Vocal DSP...',
    });
    try {
      const res = await virgoBridge.dspBridge('process_vocal', {
        track_id: trackId,
        clip_id: clipId,
        ...payload,
      });
      const clip: Clip | null = res.clip || null;
      if (clip?.processed_audio_path) {
        audioEngine.invalidateAudioCache(clip.processed_audio_path);
        if (!virgoBridge.isDesktop()) {
          await audioEngine.loadAudioBuffer(clip.processed_audio_path, true);
        }
      }
      get().notify(
        payload.apply_to_all
          ? 'Applied Voice Changer to all audio clips (Ctrl+Z to undo)'
          : 'Voice Changer / Vocal FX applied (Ctrl+Z to undo)',
        'ui'
      );
      return clip;
    } catch (err: any) {
      get().notify(`Voice processing error: ${err?.message || err}`, 'error');
      return null;
    } finally {
      set({ busyLabel: null });
    }
  },

  generateVocaloid: async (trackId, payload) => {
    set({ busyLabel: 'Synthesizing Vocaloid singing track...' });
    try {
      const res = await virgoBridge.dspBridge('generate_vocaloid', {
        track_id: trackId,
        ...payload,
      });
      const clip: Clip | null = res.clip || null;
      if (clip) {
        set({ selectedTrackId: trackId, selectedClipId: clip.id, showInspector: true });
        if (clip.raw_audio_path && !virgoBridge.isDesktop()) {
          await audioEngine.loadAudioBuffer(clip.raw_audio_path, true);
        }
        get().notify(`Generated Vocaloid clip '${clip.name}'`, 'ui');
      }
      return clip;
    } catch (err: any) {
      virgoLog.error('vocals.generate', 'Vocaloid synthesis failed', err);
      get().notify(`Vocal synthesis failed: ${err?.message || err}`, 'error');
      return null;
    } finally {
      set({ busyLabel: null });
    }
  },

  bounceMidiClip: async (trackId, clipId) => {
    set({ busyLabel: 'Rendering MIDI clip to editable waveform...' });
    try {
      const res = await virgoBridge.dspBridge('bounce_midi', { track_id: trackId, clip_id: clipId });
      if (res.clip?.raw_audio_path && !virgoBridge.isDesktop()) {
        await audioEngine.loadAudioBuffer(res.clip.raw_audio_path, true);
      }
      if (res.track && res.clip) {
        set({ selectedTrackId: res.track.id, selectedClipId: res.clip.id, showInspector: true });
        get().notify(`Bounced '${res.clip.name}' to audio waveform`, 'ui');
        return { track: res.track, clip: res.clip };
      }
      return null;
    } catch (err: any) {
      get().notify(`Bounce failed: ${err?.message || err}`, 'error');
      return null;
    } finally {
      set({ busyLabel: null });
    }
  },

  splitSelectedClipAtPlayhead: async () => {
    const { project, selectedTrackId, selectedClipId, commitProject } = get();
    if (!project || !selectedTrackId || !selectedClipId) return;
    const trk = project.tracks.find((t) => t.id === selectedTrackId);
    const clip = trk?.clips.find((c) => c.id === selectedClipId);
    if (!trk || !clip) return;
    const cut = usePlaybackStore.getState().currentBeat;
    if (cut <= clip.start_beat + 0.12 || cut >= clip.start_beat + clip.duration_beats - 0.12) {
      get().notify('Move the playhead inside the selected clip to split it', 'ui');
      return;
    }
    const leftDur = Math.round((cut - clip.start_beat) * 1000) / 1000;
    const rightDur = Math.round((clip.duration_beats - leftDur) * 1000) / 1000;
    const next = structuredClone(project);
    const t = next.tracks.find((x) => x.id === selectedTrackId);
    const c = t?.clips.find((x) => x.id === selectedClipId);
    if (!t || !c) return;
    const rightClip: Clip = structuredClone(c);
    rightClip.id = `clip_${Math.random().toString(16).slice(2, 10)}`;
    rightClip.name = `${c.name} (2)`;
    rightClip.start_beat = Math.round(cut * 1000) / 1000;
    rightClip.duration_beats = rightDur;
    if (c.type === 'midi') {
      rightClip.notes = c.notes
        .filter((n) => n.start_beat >= leftDur)
        .map((n) => ({ ...n, id: `n_${Math.random().toString(16).slice(2, 9)}`, start_beat: n.start_beat - leftDur }));
      c.notes = c.notes
        .filter((n) => n.start_beat < leftDur)
        .map((n) => ({ ...n, duration_beat: Math.min(n.duration_beat, leftDur - n.start_beat) }));
    } else {
      rightClip.offset_beats = (c.offset_beats || 0) + leftDur;
      if (c.waveform_peaks?.length > 4) {
        const splitIdx = Math.max(
          1,
          Math.min(
            c.waveform_peaks.length - 1,
            Math.round((leftDur / Math.max(0.01, c.duration_beats)) * c.waveform_peaks.length)
          )
        );
        rightClip.waveform_peaks = c.waveform_peaks.slice(splitIdx);
        c.waveform_peaks = c.waveform_peaks.slice(0, splitIdx);
      }
    }
    c.duration_beats = leftDur;
    t.clips.push(rightClip);
    await commitProject(next, `Split '${c.name}' at beat ${cut.toFixed(2)}`);
    set({ selectedClipId: rightClip.id });
  },

  duplicateSelectedClip: async () => {
    const { project, selectedTrackId, selectedClipId, commitProject } = get();
    if (!project || !selectedTrackId || !selectedClipId) return;
    const next = structuredClone(project);
    const t = next.tracks.find((x) => x.id === selectedTrackId);
    const c = t?.clips.find((x) => x.id === selectedClipId);
    if (!t || !c) return;
    const copy: Clip = structuredClone(c);
    copy.id = `clip_${Math.random().toString(16).slice(2, 10)}`;
    copy.name = `${c.name} Copy`;
    copy.start_beat = Math.round((c.start_beat + c.duration_beats) * 1000) / 1000;
    copy.notes = copy.notes.map((n) => ({ ...n, id: `n_${Math.random().toString(16).slice(2, 9)}` }));
    t.clips.push(copy);
    await commitProject(next, `Duplicated '${c.name}'`);
    set({ selectedClipId: copy.id });
  },

  deleteSelectedClip: async () => {
    const { project, selectedTrackId, selectedClipId, commitProject } = get();
    if (!project || !selectedTrackId || !selectedClipId) return;
    const next = structuredClone(project);
    const t = next.tracks.find((x) => x.id === selectedTrackId);
    if (!t) return;
    const target = t.clips.find((x) => x.id === selectedClipId);
    if (!target) return;
    t.clips = t.clips.filter((x) => x.id !== selectedClipId);
    await commitProject(next, `Deleted '${target.name}'`);
    set({ selectedClipId: t.clips[0]?.id || null });
  },

  fetchSfxLibrary: async () => {
    try {
      const lib = await virgoBridge.sfxList();
      set({ sfxLibrary: lib });
    } catch {
      // ignore if offline
    }
  },

  uploadSfxFile: async (file, category) => {
    set({ busyLabel: `Adding SFX '${file.name}'...` });
    try {
      const res = await virgoBridge.sfxUpload(file, category);
      set({ sfxLibrary: res.library });
      get().notify(`Added '${res.item.name}' to SFX/${category}`, 'ui');
      return res.item;
    } catch (err: any) {
      get().notify(`SFX upload error: ${err?.message || err}`, 'error');
      return null;
    } finally {
      set({ busyLabel: null });
    }
  },

  addSfxToTimeline: async (sfxPath, startBeat, trackId, clipName) => {
    set({ busyLabel: 'Placing SFX on timeline...' });
    try {
      const curBeat = usePlaybackStore.getState().currentBeat;
      const beat = startBeat !== undefined ? startBeat : Math.max(0, Math.round(curBeat * 4) / 4);
      const bytes = await virgoBridge.readAudioAsset(sfxPath);
      const blob = new Blob([bytes], { type: 'audio/wav' });
      let tid = trackId || null;
      const proj = get().project;
      if (!tid && proj) {
        const sfxTrk = proj.tracks.find((t) => t.type === 'audio' && t.name.toLowerCase().includes('sfx'));
        if (sfxTrk) {
          tid = sfxTrk.id;
        } else {
          const added = await virgoBridge.execute('track.add', {
            name: 'SFX',
            track_type: 'audio',
            bus: 'instruments',
            color: '#f59e0b',
          });
          tid = added.data?.track?.id;
        }
      }
      const clip = await get().uploadAudioFile(tid!, blob, clipName || 'SFX', beat);
      if (clip) {
        set({ selectedTrackId: tid, selectedClipId: clip.id, showInspector: true });
        get().notify(`Placed SFX '${clip.name}' at beat ${beat.toFixed(1)}`, 'ui');
      }
      return clip;
    } catch (err: any) {
      get().notify(`SFX add failed: ${err?.message || err}`, 'error');
      return null;
    } finally {
      set({ busyLabel: null });
    }
  },

  getElevenLabsStatus: async () => virgoBridge.secretsStatus(),

  saveElevenLabsKey: async (apiKey, testConnection = false) => {
    const status = await virgoBridge.secretsSetElevenLabs(apiKey);
    let voices: any[] = [];
    if (testConnection && status.configured) {
      voices = await get().fetchElevenLabsVoices();
    }
    return { ...status, voices };
  },

  fetchElevenLabsVoices: async () => {
    const res = await virgoBridge.dspBridge('elevenlabs_voices');
    return res.voices || [];
  },

  generateElevenLabsTts: async (payload) => {
    set({ busyLabel: 'Generating ElevenLabs voice...' });
    try {
      const res = await virgoBridge.dspBridge('elevenlabs_tts', payload);
      if (res.clip?.raw_audio_path && !virgoBridge.isDesktop()) {
        await audioEngine.loadAudioBuffer(res.clip.raw_audio_path, true);
      }
      if (res.clip) {
        set({ selectedTrackId: res.track_id, selectedClipId: res.clip.id, showInspector: true, inspectorTab: 'basic' });
        get().notify(`Generated ElevenLabs clip '${res.clip.name}'`, 'ui');
      }
      return res.clip || null;
    } catch (err: any) {
      get().notify(`ElevenLabs error: ${err?.message || err}`, 'error');
      return null;
    } finally {
      set({ busyLabel: null });
    }
  },

  runMixAnalysis: async () => {
    set({ busyLabel: 'Rendering mix & computing LUFS/spectrum...' });
    try {
      const res = await virgoBridge.dspBridge('render_preview');
      set({ lastAnalysis: res.analysis, lastPreviewPath: res.preview_path });
      return res.analysis;
    } catch (err: any) {
      virgoLog.error('mix.analyze', 'Mix analysis failed', err);
      get().notify(`Mix analysis failed: ${err?.message || err}`, 'error');
      return null;
    } finally {
      set({ busyLabel: null });
    }
  },

  applyMixFixes: async () => {
    set({ busyLabel: 'Mix Doctor analyzing & applying surgical fixes...' });
    try {
      const res = await virgoBridge.dspBridge('auto_fix_mix');
      if (res.after_analysis) set({ lastAnalysis: res.after_analysis });
      if (res.applied_fixes?.length > 0) {
        get().notify(
          `Mix Doctor applied ${res.applied_fixes.length} fix(es) — press Ctrl+Z anytime to revert`,
          'ui'
        );
      } else {
        get().notify('Mix is already clean — no automatic fixes needed!', 'ui');
      }
      return res;
    } catch (err: any) {
      virgoLog.error('mix.autofix', 'Mix Doctor failed', err);
      get().notify(`Mix Doctor failed: ${err?.message || err}`, 'error');
      return null;
    } finally {
      set({ busyLabel: null });
    }
  },

  exportSong: async (opts) => {
    set({ busyLabel: `Exporting ${opts.format.toUpperCase()} master${opts.export_stems !== 'none' ? ' + stems' : ''}...` });
    try {
      const res = await virgoBridge.dspBridge('export_song', opts);
      set({ lastAnalysis: res.analysis });
      get().notify(`Exported ${res.master_path}`, 'ui');
      return res;
    } catch (err: any) {
      virgoLog.error('export.song', 'Song export failed', err);
      get().notify(`Export failed: ${err?.message || err}`, 'error');
      return null;
    } finally {
      set({ busyLabel: null });
    }
  },

  exportDawProject: async (opts) => {
    const label = opts.format === 'all' ? 'DAW files (.dawproject, .mid, .virgodaw)' : `.${opts.format}`;
    set({ busyLabel: `Exporting raw ${label}...` });
    try {
      if (opts.format === 'virgodaw') {
        const res = await virgoBridge.execute('project.export_virgodaw', {
          export_name: opts.export_name || '',
        });
        get().notify(`Exported ${res.data?.virgodaw_path}`, 'ui');
        return res.data;
      }
      const res = await virgoBridge.dspBridge('export_daw', opts);
      get().notify(`Exported raw ${label} to ${res.output_dir}`, 'ui');
      return res;
    } catch (err: any) {
      virgoLog.error('export.daw', 'DAW project export failed', err);
      get().notify(`DAW export failed: ${err?.message || err}`, 'error');
      return null;
    } finally {
      set({ busyLabel: null });
    }
  },

  searchBrain: async (query = 'virgo-studio') => {
    try {
      const res = await virgoBridge.execute('vault.search', { query, limit: 12 });
      set({ vaultItems: res.data?.results || [] });
    } catch {
      set({ vaultItems: [] });
    }
  },

  saveToBrain: async (payload) => {
    const res = await virgoBridge.execute('vault.save_recipe', payload);
    const data = res.data || {};
    if (data.ok !== false) {
      get().notify('Saved musical recipe to Vault', 'ui');
      await get().searchBrain();
    } else if (data.error) {
      get().notify(data.error, 'error');
    }
    return data;
  },

  logBrainSession: async (summary, endSession = false) => {
    const res = await virgoBridge.execute('vault.log_session', {
      summary,
      domain: 'music',
      end_session: endSession,
    });
    const data = res.data || {};
    if (data.ok) get().notify('Logged session note to Vault', 'ui');
    else if (data.error) get().notify(data.error, 'error');
    return data;
  },

  addMarker: async (name, beat, color = '#facc15') => {
    try {
      await virgoBridge.execute('marker.add', {
        name: name.trim() || 'Section',
        beat: Math.max(0, beat),
        color,
      });
      get().notify(`Added marker "${name.trim() || 'Section'}"`, 'ui');
    } catch (err: any) {
      get().notify(`Marker failed: ${err?.message || err}`, 'error');
    }
  },

  deleteMarker: async (markerId) => {
    try {
      await virgoBridge.execute('marker.delete', { marker_id: markerId });
    } catch (err: any) {
      get().notify(`Delete marker failed: ${err?.message || err}`, 'error');
    }
  },

  runTimeRangeOp: async (op, startBeat, endBeat) => {
    if (endBeat <= startBeat) {
      get().notify('Set a loop range first (start < end)', 'error');
      return;
    }
    try {
      const res = await virgoBridge.execute('arrangement.time_op', {
        op,
        start_beat: startBeat,
        end_beat: endBeat,
      });
      get().notify(res.summary || `Applied ${op}`, 'ui');
    } catch (err: any) {
      get().notify(`Time-range op failed: ${err?.message || err}`, 'error');
    }
  },

  toggleTrackFreeze: async (trackId) => {
    const trk = get().project?.tracks.find((t) => t.id === trackId);
    if (!trk) return;
    if (trk.frozen) {
      try {
        await virgoBridge.execute('track.unfreeze', { track_id: trackId });
        get().notify(`Unfroze "${trk.name}" — live synth/FX restored`, 'ui');
      } catch (err: any) {
        get().notify(`Unfreeze failed: ${err?.message || err}`, 'error');
      }
      return;
    }
    set({ busyLabel: `Freezing "${trk.name}" to 24-bit WAV stem...` });
    try {
      await virgoBridge.execute('track.freeze', { track_id: trackId });
      get().notify(`Froze "${trk.name}" (0% synth/FX CPU)`, 'ui');
    } catch (err: any) {
      get().notify(`Freeze failed: ${err?.message || err}`, 'error');
    } finally {
      set({ busyLabel: null });
    }
  },

  setTempoMap: async (tempoMap) => {
    try {
      await virgoBridge.execute('tempo.set_map', { tempo_map: tempoMap });
    } catch (err: any) {
      get().notify(`Tempo map update failed: ${err?.message || err}`, 'error');
    }
  },
}));
