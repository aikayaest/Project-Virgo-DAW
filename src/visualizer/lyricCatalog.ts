export interface LyricFontDef {
  id: string;
  name: string;
  category: 'Serif' | 'Sans' | 'Display' | 'Script' | 'Mono' | 'Custom';
  family: string;
  weight: string;
  italic?: boolean;
  letterSpaceEm?: number;
  sample: string;
}

export interface CustomImportedFont {
  id: string; // e.g. "custom:MyFont"
  name: string;
  dataUrl: string;
}

export const CURATED_LYRIC_FONTS: LyricFontDef[] = [
  // Serif & Editorial
  { id: 'editorial_italic', name: 'Bodoni Italic', category: 'Serif', family: '"Bodoni MT", Didot, Georgia, serif', weight: '700', italic: true, sample: 'Midnight' },
  { id: 'bodoni_roman', name: 'Bodoni Editorial', category: 'Serif', family: '"Bodoni MT", Didot, Georgia, serif', weight: '700', sample: 'December' },
  { id: 'classic_serif', name: 'Garamond Classic', category: 'Serif', family: 'Garamond, "Palatino Linotype", Georgia, serif', weight: '600', sample: 'Timeless' },
  { id: 'garamond_italic', name: 'Garamond Italic', category: 'Serif', family: 'Garamond, "Palatino Linotype", Georgia, serif', weight: '600', italic: true, sample: 'Whispers' },
  { id: 'palatino', name: 'Palatino Film', category: 'Serif', family: '"Palatino Linotype", "Book Antiqua", serif', weight: '700', sample: 'Solitude' },
  { id: 'georgia_bold', name: 'Georgia Cinema', category: 'Serif', family: 'Georgia, "Times New Roman", serif', weight: '700', sample: 'Memories' },
  { id: 'cambria_elegance', name: 'Cambria Lyric', category: 'Serif', family: 'Cambria, Georgia, serif', weight: '700', italic: true, sample: 'Starlight' },
  { id: 'constantia', name: 'Constantia Poet', category: 'Serif', family: 'Constantia, Georgia, serif', weight: '700', sample: 'Elegance' },

  // Sans & Modern Cinema
  { id: 'cinema_wide', name: 'Cinema Thin Wide', category: 'Sans', family: '"Segoe UI Light", "Helvetica Neue", Arial, sans-serif', weight: '300', letterSpaceEm: 0.14, sample: 'HORIZON' },
  { id: 'segoe_clean', name: 'Modern Clean', category: 'Sans', family: '"Segoe UI Variable Display", "Segoe UI", Inter, sans-serif', weight: '700', sample: 'Pure Flow' },
  { id: 'bahnschrift', name: 'Bahnschrift Neo', category: 'Sans', family: 'Bahnschrift, "DIN Alternate", Arial, sans-serif', weight: '600', sample: 'PRECISION' },
  { id: 'century_gothic', name: 'Geometric Light', category: 'Sans', family: '"Century Gothic", Futura, sans-serif', weight: '400', letterSpaceEm: 0.08, sample: 'AETHER' },
  { id: 'century_bold', name: 'Geometric Bold', category: 'Sans', family: '"Century Gothic", Futura, sans-serif', weight: '700', sample: 'PULSE' },
  { id: 'trebuchet', name: 'Studio Humanist', category: 'Sans', family: '"Trebuchet MS", "Segoe UI", sans-serif', weight: '700', sample: 'Skyline' },
  { id: 'candara', name: 'Candara Soft', category: 'Sans', family: 'Candara, "Segoe UI", sans-serif', weight: '700', sample: 'Breathe' },
  { id: 'corbel_wide', name: 'Corbel Minimal', category: 'Sans', family: 'Corbel, "Segoe UI", sans-serif', weight: '600', letterSpaceEm: 0.10, sample: 'SILENCE' },

  // Display & Poster
  { id: 'bold_grotesk', name: 'Impact Poster', category: 'Display', family: 'Impact, "Arial Black", sans-serif', weight: '900', sample: 'ANTHEM' },
  { id: 'arial_black', name: 'Heavy Grotesk', category: 'Display', family: '"Arial Black", "Segoe UI Black", sans-serif', weight: '900', sample: 'DROP' },
  { id: 'franklin_heavy', name: 'Franklin Title', category: 'Display', family: '"Franklin Gothic Heavy", Impact, sans-serif', weight: '900', sample: 'STAGE' },
  { id: 'copperplate', name: 'Copperplate Film', category: 'Display', family: '"Copperplate Gothic Bold", "Cinzel", Georgia, serif', weight: '700', letterSpaceEm: 0.08, sample: 'NOCTURNE' },

  // Script & Handwritten
  { id: 'handwritten', name: 'Segoe Script', category: 'Script', family: '"Segoe Script", cursive', weight: '600', sample: 'Forever' },
  { id: 'gabriola', name: 'Gabriola Poet', category: 'Script', family: 'Gabriola, Georgia, cursive', weight: '500', sample: 'Candlelight' },
  { id: 'brush_script', name: 'Vintage Brush', category: 'Script', family: '"Brush Script MT", "Segoe Script", cursive', weight: '500', sample: 'Dreams' },
  { id: 'lucida_hand', name: 'Lucida Ink', category: 'Script', family: '"Lucida Handwriting", "Segoe Script", cursive', weight: '500', sample: 'Letter' },

  // Monospace & Technical
  { id: 'studio_mono', name: 'Cascadia Mono', category: 'Mono', family: '"Cascadia Code", Consolas, monospace', weight: '600', sample: '01:24 AM' },
  { id: 'consolas_thin', name: 'Typewriter Mono', category: 'Mono', family: '"Courier New", Consolas, monospace', weight: '700', sample: 'SCENE 04' },
];

export type LyricStyleId =
  | 'blur_focus'
  | 'highlight_box'
  | 'karaoke_wipe'
  | 'kinetic_impact'
  | 'typewriter_cursor'
  | 'spotlight_beam'
  | 'cinema_letterbox'
  | 'editorial_mask'
  | 'whisper_blur'
  | 'tracking_expand'
  | 'split_bar_card'
  | 'neon_halo';

export interface LyricAnimationDef {
  id: LyricStyleId;
  name: string;
  mode: 'word' | 'line' | 'both';
  badge: string;
  description: string;
  previewGradient: string;
}

export const LYRIC_ANIMATIONS: LyricAnimationDef[] = [
  // Word-Synced Pro Engines
  {
    id: 'blur_focus',
    name: 'Rack-Focus Blur',
    mode: 'word',
    badge: 'Word Sync',
    description: 'Optical depth-of-field blur on inactive words; active word snaps into sharp focus.',
    previewGradient: 'from-sky-500/25 via-indigo-500/15 to-transparent',
  },
  {
    id: 'highlight_box',
    name: 'Sliding Highlight Pill',
    mode: 'word',
    badge: 'Word Sync',
    description: 'Spring-damped colored pill glides and morphs behind each active word.',
    previewGradient: 'from-emerald-500/25 via-teal-500/15 to-transparent',
  },
  {
    id: 'karaoke_wipe',
    name: 'Feathered Pixel Wipe',
    mode: 'word',
    badge: 'Word Sync',
    description: 'Pixel-accurate left-to-right glowing fill sweeping smoothly across every word.',
    previewGradient: 'from-violet-500/25 via-fuchsia-500/15 to-transparent',
  },
  {
    id: 'kinetic_impact',
    name: 'Kinetic Split-Card',
    mode: 'word',
    badge: 'Word Sync',
    description: '2-line editorial split with tilted hero word and controlled RGB chromatic flash.',
    previewGradient: 'from-rose-500/25 via-pink-500/15 to-transparent',
  },
  {
    id: 'typewriter_cursor',
    name: 'Film-Script Typewriter',
    mode: 'word',
    badge: 'Word Sync',
    description: 'Character-by-character live reveal with glowing block cursor and progress rule.',
    previewGradient: 'from-amber-500/25 via-orange-500/15 to-transparent',
  },
  {
    id: 'spotlight_beam',
    name: 'Stage Spotlight Sweep',
    mode: 'word',
    badge: 'Word Sync',
    description: 'Soft radial light beam glides horizontally across the sentence.',
    previewGradient: 'from-yellow-500/25 via-amber-500/15 to-transparent',
  },

  // Whole-Line & Cinema Subtitle Engines (stays on screen for the entire line!)
  {
    id: 'cinema_letterbox',
    name: 'Cinema Film Fade',
    mode: 'line',
    badge: 'Whole Line',
    description: 'Pure festival-film subtitle fade with ultra-subtle optical drift for the full line.',
    previewGradient: 'from-slate-400/25 via-slate-500/15 to-transparent',
  },
  {
    id: 'editorial_mask',
    name: 'Editorial Mask Reveal',
    mode: 'line',
    badge: 'Whole Line',
    description: 'Clipped vertical horizon mask reveals the full line smoothly and holds steady.',
    previewGradient: 'from-cyan-500/25 via-sky-500/15 to-transparent',
  },
  {
    id: 'whisper_blur',
    name: 'Gaussian Blur Dissolve',
    mode: 'line',
    badge: 'Whole Line',
    description: 'Whole line emerges from dreamy soft-focus blur into crystal sharpness, then dissolves.',
    previewGradient: 'from-indigo-400/25 via-purple-500/15 to-transparent',
  },
  {
    id: 'tracking_expand',
    name: 'Cinematic Tracking Drift',
    mode: 'line',
    badge: 'Whole Line',
    description: 'Elegant film-title letter spacing gently breathes open across the line duration.',
    previewGradient: 'from-teal-400/25 via-emerald-500/15 to-transparent',
  },
  {
    id: 'split_bar_card',
    name: 'Lower-Third Accent Bar',
    mode: 'line',
    badge: 'Whole Line',
    description: 'Sleek vertical glowing accent bar with frosted lower-third editorial framing.',
    previewGradient: 'from-blue-500/25 via-cyan-500/15 to-transparent',
  },
  {
    id: 'neon_halo',
    name: 'Warm Film Halation',
    mode: 'both',
    badge: 'Hybrid',
    description: 'Champagne-gold double-pass analog film halation glow over the full phrase.',
    previewGradient: 'from-amber-400/30 via-yellow-500/15 to-transparent',
  },
];

const CUSTOM_FONTS_STORAGE_KEY = 'virgo_visualizer_custom_fonts_v1';
const loadedFontFaces = new Set<string>();

export function loadStoredCustomFonts(): CustomImportedFont[] {
  try {
    const raw = localStorage.getItem(CUSTOM_FONTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (f): f is CustomImportedFont =>
        f && typeof f.id === 'string' && typeof f.name === 'string' && typeof f.dataUrl === 'string',
    );
  } catch {
    return [];
  }
}

export async function registerCustomFontFace(font: CustomImportedFont): Promise<void> {
  if (typeof FontFace === 'undefined' || loadedFontFaces.has(font.id)) return;
  try {
    const face = new FontFace(font.name, `url(${font.dataUrl})`);
    const loaded = await face.load();
    document.fonts.add(loaded);
    loadedFontFaces.add(font.id);
  } catch (err) {
    console.warn('[VirgoVisualizer] Failed to register custom font:', font.name, err);
  }
}

export async function importCustomFontFile(file: File): Promise<CustomImportedFont> {
  const cleanName = file.name
    .replace(/\.(ttf|otf|woff2|woff)$/i, '')
    .replace(/[^a-zA-Z0-9 _-]/g, ' ')
    .trim() || 'Custom Font';
  const id = `custom:${cleanName}`;
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read font file'));
    reader.readAsDataURL(file);
  });
  const entry: CustomImportedFont = { id, name: cleanName, dataUrl };
  await registerCustomFontFace(entry);
  const existing = loadStoredCustomFonts().filter((f) => f.id !== id);
  const next = [entry, ...existing].slice(0, 16);
  try {
    localStorage.setItem(CUSTOM_FONTS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // storage quota fallback — font still registered in current session
  }
  return entry;
}

export function deleteStoredCustomFont(id: string): CustomImportedFont[] {
  const next = loadStoredCustomFonts().filter((f) => f.id !== id);
  try {
    localStorage.setItem(CUSTOM_FONTS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

export function resolveFontDef(fontId: string, customFonts?: CustomImportedFont[]): LyricFontDef {
  if (fontId.startsWith('custom:')) {
    const customName = fontId.slice('custom:'.length);
    const match = customFonts?.find((f) => f.id === fontId);
    const name = match?.name || customName;
    return {
      id: fontId,
      name,
      category: 'Custom',
      family: `"${name}", "Segoe UI", sans-serif`,
      weight: '700',
      sample: name.slice(0, 10),
    };
  }
  return CURATED_LYRIC_FONTS.find((f) => f.id === fontId) || CURATED_LYRIC_FONTS[0];
}
