import type { Clip, ProjectState, Track, VisualizerSettings } from '../types/daw';
import type { MeterSnapshot } from '../audio/AudioEngine';
import {
  ActiveVisualizerNote,
  DetectedLyricPhraseMeta,
  LyricPhraseOverride,
  LyricWordToken,
  PersistentNoteParticle,
  resolveEffectiveSettingsForScene,
  resolveLyricStyle,
  SyncedLyricPhrase,
  VISUALIZER_PALETTES,
  VisualizerFrame,
  VisualizerPalette,
} from './visualizerTypes';

export interface FrameBuildOptions {
  project: ProjectState;
  settings: VisualizerSettings;
  width: number;
  height: number;
  beat: number;
  timeSec: number;
  idleLoopOffset?: number;
  meters?: MeterSnapshot | null;
  offlineEnergy?: number;
  offlineBass?: number;
  state: Record<string, any>;
}

/** Resolve active BPM at a beat from project.transport.tempo_map (step or ramp). */
export function resolveBpmAtBeat(project: ProjectState, beat: number): number {
  const base = project.transport.bpm || 120;
  const map = project.transport.tempo_map;
  if (!map || map.length === 0) return base;
  const sorted = [...map].sort((a, b) => a.beat - b.beat);
  let active = base;
  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i];
    if (beat < cur.beat) break;
    active = cur.bpm;
    const next = sorted[i + 1];
    if (next && next.curve === 'ramp' && beat < next.beat && next.beat > cur.beat) {
      const t = (beat - cur.beat) / (next.beat - cur.beat);
      return cur.bpm + (next.bpm - cur.bpm) * t;
    }
  }
  return active;
}

export function secondsToBeat(project: ProjectState, timeSec: number): number {
  const bpm = project.transport.bpm || 120;
  return (Math.max(0, timeSec) * bpm) / 60;
}

export function beatToSeconds(project: ProjectState, beat: number): number {
  const bpm = project.transport.bpm || 120;
  return (Math.max(0, beat) * 60) / bpm;
}

function hashStr(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000;
}

function perceptualLevel(linearPeak: number): number {
  if (linearPeak <= 0.0005) return 0;
  return Math.min(1, Math.pow(linearPeak, 0.62) * 1.18);
}

export function resolveEffectiveSceneAndPalette(
  project: ProjectState,
  settings: VisualizerSettings,
  beat: number,
): {
  sceneId: string;
  palette: VisualizerPalette;
  cueIntensity: number;
  activeSection: { name: string; color: string } | null;
} {
  let activeSection: { name: string; color: string } | null = null;
  const markers = project.markers || [];
  if (markers.length > 0) {
    const sorted = [...markers].sort((a, b) => a.beat - b.beat);
    for (const m of sorted) {
      if (beat >= m.beat) {
        activeSection = { name: m.name, color: m.color || '#4ade80' };
      } else {
        break;
      }
    }
  }

  let sceneId = settings.scene_id || 'neon_rain';
  let paletteId = settings.palette || 'neon_rain';
  let cueIntensity = 1.0;

  if (activeSection && settings.section_cues?.length) {
    const cue = settings.section_cues.find(
      (c) => c.marker_name.trim().toLowerCase() === activeSection!.name.trim().toLowerCase(),
    );
    if (cue) {
      if (cue.scene_id) sceneId = cue.scene_id;
      if (cue.palette) paletteId = cue.palette;
      if (typeof cue.intensity === 'number' && Number.isFinite(cue.intensity)) {
        cueIntensity = Math.max(0.2, Math.min(2.0, cue.intensity));
      }
    }
  }

  const palette = VISUALIZER_PALETTES[paletteId] || VISUALIZER_PALETTES.neon_rain;
  return { sceneId, palette, cueIntensity, activeSection };
}

const NON_LYRIC_CLIP_RE = /\b(choir|swell|breath|halo|pad|sparkle|ending|bed|clip\s*\d+|harmony|stems?)\b/i;

function extractLyricFromClipName(track: Track, clip: Clip): string | null {
  const bus = (track.bus || '').toLowerCase();
  const tName = (track.name || '').toLowerCase();
  const isVocalTrack =
    bus.includes('vocal') ||
    tName.includes('vocal') ||
    tName.includes('sing') ||
    tName.includes('voice') ||
    tName.includes('chiaki');
  if (!isVocalTrack) return null;
  if (tName.includes('choir') || tName.includes('harmony') || tName.includes('backing')) return null;

  const rawName = (clip.name || '').trim();
  if (!rawName || NON_LYRIC_CLIP_RE.test(rawName)) return null;
  const colonIdx = rawName.indexOf(':');
  if (colonIdx < 0) return null;
  const after = rawName.slice(colonIdx + 1).trim();
  if (!after || after.length < 2) return null;
  return after;
}

/**
 * Extract real timed vocal phrases from any unmuted clip (including compound children):
 * 1. Exact per-note `note.lyric` syllables (Vocal Studio / MIDI vocal notes)
 * 2. `clip.vocaloid_lyrics` aligned directly onto `clip.notes` or `clip.waveform_peaks`
 * 3. Vocal clip display names (`"EN 1: A year stretched like a decade"`) on audible lead vocal tracks
 */
function extractClipLyricWords(
  track: Track,
  clip: Clip,
  outPhrases: Array<{ key: string; startBeat: number; words: Array<{ word: string; startBeat: number; endBeat: number }> }>,
) {
  if (clip.muted) return;

  if (clip.is_compound && clip.compound_children?.length) {
    for (const child of clip.compound_children) {
      if (child?.clip) extractClipLyricWords(track, child.clip, outPhrases);
    }
    return;
  }

  const notes = clip.notes || [];
  const notedWords: Array<{ word: string; startBeat: number; endBeat: number }> = [];
  for (const n of notes) {
    if (n.lyric && n.lyric.trim()) {
      const absStart = clip.start_beat + n.start_beat;
      const absEnd = absStart + Math.max(0.08, n.duration_beat);
      notedWords.push({ word: n.lyric.trim(), startBeat: absStart, endBeat: absEnd });
    }
  }
  if (notedWords.length > 0) {
    const key = notedWords.map((w) => w.word.toLowerCase()).join(' ');
    outPhrases.push({ key, startBeat: notedWords[0].startBeat, words: notedWords });
    return;
  }

  const rawText = clip.vocaloid_lyrics?.trim() || extractLyricFromClipName(track, clip);
  if (!rawText) return;
  const words = rawText.split(/\s+/).filter(Boolean);
  if (words.length === 0) return;

  const phraseWords: Array<{ word: string; startBeat: number; endBeat: number }> = [];

  if (notes.length > 0) {
    const sortedNotes = [...notes].sort((a, b) => a.start_beat - b.start_beat);
    for (let i = 0; i < words.length; i++) {
      const noteIdx = Math.min(
        sortedNotes.length - 1,
        Math.floor((i * sortedNotes.length) / words.length),
      );
      const n = sortedNotes[noteIdx];
      const absStart = clip.start_beat + n.start_beat;
      const absEnd = absStart + Math.max(0.12, n.duration_beat);
      phraseWords.push({ word: words[i], startBeat: absStart, endBeat: absEnd });
    }
  } else {
    // Trim leading/trailing silence using waveform_peaks so words lock to actual vocal singing!
    let activeStartFrac = 0.03;
    let activeEndFrac = 0.94;
    const peaks = clip.waveform_peaks;
    if (peaks && peaks.length >= 8) {
      const maxP = peaks.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
      if (maxP > 0.001) {
        const thresh = maxP * 0.09;
        const first = peaks.findIndex((v) => Math.abs(v) >= thresh);
        let last = peaks.length - 1;
        while (last > first && Math.abs(peaks[last]) < thresh) last--;
        if (first >= 0 && last > first) {
          activeStartFrac = first / peaks.length;
          activeEndFrac = (last + 1) / peaks.length;
        }
      }
    }

    const sungStart = clip.start_beat + clip.duration_beats * activeStartFrac;
    const sungDur = Math.max(0.6, clip.duration_beats * Math.max(0.18, activeEndFrac - activeStartFrac));
    const totalChars = words.reduce((acc, w) => acc + Math.max(2, w.length), 0);
    let cursor = sungStart;
    for (const w of words) {
      const wDur = (Math.max(2, w.length) / totalChars) * sungDur;
      phraseWords.push({ word: w, startBeat: cursor, endBeat: cursor + wDur });
      cursor += wDur;
    }
  }

  if (phraseWords.length > 0) {
    const key = words.map((w) => w.toLowerCase()).join(' ');
    outPhrases.push({ key, startBeat: phraseWords[0].startBeat, words: phraseWords });
  }
}

/** Build word-synced phrase from real Vocal Studio / clip lyrics or custom/LRC lyrics with manual timing offsets & per-phrase overrides. */
function buildSyncedLyricPhrase(
  rawWords: Array<{ word: string; startBeat: number; endBeat: number }>,
  beat: number,
  bpm: number,
  customLyricsText: string | undefined,
  songBeats: number,
  globalOffsetBeats: number,
  phraseOverrides: Record<string, LyricPhraseOverride>,
): {
  phrase: SyncedLyricPhrase | null;
  allPhrases: DetectedLyricPhraseMeta[];
  source: 'vocal_studio' | 'custom' | 'none';
  wordCount: number;
} {
  let tokens = rawWords;
  let source: 'vocal_studio' | 'custom' | 'none' = rawWords.length > 0 ? 'vocal_studio' : 'none';

  if (customLyricsText && customLyricsText.trim()) {
    const rawLines = customLyricsText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const lrcRegex = /^\[(\d{1,2}):(\d{2}(?:\.\d{1,3})?)\]\s*(.*)$/;
    const lrcParsed: Array<{ startBeat: number; text: string }> = [];
    for (const line of rawLines) {
      const m = line.match(lrcRegex);
      if (m) {
        const sec = Number(m[1]) * 60 + Number(m[2]);
        const txt = (m[3] || '').trim();
        if (txt) lrcParsed.push({ startBeat: (sec * bpm) / 60, text: txt });
      }
    }

    if (lrcParsed.length > 0) {
      lrcParsed.sort((a, b) => a.startBeat - b.startBeat);
      tokens = [];
      lrcParsed.forEach((entry, idx) => {
        const nextBeat = lrcParsed[idx + 1]?.startBeat ?? entry.startBeat + 8;
        const lineDur = Math.max(1.5, Math.min(12, nextBeat - entry.startBeat - 0.15));
        const words = entry.text.split(/\s+/).filter(Boolean);
        const wDur = lineDur / Math.max(1, words.length);
        words.forEach((w, wi) => {
          tokens.push({
            word: w,
            startBeat: entry.startBeat + wi * wDur,
            endBeat: entry.startBeat + (wi + 1) * wDur,
          });
        });
      });
      source = 'custom';
    } else if (rawLines.length > 0) {
      const beatsPerLine = Math.max(4, Math.min(12, songBeats / rawLines.length));
      tokens = [];
      rawLines.forEach((line, li) => {
        const lineStart = li * beatsPerLine;
        const words = line.split(/\s+/).filter(Boolean);
        const wDur = (beatsPerLine * 0.85) / Math.max(1, words.length);
        words.forEach((w, wi) => {
          tokens.push({
            word: w,
            startBeat: lineStart + wi * wDur,
            endBeat: lineStart + (wi + 1) * wDur,
          });
        });
      });
      source = 'custom';
    }
  }

  if (tokens.length === 0) {
    return { phrase: null, allPhrases: [], source: 'none', wordCount: 0 };
  }

  // Group into natural musical phrases (split on rest gap > 1.5 beats or max 7 words)
  const rawGrouped: Array<Array<{ word: string; startBeat: number; endBeat: number }>> = [];
  let cur: Array<{ word: string; startBeat: number; endBeat: number }> = [];
  for (const tok of tokens) {
    if (cur.length > 0) {
      const prev = cur[cur.length - 1];
      if (tok.startBeat - prev.endBeat > 1.5 || cur.length >= 7) {
        rawGrouped.push(cur);
        cur = [];
      }
    }
    cur.push(tok);
  }
  if (cur.length > 0) rawGrouped.push(cur);

  // Apply global lyric offset + per-phrase manual timing overrides
  const allPhrases: DetectedLyricPhraseMeta[] = [];
  const adjustedPhrases: Array<Array<{ word: string; startBeat: number; endBeat: number }>> = [];

  rawGrouped.forEach((ph, phIdx) => {
    const line = ph.map((w) => w.word).join(' ');
    const key = `p${phIdx}:${line.toLowerCase().slice(0, 32)}`;
    const baseStart = ph[0].startBeat;
    const baseEnd = ph[ph.length - 1].endBeat;
    const ov = phraseOverrides[key];
    const startShift = globalOffsetBeats + (ov?.startOffsetBeats || 0);
    const durScale = ov?.durationScale && Number.isFinite(ov.durationScale)
      ? Math.max(0.4, Math.min(2.5, ov.durationScale))
      : 1.0;

    const adj = ph.map((w, wi) => {
      const wordOv = ov?.words?.[wi];
      if (wordOv && Number.isFinite(wordOv.startBeat) && Number.isFinite(wordOv.endBeat)) {
        return {
          word: w.word,
          startBeat: Math.max(0, wordOv.startBeat),
          endBeat: Math.max(wordOv.startBeat + 0.08, wordOv.endBeat),
          overridden: true,
        };
      }
      const relStart = (w.startBeat - baseStart) * durScale;
      const relEnd = (w.endBeat - baseStart) * durScale;
      return {
        word: w.word,
        startBeat: Math.max(0, baseStart + startShift + relStart),
        endBeat: Math.max(0.05, baseStart + startShift + relEnd),
        overridden: false,
      };
    });
    adjustedPhrases.push(adj);
    allPhrases.push({
      key,
      line,
      baseStartBeat: baseStart,
      baseEndBeat: baseEnd,
      startBeat: Math.min(...adj.map((x) => x.startBeat)),
      endBeat: Math.max(...adj.map((x) => x.endBeat)),
      words: adj.map((aw, wi) => ({
        index: wi,
        word: aw.word,
        baseStartBeat: ph[wi].startBeat,
        baseEndBeat: ph[wi].endBeat,
        startBeat: aw.startBeat,
        endBeat: aw.endBeat,
        overridden: aw.overridden,
      })),
    });
  });

  // Find active phrase (show slightly early by 0.40 beat, linger 0.65 beat)
  let chosen: Array<{ word: string; startBeat: number; endBeat: number }> | null = null;
  for (const ph of adjustedPhrases) {
    const pStart = ph[0].startBeat - 0.40;
    const pEnd = ph[ph.length - 1].endBeat + 0.65;
    if (beat >= pStart && beat <= pEnd) {
      chosen = ph;
      break;
    }
  }
  if (!chosen) {
    return { phrase: null, allPhrases, source, wordCount: tokens.length };
  }

  let activeIndex = -1;
  const wordTokens: LyricWordToken[] = chosen.map((w, idx) => {
    const dur = Math.max(0.12, w.endBeat - w.startBeat);
    const prog = (beat - w.startBeat) / dur;
    const active = beat >= w.startBeat - 0.05 && beat <= w.endBeat + 0.08;
    const sung = beat > w.endBeat + 0.08;
    if (active) activeIndex = idx;
    return {
      word: w.word,
      startBeat: w.startBeat,
      endBeat: w.endBeat,
      progress: prog,
      active,
      sung,
    };
  });

  if (activeIndex < 0) {
    for (let i = wordTokens.length - 1; i >= 0; i--) {
      if (wordTokens[i].sung) {
        activeIndex = i;
        break;
      }
    }
  }

  return {
    phrase: {
      line: wordTokens.map((w) => w.word).join(' '),
      words: wordTokens,
      activeIndex,
      startBeat: chosen[0].startBeat,
      endBeat: chosen[chosen.length - 1].endBeat,
    },
    allPhrases,
    source,
    wordCount: tokens.length,
  };
}

export function buildVisualizerFrame(opts: FrameBuildOptions): {
  frame: VisualizerFrame;
  effectiveSceneId: string;
} {
  const { project, width, height, beat, timeSec, meters, state } = opts;
  const settings = resolveEffectiveSettingsForScene(opts.settings, opts.settings.scene_id);
  const bpm = resolveBpmAtBeat(project, beat);
  const tsNum = project.transport.time_signature_num || 4;
  const songBeats = Math.max(4, (project.transport.song_length_bars || 16) * tsNum);
  const progress = Math.max(0, Math.min(1, beat / songBeats));
  const beatPhase = ((beat % 1) + 1) % 1;
  const bar = Math.floor(beat / tsNum) + 1;

  // Exact seamless musical loop phase (honors active loop range, otherwise exact 8-bar loop; drifts smoothly when paused!)
  const loopLenBeats =
    project.transport.loop_enabled &&
    project.transport.loop_end_beat > project.transport.loop_start_beat + 0.5
      ? project.transport.loop_end_beat - project.transport.loop_start_beat
      : tsNum * 8;
  const loopOffset = project.transport.loop_enabled ? project.transport.loop_start_beat : 0;
  const rawLoop = (beat - loopOffset) / loopLenBeats + (opts.idleLoopOffset || 0);
  const loopPhase = ((rawLoop % 1) + 1) % 1;

  const { sceneId, palette, cueIntensity, activeSection } = resolveEffectiveSceneAndPalette(
    project,
    settings,
    beat,
  );

  // Collect active MIDI notes, persistent decaying note particles, lyrics & per-bus audio levels
  const activeNotes: ActiveVisualizerNote[] = [];
  const particles: PersistentNoteParticle[] = [];
  const rawLyricPhrases: Array<{
    key: string;
    startBeat: number;
    words: Array<{ word: string; startBeat: number; endBeat: number }>;
  }> = [];

  let midiEnergyAccum = 0;
  let drumPulse = 0;
  let bassMidi = 0;
  let midMidi = 0;
  let highMidi = 0;

  let busDrumsPeak = 0;
  let busBassPeak = 0;
  let busMidPeak = 0;
  let busHighPeak = 0;

  const particleLifeBeats = Math.max(2.0, (1.25 * bpm) / 60); // ~1.25 seconds of smooth decay (never disappears abruptly!)
  const tracksSummary: Array<{ id: string; name: string; color: string; level: number }> = [];

  const anySolo = project.tracks.some((t) => t.solo);
  for (const track of project.tracks) {
    const audible = !track.mute && (!anySolo || track.solo);
    if (!audible) {
      tracksSummary.push({ id: track.id, name: track.name, color: track.color, level: 0 });
      continue;
    }

    const rawMeter = meters?.trackPeaks?.[track.id] ?? 0;
    const meterLevel = perceptualLevel(rawMeter);
    const busName = (track.bus || '').toLowerCase();
    const trackName = (track.name || '').toLowerCase();
    const engine = track.instrument?.engine || 'synth';

    // Route real WASAPI per-track audio peaks into musical frequency bands
    if (engine === 'drums' || busName.includes('drum') || trackName.includes('kick') || trackName.includes('drum')) {
      busDrumsPeak = Math.max(busDrumsPeak, meterLevel);
    } else if (busName.includes('bass') || trackName.includes('bass') || trackName.includes('808') || trackName.includes('sub')) {
      busBassPeak = Math.max(busBassPeak, meterLevel);
    } else if (busName.includes('vocal') || trackName.includes('vocal') || trackName.includes('hat') || trackName.includes('arp') || trackName.includes('fx')) {
      busHighPeak = Math.max(busHighPeak, meterLevel);
    } else {
      busMidPeak = Math.max(busMidPeak, meterLevel);
    }

    let trackMidiActivity = 0;

    for (const clip of track.clips) {
      if (clip.muted) continue;

      // Capture real singing lyrics from Vocal Studio notes, vocaloid_lyrics, clip names, or compound children
      extractClipLyricWords(track, clip, rawLyricPhrases);

      if (clip.notes && clip.notes.length > 0) {
        for (const n of clip.notes) {
          const absStart = clip.start_beat + n.start_beat;
          const absEnd = absStart + Math.max(0.08, n.duration_beat);

          // Persistent note-onset particle (lives full ~1.25s regardless of short note duration!)
          const beatsSinceStart = beat - absStart;
          if (beatsSinceStart >= 0 && beatsSinceStart <= particleLifeBeats) {
            const age = beatsSinceStart / particleLifeBeats;
            const vel = Math.max(0.15, Math.min(1, (n.velocity || 96) / 127));
            const normPitch = Math.max(0, Math.min(1, (n.pitch - 36) / 60));
            const key = `${clip.id}:${n.id}`;
            particles.push({
              key,
              pitch: n.pitch,
              normPitch,
              velocity: vel,
              color: track.color || palette.primary,
              bornSec: beatToSeconds(project, absStart),
              lifeSec: 1.25,
              age,
              seed: hashStr(key),
            });
          }

          if (beat >= absStart && beat <= absEnd) {
            const age = Math.max(0, Math.min(1, (beat - absStart) / Math.max(0.08, n.duration_beat)));
            const vel = Math.max(0.1, Math.min(1, (n.velocity || 96) / 127));
            const normPitch = Math.max(0, Math.min(1, (n.pitch - 36) / 60));
            const env = Math.pow(1 - age, 0.55);
            trackMidiActivity = Math.max(trackMidiActivity, vel * env);
            midiEnergyAccum += vel * env * 0.25;
            if (n.pitch <= 52) bassMidi = Math.max(bassMidi, vel * env);
            else if (n.pitch >= 68) highMidi = Math.max(highMidi, vel * env);
            else midMidi = Math.max(midMidi, vel * env);

            activeNotes.push({
              pitch: n.pitch,
              normPitch,
              velocity: vel,
              trackId: track.id,
              trackName: track.name,
              trackColor: track.color || palette.primary,
              lyric: n.lyric ?? null,
              age,
            });
          }
        }
      }

      // Step sequencer drum hits
      const seq = track.step_sequencer;
      const localBeat = beat - clip.start_beat;
      if (seq && localBeat >= 0 && localBeat < clip.duration_beats) {
        const stepsPerBeat = 4;
        const stepPos = (localBeat * stepsPerBeat) % Math.max(1, seq.length || 16);
        const stepIdx = Math.floor(stepPos);
        const stepFrac = stepPos - stepIdx;
        for (const lane of seq.lanes || []) {
          const active = lane.steps?.[stepIdx] ?? false;
          if (active && stepFrac < 0.65) {
            const vel = lane.velocities?.[stepIdx] ?? 100;
            const hit = Math.min(1, (vel / 127) * Math.pow(1 - stepFrac / 0.65, 1.4));
            trackMidiActivity = Math.max(trackMidiActivity, hit);
            midiEnergyAccum += hit * 0.35;
            if (lane.name.toLowerCase().includes('kick') || lane.midi_note === 36) {
              drumPulse = Math.max(drumPulse, hit);
            } else if (lane.name.toLowerCase().includes('hat') || lane.midi_note === 42) {
              highMidi = Math.max(highMidi, hit);
            }
          }
        }
      }
    }

    const combinedLevel = Math.min(1, Math.max(meterLevel, trackMidiActivity));
    tracksSummary.push({
      id: track.id,
      name: track.name,
      color: track.color || palette.primary,
      level: combinedLevel,
    });
  }

  // Deduplicate identical vocal phrases across lead + backing/male double tracks (within ±2.5 beats)
  rawLyricPhrases.sort((a, b) => a.startBeat - b.startBeat);
  const rawLyricWords: Array<{ word: string; startBeat: number; endBeat: number }> = [];
  const seenPhrases: Array<{ key: string; startBeat: number }> = [];
  for (const ph of rawLyricPhrases) {
    const isDuplicate = seenPhrases.some(
      (s) => s.key === ph.key && Math.abs(s.startBeat - ph.startBeat) <= 2.5,
    );
    if (isDuplicate) continue;
    seenPhrases.push({ key: ph.key, startBeat: ph.startBeat });
    rawLyricWords.push(...ph.words);
  }
  rawLyricWords.sort((a, b) => a.startBeat - b.startBeat);
  // Sort particles youngest-first so active shooting stars never get dropped mid-flight!
  particles.sort((a, b) => a.age - b.age);

  const customLyricsText =
    typeof settings.params?.lyrics_text === 'string' ? settings.params.lyrics_text : undefined;
  const globalOffsetBeats =
    typeof settings.params?.lyric_offset_beats === 'number' && Number.isFinite(settings.params.lyric_offset_beats)
      ? settings.params.lyric_offset_beats
      : 0;
  const phraseOverrides =
    settings.params?.lyric_overrides && typeof settings.params.lyric_overrides === 'object'
      ? (settings.params.lyric_overrides as Record<string, LyricPhraseOverride>)
      : {};
  const lyricResult = buildSyncedLyricPhrase(
    rawLyricWords,
    beat,
    bpm,
    customLyricsText,
    songBeats,
    globalOffsetBeats,
    phraseOverrides,
  );
  const syncedPhrase = lyricResult.phrase;
  const activeLyric = syncedPhrase
    ? {
        line: syncedPhrase.line,
        word:
          syncedPhrase.activeIndex >= 0
            ? syncedPhrase.words[syncedPhrase.activeIndex].word
            : syncedPhrase.words[0]?.word || '',
      }
    : null;

  // Combine real WASAPI master & per-bus audio + offline envelope + MIDI activity
  const react = Math.max(0.2, Math.min(2.0, settings.reactivity * cueIntensity));
  const liveMaster = meters
    ? perceptualLevel(Math.max(meters.masterPeakL, meters.masterPeakR, meters.masterRmsL * 1.35))
    : 0;

  const hasPerBusAudio = busDrumsPeak + busBassPeak + busMidPeak + busHighPeak > 0.01;
  const rawEnergy =
    typeof opts.offlineEnergy === 'number'
      ? Math.max(perceptualLevel(opts.offlineEnergy), Math.min(1, midiEnergyAccum * 0.5))
      : Math.max(liveMaster, Math.min(1, midiEnergyAccum * 0.85));

  const rawBass =
    typeof opts.offlineBass === 'number'
      ? Math.max(perceptualLevel(opts.offlineBass), drumPulse * 0.85, bassMidi * 0.7)
      : hasPerBusAudio
      ? Math.max(busDrumsPeak * 0.95, busBassPeak, drumPulse * 0.8, bassMidi * 0.7)
      : Math.max(liveMaster * 0.88, drumPulse, bassMidi);

  const rawMid = hasPerBusAudio
    ? Math.max(busMidPeak, liveMaster * 0.6, midMidi * 0.85)
    : Math.max(rawEnergy * 0.78, midMidi * 0.85);

  const rawHigh = hasPerBusAudio
    ? Math.max(busHighPeak, highMidi * 0.85, liveMaster * 0.45)
    : Math.max(highMidi * 0.85, rawEnergy * 0.55);

  const targetEnergy = Math.max(0, Math.min(1, rawEnergy * react));
  const targetBass = Math.max(0, Math.min(1, rawBass * react));
  const targetMid = Math.max(0, Math.min(1, rawMid * react));
  const targetHigh = Math.max(0, Math.min(1, rawHigh * react));

  // Smooth, butter-consistent physics follower (fast attack, silky release — zero jitter!)
  const prev = (state.__phys ??= {
    energy: 0,
    bass: 0,
    mid: 0,
    high: 0,
    transient: 0,
    kickPulse: 0,
    lastRawBass: 0,
    spectrum: new Array<number>(64).fill(0),
  });

  const follow = (cur: number, tgt: number, atk: number, rel: number) =>
    tgt > cur ? cur + (tgt - cur) * atk : cur + (tgt - cur) * rel;

  prev.energy = follow(prev.energy, targetEnergy, 0.28, 0.075);
  prev.bass = follow(prev.bass, targetBass, 0.36, 0.085);
  prev.mid = follow(prev.mid, targetMid, 0.24, 0.07);
  prev.high = follow(prev.high, targetHigh, 0.30, 0.09);

  const bassDelta = Math.max(0, targetBass - prev.lastRawBass);
  prev.lastRawBass = targetBass;
  const rawTransient = Math.min(1, bassDelta * 2.8 + drumPulse * 0.75);
  prev.transient = follow(prev.transient, rawTransient, 0.48, 0.10);

  const rawKick = Math.max(
    prev.transient * 0.85,
    drumPulse,
    busDrumsPeak * 0.85,
    Math.pow(1 - beatPhase, 3.2) * Math.max(0.12, prev.bass * 0.85),
  );
  prev.kickPulse = follow(prev.kickPulse, Math.min(1, rawKick), 0.45, 0.10);

  const energy = prev.energy;
  const bass = prev.bass;
  const mid = prev.mid;
  const high = prev.high;
  const transient = prev.transient;
  const kickPulse = prev.kickPulse;

  // 64-band silky harmonic spectrum (periodic in loopPhase so it loops seamlessly!)
  const loopAngle = loopPhase * Math.PI * 2;
  const specTarget = new Array<number>(64).fill(0);
  for (let i = 0; i < 64; i++) {
    const f = i / 63;
    const subW = Math.exp(-f * 6.5) * bass * 1.15;
    const midW = Math.exp(-Math.pow((f - 0.36) * 3.2, 2)) * mid * 0.95;
    const hiW = Math.exp(-Math.pow((f - 0.78) * 3.0, 2)) * high * 0.85;
    const wave =
      0.62 +
      0.38 *
        Math.sin(i * 0.34 + loopAngle * 4) *
        Math.cos(i * 0.18 - loopAngle * 2);
    specTarget[i] = Math.min(1, (subW + midW + hiW) * wave);
  }
  for (const p of particles) {
    if (p.age > 0.75) continue;
    const center = Math.round(p.normPitch * 54) + 4;
    const amp = p.velocity * Math.pow(1 - p.age / 0.75, 1.3) * 0.75;
    for (let d = -3; d <= 3; d++) {
      const idx = center + d;
      if (idx >= 0 && idx < 64) {
        specTarget[idx] = Math.min(1, specTarget[idx] + amp * Math.exp(-(d * d) / 3.5));
      }
    }
  }
  const spectrum = prev.spectrum as number[];
  for (let i = 0; i < 64; i++) {
    spectrum[i] = follow(spectrum[i], specTarget[i], 0.34, 0.095);
  }

  const title = settings.title_override?.trim() || project.name || 'Untitled Session';
  const subtitle =
    settings.subtitle_override?.trim() ||
    `${project.genre || 'Electronic'} · ${Math.round(bpm)} BPM · ${project.transport.key} ${project.transport.scale}`;

  const frame: VisualizerFrame = {
    width,
    height,
    time: timeSec,
    loopPhase,
    beat,
    bpm,
    bar,
    beatPhase,
    progress,
    energy,
    bass,
    mid,
    high,
    kickPulse,
    transient,
    spectrum: spectrum.slice(),
    activeNotes,
    particles: particles.slice(0, 48),
    activeLyric,
    syncedPhrase,
    allPhrases: lyricResult.allPhrases,
    lyricSource: lyricResult.source,
    lyricWordCount: lyricResult.wordCount,
    lyricStyle: resolveLyricStyle(settings.params, sceneId),
    activeSection,
    tracks: tracksSummary,
    project: {
      name: project.name,
      genre: project.genre,
      bpm,
      key: project.transport.key,
      scale: project.transport.scale,
      title,
      subtitle,
    },
    palette,
    bloom: Math.max(0, Math.min(1.5, settings.bloom_intensity)),
    reactivity: react,
    showCoverArt: settings.show_cover_art,
    showLyrics: settings.show_lyrics,
    showTrackHud: settings.show_track_hud,
    params: settings.params || {},
    state,
  };

  return { frame, effectiveSceneId: sceneId };
}
