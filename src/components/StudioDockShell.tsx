import React, { useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Columns2,
  ExternalLink,
  GripVertical,
  LayoutList,
  Layers,
  Lock,
  Music2,
  Rows2,
  Sliders,
  Unlock,
  X,
} from 'lucide-react';
import { DockZone, StudioPanelId, useDragStore } from '../store/useDragStore';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { useDawStore } from '../store/useDawStore';
import { STUDIO_PANEL_META, StudioPanelContent } from './StudioPanelRegistry';
import { FloatingPanelWindow } from './FloatingPanelWindow';
import { ArrangementView } from './ArrangementView';
import { QuickToolsRail } from './QuickToolsRail';

type DropTargetChoice =
  | { zone: DockZone; slot: 'primary' | 'secondary' }
  | { zone: 'floating' }
  | null;

/**
 * Photoshop + Unreal/Unity Collapsible Studio Dock Shell.
 * - Slim Photoshop-style icon rails on Left, Right, and Bottom edges (all collapsible).
 * - Drag ANY panel icon/header between Left, Right, and Bottom docks, OR stack 2 panels vertically
 *   inside Left or Right dock (e.g. Instruments on top + SFX Samples below) so panels never crowd each other out!
 * - Undock any panel into a draggable, resizable floating window.
 * - Tiny Layout Lock button prevents accidentally moving/reordering docked panels while keeping
 *   floating windows and collapse/expand toggles free to use!
 */
export const StudioDockShell: React.FC = () => {
  const docks = useWorkspaceStore((s) => s.docks);
  const floatingWindows = useWorkspaceStore((s) => s.floatingWindows);
  const layoutLocked = useWorkspaceStore((s) => s.layoutLocked);
  const toggleLayoutLocked = useWorkspaceStore((s) => s.toggleLayoutLocked);
  const togglePanel = useWorkspaceStore((s) => s.togglePanel);
  const setDockOpen = useWorkspaceStore((s) => s.setDockOpen);
  const setDockSize = useWorkspaceStore((s) => s.setDockSize);
  const setDockSplitRatio = useWorkspaceStore((s) => s.setDockSplitRatio);
  const setSecondaryPanel = useWorkspaceStore((s) => s.setSecondaryPanel);
  const movePanelToDock = useWorkspaceStore((s) => s.movePanelToDock);
  const undockPanel = useWorkspaceStore((s) => s.undockPanel);
  const quickToolsPosition = useWorkspaceStore((s) => s.quickToolsPosition);

  const workspaceLayout = useDawStore((s) => s.workspaceLayout);
  const setWorkspaceLayout = useDawStore((s) => s.setWorkspaceLayout);
  const toggleWorkspaceFocus = useDawStore((s) => s.toggleWorkspaceFocus);
  const showChannelRack = useDawStore((s) => s.showChannelRack);
  const setShowChannelRack = useDawStore((s) => s.setShowChannelRack);
  const notify = useDawStore((s) => s.notify);

  const activeDrag = useDragStore((s) => s.active);
  const isDraggingPanel = activeDrag?.payload.kind === 'panel';

  const [hoveredDrop, setHoveredDrop] = useState<DropTargetChoice>(null);
  const centerRef = useRef<HTMLDivElement | null>(null);
  const leftStackRef = useRef<HTMLDivElement | null>(null);
  const rightStackRef = useRef<HTMLDivElement | null>(null);

  // Tactile Panel Drag (from ANY icon rail button or panel header grip!)
  const startPanelDrag = (
    e: React.MouseEvent,
    panelId: StudioPanelId,
    fromZone: DockZone
  ) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button[data-no-drag="1"]')) return;
    if (layoutLocked) return; // Respect Dock Layout Lock!

    const startX = e.clientX;
    const startY = e.clientY;
    let dragging = false;
    const meta = STUDIO_PANEL_META[panelId];

    const resolveDropTarget = (clientX: number, clientY: number): DropTargetChoice => {
      const el = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
      const dropEl = el?.closest('[data-panel-drop]') as HTMLElement | null;
      if (dropEl) {
        const val = dropEl.getAttribute('data-panel-drop');
        if (val === 'left-primary') return { zone: 'left', slot: 'primary' };
        if (val === 'left-secondary') return { zone: 'left', slot: 'secondary' };
        if (val === 'right-primary') return { zone: 'right', slot: 'primary' };
        if (val === 'right-secondary') return { zone: 'right', slot: 'secondary' };
        if (val === 'bottom-primary') return { zone: 'bottom', slot: 'primary' };
        if (val === 'undock') return { zone: 'floating' };
      }
      // Edge fallbacks for effortless snapping
      const w = window.innerWidth;
      const h = window.innerHeight;
      if (clientX < 84) return { zone: 'left', slot: 'primary' };
      if (clientX > w - 84) return { zone: 'right', slot: 'primary' };
      if (clientY > h - 96) return { zone: 'bottom', slot: 'primary' };
      return { zone: 'floating' };
    };

    const hintForTarget = (t: DropTargetChoice): { hint: string; valid: boolean } => {
      if (!t) return { hint: 'Drag to any dock or center to undock', valid: false };
      if (t.zone === 'floating') return { hint: 'Release to Undock as Floating Window', valid: true };
      if (t.slot === 'secondary') {
        return {
          hint: `Stack below ${t.zone === 'left' ? 'Left' : 'Right'} Dock (both stay open!)`,
          valid: true,
        };
      }
      return {
        hint: `Dock to ${t.zone === 'left' ? 'Left' : t.zone === 'right' ? 'Right' : 'Bottom'} Rail`,
        valid: true,
      };
    };

    const onMove = (me: MouseEvent) => {
      if (!dragging && Math.hypot(me.clientX - startX, me.clientY - startY) < 7) return;
      const target = resolveDropTarget(me.clientX, me.clientY);
      setHoveredDrop(target);
      const { hint, valid } = hintForTarget(target);
      if (!dragging) {
        dragging = true;
        useDragStore.getState().startDrag({
          payload: { kind: 'panel', panelId, fromZone },
          title: meta.title,
          subtitle: 'Studio Panel',
          badge: fromZone.toUpperCase(),
          accent: meta.accent,
          x: me.clientX,
          y: me.clientY,
          hint,
          validDrop: valid,
        });
      } else {
        useDragStore.getState().moveDrag(me.clientX, me.clientY, hint, valid);
      }
    };

    const onUp = (ue: MouseEvent) => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (!dragging) return;
      const target = resolveDropTarget(ue.clientX, ue.clientY);
      setHoveredDrop(null);
      useDragStore.getState().endDrag();
      if (!target) return;

      if (target.zone === 'floating') {
        undockPanel(panelId, Math.round(ue.clientX - 180), Math.round(ue.clientY - 24));
        notify(`Undocked "${meta.title}" as floating window`, 'ui');
      } else {
        movePanelToDock(panelId, target.zone, target.slot === 'secondary');
        notify(
          target.slot === 'secondary'
            ? `Stacked "${meta.title}" in ${target.zone} dock`
            : `Docked "${meta.title}" to ${target.zone} rail`,
          'ui'
        );
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Horizontal Side Dock Resize
  const startSideResize = (zone: 'left' | 'right', e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const origW = docks[zone].size;
    const onMove = (me: MouseEvent) => {
      const dx = me.clientX - startX;
      setDockSize(zone, zone === 'left' ? origW + dx : origW - dx);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Vertical Split-Stack Resize (between top & bottom stacked panels in Left or Right dock)
  const startStackSplitResize = (zone: 'left' | 'right', e: React.MouseEvent) => {
    e.preventDefault();
    const container = zone === 'left' ? leftStackRef.current : rightStackRef.current;
    const totalH = Math.max(200, container?.clientHeight || 500);
    const startY = e.clientY;
    const startRatio = docks[zone].splitRatio;
    const onMove = (me: MouseEvent) => {
      const dy = me.clientY - startY;
      setDockSplitRatio(zone, startRatio + (dy / totalH) * 100);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Bottom Dock Height Resize
  const startBottomResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const totalH = Math.max(240, centerRef.current?.clientHeight || window.innerHeight - 100);
    const startY = e.clientY;
    const origPct = docks.bottom.size;
    const onMove = (me: MouseEvent) => {
      const dy = startY - me.clientY;
      setDockSize('bottom', origPct + (dy / totalH) * 100);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const renderPanelHeader = (
    panelId: StudioPanelId,
    zone: DockZone,
    isSecondary: boolean
  ) => {
    const meta = STUDIO_PANEL_META[panelId];
    const Icon = meta.icon;
    const zoneState = docks[zone];
    const otherPanelsInZone = zoneState.panels.filter(
      (id) => id !== zoneState.activePrimary && id !== zoneState.activeSecondary
    );

    return (
      <div
        onMouseDown={(e) => startPanelDrag(e, panelId, zone)}
        className={`h-8 px-2.5 virgo-titlebar border-b border-[var(--v-border)] flex items-center justify-between gap-1.5 shrink-0 select-none ${
          layoutLocked ? 'cursor-default' : 'cursor-grab active:cursor-grabbing'
        }`}
        data-vtip-title={layoutLocked ? `${meta.title} (Layout Locked)` : `Drag "${meta.title}"`}
        data-vtip-desc={
          layoutLocked
            ? 'Unlock docks to move or undock this panel.'
            : 'Grab and drag to another rail, stack below a side dock, or release over canvas to undock.'
        }
      >
        <div className="flex items-center gap-1.5 min-w-0">
          {!layoutLocked && <GripVertical className="w-3 h-3 text-[var(--v-muted)] shrink-0 opacity-70" />}
          <span style={{ color: meta.accent }} className="shrink-0">
            <Icon className="w-3.5 h-3.5" />
          </span>
          <span className="text-[11px] font-semibold text-[var(--v-text)] truncate">{meta.title}</span>
          {isSecondary && (
            <span className="px-1 py-0 rounded bg-[var(--v-elevated)] text-[8.5px] font-mono text-[var(--v-primary-green)]">
              SPLIT
            </span>
          )}
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          {/* 1-click Split-Stack second panel below in side dock! */}
          {zone !== 'bottom' && !isSecondary && !zoneState.activeSecondary && otherPanelsInZone.length > 0 && (
            <button
              data-no-drag="1"
              onClick={() => setSecondaryPanel(zone, otherPanelsInZone[0])}
              className="p-1 rounded studio-icon-btn hover:text-[var(--v-primary-green)]"
              data-vtip-title="Split-Stack 2 Panels"
              data-vtip-desc={`Open ${STUDIO_PANEL_META[otherPanelsInZone[0]].title} stacked right below ${meta.title} so both stay visible at once.`}
            >
              <Rows2 className="w-3 h-3" />
            </button>
          )}
          {!layoutLocked && (
            <button
              data-no-drag="1"
              onClick={() => undockPanel(panelId)}
              className="p-1 rounded studio-icon-btn hover:text-sky-300"
              data-vtip-title="Undock Floating Window"
              data-vtip-desc="Pop this panel out into a free-floating draggable & resizable window."
            >
              <ExternalLink className="w-3 h-3" />
            </button>
          )}
          <button
            data-no-drag="1"
            onClick={() => togglePanel(panelId, false)}
            className="p-1 rounded studio-icon-btn hover:text-rose-300"
            data-vtip-title={isSecondary ? 'Close Split Panel' : 'Collapse Panel'}
            data-vtip-desc="Collapse back into the slim icon rail."
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      </div>
    );
  };

  const renderSideRail = (zone: 'left' | 'right') => {
    const z = docks[zone];
    const isDropPrimary = hoveredDrop && hoveredDrop.zone === zone;

    // Auto-hide completely when empty — and reveal a glowing drop-preview strip when dragging a panel!
    if (z.panels.length === 0) {
      if (!isDraggingPanel) return null;
      return (
        <div
          data-panel-drop={`${zone}-primary`}
          className={`w-12 ${
            zone === 'left' ? 'border-r' : 'border-l'
          } border-2 border-dashed flex flex-col items-center justify-center gap-1 px-1 text-center select-none shrink-0 virgo-drop-zone ${
            isDropPrimary
              ? 'virgo-drop-active text-[var(--v-primary-green)]'
              : 'border-[var(--v-primary-green)]/45 bg-[var(--v-primary-green)]/[0.06] text-[var(--v-muted)]'
          }`}
        >
          <span
            className="text-[9px] font-mono uppercase tracking-wider font-semibold"
            style={{ writingMode: 'vertical-rl' }}
          >
            {zone === 'left' ? 'Open Left Dock' : 'Open Right Dock'}
          </span>
        </div>
      );
    }

    return (
      <div
        data-panel-drop={`${zone}-primary`}
        className={`w-[44px] virgo-titlebar ${
          zone === 'left' ? 'border-r' : 'border-l'
        } border-[var(--v-border)] flex flex-col items-center py-2 gap-1 shrink-0 select-none virgo-drop-zone ${
          isDraggingPanel && isDropPrimary ? 'virgo-drop-active' : ''
        }`}
      >
        {z.panels.map((pid) => {
          const meta = STUDIO_PANEL_META[pid];
          const Icon = meta.icon;
          const isPrimary = z.open && z.activePrimary === pid;
          const isSec = z.open && z.activeSecondary === pid;
          const isOpen = isPrimary || isSec;

          return (
            <button
              key={pid}
              onMouseDown={(e) => startPanelDrag(e, pid, zone)}
              onClick={(e) => {
                // Shift+Click on a side-rail icon stacks it as the 2nd split panel immediately!
                if (e.shiftKey && z.open && z.activePrimary && z.activePrimary !== pid) {
                  setSecondaryPanel(zone, z.activeSecondary === pid ? null : pid);
                  return;
                }
                togglePanel(pid);
              }}
              className={`w-9 py-1.5 rounded-lg flex flex-col items-center justify-center gap-0.5 transition-all virgo-press relative ${
                isOpen
                  ? 'bg-[var(--v-elevated)] shadow-[0_0_12px_-3px_var(--v-glow)]'
                  : 'text-[var(--v-muted)] hover:text-[var(--v-text)] hover:bg-[var(--v-surface)]'
              }`}
              style={isOpen ? { color: meta.accent } : undefined}
              data-vtip-side={zone === 'left' ? 'right' : 'left'}
              data-vtip-title={meta.title}
              data-vtip-key={meta.shortcut}
              data-vtip-desc={`${meta.desc}${
                !layoutLocked ? ' Shift+Click to split-stack · Drag to move/undock.' : ''
              }`}
            >
              {isOpen && (
                <span
                  className={`absolute top-1.5 bottom-1.5 w-[2.5px] rounded-full ${
                    zone === 'left' ? 'left-0' : 'right-0'
                  }`}
                  style={{ backgroundColor: meta.accent }}
                />
              )}
              <Icon className="w-4 h-4 shrink-0" />
              <span className="text-[8px] font-mono leading-none tracking-tight opacity-85">
                {meta.shortLabel}
              </span>
              {isSec && (
                <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-[var(--v-primary-green)] border border-[var(--v-bg)]" />
              )}
            </button>
          );
        })}

        <div className="flex-1" />

        {/* Tiny Layout Lock toggle at bottom of Right Rail */}
        {zone === 'right' && (
          <button
            onClick={toggleLayoutLocked}
            className={`w-8 h-8 rounded-lg flex items-center justify-center transition-all virgo-press border ${
              layoutLocked
                ? 'bg-amber-500/20 border-amber-400/60 text-amber-300'
                : 'border-transparent text-[var(--v-muted)] hover:text-[var(--v-text)] hover:bg-[var(--v-surface)]'
            }`}
            data-vtip-side="left"
            data-vtip-title={layoutLocked ? 'Dock Layout Locked' : 'Dock Layout Unlocked'}
            data-vtip-key="Alt+L"
            data-vtip-desc={
              layoutLocked
                ? 'Docks are locked so panels cannot be accidentally moved. Floating windows still move freely. Click to unlock.'
                : 'Click to lock dock positions so you cannot accidentally drag panels around.'
            }
          >
            {layoutLocked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
          </button>
        )}

        <button
          onClick={() => setDockOpen(zone, !z.open)}
          disabled={z.panels.length === 0}
          className="w-8 h-7 rounded-md studio-icon-btn disabled:opacity-30"
          data-vtip-side={zone === 'left' ? 'right' : 'left'}
          data-vtip-title={z.open ? `Collapse ${zone === 'left' ? 'Left' : 'Right'} Dock` : `Expand ${zone === 'left' ? 'Left' : 'Right'} Dock`}
          data-vtip-desc="Quickly tuck away or restore panels on this side rail."
        >
          {zone === 'left' ? (
            z.open ? <ChevronLeft className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />
          ) : z.open ? (
            <ChevronRight className="w-3.5 h-3.5" />
          ) : (
            <ChevronLeft className="w-3.5 h-3.5" />
          )}
        </button>
      </div>
    );
  };

  const renderSideDrawer = (zone: 'left' | 'right') => {
    const z = docks[zone];
    if (!z.open || !z.activePrimary) return null;

    const hasSecondary = Boolean(z.activeSecondary && z.activeSecondary !== z.activePrimary);
    const stackRef = zone === 'left' ? leftStackRef : rightStackRef;

    return (
      <aside
        ref={stackRef}
        style={{ width: z.size }}
        className={`h-full virgo-panel ${
          zone === 'left' ? 'border-r virgo-slide-left' : 'border-l virgo-slide-right'
        } border-[var(--v-border)] flex flex-col overflow-hidden shrink-0 relative`}
      >
        {/* Primary Panel */}
        <div
          style={hasSecondary ? { height: `${z.splitRatio}%` } : undefined}
          className={hasSecondary ? 'flex flex-col min-h-0 overflow-hidden' : 'flex-1 flex flex-col min-h-0 overflow-hidden'}
        >
          {renderPanelHeader(z.activePrimary, zone, false)}
          <div className="flex-1 min-h-0 overflow-hidden">
            <StudioPanelContent panelId={z.activePrimary} />
          </div>
        </div>

        {/* Split-Stacked Secondary Panel (e.g. Instruments on Top + SFX Samples Below!) */}
        {hasSecondary && z.activeSecondary && (
          <>
            <div
              onMouseDown={(e) => startStackSplitResize(zone, e)}
              className="virgo-resizer-y border-y border-[var(--v-border)]"
              data-vtip-title="Resize Split Stack"
              data-vtip-desc="Drag vertically to adjust height between top and bottom stacked panels."
            />
            <div
              style={{ height: `${100 - z.splitRatio}%` }}
              className="flex flex-col min-h-0 overflow-hidden"
            >
              {renderPanelHeader(z.activeSecondary, zone, true)}
              <div className="flex-1 min-h-0 overflow-hidden">
                <StudioPanelContent panelId={z.activeSecondary} />
              </div>
            </div>
          </>
        )}

        {/* Glowing Drop Overlay when dragging a panel onto this side dock (Top = Replace / Bottom = Split-Stack!) */}
        {isDraggingPanel && (
          <div className="absolute inset-0 z-40 flex flex-col p-2 gap-2 bg-black/45 backdrop-blur-[2px]">
            <div
              data-panel-drop={`${zone}-primary`}
              className={`flex-1 rounded-xl border-2 border-dashed flex flex-col items-center justify-center gap-1 text-center px-3 virgo-drop-zone ${
                hoveredDrop?.zone === zone && hoveredDrop.slot === 'primary'
                  ? 'virgo-drop-active text-[var(--v-primary-green)]'
                  : 'border-[var(--v-border)] bg-[var(--v-panel)]/70 text-[var(--v-muted)]'
              }`}
            >
              <span className="text-xs font-semibold">Dock Here (Top / Tab)</span>
              <span className="text-[10px] font-mono opacity-80">Opens in {zone} rail</span>
            </div>
            <div
              data-panel-drop={`${zone}-secondary`}
              className={`flex-1 rounded-xl border-2 border-dashed flex flex-col items-center justify-center gap-1 text-center px-3 virgo-drop-zone ${
                hoveredDrop?.zone === zone && hoveredDrop.slot === 'secondary'
                  ? 'virgo-drop-active text-[var(--v-primary-yellow)]'
                  : 'border-[var(--v-border)] bg-[var(--v-panel)]/70 text-[var(--v-muted)]'
              }`}
            >
              <Rows2 className="w-4 h-4" />
              <span className="text-xs font-semibold">Stack Below (Split View)</span>
              <span className="text-[10px] font-mono opacity-80">Keep both panels open together!</span>
            </div>
          </div>
        )}
      </aside>
    );
  };

  const bottomDock = docks.bottom;
  const bottomVisible =
    workspaceLayout !== 'arrangement' && bottomDock.open && Boolean(bottomDock.activePrimary);
  const fullBottomEditor = workspaceLayout === 'piano_roll' || workspaceLayout === 'mixer';

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden relative">
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Optional Photoshop Quick-Edit Tool Strip on Left edge (default!) */}
        {quickToolsPosition === 'left' && <QuickToolsRail />}

        {/* Left Collapsible Photoshop Icon Rail + Resizable Split-Stack Drawer */}
        {renderSideRail('left')}
        {renderSideDrawer('left')}
        {docks.left.open && docks.left.activePrimary && (
          <div
            onMouseDown={(e) => startSideResize('left', e)}
            className="virgo-resizer-x"
            data-vtip-title="Resize Left Dock"
            data-vtip-desc="Drag horizontally to widen or narrow the left panel."
          />
        )}

        {/* Center Workspace: Arrangement Canvas + Collapsible Bottom Editor Dock */}
        <div ref={centerRef} className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden relative">
          {/* Arrangement Playlist Canvas */}
          {!fullBottomEditor && (
            <div
              data-tour="pro-arrangement"
              style={bottomVisible ? { height: `${100 - bottomDock.size}%` } : undefined}
              className={bottomVisible ? 'min-h-0 overflow-hidden relative' : 'flex-1 min-h-0 overflow-hidden relative'}
            >
              <ArrangementView />

              {/* Center Canvas Undock Drop Target when dragging a docked panel */}
              {isDraggingPanel && (
                <div
                  data-panel-drop="undock"
                  className={`absolute inset-4 z-40 rounded-2xl border-2 border-dashed flex flex-col items-center justify-center gap-1.5 transition-all pointer-events-auto ${
                    hoveredDrop?.zone === 'floating'
                      ? 'bg-sky-500/15 border-sky-400 text-sky-200 shadow-[0_0_28px_rgba(56,189,248,0.28)]'
                      : 'bg-black/25 border-white/20 text-slate-300'
                  }`}
                >
                  <ExternalLink className="w-5 h-5" />
                  <span className="text-xs font-semibold">Release Here to Undock as Floating Window</span>
                  <span className="text-[10px] font-mono opacity-75">
                    Or drag onto Left / Right / Bottom rails to dock or split-stack
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Slim Photoshop Bottom Icon Rail + Resize Bar + Focus Modes */}
          <div
            data-panel-drop="bottom-primary"
            onMouseDown={bottomVisible && !fullBottomEditor ? startBottomResize : undefined}
            className={`min-h-9 py-1 virgo-panel border-y border-[var(--v-border)] px-2.5 flex items-center justify-between gap-2 shrink-0 select-none virgo-drop-zone ${
              bottomVisible && !fullBottomEditor ? 'cursor-ns-resize hover:border-t-[var(--v-primary-green)]/60' : ''
            } ${isDraggingPanel && hoveredDrop?.zone === 'bottom' ? 'virgo-drop-active' : ''}`}
          >
            <div
              data-tour="pro-tabs"
              className="flex items-center gap-1 overflow-x-auto"
              onMouseDown={(e) => e.stopPropagation()}
            >
              {bottomDock.panels.map((pid) => {
                const meta = STUDIO_PANEL_META[pid];
                const Icon = meta.icon;
                const isActive = bottomVisible && bottomDock.activePrimary === pid;
                return (
                  <button
                    key={pid}
                    onMouseDown={(e) => startPanelDrag(e, pid, 'bottom')}
                    onClick={() => {
                      if (workspaceLayout === 'arrangement') setWorkspaceLayout('split');
                      if (fullBottomEditor) setWorkspaceLayout('split');
                      togglePanel(pid, !isActive ? true : undefined);
                    }}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-all virgo-press border ${
                      isActive
                        ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] border-[var(--v-primary-green)]/55 shadow-[0_0_10px_-3px_var(--v-glow)]'
                        : 'text-[var(--v-muted)] border-transparent hover:text-[var(--v-text)] hover:bg-[var(--v-surface)]'
                    }`}
                    data-vtip-title={meta.title}
                    data-vtip-key={meta.shortcut}
                    data-vtip-desc={`${meta.desc}${!layoutLocked ? ' Drag to move to Left/Right rail or undock.' : ''}`}
                  >
                    <span style={{ color: isActive ? meta.accent : undefined }}>
                      <Icon className="w-3.5 h-3.5" />
                    </span>
                    <span>{meta.title}</span>
                  </button>
                );
              })}

              {bottomDock.panels.length === 0 && (
                <span className="text-[10px] font-mono text-[var(--v-muted)] px-2">
                  Drag any panel here to dock at bottom
                </span>
              )}
            </div>

            {/* Bottom Controls: Undock Active, Focus Modes, Collapse */}
            <div className="flex items-center gap-1 shrink-0" onMouseDown={(e) => e.stopPropagation()}>
              {bottomVisible && bottomDock.activePrimary && !layoutLocked && (
                <button
                  onClick={() => undockPanel(bottomDock.activePrimary!)}
                  className="p-1 rounded studio-icon-btn hover:text-sky-300"
                  data-vtip-title="Undock Active Bottom Panel"
                  data-vtip-desc="Pop this editor out into a floating resizable window."
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                </button>
              )}

              <div className="flex items-center rounded-md border border-[var(--v-border)] virgo-surface p-0.5 gap-0.5">
                <button
                  onClick={() => {
                    setWorkspaceLayout('split');
                    setDockOpen('bottom', true);
                  }}
                  className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold flex items-center gap-1 transition-all virgo-press ${
                    workspaceLayout === 'split' && bottomDock.open
                      ? 'bg-[var(--v-elevated)] text-[var(--v-primary-yellow)]'
                      : 'text-[var(--v-muted)] hover:text-[var(--v-text)]'
                  }`}
                  data-vtip-title="Split View"
                  data-vtip-desc="Show Arrangement above and the active bottom editor below."
                >
                  <Columns2 className="w-3 h-3" /> Split
                </button>
                <button
                  onClick={() => toggleWorkspaceFocus('arrangement')}
                  className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold flex items-center gap-1 transition-all virgo-press ${
                    workspaceLayout === 'arrangement'
                      ? 'bg-[var(--v-primary-green)]/20 text-[var(--v-primary-green)]'
                      : 'text-[var(--v-muted)] hover:text-[var(--v-text)]'
                  }`}
                  data-vtip-title="Full Arrangement"
                  data-vtip-key="F5"
                  data-vtip-desc="Expand the Arrangement timeline across the full center workspace."
                >
                  <LayoutList className="w-3 h-3" /> F5
                </button>
                <button
                  onClick={() => setShowChannelRack(!showChannelRack)}
                  className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold flex items-center gap-1 transition-all virgo-press ${
                    showChannelRack
                      ? 'bg-amber-400/20 text-amber-400'
                      : 'text-[var(--v-muted)] hover:text-[var(--v-text)]'
                  }`}
                  data-vtip-title="Channel Rack"
                  data-vtip-key="F6"
                  data-vtip-desc="Toggle the floating FL-style Channel Rack step grid overlay."
                >
                  <Layers className="w-3 h-3" /> F6
                </button>
                <button
                  onClick={() => {
                    if (docks.bottom.panels.includes('piano_roll')) togglePanel('piano_roll', true);
                    toggleWorkspaceFocus('piano_roll');
                  }}
                  className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold flex items-center gap-1 transition-all virgo-press ${
                    workspaceLayout === 'piano_roll'
                      ? 'bg-[var(--v-primary-green)]/20 text-[var(--v-primary-green)]'
                      : 'text-[var(--v-muted)] hover:text-[var(--v-text)]'
                  }`}
                  data-vtip-title="Full Piano Roll"
                  data-vtip-key="F7"
                  data-vtip-desc="Maximize Piano Roll for focused MIDI composition."
                >
                  <Music2 className="w-3 h-3" /> F7
                </button>
                <button
                  onClick={() => {
                    if (docks.bottom.panels.includes('mixer')) togglePanel('mixer', true);
                    toggleWorkspaceFocus('mixer');
                  }}
                  className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold flex items-center gap-1 transition-all virgo-press ${
                    workspaceLayout === 'mixer'
                      ? 'bg-[var(--v-primary-green)]/20 text-[var(--v-primary-green)]'
                      : 'text-[var(--v-muted)] hover:text-[var(--v-text)]'
                  }`}
                  data-vtip-title="Full Console Mixer"
                  data-vtip-key="F9"
                  data-vtip-desc="Maximize Console Mixer & insert FX racks."
                >
                  <Sliders className="w-3 h-3" /> F9
                </button>
              </div>

              <button
                onClick={() => {
                  if (workspaceLayout === 'arrangement') {
                    setWorkspaceLayout('split');
                    setDockOpen('bottom', true);
                  } else {
                    setDockOpen('bottom', !bottomDock.open);
                  }
                }}
                disabled={bottomDock.panels.length === 0}
                className="p-1 rounded studio-icon-btn disabled:opacity-30"
                data-vtip-title={bottomVisible ? 'Collapse Bottom Dock' : 'Expand Bottom Dock'}
                data-vtip-desc="Tuck away or restore the bottom editor panel."
              >
                {bottomVisible ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>

          {/* Active Bottom Editor Drawer */}
          {(bottomVisible || fullBottomEditor) && (
            <div
              data-tour="pro-editor"
              style={fullBottomEditor ? undefined : { height: `${bottomDock.size}%` }}
              className={fullBottomEditor ? 'flex-1 min-h-0 overflow-hidden' : 'min-h-0 overflow-hidden'}
            >
              <StudioPanelContent
                panelId={
                  workspaceLayout === 'piano_roll'
                    ? 'piano_roll'
                    : workspaceLayout === 'mixer'
                    ? 'mixer'
                    : bottomDock.activePrimary!
                }
              />
            </div>
          )}
        </div>

        {/* Right Resizable Split-Stack Drawer + Right Collapsible Photoshop Icon Rail */}
        {docks.right.open && docks.right.activePrimary && (
          <div
            onMouseDown={(e) => startSideResize('right', e)}
            className="virgo-resizer-x"
            data-vtip-title="Resize Right Dock"
            data-vtip-desc="Drag horizontally to widen or narrow the right panel."
          />
        )}
        {renderSideDrawer('right')}
        {renderSideRail('right')}

        {/* Optional Quick-Edit Tool Strip on Right edge */}
        {quickToolsPosition === 'right' && <QuickToolsRail />}
      </div>

      {/* Optional Quick-Edit Tool Strip docked on Bottom edge */}
      {quickToolsPosition === 'bottom' && <QuickToolsRail />}

      {/* Undocked Floating Windows Layer */}
      {floatingWindows.map((win) => (
        <FloatingPanelWindow key={win.panelId} win={win} />
      ))}
    </div>
  );
};
