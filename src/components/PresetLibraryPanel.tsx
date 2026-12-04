import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BookmarkPlus,
  Check,
  GripVertical,
  Layers,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useDawStore } from '../store/useDawStore';
import { virgoBridge } from '../ipc/virgoBridge';
import { startAssetPointerDrag } from './StudioBrowserPanels';
import { useI18n } from '../data/i18n';

interface TrackPresetSummary {
  name: string;
  type: string;
  color: string;
  engine: string;
  preset_name: string;
  clips_count: number;
  fx_count: number;
}

interface TrackPresetItem {
  id: string;
  name: string;
  category: string;
  description: string;
  created_at: string;
  bpm: number;
  key: string;
  scale: string;
  tracks_count: number;
  tracks: TrackPresetSummary[];
}

const PRESET_CATEGORIES = ['All', 'Track Patch', 'Multi-Track Stack', 'Vocals', 'Drums', 'Synth', 'Custom'];

export const PresetLibraryPanel: React.FC = () => {
  const { project, selectedTrackId, selectTrack, notify } = useDawStore(
    useShallow((s) => ({
      project: s.project,
      selectedTrackId: s.selectedTrackId,
      selectTrack: s.selectTrack,
      notify: s.notify,
    }))
  );
  const { lang } = useI18n();
  const tr = lang === 'tr';

  const [presets, setPresets] = useState<TrackPresetItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState('');
  const [catFilter, setCatFilter] = useState('All');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Save Track(s) as Preset Drawer
  const [saveOpen, setSaveOpen] = useState(false);
  const [draftName, setDraftName] = useState('');
  const [draftCategory, setDraftCategory] = useState('Track Patch');
  const [draftDesc, setDraftDesc] = useState('');
  const [checkedTrackIds, setCheckedTrackIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const refreshPresets = useCallback(async () => {
    if (!virgoBridge.isDesktop()) return;
    setLoading(true);
    try {
      const res = await virgoBridge.presetsList();
      setPresets(Array.isArray(res?.presets) ? res.presets : []);
    } catch {
      setPresets([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshPresets();
    const unsub = virgoBridge.onPresetsUpdated(() => {
      void refreshPresets();
    });
    const onOpenSave = (ev: Event) => {
      const detail = (ev as CustomEvent<{ trackIds?: string[] }>).detail;
      const curProj = useDawStore.getState().project;
      const initialIds =
        detail?.trackIds && detail.trackIds.length > 0
          ? detail.trackIds
          : useDawStore.getState().selectedTrackId
          ? [useDawStore.getState().selectedTrackId!]
          : curProj?.tracks[0]
          ? [curProj.tracks[0].id]
          : [];
      const firstTrack = curProj?.tracks.find((t) => initialIds.includes(t.id));
      setCheckedTrackIds(initialIds);
      setDraftName(
        initialIds.length > 1
          ? `${curProj?.name || 'Session'} Stack (${initialIds.length} tracks)`
          : firstTrack
          ? `${firstTrack.name} Preset`
          : 'My Track Preset'
      );
      setDraftCategory(initialIds.length > 1 ? 'Multi-Track Stack' : 'Track Patch');
      setDraftDesc('');
      setSaveOpen(true);
    };
    window.addEventListener('virgo-save-track-preset', onOpenSave);
    return () => {
      unsub();
      window.removeEventListener('virgo-save-track-preset', onOpenSave);
    };
  }, [refreshPresets]);

  const openSaveForm = () => {
    const ids = selectedTrackId ? [selectedTrackId] : project?.tracks[0] ? [project.tracks[0].id] : [];
    const first = project?.tracks.find((t) => ids.includes(t.id));
    setCheckedTrackIds(ids);
    setDraftName(first ? `${first.name} Preset` : 'My Track Preset');
    setDraftCategory(ids.length > 1 ? 'Multi-Track Stack' : 'Track Patch');
    setDraftDesc('');
    setSaveOpen(true);
  };

  const toggleCheckedTrack = (id: string) => {
    setCheckedTrackIds((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      if (next.length > 1 && draftCategory === 'Track Patch') setDraftCategory('Multi-Track Stack');
      if (next.length === 1 && draftCategory === 'Multi-Track Stack') setDraftCategory('Track Patch');
      return next;
    });
  };

  const handleSavePreset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (checkedTrackIds.length === 0) {
      notify('Select at least one track to save as a preset', 'error');
      return;
    }
    setSaving(true);
    try {
      const res = await virgoBridge.presetSave({
        name: draftName.trim() || 'Untitled Preset',
        category: draftCategory,
        description: draftDesc.trim(),
        trackIds: checkedTrackIds,
      });
      notify(`Saved preset '${res.name}' (${res.tracks_count} full track${res.tracks_count === 1 ? '' : 's'})`, 'ui');
      setSaveOpen(false);
      await refreshPresets();
    } catch (err: any) {
      notify(`Failed to save preset: ${err?.message || err}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleApplyPreset = async (p: TrackPresetItem) => {
    try {
      const res = await virgoBridge.presetApply(p.id);
      if (res.first_track_id) selectTrack(res.first_track_id);
      notify(`Added preset '${res.name}' (${res.added_tracks} track${res.added_tracks === 1 ? '' : 's'})`, 'ui');
    } catch (err: any) {
      notify(`Apply preset failed: ${err?.message || err}`, 'error');
    }
  };

  const handleDeletePreset = async (e: React.MouseEvent, p: TrackPresetItem) => {
    e.stopPropagation();
    if (confirmDeleteId !== p.id) {
      setConfirmDeleteId(p.id);
      return;
    }
    try {
      await virgoBridge.presetDelete(p.id);
      setConfirmDeleteId(null);
      notify(`Deleted preset '${p.name}'`, 'ui');
      await refreshPresets();
    } catch (err: any) {
      notify(`Delete preset failed: ${err?.message || err}`, 'error');
    }
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return presets.filter((p) => {
      const catOk = catFilter === 'All' || p.category.toLowerCase() === catFilter.toLowerCase();
      if (!catOk) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.tracks.some((t) => t.name.toLowerCase().includes(q) || t.preset_name.toLowerCase().includes(q))
      );
    });
  }, [presets, query, catFilter]);

  return (
    <div className="h-full flex flex-col overflow-hidden text-xs">
      {/* Top Action & Search */}
      <div className="p-2.5 border-b border-[var(--v-border-soft)] space-y-2 shrink-0">
        <div className="flex items-center gap-1.5">
          <button
            onClick={openSaveForm}
            disabled={!project || project.tracks.length === 0}
            className="studio-btn-primary flex-1 justify-center text-[11px] py-1.5"
            data-vtip-title="Save Track(s) as Preset"
            data-vtip-desc="Save one or multiple tracks (instruments, FX, MIDI notes, step patterns & audio clips) to reuse in any session."
          >
            <BookmarkPlus className="w-3.5 h-3.5" /> {tr ? 'Kanal(ları) Kaydet' : 'Save Track(s) as Preset'}
          </button>
          <button
            onClick={() => void refreshPresets()}
            className="studio-btn p-1.5"
            data-vtip-title="Refresh Presets"
            data-vtip-desc="Reload your saved Track Preset Library from disk."
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        <div className="relative">
          <Search className="w-3.5 h-3.5 text-[var(--v-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tr ? 'Preset ara…' : 'Search saved track presets…'}
            className="studio-input w-full pl-8 py-1 text-[11px]"
          />
        </div>

        <div className="flex flex-wrap gap-1">
          {PRESET_CATEGORIES.map((c) => (
            <button
              key={c}
              onClick={() => setCatFilter(c)}
              className={`px-1.5 py-0.5 rounded text-[9.5px] font-mono border transition-colors ${
                catFilter === c
                  ? 'bg-[var(--v-elevated)] border-[var(--v-primary-green)]/60 text-[var(--v-primary-yellow)]'
                  : 'bg-[var(--v-surface)] border-transparent text-[var(--v-muted)] hover:text-[var(--v-text)]'
              }`}
            >
              {c}
            </button>
          ))}
        </div>
      </div>

      {/* Inline Save Track(s) Form */}
      {saveOpen && project && (
        <form
          onSubmit={handleSavePreset}
          className="p-2.5 border-b border-[var(--v-primary-green)]/45 bg-[var(--v-surface)] space-y-2 shrink-0 virgo-modal-enter"
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold text-[var(--v-primary-green)] flex items-center gap-1">
              <Layers className="w-3.5 h-3.5" /> Save Full Track(s) Preset
            </span>
            <button type="button" onClick={() => setSaveOpen(false)} className="text-[var(--v-muted)] hover:text-white">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <input
            autoFocus
            value={draftName}
            onChange={(e) => setDraftName(e.target.value)}
            placeholder="Preset name..."
            className="studio-input w-full text-[11px]"
          />

          <div className="grid grid-cols-2 gap-1.5">
            <select
              value={draftCategory}
              onChange={(e) => setDraftCategory(e.target.value)}
              className="studio-input text-[10.5px]"
            >
              {PRESET_CATEGORIES.filter((c) => c !== 'All').map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <input
              value={draftDesc}
              onChange={(e) => setDraftDesc(e.target.value)}
              placeholder="Short note (optional)"
              className="studio-input text-[10.5px]"
            />
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-[9.5px] font-mono text-[var(--v-muted)]">
              <span>Include Tracks ({checkedTrackIds.length}/{project.tracks.length})</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setCheckedTrackIds(project.tracks.map((t) => t.id))}
                  className="text-sky-300 hover:underline"
                >
                  All
                </button>
                <button
                  type="button"
                  onClick={() => setCheckedTrackIds([])}
                  className="text-slate-400 hover:underline"
                >
                  None
                </button>
              </div>
            </div>
            <div className="max-h-32 overflow-y-auto rounded border border-[var(--v-border)] bg-[var(--v-bg)] divide-y divide-[var(--v-border-soft)]">
              {project.tracks.map((t) => {
                const checked = checkedTrackIds.includes(t.id);
                return (
                  <label
                    key={t.id}
                    className="flex items-center justify-between gap-2 px-2 py-1 text-[10.5px] cursor-pointer hover:bg-[var(--v-surface)]"
                  >
                    <span className="flex items-center gap-1.5 min-w-0">
                      <input type="checkbox" checked={checked} onChange={() => toggleCheckedTrack(t.id)} />
                      <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: t.color }} />
                      <span className="truncate text-[var(--v-text)]">{t.name}</span>
                    </span>
                    <span className="text-[9px] font-mono text-[var(--v-muted)] shrink-0">
                      {t.clips.length} clip{t.clips.length === 1 ? '' : 's'}
                    </span>
                  </label>
                );
              })}
            </div>
            <div className="text-[9.5px] text-[var(--v-muted)]">
              Includes full instrument, synth/FX/plugins, MIDI notes, step patterns &amp; audio clips.
            </div>
          </div>

          <div className="flex justify-end gap-1.5">
            <button type="button" onClick={() => setSaveOpen(false)} className="studio-btn text-[10.5px]">
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || checkedTrackIds.length === 0}
              className="studio-btn-primary text-[10.5px]"
            >
              <Check className="w-3 h-3" /> {saving ? 'Saving...' : 'Save Preset'}
            </button>
          </div>
        </form>
      )}

      {/* Saved Presets List */}
      <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
        {filtered.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[var(--v-border)] p-5 text-center space-y-1.5 text-[var(--v-muted)]">
            <Layers className="w-6 h-6 mx-auto opacity-50" />
            <div className="text-[11px] font-semibold text-[var(--v-text)]">No Track Presets Yet</div>
            <p className="text-[10px] leading-relaxed">
              Save any track or multi-track stack (including instruments, FX, MIDI notes, step patterns &amp; clips) to drag and drop into any future session!
            </p>
          </div>
        ) : (
          filtered.map((p) => {
            const confirming = confirmDeleteId === p.id;
            return (
              <div
                key={p.id}
                onMouseDown={(e) =>
                  startAssetPointerDrag(e, {
                    payload: {
                      kind: 'track_preset',
                      presetId: p.id,
                      name: p.name,
                      tracksCount: p.tracks_count,
                    },
                    title: p.name,
                    subtitle: `${p.tracks_count} full track${p.tracks_count === 1 ? '' : 's'} · ${p.category}`,
                    badge: 'PRESET',
                    accent: '#34d399',
                  })
                }
                onClick={() => void handleApplyPreset(p)}
                className="p-2 rounded-lg virgo-panel border border-[var(--v-border)] hover:border-[var(--v-primary-green)]/70 transition-all cursor-grab active:cursor-grabbing group space-y-1.5"
                data-vtip-title={p.name}
                data-vtip-desc={`Drag onto the timeline or click to add all ${p.tracks_count} saved track(s), instruments, FX & clips into this session.`}
              >
                <div className="flex items-start justify-between gap-1.5">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <GripVertical className="w-3 h-3 text-[var(--v-muted)] opacity-50 group-hover:opacity-100 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-[11px] font-semibold text-[var(--v-text)] truncate group-hover:text-[var(--v-primary-yellow)]">
                        {p.name}
                      </div>
                      <div className="text-[9.5px] font-mono text-[var(--v-muted)]">
                        {p.category} · {p.tracks_count} trk · {Math.round(p.bpm)} BPM
                      </div>
                    </div>
                  </div>
                  <div
                    className="flex items-center gap-0.5 shrink-0"
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      onClick={() => void handleApplyPreset(p)}
                      className="p-1 rounded text-[var(--v-primary-green)] hover:bg-emerald-500/15"
                      data-vtip-title="Add Preset to Session"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={(e) => void handleDeletePreset(e, p)}
                      className={`p-1 rounded transition-colors ${
                        confirming
                          ? 'bg-rose-600 text-white px-1.5 text-[9px] font-bold'
                          : 'text-[var(--v-muted)] hover:text-rose-400 hover:bg-rose-500/15'
                      }`}
                      data-vtip-title="Delete Preset"
                    >
                      {confirming ? 'Del?' : <Trash2 className="w-3 h-3" />}
                    </button>
                  </div>
                </div>

                {/* Mini track pills inside preset */}
                <div className="flex flex-wrap gap-1">
                  {p.tracks.slice(0, 5).map((t, idx) => (
                    <span
                      key={idx}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--v-surface)] border border-[var(--v-border-soft)] text-[9px] font-mono text-slate-300 max-w-[115px] truncate"
                    >
                      <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: t.color }} />
                      <span className="truncate">{t.name}</span>
                    </span>
                  ))}
                  {p.tracks.length > 5 && (
                    <span className="text-[9px] font-mono text-[var(--v-muted)]">+{p.tracks.length - 5} more</span>
                  )}
                </div>
                {p.description && (
                  <div className="text-[9.5px] text-[var(--v-muted)] line-clamp-2">{p.description}</div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
