import React, { useMemo, useState } from 'react';
import { Dices, RotateCcw } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useDawStore } from '../store/useDawStore';
import { usePlaybackStore } from '../store/usePlaybackStore';
import { audioEngine } from '../audio/AudioEngine';
import { HelpTip } from './HelpTip';
import { useI18n } from '../data/i18n';

export const StepSequencer: React.FC = () => {
  const { project, catalog, selectedTrackId, isPlaying, commitProject, setTrackInstrument } = useDawStore(useShallow((s) => ({ project: s.project, catalog: s.catalog, selectedTrackId: s.selectedTrackId, isPlaying: s.isPlaying, commitProject: s.commitProject, setTrackInstrument: s.setTrackInstrument })));
  const currentBeat = usePlaybackStore((s) => s.currentBeat);
  const { lang } = useI18n();
  const tr = lang === 'tr';
  const [editMode, setEditMode] = useState<'toggle' | 'velocity' | 'probability'>('toggle');

  const track = useMemo(
    () =>
      project?.tracks.find((t) => t.id === selectedTrackId && t.step_sequencer) ||
      project?.tracks.find((t) => t.type === 'drums' && t.step_sequencer) ||
      null,
    [project, selectedTrackId]
  );

  if (!project || !track || !track.step_sequencer) {
    return (
      <div className="p-6 text-xs text-slate-400">
        {tr
          ? '16/32/64 Adımlı Davul Sıralayıcısını açmak için bir Davul kanalı seçin veya ekleyin.'
          : 'Select or add a Drum track to open the 16/32/64-Step Sequencer.'}
      </div>
    );
  }

  const seq = track.step_sequencer;
  const activeStep = isPlaying ? Math.floor(currentBeat / 0.25) % seq.length : -1;

  const updateSeq = (mutator: (s: typeof seq) => void, summary: string, pushUndo = true) => {
    const next = structuredClone(project);
    const trk = next.tracks.find((t) => t.id === track.id);
    if (!trk?.step_sequencer) return;
    mutator(trk.step_sequencer);
    commitProject(next, summary, pushUndo);
  };

  const setLength = (newLen: number) => {
    updateSeq((s) => {
      s.length = newLen;
      for (const ln of s.lanes) {
        if (ln.steps.length === 0) {
          ln.steps = new Array(newLen).fill(false);
          ln.velocities = new Array(newLen).fill(105);
          ln.probabilities = new Array(newLen).fill(1.0);
        } else {
          while (ln.steps.length < newLen) {
            const chunk = Math.min(ln.steps.length, newLen - ln.steps.length);
            ln.steps.push(...ln.steps.slice(0, chunk));
            ln.velocities.push(...ln.velocities.slice(0, chunk));
            ln.probabilities.push(...ln.probabilities.slice(0, chunk));
          }
          ln.steps = ln.steps.slice(0, newLen);
          ln.velocities = ln.velocities.slice(0, newLen);
          ln.probabilities = ln.probabilities.slice(0, newLen);
        }
      }
    }, `Set step sequencer length to ${newLen}`);
  };

  const handleStepClick = (laneIdx: number, stepIdx: number) => {
    const lane = seq.lanes[laneIdx];
    if (editMode === 'toggle') {
      const willBeOn = !lane.steps[stepIdx];
      if (willBeOn) audioEngine.previewDrumPad(track, lane.sample_key, lane.velocities[stepIdx] ?? 105);
      updateSeq((s) => {
        s.lanes[laneIdx].steps[stepIdx] = willBeOn;
      }, `Toggled ${lane.name} step ${stepIdx + 1}`);
    } else if (editMode === 'velocity') {
      const cur = lane.velocities[stepIdx] ?? 105;
      const nextVel = cur >= 120 ? 55 : cur >= 95 ? 127 : cur >= 70 ? 105 : 80;
      updateSeq((s) => {
        s.lanes[laneIdx].steps[stepIdx] = true;
        s.lanes[laneIdx].velocities[stepIdx] = nextVel;
      }, `Set velocity on ${lane.name}`);
    } else {
      const cur = lane.probabilities[stepIdx] ?? 1.0;
      const nextP = cur >= 0.95 ? 0.5 : cur >= 0.7 ? 1.0 : cur >= 0.45 ? 0.75 : 0.25;
      updateSeq((s) => {
        s.lanes[laneIdx].steps[stepIdx] = true;
        s.lanes[laneIdx].probabilities[stepIdx] = nextP;
      }, `Set probability on ${lane.name}`);
    }
  };

  const randomizeGroove = () => {
    updateSeq((s) => {
      for (const ln of s.lanes) {
        for (let i = 0; i < s.length; i++) {
          if (ln.sample_key === 'kick') ln.steps[i] = i % 4 === 0 || (i % 16 === 10 && Math.random() > 0.4);
          else if (ln.sample_key === 'snare') ln.steps[i] = i % 8 === 4;
          else if (ln.sample_key === 'chh') ln.steps[i] = i % 2 === 0 || Math.random() > 0.72;
          else if (ln.sample_key === 'perc') ln.steps[i] = Math.random() > 0.84;
          else if (ln.sample_key === 'ohh') ln.steps[i] = i % 16 === 14 && Math.random() > 0.35;
          ln.velocities[i] = 75 + Math.floor(Math.random() * 48);
          ln.probabilities[i] = ln.sample_key === 'perc' ? 0.75 : 1.0;
        }
      }
    }, 'Generated fresh drum groove');
  };

  const clearAll = () => {
    updateSeq((s) => {
      for (const ln of s.lanes) ln.steps = new Array(s.length).fill(false);
    }, 'Cleared step sequencer');
  };

  const kitList = [
    ...Object.entries(catalog?.drum_kits || {}).map(([id, k]) => ({ id, label: `${k.name} (${k.genre})` })),
    ...(catalog?.user_kits || []).map((id) => ({ id, label: `User Kit: ${id}` })),
  ];

  return (
    <div className="flex flex-col h-full virgo-bg overflow-hidden">
      {/* Toolbar */}
      <div className="min-h-9 py-1 virgo-panel border-b border-[var(--v-border)] px-3 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 shrink-0 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-[var(--v-primary-yellow)]">{track.name}</span>
          <select
            value={track.instrument.drum_kit}
            onChange={(e) => setTrackInstrument(track.id, { engine: 'drums', drum_kit: e.target.value })}
            className="studio-input py-0.5"
            data-vtip-title="Drum Kit Selector"
            data-vtip-desc="Switch between built-in genre drum kits and your imported custom sample kits."
          >
            {kitList.map((k) => (
              <option key={k.id} value={k.id}>
                {k.label}
              </option>
            ))}
          </select>

          <div className="flex items-center gap-1 ml-2">
            {[16, 32, 64].map((len) => (
              <button
                key={len}
                onClick={() => setLength(len)}
                className={`studio-btn px-2 ${seq.length === len ? 'studio-btn-active' : ''}`}
                data-vtip-title={`${len}-Step Pattern`}
                data-vtip-desc={`Set drum pattern length to ${len} sixteenth-note steps (${len / 16} bar${len > 16 ? 's' : ''}).`}
              >
                {len}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5 ml-2">
            <span className="text-[11px] text-slate-400 inline-flex items-center">
              Swing <HelpTip topicId="velocity-probability-swing" />:
            </span>
            <input
              type="range"
              min={0}
              max={0.75}
              step={0.02}
              value={seq.swing}
              onChange={(e) => updateSeq((s) => { s.swing = Number(e.target.value); }, 'Adjusted swing', false)}
              onMouseUp={(e) => updateSeq((s) => { s.swing = Number((e.target as HTMLInputElement).value); }, 'Adjusted swing', true)}
              className="w-20"
            />
            <span className="font-mono text-[10px] text-amber-300 w-8">{Math.round(seq.swing * 100)}%</span>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <span className="text-[10px] text-slate-400">{tr ? 'Tıklama Modu:' : 'Click Mode:'}</span>
          {(['toggle', 'velocity', 'probability'] as const).map((m) => (
            <button
              key={m}
              onClick={() => setEditMode(m)}
              className={`studio-btn capitalize ${editMode === m ? 'studio-btn-active' : ''}`}
              data-vtip-title={
                m === 'toggle' ? 'Step Toggle Mode' : m === 'velocity' ? 'Step Velocity Mode' : 'Step Probability Mode'
              }
              data-vtip-desc={
                m === 'toggle'
                  ? 'Click pads to switch drum hits on or off.'
                  : m === 'velocity'
                  ? 'Click pads to cycle loudness accents (ghost hit to full punch).'
                  : 'Click pads to set trigger chance (25%–100%) for evolving human fills.'
              }
            >
              {tr ? (m === 'toggle' ? 'Aç/Kapat' : m === 'velocity' ? 'Şiddet' : 'Olasılık') : m}
            </button>
          ))}
          <button
            onClick={randomizeGroove}
            className="studio-btn text-emerald-300"
            data-vtip-title={tr ? 'Ritim Üret' : 'Generate Drum Groove'}
            data-vtip-desc="Instantly generate a fresh playable kick, snare, hat & percussion pattern."
          >
            <Dices className="w-3.5 h-3.5" /> {tr ? 'Ritim Üret' : 'Groove'}
          </button>
          <button
            onClick={clearAll}
            className="studio-btn hover:text-rose-400"
            data-vtip-title={tr ? 'Tüm Adımları Temizle' : 'Clear All Steps'}
            data-vtip-desc="Turn off every hit in this drum pattern (Undoable)."
          >
            <RotateCcw className="w-3.5 h-3.5" /> {tr ? 'Temizle' : 'Clear'}
          </button>
        </div>
      </div>

      {/* Step Matrix */}
      <div className="flex-1 overflow-auto p-3 space-y-1.5">
        {seq.lanes.map((lane, lIdx) => (
          <div key={lane.id} className="flex items-center gap-2">
            <button
              onClick={() => audioEngine.previewDrumPad(track, lane.sample_key, 112)}
              className="w-28 shrink-0 h-8 px-2 rounded bg-[#181e2d] hover:bg-[#232c42] border border-[#2a344c] flex items-center justify-between text-xs text-slate-200 active:scale-[0.98]"
              title="Click to preview drum pad"
            >
              <span className="truncate font-medium">{lane.name}</span>
              <span className="text-[9px] font-mono text-slate-500">{lane.sample_key}</span>
            </button>

            <div className="flex items-center gap-1 flex-nowrap">
              {Array.from({ length: seq.length }).map((_, sIdx) => {
                const on = !!lane.steps[sIdx];
                const vel = lane.velocities[sIdx] ?? 105;
                const prob = lane.probabilities[sIdx] ?? 1.0;
                const isBeatStart = sIdx % 4 === 0;
                const isNow = sIdx === activeStep;
                return (
                  <button
                    key={sIdx}
                    onClick={() => handleStepClick(lIdx, sIdx)}
                    className={`w-7 h-8 rounded relative overflow-hidden border transition-all flex flex-col items-center justify-end ${
                      isNow
                        ? 'ring-2 ring-sky-400 border-sky-300'
                        : isBeatStart
                        ? 'border-[#3a4663]'
                        : 'border-[#22293b]'
                    } ${on ? 'bg-amber-500/20' : isBeatStart ? 'bg-[#161c2a]' : 'bg-[#10141f]'}`}
                    title={`Step ${sIdx + 1} | Vel ${vel} | Prob ${Math.round(prob * 100)}%`}
                  >
                    {on && (
                      <div
                        className="w-full bg-gradient-to-t from-amber-500 to-amber-300 transition-all"
                        style={{
                          height: `${Math.max(22, Math.round((vel / 127) * 100))}%`,
                          opacity: Math.max(0.35, prob),
                        }}
                      />
                    )}
                    {on && prob < 0.99 && (
                      <span className="absolute top-0.5 text-[8px] font-mono text-white drop-shadow">
                        {Math.round(prob * 100)}%
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
