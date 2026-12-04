import React, { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { HelpCircle } from 'lucide-react';
import { GUIDEBOOK_ENTRIES } from '../data/guidebook';
import { useDawStore } from '../store/useDawStore';

interface HelpTipProps {
  topicId: string;
  align?: 'left' | 'right';
}

export const HelpTip: React.FC<HelpTipProps> = ({ topicId, align = 'left' }) => {
  const helpTipsEnabled = useDawStore((s) => s.helpTipsEnabled);
  const openGuideTopic = useDawStore((s) => s.openGuideTopic);
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ left: number; top: number; flipUp: boolean } | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const entry = GUIDEBOOK_ENTRIES.find((e) => e.id === topicId);

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) {
      setCoords(null);
      return;
    }
    const r = triggerRef.current.getBoundingClientRect();
    const cardW = 276;
    const cardH = 128;
    const margin = 12;

    let left = align === 'right' ? r.right - cardW : r.left;
    left = Math.max(margin, Math.min(window.innerWidth - cardW - margin, left));

    const spaceBelow = window.innerHeight - r.bottom;
    const flipUp = spaceBelow < cardH + 14 && r.top > cardH + 14;
    const top = flipUp ? r.top - 8 : r.bottom + 8;

    setCoords({ left, top, flipUp });
  }, [open, align]);

  if (!helpTipsEnabled || !entry) return null;

  return (
    <span
      className="relative inline-flex items-center align-middle ml-1"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        ref={triggerRef}
        type="button"
        data-no-vtip="1"
        onClick={(e) => {
          e.stopPropagation();
          setOpen(false);
          openGuideTopic(topicId);
        }}
        className="text-[var(--v-primary-yellow)] hover:text-[var(--v-primary-green)] transition-colors"
        aria-label={`Learn about ${entry.title}`}
      >
        <HelpCircle className="w-3.5 h-3.5" />
      </button>

      {open &&
        coords &&
        createPortal(
          <div
            style={{
              position: 'fixed',
              left: coords.left,
              top: coords.top,
              transform: coords.flipUp ? 'translateY(-100%)' : undefined,
              width: 276,
            }}
            className="z-[9996] p-3 rounded-lg virgo-panel border border-[var(--v-primary-yellow)]/60 shadow-[0_14px_38px_rgba(0,0,0,0.65)] text-left pointer-events-none"
          >
            <div className="text-[11px] font-bold text-[var(--v-primary-yellow)] mb-1">
              {entry.title}
            </div>
            <div className="text-[10.5px] text-[var(--v-text)] leading-relaxed mb-1.5">
              {entry.shortTip}
            </div>
            <div className="text-[9.5px] font-mono text-[var(--v-primary-green)]">
              Click ? to read full guide
            </div>
          </div>,
          document.body
        )}
    </span>
  );
};
