import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUpCircle,
  Clock,
  Copy,
  FileText,
  Minus,
  Settings,
  Sparkles,
  Square,
  Trophy,
  X,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useDawStore } from '../store/useDawStore';
import { virgoBridge } from '../ipc/virgoBridge';
import { useI18n } from '../data/i18n';
import {
  UpdateAvailableModal,
  UpdateLogModal,
  VirgoUpdateInfo,
} from './UpdateDialogs';

type MenuKey = 'file' | 'edit' | 'view' | 'help' | null;

interface MenuItem {
  label: string;
  shortcut?: string;
  action: () => void;
  dividerBefore?: boolean;
  danger?: boolean;
}

export const VirgoTitleBar: React.FC = () => {
  const {
    project,
    iconId,
    uiMode,
    setUiMode,
    showInspector,
    setShowInspector,
    setShowProjectModal,
    setShowAnalyzerModal,
    setShowSettingsModal,
    setShowGuideModal,
    startTour,
    saveProject,
    undo,
    redo,
    splitSelectedClipAtPlayhead,
    duplicateSelectedClip,
    notify,
  } = useDawStore(
    useShallow((s) => ({
      project: s.project,
      iconId: s.iconId,
      uiMode: s.uiMode,
      setUiMode: s.setUiMode,
      showInspector: s.showInspector,
      setShowInspector: s.setShowInspector,
      setShowProjectModal: s.setShowProjectModal,
      setShowAnalyzerModal: s.setShowAnalyzerModal,
      setShowSettingsModal: s.setShowSettingsModal,
      setShowGuideModal: s.setShowGuideModal,
      startTour: s.startTour,
      saveProject: s.saveProject,
      undo: s.undo,
      redo: s.redo,
      splitSelectedClipAtPlayhead: s.splitSelectedClipAtPlayhead,
      duplicateSelectedClip: s.duplicateSelectedClip,
      notify: s.notify,
    }))
  );

  const [openMenu, setOpenMenu] = useState<MenuKey>(null);
  const [isMaximized, setIsMaximized] = useState(false);
  const [appVersion, setAppVersion] = useState<string>('2.0.0');
  const importProjectInputRef = useRef<HTMLInputElement | null>(null);
  const { lang, t } = useI18n();
  const isTr = lang === 'tr';
  const [updateInfo, setUpdateInfo] = useState<VirgoUpdateInfo | null>(null);
  const [showUpdatePopup, setShowUpdatePopup] = useState(false);
  const [showChangelogModal, setShowChangelogModal] = useState(false);
  const [changelogText, setChangelogText] = useState('');
  const [changelogLoading, setChangelogLoading] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const hasNativeControls = virgoBridge.isDesktop();

  const openChangelog = async () => {
    setShowChangelogModal(true);
    if (updateInfo?.changelog) {
      setChangelogText(updateInfo.changelog);
    }
    setChangelogLoading(true);
    try {
      const res = await virgoBridge.getChangelog();
      if (res?.changelog) setChangelogText(res.changelog);
    } catch {
      // keep existing
    } finally {
      setChangelogLoading(false);
    }
  };

  const runManualUpdateCheck = async (openPopupIfAvailable = false) => {
    if (!virgoBridge.isDesktop()) return;
    setCheckingUpdate(true);
    setUpdateError(null);
    try {
      const info = await virgoBridge.checkForUpdates();
      if (info && typeof info.updateAvailable === 'boolean') {
        setUpdateInfo(info);
        if (info.changelog) setChangelogText(info.changelog);
        if (openPopupIfAvailable && info.updateAvailable) {
          setShowUpdatePopup(true);
        }
      }
    } catch {
      // ignore network error
    } finally {
      setCheckingUpdate(false);
    }
  };

  useEffect(() => {
    const onOpenLog = () => void openChangelog();
    window.addEventListener('virgo-open-changelog', onOpenLog);
    return () => window.removeEventListener('virgo-open-changelog', onOpenLog);
  }, [updateInfo]);

  useEffect(() => {
    if (!virgoBridge.isDesktop()) return;
    virgoBridge.getAppVersion().then((v: string) => {
      if (v) setAppVersion(v);
    }).catch(() => {});

    const timer = window.setTimeout(() => {
      virgoBridge.checkForUpdates().then((info: any) => {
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
      }).catch(() => {});
    }, 1800);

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
    window.open(updateInfo.releaseUrl, '_blank', 'noopener,noreferrer');
    setShowUpdatePopup(false);
  };

  useEffect(() => {
    if (!virgoBridge.isDesktop()) return;
    virgoBridge.windowIsMaximized().then((m: boolean) => setIsMaximized(Boolean(m))).catch(() => {});
    const unsub = virgoBridge.onWindowMaximizedChange((m: boolean) => setIsMaximized(Boolean(m)));
    return () => {
      unsub();
    };
  }, []);

  useEffect(() => {
    if (!openMenu) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [openMenu]);

  const adjustZoom = (delta: number | 'reset') => {
    try {
      const cur = Number(localStorage.getItem('virgo_ui_zoom') || '1') || 1;
      const next = delta === 'reset' ? 1 : Math.max(0.8, Math.min(1.35, Number((cur + delta).toFixed(2))));
      localStorage.setItem('virgo_ui_zoom', String(next));
      void virgoBridge.setZoomFactor(next);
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
      notify(`External project import failed: ${err?.message || err}`, 'error');
    } finally {
      e.target.value = '';
    }
  };

  const menus: Record<Exclude<MenuKey, null>, MenuItem[]> = {
    file: [
      { label: t('menu_sessions'), shortcut: 'Ctrl+O', action: () => setShowProjectModal(true) },
      { label: t('menu_save'), shortcut: 'Ctrl+S', action: () => void saveProject() },
      {
        label: isTr ? 'Harici Proje İçe Aktar (.dawproject / .mid / .als / .flp)' : 'Import External Project (.dawproject / .mid / .als / .flp)',
        action: () => importProjectInputRef.current?.click(),
        dividerBefore: true,
      },
      { label: t('menu_export'), action: () => setShowAnalyzerModal(true), dividerBefore: true },
      { label: t('menu_open_folder'), action: () => void virgoBridge.openExportsFolder() },
      { label: t('menu_settings'), shortcut: 'Ctrl+,', action: () => setShowSettingsModal(true), dividerBefore: true },
      ...(hasNativeControls
        ? [{ label: t('menu_exit'), shortcut: 'Alt+F4', action: () => void virgoBridge.windowClose(), dividerBefore: true, danger: true }]
        : []),
    ],
    edit: [
      { label: t('menu_undo'), shortcut: 'Ctrl+Z', action: () => void undo() },
      { label: t('menu_redo'), shortcut: 'Ctrl+Y', action: () => void redo() },
      { label: t('menu_split'), shortcut: 'Ctrl+B', action: () => void splitSelectedClipAtPlayhead(), dividerBefore: true },
      { label: t('menu_duplicate'), shortcut: 'Ctrl+D', action: () => void duplicateSelectedClip() },
      {
        label: isTr ? 'Tempo / Ölçü Haritası & Take Comping' : 'Tempo / Meter Map & Take Comping',
        action: () => window.dispatchEvent(new CustomEvent('virgo-open-comp-tempo')),
        dividerBefore: true,
      },
      { label: t('menu_prefs'), shortcut: 'Ctrl+,', action: () => setShowSettingsModal(true), dividerBefore: true },
    ],
    view: [
      { label: uiMode === 'pro' ? t('menu_switch_play') : t('menu_switch_pro'), shortcut: 'Tab', action: () => setUiMode(uiMode === 'pro' ? 'play' : 'pro') },
      { label: showInspector ? t('menu_hide_inspector') : t('menu_show_inspector'), shortcut: 'I', action: () => setShowInspector(!showInspector) },
      {
        label: isTr ? 'Virgo AI Prodüktör Çalışma Alanı' : 'Virgo AI Producer Workspace',
        action: () => window.dispatchEvent(new CustomEvent('virgo-open-ai-producer')),
        dividerBefore: true,
      },
      {
        label: isTr ? '20 Dakikada İlk Şarkın Görevi' : '20-Minute First Song Mission',
        action: () => window.dispatchEvent(new CustomEvent('virgo-open-mission')),
      },
      { label: t('menu_zoom_in'), shortcut: '+10%', action: () => adjustZoom(0.1), dividerBefore: true },
      { label: t('menu_zoom_out'), shortcut: '-10%', action: () => adjustZoom(-0.1) },
      { label: t('menu_zoom_reset'), shortcut: '100%', action: () => adjustZoom('reset') },
    ],
    help: [
      { label: t('menu_tour'), action: () => startTour(uiMode === 'play' ? 'play' : 'pro') },
      {
        label: isTr ? '20 Dakikada İlk Şarkın Rehberi' : 'Guided Mission: First Song in 20 Min',
        action: () => window.dispatchEvent(new CustomEvent('virgo-open-mission')),
      },
      { label: t('menu_guidebook'), shortcut: 'F1', action: () => setShowGuideModal(true) },
      { label: isTr ? 'Güncelleme Günlüğü' : 'Update Log', action: () => void openChangelog(), dividerBefore: true },
      ...(hasNativeControls
        ? [{ label: isTr ? 'Güncellemeleri Denetle' : 'Check for Updates', action: () => void runManualUpdateCheck(true) }]
        : []),
      { label: t('menu_audio_settings'), shortcut: 'Ctrl+,', action: () => setShowSettingsModal(true), dividerBefore: true },
    ],
  };

  const menuLabels: Record<Exclude<MenuKey, null>, string> = {
    file: t('menu_file'),
    edit: t('menu_edit'),
    view: t('menu_view'),
    help: t('menu_help'),
  };

  return (
    <div
      data-tauri-drag-region
      className="h-9 shrink-0 select-none flex items-center justify-between bg-[#08060f] border-b border-[var(--v-border)]/80 text-[11px] relative z-40 virgo-drag"
      onDoubleClick={() => void virgoBridge.windowMaximizeToggle()}
    >
      {/* Left: Virgo Brand Emblem + Custom Menu Bar */}
      <div className="flex items-center h-full pl-2.5 gap-2 virgo-no-drag" ref={menuRef}>
        <button
          onClick={() => setShowSettingsModal(true)}
          className="flex items-center gap-1.5 pr-2 border-r border-[var(--v-border)]/70 hover:opacity-90 transition-opacity"
          title="Virgo Studio Settings"
        >
          <img
            src={`./icons/${iconId}.svg`}
            alt="Virgo"
            className="w-4 h-4 rounded"
          />
          <span className="font-bold tracking-wider text-[10.5px] bg-gradient-to-r from-[var(--v-primary-green)] via-[var(--v-primary-yellow)] to-[var(--v-support-pink)] bg-clip-text text-transparent">
            VIRGO STUDIO
          </span>
          <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-white/5 text-[var(--v-primary-green)] border border-[var(--v-primary-green)]/30">
            v{appVersion}
          </span>
        </button>

        {/* Custom Virgo Menus */}
        <nav className="flex items-center gap-0.5">
          {(['file', 'edit', 'view', 'help'] as const).map((key) => {
            const active = openMenu === key;
            return (
              <div key={key} className="relative">
                <button
                  onClick={() => setOpenMenu(active ? null : key)}
                  onMouseEnter={() => {
                    if (openMenu) setOpenMenu(key);
                  }}
                  className={`px-2 py-1 rounded text-[11px] capitalize transition-colors ${
                    active
                      ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)]'
                      : 'text-[var(--v-muted)] hover:text-white hover:bg-white/5'
                  }`}
                >
                  {menuLabels[key]}
                </button>

                {active && (
                  <div className="absolute left-0 top-full mt-1 w-56 rounded-md virgo-panel border border-[var(--v-border)] shadow-2xl py-1 z-50">
                    {menus[key].map((item, idx) => (
                      <React.Fragment key={idx}>
                        {item.dividerBefore && <div className="my-1 border-t border-[var(--v-border)]/70" />}
                        <button
                          onClick={() => {
                            setOpenMenu(null);
                            item.action();
                          }}
                          className={`w-full px-3 py-1.5 text-left flex items-center justify-between text-[11px] transition-colors ${
                            item.danger
                              ? 'text-rose-300 hover:bg-rose-500/20 hover:text-rose-100'
                              : 'text-slate-200 hover:bg-[var(--v-elevated)] hover:text-[var(--v-primary-yellow)]'
                          }`}
                        >
                          <span>{item.label}</span>
                          {item.shortcut && (
                            <span className="text-[10px] font-mono text-[var(--v-muted)]">{item.shortcut}</span>
                          )}
                        </button>
                      </React.Fragment>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </nav>
      </div>

      {/* Center: Draggable Active Session Pill */}
      <div className="hidden md:flex items-center gap-2 text-[10.5px] font-mono text-[var(--v-muted)] pointer-events-none truncate px-4">
        {project ? (
          <>
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--v-primary-green)] shadow-[0_0_6px_var(--v-primary-green)]" />
            <span className="text-slate-200 font-medium truncate max-w-[260px]">{project.name}</span>
            <span className="opacity-40">·</span>
            <span className="text-[var(--v-primary-yellow)]">{project.transport.bpm} BPM</span>
            <span className="opacity-40">·</span>
            <span>
              {project.transport.key} {project.transport.scale}
            </span>
          </>
        ) : (
          <span>Virgo Studio</span>
        )}
      </div>

      {/* Right: UPDATE READY Badge + Quick Tools + Native-Style Custom Window Controls */}
      <div className="flex items-center h-full virgo-no-drag">
        <input
          ref={importProjectInputRef}
          type="file"
          accept=".dawproject,.mid,.midi,.als,.flp"
          onChange={(e) => void handleImportExternalProject(e)}
          className="hidden"
        />

        <button
          onClick={() => window.dispatchEvent(new CustomEvent('virgo-open-ai-producer'))}
          className="h-full px-2 flex items-center gap-1 text-emerald-300 hover:text-emerald-100 hover:bg-emerald-500/15 transition-colors"
          title="Virgo AI Producer (Transactional Dry/Wet Sandbox)"
        >
          <Sparkles className="w-3.5 h-3.5" />
          <span className="hidden lg:inline text-[10.5px] font-medium">AI Producer</span>
        </button>

        <button
          onClick={() => window.dispatchEvent(new CustomEvent('virgo-open-comp-tempo'))}
          className="h-full px-2 flex items-center gap-1 text-amber-300 hover:text-amber-100 hover:bg-amber-500/15 transition-colors"
          title="Dynamic Tempo/Meter Map & Multi-Take Swipe Comping"
        >
          <Clock className="w-3.5 h-3.5" />
        </button>

        <button
          onClick={() => window.dispatchEvent(new CustomEvent('virgo-open-mission'))}
          className="h-full px-2 flex items-center gap-1 text-[var(--v-primary-yellow)] hover:text-white hover:bg-white/5 transition-colors"
          title="Guided Mission: First Full Song in 20 Minutes"
        >
          <Trophy className="w-3.5 h-3.5" />
        </button>
        {updateInfo?.updateAvailable && (
          <button
            onClick={() => {
              setUpdateError(null);
              setShowUpdatePopup(true);
            }}
            className="virgo-cta-btn mr-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold flex items-center gap-1 transition-all"
            title={isTr ? `Yeni sürüm v${updateInfo.latestVersion} hazır — detayları görmek için tıkla` : `Update v${updateInfo.latestVersion} is ready — click to view what's new & update`}
          >
            <ArrowUpCircle className="w-3 h-3" />
            <span>UPDATE READY</span>
          </button>
        )}

        <button
          onClick={() => void openChangelog()}
          className="h-full px-2 flex items-center gap-1 text-[var(--v-muted)] hover:text-white hover:bg-white/5 transition-colors"
          title={isTr ? 'Güncelleme Günlüğü (Neler Eklendi / Düzeltildi)' : 'Update Log (Changelog — Added, Changed & Fixed)'}
        >
          <FileText className="w-3.5 h-3.5" />
        </button>

        <button
          onClick={() => setShowSettingsModal(true)}
          className="h-full px-2.5 flex items-center gap-1 text-[var(--v-muted)] hover:text-[var(--v-primary-yellow)] hover:bg-white/5 transition-colors"
          title={isTr ? 'Stüdyo Ayarları — Ses Aygıtları, Tercihler ve Temalar (Ctrl+,)' : 'Studio Settings — Audio Devices, Preferences & Themes (Ctrl+,)'}
        >
          <Settings className="w-3.5 h-3.5" />
          <span className="hidden sm:inline text-[10.5px]">{t('settings_btn')}</span>
        </button>

        {hasNativeControls && (
          <div className="flex items-center h-full ml-1 border-l border-[var(--v-border)]/60">
            <button
              onClick={() => void virgoBridge.windowMinimize()}
              className="h-full w-11 flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/10 transition-colors"
              title={isTr ? 'Küçült' : 'Minimize'}
              aria-label="Minimize"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => void virgoBridge.windowMaximizeToggle()}
              className="h-full w-11 flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/10 transition-colors"
              title={isMaximized ? (isTr ? 'Önceki Boyut' : 'Restore Down') : (isTr ? 'Ekranı Kapla' : 'Maximize')}
              aria-label={isMaximized ? 'Restore Down' : 'Maximize'}
            >
              {isMaximized ? <Copy className="w-3 h-3" /> : <Square className="w-3 h-3" />}
            </button>
            <button
              onClick={() => void virgoBridge.windowClose()}
              className="h-full w-11 flex items-center justify-center text-slate-400 hover:text-white hover:bg-rose-600 transition-colors"
              title={isTr ? 'Kapat' : 'Close'}
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>

      {/* Startup / On-Demand Update Available Popup */}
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

      {/* Full Update Log (Changelog) Modal */}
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
