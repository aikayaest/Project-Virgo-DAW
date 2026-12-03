import React, { useEffect, useState } from 'react';
import {
  ArrowUpCircle,
  Check,
  Headphones,
  Keyboard,
  Mic,
  Palette,
  RefreshCw,
  Settings,
  Sliders,
  Sparkles,
  Volume2,
  X,
} from 'lucide-react';
import { useDawStore, VirgoIconId, VirgoThemeId } from '../store/useDawStore';
import { audioEngine } from '../audio/AudioEngine';

type SettingsTab = 'audio' | 'general' | 'appearance' | 'shortcuts';

const THEMES: Array<{
  id: VirgoThemeId;
  name: string;
  subtitle: string;
  swatches: [string, string, string, string, string];
}> = [
  {
    id: 'cosmic-temple',
    name: 'Cosmic Temple Dark',
    subtitle: 'Obsidian-violet studio canvas, luminous emerald & starlight gold primaries, amethyst & rose support.',
    swatches: ['#0b0913', '#4ade80', '#facc15', '#a855f7', '#ec4899'],
  },
  {
    id: 'botanical-sanctuary',
    name: 'Botanical Sanctuary',
    subtitle: 'Deep forest-emerald canvas, chartreuse & sunlit yellow primaries, orchid-pink & plum accents.',
    swatches: ['#07110c', '#84cc16', '#fde047', '#f472b6', '#c084fc'],
  },
  {
    id: 'neon-mythwave',
    name: 'Neon Mythwave',
    subtitle: 'Midnight-plum canvas, electric green & solar yellow primaries with vivid magenta-violet synth glow.',
    swatches: ['#100719', '#34d399', '#fde047', '#f43f5e', '#c084fc'],
  },
];

const ICONS: Array<{ id: VirgoIconId; name: string; desc: string; file: string }> = [
  {
    id: 'virgo-constellation-medallion',
    name: 'Constellation Medallion',
    desc: 'Virgo star-map & Spica framed in a Greek golden-emerald laurel ring',
    file: './icons/virgo-constellation-medallion.svg',
  },
  {
    id: 'virgo-constellation-lyre',
    name: 'Constellation + Lyre',
    desc: 'Golden Greek kithara lyre interwoven with Virgo starlight',
    file: './icons/virgo-constellation-lyre.svg',
  },
  {
    id: 'virgo-glyph-starlight',
    name: 'Virgo Monogram & Starlight',
    desc: 'Minimalist emerald-gold Virgo monogram emblem with Parthenos Spica spark',
    file: './icons/virgo-glyph-starlight.svg',
  },
];

const SHORTCUTS: Array<[string, string]> = [
  ['Space', 'Play / Pause transport'],
  ['R', 'Start / Stop microphone recording'],
  ['L', 'Toggle loop playback'],
  ['Ctrl + S', 'Save project'],
  ['Ctrl + Z / Ctrl + Y', 'Undo / Redo'],
  ['Ctrl + B', 'Split selected clip at playhead'],
  ['Ctrl + D', 'Duplicate selected clip'],
  ['Ctrl + ,', 'Open Studio Settings'],
];

export const ThemeSettingsModal: React.FC = () => {
  const {
    showSettingsModal,
    setShowSettingsModal,
    theme,
    setTheme,
    iconId,
    setIconId,
    helpTipsEnabled,
    setHelpTipsEnabled,
    uiMode,
    setUiMode,
    notify,
  } = useDawStore();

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
  const [appVersion, setAppVersion] = useState<string>('1.2.0');
  const [updateCheck, setUpdateCheck] = useState<{
    checking: boolean;
    latestVersion?: string;
    updateAvailable?: boolean;
    error?: string | null;
  }>({ checking: false });

  // General & Display Preferences
  const [uiZoom, setUiZoom] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('virgo_ui_zoom') || '1');
      return Number.isFinite(saved) && saved >= 0.8 && saved <= 1.35 ? saved : 1;
    } catch {
      return 1;
    }
  });
  const [followPlayhead, setFollowPlayhead] = useState<boolean>(() => {
    try {
      return localStorage.getItem('virgo_follow_playhead') !== 'off';
    } catch {
      return true;
    }
  });
  const [autoSave, setAutoSave] = useState<boolean>(() => {
    try {
      return localStorage.getItem('virgo_autosave_enabled') !== 'off';
    } catch {
      return true;
    }
  });

  const refreshDevices = async (requestPermission = false) => {
    if (!navigator.mediaDevices?.enumerateDevices) {
      setDeviceStatus('Audio device enumeration is unavailable in this environment.');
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
      setDeviceStatus(`Found ${outs.length} output(s) and ${ins.length} microphone(s).`);
    } catch (err: any) {
      setDeviceStatus(err?.message || 'Could not enumerate audio devices.');
    }
  };

  const runUpdateCheck = async () => {
    const desk = typeof window !== 'undefined' ? (window as any).aetherDesktop : null;
    if (!desk?.checkForUpdates) {
      setUpdateCheck({ checking: false, error: 'Update checker is available in the desktop app.' });
      return;
    }
    setUpdateCheck({ checking: true });
    try {
      const res = await desk.checkForUpdates();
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
    if (!showSettingsModal) return;
    void refreshDevices(false);
    const desk = typeof window !== 'undefined' ? (window as any).aetherDesktop : null;
    desk?.getAppVersion?.().then((v: string) => {
      if (v) setAppVersion(v);
    }).catch(() => {});
    const onChange = () => void refreshDevices(false);
    navigator.mediaDevices?.addEventListener?.('devicechange', onChange);
    return () => {
      navigator.mediaDevices?.removeEventListener?.('devicechange', onChange);
    };
  }, [showSettingsModal]);

  if (!showSettingsModal) return null;

  const diag = audioEngine.getAudioDiagnostics();
  const desktop = typeof window !== 'undefined' ? (window as any).aetherDesktop : null;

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
    desktop?.setZoomFactor?.(clamped);
  };

  const toggleFollow = (next: boolean) => {
    setFollowPlayhead(next);
    try {
      localStorage.setItem('virgo_follow_playhead', next ? 'on' : 'off');
    } catch {
      // ignore
    }
  };

  const toggleAutoSave = (next: boolean) => {
    setAutoSave(next);
    try {
      localStorage.setItem('virgo_autosave_enabled', next ? 'on' : 'off');
    } catch {
      // ignore
    }
  };

  const tabs: Array<{ id: SettingsTab; label: string; icon: React.ReactNode }> = [
    { id: 'audio', label: 'Audio & Devices', icon: <Headphones className="w-3.5 h-3.5" /> },
    { id: 'general', label: 'General & Display', icon: <Sliders className="w-3.5 h-3.5" /> },
    { id: 'appearance', label: 'Appearance', icon: <Palette className="w-3.5 h-3.5" /> },
    { id: 'shortcuts', label: 'Shortcuts & About', icon: <Keyboard className="w-3.5 h-3.5" /> },
  ];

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
            <h2 className="text-sm font-semibold text-white">Virgo DAW · Studio Settings</h2>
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
                    Pick your headphones, studio monitors, or microphone directly inside Virgo DAW.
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
                    <span>State:</span>
                    <span className="text-emerald-300">{diag.state}</span>
                  </div>
                  <div className="flex justify-between text-[var(--v-muted)]">
                    <span>Sample Rate:</span>
                    <span className="text-slate-200">{diag.sampleRate} Hz</span>
                  </div>
                  <div className="flex justify-between text-[var(--v-muted)]">
                    <span>Base Latency:</span>
                    <span className="text-slate-200">
                      {diag.baseLatencyMs !== null ? `${diag.baseLatencyMs} ms` : 'Auto'}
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
              {/* UI Zoom / Scale */}
              <div className="p-3.5 rounded-md virgo-bg border border-[var(--v-border)] space-y-2.5">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="font-semibold text-white">Interface Scale / UI Zoom</div>
                    <div className="text-[10.5px] text-[var(--v-muted)]">
                      Great for 49&quot; ultrawide, 4K, or compact laptop displays.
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

              {/* Workspace Mode & Toggles */}
              <div className="p-3.5 rounded-md virgo-bg border border-[var(--v-border)] space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="font-semibold text-white">Active Workspace Mode</div>
                    <div className="text-[10.5px] text-[var(--v-muted)]">
                      Switch between Pro Studio (Timeline + Mixer + Piano Roll) and Play Mode.
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => setUiMode('pro')}
                      className={`studio-btn ${uiMode === 'pro' ? 'studio-btn-active' : ''}`}
                    >
                      Pro Studio
                    </button>
                    <button
                      onClick={() => setUiMode('play')}
                      className={`studio-btn ${uiMode === 'play' ? 'studio-btn-active' : ''}`}
                    >
                      Play Mode
                    </button>
                  </div>
                </div>

                <label className="flex items-center justify-between gap-3 pt-2 border-t border-[var(--v-border)]/60 cursor-pointer">
                  <div>
                    <div className="text-slate-200 font-medium">Auto-Follow Playhead</div>
                    <div className="text-[10.5px] text-[var(--v-muted)]">
                      Smoothly scroll the arrangement timeline to follow the playhead during playback.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={followPlayhead}
                    onChange={(e) => toggleFollow(e.target.checked)}
                    className="w-4 h-4 accent-emerald-400"
                  />
                </label>

                <label className="flex items-center justify-between gap-3 pt-2 border-t border-[var(--v-border)]/60 cursor-pointer">
                  <div>
                    <div className="text-slate-200 font-medium">Show &quot;?&quot; Hover Help Tips</div>
                    <div className="text-[10.5px] text-[var(--v-muted)]">
                      Display interactive inline tooltips explaining DAW controls.
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={helpTipsEnabled}
                    onChange={(e) => setHelpTipsEnabled(e.target.checked)}
                    className="w-4 h-4 accent-emerald-400"
                  />
                </label>

                <label className="flex items-center justify-between gap-3 pt-2 border-t border-[var(--v-border)]/60 cursor-pointer">
                  <div>
                    <div className="text-slate-200 font-medium">Auto-Save Session Changes</div>
                    <div className="text-[10.5px] text-[var(--v-muted)]">
                      Keep project edits persisted automatically to your local projects folder.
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
            </div>
          )}

          {/* TAB 3: APPEARANCE & THEMES */}
          {activeTab === 'appearance' && (
            <>
              <div className="space-y-2">
                <div className="text-[11px] font-mono uppercase tracking-wider text-[var(--v-primary-green)] flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5" /> Color Theme (Green &amp; Yellow Primary · Purple &amp; Pink Support)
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

              <div className="space-y-2">
                <div className="text-[11px] font-mono uppercase tracking-wider text-[var(--v-support-pink)]">
                  Virgo Constellation Emblem (SVG Header Icon)
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {ICONS.map((ic) => {
                    const active = iconId === ic.id;
                    return (
                      <button
                        key={ic.id}
                        onClick={() => setIconId(ic.id)}
                        className={`p-2.5 rounded-md border text-center flex flex-col items-center gap-2 transition-all ${
                          active
                            ? 'bg-[var(--v-elevated)] border-[var(--v-primary-yellow)]'
                            : 'virgo-bg border-[var(--v-border)] hover:border-[var(--v-support-pink)]'
                        }`}
                      >
                        <img src={ic.file} alt={ic.name} className="w-16 h-16 rounded-lg shadow" />
                        <div className="font-semibold text-white text-[11px] leading-tight">{ic.name}</div>
                        <div className="text-[10px] text-[var(--v-muted)] leading-snug">{ic.desc}</div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          {/* TAB 4: SHORTCUTS & ABOUT */}
          {activeTab === 'shortcuts' && (
            <div className="space-y-4">
              <div className="p-3.5 rounded-md virgo-bg border border-[var(--v-border)]">
                <div className="text-[11px] font-mono uppercase tracking-wider text-[var(--v-primary-green)] mb-2.5">
                  Pro Studio Keyboard Shortcuts
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {SHORTCUTS.map(([keys, desc]) => (
                    <div
                      key={keys}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-black/25 border border-white/5"
                    >
                      <span className="text-slate-300">{desc}</span>
                      <kbd className="px-1.5 py-0.5 rounded bg-[var(--v-elevated)] border border-[var(--v-border)] font-mono text-[10px] text-[var(--v-primary-yellow)] shrink-0">
                        {keys}
                      </kbd>
                    </div>
                  ))}
                </div>
              </div>

              <div className="p-3.5 rounded-md virgo-bg border border-[var(--v-border)] space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div>
                    <div className="font-semibold text-white flex items-center gap-2">
                      <span>Virgo DAW</span>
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
                      onClick={() => void runUpdateCheck()}
                      disabled={updateCheck.checking}
                      className="studio-btn"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${updateCheck.checking ? 'animate-spin' : ''}`} />
                      Check for Updates
                    </button>
                    {updateCheck.updateAvailable && desktop?.runUpdate && (
                      <button
                        onClick={() => void desktop.runUpdate()}
                        className="px-2.5 py-1 rounded text-xs font-bold bg-gradient-to-r from-[var(--v-primary-green)] to-[var(--v-primary-yellow)] text-black hover:brightness-110 flex items-center gap-1"
                      >
                        <ArrowUpCircle className="w-3.5 h-3.5" /> Install v{updateCheck.latestVersion}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-2.5 border-t border-[var(--v-border)] text-[10px] font-mono text-[var(--v-muted)] flex items-center justify-between shrink-0 bg-black/20">
          <span>Virgo Constellation Studio · Active v{appVersion}</span>
          <span>Preferences saved automatically</span>
        </div>
      </div>
    </div>
  );
};
