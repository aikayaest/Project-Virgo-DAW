import React, { useEffect, useMemo, useRef, useState } from 'react';
import { isBlackKey, isPitchInScale, isRootPitch, midiToNoteName } from '../audio/musicTheory';

export interface VocalNote {
  id: string;
  pitch: number;
  start_beat: number;
  duration_beat: number;
  velocity: number;
  lyric: string;
}

interface VocalNoteCanvasProps {
  notes: VocalNote[];
  onChangeNotes: (next: VocalNote[]) => void;
  bpm: number;
  songKey: string;
  scale: string;
  snapBeats: number;
  pxPerBeat: number;
  vibratoDepthCents: number;
  vibratoRateHz: number;
  playheadBeat: number;
  onPreviewPitch: (pitch: number) => void;
}

const MIN_MIDI = 48; // C3
const MAX_MIDI = 84; // C6
const ROW_H = 24;
const TOTAL_BARS = 16;

export const VocalNoteCanvas: React.FC<VocalNoteCanvasProps> = ({
  notes,
  onChangeNotes,
  bpm,
  songKey,
  scale,
  snapBeats,
  pxPerBeat,
  vibratoDepthCents,
  vibratoRateHz,
  playheadBeat,
  onPreviewPitch,
}) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const velScrollRef = useRef<HTMLDivElement | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editingLyricDraft, setEditingLyricDraft] = useState('');

  const pitches = useMemo(() => {
    const arr: number[] = [];
    for (let p = MAX_MIDI; p >= MIN_MIDI; p--) arr.push(p);
    return arr;
  }, []);

  const pitchToRow = useMemo(() => {
    const m = new Map<number, number>();
    pitches.forEach((p, idx) => m.set(p, idx));
    return m;
  }, [pitches]);

  const totalBeats = Math.max(
    TOTAL_BARS * 4,
    Math.ceil(notes.reduce((acc, n) => Math.max(acc, n.start_beat + n.duration_beat), 16) / 4) * 4 + 8
  );
  const gridWidth = totalBeats * pxPerBeat;
  const gridHeight = pitches.length * ROW_H;

  // Scroll initially to singing middle range (around C4–C5)
  useEffect(() => {
    if (scrollRef.current) {
      const c5Row = pitchToRow.get(72) ?? 12;
      scrollRef.current.scrollTop = Math.max(0, c5Row * ROW_H - 96);
    }
  }, []);

  const snap = (b: number) => {
    if (snapBeats <= 0) return Math.max(0, Number(b.toFixed(3)));
    return Math.max(0, Math.round(b / snapBeats) * snapBeats);
  };

  // Keyboard delete selected notes
  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (editingNoteId) return;
    if ((e.key === 'Delete' || e.key === 'Backspace') && selectedIds.size > 0) {
      e.preventDefault();
      onChangeNotes(notes.filter((n) => !selectedIds.has(n.id)));
      setSelectedIds(new Set());
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      setSelectedIds(new Set(notes.map((n) => n.id)));
    }
  };

  const commitInlineLyric = (advanceNext: boolean) => {
    if (!editingNoteId) return;
    const clean = editingLyricDraft.trim() || 'la';
    const sorted = [...notes].sort((a, b) => a.start_beat - b.start_beat || b.pitch - a.pitch);
    const curIdx = sorted.findIndex((n) => n.id === editingNoteId);
    const updated = notes.map((n) => (n.id === editingNoteId ? { ...n, lyric: clean } : n));
    onChangeNotes(updated);
    if (advanceNext && curIdx >= 0 && curIdx + 1 < sorted.length) {
      const nxt = sorted[curIdx + 1];
      setEditingNoteId(nxt.id);
      setEditingLyricDraft(nxt.lyric);
      setSelectedIds(new Set([nxt.id]));
    } else {
      setEditingNoteId(null);
    }
  };

  const handleCanvasMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (editingNoteId) {
      commitInlineLyric(false);
    }
    if (e.button !== 0 || e.target !== e.currentTarget) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const beat = snap((e.clientX - rect.left) / pxPerBeat);
    const row = Math.floor((e.clientY - rect.top) / ROW_H);
    const pitch = pitches[row];
    if (pitch === undefined) return;

    const newNote: VocalNote = {
      id: `vnote_${Math.random().toString(16).slice(2, 10)}`,
      pitch,
      start_beat: beat,
      duration_beat: Math.max(0.5, snapBeats || 0.5),
      velocity: 104,
      lyric: 'la',
    };
    onPreviewPitch(pitch);
    onChangeNotes([...notes, newNote]);
    setSelectedIds(new Set([newNote.id]));
  };

  const handleNoteMouseDown = (e: React.MouseEvent, note: VocalNote, mode: 'move' | 'resize') => {
    e.stopPropagation();
    if (e.button === 2) {
      e.preventDefault();
      onChangeNotes(notes.filter((n) => n.id !== note.id));
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(note.id);
        return next;
      });
      return;
    }
    if (e.button !== 0) return;

    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      e.preventDefault();
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(note.id)) next.delete(note.id);
        else next.add(note.id);
        return next;
      });
      return;
    }

    const activeGroup = selectedIds.has(note.id) ? new Set(selectedIds) : new Set([note.id]);
    if (!selectedIds.has(note.id)) setSelectedIds(activeGroup);
    onPreviewPitch(note.pitch);

    const startX = e.clientX;
    const startY = e.clientY;
    const origNotes = notes.map((n) => ({ ...n }));
    const origMap = new Map(origNotes.map((n) => [n.id, n]));
    let lastPreviewPitch = note.pitch;
    let moved = false;

    const onMove = (me: MouseEvent) => {
      const dx = me.clientX - startX;
      const dy = me.clientY - startY;
      if (!moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
      if (!moved) {
        moved = true;
        document.body.classList.add('virgo-dragging');
      }
      const dBeats = (dx / pxPerBeat);
      const dSemi = -Math.round(dy / ROW_H);

      if (mode === 'resize') {
        const nextDur = Math.max(0.25, snap((origMap.get(note.id)?.duration_beat ?? 1) + dBeats));
        onChangeNotes(
          origNotes.map((n) => (n.id === note.id ? { ...n, duration_beat: nextDur } : n))
        );
      } else {
        const anchorOrig = origMap.get(note.id)!;
        const snappedAnchorStart = snap(anchorOrig.start_beat + dBeats);
        const deltaBeat = snappedAnchorStart - anchorOrig.start_beat;
        const nextAnchorPitch = Math.max(MIN_MIDI, Math.min(MAX_MIDI, anchorOrig.pitch + dSemi));
        if (nextAnchorPitch !== lastPreviewPitch) {
          lastPreviewPitch = nextAnchorPitch;
          onPreviewPitch(nextAnchorPitch);
        }
        onChangeNotes(
          origNotes.map((n) => {
            if (!activeGroup.has(n.id)) return n;
            return {
              ...n,
              start_beat: Math.max(0, Number((n.start_beat + deltaBeat).toFixed(4))),
              pitch: Math.max(MIN_MIDI, Math.min(MAX_MIDI, n.pitch + dSemi)),
            };
          })
        );
      }
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.classList.remove('virgo-dragging');
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Synthesize smooth pitch + vibrato SVG curve connecting notes (Synthesizer V look!)
  const pitchCurvePath = useMemo(() => {
    if (notes.length === 0) return '';
    const sorted = [...notes].sort((a, b) => a.start_beat - b.start_beat);
    const pts: Array<[number, number]> = [];
    const beatsPerSec = bpm / 60;
    const vibAmpPx = (vibratoDepthCents / 100) * ROW_H * 0.85;

    for (let i = 0; i < sorted.length; i++) {
      const n = sorted[i];
      const row = pitchToRow.get(n.pitch);
      if (row === undefined) continue;
      const baseY = row * ROW_H + ROW_H * 0.5;
      const startX = n.start_beat * pxPerBeat;
      const endX = (n.start_beat + n.duration_beat) * pxPerBeat;
      const steps = Math.max(6, Math.min(36, Math.round(n.duration_beat * 12)));
      for (let s = 0; s <= steps; s++) {
        const frac = s / steps;
        const x = startX + frac * (endX - startX);
        const sec = (n.duration_beat * frac) / beatsPerSec;
        // Vibrato blooms smoothly after first 35% of note duration
        const env = Math.max(0, (frac - 0.32) / 0.68);
        const vib = Math.sin(sec * vibratoRateHz * Math.PI * 2) * vibAmpPx * env;
        pts.push([x, baseY - vib]);
      }
    }
    if (pts.length < 2) return '';
    return pts.map(([x, y], idx) => `${idx === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
  }, [notes, pitchToRow, pxPerBeat, bpm, vibratoDepthCents, vibratoRateHz]);

  return (
    <div
      tabIndex={0}
      onKeyDown={handleKeyDown}
      className="flex-1 flex flex-col min-h-0 overflow-hidden outline-none select-none"
    >
      {/* Main Piano-Roll Syllable Grid */}
      <div
        ref={scrollRef}
        onScroll={(e) => {
          if (velScrollRef.current) velScrollRef.current.scrollLeft = e.currentTarget.scrollLeft;
        }}
        className="flex-1 flex overflow-auto relative virgo-bg"
      >
        {/* Left Sticky Piano Keys */}
        <div className="w-16 shrink-0 sticky left-0 z-30 border-r border-[var(--v-border)]" style={{ backgroundColor: 'var(--v-panel)' }}>
          {/* Corner Ruler Spacer */}
          <div
            className="h-7 sticky top-0 z-40 border-b border-[var(--v-border)] px-2 flex items-center text-[9px] font-mono uppercase text-pink-300"
            style={{ backgroundColor: 'var(--v-panel)' }}
          >
            Pitch
          </div>
          {pitches.map((p) => {
            const black = isBlackKey(p);
            const inScale = isPitchInScale(p, songKey, scale);
            const root = isRootPitch(p, songKey);
            return (
              <button
                key={p}
                type="button"
                onMouseDown={() => onPreviewPitch(p)}
                style={{ height: ROW_H }}
                className={`w-full px-2 flex items-center justify-between text-[9.5px] font-mono border-b border-white/[0.06] transition-colors active:bg-pink-500 active:text-black ${
                  black ? 'bg-[#0c0f18] text-slate-500' : 'bg-[#171d2c] text-slate-200'
                }`}
              >
                <span className={root ? 'text-[var(--v-primary-yellow)] font-bold' : ''}>
                  {p % 12 === 0 || root ? midiToNoteName(p) : ''}
                </span>
                {inScale && (
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      root ? 'bg-[var(--v-primary-yellow)]' : 'bg-pink-400/55'
                    }`}
                  />
                )}
              </button>
            );
          })}
        </div>

        {/* Right Scrollable Vocal Note Canvas */}
        <div className="relative flex-1 flex flex-col" style={{ minWidth: gridWidth }}>
          {/* Sticky Bar Ruler */}
          <div
            className="h-7 sticky top-0 z-20 border-b border-[var(--v-border)] flex items-end"
            style={{ width: gridWidth, backgroundColor: 'var(--v-panel)' }}
          >
            {Array.from({ length: Math.ceil(totalBeats / 4) }).map((_, bIdx) => (
              <div
                key={bIdx}
                className="absolute top-0 bottom-0 border-l border-slate-500/40 pl-1.5 pt-1 text-[10px] font-mono text-slate-300"
                style={{ left: bIdx * 4 * pxPerBeat, width: 4 * pxPerBeat }}
              >
                {bIdx + 1}
              </div>
            ))}
          </div>

          {/* Note Grid Body */}
          <div
            onMouseDown={handleCanvasMouseDown}
            onContextMenu={(e) => e.preventDefault()}
            className="relative cursor-crosshair"
            style={{ width: gridWidth, height: gridHeight }}
          >
            {/* Horizontal Scale Rows */}
            {pitches.map((p, rowIdx) => {
              const black = isBlackKey(p);
              const inScale = isPitchInScale(p, songKey, scale);
              return (
                <div
                  key={p}
                  className="absolute left-0 right-0 border-b border-white/[0.045] pointer-events-none"
                  style={{
                    top: rowIdx * ROW_H,
                    height: ROW_H,
                    backgroundColor: black
                      ? 'rgba(0,0,0,0.28)'
                      : inScale
                      ? 'rgba(236,72,153,0.035)'
                      : 'transparent',
                  }}
                />
              );
            })}

            {/* Vertical Bar & Beat Grid Lines */}
            {Array.from({ length: totalBeats }).map((_, beatIdx) => (
              <div
                key={beatIdx}
                className="absolute top-0 bottom-0 border-l pointer-events-none"
                style={{
                  left: beatIdx * pxPerBeat,
                  borderColor: beatIdx % 4 === 0 ? 'rgba(148,163,184,0.22)' : 'rgba(148,163,184,0.07)',
                }}
              />
            ))}

            {/* Synthesizer V-Style Live Pitch & Vibrato Curve Overlay */}
            {pitchCurvePath && (
              <svg
                className="absolute inset-0 pointer-events-none z-20"
                width={gridWidth}
                height={gridHeight}
              >
                <path
                  d={pitchCurvePath}
                  fill="none"
                  stroke="#38bdf8"
                  strokeWidth={2}
                  strokeLinecap="round"
                  opacity={0.78}
                />
              </svg>
            )}

            {/* Vocal Notes with Inline Editable Lyrics */}
            {notes.map((n) => {
              const row = pitchToRow.get(n.pitch);
              if (row === undefined) return null;
              const isSel = selectedIds.has(n.id);
              const isEditing = editingNoteId === n.id;
              const left = n.start_beat * pxPerBeat;
              const width = Math.max(26, n.duration_beat * pxPerBeat);
              return (
                <div
                  key={n.id}
                  onMouseDown={(e) => handleNoteMouseDown(e, n, 'move')}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    setEditingNoteId(n.id);
                    setEditingLyricDraft(n.lyric || 'la');
                  }}
                  style={{
                    left,
                    top: row * ROW_H + 2,
                    width,
                    height: ROW_H - 4,
                    background: isSel
                      ? 'linear-gradient(90deg, #ec4899 0%, #a855f7 100%)'
                      : 'linear-gradient(90deg, #db2777cc 0%, #9333eacc 100%)',
                  }}
                  className={`absolute rounded-md px-2 flex items-center justify-between text-[11px] font-semibold text-white cursor-grab active:cursor-grabbing z-10 border shadow-md ${
                    isSel ? 'border-white ring-1 ring-pink-300 z-20' : 'border-pink-300/45'
                  }`}
                  title={`${n.lyric} (${midiToNoteName(n.pitch)}) · Drag to move · Double-click to edit syllable · Right-click to erase`}
                >
                  {isEditing ? (
                    <input
                      autoFocus
                      value={editingLyricDraft}
                      onMouseDown={(e) => e.stopPropagation()}
                      onChange={(e) => setEditingLyricDraft(e.target.value)}
                      onBlur={() => commitInlineLyric(false)}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === 'Enter' || e.key === 'Tab') {
                          e.preventDefault();
                          commitInlineLyric(true);
                        } else if (e.key === 'Escape') {
                          setEditingNoteId(null);
                        }
                      }}
                      className="w-full bg-black/80 text-[var(--v-primary-yellow)] px-1 rounded text-[11px] font-mono outline-none"
                    />
                  ) : (
                    <span className="truncate drop-shadow-xs">{n.lyric || 'la'}</span>
                  )}

                  {/* Right Trim / Stretch Handle */}
                  <div
                    onMouseDown={(e) => handleNoteMouseDown(e, n, 'resize')}
                    className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-white/40 rounded-r-md"
                  />
                </div>
              );
            })}

            {/* Live Audition Playhead */}
            {playheadBeat > 0 && (
              <div
                className="absolute top-0 bottom-0 w-[2px] z-30 pointer-events-none"
                style={{
                  left: playheadBeat * pxPerBeat,
                  background: 'linear-gradient(180deg, #facc15, #4ade80)',
                  boxShadow: '0 0 10px #facc15',
                }}
              />
            )}
          </div>
        </div>
      </div>

      {/* Bottom Expression / Dynamics Strip (Scroll-Synced) */}
      <div className="h-14 border-t border-[var(--v-border)] virgo-panel flex shrink-0">
        <div className="w-16 shrink-0 border-r border-[var(--v-border)] px-2 flex flex-col justify-center text-[9px] font-mono text-[var(--v-muted)]">
          <span className="text-pink-300 font-semibold">DYN</span>
          <span>Velocity</span>
        </div>
        <div ref={velScrollRef} className="flex-1 overflow-hidden relative">
          <div className="relative h-full" style={{ width: gridWidth }}>
            {notes.map((n) => {
              const x = n.start_beat * pxPerBeat;
              const pct = Math.max(15, Math.min(100, Math.round((n.velocity / 127) * 100)));
              return (
                <div
                  key={n.id}
                  onMouseDown={(e) => {
                    e.stopPropagation();
                    const rect = e.currentTarget.parentElement!.getBoundingClientRect();
                    const updateVel = (clientY: number) => {
                      const frac = Math.max(0.1, Math.min(1, 1 - (clientY - rect.top) / rect.height));
                      const vel = Math.max(20, Math.min(127, Math.round(frac * 127)));
                      onChangeNotes(notes.map((xNote) => (xNote.id === n.id ? { ...xNote, velocity: vel } : xNote)));
                    };
                    updateVel(e.clientY);
                    const onMove = (me: MouseEvent) => updateVel(me.clientY);
                    const onUp = () => {
                      window.removeEventListener('mousemove', onMove);
                      window.removeEventListener('mouseup', onUp);
                    };
                    window.addEventListener('mousemove', onMove);
                    window.addEventListener('mouseup', onUp);
                  }}
                  style={{ left: x + 2, height: `${pct}%` }}
                  className="absolute bottom-0 w-3 rounded-t bg-gradient-to-t from-pink-600/80 to-pink-300 hover:brightness-125 cursor-ns-resize"
                  title={`${n.lyric}: Velocity ${n.velocity} — Drag up/down to adjust vocal loudness`}
                />
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
