import React, { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  Compass,
  Gamepad2,
  GraduationCap,
  Lightbulb,
  MapPin,
  Search,
  Sliders,
  Sparkles,
  Volume2,
  X,
} from 'lucide-react';
import { GUIDE_CATEGORY_LABELS_TR, GUIDEBOOK_ENTRIES, GuideEntry } from '../data/guidebook';
import { useShallow } from 'zustand/react/shallow';
import { useDawStore } from '../store/useDawStore';
import { useI18n } from '../data/i18n';

type GuideSection = 'basics' | 'play' | 'pro';

const SECTION_CATEGORIES: Record<GuideSection, Array<GuideEntry['category']>> = {
  basics: ['Learn From Scratch', 'Getting Started', 'Beats & Rhythm', 'Melodies & Scales'],
  play: ['Play Mode Playbook'],
  pro: ['Synths & SoundFonts', 'Vocals & Auto-Tune', 'Mixing & FX', 'Mastering & AI', 'Keyboard Shortcuts'],
};

export const GuidebookModal: React.FC = () => {
  const {
    showGuideModal,
    setShowGuideModal,
    guideInitialTopic,
    helpTipsEnabled,
    setHelpTipsEnabled,
    startTour,
    setUiMode,
  } = useDawStore(
    useShallow((s) => ({
      showGuideModal: s.showGuideModal,
      setShowGuideModal: s.setShowGuideModal,
      guideInitialTopic: s.guideInitialTopic,
      helpTipsEnabled: s.helpTipsEnabled,
      setHelpTipsEnabled: s.setHelpTipsEnabled,
      startTour: s.startTour,
      setUiMode: s.setUiMode,
    }))
  );
  const { lang, t } = useI18n();
  const isTr = lang === 'tr';

  const [section, setSection] = useState<GuideSection>('basics');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string>('All');
  const [selectedId, setSelectedId] = useState<string>('lesson-0-music-basics');
  const [deepDiveOpen, setDeepDiveOpen] = useState<boolean>(true);

  useEffect(() => {
    const onOpenSec = (e: Event) => {
      const sec = (e as CustomEvent<GuideSection>).detail;
      if (sec === 'basics' || sec === 'play' || sec === 'pro') {
        setSection(sec);
        setCategory('All');
        setQuery('');
      }
    };
    window.addEventListener('virgo-open-guide-section', onOpenSec);
    return () => window.removeEventListener('virgo-open-guide-section', onOpenSec);
  }, []);

  // Sync cleanly when opened from a specific ? HelpTip topic
  useEffect(() => {
    if (!guideInitialTopic) return;
    const entry = GUIDEBOOK_ENTRIES.find((e) => e.id === guideInitialTopic);
    if (!entry) return;
    setSelectedId(entry.id);
    setQuery('');
    setCategory('All');
    for (const sec of ['basics', 'play', 'pro'] as const) {
      if (SECTION_CATEGORIES[sec].includes(entry.category)) {
        setSection(sec);
        break;
      }
    }
    // Clear initial topic after adopting it so subsequent clicks always work cleanly
    useDawStore.setState({ guideInitialTopic: null });
  }, [guideInitialTopic]);

  const sectionCategories = SECTION_CATEGORIES[section];

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return GUIDEBOOK_ENTRIES.filter((entry) => {
      if (!q && !sectionCategories.includes(entry.category)) return false;
      if (!q && category !== 'All' && entry.category !== category) return false;
      if (!q) return true;
      return (
        entry.title.toLowerCase().includes(q) ||
        (entry.titleTr || '').toLowerCase().includes(q) ||
        entry.shortTip.toLowerCase().includes(q) ||
        (entry.shortTipTr || '').toLowerCase().includes(q) ||
        entry.meaning.toLowerCase().includes(q) ||
        (entry.meaningTr || '').toLowerCase().includes(q) ||
        (entry.deepDive || '').toLowerCase().includes(q) ||
        entry.soundsLike.toLowerCase().includes(q) ||
        entry.keywords.some((k) => k.toLowerCase().includes(q))
      );
    });
  }, [query, category, sectionCategories]);

  // Auto-select first matching topic when switching section/filter if current selection is outside list
  const currentEntry =
    filtered.find((e) => e.id === selectedId) ||
    filtered[0] ||
    GUIDEBOOK_ENTRIES[0];

  useEffect(() => {
    if (!showGuideModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowGuideModal(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showGuideModal, setShowGuideModal]);

  if (!showGuideModal) return null;

  const entryTitle = isTr && currentEntry.titleTr ? currentEntry.titleTr : currentEntry.title;
  const entryShort = isTr && currentEntry.shortTipTr ? currentEntry.shortTipTr : currentEntry.shortTip;
  const entryMeaning = isTr && currentEntry.meaningTr ? currentEntry.meaningTr : currentEntry.meaning;
  const entryDeepDive = isTr && currentEntry.deepDiveTr ? currentEntry.deepDiveTr : currentEntry.deepDive;
  const entrySoundsLike = isTr && currentEntry.soundsLikeTr ? currentEntry.soundsLikeTr : currentEntry.soundsLike;
  const entryTryThis = isTr && currentEntry.tryThisTr ? currentEntry.tryThisTr : currentEntry.tryThis;
  const entryWhere = isTr && currentEntry.whereTr ? currentEntry.whereTr : currentEntry.where;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) setShowGuideModal(false);
      }}
    >
      <div className="virgo-panel border border-[var(--v-border)] rounded-xl w-full max-w-5xl h-[84vh] flex flex-col overflow-hidden shadow-2xl virgo-modal-enter">
        <div className="virgo-accent-bar" />

        {/* Friendly Top Header */}
        <div className="px-5 py-3.5 border-b border-[var(--v-border)] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[var(--v-surface)] border border-[var(--v-border)] flex items-center justify-center">
              <BookOpen className="w-4 h-4 text-[var(--v-primary-yellow)]" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-white leading-tight">{t('guide_title')}</h2>
              <p className="text-[11px] text-[var(--v-muted)] mt-0.5">
                {isTr
                  ? 'Üstte hızlı sade özet, altta ayrıntılı rehber — müzik yapmaya yeni başlayanlar ve üreticiler için.'
                  : 'Quick plain-English answers at the top, full deep-dive guides below — friendly for beginners and producers.'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              onClick={() => {
                setShowGuideModal(false);
                startTour('play');
              }}
              className="studio-btn border-[var(--v-primary-green)]/50 text-[var(--v-primary-yellow)]"
            >
              <Compass className="w-3.5 h-3.5 text-[var(--v-primary-green)]" /> Play Mode Tour
            </button>
            <button
              onClick={() => {
                setShowGuideModal(false);
                startTour('pro');
              }}
              className="studio-btn border-[var(--v-support-purple)]/50"
            >
              <Compass className="w-3.5 h-3.5 text-[var(--v-support-pink)]" /> Pro Studio Tour
            </button>
            <label className="flex items-center gap-1.5 text-xs text-[var(--v-text)] cursor-pointer bg-[var(--v-surface)] border border-[var(--v-border)] px-2.5 py-1 rounded">
              <input
                type="checkbox"
                checked={helpTipsEnabled}
                onChange={(e) => setHelpTipsEnabled(e.target.checked)}
              />
              <span>? Hints</span>
            </label>
            <button
              onClick={() => setShowGuideModal(false)}
              className="p-1.5 rounded hover:bg-white/10 text-[var(--v-muted)] hover:text-white"
              aria-label="Close Guidebook"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Clean Section Tabs + Inline Search */}
        <div className="px-5 py-2.5 border-b border-[var(--v-border)] flex flex-wrap items-center justify-between gap-3 bg-black/15 shrink-0">
          <div className="flex items-center gap-1.5">
            {(
              [
                {
                  id: 'basics' as GuideSection,
                  label: isTr ? 'Başlangıç & Müzik Temelleri' : 'Start Here & Basics',
                  icon: <GraduationCap className="w-3.5 h-3.5" />,
                },
                {
                  id: 'play' as GuideSection,
                  label: isTr ? 'Play Mode Rehberi' : 'Play Mode Guide',
                  icon: <Gamepad2 className="w-3.5 h-3.5" />,
                },
                {
                  id: 'pro' as GuideSection,
                  label: isTr ? 'Pro Stüdyo Rehberi' : 'Pro Studio Guide',
                  icon: <Sliders className="w-3.5 h-3.5" />,
                },
              ]
            ).map((sec) => {
              const active = !query.trim() && section === sec.id;
              return (
                <button
                  key={sec.id}
                  onClick={() => {
                    setSection(sec.id);
                    setCategory('All');
                    setQuery('');
                  }}
                  className={`px-3 py-1.5 rounded-md text-xs font-semibold flex items-center gap-1.5 border transition-colors ${
                    active
                      ? 'bg-[var(--v-elevated)] border-[var(--v-primary-green)]/70 text-[var(--v-primary-yellow)]'
                      : 'border-transparent text-[var(--v-muted)] hover:text-white hover:bg-[var(--v-surface)]'
                  }`}
                >
                  <span className={active ? 'text-[var(--v-primary-green)]' : ''}>{sec.icon}</span>
                  <span>{sec.label}</span>
                </button>
              );
            })}
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 text-[var(--v-muted)] absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('guide_search')}
              className="studio-input w-full pl-8 py-1.5 text-xs"
            />
          </div>
        </div>

        {/* Two-Pane Calm Reader */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          {/* Left Topic Sidebar */}
          <div className="w-72 shrink-0 border-r border-[var(--v-border)] flex flex-col min-h-0 virgo-bg">
            {!query.trim() && sectionCategories.length > 1 && (
              <div className="p-2.5 border-b border-[var(--v-border-soft)] flex flex-wrap gap-1 shrink-0">
                {(['All', ...sectionCategories] as const).map((cat) => (
                  <button
                    key={cat}
                    onClick={() => setCategory(cat)}
                    className={`px-2 py-0.5 rounded text-[10.5px] font-medium border transition-colors ${
                      category === cat
                        ? 'bg-[var(--v-elevated)] border-[var(--v-primary-green)]/70 text-[var(--v-primary-yellow)]'
                        : 'border-transparent text-[var(--v-muted)] hover:text-white hover:bg-[var(--v-surface)]'
                    }`}
                  >
                    {isTr ? GUIDE_CATEGORY_LABELS_TR[cat] || cat : cat}
                  </button>
                ))}
              </div>
            )}

            <div className="flex-1 overflow-y-auto p-2.5 space-y-1">
              {filtered.length === 0 ? (
                <div className="p-4 text-xs text-[var(--v-muted)] text-center leading-relaxed">
                  {isTr
                    ? `"${query}" ile eşleşen konu yok. "ritim", "vokal", "bas", "reverb" gibi kelimeler deneyin.`
                    : `No topics matched "${query}". Try "beat", "vocal", "bass", "group", or "reverb".`}
                </div>
              ) : (
                filtered.map((entry) => {
                  const active = currentEntry?.id === entry.id;
                  return (
                    <button
                      key={entry.id}
                      onClick={() => setSelectedId(entry.id)}
                      className={`w-full text-left px-3 py-2.5 rounded-lg border transition-all ${
                        active
                          ? 'bg-[var(--v-elevated)] border-[var(--v-primary-green)]/70 text-white shadow-sm'
                          : 'border-transparent hover:bg-[var(--v-surface)] text-slate-300'
                      }`}
                    >
                      <div className="text-xs font-semibold leading-snug">
                        {isTr && entry.titleTr ? entry.titleTr : entry.title}
                      </div>
                      <div className="text-[10px] text-[var(--v-muted)] mt-0.5 truncate">
                        {isTr ? GUIDE_CATEGORY_LABELS_TR[entry.category] || entry.category : entry.category}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Right Reader: Quick Summary First, Full Guide Below */}
          {currentEntry && (
            <div className="flex-1 overflow-y-auto px-7 py-6 space-y-5">
              {/* Topic Header */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded bg-[var(--v-surface)] text-[var(--v-primary-green)] border border-[var(--v-border)]">
                    {isTr ? GUIDE_CATEGORY_LABELS_TR[currentEntry.category] || currentEntry.category : currentEntry.category}
                  </span>
                  <span className="text-[10.5px] text-[var(--v-muted)] inline-flex items-center gap-1">
                    <MapPin className="w-3 h-3 text-[var(--v-support-pink)]" />
                    {entryWhere}
                  </span>
                </div>
                <h3 className="text-xl font-bold text-white tracking-tight">{entryTitle}</h3>
              </div>

              {/* 1. QUICK ANSWER (Always right at the top for fast browsing!) */}
              <div className="rounded-xl p-4 bg-[var(--v-surface)] border border-[var(--v-primary-yellow)]/45 space-y-1.5">
                <div className="text-[10.5px] font-mono uppercase tracking-wider text-[var(--v-primary-yellow)] font-bold">
                  {isTr ? 'Hızlı Özet (3 Saniyede Anla)' : 'Quick Plain-English Answer'}
                </div>
                <p className="text-[13.5px] text-[var(--v-text)] leading-relaxed font-medium">
                  {entryShort}
                </p>
              </div>

              {/* 2. READ MORE / FULL GUIDE (Collapsible so browsers stay calm, learners get full depth) */}
              <div className="rounded-xl border border-[var(--v-border)] virgo-bg overflow-hidden">
                <button
                  onClick={() => setDeepDiveOpen((o) => !o)}
                  className="w-full px-4 py-3 flex items-center justify-between text-left hover:bg-white/5 transition-colors"
                >
                  <span className="text-xs font-semibold text-[var(--v-primary-green)] flex items-center gap-2">
                    <Sparkles className="w-3.5 h-3.5" />
                    {isTr ? 'Detaylı Rehber & Nasıl Çalışır?' : 'Read More — Full Guide & How It Works'}
                  </span>
                  {deepDiveOpen ? (
                    <ChevronDown className="w-4 h-4 text-[var(--v-muted)]" />
                  ) : (
                    <ChevronRight className="w-4 h-4 text-[var(--v-muted)]" />
                  )}
                </button>

                {deepDiveOpen && (
                  <div className="px-4 pb-4 pt-1 space-y-4 border-t border-[var(--v-border-soft)]">
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-semibold text-white">
                        {isTr ? 'Açıklama' : 'In Plain English'}
                      </div>
                      <p className="text-[12.5px] text-slate-200 leading-relaxed whitespace-pre-line">
                        {entryMeaning}
                      </p>
                    </div>

                    {entryDeepDive && (
                      <div className="space-y-1.5 pt-2 border-t border-[var(--v-border-soft)]">
                        <div className="text-[11px] font-semibold text-[var(--v-primary-yellow)]">
                          {isTr ? 'Adım Adım Derinlemesine Rehber' : 'Step-by-Step Deep Dive'}
                        </div>
                        <p className="text-[12.5px] text-slate-200 leading-relaxed whitespace-pre-line">
                          {entryDeepDive}
                        </p>
                      </div>
                    )}

                    <div className="space-y-1.5 pt-2 border-t border-[var(--v-border-soft)]">
                      <div className="text-[11px] font-semibold text-[var(--v-accent-blue)] flex items-center gap-1.5">
                        <Volume2 className="w-3.5 h-3.5" />
                        {isTr ? 'Nasıl Duyulur / Ne Yapar?' : 'What It Sounds Like / Does'}
                      </div>
                      <p className="text-[12.5px] text-slate-200 leading-relaxed">
                        {entrySoundsLike}
                      </p>
                    </div>
                  </div>
                )}
              </div>

              {/* 3. HANDS-ON TRY THIS CARD */}
              <div className="rounded-xl p-4 bg-[var(--v-surface)] border border-[var(--v-primary-green)]/45 space-y-2.5">
                <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--v-primary-green)] flex items-center gap-1.5">
                  <Lightbulb className="w-3.5 h-3.5 text-[var(--v-primary-yellow)]" />
                  {isTr ? 'Şimdi Dene!' : 'Try This Right Now'}
                </div>
                <p className="text-[12.5px] text-[var(--v-text)] leading-relaxed">{entryTryThis}</p>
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
                    className="px-3.5 py-1.5 rounded-md text-xs font-bold bg-[var(--v-primary-green)] text-black hover:brightness-110 transition-all"
                  >
                    {isTr ? "Play Mode'da Şimdi Dene →" : 'Open & Try in Play Mode →'}
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
