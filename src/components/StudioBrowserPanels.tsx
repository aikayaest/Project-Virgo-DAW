import React, { useEffect, useMemo, useState } from 'react';
import {
  Brain,
  Disc3,
  GripVertical,
  Mic,
  Music,
  Play,
  Plug,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  Volume2,
} from 'lucide-react';
import { useDawStore } from '../store/useDawStore';
import { usePlaybackStore } from '../store/usePlaybackStore';
import { StudioDragPayload, useDragStore } from '../store/useDragStore';
import { audioEngine } from '../audio/AudioEngine';
import { PluginHostStats, ScannedPluginInfo, virgoBridge } from '../ipc/virgoBridge';
import { useI18n } from '../data/i18n';
import { FeatureInfoCard } from './FeatureInfoCard';

/**
 * Starts a tactile pointer drag for any browser asset (Synth Preset, SF2, Drum Kit, SFX, Plugin).
 * Drops cleanly onto `[data-drop-track-id]` rows or `[data-drop-timeline="1"]` in ArrangementView!
 */
export function startAssetPointerDrag(
  e: React.MouseEvent,
  opts: {
    payload: StudioDragPayload;
    title: string;
    subtitle?: string;
    badge?: string;
    accent?: string;
  }
) {
  if (e.button !== 0) return;
  const rawTarget = e.target as HTMLElement | null;
  const nestedInteractive = rawTarget?.closest('button, input, select, textarea, a');
  if (nestedInteractive && nestedInteractive !== e.currentTarget) return;
  const startX = e.clientX;
  const startY = e.clientY;
  let dragging = false;

  const findDropTarget = (clientX: number, clientY: number) => {
    const el = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
    if (!el) return { kind: 'none' as const };
    const trackEl = el.closest('[data-drop-track-id]') as HTMLElement | null;
    if (trackEl) {
      const trackId = trackEl.getAttribute('data-drop-track-id') || '';
      const trackName = trackEl.getAttribute('data-drop-track-name') || 'Track';
      const beatPx = Number(trackEl.getAttribute('data-drop-px-per-beat') || '28');
      const rect = trackEl.getBoundingClientRect();
      const beat = Math.max(0, Math.round(((clientX - rect.left) / Math.max(8, beatPx)) * 4) / 4);
      return { kind: 'track' as const, trackId, trackName, beat };
    }
    const timelineEl = el.closest('[data-drop-timeline="1"]') as HTMLElement | null;
    if (timelineEl) {
      const beatPx = Number(timelineEl.getAttribute('data-drop-px-per-beat') || '28');
      const rect = timelineEl.getBoundingClientRect();
      const beat = Math.max(0, Math.round(((clientX - rect.left) / Math.max(8, beatPx)) * 4) / 4);
      return { kind: 'timeline' as const, beat };
    }
    return { kind: 'none' as const };
  };

  const onMove = (me: MouseEvent) => {
    if (!dragging && Math.hypot(me.clientX - startX, me.clientY - startY) < 6) return;
    const target = findDropTarget(me.clientX, me.clientY);
    let hint = 'Drag onto a track or timeline';
    let validDrop = false;
    if (target.kind === 'track') {
      validDrop = true;
      hint =
        opts.payload.kind === 'sfx_sample'
          ? `Drop on "${target.trackName}" @ beat ${target.beat}`
          : opts.payload.kind === 'track_preset'
          ? `Add ${opts.payload.tracksCount} preset track(s) to session`
          : opts.payload.kind === 'plugin'
          ? `Insert plugin on "${target.trackName}"`
          : `Load onto "${target.trackName}"`;
    } else if (target.kind === 'timeline') {
      validDrop = true;
      hint =
        opts.payload.kind === 'sfx_sample'
          ? `Place SFX at beat ${target.beat}`
          : opts.payload.kind === 'track_preset'
          ? `Add ${opts.payload.tracksCount} preset track(s) to session`
          : 'Create new track on timeline';
    }

    if (!dragging) {
      dragging = true;
      useDragStore.getState().startDrag({
        ...opts,
        x: me.clientX,
        y: me.clientY,
        hint,
        validDrop,
      });
    } else {
      useDragStore.getState().moveDrag(me.clientX, me.clientY, hint, validDrop);
    }
  };

  const onUp = (ue: MouseEvent) => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    if (!dragging) return;
    const target = findDropTarget(ue.clientX, ue.clientY);
    useDragStore.getState().endDrag();
    if (target.kind === 'none') return;

    const daw = useDawStore.getState();
    const p = opts.payload;

    if (p.kind === 'sfx_sample') {
      void daw.addSfxToTimeline(p.path, target.beat, target.kind === 'track' ? target.trackId : null, p.name);
      return;
    }

    if (p.kind === 'track_preset' && virgoBridge.isDesktop()) {
      void virgoBridge
        .presetApply(p.presetId)
        .then((res) => {
          if (res.first_track_id) daw.selectTrack(res.first_track_id);
          daw.notify(`Added preset "${res.name}" (${res.added_tracks} track${res.added_tracks === 1 ? '' : 's'})`, 'ui');
        })
        .catch((err) => daw.notify(`Preset load failed: ${err?.message || err}`, 'error'));
      return;
    }

    if (p.kind === 'synth_preset') {
      if (target.kind === 'track') {
        void daw.setTrackInstrument(target.trackId, { engine: 'synth', preset_name: p.name });
        daw.notify(`Loaded synth preset "${p.name}" onto "${target.trackName}"`, 'ui');
      } else {
        void daw.addTrack(p.name, 'midi', p.name);
      }
      return;
    }

    if (p.kind === 'drum_kit') {
      if (target.kind === 'track') {
        void daw.setTrackInstrument(target.trackId, { engine: 'drums', drum_kit: p.kitId, preset_name: p.name });
        daw.notify(`Loaded drum kit "${p.name}" onto "${target.trackName}"`, 'ui');
      } else {
        void daw.addTrack(p.name, 'drums', p.kitId);
      }
      return;
    }

    if (p.kind === 'sf2_instrument') {
      if (target.kind === 'track') {
        void daw.setTrackInstrument(target.trackId, {
          engine: 'sf2',
          sf2_path: p.sf2Path,
          sf2_bank: p.bank,
          sf2_program: p.program,
          preset_name: p.name,
        });
        daw.notify(`Loaded SoundFont "${p.name}" onto "${target.trackName}"`, 'ui');
      } else {
        void daw.addTrack(p.name, 'sf2');
      }
      return;
    }

    if (p.kind === 'plugin' && virgoBridge.isDesktop()) {
      void (async () => {
        let tid = target.kind === 'track' ? target.trackId : null;
        if (!tid) {
          await daw.addTrack(p.name, 'midi');
          tid = useDawStore.getState().selectedTrackId;
        }
        if (!tid) return;
        try {
          const res = await virgoBridge.pluginsLoadSlot({
            track_id: tid,
            format: p.format,
            path: p.path,
            plugin_id: p.pluginId,
            name: p.name,
            vendor: p.vendor,
          });
          daw.notify(`Inserted ${p.format.toUpperCase()} "${p.name}" (PDC ${res.latency_samples} smp)`, 'ui');
        } catch (err: any) {
          daw.notify(`Plugin load failed: ${err?.message || err}`, 'error');
        }
      })();
    }
  };

  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
}

/** Standalone Instruments & Presets Panel (dockable anywhere or split-stacked with SFX!) */
export const InstrumentsBrowserPanel: React.FC = () => {
  const catalog = useDawStore((s) => s.catalog);
  const addTrack = useDawStore((s) => s.addTrack);
  const { lang } = useI18n();
  const tr = lang === 'tr';
  const [query, setQuery] = useState('');

  const synthEntries = useMemo(() => {
    const entries = Object.entries(catalog?.synth_presets || {});
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(
      ([name, meta]) => name.toLowerCase().includes(q) || (meta.genre || '').toLowerCase().includes(q)
    );
  }, [catalog?.synth_presets, query]);

  const drumEntries = useMemo(() => {
    const entries = Object.entries(catalog?.drum_kits || {});
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(
      ([id, meta]) =>
        id.toLowerCase().includes(q) ||
        (meta.name || '').toLowerCase().includes(q) ||
        (meta.genre || '').toLowerCase().includes(q)
    );
  }, [catalog?.drum_kits, query]);

  return (
    <div className="h-full flex flex-col overflow-hidden">
      <div className="px-2.5 py-2 border-b border-[var(--v-border-soft)] shrink-0">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-[var(--v-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tr ? 'Synth, SF2 veya davul ara…' : 'Search synths, SF2, kits…'}
            className="studio-input w-full pl-8 py-1 text-[11px]"
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-2.5 space-y-3">
        <FeatureInfoCard
          id="instruments-drag-card"
          topicId="synths-and-soundfonts"
          title="Drag or Click Instruments"
          summary="Grab any preset or drum kit and drag it directly onto a track (or empty timeline) to load instantly."
          compact
        />

        {/* Quick Add Track Row */}
        <div className="grid grid-cols-2 gap-1.5">
          <button
            onClick={() => void addTrack('Synth Track', 'midi')}
            className="px-2 py-1.5 rounded-md virgo-card hover:border-[var(--v-primary-green)]/60 text-[11px] font-medium flex items-center gap-1.5 transition-all virgo-press"
            data-vtip-title="New Synth Track"
            data-vtip-desc="Creates an empty polyphonic synthesizer / MIDI track."
          >
            <Sparkles className="w-3.5 h-3.5 text-[var(--v-primary-green)] shrink-0" />
            <span className="truncate">Synth</span>
          </button>
          <button
            onClick={() => void addTrack('Acoustic SF2', 'sf2')}
            className="px-2 py-1.5 rounded-md virgo-card hover:border-[var(--v-primary-yellow)]/60 text-[11px] font-medium flex items-center gap-1.5 transition-all virgo-press"
            data-vtip-title="New Real Instrument (SF2)"
            data-vtip-desc="Creates a SoundFont acoustic instrument track (piano, guitar, strings)."
          >
            <Music className="w-3.5 h-3.5 text-[var(--v-primary-yellow)] shrink-0" />
            <span className="truncate">Real Inst</span>
          </button>
          <button
            onClick={() => void addTrack('Drums', 'drums')}
            className="px-2 py-1.5 rounded-md virgo-card hover:border-[var(--v-support-purple)]/60 text-[11px] font-medium flex items-center gap-1.5 transition-all virgo-press"
            data-vtip-title="New Drum Kit Track"
            data-vtip-desc="Creates a 16-step drum sequencer & kit track."
          >
            <Disc3 className="w-3.5 h-3.5 text-[var(--v-support-purple)] shrink-0" />
            <span className="truncate">Drums</span>
          </button>
          <button
            onClick={() => void addTrack('Vocal Track', 'audio')}
            className="px-2 py-1.5 rounded-md virgo-card hover:border-[var(--v-support-pink)]/60 text-[11px] font-medium flex items-center gap-1.5 transition-all virgo-press"
            data-vtip-title="New Vocal / Audio Track"
            data-vtip-desc="Creates an audio track for mic recording, vocal FX, or imported stems."
          >
            <Mic className="w-3.5 h-3.5 text-[var(--v-support-pink)] shrink-0" />
            <span className="truncate">Vocal</span>
          </button>
        </div>

        {/* Synth Presets (Draggable!) */}
        <div>
          <div className="text-[10px] font-mono uppercase tracking-wider text-[var(--v-muted)] mb-1.5 px-1">
            {tr ? 'Synth Hazır Ayarları' : 'Synth Presets'} ({synthEntries.length})
          </div>
          <div className="space-y-1">
            {synthEntries.map(([name, meta]) => (
              <div
                key={name}
                onMouseDown={(e) =>
                  startAssetPointerDrag(e, {
                    payload: { kind: 'synth_preset', name, genre: meta.genre },
                    title: name,
                    subtitle: meta.genre || 'Synthesizer Preset',
                    badge: 'SYNTH',
                    accent: '#4ade80',
                  })
                }
                onClick={() => void addTrack(name, 'midi', name)}
                className="w-full px-2 py-1.5 rounded-md hover:bg-[var(--v-surface)] border border-transparent hover:border-[var(--v-border)] flex items-center justify-between gap-1.5 text-left transition-colors group cursor-grab active:cursor-grabbing"
                data-vtip-title={name}
                data-vtip-desc="Drag onto any track to swap its synth, or click to add a new track."
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <GripVertical className="w-3 h-3 text-[var(--v-muted)] opacity-45 group-hover:opacity-100 shrink-0" />
                  <div className="min-w-0">
                    <div className="text-[11px] font-medium text-[var(--v-text)] truncate">{name}</div>
                    {meta.genre && <div className="text-[9.5px] font-mono text-[var(--v-muted)] truncate">{meta.genre}</div>}
                  </div>
                </div>
                <Plus className="w-3.5 h-3.5 text-[var(--v-muted)] group-hover:text-[var(--v-primary-green)] shrink-0" />
              </div>
            ))}
          </div>
        </div>

        {/* Drum Kits (Draggable!) */}
        {drumEntries.length > 0 && (
          <div>
            <div className="text-[10px] font-mono uppercase tracking-wider text-[var(--v-muted)] mb-1.5 px-1">
              {tr ? 'Davul Kitleri' : 'Drum Kits'} ({drumEntries.length})
            </div>
            <div className="space-y-1">
              {drumEntries.map(([id, meta]) => (
                <div
                  key={id}
                  onMouseDown={(e) =>
                    startAssetPointerDrag(e, {
                      payload: { kind: 'drum_kit', kitId: id, name: meta.name || id },
                      title: meta.name || id,
                      subtitle: meta.genre || 'Drum Kit',
                      badge: 'KIT',
                      accent: '#a855f7',
                    })
                  }
                  onClick={() => void addTrack(meta.name || id, 'drums', id)}
                  className="w-full px-2 py-1.5 rounded-md hover:bg-[var(--v-surface)] border border-transparent hover:border-[var(--v-border)] flex items-center justify-between gap-1.5 text-left transition-colors group cursor-grab active:cursor-grabbing"
                  data-vtip-title={meta.name || id}
                  data-vtip-desc="Drag onto a drum track to swap kits, or click to add a new drum track."
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <GripVertical className="w-3 h-3 text-[var(--v-muted)] opacity-45 group-hover:opacity-100 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-[11px] font-medium text-[var(--v-text)] truncate">{meta.name || id}</div>
                      {meta.genre && <div className="text-[9.5px] font-mono text-[var(--v-muted)] truncate">{meta.genre}</div>}
                    </div>
                  </div>
                  <Plus className="w-3.5 h-3.5 text-[var(--v-muted)] group-hover:text-[var(--v-support-purple)] shrink-0" />
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

/** Standalone SFX & Samples Panel (can live right next to or stacked under Instruments!) */
export const SfxSamplesBrowserPanel: React.FC = () => {
  const sfxLibrary = useDawStore((s) => s.sfxLibrary);
  const fetchSfxLibrary = useDawStore((s) => s.fetchSfxLibrary);
  const addSfxToTimeline = useDawStore((s) => s.addSfxToTimeline);
  const { lang } = useI18n();
  const tr = lang === 'tr';
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!sfxLibrary) void fetchSfxLibrary();
    const unsub = virgoBridge.onLibraryUpdated(() => {
      void fetchSfxLibrary();
    });
    return () => unsub();
  }, [sfxLibrary, fetchSfxLibrary]);

  const sfxItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (sfxLibrary?.items || [])
      .filter((item) => !q || item.name.toLowerCase().includes(q) || item.category.toLowerCase().includes(q))
      .slice(0, 100);
  }, [sfxLibrary?.items, query]);

  return (
    <div className="h-full flex flex-col overflow-hidden">
      <div className="px-2.5 py-2 border-b border-[var(--v-border-soft)] shrink-0">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-[var(--v-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tr ? 'Ses efekti veya örnek ara…' : 'Search SFX & samples…'}
            className="studio-input w-full pl-8 py-1 text-[11px]"
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
        <FeatureInfoCard
          id="sfx-drag-card"
          topicId="sfx-and-samples"
          title="Drag SFX Onto Any Beat"
          summary="Click Play to audition, or grab any SFX card and drag it directly onto an Arrangement track."
          compact
        />

        {sfxItems.length === 0 ? (
          <div className="p-4 text-center text-[11px] text-[var(--v-muted)] space-y-2">
            <div>{tr ? 'SFX kütüphanesi boş veya eşleşme yok.' : 'No matching SFX samples found.'}</div>
            <button onClick={() => void fetchSfxLibrary()} className="studio-btn mx-auto">
              {tr ? 'Yenile' : 'Refresh SFX'}
            </button>
          </div>
        ) : (
          <div className="space-y-1">
            {sfxItems.map((item) => (
              <div
                key={item.id || item.rel_path}
                onMouseDown={(e) => {
                  if ((e.target as HTMLElement).closest('button')) return;
                  startAssetPointerDrag(e, {
                    payload: { kind: 'sfx_sample', path: item.rel_path, name: item.name, category: item.category },
                    title: item.name,
                    subtitle: `${item.category} · ${item.duration_s.toFixed(1)}s`,
                    badge: 'SFX',
                    accent: '#f59e0b',
                  });
                }}
                className="px-2 py-1.5 rounded-md hover:bg-[var(--v-surface)] border border-transparent hover:border-[var(--v-border)] flex items-center justify-between gap-1.5 transition-colors group cursor-grab active:cursor-grabbing"
                data-vtip-title={item.name}
                data-vtip-desc="Drag directly onto any timeline beat, or click + to place at playhead."
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <GripVertical className="w-3 h-3 text-[var(--v-muted)] opacity-45 group-hover:opacity-100 shrink-0" />
                  <button
                    onClick={() => void audioEngine.previewAudioPath(item.rel_path)}
                    className="w-6 h-6 rounded-md bg-[var(--v-elevated)] hover:bg-[var(--v-primary-green)]/20 text-[var(--v-primary-green)] flex items-center justify-center shrink-0 virgo-press"
                    data-vtip-title="Audition Sample"
                    data-vtip-desc="Preview this sound effect immediately."
                  >
                    <Play className="w-3 h-3 fill-current" />
                  </button>
                  <div className="min-w-0">
                    <div className="text-[11px] font-medium text-[var(--v-text)] truncate">{item.name}</div>
                    <div className="text-[9.5px] font-mono text-[var(--v-muted)] truncate">
                      {item.category} · {item.duration_s.toFixed(1)}s
                    </div>
                  </div>
                </div>
                <button
                  onClick={() => void addSfxToTimeline(item.rel_path, undefined, null, item.name)}
                  className="p-1 rounded-md studio-icon-btn hover:text-[var(--v-primary-yellow)] shrink-0"
                  data-vtip-title="Place at Playhead"
                  data-vtip-desc="Drops this SFX sample onto the timeline at the current playhead."
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

/** Standalone Isolated CLAP / VST3 Plugins Panel */
export const PluginsBrowserPanel: React.FC = () => {
  const addTrack = useDawStore((s) => s.addTrack);
  const selectedTrackId = useDawStore((s) => s.selectedTrackId);
  const projectTracks = useDawStore((s) => s.project?.tracks);
  const notify = useDawStore((s) => s.notify);
  const sampleRate = usePlaybackStore((s) => s.sampleRate);
  const { lang } = useI18n();
  const tr = lang === 'tr';

  const [query, setQuery] = useState('');
  const [plugins, setPlugins] = useState<ScannedPluginInfo[]>([]);
  const [pluginStats, setPluginStats] = useState<PluginHostStats | null>(null);
  const [quarantinedCount, setQuarantinedCount] = useState(0);
  const [scanningPlugins, setScanningPlugins] = useState(false);
  const [loadingPluginId, setLoadingPluginId] = useState<string | null>(null);

  const refreshPlugins = async (rescan = false) => {
    if (!virgoBridge.isDesktop()) return;
    setScanningPlugins(true);
    try {
      const res = rescan ? await virgoBridge.pluginsScan() : await virgoBridge.pluginsList();
      setPlugins(res.plugins || []);
      setPluginStats(res.stats || null);
      setQuarantinedCount((res.quarantined || []).length);
      if (rescan) {
        notify(`Plugin scan complete: ${(res.plugins || []).length} CLAP/VST3 plugin(s) ready`, 'ui');
      }
    } catch (err: any) {
      notify(`Plugin scan failed: ${err?.message || err}`, 'error');
    } finally {
      setScanningPlugins(false);
    }
  };

  useEffect(() => {
    if (plugins.length === 0 && virgoBridge.isDesktop()) void refreshPlugins(false);
  }, []);

  const filteredPlugins = useMemo(() => {
    const q = query.trim().toLowerCase();
    return plugins.filter(
      (p) => !q || p.name.toLowerCase().includes(q) || p.vendor.toLowerCase().includes(q) || p.format.toLowerCase().includes(q)
    );
  }, [plugins, query]);

  const activeTrack = useMemo(
    () => (projectTracks || []).find((t) => t.id === selectedTrackId) || (projectTracks || [])[0] || null,
    [projectTracks, selectedTrackId]
  );

  const loadPluginOntoTrack = async (plugin: ScannedPluginInfo, createNewTrack = false) => {
    if (!virgoBridge.isDesktop()) return;
    setLoadingPluginId(plugin.id);
    try {
      let targetTrackId = activeTrack?.id || null;
      if (createNewTrack || !targetTrackId) {
        await addTrack(plugin.name, 'midi');
        targetTrackId = useDawStore.getState().selectedTrackId;
      }
      if (!targetTrackId) return;
      const res = await virgoBridge.pluginsLoadSlot({
        track_id: targetTrackId,
        format: plugin.format,
        path: plugin.path,
        plugin_id: plugin.id,
        name: plugin.name,
        vendor: plugin.vendor,
      });
      const pdcMs = sampleRate > 0 ? ((res.latency_samples / sampleRate) * 1000).toFixed(1) : '0.0';
      notify(`Loaded ${plugin.format.toUpperCase()} '${plugin.name}' (PDC: ${res.latency_samples} smp / ${pdcMs} ms)`, 'ui');
      void refreshPlugins(false);
    } catch (err: any) {
      notify(`Could not load plugin '${plugin.name}': ${err?.message || err}`, 'error');
    } finally {
      setLoadingPluginId(null);
    }
  };

  return (
    <div className="h-full flex flex-col overflow-hidden">
      <div className="px-2.5 py-2 border-b border-[var(--v-border-soft)] shrink-0">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-[var(--v-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tr ? 'CLAP / VST3 eklenti ara…' : 'Search CLAP / VST3 plugins…'}
            className="studio-input w-full pl-8 py-1 text-[11px]"
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-2.5 space-y-2.5">
        <FeatureInfoCard
          id="plugins-isolated-card"
          topicId="clap-vst3-plugins"
          title="Crash-Isolated CLAP & VST3 Hosting"
          summary="External plugins run in separate worker processes so a plugin crash never crashes Virgo Studio."
          compact
        />

        <div className="flex items-center gap-1.5">
          <button
            onClick={() => void refreshPlugins(true)}
            disabled={scanningPlugins || !virgoBridge.isDesktop()}
            className="studio-btn-primary flex-1 py-1.5 text-[11px]"
            data-vtip-title="Scan CLAP & VST3 Plugins"
            data-vtip-desc="Scans standard system CLAP and VST3 folders with automatic crash quarantine."
          >
            <RefreshCw className={`w-3.5 h-3.5 ${scanningPlugins ? 'animate-spin' : ''}`} />
            <span>{scanningPlugins ? (tr ? 'Taranıyor…' : 'Scanning…') : tr ? 'CLAP / VST3 Tara' : 'Scan CLAP / VST3'}</span>
          </button>
        </div>

        <div className="px-2 py-1.5 rounded-md virgo-card flex items-center justify-between text-[10px] font-mono text-[var(--v-muted)]">
          <span>
            {plugins.length} found · {pluginStats?.loaded_slots ?? 0} loaded
          </span>
          {quarantinedCount > 0 ? (
            <span className="text-amber-400 inline-flex items-center gap-1">
              <ShieldAlert className="w-3 h-3" /> {quarantinedCount} quar.
            </span>
          ) : (
            <span className="text-[var(--v-primary-green)]">Isolated</span>
          )}
        </div>

        {activeTrack && (activeTrack.plugin_slots?.length || 0) > 0 && (
          <div className="space-y-1">
            <div className="text-[9.5px] font-mono uppercase tracking-wider text-[var(--v-primary-yellow)] px-1">
              Loaded on {activeTrack.name} ({activeTrack.plugin_slots?.length})
            </div>
            {activeTrack.plugin_slots?.map((slot) => (
              <div
                key={slot.id}
                className="px-2 py-1.5 rounded-md virgo-card border-[var(--v-primary-green)]/35 flex items-center justify-between gap-1.5"
              >
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold text-[var(--v-text)] truncate">{slot.name}</div>
                  <div className="text-[9px] font-mono uppercase text-[var(--v-primary-green)]">{slot.format}</div>
                </div>
                <button
                  onClick={() => void virgoBridge.pluginsOpenEditor(slot.id, `${activeTrack.name} — ${slot.name}`)}
                  className="studio-btn py-0.5 px-1.5 text-[10px]"
                  data-vtip-title="Open Plugin UI"
                  data-vtip-desc="Opens the native floating editor window for this plugin."
                >
                  UI
                </button>
              </div>
            ))}
          </div>
        )}

        {filteredPlugins.length === 0 ? (
          <div className="p-3.5 text-center rounded-lg virgo-card text-[11px] text-[var(--v-muted)] space-y-1.5">
            <Plug className="w-5 h-5 mx-auto text-[var(--v-primary-green)] opacity-75" />
            <div>
              {plugins.length === 0
                ? 'Click Scan CLAP / VST3 to discover installed 64-bit plugins.'
                : 'No plugins match your search.'}
            </div>
          </div>
        ) : (
          <div className="space-y-1">
            {filteredPlugins.map((pl) => {
              const busy = loadingPluginId === pl.id;
              return (
                <div
                  key={`${pl.format}:${pl.id}:${pl.path}`}
                  onMouseDown={(e) => {
                    if ((e.target as HTMLElement).closest('button')) return;
                    startAssetPointerDrag(e, {
                      payload: {
                        kind: 'plugin',
                        format: pl.format,
                        path: pl.path,
                        pluginId: pl.id,
                        name: pl.name,
                        vendor: pl.vendor,
                      },
                      title: pl.name,
                      subtitle: pl.vendor || 'External Plugin',
                      badge: pl.format.toUpperCase(),
                      accent: '#38bdf8',
                    });
                  }}
                  className="p-2 rounded-md virgo-card hover:border-[var(--v-primary-green)]/50 transition-colors space-y-1.5 cursor-grab active:cursor-grabbing group"
                  data-vtip-title={pl.name}
                  data-vtip-desc="Drag directly onto any track to insert this isolated plugin."
                >
                  <div className="flex items-start justify-between gap-1.5">
                    <div className="flex items-start gap-1.5 min-w-0">
                      <GripVertical className="w-3 h-3 mt-0.5 text-[var(--v-muted)] opacity-45 group-hover:opacity-100 shrink-0" />
                      <div className="min-w-0">
                        <div className="text-[11px] font-semibold text-[var(--v-text)] truncate">{pl.name}</div>
                        <div className="text-[9.5px] font-mono text-[var(--v-muted)] truncate">{pl.vendor || 'External Plugin'}</div>
                      </div>
                    </div>
                    <span className="px-1.5 py-0.5 rounded bg-[var(--v-elevated)] border border-[var(--v-border)] text-[9px] font-mono uppercase text-[var(--v-primary-yellow)] shrink-0">
                      {pl.format}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => void loadPluginOntoTrack(pl, false)}
                      disabled={busy || !activeTrack}
                      className="studio-btn flex-1 py-0.5 text-[10px] border-[var(--v-primary-green)]/40 text-[var(--v-primary-green)]"
                    >
                      <Plus className="w-3 h-3" /> {busy ? 'Loading…' : activeTrack ? `Add to ${activeTrack.name}` : 'Add to Track'}
                    </button>
                    <button
                      onClick={() => void loadPluginOntoTrack(pl, true)}
                      disabled={busy}
                      className="studio-btn py-0.5 px-1.5 text-[10px]"
                      data-vtip-title="New Track With Plugin"
                      data-vtip-desc="Creates a new MIDI track and inserts this plugin immediately."
                    >
                      + New
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

/** Standalone Parthenos Music Vault Panel */
export const VaultBrowserPanel: React.FC = () => {
  const vaultItems = useDawStore((s) => s.vaultItems);
  const searchBrain = useDawStore((s) => s.searchBrain);
  const setShowBrainDrawer = useDawStore((s) => s.setShowBrainDrawer);
  const { lang } = useI18n();
  const tr = lang === 'tr';
  const [vaultQuery, setVaultQuery] = useState('virgo-studio');

  useEffect(() => {
    void searchBrain(vaultQuery);
  }, []);

  return (
    <div className="h-full flex flex-col overflow-hidden">
      <div className="px-2.5 py-2 border-b border-[var(--v-border-soft)] shrink-0">
        <div className="flex gap-1.5">
          <input
            value={vaultQuery}
            onChange={(e) => setVaultQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void searchBrain(vaultQuery);
            }}
            placeholder={tr ? 'Kasa tarifi ara…' : 'Search Vault recipes…'}
            className="studio-input flex-1 py-1 text-[11px]"
          />
          <button onClick={() => void searchBrain(vaultQuery)} className="studio-btn py-1">
            {tr ? 'Ara' : 'Go'}
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
        <FeatureInfoCard
          id="vault-memory-card"
          topicId="music-vault-memory"
          title="Music Vault Memory"
          summary="Store and recall favorite synth patches, vocal chains, and mix recipes across all your sessions."
          compact
        />

        <button
          onClick={() => setShowBrainDrawer(true)}
          className="w-full studio-btn py-1.5 justify-center text-[var(--v-support-purple)] border-[var(--v-support-purple)]/40"
        >
          <Brain className="w-3.5 h-3.5" /> {tr ? 'Tam Müzik Kasasını Aç' : 'Open Full Vault Drawer'}
        </button>

        {vaultItems.length === 0 ? (
          <div className="p-3 text-center text-[11px] text-[var(--v-muted)]">
            {tr ? 'Henüz kayıtlı tarif yok.' : 'No saved musical recipes found yet.'}
          </div>
        ) : (
          <div className="space-y-1.5">
            {vaultItems.map((it, idx) => (
              <div key={it.rel_path || idx} className="p-2 rounded-md virgo-card space-y-1">
                <div className="text-[11px] font-semibold text-[var(--v-text)] truncate">{it.title}</div>
                <div className="text-[10px] text-[var(--v-muted)] line-clamp-2">{it.snippet}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
