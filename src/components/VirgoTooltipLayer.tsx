import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

interface TipState {
  text: string;
  left: number;
  top: number;
  flipUp: boolean;
}

/**
 * Replaces native browser `title="..."` tooltips with a single theme-matched,
 * animated, viewport-clamped Virgo Studio tooltip that stays in sync with dynamic titles.
 */
export const VirgoTooltipLayer: React.FC = () => {
  const [tip, setTip] = useState<TipState | null>(null);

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

    const showFor = (el: HTMLElement, text: string) => {
      const r = el.getBoundingClientRect();
      const maxW = 280;
      const margin = 10;
      const centerX = r.left + r.width / 2;
      const left = Math.max(margin, Math.min(window.innerWidth - maxW - margin, centerX - maxW / 2));
      const flipUp = window.innerHeight - r.bottom < 74 && r.top > 74;
      const top = flipUp ? r.top - 8 : r.bottom + 8;
      setTip({ text, left, top, flipUp });
    };

    const onMouseOver = (e: MouseEvent) => {
      const rawTarget = e.target as HTMLElement | null;
      if (!rawTarget || typeof rawTarget.closest !== 'function') return;
      if (rawTarget.closest('[data-no-vtip="1"]')) {
        clear();
        return;
      }
      const el = rawTarget.closest('[title],[data-vtip]') as HTMLElement | null;
      if (!el) {
        clear();
        return;
      }
      // Sync latest native title into data-vtip and suppress OS tooltip
      const nativeTitle = el.getAttribute('title');
      if (nativeTitle !== null) {
        if (nativeTitle.trim()) {
          el.setAttribute('data-vtip', nativeTitle);
        } else {
          el.removeAttribute('data-vtip');
        }
        el.removeAttribute('title');
      }
      const text = (el.getAttribute('data-vtip') || '').trim();
      if (!text) {
        clear();
        return;
      }
      if (el === activeEl) return;
      clear();
      activeEl = el;
      timer = window.setTimeout(() => {
        if (activeEl === el && document.body.contains(el)) {
          const fresh = (el.getAttribute('title') || el.getAttribute('data-vtip') || '').trim();
          if (fresh) showFor(el, fresh);
        }
      }, 320);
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

  if (!tip) return null;

  return createPortal(
    <div
      style={{
        position: 'fixed',
        left: tip.left,
        top: tip.top,
        maxWidth: 280,
        transform: tip.flipUp ? 'translateY(-100%)' : undefined,
      }}
      className="z-[9997] px-2.5 py-1.5 rounded-md virgo-panel border border-[var(--v-border)] shadow-[0_10px_28px_rgba(0,0,0,0.55)] text-[10.5px] text-[var(--v-text)] leading-snug pointer-events-none virgo-tip-enter"
    >
      {tip.text}
    </div>,
    document.body
  );
};
