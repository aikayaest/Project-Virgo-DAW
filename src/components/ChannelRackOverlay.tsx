import React, { useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Disc3,
  GripHorizontal,
  Layers,
  Music2,
  Plus,
  X,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useDawStore } from '../store/useDawStore';
import { usePlaybackStore } from '../store/usePlaybackStore';
import { audioEngine } from '../audio/AudioEngine';
import { NOTE_NAMES } from '../audio/musicTheory';
import { Track } from '../types/daw';
import { useI18n } from '../data/i18n';

const STEPS_COUNT = 16;

function getRootMidi(keyName: string, octave = 3): number {
  const idx = NOTE_NAMES.indexOf(keyName);
  return (octave + 1) * 12 + (idx >= 0 ? idx : 0);
}

export const ChannelRackOverlay: React.FC = () => {
  const {
    project,
    selectedTrackId,
    showChannelRack,
    setShowChannelRack,
    selectTrack,
    updateTrackMixer,
    commitProject,
    addTrack,
    setWorkspaceLayout,
    setActiveBottomTab,
    isPlaying,
  } = useDawStore(
    useShallow((s) => ({
      project: s.project,
      selectedTrackId: s.selectedTrackId,
      showChannelRack: s.showChannelRack,
      setShowChannelRack: s.setShowChannelRack,
      selectTrack: s.selectTrack,
      updateTrackMixer: s.updateTrackMixer,
      commitProject: s.commitProject,
      addTrack: s.addTrack,
      setWorkspaceLayout: s.setWorkspaceLayout,
      setActiveBottomTab: s.setActiveBottomTab,
      isPlaying: s.isPlaying,
    }))
  );
  const currentBeat = usePlaybackStore((s) => s.currentBeat);
  const { lang } = useI18n();
  const tr = lang === 'tr';

  const [collapsed, setCollapsed] = useState(false);
  const [pos, setPos] = useState<{ x: number; y: number }>({ x: 36, y: 74 });
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  const activeStep = isPlaying ? Math.floor(currentBeat / 0.25) % STEPS_COUNT : -1;

  const rackTracks = useMemo(
    () => (project?.tracks || []).filter((t) => t.type === 'drums' || t.type === 'midi' || t.type === 'sf2'),
    [project?.tracks]
  );

  if (!showChannelRack || !project) return null;

  const startDrag = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    dragRef.current = { startX: e.clientX, startY: e.clientY, origX: pos.x, origY: pos.y };
    const onMove = (me: MouseEvent) => {
      if (!dragRef.current) return;
      const nx = Math.max(8, Math.min(window.innerWidth - 320, dragRef.current.origX + (me.clientX - dragRef.current.startX)));
      const ny = Math.max(44, Math.min(window.innerHeight - 64, dragRef.current.origY + (me.clientY - dragRef.current.startY)));
      setPos({ x: nx, y: ny });
    };
    const onUp = () => {
      dragRef.current = null;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const toggleDrumStep = (track: Track, laneIdx: number, stepIdx: number) => {
    if (!track.step_sequencer) return;
    const lane = track.step_sequencer.lanes[laneIdx];
    if (!lane) return;
    const willBeOn = !lane.steps[stepIdx];
    if (willBeOn) {
      audioEngine.previewDrumPad(track, lane.sample_key, lane.velocities[stepIdx] ?? 105);
    }
    const next = structuredClone(project);
    const trk = next.tracks.find((t) => t.id === track.id);
    if (!trk?.step_sequencer?.lanes[laneIdx]) return;
    trk.step_sequencer.lanes[laneIdx].steps[stepIdx] = willBeOn;
    commitProject(next, `Channel Rack: ${lane.name} step ${stepIdx + 1}`);
  };

  const toggleMidiStep = (track: Track, stepIdx: number) => {
    const beat = stepIdx * 0.25;
    const rootPitch = getRootMidi(project.transport.key, track.name.toLowerCase().includes('bass') ? 2 : 4);
    const next = structuredClone(project);
    const trk = next.tracks.find((t) => t.id === track.id);
    if (!trk) return;

    let clip = trk.clips.find((c) => c.type === 'midi');
    if (!clip) {
      clip = {
        id: `clip_${Math.random().toString(16).slice(2, 10)}`,
        name: `${trk.name} Pattern`,
        type: 'midi',
        start_beat: 0,
        duration_beats: Math.max(4, project.transport.time_signature_num || 4),
        offset_beats: 0,
        fade_in_beats: 0,
        fade_out_beats: 0,
        gain: 1,
        notes: [],
        use_processed: true,
        waveform_peaks: [],
        pitch_curve: [],
        autotune: { enabled: false, mode: 'transparent', key: null, scale: null, custom_notes: [], retune_speed_ms: 35, humanize: 0.35, formant_shift_st: 0, mix: 1 },
        vocal_chain: { enabled: false, preset_name: 'Pop Glossy Present', noise_gate_db: -48, de_esser_amount: 0.35, eq_hpf_hz: 85, eq_warmth_db: 1.5, eq_presence_db: 3, eq_air_db: 2, comp_threshold_db: -18, comp_ratio: 4, warmth_drive: 0.15, reverb_send: 0.22, delay_send: 0.12, harmony_enabled: false, harmony_mode: 'unison_double', harmony_mix: 0.3, harmony_spread: 0.8 },
        voice_changer: { enabled: false, mode: 'off', pitch_shift_st: 0, formant_shift_st: 0, robot_mix: 0, drive: 0 },
        vocaloid_backend: 'hybrid_vocaloid',
      };
      trk.clips.push(clip);
    }

    const existingIdx = clip.notes.findIndex((n) => Math.abs(n.start_beat - beat) < 0.05);
    if (existingIdx >= 0) {
      clip.notes.splice(existingIdx, 1);
    } else {
      audioEngine.previewNote(track, rootPitch, 102, 0.22);
      clip.notes.push({
        id: `note_${Math.random().toString(16).slice(2, 10)}`,
        pitch: rootPitch,
        start_beat: beat,
        duration_beat: 0.25,
        velocity: 102,
      });
    }
    commitProject(next, `Channel Rack: ${track.name} step ${stepIdx + 1}`);
  };

  return (
    <div
      style={{ left: pos.x, top: pos.y }}
      className="fixed z-40 w-[640px] max-w-[calc(100vw-24px)] virgo-panel border border-[var(--v-primary-green)]/45 rounded-lg shadow-[0_18px_48px_rgba(0,0,0,0.68)] overflow-hidden select-none backdrop-blur-md"
    >
      {/* Draggable Title Header */}
      <div
        onMouseDown={startDrag}
        className="h-9 px-3 bg-[var(--v-surface)] border-b border-[var(--v-border)] flex items-center justify-between gap-2 cursor-grab active:cursor-grabbing"
      >
        <div className="flex items-center gap-2 min-w-0">
          <GripHorizontal className="w-3.5 h-3.5 text-[var(--v-muted)] shrink-0" />
          <Layers className="w-3.5 h-3.5 text-amber-300 shrink-0" />
          <span className="text-xs font-semibold text-[var(--v-text)] truncate">
            {tr ? 'Kanal Rafı (Channel Rack)' : 'Channel Rack'}
          </span>
          <span className="text-[10px] font-mono text-[var(--v-muted)] bg-[var(--v-elevated)] px-1.5 py-0.5 rounded">
            F6 · 16-Step
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            onClick={() => addTrack('Synth Rack', 'midi')}
            className="studio-btn py-0.5 px-1.5 text-[10px]"
            title={tr ? 'Yeni Synth Kanalı Ekle' : 'Add Synth Channel'}
          >
            <Plus className="w-3 h-3 text-[var(--v-primary-green)]" /> Synth
          </button>
          <button
            onClick={() => addTrack('Drums Rack', 'drums')}
            className="studio-btn py-0.5 px-1.5 text-[10px]"
            title={tr ? 'Yeni Davul Kanalı Ekle' : 'Add Drum Channel'}
          >
            <Disc3 className="w-3 h-3 text-[var(--v-support-purple)]" /> {tr ? 'Davul' : 'Drums'}
          </button>
          <button
            onClick={() => setCollapsed((c) => !c)}
            className="p-1 rounded hover:bg-white/10 text-[var(--v-muted)] hover:text-white"
            title={collapsed ? 'Expand Channel Rack' : 'Collapse Channel Rack'}
          >
            {collapsed ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
          </button>
          <button
            onClick={() => setShowChannelRack(false)}
            className="p-1 rounded hover:bg-rose-500/20 text-[var(--v-muted)] hover:text-rose-300"
            title="Close Channel Rack (F6)"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Rack Body */}
      {!collapsed && (
        <div className="max-h-[52vh] overflow-y-auto p-2.5 space-y-1.5 bg-[var(--v-bg)]/90">
          {rackTracks.length === 0 ? (
            <div className="py-6 text-center text-xs text-[var(--v-muted)]">
              {tr
                ? 'Henüz Synth veya Davul kanalı yok. Yukarıdan ekleyin.'
                : 'No Synth or Drum channels yet. Add one above.'}
            </div>
          ) : (
            rackTracks.map((track) => {
              const isSelected = track.id === selectedTrackId;
              const isDrum = track.type === 'drums' && track.step_sequencer;

              if (isDrum && track.step_sequencer) {
                return (
                  <div
                    key={track.id}
                    className={`rounded-md border p-1.5 space-y-1 ${
                      isSelected
                        ? 'border-[var(--v-primary-green)]/50 bg-[var(--v-elevated)]/70'
                        : 'border-[var(--v-border-soft)] bg-[var(--v-surface)]/55'
                    }`}
                  >
                    <div className="flex items-center justify-between px-1 pb-0.5">
                      <div
                        onClick={() => selectTrack(track.id)}
                        className="flex items-center gap-1.5 cursor-pointer min-w-0"
                      >
                        <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: track.color }} />
                        <span className="text-[11px] font-semibold text-slate-200 truncate">{track.name}</span>
                        <span className="text-[9px] font-mono text-[var(--v-muted)]">
                          ({track.instrument.drum_kit})
                        </span>
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => updateTrackMixer(track.id, { mute: !track.mute })}
                          className={`w-5 h-5 rounded text-[9px] font-bold border ${
                            track.mute
                              ? 'bg-amber-400 text-black border-amber-300'
                              : 'bg-[var(--v-surface)] text-slate-400 border-[var(--v-border)] hover:text-white'
                          }`}
                          title="Mute"
                        >
                          M
                        </button>
                        <button
                          onClick={() => updateTrackMixer(track.id, { solo: !track.solo })}
                          className={`w-5 h-5 rounded text-[9px] font-bold border ${
                            track.solo
                              ? 'bg-sky-400 text-black border-sky-300'
                              : 'bg-[var(--v-surface)] text-slate-400 border-[var(--v-border)] hover:text-white'
                          }`}
                          title="Solo"
                        >
                          S
                        </button>
                        <input
                          type="range"
                          min={0}
                          max={1.4}
                          step={0.02}
                          value={track.volume}
                          onChange={(e) => updateTrackMixer(track.id, { volume: Number(e.target.value) })}
                          className="w-14 accent-[var(--v-primary-green)]"
                          title={`Volume: ${Math.round(track.volume * 100)}%`}
                        />
                      </div>
                    </div>

                    {track.step_sequencer.lanes.slice(0, 6).map((lane, laneIdx) => (
                      <div key={lane.id} className="flex items-center gap-1.5">
                        <button
                          onClick={() => audioEngine.previewDrumPad(track, lane.sample_key, 108)}
                          className="w-24 shrink-0 px-2 py-1 rounded text-left text-[10px] font-mono text-slate-200 bg-[#121722] border border-[#263046] hover:border-[var(--v-primary-green)]/60 truncate"
                          title={`Audition ${lane.name}`}
                        >
                          {lane.name}
                        </button>
                        <div
                          className="flex-1 grid gap-0.5"
                          style={{ gridTemplateColumns: 'repeat(16, minmax(0, 1fr))' }}
                        >
                          {Array.from({ length: STEPS_COUNT }).map((_, stepIdx) => {
                            const on = !!lane.steps[stepIdx];
                            const isBeatGroupAlt = Math.floor(stepIdx / 4) % 2 === 1;
                            const isNow = activeStep === stepIdx;
                            return (
                              <button
                                key={stepIdx}
                                onClick={() => toggleDrumStep(track, laneIdx, stepIdx)}
                                className={`h-6 rounded-[3px] border transition-all ${
                                  on
                                    ? 'border-white/50 shadow-[0_0_8px_-2px_var(--v-glow)]'
                                    : isBeatGroupAlt
                                    ? 'bg-[#1a1f2d] border-[#293247] hover:border-slate-400'
                                    : 'bg-[#111520] border-[#21293b] hover:border-slate-400'
                                } ${isNow ? 'ring-1 ring-[var(--v-primary-yellow)]' : ''}`}
                                style={on ? { backgroundColor: track.color } : undefined}
                              />
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                );
              }

              // MIDI / SF2 Channel Row
              const firstMidiClip = track.clips.find((c) => c.type === 'midi');
              const activeStepBeats = new Set(
                (firstMidiClip?.notes || [])
                  .filter((n) => n.start_beat >= 0 && n.start_beat < 4)
                  .map((n) => Math.round(n.start_beat / 0.25))
              );

              return (
                <div
                  key={track.id}
                  className={`rounded-md border px-2 py-1.5 flex items-center gap-2 ${
                    isSelected
                      ? 'border-[var(--v-primary-green)]/50 bg-[var(--v-elevated)]/70'
                      : 'border-[var(--v-border-soft)] bg-[var(--v-surface)]/55'
                  }`}
                >
                  {/* Mute / Solo */}
                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      onClick={() => updateTrackMixer(track.id, { mute: !track.mute })}
                      className={`w-5 h-5 rounded text-[9px] font-bold border ${
                        track.mute
                          ? 'bg-amber-400 text-black border-amber-300'
                          : 'bg-[var(--v-surface)] text-slate-400 border-[var(--v-border)] hover:text-white'
                      }`}
                      title="Mute"
                    >
                      M
                    </button>
                    <button
                      onClick={() => updateTrackMixer(track.id, { solo: !track.solo })}
                      className={`w-5 h-5 rounded text-[9px] font-bold border ${
                        track.solo
                          ? 'bg-sky-400 text-black border-sky-300'
                          : 'bg-[var(--v-surface)] text-slate-400 border-[var(--v-border)] hover:text-white'
                      }`}
                      title="Solo"
                    >
                      S
                    </button>
                  </div>

                  {/* Channel Name Pill */}
                  <button
                    onClick={() => {
                      selectTrack(track.id, firstMidiClip?.id || null);
                      audioEngine.previewNote(track, getRootMidi(project.transport.key, 4), 100, 0.35);
                    }}
                    className="w-28 shrink-0 px-2 py-1 rounded text-left text-[11px] font-semibold text-slate-100 bg-[#121722] border border-[#263046] hover:border-[var(--v-primary-green)]/60 flex items-center gap-1.5 truncate"
                    title={`${track.name} · ${track.instrument.preset_name}`}
                  >
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: track.color }} />
                    <span className="truncate">{track.name}</span>
                  </button>

                  {/* 16-Step Quick Sketch Grid */}
                  <div
                    className="flex-1 grid gap-0.5"
                    style={{ gridTemplateColumns: 'repeat(16, minmax(0, 1fr))' }}
                  >
                    {Array.from({ length: STEPS_COUNT }).map((_, stepIdx) => {
                      const on = activeStepBeats.has(stepIdx);
                      const isBeatGroupAlt = Math.floor(stepIdx / 4) % 2 === 1;
                      const isNow = activeStep === stepIdx;
                      return (
                        <button
                          key={stepIdx}
                          onClick={() => toggleMidiStep(track, stepIdx)}
                          className={`h-6 rounded-[3px] border transition-all ${
                            on
                              ? 'border-white/50 shadow-[0_0_8px_-2px_var(--v-glow)]'
                              : isBeatGroupAlt
                              ? 'bg-[#1a1f2d] border-[#293247] hover:border-slate-400'
                              : 'bg-[#111520] border-[#21293b] hover:border-slate-400'
                          } ${isNow ? 'ring-1 ring-[var(--v-primary-yellow)]' : ''}`}
                          style={on ? { backgroundColor: track.color } : undefined}
                          title={`Step ${stepIdx + 1}`}
                        />
                      );
                    })}
                  </div>

                  {/* Quick Jump to Full-Screen Piano Roll */}
                  <button
                    onClick={() => {
                      selectTrack(track.id, firstMidiClip?.id || null);
                      setActiveBottomTab('piano_roll');
                      setWorkspaceLayout('piano_roll');
                      setShowChannelRack(false);
                    }}
                    className="studio-btn py-1 px-1.5 text-[10px] shrink-0 text-[var(--v-primary-green)] border-[var(--v-primary-green)]/40"
                    title={tr ? 'Bu kanal için tam ekran Piano Roll aç (F7)' : 'Open full-screen Piano Roll for this channel (F7)'}
                  >
                    <Music2 className="w-3 h-3" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
};
