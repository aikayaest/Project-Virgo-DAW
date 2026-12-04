import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, KeyRound, Mic, Pause, Play, Plus, Sparkles, Upload, Wand2, Waves } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useDawStore } from '../store/useDawStore';
import { usePlaybackStore } from '../store/usePlaybackStore';
import { virgoBridge, VoicebankInfo, VocalsRuntimeStatus } from '../ipc/virgoBridge';
import { NOTE_NAMES, SCALE_LABELS } from '../audio/musicTheory';
import { VocaloidPersonaMeta } from '../types/daw';
import { BUILTIN_VOCALOID_PERSONAS } from '../data/presetsFallback';
import { HelpTip } from './HelpTip';
import { FeatureInfoCard } from './FeatureInfoCard';
import { useI18n } from '../data/i18n';

const MELODY_PRESETS: Record<string, { label: string; desc: string; degrees: number[] }> = {
  lullaby: { label: 'Gentle Lullaby', desc: 'Soft, chill falling melody', degrees: [4, 3, 2, 0, 2, 1, 0, 0] },
  dreamy_rise: { label: 'Dreamy Rise', desc: 'Floating upward chorus feel', degrees: [0, 2, 4, 5, 4, 2, 3, 2] },
  emotional: { label: 'Emotional Hook', desc: 'Expressive anime / pop phrase', degrees: [0, 4, 3, 2, 5, 4, 2, 0] },
  dark_gothic: { label: 'Dark Gothic', desc: 'Moody candlelit minor chant', degrees: [0, 2, 1, 0, 4, 3, 2, 0] },
  track_match: { label: 'Follow Instrument', desc: 'Follows a track in natural singing range', degrees: [0, 2, 4, 2] },
};

const SCALE_INTERVALS: Record<string, number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  harmonic_minor: [0, 2, 3, 5, 7, 8, 11],
  pentatonic_minor: [0, 3, 5, 7, 10, 12, 15],
  pentatonic_major: [0, 2, 4, 7, 9, 12, 14],
};

function midiToLabel(midi: number): string {
  const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const oct = Math.floor(midi / 12) - 1;
  return `${names[((midi % 12) + 12) % 12]}${oct}`;
}

function clampToHumanSingingRange(midi: number): number {
  let m = midi;
  while (m < 57) m += 12; // lift low cello/bass notes up into A3..D5 singing range!
  while (m > 76) m -= 12;
  return m;
}

export const VocalStudio: React.FC = () => {
  const {
    project,
    catalog,
    selectedTrackId,
    selectedClipId,
    isPlaying,
    play,
    pause,
    seek,
    isRecording,
    micNoiseCancel,
    setMicNoiseCancel,
    toggleRecord,
    addTrack,
    uploadAudioFile,
    processVocalClip,
    generateVocaloid,
    commitProject,
    selectTrack,
    setInspectorTab,
    getElevenLabsStatus,
    saveElevenLabsKey,
    fetchElevenLabsVoices,
    generateElevenLabsTts,
    busyLabel,
  } = useDawStore(
    useShallow((s) => ({
      project: s.project,
      catalog: s.catalog,
      selectedTrackId: s.selectedTrackId,
      selectedClipId: s.selectedClipId,
      isPlaying: s.isPlaying,
      play: s.play,
      pause: s.pause,
      seek: s.seek,
      isRecording: s.isRecording,
      micNoiseCancel: s.micNoiseCancel,
      setMicNoiseCancel: s.setMicNoiseCancel,
      toggleRecord: s.toggleRecord,
      addTrack: s.addTrack,
      uploadAudioFile: s.uploadAudioFile,
      processVocalClip: s.processVocalClip,
      generateVocaloid: s.generateVocaloid,
      commitProject: s.commitProject,
      selectTrack: s.selectTrack,
      setInspectorTab: s.setInspectorTab,
      getElevenLabsStatus: s.getElevenLabsStatus,
      saveElevenLabsKey: s.saveElevenLabsKey,
      fetchElevenLabsVoices: s.fetchElevenLabsVoices,
      generateElevenLabsTts: s.generateElevenLabsTts,
      busyLabel: s.busyLabel,
    }))
  );
  const currentBeat = usePlaybackStore((s) => s.currentBeat);
  const { lang } = useI18n();
  const tr = lang === 'tr';

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [subTab, setSubTab] = useState<'vocaloid' | 'elevenlabs' | 'autotune' | 'chain' | 'voice_changer'>('vocaloid');

  // Friendly Vocaloid controls (CHiAKi Neural DiffSinger — EN / JA / TR)
  const [selectedPersonaId, setSelectedPersonaId] = useState('mirai');
  const [vocLanguage, setVocLanguage] = useState<'auto' | 'en' | 'ja' | 'tr'>('auto');
  const [lyrics, setLyrics] = useState('Stay with me to-night');
  const [melodyMood, setMelodyMood] = useState<string>('emotional');
  const [sourceMidiTrackId, setSourceMidiTrackId] = useState<string>('');
  const [wordNudges, setWordNudges] = useState<Record<number, number>>({});
  const [pace, setPace] = useState<'slow' | 'normal' | 'fast'>('normal');
  const [registerShift, setRegisterShift] = useState<number>(0); // -5 Low | 0 Normal | +5 High
  const [vocBackend, setVocBackend] = useState('diffsinger_onnx');
  const [voicebanks, setVoicebanks] = useState<VoicebankInfo[]>([]);
  const [selectedVoicebank, setSelectedVoicebank] = useState<string>('');
  const [vocRuntime, setVocRuntime] = useState<VocalsRuntimeStatus | null>(null);
  const [harmonyPreset, setHarmonyPreset] = useState<string>('pop_duo');
  const [harmonyBusy, setHarmonyBusy] = useState(false);
  const voicebankInputRef = useRef<HTMLInputElement | null>(null);

  const refreshVoicebanks = async () => {
    if (!virgoBridge.isDesktop()) return;
    try {
      const [vbs, rt] = await Promise.all([
        virgoBridge.vocalsListVoicebanks(),
        virgoBridge.vocalsRuntimeStatus(),
      ]);
      setVoicebanks(vbs || []);
      setVocRuntime(rt || null);
      if (vbs?.length > 0 && !selectedVoicebank) {
        const firstReady = vbs.find((v) => v.diffsinger_ready) || vbs[0];
        setSelectedVoicebank(firstReady.name);
      }
    } catch {
      // ignore during startup
    }
  };

  useEffect(() => {
    if (subTab === 'vocaloid') {
      void refreshVoicebanks();
    }
  }, [subTab]);

  const handleImportVoicebankZip = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const res = await virgoBridge.importVoicebank(file);
      if (res.ok) {
        useDawStore.getState().notify(
          `Imported voicebank '${res.name}' into assets/voicebanks/${res.name}${res.diffsinger_detected ? ' (DiffSinger ready!)' : ''}`,
          'ui'
        );
        void refreshVoicebanks();
      } else {
        useDawStore.getState().notify(res.detail || res.error || 'Voicebank import failed', 'error');
      }
    } catch (err: any) {
      useDawStore.getState().notify(err?.message || 'Voicebank import failed', 'error');
    } finally {
      e.target.value = '';
    }
  };
  const [vibRate, setVibRate] = useState(5.5);
  const [vibDepth, setVibDepth] = useState(20);
  const [vocFormant, setVocFormant] = useState(0.8);
  const [vocBreath, setVocBreath] = useState(0.13);
  const [vocBrightness, setVocBrightness] = useState(0.74);
  const [vocPitchOffset, setVocPitchOffset] = useState(2);

  // ElevenLabs BYOK API state
  const [elConfigured, setElConfigured] = useState(false);
  const [elKeyPreview, setElKeyPreview] = useState('');
  const [elKeyInput, setElKeyInput] = useState('');
  const [elVoices, setElVoices] = useState<Array<{ voice_id: string; name: string; category: string; accent: string; gender: string }>>([]);
  const [elVoiceId, setElVoiceId] = useState('');
  const [elModelId, setElModelId] = useState('eleven_v3');
  const [elText, setElText] = useState('Welcome to Virgo Studio. Drop your melody, shape your voice, and create.');
  const [elStability, setElStability] = useState(0.5);
  const [elSimilarity, setElSimilarity] = useState(0.75);
  const [elSpeed, setElSpeed] = useState(0.82);
  const [elStyle, setElStyle] = useState(0.15);
  const [elStatusMsg, setElStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    if (subTab !== 'elevenlabs') return;
    getElevenLabsStatus()
      .then((st) => {
        setElConfigured(st.configured);
        setElKeyPreview(st.key_preview);
        if (st.configured && elVoices.length === 0) {
          fetchElevenLabsVoices()
            .then((vs) => {
              setElVoices(vs);
              if (vs.length > 0 && !elVoiceId) setElVoiceId(vs[0].voice_id);
            })
            .catch(() => {});
        }
      })
      .catch(() => {});
  }, [subTab]);

  const vocalTrack = useMemo(
    () =>
      project?.tracks.find((t) => t.id === selectedTrackId && t.type === 'audio') ||
      project?.tracks.find((t) => t.type === 'audio') ||
      null,
    [project, selectedTrackId]
  );

  const midiTracks = useMemo(
    () => (project?.tracks || []).filter((t) => t.type !== 'audio' && t.clips.some((c) => c.notes.length > 0)),
    [project]
  );

  const clip = useMemo(() => {
    if (!vocalTrack) return null;
    return (
      vocalTrack.clips.find((c) => c.id === selectedClipId) ||
      vocalTrack.clips[vocalTrack.clips.length - 1] ||
      null
    );
  }, [vocalTrack, selectedClipId]);

  if (!project) return null;

  if (!vocalTrack) {
    return (
      <div className="p-6 flex flex-col items-center justify-center h-full gap-3 text-center text-xs text-slate-300">
        <Sparkles className="w-7 h-7 text-[var(--v-support-pink)]" />
        <div className="text-sm font-semibold text-white">Ready for Vocaloid, ElevenLabs AI Voices &amp; Recordings</div>
        <p className="text-slate-400 max-w-md">
          Create a Vocal / Audio track to generate synthetic Vocaloid singing lines, connect your ElevenLabs API key for TTS, record your mic, or apply CapCut-style Voice Changers.
        </p>
        <button
          onClick={() => addTrack('Vocal Track', 'audio')}
          className="studio-btn bg-gradient-to-r from-pink-500 to-violet-500 text-white font-semibold border-transparent px-4 py-2"
        >
          <Plus className="w-3.5 h-3.5" /> Create Vocal / AI Voice Track
        </button>
      </div>
    );
  }

  const applyPersona = (p: VocaloidPersonaMeta) => {
    setSelectedPersonaId(p.id);
    setVocBackend(p.backend);
    setVocFormant(p.formant_shift_st);
    setVibRate(p.vibrato_rate_hz);
    setVibDepth(p.vibrato_depth_cents);
    setVocBreath(p.breathiness);
    setVocBrightness(p.brightness);
    setVocPitchOffset(p.pitch_offset);
  };

  const updateClipLocal = (patch: Partial<NonNullable<typeof clip>>) => {
    if (!clip) return;
    const next = structuredClone(project);
    const trk = next.tracks.find((t) => t.id === vocalTrack.id);
    const cl = trk?.clips.find((c) => c.id === clip.id);
    if (!cl) return;
    Object.assign(cl, patch);
    commitProject(next, 'Updated vocal clip settings', false);
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await uploadAudioFile(vocalTrack.id, file, file.name.replace(/\.[^.]+$/, ''), 0);
    e.target.value = '';
  };

  const keyRootIdx = Math.max(0, NOTE_NAMES.indexOf(project.transport.key || 'D'));
  const scaleSteps = SCALE_INTERVALS[project.transport.scale] || SCALE_INTERVALS.minor;
  // Split on spaces and hyphens so hyphenated syllables (e.g. "to-night", "ge-ce") each get their own musical note
  const lyricWords = lyrics
    .trim()
    .split(/\s+/)
    .flatMap((tok) => (tok.length > 1 && tok.includes('-') ? tok.split('-').filter(Boolean) : [tok]))
    .filter(Boolean);
  const beatsPerWord = pace === 'slow' ? 1.35 : pace === 'fast' ? 0.55 : 0.85;

  const computeWordPitch = (idx: number): number => {
    const preset = MELODY_PRESETS[melodyMood] || MELODY_PRESETS.lullaby;
    const deg = preset.degrees[idx % preset.degrees.length];
    const baseOctaveMidi = 60 + keyRootIdx; // Natural vocal octave C4..B4
    const interval = scaleSteps[deg % scaleSteps.length] + Math.floor(deg / scaleSteps.length) * 12;
    const nudge = wordNudges[idx] || 0;
    return Math.max(48, Math.min(82, baseOctaveMidi + interval + vocPitchOffset + registerShift + nudge));
  };

  const nudgeWord = (idx: number, delta: number) => {
    setWordNudges((prev) => ({
      ...prev,
      [idx]: Math.max(-12, Math.min(12, (prev[idx] || 0) + delta)),
    }));
  };

  const runVocaloid = async () => {
    const words = lyricWords.length > 0 ? lyricWords : ['la', 'la', 'la', 'la'];
    let notes: Array<{ pitch: number; start_beat: number; duration_beat: number; velocity: number; lyric: string }> = [];
    let startBeat = Math.max(0, Math.round(currentBeat * 4) / 4);

    if (melodyMood === 'track_match' && sourceMidiTrackId) {
      const srcTrk = project.tracks.find((t) => t.id === sourceMidiTrackId);
      const srcClip = srcTrk?.clips.find((c) => c.notes.length > 0);
      if (srcClip) {
        const sorted = [...srcClip.notes].sort((a, b) => a.start_beat - b.start_beat).slice(0, Math.max(words.length, 16));
        startBeat = srcClip.start_beat;
        let cursor = 0;
        notes = words.map((word, i) => {
          const ref = sorted[i % sorted.length];
          // Auto-lift bass/cello notes into human singing range & cap long drone durations!
          const sungPitch = clampToHumanSingingRange(ref.pitch) + registerShift + (wordNudges[i] || 0);
          const dur = Math.max(0.4, Math.min(2.0, ref.duration_beat));
          const ev = {
            pitch: Math.max(48, Math.min(82, sungPitch)),
            start_beat: Number(cursor.toFixed(3)),
            duration_beat: Number((dur * 0.92).toFixed(3)),
            velocity: 108,
            lyric: word,
          };
          cursor += Math.min(2.0, Math.max(0.5, ref.duration_beat));
          return ev;
        });
      }
    }

    if (notes.length === 0) {
      notes = words.map((word, i) => {
        const isLast = i === words.length - 1;
        return {
          pitch: computeWordPitch(i),
          start_beat: Number((i * beatsPerWord).toFixed(3)),
          duration_beat: Number((isLast ? beatsPerWord * 1.45 : beatsPerWord * 0.98).toFixed(3)),
          velocity: 108,
          lyric: word,
        };
      });
    }

    const allPersonas = catalog?.vocaloid_personas?.length ? catalog.vocaloid_personas : BUILTIN_VOCALOID_PERSONAS;
    const personaName = allPersonas.find((p) => p.id === selectedPersonaId)?.name || 'CHiAKi';
    const created = await generateVocaloid(vocalTrack.id, {
      lyrics: words.join(' '),
      notes,
      backend: vocBackend,
      language: vocLanguage,
      voicebank: selectedVoicebank || undefined,
      start_beat: startBeat,
      vibrato_rate_hz: vibRate,
      vibrato_depth_cents: vibDepth,
      formant_shift_st: vocFormant,
      breathiness: vocBreath,
      brightness: vocBrightness,
      clip_name: `${selectedVoicebank || personaName}: ${words.join(' ').slice(0, 22)}`,
    });
    if (created) {
      seek(startBeat);
    }
  };

  const runHarmonyStack = async () => {
    if (!vocalTrack) return;
    setHarmonyBusy(true);
    try {
      const res = await virgoBridge.vocalsGenerateHarmony({
        track_id: vocalTrack.id,
        clip_id: clip?.id ?? null,
        preset: harmonyPreset,
        lyrics: lyricWords.join(' '),
        language: vocLanguage,
        voicebank: selectedVoicebank || null,
        synthesize_audio: true,
      });
      if (res?.ok) {
        useDawStore.getState().notify(
          res.summary || `Generated ${harmonyPreset} harmony stack (${res.created_tracks || 1} layer(s))`,
          'ui'
        );
      } else {
        useDawStore.getState().notify(res?.error || 'Harmony stack generation failed', 'error');
      }
    } catch (err: any) {
      useDawStore.getState().notify(err?.message || 'Harmony stack generation failed', 'error');
    } finally {
      setHarmonyBusy(false);
    }
  };

  const handleSaveElevenLabsKey = async () => {
    setElStatusMsg('Testing ElevenLabs key...');
    try {
      const res = await saveElevenLabsKey(elKeyInput.trim(), true);
      setElConfigured(res.configured);
      setElKeyPreview(res.key_preview || '');
      setElKeyInput('');
      const vs = res.voices || [];
      setElVoices(vs);
      if (vs.length > 0) setElVoiceId(vs[0].voice_id);
      setElStatusMsg(`Connected! Loaded ${vs.length} ElevenLabs voices.`);
    } catch (err: any) {
      setElStatusMsg(`Error: ${err?.message || err}`);
    }
  };

  const handleClearElevenLabsKey = async () => {
    await saveElevenLabsKey(null, false);
    setElConfigured(false);
    setElKeyPreview('');
    setElVoices([]);
    setElVoiceId('');
    setElStatusMsg('Disconnected ElevenLabs API key.');
  };

  // Pitch curve SVG geometry
  const pitchPts = clip?.pitch_curve || [];
  const validMidis = pitchPts.flatMap((p) => [p.raw_midi, p.corrected_midi].filter((v): v is number => v !== null));
  const minMidi = validMidis.length ? Math.floor(Math.min(...validMidis)) - 2 : 52;
  const maxMidi = validMidis.length ? Math.ceil(Math.max(...validMidis)) + 2 : 76;
  const spanMidi = Math.max(6, maxMidi - minMidi);
  const maxT = pitchPts.length ? Math.max(0.5, pitchPts[pitchPts.length - 1].time_s) : 4;

  const toPath = (field: 'raw_midi' | 'corrected_midi') => {
    let d = '';
    let open = false;
    for (const pt of pitchPts) {
      const m = pt[field];
      if (m === null || m === undefined) {
        open = false;
        continue;
      }
      const x = (pt.time_s / maxT) * 1000;
      const y = 110 - ((m - minMidi) / spanMidi) * 96;
      d += open ? ` L ${x.toFixed(1)} ${y.toFixed(1)}` : ` M ${x.toFixed(1)} ${y.toFixed(1)}`;
      open = true;
    }
    return d;
  };

  return (
    <div className="flex flex-col h-full virgo-bg overflow-hidden">
      {/* Vocal Header Bar */}
      <div className="min-h-9 py-1 virgo-panel border-b border-[var(--v-border)] px-3 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 shrink-0 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-[var(--v-support-pink)]">{tr ? 'Vokal Stüdyo' : 'Vocal Studio'} · {vocalTrack.name}</span>
          <select
            value={clip?.id || ''}
            onChange={(e) => selectTrack(vocalTrack.id, e.target.value)}
            className="studio-input py-0.5 max-w-[180px]"
          >
            {vocalTrack.clips.length === 0 && <option value="">{tr ? 'Henüz vokal klibi yok' : 'No vocal clip yet'}</option>}
            {vocalTrack.clips.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>

          <button
            onClick={() => toggleRecord()}
            className={`studio-btn ${isRecording ? 'bg-rose-600 text-white border-rose-400 animate-pulse' : 'text-rose-300'}`}
          >
            <Mic className="w-3.5 h-3.5" /> {isRecording ? (tr ? 'Kaydı Durdur' : 'Stop Rec') : (tr ? 'Mikrofon Kaydet' : 'Record Mic')}
          </button>

          <button
            onClick={() => setMicNoiseCancel(!micNoiseCancel)}
            className={`studio-btn text-[10.5px] ${
              micNoiseCancel
                ? 'bg-emerald-500/20 border-emerald-400/60 text-emerald-200'
                : 'text-slate-400 border-slate-700'
            }`}
            title={tr ? 'Kayıt sırasında canlı gürültü ve yankı engelleme' : 'Live Microphone Noise Suppression & Echo Cancellation during recording'}
          >
            {tr ? 'Gürültü Engelle:' : 'Noise Cancel:'} {micNoiseCancel ? (tr ? 'AÇIK' : 'ON') : (tr ? 'KAPALI' : 'OFF')}
          </button>

          <input
            ref={fileInputRef}
            type="file"
            accept=".wav,.mp3,.m4a,.flac,.ogg,.aac,audio/*"
            onChange={handleImportFile}
            className="hidden"
          />
          <button onClick={() => fileInputRef.current?.click()} className="studio-btn">
            <Upload className="w-3.5 h-3.5" /> {tr ? 'Vokal / TTS İçe Aktar' : 'Import Vocal / TTS'}
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          {clip && (
            <>
              <button
                onClick={() => updateClipLocal({ use_processed: !clip.use_processed })}
                className={`studio-btn font-mono ${clip.use_processed ? 'studio-btn-active' : 'text-amber-300'}`}
                title={tr ? 'Orijinal ham kayıtla işlenmiş sesi karşılaştır' : 'Non-destructive A/B comparison: raw original take is always preserved on disk'}
              >
                {clip.use_processed ? (tr ? 'A/B: İŞLENMİŞ' : 'A/B: PROCESSED') : (tr ? 'A/B: HAM ORİJİNAL' : 'A/B: RAW ORIGINAL')}
              </button>
              <button
                onClick={() =>
                  processVocalClip(vocalTrack.id, clip.id, {
                    autotune: clip.autotune,
                    vocal_chain: clip.vocal_chain,
                    voice_changer: clip.voice_changer,
                  })
                }
                className="studio-btn bg-sky-500/20 border-sky-400/50 text-sky-200 hover:bg-sky-500/30"
              >
                <Sparkles className="w-3.5 h-3.5" /> {tr ? 'Vokal Zincirini İşle' : 'Process Vocal Chain'}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Waveform + Before/After Pitch Curve Overlay */}
      <div className="px-2.5 pt-1.5 shrink-0">
        <FeatureInfoCard
          id="vocal-studio-card"
          topicId="vocal-autotune-guide"
          title="Vocal Studio, Auto-Tune & DiffSinger Singing"
          summary="Record mic takes, apply non-destructive Auto-Tune, or synthesize neural singing from lyrics + MIDI."
          compact
        />
      </div>
      <div className="h-28 bg-[#090c13] border-b border-[#222a3d] relative px-2 py-1 shrink-0">
        {clip ? (
          <svg viewBox="0 0 1000 116" preserveAspectRatio="none" className="w-full h-full">
            {/* Waveform background bars */}
            {clip.waveform_peaks.map((pk, i) => {
              const x = (i / Math.max(1, clip.waveform_peaks.length)) * 1000;
              const h = Math.max(2, pk * 92);
              return (
                <rect
                  key={i}
                  x={x}
                  y={58 - h / 2}
                  width={Math.max(1.8, 1000 / Math.max(1, clip.waveform_peaks.length) - 1)}
                  height={h}
                  fill="rgba(244,63,94,0.28)"
                />
              );
            })}
            {/* Raw Pitch Curve (Amber Dashed) */}
            {pitchPts.length > 0 && (
              <path
                d={toPath('raw_midi')}
                fill="none"
                stroke="#f59e0b"
                strokeWidth="1.8"
                strokeDasharray="5 3"
              />
            )}
            {/* Corrected Auto-Tune Pitch Curve (Cyan Solid) */}
            {pitchPts.length > 0 && (
              <path d={toPath('corrected_midi')} fill="none" stroke="#38bdf8" strokeWidth="2.4" />
            )}
          </svg>
        ) : (
          <div className="h-full flex items-center justify-center text-xs text-slate-500 gap-2">
            <Waves className="w-4 h-4" /> Record a live vocal, import a TTS `.wav`/`.mp3`, or generate a Vocaloid line below.
          </div>
        )}
        {clip && (
          <div className="absolute top-1.5 right-3 flex items-center gap-3 text-[10px] font-mono bg-black/60 px-2 py-0.5 rounded">
            <span className="text-amber-400">--- Raw Pitch</span>
            <span className="text-sky-400">─── Tuned Pitch</span>
            <span className="text-slate-400">Dur: {clip.duration_beats.toFixed(1)} beats</span>
          </div>
        )}
      </div>

      {/* Sub-module Tabs */}
      <div className="flex items-center gap-1 px-3 py-1.5 bg-[#111520] border-b border-[#222a3d] shrink-0">
        {[
          ['vocaloid', 'Vocaloid Synth Voices'],
          ['elevenlabs', 'ElevenLabs AI TTS (API)'],
          ['autotune', 'Auto-Tune / Pitch'],
          ['chain', 'Vocal Mastering Chain'],
          ['voice_changer', 'Voice Changer'],
        ].map(([id, label]) => (
          <button
            key={id}
            onClick={() => setSubTab(id as any)}
            className={`studio-btn ${subTab === id ? 'studio-btn-active' : ''}`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Active Vocal Processor Panel */}
      <div className="flex-1 overflow-y-auto p-3 text-xs">
        {subTab === 'autotune' && clip && (
          <div className="grid grid-cols-3 gap-4">
            <div className="space-y-2">
              <label className="flex items-center gap-2 font-semibold text-sky-300">
                <input
                  type="checkbox"
                  checked={clip.autotune.enabled}
                  onChange={(e) => updateClipLocal({ autotune: { ...clip.autotune, enabled: e.target.checked } })}
                />
                Enable Auto-Tune <HelpTip topicId="autotune-guide" />
              </label>
              <div>
                <div className="text-[10px] text-slate-400 mb-1">Correction Mode</div>
                <select
                  value={clip.autotune.mode}
                  onChange={(e) => updateClipLocal({ autotune: { ...clip.autotune, mode: e.target.value as any, enabled: true } })}
                  className="studio-input w-full"
                >
                  <option value="transparent">Transparent / Natural</option>
                  <option value="hard_tune">Modern Pop / Rap (Hard Tune)</option>
                  <option value="folk_gentle">Folk / Acoustic (Gentle + Vibrato)</option>
                  <option value="manual_snap">Manual Note Snap</option>
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <div className="text-[10px] text-slate-400 mb-1">Key Lock</div>
                  <select
                    value={clip.autotune.key || ''}
                    onChange={(e) => updateClipLocal({ autotune: { ...clip.autotune, key: e.target.value || null } })}
                    className="studio-input w-full"
                  >
                    <option value="">Song ({project.transport.key})</option>
                    {NOTE_NAMES.map((k) => <option key={k} value={k}>{k}</option>)}
                  </select>
                </div>
                <div>
                  <div className="text-[10px] text-slate-400 mb-1">Scale Lock</div>
                  <select
                    value={clip.autotune.scale || ''}
                    onChange={(e) => updateClipLocal({ autotune: { ...clip.autotune, scale: e.target.value || null } })}
                    className="studio-input w-full"
                  >
                    <option value="">Song ({project.transport.scale})</option>
                    {Object.entries(SCALE_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                  </select>
                </div>
              </div>
            </div>

            <div className="space-y-2.5">
              <div>
                <div className="flex justify-between text-[10px] text-slate-400">
                  <span>Retune Speed (0ms Robotic ↔ 200ms Natural)</span>
                  <span className="font-mono text-sky-300">{Math.round(clip.autotune.retune_speed_ms)} ms</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={200}
                  step={1}
                  value={clip.autotune.retune_speed_ms}
                  onChange={(e) => updateClipLocal({ autotune: { ...clip.autotune, retune_speed_ms: Number(e.target.value) } })}
                  className="w-full"
                />
              </div>
              <div>
                <div className="flex justify-between text-[10px] text-slate-400">
                  <span>Humanize / Vibrato Preserve</span>
                  <span className="font-mono text-sky-300">{Math.round(clip.autotune.humanize * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.02}
                  value={clip.autotune.humanize}
                  onChange={(e) => updateClipLocal({ autotune: { ...clip.autotune, humanize: Number(e.target.value) } })}
                  className="w-full"
                />
              </div>
            </div>

            <div className="space-y-2.5">
              <div>
                <div className="flex justify-between text-[10px] text-slate-400">
                  <span className="inline-flex items-center">
                    Formant Shift (Thickness / Brightness) <HelpTip topicId="formant-shift" align="right" />
                  </span>
                  <span className="font-mono text-sky-300">{clip.autotune.formant_shift_st.toFixed(1)} st</span>
                </div>
                <input
                  type="range"
                  min={-12}
                  max={12}
                  step={0.2}
                  value={clip.autotune.formant_shift_st}
                  onChange={(e) => updateClipLocal({ autotune: { ...clip.autotune, formant_shift_st: Number(e.target.value) } })}
                  className="w-full"
                />
              </div>
              <div>
                <div className="flex justify-between text-[10px] text-slate-400">
                  <span>Auto-Tune Mix / Amount</span>
                  <span className="font-mono text-sky-300">{Math.round(clip.autotune.mix * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.02}
                  value={clip.autotune.mix}
                  onChange={(e) => updateClipLocal({ autotune: { ...clip.autotune, mix: Number(e.target.value) } })}
                  className="w-full"
                />
              </div>
              <button
                onClick={() =>
                  processVocalClip(vocalTrack.id, clip.id, {
                    autotune: { ...clip.autotune, enabled: true },
                  })
                }
                className="studio-btn w-full justify-center bg-sky-600 hover:bg-sky-500 text-white border-sky-400 py-1.5"
              >
                <Sparkles className="w-3.5 h-3.5" /> Render Auto-Tune & Update Pitch Curve
              </button>
            </div>
          </div>
        )}

        {subTab === 'chain' && clip && (
          <div className="grid grid-cols-3 gap-4">
            <div className="space-y-2">
              <label className="flex items-center gap-2 font-semibold text-emerald-300">
                <input
                  type="checkbox"
                  checked={clip.vocal_chain.enabled}
                  onChange={(e) => updateClipLocal({ vocal_chain: { ...clip.vocal_chain, enabled: e.target.checked } })}
                />
                Enable Vocal Mastering Chain
              </label>
              <div>
                <div className="text-[10px] text-slate-400 mb-1">Studio Preset</div>
                <select
                  value={clip.vocal_chain.preset_name}
                  onChange={(e) => {
                    const pname = e.target.value;
                    const preset = catalog?.vocal_chain_presets?.[pname] || {};
                    updateClipLocal({ vocal_chain: { ...clip.vocal_chain, ...preset, preset_name: pname, enabled: true } });
                  }}
                  className="studio-input w-full"
                >
                  {Object.keys(catalog?.vocal_chain_presets || { 'Pop Glossy Present': {} }).map((p) => (
                    <option key={p} value={p}>{p}</option>
                  ))}
                </select>
              </div>
              {[
                ['noise_gate_db', 'Noise Gate dB', -75, -20, 1],
                ['de_esser_amount', 'De-Esser', 0, 1, 0.05],
                ['warmth_drive', 'Warmth / Sat', 0, 1, 0.02],
              ].map(([k, l, mn, mx, st]) => (
                <div key={String(k)}>
                  <div className="flex justify-between text-[10px] text-slate-400">
                    <span>{l}</span>
                    <span className="font-mono">{Number((clip.vocal_chain as any)[k]).toFixed(2)}</span>
                  </div>
                  <input
                    type="range"
                    min={Number(mn)}
                    max={Number(mx)}
                    step={Number(st)}
                    value={Number((clip.vocal_chain as any)[k])}
                    onChange={(e) => updateClipLocal({ vocal_chain: { ...clip.vocal_chain, [String(k)]: Number(e.target.value) } })}
                    className="w-full"
                  />
                </div>
              ))}
            </div>

            <div className="space-y-2">
              <div className="text-[10px] uppercase font-mono text-slate-400">Vocal EQ & Dynamics</div>
              {[
                ['eq_hpf_hz', 'HPF Cutoff Hz', 40, 220, 5],
                ['eq_warmth_db', 'Warmth 210Hz dB', -8, 8, 0.5],
                ['eq_presence_db', 'Presence 3.2k dB', -8, 8, 0.5],
                ['eq_air_db', 'Air 10kHz dB', -8, 8, 0.5],
                ['comp_threshold_db', 'Comp Thresh dB', -34, -4, 1],
                ['comp_ratio', 'Comp Ratio', 1.5, 10, 0.5],
              ].map(([k, l, mn, mx, st]) => (
                <div key={String(k)}>
                  <div className="flex justify-between text-[10px] text-slate-400">
                    <span>{l}</span>
                    <span className="font-mono">{Number((clip.vocal_chain as any)[k]).toFixed(1)}</span>
                  </div>
                  <input
                    type="range"
                    min={Number(mn)}
                    max={Number(mx)}
                    step={Number(st)}
                    value={Number((clip.vocal_chain as any)[k])}
                    onChange={(e) => updateClipLocal({ vocal_chain: { ...clip.vocal_chain, [String(k)]: Number(e.target.value) } })}
                    className="w-full"
                  />
                </div>
              ))}
            </div>

            <div className="space-y-2">
              <label className="flex items-center gap-2 font-semibold text-violet-300">
                <input
                  type="checkbox"
                  checked={clip.vocal_chain.harmony_enabled}
                  onChange={(e) => updateClipLocal({ vocal_chain: { ...clip.vocal_chain, harmony_enabled: e.target.checked } })}
                />
                Double-Track / Harmony Layer
              </label>
              <select
                value={clip.vocal_chain.harmony_mode}
                onChange={(e) => updateClipLocal({ vocal_chain: { ...clip.vocal_chain, harmony_mode: e.target.value as any } })}
                className="studio-input w-full"
              >
                <option value="unison_double">Stereo Unison Double</option>
                <option value="third_up">Diatonic +3rd Above</option>
                <option value="third_down">Diatonic -3rd Below</option>
                <option value="fifth_up">Perfect +5th Harmony</option>
                <option value="octave_up">Octave Up Shimmer</option>
              </select>
              {[
                ['harmony_mix', 'Harmony Mix', 0, 0.9, 0.02],
                ['reverb_send', 'Vocal Reverb', 0, 0.9, 0.02],
                ['delay_send', 'Vocal Delay', 0, 0.9, 0.02],
              ].map(([k, l, mn, mx, st]) => (
                <div key={String(k)}>
                  <div className="flex justify-between text-[10px] text-slate-400">
                    <span>{l}</span>
                    <span className="font-mono">{Math.round(Number((clip.vocal_chain as any)[k]) * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={Number(mn)}
                    max={Number(mx)}
                    step={Number(st)}
                    value={Number((clip.vocal_chain as any)[k])}
                    onChange={(e) => updateClipLocal({ vocal_chain: { ...clip.vocal_chain, [String(k)]: Number(e.target.value) } })}
                    className="w-full"
                  />
                </div>
              ))}
              <button
                onClick={() =>
                  processVocalClip(vocalTrack.id, clip.id, {
                    vocal_chain: { ...clip.vocal_chain, enabled: true },
                  })
                }
                className="studio-btn w-full justify-center bg-emerald-600 hover:bg-emerald-500 text-white border-emerald-400 py-1.5"
              >
                Render Vocal Mastering Chain
              </button>
            </div>
          </div>
        )}

        {subTab === 'vocaloid' && (
          <div className="space-y-2.5">
            {/* Pure-Rust DiffSinger ONNX Status + Multi-Voicebank Selector */}
            <div className="bg-violet-950/30 border border-violet-500/35 rounded px-3 py-1.5 flex items-center justify-between gap-2 flex-wrap text-[11px] text-violet-200">
              <span>
                <strong>Pure-Rust DiffSinger ONNX (Zero Python):</strong> Sings in <strong>EN / JA / TR</strong> tuned to <strong className="text-white">{project.transport.key} {project.transport.scale}</strong>.
              </span>
              <div className="flex items-center gap-2 shrink-0">
                {vocRuntime && (
                  <span
                    className={`text-[9.5px] font-mono px-1.5 py-0.5 rounded border ${
                      vocRuntime.gpu_accelerated
                        ? 'bg-emerald-500/20 text-emerald-200 border-emerald-400/40'
                        : 'bg-sky-500/15 text-sky-200 border-sky-400/35'
                    }`}
                  >
                    {vocRuntime.active_provider}
                  </span>
                )}
                {voicebanks.length > 0 && (
                  <select
                    value={selectedVoicebank}
                    onChange={(e) => setSelectedVoicebank(e.target.value)}
                    className="studio-input py-0.5 text-[10.5px] max-w-[160px]"
                    title="Select installed DiffSinger voicebank"
                  >
                    {voicebanks.map((vb) => (
                      <option key={vb.id} value={vb.name}>
                        {vb.name} ({vb.languages.slice(0, 3).join('/').toUpperCase() || 'MULTI'})
                      </option>
                    ))}
                  </select>
                )}
                <span className="text-[10px] font-mono text-violet-300">Beat {currentBeat.toFixed(1)}</span>
              </div>
            </div>

            {/* Step 1: Pick a Singer */}
            <div>
              <input
                ref={voicebankInputRef}
                type="file"
                accept=".zip"
                onChange={handleImportVoicebankZip}
                className="hidden"
              />
              <div className="flex items-center justify-between mb-1">
                <span className="text-[10px] font-mono uppercase text-violet-300">1. Pick a Neural Singer Style</span>
                <button
                  onClick={() => voicebankInputRef.current?.click()}
                  className="studio-btn py-0.5 px-2 text-[10px] text-violet-200 border-violet-400/50"
                  title="Import your own DiffSinger / OpenUtau voicebank (.zip) into assets/voicebanks/"
                >
                  <Upload className="w-3 h-3" /> Import Voicebank (.zip)
                </button>
              </div>
              <div className="grid grid-cols-6 gap-1.5">
                {BUILTIN_VOCALOID_PERSONAS.map((p) => {
                  const active = selectedPersonaId === p.id;
                  return (
                    <button
                      key={p.id}
                      onClick={() => applyPersona(p)}
                      className={`p-2 rounded border text-left transition-all ${
                        active
                          ? 'bg-violet-500/25 border-violet-400 shadow-[0_0_10px_rgba(167,139,250,0.3)]'
                          : 'bg-[#121624] border-[#252d42] hover:border-slate-500'
                      }`}
                    >
                      <div className="flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: p.color }} />
                        <span className="text-[11px] font-semibold text-white truncate">{p.name}</span>
                      </div>
                      <div className="text-[9.5px] text-slate-300 truncate mt-0.5">{p.subtitle}</div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Step 2 & 3: Lyrics + Language + Visual Syllable Strip + Easy Controls */}
            <div className="grid grid-cols-12 gap-3">
              <div className="col-span-8 space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] font-mono uppercase text-cyan-300">2. Lyrics &amp; Language</span>
                    <div className="flex items-center gap-0.5 bg-[#0b0f18] p-0.5 rounded border border-[#242c40]">
                      {(
                        [
                          ['auto', 'Auto'],
                          ['en', 'EN'],
                          ['ja', '日本語'],
                          ['tr', 'TR'],
                        ] as const
                      ).map(([code, lbl]) => (
                        <button
                          key={code}
                          onClick={() => setVocLanguage(code)}
                          className={`px-1.5 py-0.5 rounded text-[9.5px] font-medium transition-colors ${
                            vocLanguage === code
                              ? 'bg-cyan-500/25 text-cyan-200 border border-cyan-400/50'
                              : 'text-slate-400 hover:text-slate-200 border border-transparent'
                          }`}
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    {[
                      { label: 'EN', lang: 'en' as const, text: 'Stay with me to-night' },
                      { label: 'JA', lang: 'ja' as const, text: 'そら に ひかる ほし よ' },
                      { label: 'TR', lang: 'tr' as const, text: 'Ge-ce yıl-dız-lar par-lar' },
                    ].map((ex) => (
                      <button
                        key={ex.label}
                        onClick={() => {
                          setVocLanguage(ex.lang);
                          setLyrics(ex.text);
                          setWordNudges({});
                        }}
                        className="px-1.5 py-0.5 rounded bg-[#141926] hover:bg-[#1e2638] text-[9.5px] text-slate-300 border border-[#262f42]"
                      >
                        Try {ex.label}
                      </button>
                    ))}
                  </div>
                </div>

                <input
                  value={lyrics}
                  onChange={(e) => setLyrics(e.target.value)}
                  className="studio-input w-full text-xs py-1.5"
                  placeholder="Type EN, JA (そら / sora), or TR lyrics — separate syllables with spaces or hyphens (to-night, ge-ce)..."
                />

                {/* Visual Word-by-Word Pitch Pills (Click Up/Down arrows instead of MIDI numbers!) */}
                {lyricWords.length > 0 && (
                  <div className="bg-[#0b0f18] border border-[var(--v-border-soft)] rounded p-2">
                    <div className="flex items-center justify-between text-[9.5px] text-slate-400 mb-1.5">
                      <span>Tap ▲ / ▼ on any word to sing it higher or lower:</span>
                      {Object.keys(wordNudges).length > 0 && (
                        <button onClick={() => setWordNudges({})} className="text-cyan-300 hover:underline">
                          Reset Pitches
                        </button>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {lyricWords.slice(0, 14).map((w, i) => {
                        const pitch = computeWordPitch(i);
                        return (
                          <div
                            key={`${w}-${i}`}
                            className="bg-[#151b2b] border border-violet-500/35 rounded px-2 py-1 flex items-center gap-1.5"
                          >
                            <div>
                              <div className="text-[11px] font-medium text-white leading-none">{w}</div>
                              <div className="text-[9px] font-mono text-violet-300 mt-0.5">{midiToLabel(pitch)}</div>
                            </div>
                            <div className="flex flex-col">
                              <button
                                onClick={() => nudgeWord(i, 2)}
                                className="text-slate-400 hover:text-white leading-none"
                                title="Sing this word higher"
                              >
                                <ChevronUp className="w-3 h-3" />
                              </button>
                              <button
                                onClick={() => nudgeWord(i, -2)}
                                className="text-slate-400 hover:text-white leading-none"
                                title="Sing this word lower"
                              >
                                <ChevronDown className="w-3 h-3" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Step 3: Melody Mood Selector */}
                <div className="space-y-1.5">
                  <div className="text-[10px] font-mono uppercase text-emerald-300">3. Pick Melody Style</div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {Object.entries(MELODY_PRESETS).map(([id, m]) => (
                      <button
                        key={id}
                        onClick={() => {
                          setMelodyMood(id);
                          if (id === 'track_match' && !sourceMidiTrackId && midiTracks.length > 0) {
                            setSourceMidiTrackId(midiTracks[0].id);
                          }
                        }}
                        title={m.desc}
                        className={`px-2.5 py-1 rounded text-[10.5px] font-medium border transition-colors ${
                          melodyMood === id
                            ? 'bg-emerald-500/20 border-emerald-400 text-emerald-200'
                            : 'bg-[#141926] border-[#262f42] text-slate-300 hover:border-slate-500'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                    {melodyMood === 'track_match' && (
                      <select
                        value={sourceMidiTrackId}
                        onChange={(e) => setSourceMidiTrackId(e.target.value)}
                        className="studio-input py-1 text-[10.5px]"
                      >
                        {midiTracks.map((mt) => (
                          <option key={mt.id} value={mt.id}>
                            Follow: {mt.name} (Auto Vocal Range)
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                </div>
              </div>

              {/* Right Column: Plain-English Pace, Height, Tone & Sing It! */}
              <div className="col-span-4 bg-[#0d111b] border border-[var(--v-border-soft)] rounded p-2.5 space-y-2">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <div className="text-[9.5px] text-slate-400 mb-1">Singing Speed</div>
                    <div className="grid grid-cols-3 gap-0.5">
                      {(['slow', 'normal', 'fast'] as const).map((sp) => (
                        <button
                          key={sp}
                          onClick={() => setPace(sp)}
                          className={`py-1 rounded text-[9.5px] capitalize border ${
                            pace === sp ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200' : 'bg-[#151a26] border-transparent text-slate-400'
                          }`}
                        >
                          {sp}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <div className="text-[9.5px] text-slate-400 mb-1">Voice Height</div>
                    <div className="grid grid-cols-3 gap-0.5">
                      {[
                        [-5, 'Low'],
                        [0, 'Mid'],
                        [5, 'High'],
                      ].map(([val, lbl]) => (
                        <button
                          key={String(lbl)}
                          onClick={() => setRegisterShift(Number(val))}
                          className={`py-1 rounded text-[9.5px] border ${
                            registerShift === Number(val)
                              ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                              : 'bg-[#151a26] border-transparent text-slate-400'
                          }`}
                        >
                          {String(lbl)}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div>
                  <div className="flex justify-between text-[9.5px] text-slate-400">
                    <span>Voice Tone (Deeper ↔ Brighter)</span>
                    <span className="font-mono text-slate-200">{vocFormant > 0 ? `+${vocFormant.toFixed(1)}` : vocFormant.toFixed(1)}</span>
                  </div>
                  <input type="range" min={-5} max={5} step={0.2} value={vocFormant} onChange={(e) => setVocFormant(Number(e.target.value))} className="w-full h-1" />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <div className="flex justify-between text-[9.5px] text-slate-400">
                      <span>Singing Wave</span>
                      <span className="font-mono">{Math.round((vibDepth / 70) * 100)}%</span>
                    </div>
                    <input type="range" min={0} max={70} step={2} value={vibDepth} onChange={(e) => setVibDepth(Number(e.target.value))} className="w-full h-1" />
                  </div>
                  <div>
                    <div className="flex justify-between text-[9.5px] text-slate-400">
                      <span>Airy Breath</span>
                      <span className="font-mono">{Math.round(vocBreath * 200)}%</span>
                    </div>
                    <input type="range" min={0} max={0.5} step={0.02} value={vocBreath} onChange={(e) => setVocBreath(Number(e.target.value))} className="w-full h-1" />
                  </div>
                </div>

                <div className="flex gap-1.5 pt-1">
                  <button
                    onClick={runVocaloid}
                    disabled={!!busyLabel}
                    className="studio-btn flex-1 justify-center bg-gradient-to-r from-violet-500 to-fuchsia-500 hover:brightness-110 text-white font-bold border-transparent py-2"
                  >
                    <Wand2 className="w-3.5 h-3.5" /> Sing It!
                  </button>
                  <button
                    onClick={() => (isPlaying ? pause() : play())}
                    className={`studio-btn px-3 py-2 ${isPlaying ? 'border-amber-400 text-amber-300' : 'border-emerald-400/60 text-emerald-300'}`}
                    title="Play / Pause to listen immediately"
                  >
                    {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  </button>
                </div>

                {/* 1-Click Diatonic Harmony & Choir Stack Generator */}
                <div className="pt-1.5 border-t border-[var(--v-border-soft)] space-y-1">
                  <div className="text-[9.5px] font-mono uppercase text-fuchsia-300">1-Click Harmony / Choir Stack</div>
                  <div className="flex gap-1">
                    <select
                      value={harmonyPreset}
                      onChange={(e) => setHarmonyPreset(e.target.value)}
                      className="studio-input flex-1 py-1 text-[10px]"
                    >
                      <option value="pop_duo">Pop Duo (3rd Above + Octave Air)</option>
                      <option value="third_above">Diatonic 3rd Above</option>
                      <option value="third_below">Diatonic 3rd Below</option>
                      <option value="fifth_above">Power 5th Above</option>
                      <option value="octave_up">High Octave Doubler</option>
                      <option value="octave_down">Low Octave Warmth</option>
                      <option value="choir_satb">4-Part SATB Choir Stack</option>
                    </select>
                    <button
                      onClick={runHarmonyStack}
                      disabled={harmonyBusy || !!busyLabel}
                      className="studio-btn px-2 py-1 text-[10px] bg-fuchsia-500/20 border-fuchsia-400/50 text-fuchsia-200 hover:bg-fuchsia-500/30 shrink-0"
                      title="Generate scale-locked diatonic vocal harmonies with stereo pan & micro-timing"
                    >
                      <Sparkles className="w-3 h-3" /> {harmonyBusy ? '...' : 'Harmonize'}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {subTab === 'elevenlabs' && (
          <div className="grid grid-cols-3 gap-4">
            {/* API Key Setup */}
            <div className="bg-[#0e121d] border border-[var(--v-border-soft)] rounded p-3 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-cyan-300 flex items-center gap-1.5">
                  <KeyRound className="w-3.5 h-3.5" /> ElevenLabs API Key
                </span>
                <span
                  className={`text-[9.5px] font-mono px-1.5 py-0.5 rounded ${
                    elConfigured ? 'bg-emerald-500/20 text-emerald-300' : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  {elConfigured ? `Connected (${elKeyPreview})` : 'Not Connected'}
                </span>
              </div>
              <p className="text-[10.5px] text-slate-400 leading-relaxed">
                Stored securely in <strong className="text-slate-200">Windows Credential Manager</strong> (OS DPAPI). Never written to plaintext files or included in <code>.virgodaw</code> exports.
              </p>
              <input
                type="password"
                value={elKeyInput}
                onChange={(e) => setElKeyInput(e.target.value)}
                placeholder="Paste sk_... ElevenLabs API key"
                className="studio-input w-full text-xs font-mono"
              />
              <div className="flex gap-1.5">
                <button
                  onClick={handleSaveElevenLabsKey}
                  disabled={!elKeyInput.trim()}
                  className="studio-btn flex-1 justify-center bg-cyan-500/20 border-cyan-400/60 text-cyan-200 disabled:opacity-40"
                >
                  Connect &amp; Load Voices
                </button>
                {elConfigured && (
                  <button onClick={handleClearElevenLabsKey} className="studio-btn text-rose-300 border-rose-500/40">
                    Clear
                  </button>
                )}
              </div>
              {elStatusMsg && <div className="text-[10.5px] font-mono text-amber-300">{elStatusMsg}</div>}
            </div>

            {/* Script & Voice Selection */}
            <div className="col-span-2 bg-[#0e121d] border border-[var(--v-border-soft)] rounded p-3 space-y-2.5">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <div className="text-[10px] text-slate-400 mb-1">Voice ({elVoices.length} available)</div>
                  <select
                    value={elVoiceId}
                    onChange={(e) => setElVoiceId(e.target.value)}
                    disabled={!elConfigured || elVoices.length === 0}
                    className="studio-input w-full"
                  >
                    {elVoices.length === 0 && <option value="">Connect API key to load voices</option>}
                    {elVoices.map((v) => (
                      <option key={v.voice_id} value={v.voice_id}>
                        {v.name} {v.gender ? `(${v.gender})` : ''} {v.accent ? `· ${v.accent}` : ''}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <div className="text-[10px] text-slate-400 mb-1">Model</div>
                  <select value={elModelId} onChange={(e) => setElModelId(e.target.value)} className="studio-input w-full">
                    <option value="eleven_v3">Eleven v3 (Expressive [singing] &amp; [emotion] tags)</option>
                    <option value="eleven_v4">Eleven v4 (Next-Gen Expressive)</option>
                    <option value="eleven_multilingual_v2">Eleven Multilingual v2 (Classic)</option>
                    <option value="eleven_turbo_v2_5">Eleven Turbo v2.5 (Fast)</option>
                    <option value="eleven_flash_v2_5">Eleven Flash v2.5 (Ultra Low Latency)</option>
                  </select>
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <span className="text-[10px] text-slate-400">Script / Lyrics (Eleven v3 supports [emotion] &amp; [singing] tags)</span>
                  <div className="flex items-center gap-1">
                    {['[sings]', '[whispers]', '[slows down]', '[drawn out]', '[pause]'].map((tag) => (
                      <button
                        key={tag}
                        onClick={() => setElText((prev) => `${tag} ${prev}`)}
                        className="px-1.5 py-0.5 rounded bg-[#141a28] hover:bg-[#1e273b] text-[9.5px] font-mono text-cyan-300 border border-[#263046]"
                      >
                        +{tag}
                      </button>
                    ))}
                  </div>
                </div>
                <textarea
                  rows={2}
                  value={elText}
                  onChange={(e) => setElText(e.target.value)}
                  className="studio-input w-full text-xs resize-none"
                  placeholder="Type lyrics or narration — use [singing softly], [whispers], [melancholic] and ... for slow pacing..."
                />
              </div>

              <div className="grid grid-cols-4 gap-2 items-end">
                <div>
                  <div className="flex justify-between text-[10px] text-slate-400">
                    <span>Speed</span>
                    <span className="font-mono">{elSpeed.toFixed(2)}x</span>
                  </div>
                  <input type="range" min={0.7} max={1.2} step={0.02} value={elSpeed} onChange={(e) => setElSpeed(Number(e.target.value))} className="w-full" />
                </div>
                <div>
                  <div className="flex justify-between text-[10px] text-slate-400">
                    <span>Creativity</span>
                    <span className="font-mono">{elStability <= 0.25 ? 'Creative' : elStability <= 0.75 ? 'Natural' : 'Stable'}</span>
                  </div>
                  <input type="range" min={0} max={1} step={0.5} value={elStability} onChange={(e) => setElStability(Number(e.target.value))} className="w-full" />
                </div>
                <div>
                  <div className="flex justify-between text-[10px] text-slate-400">
                    <span>Similarity</span>
                    <span className="font-mono">{Math.round(elSimilarity * 100)}%</span>
                  </div>
                  <input type="range" min={0} max={1} step={0.05} value={elSimilarity} onChange={(e) => setElSimilarity(Number(e.target.value))} className="w-full" />
                </div>
                <button
                  onClick={() =>
                    generateElevenLabsTts({
                      text: elText,
                      voice_id: elVoiceId,
                      track_id: vocalTrack.id,
                      start_beat: Math.max(0, Math.round(currentBeat * 4) / 4),
                      model_id: elModelId,
                      stability: elStability,
                      similarity_boost: elSimilarity,
                      style: elStyle,
                      speed: elSpeed,
                    })
                  }
                  disabled={!elConfigured || !elVoiceId || !elText.trim() || !!busyLabel}
                  className="studio-btn justify-center py-1.5 bg-gradient-to-r from-cyan-400 to-emerald-400 text-black font-bold border-transparent disabled:opacity-40"
                >
                  <Sparkles className="w-3.5 h-3.5" /> Generate Voice
                </button>
              </div>
            </div>
          </div>
        )}

        {subTab === 'voice_changer' && (
          <div className="bg-[#0e121d] border border-cyan-500/40 rounded p-4 flex items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="text-sm font-semibold text-cyan-200 flex items-center gap-1.5">
                <Wand2 className="w-4 h-4" /> CapCut-Style Voice Changer (38 Presets)
              </div>
              <p className="text-xs text-slate-400">
                Browse <strong>Voice Filters</strong>, <strong>Voice Characters</strong>, and <strong>Speech to Song</strong> presets with Strength, Pitch, Timbre, and Quantity sliders directly in the right-side Properties panel.
              </p>
            </div>
            <button
              onClick={() => setInspectorTab('voice_changer')}
              className="studio-btn bg-gradient-to-r from-cyan-400 to-emerald-400 text-black font-bold border-transparent px-4 py-2 shrink-0"
            >
              Open Voice Changer Panel
            </button>
          </div>
        )}

        {subTab !== 'vocaloid' && subTab !== 'elevenlabs' && subTab !== 'voice_changer' && !clip && (
          <div className="text-slate-500 text-center py-6">
            Record a vocal take, import an external `.wav`/`.mp3`, or generate a Vocaloid clip first to edit Auto-Tune, Vocal Chain, or Voice Changer.
          </div>
        )}
      </div>
    </div>
  );
};
