import React, { useEffect, useRef, useState } from 'react';
import { RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import { usePlaybackStore } from '../store/usePlaybackStore';
import type {
  DetectedLyricPhraseMeta,
  LyricPhraseOverride,
  LyricWordOverride,
} from './visualizerTypes';

interface LyricTimelineRackProps {
  phrases: DetectedLyricPhraseMeta[];
  totalBeats: number;
  timeSigNum: number;
  isPlaying: boolean;
  globalOffset: number;
  phraseOverrides: Record<string, LyricPhraseOverride>;
  onChangeGlobalOffset: (next: number) => void;
  onUpdatePhraseOverride: (phraseKey: string, next: LyricPhraseOverride | null) => void;
  onSeek: (beat: number) => void;
  onPlay: () => void;
  onNotify: (msg: string) => void;
}

type DragMode = 'move' | 'resize-left' | 'resize-right';

interface ActiveDrag {
  phraseKey: string;
  wordIndex: number;
  mode: DragMode;
  startClientX: number;
  origStart: number;
  origEnd: number;
  phraseOverride: LyricPhraseOverride;
}

export const LyricTimelineRack: React.FC<LyricTimelineRackProps> = ({
  phrases,
  totalBeats,
  timeSigNum,
  isPlaying,
  globalOffset,
  phraseOverrides,
  onChangeGlobalOffset,
  onUpdatePhraseOverride,
  onSeek,
  onPlay,
  onNotify,
}) => {
  const currentBeat = usePlaybackStore((s) => s.currentBeat);
  const [pxPerBeat, setPxPerBeat] = useState(52);
  const [selectedPhraseKey, setSelectedPhraseKey] = useState<string | null>(null);
  const [tapSync, setTapSync] = useState<{ phraseKey: string; wordIndex: number } | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<ActiveDrag | null>(null);

  const timelineBeats = Math.max(
    totalBeats,
    phrases.reduce((acc, p) => Math.max(acc, p.endBeat + 4), 16),
  );
  const timelineWidth = Math.max(700, Math.ceil(timelineBeats * pxPerBeat));

  // Global pointer move/up handlers for silky word-block dragging & edge resizing
  useEffect(() => {
    const onMove = (ev: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const deltaBeats = (ev.clientX - d.startClientX) / pxPerBeat;
      const snap = (v: number) => Math.max(0, Math.round(v * 20) / 20); // 0.05 beat precision
      let nextStart = d.origStart;
      let nextEnd = d.origEnd;
      if (d.mode === 'move') {
        const dur = Math.max(0.1, d.origEnd - d.origStart);
        nextStart = snap(d.origStart + deltaBeats);
        nextEnd = Math.round((nextStart + dur) * 100) / 100;
      } else if (d.mode === 'resize-left') {
        nextStart = Math.min(d.origEnd - 0.1, snap(d.origStart + deltaBeats));
      } else {
        nextEnd = Math.max(d.origStart + 0.1, snap(d.origEnd + deltaBeats));
      }
      const nextWords: Record<number, LyricWordOverride> = {
        ...(d.phraseOverride.words || {}),
        [d.wordIndex]: { startBeat: nextStart, endBeat: nextEnd },
      };
      onUpdatePhraseOverride(d.phraseKey, { ...d.phraseOverride, words: nextWords });
    };

    const onUp = () => {
      dragRef.current = null;
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [pxPerBeat, onUpdatePhraseOverride]);

  const activeTapPhrase = tapSync ? phrases.find((p) => p.key === tapSync.phraseKey) || null : null;

  const handleTapNextWord = () => {
    if (!tapSync || !activeTapPhrase) return;
    const curIdx = tapSync.wordIndex;
    const pbBeat = Math.round((usePlaybackStore.getState().currentBeat || 0) * 100) / 100;
    const ov = phraseOverrides[activeTapPhrase.key] || {
      startOffsetBeats: 0,
      durationScale: 1.0,
      words: {},
    };
    const nextWords: Record<number, LyricWordOverride> = { ...(ov.words || {}) };
    const curMeta = activeTapPhrase.words[curIdx];
    if (!curMeta) {
      setTapSync(null);
      return;
    }
    const origDur = Math.max(0.25, curMeta.endBeat - curMeta.startBeat);
    nextWords[curIdx] = {
      startBeat: pbBeat,
      endBeat: Math.round((pbBeat + origDur) * 100) / 100,
    };
    if (curIdx > 0) {
      const prevMeta = activeTapPhrase.words[curIdx - 1];
      const prevStart = nextWords[curIdx - 1]?.startBeat ?? prevMeta.startBeat;
      nextWords[curIdx - 1] = {
        startBeat: prevStart,
        endBeat: Math.max(prevStart + 0.1, pbBeat),
      };
    }
    onUpdatePhraseOverride(activeTapPhrase.key, { ...ov, words: nextWords });
    if (curIdx + 1 < activeTapPhrase.words.length) {
      setTapSync({ phraseKey: activeTapPhrase.key, wordIndex: curIdx + 1 });
    } else {
      setTapSync(null);
      onNotify(`Tap-synced all ${activeTapPhrase.words.length} words!`);
    }
  };

  const handleRulerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, e.clientX - rect.left);
    onSeek(Math.round((x / pxPerBeat) * 20) / 20);
  };

  const selectedPhrase = phrases.find((p) => p.key === selectedPhraseKey) || phrases[0] || null;

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden text-[11px]">
      {/* Timeline Toolbar */}
      <div className="shrink-0 px-3 py-1.5 border-b border-[var(--v-border)]/70 flex flex-wrap items-center justify-between gap-2 bg-black/20">
        <div className="flex items-center gap-2">
          <span className="text-[10px] font-mono text-[var(--v-muted)]">
            Drag word blocks to move · Drag edges to resize
          </span>
          {selectedPhrase && (
            <>
              <button
                type="button"
                onClick={() => {
                  if (tapSync?.phraseKey === selectedPhrase.key) {
                    setTapSync(null);
                  } else {
                    setTapSync({ phraseKey: selectedPhrase.key, wordIndex: 0 });
                    onSeek(Math.max(0, selectedPhrase.startBeat - 1.5));
                    if (!isPlaying) onPlay();
                  }
                }}
                className={`px-2 py-0.5 rounded font-mono text-[10px] font-semibold border ${
                  tapSync?.phraseKey === selectedPhrase.key
                    ? 'bg-rose-500/25 border-rose-400/60 text-rose-200'
                    : 'bg-sky-500/20 border-sky-400/40 text-sky-200 hover:bg-sky-500/30'
                }`}
              >
                {tapSync?.phraseKey === selectedPhrase.key ? 'Stop Tap Sync' : 'Tap-to-Sync Phrase'}
              </button>
              <button
                type="button"
                onClick={() => onUpdatePhraseOverride(selectedPhrase.key, null)}
                className="px-1.5 py-0.5 rounded bg-white/5 hover:bg-white/10 text-[10px] text-[var(--v-muted)] inline-flex items-center gap-1"
                title="Reset selected phrase timings"
              >
                <RotateCcw className="w-3 h-3" /> Reset Phrase
              </button>
            </>
          )}
        </div>

        <div className="flex items-center gap-2">
          {/* Global Offset Quick Nudge */}
          <div className="flex items-center gap-1 font-mono text-[10px]">
            <span className="text-[var(--v-muted)]">Offset:</span>
            <button
              type="button"
              onClick={() => onChangeGlobalOffset(globalOffset - 0.1)}
              className="px-1.5 py-0.5 rounded bg-white/5 hover:bg-white/15"
            >
              -0.1
            </button>
            <span className="text-[var(--v-primary-yellow)] w-12 text-center">
              {globalOffset >= 0 ? '+' : ''}
              {globalOffset.toFixed(2)}b
            </span>
            <button
              type="button"
              onClick={() => onChangeGlobalOffset(globalOffset + 0.1)}
              className="px-1.5 py-0.5 rounded bg-white/5 hover:bg-white/15"
            >
              +0.1
            </button>
          </div>

          <div className="w-px h-3.5 bg-[var(--v-border)]" />

          {/* Timeline Zoom */}
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setPxPerBeat((z) => Math.max(24, z - 12))}
              className="p-1 rounded hover:bg-white/10 text-[var(--v-muted)]"
              title="Zoom out timeline"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setPxPerBeat((z) => Math.min(130, z + 12))}
              className="p-1 rounded hover:bg-white/10 text-[var(--v-muted)]"
              title="Zoom in timeline"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Live Tap-to-Sync Banner */}
      {tapSync && activeTapPhrase && (
        <div className="shrink-0 px-3 py-1.5 bg-emerald-500/15 border-b border-emerald-400/40 flex items-center justify-between gap-3">
          <span className="text-emerald-200 text-[11px] font-mono">
            Phrase: &ldquo;{activeTapPhrase.line}&rdquo;
          </span>
          <button
            type="button"
            onClick={handleTapNextWord}
            className="px-4 py-1 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs shadow-lg"
          >
            TAP WORD: &ldquo;{activeTapPhrase.words[tapSync.wordIndex]?.word}&rdquo; ({tapSync.wordIndex + 1}/
            {activeTapPhrase.words.length})
          </button>
        </div>
      )}

      {/* Visual Horizontal Beat Timeline */}
      {phrases.length === 0 ? (
        <div className="flex-1 flex items-center justify-center text-xs text-[var(--v-muted)] p-4">
          No vocal lyrics detected in this project yet — add singing tracks in Vocal Studio or paste custom lyrics in the right inspector.
        </div>
      ) : (
        <div ref={scrollRef} className="flex-1 min-h-0 overflow-x-auto overflow-y-hidden relative bg-[#070a12]">
          <div className="relative h-full" style={{ width: timelineWidth }}>
            {/* Bar & Beat Ruler */}
            <div
              onPointerDown={handleRulerPointerDown}
              className="h-6 border-b border-white/10 bg-white/[0.03] relative cursor-pointer select-none"
            >
              {Array.from({ length: Math.ceil(timelineBeats) + 1 }, (_, b) => {
                const isBar = b % timeSigNum === 0;
                return (
                  <div
                    key={b}
                    className={`absolute top-0 bottom-0 border-l ${
                      isBar ? 'border-white/25' : 'border-white/[0.06]'
                    }`}
                    style={{ left: b * pxPerBeat }}
                  >
                    {isBar && (
                      <span className="text-[9.5px] font-mono text-[var(--v-muted)] pl-1">
                        Bar {Math.floor(b / timeSigNum) + 1}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Lane 1: Phrase Bars */}
            <div className="h-9 border-b border-white/[0.06] relative">
              {phrases.map((ph, idx) => {
                const left = ph.startBeat * pxPerBeat;
                const width = Math.max(36, (ph.endBeat - ph.startBeat) * pxPerBeat);
                const selected = selectedPhrase?.key === ph.key;
                return (
                  <button
                    key={ph.key}
                    type="button"
                    onClick={() => {
                      setSelectedPhraseKey(ph.key);
                      onSeek(ph.startBeat);
                    }}
                    style={{ left, width }}
                    className={`absolute top-1.5 h-6 px-2 rounded text-left truncate text-[10px] font-medium border transition-colors ${
                      selected
                        ? 'bg-sky-500/25 border-sky-400/70 text-sky-100'
                        : 'bg-white/[0.07] border-white/15 text-[var(--v-text)] hover:border-white/35'
                    }`}
                    title={`${idx + 1}. ${ph.line} (Beats ${ph.startBeat.toFixed(2)}–${ph.endBeat.toFixed(2)})`}
                  >
                    {idx + 1}. {ph.line}
                  </button>
                );
              })}
            </div>

            {/* Lane 2: Interactive Draggable & Resizable Word Blocks */}
            <div className="h-14 relative">
              {phrases.map((ph) => {
                const ov = phraseOverrides[ph.key] || {
                  startOffsetBeats: 0,
                  durationScale: 1.0,
                  words: {},
                };
                return ph.words.map((w) => {
                  const left = w.startBeat * pxPerBeat;
                  const width = Math.max(24, (w.endBeat - w.startBeat) * pxPerBeat);
                  const isActive = currentBeat >= w.startBeat && currentBeat <= w.endBeat;
                  return (
                    <div
                      key={`${ph.key}:${w.index}`}
                      style={{ left, width }}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        setSelectedPhraseKey(ph.key);
                        dragRef.current = {
                          phraseKey: ph.key,
                          wordIndex: w.index,
                          mode: 'move',
                          startClientX: e.clientX,
                          origStart: w.startBeat,
                          origEnd: w.endBeat,
                          phraseOverride: ov,
                        };
                      }}
                      className={`absolute top-2 h-10 rounded-md border flex items-center justify-center px-1.5 cursor-grab active:cursor-grabbing select-none group ${
                        isActive
                          ? 'bg-emerald-500/35 border-emerald-400 text-white shadow-md'
                          : w.overridden
                          ? 'bg-purple-500/25 border-purple-400/60 text-purple-100'
                          : 'bg-indigo-500/20 border-indigo-400/45 text-indigo-100 hover:border-indigo-300'
                      }`}
                      title={`"${w.word}" (${w.startBeat.toFixed(2)}–${w.endBeat.toFixed(2)} beats) · Drag to move or drag edges to resize`}
                    >
                      {/* Left Trim Handle */}
                      <div
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          setSelectedPhraseKey(ph.key);
                          dragRef.current = {
                            phraseKey: ph.key,
                            wordIndex: w.index,
                            mode: 'resize-left',
                            startClientX: e.clientX,
                            origStart: w.startBeat,
                            origEnd: w.endBeat,
                            phraseOverride: ov,
                          };
                        }}
                        className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-white/30 rounded-l"
                      />
                      <span className="truncate text-[10.5px] font-semibold pointer-events-none">
                        {w.word}
                      </span>
                      {/* Right Trim Handle */}
                      <div
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          setSelectedPhraseKey(ph.key);
                          dragRef.current = {
                            phraseKey: ph.key,
                            wordIndex: w.index,
                            mode: 'resize-right',
                            startClientX: e.clientX,
                            origStart: w.startBeat,
                            origEnd: w.endBeat,
                            phraseOverride: ov,
                          };
                        }}
                        className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-white/30 rounded-r"
                      />
                    </div>
                  );
                });
              })}
            </div>

            {/* Live Playhead Indicator Line */}
            <div
              className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-[var(--v-primary-green)] shadow-[0_0_8px_#4ade80] z-20"
              style={{ left: currentBeat * pxPerBeat }}
            />
          </div>
        </div>
      )}
    </div>
  );
};
