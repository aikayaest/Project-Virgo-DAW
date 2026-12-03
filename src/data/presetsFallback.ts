import { VocaloidPersonaMeta, VoiceChangerPresetMeta } from '../types/daw';

export const BUILTIN_VOICE_CHANGER_PRESETS: VoiceChangerPresetMeta[] = [
  // --- Voice Filters ---
  { id: 'off', name: 'Original', category: 'voice_filters', pitch: 0, formant: 0, strength: 1, intensity: 0, desc: 'Unprocessed dry audio' },
  { id: 'sweet', name: 'Sweet', category: 'voice_filters', pitch: 1.5, formant: 2.4, strength: 0.85, intensity: 0.55, desc: 'Warm airy shimmer & gentle lift' },
  { id: 'bass_boost', name: 'Bass Boost', category: 'voice_filters', pitch: -0.5, formant: -1.5, strength: 0.9, intensity: 0.7, desc: 'Rich chest resonance & sub punch' },
  { id: 'echo', name: 'Echo', category: 'voice_filters', pitch: 0, formant: 0, strength: 0.85, intensity: 0.55, desc: 'Clean rhythmic stereo echo' },
  { id: 'infinite_echoes', name: 'Infinite Echoes', category: 'voice_filters', pitch: 0, formant: 0, strength: 0.9, intensity: 0.8, desc: 'Long cascading psychedelic feedback' },
  { id: 'radiant_echo', name: 'Radiant Echo', category: 'voice_filters', pitch: 0, formant: 1.0, strength: 0.85, intensity: 0.65, desc: 'Bright ping-pong shimmer delay' },
  { id: 'studio_mic', name: 'Studio Mic', category: 'voice_filters', pitch: 0, formant: 0, strength: 0.9, intensity: 0.6, desc: 'Broadcast condenser clarity & warmth' },
  { id: 'crystal_clear', name: 'Crystal Clear', category: 'voice_filters', pitch: 0, formant: 0.6, strength: 0.9, intensity: 0.65, desc: 'Crisp top-end air & tight dynamics' },
  { id: 'telephone', name: 'Telephone', category: 'voice_filters', pitch: 0, formant: 0, strength: 0.95, intensity: 0.7, desc: 'Narrow 350Hz-3.2kHz landline filter' },
  { id: 'radio', name: 'Military Radio', category: 'voice_filters', pitch: 0, formant: 0, strength: 0.95, intensity: 0.75, desc: 'Bandlimited comms + grit & squelch' },
  { id: 'pa_announcer', name: 'PA Announcer', category: 'voice_filters', pitch: 0, formant: -0.5, strength: 0.9, intensity: 0.7, desc: 'Stadium loudspeaker horn + slapback' },
  { id: '1950s_announcer', name: '1950s Radio', category: 'voice_filters', pitch: 0, formant: -0.8, strength: 0.95, intensity: 0.65, desc: 'Vintage tube broadcast tone' },
  { id: 'lofi', name: 'Lo-Fi', category: 'voice_filters', pitch: 0, formant: -0.5, strength: 0.9, intensity: 0.65, desc: 'Warm tape roll-off & subtle bitcrush' },
  { id: 'distorted_mic', name: 'Distorted Mic', category: 'voice_filters', pitch: 0, formant: 0, strength: 0.9, intensity: 0.8, desc: 'Overdriven clipped mic crunch' },
  { id: 'broken_mic', name: 'Broken Mic', category: 'voice_filters', pitch: 0, formant: 0, strength: 0.95, intensity: 0.8, desc: 'Crushed lo-bit static & dropouts' },
  { id: 'cave', name: 'Cave', category: 'voice_filters', pitch: -0.5, formant: -0.5, strength: 0.9, intensity: 0.75, desc: 'Deep cavernous stone reflections' },
  { id: 'church', name: 'Church', category: 'voice_filters', pitch: 0, formant: 0, strength: 0.9, intensity: 0.7, desc: 'Tall cathedral hall sustain' },
  { id: 'room', name: 'Room', category: 'voice_filters', pitch: 0, formant: 0, strength: 0.8, intensity: 0.5, desc: 'Intimate natural studio ambience' },
  { id: 'underwater', name: 'Underwater', category: 'voice_filters', pitch: -1.0, formant: -2.0, strength: 0.95, intensity: 0.75, desc: 'Submerged 650Hz lowpass + liquid sway' },
  { id: 'whisper', name: 'Wispy Whisper', category: 'voice_filters', pitch: 0, formant: 1.2, strength: 0.85, intensity: 0.7, desc: 'Ethereal airy breath texture' },

  // --- Voice Characters ---
  { id: 'deep', name: 'Deep', category: 'voice_characters', pitch: -4.0, formant: -4.2, strength: 0.95, intensity: 0.65, desc: 'Low resonant baritone' },
  { id: 'booming', name: 'Booming Giant', category: 'voice_characters', pitch: -7.0, formant: -6.0, strength: 0.95, intensity: 0.75, desc: 'Colossal sub-heavy voice + hall' },
  { id: 'helium', name: 'Helium', category: 'voice_characters', pitch: 6.5, formant: 6.0, strength: 0.95, intensity: 0.7, desc: 'High bright chipmunk lift' },
  { id: 'bright', name: 'Teenager / Bright', category: 'voice_characters', pitch: 3.0, formant: 3.8, strength: 0.9, intensity: 0.55, desc: 'Youthful lighter timbre' },
  { id: 'octave_down', name: 'Octave Down', category: 'voice_characters', pitch: -12.0, formant: -3.5, strength: 0.95, intensity: 0.7, desc: 'Full octave pitch drop' },
  { id: 'octave_up', name: 'Octave Up', category: 'voice_characters', pitch: 12.0, formant: 3.5, strength: 0.95, intensity: 0.7, desc: 'Full octave pitch lift' },
  { id: 'robotic', name: 'Flat Bot', category: 'voice_characters', pitch: 0, formant: -1.0, strength: 0.9, intensity: 0.75, desc: 'Metallic comb-filter android' },
  { id: 'cute_droid', name: 'Cute Droid', category: 'voice_characters', pitch: 4.5, formant: 4.5, strength: 0.9, intensity: 0.7, desc: 'Playful high-pitched synth droid' },
  { id: 'alien_radio', name: 'Alien Radio', category: 'voice_characters', pitch: -2.0, formant: 5.0, strength: 0.95, intensity: 0.8, desc: 'Ring-modulated extraterrestrial comms' },
  { id: 'dark_dragon', name: 'Dark Dragon', category: 'voice_characters', pitch: -8.0, formant: -7.5, strength: 0.95, intensity: 0.85, desc: 'Growling demonic sub-bass + cavern' },
  { id: 'phantom', name: 'Phantom', category: 'voice_characters', pitch: -2.0, formant: -3.0, strength: 0.9, intensity: 0.8, desc: 'Ghostly wide chorus + haunting hall' },
  { id: 'glitchy', name: 'Glitchy', category: 'voice_characters', pitch: 0, formant: 1.0, strength: 0.9, intensity: 0.8, desc: 'Rhythmic micro-stutter & bit-crush' },
  { id: 'skipping', name: 'Skipping', category: 'voice_characters', pitch: 0, formant: 0, strength: 0.9, intensity: 0.75, desc: 'Choppy gated tremolo pulse' },

  // --- Speech to Song ---
  { id: 'cyber_singer', name: 'Cyber Singer', category: 'speech_to_song', pitch: 0, formant: 1.5, strength: 0.9, intensity: 0.75, desc: 'Futuristic shiny vocoder + stereo glow' },
  { id: 'vocoder', name: 'Magic Chords', category: 'speech_to_song', pitch: 0, formant: 0, strength: 0.92, intensity: 0.85, desc: '14-band rich chordal vocoder' },
  { id: 'harmony_bot', name: 'Harmony Bot', category: 'speech_to_song', pitch: 0, formant: 0.5, strength: 0.88, intensity: 0.7, desc: 'Stacked 3rd + 5th synthetic harmony' },
  { id: 'ethereal_choir', name: 'Ethereal Choir', category: 'speech_to_song', pitch: 0, formant: 2.0, strength: 0.9, intensity: 0.8, desc: 'Lush angelic choir spread + hall' },
  { id: 'cyber_pulse', name: 'Cyber Pulse', category: 'speech_to_song', pitch: 0, formant: 0, strength: 0.9, intensity: 0.8, desc: 'Tempo-pulsed synth trance gate' },
];

export const BUILTIN_VOCALOID_PERSONAS: VocaloidPersonaMeta[] = [
  { id: 'mirai', name: 'CHiAKi Bright', subtitle: 'Anime Pop (DiffSinger AI)', backend: 'diffsinger_onnx', formant_shift_st: 0.8, vibrato_rate_hz: 5.5, vibrato_depth_cents: 20, breathiness: 0.13, brightness: 0.74, pitch_offset: 2, color: '#38bdf8' },
  { id: 'sora', name: 'CHiAKi Soft', subtitle: 'Dreamy Ballad (DiffSinger AI)', backend: 'diffsinger_onnx', formant_shift_st: 0.0, vibrato_rate_hz: 5.0, vibrato_depth_cents: 18, breathiness: 0.24, brightness: 0.56, pitch_offset: 0, color: '#2dd4bf' },
  { id: 'neko', name: 'CHiAKi Kawaii', subtitle: 'Cute High Anime (DiffSinger AI)', backend: 'diffsinger_onnx', formant_shift_st: 2.8, vibrato_rate_hz: 5.8, vibrato_depth_cents: 18, breathiness: 0.14, brightness: 0.82, pitch_offset: 4, color: '#f472b6' },
  { id: 'astra', name: 'CHiAKi Power', subtitle: 'Rock / Chorus Belt (DiffSinger AI)', backend: 'diffsinger_onnx', formant_shift_st: -0.4, vibrato_rate_hz: 5.6, vibrato_depth_cents: 24, breathiness: 0.08, brightness: 0.88, pitch_offset: 3, color: '#34d399' },
  { id: 'kuro', name: 'CHiAKi Deep', subtitle: 'Low Moody (DiffSinger AI)', backend: 'diffsinger_onnx', formant_shift_st: -4.2, vibrato_rate_hz: 4.8, vibrato_depth_cents: 18, breathiness: 0.15, brightness: 0.50, pitch_offset: -5, color: '#a855f7' },
  { id: 'vesper', name: 'CHiAKi Ethereal', subtitle: 'Airy Choir (DiffSinger AI)', backend: 'diffsinger_onnx', formant_shift_st: 0.5, vibrato_rate_hz: 4.6, vibrato_depth_cents: 26, breathiness: 0.30, brightness: 0.62, pitch_offset: 2, color: '#facc15' },
];
