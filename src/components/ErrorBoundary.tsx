import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error?.message || 'Unexpected rendering error in Virgo Studio.',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('Virgo Studio ErrorBoundary caught:', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="h-screen w-screen bg-[#0b0913] text-slate-100 flex items-center justify-center p-6">
          <div className="max-w-lg w-full rounded-xl border border-rose-500/40 bg-[#151226] p-6 shadow-2xl space-y-4">
            <div className="flex items-center gap-3 text-rose-400">
              <AlertTriangle className="w-6 h-6 shrink-0" />
              <h1 className="text-base font-bold">Virgo Studio recovered from a UI error</h1>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Your project is safely autosaved inside its split-folder workspace and SQLite WAL
              history. Reload the interface to continue working without losing edits.
            </p>
            <pre className="text-[11px] font-mono bg-black/50 border border-white/10 rounded p-3 overflow-auto max-h-40 text-rose-200">
              {this.state.message}
            </pre>
            <button
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-500 text-slate-950 font-semibold text-xs hover:bg-emerald-400 transition"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reload Studio Interface
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
