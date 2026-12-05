import type { VisualizerSettings } from '../types/daw';

export interface VisualizerPalette {
  id: string;
  name: string;
  bgTop: string;
  bgBottom: string;
  primary: string;
  secondary: string;
  accent: string;
  glow: string;
  text: string;
}

export const VISUALIZER_PALETTES: Record<string, VisualizerPalette> = {
  neon_rain: {
    id: 'neon_rain',
    name: 'Neon Rain',
    bgTop: '#070b1a',
    bgBottom: '#161133',
    primary: '#38bdf8',
    secondary: '#c084fc',
    accent: '#f472b6',
    glow: '#818cf8',
    text: '#f8fafc',
  },
  virgo_gold: {
    id: 'virgo_gold',
    name: 'Virgo Gold',
    bgTop: '#081210',
    bgBottom: '#161f18',
    primary: '#4ade80',
    secondary: '#facc15',
    accent: '#f472b6',
    glow: '#a3e635',
    text: '#f8fafc',
  },
  cyber_rose: {
    id: 'cyber_rose',
    name: 'Cyber Rose',
    bgTop: '#140614',
    bgBottom: '#2b0b26',
    primary: '#fb7185',
    secondary: '#e879f9',
    accent: '#38bdf8',
    glow: '#f43f5e',
    text: '#fff1f2',
  },
  emerald_night: {
    id: 'emerald_night',
    name: 'Emerald Night',
    bgTop: '#041214',
    bgBottom: '#0c262b',
    primary: '#34d399',
    secondary: '#22d3ee',
    accent: '#a7f3d0',
    glow: '#10b981',
    text: '#ecfdf5',
  },
  aurora: {
    id: 'aurora',
    name: 'Polar Aurora',
    bgTop: '#060c1f',
    bgBottom: '#102838',
    primary: '#2dd4bf',
    secondary: '#818cf8',
    accent: '#fbbf24',
    glow: '#38bdf8',
    text: '#f0fdfa',
  },
};

export interface BuiltinSceneMeta {
  id: string;
  name: string;
  description: string;
  badge: string;
}

export const BUILTIN_SCENES: BuiltinSceneMeta[] = [
  {
    id: 'neon_rain',
    name: 'Cyber Rain & Virgo Sky',
    description: 'GPU rain-streaked glass, volumetric city bokeh, puddle reflections, and starlight Virgo constellation.',
    badge: 'GPU Shader',
  },
  {
    id: 'vinyl_stage',
    name: 'Holographic Vinyl Sanctuary',
    description: 'Volumetric iridescent nebula, glossy spinning cover-art vinyl, and 96-band optical halo spectrum.',
    badge: 'Cover Art',
  },
  {
    id: 'winter_cabin',
    name: 'Winter Forest & Cabin',
    description: 'Moody December twilight pines, warm glowing cabin windows, chimney smoke, aurora mist & 3-layer snowfall.',
    badge: 'December',
  },
  {
    id: 'prism_ribbons',
    name: 'Liquid Aurora Silk',
    description: 'Multi-octave domain-warped FBM plasma silk with prismatic dispersion and MIDI light shockwaves.',
    badge: 'Fluid FBM',
  },
  {
    id: 'kinetic_lyrics',
    name: 'Concert Stage & Lyrics',
    description: 'Volumetric sweeping concert spotlights, anamorphic lens flares, and bold kinetic vocal typography.',
    badge: 'Stage Lights',
  },
];

export interface ActiveVisualizerNote {
  pitch: number;
  normPitch: number; // 0..1 mapped across C2..C7
  velocity: number; // 0..1
  trackId: string;
  trackName: string;
  trackColor: string;
  lyric: string | null;
  age: number; // 0..1 progress through note duration
}

export interface LyricWordToken {
  word: string;
  startBeat: number;
  endBeat: number;
  progress: number; // 0..1 while active, <0 upcoming, >1 sung
  active: boolean;
  sung: boolean;
}

export interface SyncedLyricPhrase {
  line: string;
  words: LyricWordToken[];
  activeIndex: number;
  startBeat: number;
  endBeat: number;
}

export type LyricFontId =
  | 'cinema_wide'
  | 'editorial_italic'
  | 'bold_grotesk'
  | 'handwritten'
  | 'studio_mono'
  | 'classic_serif';

export type LyricStyleId =
  | 'karaoke_wipe'
  | 'highlight_box'
  | 'blur_focus'
  | 'kinetic_impact'
  | 'typewriter_cursor'
  | 'spotlight_beam';

export type LyricAnimId =
  | 'smooth_fade'
  | 'slide_up'
  | 'spring_pop'
  | 'typewriter_wave'
  | 'minimal_static';

export type LyricPositionId = 'bottom' | 'center' | 'top';

export interface LyricStyleConfig {
  font: LyricFontId;
  style: LyricStyleId;
  anim: LyricAnimId;
  position: LyricPositionId;
  size: number; // 0.6..1.8
  uppercase: boolean;
}

export interface LyricWordOverride {
  startBeat: number;
  endBeat: number;
}

export interface LyricPhraseOverride {
  startOffsetBeats: number;
  durationScale: number; // 0.5..2.0
  words?: Record<number, LyricWordOverride>;
}

export interface DetectedLyricPhraseMeta {
  key: string;
  line: string;
  baseStartBeat: number;
  baseEndBeat: number;
  startBeat: number;
  endBeat: number;
  words: Array<{
    index: number;
    word: string;
    baseStartBeat: number;
    baseEndBeat: number;
    startBeat: number;
    endBeat: number;
    overridden: boolean;
  }>;
}

export interface PerSceneConfig {
  palette?: string;
  show_cover_art?: boolean;
  show_lyrics?: boolean;
  show_track_hud?: boolean;
  bloom_intensity?: number;
  reactivity?: number;
  lyrics?: Partial<LyricStyleConfig>;
}

export const DEFAULT_LYRIC_STYLE: LyricStyleConfig = {
  font: 'editorial_italic',
  style: 'blur_focus',
  anim: 'smooth_fade',
  position: 'bottom',
  size: 1.0,
  uppercase: false,
};

const VALID_FONTS: LyricFontId[] = [
  'cinema_wide',
  'editorial_italic',
  'bold_grotesk',
  'handwritten',
  'studio_mono',
  'classic_serif',
];
const VALID_STYLES: LyricStyleId[] = [
  'karaoke_wipe',
  'highlight_box',
  'blur_focus',
  'kinetic_impact',
  'typewriter_cursor',
  'spotlight_beam',
];
const VALID_ANIMS: LyricAnimId[] = [
  'smooth_fade',
  'slide_up',
  'spring_pop',
  'typewriter_wave',
  'minimal_static',
];

export function resolveLyricStyle(
  params?: Record<string, any> | null,
  sceneId?: string,
): LyricStyleConfig {
  const sceneRaw =
    sceneId && params?.scene_configs && typeof params.scene_configs[sceneId]?.lyrics === 'object'
      ? params.scene_configs[sceneId].lyrics
      : null;
  const globalRaw = params?.lyrics && typeof params.lyrics === 'object' ? params.lyrics : {};
  const raw = { ...globalRaw, ...(sceneRaw || {}) };
  // Map any legacy font/style ids cleanly to the new distinct engines
  const fontMap: Record<string, LyricFontId> = {
    sans: 'cinema_wide',
    cinema_light: 'cinema_wide',
    editorial: 'editorial_italic',
    serif: 'editorial_italic',
    geometric: 'bold_grotesk',
    display: 'bold_grotesk',
    poster: 'bold_grotesk',
    script: 'handwritten',
    mono: 'studio_mono',
    classic: 'classic_serif',
  };
  const styleMap: Record<string, LyricStyleId> = {
    karaoke_glow: 'karaoke_wipe',
    cinema_clean: 'blur_focus',
    frosted_glass: 'highlight_box',
    cinema_pill: 'highlight_box',
    pop_word: 'kinetic_impact',
    outline_neon: 'typewriter_cursor',
    gradient_gold: 'spotlight_beam',
  };
  const mappedFont = (fontMap[raw.font] || raw.font) as LyricFontId;
  const mappedStyle = (styleMap[raw.style] || raw.style) as LyricStyleId;
  return {
    font: VALID_FONTS.includes(mappedFont) ? mappedFont : DEFAULT_LYRIC_STYLE.font,
    style: VALID_STYLES.includes(mappedStyle) ? mappedStyle : DEFAULT_LYRIC_STYLE.style,
    anim: (VALID_ANIMS.includes(raw.anim) ? raw.anim : DEFAULT_LYRIC_STYLE.anim) as LyricAnimId,
    position: (['bottom', 'center', 'top'].includes(raw.position)
      ? raw.position
      : DEFAULT_LYRIC_STYLE.position) as LyricPositionId,
    size: typeof raw.size === 'number' && Number.isFinite(raw.size) ? Math.max(0.6, Math.min(1.8, raw.size)) : 1.0,
    uppercase: Boolean(raw.uppercase),
  };
}

/** Merge per-template config overrides cleanly onto VisualizerSettings for a given sceneId. */
export function resolveEffectiveSettingsForScene(
  settings: VisualizerSettings,
  sceneId?: string,
): VisualizerSettings {
  const sid = sceneId || settings.scene_id || 'neon_rain';
  const cfg = settings.params?.scene_configs?.[sid] as PerSceneConfig | undefined;
  if (!cfg || typeof cfg !== 'object') return settings;
  return {
    ...settings,
    palette: typeof cfg.palette === 'string' ? cfg.palette : settings.palette,
    show_cover_art: typeof cfg.show_cover_art === 'boolean' ? cfg.show_cover_art : settings.show_cover_art,
    show_lyrics: typeof cfg.show_lyrics === 'boolean' ? cfg.show_lyrics : settings.show_lyrics,
    show_track_hud: typeof cfg.show_track_hud === 'boolean' ? cfg.show_track_hud : settings.show_track_hud,
    bloom_intensity: typeof cfg.bloom_intensity === 'number' ? cfg.bloom_intensity : settings.bloom_intensity,
    reactivity: typeof cfg.reactivity === 'number' ? cfg.reactivity : settings.reactivity,
  };
}

export interface PersistentNoteParticle {
  key: string;
  pitch: number;
  normPitch: number;
  velocity: number;
  color: string;
  bornSec: number;
  lifeSec: number;
  age: number; // 0..1 smooth easing lifecycle (never pops out early!)
  seed: number;
}

export interface VisualizerFrame {
  width: number;
  height: number;
  time: number;
  loopPhase: number; // 0..1 seamless musical loop phase (every 8 bars)
  beat: number;
  bpm: number;
  bar: number;
  beatPhase: number; // 0..1
  progress: number; // 0..1
  energy: number; // 0..1
  bass: number; // 0..1
  mid: number; // 0..1
  high: number; // 0..1
  kickPulse: number; // 0..1
  transient: number; // 0..1 snappy onset impulse
  spectrum: number[]; // 64-band smoothed harmonic spectrum (0..1)
  activeNotes: ActiveVisualizerNote[];
  particles: PersistentNoteParticle[];
  activeLyric: { line: string; word: string } | null;
  syncedPhrase: SyncedLyricPhrase | null;
  allPhrases: DetectedLyricPhraseMeta[];
  lyricSource: 'vocal_studio' | 'custom' | 'none';
  lyricWordCount: number;
  lyricStyle: LyricStyleConfig;
  activeSection: { name: string; color: string } | null;
  tracks: Array<{ id: string; name: string; color: string; level: number }>;
  project: {
    name: string;
    genre: string;
    bpm: number;
    key: string;
    scale: string;
    title: string;
    subtitle: string;
  };
  palette: VisualizerPalette;
  bloom: number;
  reactivity: number;
  showCoverArt: boolean;
  showLyrics: boolean;
  showTrackHud: boolean;
  params: Record<string, any>;
  state: Record<string, any>;
}

export interface CustomVisualizerSummary {
  id: string;
  name: string;
  description: string;
  author: string;
  default_palette: string;
  default_params: Record<string, any>;
  code_bytes: number;
  created_at: string;
  updated_at: string;
}

export interface CustomVisualizerTemplate extends CustomVisualizerSummary {
  code: string;
}

export function normalizeVisualizerSettings(raw?: Partial<VisualizerSettings> | null): VisualizerSettings {
  return {
    scene_id: raw?.scene_id || 'neon_rain',
    aspect_ratio: raw?.aspect_ratio || '16:9',
    palette: raw?.palette || 'neon_rain',
    show_cover_art: raw?.show_cover_art ?? true,
    show_lyrics: raw?.show_lyrics ?? true,
    show_track_hud: raw?.show_track_hud ?? true,
    bloom_intensity: typeof raw?.bloom_intensity === 'number' ? raw.bloom_intensity : 0.85,
    reactivity: typeof raw?.reactivity === 'number' ? raw.reactivity : 1.0,
    title_override: raw?.title_override ?? null,
    subtitle_override: raw?.subtitle_override ?? null,
    params: raw?.params && typeof raw.params === 'object' ? raw.params : {},
    section_cues: Array.isArray(raw?.section_cues) ? raw.section_cues : [],
  };
}

export const STARTER_CUSTOM_VISUALIZER_CODE = `// Virgo Studio Custom Visualizer — render(ctx, frame)
// Runs safely inside a sandboxed canvas with live MIDI, audio energy, lyrics & palette!
const { width: w, height: h, time, beatPhase, energy, bass, activeNotes, palette, bloom, state } = frame;

// 1. Deep reactive backdrop
const bg = ctx.createLinearGradient(0, 0, 0, h);
bg.addColorStop(0, palette.bgTop);
bg.addColorStop(1, palette.bgBottom);
ctx.fillStyle = bg;
ctx.fillRect(0, 0, w, h);

// 2. Persistent orbital particles stored in frame.state
if (!state.orbs) {
  state.orbs = Array.from({ length: 36 }, (_, i) => ({
    angle: (i / 36) * Math.PI * 2,
    radius: 0.14 + (i % 5) * 0.06,
    speed: 0.25 + (i % 7) * 0.07,
    size: 2.5 + (i % 4) * 1.4,
  }));
}

const cx = w * 0.5;
const cy = h * 0.5;
const baseR = Math.min(w, h) * (0.22 + bass * 0.12);

// 3. Central pulsing harmonic halo
ctx.save();
ctx.strokeStyle = palette.primary;
ctx.lineWidth = 2.5 + energy * 5;
ctx.shadowBlur = 24 * bloom;
ctx.shadowColor = palette.glow;
ctx.beginPath();
const segments = 72;
for (let i = 0; i <= segments; i++) {
  const a = (i / segments) * Math.PI * 2;
  const wave = Math.sin(a * 6 + time * 3.2) * (10 + energy * 26);
  const r = baseR + wave;
  const x = cx + Math.cos(a) * r;
  const y = cy + Math.sin(a) * r;
  if (i === 0) ctx.moveTo(x, y);
  else ctx.lineTo(x, y);
}
ctx.closePath();
ctx.stroke();
ctx.restore();

// 4. Orbiting stars
for (const orb of state.orbs) {
  const a = orb.angle + time * orb.speed;
  const r = Math.min(w, h) * orb.radius * (1 + energy * 0.28);
  const x = cx + Math.cos(a) * r;
  const y = cy + Math.sin(a) * r * 0.68;
  ctx.fillStyle = palette.secondary;
  ctx.globalAlpha = 0.5 + 0.5 * (1 - beatPhase);
  ctx.beginPath();
  ctx.arc(x, y, orb.size * (1 + bass * 0.6), 0, Math.PI * 2);
  ctx.fill();
}
ctx.globalAlpha = 1;

// 5. Note-triggered glowing vertical pillars
for (const note of activeNotes) {
  const nx = w * (0.12 + note.normPitch * 0.76);
  const barH = h * (0.18 + note.velocity * 0.45) * (1 - note.age * 0.5);
  ctx.save();
  ctx.fillStyle = note.trackColor || palette.accent;
  ctx.shadowBlur = 18 * bloom;
  ctx.shadowColor = note.trackColor || palette.accent;
  ctx.globalAlpha = Math.max(0.15, 1 - note.age);
  ctx.fillRect(nx - 4, h - barH, 8, barH);
  ctx.restore();
}
`;

export function buildMcpVisualizerPrompt(projectName: string, genre: string, bpm: number): string {
  return [
    `Connect to my Virgo Studio MCP server and create a custom music-video visualizer for "${projectName}" (${genre}, ${Math.round(bpm)} BPM).`,
    `1. Call command_run with id "visualizer.get" to inspect the current project, tracks, section markers, and the Canvas2D render(ctx, frame) API.`,
    `2. Design a bespoke, smooth, audio- and MIDI-reactive Canvas2D visualizer tailored to this song's mood.`,
    `3. Call command_run with id "visualizer.save_custom" (with name, description, code, and activate: true) so it appears live inside Virgo Studio's Visualizer mode immediately.`,
  ].join('\n');
}
