import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  ArrowRightToLine,
  AudioLines,
  ChevronDown,
  ChevronUp,
  Copy,
  Disc3,
  Edit3,
  Flag,
  FolderPlus,
  Gauge,
  GripVertical,
  Layers,
  Link2,
  Maximize2,
  Mic,
  MousePointer2,
  Music,
  Paintbrush,
  Plus,
  RotateCcw,
  Scissors,
  Sliders,
  SlidersHorizontal,
  Snowflake,
  Sparkles,
  Trash2,
  Unlink,
  Upload,
  Volume2,
  VolumeX,
  Wand2,
  Waves,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useDawStore } from '../store/useDawStore';
import { usePlaybackStore } from '../store/usePlaybackStore';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { useDragStore } from '../store/useDragStore';
import { virgoBridge } from '../ipc/virgoBridge';
import { AutomationPoint, Clip, TempoChange, Track } from '../types/daw';
import { useI18n } from '../data/i18n';
import { PortalPopover } from './PortalPopover';
import { evaluateAutomationCurve, useAutomateParamMenu } from './AutomateParamMenu';

const MARKER_PRESETS: Array<{ name: string; color: string }> = [
  { name: 'Intro', color: '#38bdf8' },
  { name: 'Verse', color: '#4ade80' },
  { name: 'Pre-Chorus', color: '#a855f7' },
  { name: 'Chorus', color: '#facc15' },
  { name: 'Bridge', color: '#f472b6' },
  { name: 'Drop', color: '#fb923c' },
  { name: 'Outro', color: '#94a3b8' },
];

const FX_AUTO_PARAMS: Record<string, Array<[string, string]>> = {
  eq: [
    ['hpf_freq', 'HPF Hz'],
    ['low_gain_db', 'Low dB'],
    ['low_mid_gain_db', 'Low-Mid dB'],
    ['high_mid_gain_db', 'High-Mid dB'],
    ['high_gain_db', 'Air dB'],
  ],
  compressor: [
    ['threshold_db', 'Threshold'],
    ['ratio', 'Ratio'],
    ['makeup_db', 'Makeup'],
  ],
  saturation: [
    ['drive', 'Drive'],
    ['tone', 'Tone'],
    ['mix', 'Mix'],
  ],
  chorus: [
    ['rate_hz', 'Rate'],
    ['depth_ms', 'Depth'],
    ['stereo_width', 'Width'],
    ['mix', 'Mix'],
  ],
  delay: [
    ['feedback', 'Feedback'],
    ['filter_hz', 'Tone'],
    ['mix', 'Mix'],
  ],
  reverb: [
    ['decay_s', 'Decay'],
    ['damping', 'Damping'],
    ['mix', 'Mix'],
  ],
  limiter: [
    ['threshold_db', 'Threshold'],
    ['ceiling_db', 'Ceiling'],
  ],
};

function buildAutomationGroups(track: Track, activeTarget: string) {
  const mixer: Array<{ value: string; label: string }> = [
    { value: 'volume', label: 'Volume' },
    { value: 'pan', label: 'Pan' },
    { value: 'filter_cutoff', label: 'Filter Cutoff' },
    { value: 'reverb_send', label: 'Reverb Send' },
    { value: 'delay_send', label: 'Delay Send' },
  ];

  const synth: Array<{ value: string; label: string }> =
    track.instrument.engine === 'synth'
      ? [
          { value: 'synth:filter_resonance', label: 'Synth · Resonance' },
          { value: 'synth:lfo_depth', label: 'Synth · LFO Depth' },
          { value: 'synth:lfo_rate', label: 'Synth · LFO Rate' },
          { value: 'synth:osc2_mix', label: 'Synth · Osc2 Mix' },
          { value: 'synth:fm_index', label: 'Synth · FM Index' },
          { value: 'synth:wavetable_pos', label: 'Synth · WT Morph' },
          { value: 'synth:attack', label: 'Synth · Attack' },
          { value: 'synth:release', label: 'Synth · Release' },
          { value: 'synth:gain', label: 'Synth · Gain' },
        ]
      : [];

  const fx: Array<{ value: string; label: string }> = [];
  for (const mod of track.fx || []) {
    const params = FX_AUTO_PARAMS[mod.type] || [['mix', 'Mix']];
    for (const [pk, pl] of params) {
      fx.push({ value: `fx:${mod.id}:${pk}`, label: `${mod.type.toUpperCase()} · ${pl}` });
    }
  }

  const plugins: Array<{ value: string; label: string }> = [];
  const slots: Array<{ id: string; name: string }> = (track as any).plugin_slots || [];
  for (const sl of slots) {
    plugins.push({ value: `plugin:${sl.id}:0`, label: `${sl.name} · Param 0` });
  }

  // Ensure any existing automation lane targets or the active target are always selectable
  const seen = new Set([...mixer, ...synth, ...fx, ...plugins].map((o) => o.value));
  const extra: Array<{ value: string; label: string }> = [];
  for (const lane of track.automation || []) {
    if (!seen.has(lane.target)) {
      seen.add(lane.target);
      extra.push({ value: lane.target, label: lane.target });
    }
  }
  if (activeTarget && !seen.has(activeTarget)) {
    extra.push({ value: activeTarget, label: activeTarget });
  }

  return { mixer, synth, fx, plugins, extra };
}

function buildCurvedAutomationPath(
  points: AutomationPoint[],
  pxPerBeat: number,
  timelineWidth: number,
  laneH = 56
): { lineD: string; areaD: string } {
  if (!points.length) return { lineD: '', areaD: '' };
  const sorted = [...points].sort((a, b) => a.beat - b.beat);
  const topPad = 5;
  const usableH = laneH - 10;
  const toY = (v: number) => topPad + (1 - Math.max(0, Math.min(1, v))) * usableH;

  const firstX = sorted[0].beat * pxPerBeat;
  const firstY = toY(sorted[0].value);
  let lineD = `M 0 ${firstY.toFixed(1)} L ${firstX.toFixed(1)} ${firstY.toFixed(1)}`;
  for (let i = 0; i < sorted.length - 1; i++) {
    const p0 = sorted[i];
    const p1 = sorted[i + 1];
    const x0 = p0.beat * pxPerBeat;
    const x1 = p1.beat * pxPerBeat;
    const curve = p0.curve ?? 0;
    if (Math.abs(curve) < 1e-3) {
      lineD += ` L ${x1.toFixed(1)} ${toY(p1.value).toFixed(1)}`;
    } else {
      const steps = 14;
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        const shaped = evaluateAutomationCurve(t, curve);
        const sx = x0 + (x1 - x0) * t;
        const sy = toY(p0.value + (p1.value - p0.value) * shaped);
        lineD += ` L ${sx.toFixed(1)} ${sy.toFixed(1)}`;
      }
    }
  }
  const lastY = toY(sorted[sorted.length - 1].value);
  lineD += ` L ${timelineWidth.toFixed(1)} ${lastY.toFixed(1)}`;
  const areaD = `${lineD} L ${timelineWidth.toFixed(1)} ${laneH} L 0 ${laneH} Z`;
  return { lineD, areaD };
}

function formatTimecode(beat: number, bpm: number): string {
  const sec = Math.max(0, beat * (60 / Math.max(20, bpm)));
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function gainToDbLabel(vol: number): string {
  if (vol <= 0.005) return '-∞ dB';
  const db = 20 * Math.log10(vol);
  return `${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`;
}

/** High-precision studio SVG MIDI clip renderer (auto-scaled to actual note pitch range). */
const MidiClipPreview: React.FC<{ clip: Clip; color: string; isSelected: boolean }> = React.memo(
  ({ clip, color, isSelected }) => {
    const { minP, spanP } = useMemo(() => {
      if (!clip.notes.length) return { minP: 48, spanP: 24 };
      let lo = 127;
      let hi = 0;
      for (const n of clip.notes) {
        if (n.pitch < lo) lo = n.pitch;
        if (n.pitch > hi) hi = n.pitch;
      }
      const padLo = Math.max(0, lo - 3);
      const padHi = Math.min(127, hi + 3);
      return { minP: padLo, spanP: Math.max(12, padHi - padLo) };
    }, [clip.notes]);

    const dur = Math.max(0.5, clip.duration_beats);
    const barH = Math.max(4.5, Math.min(11, 88 / Math.max(6, spanP * 0.72)));

    return (
      <svg
        viewBox="0 0 1000 100"
        preserveAspectRatio="none"
        className="w-full h-full block pointer-events-none"
      >
        {/* Subtle studio pitch reference hairlines */}
        <line x1="0" y1="25" x2="1000" y2="25" stroke="rgba(255,255,255,0.06)" strokeWidth="0.8" />
        <line x1="0" y1="50" x2="1000" y2="50" stroke="rgba(255,255,255,0.09)" strokeWidth="0.8" />
        <line x1="0" y1="75" x2="1000" y2="75" stroke="rgba(255,255,255,0.06)" strokeWidth="0.8" />

        {clip.notes.map((n) => {
          const x = (n.start_beat / dur) * 1000;
          const w = Math.max(5, (n.duration_beat / dur) * 1000);
          const normY = (n.pitch - minP) / spanP;
          const y = Math.max(3, Math.min(100 - barH - 2, (1 - normY) * (92 - barH) + 4));
          const velAlpha = 0.45 + (Math.max(1, Math.min(127, n.velocity)) / 127) * 0.55;
          return (
            <g key={n.id}>
              <rect
                x={x}
                y={y}
                width={w}
                height={barH}
                rx="2"
                fill={color}
                fillOpacity={isSelected ? Math.min(1, velAlpha + 0.12) : velAlpha}
              />
              {/* Crisp upper bevel sheen for pro piano-roll look */}
              <rect
                x={x}
                y={y}
                width={w}
                height={Math.min(1.8, barH * 0.35)}
                rx="1"
                fill="#ffffff"
                fillOpacity={0.28 * velAlpha}
              />
            </g>
          );
        })}
      </svg>
    );
  }
);

/** Studio symmetrical mirror waveform renderer for audio / vocal stems. */
const AudioWaveformPreview: React.FC<{ clip: Clip; color: string }> = React.memo(({ clip, color }) => {
  const peaks = clip.waveform_peaks;
  const polyPoints = useMemo(() => {
    if (!peaks || peaks.length === 0) return '';
    const count = peaks.length;
    const top: string[] = [];
    const bot: string[] = [];
    for (let i = 0; i < count; i++) {
      const x = (i / Math.max(1, count - 1)) * 1000;
      const amp = Math.max(2, Math.min(46, peaks[i] * 46));
      top.push(`${x.toFixed(1)},${(50 - amp).toFixed(1)}`);
      bot.unshift(`${x.toFixed(1)},${(50 + amp).toFixed(1)}`);
    }
    return [...top, ...bot].join(' ');
  }, [peaks]);

  const dur = Math.max(0.25, clip.duration_beats);
  const fiX = Math.min(450, ((clip.fade_in_beats || 0) / dur) * 1000);
  const foX = Math.min(450, ((clip.fade_out_beats || 0) / dur) * 1000);

  if (!peaks || peaks.length === 0) {
    return (
      <div className="w-full h-full flex items-center justify-center text-[10px] text-slate-400 gap-1.5">
        <Waves className="w-3.5 h-3.5 opacity-70" />
        <span className="font-mono tracking-wide">Audio Stem</span>
      </div>
    );
  }

  return (
    <svg viewBox="0 0 1000 100" preserveAspectRatio="none" className="w-full h-full block pointer-events-none">
      {/* Center zero-crossing axis */}
      <line x1="0" y1="50" x2="1000" y2="50" stroke="rgba(255,255,255,0.16)" strokeWidth="1" />
      <polygon points={polyPoints} fill={color} fillOpacity="0.58" stroke={color} strokeWidth="1.2" strokeOpacity="0.95" />
      {/* Fade-in / fade-out translucent shading */}
      {fiX > 4 && (
        <polygon points={`0,0 ${fiX},0 0,100`} fill="rgba(0,0,0,0.42)" />
      )}
      {foX > 4 && (
        <polygon points={`1000,0 ${1000 - foX},0 1000,100`} fill="rgba(0,0,0,0.42)" />
      )}
    </svg>
  );
});

export const ArrangementView: React.FC = () => {
  const {
    project,
    selectedTrackId,
    selectedClipId,
    isPlaying,
    selectTrack,
    seek,
    addTrack,
    deleteTrack,
    updateTrackMixer,
    createTrackGroup,
    assignTrackToGroup,
    toggleGroupMute,
    toggleGroupSolo,
    toggleGroupCollapsed,
    deleteTrackGroup,
    commitProject,
    setActiveBottomTab,
    updateTransport,
    setInspectorTab,
    showInspector,
    setShowInspector,
    arrangementTool,
    setArrangementTool,
    importExternalAudioFile,
    bounceMidiClip,
    splitSelectedClipAtPlayhead,
    duplicateSelectedClip: duplicateSelectedClipAction,
    deleteSelectedClip: deleteSelectedClipAction,
    addMarker,
    deleteMarker,
    runTimeRangeOp,
    toggleTrackFreeze,
    setTempoMap,
    notify,
  } = useDawStore(
    useShallow((s) => ({
      project: s.project,
      selectedTrackId: s.selectedTrackId,
      selectedClipId: s.selectedClipId,
      isPlaying: s.isPlaying,
      selectTrack: s.selectTrack,
      seek: s.seek,
      addTrack: s.addTrack,
      deleteTrack: s.deleteTrack,
      updateTrackMixer: s.updateTrackMixer,
      createTrackGroup: s.createTrackGroup,
      assignTrackToGroup: s.assignTrackToGroup,
      toggleGroupMute: s.toggleGroupMute,
      toggleGroupSolo: s.toggleGroupSolo,
      toggleGroupCollapsed: s.toggleGroupCollapsed,
      deleteTrackGroup: s.deleteTrackGroup,
      commitProject: s.commitProject,
      setActiveBottomTab: s.setActiveBottomTab,
      updateTransport: s.updateTransport,
      setInspectorTab: s.setInspectorTab,
      showInspector: s.showInspector,
      setShowInspector: s.setShowInspector,
      arrangementTool: s.arrangementTool,
      setArrangementTool: s.setArrangementTool,
      importExternalAudioFile: s.importExternalAudioFile,
      bounceMidiClip: s.bounceMidiClip,
      splitSelectedClipAtPlayhead: s.splitSelectedClipAtPlayhead,
      duplicateSelectedClip: s.duplicateSelectedClip,
      deleteSelectedClip: s.deleteSelectedClip,
      addMarker: s.addMarker,
      deleteMarker: s.deleteMarker,
      runTimeRangeOp: s.runTimeRangeOp,
      toggleTrackFreeze: s.toggleTrackFreeze,
      setTempoMap: s.setTempoMap,
      notify: s.notify,
    }))
  );
  const currentBeat = usePlaybackStore((s) => s.currentBeat);
  const meters = usePlaybackStore((s) => s.meters);
  const automationFocus = useWorkspaceStore((s) => s.automationFocus);
  const showTempoLane = useWorkspaceStore((s) => s.showTempoLane);
  const setShowTempoLane = useWorkspaceStore((s) => s.setShowTempoLane);
  const arrangementAction = useWorkspaceStore((s) => s.arrangementAction);
  const activeDrag = useDragStore((s) => s.active);
  const { openAutomateMenu, automateMenuPortal } = useAutomateParamMenu();
  const { lang } = useI18n();
  const tr = lang === 'tr';

  const audioFileInputRef = useRef<HTMLInputElement | null>(null);
  const [isFileDragging, setIsFileDragging] = useState(false);
  const [paintLinked, setPaintLinked] = useState(true);
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [pendingGroupTrackId, setPendingGroupTrackId] = useState<string | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    trackId: string;
    clipId: string;
  } | null>(null);
  const [renamingClip, setRenamingClip] = useState<{
    trackId: string;
    clipId: string;
    draft: string;
  } | null>(null);

  const [pxPerBeat, setPxPerBeat] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem('virgo_arr_px_per_beat'));
      return Number.isFinite(v) && v >= 12 && v <= 84 ? v : 28;
    } catch {
      return 28;
    }
  });
  const [snapDiv, setSnapDiv] = useState<number>(() => {
    try {
      const raw = localStorage.getItem('virgo_arr_snap_div');
      if (raw !== null) {
        const v = Number(raw);
        if ([0, 1, 2, 4].includes(v)) return v;
      }
    } catch {
      // ignore
    }
    return 4;
  });
  const [laneHeight, setLaneHeight] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem('virgo_arr_lane_height'));
      return [68, 84, 106].includes(v) ? v : 84;
    } catch {
      return 84;
    }
  });
  const [followPlayhead, setFollowPlayhead] = useState<boolean>(() => {
    try {
      return localStorage.getItem('virgo_follow_playhead') !== 'off';
    } catch {
      return true;
    }
  });
  const [expandedAutoTrackId, setExpandedAutoTrackId] = useState<string | null>(null);
  const [autoTarget, setAutoTarget] = useState<string>('volume');
  const [expandedTakesTrackId, setExpandedTakesTrackId] = useState<string | null>(null);
  const [selectedClipIds, setSelectedClipIds] = useState<string[]>([]);
  const [clipMarquee, setClipMarquee] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const [showMarkerMenu, setShowMarkerMenu] = useState(false);
  const [markerDraftName, setMarkerDraftName] = useState('Chorus');
  const [markerDraftColor, setMarkerDraftColor] = useState('#facc15');
  const [showRangeMenu, setShowRangeMenu] = useState(false);
  const [dragTrackId, setDragTrackId] = useState<string | null>(null);
  const [dropTargetTrackId, setDropTargetTrackId] = useState<string | null>(null);
  const [draggingClipIds, setDraggingClipIds] = useState<Set<string>>(() => new Set());
  const [clipHoverTrackId, setClipHoverTrackId] = useState<string | null>(null);
  const [assetHoverTrackId, setAssetHoverTrackId] = useState<string | null>(null);
  const [showAddTrackMenu, setShowAddTrackMenu] = useState(false);
  const addTrackBtnRef = useRef<HTMLButtonElement>(null);
  const markerBtnRef = useRef<HTMLButtonElement>(null);
  const rangeBtnRef = useRef<HTMLButtonElement>(null);
  const lanesContainerRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  // React to Quick-Tools Rail & keyboard triggers (Add Track, Group, Marker, Import, Range)
  useEffect(() => {
    if (!arrangementAction) return;
    if (arrangementAction.kind === 'add_track') {
      setShowAddTrackMenu(true);
    } else if (arrangementAction.kind === 'create_group') {
      setPendingGroupTrackId(selectedTrackId);
      setCreatingGroup(true);
    } else if (arrangementAction.kind === 'add_marker') {
      setShowMarkerMenu(true);
    } else if (arrangementAction.kind === 'import_audio') {
      audioFileInputRef.current?.click();
    } else if (arrangementAction.kind === 'range_ops') {
      setShowRangeMenu(true);
    }
  }, [arrangementAction]);

  // Clear asset hover highlight whenever a global drag finishes
  useEffect(() => {
    if (!activeDrag) {
      setAssetHoverTrackId(null);
    }
  }, [activeDrag]);

  // Sync right-click "Automate Parameter" requests from Mixer / Synth / Plugin Rack
  useEffect(() => {
    if (!automationFocus) return;
    setExpandedAutoTrackId(automationFocus.trackId);
    setAutoTarget(automationFocus.target);
    selectTrack(automationFocus.trackId);
    const curProj = useDawStore.getState().project;
    if (!curProj) return;
    const trk = curProj.tracks.find((t) => t.id === automationFocus.trackId);
    if (!trk) return;
    if (!trk.automation.some((l) => l.target === automationFocus.target)) {
      const next = structuredClone(curProj);
      const nt = next.tracks.find((t) => t.id === automationFocus.trackId);
      if (nt) {
        const seedVal = Number(Math.max(0, Math.min(1, automationFocus.seedValue ?? 0.5)).toFixed(3));
        nt.automation.push({
          id: `auto_${Math.random().toString(16).slice(2, 8)}`,
          target: automationFocus.target,
          enabled: true,
          points: [{ beat: 0, value: seedVal, curve: 0 }],
        });
        void commitProject(next, `Created ${automationFocus.target} automation lane on '${nt.name}'`, true);
      }
    }
  }, [automationFocus]);

  const reorderTracks = (fromIdx: number, toIdx: number) => {
    if (!project || fromIdx === toIdx || fromIdx < 0 || toIdx < 0 || fromIdx >= project.tracks.length || toIdx >= project.tracks.length) return;
    const next = structuredClone(project);
    const [moved] = next.tracks.splice(fromIdx, 1);
    next.tracks.splice(toIdx, 0, moved);
    void commitProject(next, `Moved track '${moved.name}' to position ${toIdx + 1}`, true);
  };

  useEffect(() => {
    try {
      localStorage.setItem('virgo_arr_px_per_beat', String(pxPerBeat));
      localStorage.setItem('virgo_arr_snap_div', String(snapDiv));
      localStorage.setItem('virgo_arr_lane_height', String(laneHeight));
    } catch {
      // ignore
    }
  }, [pxPerBeat, snapDiv, laneHeight]);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const timelineRef = useRef<HTMLDivElement | null>(null);
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1440
  );

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => setViewportWidth(el.clientWidth || window.innerWidth);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Ctrl + Mouse Wheel horizontal zoom anchored around cursor (like CapCut / FL Studio / Premiere)
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();
      const headerW = 268;
      const rect = el.getBoundingClientRect();
      const cursorInTimeline = Math.max(0, e.clientX - rect.left - headerW);
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      setPxPerBeat((prev) => {
        const next = Math.max(12, Math.min(96, Math.round(prev * factor)));
        if (next !== prev) {
          const beatUnderCursor = (el.scrollLeft + cursorInTimeline) / prev;
          window.requestAnimationFrame(() => {
            el.scrollLeft = Math.max(0, beatUnderCursor * next - cursorInTimeline);
          });
        }
        return next;
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const toggleFollowPlayhead = () => {
    setFollowPlayhead((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('virgo_follow_playhead', next ? 'on' : 'off');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  // Auto-scroll timeline to follow playhead smoothly during playback
  useEffect(() => {
    if (!isPlaying || !followPlayhead) return;
    const sc = scrollContainerRef.current;
    if (!sc) return;
    const headerW = 268;
    const visibleW = Math.max(140, sc.clientWidth - headerW);
    const playheadX = currentBeat * pxPerBeat;

    if (playheadX < sc.scrollLeft) {
      // Loop wrap or backward jump: frame playhead near left margin
      sc.scrollLeft = Math.max(0, playheadX - visibleW * 0.14);
    } else if (playheadX > sc.scrollLeft + visibleW * 0.58) {
      // Smooth continuous follow once playhead passes center-right
      sc.scrollLeft = Math.max(0, playheadX - visibleW * 0.58);
    }
  }, [currentBeat, isPlaying, followPlayhead, pxPerBeat]);
  const dragRef = useRef<{
    mode: 'move' | 'trim-right' | 'trim-left' | 'fade-in' | 'fade-out';
    trackId: string;
    clipId: string;
    origX: number;
    origStart: number;
    origDur: number;
    origFadeIn: number;
    origFadeOut: number;
  } | null>(null);

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCtxMenu(null);
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [ctxMenu]);

  if (!project) return null;

  const beatsPerBar = project.transport.time_signature_num;
  const maxClipEnd = project.tracks.reduce(
    (mx, t) => Math.max(mx, ...t.clips.map((c) => c.start_beat + c.duration_beats), 0),
    0
  );
  const baseTotalBeats = Math.max(
    32,
    Math.ceil(Math.max(project.transport.song_length_bars * beatsPerBar, project.transport.loop_end_beat, maxClipEnd) / beatsPerBar) *
      beatsPerBar +
      beatsPerBar * 2
  );
  // Ensure timeline grid seamlessly fills ultrawide (e.g. 49" 5120px) monitors without dead right-side void
  const minViewportBeats =
    Math.ceil(Math.max(0, viewportWidth - 268 + 120) / Math.max(12, pxPerBeat) / beatsPerBar) * beatsPerBar;
  const totalBeats = Math.max(baseTotalBeats, minViewportBeats);
  const totalBars = Math.ceil(totalBeats / beatsPerBar);
  const timelineWidth = totalBeats * pxPerBeat;
  const barWidthPx = beatsPerBar * pxPerBeat;

  const snapBeat = (b: number) => {
    if (snapDiv <= 0) return Math.max(0, Number(b.toFixed(3)));
    return Math.max(0, Math.round(b * snapDiv) / snapDiv);
  };

  const fitToSong = () => {
    const sc = scrollContainerRef.current;
    if (!sc) return;
    const avail = Math.max(360, sc.clientWidth - 280);
    const contentBeats = Math.max(beatsPerBar * 4, project.transport.loop_end_beat || maxClipEnd || 32);
    const ideal = Math.max(12, Math.min(72, Math.floor((avail - 32) / contentBeats)));
    setPxPerBeat(ideal);
  };

  /** Smooth click-and-drag scrubbing on ruler with edge auto-scrolling & instant zero-delay audio seek! */
  const handleRulerMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const rulerEl = e.currentTarget;
    const computeBeat = (clientX: number, altKey = false) => {
      const rect = rulerEl.getBoundingClientRect();
      const raw = Math.max(0, (clientX - rect.left) / pxPerBeat);
      return altKey ? raw : snapBeat(raw);
    };
    seek(computeBeat(e.clientX, e.altKey));

    let latestClientX = e.clientX;
    let latestAlt = e.altKey;
    let lastSeek = performance.now();
    let rafId: number | null = null;
    const EDGE_ZONE_PX = 64;
    const TRACK_HEADER_W = 268;

    const autoScrollStep = () => {
      const sc = scrollContainerRef.current;
      if (sc) {
        const scRect = sc.getBoundingClientRect();
        const leftEdge = scRect.left + TRACK_HEADER_W + EDGE_ZONE_PX;
        const rightEdge = scRect.right - EDGE_ZONE_PX;
        let delta = 0;

        if (latestClientX > rightEdge) {
          const overshoot = latestClientX - rightEdge;
          delta = Math.min(32, Math.max(4, overshoot * 0.24));
        } else if (latestClientX < leftEdge && sc.scrollLeft > 0) {
          const overshoot = leftEdge - latestClientX;
          delta = -Math.min(32, Math.max(4, overshoot * 0.24));
        }

        if (delta !== 0) {
          const maxScroll = Math.max(0, sc.scrollWidth - sc.clientWidth);
          const nextScroll = Math.max(0, Math.min(maxScroll, sc.scrollLeft + delta));
          if (nextScroll !== sc.scrollLeft) {
            sc.scrollLeft = nextScroll;
            const now = performance.now();
            if (now - lastSeek >= 35) {
              lastSeek = now;
              seek(computeBeat(latestClientX, latestAlt));
            }
          }
        }
      }
      rafId = window.requestAnimationFrame(autoScrollStep);
    };
    rafId = window.requestAnimationFrame(autoScrollStep);

    const onMove = (me: MouseEvent) => {
      latestClientX = me.clientX;
      latestAlt = me.altKey;
      const now = performance.now();
      if (now - lastSeek < 35) return; // smooth scrub throttle so audio stays crisp
      lastSeek = now;
      seek(computeBeat(me.clientX, me.altKey));
    };
    const onUp = (ue: MouseEvent) => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      seek(computeBeat(ue.clientX, ue.altKey));
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  /** Draggable loop brace handles (left edge, right edge, or move whole region). */
  const handleLoopDrag = (e: React.MouseEvent, mode: 'left' | 'right' | 'move') => {
    e.stopPropagation();
    const origX = e.clientX;
    const origStart = project.transport.loop_start_beat;
    const origEnd = project.transport.loop_end_beat;

    const onMove = (me: MouseEvent) => {
      const dxBeats = (me.clientX - origX) / pxPerBeat;
      const snapToBarOrBeat = (b: number) => Math.max(0, Math.round(b));
      if (mode === 'left') {
        const ns = Math.min(origEnd - beatsPerBar, snapToBarOrBeat(origStart + dxBeats));
        updateTransport({ loop_start_beat: Math.max(0, ns) });
      } else if (mode === 'right') {
        const ne = Math.max(origStart + beatsPerBar, snapToBarOrBeat(origEnd + dxBeats));
        updateTransport({ loop_end_beat: ne });
      } else {
        const len = origEnd - origStart;
        const ns = Math.max(0, snapToBarOrBeat(origStart + dxBeats));
        updateTransport({ loop_start_beat: ns, loop_end_beat: ns + len });
      }
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleClipMouseDown = (
    e: React.MouseEvent,
    track: Track,
    clip: Clip,
    mode: 'move' | 'trim-right' | 'trim-left' | 'fade-in' | 'fade-out'
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    rootRef.current?.focus();
    setCtxMenu(null);

    // Shift+Click / Ctrl+Click toggles multi-clip selection
    if (mode === 'move' && (e.shiftKey || e.ctrlKey || e.metaKey)) {
      selectTrack(track.id, clip.id);
      setSelectedClipIds((prev) => {
        const base = prev.length > 0 ? prev : selectedClipId ? [selectedClipId] : [];
        return base.includes(clip.id) ? base.filter((id) => id !== clip.id) : [...base, clip.id];
      });
      return;
    }

    selectTrack(track.id, clip.id);
    const activeGroup =
      mode === 'move' && selectedClipIds.includes(clip.id) && selectedClipIds.length > 1
        ? [...selectedClipIds]
        : [clip.id];
    if (mode === 'move' && !selectedClipIds.includes(clip.id)) {
      setSelectedClipIds([clip.id]);
    }

    const groupOrigStarts = new Map<string, number>();
    if (mode === 'move' && activeGroup.length > 1) {
      const groupSet = new Set(activeGroup);
      for (const t of project.tracks) {
        for (const c of t.clips) {
          if (groupSet.has(c.id)) groupOrigStarts.set(c.id, c.start_beat);
        }
      }
    }

    const origOffset = clip.offset_beats || 0;
    const origNotes = clip.type === 'midi' ? structuredClone(clip.notes) : [];
    dragRef.current = {
      mode,
      trackId: track.id,
      clipId: clip.id,
      origX: e.clientX,
      origStart: clip.start_beat,
      origDur: clip.duration_beats,
      origFadeIn: clip.fade_in_beats || 0,
      origFadeOut: clip.fade_out_beats || 0,
    };

    let moved = false;
    let targetCrossTrackId: string = track.id;
    const isSingleMove = mode === 'move' && groupOrigStarts.size <= 1;

    const onMove = (me: MouseEvent) => {
      if (!dragRef.current || !project) return;
      if (!moved && Math.hypot(me.clientX - dragRef.current.origX, me.clientY - e.clientY) > 4) {
        moved = true;
        setDraggingClipIds(new Set(activeGroup));
        useDragStore.getState().startDrag({
          payload: {
            kind: 'clip',
            trackId: track.id,
            clipId: clip.id,
            clipName: clip.name,
            count: activeGroup.length,
            color: clip.color || track.color,
            clipType: clip.type,
          },
          title: activeGroup.length > 1 ? `${activeGroup.length} Selected Clips` : clip.name,
          subtitle: mode === 'move' ? 'Drag horizontally or onto another track' : mode.replace('-', ' '),
          badge: clip.type.toUpperCase(),
          accent: clip.color || track.color,
          x: me.clientX,
          y: me.clientY,
          validDrop: true,
        });
      }
      if (!moved) return;
      const dxBeats = (me.clientX - dragRef.current.origX) / pxPerBeat;
      const next = structuredClone(project);
      const trk = next.tracks.find((t) => t.id === dragRef.current!.trackId);
      const cl = trk?.clips.find((c) => c.id === dragRef.current!.clipId);
      if (!cl) return;

      let dragHint = '';
      if (dragRef.current.mode === 'move') {
        if (groupOrigStarts.size > 1) {
          const snappedAnchor = snapBeat(dragRef.current.origStart + dxBeats);
          let delta = snappedAnchor - dragRef.current.origStart;
          let minOrig = Infinity;
          groupOrigStarts.forEach((s) => {
            if (s < minOrig) minOrig = s;
          });
          if (minOrig + delta < 0) delta = -minOrig;
          for (const t of next.tracks) {
            for (const c of t.clips) {
              const os = groupOrigStarts.get(c.id);
              if (os !== undefined) {
                c.start_beat = Math.max(0, Number((os + delta).toFixed(4)));
              }
            }
          }
          dragHint = `Move ${groupOrigStarts.size} clips (${delta >= 0 ? '+' : ''}${delta.toFixed(2)} beats)`;
        } else {
          cl.start_beat = snapBeat(dragRef.current.origStart + dxBeats);
          const barNum = Math.floor(cl.start_beat / beatsPerBar) + 1;
          const beatInBar = (cl.start_beat % beatsPerBar + 1).toFixed(1).replace(/\.0$/, '');
          dragHint = `Bar ${barNum}.${beatInBar}`;

          // Check vertical cross-track drag target!
          if (isSingleMove) {
            const under = document.elementFromPoint(me.clientX, me.clientY) as HTMLElement | null;
            const laneEl = under?.closest('[data-drop-track-id]') as HTMLElement | null;
            const candId = laneEl?.getAttribute('data-drop-track-id') || track.id;
            const candTrack = next.tracks.find((t) => t.id === candId);
            const compatible =
              candTrack &&
              ((cl.type === 'audio' && candTrack.type === 'audio') ||
                (cl.type !== 'audio' && candTrack.type !== 'audio'));
            if (compatible && candTrack) {
              targetCrossTrackId = candTrack.id;
              setClipHoverTrackId(candTrack.id !== track.id ? candTrack.id : null);
              if (candTrack.id !== track.id) {
                dragHint = `Move to "${candTrack.name}" · Bar ${barNum}.${beatInBar}`;
              }
            } else {
              targetCrossTrackId = track.id;
              setClipHoverTrackId(null);
            }
          }
        }
      } else if (dragRef.current.mode === 'trim-right') {
        cl.duration_beats = Math.max(0.5, snapBeat(dragRef.current.origDur + dxBeats));
        dragHint = `Length: ${cl.duration_beats.toFixed(2)} beats`;
      } else if (dragRef.current.mode === 'fade-in') {
        cl.fade_in_beats = Math.max(0, Math.min(cl.duration_beats * 0.48, Number((dragRef.current.origFadeIn + dxBeats).toFixed(2))));
        dragHint = `Fade In: ${cl.fade_in_beats.toFixed(2)}b`;
      } else if (dragRef.current.mode === 'fade-out') {
        cl.fade_out_beats = Math.max(0, Math.min(cl.duration_beats * 0.48, Number((dragRef.current.origFadeOut - dxBeats).toFixed(2))));
        dragHint = `Fade Out: ${cl.fade_out_beats.toFixed(2)}b`;
      } else {
        const minStart = cl.type === 'audio' ? Math.max(0, dragRef.current.origStart - origOffset) : 0;
        const newStart = Math.max(
          minStart,
          Math.min(
            dragRef.current.origStart + dragRef.current.origDur - 0.5,
            snapBeat(dragRef.current.origStart + dxBeats)
          )
        );
        const delta = newStart - dragRef.current.origStart;
        cl.start_beat = newStart;
        cl.duration_beats = Math.max(0.5, dragRef.current.origDur - delta);
        dragHint = `Trim Start · ${cl.duration_beats.toFixed(2)}b`;
        if (cl.type === 'audio') {
          cl.offset_beats = Math.max(0, Number((origOffset + delta).toFixed(4)));
        } else if (cl.type === 'midi') {
          cl.notes = origNotes
            .map((n) => ({
              ...n,
              start_beat: Number((n.start_beat - delta).toFixed(4)),
            }))
            .filter((n) => n.start_beat + n.duration_beat > 0.01)
            .map((n) =>
              n.start_beat < 0
                ? { ...n, duration_beat: Math.max(0.06, n.duration_beat + n.start_beat), start_beat: 0 }
                : n
            );
        }
      }
      useDragStore.getState().moveDrag(me.clientX, me.clientY, dragHint, true);
      useDawStore.setState({ project: next });
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      setDraggingClipIds(new Set());
      setClipHoverTrackId(null);
      useDragStore.getState().endDrag();
      const latest = useDawStore.getState().project;
      if (latest && dragRef.current && moved) {
        let finalProj = latest;
        let label =
          dragRef.current.mode === 'fade-in' || dragRef.current.mode === 'fade-out'
            ? 'Adjusted clip fade'
            : activeGroup.length > 1
            ? `Moved ${activeGroup.length} clips`
            : 'Moved/trimmed clip';

        // Apply cross-track transfer cleanly if dropped onto another compatible track
        if (isSingleMove && targetCrossTrackId !== dragRef.current.trackId) {
          const cloned = structuredClone(latest);
          const srcTrk = cloned.tracks.find((t) => t.id === dragRef.current!.trackId);
          const dstTrk = cloned.tracks.find((t) => t.id === targetCrossTrackId);
          if (srcTrk && dstTrk) {
            const idx = srcTrk.clips.findIndex((c) => c.id === dragRef.current!.clipId);
            if (idx >= 0) {
              const [movedClip] = srcTrk.clips.splice(idx, 1);
              dstTrk.clips.push(movedClip);
              finalProj = cloned;
              selectTrack(dstTrk.id, movedClip.id);
              label = `Moved '${movedClip.name}' to '${dstTrk.name}'`;
            }
          }
        }
        commitProject(finalProj, label, true);
      }
      dragRef.current = null;
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const openClipContextMenu = (e: React.MouseEvent, track: Track, clip: Clip) => {
    e.preventDefault();
    e.stopPropagation();
    selectTrack(track.id, clip.id);
    const menuW = 224;
    const menuH = 340;
    const x = Math.min(window.innerWidth - menuW - 12, Math.max(8, e.clientX));
    const y = Math.min(window.innerHeight - menuH - 12, Math.max(8, e.clientY));
    setCtxMenu({ x, y, trackId: track.id, clipId: clip.id });
  };

  const patchClip = (trackId: string, clipId: string, patch: Partial<Clip>, summary: string) => {
    const next = structuredClone(project);
    const trk = next.tracks.find((t) => t.id === trackId);
    const cl = trk?.clips.find((c) => c.id === clipId);
    if (!cl) return;
    Object.assign(cl, patch);
    commitProject(next, summary, true);
  };

  const handleExternalDrop = async (e: React.DragEvent, targetTrackId?: string | null) => {
    e.preventDefault();
    e.stopPropagation();
    setIsFileDragging(false);
    const files = Array.from(e.dataTransfer.files || []).filter((f) =>
      /\.(mp3|wav|m4a|ogg|flac|aac|webm)$/i.test(f.name) || f.type.startsWith('audio/')
    );
    if (files.length === 0) return;

    let dropBeat = currentBeat;
    if (timelineRef.current) {
      const rect = timelineRef.current.getBoundingClientRect();
      const raw = (e.clientX - rect.left) / pxPerBeat;
      if (Number.isFinite(raw) && raw >= 0) {
        dropBeat = snapBeat(raw);
      }
    }
    for (const f of files) {
      await importExternalAudioFile(f, targetTrackId || null, dropBeat);
    }
  };

  const handleImportButtonChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    for (const f of files) {
      await importExternalAudioFile(f, selectedTrackId, currentBeat);
    }
    e.target.value = '';
  };

  const splitSelectedClip = () => {
    void splitSelectedClipAtPlayhead();
  };

  const duplicateSelectedClip = () => {
    if (selectedClipIds.length > 1) {
      const selSet = new Set(selectedClipIds);
      const next = structuredClone(project);
      let minStart = Infinity;
      let maxEnd = 0;
      const targets: Array<{ trackIdx: number; clip: Clip }> = [];
      next.tracks.forEach((t, ti) => {
        t.clips.forEach((c) => {
          if (selSet.has(c.id)) {
            targets.push({ trackIdx: ti, clip: c });
            if (c.start_beat < minStart) minStart = c.start_beat;
            if (c.start_beat + c.duration_beats > maxEnd) maxEnd = c.start_beat + c.duration_beats;
          }
        });
      });
      if (targets.length === 0) return;
      const span = Math.max(beatsPerBar, maxEnd - minStart);
      const newIds: string[] = [];
      for (const { trackIdx, clip } of targets) {
        const clone = structuredClone(clip);
        clone.id = `clip_${Math.random().toString(16).slice(2, 10)}`;
        clone.start_beat = Number((clip.start_beat + span).toFixed(4));
        clone.notes = clone.notes.map((n) => ({
          ...n,
          id: `note_${Math.random().toString(16).slice(2, 10)}`,
        }));
        next.tracks[trackIdx].clips.push(clone);
        newIds.push(clone.id);
      }
      setSelectedClipIds(newIds);
      void commitProject(next, `Duplicated ${newIds.length} selected clips`, true);
      return;
    }
    void duplicateSelectedClipAction();
  };

  const deleteSelectedClip = () => {
    if (selectedClipIds.length > 1) {
      const selSet = new Set(selectedClipIds);
      const next = structuredClone(project);
      let removed = 0;
      for (const t of next.tracks) {
        const before = t.clips.length;
        t.clips = t.clips.filter((c) => !selSet.has(c.id));
        removed += before - t.clips.length;
      }
      setSelectedClipIds([]);
      if (removed > 0) {
        void commitProject(next, `Deleted ${removed} selected clips`, true);
      }
      return;
    }
    void deleteSelectedClipAction();
  };

  const handleRootKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    const isMod = e.ctrlKey || e.metaKey;
    if (isMod && e.shiftKey && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      e.stopPropagation();
      void runTimeRangeOp('duplicate_range', project.transport.loop_start_beat, project.transport.loop_end_beat);
      return;
    }
    if (selectedClipIds.length > 1) {
      if (isMod && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        e.stopPropagation();
        duplicateSelectedClip();
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        e.stopPropagation();
        deleteSelectedClip();
        return;
      }
    }
    if (e.key === 'Escape' && selectedClipIds.length > 1) {
      setSelectedClipIds(selectedClipId ? [selectedClipId] : []);
    }
  };

  const startClipMarqueeOrSeek = (e: React.MouseEvent<HTMLDivElement>) => {
    rootRef.current?.focus();
    const lanesEl = lanesContainerRef.current;
    if (!lanesEl) return;
    const rect = lanesEl.getBoundingClientRect();
    const startX = e.clientX - rect.left;
    const startY = e.clientY - rect.top;
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    const baseSel = additive ? new Set(selectedClipIds) : new Set<string>();
    let draggingMarquee = false;

    // Precompute vertical offset of each visible track inside lanesEl
    const trackTops = new Map<string, { top: number; bottom: number }>();
    let cursorY = 0;
    for (const trk of visibleTracks) {
      trackTops.set(trk.id, { top: cursorY, bottom: cursorY + laneHeight });
      cursorY += laneHeight + 1;
      if (expandedTakesTrackId === trk.id) {
        const compClip = trk.clips.find((c) => (c.takes?.length || 0) > 0);
        if (compClip) cursorY += 28 + (compClip.takes?.length || 0) * 34;
      }
      if (expandedAutoTrackId === trk.id) {
        cursorY += 64;
      }
    }

    const onMove = (me: MouseEvent) => {
      const curX = Math.max(0, Math.min(timelineWidth, me.clientX - rect.left));
      const curY = Math.max(0, Math.min(rect.height, me.clientY - rect.top));
      if (!draggingMarquee && Math.hypot(curX - startX, curY - startY) < 5) return;
      draggingMarquee = true;
      setClipMarquee({ x1: startX, y1: startY, x2: curX, y2: curY });
      const minX = Math.min(startX, curX);
      const maxX = Math.max(startX, curX);
      const minY = Math.min(startY, curY);
      const maxY = Math.max(startY, curY);
      const hit = new Set<string>(baseSel);
      for (const trk of visibleTracks) {
        const span = trackTops.get(trk.id);
        if (!span || span.bottom < minY || span.top > maxY) continue;
        for (const cl of trk.clips) {
          const cx1 = cl.start_beat * pxPerBeat;
          const cx2 = cx1 + Math.max(28, cl.duration_beats * pxPerBeat);
          if (cx2 >= minX && cx1 <= maxX) hit.add(cl.id);
        }
      }
      setSelectedClipIds(Array.from(hit));
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      setClipMarquee(null);
      if (!draggingMarquee) {
        if (!additive) setSelectedClipIds([]);
        seek(snapBeat(startX / pxPerBeat));
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const addEmptyMidiClip = (track: Track, beat: number) => {
    if (track.type === 'audio') return;
    const next = structuredClone(project);
    const trk = next.tracks.find((t) => t.id === track.id);
    if (!trk) return;
    const cid = `clip_${Math.random().toString(16).slice(2, 10)}`;
    trk.clips.push({
      id: cid,
      name: `${track.name} Clip ${trk.clips.length + 1}`,
      type: 'midi',
      start_beat: snapBeat(beat),
      duration_beats: beatsPerBar * 2,
      offset_beats: 0,
      fade_in_beats: 0,
      fade_out_beats: 0,
      gain: 1,
      notes: [],
      use_processed: true,
      waveform_peaks: [],
      pitch_curve: [],
      autotune: { enabled: false, mode: 'transparent', key: null, scale: null, custom_notes: [], retune_speed_ms: 35, humanize: 0.35, formant_shift_st: 0, mix: 1 },
      vocal_chain: { enabled: false, preset_name: 'Pop Glossy Present', noise_gate_db: -48, de_esser_amount: 0.35, eq_hpf_hz: 85, eq_warmth_db: 1.5, eq_presence_db: 3, eq_air_db: 2, comp_threshold_db: -18, comp_ratio: 4, warmth_drive: 0.15, reverb_send: 0.22, delay_send: 0.12, harmony_enabled: false, harmony_mode: 'unison_double', harmony_mix: 0.3, harmony_spread: 0.8 },
      voice_changer: { enabled: false, mode: 'off', pitch_shift_st: 0, formant_shift_st: 0, robot_mix: 0, drive: 0 },
      vocaloid_backend: 'diffsinger_onnx',
    });
    selectTrack(track.id, cid);
    commitProject(next, `Added MIDI clip on '${track.name}'`);
  };

  const makeClipUnique = (trackId: string, clipId: string) => {
    const next = structuredClone(project);
    const trk = next.tracks.find((t) => t.id === trackId);
    const cl = trk?.clips.find((c) => c.id === clipId);
    if (!cl || !cl.pattern_id) return;
    cl.pattern_id = null;
    if (!cl.name.includes('(Unique)')) cl.name = `${cl.name} (Unique)`;
    commitProject(next, `Made clip '${cl.name}' unique`);
  };

  const startClipPaint = (e: React.MouseEvent<HTMLDivElement>, track: Track) => {
    const laneEl = e.currentTarget;
    const rect = laneEl.getBoundingClientRect();
    const initialBeat = Math.max(0, (e.clientX - rect.left) / pxPerBeat);

    // Find best template clip: selected clip on this track -> latest clip on this track -> compatible selected clip on another track
    const selectedOnTrack = track.clips.find((c) => c.id === selectedClipId) || null;
    let templateClip: Clip | null = selectedOnTrack || track.clips[track.clips.length - 1] || null;
    if (!templateClip && selectedClipId) {
      for (const other of project.tracks) {
        const found = other.clips.find((c) => c.id === selectedClipId);
        if (found && ((found.type === 'midi' && track.type !== 'audio') || (found.type === 'audio' && track.type === 'audio'))) {
          templateClip = found;
          break;
        }
      }
    }

    // Audio tracks need an existing clip template to paint
    if (!templateClip && track.type === 'audio') return;

    const clipDur = templateClip ? Math.max(1, templateClip.duration_beats) : beatsPerBar * 2;
    const stepBeats = Math.max(beatsPerBar, clipDur);
    const sharedPatternId =
      paintLinked && (!templateClip || templateClip.type === 'midi')
        ? templateClip?.pattern_id || `pat_${Math.random().toString(16).slice(2, 10)}`
        : null;

    const paintedSlots = new Set<number>();
    let paintedCount = 0;
    let lastClipId: string | null = null;

    const paintAtClientX = (clientX: number) => {
      const r = laneEl.getBoundingClientRect();
      const rawBeat = Math.max(0, (clientX - r.left) / pxPerBeat);
      const slotIdx = Math.floor(rawBeat / stepBeats);
      const startBeat = snapDiv === 0 ? Math.max(0, rawBeat) : slotIdx * stepBeats;
      const slotKey = Math.round(startBeat * 100);
      if (paintedSlots.has(slotKey)) return;

      const latest = useDawStore.getState().project;
      if (!latest) return;
      const next = structuredClone(latest);
      const trk = next.tracks.find((t) => t.id === track.id);
      if (!trk) return;

      // Avoid stacking directly on top of an existing clip at the same slot
      const overlaps = trk.clips.some(
        (c) => Math.abs(c.start_beat - startBeat) < 0.05 || (startBeat >= c.start_beat && startBeat < c.start_beat + c.duration_beats - 0.05)
      );
      if (overlaps) {
        paintedSlots.add(slotKey);
        return;
      }

      // If linking to an existing template clip that didn't yet have a pattern_id, tag the template too
      if (sharedPatternId && templateClip && !templateClip.pattern_id) {
        for (const t of next.tracks) {
          const orig = t.clips.find((c) => c.id === templateClip!.id);
          if (orig) {
            orig.pattern_id = sharedPatternId;
            break;
          }
        }
      }

      const cid = `clip_${Math.random().toString(16).slice(2, 10)}`;
      const newClip: Clip = templateClip
        ? {
            ...structuredClone(templateClip),
            id: cid,
            start_beat: startBeat,
            pattern_id: sharedPatternId ?? templateClip.pattern_id ?? null,
            notes: templateClip.notes.map((n) => ({
              ...n,
              id: `note_${Math.random().toString(16).slice(2, 10)}`,
            })),
          }
        : {
            id: cid,
            name: `${track.name} Pattern`,
            type: 'midi',
            start_beat: startBeat,
            duration_beats: clipDur,
            offset_beats: 0,
            fade_in_beats: 0,
            fade_out_beats: 0,
            gain: 1,
            pattern_id: sharedPatternId,
            notes: [],
            use_processed: true,
            waveform_peaks: [],
            pitch_curve: [],
            autotune: { enabled: false, mode: 'transparent', key: null, scale: null, custom_notes: [], retune_speed_ms: 35, humanize: 0.35, formant_shift_st: 0, mix: 1 },
            vocal_chain: { enabled: false, preset_name: 'Pop Glossy Present', noise_gate_db: -48, de_esser_amount: 0.35, eq_hpf_hz: 85, eq_warmth_db: 1.5, eq_presence_db: 3, eq_air_db: 2, comp_threshold_db: -18, comp_ratio: 4, warmth_drive: 0.15, reverb_send: 0.22, delay_send: 0.12, harmony_enabled: false, harmony_mode: 'unison_double', harmony_mix: 0.3, harmony_spread: 0.8 },
            voice_changer: { enabled: false, mode: 'off', pitch_shift_st: 0, formant_shift_st: 0, robot_mix: 0, drive: 0 },
            vocaloid_backend: 'diffsinger_onnx',
          };

      trk.clips.push(newClip);
      paintedSlots.add(slotKey);
      paintedCount++;
      lastClipId = cid;
      useDawStore.setState({ project: next, selectedTrackId: track.id, selectedClipId: cid });
    };

    paintAtClientX(e.clientX);
    if (paintedCount === 0 && initialBeat >= 0) {
      // Allow dragging across empty slots even if starting click was over an occupied area
    }

    const onMove = (me: MouseEvent) => {
      paintAtClientX(me.clientX);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (paintedCount > 0) {
        const latest = useDawStore.getState().project;
        if (latest) {
          if (lastClipId) selectTrack(track.id, lastClipId);
          commitProject(
            latest,
            paintedCount === 1
              ? `Painted clip on '${track.name}'`
              : `Painted ${paintedCount} clips on '${track.name}'`
          );
        }
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const addAutomationPoint = (track: Track, e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const beat = snapBeat((e.clientX - rect.left) / pxPerBeat);
    const val = Math.max(0, Math.min(1, 1 - (e.clientY - rect.top - 5) / Math.max(10, rect.height - 10)));
    const next = structuredClone(project);
    const trk = next.tracks.find((t) => t.id === track.id);
    if (!trk) return;
    let lane = trk.automation.find((l) => l.target === autoTarget);
    if (!lane) {
      lane = { id: `auto_${Math.random().toString(16).slice(2, 8)}`, target: autoTarget, enabled: true, points: [] };
      trk.automation.push(lane);
    }
    lane.points = [
      ...lane.points.filter((p) => Math.abs(p.beat - beat) > 0.15),
      { beat, value: Number(val.toFixed(3)), curve: 0 },
    ].sort((a, b) => a.beat - b.beat);
    commitProject(next, `Updated ${autoTarget} automation on '${track.name}'`);
  };

  const handleAutoPointDrag = (
    e: React.MouseEvent,
    track: Track,
    ptIndex: number,
    laneEl: HTMLDivElement | null
  ) => {
    e.stopPropagation();
    if (e.button === 2) {
      e.preventDefault();
      const next = structuredClone(project);
      const trk = next.tracks.find((t) => t.id === track.id);
      const lane = trk?.automation.find((l) => l.target === autoTarget);
      if (lane) {
        lane.points.splice(ptIndex, 1);
        commitProject(next, `Deleted automation point on '${track.name}'`);
      }
      return;
    }
    if (e.button !== 0 || !laneEl) return;
    const rect = laneEl.getBoundingClientRect();
    let moved = false;
    const onMove = (me: MouseEvent) => {
      moved = true;
      const beat = snapBeat(Math.max(0, (me.clientX - rect.left) / pxPerBeat));
      const val = Math.max(0, Math.min(1, 1 - (me.clientY - rect.top - 5) / Math.max(10, rect.height - 10)));
      const latest = useDawStore.getState().project;
      if (!latest) return;
      const next = structuredClone(latest);
      const trk = next.tracks.find((t) => t.id === track.id);
      const lane = trk?.automation.find((l) => l.target === autoTarget);
      if (lane && lane.points[ptIndex]) {
        lane.points[ptIndex].beat = beat;
        lane.points[ptIndex].value = Number(val.toFixed(3));
        useDawStore.setState({ project: next });
      }
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (moved) {
        const latest = useDawStore.getState().project;
        if (latest) {
          const sorted = structuredClone(latest);
          const trk = sorted.tracks.find((t) => t.id === track.id);
          const lane = trk?.automation.find((l) => l.target === autoTarget);
          if (lane) lane.points.sort((a, b) => a.beat - b.beat);
          commitProject(sorted, `Moved ${autoTarget} automation point on '${track.name}'`);
        }
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleAutoCurveDrag = (
    e: React.MouseEvent,
    track: Track,
    segIndex: number,
    initialCurve: number
  ) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    const startY = e.clientY;
    let moved = false;
    const onMove = (me: MouseEvent) => {
      const dy = me.clientY - startY;
      if (!moved && Math.abs(dy) < 2) return;
      moved = true;
      const nextCurve = Math.max(-1, Math.min(1, Number((initialCurve + dy * 0.022).toFixed(2))));
      const latest = useDawStore.getState().project;
      if (!latest) return;
      const next = structuredClone(latest);
      const trk = next.tracks.find((t) => t.id === track.id);
      const lane = trk?.automation.find((l) => l.target === autoTarget);
      if (lane && lane.points[segIndex]) {
        lane.points[segIndex].curve = nextCurve;
        useDawStore.setState({ project: next });
      }
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (moved) {
        const latest = useDawStore.getState().project;
        if (latest) commitProject(latest, `Adjusted ${autoTarget} curve tension on '${track.name}'`);
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const clearTrackAutomationLane = (track: Track) => {
    const next = structuredClone(project);
    const trk = next.tracks.find((t) => t.id === track.id);
    if (!trk) return;
    trk.automation = trk.automation.filter((l) => l.target !== autoTarget);
    commitProject(next, `Cleared ${autoTarget} automation on '${track.name}'`);
  };

  // --- Graphical Tempo Map Editing Helpers ---
  const TEMPO_MIN = 40;
  const TEMPO_MAX = 240;
  const bpmToTempoY = (bpm: number) => 6 + (1 - (Math.max(TEMPO_MIN, Math.min(TEMPO_MAX, bpm)) - TEMPO_MIN) / (TEMPO_MAX - TEMPO_MIN)) * 56;
  const tempoYToBpm = (y: number, height: number) => {
    const pct = Math.max(0, Math.min(1, 1 - (y - 6) / Math.max(10, height - 12)));
    return Math.round(TEMPO_MIN + pct * (TEMPO_MAX - TEMPO_MIN));
  };

  const handleTempoLaneClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const beat = snapBeat((e.clientX - rect.left) / pxPerBeat);
    const bpm = tempoYToBpm(e.clientY - rect.top, rect.height);
    const cur: TempoChange[] = [...(project.transport.tempo_map || [])];
    const nextMap = [
      ...cur.filter((pt) => Math.abs(pt.beat - beat) > 0.25),
      { beat, bpm, curve: 'ramp' as const },
    ].sort((a, b) => a.beat - b.beat);
    void setTempoMap(nextMap);
  };

  const handleTempoPointMouseDown = (
    e: React.MouseEvent,
    idx: number,
    laneEl: HTMLDivElement | null
  ) => {
    e.stopPropagation();
    const cur: TempoChange[] = [...(project.transport.tempo_map || [])].sort((a, b) => a.beat - b.beat);
    if (e.button === 2) {
      e.preventDefault();
      cur.splice(idx, 1);
      void setTempoMap(cur);
      return;
    }
    if (e.button !== 0 || !laneEl) return;
    const rect = laneEl.getBoundingClientRect();
    let latestMap = cur;
    let moved = false;
    const onMove = (me: MouseEvent) => {
      moved = true;
      const beat = snapBeat(Math.max(0, (me.clientX - rect.left) / pxPerBeat));
      const bpm = tempoYToBpm(me.clientY - rect.top, rect.height);
      latestMap = cur.map((pt, i) => (i === idx ? { ...pt, beat, bpm } : pt));
      const latest = useDawStore.getState().project;
      if (latest) {
        const next = structuredClone(latest);
        next.transport.tempo_map = [...latestMap].sort((a, b) => a.beat - b.beat);
        useDawStore.setState({ project: next });
      }
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (moved) {
        void setTempoMap([...latestMap].sort((a, b) => a.beat - b.beat));
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const toggleTempoPointCurve = (idx: number) => {
    const cur: TempoChange[] = [...(project.transport.tempo_map || [])].sort((a, b) => a.beat - b.beat);
    if (!cur[idx]) return;
    cur[idx] = { ...cur[idx], curve: cur[idx].curve === 'ramp' ? 'step' : 'ramp' };
    void setTempoMap(cur);
  };

  const renderTrackIcon = (track: Track) => {
    const cls = 'w-3.5 h-3.5 shrink-0';
    if (track.instrument.engine === 'audio' || track.type === 'audio') return <Mic className={cls} style={{ color: track.color }} />;
    if (track.instrument.engine === 'drums' || track.type === 'drums') return <Disc3 className={cls} style={{ color: track.color }} />;
    if (track.instrument.engine === 'sf2' || track.type === 'sf2') return <Music className={cls} style={{ color: track.color }} />;
    return <Sparkles className={cls} style={{ color: track.color }} />;
  };

  const anySolo = project.tracks.some((t) => t.solo);
  const trackGroups = project.track_groups || [];
  const collapsedGroupIds = new Set(trackGroups.filter((g) => g.collapsed).map((g) => g.id));
  const visibleTracks = project.tracks.filter((t) => !t.group_id || !collapsedGroupIds.has(t.group_id));
  const submitNewGroup = async () => {
    const clean = newGroupName.trim();
    if (!clean) {
      setCreatingGroup(false);
      setPendingGroupTrackId(null);
      return;
    }
    const initial = pendingGroupTrackId ? [pendingGroupTrackId] : selectedTrackId ? [selectedTrackId] : [];
    await createTrackGroup(clean, undefined, initial);
    setNewGroupName('');
    setCreatingGroup(false);
    setPendingGroupTrackId(null);
  };
  const ctxTrack = ctxMenu ? project.tracks.find((t) => t.id === ctxMenu.trackId) || null : null;
  const ctxClip = ctxTrack && ctxMenu ? ctxTrack.clips.find((c) => c.id === ctxMenu.clipId) || null : null;
  const CLIP_SWATCHES = ['#38bdf8', '#a855f7', '#ec4899', '#f59e0b', '#22c55e', '#f43f5e', '#2dd4bf', '#eab308'];

  const markers = [...(project.markers || [])].sort((a, b) => a.beat - b.beat);
  const tempoPoints = [...(project.transport.tempo_map || [])].sort((a, b) => a.beat - b.beat);
  const loopStartBar = Math.floor((project.transport.loop_start_beat || 0) / beatsPerBar) + 1;
  const loopEndBar = Math.max(loopStartBar, Math.round((project.transport.loop_end_beat || beatsPerBar * 4) / beatsPerBar));

  return (
    <div
      ref={rootRef}
      tabIndex={0}
      onKeyDown={handleRootKeyDown}
      className="flex flex-col h-full virgo-bg overflow-hidden select-none relative outline-none"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setIsFileDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsFileDragging(false);
      }}
      onDrop={(e) => handleExternalDrop(e, null)}
    >
      {/* Hidden External Audio Picker */}
      <input
        ref={audioFileInputRef}
        type="file"
        multiple
        accept=".mp3,.wav,.m4a,.ogg,.flac,.aac,.webm,audio/*"
        onChange={handleImportButtonChange}
        className="hidden"
      />

      {/* Glowing Drag-and-Drop Overlay */}
      {isFileDragging && (
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => handleExternalDrop(e, null)}
          onClick={() => setIsFileDragging(false)}
          className="absolute inset-0 z-50 bg-emerald-950/75 backdrop-blur-xs border-2 border-dashed border-[var(--v-primary-green)] flex flex-col items-center justify-center gap-2 pointer-events-auto"
        >
          <Upload className="w-9 h-9 text-[var(--v-primary-green)] animate-bounce" />
          <div className="text-sm font-semibold text-white">
            {tr ? 'Ses Dosyasını Zaman Çizelgesine Bırak' : 'Drop Audio File Onto Timeline'}
          </div>
          <div className="text-xs text-emerald-200 font-mono">
            {tr ? 'MP3 · WAV · M4A (Telefon Kayıtları) · OGG · FLAC' : 'MP3 · WAV · M4A (Phone Recordings) · OGG · FLAC'}
          </div>
        </div>
      )}

      {/* Pro Arrangement Toolbar (Modular, Responsive, Portal-Safe) */}
      <div className="min-h-10 py-1 virgo-panel border-b border-[var(--v-border)] px-3 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 shrink-0 relative z-40">
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex items-center gap-1.5 mr-1.5 shrink-0">
            <AudioLines className="w-3.5 h-3.5 text-[var(--v-primary-yellow)]" />
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--v-primary-yellow)] whitespace-nowrap">
              {tr ? 'Düzenleme' : 'Arrangement'}
            </span>
          </div>

          {/* Unified + Add Track Popover (Portaled to document.body so it NEVER paints behind tracks) */}
          <div className="relative shrink-0">
            <button
              ref={addTrackBtnRef}
              onClick={() => setShowAddTrackMenu((v) => !v)}
              className={`studio-btn-primary text-[11px] py-1 px-2.5 virgo-press ${
                showAddTrackMenu ? 'ring-1 ring-[var(--v-primary-green)]' : ''
              }`}
              title={tr ? 'Yeni kanal ekle (Synth, Enstrüman, Davul, Vokal)' : 'Add a new track (Synth, Real Instrument, Drums, Vocal)'}
            >
              <Plus className="w-3.5 h-3.5 shrink-0" />
              <span>{tr ? 'Kanal Ekle' : 'Add Track'}</span>
              <ChevronDown className={`w-3 h-3 shrink-0 opacity-80 transition-transform duration-150 ${showAddTrackMenu ? 'rotate-180' : ''}`} />
            </button>
            <PortalPopover
              open={showAddTrackMenu}
              anchorRef={addTrackBtnRef}
              onClose={() => setShowAddTrackMenu(false)}
              align="left"
              width={252}
              zIndexClass="z-[9950]"
              className="rounded-xl virgo-panel border border-[var(--v-border)] shadow-2xl p-1.5 virgo-modal-enter"
            >
                <div className="text-[9.5px] font-mono uppercase tracking-wider text-[var(--v-muted)] px-2.5 py-1">
                  {tr ? 'Kanal Türü Seç' : 'Choose Track Type'}
                </div>
                <button
                  onClick={() => {
                    addTrack('Synth Track', 'midi');
                    setShowAddTrackMenu(false);
                  }}
                  className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-[var(--v-elevated)] transition-colors flex items-center gap-2.5"
                >
                  <span className="w-7 h-7 rounded-md bg-emerald-500/15 border border-emerald-500/35 flex items-center justify-center shrink-0">
                    <Sparkles className="w-3.5 h-3.5 text-[var(--v-primary-green)]" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[var(--v-text)]">Synth / MIDI</div>
                    <div className="text-[10px] text-[var(--v-muted)] truncate">
                      {tr ? 'Polifonik sentezleyici ve akorlar' : 'Polyphonic synth, bass, leads & pads'}
                    </div>
                  </div>
                </button>
                <button
                  onClick={() => {
                    addTrack('Acoustic SF2', 'sf2');
                    setShowAddTrackMenu(false);
                  }}
                  className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-[var(--v-elevated)] transition-colors flex items-center gap-2.5"
                >
                  <span className="w-7 h-7 rounded-md bg-amber-500/15 border border-amber-500/35 flex items-center justify-center shrink-0">
                    <Music className="w-3.5 h-3.5 text-[var(--v-primary-yellow)]" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[var(--v-text)]">
                      {tr ? 'Gerçek Enstrüman (SF2)' : 'Real Instrument (SF2)'}
                    </div>
                    <div className="text-[10px] text-[var(--v-muted)] truncate">
                      {tr ? 'Piyano, gitar, yaylılar ve SoundFont' : 'Pianos, guitars, strings & SoundFonts'}
                    </div>
                  </div>
                </button>
                <button
                  onClick={() => {
                    addTrack('Drums', 'drums');
                    setShowAddTrackMenu(false);
                  }}
                  className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-[var(--v-elevated)] transition-colors flex items-center gap-2.5"
                >
                  <span className="w-7 h-7 rounded-md bg-purple-500/15 border border-purple-500/35 flex items-center justify-center shrink-0">
                    <Disc3 className="w-3.5 h-3.5 text-[var(--v-support-purple)]" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[var(--v-text)]">{tr ? 'Davul Kiti' : 'Drum Kit'}</div>
                    <div className="text-[10px] text-[var(--v-muted)] truncate">
                      {tr ? '16 adımlı ritim & davul örnekleri' : '16-step sequencer & sample kits'}
                    </div>
                  </div>
                </button>
                <button
                  onClick={() => {
                    addTrack('Vocal Track', 'audio');
                    setShowAddTrackMenu(false);
                  }}
                  className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-[var(--v-elevated)] transition-colors flex items-center gap-2.5"
                >
                  <span className="w-7 h-7 rounded-md bg-pink-500/15 border border-pink-500/35 flex items-center justify-center shrink-0">
                    <Mic className="w-3.5 h-3.5 text-[var(--v-support-pink)]" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[var(--v-text)]">{tr ? 'Vokal / Ses' : 'Vocal / Audio'}</div>
                    <div className="text-[10px] text-[var(--v-muted)] truncate">
                      {tr ? 'Mikrofon kaydı, şarkı söyleme ve AI vokal' : 'Mic recording, audio clips & AI vocals'}
                    </div>
                  </div>
                </button>
            </PortalPopover>
          </div>

          <button
            onClick={() => audioFileInputRef.current?.click()}
            className="studio-btn border-sky-400/40 text-sky-300"
            title={tr ? 'MP3, WAV, M4A (telefon kayıtları), OGG veya FLAC dosyasını içe aktar' : 'Import MP3, WAV, M4A (phone recordings), OGG or FLAC onto timeline (or drag & drop files directly)'}
          >
            <Upload className="w-3 h-3 text-sky-400" /> {tr ? 'İçe Aktar' : 'Import'}
          </button>
          <button
            onClick={() => {
              setPendingGroupTrackId(selectedTrackId);
              setCreatingGroup(true);
            }}
            className="studio-btn border-amber-400/40 text-amber-300"
            title={tr ? 'Yeni Kanal Grubu Oluştur (toplu susturma/solo için)' : 'Create Track Group (for 1-click group Mute / Solo A/B testing)'}
          >
            <FolderPlus className="w-3 h-3 text-amber-400" /> {tr ? 'Grup' : 'Group'}
          </button>

          {/* + Marker Popover */}
          <div className="relative shrink-0">
            <button
              ref={markerBtnRef}
              onClick={() => setShowMarkerMenu((v) => !v)}
              className={`studio-btn border-yellow-400/40 text-yellow-200 ${showMarkerMenu ? 'studio-btn-active' : ''}`}
              title={tr ? 'İmleç konumuna şarkı bölümü işaretçisi ekle (Intro/Verse/Chorus)' : 'Add a Section Marker (Intro, Verse, Chorus, Bridge) at playhead'}
            >
              <Flag className="w-3 h-3 text-yellow-300" /> {tr ? 'İşaret' : 'Marker'}
              {markers.length > 0 && <span className="text-[9px] font-mono opacity-80">({markers.length})</span>}
            </button>
            <PortalPopover
              open={showMarkerMenu}
              anchorRef={markerBtnRef}
              onClose={() => setShowMarkerMenu(false)}
              align="left"
              width={248}
              zIndexClass="z-[9950]"
              className="rounded-xl virgo-panel border border-[var(--v-border)] shadow-2xl p-2.5 space-y-2 virgo-modal-enter"
            >
              <div className="flex items-center justify-between text-[10px] font-mono uppercase text-[var(--v-muted)]">
                <span>{tr ? 'Bölüm İşaretçisi' : 'Section Marker'}</span>
                <span className="text-[var(--v-primary-yellow)]">
                  Bar {Math.floor(currentBeat / beatsPerBar) + 1}
                </span>
              </div>
              <div className="flex flex-wrap gap-1">
                {MARKER_PRESETS.map((mp) => (
                  <button
                    key={mp.name}
                    onClick={() => {
                      void addMarker(mp.name, snapBeat(currentBeat), mp.color);
                      setShowMarkerMenu(false);
                    }}
                    className="px-2 py-0.5 rounded text-[10px] font-semibold border border-white/15 hover:brightness-110 transition-all"
                    style={{ backgroundColor: `${mp.color}28`, color: mp.color, borderColor: `${mp.color}66` }}
                  >
                    + {mp.name}
                  </button>
                ))}
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void addMarker(markerDraftName, snapBeat(currentBeat), markerDraftColor);
                  setShowMarkerMenu(false);
                }}
                className="flex items-center gap-1.5 pt-1 border-t border-[var(--v-border-soft)]"
              >
                <input
                  value={markerDraftName}
                  onChange={(e) => setMarkerDraftName(e.target.value)}
                  placeholder="Custom label..."
                  className="studio-input flex-1 py-1 text-[11px]"
                />
                <input
                  type="color"
                  value={markerDraftColor}
                  onChange={(e) => setMarkerDraftColor(e.target.value)}
                  className="w-6 h-6 rounded bg-transparent border border-[var(--v-border)] cursor-pointer shrink-0"
                  title="Marker color"
                />
                <button type="submit" className="studio-btn-primary py-1 px-2 text-[10px]">
                  {tr ? 'Ekle' : 'Add'}
                </button>
              </form>
            </PortalPopover>
          </div>

          {/* Graphical Tempo Curve Lane Toggle */}
          <button
            onClick={() => setShowTempoLane(!showTempoLane)}
            className={`studio-btn ${showTempoLane ? 'studio-btn-active text-amber-200 border-amber-400/60' : 'text-slate-300'}`}
            title={tr ? 'Grafiksel Tempo Eğrisi şeridini aç/kapat' : 'Toggle Graphical Tempo Map Lane (Step & Ramp BPM changes)'}
          >
            <Activity className="w-3 h-3 text-amber-400" /> Tempo
            {tempoPoints.length > 0 && <span className="text-[9px] font-mono text-amber-300">({tempoPoints.length})</span>}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Select vs FL-style Clip Paint Brush Toggle */}
          <div className="flex items-center rounded border border-[var(--v-border)] bg-[var(--v-surface)] p-0.5 gap-0.5">
            <button
              onClick={() => setArrangementTool('select')}
              className={`px-2 py-0.5 rounded text-[10px] font-mono font-semibold flex items-center gap-1 transition-all ${
                arrangementTool === 'select'
                  ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] border border-[var(--v-primary-green)]/50'
                  : 'text-slate-400 hover:text-slate-200 border border-transparent'
              }`}
              title={tr ? 'Seç / Taşı Aracı (B ile fırçaya geç)' : 'Select & Move Tool (press B for Paint Brush)'}
            >
              <MousePointer2 className="w-3 h-3" /> {tr ? 'Seç' : 'Select'}
            </button>
            <button
              onClick={() => setArrangementTool('paint')}
              className={`px-2 py-0.5 rounded text-[10px] font-mono font-semibold flex items-center gap-1 transition-all ${
                arrangementTool === 'paint'
                  ? 'bg-[var(--v-primary-green)]/20 text-[var(--v-primary-green)] border border-[var(--v-primary-green)]/60 shadow-[0_0_8px_rgba(74,222,128,0.2)]'
                  : 'text-slate-400 hover:text-slate-200 border border-transparent'
              }`}
              title={tr ? 'Klip Boyama Fırçası (B) — tıklayıp sürükleyerek klibi arka arkaya boya' : 'Clip Paint Brush (B) — click & drag across bars to paint clip copies'}
            >
              <Paintbrush className="w-3 h-3" /> {tr ? 'Boya' : 'Paint'}
            </button>
          </div>
          {arrangementTool === 'paint' && (
            <button
              onClick={() => setPaintLinked((v) => !v)}
              className={`px-2 py-1 rounded text-[10px] font-mono font-semibold border transition-all flex items-center gap-1 ${
                paintLinked
                  ? 'bg-amber-400/20 border-amber-400/60 text-amber-300'
                  : 'bg-[var(--v-surface)] border-[var(--v-border)] text-slate-400 hover:text-slate-200'
              }`}
              title={
                paintLinked
                  ? tr
                    ? 'Bağlı Desen AÇIK: Boyanan MIDI kopyaları birlikte güncellenir'
                    : 'Linked Pattern ON: painted MIDI clips stay synced when edited in Piano Roll'
                  : tr
                  ? 'Bağlı Desen KAPALI: Her boyanan klip bağımsız olur'
                  : 'Linked Pattern OFF: painted clips are independent copies'
              }
            >
              <Link2 className="w-3 h-3" /> {paintLinked ? (tr ? 'Bağlı' : 'Linked') : (tr ? 'Bağımsız' : 'Unique')}
            </button>
          )}

          <div className="h-4 w-px bg-[var(--v-border)] mx-0.5" />

          {selectedClipIds.length > 1 && (
            <span className="px-1.5 py-0.5 rounded bg-sky-500/20 border border-sky-400/45 text-sky-200 text-[10px] font-mono">
              {selectedClipIds.length} {tr ? 'klip' : 'clips'}
            </span>
          )}
          <button
            onClick={splitSelectedClip}
            disabled={!selectedClipId}
            className="studio-btn disabled:opacity-35"
            title={tr ? 'Seçili Klibi İmleçten Böl (Ctrl+B)' : 'Split Selected Clip at Playhead'}
          >
            <Scissors className="w-3 h-3" /> {tr ? 'Böl' : 'Split'}
          </button>
          <button
            onClick={duplicateSelectedClip}
            disabled={!selectedClipId && selectedClipIds.length === 0}
            className="studio-btn disabled:opacity-35"
            title={tr ? 'Seçili Klibi/Klipleri Çoğalt (Ctrl+D)' : 'Duplicate Selected Clip(s) (Ctrl+D)'}
          >
            <Copy className="w-3 h-3" /> {tr ? 'Çoğalt' : 'Dup'}
          </button>
          <button
            onClick={deleteSelectedClip}
            disabled={!selectedClipId && selectedClipIds.length === 0}
            className="studio-btn disabled:opacity-35 hover:text-rose-400"
            title={tr ? 'Seçili Klibi/Klipleri Sil (Del)' : 'Delete Selected Clip(s) (Del)'}
          >
            <Trash2 className="w-3 h-3" />
          </button>

          <div className="h-4 w-px bg-[var(--v-border)] mx-1" />

          {/* Grid Snap Selector */}
          <span className="text-[10px] text-[var(--v-muted)] font-mono">{tr ? 'Izgara:' : 'Snap:'}</span>
          <select
            value={snapDiv}
            onChange={(e) => setSnapDiv(Number(e.target.value))}
            className="studio-input py-0.5 px-1.5 text-[10px] font-mono"
            title={tr ? 'Zaman Çizelgesi Izgara Hassasiyeti' : 'Timeline Grid Snap Resolution'}
          >
            <option value={4}>1/16</option>
            <option value={2}>1/8</option>
            <option value={1}>{tr ? 'Vuruş' : 'Beat'}</option>
            <option value={0}>{tr ? 'Serbest' : 'Free'}</option>
          </select>

          <span className="text-[10px] text-[var(--v-muted)] font-mono ml-1">{tr ? 'Döngü:' : 'Loop:'}</span>
          <input
            type="number"
            min={1}
            max={64}
            value={Math.max(1, Math.round(project.transport.loop_end_beat / beatsPerBar))}
            onChange={(e) => {
              const bars = Math.max(1, Math.min(64, Number(e.target.value) || 4));
              const minEnd = (project.transport.loop_start_beat || 0) + beatsPerBar;
              updateTransport({ loop_end_beat: Math.max(minEnd, bars * beatsPerBar) });
            }}
            className="studio-input w-12 text-center font-mono text-[11px]"
            title={tr ? 'Ölçü Cinsinden Döngü Uzunluğu' : 'Loop Length in Bars'}
          />

          {/* Time-Range Structural Arrangement Operations (Duplicate / Insert Silence / Ripple Cut) */}
          <div className="relative shrink-0">
            <button
              ref={rangeBtnRef}
              onClick={() => setShowRangeMenu((v) => !v)}
              className={`studio-btn text-[10px] ${showRangeMenu ? 'studio-btn-active' : 'text-violet-200 border-violet-400/35'}`}
              title={tr ? 'Döngü aralığında zaman işlemleri (Çoğalt / Sessizlik Ekle / Kes)' : 'Time-Range operations on Loop region (Duplicate / Insert Silence / Ripple Delete)'}
            >
              {tr ? 'Aralık' : 'Range'} <ChevronDown className="w-3 h-3 opacity-75" />
            </button>
            <PortalPopover
              open={showRangeMenu}
              anchorRef={rangeBtnRef}
              onClose={() => setShowRangeMenu(false)}
              align="right"
              width={236}
              zIndexClass="z-[9950]"
              className="rounded-xl virgo-panel border border-[var(--v-border)] shadow-2xl p-1.5 space-y-1 virgo-modal-enter"
            >
              <div className="px-2 py-1 text-[9.5px] font-mono uppercase text-[var(--v-muted)] flex items-center justify-between border-b border-[var(--v-border-soft)]">
                <span>{tr ? 'Zaman Aralığı' : 'Loop Range'}</span>
                <span className="text-[var(--v-primary-yellow)]">
                  Bar {loopStartBar}–{loopEndBar}
                </span>
              </div>
              <button
                onClick={() => {
                  setShowRangeMenu(false);
                  void runTimeRangeOp('duplicate_range', project.transport.loop_start_beat, project.transport.loop_end_beat);
                }}
                className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-white/10 text-xs flex items-center justify-between"
              >
                <span>{tr ? 'Aralığı Çoğalt' : 'Duplicate Range'}</span>
                <span className="text-[9.5px] font-mono text-slate-500">Ctrl+Shift+D</span>
              </button>
              <button
                onClick={() => {
                  setShowRangeMenu(false);
                  void runTimeRangeOp('insert_silence', project.transport.loop_start_beat, project.transport.loop_end_beat);
                }}
                className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-white/10 text-xs flex items-center justify-between"
              >
                <span>{tr ? 'Sessizlik Ekle' : 'Insert Silence'}</span>
                <span className="text-[9.5px] font-mono text-emerald-400">+{loopEndBar - loopStartBar + 1}b</span>
              </button>
              <button
                onClick={() => {
                  setShowRangeMenu(false);
                  void runTimeRangeOp('delete_range', project.transport.loop_start_beat, project.transport.loop_end_beat);
                }}
                className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-rose-500/20 text-rose-300 text-xs flex items-center justify-between"
              >
                <span>{tr ? 'Aralığı Kes (Kaydır)' : 'Delete Range (Ripple)'}</span>
                <span className="text-[9.5px] font-mono text-rose-400/80">Cut</span>
              </button>
            </PortalPopover>
          </div>

          <div className="h-4 w-px bg-[var(--v-border)] mx-0.5" />

          <button
            onClick={toggleFollowPlayhead}
            className={`px-2 py-1 rounded text-[10px] font-mono font-semibold border transition-all flex items-center gap-1 ${
              followPlayhead
                ? 'bg-[var(--v-primary-green)]/20 border-[var(--v-primary-green)]/70 text-[var(--v-primary-green)] shadow-[0_0_8px_rgba(74,222,128,0.2)]'
                : 'bg-[var(--v-surface)] border-[var(--v-border)] text-slate-400 hover:text-slate-200'
            }`}
            title={followPlayhead ? (tr ? 'İmleci Takip Et: AÇIK' : 'Follow Playhead: ON (click to disable auto-scroll)') : (tr ? 'İmleci Takip Et: KAPALI' : 'Follow Playhead: OFF (click to auto-scroll timeline during playback)')}
          >
            <ArrowRightToLine className="w-3 h-3" /> {tr ? 'Takip' : 'Follow'}
          </button>

          <button
            onClick={() => setLaneHeight((h) => (h === 84 ? 106 : h === 106 ? 68 : 84))}
            className="studio-btn px-1.5 text-[10px] font-mono"
            title={tr ? 'Kanal Yüksekliğini Değiştir' : 'Cycle Track Lane Height'}
          >
            {laneHeight === 106 ? (tr ? 'Büyük' : 'Tall') : laneHeight === 68 ? (tr ? 'İnce' : 'Slim') : (tr ? 'Orta' : 'Med')}
          </button>
          <button onClick={fitToSong} className="studio-btn px-1.5" title={tr ? 'Tüm Şarkıyı Ekrana Sığdır' : 'Fit Entire Song to View'}>
            <Maximize2 className="w-3 h-3" />
          </button>
          <button onClick={() => setPxPerBeat((z) => Math.max(12, z - 5))} className="studio-btn px-1.5" title={tr ? 'Uzaklaştır' : 'Zoom Out'}>
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button onClick={() => setPxPerBeat((z) => Math.min(84, z + 5))} className="studio-btn px-1.5" title={tr ? 'Yakınlaştır' : 'Zoom In'}>
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Track Groups Bar (1-Click Group Mute / Solo / Exclusive A/B / Collapse) */}
      {(trackGroups.length > 0 || creatingGroup) && (
        <div className="min-h-8 py-1 px-3 virgo-panel border-b border-[var(--v-border)] flex flex-wrap items-center gap-1.5 shrink-0 text-[11px]">
          <span className="text-[10px] font-mono uppercase tracking-wider text-[var(--v-muted)] mr-1">
            {tr ? 'Gruplar:' : 'Groups:'}
          </span>
          {trackGroups.map((grp) => {
            const members = project.tracks.filter((t) => t.group_id === grp.id);
            const allMuted = members.length > 0 && members.every((t) => t.mute);
            const someMuted = members.some((t) => t.mute);
            const allSoloed = members.length > 0 && members.every((t) => t.solo);
            const someSoloed = members.some((t) => t.solo);
            return (
              <div
                key={grp.id}
                className="flex items-center gap-1 px-2 py-0.5 rounded-md border bg-[var(--v-surface)]/90"
                style={{ borderColor: `${grp.color}66` }}
              >
                <button
                  onClick={() => toggleGroupCollapsed(grp.id)}
                  className="text-slate-400 hover:text-white transition-colors"
                  title={grp.collapsed ? (tr ? 'Grup kanallarını genişlet' : 'Expand group tracks') : (tr ? 'Grup kanallarını gizle' : 'Collapse group tracks')}
                >
                  {grp.collapsed ? <ChevronDown className="w-3 h-3 -rotate-90" /> : <ChevronDown className="w-3 h-3" />}
                </button>
                <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: grp.color }} />
                <span className="font-semibold text-slate-100 max-w-[120px] truncate">{grp.name}</span>
                <span className="text-[9.5px] font-mono text-[var(--v-muted)]">({members.length})</span>
                <button
                  onClick={() => toggleGroupMute(grp.id)}
                  disabled={members.length === 0}
                  className={`w-[18px] h-[18px] rounded-[3px] text-[9px] font-bold border transition-all disabled:opacity-35 ${
                    allMuted
                      ? 'bg-amber-400 border-amber-300 text-black shadow-[0_0_6px_rgba(251,191,36,0.5)]'
                      : someMuted
                      ? 'bg-amber-400/25 border-amber-400/70 text-amber-200'
                      : 'bg-[#121722] border-[#263046] text-slate-400 hover:text-white'
                  }`}
                  title={tr ? `Grubun tüm kanallarını sustur / aç (${members.length} kanal)` : `Mute / Unmute all ${members.length} tracks in '${grp.name}'`}
                >
                  M
                </button>
                <button
                  onClick={(e) => toggleGroupSolo(grp.id, e.altKey)}
                  disabled={members.length === 0}
                  className={`w-[18px] h-[18px] rounded-[3px] text-[9px] font-bold border transition-all disabled:opacity-35 ${
                    allSoloed
                      ? 'bg-sky-400 border-sky-300 text-black shadow-[0_0_6px_rgba(56,189,248,0.5)]'
                      : someSoloed
                      ? 'bg-sky-400/25 border-sky-400/70 text-sky-200'
                      : 'bg-[#121722] border-[#263046] text-slate-400 hover:text-white'
                  }`}
                  title={
                    tr
                      ? `Grubu Solo yap (Alt+Tık: Sadece bu grubu Solo yap)`
                      : `Solo all ${members.length} tracks in '${grp.name}' (Alt+Click for Exclusive Solo A/B)`
                  }
                >
                  S
                </button>
                <button
                  onClick={() => deleteTrackGroup(grp.id)}
                  className="text-slate-500 hover:text-rose-400 ml-0.5"
                  title={tr ? 'Grubu kaldır (kanallar silinmez)' : 'Remove group (keeps all tracks)'}
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            );
          })}

          {creatingGroup && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void submitNewGroup();
              }}
              className="flex items-center gap-1"
            >
              <input
                autoFocus
                value={newGroupName}
                onChange={(e) => setNewGroupName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setCreatingGroup(false);
                    setNewGroupName('');
                    setPendingGroupTrackId(null);
                  }
                }}
                placeholder={tr ? 'Örn: JA Vokaller' : 'e.g. JA Vocals'}
                className="studio-input py-0.5 px-2 text-[11px] w-32"
              />
              <button type="submit" className="studio-btn py-0.5 px-2 text-[10px] text-[var(--v-primary-green)] border-[var(--v-primary-green)]/50">
                {tr ? 'Ekle' : 'Add'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setCreatingGroup(false);
                  setNewGroupName('');
                  setPendingGroupTrackId(null);
                }}
                className="text-slate-400 hover:text-white p-0.5"
              >
                <X className="w-3 h-3" />
              </button>
            </form>
          )}
        </div>
      )}

      {/* Main Split: Fixed Pro Track Headers + Scrollable Studio Timeline */}
      <div ref={scrollContainerRef} className="flex-1 flex overflow-auto relative">
        {/* Track Header Column */}
        <div className="w-[268px] shrink-0 min-h-full h-max virgo-panel border-r border-[var(--v-border)] sticky left-0 z-30 shadow-[4px_0_16px_rgba(0,0,0,0.35)]">
          {/* Ruler Header Corner */}
          <div className="h-12 border-b border-[var(--v-border)] px-3 flex items-center justify-between text-[10px] text-[var(--v-muted)] font-mono bg-[var(--v-surface)]/80 sticky top-0 z-30">
            <div className="flex items-center gap-2">
              <span className="uppercase tracking-wider font-semibold text-slate-300">{tr ? 'Kanallar' : 'Tracks'}</span>
              <span className="px-1.5 py-0.5 rounded bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] text-[9px]">
                {project.tracks.length}
              </span>
            </div>
            <span className="text-[9px] tracking-widest uppercase opacity-75">
              {project.transport.time_signature_num}/{project.transport.time_signature_den} · {Math.round(project.transport.bpm)} BPM
            </span>
          </div>

          {/* Synchronized Tempo Curve Lane Left Header */}
          {showTempoLane && (
            <div className="h-[68px] border-b border-[var(--v-border)] px-3 py-1.5 bg-[#0e131e] flex flex-col justify-between">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-amber-300 flex items-center gap-1">
                  <Activity className="w-3 h-3" /> Tempo Map
                </span>
                {tempoPoints.length > 0 && (
                  <button
                    onClick={() => void setTempoMap([])}
                    className="text-[9px] px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-300 hover:bg-rose-500/25"
                    title="Clear all tempo automation points"
                  >
                    Reset
                  </button>
                )}
              </div>
              <div className="flex items-center justify-between text-[9.5px] font-mono text-slate-400">
                <span>Base: {Math.round(project.transport.bpm)} BPM</span>
                <span className="text-amber-200/80">{tempoPoints.length} pt(s)</span>
              </div>
              <div className="text-[8.5px] text-slate-500 truncate">
                Click: add · Drag: move · Dbl-click: step/ramp
              </div>
            </div>
          )}

          {visibleTracks.map((track) => {
            const trkIdx = project.tracks.findIndex((t) => t.id === track.id);
            const trackGroup = track.group_id ? trackGroups.find((g) => g.id === track.group_id) || null : null;
            const selected = track.id === selectedTrackId;
            const autoOpen = expandedAutoTrackId === track.id;
            const isAudible = !track.mute && (!anySolo || track.solo);
            const rawPeak = meters.trackPeaks?.[track.id] ?? 0;
            const meterPct = isAudible ? Math.min(100, Math.round(Math.pow(Math.min(1, rawPeak), 0.65) * 100)) : 0;
            const isDropTarget = dropTargetTrackId === track.id && dragTrackId !== track.id;

            return (
              <div
                key={track.id}
                data-track-header-id={track.id}
                data-track-header-idx={trkIdx}
                className={`border-b border-[var(--v-border-soft)] group/trk transition-all ${
                  isDropTarget
                    ? 'border-t-2 border-t-[var(--v-primary-yellow)] shadow-[inset_0_3px_0_0_var(--v-primary-yellow)]'
                    : ''
                } ${dragTrackId === track.id ? 'opacity-40 scale-[0.99]' : ''}`}
              >
                <div
                  onClick={() => selectTrack(track.id)}
                  style={{
                    height: laneHeight,
                    background: selected
                      ? `linear-gradient(90deg, ${track.color}1e 0%, var(--v-elevated) 28%, var(--v-elevated) 100%)`
                      : undefined,
                  }}
                  className={`pl-2 pr-2 py-1.5 flex items-stretch gap-1.5 cursor-pointer transition-colors relative ${
                    selected ? '' : 'hover:bg-[var(--v-surface)]/80'
                  } ${!isAudible ? 'opacity-55' : ''}`}
                >
                  {/* Color Accent Spine */}
                  <div
                    className="absolute left-0 top-0 bottom-0 w-[3px]"
                    style={{
                      backgroundColor: track.color,
                      boxShadow: selected ? `0 0 10px ${track.color}` : 'none',
                    }}
                  />

                  {/* Drag Grip & Quick Up/Down Track Reorder */}
                  <div
                    className="flex flex-col items-center justify-center gap-0.5 pl-0.5 text-slate-600 shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      onClick={() => reorderTracks(trkIdx, trkIdx - 1)}
                      disabled={trkIdx === 0}
                      className="opacity-0 group-hover/trk:opacity-100 disabled:!opacity-0 hover:text-[var(--v-primary-yellow)] transition-opacity p-0"
                      title={tr ? 'Kanalı yukarı taşı' : 'Move track up'}
                    >
                      <ChevronUp className="w-3 h-3" />
                    </button>
                    <span
                      onMouseDown={(e) => {
                        if (e.button !== 0) return;
                        e.preventDefault();
                        e.stopPropagation();
                        const startY = e.clientY;
                        let active = false;
                        let latestToIdx = trkIdx;
                        const onMove = (me: MouseEvent) => {
                          if (!active && Math.abs(me.clientY - startY) < 4) return;
                          const under = document.elementFromPoint(me.clientX, me.clientY) as HTMLElement | null;
                          const hdr = under?.closest('[data-track-header-id]') as HTMLElement | null;
                          const targetId = hdr?.getAttribute('data-track-header-id') || null;
                          const targetIdxStr = hdr?.getAttribute('data-track-header-idx');
                          if (targetIdxStr !== null && targetIdxStr !== undefined) {
                            latestToIdx = Number(targetIdxStr);
                          }
                          setDropTargetTrackId(targetId && targetId !== track.id ? targetId : null);
                          const hint =
                            targetId && targetId !== track.id
                              ? `Drop at Track #${latestToIdx + 1}`
                              : 'Drag vertically to reorder track';
                          if (!active) {
                            active = true;
                            setDragTrackId(track.id);
                            useDragStore.getState().startDrag({
                              payload: {
                                kind: 'track',
                                trackId: track.id,
                                trackName: track.name,
                                color: track.color,
                                index: trkIdx,
                              },
                              title: track.name,
                              subtitle: track.instrument.preset_name,
                              badge: `#${trkIdx + 1}`,
                              accent: track.color,
                              x: me.clientX,
                              y: me.clientY,
                              hint,
                              validDrop: Boolean(targetId && targetId !== track.id),
                            });
                          } else {
                            useDragStore.getState().moveDrag(
                              me.clientX,
                              me.clientY,
                              hint,
                              Boolean(targetId && targetId !== track.id)
                            );
                          }
                        };
                        const onUp = () => {
                          window.removeEventListener('mousemove', onMove);
                          window.removeEventListener('mouseup', onUp);
                          setDragTrackId(null);
                          setDropTargetTrackId(null);
                          useDragStore.getState().endDrag();
                          if (active && latestToIdx !== trkIdx) {
                            reorderTracks(trkIdx, latestToIdx);
                          }
                        };
                        window.addEventListener('mousemove', onMove);
                        window.addEventListener('mouseup', onUp);
                      }}
                      className="cursor-grab active:cursor-grabbing hover:text-[var(--v-primary-yellow)] p-0.5 rounded"
                      data-vtip-title="Reorder Track"
                      data-vtip-desc="Grab and drag vertically to move this track up or down in the arrangement."
                    >
                      <GripVertical className="w-3.5 h-3.5" />
                    </span>
                    <button
                      onClick={() => reorderTracks(trkIdx, trkIdx + 1)}
                      disabled={trkIdx === project.tracks.length - 1}
                      className="opacity-0 group-hover/trk:opacity-100 disabled:!opacity-0 hover:text-[var(--v-primary-yellow)] transition-opacity p-0"
                      title={tr ? 'Kanalı aşağı taşı' : 'Move track down'}
                    >
                      <ChevronDown className="w-3 h-3" />
                    </button>
                  </div>

                  {/* Main Controls */}
                  <div className="flex-1 min-w-0 flex flex-col justify-between pl-1">
                    {/* Top Row: Index + Icon + Name + M/S/R */}
                    <div className="flex items-start justify-between gap-1.5">
                      <div className="min-w-0 flex items-center gap-1.5">
                        <span className="text-[9px] font-mono text-[var(--v-muted)] w-4 shrink-0">
                          {String(trkIdx + 1).padStart(2, '0')}
                        </span>
                        {renderTrackIcon(track)}
                        <div className="min-w-0">
                          <div className="flex items-center gap-1 min-w-0">
                            <span className="text-[12px] font-semibold text-slate-100 truncate leading-tight">
                              {track.name}
                            </span>
                            {track.frozen && (
                              <span
                                className="px-1 py-0 rounded bg-cyan-400/20 border border-cyan-400/50 text-cyan-200 text-[8px] font-mono font-bold shrink-0"
                                title="Track is frozen to 24-bit WAV stem (~0% live synth/FX CPU)"
                              >
                                FROZEN
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-1 mt-0.5 min-w-0">
                            <span className="text-[9.5px] text-[var(--v-muted)] truncate font-mono leading-tight">
                              {track.instrument.preset_name}
                            </span>
                            <select
                              value={track.group_id || ''}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => {
                                const val = e.target.value;
                                if (val === '__new__') {
                                  setPendingGroupTrackId(track.id);
                                  setCreatingGroup(true);
                                } else {
                                  void assignTrackToGroup(track.id, val || null);
                                }
                              }}
                              className="text-[8.5px] font-mono rounded px-1 py-0 bg-[#101521] border cursor-pointer max-w-[74px] truncate"
                              style={{
                                borderColor: trackGroup ? `${trackGroup.color}88` : 'rgba(148,163,184,0.25)',
                                color: trackGroup ? trackGroup.color : '#94a3b8',
                              }}
                              title={tr ? 'Bu kanalı bir gruba ata' : 'Assign track to a group'}
                            >
                              <option value="">{tr ? 'Grup yok' : 'No Grp'}</option>
                              {trackGroups.map((g) => (
                                <option key={g.id} value={g.id}>
                                  {g.name}
                                </option>
                              ))}
                              <option value="__new__">{tr ? '+ Yeni Grup...' : '+ New Group...'}</option>
                            </select>
                          </div>
                        </div>
                      </div>

                      {/* Tactile M / S / R Hardware Pills */}
                      <div className="flex items-center gap-0.5 shrink-0 pt-0.5">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            updateTrackMixer(track.id, { mute: !track.mute });
                          }}
                          className={`w-[20px] h-[20px] rounded-[4px] text-[9.5px] font-bold border transition-all ${
                            track.mute
                              ? 'bg-amber-400 border-amber-300 text-black shadow-[0_0_8px_rgba(251,191,36,0.5)]'
                              : 'bg-[#121722] border-[#263046] text-slate-400 hover:text-white'
                          }`}
                          title="Mute Track"
                        >
                          M
                        </button>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            updateTrackMixer(track.id, { solo: !track.solo });
                          }}
                          className={`w-[20px] h-[20px] rounded-[4px] text-[9.5px] font-bold border transition-all ${
                            track.solo
                              ? 'bg-sky-400 border-sky-300 text-black shadow-[0_0_8px_rgba(56,189,248,0.5)]'
                              : 'bg-[#121722] border-[#263046] text-slate-400 hover:text-white'
                          }`}
                          title="Solo Track"
                        >
                          S
                        </button>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            updateTrackMixer(track.id, { armed: !track.armed });
                          }}
                          className={`w-[20px] h-[20px] rounded-[4px] text-[9.5px] font-bold border transition-all ${
                            track.armed
                              ? 'bg-rose-500 border-rose-400 text-white shadow-[0_0_8px_rgba(244,63,94,0.55)]'
                              : 'bg-[#121722] border-[#263046] text-slate-400 hover:text-white'
                          }`}
                          title="Arm Track for Recording"
                        >
                          R
                        </button>
                      </div>
                    </div>

                    {/* Bottom Row: Volume Fader + dB Readout + Pan + Auto/Delete */}
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex items-center gap-1.5 flex-1 min-w-0">
                        <input
                          type="range"
                          draggable={false}
                          min={0}
                          max={1.5}
                          step={0.02}
                          value={track.volume}
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => updateTrackMixer(track.id, { volume: Number(e.target.value) })}
                          onContextMenu={(e) =>
                            openAutomateMenu(e, {
                              trackId: track.id,
                              target: 'volume',
                              label: `${track.name} · Volume`,
                              seedValue: Math.max(0, Math.min(1, track.volume / 1.5)),
                            })
                          }
                          className="studio-fader w-20"
                          title={`Track Volume (${gainToDbLabel(track.volume)}) · Right-click to automate`}
                        />
                        <span className="text-[9px] font-mono text-slate-400 tabular-nums w-11 shrink-0">
                          {gainToDbLabel(track.volume)}
                        </span>
                      </div>
                      <div className="flex items-center gap-0.5 shrink-0">
                        {(() => {
                          const compClip = track.clips.find((c) => (c.takes?.length || 0) > 0);
                          if (!compClip) return null;
                          const takesOpen = expandedTakesTrackId === track.id;
                          return (
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                setExpandedTakesTrackId(takesOpen ? null : track.id);
                              }}
                              className={`px-1 py-0.5 rounded text-[9px] font-mono inline-flex items-center gap-0.5 transition-colors ${
                                takesOpen
                                  ? 'bg-emerald-500/30 text-emerald-200 border border-emerald-400/50'
                                  : 'text-emerald-300/80 hover:text-emerald-200 hover:bg-emerald-500/15'
                              }`}
                              title={`Expand ${compClip.takes!.length} inline Take Lanes for vocal comping`}
                            >
                              <Layers className="w-2.5 h-2.5" /> {compClip.takes!.length}
                            </button>
                          );
                        })()}
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            void toggleTrackFreeze(track.id);
                          }}
                          className={`p-1 rounded transition-colors ${
                            track.frozen
                              ? 'bg-cyan-400/25 text-cyan-200 border border-cyan-400/60 shadow-[0_0_8px_rgba(34,211,238,0.35)]'
                              : 'text-slate-500 hover:text-cyan-300 hover:bg-cyan-500/10'
                          }`}
                          title={
                            track.frozen
                              ? 'Unfreeze Track (restore live synth, FX & plugins)'
                              : '1-Click Freeze Track to 24-bit WAV (0% synth/FX CPU)'
                          }
                        >
                          <Snowflake className="w-3 h-3" />
                        </button>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setExpandedAutoTrackId(autoOpen ? null : track.id);
                          }}
                          className={`p-1 rounded transition-colors ${
                            autoOpen
                              ? 'bg-violet-500/30 text-violet-200'
                              : 'text-slate-500 hover:text-slate-200 hover:bg-white/5'
                          }`}
                          title="Toggle Universal Curved Automation Lane"
                        >
                          <SlidersHorizontal className="w-3 h-3" />
                        </button>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            deleteTrack(track.id);
                          }}
                          className="p-1 rounded text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 transition-colors"
                          title="Delete Track"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Live Vertical LED Peak Meter Strip */}
                  <div
                    className="w-2 rounded-full bg-[#090c12] border border-white/10 overflow-hidden flex flex-col justify-end shrink-0 my-0.5"
                    title="Live Track Level Meter"
                  >
                    <div
                      className="w-full rounded-full transition-[height] duration-75"
                      style={{
                        height: `${meterPct}%`,
                        background:
                          meterPct > 88
                            ? 'linear-gradient(to top, #22c55e 0%, #facc15 65%, #f43f5e 100%)'
                            : 'linear-gradient(to top, #10b981 0%, #4ade80 65%, #facc15 100%)',
                      }}
                    />
                  </div>
                </div>

                {/* Synchronized Inline Take Lanes Left Headers */}
                {expandedTakesTrackId === track.id && (() => {
                  const compClip = track.clips.find((c) => (c.takes?.length || 0) > 0);
                  if (!compClip || !compClip.takes?.length) return null;
                  return (
                    <div className="bg-[#0b1019] border-t border-emerald-500/25">
                      <div className="h-7 px-3 flex items-center justify-between border-b border-white/5 text-[9.5px] font-mono">
                        <span className="text-emerald-300 uppercase tracking-wider flex items-center gap-1">
                          <Layers className="w-3 h-3" /> Takes ({compClip.takes.length})
                        </span>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            void virgoBridge
                              .compFlatten(track.id, compClip.id)
                              .then(() => {
                                notify(`Flattened comp on '${compClip.name}'`, 'ui');
                                setExpandedTakesTrackId(null);
                              })
                              .catch((err) => notify(`Flatten failed: ${err?.message || err}`, 'error'));
                          }}
                          className="px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/50 text-emerald-200 hover:bg-emerald-500/30 text-[9px]"
                        >
                          Flatten Comp
                        </button>
                      </div>
                      {compClip.takes.map((tk, idx) => {
                        const isActive =
                          (compClip.comp_regions?.length
                            ? compClip.comp_regions.some((r) => r.take_id === tk.id)
                            : compClip.raw_audio_path === tk.raw_audio_path);
                        return (
                          <div
                            key={tk.id}
                            className="h-[34px] px-3 flex items-center justify-between border-b border-white/5 text-[10px]"
                          >
                            <span className={`truncate font-medium ${isActive ? 'text-emerald-300' : 'text-slate-400'}`}>
                              {tk.name || `Take ${idx + 1}`}
                            </span>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                const next = structuredClone(project);
                                const nt = next.tracks.find((t) => t.id === track.id);
                                const nc = nt?.clips.find((c) => c.id === compClip.id);
                                if (!nc) return;
                                nc.comp_regions = [
                                  {
                                    id: `cmp_${Math.random().toString(16).slice(2, 10)}`,
                                    take_id: tk.id,
                                    start_beat: 0,
                                    end_beat: nc.duration_beats,
                                    crossfade_ms: 15,
                                  },
                                ];
                                nc.raw_audio_path = tk.raw_audio_path;
                                void commitProject(next, `Activated ${tk.name || `Take ${idx + 1}`}`, true);
                              }}
                              className={`px-1.5 py-0.5 rounded text-[8.5px] font-mono border ${
                                isActive
                                  ? 'bg-emerald-500/25 border-emerald-400 text-emerald-200'
                                  : 'bg-white/5 border-white/15 text-slate-400 hover:text-white'
                              }`}
                            >
                              {isActive ? 'Active' : 'Use'}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  );
                })()}

                {autoOpen && (() => {
                  const groups = buildAutomationGroups(track, autoTarget);
                  return (
                    <div className="h-16 bg-[#0d111a] px-3 py-1.5 flex flex-col justify-center gap-1 border-t border-[#1e2638]">
                      <div className="flex items-center justify-between">
                        <span className="text-[9px] uppercase text-violet-400 font-mono tracking-wider">
                          {tr ? 'Otomasyon' : 'Automation'}
                        </span>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            clearTrackAutomationLane(track);
                          }}
                          className="text-[8.5px] text-slate-500 hover:text-rose-300 font-mono"
                          title="Clear points on this lane"
                        >
                          Clear
                        </button>
                      </div>
                      <select
                        value={autoTarget}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => setAutoTarget(e.target.value)}
                        className="studio-input py-0.5 text-[10px]"
                      >
                        <optgroup label="Track Mixer">
                          {groups.mixer.map((o) => (
                            <option key={o.value} value={o.value}>{o.label}</option>
                          ))}
                        </optgroup>
                        {groups.synth.length > 0 && (
                          <optgroup label="Synthesizer">
                            {groups.synth.map((o) => (
                              <option key={o.value} value={o.value}>{o.label}</option>
                            ))}
                          </optgroup>
                        )}
                        {groups.fx.length > 0 && (
                          <optgroup label="Insert FX">
                            {groups.fx.map((o) => (
                              <option key={o.value} value={o.value}>{o.label}</option>
                            ))}
                          </optgroup>
                        )}
                        {groups.plugins.length > 0 && (
                          <optgroup label="CLAP / VST3 Plugins">
                            {groups.plugins.map((o) => (
                              <option key={o.value} value={o.value}>{o.label}</option>
                            ))}
                          </optgroup>
                        )}
                        {groups.extra.length > 0 && (
                          <optgroup label="Custom / Active">
                            {groups.extra.map((o) => (
                              <option key={o.value} value={o.value}>{o.label}</option>
                            ))}
                          </optgroup>
                        )}
                      </select>
                    </div>
                  );
                })()}
              </div>
            );
          })}
        </div>

        {/* Scrollable Studio Timeline Grid */}
        <div ref={timelineRef} className="relative flex-1 min-h-full h-max flex flex-col" style={{ minWidth: timelineWidth }}>
          {/* Three-Tier Interactive Ruler (Loop Brace + Section Markers + Bars/Beats/Timecode + Smooth Drag Scrub) */}
          <div
            onMouseDown={handleRulerMouseDown}
            className="h-12 virgo-panel border-b border-[var(--v-border)] relative cursor-ew-resize sticky top-0 z-20"
            style={{ width: timelineWidth }}
            title="Click or drag anywhere on the ruler to jump playhead immediately"
          >
            {/* Top Loop Region Track */}
            <div className="absolute top-0 left-0 right-0 h-3 bg-[#0a0d14]/80 border-b border-white/5">
              {project.transport.loop_enabled && (
                <div
                  onMouseDown={(e) => handleLoopDrag(e, 'move')}
                  className="absolute top-0.5 bottom-0.5 rounded-[3px] cursor-grab active:cursor-grabbing flex items-center justify-between group"
                  style={{
                    left: project.transport.loop_start_beat * pxPerBeat,
                    width: Math.max(16, (project.transport.loop_end_beat - project.transport.loop_start_beat) * pxPerBeat),
                    background: 'linear-gradient(90deg, var(--v-primary-green), var(--v-primary-yellow))',
                    boxShadow: '0 0 10px rgba(74,222,128,0.28)',
                  }}
                >
                  <div
                    onMouseDown={(e) => handleLoopDrag(e, 'left')}
                    className="w-2 h-full cursor-ew-resize rounded-l bg-white/30 hover:bg-white/80"
                    title="Drag Loop Start"
                  />
                  <div
                    onMouseDown={(e) => handleLoopDrag(e, 'right')}
                    className="w-2 h-full cursor-ew-resize rounded-r bg-white/30 hover:bg-white/80"
                    title="Drag Loop End"
                  />
                </div>
              )}
            </div>

            {/* Section Markers Strip */}
            {markers.map((m) => (
              <div
                key={m.id}
                onMouseDown={(e) => {
                  e.stopPropagation();
                  seek(m.beat);
                }}
                className="group/mrk absolute top-[13px] z-30 flex items-center gap-0.5 pl-1.5 pr-1 h-[15px] rounded-r-[4px] border-l-2 text-[9px] font-bold cursor-pointer shadow-sm hover:brightness-115"
                style={{
                  left: m.beat * pxPerBeat,
                  backgroundColor: `${m.color}d8`,
                  borderLeftColor: '#ffffff',
                  color: '#090d14',
                }}
                title={`${m.name} @ Bar ${(m.beat / beatsPerBar + 1).toFixed(1)} — Click to jump`}
              >
                <span className="max-w-[82px] truncate leading-none">{m.name}</span>
                <button
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    void deleteMarker(m.id);
                  }}
                  className="opacity-0 group-hover/mrk:opacity-100 hover:bg-black/25 rounded p-0.5 transition-opacity"
                  title="Delete marker"
                >
                  <X className="w-2.5 h-2.5" />
                </button>
              </div>
            ))}

            {/* Bar Numbers, Beat Sub-Ticks & Timecode Stamps */}
            {Array.from({ length: totalBars }).map((_, barIdx) => {
              const barBeat = barIdx * beatsPerBar;
              const x = barBeat * pxPerBeat;
              const showTime = pxPerBeat >= 22 || barIdx % 2 === 0;
              return (
                <div
                  key={barIdx}
                  className="absolute top-3 bottom-0 border-l border-slate-500/40 pointer-events-none"
                  style={{ left: x, width: barWidthPx }}
                >
                  <div className="flex items-baseline gap-1.5 pl-1.5 pt-[15px]">
                    <span className="text-[10px] font-mono font-semibold text-slate-200 leading-none">
                      {barIdx + 1}
                    </span>
                    {showTime && (
                      <span className="text-[8.5px] font-mono text-slate-500 leading-none">
                        {formatTimecode(barBeat, project.transport.bpm)}
                      </span>
                    )}
                  </div>
                  {/* Beat sub-ticks inside bar */}
                  {pxPerBeat >= 18 &&
                    Array.from({ length: beatsPerBar - 1 }).map((__, bSub) => (
                      <div
                        key={bSub}
                        className="absolute bottom-0 h-1.5 border-l border-slate-600/45"
                        style={{ left: (bSub + 1) * pxPerBeat }}
                      />
                    ))}
                </div>
              );
            })}

            {/* Glowing Playhead Cap on Ruler */}
            <div
              className="absolute top-3 pointer-events-none z-30 -translate-x-1/2"
              style={{ left: currentBeat * pxPerBeat }}
            >
              <div
                className="w-3 h-3 rotate-45 rounded-[2px] border border-white/70"
                style={{
                  background: 'var(--v-primary-yellow)',
                  boxShadow: '0 0 10px var(--v-primary-yellow)',
                }}
              />
            </div>
          </div>

          {/* Synchronized Interactive Graphical Tempo Map Lane */}
          {showTempoLane && (
            <div
              onMouseDown={handleTempoLaneClick}
              onContextMenu={(e) => e.preventDefault()}
              className="h-[68px] bg-[#0a0f18] border-b border-[var(--v-border)] relative cursor-crosshair shrink-0"
              style={{ width: timelineWidth }}
              title="Click to add BPM point · Drag point to move · Double-click point for Step/Ramp · Right-click to delete"
            >
              {/* Horizontal BPM guide lines (200 / 160 / 120 / 80 BPM) */}
              {[200, 160, 120, 80].map((refBpm) => (
                <div
                  key={refBpm}
                  className="absolute left-0 right-0 border-t border-dashed border-amber-400/12 pointer-events-none flex items-center"
                  style={{ top: bpmToTempoY(refBpm) }}
                >
                  <span className="text-[8px] font-mono text-amber-300/45 pl-1 -mt-2">{refBpm}</span>
                </div>
              ))}

              {/* SVG Step/Ramp Tempo Curve */}
              <svg className="absolute inset-0 w-full h-full pointer-events-none" width={timelineWidth} height={68}>
                {(() => {
                  const baseY = bpmToTempoY(project.transport.bpm);
                  let d = `M 0 ${baseY.toFixed(1)}`;
                  let prevY = baseY;
                  let prevCurve: 'step' | 'ramp' = 'step';
                  for (const pt of tempoPoints) {
                    const x = pt.beat * pxPerBeat;
                    const y = bpmToTempoY(pt.bpm);
                    if (prevCurve === 'ramp') {
                      d += ` L ${x.toFixed(1)} ${y.toFixed(1)}`;
                    } else {
                      d += ` L ${x.toFixed(1)} ${prevY.toFixed(1)} L ${x.toFixed(1)} ${y.toFixed(1)}`;
                    }
                    prevY = y;
                    prevCurve = pt.curve;
                  }
                  d += ` L ${timelineWidth.toFixed(1)} ${prevY.toFixed(1)}`;
                  return (
                    <>
                      <path d={`${d} L ${timelineWidth.toFixed(1)} 68 L 0 68 Z`} fill="rgba(251,191,36,0.12)" />
                      <path d={d} fill="none" stroke="#fbbf24" strokeWidth={2} />
                    </>
                  );
                })()}
              </svg>

              {/* Draggable Tempo Breakpoints */}
              {tempoPoints.map((pt, idx) => {
                const leftPx = pt.beat * pxPerBeat;
                const topPx = bpmToTempoY(pt.bpm);
                return (
                  <div
                    key={`${idx}_${pt.beat}`}
                    onMouseDown={(e) => handleTempoPointMouseDown(e, idx, e.currentTarget.parentElement as HTMLDivElement)}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      toggleTempoPointCurve(idx);
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                    }}
                    className="absolute -ml-2 -mt-2 z-20 cursor-grab active:cursor-grabbing group/tp"
                    style={{ left: leftPx, top: topPx }}
                    title={`${pt.bpm} BPM (${pt.curve.toUpperCase()}) @ beat ${pt.beat.toFixed(2)} — Drag to move · Dbl-click to toggle Step/Ramp · Right-click to delete`}
                  >
                    <div
                      className={`w-3.5 h-3.5 rounded-full border-2 border-[#0a0f18] shadow ${
                        pt.curve === 'ramp' ? 'bg-amber-400' : 'bg-sky-400'
                      }`}
                    />
                    <span className="absolute left-4 -top-1 px-1 rounded bg-[#0a0d14]/90 border border-amber-400/40 text-[8.5px] font-mono text-amber-200 whitespace-nowrap pointer-events-none">
                      {Math.round(pt.bpm)} {pt.curve === 'ramp' ? '↗' : '┐'}
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          {/* Alternating Bar Background Bands (behind all track lanes) */}
          <div
            ref={lanesContainerRef}
            data-drop-timeline="1"
            data-drop-px-per-beat={pxPerBeat}
            className="relative flex-1"
            style={{ width: timelineWidth }}
          >
            {/* Subtle alternating 2-bar shading for immediate visual musical phrasing */}
            <div className="absolute inset-0 pointer-events-none z-0">
              {Array.from({ length: totalBars }).map((_, barIdx) => (
                <div
                  key={barIdx}
                  className="absolute top-0 bottom-0 border-l"
                  style={{
                    left: barIdx * barWidthPx,
                    width: barWidthPx,
                    backgroundColor: barIdx % 2 === 0 ? 'rgba(255,255,255,0.018)' : 'rgba(0,0,0,0.14)',
                    borderColor: barIdx % 4 === 0 ? 'rgba(148,163,184,0.18)' : 'rgba(148,163,184,0.08)',
                  }}
                />
              ))}
              {/* Vertical Section Marker Guide Lines */}
              {markers.map((m) => (
                <div
                  key={m.id}
                  className="absolute top-0 bottom-0 border-l border-dashed"
                  style={{ left: m.beat * pxPerBeat, borderColor: `${m.color}4d` }}
                />
              ))}
              {/* Dim area past loop end when loop is enabled */}
              {project.transport.loop_enabled && (
                <div
                  className="absolute top-0 bottom-0 right-0 bg-black/28 border-l border-[var(--v-primary-yellow)]/30"
                  style={{ left: project.transport.loop_end_beat * pxPerBeat }}
                />
              )}
            </div>

            {/* Track Lanes */}
            {visibleTracks.map((track) => {
              const autoOpen = expandedAutoTrackId === track.id;
              const autoLane = track.automation.find((l) => l.target === autoTarget);
              const isAudible = !track.mute && (!anySolo || track.solo);

              return (
                <div key={track.id} className="border-b border-white/[0.06] relative z-10">
                  <div
                    data-drop-track-id={track.id}
                    data-drop-track-name={track.name}
                    data-drop-px-per-beat={pxPerBeat}
                    onMouseEnter={() => {
                      if (
                        activeDrag &&
                        (activeDrag.payload.kind === 'synth_preset' ||
                          activeDrag.payload.kind === 'sf2_instrument' ||
                          activeDrag.payload.kind === 'drum_kit' ||
                          activeDrag.payload.kind === 'sfx_sample' ||
                          activeDrag.payload.kind === 'plugin')
                      ) {
                        setAssetHoverTrackId(track.id);
                      }
                    }}
                    onMouseLeave={() => {
                      if (assetHoverTrackId === track.id) setAssetHoverTrackId(null);
                    }}
                    onMouseDown={(e) => {
                      if (e.target !== e.currentTarget || e.button !== 0) return;
                      if (arrangementTool === 'paint') {
                        startClipPaint(e, track);
                      } else {
                        startClipMarqueeOrSeek(e);
                      }
                    }}
                    onDoubleClick={(e) => {
                      if (arrangementTool === 'paint') return;
                      const rect = e.currentTarget.getBoundingClientRect();
                      addEmptyMidiClip(track, (e.clientX - rect.left) / pxPerBeat);
                    }}
                    className={`relative transition-all ${!isAudible ? 'opacity-40' : ''} ${
                      arrangementTool === 'paint' ? 'cursor-crosshair' : ''
                    } ${
                      assetHoverTrackId === track.id || clipHoverTrackId === track.id
                        ? 'ring-2 ring-inset ring-[var(--v-primary-green)] bg-emerald-500/[0.09]'
                        : ''
                    }`}
                    style={{
                      height: laneHeight,
                      width: timelineWidth,
                      backgroundImage: `repeating-linear-gradient(to right, rgba(148,163,184,0.05) 0 1px, transparent 1px ${pxPerBeat}px)`,
                    }}
                  >
                    {/* Frozen Track Visual Frost Ribbon */}
                    {track.frozen && (
                      <div className="absolute inset-0 pointer-events-none bg-cyan-500/[0.06] border-y border-cyan-400/20 z-[1]" />
                    )}
                    {/* Step sequencer visual block hint for drum tracks */}
                    {track.type === 'drums' && track.step_sequencer && track.clips.length === 0 && (
                      <div
                        onClick={() => {
                          selectTrack(track.id);
                          setActiveBottomTab('step_seq');
                        }}
                        className="absolute top-1.5 bottom-1.5 left-0 rounded-md border border-amber-400/50 bg-gradient-to-b from-amber-500/20 to-amber-500/5 px-3 py-1.5 cursor-pointer flex items-center justify-between shadow-inner"
                        style={{
                          width: Math.max(
                            pxPerBeat * 4,
                            (project.transport.loop_end_beat || 16) * pxPerBeat
                          ),
                        }}
                      >
                        <span className="text-[11px] font-mono text-amber-200 font-medium">
                          Step Sequencer · {track.step_sequencer.length} steps · Swing {Math.round(track.step_sequencer.swing * 100)}%
                        </span>
                        <span className="text-[10px] text-amber-200/70">Click to edit grid</span>
                      </div>
                    )}

                    {/* Studio-Grade Clips & Stems */}
                    {track.clips.map((clip) => {
                      const isSel = clip.id === selectedClipId || selectedClipIds.includes(clip.id);
                      const isMultiSel = selectedClipIds.length > 1 && selectedClipIds.includes(clip.id);
                      const clipColor = clip.color || track.color;
                      const left = clip.start_beat * pxPerBeat;
                      const width = Math.max(28, clip.duration_beats * pxPerBeat);
                      const clipBars = (clip.duration_beats / beatsPerBar).toFixed(1).replace(/\.0$/, '');
                      const vcActive = clip.type === 'audio' && clip.voice_changer?.enabled && clip.voice_changer.mode !== 'off';
                      const rate = clip.playback_rate ?? 1.0;

                      return (
                        <div
                          key={clip.id}
                          onMouseDown={(e) => handleClipMouseDown(e, track, clip, 'move')}
                          onContextMenu={(e) => openClipContextMenu(e, track, clip)}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            selectTrack(track.id, clip.id);
                            setShowInspector(true);
                            setActiveBottomTab(clip.type === 'audio' ? 'vocal_studio' : 'piano_roll');
                          }}
                          className={`group absolute top-1.5 bottom-1.5 rounded-[7px] overflow-hidden cursor-grab active:cursor-grabbing transition-all ${
                            isSel ? 'z-20' : 'z-10'
                          } ${clip.muted ? 'opacity-45 saturate-50' : ''} ${
                            draggingClipIds.has(clip.id)
                              ? 'scale-[1.015] brightness-115 ring-2 ring-white/85 z-30 shadow-2xl'
                              : ''
                          }`}
                          style={{
                            left,
                            width,
                            background: `linear-gradient(180deg, ${clipColor}26 0%, rgba(12,16,24,0.9) 100%)`,
                            border: isMultiSel
                              ? '2px solid #38bdf8'
                              : isSel
                              ? `1.5px solid ${clipColor}`
                              : `1px solid ${clipColor}55`,
                            boxShadow: isMultiSel
                              ? '0 0 0 1px rgba(56,189,248,0.6), 0 6px 18px -4px rgba(56,189,248,0.45)'
                              : isSel
                              ? `0 0 0 1px rgba(255,255,255,0.28), 0 6px 20px -4px ${clipColor}55`
                              : '0 2px 8px rgba(0,0,0,0.45)',
                          }}
                          title="Click to inspect · Drag to move · Right-click for CapCut options (Split, Voice Changer, Speed, Reverse, Fade)"
                        >
                          {/* Structured Pro Clip Title Strip */}
                          <div
                            className="h-[20px] px-2 flex items-center justify-between gap-2 text-[10px] font-semibold tracking-tight border-b border-black/30"
                            style={{
                              background: `linear-gradient(90deg, ${clipColor}cc 0%, ${clipColor}88 100%)`,
                              color: '#090d14',
                            }}
                          >
                            <span className="truncate drop-shadow-[0_1px_0_rgba(255,255,255,0.25)]">
                              {clip.name}
                            </span>
                            <div className="flex items-center gap-1 shrink-0">
                              {clip.pattern_id && (
                                <span
                                  className="text-[8px] font-mono bg-black/75 text-amber-300 px-1 rounded inline-flex items-center gap-0.5"
                                  title="Linked Pattern — edits sync across linked copies"
                                >
                                  LINK
                                </span>
                              )}
                              {clip.muted && (
                                <span className="text-[8px] font-mono bg-black/80 text-rose-300 px-1 rounded">MUTE</span>
                              )}
                              {clip.reversed && (
                                <span className="text-[8px] font-mono bg-black/80 text-amber-300 px-1 rounded">REV</span>
                              )}
                              {Math.abs(rate - 1.0) > 0.02 && (
                                <span className="text-[8px] font-mono bg-black/80 text-sky-300 px-1 rounded">
                                  {rate.toFixed(2).replace(/\.00$/, '')}x
                                </span>
                              )}
                              {vcActive && (
                                <span className="text-[8px] font-mono bg-black/80 text-fuchsia-300 px-1 rounded">
                                  VC:{clip.voice_changer.mode}
                                </span>
                              )}
                              {clip.type === 'audio' && clip.autotune.enabled && (
                                <span className="text-[8px] font-mono bg-black/75 text-emerald-300 px-1 rounded">
                                  AT
                                </span>
                              )}
                              <span className="text-[8.5px] font-mono bg-black/25 text-black/85 px-1 rounded">
                                {clip.type === 'midi' ? `${clip.notes.length}n · ${clipBars}b` : `${clipBars}b`}
                              </span>
                            </div>
                          </div>

                          {/* High-Res MIDI Piano Roll OR Mirror Audio Waveform */}
                          <div className="relative h-[calc(100%-20px)] w-full px-0.5 py-0.5">
                            {clip.type === 'midi' ? (
                              <MidiClipPreview clip={clip} color={clipColor} isSelected={isSel} />
                            ) : (
                              <AudioWaveformPreview clip={clip} color={clipColor} />
                            )}
                          </div>

                          {/* Draggable Fade-In & Fade-Out Corner Handles on Audio Clips */}
                          {clip.type === 'audio' && (
                            <>
                              <div
                                onMouseDown={(e) => handleClipMouseDown(e, track, clip, 'fade-in')}
                                className="absolute top-[20px] w-3 h-3 cursor-ew-resize z-30 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center"
                                style={{ left: Math.min(width * 0.45, (clip.fade_in_beats || 0) * pxPerBeat) }}
                                title={`Drag to adjust Fade In (${(clip.fade_in_beats || 0).toFixed(2)} beats)`}
                              >
                                <div className="w-2.5 h-2.5 rounded-full bg-white border border-black/70 shadow" />
                              </div>
                              <div
                                onMouseDown={(e) => handleClipMouseDown(e, track, clip, 'fade-out')}
                                className="absolute top-[20px] w-3 h-3 cursor-ew-resize z-30 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center"
                                style={{ right: Math.min(width * 0.45, (clip.fade_out_beats || 0) * pxPerBeat) }}
                                title={`Drag to adjust Fade Out (${(clip.fade_out_beats || 0).toFixed(2)} beats)`}
                              >
                                <div className="w-2.5 h-2.5 rounded-full bg-white border border-black/70 shadow" />
                              </div>
                            </>
                          )}

                          {/* Tactile Left / Right Trim Edge Handles */}
                          <div
                            onMouseDown={(e) => handleClipMouseDown(e, track, clip, 'trim-left')}
                            className="absolute left-0 top-[20px] bottom-0 w-2 cursor-ew-resize bg-transparent group-hover:bg-white/15 hover:!bg-white/45 transition-colors flex items-center justify-center"
                            title="Trim Clip Start"
                          >
                            <div className="w-[2px] h-4 rounded-full bg-white/0 group-hover:bg-white/70" />
                          </div>
                          <div
                            onMouseDown={(e) => handleClipMouseDown(e, track, clip, 'trim-right')}
                            className="absolute right-0 top-[20px] bottom-0 w-2 cursor-ew-resize bg-transparent group-hover:bg-white/15 hover:!bg-white/45 transition-colors flex items-center justify-center"
                            title="Trim Clip End"
                          >
                            <div className="w-[2px] h-4 rounded-full bg-white/0 group-hover:bg-white/70" />
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Inline Expandable Take Lanes Timeline */}
                  {expandedTakesTrackId === track.id && (() => {
                    const compClip = track.clips.find((c) => (c.takes?.length || 0) > 0);
                    if (!compClip || !compClip.takes?.length) return null;
                    const compLeft = compClip.start_beat * pxPerBeat;
                    const compWidth = Math.max(28, compClip.duration_beats * pxPerBeat);
                    return (
                      <div className="bg-[#080d15] border-t border-emerald-500/25" style={{ width: timelineWidth }}>
                        <div className="h-7 border-b border-white/5 relative flex items-center">
                          <div
                            className="absolute top-1 bottom-1 rounded bg-emerald-500/15 border border-emerald-400/35 px-2 flex items-center text-[9px] font-mono text-emerald-200 truncate"
                            style={{ left: compLeft, width: compWidth }}
                          >
                            Composite: {compClip.name} ({(compClip.comp_regions || []).length} region(s))
                          </div>
                        </div>
                        {compClip.takes.map((tk, idx) => {
                          const isActiveFull =
                            !(compClip.comp_regions?.length) && compClip.raw_audio_path === tk.raw_audio_path;
                          const matchingRegions = (compClip.comp_regions || []).filter((r) => r.take_id === tk.id);
                          return (
                            <div
                              key={tk.id}
                              onMouseDown={(e) => {
                                if (e.button !== 0) return;
                                e.stopPropagation();
                                const rowRect = e.currentTarget.getBoundingClientRect();
                                const startRel = Math.max(0, Math.min(compClip.duration_beats, snapBeat((e.clientX - rowRect.left) / pxPerBeat - compClip.start_beat)));
                                let dragged = false;
                                let endRel = startRel;
                                const onMove = (me: MouseEvent) => {
                                  const curRel = Math.max(0, Math.min(compClip.duration_beats, snapBeat((me.clientX - rowRect.left) / pxPerBeat - compClip.start_beat)));
                                  if (Math.abs(curRel - startRel) >= 0.25) {
                                    dragged = true;
                                    endRel = curRel;
                                  }
                                };
                                const onUp = () => {
                                  window.removeEventListener('mousemove', onMove);
                                  window.removeEventListener('mouseup', onUp);
                                  const sBeat = dragged ? Math.min(startRel, endRel) : 0;
                                  const eBeat = dragged ? Math.max(startRel, endRel) : compClip.duration_beats;
                                  const clampedEnd = Math.max(sBeat + 0.25, eBeat);
                                  const next = structuredClone(project);
                                  const nt = next.tracks.find((t) => t.id === track.id);
                                  const nc = nt?.clips.find((c) => c.id === compClip.id);
                                  if (!nc) return;
                                  const existing = (nc.comp_regions || []).filter(
                                    (r) => r.end_beat <= sBeat + 0.01 || r.start_beat >= clampedEnd - 0.01
                                  );
                                  existing.push({
                                    id: `cmp_${Math.random().toString(16).slice(2, 10)}`,
                                    take_id: tk.id,
                                    start_beat: sBeat,
                                    end_beat: clampedEnd,
                                    crossfade_ms: 15,
                                  });
                                  existing.sort((a, b) => a.start_beat - b.start_beat);
                                  nc.comp_regions = existing;
                                  if (!dragged) nc.raw_audio_path = tk.raw_audio_path;
                                  void commitProject(
                                    next,
                                    dragged
                                      ? `Comp selected ${tk.name || `Take ${idx + 1}`} (${sBeat.toFixed(1)}–${clampedEnd.toFixed(1)}b)`
                                      : `Activated full ${tk.name || `Take ${idx + 1}`}`,
                                    true
                                  );
                                };
                                window.addEventListener('mousemove', onMove);
                                window.addEventListener('mouseup', onUp);
                              }}
                              className="h-[34px] border-b border-white/5 relative cursor-crosshair hover:bg-white/[0.03]"
                              title={`Click to use ${tk.name || `Take ${idx + 1}`}, or drag across a beat range to comp`}
                            >
                              <div
                                className={`absolute top-1 bottom-1 rounded border overflow-hidden ${
                                  isActiveFull
                                    ? 'bg-emerald-500/25 border-emerald-400/75'
                                    : 'bg-slate-800/50 border-slate-600/40'
                                }`}
                                style={{ left: compLeft, width: compWidth }}
                              >
                                <span className="px-1.5 text-[9px] font-mono text-slate-300 leading-[24px]">
                                  {tk.name || `Take ${idx + 1}`}
                                </span>
                                {matchingRegions.map((reg, ri) => (
                                  <div
                                    key={ri}
                                    className="absolute top-0 bottom-0 bg-emerald-400/35 border-x border-emerald-300 pointer-events-none"
                                    style={{
                                      left: reg.start_beat * pxPerBeat,
                                      width: Math.max(8, (reg.end_beat - reg.start_beat) * pxPerBeat),
                                    }}
                                  />
                                ))}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })()}

                  {/* Interactive Universal Curved Automation Lane */}
                  {autoOpen && (() => {
                    const sortedPts = [...(autoLane?.points || [])].sort((a, b) => a.beat - b.beat);
                    const { lineD, areaD } = buildCurvedAutomationPath(sortedPts, pxPerBeat, timelineWidth, 64);
                    const toY = (v: number) => 5 + (1 - Math.max(0, Math.min(1, v))) * 54;
                    return (
                      <div
                        onMouseDown={(e) => {
                          if (e.target === e.currentTarget) addAutomationPoint(track, e);
                        }}
                        onContextMenu={(e) => e.preventDefault()}
                        className="h-16 bg-[#090d15] relative cursor-crosshair border-t border-white/10"
                        style={{ width: timelineWidth }}
                        title="Click to add point · Drag dot to move · Right-click dot to delete · Drag diamond midpoint vertically to curve"
                      >
                        <svg className="w-full h-full pointer-events-none">
                          <line x1="0" y1="32" x2={timelineWidth} y2="32" stroke="rgba(167,139,250,0.16)" strokeDasharray="4 4" />
                          {areaD && <path d={areaD} fill="rgba(192,132,252,0.14)" />}
                          {lineD && <path d={lineD} fill="none" stroke="#c084fc" strokeWidth="2" />}
                        </svg>

                        {/* Draggable Midpoint Curve-Tension Diamonds */}
                        {sortedPts.slice(0, -1).map((p0, segIdx) => {
                          const p1 = sortedPts[segIdx + 1];
                          const midX = ((p0.beat + p1.beat) * 0.5) * pxPerBeat;
                          const shaped = evaluateAutomationCurve(0.5, p0.curve ?? 0);
                          const midY = toY(p0.value + (p1.value - p0.value) * shaped);
                          return (
                            <div
                              key={`seg_${segIdx}`}
                              onMouseDown={(e) => handleAutoCurveDrag(e, track, segIdx, p0.curve ?? 0)}
                              onDoubleClick={(e) => {
                                e.stopPropagation();
                                const next = structuredClone(project);
                                const trk = next.tracks.find((t) => t.id === track.id);
                                const ln = trk?.automation.find((l) => l.target === autoTarget);
                                if (ln && ln.points[segIdx]) {
                                  ln.points[segIdx].curve = 0;
                                  commitProject(next, `Reset ${autoTarget} curve to linear`);
                                }
                              }}
                              className="absolute w-2.5 h-2.5 -ml-[5px] -mt-[5px] rotate-45 bg-violet-400/80 border border-white/80 hover:scale-125 cursor-ns-resize z-20 transition-transform"
                              style={{ left: midX, top: midY }}
                              title={`Curve tension: ${(p0.curve ?? 0).toFixed(2)} — Drag up/down to bend · Double-click for linear`}
                            />
                          );
                        })}

                        {/* Draggable Automation Points */}
                        {sortedPts.map((pt, i) => (
                          <div
                            key={`pt_${i}_${pt.beat}`}
                            onMouseDown={(e) =>
                              handleAutoPointDrag(e, track, i, e.currentTarget.parentElement as HTMLDivElement)
                            }
                            onContextMenu={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                            }}
                            className="absolute w-3 h-3 -ml-1.5 -mt-1.5 rounded-full bg-amber-300 border-2 border-[#0a0d14] hover:scale-125 cursor-grab active:cursor-grabbing z-30 transition-transform shadow"
                            style={{
                              left: pt.beat * pxPerBeat,
                              top: toY(pt.value),
                            }}
                            title={`${autoTarget}: ${Math.round(pt.value * 100)}% @ beat ${pt.beat.toFixed(2)} — Drag to move · Right-click to delete`}
                          />
                        ))}
                      </div>
                    );
                  })()}
                </div>
              );
            })}

            {/* Multi-Clip Rubber-Band Marquee Box */}
            {clipMarquee && (
              <div
                className="absolute pointer-events-none z-40 border border-sky-400 bg-sky-400/15 rounded-sm"
                style={{
                  left: Math.min(clipMarquee.x1, clipMarquee.x2),
                  top: Math.min(clipMarquee.y1, clipMarquee.y2),
                  width: Math.abs(clipMarquee.x2 - clipMarquee.x1),
                  height: Math.abs(clipMarquee.y2 - clipMarquee.y1),
                }}
              />
            )}
          </div>

          {/* Crisp Full-Height Vertical Playhead Laser (spans entire expanded Arrangement & all tracks) */}
          <div
            className="absolute top-3.5 bottom-0 w-[2px] pointer-events-none z-[25]"
            style={{
              left: currentBeat * pxPerBeat,
              background: 'linear-gradient(180deg, var(--v-primary-yellow) 0%, var(--v-primary-green) 100%)',
              boxShadow: '0 0 12px var(--v-primary-yellow)',
            }}
          />
        </div>
      </div>

      {/* CapCut-Style Right-Click Clip Context Menu (Portaled & Viewport-Clamped) */}
      {ctxMenu && ctxTrack && ctxClip && typeof document !== 'undefined' && createPortal(
        <div
          onClick={(e) => e.stopPropagation()}
          className="fixed z-[9960] w-56 virgo-panel border border-[var(--v-border)] rounded-lg shadow-2xl py-1.5 text-xs text-[var(--v-text)] virgo-tip-enter"
          style={{
            left: Math.max(8, Math.min(window.innerWidth - 236, ctxMenu.x)),
            top: Math.max(8, Math.min(window.innerHeight - 380, ctxMenu.y)),
          }}
        >
          <div className="px-3 py-1 border-b border-[var(--v-border-soft)] text-[10px] font-mono text-[var(--v-primary-yellow)] truncate">
            {ctxClip.name}
          </div>

          <button
            onClick={() => {
              setInspectorTab('basic');
              setCtxMenu(null);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-white/10 flex items-center justify-between"
          >
            <span className="flex items-center gap-2"><Sliders className="w-3.5 h-3.5 text-sky-300" /> {tr ? 'Özellikler (Temel)' : 'Properties (Basic)'}</span>
          </button>

          <button
            onClick={() => {
              setInspectorTab('fx');
              setCtxMenu(null);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-white/10 flex items-center justify-between"
          >
            <span className="flex items-center gap-2"><Waves className="w-3.5 h-3.5 text-emerald-300" /> {tr ? 'Reverb, Yankı & Efektler...' : 'Reverb, Echo & FX...'}</span>
          </button>

          <button
            onClick={() => {
              setInspectorTab('voice_changer');
              setCtxMenu(null);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-white/10 flex items-center justify-between"
          >
            <span className="flex items-center gap-2"><Wand2 className="w-3.5 h-3.5 text-fuchsia-300" /> {tr ? 'Ses Değiştirici...' : 'Voice Changer...'}</span>
          </button>

          <button
            onClick={() => {
              setInspectorTab('speed');
              setCtxMenu(null);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-white/10 flex items-center justify-between"
          >
            <span className="flex items-center gap-2"><Gauge className="w-3.5 h-3.5 text-amber-300" /> {tr ? 'Hız & Ters Çevir...' : 'Speed & Reverse...'}</span>
          </button>

          <div className="my-1 border-t border-[var(--v-border-soft)]" />

          <button
            onClick={() => {
              setCtxMenu(null);
              splitSelectedClip();
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-white/10 flex items-center justify-between"
          >
            <span className="flex items-center gap-2"><Scissors className="w-3.5 h-3.5" /> {tr ? 'İmleçten Böl' : 'Split at Playhead'}</span>
            <span className="text-[10px] font-mono text-slate-500">Ctrl+B</span>
          </button>

          <button
            onClick={() => {
              setCtxMenu(null);
              duplicateSelectedClip();
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-white/10 flex items-center justify-between"
          >
            <span className="flex items-center gap-2"><Copy className="w-3.5 h-3.5" /> {tr ? 'Klibi Çoğalt' : 'Duplicate Clip'}</span>
            <span className="text-[10px] font-mono text-slate-500">Ctrl+D</span>
          </button>

          {ctxClip.pattern_id && (
            <button
              onClick={() => {
                setCtxMenu(null);
                makeClipUnique(ctxTrack.id, ctxClip.id);
              }}
              className="w-full px-3 py-1.5 text-left hover:bg-white/10 flex items-center gap-2 text-amber-300"
            >
              <Unlink className="w-3.5 h-3.5" /> {tr ? 'Bağlantıyı Ayır (Benzersiz Yap)' : 'Make Unique (Unlink Pattern)'}
            </button>
          )}

          <button
            onClick={() => {
              setRenamingClip({ trackId: ctxTrack.id, clipId: ctxClip.id, draft: ctxClip.name });
              setCtxMenu(null);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-white/10 flex items-center gap-2"
          >
            <Edit3 className="w-3.5 h-3.5" /> {tr ? 'Klibi Yeniden Adlandır' : 'Rename Clip'}
          </button>

          <button
            onClick={() => {
              patchClip(ctxTrack.id, ctxClip.id, { muted: !ctxClip.muted }, `${ctxClip.muted ? 'Unmuted' : 'Muted'} '${ctxClip.name}'`);
              setCtxMenu(null);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-white/10 flex items-center gap-2"
          >
            {ctxClip.muted ? <Volume2 className="w-3.5 h-3.5 text-emerald-300" /> : <VolumeX className="w-3.5 h-3.5 text-amber-300" />}
            {ctxClip.muted ? (tr ? 'Klibin Sesini Aç' : 'Unmute Clip') : (tr ? 'Klibi Sustur' : 'Mute Clip')}
          </button>

          {ctxClip.type === 'audio' ? (
            <button
              onClick={() => {
                patchClip(ctxTrack.id, ctxClip.id, { reversed: !ctxClip.reversed }, `Toggled reverse on '${ctxClip.name}'`);
                setCtxMenu(null);
              }}
              className="w-full px-3 py-1.5 text-left hover:bg-white/10 flex items-center gap-2"
            >
              <RotateCcw className="w-3.5 h-3.5 text-amber-300" /> {ctxClip.reversed ? (tr ? 'Ters Çevirmeyi Kaldır' : 'Un-Reverse Audio') : (tr ? 'Sesi Ters Çevir' : 'Reverse Audio')}
            </button>
          ) : (
            <button
              onClick={() => {
                setCtxMenu(null);
                void bounceMidiClip(ctxTrack.id, ctxClip.id);
              }}
              className="w-full px-3 py-1.5 text-left hover:bg-white/10 flex items-center gap-2 text-emerald-300"
            >
              <Waves className="w-3.5 h-3.5" /> {tr ? 'Ses Dalgasına Dönüştür' : 'Bounce to Audio Waveform'}
            </button>
          )}

          {/* Quick Color Swatches */}
          <div className="px-3 py-1.5 border-t border-[var(--v-border-soft)] flex items-center justify-between gap-1">
            {CLIP_SWATCHES.map((sw) => (
              <button
                key={sw}
                onClick={() => {
                  if (selectedClipIds.length > 1 && selectedClipIds.includes(ctxClip.id)) {
                    const selSet = new Set(selectedClipIds);
                    const next = structuredClone(project);
                    for (const t of next.tracks) {
                      for (const c of t.clips) {
                        if (selSet.has(c.id)) c.color = sw;
                      }
                    }
                    commitProject(next, `Recolored ${selSet.size} selected clips`, true);
                  } else {
                    patchClip(ctxTrack.id, ctxClip.id, { color: sw }, `Recolored '${ctxClip.name}'`);
                  }
                  setCtxMenu(null);
                }}
                className="w-4 h-4 rounded-full border border-white/30 hover:scale-110 transition-transform"
                style={{ backgroundColor: sw }}
                title={tr ? 'Klip Rengini Değiştir' : 'Set Clip Color'}
              />
            ))}
          </div>

          <div className="my-1 border-t border-[var(--v-border-soft)]" />
          <button
            onClick={() => {
              setCtxMenu(null);
              deleteSelectedClip();
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-rose-500/20 text-rose-300 flex items-center justify-between"
          >
            <span className="flex items-center gap-2"><Trash2 className="w-3.5 h-3.5" /> {tr ? 'Klibi Sil' : 'Delete Clip'}</span>
            <span className="text-[10px] font-mono text-rose-400/70">Del</span>
          </button>
        </div>,
        document.body
      )}

      {/* Inline Rename Clip Modal */}
      {renamingClip && (
        <div
          onClick={() => setRenamingClip(null)}
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="virgo-panel border border-[var(--v-border)] rounded-lg w-full max-w-xs p-3.5 space-y-3 shadow-2xl"
          >
            <div className="text-xs font-semibold text-white">{tr ? 'Klibi Yeniden Adlandır' : 'Rename Clip'}</div>
            <input
              autoFocus
              type="text"
              value={renamingClip.draft}
              onChange={(e) => setRenamingClip({ ...renamingClip, draft: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && renamingClip.draft.trim()) {
                  patchClip(renamingClip.trackId, renamingClip.clipId, { name: renamingClip.draft.trim() }, 'Renamed clip');
                  setRenamingClip(null);
                } else if (e.key === 'Escape') {
                  setRenamingClip(null);
                }
              }}
              className="studio-input w-full text-xs"
            />
            <div className="flex justify-end gap-2">
              <button onClick={() => setRenamingClip(null)} className="studio-btn">{tr ? 'İptal' : 'Cancel'}</button>
              <button
                onClick={() => {
                  if (renamingClip.draft.trim()) {
                    patchClip(renamingClip.trackId, renamingClip.clipId, { name: renamingClip.draft.trim() }, 'Renamed clip');
                  }
                  setRenamingClip(null);
                }}
                className="studio-btn bg-emerald-500/20 border-emerald-400/60 text-emerald-200"
              >
                {tr ? 'Kaydet' : 'Save Name'}
              </button>
            </div>
          </div>
        </div>
      )}
      {automateMenuPortal}
    </div>
  );
};
