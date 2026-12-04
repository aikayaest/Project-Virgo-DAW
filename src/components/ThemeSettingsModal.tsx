import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpCircle,
  Bug,
  Check,
  Copy,
  Download,
  ExternalLink,
  FileWarning,
  FolderOpen,
  Headphones,
  Info,
  Keyboard,
  Layout,
  Mic,
  Palette,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Sliders,
  Sparkles,
  Terminal,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import { useDawStore, VirgoThemeId } from '../store/useDawStore';
import {
  LAYOUT_PRESETS,
  SettingsTabId,
  StudioLayoutPresetId,
  ToolbarModules,
  useWorkspaceStore,
} from '../store/useWorkspaceStore';
import { resetDismissedInfoCards } from './FeatureInfoCard';
import {
  LogsTailResponse,
  NativeAudioDeviceInfo,
  NativeAudioStatus,
  NativeMidiPortInfo,
  virgoBridge,
} from '../ipc/virgoBridge';
import { usePlaybackStore } from '../store/usePlaybackStore';
import { audioEngine } from '../audio/AudioEngine';
import { NOTE_NAMES, SCALE_LABELS } from '../audio/musicTheory';
import { AppLanguage, useI18n } from '../data/i18n';
import { virgoLog } from '../utils/logger';
import {
  eventToCombo,
  formatCombo,
  getDefaultKeybinds,
  KEYBIND_CATEGORIES,
  KEYBIND_DEFS,
  KeybindActionId,
  KeybindMap,
  loadKeybinds,
  resetKeybinds,
  saveKeybinds,
} from '../data/keybinds';

const NATIVE_AUDIO_PREFS_KEY = 'virgo_native_audio_prefs_v2';

const THEMES: Array<{
  id: VirgoThemeId;
  name: string;
  subtitle: string;
  swatches: [string, string, string, string, string];
}> = [
  {
    id: 'cosmic-temple',
    name: 'Cosmic Temple (Emerald & Gold)',
    subtitle: 'Obsidian-violet studio canvas with emerald, starlight gold, amethyst, and rose accents.',
    swatches: ['#0b0913', '#4ade80', '#facc15', '#a855f7', '#ec4899'],
  },
  {
    id: 'botanical-sanctuary',
    name: 'Botanical Sanctuary (Forest & Sunlit)',
    subtitle: 'Deep forest-emerald canvas with chartreuse, sunlit yellow, and orchid accents.',
    swatches: ['#07110c', '#84cc16', '#fde047', '#f472b6', '#c084fc'],
  },
  {
    id: 'neon-mythwave',
    name: 'Neon Mythwave (Midnight Plum)',
    subtitle: 'Midnight-plum canvas with electric green, solar yellow, and vivid synthwave glow.',
    swatches: ['#100719', '#34d399', '#fde047', '#f43f5e', '#c084fc'],
  },
  {
    id: 'studio-white',
    name: 'Alabaster Light (Daylight Studio)',
    subtitle: 'Clean daylight alabaster surfaces with crisp charcoal contrast and emerald/amber indicators.',
    swatches: ['#f4f5f8', '#ffffff', '#c5ccd8', '#16a34a', '#111827'],
  },
  {
    id: 'studio-gray',
    name: 'Carbon Gray (Neutral Studio)',
    subtitle: 'Balanced neutral mid-dark studio gray with zero color tint for color-neutral mixing.',
    swatches: ['#1d1f23', '#25282d', '#3e424b', '#a1a7b3', '#ffffff'],
  },
  {
    id: 'pitch-black',
    name: 'Pitch Black (OLED Dark)',
    subtitle: 'Pure OLED black surfaces with crisp silver-white accents and maximum contrast.',
    swatches: ['#000000', '#0a0a0a', '#262626', '#9ca3af', '#ffffff'],
  },
];

/** Isolated 30Hz audio telemetry leaf — only mounted when Settings → Audio tab is visible! */
const LiveAudioTelemetryLeaf: React.FC<{ nativeStatus: NativeAudioStatus | null; isTr: boolean }> = React.memo(
  ({ nativeStatus, isTr }) => {
    const liveUnderruns = usePlaybackStore((s) => s.underruns);
    const liveCpuPct = usePlaybackStore((s) => s.meters.cpuLoadPct);
    const underruns = Math.max(liveUnderruns, nativeStatus?.underruns || 0);
    const latencyMs = nativeStatus
      ? ((nativeStatus.buffer_frames / Math.max(1, nativeStatus.sample_rate)) * 1000).toFixed(1)
      : '—';

    return (
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
        <div className="p-2.5 rounded-lg bg-[var(--v-surface)] border border-[var(--v-border)]">
          <div className="text-[10px] font-mono uppercase text-[var(--v-muted)]">{isTr ? 'Motor' : 'Engine'}</div>
          <div className="font-mono font-bold text-[var(--v-primary-green)] truncate mt-0.5">
            {nativeStatus?.backend_label || 'Pure-Rust WASAPI'}
          </div>
        </div>
        <div className="p-2.5 rounded-lg bg-[var(--v-surface)] border border-[var(--v-border)]">
          <div className="text-[10px] font-mono uppercase text-[var(--v-muted)]">{isTr ? 'Gecikme' : 'Buffer Latency'}</div>
          <div className="font-mono font-bold text-[var(--v-primary-yellow)] mt-0.5">{latencyMs} ms</div>
        </div>
        <div className="p-2.5 rounded-lg bg-[var(--v-surface)] border border-[var(--v-border)]">
          <div className="text-[10px] font-mono uppercase text-[var(--v-muted)]">{isTr ? 'DSP Yükü' : 'Audio CPU'}</div>
          <div className={`font-mono font-bold mt-0.5 ${liveCpuPct > 75 ? 'text-rose-400' : 'text-[var(--v-text)]'}`}>
            {liveCpuPct.toFixed(1)}%
          </div>
        </div>
        <div className="p-2.5 rounded-lg bg-[var(--v-surface)] border border-[var(--v-border)]">
          <div className="text-[10px] font-mono uppercase text-[var(--v-muted)]">{isTr ? 'Kesinti' : 'XRuns'}</div>
          <div className={`font-mono font-bold mt-0.5 ${underruns > 0 ? 'text-amber-400' : 'text-[var(--v-primary-green)]'}`}>
            {underruns}
          </div>
        </div>
      </div>
    );
  }
);

export const ThemeSettingsModal: React.FC = () => {
  const showSettingsModal = useDawStore((s) => s.showSettingsModal);
  const setShowSettingsModal = useDawStore((s) => s.setShowSettingsModal);
  const theme = useDawStore((s) => s.theme);
  const setTheme = useDawStore((s) => s.setTheme);
  const notify = useDawStore((s) => s.notify);
  const project = useDawStore((s) => s.project);
  const updateTransport = useDawStore((s) => s.updateTransport);
  const micNoiseCancel = useDawStore((s) => s.micNoiseCancel);
  const setMicNoiseCancel = useDawStore((s) => s.setMicNoiseCancel);
  const autosaveEnabled = useDawStore((s) => s.autosaveEnabled);
  const setAutosaveEnabled = useDawStore((s) => s.setAutosaveEnabled);

  const settingsInitialTab = useWorkspaceStore((s) => s.settingsInitialTab);
  const activeLayoutPreset = useWorkspaceStore((s) => s.activeLayoutPreset);
  const applyLayoutPreset = useWorkspaceStore((s) => s.applyLayoutPreset);
  const layoutLocked = useWorkspaceStore((s) => s.layoutLocked);
  const setLayoutLocked = useWorkspaceStore((s) => s.setLayoutLocked);
  const showIconDescriptions = useWorkspaceStore((s) => s.showIconDescriptions);
  const setShowIconDescriptions = useWorkspaceStore((s) => s.setShowIconDescriptions);
  const showFeatureInfoCards = useWorkspaceStore((s) => s.showFeatureInfoCards);
  const setShowFeatureInfoCards = useWorkspaceStore((s) => s.setShowFeatureInfoCards);
  const openHubOnLaunch = useWorkspaceStore((s) => s.openHubOnLaunch);
  const setOpenHubOnLaunch = useWorkspaceStore((s) => s.setOpenHubOnLaunch);
  const toolbarModules = useWorkspaceStore((s) => s.modules);
  const toggleToolbarModule = useWorkspaceStore((s) => s.toggleToolbarModule);
  const leftRailOpen = useWorkspaceStore((s) => s.leftRailOpen);
  const setLeftRailOpen = useWorkspaceStore((s) => s.setLeftRailOpen);
  const showInspector = useDawStore((s) => s.showInspector);
  const setShowInspector = useDawStore((s) => s.setShowInspector);
  const showStatusBar = useWorkspaceStore((s) => s.showStatusBar);
  const setShowStatusBar = useWorkspaceStore((s) => s.setShowStatusBar);
  const transportCompact = useWorkspaceStore((s) => s.transportCompact);
  const setTransportCompact = useWorkspaceStore((s) => s.setTransportCompact);
  const showToolbarLabels = useWorkspaceStore((s) => s.showToolbarLabels);
  const setShowToolbarLabels = useWorkspaceStore((s) => s.setShowToolbarLabels);
  const reducedMotion = useWorkspaceStore((s) => s.reducedMotion);
  const setReducedMotion = useWorkspaceStore((s) => s.setReducedMotion);
  const resetWorkspaceLayout = useWorkspaceStore((s) => s.resetLayout);
  const audioStartupWarning = useWorkspaceStore((s) => s.audioStartupWarning);
  const setAudioStartupWarning = useWorkspaceStore((s) => s.setAudioStartupWarning);
  const setShowChangelogModal = useWorkspaceStore((s) => s.setShowChangelogModal);

  const { lang, setLang } = useI18n();
  const isTr = lang === 'tr';
  const isDesktop = virgoBridge.isDesktop();

  const [activeTab, setActiveTab] = useState<SettingsTabId>('audio');
  const [sidebarSearch, setSidebarSearch] = useState('');

  // Browser Web Audio state (only used when !isDesktop)
  const [outputs, setOutputs] = useState<MediaDeviceInfo[]>([]);
  const [inputs, setInputs] = useState<MediaDeviceInfo[]>([]);
  const [outputId, setOutputId] = useState<string>(() => audioEngine.getAudioPreferences().outputDeviceId);
  const [inputId, setInputId] = useState<string>(() => audioEngine.getAudioPreferences().inputDeviceId);
  const [latencyHint, setLatencyHint] = useState<AudioContextLatencyCategory>(
    () => audioEngine.getAudioPreferences().latencyHint
  );
  const [micRawMode, setMicRawMode] = useState<boolean>(() => audioEngine.getAudioPreferences().micRawMode);
  const [needsMicPerm, setNeedsMicPerm] = useState<boolean>(false);

  // Native WASAPI & WinMM MIDI state (desktop)
  const [nativeOutputs, setNativeOutputs] = useState<NativeAudioDeviceInfo[]>([]);
  const [nativeInputs, setNativeInputs] = useState<NativeAudioDeviceInfo[]>([]);
  const [nativeMidiInputs, setNativeMidiInputs] = useState<NativeMidiPortInfo[]>([]);
  const [nativeStatus, setNativeStatus] = useState<NativeAudioStatus | null>(null);
  const [driverMode, setDriverMode] = useState<'wasapi_shared' | 'wasapi_exclusive'>('wasapi_shared');
  const [nativeOutputId, setNativeOutputId] = useState<string>('');
  const [nativeInputId, setNativeInputId] = useState<string>('');
  const [nativeMidiPort, setNativeMidiPort] = useState<string>('');
  const [nativeSampleRate, setNativeSampleRate] = useState<number>(48000);
  const [nativeBufferFrames, setNativeBufferFrames] = useState<number>(256);
  const [deviceStatus, setDeviceStatus] = useState<string>('');
  const [testingTone, setTestingTone] = useState<boolean>(false);

  // Version & Updates
  const [appVersion, setAppVersion] = useState<string>('2.0.1');
  const [updateCheck, setUpdateCheck] = useState<{
    checking: boolean;
    installing?: boolean;
    latestVersion?: string;
    releaseUrl?: string;
    updateAvailable?: boolean;
    error?: string | null;
  }>({ checking: false });

  // Diagnostics & Logs state
  const [logsData, setLogsData] = useState<LogsTailResponse | null>(null);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logLevelFilter, setLogLevelFilter] = useState<string>('ALL');
  const [logSearch, setLogSearch] = useState<string>('');
  const [exportingBundle, setExportingBundle] = useState(false);

  // Keybinds state
  const [keybinds, setKeybinds] = useState<KeybindMap>(() => loadKeybinds());
  const [recordingAction, setRecordingAction] = useState<KeybindActionId | null>(null);
  const [keybindQuery, setKeybindQuery] = useState<string>('');

  // Workspace & Workflow preferences
  const [uiZoom, setUiZoom] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('virgo_ui_zoom') || '1');
      return Number.isFinite(saved) && saved >= 0.8 && saved <= 1.35 ? saved : 1;
    } catch {
      return 1;
    }
  });
  const [mediaKeysEnabled, setMediaKeysEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem('virgo_media_keys_enabled') !== 'off';
    } catch {
      return true;
    }
  });
  const [defaultBpm, setDefaultBpm] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem('virgo_default_bpm') || '120');
      return Number.isFinite(v) && v >= 40 && v <= 240 ? v : 120;
    } catch {
      return 120;
    }
  });
  const [defaultKey, setDefaultKey] = useState<string>(() => {
    try {
      return localStorage.getItem('virgo_default_key') || 'C';
    } catch {
      return 'C';
    }
  });
  const [defaultScale, setDefaultScale] = useState<string>(() => {
    try {
      return localStorage.getItem('virgo_default_scale') || 'minor';
    } catch {
      return 'minor';
    }
  });
  const [defaultBlankCanvas, setDefaultBlankCanvas] = useState<boolean>(() => {
    try {
      return localStorage.getItem('virgo_default_blank_canvas') === 'on';
    } catch {
      return false;
    }
  });
  const [exportFmt, setExportFmt] = useState<'wav' | 'flac' | 'mp3'>(() => {
    try {
      const v = localStorage.getItem('virgo_exp_fmt');
      return v === 'flac' || v === 'mp3' ? v : 'wav';
    } catch {
      return 'wav';
    }
  });
  const [exportLufs, setExportLufs] = useState<string>(() => {
    try {
      return localStorage.getItem('virgo_exp_lufs') || '-14';
    } catch {
      return '-14';
    }
  });
  const [countInBars, setCountInBars] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem('virgo_rec_count_in_bars') || '1');
      return [0, 1, 2].includes(v) ? v : 1;
    } catch {
      return 1;
    }
  });

  const refreshDevices = useCallback(
    async (requestPermission = false) => {
      if (isDesktop) {
        try {
          const nat = await virgoBridge.audioListDevices();
          setNativeOutputs(nat.outputs || []);
          setNativeInputs(nat.inputs || []);
          setNativeMidiInputs(nat.midi_inputs || []);
          if (nat.status) {
            setNativeStatus(nat.status);
            setDriverMode(nat.status.driver_mode || 'wasapi_shared');
            setNativeOutputId(nat.status.output_device_id || '');
            setNativeInputId(nat.status.input_device_id || '');
            setNativeMidiPort(nat.status.midi_input_port || '');
            setNativeSampleRate(nat.status.sample_rate || 48000);
            setNativeBufferFrames(nat.status.buffer_frames || 256);
          }
          setDeviceStatus(
            `WASAPI: ${nat.outputs.length} output(s) · ${nat.inputs.length} input(s) · ${nat.midi_inputs.length} MIDI port(s)`
          );
        } catch (err) {
          virgoLog.error('audio-settings', 'Failed to enumerate native audio devices', err);
          setDeviceStatus(`Failed to enumerate native devices: ${String(err)}`);
        }
        return;
      }

      if (!navigator.mediaDevices?.enumerateDevices) return;
      try {
        if (requestPermission && navigator.mediaDevices.getUserMedia) {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          stream.getTracks().forEach((t) => t.stop());
        }
        const list = await navigator.mediaDevices.enumerateDevices();
        const outs = list.filter((d) => d.kind === 'audiooutput');
        const ins = list.filter((d) => d.kind === 'audioinput');
        setOutputs(outs);
        setInputs(ins);
        setNeedsMicPerm([...outs, ...ins].some((d) => !d.label));
        setDeviceStatus(`Web Audio: ${outs.length} output(s) · ${ins.length} input(s)`);
      } catch (err: any) {
        setDeviceStatus(err?.message || 'Could not enumerate audio devices.');
      }
    },
    [isDesktop]
  );

  const refreshLogs = useCallback(
    async (levelOverride?: string) => {
      setLogsLoading(true);
      try {
        const lvl = levelOverride ?? logLevelFilter;
        const data = await virgoBridge.logsTail(250, lvl === 'ALL' ? null : lvl);
        setLogsData(data);
      } catch (err) {
        virgoLog.error('diagnostics', 'Failed to load log tail', err);
      } finally {
        setLogsLoading(false);
      }
    },
    [logLevelFilter]
  );

  // Sync initial tab & load live data when modal opens
  useEffect(() => {
    if (!showSettingsModal) {
      setRecordingAction(null);
      return;
    }
    if (settingsInitialTab) {
      setActiveTab(settingsInitialTab);
    }
    setKeybinds(loadKeybinds());
    if (project?.transport?.count_in_bars !== undefined) {
      setCountInBars(project.transport.count_in_bars);
    }
    void refreshDevices(false);
    virgoBridge
      .getAppVersion()
      .then((v: string) => {
        if (v) setAppVersion(v);
      })
      .catch(() => {});

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !recordingAction) {
        setShowSettingsModal(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showSettingsModal, settingsInitialTab, recordingAction, refreshDevices, setShowSettingsModal, project?.transport?.count_in_bars]);

  // Auto-load logs when Diagnostics tab is active
  useEffect(() => {
    if (showSettingsModal && activeTab === 'diagnostics') {
      void refreshLogs();
    }
  }, [showSettingsModal, activeTab, logLevelFilter, refreshLogs]);

  // Listen for next key combo while rebinding
  useEffect(() => {
    if (!recordingAction) return;
    const onCaptureKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setRecordingAction(null);
        return;
      }
      const combo = eventToCombo(e);
      if (!combo) return;
      const next: KeybindMap = { ...keybinds, [recordingAction]: combo };
      setKeybinds(next);
      saveKeybinds(next);
      setRecordingAction(null);
      notify(`Updated shortcut to ${formatCombo(combo)}`, 'ui');
    };
    window.addEventListener('keydown', onCaptureKey, true);
    return () => window.removeEventListener('keydown', onCaptureKey, true);
  }, [recordingAction, keybinds, notify]);

  const applyNativeAudioConfig = async (patch: {
    driver_mode?: 'wasapi_shared' | 'wasapi_exclusive';
    output_device_id?: string | null;
    input_device_id?: string | null;
    midi_input_port?: string | null;
    sample_rate?: number;
    buffer_frames?: number;
  }) => {
    if (!isDesktop) return;
    const payload = {
      driver_mode: patch.driver_mode ?? driverMode,
      output_device_id: patch.output_device_id !== undefined ? patch.output_device_id : nativeOutputId || null,
      input_device_id: patch.input_device_id !== undefined ? patch.input_device_id : nativeInputId || null,
      midi_input_port: patch.midi_input_port !== undefined ? patch.midi_input_port : nativeMidiPort || null,
      sample_rate: patch.sample_rate ?? nativeSampleRate,
      buffer_frames: patch.buffer_frames ?? nativeBufferFrames,
    };
    try {
      const nextStatus = await virgoBridge.audioConfigure(payload);
      setNativeStatus(nextStatus);
      setDriverMode(nextStatus.driver_mode);
      setNativeOutputId(nextStatus.output_device_id || '');
      setNativeInputId(nextStatus.input_device_id || '');
      setNativeMidiPort(nextStatus.midi_input_port || '');
      setNativeSampleRate(nextStatus.sample_rate);
      setNativeBufferFrames(nextStatus.buffer_frames);
      setAudioStartupWarning(null);
      try {
        localStorage.setItem(NATIVE_AUDIO_PREFS_KEY, JSON.stringify(payload));
      } catch {
        // ignore storage error
      }
      setDeviceStatus(`Applied ${nextStatus.backend_label} (${nextStatus.sample_rate} Hz / ${nextStatus.buffer_frames} samples)`);
      notify(`Audio engine updated: ${nextStatus.backend_label}`, 'ui');
    } catch (err: any) {
      virgoLog.error('audio-settings', 'Audio engine configure failed', err);
      setDeviceStatus(`Audio engine config failed: ${err?.message || err}`);
      notify(`Audio engine config failed: ${err?.message || err}`, 'error');
    }
  };

  const handleTestSound = async () => {
    setTestingTone(true);
    try {
      if (isDesktop) {
        await virgoBridge.audioTestTone();
      } else {
        await audioEngine.playTestTone();
      }
      notify(isTr ? 'Test sesi çalındı (C5-E5-G5).' : 'Played studio test chime (C5-E5-G5).', 'ui');
    } catch (err: any) {
      virgoLog.error('audio-settings', 'Test tone failed', err);
      notify(`Test sound failed: ${err?.message || err}`, 'error');
    } finally {
      window.setTimeout(() => setTestingTone(false), 380);
    }
  };

  const handleExportBugReport = async (copyOnly = false) => {
    setExportingBundle(true);
    try {
      const res = await virgoBridge.logsExportBundle();
      if (copyOnly) {
        await navigator.clipboard.writeText(res.content);
        notify(
          isTr
            ? `Hata raporu panoya kopyalandı (ayrıca kaydedildi: ${res.path})`
            : `Sanitized bug report copied to clipboard & saved to ${res.path}`,
          'ui'
        );
      } else {
        notify(
          isTr ? `Hata raporu paketi kaydedildi: ${res.path}` : `Bug report bundle exported: ${res.path}`,
          'ui'
        );
        if (logsData?.logs_dir) {
          void virgoBridge.openExportsFolder(logsData.logs_dir);
        }
      }
      void refreshLogs();
    } catch (err: any) {
      virgoLog.error('diagnostics', 'Failed to export bug report', err);
      notify(`Export bug report failed: ${err?.message || err}`, 'error');
    } finally {
      setExportingBundle(false);
    }
  };

  const runUpdateCheck = async () => {
    if (!isDesktop) {
      setUpdateCheck({ checking: false, error: 'Update checker is available in the desktop app.' });
      return;
    }
    setUpdateCheck({ checking: true });
    try {
      const res = await virgoBridge.checkForUpdates();
      if (res?.currentVersion) setAppVersion(res.currentVersion);
      setUpdateCheck({
        checking: false,
        latestVersion: res?.latestVersion,
        releaseUrl: res?.releaseUrl || 'https://github.com/aikayaest/Project-Virgo-Studio/releases/latest',
        updateAvailable: Boolean(res?.updateAvailable),
        error: res?.error || null,
      });
    } catch (err: any) {
      setUpdateCheck({ checking: false, error: err?.message || 'Update check failed.' });
    }
  };

  const runSignedUpdateInstall = async () => {
    const releaseUrl = updateCheck.releaseUrl || 'https://github.com/aikayaest/Project-Virgo-Studio/releases/latest';
    setUpdateCheck((prev) => ({ ...prev, installing: true, error: null }));
    try {
      const res = await virgoBridge.installSignedUpdate();
      if (!res?.installed) {
        await virgoBridge.openUrl(releaseUrl);
      }
      setUpdateCheck((prev) => ({ ...prev, installing: false }));
    } catch (err: any) {
      setUpdateCheck((prev) => ({
        ...prev,
        installing: false,
        error: err?.message || 'Signed updater unavailable — opening GitHub release page.',
      }));
      void virgoBridge.openUrl(releaseUrl);
    }
  };

  const applyUiZoom = (val: number) => {
    const clamped = Math.max(0.8, Math.min(1.35, Math.round(val * 20) / 20));
    setUiZoom(clamped);
    try {
      localStorage.setItem('virgo_ui_zoom', String(clamped));
    } catch {
      // ignore
    }
    (document.documentElement.style as any).zoom = String(clamped);
  };

  const navItems: Array<{
    id: SettingsTabId;
    label: string;
    labelTr: string;
    icon: React.ReactNode;
    keywords: string;
    badge?: number | string;
  }> = useMemo(
    () => [
      {
        id: 'audio',
        label: 'Audio & MIDI',
        labelTr: 'Ses & MIDI',
        icon: <Headphones className="w-4 h-4" />,
        keywords: 'audio wasapi driver sample rate buffer latency microphone input output midi test sound',
        badge: audioStartupWarning ? '!' : undefined,
      },
      {
        id: 'workspace',
        label: 'Workspace & UI',
        labelTr: 'Arayüz & Düzen',
        icon: <Layout className="w-4 h-4" />,
        keywords: 'workspace preset beginner essential studio producer toolbar customize rail inspector zoom motion language',
      },
      {
        id: 'workflow',
        label: 'Workflow & Rec',
        labelTr: 'Kayıt & Akış',
        icon: <Sliders className="w-4 h-4" />,
        keywords: 'recording count in denoise autosave media keys default bpm key scale export lufs wav flac mp3',
      },
      {
        id: 'keybinds',
        label: 'Keybinds',
        labelTr: 'Kısayollar',
        icon: <Keyboard className="w-4 h-4" />,
        keywords: 'shortcut hotkey keybind ctrl+k alt+b space play stop record',
      },
      {
        id: 'appearance',
        label: 'Appearance',
        labelTr: 'Tema & Görünüm',
        icon: <Palette className="w-4 h-4" />,
        keywords: 'theme dark light white alabaster cosmic botanical neon gray pitch black oled',
      },
      {
        id: 'diagnostics',
        label: 'Diagnostics & Logs',
        labelTr: 'Tanı & Hata Kayıtları',
        icon: <Bug className="w-4 h-4" />,
        keywords: 'crash log bug report diagnostics error stack trace export folder troubleshoot',
        badge: logsData?.crash_reports?.length ? logsData.crash_reports.length : undefined,
      },
      {
        id: 'about',
        label: 'About & Updates',
        labelTr: 'Hakkında & Güncelleme',
        icon: <Info className="w-4 h-4" />,
        keywords: 'version changelog release notes update rust tauri',
      },
    ],
    [audioStartupWarning, logsData?.crash_reports?.length]
  );

  const filteredNavItems = useMemo(() => {
    const q = sidebarSearch.trim().toLowerCase();
    if (!q) return navItems;
    return navItems.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.labelTr.toLowerCase().includes(q) ||
        item.keywords.includes(q)
    );
  }, [navItems, sidebarSearch]);

  const filteredLogEntries = useMemo(() => {
    const entries = logsData?.entries || [];
    const q = logSearch.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(
      (e) =>
        e.message.toLowerCase().includes(q) ||
        e.target.toLowerCase().includes(q) ||
        e.level.toLowerCase().includes(q)
    );
  }, [logsData?.entries, logSearch]);

  // Duplicate keybind conflict map
  const comboCounts = useMemo(() => {
    const map: Record<string, number> = {};
    Object.values(keybinds).forEach((c) => {
      if (c) map[c] = (map[c] || 0) + 1;
    });
    return map;
  }, [keybinds]);

  if (!showSettingsModal) return null;

  const diag = !isDesktop ? audioEngine.getAudioDiagnostics() : null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !recordingAction) setShowSettingsModal(false);
      }}
    >
      <div className="virgo-panel border border-[var(--v-border)] rounded-2xl w-full max-w-5xl h-[86vh] max-h-[780px] flex flex-col overflow-hidden shadow-2xl virgo-modal-enter">
        <div className="virgo-accent-bar" />

        {/* Top Modal Header */}
        <div className="px-5 py-3 border-b border-[var(--v-border)] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[var(--v-surface)] border border-[var(--v-border)] flex items-center justify-center">
              <Settings className="w-4 h-4 text-[var(--v-primary-yellow)]" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-[var(--v-text)] leading-tight">
                {isTr ? 'Virgo Studio Ayarlar & Tanı Merkezi' : 'Virgo Studio Settings & Diagnostics'}
              </h2>
              <p className="text-[11px] text-[var(--v-muted)]">
                {isTr
                  ? 'Ses motoru, çalışma alanı düzeni, kısayollar, temalar ve çökme günlükleri'
                  : 'Audio hardware, modular workspace, recording defaults, shortcuts, themes & crash logs'}
              </p>
            </div>
          </div>

          <button
            onClick={() => setShowSettingsModal(false)}
            className="p-1.5 rounded-lg hover:bg-[var(--v-elevated)] text-[var(--v-muted)] hover:text-[var(--v-text)] transition-colors"
            aria-label="Close Settings"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Two-Pane Settings Studio Body */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          {/* Left Categorized Sidebar */}
          <aside className="w-56 shrink-0 border-r border-[var(--v-border)] bg-[var(--v-bg)]/60 p-3 flex flex-col gap-2.5 overflow-y-auto">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[var(--v-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                value={sidebarSearch}
                onChange={(e) => setSidebarSearch(e.target.value)}
                placeholder={isTr ? 'Ayarlarda ara...' : 'Filter settings...'}
                className="studio-input w-full pl-8 py-1.5 text-xs"
              />
            </div>

            <nav className="space-y-1 flex-1">
              {filteredNavItems.map((item) => {
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => setActiveTab(item.id)}
                    className={`w-full px-3 py-2 rounded-lg text-xs font-semibold flex items-center justify-between gap-2 transition-all virgo-press ${
                      active
                        ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] border border-[var(--v-primary-green)]/50 shadow-sm'
                        : 'text-[var(--v-muted)] hover:text-[var(--v-text)] hover:bg-[var(--v-surface)] border border-transparent'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 truncate">
                      <span className={active ? 'text-[var(--v-primary-green)]' : ''}>{item.icon}</span>
                      <span className="truncate">{isTr ? item.labelTr : item.label}</span>
                    </span>
                    {item.badge !== undefined && (
                      <span className="px-1.5 py-0.2 rounded-full text-[9.5px] font-mono font-bold bg-rose-500/20 text-rose-400 border border-rose-500/40">
                        {item.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>

            <div className="pt-2 border-t border-[var(--v-border-soft)] text-[10px] font-mono text-[var(--v-muted)] flex items-center justify-between px-1">
              <span>Virgo Studio</span>
              <span className="text-[var(--v-primary-green)]">v{appVersion}</span>
            </div>
          </aside>

          {/* Right Settings Content Pane */}
          <main className="flex-1 overflow-y-auto p-5 space-y-5">
            {/* 1. AUDIO & MIDI */}
            {activeTab === 'audio' && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-[var(--v-text)]">
                      {isTr ? 'Ses Donanımı & MIDI Motoru' : 'Audio Hardware & MIDI Engine'}
                    </h3>
                    <p className="text-xs text-[var(--v-muted)] mt-0.5">
                      {isDesktop
                        ? isTr
                          ? 'Saf Rust WASAPI gerçek zamanlı ses motoru ve WinMM MIDI girişi'
                          : 'Pure-Rust WASAPI real-time audio engine and native WinMM MIDI input'
                        : 'Browser Web Audio device routing'}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => void handleTestSound()}
                      disabled={testingTone}
                      className="studio-btn-primary py-1.5 px-3 text-xs virgo-press"
                    >
                      <Volume2 className="w-3.5 h-3.5" />
                      <span>{testingTone ? (isTr ? 'Çalınıyor...' : 'Playing...') : isTr ? 'Test Sesi' : 'Test Sound'}</span>
                    </button>
                    <button
                      onClick={() => void refreshDevices(true)}
                      className="studio-btn py-1.5 px-2.5 text-xs"
                      title={isTr ? 'Cihazları yenile' : 'Rescan audio & MIDI devices'}
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {audioStartupWarning && (
                  <div className="p-3 rounded-xl bg-amber-500/15 border border-amber-400/50 flex items-start gap-2.5 text-xs text-amber-200">
                    <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                    <div className="flex-1">
                      <div className="font-bold text-amber-300">{isTr ? 'Ses Başlangıç Uyarısı' : 'Audio Startup Notice'}</div>
                      <p className="mt-0.5 leading-relaxed">{audioStartupWarning}</p>
                    </div>
                  </div>
                )}

                {isDesktop ? (
                  <>
                    <LiveAudioTelemetryLeaf nativeStatus={nativeStatus} isTr={isTr} />

                    {/* Driver Mode Cards */}
                    <div className="space-y-2">
                      <label className="text-[11px] font-semibold uppercase tracking-wider text-[var(--v-muted)]">
                        {isTr ? 'WASAPI Sürücü Modu' : 'WASAPI Driver Mode'}
                      </label>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        {[
                          {
                            id: 'wasapi_shared' as const,
                            title: 'WASAPI Shared (Recommended)',
                            desc: isTr
                              ? 'Diğer uygulamalarla (YouTube/Discord) birlikte sorunsuz çalışır.'
                              : 'Plays nicely alongside browsers, Discord & screen recorders.',
                          },
                          {
                            id: 'wasapi_exclusive' as const,
                            title: 'WASAPI Exclusive (Ultra-Low Latency)',
                            desc: isTr
                              ? 'Donanıma doğrudan erişimle en düşük gecikmeyi sunar.'
                              : 'Direct hardware clock access for minimal live monitoring latency.',
                          },
                        ].map((mode) => {
                          const active = driverMode === mode.id;
                          return (
                            <button
                              key={mode.id}
                              onClick={() => void applyNativeAudioConfig({ driver_mode: mode.id })}
                              className={`p-3 rounded-xl border text-left transition-all virgo-press ${
                                active
                                  ? 'bg-[var(--v-elevated)] border-[var(--v-primary-green)] shadow-sm'
                                  : 'bg-[var(--v-surface)] border-[var(--v-border)] hover:border-[var(--v-primary-yellow)]/50'
                              }`}
                            >
                              <div className="flex items-center justify-between">
                                <span className="text-xs font-bold text-[var(--v-text)]">{mode.title}</span>
                                {active && <Check className="w-4 h-4 text-[var(--v-primary-green)]" />}
                              </div>
                              <p className="text-[11px] text-[var(--v-muted)] mt-1">{mode.desc}</p>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Device Routing Grid */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-4 rounded-xl bg-[var(--v-surface)] border border-[var(--v-border)]">
                      <div>
                        <label className="block text-[11px] font-semibold text-[var(--v-muted)] mb-1">
                          {isTr ? 'Çıkış Cihazı (Hoparlör / Kulaklık)' : 'Output Device (Speakers / Headphones)'}
                        </label>
                        <select
                          value={nativeOutputId}
                          onChange={(e) => {
                            const val = e.target.value;
                            setNativeOutputId(val);
                            void applyNativeAudioConfig({ output_device_id: val ? val : null });
                          }}
                          className="studio-input w-full text-xs"
                        >
                          <option value="">{isTr ? 'Sistem Varsayılanı (Otomatik)' : 'System Default (Automatic)'}</option>
                          {nativeOutputs.map((d) => (
                            <option key={d.id} value={d.id}>
                              {d.name} {d.is_default ? '(Default)' : ''}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-[11px] font-semibold text-[var(--v-muted)] mb-1">
                          {isTr ? 'Giriş Cihazı (Mikrofon / Ses Kartı)' : 'Input Device (Microphone / Interface)'}
                        </label>
                        <select
                          value={nativeInputId}
                          onChange={(e) => {
                            const val = e.target.value;
                            setNativeInputId(val);
                            void applyNativeAudioConfig({ input_device_id: val ? val : null });
                          }}
                          className="studio-input w-full text-xs"
                        >
                          <option value="">{isTr ? 'Sistem Varsayılanı' : 'System Default'}</option>
                          {nativeInputs.map((d) => (
                            <option key={d.id} value={d.id}>
                              {d.name} {d.is_default ? '(Default)' : ''}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-[11px] font-semibold text-[var(--v-muted)] mb-1">
                          {isTr ? 'Örnekleme Hızı (Sample Rate)' : 'Sample Rate'}
                        </label>
                        <select
                          value={nativeSampleRate}
                          onChange={(e) => {
                            const sr = Number(e.target.value);
                            setNativeSampleRate(sr);
                            void applyNativeAudioConfig({ sample_rate: sr });
                          }}
                          className="studio-input w-full text-xs font-mono"
                        >
                          {[44100, 48000, 96000].map((sr) => (
                            <option key={sr} value={sr}>
                              {sr.toLocaleString()} Hz
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-[11px] font-semibold text-[var(--v-muted)] mb-1">
                          {isTr ? 'Tampon Boyutu (Buffer Size)' : 'Buffer Size'}
                        </label>
                        <select
                          value={nativeBufferFrames}
                          onChange={(e) => {
                            const bf = Number(e.target.value);
                            setNativeBufferFrames(bf);
                            void applyNativeAudioConfig({ buffer_frames: bf });
                          }}
                          className="studio-input w-full text-xs font-mono"
                        >
                          {[64, 128, 256, 512, 1024].map((bf) => (
                            <option key={bf} value={bf}>
                              {bf} samples ({((bf / Math.max(1, nativeSampleRate)) * 1000).toFixed(1)} ms)
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="sm:col-span-2">
                        <label className="block text-[11px] font-semibold text-[var(--v-muted)] mb-1">
                          {isTr ? 'USB MIDI Klavye / Kontrolcü (WinMM)' : 'USB MIDI Keyboard / Controller (WinMM)'}
                        </label>
                        <select
                          value={nativeMidiPort}
                          onChange={(e) => {
                            const port = e.target.value;
                            setNativeMidiPort(port);
                            void applyNativeAudioConfig({ midi_input_port: port ? port : 'none' });
                          }}
                          className="studio-input w-full text-xs"
                        >
                          <option value="">{isTr ? 'Bağlı Değil / Kapat' : 'Disconnected / None'}</option>
                          {nativeMidiInputs.map((m) => (
                            <option key={m.index} value={m.name}>
                              {m.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </>
                ) : (
                  /* Browser-only fallback */
                  <div className="space-y-3 p-4 rounded-xl bg-[var(--v-surface)] border border-[var(--v-border)] text-xs">
                    <div className="font-semibold text-[var(--v-primary-yellow)]">
                      Web Audio Engine ({diag?.sampleRate || 48000} Hz · {diag?.state || 'ready'})
                    </div>
                    {needsMicPerm && (
                      <button onClick={() => void refreshDevices(true)} className="studio-btn">
                        <Mic className="w-3.5 h-3.5" /> Unlock Microphone Device Names
                      </button>
                    )}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] text-[var(--v-muted)] mb-1">Output Device</label>
                        <select
                          value={outputId}
                          onChange={(e) => {
                            setOutputId(e.target.value);
                            void audioEngine.setOutputDevice(e.target.value);
                          }}
                          className="studio-input w-full text-xs"
                        >
                          <option value="">System Default</option>
                          {outputs.map((d) => (
                            <option key={d.deviceId} value={d.deviceId}>
                              {d.label || `Output ${d.deviceId.slice(0, 6)}`}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] text-[var(--v-muted)] mb-1">Microphone Input</label>
                        <select
                          value={inputId}
                          onChange={(e) => {
                            setInputId(e.target.value);
                            audioEngine.setInputDevice(e.target.value);
                          }}
                          className="studio-input w-full text-xs"
                        >
                          <option value="">System Default</option>
                          {inputs.map((d) => (
                            <option key={d.deviceId} value={d.deviceId}>
                              {d.label || `Mic ${d.deviceId.slice(0, 6)}`}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] text-[var(--v-muted)] mb-1">Latency Hint</label>
                        <select
                          value={latencyHint}
                          onChange={(e) => {
                            const h = e.target.value as AudioContextLatencyCategory;
                            setLatencyHint(h);
                            audioEngine.setLatencyHint(h);
                          }}
                          className="studio-input w-full text-xs"
                        >
                          <option value="interactive">Interactive (Low Latency)</option>
                          <option value="balanced">Balanced</option>
                          <option value="playback">Playback (Smooth)</option>
                        </select>
                      </div>
                      <label className="flex items-center gap-2 self-end pb-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={micRawMode}
                          onChange={(e) => {
                            setMicRawMode(e.target.checked);
                            audioEngine.setMicRawMode(e.target.checked);
                          }}
                        />
                        <span>Raw Studio Mic (disable browser AGC)</span>
                      </label>
                    </div>
                  </div>
                )}

                {deviceStatus && (
                  <div className="text-[11px] font-mono text-[var(--v-muted)] flex items-center gap-1.5">
                    <Activity className="w-3.5 h-3.5 text-[var(--v-primary-green)]" />
                    <span>{deviceStatus}</span>
                  </div>
                )}
              </div>
            )}

            {/* 2. WORKSPACE & INTERFACE */}
            {activeTab === 'workspace' && (
              <div className="space-y-5">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-bold text-[var(--v-text)]">
                      {isTr ? 'Modüler Çalışma Alanı & Arayüz' : 'Modular Workspace & Interface'}
                    </h3>
                    <p className="text-xs text-[var(--v-muted)] mt-0.5">
                      {isTr
                        ? 'Yeni başlayanlar için sade, profesyoneller için tam donanımlı — tek tıkla değiştir.'
                        : 'Clean & approachable for beginners, full-power for experienced producers.'}
                    </p>
                  </div>
                  <button
                    onClick={() => {
                      resetWorkspaceLayout();
                      applyUiZoom(1);
                      notify(isTr ? 'Çalışma alanı varsayılana sıfırlandı.' : 'Reset workspace layout to defaults.', 'ui');
                    }}
                    className="studio-btn text-xs"
                  >
                    <RotateCcw className="w-3.5 h-3.5" /> {isTr ? 'Düzeni Sıfırla' : 'Reset Layout'}
                  </button>
                </div>

                {/* Modular Studio Layout Presets (Drag any panel between Left/Right/Bottom, split-stack, or undock!) */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {(Object.keys(LAYOUT_PRESETS) as StudioLayoutPresetId[]).map((pid) => {
                    const p = LAYOUT_PRESETS[pid];
                    const active = activeLayoutPreset === pid;
                    return (
                      <button
                        key={pid}
                        onClick={() => {
                          applyLayoutPreset(pid);
                          notify(`Layout applied: ${p.name}`, 'ui');
                        }}
                        className={`p-3 rounded-xl border text-left transition-all virgo-press ${
                          active
                            ? 'bg-[var(--v-elevated)] border-[var(--v-primary-green)] shadow-sm'
                            : 'bg-[var(--v-surface)] border-[var(--v-border)] hover:border-[var(--v-primary-yellow)]/50'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-xs font-bold text-[var(--v-text)]">{p.name}</span>
                          {active && (
                            <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-[var(--v-bg)] text-[var(--v-primary-green)]">
                              Active
                            </span>
                          )}
                        </div>
                        <p className="text-[10.5px] text-[var(--v-muted)] mt-1 leading-snug">{p.desc}</p>
                      </button>
                    );
                  })}
                </div>

                {/* Customizable Top Strip Modules */}
                <div className="p-4 rounded-xl bg-[var(--v-surface)] border border-[var(--v-border)] space-y-2.5">
                  <div className="text-xs font-bold text-[var(--v-text)]">
                    {isTr ? 'Üst Çubuk Modülleri (Sadece Temel Araçlar)' : 'Clean Top Strip Modules (Essentials)'}
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                    {(
                      [
                        ['sessionControls', isTr ? 'Proje & Kaydet' : 'Session & Save'],
                        ['undoRedo', isTr ? 'Geri / İleri Al' : 'Undo / Redo'],
                        ['tempoTap', isTr ? 'Tempo & Tap BPM' : 'Tempo & Tap BPM'],
                        ['keyScale', isTr ? 'Ton & Gam Seçici' : 'Key & Scale'],
                        ['masterMeters', isTr ? 'Ana Ses & Metre' : 'Master Volume & Meter'],
                        ['exportBtn', isTr ? 'Dışa Aktar' : 'Export'],
                        ['guideBtn', isTr ? 'Rehber (F1)' : 'Guide (F1)'],
                        ['layoutControls', isTr ? 'Düzen & Kilit' : 'Layouts & Lock'],
                      ] as Array<[keyof ToolbarModules, string]>
                    ).map(([key, label]) => (
                      <label
                        key={key}
                        className="flex items-center gap-2 p-2 rounded-lg bg-[var(--v-panel)] border border-[var(--v-border-soft)] cursor-pointer hover:border-[var(--v-primary-green)]/40"
                      >
                        <input
                          type="checkbox"
                          checked={toolbarModules[key]}
                          onChange={() => toggleToolbarModule(key)}
                        />
                        <span className="text-[var(--v-text)]">{label}</span>
                      </label>
                    ))}
                  </div>
                </div>

                {/* Hover Descriptions, Info Cards, Dock Lock, Panels, Zoom & Language */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-4 rounded-xl bg-[var(--v-surface)] border border-[var(--v-border)] text-xs">
                  <label className="flex items-center justify-between gap-2 cursor-pointer">
                    <div>
                      <div className="text-[var(--v-text)] font-medium">
                        {isTr ? 'İkon Üzerinde Kısa Açıklamaları Göster' : 'Show Short Icon Descriptions on Hover'}
                      </div>
                      <div className="text-[10px] text-[var(--v-muted)]">
                        {isTr ? 'Kapatılırsa yalnızca ikon adı ve kısayol görünür.' : 'Turn off to show only Icon Name + Shortcut badge on hover.'}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={showIconDescriptions}
                      onChange={(e) => setShowIconDescriptions(e.target.checked)}
                    />
                  </label>
                  <label className="flex items-center justify-between gap-2 cursor-pointer">
                    <div>
                      <div className="text-[var(--v-text)] font-medium">
                        {isTr ? 'Özellik Rehber Kartlarını Göster' : 'Show Feature Guide Info Cards'}
                      </div>
                      <div className="text-[10px] text-[var(--v-muted)]">
                        {isTr ? 'Gelişmiş sekmelerde tek tıkla rehbere açılan bilgi kartları.' : 'Clickable guide cards inside advanced panels.'}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={showFeatureInfoCards}
                      onChange={(e) => setShowFeatureInfoCards(e.target.checked)}
                    />
                  </label>
                  <label className="flex items-center justify-between gap-2 cursor-pointer">
                    <div>
                      <div className="text-[var(--v-text)] font-medium">
                        {isTr ? 'Açılışta Proje Merkezini (Hub) Göster' : 'Open Project Hub on Launch'}
                      </div>
                      <div className="text-[10px] text-[var(--v-muted)]">
                        {isTr
                          ? 'Virgo Studio açıldığında doğrudan proje galerisi ve şablonlarla başla.'
                          : 'Start on the dedicated Project Hub Home screen when launching Virgo Studio.'}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={openHubOnLaunch}
                      onChange={(e) => setOpenHubOnLaunch(e.target.checked)}
                    />
                  </label>
                  <label className="flex items-center justify-between gap-2 cursor-pointer">
                    <span className="text-[var(--v-text)]">{isTr ? 'Dock Düzenini Kilitle (Alt+L)' : 'Lock Dock Layout (Alt+L)'}</span>
                    <input
                      type="checkbox"
                      checked={layoutLocked}
                      onChange={(e) => setLayoutLocked(e.target.checked)}
                    />
                  </label>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--v-text)]">{isTr ? 'Kapatılan Bilgi Kartlarını Geri Getir' : 'Dismissed Info Cards'}</span>
                    <button
                      onClick={() => {
                        resetDismissedInfoCards();
                        setShowFeatureInfoCards(true);
                        notify('Restored all Feature Guide Info Cards', 'ui');
                      }}
                      className="studio-btn py-0.5 px-2 text-[10.5px]"
                    >
                      Restore All
                    </button>
                  </div>
                  <label className="flex items-center justify-between gap-2 cursor-pointer">
                    <span className="text-[var(--v-text)]">{isTr ? 'Araç Çubuğu Buton İsimlerini Göster' : 'Show Toolbar Button Labels'}</span>
                    <input
                      type="checkbox"
                      checked={showToolbarLabels}
                      onChange={(e) => setShowToolbarLabels(e.target.checked)}
                    />
                  </label>
                  <label className="flex items-center justify-between gap-2 cursor-pointer">
                    <span className="text-[var(--v-text)]">{isTr ? 'Alt Durum & Telemetri Çubuğu' : 'Bottom Status & Telemetry Bar'}</span>
                    <input type="checkbox" checked={showStatusBar} onChange={(e) => setShowStatusBar(e.target.checked)} />
                  </label>
                  <label className="flex items-center justify-between gap-2 cursor-pointer">
                    <span className="text-[var(--v-text)]">{isTr ? 'Kompakt Transport Çubuğu' : 'Compact Transport Bar'}</span>
                    <input
                      type="checkbox"
                      checked={transportCompact}
                      onChange={(e) => setTransportCompact(e.target.checked)}
                    />
                  </label>
                  <label className="flex items-center justify-between gap-2 cursor-pointer">
                    <span className="text-[var(--v-text)]">{isTr ? 'Azaltılmış Hareket (Animasyonları Kıs)' : 'Reduced Motion (Minimal Animations)'}</span>
                    <input
                      type="checkbox"
                      checked={reducedMotion}
                      onChange={(e) => setReducedMotion(e.target.checked)}
                    />
                  </label>

                  <div className="sm:col-span-2 pt-2 border-t border-[var(--v-border-soft)] flex flex-wrap items-center justify-between gap-4">
                    <div className="flex items-center gap-2.5 flex-1 min-w-[220px]">
                      <span className="text-[var(--v-muted)] font-semibold">{isTr ? 'Arayüz Ölçeği:' : 'UI Scale:'}</span>
                      <input
                        type="range"
                        min={0.8}
                        max={1.35}
                        step={0.05}
                        value={uiZoom}
                        onChange={(e) => applyUiZoom(Number(e.target.value))}
                        className="studio-fader flex-1"
                      />
                      <span className="font-mono font-bold text-[var(--v-primary-yellow)] w-11 text-right">
                        {Math.round(uiZoom * 100)}%
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <span className="text-[var(--v-muted)] font-semibold">{isTr ? 'Dil:' : 'Language:'}</span>
                      {(['en', 'tr'] as AppLanguage[]).map((code) => (
                        <button
                          key={code}
                          onClick={() => setLang(code)}
                          className={`px-2.5 py-1 rounded-md text-xs font-mono font-bold border transition-all ${
                            lang === code
                              ? 'bg-[var(--v-elevated)] border-[var(--v-primary-green)] text-[var(--v-primary-yellow)]'
                              : 'border-[var(--v-border)] text-[var(--v-muted)] hover:text-[var(--v-text)]'
                          }`}
                        >
                          {code.toUpperCase()}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* 3. WORKFLOW & RECORDING */}
            {activeTab === 'workflow' && (
              <div className="space-y-4 text-xs">
                <div>
                  <h3 className="text-sm font-bold text-[var(--v-text)]">
                    {isTr ? 'Kayıt, Otomatik Kaydetme & Varsayılanlar' : 'Recording, Autosave & Session Defaults'}
                  </h3>
                  <p className="text-xs text-[var(--v-muted)] mt-0.5">
                    {isTr
                      ? 'Kayıt geri sayımı, otomatik gürültü temizleme ve yeni proje şablonları'
                      : 'Count-in timing, mic cleanup, media keys, new session defaults & mastering targets'}
                  </p>
                </div>

                <div className="p-4 rounded-xl bg-[var(--v-surface)] border border-[var(--v-border)] space-y-3">
                  <div className="font-bold text-[var(--v-primary-yellow)]">{isTr ? 'Kayıt & Çalışma' : 'Recording & Safety'}</div>

                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="font-semibold text-[var(--v-text)]">{isTr ? 'Kayıt Geri Sayımı (Count-In)' : 'Recording Count-In Bars'}</div>
                      <div className="text-[11px] text-[var(--v-muted)]">
                        {isTr ? 'Kayıt başlamadan önce kaç ölçü metronom sayılacağı' : 'Metronome bars before recording starts (updates active project immediately)'}
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      {[0, 1, 2].map((b) => (
                        <button
                          key={b}
                          onClick={() => {
                            setCountInBars(b);
                            try {
                              localStorage.setItem('virgo_rec_count_in_bars', String(b));
                            } catch {
                              // ignore
                            }
                            void updateTransport({ count_in_bars: b });
                            notify(b === 0 ? 'Count-in disabled' : `Count-in set to ${b} bar(s)`, 'ui');
                          }}
                          className={`px-2.5 py-1 rounded-md font-mono font-bold border transition-all ${
                            countInBars === b
                              ? 'bg-[var(--v-elevated)] border-[var(--v-primary-green)] text-[var(--v-primary-yellow)]'
                              : 'border-[var(--v-border)] text-[var(--v-muted)] hover:text-[var(--v-text)]'
                          }`}
                        >
                          {b === 0 ? 'Off' : `${b} Bar${b > 1 ? 's' : ''}`}
                        </button>
                      ))}
                    </div>
                  </div>

                  <label className="flex items-center justify-between gap-3 pt-2 border-t border-[var(--v-border-soft)] cursor-pointer">
                    <div>
                      <div className="font-semibold text-[var(--v-text)]">{isTr ? 'Mikrofon Kayıtlarını Otomatik Temizle' : 'Auto-Denoise Mic Takes'}</div>
                      <div className="text-[11px] text-[var(--v-muted)]">
                        {isTr ? 'Yeni kaydedilen vokallere yumuşak gürültü kapısı/filtre uygular' : 'Applies gentle background noise cleanup to newly recorded vocals'}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={micNoiseCancel}
                      onChange={(e) => setMicNoiseCancel(e.target.checked)}
                    />
                  </label>

                  <label className="flex items-center justify-between gap-3 pt-2 border-t border-[var(--v-border-soft)] cursor-pointer">
                    <div>
                      <div className="font-semibold text-[var(--v-text)]">{isTr ? 'Otomatik Kaydetme' : 'Auto-Save Sessions'}</div>
                      <div className="text-[11px] text-[var(--v-muted)]">
                        {isTr ? 'Değişiklikleri arka planda diske güvenle kaydeder' : 'Periodically saves project changes to disk so nothing is lost'}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={autosaveEnabled}
                      onChange={(e) => setAutosaveEnabled(e.target.checked)}
                    />
                  </label>

                  <label className="flex items-center justify-between gap-3 pt-2 border-t border-[var(--v-border-soft)] cursor-pointer">
                    <div>
                      <div className="font-semibold text-[var(--v-text)]">{isTr ? 'Klavye Medya Tuşları' : 'Hardware Media Keys (Play / Stop)'}</div>
                      <div className="text-[11px] text-[var(--v-muted)]">
                        {isTr ? 'Klavyedeki fiziksel Play/Pause ve Stop tuşlarını dinle' : 'Allow keyboard Play/Pause and Stop media buttons to control transport'}
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={mediaKeysEnabled}
                      onChange={(e) => {
                        setMediaKeysEnabled(e.target.checked);
                        try {
                          localStorage.setItem('virgo_media_keys_enabled', e.target.checked ? 'on' : 'off');
                        } catch {
                          // ignore
                        }
                      }}
                    />
                  </label>
                </div>

                {/* New Session & Export Defaults */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="p-4 rounded-xl bg-[var(--v-surface)] border border-[var(--v-border)] space-y-2.5">
                    <div className="font-bold text-[var(--v-primary-green)]">{isTr ? 'Yeni Proje Varsayılanları' : 'New Session Defaults'}</div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[10.5px] text-[var(--v-muted)] mb-1">BPM</label>
                        <input
                          type="number"
                          min={40}
                          max={240}
                          value={defaultBpm}
                          onChange={(e) => {
                            const v = Math.max(40, Math.min(240, Number(e.target.value) || 120));
                            setDefaultBpm(v);
                            localStorage.setItem('virgo_default_bpm', String(v));
                          }}
                          className="studio-input w-full font-mono text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-[10.5px] text-[var(--v-muted)] mb-1">{isTr ? 'Ton' : 'Key'}</label>
                        <select
                          value={defaultKey}
                          onChange={(e) => {
                            setDefaultKey(e.target.value);
                            localStorage.setItem('virgo_default_key', e.target.value);
                          }}
                          className="studio-input w-full font-mono text-xs"
                        >
                          {NOTE_NAMES.map((k) => (
                            <option key={k} value={k}>
                              {k}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="col-span-2">
                        <label className="block text-[10.5px] text-[var(--v-muted)] mb-1">{isTr ? 'Gam' : 'Scale'}</label>
                        <select
                          value={defaultScale}
                          onChange={(e) => {
                            setDefaultScale(e.target.value);
                            localStorage.setItem('virgo_default_scale', e.target.value);
                          }}
                          className="studio-input w-full text-xs"
                        >
                          {Object.entries(SCALE_LABELS).map(([k, lbl]) => (
                            <option key={k} value={k}>
                              {lbl}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                    <label className="flex items-center gap-2 pt-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={defaultBlankCanvas}
                        onChange={(e) => {
                          setDefaultBlankCanvas(e.target.checked);
                          localStorage.setItem('virgo_default_blank_canvas', e.target.checked ? 'on' : 'off');
                        }}
                      />
                      <span className="text-[var(--v-text)]">{isTr ? 'Boş kanvasla başla' : 'Start new projects as blank canvas'}</span>
                    </label>
                  </div>

                  <div className="p-4 rounded-xl bg-[var(--v-surface)] border border-[var(--v-border)] space-y-2.5">
                    <div className="font-bold text-[var(--v-primary-yellow)]">{isTr ? 'Varsayılan Dışa Aktarım' : 'Default Mastering Export'}</div>
                    <div>
                      <label className="block text-[10.5px] text-[var(--v-muted)] mb-1">{isTr ? 'Format' : 'Audio Format'}</label>
                      <select
                        value={exportFmt}
                        onChange={(e) => {
                          const v = e.target.value as 'wav' | 'flac' | 'mp3';
                          setExportFmt(v);
                          localStorage.setItem('virgo_exp_fmt', v);
                        }}
                        className="studio-input w-full text-xs font-mono"
                      >
                        <option value="wav">24-bit WAV (Studio Master)</option>
                        <option value="flac">FLAC (Lossless)</option>
                        <option value="mp3">MP3 320 kbps</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[10.5px] text-[var(--v-muted)] mb-1">{isTr ? 'Hedef Ses Yüksekliği (LUFS)' : 'Target Loudness (LUFS)'}</label>
                      <select
                        value={exportLufs}
                        onChange={(e) => {
                          setExportLufs(e.target.value);
                          localStorage.setItem('virgo_exp_lufs', e.target.value);
                        }}
                        className="studio-input w-full text-xs font-mono"
                      >
                        <option value="-14">-14 LUFS (Spotify / YouTube)</option>
                        <option value="-10.6">-10.6 LUFS (Loud Pop / Club)</option>
                        <option value="-9">-9 LUFS (Aggressive EDM)</option>
                        <option value="-23">-23 LUFS (Broadcast EBU R128)</option>
                        <option value="raw">Raw Un-normalized</option>
                      </select>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* 4. KEYBINDS */}
            {activeTab === 'keybinds' && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-[var(--v-text)]">{isTr ? 'Klavye Kısayolları' : 'Keyboard Shortcuts'}</h3>
                    <p className="text-xs text-[var(--v-muted)] mt-0.5">
                      {isTr ? 'Değiştirmek için herhangi bir kısayola tıkla ve yeni tuşlara bas.' : 'Click any shortcut pill and press your preferred key combo.'}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-[var(--v-muted)] absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        value={keybindQuery}
                        onChange={(e) => setKeybindQuery(e.target.value)}
                        placeholder={isTr ? 'Kısayol ara...' : 'Search shortcuts...'}
                        className="studio-input pl-8 py-1 text-xs w-44"
                      />
                    </div>
                    <button
                      onClick={() => {
                        const defs = resetKeybinds();
                        setKeybinds(defs);
                        notify('Reset all keyboard shortcuts to defaults.', 'ui');
                      }}
                      className="studio-btn text-xs"
                    >
                      <RotateCcw className="w-3.5 h-3.5" /> {isTr ? 'Sıfırla' : 'Reset'}
                    </button>
                  </div>
                </div>

                {KEYBIND_CATEGORIES.map((cat) => {
                  const q = keybindQuery.trim().toLowerCase();
                  const items = KEYBIND_DEFS.filter(
                    (d) =>
                      d.category === cat &&
                      (!q || d.label.toLowerCase().includes(q) || (keybinds[d.id] || '').toLowerCase().includes(q))
                  );
                  if (items.length === 0) return null;
                  const defaults = getDefaultKeybinds();
                  return (
                    <div key={cat} className="space-y-1.5">
                      <div className="text-[10.5px] font-mono uppercase tracking-wider text-[var(--v-primary-yellow)] font-bold">
                        {cat}
                      </div>
                      <div className="rounded-xl border border-[var(--v-border)] bg-[var(--v-surface)] divide-y divide-[var(--v-border-soft)]">
                        {items.map((def) => {
                          const isRec = recordingAction === def.id;
                          const combo = keybinds[def.id] || defaults[def.id];
                          const hasConflict = Boolean(combo && (comboCounts[combo] || 0) > 1);
                          return (
                            <div key={def.id} className="px-3.5 py-2 flex items-center justify-between gap-3 text-xs">
                              <div className="flex items-center gap-2 min-w-0">
                                <span className="text-[var(--v-text)] truncate">{def.label}</span>
                                {hasConflict && (
                                  <span className="text-[9.5px] font-mono px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-400/40">
                                    Conflict
                                  </span>
                                )}
                              </div>
                              <button
                                onClick={() => setRecordingAction(isRec ? null : def.id)}
                                className={`px-2.5 py-1 rounded-md font-mono text-[11px] font-semibold border transition-all min-w-[96px] text-center ${
                                  isRec
                                    ? 'bg-emerald-500/20 border-[var(--v-primary-green)] text-[var(--v-primary-green)] animate-pulse'
                                    : 'bg-[var(--v-panel)] border-[var(--v-border)] text-[var(--v-text)] hover:border-[var(--v-primary-yellow)]'
                                }`}
                              >
                                {isRec ? 'Press keys…' : formatCombo(combo)}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* 5. APPEARANCE */}
            {activeTab === 'appearance' && (
              <div className="space-y-4">
                <div>
                  <h3 className="text-sm font-bold text-[var(--v-text)]">{isTr ? 'Stüdyo Temaları' : 'Studio Themes'}</h3>
                  <p className="text-xs text-[var(--v-muted)] mt-0.5">
                    {isTr
                      ? 'Her tema yüksek kontrastlı erişilebilirlik ve keskin ses grafikleri için kalibre edildi.'
                      : 'Every theme is calibrated for sharp readability, balanced contrast, and long mixing sessions.'}
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {THEMES.map((item) => {
                    const active = theme === item.id;
                    return (
                      <button
                        key={item.id}
                        onClick={() => {
                          setTheme(item.id);
                          notify(`Theme: ${item.name}`, 'ui');
                        }}
                        className={`p-3.5 rounded-xl border text-left transition-all virgo-press ${
                          active
                            ? 'bg-[var(--v-elevated)] border-[var(--v-primary-green)] shadow-md'
                            : 'bg-[var(--v-surface)] border-[var(--v-border)] hover:border-[var(--v-primary-yellow)]/50'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-[var(--v-text)]">{item.name}</span>
                          {active && (
                            <span className="w-5 h-5 rounded-full bg-[var(--v-primary-green)] text-black flex items-center justify-center shrink-0">
                              <Check className="w-3.5 h-3.5" />
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-[var(--v-muted)] mt-1 leading-relaxed">{item.subtitle}</p>
                        <div className="flex items-center gap-1.5 mt-3">
                          {item.swatches.map((hex, i) => (
                            <span
                              key={i}
                              className="h-4 flex-1 rounded border border-white/15"
                              style={{ backgroundColor: hex }}
                            />
                          ))}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 6. DIAGNOSTICS & LOGS */}
            {activeTab === 'diagnostics' && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-[var(--v-text)] flex items-center gap-2">
                      <Terminal className="w-4 h-4 text-[var(--v-primary-green)]" />
                      <span>{isTr ? 'Tanı, Hata & Çökme Günlükleri' : 'Diagnostics, Crash & Bug Logs'}</span>
                    </h3>
                    <p className="text-xs text-[var(--v-muted)] mt-0.5">
                      {isTr
                        ? 'Otomatik dönen disk günlükleri ve temizlenmiş (API anahtarsız) hata raporu paketi'
                        : 'Rolling disk logs, Rust panic crash reports & 1-click sanitized bug report bundles (secrets redacted)'}
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5 flex-wrap">
                    <button
                      onClick={() => void handleExportBugReport(true)}
                      disabled={exportingBundle}
                      className="studio-btn-primary py-1.5 px-3 text-xs virgo-press"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      <span>{isTr ? 'Hata Raporu Kopyala' : 'Copy Bug Report'}</span>
                    </button>
                    <button
                      onClick={() => void handleExportBugReport(false)}
                      disabled={exportingBundle}
                      className="studio-btn py-1.5 px-2.5 text-xs"
                    >
                      <Download className="w-3.5 h-3.5 text-[var(--v-primary-yellow)]" />
                      <span>{isTr ? 'Paket Dışa Aktar' : 'Export Bundle'}</span>
                    </button>
                    {logsData?.logs_dir && isDesktop && (
                      <button
                        onClick={() => void virgoBridge.openExportsFolder(logsData.logs_dir)}
                        className="studio-btn py-1.5 px-2.5 text-xs"
                      >
                        <FolderOpen className="w-3.5 h-3.5 text-sky-400" />
                        <span>{isTr ? 'Klasörü Aç' : 'Open Folder'}</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Crash Reports Summary */}
                {logsData && logsData.crash_reports.length > 0 && (
                  <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/40 space-y-2">
                    <div className="text-xs font-bold text-rose-300 flex items-center gap-1.5">
                      <FileWarning className="w-4 h-4" />
                      <span>
                        {logsData.crash_reports.length}{' '}
                        {isTr ? 'Çökme Raporu Bulundu' : 'Crash Report(s) Recorded on Disk'}
                      </span>
                    </div>
                    <div className="space-y-1">
                      {logsData.crash_reports.slice(0, 5).map((cr) => (
                        <div
                          key={cr.path}
                          className="flex items-center justify-between text-[11px] font-mono bg-black/20 px-2.5 py-1.5 rounded-lg"
                        >
                          <span className="text-rose-200 truncate">{cr.filename}</span>
                          <span className="text-[var(--v-muted)] shrink-0 ml-2">
                            {(cr.bytes / 1024).toFixed(1)} KB
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Log Filter Bar */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1 bg-[var(--v-surface)] p-0.5 rounded-lg border border-[var(--v-border)]">
                    {(['ALL', 'INFO', 'WARN', 'ERROR', 'CRASH'] as const).map((lvl) => (
                      <button
                        key={lvl}
                        onClick={() => setLogLevelFilter(lvl)}
                        className={`px-2 py-1 rounded text-[10.5px] font-mono font-bold transition-colors ${
                          logLevelFilter === lvl
                            ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)]'
                            : 'text-[var(--v-muted)] hover:text-[var(--v-text)]'
                        }`}
                      >
                        {lvl}
                      </button>
                    ))}
                  </div>

                  <div className="flex items-center gap-1.5">
                    <div className="relative">
                      <Search className="w-3 h-3 text-[var(--v-muted)] absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        value={logSearch}
                        onChange={(e) => setLogSearch(e.target.value)}
                        placeholder={isTr ? 'Günlükte ara...' : 'Filter messages...'}
                        className="studio-input pl-7 py-1 text-[11px] w-44"
                      />
                    </div>
                    <button
                      onClick={() => {
                        virgoLog.info('diagnostics', 'Manual diagnostic test log written from Settings.');
                        window.setTimeout(() => void refreshLogs(), 120);
                      }}
                      className="studio-btn py-1 px-2 text-[11px]"
                      title="Write a test entry to verify disk logging"
                    >
                      <Sparkles className="w-3 h-3 text-[var(--v-primary-green)]" /> Test Log
                    </button>
                    <button
                      onClick={() => void refreshLogs()}
                      className="studio-btn py-1 px-2 text-[11px]"
                      title="Refresh logs"
                    >
                      <RefreshCw className={`w-3 h-3 ${logsLoading ? 'animate-spin' : ''}`} />
                    </button>
                    <button
                      onClick={async () => {
                        await virgoBridge.logsClear();
                        void refreshLogs();
                        notify('Cleared log buffer.', 'ui');
                      }}
                      className="studio-btn py-1 px-2 text-[11px] hover:text-rose-400"
                      title="Clear log file"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                {/* Live Monospace Log Console */}
                <div className="rounded-xl border border-[var(--v-border)] bg-[var(--v-canvas)] overflow-hidden flex flex-col h-72">
                  <div className="px-3 py-1.5 border-b border-[var(--v-border)] bg-[var(--v-surface)] flex items-center justify-between text-[10px] font-mono text-[var(--v-muted)]">
                    <span className="truncate">{logsData?.log_file || 'logs/virgo-studio.log'}</span>
                    <span className="shrink-0 ml-2">{filteredLogEntries.length} entries</span>
                  </div>
                  <div className="flex-1 overflow-y-auto p-2.5 space-y-1 font-mono text-[11px]">
                    {filteredLogEntries.length === 0 ? (
                      <div className="h-full flex items-center justify-center text-[var(--v-muted)] text-xs">
                        {logsLoading ? 'Loading logs…' : isTr ? 'Bu filtre için kayıt yok.' : 'No log entries matching this filter.'}
                      </div>
                    ) : (
                      filteredLogEntries.map((entry, idx) => {
                        const lvlColor =
                          entry.level === 'CRASH' || entry.level === 'ERROR'
                            ? 'text-rose-400'
                            : entry.level === 'WARN'
                            ? 'text-amber-400'
                            : 'text-[var(--v-primary-green)]';
                        return (
                          <div
                            key={`${entry.ts}-${idx}`}
                            className="flex items-start gap-2 px-2 py-1 rounded hover:bg-[var(--v-surface)]/70 leading-snug"
                          >
                            <span className="text-[var(--v-muted)] shrink-0 text-[10px]">
                              {entry.ts}
                            </span>
                            <span className={`font-bold shrink-0 w-11 text-[10px] ${lvlColor}`}>{entry.level}</span>
                            <span className="text-sky-400 shrink-0 text-[10px]">[{entry.target}]</span>
                            <span className="text-[var(--v-text)] break-words flex-1">{entry.message}</span>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* 7. ABOUT & UPDATES */}
            {activeTab === 'about' && (
              <div className="space-y-4">
                <div className="p-5 rounded-xl bg-[var(--v-surface)] border border-[var(--v-border)] flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <div className="text-base font-bold text-[var(--v-text)]">Virgo Studio</div>
                    <div className="text-xs font-mono text-[var(--v-primary-green)] mt-0.5">
                      Version {appVersion} · Pure-Rust WASAPI & Tauri v2 Desktop DAW
                    </div>
                    <p className="text-xs text-[var(--v-muted)] mt-2 max-w-lg leading-relaxed">
                      {isTr
                        ? 'Yerel öncelikli, sıfır gecikmeli Rust ses motoru, CLAP/VST3 eklenti desteği, DiffSinger ONNX vokal sentezi ve canlı MCP AI iş birliği ile modern müzik prodüksiyon stüdyosu.'
                        : 'Local-first music production studio powered by a Pure-Rust WASAPI audio engine, isolated CLAP/VST3 plugin hosting, DiffSinger ONNX vocal synthesis, and live MCP AI collaboration.'}
                    </p>
                  </div>

                  <div className="flex flex-col gap-2">
                    <button
                      onClick={() => void runUpdateCheck()}
                      disabled={updateCheck.checking}
                      className="studio-btn-primary py-1.5 px-3 text-xs virgo-press"
                    >
                      <ArrowUpCircle className="w-3.5 h-3.5" />
                      <span>
                        {updateCheck.checking
                          ? isTr
                            ? 'Kontrol ediliyor...'
                            : 'Checking...'
                          : isTr
                          ? 'Güncellemeleri Denetle'
                          : 'Check for Updates'}
                      </span>
                    </button>
                    <button
                      onClick={() => {
                        setShowSettingsModal(false);
                        setShowChangelogModal(true);
                      }}
                      className="studio-btn py-1.5 px-3 text-xs"
                    >
                      <Sparkles className="w-3.5 h-3.5 text-[var(--v-primary-yellow)]" />
                      <span>{isTr ? 'Güncelleme Günlüğü' : "What's New (Changelog)"}</span>
                    </button>
                  </div>
                </div>

                {(updateCheck.latestVersion || updateCheck.error) && (
                  <div
                    className={`p-3.5 rounded-xl border text-xs flex items-center justify-between gap-3 ${
                      updateCheck.error
                        ? 'bg-rose-500/10 border-rose-500/40 text-rose-300'
                        : updateCheck.updateAvailable
                        ? 'bg-emerald-500/15 border-emerald-400/50 text-emerald-200'
                        : 'bg-[var(--v-surface)] border-[var(--v-border)] text-[var(--v-text)]'
                    }`}
                  >
                    <div>
                      {updateCheck.error
                        ? updateCheck.error
                        : updateCheck.updateAvailable
                        ? `New version v${updateCheck.latestVersion} is available!`
                        : `You're up to date on Virgo Studio v${appVersion}.`}
                    </div>
                    {updateCheck.updateAvailable && (
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          onClick={() => void runSignedUpdateInstall()}
                          disabled={updateCheck.installing}
                          className="studio-btn-primary py-1 px-2.5 text-xs"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${updateCheck.installing ? 'animate-spin' : ''}`} />
                          {updateCheck.installing ? 'Installing...' : 'Install Update'}
                        </button>
                        <button
                          onClick={() =>
                            void virgoBridge.openUrl(
                              updateCheck.releaseUrl || 'https://github.com/aikayaest/Project-Virgo-Studio/releases/latest'
                            )
                          }
                          className="studio-btn py-1 px-2.5 text-xs"
                        >
                          <ExternalLink className="w-3.5 h-3.5" /> Release Notes
                        </button>
                      </div>
                    )}
                  </div>
                )}

                <div className="p-4 rounded-xl bg-[var(--v-surface)] border border-[var(--v-border)] grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-mono">
                  <div>
                    <div className="text-[10px] text-[var(--v-muted)]">AUDIO CORE</div>
                    <div className="text-[var(--v-text)] font-bold mt-0.5">Rust + cpal/WASAPI</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-[var(--v-muted)]">PLUGIN HOST</div>
                    <div className="text-[var(--v-text)] font-bold mt-0.5">Out-of-proc CLAP/VST3</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-[var(--v-muted)]">VOCALS</div>
                    <div className="text-[var(--v-text)] font-bold mt-0.5">DiffSinger ONNX</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-[var(--v-muted)]">MCP BRIDGE</div>
                    <div className="text-[var(--v-text)] font-bold mt-0.5">Pure-Rust Pipe</div>
                  </div>
                </div>
              </div>
            )}
          </main>
        </div>
      </div>
    </div>
  );
};
