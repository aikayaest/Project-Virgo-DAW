import React, { useEffect, useState } from 'react';
import {
  Check,
  KeyRound,
  Play,
  RotateCcw,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import { useDawStore } from '../store/useDawStore';
import { audioEngine } from '../audio/AudioEngine';
import { AiProducerProposal, virgoBridge } from '../ipc/virgoBridge';

interface AiProducerPanelProps {
  open: boolean;
  onClose: () => void;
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

export const AiProducerPanel: React.FC<AiProducerPanelProps> = ({ open, onClose }) => {
  const notify = useDawStore((s) => s.notify);
  const project = useDawStore((s) => s.project);

  const [provider, setProvider] = useState<'builtin' | 'ollama' | 'openai'>('builtin');
  const [ollamaModel, setOllamaModel] = useState('qwen2.5:7b');
  const [endpoint, setEndpoint] = useState('http://127.0.0.1:11434');
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [proposal, setProposal] = useState<AiProducerProposal | null>(null);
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
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const runProposal = async (customPrompt: string, actionPreset?: string) => {
    const clean = customPrompt.trim();
    if (!clean && !actionPreset) return;
    setBusy(true);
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
      notify(`AI Producer staged '${res.title}' — audition Dry/Wet before applying`, 'ui');
    } catch (err: any) {
      notify(`AI Producer error: ${err?.message || err}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleApply = async () => {
    setBusy(true);
    try {
      const res = await virgoBridge.aiProducerApply();
      setProposal(null);
      notify(res.summary || 'Applied AI Producer changes (1 Ctrl+Z undo step)', 'ui');
    } catch (err: any) {
      notify(`Apply failed: ${err?.message || err}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleDiscard = async () => {
    setBusy(true);
    try {
      const res = await virgoBridge.aiProducerDiscard();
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
        <div className="virgo-accent-bar shrink-0" />
        <div className="px-4 py-3 border-b border-[var(--v-border)] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[var(--v-primary-green)]" />
            <h2 className="text-sm font-semibold text-white">Virgo AI Producer Workspace</h2>
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
              Transactional Dry/Wet Sandbox
            </span>
          </div>
          <button
            onClick={() => {
              if (proposal?.branch_active) {
                void handleDiscard().finally(onClose);
              } else {
                onClose();
              }
            }}
            className="text-slate-400 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 overflow-y-auto space-y-4 text-xs">
          {/* Provider selector */}
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                ['builtin', 'Built-in Producer', '100% Offline · Zero API Key'],
                ['ollama', 'Local Ollama', 'Private Local LLM'],
                ['openai', 'BYOK OpenAI API', 'Windows DPAPI Key'],
              ] as const
            ).map(([id, label, sub]) => (
              <button
                key={id}
                onClick={() => setProvider(id)}
                className={`p-2 rounded border text-left transition-all ${
                  provider === id
                    ? 'bg-emerald-500/15 border-emerald-400 text-white'
                    : 'bg-[#0d111b] border-[var(--v-border)] text-slate-300 hover:border-slate-500'
                }`}
              >
                <div className="font-semibold text-[11px]">{label}</div>
                <div className="text-[9.5px] text-slate-400">{sub}</div>
              </button>
            ))}
          </div>

          {provider === 'ollama' && (
            <div className="grid grid-cols-2 gap-2 bg-[#0b0e16] border border-[var(--v-border)] rounded p-2.5">
              <div>
                <div className="text-[10px] text-slate-400 mb-1">Ollama Base URL</div>
                <input
                  value={endpoint}
                  onChange={(e) => setEndpoint(e.target.value)}
                  className="studio-input w-full text-xs font-mono"
                />
              </div>
              <div>
                <div className="text-[10px] text-slate-400 mb-1">Local Model Tag</div>
                <input
                  value={ollamaModel}
                  onChange={(e) => setOllamaModel(e.target.value)}
                  className="studio-input w-full text-xs font-mono"
                />
              </div>
            </div>
          )}

          {provider === 'openai' && (
            <div className="bg-[#0b0e16] border border-[var(--v-border)] rounded p-2.5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[10.5px] font-semibold text-cyan-300 flex items-center gap-1">
                  <KeyRound className="w-3.5 h-3.5" /> OpenAI-Compatible API Key (Windows DPAPI)
                </span>
                <span className="text-[9.5px] font-mono text-slate-400">
                  {keyConfigured ? `Saved (${keyPreview})` : 'Not configured'}
                </span>
              </div>
              <div className="flex gap-2">
                <input
                  type="password"
                  value={keyInput}
                  onChange={(e) => setKeyInput(e.target.value)}
                  placeholder="sk-..."
                  className="studio-input flex-1 text-xs font-mono"
                />
                <button onClick={() => void handleSaveKey()} className="studio-btn px-3">
                  Save Key
                </button>
              </div>
            </div>
          )}

          {/* Quick 1-click producer moves */}
          <div className="space-y-1.5">
            <div className="text-[10px] font-mono uppercase text-[var(--v-muted)]">
              Quick Producer Moves ({project?.transport.key || 'C'} {project?.transport.scale || 'minor'} · {Math.round(project?.transport.bpm || 120)} BPM)
            </div>
            <div className="grid grid-cols-2 gap-2">
              {QUICK_ACTIONS.map((qa) => (
                <button
                  key={qa.id}
                  disabled={busy || !!proposal}
                  onClick={() => void runProposal(qa.prompt, qa.id)}
                  className="p-2.5 rounded bg-[#0d111b] border border-[var(--v-border)] hover:border-emerald-400/60 text-left transition-all disabled:opacity-40"
                >
                  <div className="font-semibold text-white text-[11px] flex items-center gap-1.5">
                    <Wand2 className="w-3 h-3 text-[var(--v-primary-yellow)]" />
                    {qa.label}
                  </div>
                  <div className="text-[10px] text-slate-400 mt-0.5 line-clamp-2">{qa.prompt}</div>
                </button>
              ))}
            </div>
          </div>

          {/* Custom producer direction */}
          <div className="space-y-1.5">
            <div className="text-[10px] font-mono uppercase text-[var(--v-muted)]">
              Ask Your AI Producer (Executes Safe Typed Commands Only — Never Scripts)
            </div>
            <div className="flex gap-2">
              <input
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !busy && !proposal) void runProposal(prompt);
                }}
                disabled={busy || !!proposal}
                placeholder="e.g. Add a lush chorus pad, tighten the low end, or generate a stereo harmony..."
                className="studio-input flex-1 py-2 text-xs"
              />
              <button
                onClick={() => void runProposal(prompt)}
                disabled={busy || !!proposal || !prompt.trim()}
                className="studio-btn bg-gradient-to-r from-[var(--v-primary-green)] to-[var(--v-primary-yellow)] text-black font-bold border-transparent px-4"
              >
                {busy ? 'Staging...' : 'Preview Edit'}
              </button>
            </div>
          </div>

          {/* Staged Transactional Diff Card + Dry/Wet Preview */}
          {proposal && (
            <div className="bg-[#0a1019] border border-emerald-400/50 rounded-md p-3.5 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-xs font-bold text-emerald-300">{proposal.title}</div>
                  <div className="text-[11px] text-slate-300 mt-0.5">{proposal.rationale}</div>
                </div>
                <span className="text-[9.5px] font-mono px-1.5 py-0.5 rounded bg-violet-500/20 text-violet-200">
                  {proposal.provider}
                </span>
              </div>

              {/* Delta metrics */}
              <div className="grid grid-cols-4 gap-2 font-mono text-[10.5px]">
                <div className="bg-[#0f1624] rounded p-2 border border-[var(--v-border-soft)]">
                  <div className="text-[9px] text-slate-400 uppercase">Tracks Δ</div>
                  <div className="font-bold text-white">
                    {proposal.tracks_delta >= 0 ? `+${proposal.tracks_delta}` : proposal.tracks_delta}
                  </div>
                </div>
                <div className="bg-[#0f1624] rounded p-2 border border-[var(--v-border-soft)]">
                  <div className="text-[9px] text-slate-400 uppercase">Notes Δ</div>
                  <div className="font-bold text-white">
                    {proposal.notes_delta >= 0 ? `+${proposal.notes_delta}` : proposal.notes_delta}
                  </div>
                </div>
                <div className="bg-[#0f1624] rounded p-2 border border-[var(--v-border-soft)]">
                  <div className="text-[9px] text-slate-400 uppercase">LUFS Dry → Wet</div>
                  <div className="font-bold text-sky-300">
                    {proposal.dry_lufs.toFixed(1)} → {proposal.wet_lufs.toFixed(1)}
                  </div>
                </div>
                <div className="bg-[#0f1624] rounded p-2 border border-[var(--v-border-soft)]">
                  <div className="text-[9px] text-slate-400 uppercase">Peak dBTP</div>
                  <div className="font-bold text-emerald-300">
                    {proposal.dry_peak_dbtp.toFixed(1)} → {proposal.wet_peak_dbtp.toFixed(1)}
                  </div>
                </div>
              </div>

              {/* Commands applied */}
              {proposal.commands_applied.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {proposal.commands_applied.map((cmd, idx) => (
                    <span
                      key={idx}
                      className="text-[9.5px] font-mono px-1.5 py-0.5 rounded bg-black/40 border border-[var(--v-border-soft)] text-slate-300"
                    >
                      {cmd}
                    </span>
                  ))}
                </div>
              )}

              {/* Dry / Wet Audition + Apply / Discard */}
              <div className="flex items-center justify-between gap-2 pt-1 flex-wrap">
                <div className="flex items-center gap-1.5">
                  {proposal.dry_preview_path && (
                    <button
                      onClick={() => void audioEngine.previewAudioPath(proposal.dry_preview_path!)}
                      className="studio-btn border-slate-500 text-slate-200"
                    >
                      <Play className="w-3 h-3" /> Preview Dry (Before)
                    </button>
                  )}
                  {proposal.wet_preview_path && (
                    <button
                      onClick={() => void audioEngine.previewAudioPath(proposal.wet_preview_path!)}
                      className="studio-btn border-sky-400/60 text-sky-200"
                    >
                      <Play className="w-3 h-3" /> Preview Wet (After)
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    onClick={() => void handleDiscard()}
                    disabled={busy}
                    className="studio-btn border-rose-400/60 text-rose-200 hover:bg-rose-500/20"
                  >
                    <RotateCcw className="w-3.5 h-3.5" /> Discard (Rollback)
                  </button>
                  <button
                    onClick={() => void handleApply()}
                    disabled={busy}
                    className="studio-btn bg-emerald-600 hover:bg-emerald-500 text-white font-semibold border-emerald-400"
                  >
                    <Check className="w-3.5 h-3.5" /> Apply (1 Undo Step)
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
