import React from 'react';
import {
  ChevronDown,
  ChevronUp,
  GripHorizontal,
  PanelBottom,
  PanelLeft,
  PanelRight,
  X,
} from 'lucide-react';
import { FloatingWindowState, useWorkspaceStore } from '../store/useWorkspaceStore';
import { STUDIO_PANEL_META, StudioPanelContent } from './StudioPanelRegistry';

interface FloatingPanelWindowProps {
  win: FloatingWindowState;
}

/**
 * Undocked, draggable, resizable floating Studio Window (Unity/Blender style).
 * Remains freely moveable/resizable even when the Dock Layout Lock is enabled!
 */
export const FloatingPanelWindow: React.FC<FloatingPanelWindowProps> = ({ win }) => {
  const focusFloatingWindow = useWorkspaceStore((s) => s.focusFloatingWindow);
  const updateFloatingWindow = useWorkspaceStore((s) => s.updateFloatingWindow);
  const redockPanel = useWorkspaceStore((s) => s.redockPanel);
  const closeFloatingWindow = useWorkspaceStore((s) => s.closeFloatingWindow);

  const meta = STUDIO_PANEL_META[win.panelId];
  const Icon = meta.icon;

  const startMove = (e: React.MouseEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    focusFloatingWindow(win.panelId);
    const startX = e.clientX;
    const startY = e.clientY;
    const origX = win.x;
    const origY = win.y;
    document.body.classList.add('virgo-dragging');

    const onMove = (me: MouseEvent) => {
      const nx = Math.max(8, Math.min(window.innerWidth - 140, origX + (me.clientX - startX)));
      const ny = Math.max(44, Math.min(window.innerHeight - 48, origY + (me.clientY - startY)));
      updateFloatingWindow(win.panelId, { x: nx, y: ny });
    };
    const onUp = () => {
      document.body.classList.remove('virgo-dragging');
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const startResize = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    focusFloatingWindow(win.panelId);
    const startX = e.clientX;
    const startY = e.clientY;
    const origW = win.width;
    const origH = win.height;

    const onMove = (me: MouseEvent) => {
      const nw = Math.max(260, Math.min(window.innerWidth - win.x - 12, origW + (me.clientX - startX)));
      const nh = Math.max(200, Math.min(window.innerHeight - win.y - 12, origH + (me.clientY - startY)));
      updateFloatingWindow(win.panelId, { width: nw, height: nh });
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <div
      onMouseDown={() => focusFloatingWindow(win.panelId)}
      style={{
        position: 'fixed',
        left: win.x,
        top: win.y,
        width: win.width,
        height: win.shaded ? 36 : win.height,
        zIndex: win.zIndex,
      }}
      className="rounded-xl virgo-panel border border-[var(--v-border)] shadow-[0_22px_54px_rgba(0,0,0,0.68)] flex flex-col overflow-hidden virgo-modal-enter"
    >
      {/* Draggable Floating Window Titlebar */}
      <div
        onMouseDown={startMove}
        className="h-9 px-2.5 virgo-titlebar border-b border-[var(--v-border)] flex items-center justify-between gap-2 shrink-0 cursor-grab active:cursor-grabbing select-none"
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <GripHorizontal className="w-3.5 h-3.5 text-[var(--v-muted)] shrink-0" />
          <Icon className="w-3.5 h-3.5 shrink-0" />
          <span className="text-[11px] font-semibold text-[var(--v-text)] truncate">{meta.title}</span>
          <span className="px-1.5 py-0.5 rounded bg-[var(--v-elevated)] text-[8.5px] font-mono uppercase text-[var(--v-muted)]">
            Floating
          </span>
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          <button
            onClick={() => redockPanel(win.panelId, 'left')}
            className="p-1 rounded studio-icon-btn"
            data-vtip-title="Dock to Left Rail"
            data-vtip-desc="Re-attach this floating window into the Left collapsible dock."
          >
            <PanelLeft className="w-3 h-3" />
          </button>
          <button
            onClick={() => redockPanel(win.panelId, 'bottom')}
            className="p-1 rounded studio-icon-btn"
            data-vtip-title="Dock to Bottom Rail"
            data-vtip-desc="Re-attach this floating window into the Bottom editor dock."
          >
            <PanelBottom className="w-3 h-3" />
          </button>
          <button
            onClick={() => redockPanel(win.panelId, 'right')}
            className="p-1 rounded studio-icon-btn"
            data-vtip-title="Dock to Right Rail"
            data-vtip-desc="Re-attach this floating window into the Right collapsible dock."
          >
            <PanelRight className="w-3 h-3" />
          </button>
          <button
            onClick={() => updateFloatingWindow(win.panelId, { shaded: !win.shaded })}
            className="p-1 rounded studio-icon-btn"
            data-vtip-title={win.shaded ? 'Expand Window' : 'Roll Up Window'}
            data-vtip-desc="Collapse window content to its title bar without closing."
          >
            {win.shaded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
          </button>
          <button
            onClick={() => closeFloatingWindow(win.panelId)}
            className="p-1 rounded studio-icon-btn hover:text-rose-400"
            data-vtip-title="Close & Return to Rail"
            data-vtip-desc="Closes the floating window and returns its icon back to its dock rail."
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Content */}
      {!win.shaded && (
        <div className="flex-1 min-h-0 overflow-hidden relative">
          <StudioPanelContent panelId={win.panelId} />
          {/* Bottom-Right Resize Grip */}
          <div
            onMouseDown={startResize}
            className="absolute right-0 bottom-0 w-4 h-4 cursor-nwse-resize flex items-end justify-end p-0.5 text-[var(--v-muted)] hover:text-[var(--v-primary-yellow)]"
            data-vtip-title="Resize Window"
            data-vtip-desc="Drag corner to resize this floating studio window."
          >
            <svg viewBox="0 0 10 10" className="w-2.5 h-2.5">
              <path d="M2 9 L9 2 M5 9 L9 5 M8 9 L9 8" stroke="currentColor" strokeWidth="1.4" />
            </svg>
          </div>
        </div>
      )}
    </div>
  );
};
