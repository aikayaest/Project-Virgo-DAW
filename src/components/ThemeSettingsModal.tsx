import React from 'react';
import { Check, Palette, Sparkles, X } from 'lucide-react';
import { useDawStore, VirgoIconId, VirgoThemeId } from '../store/useDawStore';

const THEMES: Array<{
  id: VirgoThemeId;
  name: string;
  subtitle: string;
  swatches: [string, string, string, string, string];
}> = [
  {
    id: 'cosmic-temple',
    name: 'Cosmic Temple Dark',
    subtitle: 'Obsidian-violet studio canvas, luminous emerald & starlight gold primaries, amethyst & rose support.',
    swatches: ['#0b0913', '#4ade80', '#facc15', '#a855f7', '#ec4899'],
  },
  {
    id: 'botanical-sanctuary',
    name: 'Botanical Sanctuary',
    subtitle: 'Deep forest-emerald canvas, chartreuse & sunlit yellow primaries, orchid-pink & plum accents.',
    swatches: ['#07110c', '#84cc16', '#fde047', '#f472b6', '#c084fc'],
  },
  {
    id: 'neon-mythwave',
    name: 'Neon Mythwave',
    subtitle: 'Midnight-plum canvas, electric green & solar yellow primaries with vivid magenta-violet synth glow.',
    swatches: ['#100719', '#34d399', '#fde047', '#f43f5e', '#c084fc'],
  },
];

const ICONS: Array<{ id: VirgoIconId; name: string; desc: string; file: string }> = [
  {
    id: 'virgo-constellation-medallion',
    name: 'Constellation Medallion',
    desc: 'Virgo star-map & Spica framed in a Greek golden-emerald laurel ring',
    file: './icons/virgo-constellation-medallion.svg',
  },
  {
    id: 'virgo-constellation-lyre',
    name: 'Constellation + Lyre',
    desc: 'Golden Greek kithara lyre interwoven with Virgo starlight',
    file: './icons/virgo-constellation-lyre.svg',
  },
  {
    id: 'virgo-glyph-starlight',
    name: 'Virgo Monogram & Starlight',
    desc: 'Minimalist emerald-gold Virgo monogram emblem with Parthenos Spica spark',
    file: './icons/virgo-glyph-starlight.svg',
  },
];

export const ThemeSettingsModal: React.FC = () => {
  const {
    showSettingsModal,
    setShowSettingsModal,
    theme,
    setTheme,
    iconId,
    setIconId,
  } = useDawStore();

  if (!showSettingsModal) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="virgo-panel border border-[var(--v-border)] rounded-lg w-full max-w-2xl overflow-hidden shadow-2xl">
        <div className="virgo-accent-bar" />
        <div className="px-4 py-3 border-b border-[var(--v-border)] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Palette className="w-4 h-4 text-[var(--v-primary-yellow)]" />
            <h2 className="text-sm font-semibold text-white">Virgo DAW · Studio Appearance &amp; Theme</h2>
          </div>
          <button onClick={() => setShowSettingsModal(false)} className="text-[var(--v-muted)] hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-5 text-xs">
          {/* Theme Picker */}
          <div className="space-y-2">
            <div className="text-[11px] font-mono uppercase tracking-wider text-[var(--v-primary-green)] flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5" /> Color Theme (Green &amp; Yellow Primary · Purple &amp; Pink Support)
            </div>
            <div className="grid grid-cols-1 gap-2">
              {THEMES.map((t) => {
                const active = theme === t.id;
                return (
                  <button
                    key={t.id}
                    onClick={() => setTheme(t.id)}
                    className={`w-full text-left p-3 rounded-md border transition-all flex items-center justify-between gap-3 ${
                      active
                        ? 'bg-[var(--v-elevated)] border-[var(--v-primary-green)] ring-1 ring-[var(--v-primary-yellow)]/50'
                        : 'virgo-bg border-[var(--v-border)] hover:border-[var(--v-support-purple)]'
                    }`}
                  >
                    <div className="space-y-0.5">
                      <div className="font-semibold text-sm text-white flex items-center gap-2">
                        <span>{t.name}</span>
                        {active && (
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/20 text-[var(--v-primary-green)] flex items-center gap-1">
                            <Check className="w-3 h-3" /> Active
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-[var(--v-muted)]">{t.subtitle}</div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {t.swatches.map((hex, i) => (
                        <span
                          key={i}
                          className="w-5 h-5 rounded-full border border-white/25 shadow-sm"
                          style={{ backgroundColor: hex }}
                          title={hex}
                        />
                      ))}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Live App Header Icon Picker */}
          <div className="space-y-2">
            <div className="text-[11px] font-mono uppercase tracking-wider text-[var(--v-support-pink)]">
              Virgo Constellation Emblem (SVG Header Icon)
            </div>
            <div className="grid grid-cols-3 gap-2.5">
              {ICONS.map((ic) => {
                const active = iconId === ic.id;
                return (
                  <button
                    key={ic.id}
                    onClick={() => setIconId(ic.id)}
                    className={`p-2.5 rounded-md border text-center flex flex-col items-center gap-2 transition-all ${
                      active
                        ? 'bg-[var(--v-elevated)] border-[var(--v-primary-yellow)]'
                        : 'virgo-bg border-[var(--v-border)] hover:border-[var(--v-support-pink)]'
                    }`}
                  >
                    <img src={ic.file} alt={ic.name} className="w-16 h-16 rounded-lg shadow" />
                    <div className="font-semibold text-white text-[11px] leading-tight">{ic.name}</div>
                    <div className="text-[10px] text-[var(--v-muted)] leading-snug">{ic.desc}</div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="text-[10px] font-mono text-[var(--v-muted)] flex items-center justify-between pt-2 border-t border-[var(--v-border)]">
            <span>Parthenos ↔ Virgo Constellation Studio Ecosystem</span>
            <span>Settings saved automatically</span>
          </div>
        </div>
      </div>
    </div>
  );
};
