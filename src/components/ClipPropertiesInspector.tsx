import React, { useEffect, useMemo, useState } from 'react';
import {
  Copy,
  Gauge,
  Music2,
  Pause,
  Play,
  RotateCcw,
  Scissors,
  Search,
  Sliders,
  Sparkles,
  Trash2,
  Undo2,
  Volume2,
  VolumeX,
  Wand2,
  Waves,
  X,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { InspectorTab, useDawStore } from '../store/useDawStore';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { Clip, FXModule, FXType, VoiceChangerPresetMeta } from '../types/daw';
import { BUILTIN_VOICE_CHANGER_PRESETS } from '../data/presetsFallback';
import { InstrumentInspector } from './InstrumentInspector';
import { useI18n } from '../data/i18n';

const CLIP_SWATCHES = ['#38bdf8', '#a855f7', '#ec4899', '#f59e0b', '#22c55e', '#f43f5e', '#2dd4bf', '#eab308'];

const FX_DEFAULTS: Record<FXType, Record<string, any>> = {
  reverb: { style: 'hall', decay_s: 2.4, predelay_ms: 18, damping: 0.42, mix: 0.3 },
  delay: { division: '1/8D', feedback: 0.35, ping_pong: true, filter_hz: 4200, mix: 0.25 },
  eq: { hpf_freq: 30, low_gain_db: 0, low_mid_freq: 320, low_mid_gain_db: 0, high_mid_freq: 2600, high_mid_gain_db: 0, high_gain_db: 0 },
  chorus: { rate_hz: 1.1, depth_ms: 4.5, stereo_width: 1.35, mix: 0.38 },
  saturation: { drive: 0.28, tone: 0.65, mode: 'warm_tape', mix: 0.7 },
  compressor: { threshold_db: -16, ratio: 3.5, attack_ms: 12, release_ms: 140, makeup_db: 2.0 },
  limiter: { ceiling_db: -1.0, threshold_db: -3.0, release_ms: 80 },
};

const FX_VIBE_PRESETS: Array<{
  id: string;
  label: string;
  desc: string;
  fx: Array<{ type: FXType; enabled: boolean; params: Record<string, any> }>;
}> = [
  {
    id: 'cathedral',
    label: 'Cathedral',
    desc: 'Lush dark cathedral reverb + warm low cut',
    fx: [
      { type: 'reverb', enabled: true, params: { style: 'cathedral', decay_s: 3.8, predelay_ms: 28, damping: 0.36, mix: 0.44 } },
      { type: 'eq', enabled: true, params: { ...FX_DEFAULTS.eq, hpf_freq: 75, low_mid_gain_db: -1.5, high_gain_db: 1.5 } },
    ],
  },
  {
    id: 'cozy_room',
    label: 'Cozy Room',
    desc: 'Intimate wooden room + warm analog tape',
    fx: [
      { type: 'reverb', enabled: true, params: { style: 'room', decay_s: 1.15, predelay_ms: 10, damping: 0.55, mix: 0.24 } },
      { type: 'saturation', enabled: true, params: { drive: 0.22, tone: 0.58, mode: 'warm_tape', mix: 0.5 } },
    ],
  },
  {
    id: 'dreamy_echo',
    label: 'Dreamy Echo',
    desc: 'Ping-pong rhythmic echo + plate hall + chorus',
    fx: [
      { type: 'delay', enabled: true, params: { division: '1/8D', feedback: 0.42, ping_pong: true, filter_hz: 3200, mix: 0.3 } },
      { type: 'reverb', enabled: true, params: { style: 'plate', decay_s: 2.6, predelay_ms: 20, damping: 0.4, mix: 0.32 } },
      { type: 'chorus', enabled: true, params: { rate_hz: 0.9, depth_ms: 5.0, stereo_width: 1.4, mix: 0.3 } },
    ],
  },
  {
    id: 'lofi_chill',
    label: 'Lo-Fi Chill',
    desc: 'Rolled-off vintage warmth & gentle dust',
    fx: [
      { type: 'eq', enabled: true, params: { ...FX_DEFAULTS.eq, hpf_freq: 95, low_gain_db: 1.5, high_gain_db: -4.5 } },
      { type: 'saturation', enabled: true, params: { drive: 0.38, tone: 0.35, mode: 'warm_tape', mix: 0.65 } },
      { type: 'reverb', enabled: true, params: { style: 'room', decay_s: 1.4, predelay_ms: 14, damping: 0.68, mix: 0.22 } },
    ],
  },
  {
    id: 'wide_shimmer',
    label: 'Wide Shimmer',
    desc: 'Stereo chorus width + airy hall sparkle',
    fx: [
      { type: 'chorus', enabled: true, params: { rate_hz: 1.3, depth_ms: 6.2, stereo_width: 1.6, mix: 0.48 } },
      { type: 'reverb', enabled: true, params: { style: 'hall', decay_s: 3.1, predelay_ms: 24, damping: 0.25, mix: 0.38 } },
      { type: 'eq', enabled: true, params: { ...FX_DEFAULTS.eq, high_gain_db: 2.8 } },
    ],
  },
  {
    id: 'clean_dry',
    label: 'Clean Dry',
    desc: 'Turn off all track effects',
    fx: [],
  },
];

export const ClipPropertiesInspector: React.FC<{ embeddedInDock?: boolean }> = ({ embeddedInDock = false }) => {
  const {
    project,
    catalog,
    selectedTrackId,
    selectedClipId,
    inspectorTab,
    setInspectorTab,
    showInspector,
    setShowInspector,
    commitProject,
    updateTrackMixer,
    processVocalClip,
    bounceMidiClip,
    humanizeMidi,
    splitSelectedClipAtPlayhead,
    duplicateSelectedClip,
    deleteSelectedClip,
    isPlaying,
    play,
    pause,
    undo,
    canUndo,
    busyLabel,
  } = useDawStore(
    useShallow((s) => ({
      project: s.project,
      catalog: s.catalog,
      selectedTrackId: s.selectedTrackId,
      selectedClipId: s.selectedClipId,
      inspectorTab: s.inspectorTab,
      setInspectorTab: s.setInspectorTab,
      showInspector: s.showInspector,
      setShowInspector: s.setShowInspector,
      commitProject: s.commitProject,
      updateTrackMixer: s.updateTrackMixer,
      processVocalClip: s.processVocalClip,
      bounceMidiClip: s.bounceMidiClip,
      humanizeMidi: s.humanizeMidi,
      splitSelectedClipAtPlayhead: s.splitSelectedClipAtPlayhead,
      duplicateSelectedClip: s.duplicateSelectedClip,
      deleteSelectedClip: s.deleteSelectedClip,
      isPlaying: s.isPlaying,
      play: s.play,
      pause: s.pause,
      undo: s.undo,
      canUndo: s.canUndo,
      busyLabel: s.busyLabel,
    }))
  );
  const { lang } = useI18n();
  const tr = lang === 'tr';

  const track = useMemo(
    () => project?.tracks.find((t) => t.id === selectedTrackId) || project?.tracks[0] || null,
    [project, selectedTrackId]
  );

  const clip = useMemo(() => {
    if (!track) return null;
    return track.clips.find((c) => c.id === selectedClipId) || track.clips[0] || null;
  }, [track, selectedClipId]);

  // Voice Changer local controls
  const [vcCategory, setVcCategory] = useState<'voice_filters' | 'voice_characters' | 'speech_to_song'>('voice_filters');
  const [vcSearch, setVcSearch] = useState('');
  const [applyToAll, setApplyToAll] = useState(false);
  const [vcMode, setVcMode] = useState('off');
  const [vcStrength, setVcStrength] = useState(0.85);
  const [vcPitch, setVcPitch] = useState(0);
  const [vcFormant, setVcFormant] = useState(0);
  const [vcIntensity, setVcIntensity] = useState(0.6);

  // Easy Noise Reduction & Auto-Tune local controls (synced with selected audio clip)
  const [denoiseAmt, setDenoiseAmt] = useState(0.55);
  const [atPreset, setAtPreset] = useState<'off' | 'folk_gentle' | 'transparent' | 'hard_tune'>('off');
  const [atStrength, setAtStrength] = useState(0.85);

  useEffect(() => {
    if (!clip) return;
    const vc = clip.voice_changer;
    setVcMode(vc?.enabled ? vc.mode || 'off' : 'off');
    setVcStrength(vc?.strength ?? 0.85);
    setVcPitch(vc?.pitch_shift_st ?? 0);
    setVcFormant(vc?.formant_shift_st ?? 0);
    setVcIntensity(vc?.intensity ?? 0.6);

    setDenoiseAmt(clip.vocal_chain?.denoise_amount ?? 0.55);
    setAtPreset(clip.autotune?.enabled ? (clip.autotune.mode === 'manual_snap' ? 'transparent' : clip.autotune.mode) : 'off');
    setAtStrength(clip.autotune?.mix ?? 0.85);
  }, [
    clip?.id,
    clip?.voice_changer?.mode,
    clip?.voice_changer?.enabled,
    clip?.voice_changer?.strength,
    clip?.voice_changer?.pitch_shift_st,
    clip?.voice_changer?.formant_shift_st,
    clip?.voice_changer?.intensity,
    clip?.vocal_chain?.denoise_amount,
    clip?.autotune?.enabled,
    clip?.autotune?.mode,
    clip?.autotune?.mix,
  ]);

  const handleApplyVocalPolish = async (override?: { denoise?: number; at?: 'off' | 'folk_gentle' | 'transparent' | 'hard_tune' }) => {
    if (!track || !clip || clip.type !== 'audio') return;
    const dn = override?.denoise !== undefined ? override.denoise : denoiseAmt;
    const mode = override?.at !== undefined ? override.at : atPreset;
    const atEnabled = mode !== 'off';
    const retuneSpeed = mode === 'hard_tune' ? 4 : mode === 'transparent' ? 28 : 65;
    const humanize = mode === 'hard_tune' ? 0.05 : mode === 'transparent' ? 0.25 : 0.55;
    await processVocalClip(track.id, clip.id, {
      autotune: {
        enabled: atEnabled,
        mode: atEnabled ? mode : 'transparent',
        retune_speed_ms: retuneSpeed,
        humanize,
        mix: atStrength,
      },
      vocal_chain: {
        ...clip.vocal_chain,
        denoise_amount: dn,
      },
    });
  };

  if (!showInspector) return null;

  // Always show all 38 presets (server catalog if loaded, built-in fallback otherwise)
  const presets: VoiceChangerPresetMeta[] =
    catalog?.voice_changer_presets && catalog.voice_changer_presets.length > 0
      ? catalog.voice_changer_presets
      : BUILTIN_VOICE_CHANGER_PRESETS;

  const filteredPresets = presets.filter((p) => {
    if (vcSearch.trim()) {
      const q = vcSearch.trim().toLowerCase();
      return p.name.toLowerCase().includes(q) || p.desc.toLowerCase().includes(q) || p.id.includes(q);
    }
    return p.category === vcCategory || p.id === 'off';
  });

  const patchClip = (patch: Partial<Clip>, summary: string, pushUndo = true) => {
    if (!project || !track || !clip) return;
    const next = structuredClone(project);
    const t = next.tracks.find((x) => x.id === track.id);
    const c = t?.clips.find((x) => x.id === clip.id);
    if (!c) return;
    Object.assign(c, patch);
    commitProject(next, summary, pushUndo);
  };

  // --- Track FX Helpers (Live Synced with AudioEngine + Undoable) ---
  const getFx = (type: FXType): FXModule | undefined => track?.fx.find((m) => m.type === type);

  const upsertTrackFx = (
    type: FXType,
    enabled: boolean,
    paramPatch?: Record<string, any>,
    pushUndo = true
  ) => {
    if (!project || !track) return;
    const next = structuredClone(project);
    const t = next.tracks.find((x) => x.id === track.id);
    if (!t) return;
    let mod = t.fx.find((m) => m.type === type);
    if (!mod) {
      mod = {
        id: `fx_${Math.random().toString(16).slice(2, 10)}`,
        type,
        enabled,
        params: { ...FX_DEFAULTS[type], ...(paramPatch || {}) },
      };
      t.fx.push(mod);
    } else {
      mod.enabled = enabled;
      if (paramPatch) {
        mod.params = { ...FX_DEFAULTS[type], ...mod.params, ...paramPatch };
      }
    }
    commitProject(next, `Updated ${type.toUpperCase()} on '${track.name}'`, pushUndo);
  };

  const applyVibePreset = (vibe: (typeof FX_VIBE_PRESETS)[number]) => {
    if (!project || !track) return;
    const next = structuredClone(project);
    const t = next.tracks.find((x) => x.id === track.id);
    if (!t) return;
    t.fx = vibe.fx.map((item) => ({
      id: `fx_${Math.random().toString(16).slice(2, 10)}`,
      type: item.type,
      enabled: item.enabled,
      params: { ...item.params },
    }));
    commitProject(next, `Applied '${vibe.label}' FX vibe to '${track.name}'`, true);
  };

  // --- Universal MIDI + Audio Clip Transforms ---
  const transposeMidiClip = (semitones: number) => {
    if (!project || !track || !clip || clip.type !== 'midi') return;
    const next = structuredClone(project);
    const t = next.tracks.find((x) => x.id === track.id);
    const c = t?.clips.find((x) => x.id === clip.id);
    if (!c) return;
    c.notes = c.notes.map((n) => ({
      ...n,
      pitch: Math.max(24, Math.min(108, n.pitch + semitones)),
    }));
    commitProject(next, `Transposed '${c.name}' by ${semitones > 0 ? '+' : ''}${semitones} st`, true);
  };

  const scaleMidiClipSpeed = (factor: number, pushUndo = true) => {
    if (!project || !track || !clip || clip.type !== 'midi' || factor <= 0.1) return;
    const next = structuredClone(project);
    const t = next.tracks.find((x) => x.id === track.id);
    const c = t?.clips.find((x) => x.id === clip.id);
    if (!c) return;
    const prevRate = c.playback_rate ?? 1.0;
    const ratio = prevRate / factor; // >1 slows down (longer), <1 speeds up (shorter)
    c.notes = c.notes.map((n) => ({
      ...n,
      start_beat: Math.max(0, Number((n.start_beat * ratio).toFixed(4))),
      duration_beat: Math.max(0.06, Number((n.duration_beat * ratio).toFixed(4))),
    }));
    c.duration_beats = Math.max(0.5, Number((c.duration_beats * ratio).toFixed(4)));
    c.playback_rate = factor;
    commitProject(next, `Scaled '${c.name}' speed to ${factor.toFixed(2)}x`, pushUndo);
  };

  const reverseMidiClipNotes = () => {
    if (!project || !track || !clip || clip.type !== 'midi') return;
    const next = structuredClone(project);
    const t = next.tracks.find((x) => x.id === track.id);
    const c = t?.clips.find((x) => x.id === clip.id);
    if (!c) return;
    const total = Math.max(0.5, c.duration_beats);
    c.notes = c.notes
      .map((n) => ({
        ...n,
        start_beat: Math.max(0, Number((total - (n.start_beat + n.duration_beat)).toFixed(3))),
      }))
      .sort((a, b) => a.start_beat - b.start_beat);
    c.reversed = !c.reversed;
    commitProject(next, `Reversed notes in '${c.name}'`, true);
  };

  const bounceAndReverseMidi = async () => {
    if (!track || !clip || clip.type !== 'midi') return;
    const res = await bounceMidiClip(track.id, clip.id);
    if (!res) return;
    const latest = useDawStore.getState().project;
    if (!latest) return;
    const next = structuredClone(latest);
    const bt = next.tracks.find((x) => x.id === res.track.id);
    const bc = bt?.clips.find((x) => x.id === res.clip.id);
    if (bc) {
      bc.reversed = true;
      await commitProject(next, `Bounced & reversed audio waveform for '${clip.name}'`, true);
    }
  };

  const selectPresetTile = (p: VoiceChangerPresetMeta) => {
    setVcMode(p.id);
    setVcPitch(p.pitch);
    setVcFormant(p.formant);
    setVcStrength(p.strength);
    setVcIntensity(p.intensity);
  };

  const handleApplyVoiceChanger = async (overrideMode?: string) => {
    if (!track || !clip) return;
    const mode = overrideMode ?? vcMode;
    const enabled = mode !== 'off' && mode !== 'original';

    let targetTrackId = track.id;
    let targetClipId = clip.id;

    // Seamless workflow: if user applies Voice Changer on a MIDI clip, bounce it to Audio automatically!
    if (clip.type === 'midi') {
      const bounced = await bounceMidiClip(track.id, clip.id);
      if (!bounced) return;
      targetTrackId = bounced.track.id;
      targetClipId = bounced.clip.id;
    }

    await processVocalClip(targetTrackId, targetClipId, {
      voice_changer: {
        enabled,
        mode: enabled ? mode : 'off',
        strength: vcStrength,
        pitch_shift_st: vcPitch,
        formant_shift_st: vcFormant,
        intensity: vcIntensity,
      },
      apply_to_all: applyToAll,
    });
  };

  const tabs: Array<{ id: InspectorTab; label: string; icon: React.ReactNode }> = [
    { id: 'basic', label: tr ? 'Temel' : 'Basic', icon: <Sliders className="w-3 h-3" /> },
    { id: 'fx', label: tr ? 'Efekt' : 'FX', icon: <Waves className="w-3 h-3" /> },
    { id: 'voice_changer', label: tr ? 'Ses' : 'Voice', icon: <Wand2 className="w-3 h-3" /> },
    { id: 'speed', label: tr ? 'Hız' : 'Speed', icon: <Gauge className="w-3 h-3" /> },
    { id: 'instrument', label: tr ? 'Enstr.' : 'Inst', icon: <Sparkles className="w-3 h-3" /> },
  ];

  const revMod = getFx('reverb');
  const delMod = getFx('delay');
  const eqMod = getFx('eq');
  const choMod = getFx('chorus');
  const satMod = getFx('saturation');
  const compMod = getFx('compressor');
  const activeFxCount = (track?.fx || []).filter((m) => m.enabled).length;

  const rightWidth = useWorkspaceStore((s) => s.rightInspectorWidth);

  if (!embeddedInDock && !showInspector) return null;

  return (
    <aside
      data-tour="pro-inspector"
      style={embeddedInDock ? undefined : { width: rightWidth }}
      className={
        embeddedInDock
          ? 'w-full h-full flex flex-col overflow-hidden'
          : 'shrink-0 virgo-panel border-l border-[var(--v-border)] flex flex-col h-full overflow-hidden virgo-slide-right'
      }
    >
      {/* Top Header */}
      <div className="px-3 py-2 border-b border-[var(--v-border)] flex items-center justify-between gap-2 shrink-0">
        <div className="min-w-0">
          <div className="text-[10px] uppercase tracking-wider text-[var(--v-primary-yellow)] font-mono">
            {tr ? 'Özellikler & Efektler' : 'Properties & Effects'}
          </div>
          <div className="text-xs font-semibold text-white truncate">
            {clip ? `${clip.name}` : track?.name || (tr ? 'Seçim Yok' : 'No Selection')}
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={() => (isPlaying ? pause() : play())}
            className={`studio-btn px-2 ${isPlaying ? 'border-amber-400/70 text-amber-300' : 'text-emerald-300'}`}
            title="Play / Pause to hear edits live"
          >
            {isPlaying ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
          </button>
          <button
            onClick={() => undo()}
            disabled={!canUndo}
            className="studio-btn px-2 disabled:opacity-35"
            title="Undo (Ctrl+Z)"
          >
            <Undo2 className="w-3 h-3" />
          </button>
          <button
            onClick={() => setShowInspector(false)}
            className="p-1 text-slate-400 hover:text-white"
            title="Collapse Properties Panel"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* 5-Tab Inspector Top Bar */}
      <div className="px-2 pt-2 pb-1.5 border-b border-[var(--v-border-soft)] grid grid-cols-5 gap-1 shrink-0 bg-[#0b0f18]/60">
        {tabs.map((t) => (
          <button
            key={t.id}
            onClick={() => setInspectorTab(t.id)}
            className={`py-1.5 px-1 rounded text-[10px] font-medium flex items-center justify-center gap-1 min-w-0 transition-all border relative ${
              inspectorTab === t.id
                ? 'bg-[var(--v-elevated)] text-cyan-300 border-cyan-400/60 shadow-[0_0_8px_rgba(34,211,238,0.2)]'
                : 'text-slate-400 border-transparent hover:text-slate-200 hover:bg-white/5'
            }`}
          >
            <span className="shrink-0">{t.icon}</span>
            <span className="truncate">{t.label}</span>
            {t.id === 'fx' && activeFxCount > 0 && (
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 absolute top-1 right-1" />
            )}
          </button>
        ))}
      </div>

      {/* Tab Body */}
      {inspectorTab === 'instrument' ? (
        <div className="flex-1 min-h-0 overflow-hidden">
          <InstrumentInspector embedded />
        </div>
      ) : !project || !track ? (
        <div className="p-4 text-xs text-slate-500">Select any clip or track on the timeline to edit its properties.</div>
      ) : (
        <div className="flex-1 overflow-y-auto p-3 space-y-3 text-xs">
          {/* ==================== 1. BASIC TAB ==================== */}
          {inspectorTab === 'basic' && (
            <>
              {clip ? (
                <>
                  <div className="bg-[#0d111b] border border-[var(--v-border-soft)] rounded p-2.5 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-mono uppercase text-cyan-300">
                        {clip.type === 'midi' ? 'MIDI Stem Clip' : 'Audio Waveform Clip'}
                      </span>
                      <span className="text-[10px] font-mono text-slate-400">
                        Start {clip.start_beat.toFixed(1)}b · Len {clip.duration_beats.toFixed(1)}b
                      </span>
                    </div>
                    <input
                      type="text"
                      value={clip.name}
                      onChange={(e) => patchClip({ name: e.target.value }, 'Renamed clip', false)}
                      className="studio-input w-full text-xs"
                    />
                    <div className="grid grid-cols-4 gap-1 pt-0.5">
                      <button onClick={() => splitSelectedClipAtPlayhead()} className="studio-btn justify-center text-[10px] px-1">
                        <Scissors className="w-3 h-3" /> Split
                      </button>
                      <button onClick={() => duplicateSelectedClip()} className="studio-btn justify-center text-[10px] px-1">
                        <Copy className="w-3 h-3" /> Dup
                      </button>
                      <button
                        onClick={() => patchClip({ muted: !clip.muted }, 'Toggled clip mute')}
                        className={`studio-btn justify-center text-[10px] px-1 ${clip.muted ? 'border-amber-400 text-amber-300' : ''}`}
                      >
                        {clip.muted ? <Volume2 className="w-3 h-3" /> : <VolumeX className="w-3 h-3" />}
                        {clip.muted ? 'On' : 'Mute'}
                      </button>
                      <button
                        onClick={() => deleteSelectedClip()}
                        className="studio-btn justify-center text-[10px] px-1 text-rose-300 hover:bg-rose-500/15"
                        title="Delete Clip"
                      >
                        <Trash2 className="w-3 h-3" /> Del
                      </button>
                    </div>
                  </div>

                  {/* Volume & Fades (works on MIDI AND Audio!) */}
                  <div className="bg-[#0d111b] border border-[var(--v-border-soft)] rounded p-2.5 space-y-2">
                    <div className="text-[10px] font-mono uppercase text-emerald-300">Loudness &amp; Fades</div>
                    <div>
                      <div className="flex justify-between text-[11px] mb-0.5">
                        <span className="text-slate-300">Clip Volume</span>
                        <span className="font-mono text-cyan-300">{Math.round((clip.gain ?? 1) * 100)}%</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={2}
                        step={0.02}
                        value={clip.gain ?? 1}
                        onChange={(e) => patchClip({ gain: Number(e.target.value) }, 'Adjusted clip volume', false)}
                        className="w-full h-1.5"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <div className="flex justify-between text-[10px] mb-0.5">
                          <span className="text-slate-400">Fade In</span>
                          <span className="font-mono text-slate-300">{(clip.fade_in_beats || 0).toFixed(1)}b</span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={Math.min(8, clip.duration_beats * 0.5)}
                          step={0.1}
                          value={clip.fade_in_beats || 0}
                          onChange={(e) => patchClip({ fade_in_beats: Number(e.target.value) }, 'Adjusted fade in', false)}
                          className="w-full h-1"
                        />
                      </div>
                      <div>
                        <div className="flex justify-between text-[10px] mb-0.5">
                          <span className="text-slate-400">Fade Out</span>
                          <span className="font-mono text-slate-300">{(clip.fade_out_beats || 0).toFixed(1)}b</span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={Math.min(8, clip.duration_beats * 0.5)}
                          step={0.1}
                          value={clip.fade_out_beats || 0}
                          onChange={(e) => patchClip({ fade_out_beats: Number(e.target.value) }, 'Adjusted fade out', false)}
                          className="w-full h-1"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Audio Vocal Polish: Noise Cancellation & Auto-Tune (Right in Properties!) */}
                  {clip.type === 'audio' && (
                    <div className="bg-[#0d111b] border border-sky-500/40 rounded p-2.5 space-y-2.5">
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-mono uppercase text-sky-300">
                          Noise Reduction &amp; Auto-Tune
                        </span>
                        <button
                          onClick={() => patchClip({ use_processed: !clip.use_processed }, 'Toggled Raw/Processed A/B', false)}
                          className={`px-1.5 py-0.5 rounded text-[9.5px] font-mono border ${
                            clip.use_processed
                              ? 'bg-emerald-500/20 border-emerald-400/60 text-emerald-200'
                              : 'bg-amber-500/20 border-amber-400/60 text-amber-200'
                          }`}
                          title="Compare processed vocal vs untouched raw mic recording"
                        >
                          {clip.use_processed ? 'Processed' : 'Raw Take'}
                        </button>
                      </div>

                      {/* Background Noise Removal */}
                      <div>
                        <div className="flex justify-between text-[10.5px] mb-0.5">
                          <span className="text-slate-300">Clean Background Noise</span>
                          <span className="font-mono text-emerald-300">{Math.round(denoiseAmt * 100)}%</span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={1}
                          step={0.05}
                          value={denoiseAmt}
                          onChange={(e) => setDenoiseAmt(Number(e.target.value))}
                          className="w-full h-1.5"
                        />
                      </div>

                      {/* Auto-Tune Style Pills */}
                      <div>
                        <div className="flex justify-between text-[10.5px] mb-1">
                          <span className="text-slate-300">Auto-Tune ({project.transport.key} {project.transport.scale})</span>
                          <span className="font-mono text-sky-300">{atPreset === 'off' ? 'Off' : Math.round(atStrength * 100) + '%'}</span>
                        </div>
                        <div className="grid grid-cols-4 gap-1">
                          {(
                            [
                              ['off', 'Off'],
                              ['folk_gentle', 'Gentle'],
                              ['transparent', 'Natural'],
                              ['hard_tune', 'Hard'],
                            ] as const
                          ).map(([id, lbl]) => (
                            <button
                              key={id}
                              onClick={() => setAtPreset(id)}
                              className={`py-1 rounded text-[10px] font-medium border transition-colors ${
                                atPreset === id
                                  ? 'bg-sky-500/25 border-sky-400 text-white'
                                  : 'bg-[#141926] border-[#263046] text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              {lbl}
                            </button>
                          ))}
                        </div>
                        {atPreset !== 'off' && (
                          <input
                            type="range"
                            min={0.15}
                            max={1}
                            step={0.05}
                            value={atStrength}
                            onChange={(e) => setAtStrength(Number(e.target.value))}
                            className="w-full h-1 mt-1.5"
                            title="Auto-Tune Strength"
                          />
                        )}
                      </div>

                      <div className="flex gap-1.5">
                        <button
                          onClick={() => handleApplyVocalPolish()}
                          disabled={!!busyLabel}
                          className="studio-btn flex-1 justify-center py-1.5 bg-gradient-to-r from-sky-400 to-emerald-400 text-black font-bold border-transparent disabled:opacity-40"
                        >
                          <Sparkles className="w-3.5 h-3.5" /> Apply Denoise &amp; Auto-Tune
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Pitch / Transpose & Feel (MIDI) */}
                  {clip.type === 'midi' && (
                    <div className="bg-[#0d111b] border border-[var(--v-border-soft)] rounded p-2.5 space-y-2">
                      <div className="text-[10px] font-mono uppercase text-violet-300 flex items-center gap-1.5">
                        <Music2 className="w-3 h-3" /> Pitch Transpose &amp; Feel
                      </div>
                      <div className="grid grid-cols-4 gap-1">
                        <button onClick={() => transposeMidiClip(-12)} className="studio-btn justify-center text-[10px] font-mono">-1 Oct</button>
                        <button onClick={() => transposeMidiClip(-1)} className="studio-btn justify-center text-[10px] font-mono">-1 st</button>
                        <button onClick={() => transposeMidiClip(1)} className="studio-btn justify-center text-[10px] font-mono">+1 st</button>
                        <button onClick={() => transposeMidiClip(12)} className="studio-btn justify-center text-[10px] font-mono">+1 Oct</button>
                      </div>
                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          onClick={() => humanizeMidi(track.id, clip.id)}
                          className="studio-btn justify-center text-[10px] text-violet-200 border-violet-500/40"
                        >
                          <Sparkles className="w-3 h-3" /> Humanize Feel
                        </button>
                        <button
                          onClick={() => bounceMidiClip(track.id, clip.id)}
                          disabled={!!busyLabel}
                          className="studio-btn justify-center text-[10px] text-emerald-200 border-emerald-500/40"
                        >
                          <Waves className="w-3 h-3" /> To Waveform
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Clip Color */}
                  <div className="bg-[#0d111b] border border-[var(--v-border-soft)] rounded p-2.5 space-y-1.5">
                    <div className="text-[10px] font-mono uppercase text-slate-400">Clip Color</div>
                    <div className="flex items-center gap-2 flex-wrap">
                      {CLIP_SWATCHES.map((sw) => (
                        <button
                          key={sw}
                          onClick={() => patchClip({ color: sw }, 'Recolored clip')}
                          className={`w-5 h-5 rounded-full border-2 transition-transform hover:scale-110 ${
                            (clip.color || track.color) === sw ? 'border-white scale-110' : 'border-transparent'
                          }`}
                          style={{ backgroundColor: sw }}
                        />
                      ))}
                    </div>
                  </div>
                </>
              ) : (
                <div className="bg-[#0d111b] border border-[var(--v-border-soft)] rounded p-3 text-slate-400">
                  Click any clip on the timeline to edit its volume, fades, pitch, color, or effects.
                </div>
              )}

              {/* Track Mix + Quick FX Jump */}
              <div className="bg-[#0d111b] border border-[var(--v-border-soft)] rounded p-2.5 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-mono uppercase text-amber-300">Track Channel · {track.name}</span>
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => updateTrackMixer(track.id, { mute: !track.mute })}
                      className={`px-1.5 py-0.5 rounded text-[9.5px] font-mono border ${track.mute ? 'bg-rose-500/30 border-rose-400 text-rose-200' : 'border-slate-700 text-slate-400'}`}
                    >
                      M
                    </button>
                    <button
                      onClick={() => updateTrackMixer(track.id, { solo: !track.solo })}
                      className={`px-1.5 py-0.5 rounded text-[9.5px] font-mono border ${track.solo ? 'bg-amber-500/30 border-amber-400 text-amber-200' : 'border-slate-700 text-slate-400'}`}
                    >
                      S
                    </button>
                  </div>
                </div>
                {[
                  ['Track Volume', track.volume, 0, 1.5, 0.02, (v: number) => updateTrackMixer(track.id, { volume: v }), `${Math.round(track.volume * 100)}%`],
                  ['Stereo Pan', track.pan, -1, 1, 0.05, (v: number) => updateTrackMixer(track.id, { pan: v }), track.pan === 0 ? 'Center' : track.pan < 0 ? `L ${Math.round(-track.pan * 100)}%` : `R ${Math.round(track.pan * 100)}%`],
                  ['Master Reverb Send', track.send_reverb, 0, 1, 0.02, (v: number) => updateTrackMixer(track.id, { send_reverb: v }), `${Math.round(track.send_reverb * 100)}%`],
                  ['Master Delay Send', track.send_delay, 0, 1, 0.02, (v: number) => updateTrackMixer(track.id, { send_delay: v }), `${Math.round(track.send_delay * 100)}%`],
                ].map(([label, val, min, max, step, fn, txt]) => (
                  <div key={String(label)}>
                    <div className="flex justify-between text-[10px] mb-0.5">
                      <span className="text-slate-400">{String(label)}</span>
                      <span className="font-mono text-slate-200">{String(txt)}</span>
                    </div>
                    <input
                      type="range"
                      min={Number(min)}
                      max={Number(max)}
                      step={Number(step)}
                      value={Number(val)}
                      onChange={(e) => (fn as (n: number) => void)(Number(e.target.value))}
                      className="w-full h-1"
                    />
                  </div>
                ))}
                <button
                  onClick={() => setInspectorTab('fx')}
                  className="studio-btn w-full justify-center text-[10.5px] border-cyan-400/50 text-cyan-200 bg-cyan-950/25 mt-1"
                >
                  <Waves className="w-3.5 h-3.5" /> Open Reverb, Echo, EQ &amp; FX ({activeFxCount} active)
                </button>
              </div>
            </>
          )}

          {/* ==================== 2. FX TAB (REVERB, DELAY, EQ, CHORUS, WARMTH, COMP) ==================== */}
          {inspectorTab === 'fx' && (
            <div className="space-y-2.5">
              {/* 1-Click Sound Vibes */}
              <div className="bg-[#0d111b] border border-[var(--v-border-soft)] rounded p-2.5 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-mono uppercase text-cyan-300">1-Click Sound Vibes</span>
                  <span className="text-[10px] text-slate-400">Works live on any track</span>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {FX_VIBE_PRESETS.map((v) => (
                    <button
                      key={v.id}
                      onClick={() => applyVibePreset(v)}
                      title={v.desc}
                      className="py-1.5 px-1 rounded border border-[#263046] bg-[#141926] hover:border-cyan-400/70 hover:text-cyan-200 text-[10.5px] font-medium text-slate-200 transition-colors"
                    >
                      {v.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* REVERB CARD */}
              <div className="bg-[#0d111b] border border-[var(--v-border-soft)] rounded p-2.5 space-y-2">
                <div className="flex items-center justify-between">
                  <label className="flex items-center gap-2 font-semibold text-sky-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={!!revMod?.enabled}
                      onChange={(e) => upsertTrackFx('reverb', e.target.checked)}
                    />
                    Reverb (Space &amp; Room)
                  </label>
                  <select
                    value={String(revMod?.params?.style || 'hall')}
                    onChange={(e) => upsertTrackFx('reverb', true, { style: e.target.value })}
                    className="studio-input py-0.5 text-[10px]"
                  >
                    <option value="room">Cozy Room</option>
                    <option value="plate">Studio Plate</option>
                    <option value="hall">Concert Hall</option>
                    <option value="cathedral">Cathedral</option>
                  </select>
                </div>
                {[
                  ['mix', 'Wet Mix', 0, 0.85, 0.02, (v: number) => `${Math.round(v * 100)}%`],
                  ['decay_s', 'Room Size / Decay', 0.4, 5.0, 0.1, (v: number) => `${v.toFixed(1)}s`],
                  ['damping', 'Warmth (Darker Tail)', 0.05, 0.9, 0.05, (v: number) => `${Math.round(v * 100)}%`],
                ].map(([k, l, mn, mx, st, fmt]) => {
                  const val = Number(revMod?.params?.[String(k)] ?? FX_DEFAULTS.reverb[String(k)]);
                  return (
                    <div key={String(k)}>
                      <div className="flex justify-between text-[10px]">
                        <span className="text-slate-400">{String(l)}</span>
                        <span className="font-mono text-sky-200">{(fmt as (n: number) => string)(val)}</span>
                      </div>
                      <input
                        type="range"
                        min={Number(mn)}
                        max={Number(mx)}
                        step={Number(st)}
                        value={val}
                        onChange={(e) => upsertTrackFx('reverb', true, { [String(k)]: Number(e.target.value) }, false)}
                        className="w-full h-1"
                      />
                    </div>
                  );
                })}
              </div>

              {/* ECHO / DELAY CARD */}
              <div className="bg-[#0d111b] border border-[var(--v-border-soft)] rounded p-2.5 space-y-2">
                <div className="flex items-center justify-between">
                  <label className="flex items-center gap-2 font-semibold text-emerald-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={!!delMod?.enabled}
                      onChange={(e) => upsertTrackFx('delay', e.target.checked)}
                    />
                    Echo / Delay
                  </label>
                  <select
                    value={String(delMod?.params?.division || '1/8D')}
                    onChange={(e) => upsertTrackFx('delay', true, { division: e.target.value })}
                    className="studio-input py-0.5 text-[10px]"
                  >
                    <option value="1/16">1/16 Fast</option>
                    <option value="1/8">1/8 Beat</option>
                    <option value="1/8D">1/8 Dotted</option>
                    <option value="1/4">1/4 Slow</option>
                  </select>
                </div>
                {[
                  ['mix', 'Echo Mix', 0, 0.8, 0.02, (v: number) => `${Math.round(v * 100)}%`],
                  ['feedback', 'Repeats (Feedback)', 0.05, 0.82, 0.02, (v: number) => `${Math.round(v * 100)}%`],
                ].map(([k, l, mn, mx, st, fmt]) => {
                  const val = Number(delMod?.params?.[String(k)] ?? FX_DEFAULTS.delay[String(k)]);
                  return (
                    <div key={String(k)}>
                      <div className="flex justify-between text-[10px]">
                        <span className="text-slate-400">{String(l)}</span>
                        <span className="font-mono text-emerald-200">{(fmt as (n: number) => string)(val)}</span>
                      </div>
                      <input
                        type="range"
                        min={Number(mn)}
                        max={Number(mx)}
                        step={Number(st)}
                        value={val}
                        onChange={(e) => upsertTrackFx('delay', true, { [String(k)]: Number(e.target.value) }, false)}
                        className="w-full h-1"
                      />
                    </div>
                  );
                })}
              </div>

              {/* EQ / TONE CARD */}
              <div className="bg-[#0d111b] border border-[var(--v-border-soft)] rounded p-2.5 space-y-2">
                <label className="flex items-center gap-2 font-semibold text-amber-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={!!eqMod?.enabled}
                    onChange={(e) => upsertTrackFx('eq', e.target.checked)}
                  />
                  Tone / Equalizer (EQ)
                </label>
                {[
                  ['low_gain_db', 'Bass (Low)', -12, 12, 0.5, ' dB'],
                  ['low_mid_gain_db', 'Body / Mud (320Hz)', -12, 12, 0.5, ' dB'],
                  ['high_mid_gain_db', 'Clarity (2.6kHz)', -12, 12, 0.5, ' dB'],
                  ['high_gain_db', 'Air / Treble', -12, 12, 0.5, ' dB'],
                  ['hpf_freq', 'Low-Cut Rumble', 20, 320, 5, ' Hz'],
                ].map(([k, l, mn, mx, st, unit]) => {
                  const val = Number(eqMod?.params?.[String(k)] ?? FX_DEFAULTS.eq[String(k)]);
                  return (
                    <div key={String(k)}>
                      <div className="flex justify-between text-[10px]">
                        <span className="text-slate-400">{String(l)}</span>
                        <span className="font-mono text-amber-200">
                          {val > 0 && unit === ' dB' ? '+' : ''}
                          {val.toFixed(unit === ' Hz' ? 0 : 1)}
                          {String(unit)}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={Number(mn)}
                        max={Number(mx)}
                        step={Number(st)}
                        value={val}
                        onChange={(e) => upsertTrackFx('eq', true, { [String(k)]: Number(e.target.value) }, false)}
                        className="w-full h-1"
                      />
                    </div>
                  );
                })}
              </div>

              {/* CHORUS & WARMTH & COMPRESSOR */}
              <div className="bg-[#0d111b] border border-[var(--v-border-soft)] rounded p-2.5 space-y-2.5">
                <label className="flex items-center justify-between font-semibold text-violet-300 cursor-pointer">
                  <span className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={!!choMod?.enabled}
                      onChange={(e) => upsertTrackFx('chorus', e.target.checked)}
                    />
                    Chorus / Stereo Width
                  </span>
                  <span className="font-mono text-[10px]">
                    {Math.round(Number(choMod?.params?.mix ?? FX_DEFAULTS.chorus.mix) * 100)}%
                  </span>
                </label>
                <input
                  type="range"
                  min={0}
                  max={0.85}
                  step={0.02}
                  value={Number(choMod?.params?.mix ?? FX_DEFAULTS.chorus.mix)}
                  onChange={(e) => upsertTrackFx('chorus', true, { mix: Number(e.target.value) }, false)}
                  className="w-full h-1"
                />

                <div className="border-t border-white/5 pt-2 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="flex items-center gap-2 font-semibold text-rose-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={!!satMod?.enabled}
                        onChange={(e) => upsertTrackFx('saturation', e.target.checked)}
                      />
                      Warmth / Distortion
                    </label>
                    <select
                      value={String(satMod?.params?.mode || 'warm_tape')}
                      onChange={(e) => upsertTrackFx('saturation', true, { mode: e.target.value })}
                      className="studio-input py-0.5 text-[10px]"
                    >
                      <option value="warm_tape">Warm Tape</option>
                      <option value="tube_amp">Tube Amp</option>
                      <option value="crunch">Crunch</option>
                    </select>
                  </div>
                  <input
                    type="range"
                    min={0.05}
                    max={0.95}
                    step={0.02}
                    value={Number(satMod?.params?.drive ?? FX_DEFAULTS.saturation.drive)}
                    onChange={(e) => upsertTrackFx('saturation', true, { drive: Number(e.target.value) }, false)}
                    className="w-full h-1"
                  />
                </div>

                <div className="border-t border-white/5 pt-2 space-y-1.5">
                  <label className="flex items-center justify-between font-semibold text-teal-300 cursor-pointer">
                    <span className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={!!compMod?.enabled}
                        onChange={(e) => upsertTrackFx('compressor', e.target.checked)}
                      />
                      Compressor (Smooth &amp; Punch)
                    </span>
                    <span className="font-mono text-[10px]">
                      {Number(compMod?.params?.threshold_db ?? FX_DEFAULTS.compressor.threshold_db).toFixed(0)} dB
                    </span>
                  </label>
                  <input
                    type="range"
                    min={-36}
                    max={-2}
                    step={1}
                    value={Number(compMod?.params?.threshold_db ?? FX_DEFAULTS.compressor.threshold_db)}
                    onChange={(e) => upsertTrackFx('compressor', true, { threshold_db: Number(e.target.value) }, false)}
                    className="w-full h-1"
                  />
                </div>
              </div>
            </div>
          )}

          {/* ==================== 3. VOICE CHANGER TAB (38 PRESETS — ALWAYS VISIBLE) ==================== */}
          {inspectorTab === 'voice_changer' && (
            <div className="space-y-3">
              {clip && clip.type === 'midi' && (
                <div className="bg-cyan-950/35 border border-cyan-500/40 rounded px-2.5 py-2 text-[10.5px] text-cyan-200 leading-snug">
                  <strong>MIDI Stem Selected:</strong> Pick any preset below and click <strong>Apply Effect</strong> — Virgo will automatically convert this stem to an audio waveform and apply the effect (Ctrl+Z reverts).
                </div>
              )}

              {/* Voice Changer Sub-tabs */}
              <div className="grid grid-cols-3 gap-1 bg-[#0b0f18] p-1 rounded border border-[var(--v-border-soft)]">
                {(
                  [
                    ['voice_filters', 'Voice Filters'],
                    ['voice_characters', 'Characters'],
                    ['speech_to_song', 'Speech to Song'],
                  ] as const
                ).map(([cid, label]) => (
                  <button
                    key={cid}
                    onClick={() => {
                      setVcCategory(cid);
                      setVcSearch('');
                    }}
                    className={`py-1 rounded text-[10px] font-medium transition-colors ${
                      vcCategory === cid && !vcSearch
                        ? 'bg-[#222a3c] text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {/* Apply to all + Search Bar */}
              <div className="flex items-center justify-between gap-2">
                <label className="flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    checked={applyToAll}
                    onChange={(e) => setApplyToAll(e.target.checked)}
                  />
                  <span>Apply to all</span>
                </label>
                <div className="relative flex-1">
                  <Search className="w-3 h-3 text-slate-500 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={vcSearch}
                    onChange={(e) => setVcSearch(e.target.value)}
                    placeholder="Search Echo, Deep, Cyber..."
                    className="studio-input w-full pl-7 py-1 text-[11px]"
                  />
                </div>
              </div>

              {/* 38-Preset Voice Changer Tile Grid */}
              <div className="grid grid-cols-3 gap-1.5 max-h-[248px] overflow-y-auto pr-0.5">
                {filteredPresets.map((p) => {
                  const active = vcMode === p.id;
                  return (
                    <button
                      key={p.id}
                      onClick={() => selectPresetTile(p)}
                      title={p.desc}
                      className={`h-14 px-1.5 rounded-md border text-[10.5px] font-medium flex flex-col items-center justify-center text-center leading-tight transition-all ${
                        active
                          ? 'bg-cyan-500/15 border-cyan-400 text-white shadow-[0_0_10px_rgba(34,211,238,0.28)]'
                          : 'bg-[#171c28] border-[#262f42] text-slate-300 hover:border-slate-500 hover:bg-[#1e2536]'
                      }`}
                    >
                      <span className="line-clamp-2">{p.name}</span>
                    </button>
                  );
                })}
              </div>

              {/* Tweak Sliders */}
              <div className="bg-[#0d111b] border border-[var(--v-border-soft)] rounded p-2.5 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-mono uppercase text-cyan-300">Tweak Preset</span>
                  <span className="text-[10px] text-slate-300 font-mono">
                    {presets.find((x) => x.id === vcMode)?.name || vcMode}
                  </span>
                </div>

                {[
                  ['Strength', vcStrength, 0, 1, 0.02, setVcStrength, `${Math.round(vcStrength * 100)}%`],
                  ['Pitch', vcPitch, -12, 12, 0.5, setVcPitch, `${vcPitch > 0 ? '+' : ''}${vcPitch.toFixed(1)} st`],
                  ['Timbre', vcFormant, -12, 12, 0.5, setVcFormant, `${vcFormant > 0 ? '+' : ''}${vcFormant.toFixed(1)}`],
                  ['Quantity', vcIntensity, 0, 1, 0.02, setVcIntensity, `${Math.round(vcIntensity * 100)}%`],
                ].map(([label, val, mn, mx, st, setter, display]) => (
                  <div key={String(label)}>
                    <div className="flex justify-between text-[10.5px] mb-0.5">
                      <span className="text-slate-300">{String(label)}</span>
                      <span className="font-mono text-cyan-300">{String(display)}</span>
                    </div>
                    <input
                      type="range"
                      min={Number(mn)}
                      max={Number(mx)}
                      step={Number(st)}
                      value={Number(val)}
                      onChange={(e) => (setter as (n: number) => void)(Number(e.target.value))}
                      className="w-full h-1.5"
                    />
                  </div>
                ))}

                <div className="flex gap-1.5 pt-1">
                  <button
                    onClick={() => handleApplyVoiceChanger()}
                    disabled={!!busyLabel || !clip}
                    className="studio-btn flex-1 justify-center py-1.5 bg-gradient-to-r from-cyan-400 to-emerald-400 text-black font-bold border-transparent disabled:opacity-40"
                  >
                    <Wand2 className="w-3.5 h-3.5" />
                    {clip?.type === 'midi' ? 'Bounce & Apply' : 'Apply Effect'}
                  </button>
                  <button
                    onClick={() => {
                      setVcMode('off');
                      setVcPitch(0);
                      setVcFormant(0);
                      setVcStrength(1);
                      setVcIntensity(0);
                      if (clip?.type === 'audio') void handleApplyVoiceChanger('off');
                    }}
                    disabled={!!busyLabel || !clip}
                    className="studio-btn px-2.5 text-slate-300 disabled:opacity-40"
                    title="Reset back to Original"
                  >
                    Reset
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* ==================== 4. SPEED & REVERSE TAB (WORKS ON MIDI AND AUDIO!) ==================== */}
          {inspectorTab === 'speed' && (
            <div className="space-y-3">
              {!clip ? (
                <div className="bg-[#0d111b] border border-[var(--v-border-soft)] rounded p-3 text-slate-400">
                  Select any MIDI or Audio clip on the timeline to change speed or reverse it.
                </div>
              ) : (
                <>
                  <div className="bg-[#0d111b] border border-[var(--v-border-soft)] rounded p-3 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-mono uppercase text-amber-300">
                        {clip.type === 'midi' ? 'MIDI Tempo Scale' : 'Audio Playback Speed'}
                      </span>
                      <span className="font-mono text-sm font-bold text-white">
                        {(clip.playback_rate ?? 1.0).toFixed(2)}x
                      </span>
                    </div>

                    <input
                      type="range"
                      min={0.25}
                      max={3.0}
                      step={0.05}
                      value={clip.playback_rate ?? 1.0}
                      onChange={(e) => {
                        const nextRate = Number(e.target.value);
                        if (clip.type === 'midi') {
                          scaleMidiClipSpeed(nextRate, false);
                        } else {
                          patchClip({ playback_rate: nextRate }, `Set speed to ${nextRate.toFixed(2)}x`, false);
                        }
                      }}
                      onMouseUp={(e) => {
                        const finalRate = Number((e.target as HTMLInputElement).value);
                        if (clip.type !== 'midi') {
                          patchClip({ playback_rate: finalRate }, `Set speed to ${finalRate.toFixed(2)}x`, true);
                        }
                      }}
                      className="w-full h-1.5"
                    />

                    <div className="grid grid-cols-6 gap-1">
                      {[0.5, 0.75, 1.0, 1.25, 1.5, 2.0].map((r) => (
                        <button
                          key={r}
                          onClick={() =>
                            clip.type === 'midi'
                              ? scaleMidiClipSpeed(r)
                              : patchClip({ playback_rate: r }, `Set speed to ${r}x`)
                          }
                          className={`py-1 rounded text-[10px] font-mono border ${
                            Math.abs((clip.playback_rate ?? 1) - r) < 0.02
                              ? 'bg-amber-500/25 border-amber-400 text-amber-200'
                              : 'bg-[#151a26] border-[#262f42] text-slate-300 hover:border-slate-500'
                          }`}
                        >
                          {r}x
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="bg-[#0d111b] border border-[var(--v-border-soft)] rounded p-3 space-y-2">
                    <div className="text-[10px] font-mono uppercase text-cyan-300">Reverse &amp; Fades</div>
                    {clip.type === 'audio' ? (
                      <button
                        onClick={() => patchClip({ reversed: !clip.reversed }, `Toggled reverse on '${clip.name}'`)}
                        className={`studio-btn w-full justify-center py-2 ${
                          clip.reversed
                            ? 'bg-amber-500/20 border-amber-400 text-amber-200 font-semibold'
                            : 'border-slate-600 text-slate-200'
                        }`}
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        {clip.reversed ? 'Reversed (Click for Forward)' : 'Reverse Audio Clip'}
                      </button>
                    ) : (
                      <div className="space-y-1.5">
                        <button
                          onClick={reverseMidiClipNotes}
                          className="studio-btn w-full justify-center py-1.5 border-cyan-400/50 text-cyan-200"
                        >
                          <RotateCcw className="w-3.5 h-3.5" /> Reverse MIDI Melody Notes
                        </button>
                        <button
                          onClick={bounceAndReverseMidi}
                          disabled={!!busyLabel}
                          className="studio-btn w-full justify-center py-1.5 border-amber-400/50 text-amber-200"
                        >
                          <Waves className="w-3.5 h-3.5" /> Bounce &amp; Reverse Sound Swell
                        </button>
                      </div>
                    )}

                    <div className="grid grid-cols-3 gap-1.5 pt-1">
                      <button
                        onClick={() => patchClip({ fade_in_beats: 0, fade_out_beats: 0 }, 'Cleared fades')}
                        className="studio-btn justify-center text-[10px]"
                      >
                        No Fade
                      </button>
                      <button
                        onClick={() => patchClip({ fade_in_beats: 1, fade_out_beats: 1 }, 'Applied 1-beat fades')}
                        className="studio-btn justify-center text-[10px]"
                      >
                        Soft 1b
                      </button>
                      <button
                        onClick={() => patchClip({ fade_in_beats: 2, fade_out_beats: 4 }, 'Applied cinematic fades')}
                        className="studio-btn justify-center text-[10px]"
                      >
                        Smooth 2/4b
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </aside>
  );
};
