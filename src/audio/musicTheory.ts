export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export const SCALES: Record<string, number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  pentatonic_major: [0, 2, 4, 7, 9],
  pentatonic_minor: [0, 3, 5, 7, 10],
  harmonic_minor: [0, 2, 3, 5, 7, 8, 11],
  melodic_minor: [0, 2, 3, 5, 7, 9, 11],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  blues: [0, 3, 5, 6, 7, 10],
  hirajoshi: [0, 2, 3, 7, 8],
  whole_tone: [0, 2, 4, 6, 8, 10],
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
};

export const SCALE_LABELS: Record<string, string> = {
  major: 'Major (Bright)',
  minor: 'Natural Minor',
  dorian: 'Dorian (Soulful)',
  mixolydian: 'Mixolydian (Warm)',
  pentatonic_major: 'Pentatonic Major',
  pentatonic_minor: 'Pentatonic Minor',
  harmonic_minor: 'Harmonic Minor (Exotic)',
  melodic_minor: 'Melodic Minor (Jazz)',
  phrygian: 'Phrygian (Dark)',
  lydian: 'Lydian (Dreamy)',
  blues: 'Blues',
  hirajoshi: 'Hirajoshi (Japanese)',
  whole_tone: 'Whole Tone (Floating)',
};

export function keyToPitchClass(key: string): number {
  const idx = NOTE_NAMES.indexOf(key.toUpperCase());
  return idx >= 0 ? idx : 0;
}

export function isPitchInScale(pitch: number, key: string, scale: string): boolean {
  const root = keyToPitchClass(key);
  const intervals = SCALES[scale] || SCALES.major;
  const pc = ((pitch % 12) + 12) % 12;
  return intervals.some((iv) => (root + iv) % 12 === pc);
}

export function isRootPitch(pitch: number, key: string): boolean {
  const root = keyToPitchClass(key);
  return ((pitch % 12) + 12) % 12 === root;
}

export function midiToNoteName(pitch: number): string {
  const pc = ((pitch % 12) + 12) % 12;
  const oct = Math.floor(pitch / 12) - 1;
  return `${NOTE_NAMES[pc]}${oct}`;
}

export function isBlackKey(pitch: number): boolean {
  const pc = ((pitch % 12) + 12) % 12;
  return pc === 1 || pc === 3 || pc === 6 || pc === 8 || pc === 10;
}

export function linearToDbString(val: number): string {
  if (val <= 0.0005) return '-inf dB';
  const db = 20 * Math.log10(val);
  return `${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`;
}
