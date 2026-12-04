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
  Music2,
  Pause,
  Piano,
  Play,
  Plus,
  Redo2,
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
import { useShallow } from 'zustand/react/shallow';
import { useDawStore } from '../store/useDawStore';
import { Track } from '../types/daw';
import { useI18n } from '../data/i18n';
import { virgoBridge } from '../ipc/virgoBridge';
import { HelpTip } from './HelpTip';

const PIANO_KEY_OFFSETS: Record<string, number> = {
  z: 0, s: 1, x: 2, d: 3, c: 4, v: 5, g: 6, b: 7, h: 8, n: 9, j: 10, m: 11,
  q: 12, '2': 13, w: 14, '3': 15, e: 16, r: 17, '5': 18, t: 19, '6': 20, y: 21, '7': 22, u: 23,
};

const OFFSET_TO_KEY_LABEL: Record<number, string> = Object.fromEntries(
  Object.entries(PIANO_KEY_OFFSETS).map(([k, off]) => [off, k.toUpperCase()])
);

const EXTRA_TRACK_COLORS = ['#f472b6', '#fb923c', '#2dd4bf', '#a78bfa', '#f87171'];

export const PlayModeView: React.FC = () => {
  const { project, commitProject, setUiMode, notify, pause: pauseMainTransport, startTour } = useDawStore(useShallow((s) => ({ project: s.project, commitProject: s.commitProject, setUiMode: s.setUiMode, notify: s.notify, pause: s.pause, startTour: s.startTour })));
  const { lang } = useI18n();
  const tr = lang === 'tr';

  const [sandbox, setSandbox] = useState<SandboxProject>(() => createDefaultSandboxProject());
  const undoStackRef = useRef<SandboxProject[]>([]);
  const redoStackRef = useRef<SandboxProject[]>([]);
  const [historyCounts, setHistoryCounts] = useState({ undo: 0, redo: 0 });
  const [selectedTrackId, setSelectedTrackId] = useState<string>('sb_melody');
  const [playing, setPlaying] = useState(false);
  const [recording, setRecording] = useState(false);
  const [globalStep, setGlobalStep] = useState(-1);
  const [tutorialOpen, setTutorialOpen] = useState(false);

  // History-tracked sandbox mutation so Ctrl+Z / Ctrl+Y undo & redo EVERY edit cleanly in Play Mode
  const mutateSandbox = (updater: (prev: SandboxProject) => SandboxProject, recordHistory = true) => {
    setSandbox((prev) => {
      const next = updater(prev);
      if (next === prev) return prev;
      if (recordHistory) {
        undoStackRef.current = [...undoStackRef.current.slice(-49), structuredClone(prev)];
        redoStackRef.current = [];
        setHistoryCounts({ undo: undoStackRef.current.length, redo: 0 });
      }
      return next;
    });
  };

  const handleUndo = () => {
    if (undoStackRef.current.length === 0) return;
    setSandbox((cur) => {
      const previous = undoStackRef.current.pop()!;
      redoStackRef.current = [...redoStackRef.current.slice(-49), structuredClone(cur)];
      setHistoryCounts({ undo: undoStackRef.current.length, redo: redoStackRef.current.length });
      return previous;
    });
  };

  const handleRedo = () => {
    if (redoStackRef.current.length === 0) return;
    setSandbox((cur) => {
      const restored = redoStackRef.current.pop()!;
      undoStackRef.current = [...undoStackRef.current.slice(-49), structuredClone(cur)];
      setHistoryCounts({ undo: undoStackRef.current.length, redo: redoStackRef.current.length });
      return restored;
    });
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
  const [stepWidthPx, setStepWidthPx] = useState<number>(18);
  const [rollViewportW, setRollViewportW] = useState<number>(960);
  const [energy, setEnergy] = useState<number>(0.6);
  const [chordTargetBar, setChordTargetBar] = useState<number>(0);

  // Collapsible Bottom Dock (Piano Keyboard | 7-Chord Picker)
  const [dockOpen, setDockOpen] = useState<boolean>(true);
  const [dockTab, setDockTab] = useState<'keyboard' | 'chords'>('keyboard');
  const [pianoOctave, setPianoOctave] = useState<number>(4);
  const [activePitch, setActivePitch] = useState<number | null>(null);

  const globalStepRef = useRef<number>(0);
  const rollScrollRef = useRef<HTMLDivElement | null>(null);

  // Keep MIDI Roll & Drum Roll responsive across every resolution (1280px laptops up to 5120px ultrawides)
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
      if (target === 'drums') setSelectedTrackId('sb_drums');
      else if (target === 'chords') {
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

  // Build visible pitch rows for the MIDI Roll (high pitch at top -> low pitch at bottom)
  const isBassTrack = selectedTrack.instrument === 'electric_bass' || selectedTrack.instrument === 'analog_bass' || selectedTrack.instrument === 'sub_808';
  const pitchRows = useMemo(() => {
    const minP = isBassTrack ? 28 : 48; // E1..C4 for bass, C3..C6 for melodic
    const maxP = isBassTrack ? 60 : 84;
    const rows: number[] = [];
    for (let p = maxP; p >= minP; p--) {
      if (!scaleNotesOnly || isPitchInScale(p, sandbox.key, sandbox.scale)) {
        rows.push(p);
      }
    }
    return rows;
  }, [scaleNotesOnly, sandbox.key, sandbox.scale, isBassTrack]);

  const ROW_H = scaleNotesOnly ? 22 : 17;
  // Auto-fill viewport width on any monitor (1280px–5120px) while still allowing horizontal zoom-in
  const rollChromeOffset = selectedTrack.kind === 'drums' ? 112 : 68;
  const effectiveStepW = Math.max(
    stepWidthPx,
    Math.floor(Math.max(360, rollViewportW - rollChromeOffset) / Math.max(1, totalSteps))
  );
  const gridWidth = totalSteps * effectiveStepW;
  const effectiveStepWRef = useRef(effectiveStepW);
  effectiveStepWRef.current = effectiveStepW;

  // Ctrl + Mouse Wheel horizontal zoom anchored around cursor in Play Mode MIDI / Drum Roll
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
      const isBass = trk.instrument === 'electric_bass' || trk.instrument === 'analog_bass' || trk.instrument === 'sub_808';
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
      await jamEngine.start(sandbox, 0);
      setPlaying(true);
    }
  };

  const toggleRecord = async () => {
    if (recording) {
      setRecording(false);
      return;
    }
    if (selectedTrack.kind === 'drums') {
      const firstMidi = sandbox.tracks.find((t) => t.kind === 'midi');
      if (firstMidi) setSelectedTrackId(firstMidi.id);
    }
    if (!playing) {
      await jamEngine.start(sandbox, 0);
      setPlaying(true);
    }
    setRecording(true);
    setDockOpen(true);
  };

  const changeBars = (newBars: 1 | 2 | 4 | 8) => {
    mutateSandbox((prev) => resizeSandboxBars(prev, newBars));
    setChordTargetBar((b) => Math.min(b, newBars - 1));
  };

  // Surprise Me! — generates a fresh musical multi-bar progression, bassline, drums & melody shaped by the Vibe/Energy slider!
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

    // Build drum grid and scale density by energy
    const rawDrums = createDrumGrid(sandbox.bars, pickedDrumTpl);
    const shapedDrums = rawDrums.map((row, lane) =>
      row.map((hit, step) => {
        if (energy < 0.32 && lane === 2 && step % 4 !== 0) return false; // sparser hats when chill
        if (energy > 0.78 && lane === 2 && step % 2 === 0) return true; // driving 8th hats when hype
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
    const bassDur = energy < 0.38 ? 6 : energy > 0.72 ? 2 : 2;
    const melSlots =
      energy < 0.38 ? [0, 4, 8, 12] : energy > 0.72 ? [0, 2, 4, 6, 8, 10, 12, 14] : [0, 3, 6, 8, 10, 12, 14];
    const melProb = 0.42 + energy * 0.42;
    const melVel = Math.round(78 + energy * 38);

    for (let bar = 0; bar < sandbox.bars; bar++) {
      const ch = diatonicChords[pickedProg[bar % pickedProg.length] % diatonicChords.length];
      if (!ch) continue;
      if (energy > 0.75) {
        // Energetic rhythmic chord stabs on beats 1 & 3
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
    const vibeWord = energy < 0.38 ? (tr ? 'Sakin' : 'Chill') : energy > 0.72 ? (tr ? 'Enerjik' : 'Hype') : (tr ? 'Dengeli' : 'Balanced');
    notify(
      tr
        ? `${vibeWord} havasında yeni ritim, akorlar ve melodi MIDI Roll içine oluşturuldu!`
        : `Generated a fresh ${vibeWord} beat, chords, bass & melody into your MIDI Rolls!`,
      'ui'
    );
  };

  const addSandboxTrack = () => {
    const idx = sandbox.tracks.length;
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
    if (sandbox.tracks.length <= 1) return;
    mutateSandbox((prev) => {
      const remaining = prev.tracks.filter((t) => t.id !== id);
      if (selectedTrackId === id && remaining[0]) setSelectedTrackId(remaining[0].id);
      return { ...prev, tracks: remaining };
    });
  };

  // Play a note on the active MIDI track & record into its MIDI Roll if recording is ON
  const playOrRecordNote = (pitch: number, velocity = 112) => {
    const target = selectedTrack.kind === 'midi' ? selectedTrack : sandbox.tracks.find((t) => t.kind === 'midi');
    if (!target) return;
    setActivePitch(pitch);
    void jamEngine.playInstrumentNote(target.instrument, pitch, undefined, 0.5, 0.32 * (velocity / 127));
    window.setTimeout(() => setActivePitch((p) => (p === pitch ? null : p)), 160);

    if (recording) {
      const rawStep = globalStepRef.current >= 0 ? globalStepRef.current : 0;
      const snapped = (Math.round(rawStep / snapSteps) * snapSteps) % totalSteps;
      updateTrack(target.id, (t) => {
        if (t.notes.some((n) => n.step === snapped && n.pitch === pitch)) return t;
        return {
          ...t,
          mute: false,
          notes: [
            ...t.notes,
            { id: `n_${Math.random().toString(16).slice(2, 8)}`, step: snapped, durationSteps: Math.max(2, snapSteps), pitch, velocity },
          ],
        };
      });
    }
  };

  // Drop a diatonic chord's real stacked MIDI notes onto the selected bar in the active MIDI track!
  const dropChordIntoRoll = (degIdx: number) => {
    const ch = diatonicChords[degIdx];
    const target = selectedTrack.kind === 'midi' ? selectedTrack : sandbox.tracks.find((t) => t.id === 'sb_chords') || sandbox.tracks.find((t) => t.kind === 'midi');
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
    // Advance target bar automatically for rapid 4-bar progression building!
    setChordTargetBar((b) => (b + 1) % sandbox.bars);
  };

  // Click MIDI Roll grid to add a note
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

  // Drag right edge of a MIDI note to resize duration
  const handleNoteResize = (e: React.MouseEvent, note: SandboxMidiNote) => {
    e.stopPropagation();
    const startX = e.clientX;
    const origDur = note.durationSteps;
    let pushedUndo = false;
    const onMove = (me: MouseEvent) => {
      const deltaSteps = Math.round((me.clientX - startX) / effectiveStepW);
      const nextDur = Math.max(1, Math.min(totalSteps - note.step, origDur + deltaSteps));
      if (!pushedUndo && nextDur !== origDur) {
        pushedUndo = true;
        updateTrack(selectedTrack.id, (t) => ({
          ...t,
          notes: t.notes.map((n) => (n.id === note.id ? { ...n, durationSteps: nextDur } : n)),
        }), true);
      } else {
        updateTrack(selectedTrack.id, (t) => ({
          ...t,
          notes: t.notes.map((n) => (n.id === note.id ? { ...n, durationSteps: nextDur } : n)),
        }), false);
      }
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Toggle drum cell on multi-bar drum roll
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

  // Computer keyboard shortcuts (Ctrl+Z, Ctrl+Y, Space, Ctrl+R, Ctrl+M) + Typing Piano + USB MIDI live play
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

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
      if (k === '-') { setPianoOctave((o) => Math.max(2, o - 1)); return; }
      if (k === '=' || k === '+') { setPianoOctave((o) => Math.min(6, o + 1)); return; }
      const off = PIANO_KEY_OFFSETS[k];
      if (off !== undefined) {
        e.preventDefault();
        playOrRecordNote(pianoOctave * 12 + off, 112);
      }
    };

    let midiAccess: any = null;
    const onMidi = (ev: any) => {
      const [status, note, velocity] = ev.data || [];
      if ((status & 0xf0) === 0x90 && velocity > 0) playOrRecordNote(note, velocity);
    };
    if (!virgoBridge.isDesktop() && typeof navigator !== 'undefined' && typeof (navigator as any).requestMIDIAccess === 'function') {
      (navigator as any).requestMIDIAccess().then((access: any) => {
        midiAccess = access;
        for (const input of access.inputs.values()) input.onmidimessage = onMidi;
      }).catch(() => {});
    }

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (midiAccess) for (const input of midiAccess.inputs.values()) input.onmidimessage = null;
    };
  }, [playing, recording, pianoOctave, snapSteps, totalSteps, selectedTrack, sandbox]);

  // Export sandbox tracks into Pro Studio
  const sendToProStudio = async () => {
    if (!project) return;
    const next = structuredClone(project);
    const totalBeats = sandbox.bars * 4;
    next.name = `${sandbox.key} ${sandbox.scale} Play Sketch (${sandbox.bars} Bars)`;
    next.transport.bpm = sandbox.bpm;
    next.transport.key = sandbox.key;
    next.transport.scale = sandbox.scale;
    next.transport.song_length_bars = Math.max(sandbox.bars, 8);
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
      autotune: { enabled: false, mode: 'transparent' as const, key: null, scale: null, custom_notes: [], retune_speed_ms: 35, humanize: 0.35, formant_shift_st: 0, mix: 1 },
      vocal_chain: { enabled: false, preset_name: 'Pop Glossy Present', noise_gate_db: -48, de_esser_amount: 0.35, eq_hpf_hz: 85, eq_warmth_db: 1.5, eq_presence_db: 3, eq_air_db: 2, comp_threshold_db: -18, comp_ratio: 4, warmth_drive: 0.15, reverb_send: 0.22, delay_send: 0.12, harmony_enabled: false, harmony_mode: 'unison_double' as const, harmony_mix: 0.3, harmony_spread: 0.8 },
      voice_changer: { enabled: false, mode: 'off', pitch_shift_st: 0, formant_shift_st: 0, robot_mix: 0, drive: 0 },
      vocaloid_backend: 'hybrid_vocaloid' as const,
    });

    const exportedTracks: Track[] = [];
    for (const st of sandbox.tracks) {
      if (st.mute) continue;
      if (st.kind === 'drums') {
        const laneMidi = [36, 38, 42, 39];
        const notes: any[] = [];
        for (let l = 0; l < 4; l++) {
          for (let s = 0; s < totalSteps; s++) {
            if (st.drumGrid[l]?.[s]) {
              notes.push({ id: `dn_${Math.random().toString(16).slice(2, 8)}`, pitch: laneMidi[l], start_beat: s * 0.25, duration_beat: 0.25, velocity: l === 2 ? 84 : 112 });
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
            synth: { mode: 'subtractive', waveform: 'sine', cutoff_hz: 4000, resonance: 1, attack: 0.01, decay: 0.2, sustain: 0.5, release: 0.2 } as any,
          },
          fx: [],
          automation: [],
          clips: [{ ...mkClipBase(st.name), notes }],
        });
      } else {
        if (st.notes.length === 0) continue;
        const meta = SANDBOX_INSTRUMENTS.find((i) => i.id === st.instrument);
        const isSf2 = meta && meta.sf2Prog !== null;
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
            synth: { mode: 'subtractive', waveform: 'sawtooth', cutoff_hz: meta?.role === 'bass' ? 760 : 3000, resonance: 1.5, attack: 0.015, decay: 0.24, sustain: 0.65, release: 0.3 } as any,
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

    next.tracks = [...exportedTracks, ...next.tracks.filter((t) => t.type === 'audio')];
    jamEngine.stop();
    setPlaying(false);
    setRecording(false);
    await commitProject(next, `Sent ${sandbox.bars}-bar Play Mode sandbox to Pro Studio`, true);
    notify(tr ? 'Play Mode kanalların Pro Stüdyoya aktarıldı!' : 'Sent your Play Mode tracks to Pro Studio!', 'ui');
    setUiMode('pro');
  };

  const pianoPitches = useMemo(() => Array.from({ length: 24 }, (_, i) => pianoOctave * 12 + i), [pianoOctave]);
  const whitePitches = pianoPitches.filter((p) => !isBlackKey(p));

  return (
    <div className="flex-1 flex flex-col virgo-bg overflow-hidden">
      {/* 1. Mini-DAW Top Transport Bar */}
      <div className="virgo-panel border-b border-[var(--v-border)] px-4 py-2 flex flex-wrap items-center justify-between gap-2.5 shrink-0">
        <div className="flex items-center gap-2.5 flex-wrap" data-tour="jam-play">
          <button
            onClick={() => void togglePlay()}
            className={`px-3.5 py-1.5 rounded-md font-semibold text-xs flex items-center gap-1.5 transition-all ${
              playing
                ? 'bg-[var(--v-primary-yellow)] text-black'
                : 'bg-[var(--v-primary-green)] text-black hover:brightness-110'
            }`}
          >
            {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            <span>{playing ? (tr ? 'Durdur' : 'Stop') : tr ? 'Oynat' : 'Play'}</span>
          </button>

          <button
            data-tour="jam-rec"
            onClick={() => void toggleRecord()}
            className={`px-3 py-1.5 rounded-md font-semibold text-xs flex items-center gap-1.5 border transition-all ${
              recording
                ? 'bg-rose-600 text-white border-rose-400 animate-pulse'
                : 'virgo-bg text-rose-300 border-rose-500/40 hover:bg-rose-500/15'
            }`}
            title={tr ? 'Seçili MIDI kanalına canlı kaydet' : 'Record live notes into the selected MIDI track'}
          >
            <Circle className={`w-3 h-3 ${recording ? 'fill-white' : 'fill-rose-400'}`} />
            <span>{recording ? (tr ? 'Kayıtta' : 'Recording') : tr ? 'Kaydet' : 'Record'}</span>
          </button>

          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-black/25 border border-[var(--v-border)] text-xs">
            <span className="text-[var(--v-muted)] inline-flex items-center">BPM <HelpTip topicId="bpm-tempo" /></span>
            <input
              type="number"
              min={50}
              max={200}
              value={sandbox.bpm}
              onChange={(e) => setSandbox((p) => ({ ...p, bpm: Math.max(50, Math.min(200, Number(e.target.value) || 112)) }))}
              className="w-11 bg-transparent font-mono font-bold text-[var(--v-primary-yellow)] text-center focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded bg-black/25 border border-[var(--v-border)] text-xs" data-tour="jam-controls">
            <span className="text-[var(--v-muted)] inline-flex items-center">{tr ? 'Ton' : 'Key'} <HelpTip topicId="key-and-scale" /></span>
            <select
              value={sandbox.key}
              onChange={(e) => setSandbox((p) => ({ ...p, key: e.target.value }))}
              className="bg-transparent text-[var(--v-primary-green)] font-mono font-bold focus:outline-none cursor-pointer"
            >
              {NOTE_NAMES.map((k) => <option key={k} value={k} style={{ background: '#111622' }}>{k}</option>)}
            </select>
            <select
              value={sandbox.scale}
              onChange={(e) => setSandbox((p) => ({ ...p, scale: e.target.value }))}
              className="bg-transparent text-slate-200 focus:outline-none cursor-pointer max-w-[130px]"
            >
              {Object.entries(SCALE_LABELS).map(([k, lbl]) => <option key={k} value={k} style={{ background: '#111622' }}>{lbl}</option>)}
            </select>
          </div>

          <div className="flex items-center gap-0.5 bg-black/25 p-0.5 rounded border border-[var(--v-border)] text-xs">
            {([1, 2, 4, 8] as const).map((b) => (
              <button
                key={b}
                onClick={() => changeBars(b)}
                className={`px-2 py-0.5 rounded font-mono text-[11px] ${
                  sandbox.bars === b ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] font-semibold' : 'text-[var(--v-muted)] hover:text-white'
                }`}
              >
                {b} {tr ? 'Ölçü' : b === 1 ? 'Bar' : 'Bars'}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <div
            className="flex items-center gap-1.5 px-2 py-1 rounded bg-black/25 border border-[var(--v-border)] text-[11px]"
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
              className="w-16 sm:w-20 h-1.5 accent-[var(--v-support-pink)]"
            />
            <span className="text-[10px] text-[var(--v-primary-yellow)] font-semibold hidden xl:inline">{tr ? 'Enerjik' : 'Hype'}</span>
          </div>
          <button
            onClick={surpriseMe}
            className="studio-btn py-1 px-2.5 border-[var(--v-support-pink)]/60 text-[var(--v-primary-yellow)]"
            title={tr ? 'Seçtiğin enerjiye göre tüm kanallara rastgele ritim, akor ve melodi üret' : 'Generate a fresh beat, chords, bass & melody matching your Vibe slider'}
          >
            <Dices className="w-3.5 h-3.5 text-[var(--v-support-pink)]" />
            <span>{tr ? 'Sürpriz Yap!' : 'Surprise Me!'}</span>
          </button>
          <button
            onClick={() => startTour('play')}
            className="studio-btn py-1 px-2.5 border-[var(--v-primary-yellow)]/50 text-[var(--v-primary-yellow)]"
          >
            <Compass className="w-3.5 h-3.5 text-[var(--v-primary-green)]" />
            <span>{tr ? 'Walkthrough' : 'Walkthrough'}</span>
          </button>
          <button
            onClick={() => setTutorialOpen((v) => !v)}
            className={`studio-btn py-1 px-2.5 ${tutorialOpen ? 'studio-btn-active' : ''}`}
          >
            <GraduationCap className="w-3.5 h-3.5 text-[var(--v-primary-green)]" />
            <span>{tr ? 'İlk Şarkı Dersi' : 'First Track Tutorial'}</span>
          </button>
          <button
            data-tour="jam-save"
            onClick={() => void sendToProStudio()}
            className="px-3 py-1.5 rounded-md text-xs font-semibold bg-[var(--v-elevated)] border border-[var(--v-primary-green)]/70 text-[var(--v-primary-yellow)] hover:brightness-110 flex items-center gap-1.5"
          >
            <Send className="w-3.5 h-3.5" />
            <span>{tr ? 'Pro Stüdyoya Gönder' : 'Send to Pro Studio'}</span>
          </button>
        </div>
      </div>

      {/* Optional Interactive 5-Step "Build Your First Track" Tutorial Bar */}
      {tutorialOpen && (
        <div className="px-4 py-2.5 bg-gradient-to-r from-emerald-950/60 via-[#110f22] to-violet-950/60 border-b border-[var(--v-primary-green)]/60 shrink-0 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-bold text-[var(--v-primary-yellow)] flex items-center gap-1.5">
              <GraduationCap className="w-4 h-4 text-[var(--v-primary-green)]" />
              {tr ? 'Etkileşimli Ders: Mini-DAW ile İlk Parçanı Yap (5 Adım)' : 'Interactive Tutorial: Build Your First Track (5 Steps)'}
            </span>
            <button onClick={() => setTutorialOpen(false)} className="text-slate-400 hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-5 gap-2 text-[11px]">
            {[
              {
                done: playing,
                title: tr ? '1. Oynat' : '1. Press Play',
                desc: tr ? 'Oynat (Space) bas ve döngüyü dinle.' : 'Press Play (Space) to hear the loop.',
                action: () => { if (!playing) void togglePlay(); },
              },
              {
                done: (sandbox.tracks.find((t) => t.kind === 'drums')?.drumGrid[0]?.filter(Boolean).length || 0) > 0 && selectedTrack.kind === 'drums',
                title: tr ? '2. Davul Kanalı' : '2. Edit Drums',
                desc: tr ? 'Drums kanalına tıkla ve vuruş ekle.' : 'Click Drums track & toggle hits.',
                action: () => setSelectedTrackId('sb_drums'),
              },
              {
                done: (sandbox.tracks.find((t) => t.id === 'sb_chords')?.notes.length || 0) > 0 && dockTab === 'chords',
                title: tr ? '3. Akor Ekle' : '3. Drop Chords',
                desc: tr ? 'Chords kanalını seç, alttan akor ekle.' : 'Open 7-Chord Picker & drop chords.',
                action: () => { setSelectedTrackId('sb_chords'); setDockOpen(true); setDockTab('chords'); },
              },
              {
                done: (sandbox.tracks.find((t) => t.id === 'sb_melody')?.notes.length || 0) > 0,
                title: tr ? '4. Melodi Çiz / Kaydet' : '4. Draw / Record Melody',
                desc: tr ? 'Melody kanalında notalar çiz veya Kaydet.' : 'Click MIDI Roll or Record with Piano.',
                action: () => { setSelectedTrackId('sb_melody'); setDockOpen(true); setDockTab('keyboard'); },
              },
              {
                done: false,
                title: tr ? '5. Pro Stüdyoya Gönder' : '5. Send to Pro Studio',
                desc: tr ? 'Miks ve dışa aktarım için gönder!' : 'Export into full Pro Studio tracks!',
                action: () => void sendToProStudio(),
              },
            ].map((s, idx) => (
              <button
                key={idx}
                onClick={s.action}
                className={`p-2 rounded-md border text-left transition-all ${
                  s.done
                    ? 'bg-emerald-500/20 border-emerald-400/80 text-emerald-100'
                    : 'bg-black/30 border-white/10 text-slate-200 hover:border-[var(--v-primary-yellow)]/60'
                }`}
              >
                <div className="font-semibold flex items-center gap-1">
                  <CheckCircle2 className={`w-3.5 h-3.5 shrink-0 ${s.done ? 'text-emerald-400' : 'text-slate-600'}`} />
                  <span>{s.title}</span>
                </div>
                <div className="text-[10px] text-slate-400 mt-0.5">{s.desc}</div>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* 2. Upper Mini-DAW Tracks Area (Click any track to open its MIDI / Drum Roll below!) */}
      <div data-tour="jam-timeline" className="h-[28%] min-h-[145px] max-h-[260px] border-b border-[var(--v-border)] flex flex-col overflow-hidden shrink-0">
        {/* Track Header Ruler */}
        <div className="flex bg-black/30 border-b border-[var(--v-border)] text-[10px] font-mono text-[var(--v-muted)] shrink-0">
          <div className="w-48 sm:w-56 lg:w-64 shrink-0 px-2.5 lg:px-3 py-1 border-r border-[var(--v-border)] flex items-center justify-between">
            <span>{tr ? 'KANALLAR (Düzenlemek için tıkla)' : 'TRACKS (Click to open Roll)'}</span>
            <button
              onClick={addSandboxTrack}
              className="text-[var(--v-primary-green)] hover:text-white flex items-center gap-0.5 font-semibold"
              title={tr ? 'Yeni MIDI kanalı ekle' : 'Add a new MIDI track'}
            >
              <Plus className="w-3 h-3" /> {tr ? 'Ekle' : 'Add'}
            </button>
          </div>
          <div className="flex-1 grid" style={{ gridTemplateColumns: `repeat(${sandbox.bars}, minmax(0, 1fr))` }}>
            {Array.from({ length: sandbox.bars }).map((_, b) => (
              <div key={b} className="px-2 py-1 border-r border-[var(--v-border)]/50 last:border-r-0">
                {tr ? `Ölçü ${b + 1}` : `Bar ${b + 1}`}
              </div>
            ))}
          </div>
        </div>

        {/* Scrollable Track Rows */}
        <div className="flex-1 overflow-y-auto divide-y divide-[var(--v-border)]/50">
          {sandbox.tracks.map((trk) => {
            const isSel = trk.id === selectedTrack.id;
            return (
              <div
                key={trk.id}
                onClick={() => setSelectedTrackId(trk.id)}
                className={`flex items-stretch cursor-pointer transition-colors ${
                  isSel ? 'bg-[var(--v-elevated)]/80' : 'hover:bg-white/[0.03]'
                }`}
              >
                {/* Track Controls */}
                <div className="w-48 sm:w-56 lg:w-64 shrink-0 px-2.5 py-1.5 border-r border-[var(--v-border)] flex items-center justify-between gap-1.5 relative">
                  <div className="absolute left-0 top-0 bottom-0 w-1" style={{ backgroundColor: trk.color }} />
                  <div className="min-w-0 pl-1.5 flex-1">
                    <div className="text-xs font-semibold text-white truncate flex items-center gap-1.5">
                      {trk.kind === 'drums' ? <Drum className="w-3 h-3 text-emerald-400 shrink-0" /> : <Music2 className="w-3 h-3 shrink-0" style={{ color: trk.color }} />}
                      <span className="truncate">{trk.name}</span>
                    </div>
                    <select
                      onClick={(e) => e.stopPropagation()}
                      value={trk.kind === 'drums' ? trk.drumKit : trk.instrument}
                      onChange={(e) => {
                        const val = e.target.value;
                        updateTrack(trk.id, (t) =>
                          t.kind === 'drums'
                            ? { ...t, drumKit: val }
                            : { ...t, instrument: val as SandboxInstrumentId }
                        );
                        previewTrackSound(
                          trk.kind === 'drums'
                            ? { ...trk, drumKit: val }
                            : { ...trk, instrument: val as SandboxInstrumentId }
                        );
                      }}
                      title={tr ? 'Bu kanalın enstrümanını / davul setini değiştir' : 'Change instrument or drum kit for this track'}
                      className="mt-0.5 text-[10px] text-slate-200 bg-black/35 border border-white/10 hover:border-[var(--v-primary-yellow)]/60 rounded px-1.5 py-0.5 focus:outline-none cursor-pointer max-w-[140px] truncate"
                    >
                      {trk.kind === 'drums'
                        ? DRUM_KIT_OPTIONS.map((d) => <option key={d.id} value={d.id} style={{ background: '#111622' }}>{d.label}</option>)
                        : SANDBOX_INSTRUMENTS.map((i) => <option key={i.id} value={i.id} style={{ background: '#111622' }}>{i.label}</option>)}
                    </select>
                  </div>

                  <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                    <button
                      onClick={() => updateTrack(trk.id, (t) => ({ ...t, mute: !t.mute }))}
                      className={`w-5 h-5 rounded text-[9px] font-bold border ${trk.mute ? 'bg-amber-400 text-black border-amber-300' : 'border-[var(--v-border)] text-slate-400 hover:text-white'}`}
                      title="Mute"
                    >
                      M
                    </button>
                    <button
                      onClick={() => updateTrack(trk.id, (t) => ({ ...t, solo: !t.solo }))}
                      className={`w-5 h-5 rounded text-[9px] font-bold border ${trk.solo ? 'bg-sky-400 text-black border-sky-300' : 'border-[var(--v-border)] text-slate-400 hover:text-white'}`}
                      title="Solo"
                    >
                      S
                    </button>
                    {sandbox.tracks.length > 1 && (
                      <button
                        onClick={() => deleteSandboxTrack(trk.id)}
                        className="p-0.5 text-slate-500 hover:text-rose-400"
                        title={tr ? 'Kanalı sil' : 'Delete track'}
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Visual Multi-Bar Clip Preview */}
                <div className={`flex-1 relative h-11 overflow-hidden ${trk.mute ? 'opacity-35' : ''}`}>
                  {/* Bar dividers */}
                  <div className="absolute inset-0 grid pointer-events-none" style={{ gridTemplateColumns: `repeat(${sandbox.bars}, minmax(0, 1fr))` }}>
                    {Array.from({ length: sandbox.bars }).map((_, b) => (
                      <div key={b} className="border-r border-white/5 last:border-r-0" />
                    ))}
                  </div>

                  {/* Mini MIDI note bars or drum ticks */}
                  {trk.kind === 'drums' ? (
                    <div className="absolute inset-x-1 inset-y-1.5 flex items-center gap-[1px]">
                      {Array.from({ length: totalSteps }).map((_, s) => {
                        const hit = trk.drumGrid[0]?.[s] || trk.drumGrid[1]?.[s] || trk.drumGrid[2]?.[s] || trk.drumGrid[3]?.[s];
                        return (
                          <div
                            key={s}
                            className="flex-1 h-full flex items-center"
                          >
                            {hit && <div className="w-full h-3 rounded-[1px]" style={{ backgroundColor: trk.color }} />}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="absolute inset-1 rounded bg-white/[0.03] border border-white/5 overflow-hidden">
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

                  {/* Live Playhead */}
                  {playing && globalStep >= 0 && (
                    <div
                      className="absolute top-0 bottom-0 w-0.5 bg-[var(--v-primary-yellow)] pointer-events-none z-10"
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
        {/* Roll Toolbar */}
        <div className="virgo-panel border-b border-[var(--v-border)] px-4 py-1.5 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-bold flex items-center gap-1.5" style={{ color: selectedTrack.color }}>
              {selectedTrack.kind === 'drums' ? <Drum className="w-3.5 h-3.5" /> : <Music2 className="w-3.5 h-3.5" />}
              {selectedTrack.name}
            </span>

            {/* Prominent Instrument / Drum Kit Picker + Sound Test + Volume */}
            <div className="flex items-center gap-1.5 bg-black/30 px-2 py-0.5 rounded border border-[var(--v-border)]">
              <span className="text-[10px] font-semibold uppercase tracking-wide text-[var(--v-primary-yellow)]">
                {selectedTrack.kind === 'drums' ? (tr ? 'Davul Seti:' : 'Drum Kit:') : tr ? 'Enstrüman:' : 'Instrument:'}
              </span>
              <select
                value={selectedTrack.kind === 'drums' ? selectedTrack.drumKit : selectedTrack.instrument}
                onChange={(e) => {
                  const val = e.target.value;
                  updateTrack(selectedTrack.id, (t) =>
                    t.kind === 'drums'
                      ? { ...t, drumKit: val }
                      : { ...t, instrument: val as SandboxInstrumentId }
                  );
                  previewTrackSound(
                    selectedTrack.kind === 'drums'
                      ? { ...selectedTrack, drumKit: val }
                      : { ...selectedTrack, instrument: val as SandboxInstrumentId }
                  );
                }}
                className="bg-transparent text-white font-semibold text-[11px] focus:outline-none cursor-pointer max-w-[165px]"
              >
                {selectedTrack.kind === 'drums'
                  ? DRUM_KIT_OPTIONS.map((d) => <option key={d.id} value={d.id} style={{ background: '#111622' }}>{d.label}</option>)
                  : SANDBOX_INSTRUMENTS.map((i) => <option key={i.id} value={i.id} style={{ background: '#111622' }}>{i.label}</option>)}
              </select>
              <button
                onClick={() => previewTrackSound(selectedTrack)}
                className="px-1.5 py-0.5 rounded bg-[var(--v-elevated)] hover:brightness-125 text-[var(--v-primary-green)] text-[10px] font-semibold flex items-center gap-0.5"
                title={tr ? 'Seçili enstrümanın sesini dinle' : 'Preview this instrument sound'}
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
                className="w-14 h-1 hidden sm:block"
                title={`${tr ? 'Kanal Sesi' : 'Track Volume'}: ${Math.round(selectedTrack.volume * 100)}%`}
              />
            </div>

            {selectedTrack.kind === 'midi' && (
              <>
                <div className="flex items-center gap-0.5 bg-black/25 p-0.5 rounded border border-[var(--v-border)]">
                  <button
                    onClick={() => setScaleNotesOnly(true)}
                    className={`px-2 py-0.5 rounded text-[11px] ${scaleNotesOnly ? 'bg-[var(--v-elevated)] text-[var(--v-primary-green)] font-semibold' : 'text-[var(--v-muted)] hover:text-white'}`}
                  >
                    {tr ? 'Sadece Gam Notaları' : 'Scale Notes Only'}
                  </button>
                  <button
                    onClick={() => setScaleNotesOnly(false)}
                    className={`px-2 py-0.5 rounded text-[11px] ${!scaleNotesOnly ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] font-semibold' : 'text-[var(--v-muted)] hover:text-white'}`}
                  >
                    {tr ? 'Tüm 12 Nota' : 'All 12 Notes'}
                  </button>
                </div>

                <div className="flex items-center gap-1">
                  <span className="text-[11px] text-[var(--v-muted)] inline-flex items-center">Snap <HelpTip topicId="piano-roll-snap" /></span>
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

          <div className="flex items-center gap-2">
            <span className="text-[10.5px] text-[var(--v-muted)] hidden md:inline">
              {selectedTrack.kind === 'midi'
                ? tr
                  ? 'Tıkla: Nota çiz/sil · Sağ kenardan çek: Uzat'
                  : 'Click: Draw / Erase note · Drag right edge: Resize'
                : tr
                ? 'Tıkla: Davul vuruşu ekle/kaldır'
                : 'Click cells to toggle drum hits across all bars'}
            </span>
            <button
              onClick={handleUndo}
              disabled={historyCounts.undo === 0}
              className="studio-btn py-0.5 text-[11px] disabled:opacity-35"
              title={tr ? 'Geri Al (Ctrl+Z)' : 'Undo (Ctrl+Z)'}
            >
              <Undo2 className="w-3 h-3" /> {tr ? 'Geri Al' : 'Undo'}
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
              className="w-16"
              title={tr ? 'Yatay Yakınlaştırma (Ctrl + Tekerlek)' : 'Horizontal Zoom (Ctrl + Scroll)'}
            />
          </div>
        </div>

        {/* Scrollable Roll Canvas */}
        <div ref={rollScrollRef} className="flex-1 overflow-auto relative bg-[#0a0d14]">
          {selectedTrack.kind === 'midi' ? (
            <div className="flex min-w-max">
              {/* Left Sticky Piano Keys */}
              <div className="w-16 shrink-0 sticky left-0 z-20 bg-[#10141e] border-r border-[var(--v-border)]">
                <div className="h-6 border-b border-[var(--v-border)] bg-[#0d1018]" />
                {pitchRows.map((p) => {
                  const black = isBlackKey(p);
                  const root = isRootPitch(p, sandbox.key);
                  const inScale = isPitchInScale(p, sandbox.key, sandbox.scale);
                  return (
                    <button
                      key={p}
                      onMouseDown={() => void jamEngine.playInstrumentNote(selectedTrack.instrument, p, undefined, 0.4, 0.3)}
                      style={{ height: ROW_H }}
                      className={`w-full px-2 flex items-center justify-between text-[10px] font-mono border-b border-[#1c2333] active:bg-[var(--v-primary-yellow)] active:text-black ${
                        root
                          ? 'bg-emerald-950/80 text-[var(--v-primary-green)] font-bold'
                          : black
                          ? 'bg-[#0b0d13] text-slate-500'
                          : 'bg-[#171d2c] text-slate-200'
                      }`}
                    >
                      <span>{midiToNoteName(p)}</span>
                      {inScale && <span className={`w-1.5 h-1.5 rounded-full ${root ? 'bg-emerald-400' : 'bg-sky-400/60'}`} />}
                    </button>
                  );
                })}
              </div>

              {/* Right Multi-Bar MIDI Grid */}
              <div className="flex flex-col" style={{ width: gridWidth }}>
                {/* Bar Ruler */}
                <div className="h-6 sticky top-0 z-10 bg-[#0d1018] border-b border-[var(--v-border)] relative flex">
                  {Array.from({ length: sandbox.bars }).map((_, b) => (
                    <div
                      key={b}
                      style={{ width: 16 * effectiveStepW }}
                      className="h-full border-r border-slate-600/60 px-2 flex items-center text-[10px] font-mono text-slate-300"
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

                {/* Clickable Note Grid */}
                <div
                  onClick={handleRollClick}
                  className="relative cursor-crosshair select-none"
                  style={{ width: gridWidth, height: pitchRows.length * ROW_H }}
                >
                  {/* Row Backgrounds */}
                  {pitchRows.map((p, idx) => {
                    const root = isRootPitch(p, sandbox.key);
                    const inScale = isPitchInScale(p, sandbox.key, sandbox.scale);
                    const bg = root ? '#112624' : inScale ? '#121826' : '#0a0c12';
                    return (
                      <div
                        key={p}
                        className="absolute left-0 right-0 border-b border-[#1b2232]"
                        style={{ top: idx * ROW_H, height: ROW_H, backgroundColor: bg }}
                      />
                    );
                  })}

                  {/* Vertical Grid Lines */}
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
                            ? '1px solid rgba(148,163,184,0.45)'
                            : isBeat
                            ? '1px solid rgba(71,85,105,0.3)'
                            : '1px solid rgba(51,65,85,0.14)',
                        }}
                      />
                    );
                  })}

                  {/* Rendered MIDI Notes */}
                  {selectedTrack.notes.map((n) => {
                    const rowIdx = pitchRows.indexOf(n.pitch);
                    if (rowIdx < 0) return null;
                    return (
                      <div
                        key={n.id}
                        onClick={(e) => {
                          e.stopPropagation();
                          updateTrack(selectedTrack.id, (t) => ({ ...t, notes: t.notes.filter((x) => x.id !== n.id) }));
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          updateTrack(selectedTrack.id, (t) => ({ ...t, notes: t.notes.filter((x) => x.id !== n.id) }));
                        }}
                        className="absolute rounded-sm border border-white/50 flex items-center justify-between px-1 text-[9.5px] font-mono text-black font-bold group cursor-pointer"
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
                          className="w-2 h-full cursor-ew-resize bg-black/25 opacity-0 group-hover:opacity-100 rounded-r-sm shrink-0"
                        />
                      </div>
                    );
                  })}

                  {/* Live Playhead */}
                  {playing && globalStep >= 0 && (
                    <div
                      className="absolute top-0 bottom-0 w-0.5 bg-[var(--v-primary-yellow)] pointer-events-none z-10"
                      style={{ left: globalStep * effectiveStepW }}
                    />
                  )}
                </div>
              </div>
            </div>
          ) : (
            /* Multi-Bar Drum Roll */
            <div className="p-4 min-w-max space-y-2">
              <div className="flex items-center gap-2">
                <span className="w-16 shrink-0" />
                <div className="flex" style={{ width: gridWidth }}>
                  {Array.from({ length: sandbox.bars }).map((_, b) => (
                    <div
                      key={b}
                      style={{ width: 16 * effectiveStepW }}
                      className="text-[10px] font-mono text-[var(--v-primary-yellow)] font-bold pl-1 border-l border-slate-600/60"
                    >
                      {tr ? `Ölçü ${b + 1}` : `Bar ${b + 1}`}
                    </div>
                  ))}
                </div>
              </div>
              {(
                [
                  { label: 'Kick', color: '#4ade80' },
                  { label: 'Snare', color: '#facc15' },
                  { label: 'Hi-Hat', color: '#38bdf8' },
                  { label: 'Clap', color: '#f472b6' },
                ]
              ).map((row, laneIdx) => (
                <div key={row.label} className="flex items-center gap-2">
                  <span className="w-16 text-xs font-mono text-slate-300 text-right shrink-0">{row.label}</span>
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
                            backgroundColor: on ? row.color : isBeat ? 'rgba(255,255,255,0.05)' : 'rgba(14,18,28,0.9)',
                            borderColor: isNow ? '#ffffff' : on ? '#ffffff88' : isBar ? '#64748b' : '#1e293b',
                          }}
                          className="h-9 rounded-sm border transition-all shrink-0"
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

      {/* 4. Collapsible Bottom Dock: Live Piano Keyboard & 7-Chord Picker */}
      <div className="virgo-panel border-t border-[var(--v-border)] shrink-0">
        <div className="px-4 py-1.5 flex items-center justify-between gap-2 bg-black/25 border-b border-[var(--v-border)]/70 text-xs">
          <div className="flex items-center gap-1.5">
            <button
              onClick={() => { setDockTab('keyboard'); setDockOpen(true); }}
              className={`px-2.5 py-1 rounded text-xs font-semibold flex items-center gap-1.5 ${
                dockOpen && dockTab === 'keyboard' ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)]' : 'text-[var(--v-muted)] hover:text-white'
              }`}
            >
              <Piano className="w-3.5 h-3.5" /> {tr ? 'Canlı Piyano Klavyesi' : 'Live Piano Keyboard'}
            </button>
            <button
              onClick={() => { setDockTab('chords'); setDockOpen(true); }}
              className={`px-2.5 py-1 rounded text-xs font-semibold flex items-center gap-1.5 ${
                dockOpen && dockTab === 'chords' ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)]' : 'text-[var(--v-muted)] hover:text-white'
              }`}
            >
              <Music2 className="w-3.5 h-3.5" /> {tr ? '7 Akor Seçici (Roll\'a Ekle)' : '7-Chord Picker (Drop into Roll)'}
            </button>
          </div>

          <div className="flex items-center gap-2">
            {dockOpen && dockTab === 'keyboard' && (
              <div className="flex items-center gap-1 text-[11px]">
                <span className="text-[var(--v-muted)]">{tr ? 'Oktav' : 'Oct'}:</span>
                <button onClick={() => setPianoOctave((o) => Math.max(2, o - 1))} className="studio-btn py-0 px-1.5">-</button>
                <span className="font-mono text-[var(--v-primary-yellow)]">C{pianoOctave}</span>
                <button onClick={() => setPianoOctave((o) => Math.min(6, o + 1))} className="studio-btn py-0 px-1.5">+</button>
              </div>
            )}
            {dockOpen && dockTab === 'chords' && (
              <div className="flex items-center gap-1 text-[11px]">
                <span className="text-[var(--v-muted)]">{tr ? 'Hedef Ölçü' : 'Drop on Bar'}:</span>
                {Array.from({ length: sandbox.bars }).map((_, b) => (
                  <button
                    key={b}
                    onClick={() => setChordTargetBar(b)}
                    className={`px-1.5 py-0.5 rounded font-mono text-[10px] ${
                      chordTargetBar === b ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] font-bold' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {b + 1}
                  </button>
                ))}
              </div>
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
            <div className="relative h-28 select-none flex rounded-md overflow-hidden border border-[var(--v-border)] bg-[#090c12]">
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
                      className={`w-full h-full border-r border-slate-700/60 flex flex-col justify-end items-center pb-1.5 gap-0.5 transition-colors ${
                        lit
                          ? 'bg-[var(--v-primary-yellow)] text-black'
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
                        className={`absolute top-0 -right-[32%] w-[64%] h-[58%] z-20 rounded-b border border-black flex flex-col justify-end items-center pb-1 shadow-lg ${
                          bLit
                            ? 'bg-[var(--v-primary-green)] text-black'
                            : bInScale
                            ? 'bg-slate-900 text-sky-300 border-sky-400/60'
                            : 'bg-[#090b10] text-slate-600'
                        }`}
                      >
                        {bKeyLbl && <span className="text-[8px] font-mono">{bKeyLbl}</span>}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {dockOpen && dockTab === 'chords' && (
          <div data-tour="jam-pads" className="p-2.5 grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
            {diatonicChords.map((ch) => (
              <button
                key={ch.degreeIndex}
                onClick={() => dropChordIntoRoll(ch.degreeIndex)}
                className="p-2.5 rounded-lg virgo-bg border border-[var(--v-border)] hover:border-[var(--v-primary-yellow)] text-left transition-all"
              >
                <div className="flex items-center justify-between text-[10px] font-mono">
                  <span className="text-[var(--v-primary-green)] font-bold">{ch.roman}</span>
                  <span className="text-[var(--v-muted)]">
                    {ch.pitches.map((p) => midiToNoteName(p).replace(/\d/, '')).join('-')}
                  </span>
                </div>
                <div className="text-sm font-bold text-white mt-0.5">{ch.name}</div>
                <div className="text-[10px] text-[var(--v-muted)] truncate">{tr ? ch.feelTr : ch.feelEn}</div>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
