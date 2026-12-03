import React, { useState } from 'react';
import { HelpCircle } from 'lucide-react';
import { GUIDEBOOK_ENTRIES } from '../data/guidebook';
import { useDawStore } from '../store/useDawStore';

interface HelpTipProps {
  topicId: string;
  align?: 'left' | 'right';
}

export const HelpTip: React.FC<HelpTipProps> = ({ topicId, align = 'left' }) => {
  const { helpTipsEnabled, openGuideTopic } = useDawStore();
  const [open, setOpen] = useState(false);

  if (!helpTipsEnabled) return null;
  const entry = GUIDEBOOK_ENTRIES.find((e) => e.id === topicId);
  if (!entry) return null;

  return (
    <span
      className="relative inline-flex items-center align-middle ml-1"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          openGuideTopic(topicId);
        }}
        className="text-[var(--v-primary-yellow)] hover:text-[var(--v-primary-green)] transition-colors"
        title={`Learn about ${entry.title} (click to open Guidebook)`}
      >
        <HelpCircle className="w-3.5 h-3.5" />
      </button>

      {open && (
        <div
          className={`absolute top-5 z-50 w-64 p-2.5 rounded-lg virgo-panel border border-[var(--v-primary-yellow)]/60 shadow-2xl text-left pointer-events-none ${
            align === 'right' ? 'right-0' : 'left-0'
          }`}
        >
          <div className="text-[11px] font-bold text-[var(--v-primary-yellow)] mb-0.5">
            {entry.title}
          </div>
          <div className="text-[10px] text-slate-200 leading-snug mb-1.5">
            {entry.shortTip}
          </div>
          <div className="text-[9px] font-mono text-[var(--v-primary-green)]">
            Click ? to open full Guidebook entry
          </div>
        </div>
      )}
    </span>
  );
};
