import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUpCircle,
  Copy,
  Minus,
  Settings,
  Square,
  X,
} from 'lucide-react';
import { useDawStore } from '../store/useDawStore';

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
  const [appVersion, setAppVersion] = useState<string>('1.2.0');
  const [updateInfo, setUpdateInfo] = useState<{
    currentVersion: string;
    latestVersion: string;
    updateAvailable: boolean;
  } | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const desktop = typeof window !== 'undefined' ? (window as any).aetherDesktop : null;
  const hasNativeControls = Boolean(desktop?.windowClose);

  useEffect(() => {
    if (!desktop) return;
    desktop.getAppVersion?.().then((v: string) => {
      if (v) setAppVersion(v);
    }).catch(() => {});

    const timer = window.setTimeout(() => {
      desktop.checkForUpdates?.().then((info: any) => {
        if (info && typeof info.updateAvailable === 'boolean') {
          setUpdateInfo(info);
        }
      }).catch(() => {});
    }, 2000);

    return () => window.clearTimeout(timer);
  }, [desktop]);

  const handleRunUpdate = async () => {
    if (!desktop?.runUpdate || !updateInfo) return;
    const ok = window.confirm(
      `Update Virgo DAW from v${updateInfo.currentVersion} to v${updateInfo.latestVersion}?\n\nYour projects, voicebanks, and SoundFonts are preserved. Virgo DAW will close, pull the update, rebuild, and relaunch.`
    );
    if (!ok) return;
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
      { label: 'Sessions & New Project…', action: () => setShowProjectModal(true) },
      { label: 'Save Project', shortcut: 'Ctrl+S', action: () => void saveProject() },
      { label: 'Mix Analyzer & Export…', action: () => setShowAnalyzerModal(true), dividerBefore: true },
      { label: 'Open Projects Folder', action: () => desktop?.openExportsFolder?.() },
      { label: 'Studio Settings…', shortcut: 'Ctrl+,', action: () => setShowSettingsModal(true), dividerBefore: true },
      ...(hasNativeControls
        ? [{ label: 'Exit Virgo DAW', shortcut: 'Alt+F4', action: () => desktop?.windowClose?.(), dividerBefore: true, danger: true }]
        : []),
    ],
    edit: [
      { label: 'Undo', shortcut: 'Ctrl+Z', action: () => void undo() },
      { label: 'Redo', shortcut: 'Ctrl+Y', action: () => void redo() },
      { label: 'Split Clip at Playhead', shortcut: 'Ctrl+B', action: () => void splitSelectedClipAtPlayhead(), dividerBefore: true },
      { label: 'Duplicate Selected Clip', shortcut: 'Ctrl+D', action: () => void duplicateSelectedClip() },
      { label: 'Audio & Studio Preferences…', shortcut: 'Ctrl+,', action: () => setShowSettingsModal(true), dividerBefore: true },
    ],
    view: [
      { label: uiMode === 'pro' ? 'Switch to Play Mode' : 'Switch to Pro Studio', action: () => setUiMode(uiMode === 'pro' ? 'play' : 'pro') },
      { label: showInspector ? 'Hide Right Inspector' : 'Show Right Inspector', action: () => setShowInspector(!showInspector) },
      { label: 'Zoom In UI', shortcut: '+10%', action: () => adjustZoom(0.1), dividerBefore: true },
      { label: 'Zoom Out UI', shortcut: '-10%', action: () => adjustZoom(-0.1) },
      { label: 'Reset UI Zoom', shortcut: '100%', action: () => adjustZoom('reset') },
      ...(desktop?.openDevTools
        ? [{ label: 'Toggle Developer Tools', action: () => desktop.openDevTools(), dividerBefore: true }]
        : []),
    ],
    help: [
      { label: 'Interactive Spotlight Tour', action: () => startTour(uiMode === 'play' ? 'play' : 'pro') },
      { label: 'Virgo DAW Guidebook', action: () => setShowGuideModal(true) },
      { label: 'Audio Devices & Settings…', action: () => setShowSettingsModal(true), dividerBefore: true },
    ],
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
          title="Virgo DAW Studio Settings"
        >
          <img
            src={`./icons/${iconId}.svg`}
            alt="Virgo"
            className="w-4 h-4 rounded"
          />
          <span className="font-bold tracking-wider text-[10.5px] bg-gradient-to-r from-[var(--v-primary-green)] via-[var(--v-primary-yellow)] to-[var(--v-support-pink)] bg-clip-text text-transparent">
            VIRGO DAW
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
                  {key}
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
          <span>Virgo Constellation Studio</span>
        )}
      </div>

      {/* Right: Update Pill + Quick Settings + Native-Style Custom Window Controls */}
      <div className="flex items-center h-full virgo-no-drag">
        {updateInfo?.updateAvailable && (
          <button
            onClick={() => void handleRunUpdate()}
            className="mr-1.5 px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-gradient-to-r from-[var(--v-primary-green)] to-[var(--v-primary-yellow)] text-black hover:brightness-110 flex items-center gap-1 shadow-[0_0_10px_rgba(74,222,128,0.4)] transition-all"
            title={`New version v${updateInfo.latestVersion} is available — click to update!`}
          >
            <ArrowUpCircle className="w-3 h-3" />
            <span>Update v{updateInfo.latestVersion}</span>
          </button>
        )}

        <button
          onClick={() => setShowSettingsModal(true)}
          className="h-full px-2.5 flex items-center gap-1 text-[var(--v-muted)] hover:text-[var(--v-primary-yellow)] hover:bg-white/5 transition-colors"
          title="Studio Settings — Audio Devices, Preferences & Themes (Ctrl+,)"
        >
          <Settings className="w-3.5 h-3.5" />
          <span className="hidden sm:inline text-[10.5px]">Settings</span>
        </button>

        {hasNativeControls && (
          <div className="flex items-center h-full ml-1 border-l border-[var(--v-border)]/60">
            <button
              onClick={() => desktop.windowMinimize()}
              className="h-full w-11 flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/10 transition-colors"
              title="Minimize"
              aria-label="Minimize"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => desktop.windowMaximizeToggle()}
              className="h-full w-11 flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/10 transition-colors"
              title={isMaximized ? 'Restore Down' : 'Maximize'}
              aria-label={isMaximized ? 'Restore Down' : 'Maximize'}
            >
              {isMaximized ? <Copy className="w-3 h-3" /> : <Square className="w-3 h-3" />}
            </button>
            <button
              onClick={() => desktop.windowClose()}
              className="h-full w-11 flex items-center justify-center text-slate-400 hover:text-white hover:bg-rose-600 transition-colors"
              title="Close"
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
