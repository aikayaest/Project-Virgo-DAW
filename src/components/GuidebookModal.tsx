import React, { useEffect, useMemo, useState } from 'react';
import { BookOpen, Compass, Gamepad2, GraduationCap, Lightbulb, Search, Sliders, Sparkles, Volume2, X } from 'lucide-react';
import { GUIDE_CATEGORY_LABELS_TR, GUIDEBOOK_ENTRIES, GuideEntry } from '../data/guidebook';
import { useDawStore } from '../store/useDawStore';
import { useI18n } from '../data/i18n';

type GuideSection = 'basics' | 'play' | 'pro';

const SECTION_CATEGORIES: Record<GuideSection, Array<GuideEntry['category']>> = {
  basics: ['Learn From Scratch', 'Getting Started', 'Beats & Rhythm', 'Melodies & Scales'],
  play: ['Play Mode Playbook'],
  pro: ['Synths & SoundFonts', 'Vocals & Auto-Tune', 'Mixing & FX', 'Mastering & AI', 'Keyboard Shortcuts'],
};

export const GuidebookModal: React.FC = () => {
  const { showGuideModal, setShowGuideModal, guideInitialTopic, helpTipsEnabled, setHelpTipsEnabled, startTour, setUiMode } =
    useDawStore();
  const { lang, t } = useI18n();

  const [section, setSection] = useState<GuideSection>('basics');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string>('All');
  const [selectedId, setSelectedId] = useState<string>('lesson-0-music-basics');

  useEffect(() => {
    const onOpenSec = (e: Event) => {
      const sec = (e as CustomEvent<GuideSection>).detail;
      if (sec === 'basics' || sec === 'play' || sec === 'pro') {
        setSection(sec);
        setCategory('All');
      }
    };
    window.addEventListener('virgo-open-guide-section', onOpenSec);
    return () => window.removeEventListener('virgo-open-guide-section', onOpenSec);
  }, []);

  // Auto-switch section when opened via a specific ? HelpTip topic
  useEffect(() => {
    if (!guideInitialTopic) return;
    const entry = GUIDEBOOK_ENTRIES.find((e) => e.id === guideInitialTopic);
    if (!entry) return;
    for (const sec of ['basics', 'play', 'pro'] as const) {
      if (SECTION_CATEGORIES[sec].includes(entry.category)) {
        setSection(sec);
        setCategory('All');
        break;
      }
    }
  }, [guideInitialTopic]);

  const activeId = guideInitialTopic && GUIDEBOOK_ENTRIES.some((e) => e.id === guideInitialTopic)
    ? guideInitialTopic
    : selectedId;

  const sectionCategories = SECTION_CATEGORIES[section];

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return GUIDEBOOK_ENTRIES.filter((entry) => {
      // When searching, search across ALL sections; otherwise scope strictly to the selected section!
      if (!q && !sectionCategories.includes(entry.category)) return false;
      if (category !== 'All' && entry.category !== category) return false;
      if (!q) return true;
      return (
        entry.title.toLowerCase().includes(q) ||
        (entry.titleTr || '').toLowerCase().includes(q) ||
        entry.shortTip.toLowerCase().includes(q) ||
        (entry.shortTipTr || '').toLowerCase().includes(q) ||
        entry.meaning.toLowerCase().includes(q) ||
        (entry.meaningTr || '').toLowerCase().includes(q) ||
        entry.soundsLike.toLowerCase().includes(q) ||
        entry.keywords.some((k) => k.toLowerCase().includes(q))
      );
    });
  }, [query, category, sectionCategories]);

  const currentEntry =
    filtered.find((e) => e.id === activeId) ||
    GUIDEBOOK_ENTRIES.find((e) => e.id === activeId) ||
    filtered[0] ||
    GUIDEBOOK_ENTRIES[0];

  if (!showGuideModal) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="virgo-panel border border-[var(--v-border)] rounded-xl w-full max-w-4xl h-[82vh] flex flex-col overflow-hidden shadow-2xl">
        <div className="virgo-accent-bar" />
        {/* Header */}
        <div className="px-4 py-3 border-b border-[var(--v-border)] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2">
            <BookOpen className="w-4 h-4 text-[var(--v-primary-yellow)]" />
            <div>
              <h2 className="text-sm font-bold text-white">{t('guide_title')}</h2>
              <p className="text-[10px] text-[var(--v-muted)]">
                {lang === 'tr'
                  ? 'Sıfırdan müzik yapım dersleri, kısayollar ve tüm stüdyo terimlerinin sade açıklamaları'
                  : 'Step-by-step beginner lessons, shortcuts, and plain-English explanations for every studio tool'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => startTour('play')}
              className="studio-btn border-[var(--v-primary-green)]/60 text-[var(--v-primary-yellow)]"
            >
              <Compass className="w-3.5 h-3.5 text-[var(--v-primary-green)]" /> Play Mode Tour
            </button>
            <button
              onClick={() => startTour('pro')}
              className="studio-btn border-[var(--v-support-purple)]/60 text-slate-100"
            >
              <Compass className="w-3.5 h-3.5 text-[var(--v-support-pink)]" /> Pro Studio Tour
            </button>
            <label className="flex items-center gap-1.5 text-xs text-slate-200 cursor-pointer bg-[var(--v-surface)] border border-[var(--v-border)] px-2.5 py-1 rounded">
              <input
                type="checkbox"
                checked={helpTipsEnabled}
                onChange={(e) => setHelpTipsEnabled(e.target.checked)}
              />
              <span>? Hover Hints</span>
            </label>
            <button onClick={() => setShowGuideModal(false)} className="text-[var(--v-muted)] hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 3 Clear Top-Level Guide Sections: Music Basics · Play Mode · Pro Studio */}
        <div className="px-4 pt-2 border-b border-[var(--v-border)] flex items-center gap-1.5 bg-black/25 shrink-0">
          {(
            [
              { id: 'basics' as GuideSection, label: lang === 'tr' ? 'Müzik Temelleri & Terimler' : 'Music Basics & Theory', icon: <GraduationCap className="w-3.5 h-3.5" /> },
              { id: 'play' as GuideSection, label: lang === 'tr' ? 'Play Mode Rehberi' : 'Play Mode Guide', icon: <Gamepad2 className="w-3.5 h-3.5" /> },
              { id: 'pro' as GuideSection, label: lang === 'tr' ? 'Pro Stüdyo Rehberi' : 'Pro Studio Guide', icon: <Sliders className="w-3.5 h-3.5" /> },
            ]
          ).map((sec) => {
            const active = section === sec.id;
            return (
              <button
                key={sec.id}
                onClick={() => {
                  setSection(sec.id);
                  setCategory('All');
                  setQuery('');
                }}
                className={`px-3.5 py-2 text-xs font-semibold flex items-center gap-1.5 border-b-2 transition-colors ${
                  active
                    ? 'border-[var(--v-primary-green)] text-[var(--v-primary-yellow)] bg-[var(--v-elevated)]/60 rounded-t'
                    : 'border-transparent text-[var(--v-muted)] hover:text-white'
                }`}
              >
                <span className={active ? 'text-[var(--v-primary-green)]' : ''}>{sec.icon}</span>
                <span>{sec.label}</span>
              </button>
            );
          })}
        </div>

        {/* Search & Sub-Category Pills for Active Section */}
        <div className="px-4 py-2.5 border-b border-[var(--v-border)] space-y-2 virgo-bg shrink-0">
          <div className="relative">
            <Search className="w-4 h-4 text-[var(--v-primary-green)] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('guide_search')}
              autoFocus
              className="studio-input w-full pl-9 py-2 text-xs"
            />
          </div>
          {sectionCategories.length > 1 && (
            <div className="flex flex-wrap gap-1">
              {(['All', ...sectionCategories] as const).map((cat) => (
                <button
                  key={cat}
                  onClick={() => setCategory(cat)}
                  className={`studio-btn text-[11px] py-0.5 ${category === cat ? 'studio-btn-active' : ''}`}
                >
                  {lang === 'tr' ? GUIDE_CATEGORY_LABELS_TR[cat] || cat : cat}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Two-Pane Reader */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          {/* Left Topic List */}
          <div className="w-72 shrink-0 border-r border-[var(--v-border)] overflow-y-auto p-2 space-y-1 virgo-bg">
            {filtered.length === 0 && (
              <div className="p-4 text-xs text-[var(--v-muted)] text-center">
                No entries matched "{query}". Try words like "beat", "vocal", "bass", "reverb", or "loud".
              </div>
            )}
            {filtered.map((entry) => {
              const active = currentEntry?.id === entry.id;
              return (
                <button
                  key={entry.id}
                  onClick={() => {
                    useDawStore.setState({ guideInitialTopic: null });
                    setSelectedId(entry.id);
                  }}
                  className={`w-full text-left p-2.5 rounded-lg border transition-colors ${
                    active
                      ? 'bg-[var(--v-elevated)] border-[var(--v-primary-green)] text-white'
                      : 'border-transparent hover:bg-[var(--v-surface)] text-slate-300'
                  }`}
                >
                  <div className="text-xs font-semibold leading-snug">
                    {lang === 'tr' && entry.titleTr ? entry.titleTr : entry.title}
                  </div>
                  <div className="text-[10px] font-mono text-[var(--v-primary-yellow)] mt-0.5">
                    {lang === 'tr' ? GUIDE_CATEGORY_LABELS_TR[entry.category] || entry.category : entry.category}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Right Detailed Article */}
          {currentEntry && (
            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              <div>
                <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded bg-[var(--v-support-purple)]/20 text-[var(--v-support-pink)] border border-[var(--v-support-purple)]/40">
                  {lang === 'tr' ? GUIDE_CATEGORY_LABELS_TR[currentEntry.category] || currentEntry.category : currentEntry.category}
                </span>
                <h3 className="text-lg font-bold text-white mt-2">
                  {lang === 'tr' && currentEntry.titleTr ? currentEntry.titleTr : currentEntry.title}
                </h3>
                <p className="text-xs text-[var(--v-primary-yellow)] mt-1 font-medium">
                  {lang === 'tr' && currentEntry.shortTipTr ? currentEntry.shortTipTr : currentEntry.shortTip}
                </p>
              </div>

              <div className="virgo-bg border border-[var(--v-border)] rounded-lg p-3.5 space-y-1.5">
                <div className="text-[11px] font-semibold text-[var(--v-primary-green)] flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5" /> {lang === 'tr' ? 'Ne İşe Yarar?' : 'What It Means (Plain English)'}
                </div>
                <p className="text-xs text-slate-200 leading-relaxed whitespace-pre-line">
                  {lang === 'tr' && currentEntry.meaningTr ? currentEntry.meaningTr : currentEntry.meaning}
                </p>
              </div>

              <div className="virgo-bg border border-[var(--v-border)] rounded-lg p-3.5 space-y-1.5">
                <div className="text-[11px] font-semibold text-[var(--v-accent-blue)] flex items-center gap-1.5">
                  <Volume2 className="w-3.5 h-3.5" /> {lang === 'tr' ? 'Nasıl Duyulur?' : 'What It Sounds Like / Does'}
                </div>
                <p className="text-xs text-slate-200 leading-relaxed">
                  {lang === 'tr' && currentEntry.soundsLikeTr ? currentEntry.soundsLikeTr : currentEntry.soundsLike}
                </p>
              </div>

              <div className="bg-emerald-950/30 border border-[var(--v-primary-green)]/40 rounded-lg p-3.5 space-y-2.5">
                <div className="text-[11px] font-semibold text-[var(--v-primary-yellow)] flex items-center gap-1.5">
                  <Lightbulb className="w-3.5 h-3.5" /> {lang === 'tr' ? 'Şimdi Dene!' : 'Try This!'}
                </div>
                <p className="text-xs text-emerald-100 leading-relaxed">
                  {lang === 'tr' && currentEntry.tryThisTr ? currentEntry.tryThisTr : currentEntry.tryThis}
                </p>
                {currentEntry.playModeJump && (
                  <button
                    onClick={() => {
                      const target = currentEntry.playModeJump;
                      setUiMode('play');
                      setShowGuideModal(false);
                      window.setTimeout(() => {
                        window.dispatchEvent(new CustomEvent('virgo-playmode-tab', { detail: target }));
                      }, 80);
                    }}
                    className="px-3 py-1.5 rounded-md text-xs font-bold bg-[var(--v-primary-green)] text-black hover:brightness-110 transition-all"
                  >
                    {lang === 'tr' ? 'Play Mode\'da Şimdi Dene →' : 'Open & Try in Play Mode →'}
                  </button>
                )}
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-[var(--v-border)] text-[11px] text-[var(--v-muted)]">
                <span className="flex items-center gap-1.5">
                  <Compass className="w-3.5 h-3.5 text-[var(--v-support-pink)]" />
                  <span>
                    {lang === 'tr' ? 'Nerede bulunur:' : 'Where to find it:'}{' '}
                    <strong className="text-slate-200">
                      {lang === 'tr' && currentEntry.whereTr ? currentEntry.whereTr : currentEntry.where}
                    </strong>
                  </span>
                </span>
                <span className="font-mono text-[10px]">
                  Tags: {currentEntry.keywords.slice(0, 4).join(', ')}
                </span>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
