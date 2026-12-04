import React from 'react';
import { createPortal } from 'react-dom';
import {
  Disc3,
  GripVertical,
  LayoutGrid,
  Music2,
  Plug,
  Sliders,
  Sparkles,
  Volume2,
  Waves,
} from 'lucide-react';
import { StudioDragPayload, useDragStore } from '../store/useDragStore';

function renderDragIcon(payload: StudioDragPayload) {
  const cls = 'w-3.5 h-3.5 shrink-0';
  switch (payload.kind) {
    case 'panel':
      return <LayoutGrid className={cls} />;
    case 'synth_preset':
      return <Sparkles className={cls} />;
    case 'sf2_instrument':
      return <Music2 className={cls} />;
    case 'drum_kit':
      return <Disc3 className={cls} />;
    case 'sfx_sample':
      return <Volume2 className={cls} />;
    case 'plugin':
      return <Plug className={cls} />;
    case 'track':
      return <GripVertical className={cls} />;
    case 'clip':
      return <Waves className={cls} />;
    case 'note':
      return <Music2 className={cls} />;
    case 'fx_module':
      return <Sliders className={cls} />;
  }
}

/**
 * Global GPU-accelerated floating Studio Drag Preview Card.
 * Gives every drag across Virgo Studio (panels, instruments, SFX, plugins, clips, tracks, notes, FX)
 * crisp, physical "grabbed object" feedback + live drop target cues.
 */
export const StudioDragOverlay: React.FC = () => {
  const active = useDragStore((s) => s.active);
  if (!active || typeof document === 'undefined') return null;

  const accent = active.accent || 'var(--v-primary-green)';
  const maxW = 248;
  const clampedX = Math.max(8, Math.min(window.innerWidth - maxW - 12, active.x + 16));
  const clampedY = Math.max(8, Math.min(window.innerHeight - 86, active.y + 14));

  return createPortal(
    <div
      style={{
        position: 'fixed',
        left: 0,
        top: 0,
        transform: `translate3d(${clampedX}px, ${clampedY}px, 0)`,
        maxWidth: maxW,
        borderColor: active.validDrop ? accent : 'var(--v-border)',
      }}
      className="z-[9998] pointer-events-none virgo-drag-ghost rounded-xl virgo-panel border-2 shadow-[0_18px_40px_rgba(0,0,0,0.65)] overflow-hidden select-none"
    >
      <div className="flex items-stretch">
        <div className="w-1.5 shrink-0" style={{ backgroundColor: accent }} />
        <div className="px-2.5 py-2 min-w-0 flex-1 space-y-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className="w-5 h-5 rounded-md flex items-center justify-center shrink-0"
              style={{
                backgroundColor: `color-mix(in srgb, ${accent} 20%, transparent)`,
                color: accent,
              }}
            >
              {renderDragIcon(active.payload)}
            </span>
            <span className="text-[11.5px] font-semibold text-[var(--v-text)] truncate">
              {active.title}
            </span>
            {active.badge && (
              <span className="px-1.5 py-0.5 rounded text-[9px] font-mono font-bold uppercase bg-[var(--v-elevated)] text-[var(--v-primary-yellow)] shrink-0">
                {active.badge}
              </span>
            )}
          </div>
          {active.subtitle && (
            <div className="text-[10px] text-[var(--v-muted)] truncate leading-tight">
              {active.subtitle}
            </div>
          )}
          {active.hint && (
            <div
              className={`text-[9.5px] font-mono px-1.5 py-0.5 rounded inline-flex items-center gap-1 ${
                active.validDrop
                  ? 'bg-emerald-500/20 text-[var(--v-primary-green)] border border-emerald-500/40'
                  : 'bg-[var(--v-surface)] text-[var(--v-muted)] border border-[var(--v-border-soft)]'
              }`}
            >
              <span>{active.hint}</span>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
