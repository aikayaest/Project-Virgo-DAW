#!/usr/bin/env python3
"""
Virgo DAW — Automatic Extras Downloader & Asset Builder
=======================================================
Downloads and/or builds all large non-Git runtime assets on a fresh machine:
  1. 8 Starter WAV Drum Kits + AetherStudio_GM_Starter.sf2 (synthesized locally)
  2. CHiAKi Neural DiffSinger Voicebank (downloaded from official Hugging Face)
  3. Real Conservatory Orchestral SoundFonts:
       - Virgo_Real_Medieval_Orchestra.sf2 (GitHub Release or built from CC0 VSCO-2-CE/VCSL)
       - Virgo_Dark_Gothic_Orchestra.sf2   (GitHub Release or built from CC0 VSCO-2-CE/VCSL)
       - Ariannas_Violin.sf2               (GitHub Release if published, optional CC0)

Usage:
  python scripts/download_extras.py
  python scripts/download_extras.py --skip-voicebank
  python scripts/download_extras.py --skip-orchestra
  python scripts/download_extras.py --force
"""
from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PYTHON_DIR = ROOT / "python"
ASSETS_DIR = ROOT / "assets"
VOICEBANKS_DIR = ASSETS_DIR / "voicebanks"
CHIAKI_DIR = VOICEBANKS_DIR / "Chiaki"
SOUNDFONTS_DIR = ASSETS_DIR / "soundfonts"
KITS_DIR = ASSETS_DIR / "samples" / "kits"
SFX_DIR = ASSETS_DIR / "sfx"

# Official upstream Hugging Face mirror for CHiAKi DiffSinger voicebank
CHIAKI_URL = os.environ.get(
    "VIRGO_CHIAKI_URL",
    "https://huggingface.co/chiakic/chiaki-diffsinger/resolve/main/Chiaki.zip",
)

# Optional GitHub Releases base URL for prebuilt CC0 SoundFonts
GITHUB_REPO = os.environ.get("VIRGO_GITHUB_REPO", "aikayaest/Project-Virgo-DAW")
DEFAULT_RELEASE_TAG = os.environ.get("VIRGO_ASSETS_TAG", "assets-v1")


def _print_banner(title: str) -> None:
    print(f"\n{'=' * 64}")
    print(f"  {title}")
    print(f"{'=' * 64}")


def _download_file(url: str, dest: Path, label: str) -> bool:
    """Stream-download a URL to dest with live progress. Returns True on success."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "VirgoDAW-Setup/1.0 (+https://github.com/aikayaest/Project-Virgo-DAW)"},
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            total = int(resp.headers.get("Content-Length") or 0)
            downloaded = 0
            chunk_size = 256 * 1024
            last_pct = -1
            with tmp.open("wb") as f:
                while True:
                    chunk = resp.read(chunk_size)
                    if not chunk:
                        break
                    f.write(chunk)
                    downloaded += len(chunk)
                    if total > 0:
                        pct = int(downloaded * 100 / total)
                        if pct != last_pct and (pct % 5 == 0 or pct == 100):
                            mb_done = downloaded / (1024 * 1024)
                            mb_tot = total / (1024 * 1024)
                            print(f"  [{label}] {pct:3d}% ({mb_done:.1f} / {mb_tot:.1f} MB)", flush=True)
                            last_pct = pct
                    else:
                        if downloaded % (5 * 1024 * 1024) < chunk_size:
                            print(f"  [{label}] {downloaded / (1024 * 1024):.1f} MB downloaded...", flush=True)
        tmp.replace(dest)
        return True
    except urllib.error.HTTPError as exc:
        if tmp.exists():
            tmp.unlink(missing_ok=True)
        print(f"  [{label}] HTTP {exc.code} from {url}")
        return False
    except Exception as exc:
        if tmp.exists():
            tmp.unlink(missing_ok=True)
        print(f"  [{label}] Download failed: {exc}")
        return False


def ensure_starter_kits_and_sf2(force: bool = False) -> None:
    _print_banner("1/3 Starter WAV Drum Kits (8 Kits) + Starter GM SoundFont")
    starter_sf2 = SOUNDFONTS_DIR / "AetherStudio_GM_Starter.sf2"
    existing_kits = list(KITS_DIR.glob("*/*.wav")) if KITS_DIR.exists() else []
    if not force and starter_sf2.exists() and len(existing_kits) >= 24:
        print(f"  Already present ({len(existing_kits)} WAV samples + {starter_sf2.name}). Skipping.")
        return

    print("  Synthesizing 8 studio drum kits and starter GM SoundFont locally...")
    sys.path.insert(0, str(PYTHON_DIR))
    import asset_generator  # type: ignore

    asset_generator.ensure_all_assets(force=force)
    print("  Starter drum kits and GM SoundFont ready.")


def ensure_chiaki_voicebank(force: bool = False) -> None:
    _print_banner("2/3 CHiAKi Neural DiffSinger Voicebank (EN / JA / TR + 25 langs)")
    marker = CHIAKI_DIR / "dsconfig.yaml"
    if not force and marker.exists():
        print(f"  Already installed at {CHIAKI_DIR}. Skipping.")
        return

    VOICEBANKS_DIR.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="virgo_chiaki_") as tmpdir:
        zip_path = Path(tmpdir) / "Chiaki.zip"
        print(f"  Downloading official CHiAKi voicebank from:\n    {CHIAKI_URL}")
        ok = _download_file(CHIAKI_URL, zip_path, "CHiAKi")
        if not ok:
            print(
                "  WARNING: Could not download CHiAKi automatically.\n"
                "  You can download Chiaki.zip manually from https://chiaki.ch or\n"
                "  https://huggingface.co/chiakic/chiaki-diffsinger and extract it to:\n"
                f"    {CHIAKI_DIR}"
            )
            return

        print("  Extracting CHiAKi voicebank...")
        extract_dir = Path(tmpdir) / "extracted"
        extract_dir.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(zip_path, "r") as zf:
            zf.extractall(extract_dir)

        # Locate the folder containing dsconfig.yaml (handles nested Chiaki/ or flat zip)
        found_cfg = next(extract_dir.rglob("dsconfig.yaml"), None)
        if found_cfg is None:
            print("  WARNING: Extracted archive did not contain dsconfig.yaml; please inspect manually.")
            return

        source_root = found_cfg.parent
        if CHIAKI_DIR.exists():
            shutil.rmtree(CHIAKI_DIR)
        shutil.copytree(source_root, CHIAKI_DIR)
        print(f"  CHiAKi Neural DiffSinger voicebank installed to {CHIAKI_DIR}")


def _release_url(filename: str, tag: str) -> str:
    return f"https://github.com/{GITHUB_REPO}/releases/download/{tag}/{filename}"


def ensure_orchestral_soundfonts(release_tag: str, force: bool = False) -> None:
    _print_banner("3/3 Conservatory Orchestral SoundFonts (CC0 Public Domain)")
    SOUNDFONTS_DIR.mkdir(parents=True, exist_ok=True)

    # 1. Virgo_Real_Medieval_Orchestra.sf2
    medieval_sf2 = SOUNDFONTS_DIR / "Virgo_Real_Medieval_Orchestra.sf2"
    if not force and medieval_sf2.exists():
        print(f"  Already present: {medieval_sf2.name}")
    else:
        print("  Fetching Virgo_Real_Medieval_Orchestra.sf2...")
        if not _download_file(_release_url(medieval_sf2.name, release_tag), medieval_sf2, "Medieval SF2"):
            print("  GitHub Release asset not found; building directly from CC0 Versilian Studios (VSCO-2-CE & VCSL)...")
            res = subprocess.run(
                [sys.executable, str(PYTHON_DIR / "real_medieval_sf2_builder.py")],
                cwd=str(ROOT),
                check=False,
            )
            if res.returncode != 0:
                print("  WARNING: real_medieval_sf2_builder.py failed; you can re-run it later.")

    # 2. Virgo_Dark_Gothic_Orchestra.sf2
    gothic_sf2 = SOUNDFONTS_DIR / "Virgo_Dark_Gothic_Orchestra.sf2"
    if not force and gothic_sf2.exists():
        print(f"  Already present: {gothic_sf2.name}")
    else:
        print("  Fetching Virgo_Dark_Gothic_Orchestra.sf2...")
        if not _download_file(_release_url(gothic_sf2.name, release_tag), gothic_sf2, "Gothic SF2"):
            print("  GitHub Release asset not found; building directly from CC0 Versilian Studios...")
            res = subprocess.run(
                [sys.executable, str(PYTHON_DIR / "dark_gothic_sf2_builder.py")],
                cwd=str(ROOT),
                check=False,
            )
            if res.returncode != 0:
                print("  WARNING: dark_gothic_sf2_builder.py failed; you can re-run it later.")

    # 3. Ariannas_Violin.sf2 (optional CC0 solo violin)
    arianna_sf2 = SOUNDFONTS_DIR / "Ariannas_Violin.sf2"
    if not force and arianna_sf2.exists():
        print(f"  Already present: {arianna_sf2.name}")
    else:
        print("  Fetching Ariannas_Violin.sf2 (optional CC0 solo violin)...")
        if not _download_file(_release_url(arianna_sf2.name, release_tag), arianna_sf2, "Arianna Violin"):
            print(
                "  NOTE: Ariannas_Violin.sf2 is optional and not yet published in GitHub Releases.\n"
                "  You can download it free (CC0) from https://musical-artifacts.com/artifacts/1253\n"
                f"  and drop it into {SOUNDFONTS_DIR}"
            )


def ensure_empty_user_dirs() -> None:
    for d in (
        ROOT / "projects",
        ROOT / "exports",
        SFX_DIR,
        ASSETS_DIR / "samples" / "user",
    ):
        d.mkdir(parents=True, exist_ok=True)


def main() -> int:
    parser = argparse.ArgumentParser(description="Download and build Virgo DAW extras.")
    parser.add_argument("--skip-voicebank", action="store_true", help="Skip downloading CHiAKi DiffSinger voicebank (~490 MB)")
    parser.add_argument("--skip-orchestra", action="store_true", help="Skip downloading/building orchestral SoundFonts")
    parser.add_argument("--release-tag", default=DEFAULT_RELEASE_TAG, help="GitHub Release tag for prebuilt SoundFont assets")
    parser.add_argument("--force", action="store_true", help="Re-download / rebuild assets even if already present")
    args = parser.parse_args()

    ensure_empty_user_dirs()
    ensure_starter_kits_and_sf2(force=args.force)

    if not args.skip_voicebank:
        ensure_chiaki_voicebank(force=args.force)
    else:
        print("\n  Skipping CHiAKi voicebank (--skip-voicebank).")

    if not args.skip_orchestra:
        ensure_orchestral_soundfonts(release_tag=args.release_tag, force=args.force)
    else:
        print("\n  Skipping orchestral SoundFonts (--skip-orchestra).")

    _print_banner("Virgo DAW Extras Setup Complete!")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
