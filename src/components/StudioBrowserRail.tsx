import React, { useEffect, useMemo, useState } from 'react';
import {
  Brain,
  ChevronLeft,
  ChevronRight,
  Disc3,
  Library,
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
import { LeftRailTab, useWorkspaceStore } from '../store/useWorkspaceStore';
import { audioEngine } from '../audio/AudioEngine';
import { PluginHostStats, ScannedPluginInfo, virgoBridge } from '../ipc/virgoBridge';
import { useI18n } from '../data/i18n';

export const StudioBrowserRail: React.FC = () => {
  const leftRailOpen = useWorkspaceStore((s) => s.leftRailOpen);
  const leftRailTab = useWorkspaceStore((s) => s.leftRailTab);
  const leftRailWidth = useWorkspaceStore((s) => s.leftRailWidth);
  const openLeftRailTab = useWorkspaceStore((s) => s.openLeftRailTab);
  const setLeftRailOpen = useWorkspaceStore((s) => s.setLeftRailOpen);
  const setLeftRailWidth = useWorkspaceStore((s) => s.setLeftRailWidth);

  const catalog = useDawStore((s) => s.catalog);
  const sfxLibrary = useDawStore((s) => s.sfxLibrary);
  const fetchSfxLibrary = useDawStore((s) => s.fetchSfxLibrary);
  const addSfxToTimeline = useDawStore((s) => s.addSfxToTimeline);
  const addTrack = useDawStore((s) => s.addTrack);
  const selectedTrackId = useDawStore((s) => s.selectedTrackId);
  const projectTracks = useDawStore((s) => s.project?.tracks);
  const vaultItems = useDawStore((s) => s.vaultItems);
  const searchBrain = useDawStore((s) => s.searchBrain);
  const setShowBrainDrawer = useDawStore((s) => s.setShowBrainDrawer);
  const notify = useDawStore((s) => s.notify);
  const sampleRate = usePlaybackStore((s) => s.sampleRate);

  const { lang } = useI18n();
  const tr = lang === 'tr';

  const [query, setQuery] = useState('');
  const [vaultQuery, setVaultQuery] = useState('virgo-studio');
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
    if (leftRailOpen && leftRailTab === 'plugins' && plugins.length === 0 && virgoBridge.isDesktop()) {
      void refreshPlugins(false);
    }
  }, [leftRailOpen, leftRailTab]);

  const filteredPlugins = useMemo(() => {
    const q = query.trim().toLowerCase();
    return plugins.filter(
      (p) =>
        !q ||
        p.name.toLowerCase().includes(q) ||
        p.vendor.toLowerCase().includes(q) ||
        p.format.toLowerCase().includes(q)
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
      notify(
        `Loaded ${plugin.format.toUpperCase()} '${plugin.name}' (PDC: ${res.latency_samples} smp / ${pdcMs} ms)`,
        'ui'
      );
      void refreshPlugins(false);
    } catch (err: any) {
      notify(`Could not load plugin '${plugin.name}': ${err?.message || err}`, 'error');
    } finally {
      setLoadingPluginId(null);
    }
  };

  const synthEntries = useMemo(() => {
    const entries = Object.entries(catalog?.synth_presets || {});
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(
      ([name, meta]) =>
        name.toLowerCase().includes(q) || (meta.genre || '').toLowerCase().includes(q)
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

  const sfxItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (sfxLibrary?.items || [])
      .filter(
        (item) =>
          !q ||
          item.name.toLowerCase().includes(q) ||
          item.category.toLowerCase().includes(q)
      )
      .slice(0, 80);
  }, [sfxLibrary?.items, query]);

  const railTabs: Array<{ id: LeftRailTab; label: string; icon: React.ReactNode }> = [
    {
      id: 'instruments',
      label: tr ? 'Enstrümanlar' : 'Instruments',
      icon: <Library className="w-4 h-4" />,
    },
    {
      id: 'plugins',
      label: tr ? 'CLAP / VST3 Eklentiler' : 'CLAP / VST3 Plugins',
      icon: <Plug className="w-4 h-4" />,
    },
    {
      id: 'sfx',
      label: tr ? 'Ses Efektleri' : 'SFX & Samples',
      icon: <Volume2 className="w-4 h-4" />,
    },
    {
      id: 'vault',
      label: tr ? 'Müzik Kasası' : 'Music Vault',
      icon: <Brain className="w-4 h-4" />,
    },
  ];

  const handleTabClick = (tab: LeftRailTab) => {
    openLeftRailTab(tab);
    if (tab === 'sfx' && !sfxLibrary) {
      void fetchSfxLibrary();
    }
    if (tab === 'vault') {
      void searchBrain(vaultQuery);
    }
  };

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const origW = leftRailWidth;
    const onMove = (me: MouseEvent) => {
      setLeftRailWidth(origW + (me.clientX - startX));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <div className="flex h-full shrink-0 select-none">
      {/* Slim Vertical Activity Rail (Always Accessible, Zero Clutter) */}
      <div className="w-10 virgo-titlebar border-r border-[var(--v-border)] flex flex-col items-center py-2 gap-1.5 shrink-0">
        {railTabs.map((tab) => {
          const active = leftRailOpen && leftRailTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => handleTabClick(tab.id)}
              className={`w-8 h-8 rounded-lg flex items-center justify-center transition-all virgo-press relative ${
                active
                  ? 'bg-[var(--v-elevated)] text-[var(--v-primary-green)] shadow-[0_0_12px_-3px_var(--v-glow)]'
                  : 'text-[var(--v-muted)] hover:text-[var(--v-text)] hover:bg-[var(--v-surface)]'
              }`}
              title={`${tab.label} (Alt+B)`}
            >
              {active && (
                <span className="absolute left-0 top-1.5 bottom-1.5 w-[2.5px] rounded-r bg-[var(--v-primary-green)]" />
              )}
              {tab.icon}
            </button>
          );
        })}

        <div className="flex-1" />

        <button
          onClick={() => setLeftRailOpen(!leftRailOpen)}
          className="w-7 h-7 rounded-md studio-icon-btn"
          title={leftRailOpen ? 'Collapse Browser (Alt+B)' : 'Expand Browser (Alt+B)'}
        >
          {leftRailOpen ? (
            <ChevronLeft className="w-3.5 h-3.5" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5" />
          )}
        </button>
      </div>

      {/* Collapsible Browser Drawer */}
      {leftRailOpen && (
        <>
          <aside
            style={{ width: leftRailWidth }}
            className="h-full virgo-panel border-r border-[var(--v-border)] flex flex-col overflow-hidden virgo-slide-left"
          >
            {/* Header + Search */}
            <div className="px-3 py-2.5 border-b border-[var(--v-border)] space-y-2 shrink-0">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--v-primary-yellow)]">
                  {railTabs.find((t) => t.id === leftRailTab)?.label}
                </span>
                <button
                  onClick={() => setLeftRailOpen(false)}
                  className="p-1 rounded studio-icon-btn"
                  title="Collapse Studio Browser"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
              </div>
              {(leftRailTab === 'instruments' || leftRailTab === 'plugins' || leftRailTab === 'sfx') && (
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-[var(--v-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={
                      leftRailTab === 'sfx'
                        ? tr
                          ? 'SFX ara…'
                          : 'Search sound effects…'
                        : leftRailTab === 'plugins'
                        ? tr
                          ? 'CLAP / VST3 eklenti ara…'
                          : 'Search CLAP / VST3 plugins…'
                        : tr
                        ? 'Enstrüman / preset ara…'
                        : 'Search instruments & kits…'
                    }
                    className="studio-input w-full pl-8 py-1 text-[11px]"
                  />
                </div>
              )}
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto p-2.5 space-y-3 text-xs">
              {leftRailTab === 'instruments' && (
                <>
                  {/* Quick Track Creators */}
                  <div className="space-y-1.5">
                    <div className="text-[10px] font-mono uppercase tracking-wider text-[var(--v-muted)] px-0.5">
                      {tr ? 'Hızlı Kanal Ekle' : 'Quick Add Track'}
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        onClick={() => void addTrack('Synth Track', 'midi')}
                        className="studio-btn justify-start py-1.5 text-[11px]"
                      >
                        <Sparkles className="w-3.5 h-3.5 text-[var(--v-primary-green)] shrink-0" />
                        <span>Synth</span>
                      </button>
                      <button
                        onClick={() => void addTrack('Acoustic SF2', 'sf2')}
                        className="studio-btn justify-start py-1.5 text-[11px]"
                      >
                        <Music className="w-3.5 h-3.5 text-[var(--v-primary-yellow)] shrink-0" />
                        <span>{tr ? 'Akustik' : 'Acoustic'}</span>
                      </button>
                      <button
                        onClick={() => void addTrack('Drums', 'drums')}
                        className="studio-btn justify-start py-1.5 text-[11px]"
                      >
                        <Disc3 className="w-3.5 h-3.5 text-[var(--v-support-purple)] shrink-0" />
                        <span>{tr ? 'Davul' : 'Drums'}</span>
                      </button>
                      <button
                        onClick={() => void addTrack('Vocal Track', 'audio')}
                        className="studio-btn justify-start py-1.5 text-[11px]"
                      >
                        <Mic className="w-3.5 h-3.5 text-[var(--v-support-pink)] shrink-0" />
                        <span>{tr ? 'Vokal' : 'Vocal'}</span>
                      </button>
                    </div>
                  </div>

                  {/* Curated Synth Presets */}
                  <div className="space-y-1">
                    <div className="text-[10px] font-mono uppercase tracking-wider text-[var(--v-muted)] px-0.5 flex items-center justify-between">
                      <span>{tr ? 'Synth Hazır Sesler' : 'Synth Presets'}</span>
                      <span>{synthEntries.length}</span>
                    </div>
                    <div className="space-y-1">
                      {synthEntries.map(([name, meta]) => (
                        <button
                          key={name}
                          onClick={() => void addTrack(name, 'midi', name)}
                          className="w-full text-left px-2.5 py-1.5 rounded-md virgo-card hover:border-[var(--v-primary-green)]/60 flex items-center justify-between gap-2 group virgo-press"
                          title={`Add a new Synth track loaded with '${name}'`}
                        >
                          <div className="min-w-0">
                            <div className="text-[11px] font-medium text-[var(--v-text)] truncate">
                              {name}
                            </div>
                            <div className="text-[9.5px] text-[var(--v-muted)] truncate">
                              {meta.genre}
                            </div>
                          </div>
                          <Plus className="w-3.5 h-3.5 text-[var(--v-primary-green)] opacity-50 group-hover:opacity-100 shrink-0" />
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Drum Kits */}
                  <div className="space-y-1">
                    <div className="text-[10px] font-mono uppercase tracking-wider text-[var(--v-muted)] px-0.5 flex items-center justify-between">
                      <span>{tr ? 'Davul Setleri' : 'Drum Kits'}</span>
                      <span>{drumEntries.length}</span>
                    </div>
                    <div className="space-y-1">
                      {drumEntries.map(([id, meta]) => (
                        <button
                          key={id}
                          onClick={() => void addTrack(meta.name || id, 'drums', id)}
                          className="w-full text-left px-2.5 py-1.5 rounded-md virgo-card hover:border-[var(--v-support-purple)]/60 flex items-center justify-between gap-2 group virgo-press"
                          title={`Add a Drum track loaded with '${meta.name}'`}
                        >
                          <div className="min-w-0">
                            <div className="text-[11px] font-medium text-[var(--v-text)] truncate">
                              {meta.name}
                            </div>
                            <div className="text-[9.5px] text-[var(--v-muted)] truncate">
                              {meta.genre}
                            </div>
                          </div>
                          <Plus className="w-3.5 h-3.5 text-[var(--v-support-purple)] opacity-50 group-hover:opacity-100 shrink-0" />
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {leftRailTab === 'plugins' && (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-1.5">
                    <button
                      onClick={() => void refreshPlugins(true)}
                      disabled={scanningPlugins}
                      className="studio-btn-primary py-1 px-2.5 text-[11px] flex-1"
                    >
                      <RefreshCw className={`w-3 h-3 ${scanningPlugins ? 'animate-spin' : ''}`} />
                      <span>{scanningPlugins ? (tr ? 'Taranıyor…' : 'Scanning…') : tr ? 'CLAP / VST3 Tara' : 'Scan CLAP / VST3'}</span>
                    </button>
                  </div>

                  {/* Active host health & quarantine telemetry */}
                  <div className="px-2 py-1.5 rounded-md virgo-card flex items-center justify-between text-[10px] font-mono text-[var(--v-muted)]">
                    <span>
                      {plugins.length} found · {pluginStats?.loaded_slots ?? 0} loaded
                    </span>
                    {quarantinedCount > 0 ? (
                      <span className="text-amber-400 inline-flex items-center gap-1" title="Crash-quarantined plugins (24h auto-isolation)">
                        <ShieldAlert className="w-3 h-3" /> {quarantinedCount} quar.
                      </span>
                    ) : (
                      <span className="text-[var(--v-primary-green)]">Isolated</span>
                    )}
                  </div>

                  {/* Active Track Loaded Slots with PDC latency readout */}
                  {activeTrack && (activeTrack.plugin_slots || []).length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[9.5px] font-mono uppercase tracking-wider text-[var(--v-primary-yellow)] px-0.5">
                        On '{activeTrack.name}' ({(activeTrack.plugin_slots || []).length})
                      </div>
                      {(activeTrack.plugin_slots || []).map((slot) => (
                        <div
                          key={slot.id}
                          className="px-2 py-1.5 rounded-md virgo-card border-emerald-500/35 flex items-center justify-between gap-1.5"
                        >
                          <div className="min-w-0">
                            <div className="text-[11px] font-semibold text-[var(--v-text)] truncate">{slot.name}</div>
                            <div className="text-[9px] font-mono text-[var(--v-muted)]">
                              {slot.format.toUpperCase()} · {slot.enabled && !slot.bypass ? 'Active' : 'Bypassed'}
                            </div>
                          </div>
                          <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400 shrink-0">
                            PDC
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Discovered Plugins Catalog */}
                  {filteredPlugins.length === 0 ? (
                    <div className="text-center py-6 text-[11px] text-[var(--v-muted)] space-y-1.5">
                      <Plug className="w-5 h-5 mx-auto opacity-50" />
                      <p>
                        {tr
                          ? 'Henüz CLAP / VST3 eklenti taranmadı. Yukarıdan "Tara"ya tıkla.'
                          : 'No CLAP / VST3 plugins found yet. Click Scan to discover system plugins.'}
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-1">
                      {filteredPlugins.map((plg) => {
                        const isLoading = loadingPluginId === plg.id;
                        return (
                          <div
                            key={`${plg.format}:${plg.id}`}
                            className="p-2 rounded-md virgo-card hover:border-[var(--v-primary-green)]/55 space-y-1.5 transition-colors"
                          >
                            <div className="flex items-start justify-between gap-1.5">
                              <div className="min-w-0">
                                <div className="text-[11px] font-semibold text-[var(--v-text)] truncate">
                                  {plg.name}
                                </div>
                                <div className="text-[9.5px] text-[var(--v-muted)] truncate">
                                  {plg.vendor || 'External'} {plg.is_instrument ? '· Instrument' : '· FX'}
                                </div>
                              </div>
                              <span className="text-[9px] font-mono uppercase px-1.5 py-0.5 rounded bg-[var(--v-surface)] border border-[var(--v-border)] text-[var(--v-primary-yellow)] shrink-0">
                                {plg.format}
                              </span>
                            </div>
                            <div className="flex items-center gap-1">
                              <button
                                onClick={() => void loadPluginOntoTrack(plg, false)}
                                disabled={isLoading}
                                className="studio-btn py-0.5 px-2 text-[10px] flex-1"
                                title={
                                  activeTrack
                                    ? `Insert '${plg.name}' onto '${activeTrack.name}'`
                                    : `Load '${plg.name}'`
                                }
                              >
                                <Plus className="w-3 h-3 text-[var(--v-primary-green)]" />
                                {isLoading ? 'Loading…' : activeTrack ? 'Add to Track' : 'Load'}
                              </button>
                              <button
                                onClick={() => void loadPluginOntoTrack(plg, true)}
                                disabled={isLoading}
                                className="studio-btn py-0.5 px-2 text-[10px]"
                                title={`Create a new track with '${plg.name}'`}
                              >
                                New Track
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {leftRailTab === 'sfx' && (
                <div className="space-y-1.5">
                  {sfxItems.length === 0 ? (
                    <div className="text-center py-6 text-[11px] text-[var(--v-muted)] space-y-2">
                      <p>{tr ? 'SFX bulunamadı.' : 'No sound effects loaded yet.'}</p>
                      <button
                        onClick={() => void fetchSfxLibrary()}
                        className="studio-btn mx-auto text-[11px]"
                      >
                        {tr ? 'Yenile' : 'Refresh Library'}
                      </button>
                    </div>
                  ) : (
                    sfxItems.map((item) => (
                      <div
                        key={item.id || item.rel_path}
                        className="px-2 py-1.5 rounded-md virgo-card flex items-center justify-between gap-1.5 hover:border-[var(--v-primary-yellow)]/50 transition-colors"
                      >
                        <button
                          onClick={() => void audioEngine.previewAudioPath(item.rel_path)}
                          className="p-1 rounded studio-icon-btn text-[var(--v-primary-green)] shrink-0"
                          title="Preview sound"
                        >
                          <Play className="w-3 h-3" />
                        </button>
                        <div className="min-w-0 flex-1">
                          <div className="text-[11px] font-medium text-[var(--v-text)] truncate">
                            {item.name}
                          </div>
                          <div className="text-[9.5px] text-[var(--v-muted)] truncate">
                            {item.category}
                          </div>
                        </div>
                        <button
                          onClick={() => void addSfxToTimeline(item.rel_path, undefined, null, item.name)}
                          className="studio-btn px-1.5 py-0.5 text-[10px] shrink-0"
                          title="Drop onto timeline at playhead"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>
                    ))
                  )}
                </div>
              )}

              {leftRailTab === 'vault' && (
                <div className="space-y-2.5">
                  <div className="flex gap-1.5">
                    <input
                      value={vaultQuery}
                      onChange={(e) => setVaultQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void searchBrain(vaultQuery);
                      }}
                      placeholder="Search Vault notes…"
                      className="studio-input flex-1 py-1 text-[11px]"
                    />
                    <button
                      onClick={() => void searchBrain(vaultQuery)}
                      className="studio-btn px-2 text-[10.5px]"
                    >
                      Go
                    </button>
                  </div>
                  <button
                    onClick={() => setShowBrainDrawer(true)}
                    className="studio-btn w-full justify-center text-[11px] border-[var(--v-support-pink)]/50"
                  >
                    <Brain className="w-3.5 h-3.5 text-[var(--v-support-pink)]" />
                    {tr ? 'Tam Vault Yöneticisini Aç' : 'Open Full Vault Manager'}
                  </button>
                  <div className="space-y-1.5">
                    {vaultItems.length === 0 ? (
                      <div className="text-[11px] text-[var(--v-muted)] text-center py-4">
                        {tr
                          ? 'Tarif ve oturum notlarını görmek için bir Markdown kasası bağlayın.'
                          : 'Connect a local Markdown/Obsidian folder to browse synth & vocal recipes.'}
                      </div>
                    ) : (
                      vaultItems.slice(0, 12).map((item, i) => (
                        <div key={item.rel_path || i} className="p-2 rounded-md virgo-card space-y-0.5">
                          <div className="text-[11px] font-semibold text-[var(--v-text)] truncate">
                            {item.title}
                          </div>
                          <div className="text-[10px] text-[var(--v-muted)] line-clamp-2">
                            {item.snippet}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
          </aside>
          <div
            onMouseDown={startResize}
            className="virgo-resizer-x"
            title="Drag to resize Studio Browser"
          />
        </>
      )}
    </div>
  );
};
