import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { useDragStore } from '../store/useDragStore';

interface TipState {
  title: string;
  desc?: string;
  shortcut?: string;
  left: number;
  top: number;
  placement: 'top' | 'bottom' | 'right' | 'left';
}

/**
 * Parses legacy native `title="Name — Description (Ctrl+B)"` or `title="Name (Ctrl+B)"` strings
 * into structured `{ title, desc, shortcut }` so every icon in Virgo Studio gets consistent rich tooltips.
 */
function parseLegacyTitle(raw: string): { title: string; desc?: string; shortcut?: string } {
  let working = raw.trim();
  let shortcut: string | undefined;

  // Extract trailing shortcut in parentheses like "(Ctrl+B)", "(Alt+B)", "(F5)", "(Space)", "(B)"
  const scMatch = working.match(/\(([^()]{1,22})\)\s*$/);
  if (scMatch) {
    const candidate = scMatch[1].trim();
    const looksLikeShortcut =
      /^(Ctrl|Alt|Shift|Cmd|Space|Tab|Home|End|Del|Delete|Esc|Escape|Enter|F\d{1,2}|[A-Z0-9←→↑↓])(\+[A-Za-z0-9,./←→↑↓]+)*$/i.test(
        candidate
      );
    if (looksLikeShortcut) {
      shortcut = candidate;
      working = working.slice(0, scMatch.index).trim();
    }
  }

  // Split "Name — Description" or "Name: Description" or "Name · Description"
  const sepIdx = working.search(/\s+[—–-]\s+|\s+·\s+|:\s+/);
  if (sepIdx > 0 && sepIdx < 54) {
    const sepMatch = working.slice(sepIdx).match(/^(\s+[—–-]\s+|\s+·\s+|:\s+)/);
    const title = working.slice(0, sepIdx).trim();
    const desc = working.slice(sepIdx + (sepMatch ? sepMatch[0].length : 1)).trim();
    if (title && desc) return { title, desc, shortcut };
  }

  return { title: working, shortcut };
}

/**
 * Rich Studio Hover Tooltip Layer.
 * - Shows crisp Name + Keyboard Shortcut pill + optional short description.
 * - Respects Settings toggle `showIconDescriptions` (can be disabled to show Name + Shortcut only).
 * - Smartly anchors to the side of vertical Left/Right Photoshop icon rails so neighbor icons stay clear.
 */
export const VirgoTooltipLayer: React.FC = () => {
  const showIconDescriptions = useWorkspaceStore((s) => s.showIconDescriptions);
  const dragActive = useDragStore((s) => Boolean(s.active));
  const [tip, setTip] = useState<TipState | null>(null);

  useEffect(() => {
    if (dragActive) setTip(null);
  }, [dragActive]);

  useEffect(() => {
    let timer: number | null = null;
    let activeEl: HTMLElement | null = null;

    const clear = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      activeEl = null;
      setTip(null);
    };

    const extractTip = (el: HTMLElement): { title: string; desc?: string; shortcut?: string } | null => {
      const explicitTitle = el.getAttribute('data-vtip-title');
      if (explicitTitle && explicitTitle.trim()) {
        return {
          title: explicitTitle.trim(),
          desc: (el.getAttribute('data-vtip-desc') || '').trim() || undefined,
          shortcut: (el.getAttribute('data-vtip-key') || '').trim() || undefined,
        };
      }
      const raw = (el.getAttribute('title') || el.getAttribute('data-vtip') || '').trim();
      if (!raw) return null;
      return parseLegacyTitle(raw);
    };

    const showFor = (el: HTMLElement, parsed: { title: string; desc?: string; shortcut?: string }) => {
      if (useDragStore.getState().active) return;
      const r = el.getBoundingClientRect();
      const maxW = 268;
      const margin = 10;
      const preferSide = el.getAttribute('data-vtip-side');

      if (preferSide === 'right' || (r.left < 72 && r.width <= 48)) {
        const left = Math.min(window.innerWidth - maxW - margin, r.right + 10);
        const top = Math.max(margin, Math.min(window.innerHeight - 76, r.top + r.height / 2));
        setTip({ ...parsed, left, top, placement: 'right' });
        return;
      }
      if (preferSide === 'left' || (window.innerWidth - r.right < 72 && r.width <= 48)) {
        const left = Math.max(margin + maxW, r.left - 10);
        const top = Math.max(margin, Math.min(window.innerHeight - 76, r.top + r.height / 2));
        setTip({ ...parsed, left, top, placement: 'left' });
        return;
      }

      const centerX = r.left + r.width / 2;
      const left = Math.max(margin, Math.min(window.innerWidth - maxW - margin, centerX - maxW / 2));
      const flipUp = window.innerHeight - r.bottom < 86 && r.top > 86;
      const top = flipUp ? r.top - 8 : r.bottom + 8;
      setTip({ ...parsed, left, top, placement: flipUp ? 'top' : 'bottom' });
    };

    const onMouseOver = (e: MouseEvent) => {
      if (useDragStore.getState().active) {
        clear();
        return;
      }
      const rawTarget = e.target as HTMLElement | null;
      if (!rawTarget || typeof rawTarget.closest !== 'function') return;
      if (rawTarget.closest('[data-no-vtip="1"]')) {
        clear();
        return;
      }
      const el = rawTarget.closest('[data-vtip-title],[title],[data-vtip]') as HTMLElement | null;
      if (!el) {
        clear();
        return;
      }
      const nativeTitle = el.getAttribute('title');
      if (nativeTitle !== null) {
        if (nativeTitle.trim()) {
          el.setAttribute('data-vtip', nativeTitle);
        } else {
          el.removeAttribute('data-vtip');
        }
        el.removeAttribute('title');
      }
      const parsed = extractTip(el);
      if (!parsed) {
        clear();
        return;
      }
      if (el === activeEl) return;
      clear();
      activeEl = el;
      timer = window.setTimeout(() => {
        if (activeEl === el && document.body.contains(el)) {
          const fresh = extractTip(el);
          if (fresh) showFor(el, fresh);
        }
      }, 240);
    };

    const onMouseOut = (e: MouseEvent) => {
      if (!activeEl) return;
      const related = e.relatedTarget as Node | null;
      if (!related || !activeEl.contains(related)) {
        clear();
      }
    };

    document.addEventListener('mouseover', onMouseOver, true);
    document.addEventListener('mouseout', onMouseOut, true);
    window.addEventListener('mousedown', clear, true);
    window.addEventListener('scroll', clear, true);
    window.addEventListener('blur', clear);

    return () => {
      clear();
      document.removeEventListener('mouseover', onMouseOver, true);
      document.removeEventListener('mouseout', onMouseOut, true);
      window.removeEventListener('mousedown', clear, true);
      window.removeEventListener('scroll', clear, true);
      window.removeEventListener('blur', clear);
    };
  }, []);

  if (!tip || dragActive) return null;

  const transform =
    tip.placement === 'top'
      ? 'translateY(-100%)'
      : tip.placement === 'right'
      ? 'translateY(-50%)'
      : tip.placement === 'left'
      ? 'translate(-100%, -50%)'
      : undefined;

  return createPortal(
    <div
      style={{
        position: 'fixed',
        left: tip.left,
        top: tip.top,
        maxWidth: 268,
        transform,
      }}
      className="z-[9997] px-2.5 py-2 rounded-lg virgo-panel border border-[var(--v-border)] shadow-[0_14px_34px_rgba(0,0,0,0.62)] pointer-events-none virgo-tip-enter space-y-0.5"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold text-[var(--v-text)] leading-tight">
          {tip.title}
        </span>
        {tip.shortcut && (
          <kbd className="px-1.5 py-0.5 rounded bg-[var(--v-bg)] border border-[var(--v-border)] text-[9.5px] font-mono text-[var(--v-primary-yellow)] shrink-0 leading-none">
            {tip.shortcut}
          </kbd>
        )}
      </div>
      {showIconDescriptions && tip.desc && (
        <p className="text-[10px] text-[var(--v-muted)] leading-snug">{tip.desc}</p>
      )}
    </div>,
    document.body
  );
};
