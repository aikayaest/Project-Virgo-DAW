import React from 'react';
import { ShieldAlert, ShieldCheck, X } from 'lucide-react';
import { useDawStore } from '../store/useDawStore';

export const McpConsentToast: React.FC = () => {
  const pending = useDawStore((s) => s.mcpPendingClient);
  const respond = useDawStore((s) => s.respondMcpConsent);
  const problems = useDawStore((s) => s.projectProblems);

  return (
    <div className="fixed bottom-12 right-4 z-[90] flex flex-col gap-2 max-w-sm">
      {pending && (
        <div className="rounded-xl border border-amber-400/50 virgo-panel backdrop-blur-md p-3.5 shadow-2xl text-[var(--v-text)] space-y-2.5 virgo-toast-enter">
          <div className="flex items-start gap-2.5">
            <ShieldAlert className="w-4 h-4 text-amber-400 mt-0.5 shrink-0" />
            <div className="text-xs space-y-1">
              <div className="font-semibold text-amber-300">AI Agent Live Attach Request</div>
              <div className="text-slate-300 leading-snug">
                MCP client <code className="px-1 py-0.5 rounded bg-black/40 text-amber-200">{pending.client_name}</code> wants
                to control this project over the local named pipe (<code className="text-[10px]">{pending.command_id}</code>).
              </div>
            </div>
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              onClick={() => void respond(pending.client_name, false)}
              className="px-2.5 py-1 rounded-md border border-rose-500/40 text-rose-300 hover:bg-rose-500/20 text-[11px] font-medium inline-flex items-center gap-1"
            >
              <X className="w-3 h-3" /> Deny
            </button>
            <button
              onClick={() => void respond(pending.client_name, true)}
              className="px-3 py-1 rounded-md bg-emerald-500 text-slate-950 hover:bg-emerald-400 text-[11px] font-semibold inline-flex items-center gap-1"
            >
              <ShieldCheck className="w-3 h-3" /> Allow Session
            </button>
          </div>
        </div>
      )}

      {problems.length > 0 && (
        <div className="rounded-xl border border-rose-500/50 bg-[#1c1020]/95 backdrop-blur-md p-3 shadow-2xl text-xs text-rose-100 space-y-1">
          <div className="font-semibold text-rose-300">
            problems.txt ({problems.length} external edit issue{problems.length > 1 ? 's' : ''})
          </div>
          <div className="text-[11px] text-rose-200/90 max-h-24 overflow-y-auto space-y-0.5 font-mono">
            {problems.slice(0, 4).map((p, i) => (
              <div key={i} className="truncate">
                {p.file}{p.field ? ` (${p.field})` : ''}: {p.message}
              </div>
            ))}
          </div>
          <div className="text-[10px] text-slate-400">
            Last valid project state remains active until fixed.
          </div>
        </div>
      )}
    </div>
  );
};
