"""
Virgo Real Medieval & Classical Orchestra SoundFont Builder
===========================================================
Builds `assets/soundfonts/Virgo_Real_Medieval_Orchestra.sf2` directly from genuine,
conservatory-recorded CC0 1.0 Public Domain acoustic instruments:
  - Versilian Studios Chamber Orchestra 2 CE (`sgossner/VSCO-2-CE`)
  - Versilian Community Sample Library (`sgossner/VCSL`)

Presets compiled (all 100% real studio microphone recordings, zero synthetic oscillators):
  Bank 0, Prog  6 : Real Lute Harpsi   (VCSL English Harpsichord - Lute Stop)
  Bank 0, Prog 24 : Real Medieval Lute (VCSL Finger-Plucked Wooden Strumstick / Dulcimer)
  Bank 0, Prog 40 : Real Solo Violin   (VSCO-2-CE Solo Violin Arco Vibrato, 2 vel layers p/f)
  Bank 0, Prog 42 : Real Cello Ens     (VSCO-2-CE Cello Section SusVib, 2 vel layers v1/v3)
  Bank 0, Prog 46 : Real Celtic Harp   (VCSL Folk Harp, 2 vel layers v2/v3)
  Bank 0, Prog 48 : Real Chamber Str   (VSCO-2-CE Viola + Violin Section SusVib)
  Bank 0, Prog 74 : Real Baroque Flute (VCSL Baroque Alto Recorder SusVib)
  Bank 0, Prog 116: Real Frame Drum    (VCSL Large & Small Medieval Frame Drums)
"""
from __future__ import annotations

import math
import re
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Dict, List, Optional, Tuple
from urllib.parse import quote

import httpx
import numpy as np
import soundfile as sf
from scipy import signal

_PY_DIR = Path(__file__).resolve().parent
if str(_PY_DIR) not in sys.path:
    sys.path.insert(0, str(_PY_DIR))

from config import SAMPLE_RATE, SAMPLES_DIR, SOUNDFONTS_DIR, ensure_workspace_dirs
from dsp.sf2_engine import SF2BuildPreset, SF2BuildZone, SF2SoundFont, write_sf2_file

REAL_MEDIEVAL_SF2_PATH = SOUNDFONTS_DIR / "Virgo_Real_Medieval_Orchestra.sf2"
CACHE_DIR = SAMPLES_DIR / "vsco_medieval_cache"

NOTE_SEMI = {
    "c": 0, "c#": 1, "db": 1, "d": 2, "d#": 3, "eb": 3, "e": 4, "f": 5,
    "f#": 6, "gb": 6, "g": 7, "g#": 8, "ab": 8, "a": 9, "a#": 10, "bb": 10, "b": 11,
}


def parse_sfz_note(tok: str) -> int:
    tok = tok.strip().lower()
    if tok.lstrip("-").isdigit():
        return int(tok)
    m = re.match(r"^([a-g][#b]?)(-?\d+)$", tok)
    if not m:
        raise ValueError(f"Unrecognized SFZ note token: {tok}")
    return (int(m.group(2)) + 1) * 12 + NOTE_SEMI[m.group(1)]


def parse_sfz_text(sfz_text: str) -> Tuple[str, List[Dict[str, str]]]:
    """Minimal reliable SFZ parser returning (default_path, list of region dicts)."""
    default_path = ""
    global_ops: Dict[str, str] = {}
    group_ops: Dict[str, str] = {}
    regions: List[Dict[str, str]] = []
    cur_section = ""
    cur_region: Optional[Dict[str, str]] = None

    def flush():
        nonlocal cur_region
        if cur_region is not None and "sample" in cur_region:
            merged = {**global_ops, **group_ops, **cur_region}
            regions.append(merged)
        cur_region = None

    for raw_line in sfz_text.splitlines():
        line = raw_line.split("//", 1)[0].strip()
        if not line:
            continue
        # Handle section headers
        while line.startswith("<"):
            end_b = line.find(">")
            if end_b < 0:
                break
            sec = line[1:end_b].strip().lower()
            line = line[end_b + 1 :].strip()
            if sec == "region":
                flush()
                cur_section = "region"
                cur_region = {}
            elif sec == "group":
                flush()
                cur_section = "group"
                group_ops = {}
            elif sec == "global":
                flush()
                cur_section = "global"
            elif sec == "control":
                flush()
                cur_section = "control"
            else:
                flush()
                cur_section = sec

        if not line:
            continue

        # Special case: sample= or default_path= may contain spaces until end of line
        if line.startswith("default_path="):
            default_path = line[len("default_path=") :].strip().replace("\\", "/")
            continue
        if line.startswith("sample="):
            val = line[len("sample=") :].strip().replace("\\", "/")
            if cur_section == "region" and cur_region is not None:
                cur_region["sample"] = val
            continue

        # Parse space-separated key=value pairs (while preserving sample= if mid-line)
        s_idx = line.find("sample=")
        if s_idx >= 0:
            before = line[:s_idx].strip()
            sample_val = line[s_idx + len("sample=") :].strip().replace("\\", "/")
            pairs = re.findall(r"([a-zA-Z0-9_]+)=([^\s]+)", before)
            pairs.append(("sample", sample_val))
        else:
            pairs = re.findall(r"([a-zA-Z0-9_]+)=([^\s]+)", line)

        for k, v in pairs:
            kl = k.lower()
            if cur_section == "global":
                global_ops[kl] = v
            elif cur_section == "group":
                group_ops[kl] = v
            elif cur_section == "region" and cur_region is not None:
                cur_region[kl] = v

    flush()
    return default_path, regions


def fetch_text(url: str) -> str:
    r = httpx.get(url, timeout=30.0, follow_redirects=True, headers={"User-Agent": "VirgoDAW/1.0"})
    r.raise_for_status()
    return r.text


def download_cached(repo: str, rel_path: str) -> Path:
    """Download a raw WAV from GitHub into local cache if not already present."""
    clean_rel = rel_path.replace("\\", "/").lstrip("/")
    local_path = CACHE_DIR / repo.replace("/", "_") / clean_rel
    if local_path.exists() and local_path.stat().st_size > 1000:
        return local_path
    local_path.parent.mkdir(parents=True, exist_ok=True)
    url = f"https://raw.githubusercontent.com/{repo}/master/" + "/".join(quote(p) for p in clean_rel.split("/"))
    r = httpx.get(url, timeout=45.0, follow_redirects=True, headers={"User-Agent": "VirgoDAW/1.0"})
    r.raise_for_status()
    local_path.write_bytes(r.content)
    return local_path


def condition_real_wav(
    wav_path: Path,
    max_duration_s: float,
    sfz_offset: int = 0,
    target_peak: float = 0.80,
    trim_silence: bool = True,
    pre_roll_ms: float = 20.0,
    fade_out_ms: float = 180.0,
) -> np.ndarray:
    """
    Load a real studio WAV recording, resample cleanly to 44100 Hz, fold stereo -> mono,
    trim dead leading room silence while keeping authentic bow/pluck attack, and normalize gently.
    """
    data, sr = sf.read(str(wav_path), dtype="float32", always_2d=True)
    # Phase-safe stereo -> mono fold
    if data.shape[1] >= 2:
        l, r = data[:, 0], data[:, 1]
        corr = float(np.dot(l, r) / (np.linalg.norm(l) * np.linalg.norm(r) + 1e-12))
        mono = (0.5 * (l + r)) if corr >= -0.2 else l.copy()
    else:
        mono = data[:, 0].copy()

    # Apply SFZ offset first
    if sfz_offset > 0 and sfz_offset < len(mono) - 1024:
        mono = mono[sfz_offset:]

    # Resample to 44100 Hz if needed
    if sr != SAMPLE_RATE:
        g = math.gcd(int(sr), SAMPLE_RATE)
        mono = signal.resample_poly(mono.astype(np.float64), SAMPLE_RATE // g, int(sr) // g).astype(np.float32)

    # Remove tiny DC offset
    mono = mono - float(np.mean(mono))
    peak = float(np.max(np.abs(mono)))
    if peak < 1e-6:
        return np.zeros(SAMPLE_RATE // 2, dtype=np.float32)

    # Trim dead leading silence up to -40 dB of peak minus natural attack pre-roll
    if trim_silence:
        thresh = peak * (10.0 ** (-38.0 / 20.0))
        above = np.flatnonzero(np.abs(mono) >= thresh)
        if len(above) > 0:
            pre_n = int(pre_roll_ms * 0.001 * SAMPLE_RATE)
            start_i = max(0, int(above[0]) - pre_n)
            mono = mono[start_i:]

    # Limit length cleanly (for sustained orchestral notes, 3.8-4.2s covers slow 72 BPM legato naturally)
    max_n = int(max_duration_s * SAMPLE_RATE)
    if len(mono) > max_n:
        mono = mono[:max_n].copy()
        fo = min(len(mono) // 4, int(fade_out_ms * 0.001 * SAMPLE_RATE))
        if fo > 8:
            mono[-fo:] *= np.linspace(1.0, 0.0, fo, dtype=np.float32)

    # Micro 4ms fade-in so start never clicks
    fi = min(len(mono) // 8, int(0.004 * SAMPLE_RATE))
    if fi > 2:
        mono[:fi] *= np.linspace(0.0, 1.0, fi, dtype=np.float32)

    # Normalize to target_peak (preserves natural internal bow dynamics!)
    pk2 = float(np.max(np.abs(mono)))
    if pk2 > 1e-6:
        mono = (mono * (target_peak / pk2)).astype(np.float32)

    return np.clip(mono, -0.98, 0.98).astype(np.float32)


def _select_regions(
    regions: List[Dict[str, str]],
    min_key: int,
    max_key: int,
    dedupe_rr: bool = True,
) -> List[Dict[str, str]]:
    """Filter SFZ regions to a concert range and pick first round-robin per (key, vel) slot."""
    out: List[Dict[str, str]] = []
    seen = set()
    for r in regions:
        if dedupe_rr and r.get("seq_position", "1") != "1":
            continue
        kcenter = parse_sfz_note(r.get("pitch_keycenter", r.get("key", "60")))
        klo = parse_sfz_note(r.get("lokey", r.get("key", str(kcenter))))
        khi = parse_sfz_note(r.get("hikey", r.get("key", str(kcenter))))
        if khi < min_key or klo > max_key:
            continue
        vlo = int(r.get("lovel", r.get("xfin_lovel", "0")))
        vhi = int(r.get("hivel", r.get("xfout_hivel", "127")))
        # Handle FolkHarp xfout/xfin crossfade convention cleanly into 2 crisp vel layers
        if "xfout_lovel" in r and "lovel" not in r:
            vlo, vhi = 0, 84
        elif "xfin_lovel" in r and "lovel" not in r:
            vlo, vhi = 85, 127
        sig = (kcenter, klo, khi, vlo, vhi)
        if sig in seen:
            continue
        seen.add(sig)
        rr = dict(r)
        rr["_kcenter"] = str(kcenter)
        rr["_klo"] = str(klo)
        rr["_khi"] = str(khi)
        rr["_vlo"] = str(vlo)
        rr["_vhi"] = str(vhi)
        out.append(rr)
    return out


def _extend_key_edges(zones: List[SF2BuildZone]) -> List[SF2BuildZone]:
    """Ensure every velocity layer tiles 0..127 cleanly with zero gaps and zero overlaps."""
    by_vel: Dict[Tuple[int, int], List[SF2BuildZone]] = {}
    for z in zones:
        by_vel.setdefault((z.vel_low, z.vel_high), []).append(z)
    out: List[SF2BuildZone] = []
    for _, grp in by_vel.items():
        # Deduplicate same root_key inside a velocity layer
        uniq: Dict[int, SF2BuildZone] = {}
        for z in grp:
            uniq.setdefault(z.root_key, z)
        ordered = [uniq[k] for k in sorted(uniq.keys())]
        for i, z in enumerate(ordered):
            z.key_low = 0 if i == 0 else ((ordered[i - 1].root_key + z.root_key) // 2) + 1
            z.key_high = 127 if i == len(ordered) - 1 else (z.root_key + ordered[i + 1].root_key) // 2
        out.extend(ordered)
    return out


def build_real_medieval_orchestra_sf2(force: bool = True) -> Path:
    ensure_workspace_dirs()
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    if REAL_MEDIEVAL_SF2_PATH.exists() and not force:
        return REAL_MEDIEVAL_SF2_PATH

    print("1. Fetching official CC0 Versilian Studios SFZ manifests...")
    sfz_specs = [
        # (key, repo, sfz_branch, sfz_rel_path, wav_prefix)
        ("violin", "sgossner/VSCO-2-CE", "SFZ", "SViolinVib.sfz", ""),
        ("cello", "sgossner/VSCO-2-CE", "SFZ", "CelloEnsSusVib.sfz", ""),
        ("viola", "sgossner/VSCO-2-CE", "SFZ", "ViolaEnsSusVib.sfz", ""),
        ("vln_ens", "sgossner/VSCO-2-CE", "SFZ", "ViolinEnsSusVib.sfz", ""),
        ("harp", "sgossner/VCSL", "sfz", "Chordophones/Composite Chordophones/Folk Harp.sfz", "Chordophones/Composite Chordophones/"),
        ("lute", "sgossner/VCSL", "sfz", "Chordophones/Composite Chordophones/Strumstick.sfz", "Chordophones/Composite Chordophones/"),
        ("harpsi", "sgossner/VCSL", "sfz", "Chordophones/Zithers/Harpsichord, English - Lute.sfz", "Chordophones/Zithers/"),
        ("recorder", "sgossner/VCSL", "sfz", "Aerophones/Edge-blown Aerophones/Baroque Alto Recorder - SusVib.sfz", "Aerophones/Edge-blown Aerophones/"),
    ]

    parsed: Dict[str, List[Tuple[str, str, Dict[str, str]]]] = {}
    download_jobs: List[Tuple[str, str]] = []

    ranges = {
        "violin": (55, 86),     # G3 .. D6 (full solo violin singing range!)
        "cello": (36, 65),      # C2 .. F4
        "viola": (45, 65),      # A2 .. F4 (lower/mid chamber strings)
        "vln_ens": (66, 86),    # F#4 .. D6 (upper chamber strings)
        "harp": (36, 86),       # C2 .. D6
        "lute": (45, 79),       # A2 .. G5
        "harpsi": (41, 79),     # F2 .. G5
        "recorder": (62, 86),   # D4 .. D6
    }

    for key, repo, br, sfz_rel, wav_prefix in sfz_specs:
        url = f"https://raw.githubusercontent.com/{repo}/{br}/" + "/".join(quote(p) for p in sfz_rel.split("/"))
        txt = fetch_text(url)
        def_path, regs = parse_sfz_text(txt)
        lo, hi = ranges[key]
        selected = _select_regions(regs, lo, hi, dedupe_rr=True)
        # Clean Cello soft layer: drop secondary v1_2 split so soft layer is uniformly 0..62
        if key == "cello":
            selected = [r for r in selected if "_v1_2" not in r["sample"]]
            for r in selected:
                if "_v1_" in r["sample"]:
                    r["_vlo"], r["_vhi"] = "0", "62"
                else:
                    r["_vlo"], r["_vhi"] = "63", "127"
        # Keep strumstick compact: merge vl1 (0..78) & vl3 (79..127) (2 crisp dynamic layers!)
        if key == "lute":
            selected = [r for r in selected if "_vl2_" not in r["sample"]]
            for r in selected:
                if "_vl1_" in r["sample"]:
                    r["_vlo"], r["_vhi"] = "0", "78"
                else:
                    r["_vlo"], r["_vhi"] = "79", "127"
        # Keep harp compact: take every 2nd pitch if > 24 regions so SF2 stays lightweight & snappy
        if key == "harp" and len(selected) > 28:
            by_v: Dict[str, List[Dict[str, str]]] = {}
            for r in selected:
                by_v.setdefault(r["_vlo"], []).append(r)
            trimmed = []
            for vgrp in by_v.values():
                vgrp.sort(key=lambda x: int(x["_kcenter"]))
                trimmed.extend(vgrp[::2] if len(vgrp) > 14 else vgrp)
            selected = trimmed
        # Keep English Lute Harpsichord compact (~10 unique non-overlapping pitches)
        if key == "harpsi":
            by_k: Dict[int, Dict[str, str]] = {}
            for r in selected:
                by_k.setdefault(int(r["_kcenter"]), r)
            selected = [by_k[k] for k in sorted(by_k.keys())[::2]]

        items = []
        for r in selected:
            rel_wav = (wav_prefix + def_path + r["sample"]).replace("//", "/")
            items.append((repo, rel_wav, r))
            download_jobs.append((repo, rel_wav))
        parsed[key] = items
        print(f"   {key:10s}: {len(items):2d} real studio recordings selected")

    # Also download 6 real medieval Frame Drum studio recordings from VCSL!
    frame_drum_specs = [
        # (midi_note, key_low, key_high, wav_name, target_peak)
        (36, 0, 37, "HDrumL_Hit_v3_rr1_Sum.wav", 0.90),       # Deep resonant frame drum beat
        (38, 38, 41, "HDrumL_Hand_rr1_Sum.wav", 0.84),        # Open palm slap
        (45, 42, 46, "HDrumL_HitMuted_v3_rr1_Sum.wav", 0.86), # Muted low bodhran thump
        (48, 47, 49, "HDrumS_Hit_v3_rr1_Sum.wav", 0.82),      # Smaller medieval hand drum
        (50, 50, 127, "HDrumS_Hand_v1_rr1_Sum.wav", 0.76),    # Soft rim/hand accent
    ]
    for _, _, _, wn, _ in frame_drum_specs:
        download_jobs.append(("sgossner/VCSL", f"Membranophones/Struck Membranophones/Frame Drum/{wn}"))

    # Deduplicate and download all WAVs in parallel
    unique_jobs = sorted(set(download_jobs))
    print(f"2. Downloading {len(unique_jobs)} CC0 real acoustic WAV files (cached locally)...")
    downloaded: Dict[Tuple[str, str], Path] = {}
    with ThreadPoolExecutor(max_workers=8) as ex:
        fut_map = {ex.submit(download_cached, repo, rel): (repo, rel) for repo, rel in unique_jobs}
        done_cnt = 0
        for fut in as_completed(fut_map):
            job = fut_map[fut]
            downloaded[job] = fut.result()
            done_cnt += 1
            if done_cnt % 25 == 0 or done_cnt == len(unique_jobs):
                print(f"   Downloaded {done_cnt}/{len(unique_jobs)}")

    print("3. Conditioning real studio recordings & compiling SF2 2.01 SoundFont...")

    def build_zones_from_key(
        key: str,
        prefix: str,
        max_dur_s: float,
        attack_s: float,
        release_s: float,
        pre_roll_ms: float = 22.0,
        soft_peak: float = 0.68,
        loud_peak: float = 0.84,
    ) -> List[SF2BuildZone]:
        zones: List[SF2BuildZone] = []
        for idx, (repo, rel_wav, r) in enumerate(parsed[key]):
            wav_p = downloaded[(repo, rel_wav)]
            vlo = int(r["_vlo"])
            vhi = int(r["_vhi"])
            kcenter = int(r["_kcenter"])
            klo = int(r["_klo"])
            khi = int(r["_khi"])
            tune = int(round(float(r.get("tune", "0"))))
            sfz_off = int(float(r.get("offset", "0")))
            is_soft = vhi <= 84 and vlo == 0
            tpk = soft_peak if is_soft else loud_peak
            pcm = condition_real_wav(
                wav_p,
                max_duration_s=max_dur_s,
                sfz_offset=sfz_off,
                target_peak=tpk,
                trim_silence=True,
                pre_roll_ms=pre_roll_ms,
                fade_out_ms=220.0,
            )
            zones.append(
                SF2BuildZone(
                    name=f"{prefix}_{kcenter}_{idx}",
                    samples_f32=pcm,
                    sample_rate=SAMPLE_RATE,
                    root_key=kcenter,
                    key_low=klo,
                    key_high=khi,
                    loop_start=0,
                    loop_end=0,
                    loop_mode=0,
                    attack_s=attack_s,
                    decay_s=3.5,
                    sustain_level=0.96,
                    release_s=release_s,
                    pan=0.0,
                    vel_low=vlo,
                    vel_high=vhi,
                    fine_tune=tune,
                    attenuation_db=0.0,
                )
            )
        return _extend_key_edges(zones)

    # Combine Viola (low/mid) + Violin Section (upper) cleanly into Real Chamber Strings
    chamber_zones_raw = (
        build_zones_from_key("viola", "Vla", 4.0, 0.045, 0.85, pre_roll_ms=30.0, soft_peak=0.66, loud_peak=0.80)
        + build_zones_from_key("vln_ens", "Vle", 4.0, 0.045, 0.85, pre_roll_ms=30.0, soft_peak=0.66, loud_peak=0.80)
    )
    # Re-split cleanly around F4 (MIDI 65/66) so Viola & Violin don't overlap identically
    chamber_zones: List[SF2BuildZone] = []
    for z in chamber_zones_raw:
        if z.name.startswith("Vla_"):
            z.key_high = min(z.key_high, 65)
            if z.key_low <= z.key_high:
                chamber_zones.append(z)
        else:
            z.key_low = max(z.key_low, 66)
            if z.key_low <= z.key_high:
                chamber_zones.append(z)
    chamber_zones = _extend_key_edges(chamber_zones)

    # Frame Drum preset zones (real studio recordings mapped to MIDI 36, 38, 45, 48, 50)
    frame_zones: List[SF2BuildZone] = []
    for idx, (root, klo, khi, wn, tpk) in enumerate(frame_drum_specs):
        wav_p = downloaded[("sgossner/VCSL", f"Membranophones/Struck Membranophones/Frame Drum/{wn}")]
        pcm = condition_real_wav(
            wav_p,
            max_duration_s=2.4,
            sfz_offset=0,
            target_peak=tpk,
            trim_silence=True,
            pre_roll_ms=6.0,
            fade_out_ms=120.0,
        )
        frame_zones.append(
            SF2BuildZone(
                name=f"Frm_{root}_{idx}",
                samples_f32=pcm,
                sample_rate=SAMPLE_RATE,
                root_key=root,
                key_low=klo,
                key_high=khi,
                loop_mode=0,
                attack_s=0.002,
                decay_s=2.4,
                sustain_level=0.95,
                release_s=1.4,
                vel_low=0,
                vel_high=127,
            )
        )

    presets = [
        SF2BuildPreset(
            name="Real Lute Harpsi",
            bank=0,
            program=6,
            zones=build_zones_from_key("harpsi", "HrpL", 2.8, 0.003, 0.9, pre_roll_ms=8.0, soft_peak=0.74, loud_peak=0.80),
        ),
        SF2BuildPreset(
            name="Real Medieval Lute",
            bank=0,
            program=24,
            zones=build_zones_from_key("lute", "Lut", 2.8, 0.003, 1.1, pre_roll_ms=8.0, soft_peak=0.72, loud_peak=0.84),
        ),
        SF2BuildPreset(
            name="Real Solo Violin",
            bank=0,
            program=40,
            zones=build_zones_from_key("violin", "SVln", 4.2, 0.015, 0.58, pre_roll_ms=26.0, soft_peak=0.70, loud_peak=0.86),
        ),
        SF2BuildPreset(
            name="Real Cello Ens",
            bank=0,
            program=42,
            zones=build_zones_from_key("cello", "Clo", 4.2, 0.025, 0.68, pre_roll_ms=28.0, soft_peak=0.68, loud_peak=0.84),
        ),
        SF2BuildPreset(
            name="Real Celtic Harp",
            bank=0,
            program=46,
            zones=build_zones_from_key("harp", "FHrp", 3.4, 0.003, 1.4, pre_roll_ms=8.0, soft_peak=0.72, loud_peak=0.84),
        ),
        SF2BuildPreset(
            name="Real Chamber Str",
            bank=0,
            program=48,
            zones=chamber_zones,
        ),
        SF2BuildPreset(
            name="Real Baroque Flute",
            bank=0,
            program=74,
            zones=build_zones_from_key("recorder", "Rec", 3.4, 0.015, 0.42, pre_roll_ms=16.0, soft_peak=0.74, loud_peak=0.82),
        ),
        SF2BuildPreset(
            name="Real Frame Drum",
            bank=0,
            program=116,
            zones=frame_zones,
        ),
    ]

    out_path = write_sf2_file(REAL_MEDIEVAL_SF2_PATH, "Virgo Real Medieval Orchestra (VSCO2/VCSL CC0)", presets)
    sf_check = SF2SoundFont(out_path)
    mb = out_path.stat().st_size / (1024 * 1024)
    print(f"4. SUCCESS! Built {out_path.name} ({mb:.1f} MB) with {len(sf_check.presets)} real recorded presets:")
    for p in sf_check.list_presets():
        print(f"   Bank {p['bank']} Prog {p['program']:3d} -> {p['name']}")
    return out_path


if __name__ == "__main__":
    build_real_medieval_orchestra_sf2(force=True)
