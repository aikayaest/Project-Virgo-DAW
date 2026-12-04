import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Sparkles, Trash2, Wand2 } from 'lucide-react';
import { useDawStore } from '../store/useDawStore';
import { audioEngine } from '../audio/AudioEngine';
import { isBlackKey, isPitchInScale, isRootPitch, midiToNoteName } from '../audio/musicTheory';
import { MidiNote } from '../types/daw';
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
    currentBeat,
    commitProject,
    generateChords,
    humanizeMidi,
  } = useDawStore();
  const { lang } = useI18n();
  const tr = lang === 'tr';

  const [snapBeats, setSnapBeats] = useState(0.25);
  const [scaleHighlight, setScaleHighlight] = useState(true);
  const [pxPerBeat, setPxPerBeat] = useState(56);
  const [chordVoicing, setChordVoicing] = useState<'block' | 'arpeggio' | 'strum' | 'pulse'>('block');
  const [chordProg, setChordProg] = useState('vi,IV,I,V');
  const scrollRef = useRef<HTMLDivElement | null>(null);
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

  if (!project || !track) {
    return (
      <div className="p-6 text-xs text-slate-400">
        {tr
          ? 'Piano Roll ekranını açmak için bir MIDI / SoundFont kanalı seçin veya ekleyin.'
          : 'Select or add a MIDI / SoundFont track to open the Piano Roll.'}
      </div>
    );
  }

  const pitches = Array.from({ length: PITCH_MAX - PITCH_MIN + 1 }, (_, i) => PITCH_MAX - i);
  const beatsPerBar = Math.max(1, project.transport.time_signature_num || 4);
  const minViewportBeats =
    Math.ceil(Math.max(0, viewportWidth - 56 + 64) / Math.max(16, pxPerBeat) / beatsPerBar) * beatsPerBar;
  const totalBeats = Math.max(16, clip ? clip.duration_beats : 16, minViewportBeats);
  const gridWidth = totalBeats * pxPerBeat;

  const snap = (b: number) => Math.max(0, Math.round(b / snapBeats) * snapBeats);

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
    commitProject(next, summary);
  };

  const handleGridClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const beat = snap((e.clientX - rect.left) / pxPerBeat);
    const row = Math.floor((e.clientY - rect.top) / ROW_H);
    const pitch = PITCH_MAX - row;
    if (pitch < PITCH_MIN || pitch > PITCH_MAX) return;

    audioEngine.previewNote(track, pitch, 102, Math.max(0.25, snapBeats * (60 / project.transport.bpm)));
    const newNote: MidiNote = {
      id: `note_${Math.random().toString(16).slice(2, 10)}`,
      pitch,
      start_beat: beat,
      duration_beat: Math.max(0.25, snapBeats),
      velocity: 100,
    };
    ensureClipAndMutate((notes) => [...notes, newNote], `Added note ${midiToNoteName(pitch)}`);
  };

  const deleteNote = (noteId: string) => {
    ensureClipAndMutate((notes) => notes.filter((n) => n.id !== noteId), 'Deleted MIDI note');
  };

  const handleNoteResize = (e: React.MouseEvent, note: MidiNote) => {
    e.stopPropagation();
    const startX = e.clientX;
    const origDur = note.duration_beat;
    const onMove = (me: MouseEvent) => {
      const dBeats = (me.clientX - startX) / pxPerBeat;
      const newDur = Math.max(snapBeats, snap(origDur + dBeats));
      const latest = useDawStore.getState().project;
      if (!latest) return;
      const next = structuredClone(latest);
      const trk = next.tracks.find((t) => t.id === track.id);
      const cl = trk?.clips.find((c) => c.id === clip?.id);
      const target = cl?.notes.find((n) => n.id === note.id);
      if (target) {
        target.duration_beat = newDur;
        useDawStore.setState({ project: next });
      }
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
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
          onClick={handleGridClick}
          className="relative cursor-crosshair"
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

          {/* MIDI Notes */}
          {notes.map((n) => {
            const row = PITCH_MAX - n.pitch;
            if (row < 0 || row >= pitches.length) return null;
            return (
              <div
                key={n.id}
                onClick={(e) => e.stopPropagation()}
                onContextMenu={(e) => {
                  e.preventDefault();
                  deleteNote(n.id);
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  deleteNote(n.id);
                }}
                className="absolute rounded-sm border border-white/40 flex items-center justify-between px-1 text-[9px] font-mono text-black font-semibold select-none group"
                style={{
                  left: n.start_beat * pxPerBeat,
                  top: row * ROW_H + 1,
                  width: Math.max(10, n.duration_beat * pxPerBeat - 1),
                  height: ROW_H - 2,
                  backgroundColor: track.color,
                  opacity: 0.45 + (n.velocity / 127) * 0.55,
                }}
                title={`${midiToNoteName(n.pitch)} | Vel ${n.velocity} | Double-click or Right-click to delete`}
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
