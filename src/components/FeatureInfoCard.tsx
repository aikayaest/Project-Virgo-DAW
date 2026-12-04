import React, { useState } from 'react';
import { BookOpen, Info, X } from 'lucide-react';
import { useDawStore } from '../store/useDawStore';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

const DISMISSED_KEY = 'virgo_dismissed_info_cards_v1';

function readDismissed(): Set<string> {
  try {
    const raw = localStorage.getItem(DISMISSED_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? new Set(arr.map(String)) : new Set();
  } catch {
    return new Set();
  }
}

export function resetDismissedInfoCards(): void {
  try {
    localStorage.removeItem(DISMISSED_KEY);
    window.dispatchEvent(new Event('virgo-info-cards-reset'));
  } catch {
    // ignore
  }
}

interface FeatureInfoCardProps {
  id: string;
  topicId: string;
  title: string;
  summary: string;
  compact?: boolean;
}

/**
 * Contextual, dismissible Info Card inside advanced/confusing tabs.
 * Clicking anywhere on the card (or "Open Guide") jumps directly to the matching Guidebook article.
 */
export const FeatureInfoCard: React.FC<FeatureInfoCardProps> = ({
  id,
  topicId,
  title,
  summary,
  compact = false,
}) => {
  const openGuideTopic = useDawStore((s) => s.openGuideTopic);
  const showFeatureInfoCards = useWorkspaceStore((s) => s.showFeatureInfoCards);
  const [dismissed, setDismissed] = useState<boolean>(() => readDismissed().has(id));

  React.useEffect(() => {
    const onReset = () => setDismissed(false);
    window.addEventListener('virgo-info-cards-reset', onReset);
    return () => window.removeEventListener('virgo-info-cards-reset', onReset);
  }, []);

  if (!showFeatureInfoCards || dismissed) return null;

  const dismiss = (e: React.MouseEvent) => {
    e.stopPropagation();
    const next = readDismissed();
    next.add(id);
    try {
      localStorage.setItem(DISMISSED_KEY, JSON.stringify(Array.from(next)));
    } catch {
      // ignore
    }
    setDismissed(true);
  };

  return (
    <div
      onClick={() => openGuideTopic(topicId)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openGuideTopic(topicId);
        }
      }}
      className={`group rounded-lg border border-sky-400/30 bg-sky-500/[0.08] hover:bg-sky-500/[0.14] hover:border-sky-400/55 transition-all cursor-pointer flex items-start gap-2 ${
        compact ? 'px-2 py-1.5' : 'px-2.5 py-2'
      }`}
      data-vtip-title={`Learn about ${title}`}
      data-vtip-desc="Click to open the step-by-step Guidebook article for this feature."
    >
      <Info className="w-3.5 h-3.5 text-sky-400 shrink-0 mt-0.5" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="text-[10.5px] font-semibold text-sky-200 truncate">{title}</span>
          <span className="inline-flex items-center gap-0.5 text-[9px] font-mono text-sky-300/90 group-hover:text-sky-200 shrink-0">
            <BookOpen className="w-2.5 h-2.5" /> Guide →
          </span>
        </div>
        <p className="text-[10px] text-[var(--v-muted)] leading-snug mt-0.5">{summary}</p>
      </div>
      <button
        onClick={dismiss}
        className="p-0.5 rounded text-slate-500 hover:text-slate-200 hover:bg-white/10 shrink-0"
        data-vtip-title="Dismiss Info Card"
        data-vtip-desc="Hide this card (you can restore all info cards in Settings)."
      >
        <X className="w-3 h-3" />
      </button>
    </div>
  );
};
