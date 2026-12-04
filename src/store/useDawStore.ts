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
import { API_BASE, audioEngine, MeterSnapshot } from '../audio/AudioEngine';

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
    return ((localStorage.getItem(key) as T) || fallback);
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
  canUndo: boolean;
  canRedo: boolean;
  isPlaying: boolean;
  isRecording: boolean;
  micNoiseCancel: boolean;
  currentBeat: number;
  countInBeats: number;
  meters: MeterSnapshot;
  toast: AgentToast | null;
  lastAnalysis: MixAnalysis | null;
  lastPreviewPath: string | null;
  busyLabel: string | null;
  vaultItems: VaultMemoryItem[];

  // Initialization & Live Sync
  init: () => Promise<void>;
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

  // Project & State Mutations (synced to Python state server)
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

  // Parthenos Brain
  searchBrain: (query?: string) => Promise<void>;
  saveToBrain: (payload: Record<string, any>) => Promise<any>;
  logBrainSession: (summary: string, endSession?: boolean) => Promise<any>;
}

let wsInstance: WebSocket | null = null;
let toastCounter = 0;

async function apiFetch<T = any>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: init?.body instanceof FormData ? undefined : { 'Content-Type': 'application/json' },
    ...init,
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || `HTTP ${res.status}`);
  }
  return res.json();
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
  canUndo: false,
  canRedo: false,
  isPlaying: false,
  isRecording: false,
  micNoiseCancel: readStored<string>('virgo_mic_noise_cancel', 'on') !== 'off',
  currentBeat: 0,
  countInBeats: 0,
  meters: {
    masterPeakL: 0,
    masterPeakR: 0,
    masterRmsL: 0,
    masterRmsR: 0,
    masterLufs: -70,
    correlation: 1,
    trackPeaks: {},
    cpuLoadPct: 4,
  },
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
    audioEngine.onPlayhead = (beat, countIn) => {
      set({ currentBeat: beat, countInBeats: countIn });
    };
    audioEngine.onMeter = (meters) => {
      set({ meters });
    };

    const ensureDesktopBackend = async (): Promise<boolean> => {
      try {
        const api = (window as unknown as { aetherDesktop?: { ensureBackend?: () => Promise<{ online: boolean }> } }).aetherDesktop;
        if (api?.ensureBackend) {
          const res = await api.ensureBackend();
          return !!res?.online;
        }
      } catch {
        // ignore outside Electron
      }
      return false;
    };

    const hydrateFromBackend = async (): Promise<boolean> => {
      try {
        const [projRes, catRes] = await Promise.all([
          apiFetch<{ project: ProjectState; can_undo: boolean; can_redo: boolean }>('/api/project'),
          apiFetch<CatalogData>('/api/catalog'),
        ]);
        const prevTrackId = get().selectedTrackId;
        const keptTrack = prevTrackId ? projRes.project.tracks.find((t) => t.id === prevTrackId) : null;
        const firstTrack = keptTrack || projRes.project.tracks[1] || projRes.project.tracks[0] || null;
        const prevClipId = get().selectedClipId;
        const keptClip = prevClipId && firstTrack?.clips.some((c) => c.id === prevClipId) ? prevClipId : firstTrack?.clips[0]?.id || null;
        set({
          project: projRes.project,
          catalog: catRes,
          backendOnline: true,
          canUndo: projRes.can_undo,
          canRedo: projRes.can_redo,
          selectedTrackId: firstTrack?.id || null,
          selectedClipId: keptClip,
        });
        audioEngine.syncProject(projRes.project);
        return true;
      } catch {
        return false;
      }
    };

    // Fetch initial project + catalog (with fast non-blocking retry while Electron boots Python backend)
    for (let attempt = 0; attempt < 60; attempt++) {
      if (await hydrateFromBackend()) break;
      if (attempt === 6 || attempt === 20 || attempt === 40) {
        void ensureDesktopBackend();
      }
      await new Promise((r) => setTimeout(r, 300));
    }

    // Open persistent auto-reconnecting WebSocket for real-time MCP <-> UI sync
    let wsMissCount = 0;
    const connectWs = () => {
      if (wsInstance && wsInstance.readyState === WebSocket.OPEN) return;
      try {
        const ws = new WebSocket('ws://127.0.0.1:8765/ws');
        wsInstance = ws;
        ws.onopen = () => {
          wsMissCount = 0;
          set({ wsConnected: true, backendOnline: true });
          if (!get().project || !get().catalog) {
            void hydrateFromBackend();
          }
        };
        ws.onclose = () => {
          wsMissCount++;
          set({ wsConnected: false, backendOnline: false });
          if (wsMissCount % 3 === 1) {
            void ensureDesktopBackend();
          }
          window.setTimeout(connectWs, 1500);
        };
        ws.onerror = () => ws.close();
        ws.onmessage = (evt) => {
          try {
            const msg = JSON.parse(evt.data);
            if (msg.type === 'state_sync' && msg.project) {
              const incoming: ProjectState = msg.project;
              const prevSel = get().selectedTrackId;
              const stillExists = incoming.tracks.some((t) => t.id === prevSel);
              const nextTrackId = stillExists
                ? prevSel
                : incoming.tracks[0]?.id || null;
              const nextTrack = incoming.tracks.find((t) => t.id === nextTrackId);
              const prevClip = get().selectedClipId;
              const nextClipId = nextTrack?.clips.some((c) => c.id === prevClip)
                ? prevClip
                : nextTrack?.clips[0]?.id || null;

              // Invalidate cached processed vocal buffers when updated
              for (const t of incoming.tracks) {
                for (const c of t.clips) {
                  if (c.processed_audio_path) {
                    audioEngine.invalidateAudioCache(c.processed_audio_path);
                  }
                }
              }

              set({
                project: incoming,
                canUndo: !!msg.can_undo,
                canRedo: !!msg.can_redo,
                selectedTrackId: nextTrackId,
                selectedClipId: nextClipId,
              });
              audioEngine.syncProject(incoming);

              if (msg.source === 'mcp' && msg.summary) {
                get().notify(`MCP Agent: ${msg.summary}`, 'mcp');
              }
            }
          } catch {
            // ignore malformed frame
          }
        };
      } catch {
        window.setTimeout(connectWs, 1500);
      }
    };
    connectWs();
  },

  setActiveBottomTab: (tab) => {
    try {
      localStorage.setItem('virgo_daw_bottom_tab', tab);
    } catch {
      // ignore
    }
    set({ activeBottomTab: tab });
    if (tab === 'sfx_library') {
      get().fetchSfxLibrary();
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
    if (v) get().searchBrain();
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
  startTour: (tour) => set({ showGuideModal: false, uiMode: tour, activeTour: tour }),
  stopTour: () => set({ activeTour: null }),

  selectTrack: (trackId, clipId) => {
    const proj = get().project;
    const trk = proj?.tracks.find((t) => t.id === trackId);
    const chosenClip = clipId !== undefined ? clipId : trk?.clips[0]?.id || null;
    let tab = get().activeBottomTab;
    if (trk) {
      if (trk.type === 'drums' && tab === 'piano_roll') tab = 'step_seq';
      else if (trk.type === 'audio' && (tab === 'piano_roll' || tab === 'step_seq')) tab = 'vocal_studio';
      else if ((trk.type === 'midi' || trk.type === 'sf2') && (tab === 'step_seq' || tab === 'vocal_studio')) tab = 'piano_roll';
    }
    set({ selectedTrackId: trackId, selectedClipId: chosenClip, activeBottomTab: tab });
  },

  // --- Transport ---

  play: async () => {
    const proj = get().project;
    if (!proj) return;
    if (!get().backendOnline || !get().wsConnected) {
      try {
        const api = (window as unknown as { aetherDesktop?: { ensureBackend?: () => Promise<{ online: boolean }> } }).aetherDesktop;
        if (api?.ensureBackend) {
          const res = await api.ensureBackend();
          if (res?.online) set({ backendOnline: true });
        }
      } catch {
        // ignore outside Electron
      }
    }
    audioEngine.syncProject(proj);
    const res = await audioEngine.play(get().currentBeat);
    set({ isPlaying: true });
    if (res.missingAssets > 0) {
      get().notify('Audio backend was offline — waking it up, press Play again in 1s if silent', 'ui');
    } else if (res.audioState !== 'running') {
      get().notify('Windows audio device suspended — click Play again or check output device', 'ui');
    }
  },

  pause: () => {
    audioEngine.pause();
    set({ isPlaying: false });
  },

  stop: () => {
    audioEngine.stop();
    const proj = get().project;
    const startB = proj?.transport.loop_enabled ? proj.transport.loop_start_beat : 0;
    set({ isPlaying: false, currentBeat: startB, countInBeats: 0 });
  },

  seek: (beat) => {
    audioEngine.setPlayhead(beat);
    set({ currentBeat: Math.max(0, beat) });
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
      set({ isRecording: false, isPlaying: false, busyLabel: st.micNoiseCancel ? 'Saving & cleaning background noise...' : 'Saving vocal take...' });
      try {
        const rec = await audioEngine.stopRecording();
        if (rec) {
          const clip = await st.uploadAudioFile(rec.trackId, rec.blob, `Vocal Take ${new Date().toLocaleTimeString()}`, rec.startBeat);
          if (clip && st.micNoiseCancel) {
            await get().processVocalClip(rec.trackId, clip.id, {
              vocal_chain: { ...clip.vocal_chain, denoise_amount: 0.65 },
            });
          }
          set({ showInspector: true, inspectorTab: 'basic' });
          st.notify(
            st.micNoiseCancel
              ? 'Vocal recorded & denoised (raw take preserved — adjust Denoise & Auto-Tune in Properties)'
              : 'Recorded vocal take saved (use Properties for Denoise & Auto-Tune)',
            'ui'
          );
        } else {
          st.notify('No microphone audio was captured — check Windows mic permissions/input device', 'error');
        }
      } finally {
        set({ busyLabel: null });
      }
      return;
    }

    const proj = st.project;
    if (!proj) return;
    // Always prioritize the currently selected audio track first, then any armed audio track!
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
      set({ selectedTrackId: target.id, activeBottomTab: 'vocal_studio', isRecording: true, isPlaying: true });
      await audioEngine.startRecording(target.id);
      st.notify(
        `Recording onto '${target.name}'${st.micNoiseCancel ? ' (Auto-Denoise ON)' : ''}`,
        'ui'
      );
    } catch (err: any) {
      set({ isRecording: false, isPlaying: false });
      st.notify(`Microphone unavailable: ${err?.message || err}`, 'error');
    }
  },

  // --- State Mutations ---

  commitProject: async (next, summary, pushUndo = true) => {
    set({ project: next });
    audioEngine.syncProject(next);
    try {
      await apiFetch('/api/project/replace', {
        method: 'POST',
        body: JSON.stringify({ project: next, push_undo: pushUndo, source: 'ui', summary }),
      });
    } catch (err: any) {
      get().notify(`Sync error: ${err?.message}`, 'error');
    }
  },

  createTrackGroup: async (name, color, initialTrackIds = []) => {
    const proj = get().project;
    if (!proj) return null;
    const clean = (name || '').trim() || `Group ${(proj.track_groups?.length || 0) + 1}`;
    const palette = ['#f472b6', '#38bdf8', '#4ade80', '#facc15', '#a78bfa', '#fb923c'];
    const grpColor = color || palette[(proj.track_groups?.length || 0) % palette.length];
    const gid = `grp_${Math.random().toString(16).slice(2, 10)}`;
    const next = structuredClone(proj);
    if (!next.track_groups) next.track_groups = [];
    next.track_groups.push({ id: gid, name: clean, color: grpColor, collapsed: false });
    if (initialTrackIds.length > 0) {
      const idSet = new Set(initialTrackIds);
      for (const t of next.tracks) {
        if (idSet.has(t.id)) t.group_id = gid;
      }
    }
    await get().commitProject(next, `Created track group '${clean}'`);
    return gid;
  },

  assignTrackToGroup: async (trackId, groupId) => {
    const proj = get().project;
    if (!proj) return;
    const next = structuredClone(proj);
    const trk = next.tracks.find((t) => t.id === trackId);
    if (!trk) return;
    trk.group_id = groupId || null;
    const grpName = groupId ? next.track_groups?.find((g) => g.id === groupId)?.name || 'group' : 'Ungrouped';
    await get().commitProject(next, `Assigned '${trk.name}' -> ${grpName}`);
  },

  toggleGroupMute: async (groupId) => {
    const proj = get().project;
    if (!proj) return;
    const next = structuredClone(proj);
    const members = next.tracks.filter((t) => t.group_id === groupId);
    if (members.length === 0) return;
    const allMuted = members.every((t) => t.mute);
    const targetMute = !allMuted;
    for (const t of members) {
      t.mute = targetMute;
    }
    const grpName = next.track_groups?.find((g) => g.id === groupId)?.name || 'Group';
    await get().commitProject(next, `${targetMute ? 'Muted' : 'Unmuted'} group '${grpName}' (${members.length} tracks)`);
  },

  toggleGroupSolo: async (groupId, exclusive = false) => {
    const proj = get().project;
    if (!proj) return;
    const next = structuredClone(proj);
    const members = next.tracks.filter((t) => t.group_id === groupId);
    if (members.length === 0) return;
    const allSoloed = members.every((t) => t.solo);
    const targetSolo = !allSoloed;
    if (exclusive && targetSolo) {
      for (const t of next.tracks) {
        t.solo = t.group_id === groupId;
      }
    } else {
      for (const t of members) {
        t.solo = targetSolo;
      }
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
    const res = await apiFetch('/api/project/undo', { method: 'POST' });
    if (res.ok) get().notify('Undo', 'ui');
  },

  redo: async () => {
    const res = await apiFetch('/api/project/redo', { method: 'POST' });
    if (res.ok) get().notify('Redo', 'ui');
  },

  createProject: async (name, genre, bpm, key, scale, withStarterTracks = true) => {
    const cleanName = (name || '').trim() || 'Untitled Session';
    const cleanGenre = (genre || '').trim() || 'Custom';
    const cleanBpm = Math.max(20, Math.min(300, Number(bpm) || 115));
    set({ busyLabel: `Creating '${cleanName}'...` });
    try {
      audioEngine.pause();
      const res = await apiFetch<{ project: ProjectState }>('/api/project/new', {
        method: 'POST',
        body: JSON.stringify({
          name: cleanName,
          genre: cleanGenre,
          bpm: cleanBpm,
          key,
          scale,
          with_starter_tracks: withStarterTracks,
          source: 'ui',
        }),
      });
      if (res?.project) {
        const firstTrack = res.project.tracks[0] || null;
        const firstClip = firstTrack?.clips[0] || null;
        set({
          project: res.project,
          isPlaying: false,
          currentBeat: 0,
          selectedTrackId: firstTrack?.id || null,
          selectedClipId: firstClip?.id || null,
        });
        audioEngine.setPlayhead(0);
        audioEngine.syncProject(res.project);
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
    const res = await apiFetch('/api/project/save', {
      method: 'POST',
      body: JSON.stringify({ path: path || null, source: 'ui' }),
    });
    get().notify(`Saved ${res.file_path}`, 'ui');
    return res.file_path || null;
  },

  loadProject: async (path) => {
    set({ busyLabel: 'Loading session...' });
    try {
      audioEngine.pause();
      const res = await apiFetch<{ project: ProjectState }>('/api/project/load', {
        method: 'POST',
        body: JSON.stringify({ path, source: 'ui' }),
      });
      if (res?.project) {
        const firstTrack = res.project.tracks[0] || null;
        const firstClip = firstTrack?.clips[0] || null;
        set({
          project: res.project,
          isPlaying: false,
          currentBeat: 0,
          selectedTrackId: firstTrack?.id || null,
          selectedClipId: firstClip?.id || null,
        });
        audioEngine.setPlayhead(0);
        audioEngine.syncProject(res.project);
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
    const res = await apiFetch<{ projects: any[] }>('/api/projects');
    return res.projects || [];
  },

  updateTransport: async (updates) => {
    const proj = get().project;
    if (proj) {
      const next = { ...proj, transport: { ...proj.transport, ...updates } };
      set({ project: next });
      audioEngine.syncProject(next);
    }
    await apiFetch('/api/transport', {
      method: 'POST',
      body: JSON.stringify({ updates, source: 'ui' }),
    });
  },

  addTrack: async (name, trackType, presetName) => {
    const res = await apiFetch<{ track: Track }>('/api/tracks', {
      method: 'POST',
      body: JSON.stringify({ name, track_type: trackType, preset_name: presetName, source: 'ui' }),
    });
    get().selectTrack(res.track.id, null);
  },

  deleteTrack: async (trackId) => {
    const prevProj = get().project;
    if (prevProj) {
      const remaining = prevProj.tracks.filter((t) => t.id !== trackId);
      if (remaining.length === prevProj.tracks.length) return; // already removed
      const nextProj: ProjectState = { ...prevProj, tracks: remaining };
      const wasSelected = get().selectedTrackId === trackId;
      const nextTrack = wasSelected ? remaining[0] || null : remaining.find((t) => t.id === get().selectedTrackId) || null;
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
      await apiFetch(`/api/tracks/${encodeURIComponent(trackId)}?source=ui`, { method: 'DELETE' });
    } catch (err: any) {
      // Ignore 404 from rapid double-click on already-deleted track; otherwise resync from server
      if (!String(err?.message || '').includes('404')) {
        get().notify(`Delete track error: ${err?.message || err}`, 'error');
        try {
          const fresh = await apiFetch<{ project: ProjectState }>('/api/state');
          if (fresh?.project) {
            set({ project: fresh.project });
            audioEngine.syncProject(fresh.project);
          }
        } catch {
          // ignore
        }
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
    await apiFetch(`/api/tracks/${encodeURIComponent(trackId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ updates, source: 'ui' }),
    });
  },

  setTrackInstrument: async (trackId, body) => {
    await apiFetch(`/api/tracks/${encodeURIComponent(trackId)}/instrument`, {
      method: 'POST',
      body: JSON.stringify({ ...body, source: 'ui' }),
    });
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
    await apiFetch(`/api/tracks/${encodeURIComponent(trackId)}/synth`, {
      method: 'POST',
      body: JSON.stringify({ updates, source: 'ui' }),
    });
  },

  addOrUpdateFX: async (trackId, fxType, params, enabled = true, fxId, remove = false) => {
    await apiFetch(`/api/tracks/${encodeURIComponent(trackId)}/fx`, {
      method: 'POST',
      body: JSON.stringify({ fx_type: fxType, params, enabled, fx_id: fxId, remove, source: 'ui' }),
    });
  },

  generateChords: async (trackId, opts) => {
    await apiFetch(`/api/tracks/${encodeURIComponent(trackId)}/midi/chords`, {
      method: 'POST',
      body: JSON.stringify({ ...opts, source: 'ui' }),
    });
  },

  humanizeMidi: async (trackId, clipId) => {
    await apiFetch(`/api/tracks/${encodeURIComponent(trackId)}/midi/humanize`, {
      method: 'POST',
      body: JSON.stringify({ clip_id: clipId || null, timing_jitter_beats: 0.03, velocity_jitter: 10, source: 'ui' }),
    });
    get().notify('Humanized timing & velocity', 'ui');
  },

  uploadAudioFile: async (trackId, file, clipName, startBeat = 0) => {
    const form = new FormData();
    form.append('file', file, file instanceof File ? file.name : 'recording.wav');
    form.append('start_beat', String(startBeat));
    form.append('clip_name', clipName);
    form.append('source', 'ui');
    const res = await apiFetch<{ clip: Clip }>(`/api/tracks/${encodeURIComponent(trackId)}/audio/upload`, {
      method: 'POST',
      body: form,
    });
    set({ selectedTrackId: trackId, selectedClipId: res.clip.id });
    if (res.clip.raw_audio_path) {
      await audioEngine.loadAudioBuffer(res.clip.raw_audio_path, true);
    }
    return res.clip;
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
          const created = await apiFetch<{ track: Track }>('/api/tracks', {
            method: 'POST',
            body: JSON.stringify({ name: baseName, track_type: 'audio', source: 'ui' }),
          });
          tid = created.track.id;
        }
      }
      const beat = startBeat !== undefined ? startBeat : Math.max(0, Math.round(get().currentBeat * 4) / 4);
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
    set({ busyLabel: payload.apply_to_all ? 'Applying Voice Changer to all audio clips...' : 'Applying Voice Changer & Vocal DSP...' });
    try {
      const res = await apiFetch<{ clip: Clip }>(`/api/tracks/${encodeURIComponent(trackId)}/vocal/process`, {
        method: 'POST',
        body: JSON.stringify({ clip_id: clipId, ...payload, source: 'ui' }),
      });
      if (res.clip.processed_audio_path) {
        audioEngine.invalidateAudioCache(res.clip.processed_audio_path);
        await audioEngine.loadAudioBuffer(res.clip.processed_audio_path, true);
      }
      get().notify(
        payload.apply_to_all
          ? 'Applied Voice Changer to all audio clips (Ctrl+Z to undo)'
          : 'Voice Changer / Vocal FX applied (Ctrl+Z to undo)',
        'ui'
      );
      return res.clip;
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
      const res = await apiFetch<{ clip: Clip }>(`/api/tracks/${encodeURIComponent(trackId)}/vocaloid`, {
        method: 'POST',
        body: JSON.stringify({ ...payload, source: 'ui' }),
      });
      set({ selectedTrackId: trackId, selectedClipId: res.clip.id, showInspector: true });
      if (res.clip.raw_audio_path) {
        await audioEngine.loadAudioBuffer(res.clip.raw_audio_path, true);
      }
      get().notify(`Generated Vocaloid clip '${res.clip.name}'`, 'ui');
      return res.clip;
    } finally {
      set({ busyLabel: null });
    }
  },

  bounceMidiClip: async (trackId, clipId) => {
    set({ busyLabel: 'Rendering MIDI clip to editable waveform...' });
    try {
      const res = await apiFetch<{ track: Track; clip: Clip }>(
        `/api/tracks/${encodeURIComponent(trackId)}/clips/${encodeURIComponent(clipId)}/bounce?source=ui`,
        { method: 'POST' }
      );
      if (res.clip.raw_audio_path) {
        await audioEngine.loadAudioBuffer(res.clip.raw_audio_path, true);
      }
      set({ selectedTrackId: res.track.id, selectedClipId: res.clip.id, showInspector: true });
      get().notify(`Bounced '${res.clip.name}' to audio waveform`, 'ui');
      return res;
    } catch (err: any) {
      get().notify(`Bounce failed: ${err?.message || err}`, 'error');
      return null;
    } finally {
      set({ busyLabel: null });
    }
  },

  splitSelectedClipAtPlayhead: async () => {
    const { project, selectedTrackId, selectedClipId, currentBeat, commitProject } = get();
    if (!project || !selectedTrackId || !selectedClipId) return;
    const trk = project.tracks.find((t) => t.id === selectedTrackId);
    const clip = trk?.clips.find((c) => c.id === selectedClipId);
    if (!trk || !clip) return;
    const cut = currentBeat;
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
      const rate = c.playback_rate ?? 1.0;
      rightClip.offset_beats = (c.offset_beats || 0) + leftDur;
      if (c.waveform_peaks?.length > 4) {
        const splitIdx = Math.max(1, Math.min(c.waveform_peaks.length - 1, Math.round((leftDur / Math.max(0.01, c.duration_beats)) * c.waveform_peaks.length)));
        rightClip.waveform_peaks = c.waveform_peaks.slice(splitIdx);
        c.waveform_peaks = c.waveform_peaks.slice(0, splitIdx);
      }
      void rate;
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
      const lib = await apiFetch<{ sfx_dir: string; categories: string[]; items: SfxItem[] }>('/api/sfx/list');
      set({ sfxLibrary: lib });
    } catch {
      // ignore if offline
    }
  },

  uploadSfxFile: async (file, category) => {
    set({ busyLabel: `Adding SFX '${file.name}'...` });
    try {
      const form = new FormData();
      form.append('file', file, file.name);
      form.append('category', category);
      const res = await apiFetch<{ item: SfxItem; library: { sfx_dir: string; categories: string[]; items: SfxItem[] } }>(
        '/api/sfx/upload',
        { method: 'POST', body: form }
      );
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
      const beat = startBeat !== undefined ? startBeat : Math.max(0, Math.round(get().currentBeat * 4) / 4);
      const res = await apiFetch<{ track_id: string; clip: Clip }>('/api/sfx/add-to-timeline', {
        method: 'POST',
        body: JSON.stringify({
          sfx_path: sfxPath,
          start_beat: beat,
          track_id: trackId || null,
          clip_name: clipName || null,
          source: 'ui',
        }),
      });
      if (res.clip.raw_audio_path) {
        await audioEngine.loadAudioBuffer(res.clip.raw_audio_path, true);
      }
      set({ selectedTrackId: res.track_id, selectedClipId: res.clip.id, showInspector: true });
      get().notify(`Placed SFX '${res.clip.name}' at beat ${beat.toFixed(1)}`, 'ui');
      return res.clip;
    } catch (err: any) {
      get().notify(`SFX add failed: ${err?.message || err}`, 'error');
      return null;
    } finally {
      set({ busyLabel: null });
    }
  },

  getElevenLabsStatus: async () => {
    return apiFetch('/api/integrations/elevenlabs/status');
  },

  saveElevenLabsKey: async (apiKey, testConnection = false) => {
    return apiFetch('/api/integrations/elevenlabs/config', {
      method: 'POST',
      body: JSON.stringify({ api_key: apiKey, test_connection: testConnection }),
    });
  },

  fetchElevenLabsVoices: async () => {
    const res = await apiFetch<{ voices: any[] }>('/api/integrations/elevenlabs/voices');
    return res.voices || [];
  },

  generateElevenLabsTts: async (payload) => {
    set({ busyLabel: 'Generating ElevenLabs voice...' });
    try {
      const res = await apiFetch<{ track_id: string; clip: Clip }>('/api/integrations/elevenlabs/tts', {
        method: 'POST',
        body: JSON.stringify({ ...payload, source: 'ui' }),
      });
      if (res.clip.raw_audio_path) {
        await audioEngine.loadAudioBuffer(res.clip.raw_audio_path, true);
      }
      set({ selectedTrackId: res.track_id, selectedClipId: res.clip.id, showInspector: true, inspectorTab: 'basic' });
      get().notify(`Generated ElevenLabs clip '${res.clip.name}'`, 'ui');
      return res.clip;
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
      const res = await apiFetch<{ preview_path: string; analysis: MixAnalysis }>('/api/render/preview', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      set({ lastAnalysis: res.analysis, lastPreviewPath: res.preview_path });
      return res.analysis;
    } finally {
      set({ busyLabel: null });
    }
  },

  applyMixFixes: async () => {
    set({ busyLabel: 'Mix Doctor analyzing & applying surgical fixes...' });
    try {
      const res = await apiFetch<{
        applied_fixes: Array<{ id: string; title: string; detail: string }>;
        before_analysis: MixAnalysis;
        after_analysis: MixAnalysis;
        project: ProjectState;
        can_undo: boolean;
        can_redo: boolean;
      }>('/api/mix/auto-fix', {
        method: 'POST',
        body: JSON.stringify({ source: 'ui' }),
      });
      if (res.project) {
        set({
          project: res.project,
          canUndo: !!res.can_undo,
          canRedo: !!res.can_redo,
          lastAnalysis: res.after_analysis,
        });
        audioEngine.syncProject(res.project);
      }
      if (res.applied_fixes.length > 0) {
        get().notify(
          `Mix Doctor applied ${res.applied_fixes.length} fix(es) — press Ctrl+Z anytime to revert`,
          'ui'
        );
      } else {
        get().notify('Mix is already clean — no automatic fixes needed!', 'ui');
      }
      return res;
    } finally {
      set({ busyLabel: null });
    }
  },

  exportSong: async (opts) => {
    set({ busyLabel: `Exporting ${opts.format.toUpperCase()} master${opts.export_stems !== 'none' ? ' + stems' : ''}...` });
    try {
      const res = await apiFetch('/api/export', {
        method: 'POST',
        body: JSON.stringify(opts),
      });
      set({ lastAnalysis: res.analysis });
      get().notify(`Exported ${res.master_path}`, 'ui');
      return res;
    } finally {
      set({ busyLabel: null });
    }
  },

  exportDawProject: async (opts) => {
    const label = opts.format === 'all' ? 'DAW files (.dawproject, .mid, .virgodaw)' : `.${opts.format}`;
    set({ busyLabel: `Exporting raw ${label}...` });
    try {
      const res = await apiFetch('/api/export/daw', {
        method: 'POST',
        body: JSON.stringify(opts),
      });
      get().notify(`Exported raw ${label} to ${res.output_dir}`, 'ui');
      return res;
    } finally {
      set({ busyLabel: null });
    }
  },

  searchBrain: async (query = 'virgo-studio') => {
    try {
      const res = await apiFetch<{ results: VaultMemoryItem[] }>(
        `/api/vault/search?q=${encodeURIComponent(query)}&limit=12`
      );
      set({ vaultItems: res.results || [] });
    } catch {
      set({ vaultItems: [] });
    }
  },

  saveToBrain: async (payload) => {
    const res = await apiFetch('/api/vault/save-recipe', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (res.ok !== false) {
      get().notify('Saved musical recipe to Vault', 'ui');
      await get().searchBrain();
    } else if (res.error) {
      get().notify(res.error, 'error');
    }
    return res;
  },

  logBrainSession: async (summary, endSession = false) => {
    const res = await apiFetch('/api/vault/log-session', {
      method: 'POST',
      body: JSON.stringify({ summary, domain: 'music', client: 'virgo-studio', end_session: endSession }),
    });
    if (res.ok) get().notify('Logged session note to Vault', 'ui');
    else if (res.error) get().notify(res.error, 'error');
    return res;
  },
}));
