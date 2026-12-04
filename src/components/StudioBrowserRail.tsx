import React, { useMemo, useState } from 'react';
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
  Search,
  Sparkles,
  Volume2,
} from 'lucide-react';
import { useDawStore } from '../store/useDawStore';
import { LeftRailTab, useWorkspaceStore } from '../store/useWorkspaceStore';
import { audioEngine } from '../audio/AudioEngine';
import { PluginRackPanel } from './PluginRackPanel';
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

  const { lang } = useI18n();
  const tr = lang === 'tr';

  const [query, setQuery] = useState('');
  const [vaultQuery, setVaultQuery] = useState('virgo-studio');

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

  const activeTrackId = selectedTrackId || projectTracks?.[0]?.id || '';

  const railTabs: Array<{ id: LeftRailTab; label: string; icon: React.ReactNode }> = [
    {
      id: 'instruments',
      label: tr ? 'Enstrümanlar' : 'Instruments',
      icon: <Library className="w-4 h-4" />,
    },
    {
      id: 'sfx',
      label: tr ? 'Ses Efektleri' : 'SFX & Samples',
      icon: <Volume2 className="w-4 h-4" />,
    },
    {
      id: 'plugins',
      label: tr ? 'CLAP / VST3' : 'Plugins',
      icon: <Plug className="w-4 h-4" />,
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
              {(leftRailTab === 'instruments' || leftRailTab === 'sfx') && (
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

              {leftRailTab === 'plugins' && (
                activeTrackId ? (
                  <PluginRackPanel trackId={activeTrackId} />
                ) : (
                  <div className="p-3 text-[11px] text-[var(--v-muted)]">
                    Select or add a track to load isolated 64-bit CLAP / VST3 plugins.
                  </div>
                )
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
