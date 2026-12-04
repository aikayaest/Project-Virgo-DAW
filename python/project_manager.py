from __future__ import annotations

import copy
import json
import math
import shutil
import threading
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import soundfile as sf

from config import (
    DEFAULT_SF2_PATH,
    KITS_DIR,
    PROJECTS_DIR,
    SAMPLE_RATE,
    SOUNDFONTS_DIR,
    USER_SAMPLES_DIR,
    WORKSPACE_ROOT,
    ensure_workspace_dirs,
)
from dsp.vocal_studio import compute_waveform_peaks, process_vocal_clip_file
from dsp.voice_backends import SingingNoteEvent, VoiceSynthesisOptions, get_voice_backend
from models import (
    AutomationLane,
    AutomationPoint,
    AutoTuneConfig,
    Clip,
    FXModule,
    InstrumentConfig,
    MidiNote,
    ProjectState,
    StepSequencerData,
    StepSequencerLane,
    SynthParams,
    Track,
    VocalChainConfig,
    VoiceChangerConfig,
    new_id,
    utc_now,
)
from music_theory import build_chord_progression, humanize_note_dicts
from presets import (
    DEFAULT_DRUM_LANES,
    DEFAULT_FX_PARAMS,
    SYNTH_PRESETS,
    VOCAL_CHAIN_PRESETS,
)

TRACK_COLORS = [
    "#4ade80",  # Emerald Green (Primary)
    "#facc15",  # Starlight Gold (Primary)
    "#c084fc",  # Cosmic Purple (Support)
    "#f472b6",  # Rose Pink (Support)
    "#38bdf8",  # Celestial Blue (Accent)
    "#f43f5e",  # Crimson Red (Accent)
    "#a3e635",  # Chartreuse Green
    "#e879f9",  # Orchid Pink
]


def _slug(name: str) -> str:
    clean = "".join(c if (c.isalnum() or c in "-_ ") else "" for c in name).strip().lower()
    return clean.replace(" ", "-") or "untitled-session"


def _make_default_step_seq(length: int = 16, genre: str = "Synthpop") -> StepSequencerData:
    lanes: List[StepSequencerLane] = []
    for item in DEFAULT_DRUM_LANES:
        steps = [False] * length
        vels = [104] * length
        probs = [1.0] * length
        key = item["sample_key"]
        if genre == "Synthpop":
            if key == "kick":
                for i in range(0, length, 4):
                    steps[i] = True
                    vels[i] = 118
            elif key == "snare":
                for i in range(4, length, 8):
                    steps[i] = True
                    vels[i] = 112
            elif key == "chh":
                for i in range(0, length, 2):
                    steps[i] = True
                    vels[i] = 88 if i % 4 == 0 else 70
            elif key == "clap":
                for i in range(4, length, 8):
                    steps[i] = True
                    vels[i] = 86
        elif genre == "Folk":
            if key == "kick":
                for i in range(0, length, 8):
                    steps[i] = True
                if length >= 11:
                    steps[10] = True
            elif key == "snare":
                for i in range(4, length, 8):
                    steps[i] = True
                    vels[i] = 92
            elif key == "chh":
                for i in range(0, length, 2):
                    steps[i] = True
                    vels[i] = 74
        elif genre == "Chill":
            if key == "kick":
                for i in (0, 6, 10):
                    if i < length:
                        steps[i] = True
            elif key == "snare":
                for i in range(4, length, 8):
                    steps[i] = True
            elif key == "chh":
                for i in range(0, length, 2):
                    steps[i] = True
                    vels[i] = 68
        elif genre == "Rock":
            if key == "kick":
                for i in (0, 6, 8, 10):
                    if i < length:
                        steps[i] = True
                        vels[i] = 120
            elif key == "snare":
                for i in range(4, length, 8):
                    steps[i] = True
                    vels[i] = 122
            elif key == "chh":
                for i in range(0, length, 2):
                    steps[i] = True
                    vels[i] = 96
        elif genre == "Cinematic":
            if key == "kick":
                for i in range(0, length, 8):
                    steps[i] = True
                    vels[i] = 124
            elif key == "tom":
                for i in (0, 3, 6, 12, 14):
                    if i < length:
                        steps[i] = True
                        vels[i] = 104
        lanes.append(
            StepSequencerLane(
                name=item["name"],
                sample_key=key,
                midi_note=item["midi_note"],
                steps=steps,
                velocities=vels,
                probabilities=probs,
            )
        )
    return StepSequencerData(length=length, swing=0.08 if genre == "Chill" else 0.0, lanes=lanes)


def build_starter_project(
    name: str = "Neon Horizon Session",
    genre: str = "Synthpop",
    bpm: Optional[float] = None,
    key: Optional[str] = None,
    scale: Optional[str] = None,
    with_starter_tracks: bool = True,
) -> ProjectState:
    genre_defaults = {
        "Synthpop": (118.0, "C", "minor", "synthpop_80s", "Synthpop Poly Saw", "Neon Juno Bass", 4),
        "Folk": (96.0, "G", "major", "folk_acoustic", "Warm Folk Harmonium", "Upright Warmth Bass", 25),
        "Chill": (84.0, "D", "dorian", "chill_lofi", "Lo-Fi Dusty Rhodes", "Deep Sub Cushion", 4),
        "Cinematic": (76.0, "A", "minor", "cinematic_impacts", "Abyssal Hans Drone", "Cinematic Brass Swell", 48),
        "Rock": (128.0, "E", "minor", "rock_studio", "Arena Grit Power Synth", "Picked Punk Bass", 30),
    }
    d_bpm, d_key, d_scale, kit, keys_preset, bass_preset, sf2_prog = genre_defaults.get(
        genre, genre_defaults["Synthpop"]
    )
    proj = ProjectState(
        name=name,
        genre=genre,
        notes=f"Created in Aether DAW ({genre} starter template).",
    )
    proj.transport.bpm = bpm if bpm is not None else d_bpm
    proj.transport.key = key if key is not None else d_key
    proj.transport.scale = scale if scale is not None else d_scale
    proj.transport.loop_enabled = True
    proj.transport.loop_start_beat = 0.0
    proj.transport.loop_end_beat = 16.0

    if not with_starter_tracks:
        return proj

    # 1. Drums Track
    drums = Track(
        name=f"{genre} Drums",
        type="drums",
        bus="drums",
        color="#f59e0b",
        volume=0.82,
        send_reverb=0.12,
        send_delay=0.0,
        instrument=InstrumentConfig(engine="drums", preset_name=kit, drum_kit=kit),
        step_sequencer=_make_default_step_seq(16, genre),
        fx=[
            FXModule(
                type="compressor",
                enabled=True,
                params={"threshold_db": -14.0, "ratio": 3.5, "attack_ms": 8.0, "release_ms": 110.0, "makeup_db": 1.5},
            )
        ],
    )

    # 2. Chords / Keys Track (Synth or SF2 acoustic guitar/strings for Folk/Cinematic!)
    chord_dicts = build_chord_progression(
        key=proj.transport.key,
        scale=proj.transport.scale,
        genre=genre,
        octave=4,
        bars_per_chord=1.0,
        voicing="strum" if genre == "Folk" else "block",
        velocity=90,
    )
    chord_notes = [MidiNote(**n) for n in chord_dicts]
    use_sf2_chords = genre in ("Folk", "Cinematic", "Rock")
    chords_inst = (
        InstrumentConfig(
            engine="sf2",
            preset_name="SF2 Acoustic / Orchestral",
            sf2_path="assets/soundfonts/AetherStudio_GM_Starter.sf2",
            sf2_bank=0,
            sf2_program=sf2_prog,
        )
        if use_sf2_chords
        else InstrumentConfig(
            engine="synth",
            preset_name=keys_preset,
            synth=SynthParams(**SYNTH_PRESETS[keys_preset]["params"]),
        )
    )
    chords_trk = Track(
        name="Acoustic / Strings" if use_sf2_chords else "Chords Synth",
        type="sf2" if use_sf2_chords else "midi",
        bus="instruments",
        color="#38bdf8",
        volume=0.74,
        send_reverb=0.28,
        send_delay=0.14,
        instrument=chords_inst,
        fx=[
            FXModule(type="eq", enabled=True, params={**DEFAULT_FX_PARAMS["eq"], "hpf_freq": 110.0}),
            FXModule(type="chorus", enabled=True, params=dict(DEFAULT_FX_PARAMS["chorus"])),
        ],
        clips=[
            Clip(
                name="Main Progression",
                type="midi",
                start_beat=0.0,
                duration_beats=16.0,
                notes=chord_notes,
            )
        ],
    )

    # 3. Bass Track
    bass_notes: List[MidiNote] = []
    # Root notes from chord starts dropped down to octave 2
    seen_starts = sorted({float(n["start_beat"]) for n in chord_dicts})
    for sb in seen_starts:
        lowest = min(int(n["pitch"]) for n in chord_dicts if abs(float(n["start_beat"]) - sb) < 0.08)
        bp = lowest - 24
        while bp < 33:
            bp += 12
        # Driving 8th bass for Synthpop/Rock, warm sustained for Folk/Chill/Cinematic
        if genre in ("Synthpop", "Rock"):
            for k in range(8):
                bass_notes.append(
                    MidiNote(
                        pitch=bp,
                        start_beat=sb + k * 0.5,
                        duration_beat=0.4,
                        velocity=104 if k % 2 == 0 else 86,
                    )
                )
        else:
            bass_notes.append(
                MidiNote(pitch=bp, start_beat=sb, duration_beat=3.8, velocity=98)
            )
    bass_trk = Track(
        name="Bass",
        type="midi",
        bus="bass",
        color="#10b981",
        volume=0.8,
        send_reverb=0.02,
        send_delay=0.0,
        instrument=InstrumentConfig(
            engine="synth",
            preset_name=bass_preset,
            synth=SynthParams(**SYNTH_PRESETS[bass_preset]["params"]),
        ),
        clips=[
            Clip(name="Bassline", type="midi", start_beat=0.0, duration_beats=16.0, notes=bass_notes)
        ],
    )

    # 4. Vocal / Audio Studio Track (ready for mic recording, TTS import, or Vocaloid!)
    vocal_trk = Track(
        name="Lead Vocal",
        type="audio",
        bus="vocals",
        color="#f43f5e",
        volume=0.86,
        send_reverb=0.22,
        send_delay=0.14,
        armed=True,
        instrument=InstrumentConfig(engine="audio", preset_name="Vocal Studio"),
        clips=[],
    )

    proj.tracks = [drums, chords_trk, bass_trk, vocal_trk]
    return proj


class ProjectManager:
    """Thread-safe single source of truth for ProjectState + Undo/Redo + Disk persistence."""

    def __init__(self) -> None:
        ensure_workspace_dirs()
        self._lock = threading.RLock()
        self._project: ProjectState = self._load_latest_or_starter()
        self._undo_stack: List[Dict[str, Any]] = []
        self._redo_stack: List[Dict[str, Any]] = []
        self._max_history = 60

    @staticmethod
    def _load_latest_or_starter() -> ProjectState:
        saved = sorted(
            PROJECTS_DIR.glob("*/project.json"),
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )
        # Prefer explicitly remembered last session first
        last_meta = PROJECTS_DIR / ".last_session.json"
        if last_meta.exists():
            try:
                lp = Path(json.loads(last_meta.read_text(encoding="utf-8-sig")).get("last_project", ""))
                if lp.exists() and lp.is_file():
                    data = json.loads(lp.read_text(encoding="utf-8-sig"))
                    proj = ProjectState(**data)
                    proj.file_path = str(lp.resolve())
                    return proj
            except Exception:
                pass
        for pjson in saved:
            try:
                data = json.loads(pjson.read_text(encoding="utf-8-sig"))
                proj = ProjectState(**data)
                proj.file_path = str(pjson.resolve())
                return proj
            except Exception:
                continue
        return build_starter_project()

    @property
    def project(self) -> ProjectState:
        with self._lock:
            return self._project

    def get_project_dict(self) -> Dict[str, Any]:
        with self._lock:
            return self._project.model_dump()

    def can_undo(self) -> bool:
        with self._lock:
            return len(self._undo_stack) > 0

    def can_redo(self) -> bool:
        with self._lock:
            return len(self._redo_stack) > 0

    def _snapshot(self) -> None:
        self._undo_stack.append(self._project.model_dump())
        if len(self._undo_stack) > self._max_history:
            self._undo_stack.pop(0)
        self._redo_stack.clear()

    def _bump(self) -> None:
        self._project.version += 1
        self._project.updated_at = utc_now()

    def undo(self) -> Tuple[bool, ProjectState]:
        with self._lock:
            if not self._undo_stack:
                return False, self._project
            self._redo_stack.append(self._project.model_dump())
            prev = self._undo_stack.pop()
            self._project = ProjectState(**prev)
            self._bump()
            return True, self._project

    def redo(self) -> Tuple[bool, ProjectState]:
        with self._lock:
            if not self._redo_stack:
                return False, self._project
            self._undo_stack.append(self._project.model_dump())
            nxt = self._redo_stack.pop()
            self._project = ProjectState(**nxt)
            self._bump()
            return True, self._project

    def replace_project_state(self, payload: Dict[str, Any], push_undo: bool = True) -> ProjectState:
        with self._lock:
            if push_undo:
                self._snapshot()
            self._project = ProjectState(**payload)
            self._bump()
            return self._project

    def project_dir(self) -> Path:
        with self._lock:
            if self._project.file_path:
                return Path(self._project.file_path).parent
            d = PROJECTS_DIR / _slug(self._project.name)
            d.mkdir(parents=True, exist_ok=True)
            return d

    def create_project(
        self,
        name: str,
        genre: str = "Synthpop",
        bpm: Optional[float] = None,
        key: Optional[str] = None,
        scale: Optional[str] = None,
        with_starter_tracks: bool = True,
    ) -> ProjectState:
        with self._lock:
            self._snapshot()
            self._project = build_starter_project(
                name=name,
                genre=genre,
                bpm=bpm,
                key=key,
                scale=scale,
                with_starter_tracks=with_starter_tracks,
            )
            # Pick a unique folder name so creating a new session never overwrites an existing saved project
            base_slug = _slug(self._project.name)
            candidate = PROJECTS_DIR / base_slug / "project.json"
            suffix = 2
            while candidate.exists():
                candidate = PROJECTS_DIR / f"{base_slug}_{suffix}" / "project.json"
                suffix += 1
            self.save_project(str(candidate))
            return self._project

    def save_project(self, path: Optional[str] = None) -> Path:
        with self._lock:
            if path:
                target = Path(path)
                if not target.is_absolute():
                    target = PROJECTS_DIR / target
                if target.suffix != ".json":
                    target = target / "project.json"
            elif self._project.file_path:
                target = Path(self._project.file_path)
            else:
                target = PROJECTS_DIR / _slug(self._project.name) / "project.json"
            target.parent.mkdir(parents=True, exist_ok=True)
            (target.parent / "audio").mkdir(parents=True, exist_ok=True)
            (target.parent / "exports").mkdir(parents=True, exist_ok=True)
            self._project.file_path = str(target)
            self._project.updated_at = utc_now()
            target.write_text(
                json.dumps(self._project.model_dump(), indent=2), encoding="utf-8"
            )
            try:
                (PROJECTS_DIR / ".last_session.json").write_text(
                    json.dumps({"last_project": str(target.resolve())}, indent=2), encoding="utf-8"
                )
            except Exception:
                pass
            return target

    def load_project(self, path: str) -> ProjectState:
        with self._lock:
            p = Path(path)
            if not p.is_absolute():
                cand = PROJECTS_DIR / p
                if cand.is_dir():
                    cand = cand / "project.json"
                p = cand if cand.exists() else WORKSPACE_ROOT / path
            if p.is_dir():
                p = p / "project.json"
            if not p.exists():
                raise FileNotFoundError(f"Project file not found: {p}")
            data = json.loads(p.read_text(encoding="utf-8"))
            self._snapshot()
            self._project = ProjectState(**data)
            self._project.file_path = str(p.resolve())
            self._bump()
            try:
                (PROJECTS_DIR / ".last_session.json").write_text(
                    json.dumps({"last_project": str(p.resolve())}, indent=2), encoding="utf-8"
                )
            except Exception:
                pass
            return self._project

    def list_saved_projects(self) -> List[Dict[str, Any]]:
        ensure_workspace_dirs()
        out = []
        for pjson in sorted(PROJECTS_DIR.glob("*/project.json")):
            try:
                data = json.loads(pjson.read_text(encoding="utf-8"))
                out.append(
                    {
                        "name": data.get("name", pjson.parent.name),
                        "genre": data.get("genre", ""),
                        "bpm": data.get("transport", {}).get("bpm", 120),
                        "key": data.get("transport", {}).get("key", "C"),
                        "scale": data.get("transport", {}).get("scale", "minor"),
                        "updated_at": data.get("updated_at", ""),
                        "file_path": str(pjson),
                    }
                )
            except Exception:
                continue
        return out

    # --- Track & Transport Mutations ---

    def _find_track(self, track_id: str) -> Track:
        for t in self._project.tracks:
            if t.id == track_id or t.name.lower() == track_id.lower():
                return t
        raise KeyError(f"Track not found: {track_id}")

    def set_transport(self, updates: Dict[str, Any]) -> ProjectState:
        with self._lock:
            self._snapshot()
            t_dict = self._project.transport.model_dump()
            for k, v in updates.items():
                if k in t_dict and v is not None:
                    t_dict[k] = v
            self._project.transport = type(self._project.transport)(**t_dict)
            self._bump()
            return self._project

    def add_track(
        self,
        name: str,
        track_type: str = "midi",
        bus: Optional[str] = None,
        preset_name: Optional[str] = None,
        drum_kit: Optional[str] = None,
        sf2_program: int = 0,
        color: Optional[str] = None,
    ) -> Track:
        with self._lock:
            self._snapshot()
            idx = len(self._project.tracks)
            chosen_color = color or TRACK_COLORS[idx % len(TRACK_COLORS)]
            inferred_bus = bus or (
                "drums"
                if track_type == "drums"
                else "vocals"
                if track_type == "audio"
                else "bass"
                if "bass" in name.lower()
                else "instruments"
            )

            if track_type == "drums":
                kit = drum_kit or "synthpop_80s"
                inst = InstrumentConfig(engine="drums", preset_name=kit, drum_kit=kit)
                step_seq = _make_default_step_seq(16, self._project.genre)
            elif track_type == "audio":
                inst = InstrumentConfig(engine="audio", preset_name="Vocal Studio")
                step_seq = None
            elif track_type == "sf2":
                inst = InstrumentConfig(
                    engine="sf2",
                    preset_name=preset_name or f"SF2 Program {sf2_program}",
                    sf2_path="assets/soundfonts/AetherStudio_GM_Starter.sf2",
                    sf2_bank=0,
                    sf2_program=sf2_program,
                )
                step_seq = None
            else:
                p_name = preset_name if preset_name in SYNTH_PRESETS else "Synthpop Poly Saw"
                inst = InstrumentConfig(
                    engine="synth",
                    preset_name=p_name,
                    synth=SynthParams(**SYNTH_PRESETS[p_name]["params"]),
                )
                step_seq = None

            if track_type == "audio":
                # Disarm older audio tracks so recording goes straight onto the newly added vocal track
                for existing_t in self._project.tracks:
                    if existing_t.type == "audio":
                        existing_t.armed = False

            trk = Track(
                name=name,
                type=track_type,  # type: ignore[arg-type]
                bus=inferred_bus,  # type: ignore[arg-type]
                color=chosen_color,
                instrument=inst,
                step_sequencer=step_seq,
                armed=(track_type == "audio"),
            )
            self._project.tracks.append(trk)
            self._bump()
            return trk

    def delete_track(self, track_id: str) -> str:
        with self._lock:
            trk = self._find_track(track_id)
            self._snapshot()
            self._project.tracks = [t for t in self._project.tracks if t.id != trk.id]
            self._bump()
            if self._project.file_path:
                self.save_project()
            return trk.id

    def set_track_instrument(
        self,
        track_id: str,
        engine: Optional[str] = None,
        preset_name: Optional[str] = None,
        drum_kit: Optional[str] = None,
        sf2_path: Optional[str] = None,
        sf2_bank: Optional[int] = None,
        sf2_program: Optional[int] = None,
        sample_path: Optional[str] = None,
        sample_root_note: Optional[int] = None,
    ) -> Track:
        with self._lock:
            trk = self._find_track(track_id)
            self._snapshot()
            inst = trk.instrument
            if engine:
                inst.engine = engine  # type: ignore[assignment]
                if engine == "sf2":
                    trk.type = "sf2"
                elif engine == "drums":
                    trk.type = "drums"
                    if trk.step_sequencer is None:
                        trk.step_sequencer = _make_default_step_seq(16, self._project.genre)
                elif engine == "audio":
                    trk.type = "audio"
                elif engine in ("synth", "sampler"):
                    trk.type = "midi"

            if preset_name:
                inst.preset_name = preset_name
                if preset_name in SYNTH_PRESETS and inst.engine == "synth":
                    inst.synth = SynthParams(**SYNTH_PRESETS[preset_name]["params"])
            if drum_kit:
                inst.drum_kit = drum_kit
                if inst.engine == "drums":
                    inst.preset_name = drum_kit
            if sf2_path:
                inst.sf2_path = sf2_path
            if sf2_bank is not None:
                inst.sf2_bank = sf2_bank
            if sf2_program is not None:
                inst.sf2_program = sf2_program
            if sample_path:
                inst.sample_path = sample_path
                if engine is None:
                    inst.engine = "sampler"
            if sample_root_note is not None:
                inst.sample_root_note = sample_root_note

            self._bump()
            return trk

    def set_synth_params(self, track_id: str, params: Dict[str, Any]) -> Track:
        with self._lock:
            trk = self._find_track(track_id)
            self._snapshot()
            cur = trk.instrument.synth.model_dump()
            for k, v in params.items():
                if k in cur and v is not None:
                    cur[k] = v
            trk.instrument.synth = SynthParams(**cur)
            trk.instrument.engine = "synth"
            self._bump()
            return trk

    # --- MIDI & Pattern Mutations ---

    def _get_or_create_midi_clip(
        self, trk: Track, clip_id: Optional[str], start_beat: float, duration_beats: float
    ) -> Clip:
        if clip_id:
            for c in trk.clips:
                if c.id == clip_id:
                    return c
        # Reuse overlapping clip if starts match
        for c in trk.clips:
            if c.type == "midi" and abs(c.start_beat - start_beat) < 0.01:
                c.duration_beats = max(c.duration_beats, duration_beats)
                return c
        clip = Clip(
            name=f"{trk.name} Clip {len(trk.clips) + 1}",
            type="midi",
            start_beat=start_beat,
            duration_beats=max(4.0, duration_beats),
            notes=[],
        )
        trk.clips.append(clip)
        return clip

    def write_midi_notes(
        self,
        track_id: str,
        notes: List[Dict[str, Any]],
        clip_id: Optional[str] = None,
        clip_start_beat: float = 0.0,
        replace: bool = False,
    ) -> Clip:
        with self._lock:
            trk = self._find_track(track_id)
            self._snapshot()
            max_end = max(
                (float(n["start_beat"]) + float(n.get("duration_beat", 0.5)) for n in notes),
                default=4.0,
            )
            dur = max(4.0, float(int((max_end + 3.999) // 4) * 4))
            clip = self._get_or_create_midi_clip(trk, clip_id, clip_start_beat, dur)
            if replace:
                clip.notes = []
            for n in notes:
                clip.notes.append(
                    MidiNote(
                        id=n.get("id") or new_id("note"),
                        pitch=int(n["pitch"]),
                        start_beat=float(n["start_beat"]),
                        duration_beat=max(0.05, float(n.get("duration_beat", 0.5))),
                        velocity=int(n.get("velocity", 100)),
                        lyric=n.get("lyric"),
                    )
                )
            clip.duration_beats = max(
                clip.duration_beats,
                max((nt.start_beat + nt.duration_beat for nt in clip.notes), default=4.0),
            )
            self._bump()
            return clip

    def edit_midi_notes(
        self,
        track_id: str,
        clip_id: Optional[str],
        updates: List[Dict[str, Any]],
        delete_ids: Optional[List[str]] = None,
    ) -> Clip:
        with self._lock:
            trk = self._find_track(track_id)
            clip = next((c for c in trk.clips if (clip_id is None or c.id == clip_id) and c.type == "midi"), None)
            if clip is None:
                raise KeyError("MIDI clip not found on track")
            self._snapshot()
            del_set = set(delete_ids or [])
            if del_set:
                clip.notes = [n for n in clip.notes if n.id not in del_set]
            upd_map = {u["id"]: u for u in updates if "id" in u}
            for idx, n in enumerate(clip.notes):
                if n.id in upd_map:
                    d = n.model_dump()
                    for k, v in upd_map[n.id].items():
                        if k in d and v is not None:
                            d[k] = v
                    clip.notes[idx] = MidiNote(**d)
            self._bump()
            return clip

    def clear_midi_region(
        self, track_id: str, start_beat: float = 0.0, end_beat: Optional[float] = None
    ) -> Track:
        with self._lock:
            trk = self._find_track(track_id)
            self._snapshot()
            for clip in trk.clips:
                if clip.type != "midi":
                    continue
                if end_beat is None:
                    clip.notes = [
                        n for n in clip.notes if (clip.start_beat + n.start_beat) < start_beat
                    ]
                else:
                    clip.notes = [
                        n
                        for n in clip.notes
                        if not (start_beat <= (clip.start_beat + n.start_beat) < end_beat)
                    ]
            self._bump()
            return trk

    def generate_chord_progression(
        self,
        track_id: str,
        progression: Optional[List[str]] = None,
        genre: Optional[str] = None,
        octave: int = 4,
        bars_per_chord: float = 1.0,
        voicing: str = "block",
        velocity: int = 92,
        start_beat: float = 0.0,
        replace: bool = True,
    ) -> Clip:
        notes = build_chord_progression(
            key=self._project.transport.key,
            scale=self._project.transport.scale,
            progression=progression,
            genre=genre or self._project.genre,
            octave=octave,
            bars_per_chord=bars_per_chord,
            beats_per_bar=float(self._project.transport.time_signature_num),
            voicing=voicing,
            velocity=velocity,
        )
        return self.write_midi_notes(
            track_id, notes, clip_start_beat=start_beat, replace=replace
        )

    def humanize_midi(
        self,
        track_id: str,
        clip_id: Optional[str] = None,
        timing_jitter_beats: float = 0.03,
        velocity_jitter: int = 10,
    ) -> Track:
        with self._lock:
            trk = self._find_track(track_id)
            self._snapshot()
            for clip in trk.clips:
                if clip.type != "midi":
                    continue
                if clip_id and clip.id != clip_id:
                    continue
                dicts = [n.model_dump() for n in clip.notes]
                hum = humanize_note_dicts(dicts, timing_jitter_beats, velocity_jitter)
                clip.notes = [MidiNote(**d) for d in hum]
            self._bump()
            return trk

    def set_step_pattern(
        self,
        track_id: str,
        length: Optional[int] = None,
        swing: Optional[float] = None,
        lanes: Optional[Dict[str, Any]] = None,
    ) -> Track:
        with self._lock:
            trk = self._find_track(track_id)
            self._snapshot()
            if trk.step_sequencer is None:
                trk.step_sequencer = _make_default_step_seq(length or 16, self._project.genre)
            seq = trk.step_sequencer
            if length is not None and length in (16, 32, 64):
                seq.length = length
                for ln in seq.lanes:
                    while len(ln.steps) < length:
                        ln.steps.extend(ln.steps[: max(1, length - len(ln.steps))])
                        ln.velocities.extend(ln.velocities[: max(1, length - len(ln.velocities))])
                        ln.probabilities.extend(ln.probabilities[: max(1, length - len(ln.probabilities))])
                    ln.steps = ln.steps[:length]
                    ln.velocities = ln.velocities[:length]
                    ln.probabilities = ln.probabilities[:length]
            if swing is not None:
                seq.swing = max(0.0, min(0.75, float(swing)))
            if lanes:
                for key, spec in lanes.items():
                    target_lane = next(
                        (
                            ln
                            for ln in seq.lanes
                            if ln.sample_key.lower() == key.lower() or ln.name.lower() == key.lower()
                        ),
                        None,
                    )
                    if target_lane is None:
                        continue
                    if isinstance(spec, list):
                        # Accept either list of bools/0-1 of step length OR list of active step indices
                        if len(spec) == seq.length and all(isinstance(v, (bool, int)) and v in (0, 1, True, False) for v in spec):
                            target_lane.steps = [bool(v) for v in spec]
                        else:
                            new_steps = [False] * seq.length
                            for idx in spec:
                                if 0 <= int(idx) < seq.length:
                                    new_steps[int(idx)] = True
                            target_lane.steps = new_steps
                    elif isinstance(spec, dict):
                        if "steps" in spec:
                            raw_s = spec["steps"]
                            if len(raw_s) == seq.length:
                                target_lane.steps = [bool(v) for v in raw_s]
                            else:
                                ns = [False] * seq.length
                                for idx in raw_s:
                                    if 0 <= int(idx) < seq.length:
                                        ns[int(idx)] = True
                                target_lane.steps = ns
                        if "velocities" in spec and len(spec["velocities"]) == seq.length:
                            target_lane.velocities = [max(1, min(127, int(v))) for v in spec["velocities"]]
                        if "probabilities" in spec and len(spec["probabilities"]) == seq.length:
                            target_lane.probabilities = [max(0.0, min(1.0, float(v))) for v in spec["probabilities"]]
            self._bump()
            return trk

    # --- Mixer, FX, Automation ---

    def set_mixer_channel(self, track_id: str, updates: Dict[str, Any]) -> Track:
        with self._lock:
            trk = self._find_track(track_id)
            self._snapshot()
            for field in ("name", "volume", "pan", "mute", "solo", "armed", "send_reverb", "send_delay", "color", "bus"):
                if field in updates and updates[field] is not None:
                    setattr(trk, field, updates[field])
            self._bump()
            return trk

    def add_or_update_fx(
        self,
        track_id: str,
        fx_type: str,
        params: Optional[Dict[str, Any]] = None,
        enabled: bool = True,
        fx_id: Optional[str] = None,
        remove: bool = False,
    ) -> List[FXModule]:
        with self._lock:
            self._snapshot()
            target_list = (
                self._project.master_fx
                if track_id.lower() == "master"
                else self._find_track(track_id).fx
            )
            existing = None
            if fx_id:
                existing = next((m for m in target_list if m.id == fx_id), None)
            if existing is None and not remove:
                existing = next((m for m in target_list if m.type == fx_type), None)

            if remove:
                if existing:
                    target_list[:] = [m for m in target_list if m.id != existing.id]
                else:
                    target_list[:] = [m for m in target_list if m.type != fx_type]
            elif existing:
                existing.enabled = enabled
                if params:
                    existing.params.update(params)
            else:
                merged = dict(DEFAULT_FX_PARAMS.get(fx_type, {}))
                if params:
                    merged.update(params)
                target_list.append(
                    FXModule(type=fx_type, enabled=enabled, params=merged)  # type: ignore[arg-type]
                )
            self._bump()
            return target_list

    def set_automation_curve(
        self,
        track_id: str,
        target: str,
        points: List[Dict[str, float]],
        enabled: bool = True,
    ) -> Track:
        with self._lock:
            trk = self._find_track(track_id)
            self._snapshot()
            lane = next((l for l in trk.automation if l.target == target), None)
            pts = sorted(
                [AutomationPoint(beat=float(p["beat"]), value=float(p["value"])) for p in points],
                key=lambda x: x.beat,
            )
            if lane is None:
                trk.automation.append(
                    AutomationLane(target=target, enabled=enabled, points=pts)  # type: ignore[arg-type]
                )
            else:
                lane.enabled = enabled
                lane.points = pts
            self._bump()
            return trk

    # --- Audio Clips, Vocals, Auto-Tune, Voice Changer, Vocaloid ---

    def import_audio_clip(
        self,
        track_id: str,
        source_path: str,
        start_beat: float = 0.0,
        clip_name: Optional[str] = None,
    ) -> Clip:
        with self._lock:
            trk = self._find_track(track_id)
            src = Path(source_path)
            if not src.is_absolute():
                src = WORKSPACE_ROOT / src
            if not src.exists():
                raise FileNotFoundError(f"Audio file not found: {src}")

            pdir = self.project_dir()
            audio_dir = pdir / "audio"
            audio_dir.mkdir(parents=True, exist_ok=True)
            clip_id = new_id("clip")
            raw_dest = audio_dir / f"{clip_id}_raw.wav"

            # Convert/copy non-destructively to project 24-bit WAV raw archive
            loaded_direct = False
            if src.suffix.lower() in (".wav", ".flac", ".ogg"):
                try:
                    data, sr = sf.read(str(src), dtype="float32", always_2d=True)
                    sf.write(str(raw_dest), data, sr, subtype="PCM_24")
                    loaded_direct = True
                except Exception:
                    loaded_direct = False

            if not loaded_direct:
                # Decode mp3/m4a/aac/webm/opus or unusual wav via FFmpeg
                ffmpeg = shutil.which("ffmpeg")
                if not ffmpeg:
                    raise RuntimeError("FFmpeg required to import this audio format.")
                import subprocess

                subprocess.run(
                    [ffmpeg, "-y", "-i", str(src), "-ar", str(SAMPLE_RATE), "-ac", "2", "-c:a", "pcm_s24le", str(raw_dest)],
                    capture_output=True,
                    check=True,
                )
                data, sr = sf.read(str(raw_dest), dtype="float32", always_2d=True)

            dur_s = len(data) / float(sr)
            dur_beats = max(0.5, dur_s * (self._project.transport.bpm / 60.0))
            peaks = compute_waveform_peaks(data, 240)

            self._snapshot()
            clip = Clip(
                id=clip_id,
                name=clip_name or src.stem,
                type="audio",
                start_beat=start_beat,
                duration_beats=round(dur_beats, 3),
                raw_audio_path=str(raw_dest),
                processed_audio_path=None,
                use_processed=False,
                waveform_peaks=peaks,
            )
            trk.clips.append(clip)
            # Extend timeline bars automatically if dropped audio exceeds current length
            end_bars = int((start_beat + dur_beats) // max(1, self._project.transport.time_signature_num)) + 2
            if end_bars > self._project.transport.song_length_bars:
                self._project.transport.song_length_bars = min(256, end_bars)
            self._bump()
            return clip

    def _find_audio_clip(self, trk: Track, clip_id: Optional[str]) -> Clip:
        if clip_id:
            for c in trk.clips:
                if c.id == clip_id:
                    return c
        for c in reversed(trk.clips):
            if c.type == "audio" and c.raw_audio_path:
                return c
        raise KeyError(f"No audio clip found on track {trk.name}")

    def reprocess_vocal_clip(
        self,
        track_id: str,
        clip_id: Optional[str] = None,
        autotune_updates: Optional[Dict[str, Any]] = None,
        voice_changer_updates: Optional[Dict[str, Any]] = None,
        vocal_chain_updates: Optional[Dict[str, Any]] = None,
        apply_to_all: bool = False,
    ) -> Clip:
        with self._lock:
            trk = self._find_track(track_id)
            primary_clip = self._find_audio_clip(trk, clip_id)
            if not primary_clip.raw_audio_path or not Path(primary_clip.raw_audio_path).exists():
                raise FileNotFoundError("Raw vocal audio file missing on disk.")

            targets: List[Clip] = [primary_clip]
            if apply_to_all:
                targets = [
                    c
                    for t in self._project.tracks
                    for c in t.clips
                    if c.type == "audio" and c.raw_audio_path and Path(c.raw_audio_path).exists()
                ]
                if primary_clip not in targets:
                    targets.insert(0, primary_clip)

            self._snapshot()
            for clip in targets:
                if autotune_updates:
                    at = clip.autotune.model_dump()
                    for k, v in autotune_updates.items():
                        if k in at and v is not None:
                            at[k] = v
                    clip.autotune = AutoTuneConfig(**at)
                if voice_changer_updates:
                    vc = clip.voice_changer.model_dump()
                    for k, v in voice_changer_updates.items():
                        if k in vc and v is not None:
                            vc[k] = v
                    clip.voice_changer = VoiceChangerConfig(**vc)
                if vocal_chain_updates:
                    vch = clip.vocal_chain.model_dump()
                    if "preset_name" in vocal_chain_updates and vocal_chain_updates["preset_name"] in VOCAL_CHAIN_PRESETS:
                        vch.update(VOCAL_CHAIN_PRESETS[vocal_chain_updates["preset_name"]])
                    for k, v in vocal_chain_updates.items():
                        if k in vch and v is not None:
                            vch[k] = v
                    clip.vocal_chain = VocalChainConfig(**vch)

                proc_path = Path(clip.raw_audio_path).with_name(f"{clip.id}_processed.wav")  # type: ignore[arg-type]
                out_path, curve, peaks, dur_s = process_vocal_clip_file(
                    raw_path=Path(clip.raw_audio_path),  # type: ignore[arg-type]
                    processed_path=proc_path,
                    autotune=clip.autotune,
                    voice_changer=clip.voice_changer,
                    vocal_chain=clip.vocal_chain,
                    project_key=self._project.transport.key,
                    project_scale=self._project.transport.scale,
                    bpm=self._project.transport.bpm,
                )
                clip.processed_audio_path = str(out_path)
                clip.use_processed = True
                clip.pitch_curve = curve
                clip.waveform_peaks = peaks
                clip.duration_beats = max(
                    clip.duration_beats,
                    round(dur_s * (self._project.transport.bpm / 60.0), 3),
                )
            self._bump()
            return primary_clip

    def create_vocaloid_line(
        self,
        track_id: str,
        lyrics: str,
        notes: List[Dict[str, Any]],
        backend: str = "diffsinger_onnx",
        start_beat: float = 0.0,
        vibrato_rate_hz: float = 5.4,
        vibrato_depth_cents: float = 20.0,
        breathiness: float = 0.14,
        formant_shift_st: float = 0.0,
        brightness: float = 0.68,
        clip_name: Optional[str] = None,
        language: str = "auto",
    ) -> Clip:
        with self._lock:
            trk = self._find_track(track_id)
            words = [w.strip() for w in lyrics.replace("\n", " ").split() if w.strip()]
            events: List[SingingNoteEvent] = []
            for idx, n in enumerate(notes):
                lyr = n.get("lyric") or (words[idx % len(words)] if words else "la")
                events.append(
                    SingingNoteEvent(
                        pitch=int(n["pitch"]),
                        start_beat=float(n["start_beat"]),
                        duration_beat=max(0.1, float(n.get("duration_beat", 1.0))),
                        lyric=str(lyr),
                        velocity=int(n.get("velocity", 105)),
                    )
                )

            vb = get_voice_backend(backend)
            opts = VoiceSynthesisOptions(
                bpm=self._project.transport.bpm,
                vibrato_rate_hz=vibrato_rate_hz,
                vibrato_depth_cents=vibrato_depth_cents,
                breathiness=breathiness,
                formant_shift_st=formant_shift_st,
                brightness=brightness,
                language=language or "auto",
            )
            audio = vb.synthesize_singing(events, opts, sample_rate=SAMPLE_RATE)

            pdir = self.project_dir()
            audio_dir = pdir / "audio"
            audio_dir.mkdir(parents=True, exist_ok=True)
            clip_id = new_id("voc")
            raw_path = audio_dir / f"{clip_id}_raw.wav"
            sf.write(str(raw_path), audio, SAMPLE_RATE, subtype="PCM_24")

            dur_s = len(audio) / float(SAMPLE_RATE)
            dur_beats = max(1.0, round(dur_s * (self._project.transport.bpm / 60.0), 3))
            peaks = compute_waveform_peaks(audio, 240)

            self._snapshot()
            clip = Clip(
                id=clip_id,
                name=clip_name or f"Vocaloid: {lyrics[:24]}",
                type="audio",
                start_beat=start_beat,
                duration_beats=dur_beats,
                notes=[
                    MidiNote(
                        pitch=e.pitch,
                        start_beat=e.start_beat,
                        duration_beat=e.duration_beat,
                        velocity=e.velocity,
                        lyric=e.lyric,
                    )
                    for e in events
                ],
                raw_audio_path=str(raw_path),
                processed_audio_path=str(raw_path),
                use_processed=False,
                waveform_peaks=peaks,
                vocaloid_lyrics=lyrics,
                vocaloid_backend=vb.backend_id,
            )
            trk.clips.append(clip)
            self._bump()
            return clip

    def create_vocaloid_batch(
        self,
        items: List[Dict[str, Any]],
        clear_tracks: bool = False,
    ) -> Dict[str, Any]:
        """
        Synthesize multiple Vocaloid / DiffSinger clips in a single atomic, warm-server batch.
        Takes one Undo snapshot, runs automatic silence/clipping/NaN sanity checks on each clip,
        and reuses cached DiffSinger phrases automatically with zero quality loss.
        """
        with self._lock:
            if not items:
                return {"clips": [], "warnings": [], "cache_hits": 0, "cache_misses": 0}

            # Validate all target tracks before mutating state
            resolved_tracks = []
            for item in items:
                trk = self._find_track(str(item["track_id"]))
                resolved_tracks.append(trk)

            self._snapshot()
            if clear_tracks:
                cleared = set()
                for trk in resolved_tracks:
                    if trk.id not in cleared:
                        trk.clips = []
                        cleared.add(trk.id)

            pdir = self.project_dir()
            audio_dir = pdir / "audio"
            audio_dir.mkdir(parents=True, exist_ok=True)

            created_summaries: List[Dict[str, Any]] = []
            warnings: List[str] = []
            hits_before = 0
            misses_before = 0
            last_vb = None

            for idx_item, (trk, item) in enumerate(zip(resolved_tracks, items)):
                lyrics = str(item.get("lyrics", ""))
                notes = list(item.get("notes") or [])
                backend = str(item.get("backend", "diffsinger_onnx"))
                start_beat = float(item.get("start_beat", 0.0))
                vibrato_rate_hz = float(item.get("vibrato_rate_hz", 5.4))
                vibrato_depth_cents = float(item.get("vibrato_depth_cents", 20.0))
                breathiness = float(item.get("breathiness", 0.14))
                formant_shift_st = float(item.get("formant_shift_st", 0.0))
                brightness = float(item.get("brightness", 0.68))
                clip_name = item.get("clip_name")
                language = str(item.get("language", "auto") or "auto")
                replace_clip_name = bool(item.get("replace_clip_name", False))

                words = [w.strip() for w in lyrics.replace("\n", " ").split() if w.strip()]
                events: List[SingingNoteEvent] = []
                for idx, n in enumerate(notes):
                    lyr = n.get("lyric") or (words[idx % len(words)] if words else "la")
                    events.append(
                        SingingNoteEvent(
                            pitch=int(n["pitch"]),
                            start_beat=float(n["start_beat"]),
                            duration_beat=max(0.1, float(n.get("duration_beat", 1.0))),
                            lyric=str(lyr),
                            velocity=int(n.get("velocity", 105)),
                        )
                    )

                vb = get_voice_backend(backend)
                if idx_item == 0:
                    hits_before = int(getattr(vb, "cache_hits", 0))
                    misses_before = int(getattr(vb, "cache_misses", 0))
                last_vb = vb

                opts = VoiceSynthesisOptions(
                    bpm=self._project.transport.bpm,
                    vibrato_rate_hz=vibrato_rate_hz,
                    vibrato_depth_cents=vibrato_depth_cents,
                    breathiness=breathiness,
                    formant_shift_st=formant_shift_st,
                    brightness=brightness,
                    language=language,
                )
                audio = vb.synthesize_singing(events, opts, sample_rate=SAMPLE_RATE)

                # Automatic safety & audio sanity verification
                is_finite = bool(np.all(np.isfinite(audio)))
                if not is_finite:
                    audio = np.nan_to_num(audio, nan=0.0, posinf=0.0, neginf=0.0).astype(np.float32)
                    warnings.append(f"Clip {idx_item} ({clip_name or lyrics[:20]}): non-finite samples sanitized")

                rms = float(np.sqrt(np.mean(audio.astype(np.float64) ** 2))) if len(audio) > 0 else 0.0
                peak = float(np.max(np.abs(audio))) if len(audio) > 0 else 0.0
                rms_db = round(20.0 * math.log10(max(rms, 1e-9)), 2)
                peak_db = round(20.0 * math.log10(max(peak, 1e-9)), 2)

                cname = clip_name or f"Vocaloid: {lyrics[:24]}"
                if rms_db < -60.0:
                    warnings.append(f"Clip '{cname}' on track '{trk.name}' is near-silent ({rms_db} dBFS)")
                if peak >= 0.995:
                    warnings.append(f"Clip '{cname}' on track '{trk.name}' approaches clipping ({peak_db} dBFS)")

                clip_id = new_id("voc")
                raw_path = audio_dir / f"{clip_id}_raw.wav"
                sf.write(str(raw_path), audio, SAMPLE_RATE, subtype="PCM_24")

                dur_s = len(audio) / float(SAMPLE_RATE)
                dur_beats = max(1.0, round(dur_s * (self._project.transport.bpm / 60.0), 3))
                peaks = compute_waveform_peaks(audio, 240)

                clip = Clip(
                    id=clip_id,
                    name=cname,
                    type="audio",
                    start_beat=start_beat,
                    duration_beats=dur_beats,
                    notes=[
                        MidiNote(
                            pitch=e.pitch,
                            start_beat=e.start_beat,
                            duration_beat=e.duration_beat,
                            velocity=e.velocity,
                            lyric=e.lyric,
                        )
                        for e in events
                    ],
                    raw_audio_path=str(raw_path),
                    processed_audio_path=str(raw_path),
                    use_processed=False,
                    waveform_peaks=peaks,
                    vocaloid_lyrics=lyrics,
                    vocaloid_backend=vb.backend_id,
                )
                if replace_clip_name:
                    trk.clips = [c for c in trk.clips if c.name != cname]
                trk.clips.append(clip)
                created_summaries.append(
                    {
                        "track_id": trk.id,
                        "track_name": trk.name,
                        "clip_id": clip.id,
                        "name": clip.name,
                        "start_beat": clip.start_beat,
                        "duration_beats": clip.duration_beats,
                        "duration_s": round(dur_s, 3),
                        "raw_audio_path": str(raw_path),
                        "backend": vb.backend_id,
                        "rms_db": rms_db,
                        "peak_db": peak_db,
                        "sanity_ok": is_finite and rms_db >= -60.0 and peak < 0.995,
                    }
                )

            self._bump()
            hits_after = int(getattr(last_vb, "cache_hits", hits_before)) if last_vb is not None else 0
            misses_after = int(getattr(last_vb, "cache_misses", misses_before)) if last_vb is not None else 0
            meta = last_vb.metadata() if last_vb is not None else {}
            return {
                "clips": created_summaries,
                "warnings": warnings,
                "count": len(created_summaries),
                "cache_hits": max(0, hits_after - hits_before),
                "cache_misses": max(0, misses_after - misses_before),
                "active_provider": meta.get("active_provider", "unknown"),
            }

    def bounce_midi_clip_to_audio(self, track_id: str, clip_id: str) -> Tuple[Track, Clip]:
        """Render a MIDI clip through its track engine into an editable Audio Waveform stem."""
        from dsp.renderer import render_track_audio

        with self._lock:
            src_track = self._find_track(track_id)
            src_clip = next((c for c in src_track.clips if c.id == clip_id), None)
            if src_clip is None:
                raise KeyError(f"Clip not found: {clip_id}")

            bpm = float(self._project.transport.bpm)
            sec_per_beat = 60.0 / max(20.0, bpm)
            shifted = src_clip.model_copy(deep=True)
            shifted.start_beat = 0.0
            shifted.muted = False
            temp_track = src_track.model_copy(deep=True)
            temp_track.clips = [shifted]
            temp_track.volume = 1.0
            temp_track.pan = 0.0
            temp_track.mute = False

            dur_beats = max(1.0, float(src_clip.duration_beats))
            total_samples = max(SAMPLE_RATE // 4, int(round((dur_beats * sec_per_beat + 0.35) * SAMPLE_RATE)))
            audio, _, _ = render_track_audio(temp_track, bpm, total_samples, dur_beats, SAMPLE_RATE)

            pdir = self.project_dir()
            audio_dir = pdir / "audio"
            audio_dir.mkdir(parents=True, exist_ok=True)
            new_cid = new_id("stem")
            raw_path = audio_dir / f"{new_cid}_raw.wav"
            sf.write(str(raw_path), audio, SAMPLE_RATE, subtype="PCM_24")
            peaks = compute_waveform_peaks(audio, 240)

            self._snapshot()
            src_clip.muted = True
            audio_track = Track(
                name=f"{src_track.name} (Audio)",
                type="audio",
                bus=src_track.bus,
                color=src_track.color,
                volume=src_track.volume,
                pan=src_track.pan,
                instrument=InstrumentConfig(engine="audio", preset_name="Bounced Stem"),
                clips=[
                    Clip(
                        id=new_cid,
                        name=f"{src_clip.name} (Waveform)",
                        type="audio",
                        start_beat=src_clip.start_beat,
                        duration_beats=round(len(audio) / float(SAMPLE_RATE) / sec_per_beat, 3),
                        raw_audio_path=str(raw_path),
                        processed_audio_path=None,
                        use_processed=False,
                        waveform_peaks=peaks,
                        color=src_clip.color or src_track.color,
                    )
                ],
            )
            src_idx = next((i for i, t in enumerate(self._project.tracks) if t.id == src_track.id), len(self._project.tracks) - 1)
            self._project.tracks.insert(src_idx + 1, audio_track)
            self._bump()
            return audio_track, audio_track.clips[0]
