import React, { useEffect, useRef, useState } from 'react';
import { FolderOpen, Play, Plus, RefreshCw, Search, Sparkles, Upload, Volume2 } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useDawStore } from '../store/useDawStore';
import { usePlaybackStore } from '../store/usePlaybackStore';
import { audioEngine } from '../audio/AudioEngine';
import { useI18n } from '../data/i18n';

export const SfxLibraryPanel: React.FC = () => {
  const {
    sfxLibrary,
    fetchSfxLibrary,
    uploadSfxFile,
    addSfxToTimeline,
    busyLabel,
  } = useDawStore(
    useShallow((s) => ({
      sfxLibrary: s.sfxLibrary,
      fetchSfxLibrary: s.fetchSfxLibrary,
      uploadSfxFile: s.uploadSfxFile,
      addSfxToTimeline: s.addSfxToTimeline,
      busyLabel: s.busyLabel,
    }))
  );
  const currentBeat = usePlaybackStore((s) => s.currentBeat);
  const { lang } = useI18n();
  const tr = lang === 'tr';

  const [category, setCategory] = useState<string>('All');
  const [uploadCat, setUploadCat] = useState<string>('Custom');
  const [query, setQuery] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    fetchSfxLibrary();
  }, [fetchSfxLibrary]);

  const categories = ['All', ...(sfxLibrary?.categories || ['Foley', 'Impacts', 'Transitions', 'Ambience', 'UI_Glitch', 'Custom'])];
  const items = (sfxLibrary?.items || []).filter((item) => {
    if (category !== 'All' && item.category !== category) return false;
    if (query.trim()) {
      const q = query.trim().toLowerCase();
      return item.name.toLowerCase().includes(q) || item.category.toLowerCase().includes(q);
    }
    return true;
  });

  const handleFiles = async (files: File[]) => {
    const audioFiles = files.filter((f) => /\.(mp3|wav|m4a|ogg|flac|aac)$/i.test(f.name) || f.type.startsWith('audio/'));
    for (const f of audioFiles) {
      await uploadSfxFile(f, uploadCat);
    }
  };

  return (
    <div
      className="flex flex-col h-full virgo-bg overflow-hidden relative"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setIsDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragging(false);
        void handleFiles(Array.from(e.dataTransfer.files || []));
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".wav,.mp3,.ogg,.flac,.m4a,audio/*"
        onChange={(e) => {
          void handleFiles(Array.from(e.target.files || []));
          e.target.value = '';
        }}
        className="hidden"
      />

      {isDragging && (
        <div className="absolute inset-0 z-40 bg-amber-950/75 border-2 border-dashed border-amber-400 flex flex-col items-center justify-center gap-1.5">
          <Upload className="w-7 h-7 text-amber-300 animate-bounce" />
          <div className="text-xs font-semibold text-white">Drop CC0 Sound Effects into SFX / {uploadCat}</div>
        </div>
      )}

      {/* Header Bar */}
      <div className="h-10 virgo-panel border-b border-[var(--v-border)] px-3 flex items-center justify-between gap-2 shrink-0 text-xs">
        <div className="flex items-center gap-2">
          <Volume2 className="w-4 h-4 text-amber-300" />
          <span className="font-semibold text-amber-200">{tr ? 'Ses Efektleri (SFX) Kütüphanesi' : 'Sound Effects (SFX) Library'}</span>
          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#141926] text-slate-300">
            {sfxLibrary?.items.length ?? 0} {tr ? 'dosya' : 'files'}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <div className="relative">
            <Search className="w-3 h-3 text-slate-500 absolute left-2 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={tr ? 'SFX Ara...' : 'Search SFX...'}
              className="studio-input pl-6 py-0.5 text-[11px] w-40"
            />
          </div>

          <select
            value={uploadCat}
            onChange={(e) => setUploadCat(e.target.value)}
            className="studio-input py-0.5 text-[10.5px]"
            title={tr ? 'İçe aktarılan SFX dosyalarının ekleneceği klasör' : 'Destination category when importing SFX files'}
          >
            {(sfxLibrary?.categories || ['Foley', 'Impacts', 'Transitions', 'Ambience', 'UI_Glitch', 'Custom']).map((c) => (
              <option key={c} value={c}>
                {tr ? 'Klasör:' : 'Folder:'} {c}
              </option>
            ))}
          </select>

          <button
            onClick={() => fileInputRef.current?.click()}
            disabled={!!busyLabel}
            className="studio-btn border-amber-400/60 text-amber-200"
          >
            <Upload className="w-3 h-3" /> {tr ? 'SFX İçe Aktar' : 'Import SFX'}
          </button>

          <button
            onClick={() => fetchSfxLibrary()}
            className="studio-btn px-2"
            title="Rescan local assets/sfx folder (picks up CC0 files added by you or your agents)"
          >
            <RefreshCw className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* Category Filter Pills */}
      <div className="px-3 py-1.5 border-b border-[var(--v-border-soft)] flex items-center justify-between gap-2 bg-[#0c1018] shrink-0">
        <div className="flex items-center gap-1 flex-wrap">
          {categories.map((cat) => (
            <button
              key={cat}
              onClick={() => setCategory(cat)}
              className={`px-2.5 py-0.5 rounded text-[10.5px] font-medium border transition-colors ${
                category === cat
                  ? 'bg-amber-500/20 border-amber-400/70 text-amber-200'
                  : 'bg-[#141925] border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              {cat.replace('_', ' / ')}
            </button>
          ))}
        </div>

        <div className="text-[10px] font-mono text-slate-500 truncate max-w-[340px]" title={sfxLibrary?.sfx_dir}>
          <FolderOpen className="w-3 h-3 inline mr-1 text-slate-400" />
          {sfxLibrary?.sfx_dir || 'assets/sfx'}
        </div>
      </div>

      {/* Library Grid / Empty State */}
      <div className="flex-1 overflow-y-auto p-3">
        {items.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center max-w-lg mx-auto gap-2.5 text-slate-400">
            <Sparkles className="w-8 h-8 text-amber-400/70" />
            <div className="text-sm font-semibold text-slate-200">
              {sfxLibrary?.items.length ? 'No matching SFX in this filter' : 'Your CC0 SFX Library is Ready'}
            </div>
            <p className="text-xs leading-relaxed">
              Drop <span className="text-slate-200 font-mono">.wav, .mp3, .ogg, .flac, or .m4a</span> sound effects right here,
              click <strong className="text-amber-200">Import SFX</strong>, or let your agents drop CC0 sounds into:
            </p>
            <div className="px-3 py-1.5 rounded bg-[#0c1018] border border-[var(--v-border)] font-mono text-[11px] text-emerald-300 select-all">
              {sfxLibrary?.sfx_dir || './assets/sfx'}
            </div>
            <div className="text-[10.5px] text-slate-500">
              Subfolders ready: Foley · Impacts · Transitions · Ambience · UI_Glitch · Custom · MCP tool:{' '}
              <code className="text-slate-300">list_sfx_library</code> / <code className="text-slate-300">add_sfx_to_timeline</code>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2">
            {items.map((sfx) => (
              <div
                key={sfx.id}
                className="bg-[#111622] border border-[#232b3e] hover:border-amber-400/50 rounded-md p-2.5 flex flex-col justify-between gap-2 transition-colors"
              >
                <div className="min-w-0">
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[9.5px] font-mono uppercase px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300">
                      {sfx.category.replace('_', ' ')}
                    </span>
                    <span className="text-[10px] font-mono text-slate-400">
                      {sfx.duration_s > 0 ? `${sfx.duration_s.toFixed(1)}s` : 'Audio'}
                    </span>
                  </div>
                  <div className="text-xs font-medium text-slate-100 truncate mt-1.5" title={sfx.name}>
                    {sfx.name}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    onClick={() => audioEngine.previewAudioPath(sfx.rel_path)}
                    className="studio-btn flex-1 justify-center py-1 text-[10.5px] text-emerald-300"
                    title="Preview Sound Effect"
                  >
                    <Play className="w-3 h-3" /> Preview
                  </button>
                  <button
                    onClick={() => addSfxToTimeline(sfx.rel_path, currentBeat, null, sfx.name)}
                    disabled={!!busyLabel}
                    className="studio-btn flex-1 justify-center py-1 text-[10.5px] border-amber-400/60 text-amber-200"
                    title={`Place on SFX track at beat ${currentBeat.toFixed(1)}`}
                  >
                    <Plus className="w-3 h-3" /> Timeline
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
