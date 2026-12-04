import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  FileInput,
  FolderOpen,
  Gamepad2,
  Home,
  LayoutGrid,
  List,
  Mic,
  Music2,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Sliders,
  Sparkles,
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
  name: string;
  genre?: string;
  bpm?: number;
  key?: string;
  scale?: string;
  file_path: string;
  modified?: number;
  tracks_count?: number;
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

/** Deterministic procedural waveform card art for every project thumbnail. */
const ProjectWaveformArt: React.FC<{ seed: string; bpm?: number; keyLabel?: string; isActive?: boolean }> = ({
  seed,
  bpm,
  keyLabel,
  isActive,
}) => {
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
      style={{
        background: `radial-gradient(circle at 20% 20%, ${c1}30, transparent 58%), radial-gradient(circle at 85% 80%, ${c2}2a, transparent 60%), linear-gradient(180deg, rgba(14,17,28,0.92), rgba(8,10,17,0.98))`,
      }}
    >
      {/* Procedural mirrored bars */}
      <div className="flex items-center gap-[3px] w-full h-16 justify-center opacity-85 group-hover:scale-[1.03] transition-transform duration-200">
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

      {/* Top badges */}
      <div className="absolute top-2 left-2 right-2 flex items-center justify-between gap-1">
        {isActive ? (
          <span className="px-1.5 py-0.5 rounded-md bg-[var(--v-primary-green)] text-black text-[9px] font-mono font-bold uppercase shadow">
            Active
          </span>
        ) : (
          <span className="px-1.5 py-0.5 rounded-md bg-black/60 border border-white/10 text-[9px] font-mono text-slate-200">
            {bpm ? `${Math.round(bpm)} BPM` : 'Session'}
          </span>
        )}
        {keyLabel && (
          <span className="px-1.5 py-0.5 rounded-md bg-black/60 border border-white/10 text-[9px] font-mono text-[var(--v-primary-yellow)]">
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
  const openHubOnLaunch = useWorkspaceStore((s) => s.openHubOnLaunch);
  const setOpenHubOnLaunch = useWorkspaceStore((s) => s.setOpenHubOnLaunch);
  const openPanel = useWorkspaceStore((s) => s.openPanel);

  const { lang } = useI18n();
  const tr = lang === 'tr';

  const [hubTab, setHubTab] = useState<'home' | 'templates'>('home');
  const [saved, setSaved] = useState<SavedProjectItem[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [sortBy, setSortBy] = useState<'recent' | 'name'>('recent');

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

  const dawImportInputRef = useRef<HTMLInputElement>(null);

  const refreshProjects = async () => {
    setLoadingList(true);
    try {
      const list = await listSavedProjects();
      setSaved(Array.isArray(list) ? list : []);
    } catch {
      setSaved([]);
    } finally {
      setLoadingList(false);
    }
  };

  useEffect(() => {
    void refreshProjects();
  }, []);

  const filteredProjects = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = q
      ? saved.filter(
          (p) =>
            (p.name || '').toLowerCase().includes(q) ||
            (p.genre || '').toLowerCase().includes(q) ||
            (p.key || '').toLowerCase().includes(q)
        )
      : [...saved];
    if (sortBy === 'name') {
      list.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    }
    return list;
  }, [saved, searchQuery, sortBy]);

  const enterStudio = (mode: 'pro' | 'play' = 'pro') => {
    setUiMode(mode);
    setShowProjectHub(false);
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

  const handleLaunchTemplate = async (tpl: StudioTemplate) => {
    try {
      await createProject(tpl.name, tpl.genre, tpl.bpm, tpl.key, tpl.scale, tpl.withStarterTracks);
      enterStudio('pro');
    } catch {
      // toast already shown by store
    }
  };

  const handleOpenSaved = async (p: SavedProjectItem) => {
    await loadProject(p.file_path);
    enterStudio('pro');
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
      {/* Hidden External DAW Project Picker (.als / .flp / .dawproject / .mid) */}
      <input
        ref={dawImportInputRef}
        type="file"
        accept=".als,.flp,.dawproject,.mid,.midi,.virgo"
        onChange={handleImportExternalDaw}
        className="hidden"
      />

      {/* Left Hub Navigation Sidebar (CapCut-inspired clean left studio nav) */}
      <aside className="w-56 shrink-0 virgo-panel border-r border-[var(--v-border)] flex flex-col justify-between p-3">
        <div className="space-y-4">
          {/* Brand Identity + Resume Pill */}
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
                <div className="text-[10px] font-mono text-[var(--v-muted)]">Project Hub · v2.0</div>
              </div>
            </div>

            {project && (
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

          {/* Primary Nav */}
          <nav className="space-y-1">
            <button
              onClick={() => setHubTab('home')}
              className={`w-full px-3 py-2 rounded-lg text-xs font-semibold flex items-center gap-2.5 transition-colors ${
                hubTab === 'home'
                  ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] border border-[var(--v-primary-green)]/45'
                  : 'text-[var(--v-muted)] hover:text-[var(--v-text)] hover:bg-[var(--v-surface)] border border-transparent'
              }`}
              data-vtip-title="Project Hub Home"
              data-vtip-desc="Browse all saved sessions, create a new project, or launch a studio workspace."
            >
              <Home className="w-4 h-4" />
              <span>{tr ? 'Ana Sayfa' : 'Home'}</span>
            </button>
            <button
              onClick={() => setHubTab('templates')}
              className={`w-full px-3 py-2 rounded-lg text-xs font-semibold flex items-center gap-2.5 transition-colors ${
                hubTab === 'templates'
                  ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] border border-[var(--v-primary-green)]/45'
                  : 'text-[var(--v-muted)] hover:text-[var(--v-text)] hover:bg-[var(--v-surface)] border border-transparent'
              }`}
              data-vtip-title="Studio Templates"
              data-vtip-desc="Start immediately from curated genre templates (Lo-Fi, Synthwave, Trap, Pop, Orchestral)."
            >
              <Sparkles className="w-4 h-4" />
              <span>{tr ? 'Şablonlar' : 'Templates'}</span>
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
              data-vtip-title="Pro Studio Arrangement"
              data-vtip-desc="Open the full multi-track timeline, Piano Roll, Mixer & modular docks."
            >
              <Sliders className="w-3.5 h-3.5 text-[var(--v-primary-green)]" />
              <span>{tr ? 'Pro Stüdyo' : 'Pro Studio'}</span>
            </button>
            <button
              onClick={() => enterStudio('play')}
              className="w-full px-3 py-1.5 rounded-lg text-xs text-[var(--v-muted)] hover:text-[var(--v-text)] hover:bg-[var(--v-surface)] flex items-center gap-2.5 transition-colors"
              data-vtip-title="Play Mode Groovebox"
              data-vtip-desc="Jam immediately with smart chord pads, live keyboard & 16-step beat maker."
            >
              <Gamepad2 className="w-3.5 h-3.5 text-[var(--v-primary-yellow)]" />
              <span>{tr ? 'Çalma Modu' : 'Play Mode'}</span>
            </button>
            <button
              onClick={() => {
                openPanel('vocal_studio');
                enterStudio('pro');
              }}
              className="w-full px-3 py-1.5 rounded-lg text-xs text-[var(--v-muted)] hover:text-[var(--v-text)] hover:bg-[var(--v-surface)] flex items-center gap-2.5 transition-colors"
              data-vtip-title="Vocal Studio & DiffSinger"
              data-vtip-desc="Record vocals, apply studio auto-tune, or synthesize neural singing voices."
            >
              <Mic className="w-3.5 h-3.5 text-[var(--v-support-pink)]" />
              <span>{tr ? 'Vokal Stüdyosu' : 'Vocal Studio'}</span>
            </button>
            <button
              onClick={() => dawImportInputRef.current?.click()}
              className="w-full px-3 py-1.5 rounded-lg text-xs text-[var(--v-muted)] hover:text-[var(--v-text)] hover:bg-[var(--v-surface)] flex items-center gap-2.5 transition-colors"
              data-vtip-title="Import External DAW Project"
              data-vtip-desc="Import Ableton (.als), FL Studio (.flp), DAWproject (.dawproject), or MIDI (.mid) files."
            >
              <FileInput className="w-3.5 h-3.5 text-sky-400" />
              <span>{tr ? 'DAW İçe Aktar' : 'Import DAW File'}</span>
            </button>
          </div>
        </div>

        {/* Bottom Utility Links & Startup Preference */}
        <div className="space-y-1.5 pt-3 border-t border-[var(--v-border-soft)]">
          <button
            onClick={() => setShowGuideModal(true)}
            className="w-full px-3 py-1.5 rounded-lg text-xs text-[var(--v-muted)] hover:text-[var(--v-text)] hover:bg-[var(--v-surface)] flex items-center gap-2.5 transition-colors"
            data-vtip-title="Studio Guidebook"
            data-vtip-key="F1"
            data-vtip-desc="Read quick guides for workflows, shortcuts, vocal synthesis & plugin hosting."
          >
            <BookOpen className="w-3.5 h-3.5 text-sky-300" />
            <span>{tr ? 'Rehber (F1)' : 'Guidebook'}</span>
          </button>
          <button
            onClick={() => setShowSettingsModal(true)}
            className="w-full px-3 py-1.5 rounded-lg text-xs text-[var(--v-muted)] hover:text-[var(--v-text)] hover:bg-[var(--v-surface)] flex items-center gap-2.5 transition-colors"
            data-vtip-title="Studio Settings"
            data-vtip-key="Ctrl+,"
            data-vtip-desc="Configure WASAPI audio devices, themes, keybinds & diagnostics."
          >
            <Settings className="w-3.5 h-3.5" />
            <span>{tr ? 'Ayarlar' : 'Settings'}</span>
          </button>
          <label
            className="mt-1 px-2.5 py-1.5 rounded-lg bg-[var(--v-surface)] border border-[var(--v-border-soft)] flex items-center justify-between gap-2 text-[10.5px] text-[var(--v-muted)] cursor-pointer hover:border-[var(--v-primary-green)]/40"
            data-vtip-title="Show Project Hub on Startup"
            data-vtip-desc="When enabled, Virgo Studio opens on this Project Hub first whenever you launch the app."
          >
            <span>{tr ? 'Açılışta Hub' : 'Open on Launch'}</span>
            <input
              type="checkbox"
              checked={openHubOnLaunch}
              onChange={(e) => setOpenHubOnLaunch(e.target.checked)}
            />
          </label>
        </div>
      </aside>

      {/* Main Scrollable Hub Content */}
      <main className="flex-1 overflow-y-auto px-7 py-6 space-y-6">
        {hubTab === 'home' ? (
          <>
            {/* CapCut-Inspired Hero "+ Create project" Banner */}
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
                data-vtip-title="Create New Studio Project"
                data-vtip-desc="Click to set your song title, tempo (BPM), key, and starter tracks, then open Pro Studio."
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

              {/* Expandable Inline New Session Form */}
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
                      <select
                        value={newKey}
                        onChange={(e) => setNewKey(e.target.value)}
                        className="studio-input w-full"
                      >
                        {NOTE_NAMES.map((k) => (
                          <option key={k} value={k}>
                            {k}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-[10px] text-[var(--v-muted)] mb-1">{tr ? 'Gam' : 'Scale'}</label>
                      <select
                        value={newScale}
                        onChange={(e) => setNewScale(e.target.value)}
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
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <label className="flex items-center gap-2 text-xs text-[var(--v-muted)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={blankCanvas}
                        onChange={(e) => setBlankCanvas(e.target.checked)}
                      />
                      <span>{tr ? 'Boş tuval olarak başlat (hazır kanallar ekleme)' : 'Start with blank canvas (no starter tracks)'}</span>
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

            {/* Quick Studio Launchpad Cards Row */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <button
                onClick={() => enterStudio('pro')}
                className="p-3.5 rounded-xl virgo-panel border border-[var(--v-border)] hover:border-[var(--v-primary-green)]/65 text-left transition-all group hover:-translate-y-0.5"
                data-vtip-title="Open Pro Studio"
                data-vtip-desc="Continue working on your active multi-track arrangement & mixer."
              >
                <div className="flex items-center justify-between mb-2">
                  <span className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-400/35 flex items-center justify-center">
                    <Sliders className="w-4 h-4 text-[var(--v-primary-green)]" />
                  </span>
                  <span className="text-[9.5px] font-mono px-1.5 py-0.5 rounded bg-[var(--v-surface)] text-[var(--v-primary-green)]">
                    {project ? `${project.tracks.length} tracks` : 'DAW'}
                  </span>
                </div>
                <div className="text-xs font-bold text-[var(--v-text)] group-hover:text-[var(--v-primary-yellow)] transition-colors">
                  {project ? project.name : tr ? 'Pro Stüdyoyu Aç' : 'Open Pro Studio'}
                </div>
                <div className="text-[10.5px] text-[var(--v-muted)] mt-0.5 truncate">
                  {project
                    ? `${Math.round(project.transport.bpm)} BPM · ${project.transport.key} ${project.transport.scale}`
                    : 'Multi-track timeline, Piano Roll & Mixer'}
                </div>
              </button>

              <button
                onClick={() => enterStudio('play')}
                className="p-3.5 rounded-xl virgo-panel border border-[var(--v-border)] hover:border-[var(--v-primary-yellow)]/65 text-left transition-all group hover:-translate-y-0.5"
                data-vtip-title="Play Mode Groovebox"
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
                <div className="text-xs font-bold text-[var(--v-text)]">
                  {tr ? 'Çalma Modu' : 'Play Mode'}
                </div>
                <div className="text-[10.5px] text-[var(--v-muted)] mt-0.5 truncate">
                  Smart chord pads, keys & 16-step beats
                </div>
              </button>

              <button
                onClick={() => {
                  openPanel('vocal_studio');
                  enterStudio('pro');
                }}
                className="p-3.5 rounded-xl virgo-panel border border-[var(--v-border)] hover:border-[var(--v-support-pink)]/65 text-left transition-all group hover:-translate-y-0.5"
                data-vtip-title="DiffSinger Vocal Studio"
                data-vtip-desc="Synthesize neural singing vocals, tune takes, and layer harmonies."
              >
                <div className="flex items-center justify-between mb-2">
                  <span className="w-8 h-8 rounded-lg bg-pink-500/15 border border-pink-400/35 flex items-center justify-center">
                    <Mic className="w-4 h-4 text-[var(--v-support-pink)]" />
                  </span>
                  <span className="text-[9.5px] font-mono px-1.5 py-0.5 rounded bg-[var(--v-surface)] text-[var(--v-support-pink)]">
                    ONNX AI
                  </span>
                </div>
                <div className="text-xs font-bold text-[var(--v-text)]">
                  {tr ? 'Vokal Stüdyosu' : 'Vocal Studio'}
                </div>
                <div className="text-[10.5px] text-[var(--v-muted)] mt-0.5 truncate">
                  Neural singing, harmonies & auto-tune
                </div>
              </button>

              <button
                onClick={() => dawImportInputRef.current?.click()}
                className="p-3.5 rounded-xl virgo-panel border border-[var(--v-border)] hover:border-sky-400/65 text-left transition-all group hover:-translate-y-0.5"
                data-vtip-title="Import External DAW Session"
                data-vtip-desc="Convert Ableton (.als), FL Studio (.flp), DAWproject, or MIDI files into a Virgo session."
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
                  Ableton, FL Studio, DAWproject & MIDI
                </div>
              </button>
            </div>

            {/* Saved Projects Gallery (CapCut-style Projects Grid + Toolbar) */}
            <section className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-bold text-[var(--v-text)]">
                    {tr ? 'Projeler' : 'Projects'}
                  </h2>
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
                      placeholder={tr ? 'Proje ara...' : 'Search projects...'}
                      className="studio-input pl-8 pr-3 py-1 text-xs w-44 sm:w-56"
                    />
                  </div>
                  <select
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as 'recent' | 'name')}
                    className="studio-input py-1 px-2 text-xs"
                    data-vtip-title="Sort Projects"
                    data-vtip-desc="Order your saved sessions by most recent or alphabetically."
                  >
                    <option value="recent">{tr ? 'Son Açılan' : 'Recent'}</option>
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
                      data-vtip-desc="Show projects as visual waveform cards."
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
                    onClick={() => void refreshProjects()}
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
                      : 'Click "Create new project" above, hit Ctrl+S inside any session to save it here, or pick a ready-made genre template.'}
                  </p>
                  <div className="flex items-center justify-center gap-2 pt-1">
                    <button
                      onClick={() => setShowCreateForm(true)}
                      className="studio-btn-primary text-xs"
                    >
                      <Plus className="w-3.5 h-3.5" /> {tr ? 'Yeni Proje' : 'New Project'}
                    </button>
                    <button
                      onClick={() => setHubTab('templates')}
                      className="studio-btn text-xs"
                    >
                      <Wand2 className="w-3.5 h-3.5" /> {tr ? 'Şablonları Gör' : 'Browse Templates'}
                    </button>
                  </div>
                </div>
              ) : viewMode === 'grid' ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3.5">
                  {filteredProjects.map((p) => {
                    const isActive = Boolean(project && project.name === p.name);
                    return (
                      <button
                        key={p.file_path}
                        onClick={() => void handleOpenSaved(p)}
                        className={`group text-left rounded-xl virgo-panel border transition-all hover:-translate-y-0.5 hover:shadow-xl overflow-hidden ${
                          isActive
                            ? 'border-[var(--v-primary-green)] shadow-[0_0_0_1px_rgba(74,222,128,0.4)]'
                            : 'border-[var(--v-border)] hover:border-[var(--v-primary-yellow)]/65'
                        }`}
                      >
                        <ProjectWaveformArt
                          seed={`${p.name}_${p.genre || ''}`}
                          bpm={p.bpm}
                          keyLabel={p.key ? `${p.key} ${p.scale || ''}`.trim() : undefined}
                          isActive={isActive}
                        />
                        <div className="p-2.5 space-y-1">
                          <div className="text-xs font-bold text-[var(--v-text)] truncate group-hover:text-[var(--v-primary-yellow)] transition-colors">
                            {p.name}
                          </div>
                          <div className="flex items-center justify-between text-[10px] font-mono text-[var(--v-muted)]">
                            <span className="truncate">{p.genre || 'Custom'}</span>
                            <span className="shrink-0 opacity-80">{p.bpm ? `${Math.round(p.bpm)} BPM` : ''}</span>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="virgo-panel border border-[var(--v-border)] rounded-xl divide-y divide-[var(--v-border-soft)] overflow-hidden">
                  {filteredProjects.map((p) => {
                    const isActive = Boolean(project && project.name === p.name);
                    return (
                      <button
                        key={p.file_path}
                        onClick={() => void handleOpenSaved(p)}
                        className="w-full px-4 py-2.5 text-left hover:bg-[var(--v-surface)] flex items-center justify-between gap-3 transition-colors group"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span className="w-8 h-8 rounded-lg bg-[var(--v-elevated)] border border-[var(--v-border)] flex items-center justify-center shrink-0">
                            <Music2 className="w-4 h-4 text-[var(--v-primary-green)]" />
                          </span>
                          <div className="min-w-0">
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
                            </div>
                          </div>
                        </div>
                        <span className="text-[11px] font-mono text-[var(--v-muted)] group-hover:text-[var(--v-primary-yellow)] inline-flex items-center gap-1 shrink-0">
                          Open <ArrowRight className="w-3.5 h-3.5" />
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          </>
        ) : (
          /* Templates Tab */
          <section className="space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold text-[var(--v-text)]">
                  {tr ? 'Stüdyo Şablonları' : 'Starter Studio Templates'}
                </h2>
                <p className="text-xs text-[var(--v-muted)] mt-0.5">
                  {tr
                    ? 'Tek tıkla hazır BPM, ton ve enstrüman kanallarıyla yeni bir oturum başlat.'
                    : 'Launch a fresh session pre-tuned with BPM, scale, and starter tracks in one click.'}
                </p>
              </div>
              <button onClick={() => setHubTab('home')} className="studio-btn text-xs">
                {tr ? 'Projelere Dön' : 'Back to Projects'}
              </button>
            </div>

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
                      onClick={() => void handleLaunchTemplate(tpl)}
                      className="w-full py-2 rounded-lg text-xs font-bold bg-[var(--v-surface)] hover:bg-[var(--v-elevated)] border border-[var(--v-border)] hover:border-[var(--v-primary-green)] text-[var(--v-text)] flex items-center justify-center gap-1.5 transition-all"
                    >
                      <Plus className="w-3.5 h-3.5 text-[var(--v-primary-green)]" />
                      {tr ? 'Bu Şablonla Başla' : 'Use Template'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}
      </main>
    </div>
  );
};
