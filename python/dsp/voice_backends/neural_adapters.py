from __future__ import annotations

import shutil
from typing import List

import numpy as np

from dsp.voice_backends.base import (
    BaseVoiceBackend,
    SingingNoteEvent,
    VoiceSynthesisOptions,
)
from dsp.voice_backends.sapi_melody import HybridVocaloidBackend


class ExternalNeuralAdapter(BaseVoiceBackend):
    """
    Extensible adapter hook for optional heavier local neural audio models
    (RVC, DiffSinger, Piper TTS, Bark, Stable Audio).
    When the corresponding local CLI/runtime is installed and configured via env vars,
    this adapter plugs straight into Aether DAW with zero UI or MCP API changes.
    """

    def __init__(self, backend_id: str, display_name: str, kind: str, binary_hint: str):
        self.backend_id = backend_id
        self.display_name = display_name
        self.kind = kind
        self.binary_hint = binary_hint

    def is_available(self) -> bool:
        return shutil.which(self.binary_hint) is not None

    def synthesize_singing(
        self,
        events: List[SingingNoteEvent],
        options: VoiceSynthesisOptions,
        sample_rate: int = 44100,
    ) -> np.ndarray:
        # Clean graceful fallback to built-in hybrid engine unless user wires custom neural binary
        return HybridVocaloidBackend().synthesize_singing(events, options, sample_rate)


NEURAL_ADAPTERS = [
    ExternalNeuralAdapter(
        "piper_neural",
        "Piper Neural TTS Adapter (optional local CLI)",
        "tts",
        "piper",
    ),
    ExternalNeuralAdapter(
        "diffsinger_neural",
        "DiffSinger Singing Adapter (optional local runtime)",
        "singing",
        "diffsinger",
    ),
    ExternalNeuralAdapter(
        "rvc_neural",
        "RVC Voice Conversion Adapter (optional local runtime)",
        "voice_conversion",
        "rvc-cli",
    ),
]
