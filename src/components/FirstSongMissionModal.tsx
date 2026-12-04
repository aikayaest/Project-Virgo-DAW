import React, { useEffect } from 'react';
import {
  CheckCircle2,
  Circle,
  Download,
  Gamepad2,
  Layers,
  Mic2,
  Music,
  Sparkles,
  X,
} from 'lucide-react';
import { useDawStore } from '../store/useDawStore';

interface FirstSongMissionModalProps {
  open: boolean;
  onClose: () => void;
}

export const FirstSongMissionModal: React.FC<FirstSongMissionModalProps> = ({ open, onClose }) => {
  const project = useDawStore((s) => s.project);
  const lastAnalysis = useDawStore((s) => s.lastAnalysis);
  const setUiMode = useDawStore((s) => s.setUiMode);
  const setActiveBottomTab = useDawStore((s) => s.setActiveBottomTab);
  const setShowAnalyzerModal = useDawStore((s) => s.setShowAnalyzerModal);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open || !project) return null;

  const hasDrums = project.tracks.some(
    (t) =>
      (t.type === 'drums' || t.instrument.engine === 'drums') &&
      (t.clips.some((c) => c.notes.length > 0) ||
        Boolean(t.step_sequencer?.lanes.some((l) => l.steps.some(Boolean))))
  );
  const melodicTracks = project.tracks.filter(
    (t) => (t.type === 'midi' || t.type === 'sf2') && t.clips.some((c) => c.notes.length > 0)
  );
  const maxEndBeat = project.tracks.reduce(
    (mx, t) => Math.max(mx, ...t.clips.map((c) => c.start_beat + c.duration_beats), 0),
    0
  );
  const hasVocals = project.tracks.some(
    (t) => t.type === 'audio' && t.clips.some((c) => Boolean(c.raw_audio_path))
  );
  const hasMixCheck = Boolean(lastAnalysis && !lastAnalysis.is_silent);

  const stages = [
    {
      num: 1,
      time: 'Min 0–4',
      title: 'Sketch Your Core Vibe in Play Mode',
      desc: 'Pick a scale, jam instant chords & drum pads, then click "Send to Pro Studio".',
      done: melodicTracks.length >= 1,
      icon: <Gamepad2 className="w-4 h-4 text-emerald-400" />,
      cta: 'Open Play Mode',
      onJump: () => {
        setUiMode('play');
        onClose();
      },
    },
    {
      num: 2,
      time: 'Min 4–8',
      title: 'Lock In Your Drum Groove & Bassline',
      desc: 'Program a 16-step beat in the Step Sequencer and add a tight sub/bass groove.',
      done: hasDrums && melodicTracks.length >= 2,
      icon: <Music className="w-4 h-4 text-amber-300" />,
      cta: 'Open Step Sequencer',
      onJump: () => {
        setUiMode('pro');
        setActiveBottomTab('step_seq');
        onClose();
      },
    },
    {
      num: 3,
      time: 'Min 8–12',
      title: 'Arrange Intro → Verse → Chorus (16+ Bars)',
      desc: 'Use Clip Paint Brush (B) or Linked Patterns in Arrangement to extend your song past Bar 8.',
      done: maxEndBeat >= 32,
      icon: <Layers className="w-4 h-4 text-sky-400" />,
      cta: 'Open Arrangement',
      onJump: () => {
        setUiMode('pro');
        onClose();
      },
    },
    {
      num: 4,
      time: 'Min 12–16',
      title: 'Add a Local Neural Vocal Hook or Harmony',
      desc: 'Type EN / JA / TR lyrics in Vocal Studio, hit "Sing It!" (pure-Rust DiffSinger ONNX), and try 1-Click Harmonize.',
      done: hasVocals,
      icon: <Mic2 className="w-4 h-4 text-pink-400" />,
      cta: 'Open Vocal Studio',
      onJump: () => {
        setUiMode('pro');
        setActiveBottomTab('vocal_studio');
        onClose();
      },
    },
    {
      num: 5,
      time: 'Min 16–20',
      title: 'Run Mix Doctor & Export Your Master',
      desc: 'Analyze BS.1770 LUFS, apply 1-click surgical fixes if needed, and export 24-bit WAV, FLAC, or 320 kbps MP3.',
      done: hasMixCheck,
      icon: <Download className="w-4 h-4 text-violet-400" />,
      cta: 'Open Mix Doctor & Export',
      onJump: () => {
        setUiMode('pro');
        setShowAnalyzerModal(true, 'doctor');
        onClose();
      },
    },
  ];

  const completed = stages.filter((s) => s.done).length;
  const pct = Math.round((completed / stages.length) * 100);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 virgo-modal-backdrop"
      onClick={onClose}
    >
      <div
        className="virgo-panel border border-[var(--v-border)] rounded-xl w-full max-w-2xl max-h-[88vh] flex flex-col overflow-hidden shadow-2xl virgo-modal-enter"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="virgo-accent-bar shrink-0" />
        <div className="px-4 py-3 border-b border-[var(--v-border)] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[var(--v-primary-yellow)]" />
            <h2 className="text-sm font-semibold text-white">Guided Mission · First Full Song in 20 Minutes</h2>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 overflow-y-auto space-y-3 text-xs">
          {/* Progress bar */}
          <div className="bg-[#0b0e16] border border-[var(--v-border)] rounded p-3 space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-semibold text-white">
                Session Progress: {completed} / {stages.length} milestones complete
              </span>
              <span className="font-mono text-emerald-300 font-bold">{pct}%</span>
            </div>
            <div className="h-2 bg-[#161c2a] rounded overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-[var(--v-primary-green)] to-[var(--v-primary-yellow)] transition-all duration-300"
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>

          {/* 5 Interactive Stages */}
          <div className="space-y-2">
            {stages.map((st) => (
              <div
                key={st.num}
                className={`p-3 rounded-md border flex items-center justify-between gap-3 transition-all ${
                  st.done
                    ? 'bg-emerald-950/20 border-emerald-500/40'
                    : 'bg-[#0d111b] border-[var(--v-border)]'
                }`}
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <div className="mt-0.5 shrink-0">
                    {st.done ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                    ) : (
                      <Circle className="w-4 h-4 text-slate-500" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      {st.icon}
                      <span className="font-semibold text-white text-xs">
                        {st.num}. {st.title}
                      </span>
                      <span className="text-[9.5px] font-mono px-1.5 py-0.5 rounded bg-black/40 text-slate-400">
                        {st.time}
                      </span>
                    </div>
                    <p className="text-[10.5px] text-slate-400 mt-1">{st.desc}</p>
                  </div>
                </div>
                <button
                  onClick={st.onJump}
                  className={`studio-btn shrink-0 text-[10.5px] px-2.5 py-1.5 ${
                    st.done ? 'border-emerald-500/40 text-emerald-300' : 'border-amber-400/50 text-amber-200'
                  }`}
                >
                  {st.cta}
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
