"""
Builds `assets/soundfonts/Virgo_Dark_Gothic_Orchestra.sf2` from real CC0 Versilian Studios
conservatory recordings (VSCO-2-CE & VCSL) tailored for dark, moody, gothic classical/medieval music:
  Prog 19  : Cathedral Pipe Organ  (VSCO-2-CE OrganQuiet)
  Prog 42  : Warm Cello Section    (VSCO-2-CE CelloEnsSusVib, cached)
  Prog 43  : Deep Solo Contrabass  (VSCO-2-CE ContrabassSusVB)
  Prog 46  : Concert Grand Harp    (VCSL Concert Harp)
  Prog 48  : Dark Chamber Violas   (VSCO-2-CE ViolaEnsSusVib, cached)
  Prog 116 : Deep Frame Drum       (VCSL Frame Drum, cached)
Pairs with `Ariannas_Violin.sf2` (bank=2, prog=40 'Violin Slow') for silky, warm solo violin lead.
"""
from __future__ import annotations

import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Dict, List, Tuple
from urllib.parse import quote

_PY_DIR = Path(__file__).resolve().parent
if str(_PY_DIR) not in sys.path:
    sys.path.insert(0, str(_PY_DIR))

from config import SAMPLE_RATE, SOUNDFONTS_DIR, ensure_workspace_dirs
from dsp.sf2_engine import SF2BuildPreset, SF2BuildZone, SF2SoundFont, write_sf2_file
from real_medieval_sf2_builder import (
    _extend_key_edges,
    _select_regions,
    condition_real_wav,
    download_cached,
    fetch_text,
    parse_sfz_text,
)

DARK_GOTHIC_SF2_PATH = SOUNDFONTS_DIR / "Virgo_Dark_Gothic_Orchestra.sf2"


def build_dark_gothic_sf2(force: bool = True) -> Path:
    ensure_workspace_dirs()
    if DARK_GOTHIC_SF2_PATH.exists() and not force:
        return DARK_GOTHIC_SF2_PATH

    print("1. Fetching CC0 Versilian SFZ manifests (Cathedral Organ, Contrabass, Concert Harp, Cello, Violas)...")
    sfz_specs = [
        ("organ", "sgossner/VSCO-2-CE", "SFZ", "OrganQuiet.sfz", ""),
        ("cello", "sgossner/VSCO-2-CE", "SFZ", "CelloEnsSusVib.sfz", ""),
        ("contrabass", "sgossner/VSCO-2-CE", "SFZ", "ContrabassSusVB.sfz", ""),
        ("viola", "sgossner/VSCO-2-CE", "SFZ", "ViolaEnsSusVib.sfz", ""),
        ("concert_harp", "sgossner/VCSL", "sfz", "Chordophones/Composite Chordophones/Concert Harp.sfz", "Chordophones/Composite Chordophones/"),
    ]
    ranges = {
        "organ": (36, 72),        # C2 .. C5 (dark cathedral register)
        "cello": (36, 65),        # C2 .. F4
        "contrabass": (28, 55),   # E1 .. G3 (deep rumbling orchestral bass!)
        "viola": (45, 68),        # A2 .. G#4 (dark rich chamber violas)
        "concert_harp": (36, 79), # C2 .. G5 (velvet orchestral Concert Harp)
    }

    parsed: Dict[str, List[Tuple[str, str, Dict[str, str]]]] = {}
    download_jobs: List[Tuple[str, str]] = []

    for key, repo, br, sfz_rel, wav_prefix in sfz_specs:
        url = f"https://raw.githubusercontent.com/{repo}/{br}/" + "/".join(quote(p) for p in sfz_rel.split("/"))
        txt = fetch_text(url)
        def_path, regs = parse_sfz_text(txt)
        lo, hi = ranges[key]
        selected = _select_regions(regs, lo, hi, dedupe_rr=True)

        if key == "cello":
            selected = [r for r in selected if "_v1_2" not in r["sample"]]
            for r in selected:
                r["_vlo"], r["_vhi"] = ("0", "62") if "_v1_" in r["sample"] else ("63", "127")
        elif key == "contrabass":
            # Keep single rich velocity layer or clean split
            by_k: Dict[int, List[Dict[str, str]]] = {}
            for r in selected:
                by_k.setdefault(int(r["_kcenter"]), []).append(r)
            cleaned = []
            for k in sorted(by_k.keys()):
                grp = by_k[k]
                # Prefer loudest/warmest single layer per pitch if uneven
                grp.sort(key=lambda x: int(x["_vhi"]))
                best = grp[-1]
                best["_vlo"], best["_vhi"] = "0", "127"
                cleaned.append(best)
            selected = cleaned
        elif key in ("organ", "concert_harp"):
            # One clean velocity layer per unique pitch (every 2nd pitch if >16 to stay compact & fast)
            by_k = {}
            for r in selected:
                by_k[int(r["_kcenter"])] = r
            ordered = [by_k[k] for k in sorted(by_k.keys())]
            if len(ordered) > 18:
                ordered = ordered[::2]
            for r in ordered:
                r["_vlo"], r["_vhi"] = "0", "127"
            selected = ordered

        items = []
        for r in selected:
            rel_wav = (wav_prefix + def_path + r["sample"]).replace("//", "/")
            items.append((repo, rel_wav, r))
            download_jobs.append((repo, rel_wav))
        parsed[key] = items
        print(f"   {key:14s}: {len(items):2d} real studio recordings selected")

    frame_drum_specs = [
        (36, 0, 37, "HDrumL_Hit_v3_rr1_Sum.wav", 0.90),
        (38, 38, 41, "HDrumL_Hand_rr1_Sum.wav", 0.84),
        (45, 42, 46, "HDrumL_HitMuted_v3_rr1_Sum.wav", 0.86),
        (48, 47, 49, "HDrumS_Hit_v3_rr1_Sum.wav", 0.82),
        (50, 50, 127, "HDrumS_Hand_v1_rr1_Sum.wav", 0.76),
    ]
    for _, _, _, wn, _ in frame_drum_specs:
        download_jobs.append(("sgossner/VCSL", f"Membranophones/Struck Membranophones/Frame Drum/{wn}"))

    unique_jobs = sorted(set(download_jobs))
    print(f"2. Fetching {len(unique_jobs)} real studio WAVs (reusing cached cello/viola/drum files)...")
    downloaded: Dict[Tuple[str, str], Path] = {}
    with ThreadPoolExecutor(max_workers=8) as ex:
        futs = {ex.submit(download_cached, repo, rel): (repo, rel) for repo, rel in unique_jobs}
        done = 0
        for fut in as_completed(futs):
            job = futs[fut]
            downloaded[job] = fut.result()
            done += 1
            if done % 20 == 0 or done == len(unique_jobs):
                print(f"   Ready {done}/{len(unique_jobs)}")

    def mk_zones(key: str, prefix: str, max_dur: float, att: float, rel: float, pre_ms: float = 24.0) -> List[SF2BuildZone]:
        zones: List[SF2BuildZone] = []
        for idx, (repo, rel_wav, r) in enumerate(parsed[key]):
            wav_p = downloaded[(repo, rel_wav)]
            vlo, vhi = int(r["_vlo"]), int(r["_vhi"])
            kc, klo, khi = int(r["_kcenter"]), int(r["_klo"]), int(r["_khi"])
            tune = int(round(float(r.get("tune", "0"))))
            off = int(float(r.get("offset", "0")))
            tpk = 0.68 if (vhi <= 70 and vlo == 0) else 0.84
            pcm = condition_real_wav(
                wav_p,
                max_duration_s=max_dur,
                sfz_offset=off,
                target_peak=tpk,
                trim_silence=True,
                pre_roll_ms=pre_ms,
                fade_out_ms=260.0,
            )
            zones.append(
                SF2BuildZone(
                    name=f"{prefix}_{kc}_{idx}",
                    samples_f32=pcm,
                    sample_rate=SAMPLE_RATE,
                    root_key=kc,
                    key_low=klo,
                    key_high=khi,
                    loop_mode=0,
                    attack_s=att,
                    decay_s=3.8,
                    sustain_level=0.96,
                    release_s=rel,
                    vel_low=vlo,
                    vel_high=vhi,
                    fine_tune=tune,
                )
            )
        return _extend_key_edges(zones)

    frame_zones: List[SF2BuildZone] = []
    for idx, (root, klo, khi, wn, tpk) in enumerate(frame_drum_specs):
        wav_p = downloaded[("sgossner/VCSL", f"Membranophones/Struck Membranophones/Frame Drum/{wn}")]
        pcm = condition_real_wav(wav_p, max_duration_s=2.4, target_peak=tpk, pre_roll_ms=6.0, fade_out_ms=120.0)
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
            )
        )

    presets = [
        SF2BuildPreset("Cathedral Organ", 0, 19, mk_zones("organ", "Org", 4.5, 0.08, 1.10, pre_ms=20.0)),
        SF2BuildPreset("Warm Cello Ens", 0, 42, mk_zones("cello", "Clo", 4.5, 0.03, 0.85, pre_ms=28.0)),
        SF2BuildPreset("Deep Contrabass", 0, 43, mk_zones("contrabass", "Cb", 4.5, 0.04, 0.90, pre_ms=28.0)),
        SF2BuildPreset("Concert Grand Harp", 0, 46, mk_zones("concert_harp", "CHrp", 3.8, 0.003, 1.60, pre_ms=8.0)),
        SF2BuildPreset("Dark Chamber Violas", 0, 48, mk_zones("viola", "Vla", 4.5, 0.05, 0.95, pre_ms=30.0)),
        SF2BuildPreset("Deep Frame Drum", 0, 116, frame_zones),
    ]

    out = write_sf2_file(DARK_GOTHIC_SF2_PATH, "Virgo Dark Gothic Orchestra (VSCO2/VCSL CC0)", presets)
    sf = SF2SoundFont(out)
    print(f"3. Built {out.name} ({out.stat().st_size/1e6:.1f} MB) with {len(sf.presets)} presets:")
    for p in sf.presets:
        bad = 0
        for k in range(36, 80):
            for v in (50, 100):
                if len([z for z in p.zones if z.key_low <= k <= z.key_high and z.vel_low <= v <= z.vel_high]) != 1:
                    bad += 1
        print(f"   Prog {p.program:3d} {p.name:22s}: {len(p.zones):2d} zones  bad_overlaps={bad}")
    return out


if __name__ == "__main__":
    build_dark_gothic_sf2(force=True)
