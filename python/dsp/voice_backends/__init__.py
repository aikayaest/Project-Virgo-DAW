from __future__ import annotations

from typing import Dict, List

from dsp.voice_backends.base import BaseVoiceBackend, SingingNoteEvent, VoiceSynthesisOptions
from dsp.voice_backends.diffsinger_onnx import DiffSingerONNXBackend
from dsp.voice_backends.formant_synth import FormantSynthBackend
from dsp.voice_backends.neural_adapters import NEURAL_ADAPTERS
from dsp.voice_backends.sapi_melody import HybridVocaloidBackend, SAPIMelodyBackend

_DIFFSINGER = DiffSingerONNXBackend()

_BACKENDS: Dict[str, BaseVoiceBackend] = {
    "diffsinger_onnx": _DIFFSINGER,
    "hybrid_vocaloid": HybridVocaloidBackend(),
    "sapi_melody": SAPIMelodyBackend(),
    "formant_synth": FormantSynthBackend(),
    **{a.backend_id: a for a in NEURAL_ADAPTERS if a.backend_id != "diffsinger_neural"},
    "diffsinger_neural": _DIFFSINGER,
}


def get_voice_backend(backend_id: str = "diffsinger_onnx") -> BaseVoiceBackend:
    b = _BACKENDS.get(backend_id)
    if b and b.is_available():
        return b
    if _DIFFSINGER.is_available():
        return _DIFFSINGER
    return _BACKENDS["hybrid_vocaloid"]


def list_voice_backends() -> List[Dict[str, object]]:
    seen = set()
    out: List[Dict[str, object]] = []
    for b in _BACKENDS.values():
        if b.backend_id in seen:
            continue
        seen.add(b.backend_id)
        out.append(b.metadata())
    return out


__all__ = [
    "BaseVoiceBackend",
    "SingingNoteEvent",
    "VoiceSynthesisOptions",
    "get_voice_backend",
    "list_voice_backends",
]
