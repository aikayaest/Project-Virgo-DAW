import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUpCircle,
  Copy,
  Film,
  Gamepad2,
  Home,
  Mic,
  Minus,
  Search,
  Settings,
  Sliders,
  Square,
  X,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useDawStore } from '../store/useDawStore';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { virgoBridge } from '../ipc/virgoBridge';
import { useI18n } from '../data/i18n';
import {
  formatCombo,
  KEYBINDS_CHANGED_EVENT,
  KeybindMap,
  loadKeybinds,
} from '../data/keybinds';
import { virgoLog } from '../utils/logger';
import {
  UpdateAvailableModal,
  UpdateLogModal,
  VirgoUpdateInfo,
} from './UpdateDialogs';

type MenuKey = 'file' | 'edit' | 'view' | 'studio' | 'help' | null;

interface MenuItem {
  label: string;
  shortcut?: string;
  action: () => void;
  dividerBefore?: boolean;
  danger?: boolean;
}

const VIEW_MENU_HINT = 'Use Layout Presets or drag panel icons between Left, Right & Bottom docks.';

export const VirgoTitleBar: React.FC = () => {
  const iconId = useDawStore((s) => s.iconId);
  const uiMode = useDawStore((s) => s.uiMode);
  const setUiMode = useDawStore((s) => s.setUiMode);
  const showInspector = useDawStore((s) => s.showInspector);
  const setShowInspector = useDawStore((s) => s.setShowInspector);
  const showChannelRack = useDawStore((s) => s.showChannelRack);
  const setShowChannelRack = useDawStore((s) => s.setShowChannelRack);
  const setShowProjectModal = useDawStore((s) => s.setShowProjectModal);
  const setShowAnalyzerModal = useDawStore((s) => s.setShowAnalyzerModal);
  const setShowSettingsModal = useDawStore((s) => s.setShowSettingsModal);
  const setShowGuideModal = useDawStore((s) => s.setShowGuideModal);
  const startTour = useDawStore((s) => s.startTour);
  const saveProject = useDawStore((s) => s.saveProject);
  const undo = useDawStore((s) => s.undo);
  const redo = useDawStore((s) => s.redo);
  const splitSelectedClipAtPlayhead = useDawStore((s) => s.splitSelectedClipAtPlayhead);
  const duplicateSelectedClip = useDawStore((s) => s.duplicateSelectedClip);
  const notify = useDawStore((s) => s.notify);

  const leftRailOpen = useWorkspaceStore((s) => s.leftRailOpen);
  const setLeftRailOpen = useWorkspaceStore((s) => s.setLeftRailOpen);
  const showStatusBar = useWorkspaceStore((s) => s.showStatusBar);
  const setShowStatusBar = useWorkspaceStore((s) => s.setShowStatusBar);
  const transportCompact = useWorkspaceStore((s) => s.transportCompact);
  const setTransportCompact = useWorkspaceStore((s) => s.setTransportCompact);
  const setShowAiProducer = useWorkspaceStore((s) => s.setShowAiProducer);
  const setShowFirstSongMission = useWorkspaceStore((s) => s.setShowFirstSongMission);
  const setShowCompTempoModal = useWorkspaceStore((s) => s.setShowCompTempoModal);
  const setShowCommandPalette = useWorkspaceStore((s) => s.setShowCommandPalette);
  const showChangelogModal = useWorkspaceStore((s) => s.showChangelogModal);
  const setShowChangelogModal = useWorkspaceStore((s) => s.setShowChangelogModal);
  const showProjectHub = useWorkspaceStore((s) => s.showProjectHub);
  const setShowProjectHub = useWorkspaceStore((s) => s.setShowProjectHub);
  const setSettingsInitialTab = useWorkspaceStore((s) => s.setSettingsInitialTab);

  const [openMenu, setOpenMenu] = useState<MenuKey>(null);
  const [isMaximized, setIsMaximized] = useState(false);
  const [appVersion, setAppVersion] = useState<string>('2.0.1');
  const [keybinds, setKeybinds] = useState<KeybindMap>(() => loadKeybinds());
  const importProjectInputRef = useRef<HTMLInputElement | null>(null);
  const { lang, t } = useI18n();
  const isTr = lang === 'tr';

  const [updateInfo, setUpdateInfo] = useState<VirgoUpdateInfo | null>(null);
  const [showUpdatePopup, setShowUpdatePopup] = useState(false);
  const [changelogText, setChangelogText] = useState('');
  const [changelogLoading, setChangelogLoading] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuPortalRef = useRef<HTMLDivElement | null>(null);
  const menuBtnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [menuPos, setMenuPos] = useState<{ left: number; top: number }>({ left: 8, top: 38 });

  const hasNativeControls = virgoBridge.isDesktop();

  useEffect(() => {
    const reload = () => setKeybinds(loadKeybinds());
    window.addEventListener(KEYBINDS_CHANGED_EVENT, reload);
    return () => window.removeEventListener(KEYBINDS_CHANGED_EVENT, reload);
  }, []);

  const openChangelog = async () => {
    setShowChangelogModal(true);
    if (updateInfo?.changelog) {
      setChangelogText(updateInfo.changelog);
    }
    setChangelogLoading(true);
    try {
      const res = await virgoBridge.getChangelog();
      if (res?.changelog) setChangelogText(res.changelog);
    } catch (err) {
      virgoLog.warn('changelog', 'Could not load changelog', String(err));
    } finally {
      setChangelogLoading(false);
    }
  };

  useEffect(() => {
    if (showChangelogModal && !changelogText) {
      void openChangelog();
    }
  }, [showChangelogModal]);

  const runManualUpdateCheck = async (openPopupIfAvailable = false) => {
    if (!virgoBridge.isDesktop()) return;
    setCheckingUpdate(true);
    setUpdateError(null);
    try {
      const info = await virgoBridge.checkForUpdates();
      if (info && typeof info.updateAvailable === 'boolean') {
        setUpdateInfo(info);
        if (info.changelog) setChangelogText(info.changelog);
        if (info.error) {
          setUpdateError(info.error);
          notify(`Update check warning: ${info.error}`, 'error');
        } else if (info.updateAvailable) {
          if (openPopupIfAvailable) setShowUpdatePopup(true);
          notify(`Update v${info.latestVersion} is available!`, 'ui');
        } else if (openPopupIfAvailable) {
          notify(`Virgo Studio v${info.currentVersion || appVersion} is up to date`, 'ui');
        }
      }
    } catch (err: any) {
      const msg = err?.message || 'Could not reach update server';
      setUpdateError(msg);
      virgoLog.warn('update.check', msg);
      if (openPopupIfAvailable) notify(`Update check failed: ${msg}`, 'error');
    } finally {
      setCheckingUpdate(false);
    }
  };

  useEffect(() => {
    if (!virgoBridge.isDesktop()) return;
    virgoBridge
      .getAppVersion()
      .then((v: string) => {
        if (v) setAppVersion(v);
      })
      .catch(() => {});

    const timer = window.setTimeout(() => {
      virgoBridge
        .checkForUpdates()
        .then((info: any) => {
          if (info && typeof info.updateAvailable === 'boolean') {
            setUpdateInfo(info);
            if (info.changelog) setChangelogText(info.changelog);
            if (info.updateAvailable) {
              try {
                const dismissed = sessionStorage.getItem('virgo_update_popup_seen');
                if (dismissed !== info.latestVersion) {
                  sessionStorage.setItem('virgo_update_popup_seen', info.latestVersion);
                  setShowUpdatePopup(true);
                }
              } catch {
                setShowUpdatePopup(true);
              }
            }
          }
        })
        .catch(() => {});
    }, 2000);

    return () => window.clearTimeout(timer);
  }, []);

  const handleRunUpdate = async () => {
    if (!updateInfo) return;
    if (updateInfo.signedUpdaterAvailable && virgoBridge.isDesktop()) {
      setUpdating(true);
      setUpdateError(null);
      try {
        const res = await virgoBridge.installSignedUpdate();
        if (res && !res.installed && res.message) {
          notify(res.message, 'ui');
        }
      } catch (err: any) {
        setUpdateError(err?.message || String(err));
      } finally {
        setUpdating(false);
      }
      return;
    }
    if (!updateInfo.releaseUrl) return;
    try {
      await virgoBridge.openUrl(updateInfo.releaseUrl);
      setShowUpdatePopup(false);
    } catch (err: any) {
      setUpdateError(err?.message || 'Could not open release URL');
    }
  };

  useEffect(() => {
    if (!virgoBridge.isDesktop()) return;
    virgoBridge.windowIsMaximized().then((m: boolean) => setIsMaximized(Boolean(m))).catch(() => {});
    return virgoBridge.onWindowMaximizedChange((m: boolean) => setIsMaximized(Boolean(m)));
  }, []);

  useEffect(() => {
    if (!openMenu) return;
    const syncPos = () => {
      const btn = menuBtnRefs.current[openMenu];
      if (!btn) return;
      const r = btn.getBoundingClientRect();
      setMenuPos({
        left: Math.max(8, Math.min(window.innerWidth - 264, Math.round(r.left))),
        top: Math.round(r.bottom + 4),
      });
    };
    syncPos();
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (menuRef.current?.contains(t)) return;
      if (menuPortalRef.current?.contains(t)) return;
      setOpenMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', syncPos);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', syncPos);
    };
  }, [openMenu]);

  const adjustZoom = (delta: number | 'reset') => {
    try {
      const cur = Number(localStorage.getItem('virgo_ui_zoom') || '1') || 1;
      const next = delta === 'reset' ? 1 : Math.max(0.8, Math.min(1.35, Number((cur + delta).toFixed(2))));
      localStorage.setItem('virgo_ui_zoom', String(next));
      void virgoBridge.setZoomFactor(next);
      notify(`UI Scale: ${Math.round(next * 100)}%`, 'ui');
    } catch {
      // ignore
    }
  };

  const handleImportExternalProject = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const report = await virgoBridge.importExternalProject(file);
      const warnSuffix =
        report.warnings?.length > 0 ? ` (${report.warnings.length} device warning(s) logged)` : '';
      notify(
        report.summary ||
          `Imported ${report.source_format.toUpperCase()}: ${report.imported_tracks} track(s), ${report.imported_notes} note(s)${warnSuffix}`,
        'ui'
      );
    } catch (err: any) {
      virgoLog.error('interop.import', 'External project import failed', err);
      notify(`External project import failed: ${err?.message || err}`, 'error');
    } finally {
      e.target.value = '';
    }
  };

  const openSettings = (tab: 'audio' | 'workspace' | 'diagnostics' = 'audio') => {
    setSettingsInitialTab(tab);
    setShowSettingsModal(true);
  };

  const menus: Record<Exclude<MenuKey, null>, MenuItem[]> = {
    file: [
      { label: t('menu_sessions'), shortcut: formatCombo(keybinds.open_sessions), action: () => setShowProjectModal(true) },
      { label: t('menu_save'), shortcut: formatCombo(keybinds.save), action: () => void saveProject() },
      {
        label: isTr ? 'Harici Proje İçe Aktar (.dawproject / .mid / .als / .flp)' : 'Import External Project (.dawproject / .mid / .als / .flp)',
        action: () => importProjectInputRef.current?.click(),
        dividerBefore: true,
      },
      { label: t('menu_export'), action: () => setShowAnalyzerModal(true, 'export'), dividerBefore: true },
      { label: t('menu_open_folder'), action: () => void virgoBridge.openExportsFolder() },
      { label: t('menu_settings'), shortcut: formatCombo(keybinds.open_settings), action: () => openSettings('audio'), dividerBefore: true },
      ...(hasNativeControls
        ? [{ label: t('menu_exit'), shortcut: 'Alt+F4', action: () => void virgoBridge.windowClose(), dividerBefore: true, danger: true }]
        : []),
    ],
    edit: [
      { label: t('menu_undo'), shortcut: formatCombo(keybinds.undo), action: () => void undo() },
      { label: t('menu_redo'), shortcut: formatCombo(keybinds.redo), action: () => void redo() },
      { label: t('menu_split'), shortcut: formatCombo(keybinds.split_clip), action: () => void splitSelectedClipAtPlayhead(), dividerBefore: true },
      { label: t('menu_duplicate'), shortcut: formatCombo(keybinds.duplicate_clip), action: () => void duplicateSelectedClip() },
      { label: t('menu_prefs'), shortcut: formatCombo(keybinds.open_settings), action: () => openSettings('workspace'), dividerBefore: true },
    ],
    view: [
      { label: uiMode === 'pro' ? t('menu_switch_play') : t('menu_switch_pro'), shortcut: formatCombo(keybinds.toggle_play_mode), action: () => { setShowProjectHub(false, true); setUiMode(uiMode === 'pro' ? 'play' : 'pro'); } },
      { label: isTr ? 'Vokal Stüdyo Moduna Geç' : 'Switch to Vocal Studio Mode', action: () => { setShowProjectHub(false, false); setUiMode('vocal'); } },
      { label: isTr ? 'Görselleştirici Stüdyo Moduna Geç' : 'Switch to Visualizer Studio Mode', action: () => { setShowProjectHub(false, true); setUiMode('visualizer'); } },
      { label: isTr ? 'Hızlı Komut Paleti' : 'Quick Command Palette', shortcut: formatCombo(keybinds.command_palette), action: () => setShowCommandPalette(true) },
      { label: leftRailOpen ? (isTr ? 'Sol Tarayıcıyı Gizle' : 'Hide Left Studio Browser') : (isTr ? 'Sol Tarayıcıyı Göster' : 'Show Left Studio Browser'), shortcut: formatCombo(keybinds.toggle_left_rail), action: () => setLeftRailOpen(!leftRailOpen), dividerBefore: true },
      { label: showInspector ? t('menu_hide_inspector') : t('menu_show_inspector'), shortcut: formatCombo(keybinds.toggle_inspector), action: () => setShowInspector(!showInspector) },
      { label: showChannelRack ? (isTr ? 'Kanal Rafını Gizle' : 'Hide Channel Rack') : (isTr ? 'Kanal Rafını Göster' : 'Show Channel Rack'), shortcut: formatCombo(keybinds.toggle_channel_rack), action: () => setShowChannelRack(!showChannelRack) },
      { label: transportCompact ? (isTr ? 'Tam Transport Çubuğu' : 'Expand Transport Bar') : (isTr ? 'Kompakt Transport Çubuğu' : 'Compact Transport Bar'), action: () => setTransportCompact(!transportCompact) },
      { label: showStatusBar ? (isTr ? 'Alt Durum Çubuğunu Gizle' : 'Hide Bottom Status Bar') : (isTr ? 'Alt Durum Çubuğunu Göster' : 'Show Bottom Status Bar'), action: () => setShowStatusBar(!showStatusBar) },
      { label: t('menu_zoom_in'), shortcut: '+10%', action: () => adjustZoom(0.1), dividerBefore: true },
      { label: t('menu_zoom_out'), shortcut: '-10%', action: () => adjustZoom(-0.1) },
      { label: t('menu_zoom_reset'), shortcut: '100%', action: () => adjustZoom('reset') },
    ],
    studio: [
      { label: isTr ? 'Mix Doktoru (Analiz & Düzelt)' : 'Mix Doctor (Analyze & Auto-Fix)', action: () => setShowAnalyzerModal(true, 'doctor') },
      { label: isTr ? 'Virgo AI Prodüktör (Dry/Wet)' : 'Virgo AI Producer (Dry/Wet Sandbox)', action: () => setShowAiProducer(true) },
      { label: isTr ? 'Tempo / Ölçü Haritası & Take Comping' : 'Tempo / Meter Map & Take Comping', action: () => setShowCompTempoModal(true) },
      { label: isTr ? '20 Dakikada İlk Şarkın Görevi' : 'Guided Mission: First Song in 20 Min', action: () => setShowFirstSongMission(true), dividerBefore: true },
      { label: isTr ? 'Çökme & Hata Günlükleri (Diagnostics)' : 'Crash Logs & Bug Report Bundle', action: () => openSettings('diagnostics'), dividerBefore: true },
    ],
    help: [
      { label: t('menu_tour'), action: () => startTour(uiMode === 'play' ? 'play' : 'pro') },
      { label: t('menu_guidebook'), shortcut: formatCombo(keybinds.open_guidebook), action: () => setShowGuideModal(true) },
      { label: isTr ? 'Güncelleme Günlüğü' : 'Update Log', action: () => void openChangelog(), dividerBefore: true },
      ...(hasNativeControls
        ? [{ label: isTr ? 'Güncellemeleri Denetle' : 'Check for Updates', action: () => void runManualUpdateCheck(true) }]
        : []),
      { label: isTr ? 'Hata / Çökme Günlükleri…' : 'Diagnostics & Crash Logs…', action: () => openSettings('diagnostics'), dividerBefore: true },
    ],
  };

  const menuLabels: Record<Exclude<MenuKey, null>, string> = {
    file: t('menu_file'),
    edit: t('menu_edit'),
    view: t('menu_view'),
    studio: isTr ? 'Stüdyo' : 'Studio',
    help: t('menu_help'),
  };

  return (
    <div
      data-tauri-drag-region
      className="h-9 shrink-0 select-none grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center virgo-titlebar border-b border-[var(--v-border)]/80 text-[11px] relative z-40 virgo-drag"
      onDoubleClick={(e) => {
        if ((e.target as HTMLElement).closest('.virgo-no-drag')) return;
        void virgoBridge.windowMaximizeToggle();
      }}
    >
      {/* Left: Brand Emblem + Always-Visible Version + Home Button + Clean Menu Bar */}
      <div className="flex items-center h-full pl-2.5 gap-2 virgo-no-drag justify-self-start min-w-0" ref={menuRef}>
        <div className="flex items-center gap-1.5 pr-2 border-r border-[var(--v-border)]/70 shrink-0">
          <img
            src={`./icons/${iconId}.svg`}
            alt="Virgo Studio"
            className="w-4 h-4 rounded"
          />
          <span className="font-bold tracking-wider text-[10.5px] bg-gradient-to-r from-[var(--v-primary-green)] via-[var(--v-primary-yellow)] to-[var(--v-support-pink)] bg-clip-text text-transparent">
            VIRGO STUDIO
          </span>
          <span
            className="px-1.5 py-0.5 rounded bg-[var(--v-surface)] border border-[var(--v-border)] text-[9px] font-mono font-semibold text-[var(--v-muted)] leading-none"
            data-vtip-title={`Virgo Studio v${appVersion}`}
            data-vtip-desc="Installed Virgo Studio release version."
          >
            v{appVersion}
          </span>
        </div>

        <button
          onClick={() => setShowProjectHub(!showProjectHub)}
          className={`px-2 py-1 rounded-md text-[10.5px] font-semibold inline-flex items-center gap-1 transition-all virgo-press border shrink-0 ${
            showProjectHub
              ? 'bg-[var(--v-elevated)] border-[var(--v-primary-green)]/60 text-[var(--v-primary-yellow)]'
              : 'border-transparent text-[var(--v-muted)] hover:text-[var(--v-text)] hover:bg-[var(--v-surface)]'
          }`}
          data-vtip-title="Home"
          data-vtip-desc="Switch to Home to browse sessions, cover art, scratch pad notes, templates, and trash."
        >
          <Home className="w-3.5 h-3.5 text-[var(--v-primary-green)]" />
          <span className="hidden md:inline">Home</span>
        </button>

        <nav className="flex items-center gap-0.5">
          {(['file', 'edit', 'view', 'studio', 'help'] as const).map((key) => {
            const active = openMenu === key;
            return (
              <div key={key} className="relative">
                <button
                  ref={(el) => {
                    menuBtnRefs.current[key] = el;
                  }}
                  onClick={() => setOpenMenu(active ? null : key)}
                  onMouseEnter={() => {
                    if (openMenu) setOpenMenu(key);
                  }}
                  className={`px-2 py-1 rounded text-[11px] transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)]'
                      : 'text-[var(--v-muted)] hover:text-[var(--v-text)] hover:bg-[var(--v-surface)]'
                  }`}
                >
                  {menuLabels[key]}
                </button>
              </div>
            );
          })}
        </nav>

        {openMenu && typeof document !== 'undefined' && createPortal(
          <div
            ref={menuPortalRef}
            style={{ position: 'fixed', left: menuPos.left, top: menuPos.top }}
            className="w-64 rounded-lg virgo-panel border border-[var(--v-border)] shadow-2xl py-1 z-[9955] virgo-tip-enter"
          >
            {menus[openMenu].map((item, idx) => (
              <React.Fragment key={idx}>
                {item.dividerBefore && <div className="my-1 border-t border-[var(--v-border)]/70" />}
                <button
                  onClick={() => {
                    setOpenMenu(null);
                    item.action();
                  }}
                  className={`w-full px-3 py-1.5 text-left flex items-center justify-between gap-2 text-[11px] transition-colors ${
                    item.danger
                      ? 'text-rose-400 hover:bg-rose-500/20'
                      : 'text-[var(--v-text)] hover:bg-[var(--v-elevated)] hover:text-[var(--v-primary-yellow)]'
                  }`}
                >
                  <span className="truncate">{item.label}</span>
                  {item.shortcut && (
                    <span className="text-[10px] font-mono text-[var(--v-muted)] shrink-0">
                      {item.shortcut}
                    </span>
                  )}
                </button>
              </React.Fragment>
            ))}
          </div>,
          document.body
        )}
      </div>

      {/* Center: Dead-Centered Mode Switcher + Command Palette */}
      <div className="flex items-center justify-center gap-2 virgo-no-drag justify-self-center">
        {/* Clean Pro Studio | Play Mode | Vocal Studio Segmented Switcher */}
        <div className="flex items-center rounded-lg border border-[var(--v-border)] virgo-surface p-0.5">
          <button
            type="button"
            onClick={() => {
              setShowProjectHub(false, true);
              setUiMode('pro');
            }}
            className={`px-2.5 py-0.5 rounded-md text-[10.5px] font-semibold flex items-center gap-1.5 transition-all virgo-press ${
              !showProjectHub && uiMode === 'pro'
                ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] shadow-sm'
                : 'text-[var(--v-muted)] hover:text-[var(--v-text)]'
            }`}
            data-vtip-title="Pro Studio DAW"
            data-vtip-key="Tab"
            data-vtip-desc="Full multi-track timeline, Piano Roll, Console Mixer, Automation & Effects."
          >
            <Sliders className="w-3 h-3 text-[var(--v-primary-green)]" />
            <span>{t('pro_studio')}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setShowProjectHub(false, true);
              setUiMode('play');
            }}
            className={`px-2.5 py-0.5 rounded-md text-[10.5px] font-semibold flex items-center gap-1.5 transition-all virgo-press ${
              !showProjectHub && uiMode === 'play'
                ? 'virgo-cta-btn'
                : 'text-[var(--v-muted)] hover:text-[var(--v-text)]'
            }`}
            data-vtip-title="Play Mode Groovebox"
            data-vtip-key="Tab"
            data-vtip-desc="Guided instant Beat, Chord, and Melody studio for rapid sketching."
          >
            <Gamepad2 className="w-3 h-3" />
            <span>{t('play_mode')}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setShowProjectHub(false, false);
              setUiMode('vocal');
            }}
            className={`px-2.5 py-0.5 rounded-md text-[10.5px] font-semibold flex items-center gap-1.5 transition-all virgo-press ${
              !showProjectHub && uiMode === 'vocal'
                ? 'bg-gradient-to-r from-pink-500/30 to-purple-500/30 text-pink-200 border border-pink-400/50 shadow-sm'
                : 'text-pink-300 hover:bg-pink-500/15 hover:text-pink-200'
            }`}
            data-vtip-title="Vocal Studio Mode"
            data-vtip-desc="Switch to Virgo's built-in Vocal Studio mode for note-by-note singing synthesis, harmonies, and Sound Library saving."
          >
            <Mic className="w-3 h-3 text-[var(--v-support-pink)]" />
            <span className="hidden lg:inline">{isTr ? 'Vokal Stüdyo' : 'Vocal Studio'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setShowProjectHub(false, true);
              setUiMode('visualizer');
            }}
            className={`px-2.5 py-0.5 rounded-md text-[10.5px] font-semibold flex items-center gap-1.5 transition-all virgo-press ${
              !showProjectHub && uiMode === 'visualizer'
                ? 'bg-gradient-to-r from-sky-500/30 to-indigo-500/30 text-sky-200 border border-sky-400/50 shadow-sm'
                : 'text-sky-300 hover:bg-sky-500/15 hover:text-sky-200'
            }`}
            data-vtip-title="Visualizer Studio"
            data-vtip-desc="Turn your song into an audio- and MIDI-reactive music video with built-in generators, custom code scenes, and MP4 export."
          >
            <Film className="w-3 h-3 text-sky-400" />
            <span className="hidden lg:inline">{isTr ? 'Görselleştirici' : 'Visualizer'}</span>
          </button>
        </div>

        {/* Quick Command Palette Trigger (Ctrl+K) */}
        <button
          onClick={() => setShowCommandPalette(true)}
          className="hidden xl:flex items-center gap-1.5 px-2.5 py-0.5 rounded-md border border-[var(--v-border)] virgo-bg text-[10.5px] text-[var(--v-muted)] hover:text-[var(--v-text)] hover:border-[var(--v-primary-green)]/50 transition-all virgo-press"
          data-vtip-title="Command Palette"
          data-vtip-key="Ctrl+K"
          data-vtip-desc="Search and run any studio action, layout, or track preset instantly."
        >
          <Search className="w-3 h-3" />
          <span>{isTr ? 'Komutlar…' : 'Search…'}</span>
          <kbd className="text-[9.5px] font-mono px-1 rounded virgo-surface border border-[var(--v-border-soft)]">
            Ctrl+K
          </kbd>
        </button>
      </div>

      {/* Right: Update Badge + Settings + Native Window Controls */}
      <div className="flex items-center h-full virgo-no-drag justify-self-end">
        <input
          ref={importProjectInputRef}
          type="file"
          accept=".dawproject,.mid,.midi,.als,.flp"
          onChange={(e) => void handleImportExternalProject(e)}
          className="hidden"
        />

        {updateInfo?.updateAvailable && (
          <button
            onClick={() => {
              setUpdateError(null);
              setShowUpdatePopup(true);
            }}
            className="virgo-cta-btn mr-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold flex items-center gap-1"
            title={isTr ? `Yeni sürüm v${updateInfo.latestVersion} hazır` : `Update v${updateInfo.latestVersion} available`}
          >
            <ArrowUpCircle className="w-3 h-3" />
            <span>UPDATE</span>
          </button>
        )}

        <button
          onClick={() => openSettings('audio')}
          className="h-full px-2.5 flex items-center gap-1.5 text-[var(--v-muted)] hover:text-[var(--v-primary-yellow)] hover:bg-[var(--v-surface)] transition-colors"
          title={isTr ? 'Stüdyo Ayarları (Ctrl+,)' : 'Studio Settings (Ctrl+,)'}
        >
          <Settings className="w-3.5 h-3.5" />
          <span className="hidden sm:inline text-[10.5px]">{t('settings_btn')}</span>
        </button>

        {hasNativeControls && (
          <div className="flex items-center h-full ml-0.5 border-l border-[var(--v-border)]/60">
            <button
              onClick={() => void virgoBridge.windowMinimize()}
              className="h-full w-10 flex items-center justify-center text-[var(--v-muted)] hover:text-[var(--v-text)] hover:bg-[var(--v-surface)] transition-colors"
              title={isTr ? 'Küçült' : 'Minimize'}
              aria-label="Minimize"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => void virgoBridge.windowMaximizeToggle()}
              className="h-full w-10 flex items-center justify-center text-[var(--v-muted)] hover:text-[var(--v-text)] hover:bg-[var(--v-surface)] transition-colors"
              title={isMaximized ? (isTr ? 'Önceki Boyut' : 'Restore Down') : (isTr ? 'Ekranı Kapla' : 'Maximize')}
              aria-label={isMaximized ? 'Restore Down' : 'Maximize'}
            >
              {isMaximized ? <Copy className="w-3 h-3" /> : <Square className="w-3 h-3" />}
            </button>
            <button
              onClick={() => void virgoBridge.windowClose()}
              className="h-full w-10 flex items-center justify-center text-[var(--v-muted)] hover:text-white hover:bg-rose-600 transition-colors"
              title={isTr ? 'Kapat' : 'Close'}
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>

      {/* Update Modals */}
      <UpdateAvailableModal
        open={showUpdatePopup}
        updateInfo={updateInfo}
        iconId={iconId}
        isTr={isTr}
        updating={updating}
        updateError={updateError}
        onClose={() => setShowUpdatePopup(false)}
        onUpdateNow={() => void handleRunUpdate()}
        onOpenFullLog={() => {
          setShowUpdatePopup(false);
          void openChangelog();
        }}
      />

      <UpdateLogModal
        open={showChangelogModal}
        appVersion={appVersion}
        iconId={iconId}
        changelogText={changelogText}
        loading={changelogLoading}
        updateInfo={updateInfo}
        checkingUpdate={checkingUpdate}
        updating={updating}
        isTr={isTr}
        onClose={() => setShowChangelogModal(false)}
        onCheckUpdates={() => void runManualUpdateCheck(false)}
        onUpdateNow={() => void handleRunUpdate()}
      />
    </div>
  );
};
