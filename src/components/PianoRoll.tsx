import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Eye, Link2, Sparkles, Trash2, Unlink, Wand2 } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useDawStore } from '../store/useDawStore';
import { usePlaybackStore } from '../store/usePlaybackStore';
import { audioEngine } from '../audio/AudioEngine';
import { isBlackKey, isPitchInScale, isRootPitch, midiToNoteName } from '../audio/musicTheory';
import { MidiNote, ProjectState } from '../types/daw';
import { HelpTip } from './HelpTip';
import { useI18n } from '../data/i18n';

const PITCH_MAX = 84; // C6
const PITCH_MIN = 36; // C2
const ROW_H = 16;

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

export const PianoRoll: React.FC = () => {
  const {
    project,
    selectedTrackId,
    selectedClipId,
    commitProject,
    generateChords,
    humanizeMidi,
  } = useDawStore(
    useShallow((s) => ({
      project: s.project,
      selectedTrackId: s.selectedTrackId,
      selectedClipId: s.selectedClipId,
      commitProject: s.commitProject,
      generateChords: s.generateChords,
      humanizeMidi: s.humanizeMidi,
    }))
  );
  const currentBeat = usePlaybackStore((s) => s.currentBeat);
  const { lang } = useI18n();
  const tr = lang === 'tr';

  const [snapBeats, setSnapBeats] = useState(0.25);
  const [scaleHighlight, setScaleHighlight] = useState(true);
  const [showGhostNotes, setShowGhostNotes] = useState(true);
  const [lastNoteDuration, setLastNoteDuration] = useState(1);
  const [pxPerBeat, setPxPerBeat] = useState(56);
  const [chordVoicing, setChordVoicing] = useState<'block' | 'arpeggio' | 'strum' | 'pulse'>('block');
  const [chordProg, setChordProg] = useState('vi,IV,I,V');
  const scrollRef = useRef<HTMLDivElement | null>(null);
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
    return track.clips.find((c) => c.id === selectedClipId && c.type === 'midi') || track.clips.find((c) => c.type === 'midi') || null;
  }, [track, selectedClipId]);

  const beatsPerBar = Math.max(1, project?.transport.time_signature_num || 4);
  const minViewportBeats =
    Math.ceil(Math.max(0, viewportWidth - 56 + 64) / Math.max(16, pxPerBeat) / beatsPerBar) * beatsPerBar;
  const totalBeats = Math.max(16, clip ? clip.duration_beats : 16, minViewportBeats);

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

  if (!project || !track) {
    return (
      <div className="p-6 text-xs text-[var(--v-muted)]">
        {tr
          ? 'Piano Roll ekranını açmak için bir MIDI / SoundFont kanalı seçin veya ekleyin.'
          : 'Select or add a MIDI / SoundFont track to open the Piano Roll.'}
      </div>
    );
  }

  const pitches = Array.from({ length: PITCH_MAX - PITCH_MIN + 1 }, (_, i) => PITCH_MAX - i);
  const gridWidth = totalBeats * pxPerBeat;

  const snap = (b: number) => Math.max(0, Math.round(b / snapBeats) * snapBeats);

  const syncLinkedPatternClips = (proj: ProjectState, sourceClipId: string, patternId: string | null | undefined, updatedNotes: MidiNote[]) => {
    if (!patternId) return;
    for (const t of proj.tracks) {
      for (const c of t.clips) {
        if (c.id !== sourceClipId && c.pattern_id === patternId && c.type === 'midi') {
          c.notes = updatedNotes.map((n) => ({
            ...n,
            id: `note_${Math.random().toString(16).slice(2, 10)}`,
          }));
        }
      }
    }
  };

  const ensureClipAndMutate = (fn: (notes: MidiNote[]) => MidiNote[], summary: string) => {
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
    targetClip.notes = fn(targetClip.notes);
    syncLinkedPatternClips(next, targetClip.id, targetClip.pattern_id, targetClip.notes);
    commitProject(next, summary);
  };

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
    syncLinkedPatternClips(next, cl.id, cl.pattern_id, cl.notes);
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
        const latest = useDawStore.getState().project;
        if (latest) {
          commitProject(latest, count === 1 ? 'Deleted MIDI note' : `Erased ${count} MIDI notes`);
        }
      }
    };
    window.addEventListener('mouseup', onUp);
  };

  const handleCanvasMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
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

    // Left-click drops a note at the last-used note length
    if (e.button !== 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const beat = snap((e.clientX - rect.left) / pxPerBeat);
    const row = Math.floor((e.clientY - rect.top) / ROW_H);
    const pitch = PITCH_MAX - row;
    if (pitch < PITCH_MIN || pitch > PITCH_MAX) return;

    const noteDur = Math.max(snapBeats >= 0.0625 ? snapBeats : 0.25, lastNoteDuration);
    audioEngine.previewNote(track, pitch, 102, Math.max(0.2, Math.min(1.5, noteDur * (60 / project.transport.bpm))));
    const newNote: MidiNote = {
      id: `note_${Math.random().toString(16).slice(2, 10)}`,
      pitch,
      start_beat: beat,
      duration_beat: noteDur,
      velocity: 100,
    };
    ensureClipAndMutate((notes) => [...notes, newNote], `Added note ${midiToNoteName(pitch)}`);
  };

  const handleNoteMouseDown = (e: React.MouseEvent, note: MidiNote) => {
    e.stopPropagation();
    // Middle-click pan passes through
    if (e.button === 1) return;
    // Right-click (or right-click drag) erases immediately
    if (e.button === 2) {
      e.preventDefault();
      startRightErase(note.id);
      return;
    }
    if (e.button !== 0) return;

    // Remember this note's duration as the active brush length (FL Studio behavior)
    setLastNoteDuration(note.duration_beat);
    audioEngine.previewNote(
      track,
      note.pitch,
      note.velocity,
      Math.max(0.18, Math.min(0.8, note.duration_beat * (60 / project.transport.bpm)))
    );

    // Drag to move note in pitch & time
    const startX = e.clientX;
    const startY = e.clientY;
    const origStart = note.start_beat;
    const origPitch = note.pitch;
    let moved = false;
    let lastPreviewPitch = origPitch;

    const onMove = (me: MouseEvent) => {
      const dx = me.clientX - startX;
      const dy = me.clientY - startY;
      if (!moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
      moved = true;
      const newStart = Math.max(0, snap(origStart + dx / pxPerBeat));
      const dRows = Math.round(dy / ROW_H);
      const newPitch = Math.max(PITCH_MIN, Math.min(PITCH_MAX, origPitch - dRows));
      if (newPitch !== lastPreviewPitch) {
        lastPreviewPitch = newPitch;
        audioEngine.previewNote(track, newPitch, note.velocity, 0.22);
      }
      const latest = useDawStore.getState().project;
      if (!latest) return;
      const next = structuredClone(latest);
      const trk = next.tracks.find((t) => t.id === track.id);
      const cl = trk?.clips.find((c) => c.id === clip?.id);
      const target = cl?.notes.find((n) => n.id === note.id);
      if (target && cl) {
        target.start_beat = newStart;
        target.pitch = newPitch;
        syncLinkedPatternClips(next, cl.id, cl.pattern_id, cl.notes);
        useDawStore.setState({ project: next });
      }
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (moved) {
        const latest = useDawStore.getState().project;
        if (latest) commitProject(latest, `Moved note ${midiToNoteName(lastPreviewPitch)}`);
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleNoteResize = (e: React.MouseEvent, note: MidiNote) => {
    e.stopPropagation();
    const startX = e.clientX;
    const origDur = note.duration_beat;
    let finalDur = origDur;
    const onMove = (me: MouseEvent) => {
      const dBeats = (me.clientX - startX) / pxPerBeat;
      const newDur = Math.max(snapBeats >= 0.0625 ? snapBeats : 0.125, snap(origDur + dBeats));
      finalDur = newDur;
      const latest = useDawStore.getState().project;
      if (!latest) return;
      const next = structuredClone(latest);
      const trk = next.tracks.find((t) => t.id === track.id);
      const cl = trk?.clips.find((c) => c.id === clip?.id);
      const target = cl?.notes.find((n) => n.id === note.id);
      if (target && cl) {
        target.duration_beat = newDur;
        syncLinkedPatternClips(next, cl.id, cl.pattern_id, cl.notes);
        useDawStore.setState({ project: next });
      }
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      setLastNoteDuration(finalDur);
      const latest = useDawStore.getState().project;
      if (latest) commitProject(latest, 'Resized MIDI note');
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const updateVelocity = (noteId: string, vel: number) => {
    ensureClipAndMutate(
      (notes) => notes.map((n) => (n.id === noteId ? { ...n, velocity: Math.max(10, Math.min(127, vel)) } : n)),
      'Adjusted note velocity'
    );
  };

  const notes = clip?.notes || [];
  const relPlayhead = currentBeat - (clip?.start_beat || 0);

  return (
    <div className="flex flex-col h-full virgo-bg">
      {/* Piano Roll Toolbar */}
      <div className="min-h-9 py-1 virgo-panel border-b border-[var(--v-border)] px-3 flex flex-wrap items-center justify-between gap-2 shrink-0 text-xs">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-[var(--v-primary-green)]">{track.name}</span>
          <span className="text-slate-500">|</span>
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

          <button
            onClick={() => setScaleHighlight((v) => !v)}
            className={`studio-btn ${scaleHighlight ? 'studio-btn-active' : ''}`}
          >
            {tr ? 'Gam Rehberi' : 'Scale Guide'} ({project.transport.key} {project.transport.scale})
          </button>

          <button
            onClick={() => setShowGhostNotes((v) => !v)}
            className={`studio-btn ${showGhostNotes ? 'studio-btn-active' : ''}`}
            title={tr ? 'Diğer MIDI kanallarındaki hayalet notaları arka planda göster' : 'Show dimmed Ghost Notes from other MIDI tracks in the background'}
          >
            <Eye className="w-3.5 h-3.5" /> {tr ? 'Hayalet' : 'Ghost'}
          </button>

          <span
            className="px-1.5 py-0.5 rounded bg-[var(--v-surface)] border border-[var(--v-border)] text-[10px] font-mono text-slate-300"
            title={tr ? 'Son kullanılan nota uzunluğu (tıklayınca bu uzunlukta çizer)' : 'Active brush note length (matches last clicked/resized note)'}
          >
            {tr ? 'Boy:' : 'Len:'} {Number(lastNoteDuration.toFixed(2))}b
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

          <button
            onClick={() =>
              ensureClipAndMutate(
                (notes) =>
                  notes.map((n) => ({
                    ...n,
                    start_beat: Math.max(0, Math.round(n.start_beat / Math.max(0.0625, snapBeats)) * Math.max(0.0625, snapBeats)),
                  })),
                `Quantized MIDI notes to ${snapBeats} beat grid`
              )
            }
            className="studio-btn text-emerald-300 border-emerald-500/30"
            title={tr ? 'Tüm notaları seçili ızgaraya (Snap) tam oturt' : 'Quantize all notes cleanly onto the active Snap grid'}
          >
            {tr ? 'Hizala (Quantize)' : 'Quantize'}
          </button>

          <button
            onClick={() => humanizeMidi(track.id, clip?.id)}
            className="studio-btn text-amber-300 border-amber-500/30"
            title={tr ? 'Notalara doğal zamanlama ve şiddet varyasyonu ekle' : 'Add natural micro-timing & velocity variation'}
          >
            <Sparkles className="w-3.5 h-3.5" /> {tr ? 'Doğallaştır' : 'Humanize'}
          </button>
          <HelpTip topicId="humanize-and-chords" />
        </div>

        {/* Quick Chord / Arpeggio Builder */}
        <div className="flex items-center gap-1.5">
          <input
            value={chordProg}
            onChange={(e) => setChordProg(e.target.value)}
            className="studio-input w-28 font-mono text-[11px]"
            placeholder="vi,IV,I,V"
            title={tr ? 'Virgülle ayrılmış Roma rakamları veya akor adları' : 'Roman numerals or chord names separated by commas'}
          />
          <select
            value={chordVoicing}
            onChange={(e) => setChordVoicing(e.target.value as any)}
            className="studio-input py-0.5 text-[11px]"
          >
            <option value="block">{tr ? 'Blok Akorlar' : 'Block Chords'}</option>
            <option value="arpeggio">{tr ? 'Arpej' : 'Arpeggio'}</option>
            <option value="strum">{tr ? 'Gitar Taraması' : 'Guitar Strum'}</option>
            <option value="pulse">{tr ? 'Synth Nabız' : 'Synth Pulse'}</option>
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
          >
            <Wand2 className="w-3.5 h-3.5" /> {tr ? 'Akor Ekle' : 'Insert Chords'}
          </button>
          <button
            onClick={() => ensureClipAndMutate(() => [], 'Cleared MIDI clip')}
            className="studio-btn hover:text-rose-400"
            title={tr ? 'Klipteki tüm notaları temizle' : 'Clear all notes in clip'}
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
      <div ref={scrollRef} className="flex-1 flex overflow-auto relative">
        {/* Left Piano Keyboard Rail */}
        <div className="w-14 shrink-0 sticky left-0 z-20 bg-[#10141e] border-r border-[#242c3e]">
          {pitches.map((p) => {
            const black = isBlackKey(p);
            const inScale = isPitchInScale(p, project.transport.key, project.transport.scale);
            const root = isRootPitch(p, project.transport.key);
            return (
              <div
                key={p}
                onMouseDown={() => audioEngine.previewNote(track, p, 108, 0.4)}
                style={{ height: ROW_H }}
                className={`px-1.5 flex items-center justify-between text-[9px] font-mono border-b border-[#1c2333] cursor-pointer active:bg-sky-500 active:text-black ${
                  black ? 'bg-[#0b0d13] text-slate-500' : 'bg-[#192030] text-slate-300'
                }`}
              >
                <span>{p % 12 === 0 || root ? midiToNoteName(p) : ''}</span>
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
          className="relative cursor-crosshair select-none"
          style={{
            width: gridWidth,
            height: pitches.length * ROW_H,
          }}
        >
          {/* Scale-Highlighted Rows */}
          {pitches.map((p, idx) => {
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
              const row = PITCH_MAX - gn.pitch;
              if (row < 0 || row >= pitches.length) return null;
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
            const row = PITCH_MAX - n.pitch;
            if (row < 0 || row >= pitches.length) return null;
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
                className="absolute rounded-sm border border-white/40 flex items-center justify-between px-1 text-[9px] font-mono text-black font-semibold select-none group cursor-grab active:cursor-grabbing"
                style={{
                  left: n.start_beat * pxPerBeat,
                  top: row * ROW_H + 1,
                  width: Math.max(10, n.duration_beat * pxPerBeat - 1),
                  height: ROW_H - 2,
                  backgroundColor: track.color,
                  opacity: 0.45 + (n.velocity / 127) * 0.55,
                }}
                title={`${midiToNoteName(n.pitch)} | Vel ${n.velocity} | Drag to move · Right-click or Right-drag to erase`}
              >
                <span className="truncate pointer-events-none">{n.lyric || midiToNoteName(n.pitch)}</span>
                <div
                  onMouseDown={(e) => handleNoteResize(e, n)}
                  className="w-2 h-full cursor-ew-resize bg-black/25 opacity-0 group-hover:opacity-100 rounded-r-sm"
                />
              </div>
            );
          })}

          {/* Playhead */}
          {relPlayhead >= 0 && relPlayhead <= totalBeats && (
            <div
              className="absolute top-0 bottom-0 w-[2px] pointer-events-none z-10"
              style={{ left: relPlayhead * pxPerBeat, backgroundColor: 'var(--v-primary-yellow)' }}
            />
          )}
        </div>
      </div>

      {/* Bottom Velocity Lane */}
      <div className="h-14 virgo-panel border-t border-[var(--v-border)] flex shrink-0 overflow-hidden">
        <div className="w-14 shrink-0 border-r border-[#242c3e] flex items-center justify-center text-[9px] font-mono text-slate-500 uppercase">
          {tr ? 'Şiddet' : 'Velocity'}
        </div>
        <div className="flex-1 relative overflow-x-auto">
          <div className="relative h-full" style={{ width: gridWidth }}>
            {notes.map((n) => (
              <div
                key={n.id}
                onClick={(e) => {
                  const rect = e.currentTarget.parentElement!.getBoundingClientRect();
                  const pct = 1 - (e.clientY - rect.top) / rect.height;
                  updateVelocity(n.id, Math.round(pct * 127));
                }}
                className="absolute bottom-0 w-2.5 cursor-ns-resize flex items-end justify-center group"
                style={{ left: n.start_beat * pxPerBeat, height: '100%' }}
                title={`Velocity: ${n.velocity} (click to adjust)`}
              >
                <div
                  className="w-1.5 rounded-t transition-all group-hover:bg-white"
                  style={{
                    height: `${Math.max(10, (n.velocity / 127) * 92)}%`,
                    backgroundColor: track.color,
                  }}
                />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
