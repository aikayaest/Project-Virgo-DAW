import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowRightToLine,
  AudioLines,
  ChevronDown,
  ChevronUp,
  Copy,
  Disc3,
  Edit3,
  FolderPlus,
  Gauge,
  GripVertical,
  Link2,
  Maximize2,
  Mic,
  MousePointer2,
  Music,
  Paintbrush,
  PanelRight,
  Plus,
  RotateCcw,
  Scissors,
  Sliders,
  SlidersHorizontal,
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
import { Clip, Track } from '../types/daw';
import { useI18n } from '../data/i18n';
import { PortalPopover } from './PortalPopover';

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
    }))
  );
  const currentBeat = usePlaybackStore((s) => s.currentBeat);
  const meters = usePlaybackStore((s) => s.meters);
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
  const [autoTarget, setAutoTarget] = useState<'volume' | 'pan' | 'filter_cutoff' | 'reverb_send' | 'delay_send'>('volume');
  const [dragTrackId, setDragTrackId] = useState<string | null>(null);
  const [dropTargetTrackId, setDropTargetTrackId] = useState<string | null>(null);
  const [showAddTrackMenu, setShowAddTrackMenu] = useState(false);
  const addTrackBtnRef = useRef<HTMLButtonElement>(null);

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
    setCtxMenu(null);
    selectTrack(track.id, clip.id);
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
    const onMove = (me: MouseEvent) => {
      if (!dragRef.current || !project) return;
      if (Math.abs(me.clientX - dragRef.current.origX) > 3) moved = true;
      if (!moved) return;
      const dxBeats = (me.clientX - dragRef.current.origX) / pxPerBeat;
      const next = structuredClone(project);
      const trk = next.tracks.find((t) => t.id === dragRef.current!.trackId);
      const cl = trk?.clips.find((c) => c.id === dragRef.current!.clipId);
      if (!cl) return;

      if (dragRef.current.mode === 'move') {
        cl.start_beat = snapBeat(dragRef.current.origStart + dxBeats);
      } else if (dragRef.current.mode === 'trim-right') {
        cl.duration_beats = Math.max(0.5, snapBeat(dragRef.current.origDur + dxBeats));
      } else if (dragRef.current.mode === 'fade-in') {
        cl.fade_in_beats = Math.max(0, Math.min(cl.duration_beats * 0.48, Number((dragRef.current.origFadeIn + dxBeats).toFixed(2))));
      } else if (dragRef.current.mode === 'fade-out') {
        cl.fade_out_beats = Math.max(0, Math.min(cl.duration_beats * 0.48, Number((dragRef.current.origFadeOut - dxBeats).toFixed(2))));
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
      useDawStore.setState({ project: next });
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      const latest = useDawStore.getState().project;
      if (latest && dragRef.current && moved) {
        const label =
          dragRef.current.mode === 'fade-in' || dragRef.current.mode === 'fade-out'
            ? 'Adjusted clip fade'
            : 'Moved/trimmed clip';
        commitProject(latest, label, true);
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
    void duplicateSelectedClipAction();
  };

  const deleteSelectedClip = () => {
    void deleteSelectedClipAction();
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
    const rect = e.currentTarget.getBoundingClientRect();
    const beat = snapBeat((e.clientX - rect.left) / pxPerBeat);
    const val = Math.max(0, Math.min(1, 1 - (e.clientY - rect.top) / rect.height));
    const next = structuredClone(project);
    const trk = next.tracks.find((t) => t.id === track.id);
    if (!trk) return;
    let lane = trk.automation.find((l) => l.target === autoTarget);
    if (!lane) {
      lane = { id: `auto_${Math.random().toString(16).slice(2, 8)}`, target: autoTarget, enabled: true, points: [] };
      trk.automation.push(lane);
    }
    lane.points = [...lane.points.filter((p) => Math.abs(p.beat - beat) > 0.15), { beat, value: Number(val.toFixed(3)) }].sort(
      (a, b) => a.beat - b.beat
    );
    commitProject(next, `Updated ${autoTarget} automation on '${track.name}'`);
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

  return (
    <div
      className="flex flex-col h-full virgo-bg overflow-hidden select-none relative"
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
            disabled={!selectedClipId}
            className="studio-btn disabled:opacity-35"
            title={tr ? 'Seçili Klibi Çoğalt (Ctrl+D)' : 'Duplicate Selected Clip'}
          >
            <Copy className="w-3 h-3" /> {tr ? 'Çoğalt' : 'Dup'}
          </button>
          <button
            onClick={deleteSelectedClip}
            disabled={!selectedClipId}
            className="studio-btn disabled:opacity-35 hover:text-rose-400"
            title={tr ? 'Seçili Klibi Sil' : 'Delete Selected Clip'}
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
          <div className="h-10 border-b border-[var(--v-border)] px-3 flex items-center justify-between text-[10px] text-[var(--v-muted)] font-mono bg-[var(--v-surface)]/80 sticky top-0 z-30">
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
                draggable
                onDragStart={(e) => {
                  const target = e.target as HTMLElement | null;
                  if (target && target.closest('input, select, button')) {
                    e.preventDefault();
                    return;
                  }
                  setDragTrackId(track.id);
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', track.id);
                }}
                onDragOver={(e) => {
                  if (!dragTrackId || dragTrackId === track.id) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (dropTargetTrackId !== track.id) setDropTargetTrackId(track.id);
                }}
                onDragLeave={() => {
                  if (dropTargetTrackId === track.id) setDropTargetTrackId(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (dragTrackId && dragTrackId !== track.id) {
                    const fromIdx = project.tracks.findIndex((t) => t.id === dragTrackId);
                    if (fromIdx >= 0) reorderTracks(fromIdx, trkIdx);
                  }
                  setDragTrackId(null);
                  setDropTargetTrackId(null);
                }}
                onDragEnd={() => {
                  setDragTrackId(null);
                  setDropTargetTrackId(null);
                }}
                className={`border-b border-[var(--v-border-soft)] group/trk ${
                  isDropTarget ? 'border-t-2 border-t-[var(--v-primary-yellow)]' : ''
                } ${dragTrackId === track.id ? 'opacity-50' : ''}`}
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
                      className="cursor-grab active:cursor-grabbing hover:text-slate-300"
                      title={tr ? 'Kanal sırasını değiştirmek için sürükle' : 'Drag to reorder track'}
                    >
                      <GripVertical className="w-3 h-3" />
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
                          <div className="text-[12px] font-semibold text-slate-100 truncate leading-tight">
                            {track.name}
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
                          className="studio-fader w-24"
                          title={`Track Volume (${gainToDbLabel(track.volume)})`}
                        />
                        <span className="text-[9px] font-mono text-slate-400 tabular-nums w-12 shrink-0">
                          {gainToDbLabel(track.volume)}
                        </span>
                      </div>
                      <div className="flex items-center gap-0.5 shrink-0">
                        <span className="text-[9px] font-mono text-slate-500 mr-1">
                          {track.pan === 0 ? 'C' : track.pan < 0 ? `L${Math.round(-track.pan * 50)}` : `R${Math.round(track.pan * 50)}`}
                        </span>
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
                          title="Toggle Automation Curve Lane"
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

                {autoOpen && (
                  <div className="h-14 bg-[#0d111a] px-3 py-1.5 flex flex-col justify-center gap-1 border-t border-[#1e2638]">
                    <div className="text-[9px] uppercase text-violet-400 font-mono tracking-wider">{tr ? 'Otomasyon' : 'Automation'}</div>
                    <select
                      value={autoTarget}
                      onChange={(e) => setAutoTarget(e.target.value as any)}
                      className="studio-input py-0.5 text-[10px]"
                    >
                      <option value="volume">{tr ? 'Ses Seviyesi' : 'Volume'}</option>
                      <option value="pan">Pan</option>
                      <option value="filter_cutoff">{tr ? 'Filtre Kesimi' : 'Filter Cutoff'}</option>
                      <option value="reverb_send">{tr ? 'Reverb Gönder' : 'Reverb Send'}</option>
                      <option value="delay_send">{tr ? 'Delay Gönder' : 'Delay Send'}</option>
                    </select>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Scrollable Studio Timeline Grid */}
        <div ref={timelineRef} className="relative flex-1 min-h-full h-max flex flex-col" style={{ minWidth: timelineWidth }}>
          {/* Two-Tier Interactive Ruler (Loop Brace + Bars/Beats/Timecode + Smooth Drag Scrub) */}
          <div
            onMouseDown={handleRulerMouseDown}
            className="h-10 virgo-panel border-b border-[var(--v-border)] relative cursor-ew-resize sticky top-0 z-20"
            style={{ width: timelineWidth }}
            title="Click or drag anywhere on the ruler to jump playhead immediately"
          >
            {/* Top Loop Region Track */}
            <div className="absolute top-0 left-0 right-0 h-3.5 bg-[#0a0d14]/80 border-b border-white/5">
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

            {/* Bar Numbers, Beat Sub-Ticks & Timecode Stamps */}
            {Array.from({ length: totalBars }).map((_, barIdx) => {
              const barBeat = barIdx * beatsPerBar;
              const x = barBeat * pxPerBeat;
              const showTime = pxPerBeat >= 22 || barIdx % 2 === 0;
              return (
                <div
                  key={barIdx}
                  className="absolute top-3.5 bottom-0 border-l border-slate-500/40 pointer-events-none"
                  style={{ left: x, width: barWidthPx }}
                >
                  <div className="flex items-baseline gap-1.5 pl-1.5 pt-0.5">
                    <span className="text-[10.5px] font-mono font-semibold text-slate-200 leading-none">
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
              className="absolute top-2.5 pointer-events-none z-30 -translate-x-1/2"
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

          {/* Alternating Bar Background Bands (behind all track lanes) */}
          <div className="relative flex-1" style={{ width: timelineWidth }}>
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
                    onMouseDown={(e) => {
                      if (e.target !== e.currentTarget || e.button !== 0) return;
                      if (arrangementTool === 'paint') {
                        startClipPaint(e, track);
                      } else {
                        // Clicking empty track lane space jumps playhead immediately!
                        const rect = e.currentTarget.getBoundingClientRect();
                        seek(snapBeat((e.clientX - rect.left) / pxPerBeat));
                      }
                    }}
                    onDoubleClick={(e) => {
                      if (arrangementTool === 'paint') return;
                      const rect = e.currentTarget.getBoundingClientRect();
                      addEmptyMidiClip(track, (e.clientX - rect.left) / pxPerBeat);
                    }}
                    className={`relative transition-opacity ${!isAudible ? 'opacity-40' : ''} ${
                      arrangementTool === 'paint' ? 'cursor-crosshair' : ''
                    }`}
                    style={{
                      height: laneHeight,
                      width: timelineWidth,
                      backgroundImage: `repeating-linear-gradient(to right, rgba(148,163,184,0.05) 0 1px, transparent 1px ${pxPerBeat}px)`,
                    }}
                  >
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
                      const isSel = clip.id === selectedClipId;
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
                          } ${clip.muted ? 'opacity-45 saturate-50' : ''}`}
                          style={{
                            left,
                            width,
                            background: `linear-gradient(180deg, ${clipColor}26 0%, rgba(12,16,24,0.9) 100%)`,
                            border: isSel ? `1.5px solid ${clipColor}` : `1px solid ${clipColor}55`,
                            boxShadow: isSel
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

                  {/* Interactive Automation Lane */}
                  {autoOpen && (
                    <div
                      onClick={(e) => addAutomationPoint(track, e)}
                      className="h-14 bg-[#090d15] relative cursor-crosshair border-t border-white/10"
                      style={{ width: timelineWidth }}
                      title="Click anywhere to add/move an automation point"
                    >
                      <svg className="w-full h-full pointer-events-none">
                        <line x1="0" y1="28" x2={timelineWidth} y2="28" stroke="rgba(167,139,250,0.16)" strokeDasharray="4 4" />
                        {autoLane && autoLane.points.length > 0 && (
                          <polyline
                            fill="none"
                            stroke="#c084fc"
                            strokeWidth="2"
                            points={autoLane.points
                              .map((pt) => `${pt.beat * pxPerBeat},${(1 - pt.value) * 48 + 4}`)
                              .join(' ')}
                          />
                        )}
                        {autoLane?.points.map((pt, i) => (
                          <circle
                            key={i}
                            cx={pt.beat * pxPerBeat}
                            cy={(1 - pt.value) * 48 + 4}
                            r={4}
                            fill="#facc15"
                            stroke="#0a0d14"
                            strokeWidth="1.5"
                          />
                        ))}
                      </svg>
                    </div>
                  )}
                </div>
              );
            })}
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
                  patchClip(ctxTrack.id, ctxClip.id, { color: sw }, `Recolored '${ctxClip.name}'`);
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
    </div>
  );
};
