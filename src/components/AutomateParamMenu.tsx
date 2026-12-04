import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { SlidersHorizontal } from 'lucide-react';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { useDawStore } from '../store/useDawStore';

/**
 * Exact parity curve evaluator matching Rust `virgo_model::evaluate_automation_curve`.
 * `t` in [0, 1], `curve` in [-1, 1] (0 = linear, >0 = ease-in/exp, <0 = ease-out/log).
 */
export function evaluateAutomationCurve(t: number, curve = 0): number {
  const clamped = Math.max(0, Math.min(1, t));
  const c = Math.max(-1, Math.min(1, curve || 0));
  if (Math.abs(c) < 1e-4) return clamped;
  if (c > 0) return Math.pow(clamped, 1 + 3 * c);
  return 1 - Math.pow(1 - clamped, 1 + 3 * Math.abs(c));
}

export interface AutomateMenuState {
  x: number;
  y: number;
  trackId: string;
  target: string;
  label: string;
  seedValue?: number;
}

export function useAutomateParamMenu() {
  const [menu, setMenu] = useState<AutomateMenuState | null>(null);
  const requestAutomateParam = useWorkspaceStore((s) => s.requestAutomateParam);
  const notify = useDawStore((s) => s.notify);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(null);
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu]);

  const openAutomateMenu = (
    e: React.MouseEvent,
    opts: { trackId: string; target: string; label: string; seedValue?: number }
  ) => {
    if (!opts.trackId || opts.trackId === 'master') return;
    e.preventDefault();
    e.stopPropagation();
    setMenu({
      x: e.clientX,
      y: e.clientY,
      trackId: opts.trackId,
      target: opts.target,
      label: opts.label,
      seedValue: opts.seedValue,
    });
  };

  const portal =
    menu && typeof document !== 'undefined'
      ? createPortal(
          <div
            onClick={(e) => e.stopPropagation()}
            className="fixed z-[9960] min-w-[208px] virgo-panel border border-[var(--v-border)] rounded-lg shadow-2xl py-1 text-xs text-[var(--v-text)] virgo-tip-enter"
            style={{
              left: Math.max(8, Math.min(window.innerWidth - 224, menu.x)),
              top: Math.max(8, Math.min(window.innerHeight - 88, menu.y)),
            }}
          >
            <div className="px-2.5 py-1 border-b border-[var(--v-border-soft)] text-[9.5px] font-mono text-[var(--v-muted)] truncate">
              {menu.label}
            </div>
            <button
              onClick={() => {
                requestAutomateParam(menu.trackId, menu.target, menu.seedValue);
                notify(`Opened automation lane for "${menu.label}"`, 'ui');
                setMenu(null);
              }}
              className="w-full px-2.5 py-1.5 text-left hover:bg-violet-500/20 text-violet-200 flex items-center gap-2 transition-colors"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-violet-400 shrink-0" />
              <span>Automate Parameter</span>
            </button>
          </div>,
          document.body
        )
      : null;

  return { openAutomateMenu, automateMenuPortal: portal };
}
