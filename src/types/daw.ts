export interface TempoChange {
  beat: number;
  bpm: number;
  curve: 'step' | 'ramp';
}

export interface TimeSignatureChange {
  bar: number;
  numerator: number;
  denominator: number;
}

export interface TransportState {
  bpm: number;
  time_signature_num: number;
  time_signature_den: number;
  key: string;
  scale: string;
  loop_enabled: boolean;
  loop_start_beat: number;
  loop_end_beat: number;
  metronome_enabled: boolean;
  count_in_bars: number;
  master_volume: number;
  song_length_bars: number;
  tempo_map?: TempoChange[];
  time_sig_map?: TimeSignatureChange[];
}

export type OscWave =
  | 'sine'
  | 'triangle'
  | 'sawtooth'
  | 'square'
  | 'warm_saw'
  | 'glass'
  | 'organ'
  | 'choir';

export interface SynthParams {
  mode: 'subtractive' | 'fm' | 'wavetable';
  osc1_wave: OscWave;
  osc2_wave: OscWave;
  osc2_mix: number;
  osc2_semitones: number;
  osc2_detune_cents: number;
  unison_voices: number;
  unison_detune_cents: number;
  fm_ratio: number;
  fm_index: number;
  wavetable_pos: number;
  sub_osc_level: number;
  noise_level: number;
  attack: number;
  decay: number;
  sustain: number;
  release: number;
  filter_type: 'lowpass' | 'highpass' | 'bandpass';
  filter_cutoff: number;
  filter_resonance: number;
  filter_env_amount: number;
  filter_attack: number;
  filter_decay: number;
  filter_sustain: number;
  filter_release: number;
  lfo_rate: number;
  lfo_depth: number;
  lfo_shape: 'sine' | 'triangle' | 'square' | 'sawtooth';
  lfo_target: 'none' | 'pitch' | 'filter' | 'amp' | 'pan' | 'fm';
  gain: number;
}

export interface InstrumentConfig {
  engine: 'synth' | 'drums' | 'sampler' | 'sf2' | 'audio';
  preset_name: string;
  synth: SynthParams;
  drum_kit: string;
  sample_path: string | null;
  sample_root_note: number;
  sf2_path: string | null;
  sf2_bank: number;
  sf2_program: number;
}

export type FXType =
  | 'eq'
  | 'compressor'
  | 'saturation'
  | 'chorus'
  | 'delay'
  | 'reverb'
  | 'limiter';

export interface FXModule {
  id: string;
  type: FXType;
  enabled: boolean;
  params: Record<string, any>;
}

export interface MidiNote {
  id: string;
  pitch: number;
  start_beat: number;
  duration_beat: number;
  velocity: number;
  lyric?: string | null;
}

export interface AutoTuneConfig {
  enabled: boolean;
  mode: 'transparent' | 'hard_tune' | 'folk_gentle' | 'manual_snap';
  key: string | null;
  scale: string | null;
  custom_notes: number[];
  retune_speed_ms: number;
  humanize: number;
  formant_shift_st: number;
  mix: number;
}

export interface VocalChainConfig {
  enabled: boolean;
  preset_name: string;
  denoise_amount?: number;
  noise_gate_db: number;
  de_esser_amount: number;
  eq_hpf_hz: number;
  eq_warmth_db: number;
  eq_presence_db: number;
  eq_air_db: number;
  comp_threshold_db: number;
  comp_ratio: number;
  warmth_drive: number;
  reverb_send: number;
  delay_send: number;
  harmony_enabled: boolean;
  harmony_mode: 'unison_double' | 'third_up' | 'third_down' | 'fifth_up' | 'octave_up';
  harmony_mix: number;
  harmony_spread: number;
}

export interface VoiceChangerConfig {
  enabled: boolean;
  mode: string;
  strength?: number;
  pitch_shift_st: number;
  formant_shift_st: number;
  intensity?: number;
  robot_mix: number;
  drive: number;
}

export interface PitchCurvePoint {
  time_s: number;
  raw_midi: number | null;
  corrected_midi: number | null;
}

export interface TakeLane {
  id: string;
  name: string;
  raw_audio_path: string;
  duration_beats: number;
  offset_beats: number;
  waveform_peaks: number[];
  muted: boolean;
}

export interface CompRegion {
  id: string;
  take_id: string;
  start_beat: number;
  end_beat: number;
  crossfade_ms: number;
}

export interface MidiCcEvent {
  id: string;
  cc: number;
  beat: number;
  value: number;
}

export interface SectionMarker {
  id: string;
  name: string;
  beat: number;
  color: string;
}

export interface PluginSlot {
  id: string;
  format: string;
  plugin_id: string;
  name: string;
  vendor: string;
  enabled: boolean;
  bypass: boolean;
  state_blob_sha256?: string | null;
  params: Record<string, number>;
}

export interface CompoundChildClip {
  track_id: string;
  track_name?: string;
  clip: Clip;
}

export interface Clip {
  id: string;
  name: string;
  type: 'midi' | 'audio' | 'pattern';
  start_beat: number;
  duration_beats: number;
  offset_beats: number;
  fade_in_beats: number;
  fade_out_beats: number;
  gain: number;
  playback_rate?: number;
  keep_pitch?: boolean;
  reversed?: boolean;
  muted?: boolean;
  color?: string | null;
  pattern_id?: string | null;
  clip_group_id?: string | null;
  is_compound?: boolean;
  compound_children?: CompoundChildClip[];
  notes: MidiNote[];
  cc_events?: MidiCcEvent[];
  raw_audio_path?: string | null;
  processed_audio_path?: string | null;
  use_processed: boolean;
  waveform_peaks: number[];
  pitch_curve: PitchCurvePoint[];
  autotune: AutoTuneConfig;
  vocal_chain: VocalChainConfig;
  voice_changer: VoiceChangerConfig;
  vocaloid_lyrics?: string | null;
  vocaloid_backend: string;
  voicebank?: string | null;
  takes?: TakeLane[];
  comp_regions?: CompRegion[];
}

export interface StepSequencerLane {
  id: string;
  name: string;
  sample_key: string;
  midi_note: number;
  steps: boolean[];
  velocities: number[];
  probabilities: number[];
}

export interface StepSequencerData {
  length: number;
  swing: number;
  lanes: StepSequencerLane[];
}

export interface AutomationPoint {
  beat: number;
  value: number;
  /** Segment tension into the NEXT point (-1.0 log .. 0.0 linear .. +1.0 exp). */
  curve?: number;
}

export interface AutomationLane {
  id: string;
  /** Built-in track target (`volume|pan|filter_cutoff|reverb_send|delay_send`) OR universal `synth:<param>`, `fx:<fx_id>:<param>`, `plugin:<slot_id>:<param_id>`. */
  target: string;
  enabled: boolean;
  points: AutomationPoint[];
}

export interface TrackGroup {
  id: string;
  name: string;
  color: string;
  collapsed?: boolean;
}

export interface Track {
  id: string;
  name: string;
  type: 'midi' | 'drums' | 'audio' | 'sf2';
  bus: 'drums' | 'bass' | 'instruments' | 'vocals';
  color: string;
  group_id?: string | null;
  volume: number;
  pan: number;
  mute: boolean;
  solo: boolean;
  armed: boolean;
  send_reverb: number;
  send_delay: number;
  instrument: InstrumentConfig;
  fx: FXModule[];
  plugin_slots?: PluginSlot[];
  clips: Clip[];
  step_sequencer?: StepSequencerData | null;
  automation: AutomationLane[];
  frozen?: boolean;
  frozen_audio_path?: string | null;
}

export interface ProjectState {
  id: string;
  name: string;
  genre: string;
  created_at: string;
  updated_at: string;
  version: number;
  file_path?: string | null;
  transport: TransportState;
  tracks: Track[];
  track_groups?: TrackGroup[];
  markers?: SectionMarker[];
  master_fx: FXModule[];
  send_reverb_params: Record<string, any>;
  send_delay_params: Record<string, any>;
  notes: string;
  cover_art_path?: string | null;
  visualizer?: VisualizerSettings;
}

export interface VisualizerSectionCue {
  marker_name: string;
  scene_id?: string | null;
  palette?: string | null;
  intensity?: number | null;
}

export interface VisualizerSettings {
  scene_id: string;
  aspect_ratio: '16:9' | '9:16' | '1:1' | string;
  palette: string;
  show_cover_art: boolean;
  show_lyrics: boolean;
  show_track_hud: boolean;
  bloom_intensity: number;
  reactivity: number;
  title_override?: string | null;
  subtitle_override?: string | null;
  params: Record<string, any>;
  section_cues: VisualizerSectionCue[];
}

export interface MixAnalysis {
  duration_s: number;
  is_silent: boolean;
  integrated_lufs: number;
  short_term_max_lufs: number;
  true_peak_dbtp: number;
  sample_peak_dbfs: number;
  clipping_events: number;
  stereo_width: number;
  stereo_correlation: number;
  dynamic_range_db: number;
  bands: Record<string, { label: string; db: number; pct: number }>;
  diagnostics: string[];
}

export interface VoiceChangerPresetMeta {
  id: string;
  name: string;
  category: 'voice_filters' | 'voice_characters' | 'speech_to_song';
  pitch: number;
  formant: number;
  strength: number;
  intensity: number;
  desc: string;
}

export interface VocaloidPersonaMeta {
  id: string;
  name: string;
  subtitle: string;
  backend: string;
  formant_shift_st: number;
  vibrato_rate_hz: number;
  vibrato_depth_cents: number;
  breathiness: number;
  brightness: number;
  pitch_offset: number;
  color: string;
}

export interface SfxItem {
  id: string;
  name: string;
  category: string;
  rel_path: string;
  abs_path: string;
  duration_s: number;
  size_bytes: number;
}

export interface CatalogData {
  synth_presets: Record<string, { genre: string; category: string; params: Partial<SynthParams> }>;
  drum_kits: Record<string, { name: string; genre: string; description: string }>;
  user_kits: string[];
  user_samples: string[];
  soundfonts: Array<{ name: string; path: string; presets: Array<{ bank: number; program: number; name: string }> }>;
  vocal_chain_presets: Record<string, Partial<VocalChainConfig>>;
  voice_backends: Array<{ id: string; name: string; kind: string; available: boolean }>;
  voice_changer_presets?: VoiceChangerPresetMeta[];
  vocaloid_personas?: VocaloidPersonaMeta[];
}

export interface VaultMemoryItem {
  title: string;
  rel_path: string;
  domain: string;
  note_type: string;
  tags: string[];
  snippet: string;
  recipe?: {
    schema?: string;
    recipe_type?: string;
    genre?: string;
    title?: string;
    payload?: Record<string, any>;
  } | null;
}
