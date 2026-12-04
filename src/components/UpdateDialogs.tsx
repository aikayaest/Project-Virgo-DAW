import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  ArrowRight,
  ArrowUpCircle,
  CheckCircle2,
  ExternalLink,
  FileText,
  History,
  PlusCircle,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import { virgoBridge } from '../ipc/virgoBridge';

export interface VirgoUpdateInfo {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  signedUpdaterAvailable?: boolean;
  summary?: string;
  changelog?: string;
  releaseUrl?: string;
  error?: string | null;
}

type ChangeKind = 'added' | 'changed' | 'fixed' | 'other';

interface ChangeSection {
  kind: ChangeKind;
  title: string;
  items: string[];
}

interface ReleaseEntry {
  version: string;
  date: string;
  sections: ChangeSection[];
}

function classifySection(heading: string): ChangeKind {
  const h = heading.trim().toLowerCase();
  if (h.startsWith('add') || h.startsWith('new') || h.startsWith('feat')) return 'added';
  if (h.startsWith('fix') || h.startsWith('bug')) return 'fixed';
  if (h.startsWith('chang') || h.startsWith('improv') || h.startsWith('updat') || h.startsWith('enhanc')) {
    return 'changed';
  }
  return 'other';
}

export function parseChangelog(md: string): ReleaseEntry[] {
  if (!md || !md.trim()) return [];
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const releases: ReleaseEntry[] = [];
  let curRelease: ReleaseEntry | null = null;
  let curSection: ChangeSection | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line === '---' || line === '***') continue;

    // Release header: ## [1.11.2] - 2026-12-04  or  ## v1.11.2
    const relMatch = line.match(/^##\s+\[?v?([0-9]+\.[0-9]+\.[0-9]+[^\]]*)\]?(?:\s*[-–—]\s*(.+))?$/);
    if (relMatch) {
      curRelease = {
        version: relMatch[1].trim(),
        date: (relMatch[2] || '').trim(),
        sections: [],
      };
      releases.push(curRelease);
      curSection = null;
      continue;
    }

    // Category subheader: ### Added / ### Changed / ### Fixed
    const secMatch = line.match(/^###\s+(.+)$/);
    if (secMatch && curRelease) {
      const title = secMatch[1].trim();
      curSection = {
        kind: classifySection(title),
        title,
        items: [],
      };
      curRelease.sections.push(curSection);
      continue;
    }

    // Bullet item: - Something or * Something
    const bulletMatch = line.match(/^[-*]\s+(.+)$/);
    if (bulletMatch && curRelease) {
      if (!curSection) {
        curSection = { kind: 'other', title: 'Highlights', items: [] };
        curRelease.sections.push(curSection);
      }
      curSection.items.push(bulletMatch[1].trim());
      continue;
    }
  }

  return releases.filter((r) => r.sections.some((s) => s.items.length > 0));
}

/** Renders inline Markdown (**bold**, `code`) into clean React spans with zero raw syntax. */
function renderInlineMarkdown(text: string): React.ReactNode[] {
  const tokens: React.ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push(<React.Fragment key={key++}>{text.slice(lastIndex, match.index)}</React.Fragment>);
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      tokens.push(
        <strong key={key++} className="font-semibold text-[var(--v-text)]">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      tokens.push(
        <code
          key={key++}
          className="px-1.5 py-0.5 mx-0.5 rounded bg-[var(--v-elevated)] border border-[var(--v-border)] text-[10.5px] font-mono text-[var(--v-text)]"
        >
          {token.slice(1, -1)}
        </code>
      );
    }
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < text.length) {
    tokens.push(<React.Fragment key={key++}>{text.slice(lastIndex)}</React.Fragment>);
  }
  return tokens;
}

function splitLeadTitle(item: string): { lead?: string; body: string } {
  const m = item.match(/^\*\*([^*]+?)(?::\*\*|\*\*:)\s*(.+)$/);
  if (m) {
    return { lead: m[1].trim(), body: m[2].trim() };
  }
  return { body: item };
}

const SECTION_STYLE: Record<
  ChangeKind,
  {
    labelEn: string;
    labelTr: string;
    badgeClass: string;
    dotClass: string;
    Icon: React.FC<{ className?: string }>;
  }
> = {
  added: {
    labelEn: 'Added',
    labelTr: 'Yeni Özellikler',
    badgeClass:
      'bg-emerald-500/15 text-emerald-400 border-emerald-500/35',
    dotClass: 'bg-emerald-400',
    Icon: PlusCircle,
  },
  changed: {
    labelEn: 'Improved',
    labelTr: 'Geliştirmeler',
    badgeClass:
      'bg-amber-500/15 text-amber-400 border-amber-500/35',
    dotClass: 'bg-amber-400',
    Icon: SlidersHorizontal,
  },
  fixed: {
    labelEn: 'Fixed',
    labelTr: 'Düzeltmeler',
    badgeClass:
      'bg-sky-500/15 text-sky-400 border-sky-500/35',
    dotClass: 'bg-sky-400',
    Icon: Wrench,
  },
  other: {
    labelEn: 'Highlights',
    labelTr: 'Öne Çıkanlar',
    badgeClass:
      'bg-purple-500/15 text-purple-300 border-purple-500/35',
    dotClass: 'bg-purple-400',
    Icon: Sparkles,
  },
};

const ReleaseCard: React.FC<{
  release: ReleaseEntry;
  isLatest?: boolean;
  isInstalled?: boolean;
  isTr: boolean;
  compact?: boolean;
}> = ({ release, isLatest, isInstalled, isTr, compact }) => {
  const counts = useMemo(() => {
    let added = 0;
    let changed = 0;
    let fixed = 0;
    for (const s of release.sections) {
      if (s.kind === 'added') added += s.items.length;
      else if (s.kind === 'changed') changed += s.items.length;
      else if (s.kind === 'fixed') fixed += s.items.length;
    }
    return { added, changed, fixed };
  }, [release]);

  return (
    <section
      className={`rounded-xl border border-[var(--v-border)] virgo-surface/60 overflow-hidden ${
        compact ? '' : 'shadow-sm'
      }`}
    >
      {/* Release Header */}
      <div className="px-4 py-3 border-b border-[var(--v-border-soft)] virgo-header-bar flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-sm font-bold font-mono text-[var(--v-text)] tracking-tight">
            v{release.version}
          </span>
          {isLatest && (
            <span className="px-2 py-0.5 rounded-full text-[9.5px] font-mono font-bold uppercase tracking-wider bg-emerald-500/15 text-emerald-400 border border-emerald-500/35">
              {isTr ? 'En Yeni' : 'Latest'}
            </span>
          )}
          {isInstalled && (
            <span className="px-2 py-0.5 rounded-full text-[9.5px] font-mono font-semibold uppercase tracking-wider bg-[var(--v-elevated)] text-[var(--v-text)] border border-[var(--v-border)]">
              {isTr ? 'Yüklü' : 'Installed'}
            </span>
          )}
          {release.date && (
            <span className="text-[10.5px] font-mono text-[var(--v-muted)]">
              · {release.date}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5 text-[10px] font-mono">
          {counts.added > 0 && (
            <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/25">
              +{counts.added} {isTr ? 'Yeni' : 'Added'}
            </span>
          )}
          {counts.changed > 0 && (
            <span className="px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-400 border border-amber-500/25">
              {counts.changed} {isTr ? 'Geliştirme' : 'Improved'}
            </span>
          )}
          {counts.fixed > 0 && (
            <span className="px-1.5 py-0.5 rounded bg-sky-500/10 text-sky-400 border border-sky-500/25">
              {counts.fixed} {isTr ? 'Düzeltme' : 'Fixed'}
            </span>
          )}
        </div>
      </div>

      {/* Categorized Sections */}
      <div className={compact ? 'p-3.5 space-y-3.5' : 'p-4 space-y-4'}>
        {release.sections.map((sec, sIdx) => {
          const meta = SECTION_STYLE[sec.kind];
          const Icon = meta.Icon;
          return (
            <div key={sIdx} className="space-y-2">
              <div className="flex items-center gap-1.5">
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold uppercase tracking-wider border ${meta.badgeClass}`}
                >
                  <Icon className="w-3 h-3" />
                  {isTr ? meta.labelTr : meta.labelEn}
                </span>
              </div>
              <ul className="space-y-1.5">
                {sec.items.map((item, iIdx) => {
                  const { lead, body } = splitLeadTitle(item);
                  return (
                    <li
                      key={iIdx}
                      className="flex items-start gap-2.5 rounded-lg px-3 py-2 bg-[var(--v-bg)]/65 border border-[var(--v-border-soft)] text-[11.5px] leading-relaxed text-[var(--v-muted)]"
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full mt-1.5 shrink-0 ${meta.dotClass}`}
                      />
                      <div className="min-w-0 flex-1">
                        {lead ? (
                          <>
                            <span className="font-semibold text-[var(--v-text)]">{lead}</span>
                            <span className="mx-1.5 opacity-40">—</span>
                            <span>{renderInlineMarkdown(body)}</span>
                          </>
                        ) : (
                          <span>{renderInlineMarkdown(body)}</span>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </div>
    </section>
  );
};

interface UpdateAvailableModalProps {
  open: boolean;
  updateInfo: VirgoUpdateInfo | null;
  iconId: string;
  isTr: boolean;
  updating: boolean;
  updateError: string | null;
  onClose: () => void;
  onUpdateNow: () => void;
  onOpenFullLog: () => void;
}

export const UpdateAvailableModal: React.FC<UpdateAvailableModalProps> = ({
  open,
  updateInfo,
  iconId,
  isTr,
  updating,
  updateError,
  onClose,
  onUpdateNow,
  onOpenFullLog,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const parsedReleases = useMemo(
    () => parseChangelog(updateInfo?.summary || updateInfo?.changelog || ''),
    [updateInfo]
  );

  if (!open || !updateInfo?.updateAvailable) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[9990] bg-black/75 backdrop-blur-md flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="virgo-panel border border-[var(--v-border)] rounded-2xl w-full max-w-xl max-h-[85vh] flex flex-col overflow-hidden shadow-[0_24px_80px_rgba(0,0,0,0.65)]">
        {/* Top Luminous Accent Hairline */}
        <div className="virgo-accent-bar shrink-0" />

        {/* Hero Header */}
        <div className="px-5 py-4 virgo-header-bar flex items-start justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3.5">
            <div className="w-11 h-11 rounded-xl bg-[var(--v-bg)] border border-[var(--v-border)] flex items-center justify-center shadow-inner relative shrink-0">
              <img
                src={`./icons/${iconId}.svg`}
                alt="Virgo Studio"
                className="w-7 h-7 rounded"
              />
              <span className="absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full bg-emerald-400 border-2 border-[var(--v-panel)] flex items-center justify-center">
                <Sparkles className="w-2 h-2 text-black" />
              </span>
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-[15px] font-bold text-[var(--v-text)] tracking-tight">
                  {isTr ? 'Virgo Studio Güncellemesi Hazır' : 'Virgo Studio Update Ready'}
                </h2>
              </div>
              <div className="mt-1 flex items-center gap-1.5 text-[11px] font-mono">
                <span className="px-2 py-0.5 rounded-md bg-[var(--v-bg)] border border-[var(--v-border)] text-[var(--v-muted)]">
                  v{updateInfo.currentVersion}
                </span>
                <ArrowRight className="w-3.5 h-3.5 text-[var(--v-primary-yellow)]" />
                <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/40 text-emerald-400 font-bold">
                  v{updateInfo.latestVersion}
                </span>
              </div>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-[var(--v-muted)] hover:text-[var(--v-text)] hover:bg-[var(--v-elevated)] transition-colors"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Release Highlights */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* Safety Preservation Banner */}
          <div className="flex items-start gap-2.5 px-3.5 py-2.5 rounded-xl bg-emerald-500/8 border border-emerald-500/25 text-[11.5px] text-[var(--v-muted)]">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <span>
              {isTr
                ? 'Projeleriniz, özel SoundFont (.sf2) enstrümanlarınız, DiffSinger ses bankalarınız ve tüm ayarlarınız otomatik olarak korunur.'
                : 'Your projects, custom SoundFonts (.sf2), DiffSinger voicebanks, and studio settings are preserved automatically.'}
            </span>
          </div>

          {parsedReleases.length > 0 ? (
            <div className="space-y-3">
              {parsedReleases.slice(0, 3).map((rel, idx) => (
                <ReleaseCard
                  key={rel.version}
                  release={rel}
                  isLatest={idx === 0}
                  isTr={isTr}
                  compact
                />
              ))}
            </div>
          ) : (
            <div className="rounded-xl border border-[var(--v-border)] virgo-bg p-4 text-xs text-[var(--v-muted)] leading-relaxed">
              {isTr
                ? `Yeni sürüm v${updateInfo.latestVersion} indirilebilir durumda.`
                : `Virgo Studio v${updateInfo.latestVersion} is ready to install with the latest improvements and fixes.`}
            </div>
          )}

          {updateError && (
            <div className="flex items-start gap-2.5 px-3.5 py-2.5 rounded-xl bg-rose-500/10 border border-rose-500/35 text-[11.5px] text-rose-300">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="font-semibold text-rose-200">
                  {isTr ? 'Otomatik güncelleyici başlatılamadı' : 'Could not start automatic updater'}
                </div>
                <div className="text-[11px] opacity-90">{updateError}</div>
              </div>
            </div>
          )}
        </div>

        {/* Action Footer */}
        <div className="px-5 py-3.5 border-t border-[var(--v-border)] bg-[var(--v-bg)]/50 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <button onClick={onOpenFullLog} className="studio-btn text-xs">
            <History className="w-3.5 h-3.5" />
            {isTr ? 'Tüm Güncelleme Günlüğü' : 'Full Update Log'}
          </button>

          <div className="flex items-center gap-2">
            <button onClick={onClose} className="studio-btn text-xs">
              {isTr ? 'Daha Sonra' : 'Remind Me Later'}
            </button>
            <button
              onClick={onUpdateNow}
              disabled={updating}
              className="virgo-cta-btn px-4 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all disabled:opacity-60"
            >
              {updating ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ArrowUpCircle className="w-3.5 h-3.5" />
              )}
              {updating
                ? isTr
                  ? 'Güncelleniyor...'
                  : 'Launching Updater...'
                : isTr
                  ? 'Şimdi Güncelle'
                  : 'Update Now'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};

interface UpdateLogModalProps {
  open: boolean;
  appVersion: string;
  iconId: string;
  changelogText: string;
  loading: boolean;
  updateInfo: VirgoUpdateInfo | null;
  checkingUpdate: boolean;
  updating: boolean;
  isTr: boolean;
  onClose: () => void;
  onCheckUpdates: () => void;
  onUpdateNow: () => void;
}

export const UpdateLogModal: React.FC<UpdateLogModalProps> = ({
  open,
  appVersion,
  iconId,
  changelogText,
  loading,
  updateInfo,
  checkingUpdate,
  updating,
  isTr,
  onClose,
  onCheckUpdates,
  onUpdateNow,
}) => {
  const [selectedVersion, setSelectedVersion] = useState<string>('all');
  const [query, setQuery] = useState<string>('');

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const releases = useMemo(() => parseChangelog(changelogText), [changelogText]);

  const filteredReleases = useMemo(() => {
    const q = query.trim().toLowerCase();
    return releases
      .filter((r) => selectedVersion === 'all' || r.version === selectedVersion)
      .map((r) => {
        if (!q) return r;
        const matchedSections = r.sections
          .map((s) => ({
            ...s,
            items: s.items.filter(
              (item) =>
                item.toLowerCase().includes(q) ||
                r.version.toLowerCase().includes(q) ||
                s.title.toLowerCase().includes(q)
            ),
          }))
          .filter((s) => s.items.length > 0);
        return { ...r, sections: matchedSections };
      })
      .filter((r) => r.sections.length > 0);
  }, [releases, selectedVersion, query]);

  if (!open) return null;

  const cleanInstalled = appVersion.replace(/^v/i, '');

  return createPortal(
    <div
      className="fixed inset-0 z-[9990] bg-black/75 backdrop-blur-md flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="virgo-panel border border-[var(--v-border)] rounded-2xl w-full max-w-4xl h-[82vh] flex flex-col overflow-hidden shadow-[0_24px_80px_rgba(0,0,0,0.65)]">
        {/* Top Accent Hairline */}
        <div className="virgo-accent-bar shrink-0" />

        {/* Header */}
        <div className="px-5 py-3.5 virgo-header-bar flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-[var(--v-bg)] border border-[var(--v-border)] flex items-center justify-center shrink-0">
              <img src={`./icons/${iconId}.svg`} alt="Virgo" className="w-5 h-5 rounded" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-bold text-[var(--v-text)] tracking-tight">
                  {isTr ? 'Virgo Studio · Güncelleme Günlüğü' : 'Virgo Studio · Update Log'}
                </h2>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-[var(--v-bg)] border border-[var(--v-border)] text-[var(--v-text)]">
                  v{cleanInstalled}
                </span>
                {updateInfo && (
                  updateInfo.updateAvailable ? (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-emerald-500/15 text-emerald-400 border border-emerald-500/35">
                      {isTr ? `v${updateInfo.latestVersion} Hazır` : `v${updateInfo.latestVersion} Ready`}
                    </span>
                  ) : !updateInfo.error ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-mono bg-emerald-500/10 text-emerald-400 border border-emerald-500/25">
                      <CheckCircle2 className="w-3 h-3" />
                      {isTr ? 'Güncel' : 'Up to date'}
                    </span>
                  ) : null
                )}
              </div>
              <p className="text-[11px] text-[var(--v-muted)]">
                {isTr
                  ? 'Tüm sürümlerde eklenen özellikler, geliştirmeler ve hata düzeltmeleri'
                  : 'Complete release history — new features, studio upgrades, and fixes'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={onCheckUpdates}
              disabled={checkingUpdate}
              className="studio-btn text-xs"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checkingUpdate ? 'animate-spin' : ''}`} />
              {isTr ? 'Güncellemeleri Denetle' : 'Check Updates'}
            </button>
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg text-[var(--v-muted)] hover:text-[var(--v-text)] hover:bg-[var(--v-elevated)] transition-colors"
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body: Left Version Timeline + Right Release Cards */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Version Sidebar */}
          <aside className="hidden sm:flex w-48 shrink-0 border-r border-[var(--v-border)] bg-[var(--v-bg)]/55 flex-col p-2.5 gap-1 overflow-y-auto">
            <div className="px-2 py-1 text-[10px] font-mono uppercase tracking-wider text-[var(--v-muted)]">
              {isTr ? 'Sürümler' : 'Releases'}
            </div>
            <button
              onClick={() => setSelectedVersion('all')}
              className={`w-full px-2.5 py-2 rounded-lg text-left text-xs flex items-center justify-between transition-colors ${
                selectedVersion === 'all'
                  ? 'bg-[var(--v-elevated)] text-[var(--v-text)] font-semibold border border-[var(--v-border)]'
                  : 'text-[var(--v-muted)] hover:text-[var(--v-text)] hover:bg-[var(--v-surface)]/70'
              }`}
            >
              <span>{isTr ? 'Tüm Sürümler' : 'All Releases'}</span>
              <span className="text-[10px] font-mono opacity-70">{releases.length}</span>
            </button>
            <div className="my-1 border-t border-[var(--v-border-soft)]" />
            {releases.map((rel, idx) => {
              const active = selectedVersion === rel.version;
              const isInst = rel.version === cleanInstalled;
              return (
                <button
                  key={rel.version}
                  onClick={() => setSelectedVersion(rel.version)}
                  className={`w-full px-2.5 py-2 rounded-lg text-left transition-colors flex flex-col gap-0.5 ${
                    active
                      ? 'bg-[var(--v-elevated)] text-[var(--v-text)] border border-[var(--v-border)]'
                      : 'text-[var(--v-muted)] hover:text-[var(--v-text)] hover:bg-[var(--v-surface)]/70'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-mono text-xs font-semibold">v{rel.version}</span>
                    {idx === 0 && (
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" title="Latest" />
                    )}
                  </div>
                  <div className="flex items-center justify-between text-[9.5px] font-mono opacity-75">
                    <span>{rel.date || ''}</span>
                    {isInst && (
                      <span className="text-emerald-400">{isTr ? 'yüklü' : 'yours'}</span>
                    )}
                  </div>
                </button>
              );
            })}
          </aside>

          {/* Main Release Notes Area */}
          <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
            {/* Search & Mobile Version Pills */}
            <div className="px-4 py-2.5 border-b border-[var(--v-border-soft)] bg-[var(--v-bg)]/35 flex items-center gap-2 shrink-0">
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 text-[var(--v-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={
                    isTr
                      ? 'Güncelleme notlarında ara (örn. CUDA, Piano Roll, Vault)...'
                      : 'Search release notes (e.g. CUDA, Piano Roll, Vault, Theme)...'
                  }
                  className="studio-input w-full pl-8 pr-7 py-1.5 text-xs rounded-lg"
                />
                {query && (
                  <button
                    onClick={() => setQuery('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--v-muted)] hover:text-[var(--v-text)]"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <select
                value={selectedVersion}
                onChange={(e) => setSelectedVersion(e.target.value)}
                className="sm:hidden studio-input text-xs py-1.5 rounded-lg"
              >
                <option value="all">{isTr ? 'Tümü' : 'All'}</option>
                {releases.map((r) => (
                  <option key={r.version} value={r.version}>
                    v{r.version}
                  </option>
                ))}
              </select>
            </div>

            {/* Cards List */}
            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              {loading && releases.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center gap-2 text-xs text-[var(--v-muted)]">
                  <RefreshCw className="w-5 h-5 animate-spin text-[var(--v-primary-yellow)]" />
                  <span>{isTr ? 'Güncelleme günlüğü yükleniyor...' : 'Loading release notes...'}</span>
                </div>
              ) : filteredReleases.length > 0 ? (
                filteredReleases.map((rel) => (
                  <ReleaseCard
                    key={rel.version}
                    release={rel}
                    isLatest={releases[0]?.version === rel.version}
                    isInstalled={rel.version === cleanInstalled}
                    isTr={isTr}
                  />
                ))
              ) : (
                <div className="h-full flex flex-col items-center justify-center gap-2 text-center py-12 text-xs text-[var(--v-muted)]">
                  <FileText className="w-6 h-6 opacity-50" />
                  <div>
                    {query
                      ? isTr
                        ? `"${query}" için eşleşen değişiklik bulunamadı.`
                        : `No release notes matched "${query}".`
                      : isTr
                        ? 'Henüz güncelleme günlüğü bulunamadı.'
                        : 'No release notes found yet.'}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-[var(--v-border)] bg-[var(--v-bg)]/50 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <button
            type="button"
            onClick={() =>
              void virgoBridge.openUrl(
                updateInfo?.releaseUrl || 'https://github.com/aikayaest/Project-Virgo-Studio/releases'
              )
            }
            className="text-[11px] font-mono text-[var(--v-muted)] hover:text-[var(--v-text)] inline-flex items-center gap-1.5 transition-colors"
          >
            <ExternalLink className="w-3 h-3" />
            github.com/aikayaest/Project-Virgo-Studio
          </button>

          <div className="flex items-center gap-2">
            {updateInfo?.updateAvailable && (
              <button
                onClick={onUpdateNow}
                disabled={updating}
                className="virgo-cta-btn px-3.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 disabled:opacity-60"
              >
                <ArrowUpCircle className="w-3.5 h-3.5" />
                {isTr ? `v${updateInfo.latestVersion} Kur` : `Install v${updateInfo.latestVersion}`}
              </button>
            )}
            <button onClick={onClose} className="studio-btn text-xs">
              {isTr ? 'Kapat' : 'Close'}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
