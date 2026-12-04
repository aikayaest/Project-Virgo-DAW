from __future__ import annotations

import hashlib
import json
import math
import os
import re
import sys
import threading
import time
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

import numpy as np
from scipy import signal

from dsp.fx_engine import fx_reverb
from dsp.voice_backends.base import (
    BaseVoiceBackend,
    SingingNoteEvent,
    VoiceSynthesisOptions,
)

try:
    import onnxruntime as ort  # type: ignore

    HAS_ORT = True
except Exception:
    ort = None  # type: ignore
    HAS_ORT = False

try:
    import yaml  # type: ignore

    HAS_YAML = True
except Exception:
    yaml = None  # type: ignore
    HAS_YAML = False

try:
    import cmudict  # type: ignore

    _CMU_DICT = cmudict.dict()
except Exception:
    _CMU_DICT = {}

try:
    import pykakasi  # type: ignore

    _KAKASI = pykakasi.kakasi()
except Exception:
    _KAKASI = None


# ---------------------------------------------------------------------------
# Voicebank discovery
# ---------------------------------------------------------------------------

def _default_voicebank_dir() -> Path:
    env_dir = os.environ.get("VIRGO_DIFFSINGER_VOICEBANK", "").strip()
    if env_dir:
        p = Path(env_dir)
        if (p / "dsconfig.yaml").exists():
            return p
    # Relative to python/dsp/voice_backends/diffsinger_onnx.py -> Virgo DAW root
    repo_root = Path(__file__).resolve().parents[3]
    candidates = [
        repo_root / "assets" / "voicebanks" / "Chiaki",
        repo_root / "assets" / "voicebanks" / "Chiaki" / "Chiaki",
    ]
    for c in candidates:
        if (c / "dsconfig.yaml").exists():
            return c
    return candidates[0]


# ---------------------------------------------------------------------------
# Language detection & EN / JA / TR phonemizers for CHiAKi (multilingual)
# ---------------------------------------------------------------------------

_EN_VOWELS = {
    "en/aa", "en/ae", "en/ah", "en/ao", "en/aw", "en/ax", "en/ay",
    "en/eh", "en/er", "en/ey", "en/ih", "en/iy", "en/ow", "en/oy",
    "en/uh", "en/uw",
}
_JA_VOWELS = {"ja/a", "ja/i", "ja/u", "ja/e", "ja/o", "ja/N"}
_TR_VOWELS = {"es/a", "es/e", "es/i", "es/o", "es/u", "de/oe", "de/ue", "ja/u", "ru/y"}

_ALL_VOWEL_SUFFIXES = {
    "a", "e", "i", "o", "u", "N", "aa", "ae", "ah", "ao", "aw", "ax", "ay",
    "eh", "er", "ey", "ih", "iy", "ow", "oy", "uh", "uw", "oe", "oeh", "ue",
    "ueh", "au", "ei", "eu", "ex", "oh", "A", "E", "Y", "M", "AP", "SP",
}


def is_vowel_phoneme(ph: str, exact_vowels: Optional[set] = None) -> bool:
    if ph in ("SP", "AP"):
        return True
    if exact_vowels is not None:
        return ph in exact_vowels
    if ph in _EN_VOWELS or ph in _JA_VOWELS or ph in _TR_VOWELS:
        return True
    # Explicitly exclude glide consonants like en/y, ja/y, es/y, fr/y (only ru/y is vowel /ɨ/)
    if ph.endswith("/y"):
        return ph == "ru/y"
    base = ph.split("/", 1)[-1]
    return base in _ALL_VOWEL_SUFFIXES


def phoneme_lang_key(ph: str) -> str:
    if "/" in ph:
        return ph.split("/", 1)[0]
    return ""


def detect_language(text: str) -> str:
    """Auto-detect Japanese (kana/kanji), Turkish (special chars/diacritics), or English."""
    if not text:
        return "en"
    # Kana or CJK Unified Ideographs
    if re.search(r"[\u3040-\u30ff\u4e00-\u9fff]", text):
        return "ja"
    # Turkish distinctive letters
    if re.search(r"[çğıİöşüÇĞÖŞÜ]", text):
        return "tr"
    return "en"


# CMUdict ARPABET -> CHiAKi en/* phoneme map
_ARPABET_TO_CHIAKI: Dict[str, str] = {
    "AA": "en/aa", "AE": "en/ae", "AH": "en/ah", "AO": "en/ao",
    "AW": "en/aw", "AX": "en/ax", "AY": "en/ay", "EH": "en/eh",
    "ER": "en/er", "EY": "en/ey", "IH": "en/ih", "IY": "en/iy",
    "OW": "en/ow", "OY": "en/oy", "UH": "en/uh", "UW": "en/uw",
    "B": "en/b", "CH": "en/ch", "D": "en/d", "DH": "en/dh",
    "F": "en/f", "G": "en/g", "HH": "hh", "JH": "en/jh",
    "K": "en/k", "L": "en/l", "M": "en/m", "N": "en/n",
    "NG": "en/ng", "P": "en/p", "R": "en/r", "S": "en/s",
    "SH": "en/sh", "T": "en/t", "TH": "en/th", "V": "en/v",
    "W": "en/w", "Y": "en/y", "Z": "en/z", "ZH": "en/zh",
}


def _english_fallback_g2p(word: str) -> List[str]:
    """Rule-based English fallback G2P when a word isn't in CMUdict."""
    w = re.sub(r"[^a-z]", "", word.lower())
    if not w:
        return ["en/aa"]
    out: List[str] = []
    i = 0
    n = len(w)
    digraphs = {
        "sh": "en/sh", "ch": "en/ch", "th": "en/th", "ph": "en/f",
        "wh": "en/w", "ng": "en/ng", "ck": "en/k", "qu": "en/k",
        "ee": "en/iy", "ea": "en/iy", "oo": "en/uw", "ou": "en/aw",
        "ow": "en/ow", "ai": "en/ey", "ay": "en/ey", "ey": "en/ey",
        "oi": "en/oy", "oy": "en/oy", "ie": "en/iy", "igh": "en/ay",
        "ar": "en/aa", "er": "en/er", "ir": "en/er", "ur": "en/er",
        "or": "en/ao", "au": "en/ao", "aw": "en/ao",
    }
    singles = {
        "a": "en/ae", "e": "en/eh", "i": "en/ih", "o": "en/aa", "u": "en/ah",
        "y": "en/iy", "b": "en/b", "c": "en/k", "d": "en/d", "f": "en/f",
        "g": "en/g", "h": "hh", "j": "en/jh", "k": "en/k", "l": "en/l",
        "m": "en/m", "n": "en/n", "p": "en/p", "q": "en/k", "r": "en/r",
        "s": "en/s", "t": "en/t", "v": "en/v", "w": "en/w", "x": "en/s",
        "z": "en/z",
    }
    while i < n:
        if i + 3 <= n and w[i : i + 3] in digraphs:
            out.append(digraphs[w[i : i + 3]])
            i += 3
        elif i + 2 <= n and w[i : i + 2] in digraphs:
            dg = w[i : i + 2]
            out.append(digraphs[dg])
            if dg == "qu":
                out.append("en/w")
            elif dg == "ar":
                out.append("en/r")
            elif dg == "or":
                out.append("en/r")
            i += 2
        else:
            ch = w[i]
            # Silent trailing 'e' after consonant when another vowel exists
            if ch == "e" and i == n - 1 and any(is_vowel_phoneme(p) for p in out):
                i += 1
                continue
            out.append(singles.get(ch, "en/ah"))
            i += 1
    if not any(is_vowel_phoneme(p) for p in out):
        out.append("en/ah")
    return out


def phonemize_english_word(word: str) -> List[str]:
    clean = re.sub(r"[^a-zA-Z']", "", word).lower().strip("'")
    if not clean:
        return ["SP"]
    # Try exact CMUdict lookup
    entries = _CMU_DICT.get(clean)
    if not entries and "'" in clean:
        entries = _CMU_DICT.get(clean.replace("'", ""))
    if entries:
        raw_phones = entries[0]
        mapped: List[str] = []
        for p in raw_phones:
            base = re.sub(r"[0-9]", "", p)
            # Unstressed AH0 -> schwa en/ax for natural English singing
            if p == "AH0":
                mapped.append("en/ax")
            elif base in _ARPABET_TO_CHIAKI:
                mapped.append(_ARPABET_TO_CHIAKI[base])
        if mapped:
            return mapped
    return _english_fallback_g2p(clean)


# Japanese Hiragana -> CHiAKi ja/* phonemes
_HIRA_TABLE: Dict[str, List[str]] = {
    "あ": ["ja/a"], "い": ["ja/i"], "う": ["ja/u"], "え": ["ja/e"], "お": ["ja/o"], "を": ["ja/o"], "ん": ["ja/N"],
    "か": ["ja/k", "ja/a"], "き": ["ja/k", "ja/i"], "く": ["ja/k", "ja/u"], "け": ["ja/k", "ja/e"], "こ": ["ja/k", "ja/o"],
    "が": ["ja/g", "ja/a"], "ぎ": ["ja/g", "ja/i"], "ぐ": ["ja/g", "ja/u"], "げ": ["ja/g", "ja/e"], "ご": ["ja/g", "ja/o"],
    "さ": ["ja/s", "ja/a"], "し": ["ja/sh", "ja/i"], "す": ["ja/s", "ja/u"], "せ": ["ja/s", "ja/e"], "そ": ["ja/s", "ja/o"],
    "ざ": ["ja/z", "ja/a"], "じ": ["ja/j", "ja/i"], "ず": ["ja/z", "ja/u"], "ぜ": ["ja/z", "ja/e"], "ぞ": ["ja/z", "ja/o"],
    "た": ["ja/t", "ja/a"], "ち": ["ja/ch", "ja/i"], "つ": ["ja/ts", "ja/u"], "て": ["ja/t", "ja/e"], "と": ["ja/t", "ja/o"],
    "だ": ["ja/d", "ja/a"], "ぢ": ["ja/j", "ja/i"], "づ": ["ja/z", "ja/u"], "で": ["ja/d", "ja/e"], "ど": ["ja/d", "ja/o"],
    "な": ["ja/n", "ja/a"], "に": ["ja/n", "ja/i"], "ぬ": ["ja/n", "ja/u"], "ね": ["ja/n", "ja/e"], "の": ["ja/n", "ja/o"],
    "は": ["ja/h", "ja/a"], "ひ": ["ja/hy", "ja/i"], "ふ": ["ja/f", "ja/u"], "へ": ["ja/h", "ja/e"], "ほ": ["ja/h", "ja/o"],
    "ば": ["ja/b", "ja/a"], "び": ["ja/b", "ja/i"], "ぶ": ["ja/b", "ja/u"], "べ": ["ja/b", "ja/e"], "ぼ": ["ja/b", "ja/o"],
    "ぱ": ["ja/p", "ja/a"], "ぴ": ["ja/p", "ja/i"], "ぷ": ["ja/p", "ja/u"], "ぺ": ["ja/p", "ja/e"], "ぽ": ["ja/p", "ja/o"],
    "ま": ["ja/m", "ja/a"], "み": ["ja/m", "ja/i"], "む": ["ja/m", "ja/u"], "め": ["ja/m", "ja/e"], "も": ["ja/m", "ja/o"],
    "や": ["ja/y", "ja/a"], "ゆ": ["ja/y", "ja/u"], "よ": ["ja/y", "ja/o"],
    "ら": ["ja/r", "ja/a"], "り": ["ja/r", "ja/i"], "る": ["ja/r", "ja/u"], "れ": ["ja/r", "ja/e"], "ろ": ["ja/r", "ja/o"],
    "わ": ["ja/w", "ja/a"], "ゔ": ["ja/v", "ja/u"],
    "きゃ": ["ja/ky", "ja/a"], "きゅ": ["ja/ky", "ja/u"], "きょ": ["ja/ky", "ja/o"],
    "ぎゃ": ["ja/gy", "ja/a"], "ぎゅ": ["ja/gy", "ja/u"], "ぎょ": ["ja/gy", "ja/o"],
    "しゃ": ["ja/sh", "ja/a"], "しゅ": ["ja/sh", "ja/u"], "しぇ": ["ja/sh", "ja/e"], "しょ": ["ja/sh", "ja/o"],
    "じゃ": ["ja/j", "ja/a"], "じゅ": ["ja/j", "ja/u"], "じぇ": ["ja/j", "ja/e"], "じょ": ["ja/j", "ja/o"],
    "ちゃ": ["ja/ch", "ja/a"], "ちゅ": ["ja/ch", "ja/u"], "ちぇ": ["ja/ch", "ja/e"], "ちょ": ["ja/ch", "ja/o"],
    "にゃ": ["ja/ny", "ja/a"], "にゅ": ["ja/ny", "ja/u"], "にょ": ["ja/ny", "ja/o"],
    "ひゃ": ["ja/hy", "ja/a"], "ひゅ": ["ja/hy", "ja/u"], "ひょ": ["ja/hy", "ja/o"],
    "びゃ": ["ja/by", "ja/a"], "びゅ": ["ja/by", "ja/u"], "びょ": ["ja/by", "ja/o"],
    "ぴゃ": ["ja/py", "ja/a"], "ぴゅ": ["ja/py", "ja/u"], "ぴょ": ["ja/py", "ja/o"],
    "みゃ": ["ja/my", "ja/a"], "みゅ": ["ja/my", "ja/u"], "みょ": ["ja/my", "ja/o"],
    "りゃ": ["ja/r", "ja/y", "ja/a"], "りゅ": ["ja/r", "ja/y", "ja/u"], "りょ": ["ja/r", "ja/y", "ja/o"],
    "ふぁ": ["ja/f", "ja/a"], "ふぃ": ["ja/f", "ja/i"], "ふぇ": ["ja/f", "ja/e"], "ふぉ": ["ja/f", "ja/o"],
    "てぃ": ["ja/ty", "ja/i"], "でぃ": ["ja/dy", "ja/i"],
    "っ": ["cl"],
}

_ROMAJI_TABLE: Dict[str, List[str]] = {
    "kya": ["ja/ky", "ja/a"], "kyu": ["ja/ky", "ja/u"], "kyo": ["ja/ky", "ja/o"],
    "gya": ["ja/gy", "ja/a"], "gyu": ["ja/gy", "ja/u"], "gyo": ["ja/gy", "ja/o"],
    "sha": ["ja/sh", "ja/a"], "shi": ["ja/sh", "ja/i"], "shu": ["ja/sh", "ja/u"], "she": ["ja/sh", "ja/e"], "sho": ["ja/sh", "ja/o"],
    "cha": ["ja/ch", "ja/a"], "chi": ["ja/ch", "ja/i"], "chu": ["ja/ch", "ja/u"], "che": ["ja/ch", "ja/e"], "cho": ["ja/ch", "ja/o"],
    "tsu": ["ja/ts", "ja/u"],
    "nya": ["ja/ny", "ja/a"], "nyu": ["ja/ny", "ja/u"], "nyo": ["ja/ny", "ja/o"],
    "hya": ["ja/hy", "ja/a"], "hyu": ["ja/hy", "ja/u"], "hyo": ["ja/hy", "ja/o"],
    "bya": ["ja/by", "ja/a"], "byu": ["ja/by", "ja/u"], "byo": ["ja/by", "ja/o"],
    "pya": ["ja/py", "ja/a"], "pyu": ["ja/py", "ja/u"], "pyo": ["ja/py", "ja/o"],
    "mya": ["ja/my", "ja/a"], "myu": ["ja/my", "ja/u"], "myo": ["ja/my", "ja/o"],
    "rya": ["ja/r", "ja/y", "ja/a"], "ryu": ["ja/r", "ja/y", "ja/u"], "ryo": ["ja/r", "ja/y", "ja/o"],
    "ja": ["ja/j", "ja/a"], "ji": ["ja/j", "ja/i"], "ju": ["ja/j", "ja/u"], "je": ["ja/j", "ja/e"], "jo": ["ja/j", "ja/o"],
    "fa": ["ja/f", "ja/a"], "fi": ["ja/f", "ja/i"], "fu": ["ja/f", "ja/u"], "fe": ["ja/f", "ja/e"], "fo": ["ja/f", "ja/o"],
    "ka": ["ja/k", "ja/a"], "ki": ["ja/k", "ja/i"], "ku": ["ja/k", "ja/u"], "ke": ["ja/k", "ja/e"], "ko": ["ja/k", "ja/o"],
    "ga": ["ja/g", "ja/a"], "gi": ["ja/g", "ja/i"], "gu": ["ja/g", "ja/u"], "ge": ["ja/g", "ja/e"], "go": ["ja/g", "ja/o"],
    "sa": ["ja/s", "ja/a"], "si": ["ja/sh", "ja/i"], "su": ["ja/s", "ja/u"], "se": ["ja/s", "ja/e"], "so": ["ja/s", "ja/o"],
    "za": ["ja/z", "ja/a"], "zi": ["ja/j", "ja/i"], "zu": ["ja/z", "ja/u"], "ze": ["ja/z", "ja/e"], "zo": ["ja/z", "ja/o"],
    "ta": ["ja/t", "ja/a"], "ti": ["ja/ch", "ja/i"], "tu": ["ja/ts", "ja/u"], "te": ["ja/t", "ja/e"], "to": ["ja/t", "ja/o"],
    "da": ["ja/d", "ja/a"], "di": ["ja/dy", "ja/i"], "du": ["ja/z", "ja/u"], "de": ["ja/d", "ja/e"], "do": ["ja/d", "ja/o"],
    "na": ["ja/n", "ja/a"], "ni": ["ja/n", "ja/i"], "nu": ["ja/n", "ja/u"], "ne": ["ja/n", "ja/e"], "no": ["ja/n", "ja/o"],
    "ha": ["ja/h", "ja/a"], "hi": ["ja/hy", "ja/i"], "hu": ["ja/f", "ja/u"], "he": ["ja/h", "ja/e"], "ho": ["ja/h", "ja/o"],
    "ba": ["ja/b", "ja/a"], "bi": ["ja/b", "ja/i"], "bu": ["ja/b", "ja/u"], "be": ["ja/b", "ja/e"], "bo": ["ja/b", "ja/o"],
    "pa": ["ja/p", "ja/a"], "pi": ["ja/p", "ja/i"], "pu": ["ja/p", "ja/u"], "pe": ["ja/p", "ja/e"], "po": ["ja/p", "ja/o"],
    "ma": ["ja/m", "ja/a"], "mi": ["ja/m", "ja/i"], "mu": ["ja/m", "ja/u"], "me": ["ja/m", "ja/e"], "mo": ["ja/m", "ja/o"],
    "ya": ["ja/y", "ja/a"], "yu": ["ja/y", "ja/u"], "yo": ["ja/y", "ja/o"],
    "ra": ["ja/r", "ja/a"], "ri": ["ja/r", "ja/i"], "ru": ["ja/r", "ja/u"], "re": ["ja/r", "ja/e"], "ro": ["ja/r", "ja/o"],
    "la": ["ja/r", "ja/a"], "li": ["ja/r", "ja/i"], "lu": ["ja/r", "ja/u"], "le": ["ja/r", "ja/e"], "lo": ["ja/r", "ja/o"],
    "wa": ["ja/w", "ja/a"], "wo": ["ja/o"],
    "va": ["ja/v", "ja/a"], "vi": ["ja/v", "ja/i"], "vu": ["ja/v", "ja/u"], "ve": ["ja/v", "ja/e"], "vo": ["ja/v", "ja/o"],
    "a": ["ja/a"], "i": ["ja/i"], "u": ["ja/u"], "e": ["ja/e"], "o": ["ja/o"], "n": ["ja/N"],
}


def phonemize_japanese_word(word: str) -> List[str]:
    text = word.strip()
    if not text:
        return ["SP"]

    # Convert Kanji / Katakana -> Hiragana when Kana/Kanji is present
    if re.search(r"[\u3040-\u30ff\u4e00-\u9fff]", text):
        hira = text
        if _KAKASI is not None:
            try:
                hira = "".join(item["hira"] for item in _KAKASI.convert(text))
            except Exception:
                pass
        # Convert any remaining Katakana to Hiragana
        hira = "".join(
            chr(ord(c) - 0x60) if 0x30A1 <= ord(c) <= 0x30F6 else c
            for c in hira
        )
        out: List[str] = []
        i = 0
        while i < len(hira):
            if hira[i] == "ー" and out:
                # Prolongation mark: keep vowel sustained (no extra phoneme needed)
                i += 1
                continue
            if i + 2 <= len(hira) and hira[i : i + 2] in _HIRA_TABLE:
                out.extend(_HIRA_TABLE[hira[i : i + 2]])
                i += 2
            elif hira[i] in _HIRA_TABLE:
                out.extend(_HIRA_TABLE[hira[i]])
                i += 1
            else:
                i += 1
        return out or ["ja/a"]

    # Romaji input
    w = re.sub(r"[^a-z']", "", text.lower()).replace("'", "")
    out = []
    i = 0
    n = len(w)
    while i < n:
        # Geminate consonant (sokuon) e.g. 'kitte', 'motto'
        if i + 1 < n and w[i] == w[i + 1] and w[i] not in "aeioun":
            out.append("cl")
            i += 1
            continue
        if i + 3 <= n and w[i : i + 3] in _ROMAJI_TABLE:
            out.extend(_ROMAJI_TABLE[w[i : i + 3]])
            i += 3
        elif i + 2 <= n and w[i : i + 2] in _ROMAJI_TABLE:
            out.extend(_ROMAJI_TABLE[w[i : i + 2]])
            i += 2
        elif w[i] in _ROMAJI_TABLE:
            out.extend(_ROMAJI_TABLE[w[i]])
            i += 1
        else:
            i += 1
    return out or ["ja/a"]


# Turkish phonetic mapping onto CHiAKi's unified German (de/*) + ru/y phoneme set
# Using a single primary language family (de) avoids mid-word language-ID switching artifacts
# while covering Turkish ö (de/oe), ü (de/ue), ş (de/sh), ç (de/tsh), c (de/dsh), j (de/zh),
# tapped r (de/rr), y (de/j), and ı (ru/y = unrounded /ɨ/).
_TURKISH_CHAR_MAP: Dict[str, Optional[str]] = {
    "a": "de/a",
    "â": "de/a",
    "e": "de/e",
    "i": "de/i",
    "î": "de/i",
    "ı": "ru/y",    # unrounded high central/back /ɨ/~/ɯ/
    "o": "de/o",
    "ö": "de/oe",   # close-mid front rounded /ø/
    "u": "de/u",
    "û": "de/u",
    "ü": "de/ue",   # close front rounded /y/
    "b": "de/b",
    "c": "en/jh",   # voiced affricate /dʒ/
    "ç": "en/ch",   # voiceless affricate /tʃ/
    "d": "de/d",
    "f": "de/f",
    "g": "de/g",
    "ğ": None,      # yumuşak g: smoothly lengthens preceding vowel
    "h": "de/h",
    "j": "de/zh",   # /ʒ/
    "k": "de/k",
    "l": "de/l",
    "m": "de/m",
    "n": "de/n",
    "p": "de/p",
    "r": "ja/r",    # clean singing alveolar tap /ɾ/
    "s": "de/s",
    "ş": "de/sh",   # /ʃ/
    "t": "de/t",
    "v": "de/v",
    "y": "de/j",    # palatal glide /j/
    "z": "de/z",
}


def split_turkish_syllables(word: str) -> List[str]:
    """Deterministic Turkish syllabifier (Turkish syllables follow strict (C)V(C)(C) rules)."""
    w = _turkish_lower(re.sub(r"[^a-zA-ZçğıİöşüÇĞÖŞÜâîûÂÎÛ]", "", word))
    if not w:
        return []
    vowels = set("aeiıoöuüâîû")
    v_idx = [i for i, c in enumerate(w) if c in vowels]
    if len(v_idx) <= 1:
        return [w]
    syls: List[str] = []
    start = 0
    for k in range(len(v_idx) - 1):
        v1 = v_idx[k]
        v2 = v_idx[k + 1]
        between = v2 - v1 - 1
        if between == 0:
            cut = v1 + 1
        elif between == 1:
            # Single consonant goes to onset of next syllable (unless it's ğ which lengthens v1)
            cut = v1 + 2 if w[v1 + 1] == "ğ" else v1 + 1
        else:
            # Two+ consonants: last consonant starts the next syllable
            cut = v2 - 1
        syls.append(w[start:cut])
        start = cut
    syls.append(w[start:])
    return [s for s in syls if s]


def split_japanese_morae(word: str) -> List[str]:
    """Split Japanese Kana/Kanji or Romaji word into singable morae/syllables."""
    text = word.strip()
    if not text:
        return []
    if re.search(r"[\u3040-\u30ff\u4e00-\u9fff]", text):
        hira = text
        if _KAKASI is not None:
            try:
                hira = "".join(item["hira"] for item in _KAKASI.convert(text))
            except Exception:
                pass
        hira = "".join(chr(ord(c) - 0x60) if 0x30A1 <= ord(c) <= 0x30F6 else c for c in hira)
        morae: List[str] = []
        i = 0
        while i < len(hira):
            if i + 2 <= len(hira) and hira[i : i + 2] in _HIRA_TABLE:
                morae.append(hira[i : i + 2])
                i += 2
            elif hira[i] in _HIRA_TABLE:
                morae.append(hira[i])
                i += 1
            else:
                i += 1
        return morae or [text]
    # Romaji splitting
    w = re.sub(r"[^a-z']", "", text.lower()).replace("'", "")
    morae = []
    i = 0
    while i < len(w):
        if i + 3 <= len(w) and w[i : i + 3] in _ROMAJI_TABLE:
            morae.append(w[i : i + 3])
            i += 3
        elif i + 2 <= len(w) and w[i : i + 2] in _ROMAJI_TABLE:
            morae.append(w[i : i + 2])
            i += 2
        elif w[i] in _ROMAJI_TABLE:
            morae.append(w[i])
            i += 1
        else:
            i += 1
    return morae or [text]


def split_english_syllables(word: str) -> List[str]:
    """Approximate English word syllabifier for distributing long words across notes."""
    clean = re.sub(r"[^a-zA-Z']", "", word)
    if not clean or len(clean) <= 3:
        return [clean] if clean else []
    # Respect explicit hyphens first
    if "-" in word:
        parts = [p.strip() for p in word.split("-") if p.strip()]
        if len(parts) > 1:
            return parts
    # Estimate syllable count from CMUdict vowels when available
    low = clean.lower().strip("'")
    entries = _CMU_DICT.get(low)
    if entries:
        n_syl = sum(1 for p in entries[0] if p[-1].isdigit())
        if n_syl <= 1:
            return [clean]
    # Lightweight orthographic split for clean UI pills (engine uses exact CMUdict phonemes)
    vowels = "aeiouyAEIOUY"
    groups: List[Tuple[int, int]] = []
    i = 0
    while i < len(clean):
        if clean[i] in vowels:
            s = i
            while i < len(clean) and clean[i] in vowels:
                i += 1
            groups.append((s, i))
        else:
            i += 1
    # Drop silent trailing 'e'
    if len(groups) > 1 and clean.lower().endswith("e") and not clean.lower().endswith("le") and groups[-1][1] == len(clean) and groups[-1][0] == len(clean) - 1:
        groups.pop()
    if len(groups) <= 1:
        return [clean]
    out: List[str] = []
    start = 0
    for k in range(len(groups) - 1):
        v_end = groups[k][1]
        next_v = groups[k + 1][0]
        between = next_v - v_end
        cut = v_end if between <= 1 else v_end + 1
        out.append(clean[start:cut])
        start = cut
    out.append(clean[start:])
    return [s for s in out if s]


def split_text_to_singable_syllables(text: str, language: str = "auto") -> List[str]:
    """Split lyrics into natural singable syllables (1 syllable per note) for EN / JA / TR."""
    lang = language.lower().strip() if language else "auto"
    if lang == "auto":
        lang = detect_language(text)
    raw_tokens = [t.strip() for t in re.split(r"\s+", text.strip()) if t.strip()]
    out: List[str] = []
    for tok in raw_tokens:
        if tok in ("-", "R", "SP", "AP", "br"):
            out.append(tok)
            continue
        if "-" in tok and len(tok) > 1:
            out.extend([p for p in tok.split("-") if p])
            continue
        if lang in ("tr", "turkish"):
            out.extend(split_turkish_syllables(tok) or [tok])
        elif lang in ("ja", "jp", "japanese"):
            out.extend(split_japanese_morae(tok) or [tok])
        else:
            # Keep single-word English tokens intact if they have 1 syllable;
            # hyphenate multi-syllable words with CMUdict-safe handling
            out.append(tok)
    return out


def _turkish_lower(text: str) -> str:
    # Handle Turkish dotted/dotless I accurately before lower()
    return text.replace("İ", "i").replace("I", "ı").lower()


def phonemize_turkish_word(word: str) -> List[str]:
    w = _turkish_lower(word.strip())
    out: List[str] = []
    for ch in w:
        if ch in _TURKISH_CHAR_MAP:
            ph = _TURKISH_CHAR_MAP[ch]
            if ph is not None:
                out.append(ph)
    if not out:
        return ["de/a"]
    if not any(is_vowel_phoneme(p) for p in out):
        out.append("de/eh")
    return out


def phonemize_lyric(word: str, language: str = "auto") -> List[str]:
    w = (word or "").strip()
    if not w or w in ("-", "R", "SP", "sp", "sil", ".sil"):
        return ["SP"]
    if w in ("AP", "ap", "br", ".br"):
        return ["AP"]
    lang = language.lower().strip() if language else "auto"
    if lang == "auto":
        lang = detect_language(w)
    if lang in ("ja", "jp", "japanese"):
        return phonemize_japanese_word(w)
    if lang in ("tr", "turkish"):
        return phonemize_turkish_word(w)
    return phonemize_english_word(w)


# ---------------------------------------------------------------------------
# Syllable splitting helper (for clean 1-syllable-per-note mapping when needed)
# ---------------------------------------------------------------------------

def split_phonemes_into_word_groups(
    phonemes: Sequence[str],
) -> List[List[str]]:
    """
    Split a flat phoneme sequence into vowel-centered syllable groups
    matching OpenUtau's DiffSinger word_div / word_dur convention.
    """
    vowel_indices = [i for i, ph in enumerate(phonemes) if is_vowel_phoneme(ph)]
    if not vowel_indices:
        return [list(phonemes)] if phonemes else []
    if len(vowel_indices) == 1:
        return [list(phonemes)]

    # Group consonants with their following vowel; trailing consonants stay with last vowel
    groups: List[List[str]] = []
    start = 0
    for idx_pos, v_idx in enumerate(vowel_indices):
        if idx_pos == len(vowel_indices) - 1:
            groups.append(list(phonemes[start:]))
        else:
            next_v = vowel_indices[idx_pos + 1]
            # Split consonants between v_idx and next_v: keep at most 1 coda consonant if >=2 consonants
            between = next_v - v_idx - 1
            split_at = v_idx + 1 + (1 if between >= 2 else 0)
            groups.append(list(phonemes[start:split_at]))
            start = split_at
    return groups


# ---------------------------------------------------------------------------
# CUDA DLL preloading & Versioned SHA-256 Phrase Disk Cache (Zero Quality Loss)
# ---------------------------------------------------------------------------

_PHRASE_CACHE_VERSION = "ds_v1"
_CUDA_PRELOAD_LOCK = threading.Lock()
_CUDA_PRELOADED = False
_CUDA_DLL_HANDLES: List[object] = []


def _preload_cuda_dlls() -> None:
    """Register pip-installed NVIDIA CUDA 12 / cuDNN DLL directories before ORT session creation."""
    global _CUDA_PRELOADED
    if _CUDA_PRELOADED:
        return
    with _CUDA_PRELOAD_LOCK:
        if _CUDA_PRELOADED:
            return
        try:
            # 1. Add pip nvidia/*/bin folders (nvidia-cuda-runtime-cu12, nvidia-cudnn-cu12, etc.)
            search_roots: List[Path] = []
            for sp in sys.path:
                if sp:
                    p = Path(sp) / "nvidia"
                    if p.is_dir():
                        search_roots.append(p)
            seen_dirs = set()
            path_entries = os.environ.get("PATH", "").split(os.pathsep)
            add_paths: List[str] = []
            for nv_root in search_roots:
                for sub in nv_root.iterdir():
                    bin_dir = sub / "bin"
                    if bin_dir.is_dir():
                        bstr = str(bin_dir.resolve())
                        if bstr in seen_dirs:
                            continue
                        seen_dirs.add(bstr)
                        if hasattr(os, "add_dll_directory"):
                            try:
                                _CUDA_DLL_HANDLES.append(os.add_dll_directory(bstr))
                            except Exception:
                                pass
                        if bstr not in path_entries:
                            add_paths.append(bstr)
            if add_paths:
                os.environ["PATH"] = os.pathsep.join(add_paths) + os.pathsep + os.environ.get("PATH", "")

            # 2. Also trigger onnxruntime's built-in preload_dlls() when available (ORT 1.21+)
            if HAS_ORT and hasattr(ort, "preload_dlls"):
                try:
                    ort.preload_dlls(cuda=True, cudnn=True)
                except TypeError:
                    try:
                        ort.preload_dlls()
                    except Exception:
                        pass
                except Exception:
                    pass
        except Exception:
            pass
        _CUDA_PRELOADED = True


def _phrase_cache_enabled() -> bool:
    return os.environ.get("VIRGO_DIFFSINGER_CACHE", "1").strip().lower() not in (
        "0",
        "false",
        "no",
        "off",
    )


def _phrase_cache_dir() -> Path:
    env_dir = os.environ.get("VIRGO_DIFFSINGER_CACHE_DIR", "").strip()
    if env_dir:
        return Path(env_dir)
    repo_root = Path(__file__).resolve().parents[3]
    return repo_root / "assets" / "voicebanks" / ".phrase_cache"


def _phrase_cache_max_bytes() -> int:
    try:
        mb = float(os.environ.get("VIRGO_DIFFSINGER_CACHE_MAX_MB", "512"))
    except Exception:
        mb = 512.0
    return max(32, int(mb)) * 1024 * 1024


def _evict_phrase_cache_lru(cache_dir: Path, max_bytes: int) -> None:
    try:
        files = [f for f in cache_dir.glob("*.npz") if f.is_file()]
        total = sum(f.stat().st_size for f in files)
        if total <= max_bytes:
            return
        files.sort(key=lambda f: f.stat().st_mtime)
        for f in files:
            if total <= int(max_bytes * 0.85):
                break
            try:
                sz = f.stat().st_size
                f.unlink(missing_ok=True)
                total -= sz
            except Exception:
                pass
    except Exception:
        pass


def _compute_phrase_cache_key(
    bundle: "_DiffSingerModelBundle",
    phrase_events: List[SingingNoteEvent],
    options: VoiceSynthesisOptions,
    language: str,
    variance_steps: int = 40,
    acoustic_steps: int = 20,
) -> str:
    base_beat = float(phrase_events[0].start_beat)
    rel_events = [
        [
            int(ev.pitch),
            round(float(ev.start_beat) - base_beat, 6),
            round(float(ev.duration_beat), 6),
            str(ev.lyric or ""),
            int(ev.velocity),
        ]
        for ev in phrase_events
    ]
    cfg_path = bundle.root / "dsconfig.yaml"
    vb_sig = ""
    try:
        st = cfg_path.stat()
        vb_sig = f"{bundle.root.name}:{st.st_size}:{st.st_mtime_ns}"
    except Exception:
        vb_sig = bundle.root.name

    payload = {
        "v": _PHRASE_CACHE_VERSION,
        "vb": vb_sig,
        "lang": language,
        "bpm": round(float(options.bpm), 4),
        "vib_rate": round(float(options.vibrato_rate_hz), 4),
        "vib_depth": round(float(options.vibrato_depth_cents), 4),
        "bre": round(float(options.breathiness), 4),
        "formant": round(float(options.formant_shift_st), 4),
        "bright": round(float(options.brightness), 4),
        "lead_breath": bool(getattr(options, "lead_breath", True)),
        "var_steps": int(variance_steps),
        "ac_steps": int(acoustic_steps),
        "events": rel_events,
    }
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


# ---------------------------------------------------------------------------
# OpenUtau-compatible DiffSinger ONNX Runner (CHiAKi / OpenVPI v2 format)
# ---------------------------------------------------------------------------

class _DiffSingerModelBundle:
    """Thread-safe lazy loader for a DiffSinger OpenUtau ONNX voicebank."""

    def __init__(self, root: Path):
        self.root = root
        self._lock = threading.Lock()
        self._loaded = False

        self.sample_rate: int = 44100
        self.hop_size: int = 512
        self.max_depth: float = 0.3
        self.key_shift_range: Tuple[float, float] = (-5.0, 5.0)
        self.phoneme_to_id: Dict[str, int] = {}
        self.lang_to_id: Dict[str, int] = {}
        self.vowel_symbols: set = set()
        self.spk_embed: np.ndarray = np.zeros((384,), dtype=np.float32)

        self.ling_dur: Optional["ort.InferenceSession"] = None
        self.dur_sess: Optional["ort.InferenceSession"] = None
        self.ling_pitch: Optional["ort.InferenceSession"] = None
        self.pitch_sess: Optional["ort.InferenceSession"] = None
        self.ling_var: Optional["ort.InferenceSession"] = None
        self.var_sess: Optional["ort.InferenceSession"] = None
        self.acoustic_sess: Optional["ort.InferenceSession"] = None
        self.vocoder_sess: Optional["ort.InferenceSession"] = None
        self.active_provider: str = "CPUExecutionProvider"
        self.session_providers: Dict[str, str] = {}

    def _make_session(self, path: Path) -> "ort.InferenceSession":
        # Priority:
        # 1. CUDAExecutionProvider (NVIDIA GPU via onnxruntime-gpu + CUDA 12/cuDNN wheels):
        #    Runs all DiffSinger models (including acoustic 1D Conv + NSF-HiFiGAN) 5-15x faster with identical math.
        # 2. DmlExecutionProvider (opt-in via VIRGO_DIFFSINGER_DEVICE=dml or VIRGO_DIFFSINGER_USE_DML=1,
        #    excluding acoustic.onnx which hits a DirectML 1D Conv error on Windows).
        # 3. Fast multi-threaded CPUExecutionProvider fallback.
        device_pref = os.environ.get("VIRGO_DIFFSINGER_DEVICE", "auto").strip().lower()
        if device_pref in ("auto", "cuda"):
            _preload_cuda_dlls()

        avail = ort.get_available_providers()

        if device_pref in ("auto", "cuda") and "CUDAExecutionProvider" in avail:
            try:
                opts = ort.SessionOptions()
                opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
                opts.log_severity_level = 3
                cuda_opts = {
                    "arena_extend_strategy": "kSameAsRequested",
                    "cudnn_conv_algo_search": "HEURISTIC",
                }
                sess = ort.InferenceSession(
                    str(path),
                    sess_options=opts,
                    providers=[("CUDAExecutionProvider", cuda_opts), "CPUExecutionProvider"],
                )
                used = sess.get_providers()[0]
                self.session_providers[path.name] = used
                if used == "CUDAExecutionProvider" or self.active_provider == "CPUExecutionProvider":
                    self.active_provider = used
                return sess
            except Exception:
                pass

        use_dml = (
            "DmlExecutionProvider" in avail
            and (device_pref == "dml" or os.environ.get("VIRGO_DIFFSINGER_USE_DML", "0") == "1")
            and "acoustic" not in path.name.lower()
        )
        if use_dml:
            try:
                opts = ort.SessionOptions()
                opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
                opts.enable_mem_pattern = False
                opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
                sess = ort.InferenceSession(
                    str(path),
                    sess_options=opts,
                    providers=["DmlExecutionProvider", "CPUExecutionProvider"],
                )
                used = sess.get_providers()[0]
                self.session_providers[path.name] = used
                self.active_provider = used
                return sess
            except Exception:
                pass

        opts2 = ort.SessionOptions()
        opts2.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        opts2.intra_op_num_threads = max(2, min(8, (os.cpu_count() or 6)))
        sess = ort.InferenceSession(
            str(path), sess_options=opts2, providers=["CPUExecutionProvider"]
        )
        self.session_providers[path.name] = "CPUExecutionProvider"
        if self.active_provider == "CPUExecutionProvider":
            self.active_provider = "CPUExecutionProvider"
        return sess

    def ensure_loaded(self) -> None:
        if self._loaded:
            return
        with self._lock:
            if self._loaded:
                return
            if not HAS_ORT or not HAS_YAML:
                raise RuntimeError("onnxruntime and pyyaml are required for DiffSinger")
            cfg_path = self.root / "dsconfig.yaml"
            if not cfg_path.exists():
                raise FileNotFoundError(f"DiffSinger dsconfig.yaml not found at {cfg_path}")

            cfg = yaml.safe_load(cfg_path.read_text(encoding="utf-8"))
            self.sample_rate = int(cfg.get("sample_rate", 44100))
            self.hop_size = int(cfg.get("hop_size", 512))
            self.max_depth = float(cfg.get("max_depth", 0.3))
            rps = (cfg.get("augmentation_args") or {}).get("random_pitch_shifting") or {}
            rng = rps.get("range") or [-5.0, 5.0]
            self.key_shift_range = (float(rng[0]), float(rng[1]))

            ph_path = self.root / cfg["phonemes"]
            self.phoneme_to_id = json.loads(ph_path.read_text(encoding="utf-8"))

            lang_path = self.root / cfg["languages"]
            self.lang_to_id = json.loads(lang_path.read_text(encoding="utf-8"))

            # Load exact vowel symbol set from voicebank dsdict.yaml (OpenUtau standard)
            for dsdict_cand in (
                self.root / "dspitch" / "dsdict.yaml",
                self.root / "dsvariance" / "dsdict.yaml",
                self.root / "dsdur" / "dsdict.yaml",
            ):
                if dsdict_cand.exists():
                    try:
                        dd = yaml.safe_load(dsdict_cand.read_text(encoding="utf-8")) or {}
                        vs = {
                            str(s["symbol"])
                            for s in (dd.get("symbols") or [])
                            if s.get("type") == "vowel" and "symbol" in s
                        }
                        if vs:
                            self.vowel_symbols = vs | {"SP", "AP"}
                            break
                    except Exception:
                        pass

            speakers = cfg.get("speakers") or []
            if speakers:
                emb_path = self.root / f"{speakers[0]}.emb"
                if emb_path.exists():
                    self.spk_embed = np.fromfile(emb_path, dtype=np.float32)

            # Load duration, pitch, variance, acoustic, and vocoder ONNX sessions
            dur_cfg_p = self.root / "dsdur" / "dsconfig.yaml"
            if dur_cfg_p.exists():
                dcfg = yaml.safe_load(dur_cfg_p.read_text(encoding="utf-8"))
                self.ling_dur = self._make_session((dur_cfg_p.parent / dcfg["linguistic"]).resolve())
                self.dur_sess = self._make_session((dur_cfg_p.parent / dcfg["dur"]).resolve())

            pitch_cfg_p = self.root / "dspitch" / "dsconfig.yaml"
            if pitch_cfg_p.exists():
                pcfg = yaml.safe_load(pitch_cfg_p.read_text(encoding="utf-8"))
                self.ling_pitch = self._make_session((pitch_cfg_p.parent / pcfg["linguistic"]).resolve())
                self.pitch_sess = self._make_session((pitch_cfg_p.parent / pcfg["pitch"]).resolve())

            var_cfg_p = self.root / "dsvariance" / "dsconfig.yaml"
            if var_cfg_p.exists():
                vcfg = yaml.safe_load(var_cfg_p.read_text(encoding="utf-8"))
                self.ling_var = self._make_session((var_cfg_p.parent / vcfg["linguistic"]).resolve())
                self.var_sess = self._make_session((var_cfg_p.parent / vcfg["variance"]).resolve())

            self.acoustic_sess = self._make_session((self.root / cfg["acoustic"]).resolve())

            voc_dir = self.root / cfg.get("vocoder", "dsvocoder")
            voc_yaml = voc_dir / "vocoder.yaml"
            if voc_yaml.exists():
                voc_cfg = yaml.safe_load(voc_yaml.read_text(encoding="utf-8"))
                voc_onnx = voc_dir / voc_cfg["model"]
            else:
                voc_onnx = next(voc_dir.glob("*.onnx"))
            self.vocoder_sess = self._make_session(voc_onnx.resolve())

            self._loaded = True

    def token_id(self, ph: str) -> int:
        if ph in self.phoneme_to_id:
            return int(self.phoneme_to_id[ph])
        return int(self.phoneme_to_id.get("SP", 2))

    def lang_id(self, ph: str) -> int:
        lk = phoneme_lang_key(ph)
        if not lk:
            return 0
        return int(self.lang_to_id.get(lk, 0))


_BUNDLE_CACHE: Dict[str, _DiffSingerModelBundle] = {}
_CACHE_LOCK = threading.Lock()


def get_diffsinger_bundle(voicebank_dir: Optional[Path] = None) -> _DiffSingerModelBundle:
    root = (voicebank_dir or _default_voicebank_dir()).resolve()
    key = str(root)
    with _CACHE_LOCK:
        if key not in _BUNDLE_CACHE:
            _BUNDLE_CACHE[key] = _DiffSingerModelBundle(root)
        return _BUNDLE_CACHE[key]


def _fit_int_durations(raw: np.ndarray, target_sum: int, min_val: int = 1) -> np.ndarray:
    """Scale positive float durations so integer frame counts sum cleanly to target_sum."""
    n = len(raw)
    if n == 0:
        return np.zeros((0,), dtype=np.int64)
    target_sum = max(n * min_val, int(target_sum))
    w = np.maximum(raw.astype(np.float64), 1e-3)
    scaled = w / float(np.sum(w)) * float(target_sum)
    ints = np.maximum(min_val, np.round(scaled).astype(np.int64))
    diff = int(target_sum - int(np.sum(ints)))
    if diff != 0:
        # Adjust the longest phoneme(s) (vowels) so consonants stay crisp
        order = np.argsort(-scaled)
        for idx in order:
            if diff == 0:
                break
            if diff > 0:
                ints[idx] += diff
                diff = 0
            else:
                can_sub = int(ints[idx] - min_val)
                if can_sub > 0:
                    take = min(can_sub, -diff)
                    ints[idx] -= take
                    diff += take
    return ints


def _midi_to_hz_arr(midi: np.ndarray) -> np.ndarray:
    return (440.0 * np.power(2.0, (midi.astype(np.float64) - 69.0) / 12.0)).astype(np.float32)


class DiffSingerONNXBackend(BaseVoiceBackend):
    """
    Real Local Neural Singing Voice Synthesis (OpenVPI DiffSinger ONNX + NSF-HiFiGAN).
    Supports English, Japanese (Kanji/Kana/Romaji), and Turkish natively with CHiAKi v1.7.
    Runs locally on GPU (DirectML) or CPU with zero cloud APIs.
    """

    backend_id = "diffsinger_onnx"
    display_name = "CHiAKi Neural DiffSinger (EN / JA / TR · Local GPU/CPU)"
    kind = "singing"

    def __init__(self, voicebank_dir: Optional[Path] = None):
        self.voicebank_dir = voicebank_dir or _default_voicebank_dir()
        self._infer_lock = threading.Lock()
        self.cache_hits: int = 0
        self.cache_misses: int = 0

    def is_available(self) -> bool:
        return HAS_ORT and HAS_YAML and (self.voicebank_dir / "dsconfig.yaml").exists()

    def metadata(self) -> Dict[str, object]:
        base = super().metadata()
        bundle = _BUNDLE_CACHE.get(str(self.voicebank_dir.resolve()))
        base.update(
            {
                "active_provider": bundle.active_provider if bundle and bundle._loaded else "not_loaded",
                "session_providers": dict(bundle.session_providers) if bundle and bundle._loaded else {},
                "cache_enabled": _phrase_cache_enabled(),
                "cache_hits": self.cache_hits,
                "cache_misses": self.cache_misses,
            }
        )
        return base

    def _load_cached_phrase(
        self,
        cache_key: str,
        phrase_start_s: float,
    ) -> Optional[Tuple[np.ndarray, float, int]]:
        if not _phrase_cache_enabled():
            return None
        cache_file = _phrase_cache_dir() / f"{cache_key}.npz"
        if not cache_file.is_file():
            return None
        try:
            with np.load(str(cache_file), allow_pickle=False) as data:
                mono = np.asarray(data["mono"], dtype=np.float32).copy()
                breath_lead_s = float(data["breath_lead_s"])
                sr = int(data["sample_rate"])
            try:
                os.utime(cache_file, None)
            except Exception:
                pass
            if len(mono) > 0 and np.all(np.isfinite(mono)):
                return mono, max(0.0, phrase_start_s - breath_lead_s), sr
        except Exception:
            try:
                cache_file.unlink(missing_ok=True)
            except Exception:
                pass
        return None

    def _save_cached_phrase(
        self,
        cache_key: str,
        mono: np.ndarray,
        breath_lead_s: float,
        sample_rate: int,
    ) -> None:
        if not _phrase_cache_enabled() or len(mono) == 0 or not np.all(np.isfinite(mono)):
            return
        try:
            cdir = _phrase_cache_dir()
            cdir.mkdir(parents=True, exist_ok=True)
            target = cdir / f"{cache_key}.npz"
            tmp = cdir / f".{cache_key}.{os.getpid()}.{threading.get_ident()}.tmp.npz"
            with open(tmp, "wb") as fh:
                np.savez(
                    fh,
                    mono=np.asarray(mono, dtype=np.float32),
                    breath_lead_s=np.float64(max(0.0, breath_lead_s)),
                    sample_rate=np.int32(sample_rate),
                )
            os.replace(tmp, target)
            _evict_phrase_cache_lru(cdir, _phrase_cache_max_bytes())
        except Exception:
            pass

    def _synthesize_phrase(
        self,
        bundle: _DiffSingerModelBundle,
        phrase_events: List[SingingNoteEvent],
        options: VoiceSynthesisOptions,
        language: str,
    ) -> Tuple[np.ndarray, float]:
        """
        Synthesize one contiguous vocal phrase using OpenUtau's exact vowel-anchored
        word_div / duration / pitch / variance / acoustic / NSF-HiFiGAN pipeline.
        Returns (mono_audio_44k, phrase_start_s).
        """
        sr = bundle.sample_rate
        hop = bundle.hop_size
        frame_s = hop / float(sr)
        sec_per_beat = 60.0 / max(20.0, float(options.bpm))
        vowels_set = bundle.vowel_symbols if bundle.vowel_symbols else None

        head_frames = 10
        # Generous tail padding (418ms) so the final vowel decays & releases naturally with zero cutoff!
        tail_frames = 36

        phrase_start_s = float(phrase_events[0].start_beat) * sec_per_beat
        use_lead_breath = bool(getattr(options, "lead_breath", True)) and ("AP" in bundle.phoneme_to_id)
        lead_ap_frames = 16 if use_lead_breath else 0  # ~185ms soft human inhale before singing

        # 1. Build flat phoneme list + per-vowel target frame budgets (OpenUtau vowel-anchored format!)
        tokens_str: List[str] = ["SP"]
        ph_midi_list: List[int] = [0]
        # Track target musical frame budget per vowel (including SP/AP rests)
        vowel_target_frames: List[int] = [head_frames]
        vowel_note_midi: List[float] = [float(phrase_events[0].pitch)]

        if use_lead_breath:
            tokens_str.append("AP")
            ph_midi_list.append(0)
            vowel_target_frames.append(lead_ap_frames)
            vowel_note_midi.append(float(phrase_events[0].pitch))

        prev_end_s = phrase_start_s

        for idx, ev in enumerate(phrase_events):
            ev_start_s = float(ev.start_beat) * sec_per_beat
            ev_dur_s = max(0.09, float(ev.duration_beat) * sec_per_beat)
            gap_s = ev_start_s - prev_end_s

            # Connect pauses < 0.35s smoothly legato so phrases never cut off mid-sentence!
            if idx > 0 and 0.0 < gap_s < 0.35:
                extra_f = int(round(gap_s / frame_s))
                if extra_f > 0 and len(vowel_target_frames) > 1:
                    vowel_target_frames[-1] += extra_f
            elif idx > 0 and gap_s >= 0.35:
                gap_frames = max(6, int(round(gap_s / frame_s)))
                if gap_s >= 0.55 and gap_frames >= 20:
                    ap_f = min(12, max(6, gap_frames // 4))
                    sp_f = gap_frames - ap_f
                    if sp_f > 0:
                        tokens_str.append("SP")
                        ph_midi_list.append(0)
                        vowel_target_frames.append(sp_f)
                        vowel_note_midi.append(float(ev.pitch))
                    tokens_str.append("AP")
                    ph_midi_list.append(0)
                    vowel_target_frames.append(ap_f)
                    vowel_note_midi.append(float(ev.pitch))
                else:
                    tokens_str.append("SP")
                    ph_midi_list.append(0)
                    vowel_target_frames.append(gap_frames)
                    vowel_note_midi.append(float(ev.pitch))

            raw_phs = phonemize_lyric(ev.lyric, language=language)
            phs = [p for p in raw_phs if p in bundle.phoneme_to_id]
            if not phs:
                phs = ["en/aa"]

            pitch_midi = int(ev.pitch)
            while pitch_midi < 50:
                pitch_midi += 12
            while pitch_midi > 83:
                pitch_midi -= 12

            note_frames = max(len(phs) * 2, int(round(ev_dur_s / frame_s)))
            n_vowels = sum(1 for p in phs if is_vowel_phoneme(p, vowels_set))
            if n_vowels <= 0:
                # Ensure every sung event has at least one vowel anchor
                phs.append("en/ax")
                n_vowels = 1

            tokens_str.extend(phs)
            ph_midi_list.extend([0 if p in ("SP", "AP") else pitch_midi for p in phs])

            # Distribute note_frames cleanly across all vowels in this event
            if n_vowels == 1:
                vowel_target_frames.append(note_frames)
                vowel_note_midi.append(float(pitch_midi))
            else:
                v_alloc = _fit_int_durations(np.ones(n_vowels, dtype=np.float64), note_frames, min_val=4)
                for vf in v_alloc:
                    vowel_target_frames.append(int(vf))
                    vowel_note_midi.append(float(pitch_midi))

            prev_end_s = ev_start_s + ev_dur_s

        # Tail SP silence (natural decay)
        tokens_str.append("SP")
        ph_midi_list.append(0)
        vowel_target_frames.append(tail_frames)
        vowel_note_midi.append(vowel_note_midi[-1])

        n_tokens = len(tokens_str)

        # Build OpenUtau's EXACT vowel-anchored word_div:
        # Word 0: [SP, onset consonants before first real vowel]
        # Word k: [vowel_k, consonants between vowel_k and vowel_{k+1}]
        # Last word: [tail SP]
        real_vowel_ids = [
            i for i in range(1, n_tokens - 1) if is_vowel_phoneme(tokens_str[i], vowels_set)
        ]
        if not real_vowel_ids:
            real_vowel_ids = [max(1, n_tokens - 2)]
        tail_idx = n_tokens - 1

        word_div_list: List[int] = [real_vowel_ids[0]]
        for k in range(len(real_vowel_ids) - 1):
            word_div_list.append(real_vowel_ids[k + 1] - real_vowel_ids[k])
        word_div_list.append(tail_idx - real_vowel_ids[-1])
        word_div_list.append(1)

        # Ensure word_dur_list matches len(word_div_list) identically
        if len(vowel_target_frames) != len(word_div_list):
            # Re-align safely if any edge case altered vowel count
            total_t = sum(vowel_target_frames)
            word_dur_list = [head_frames]
            inner_n = max(1, len(word_div_list) - 2)
            inner_budget = max(inner_n * 4, total_t - head_frames - tail_frames)
            word_dur_list.extend(
                int(x) for x in _fit_int_durations(np.ones(inner_n), inner_budget, min_val=4)
            )
            word_dur_list.append(tail_frames)
        else:
            word_dur_list = list(vowel_target_frames)

        # Give head word enough room for initial onset consonants before the first vowel
        onset_cons_count = max(0, word_div_list[0] - 1)
        if onset_cons_count > 0:
            word_dur_list[0] = head_frames + onset_cons_count * 5

        tokens_arr = np.array([[bundle.token_id(p) for p in tokens_str]], dtype=np.int64)
        langs_arr = np.array([[bundle.lang_id(p) for p in tokens_str]], dtype=np.int64)
        word_div_arr = np.array([word_div_list], dtype=np.int64)
        word_dur_arr = np.array([word_dur_list], dtype=np.int64)
        ph_midi_arr = np.array([ph_midi_list], dtype=np.int64)

        # ------------------------------------------------------------------
        # Stage 1: Neural Duration Predictor (OpenUtau vowel-anchored dur.onnx)
        # ------------------------------------------------------------------
        ph_dur = np.ones((n_tokens,), dtype=np.int64)
        if bundle.ling_dur is not None and bundle.dur_sess is not None:
            enc_dur, x_masks = bundle.ling_dur.run(
                None,
                {
                    "tokens": tokens_arr,
                    "languages": langs_arr,
                    "word_div": word_div_arr,
                    "word_dur": word_dur_arr,
                },
            )
            spk_tok = np.broadcast_to(
                bundle.spk_embed[None, None, :], (1, n_tokens, len(bundle.spk_embed))
            ).astype(np.float32).copy()
            dur_pred = bundle.dur_sess.run(
                None,
                {
                    "encoder_out": enc_dur,
                    "x_masks": x_masks,
                    "ph_midi": ph_midi_arr,
                    "spk_embed": spk_tok,
                },
            )[0][0]

            # Fit predicted durations cleanly inside each word_dur budget,
            # capping consonants at <= 9 frames (~104ms) so slow ballads NEVER stretch 's'/'ch'/'t' into breathy hiss!
            pos = 0
            for w_idx, (w_len, w_frames) in enumerate(zip(word_div_list, word_dur_list)):
                seg = np.maximum(0.5, dur_pred[pos : pos + w_len].astype(np.float64))
                if w_len == 1:
                    ph_dur[pos] = max(1, int(w_frames))
                else:
                    # First clamp consonant predictions to natural crisp bounds (3..9 frames)
                    fitted = _fit_int_durations(seg, int(w_frames), min_val=2)
                    surplus = 0
                    vowel_local_idx = None
                    for j in range(w_len):
                        tok_j = tokens_str[pos + j]
                        if is_vowel_phoneme(tok_j, vowels_set) and tok_j not in ("SP", "AP"):
                            vowel_local_idx = j
                        elif tok_j not in ("SP", "AP"):
                            # Cap consonant duration so vowels carry the melody and consonants stay crisp
                            max_cons = 9 if w_frames >= 28 else 7
                            if fitted[j] > max_cons:
                                surplus += int(fitted[j] - max_cons)
                                fitted[j] = max_cons
                    if surplus > 0:
                        target_j = vowel_local_idx if vowel_local_idx is not None else 0
                        fitted[target_j] += surplus
                    ph_dur[pos : pos + w_len] = fitted
                pos += w_len
        else:
            pos = 0
            for w_len, w_frames in zip(word_div_list, word_dur_list):
                w = np.array(
                    [5.0 if is_vowel_phoneme(tokens_str[pos + k], vowels_set) else 1.0 for k in range(w_len)],
                    dtype=np.float64,
                )
                ph_dur[pos : pos + w_len] = _fit_int_durations(w, int(w_frames), min_val=2)
                pos += w_len

        total_frames = int(np.sum(ph_dur))
        ph_dur_arr = ph_dur[None, :].astype(np.int64)

        # Build exact note timeline matching each vowel-anchored word's actual frames
        note_dur_list: List[int] = []
        note_midi_list: List[float] = []
        pos = 0
        for w_idx, w_len in enumerate(word_div_list):
            w_sum = int(np.sum(ph_dur[pos : pos + w_len]))
            note_dur_list.append(max(1, w_sum))
            m_val = vowel_note_midi[min(w_idx, len(vowel_note_midi) - 1)]
            note_midi_list.append(float(m_val))
            pos += w_len

        note_dur_arr = _fit_int_durations(np.array(note_dur_list, dtype=np.float64), total_frames, min_val=1)[None, :]
        note_midi_arr = np.array([note_midi_list], dtype=np.float32)

        spk_frame = np.broadcast_to(
            bundle.spk_embed[None, None, :], (1, total_frames, len(bundle.spk_embed))
        ).astype(np.float32).copy()

        # ------------------------------------------------------------------
        # Stage 2: Neural Pitch Predictor (linguistic-pitch.onnx + pitch.onnx)
        # ------------------------------------------------------------------
        if bundle.ling_pitch is not None and bundle.pitch_sess is not None:
            enc_pitch, _ = bundle.ling_pitch.run(
                None,
                {
                    "tokens": tokens_arr,
                    "languages": langs_arr,
                    "ph_dur": ph_dur_arr,
                },
            )
            base_pitch = np.full((1, total_frames), 60.0, dtype=np.float32)
            # Expressiveness 0.72: smooth, lyrical pitch transitions without wild swoops
            expr = np.full((1, total_frames), 0.72, dtype=np.float32)
            retake_p = np.ones((1, total_frames), dtype=bool)
            pitch_midi_curve = bundle.pitch_sess.run(
                None,
                {
                    "encoder_out": enc_pitch,
                    "ph_dur": ph_dur_arr,
                    "note_midi": note_midi_arr,
                    "note_dur": note_dur_arr,
                    "pitch": base_pitch,
                    "expr": expr,
                    "retake": retake_p,
                    "spk_embed": spk_frame,
                    "steps": np.array(10, dtype=np.int64),
                },
            )[0][0].astype(np.float32)
        else:
            pitch_midi_curve = np.repeat(note_midi_arr[0], note_dur_arr[0]).astype(np.float32)

        # Optional subtle musical vibrato overlay on sustained notes
        vib_depth_st = max(0.0, min(0.55, float(options.vibrato_depth_cents) / 100.0))
        if vib_depth_st > 0.03:
            t_frames = np.arange(total_frames, dtype=np.float64) * frame_s
            vib_env = np.zeros(total_frames, dtype=np.float64)
            f_cursor = 0
            for nd in note_dur_arr[0]:
                nd_i = int(nd)
                local_t = np.arange(nd_i, dtype=np.float64) * frame_s
                if nd_i * frame_s > 0.35:
                    vib_env[f_cursor : f_cursor + nd_i] = np.clip((local_t - 0.20) / 0.28, 0.0, 1.0)
                f_cursor += nd_i
            vib_mod = (vib_depth_st * 0.35) * vib_env * np.sin(2.0 * np.pi * float(options.vibrato_rate_hz) * t_frames)
            pitch_midi_curve = (pitch_midi_curve + vib_mod).astype(np.float32)

        pitch_midi_arr = pitch_midi_curve[None, :]
        f0_hz_arr = _midi_to_hz_arr(pitch_midi_arr)

        # ------------------------------------------------------------------
        # Stage 3: Neural Variance Predictor (CHiAKi recommended 40 steps!)
        # ------------------------------------------------------------------
        if bundle.ling_var is not None and bundle.var_sess is not None:
            enc_var, _ = bundle.ling_var.run(
                None,
                {
                    "tokens": tokens_arr,
                    "languages": langs_arr,
                    "ph_dur": ph_dur_arr,
                },
            )
            zeros_f = np.zeros((1, total_frames), dtype=np.float32)
            retake_v = np.ones((1, total_frames, 2), dtype=bool)
            breath_pred, tens_pred = bundle.var_sess.run(
                None,
                {
                    "encoder_out": enc_var,
                    "ph_dur": ph_dur_arr,
                    "pitch": pitch_midi_arr,
                    "breathiness": zeros_f,
                    "tension": zeros_f,
                    "retake": retake_v,
                    "spk_embed": spk_frame,
                    "steps": np.array(40, dtype=np.int64),
                },
            )
            # Natural AI variance baseline:
            # Apply breathiness offset ONLY to sung phonemes, preserving natural AP inhale breaths!
            bre_delta_db = (float(options.breathiness) - 0.16) * 24.0
            bre_mask = np.ones((total_frames,), dtype=np.float32)
            f_pos = 0
            for tok_s, pd in zip(tokens_str, ph_dur):
                pd_i = int(pd)
                if tok_s == "AP":
                    bre_mask[f_pos : f_pos + pd_i] = 0.0
                f_pos += pd_i
            breathiness_arr = np.clip(breath_pred + bre_delta_db * bre_mask[None, :], -96.0, 0.0).astype(np.float32)
            # At brightness=0.65 -> 0.0 tension delta (grounded diaphragmatic closure);
            # Lower brightness (0.35..0.50) gives soft airy tone; higher (0.80..0.95) gives strong belt.
            tens_delta = (float(options.brightness) - 0.65) * 5.0
            tension_arr = np.clip(tens_pred + tens_delta * bre_mask[None, :], -10.0, 10.0).astype(np.float32)
        else:
            breathiness_arr = np.full((1, total_frames), -32.0, dtype=np.float32)
            tension_arr = np.zeros((1, total_frames), dtype=np.float32)

        # ------------------------------------------------------------------
        # Stage 4: Neural Acoustic Model (20 steps) + NSF-HiFiGAN Vocoder
        # ------------------------------------------------------------------
        r_lo, r_hi = bundle.key_shift_range
        f_st = float(options.formant_shift_st)
        if f_st >= 0.0:
            g_norm = f_st / max(1.0, abs(r_hi))
        else:
            g_norm = f_st / max(1.0, abs(r_lo))
        g_norm = float(np.clip(g_norm, -1.0, 1.0))

        gender_arr = np.full((1, total_frames), g_norm, dtype=np.float32)
        velocity_arr = np.ones((1, total_frames), dtype=np.float32)

        mel = bundle.acoustic_sess.run(
            None,
            {
                "tokens": tokens_arr,
                "languages": langs_arr,
                "durations": ph_dur_arr,
                "f0": f0_hz_arr,
                "tension": tension_arr,
                "breathiness": breathiness_arr,
                "gender": gender_arr,
                "velocity": velocity_arr,
                "spk_embed": spk_frame,
                "depth": np.array(bundle.max_depth, dtype=np.float32),
                "steps": np.array(20, dtype=np.int64),
            },
        )[0]

        waveform = bundle.vocoder_sess.run(
            None,
            {
                "mel": mel.astype(np.float32),
                "f0": f0_hz_arr.astype(np.float32),
            },
        )[0]
        mono = np.asarray(waveform, dtype=np.float32).reshape(-1)

        # Trim ONLY the silent head SP frames (keeping lead AP inhale + onset consonants intact!)
        sp0_samples = int(ph_dur[0]) * hop
        trim_samples = max(0, sp0_samples - int(0.015 * sr))
        if len(mono) > trim_samples + hop:
            mono = mono[trim_samples:]

        # Pull start time slightly earlier by the lead AP breath so the first sung syllable lands on beat!
        breath_lead_s = (int(ph_dur[1]) * frame_s) if use_lead_breath and len(ph_dur) > 1 else 0.0
        adjusted_start_s = max(0.0, phrase_start_s - breath_lead_s)

        return mono, adjusted_start_s

    def synthesize_singing(
        self,
        events: List[SingingNoteEvent],
        options: VoiceSynthesisOptions,
        sample_rate: int = 44100,
    ) -> np.ndarray:
        if not events:
            return np.zeros((sample_rate, 2), dtype=np.float32)

        bundle = get_diffsinger_bundle(self.voicebank_dir)

        sorted_ev = sorted(events, key=lambda e: e.start_beat)
        sec_per_beat = 60.0 / max(20.0, float(options.bpm))

        # Auto-detect language across the whole phrase unless explicitly specified
        req_lang = getattr(options, "language", "auto") or "auto"
        if req_lang == "auto":
            full_text = " ".join((e.lyric or "") for e in sorted_ev)
            lang = detect_language(full_text)
        else:
            lang = req_lang

        # Split into musical phrases wherever there's a long pause (> 1.4s)
        phrases: List[List[SingingNoteEvent]] = []
        cur_phrase: List[SingingNoteEvent] = []
        for ev in sorted_ev:
            if cur_phrase:
                prev = cur_phrase[-1]
                gap_s = (ev.start_beat - (prev.start_beat + prev.duration_beat)) * sec_per_beat
                if gap_s > 1.4:
                    phrases.append(cur_phrase)
                    cur_phrase = [ev]
                    continue
            cur_phrase.append(ev)
        if cur_phrase:
            phrases.append(cur_phrase)

        # Resolve phrases via SHA-256 disk cache first (zero quality loss; skips ONNX load on 100% cache hit!)
        phrase_outputs: List[Tuple[np.ndarray, float]] = []
        native_sr = bundle.sample_rate
        with self._infer_lock:
            for ph_evs in phrases:
                phrase_start_s = float(ph_evs[0].start_beat) * sec_per_beat
                ckey = _compute_phrase_cache_key(bundle, ph_evs, options, language=lang)
                cached = self._load_cached_phrase(ckey, phrase_start_s)
                if cached is not None:
                    seg_mono, start_s, cached_sr = cached
                    native_sr = cached_sr
                    self.cache_hits += 1
                else:
                    bundle.ensure_loaded()
                    native_sr = bundle.sample_rate
                    seg_mono, start_s = self._synthesize_phrase(bundle, ph_evs, options, language=lang)
                    breath_lead_s = max(0.0, phrase_start_s - start_s)
                    self._save_cached_phrase(ckey, seg_mono, breath_lead_s, native_sr)
                    self.cache_misses += 1
                phrase_outputs.append((seg_mono, start_s))

        # Allocate generous headroom so the final vowel release & reverb tail never cut off abruptly
        max_end_s = max((e.start_beat + e.duration_beat) * sec_per_beat for e in sorted_ev) + 1.45
        total_n = int(round(max_end_s * native_sr))
        mono_out = np.zeros(total_n, dtype=np.float32)

        for seg_mono, start_s in phrase_outputs:
            # Gentle 10ms fade-in and smooth 95ms cosine tail fade-out (zero abrupt cutoffs!)
            seg = seg_mono.copy()
            fi = min(len(seg) // 8, int(0.010 * native_sr))
            fo = min(len(seg) // 5, int(0.095 * native_sr))
            if fi > 2:
                seg[:fi] *= np.linspace(0.0, 1.0, fi, dtype=np.float32)
            if fo > 2:
                seg[-fo:] *= (0.5 * (1.0 + np.cos(np.linspace(0.0, np.pi, fo)))).astype(np.float32)
            s_idx = max(0, int(round(start_s * native_sr)))
            if s_idx + len(seg) > len(mono_out):
                pad_extra = (s_idx + len(seg) + int(0.8 * native_sr)) - len(mono_out)
                mono_out = np.pad(mono_out, (0, pad_extra))
            mono_out[s_idx : s_idx + len(seg)] += seg

        # Resample if caller requested non-44.1kHz rate
        if sample_rate != native_sr and len(mono_out) > 16:
            g = math.gcd(int(sample_rate), int(native_sr))
            mono_out = signal.resample_poly(mono_out, sample_rate // g, native_sr // g).astype(np.float32)

        # Clean neutral studio vocal polish: 90Hz HPF + gentle natural de-harsh (zero shouty 3kHz boost)
        from dsp.fx_engine import _apply_biquad, _rbj_biquad

        nyq = sample_rate * 0.5
        sos_hp = signal.butter(2, 90.0 / nyq, btype="high", output="sos")
        clean = signal.sosfilt(sos_hp, mono_out).astype(np.float32)
        # Mildly warm high-shelf keeps voice natural & never piercing
        b_air, a_air = _rbj_biquad("highshelf", 7500.0, sample_rate, q=0.707, gain_db=-1.2)
        clean = _apply_biquad(clean[:, None], b_air, a_air)[:, 0]

        # Measure RMS only over active vocal samples so generous tail silence doesn't over-boost gain
        active = clean[np.abs(clean) > 0.008]
        rms = float(np.sqrt(np.mean(active ** 2))) if len(active) > 256 else (float(np.sqrt(np.mean(clean ** 2))) + 1e-8)
        if rms > 1e-4:
            clean = clean * min(4.5, 0.17 / rms)
        pk = float(np.max(np.abs(clean))) + 1e-6
        if pk > 0.86:
            clean *= 0.86 / pk

        stereo = np.stack([clean, clean], axis=-1).astype(np.float32)
        stereo = fx_reverb(
            stereo,
            {"style": "plate", "decay_s": 1.65, "predelay_ms": 24.0, "damping": 0.52, "mix": 0.14},
            sr=sample_rate,
        )
        # Smooth 80ms end fade on the stereo buffer so the reverb tail ends in pure silence
        tail_f = min(len(stereo) // 8, int(0.080 * sample_rate))
        if tail_f > 4:
            fade = (0.5 * (1.0 + np.cos(np.linspace(0.0, np.pi, tail_f)))).astype(np.float32)
            stereo[-tail_f:] *= fade[:, None]
        pk2 = float(np.max(np.abs(stereo))) + 1e-6
        if pk2 > 0.90:
            stereo *= 0.90 / pk2
        return stereo.astype(np.float32)
