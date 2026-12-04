import React, { useEffect, useState } from 'react';
import { Clock, Layers, Plus, Scissors, Trash2, X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useDawStore } from '../store/useDawStore';
import { virgoBridge } from '../ipc/virgoBridge';
import { CompRegion, TakeLane, TempoChange, TimeSignatureChange } from '../types/daw';

interface TakeCompingAndTempoPanelProps {
  open: boolean;
  onClose: () => void;
}

export const TakeCompingAndTempoPanel: React.FC<TakeCompingAndTempoPanelProps> = ({ open, onClose }) => {
  const { project, selectedTrackId, selectedClipId, commitProject, updateTransport, notify } = useDawStore(useShallow((s) => ({ project: s.project, selectedTrackId: s.selectedTrackId, selectedClipId: s.selectedClipId, commitProject: s.commitProject, updateTransport: s.updateTransport, notify: s.notify })));
  const [newBeat, setNewBeat] = useState('16');
  const [newBpm, setNewBpm] = useState('128');
  const [newCurve, setNewCurve] = useState<'step' | 'ramp'>('step');
  const [newTsBar, setNewTsBar] = useState('9');
  const [newTsNum, setNewTsNum] = useState('3');
  const [newTsDen, setNewTsDen] = useState('4');
  const [flattening, setFlattening] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open || !project) return null;

  const track = project.tracks.find((t) => t.id === selectedTrackId) || project.tracks.find((t) => t.type === 'audio') || null;
  const clip =
    track?.clips.find((c) => c.id === selectedClipId) ||
    track?.clips.find((c) => c.type === 'audio') ||
    null;

  const tempoMap: TempoChange[] = project.transport.tempo_map || [];
  const timeSigMap: TimeSignatureChange[] = project.transport.time_sig_map || [];
  const takes: TakeLane[] = clip?.takes || [];
  const compRegions: CompRegion[] = clip?.comp_regions || [];

  const handleAddTempoPoint = async () => {
    const beat = Math.max(0, Number(newBeat) || 0);
    const bpm = Math.max(20, Math.min(300, Number(newBpm) || 120));
    const next = [...tempoMap.filter((p) => Math.abs(p.beat - beat) > 0.01), { beat, bpm, curve: newCurve }].sort(
      (a, b) => a.beat - b.beat
    );
    await updateTransport({ tempo_map: next } as any);
    notify(`Added ${newCurve} tempo change -> ${bpm} BPM at beat ${beat}`, 'ui');
  };

  const handleRemoveTempoPoint = async (idx: number) => {
    const next = tempoMap.filter((_, i) => i !== idx);
    await updateTransport({ tempo_map: next } as any);
  };

  const handleAddTimeSig = async () => {
    const bar = Math.max(1, Math.round(Number(newTsBar) || 1));
    const numerator = Math.max(1, Math.min(16, Math.round(Number(newTsNum) || 4)));
    const denominator = [2, 4, 8, 16].includes(Number(newTsDen)) ? Number(newTsDen) : 4;
    const next = [...timeSigMap.filter((s) => s.bar !== bar), { bar, numerator, denominator }].sort(
      (a, b) => a.bar - b.bar
    );
    await updateTransport({ time_sig_map: next } as any);
    notify(`Added ${numerator}/${denominator} time signature at bar ${bar}`, 'ui');
  };

  const handleRemoveTimeSig = async (idx: number) => {
    const next = timeSigMap.filter((_, i) => i !== idx);
    await updateTransport({ time_sig_map: next } as any);
  };

  const handleSeedTakeFromClip = async () => {
    if (!track || !clip || !clip.raw_audio_path) {
      notify('Select an audio clip with recorded/imported audio first', 'error');
      return;
    }
    const nextProject = structuredClone(project);
    const t = nextProject.tracks.find((x) => x.id === track.id);
    const c = t?.clips.find((x) => x.id === clip.id);
    if (!c) return;
    c.takes = c.takes || [];
    const takeId = `take_${Date.now().toString(36)}`;
    c.takes.push({
      id: takeId,
      name: `Take ${c.takes.length + 1}`,
      raw_audio_path: c.raw_audio_path || '',
      duration_beats: c.duration_beats,
      offset_beats: 0,
      waveform_peaks: c.waveform_peaks || [],
      muted: false,
    });
    c.comp_regions = c.comp_regions || [];
    if (c.comp_regions.length === 0) {
      c.comp_regions.push({
        id: `comp_${Date.now().toString(36)}`,
        take_id: takeId,
        start_beat: 0,
        end_beat: c.duration_beats,
        crossfade_ms: 10,
      });
    }
    await commitProject(nextProject, `Added ${c.takes[c.takes.length - 1].name} to ${c.name}`);
  };

  const handleSplitCompRegion = async () => {
    if (!track || !clip || takes.length === 0) return;
    const nextProject = structuredClone(project);
    const c = nextProject.tracks.find((x) => x.id === track.id)?.clips.find((x) => x.id === clip.id);
    if (!c || !c.takes?.length) return;
    const half = Math.max(0.5, Number((c.duration_beats / 2).toFixed(2)));
    const firstTake = c.takes[0].id;
    const secondTake = c.takes[Math.min(1, c.takes.length - 1)].id;
    c.comp_regions = [
      { id: `comp_a_${Date.now().toString(36)}`, take_id: firstTake, start_beat: 0, end_beat: half, crossfade_ms: 10 },
      { id: `comp_b_${Date.now().toString(36)}`, take_id: secondTake, start_beat: half, end_beat: c.duration_beats, crossfade_ms: 10 },
    ];
    await commitProject(nextProject, `Split swipe-comp regions on ${c.name}`);
  };

  const handleFlattenComp = async () => {
    if (!track || !clip) return;
    setFlattening(true);
    try {
      const res = await virgoBridge.compFlatten(track.id, clip.id);
      if (res.ok) {
        notify(`Flattened comp (${res.regions_rendered} splice region(s)) with equal-power 10 ms crossfades`, 'ui');
      }
    } catch (err: any) {
      notify(`Comp flatten error: ${err?.message || err}`, 'error');
    } finally {
      setFlattening(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4 virgo-modal-backdrop"
      onClick={onClose}
    >
      <div
        className="virgo-panel border border-[var(--v-border)] rounded-xl w-full max-w-2xl max-h-[86vh] flex flex-col overflow-hidden shadow-2xl virgo-modal-enter"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="virgo-accent-bar shrink-0" />
        <div className="px-4 py-3 border-b border-[var(--v-border)] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-amber-300" />
            <h2 className="text-sm font-semibold text-white">Tempo / Meter Map &amp; Take Comping</h2>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 overflow-y-auto space-y-4 text-xs">
          {/* Dynamic Tempo Map */}
          <div className="bg-[#0b0e16] border border-[var(--v-border)] rounded p-3 space-y-2">
            <div className="text-[11px] font-semibold text-amber-300 flex items-center justify-between">
              <span>Dynamic Tempo Map (Base: {project.transport.bpm} BPM)</span>
              <span className="text-[9.5px] font-mono text-slate-400">{tempoMap.length} breakpoint(s)</span>
            </div>
            <div className="grid grid-cols-4 gap-2">
              <input value={newBeat} onChange={(e) => setNewBeat(e.target.value)} placeholder="Beat" className="studio-input text-xs font-mono" />
              <input value={newBpm} onChange={(e) => setNewBpm(e.target.value)} placeholder="BPM" className="studio-input text-xs font-mono" />
              <select value={newCurve} onChange={(e) => setNewCurve(e.target.value as 'step' | 'ramp')} className="studio-input text-xs">
                <option value="step">Step Change</option>
                <option value="ramp">Linear Ramp</option>
              </select>
              <button onClick={() => void handleAddTempoPoint()} className="studio-btn justify-center border-amber-400/50 text-amber-200">
                <Plus className="w-3 h-3" /> Add Tempo
              </button>
            </div>
            {tempoMap.length > 0 && (
              <div className="space-y-1 max-h-28 overflow-y-auto">
                {tempoMap.map((pt, i) => (
                  <div key={`${pt.beat}-${i}`} className="flex items-center justify-between bg-[#111622] px-2.5 py-1 rounded text-[11px] font-mono">
                    <span>Beat {pt.beat} → <strong className="text-amber-300">{pt.bpm} BPM</strong> ({pt.curve})</span>
                    <button onClick={() => void handleRemoveTempoPoint(i)} className="text-rose-400 hover:text-rose-200">
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Time Signature Map */}
          <div className="bg-[#0b0e16] border border-[var(--v-border)] rounded p-3 space-y-2">
            <div className="text-[11px] font-semibold text-sky-300 flex items-center justify-between">
              <span>Time-Signature Map (Base: {project.transport.time_signature_num}/{project.transport.time_signature_den})</span>
              <span className="text-[9.5px] font-mono text-slate-400">{timeSigMap.length} change(s)</span>
            </div>
            <div className="grid grid-cols-4 gap-2">
              <input value={newTsBar} onChange={(e) => setNewTsBar(e.target.value)} placeholder="Bar #" className="studio-input text-xs font-mono" />
              <input value={newTsNum} onChange={(e) => setNewTsNum(e.target.value)} placeholder="Num" className="studio-input text-xs font-mono" />
              <select value={newTsDen} onChange={(e) => setNewTsDen(e.target.value)} className="studio-input text-xs font-mono">
                <option value="2">/2</option>
                <option value="4">/4</option>
                <option value="8">/8</option>
                <option value="16">/16</option>
              </select>
              <button onClick={() => void handleAddTimeSig()} className="studio-btn justify-center border-sky-400/50 text-sky-200">
                <Plus className="w-3 h-3" /> Add Meter
              </button>
            </div>
            {timeSigMap.length > 0 && (
              <div className="space-y-1 max-h-24 overflow-y-auto">
                {timeSigMap.map((ts, i) => (
                  <div key={`${ts.bar}-${i}`} className="flex items-center justify-between bg-[#111622] px-2.5 py-1 rounded text-[11px] font-mono">
                    <span>Bar {ts.bar} → <strong className="text-sky-300">{ts.numerator}/{ts.denominator}</strong></span>
                    <button onClick={() => void handleRemoveTimeSig(i)} className="text-rose-400 hover:text-rose-200">
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Multi-Take Swipe Comping */}
          <div className="bg-[#0b0e16] border border-[var(--v-border)] rounded p-3 space-y-2">
            <div className="flex items-center justify-between">
              <div className="text-[11px] font-semibold text-emerald-300 flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5" />
                <span>Multi-Take Swipe Comping {clip ? `· ${clip.name}` : ''}</span>
              </div>
              <div className="flex items-center gap-1.5">
                <button onClick={() => void handleSeedTakeFromClip()} disabled={!clip?.raw_audio_path} className="studio-btn text-[10px] py-0.5">
                  <Plus className="w-3 h-3" /> Add Take Lane
                </button>
                <button onClick={() => void handleSplitCompRegion()} disabled={takes.length === 0} className="studio-btn text-[10px] py-0.5">
                  <Scissors className="w-3 h-3" /> Auto A/B Comp
                </button>
                <button
                  onClick={() => void handleFlattenComp()}
                  disabled={flattening || takes.length === 0}
                  className="studio-btn text-[10px] py-0.5 border-emerald-400/60 text-emerald-200"
                >
                  {flattening ? 'Flattening...' : 'Flatten Comp (24-bit WAV)'}
                </button>
              </div>
            </div>
            {!clip ? (
              <p className="text-[10.5px] text-slate-400">Select an audio/vocal clip in Arrangement to manage take lanes and equal-power crossfade comps.</p>
            ) : (
              <div className="space-y-1.5 text-[10.5px] font-mono text-slate-300">
                <div>Take Lanes: {takes.length} · Comp Regions: {compRegions.length}</div>
                {compRegions.map((r) => (
                  <div key={r.id} className="bg-[#111622] px-2.5 py-1 rounded flex justify-between">
                    <span>{r.take_id}</span>
                    <span className="text-emerald-300">Beats {r.start_beat}–{r.end_beat} ({r.crossfade_ms} ms xfade)</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
