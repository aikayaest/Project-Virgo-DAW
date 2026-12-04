import React, { useState } from 'react';
import { ArrowDown, ArrowUp, GripVertical, Plus, Power, Trash2 } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useDawStore } from '../store/useDawStore';
import { usePlaybackStore } from '../store/usePlaybackStore';
import { FXModule, FXType, Track } from '../types/daw';
import { linearToDbString } from '../audio/musicTheory';
import { useI18n } from '../data/i18n';
import { useAutomateParamMenu } from './AutomateParamMenu';
import { FeatureInfoCard } from './FeatureInfoCard';

const FX_TYPES: Array<{ type: FXType; label: string }> = [
  { type: 'eq', label: 'Parametric EQ' },
  { type: 'compressor', label: 'Compressor' },
  { type: 'saturation', label: 'Saturation / Drive' },
  { type: 'chorus', label: 'Chorus / Widener' },
  { type: 'delay', label: 'Stereo Delay' },
  { type: 'reverb', label: 'Reverb' },
  { type: 'limiter', label: 'Limiter' },
];

const EQCurveSVG: React.FC<{ params: Record<string, any> }> = ({ params }) => {
  const low = Number(params.low_gain_db ?? 0);
  const lm = Number(params.low_mid_gain_db ?? 0);
  const hm = Number(params.high_mid_gain_db ?? 0);
  const hi = Number(params.high_gain_db ?? 0);
  const hpf = Number(params.hpf_freq ?? 30);

  const y = (db: number) => 26 - Math.max(-14, Math.min(14, db)) * 1.5;
  const hpfDrop = hpf > 60 ? 44 : 26;
  const path = `M 2 ${hpfDrop} C 18 ${y(low)}, 36 ${y(low)}, 52 ${y(lm)} S 92 ${y(hm)}, 118 ${y(hi)} L 146 ${y(hi)}`;

  return (
    <svg viewBox="0 0 148 52" className="w-full h-12 bg-[#090c12] rounded border border-[#222a3c]">
      <line x1="0" y1="26" x2="148" y2="26" stroke="#242e45" strokeDasharray="2 2" />
      <path d={path} fill="none" stroke="#38bdf8" strokeWidth="2" />
    </svg>
  );
};

export const MixerView: React.FC = () => {
  const {
    project,
    selectedTrackId,
    selectTrack,
    updateTrackMixer,
    updateTransport,
    addOrUpdateFX,
    commitProject,
  } = useDawStore(
    useShallow((s) => ({
      project: s.project,
      selectedTrackId: s.selectedTrackId,
      selectTrack: s.selectTrack,
      updateTrackMixer: s.updateTrackMixer,
      updateTransport: s.updateTransport,
      addOrUpdateFX: s.addOrUpdateFX,
      commitProject: s.commitProject,
    }))
  );
  const meters = usePlaybackStore((s) => s.meters);
  const { lang } = useI18n();
  const tr = lang === 'tr';

  const [expandedFxId, setExpandedFxId] = useState<string | null>(null);
  const [addMenuTrackId, setAddMenuTrackId] = useState<string | null>(null);
  const [dragFxKey, setDragFxKey] = useState<string | null>(null);
  const [dropFxKey, setDropFxKey] = useState<string | null>(null);
  const [fxDragDy, setFxDragDy] = useState<number>(0);
  const { openAutomateMenu, automateMenuPortal } = useAutomateParamMenu();

  if (!project) return null;

  const moveFxIndex = (trackId: string, fromIdx: number, toIdx: number) => {
    if (fromIdx === toIdx) return;
    const next = structuredClone(project);
    const list = trackId === 'master' ? next.master_fx : next.tracks.find((t) => t.id === trackId)?.fx;
    if (!list || fromIdx < 0 || toIdx < 0 || fromIdx >= list.length || toIdx >= list.length) return;
    const [item] = list.splice(fromIdx, 1);
    list.splice(toIdx, 0, item);
    commitProject(next, 'Reordered insert FX rack');
  };

  const reorderFX = (trackId: string, idx: number, dir: -1 | 1) => {
    moveFxIndex(trackId, idx, idx + dir);
  };

  const startFxDrag = (e: React.MouseEvent, ownerId: string, mod: FXModule, idx: number) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const startY = e.clientY;
    let active = false;
    let targetIdx = idx;
    const myKey = `${ownerId}:${mod.id}`;

    const onMove = (me: MouseEvent) => {
      const dy = me.clientY - startY;
      if (!active && Math.abs(dy) < 4) return;
      if (!active) {
        active = true;
        setDragFxKey(myKey);
        document.body.classList.add('virgo-dragging');
      }
      setFxDragDy(dy);
      const stack = document.elementsFromPoint(me.clientX, me.clientY) as HTMLElement[];
      let foundDrop: string | null = null;
      for (const el of stack) {
        const slotEl = el.closest(`[data-fx-owner="${ownerId}"]`) as HTMLElement | null;
        const slotId = slotEl?.getAttribute('data-fx-id');
        if (slotEl && slotId && slotId !== mod.id) {
          const slotIdxStr = slotEl.getAttribute('data-fx-idx');
          if (slotIdxStr !== null) targetIdx = Number(slotIdxStr);
          foundDrop = `${ownerId}:${slotId}`;
          break;
        }
      }
      setDropFxKey(foundDrop);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.classList.remove('virgo-dragging');
      setDragFxKey(null);
      setFxDragDy(0);
      setDropFxKey(null);
      if (active && targetIdx !== idx) {
        moveFxIndex(ownerId, idx, targetIdx);
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const renderFXEditor = (ownerId: string, mod: FXModule) => {
    const p = mod.params || {};
    const setParam = (key: string, val: any) => {
      addOrUpdateFX(ownerId, mod.type, { [key]: val }, mod.enabled, mod.id, false);
    };
    const norm = (v: number, mn: number, mx: number) => Math.max(0, Math.min(1, (v - mn) / Math.max(1e-6, mx - mn)));
    const fxCtx = (e: React.MouseEvent, key: string, lbl: string, val: number, mn: number, mx: number) =>
      openAutomateMenu(e, {
        trackId: ownerId,
        target: `fx:${mod.id}:${key}`,
        label: `${mod.type.toUpperCase()} · ${lbl}`,
        seedValue: norm(val, mn, mx),
      });

    return (
      <div className="mt-1 p-2 bg-[#0b0e15] border border-[#242e44] rounded space-y-1.5 text-[10px]">
        {mod.type === 'eq' && (
          <>
            <EQCurveSVG params={p} />
            {[
              ['hpf_freq', 'HPF Hz', 20, 260, 5],
              ['low_gain_db', 'Low dB', -12, 12, 0.5],
              ['low_mid_gain_db', 'Low-Mid dB', -12, 12, 0.5],
              ['high_mid_gain_db', 'High-Mid dB', -12, 12, 0.5],
              ['high_gain_db', 'Air dB', -12, 12, 0.5],
            ].map(([k, lbl, mn, mx, st]) => (
              <div
                key={String(k)}
                onContextMenu={(e) => fxCtx(e, String(k), String(lbl), Number(p[String(k)] ?? 0), Number(mn), Number(mx))}
                className="flex items-center justify-between gap-1"
                title="Right-click to automate parameter"
              >
                <span className="text-slate-400 w-16">{lbl}</span>
                <input
                  type="range"
                  min={Number(mn)}
                  max={Number(mx)}
                  step={Number(st)}
                  value={Number(p[String(k)] ?? 0)}
                  onChange={(e) => setParam(String(k), Number(e.target.value))}
                  className="flex-1 h-1"
                />
                <span className="font-mono text-sky-300 w-9 text-right">{Number(p[String(k)] ?? 0).toFixed(1)}</span>
              </div>
            ))}
          </>
        )}

        {mod.type === 'compressor' && (
          <>
            {[
              ['threshold_db', 'Thresh', -36, 0, 1],
              ['ratio', 'Ratio', 1, 16, 0.5],
              ['attack_ms', 'Attack', 1, 80, 1],
              ['release_ms', 'Release', 20, 600, 10],
              ['makeup_db', 'Makeup', -4, 16, 0.5],
            ].map(([k, lbl, mn, mx, st]) => (
              <div
                key={String(k)}
                onContextMenu={(e) => fxCtx(e, String(k), String(lbl), Number(p[String(k)] ?? 0), Number(mn), Number(mx))}
                className="flex items-center justify-between gap-1"
                title="Right-click to automate parameter"
              >
                <span className="text-slate-400 w-14">{lbl}</span>
                <input
                  type="range"
                  min={Number(mn)}
                  max={Number(mx)}
                  step={Number(st)}
                  value={Number(p[String(k)] ?? 0)}
                  onChange={(e) => setParam(String(k), Number(e.target.value))}
                  className="flex-1 h-1"
                />
                <span className="font-mono text-amber-300 w-9 text-right">{Number(p[String(k)] ?? 0).toFixed(1)}</span>
              </div>
            ))}
          </>
        )}

        {mod.type === 'saturation' && (
          <>
            <select
              value={p.mode ?? 'warm_tape'}
              onChange={(e) => setParam('mode', e.target.value)}
              className="studio-input w-full py-0.5 text-[10px]"
            >
              <option value="warm_tape">Warm Tape</option>
              <option value="tube_amp">Tube Amp</option>
              <option value="crunch">Rock Crunch</option>
              <option value="soft_clip">Soft Clip</option>
            </select>
            {[
              ['drive', 'Drive', 0, 1, 0.02],
              ['tone', 'Tone', 0, 1, 0.02],
              ['mix', 'Mix', 0, 1, 0.02],
            ].map(([k, lbl, mn, mx, st]) => (
              <div
                key={String(k)}
                onContextMenu={(e) => fxCtx(e, String(k), String(lbl), Number(p[String(k)] ?? 0), Number(mn), Number(mx))}
                className="flex items-center justify-between gap-1"
                title="Right-click to automate parameter"
              >
                <span className="text-slate-400 w-12">{lbl}</span>
                <input
                  type="range"
                  min={Number(mn)}
                  max={Number(mx)}
                  step={Number(st)}
                  value={Number(p[String(k)] ?? 0.5)}
                  onChange={(e) => setParam(String(k), Number(e.target.value))}
                  className="flex-1 h-1"
                />
              </div>
            ))}
          </>
        )}

        {mod.type === 'chorus' && (
          <>
            {[
              ['rate_hz', 'Rate Hz', 0.1, 5, 0.1],
              ['depth_ms', 'Depth', 0.5, 14, 0.5],
              ['stereo_width', 'Width', 0, 2, 0.05],
              ['mix', 'Mix', 0, 1, 0.02],
            ].map(([k, lbl, mn, mx, st]) => (
              <div
                key={String(k)}
                onContextMenu={(e) => fxCtx(e, String(k), String(lbl), Number(p[String(k)] ?? 0), Number(mn), Number(mx))}
                className="flex items-center justify-between gap-1"
                title="Right-click to automate parameter"
              >
                <span className="text-slate-400 w-12">{lbl}</span>
                <input
                  type="range"
                  min={Number(mn)}
                  max={Number(mx)}
                  step={Number(st)}
                  value={Number(p[String(k)] ?? 0.5)}
                  onChange={(e) => setParam(String(k), Number(e.target.value))}
                  className="flex-1 h-1"
                />
              </div>
            ))}
          </>
        )}

        {mod.type === 'delay' && (
          <>
            <select
              value={p.division ?? '1/8D'}
              onChange={(e) => setParam('division', e.target.value)}
              className="studio-input w-full py-0.5 text-[10px]"
            >
              {['1/4', '1/8', '1/8D', '1/16', '1/4T'].map((d) => (
                <option key={d} value={d}>{d} Tempo Sync</option>
              ))}
            </select>
            {[
              ['feedback', 'Feedbk', 0, 0.85, 0.02],
              ['filter_hz', 'Tone', 600, 10000, 100],
              ['mix', 'Mix', 0, 1, 0.02],
            ].map(([k, lbl, mn, mx, st]) => (
              <div
                key={String(k)}
                onContextMenu={(e) => fxCtx(e, String(k), String(lbl), Number(p[String(k)] ?? 0), Number(mn), Number(mx))}
                className="flex items-center justify-between gap-1"
                title="Right-click to automate parameter"
              >
                <span className="text-slate-400 w-12">{lbl}</span>
                <input
                  type="range"
                  min={Number(mn)}
                  max={Number(mx)}
                  step={Number(st)}
                  value={Number(p[String(k)] ?? 0.3)}
                  onChange={(e) => setParam(String(k), Number(e.target.value))}
                  className="flex-1 h-1"
                />
              </div>
            ))}
          </>
        )}

        {mod.type === 'reverb' && (
          <>
            <select
              value={p.style ?? 'hall'}
              onChange={(e) => setParam('style', e.target.value)}
              className="studio-input w-full py-0.5 text-[10px]"
            >
              <option value="room">Room</option>
              <option value="hall">Hall</option>
              <option value="plate">Plate</option>
              <option value="shimmer">Ambient Shimmer</option>
            </select>
            {[
              ['decay_s', 'Decay', 0.3, 6, 0.1],
              ['damping', 'Damp', 0, 1, 0.02],
              ['mix', 'Mix', 0, 1, 0.02],
            ].map(([k, lbl, mn, mx, st]) => (
              <div
                key={String(k)}
                onContextMenu={(e) => fxCtx(e, String(k), String(lbl), Number(p[String(k)] ?? 0), Number(mn), Number(mx))}
                className="flex items-center justify-between gap-1"
                title="Right-click to automate parameter"
              >
                <span className="text-slate-400 w-12">{lbl}</span>
                <input
                  type="range"
                  min={Number(mn)}
                  max={Number(mx)}
                  step={Number(st)}
                  value={Number(p[String(k)] ?? 0.3)}
                  onChange={(e) => setParam(String(k), Number(e.target.value))}
                  className="flex-1 h-1"
                />
              </div>
            ))}
          </>
        )}

        {mod.type === 'limiter' && (
          <>
            {[
              ['ceiling_db', 'Ceiling', -3, -0.1, 0.1],
              ['threshold_db', 'Thresh', -16, 0, 0.5],
              ['release_ms', 'Release', 20, 400, 10],
            ].map(([k, lbl, mn, mx, st]) => (
              <div
                key={String(k)}
                onContextMenu={(e) => fxCtx(e, String(k), String(lbl), Number(p[String(k)] ?? 0), Number(mn), Number(mx))}
                className="flex items-center justify-between gap-1"
                title="Right-click to automate parameter"
              >
                <span className="text-slate-400 w-12">{lbl}</span>
                <input
                  type="range"
                  min={Number(mn)}
                  max={Number(mx)}
                  step={Number(st)}
                  value={Number(p[String(k)] ?? -1)}
                  onChange={(e) => setParam(String(k), Number(e.target.value))}
                  className="flex-1 h-1"
                />
                <span className="font-mono text-rose-300 w-9 text-right">{Number(p[String(k)] ?? -1).toFixed(1)}</span>
              </div>
            ))}
          </>
        )}
      </div>
    );
  };

  const renderFXRack = (ownerId: string, fxList: FXModule[]) => (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[9px] uppercase text-slate-500 font-mono">
        <span>{tr ? 'Kanal Efektleri' : 'Insert FX'}</span>
        <button
          onClick={() => setAddMenuTrackId(addMenuTrackId === ownerId ? null : ownerId)}
          className="text-sky-400 hover:text-sky-300 flex items-center gap-0.5"
        >
          <Plus className="w-3 h-3" /> {tr ? 'Ekle' : 'Add'}
        </button>
      </div>

      {addMenuTrackId === ownerId && (
        <div className="grid grid-cols-1 gap-0.5 bg-[#0b0e16] border border-[#2c3750] rounded p-1">
          {FX_TYPES.map((f) => (
            <button
              key={f.type}
              onClick={() => {
                addOrUpdateFX(ownerId, f.type);
                setAddMenuTrackId(null);
              }}
              className="text-left px-1.5 py-0.5 text-[10px] hover:bg-sky-500/20 rounded text-slate-200"
            >
              + {f.label}
            </button>
          ))}
        </div>
      )}

      {fxList.map((mod, idx) => {
        const key = `${ownerId}:${mod.id}`;
        const isDraggingThis = dragFxKey === key;
        const isDropTarget = dropFxKey === key;
        return (
          <div
            key={mod.id}
            data-fx-owner={ownerId}
            data-fx-id={mod.id}
            data-fx-idx={idx}
            style={
              isDraggingThis
                ? { transform: `translateY(${fxDragDy}px)`, zIndex: 30, position: 'relative' }
                : undefined
            }
            className={`bg-[#161b28] border rounded p-1 ${
              isDraggingThis
                ? 'ring-2 ring-sky-400 shadow-2xl border-sky-400'
                : 'transition-colors'
            } ${
              isDropTarget
                ? 'border-t-2 border-t-sky-400 border-sky-400/60 shadow-[inset_0_2px_0_0_#38bdf8]'
                : 'border-[#263047]'
            }`}
          >
            <div className="flex items-center justify-between gap-1">
              <span
                onMouseDown={(e) => startFxDrag(e, ownerId, mod, idx)}
                className="cursor-grab active:cursor-grabbing text-slate-500 hover:text-sky-300 shrink-0"
                data-vtip-title="Reorder FX Slot"
                data-vtip-desc="Grab and drag this FX unit directly up or down in the signal chain."
              >
                <GripVertical className="w-3 h-3" />
              </span>
              <button
                onClick={() => addOrUpdateFX(ownerId, mod.type, undefined, !mod.enabled, mod.id, false)}
                className={`p-0.5 rounded ${mod.enabled ? 'text-emerald-400' : 'text-slate-600'}`}
                data-vtip-title={mod.enabled ? `Bypass ${mod.type.toUpperCase()}` : `Enable ${mod.type.toUpperCase()}`}
                data-vtip-desc="Toggle this insert effect on or off in the channel chain."
              >
                <Power className="w-3 h-3" />
              </button>
              <button
                onClick={() => setExpandedFxId(expandedFxId === mod.id ? null : mod.id)}
                className="flex-1 text-left text-[10px] font-medium uppercase truncate text-slate-200 hover:text-sky-300"
                data-vtip-title={`Edit ${mod.type.toUpperCase()}`}
                data-vtip-desc="Expand or collapse inline knobs and curves for this effect."
              >
                {mod.type}
              </button>
              <button
                onClick={() => reorderFX(ownerId, idx, -1)}
                className="text-slate-500 hover:text-white"
                data-vtip-title="Move FX Earlier"
                data-vtip-desc="Move this effect one slot earlier in the signal chain."
              >
                <ArrowUp className="w-2.5 h-2.5" />
              </button>
              <button
                onClick={() => reorderFX(ownerId, idx, 1)}
                className="text-slate-500 hover:text-white"
                data-vtip-title="Move FX Later"
                data-vtip-desc="Move this effect one slot later in the signal chain."
              >
                <ArrowDown className="w-2.5 h-2.5" />
              </button>
              <button
                onClick={() => addOrUpdateFX(ownerId, mod.type, undefined, false, mod.id, true)}
                className="text-slate-500 hover:text-rose-400"
                data-vtip-title={`Remove ${mod.type.toUpperCase()}`}
                data-vtip-desc="Delete this effect from the track rack."
              >
                <Trash2 className="w-2.5 h-2.5" />
              </button>
            </div>
            {expandedFxId === mod.id && renderFXEditor(ownerId, mod)}
          </div>
        );
      })}
    </div>
  );

  const renderChannelStrip = (track: Track) => {
    const pk = Math.min(100, Math.round((meters.trackPeaks[track.id] || 0) * 115));
    const sel = track.id === selectedTrackId;
    return (
      <div
        key={track.id}
        onClick={() => selectTrack(track.id)}
        className={`w-48 shrink-0 virgo-panel border rounded-md p-2 flex flex-col justify-between gap-2 ${
          sel ? 'border-[var(--v-primary-green)]' : 'border-[var(--v-border)]'
        }`}
      >
        <div className="space-y-2 overflow-y-auto max-h-[210px] pr-0.5">
          <div className="flex items-center gap-1.5 border-b border-[#232b3e] pb-1">
            <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: track.color }} />
            <span className="text-xs font-semibold truncate text-white">{track.name}</span>
          </div>

          {renderFXRack(track.id, track.fx)}

          {/* Sends */}
          <div className="pt-1 border-t border-[#1f2738] space-y-1 text-[10px]">
            <div
              onContextMenu={(e) =>
                openAutomateMenu(e, {
                  trackId: track.id,
                  target: 'reverb_send',
                  label: `${track.name} · Reverb Send`,
                  seedValue: track.send_reverb,
                })
              }
              className="flex items-center justify-between gap-1"
              title="Right-click to automate Reverb Send"
            >
              <span className="text-slate-400">{tr ? 'Reverb Gönd.' : 'Rev Send'}</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.02}
                value={track.send_reverb}
                onChange={(e) => updateTrackMixer(track.id, { send_reverb: Number(e.target.value) })}
                className="w-20 h-1"
              />
            </div>
            <div
              onContextMenu={(e) =>
                openAutomateMenu(e, {
                  trackId: track.id,
                  target: 'delay_send',
                  label: `${track.name} · Delay Send`,
                  seedValue: track.send_delay,
                })
              }
              className="flex items-center justify-between gap-1"
              title="Right-click to automate Delay Send"
            >
              <span className="text-slate-400">{tr ? 'Delay Gönd.' : 'Del Send'}</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.02}
                value={track.send_delay}
                onChange={(e) => updateTrackMixer(track.id, { send_delay: Number(e.target.value) })}
                className="w-20 h-1"
              />
            </div>
          </div>
        </div>

        {/* Bottom Pan / M-S-R / Meter / Volume Fader */}
        <div className="space-y-2 border-t border-[#232b3e] pt-2">
          <div
            onContextMenu={(e) =>
              openAutomateMenu(e, {
                trackId: track.id,
                target: 'pan',
                label: `${track.name} · Pan`,
                seedValue: (track.pan + 1) * 0.5,
              })
            }
            className="flex items-center justify-between text-[10px]"
            title="Right-click to automate Pan"
          >
            <span className="text-slate-500">Pan</span>
            <input
              type="range"
              min={-1}
              max={1}
              step={0.05}
              value={track.pan}
              onChange={(e) => updateTrackMixer(track.id, { pan: Number(e.target.value) })}
              className="w-24 h-1"
            />
            <span className="font-mono text-slate-300 w-7 text-right">
              {track.pan === 0 ? 'C' : track.pan < 0 ? `L${Math.round(-track.pan * 50)}` : `R${Math.round(track.pan * 50)}`}
            </span>
          </div>

          <div className="flex items-center gap-1 justify-center">
            <button
              onClick={() => updateTrackMixer(track.id, { mute: !track.mute })}
              className={`flex-1 py-0.5 rounded text-[10px] font-bold ${
                track.mute ? 'bg-amber-500 text-black' : 'bg-[#1c2334] text-slate-400'
              }`}
              data-vtip-title={track.mute ? 'Unmute Channel' : 'Mute Channel'}
              data-vtip-key="M"
              data-vtip-desc="Silence or restore this channel in the master mix."
            >
              M
            </button>
            <button
              onClick={() => updateTrackMixer(track.id, { solo: !track.solo })}
              className={`flex-1 py-0.5 rounded text-[10px] font-bold ${
                track.solo ? 'bg-sky-400 text-black' : 'bg-[#1c2334] text-slate-400'
              }`}
              data-vtip-title={track.solo ? 'Unsolo Channel' : 'Solo Channel'}
              data-vtip-key="S"
              data-vtip-desc="Isolate this channel so only soloed channels play."
            >
              S
            </button>
            <button
              onClick={() => updateTrackMixer(track.id, { armed: !track.armed })}
              className={`flex-1 py-0.5 rounded text-[10px] font-bold ${
                track.armed ? 'bg-rose-500 text-white' : 'bg-[#1c2334] text-slate-400'
              }`}
              data-vtip-title={track.armed ? 'Disarm Channel' : 'Record Arm'}
              data-vtip-desc="Arm this track to capture live audio or MIDI recording."
            >
              R
            </button>
          </div>

          {/* Live Peak Meter + Fader */}
          <div className="flex items-center gap-2">
            <div className="flex-1 flex flex-col gap-1">
              <div className="h-2 bg-[#0a0d14] rounded overflow-hidden">
                <div
                  className={`h-full transition-all duration-75 ${
                    pk > 92 ? 'bg-rose-500' : pk > 72 ? 'bg-amber-400' : 'bg-emerald-400'
                  }`}
                  style={{ width: `${pk}%` }}
                />
              </div>
              <input
                type="range"
                min={0}
                max={1.35}
                step={0.01}
                value={track.volume}
                onChange={(e) => updateTrackMixer(track.id, { volume: Number(e.target.value) })}
                onContextMenu={(e) =>
                  openAutomateMenu(e, {
                    trackId: track.id,
                    target: 'volume',
                    label: `${track.name} · Volume`,
                    seedValue: Math.max(0, Math.min(1, track.volume / 1.5)),
                  })
                }
                className="w-full h-1.5"
                title="Drag to set Volume · Right-click to automate"
              />
            </div>
            <span className="font-mono text-[10px] text-slate-300 w-12 text-right">
              {linearToDbString(track.volume)}
            </span>
          </div>
        </div>
      </div>
    );
  };

  const masterPk = Math.min(100, Math.round(Math.max(meters.masterPeakL, meters.masterPeakR) * 100));

  return (
    <div className="h-full virgo-bg flex flex-col overflow-hidden">
      <div className="px-3 pt-2 shrink-0">
        <FeatureInfoCard
          id="mixer-fx-card"
          topicId="mixing-and-fx-basics"
          title="Console Mixer & Signal Flow"
          summary="Drag FX handles to reorder processing, balance track faders against Spica Master LUFS, or right-click any fader/FX knob to automate it."
          compact
        />
      </div>
      <div className="flex-1 p-3 flex gap-2.5 overflow-x-auto min-h-0">
      {project.tracks.map(renderChannelStrip)}

      {/* Master Bus Strip */}
      <div className="w-52 shrink-0 virgo-surface border border-[var(--v-primary-yellow)]/50 rounded-md p-2 flex flex-col justify-between gap-2 ml-auto">
        <div className="space-y-2 overflow-y-auto max-h-[215px]">
          <div className="flex items-center justify-between border-b border-[var(--v-border)] pb-1">
            <span className="text-xs font-bold text-[var(--v-primary-yellow)] tracking-wide">SPICA MASTER</span>
            <span className="text-[10px] font-mono text-slate-400">
              {meters.masterLufs <= -65 ? '-inf' : `${meters.masterLufs.toFixed(1)} LUFS`}
            </span>
          </div>
          {renderFXRack('master', project.master_fx)}
        </div>

        <div className="space-y-1.5 border-t border-[#2b3550] pt-2">
          <div className="h-2.5 bg-[#090c12] rounded overflow-hidden">
            <div
              className={`h-full transition-all duration-75 ${
                masterPk > 95 ? 'bg-rose-500' : masterPk > 75 ? 'bg-amber-400' : 'bg-sky-400'
              }`}
              style={{ width: `${masterPk}%` }}
            />
          </div>
          <div className="flex items-center justify-between gap-2">
            <input
              type="range"
              min={0}
              max={1.25}
              step={0.01}
              value={project.transport.master_volume}
              onChange={(e) => updateTransport({ master_volume: Number(e.target.value) })}
              className="flex-1 h-1.5"
            />
            <span className="font-mono text-[10px] text-sky-300 w-12 text-right">
              {linearToDbString(project.transport.master_volume)}
            </span>
          </div>
        </div>
      </div>
      </div>
      {automateMenuPortal}
    </div>
  );
};
