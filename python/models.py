from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Dict, List, Literal, Optional
from uuid import uuid4

from pydantic import BaseModel, Field


def new_id(prefix: str = "id") -> str:
    return f"{prefix}_{uuid4().hex[:8]}"


def utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class TransportState(BaseModel):
    bpm: float = Field(default=118.0, ge=20.0, le=300.0)
    time_signature_num: int = Field(default=4, ge=1, le=16)
    time_signature_den: int = Field(default=4)
    key: str = "C"
    scale: str = "minor"
    loop_enabled: bool = True
    loop_start_beat: float = 0.0
    loop_end_beat: float = 16.0
    metronome_enabled: bool = False
    count_in_bars: int = 1
    master_volume: float = Field(default=0.85, ge=0.0, le=1.5)
    song_length_bars: int = Field(default=16, ge=1, le=256)


class SynthParams(BaseModel):
    mode: Literal["subtractive", "fm", "wavetable"] = "subtractive"
    osc1_wave: Literal[
        "sine", "triangle", "sawtooth", "square", "warm_saw", "glass", "organ", "choir"
    ] = "sawtooth"
    osc2_wave: Literal[
        "sine", "triangle", "sawtooth", "square", "warm_saw", "glass", "organ", "choir"
    ] = "square"
    osc2_mix: float = Field(default=0.35, ge=0.0, le=1.0)
    osc2_semitones: int = Field(default=0, ge=-24, le=24)
    osc2_detune_cents: float = Field(default=8.0, ge=-50.0, le=50.0)
    unison_voices: int = Field(default=2, ge=1, le=5)
    unison_detune_cents: float = Field(default=12.0, ge=0.0, le=50.0)
    fm_ratio: float = Field(default=2.0, ge=0.25, le=12.0)
    fm_index: float = Field(default=1.5, ge=0.0, le=12.0)
    wavetable_pos: float = Field(default=0.35, ge=0.0, le=1.0)
    sub_osc_level: float = Field(default=0.2, ge=0.0, le=1.0)
    noise_level: float = Field(default=0.0, ge=0.0, le=1.0)
    attack: float = Field(default=0.015, ge=0.001, le=5.0)
    decay: float = Field(default=0.25, ge=0.005, le=5.0)
    sustain: float = Field(default=0.65, ge=0.0, le=1.0)
    release: float = Field(default=0.35, ge=0.005, le=8.0)
    filter_type: Literal["lowpass", "highpass", "bandpass"] = "lowpass"
    filter_cutoff: float = Field(default=3600.0, ge=40.0, le=18000.0)
    filter_resonance: float = Field(default=1.5, ge=0.3, le=18.0)
    filter_env_amount: float = Field(default=1800.0, ge=-8000.0, le=8000.0)
    filter_attack: float = Field(default=0.02, ge=0.001, le=5.0)
    filter_decay: float = Field(default=0.3, ge=0.005, le=5.0)
    filter_sustain: float = Field(default=0.4, ge=0.0, le=1.0)
    filter_release: float = Field(default=0.3, ge=0.005, le=8.0)
    lfo_rate: float = Field(default=2.5, ge=0.05, le=20.0)
    lfo_depth: float = Field(default=0.0, ge=0.0, le=1.0)
    lfo_shape: Literal["sine", "triangle", "square", "sawtooth"] = "sine"
    lfo_target: Literal["none", "pitch", "filter", "amp", "pan", "fm"] = "filter"
    gain: float = Field(default=0.72, ge=0.0, le=1.5)


class InstrumentConfig(BaseModel):
    engine: Literal["synth", "drums", "sampler", "sf2", "audio"] = "synth"
    preset_name: str = "Synthpop Poly Saw"
    synth: SynthParams = Field(default_factory=SynthParams)
    drum_kit: str = "synthpop_80s"
    sample_path: Optional[str] = None
    sample_root_note: int = 60
    sf2_path: Optional[str] = "assets/soundfonts/AetherStudio_GM_Starter.sf2"
    sf2_bank: int = 0
    sf2_program: int = 0


class FXModule(BaseModel):
    id: str = Field(default_factory=lambda: new_id("fx"))
    type: Literal[
        "eq", "compressor", "saturation", "chorus", "delay", "reverb", "limiter"
    ]
    enabled: bool = True
    params: Dict[str, Any] = Field(default_factory=dict)


class MidiNote(BaseModel):
    id: str = Field(default_factory=lambda: new_id("note"))
    pitch: int = Field(ge=0, le=127)
    start_beat: float = Field(ge=0.0)
    duration_beat: float = Field(gt=0.0)
    velocity: int = Field(default=100, ge=1, le=127)
    lyric: Optional[str] = None


class AutoTuneConfig(BaseModel):
    enabled: bool = False
    mode: Literal["transparent", "hard_tune", "folk_gentle", "manual_snap"] = (
        "transparent"
    )
    key: Optional[str] = None
    scale: Optional[str] = None
    custom_notes: List[int] = Field(default_factory=list)
    retune_speed_ms: float = Field(default=35.0, ge=0.0, le=200.0)
    humanize: float = Field(default=0.35, ge=0.0, le=1.0)
    formant_shift_st: float = Field(default=0.0, ge=-12.0, le=12.0)
    mix: float = Field(default=1.0, ge=0.0, le=1.0)


class VocalChainConfig(BaseModel):
    enabled: bool = False
    preset_name: str = "Pop Glossy Present"
    denoise_amount: float = Field(default=0.0, ge=0.0, le=1.0)
    noise_gate_db: float = Field(default=-48.0, ge=-80.0, le=-10.0)
    de_esser_amount: float = Field(default=0.35, ge=0.0, le=1.0)
    eq_hpf_hz: float = Field(default=85.0, ge=20.0, le=300.0)
    eq_warmth_db: float = Field(default=1.5, ge=-12.0, le=12.0)
    eq_presence_db: float = Field(default=3.0, ge=-12.0, le=12.0)
    eq_air_db: float = Field(default=2.0, ge=-12.0, le=12.0)
    comp_threshold_db: float = Field(default=-18.0, ge=-40.0, le=0.0)
    comp_ratio: float = Field(default=4.0, ge=1.0, le=16.0)
    warmth_drive: float = Field(default=0.15, ge=0.0, le=1.0)
    reverb_send: float = Field(default=0.22, ge=0.0, le=1.0)
    delay_send: float = Field(default=0.12, ge=0.0, le=1.0)
    harmony_enabled: bool = False
    harmony_mode: Literal[
        "unison_double", "third_up", "third_down", "fifth_up", "octave_up"
    ] = "unison_double"
    harmony_mix: float = Field(default=0.3, ge=0.0, le=1.0)
    harmony_spread: float = Field(default=0.8, ge=0.0, le=1.0)


class VoiceChangerConfig(BaseModel):
    enabled: bool = False
    mode: str = "off"
    strength: float = Field(default=0.85, ge=0.0, le=1.0)
    pitch_shift_st: float = Field(default=0.0, ge=-12.0, le=12.0)
    formant_shift_st: float = Field(default=0.0, ge=-12.0, le=12.0)
    intensity: float = Field(default=0.6, ge=0.0, le=1.0)
    robot_mix: float = Field(default=0.0, ge=0.0, le=1.0)
    drive: float = Field(default=0.0, ge=0.0, le=1.0)


class PitchCurvePoint(BaseModel):
    time_s: float
    raw_midi: Optional[float] = None
    corrected_midi: Optional[float] = None


class Clip(BaseModel):
    id: str = Field(default_factory=lambda: new_id("clip"))
    name: str = "Clip"
    type: Literal["midi", "audio", "pattern"] = "midi"
    start_beat: float = Field(default=0.0, ge=0.0)
    duration_beats: float = Field(default=16.0, gt=0.0)
    offset_beats: float = Field(default=0.0, ge=0.0)
    fade_in_beats: float = Field(default=0.0, ge=0.0)
    fade_out_beats: float = Field(default=0.0, ge=0.0)
    gain: float = Field(default=1.0, ge=0.0, le=2.5)
    playback_rate: float = Field(default=1.0, ge=0.25, le=4.0)
    keep_pitch: bool = False
    reversed: bool = False
    muted: bool = False
    color: Optional[str] = None
    pattern_id: Optional[str] = None
    notes: List[MidiNote] = Field(default_factory=list)
    raw_audio_path: Optional[str] = None
    processed_audio_path: Optional[str] = None
    use_processed: bool = True
    waveform_peaks: List[float] = Field(default_factory=list)
    pitch_curve: List[PitchCurvePoint] = Field(default_factory=list)
    autotune: AutoTuneConfig = Field(default_factory=AutoTuneConfig)
    vocal_chain: VocalChainConfig = Field(default_factory=VocalChainConfig)
    voice_changer: VoiceChangerConfig = Field(default_factory=VoiceChangerConfig)
    vocaloid_lyrics: Optional[str] = None
    vocaloid_backend: str = "hybrid_vocaloid"


class StepSequencerLane(BaseModel):
    id: str = Field(default_factory=lambda: new_id("lane"))
    name: str
    sample_key: str
    midi_note: int
    steps: List[bool] = Field(default_factory=lambda: [False] * 16)
    velocities: List[int] = Field(default_factory=lambda: [105] * 16)
    probabilities: List[float] = Field(default_factory=lambda: [1.0] * 16)


class StepSequencerData(BaseModel):
    length: int = Field(default=16)
    swing: float = Field(default=0.0, ge=0.0, le=0.75)
    lanes: List[StepSequencerLane] = Field(default_factory=list)


class AutomationPoint(BaseModel):
    beat: float = Field(ge=0.0)
    value: float = Field(ge=0.0, le=1.0)


class AutomationLane(BaseModel):
    id: str = Field(default_factory=lambda: new_id("auto"))
    target: Literal["volume", "pan", "filter_cutoff", "reverb_send", "delay_send"] = (
        "volume"
    )
    enabled: bool = True
    points: List[AutomationPoint] = Field(default_factory=list)


class TrackGroup(BaseModel):
    id: str = Field(default_factory=lambda: new_id("grp"))
    name: str = "Group"
    color: str = "#38bdf8"
    collapsed: bool = False


class Track(BaseModel):
    id: str = Field(default_factory=lambda: new_id("trk"))
    name: str = "Track"
    type: Literal["midi", "drums", "audio", "sf2"] = "midi"
    bus: Literal["drums", "bass", "instruments", "vocals"] = "instruments"
    color: str = "#38bdf8"
    group_id: Optional[str] = None
    volume: float = Field(default=0.8, ge=0.0, le=1.5)
    pan: float = Field(default=0.0, ge=-1.0, le=1.0)
    mute: bool = False
    solo: bool = False
    armed: bool = False
    send_reverb: float = Field(default=0.15, ge=0.0, le=1.0)
    send_delay: float = Field(default=0.05, ge=0.0, le=1.0)
    instrument: InstrumentConfig = Field(default_factory=InstrumentConfig)
    fx: List[FXModule] = Field(default_factory=list)
    clips: List[Clip] = Field(default_factory=list)
    step_sequencer: Optional[StepSequencerData] = None
    automation: List[AutomationLane] = Field(default_factory=list)


def default_master_fx() -> List[FXModule]:
    return [
        FXModule(
            id="fx_master_eq",
            type="eq",
            enabled=True,
            params={
                "hpf_freq": 28.0,
                "low_gain_db": 0.5,
                "low_mid_freq": 300.0,
                "low_mid_gain_db": -0.5,
                "high_mid_freq": 2800.0,
                "high_mid_gain_db": 0.5,
                "high_gain_db": 1.0,
            },
        ),
        FXModule(
            id="fx_master_lim",
            type="limiter",
            enabled=True,
            params={
                "ceiling_db": -1.0,
                "threshold_db": -2.5,
                "release_ms": 80.0,
            },
        ),
    ]


class ProjectState(BaseModel):
    id: str = Field(default_factory=lambda: new_id("proj"))
    name: str = "Neon Horizon Session"
    genre: str = "Synthpop"
    created_at: str = Field(default_factory=utc_now)
    updated_at: str = Field(default_factory=utc_now)
    version: int = 1
    file_path: Optional[str] = None
    transport: TransportState = Field(default_factory=TransportState)
    tracks: List[Track] = Field(default_factory=list)
    track_groups: List[TrackGroup] = Field(default_factory=list)
    master_fx: List[FXModule] = Field(default_factory=default_master_fx)
    send_reverb_params: Dict[str, Any] = Field(
        default_factory=lambda: {
            "style": "hall",
            "decay_s": 2.4,
            "predelay_ms": 22.0,
            "damping": 0.45,
            "mix": 1.0,
        }
    )
    send_delay_params: Dict[str, Any] = Field(
        default_factory=lambda: {
            "division": "1/8D",
            "feedback": 0.36,
            "ping_pong": True,
            "filter_hz": 3800.0,
            "mix": 1.0,
        }
    )
    notes: str = ""
