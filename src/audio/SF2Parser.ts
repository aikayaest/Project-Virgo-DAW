// Pure TypeScript SoundFont 2.01 (.sf2) Binary Parser & Real-Time Web Audio Player

interface SF2SampleHeader {
  name: string;
  start: number;
  end: number;
  startLoop: number;
  endLoop: number;
  sampleRate: number;
  originalPitch: number;
  pitchCorrection: number;
  buffer?: AudioBuffer;
}

interface SF2Zone {
  sampleIdx: number;
  keyLow: number;
  keyHigh: number;
  velLow: number;
  velHigh: number;
  rootKey: number | null;
  coarseTune: number;
  fineTune: number;
  loopMode: number;
  attackS: number;
  decayS: number;
  sustainLevel: number;
  releaseS: number;
  pan: number;
  attenDb: number;
}

export interface SF2PresetData {
  name: string;
  bank: number;
  program: number;
  zones: SF2Zone[];
}

function tcToSec(tc: number): number {
  if (tc <= -12000) return 0.002;
  return Math.max(0.002, Math.min(5.0, Math.pow(2, tc / 1200)));
}

function readAscii(view: DataView, offset: number, len: number): string {
  let s = '';
  for (let i = 0; i < len; i++) {
    const c = view.getUint8(offset + i);
    if (c === 0) break;
    s += String.fromCharCode(c);
  }
  return s.trim();
}

function s16(v: number): number {
  return v >= 32768 ? v - 65536 : v;
}

export class WebSF2Font {
  public name = 'SoundFont';
  public samplesPcm = new Float32Array(0);
  public sampleHeaders: SF2SampleHeader[] = [];
  public presets: SF2PresetData[] = [];
  private presetMap = new Map<string, SF2PresetData>();

  constructor(arrayBuffer: ArrayBuffer) {
    this.parse(arrayBuffer);
  }

  private parse(ab: ArrayBuffer) {
    const view = new DataView(ab);
    if (ab.byteLength < 12) throw new Error('Invalid SF2 buffer');
    const riff = readAscii(view, 0, 4);
    const sfbk = readAscii(view, 8, 4);
    if (riff !== 'RIFF' || sfbk !== 'sfbk') {
      throw new Error('Not a valid RIFF/sfbk SoundFont 2 file');
    }

    let pos = 12;
    const end = ab.byteLength;
    const pdta: Record<string, DataView> = {};
    let smplOffset = 0;
    let smplSize = 0;

    while (pos + 8 <= end) {
      const id = readAscii(view, pos, 4);
      const size = view.getUint32(pos + 4, true);
      const bodyStart = pos + 8;
      const bodyEnd = Math.min(end, bodyStart + size);

      if (id === 'LIST' && bodyStart + 4 <= bodyEnd) {
        const listType = readAscii(view, bodyStart, 4);
        let sp = bodyStart + 4;
        while (sp + 8 <= bodyEnd) {
          const sid = readAscii(view, sp, 4);
          const ssize = view.getUint32(sp + 4, true);
          const sbody = sp + 8;
          if (listType === 'INFO' && sid === 'INAM') {
            this.name = readAscii(view, sbody, Math.min(64, ssize)) || this.name;
          } else if (listType === 'sdta' && sid === 'smpl') {
            smplOffset = sbody;
            smplSize = Math.min(ssize, bodyEnd - sbody);
          } else if (listType === 'pdta') {
            pdta[sid] = new DataView(ab, sbody, Math.min(ssize, bodyEnd - sbody));
          }
          sp += 8 + ssize + (ssize & 1);
        }
      }
      pos += 8 + size + (size & 1);
    }

    if (smplSize > 1) {
      const count = Math.floor(smplSize / 2);
      this.samplesPcm = new Float32Array(count);
      for (let i = 0; i < count; i++) {
        this.samplesPcm[i] = view.getInt16(smplOffset + i * 2, true) / 32768;
      }
    }

    // shdr
    const shdr = pdta.shdr;
    if (shdr) {
      for (let off = 0; off + 46 <= shdr.byteLength; off += 46) {
        const name = readAscii(shdr, off, 20);
        if (name === 'EOS') break;
        this.sampleHeaders.push({
          name,
          start: shdr.getUint32(off + 20, true),
          end: shdr.getUint32(off + 24, true),
          startLoop: shdr.getUint32(off + 28, true),
          endLoop: shdr.getUint32(off + 32, true),
          sampleRate: Math.max(8000, shdr.getUint32(off + 36, true)),
          originalPitch: shdr.getUint8(off + 40) <= 127 ? shdr.getUint8(off + 40) : 60,
          pitchCorrection: shdr.getInt8(off + 41),
        });
      }
    }

    // inst / ibag / igen
    const instV = pdta.inst;
    const ibagV = pdta.ibag;
    const igenV = pdta.igen;
    const insts: Array<{ name: string; bag: number }> = [];
    if (instV) {
      for (let off = 0; off + 22 <= instV.byteLength; off += 22) {
        insts.push({ name: readAscii(instV, off, 20), bag: instV.getUint16(off + 20, true) });
      }
    }
    const ibags: number[] = [];
    if (ibagV) {
      for (let off = 0; off + 4 <= ibagV.byteLength; off += 4) {
        ibags.push(ibagV.getUint16(off, true));
      }
    }
    const igens: Array<[number, number]> = [];
    if (igenV) {
      for (let off = 0; off + 4 <= igenV.byteLength; off += 4) {
        igens.push([igenV.getUint16(off, true), igenV.getUint16(off + 2, true)]);
      }
    }

    const instZones: SF2Zone[][] = [];
    for (let i = 0; i < Math.max(0, insts.length - 1); i++) {
      const bStart = insts[i].bag;
      const bEnd = insts[i + 1].bag;
      let globalGens: Record<number, number> = {};
      const zones: SF2Zone[] = [];
      for (let b = bStart; b < Math.min(bEnd, ibags.length - 1); b++) {
        const gStart = ibags[b];
        const gEnd = b + 1 < ibags.length ? ibags[b + 1] : igens.length;
        const zg: Record<number, number> = { ...globalGens };
        let hasSample = false;
        for (let g = gStart; g < Math.min(gEnd, igens.length); g++) {
          const [op, amt] = igens[g];
          zg[op] = amt;
          if (op === 53) hasSample = true;
        }
        if (!hasSample && b === bStart) {
          globalGens = zg;
          continue;
        }
        if (hasSample && zg[53] < this.sampleHeaders.length) {
          const kr = zg[43];
          const vr = zg[44];
          const susCb = zg[37] !== undefined ? Math.max(0, s16(zg[37])) : 0;
          zones.push({
            sampleIdx: zg[53],
            keyLow: kr !== undefined ? kr & 0xff : 0,
            keyHigh: kr !== undefined ? (kr >> 8) & 0xff : 127,
            velLow: vr !== undefined ? vr & 0xff : 0,
            velHigh: vr !== undefined ? (vr >> 8) & 0xff : 127,
            rootKey: zg[58] !== undefined && zg[58] <= 127 ? zg[58] : null,
            coarseTune: zg[51] !== undefined ? s16(zg[51]) : 0,
            fineTune: zg[52] !== undefined ? s16(zg[52]) : 0,
            loopMode: zg[54] ?? 0,
            attackS: zg[34] !== undefined ? tcToSec(s16(zg[34])) : 0.005,
            decayS: zg[36] !== undefined ? tcToSec(s16(zg[36])) : 0.9,
            sustainLevel: Math.pow(10, -susCb / 200),
            releaseS: zg[38] !== undefined ? tcToSec(s16(zg[38])) : 0.3,
            pan: zg[17] !== undefined ? Math.max(-1, Math.min(1, s16(zg[17]) / 500)) : 0,
            attenDb: zg[48] !== undefined ? Math.max(0, s16(zg[48]) / 10) : 0,
          });
        }
      }
      instZones.push(zones);
    }

    // phdr / pbag / pgen
    const phdrV = pdta.phdr;
    const pbagV = pdta.pbag;
    const pgenV = pdta.pgen;
    const phdrs: Array<{ name: string; program: number; bank: number; bag: number }> = [];
    if (phdrV) {
      for (let off = 0; off + 38 <= phdrV.byteLength; off += 38) {
        phdrs.push({
          name: readAscii(phdrV, off, 20),
          program: phdrV.getUint16(off + 20, true),
          bank: phdrV.getUint16(off + 22, true),
          bag: phdrV.getUint16(off + 24, true),
        });
      }
    }
    const pbags: number[] = [];
    if (pbagV) {
      for (let off = 0; off + 4 <= pbagV.byteLength; off += 4) {
        pbags.push(pbagV.getUint16(off, true));
      }
    }
    const pgens: Array<[number, number]> = [];
    if (pgenV) {
      for (let off = 0; off + 4 <= pgenV.byteLength; off += 4) {
        pgens.push([pgenV.getUint16(off, true), pgenV.getUint16(off + 2, true)]);
      }
    }

    for (let i = 0; i < Math.max(0, phdrs.length - 1); i++) {
      const ph = phdrs[i];
      if (ph.name === 'EOP') break;
      const bEnd = phdrs[i + 1].bag;
      const zones: SF2Zone[] = [];
      let globalP: Record<number, number> = {};
      for (let b = ph.bag; b < Math.min(bEnd, pbags.length - 1); b++) {
        const gStart = pbags[b];
        const gEnd = b + 1 < pbags.length ? pbags[b + 1] : pgens.length;
        const zg: Record<number, number> = { ...globalP };
        let hasInst = false;
        for (let g = gStart; g < Math.min(gEnd, pgens.length); g++) {
          const [op, amt] = pgens[g];
          zg[op] = amt;
          if (op === 41) hasInst = true;
        }
        if (!hasInst && b === ph.bag) {
          globalP = zg;
          continue;
        }
        if (hasInst && zg[41] < instZones.length) {
          for (const iz of instZones[zg[41]]) {
            zones.push({ ...iz });
          }
        }
      }
      const preset: SF2PresetData = { name: ph.name, bank: ph.bank, program: ph.program, zones };
      this.presets.push(preset);
      this.presetMap.set(`${ph.bank}:${ph.program}`, preset);
    }
  }

  public getPreset(bank: number, program: number): SF2PresetData | undefined {
    return (
      this.presetMap.get(`${bank}:${program}`) ||
      this.presets.find((p) => p.program === program) ||
      this.presets[0]
    );
  }

  public triggerNote(
    ctx: AudioContext,
    dest: AudioNode,
    bank: number,
    program: number,
    pitch: number,
    velocity: number,
    startTime: number,
    durationSec: number,
    onVoiceCreated?: (src: AudioBufferSourceNode, env: GainNode) => void
  ) {
    const preset = this.getPreset(bank, program);
    if (!preset || preset.zones.length === 0) return;

    let matched = preset.zones.filter(
      (z) => pitch >= z.keyLow && pitch <= z.keyHigh && velocity >= z.velLow && velocity <= z.velHigh
    );
    if (matched.length === 0) {
      matched = [
        preset.zones.reduce((best, z) => {
          const dBest = Math.min(Math.abs(pitch - best.keyLow), Math.abs(pitch - best.keyHigh));
          const dCur = Math.min(Math.abs(pitch - z.keyLow), Math.abs(pitch - z.keyHigh));
          return dCur < dBest ? z : best;
        }),
      ];
    }

    const velGain = Math.pow(Math.max(1, velocity) / 127, 1.35);

    for (const z of matched) {
      const sh = this.sampleHeaders[z.sampleIdx];
      if (!sh || sh.end <= sh.start + 4) continue;
      if (!sh.buffer) {
        const len = Math.min(this.samplesPcm.length, sh.end) - sh.start;
        if (len <= 4) continue;
        const buf = ctx.createBuffer(1, len, sh.sampleRate);
        buf.copyToChannel(this.samplesPcm.subarray(sh.start, sh.start + len), 0);
        sh.buffer = buf;
      }

      const src = ctx.createBufferSource();
      src.buffer = sh.buffer;
      const root = z.rootKey !== null ? z.rootKey : sh.originalPitch;
      const semis = pitch - root + z.coarseTune + (z.fineTune + sh.pitchCorrection) / 100;
      src.playbackRate.setValueAtTime(Math.pow(2, semis / 12), startTime);

      const loopStartS = (sh.startLoop - sh.start) / sh.sampleRate;
      const loopEndS = (sh.endLoop - sh.start) / sh.sampleRate;
      if ((z.loopMode & 1) !== 0 && loopEndS > loopStartS + 0.01) {
        src.loop = true;
        src.loopStart = Math.max(0, loopStartS);
        src.loopEnd = Math.min(sh.buffer.duration, loopEndS);
      }

      const env = ctx.createGain();
      const atten = Math.pow(10, -z.attenDb / 20);
      const peakGain = Math.max(0.001, velGain * atten * 0.65);
      const susGain = Math.max(0.0008, peakGain * Math.max(0.08, z.sustainLevel));
      const tAtt = startTime + Math.max(0.003, z.attackS);
      const tDec = tAtt + Math.max(0.02, z.decayS);
      const tOff = startTime + Math.max(0.04, durationSec);
      const tEnd = tOff + Math.max(0.03, z.releaseS);

      env.gain.setValueAtTime(0.0001, startTime);
      env.gain.linearRampToValueAtTime(peakGain, tAtt);
      if (tDec < tOff) {
        env.gain.linearRampToValueAtTime(susGain, tDec);
        env.gain.setValueAtTime(susGain, tOff);
      } else {
        env.gain.linearRampToValueAtTime(susGain, tOff);
      }
      env.gain.exponentialRampToValueAtTime(0.0001, tEnd);

      src.connect(env);
      env.connect(dest);
      onVoiceCreated?.(src, env);
      src.start(startTime);
      src.stop(tEnd + 0.05);
    }
  }
}
