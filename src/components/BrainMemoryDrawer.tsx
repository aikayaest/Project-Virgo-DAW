import React, { useEffect, useState } from 'react';
import { BookmarkPlus, Check, Download, FolderOpen, Link2, Search, Unlink, X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useDawStore } from '../store/useDawStore';
import { virgoBridge } from '../ipc/virgoBridge';
import { VaultMemoryItem } from '../types/daw';
import { useI18n } from '../data/i18n';

export const BrainMemoryDrawer: React.FC = () => {
  const {
    project,
    selectedTrackId,
    showBrainDrawer,
    setShowBrainDrawer,
    vaultItems,
    searchBrain,
    saveToBrain,
    logBrainSession,
    setSynthParams,
    setTrackInstrument,
    notify,
  } = useDawStore(
    useShallow((s) => ({
      project: s.project,
      selectedTrackId: s.selectedTrackId,
      showBrainDrawer: s.showBrainDrawer,
      setShowBrainDrawer: s.setShowBrainDrawer,
      vaultItems: s.vaultItems,
      searchBrain: s.searchBrain,
      saveToBrain: s.saveToBrain,
      logBrainSession: s.logBrainSession,
      setSynthParams: s.setSynthParams,
      setTrackInstrument: s.setTrackInstrument,
      notify: s.notify,
    }))
  );
  const { lang } = useI18n();
  const tr = lang === 'tr';

  const [query, setQuery] = useState('virgo-studio');
  const [sessionSummary, setSessionSummary] = useState('');
  const [vaultPath, setVaultPath] = useState('');
  const [vaultConnected, setVaultConnected] = useState(false);
  const [editingVaultPath, setEditingVaultPath] = useState(false);

  const loadVaultStatus = async () => {
    try {
      const res = await virgoBridge.vaultStatus();
      setVaultConnected(Boolean(res.connected));
      setVaultPath(res.vault_path || '');
    } catch {
      // ignore if offline
    }
  };

  useEffect(() => {
    if (showBrainDrawer) {
      void loadVaultStatus();
    }
  }, [showBrainDrawer]);

  if (!showBrainDrawer || !project) return null;

  const selectedTrack = project.tracks.find((t) => t.id === selectedTrackId) || project.tracks[0];

  const handleConnectVault = async (pathToSave: string | null) => {
    try {
      const res = await virgoBridge.vaultConnect(pathToSave);
      if (res.ok) {
        setVaultConnected(Boolean(res.connected));
        setVaultPath(res.vault_path || '');
        setEditingVaultPath(false);
        notify(res.message || 'Vault updated', 'ui');
        if (res.connected) void searchBrain(query);
      } else {
        notify(res.error || 'Could not connect Vault', 'error');
      }
    } catch (err: any) {
      notify(err?.message || 'Vault connection failed', 'error');
    }
  };

  const applyRecipe = async (item: VaultMemoryItem) => {
    if (!selectedTrack || !item.recipe?.payload) {
      notify('No machine-readable recipe block found in this note', 'ui');
      return;
    }
    const payload = item.recipe.payload;
    if (payload.synth) {
      await setTrackInstrument(selectedTrack.id, { engine: 'synth', preset_name: payload.preset_name || item.title });
      await setSynthParams(selectedTrack.id, payload.synth);
      notify(`Loaded Vault synth recipe '${item.title}' onto ${selectedTrack.name}`, 'ui');
    } else if (payload.drum_kit) {
      await setTrackInstrument(selectedTrack.id, { engine: 'drums', drum_kit: payload.drum_kit });
      notify(`Loaded Vault drum kit '${payload.drum_kit}'`, 'ui');
    } else if (payload.sf2_path) {
      await setTrackInstrument(selectedTrack.id, {
        engine: 'sf2',
        sf2_path: payload.sf2_path,
        sf2_bank: payload.sf2_bank ?? 0,
        sf2_program: payload.sf2_program ?? 0,
        preset_name: payload.preset_name || item.title,
      });
      notify(`Loaded Vault SoundFont '${payload.preset_name || item.title}' onto ${selectedTrack.name}`, 'ui');
    } else if (payload.engine === 'audio' || payload.vocal_chain) {
      const clip = selectedTrack.clips.find((c) => c.type === 'audio');
      if (clip && payload.vocal_chain) {
        await useDawStore.getState().processVocalClip(selectedTrack.id, clip.id, {
          vocal_chain: payload.vocal_chain,
        });
      } else {
        notify(`Applied Vault vocal note '${item.title}' (select an audio clip to apply vocal chain)`, 'ui');
      }
    } else {
      notify(`Inspected '${item.title}' from Vault`, 'ui');
    }
  };

  return (
    <div className="fixed top-9 bottom-6 right-0 w-96 max-w-[calc(100vw-24px)] z-[60] virgo-panel border-l border-[var(--v-support-pink)]/50 shadow-2xl flex flex-col virgo-slide-right">
      <div className="px-3 py-2.5 border-b border-[var(--v-border)] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <FolderOpen className="w-4 h-4 text-[var(--v-support-pink)]" />
          <span className="text-xs font-semibold text-white">
            {tr ? 'Müzik Kasası (Vault) · Tarifler & Notlar' : 'Music Vault · Recipes & Session Memory'}
          </span>
        </div>
        <button onClick={() => setShowBrainDrawer(false)} className="text-slate-400 hover:text-white">
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Vault Connection Bar (works with ANY local Markdown or Obsidian folder!) */}
      <div className="p-3 border-b border-[var(--v-border)] space-y-2 bg-black/20">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] font-mono uppercase text-[var(--v-muted)]">
            {vaultConnected
              ? tr
                ? 'Bağlı Markdown Kasası'
                : 'Connected Markdown Vault'
              : tr
              ? 'Kasa Bağlı Değil (İsteğe Bağlı)'
              : 'No Vault Connected (Optional)'}
          </span>
          <div className="flex items-center gap-1">
            <button
              onClick={() => setEditingVaultPath((v) => !v)}
              className="studio-btn py-0.5 px-2 text-[10px]"
            >
              <Link2 className="w-3 h-3" /> {vaultConnected ? (tr ? 'Değiştir' : 'Change') : (tr ? 'Bağla' : 'Connect')}
            </button>
            {vaultConnected && (
              <button
                onClick={() => void handleConnectVault(null)}
                className="studio-btn py-0.5 px-1.5 text-[10px] hover:text-rose-400"
                title={tr ? 'Kasa bağlantısını kes' : 'Disconnect Vault'}
              >
                <Unlink className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>

        {vaultConnected && !editingVaultPath && (
          <div className="text-[10px] font-mono text-[var(--v-primary-green)] truncate" title={vaultPath}>
            {vaultPath}
          </div>
        )}

        {(!vaultConnected || editingVaultPath) && (
          <div className="space-y-1.5">
            <div className="flex gap-1.5">
              <input
                value={vaultPath}
                onChange={(e) => setVaultPath(e.target.value)}
                placeholder={tr ? 'Obsidian veya Markdown klasör yolu...' : 'Path to any Markdown / Obsidian vault folder...'}
                className="studio-input flex-1 text-[11px]"
              />
              <button
                onClick={() => void handleConnectVault(vaultPath)}
                className="studio-btn bg-emerald-600/20 border-emerald-500/40 text-emerald-300 text-[10px]"
              >
                {tr ? 'Bağla' : 'Save'}
              </button>
            </div>
            <p className="text-[10px] text-[var(--v-muted)] leading-snug">
              {tr
                ? 'Herhangi bir yerel Markdown/Obsidian klasörünü bağlayın veya VIRGO_VAULT ortam değişkenini ayarlayın. visibility: private notlar asla okunmaz.'
                : 'Connect any local Markdown or Obsidian folder (or set VIRGO_VAULT). Notes marked visibility: private are strictly ignored.'}
            </p>
          </div>
        )}
      </div>

      {/* Quick Save Actions */}
      <div className="p-3 border-b border-[var(--v-border)] space-y-2 bg-black/10">
        <div className="text-[10px] font-mono uppercase text-[var(--v-muted)]">
          {tr ? 'Kasaya Kaydet (Sadece Genel Notlar)' : 'Save to Vault (Public Non-Private Only)'}
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <button
            disabled={!vaultConnected}
            onClick={() =>
              saveToBrain({
                title: `Song Hub - ${project.name}`,
                recipe_type: 'song_hub',
                genre: project.genre,
                save_song_hub: true,
                notes: project.notes || `Key ${project.transport.key} ${project.transport.scale}, ${project.transport.bpm} BPM`,
              })
            }
            className="studio-btn justify-center text-violet-200 border-violet-500/40 disabled:opacity-40"
          >
            <BookmarkPlus className="w-3.5 h-3.5" /> {tr ? 'Şarkıyı Kaydet' : 'Save Song Hub'}
          </button>
          <button
            disabled={!selectedTrack || !vaultConnected}
            onClick={() =>
              selectedTrack &&
              saveToBrain({
                title: `${selectedTrack.name} (${selectedTrack.instrument.preset_name})`,
                recipe_type: selectedTrack.instrument.engine === 'audio' ? 'vocal_chain' : 'synth_patch',
                genre: project.genre,
                payload: selectedTrack.instrument,
                notes: `Saved from ${project.name}`,
              })
            }
            className="studio-btn justify-center text-sky-200 border-sky-500/40 disabled:opacity-40"
          >
            <BookmarkPlus className="w-3.5 h-3.5" /> {tr ? 'Kanal Tarifini Kaydet' : 'Save Track Recipe'}
          </button>
        </div>

        {/* Log Session Note */}
        <div className="flex gap-1.5 pt-1">
          <input
            value={sessionSummary}
            onChange={(e) => setSessionSummary(e.target.value)}
            placeholder={tr ? 'Oturum özetini Kasaya kaydet...' : 'Log session note to Vault...'}
            className="studio-input flex-1"
            disabled={!vaultConnected}
          />
          <button
            disabled={!vaultConnected}
            onClick={() => {
              if (!sessionSummary.trim()) return;
              logBrainSession(sessionSummary.trim(), false);
              setSessionSummary('');
            }}
            className="studio-btn bg-emerald-600/20 border-emerald-500/40 text-emerald-300 disabled:opacity-40"
          >
            <Check className="w-3.5 h-3.5" /> Log
          </button>
        </div>
      </div>

      {/* Search Bar */}
      <div className="p-2.5 border-b border-[var(--v-border)] flex gap-1.5">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && searchBrain(query)}
          className="studio-input flex-1"
          placeholder={tr ? 'Tarif, vokal zinciri veya tür ara...' : 'Search patches, vocal chains, genres...'}
        />
        <button onClick={() => searchBrain(query)} className="studio-btn">
          <Search className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Results List */}
      <div className="flex-1 overflow-y-auto p-2.5 space-y-2 text-xs">
        {vaultItems.length === 0 && (
          <div className="text-[var(--v-muted)] text-center py-8 px-4 leading-relaxed">
            {vaultConnected
              ? tr
                ? 'Henüz eşleşen müzikal not bulunamadı. İlk Şarkı veya Tarif notunuzu yukarıdan kaydedin!'
                : 'No matching musical notes found yet. Save your first Song Hub or Track Recipe above!'
              : tr
              ? 'Tariflerinizi ve şarkı notlarınızı saklamak için yukarıdan herhangi bir Markdown/Obsidian klasörü bağlayın.'
              : 'Connect any Markdown or Obsidian folder above (or ask your AI agent to connect your Vault) to save & recall recipes across sessions.'}
          </div>
        )}
        {vaultItems.map((item) => (
          <div
            key={item.rel_path}
            className="p-2.5 rounded-md virgo-bg border border-[var(--v-border)] space-y-1.5"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="font-semibold text-white leading-tight">{item.title}</div>
              {item.recipe && (
                <button
                  onClick={() => void applyRecipe(item)}
                  className="studio-btn py-0.5 px-2 text-[10px] text-emerald-300 border-emerald-500/40 shrink-0"
                >
                  <Download className="w-3 h-3" /> Load
                </button>
              )}
            </div>
            <div className="text-[10px] font-mono text-[var(--v-muted)] truncate">{item.rel_path}</div>
            {item.snippet && <p className="text-[11px] text-slate-300 line-clamp-3">{item.snippet}</p>}
          </div>
        ))}
      </div>
    </div>
  );
};
