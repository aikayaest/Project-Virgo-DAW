import React, { useState } from 'react';
import { BookmarkPlus, Brain, Check, Download, Search, X } from 'lucide-react';
import { useDawStore } from '../store/useDawStore';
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
  } = useDawStore();
  const { lang } = useI18n();
  const tr = lang === 'tr';

  const [query, setQuery] = useState('aether-daw');
  const [sessionSummary, setSessionSummary] = useState('');

  if (!showBrainDrawer || !project) return null;

  const selectedTrack = project.tracks.find((t) => t.id === selectedTrackId) || project.tracks[0];

  const applyRecipe = async (item: VaultMemoryItem) => {
    if (!selectedTrack || !item.recipe?.payload) {
      notify('No machine-readable recipe block found in this note', 'ui');
      return;
    }
    const payload = item.recipe.payload;
    if (payload.synth) {
      await setTrackInstrument(selectedTrack.id, { engine: 'synth', preset_name: payload.preset_name || item.title });
      await setSynthParams(selectedTrack.id, payload.synth);
      notify(`Loaded Brain synth recipe '${item.title}' onto ${selectedTrack.name}`, 'ui');
    } else if (payload.drum_kit) {
      await setTrackInstrument(selectedTrack.id, { engine: 'drums', drum_kit: payload.drum_kit });
      notify(`Loaded Brain drum kit '${payload.drum_kit}'`, 'ui');
    } else {
      notify(`Inspected '${item.title}' from Parthenos Brain`, 'ui');
    }
  };

  return (
    <div className="fixed inset-y-14 right-0 w-96 z-40 virgo-panel border-l border-[var(--v-support-pink)]/50 shadow-2xl flex flex-col">
      <div className="px-3 py-2.5 border-b border-[var(--v-border)] flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Brain className="w-4 h-4 text-[var(--v-support-pink)]" />
          <span className="text-xs font-semibold text-white">
            {tr ? 'Parthenos Brain · Müzikal Hafıza' : 'Parthenos Brain · Virgo Musical Memory'}
          </span>
        </div>
        <button onClick={() => setShowBrainDrawer(false)} className="text-slate-400 hover:text-white">
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Quick Save Actions */}
      <div className="p-3 border-b border-[#222a3d] space-y-2 bg-[#0d1018]">
        <div className="text-[10px] font-mono uppercase text-slate-400">
          {tr ? 'Parthenos Kasasına Kaydet (Sadece Genel Notlar)' : 'Save to Parthenos Vault (Public Non-Private Only)'}
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <button
            onClick={() =>
              saveToBrain({
                title: `Song Hub - ${project.name}`,
                recipe_type: 'song_hub',
                genre: project.genre,
                save_song_hub: true,
                notes: project.notes || `Key ${project.transport.key} ${project.transport.scale}, ${project.transport.bpm} BPM`,
              })
            }
            className="studio-btn justify-center text-violet-200 border-violet-500/40"
          >
            <BookmarkPlus className="w-3.5 h-3.5" /> {tr ? 'Şarkıyı Kaydet' : 'Save Song Hub'}
          </button>
          <button
            disabled={!selectedTrack}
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
            className="studio-btn justify-center text-sky-200 border-sky-500/40"
          >
            <BookmarkPlus className="w-3.5 h-3.5" /> {tr ? 'Kanal Tarifini Kaydet' : 'Save Track Recipe'}
          </button>
        </div>

        {/* Log Session Receipt */}
        <div className="flex gap-1.5 pt-1">
          <input
            value={sessionSummary}
            onChange={(e) => setSessionSummary(e.target.value)}
            placeholder={tr ? 'Oturum özetini Parthenos\'a kaydet...' : 'Log session receipt to Brain...'}
            className="studio-input flex-1"
          />
          <button
            onClick={() => {
              if (!sessionSummary.trim()) return;
              logBrainSession(sessionSummary.trim(), false);
              setSessionSummary('');
            }}
            className="studio-btn bg-emerald-600/20 border-emerald-500/40 text-emerald-300"
          >
            <Check className="w-3.5 h-3.5" /> Log
          </button>
        </div>
      </div>

      {/* Search Bar */}
      <div className="p-2.5 border-b border-[#222a3d] flex gap-1.5">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && searchBrain(query)}
          className="studio-input flex-1"
          placeholder="Search patches, vocal chains, genres..."
        />
        <button onClick={() => searchBrain(query)} className="studio-btn">
          <Search className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Results List */}
      <div className="flex-1 overflow-y-auto p-2.5 space-y-2 text-xs">
        {vaultItems.length === 0 && (
          <div className="text-slate-500 text-center py-8">
            No matching musical memories found yet. Save your first Song Hub or Track Recipe above!
          </div>
        )}
        {vaultItems.map((item, idx) => (
          <div key={idx} className="bg-[#0c0f17] border border-[#232c40] rounded p-2.5 space-y-1.5">
            <div className="flex items-start justify-between gap-2">
              <div className="font-semibold text-slate-100 leading-tight">{item.title}</div>
              {item.recipe?.payload && (
                <button
                  onClick={() => applyRecipe(item)}
                  className="studio-btn px-2 py-0.5 text-[10px] text-emerald-300 border-emerald-500/40 shrink-0"
                >
                  <Download className="w-3 h-3" /> Load
                </button>
              )}
            </div>
            <div className="text-[10px] font-mono text-violet-400">
              {item.domain} · {item.tags.slice(0, 4).join(', ')}
            </div>
            <div className="text-[11px] text-slate-400 line-clamp-2">{item.snippet}</div>
          </div>
        ))}
      </div>
    </div>
  );
};
