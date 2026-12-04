import React, { useEffect, useState } from 'react';
import {
  Check,
  History,
  KeyRound,
  Maximize2,
  PanelRight,
  Play,
  RotateCcw,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import { useDawStore } from '../store/useDawStore';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { FeatureInfoCard } from './FeatureInfoCard';
import { audioEngine } from '../audio/AudioEngine';
import { AiProducerProposal, virgoBridge } from '../ipc/virgoBridge';

interface AiProducerPanelProps {
  open: boolean;
  onClose: () => void;
  docked?: boolean;
}

interface ProducerTurnEntry {
  id: string;
  prompt: string;
  title: string;
  rationale: string;
  provider: string;
  status: 'applied' | 'discarded';
  lufsText: string;
  tracksDelta: number;
  notesDelta: number;
  ts: string;
}

const QUICK_ACTIONS = [
  {
    id: 'polish_mix',
    label: 'Polish Mix & Loudness',
    prompt: 'Analyze mix balance, apply surgical Mix Doctor EQ/limiting, and target -14 LUFS clarity.',
  },
  {
    id: 'add_pad_countermelody',
    label: 'Add Lush Pad + Countermelody',
    prompt: 'Add a warm wide pad and subtle harmonic countermelody locked to the current key and scale.',
  },
  {
    id: 'tighten_groove',
    label: 'Humanize & Tighten Groove',
    prompt: 'Humanize MIDI velocities and timing slightly across melodic tracks for natural feel.',
  },
  {
    id: 'add_vocal_harmony',
    label: 'Add Pop Duo Vocal Harmony',
    prompt: 'Build a stereo diatonic Pop Duo harmony layer supporting the lead vocal melody.',
  },
];

export const AiProducerPanel: React.FC<AiProducerPanelProps> = ({ open, onClose, docked = true }) => {
  const notify = useDawStore((s) => s.notify);
  const project = useDawStore((s) => s.project);
  const aiSidebarDocked = useWorkspaceStore((s) => s.aiSidebarDocked);
  const setAiSidebarDocked = useWorkspaceStore((s) => s.setAiSidebarDocked);

  const [provider, setProvider] = useState<'builtin' | 'ollama' | 'openai'>('builtin');
  const [ollamaModel, setOllamaModel] = useState('qwen2.5:7b');
  const [endpoint, setEndpoint] = useState('http://127.0.0.1:11434');
  const [prompt, setPrompt] = useState('');
  const [lastPrompt, setLastPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [proposal, setProposal] = useState<AiProducerProposal | null>(null);
  const [turns, setTurns] = useState<ProducerTurnEntry[]>([]);
  const [keyConfigured, setKeyConfigured] = useState(false);
  const [keyPreview, setKeyPreview] = useState('');
  const [keyInput, setKeyInput] = useState('');

  useEffect(() => {
    if (!open) return;
    if (virgoBridge.isDesktop()) {
      virgoBridge
        .aiProducerKeyStatus()
        .then((st) => {
          setKeyConfigured(st.configured);
          setKeyPreview(st.key_preview);
        })
        .catch(() => {});
    }
    if (!docked) {
      const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') onClose();
      };
      window.addEventListener('keydown', onKey);
      return () => window.removeEventListener('keydown', onKey);
    }
  }, [open, onClose, docked]);

  if (!open) return null;

  const runProposal = async (customPrompt: string, actionPreset?: string) => {
    const clean = customPrompt.trim();
    if (!clean && !actionPreset) return;
    setBusy(true);
    setLastPrompt(clean || actionPreset || 'Producer edit');
    try {
      const res = await virgoBridge.aiProducerPropose({
        prompt: clean,
        action_preset: actionPreset ?? null,
        provider,
        endpoint: provider === 'ollama' ? endpoint : null,
        model: provider === 'ollama' ? ollamaModel : provider === 'openai' ? 'gpt-4o-mini' : null,
      });
      if (res.dry_preview_path) audioEngine.invalidateAudioCache(res.dry_preview_path);
      if (res.wet_preview_path) audioEngine.invalidateAudioCache(res.wet_preview_path);
      setProposal(res);
      setPrompt('');
      notify(`AI Producer staged '${res.title}' — audition Dry/Wet before applying`, 'ui');
    } catch (err: any) {
      notify(`AI Producer error: ${err?.message || err}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const recordTurn = (p: AiProducerProposal, status: 'applied' | 'discarded') => {
    setTurns((prev) => [
      {
        id: `turn_${Date.now()}`,
        prompt: lastPrompt || p.title,
        title: p.title,
        rationale: p.rationale,
        provider: p.provider,
        status,
        lufsText: `${p.dry_lufs.toFixed(1)} → ${p.wet_lufs.toFixed(1)} LUFS`,
        tracksDelta: p.tracks_delta,
        notesDelta: p.notes_delta,
        ts: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      },
      ...prev.slice(0, 14),
    ]);
  };

  const handleApply = async () => {
    const cur = proposal;
    setBusy(true);
    try {
      const res = await virgoBridge.aiProducerApply();
      if (cur) recordTurn(cur, 'applied');
      setProposal(null);
      notify(res.summary || 'Applied AI Producer changes (1 Ctrl+Z undo step)', 'ui');
    } catch (err: any) {
      notify(`Apply failed: ${err?.message || err}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleDiscard = async () => {
    const cur = proposal;
    setBusy(true);
    try {
      const res = await virgoBridge.aiProducerDiscard();
      if (cur) recordTurn(cur, 'discarded');
      setProposal(null);
      notify(res.summary || 'Discarded AI Producer branch cleanly', 'ui');
    } catch (err: any) {
      notify(`Discard failed: ${err?.message || err}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveKey = async () => {
    try {
      const st = await virgoBridge.aiProducerSetKey(keyInput.trim() || null);
      setKeyConfigured(st.configured);
      setKeyPreview(st.key_preview);
      setKeyInput('');
      notify(st.configured ? 'Saved AI API key to Windows Credential Manager' : 'Cleared AI API key', 'ui');
    } catch (err: any) {
      notify(`Key error: ${err?.message || err}`, 'error');
    }
  };

  const handleClose = () => {
    if (proposal?.branch_active) {
      void handleDiscard().finally(onClose);
    } else {
      onClose();
    }
  };

  const markerSummary = (project?.markers || [])
    .slice()
    .sort((a, b) => a.beat - b.beat)
    .map((m) => m.name)
    .join(' · ');

  const panelInner = (
    <>
      <div className="virgo-accent-bar shrink-0" />
      <div className="px-3.5 py-2.5 border-b border-[var(--v-border)] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Sparkles className="w-4 h-4 text-[var(--v-primary-green)] shrink-0" />
          <div className="min-w-0">
            <div className="text-xs font-semibold text-[var(--v-text)] truncate">
              Virgo AI Producer
            </div>
            <div className="text-[9.5px] font-mono text-emerald-400 truncate">
              Dry/Wet Sandbox · {project?.transport.key || 'C'} {project?.transport.scale || 'minor'} · {Math.round(project?.transport.bpm || 120)} BPM
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            onClick={() => setAiSidebarDocked(!aiSidebarDocked)}
            className="p-1.5 rounded studio-icon-btn"
            title={
              aiSidebarDocked
                ? 'Pop out AI Producer as centered modal'
                : 'Dock AI Producer as non-blocking right sidebar'
            }
          >
            {aiSidebarDocked ? <Maximize2 className="w-3.5 h-3.5" /> : <PanelRight className="w-3.5 h-3.5" />}
          </button>
          <button onClick={handleClose} className="p-1.5 rounded studio-icon-btn" title="Close AI Producer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5 text-xs">
        <FeatureInfoCard
          id="ai-producer-card"
          topicId="ai-producer-sandbox"
          title="Safe Dry / Wet AI Sandbox"
          summary="AI changes are staged on an isolated preview branch first — audition Dry vs Wet before clicking Apply."
          compact
        />
        {/* Provider selector */}
        <div className="grid grid-cols-3 gap-1.5">
          {(
            [
              ['builtin', 'Built-in', 'Offline · 0 Key'],
              ['ollama', 'Ollama', 'Local LLM'],
              ['openai', 'OpenAI', 'DPAPI Key'],
            ] as const
          ).map(([id, label, sub]) => (
            <button
              key={id}
              onClick={() => setProvider(id)}
              className={`p-2 rounded-lg border text-left transition-all virgo-press ${
                provider === id
                  ? 'bg-emerald-500/15 border-emerald-400 text-[var(--v-text)]'
                  : 'virgo-card border-[var(--v-border)] text-[var(--v-muted)] hover:border-slate-500'
              }`}
            >
              <div className="font-semibold text-[11px]">{label}</div>
              <div className="text-[9px] opacity-80 truncate">{sub}</div>
            </button>
          ))}
        </div>

        {provider === 'ollama' && (
          <div className="grid grid-cols-2 gap-2 virgo-card p-2">
            <div>
              <div className="text-[9.5px] text-[var(--v-muted)] mb-1">Ollama URL</div>
              <input
                value={endpoint}
                onChange={(e) => setEndpoint(e.target.value)}
                className="studio-input w-full text-[11px] font-mono"
              />
            </div>
            <div>
              <div className="text-[9.5px] text-[var(--v-muted)] mb-1">Model Tag</div>
              <input
                value={ollamaModel}
                onChange={(e) => setOllamaModel(e.target.value)}
                className="studio-input w-full text-[11px] font-mono"
              />
            </div>
          </div>
        )}

        {provider === 'openai' && (
          <div className="virgo-card p-2.5 space-y-2">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[10px] font-semibold text-sky-400 flex items-center gap-1">
                <KeyRound className="w-3 h-3" /> OpenAI Key (DPAPI)
              </span>
              <span className="text-[9px] font-mono text-[var(--v-muted)]">
                {keyConfigured ? `Saved (${keyPreview})` : 'Not set'}
              </span>
            </div>
            <div className="flex gap-1.5">
              <input
                type="password"
                value={keyInput}
                onChange={(e) => setKeyInput(e.target.value)}
                placeholder="sk-..."
                className="studio-input flex-1 text-[11px] font-mono"
              />
              <button onClick={() => void handleSaveKey()} className="studio-btn px-2.5 text-[11px]">
                Save
              </button>
            </div>
          </div>
        )}

        {markerSummary && (
          <div className="px-2.5 py-1.5 rounded-lg bg-[var(--v-surface)] border border-[var(--v-border-soft)] text-[10px] font-mono text-[var(--v-muted)]">
            <span className="text-[var(--v-primary-yellow)] font-semibold">Sections:</span> {markerSummary}
          </div>
        )}

        {/* Quick 1-click producer moves */}
        <div className="space-y-1.5">
          <div className="text-[9.5px] font-mono uppercase tracking-wider text-[var(--v-muted)]">
            Quick Co-Producer Moves
          </div>
          <div className={docked ? 'grid grid-cols-1 gap-1.5' : 'grid grid-cols-2 gap-2'}>
            {QUICK_ACTIONS.map((qa) => (
              <button
                key={qa.id}
                disabled={busy || !!proposal}
                onClick={() => void runProposal(qa.prompt, qa.id)}
                className="p-2 rounded-lg virgo-card hover:border-emerald-400/60 text-left transition-all disabled:opacity-40 virgo-press"
              >
                <div className="font-semibold text-[var(--v-text)] text-[11px] flex items-center gap-1.5">
                  <Wand2 className="w-3 h-3 text-[var(--v-primary-yellow)] shrink-0" />
                  <span className="truncate">{qa.label}</span>
                </div>
                <div className="text-[9.5px] text-[var(--v-muted)] mt-0.5 line-clamp-2">{qa.prompt}</div>
              </button>
            ))}
          </div>
        </div>

        {/* Staged Transactional Diff Card + Dry/Wet Preview */}
        {proposal && (
          <div className="bg-emerald-950/20 border border-emerald-400/55 rounded-xl p-3 space-y-2.5 virgo-modal-enter">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="text-xs font-bold text-[var(--v-primary-green)]">{proposal.title}</div>
                <div className="text-[10.5px] text-[var(--v-text)]/85 mt-0.5">{proposal.rationale}</div>
              </div>
              <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-violet-500/20 text-violet-300 shrink-0">
                {proposal.provider}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-1.5 font-mono text-[10px]">
              <div className="virgo-card p-1.5">
                <div className="text-[8.5px] text-[var(--v-muted)] uppercase">Tracks / Notes Δ</div>
                <div className="font-bold text-[var(--v-text)]">
                  {proposal.tracks_delta >= 0 ? `+${proposal.tracks_delta}` : proposal.tracks_delta} trk ·{' '}
                  {proposal.notes_delta >= 0 ? `+${proposal.notes_delta}` : proposal.notes_delta} notes
                </div>
              </div>
              <div className="virgo-card p-1.5">
                <div className="text-[8.5px] text-[var(--v-muted)] uppercase">LUFS / True Peak</div>
                <div className="font-bold text-sky-400">
                  {proposal.dry_lufs.toFixed(1)}→{proposal.wet_lufs.toFixed(1)} · {proposal.wet_peak_dbtp.toFixed(1)} dBTP
                </div>
              </div>
            </div>

            {proposal.commands_applied.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {proposal.commands_applied.map((cmd, idx) => (
                  <span
                    key={idx}
                    className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-black/30 border border-[var(--v-border-soft)] text-[var(--v-muted)]"
                  >
                    {cmd}
                  </span>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              {proposal.dry_preview_path && (
                <button
                  onClick={() => void audioEngine.previewAudioPath(proposal.dry_preview_path!)}
                  className="studio-btn text-[10.5px] py-1"
                >
                  <Play className="w-3 h-3" /> Dry
                </button>
              )}
              {proposal.wet_preview_path && (
                <button
                  onClick={() => void audioEngine.previewAudioPath(proposal.wet_preview_path!)}
                  className="studio-btn border-sky-400/60 text-sky-300 text-[10.5px] py-1"
                >
                  <Play className="w-3 h-3" /> Wet
                </button>
              )}
              <div className="flex-1" />
              <button
                onClick={() => void handleDiscard()}
                disabled={busy}
                className="studio-btn border-rose-400/60 text-rose-300 hover:bg-rose-500/20 text-[10.5px] py-1"
              >
                <RotateCcw className="w-3 h-3" /> Discard
              </button>
              <button
                onClick={() => void handleApply()}
                disabled={busy}
                className="studio-btn-primary text-[10.5px] py-1 px-2.5"
              >
                <Check className="w-3 h-3" /> Apply
              </button>
            </div>
          </div>
        )}

        {/* Multi-turn session conversation log */}
        {turns.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[9.5px] font-mono uppercase tracking-wider text-[var(--v-muted)] flex items-center gap-1">
              <History className="w-3 h-3" /> Session History ({turns.length})
            </div>
            <div className="space-y-1.5">
              {turns.map((t) => (
                <div key={t.id} className="p-2 rounded-lg virgo-card space-y-0.5 text-[10.5px]">
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-semibold text-[var(--v-text)] truncate">{t.title}</span>
                    <span
                      className={`text-[9px] font-mono px-1.5 py-0.5 rounded shrink-0 ${
                        t.status === 'applied'
                          ? 'bg-emerald-500/20 text-emerald-400'
                          : 'bg-slate-500/20 text-[var(--v-muted)]'
                      }`}
                    >
                      {t.status} · {t.ts}
                    </span>
                  </div>
                  <div className="text-[9.5px] text-[var(--v-muted)] line-clamp-2">{t.prompt}</div>
                  <div className="text-[9px] font-mono text-sky-400/90">
                    {t.lufsText} · {t.tracksDelta >= 0 ? `+${t.tracksDelta}` : t.tracksDelta} trk ·{' '}
                    {t.notesDelta >= 0 ? `+${t.notesDelta}` : t.notesDelta} notes
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Persistent bottom composer bar */}
      <div className="p-3 border-t border-[var(--v-border)] bg-[var(--v-surface)]/50 space-y-1.5 shrink-0">
        <div className="text-[9px] font-mono text-[var(--v-muted)]">
          Executes typed commands atomically · Timeline stays interactive while docked
        </div>
        <div className="flex gap-1.5">
          <input
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !busy && !proposal) void runProposal(prompt);
            }}
            disabled={busy || !!proposal}
            placeholder="Ask AI Producer (e.g. add chorus pad, brighten vocals)..."
            className="studio-input flex-1 py-1.5 text-xs"
          />
          <button
            onClick={() => void runProposal(prompt)}
            disabled={busy || !!proposal || !prompt.trim()}
            className="studio-btn-primary px-3 py-1.5 text-xs"
          >
            {busy ? 'Staging…' : 'Preview'}
          </button>
        </div>
      </div>
    </>
  );

  if (docked) {
    return (
      <div className="w-full h-full flex flex-col overflow-hidden">
        {panelInner}
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4 virgo-modal-backdrop"
      onClick={() => {
        if (!proposal?.branch_active) onClose();
      }}
    >
      <div
        className="virgo-panel border border-[var(--v-border)] rounded-xl w-full max-w-2xl max-h-[88vh] flex flex-col overflow-hidden shadow-2xl virgo-modal-enter"
        onClick={(e) => e.stopPropagation()}
      >
        {panelInner}
      </div>
    </div>
  );
};
