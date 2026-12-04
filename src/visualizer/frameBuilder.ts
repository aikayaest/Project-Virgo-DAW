import type { ProjectState, VisualizerSettings } from '../types/daw';
import type { MeterSnapshot } from '../audio/AudioEngine';
import {
  ActiveVisualizerNote,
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

/** Convert elapsed seconds into musical beats (respecting BPM). */
export function secondsToBeat(project: ProjectState, timeSec: number): number {
  const bpm = project.transport.bpm || 120;
  return (Math.max(0, timeSec) * bpm) / 60;
}

/** Convert musical beats into elapsed seconds (approximate for UI display). */
export function beatToSeconds(project: ProjectState, beat: number): number {
  const bpm = project.transport.bpm || 120;
  return (Math.max(0, beat) * 60) / bpm;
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

export function buildVisualizerFrame(opts: FrameBuildOptions): {
  frame: VisualizerFrame;
  effectiveSceneId: string;
} {
  const { project, settings, width, height, beat, timeSec, meters, state } = opts;
  const bpm = resolveBpmAtBeat(project, beat);
  const tsNum = project.transport.time_signature_num || 4;
  const songBeats = Math.max(4, (project.transport.song_length_bars || 16) * tsNum);
  const progress = Math.max(0, Math.min(1, beat / songBeats));
  const beatPhase = ((beat % 1) + 1) % 1;
  const bar = Math.floor(beat / tsNum) + 1;

  const { sceneId, palette, cueIntensity, activeSection } = resolveEffectiveSceneAndPalette(
    project,
    settings,
    beat,
  );

  // Collect active MIDI notes & synced Vocal Studio lyrics across all non-muted tracks
  const activeNotes: ActiveVisualizerNote[] = [];
  let activeLyricWord: string | null = null;
  const nearbyLyrics: Array<{ beat: number; lyric: string }> = [];
  let midiEnergyAccum = 0;
  let drumPulse = 0;
  let bassMidi = 0;
  let highMidi = 0;

  const tracksSummary: Array<{ id: string; name: string; color: string; level: number }> = [];

  for (const track of project.tracks) {
    if (track.mute) {
      tracksSummary.push({ id: track.id, name: track.name, color: track.color, level: 0 });
      continue;
    }
    let trackMidiActivity = 0;

    for (const clip of track.clips) {
      if (clip.muted) continue;
      if (beat < clip.start_beat - 4 || beat > clip.start_beat + clip.duration_beats + 4) {
        continue;
      }
      const localBeat = beat - clip.start_beat;

      // MIDI notes & vocal syllables
      if (clip.notes && clip.notes.length > 0) {
        for (const n of clip.notes) {
          const absStart = clip.start_beat + n.start_beat;
          const absEnd = absStart + Math.max(0.08, n.duration_beat);
          if (n.lyric && n.lyric.trim()) {
            if (Math.abs(absStart - beat) <= 8) {
              nearbyLyrics.push({ beat: absStart, lyric: n.lyric.trim() });
            }
          }
          if (beat >= absStart && beat <= absEnd) {
            const age = Math.max(0, Math.min(1, (beat - absStart) / Math.max(0.08, n.duration_beat)));
            const vel = Math.max(0.1, Math.min(1, (n.velocity || 96) / 127));
            const normPitch = Math.max(0, Math.min(1, (n.pitch - 36) / 60));
            const decay = 1 - age * 0.45;
            trackMidiActivity = Math.max(trackMidiActivity, vel * decay);
            midiEnergyAccum += vel * decay * 0.28;
            if (n.pitch <= 52) bassMidi = Math.max(bassMidi, vel * decay);
            if (n.pitch >= 68) highMidi = Math.max(highMidi, vel * decay);
            if (n.lyric && n.lyric.trim()) {
              activeLyricWord = n.lyric.trim();
            }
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

      // Step sequencer drum hits (stored on track.step_sequencer for step/drum tracks)
      const seq = track.step_sequencer;
      if (seq && localBeat >= 0 && localBeat < clip.duration_beats) {
        const stepsPerBeat = 4;
        const stepPos = (localBeat * stepsPerBeat) % Math.max(1, seq.length || 16);
        const stepIdx = Math.floor(stepPos);
        const stepFrac = stepPos - stepIdx;
        for (const lane of seq.lanes || []) {
          const active = lane.steps?.[stepIdx] ?? false;
          if (active && stepFrac < 0.45) {
            const vel = lane.velocities?.[stepIdx] ?? 100;
            const hit = Math.min(1, (vel / 127) * (1 - stepFrac / 0.45));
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

    const meterLevel = meters?.trackPeaks?.[track.id] ?? 0;
    const combinedLevel = Math.min(1, Math.max(meterLevel, trackMidiActivity));
    tracksSummary.push({
      id: track.id,
      name: track.name,
      color: track.color || palette.primary,
      level: combinedLevel,
    });
  }

  // Synthesize active lyric line around the current beat
  let activeLyric: { line: string; word: string } | null = null;
  if (nearbyLyrics.length > 0) {
    nearbyLyrics.sort((a, b) => a.beat - b.beat);
    const line = nearbyLyrics
      .filter((item) => item.beat >= beat - 4 && item.beat <= beat + 4)
      .map((item) => item.lyric)
      .join(' ')
      .trim();
    if (line) {
      activeLyric = {
        line,
        word: activeLyricWord || nearbyLyrics[nearbyLyrics.length - 1].lyric,
      };
    }
  }

  // Combine real audio meters / offline envelope + MIDI energy
  const react = Math.max(0.2, Math.min(2.0, settings.reactivity * cueIntensity));
  const liveMaster = meters
    ? Math.min(1, Math.max(meters.masterPeakL, meters.masterPeakR, meters.masterRmsL * 1.45))
    : 0;
  const rawEnergy =
    typeof opts.offlineEnergy === 'number'
      ? Math.max(opts.offlineEnergy, Math.min(1, midiEnergyAccum * 0.55))
      : Math.max(liveMaster, Math.min(1, midiEnergyAccum));
  const rawBass =
    typeof opts.offlineBass === 'number'
      ? Math.max(opts.offlineBass, drumPulse * 0.85, bassMidi * 0.7)
      : Math.max(liveMaster * 0.85, drumPulse, bassMidi);

  const targetEnergy = Math.max(0, Math.min(1, rawEnergy * react));
  const targetBass = Math.max(0, Math.min(1, rawBass * react));
  const targetMid = Math.max(0, Math.min(1, (rawEnergy * 0.78 + Math.min(1, activeNotes.length * 0.14)) * react));
  const targetHigh = Math.max(0, Math.min(1, Math.max(highMidi, rawEnergy * 0.58) * react));

  // Asymmetric attack/release physics follower (snappy punch, buttery release)
  const prev = (state.__phys ??= {
    energy: 0,
    bass: 0,
    mid: 0,
    high: 0,
    transient: 0,
    lastRawBass: 0,
    spectrum: new Array<number>(64).fill(0),
  });

  const smoothFollow = (cur: number, tgt: number, atk = 0.36, rel = 0.11) =>
    tgt > cur ? cur + (tgt - cur) * atk : cur + (tgt - cur) * rel;

  prev.energy = smoothFollow(prev.energy, targetEnergy, 0.38, 0.11);
  prev.bass = smoothFollow(prev.bass, targetBass, 0.48, 0.12);
  prev.mid = smoothFollow(prev.mid, targetMid, 0.34, 0.10);
  prev.high = smoothFollow(prev.high, targetHigh, 0.42, 0.13);

  const bassDelta = Math.max(0, targetBass - prev.lastRawBass);
  prev.lastRawBass = targetBass;
  const rawTransient = Math.min(1, bassDelta * 3.2 + drumPulse * 0.85);
  prev.transient = smoothFollow(prev.transient, rawTransient, 0.65, 0.15);

  const energy = prev.energy;
  const bass = prev.bass;
  const mid = prev.mid;
  const high = prev.high;
  const transient = prev.transient;
  const kickPulse = Math.max(
    transient * 0.9,
    drumPulse,
    Math.pow(1 - beatPhase, 3.0) * Math.max(0.18, bass),
  );

  // Build 64-band smoothed harmonic spectrum from bass/mid/high + active MIDI notes & overtones
  const specTarget = new Array<number>(64).fill(0);
  for (let i = 0; i < 64; i++) {
    const f = i / 63;
    const subWeight = Math.exp(-f * 7.0) * bass * 1.15;
    const midWeight = Math.exp(-Math.pow((f - 0.36) * 3.4, 2)) * mid * 0.95;
    const highWeight = Math.exp(-Math.pow((f - 0.78) * 3.2, 2)) * high * 0.85;
    const organic =
      0.55 +
      0.45 *
        Math.sin(i * 0.37 + timeSec * 4.4) *
        Math.cos(i * 0.19 - timeSec * 2.7 + beat * 0.5);
    specTarget[i] = Math.min(1, (subWeight + midWeight + highWeight) * (0.65 + 0.5 * organic));
  }
  for (const n of activeNotes) {
    const center = Math.round(n.normPitch * 54) + 4;
    const amp = n.velocity * (1 - n.age * 0.45) * 0.85;
    for (let d = -3; d <= 3; d++) {
      const idx = center + d;
      if (idx >= 0 && idx < 64) {
        specTarget[idx] = Math.min(1, specTarget[idx] + amp * Math.exp(-(d * d) / 3.2));
      }
    }
    // 2nd harmonic shimmer
    const h2 = Math.min(63, center + 12);
    specTarget[h2] = Math.min(1, specTarget[h2] + amp * 0.35);
  }
  const spectrum = prev.spectrum as number[];
  for (let i = 0; i < 64; i++) {
    spectrum[i] = smoothFollow(spectrum[i], specTarget[i], 0.45, 0.14);
  }

  const title = settings.title_override?.trim() || project.name || 'Untitled Session';
  const subtitle =
    settings.subtitle_override?.trim() ||
    `${project.genre || 'Electronic'} · ${Math.round(bpm)} BPM · ${project.transport.key} ${project.transport.scale}`;

  const frame: VisualizerFrame = {
    width,
    height,
    time: timeSec,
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
    activeLyric,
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
