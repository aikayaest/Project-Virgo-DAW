import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Clock, History, RefreshCw, RotateCcw, Save, Search } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { virgoBridge } from '../ipc/virgoBridge';
import { useDawStore } from '../store/useDawStore';
import { useI18n } from '../data/i18n';

export interface HistorySnapshotEntry {
  id: number;
  revision: number;
  source: string;
  summary: string;
  request_id?: string | null;
  created_at: string;
  payload_bytes: number;
}

interface SnapshotHistoryPanelProps {
  /** Whether the parent container is currently open/visible (triggers auto-load). */
  visible?: boolean;
  /** Called right after a snapshot is successfully restored. */
  onRestored?: (entry: HistorySnapshotEntry) => void;
  /** Maximum rows to fetch from SQLite WAL history (`history.list`). */
  limit?: number;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTimestamp(iso: string, lang: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  try {
    return dt.toLocaleString(lang === 'tr' ? 'tr-TR' : undefined, {
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return dt.toISOString().replace('T', ' ').slice(0, 19);
  }
}

function sourceBadgeStyle(source: string): string {
  switch (source.toLowerCase()) {
    case 'mcp':
      return 'bg-purple-500/20 text-purple-300 border-purple-500/40';
    case 'cli':
      return 'bg-amber-500/20 text-amber-300 border-amber-500/40';
    case 'watcher':
      return 'bg-sky-500/20 text-sky-300 border-sky-500/40';
    default:
      return 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40';
  }
}

export const SnapshotHistoryPanel: React.FC<SnapshotHistoryPanelProps> = ({
  visible = true,
  onRestored,
  limit = 60,
}) => {
  const { projectId, projectVersion, saveProject, notify } = useDawStore(
    useShallow((s) => ({
      projectId: s.project?.id ?? null,
      projectVersion: s.project?.version ?? 0,
      saveProject: s.saveProject,
      notify: s.notify,
    }))
  );
  const { lang } = useI18n();
  const tr = lang === 'tr';

  const [entries, setEntries] = useState<HistorySnapshotEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState<string>('all');
  const [confirmId, setConfirmId] = useState<number | null>(null);
  const [restoringId, setRestoringId] = useState<number | null>(null);
  const [savingCheckpoint, setSavingCheckpoint] = useState(false);

  const isDesktop = virgoBridge.isDesktop();

  const fetchHistory = useCallback(async () => {
    if (!isDesktop || !projectId) {
      setEntries([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const resp = await virgoBridge.execute('history.list', { limit });
      const raw = Array.isArray(resp?.data?.entries) ? resp.data.entries : [];
      setEntries(raw as HistorySnapshotEntry[]);
    } catch (err: any) {
      const msg = err?.message || String(err);
      setError(msg);
      setEntries([]);
    } finally {
      setLoading(false);
    }
  }, [isDesktop, projectId, limit]);

  useEffect(() => {
    if (visible) {
      void fetchHistory();
      setConfirmId(null);
    }
  }, [visible, projectId, projectVersion, fetchHistory]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((e) => {
      if (sourceFilter !== 'all' && e.source.toLowerCase() !== sourceFilter) {
        return false;
      }
      if (!q) return true;
      return (
        e.summary.toLowerCase().includes(q) ||
        e.source.toLowerCase().includes(q) ||
        `v${e.revision}`.includes(q) ||
        String(e.id).includes(q)
      );
    });
  }, [entries, query, sourceFilter]);

  const handleRestore = async (entry: HistorySnapshotEntry) => {
    setRestoringId(entry.id);
    setError(null);
    try {
      await virgoBridge.execute('history.restore', { entry_id: entry.id });
      setConfirmId(null);
      notify(
        tr
          ? `Anlık görüntü #${entry.id} (rev ${entry.revision}) geri yüklendi`
          : `Restored snapshot #${entry.id} (rev ${entry.revision})`,
        'ui'
      );
      await fetchHistory();
      onRestored?.(entry);
    } catch (err: any) {
      const msg = err?.message || String(err);
      setError(msg);
      notify(
        tr ? `Geri yükleme başarısız: ${msg}` : `Snapshot restore failed: ${msg}`,
        'error'
      );
    } finally {
      setRestoringId(null);
    }
  };

  const handleSaveCheckpoint = async () => {
    setSavingCheckpoint(true);
    try {
      await saveProject();
      await fetchHistory();
    } finally {
      setSavingCheckpoint(false);
    }
  };

  if (!projectId) return null;

  return (
    <div className="virgo-bg border border-[var(--v-border)] rounded p-3 space-y-2.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold text-purple-300">
          <History className="w-3.5 h-3.5" />
          <span>{tr ? 'Sürüm Geçmişi & Anlık Görüntüler' : 'Version History & Snapshots'}</span>
          <span className="text-[10px] font-mono text-[var(--v-muted)]">
            (SQLite WAL · {entries.length})
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={savingCheckpoint || !isDesktop}
            onClick={() => void handleSaveCheckpoint()}
            className="px-2 py-1 rounded text-[11px] font-medium virgo-surface hover:bg-[var(--v-elevated)] border border-[var(--v-border)] text-emerald-300 flex items-center gap-1 disabled:opacity-50"
            title={tr ? 'Diske kaydet (Ctrl+S)' : 'Flush & save checkpoint to disk (Ctrl+S)'}
          >
            <Save className="w-3 h-3" />
            {tr ? 'Şimdi Kaydet' : 'Save Now'}
          </button>
          <button
            type="button"
            disabled={loading || !isDesktop}
            onClick={() => void fetchHistory()}
            className="px-2 py-1 rounded text-[11px] virgo-surface hover:bg-[var(--v-elevated)] border border-[var(--v-border)] text-slate-200 flex items-center gap-1 disabled:opacity-50"
            title={tr ? 'Geçmişi yenile' : 'Refresh snapshots'}
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
            {tr ? 'Yenile' : 'Refresh'}
          </button>
        </div>
      </div>

      {!isDesktop ? (
        <div className="text-[11px] text-[var(--v-muted)] py-3 text-center">
          {tr
            ? 'SQLite anlık görüntü geçmişi yalnızca masaüstü uygulamasında kullanılabilir.'
            : 'SQLite snapshot history is available in the native desktop app.'}
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[160px]">
              <Search className="w-3 h-3 text-[var(--v-muted)] absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={tr ? 'Özet veya revizyon ara...' : 'Filter by summary or rev...'}
                className="studio-input w-full pl-6 py-1 text-[11px]"
              />
            </div>
            <div className="flex items-center gap-1 text-[10px]">
              {(['all', 'ui', 'mcp', 'cli', 'watcher'] as const).map((src) => (
                <button
                  key={src}
                  type="button"
                  onClick={() => setSourceFilter(src)}
                  className={`px-2 py-1 rounded border uppercase font-mono transition-colors ${
                    sourceFilter === src
                      ? 'bg-purple-500/30 border-purple-400 text-white'
                      : 'virgo-surface border-[var(--v-border)] text-[var(--v-muted)] hover:text-slate-100'
                  }`}
                >
                  {src === 'all' ? (tr ? 'Tümü' : 'All') : src}
                </button>
              ))}
            </div>
          </div>

          {error && (
            <div className="text-[11px] text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded px-2.5 py-1.5">
              {error}
            </div>
          )}

          <div className="max-h-52 overflow-y-auto space-y-1 pr-0.5">
            {loading && entries.length === 0 && (
              <div className="text-[var(--v-muted)] py-5 text-center text-[11px]">
                {tr ? 'Anlık görüntüler yükleniyor...' : 'Loading snapshots...'}
              </div>
            )}
            {!loading && filtered.length === 0 && (
              <div className="text-[var(--v-muted)] py-5 text-center text-[11px]">
                {tr
                  ? 'Henüz eşleşen anlık görüntü yok. Düzenleme yaptıkça otomatik kaydedilir.'
                  : 'No matching snapshots yet. Edits are recorded automatically as you work.'}
              </div>
            )}
            {filtered.map((entry) => {
              const isConfirming = confirmId === entry.id;
              const isRestoring = restoringId === entry.id;
              const isCurrent = entry.revision === projectVersion;
              return (
                <div
                  key={entry.id}
                  className="p-2 rounded virgo-surface border border-[var(--v-border)] flex items-center justify-between gap-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-mono text-[10px] text-cyan-300">
                        rev {entry.revision}
                      </span>
                      <span
                        className={`text-[9px] font-mono uppercase px-1.5 py-0.2 rounded border ${sourceBadgeStyle(entry.source)}`}
                      >
                        {entry.source}
                      </span>
                      {isCurrent && (
                        <span className="text-[9px] font-mono px-1.5 rounded bg-cyan-500/20 text-cyan-200 border border-cyan-500/40">
                          {tr ? 'Güncel' : 'Current'}
                        </span>
                      )}
                      <span className="text-slate-100 font-medium truncate">
                        {entry.summary || (tr ? 'Otomatik kayıt' : 'Autosave snapshot')}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 text-[10px] font-mono text-[var(--v-muted)] mt-0.5">
                      <span className="flex items-center gap-1">
                        <Clock className="w-2.5 h-2.5" />
                        {formatTimestamp(entry.created_at, lang)}
                      </span>
                      <span>·</span>
                      <span>#{entry.id}</span>
                      <span>·</span>
                      <span>{formatBytes(entry.payload_bytes)}</span>
                    </div>
                  </div>
                  <div className="shrink-0 flex items-center gap-1">
                    {isConfirming ? (
                      <>
                        <button
                          type="button"
                          disabled={isRestoring}
                          onClick={() => void handleRestore(entry)}
                          className="px-2 py-1 rounded text-[10px] font-bold bg-amber-400 text-black hover:brightness-110 disabled:opacity-50"
                        >
                          {isRestoring
                            ? tr
                              ? 'Yükleniyor...'
                              : 'Restoring...'
                            : tr
                              ? 'Onayla'
                              : 'Confirm'}
                        </button>
                        <button
                          type="button"
                          disabled={isRestoring}
                          onClick={() => setConfirmId(null)}
                          className="px-2 py-1 rounded text-[10px] virgo-bg border border-[var(--v-border)] text-slate-300 hover:text-white"
                        >
                          {tr ? 'İptal' : 'Cancel'}
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        disabled={isRestoring || isCurrent}
                        onClick={() => setConfirmId(entry.id)}
                        className="px-2 py-1 rounded text-[10px] font-medium virgo-bg hover:bg-[var(--v-elevated)] border border-[var(--v-border)] text-slate-200 hover:text-amber-300 flex items-center gap-1 disabled:opacity-40"
                        title={
                          tr
                            ? 'Bu sürüme dön (Geri Al ile tekrar dönebilirsiniz)'
                            : 'Restore this snapshot (undoable via Ctrl+Z)'
                        }
                      >
                        <RotateCcw className="w-3 h-3" />
                        {tr ? 'Geri Yükle' : 'Restore'}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
};
