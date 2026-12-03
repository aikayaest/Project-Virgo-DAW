from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Dict, List

import numpy as np


@dataclass
class SingingNoteEvent:
    pitch: int
    start_beat: float
    duration_beat: float
    lyric: str
    velocity: int = 100


@dataclass
class VoiceSynthesisOptions:
    bpm: float = 120.0
    vibrato_rate_hz: float = 5.4
    vibrato_depth_cents: float = 28.0
    breathiness: float = 0.14
    formant_shift_st: float = 0.0
    brightness: float = 0.65
    voice_name: str = ""
    language: str = "auto"
    lead_breath: bool = True


class BaseVoiceBackend(ABC):
    """
    Pluggable voice synthesis / conversion interface.
    Heavy local neural models (RVC, DiffSinger, Piper, Bark, Stable Audio) implement
    this exact protocol so they drop into Aether DAW with zero UI or MCP changes.
    """

    backend_id: str = "base"
    display_name: str = "Base Voice Backend"
    kind: str = "singing"  # singing | tts | voice_conversion

    @abstractmethod
    def is_available(self) -> bool:
        raise NotImplementedError

    @abstractmethod
    def synthesize_singing(
        self,
        events: List[SingingNoteEvent],
        options: VoiceSynthesisOptions,
        sample_rate: int = 44100,
    ) -> np.ndarray:
        """Return stereo float32 audio (N, 2) aligned to the MIDI timeline starting at beat 0."""
        raise NotImplementedError

    def metadata(self) -> Dict[str, object]:
        return {
            "id": self.backend_id,
            "name": self.display_name,
            "kind": self.kind,
            "available": self.is_available(),
        }
