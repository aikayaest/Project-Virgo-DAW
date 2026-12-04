import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookmarkPlus,
  BookOpen,
  Check,
  Copy,
  Edit3,
  FileInput,
  FolderOpen,
  Gamepad2,
  Home,
  ImagePlus,
  LayoutGrid,
  List,
  Mic,
  Music2,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Sliders,
  Sparkles,
  StickyNote,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useDawStore } from '../store/useDawStore';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { virgoBridge } from '../ipc/virgoBridge';
import { NOTE_NAMES, SCALE_LABELS } from '../audio/musicTheory';
import { useI18n } from '../data/i18n';

interface SavedProjectItem {
  id?: string;
  name: string;
  genre?: string;
  bpm?: number;
  key?: string;
  scale?: string;
  notes?: string;
  cover_art_path?: string | null;
  tracks_count?: number;
  file_path: string;
  updated_at?: string;
}

interface TrashProjectItem {
  id: string;
  trash_path: string;
  project_data_path: string;
  original_folder_name: string;
  name: string;
  genre: string;
  bpm: number;
  key: string;
  scale: string;
  notes: string;
  cover_art_path?: string | null;
  tracks_count: number;
  deleted_at_epoch: number;
  expires_at_epoch: number;
  days_remaining: number;
}

interface CustomTemplateItem {
  id: string;
  name: string;
  genre: string;
  description: string;
  bpm: number;
  key: string;
  scale: string;
  tracks_count: number;
  created_at: string;
}

interface StudioTemplate {
  id: string;
  name: string;
  genre: string;
  bpm: number;
  key: string;
  scale: string;
  withStarterTracks: boolean;
  accent: string;
  secondary: string;
  description: string;
}

const STUDIO_TEMPLATES: StudioTemplate[] = [
  {
    id: 'lofi',
    name: 'Midnight Lo-Fi',
    genre: 'Lo-Fi Chillhop',
    bpm: 84,
    key: 'D',
    scale: 'minor',
    withStarterTracks: true,
    accent: '#a855f7',
    secondary: '#38bdf8',
    description: 'Warm Rhodes chords, dusty hip-hop drums & mellow sub bass ready for late-night beats.',
  },
  {
    id: 'synthwave',
    name: 'Neon Horizon',
    genre: 'Synthwave',
    bpm: 118,
    key: 'A',
    scale: 'minor',
    withStarterTracks: true,
    accent: '#ec4899',
    secondary: '#facc15',
    description: 'Punchy retro drums, analog arps & lush sawtooth pads tuned for 80s cinematic drives.',
  },
  {
    id: 'trap',
    name: '808 Midnight Trap',
    genre: 'Trap / Drill',
    bpm: 142,
    key: 'F',
    scale: 'minor',
    withStarterTracks: true,
    accent: '#f43f5e',
    secondary: '#fb923c',
    description: 'Hard-hitting 808 bassline, crisp hi-hat rolls & dark bell melodies.',
  },
  {
    id: 'pop_vocal',
    name: 'Pop Vocal Session',
    genre: 'Pop Ballad',
    bpm: 96,
    key: 'C',
    scale: 'major',
    withStarterTracks: true,
    accent: '#4ade80',
    secondary: '#2dd4bf',
    description: 'Clean studio setup tuned for live vocals, DiffSinger harmonies & acoustic piano.',
  },
  {
    id: 'orchestral',
    name: 'Cinematic Score',
    genre: 'Orchestral',
    bpm: 90,
    key: 'G',
    scale: 'minor',
    withStarterTracks: true,
    accent: '#facc15',
    secondary: '#a855f7',
    description: 'Expressive tempo & harmonic canvas built for SoundFont strings, brass & film scoring.',
  },
  {
    id: 'blank',
    name: 'Empty Canvas',
    genre: 'Custom',
    bpm: 120,
    key: 'C',
    scale: 'minor',
    withStarterTracks: false,
    accent: '#38bdf8',
    secondary: '#4ade80',
    description: 'Start from pure silence with zero starter tracks — build your own signal chain from scratch.',
  },
];

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

const CARD_PALETTES: Array<[string, string]> = [
  ['#4ade80', '#38bdf8'],
  ['#a855f7', '#ec4899'],
  ['#facc15', '#fb923c'],
  ['#38bdf8', '#818cf8'],
  ['#2dd4bf', '#4ade80'],
  ['#f43f5e', '#a855f7'],
];

/** Project cover art (if uploaded) OR deterministic procedural waveform thumbnail. */
const ProjectCoverArt: React.FC<{
  seed: string;
  coverUrl?: string;
  bpm?: number;
  keyLabel?: string;
  badgeText?: string;
  badgeColor?: string;
}> = ({ seed, coverUrl, bpm, keyLabel, badgeText, badgeColor }) => {
  const hash = hashString(seed);
  const [c1, c2] = CARD_PALETTES[hash % CARD_PALETTES.length];
  const bars = useMemo(() => {
    const out: number[] = [];
    let s = hash || 1337;
    for (let i = 0; i < 28; i++) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      const env = Math.sin(((i + 1) / 29) * Math.PI);
      const val = 18 + Math.round(((s % 100) / 100) * 68 * (0.45 + 0.55 * env));
      out.push(val);
    }
    return out;
  }, [hash]);

  return (
    <div
      className="relative h-28 w-full overflow-hidden rounded-t-xl border-b border-[var(--v-border-soft)] flex items-end justify-center px-3 pb-3"
      style={
        coverUrl
          ? { backgroundColor: '#090c14' }
          : {
              background: `radial-gradient(circle at 20% 20%, ${c1}30, transparent 58%), radial-gradient(circle at 85% 80%, ${c2}2a, transparent 60%), linear-gradient(180deg, rgba(14,17,28,0.92), rgba(8,10,17,0.98))`,
            }
      }
    >
      {coverUrl ? (
        <>
          <img
            src={coverUrl}
            alt="Session Cover Art"
            className="absolute inset-0 w-full h-full object-cover group-hover:scale-105 transition-transform duration-300 pointer-events-none"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/15 to-black/45 pointer-events-none" />
        </>
      ) : (
        <div className="flex items-center gap-[3px] w-full h-16 justify-center opacity-85 group-hover:scale-[1.03] transition-transform duration-200 pointer-events-none">
          {bars.map((h, idx) => (
            <span
              key={idx}
              className="flex-1 rounded-full"
              style={{
                height: `${h}%`,
                background: `linear-gradient(180deg, ${c1}, ${c2})`,
                opacity: 0.45 + (h / 100) * 0.55,
              }}
            />
          ))}
        </div>
      )}

      {/* Top Overlay Badges */}
      <div className="absolute top-2 left-2 right-2 flex items-center justify-between gap-1 z-10 pointer-events-none">
        {badgeText ? (
          <span
            className="px-1.5 py-0.5 rounded-md text-[9px] font-mono font-bold uppercase shadow"
            style={{ backgroundColor: badgeColor || 'var(--v-primary-green)', color: '#070a10' }}
          >
            {badgeText}
          </span>
        ) : (
          <span className="px-1.5 py-0.5 rounded-md bg-black/65 backdrop-blur-xs border border-white/10 text-[9px] font-mono text-slate-200">
            {bpm ? `${Math.round(bpm)} BPM` : 'Session'}
          </span>
        )}
        {keyLabel && (
          <span className="px-1.5 py-0.5 rounded-md bg-black/65 backdrop-blur-xs border border-white/10 text-[9px] font-mono text-[var(--v-primary-yellow)]">
            {keyLabel}
          </span>
        )}
      </div>
    </div>
  );
};

export const ProjectHubView: React.FC = () => {
  const {
    project,
    iconId,
    listSavedProjects,
    createProject,
    loadProject,
    setUiMode,
    setShowSettingsModal,
    setShowGuideModal,
    notify,
  } = useDawStore(
    useShallow((s) => ({
      project: s.project,
      iconId: s.iconId,
      listSavedProjects: s.listSavedProjects,
      createProject: s.createProject,
      loadProject: s.loadProject,
      setUiMode: s.setUiMode,
      setShowSettingsModal: s.setShowSettingsModal,
      setShowGuideModal: s.setShowGuideModal,
      notify: s.notify,
    }))
  );

  const setShowProjectHub = useWorkspaceStore((s) => s.setShowProjectHub);
  const hasEnteredSession = useWorkspaceStore((s) => s.hasEnteredSession);

  const { lang } = useI18n();
  const tr = lang === 'tr';

  const [hubTab, setHubTab] = useState<'home' | 'templates' | 'trash'>('home');
  const [saved, setSaved] = useState<SavedProjectItem[]>([]);
  const [trashItems, setTrashItems] = useState<TrashProjectItem[]>([]);
  const [customTemplates, setCustomTemplates] = useState<CustomTemplateItem[]>([]);
  const [coverCache, setCoverCache] = useState<Record<string, string>>({});
  const [loadingList, setLoadingList] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [sortBy, setSortBy] = useState<'recent' | 'name'>('recent');
  const [appVersion, setAppVersion] = useState('2.0.1');

  // Inline New Project Creator state
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newName, setNewName] = useState('Untitled Session');
  const [newGenre, setNewGenre] = useState('Custom');
  const [newBpm, setNewBpm] = useState(() => {
    try {
      const v = Number(localStorage.getItem('virgo_default_bpm') || '120');
      return Number.isFinite(v) && v >= 40 && v <= 240 ? v : 120;
    } catch {
      return 120;
    }
  });
  const [newKey, setNewKey] = useState(() => {
    try {
      return localStorage.getItem('virgo_default_key') || 'C';
    } catch {
      return 'C';
    }
  });
  const [newScale, setNewScale] = useState(() => {
    try {
      return localStorage.getItem('virgo_default_scale') || 'minor';
    } catch {
      return 'minor';
    }
  });
  const [blankCanvas, setBlankCanvas] = useState(() => {
    try {
      return localStorage.getItem('virgo_default_blank_canvas') === 'on';
    } catch {
      return false;
    }
  });

  // Edit Project Details & Scratch Pad Modal directly from Home
  const [editingProj, setEditingProj] = useState<{
    file_path: string;
    name: string;
    genre: string;
    bpm: number;
    key: string;
    scale: string;
    notes: string;
  } | null>(null);

  // Save as Custom Template Modal
  const [tplSaveModal, setTplSaveModal] = useState<{
    projectPath: string | null;
    name: string;
    genre: string;
    description: string;
  } | null>(null);

  // Confirmation modal before moving a project to Trash
  const [pendingTrashProj, setPendingTrashProj] = useState<SavedProjectItem | null>(null);
  const [trashingBusy, setTrashingBusy] = useState(false);

  // 2-click confirmations for permanent deletes
  const [confirmPermaPath, setConfirmPermaPath] = useState<string | null>(null);
  const [confirmEmptyTrash, setConfirmEmptyTrash] = useState(false);

  const dawImportInputRef = useRef<HTMLInputElement>(null);
  const coverInputRef = useRef<HTMLInputElement>(null);
  const coverTargetPathRef = useRef<string | null>(null);
  const loadedCoversRef = useRef<Set<string>>(new Set());

  const loadCoversForItems = useCallback(
    async (items: Array<{ path: string; cover?: string | null }>) => {
      if (!virgoBridge.isDesktop()) return;
      const toFetch = items.filter((it) => {
        if (!it.cover) return false;
        const key = `${it.path}::${it.cover}`;
        return !loadedCoversRef.current.has(key);
      });
      if (toFetch.length === 0) return;
      for (const it of toFetch) {
        loadedCoversRef.current.add(`${it.path}::${it.cover}`);
      }
      const entries = await Promise.all(
        toFetch.map(async (it) => {
          try {
            const url = await virgoBridge.projectReadCover(it.path, it.cover!);
            return [`${it.path}::${it.cover}`, url] as const;
          } catch {
            loadedCoversRef.current.delete(`${it.path}::${it.cover}`);
            return null;
          }
        })
      );
      const patch: Record<string, string> = {};
      for (const e of entries) {
        if (e) patch[e[0]] = e[1];
      }
      if (Object.keys(patch).length > 0) {
        setCoverCache((prev) => ({ ...prev, ...patch }));
      }
    },
    []
  );

  const refreshAll = useCallback(async () => {
    setLoadingList(true);
    try {
      const [projList, trashRes, tplRes] = await Promise.all([
        listSavedProjects().catch(() => []),
        virgoBridge.isDesktop() ? virgoBridge.projectTrashList().catch(() => ({ items: [] })) : Promise.resolve({ items: [] }),
        virgoBridge.isDesktop() ? virgoBridge.templatesList().catch(() => ({ templates: [] })) : Promise.resolve({ templates: [] }),
      ]);
      const cleanSaved: SavedProjectItem[] = Array.isArray(projList) ? projList : [];
      const cleanTrash: TrashProjectItem[] = Array.isArray(trashRes?.items) ? trashRes.items : [];
      const cleanTpls: CustomTemplateItem[] = Array.isArray(tplRes?.templates) ? tplRes.templates : [];
      setSaved(cleanSaved);
      setTrashItems(cleanTrash);
      setCustomTemplates(cleanTpls);
      void loadCoversForItems([
        ...cleanSaved.map((p) => ({ path: p.file_path, cover: p.cover_art_path })),
        ...cleanTrash.map((t) => ({ path: t.project_data_path, cover: t.cover_art_path })),
      ]);
    } finally {
      setLoadingList(false);
    }
  }, [listSavedProjects, loadCoversForItems]);

  useEffect(() => {
    void refreshAll();
    if (virgoBridge.isDesktop()) {
      void virgoBridge.getAppVersion().then((v) => {
        if (v) setAppVersion(v);
      }).catch(() => {});
    }
    const unsub = virgoBridge.onProjectsUpdated(() => {
      void refreshAll();
    });
    return () => unsub();
  }, [refreshAll]);

  const filteredProjects = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = q
      ? saved.filter(
          (p) =>
            (p.name || '').toLowerCase().includes(q) ||
            (p.genre || '').toLowerCase().includes(q) ||
            (p.notes || '').toLowerCase().includes(q) ||
            (p.key || '').toLowerCase().includes(q)
        )
      : [...saved];
    if (sortBy === 'name') {
      list.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    }
    return list;
  }, [saved, searchQuery, sortBy]);

  const enterStudio = (mode: 'pro' | 'play' | 'vocal' = 'pro') => {
    setUiMode(mode);
    setShowProjectHub(false, mode !== 'vocal');
  };

  const handleCreateSession = async (e?: React.FormEvent) => {
    e?.preventDefault();
    try {
      await createProject(
        newName.trim() || 'Untitled Session',
        newGenre.trim() || 'Custom',
        Math.max(40, Math.min(240, Number(newBpm) || 120)),
        newKey,
        newScale,
        !blankCanvas
      );
      setShowCreateForm(false);
      enterStudio('pro');
    } catch {
      // toast already shown by store
    }
  };

  const handleLaunchBuiltinTemplate = async (tpl: StudioTemplate) => {
    try {
      await createProject(tpl.name, tpl.genre, tpl.bpm, tpl.key, tpl.scale, tpl.withStarterTracks);
      enterStudio('pro');
    } catch {
      // toast already shown by store
    }
  };

  const handleLaunchCustomTemplate = async (tpl: CustomTemplateItem) => {
    try {
      const res = await virgoBridge.templateCreateProject(tpl.id, tpl.name);
      if (res.ok) {
        notify(`Created session from template '${tpl.name}'`, 'ui');
        enterStudio('pro');
      }
    } catch (err: any) {
      notify(`Template launch failed: ${err?.message || err}`, 'error');
    }
  };

  const handleOpenSaved = async (p: SavedProjectItem) => {
    await loadProject(p.file_path);
    enterStudio('pro');
  };

  const handleDuplicate = async (e: React.MouseEvent, p: SavedProjectItem) => {
    e.stopPropagation();
    try {
      const res = await virgoBridge.projectDuplicate(p.file_path);
      notify(`Duplicated session as '${res.name}'`, 'ui');
      await refreshAll();
    } catch (err: any) {
      notify(`Duplicate failed: ${err?.message || err}`, 'error');
    }
  };

  const requestMoveToTrash = (e: React.MouseEvent, p: SavedProjectItem) => {
    e.stopPropagation();
    setPendingTrashProj(p);
  };

  const confirmMoveToTrash = async () => {
    if (!pendingTrashProj) return;
    const target = pendingTrashProj;
    setTrashingBusy(true);
    try {
      await virgoBridge.projectTrash(target.file_path);
      setPendingTrashProj(null);
      notify(`Moved '${target.name}' to Trash (recoverable for 30 days)`, 'ui');
      await refreshAll();
    } catch (err: any) {
      notify(`Could not move to Trash: ${err?.message || err}`, 'error');
    } finally {
      setTrashingBusy(false);
    }
  };

  const handleRestoreFromTrash = async (item: TrashProjectItem) => {
    try {
      await virgoBridge.projectRestore(item.trash_path);
      notify(`Restored '${item.name}' back to Home`, 'ui');
      await refreshAll();
    } catch (err: any) {
      notify(`Restore failed: ${err?.message || err}`, 'error');
    }
  };

  const handleDeletePermanent = async (item: TrashProjectItem) => {
    if (confirmPermaPath !== item.trash_path) {
      setConfirmPermaPath(item.trash_path);
      return;
    }
    try {
      await virgoBridge.projectDeletePermanent(item.trash_path);
      setConfirmPermaPath(null);
      notify(`Permanently deleted '${item.name}'`, 'ui');
      await refreshAll();
    } catch (err: any) {
      notify(`Permanent delete failed: ${err?.message || err}`, 'error');
    }
  };

  const handleEmptyTrash = async () => {
    if (!confirmEmptyTrash) {
      setConfirmEmptyTrash(true);
      return;
    }
    try {
      const res = await virgoBridge.projectEmptyTrash();
      setConfirmEmptyTrash(false);
      notify(`Emptied Trash (${res.deleted} session${res.deleted === 1 ? '' : 's'} removed)`, 'ui');
      await refreshAll();
    } catch (err: any) {
      notify(`Empty Trash failed: ${err?.message || err}`, 'error');
    }
  };

  const triggerCoverPicker = (e: React.MouseEvent, projectPath: string) => {
    e.stopPropagation();
    coverTargetPathRef.current = projectPath;
    coverInputRef.current?.click();
  };

  const handleCoverFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    const targetPath = coverTargetPathRef.current;
    if (!file || !targetPath) return;
    try {
      const res = await virgoBridge.projectSetCoverArt(targetPath, file);
      const dataUrl = await virgoBridge.projectReadCover(targetPath, res.cover_art_path);
      const cacheKey = `${targetPath}::${res.cover_art_path}`;
      loadedCoversRef.current.add(cacheKey);
      setCoverCache((prev) => ({ ...prev, [cacheKey]: dataUrl }));
      notify('Updated session cover art', 'ui');
      await refreshAll();
    } catch (err: any) {
      notify(`Cover art update failed: ${err?.message || err}`, 'error');
    }
  };

  const handleSaveEditedMeta = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingProj) return;
    try {
      await virgoBridge.projectUpdateMeta(editingProj.file_path, {
        name: editingProj.name.trim() || 'Untitled Session',
        genre: editingProj.genre.trim() || 'Custom',
        bpm: Math.max(20, Math.min(300, Number(editingProj.bpm) || 120)),
        key: editingProj.key,
        scale: editingProj.scale,
        notes: editingProj.notes,
      });
      notify(`Saved details & scratch pad for '${editingProj.name}'`, 'ui');
      setEditingProj(null);
      await refreshAll();
    } catch (err: any) {
      notify(`Failed to save project details: ${err?.message || err}`, 'error');
    }
  };

  const handleSaveCustomTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tplSaveModal) return;
    try {
      await virgoBridge.templateSave({
        projectPath: tplSaveModal.projectPath,
        name: tplSaveModal.name.trim() || 'My Template',
        genre: tplSaveModal.genre.trim() || 'Custom',
        description: tplSaveModal.description.trim(),
      });
      notify(`Saved custom template '${tplSaveModal.name}'`, 'ui');
      setTplSaveModal(null);
      await refreshAll();
    } catch (err: any) {
      notify(`Template save failed: ${err?.message || err}`, 'error');
    }
  };

  const handleDeleteCustomTemplate = async (tpl: CustomTemplateItem) => {
    try {
      await virgoBridge.templateDelete(tpl.id);
      notify(`Deleted template '${tpl.name}'`, 'ui');
      await refreshAll();
    } catch (err: any) {
      notify(`Delete template failed: ${err?.message || err}`, 'error');
    }
  };

  const handleImportExternalDaw = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const res = await virgoBridge.importExternalProject(file);
      if (res.ok) {
        notify(
          `Imported ${res.source_format.toUpperCase()}: ${res.imported_tracks} tracks, ${res.imported_clips} clips`,
          'ui'
        );
        enterStudio('pro');
      } else {
        notify(`Import failed: ${res.summary}`, 'error');
      }
    } catch (err: any) {
      notify(`DAW import failed: ${err?.message || err}`, 'error');
    }
  };

  return (
    <div className="flex-1 flex min-h-0 virgo-bg text-[var(--v-text)] overflow-hidden select-none">
      {/* Hidden File Pickers */}
      <input
        ref={dawImportInputRef}
        type="file"
        accept=".als,.flp,.dawproject,.mid,.midi,.virgo"
        onChange={handleImportExternalDaw}
        className="hidden"
      />
      <input
        ref={coverInputRef}
        type="file"
        accept=".png,.jpg,.jpeg,.webp,.gif,image/*"
        onChange={handleCoverFileSelected}
        className="hidden"
      />

      {/* Left Home Navigation Sidebar */}
      <aside className="w-56 shrink-0 virgo-panel border-r border-[var(--v-border)] flex flex-col justify-between p-3">
        <div className="space-y-4">
          {/* Brand Identity + Resume Pill (only highlighted when user already opened a session) */}
          <div className="px-2 pt-1 space-y-2.5">
            <div className="flex items-center gap-2.5">
              <img
                src={`./icons/${iconId}.svg`}
                alt="Virgo Studio"
                className="w-8 h-8 rounded-lg border border-[var(--v-border)] shadow-md"
              />
              <div className="min-w-0">
                <div className="text-xs font-extrabold tracking-wider bg-gradient-to-r from-[var(--v-primary-green)] via-[var(--v-primary-yellow)] to-[var(--v-support-pink)] bg-clip-text text-transparent">
                  VIRGO STUDIO
                </div>
                <div className="text-[10px] font-mono text-[var(--v-muted)]">Home · v{appVersion}</div>
              </div>
            </div>

            {project && hasEnteredSession && (
              <button
                onClick={() => enterStudio('pro')}
                className="w-full py-2 px-2.5 rounded-lg bg-gradient-to-r from-[var(--v-primary-green)]/20 to-[var(--v-primary-yellow)]/15 border border-[var(--v-primary-green)]/55 text-left hover:brightness-110 transition-all group"
                data-vtip-title="Resume Active Session"
                data-vtip-desc={`Jump straight back into '${project.name}' without losing your place.`}
              >
                <div className="flex items-center justify-between text-[10px] font-mono text-[var(--v-primary-green)]">
                  <span>{tr ? 'AKTİF OTURUM' : 'ACTIVE SESSION'}</span>
                  <ArrowRight className="w-3 h-3 group-hover:translate-x-0.5 transition-transform" />
                </div>
                <div className="text-xs font-semibold text-[var(--v-text)] truncate mt-0.5">{project.name}</div>
              </button>
            )}
          </div>

          {/* Primary Nav: Home / Templates / Trash */}
          <nav className="space-y-1">
            <button
              onClick={() => setHubTab('home')}
              className={`w-full px-3 py-2 rounded-lg text-xs font-semibold flex items-center justify-between transition-colors ${
                hubTab === 'home'
                  ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] border border-[var(--v-primary-green)]/45'
                  : 'text-[var(--v-muted)] hover:text-[var(--v-text)] hover:bg-[var(--v-surface)] border border-transparent'
              }`}
              data-vtip-title="Home"
              data-vtip-desc="Browse all your saved sessions, cover art, scratch pad notes, and quick actions."
            >
              <span className="flex items-center gap-2.5">
                <Home className="w-4 h-4" />
                <span>{tr ? 'Ana Sayfa' : 'Home'}</span>
              </span>
              <span className="text-[10px] font-mono opacity-75">{saved.length}</span>
            </button>

            <button
              onClick={() => setHubTab('templates')}
              className={`w-full px-3 py-2 rounded-lg text-xs font-semibold flex items-center justify-between transition-colors ${
                hubTab === 'templates'
                  ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] border border-[var(--v-primary-green)]/45'
                  : 'text-[var(--v-muted)] hover:text-[var(--v-text)] hover:bg-[var(--v-surface)] border border-transparent'
              }`}
              data-vtip-title="Templates"
              data-vtip-desc="Start from built-in genre starters or your own saved custom session templates."
            >
              <span className="flex items-center gap-2.5">
                <Sparkles className="w-4 h-4" />
                <span>{tr ? 'Şablonlar' : 'Templates'}</span>
              </span>
              {customTemplates.length > 0 && (
                <span className="text-[10px] font-mono text-[var(--v-primary-green)]">+{customTemplates.length}</span>
              )}
            </button>

            <button
              onClick={() => {
                setConfirmPermaPath(null);
                setConfirmEmptyTrash(false);
                setHubTab('trash');
              }}
              className={`w-full px-3 py-2 rounded-lg text-xs font-semibold flex items-center justify-between transition-colors ${
                hubTab === 'trash'
                  ? 'bg-rose-500/15 text-rose-200 border border-rose-400/50'
                  : 'text-[var(--v-muted)] hover:text-[var(--v-text)] hover:bg-[var(--v-surface)] border border-transparent'
              }`}
              data-vtip-title="Trash (30-Day Recovery)"
              data-vtip-desc="Restore deleted sessions within 30 days or permanently delete them anytime."
            >
              <span className="flex items-center gap-2.5">
                <Trash2 className="w-4 h-4" />
                <span>{tr ? 'Çöp Kutusu' : 'Trash'}</span>
              </span>
              {trashItems.length > 0 && (
                <span className="px-1.5 py-0 rounded-full bg-rose-500/25 text-rose-200 text-[9.5px] font-mono">
                  {trashItems.length}
                </span>
              )}
            </button>
          </nav>

          {/* Studio Workspaces */}
          <div className="pt-2 border-t border-[var(--v-border-soft)] space-y-1">
            <div className="px-3 pb-1 text-[9.5px] font-mono uppercase tracking-wider text-[var(--v-muted)]">
              {tr ? 'Stüdyo Araçları' : 'Studio Workspaces'}
            </div>
            <button
              onClick={() => enterStudio('pro')}
              className="w-full px-3 py-1.5 rounded-lg text-xs text-[var(--v-muted)] hover:text-[var(--v-text)] hover:bg-[var(--v-surface)] flex items-center gap-2.5 transition-colors"
              data-vtip-title="Pro Studio"
              data-vtip-desc="Open the full multi-track timeline, Piano Roll, Mixer & modular docks."
            >
              <Sliders className="w-3.5 h-3.5 text-[var(--v-primary-green)]" />
              <span>{tr ? 'Pro Stüdyo' : 'Pro Studio'}</span>
            </button>
            <button
              onClick={() => enterStudio('play')}
              className="w-full px-3 py-1.5 rounded-lg text-xs text-[var(--v-muted)] hover:text-[var(--v-text)] hover:bg-[var(--v-surface)] flex items-center gap-2.5 transition-colors"
              data-vtip-title="Play Mode"
              data-vtip-desc="Jam immediately with smart chord pads, live keyboard & 16-step beat maker."
            >
              <Gamepad2 className="w-3.5 h-3.5 text-[var(--v-primary-yellow)]" />
              <span>{tr ? 'Çalma Modu' : 'Play Mode'}</span>
            </button>
            <button
              type="button"
              onClick={() => enterStudio('vocal')}
              className="w-full px-3 py-1.5 rounded-lg text-xs text-pink-200 hover:bg-pink-500/15 flex items-center gap-2.5 transition-colors"
              data-vtip-title="Vocal Studio Mode"
              data-vtip-desc="Open Virgo's built-in Vocal Studio mode — compose singing notes, audition harmonies, send to any session, or save to your Sound Library."
            >
              <Mic className="w-3.5 h-3.5 text-[var(--v-support-pink)]" />
              <span>{tr ? 'Vokal Stüdyo' : 'Vocal Studio'}</span>
            </button>
            <button
              type="button"
              onClick={() => dawImportInputRef.current?.click()}
              className="w-full px-3 py-1.5 rounded-lg text-xs text-[var(--v-muted)] hover:text-[var(--v-text)] hover:bg-[var(--v-surface)] flex items-center gap-2.5 transition-colors"
              data-vtip-title="Import External Project File"
              data-vtip-desc="Import .als, .flp, .dawproject, or .mid project files directly into a Virgo session."
            >
              <FileInput className="w-3.5 h-3.5 text-sky-400" />
              <span>{tr ? 'DAW İçe Aktar' : 'Import DAW File'}</span>
            </button>
          </div>
        </div>

        {/* Bottom Utility Links */}
        <div className="space-y-1.5 pt-3 border-t border-[var(--v-border-soft)]">
          <button
            type="button"
            onClick={() => setShowGuideModal(true)}
            className="w-full px-3 py-1.5 rounded-lg text-xs text-[var(--v-muted)] hover:text-[var(--v-text)] hover:bg-[var(--v-surface)] flex items-center gap-2.5 transition-colors"
            data-vtip-title="Guidebook"
            data-vtip-key="F1"
            data-vtip-desc="Read quick guides for workflows, shortcuts, vocal synthesis & plugin hosting."
          >
            <BookOpen className="w-3.5 h-3.5 text-sky-300" />
            <span>{tr ? 'Rehber (F1)' : 'Guidebook'}</span>
          </button>
          <button
            type="button"
            onClick={() => setShowSettingsModal(true)}
            className="w-full px-3 py-1.5 rounded-lg text-xs text-[var(--v-muted)] hover:text-[var(--v-text)] hover:bg-[var(--v-surface)] flex items-center gap-2.5 transition-colors"
            data-vtip-title="Settings"
            data-vtip-key="Ctrl+,"
            data-vtip-desc="Configure WASAPI audio devices, startup Home preference, themes, keybinds & diagnostics."
          >
            <Settings className="w-3.5 h-3.5" />
            <span>{tr ? 'Ayarlar' : 'Settings'}</span>
          </button>
        </div>
      </aside>

      {/* Main Scrollable Home Content */}
      <main className="flex-1 overflow-y-auto px-7 py-6 space-y-6">
        {hubTab === 'home' && (
          <>
            {/* Hero "+ Create new project" Banner */}
            <div className="space-y-3">
              <div
                onClick={() => setShowCreateForm((v) => !v)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setShowCreateForm((v) => !v);
                  }
                }}
                className="relative overflow-hidden rounded-2xl p-6 sm:p-7 cursor-pointer transition-all hover:brightness-105 active:scale-[0.997] border border-[var(--v-primary-green)]/55 shadow-[0_14px_38px_-14px_rgba(74,222,128,0.45)] group"
                style={{
                  background:
                    'linear-gradient(115deg, #22c55e 0%, #34d399 28%, #38bdf8 66%, #a855f7 100%)',
                }}
                data-vtip-title="Create New Session"
                data-vtip-desc="Set your song title, BPM, musical key, and starter instruments, then launch straight into Pro Studio."
              >
                <div className="absolute inset-0 bg-[radial-gradient(circle_at_85%_20%,rgba(255,255,255,0.28),transparent_55%)] pointer-events-none" />
                <div className="relative flex flex-col sm:flex-row items-center justify-center gap-3 text-[#061214]">
                  <span className="w-10 h-10 rounded-xl bg-[#061214] text-emerald-300 flex items-center justify-center shadow-lg group-hover:scale-105 transition-transform">
                    <Plus className="w-5 h-5 stroke-[2.75]" />
                  </span>
                  <div className="text-center sm:text-left">
                    <div className="text-xl sm:text-2xl font-extrabold tracking-tight">
                      {tr ? 'Yeni Proje Oluştur' : 'Create new project'}
                    </div>
                    <div className="text-xs font-medium text-[#061214]/80">
                      {tr
                        ? 'BPM, ton ve başlangıç kanallarını seçip hemen müzik üretmeye başla'
                        : 'Configure BPM, musical key, and starter instruments — or jump into a blank canvas'}
                    </div>
                  </div>
                </div>
              </div>

              {showCreateForm && (
                <form
                  onSubmit={handleCreateSession}
                  className="virgo-panel border border-[var(--v-primary-green)]/50 rounded-2xl p-4 shadow-xl space-y-3 virgo-modal-enter"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-[var(--v-primary-green)] flex items-center gap-1.5">
                      <Music2 className="w-4 h-4" /> {tr ? 'Yeni Oturum Ayarları' : 'New Session Setup'}
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowCreateForm(false)}
                      className="text-[var(--v-muted)] hover:text-[var(--v-text)]"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 text-xs">
                    <div className="sm:col-span-4">
                      <label className="block text-[10px] text-[var(--v-muted)] mb-1">
                        {tr ? 'Proje Adı' : 'Project Name'}
                      </label>
                      <input
                        autoFocus
                        value={newName}
                        onChange={(e) => setNewName(e.target.value)}
                        className="studio-input w-full"
                        placeholder="Midnight Constellation..."
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <label className="block text-[10px] text-[var(--v-muted)] mb-1">
                        {tr ? 'Tür / Stil' : 'Genre / Vibe'}
                      </label>
                      <input
                        value={newGenre}
                        onChange={(e) => setNewGenre(e.target.value)}
                        className="studio-input w-full"
                        placeholder="Lo-Fi, Pop, Synthwave..."
                      />
                    </div>
                    <div className="sm:col-span-1">
                      <label className="block text-[10px] text-[var(--v-muted)] mb-1">BPM</label>
                      <input
                        type="number"
                        min={40}
                        max={240}
                        value={newBpm}
                        onChange={(e) => setNewBpm(Number(e.target.value))}
                        className="studio-input w-full font-mono text-center"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-[10px] text-[var(--v-muted)] mb-1">{tr ? 'Ton' : 'Key'}</label>
                      <select value={newKey} onChange={(e) => setNewKey(e.target.value)} className="studio-input w-full">
                        {NOTE_NAMES.map((k) => (
                          <option key={k} value={k}>
                            {k}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-[10px] text-[var(--v-muted)] mb-1">{tr ? 'Gam' : 'Scale'}</label>
                      <select value={newScale} onChange={(e) => setNewScale(e.target.value)} className="studio-input w-full">
                        {Object.entries(SCALE_LABELS).map(([k, lbl]) => (
                          <option key={k} value={k}>
                            {lbl}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <label className="flex items-center gap-2 text-xs text-[var(--v-muted)] cursor-pointer">
                      <input type="checkbox" checked={blankCanvas} onChange={(e) => setBlankCanvas(e.target.checked)} />
                      <span>
                        {tr ? 'Boş tuval olarak başlat (hazır kanallar ekleme)' : 'Start with blank canvas (no starter tracks)'}
                      </span>
                    </label>
                    <button
                      type="submit"
                      className="px-4 py-2 rounded-lg font-bold text-xs bg-gradient-to-r from-[var(--v-primary-green)] to-[var(--v-primary-yellow)] text-black hover:brightness-110 inline-flex items-center gap-1.5 shadow-md"
                    >
                      <Plus className="w-4 h-4" /> {tr ? 'Oluştur ve Stüdyoyu Aç' : 'Create & Open Studio'}
                    </button>
                  </div>
                </form>
              )}
            </div>

            {/* Quick Studio Launchpad Cards */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <button
                onClick={() => enterStudio('pro')}
                className="p-3.5 rounded-xl virgo-panel border border-[var(--v-border)] hover:border-[var(--v-primary-green)]/65 text-left transition-all group hover:-translate-y-0.5"
                data-vtip-title="Open Pro Studio"
                data-vtip-desc="Enter the full multi-track arrangement, Piano Roll, Preset Library & Console Mixer."
              >
                <div className="flex items-center justify-between mb-2">
                  <span className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-400/35 flex items-center justify-center">
                    <Sliders className="w-4 h-4 text-[var(--v-primary-green)]" />
                  </span>
                  <span className="text-[9.5px] font-mono px-1.5 py-0.5 rounded bg-[var(--v-surface)] text-[var(--v-primary-green)]">
                    {project ? `${project.tracks.length} tracks` : 'DAW'}
                  </span>
                </div>
                <div className="text-xs font-bold text-[var(--v-text)] group-hover:text-[var(--v-primary-yellow)] transition-colors truncate">
                  {project && hasEnteredSession ? project.name : tr ? 'Pro Stüdyoyu Aç' : 'Open Pro Studio'}
                </div>
                <div className="text-[10.5px] text-[var(--v-muted)] mt-0.5 truncate">
                  {project && hasEnteredSession
                    ? `${Math.round(project.transport.bpm)} BPM · ${project.transport.key} ${project.transport.scale}`
                    : 'Multi-track timeline, Piano Roll & Mixer'}
                </div>
              </button>

              <button
                onClick={() => enterStudio('play')}
                className="p-3.5 rounded-xl virgo-panel border border-[var(--v-border)] hover:border-[var(--v-primary-yellow)]/65 text-left transition-all group hover:-translate-y-0.5"
                data-vtip-title="Play Mode"
                data-vtip-desc="Sketch beats and chord progressions instantly without complex menus."
              >
                <div className="flex items-center justify-between mb-2">
                  <span className="w-8 h-8 rounded-lg bg-amber-500/15 border border-amber-400/35 flex items-center justify-center">
                    <Gamepad2 className="w-4 h-4 text-[var(--v-primary-yellow)]" />
                  </span>
                  <span className="text-[9.5px] font-mono px-1.5 py-0.5 rounded bg-[var(--v-surface)] text-[var(--v-primary-yellow)]">
                    Groovebox
                  </span>
                </div>
                <div className="text-xs font-bold text-[var(--v-text)]">{tr ? 'Çalma Modu' : 'Play Mode'}</div>
                <div className="text-[10.5px] text-[var(--v-muted)] mt-0.5 truncate">
                  Smart chord pads, keys & 16-step beats
                </div>
              </button>

              <button
                type="button"
                onClick={() => enterStudio('vocal')}
                className="p-3.5 rounded-xl virgo-panel border border-[var(--v-border)] hover:border-[var(--v-support-pink)]/65 text-left transition-all group hover:-translate-y-0.5"
                data-vtip-title="Vocal Studio Mode"
                data-vtip-desc="Switch to Virgo's built-in Vocal Studio mode — compose singing notes, audition harmonies, send vocals to any session, or save directly to your Sound Library."
              >
                <div className="flex items-center justify-between mb-2">
                  <span className="w-8 h-8 rounded-lg bg-pink-500/15 border border-pink-400/35 flex items-center justify-center">
                    <Mic className="w-4 h-4 text-[var(--v-support-pink)]" />
                  </span>
                  <span className="text-[9.5px] font-mono px-1.5 py-0.5 rounded bg-pink-500/15 text-pink-300">
                    Vocal Synth
                  </span>
                </div>
                <div className="text-xs font-bold text-[var(--v-text)]">{tr ? 'Vokal Stüdyosu' : 'Vocal Studio'}</div>
                <div className="text-[10.5px] text-[var(--v-muted)] mt-0.5 truncate">
                  Built-in vocal synth, syllable canvas &amp; harmonies
                </div>
              </button>

              <button
                type="button"
                onClick={() => dawImportInputRef.current?.click()}
                className="p-3.5 rounded-xl virgo-panel border border-[var(--v-border)] hover:border-sky-400/65 text-left transition-all group hover:-translate-y-0.5"
                data-vtip-title="Import External Project"
                data-vtip-desc="Convert .als, .flp, .dawproject, or .mid files into a Virgo session."
              >
                <div className="flex items-center justify-between mb-2">
                  <span className="w-8 h-8 rounded-lg bg-sky-500/15 border border-sky-400/35 flex items-center justify-center">
                    <FileInput className="w-4 h-4 text-sky-400" />
                  </span>
                  <span className="text-[9.5px] font-mono px-1.5 py-0.5 rounded bg-[var(--v-surface)] text-sky-300">
                    ALS · FLP
                  </span>
                </div>
                <div className="text-xs font-bold text-[var(--v-text)]">
                  {tr ? 'DAW Projesi Aktar' : 'Import DAW Project'}
                </div>
                <div className="text-[10.5px] text-[var(--v-muted)] mt-0.5 truncate">
                  Import .als, .flp, .dawproject &amp; .mid
                </div>
              </button>
            </div>

            {/* Saved Projects Gallery */}
            <section className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-bold text-[var(--v-text)]">{tr ? 'Projeler' : 'Projects'}</h2>
                  <span className="px-2 py-0.5 rounded-full bg-[var(--v-surface)] border border-[var(--v-border)] text-[10px] font-mono text-[var(--v-muted)]">
                    {filteredProjects.length}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-[var(--v-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder={tr ? 'Proje veya not ara...' : 'Search projects or notes...'}
                      className="studio-input pl-8 pr-3 py-1 text-xs w-48 sm:w-60"
                    />
                  </div>
                  <select
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as 'recent' | 'name')}
                    className="studio-input py-1 px-2 text-xs"
                    data-vtip-title="Sort Projects"
                    data-vtip-desc="Order your saved sessions by most recent or alphabetically."
                  >
                    <option value="recent">{tr ? 'Son Güncellenen' : 'Recent'}</option>
                    <option value="name">{tr ? 'Ada Göre (A–Z)' : 'Name (A–Z)'}</option>
                  </select>
                  <div className="flex items-center rounded-md border border-[var(--v-border)] bg-[var(--v-surface)] p-0.5">
                    <button
                      onClick={() => setViewMode('grid')}
                      className={`p-1 rounded ${
                        viewMode === 'grid'
                          ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)]'
                          : 'text-[var(--v-muted)] hover:text-[var(--v-text)]'
                      }`}
                      data-vtip-title="Grid View"
                      data-vtip-desc="Show projects with cover art & scratch pad cards."
                    >
                      <LayoutGrid className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => setViewMode('list')}
                      className={`p-1 rounded ${
                        viewMode === 'list'
                          ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)]'
                          : 'text-[var(--v-muted)] hover:text-[var(--v-text)]'
                      }`}
                      data-vtip-title="List View"
                      data-vtip-desc="Show projects as a compact sortable list."
                    >
                      <List className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <button
                    onClick={() => void refreshAll()}
                    className="studio-btn py-1 px-2"
                    data-vtip-title="Refresh Projects"
                    data-vtip-desc="Rescan the projects folder for newly saved sessions."
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loadingList ? 'animate-spin' : ''}`} />
                  </button>
                  {virgoBridge.isDesktop() && (
                    <button
                      onClick={() => void virgoBridge.openExportsFolder()}
                      className="studio-btn py-1 px-2.5 text-[11px]"
                      data-vtip-title="Open Studio Folder"
                      data-vtip-desc="Reveal your Virgo Studio workspace folder in Windows Explorer."
                    >
                      <FolderOpen className="w-3.5 h-3.5 text-[var(--v-primary-yellow)]" />
                      <span className="hidden sm:inline">{tr ? 'Klasör' : 'Folder'}</span>
                    </button>
                  )}
                </div>
              </div>

              {filteredProjects.length === 0 ? (
                <div className="virgo-panel border border-dashed border-[var(--v-border)] rounded-2xl py-12 px-6 text-center space-y-3">
                  <div className="w-12 h-12 rounded-2xl bg-[var(--v-surface)] border border-[var(--v-border)] mx-auto flex items-center justify-center">
                    <Music2 className="w-6 h-6 text-[var(--v-muted)]" />
                  </div>
                  <div className="text-sm font-semibold text-[var(--v-text)]">
                    {searchQuery
                      ? tr
                        ? 'Aramanızla eşleşen proje bulunamadı'
                        : 'No projects match your search'
                      : tr
                      ? 'Henüz kayıtlı proje yok'
                      : 'No saved sessions yet'}
                  </div>
                  <p className="text-xs text-[var(--v-muted)] max-w-md mx-auto">
                    {tr
                      ? 'Yukarıdaki Yeni Proje Oluştur butonuna tıklayın veya Şablonlar sekmesinden bir başlangıç projesi seçin.'
                      : 'Click "Create new project" above, hit Ctrl+S inside any session to save it here, or pick a template.'}
                  </p>
                  <div className="flex items-center justify-center gap-2 pt-1">
                    <button onClick={() => setShowCreateForm(true)} className="studio-btn-primary text-xs">
                      <Plus className="w-3.5 h-3.5" /> {tr ? 'Yeni Proje' : 'New Project'}
                    </button>
                    <button onClick={() => setHubTab('templates')} className="studio-btn text-xs">
                      <Wand2 className="w-3.5 h-3.5" /> {tr ? 'Şablonları Gör' : 'Browse Templates'}
                    </button>
                  </div>
                </div>
              ) : viewMode === 'grid' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3.5">
                  {filteredProjects.map((p) => {
                    const isActive = Boolean(hasEnteredSession && project && project.id && p.id && project.id === p.id);
                    const coverUrl = p.cover_art_path ? coverCache[`${p.file_path}::${p.cover_art_path}`] : undefined;
                    const noteText = (p.notes || '').trim();
                    return (
                      <div
                        key={p.file_path}
                        onClick={() => void handleOpenSaved(p)}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void handleOpenSaved(p);
                        }}
                        className={`group text-left rounded-xl virgo-panel border transition-all hover:-translate-y-0.5 hover:shadow-xl overflow-hidden flex flex-col justify-between cursor-pointer ${
                          isActive
                            ? 'border-[var(--v-primary-green)] shadow-[0_0_0_1px_rgba(74,222,128,0.4)]'
                            : 'border-[var(--v-border)] hover:border-[var(--v-primary-yellow)]/65'
                        }`}
                      >
                        <div>
                          <div className="relative">
                            <ProjectCoverArt
                              seed={`${p.name}_${p.genre || ''}`}
                              coverUrl={coverUrl}
                              bpm={p.bpm}
                              keyLabel={p.key ? `${p.key} ${p.scale || ''}`.trim() : undefined}
                              badgeText={isActive ? 'Active' : undefined}
                            />
                            {/* Hover Cover Art Quick Upload Button */}
                            <button
                              type="button"
                              onMouseDown={(e) => e.stopPropagation()}
                              onClick={(e) => triggerCoverPicker(e, p.file_path)}
                              className="absolute bottom-2 right-2 z-20 p-1.5 rounded-lg bg-black/70 hover:bg-black/90 border border-white/15 text-slate-200 hover:text-[var(--v-primary-yellow)] opacity-0 group-hover:opacity-100 transition-opacity"
                              data-vtip-title="Set Cover Art"
                              data-vtip-desc="Choose a PNG, JPG, or WebP cover image for this session."
                            >
                              <ImagePlus className="w-3.5 h-3.5" />
                            </button>
                          </div>

                          <div className="p-2.5 space-y-1.5">
                            <div className="text-xs font-bold text-[var(--v-text)] truncate group-hover:text-[var(--v-primary-yellow)] transition-colors">
                              {p.name}
                            </div>
                            <div className="flex items-center justify-between text-[10px] font-mono text-[var(--v-muted)]">
                              <span className="truncate">{p.genre || 'Custom'}</span>
                              <span className="shrink-0 opacity-85">
                                {p.tracks_count !== undefined ? `${p.tracks_count} trk` : ''}{' '}
                                {p.bpm ? `· ${Math.round(p.bpm)}` : ''}
                              </span>
                            </div>

                            {/* Scratch Pad Note Preview directly visible on Home! */}
                            {noteText ? (
                              <div
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setEditingProj({
                                    file_path: p.file_path,
                                    name: p.name,
                                    genre: p.genre || 'Custom',
                                    bpm: Math.round(p.bpm || 120),
                                    key: p.key || 'C',
                                    scale: p.scale || 'minor',
                                    notes: p.notes || '',
                                  });
                                }}
                                className="mt-1 p-1.5 rounded-md bg-[var(--v-surface)] border border-[var(--v-border-soft)] hover:border-amber-400/45 text-[10px] text-slate-300 flex items-start gap-1.5 transition-colors"
                                data-vtip-title="Session Scratch Pad"
                                data-vtip-desc="Click to read or edit this session's lyrics and mix notes."
                              >
                                <StickyNote className="w-3 h-3 text-amber-300 shrink-0 mt-0.5" />
                                <span className="line-clamp-2 leading-snug">{noteText}</span>
                              </div>
                            ) : null}
                          </div>
                        </div>

                        {/* Quick Session Actions Footer */}
                        <div
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={(e) => e.stopPropagation()}
                          className="px-2 py-1.5 border-t border-[var(--v-border-soft)] bg-[var(--v-surface)]/40 flex items-center justify-between gap-1"
                        >
                          <div className="flex items-center gap-0.5">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setEditingProj({
                                  file_path: p.file_path,
                                  name: p.name,
                                  genre: p.genre || 'Custom',
                                  bpm: Math.round(p.bpm || 120),
                                  key: p.key || 'C',
                                  scale: p.scale || 'minor',
                                  notes: p.notes || '',
                                });
                              }}
                              className="p-1 rounded text-[var(--v-muted)] hover:text-sky-300 hover:bg-white/5 transition-colors"
                              data-vtip-title="Edit Details & Scratch Pad"
                              data-vtip-desc="Rename, change BPM/key/genre, or write scratch pad notes right from Home."
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={(e) => void handleDuplicate(e, p)}
                              className="p-1 rounded text-[var(--v-muted)] hover:text-emerald-300 hover:bg-white/5 transition-colors"
                              data-vtip-title="Duplicate Session"
                              data-vtip-desc="Make a full independent copy of this session with its own ID."
                            >
                              <Copy className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setTplSaveModal({
                                  projectPath: p.file_path,
                                  name: `${p.name} Template`,
                                  genre: p.genre || 'Custom',
                                  description: p.notes || '',
                                });
                              }}
                              className="p-1 rounded text-[var(--v-muted)] hover:text-purple-300 hover:bg-white/5 transition-colors"
                              data-vtip-title="Save as Custom Template"
                              data-vtip-desc="Turn this session into a reusable template under the Templates tab."
                            >
                              <BookmarkPlus className="w-3.5 h-3.5" />
                            </button>
                          </div>
                          <button
                            type="button"
                            onClick={(e) => requestMoveToTrash(e, p)}
                            className="p-1 rounded text-[var(--v-muted)] hover:text-rose-400 hover:bg-rose-500/15 transition-colors"
                            data-vtip-title="Move to Trash"
                            data-vtip-desc="Move this session to Trash (recoverable for 30 days)."
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="virgo-panel border border-[var(--v-border)] rounded-xl divide-y divide-[var(--v-border-soft)] overflow-hidden">
                  {filteredProjects.map((p) => {
                    const isActive = Boolean(hasEnteredSession && project && project.id && p.id && project.id === p.id);
                    const coverUrl = p.cover_art_path ? coverCache[`${p.file_path}::${p.cover_art_path}`] : undefined;
                    return (
                      <div
                        key={p.file_path}
                        onClick={() => void handleOpenSaved(p)}
                        className="w-full px-4 py-2.5 text-left hover:bg-[var(--v-surface)] flex items-center justify-between gap-3 transition-colors group cursor-pointer"
                      >
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          {coverUrl ? (
                            <img src={coverUrl} alt="" className="w-10 h-10 rounded-lg object-cover border border-[var(--v-border)] shrink-0" />
                          ) : (
                            <span className="w-10 h-10 rounded-lg bg-[var(--v-elevated)] border border-[var(--v-border)] flex items-center justify-center shrink-0">
                              <Music2 className="w-4 h-4 text-[var(--v-primary-green)]" />
                            </span>
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-semibold text-[var(--v-text)] truncate flex items-center gap-2">
                              <span>{p.name}</span>
                              {isActive && (
                                <span className="px-1.5 py-0 rounded bg-[var(--v-primary-green)]/20 text-[var(--v-primary-green)] text-[9px] font-mono">
                                  Active
                                </span>
                              )}
                            </div>
                            <div className="text-[10px] font-mono text-[var(--v-muted)] truncate">
                              {p.genre || 'Custom'} · {p.bpm ? `${Math.round(p.bpm)} BPM` : '—'} ·{' '}
                              {p.key ? `${p.key} ${p.scale || ''}` : 'C minor'}
                              {p.notes?.trim() ? ` · 📝 ${p.notes.trim().slice(0, 60)}` : ''}
                            </div>
                          </div>
                        </div>
                        <div
                          className="flex items-center gap-1 shrink-0"
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            onClick={(e) => triggerCoverPicker(e, p.file_path)}
                            className="p-1.5 rounded text-[var(--v-muted)] hover:text-[var(--v-primary-yellow)] hover:bg-white/5"
                            data-vtip-title="Set Cover Art"
                          >
                            <ImagePlus className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setEditingProj({
                                file_path: p.file_path,
                                name: p.name,
                                genre: p.genre || 'Custom',
                                bpm: Math.round(p.bpm || 120),
                                key: p.key || 'C',
                                scale: p.scale || 'minor',
                                notes: p.notes || '',
                              })
                            }
                            className="p-1.5 rounded text-[var(--v-muted)] hover:text-sky-300 hover:bg-white/5"
                            data-vtip-title="Edit Details & Notes"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => void handleDuplicate(e, p)}
                            className="p-1.5 rounded text-[var(--v-muted)] hover:text-emerald-300 hover:bg-white/5"
                            data-vtip-title="Duplicate Session"
                          >
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => requestMoveToTrash(e, p)}
                            className="p-1.5 rounded text-[var(--v-muted)] hover:text-rose-400 hover:bg-rose-500/15"
                            data-vtip-title="Move to Trash"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </>
        )}

        {/* TEMPLATES TAB (Custom User Templates + Built-In Starters) */}
        {hubTab === 'templates' && (
          <section className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-[var(--v-text)]">
                  {tr ? 'Stüdyo Şablonları' : 'Studio Templates'}
                </h2>
                <p className="text-xs text-[var(--v-muted)] mt-0.5">
                  {tr
                    ? 'Kendi özel şablonlarını oluştur veya hazır başlangıç şablonlarından birini seç.'
                    : 'Create reusable custom templates from any session or launch from a built-in genre starter.'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() =>
                    setTplSaveModal({
                      projectPath: saved[0]?.file_path || null,
                      name: project ? `${project.name} Template` : 'My Custom Template',
                      genre: project?.genre || 'Custom',
                      description: project?.notes || '',
                    })
                  }
                  className="studio-btn-primary text-xs"
                  data-vtip-title="Create Custom Template"
                  data-vtip-desc="Save any session (with all its tracks, instruments, FX & clips) as a reusable template."
                >
                  <BookmarkPlus className="w-3.5 h-3.5" /> {tr ? 'Özel Şablon Oluştur' : 'Create Custom Template'}
                </button>
                <button onClick={() => setHubTab('home')} className="studio-btn text-xs">
                  {tr ? 'Ana Sayfaya Dön' : 'Back to Home'}
                </button>
              </div>
            </div>

            {/* Custom User Templates */}
            <div className="space-y-2.5">
              <div className="flex items-center gap-2">
                <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--v-primary-green)]">
                  {tr ? 'Özel Şablonlarım' : 'My Custom Templates'}
                </h3>
                <span className="text-[10px] font-mono text-[var(--v-muted)]">({customTemplates.length})</span>
              </div>
              {customTemplates.length === 0 ? (
                <div className="virgo-panel border border-dashed border-[var(--v-border)] rounded-xl p-5 text-xs text-[var(--v-muted)] flex items-center justify-between gap-3">
                  <span>
                    No custom templates saved yet. Click <strong className="text-[var(--v-text)]">Create Custom Template</strong> or hit the bookmark icon on any project card on Home.
                  </span>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {customTemplates.map((tpl) => (
                    <div
                      key={tpl.id}
                      className="virgo-panel border border-[var(--v-primary-green)]/40 hover:border-[var(--v-primary-green)] rounded-2xl overflow-hidden flex flex-col justify-between transition-all hover:-translate-y-0.5 hover:shadow-xl"
                    >
                      <div>
                        <div
                          className="h-24 p-4 flex flex-col justify-between"
                          style={{
                            background:
                              'linear-gradient(125deg, rgba(74,222,128,0.28) 0%, rgba(56,189,248,0.22) 60%, rgba(10,12,20,0.92) 100%)',
                          }}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="px-2 py-0.5 rounded-md text-[10px] font-mono font-bold bg-[var(--v-primary-green)] text-black">
                              {tpl.genre || 'Custom'}
                            </span>
                            <span className="text-[10px] font-mono text-white/90 bg-black/50 px-2 py-0.5 rounded-md">
                              {Math.round(tpl.bpm)} BPM · {tpl.key} {tpl.scale} · {tpl.tracks_count} trk
                            </span>
                          </div>
                          <div className="text-sm font-bold text-white truncate">{tpl.name}</div>
                        </div>
                        <p className="p-4 text-xs text-[var(--v-muted)] leading-relaxed">{tpl.description}</p>
                      </div>
                      <div className="px-4 pb-4 flex items-center gap-2">
                        <button
                          onClick={() => void handleLaunchCustomTemplate(tpl)}
                          className="flex-1 py-2 rounded-lg text-xs font-bold bg-[var(--v-surface)] hover:bg-[var(--v-elevated)] border border-[var(--v-border)] hover:border-[var(--v-primary-green)] text-[var(--v-text)] flex items-center justify-center gap-1.5 transition-all"
                        >
                          <Plus className="w-3.5 h-3.5 text-[var(--v-primary-green)]" /> Use Template
                        </button>
                        <button
                          onClick={() => void handleDeleteCustomTemplate(tpl)}
                          className="p-2 rounded-lg border border-[var(--v-border)] text-[var(--v-muted)] hover:text-rose-400 hover:border-rose-400/50 transition-colors"
                          data-vtip-title="Delete Custom Template"
                          data-vtip-desc="Remove this custom template permanently."
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Built-In Starter Templates */}
            <div className="space-y-2.5">
              <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--v-primary-yellow)]">
                {tr ? 'Hazır Başlangıç Şablonları' : 'Built-In Starter Templates'}
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {STUDIO_TEMPLATES.map((tpl) => (
                  <div
                    key={tpl.id}
                    className="virgo-panel border border-[var(--v-border)] hover:border-[var(--v-primary-green)]/60 rounded-2xl overflow-hidden flex flex-col justify-between transition-all hover:-translate-y-0.5 hover:shadow-xl"
                  >
                    <div>
                      <div
                        className="h-24 p-4 flex flex-col justify-between"
                        style={{
                          background: `linear-gradient(125deg, ${tpl.accent}38 0%, ${tpl.secondary}26 60%, rgba(10,12,20,0.92) 100%)`,
                        }}
                      >
                        <div className="flex items-center justify-between">
                          <span
                            className="px-2 py-0.5 rounded-md text-[10px] font-mono font-bold text-black"
                            style={{ backgroundColor: tpl.accent }}
                          >
                            {tpl.genre}
                          </span>
                          <span className="text-[10px] font-mono text-white/90 bg-black/50 px-2 py-0.5 rounded-md">
                            {tpl.bpm} BPM · {tpl.key} {tpl.scale}
                          </span>
                        </div>
                        <div className="text-sm font-bold text-white">{tpl.name}</div>
                      </div>
                      <p className="p-4 text-xs text-[var(--v-muted)] leading-relaxed">{tpl.description}</p>
                    </div>
                    <div className="px-4 pb-4">
                      <button
                        onClick={() => void handleLaunchBuiltinTemplate(tpl)}
                        className="w-full py-2 rounded-lg text-xs font-bold bg-[var(--v-surface)] hover:bg-[var(--v-elevated)] border border-[var(--v-border)] hover:border-[var(--v-primary-green)] text-[var(--v-text)] flex items-center justify-center gap-1.5 transition-all"
                      >
                        <Plus className="w-3.5 h-3.5 text-[var(--v-primary-green)]" />
                        {tr ? 'Bu Şablonla Başla' : 'Use Template'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </section>
        )}

        {/* TRASH TAB (30-Day Auto-Delete + Restore + Perma Delete) */}
        {hubTab === 'trash' && (
          <section className="space-y-4">
            <div className="virgo-panel border border-rose-500/35 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <span className="w-10 h-10 rounded-xl bg-rose-500/15 border border-rose-400/40 flex items-center justify-center shrink-0">
                  <Trash2 className="w-5 h-5 text-rose-300" />
                </span>
                <div>
                  <h2 className="text-sm font-bold text-[var(--v-text)]">{tr ? 'Çöp Kutusu' : 'Trash'}</h2>
                  <p className="text-xs text-[var(--v-muted)]">
                    {tr
                      ? 'Silinen oturumlar 30 gün boyunca geri yüklenebilir; 30 gün sonunda otomatik olarak kalıcı silinir.'
                      : 'Deleted sessions remain recoverable for 30 days, after which they are automatically permanently deleted.'}
                  </p>
                </div>
              </div>
              {trashItems.length > 0 && (
                <button
                  onClick={() => void handleEmptyTrash()}
                  className={`studio-btn text-xs ${
                    confirmEmptyTrash
                      ? 'bg-rose-600 border-rose-400 text-white font-bold'
                      : 'border-rose-400/50 text-rose-300 hover:bg-rose-500/20'
                  }`}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {confirmEmptyTrash ? 'Click Again to Empty Permanently' : 'Empty Trash'}
                </button>
              )}
            </div>

            {trashItems.length === 0 ? (
              <div className="virgo-panel border border-dashed border-[var(--v-border)] rounded-2xl py-14 px-6 text-center space-y-2">
                <Trash2 className="w-7 h-7 text-[var(--v-muted)] mx-auto opacity-60" />
                <div className="text-sm font-semibold text-[var(--v-text)]">
                  {tr ? 'Çöp kutusu boş' : 'Trash is empty'}
                </div>
                <p className="text-xs text-[var(--v-muted)]">
                  Sessions you delete from Home will wait safely here for 30 days.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3.5">
                {trashItems.map((item) => {
                  const coverUrl = item.cover_art_path
                    ? coverCache[`${item.project_data_path}::${item.cover_art_path}`]
                    : undefined;
                  const confirming = confirmPermaPath === item.trash_path;
                  return (
                    <div
                      key={item.trash_path}
                      className="virgo-panel border border-rose-500/30 rounded-xl overflow-hidden flex flex-col justify-between"
                    >
                      <div>
                        <ProjectCoverArt
                          seed={`${item.name}_${item.genre}`}
                          coverUrl={coverUrl}
                          bpm={item.bpm}
                          keyLabel={`${item.key} ${item.scale}`}
                          badgeText={`${item.days_remaining}d left`}
                          badgeColor="#fb7185"
                        />
                        <div className="p-3 space-y-1">
                          <div className="text-xs font-bold text-[var(--v-text)] truncate">{item.name}</div>
                          <div className="text-[10px] font-mono text-[var(--v-muted)]">
                            {item.genre || 'Custom'} · {Math.round(item.bpm)} BPM · {item.tracks_count} trk
                          </div>
                          {item.notes?.trim() && (
                            <div className="text-[10px] text-slate-400 line-clamp-2 pt-0.5">📝 {item.notes}</div>
                          )}
                        </div>
                      </div>
                      <div className="p-2.5 border-t border-[var(--v-border-soft)] flex items-center gap-2">
                        <button
                          onClick={() => void handleRestoreFromTrash(item)}
                          className="flex-1 studio-btn justify-center text-[11px] border-emerald-400/50 text-emerald-300 hover:bg-emerald-500/15"
                        >
                          <RotateCcw className="w-3 h-3" /> Restore
                        </button>
                        <button
                          onClick={() => void handleDeletePermanent(item)}
                          className={`studio-btn text-[11px] ${
                            confirming
                              ? 'bg-rose-600 border-rose-400 text-white font-bold'
                              : 'border-rose-400/45 text-rose-300 hover:bg-rose-500/20'
                          }`}
                        >
                          <Trash2 className="w-3 h-3" /> {confirming ? 'Confirm?' : 'Delete Forever'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}
      </main>

      {/* Edit Project Details & Scratch Pad Modal (Directly from Home!) */}
      {editingProj && (
        <div
          onClick={() => setEditingProj(null)}
          className="fixed inset-0 z-[9950] bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleSaveEditedMeta}
            className="virgo-panel border border-[var(--v-border)] rounded-2xl w-full max-w-lg overflow-hidden shadow-2xl virgo-modal-enter"
          >
            <div className="virgo-accent-bar" />
            <div className="px-4 py-3 border-b border-[var(--v-border)] flex items-center justify-between">
              <span className="text-xs font-bold text-[var(--v-primary-yellow)] flex items-center gap-1.5">
                <Edit3 className="w-4 h-4" /> Edit Session Details &amp; Scratch Pad
              </span>
              <button type="button" onClick={() => setEditingProj(null)} className="text-[var(--v-muted)] hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3 text-xs">
              <div className="grid grid-cols-12 gap-2.5">
                <div className="col-span-7">
                  <label className="block text-[10px] text-[var(--v-muted)] mb-1">Session Name</label>
                  <input
                    autoFocus
                    value={editingProj.name}
                    onChange={(e) => setEditingProj({ ...editingProj, name: e.target.value })}
                    className="studio-input w-full"
                  />
                </div>
                <div className="col-span-5">
                  <label className="block text-[10px] text-[var(--v-muted)] mb-1">Genre / Vibe</label>
                  <input
                    value={editingProj.genre}
                    onChange={(e) => setEditingProj({ ...editingProj, genre: e.target.value })}
                    className="studio-input w-full"
                  />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-[10px] text-[var(--v-muted)] mb-1">BPM</label>
                  <input
                    type="number"
                    min={20}
                    max={300}
                    value={editingProj.bpm}
                    onChange={(e) => setEditingProj({ ...editingProj, bpm: Number(e.target.value) })}
                    className="studio-input w-full font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[10px] text-[var(--v-muted)] mb-1">Key</label>
                  <select
                    value={editingProj.key}
                    onChange={(e) => setEditingProj({ ...editingProj, key: e.target.value })}
                    className="studio-input w-full"
                  >
                    {NOTE_NAMES.map((k) => (
                      <option key={k} value={k}>
                        {k}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] text-[var(--v-muted)] mb-1">Scale</label>
                  <select
                    value={editingProj.scale}
                    onChange={(e) => setEditingProj({ ...editingProj, scale: e.target.value })}
                    className="studio-input w-full"
                  >
                    {Object.entries(SCALE_LABELS).map(([k, lbl]) => (
                      <option key={k} value={k}>
                        {lbl}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-[10px] text-amber-300 mb-1 flex items-center gap-1">
                  <StickyNote className="w-3 h-3" /> Scratch Pad Notes (Visible on Home Card)
                </label>
                <textarea
                  rows={4}
                  value={editingProj.notes}
                  onChange={(e) => setEditingProj({ ...editingProj, notes: e.target.value })}
                  className="studio-input w-full resize-none"
                  placeholder="Write lyrics, chord ideas, vocal cues, or mix reminders..."
                />
              </div>
              <div className="flex items-center justify-between pt-2 border-t border-[var(--v-border-soft)]">
                <button
                  type="button"
                  onClick={(e) => triggerCoverPicker(e, editingProj.file_path)}
                  className="studio-btn text-xs"
                >
                  <ImagePlus className="w-3.5 h-3.5 text-[var(--v-primary-yellow)]" /> Upload Cover Art
                </button>
                <div className="flex items-center gap-2">
                  <button type="button" onClick={() => setEditingProj(null)} className="studio-btn">
                    Cancel
                  </button>
                  <button type="submit" className="studio-btn-primary">
                    <Check className="w-3.5 h-3.5" /> Save Changes
                  </button>
                </div>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Save Custom Template Modal */}
      {tplSaveModal && (
        <div
          onClick={() => setTplSaveModal(null)}
          className="fixed inset-0 z-[9950] bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleSaveCustomTemplate}
            className="virgo-panel border border-[var(--v-border)] rounded-2xl w-full max-w-md overflow-hidden shadow-2xl virgo-modal-enter"
          >
            <div className="virgo-accent-bar" />
            <div className="px-4 py-3 border-b border-[var(--v-border)] flex items-center justify-between">
              <span className="text-xs font-bold text-[var(--v-primary-green)] flex items-center gap-1.5">
                <BookmarkPlus className="w-4 h-4" /> Save Custom Template
              </span>
              <button type="button" onClick={() => setTplSaveModal(null)} className="text-[var(--v-muted)] hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3 text-xs">
              <div>
                <label className="block text-[10px] text-[var(--v-muted)] mb-1">Source Session</label>
                <select
                  value={tplSaveModal.projectPath || ''}
                  onChange={(e) => setTplSaveModal({ ...tplSaveModal, projectPath: e.target.value || null })}
                  className="studio-input w-full"
                >
                  <option value="">Active Loaded Session ({project?.name || 'Current'})</option>
                  {saved.map((s) => (
                    <option key={s.file_path} value={s.file_path}>
                      {s.name} ({Math.round(s.bpm || 120)} BPM)
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[10px] text-[var(--v-muted)] mb-1">Template Name</label>
                  <input
                    autoFocus
                    value={tplSaveModal.name}
                    onChange={(e) => setTplSaveModal({ ...tplSaveModal, name: e.target.value })}
                    className="studio-input w-full"
                    placeholder="My Vocal Pop Rig"
                  />
                </div>
                <div>
                  <label className="block text-[10px] text-[var(--v-muted)] mb-1">Genre Tag</label>
                  <input
                    value={tplSaveModal.genre}
                    onChange={(e) => setTplSaveModal({ ...tplSaveModal, genre: e.target.value })}
                    className="studio-input w-full"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[10px] text-[var(--v-muted)] mb-1">Description</label>
                <textarea
                  rows={2}
                  value={tplSaveModal.description}
                  onChange={(e) => setTplSaveModal({ ...tplSaveModal, description: e.target.value })}
                  className="studio-input w-full resize-none"
                  placeholder="Describe the instruments, routing, or mood included..."
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-[var(--v-border-soft)]">
                <button type="button" onClick={() => setTplSaveModal(null)} className="studio-btn">
                  Cancel
                </button>
                <button type="submit" className="studio-btn-primary">
                  <BookmarkPlus className="w-3.5 h-3.5" /> Save Template
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
      {/* Move Project to Trash Confirmation Modal */}
      {pendingTrashProj && (
        <div
          onClick={() => !trashingBusy && setPendingTrashProj(null)}
          className="fixed inset-0 z-[9955] bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="virgo-panel border border-rose-500/45 rounded-2xl w-full max-w-md overflow-hidden shadow-2xl virgo-modal-enter"
          >
            <div className="h-1 bg-gradient-to-r from-rose-500 via-amber-400 to-rose-600" />
            <div className="px-4 py-3 border-b border-[var(--v-border)] flex items-center justify-between">
              <span className="text-xs font-bold text-rose-300 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-400" />
                {tr ? 'Oturumu Çöp Kutusuna Taşı?' : 'Move Session to Trash?'}
              </span>
              <button
                type="button"
                disabled={trashingBusy}
                onClick={() => setPendingTrashProj(null)}
                className="text-[var(--v-muted)] hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3 text-xs">
              <div className="p-3 rounded-xl bg-[var(--v-surface)] border border-[var(--v-border-soft)] space-y-1">
                <div className="text-sm font-bold text-[var(--v-text)] truncate">{pendingTrashProj.name}</div>
                <div className="text-[10.5px] font-mono text-[var(--v-muted)]">
                  {pendingTrashProj.genre || 'Custom'}
                  {pendingTrashProj.bpm ? ` · ${Math.round(pendingTrashProj.bpm)} BPM` : ''}
                  {pendingTrashProj.tracks_count !== undefined ? ` · ${pendingTrashProj.tracks_count} trk` : ''}
                </div>
              </div>
              <p className="text-[var(--v-muted)] leading-relaxed">
                {tr
                  ? 'Bu proje Çöp Kutusuna taşınacak. 30 gün içinde istediğiniz zaman geri yükleyebilir veya Çöp Kutusundan kalıcı olarak silebilirsiniz.'
                  : 'This session will be moved to Trash. You can restore it anytime within 30 days before it is automatically permanently deleted.'}
              </p>
              <div className="flex justify-end gap-2 pt-2 border-t border-[var(--v-border-soft)]">
                <button
                  type="button"
                  disabled={trashingBusy}
                  onClick={() => setPendingTrashProj(null)}
                  className="studio-btn"
                >
                  {tr ? 'İptal' : 'Cancel'}
                </button>
                <button
                  type="button"
                  disabled={trashingBusy}
                  onClick={() => void confirmMoveToTrash()}
                  className="px-3.5 py-1.5 rounded-lg text-xs font-bold bg-rose-600 hover:bg-rose-500 text-white border border-rose-400/50 inline-flex items-center gap-1.5 shadow transition-colors disabled:opacity-50 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {trashingBusy
                    ? tr
                      ? 'Taşınıyor…'
                      : 'Moving…'
                    : tr
                    ? 'Çöp Kutusuna Taşı'
                    : 'Move to Trash'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
