import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Download,
  FileArchive,
  FolderOpen,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Wand2,
  X,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useDawStore } from '../store/useDawStore';
import { virgoBridge } from '../ipc/virgoBridge';
import { MixAnalysis } from '../types/daw';
import { useI18n } from '../data/i18n';

function readPref<T extends string>(key: string, fallback: T): T {
  try {
    return (localStorage.getItem(key) as T) || fallback;
  } catch {
    return fallback;
  }
}

export const MixAnalyzerModal: React.FC = () => {
  const {
    project,
    showAnalyzerModal,
    setShowAnalyzerModal,
    analyzerModalTab,
    setAnalyzerModalTab,
    lastAnalysis,
    runMixAnalysis,
    applyMixFixes,
    exportSong,
    exportDawProject,
    isPlaying,
    play,
    pause,
    undo,
    canUndo,
    busyLabel,
  } = useDawStore(
    useShallow((s) => ({
      project: s.project,
      showAnalyzerModal: s.showAnalyzerModal,
      setShowAnalyzerModal: s.setShowAnalyzerModal,
      analyzerModalTab: s.analyzerModalTab,
      setAnalyzerModalTab: s.setAnalyzerModalTab,
      lastAnalysis: s.lastAnalysis,
      runMixAnalysis: s.runMixAnalysis,
      applyMixFixes: s.applyMixFixes,
      exportSong: s.exportSong,
      exportDawProject: s.exportDawProject,
      isPlaying: s.isPlaying,
      play: s.play,
      pause: s.pause,
      undo: s.undo,
      canUndo: s.canUndo,
      busyLabel: s.busyLabel,
    }))
  );
  const { lang } = useI18n();
  const tr = lang === 'tr';

  const [exportName, setExportName] = useState<string>('');
  const [format, setFormat] = useState<'wav' | 'flac' | 'mp3'>(() => readPref('virgo_exp_fmt', 'wav'));
  const [targetLufs, setTargetLufs] = useState<string>(() => readPref('virgo_exp_lufs', '-14'));
  const [stems, setStems] = useState<'none' | 'tracks' | 'buses' | 'both'>(() => readPref('virgo_exp_stems', 'buses'));
  const [exportResult, setExportResult] = useState<any>(null);

  const [dawFormat, setDawFormat] = useState<'all' | 'dawproject' | 'mid' | 'virgodaw'>(() =>
    readPref('virgo_exp_daw_fmt', 'all')
  );
  const [dawIncludeStems, setDawIncludeStems] = useState<boolean>(() =>
    readPref<string>('virgo_exp_daw_stems', 'on') !== 'off'
  );
  const [dawExportResult, setDawExportResult] = useState<any>(null);

  const [fixReport, setFixReport] = useState<{
    applied_fixes: Array<{ id: string; title: string; detail: string }>;
    before_analysis: MixAnalysis;
    after_analysis: MixAnalysis;
  } | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem('virgo_exp_fmt', format);
      localStorage.setItem('virgo_exp_lufs', targetLufs);
      localStorage.setItem('virgo_exp_stems', stems);
      localStorage.setItem('virgo_exp_daw_fmt', dawFormat);
      localStorage.setItem('virgo_exp_daw_stems', dawIncludeStems ? 'on' : 'off');
    } catch {
      // ignore storage errors
    }
  }, [format, targetLufs, stems, dawFormat, dawIncludeStems]);

  useEffect(() => {
    if (!showAnalyzerModal) return;
    // Always sync latest defaults from Settings when opening
    const savedFmt = readPref<'wav' | 'flac' | 'mp3'>('virgo_exp_fmt', 'wav');
    const savedLufs = readPref<string>('virgo_exp_lufs', '-14');
    setFormat(savedFmt);
    setTargetLufs(savedLufs);
    if (!lastAnalysis) void runMixAnalysis();
    if (project?.name) setExportName(project.name);

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowAnalyzerModal(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showAnalyzerModal, project?.id]);

  if (!showAnalyzerModal) return null;

  const handleExport = async () => {
    const lufs = targetLufs === 'off' ? null : Number(targetLufs);
    const res = await exportSong({
      format,
      target_lufs: lufs,
      export_stems: stems,
      export_name: exportName.trim() || undefined,
    });
    setExportResult(res);
  };

  const handleDawExport = async () => {
    const res = await exportDawProject({
      format: dawFormat,
      include_stems: dawIncludeStems,
      export_name: exportName.trim() || undefined,
    });
    setDawExportResult(res);
  };

  const handleOpenExportFolder = async (targetPath?: string) => {
    try {
      await virgoBridge.openExportsFolder(targetPath);
    } catch (err: any) {
      useDawStore.getState().notify(`Could not open folder: ${err?.message || err}`, 'error');
    }
  };

  const handleApplyFixes = async () => {
    const res = await applyMixFixes();
    if (res && res.applied_fixes.length > 0) {
      setFixReport(res);
    }
  };

  const handleRevertFixes = async () => {
    const prevBefore = fixReport?.before_analysis ?? null;
    await undo();
    setFixReport(null);
    if (prevBefore) {
      useDawStore.setState({ lastAnalysis: prevBefore });
    }
  };

  const a = lastAnalysis;
  const hasActionableIssues =
    !!a &&
    !a.is_silent &&
    a.diagnostics.some((d) => !d.toLowerCase().includes('well-balanced') && !d.toLowerCase().includes('looks balanced'));

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="virgo-panel border border-[var(--v-border)] rounded-lg w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden shadow-2xl">
        <div className="virgo-accent-bar" />
        {/* Header */}
        <div className="px-4 py-3 border-b border-[var(--v-border)] flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-[var(--v-primary-green)]" />
              <h2 className="text-sm font-semibold text-white">
                {analyzerModalTab === 'doctor'
                  ? tr ? 'Virgo Studio · Mix Doktoru' : 'Virgo Studio · Mix Doctor'
                  : tr ? 'Virgo Studio · Ses & .virgodaw Dışa Aktar' : 'Virgo Studio · Studio & .virgodaw Export'}
              </h2>
            </div>
            <div className="flex items-center bg-[#090d16] border border-[var(--v-border)] rounded p-0.5 text-[11px]">
              <button
                onClick={() => setAnalyzerModalTab('doctor')}
                className={`px-2.5 py-1 rounded flex items-center gap-1.5 transition-colors ${
                  analyzerModalTab === 'doctor'
                    ? 'bg-amber-500/20 text-amber-200 font-semibold'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Wand2 className="w-3 h-3" /> {tr ? 'Mix Doktoru' : 'Mix Doctor'}
              </button>
              <button
                onClick={() => setAnalyzerModalTab('export')}
                className={`px-2.5 py-1 rounded flex items-center gap-1.5 transition-colors ${
                  analyzerModalTab === 'export'
                    ? 'bg-emerald-500/20 text-emerald-200 font-semibold'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Download className="w-3 h-3" /> {tr ? 'Dışa Aktar & .virgodaw' : 'Export & .virgodaw'}
              </button>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => (isPlaying ? pause() : play())}
              className={`studio-btn ${isPlaying ? 'border-amber-400/70 text-amber-300' : 'border-emerald-500/60 text-emerald-300'}`}
              title={tr ? 'Düzeltmeleri karşılaştırırken miksini canlı dinle' : 'Audition your mix live while comparing fixes'}
            >
              {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              {isPlaying ? (tr ? 'Duraklat' : 'Pause') : (tr ? 'Canlı Dinle' : 'Audition Live')}
            </button>
            <button
              onClick={() => {
                setFixReport(null);
                runMixAnalysis();
              }}
              disabled={!!busyLabel}
              className="studio-btn"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busyLabel ? 'animate-spin' : ''}`} /> {tr ? 'Tekrar Analiz Et' : 'Re-Analyze'}
            </button>
            <button onClick={() => setShowAnalyzerModal(false)} className="text-slate-400 hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
          {analyzerModalTab === 'doctor' ? (
            <>
              {/* Metrics Row */}
          {a ? (
            <>
              <div className="grid grid-cols-5 gap-2">
                {[
                  ['Integrated LUFS', `${a.integrated_lufs.toFixed(1)} LUFS`, 'text-sky-400'],
                  ['Short-Term Max', `${a.short_term_max_lufs.toFixed(1)} LUFS`, 'text-indigo-300'],
                  [
                    'True Peak',
                    `${a.true_peak_dbtp.toFixed(2)} dBTP`,
                    a.true_peak_dbtp > -0.3 ? 'text-rose-400' : 'text-emerald-400',
                  ],
                  ['Dynamic Range', `${a.dynamic_range_db.toFixed(1)} dB`, 'text-amber-300'],
                  [
                    'Stereo Corr / Width',
                    `${a.stereo_correlation.toFixed(2)} / ${Math.round(a.stereo_width * 100)}%`,
                    'text-violet-300',
                  ],
                ].map(([label, val, cls]) => (
                  <div key={label} className="bg-[#0b0e16] border border-[#21293d] rounded p-2.5">
                    <div className="text-[10px] text-slate-500 uppercase font-mono">{label}</div>
                    <div className={`text-sm font-mono font-bold mt-0.5 ${cls}`}>{val}</div>
                  </div>
                ))}
              </div>

              {/* 6-Band Frequency Balance */}
              <div className="bg-[#0b0e16] border border-[#21293d] rounded p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-mono uppercase text-slate-400">6-Band Frequency Energy Balance</span>
                  <span className="text-[10px] font-mono text-slate-500">
                    Clipping Events:{' '}
                    <strong className={a.clipping_events > 0 ? 'text-rose-400' : 'text-emerald-400'}>
                      {a.clipping_events}
                    </strong>
                  </span>
                </div>
                <div className="grid grid-cols-6 gap-2 items-end h-28 pt-2">
                  {Object.entries(a.bands).map(([key, b]) => (
                    <div key={key} className="flex flex-col items-center gap-1 h-full justify-end">
                      <span className="text-[9px] font-mono text-sky-300">{b.pct.toFixed(0)}%</span>
                      <div className="w-full bg-[#161c2a] rounded-t h-20 flex items-end overflow-hidden">
                        <div
                          className="w-full bg-gradient-to-t from-sky-600 to-cyan-300 rounded-t transition-all"
                          style={{ height: `${Math.max(4, Math.min(100, b.pct * 2.2))}%` }}
                        />
                      </div>
                      <span className="text-[9px] text-slate-400 text-center leading-tight">
                        {b.label.split(' ')[0]}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Mix Doctor: Diagnostics + One-Click Apply Fixes + Instant Ctrl+Z Revert */}
              <div className="bg-[#0b0e16] border border-amber-400/35 rounded p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5">
                    <Wand2 className="w-3.5 h-3.5 text-[var(--v-primary-yellow)]" />
                    <span className="text-[11px] font-mono uppercase font-semibold text-[var(--v-primary-yellow)]">
                      Mix Doctor &amp; Diagnostics
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    {fixReport && canUndo && (
                      <button
                        onClick={handleRevertFixes}
                        disabled={!!busyLabel}
                        className="studio-btn border-rose-400/60 text-rose-200 hover:bg-rose-500/20"
                        title="Revert all Mix Doctor changes back to your previous mix (same as Ctrl+Z)"
                      >
                        <RotateCcw className="w-3.5 h-3.5" /> Revert Fixes (Ctrl+Z)
                      </button>
                    )}
                    <button
                      onClick={handleApplyFixes}
                      disabled={!!busyLabel || !hasActionableIssues}
                      className="px-3 py-1.5 rounded font-bold text-[11px] bg-gradient-to-r from-[var(--v-primary-green)] to-[var(--v-primary-yellow)] text-black hover:brightness-110 disabled:opacity-40 flex items-center gap-1.5 shadow"
                      title="Automatically apply surgical EQ, limiter & balance fixes in ONE undoable step (Ctrl+Z restores your original mix)"
                    >
                      <Wand2 className="w-3.5 h-3.5" /> Apply Fixes
                    </button>
                  </div>
                </div>

                {/* Current Diagnostic Messages */}
                <div className="space-y-1.5">
                  {a.diagnostics.map((d, idx) => (
                    <div key={idx} className="flex items-start gap-2 text-slate-200">
                      {d.toLowerCase().includes('balanced') ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                      ) : (
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                      )}
                      <span>{d}</span>
                    </div>
                  ))}
                </div>

                {/* Applied Fixes Before -> After Comparison Card */}
                {fixReport && fixReport.applied_fixes.length > 0 && (
                  <div className="mt-2 bg-emerald-950/35 border border-emerald-500/45 rounded p-2.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-emerald-300 flex items-center gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5" /> Applied {fixReport.applied_fixes.length} Mix Fix(es) — Press Audition Live to compare, or Ctrl+Z to undo!
                      </span>
                    </div>
                    <div className="grid grid-cols-4 gap-2 text-[10px] font-mono">
                      <div className="bg-black/35 rounded px-2 py-1">
                        <div className="text-slate-400">LUFS</div>
                        <div className="text-emerald-200">
                          {fixReport.before_analysis.integrated_lufs.toFixed(1)} →{' '}
                          <strong>{fixReport.after_analysis.integrated_lufs.toFixed(1)}</strong>
                        </div>
                      </div>
                      <div className="bg-black/35 rounded px-2 py-1">
                        <div className="text-slate-400">Low-Mid Mud</div>
                        <div className="text-emerald-200">
                          {fixReport.before_analysis.bands.low_mid.pct.toFixed(0)}% →{' '}
                          <strong>{fixReport.after_analysis.bands.low_mid.pct.toFixed(0)}%</strong>
                        </div>
                      </div>
                      <div className="bg-black/35 rounded px-2 py-1">
                        <div className="text-slate-400">Presence / Air</div>
                        <div className="text-emerald-200">
                          {fixReport.before_analysis.bands.presence.pct.toFixed(0)}% →{' '}
                          <strong>{fixReport.after_analysis.bands.presence.pct.toFixed(0)}%</strong>
                        </div>
                      </div>
                      <div className="bg-black/35 rounded px-2 py-1">
                        <div className="text-slate-400">True Peak</div>
                        <div className="text-emerald-200">
                          {fixReport.before_analysis.true_peak_dbtp.toFixed(1)} →{' '}
                          <strong>{fixReport.after_analysis.true_peak_dbtp.toFixed(1)} dBTP</strong>
                        </div>
                      </div>
                    </div>
                    <ul className="space-y-1 text-[11px] text-emerald-100/90">
                      {fixReport.applied_fixes.map((fx) => (
                        <li key={fx.id}>
                          <strong>{fx.title}:</strong> {fx.detail}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="py-10 text-center text-slate-400">Rendering mix to compute LUFS &amp; spectrum...</div>
          )}
            </>
          ) : (
            <>
              {/* Compact Mix Health Banner on Export Tab */}
              {a && (
                <div className="bg-[#0e121c] border border-[var(--v-border)] rounded px-3 py-2 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-3 text-[11px] font-mono text-slate-300">
                    <span>
                      Loudness: <strong className="text-sky-300">{a.integrated_lufs.toFixed(1)} LUFS</strong>
                    </span>
                    <span>
                      Peak:{' '}
                      <strong className={a.true_peak_dbtp > -0.5 ? 'text-rose-400' : 'text-emerald-300'}>
                        {a.true_peak_dbtp.toFixed(2)} dBTP
                      </strong>
                    </span>
                    <span className="text-slate-400">
                      {hasActionableIssues
                        ? `${a.diagnostics.length} diagnostic note${a.diagnostics.length === 1 ? '' : 's'}`
                        : 'Mix healthy'}
                    </span>
                  </div>
                  <button
                    onClick={() => setAnalyzerModalTab('doctor')}
                    className="studio-btn border-amber-400/50 text-amber-200 text-[11px]"
                  >
                    <Wand2 className="w-3 h-3 text-amber-300" />
                    {hasActionableIssues ? 'Fix in Mix Doctor' : 'Open Mix Doctor'}
                  </button>
                </div>
              )}

              {/* Export File Name Input */}
              <div className="bg-[#0e121c] border border-[var(--v-border)] rounded p-3 flex flex-col sm:flex-row sm:items-center gap-2">
                <div className="shrink-0">
                  <div className="text-[11px] font-semibold text-white">
                    {tr ? 'Dışa Aktarım Dosya Adı' : 'Export File Name'}
                  </div>
                  <div className="text-[10px] text-slate-400">
                    {tr ? 'Ses ve ham DAW dosyaları bu adla kaydedilir' : 'Used for audio master, stems & raw DAW files'}
                  </div>
                </div>
                <div className="flex-1 flex items-center gap-2">
                  <input
                    type="text"
                    value={exportName}
                    onChange={(e) => setExportName(e.target.value)}
                    placeholder={project?.name || (tr ? 'Şarkı adı...' : 'Enter file name...')}
                    className="studio-input flex-1 text-xs font-mono"
                  />
                  <span className="text-[10px] font-mono text-[var(--v-primary-yellow)] shrink-0">
                    .{(format || 'wav').toLowerCase()}
                  </span>
                </div>
              </div>

              {/* Export Studio Audio Section */}
          <div className="bg-[#0e121c] border border-sky-500/30 rounded p-3 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-semibold text-sky-300 flex items-center gap-1.5">
                <Download className="w-3.5 h-3.5" /> Export Master &amp; Synchronized Stems
              </div>
              <button
                onClick={() => handleOpenExportFolder(exportResult?.master_path)}
                className="studio-btn border-sky-400/40 text-sky-200 hover:bg-sky-500/20 text-[11px]"
                title="Open this project's exports folder in Windows Explorer"
              >
                <FolderOpen className="w-3.5 h-3.5" /> Open Export Folder
              </button>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <div className="text-[10px] text-slate-400 mb-1">Master Format</div>
                <select value={format} onChange={(e) => setFormat(e.target.value as any)} className="studio-input w-full">
                  <option value="wav">24-bit WAV (Studio Lossless)</option>
                  <option value="flac">24-bit FLAC (Compressed Lossless)</option>
                  <option value="mp3">MP3 320 kbps (CBR)</option>
                </select>
              </div>
              <div>
                <div className="text-[10px] text-slate-400 mb-1">Loudness Normalization</div>
                <select value={targetLufs} onChange={(e) => setTargetLufs(e.target.value)} className="studio-input w-full">
                  <option value="off">Off (Raw Mix Bus)</option>
                  <option value="-14">-14 LUFS (Spotify / Streaming)</option>
                  <option value="-10.6">-10.6 LUFS (Modern Loud Pop/Rock)</option>
                  <option value="-10">-10 LUFS (Club / High Energy)</option>
                  <option value="-16">-16 LUFS (Acoustic / Folk / Film)</option>
                  <option value="-23">-23 LUFS (Broadcast EBU R128)</option>
                </select>
              </div>
              <div>
                <div className="text-[10px] text-slate-400 mb-1">Stem Export</div>
                <select value={stems} onChange={(e) => setStems(e.target.value as any)} className="studio-input w-full">
                  <option value="none">Master Only</option>
                  <option value="buses">Grouped Buses (Drums/Bass/Inst/Vocals)</option>
                  <option value="tracks">All Individual Track Stems</option>
                  <option value="both">Both Buses + Individual Tracks</option>
                </select>
              </div>
            </div>

            <button
              onClick={handleExport}
              disabled={!!busyLabel}
              className="studio-btn w-full justify-center py-2 bg-sky-600 hover:bg-sky-500 text-white border-sky-400 font-semibold"
            >
              <Download className="w-4 h-4" /> Export Studio Release
            </button>

            {exportResult && (
              <div className="bg-emerald-950/40 border border-emerald-500/40 rounded p-2.5 text-[11px] font-mono text-emerald-200 flex items-center justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="truncate">Master: {exportResult.master_path}</div>
                  {exportResult.stems?.length > 0 && (
                    <div className="truncate">Stems ({exportResult.stems.length}): {exportResult.stems.join(', ')}</div>
                  )}
                </div>
                <button
                  onClick={() => handleOpenExportFolder(exportResult.master_path)}
                  className="studio-btn shrink-0 bg-emerald-500/20 border-emerald-400/60 text-emerald-100 hover:bg-emerald-500/30 text-[11px] font-sans font-semibold"
                >
                  <FolderOpen className="w-3.5 h-3.5" /> Show in Explorer
                </button>
              </div>
            )}
          </div>

          {/* Raw DAW Project Export Section (.dawproject / .mid / .virgodaw) */}
          <div className="bg-[#0e121c] border border-emerald-500/30 rounded p-3 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-semibold text-[var(--v-primary-green)] flex items-center gap-2">
                <img src="./icons/virgodaw-file.svg" alt=".virgodaw icon" className="w-5 h-5 shrink-0" />
                <span>Export Raw DAW Project File (Platform Verification &amp; Cross-DAW)</span>
              </div>
              <span className="text-[10px] font-mono text-slate-400">.dawproject · .mid · .virgodaw</span>
            </div>

            <div className="grid grid-cols-2 gap-3 items-end">
              <div>
                <div className="text-[10px] text-slate-400 mb-1">DAW Project Format</div>
                <select
                  value={dawFormat}
                  onChange={(e) => setDawFormat(e.target.value as any)}
                  className="studio-input w-full"
                >
                  <option value="all">All 3 (.dawproject + .mid + .virgodaw bundle)</option>
                  <option value="dawproject">Universal .dawproject (Cubase / Studio One / Bitwig / REAPER)</option>
                  <option value="mid">Multi-Track MIDI .mid (FL Studio / Ableton / Logic / Pro Tools)</option>
                  <option value="virgodaw">Self-Contained .virgodaw (Virgo Studio Archive + SHA-256 Manifest)</option>
                </select>
              </div>

              <label className="flex items-center gap-2 text-[11px] text-slate-200 cursor-pointer pb-1.5">
                <input
                  type="checkbox"
                  checked={dawIncludeStems}
                  onChange={(e) => setDawIncludeStems(e.target.checked)}
                />
                <span>Embed 24-bit WAV track stems inside .dawproject / .virgodaw</span>
              </label>
            </div>

            <button
              onClick={handleDawExport}
              disabled={!!busyLabel}
              className="studio-btn w-full justify-center py-2 bg-gradient-to-r from-[var(--v-primary-green)] to-[var(--v-primary-yellow)] text-black font-bold hover:brightness-110 border-transparent"
            >
              <FileArchive className="w-4 h-4" /> Export Raw DAW File
            </button>

            {dawExportResult && (
              <div className="bg-emerald-950/40 border border-emerald-500/40 rounded p-2.5 text-[11px] font-mono text-emerald-200 flex items-center justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  {dawExportResult.dawproject_path && <div className="truncate">DAWproject: {dawExportResult.dawproject_path}</div>}
                  {dawExportResult.midi_path && <div className="truncate">Multi-Track MIDI: {dawExportResult.midi_path}</div>}
                  {dawExportResult.virgodaw_path && <div className="truncate">Virgo Archive (.virgodaw): {dawExportResult.virgodaw_path}</div>}
                </div>
                <button
                  onClick={() =>
                    handleOpenExportFolder(
                      dawExportResult.virgodaw_path || dawExportResult.dawproject_path || dawExportResult.midi_path
                    )
                  }
                  className="studio-btn shrink-0 bg-emerald-500/20 border-emerald-400/60 text-emerald-100 hover:bg-emerald-500/30 text-[11px] font-sans font-semibold"
                >
                  <FolderOpen className="w-3.5 h-3.5" /> Show in Explorer
                </button>
              </div>
            )}
          </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
