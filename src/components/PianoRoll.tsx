import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignHorizontalJustifyStart,
  Disc,
  Eye,
  GitCommitHorizontal,
  Link2,
  MousePointer2,
  Pencil,
  Sparkles,
  Trash2,
  Unlink,
  Wand2,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useDawStore } from '../store/useDawStore';
import { usePlaybackStore } from '../store/usePlaybackStore';
import { audioEngine } from '../audio/AudioEngine';
import { isBlackKey, isPitchInScale, isRootPitch, midiToNoteName } from '../audio/musicTheory';
import { Clip, MidiCcEvent, MidiNote, ProjectState } from '../types/daw';
import { HelpTip } from './HelpTip';
import { useI18n } from '../data/i18n';

const PITCH_MAX = 84; // C6
const PITCH_MIN = 36; // C2
const ROW_H = 16;

type ToolMode = 'draw' | 'select';
type FoldMode = 'all' | 'scale' | 'used';
type BottomLaneMode = 'velocity' | 'cc64' | 'cc11' | 'cc1';

const SNAP_OPTIONS = [
  { label: '1/4', beats: 1 },
  { label: '1/8', beats: 0.5 },
  { label: '1/16', beats: 0.25 },
  { label: '1/32', beats: 0.125 },
  { label: '1/64', beats: 0.0625 },
  { label: '1/8T', beats: 1 / 3 },
  { label: '1/16T', beats: 1 / 6 },
  { label: 'Off', beats: 0.01 },
];

const CC_META: Record<Exclude<BottomLaneMode, 'velocity'>, { cc: number; label: string; short: string; color: string }> = {
  cc64: { cc: 64, label: 'CC64 Sustain', short: 'CC64', color: '#38bdf8' },
  cc11: { cc: 11, label: 'CC11 Expression', short: 'CC11', color: '#10b981' },
  cc1: { cc: 1, label: 'CC1 Mod Wheel', short: 'CC1', color: '#a855f7' },
};

interface MarqueeRect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export const PianoRoll: React.FC = () => {
  const {
    project,
    selectedTrackId,
    selectedClipId,
    commitProject,
    generateChords,
    humanizeMidi,
    notify,
  } = useDawStore(
    useShallow((s) => ({
      project: s.project,
      selectedTrackId: s.selectedTrackId,
      selectedClipId: s.selectedClipId,
      commitProject: s.commitProject,
      generateChords: s.generateChords,
      humanizeMidi: s.humanizeMidi,
      notify: s.notify,
    }))
  );
  const currentBeat = usePlaybackStore((s) => s.currentBeat);
  const { lang } = useI18n();
  const tr = lang === 'tr';

  const [snapBeats, setSnapBeats] = useState(0.25);
  const [scaleHighlight, setScaleHighlight] = useState(true);
  const [showGhostNotes, setShowGhostNotes] = useState(true);
  const [toolMode, setToolMode] = useState<ToolMode>('draw');
  const [foldMode, setFoldMode] = useState<FoldMode>('all');
  const [bottomLane, setBottomLane] = useState<BottomLaneMode>('velocity');
  const [selectedNoteIds, setSelectedNoteIds] = useState<Set<string>>(() => new Set());
  const [noteDragBadge, setNoteDragBadge] = useState<string | null>(null);
  const [marquee, setMarquee] = useState<MarqueeRect | null>(null);
  const [lastNoteDuration, setLastNoteDuration] = useState(1);
  const [pxPerBeat, setPxPerBeat] = useState(56);
  const [chordVoicing, setChordVoicing] = useState<'block' | 'arpeggio' | 'strum' | 'pulse'>('block');
  const [chordProg, setChordProg] = useState('vi,IV,I,V');

  const rootRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const laneScrollRef = useRef<HTMLDivElement | null>(null);
  const rightEraseRef = useRef<{ active: boolean; deletedIds: Set<string> }>({
    active: false,
    deletedIds: new Set(),
  });
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1280
  );

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => setViewportWidth(el.clientWidth || window.innerWidth);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Ctrl + Mouse Wheel horizontal zoom anchored around cursor
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();
      const keyRailW = 56;
      const rect = el.getBoundingClientRect();
      const cursorInGrid = Math.max(0, e.clientX - rect.left - keyRailW);
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      setPxPerBeat((prev) => {
        const next = Math.max(24, Math.min(140, Math.round(prev * factor)));
        if (next !== prev) {
          const beatUnderCursor = (el.scrollLeft + cursorInGrid) / prev;
          window.requestAnimationFrame(() => {
            el.scrollLeft = Math.max(0, beatUnderCursor * next - cursorInGrid);
            if (laneScrollRef.current) laneScrollRef.current.scrollLeft = el.scrollLeft;
          });
        }
        return next;
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const track = useMemo(
    () =>
      project?.tracks.find((t) => t.id === selectedTrackId) ||
      project?.tracks.find((t) => t.type === 'midi' || t.type === 'sf2') ||
      null,
    [project, selectedTrackId]
  );

  const clip = useMemo(() => {
    if (!track) return null;
    return (
      track.clips.find((c) => c.id === selectedClipId && c.type === 'midi') ||
      track.clips.find((c) => c.type === 'midi') ||
      null
    );
  }, [track, selectedClipId]);

  // Clear selection whenever user switches clips
  useEffect(() => {
    setSelectedNoteIds(new Set());
  }, [clip?.id, track?.id]);

  const notes = clip?.notes || [];
  const ccEvents = clip?.cc_events || [];

  const allPitches = useMemo(
    () => Array.from({ length: PITCH_MAX - PITCH_MIN + 1 }, (_, i) => PITCH_MAX - i),
    []
  );

  const visiblePitches = useMemo(() => {
    if (!project) return allPitches;
    if (foldMode === 'scale') {
      const inSc = allPitches.filter((p) => isPitchInScale(p, project.transport.key, project.transport.scale));
      return inSc.length > 0 ? inSc : allPitches;
    }
    if (foldMode === 'used') {
      const usedSet = new Set<number>(notes.map((n) => n.pitch));
      const used = allPitches.filter((p) => usedSet.has(p));
      return used.length > 0 ? used : allPitches;
    }
    return allPitches;
  }, [allPitches, foldMode, project, notes]);

  const pitchToRow = useMemo(() => {
    const map = new Map<number, number>();
    visiblePitches.forEach((p, idx) => map.set(p, idx));
    return map;
  }, [visiblePitches]);

  const beatsPerBar = Math.max(1, project?.transport.time_signature_num || 4);
  const minViewportBeats =
    Math.ceil(Math.max(0, viewportWidth - 56 + 64) / Math.max(16, pxPerBeat) / beatsPerBar) * beatsPerBar;
  const totalBeats = Math.max(16, clip ? clip.duration_beats : 16, minViewportBeats);
  const gridWidth = totalBeats * pxPerBeat;

  const linkedCount = useMemo(() => {
    if (!project || !clip?.pattern_id) return 0;
    let count = 0;
    for (const t of project.tracks) {
      for (const c of t.clips) {
        if (c.pattern_id === clip.pattern_id) count++;
      }
    }
    return count;
  }, [project, clip?.pattern_id]);

  // Ghost Notes: dimmed MIDI notes from other tracks overlapping this clip's bar range
  const ghostNotes = useMemo(() => {
    if (!showGhostNotes || !project || !track) return [];
    const clipStart = clip?.start_beat ?? 0;
    const clipEnd = clipStart + totalBeats;
    const result: Array<{ id: string; pitch: number; start_beat: number; duration_beat: number; color: string; trackName: string }> = [];
    for (const otherTrack of project.tracks) {
      if (otherTrack.id === track.id || otherTrack.mute) continue;
      if (otherTrack.type !== 'midi' && otherTrack.type !== 'sf2') continue;
      for (const otherClip of otherTrack.clips) {
        if (otherClip.type !== 'midi' || otherClip.muted) continue;
        const otherStart = otherClip.start_beat;
        const otherEnd = otherStart + otherClip.duration_beats;
        if (otherEnd <= clipStart || otherStart >= clipEnd) continue;
        for (const n of otherClip.notes) {
          const absStart = otherStart + n.start_beat;
          const absEnd = absStart + n.duration_beat;
          if (absEnd <= clipStart || absStart >= clipEnd) continue;
          result.push({
            id: `${otherClip.id}_${n.id}`,
            pitch: n.pitch,
            start_beat: absStart - clipStart,
            duration_beat: n.duration_beat,
            color: otherClip.color || otherTrack.color,
            trackName: otherTrack.name,
          });
        }
      }
    }
    return result;
  }, [showGhostNotes, project, track?.id, clip?.start_beat, totalBeats]);

  const snap = useCallback((b: number) => Math.max(0, Math.round(b / snapBeats) * snapBeats), [snapBeats]);

  const syncLinkedPatternClips = useCallback(
    (proj: ProjectState, sourceClipId: string, patternId: string | null | undefined, updatedNotes: MidiNote[], updatedCc?: MidiCcEvent[]) => {
      if (!patternId) return;
      for (const t of proj.tracks) {
        for (const c of t.clips) {
          if (c.id !== sourceClipId && c.pattern_id === patternId && c.type === 'midi') {
            c.notes = updatedNotes.map((n) => ({
              ...n,
              id: `note_${Math.random().toString(16).slice(2, 10)}`,
            }));
            if (updatedCc) {
              c.cc_events = updatedCc.map((ev) => ({
                ...ev,
                id: `cc_${Math.random().toString(16).slice(2, 10)}`,
              }));
            }
          }
        }
      }
    },
    []
  );

  const ensureClipAndMutateClip = useCallback(
    (fn: (targetClip: Clip) => void, summary: string) => {
      if (!project || !track) return;
      const next = structuredClone(project);
      const trk = next.tracks.find((t) => t.id === track.id);
      if (!trk) return;
      let targetClip = clip ? trk.clips.find((c) => c.id === clip.id) : trk.clips.find((c) => c.type === 'midi');
      if (!targetClip) {
        targetClip = {
          id: `clip_${Math.random().toString(16).slice(2, 10)}`,
          name: `${trk.name} Melody`,
          type: 'midi',
          start_beat: 0,
          duration_beats: 16,
          offset_beats: 0,
          fade_in_beats: 0,
          fade_out_beats: 0,
          gain: 1,
          notes: [],
          cc_events: [],
          use_processed: true,
          waveform_peaks: [],
          pitch_curve: [],
          autotune: { enabled: false, mode: 'transparent', key: null, scale: null, custom_notes: [], retune_speed_ms: 35, humanize: 0.35, formant_shift_st: 0, mix: 1 },
          vocal_chain: { enabled: false, preset_name: 'Pop Glossy Present', noise_gate_db: -48, de_esser_amount: 0.35, eq_hpf_hz: 85, eq_warmth_db: 1.5, eq_presence_db: 3, eq_air_db: 2, comp_threshold_db: -18, comp_ratio: 4, warmth_drive: 0.15, reverb_send: 0.22, delay_send: 0.12, harmony_enabled: false, harmony_mode: 'unison_double', harmony_mix: 0.3, harmony_spread: 0.8 },
          voice_changer: { enabled: false, mode: 'off', pitch_shift_st: 0, formant_shift_st: 0, robot_mix: 0, drive: 0 },
          vocaloid_backend: 'hybrid_vocaloid',
        };
        trk.clips.push(targetClip);
      }
      fn(targetClip);
      syncLinkedPatternClips(next, targetClip.id, targetClip.pattern_id, targetClip.notes, targetClip.cc_events);
      commitProject(next, summary);
    },
    [project, track, clip, commitProject, syncLinkedPatternClips]
  );

  const ensureClipAndMutate = useCallback(
    (fn: (notes: MidiNote[]) => MidiNote[], summary: string) => {
      ensureClipAndMutateClip((targetClip) => {
        targetClip.notes = fn(targetClip.notes);
      }, summary);
    },
    [ensureClipAndMutateClip]
  );

  // Scoped keyboard shortcuts for selected MIDI notes
  const handleRootKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (!clip) return;

    const isMod = e.ctrlKey || e.metaKey;
    if (isMod && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      e.stopPropagation();
      setSelectedNoteIds(new Set(notes.map((n) => n.id)));
      return;
    }

    if (selectedNoteIds.size === 0) return;

    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      e.stopPropagation();
      const delSet = new Set(selectedNoteIds);
      setSelectedNoteIds(new Set());
      ensureClipAndMutate(
        (arr) => arr.filter((n) => !delSet.has(n.id)),
        `Deleted ${delSet.size} selected MIDI note(s)`
      );
      return;
    }

    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      const step = (e.shiftKey ? 12 : 1) * (e.key === 'ArrowUp' ? 1 : -1);
      const sel = new Set(selectedNoteIds);
      ensureClipAndMutate(
        (arr) =>
          arr.map((n) =>
            sel.has(n.id) ? { ...n, pitch: Math.max(PITCH_MIN, Math.min(PITCH_MAX, n.pitch + step)) } : n
          ),
        `Transposed ${sel.size} note(s) by ${step > 0 ? `+${step}` : step} st`
      );
      return;
    }

    if (isMod && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      e.stopPropagation();
      const selNotes = notes.filter((n) => selectedNoteIds.has(n.id));
      if (selNotes.length === 0) return;
      const minStart = Math.min(...selNotes.map((n) => n.start_beat));
      const maxEnd = Math.max(...selNotes.map((n) => n.start_beat + n.duration_beat));
      const span = Math.max(snapBeats >= 0.0625 ? snapBeats : 1, maxEnd - minStart);
      const clones: MidiNote[] = selNotes.map((n) => ({
        ...n,
        id: `note_${Math.random().toString(16).slice(2, 10)}`,
        start_beat: n.start_beat + span,
      }));
      setSelectedNoteIds(new Set(clones.map((c) => c.id)));
      ensureClipAndMutateClip((targetClip) => {
        targetClip.notes = [...targetClip.notes, ...clones];
        const furthest = Math.max(targetClip.duration_beats, ...clones.map((c) => c.start_beat + c.duration_beat));
        targetClip.duration_beats = Math.ceil(furthest / beatsPerBar) * beatsPerBar;
      }, `Duplicated ${clones.length} MIDI note(s)`);
    }
  };

  if (!project || !track) {
    return (
      <div className="p-6 text-xs text-[var(--v-muted)]">
        {tr
          ? 'Piano Roll ekranını açmak için bir MIDI / SoundFont kanalı seçin veya ekleyin.'
          : 'Select or add a MIDI / SoundFont track to open the Piano Roll.'}
      </div>
    );
  }

  const unlinkCurrentClip = () => {
    if (!clip?.pattern_id) return;
    const next = structuredClone(project);
    const trk = next.tracks.find((t) => t.id === track.id);
    const cl = trk?.clips.find((c) => c.id === clip.id);
    if (!cl) return;
    cl.pattern_id = null;
    if (!cl.name.includes('(Unique)')) cl.name = `${cl.name} (Unique)`;
    commitProject(next, `Made clip "${cl.name}" unique`);
  };

  const applyLegato = () => {
    const activeIds = selectedNoteIds.size > 0 ? selectedNoteIds : null;
    ensureClipAndMutate((arr) => {
      const target = arr
        .filter((n) => !activeIds || activeIds.has(n.id))
        .sort((a, b) => a.start_beat - b.start_beat || a.pitch - b.pitch);
      if (target.length < 2) return arr;
      const newDurs = new Map<string, number>();
      for (let i = 0; i < target.length; i++) {
        const cur = target[i];
        const nextNote = target.find((o) => o.start_beat > cur.start_beat + 0.005);
        if (nextNote) {
          newDurs.set(cur.id, Math.max(0.0625, nextNote.start_beat - cur.start_beat));
        }
      }
      return arr.map((n) => (newDurs.has(n.id) ? { ...n, duration_beat: newDurs.get(n.id)! } : n));
    }, activeIds ? `Applied Legato to ${activeIds.size} selected notes` : 'Applied Legato to MIDI clip');
  };

  const applyStrum = () => {
    const activeIds = selectedNoteIds.size > 0 ? selectedNoteIds : null;
    const strumStep = 0.0625;
    ensureClipAndMutate((arr) => {
      const target = arr.filter((n) => !activeIds || activeIds.has(n.id));
      // Cluster notes starting within 0.025 beats as chords
      const sorted = [...target].sort((a, b) => a.start_beat - b.start_beat || a.pitch - b.pitch);
      const clusters: MidiNote[][] = [];
      for (const n of sorted) {
        const last = clusters[clusters.length - 1];
        if (last && Math.abs(n.start_beat - last[0].start_beat) <= 0.025) {
          last.push(n);
        } else {
          clusters.push([n]);
        }
      }
      const updates = new Map<string, Partial<MidiNote>>();
      for (const chord of clusters) {
        if (chord.length < 2) continue;
        chord.sort((a, b) => a.pitch - b.pitch);
        const baseStart = chord[0].start_beat;
        chord.forEach((n, idx) => {
          const offset = idx * strumStep;
          const endBeat = n.start_beat + n.duration_beat;
          const newStart = baseStart + offset;
          const newDur = Math.max(0.0625, endBeat - newStart);
          const newVel = Math.max(20, Math.min(127, Math.round(n.velocity - (chord.length - 1 - idx) * 2 + idx * 2)));
          updates.set(n.id, { start_beat: newStart, duration_beat: newDur, velocity: newVel });
        });
      }
      return arr.map((n) => (updates.has(n.id) ? { ...n, ...updates.get(n.id) } : n));
    }, activeIds ? `Strummed ${activeIds.size} selected notes` : 'Strummed chords in MIDI clip');
  };

  const handleCaptureRetrospectiveMidi = () => {
    const captured = audioEngine.getCapturedMidiNotes(25_000);
    if (captured.length === 0) {
      notify(
        tr
          ? 'Yakalanacak nota yok — önce klavye (A-K) veya piyano tuşlarıyla birkaç nota çalın.'
          : 'No recent live notes to capture — play the typing piano (A-K) or keyboard rail first.',
        'ui'
      );
      return;
    }
    const bpm = Math.max(20, project.transport.bpm || 120);
    const beatsPerMs = bpm / 60_000;
    const t0 = captured[0].timeMs;
    const quantStep = Math.max(0.0625, Math.min(0.25, snapBeats));
    const created: MidiNote[] = captured.map((ev) => {
      const rawBeat = (ev.timeMs - t0) * beatsPerMs;
      const startBeat = Math.max(0, Math.round(rawBeat / quantStep) * quantStep);
      const durBeat = Math.max(quantStep, Math.round((ev.durationSec * (bpm / 60)) / quantStep) * quantStep);
      return {
        id: `note_${Math.random().toString(16).slice(2, 10)}`,
        pitch: Math.max(PITCH_MIN, Math.min(PITCH_MAX, ev.pitch)),
        start_beat: startBeat,
        duration_beat: Math.min(8, durBeat),
        velocity: ev.velocity,
      };
    });
    audioEngine.clearCapturedMidiNotes();
    setSelectedNoteIds(new Set(created.map((n) => n.id)));
    ensureClipAndMutateClip((targetClip) => {
      targetClip.notes = [...targetClip.notes, ...created];
      const maxEnd = Math.max(targetClip.duration_beats, ...created.map((n) => n.start_beat + n.duration_beat));
      targetClip.duration_beats = Math.ceil(maxEnd / beatsPerBar) * beatsPerBar;
    }, `Captured ${created.length} retrospective MIDI note(s)`);
    notify(`Captured ${created.length} live MIDI note(s) into "${clip?.name || track.name}"`, 'ui');
  };

  const eraseNoteLive = (noteId: string) => {
    if (!clip || rightEraseRef.current.deletedIds.has(noteId)) return;
    rightEraseRef.current.deletedIds.add(noteId);
    const latest = useDawStore.getState().project;
    if (!latest) return;
    const next = structuredClone(latest);
    const trk = next.tracks.find((t) => t.id === track.id);
    const cl = trk?.clips.find((c) => c.id === clip.id);
    if (!cl) return;
    cl.notes = cl.notes.filter((n) => n.id !== noteId);
    syncLinkedPatternClips(next, cl.id, cl.pattern_id, cl.notes, cl.cc_events);
    useDawStore.setState({ project: next });
  };

  const startRightErase = (initialNoteId?: string) => {
    rightEraseRef.current = { active: true, deletedIds: new Set() };
    if (initialNoteId) eraseNoteLive(initialNoteId);
    const onUp = () => {
      window.removeEventListener('mouseup', onUp);
      const count = rightEraseRef.current.deletedIds.size;
      rightEraseRef.current = { active: false, deletedIds: new Set() };
      if (count > 0) {
        setSelectedNoteIds((prev) => {
          const next = new Set(prev);
          rightEraseRef.current.deletedIds.forEach((id) => next.delete(id));
          return next;
        });
        const latest = useDawStore.getState().project;
        if (latest) {
          commitProject(latest, count === 1 ? 'Deleted MIDI note' : `Erased ${count} MIDI notes`);
        }
      }
    };
    window.addEventListener('mouseup', onUp);
  };

  const handleCanvasMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    rootRef.current?.focus();

    // Middle-click drag pan (FL Studio feel)
    if (e.button === 1 && scrollRef.current) {
      e.preventDefault();
      const el = scrollRef.current;
      const startX = e.clientX;
      const startY = e.clientY;
      const origLeft = el.scrollLeft;
      const origTop = el.scrollTop;
      const onMove = (me: MouseEvent) => {
        el.scrollLeft = Math.max(0, origLeft - (me.clientX - startX));
        el.scrollTop = Math.max(0, origTop - (me.clientY - startY));
        if (laneScrollRef.current) laneScrollRef.current.scrollLeft = el.scrollLeft;
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
      return;
    }

    // Right-click drag erase
    if (e.button === 2) {
      e.preventDefault();
      startRightErase();
      return;
    }

    if (e.button !== 0) return;

    const rect = e.currentTarget.getBoundingClientRect();
    const startLocalX = e.clientX - rect.left;
    const startLocalY = e.clientY - rect.top;

    // Marquee selection box when in Select tool OR holding Shift/Ctrl on empty grid
    if (toolMode === 'select' || e.shiftKey || e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const additive = e.shiftKey;
      const baseSelection = additive ? new Set(selectedNoteIds) : new Set<string>();
      setMarquee({ x1: startLocalX, y1: startLocalY, x2: startLocalX, y2: startLocalY });

      const onMove = (me: MouseEvent) => {
        const curX = Math.max(0, Math.min(gridWidth, me.clientX - rect.left));
        const curY = Math.max(0, Math.min(visiblePitches.length * ROW_H, me.clientY - rect.top));
        setMarquee({ x1: startLocalX, y1: startLocalY, x2: curX, y2: curY });
        const minX = Math.min(startLocalX, curX);
        const maxX = Math.max(startLocalX, curX);
        const minY = Math.min(startLocalY, curY);
        const maxY = Math.max(startLocalY, curY);
        const hit = new Set<string>(baseSelection);
        for (const n of notes) {
          const row = pitchToRow.get(n.pitch);
          if (row === undefined) continue;
          const nx1 = n.start_beat * pxPerBeat;
          const nx2 = nx1 + Math.max(10, n.duration_beat * pxPerBeat);
          const ny1 = row * ROW_H;
          const ny2 = ny1 + ROW_H;
          if (nx2 >= minX && nx1 <= maxX && ny2 >= minY && ny1 <= maxY) {
            hit.add(n.id);
          }
        }
        setSelectedNoteIds(hit);
      };
      const onUp = (me: MouseEvent) => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        setMarquee(null);
        const movedDist = Math.hypot(me.clientX - rect.left - startLocalX, me.clientY - rect.top - startLocalY);
        if (movedDist < 4 && !additive) {
          setSelectedNoteIds(new Set());
        }
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
      return;
    }

    // Draw mode: drop a note at the active brush length
    setSelectedNoteIds(new Set());
    const beat = snap(startLocalX / pxPerBeat);
    const row = Math.floor(startLocalY / ROW_H);
    const pitch = visiblePitches[row];
    if (pitch === undefined) return;

    const noteDur = Math.max(snapBeats >= 0.0625 ? snapBeats : 0.25, lastNoteDuration);
    audioEngine.previewNote(
      track,
      pitch,
      102,
      Math.max(0.2, Math.min(1.5, noteDur * (60 / project.transport.bpm))),
      false
    );
    const newNote: MidiNote = {
      id: `note_${Math.random().toString(16).slice(2, 10)}`,
      pitch,
      start_beat: beat,
      duration_beat: noteDur,
      velocity: 100,
    };
    ensureClipAndMutate((arr) => [...arr, newNote], `Added note ${midiToNoteName(pitch)}`);
  };

  const handleNoteMouseDown = (e: React.MouseEvent, note: MidiNote) => {
    e.stopPropagation();
    rootRef.current?.focus();
    if (e.button === 1) return;
    if (e.button === 2) {
      e.preventDefault();
      startRightErase(note.id);
      return;
    }
    if (e.button !== 0) return;

    // Shift+Click toggles selection cleanly without browser text highlight
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      e.preventDefault();
      setSelectedNoteIds((prev) => {
        const next = new Set(prev);
        if (next.has(note.id)) next.delete(note.id);
        else next.add(note.id);
        return next;
      });
      return;
    }

    // Determine active drag group
    const activeGroup = selectedNoteIds.has(note.id) ? new Set(selectedNoteIds) : new Set([note.id]);
    if (!selectedNoteIds.has(note.id)) {
      setSelectedNoteIds(activeGroup);
    }

    setLastNoteDuration(note.duration_beat);
    audioEngine.previewNote(
      track,
      note.pitch,
      note.velocity,
      Math.max(0.18, Math.min(0.8, note.duration_beat * (60 / project.transport.bpm))),
      false
    );

    const startX = e.clientX;
    const startY = e.clientY;
    const origMap = new Map<string, { start_beat: number; pitch: number; row: number }>();
    for (const n of notes) {
      if (activeGroup.has(n.id)) {
        origMap.set(n.id, {
          start_beat: n.start_beat,
          pitch: n.pitch,
          row: pitchToRow.get(n.pitch) ?? 0,
        });
      }
    }
    const anchorOrig = origMap.get(note.id)!;
    let moved = false;
    let lastPreviewPitch = note.pitch;

    const onMove = (me: MouseEvent) => {
      const dx = me.clientX - startX;
      const dy = me.clientY - startY;
      if (!moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
      const wasMoved = moved;
      moved = true;

      const desiredAnchorStart = Math.max(0, snap(anchorOrig.start_beat + dx / pxPerBeat));
      let dBeats = desiredAnchorStart - anchorOrig.start_beat;
      // Clamp dBeats so no note in group goes negative
      let minOrigBeat = Infinity;
      origMap.forEach((v) => {
        if (v.start_beat < minOrigBeat) minOrigBeat = v.start_beat;
      });
      if (minOrigBeat + dBeats < 0) dBeats = -minOrigBeat;

      const dRows = Math.round(dy / ROW_H);
      const anchorNextRow = Math.max(0, Math.min(visiblePitches.length - 1, anchorOrig.row + dRows));
      const anchorNextPitch = visiblePitches[anchorNextRow] ?? anchorOrig.pitch;
      if (anchorNextPitch !== lastPreviewPitch) {
        lastPreviewPitch = anchorNextPitch;
        audioEngine.previewNote(track, anchorNextPitch, note.velocity, 0.22, false);
      }

      const barNum = Math.floor((anchorOrig.start_beat + dBeats) / beatsPerBar) + 1;
      const beatFrac = ((anchorOrig.start_beat + dBeats) % beatsPerBar + 1).toFixed(2).replace(/\.00$/, '');
      setNoteDragBadge(
        activeGroup.size > 1
          ? `${activeGroup.size} notes · ${midiToNoteName(anchorNextPitch)} · Bar ${barNum}.${beatFrac}`
          : `${midiToNoteName(anchorNextPitch)} · Bar ${barNum}.${beatFrac}`
      );
      if (!wasMoved) document.body.classList.add('virgo-dragging');

      const latest = useDawStore.getState().project;
      if (!latest) return;
      const next = structuredClone(latest);
      const trk = next.tracks.find((t) => t.id === track.id);
      const cl = trk?.clips.find((c) => c.id === clip?.id);
      if (cl) {
        for (const n of cl.notes) {
          const orig = origMap.get(n.id);
          if (!orig) continue;
          n.start_beat = Math.max(0, orig.start_beat + dBeats);
          if (foldMode === 'all') {
            n.pitch = Math.max(PITCH_MIN, Math.min(PITCH_MAX, orig.pitch - dRows));
          } else {
            const targetRow = Math.max(0, Math.min(visiblePitches.length - 1, orig.row + dRows));
            n.pitch = visiblePitches[targetRow] ?? orig.pitch;
          }
        }
        syncLinkedPatternClips(next, cl.id, cl.pattern_id, cl.notes, cl.cc_events);
        useDawStore.setState({ project: next });
      }
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.classList.remove('virgo-dragging');
      setNoteDragBadge(null);
      if (moved) {
        const latest = useDawStore.getState().project;
        if (latest) {
          commitProject(
            latest,
            activeGroup.size > 1
              ? `Moved ${activeGroup.size} MIDI notes`
              : `Moved note ${midiToNoteName(lastPreviewPitch)}`
          );
        }
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleNoteResize = (e: React.MouseEvent, note: MidiNote) => {
    e.stopPropagation();
    const activeGroup = selectedNoteIds.has(note.id) ? new Set(selectedNoteIds) : new Set([note.id]);
    const startX = e.clientX;
    const origDurs = new Map<string, number>();
    for (const n of notes) {
      if (activeGroup.has(n.id)) origDurs.set(n.id, n.duration_beat);
    }
    const anchorOrigDur = note.duration_beat;
    let finalDur = anchorOrigDur;
    const minDur = snapBeats >= 0.0625 ? snapBeats : 0.125;

    const onMove = (me: MouseEvent) => {
      const dBeats = (me.clientX - startX) / pxPerBeat;
      const newAnchorDur = Math.max(minDur, snap(anchorOrigDur + dBeats));
      const delta = newAnchorDur - anchorOrigDur;
      finalDur = newAnchorDur;

      const latest = useDawStore.getState().project;
      if (!latest) return;
      const next = structuredClone(latest);
      const trk = next.tracks.find((t) => t.id === track.id);
      const cl = trk?.clips.find((c) => c.id === clip?.id);
      if (cl) {
        for (const n of cl.notes) {
          const orig = origDurs.get(n.id);
          if (orig !== undefined) {
            n.duration_beat = Math.max(minDur, orig + delta);
          }
        }
        syncLinkedPatternClips(next, cl.id, cl.pattern_id, cl.notes, cl.cc_events);
        useDawStore.setState({ project: next });
      }
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      setLastNoteDuration(finalDur);
      const latest = useDawStore.getState().project;
      if (latest) {
        commitProject(
          latest,
          activeGroup.size > 1 ? `Resized ${activeGroup.size} MIDI notes` : 'Resized MIDI note'
        );
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const updateVelocity = (noteId: string, vel: number) => {
    const clamped = Math.max(10, Math.min(127, Math.round(vel)));
    ensureClipAndMutate(
      (arr) => arr.map((n) => (n.id === noteId ? { ...n, velocity: clamped } : n)),
      'Adjusted note velocity'
    );
  };

  // Interactive CC lane painting / editing
  const upsertCcPoint = (ccNum: number, beat: number, rawValue: number, commitNow = false) => {
    const val = ccNum === 64 ? (rawValue >= 64 ? 127 : 0) : Math.max(0, Math.min(127, Math.round(rawValue)));
    const qStep = snapBeats >= 0.0625 ? snapBeats : 0.125;
    const snappedBeat = Math.max(0, Math.round(beat / qStep) * qStep);

    const latest = useDawStore.getState().project;
    if (!latest) return;
    const next = structuredClone(latest);
    const trk = next.tracks.find((t) => t.id === track.id);
    const cl = trk?.clips.find((c) => c.id === clip?.id);
    if (!cl) return;
    if (!cl.cc_events) cl.cc_events = [];
    const existing = cl.cc_events.find(
      (ev) => ev.cc === ccNum && Math.abs(ev.beat - snappedBeat) <= Math.max(0.05, qStep * 0.45)
    );
    if (existing) {
      existing.value = val;
      existing.beat = snappedBeat;
    } else {
      cl.cc_events.push({
        id: `cc_${Math.random().toString(16).slice(2, 10)}`,
        beat: snappedBeat,
        cc: ccNum,
        value: val,
      });
    }
    cl.cc_events.sort((a, b) => a.beat - b.beat);
    syncLinkedPatternClips(next, cl.id, cl.pattern_id, cl.notes, cl.cc_events);
    if (commitNow) {
      commitProject(next, `Edited CC${ccNum} automation`);
    } else {
      useDawStore.setState({ project: next });
    }
  };

  const deleteCcPoint = (ccEventId: string) => {
    ensureClipAndMutateClip((targetClip) => {
      targetClip.cc_events = (targetClip.cc_events || []).filter((ev) => ev.id !== ccEventId);
    }, 'Deleted MIDI CC point');
  };

  const clearCurrentCcLane = () => {
    if (bottomLane === 'velocity') return;
    const ccNum = CC_META[bottomLane].cc;
    ensureClipAndMutateClip((targetClip) => {
      targetClip.cc_events = (targetClip.cc_events || []).filter((ev) => ev.cc !== ccNum);
    }, `Cleared CC${ccNum} lane`);
  };

  const handleCcLaneMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (bottomLane === 'velocity' || e.button !== 0 || !clip) return;
    const ccNum = CC_META[bottomLane].cc;
    const container = e.currentTarget;
    const rect = container.getBoundingClientRect();
    const applyAt = (clientX: number, clientY: number) => {
      const beat = Math.max(0, Math.min(totalBeats, (clientX - rect.left) / pxPerBeat));
      const pct = Math.max(0, Math.min(1, 1 - (clientY - rect.top) / rect.height));
      upsertCcPoint(ccNum, beat, pct * 127, false);
    };
    applyAt(e.clientX, e.clientY);
    const onMove = (me: MouseEvent) => applyAt(me.clientX, me.clientY);
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      const latest = useDawStore.getState().project;
      if (latest) commitProject(latest, `Edited CC${ccNum} lane`);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const activeCcMeta = bottomLane === 'velocity' ? null : CC_META[bottomLane];
  const activeCcEvents = useMemo(() => {
    if (!activeCcMeta) return [];
    return [...ccEvents].filter((ev) => ev.cc === activeCcMeta.cc).sort((a, b) => a.beat - b.beat);
  }, [ccEvents, activeCcMeta]);

  const relPlayhead = currentBeat - (clip?.start_beat || 0);

  return (
    <div
      ref={rootRef}
      tabIndex={0}
      onKeyDown={handleRootKeyDown}
      className="flex flex-col h-full virgo-bg outline-none"
    >
      {/* Piano Roll Toolbar */}
      <div className="min-h-9 py-1 virgo-panel border-b border-[var(--v-border)] px-3 flex flex-wrap items-center justify-between gap-2 shrink-0 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-semibold text-[var(--v-primary-green)]">{track.name}</span>
          <span className="text-slate-500">|</span>

          {/* Draw / Select Tool Mode */}
          <div className="flex items-center rounded border border-[var(--v-border)] bg-[var(--v-surface)] p-0.5">
            <button
              onClick={() => setToolMode('draw')}
              className={`px-1.5 py-0.5 rounded text-[10px] inline-flex items-center gap-1 transition-colors ${
                toolMode === 'draw' ? 'bg-amber-400 text-black font-semibold' : 'text-slate-400 hover:text-white'
              }`}
              title={tr ? 'Çizim Modu (Shift+Sürükle ile seçim kutusu)' : 'Draw Mode (Shift+Drag draws a marquee selection box)'}
            >
              <Pencil className="w-3 h-3" /> {tr ? 'Çiz' : 'Draw'}
            </button>
            <button
              onClick={() => setToolMode('select')}
              className={`px-1.5 py-0.5 rounded text-[10px] inline-flex items-center gap-1 transition-colors ${
                toolMode === 'select' ? 'bg-sky-400 text-black font-semibold' : 'text-slate-400 hover:text-white'
              }`}
              title={tr ? 'Kutu Seçim Modu (Çoklu nota taşı, boyutlandır, transpoze et, Ctrl+D)' : 'Marquee Select Mode (group move, resize, ↑/↓ transpose, Ctrl+D)'}
            >
              <MousePointer2 className="w-3 h-3" /> {tr ? 'Seç' : 'Select'}
            </button>
          </div>

          {selectedNoteIds.size > 0 && (
            <span className="px-1.5 py-0.5 rounded bg-sky-500/20 border border-sky-400/40 text-sky-200 text-[10px] font-mono">
              {selectedNoteIds.size} {tr ? 'seçili' : 'sel'}
            </span>
          )}
          {noteDragBadge && (
            <span className="px-2 py-0.5 rounded bg-amber-500/20 border border-amber-400/50 text-amber-200 text-[10px] font-mono font-semibold">
              {noteDragBadge}
            </span>
          )}

          <label className="text-[11px] text-slate-400 inline-flex items-center">
            {tr ? 'Izgara' : 'Snap'} <HelpTip topicId="piano-roll-snap" />:
          </label>
          <select
            value={snapBeats}
            onChange={(e) => setSnapBeats(Number(e.target.value))}
            className="studio-input py-0.5"
          >
            {SNAP_OPTIONS.map((o) => (
              <option key={o.label} value={o.beats}>
                {o.label === 'Off' && tr ? 'Kapalı' : o.label}
              </option>
            ))}
          </select>

          {/* Fold Mode: All | Scale | Used */}
          <div
            className="flex items-center rounded border border-[var(--v-border)] bg-[var(--v-surface)] p-0.5"
            title={tr ? 'Satırları Katla: Tümü / Gam / Kullanılan Notalar' : 'Fold Piano Roll rows: All / Scale / Used pitches'}
          >
            {(['all', 'scale', 'used'] as FoldMode[]).map((fm) => (
              <button
                key={fm}
                onClick={() => setFoldMode(fm)}
                className={`px-1.5 py-0.5 rounded text-[10px] transition-colors ${
                  foldMode === fm ? 'bg-emerald-500/25 text-emerald-200 font-semibold' : 'text-slate-400 hover:text-white'
                }`}
              >
                {fm === 'all' ? (tr ? 'Tümü' : 'All') : fm === 'scale' ? (tr ? 'Gam' : 'Scale') : tr ? 'Kullanılan' : 'Used'}
              </button>
            ))}
          </div>

          <button
            onClick={() => setScaleHighlight((v) => !v)}
            className={`studio-btn ${scaleHighlight ? 'studio-btn-active' : ''}`}
            data-vtip-title="Scale Highlight"
            data-vtip-desc={`Highlight notes belonging to ${project.transport.key} ${project.transport.scale} directly on the Piano Roll grid.`}
          >
            {project.transport.key} {project.transport.scale}
          </button>

          <button
            onClick={() => setShowGhostNotes((v) => !v)}
            className={`studio-btn ${showGhostNotes ? 'studio-btn-active' : ''}`}
            data-vtip-title="Ghost Notes"
            data-vtip-desc={tr ? 'Diğer MIDI kanallarındaki notaları arka planda soluk göster.' : 'Show dimmed reference notes from other MIDI tracks in the background.'}
          >
            <Eye className="w-3.5 h-3.5" /> {tr ? 'Hayalet' : 'Ghost'}
          </button>

          <span
            className="px-1.5 py-0.5 rounded bg-[var(--v-surface)] border border-[var(--v-border)] text-[10px] font-mono text-slate-300"
            title={tr ? 'Aktif fırça nota uzunluğu' : 'Active brush note length'}
          >
            {Number(lastNoteDuration.toFixed(2))}b
          </span>

          {linkedCount > 1 && (
            <button
              onClick={unlinkCurrentClip}
              className="studio-btn text-amber-300 border-amber-400/40 bg-amber-500/10"
              title={tr ? 'Bu klibi bağlı desenden ayır (Make Unique)' : `Linked pattern (${linkedCount} copies) — click to Make Unique`}
            >
              <Link2 className="w-3 h-3" /> {linkedCount}x · <Unlink className="w-3 h-3" /> {tr ? 'Ayır' : 'Unique'}
            </button>
          )}

          {/* MIDI Tools: Quantize, Legato, Strum, Humanize, Retrospective Capture */}
          <button
            onClick={() =>
              ensureClipAndMutate(
                (arr) =>
                  arr.map((n) =>
                    selectedNoteIds.size === 0 || selectedNoteIds.has(n.id)
                      ? {
                          ...n,
                          start_beat: Math.max(
                            0,
                            Math.round(n.start_beat / Math.max(0.0625, snapBeats)) * Math.max(0.0625, snapBeats)
                          ),
                        }
                      : n
                  ),
                `Quantized MIDI notes to ${snapBeats} beat grid`
              )
            }
            className="studio-btn text-emerald-300 border-emerald-500/30"
            data-vtip-title={tr ? 'Notaları Hizala' : 'Quantize Notes'}
            data-vtip-desc={tr ? 'Seçili (veya tüm) notaları aktif ızgara adımına oturt.' : 'Snap selected (or all) MIDI notes tightly to the active beat grid.'}
          >
            {tr ? 'Hizala' : 'Quantize'}
          </button>

          <button
            onClick={applyLegato}
            className="studio-btn text-sky-300 border-sky-500/30"
            data-vtip-title="Legato"
            data-vtip-desc={tr ? 'Notaları bir sonraki notanın başlangıcına kadar pürüzsüzce uzat.' : 'Extend selected (or all) notes cleanly so there are zero gaps between them.'}
          >
            <AlignHorizontalJustifyStart className="w-3 h-3" /> Legato
          </button>

          <button
            onClick={applyStrum}
            className="studio-btn text-indigo-300 border-indigo-500/30"
            data-vtip-title="Strum Chords"
            data-vtip-desc={tr ? 'Akor notalarını gitar veya arp gibi doğal olarak kaydır.' : 'Stagger stacked chord notes slightly for natural guitar or harp strumming.'}
          >
            <GitCommitHorizontal className="w-3 h-3" /> Strum
          </button>

          <button
            onClick={() => humanizeMidi(track.id, clip?.id)}
            className="studio-btn text-amber-300 border-amber-500/30"
            data-vtip-title={tr ? 'Doğallaştır' : 'Humanize Notes'}
            data-vtip-desc={tr ? 'Notalara doğal mikro zamanlama ve şiddet varyasyonu ekle.' : 'Add subtle live-musician timing and velocity feel to robotic MIDI notes.'}
          >
            <Sparkles className="w-3.5 h-3.5" /> {tr ? 'Doğallaştır' : 'Humanize'}
          </button>

          <button
            onClick={handleCaptureRetrospectiveMidi}
            className="studio-btn text-rose-300 border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20"
            data-vtip-title={tr ? 'Geriye Dönük MIDI Yakala' : 'Retrospective Capture MIDI'}
            data-vtip-desc={tr ? 'Son 25 saniyede çaldığınız notaları kayıt basmadan klibe aktar.' : 'Recover notes you improvised in the last 25 seconds even without pressing Record.'}
          >
            <Disc className="w-3 h-3" /> {tr ? 'MIDI Yakala' : 'Capture MIDI'}
          </button>
          <HelpTip topicId="humanize-and-chords" />
        </div>

        {/* Quick Chord / Arpeggio Builder */}
        <div className="flex items-center gap-1.5">
          <input
            value={chordProg}
            onChange={(e) => setChordProg(e.target.value)}
            className="studio-input w-24 font-mono text-[11px]"
            placeholder="vi,IV,I,V"
            title={tr ? 'Virgülle ayrılmış Roma rakamları veya akor adları' : 'Roman numerals or chord names separated by commas'}
          />
          <select
            value={chordVoicing}
            onChange={(e) => setChordVoicing(e.target.value as any)}
            className="studio-input py-0.5 text-[11px]"
            data-vtip-title="Chord Voicing Style"
            data-vtip-desc="Choose how generated chords are played: Block, Arpeggio, Strum, or Pulse."
          >
            <option value="block">{tr ? 'Blok' : 'Block'}</option>
            <option value="arpeggio">{tr ? 'Arpej' : 'Arp'}</option>
            <option value="strum">{tr ? 'Tarama' : 'Strum'}</option>
            <option value="pulse">{tr ? 'Nabız' : 'Pulse'}</option>
          </select>
          <button
            onClick={() =>
              generateChords(track.id, {
                progression: chordProg.split(',').map((s) => s.trim()).filter(Boolean),
                voicing: chordVoicing,
                octave: 4,
                replace: true,
              })
            }
            className="studio-btn bg-violet-500/20 border-violet-500/40 text-violet-200 hover:bg-violet-500/30"
            data-vtip-title="Generate Chord Progression"
            data-vtip-desc="Automatically write the typed chord progression into this MIDI clip in the song's key."
          >
            <Wand2 className="w-3.5 h-3.5" /> {tr ? 'Akor' : 'Chords'}
          </button>
          <button
            onClick={() => {
              setSelectedNoteIds(new Set());
              ensureClipAndMutate(() => [], 'Cleared MIDI clip');
            }}
            className="studio-btn hover:text-rose-400"
            data-vtip-title={tr ? 'Tüm Notaları Temizle' : 'Clear MIDI Clip'}
            data-vtip-desc="Remove every note from the currently active MIDI clip (Undoable)."
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
          <input
            type="range"
            min={32}
            max={110}
            value={pxPerBeat}
            onChange={(e) => setPxPerBeat(Number(e.target.value))}
            className="w-16"
            title={tr ? 'Yatay Yakınlaştırma' : 'Horizontal Zoom'}
          />
        </div>
      </div>

      {/* Note Grid + Piano Keys */}
      <div
        ref={scrollRef}
        onScroll={(e) => {
          if (laneScrollRef.current) {
            laneScrollRef.current.scrollLeft = e.currentTarget.scrollLeft;
          }
        }}
        className="flex-1 flex overflow-auto relative"
      >
        {/* Left Piano Keyboard Rail */}
        <div className="w-14 shrink-0 sticky left-0 z-20 bg-[#10141e] border-r border-[#242c3e]">
          {visiblePitches.map((p) => {
            const black = isBlackKey(p);
            const inScale = isPitchInScale(p, project.transport.key, project.transport.scale);
            const root = isRootPitch(p, project.transport.key);
            return (
              <div
                key={p}
                onMouseDown={() => audioEngine.previewNote(track, p, 108, 0.4, true)}
                style={{ height: ROW_H }}
                className={`px-1.5 flex items-center justify-between text-[9px] font-mono border-b border-[#1c2333] cursor-pointer active:bg-sky-500 active:text-black ${
                  black ? 'bg-[#0b0d13] text-slate-500' : 'bg-[#192030] text-slate-300'
                }`}
              >
                <span>{foldMode !== 'all' || p % 12 === 0 || root ? midiToNoteName(p) : ''}</span>
                {scaleHighlight && inScale && (
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${root ? 'bg-sky-400' : 'bg-emerald-500/60'}`}
                  />
                )}
              </div>
            );
          })}
        </div>

        {/* Interactive Note Canvas */}
        <div
          onMouseDown={handleCanvasMouseDown}
          onContextMenu={(e) => e.preventDefault()}
          className={`relative select-none ${toolMode === 'select' ? 'cursor-default' : 'cursor-crosshair'}`}
          style={{
            width: gridWidth,
            height: visiblePitches.length * ROW_H,
          }}
        >
          {/* Scale-Highlighted Rows */}
          {visiblePitches.map((p, idx) => {
            const inScale = isPitchInScale(p, project.transport.key, project.transport.scale);
            const root = isRootPitch(p, project.transport.key);
            const black = isBlackKey(p);
            let bg = black ? '#0c0f17' : '#111622';
            if (scaleHighlight) {
              if (root) bg = '#132537';
              else if (inScale) bg = '#131b29';
              else bg = '#0a0c12';
            }
            return (
              <div
                key={p}
                className="absolute left-0 right-0 border-b border-[#1b2232]"
                style={{ top: idx * ROW_H, height: ROW_H, backgroundColor: bg }}
              />
            );
          })}

          {/* Vertical Beat & Snap Grid Lines */}
          {Array.from({ length: Math.ceil(totalBeats / Math.max(0.25, snapBeats)) }).map((_, i) => {
            const b = i * Math.max(0.25, snapBeats);
            const isBar = Math.abs(b % project.transport.time_signature_num) < 0.001;
            const isBeat = Math.abs(b % 1) < 0.001;
            return (
              <div
                key={i}
                className="absolute top-0 bottom-0 pointer-events-none"
                style={{
                  left: b * pxPerBeat,
                  borderLeft: isBar
                    ? '1px solid rgba(100,116,139,0.5)'
                    : isBeat
                    ? '1px solid rgba(71,85,105,0.28)'
                    : '1px solid rgba(51,65,85,0.14)',
                }}
              />
            );
          })}

          {/* Ghost Notes from other MIDI/SF2 tracks */}
          {showGhostNotes &&
            ghostNotes.map((gn) => {
              const row = pitchToRow.get(gn.pitch);
              if (row === undefined) return null;
              return (
                <div
                  key={gn.id}
                  className="absolute rounded-sm pointer-events-none"
                  style={{
                    left: gn.start_beat * pxPerBeat,
                    top: row * ROW_H + 2,
                    width: Math.max(8, gn.duration_beat * pxPerBeat - 1),
                    height: ROW_H - 4,
                    backgroundColor: `${gn.color}24`,
                    border: `1px dashed ${gn.color}66`,
                  }}
                />
              );
            })}

          {/* MIDI Notes */}
          {notes.map((n) => {
            const row = pitchToRow.get(n.pitch);
            if (row === undefined) return null;
            const isSel = selectedNoteIds.has(n.id);
            return (
              <div
                key={n.id}
                onMouseDown={(e) => handleNoteMouseDown(e, n)}
                onMouseEnter={() => {
                  if (rightEraseRef.current.active) {
                    eraseNoteLive(n.id);
                  }
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                }}
                className={`absolute rounded-sm flex items-center justify-between px-1 text-[9px] font-mono text-black font-semibold select-none group cursor-grab active:cursor-grabbing ${
                  isSel
                    ? 'border-2 border-white shadow-[0_0_8px_rgba(255,255,255,0.65)] z-[5]'
                    : 'border border-white/40'
                }`}
                style={{
                  left: n.start_beat * pxPerBeat,
                  top: row * ROW_H + 1,
                  width: Math.max(10, n.duration_beat * pxPerBeat - 1),
                  height: ROW_H - 2,
                  backgroundColor: track.color,
                  opacity: isSel ? 1 : 0.45 + (n.velocity / 127) * 0.55,
                }}
                title={`${midiToNoteName(n.pitch)} | Vel ${n.velocity} | Drag to move · Shift+Click multi-select · ↑/↓ transpose · Right-click erase`}
              >
                <span className="truncate pointer-events-none">{n.lyric || midiToNoteName(n.pitch)}</span>
                <div
                  onMouseDown={(e) => handleNoteResize(e, n)}
                  className="w-2 h-full cursor-ew-resize bg-black/25 opacity-0 group-hover:opacity-100 rounded-r-sm"
                />
              </div>
            );
          })}

          {/* Rubber-band Marquee Selection Box */}
          {marquee && (
            <div
              className="absolute pointer-events-none z-20 border border-sky-400 bg-sky-400/15 rounded-sm"
              style={{
                left: Math.min(marquee.x1, marquee.x2),
                top: Math.min(marquee.y1, marquee.y2),
                width: Math.abs(marquee.x2 - marquee.x1),
                height: Math.abs(marquee.y2 - marquee.y1),
              }}
            />
          )}

          {/* Playhead */}
          {relPlayhead >= 0 && relPlayhead <= totalBeats && (
            <div
              className="absolute top-0 bottom-0 w-[2px] pointer-events-none z-10"
              style={{ left: relPlayhead * pxPerBeat, backgroundColor: 'var(--v-primary-yellow)' }}
            />
          )}
        </div>
      </div>

      {/* Bottom Velocity / MIDI CC Expression Lane */}
      <div className="h-[72px] virgo-panel border-t border-[var(--v-border)] flex shrink-0 overflow-hidden">
        <div className="w-14 shrink-0 border-r border-[#242c3e] flex flex-col items-center justify-center gap-1 px-1 py-1 bg-[#10141e]">
          <select
            value={bottomLane}
            onChange={(e) => setBottomLane(e.target.value as BottomLaneMode)}
            className="w-full text-[9px] font-mono bg-[#181f2e] text-slate-200 border border-[#2b354b] rounded px-0.5 py-0.5 outline-none"
            title={tr ? 'Alt MIDI şeridini seç: Şiddet, CC64 Sustain, CC11 İfade, CC1 Modülasyon' : 'Select bottom MIDI lane: Velocity, CC64 Sustain, CC11 Expression, CC1 Mod'}
          >
            <option value="velocity">{tr ? 'Şiddet' : 'Vel'}</option>
            <option value="cc64">CC64</option>
            <option value="cc11">CC11</option>
            <option value="cc1">CC1</option>
          </select>
          {bottomLane !== 'velocity' && (
            <button
              onClick={clearCurrentCcLane}
              className="text-[8px] px-1 py-0.5 rounded text-slate-400 hover:text-rose-300 hover:bg-rose-500/10 transition-colors"
              title={`Clear ${activeCcMeta?.label}`}
            >
              {tr ? 'Sil' : 'Clear'}
            </button>
          )}
        </div>

        <div
          ref={laneScrollRef}
          onScroll={(e) => {
            if (scrollRef.current && Math.abs(scrollRef.current.scrollLeft - e.currentTarget.scrollLeft) > 2) {
              scrollRef.current.scrollLeft = e.currentTarget.scrollLeft;
            }
          }}
          className="flex-1 relative overflow-x-auto overflow-y-hidden"
        >
          {bottomLane === 'velocity' ? (
            <div className="relative h-full" style={{ width: gridWidth }}>
              {notes.map((n) => {
                const isSel = selectedNoteIds.has(n.id);
                return (
                  <div
                    key={n.id}
                    onMouseDown={(e) => {
                      const parentRect = e.currentTarget.parentElement!.getBoundingClientRect();
                      const applyVel = (clientY: number) => {
                        const pct = Math.max(0.08, Math.min(1, 1 - (clientY - parentRect.top) / parentRect.height));
                        updateVelocity(n.id, Math.round(pct * 127));
                      };
                      applyVel(e.clientY);
                    }}
                    className="absolute bottom-0 w-2.5 cursor-ns-resize flex items-end justify-center group"
                    style={{ left: n.start_beat * pxPerBeat, height: '100%' }}
                    title={`Velocity: ${n.velocity} (click to adjust)`}
                  >
                    <div
                      className={`w-1.5 rounded-t transition-all group-hover:bg-white ${isSel ? 'ring-1 ring-white' : ''}`}
                      style={{
                        height: `${Math.max(10, (n.velocity / 127) * 92)}%`,
                        backgroundColor: isSel ? '#facc15' : track.color,
                      }}
                    />
                  </div>
                );
              })}
            </div>
          ) : (
            <div
              onMouseDown={handleCcLaneMouseDown}
              onContextMenu={(e) => e.preventDefault()}
              className="relative h-full cursor-crosshair select-none"
              style={{ width: gridWidth }}
              title={`${activeCcMeta?.label} — Click & drag to draw · Right-click a point to delete`}
            >
              {/* Midline guide */}
              <div className="absolute left-0 right-0 top-1/2 border-t border-dashed border-slate-700/60 pointer-events-none" />
              <div className="absolute left-2 top-1 text-[9px] font-mono text-slate-500 pointer-events-none">
                {activeCcMeta?.label} {bottomLane === 'cc64' ? '(On/Off Pedal)' : '(0–127)'}
              </div>

              {/* SVG CC Curve / Sustain Blocks */}
              <svg className="absolute inset-0 w-full h-full pointer-events-none" width={gridWidth} height={72}>
                {activeCcEvents.length > 0 && (() => {
                  const h = 64;
                  const topPad = 4;
                  const pts = activeCcEvents.map((ev) => ({
                    x: ev.beat * pxPerBeat,
                    y: topPad + (1 - ev.value / 127) * h,
                    ev,
                  }));
                  if (bottomLane === 'cc64') {
                    // Stepped sustain pedal blocks
                    let d = `M ${pts[0].x} ${topPad + h} L ${pts[0].x} ${pts[0].y}`;
                    for (let i = 1; i < pts.length; i++) {
                      d += ` L ${pts[i].x} ${pts[i - 1].y} L ${pts[i].x} ${pts[i].y}`;
                    }
                    const last = pts[pts.length - 1];
                    const tailX = Math.max(last.x + pxPerBeat * 2, gridWidth);
                    d += ` L ${tailX} ${last.y} L ${tailX} ${topPad + h} Z`;
                    return (
                      <path
                        d={d}
                        fill={`${activeCcMeta!.color}2e`}
                        stroke={activeCcMeta!.color}
                        strokeWidth={1.6}
                      />
                    );
                  }
                  const poly = pts.map((p) => `${p.x},${p.y}`).join(' ');
                  const area = `${pts[0].x},${topPad + h} ${poly} ${pts[pts.length - 1].x},${topPad + h}`;
                  return (
                    <>
                      <polygon points={area} fill={`${activeCcMeta!.color}22`} />
                      <polyline
                        points={poly}
                        fill="none"
                        stroke={activeCcMeta!.color}
                        strokeWidth={1.75}
                      />
                    </>
                  );
                })()}
              </svg>

              {/* Interactive CC Point Dots */}
              {activeCcEvents.map((ev) => {
                const topPx = 4 + (1 - ev.value / 127) * 64;
                return (
                  <div
                    key={ev.id}
                    onMouseDown={(e) => {
                      if (e.button === 2) {
                        e.stopPropagation();
                        e.preventDefault();
                        deleteCcPoint(ev.id);
                      }
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      deleteCcPoint(ev.id);
                    }}
                    className="absolute w-2.5 h-2.5 -ml-1.25 -mt-1.25 rounded-full border border-white cursor-pointer hover:scale-125 transition-transform"
                    style={{
                      left: ev.beat * pxPerBeat,
                      top: topPx,
                      backgroundColor: activeCcMeta!.color,
                    }}
                    title={`${activeCcMeta?.short}: ${ev.value} @ beat ${ev.beat.toFixed(2)} (Right-click to delete)`}
                  />
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
