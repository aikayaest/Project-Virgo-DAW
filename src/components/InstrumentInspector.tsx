import React, { useMemo, useRef } from 'react';
import { BookmarkPlus, Play, Upload } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useDawStore } from '../store/useDawStore';
import { audioEngine } from '../audio/AudioEngine';
import { virgoBridge } from '../ipc/virgoBridge';
import { HelpTip } from './HelpTip';
import { PluginRackPanel } from './PluginRackPanel';
import { useAutomateParamMenu } from './AutomateParamMenu';

const WAVES = ['sine', 'triangle', 'sawtooth', 'square', 'warm_saw', 'glass', 'organ', 'choir'];
const DRUM_PADS = [
  ['kick', 'Kick'], ['snare', 'Snare'], ['chh', 'Closed Hat'], ['ohh', 'Open Hat'],
  ['clap', 'Clap / Rim'], ['tom', 'Tom'], ['perc', 'Perc'], ['crash', 'Crash'],
];

export const InstrumentInspector: React.FC<{ embedded?: boolean }> = ({ embedded = false }) => {
  const {
    project,
    catalog,
    selectedTrackId,
    setTrackInstrument,
    setSynthParams,
    saveToBrain,
    notify,
  } = useDawStore(
    useShallow((s) => ({
      project: s.project,
      catalog: s.catalog,
      selectedTrackId: s.selectedTrackId,
      setTrackInstrument: s.setTrackInstrument,
      setSynthParams: s.setSynthParams,
      saveToBrain: s.saveToBrain,
      notify: s.notify,
    }))
  );
  const sf2InputRef = useRef<HTMLInputElement | null>(null);
  const kitInputRef = useRef<HTMLInputElement | null>(null);
  const { openAutomateMenu, automateMenuPortal } = useAutomateParamMenu();

  const refreshCatalog = async () => {
    try {
      const cat = await virgoBridge.getCatalog();
      useDawStore.setState({ catalog: cat });
    } catch {
      // ignore
    }
  };

  const handleImportSf2 = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const res = await virgoBridge.importSoundfont(file);
      if (res.ok) {
        await refreshCatalog();
        if (track) {
          await setTrackInstrument(track.id, { engine: 'sf2', sf2_path: res.path, sf2_bank: 0, sf2_program: 0 });
        }
        notify(`Imported SoundFont '${res.name}'`, 'ui');
      } else {
        notify(res.detail || res.error || 'SoundFont import failed', 'error');
      }
    } catch (err: any) {
      notify(err?.message || 'SoundFont import failed', 'error');
    } finally {
      e.target.value = '';
    }
  };

  const handleImportDrumKit = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    const baseFromFile = files[0].name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim().slice(0, 28);
    const kitName = baseFromFile ? `${baseFromFile} Kit` : `Custom Kit ${new Date().toLocaleTimeString()}`;
    try {
      const res = await virgoBridge.importDrumKit(kitName, files);
      if (res.ok) {
        await refreshCatalog();
        if (track) {
          await setTrackInstrument(track.id, { engine: 'drums', drum_kit: res.kit_name });
        }
        notify(`Imported Drum Kit '${res.kit_name}' (${res.samples_imported} samples)`, 'ui');
      } else {
        notify(res.detail || res.error || 'Drum kit import failed', 'error');
      }
    } catch (err: any) {
      notify(err?.message || 'Drum kit import failed', 'error');
    } finally {
      e.target.value = '';
    }
  };

  const track = useMemo(
    () => project?.tracks.find((t) => t.id === selectedTrackId) || project?.tracks[0] || null,
    [project, selectedTrackId]
  );

  if (!project || !track) {
    return (
      <div className={embedded ? 'p-4 text-xs text-slate-500' : 'w-72 bg-[#111520] border-l border-[#242c3e] p-4 text-xs text-slate-500'}>
        Select a track to inspect its instrument.
      </div>
    );
  }

  const inst = track.instrument;
  const s = inst.synth;
  const activeSF2 =
    catalog?.soundfonts.find((sf) => sf.path === inst.sf2_path) || catalog?.soundfonts[0];

  const saveCurrentPatchToBrain = () => {
    saveToBrain({
      title: `${track.name} - ${inst.preset_name}`,
      recipe_type: inst.engine === 'audio' ? 'vocal_chain' : inst.engine === 'drums' ? 'drum_kit' : 'synth_patch',
      genre: project.genre,
      payload: inst.engine === 'synth' ? { engine: 'synth', preset_name: inst.preset_name, synth: s } : inst,
      notes: `Saved from Virgo Studio project '${project.name}' (${project.transport.bpm} BPM, ${project.transport.key} ${project.transport.scale}).`,
    });
  };

  return (
    <aside
      data-tour={embedded ? undefined : 'pro-inspector'}
      className={
        embedded
          ? 'w-full flex flex-col h-full overflow-hidden'
          : 'w-72 shrink-0 virgo-panel border-l border-[var(--v-border)] flex flex-col h-full overflow-hidden'
      }
    >
      {/* Header */}
      <div className="p-2.5 border-b border-[var(--v-border)] flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[10px] uppercase tracking-wider text-[var(--v-primary-yellow)] font-mono">Instrument Inspector</div>
          <div className="text-xs font-semibold text-white truncate">{track.name}</div>
        </div>
        <div className="flex items-center gap-1">
          {inst.engine !== 'audio' && (
            <button
              onClick={() => audioEngine.previewNote(track, 60, 110, 0.55)}
              className="studio-btn px-2 text-emerald-300"
              title="Audition C4"
            >
              <Play className="w-3 h-3" />
            </button>
          )}
          <button
            onClick={saveCurrentPatchToBrain}
            className="studio-btn px-2 text-violet-300"
            title="Save Patch / Recipe to Music Vault"
          >
            <BookmarkPlus className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Engine Mode Selector */}
      <div className="p-2.5 border-b border-[#202738]">
        <div className="text-[10px] text-slate-400 mb-1">Sound Engine</div>
        <select
          value={inst.engine}
          onChange={(e) => setTrackInstrument(track.id, { engine: e.target.value })}
          className="studio-input w-full"
        >
          <option value="synth">Multi-Mode Synthesizer</option>
          <option value="sf2">SoundFont (.sf2) Acoustic/Orch</option>
          <option value="drums">Drum Machine / Kit</option>
          <option value="sampler">Chromatic WAV Sampler</option>
          <option value="audio">Audio / Vocal Studio</option>
        </select>
      </div>

      {/* Engine Body */}
      <div className="flex-1 overflow-y-auto p-2.5 space-y-3 text-xs">
        {inst.engine === 'synth' && (
          <>
            <div>
              <div className="text-[10px] text-slate-400 mb-1">Curated Studio Preset</div>
              <select
                value={inst.preset_name}
                onChange={(e) => setTrackInstrument(track.id, { engine: 'synth', preset_name: e.target.value })}
                className="studio-input w-full"
              >
                {Object.entries(catalog?.synth_presets || {}).map(([name, meta]) => (
                  <option key={name} value={name}>
                    [{meta.genre}] {name}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-3 gap-1">
              {(['subtractive', 'fm', 'wavetable'] as const).map((m) => (
                <button
                  key={m}
                  onClick={() => setSynthParams(track.id, { mode: m })}
                  className={`studio-btn justify-center uppercase text-[10px] ${s.mode === m ? 'studio-btn-active' : ''}`}
                >
                  {m}
                </button>
              ))}
            </div>

            {/* Oscillators */}
            <div className="bg-[#0d1018] border border-[#222a3e] rounded p-2 space-y-2">
              <div className="text-[10px] font-mono uppercase text-sky-400">Oscillators & Unison</div>
              <div className="grid grid-cols-2 gap-1.5">
                <select value={s.osc1_wave} onChange={(e) => setSynthParams(track.id, { osc1_wave: e.target.value })} className="studio-input text-[10px]">
                  {WAVES.map((w) => <option key={w} value={w}>Osc1: {w}</option>)}
                </select>
                <select value={s.osc2_wave} onChange={(e) => setSynthParams(track.id, { osc2_wave: e.target.value })} className="studio-input text-[10px]">
                  {WAVES.map((w) => <option key={w} value={w}>Osc2: {w}</option>)}
                </select>
              </div>
              {[
                ['osc2_mix', 'Osc2 Mix', 0, 1, 0.02],
                ['unison_voices', 'Unison Voices', 1, 5, 1],
                ['unison_detune_cents', 'Unison Detune', 0, 40, 1],
                ['sub_osc_level', 'Sub Osc', 0, 1, 0.02],
                ['noise_level', 'Noise', 0, 0.5, 0.01],
              ].map(([k, l, mn, mx, st]) => (
                <div
                  key={String(k)}
                  onContextMenu={(e) =>
                    openAutomateMenu(e, {
                      trackId: track.id,
                      target: `synth:${String(k)}`,
                      label: `Synth · ${l}`,
                      seedValue: Math.max(0, Math.min(1, (Number((s as any)[k]) - Number(mn)) / Math.max(1e-6, Number(mx) - Number(mn)))),
                    })
                  }
                  className="flex items-center justify-between gap-2 text-[10px]"
                  title="Right-click to automate parameter"
                >
                  <span className="text-slate-400 w-20">{l}</span>
                  <input
                    type="range"
                    min={Number(mn)}
                    max={Number(mx)}
                    step={Number(st)}
                    value={Number((s as any)[k])}
                    onChange={(e) => setSynthParams(track.id, { [String(k)]: Number(e.target.value) })}
                    className="flex-1 h-1"
                  />
                  <span className="font-mono text-slate-300 w-8 text-right">{Number((s as any)[k]).toFixed(k === 'unison_voices' ? 0 : 2)}</span>
                </div>
              ))}
              {s.mode === 'fm' && (
                <>
                  <div className="flex items-center justify-between gap-2 text-[10px]">
                    <span className="text-amber-300 w-20">FM Ratio</span>
                    <input type="range" min={0.5} max={8} step={0.25} value={s.fm_ratio} onChange={(e) => setSynthParams(track.id, { fm_ratio: Number(e.target.value) })} className="flex-1 h-1" />
                    <span className="font-mono w-8 text-right">{s.fm_ratio}</span>
                  </div>
                  <div
                    onContextMenu={(e) =>
                      openAutomateMenu(e, {
                        trackId: track.id,
                        target: 'synth:fm_index',
                        label: 'Synth · FM Index',
                        seedValue: Math.max(0, Math.min(1, s.fm_index / 10)),
                      })
                    }
                    className="flex items-center justify-between gap-2 text-[10px]"
                    title="Right-click to automate FM Index"
                  >
                    <span className="text-amber-300 w-20">FM Index</span>
                    <input type="range" min={0} max={10} step={0.2} value={s.fm_index} onChange={(e) => setSynthParams(track.id, { fm_index: Number(e.target.value) })} className="flex-1 h-1" />
                    <span className="font-mono w-8 text-right">{s.fm_index}</span>
                  </div>
                </>
              )}
              {s.mode === 'wavetable' && (
                <div
                  onContextMenu={(e) =>
                    openAutomateMenu(e, {
                      trackId: track.id,
                      target: 'synth:wavetable_pos',
                      label: 'Synth · WT Morph',
                      seedValue: s.wavetable_pos,
                    })
                  }
                  className="flex items-center justify-between gap-2 text-[10px]"
                  title="Right-click to automate Wavetable Morph"
                >
                  <span className="text-violet-300 w-20">WT Morph</span>
                  <input type="range" min={0} max={1} step={0.02} value={s.wavetable_pos} onChange={(e) => setSynthParams(track.id, { wavetable_pos: Number(e.target.value) })} className="flex-1 h-1" />
                  <span className="font-mono w-8 text-right">{s.wavetable_pos.toFixed(2)}</span>
                </div>
              )}
            </div>

            {/* Filter & ADSR */}
            <div className="bg-[#0d1018] border border-[#222a3e] rounded p-2 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-mono uppercase text-emerald-400 inline-flex items-center">
                  Filter &amp; Envelope <HelpTip topicId="adsr-envelope" align="right" />
                </span>
                <select
                  value={s.filter_type}
                  onChange={(e) => setSynthParams(track.id, { filter_type: e.target.value })}
                  className="studio-input py-0 text-[10px]"
                >
                  <option value="lowpass">LP</option>
                  <option value="highpass">HP</option>
                  <option value="bandpass">BP</option>
                </select>
              </div>
              {[
                ['filter_cutoff', 'Cutoff Hz', 80, 14000, 40],
                ['filter_resonance', 'Resonance', 0.5, 10, 0.2],
                ['filter_env_amount', 'Env Amt', -4000, 6000, 100],
                ['attack', 'Attack s', 0.003, 2, 0.01],
                ['decay', 'Decay s', 0.02, 2.5, 0.02],
                ['sustain', 'Sustain', 0, 1, 0.02],
                ['release', 'Release s', 0.02, 3.5, 0.02],
              ].map(([k, l, mn, mx, st]) => (
                <div
                  key={String(k)}
                  onContextMenu={(e) =>
                    openAutomateMenu(e, {
                      trackId: track.id,
                      target: String(k) === 'filter_cutoff' ? 'filter_cutoff' : `synth:${String(k)}`,
                      label: `Synth · ${l}`,
                      seedValue: Math.max(0, Math.min(1, (Number((s as any)[k]) - Number(mn)) / Math.max(1e-6, Number(mx) - Number(mn)))),
                    })
                  }
                  className="flex items-center justify-between gap-2 text-[10px]"
                  title="Right-click to automate parameter"
                >
                  <span className="text-slate-400 w-16">{l}</span>
                  <input
                    type="range"
                    min={Number(mn)}
                    max={Number(mx)}
                    step={Number(st)}
                    value={Number((s as any)[k])}
                    onChange={(e) => setSynthParams(track.id, { [String(k)]: Number(e.target.value) })}
                    className="flex-1 h-1"
                  />
                  <span className="font-mono text-slate-300 w-10 text-right">
                    {Number((s as any)[k]).toFixed(Number(mx) > 20 ? 0 : 2)}
                  </span>
                </div>
              ))}
            </div>

            {/* LFO Modulation */}
            <div className="bg-[#0d1018] border border-[#222a3e] rounded p-2 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-mono uppercase text-violet-400">LFO Matrix</span>
                <select
                  value={s.lfo_target}
                  onChange={(e) => setSynthParams(track.id, { lfo_target: e.target.value })}
                  className="studio-input py-0 text-[10px]"
                >
                  {['none', 'pitch', 'filter', 'amp', 'pan', 'fm'].map((t) => (
                    <option key={t} value={t}>→ {t}</option>
                  ))}
                </select>
              </div>
              <div
                onContextMenu={(e) =>
                  openAutomateMenu(e, {
                    trackId: track.id,
                    target: 'synth:lfo_rate',
                    label: 'Synth · LFO Rate',
                    seedValue: Math.max(0, Math.min(1, (s.lfo_rate - 0.1) / 13.9)),
                  })
                }
                className="flex items-center justify-between gap-2 text-[10px]"
                title="Right-click to automate LFO Rate"
              >
                <span className="text-slate-400 w-14">Rate Hz</span>
                <input type="range" min={0.1} max={14} step={0.1} value={s.lfo_rate} onChange={(e) => setSynthParams(track.id, { lfo_rate: Number(e.target.value) })} className="flex-1 h-1" />
                <span className="font-mono w-8 text-right">{s.lfo_rate.toFixed(1)}</span>
              </div>
              <div
                onContextMenu={(e) =>
                  openAutomateMenu(e, {
                    trackId: track.id,
                    target: 'synth:lfo_depth',
                    label: 'Synth · LFO Depth',
                    seedValue: s.lfo_depth,
                  })
                }
                className="flex items-center justify-between gap-2 text-[10px]"
                title="Right-click to automate LFO Depth"
              >
                <span className="text-slate-400 w-14">Depth</span>
                <input type="range" min={0} max={1} step={0.02} value={s.lfo_depth} onChange={(e) => setSynthParams(track.id, { lfo_depth: Number(e.target.value) })} className="flex-1 h-1" />
                <span className="font-mono w-8 text-right">{Math.round(s.lfo_depth * 100)}%</span>
              </div>
            </div>
          </>
        )}

        {inst.engine === 'sf2' && (
          <div className="space-y-2.5">
            <input ref={sf2InputRef} type="file" accept=".sf2" onChange={handleImportSf2} className="hidden" />
            <div>
              <div className="flex items-center justify-between mb-1">
                <span className="text-[10px] text-slate-400">SoundFont (.sf2) Library</span>
                <button
                  onClick={() => sf2InputRef.current?.click()}
                  className="studio-btn py-0 px-1.5 text-[10px] text-[var(--v-primary-green)] border-[var(--v-primary-green)]/40"
                  title="Import your own .sf2 SoundFont instrument"
                >
                  <Upload className="w-2.5 h-2.5" /> Import .sf2
                </button>
              </div>
              <select
                value={inst.sf2_path || activeSF2?.path || ''}
                onChange={(e) => setTrackInstrument(track.id, { engine: 'sf2', sf2_path: e.target.value, sf2_bank: 0, sf2_program: 0 })}
                className="studio-input w-full"
              >
                {(catalog?.soundfonts || []).map((sf) => (
                  <option key={sf.path} value={sf.path}>{sf.name}</option>
                ))}
              </select>
            </div>
            <div>
              <div className="text-[10px] text-slate-400 mb-1">Instrument Preset</div>
              <div className="space-y-1 max-h-80 overflow-y-auto">
                {(activeSF2?.presets || []).map((p) => {
                  const active = p.bank === inst.sf2_bank && p.program === inst.sf2_program;
                  return (
                    <button
                      key={`${p.bank}:${p.program}`}
                      onClick={() => {
                        void setTrackInstrument(track.id, {
                          engine: 'sf2',
                          sf2_path: activeSF2?.path,
                          sf2_bank: p.bank,
                          sf2_program: p.program,
                          preset_name: p.name,
                        }).then(() => {
                          window.setTimeout(() => {
                            const freshTrack =
                              useDawStore.getState().project?.tracks.find((t) => t.id === track.id) || track;
                            void audioEngine.previewNote(freshTrack, 60, 108, 0.7);
                          }, 80);
                        });
                      }}
                      className={`w-full text-left px-2 py-1.5 rounded text-xs flex items-center justify-between border ${
                        active ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-200' : 'bg-[#0e121c] border-[#21293c] text-slate-300 hover:bg-[#171e2f]'
                      }`}
                    >
                      <span className="truncate">{p.name}</span>
                      <span className="font-mono text-[9px] text-slate-500">{p.bank}:{p.program}</span>
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="text-[10px] text-slate-500 bg-[#0c0f16] p-2 rounded border border-[#1e2536]">
              Drop any `.sf2` SoundFont into <code>assets/soundfonts/</code> to expand your acoustic/orchestral library.
            </div>
          </div>
        )}

        {inst.engine === 'drums' && (
          <div className="space-y-3">
            <input
              ref={kitInputRef}
              type="file"
              multiple
              accept=".wav,.mp3,.flac,.ogg,.m4a"
              onChange={handleImportDrumKit}
              className="hidden"
            />
            <div>
              <div className="flex items-center justify-between mb-1">
                <span className="text-[10px] text-slate-400">Drum Kit</span>
                <button
                  onClick={() => kitInputRef.current?.click()}
                  className="studio-btn py-0 px-1.5 text-[10px] text-amber-300 border-amber-400/40"
                  title="Import your own WAV/MP3/FLAC drum hits as a custom kit"
                >
                  <Upload className="w-2.5 h-2.5" /> Import Kit
                </button>
              </div>
              <select
                value={inst.drum_kit}
                onChange={(e) => setTrackInstrument(track.id, { engine: 'drums', drum_kit: e.target.value })}
                className="studio-input w-full"
              >
                {Object.entries(catalog?.drum_kits || {}).map(([id, k]) => (
                  <option key={id} value={id}>[{k.genre}] {k.name}</option>
                ))}
                {(catalog?.user_kits || []).map((uk) => (
                  <option key={uk} value={uk}>[User] {uk}</option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {DRUM_PADS.map(([key, label]) => (
                <button
                  key={key}
                  onMouseDown={() => audioEngine.previewDrumPad(track, key, 115)}
                  className="h-12 rounded bg-[#181e2e] hover:bg-amber-500/20 active:bg-amber-500 active:text-black border border-[#2c364e] text-xs font-medium text-amber-200 transition-colors"
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}

        {inst.engine === 'sampler' && (
          <div className="space-y-2.5">
            <div>
              <div className="text-[10px] text-slate-400 mb-1">Sample WAV Path</div>
              <select
                value={inst.sample_path || ''}
                onChange={(e) => setTrackInstrument(track.id, { engine: 'sampler', sample_path: e.target.value })}
                className="studio-input w-full"
              >
                <option value="">Select sample...</option>
                {(catalog?.user_samples || []).map((p) => (
                  <option key={p} value={p}>{p}</option>
                ))}
                <option value="assets/samples/kits/folk_acoustic/kick.wav">Starter: Folk Kick</option>
                <option value="assets/samples/kits/synthpop_80s/snare.wav">Starter: 80s Snare</option>
              </select>
            </div>
            <div>
              <div className="text-[10px] text-slate-400 mb-1">Root MIDI Note ({inst.sample_root_note})</div>
              <input
                type="range"
                min={24}
                max={84}
                value={inst.sample_root_note}
                onChange={(e) => setTrackInstrument(track.id, { sample_root_note: Number(e.target.value) })}
                className="w-full"
              />
            </div>
          </div>
        )}

        {inst.engine === 'audio' && (
          <div className="text-xs text-slate-400 space-y-2 bg-[#0d1018] p-2.5 rounded border border-[#222a3d]">
            <p className="text-rose-300 font-semibold">Audio & Post-Record Vocal Studio</p>
            <p>
              Use the <strong>Vocal Studio</strong> mode or bottom tab to record live mic vocals, import external audio, apply customizable Auto-Tune, synthesize neural singing, or apply Voice Changer FX non-destructively.
            </p>
          </div>
        )}

        {/* Phase 4: Process-Isolated 64-bit CLAP / VST3 Plugin Rack */}
        <PluginRackPanel trackId={track.id} />
      </div>
      {automateMenuPortal}
    </aside>
  );
};
