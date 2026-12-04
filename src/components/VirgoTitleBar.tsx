import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUpCircle,
  Copy,
  FileText,
  Minus,
  Settings,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import { useDawStore } from '../store/useDawStore';
import { useI18n } from '../data/i18n';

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
  } = useDawStore();

  const [openMenu, setOpenMenu] = useState<MenuKey>(null);
  const [isMaximized, setIsMaximized] = useState(false);
  const [appVersion, setAppVersion] = useState<string>('1.11.0');
  const { lang, t } = useI18n();
  const isTr = lang === 'tr';
  const [updateInfo, setUpdateInfo] = useState<{
    currentVersion: string;
    latestVersion: string;
    updateAvailable: boolean;
    summary?: string;
    changelog?: string;
  } | null>(null);
  const [showUpdatePopup, setShowUpdatePopup] = useState(false);
  const [showChangelogModal, setShowChangelogModal] = useState(false);
  const [changelogText, setChangelogText] = useState('');
  const menuRef = useRef<HTMLDivElement | null>(null);

  const desktop = typeof window !== 'undefined' ? (window as any).aetherDesktop : null;
  const hasNativeControls = Boolean(desktop?.windowClose);

  const openChangelog = async () => {
    setShowChangelogModal(true);
    if (updateInfo?.changelog) {
      setChangelogText(updateInfo.changelog);
    }
    try {
      const res = await desktop?.getChangelog?.();
      if (res?.changelog) setChangelogText(res.changelog);
    } catch {
      // keep existing
    }
  };

  useEffect(() => {
    const onOpenLog = () => void openChangelog();
    window.addEventListener('virgo-open-changelog', onOpenLog);
    return () => window.removeEventListener('virgo-open-changelog', onOpenLog);
  }, [updateInfo]);

  useEffect(() => {
    if (!desktop) return;
    desktop.getAppVersion?.().then((v: string) => {
      if (v) setAppVersion(v);
    }).catch(() => {});

    const timer = window.setTimeout(() => {
      desktop.checkForUpdates?.().then((info: any) => {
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
  }, [desktop]);

  const handleRunUpdate = async () => {
    if (!desktop?.runUpdate || !updateInfo) return;
    setShowUpdatePopup(false);
    await desktop.runUpdate();
  };

  useEffect(() => {
    if (!desktop?.windowIsMaximized) return;
    desktop.windowIsMaximized().then((m: boolean) => setIsMaximized(Boolean(m))).catch(() => {});
    const unsub = desktop.onWindowMaximizedChange?.((m: boolean) => setIsMaximized(Boolean(m)));
    return () => {
      if (typeof unsub === 'function') unsub();
    };
  }, [desktop]);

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
      desktop?.setZoomFactor?.(next);
    } catch {
      // ignore
    }
  };

  const menus: Record<Exclude<MenuKey, null>, MenuItem[]> = {
    file: [
      { label: t('menu_sessions'), shortcut: 'Ctrl+O', action: () => setShowProjectModal(true) },
      { label: t('menu_save'), shortcut: 'Ctrl+S', action: () => void saveProject() },
      { label: t('menu_export'), action: () => setShowAnalyzerModal(true), dividerBefore: true },
      { label: t('menu_open_folder'), action: () => desktop?.openExportsFolder?.() },
      { label: t('menu_settings'), shortcut: 'Ctrl+,', action: () => setShowSettingsModal(true), dividerBefore: true },
      ...(hasNativeControls
        ? [{ label: t('menu_exit'), shortcut: 'Alt+F4', action: () => desktop?.windowClose?.(), dividerBefore: true, danger: true }]
        : []),
    ],
    edit: [
      { label: t('menu_undo'), shortcut: 'Ctrl+Z', action: () => void undo() },
      { label: t('menu_redo'), shortcut: 'Ctrl+Y', action: () => void redo() },
      { label: t('menu_split'), shortcut: 'Ctrl+B', action: () => void splitSelectedClipAtPlayhead(), dividerBefore: true },
      { label: t('menu_duplicate'), shortcut: 'Ctrl+D', action: () => void duplicateSelectedClip() },
      { label: t('menu_prefs'), shortcut: 'Ctrl+,', action: () => setShowSettingsModal(true), dividerBefore: true },
    ],
    view: [
      { label: uiMode === 'pro' ? t('menu_switch_play') : t('menu_switch_pro'), shortcut: 'Tab', action: () => setUiMode(uiMode === 'pro' ? 'play' : 'pro') },
      { label: showInspector ? t('menu_hide_inspector') : t('menu_show_inspector'), shortcut: 'I', action: () => setShowInspector(!showInspector) },
      { label: t('menu_zoom_in'), shortcut: '+10%', action: () => adjustZoom(0.1), dividerBefore: true },
      { label: t('menu_zoom_out'), shortcut: '-10%', action: () => adjustZoom(-0.1) },
      { label: t('menu_zoom_reset'), shortcut: '100%', action: () => adjustZoom('reset') },
      ...(desktop?.openDevTools
        ? [{ label: t('menu_devtools'), action: () => desktop.openDevTools(), dividerBefore: true }]
        : []),
    ],
    help: [
      { label: t('menu_tour'), action: () => startTour(uiMode === 'play' ? 'play' : 'pro') },
      { label: t('menu_guidebook'), shortcut: 'F1', action: () => setShowGuideModal(true) },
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
      className="h-9 shrink-0 select-none flex items-center justify-between bg-[#08060f] border-b border-[var(--v-border)]/80 text-[11px] relative z-40 virgo-drag"
      onDoubleClick={() => desktop?.windowMaximizeToggle?.()}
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

      {/* Right: UPDATE READY Badge + Quick Settings + Native-Style Custom Window Controls */}
      <div className="flex items-center h-full virgo-no-drag">
        {updateInfo?.updateAvailable && (
          <button
            onClick={() => setShowUpdatePopup(true)}
            className="mr-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold bg-gradient-to-r from-[var(--v-primary-green)] to-[var(--v-primary-yellow)] text-black hover:brightness-110 flex items-center gap-1 shadow-[0_0_12px_rgba(74,222,128,0.45)] animate-pulse transition-all"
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
              onClick={() => desktop.windowMinimize()}
              className="h-full w-11 flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/10 transition-colors"
              title={isTr ? 'Küçült' : 'Minimize'}
              aria-label="Minimize"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => desktop.windowMaximizeToggle()}
              className="h-full w-11 flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/10 transition-colors"
              title={isMaximized ? (isTr ? 'Önceki Boyut' : 'Restore Down') : (isTr ? 'Ekranı Kapla' : 'Maximize')}
              aria-label={isMaximized ? 'Restore Down' : 'Maximize'}
            >
              {isMaximized ? <Copy className="w-3 h-3" /> : <Square className="w-3 h-3" />}
            </button>
            <button
              onClick={() => desktop.windowClose()}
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
      {showUpdatePopup && updateInfo?.updateAvailable &&
        createPortal(
          <div className="fixed inset-0 z-[9990] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="virgo-panel border border-[var(--v-primary-green)]/60 rounded-xl w-full max-w-lg overflow-hidden shadow-2xl">
              <div className="px-4 py-3 border-b border-[var(--v-border)] flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-[var(--v-primary-yellow)]" />
                  <div>
                    <div className="text-sm font-bold text-white">
                      {isTr ? 'Virgo Studio Güncellemesi Hazır!' : 'Virgo Studio Update Available!'}
                    </div>
                    <div className="text-[11px] font-mono text-[var(--v-primary-green)]">
                      v{updateInfo.currentVersion} → v{updateInfo.latestVersion}
                    </div>
                  </div>
                </div>
                <button
                  onClick={() => setShowUpdatePopup(false)}
                  className="text-[var(--v-muted)] hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="p-4 space-y-3">
                <p className="text-xs text-[var(--v-muted)] leading-relaxed">
                  {isTr
                    ? 'Projeleriniz, özel sesleriniz ve ayarlarınız korunarak Virgo Studio otomatik olarak güncellenir.'
                    : 'Your projects, custom SoundFonts, voicebanks, and settings are preserved automatically when updating.'}
                </p>
                {updateInfo.summary && (
                  <div className="max-h-56 overflow-y-auto virgo-bg border border-[var(--v-border)] rounded-lg p-3 text-[11px] text-slate-200 whitespace-pre-wrap font-sans leading-relaxed">
                    {updateInfo.summary}
                  </div>
                )}
                <div className="flex items-center justify-between gap-2 pt-1">
                  <button
                    onClick={() => {
                      setShowUpdatePopup(false);
                      void openChangelog();
                    }}
                    className="studio-btn text-xs"
                  >
                    <FileText className="w-3.5 h-3.5" /> {isTr ? 'Tüm Güncelleme Günlüğü' : 'Full Update Log'}
                  </button>
                  <div className="flex items-center gap-2">
                    <button onClick={() => setShowUpdatePopup(false)} className="studio-btn text-xs">
                      {isTr ? 'Daha Sonra' : 'Later'}
                    </button>
                    <button
                      onClick={() => void handleRunUpdate()}
                      className="px-3 py-1.5 rounded text-xs font-bold bg-gradient-to-r from-[var(--v-primary-green)] to-[var(--v-primary-yellow)] text-black hover:brightness-110 flex items-center gap-1.5"
                    >
                      <ArrowUpCircle className="w-3.5 h-3.5" /> {isTr ? 'Şimdi Güncelle' : 'Update Now'}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Full Update Log (Changelog) Modal */}
      {showChangelogModal &&
        createPortal(
          <div className="fixed inset-0 z-[9990] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="virgo-panel border border-[var(--v-border)] rounded-xl w-full max-w-2xl h-[75vh] flex flex-col overflow-hidden shadow-2xl">
              <div className="px-4 py-3 border-b border-[var(--v-border)] flex items-center justify-between shrink-0">
                <div className="flex items-center gap-2">
                  <FileText className="w-4 h-4 text-[var(--v-primary-yellow)]" />
                  <div>
                    <div className="text-sm font-bold text-white">
                      {isTr ? 'Virgo Studio · Güncelleme Günlüğü' : 'Virgo Studio · Update Log'}
                    </div>
                    <div className="text-[10px] font-mono text-[var(--v-muted)]">
                      {isTr ? `Yüklü Sürüm: v${appVersion}` : `Installed: v${appVersion}`}
                    </div>
                  </div>
                </div>
                <button
                  onClick={() => setShowChangelogModal(false)}
                  className="text-[var(--v-muted)] hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="flex-1 overflow-y-auto p-5 space-y-3 text-xs text-slate-200 leading-relaxed whitespace-pre-wrap">
                {changelogText || (isTr ? 'Güncelleme günlüğü yükleniyor...' : 'Loading CHANGELOG.md...')}
              </div>
              <div className="px-4 py-2.5 border-t border-[var(--v-border)] flex items-center justify-end gap-2 shrink-0 bg-black/20">
                {updateInfo?.updateAvailable && (
                  <button
                    onClick={() => void handleRunUpdate()}
                    className="px-3 py-1.5 rounded text-xs font-bold bg-gradient-to-r from-[var(--v-primary-green)] to-[var(--v-primary-yellow)] text-black hover:brightness-110 flex items-center gap-1.5"
                  >
                    <ArrowUpCircle className="w-3.5 h-3.5" /> {isTr ? `v${updateInfo.latestVersion} Kur` : `Install v${updateInfo.latestVersion}`}
                  </button>
                )}
                <button onClick={() => setShowChangelogModal(false)} className="studio-btn text-xs">
                  {isTr ? 'Kapat' : 'Close'}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};
