from __future__ import annotations

import math
import struct
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np

# SoundFont 2.01 Generator IDs
GEN_START_ADDRS_OFFSET = 0
GEN_END_ADDRS_OFFSET = 1
GEN_STARTLOOP_ADDRS_OFFSET = 2
GEN_ENDLOOP_ADDRS_OFFSET = 3
GEN_PAN = 17
GEN_ATTACK_VOL_ENV = 34
GEN_DECAY_VOL_ENV = 36
GEN_SUSTAIN_VOL_ENV = 37
GEN_RELEASE_VOL_ENV = 38
GEN_INSTRUMENT = 41
GEN_KEY_RANGE = 43
GEN_VEL_RANGE = 44
GEN_INITIAL_ATTENUATION = 48
GEN_COARSE_TUNE = 51
GEN_FINE_TUNE = 52
GEN_SAMPLE_ID = 53
GEN_SAMPLE_MODES = 54
GEN_OVERRIDING_ROOT_KEY = 58


def timecents_to_seconds(tc: int) -> float:
    if tc <= -12000:
        return 0.001
    return float(2.0 ** (tc / 1200.0))


def seconds_to_timecents(sec: float) -> int:
    sec = max(0.001, sec)
    return max(-12000, min(8000, int(round(1200.0 * math.log2(sec)))))


@dataclass
class SF2SampleHeader:
    name: str
    start: int
    end: int
    start_loop: int
    end_loop: int
    sample_rate: int
    original_pitch: int
    pitch_correction: int
    sample_link: int
    sample_type: int


@dataclass
class SF2Zone:
    sample_idx: int
    key_low: int = 0
    key_high: int = 127
    vel_low: int = 0
    vel_high: int = 127
    root_key: Optional[int] = None
    coarse_tune: int = 0
    fine_tune: int = 0
    loop_mode: int = 0
    attack_s: float = 0.005
    decay_s: float = 0.5
    sustain_level: float = 0.85
    release_s: float = 0.25
    pan: float = 0.0
    attenuation_db: float = 0.0
    start_offset: int = 0
    end_offset: int = 0
    startloop_offset: int = 0
    endloop_offset: int = 0


@dataclass
class SF2Preset:
    name: str
    program: int
    bank: int
    zones: List[SF2Zone] = field(default_factory=list)


class SF2SoundFont:
    """Spec-compliant pure-Python SoundFont 2.01 (.sf2) parser & polyphonic renderer."""

    def __init__(self, path: Path | str):
        self.path = Path(path)
        self.name: str = self.path.stem
        self.samples_pcm: np.ndarray = np.zeros(0, dtype=np.float32)
        self.sample_headers: List[SF2SampleHeader] = []
        self.presets: List[SF2Preset] = []
        self._preset_map: Dict[Tuple[int, int], SF2Preset] = {}
        self._parse()

    def _parse(self) -> None:
        data = self.path.read_bytes()
        if len(data) < 12 or data[0:4] != b"RIFF" or data[8:12] != b"sfbk":
            raise ValueError(f"Not a valid SoundFont 2 (.sf2) file: {self.path}")

        pos = 12
        end = len(data)
        pdta_chunks: Dict[str, bytes] = {}
        smpl_bytes = b""

        while pos + 8 <= end:
            chunk_id = data[pos : pos + 4].decode("latin1", errors="ignore")
            chunk_size = struct.unpack_from("<I", data, pos + 4)[0]
            body_start = pos + 8
            body_end = min(end, body_start + chunk_size)

            if chunk_id == "LIST" and body_start + 4 <= body_end:
                list_type = data[body_start : body_start + 4].decode(
                    "latin1", errors="ignore"
                )
                sub_pos = body_start + 4
                while sub_pos + 8 <= body_end:
                    sub_id = data[sub_pos : sub_pos + 4].decode(
                        "latin1", errors="ignore"
                    )
                    sub_size = struct.unpack_from("<I", data, sub_pos + 4)[0]
                    sub_body = data[sub_pos + 8 : min(body_end, sub_pos + 8 + sub_size)]
                    if list_type == "INFO" and sub_id == "INAM":
                        self.name = (
                            sub_body.split(b"\x00")[0].decode("latin1", errors="ignore").strip()
                            or self.name
                        )
                    elif list_type == "sdta" and sub_id == "smpl":
                        smpl_bytes = sub_body
                    elif list_type == "pdta":
                        pdta_chunks[sub_id] = sub_body
                    sub_pos += 8 + sub_size + (sub_size & 1)

            pos += 8 + chunk_size + (chunk_size & 1)

        if smpl_bytes:
            n_samp = len(smpl_bytes) // 2
            self.samples_pcm = (
                np.frombuffer(smpl_bytes[: n_samp * 2], dtype="<i2").astype(np.float32)
                / 32768.0
            )

        # Parse shdr (46 bytes each)
        shdr_raw = pdta_chunks.get("shdr", b"")
        for off in range(0, len(shdr_raw) - 45, 46):
            (
                name_b,
                s_start,
                s_end,
                s_lstart,
                s_lend,
                s_rate,
                orig_pitch,
                pitch_corr,
                s_link,
                s_type,
            ) = struct.unpack_from("<20sIIIIIBbHH", shdr_raw, off)
            s_name = name_b.split(b"\x00")[0].decode("latin1", errors="ignore").strip()
            if s_name == "EOS":
                break
            self.sample_headers.append(
                SF2SampleHeader(
                    name=s_name,
                    start=s_start,
                    end=s_end,
                    start_loop=s_lstart,
                    end_loop=s_lend,
                    sample_rate=max(8000, s_rate),
                    original_pitch=orig_pitch if orig_pitch <= 127 else 60,
                    pitch_correction=pitch_corr,
                    sample_link=s_link,
                    sample_type=s_type,
                )
            )

        # Parse inst (22 bytes), ibag (4 bytes), igen (4 bytes)
        inst_raw = pdta_chunks.get("inst", b"")
        ibag_raw = pdta_chunks.get("ibag", b"")
        igen_raw = pdta_chunks.get("igen", b"")

        insts: List[Tuple[str, int]] = []
        for off in range(0, len(inst_raw) - 21, 22):
            name_b, bag_ndx = struct.unpack_from("<20sH", inst_raw, off)
            insts.append(
                (name_b.split(b"\x00")[0].decode("latin1", errors="ignore").strip(), bag_ndx)
            )

        ibags: List[Tuple[int, int]] = [
            struct.unpack_from("<HH", ibag_raw, off)
            for off in range(0, len(ibag_raw) - 3, 4)
        ]
        igens: List[Tuple[int, int]] = [
            struct.unpack_from("<HH", igen_raw, off)
            for off in range(0, len(igen_raw) - 3, 4)
        ]

        inst_zones_list: List[List[SF2Zone]] = []
        for i in range(max(0, len(insts) - 1)):
            _, b_start = insts[i]
            _, b_end = insts[i + 1]
            global_gens: Dict[int, int] = {}
            zones: List[SF2Zone] = []
            for b_idx in range(b_start, min(b_end, max(0, len(ibags) - 1))):
                g_start = ibags[b_idx][0]
                g_end = ibags[b_idx + 1][0] if b_idx + 1 < len(ibags) else len(igens)
                zone_gens = dict(global_gens)
                has_sample = False
                for g_idx in range(g_start, min(g_end, len(igens))):
                    op, amt = igens[g_idx]
                    zone_gens[op] = amt
                    if op == GEN_SAMPLE_ID:
                        has_sample = True
                if not has_sample and b_idx == b_start:
                    global_gens = zone_gens
                    continue
                if has_sample:
                    s_idx = zone_gens[GEN_SAMPLE_ID]
                    if 0 <= s_idx < len(self.sample_headers):
                        zones.append(self._gens_to_zone(s_idx, zone_gens))
            inst_zones_list.append(zones)

        # Parse phdr (38 bytes), pbag (4 bytes), pgen (4 bytes)
        phdr_raw = pdta_chunks.get("phdr", b"")
        pbag_raw = pdta_chunks.get("pbag", b"")
        pgen_raw = pdta_chunks.get("pgen", b"")

        phdrs: List[Tuple[str, int, int, int]] = []
        for off in range(0, len(phdr_raw) - 37, 38):
            name_b, prog, bank, bag_ndx, _lib, _gen, _morph = struct.unpack_from(
                "<20sHHHIII", phdr_raw, off
            )
            phdrs.append(
                (
                    name_b.split(b"\x00")[0].decode("latin1", errors="ignore").strip(),
                    prog,
                    bank,
                    bag_ndx,
                )
            )
        pbags: List[Tuple[int, int]] = [
            struct.unpack_from("<HH", pbag_raw, off)
            for off in range(0, len(pbag_raw) - 3, 4)
        ]
        pgens: List[Tuple[int, int]] = [
            struct.unpack_from("<HH", pgen_raw, off)
            for off in range(0, len(pgen_raw) - 3, 4)
        ]

        for i in range(max(0, len(phdrs) - 1)):
            p_name, prog, bank, b_start = phdrs[i]
            if p_name == "EOP":
                break
            b_end = phdrs[i + 1][3]
            preset_zones: List[SF2Zone] = []
            global_pgens: Dict[int, int] = {}
            for b_idx in range(b_start, min(b_end, max(0, len(pbags) - 1))):
                g_start = pbags[b_idx][0]
                g_end = pbags[b_idx + 1][0] if b_idx + 1 < len(pbags) else len(pgens)
                zg = dict(global_pgens)
                has_inst = False
                for g_idx in range(g_start, min(g_end, len(pgens))):
                    op, amt = pgens[g_idx]
                    zg[op] = amt
                    if op == GEN_INSTRUMENT:
                        has_inst = True
                if not has_inst and b_idx == b_start:
                    global_pgens = zg
                    continue
                if has_inst:
                    inst_idx = zg[GEN_INSTRUMENT]
                    if 0 <= inst_idx < len(inst_zones_list):
                        p_klo = zg[GEN_KEY_RANGE] & 0xFF if GEN_KEY_RANGE in zg else 0
                        p_khi = (
                            (zg[GEN_KEY_RANGE] >> 8) & 0xFF
                            if GEN_KEY_RANGE in zg
                            else 127
                        )
                        p_coarse = self._s16(zg.get(GEN_COARSE_TUNE, 0))
                        p_fine = self._s16(zg.get(GEN_FINE_TUNE, 0))
                        for iz in inst_zones_list[inst_idx]:
                            klo = max(iz.key_low, p_klo)
                            khi = min(iz.key_high, p_khi)
                            if klo <= khi:
                                preset_zones.append(
                                    SF2Zone(
                                        sample_idx=iz.sample_idx,
                                        key_low=klo,
                                        key_high=khi,
                                        vel_low=iz.vel_low,
                                        vel_high=iz.vel_high,
                                        root_key=iz.root_key,
                                        coarse_tune=iz.coarse_tune + p_coarse,
                                        fine_tune=iz.fine_tune + p_fine,
                                        loop_mode=iz.loop_mode,
                                        attack_s=iz.attack_s,
                                        decay_s=iz.decay_s,
                                        sustain_level=iz.sustain_level,
                                        release_s=iz.release_s,
                                        pan=iz.pan,
                                        attenuation_db=iz.attenuation_db,
                                        start_offset=iz.start_offset,
                                        end_offset=iz.end_offset,
                                        startloop_offset=iz.startloop_offset,
                                        endloop_offset=iz.endloop_offset,
                                    )
                                )
            preset = SF2Preset(name=p_name, program=prog, bank=bank, zones=preset_zones)
            self.presets.append(preset)
            self._preset_map[(bank, prog)] = preset

        self.presets.sort(key=lambda p: (p.bank, p.program))

    @staticmethod
    def _s16(val: int) -> int:
        return val - 65536 if val >= 32768 else val

    def _gens_to_zone(self, sample_idx: int, gens: Dict[int, int]) -> SF2Zone:
        klo, khi = 0, 127
        if GEN_KEY_RANGE in gens:
            klo = gens[GEN_KEY_RANGE] & 0xFF
            khi = (gens[GEN_KEY_RANGE] >> 8) & 0xFF
        vlo, vhi = 0, 127
        if GEN_VEL_RANGE in gens:
            vlo = gens[GEN_VEL_RANGE] & 0xFF
            vhi = (gens[GEN_VEL_RANGE] >> 8) & 0xFF
        root_key = gens[GEN_OVERRIDING_ROOT_KEY] if GEN_OVERRIDING_ROOT_KEY in gens else None
        if root_key is not None and root_key > 127:
            root_key = None
        attack_s = (
            timecents_to_seconds(self._s16(gens[GEN_ATTACK_VOL_ENV]))
            if GEN_ATTACK_VOL_ENV in gens
            else 0.005
        )
        decay_s = (
            timecents_to_seconds(self._s16(gens[GEN_DECAY_VOL_ENV]))
            if GEN_DECAY_VOL_ENV in gens
            else 0.8
        )
        sustain_cb = self._s16(gens[GEN_SUSTAIN_VOL_ENV]) if GEN_SUSTAIN_VOL_ENV in gens else 0
        sustain_level = float(10.0 ** (-max(0, sustain_cb) / 200.0))
        release_s = (
            timecents_to_seconds(self._s16(gens[GEN_RELEASE_VOL_ENV]))
            if GEN_RELEASE_VOL_ENV in gens
            else 0.25
        )
        pan = (
            max(-1.0, min(1.0, self._s16(gens[GEN_PAN]) / 500.0))
            if GEN_PAN in gens
            else 0.0
        )
        atten_db = (
            max(0.0, self._s16(gens[GEN_INITIAL_ATTENUATION]) / 10.0)
            if GEN_INITIAL_ATTENUATION in gens
            else 0.0
        )
        return SF2Zone(
            sample_idx=sample_idx,
            key_low=klo,
            key_high=khi,
            vel_low=vlo,
            vel_high=vhi,
            root_key=root_key,
            coarse_tune=self._s16(gens.get(GEN_COARSE_TUNE, 0)),
            fine_tune=self._s16(gens.get(GEN_FINE_TUNE, 0)),
            loop_mode=gens.get(GEN_SAMPLE_MODES, 0),
            attack_s=max(0.002, min(4.0, attack_s)),
            decay_s=max(0.01, min(6.0, decay_s)),
            sustain_level=max(0.0, min(1.0, sustain_level)),
            release_s=max(0.01, min(4.0, release_s)),
            pan=pan,
            attenuation_db=atten_db,
            start_offset=self._s16(gens.get(GEN_START_ADDRS_OFFSET, 0)),
            end_offset=self._s16(gens.get(GEN_END_ADDRS_OFFSET, 0)),
            startloop_offset=self._s16(gens.get(GEN_STARTLOOP_ADDRS_OFFSET, 0)),
            endloop_offset=self._s16(gens.get(GEN_ENDLOOP_ADDRS_OFFSET, 0)),
        )

    def list_presets(self) -> List[Dict[str, object]]:
        return [
            {"bank": p.bank, "program": p.program, "name": p.name}
            for p in self.presets
        ]

    def get_preset(self, bank: int = 0, program: int = 0) -> Optional[SF2Preset]:
        if (bank, program) in self._preset_map:
            return self._preset_map[(bank, program)]
        if self.presets:
            # Closest program match in bank 0 or fallback first preset
            for p in self.presets:
                if p.program == program:
                    return p
            return self.presets[0]
        return None

    def render_notes(
        self,
        notes: List[Dict[str, object]],
        bank: int,
        program: int,
        total_samples: int,
        bpm: float,
        sample_rate: int = 44100,
    ) -> np.ndarray:
        """Render MIDI notes using parsed SF2 sample zones into stereo float32 (N, 2)."""
        out = np.zeros((total_samples, 2), dtype=np.float32)
        preset = self.get_preset(bank, program)
        if preset is None or len(self.samples_pcm) == 0:
            return out

        sec_per_beat = 60.0 / max(20.0, bpm)

        for n in notes:
            pitch = int(n["pitch"])
            vel = int(n.get("velocity", 100))
            start_s = float(n["start_beat"]) * sec_per_beat
            dur_s = max(0.03, float(n["duration_beat"]) * sec_per_beat)
            start_idx = int(round(start_s * sample_rate))
            if start_idx >= total_samples:
                continue

            matching_zones = [
                z
                for z in preset.zones
                if z.key_low <= pitch <= z.key_high and z.vel_low <= vel <= z.vel_high
            ]
            if not matching_zones and preset.zones:
                # Pick nearest zone by key range
                matching_zones = [
                    min(
                        preset.zones,
                        key=lambda z: min(abs(pitch - z.key_low), abs(pitch - z.key_high)),
                    )
                ]

            vel_gain = (vel / 127.0) ** 1.35

            for z in matching_zones:
                sh = self.sample_headers[z.sample_idx]
                s0 = max(0, sh.start + z.start_offset)
                s1 = min(len(self.samples_pcm), sh.end + z.end_offset)
                if s1 <= s0 + 4:
                    continue
                wave = self.samples_pcm[s0:s1]
                root = z.root_key if z.root_key is not None else sh.original_pitch
                semis = (pitch - root) + z.coarse_tune + (z.fine_tune + sh.pitch_correction) / 100.0
                ratio = (2.0 ** (semis / 12.0)) * (sh.sample_rate / float(sample_rate))

                hold_samples = int(round(dur_s * sample_rate))
                rel_samples = int(round(z.release_s * sample_rate))
                note_len = hold_samples + rel_samples
                if start_idx + note_len > total_samples:
                    note_len = total_samples - start_idx
                if note_len <= 1:
                    continue

                t_pos = np.arange(note_len, dtype=np.float64) * ratio
                loop_start = max(0, (sh.start_loop + z.startloop_offset) - s0)
                loop_end = min(len(wave) - 1, (sh.end_loop + z.endloop_offset) - s0)
                has_loop = bool(z.loop_mode & 1) and (loop_end - loop_start > 16)

                if has_loop:
                    loop_len = float(loop_end - loop_start)
                    in_loop = t_pos >= loop_start
                    t_pos = np.where(
                        in_loop,
                        loop_start + np.mod(t_pos - loop_start, loop_len),
                        t_pos,
                    )
                    valid_mask = np.ones(note_len, dtype=np.float32)
                else:
                    valid_mask = (t_pos < (len(wave) - 1)).astype(np.float32)
                    t_pos = np.clip(t_pos, 0.0, len(wave) - 1.0001)

                idx0 = t_pos.astype(np.int64)
                frac = (t_pos - idx0).astype(np.float32)
                idx1 = np.minimum(idx0 + 1, len(wave) - 1)
                rendered = (wave[idx0] * (1.0 - frac) + wave[idx1] * frac) * valid_mask

                # Volume ADSR envelope
                env = np.ones(note_len, dtype=np.float32)
                att_n = max(1, int(round(z.attack_s * sample_rate)))
                dec_n = max(1, int(round(z.decay_s * sample_rate)))
                if att_n > 1:
                    a_end = min(att_n, note_len)
                    env[:a_end] = np.linspace(0.0, 1.0, a_end, dtype=np.float32)
                if att_n < hold_samples:
                    d_end = min(att_n + dec_n, hold_samples, note_len)
                    if d_end > att_n:
                        env[att_n:d_end] = np.linspace(
                            1.0, z.sustain_level, d_end - att_n, dtype=np.float32
                        )
                    if d_end < min(hold_samples, note_len):
                        env[d_end : min(hold_samples, note_len)] = z.sustain_level
                if hold_samples < note_len:
                    r_len = note_len - hold_samples
                    start_val = env[hold_samples - 1] if hold_samples > 0 else 1.0
                    env[hold_samples:] = start_val * np.exp(
                        -np.linspace(0.0, 5.0, r_len, dtype=np.float32)
                    )

                atten = 10.0 ** (-z.attenuation_db / 20.0)
                rendered *= env * float(vel_gain * atten * 0.72)

                # Constant-power pan
                pan_rad = (z.pan + 1.0) * 0.25 * math.pi
                gl = math.cos(pan_rad)
                gr = math.sin(pan_rad)
                out[start_idx : start_idx + note_len, 0] += rendered * gl
                out[start_idx : start_idx + note_len, 1] += rendered * gr

        return out


# ---------------------------------------------------------------------------
# Spec-Compliant SoundFont 2.01 (.sf2) Binary Writer
# ---------------------------------------------------------------------------

def _chunk(tag: bytes, payload: bytes) -> bytes:
    pad = b"\x00" if (len(payload) & 1) else b""
    return tag + struct.pack("<I", len(payload)) + payload + pad


def _list_chunk(list_type: bytes, subchunks: List[bytes]) -> bytes:
    body = list_type + b"".join(subchunks)
    return _chunk(b"LIST", body)


def _pad20(text: str) -> bytes:
    raw = text.encode("ascii", errors="ignore")[:19]
    return raw + b"\x00" * (20 - len(raw))


@dataclass
class SF2BuildZone:
    name: str
    samples_f32: np.ndarray
    sample_rate: int
    root_key: int
    key_low: int
    key_high: int
    loop_start: int = 0
    loop_end: int = 0
    loop_mode: int = 0
    attack_s: float = 0.005
    decay_s: float = 1.2
    sustain_level: float = 0.75
    release_s: float = 0.35
    pan: float = 0.0
    vel_low: int = 0
    vel_high: int = 127
    fine_tune: int = 0
    attenuation_db: float = 0.0


@dataclass
class SF2BuildPreset:
    name: str
    bank: int
    program: int
    zones: List[SF2BuildZone]


def write_sf2_file(
    output_path: Path | str,
    soundfont_name: str,
    presets: List[SF2BuildPreset],
) -> Path:
    """Write a completely valid SoundFont 2.01 (.sf2) file readable by any SF2 player."""
    out_path = Path(output_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    smpl_parts: List[bytes] = []
    shdr_records: List[bytes] = []
    inst_records: List[bytes] = []
    ibag_records: List[bytes] = []
    igen_records: List[bytes] = []
    phdr_records: List[bytes] = []
    pbag_records: List[bytes] = []
    pgen_records: List[bytes] = []

    sample_cursor = 0
    sample_idx = 0
    ibag_cursor = 0
    igen_cursor = 0
    pbag_cursor = 0
    pgen_cursor = 0

    for inst_idx, preset in enumerate(presets):
        # Preset header
        phdr_records.append(
            struct.pack(
                "<20sHHHIII",
                _pad20(preset.name),
                preset.program,
                preset.bank,
                pbag_cursor,
                0,
                0,
                0,
            )
        )
        # Single preset bag pointing to instrument
        pbag_records.append(struct.pack("<HH", pgen_cursor, 0))
        pbag_cursor += 1
        pgen_records.append(struct.pack("<HH", GEN_INSTRUMENT, inst_idx))
        pgen_cursor += 1

        # Instrument header
        inst_records.append(struct.pack("<20sH", _pad20(preset.name), ibag_cursor))

        for z in preset.zones:
            pcm = np.clip(z.samples_f32, -1.0, 1.0)
            i16 = (pcm * 32767.0).astype("<i2")
            s_start = sample_cursor
            s_end = sample_cursor + len(i16)
            l_start = s_start + max(0, min(z.loop_start, len(i16) - 2))
            l_end = s_start + max(l_start - s_start + 1, min(z.loop_end, len(i16) - 1))
            if not (z.loop_mode & 1):
                l_start = s_start
                l_end = s_start

            # Append sample + 46 zero-padding samples per SF2 spec
            smpl_parts.append(i16.tobytes())
            smpl_parts.append(b"\x00" * (46 * 2))
            sample_cursor = s_end + 46

            shdr_records.append(
                struct.pack(
                    "<20sIIIIIBbHH",
                    _pad20(z.name),
                    s_start,
                    s_end,
                    l_start,
                    l_end,
                    z.sample_rate,
                    z.root_key,
                    0,
                    0,
                    1,  # monoSample
                )
            )

            # Instrument bag + generators
            ibag_records.append(struct.pack("<HH", igen_cursor, 0))
            ibag_cursor += 1

            gens = [
                (GEN_KEY_RANGE, (z.key_low & 0xFF) | ((z.key_high & 0xFF) << 8)),
                (GEN_VEL_RANGE, (z.vel_low & 0xFF) | ((z.vel_high & 0xFF) << 8)),
                (GEN_ATTACK_VOL_ENV, seconds_to_timecents(z.attack_s) & 0xFFFF),
                (GEN_DECAY_VOL_ENV, seconds_to_timecents(z.decay_s) & 0xFFFF),
                (
                    GEN_SUSTAIN_VOL_ENV,
                    int(
                        round(
                            -200.0 * math.log10(max(0.001, min(1.0, z.sustain_level)))
                        )
                    )
                    & 0xFFFF,
                ),
                (GEN_RELEASE_VOL_ENV, seconds_to_timecents(z.release_s) & 0xFFFF),
                (GEN_PAN, int(round(z.pan * 500.0)) & 0xFFFF),
                (GEN_INITIAL_ATTENUATION, int(round(max(0.0, z.attenuation_db) * 10.0)) & 0xFFFF),
                (GEN_FINE_TUNE, int(round(max(-99, min(99, z.fine_tune)))) & 0xFFFF),
                (GEN_SAMPLE_MODES, z.loop_mode & 0xFFFF),
                (GEN_OVERRIDING_ROOT_KEY, z.root_key & 0xFFFF),
                (GEN_SAMPLE_ID, sample_idx & 0xFFFF),
            ]
            for op, amt in gens:
                igen_records.append(struct.pack("<HH", op, amt))
                igen_cursor += 1
            sample_idx += 1

    # Terminal sentinel records required by SF2 2.01
    phdr_records.append(
        struct.pack("<20sHHHIII", _pad20("EOP"), 0, 0, pbag_cursor, 0, 0, 0)
    )
    pbag_records.append(struct.pack("<HH", pgen_cursor, 0))
    pgen_records.append(struct.pack("<HH", 0, 0))
    pmod_bytes = struct.pack("<HHhHH", 0, 0, 0, 0, 0)

    inst_records.append(struct.pack("<20sH", _pad20("EOI"), ibag_cursor))
    ibag_records.append(struct.pack("<HH", igen_cursor, 0))
    igen_records.append(struct.pack("<HH", 0, 0))
    imod_bytes = struct.pack("<HHhHH", 0, 0, 0, 0, 0)

    shdr_records.append(
        struct.pack("<20sIIIIIBbHH", _pad20("EOS"), 0, 0, 0, 0, 0, 0, 0, 0, 0)
    )

    info_list = _list_chunk(
        b"INFO",
        [
            _chunk(b"ifil", struct.pack("<HH", 2, 1)),
            _chunk(b"isng", b"EMU8000\x00"),
            _chunk(b"INAM", soundfont_name.encode("ascii", errors="ignore") + b"\x00"),
            _chunk(b"ISFT", b"Aether DAW SF2 Builder 1.0\x00"),
        ],
    )
    sdta_list = _list_chunk(b"sdta", [_chunk(b"smpl", b"".join(smpl_parts))])
    pdta_list = _list_chunk(
        b"pdta",
        [
            _chunk(b"phdr", b"".join(phdr_records)),
            _chunk(b"pbag", b"".join(pbag_records)),
            _chunk(b"pmod", pmod_bytes),
            _chunk(b"pgen", b"".join(pgen_records)),
            _chunk(b"inst", b"".join(inst_records)),
            _chunk(b"ibag", b"".join(ibag_records)),
            _chunk(b"imod", imod_bytes),
            _chunk(b"igen", b"".join(igen_records)),
            _chunk(b"shdr", b"".join(shdr_records)),
        ],
    )

    riff_body = b"sfbk" + info_list + sdta_list + pdta_list
    riff_file = b"RIFF" + struct.pack("<I", len(riff_body)) + riff_body
    out_path.write_bytes(riff_file)
    return out_path
