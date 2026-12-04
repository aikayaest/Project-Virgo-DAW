import React, { useEffect, useState } from 'react';
import {
  ArrowUpCircle,
  Check,
  Headphones,
  Info,
  Keyboard,
  Mic,
  Palette,
  RefreshCw,
  RotateCcw,
  Settings,
  Sliders,
  Sparkles,
  Volume2,
  X,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useDawStore, VirgoThemeId } from '../store/useDawStore';
import {
  NativeAudioDeviceInfo,
  NativeAudioStatus,
  NativeMidiPortInfo,
  virgoBridge,
} from '../ipc/virgoBridge';
import { usePlaybackStore } from '../store/usePlaybackStore';
import { audioEngine } from '../audio/AudioEngine';
import { NOTE_NAMES, SCALE_LABELS } from '../audio/musicTheory';
import { AppLanguage, useI18n } from '../data/i18n';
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

type SettingsTab = 'audio' | 'general' | 'keybinds' | 'appearance' | 'about';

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
    name: 'Alabaster Light (Monochrome White)',
    subtitle: 'Clean daylight white & soft gray surfaces with crisp charcoal contrast. Clip colors remain customizable.',
    swatches: ['#ffffff', '#f5f6f8', '#cbd2de', '#525b6a', '#111827'],
  },
  {
    id: 'studio-gray',
    name: 'Carbon Gray (Monochrome Gray)',
    subtitle: 'Balanced neutral mid-dark studio gray with zero color tint. Clip colors remain customizable.',
    swatches: ['#1e1f22', '#26282c', '#3b3f46', '#a1a7b3', '#ffffff'],
  },
  {
    id: 'pitch-black',
    name: 'Pitch Black (Monochrome OLED)',
    subtitle: 'Pure OLED black surfaces with crisp silver-white accents. Clip colors remain customizable.',
    swatches: ['#000000', '#080808', '#1c1c1c', '#8f8f8f', '#ffffff'],
  },
];

export const ThemeSettingsModal: React.FC = () => {
  const {
    showSettingsModal,
    setShowSettingsModal,
    theme,
    setTheme,
    notify,
  } = useDawStore(
    useShallow((s) => ({
      showSettingsModal: s.showSettingsModal,
      setShowSettingsModal: s.setShowSettingsModal,
      theme: s.theme,
      setTheme: s.setTheme,
      notify: s.notify,
    }))
  );
  const { lang, setLang, t } = useI18n();

  const [activeTab, setActiveTab] = useState<SettingsTab>('audio');
  const [outputs, setOutputs] = useState<MediaDeviceInfo[]>([]);
  const [inputs, setInputs] = useState<MediaDeviceInfo[]>([]);
  const [outputId, setOutputId] = useState<string>(() => audioEngine.getAudioPreferences().outputDeviceId);
  const [inputId, setInputId] = useState<string>(() => audioEngine.getAudioPreferences().inputDeviceId);
  const [latencyHint, setLatencyHint] = useState<AudioContextLatencyCategory>(
    () => audioEngine.getAudioPreferences().latencyHint
  );
  const [micRawMode, setMicRawMode] = useState<boolean>(() => audioEngine.getAudioPreferences().micRawMode);
  const [deviceStatus, setDeviceStatus] = useState<string>('');
  const [needsMicPerm, setNeedsMicPerm] = useState<boolean>(false);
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
  const [appVersion, setAppVersion] = useState<string>('2.0.0-alpha.3');
  const liveUnderruns = usePlaybackStore((s) => s.underruns);
  const liveCpuPct = usePlaybackStore((s) => s.meters.cpuLoadPct);
  const [updateCheck, setUpdateCheck] = useState<{
    checking: boolean;
    latestVersion?: string;
    updateAvailable?: boolean;
    error?: string | null;
  }>({ checking: false });

  // Customizable Keybinds state
  const [keybinds, setKeybinds] = useState<KeybindMap>(() => loadKeybinds());
  const [recordingAction, setRecordingAction] = useState<KeybindActionId | null>(null);
  const [keybindQuery, setKeybindQuery] = useState<string>('');

  // Pro Studio General Preferences (Settings-only — no duplicate toolbar toggles)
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
  const [autoSave, setAutoSave] = useState<boolean>(() => useDawStore.getState().autosaveEnabled);

  const refreshDevices = async (requestPermission = false) => {
    if (virgoBridge.isDesktop()) {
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
          `Native WASAPI: ${nat.outputs.length} output(s), ${nat.inputs.length} input(s), ${nat.midi_inputs.length} MIDI port(s).`
        );
      } catch {
        // fallback to browser enumeration below
      }
    }
    if (!navigator.mediaDevices?.enumerateDevices) {
      return;
    }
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
      const missingLabels = [...outs, ...ins].some((d) => !d.label);
      setNeedsMicPerm(missingLabels);
      if (!virgoBridge.isDesktop()) {
        setDeviceStatus(`Found ${outs.length} output(s) and ${ins.length} microphone(s).`);
      }
    } catch (err: any) {
      if (!virgoBridge.isDesktop()) {
        setDeviceStatus(err?.message || 'Could not enumerate audio devices.');
      }
    }
  };

  const applyNativeAudioConfig = async (patch: {
    driver_mode?: 'wasapi_shared' | 'wasapi_exclusive';
    output_device_id?: string | null;
    input_device_id?: string | null;
    midi_input_port?: string | null;
    sample_rate?: number;
    buffer_frames?: number;
  }) => {
    if (!virgoBridge.isDesktop()) return;
    try {
      const nextStatus = await virgoBridge.audioConfigure({
        driver_mode: patch.driver_mode ?? driverMode,
        output_device_id: patch.output_device_id !== undefined ? patch.output_device_id : (nativeOutputId || null),
        input_device_id: patch.input_device_id !== undefined ? patch.input_device_id : (nativeInputId || null),
        midi_input_port: patch.midi_input_port !== undefined ? patch.midi_input_port : (nativeMidiPort || null),
        sample_rate: patch.sample_rate ?? nativeSampleRate,
        buffer_frames: patch.buffer_frames ?? nativeBufferFrames,
      });
      setNativeStatus(nextStatus);
      setDriverMode(nextStatus.driver_mode);
      setNativeSampleRate(nextStatus.sample_rate);
      setNativeBufferFrames(nextStatus.buffer_frames);
      setDeviceStatus(`Applied ${nextStatus.backend_label} (${nextStatus.sample_rate} Hz / ${nextStatus.buffer_frames} samples).`);
      notify(`Audio engine updated: ${nextStatus.backend_label}`, 'ui');
    } catch (err: any) {
      setDeviceStatus(`Audio engine config failed: ${err?.message || err}`);
      notify(`Audio engine config failed: ${err?.message || err}`, 'error');
    }
  };

  const runUpdateCheck = async () => {
    if (!virgoBridge.isDesktop()) {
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
        updateAvailable: Boolean(res?.updateAvailable),
        error: res?.error || null,
      });
    } catch (err: any) {
      setUpdateCheck({ checking: false, error: err?.message || 'Update check failed.' });
    }
  };

  useEffect(() => {
    if (!showSettingsModal) {
      setRecordingAction(null);
      return;
    }
    setKeybinds(loadKeybinds());
    setAutoSave(useDawStore.getState().autosaveEnabled);
    void refreshDevices(false);
    virgoBridge.getAppVersion().then((v: string) => {
      if (v) setAppVersion(v);
    }).catch(() => {});
    const onChange = () => void refreshDevices(false);
    navigator.mediaDevices?.addEventListener?.('devicechange', onChange);
    return () => {
      navigator.mediaDevices?.removeEventListener?.('devicechange', onChange);
    };
  }, [showSettingsModal]);

  // Listen for next key combination while rebinding a shortcut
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

  if (!showSettingsModal) return null;

  const diag = audioEngine.getAudioDiagnostics();

  const handleOutputChange = async (id: string) => {
    setOutputId(id);
    const res = await audioEngine.setOutputDevice(id);
    if (res.ok) {
      setDeviceStatus('Switched audio output device live.');
      notify('Audio output device updated', 'ui');
    } else if (res.error) {
      setDeviceStatus(res.error);
    }
  };

  const handleInputChange = (id: string) => {
    setInputId(id);
    audioEngine.setInputDevice(id);
    setDeviceStatus('Saved microphone input device for recording.');
    notify('Microphone input device updated', 'ui');
  };

  const handleLatencyChange = (hint: AudioContextLatencyCategory) => {
    setLatencyHint(hint);
    audioEngine.setLatencyHint(hint);
    setDeviceStatus('Latency preference saved (takes full effect on next audio engine restart).');
  };

  const handleMicRawToggle = (raw: boolean) => {
    setMicRawMode(raw);
    audioEngine.setMicRawMode(raw);
  };

  const handleZoomChange = (val: number) => {
    const clamped = Math.max(0.8, Math.min(1.35, Number(val.toFixed(2))));
    setUiZoom(clamped);
    try {
      localStorage.setItem('virgo_ui_zoom', String(clamped));
    } catch {
      // ignore
    }
    void virgoBridge.setZoomFactor(clamped);
  };

  const savePref = (key: string, val: string) => {
    try {
      localStorage.setItem(key, val);
    } catch {
      // ignore
    }
  };

  const toggleMediaKeys = (next: boolean) => {
    setMediaKeysEnabled(next);
    savePref('virgo_media_keys_enabled', next ? 'on' : 'off');
  };

  const toggleAutoSave = (next: boolean) => {
    setAutoSave(next);
    void useDawStore.getState().setAutosaveEnabled(next);
  };

  const tabs: Array<{ id: SettingsTab; label: string; icon: React.ReactNode }> = [
    { id: 'audio', label: t('settings_tab_audio'), icon: <Headphones className="w-3.5 h-3.5" /> },
    { id: 'general', label: t('settings_tab_general'), icon: <Sliders className="w-3.5 h-3.5" /> },
    { id: 'keybinds', label: t('settings_tab_keybinds'), icon: <Keyboard className="w-3.5 h-3.5" /> },
    { id: 'appearance', label: t('settings_tab_appearance'), icon: <Palette className="w-3.5 h-3.5" /> },
    { id: 'about', label: t('settings_tab_about'), icon: <Info className="w-3.5 h-3.5" /> },
  ];

  const defaultKeybinds = getDefaultKeybinds();
  const comboCounts = Object.values(keybinds).reduce<Record<string, number>>((acc, c) => {
    const k = c.toLowerCase();
    acc[k] = (acc[k] || 0) + 1;
    return acc;
  }, {});

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={() => setShowSettingsModal(false)}
    >
      <div
        className="virgo-panel border border-[var(--v-border)] rounded-lg w-full max-w-3xl max-h-[88vh] flex flex-col overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="virgo-accent-bar shrink-0" />

        {/* Modal Header */}
        <div className="px-4 py-3 border-b border-[var(--v-border)] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <Settings className="w-4 h-4 text-[var(--v-primary-yellow)]" />
            <h2 className="text-sm font-semibold text-white">Virgo Studio · Studio Settings</h2>
          </div>
          <button
            onClick={() => setShowSettingsModal(false)}
            className="text-[var(--v-muted)] hover:text-white transition-colors"
            title="Close Settings"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tab Strip */}
        <div className="px-4 pt-2 border-b border-[var(--v-border)] flex items-center gap-1 overflow-x-auto shrink-0 bg-black/20">
          {tabs.map((t) => {
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                onClick={() => setActiveTab(t.id)}
                className={`px-3 py-2 text-xs font-medium flex items-center gap-1.5 border-b-2 transition-colors whitespace-nowrap ${
                  active
                    ? 'border-[var(--v-primary-green)] text-[var(--v-primary-yellow)] bg-[var(--v-elevated)]/60 rounded-t'
                    : 'border-transparent text-[var(--v-muted)] hover:text-white'
                }`}
              >
                <span className={active ? 'text-[var(--v-primary-green)]' : ''}>{t.icon}</span>
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        {/* Scrollable Tab Body */}
        <div className="p-4 overflow-y-auto flex-1 space-y-5 text-xs">
          {/* TAB 1: AUDIO & DEVICES */}
          {activeTab === 'audio' && (
            <>
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <div className="text-[11px] font-mono uppercase tracking-wider text-[var(--v-primary-green)]">
                    Audio Hardware &amp; Routing
                  </div>
                  <p className="text-[11px] text-[var(--v-muted)] mt-0.5">
                    Pick your headphones, studio monitors, or microphone directly inside Virgo Studio.
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  {needsMicPerm && (
                    <button
                      onClick={() => void refreshDevices(true)}
                      className="studio-btn border-[var(--v-primary-yellow)]/60 text-[var(--v-primary-yellow)]"
                    >
                      <Mic className="w-3.5 h-3.5" /> Show Device Names
                    </button>
                  )}
                  <button onClick={() => void refreshDevices(false)} className="studio-btn">
                    <RefreshCw className="w-3.5 h-3.5" /> Refresh
                  </button>
                </div>
              </div>

              {/* Output Device (Headphones / Speakers) */}
              <div className="p-3.5 rounded-md virgo-bg border border-[var(--v-border)] space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="font-semibold text-white flex items-center gap-2">
                    <Headphones className="w-4 h-4 text-[var(--v-primary-green)]" />
                    Output Device (Headphones / Speakers)
                  </label>
                  <button
                    onClick={() => void audioEngine.playTestTone()}
                    className="studio-btn border-[var(--v-primary-green)]/50 text-[var(--v-primary-green)]"
                    title="Play a gentle Virgo test chime on the selected output"
                  >
                    <Volume2 className="w-3.5 h-3.5" /> Test Sound
                  </button>
                </div>
                <select
                  value={outputId}
                  onChange={(e) => void handleOutputChange(e.target.value)}
                  className="studio-input w-full py-1.5 text-xs"
                >
                  <option value="default">System Default Output</option>
                  {outputs
                    .filter((d) => d.deviceId && d.deviceId !== 'default')
                    .map((d, i) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label || `Audio Output ${i + 1}`}
                      </option>
                    ))}
                </select>
                {!diag.supportsSinkId && (
                  <p className="text-[10.5px] text-amber-300/90">
                    Note: Switching output devices uses the system default in this runtime.
                  </p>
                )}
              </div>

              {/* Input Device (Microphone) */}
              <div className="p-3.5 rounded-md virgo-bg border border-[var(--v-border)] space-y-3">
                <label className="font-semibold text-white flex items-center gap-2">
                  <Mic className="w-4 h-4 text-[var(--v-support-pink)]" />
                  Input Device (Microphone / Audio Interface)
                </label>
                <select
                  value={inputId}
                  onChange={(e) => handleInputChange(e.target.value)}
                  className="studio-input w-full py-1.5 text-xs"
                >
                  <option value="default">System Default Microphone</option>
                  {inputs
                    .filter((d) => d.deviceId && d.deviceId !== 'default')
                    .map((d, i) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label || `Microphone ${i + 1}`}
                      </option>
                    ))}
                </select>

                <label className="flex items-center justify-between gap-3 pt-1 cursor-pointer">
                  <div>
                    <div className="text-slate-200 font-medium">Raw Studio Capture (Recommended)</div>
                    <div className="text-[10.5px] text-[var(--v-muted)]">
                      Disables OS browser echo-cancellation &amp; auto-gain so vocals stay crisp for Virgo&apos;s DSP denoiser.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={micRawMode}
                    onChange={(e) => handleMicRawToggle(e.target.checked)}
                    className="w-4 h-4 accent-emerald-400"
                  />
                </label>
              </div>

              {/* Native Pure-Rust WASAPI & WinMM MIDI Controls */}
              {virgoBridge.isDesktop() && (
                <div className="p-3.5 rounded-md virgo-bg border border-emerald-500/35 space-y-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="font-semibold text-emerald-300 flex items-center gap-2">
                      <Sparkles className="w-4 h-4" />
                      Pure-Rust WASAPI Audio Core &amp; Native MIDI
                    </div>
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-200 border border-emerald-500/30">
                      {nativeStatus?.backend_label || 'WASAPI Ready'} · 100% MIT
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <div>
                      <div className="text-[10.5px] text-[var(--v-muted)] mb-1">Windows Audio Driver</div>
                      <select
                        value={driverMode}
                        onChange={(e) => {
                          const mode = e.target.value as 'wasapi_shared' | 'wasapi_exclusive';
                          setDriverMode(mode);
                          void applyNativeAudioConfig({ driver_mode: mode });
                        }}
                        className="studio-input w-full py-1.5 text-xs"
                      >
                        <option value="wasapi_shared">WASAPI Shared (Compatible)</option>
                        <option value="wasapi_exclusive">WASAPI Exclusive (Ultra-Low Latency)</option>
                      </select>
                    </div>
                    <div>
                      <div className="text-[10.5px] text-[var(--v-muted)] mb-1">Sample Rate</div>
                      <select
                        value={nativeSampleRate}
                        onChange={(e) => {
                          const sr = Number(e.target.value);
                          setNativeSampleRate(sr);
                          void applyNativeAudioConfig({ sample_rate: sr });
                        }}
                        className="studio-input w-full py-1.5 text-xs"
                      >
                        <option value={44100}>44,100 Hz</option>
                        <option value={48000}>48,000 Hz (Studio Standard)</option>
                      </select>
                    </div>
                    <div>
                      <div className="text-[10.5px] text-[var(--v-muted)] mb-1">Buffer Size</div>
                      <select
                        value={nativeBufferFrames}
                        onChange={(e) => {
                          const buf = Number(e.target.value);
                          setNativeBufferFrames(buf);
                          void applyNativeAudioConfig({ buffer_frames: buf });
                        }}
                        className="studio-input w-full py-1.5 text-xs"
                      >
                        <option value={64}>64 samples (~1.3 ms)</option>
                        <option value={128}>128 samples (~2.7 ms)</option>
                        <option value={256}>256 samples (~5.3 ms · Recommended)</option>
                        <option value={512}>512 samples (~10.7 ms)</option>
                        <option value={1024}>1024 samples (~21.3 ms)</option>
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <div className="text-[10.5px] text-[var(--v-muted)] mb-1">WASAPI Output Endpoint</div>
                      <select
                        value={nativeOutputId}
                        onChange={(e) => {
                          setNativeOutputId(e.target.value);
                          void applyNativeAudioConfig({ output_device_id: e.target.value || null });
                        }}
                        className="studio-input w-full py-1.5 text-xs"
                      >
                        <option value="">System Default WASAPI Output</option>
                        {nativeOutputs.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name}{d.is_default ? ' (Default)' : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <div className="text-[10.5px] text-[var(--v-muted)] mb-1">Native MIDI Input (WinMM)</div>
                      <select
                        value={nativeMidiPort}
                        onChange={(e) => {
                          setNativeMidiPort(e.target.value);
                          void applyNativeAudioConfig({ midi_input_port: e.target.value || null });
                        }}
                        className="studio-input w-full py-1.5 text-xs"
                      >
                        <option value="">
                          {nativeMidiInputs.length > 0 ? 'Auto-Connect First MIDI Keyboard' : 'No Hardware MIDI Keyboard Detected'}
                        </option>
                        {nativeMidiInputs.map((m) => (
                          <option key={`${m.index}-${m.name}`} value={m.name}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {nativeInputs.length > 0 && (
                    <div>
                      <div className="text-[10.5px] text-[var(--v-muted)] mb-1">WASAPI Capture Input (Recording)</div>
                      <select
                        value={nativeInputId}
                        onChange={(e) => {
                          setNativeInputId(e.target.value);
                          void applyNativeAudioConfig({ input_device_id: e.target.value || null });
                        }}
                        className="studio-input w-full py-1.5 text-xs"
                      >
                        <option value="">System Default Capture Microphone</option>
                        {nativeInputs.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name}{d.is_default ? ' (Default)' : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              )}

              {/* Latency & Engine Diagnostics */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="p-3.5 rounded-md virgo-bg border border-[var(--v-border)] space-y-2">
                  <div className="font-semibold text-white">Audio Buffer / Latency Profile</div>
                  <select
                    value={latencyHint}
                    onChange={(e) => handleLatencyChange(e.target.value as AudioContextLatencyCategory)}
                    className="studio-input w-full py-1.5 text-xs"
                  >
                    <option value="interactive">Low Latency (Interactive — Recommended)</option>
                    <option value="balanced">Balanced (Moderate CPU)</option>
                    <option value="playback">Smooth Playback (Larger Buffer)</option>
                  </select>
                </div>

                <div className="p-3.5 rounded-md virgo-bg border border-[var(--v-border)] space-y-1 font-mono text-[10.5px]">
                  <div className="text-[var(--v-primary-yellow)] font-sans font-semibold text-xs mb-1">
                    Engine Diagnostics
                  </div>
                  <div className="flex justify-between text-[var(--v-muted)]">
                    <span>Driver / State:</span>
                    <span className="text-emerald-300">{nativeStatus?.backend_label || diag.state}</span>
                  </div>
                  <div className="flex justify-between text-[var(--v-muted)]">
                    <span>Sample Rate / Buffer:</span>
                    <span className="text-slate-200">
                      {nativeStatus ? `${nativeStatus.sample_rate} Hz / ${nativeStatus.buffer_frames} smp` : `${diag.sampleRate} Hz`}
                    </span>
                  </div>
                  <div className="flex justify-between text-[var(--v-muted)]">
                    <span>DSP Load / Underruns:</span>
                    <span className={liveUnderruns > 0 ? 'text-amber-300' : 'text-emerald-300'}>
                      {liveCpuPct.toFixed(1)}% · {liveUnderruns} underrun(s)
                    </span>
                  </div>
                </div>
              </div>

              {deviceStatus && (
                <div className="text-[11px] font-mono text-emerald-300/90 px-2">{deviceStatus}</div>
              )}
            </>
          )}

          {/* TAB 2: GENERAL & DISPLAY */}
          {activeTab === 'general' && (
            <div className="space-y-4">
              {/* Language Switcher (English / Türkçe) */}
              <div className="p-3.5 rounded-md virgo-bg border border-[var(--v-border)] flex items-center justify-between gap-3 flex-wrap">
                <div>
                  <div className="font-semibold text-white">{t('settings_language')}</div>
                  <div className="text-[10.5px] text-[var(--v-muted)]">{t('settings_language_desc')}</div>
                </div>
                <div className="flex items-center gap-1.5">
                  {([
                    ['en', 'English'],
                    ['tr', 'Türkçe'],
                  ] as Array<[AppLanguage, string]>).map(([code, label]) => (
                    <button
                      key={code}
                      onClick={() => {
                        setLang(code);
                        notify(code === 'tr' ? 'Dil Türkçe olarak ayarlandı' : 'Language switched to English', 'ui');
                      }}
                      className={`px-3 py-1.5 rounded text-xs font-semibold border transition-all ${
                        lang === code
                          ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] border-[var(--v-primary-green)]'
                          : 'virgo-surface text-[var(--v-muted)] border-[var(--v-border)] hover:text-white'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {/* UI Zoom / Scale */}
              <div className="p-3.5 rounded-md virgo-bg border border-[var(--v-border)] space-y-2.5">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="font-semibold text-white">Interface Scale / UI Zoom</div>
                    <div className="text-[10.5px] text-[var(--v-muted)]">
                      Calibrate workspace density for 49&quot; ultrawide, 4K, or compact laptop displays.
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[var(--v-primary-yellow)] font-semibold">
                      {Math.round(uiZoom * 100)}%
                    </span>
                    <button onClick={() => handleZoomChange(1)} className="studio-btn py-0.5 text-[10px]">
                      Reset
                    </button>
                  </div>
                </div>
                <input
                  type="range"
                  min={0.8}
                  max={1.35}
                  step={0.05}
                  value={uiZoom}
                  onChange={(e) => handleZoomChange(Number(e.target.value))}
                  className="w-full"
                />
                <div className="flex justify-between text-[10px] font-mono text-[var(--v-muted)]">
                  <span>80% (Compact)</span>
                  <span>100% (Default)</span>
                  <span>135% (Large)</span>
                </div>
              </div>

              {/* Hardware Media Keys & Recording Count-In */}
              <div className="p-3.5 rounded-md virgo-bg border border-[var(--v-border)] space-y-3">
                <div className="text-[10.5px] font-mono uppercase tracking-wider text-[var(--v-primary-green)]">
                  Hardware &amp; Recording
                </div>

                <label className="flex items-center justify-between gap-3 cursor-pointer">
                  <div>
                    <div className="text-slate-200 font-medium">Keyboard Media Keys (Play / Pause / Stop / Skip)</div>
                    <div className="text-[10.5px] text-[var(--v-muted)]">
                      Routes your keyboard&apos;s hardware media keys to Virgo Studio while focused (never hijacks Spotify/browsers in background).
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={mediaKeysEnabled}
                    onChange={(e) => toggleMediaKeys(e.target.checked)}
                    className="w-4 h-4 accent-emerald-400"
                  />
                </label>

                <div className="flex items-center justify-between gap-3 pt-2 border-t border-[var(--v-border)]/60">
                  <div>
                    <div className="text-slate-200 font-medium">Recording Count-In</div>
                    <div className="text-[10.5px] text-[var(--v-muted)]">
                      Bars of metronome count-in before microphone capture starts.
                    </div>
                  </div>
                  <select
                    value={countInBars}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      setCountInBars(v);
                      savePref('virgo_rec_count_in_bars', String(v));
                    }}
                    className="studio-input py-1 text-xs w-32"
                  >
                    <option value={0}>Off (Instant)</option>
                    <option value={1}>1 Bar</option>
                    <option value={2}>2 Bars</option>
                  </select>
                </div>

                <label className="flex items-center justify-between gap-3 pt-2 border-t border-[var(--v-border)]/60 cursor-pointer">
                  <div>
                    <div className="text-slate-200 font-medium">Auto-Save Session Changes</div>
                    <div className="text-[10.5px] text-[var(--v-muted)]">
                      Automatically persist project edits to your local projects folder.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={autoSave}
                    onChange={(e) => toggleAutoSave(e.target.checked)}
                    className="w-4 h-4 accent-emerald-400"
                  />
                </label>
              </div>

              {/* Default New Session & Mastering Export Preferences */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="p-3.5 rounded-md virgo-bg border border-[var(--v-border)] space-y-2.5">
                  <div className="text-[10.5px] font-mono uppercase tracking-wider text-[var(--v-primary-yellow)]">
                    New Session Defaults
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <div className="text-[10px] text-[var(--v-muted)] mb-1">BPM</div>
                      <input
                        type="number"
                        min={40}
                        max={240}
                        value={defaultBpm}
                        onChange={(e) => {
                          const v = Math.max(40, Math.min(240, Number(e.target.value) || 120));
                          setDefaultBpm(v);
                          savePref('virgo_default_bpm', String(v));
                        }}
                        className="studio-input w-full py-1 font-mono"
                      />
                    </div>
                    <div>
                      <div className="text-[10px] text-[var(--v-muted)] mb-1">Key</div>
                      <select
                        value={defaultKey}
                        onChange={(e) => {
                          setDefaultKey(e.target.value);
                          savePref('virgo_default_key', e.target.value);
                        }}
                        className="studio-input w-full py-1"
                      >
                        {NOTE_NAMES.map((k) => (
                          <option key={k} value={k}>{k}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <div className="text-[10px] text-[var(--v-muted)] mb-1">Scale</div>
                      <select
                        value={defaultScale}
                        onChange={(e) => {
                          setDefaultScale(e.target.value);
                          savePref('virgo_default_scale', e.target.value);
                        }}
                        className="studio-input w-full py-1"
                      >
                        {Object.entries(SCALE_LABELS).map(([k, lbl]) => (
                          <option key={k} value={k}>{lbl}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <label className="flex items-center gap-2 pt-1 cursor-pointer text-[11px] text-slate-200">
                    <input
                      type="checkbox"
                      checked={defaultBlankCanvas}
                      onChange={(e) => {
                        setDefaultBlankCanvas(e.target.checked);
                        savePref('virgo_default_blank_canvas', e.target.checked ? 'on' : 'off');
                      }}
                      className="w-3.5 h-3.5 accent-emerald-400"
                    />
                    <span>Default to Blank Canvas (0 tracks)</span>
                  </label>
                </div>

                <div className="p-3.5 rounded-md virgo-bg border border-[var(--v-border)] space-y-2.5">
                  <div className="text-[10.5px] font-mono uppercase tracking-wider text-[var(--v-support-pink)]">
                    Default Mastering Export
                  </div>
                  <div>
                    <div className="text-[10px] text-[var(--v-muted)] mb-1">Audio Format</div>
                    <select
                      value={exportFmt}
                      onChange={(e) => {
                        const v = e.target.value as 'wav' | 'flac' | 'mp3';
                        setExportFmt(v);
                        savePref('virgo_exp_fmt', v);
                      }}
                      className="studio-input w-full py-1"
                    >
                      <option value="wav">24-bit Studio WAV</option>
                      <option value="flac">Lossless FLAC</option>
                      <option value="mp3">320kbps MP3</option>
                    </select>
                  </div>
                  <div>
                    <div className="text-[10px] text-[var(--v-muted)] mb-1">Loudness Target (LUFS)</div>
                    <select
                      value={exportLufs}
                      onChange={(e) => {
                        setExportLufs(e.target.value);
                        savePref('virgo_exp_lufs', e.target.value);
                      }}
                      className="studio-input w-full py-1"
                    >
                      <option value="-14">-14 LUFS (Spotify / YouTube Streaming)</option>
                      <option value="-10.6">-10.6 LUFS (Loud / Nightcore / Club)</option>
                      <option value="-16">-16 LUFS (Apple / Podcast)</option>
                      <option value="-23">-23 LUFS (Broadcast EBU R128)</option>
                    </select>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: CUSTOMIZABLE KEYBINDS */}
          {activeTab === 'keybinds' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <div className="text-[11px] font-mono uppercase tracking-wider text-[var(--v-primary-green)]">
                    Custom Keyboard Shortcuts (Persisted Automatically)
                  </div>
                  <p className="text-[11px] text-[var(--v-muted)] mt-0.5">
                    Click any shortcut badge and press a new key or combo (e.g. Ctrl+K, F2, Shift+M). Press Esc to cancel.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    value={keybindQuery}
                    onChange={(e) => setKeybindQuery(e.target.value)}
                    placeholder="Filter shortcuts…"
                    className="studio-input py-1 text-xs w-40"
                  />
                  <button
                    onClick={() => {
                      const reset = resetKeybinds();
                      setKeybinds(reset);
                      setRecordingAction(null);
                      notify('All keybinds reset to defaults', 'ui');
                    }}
                    className="studio-btn hover:text-amber-300"
                    title="Restore all default DAW shortcuts"
                  >
                    <RotateCcw className="w-3.5 h-3.5" /> Reset All
                  </button>
                </div>
              </div>

              {KEYBIND_CATEGORIES.map((cat) => {
                const q = keybindQuery.trim().toLowerCase();
                const items = KEYBIND_DEFS.filter(
                  (d) =>
                    d.category === cat &&
                    (!q ||
                      d.label.toLowerCase().includes(q) ||
                      d.description.toLowerCase().includes(q) ||
                      (keybinds[d.id] || '').toLowerCase().includes(q))
                );
                if (items.length === 0) return null;
                return (
                  <div key={cat} className="p-3 rounded-md virgo-bg border border-[var(--v-border)] space-y-2">
                    <div className="text-[10.5px] font-mono uppercase tracking-wider text-[var(--v-primary-yellow)]">
                      {cat}
                    </div>
                    <div className="divide-y divide-white/5">
                      {items.map((def) => {
                        const combo = keybinds[def.id] || def.defaultCombo;
                        const isRec = recordingAction === def.id;
                        const isCustom = combo !== def.defaultCombo;
                        const isDup = (comboCounts[combo.toLowerCase()] || 0) > 1;
                        return (
                          <div
                            key={def.id}
                            className="py-2 flex items-center justify-between gap-3 first:pt-0.5 last:pb-0.5"
                          >
                            <div className="min-w-0">
                              <div className="text-slate-100 font-medium flex items-center gap-2">
                                <span>{def.label}</span>
                                {isDup && (
                                  <span className="text-[9.5px] font-mono px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-400/30">
                                    Conflict
                                  </span>
                                )}
                              </div>
                              <div className="text-[10.5px] text-[var(--v-muted)] truncate">{def.description}</div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                onClick={() => setRecordingAction(isRec ? null : def.id)}
                                className={`px-2.5 py-1 rounded font-mono text-[11px] border transition-all min-w-[92px] text-center ${
                                  isRec
                                    ? 'bg-amber-400/20 border-[var(--v-primary-yellow)] text-[var(--v-primary-yellow)] animate-pulse'
                                    : isCustom
                                    ? 'bg-emerald-500/15 border-[var(--v-primary-green)]/60 text-[var(--v-primary-green)] hover:brightness-110'
                                    : 'bg-[var(--v-elevated)] border-[var(--v-border)] text-slate-200 hover:border-[var(--v-primary-yellow)]'
                                }`}
                                title="Click to rebind this shortcut"
                              >
                                {isRec ? 'Press keys…' : formatCombo(combo)}
                              </button>
                              {isCustom && (
                                <button
                                  onClick={() => {
                                    const next: KeybindMap = { ...keybinds, [def.id]: defaultKeybinds[def.id] };
                                    setKeybinds(next);
                                    saveKeybinds(next);
                                  }}
                                  className="p-1 rounded text-[var(--v-muted)] hover:text-white hover:bg-white/10"
                                  title={`Reset to default (${defaultKeybinds[def.id]})`}
                                >
                                  <RotateCcw className="w-3 h-3" />
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* TAB 4: APPEARANCE & THEMES */}
          {activeTab === 'appearance' && (
            <>
              <div className="space-y-2">
                <div className="text-[11px] font-mono uppercase tracking-wider text-[var(--v-primary-green)] flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5" /> Studio Theme
                </div>
                <div className="grid grid-cols-1 gap-2">
                  {THEMES.map((t) => {
                    const active = theme === t.id;
                    return (
                      <button
                        key={t.id}
                        onClick={() => setTheme(t.id)}
                        className={`w-full text-left p-3 rounded-md border transition-all flex items-center justify-between gap-3 ${
                          active
                            ? 'bg-[var(--v-elevated)] border-[var(--v-primary-green)] ring-1 ring-[var(--v-primary-yellow)]/50'
                            : 'virgo-bg border-[var(--v-border)] hover:border-[var(--v-support-purple)]'
                        }`}
                      >
                        <div className="space-y-0.5">
                          <div className="font-semibold text-sm text-white flex items-center gap-2">
                            <span>{t.name}</span>
                            {active && (
                              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/20 text-[var(--v-primary-green)] flex items-center gap-1">
                                <Check className="w-3 h-3" /> Active
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-[var(--v-muted)]">{t.subtitle}</div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {t.swatches.map((hex, i) => (
                            <span
                              key={i}
                              className="w-5 h-5 rounded-full border border-white/25 shadow-sm"
                              style={{ backgroundColor: hex }}
                              title={hex}
                            />
                          ))}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          {/* TAB 5: ABOUT & UPDATES */}
          {activeTab === 'about' && (
            <div className="space-y-4">
              <div className="p-3.5 rounded-md virgo-bg border border-[var(--v-border)] space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div>
                    <div className="font-semibold text-white flex items-center gap-2">
                      <span>Virgo Studio</span>
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/15 text-[var(--v-primary-green)] border border-[var(--v-primary-green)]/30">
                        v{appVersion}
                      </span>
                      <span className="text-[10px] text-[var(--v-muted)] font-normal">MIT Open Source</span>
                    </div>
                    <p className="text-[11px] text-[var(--v-muted)] mt-1 leading-relaxed">
                      Agent-native desktop DAW with Web Audio DSP, local CHiAKi Neural DiffSinger vocals, CC0
                      conservatory SoundFonts, and real-time MCP control.
                    </p>
                  </div>
                </div>

                <div className="pt-2 border-t border-[var(--v-border)]/60 flex items-center justify-between gap-2 flex-wrap">
                  <div className="text-[11px] font-mono">
                    {updateCheck.checking ? (
                      <span className="text-slate-300">Checking GitHub for updates…</span>
                    ) : updateCheck.error ? (
                      <span className="text-amber-300">{updateCheck.error}</span>
                    ) : updateCheck.updateAvailable ? (
                      <span className="text-[var(--v-primary-yellow)] font-semibold">
                        Update available: v{updateCheck.latestVersion} (active: v{appVersion})
                      </span>
                    ) : updateCheck.latestVersion ? (
                      <span className="text-emerald-300">Up to date (v{appVersion})</span>
                    ) : (
                      <span className="text-[var(--v-muted)]">Active version: v{appVersion}</span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() => window.dispatchEvent(new Event('virgo-open-changelog'))}
                      className="studio-btn"
                    >
                      <Info className="w-3.5 h-3.5" />
                      Update Log
                    </button>
                    <button
                      onClick={() => void runUpdateCheck()}
                      disabled={updateCheck.checking}
                      className="studio-btn"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${updateCheck.checking ? 'animate-spin' : ''}`} />
                      Check for Updates
                    </button>
                    {updateCheck.updateAvailable && (
                      <a
                        href="https://github.com/aikayaest/Project-Virgo-Studio/releases"
                        target="_blank"
                        rel="noreferrer"
                        className="virgo-cta-btn px-2.5 py-1 rounded text-xs font-bold flex items-center gap-1"
                      >
                        <ArrowUpCircle className="w-3.5 h-3.5" /> Release v{updateCheck.latestVersion}
                      </a>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-2.5 border-t border-[var(--v-border)] text-[10px] font-mono text-[var(--v-muted)] flex items-center justify-between shrink-0 bg-black/20">
          <span>Virgo Studio · v{appVersion}</span>
          <span>Preferences saved automatically</span>
        </div>
      </div>
    </div>
  );
};
