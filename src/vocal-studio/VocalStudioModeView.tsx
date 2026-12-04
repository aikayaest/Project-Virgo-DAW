import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookmarkPlus,
  ChevronDown,
  FolderOpen,
  Mic,
  Music2,
  Pause,
  Play,
  Plus,
  Send,
  Sliders,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  Waves,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useDawStore } from '../store/useDawStore';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { virgoBridge, VoicebankInfo, VocalsRuntimeStatus } from '../ipc/virgoBridge';
import { NOTE_NAMES, SCALE_LABELS } from '../audio/musicTheory';
import { BUILTIN_VOCALOID_PERSONAS } from '../data/presetsFallback';
import { PortalPopover } from '../components/PortalPopover';
import { VocalNote, VocalNoteCanvas } from './VocalNoteCanvas';

interface SavedSessionOption {
  name: string;
  genre?: string;
  bpm?: number;
  file_path: string;
}

interface DraftRender {
  audio_path: string;
  duration_beats: number;
  duration_secs: number;
  peaks: number[];
  active_provider: string;
  voicebank_used: string;
  language_used: string;
}

const SCALE_INTERVALS: Record<string, number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  harmonic_minor: [0, 2, 3, 5, 7, 8, 11],
  pentatonic_minor: [0, 3, 5, 7, 10, 12, 15],
  pentatonic_major: [0, 2, 4, 7, 9, 12, 14],
};

const PHRASE_PRESETS: Record<string, { label: string; lyrics: string; degrees: number[]; durs: number[] }> = {
  emotional: {
    label: 'Emotional Hook',
    lyrics: 'Stay with me to-night in the light',
    degrees: [0, 4, 3, 2, 5, 4, 2, 0],
    durs: [1, 1, 1, 1, 1, 1, 1, 2],
  },
  dreamy: {
    label: 'Dreamy Rise',
    lyrics: 'Float-ing through the mid-night sky',
    degrees: [0, 2, 4, 5, 4, 2, 3],
    durs: [1, 1, 1.5, 1.5, 1, 1, 2],
  },
  lullaby: {
    label: 'Gentle Lullaby',
    lyrics: 'Close your eyes and dream with me',
    degrees: [4, 3, 2, 0, 2, 1, 0],
    durs: [1.5, 0.5, 1, 1, 1, 1, 2],
  },
  gothic: {
    label: 'Candlelit Minor',
    lyrics: 'Shad-ows call my name a-gain',
    degrees: [0, 2, 1, 0, 4, 3, 2],
    durs: [1, 1, 1, 1.5, 1, 0.5, 2],
  },
};

function splitSyllables(text: string): string[] {
  return text
    .trim()
    .split(/\s+/)
    .flatMap((w) => w.split('-'))
    .map((s) => s.trim())
    .filter(Boolean);
}

function buildStarterNotes(songKey: string, scale: string, presetKey: string): VocalNote[] {
  const p = PHRASE_PRESETS[presetKey] || PHRASE_PRESETS.emotional;
  const rootOffset = Math.max(0, NOTE_NAMES.indexOf(songKey));
  const intervals = SCALE_INTERVALS[scale] || SCALE_INTERVALS.minor;
  const baseMidi = 60 + rootOffset; // C4..B4
  const syls = splitSyllables(p.lyrics);
  let cursor = 0;
  return p.degrees.map((deg, idx) => {
    const oct = Math.floor(deg / intervals.length);
    const semi = intervals[((deg % intervals.length) + intervals.length) % intervals.length];
    const dur = p.durs[idx] ?? 1;
    const note: VocalNote = {
      id: `vnote_${idx}_${Math.random().toString(16).slice(2, 7)}`,
      pitch: Math.max(52, Math.min(79, baseMidi + semi + oct * 12)),
      start_beat: cursor,
      duration_beat: dur,
      velocity: 104,
      lyric: syls[idx % Math.max(1, syls.length)] || 'la',
    };
    cursor += dur;
    return note;
  });
}

/**
 * Native Virgo Vocal Studio Mode (3rd Studio Mode alongside Pro Studio and Play Mode).
 * Runs directly inside the main Virgo Studio window with zero extra OS windows:
 * - Interactive note & syllable canvas with live pitch + vibrato contour
 * - Pure-Rust DiffSinger ONNX & neural formant singing engine
 * - Save rendered vocals directly to Sound Library for drag-and-drop into any session
 * - Split "Send to Pro Studio | ▾" button supporting active session, session picker, or create-new-session
 */
export const VocalStudioModeView: React.FC = () => {
  const {
    project,
    listSavedProjects,
    fetchSfxLibrary,
    selectTrack,
    setUiMode,
    notify,
  } = useDawStore(
    useShallow((s) => ({
      project: s.project,
      listSavedProjects: s.listSavedProjects,
      fetchSfxLibrary: s.fetchSfxLibrary,
      selectTrack: s.selectTrack,
      setUiMode: s.setUiMode,
      notify: s.notify,
    }))
  );

  const hasEnteredSession = useWorkspaceStore((s) => s.hasEnteredSession);
  const setShowProjectHub = useWorkspaceStore((s) => s.setShowProjectHub);

  const [phraseName, setPhraseName] = useState('Vocal Lead Phrase');
  const [bpm, setBpm] = useState(() =>
    hasEnteredSession && project?.transport.bpm ? Math.round(project.transport.bpm) : 118
  );
  const [songKey, setSongKey] = useState(() =>
    hasEnteredSession && project?.transport.key ? project.transport.key : 'C'
  );
  const [scale, setScale] = useState(() =>
    hasEnteredSession && project?.transport.scale ? project.transport.scale : 'minor'
  );
  const [snapBeats, setSnapBeats] = useState(0.5);
  const [pxPerBeat, setPxPerBeat] = useState(64);
  const [lyricsBar, setLyricsBar] = useState('Stay with me to-night in the light');
  const [notes, setNotes] = useState<VocalNote[]>(() =>
    buildStarterNotes(
      hasEnteredSession && project?.transport.key ? project.transport.key : 'C',
      hasEnteredSession && project?.transport.scale ? project.transport.scale : 'minor',
      'emotional'
    )
  );

  // Voice & Expression parameters
  const [voicebanks, setVoicebanks] = useState<VoicebankInfo[]>([]);
  const [selectedVoicebank, setSelectedVoicebank] = useState('');
  const [runtimeStatus, setRuntimeStatus] = useState<VocalsRuntimeStatus | null>(null);
  const [personaId, setPersonaId] = useState('mirai');
  const [language, setLanguage] = useState<'auto' | 'en' | 'ja' | 'tr'>('auto');
  const [vibratoDepth, setVibratoDepth] = useState(22);
  const [vibratoRate, setVibratoRate] = useState(5.4);
  const [breathiness, setBreathiness] = useState(0.14);
  const [formantShift, setFormantShift] = useState(0);
  const [brightness, setBrightness] = useState(0.72);

  // Render & Audition state
  const [draft, setDraft] = useState<DraftRender | null>(null);
  const [synthesizing, setSynthesizing] = useState(false);
  const [auditionPlaying, setAuditionPlaying] = useState(false);
  const [playheadBeat, setPlayheadBeat] = useState(0);
  const [statusMsg, setStatusMsg] = useState<{ text: string; kind: 'ok' | 'err' } | null>(null);

  // Send to Pro Studio / Session Picker Popover
  const [savedSessions, setSavedSessions] = useState<SavedSessionOption[]>([]);
  const [sendMenuOpen, setSendMenuOpen] = useState(false);
  const [newSessionName, setNewSessionName] = useState('New Vocal Song');
  const [sending, setSending] = useState(false);

  // Save to Sound Library Popover
  const [saveLibOpen, setSaveLibOpen] = useState(false);
  const [libSoundName, setLibSoundName] = useState('Vocal Lead Phrase');
  const [libCategory, setLibCategory] = useState('Vocals');

  // Anchor ref wraps BOTH halves of the split button so clicking either half never fights PortalPopover!
  const sendSplitWrapRef = useRef<HTMLDivElement>(null);
  const saveLibRef = useRef<HTMLButtonElement>(null);
  const vbUploadRef = useRef<HTMLInputElement>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const activeSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const rafRef = useRef<number | null>(null);

  const flashStatus = useCallback(
    (text: string, kind: 'ok' | 'err' = 'ok') => {
      setStatusMsg({ text, kind });
      notify(text, kind === 'err' ? 'error' : 'ui');
      window.setTimeout(() => {
        setStatusMsg((cur) => (cur?.text === text ? null : cur));
      }, 4500);
    },
    [notify]
  );

  const refreshContext = useCallback(async () => {
    try {
      const [rt, vbs, projList] = await Promise.all([
        virgoBridge.isDesktop() ? virgoBridge.vocalsRuntimeStatus().catch(() => null) : Promise.resolve(null),
        virgoBridge.isDesktop() ? virgoBridge.vocalsListVoicebanks().catch(() => []) : Promise.resolve([]),
        listSavedProjects().catch(() => []),
      ]);
      if (rt) setRuntimeStatus(rt);
      setVoicebanks(Array.isArray(vbs) ? vbs : []);
      if (Array.isArray(vbs) && vbs.length > 0) {
        setSelectedVoicebank((prev) => prev || vbs[0].name);
      }
      setSavedSessions(Array.isArray(projList) ? projList : []);
    } catch {
      // ignore
    }
  }, [listSavedProjects]);

  useEffect(() => {
    void refreshContext();
    const unProj = virgoBridge.onProjectsUpdated(() => void refreshContext());
    return () => {
      unProj();
    };
  }, [refreshContext]);

  const stopAudition = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    try {
      activeSourceRef.current?.stop();
    } catch {
      // ignore
    }
    activeSourceRef.current = null;
    setAuditionPlaying(false);
    setPlayheadBeat(0);
  }, []);

  useEffect(() => {
    return () => stopAudition();
  }, [stopAudition]);

  // Clean lightweight synth tone preview when clicking/dragging notes on the vocal canvas
  const previewPitch = useCallback((midi: number) => {
    try {
      const ctx = audioCtxRef.current || new AudioContext();
      audioCtxRef.current = ctx;
      if (ctx.state === 'suspended') void ctx.resume();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.value = 440 * Math.pow(2, (midi - 69) / 12);
      gain.gain.setValueAtTime(0.001, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.14, ctx.currentTime + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.24);
      osc.connect(gain).connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.25);
    } catch {
      // ignore
    }
  }, []);

  const playAudition = async (audioPath?: string) => {
    const targetPath = audioPath || draft?.audio_path;
    if (!targetPath) return;
    stopAudition();
    try {
      const rawBuf = await virgoBridge.readAudioAsset(targetPath);
      const ctx = audioCtxRef.current || new AudioContext();
      audioCtxRef.current = ctx;
      if (ctx.state === 'suspended') await ctx.resume();
      const decoded = await ctx.decodeAudioData(rawBuf.slice(0));
      const src = ctx.createBufferSource();
      src.buffer = decoded;
      src.connect(ctx.destination);
      const startedAt = ctx.currentTime;
      const totalSec = decoded.duration;
      activeSourceRef.current = src;
      setAuditionPlaying(true);

      const tick = () => {
        const elapsed = ctx.currentTime - startedAt;
        if (elapsed >= totalSec) {
          setAuditionPlaying(false);
          setPlayheadBeat(0);
          return;
        }
        setPlayheadBeat((elapsed * bpm) / 60);
        rafRef.current = window.requestAnimationFrame(tick);
      };
      src.onended = () => {
        if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
        setAuditionPlaying(false);
        setPlayheadBeat(0);
      };
      src.start();
      rafRef.current = window.requestAnimationFrame(tick);
    } catch (err: any) {
      flashStatus(`Audition playback failed: ${err?.message || err}`, 'err');
    }
  };

  const handleSynthesize = async (autoPlay = true): Promise<DraftRender | null> => {
    if (notes.length === 0) {
      flashStatus('Draw at least one note on the piano roll first.', 'err');
      return null;
    }
    setSynthesizing(true);
    try {
      const sorted = [...notes].sort((a, b) => a.start_beat - b.start_beat);
      const res = await virgoBridge.vocalStudioSynthesize({
        bpm,
        language,
        voicebank: selectedVoicebank,
        backend: 'diffsinger_onnx',
        vibrato_rate_hz: vibratoRate,
        vibrato_depth_cents: vibratoDepth,
        breathiness,
        formant_shift_st: formantShift,
        brightness,
        notes: sorted,
      });
      const rendered: DraftRender = {
        audio_path: res.audio_path,
        duration_beats: res.duration_beats,
        duration_secs: res.duration_secs,
        peaks: res.peaks || [],
        active_provider: res.active_provider || 'DiffSinger',
        voicebank_used: res.voicebank_used || selectedVoicebank || 'Built-In Synth',
        language_used: res.language_used || language,
      };
      setDraft(rendered);
      flashStatus(`Synthesized ${sorted.length} notes (${rendered.active_provider} · ${rendered.duration_secs.toFixed(1)}s)`);
      if (autoPlay) void playAudition(rendered.audio_path);
      return rendered;
    } catch (err: any) {
      flashStatus(`Synthesis error: ${err?.message || err}`, 'err');
      return null;
    } finally {
      setSynthesizing(false);
    }
  };

  const handleDistributeLyrics = () => {
    const syls = splitSyllables(lyricsBar);
    if (syls.length === 0) return;
    if (notes.length === 0) {
      const rootOffset = Math.max(0, NOTE_NAMES.indexOf(songKey));
      const intervals = SCALE_INTERVALS[scale] || SCALE_INTERVALS.minor;
      const baseMidi = 60 + rootOffset;
      const gen: VocalNote[] = syls.map((s, i) => ({
        id: `vnote_${i}_${Math.random().toString(16).slice(2, 7)}`,
        pitch: baseMidi + intervals[i % intervals.length],
        start_beat: i,
        duration_beat: 1,
        velocity: 104,
        lyric: s,
      }));
      setNotes(gen);
      flashStatus(`Created ${gen.length} vocal notes from lyrics`);
      return;
    }
    const sorted = [...notes].sort((a, b) => a.start_beat - b.start_beat || b.pitch - a.pitch);
    const idToSyl = new Map<string, string>();
    sorted.forEach((n, i) => idToSyl.set(n.id, syls[i % syls.length]));
    setNotes(notes.map((n) => ({ ...n, lyric: idToSyl.get(n.id) || n.lyric })));
    flashStatus(`Distributed ${syls.length} syllables across ${notes.length} notes`);
  };

  const transposeAll = (semitones: number) => {
    setNotes((prev) =>
      prev.map((n) => ({ ...n, pitch: Math.max(48, Math.min(84, n.pitch + semitones)) }))
    );
  };

  const addHarmonyThirds = () => {
    if (notes.length === 0) return;
    const intervals = SCALE_INTERVALS[scale] || SCALE_INTERVALS.minor;
    const rootOffset = Math.max(0, NOTE_NAMES.indexOf(songKey));
    const additions: VocalNote[] = notes.map((n) => {
      const rel = ((n.pitch - rootOffset) % 12 + 12) % 12;
      const degIdx = intervals.findIndex((iv) => iv >= rel);
      const nextDeg = (degIdx < 0 ? 0 : degIdx) + 2; // diatonic 3rd above
      const octDelta = Math.floor(nextDeg / intervals.length) * 12;
      const targetRel = intervals[nextDeg % intervals.length];
      const delta = targetRel + octDelta - rel;
      return {
        ...n,
        id: `vharm_${Math.random().toString(16).slice(2, 9)}`,
        pitch: Math.max(48, Math.min(84, n.pitch + (delta <= 0 ? delta + 4 : delta))),
        velocity: Math.max(60, n.velocity - 16),
      };
    });
    setNotes([...notes, ...additions]);
    flashStatus(`Layered diatonic 3rd harmony (+${additions.length} notes)`);
  };

  const executeSend = async (opts: { targetProjectPath?: string | null; createNewName?: string | null }) => {
    setSending(true);
    setSendMenuOpen(false);
    stopAudition();
    try {
      let curDraft = draft;
      if (!curDraft) {
        curDraft = await handleSynthesize(false);
      }
      if (!curDraft) return;
      const res = await virgoBridge.vocalStudioSend({
        audio_path: curDraft.audio_path,
        clip_name: phraseName.trim() || 'Vocal Studio Lead',
        lyrics: notes
          .slice()
          .sort((a, b) => a.start_beat - b.start_beat)
          .map((n) => n.lyric)
          .join(' '),
        voicebank: selectedVoicebank || null,
        notes,
        bpm,
        key: songKey,
        scale,
        target_project_path: opts.targetProjectPath ?? null,
        create_new_project_name: opts.createNewName ?? null,
      });
      if (res?.ok) {
        setShowProjectHub(false, true);
        setUiMode('pro');
        if (res.track_id) {
          selectTrack(res.track_id, res.clip_id || null);
        }
        notify(`Sent '${phraseName}' to Pro Studio (${res.project_name || project?.name || 'Session'})!`, 'ui');
      }
    } catch (err: any) {
      flashStatus(`Send to Pro Studio failed: ${err?.message || err}`, 'err');
    } finally {
      setSending(false);
    }
  };

  const handlePrimarySendClick = async () => {
    if (!hasEnteredSession || !project) {
      // Cold start from Home: open session picker so user picks an existing session or creates a new one
      await refreshContext();
      setSendMenuOpen(true);
      return;
    }
    await executeSend({});
  };

  const handleSaveToLibrary = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      let curDraft = draft;
      if (!curDraft) {
        curDraft = await handleSynthesize(false);
      }
      if (!curDraft) return;
      await virgoBridge.vocalStudioSaveToLibrary(
        curDraft.audio_path,
        libSoundName.trim() || phraseName.trim() || 'Vocal_Phrase',
        libCategory
      );
      await fetchSfxLibrary().catch(() => {});
      setSaveLibOpen(false);
      flashStatus(`Saved '${libSoundName}' to Sound Library (${libCategory}) — drag into any session!`);
    } catch (err: any) {
      flashStatus(`Save to Library failed: ${err?.message || err}`, 'err');
    }
  };

  const handleImportVoicebank = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      await virgoBridge.importVoicebank(file);
      flashStatus(`Imported DiffSinger voicebank '${file.name}'`);
      await refreshContext();
    } catch (err: any) {
      flashStatus(`Voicebank import failed: ${err?.message || err}`, 'err');
    }
  };

  const combinedLyricsPreview = useMemo(
    () =>
      notes
        .slice()
        .sort((a, b) => a.start_beat - b.start_beat)
        .map((n) => n.lyric)
        .join(' '),
    [notes]
  );

  return (
    <div className="flex-1 flex flex-col min-h-0 virgo-bg text-[var(--v-text)] overflow-hidden select-none">
      <input
        ref={vbUploadRef}
        type="file"
        accept=".zip"
        onChange={handleImportVoicebank}
        className="hidden"
      />

      {/* Native Vocal Studio Mode Header Strip */}
      <div className="px-3 py-1.5 virgo-header-bar flex flex-wrap items-center justify-between gap-2 shrink-0 text-xs">
        <div className="flex items-center gap-2 min-w-0">
          <span className="w-6 h-6 rounded-lg bg-gradient-to-br from-pink-500 to-purple-600 flex items-center justify-center shadow shrink-0">
            <Mic className="w-3.5 h-3.5 text-white" />
          </span>
          <span className="font-extrabold tracking-wider text-[11.5px] bg-gradient-to-r from-pink-400 via-purple-300 to-sky-300 bg-clip-text text-transparent whitespace-nowrap">
            VIRGO VOCAL STUDIO
          </span>
          {runtimeStatus && (
            <span
              className={`hidden md:inline-flex items-center px-2 py-0.5 rounded-full text-[9.5px] font-mono border ${
                runtimeStatus.available
                  ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300'
                  : 'bg-amber-500/15 border-amber-400/40 text-amber-200'
              }`}
            >
              {runtimeStatus.available ? `ONNX ${runtimeStatus.active_provider}` : 'Formant Synth Ready'}
            </span>
          )}
        </div>

        {/* Center Active Target Session Indicator */}
        <div className="flex items-center gap-1.5 text-[10.5px] font-mono px-2.5 py-0.5 rounded-full bg-[var(--v-surface)] border border-[var(--v-border)]">
          <span
            className={`w-1.5 h-1.5 rounded-full ${
              hasEnteredSession && project ? 'bg-[var(--v-primary-green)]' : 'bg-amber-400'
            }`}
          />
          <span className="text-[var(--v-muted)]">
            {hasEnteredSession && project
              ? `Active Session: ${project.name}`
              : 'Standalone Mode · Choose Target Session on Send'}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {hasEnteredSession && project && (
            <button
              type="button"
              onClick={() => {
                setBpm(Math.round(project.transport.bpm || 120));
                setSongKey(project.transport.key || 'C');
                setScale(project.transport.scale || 'minor');
                flashStatus(
                  `Matched active session (${Math.round(project.transport.bpm)} BPM · ${project.transport.key} ${project.transport.scale})`
                );
              }}
              className="studio-btn py-0.5 px-2 text-[10px]"
              data-vtip-title="Sync Key & BPM from Active Session"
              data-vtip-desc="Match Vocal Studio tempo, key, and scale to your currently open Pro Studio session."
            >
              Sync Key/BPM
            </button>
          )}
        </div>
      </div>

      {/* Phrase, Musical Key & Quick Lyric Distributor Bar */}
      <div className="px-3 py-2 virgo-panel border-b border-[var(--v-border)] flex flex-wrap items-center justify-between gap-2 shrink-0 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={phraseName}
            onChange={(e) => {
              setPhraseName(e.target.value);
              setLibSoundName(e.target.value);
            }}
            className="studio-input w-44 font-semibold"
            placeholder="Vocal phrase title..."
            data-vtip-title="Phrase Title"
            data-vtip-desc="Name of the track/clip created when sent to Pro Studio or saved to Sound Library."
          />

          <div className="flex items-center gap-1">
            <span className="text-[10px] font-mono text-[var(--v-muted)]">BPM</span>
            <input
              type="number"
              min={40}
              max={240}
              value={bpm}
              onChange={(e) => setBpm(Math.max(40, Math.min(240, Number(e.target.value) || 120)))}
              className="studio-input w-14 text-center font-mono"
            />
          </div>

          <select value={songKey} onChange={(e) => setSongKey(e.target.value)} className="studio-input font-mono">
            {NOTE_NAMES.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>

          <select value={scale} onChange={(e) => setScale(e.target.value)} className="studio-input">
            {Object.entries(SCALE_LABELS).map(([k, lbl]) => (
              <option key={k} value={k}>
                {lbl}
              </option>
            ))}
          </select>

          <select
            value={snapBeats}
            onChange={(e) => setSnapBeats(Number(e.target.value))}
            className="studio-input font-mono text-[11px]"
            data-vtip-title="Note Grid Snap"
            data-vtip-desc="Quantization step when drawing or moving vocal notes."
          >
            <option value={0.25}>1/16</option>
            <option value={0.5}>1/8</option>
            <option value={1}>Beat</option>
            <option value={0}>Free</option>
          </select>

          <div className="h-4 w-px bg-[var(--v-border)]" />

          {/* Starter Melody Presets */}
          <select
            defaultValue=""
            onChange={(e) => {
              if (!e.target.value) return;
              const p = PHRASE_PRESETS[e.target.value];
              if (p) {
                setLyricsBar(p.lyrics);
                setNotes(buildStarterNotes(songKey, scale, e.target.value));
              }
              e.target.value = '';
            }}
            className="studio-input text-[11px]"
            data-vtip-title="Load Starter Vocal Phrase"
            data-vtip-desc="Populate the canvas with a ready-to-sing melodic phrase in your current key."
          >
            <option value="">+ Starter Phrase…</option>
            {Object.entries(PHRASE_PRESETS).map(([id, meta]) => (
              <option key={id} value={id}>
                {meta.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => transposeAll(1)}
            className="studio-btn px-1.5 text-[10px] font-mono"
            data-vtip-title="Transpose +1 Semitone"
          >
            +1st
          </button>
          <button
            type="button"
            onClick={() => transposeAll(-1)}
            className="studio-btn px-1.5 text-[10px] font-mono"
            data-vtip-title="Transpose -1 Semitone"
          >
            -1st
          </button>
          <button
            type="button"
            onClick={addHarmonyThirds}
            className="studio-btn text-purple-200 border-purple-400/45 text-[11px]"
            data-vtip-title="Add Diatonic Harmony Layer"
            data-vtip-desc="Stack harmonizing 3rds above your current vocal melody in the song's scale."
          >
            <Music2 className="w-3 h-3 text-purple-300" /> +Harmony
          </button>
          <button
            type="button"
            onClick={() => {
              setNotes([]);
              setDraft(null);
            }}
            className="studio-btn hover:text-rose-400 px-1.5"
            data-vtip-title="Clear Canvas"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Quick Lyric Distributor */}
        <div className="flex items-center gap-1.5 flex-1 min-w-[260px] max-w-md justify-end">
          <input
            value={lyricsBar}
            onChange={(e) => setLyricsBar(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleDistributeLyrics();
            }}
            placeholder="Type lyrics with hyphens (e.g. Star-light to-night)..."
            className="studio-input flex-1 text-[11px]"
          />
          <button
            type="button"
            onClick={handleDistributeLyrics}
            className="studio-btn border-pink-400/50 text-pink-200 hover:bg-pink-500/15 text-[11px]"
            data-vtip-title="Apply Lyrics to Notes"
            data-vtip-desc="Split words and hyphenated syllables automatically across all notes on the canvas."
          >
            <Wand2 className="w-3 h-3" /> Apply Lyrics
          </button>
          <input
            type="range"
            min={36}
            max={120}
            value={pxPerBeat}
            onChange={(e) => setPxPerBeat(Number(e.target.value))}
            className="w-16"
            title="Horizontal Zoom"
          />
        </div>
      </div>

      {/* Main Split: Left Piano-Roll Syllable Canvas + Right Voice & Expression Synth Panel */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <div className="flex-1 flex flex-col min-w-0 min-h-0">
          <div className="px-3 py-1 bg-black/25 border-b border-[var(--v-border-soft)] flex items-center justify-between text-[10px] font-mono text-[var(--v-muted)]">
            <span>
              Click grid to draw note · Drag note for pitch/timing · Double-click note to edit syllable (Enter/Tab jumps to next) · Right-click to erase
            </span>
            <span className="text-pink-300 shrink-0 ml-2">{notes.length} notes</span>
          </div>
          <VocalNoteCanvas
            notes={notes}
            onChangeNotes={setNotes}
            bpm={bpm}
            songKey={songKey}
            scale={scale}
            snapBeats={snapBeats}
            pxPerBeat={pxPerBeat}
            vibratoDepthCents={vibratoDepth}
            vibratoRateHz={vibratoRate}
            playheadBeat={playheadBeat}
            onPreviewPitch={previewPitch}
          />
        </div>

        {/* Right Voicebank, Persona & Expression Inspector */}
        <aside className="w-80 shrink-0 virgo-panel border-l border-[var(--v-border)] flex flex-col overflow-y-auto p-3.5 space-y-4 text-xs">
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-pink-300 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5" /> Voice Engine
              </span>
              <button
                type="button"
                onClick={() => vbUploadRef.current?.click()}
                className="studio-btn py-0.5 px-2 text-[10px]"
                data-vtip-title="Import DiffSinger Voicebank (.zip)"
                data-vtip-desc="Install a custom DiffSinger ONNX singer voicebank into Virgo Studio."
              >
                <Upload className="w-3 h-3" /> +Voicebank
              </button>
            </div>

            <div>
              <label className="block text-[10px] text-[var(--v-muted)] mb-1">Singer Voicebank (DiffSinger ONNX)</label>
              <select
                value={selectedVoicebank}
                onChange={(e) => setSelectedVoicebank(e.target.value)}
                className="studio-input w-full"
              >
                {voicebanks.length === 0 && <option value="">Built-In Neural Formant Singer</option>}
                {voicebanks.map((vb) => (
                  <option key={vb.id} value={vb.name}>
                    {vb.name} {vb.diffsinger_ready ? '(DiffSinger ONNX)' : '(Formant)'}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[10px] text-[var(--v-muted)] mb-1">Language</label>
                <select
                  value={language}
                  onChange={(e) => setLanguage(e.target.value as any)}
                  className="studio-input w-full"
                >
                  <option value="auto">Auto Detect</option>
                  <option value="en">English (EN)</option>
                  <option value="ja">Japanese (JA)</option>
                  <option value="tr">Turkish (TR)</option>
                </select>
              </div>
              <div>
                <label className="block text-[10px] text-[var(--v-muted)] mb-1">Vocal Persona</label>
                <select
                  value={personaId}
                  onChange={(e) => {
                    const pid = e.target.value;
                    setPersonaId(pid);
                    const meta = BUILTIN_VOCALOID_PERSONAS.find((p) => p.id === pid);
                    if (meta) {
                      setVibratoDepth(meta.vibrato_depth_cents);
                      setVibratoRate(meta.vibrato_rate_hz);
                      setBreathiness(meta.breathiness);
                      setBrightness(meta.brightness);
                    }
                  }}
                  className="studio-input w-full"
                >
                  {BUILTIN_VOCALOID_PERSONAS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* Expression & Synthesis Controls */}
          <div className="space-y-2.5 pt-3 border-t border-[var(--v-border-soft)]">
            <div className="text-[11px] font-bold uppercase tracking-wider text-sky-300 flex items-center gap-1.5">
              <Sliders className="w-3.5 h-3.5" /> Expression &amp; Tone
            </div>

            <div>
              <div className="flex justify-between text-[10.5px] mb-0.5">
                <span className="text-[var(--v-muted)]">Vibrato Depth</span>
                <span className="font-mono text-sky-300">{Math.round(vibratoDepth)} cents</span>
              </div>
              <input
                type="range"
                min={0}
                max={65}
                step={1}
                value={vibratoDepth}
                onChange={(e) => setVibratoDepth(Number(e.target.value))}
                className="studio-fader w-full"
              />
            </div>

            <div>
              <div className="flex justify-between text-[10.5px] mb-0.5">
                <span className="text-[var(--v-muted)]">Vibrato Rate</span>
                <span className="font-mono text-sky-300">{vibratoRate.toFixed(1)} Hz</span>
              </div>
              <input
                type="range"
                min={3.0}
                max={8.5}
                step={0.1}
                value={vibratoRate}
                onChange={(e) => setVibratoRate(Number(e.target.value))}
                className="studio-fader w-full"
              />
            </div>

            <div>
              <div className="flex justify-between text-[10.5px] mb-0.5">
                <span className="text-[var(--v-muted)]">Breathiness / Air</span>
                <span className="font-mono text-emerald-300">{Math.round(breathiness * 100)}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={0.5}
                step={0.01}
                value={breathiness}
                onChange={(e) => setBreathiness(Number(e.target.value))}
                className="studio-fader w-full"
              />
            </div>

            <div>
              <div className="flex justify-between text-[10.5px] mb-0.5">
                <span className="text-[var(--v-muted)]">Gender / Formant Shift</span>
                <span className="font-mono text-pink-300">
                  {formantShift > 0 ? `+${formantShift.toFixed(1)}` : formantShift.toFixed(1)} st
                </span>
              </div>
              <input
                type="range"
                min={-5}
                max={5}
                step={0.25}
                value={formantShift}
                onChange={(e) => setFormantShift(Number(e.target.value))}
                className="studio-fader w-full"
              />
            </div>

            <div>
              <div className="flex justify-between text-[10.5px] mb-0.5">
                <span className="text-[var(--v-muted)]">Tension / Brightness</span>
                <span className="font-mono text-amber-300">{Math.round(brightness * 100)}%</span>
              </div>
              <input
                type="range"
                min={0.1}
                max={1.0}
                step={0.02}
                value={brightness}
                onChange={(e) => setBrightness(Number(e.target.value))}
                className="studio-fader w-full"
              />
            </div>
          </div>

          {/* Synthesize CTA */}
          <div className="pt-2 space-y-2">
            <button
              type="button"
              onClick={() => void handleSynthesize(true)}
              disabled={synthesizing || notes.length === 0}
              className="w-full py-2.5 rounded-xl font-bold text-xs bg-gradient-to-r from-pink-500 via-purple-500 to-sky-500 text-white hover:brightness-110 disabled:opacity-45 flex items-center justify-center gap-2 shadow-lg transition-all cursor-pointer"
            >
              <Sparkles className="w-4 h-4" />
              {synthesizing ? 'Synthesizing Vocal…' : 'Synthesize & Audition'}
            </button>
            <div className="p-2 rounded-lg bg-[var(--v-bg)] border border-[var(--v-border-soft)] text-[10px] font-mono text-[var(--v-muted)]">
              <div className="text-[9px] uppercase opacity-70 mb-0.5">Active Lyrics</div>
              <div className="text-[var(--v-text)] line-clamp-2">{combinedLyricsPreview || '—'}</div>
            </div>
          </div>
        </aside>
      </div>

      {/* Bottom Audition Waveform + Save to Library + Split "Send to Pro Studio | ▾" Bar */}
      <footer className="h-16 px-4 virgo-panel border-t border-[var(--v-border)] flex items-center justify-between gap-4 shrink-0">
        {/* Audition Playback & Waveform Preview */}
        <div className="flex items-center gap-3 flex-1 min-w-0">
          <button
            type="button"
            onClick={() => (auditionPlaying ? stopAudition() : void playAudition())}
            disabled={!draft}
            className="w-9 h-9 rounded-full bg-gradient-to-r from-[var(--v-primary-green)] to-emerald-400 text-black flex items-center justify-center disabled:opacity-35 shadow hover:brightness-110 shrink-0 cursor-pointer"
            data-vtip-title={auditionPlaying ? 'Stop Audition' : 'Play Synthesized Vocal'}
            data-vtip-desc="Listen to your rendered vocal phrase directly inside Vocal Studio."
          >
            {auditionPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
          </button>

          <div className="flex-1 min-w-0 h-10 rounded-lg bg-[var(--v-bg)] border border-[var(--v-border)] px-2.5 flex items-center gap-2 overflow-hidden">
            {draft && draft.peaks.length > 0 ? (
              <div className="flex items-center gap-[2px] flex-1 h-7">
                {draft.peaks.slice(0, 96).map((pk, idx) => (
                  <span
                    key={idx}
                    className="flex-1 rounded-full bg-gradient-to-t from-pink-500 to-sky-300"
                    style={{ height: `${Math.max(12, Math.min(100, Math.round(pk * 100)))}%` }}
                  />
                ))}
              </div>
            ) : (
              <span className="text-[11px] font-mono text-[var(--v-muted)] flex items-center gap-2 truncate">
                <Waves className="w-3.5 h-3.5 text-pink-400 shrink-0" />
                <span className="truncate">
                  Hit Synthesize &amp; Audition to preview waveform — or click Send to auto-render &amp; deliver.
                </span>
              </span>
            )}
            {draft && (
              <span className="text-[10px] font-mono text-[var(--v-primary-yellow)] shrink-0">
                {draft.duration_secs.toFixed(1)}s
              </span>
            )}
          </div>
        </div>

        {/* Inline Status Pill */}
        {statusMsg && (
          <div
            className={`hidden xl:block max-w-xs truncate px-2.5 py-1 rounded-md text-[10.5px] font-mono border ${
              statusMsg.kind === 'err'
                ? 'bg-rose-950/80 border-rose-500/60 text-rose-200'
                : 'bg-emerald-950/80 border-emerald-500/60 text-emerald-200'
            }`}
          >
            {statusMsg.text}
          </div>
        )}

        {/* Delivery Actions: Save to Library + Split "Send to Pro Studio | ▾" */}
        <div className="flex items-center gap-2 shrink-0">
          {/* Save to Sound Library (Drag-and-drop into ANY session later!) */}
          <button
            ref={saveLibRef}
            type="button"
            onClick={() => {
              setSendMenuOpen(false);
              setSaveLibOpen((v) => !v);
            }}
            className="studio-btn py-2 px-3 border-amber-400/50 text-amber-200 hover:bg-amber-500/15"
            data-vtip-title="Save Sound to Library"
            data-vtip-desc="Save this rendered vocal sound into your Sound Library (SFX & Samples → Vocals) so you can drag & drop it into any session later."
          >
            <BookmarkPlus className="w-4 h-4 text-amber-300" />
            <span>Save to Library</span>
          </button>

          <PortalPopover
            open={saveLibOpen}
            anchorRef={saveLibRef}
            onClose={() => setSaveLibOpen(false)}
            align="right"
            width={284}
            zIndexClass="z-[9960]"
            className="rounded-xl virgo-panel border border-[var(--v-border)] shadow-2xl p-3 space-y-2.5 virgo-modal-enter"
          >
            <form onSubmit={handleSaveToLibrary} className="space-y-2.5 text-xs">
              <div className="font-bold text-amber-300 flex items-center gap-1.5">
                <BookmarkPlus className="w-3.5 h-3.5" /> Save to Sound Library
              </div>
              <div>
                <label className="block text-[10px] text-[var(--v-muted)] mb-1">Sound Name</label>
                <input
                  autoFocus
                  value={libSoundName}
                  onChange={(e) => setLibSoundName(e.target.value)}
                  className="studio-input w-full"
                  placeholder="Chorus_Hook_Lead"
                />
              </div>
              <div>
                <label className="block text-[10px] text-[var(--v-muted)] mb-1">Library Category</label>
                <select
                  value={libCategory}
                  onChange={(e) => setLibCategory(e.target.value)}
                  className="studio-input w-full"
                >
                  <option value="Vocals">Vocals</option>
                  <option value="Custom">Custom</option>
                  <option value="Ambience">Ambience</option>
                  <option value="Transitions">Transitions</option>
                </select>
              </div>
              <div className="text-[10px] text-[var(--v-muted)]">
                Appears immediately inside <strong>SFX &amp; Samples → {libCategory}</strong> across every session.
              </div>
              <button type="submit" className="studio-btn-primary w-full justify-center">
                Save Sound
              </button>
            </form>
          </PortalPopover>

          {/* Split Button: "Send to Pro Studio" | "▾" (Session Picker) */}
          <div
            ref={sendSplitWrapRef}
            className="inline-flex items-stretch rounded-xl overflow-hidden border border-[var(--v-primary-green)] shadow-[0_0_16px_-4px_var(--v-glow)]"
          >
            <button
              type="button"
              onClick={() => void handlePrimarySendClick()}
              disabled={sending || notes.length === 0}
              className="px-3.5 py-2 bg-gradient-to-r from-[var(--v-primary-green)] to-[var(--v-primary-yellow)] text-black font-bold text-xs inline-flex items-center gap-1.5 hover:brightness-105 disabled:opacity-45 transition-all cursor-pointer"
              data-vtip-title={
                hasEnteredSession && project
                  ? `Send to Active Session (${project.name})`
                  : 'Choose Session & Send to Pro Studio'
              }
              data-vtip-desc={
                hasEnteredSession && project
                  ? 'Send this vocal straight into your currently active Pro Studio session (or click the arrow to pick another session).'
                  : 'No active session open yet — click to pick an existing session or create a new session and send this vocal there.'
              }
            >
              <Send className="w-3.5 h-3.5" />
              <span>{sending ? 'Sending…' : 'Send to Pro Studio'}</span>
            </button>
            <button
              type="button"
              onClick={async () => {
                setSaveLibOpen(false);
                await refreshContext();
                setSendMenuOpen((v) => !v);
              }}
              disabled={sending || notes.length === 0}
              className="px-2 bg-[var(--v-primary-yellow)] text-black border-l border-black/20 hover:brightness-95 flex items-center justify-center disabled:opacity-45 cursor-pointer"
              data-vtip-title="Choose Target Session"
              data-vtip-desc="Pick any saved session OR create a brand-new session to send this vocal to."
            >
              <ChevronDown className="w-4 h-4" />
            </button>
          </div>

          {/* Target Session Picker Popover (Active / Any Saved / Create New) */}
          <PortalPopover
            open={sendMenuOpen}
            anchorRef={sendSplitWrapRef}
            onClose={() => setSendMenuOpen(false)}
            align="right"
            width={308}
            zIndexClass="z-[9960]"
            className="rounded-xl virgo-panel border border-[var(--v-border)] shadow-2xl p-3 space-y-2.5 virgo-modal-enter"
          >
            <div className="text-[11px] font-bold text-[var(--v-primary-yellow)] flex items-center justify-between">
              <span>Send Vocal To Session</span>
              <span className="text-[9.5px] font-mono text-[var(--v-muted)]">
                {hasEnteredSession && project ? 'Session Active' : 'No Session Open'}
              </span>
            </div>

            {hasEnteredSession && project && (
              <button
                type="button"
                onClick={() => void executeSend({})}
                className="w-full p-2 rounded-lg bg-emerald-500/15 border border-emerald-400/50 hover:bg-emerald-500/25 text-left transition-colors cursor-pointer"
              >
                <div className="text-[9.5px] font-mono uppercase text-emerald-300">Currently Active Session</div>
                <div className="text-xs font-bold text-white truncate">{project.name}</div>
              </button>
            )}

            <div className="space-y-1">
              <div className="text-[9.5px] font-mono uppercase text-[var(--v-muted)]">Pick Existing Session</div>
              <div className="max-h-40 overflow-y-auto space-y-1 pr-0.5">
                {savedSessions.length === 0 && (
                  <div className="text-[10.5px] text-[var(--v-muted)] py-2 text-center">
                    No saved sessions found yet.
                  </div>
                )}
                {savedSessions.map((s) => (
                  <button
                    key={s.file_path}
                    type="button"
                    onClick={() => void executeSend({ targetProjectPath: s.file_path })}
                    className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--v-surface)] hover:bg-[var(--v-elevated)] border border-[var(--v-border-soft)] flex items-center justify-between gap-2 text-left transition-colors cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-[11px] font-semibold text-[var(--v-text)] truncate">{s.name}</div>
                      <div className="text-[9.5px] font-mono text-[var(--v-muted)] truncate">
                        {s.genre || 'Custom'} · {Math.round(s.bpm || 120)} BPM
                      </div>
                    </div>
                    <FolderOpen className="w-3.5 h-3.5 text-[var(--v-primary-green)] shrink-0" />
                  </button>
                ))}
              </div>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void executeSend({ createNewName: newSessionName.trim() || 'New Vocal Session' });
              }}
              className="pt-2 border-t border-[var(--v-border-soft)] space-y-1.5"
            >
              <div className="text-[9.5px] font-mono uppercase text-sky-300">Or Create New Session &amp; Send</div>
              <div className="flex items-center gap-1.5">
                <input
                  value={newSessionName}
                  onChange={(e) => setNewSessionName(e.target.value)}
                  className="studio-input flex-1 text-[11px]"
                  placeholder="New session title..."
                />
                <button type="submit" className="studio-btn-primary text-[11px] px-2.5 py-1">
                  <Plus className="w-3.5 h-3.5" /> Create
                </button>
              </div>
            </form>
          </PortalPopover>
        </div>
      </footer>
    </div>
  );
};
