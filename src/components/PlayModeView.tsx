import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  Compass,
  Dices,
  Drum,
  Flame,
  GraduationCap,
  Grid2x2,
  Layers,
  Music2,
  Pause,
  Piano,
  Play,
  Plus,
  Redo2,
  Replace,
  RotateCcw,
  Send,
  Trash2,
  Undo2,
  Volume2,
  X,
} from 'lucide-react';
import {
  createDefaultSandboxProject,
  createDrumGrid,
  DRUM_KIT_OPTIONS,
  getDiatonicChords,
  jamEngine,
  resizeSandboxBars,
  SANDBOX_INSTRUMENTS,
  SandboxInstrumentId,
  SandboxMidiNote,
  SandboxProject,
  SandboxTrack,
} from '../audio/JamEngine';
import {
  isBlackKey,
  isPitchInScale,
  isRootPitch,
  midiToNoteName,
  NOTE_NAMES,
  SCALE_LABELS,
} from '../audio/musicTheory';
import { useDawStore } from '../store/useDawStore';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { SynthParams, Track } from '../types/daw';
import { useI18n } from '../data/i18n';
import { virgoBridge } from '../ipc/virgoBridge';
import { virgoLog } from '../utils/logger';
import { HelpTip } from './HelpTip';

const PLAY_SANDBOX_STORAGE_KEY = 'virgo_play_sandbox_v2';

const PIANO_KEY_OFFSETS: Record<string, number> = {
  z: 0, s: 1, x: 2, d: 3, c: 4, v: 5, g: 6, b: 7, h: 8, n: 9, j: 10, m: 11,
  q: 12, '2': 13, w: 14, '3': 15, e: 16, r: 17, '5': 18, t: 19, '6': 20, y: 21, '7': 22, u: 23,
};

const OFFSET_TO_KEY_LABEL: Record<number, string> = Object.fromEntries(
  Object.entries(PIANO_KEY_OFFSETS).map(([k, off]) => [off, k.toUpperCase()])
);

const EXTRA_TRACK_COLORS = ['#f472b6', '#fb923c', '#2dd4bf', '#a78bfa', '#f87171'];

const DRUM_PADS: Array<{
  id: string;
  key: string;
  label: string;
  labelTr: string;
  drumKey: string;
  laneIdx: number | null;
  color: string;
}> = [
  { id: 'kick', key: '1', label: 'Kick', labelTr: 'Kick', drumKey: 'kick', laneIdx: 0, color: '#4ade80' },
  { id: 'snare', key: '2', label: 'Snare', labelTr: 'Trampet', drumKey: 'snare', laneIdx: 1, color: '#facc15' },
  { id: 'chh', key: '3', label: 'Closed Hat', labelTr: 'Kapalı Hat', drumKey: 'chh', laneIdx: 2, color: '#38bdf8' },
  { id: 'clap', key: '4', label: 'Clap', labelTr: 'Alkış', drumKey: 'clap', laneIdx: 3, color: '#f472b6' },
  { id: 'ohh', key: '5', label: 'Open Hat', labelTr: 'Açık Hat', drumKey: 'ohh', laneIdx: 2, color: '#60a5fa' },
  { id: 'tom', key: '6', label: 'Low Tom', labelTr: 'Tom', drumKey: 'tom', laneIdx: 0, color: '#fb923c' },
  { id: 'rim', key: '7', label: 'Rim / Perc', labelTr: 'Perküsyon', drumKey: 'rim', laneIdx: 1, color: '#a78bfa' },
  { id: 'crash', key: '8', label: 'Crash', labelTr: 'Zil', drumKey: 'crash', laneIdx: 3, color: '#2dd4bf' },
];

function loadSavedSandbox(): SandboxProject {
  try {
    const raw = localStorage.getItem(PLAY_SANDBOX_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as SandboxProject;
      if (
        parsed &&
        typeof parsed.bpm === 'number' &&
        Array.isArray(parsed.tracks) &&
        parsed.tracks.length > 0 &&
        [1, 2, 4, 8].includes(parsed.bars)
      ) {
        return parsed;
      }
    }
  } catch {
    // fall back to fresh default sketch
  }
  return createDefaultSandboxProject();
}

function buildValidSynthParams(role: 'bass' | 'lead' | 'chords' | 'drums'): SynthParams {
  const isBass = role === 'bass';
  const isDrums = role === 'drums';
  return {
    mode: 'subtractive',
    osc1_wave: isDrums ? 'sine' : isBass ? 'sawtooth' : 'warm_saw',
    osc2_wave: isBass ? 'square' : 'triangle',
    osc2_mix: isBass ? 0.3 : 0.25,
    osc2_semitones: isBass ? -12 : 0,
    osc2_detune_cents: isBass ? 4 : 7,
    unison_voices: isBass ? 1 : 2,
    unison_detune_cents: isBass ? 0 : 10,
    fm_ratio: 2.0,
    fm_index: 0.0,
    wavetable_pos: 0.25,
    sub_osc_level: isBass ? 0.35 : 0.0,
    noise_level: 0.0,
    attack: isDrums ? 0.005 : isBass ? 0.01 : 0.018,
    decay: isDrums ? 0.18 : 0.24,
    sustain: isDrums ? 0.35 : isBass ? 0.72 : 0.65,
    release: isDrums ? 0.12 : isBass ? 0.18 : 0.32,
    filter_type: 'lowpass',
    filter_cutoff: isBass ? 780 : isDrums ? 4800 : 3200,
    filter_resonance: isBass ? 1.8 : 1.2,
    filter_env_amount: isBass ? 0.35 : 0.25,
    filter_attack: 0.01,
    filter_decay: 0.25,
    filter_sustain: 0.4,
    filter_release: 0.25,
    lfo_rate: 3.5,
    lfo_depth: 0.0,
    lfo_shape: 'sine',
    lfo_target: 'none',
    gain: 0.85,
  };
}

export const PlayModeView: React.FC = () => {
  const project = useDawStore((s) => s.project);
  const commitProject = useDawStore((s) => s.commitProject);
  const setUiMode = useDawStore((s) => s.setUiMode);
  const notify = useDawStore((s) => s.notify);
  const pauseMainTransport = useDawStore((s) => s.pause);
  const startTour = useDawStore((s) => s.startTour);
  const activeTour = useDawStore((s) => s.activeTour);
  const updateTransport = useDawStore((s) => s.updateTransport);

  const { lang } = useI18n();
  const tr = lang === 'tr';

  const [sandbox, setSandbox] = useState<SandboxProject>(loadSavedSandbox);
  const sandboxRef = useRef<SandboxProject>(sandbox);
  sandboxRef.current = sandbox;

  const undoStackRef = useRef<SandboxProject[]>([]);
  const redoStackRef = useRef<SandboxProject[]>([]);
  const [historyCounts, setHistoryCounts] = useState({ undo: 0, redo: 0 });
  const [selectedTrackId, setSelectedTrackId] = useState<string>(() => sandbox.tracks[3]?.id || sandbox.tracks[0]?.id || 'sb_melody');
  const [playing, setPlaying] = useState(false);
  const [recording, setRecording] = useState(false);
  const [globalStep, setGlobalStep] = useState(-1);
  const [tutorialOpen, setTutorialOpen] = useState(false);
  const [masterVol, setMasterVol] = useState<number>(() => project?.transport.master_volume ?? 0.9);
  const [showSendMenu, setShowSendMenu] = useState(false);
  const sendMenuRef = useRef<HTMLDivElement>(null);

  // Auto-persist Play Mode sketch across mode switches & reloads
  useEffect(() => {
    try {
      localStorage.setItem(PLAY_SANDBOX_STORAGE_KEY, JSON.stringify(sandbox));
    } catch {
      // ignore quota errors
    }
  }, [sandbox]);

  // Sync JamEngine master volume
  useEffect(() => {
    jamEngine.setMasterVolume(masterVol);
  }, [masterVol]);

  // Close Send menu on outside click
  useEffect(() => {
    if (!showSendMenu) return;
    const onDown = (e: MouseEvent) => {
      if (sendMenuRef.current && !sendMenuRef.current.contains(e.target as Node)) {
        setShowSendMenu(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [showSendMenu]);

  // StrictMode-safe history mutation (computes & updates stacks outside setState updater)
  const mutateSandbox = (updater: (prev: SandboxProject) => SandboxProject, recordHistory = true) => {
    const prev = sandboxRef.current;
    const next = updater(prev);
    if (next === prev) return;
    if (recordHistory) {
      undoStackRef.current = [...undoStackRef.current.slice(-49), structuredClone(prev)];
      redoStackRef.current = [];
      setHistoryCounts({ undo: undoStackRef.current.length, redo: 0 });
    }
    sandboxRef.current = next;
    setSandbox(next);
  };

  const handleUndo = () => {
    if (undoStackRef.current.length === 0) return;
    const cur = sandboxRef.current;
    const nextUndo = [...undoStackRef.current];
    const previous = nextUndo.pop();
    if (!previous) return;
    undoStackRef.current = nextUndo;
    redoStackRef.current = [...redoStackRef.current.slice(-49), structuredClone(cur)];
    setHistoryCounts({ undo: undoStackRef.current.length, redo: redoStackRef.current.length });
    sandboxRef.current = previous;
    setSandbox(previous);
    if (!previous.tracks.some((t) => t.id === selectedTrackId) && previous.tracks[0]) {
      setSelectedTrackId(previous.tracks[0].id);
    }
  };

  const handleRedo = () => {
    if (redoStackRef.current.length === 0) return;
    const cur = sandboxRef.current;
    const nextRedo = [...redoStackRef.current];
    const restored = nextRedo.pop();
    if (!restored) return;
    redoStackRef.current = nextRedo;
    undoStackRef.current = [...undoStackRef.current.slice(-49), structuredClone(cur)];
    setHistoryCounts({ undo: undoStackRef.current.length, redo: redoStackRef.current.length });
    sandboxRef.current = restored;
    setSandbox(restored);
    if (!restored.tracks.some((t) => t.id === selectedTrackId) && restored.tracks[0]) {
      setSelectedTrackId(restored.tracks[0].id);
    }
  };

  const resetSketch = () => {
    mutateSandbox(() => createDefaultSandboxProject(), true);
    setSelectedTrackId('sb_melody');
    setChordTargetBar(0);
    notify(tr ? 'Yeni Play Mode taslağı oluşturuldu (Ctrl+Z ile geri alabilirsin).' : 'Started a fresh Play Mode sketch (Ctrl+Z to undo).', 'ui');
  };

  useEffect(() => {
    const onStartTut = () => {
      setTutorialOpen(true);
      setDockOpen(true);
    };
    window.addEventListener('virgo-start-first-track-tutorial', onStartTut);
    return () => window.removeEventListener('virgo-start-first-track-tutorial', onStartTut);
  }, []);

  // MIDI Roll settings & Surprise Me Vibe/Energy slider (0 = Chill, 1 = Hype)
  const [scaleNotesOnly, setScaleNotesOnly] = useState<boolean>(true);
  const [snapSteps, setSnapSteps] = useState<1 | 2 | 4>(2); // 1=1/16, 2=1/8, 4=1/4
  const [stepWidthPx, setStepWidthPx] = useState<number>(20);
  const [rollViewportW, setRollViewportW] = useState<number>(960);
  const [energy, setEnergy] = useState<number>(0.6);
  const [chordTargetBar, setChordTargetBar] = useState<number>(0);

  // Collapsible Bottom Performance Dock (Live Piano | 7-Chord Picker | Drum Pads)
  const [dockOpen, setDockOpen] = useState<boolean>(true);
  const [dockTab, setDockTab] = useState<'keyboard' | 'chords' | 'pads'>('keyboard');
  const [pianoOctave, setPianoOctave] = useState<number>(4);
  const [activePitch, setActivePitch] = useState<number | null>(null);
  const [activePadId, setActivePadId] = useState<string | null>(null);

  const globalStepRef = useRef<number>(0);
  const justResizedRef = useRef<boolean>(false);
  const rollScrollRef = useRef<HTMLDivElement | null>(null);

  // Ensure the Performance Dock is open when Play Mode tour starts
  useEffect(() => {
    if (activeTour === 'play') {
      setDockOpen(true);
    }
  }, [activeTour]);

  // Keep MIDI Roll & Drum Roll responsive across every resolution
  useEffect(() => {
    const el = rollScrollRef.current;
    if (!el) return;
    const syncWidth = () => {
      if (el.clientWidth > 0) setRollViewportW(el.clientWidth);
    };
    syncWidth();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => syncWidth());
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', syncWidth);
    return () => window.removeEventListener('resize', syncWidth);
  }, []);

  useEffect(() => {
    const onJump = (e: Event) => {
      const target = (e as CustomEvent<string>).detail;
      if (target === 'drums') {
        setSelectedTrackId('sb_drums');
        setDockOpen(true);
        setDockTab('pads');
      } else if (target === 'chords') {
        setSelectedTrackId('sb_chords');
        setDockOpen(true);
        setDockTab('chords');
      } else if (target === 'melody') {
        setSelectedTrackId('sb_melody');
        setDockOpen(true);
        setDockTab('keyboard');
      }
    };
    window.addEventListener('virgo-playmode-tab', onJump);
    return () => window.removeEventListener('virgo-playmode-tab', onJump);
  }, []);

  useEffect(() => {
    pauseMainTransport();
    jamEngine.onStep = (s) => {
      globalStepRef.current = s >= 0 ? s : 0;
      setGlobalStep(s);
    };
    return () => {
      jamEngine.stop();
      jamEngine.onStep = undefined;
    };
  }, [pauseMainTransport]);

  useEffect(() => {
    jamEngine.updateProject(sandbox);
  }, [sandbox]);

  const selectedTrack: SandboxTrack =
    sandbox.tracks.find((t) => t.id === selectedTrackId) || sandbox.tracks[0];

  const totalSteps = sandbox.bars * 16;
  const diatonicChords = useMemo(() => getDiatonicChords(sandbox.key, sandbox.scale), [sandbox.key, sandbox.scale]);

  const isBassTrack =
    selectedTrack.instrument === 'electric_bass' ||
    selectedTrack.instrument === 'analog_bass' ||
    selectedTrack.instrument === 'sub_808';

  const pitchRows = useMemo(() => {
    const minP = isBassTrack ? 28 : 48;
    const maxP = isBassTrack ? 60 : 84;
    const rows: number[] = [];
    for (let p = maxP; p >= minP; p--) {
      if (!scaleNotesOnly || isPitchInScale(p, sandbox.key, sandbox.scale)) {
        rows.push(p);
      }
    }
    return rows;
  }, [scaleNotesOnly, sandbox.key, sandbox.scale, isBassTrack]);

  const ROW_H = scaleNotesOnly ? 23 : 18;
  const rollChromeOffset = selectedTrack.kind === 'drums' ? 112 : 68;
  const effectiveStepW = Math.max(
    stepWidthPx,
    Math.floor(Math.max(360, rollViewportW - rollChromeOffset) / Math.max(1, totalSteps))
  );
  const gridWidth = totalSteps * effectiveStepW;
  const effectiveStepWRef = useRef(effectiveStepW);
  effectiveStepWRef.current = effectiveStepW;

  // Ctrl + Mouse Wheel horizontal zoom anchored around cursor
  useEffect(() => {
    const el = rollScrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();
      const keyRailW = selectedTrack.kind === 'drums' ? 88 : 64;
      const rect = el.getBoundingClientRect();
      const cursorInGrid = Math.max(0, e.clientX - rect.left - keyRailW);
      const curEffective = effectiveStepWRef.current;
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
      const next = Math.max(14, Math.min(72, Math.round(curEffective * factor)));
      setStepWidthPx(next);
      if (next !== curEffective) {
        const stepUnderCursor = (el.scrollLeft + cursorInGrid) / curEffective;
        window.requestAnimationFrame(() => {
          el.scrollLeft = Math.max(0, stepUnderCursor * next - cursorInGrid);
        });
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [selectedTrack.kind]);

  const updateTrack = (trackId: string, updater: (t: SandboxTrack) => SandboxTrack, recordHistory = true) => {
    mutateSandbox(
      (prev) => ({
        ...prev,
        tracks: prev.tracks.map((t) => (t.id === trackId ? updater(t) : t)),
      }),
      recordHistory
    );
  };

  const previewTrackSound = (trk: SandboxTrack) => {
    if (trk.kind === 'drums') {
      void jamEngine.fireDrum(trk.drumKit, 'kick', 115);
      window.setTimeout(() => void jamEngine.fireDrum(trk.drumKit, 'snare', 110), 140);
      window.setTimeout(() => void jamEngine.fireDrum(trk.drumKit, 'chh', 95), 260);
    } else {
      const isBass =
        trk.instrument === 'electric_bass' ||
        trk.instrument === 'analog_bass' ||
        trk.instrument === 'sub_808';
      const basePitch = isBass ? 45 : 60;
      void jamEngine.playInstrumentNote(trk.instrument, basePitch, undefined, 0.55, 0.34);
      if (!isBass) {
        window.setTimeout(() => void jamEngine.playInstrumentNote(trk.instrument, basePitch + 4, undefined, 0.5, 0.28), 90);
        window.setTimeout(() => void jamEngine.playInstrumentNote(trk.instrument, basePitch + 7, undefined, 0.6, 0.28), 180);
      }
    }
  };

  const togglePlay = async () => {
    if (playing) {
      jamEngine.stop();
      setPlaying(false);
      setRecording(false);
    } else {
      await jamEngine.start(sandboxRef.current, 0);
      setPlaying(true);
    }
  };

  const toggleRecord = async () => {
    if (recording) {
      setRecording(false);
      return;
    }
    if (!playing) {
      await jamEngine.start(sandboxRef.current, 0);
      setPlaying(true);
    }
    setRecording(true);
    setDockOpen(true);
  };

  const changeBars = (newBars: 1 | 2 | 4 | 8) => {
    mutateSandbox((prev) => resizeSandboxBars(prev, newBars));
    setChordTargetBar((b) => Math.min(b, newBars - 1));
  };

  const surpriseMe = () => {
    const kits = DRUM_KIT_OPTIONS.map((d) => d.id);
    const chillInsts: SandboxInstrumentId[] = ['rhodes', 'piano', 'nylon_guitar', 'choir', 'glass_bell'];
    const midInsts: SandboxInstrumentId[] = ['piano', 'rhodes', 'clean_guitar', 'steel_guitar', 'pluck_harp', 'strings', 'analog_synth'];
    const hypeInsts: SandboxInstrumentId[] = ['synth_lead', 'analog_synth', 'brass', 'clean_guitar', 'piano'];
    const melodicPool = energy < 0.38 ? chillInsts : energy > 0.72 ? hypeInsts : midInsts;
    const bassPool: SandboxInstrumentId[] =
      energy < 0.38 ? ['electric_bass', 'sub_808'] : energy > 0.72 ? ['sub_808', 'analog_bass'] : ['electric_bass', 'analog_bass', 'sub_808'];
    const drumTemplates: Array<'pop' | 'four_floor' | 'hiphop'> =
      energy < 0.38 ? ['hiphop', 'pop'] : energy > 0.72 ? ['four_floor', 'pop'] : ['pop', 'hiphop', 'four_floor'];
    const progPresets = [
      [0, 5, 2, 6],
      [0, 3, 4, 0],
      [5, 3, 0, 4],
      [0, 4, 5, 3],
      [1, 4, 0, 5],
    ];
    const pickedProg = progPresets[Math.floor(Math.random() * progPresets.length)];
    const pickedKit = kits[Math.floor(Math.random() * kits.length)];
    const pickedDrumTpl = drumTemplates[Math.floor(Math.random() * drumTemplates.length)];
    const pickedChordInst = melodicPool[Math.floor(Math.random() * melodicPool.length)];
    const pickedMelInst = melodicPool[Math.floor(Math.random() * melodicPool.length)];
    const pickedBassInst = bassPool[Math.floor(Math.random() * bassPool.length)];

    const rawDrums = createDrumGrid(sandbox.bars, pickedDrumTpl);
    const shapedDrums = rawDrums.map((row, lane) =>
      row.map((hit, step) => {
        if (energy < 0.32 && lane === 2 && step % 4 !== 0) return false;
        if (energy > 0.78 && lane === 2 && step % 2 === 0) return true;
        return hit;
      })
    );

    const chordNotes: SandboxMidiNote[] = [];
    const bassNotes: SandboxMidiNote[] = [];
    const melNotes: SandboxMidiNote[] = [];
    const scaleNotes = pitchRows.filter((p) => p >= 60 && p <= 79);
    const usableScale = scaleNotes.length > 0 ? scaleNotes : [60, 62, 63, 65, 67, 68, 70, 72];

    const bassOffsets =
      energy < 0.38 ? [0, 8] : energy > 0.72 ? [0, 2, 4, 6, 8, 10, 12, 14] : [0, 6, 8, 14];
    const bassDur = energy < 0.38 ? 6 : 2;
    const melSlots =
      energy < 0.38 ? [0, 4, 8, 12] : energy > 0.72 ? [0, 2, 4, 6, 8, 10, 12, 14] : [0, 3, 6, 8, 10, 12, 14];
    const melProb = 0.42 + energy * 0.42;
    const melVel = Math.round(78 + energy * 38);

    for (let bar = 0; bar < sandbox.bars; bar++) {
      const ch = diatonicChords[pickedProg[bar % pickedProg.length] % diatonicChords.length];
      if (!ch) continue;
      if (energy > 0.75) {
        [0, 8].forEach((off) => {
          ch.pitches.forEach((p) => {
            chordNotes.push({
              id: `n_${Math.random().toString(16).slice(2, 8)}`,
              step: bar * 16 + off,
              durationSteps: 6,
              pitch: p,
              velocity: 96,
            });
          });
        });
      } else {
        ch.pitches.forEach((p) => {
          chordNotes.push({
            id: `n_${Math.random().toString(16).slice(2, 8)}`,
            step: bar * 16,
            durationSteps: 15,
            pitch: p,
            velocity: Math.round(74 + energy * 24),
          });
        });
      }

      let bp = ch.pitches[0] - 12;
      while (bp < 33) bp += 12;
      bassOffsets.forEach((off) => {
        bassNotes.push({
          id: `n_${Math.random().toString(16).slice(2, 8)}`,
          step: bar * 16 + off,
          durationSteps: bassDur,
          pitch: bp,
          velocity: Math.round(88 + energy * 26),
        });
      });

      let idx = Math.floor(usableScale.length / 2);
      for (const off of melSlots) {
        if (Math.random() < melProb) {
          idx = Math.max(0, Math.min(usableScale.length - 1, idx + Math.floor(Math.random() * 3) - 1));
          melNotes.push({
            id: `n_${Math.random().toString(16).slice(2, 8)}`,
            step: bar * 16 + off,
            durationSteps: energy < 0.38 ? 4 : 2,
            pitch: usableScale[idx],
            velocity: melVel,
          });
        }
      }
    }

    const vibeBpm = Math.round(78 + energy * 56 + (Math.random() * 8 - 4));
    mutateSandbox((prev) => ({
      ...prev,
      bpm: Math.max(60, Math.min(165, vibeBpm)),
      tracks: prev.tracks.map((t) => {
        if (t.kind === 'drums') return { ...t, drumKit: pickedKit, drumGrid: shapedDrums, mute: false };
        if (t.id === 'sb_chords') return { ...t, instrument: pickedChordInst, notes: chordNotes, mute: false };
        if (t.id === 'sb_bass') return { ...t, instrument: pickedBassInst, notes: bassNotes, mute: false };
        if (t.id === 'sb_melody') return { ...t, instrument: pickedMelInst, notes: melNotes, mute: false };
        return t;
      }),
    }));
    const vibeWord = energy < 0.38 ? (tr ? 'Sakin' : 'Chill') : energy > 0.72 ? (tr ? 'Enerjik' : 'Hype') : tr ? 'Dengeli' : 'Balanced';
    notify(
      tr
        ? `${vibeWord} havasında yeni ritim, akorlar ve melodi oluşturuldu!`
        : `Generated a fresh ${vibeWord} beat, chords, bass & melody!`,
      'ui'
    );
  };

  const addSandboxTrack = () => {
    const idx = sandboxRef.current.tracks.length;
    const id = `sb_trk_${Math.random().toString(16).slice(2, 7)}`;
    const newTrk: SandboxTrack = {
      id,
      name: `Track ${idx + 1}`,
      kind: 'midi',
      color: EXTRA_TRACK_COLORS[idx % EXTRA_TRACK_COLORS.length],
      instrument: 'piano',
      drumKit: 'rock_studio',
      mute: false,
      solo: false,
      volume: 0.82,
      notes: [],
      drumGrid: [],
    };
    mutateSandbox((prev) => ({ ...prev, tracks: [...prev.tracks, newTrk] }));
    setSelectedTrackId(id);
  };

  const deleteSandboxTrack = (id: string) => {
    const cur = sandboxRef.current;
    if (cur.tracks.length <= 1) return;
    const remaining = cur.tracks.filter((t) => t.id !== id);
    mutateSandbox((prev) => ({ ...prev, tracks: prev.tracks.filter((t) => t.id !== id) }));
    if (selectedTrackId === id && remaining[0]) {
      setSelectedTrackId(remaining[0].id);
    }
  };

  const playOrRecordNote = (pitch: number, velocity = 112) => {
    const cur = sandboxRef.current;
    const sel = cur.tracks.find((t) => t.id === selectedTrackId) || cur.tracks[0];
    const target = sel.kind === 'midi' ? sel : cur.tracks.find((t) => t.kind === 'midi');
    if (!target) return;
    setActivePitch(pitch);
    void jamEngine.playInstrumentNote(target.instrument, pitch, undefined, 0.5, 0.32 * (velocity / 127));
    window.setTimeout(() => setActivePitch((p) => (p === pitch ? null : p)), 160);

    if (recording) {
      const stepsTotal = cur.bars * 16;
      const rawStep = globalStepRef.current >= 0 ? globalStepRef.current : 0;
      const snapped = (Math.round(rawStep / snapSteps) * snapSteps) % stepsTotal;
      updateTrack(target.id, (t) => {
        if (t.notes.some((n) => n.step === snapped && n.pitch === pitch)) return t;
        return {
          ...t,
          mute: false,
          notes: [
            ...t.notes,
            {
              id: `n_${Math.random().toString(16).slice(2, 8)}`,
              step: snapped,
              durationSteps: Math.max(2, snapSteps),
              pitch,
              velocity,
            },
          ],
        };
      });
    }
  };

  const hitDrumPad = (pad: (typeof DRUM_PADS)[number]) => {
    const cur = sandboxRef.current;
    const drumTrack = cur.tracks.find((t) => t.kind === 'drums');
    const kit = drumTrack?.drumKit || 'pop_modern';
    setActivePadId(pad.id);
    void jamEngine.fireDrum(kit, pad.drumKey, 118);
    window.setTimeout(() => setActivePadId((id) => (id === pad.id ? null : id)), 150);

    if (recording && drumTrack && pad.laneIdx !== null) {
      const stepsTotal = cur.bars * 16;
      const rawStep = globalStepRef.current >= 0 ? globalStepRef.current : 0;
      const step = rawStep % stepsTotal;
      const laneIdx = pad.laneIdx;
      updateTrack(drumTrack.id, (t) => ({
        ...t,
        mute: false,
        drumGrid: t.drumGrid.map((row, r) => (r === laneIdx ? row.map((v, s) => (s === step ? true : v)) : row)),
      }));
    }
  };

  const playOrRecordNoteRef = useRef(playOrRecordNote);
  playOrRecordNoteRef.current = playOrRecordNote;

  const dropChordIntoRoll = (degIdx: number) => {
    const ch = diatonicChords[degIdx];
    const target =
      selectedTrack.kind === 'midi'
        ? selectedTrack
        : sandbox.tracks.find((t) => t.id === 'sb_chords') || sandbox.tracks.find((t) => t.kind === 'midi');
    if (!ch || !target) return;

    ch.pitches.forEach((p, idx) => {
      void jamEngine.playInstrumentNote(target.instrument, p, undefined, 0.85, 0.22);
      if (idx === 0) setActivePitch(p);
    });
    window.setTimeout(() => setActivePitch(null), 200);

    const barStart = chordTargetBar * 16;
    const barEnd = barStart + 16;
    updateTrack(target.id, (t) => {
      const kept = t.notes.filter((n) => n.step < barStart || n.step >= barEnd);
      const added: SandboxMidiNote[] = ch.pitches.map((p) => ({
        id: `n_${Math.random().toString(16).slice(2, 8)}`,
        step: barStart,
        durationSteps: 15,
        pitch: p,
        velocity: 92,
      }));
      return { ...t, mute: false, notes: [...kept, ...added] };
    });
    setSelectedTrackId(target.id);
    setChordTargetBar((b) => (b + 1) % sandbox.bars);
  };

  const handleRollClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (selectedTrack.kind !== 'midi') return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const rowIdx = Math.floor(y / ROW_H);
    const pitch = pitchRows[rowIdx];
    if (pitch === undefined) return;
    const rawStep = Math.floor(x / effectiveStepW);
    const step = Math.max(0, Math.min(totalSteps - 1, Math.floor(rawStep / snapSteps) * snapSteps));

    void jamEngine.playInstrumentNote(selectedTrack.instrument, pitch, undefined, 0.42, 0.3);
    updateTrack(selectedTrack.id, (t) => {
      const existing = t.notes.find((n) => n.pitch === pitch && step >= n.step && step < n.step + n.durationSteps);
      if (existing) {
        return { ...t, notes: t.notes.filter((n) => n.id !== existing.id) };
      }
      return {
        ...t,
        notes: [
          ...t.notes,
          { id: `n_${Math.random().toString(16).slice(2, 8)}`, step, durationSteps: Math.max(1, snapSteps), pitch, velocity: 105 },
        ],
      };
    });
  };

  const handleNoteResize = (e: React.MouseEvent, note: SandboxMidiNote) => {
    e.stopPropagation();
    const startX = e.clientX;
    const origDur = note.durationSteps;
    let pushedUndo = false;
    let didDrag = false;
    const onMove = (me: MouseEvent) => {
      const deltaSteps = Math.round((me.clientX - startX) / effectiveStepWRef.current);
      if (Math.abs(me.clientX - startX) > 3) didDrag = true;
      const nextDur = Math.max(1, Math.min(totalSteps - note.step, origDur + deltaSteps));
      if (!pushedUndo && nextDur !== origDur) {
        pushedUndo = true;
        updateTrack(
          selectedTrack.id,
          (t) => ({ ...t, notes: t.notes.map((n) => (n.id === note.id ? { ...n, durationSteps: nextDur } : n)) }),
          true
        );
      } else if (nextDur !== origDur) {
        updateTrack(
          selectedTrack.id,
          (t) => ({ ...t, notes: t.notes.map((n) => (n.id === note.id ? { ...n, durationSteps: nextDur } : n)) }),
          false
        );
      }
    };
    const onUp = () => {
      if (didDrag) {
        justResizedRef.current = true;
        window.setTimeout(() => {
          justResizedRef.current = false;
        }, 80);
      }
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const toggleDrumCell = (laneIdx: number, stepIdx: number) => {
    if (selectedTrack.kind !== 'drums') return;
    const willBeOn = !selectedTrack.drumGrid[laneIdx]?.[stepIdx];
    const keys = ['kick', 'snare', 'chh', 'clap'];
    if (willBeOn) void jamEngine.fireDrum(selectedTrack.drumKit, keys[laneIdx], 112);
    updateTrack(selectedTrack.id, (t) => ({
      ...t,
      drumGrid: t.drumGrid.map((row, r) => (r === laneIdx ? row.map((v, s) => (s === stepIdx ? willBeOn : v)) : row)),
    }));
  };

  // Mount Web MIDI once (browser mode only — desktop uses Rust WinMM MIDI)
  useEffect(() => {
    if (virgoBridge.isDesktop()) return;
    if (typeof navigator === 'undefined' || typeof (navigator as any).requestMIDIAccess !== 'function') return;
    let midiAccess: any = null;
    const onMidi = (ev: any) => {
      const [status, note, velocity] = ev.data || [];
      if ((status & 0xf0) === 0x90 && velocity > 0) playOrRecordNoteRef.current(note, velocity);
    };
    (navigator as any)
      .requestMIDIAccess()
      .then((access: any) => {
        midiAccess = access;
        for (const input of access.inputs.values()) input.onmidimessage = onMidi;
      })
      .catch(() => {});
    return () => {
      if (midiAccess) {
        for (const input of midiAccess.inputs.values()) input.onmidimessage = null;
      }
    };
  }, []);

  // Modal-aware keyboard shortcuts, typing piano & drum pad keys (1-8)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      const daw = useDawStore.getState();
      const ws = useWorkspaceStore.getState();
      if (
        daw.showSettingsModal ||
        daw.showGuideModal ||
        daw.showAnalyzerModal ||
        daw.showProjectModal ||
        ws.showCommandPalette ||
        ws.showChangelogModal ||
        ws.showAiProducer ||
        ws.showFirstSongMission ||
        ws.showCompTempoModal
      ) {
        return;
      }

      const k = e.key.toLowerCase();
      if (e.ctrlKey || e.metaKey) {
        if (k === 'z' && !e.shiftKey) {
          e.preventDefault();
          e.stopPropagation();
          handleUndo();
          return;
        }
        if (k === 'y' || (k === 'z' && e.shiftKey)) {
          e.preventDefault();
          e.stopPropagation();
          handleRedo();
          return;
        }
        if (k === 'r') {
          e.preventDefault();
          e.stopPropagation();
          void toggleRecord();
          return;
        }
        if (k === 'm') {
          e.preventDefault();
          e.stopPropagation();
          updateTrack(selectedTrack.id, (t) => ({ ...t, mute: !t.mute }));
          return;
        }
        return;
      }

      if (e.repeat || e.altKey) return;
      if (e.code === 'Space') {
        e.preventDefault();
        void togglePlay();
        return;
      }
      if (dockOpen && dockTab === 'pads') {
        const matchedPad = DRUM_PADS.find((p) => p.key === k);
        if (matchedPad) {
          e.preventDefault();
          hitDrumPad(matchedPad);
          return;
        }
      }
      if (k === '-') {
        setPianoOctave((o) => Math.max(2, o - 1));
        return;
      }
      if (k === '=' || k === '+') {
        setPianoOctave((o) => Math.min(6, o + 1));
        return;
      }
      const off = PIANO_KEY_OFFSETS[k];
      if (off !== undefined) {
        e.preventDefault();
        playOrRecordNote(pianoOctave * 12 + off, 112);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [playing, recording, pianoOctave, snapSteps, totalSteps, selectedTrack.id, dockOpen, dockTab]);

  // Export sandbox tracks into Pro Studio with safe Append vs Replace modes
  const sendToProStudio = async (mode: 'append' | 'replace') => {
    if (!project) return;
    setShowSendMenu(false);
    try {
      const next = structuredClone(project);
      const totalBeats = sandbox.bars * 4;
      if (mode === 'replace') {
        next.name = `${sandbox.key} ${sandbox.scale} Play Sketch (${sandbox.bars} Bars)`;
      }
      next.transport.bpm = sandbox.bpm;
      next.transport.key = sandbox.key;
      next.transport.scale = sandbox.scale;
      next.transport.song_length_bars = Math.max(next.transport.song_length_bars || 8, sandbox.bars, 8);
      next.transport.loop_start_beat = 0;
      next.transport.loop_end_beat = totalBeats;
      next.transport.loop_enabled = true;

      const mkClipBase = (name: string) => ({
        id: `clip_${Math.random().toString(16).slice(2, 10)}`,
        name,
        type: 'midi' as const,
        start_beat: 0,
        duration_beats: totalBeats,
        offset_beats: 0,
        fade_in_beats: 0,
        fade_out_beats: 0,
        gain: 1,
        use_processed: true,
        waveform_peaks: [],
        pitch_curve: [],
        autotune: {
          enabled: false,
          mode: 'transparent' as const,
          key: null,
          scale: null,
          custom_notes: [],
          retune_speed_ms: 35,
          humanize: 0.35,
          formant_shift_st: 0,
          mix: 1,
        },
        vocal_chain: {
          enabled: false,
          preset_name: 'Pop Glossy Present',
          noise_gate_db: -48,
          de_esser_amount: 0.35,
          eq_hpf_hz: 85,
          eq_warmth_db: 1.5,
          eq_presence_db: 3,
          eq_air_db: 2,
          comp_threshold_db: -18,
          comp_ratio: 4,
          warmth_drive: 0.15,
          reverb_send: 0.22,
          delay_send: 0.12,
          harmony_enabled: false,
          harmony_mode: 'unison_double' as const,
          harmony_mix: 0.3,
          harmony_spread: 0.8,
        },
        voice_changer: { enabled: false, mode: 'off', pitch_shift_st: 0, formant_shift_st: 0, robot_mix: 0, drive: 0 },
        vocaloid_backend: 'diffsinger_onnx' as const,
      });

      const exportedTracks: Track[] = [];
      for (const st of sandbox.tracks) {
        if (st.mute) continue;
        if (st.kind === 'drums') {
          const laneMidi = [36, 38, 42, 39];
          const notes: Array<{ id: string; pitch: number; start_beat: number; duration_beat: number; velocity: number }> = [];
          for (let l = 0; l < 4; l++) {
            for (let s = 0; s < totalSteps; s++) {
              if (st.drumGrid[l]?.[s]) {
                notes.push({
                  id: `dn_${Math.random().toString(16).slice(2, 8)}`,
                  pitch: laneMidi[l],
                  start_beat: s * 0.25,
                  duration_beat: 0.25,
                  velocity: l === 2 ? 84 : 112,
                });
              }
            }
          }
          if (notes.length === 0) continue;
          exportedTracks.push({
            id: `trk_${Math.random().toString(16).slice(2, 10)}`,
            name: st.name,
            type: 'drums',
            bus: 'drums',
            color: st.color,
            volume: st.volume,
            pan: 0,
            mute: false,
            solo: false,
            armed: false,
            send_reverb: 0.1,
            send_delay: 0,
            instrument: {
              engine: 'drums',
              preset_name: st.drumKit,
              drum_kit: st.drumKit,
              sf2_path: null,
              sf2_bank: 0,
              sf2_program: 0,
              sample_path: null,
              sample_root_note: 60,
              synth: buildValidSynthParams('drums'),
            },
            fx: [],
            automation: [],
            clips: [{ ...mkClipBase(st.name), notes }],
          });
        } else {
          if (st.notes.length === 0) continue;
          const meta = SANDBOX_INSTRUMENTS.find((i) => i.id === st.instrument);
          const isSf2 = Boolean(meta && meta.sf2Prog !== null);
          exportedTracks.push({
            id: `trk_${Math.random().toString(16).slice(2, 10)}`,
            name: st.name,
            type: isSf2 ? 'sf2' : 'midi',
            bus: meta?.role === 'bass' ? 'bass' : 'instruments',
            color: st.color,
            volume: st.volume,
            pan: 0,
            mute: false,
            solo: false,
            armed: false,
            send_reverb: meta?.role === 'bass' ? 0.04 : 0.22,
            send_delay: meta?.role === 'bass' ? 0 : 0.12,
            instrument: {
              engine: isSf2 ? 'sf2' : 'synth',
              preset_name: meta?.label || st.name,
              drum_kit: st.drumKit,
              sf2_path: isSf2 ? 'assets/soundfonts/AetherStudio_GM_Starter.sf2' : null,
              sf2_bank: 0,
              sf2_program: meta?.sf2Prog ?? 0,
              sample_path: null,
              sample_root_note: 60,
              synth: buildValidSynthParams(meta?.role === 'bass' ? 'bass' : 'lead'),
            },
            fx: [],
            automation: [],
            clips: [
              {
                ...mkClipBase(st.name),
                notes: st.notes.map((n) => ({
                  id: n.id,
                  pitch: n.pitch,
                  start_beat: n.step * 0.25,
                  duration_beat: Math.max(0.25, n.durationSteps * 0.25),
                  velocity: n.velocity,
                })),
              },
            ],
          });
        }
      }

      if (exportedTracks.length === 0) {
        notify(tr ? 'Gönderilecek aktif (sessize alınmamış) nota veya davul bulunamadı.' : 'No active unmuted notes or drums to send.', 'error');
        return;
      }

      if (mode === 'append') {
        next.tracks = [...next.tracks, ...exportedTracks];
      } else {
        next.tracks = [...exportedTracks, ...next.tracks.filter((t) => t.type === 'audio')];
      }

      jamEngine.stop();
      setPlaying(false);
      setRecording(false);
      await commitProject(
        next,
        `${mode === 'append' ? 'Appended' : 'Sent'} ${sandbox.bars}-bar Play Mode sketch to Pro Studio`,
        true
      );
      notify(
        mode === 'append'
          ? tr
            ? `${exportedTracks.length} Play Mode kanalı mevcut Pro Stüdyo projesine eklendi!`
            : `Appended ${exportedTracks.length} Play Mode tracks to your Pro Studio project!`
          : tr
          ? 'Play Mode kanalların Pro Stüdyoya aktarıldı!'
          : 'Sent your Play Mode sketch to Pro Studio!',
        'ui'
      );
      setUiMode('pro');
    } catch (err) {
      virgoLog.error('play-mode', 'Failed to send Play Mode sketch to Pro Studio', err);
      notify(tr ? 'Pro Stüdyoya aktarım başarısız oldu.' : 'Failed to send sketch to Pro Studio.', 'error');
    }
  };

  const hasExistingProMidiTracks = Boolean(project?.tracks.some((t) => t.type !== 'audio'));

  const handleSendClick = () => {
    if (hasExistingProMidiTracks) {
      setShowSendMenu((v) => !v);
    } else {
      void sendToProStudio('replace');
    }
  };

  const pianoPitches = useMemo(() => Array.from({ length: 24 }, (_, i) => pianoOctave * 12 + i), [pianoOctave]);
  const whitePitches = pianoPitches.filter((p) => !isBlackKey(p));

  return (
    <div className="flex-1 flex flex-col virgo-bg overflow-hidden select-none">
      {/* 1. Sleek Guided Groovebox Header */}
      <div className="virgo-panel border-b border-[var(--v-border)] px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 shrink-0 relative z-30">
        <div className="flex items-center gap-2 flex-wrap" data-tour="jam-play">
          <button
            onClick={() => void togglePlay()}
            className={`px-3.5 py-1.5 rounded-lg font-semibold text-xs flex items-center gap-1.5 transition-all virgo-press shadow-sm ${
              playing
                ? 'bg-[var(--v-primary-yellow)] text-black shadow-[0_0_14px_rgba(250,204,21,0.3)]'
                : 'bg-[var(--v-primary-green)] text-black hover:brightness-110 shadow-[0_0_12px_rgba(74,222,128,0.22)]'
            }`}
          >
            {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            <span>{playing ? (tr ? 'Durdur' : 'Stop') : tr ? 'Oynat' : 'Play'}</span>
          </button>

          <button
            data-tour="jam-rec"
            onClick={() => void toggleRecord()}
            className={`px-3 py-1.5 rounded-lg font-semibold text-xs flex items-center gap-1.5 border transition-all virgo-press ${
              recording
                ? 'bg-rose-600 text-white border-rose-400 animate-pulse shadow-[0_0_14px_rgba(244,63,94,0.4)]'
                : 'bg-[var(--v-surface)] text-rose-400 border-rose-500/35 hover:bg-rose-500/15'
            }`}
            title={tr ? 'Seçili kanala canlı kaydet (Ctrl+R)' : 'Record live piano or drum pads into active track (Ctrl+R)'}
          >
            <Circle className={`w-3 h-3 ${recording ? 'fill-white' : 'fill-rose-400'}`} />
            <span>{recording ? (tr ? 'Kayıtta' : 'Recording') : tr ? 'Kaydet' : 'Record'}</span>
          </button>

          {/* BPM Pill */}
          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--v-surface)] border border-[var(--v-border)] text-xs">
            <span className="text-[var(--v-muted)] text-[10.5px] font-mono inline-flex items-center">
              BPM <HelpTip topicId="bpm-tempo" />
            </span>
            <input
              type="number"
              min={50}
              max={200}
              value={sandbox.bpm}
              onChange={(e) => {
                const bpm = Math.max(50, Math.min(200, Number(e.target.value) || 112));
                mutateSandbox((p) => ({ ...p, bpm }));
              }}
              className="w-11 bg-transparent font-mono font-bold text-[var(--v-primary-yellow)] text-center focus:outline-none"
            />
          </div>

          {/* Key & Scale Pill */}
          <div
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--v-surface)] border border-[var(--v-border)] text-xs"
            data-tour="jam-controls"
          >
            <span className="text-[var(--v-muted)] text-[10.5px] font-mono inline-flex items-center">
              {tr ? 'Ton' : 'Key'} <HelpTip topicId="key-and-scale" />
            </span>
            <select
              value={sandbox.key}
              onChange={(e) => mutateSandbox((p) => ({ ...p, key: e.target.value }))}
              className="bg-transparent text-[var(--v-primary-green)] font-mono font-bold focus:outline-none cursor-pointer"
            >
              {NOTE_NAMES.map((k) => (
                <option key={k} value={k} style={{ background: 'var(--v-panel)', color: 'var(--v-text)' }}>
                  {k}
                </option>
              ))}
            </select>
            <select
              value={sandbox.scale}
              onChange={(e) => mutateSandbox((p) => ({ ...p, scale: e.target.value }))}
              className="bg-transparent text-[var(--v-text)] focus:outline-none cursor-pointer max-w-[124px]"
            >
              {Object.entries(SCALE_LABELS).map(([k, lbl]) => (
                <option key={k} value={k} style={{ background: 'var(--v-panel)', color: 'var(--v-text)' }}>
                  {lbl}
                </option>
              ))}
            </select>
          </div>

          {/* Bar Length Pill */}
          <div className="flex items-center gap-0.5 bg-[var(--v-surface)] p-0.5 rounded-lg border border-[var(--v-border)] text-xs">
            {([1, 2, 4, 8] as const).map((b) => (
              <button
                key={b}
                onClick={() => changeBars(b)}
                className={`px-2 py-0.5 rounded-md font-mono text-[11px] transition-all virgo-press ${
                  sandbox.bars === b
                    ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] font-semibold shadow-sm'
                    : 'text-[var(--v-muted)] hover:text-[var(--v-text)]'
                }`}
              >
                {b} {tr ? 'Ölçü' : b === 1 ? 'Bar' : 'Bars'}
              </button>
            ))}
          </div>

          {/* Master Volume (since Pro TransportBar is hidden in Play Mode) */}
          <div
            className="hidden md:flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--v-surface)] border border-[var(--v-border)]"
            title={`${tr ? 'Ana Ses Seviyesi' : 'Master Output Volume'}: ${Math.round(masterVol * 100)}%`}
          >
            <Volume2 className="w-3.5 h-3.5 text-[var(--v-primary-green)] shrink-0" />
            <input
              type="range"
              min={0}
              max={1.25}
              step={0.02}
              value={masterVol}
              onChange={(e) => {
                const v = Number(e.target.value);
                setMasterVol(v);
                void updateTransport({ master_volume: v });
              }}
              className="studio-fader w-16"
            />
          </div>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {/* Vibe / Energy Slider + Surprise Me */}
          <div
            className="flex items-center gap-1.5 px-2 py-1 rounded-lg bg-[var(--v-surface)] border border-[var(--v-border)] text-[11px]"
            title={tr ? 'Sürpriz Yap! için enerji / hava ayarı (Sakin → Enerjik)' : 'Vibe / Energy level for Surprise Me! (Chill → Hype)'}
          >
            <Flame className="w-3.5 h-3.5 text-[var(--v-support-pink)] shrink-0" />
            <span className="text-[10px] text-[var(--v-muted)] hidden xl:inline">{tr ? 'Sakin' : 'Chill'}</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={energy}
              onChange={(e) => setEnergy(Number(e.target.value))}
              className="studio-fader w-16"
            />
            <span className="text-[10px] text-[var(--v-primary-yellow)] font-semibold hidden xl:inline">
              {tr ? 'Enerjik' : 'Hype'}
            </span>
          </div>

          <button
            onClick={surpriseMe}
            className="studio-btn py-1 px-2.5 border-[var(--v-support-pink)]/50 text-[var(--v-primary-yellow)]"
            title={tr ? 'Seçtiğin enerjiye göre taze ritim, akor ve melodi üret' : 'Generate a fresh beat, chords, bass & melody matching your Vibe slider'}
          >
            <Dices className="w-3.5 h-3.5 text-[var(--v-support-pink)]" />
            <span>{tr ? 'Sürpriz Yap!' : 'Surprise Me'}</span>
          </button>

          <button
            onClick={() => startTour('play')}
            className="studio-btn py-1 px-2"
            title={tr ? 'Play Mode rehber turunu başlat' : 'Start Play Mode interactive walkthrough'}
          >
            <Compass className="w-3.5 h-3.5 text-[var(--v-primary-green)]" />
            <span className="hidden lg:inline">{tr ? 'Tur' : 'Tour'}</span>
          </button>

          <button
            onClick={() => setTutorialOpen((v) => !v)}
            className={`studio-btn py-1 px-2 ${tutorialOpen ? 'studio-btn-active' : ''}`}
            title={tr ? '5 Adımda İlk Şarkı Dersi' : '5-Step Build Your First Track Tutorial'}
          >
            <GraduationCap className="w-3.5 h-3.5 text-[var(--v-primary-green)]" />
            <span className="hidden lg:inline">{tr ? 'Ders' : 'Guide'}</span>
          </button>

          <button
            onClick={resetSketch}
            className="studio-btn py-1 px-2"
            title={tr ? 'Taslağı sıfırla (Ctrl+Z ile geri alınabilir)' : 'Reset Play Mode to a fresh sketch (Ctrl+Z undoable)'}
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>

          {/* Safe Send to Pro Studio Button + Append/Replace Popover */}
          <div ref={sendMenuRef} className="relative">
            <button
              data-tour="jam-save"
              onClick={handleSendClick}
              className="studio-btn-primary py-1.5 px-3 text-xs font-semibold flex items-center gap-1.5 virgo-press"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{tr ? 'Pro Stüdyoya Gönder' : 'Send to Pro Studio'}</span>
              {hasExistingProMidiTracks && <ChevronDown className="w-3 h-3 opacity-80" />}
            </button>
            {showSendMenu && (
              <div className="absolute right-0 top-full mt-1.5 w-64 rounded-xl virgo-panel border border-[var(--v-border)] shadow-2xl p-1.5 z-50 virgo-modal-enter">
                <div className="text-[10px] font-mono uppercase tracking-wider text-[var(--v-muted)] px-2.5 py-1">
                  {tr ? 'Pro Stüdyo Aktarım Modu' : 'Send to Pro Studio'}
                </div>
                <button
                  onClick={() => void sendToProStudio('append')}
                  className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-[var(--v-elevated)] transition-colors flex items-start gap-2.5"
                >
                  <Layers className="w-4 h-4 text-[var(--v-primary-green)] shrink-0 mt-0.5" />
                  <div>
                    <div className="text-xs font-semibold text-[var(--v-text)]">
                      {tr ? 'Mevcut Kanallara Ekle (Güvenli)' : 'Append to Project (Safe)'}
                    </div>
                    <div className="text-[10px] text-[var(--v-muted)]">
                      {tr ? 'Pro Stüdyodaki mevcut kanalları koruyarak yenilerini ekler' : 'Keeps existing Pro Studio tracks and adds this sketch'}
                    </div>
                  </div>
                </button>
                <button
                  onClick={() => void sendToProStudio('replace')}
                  className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-[var(--v-elevated)] transition-colors flex items-start gap-2.5"
                >
                  <Replace className="w-4 h-4 text-[var(--v-primary-yellow)] shrink-0 mt-0.5" />
                  <div>
                    <div className="text-xs font-semibold text-[var(--v-text)]">
                      {tr ? 'MIDI/Davul Kanallarını Değiştir' : 'Replace MIDI & Drum Tracks'}
                    </div>
                    <div className="text-[10px] text-[var(--v-muted)]">
                      {tr ? 'Vokal/ses kanallarını korur, enstrümanları taslakla değiştirir' : 'Keeps recorded audio vocals, replaces synth/drum tracks'}
                    </div>
                  </div>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Optional Interactive 5-Step "Build Your First Track" Tutorial Bar */}
      {tutorialOpen && (
        <div className="px-4 py-2.5 virgo-card border-b border-[var(--v-primary-green)]/50 shrink-0 space-y-2 virgo-modal-enter">
          <div className="flex items-center justify-between text-xs">
            <span className="font-bold text-[var(--v-primary-yellow)] flex items-center gap-1.5">
              <GraduationCap className="w-4 h-4 text-[var(--v-primary-green)]" />
              {tr ? 'Etkileşimli Ders: Mini-DAW ile İlk Parçanı Yap (5 Adım)' : 'Interactive Tutorial: Build Your First Track (5 Steps)'}
            </span>
            <button onClick={() => setTutorialOpen(false)} className="text-[var(--v-muted)] hover:text-[var(--v-text)]">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-5 gap-2 text-[11px]">
            {[
              {
                done: playing,
                title: tr ? '1. Oynat' : '1. Press Play',
                desc: tr ? 'Oynat (Space) bas ve döngüyü dinle.' : 'Press Play (Space) to hear the loop.',
                action: () => {
                  if (!playing) void togglePlay();
                },
              },
              {
                done:
                  (sandbox.tracks.find((t) => t.kind === 'drums')?.drumGrid[0]?.filter(Boolean).length || 0) > 0 &&
                  selectedTrack.kind === 'drums',
                title: tr ? '2. Davul Kanalı' : '2. Edit Drums',
                desc: tr ? 'Davulları aç, adım veya pad ile vuruş ekle.' : 'Click Drums track & toggle hits or tap Drum Pads.',
                action: () => {
                  setSelectedTrackId('sb_drums');
                  setDockOpen(true);
                  setDockTab('pads');
                },
              },
              {
                done: (sandbox.tracks.find((t) => t.id === 'sb_chords')?.notes.length || 0) > 0 && dockTab === 'chords',
                title: tr ? '3. Akor Ekle' : '3. Drop Chords',
                desc: tr ? '7 Akor Seçici ile ölçülere akor bırak.' : 'Open 7-Chord Picker & drop chords onto bars.',
                action: () => {
                  setSelectedTrackId('sb_chords');
                  setDockOpen(true);
                  setDockTab('chords');
                },
              },
              {
                done: (sandbox.tracks.find((t) => t.id === 'sb_melody')?.notes.length || 0) > 0,
                title: tr ? '4. Melodi Çiz / Kaydet' : '4. Draw / Record Melody',
                desc: tr ? 'MIDI Roll üzerinde tıkla veya Piyano ile kaydet.' : 'Click MIDI Roll or Record live with Piano.',
                action: () => {
                  setSelectedTrackId('sb_melody');
                  setDockOpen(true);
                  setDockTab('keyboard');
                },
              },
              {
                done: false,
                title: tr ? '5. Pro Stüdyoya Gönder' : '5. Send to Pro Studio',
                desc: tr ? 'Miks, vokal ve mastering için aktar!' : 'Export into full Pro Studio tracks!',
                action: () => handleSendClick(),
              },
            ].map((s, idx) => (
              <button
                key={idx}
                onClick={s.action}
                className={`p-2 rounded-lg border text-left transition-all virgo-press ${
                  s.done
                    ? 'bg-emerald-500/15 border-emerald-400/70 text-[var(--v-text)]'
                    : 'bg-[var(--v-surface)] border-[var(--v-border)] text-[var(--v-text)] hover:border-[var(--v-primary-yellow)]/60'
                }`}
              >
                <div className="font-semibold flex items-center gap-1">
                  <CheckCircle2 className={`w-3.5 h-3.5 shrink-0 ${s.done ? 'text-emerald-400' : 'text-[var(--v-muted)]'}`} />
                  <span>{s.title}</span>
                </div>
                <div className="text-[10px] text-[var(--v-muted)] mt-0.5">{s.desc}</div>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 2. Upper Mini-DAW Track Lanes */}
      <div
        data-tour="jam-timeline"
        className="h-[26%] min-h-[140px] max-h-[240px] border-b border-[var(--v-border)] flex flex-col overflow-hidden shrink-0"
      >
        <div className="flex bg-[var(--v-surface)] border-b border-[var(--v-border)] text-[10px] font-mono text-[var(--v-muted)] shrink-0">
          <div className="w-52 sm:w-56 lg:w-64 shrink-0 px-3 py-1 border-r border-[var(--v-border)] flex items-center justify-between">
            <span>{tr ? 'KANALLAR (Açmak için tıkla)' : 'TRACKS (Click to edit)'}</span>
            <button
              onClick={addSandboxTrack}
              className="text-[var(--v-primary-green)] hover:brightness-125 flex items-center gap-0.5 font-semibold"
              title={tr ? 'Yeni MIDI kanalı ekle' : 'Add a new MIDI track'}
            >
              <Plus className="w-3 h-3" /> {tr ? 'Ekle' : 'Add'}
            </button>
          </div>
          <div className="flex-1 grid" style={{ gridTemplateColumns: `repeat(${sandbox.bars}, minmax(0, 1fr))` }}>
            {Array.from({ length: sandbox.bars }).map((_, b) => (
              <button
                key={b}
                onClick={() => setChordTargetBar(b)}
                className={`px-2 py-1 text-left border-r border-[var(--v-border)]/50 last:border-r-0 transition-colors ${
                  chordTargetBar === b ? 'text-[var(--v-primary-yellow)] font-bold bg-[var(--v-elevated)]/40' : 'hover:text-[var(--v-text)]'
                }`}
              >
                {tr ? `Ölçü ${b + 1}` : `Bar ${b + 1}`}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-[var(--v-border)]/45">
          {sandbox.tracks.map((trk) => {
            const isSel = trk.id === selectedTrack.id;
            return (
              <div
                key={trk.id}
                onClick={() => setSelectedTrackId(trk.id)}
                className={`flex items-stretch cursor-pointer transition-colors ${
                  isSel ? 'bg-[var(--v-elevated)]/85' : 'hover:bg-[var(--v-surface)]/70'
                }`}
              >
                <div className="w-52 sm:w-56 lg:w-64 shrink-0 px-2.5 py-1.5 border-r border-[var(--v-border)] flex items-center justify-between gap-1.5 relative">
                  <div
                    className="absolute left-0 top-0 bottom-0 w-[3px]"
                    style={{
                      backgroundColor: trk.color,
                      boxShadow: isSel ? `0 0 8px ${trk.color}` : 'none',
                    }}
                  />
                  <div className="min-w-0 pl-1.5 flex-1">
                    <div className="text-xs font-semibold text-[var(--v-text)] truncate flex items-center gap-1.5">
                      {trk.kind === 'drums' ? (
                        <Drum className="w-3 h-3 text-emerald-400 shrink-0" />
                      ) : (
                        <Music2 className="w-3 h-3 shrink-0" style={{ color: trk.color }} />
                      )}
                      <span className="truncate">{trk.name}</span>
                    </div>
                    <select
                      onClick={(e) => e.stopPropagation()}
                      value={trk.kind === 'drums' ? trk.drumKit : trk.instrument}
                      onChange={(e) => {
                        const val = e.target.value;
                        updateTrack(trk.id, (t) =>
                          t.kind === 'drums' ? { ...t, drumKit: val } : { ...t, instrument: val as SandboxInstrumentId }
                        );
                        previewTrackSound(
                          trk.kind === 'drums' ? { ...trk, drumKit: val } : { ...trk, instrument: val as SandboxInstrumentId }
                        );
                      }}
                      title={tr ? 'Enstrüman veya davul setini değiştir' : 'Change instrument or drum kit'}
                      className="mt-0.5 text-[10px] text-[var(--v-text)] bg-[var(--v-surface)] border border-[var(--v-border)] hover:border-[var(--v-primary-yellow)]/60 rounded px-1.5 py-0.5 focus:outline-none cursor-pointer max-w-[144px] truncate"
                    >
                      {trk.kind === 'drums'
                        ? DRUM_KIT_OPTIONS.map((d) => (
                            <option key={d.id} value={d.id} style={{ background: 'var(--v-panel)', color: 'var(--v-text)' }}>
                              {d.label}
                            </option>
                          ))
                        : SANDBOX_INSTRUMENTS.map((i) => (
                            <option key={i.id} value={i.id} style={{ background: 'var(--v-panel)', color: 'var(--v-text)' }}>
                              {i.label}
                            </option>
                          ))}
                    </select>
                  </div>

                  <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                    <button
                      onClick={() => updateTrack(trk.id, (t) => ({ ...t, mute: !t.mute }))}
                      className={`w-5 h-5 rounded text-[9px] font-bold border transition-all ${
                        trk.mute
                          ? 'bg-amber-400 text-black border-amber-300 shadow-[0_0_6px_rgba(251,191,36,0.4)]'
                          : 'bg-[var(--v-surface)] border-[var(--v-border)] text-[var(--v-muted)] hover:text-[var(--v-text)]'
                      }`}
                      title="Mute"
                    >
                      M
                    </button>
                    <button
                      onClick={() => updateTrack(trk.id, (t) => ({ ...t, solo: !t.solo }))}
                      className={`w-5 h-5 rounded text-[9px] font-bold border transition-all ${
                        trk.solo
                          ? 'bg-sky-400 text-black border-sky-300 shadow-[0_0_6px_rgba(56,189,248,0.4)]'
                          : 'bg-[var(--v-surface)] border-[var(--v-border)] text-[var(--v-muted)] hover:text-[var(--v-text)]'
                      }`}
                      title="Solo"
                    >
                      S
                    </button>
                    {sandbox.tracks.length > 1 && (
                      <button
                        onClick={() => deleteSandboxTrack(trk.id)}
                        className="p-0.5 text-[var(--v-muted)] hover:text-rose-400 transition-colors"
                        title={tr ? 'Kanalı sil' : 'Delete track'}
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Multi-Bar Clip Overview */}
                <div className={`flex-1 relative h-11 overflow-hidden ${trk.mute ? 'opacity-35' : ''}`}>
                  <div
                    className="absolute inset-0 grid pointer-events-none"
                    style={{ gridTemplateColumns: `repeat(${sandbox.bars}, minmax(0, 1fr))` }}
                  >
                    {Array.from({ length: sandbox.bars }).map((_, b) => (
                      <div key={b} className="border-r border-[var(--v-border)]/35 last:border-r-0" />
                    ))}
                  </div>

                  {trk.kind === 'drums' ? (
                    <div className="absolute inset-x-1 inset-y-1.5 flex items-center gap-[1px]">
                      {Array.from({ length: totalSteps }).map((_, s) => {
                        const hit =
                          trk.drumGrid[0]?.[s] || trk.drumGrid[1]?.[s] || trk.drumGrid[2]?.[s] || trk.drumGrid[3]?.[s];
                        return (
                          <div key={s} className="flex-1 h-full flex items-center">
                            {hit && <div className="w-full h-3 rounded-[1px]" style={{ backgroundColor: trk.color }} />}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="absolute inset-1 rounded bg-[var(--v-surface)]/55 border border-[var(--v-border)]/45 overflow-hidden">
                      {trk.notes.map((n) => {
                        const leftPct = (n.step / totalSteps) * 100;
                        const widthPct = Math.max(1.2, (n.durationSteps / totalSteps) * 100);
                        const topPct = Math.max(5, Math.min(88, ((84 - n.pitch) / 56) * 100));
                        return (
                          <div
                            key={n.id}
                            className="absolute h-1.5 rounded-[1px]"
                            style={{
                              left: `${leftPct}%`,
                              width: `${widthPct}%`,
                              top: `${topPct}%`,
                              backgroundColor: trk.color,
                            }}
                          />
                        );
                      })}
                    </div>
                  )}

                  {playing && globalStep >= 0 && (
                    <div
                      className="absolute top-0 bottom-0 w-0.5 bg-[var(--v-primary-yellow)] pointer-events-none z-10 shadow-[0_0_8px_var(--v-primary-yellow)]"
                      style={{ left: `${(globalStep / totalSteps) * 100}%` }}
                    />
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* 3. Center Active Track MIDI Roll / Drum Roll */}
      <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
        <div className="virgo-panel border-b border-[var(--v-border)] px-3.5 py-1.5 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-bold flex items-center gap-1.5" style={{ color: selectedTrack.color }}>
              {selectedTrack.kind === 'drums' ? <Drum className="w-3.5 h-3.5" /> : <Music2 className="w-3.5 h-3.5" />}
              {selectedTrack.name}
            </span>

            <div className="flex items-center gap-1.5 bg-[var(--v-surface)] px-2 py-0.5 rounded-lg border border-[var(--v-border)]">
              <span className="text-[10px] font-semibold uppercase tracking-wide text-[var(--v-primary-yellow)]">
                {selectedTrack.kind === 'drums' ? (tr ? 'Davul:' : 'Kit:') : tr ? 'Ses:' : 'Sound:'}
              </span>
              <select
                value={selectedTrack.kind === 'drums' ? selectedTrack.drumKit : selectedTrack.instrument}
                onChange={(e) => {
                  const val = e.target.value;
                  updateTrack(selectedTrack.id, (t) =>
                    t.kind === 'drums' ? { ...t, drumKit: val } : { ...t, instrument: val as SandboxInstrumentId }
                  );
                  previewTrackSound(
                    selectedTrack.kind === 'drums'
                      ? { ...selectedTrack, drumKit: val }
                      : { ...selectedTrack, instrument: val as SandboxInstrumentId }
                  );
                }}
                className="bg-transparent text-[var(--v-text)] font-semibold text-[11px] focus:outline-none cursor-pointer max-w-[165px]"
              >
                {selectedTrack.kind === 'drums'
                  ? DRUM_KIT_OPTIONS.map((d) => (
                      <option key={d.id} value={d.id} style={{ background: 'var(--v-panel)', color: 'var(--v-text)' }}>
                        {d.label}
                      </option>
                    ))
                  : SANDBOX_INSTRUMENTS.map((i) => (
                      <option key={i.id} value={i.id} style={{ background: 'var(--v-panel)', color: 'var(--v-text)' }}>
                        {i.label}
                      </option>
                    ))}
              </select>
              <button
                onClick={() => previewTrackSound(selectedTrack)}
                className="px-1.5 py-0.5 rounded bg-[var(--v-elevated)] hover:brightness-110 text-[var(--v-primary-green)] text-[10px] font-semibold flex items-center gap-0.5 virgo-press"
                title={tr ? 'Seçili enstrümanın sesini dinle' : 'Preview this sound'}
              >
                <Volume2 className="w-3 h-3" /> {tr ? 'Dinle' : 'Test'}
              </button>
              <input
                type="range"
                min={0}
                max={1.15}
                step={0.02}
                value={selectedTrack.volume}
                onChange={(e) => updateTrack(selectedTrack.id, (t) => ({ ...t, volume: Number(e.target.value) }), false)}
                className="studio-fader w-14 hidden sm:block"
                title={`${tr ? 'Kanal Sesi' : 'Track Volume'}: ${Math.round(selectedTrack.volume * 100)}%`}
              />
            </div>

            {selectedTrack.kind === 'midi' && (
              <>
                <div className="flex items-center gap-0.5 bg-[var(--v-surface)] p-0.5 rounded-lg border border-[var(--v-border)]">
                  <button
                    onClick={() => setScaleNotesOnly(true)}
                    className={`px-2 py-0.5 rounded text-[11px] transition-colors ${
                      scaleNotesOnly
                        ? 'bg-[var(--v-elevated)] text-[var(--v-primary-green)] font-semibold'
                        : 'text-[var(--v-muted)] hover:text-[var(--v-text)]'
                    }`}
                  >
                    {tr ? 'Gam Notaları' : 'Scale Lock'}
                  </button>
                  <button
                    onClick={() => setScaleNotesOnly(false)}
                    className={`px-2 py-0.5 rounded text-[11px] transition-colors ${
                      !scaleNotesOnly
                        ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] font-semibold'
                        : 'text-[var(--v-muted)] hover:text-[var(--v-text)]'
                    }`}
                  >
                    {tr ? '12 Nota' : 'Chromatic'}
                  </button>
                </div>

                <div className="flex items-center gap-1">
                  <span className="text-[11px] text-[var(--v-muted)] inline-flex items-center">
                    Snap <HelpTip topicId="piano-roll-snap" />
                  </span>
                  {([4, 2, 1] as const).map((q) => (
                    <button
                      key={q}
                      onClick={() => setSnapSteps(q)}
                      className={`studio-btn py-0.5 px-1.5 font-mono text-[10.5px] ${snapSteps === q ? 'studio-btn-active' : ''}`}
                    >
                      {q === 4 ? '1/4' : q === 2 ? '1/8' : '1/16'}
                    </button>
                  ))}
                </div>
              </>
            )}

            {selectedTrack.kind === 'drums' && (
              <div className="flex items-center gap-1">
                {(
                  [
                    ['pop', 'Pop / Rock'],
                    ['four_floor', '4-on-Floor'],
                    ['hiphop', 'Hip-Hop'],
                    ['empty', tr ? 'Temizle' : 'Clear'],
                  ] as const
                ).map(([tpl, lbl]) => (
                  <button
                    key={tpl}
                    onClick={() => updateTrack(selectedTrack.id, (t) => ({ ...t, drumGrid: createDrumGrid(sandbox.bars, tpl) }))}
                    className="studio-btn py-0.5 text-[11px]"
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              onClick={handleUndo}
              disabled={historyCounts.undo === 0}
              className="studio-btn py-0.5 text-[11px] disabled:opacity-35"
              title={tr ? 'Geri Al (Ctrl+Z)' : 'Undo (Ctrl+Z)'}
            >
              <Undo2 className="w-3 h-3" /> {tr ? 'Geri' : 'Undo'}
            </button>
            <button
              onClick={handleRedo}
              disabled={historyCounts.redo === 0}
              className="studio-btn py-0.5 text-[11px] disabled:opacity-35"
              title={tr ? 'İleri Al (Ctrl+Y)' : 'Redo (Ctrl+Y)'}
            >
              <Redo2 className="w-3 h-3" />
            </button>
            {selectedTrack.kind === 'midi' && (
              <button
                onClick={() => updateTrack(selectedTrack.id, (t) => ({ ...t, notes: [] }))}
                disabled={selectedTrack.notes.length === 0}
                className="studio-btn py-0.5 text-[11px] hover:text-rose-400 disabled:opacity-35"
              >
                <Trash2 className="w-3 h-3" /> {tr ? 'Temizle' : 'Clear'}
              </button>
            )}
            <input
              type="range"
              min={14}
              max={72}
              value={Math.min(72, effectiveStepW)}
              onChange={(e) => setStepWidthPx(Number(e.target.value))}
              className="studio-fader w-16"
              title={tr ? 'Yatay Yakınlaştırma (Ctrl + Tekerlek)' : 'Horizontal Zoom (Ctrl + Scroll)'}
            />
          </div>
        </div>

        {/* Scrollable Roll Canvas */}
        <div ref={rollScrollRef} className="flex-1 overflow-auto relative virgo-canvas">
          {selectedTrack.kind === 'midi' ? (
            <div className="flex min-w-max">
              {/* Left Sticky Piano Keys */}
              <div className="w-16 shrink-0 sticky left-0 z-20 virgo-panel border-r border-[var(--v-border)]">
                <div className="h-6 border-b border-[var(--v-border)] bg-[var(--v-surface)]" />
                {pitchRows.map((p) => {
                  const black = isBlackKey(p);
                  const root = isRootPitch(p, sandbox.key);
                  const inScale = isPitchInScale(p, sandbox.key, sandbox.scale);
                  return (
                    <button
                      key={p}
                      onMouseDown={() => void jamEngine.playInstrumentNote(selectedTrack.instrument, p, undefined, 0.4, 0.3)}
                      style={{ height: ROW_H }}
                      className={`w-full px-2 flex items-center justify-between text-[10px] font-mono border-b border-[var(--v-border-soft)] active:bg-[var(--v-primary-yellow)] active:text-black transition-colors ${
                        root
                          ? 'bg-emerald-500/20 text-[var(--v-primary-green)] font-bold'
                          : black
                          ? 'bg-[var(--v-bg)] text-[var(--v-muted)]'
                          : 'bg-[var(--v-surface)] text-[var(--v-text)]'
                      }`}
                    >
                      <span>{midiToNoteName(p)}</span>
                      {inScale && <span className={`w-1.5 h-1.5 rounded-full ${root ? 'bg-emerald-400' : 'bg-sky-400/65'}`} />}
                    </button>
                  );
                })}
              </div>

              {/* Right Multi-Bar MIDI Grid */}
              <div className="flex flex-col" style={{ width: gridWidth }}>
                <div className="h-6 sticky top-0 z-10 virgo-panel border-b border-[var(--v-border)] relative flex">
                  {Array.from({ length: sandbox.bars }).map((_, b) => (
                    <div
                      key={b}
                      style={{ width: 16 * effectiveStepW }}
                      className="h-full border-r border-[var(--v-border)] px-2 flex items-center text-[10px] font-mono text-[var(--v-muted)]"
                    >
                      {tr ? `Ölçü ${b + 1}` : `Bar ${b + 1}`}
                    </div>
                  ))}
                  {playing && globalStep >= 0 && (
                    <div
                      className="absolute top-0 bottom-0 w-0.5 bg-[var(--v-primary-yellow)]"
                      style={{ left: globalStep * effectiveStepW }}
                    />
                  )}
                </div>

                <div
                  onClick={handleRollClick}
                  className="relative cursor-crosshair select-none"
                  style={{ width: gridWidth, height: pitchRows.length * ROW_H }}
                >
                  {pitchRows.map((p, idx) => {
                    const root = isRootPitch(p, sandbox.key);
                    const inScale = isPitchInScale(p, sandbox.key, sandbox.scale);
                    return (
                      <div
                        key={p}
                        className={`absolute left-0 right-0 border-b border-[var(--v-border-soft)] ${
                          root ? 'bg-emerald-500/[0.08]' : inScale ? 'bg-[var(--v-surface)]/30' : 'bg-transparent'
                        }`}
                        style={{ top: idx * ROW_H, height: ROW_H }}
                      />
                    );
                  })}

                  {Array.from({ length: totalSteps }).map((_, s) => {
                    const isBar = s % 16 === 0;
                    const isBeat = s % 4 === 0;
                    return (
                      <div
                        key={s}
                        className="absolute top-0 bottom-0 pointer-events-none"
                        style={{
                          left: s * effectiveStepW,
                          borderLeft: isBar
                            ? '1px solid rgba(148,163,184,0.38)'
                            : isBeat
                            ? '1px solid rgba(100,116,139,0.24)'
                            : '1px solid rgba(100,116,139,0.1)',
                        }}
                      />
                    );
                  })}

                  {selectedTrack.notes.map((n) => {
                    const rowIdx = pitchRows.indexOf(n.pitch);
                    if (rowIdx < 0) return null;
                    return (
                      <div
                        key={n.id}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (justResizedRef.current) return;
                          updateTrack(selectedTrack.id, (t) => ({ ...t, notes: t.notes.filter((x) => x.id !== n.id) }));
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          updateTrack(selectedTrack.id, (t) => ({ ...t, notes: t.notes.filter((x) => x.id !== n.id) }));
                        }}
                        className="absolute rounded-[4px] border border-white/55 flex items-center justify-between px-1 text-[9.5px] font-mono text-black font-bold group cursor-pointer shadow-sm hover:brightness-110 transition-all"
                        style={{
                          left: n.step * effectiveStepW + 1,
                          top: rowIdx * ROW_H + 1,
                          width: Math.max(12, n.durationSteps * effectiveStepW - 2),
                          height: ROW_H - 2,
                          backgroundColor: selectedTrack.color,
                        }}
                        title={`${midiToNoteName(n.pitch)} (Click to erase · Drag right edge to resize)`}
                      >
                        <span className="truncate pointer-events-none">{midiToNoteName(n.pitch)}</span>
                        <div
                          onMouseDown={(e) => handleNoteResize(e, n)}
                          onClick={(e) => e.stopPropagation()}
                          className="w-2.5 h-full cursor-ew-resize bg-black/25 opacity-0 group-hover:opacity-100 rounded-r-[3px] shrink-0"
                        />
                      </div>
                    );
                  })}

                  {playing && globalStep >= 0 && (
                    <div
                      className="absolute top-0 bottom-0 w-0.5 bg-[var(--v-primary-yellow)] pointer-events-none z-10 shadow-[0_0_8px_var(--v-primary-yellow)]"
                      style={{ left: globalStep * effectiveStepW }}
                    />
                  )}
                </div>
              </div>
            </div>
          ) : (
            /* Multi-Bar Drum Roll */
            <div className="p-4 min-w-max space-y-2.5">
              <div className="flex items-center gap-2">
                <span className="w-16 shrink-0" />
                <div className="flex" style={{ width: gridWidth }}>
                  {Array.from({ length: sandbox.bars }).map((_, b) => (
                    <div
                      key={b}
                      style={{ width: 16 * effectiveStepW }}
                      className="text-[10px] font-mono text-[var(--v-primary-yellow)] font-bold pl-1 border-l border-[var(--v-border)]"
                    >
                      {tr ? `Ölçü ${b + 1}` : `Bar ${b + 1}`}
                    </div>
                  ))}
                </div>
              </div>
              {[
                { label: 'Kick', color: '#4ade80' },
                { label: 'Snare', color: '#facc15' },
                { label: 'Hi-Hat', color: '#38bdf8' },
                { label: 'Clap', color: '#f472b6' },
              ].map((row, laneIdx) => (
                <div key={row.label} className="flex items-center gap-2">
                  <span className="w-16 text-xs font-mono text-[var(--v-text)] text-right shrink-0 font-semibold">
                    {row.label}
                  </span>
                  <div className="flex gap-[2px]" style={{ width: gridWidth }}>
                    {Array.from({ length: totalSteps }).map((_, s) => {
                      const on = Boolean(selectedTrack.drumGrid[laneIdx]?.[s]);
                      const isNow = playing && globalStep === s;
                      const isBar = s % 16 === 0;
                      const isBeat = s % 4 === 0;
                      return (
                        <button
                          key={s}
                          onClick={() => toggleDrumCell(laneIdx, s)}
                          style={{
                            width: Math.max(12, effectiveStepW - 2),
                            backgroundColor: on
                              ? row.color
                              : isBeat
                              ? 'var(--v-elevated)'
                              : 'var(--v-surface)',
                            borderColor: isNow
                              ? '#ffffff'
                              : on
                              ? '#ffffff88'
                              : isBar
                              ? 'var(--v-primary-yellow)'
                              : 'var(--v-border)',
                          }}
                          className={`h-9 rounded-[4px] border transition-all shrink-0 virgo-press ${
                            isNow && on ? 'scale-y-105 shadow-[0_0_10px_rgba(255,255,255,0.45)]' : ''
                          }`}
                        />
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 4. Collapsible 3-Tab Groovebox Performance Dock (Piano | 7-Chord Picker | Live Drum Pads) */}
      <div className="virgo-panel border-t border-[var(--v-border)] shrink-0" data-tour="jam-pads">
        <div className="px-3.5 py-1.5 flex items-center justify-between gap-2 bg-[var(--v-surface)] border-b border-[var(--v-border)]/70 text-xs">
          <div className="flex items-center gap-1">
            <button
              onClick={() => {
                setDockTab('keyboard');
                setDockOpen(true);
              }}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold flex items-center gap-1.5 transition-all virgo-press ${
                dockOpen && dockTab === 'keyboard'
                  ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] shadow-sm'
                  : 'text-[var(--v-muted)] hover:text-[var(--v-text)]'
              }`}
            >
              <Piano className="w-3.5 h-3.5" /> {tr ? 'Canlı Piyano' : 'Live Piano'}
            </button>
            <button
              onClick={() => {
                setDockTab('chords');
                setDockOpen(true);
              }}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold flex items-center gap-1.5 transition-all virgo-press ${
                dockOpen && dockTab === 'chords'
                  ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] shadow-sm'
                  : 'text-[var(--v-muted)] hover:text-[var(--v-text)]'
              }`}
            >
              <Music2 className="w-3.5 h-3.5" /> {tr ? '7 Akor Seçici' : '7-Chord Picker'}
            </button>
            <button
              onClick={() => {
                setDockTab('pads');
                setDockOpen(true);
              }}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold flex items-center gap-1.5 transition-all virgo-press ${
                dockOpen && dockTab === 'pads'
                  ? 'bg-[var(--v-elevated)] text-[var(--v-primary-green)] shadow-sm'
                  : 'text-[var(--v-muted)] hover:text-[var(--v-text)]'
              }`}
            >
              <Grid2x2 className="w-3.5 h-3.5" /> {tr ? 'Davul Pedleri (1–8)' : 'Drum Pads (1–8)'}
            </button>
          </div>

          <div className="flex items-center gap-2">
            {dockOpen && dockTab === 'keyboard' && (
              <div className="flex items-center gap-1 text-[11px]">
                <span className="text-[var(--v-muted)]">{tr ? 'Oktav' : 'Oct'}:</span>
                <button onClick={() => setPianoOctave((o) => Math.max(2, o - 1))} className="studio-btn py-0 px-1.5">
                  -
                </button>
                <span className="font-mono text-[var(--v-primary-yellow)] font-bold">C{pianoOctave}</span>
                <button onClick={() => setPianoOctave((o) => Math.min(6, o + 1))} className="studio-btn py-0 px-1.5">
                  +
                </button>
              </div>
            )}
            {dockOpen && dockTab === 'chords' && (
              <div className="flex items-center gap-1 text-[11px]">
                <span className="text-[var(--v-muted)]">{tr ? 'Hedef Ölçü' : 'Drop on Bar'}:</span>
                {Array.from({ length: sandbox.bars }).map((_, b) => (
                  <button
                    key={b}
                    onClick={() => setChordTargetBar(b)}
                    className={`px-1.5 py-0.5 rounded font-mono text-[10px] transition-colors ${
                      chordTargetBar === b
                        ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] font-bold'
                        : 'text-[var(--v-muted)] hover:text-[var(--v-text)]'
                    }`}
                  >
                    {b + 1}
                  </button>
                ))}
              </div>
            )}
            {dockOpen && dockTab === 'pads' && (
              <span className="text-[10.5px] font-mono text-[var(--v-muted)] hidden sm:inline">
                {recording
                  ? tr
                    ? 'KAYIT AÇIK: Pedlere basarak canlı ritim yaz!'
                    : 'REC ON: Tap pads or keys 1–8 to record hits live!'
                  : tr
                  ? 'Klavye 1–8 tuşlarıyla veya tıklayarak çal'
                  : 'Tap pads or press keys 1–8 to jam'}
              </span>
            )}
            <button
              onClick={() => setDockOpen((v) => !v)}
              className="studio-btn py-0.5 px-2 text-[11px]"
              title={dockOpen ? 'Collapse Dock' : 'Expand Dock'}
            >
              {dockOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>

        {dockOpen && dockTab === 'keyboard' && (
          <div className="p-2.5">
            <div className="relative h-28 select-none flex rounded-lg overflow-hidden border border-[var(--v-border)] bg-[#090c12]">
              {whitePitches.map((p) => {
                const inScale = isPitchInScale(p, sandbox.key, sandbox.scale);
                const root = isRootPitch(p, sandbox.key);
                const lit = activePitch === p;
                const keyLbl = OFFSET_TO_KEY_LABEL[p - pianoOctave * 12];
                const nextIsBlack = isBlackKey(p + 1) && p + 1 < pianoOctave * 12 + 24;
                const bp = p + 1;
                const bInScale = isPitchInScale(bp, sandbox.key, sandbox.scale);
                const bLit = activePitch === bp;
                const bKeyLbl = OFFSET_TO_KEY_LABEL[bp - pianoOctave * 12];

                return (
                  <div key={p} className="relative flex-1 h-full">
                    <button
                      onMouseDown={() => playOrRecordNote(p, 112)}
                      className={`w-full h-full border-r border-slate-700/60 flex flex-col justify-end items-center pb-1.5 gap-0.5 transition-all ${
                        lit
                          ? 'bg-[var(--v-primary-yellow)] text-black scale-y-[0.98]'
                          : root
                          ? 'bg-emerald-200 text-black hover:bg-emerald-100'
                          : inScale
                          ? 'bg-white text-slate-900 hover:bg-slate-50'
                          : 'bg-slate-400/50 text-slate-600'
                      }`}
                    >
                      {inScale && <span className={`w-1.5 h-1.5 rounded-full ${root ? 'bg-emerald-600' : 'bg-sky-500'}`} />}
                      <span className="text-[9.5px] font-mono font-bold">{midiToNoteName(p)}</span>
                      {keyLbl && <span className="text-[8px] font-mono opacity-60">{keyLbl}</span>}
                    </button>

                    {nextIsBlack && (
                      <button
                        onMouseDown={(e) => {
                          e.stopPropagation();
                          playOrRecordNote(bp, 112);
                        }}
                        className={`absolute top-0 right-[-30%] w-[60%] h-[62%] z-20 rounded-b-[4px] border border-black/80 flex flex-col justify-end items-center pb-1 transition-all shadow-md ${
                          bLit
                            ? 'bg-[var(--v-primary-yellow)] text-black'
                            : bInScale
                            ? 'bg-slate-800 text-white hover:bg-slate-700'
                            : 'bg-slate-950 text-slate-500 hover:bg-slate-900'
                        }`}
                      >
                        {bInScale && <span className="w-1 h-1 rounded-full bg-sky-400 mb-0.5" />}
                        {bKeyLbl && <span className="text-[8px] font-mono opacity-80">{bKeyLbl}</span>}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {dockOpen && dockTab === 'chords' && (
          <div className="p-2.5 grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
            {diatonicChords.map((ch, idx) => (
              <button
                key={ch.roman}
                onClick={() => dropChordIntoRoll(idx)}
                className="p-2.5 rounded-xl bg-[var(--v-surface)] border border-[var(--v-border)] hover:border-[var(--v-primary-green)] hover:bg-[var(--v-elevated)] transition-all text-left flex flex-col justify-between gap-1.5 virgo-press group"
              >
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-mono font-bold text-[var(--v-primary-yellow)]">{ch.roman}</span>
                  <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-[var(--v-elevated)] text-[var(--v-muted)] group-hover:text-[var(--v-primary-green)]">
                    {tr ? `Ölçü ${chordTargetBar + 1}` : `→ Bar ${chordTargetBar + 1}`}
                  </span>
                </div>
                <div className="text-sm font-bold text-[var(--v-text)]">{ch.name}</div>
                <div className="text-[10px] font-mono text-[var(--v-muted)] truncate">
                  {ch.pitches.map((p) => midiToNoteName(p)).join(' · ')}
                </div>
              </button>
            ))}
          </div>
        )}

        {dockOpen && dockTab === 'pads' && (
          <div className="p-2.5 grid grid-cols-4 lg:grid-cols-8 gap-2">
            {DRUM_PADS.map((pad) => {
              const isLit = activePadId === pad.id;
              return (
                <button
                  key={pad.id}
                  onMouseDown={() => hitDrumPad(pad)}
                  style={{
                    borderColor: isLit ? pad.color : undefined,
                    boxShadow: isLit ? `0 0 18px ${pad.color}66` : undefined,
                  }}
                  className={`h-24 rounded-xl border border-[var(--v-border)] bg-[var(--v-surface)] hover:bg-[var(--v-elevated)] p-2.5 flex flex-col justify-between items-start transition-all virgo-press ${
                    isLit ? 'virgo-pad-lit' : ''
                  }`}
                >
                  <div className="w-full flex items-center justify-between">
                    <span
                      className="w-2.5 h-2.5 rounded-full"
                      style={{
                        backgroundColor: pad.color,
                        boxShadow: `0 0 8px ${pad.color}99`,
                      }}
                    />
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--v-elevated)] text-[var(--v-muted)]">
                      {pad.key}
                    </span>
                  </div>
                  <div className="text-left">
                    <div className="text-xs font-bold text-[var(--v-text)]">{tr ? pad.labelTr : pad.label}</div>
                    <div className="text-[9.5px] font-mono text-[var(--v-muted)] uppercase">{pad.drumKey}</div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
